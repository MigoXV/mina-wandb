"""Immutable links to selected run data and its visualization settings."""

import json
from secrets import token_urlsafe
from typing import Annotated, Literal

from fastapi import HTTPException, Query, Request
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator
from starlette.concurrency import run_in_threadpool

from mina_wandb.storage import finite, now
from mina_wandb.web.table_uploads import table_reference
from mina_wandb.web.table_views import sample_table
from mina_wandb.web.visuals import asset_response

MetricName = Annotated[str, Field(min_length=1, max_length=200)]
RunId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
MAX_POINTS = 50_000
MAX_SHARE_MEDIA = 64 * 1024 * 1024
PUBLIC_RUN = ("id", "name", "project", "created_at", "state", "config")


BoundedNumber = Annotated[float, Field(allow_inf_nan=False)]


class PanelOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, Field(max_length=180)] | None = None
    metrics: Annotated[list[MetricName], Field(max_length=12)] | None = None
    expression: Annotated[str, Field(max_length=400)] | None = None
    axis: Literal["globalStep", "timestamp"] | None = None
    smoothing: Annotated[float, Field(ge=0, le=1)] | None = None
    raw: bool | None = None
    logarithmic: bool | None = None
    xMin: BoundedNumber | None = None
    xMax: BoundedNumber | None = None
    yMin: BoundedNumber | None = None
    yMax: BoundedNumber | None = None
    xLabel: Annotated[str, Field(max_length=80)] | None = None
    yLabel: Annotated[str, Field(max_length=80)] | None = None
    legend: Literal["none", "top", "bottom", "left", "right"] | None = None
    fontSize: Literal[10, 12, 14] | None = None
    lineStyle: Literal["auto", "solid", "dashed", "dotted"] | None = None
    maxRuns: Annotated[int, Field(ge=1, le=30)] | None = None
    groupBy: Literal["none", "project", "model_name", "precision", "strategy"] | None = None

    @model_validator(mode="after")
    def ranges(self):
        if any(lo is not None and hi is not None and lo >= hi
               for lo, hi in ((self.xMin, self.xMax), (self.yMin, self.yMax))):
            raise ValueError("Invalid chart range")
        if self.logarithmic and any(value is not None and value <= 0 for value in (self.yMin, self.yMax)):
            raise ValueError("Invalid logarithmic range")
        return self


SampleOffset = Annotated[int, Field(ge=0, le=2**53-1)]


class VisualSourceSnapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    run_id: RunId
    key: MetricName
    offset: SampleOffset | None = None


class PanelSnapshot(BaseModel):
    id: Annotated[str, Field(min_length=1, max_length=220)]
    metric: MetricName
    sources: Annotated[list[MetricName], Field(min_length=1, max_length=12)]
    options: PanelOptions
    run_ids: Annotated[list[RunId], Field(max_length=30)] | None = None
    visual: Literal["text", "image", "audio", "video", "html", "table", "histogram",
                    "graph", "plotly", "bokeh", "object3d", "molecule", "external"] | None = None
    visual_offset: SampleOffset | None = None
    visual_sources: Annotated[list[VisualSourceSnapshot], Field(min_length=1, max_length=30)] | None = None

    @model_validator(mode="after")
    def validate_visual_sources(self):
        if self.visual_sources is None:
            return self
        ids = {source.run_id for source in self.visual_sources}
        if not self.visual or self.visual_offset is not None or len(ids) != len(self.visual_sources):
            raise ValueError("Invalid visual source selection")
        if self.run_ids is not None and ids != set(self.run_ids):
            raise ValueError("Visual source selection must match the panel runs")
        return self


class ShareInput(BaseModel):
    kind: Literal["panel", "report"]
    title: Annotated[str, Field(min_length=1, max_length=160)]
    runs: Annotated[list[RunId], Field(min_length=1, max_length=30)]
    panels: Annotated[list[PanelSnapshot], Field(min_length=1, max_length=24)]


