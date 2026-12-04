import re

from fastapi import HTTPException, Request
from fastapi.responses import Response


def asset_response(request: Request, item) -> Response:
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
