from fastapi import APIRouter, HTTPException, Request

from mina_wandb.api.mina import MINA_API_PREFIX

router = APIRouter()
fallback = APIRouter()


@router.get("/healthz")
def health():
    return {"status": "ok"}


@fallback.api_route("/api", methods=["GET", "HEAD"], include_in_schema=False)
@fallback.api_route("/api/{path:path}", methods=["GET", "HEAD", "POST", "PUT", "DELETE"], include_in_schema=False)
@fallback.api_route(MINA_API_PREFIX, methods=["GET", "HEAD"], include_in_schema=False)
@fallback.api_route(f"{MINA_API_PREFIX}/{{path:path}}", methods=["GET", "HEAD"], include_in_schema=False)
def api_not_found(request: Request):
    raise HTTPException(404, f"接口不存在 {request.url.path}")
