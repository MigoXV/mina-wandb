import base64
import hashlib
import re
from uuid import uuid4

from sqlalchemy import func, select, update
from sqlalchemy.dialects.sqlite import insert

from mina_wandb.models.tables import visual_assets, visual_table_entries, visual_tables
from mina_wandb.services.errors import AccessDenied, Conflict, InvalidInput, NotFound, PayloadTooLarge
from mina_wandb.wandb.grants import upload_url
from mina_wandb.workspace.artifacts import payload_key
from mina_wandb.workspace.media import media_type, valid_media


def table_media_type(path):
    mime = media_type(path)
    if mime:
        return mime
    if (isinstance(path, str) and len(path) <= 512
            and "\\" not in path and all(ord(char) >= 32 and ord(char) != 127 for char in path)
            and all(part not in ("", ".", "..") for part in path.split("/"))
            and path.endswith((".table.json", ".joined-table.json", ".partitioned-table.json", ".manifest.json"))):
        return "application/json"
    return None


def get_table(db, auth, key, identity):
    if not isinstance(identity, str) or len(identity) > 160:
        raise InvalidInput("无效的表格上传标识")
    row = db.execute(select(visual_tables).where(visual_tables.c.id == identity)).mappings().one_or_none()
    if row is None:
        raise NotFound("表格上传不存在")
    auth.run_writer(key, row["run_id"])
    return row

def get_entry(db, row, name, digest, mime):
    if not isinstance(digest, str) or len(digest) > 160:
        raise InvalidInput("无效的表格摘要")
    db.execute(insert(visual_table_entries).values(
        id=uuid4().hex, table_id=row["id"], path=name, digest=digest, mime=mime,
    ).on_conflict_do_nothing(index_elements=[visual_table_entries.c.table_id, visual_table_entries.c.path]))
    query = select(visual_table_entries).where(
        visual_table_entries.c.table_id == row["id"], visual_table_entries.c.path == name,
    )
    entry = db.execute(query).mappings().one()
    if name == "wandb.manifest.json" and not entry["digest"] and digest and not row["committed"]:
        db.execute(update(visual_table_entries).where(visual_table_entries.c.id == entry["id"]).values(digest=digest))
        entry = db.execute(query).mappings().one()
    if entry["digest"] != digest:
        raise Conflict("表格文件摘要冲突")
    return entry

def file_result(base, auth, entry):
    return {
        "id": entry["id"], "name": entry["path"], "displayName": entry["path"],
        "storagePath": entry["path"], "uploadHeaders": [], "uploadMultipartUrls": None,
        "uploadUrl": upload_url(base, auth, f"/sdk-table-data/{entry['id']}", f"table:{entry['id']}"),
        "artifact": {"id": entry["table_id"]},
    }



def read_entry(store, entry_id):
    with store.connection() as db:
        query = select(visual_table_entries, visual_tables.c.run_id).select_from(
            visual_table_entries.join(visual_tables),
        ).where(visual_table_entries.c.id == entry_id)
        entry = db.execute(query).mappings().one_or_none()
    if entry is None:
        raise NotFound("表格文件不存在")
    return entry


def save_entry(store, entry, raw):
    if not valid_media(entry["mime"], raw):
        raise InvalidInput("表格文件损坏")
    expected = entry["digest"]
    if expected:
        md5 = hashlib.md5(raw, usedforsecurity=False)
        actual = {md5.hexdigest(), base64.b64encode(md5.digest()).decode(), hashlib.sha256(raw).hexdigest()}
        if expected not in actual:
            raise InvalidInput("表格文件摘要不匹配")
    if not store.save_visual_asset(entry["run_id"], payload_key(entry["table_id"], entry["path"]), entry["mime"], raw):
        raise PayloadTooLarge("运行的可视化数据已达上限")


