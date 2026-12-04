from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator


MetricName = Annotated[str, Field(min_length=1, max_length=200)]
RunId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,128}$")]
BoundedNumber = Annotated[float, Field(allow_inf_nan=False)]


class PanelOptions(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, Field(max_length=180)] | None = None
    metrics: Annotated[list[MetricName], Field(max_length=12)] | None = None
    expression: Annotated[str, Field(max_length=400)] | None = None
    axis: Literal["globalStep", "timestamp", "sdk", "epoch", "audio", "field"] | None = None
    aggregate: Literal["mean", "median", "min", "max"] | None = None
    axisField: MetricName | None = None
    smoothingMethod: Literal["ema", "time", "gaussian", "average"] | None = None
    interval: Literal["none", "deviation", "error", "extent"] | None = None
    x: Annotated[str, Field(max_length=200)] | None = None
    y: Annotated[str, Field(max_length=200)] | None = None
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
    chart_kind: Literal[
        "line", "area", "percent", "matrix", "audio", "table", "histogram",
        "bar", "box", "violin", "scatter", "parallel", "importance", "pr", "roc", "media",
    ] | None = None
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
