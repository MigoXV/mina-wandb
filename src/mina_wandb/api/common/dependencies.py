import base64
from typing import Annotated

from fastapi import Depends, HTTPException, Request

from mina_wandb.services.credentials import Credentials
from mina_wandb.services.events import WorkspaceEvents
from mina_wandb.workspace.store import Store


def get_store(request: Request) -> Store:
    return request.app.state.store


def get_credentials(request: Request) -> Credentials:
    return request.app.state.credentials


def get_events(request: Request) -> WorkspaceEvents:
    return request.app.state.events


StoreDep = Annotated[Store, Depends(get_store)]
CredentialsDep = Annotated[Credentials, Depends(get_credentials)]
EventsDep = Annotated[WorkspaceEvents, Depends(get_events)]


def request_key(request: Request) -> str:
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer":
        return token
    if scheme.lower() == "basic":
        try:
            return base64.b64decode(token, validate=True).decode().partition(":")[2]
        except (ValueError, UnicodeError):
            return ""
    return ""


def require_admin(request: Request, credentials: CredentialsDep) -> None:
    if not credentials.allows_admin(request_key(request)):
        raise HTTPException(401, "需要管理凭据")
