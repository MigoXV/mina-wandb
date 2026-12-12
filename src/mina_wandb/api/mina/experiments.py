import csv
import io

from fastapi import APIRouter, Depends, Request
from fastapi.responses import StreamingResponse

from mina_wandb.api.common.dependencies import CredentialsDep, StoreDep, request_key, require_admin
from mina_wandb.schemas.common import ProjectKey
from mina_wandb.schemas.experiments import Annotation, Batch, Comparison, Metric, Query
from mina_wandb.services.errors import InvalidInput
from mina_wandb.workspace.annotations import update_annotations
from mina_wandb.workspace.experiments import catalog, compare, query, settings

router = APIRouter()
ROOT = "/projects/{entity}/{project}"
ADMIN = [Depends(require_admin)]


@router.get(ROOT + "/run-fields")
def fields(entity: ProjectKey, project: ProjectKey, store: StoreDep, request: Request, credentials: CredentialsDep):
    with store.connection() as db:
        result = catalog(db, entity, project)
    return {**result, "can_manage": credentials.allows_admin(request_key(request))}


@router.get(ROOT + "/metric-settings")
def get_settings(entity: ProjectKey, project: ProjectKey, store: StoreDep):
    with store.connection() as db:
        return settings(db, entity, project)


@router.put(ROOT + "/metric-settings", dependencies=ADMIN)
def save_settings(entity: ProjectKey, project: ProjectKey, body: Metric, store: StoreDep):
    with store.connection(immediate=True) as db:
        settings(db, entity, project)
        db.exec_driver_sql("INSERT OR REPLACE INTO metric_settings VALUES (?,?,?)",
                           (entity, project, body.model_dump_json()))
    store._projects_changed([(entity, project)])
    return body


@router.post(ROOT + "/runs/query")
def search(entity: ProjectKey, project: ProjectKey, body: Query, store: StoreDep):
    with store.connection() as db:
        return query(db, entity, project, body)


@router.post(ROOT + "/runs/compare")
def comparison(entity: ProjectKey, project: ProjectKey, body: Comparison, store: StoreDep):
    with store.connection() as db:
        return compare(db, entity, project, body)


def csv_value(value):
    if isinstance(value, list):
        value = ", ".join(value)
    if isinstance(value, str) and value.lstrip().startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


@router.post(ROOT + "/runs/export")
def export(entity: ProjectKey, project: ProjectKey, body: Query, store: StoreDep):
    if body.ids_only:
        raise InvalidInput("请选择导出字段")
    keys = list(dict.fromkeys(["id", "name", *body.fields]))
    with store.connection() as db:
        query(db, entity, project, body.model_copy(update={"limit": 1, "group": None, "cursor": None}))

    def stream():
        with store.connection() as db:
            buf = io.StringIO()
            writer = csv.writer(buf)
            buf.write("\ufeff")
            writer.writerow([csv_value(key) for key in keys])
            for row in query(db, entity, project, body, export=True):
                writer.writerow([csv_value(row[k]) for k in keys])
                if buf.tell() > 65536:
                    yield buf.getvalue()
                    buf.seek(0)
                    buf.truncate()
            yield buf.getvalue()

    return StreamingResponse(stream(), media_type="text/csv",
                             headers={"Content-Disposition": "attachment; filename=runs.csv"})


@router.patch("/runs/{run_id}/metadata", dependencies=ADMIN)
def edit(run_id: ProjectKey, body: Annotation, store: StoreDep):
    update_annotations(store, [run_id], body.model_dump(exclude_none=True))
    return {"id": run_id}


@router.post(ROOT + "/runs/batch", dependencies=ADMIN)
def batch(entity: ProjectKey, project: ProjectKey, body: Batch, store: StoreDep):
    update_annotations(store, body.ids, {}, scope=(entity, project), batch=body)
    return {"updated": len(set(body.ids))}
