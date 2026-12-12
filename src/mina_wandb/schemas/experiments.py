from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from mina_wandb.schemas.common import ProjectKey

FieldName = Annotated[str, StringConstraints(min_length=1, max_length=220)]
Tag = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class Annotation(Input):
    name: str | None = Field(None, min_length=1, max_length=200)
    tags: list[Tag] | None = Field(None, max_length=64)
    notes: str | None = Field(None, max_length=4000)
    run_group: str | None = Field(None, max_length=128)
    job_type: str | None = Field(None, max_length=128)


class Batch(Input):
    ids: list[ProjectKey] = Field(min_length=1, max_length=10000)
    action: Literal["tag", "untag", "archive", "restore"]
    tag: Tag | None = None


class Metric(Input):
    primary: str = Field("", max_length=200)
    direction: Literal["min", "max", "none"] = "none"
    unit: Literal["number", "percent"] = "number"
    precision: int = Field(4, ge=0, le=10)


class Sort(Input):
    field: FieldName
    desc: bool = False


class Condition(Input):
    field: FieldName
    op: Literal["eq", "ne", "gt", "gte", "lt", "lte", "contains", "missing", "present", "tag"]
    value: str | float = Field(default="")


class Query(Input):
    search: str = Field("", max_length=200)
    archive: Literal["active", "archived", "all"] = "active"
    ids: list[ProjectKey] | None = Field(None, max_length=10000)
    filters: list[Condition] = Field(default_factory=list, max_length=20)
    logic: Literal["and", "or"] = "and"
    sort: list[Sort] = Field(default_factory=list, max_length=5)
    group: FieldName | None = None
    aggregate: FieldName | None = None
    fields: list[FieldName] = Field(default_factory=list, max_length=48)
    ids_only: bool = False
    cursor: str | None = Field(None, max_length=16384)
    limit: int = Field(30, ge=1, le=10000)


class Comparison(Input):
    ids: list[ProjectKey] = Field(min_length=2, max_length=50)
    baseline: ProjectKey
