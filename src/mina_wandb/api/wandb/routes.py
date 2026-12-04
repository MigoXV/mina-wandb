from fastapi import APIRouter, HTTPException, Request
from starlette.concurrency import run_in_threadpool

from mina_wandb.api.common.body import bounded_json, read_body
from mina_wandb.api.common.dependencies import CredentialsDep, StoreDep, request_key
from mina_wandb.wandb import sdk, table_uploads
from mina_wandb.wandb.grants import upload_granted
from mina_wandb.workspace.media import MAX_MEDIA

router = APIRouter()


def has_grant(request, auth, scope):
    return upload_granted(auth, scope, request.query_params.get("expires", ""), request.query_params.get("grant", ""))


@router.post("/graphql", include_in_schema=False)
async def graphql(request: Request, store: StoreDep, auth: CredentialsDep):
    body = await bounded_json(request)
    base = str(request.base_url).rstrip("/")
    return {"data": await run_in_threadpool(sdk.graphql, store, auth, request_key(request), base, body)}


@router.put("/sdk-files/{run_id}/{name:path}", include_in_schema=False)
async def sdk_file(run_id: str, name: str, request: Request, store: StoreDep, auth: CredentialsDep):
    scope = f"run:{run_id}:{name}"
    mime = await run_in_threadpool(sdk.sdk_file_type, store, auth, request_key(request), run_id, name,
                                   granted=has_grant(request, auth, scope))
    data = await read_body(request, MAX_MEDIA if mime else 1024 * 1024, collect=bool(mime))
    if mime:
        await run_in_threadpool(sdk.save_sdk_file, store, run_id, name, mime, data)
    return {}


@router.put("/sdk-table-data/{entry_id}", include_in_schema=False)
async def sdk_table(entry_id: str, request: Request, store: StoreDep, auth: CredentialsDep):
    if not has_grant(request, auth, f"table:{entry_id}"):
        raise HTTPException(403, "表格上传凭据无效")
    entry = await run_in_threadpool(table_uploads.read_entry, store, entry_id)
    data = await read_body(request, MAX_MEDIA, "可视化载荷超出上限")
    await run_in_threadpool(table_uploads.save_entry, store, entry, data)
    return {}


@router.post("/files/{entity}/{project}/{run_id}/file_stream", include_in_schema=False)
async def file_stream(entity: str, project: str, run_id: str, request: Request,
                      store: StoreDep, auth: CredentialsDep):
    await run_in_threadpool(sdk.bound_run, store, auth, request_key(request), entity, project, run_id)
    body = await bounded_json(request)
    await run_in_threadpool(sdk.ingest_stream, store, run_id, body)
    return {"stop": False}
