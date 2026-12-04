import json
import logging
import re
from urllib.parse import quote

from pydantic import ValidationError

from mina_wandb.schemas.runs import Registration
from mina_wandb.wandb.grants import upload_url
from mina_wandb.services.errors import AccessDenied, Conflict, InvalidInput, NotFound, PayloadTooLarge, UnsupportedOperation
from mina_wandb.workspace.media import media_type, settings_from_config, valid_media
from mina_wandb.workspace.records import finite, parse_record
from mina_wandb.wandb.table_uploads import handle_artifact

logger = logging.getLogger(__name__)

FEATURES = {"serverInfo": {"cliVersionInfo": {"max_cli_version": "0.28.0"}, "features": [], "latestLocalVersion": "0.90.0"}}
SDK_METADATA_FILES = {"config.yaml", "requirements.txt", "wandb-metadata.json", "wandb-summary.json", "output.log"}


def stream_part(files, name):
    part = files.get(name) or {}
    rows = part.get("content") or []
    offset = part.get("offset", 0)
    if (not isinstance(rows, list) or not all(isinstance(line, str) for line in rows)
            or type(offset) is not int or not 0 <= offset <= 2**53 - len(rows)):
        raise ValueError("无效的文件流")
    return offset, rows


def identity(run):
    return {
        "id": run["id"], "name": run["id"], "displayName": run["name"],
        "project": {"id": run["project"], "name": run["project"],
                    "entity": {"id": run["entity"], "name": run["entity"]}},
        "entity": {"name": run["entity"]}, "state": run["state"],
        "sweepName": None, "config": json.dumps(run["config"]), "summaryMetrics": json.dumps(run["summary"]),
        "uploadHeaders": [], "gitConfig": None, "tags": [],
    }


PUBLIC_CONFIG = {
    "batch", "batch_size", "device", "epochs", "imgsz", "learning_rate", "lr0", "lrf", "max_epochs",
    "max_steps", "model_name", "momentum", "optimizer", "patience", "precision", "seed", "strategy",
    "weight_decay", "workers",
}


def public_config(raw):
    if not raw:
        return {}
    if isinstance(raw, str):
        try:
            raw = parse_record(raw)
        except ValueError:
            return {}
    if not isinstance(raw, dict):
        return {}
    result = {}
    for name in PUBLIC_CONFIG & raw.keys():
        value = raw[name]
        if isinstance(value, dict):
            value = value.get("value")
        if finite(value) or (isinstance(value, str) and len(value) <= 100):
            result[name] = value
    return result


def bound_run(store, auth, token, entity, project, key, *, allow_missing=False):
    if not isinstance(key, str) or not key:
        raise InvalidInput("无效的 Run ID")
    auth.run_writer(token, key)
    run = store.run(key)
    if run is None and allow_missing:
        return None
    if run is None or (run["entity"], run["project"]) != (entity, project):
        raise AccessDenied("运行与请求路径不匹配")
    return run

