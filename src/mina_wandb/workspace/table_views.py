"""Materialize bounded SDK table views while preserving run-scoped media references."""

import json
import re
from itertools import chain, filterfalse

from sqlalchemy import select

from mina_wandb.models.tables import visual_assets
from mina_wandb.workspace.artifacts import table_reference

MAX_TABLE_ROWS = 10000


def artifact_root(path):
    match = re.match(r"^(wandb-(?:client-)?artifact://[^/]+)/", path)
    return match[1] if match else ""


def scoped(root, path):
    return root + "/" + path if root and not path.startswith("wandb-") else path


def scope_cells(value, root):
    if isinstance(value, list):
        return [scope_cells(item, root) for item in value]
    if isinstance(value, dict):
        result = {key: scope_cells(item, root) for key, item in value.items()}
        if isinstance(value.get("_type"), str) and isinstance(value.get("path"), str):
            result["path"] = scoped(root, value["path"])
        return result
    return value


def read_json(db, run_id, path):
    resolved = table_reference(db, run_id, path)
    if not resolved:
        return None
    data = db.scalar(select(visual_assets.c.data).where(
        visual_assets.c.run_id == run_id, visual_assets.c.path == resolved, visual_assets.c.mime == "application/json",
    ))
    return json.loads(data, parse_constant=lambda _: None) if data is not None else None


def concat(tables):
    tables = iter(tables)
    first = next(tables, None)
    if first is None:
        return None
    rows = []
    for table in chain((first,), tables):
        if table is None or table["columns"] != first["columns"]:
            return None
        rows.extend(table["data"][:MAX_TABLE_ROWS - len(rows)])
        if len(rows) >= MAX_TABLE_ROWS:
            break
    return {"columns": first["columns"], "data": rows}


def join(left, right, key):
    if not left or not right:
        return None
    keys = [key, key] if isinstance(key, str) else key
    if not isinstance(keys, list) or len(keys) != 2:
        return None
    if keys[0] not in left["columns"] or keys[1] not in right["columns"]:
        return None
    first = left["columns"].index(keys[0])
    second = right["columns"].index(keys[1])
    index = {}
    for row in right["data"]:
        if len(row) > second:
            index.setdefault(json.dumps(row[second], sort_keys=True), []).append(row)
    rows = []
    columns = ["left." + col for col in left["columns"]] + ["right." + col for col in right["columns"]]
    for row in left["data"]:
        if len(row) <= first:
            continue
        for match in index.get(json.dumps(row[first], sort_keys=True), ()):
            rows.append(row + match)
            if len(rows) >= MAX_TABLE_ROWS:
                break
        if len(rows) >= MAX_TABLE_ROWS:
            break
    return {"columns": columns, "data": rows}


def take_table(db, run_id, path, depth=0):
    if depth > 5:
        return None
    payload = read_json(db, run_id, path)
    if not isinstance(payload, dict):
        return None
    root = artifact_root(path)
    columns, rows = payload.get("columns"), payload.get("data")
    if isinstance(columns, list) and all(isinstance(col, str) for col in columns) and isinstance(rows, list):
        return {"columns": columns, "data": [scope_cells(row, root) for row in rows[:MAX_TABLE_ROWS] if isinstance(row, list)]}
    parts = payload.get("parts_path")
    if root and isinstance(parts, str) and parts:
        manifest = read_json(db, run_id, scoped(root, "wandb.manifest.json"))
        if not isinstance(manifest, dict) or not isinstance(manifest.get("contents"), dict):
            return None
        paths = sorted(entry for entry in manifest["contents"]
                       if entry.startswith(parts.rstrip("/") + "/") and entry.endswith(".table.json"))
        return concat(take_table(db, run_id, scoped(root, entry), depth + 1) for entry in paths[:512])
    left, right = payload.get("table1"), payload.get("table2")
    if root and isinstance(left, str) and isinstance(right, str):
        return join(take_table(db, run_id, scoped(root, left), depth + 1),
                    take_table(db, run_id, scoped(root, right), depth + 1), payload.get("join_key"))
    return None


def sample_table(db, run_id, sample):
    if not isinstance(sample, dict):
        return None
    found = None
    for name in ("artifact_path", "path"):
        path = sample.get(name)
        if isinstance(path, str) and (found := take_table(db, run_id, path)) is not None:
            break
    prior = sample.get("previous_increments_paths")
    if found is not None and isinstance(prior, list) and prior:
        older = (take_table(db, run_id, entry) for entry in prior[-256:] if isinstance(entry, str))
        return concat(chain(filterfalse(lambda table: table is None, older), (found,)))
    return found
