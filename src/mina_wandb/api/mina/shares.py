from typing import Annotated

from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from mina_wandb.api.common.body import bounded_json
from mina_wandb.api.common.dependencies import StoreDep
from mina_wandb.api.mina.assets import asset_response
from mina_wandb.schemas.shares import RunId, ShareInput
from mina_wandb.workspace.shares import freeze, read_share_asset, read_snapshot

router = APIRouter(prefix="/shares")


@router.post("", status_code=201)
async def publish(request: Request, store: StoreDep):
    try:
        body = ShareInput.model_validate(await bounded_json(request))
    except ValidationError as exc:
        raise HTTPException(422, "报告参数不符合要求。") from exc
    if body.kind == "panel" and len(body.panels) != 1:
        raise HTTPException(422, "面板链接只能包含一张图表。")
    if len({panel.id for panel in body.panels}) != len(body.panels):
        raise HTTPException(422, "报告包含重复的面板编号。")
    share_id = await run_in_threadpool(freeze, store, body)
    return {"id": share_id, "path": f"/?share={share_id}"}


@router.get("/{share_id}")
def read(share_id: str, store: StoreDep):
    return read_snapshot(store, share_id)


@router.get("/{share_id}/visual-asset")
def read_asset(share_id: str, request: Request, store: StoreDep, run_id: RunId,
               path: Annotated[str, Query(min_length=1, max_length=1024)]):
    return asset_response(request, read_share_asset(store, share_id, run_id, path))
