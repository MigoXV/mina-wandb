from typing import Annotated

from fastapi import APIRouter, Query, Request

from mina_wandb.api.common.dependencies import StoreDep
from mina_wandb.api.mina.assets import asset_response
from mina_wandb.workspace.table_views import MAX_TABLE_ROWS
from mina_wandb.workspace.visualizations import read_asset, read_table

router = APIRouter(prefix="/runs")


@router.get("/{run_id}/visuals")
def catalog(run_id: str, store: StoreDep):
    store.require_run(run_id)
    return store.visual_catalog(run_id)

@router.get("/{run_id}/visual-samples")
def samples(run_id: str, store: StoreDep, key: Annotated[str, Query(min_length=1, max_length=200)],
            kind: Annotated[str | None, Query(max_length=32)] = None,
            cursor: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
            limit: Annotated[int, Query(ge=1, le=100)] = 20):
    store.require_run(run_id)
    return store.visual_samples(run_id, key, cursor, limit, kind)

@router.get("/{run_id}/logs")
def console(run_id: str, store: StoreDep, cursor: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
            limit: Annotated[int, Query(ge=1, le=500)] = 150):
    store.require_run(run_id)
    return store.console(run_id, cursor, limit)

@router.get("/{run_id}/visual-table")
def table(run_id: str, store: StoreDep, key: Annotated[str, Query(min_length=1, max_length=200)],
          offset: Annotated[int, Query(ge=0, le=2**53-1)],
          cursor: Annotated[int, Query(ge=0, le=MAX_TABLE_ROWS)] = 0,
          limit: Annotated[int, Query(ge=1, le=MAX_TABLE_ROWS)] = 25):
    return read_table(store, run_id, key, offset, cursor, limit)


@router.get("/{run_id}/visual-asset")
def asset(run_id: str, store: StoreDep, path: Annotated[str, Query(min_length=1, max_length=1024)], request: Request):
    return asset_response(request, read_asset(store, run_id, path))
