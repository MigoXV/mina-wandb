import json
from secrets import token_urlsafe

from sqlalchemy import insert, select

from mina_wandb.models.tables import points, runs, share_visual_assets, shares, visual_assets, visual_samples
from mina_wandb.services.errors import InvalidInput, NotFound, PayloadTooLarge
from mina_wandb.workspace.artifacts import table_reference
from mina_wandb.workspace.records import finite
from mina_wandb.workspace.store import now, point_values, read_point_history, read_visual_settings
from mina_wandb.workspace.table_views import sample_table

MAX_POINTS = 50_000
MAX_SHARE_MEDIA = 64 * 1024 * 1024
PUBLIC_RUN = ("id", "name", "project", "created_at", "state", "config")


def read_snapshot(store, share_id):
    with store.connection() as db:
        snapshot = db.scalar(select(shares.c.snapshot).where(shares.c.id == share_id))
    if snapshot is None:
        raise NotFound("分享不存在。")
    return json.loads(snapshot)


def read_share_asset(store, share_id, run_id, path):
    with store.connection() as db:
        row = db.execute(select(share_visual_assets.c.mime, share_visual_assets.c.digest, share_visual_assets.c.data).where(
            share_visual_assets.c.share_id == share_id, share_visual_assets.c.run_id == run_id,
            share_visual_assets.c.path == path,
        )).mappings().one_or_none()
    if row is None:
        raise NotFound("快照中没有该可视化载荷。")
    return row


def capture_visual(db, run_id, panel, source=None):
    key = source.key if source else panel.metric
    offset = source.offset if source else panel.visual_offset
    query = select(visual_samples.c.offset, visual_samples.c.step, visual_samples.c.kind, visual_samples.c.value).where(
        visual_samples.c.run_id == run_id, visual_samples.c.key == key, visual_samples.c.kind == panel.visual,
    )
    if offset is not None:
        query = query.where(visual_samples.c.offset == offset)
    row = db.execute(query.order_by(visual_samples.c.offset.desc()).limit(1)).mappings().one_or_none()
    if row is None:
        raise NotFound(f"未找到面板「{panel.metric}」选中的样本。")
    definition = read_visual_settings(db, run_id).get("charts", {}).get(key)
    value = json.loads(row["value"])
    if panel.visual == "table" and (table := sample_table(db, run_id, value)) is not None:
        value["snapshot_table"] = table
    return {"panel_id": panel.id, "run_id": run_id, "definition": definition,
            "sample": {**dict(row), "value": value}}


def visual_paths(value):
    if isinstance(value, list):
        for item in value:
            yield from visual_paths(item)
    elif isinstance(value, dict):
        for name, item in value.items():
            if name in ("path", "artifact_path", "ref", "table1", "table2") and isinstance(item, str):
                yield item
            elif name in ("filenames", "previous_increments_paths") and isinstance(item, list):
                yield from (path for path in item if isinstance(path, str))
            else:
                yield from visual_paths(item)


def capture_assets(db, run_id, value, assets, remaining):
    pending = [(path, "") for path in visual_paths(value)]
    seen = set()
    while pending:
        raw, base = pending.pop()
        reference = f"{base}/{raw}" if base and not raw.startswith("wandb-") else raw
        if len(reference) > 1024 or reference in seen:
            continue
        seen.add(reference)
        path = table_reference(db, run_id, reference)
        if path is None or (run_id, reference) in assets:
            continue
        asset_key = (visual_assets.c.run_id == run_id, visual_assets.c.path == path)
        item = db.execute(select(visual_assets.c.mime, visual_assets.c.digest, visual_assets.c.size)
                          .where(*asset_key)).mappings().one_or_none()
        if item is None:
            continue
        remaining -= item["size"]
        if remaining < 0 or len(assets) >= 512:
            raise PayloadTooLarge("分享中的可视化载荷超出上限，请减少面板或样本。")
        media = db.scalar(select(visual_assets.c.data).where(*asset_key))
        assets[run_id, reference] = (item["mime"], item["digest"], media)
        if item["mime"] == "application/json" and path.endswith((".table.json", ".joined-table.json", ".partitioned-table.json")):
            root = "/".join(reference.split("/")[:3]) if reference.startswith("wandb-") else base
            pending.extend((child, root) for child in visual_paths(json.loads(media)))
    return remaining


