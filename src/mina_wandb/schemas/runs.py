from pydantic import BaseModel, Field

from mina_wandb.schemas.common import ProjectKey


class Registration(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    entity: ProjectKey = "mina"
    project: ProjectKey
    name: str | None = Field(default=None, min_length=1, max_length=200)
