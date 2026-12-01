"""The private upload subset used when the W&B SDK logs visualization tables."""

import base64
import hashlib
import re
from uuid import uuid4
from urllib.parse import unquote

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

from mina_wandb.visuals import MAX_MEDIA, media_type, valid_media


SCHEMA = """
    CREATE TABLE IF NOT EXISTS visual_tables (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        client_id TEXT NOT NULL, collection TEXT NOT NULL, version INTEGER NOT NULL,
        digest TEXT NOT NULL, committed INTEGER NOT NULL DEFAULT 0,
        UNIQUE(run_id, client_id)
    );
    CREATE TABLE IF NOT EXISTS visual_table_entries (
        id TEXT PRIMARY KEY, table_id TEXT NOT NULL REFERENCES visual_tables(id) ON DELETE CASCADE,
        path TEXT NOT NULL, digest TEXT NOT NULL, mime TEXT NOT NULL,
        UNIQUE(table_id, path)
    );
"""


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


def payload_key(table_id, path):
    return f"table-artifact/{table_id}/{path}"


def table_reference(db, run_id, path):
    match = re.fullmatch(r"wandb-(client-)?artifact://([^/]+)/(.+)", path)
    if not match:
        return path
    local, identity, entry = match.groups()
    entry = unquote(entry)
    column = "client_id" if local else "id"
    row = db.execute(f"SELECT id FROM visual_tables WHERE run_id=? AND {column}=? AND committed=1",
                     (run_id, identity)).fetchone()
    return payload_key(row[0], entry) if row else None


