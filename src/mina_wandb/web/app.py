from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
from secrets import token_bytes
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from mina_wandb.storage import Conflict, Store, parse_record
from mina_wandb.project_names import ProjectKey
from mina_wandb.web.events import WorkspaceEvents
from mina_wandb.web.shares import install_shares
from mina_wandb.web.visuals import install_visuals
from mina_wandb.web.wandb_api import Registration, SDK_PLACEHOLDER_KEY, install_wandb

logger = logging.getLogger(__name__)
WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"
MAX_BODY_BYTES = 16 * 1024 * 1024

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


def read_project_cursor(cursor: str, sort: ProjectSort, direction: SortDirection):
    try:
        parts = json.loads(base64.b64decode(cursor, altchars=b"-_", validate=True))
        if not isinstance(parts, list):
            raise ValueError("Expected project cursor fields")
        field, order, value, entity, project = parts
        ProjectReference(entity=entity, project=project)
        if (field, order) == (sort, direction) and (
            (sort == "name" and isinstance(value, str) and value == project.lower())
            or (sort == "run_count" and type(value) is int and 0 <= value < 2**63)
            or (sort == "last_run_at" and (value is None or type(value) is int and -(2**63) <= value < 2**63))
        ):
            return value, entity, project
    except (ValueError, TypeError):
        pass
    raise HTTPException(422, "无效的项目排序游标")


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


def constant_equal(value, expected):
    return hmac.compare_digest(value.encode(), expected.encode())


class Credentials:
    def __init__(self, secret: str | None, admin: str | None):
        if (secret is not None or admin is not None) and (len(secret or "") < 32 or len(admin or "") < 24):
            raise ValueError("配置至少 32 字符的签名密钥和至少 24 字符的管理凭据")
        self.secret = secret.encode() if secret is not None else token_bytes(32)
        self.admin = admin

    def sign(self, value):
        return hmac.new(self.secret, value.encode(), hashlib.sha256).hexdigest()

    def writer(self, run_id):
        if self.admin is None:
            return SDK_PLACEHOLDER_KEY
        return self.sign("writer:" + run_id)[:40]

    @staticmethod
    def key(request):
        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        if scheme.lower() == "bearer":
            return token
        if scheme.lower() == "basic":
            try:
                return base64.b64decode(token, validate=True).decode().partition(":")[2]
            except (ValueError, UnicodeError):
                return ""
        return ""

    def require_admin(self, request: Request):
        if self.admin is not None and not constant_equal(self.key(request), self.admin):
            raise HTTPException(401, "需要管理凭据")

    def run_writer(self, request, run_id=None):
        if self.admin is None:
            return
        key = self.key(request)
        if run_id and constant_equal(key, self.writer(run_id)):
            return key
        if not run_id and len(key) == 40:
            return key
        raise HTTPException(403, "Run 写入凭据无效")


