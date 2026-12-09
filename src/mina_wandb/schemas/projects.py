from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from mina_wandb.schemas.common import ProjectKey


ProjectSort = Literal["name", "run_count", "last_run_at"]
SortDirection = Literal["asc", "desc"]


class ProjectEdit(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: ProjectKey | None = None
    description: Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)] = ""


class ProjectCreate(ProjectEdit):
    entity: ProjectKey = "mina"
    project: ProjectKey


class ProjectInfo(ProjectCreate):
    name: ProjectKey
    created_at: str
    run_count: int
    last_run_at: str | None


class ProjectPage(BaseModel):
    items: list[ProjectInfo]
    next_cursor: str | None


class ProjectReference(BaseModel):
    entity: ProjectKey
    project: ProjectKey


class RecentProject(ProjectReference):
    name: ProjectKey
    last_run_at: str


class RecentRun(ProjectReference):
    id: str
    name: str


class ProjectSummary(BaseModel):
    project_count: int
    run_count: int
    recent_project: RecentProject | None
    recent_run: RecentRun | None


class ProjectDeletion(BaseModel):
    projects: list[ProjectReference] = Field(min_length=1, max_length=1000)


class WorkspaceCatalogRequest(BaseModel):
    runs: list[ProjectKey] = Field(min_length=1, max_length=24)


class WorkspaceSeriesQuery(BaseModel):
    run_id: ProjectKey
    metric: str = Field(min_length=1, max_length=200)
    cursor: int = Field(default=-1, ge=-1, le=2**53-1)


class WorkspaceSeriesRequest(BaseModel):
    series: list[WorkspaceSeriesQuery] = Field(min_length=1, max_length=16)