def create(store, auth, key, variables):
    config = variables.get("input", variables)
    if not isinstance(config, dict):
        raise InvalidInput("无效的表格定义")
    run_id = config.get("runName")
    kind = config.get("artifactTypeName")
    collection = config.get("artifactCollectionName")
    client_id = config.get("clientID")
    digest = config.get("digest")
    if (not isinstance(run_id, str) or kind not in ("run_table", "wandb-run-incremental-table")
            or not isinstance(collection, str) or not collection.startswith(f"run-{run_id}-") or len(collection) > 512
            or not isinstance(client_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", client_id)
            or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{32,64}", digest)):
        raise InvalidInput("仅接受 SDK 生成的 Run 表格")
    auth.run_writer(key, run_id)
    run = store.run(run_id)
    if run is None or run["entity"] != config.get("entityName") or run["project"] != config.get("projectName"):
        raise AccessDenied("表格与运行不匹配")
    with store.connection(immediate=True) as db:
        query = select(visual_tables).where(visual_tables.c.run_id == run_id, visual_tables.c.client_id == client_id)
        row = db.execute(query).mappings().one_or_none()
        if row is None:
            identity = uuid4().hex
            version = db.scalar(select(func.count()).select_from(visual_tables).where(
                visual_tables.c.run_id == run_id, visual_tables.c.collection == collection,
            ))
            db.execute(insert(visual_tables).values(
                id=identity, run_id=run_id, client_id=client_id, collection=collection, version=version, digest=digest,
            ))
            row = db.execute(query).mappings().one()
        elif row["digest"] != digest or row["collection"] != collection:
            raise Conflict("表格已绑定到其他载荷")
    return {"createArtifact": {"artifact": {"id": row["id"], "state": "COMMITTED" if row["committed"] else "PENDING",
            "digest": row["digest"], "versionIndex": row["version"],
            "artifactSequence": {"id": row["collection"],
                                 "latestArtifact": {"id": row["id"], "versionIndex": row["version"]}}}}}

def manifest(store, auth, key, base, operation, variables):
    config = variables.get("input", variables)
    if not isinstance(config, dict):
        raise InvalidInput("无效的表格清单")
    with store.connection(immediate=True) as db:
        identity = config.get("artifactID")
        if operation == "UpdateArtifactManifest" and not identity:
            identity = db.scalar(select(visual_table_entries.c.table_id).where(
                visual_table_entries.c.id == config.get("artifactManifestID"),
            ))
            if identity is None:
                raise NotFound("表格清单不存在")
        row = get_table(db, auth, key, identity)
        entry = get_entry(db, row, "wandb.manifest.json", config.get("digest") or "", "application/json")
    field = "createArtifactManifest" if operation == "CreateArtifactManifest" else "updateArtifactManifest"
    return {field: {"artifactManifest": {"id": entry["id"], "file": file_result(base, auth, entry)}}}

def files(store, auth, key, base, variables):
    config = variables.get("input", variables)
    specifications = config.get("artifactFiles") if isinstance(config, dict) else None
    if not isinstance(specifications, list) or len(specifications) > 512:
        raise InvalidInput("无效的表格文件列表")
    edges = []
    with store.connection(immediate=True) as db:
        for spec in specifications:
            if not isinstance(spec, dict):
                raise InvalidInput("无效的表格文件")
            row = get_table(db, auth, key, spec.get("artifactID") or spec.get("artifactId"))
            path = spec.get("name")
            mime = table_media_type(path)
            if mime is None:
                raise InvalidInput("该文件不属于可视化表格")
            entry = get_entry(db, row, path, spec.get("md5") or spec.get("digest") or "", mime)
            edges.append({"node": file_result(base, auth, entry)})
    return {"createArtifactFiles": {"files": {"edges": edges}}}

def commit(store, auth, key, variables):
    config = variables.get("input", variables)
    if not isinstance(config, dict):
        raise InvalidInput("无效的表格提交")
    with store.connection(immediate=True) as db:
        row = get_table(db, auth, key, config.get("artifactID"))
        manifest = select(visual_assets.c.path).where(
            visual_assets.c.run_id == row["run_id"],
            visual_assets.c.path == payload_key(row["id"], "wandb.manifest.json"),
        )
        if not db.scalar(select(manifest.exists())):
            raise Conflict("表格清单尚未上传")
        changed = db.execute(update(visual_tables).where(
            visual_tables.c.id == row["id"], visual_tables.c.committed == 0,
        ).values(committed=1)).rowcount
    if changed and (run := store.run(row["run_id"])):
        store.notify_run_changed(run, visuals_changed=True)
    return {"commitArtifact": {"artifact": {"id": row["id"], "digest": row["digest"], "state": "COMMITTED"}}}

def handle_artifact(store, auth, key, base, operation, variables):
    if operation == "CreateArtifact":
        return create(store, auth, key, variables)
    if operation in ("CreateArtifactManifest", "UpdateArtifactManifest"):
        return manifest(store, auth, key, base, operation, variables)
    if operation == "CreateArtifactFiles":
        return files(store, auth, key, base, variables)
    if operation == "CommitArtifact":
        return commit(store, auth, key, variables)
    return None