async def bounded_json(request: Request):
    data = bytearray()
    async for part in request.stream():
        if len(data) + len(part) > MAX_BODY_BYTES:
            raise HTTPException(413, "请求体超过上限")
        data.extend(part)
    try:
        return parse_record(data)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def create_app(db_path=None, secret=None, admin=None, dist=WEB_DIST):
    app = FastAPI(title="Mina 训练可视化")
    credentials = Credentials(
        secret if secret is not None else os.getenv("MINA_WANDB_SECRET") or None,
        admin if admin is not None else os.getenv("MINA_WANDB_ADMIN_KEY") or None,
    )
    events = WorkspaceEvents()
    store = Store(Path(db_path or os.environ.get("MINA_WANDB_DB", "data-bin/experiments.sqlite3")),
                  publish=events.publish)

    @app.exception_handler(Conflict)
    async def conflict(_request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=409)

    @app.get("/healthz")
    def health():
        return {"status": "ok"}

    @app.get("/api/v1/events", responses={200: {"content": {"text/event-stream": {}}}})
    async def workspace_events():
        return events.response()

    @app.get("/api/v1/projects", response_model=ProjectPage)
    def projects(search: Annotated[str, Query(max_length=200)] = "",
                 cursor: Annotated[str | None, Query(min_length=1, max_length=768)] = None,
                 limit: Annotated[int, Query(ge=1, le=100)] = 30,
                 sort: ProjectSort | None = None, direction: SortDirection = "asc"):
        if sort is None:
            after = ("", "")
            if cursor is not None:
                try:
                    entity, project = cursor.split("/", 1)
                    ProjectReference(entity=entity, project=project)
                    after = (entity, project)
                except ValueError as exc:
                    raise HTTPException(422, "无效的项目游标") from exc
            return store.projects(search.strip(), after, limit)
        after = read_project_cursor(cursor, sort, direction) if cursor is not None else None
        items, next_key = store.sorted_projects(search.strip(), sort, direction, after, limit)
        next_cursor = base64.urlsafe_b64encode(json.dumps([sort, direction, *next_key]).encode()).decode() if next_key else None
        return {"items": items, "next_cursor": next_cursor}

    @app.get("/api/v1/projects/summary", response_model=ProjectSummary)
    def project_summary():
        return store.project_summary()

    @app.post("/api/v1/projects", status_code=201, response_model=ProjectInfo)
    def create_project(body: ProjectCreate):
        if body.name is not None and body.name != body.project:
            raise HTTPException(422, "Project 名称必须与 Project ID 一致")
        return store.create_project(body.entity, body.project, body.description)

    @app.post("/api/v1/projects/delete", status_code=204)
    def delete_projects(body: ProjectDeletion):
        keys = list(dict.fromkeys((item.entity, item.project) for item in body.projects))
        store.delete_projects(keys)

    @app.delete("/api/v1/projects/{entity}/{project}", status_code=204)
    def delete_project(entity: ProjectKey, project: ProjectKey):
        if store.project(entity, project) is None:
            raise HTTPException(404, "Project 不存在")
        store.delete_projects([(entity, project)])

    @app.get("/api/v1/projects/{entity}/{project}", response_model=ProjectInfo)
    def project_info(entity: ProjectKey, project: ProjectKey):
        record = store.project(entity, project)
        if record is None:
            raise HTTPException(404, "Project 不存在")
        return record

    @app.put("/api/v1/projects/{entity}/{project}", response_model=ProjectInfo)
    def edit_project(entity: ProjectKey, project: ProjectKey, body: ProjectEdit):
        if body.name is not None and body.name != project:
            raise HTTPException(422, "Project 名称必须与 Project ID 一致")
        record = store.update_project(entity, project, body.description)
        if record is None:
            raise HTTPException(404, "Project 不存在")
        return record

    @app.post("/api/v1/runs", dependencies=[Depends(credentials.require_admin)])
    def register(body: Registration):
        run = store.register(body.id, body.entity, body.project, body.name)
        return {**run, "api_key": credentials.writer(body.id)}

    def require_run(run_id):
        run = store.run(run_id)
        if run is None:
            raise HTTPException(404, "运行不存在")
        return run

    @app.get("/api/v1/runs")
    def runs(project: str | None = None, search: str = "", cursor: str | None = None,
             entity: ProjectKey | None = None,
             limit: Annotated[int, Query(ge=1, le=100)] = 30):
        return store.runs(project, search.strip(), cursor, limit, entity=entity)

    @app.get("/api/v1/runs/{run_id}")
    def run(run_id: str):
        return require_run(run_id)

    @app.get("/api/v1/runs/{run_id}/metrics")
    def metrics(run_id: str):
        require_run(run_id)
        return {"items": store.metrics(run_id)}

    @app.get("/api/v1/runs/{run_id}/series")
    def series(run_id: str, metric: Annotated[str, Query(min_length=1, max_length=200)],
               start_step: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
               end_step: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
               cursor: Annotated[int, Query(ge=-1)] = -1,
               limit: Annotated[int, Query(ge=1, le=5000)] = 1000):
        require_run(run_id)
        if start_step is not None and end_step is not None and start_step > end_step:
            raise HTTPException(422, "步数区间无效")
        return store.series(run_id, metric, start_step, end_step, cursor, limit)

    install_wandb(app, store, credentials, bounded_json)
    install_shares(app, store, bounded_json)
    install_visuals(app, store, require_run)

    @app.api_route("/api", methods=["GET", "HEAD"], include_in_schema=False)
    @app.api_route("/api/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    def api_not_found(path: str = ""):
        raise HTTPException(404, f"接口不存在 /api/{path}")

    if dist is not None:
        app.frontend("/", directory=dist, fallback="index.html")
    return app
