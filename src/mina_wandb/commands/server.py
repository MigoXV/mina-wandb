import asyncio
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import FastAPI

from mina_wandb.api import mina, system
from mina_wandb.api.common.errors import service_error
from mina_wandb.api.wandb.routes import router as wandb_router
from mina_wandb.services.credentials import Credentials
from mina_wandb.services.errors import ServiceError
from mina_wandb.services.events import WorkspaceEvents
from mina_wandb.workspace.store import Store
from mina_wandb.workspace.statistics import backfill

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


@asynccontextmanager
async def lifespan(app):
    task = asyncio.create_task(backfill(app.state.store))
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


def create_app(db_path=None, secret=None, admin=None, dist=WEB_DIST):
    app = FastAPI(title="Mina 训练可视化", lifespan=lifespan)
    app.state.credentials = Credentials(
        secret if secret is not None else os.getenv("MINA_WANDB_SECRET") or None,
        admin if admin is not None else os.getenv("MINA_WANDB_ADMIN_KEY") or None,
    )
    events = WorkspaceEvents()
    app.state.events = events
    app.state.store = Store(
        Path(db_path or os.environ.get("MINA_WANDB_DB", "data-bin/experiments.sqlite3")),
        publish=events.publish,
    )
    app.add_exception_handler(ServiceError, service_error)
    for router in (system.router, mina.router, wandb_router, system.fallback):
        app.include_router(router)
    if dist is not None:
        app.frontend("/", directory=dist, fallback="index.html")
    return app
