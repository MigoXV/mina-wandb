"""Authoritative storage for experiment metadata and SDK stream offsets."""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import json
import math
import hashlib
from pathlib import Path
import sqlite3

from mina_wandb.visuals import (MAX_RUN_MEDIA, SCHEMA, SUMMARY_OFFSET, UPLOAD_OFFSET, clean_log,
                              display_values, system_scalars, uploaded_image)


def now():
    return datetime.now(timezone.utc).isoformat()


def timestamp_microseconds(value):
    if value is None:
        return None
    try:
        timestamp = datetime.fromisoformat(value.removesuffix("Z") + "+00:00" if value.endswith("Z") else value)
    except ValueError:
        return None
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    return (timestamp - datetime(1970, 1, 1, tzinfo=timezone.utc)) // timedelta(microseconds=1)


class Conflict(ValueError):
    pass


class Store:
    def __init__(self, path: Path, publish=None):
        self.path = path
        self.publish = publish
        path.parent.mkdir(parents=True, exist_ok=True)
        with self.connection() as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS projects (
                    entity TEXT NOT NULL, project TEXT NOT NULL,
                    name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
                    created_at TEXT NOT NULL, PRIMARY KEY (entity, project)
                );
                CREATE TABLE IF NOT EXISTS runs (
                    id TEXT PRIMARY KEY, entity TEXT NOT NULL, project TEXT NOT NULL,
                    name TEXT NOT NULL, created_at TEXT NOT NULL,
                    state TEXT NOT NULL DEFAULT 'registered', summary TEXT NOT NULL DEFAULT '{}',
                    config TEXT NOT NULL DEFAULT '{}'
                );
                CREATE TABLE IF NOT EXISTS shares (
                    id TEXT PRIMARY KEY, snapshot TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS history (
                    run_id TEXT NOT NULL REFERENCES runs(id), offset INTEGER NOT NULL,
                    line TEXT NOT NULL, PRIMARY KEY (run_id, offset)
                );
                CREATE TABLE IF NOT EXISTS points (
                    run_id TEXT NOT NULL REFERENCES runs(id), metric TEXT NOT NULL,
                    offset INTEGER NOT NULL, step INTEGER NOT NULL, timestamp REAL, value REAL NOT NULL,
                    PRIMARY KEY (run_id, metric, offset)
                );
                CREATE INDEX IF NOT EXISTS points_step ON points (run_id, metric, step, offset);
                CREATE INDEX IF NOT EXISTS runs_project ON runs (project, created_at DESC, id DESC);
                CREATE INDEX IF NOT EXISTS runs_entity_project ON runs (entity, project, created_at DESC, id DESC);
                INSERT OR IGNORE INTO projects(entity,project,name,created_at)
                    SELECT entity,project,project,min(created_at) FROM runs GROUP BY entity,project;
            """)

            if "config" not in {row["name"] for row in db.execute("PRAGMA table_info(runs)")}:
                db.execute("ALTER TABLE runs ADD COLUMN config TEXT NOT NULL DEFAULT '{}'")
            db.executescript(SCHEMA)

    @contextmanager
    def connection(self):
        db = sqlite3.connect(self.path, timeout=10)
        db.row_factory = sqlite3.Row
        try:
            db.execute("PRAGMA foreign_keys=ON")
            with db:
                yield db
        finally:
            db.close()

    @staticmethod
    def run_dict(row):
        return {**dict(row), "summary": json.loads(row["summary"]), "config": json.loads(row["config"])}

    def _projects_changed(self, projects, *, deleted=False):
        if self.publish is not None:
            self.publish("projects", {"projects": [{"entity": entity, "project": project}
                                                   for entity, project in projects], "deleted": deleted})

    def _run_changed(self, run, *, registered=False, list_changed=False, series_changed=False,
                     visuals_changed=False, logs_changed=False, axes_changed=False):
        if self.publish is not None:
            event = {"id": run["id"], "entity": run["entity"], "project": run["project"],
                     "registered": registered, "listChanged": list_changed, "seriesChanged": series_changed}
            if visuals_changed:
                event["visualsChanged"] = True
            if logs_changed:
                event["logsChanged"] = True
            if axes_changed:
                event["axesChanged"] = True
            self.publish("run", event)

    def register(self, run_id, entity, project, name):
        created_at = now()
        with self.connection() as db:
            inserted = db.execute(
                "INSERT INTO runs (id, entity, project, name, created_at) VALUES (?, ?, ?, ?, ?) "
                "ON CONFLICT(id) DO NOTHING",
                (run_id, entity, project, name or run_id, created_at),
            ).rowcount
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if (row["entity"], row["project"]) != (entity, project):
                raise Conflict("Run is already bound to a different project")
            project_created = db.execute(
                "INSERT OR IGNORE INTO projects(entity,project,name,created_at) VALUES (?,?,?,?)",
                (entity, project, project, created_at),
            ).rowcount
        if inserted or project_created:
            self._projects_changed([(entity, project)])
        if inserted:
            self._run_changed(row, registered=True, list_changed=True)
        return self.run_dict(row)

    def run(self, run_id):
        with self.connection() as db:
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            return self.run_dict(row) if row else None

    def runs(self, project, search, after, limit, entity=None):
        with self.connection() as db:
            rows = db.execute(
                "SELECT * FROM runs WHERE (? IS NULL OR project=?) "
                "AND (? IS NULL OR entity=?) "
                "AND (?='' OR instr(lower(name), lower(?))>0 OR instr(id, ?)>0) "
                "AND (? IS NULL OR (created_at,id) < (SELECT created_at,id FROM runs WHERE id=?)) "
                "ORDER BY created_at DESC,id DESC LIMIT ?",
                (project, project, entity, entity, search, search, search, after, after, limit + 1),
            ).fetchall()
        return {
            "items": [self.run_dict(row) for row in rows[:limit]],
            "next_cursor": rows[limit - 1]["id"] if len(rows) > limit else None,
        }

    PROJECT_SELECT = (
        "SELECT p.entity, p.project, p.project AS name, p.description, p.created_at, "
        "count(r.id) AS run_count, max(r.created_at) AS last_run_at "
        "FROM projects p LEFT JOIN runs r ON (r.entity,r.project)=(p.entity,p.project) "
    )

    def projects(self, search, after, limit):
        with self.connection() as db:
            rows = db.execute(
                self.PROJECT_SELECT +
                "WHERE (p.entity,p.project) > (?,?) "
                "AND (?='' OR instr(lower(p.entity || '/' || p.project),lower(?))>0) "
                "GROUP BY p.entity,p.project ORDER BY p.entity,p.project LIMIT ?",
                (*after, search, search, limit + 1),
            ).fetchall()
        items = [dict(row) for row in rows[:limit]]
        last = items[-1] if len(rows) > limit else None
        return {"items": items, "next_cursor": f"{last['entity']}/{last['project']}" if last else None}

    def project(self, entity, project):
        with self.connection() as db:
            return self._project(db, entity, project)

    def sorted_projects(self, search, sort, direction, after, limit):
        sort_column = {
            "name": "lower(project)",
            "run_count": "run_count",
            "last_run_at": "timestamp_microseconds(last_run_at)",
        }[sort]
        order, comparison = ("DESC", "<") if direction == "desc" else ("ASC", ">")
        value, entity, project = after if after is not None else (None, None, None)
        params = {"search": search, "missing": value is None, "value": value,
                  "entity": entity, "project": project, "limit": limit + 1}
        with self.connection() as db:
            if sort == "last_run_at":
                db.create_function("timestamp_microseconds", 1, timestamp_microseconds, deterministic=True)
            rows = db.execute(
                "WITH catalog AS (" + self.PROJECT_SELECT +
                "WHERE (:search='' OR instr(lower(p.entity || '/' || p.project),lower(:search))>0) "
                "GROUP BY p.entity,p.project), "
                f"ranked AS (SELECT catalog.*, {sort_column} AS sort_value FROM catalog) "
                "SELECT * FROM ranked WHERE :entity IS NULL OR (sort_value IS NULL) > :missing "
                f"OR ((sort_value IS NULL) = :missing AND (sort_value {comparison} :value "
                "OR (sort_value IS :value AND (entity,project) > (:entity,:project)))) "
                f"ORDER BY (sort_value IS NULL),sort_value {order},entity,project LIMIT :limit",
                params,
            ).fetchall()
        items = [dict(row) for row in rows[:limit]]
        last_value = None
        for item in items:
            last_value = item.pop("sort_value")
        next_key = (last_value, items[-1]["entity"], items[-1]["project"]) if len(rows) > limit else None
        return items, next_key

    def project_summary(self):
        with self.connection() as db:
            row = db.execute("""
                SELECT (SELECT count(*) FROM projects) AS project_count,
                       (SELECT count(*) FROM runs) AS run_count,
                       r.id, r.entity, r.project, r.name, r.created_at AS last_run_at
                FROM (SELECT 1) LEFT JOIN (
                    SELECT id, entity, project, name, created_at FROM runs
                    ORDER BY created_at DESC, id DESC LIMIT 1
                ) r ON true
            """).fetchone()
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
        row = db.execute(
            self.PROJECT_SELECT + "WHERE p.entity=? AND p.project=? GROUP BY p.entity,p.project",
            (entity, project),
        ).fetchone()
        return dict(row) if row is not None else None

    def create_project(self, entity, project, description):
        with self.connection() as db:
            result = db.execute(
                "INSERT INTO projects(entity,project,name,description,created_at) VALUES (?,?,?,?,?) "
                "ON CONFLICT(entity,project) DO NOTHING",
                (entity, project, project, description, now()),
            )
            if not result.rowcount:
                raise Conflict("该 Project 已存在")
            record = self._project(db, entity, project)
        self._projects_changed([(entity, project)])
        return record

    def update_project(self, entity, project, description):
        with self.connection() as db:
            updated = db.execute("UPDATE projects SET description=? WHERE entity=? AND project=? "
                                 "AND description<>?", (description, entity, project, description)).rowcount
            record = self._project(db, entity, project)
        if updated:
            self._projects_changed([(entity, project)])
        return record

    def delete_projects(self, projects):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            for entity, project in projects:
                if not db.execute("SELECT 1 FROM projects WHERE entity=? AND project=?", (entity, project)).fetchone():
                    raise Conflict(f"Project 不存在: {entity}/{project}")
            for entity, project in projects:
                args = (entity, project)
                for table in ("history", "points"):
                    db.execute(f"DELETE FROM {table} WHERE run_id IN "
                               "(SELECT id FROM runs WHERE entity=? AND project=?)", args)
                db.execute("DELETE FROM runs WHERE entity=? AND project=?", args)
                db.execute("DELETE FROM projects WHERE entity=? AND project=?", args)
        self._projects_changed(projects, deleted=True)

    def activate(self, run_id, name, config=None):
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            current = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if current is None:
                raise Conflict("运行不存在")
            if current["state"] not in ("registered", "receiving"):
                return
            previous = json.loads(current["config"])
            public = {**previous, **(config or {})}
            display = name if name is not None else current["name"]
            if current["state"] == "receiving" and display == current["name"] and public == previous:
                return
            db.execute(
                "UPDATE runs SET state='receiving', name=?, config=? WHERE id=?",
                (display, json.dumps(public, ensure_ascii=False), run_id),
            )
        self._run_changed(current, list_changed=True)

    def count(self, run_id):
        with self.connection() as db:
            return self.next_offset(db, run_id)

    @staticmethod
    def next_offset(db, run_id):
        return db.execute(
            "SELECT coalesce(max(offset)+1,0) FROM history WHERE run_id=?", (run_id,)
        ).fetchone()[0]

    def ingest(self, run_id, *, offset, rows, summary, complete, exitcode,
               console=(0, ()), system=(0, ())):
        series_changed = False
        visuals_changed = False
        logs_changed = False
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            run = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if run is None:
                raise Conflict("运行不存在")
            if rows and offset > self.next_offset(db, run_id):
                raise Conflict("Gap in history file offsets")
            for index, line in enumerate(rows, offset):
                previous = db.execute(
                    "SELECT line FROM history WHERE run_id=? AND offset=?", (run_id, index)
                ).fetchone()
                if previous is not None:
                    if line != previous["line"]:
                        raise Conflict("Conflicting replay at a history file offset")
                    continue
                event = parse_record(line)
                step = countable(event.get("trainer/global_step"), countable(event.get("_step"), index))
                timestamp = event.get("_timestamp")
                timestamp = timestamp if finite(timestamp) else None
                db.execute("INSERT INTO history VALUES (?,?,?)", (run_id, index, line))
                values = scalars(event)
                if values:
                    series_changed = True
                db.executemany(
                    "INSERT INTO points VALUES (?,?,?,?,?,?)",
                    [(run_id, key, index, step, timestamp, value) for key, value in values.items()],
                )
                samples = [(run_id, key, index, step, kind, json.dumps(value, ensure_ascii=False, allow_nan=False))
                           for key, kind, value in display_values(event)]
                if samples:
                    db.executemany("DELETE FROM visual_samples WHERE run_id=? AND key=? AND offset=?",
                                   [(run_id, key, UPLOAD_OFFSET) for _, key, *_ in samples])
                    db.executemany("INSERT OR IGNORE INTO visual_samples VALUES (?,?,?,?,?,?)", samples)
                    visuals_changed = True
            for index, line in enumerate(console[1], console[0]):
                changed = db.execute(
                    "INSERT INTO run_console VALUES (?,?,?) ON CONFLICT(run_id,offset) DO UPDATE "
                    "SET line=excluded.line WHERE line<>excluded.line", (run_id, index, clean_log(line)),
                )
                logs_changed = bool(changed.rowcount) or logs_changed
            for index, line in enumerate(system[1], system[0]):
                if not db.execute("INSERT OR IGNORE INTO run_system VALUES (?,?,?)", (run_id, index, line)).rowcount:
                    continue
                system_event = parse_record(line)
                timestamp = system_event.get("_timestamp")
                timestamp = timestamp if finite(timestamp) else None
                for metric, value in system_scalars(system_event):
                    added = db.execute("INSERT OR IGNORE INTO points VALUES (?,?,?,?,?,?)",
                                       (run_id, metric, index, index, timestamp, value))
                    series_changed = bool(added.rowcount) or series_changed
            if summary is not None:
                for key, kind, value in display_values(summary):
                    latest = db.execute("SELECT step FROM visual_samples WHERE run_id=? AND key=? AND offset<? "
                                        "ORDER BY offset DESC LIMIT 1", (run_id, key, UPLOAD_OFFSET)).fetchone()
                    if latest is not None:
                        continue
                    db.execute("DELETE FROM visual_samples WHERE run_id=? AND key=? AND offset=?", (run_id, key, UPLOAD_OFFSET))
                    changed = db.execute("INSERT INTO visual_samples VALUES (?,?,?,?,?,?) ON CONFLICT(run_id,key,offset) "
                                         "DO UPDATE SET kind=excluded.kind,value=excluded.value WHERE value<>excluded.value",
                                         (run_id, key, SUMMARY_OFFSET, countable(summary.get("_step"), 0), kind,
                                          json.dumps(value, ensure_ascii=False))).rowcount
                    visuals_changed = bool(changed) or visuals_changed
            summary = scalars(summary) if summary is not None else None
            summary_changed = summary is not None and summary != json.loads(run["summary"])
            if summary_changed:
                db.execute(
                    "UPDATE runs SET summary=? WHERE id=?", (json.dumps(summary), run_id)
                )
            state_changed = complete and run["state"] in ("receiving", "registered")
            if state_changed:
                db.execute(
                    "UPDATE runs SET state=? WHERE id=?",
                    ("finished" if exitcode == 0 else "failed", run_id),
                )
                self.recover_uploaded_images(db, run_id)
        if series_changed or summary_changed or state_changed or visuals_changed or logs_changed:
            self._run_changed(run, list_changed=state_changed, series_changed=series_changed,
                              visuals_changed=visuals_changed, logs_changed=logs_changed)

    def set_visual_settings(self, run_id, settings):
        if not settings or not any(settings.values()):
            return
        encoded = json.dumps(settings, ensure_ascii=False, allow_nan=False, sort_keys=True)
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            run = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if run is None:
                return
            previous = db.execute("SELECT settings FROM run_visual_settings WHERE run_id=?", (run_id,)).fetchone()
            changed = db.execute("INSERT INTO run_visual_settings VALUES (?,?) ON CONFLICT(run_id) "
                                 "DO UPDATE SET settings=excluded.settings WHERE settings<>excluded.settings",
                                 (run_id, encoded)).rowcount
        if changed:
            axes = json.loads(previous[0]).get("metrics", {}) if previous else {}
            self._run_changed(run, visuals_changed=True, axes_changed=axes != settings.get("metrics", {}))

    def save_visual_asset(self, run_id, path, mime, data):
        digest = hashlib.sha256(data).hexdigest()
        with self.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            run = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if run is None:
                raise Conflict("运行不存在")
            existing = db.execute("SELECT digest FROM visual_assets WHERE run_id=? AND path=?", (run_id, path)).fetchone()
            if existing:
                if existing["digest"] != digest:
                    raise Conflict("可视化文件已有不同内容")
                return True
            used = db.execute("SELECT COALESCE(sum(size),0) FROM visual_assets WHERE run_id=?", (run_id,)).fetchone()[0]
            if used + len(data) > MAX_RUN_MEDIA:
                return False
            db.execute("INSERT INTO visual_assets VALUES (?,?,?,?,?,?)", (run_id, path, len(data), mime, digest, data))
            if run["state"] in ("finished", "failed") and mime.startswith("image/") and uploaded_image(path):
                self.recover_uploaded_images(db, run_id, path)
        self._run_changed(run, visuals_changed=True)
        return True

    @staticmethod
    def recover_uploaded_images(db, run_id, path=None):
        references = {row[0] for row in db.execute(
            "SELECT j.atom FROM visual_samples AS s, json_tree(s.value) AS j "
            "WHERE s.run_id=? AND s.kind='image' AND s.offset<>? AND j.type='text' AND j.atom LIKE 'media/images/%'",
            (run_id, UPLOAD_OFFSET),
        )}
        paths = [path] if path else [row[0] for row in db.execute(
            "SELECT path FROM visual_assets WHERE run_id=? AND path GLOB 'media/images/*' AND mime LIKE 'image/%'", (run_id,),
        )]
        for name in paths:
            decoded = uploaded_image(name)
            if decoded is None or name in references:
                continue
            key, step = decoded
            if db.execute("SELECT 1 FROM visual_samples WHERE run_id=? AND key=? AND offset<>?",
                          (run_id, key, UPLOAD_OFFSET)).fetchone():
                continue
            value = json.dumps({"_type": "image-file", "path": name}, ensure_ascii=False)
            db.execute("INSERT INTO visual_samples VALUES (?,?,?,?,?,?) ON CONFLICT(run_id,key,offset) "
                       "DO UPDATE SET step=excluded.step,value=excluded.value WHERE step<excluded.step",
                       (run_id, key, UPLOAD_OFFSET, step, "image", value))

    def visual_catalog(self, run_id):
        with self.connection() as db:
            rows = db.execute("SELECT key,kind,count(*) AS samples,max(step) AS latest_step FROM visual_samples "
                              "WHERE run_id=? GROUP BY key,kind ORDER BY key,kind", (run_id,)).fetchall()
            settings = db.execute("SELECT settings FROM run_visual_settings WHERE run_id=?", (run_id,)).fetchone()
        return {"items": [dict(row) for row in rows], "settings": json.loads(settings[0]) if settings else {}}

    def visual_samples(self, run_id, key, cursor, limit, kind=None):
        with self.connection() as db:
            rows = db.execute("SELECT offset,step,kind,value FROM visual_samples WHERE run_id=? AND key=? "
                              "AND (? IS NULL OR kind=?) AND (? IS NULL OR offset<?) ORDER BY offset DESC LIMIT ?",
                              (run_id, key, kind, kind, cursor, cursor, limit + 1)).fetchall()
        return {"items": [{**dict(row), "value": json.loads(row["value"])} for row in rows[:limit]],
                "next_cursor": rows[limit - 1]["offset"] if len(rows) > limit else None}

    def visual_asset(self, run_id, path):
        with self.connection() as db:
            return db.execute("SELECT data,mime,digest FROM visual_assets WHERE run_id=? AND path=?", (run_id, path)).fetchone()

    def console(self, run_id, cursor, limit):
        with self.connection() as db:
            rows = db.execute("SELECT offset,line FROM run_console WHERE run_id=? AND (? IS NULL OR offset<?) "
                              "ORDER BY offset DESC LIMIT ?", (run_id, cursor, cursor, limit + 1)).fetchall()
        return {"items": [dict(row) for row in rows[:limit]],
                "next_cursor": rows[limit - 1]["offset"] if len(rows) > limit else None}

    def stream_counts(self, run_id):
        with self.connection() as db:
            return tuple(db.execute(f"SELECT coalesce(max(offset)+1,0) FROM {table} WHERE run_id=?", (run_id,)).fetchone()[0]
                         for table in ("run_system", "run_console"))

    def metrics(self, run_id):
        with self.connection() as db:
            return [dict(row) for row in db.execute(
                "SELECT metric, count(*) AS points, min(step) AS min_step, max(step) AS max_step "
                "FROM points WHERE run_id=? GROUP BY metric ORDER BY metric", (run_id,)
            )]

    def series(self, run_id, metric, start, end, cursor, limit):
        with self.connection() as db:
            visual = db.execute("SELECT settings FROM run_visual_settings WHERE run_id=?", (run_id,)).fetchone()
            definition = json.loads(visual[0]).get("metrics", {}).get(metric) if visual else None
            step_metric = definition.get("stepMetric") if definition else None
            rows = db.execute(
                "SELECT step,timestamp,value,offset FROM points WHERE run_id=? AND metric=? "
                "AND offset>? AND (? IS NULL OR step>=?) AND (? IS NULL OR step<=?) "
                "ORDER BY offset LIMIT ?",
                (run_id, metric, cursor, start, start, end, end, limit + 1),
            ).fetchall()
            items = [dict(row) for row in rows[:limit]]
            if step_metric and items:
                history = {row["offset"]: json.loads(row["line"]) for row in db.execute(
                    "SELECT offset,line FROM history WHERE run_id=? AND offset BETWEEN ? AND ?",
                    (run_id, items[0]["offset"], items[-1]["offset"]),
                )}
                for item in items:
                    value = history.get(item["offset"], {}).get(step_metric)
                    if finite(value):
                        item["sdk_step"] = value
        return {
            "items": items,
            "next_cursor": rows[limit - 1]["offset"] if len(rows) > limit else None,
        }


def finite(v):
    if isinstance(v, bool) or not isinstance(v, (float, int)):
        return False
    try:
        return math.isfinite(v)
    except OverflowError:
        return False


def countable(v, default):
    if finite(v) and 0 <= v <= 2**53 - 1 and int(v) == v:
        return int(v)
    return default


def scalars(event):
    return {
        k: float(v) for k, v in event.items()
        if k and len(k) <= 200 and not k.startswith("_")
        and k != "trainer/global_step" and finite(v)
    }


def parse_record(line):
    try:
        result = json.loads(line)
    except (ValueError, TypeError) as exc:
        raise ValueError("Invalid NDJSON record") from exc
    if not isinstance(result, dict):
        raise ValueError("Expected a JSON object")
    return result
