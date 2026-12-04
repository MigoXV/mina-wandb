from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from mina_wandb.api.common.dependencies import EventsDep

router = APIRouter()


@router.get("/events", responses={200: {"content": {"text/event-stream": {}}}})
async def workspace_events(events: EventsDep):
    return StreamingResponse(events.stream(), media_type="text/event-stream", headers={
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
    })