def freeze(store, body) -> str:
    share_id = token_urlsafe(18)
    remaining = MAX_POINTS
    remaining_media = MAX_SHARE_MEDIA
    assets = {}
    known_runs = set(body.runs)
    if any(panel.run_ids is not None and not set(panel.run_ids) <= known_runs for panel in body.panels):
        raise InvalidInput("面板运行超出报告范围。")
    visual_sources = {panel.id: {source.run_id: source for source in panel.visual_sources}
                      for panel in body.panels if panel.visual_sources is not None}
    if any(not set(sources) <= known_runs for sources in visual_sources.values()):
        raise InvalidInput("可视化样本超出报告运行范围。")
    snapshot = {
        "id": share_id, "kind": body.kind, "title": body.title, "created_at": now(),
        "panels": [panel.model_dump(exclude_none=True) for panel in body.panels], "runs": [], "series": [], "visuals": [],
    }
    with store.connection(immediate=True) as db:
        for run_id in dict.fromkeys(body.runs):
            row = db.execute(select(runs).where(runs.c.id == run_id)).mappings().one_or_none()
            if row is None:
                raise NotFound("所选运行不存在。")
            run = store.run_dict(row)
            public_run = {key: run[key] for key in PUBLIC_RUN}
            snapshot["runs"].append(public_run)
            panels = [panel for panel in body.panels if panel.run_ids is None or run_id in panel.run_ids]
            summary_metrics = {
                panel.metric for panel in panels if panel.chart_kind in {"parallel", "importance"}
            }
            if summary_metrics:
                public_run["summary"] = {
                    key: value for key, value in run["summary"].items() if key in summary_metrics
                }
            for panel in panels:
                if panel.visual:
                    sources = visual_sources.get(panel.id)
                    if sources is not None and run_id not in sources:
                        continue
                    visual = capture_visual(db, run_id, panel, sources[run_id] if sources is not None else None)
                    snapshot["visuals"].append(visual)
                    remaining_media = capture_assets(db, run_id, visual["sample"]["value"], assets, remaining_media)
            sources = dict.fromkeys(metric for panel in panels if not panel.visual for metric in panel.sources)
            axes = read_visual_settings(db, run_id).get("metrics", {})
            for panel in panels:
                if panel.visual:
                    continue
                if panel.options.axis == "field" and panel.options.axisField:
                    sources.setdefault(panel.options.axisField, None)
                elif panel.options.axis in {"epoch", "audio"}:
                    suffixes = {"epoch"} if panel.options.axis == "epoch" else {
                        "processed_audio_seconds", "audio_duration_seconds",
                    }
                    source = axes.get(panel.metric, {}).get("stepMetric")
                    if not source or source.rsplit("/", 1)[-1].lower() not in suffixes:
                        query = select(points.c.metric).where(points.c.run_id == run_id).distinct().order_by(points.c.metric)
                        fields = [name for name in db.scalars(query) if name.rsplit("/", 1)[-1].lower() in suffixes]
                        source = fields[0] if len(fields) == 1 else None
                    if source:
                        sources.setdefault(source, None)
            for metric in sources:
                query = point_values(run_id).where(points.c.metric == metric).order_by(points.c.offset).limit(remaining + 1)
                observations = db.execute(query).mappings().all()
                remaining -= len(observations)
                if remaining < 0:
                    raise PayloadTooLarge("分享最多包含 50000 个数据点，请减少面板或运行数量。")
                if observations:
                    rows = [dict(point) for point in observations]
                    if source := axes.get(metric, {}).get("stepMetric"):
                        history = read_point_history(db, run_id, rows[0]["offset"], rows[-1]["offset"])
                        for point in rows:
                            value = history.get(point["offset"], {}).get(source)
                            if finite(value):
                                point["sdk_step"] = value
                    snapshot["series"].append({
                        "run_id": run_id, "metric": metric, "points": rows,
                        **({"step_metric": source} if source else {}),
                    })
        serialized = json.dumps(snapshot, ensure_ascii=False, allow_nan=False)
        if len(serialized.encode()) > 16 * 1024 * 1024:
            raise PayloadTooLarge("分享包含的数据超出上限，请减少面板或样本。")
        db.execute(insert(shares).values(id=share_id, snapshot=serialized))
        if assets:
            db.execute(insert(share_visual_assets), [
                {"share_id": share_id, "run_id": run_id, "path": path, "mime": mime, "digest": digest, "data": data}
                for (run_id, path), (mime, digest, data) in assets.items()
            ])
    return share_id