def graphql(store, auth, token, base, body):
    operation = body.get("operationName") or ""
    query = body.get("query") or ""
    variables = body.get("variables") or {}
    if not isinstance(variables, dict) or not isinstance(query, str):
        raise InvalidInput("无效的 GraphQL 请求")
    auth.run_writer(token)
    if not operation:
        named = re.match(r"\s*(?:query|mutation)\s+([A-Za-z_][A-Za-z_0-9]*)", query)
        operation = named[1] if named else ""
    if not operation and "".join(query.split()) == "query{viewer{id}}":
        return {"viewer": {"id": "writer"}}
    if operation in {"Viewer", "GetViewer", "ServerInfo", "ViewerServerInfo", "ProbeServerCapabilities"}:
        return {**FEATURES, "viewer": {"id": "writer", "username": "writer",
                "entity": "mina", "name": "Writer", "email": None, "flags": "{}", "teams": {"edges": []},
                "apiKeys": {"edges": []}, "admin": False}}
    if operation == "ArtifactType":
        return {"project": {"artifact": None}}
    if operation == "OrganizationCoreWeaveOrganizationID":
        return {"entity": {"organization": None}}
    if operation in {"UpsertBucket", "UpsertRun"}:
        run_id = variables.get("name") or variables.get("run") or variables.get("id")
        entity = variables.get("entity")
        project = variables.get("project") or variables.get("model")
        display = variables.get("displayName") or variables.get("display_name")
        try:
            registration = Registration(id=run_id, entity=entity if entity is not None else "mina",
                                        project=project, name=display)
        except ValidationError as exc:
            raise InvalidInput("无效的 Run ID、Entity、Project 或显示名称") from exc
        if auth.admin is None:
            run = store.register(registration.id, registration.entity, registration.project, registration.name)
        else:
            run = bound_run(store, auth, token, registration.entity, registration.project, registration.id)
        store.activate(run_id, display, public_config(variables.get("config")))
        store.set_visual_settings(run_id, settings_from_config(variables.get("config")))
        return {"upsertBucket": {"bucket": identity(store.run(run_id)), "inserted": run["state"] == "registered"}}
    if operation in {"RunResumeStatus", "RunResumeStatusWithRunQueues"}:
        run_id = variables.get("name") or variables.get("run")
        entity = variables.get("entity") or "mina"
        run = bound_run(store, auth, token, entity, variables.get("project"), run_id, allow_missing=auth.admin is None)
        if run is None:
            return {"model": {"bucket": None}}
        count = store.count(run_id)
        events, logs = store.stream_counts(run_id)
        bucket = ({
            **identity(run), "historyLineCount": count, "eventsLineCount": events,
            "logLineCount": logs, "historyTail": "[]", "eventsTail": "[]",
        } if count or events or logs else None)
        return {"model": {"bucket": bucket}}
    if operation in {"ClientIDMapping", "ServerFeatureQuery", "ServerFeaturesQuery", "TestServerCapabilities"}:
        return FEATURES
    if operation == "CreateRunFiles":
        run = bound_run(store, auth, token, variables.get("entity"), variables.get("project"), variables.get("run"))
        files = variables.get("files") or []
        if not isinstance(files, list) or not all(isinstance(name, str) for name in files):
            raise InvalidInput("文件名格式无效")
        return {"createRunFiles": {
            "runID": run["id"], "uploadHeaders": [],
            "files": [{"name": name, "uploadUrl": upload_url(base, auth,
                       f"/sdk-files/{run['id']}/{quote(name)}", f"run:{run['id']}:{name}"),
                       "uploadHeaders": [], "updatedAt": None}
                      for name in files if name in SDK_METADATA_FILES or media_type(name)],
        }}
    if (result := handle_artifact(store, auth, token, base, operation, variables)) is not None:
        return result
    logger.warning("Unsupported W&B operation %s", str(operation)[:100])
    raise UnsupportedOperation("W&B SDK 操作不在当前版本的兼容范围")


def sdk_file_type(store, auth, token, run_id, name, *, granted):
    if not granted:
        auth.run_writer(token, run_id)
    mime = media_type(name)
    if store.run(run_id) is None or (not mime and name not in SDK_METADATA_FILES):
        raise NotFound("Not Found")
    return mime


def save_sdk_file(store, run_id, name, mime, data):
    if not valid_media(mime, data):
        raise InvalidInput("不支持或损坏的可视化数据")
    if not store.save_visual_asset(run_id, name, mime, data):
        raise PayloadTooLarge("运行的可视化数据已达上限")


def ingest_stream(store, run_id, body):
    files = body.get("files") or {}
    try:
        offset, rows = stream_part(files, "wandb-history.jsonl")
        _, summary_rows = stream_part(files, "wandb-summary.json")
        console = stream_part(files, "output.log")
        system = stream_part(files, "wandb-events.jsonl")
        complete = body.get("complete", False)
        exitcode = body.get("exitcode", 0)
        if type(complete) is not bool or type(exitcode) is not int:
            raise ValueError("无效的文件流")
        summary = parse_record(summary_rows[-1]) if summary_rows else None
        store.ingest(
            run_id, offset=offset, rows=rows, summary=summary,
            complete=complete, exitcode=exitcode, console=console, system=system,
        )
    except (AttributeError, TypeError, ValueError) as exc:
        if isinstance(exc, Conflict):
            raise
        raise InvalidInput(str(exc)) from exc
