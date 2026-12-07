from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query

from mina_wandb.api.common.dependencies import CredentialsDep, StoreDep, require_admin
from mina_wandb.schemas.common import ProjectKey
from mina_wandb.schemas.runs import Registration

router = APIRouter(prefix="/runs")


@router.post("", dependencies=[Depends(require_admin)])
def register(body: Registration, store: StoreDep, credentials: CredentialsDep):
    run = store.register(body.id, body.entity, body.project, body.name)
    return {**run, "api_key": credentials.writer(body.id)}

@router.get("")
def runs(store: StoreDep, project: str | None = None, search: str = "", cursor: str | None = None,
         entity: ProjectKey | None = None,
         limit: Annotated[int, Query(ge=1, le=100)] = 30):
    return store.runs(project, search.strip(), cursor, limit, entity=entity)

@router.get("/{run_id}")
def run(run_id: str, store: StoreDep):
    return store.require_run(run_id)

@router.delete("/{run_id}", status_code=204, dependencies=[Depends(require_admin)])
def delete_run(run_id: str, store: StoreDep):
    store.delete_run(run_id)

@router.get("/{run_id}/metrics")
def metrics(run_id: str, store: StoreDep):
    store.require_run(run_id)
    return {"items": store.metrics(run_id)}

@router.get("/{run_id}/series")
def series(run_id: str, store: StoreDep, metric: Annotated[str, Query(min_length=1, max_length=200)],
           start_step: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
           end_step: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
           cursor: Annotated[int, Query(ge=-1)] = -1,
           limit: Annotated[int, Query(ge=1, le=5000)] = 1000):
    store.require_run(run_id)
    if start_step is not None and end_step is not None and start_step > end_step:
        raise HTTPException(422, "步数区间无效")
    return store.series(run_id, metric, start_step, end_step, cursor, limit)