def install_shares(app, store, bounded_json):
    with store.connection() as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS share_visual_assets (
                share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
                run_id TEXT NOT NULL, path TEXT NOT NULL, mime TEXT NOT NULL,
                digest TEXT NOT NULL, data BLOB NOT NULL,
                PRIMARY KEY (share_id,run_id,path)
            )
        """)

    @app.post("/api/v1/shares", status_code=201)
    async def publish(request: Request):
        try:
            body = ShareInput.model_validate(await bounded_json(request))
        except ValidationError as exc:
            raise HTTPException(422, "报告参数不符合要求。") from exc
        if body.kind == "panel" and len(body.panels) != 1:
            raise HTTPException(422, "面板链接只能包含一张图表。")
        if len({panel.id for panel in body.panels}) != len(body.panels):
            raise HTTPException(422, "报告包含重复的面板编号。")
        return await run_in_threadpool(freeze, store, body)

    @app.get("/api/v1/shares/{share_id}")
    def read(share_id: str):
        with store.connection() as db:
            row = db.execute("SELECT snapshot FROM shares WHERE id=?", (share_id,)).fetchone()
        if row is None:
            raise HTTPException(404, "分享不存在。")
        return json.loads(row["snapshot"])

    @app.get("/api/v1/shares/{share_id}/visual-asset")
    def read_asset(share_id: str, request: Request, run_id: RunId,
                   path: Annotated[str, Query(min_length=1, max_length=1024)]):
        with store.connection() as db:
            row = db.execute("SELECT mime,digest,data FROM share_visual_assets WHERE share_id=? AND run_id=? AND path=?",
                             (share_id, run_id, path)).fetchone()
        if row is None:
            raise HTTPException(404, "快照中没有该可视化载荷。")
        return asset_response(request, row)


def capture_visual(db, run_id, panel, source=None):
    key = source.key if source else panel.metric
    offset = source.offset if source else panel.visual_offset
    row = db.execute("SELECT offset,step,kind,value FROM visual_samples WHERE run_id=? AND key=? AND kind=? "
                     "AND (? IS NULL OR offset=?) ORDER BY offset DESC LIMIT 1",
                     (run_id, key, panel.visual, offset, offset)).fetchone()
    if row is None:
        raise HTTPException(404, f"未找到面板「{panel.metric}」选中的样本。")
    settings = db.execute("SELECT settings FROM run_visual_settings WHERE run_id=?", (run_id,)).fetchone()
    definition = json.loads(settings[0]).get("charts", {}).get(key) if settings else None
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
        item = db.execute("SELECT mime,digest,size FROM visual_assets WHERE run_id=? AND path=?", (run_id, path)).fetchone()
        if item is None:
            continue
        remaining -= item["size"]
        if remaining < 0 or len(assets) >= 512:
            raise HTTPException(413, "分享中的可视化载荷超出上限，请减少面板或样本。")
        media = db.execute("SELECT data FROM visual_assets WHERE run_id=? AND path=?", (run_id, path)).fetchone()[0]
        assets[run_id, reference] = (item["mime"], item["digest"], media)
        if item["mime"] == "application/json" and path.endswith((".table.json", ".joined-table.json", ".partitioned-table.json")):
            root = "/".join(reference.split("/")[:3]) if reference.startswith("wandb-") else base
            pending.extend((child, root) for child in visual_paths(json.loads(media)))
    return remaining


def freeze(store, body):
    share_id = token_urlsafe(18)
    remaining = MAX_POINTS
    remaining_media = MAX_SHARE_MEDIA
    assets = {}
    known_runs = set(body.runs)
    if any(panel.run_ids is not None and not set(panel.run_ids) <= known_runs for panel in body.panels):
        raise HTTPException(422, "面板运行超出报告范围。")
    visual_sources = {panel.id: {source.run_id: source for source in panel.visual_sources}
                      for panel in body.panels if panel.visual_sources is not None}
    if any(not set(sources) <= known_runs for sources in visual_sources.values()):
        raise HTTPException(422, "可视化样本超出报告运行范围。")
    snapshot = {
        "id": share_id, "kind": body.kind, "title": body.title, "created_at": now(),
        "panels": [panel.model_dump(exclude_none=True) for panel in body.panels], "runs": [], "series": [], "visuals": [],
    }
    with store.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        for run_id in dict.fromkeys(body.runs):
            row = db.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
            if row is None:
                raise HTTPException(404, "所选运行不存在。")
            run = store.run_dict(row)
            snapshot["runs"].append({key: run[key] for key in PUBLIC_RUN})
            panels = [panel for panel in body.panels if panel.run_ids is None or run_id in panel.run_ids]
            for panel in panels:
                if panel.visual:
                    sources = visual_sources.get(panel.id)
                    if sources is not None and run_id not in sources:
                        continue
                    visual = capture_visual(db, run_id, panel, sources[run_id] if sources is not None else None)
                    snapshot["visuals"].append(visual)
                    remaining_media = capture_assets(db, run_id, visual["sample"]["value"], assets, remaining_media)
            sources = dict.fromkeys(metric for panel in panels if not panel.visual for metric in panel.sources)
            settings = db.execute("SELECT settings FROM run_visual_settings WHERE run_id=?", (run_id,)).fetchone()
            axes = json.loads(settings[0]).get("metrics", {}) if settings else {}
            for metric in sources:
                points = db.execute(
                    "SELECT step,timestamp,value,offset FROM points "
                    "WHERE run_id=? AND metric=? ORDER BY offset LIMIT ?",
                    (run_id, metric, remaining + 1),
                ).fetchall()
                remaining -= len(points)
                if remaining < 0:
                    raise HTTPException(413, "分享最多包含 50000 个数据点，请减少面板或运行数量。")
                if points:
                    rows = [dict(point) for point in points]
                    if source := axes.get(metric, {}).get("stepMetric"):
                        history = dict(db.execute("SELECT offset,line FROM history WHERE run_id=? AND offset BETWEEN ? AND ?",
                                                  (run_id, rows[0]["offset"], rows[-1]["offset"])))
                        for point in rows:
                            value = json.loads(history.get(point["offset"], "{}")).get(source)
                            if finite(value):
                                point["sdk_step"] = value
                    snapshot["series"].append({"run_id": run_id, "metric": metric, "points": rows})
        serialized = json.dumps(snapshot, ensure_ascii=False, allow_nan=False)
        if len(serialized.encode()) > 16 * 1024 * 1024:
            raise HTTPException(413, "分享包含的数据超出上限，请减少面板或样本。")
        db.execute("INSERT INTO shares(id,snapshot) VALUES(?,?)", (share_id, serialized))
        db.executemany("INSERT INTO share_visual_assets VALUES (?,?,?,?,?,?)",
                       [(share_id, *key, *item) for key, item in assets.items()])
    return {"id": share_id, "path": f"/?share={share_id}"}
