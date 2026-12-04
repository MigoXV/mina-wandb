import base64
import json

from mina_wandb.schemas.projects import ProjectReference, ProjectSort, SortDirection
from mina_wandb.services.errors import InvalidInput


def read_project_cursor(cursor: str, sort: ProjectSort, direction: SortDirection):
    try:
        parts = json.loads(base64.b64decode(cursor, altchars=b"-_", validate=True))
        if not isinstance(parts, list):
            raise ValueError("Expected project cursor fields")
        field, order, value, entity, project = parts
        ProjectReference(entity=entity, project=project)
        if (field, order) == (sort, direction) and (
            (sort == "name" and isinstance(value, str) and value == project.lower())
            or (sort == "run_count" and type(value) is int and 0 <= value < 2**63)
            or (sort == "last_run_at" and (value is None or type(value) is int and -(2**63) <= value < 2**63))
        ):
            return value, entity, project
    except (ValueError, TypeError):
        pass
    raise InvalidInput("无效的项目排序游标")


def list_projects(store, search, cursor, limit, sort, direction):
    if sort is None:
        after = ("", "")
        if cursor is not None:
            try:
                entity, project = cursor.split("/", 1)
                ProjectReference(entity=entity, project=project)
                after = (entity, project)
            except ValueError as exc:
                raise InvalidInput("无效的项目游标") from exc
        return store.projects(search.strip(), after, limit)
    after = read_project_cursor(cursor, sort, direction) if cursor is not None else None
    items, next_key = store.sorted_projects(search.strip(), sort, direction, after, limit)
    next_cursor = base64.urlsafe_b64encode(json.dumps([sort, direction, *next_key]).encode()).decode() if next_key else None
    return {"items": items, "next_cursor": next_cursor}
