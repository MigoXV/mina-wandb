from fastapi import Request
from fastapi.responses import JSONResponse

from mina_wandb.services.errors import (
    AccessDenied, Conflict, InvalidInput, NotFound, PayloadTooLarge, ServiceError, UnsupportedOperation,
)

STATUS_CODES = {
    InvalidInput: 422,
    NotFound: 404,
    AccessDenied: 403,
    PayloadTooLarge: 413,
    UnsupportedOperation: 400,
    Conflict: 409,
}


async def service_error(_request: Request, error: ServiceError) -> JSONResponse:
    return JSONResponse({"detail": str(error)}, status_code=STATUS_CODES[type(error)])
