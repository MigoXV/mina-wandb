"""Persistence and transaction logic for training runs and projects."""

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path

from sqlalchemy import and_, bindparam, delete, func, or_, select, true, tuple_, update
from sqlalchemy.dialects.sqlite import insert

from mina_wandb.models.database import open_database, transaction
from mina_wandb.models.tables import (
    history, points, projects, run_console, run_system, run_visual_settings, runs, visual_assets, visual_samples,
)
from mina_wandb.services.errors import Conflict, NotFound
from mina_wandb.workspace.media import (
    MAX_RUN_MEDIA, SUMMARY_OFFSET, UPLOAD_OFFSET, clean_log, display_values, system_scalars, uploaded_image,
)

from mina_wandb.workspace.records import countable, finite, parse_record, scalars
from mina_wandb.workspace.statistics import append_stats, system_offset


def now():
    return datetime.now(timezone.utc).isoformat()


class Store:
    def __init__(self, path: Path, publish=None):
        self.engine = open_database(path)
        self.publish = publish

    def connection(self, *, immediate: bool = False):
        return transaction(self.engine, immediate=immediate)

    @staticmethod
    def run_dict(row):
        return {**dict(row), "summary": json.loads(row["summary"]), "config": json.loads(row["config"])}

    def _projects_changed(self, projects, *, deleted=False):
        if self.publish is not None:
            self.publish("projects", {"projects": [{"entity": entity, "project": project}
                                                   for entity, project in projects], "deleted": deleted})

    def notify_run_changed(self, run, *, registered=False, list_changed=False, series_changed=False,
                     visuals_changed=False, logs_changed=False, axes_changed=False, deleted=False):
        if self.publish is not None:
            event = {"id": run["id"], "entity": run["entity"], "project": run["project"],
                     "registered": registered, "listChanged": list_changed, "seriesChanged": series_changed}
            if visuals_changed:
                event["visualsChanged"] = True
            if logs_changed:
                event["logsChanged"] = True
            if axes_changed:
                event["axesChanged"] = True
            if deleted:
                event["deleted"] = True
            self.publish("run", event)

    def register(self, run_id, entity, project, name):
        created_at = now()
        with self.connection() as db:
            inserted = db.execute(insert(runs).values(
                id=run_id, entity=entity, project=project, name=name or run_id, created_at=created_at,
            ).on_conflict_do_nothing(index_elements=[runs.c.id])).rowcount
            row = self._run_row(db, run_id)
            if (row["entity"], row["project"]) != (entity, project):
                raise Conflict("Run is already bound to a different project")
            project_created = db.execute(insert(projects).values(
                entity=entity, project=project, name=project, created_at=created_at,
            ).prefix_with("OR IGNORE")).rowcount
        if inserted or project_created:
            self._projects_changed([(entity, project)])
        if inserted:
            self.notify_run_changed(row, registered=True, list_changed=True)
        return self.run_dict(row)

    @staticmethod
    def _run_row(db, run_id):
        return db.execute(select(runs).where(runs.c.id == run_id)).mappings().one_or_none()

    def run(self, run_id):
        with self.connection() as db:
            row = self._run_row(db, run_id)
            return self.run_dict(row) if row is not None else None

    def require_run(self, run_id):
        run = self.run(run_id)
        if run is None:
            raise NotFound("运行不存在")
        return run

    def runs(self, project, search, after, limit, entity=None):
        query = select(runs).order_by(runs.c.created_at.desc(), runs.c.id.desc()).limit(limit + 1)
        if project is not None:
            query = query.where(runs.c.project == project)
        if entity is not None:
            query = query.where(runs.c.entity == entity)
        if search:
            query = query.where(or_(func.instr(func.lower(runs.c.name), func.lower(search)) > 0,
                                    func.instr(func.lower(runs.c.id), func.lower(search)) > 0))
        if after is not None:
            cursor = runs.alias("cursor_run")
            anchor = select(cursor.c.created_at, cursor.c.id).where(cursor.c.id == after).scalar_subquery()
            query = query.where(tuple_(runs.c.created_at, runs.c.id) < anchor)
        with self.connection() as db:
            rows = db.execute(query).mappings().all()
        return {
            "items": [self.run_dict(row) for row in rows[:limit]],
            "next_cursor": rows[limit - 1]["id"] if len(rows) > limit else None,
        }

    @staticmethod
    def _project_query(search=""):
        query = select(
            projects.c.entity, projects.c.project, projects.c.project.label("name"),
            projects.c.description, projects.c.created_at, func.count(runs.c.id).label("run_count"),
            func.max(runs.c.created_at).label("last_run_at"),
        ).select_from(projects.outerjoin(runs, and_(
            projects.c.entity == runs.c.entity, projects.c.project == runs.c.project,
        ))).group_by(projects.c.entity, projects.c.project)
        if search:
            key = func.lower(projects.c.entity + "/" + projects.c.project)
            query = query.where(func.instr(key, func.lower(search)) > 0)
        return query

    def projects(self, search, after, limit):
        query = self._project_query(search).where(tuple_(projects.c.entity, projects.c.project) > after)
        query = query.order_by(projects.c.entity, projects.c.project).limit(limit + 1)
        with self.connection() as db:
            rows = db.execute(query).mappings().all()
        items = [dict(row) for row in rows[:limit]]
        last = items[-1] if len(rows) > limit else None
        return {"items": items, "next_cursor": f"{last['entity']}/{last['project']}" if last else None}

    def project(self, entity, project):
        with self.connection() as db:
            return self._project(db, entity, project)

    def sorted_projects(self, search, sort, direction, after, limit):
        catalog = self._project_query(search).cte("catalog")
        sort_value = {
            "name": func.lower(catalog.c.project),
            "run_count": catalog.c.run_count,
            "last_run_at": func.timestamp_microseconds(catalog.c.last_run_at),
        }[sort]
        ranked = select(catalog, sort_value.label("sort_value")).cte("ranked")
        value_column = ranked.c.sort_value
        descending = direction == "desc"
        query = select(ranked).order_by(
            value_column.is_(None), value_column.desc() if descending else value_column.asc(),
            ranked.c.entity, ranked.c.project,
        ).limit(limit + 1)
        if after is not None:
            value, entity, project = after
            later_key = tuple_(ranked.c.entity, ranked.c.project) > (entity, project)
            if value is None:
                query = query.where(value_column.is_(None), later_key)
            else:
                later_value = value_column < value if descending else value_column > value
                query = query.where(or_(value_column.is_(None), later_value, and_(value_column == value, later_key)))
        with self.connection() as db:
            rows = db.execute(query).mappings().all()
        items = [dict(row) for row in rows[:limit]]
        last_value = None
        for item in items:
            last_value = item.pop("sort_value")
        next_key = (last_value, items[-1]["entity"], items[-1]["project"]) if len(rows) > limit else None
        return items, next_key

    def project_summary(self):
        recent_row = select(runs.c.id, runs.c.entity, runs.c.project, runs.c.name, runs.c.created_at).order_by(
            runs.c.created_at.desc(), runs.c.id.desc(),
        ).limit(1).subquery()
        summary = select(func.count().label("project_count")).select_from(projects).subquery()
        query = select(
            summary.c.project_count, select(func.count()).select_from(runs).scalar_subquery().label("run_count"),
            recent_row.c.id, recent_row.c.entity, recent_row.c.project, recent_row.c.name,
            recent_row.c.created_at.label("last_run_at"),
        ).select_from(summary.outerjoin(recent_row, true()))
        with self.connection() as db:
            row = db.execute(query).mappings().one()
        recent = None if row["project"] is None else {
            "entity": row["entity"], "project": row["project"],
            "name": row["project"], "last_run_at": row["last_run_at"],
        }
        recent_run = None if row["id"] is None else {
            "id": row["id"], "entity": row["entity"], "project": row["project"], "name": row["name"],
        }
        return {"project_count": row["project_count"], "run_count": row["run_count"],
                "recent_project": recent, "recent_run": recent_run}

    def _project(self, db, entity, project):
        query = self._project_query().where(projects.c.entity == entity, projects.c.project == project)
        row = db.execute(query).mappings().one_or_none()
        return dict(row) if row is not None else None

    def create_project(self, entity, project, description):
        with self.connection() as db:
            result = db.execute(insert(projects).values(
                entity=entity, project=project, name=project, description=description, created_at=now(),
            ).on_conflict_do_nothing(index_elements=[projects.c.entity, projects.c.project]))
            if not result.rowcount:
                raise Conflict("该 Project 已存在")
            record = self._project(db, entity, project)
        self._projects_changed([(entity, project)])
        return record

    def update_project(self, entity, project, description):
        with self.connection() as db:
            changed = db.execute(update(projects).where(
                projects.c.entity == entity, projects.c.project == project, projects.c.description != description,
            ).values(description=description)).rowcount
            record = self._project(db, entity, project)
        if changed:
            self._projects_changed([(entity, project)])
        return record

    def delete_projects(self, project_keys):
        with self.connection(immediate=True) as db:
            for entity, project in project_keys:
                key = (projects.c.entity == entity, projects.c.project == project)
                if not db.scalar(select(select(projects.c.entity).where(*key).exists())):
                    raise Conflict(f"Project 不存在: {entity}/{project}")
            for entity, project in project_keys:
                run_key = (runs.c.entity == entity, runs.c.project == project)
                matching_runs = select(runs.c.id).where(*run_key)
                for table in (history, points):
                    db.execute(delete(table).where(table.c.run_id.in_(matching_runs)))
                db.execute(delete(runs).where(*run_key))
                db.execute(delete(projects).where(projects.c.entity == entity, projects.c.project == project))
        self._projects_changed(project_keys, deleted=True)

    def delete_run(self, run_id):
        with self.connection(immediate=True) as db:
            run = self._run_row(db, run_id)
            if run is None:
                raise NotFound("运行不存在")
            for table in (history, points):
                db.execute(delete(table).where(table.c.run_id == run_id))
            db.execute(delete(runs).where(runs.c.id == run_id))
        self._projects_changed([(run["entity"], run["project"])])
        self.notify_run_changed(run, list_changed=True, deleted=True)

    def activate(self, run_id, name, config=None):
        with self.connection(immediate=True) as db:
            current = self._run_row(db, run_id)
            if current is None:
                raise Conflict("运行不存在")
            if current["state"] not in ("registered", "receiving"):
                return
            previous = json.loads(current["config"])
            public = {**previous, **(config or {})}
            display = name if name is not None else current["name"]
            if current["state"] == "receiving" and display == current["name"] and public == previous:
                return
            db.execute(update(runs).where(runs.c.id == run_id).values(
                state="receiving", name=display, config=json.dumps(public, ensure_ascii=False),
            ))
        self.notify_run_changed(current, list_changed=True)

    def count(self, run_id):
        with self.connection() as db:
            return self.next_offset(db, run_id)

    @staticmethod
    def next_offset(db, run_id):
        return stream_offset(db, history, run_id)

    def ingest(self, run_id, *, offset, rows, summary, complete, exitcode,
               console=(0, ()), system=(0, ())):
        series_changed = False
        visuals_changed = False
        logs_changed = False
        with self.connection(immediate=True) as db:
            run = self._run_row(db, run_id)
            if run is None:
                raise Conflict("运行不存在")
            first = self.next_offset(db, run_id) if rows or system[1] else 0
            sys_first = system_offset(db, run_id) if rows or system[1] else 0
            sys_end, late = sys_first, False
            batch = []
            if rows and offset > first:
                raise Conflict("Gap in history file offsets")
            for index, line in enumerate(rows, offset):
                previous = db.scalar(select(history.c.line).where(
                    history.c.run_id == run_id, history.c.offset == index,
                ))
                if previous is not None:
                    if line != previous:
                        raise Conflict("Conflicting replay at a history file offset")
                    continue
                event = parse_record(line)
                step = countable(event.get("trainer/global_step"), countable(event.get("_step"), index))
                timestamp = event.get("_timestamp")
                timestamp = timestamp if finite(timestamp) else None
                db.execute(insert(history).values(run_id=run_id, offset=index, line=line))
                values = scalars(event)
                if values:
                    series_changed = True
                    batch.extend((k, v, step) for k, v in values.items())
                    db.execute(insert(points), [
                        {"run_id": run_id, "metric": key, "offset": index, "step": step,
                         "timestamp": timestamp, "value": value}
                        for key, value in values.items()
                    ])
                samples = [
                    {"run_id": run_id, "key": key, "offset": index, "step": step, "kind": kind,
                     "value": json.dumps(value, ensure_ascii=False, allow_nan=False)}
                    for key, kind, value in display_values(event)
                ]
                if samples:
                    db.execute(delete(visual_samples).where(
                        visual_samples.c.run_id == run_id, visual_samples.c.offset == UPLOAD_OFFSET,
                        visual_samples.c.key == bindparam("reported_key"),
                    ), [{"reported_key": sample["key"]} for sample in samples])
                    db.execute(insert(visual_samples).prefix_with("OR IGNORE"), samples)
                    visuals_changed = True
            for index, line in enumerate(console[1], console[0]):
                record = insert(run_console).values(run_id=run_id, offset=index, line=clean_log(line))
                changed = db.execute(record.on_conflict_do_update(
                    index_elements=[run_console.c.run_id, run_console.c.offset],
                    set_={"line": record.excluded.line}, where=run_console.c.line != record.excluded.line,
                ))
                logs_changed = bool(changed.rowcount) or logs_changed
            for index, line in enumerate(system[1], system[0]):
                row = insert(run_system).values(run_id=run_id, offset=index, line=line).prefix_with("OR IGNORE")
                if not db.execute(row).rowcount:
                    continue
                sys_end = max(sys_end, index+1)
                late |= index < sys_first
                system_event = parse_record(line)
                timestamp = system_event.get("_timestamp")
                timestamp = timestamp if finite(timestamp) else None
                for metric, value in system_scalars(system_event):
                    added = db.execute(insert(points).values(
                        run_id=run_id, metric=metric, offset=index, step=index, timestamp=timestamp, value=value,
                    ).prefix_with("OR IGNORE"))
                    series_changed = bool(added.rowcount) or series_changed
                    if added.rowcount:
                        batch.append((metric, value, index))
            if summary is not None:
                for key, kind, value in display_values(summary):
                    sample_key = (visual_samples.c.run_id == run_id, visual_samples.c.key == key)
                    latest = select(visual_samples.c.step).where(*sample_key, visual_samples.c.offset < UPLOAD_OFFSET)
                    if db.scalar(select(latest.exists())):
                        continue
                    db.execute(delete(visual_samples).where(*sample_key, visual_samples.c.offset == UPLOAD_OFFSET))
                    sample = insert(visual_samples).values(
                        run_id=run_id, key=key, offset=SUMMARY_OFFSET, step=countable(summary.get("_step"), 0),
                        kind=kind, value=json.dumps(value, ensure_ascii=False),
                    )
                    changed = db.execute(sample.on_conflict_do_update(
                        index_elements=[visual_samples.c.run_id, visual_samples.c.key, visual_samples.c.offset],
                        set_={"kind": sample.excluded.kind, "value": sample.excluded.value},
                        where=visual_samples.c.value != sample.excluded.value,
                    )).rowcount
                    visuals_changed = bool(changed) or visuals_changed
            summary = scalars(summary) if summary is not None else None
            summary_changed = summary is not None and summary != json.loads(run["summary"])
            if summary_changed:
                db.execute(update(runs).where(runs.c.id == run_id).values(summary=json.dumps(summary)))
            state_changed = complete and run["state"] in ("receiving", "registered")
            added = (rows and offset + len(rows) > first) or sys_end != sys_first or late
            if added:
                end = max(first, offset + len(rows)) if rows else first
                append_stats(db, run_id, batch, first, end, sys_first, sys_end, late)
            if added or state_changed or summary_changed or visuals_changed or logs_changed:
                reported = now()
                db.exec_driver_sql("""
                    INSERT INTO run_annotations(run_id,reported_at,updated_at) VALUES (?,?,?)
                    ON CONFLICT(run_id) DO UPDATE SET reported_at=excluded.reported_at,updated_at=excluded.updated_at
                """, (run_id, reported, reported))
            if state_changed:
                state = "finished" if exitcode == 0 else "failed"
                db.execute(update(runs).where(runs.c.id == run_id).values(state=state))
                self.recover_uploaded_images(db, run_id)
        if series_changed or summary_changed or state_changed or visuals_changed or logs_changed:
            self.notify_run_changed(run, list_changed=state_changed, series_changed=series_changed,
                              visuals_changed=visuals_changed, logs_changed=logs_changed)

    def set_visual_settings(self, run_id, settings):
        if not settings or not any(settings.values()):
            return
        encoded = json.dumps(settings, ensure_ascii=False, allow_nan=False, sort_keys=True)
        with self.connection(immediate=True) as db:
            run = self._run_row(db, run_id)
            if run is None:
                return
            previous = read_visual_settings(db, run_id)
            record = insert(run_visual_settings).values(run_id=run_id, settings=encoded)
            changed = db.execute(record.on_conflict_do_update(
                index_elements=[run_visual_settings.c.run_id], set_={"settings": record.excluded.settings},
                where=run_visual_settings.c.settings != record.excluded.settings,
            )).rowcount
        if changed:
            self.notify_run_changed(run, visuals_changed=True,
                              axes_changed=previous.get("metrics", {}) != settings.get("metrics", {}))

    def save_visual_asset(self, run_id, path, mime, data):
        digest = hashlib.sha256(data).hexdigest()
        with self.connection(immediate=True) as db:
            run = self._run_row(db, run_id)
            if run is None:
                raise Conflict("运行不存在")
            existing = db.scalar(select(visual_assets.c.digest).where(
                visual_assets.c.run_id == run_id, visual_assets.c.path == path,
            ))
            if existing is not None:
                if existing != digest:
                    raise Conflict("可视化文件已有不同内容")
                return True
            used = db.scalar(select(func.coalesce(func.sum(visual_assets.c.size), 0)).where(
                visual_assets.c.run_id == run_id,
            ))
            if used + len(data) > MAX_RUN_MEDIA:
                return False
            db.execute(insert(visual_assets).values(
                run_id=run_id, path=path, size=len(data), mime=mime, digest=digest, data=data,
            ))
            if run["state"] in ("finished", "failed") and mime.startswith("image/") and uploaded_image(path):
                self.recover_uploaded_images(db, run_id, path)
        self.notify_run_changed(run, visuals_changed=True)
        return True

    @staticmethod
    def recover_uploaded_images(db, run_id, path=None):
        tree = func.json_tree(visual_samples.c.value).table_valued("atom", "type", joins_implicitly=True)
        references = set(db.scalars(select(tree.c.atom).select_from(visual_samples, tree).where(
            visual_samples.c.run_id == run_id, visual_samples.c.kind == "image",
            visual_samples.c.offset != UPLOAD_OFFSET, tree.c.type == "text", tree.c.atom.like("media/images/%"),
        )))
        paths = [path] if path else db.scalars(select(visual_assets.c.path).where(
            visual_assets.c.run_id == run_id, visual_assets.c.path.op("GLOB")("media/images/*"),
            visual_assets.c.mime.like("image/%"),
        )).all()
        for name in paths:
            decoded = uploaded_image(name)
            if decoded is None or name in references:
                continue
            key, step = decoded
            other_sample = select(visual_samples.c.key).where(
                visual_samples.c.run_id == run_id, visual_samples.c.key == key, visual_samples.c.offset != UPLOAD_OFFSET,
            )
            if db.scalar(select(other_sample.exists())):
                continue
            sample = insert(visual_samples).values(
                run_id=run_id, key=key, offset=UPLOAD_OFFSET, step=step, kind="image",
                value=json.dumps({"_type": "image-file", "path": name}, ensure_ascii=False),
            )
            db.execute(sample.on_conflict_do_update(
                index_elements=[visual_samples.c.run_id, visual_samples.c.key, visual_samples.c.offset],
                set_={"step": sample.excluded.step, "value": sample.excluded.value},
                where=visual_samples.c.step < sample.excluded.step,
            ))

    def visual_catalog(self, run_id):
        with self.connection() as db:
            return self._visual_catalog(db, run_id)

    @staticmethod
    def _visual_catalog(db, run_id):
        query = select(
            visual_samples.c.key, visual_samples.c.kind, func.count().label("samples"),
            func.max(visual_samples.c.step).label("latest_step"),
        ).where(visual_samples.c.run_id == run_id).group_by(
            visual_samples.c.key, visual_samples.c.kind,
        ).order_by(visual_samples.c.key, visual_samples.c.kind)
        rows = db.execute(query).mappings()
        return {"items": [dict(row) for row in rows], "settings": read_visual_settings(db, run_id)}

    def visual_samples(self, run_id, key, cursor, limit, kind=None):
        query = select(visual_samples.c.offset, visual_samples.c.step, visual_samples.c.kind, visual_samples.c.value).where(
            visual_samples.c.run_id == run_id, visual_samples.c.key == key,
        )
        if kind is not None:
            query = query.where(visual_samples.c.kind == kind)
        if cursor is not None:
            query = query.where(visual_samples.c.offset < cursor)
        with self.connection() as db:
            rows = db.execute(query.order_by(visual_samples.c.offset.desc()).limit(limit + 1)).mappings().all()
        return {"items": [{**dict(row), "value": json.loads(row["value"])} for row in rows[:limit]],
                "next_cursor": rows[limit - 1]["offset"] if len(rows) > limit else None}

    def visual_asset(self, run_id, path):
        with self.connection() as db:
            return db.execute(select(visual_assets.c.data, visual_assets.c.mime, visual_assets.c.digest).where(
                visual_assets.c.run_id == run_id, visual_assets.c.path == path,
            )).mappings().one_or_none()

    def console(self, run_id, cursor, limit):
        query = select(run_console.c.offset, run_console.c.line).where(run_console.c.run_id == run_id)
        if cursor is not None:
            query = query.where(run_console.c.offset < cursor)
        with self.connection() as db:
            rows = db.execute(query.order_by(run_console.c.offset.desc()).limit(limit + 1)).mappings().all()
        return {"items": [dict(row) for row in rows[:limit]],
                "next_cursor": rows[limit - 1]["offset"] if len(rows) > limit else None}

    def stream_counts(self, run_id):
        with self.connection() as db:
            return tuple(stream_offset(db, table, run_id) for table in (run_system, run_console))

    def metrics(self, run_id):
        with self.connection() as db:
            query = select(
                points.c.metric, func.count().label("points"),
                func.min(points.c.step).label("min_step"), func.max(points.c.step).label("max_step"),
            ).where(points.c.run_id == run_id).group_by(points.c.metric).order_by(points.c.metric)
            return [dict(row) for row in db.execute(query).mappings()]

    def series(self, run_id, metric, start, end, cursor, limit):
        with self.connection() as db:
            return self._series(db, run_id, metric, start, end, cursor, limit, read_visual_settings(db, run_id))

    @staticmethod
    def _series(db, run_id, metric, start, end, cursor, limit, settings):
        query = point_values(run_id).where(points.c.metric == metric, points.c.offset > cursor)
        if start is not None:
            query = query.where(points.c.step >= start)
        if end is not None:
            query = query.where(points.c.step <= end)
        definition = settings.get("metrics", {}).get(metric)
        step_metric = definition.get("stepMetric") if definition else None
        rows = db.execute(query.order_by(points.c.offset).limit(limit + 1)).mappings().all()
        items = [dict(row) for row in rows[:limit]]
        if step_metric and items:
            source = read_point_history(db, run_id, items[0]["offset"], items[-1]["offset"])
            for item in items:
                value = source.get(item["offset"], {}).get(step_metric)
                if finite(value):
                    item["sdk_step"] = value
        return {
            "items": items,
            "next_cursor": rows[limit - 1]["offset"] if len(rows) > limit else None,
        }

    @staticmethod
    def _workspace_runs(db, entity, project, ids):
        query = select(runs).where(runs.c.entity == entity, runs.c.project == project, runs.c.id.in_(ids))
        return {row["id"]: row for row in db.execute(query).mappings()}

    def workspace_catalog(self, entity, project, ids):
        with self.connection() as db:
            rows = self._workspace_runs(db, entity, project, ids)
            return [
                {"run": self.run_dict(rows[run_id]),
                 "metrics": list(db.scalars(select(points.c.metric).where(points.c.run_id == run_id)
                                            .distinct().order_by(points.c.metric))),
                 "visuals": self._visual_catalog(db, run_id)}
                for run_id in ids if run_id in rows
            ]

    def workspace_series(self, entity, project, queries):
        with self.connection() as db:
            rows = self._workspace_runs(db, entity, project, {run_id for run_id, _, _ in queries})
            settings = {run_id: read_visual_settings(db, run_id) for run_id in rows}
            return [
                self._series(db, run_id, metric, None, None, cursor, 2000, settings[run_id])
                if run_id in rows else None
                for run_id, metric, cursor in queries
            ]


def stream_offset(db, table, run_id):
    return db.scalar(select(func.coalesce(func.max(table.c.offset) + 1, 0)).where(table.c.run_id == run_id))


def read_visual_settings(db, run_id):
    settings = db.scalar(select(run_visual_settings.c.settings).where(run_visual_settings.c.run_id == run_id))
    return json.loads(settings) if settings is not None else {}


def point_values(run_id):
    return select(points.c.step, points.c.timestamp, points.c.value, points.c.offset).where(points.c.run_id == run_id)


def read_point_history(db, run_id, first, last):
    query = select(history.c.offset, history.c.line).where(history.c.run_id == run_id, history.c.offset.between(first, last))
    return {offset: json.loads(line) for offset, line in db.execute(query)}
