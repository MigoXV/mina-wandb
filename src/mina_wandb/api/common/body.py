from fastapi import HTTPException, Request

from mina_wandb.workspace.records import parse_record

MAX_BODY_BYTES = 16 * 1024 * 1024


async def read_body(request: Request, limit: int, detail: str | None = None, *, collect: bool = True) -> bytes:
    size = 0
    data = bytearray()
    async for part in request.stream():
        size += len(part)
        if size > limit:
            raise HTTPException(413, detail)
        if collect:
            data.extend(part)
    return bytes(data)


async def bounded_json(request: Request):
    data = await read_body(request, MAX_BODY_BYTES, "请求体超过上限")
    try:
        return parse_record(data)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
