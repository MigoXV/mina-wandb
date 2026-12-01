import json
import re
from typing import Annotated

from fastapi import HTTPException, Query, Request
from fastapi.responses import Response
from mina_wandb.web.table_uploads import table_reference
from mina_wandb.web.table_views import MAX_TABLE_ROWS, sample_table


def install_visuals(app, store, require_run):
    @app.get("/api/v1/runs/{run_id}/visuals")
    def catalog(run_id: str):
        require_run(run_id)
        return store.visual_catalog(run_id)

    @app.get("/api/v1/runs/{run_id}/visual-samples")
    def samples(run_id: str, key: Annotated[str, Query(min_length=1, max_length=200)],
                kind: Annotated[str | None, Query(max_length=32)] = None,
                cursor: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
                limit: Annotated[int, Query(ge=1, le=100)] = 20):
        require_run(run_id)
        return store.visual_samples(run_id, key, cursor, limit, kind)

    @app.get("/api/v1/runs/{run_id}/logs")
    def console(run_id: str, cursor: Annotated[int | None, Query(ge=0, le=2**53-1)] = None,
                limit: Annotated[int, Query(ge=1, le=500)] = 150):
        require_run(run_id)
        return store.console(run_id, cursor, limit)

    @app.get("/api/v1/runs/{run_id}/visual-table")
    def table(run_id: str, key: Annotated[str, Query(min_length=1, max_length=200)],
              offset: Annotated[int, Query(ge=0, le=2**53-1)],
              cursor: Annotated[int, Query(ge=0, le=MAX_TABLE_ROWS)] = 0,
              limit: Annotated[int, Query(ge=1, le=MAX_TABLE_ROWS)] = 25):
        require_run(run_id)
        with store.connection() as db:
            row = db.execute("SELECT value FROM visual_samples WHERE run_id=? AND key=? AND offset=? AND kind='table'",
                             (run_id, key, offset)).fetchone()
            table = sample_table(db, run_id, json.loads(row["value"])) if row else None
        if table is None:
            raise HTTPException(404, "未收到表格载荷，或来源位于此服务之外。")
        count = len(table["data"])
        end = min(cursor + limit, count)
        return {"columns": table["columns"], "data": table["data"][cursor:end], "total": count,
                "next_cursor": end if end < count else None}

    @app.get("/api/v1/runs/{run_id}/visual-asset")
    def asset(run_id: str, path: Annotated[str, Query(min_length=1, max_length=1024)], request: Request):
        require_run(run_id)
        with store.connection() as db:
            path = table_reference(db, run_id, path)
        item = store.visual_asset(run_id, path) if path is not None else None
        if item is None:
            raise HTTPException(404, "未收到该可视化数据")
        return asset_response(request, item)


def asset_response(request, item):
    data = item["data"]
    headers = {"ETag": '"' + item["digest"] + '"', "Accept-Ranges": "bytes",
               "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-cache",
               "Content-Security-Policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:"}
    if request.headers.get("if-none-match") == headers["ETag"]:
        return Response(status_code=304, headers=headers)
    byte_range = request.headers.get("range")
    if byte_range is not None:
        start, end = select_range(byte_range, len(data))
        headers["Content-Range"] = f"bytes {start}-{end}/{len(data)}"
        return Response(data[start:end + 1], status_code=206, media_type=item["mime"], headers=headers)
    return Response(data, media_type=item["mime"], headers=headers)


def select_range(header, size):
    match = re.fullmatch(r"bytes=(\d{0,16})-(\d{0,16})", header)
    if match:
        lower, upper = match.groups()
        if lower:
            start, end = int(lower), min(int(upper), size - 1) if upper else size - 1
            if start <= end:
                return start, end
        elif upper and int(upper):
            return max(0, size - int(upper)), size - 1
    raise HTTPException(416, "不可用的字节范围", headers={"Content-Range": f"bytes */{size}"})
