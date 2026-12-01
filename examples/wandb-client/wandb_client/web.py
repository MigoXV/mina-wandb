from contextlib import asynccontextmanager
import json
from pathlib import Path
from queue import Queue
from threading import Event, Lock, Thread
from uuid import uuid4

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from mina_wandb.project_names import ProjectKey
from typing import Annotated
from starlette.concurrency import run_in_threadpool

from .manual import ManualRun
from .runner import CheckInput, CheckStopped, Mode, run_checks

STATIC = Path(__file__).with_name("static")
TOKENS = Path(__file__).resolve().parents[3] / "src" / "web" / "src" / "tokens.css"

class ManualStart(BaseModel):
    name: ProjectKey | None = None

class ManualLog(BaseModel):
    increment: Annotated[int, Field(strict=True, ge=1, le=2**53 - 1)] = 1


def create_app(target, admin):
    manual = ManualRun(target, admin)
    jobs = {}
    jobs_lock = Lock()

    @asynccontextmanager
    async def lifespan(_app):
        try:
            yield
        finally:
            await run_in_threadpool(manual.close)

    app = FastAPI(title="W&B 服务测试", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)

    @app.middleware("http")
    async def prevent_stale_assets(request: Request, call_next):
        response = await call_next(request)
        if request.url.path == "/" or request.url.path == "/tokens.css" or request.url.path.startswith("/static/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/")
    def index():
        return FileResponse(STATIC / "index.html")

    @app.get("/tokens.css")
    def tokens():
        return FileResponse(TOKENS, media_type="text/css")

    @app.get("/api/config")
    def config():
        return {"target": target, "has_admin": bool(admin)}

    def require_same_origin_json(request: Request):
        origin = request.headers.get("origin")
        if origin and origin != f"{request.url.scheme}://{request.url.netloc}":
            raise HTTPException(403, "请从夹具页面发起测试")
        if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
            raise HTTPException(415, "请提交 JSON 测试参数")

    @app.post("/api/checks", dependencies=[Depends(require_same_origin_json)])
    def checks(options: CheckInput):
        if options.mode == Mode.full and not admin:
            raise HTTPException(422, "请配置 MINA_WANDB_ADMIN_KEY 后运行完整测试")
        return run_checks(target, options, admin)

    @app.post("/api/checks/stream", dependencies=[Depends(require_same_origin_json)])
    def checks_stream(options: CheckInput):
        if options.mode == Mode.full and not admin:
            raise HTTPException(422, "请配置 MINA_WANDB_ADMIN_KEY 后运行完整测试")
        events = Queue()
        stop = Event()
        job_id = uuid4().hex
        with jobs_lock:
            jobs[job_id] = stop
        def execute():
            try:
                report = run_checks(target, options, admin, events.put, stop)
                events.put({"type": "complete", "report": report})
            except CheckStopped:
                events.put({"type": "stopped"})
            except Exception:
                events.put({"type": "error", "message": "自动测试中断，请重新运行。"})
            finally:
                with jobs_lock:
                    jobs.pop(job_id, None)
                events.put(None)
        def stream():
            Thread(target=execute, daemon=True).start()
            yield json.dumps({"type": "started", "id": job_id}) + "\n"
            while True:
                event = events.get()
                if event is None:
                    break
                yield json.dumps(event, ensure_ascii=False) + "\n"
        return StreamingResponse(stream(), media_type="application/x-ndjson",
                                 headers={"Cache-Control": "no-store"})

    @app.post("/api/checks/{job_id}/stop", dependencies=[Depends(require_same_origin_json)])
    def stop_checks(job_id: str):
        with jobs_lock:
            stop = jobs.get(job_id)
            if stop is None:
                raise HTTPException(404, "测试已结束")
            stop.set()
        return {"status": "stopping"}

    app.get("/api/manual")(manual.snapshot)
    @app.post("/api/manual/start", dependencies=[Depends(require_same_origin_json)])
    def manual_start(options: ManualStart):
        return manual.start(options.name)
    @app.post("/api/manual/log", dependencies=[Depends(require_same_origin_json)])
    def manual_log(options: ManualLog):
        return manual.log(options.increment)
    app.post("/api/manual/finish", dependencies=[Depends(require_same_origin_json)])(manual.finish)

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app
