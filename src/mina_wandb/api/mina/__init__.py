from fastapi import APIRouter

from mina_wandb.api.mina import events, projects, runs, shares, visuals

MINA_API_PREFIX = "/mina/api/v1"
router = APIRouter(prefix=MINA_API_PREFIX)
for resource in (projects, runs, visuals, shares, events):
    router.include_router(resource.router)
