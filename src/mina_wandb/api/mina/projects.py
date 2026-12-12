from typing import Annotated

from fastapi import APIRouter, HTTPException, Query

from mina_wandb.api.common.dependencies import StoreDep
from mina_wandb.schemas.common import ProjectKey
from mina_wandb.schemas.projects import (
    ProjectCreate, ProjectDeletion, ProjectEdit, ProjectInfo, ProjectPage, ProjectSort, ProjectSummary, SortDirection,
    WorkspaceCatalogRequest, WorkspaceSeriesRequest,
)
from mina_wandb.workspace.projects import list_projects

router = APIRouter(prefix="/projects")


@router.get("", response_model=ProjectPage)
def projects(store: StoreDep,
             search: Annotated[str, Query(max_length=200)] = "",
             cursor: Annotated[str | None, Query(min_length=1, max_length=768)] = None,
             limit: Annotated[int, Query(ge=1, le=100)] = 30,
             sort: ProjectSort | None = None, direction: SortDirection = "asc"):
    return list_projects(store, search, cursor, limit, sort, direction)


@router.get("/summary", response_model=ProjectSummary)
def project_summary(store: StoreDep):
    return store.project_summary()

@router.post("", status_code=201, response_model=ProjectInfo)
def create_project(body: ProjectCreate, store: StoreDep):
    if body.name is not None and body.name != body.project:
        raise HTTPException(422, "Project 名称必须与 Project ID 一致")
    return store.create_project(body.entity, body.project, body.description)

@router.post("/delete", status_code=204)
def delete_projects(body: ProjectDeletion, store: StoreDep):
    keys = list(dict.fromkeys((item.entity, item.project) for item in body.projects))
    store.delete_projects(keys)

@router.delete("/{entity}/{project}", status_code=204)
def delete_project(entity: ProjectKey, project: ProjectKey, store: StoreDep):
    if store.project(entity, project) is None:
        raise HTTPException(404, "Project 不存在")
    store.delete_projects([(entity, project)])

@router.get("/{entity}/{project}", response_model=ProjectInfo)
def project_info(entity: ProjectKey, project: ProjectKey, store: StoreDep):
    record = store.project(entity, project)
    if record is None:
        raise HTTPException(404, "Project 不存在")
    return record

@router.post("/{entity}/{project}/workspace-catalog")
def workspace_catalog(entity: ProjectKey, project: ProjectKey, body: WorkspaceCatalogRequest, store: StoreDep):
    return {"items": store.workspace_catalog(entity, project, list(dict.fromkeys(body.runs)))}


@router.post("/{entity}/{project}/workspace-series")
def workspace_series(entity: ProjectKey, project: ProjectKey, body: WorkspaceSeriesRequest, store: StoreDep):
    queries = [(item.run_id, item.metric, item.cursor) for item in body.series]
    return {"items": store.workspace_series(entity, project, queries)}

@router.put("/{entity}/{project}", response_model=ProjectInfo)
def edit_project(entity: ProjectKey, project: ProjectKey, body: ProjectEdit, store: StoreDep):
    if body.name is not None and body.name != project:
        raise HTTPException(422, "Project 名称必须与 Project ID 一致")
    record = store.update_project(entity, project, body.description)
    if record is None:
        raise HTTPException(404, "Project 不存在")
    return record