def install_table_uploads(app, store, auth, signed_url, granted):
    with store.connection() as db:
        db.executescript(SCHEMA)

    def get_table(db, request, identity):
        if not isinstance(identity, str) or len(identity) > 160:
            raise HTTPException(422, "无效的表格上传标识")
        row = db.execute("SELECT * FROM visual_tables WHERE id=?", (identity,)).fetchone()
        if row is None:
            raise HTTPException(404, "表格上传不存在")
        auth.run_writer(request, row["run_id"])
        return row

    def get_entry(db, row, name, digest, mime):
        if not isinstance(digest, str) or len(digest) > 160:
            raise HTTPException(422, "无效的表格摘要")
        entry_id = uuid4().hex
        db.execute("INSERT INTO visual_table_entries VALUES (?,?,?,?,?) ON CONFLICT(table_id,path) DO NOTHING",
                   (entry_id, row["id"], name, digest, mime))
        entry = db.execute("SELECT * FROM visual_table_entries WHERE table_id=? AND path=?", (row["id"], name)).fetchone()
        if name == "wandb.manifest.json" and not entry["digest"] and digest and not row["committed"]:
            db.execute("UPDATE visual_table_entries SET digest=? WHERE id=?", (digest, entry["id"]))
            entry = db.execute("SELECT * FROM visual_table_entries WHERE id=?", (entry["id"],)).fetchone()
        if entry["digest"] != digest:
            raise HTTPException(409, "表格文件摘要冲突")
        return entry

    def file_result(request, entry):
        base = str(request.base_url).rstrip("/")
        return {
            "id": entry["id"], "name": entry["path"], "displayName": entry["path"],
            "storagePath": entry["path"], "uploadHeaders": [], "uploadMultipartUrls": None,
            "uploadUrl": signed_url(base, auth, f"/sdk-table-data/{entry['id']}", f"table:{entry['id']}"),
            "artifact": {"id": entry["table_id"]},
        }

    @app.put("/sdk-table-data/{entry_id}", include_in_schema=False)
    async def upload(entry_id: str, request: Request):
        if not granted(request, auth, f"table:{entry_id}"):
            raise HTTPException(403, "表格上传凭据无效")
        with store.connection() as db:
            entry = db.execute("SELECT e.*,t.run_id FROM visual_table_entries e JOIN visual_tables t ON e.table_id=t.id "
                               "WHERE e.id=?", (entry_id,)).fetchone()
        if entry is None:
            raise HTTPException(404, "表格文件不存在")
        data = bytearray()
        async for chunk in request.stream():
            if len(data) + len(chunk) > MAX_MEDIA:
                raise HTTPException(413, "可视化载荷超出上限")
            data.extend(chunk)
        raw = bytes(data)
        if not valid_media(entry["mime"], raw):
            raise HTTPException(422, "表格文件损坏")
        expected = entry["digest"]
        if expected:
            md5 = hashlib.md5(raw, usedforsecurity=False)
            actual = {md5.hexdigest(), base64.b64encode(md5.digest()).decode(), hashlib.sha256(raw).hexdigest()}
            if expected not in actual:
                raise HTTPException(422, "表格文件摘要不匹配")
        if not await run_in_threadpool(store.save_visual_asset, entry["run_id"],
                                       payload_key(entry["table_id"], entry["path"]), entry["mime"], raw):
            raise HTTPException(413, "运行的可视化数据已达上限")
        return {}

    def create(request, variables):
        config = variables.get("input", variables)
        if not isinstance(config, dict):
            raise HTTPException(422, "无效的表格定义")
        run_id = config.get("runName")
        kind = config.get("artifactTypeName")
        collection = config.get("artifactCollectionName")
        client_id = config.get("clientID")
        digest = config.get("digest")
        if (not isinstance(run_id, str) or kind not in ("run_table", "wandb-run-incremental-table")
                or not isinstance(collection, str) or not collection.startswith(f"run-{run_id}-") or len(collection) > 512
                or not isinstance(client_id, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", client_id)
                or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-fA-F]{32,64}", digest)):
            raise HTTPException(422, "仅接受 SDK 生成的 Run 表格")
        auth.run_writer(request, run_id)
        run = store.run(run_id)
        if run is None or run["entity"] != config.get("entityName") or run["project"] != config.get("projectName"):
            raise HTTPException(403, "表格与运行不匹配")
        with store.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM visual_tables WHERE run_id=? AND client_id=?", (run_id, client_id)).fetchone()
            if row is None:
                identity = uuid4().hex
                version = db.execute("SELECT count(*) FROM visual_tables WHERE run_id=? AND collection=?",
                                     (run_id, collection)).fetchone()[0]
                db.execute("INSERT INTO visual_tables(id,run_id,client_id,collection,version,digest) VALUES (?,?,?,?,?,?)",
                           (identity, run_id, client_id, collection, version, digest))
                row = db.execute("SELECT * FROM visual_tables WHERE id=?", (identity,)).fetchone()
            elif row["digest"] != digest or row["collection"] != collection:
                raise HTTPException(409, "表格已绑定到其他载荷")
        return {"createArtifact": {"artifact": {"id": row["id"], "state": "COMMITTED" if row["committed"] else "PENDING",
                "digest": row["digest"], "versionIndex": row["version"],
                "artifactSequence": {"id": row["collection"],
                                     "latestArtifact": {"id": row["id"], "versionIndex": row["version"]}}}}}

    def manifest(request, operation, variables):
        config = variables.get("input", variables)
        if not isinstance(config, dict):
            raise HTTPException(422, "无效的表格清单")
        with store.connection() as db:
            identity = config.get("artifactID")
            if operation == "UpdateArtifactManifest" and not identity:
                entry = db.execute("SELECT table_id,path FROM visual_table_entries WHERE id=?",
                                   (config.get("artifactManifestID"),)).fetchone()
                if not entry:
                    raise HTTPException(404, "表格清单不存在")
                identity = entry["table_id"]
            row = get_table(db, request, identity)
            entry = get_entry(db, row, "wandb.manifest.json", config.get("digest") or "", "application/json")
        field = "createArtifactManifest" if operation == "CreateArtifactManifest" else "updateArtifactManifest"
        return {field: {"artifactManifest": {"id": entry["id"], "file": file_result(request, entry)}}}

    def files(request, variables):
        config = variables.get("input", variables)
        specifications = config.get("artifactFiles") if isinstance(config, dict) else None
        if not isinstance(specifications, list) or len(specifications) > 512:
            raise HTTPException(422, "无效的表格文件列表")
        edges = []
        with store.connection() as db:
            for spec in specifications:
                if not isinstance(spec, dict):
                    raise HTTPException(422, "无效的表格文件")
                row = get_table(db, request, spec.get("artifactID") or spec.get("artifactId"))
                path = spec.get("name")
                mime = table_media_type(path)
                if mime is None:
                    raise HTTPException(422, "该文件不属于可视化表格")
                entry = get_entry(db, row, path, spec.get("md5") or spec.get("digest") or "", mime)
                edges.append({"node": file_result(request, entry)})
        return {"createArtifactFiles": {"files": {"edges": edges}}}

    def commit(request, variables):
        config = variables.get("input", variables)
        if not isinstance(config, dict):
            raise HTTPException(422, "无效的表格提交")
        with store.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            row = get_table(db, request, config.get("artifactID"))
            manifest_exists = db.execute("SELECT 1 FROM visual_assets WHERE run_id=? AND path=?",
                                         (row["run_id"], payload_key(row["id"], "wandb.manifest.json"))).fetchone()
            if not manifest_exists:
                raise HTTPException(409, "表格清单尚未上传")
            changed = db.execute("UPDATE visual_tables SET committed=1 WHERE id=? AND committed=0", (row["id"],)).rowcount
        if changed and (run := store.run(row["run_id"])):
            store._run_changed(run, visuals_changed=True)
        return {"commitArtifact": {"artifact": {"id": row["id"], "digest": row["digest"], "state": "COMMITTED"}}}

    def handle(request, operation, variables):
        if operation == "CreateArtifact":
            return create(request, variables)
        if operation in ("CreateArtifactManifest", "UpdateArtifactManifest"):
            return manifest(request, operation, variables)
        if operation == "CreateArtifactFiles":
            return files(request, variables)
        if operation == "CommitArtifact":
            return commit(request, variables)
        return None

    return handle
