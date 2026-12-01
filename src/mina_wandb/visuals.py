"""Run-scoped data sent by the SDK for visualization."""

import json
import math
import re

MAX_MEDIA = 64 * 1024 * 1024
MAX_RUN_MEDIA = 512 * 1024 * 1024
SUMMARY_OFFSET = 2**53 - 1
UPLOAD_OFFSET = SUMMARY_OFFSET - 1

SCHEMA = """
    CREATE TABLE IF NOT EXISTS visual_samples (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        key TEXT NOT NULL, offset INTEGER NOT NULL, step INTEGER NOT NULL,
        kind TEXT NOT NULL, value TEXT NOT NULL,
        PRIMARY KEY (run_id,key,offset)
    );
    CREATE TABLE IF NOT EXISTS visual_assets (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        path TEXT NOT NULL, size INTEGER NOT NULL, mime TEXT NOT NULL,
        digest TEXT NOT NULL, data BLOB NOT NULL,
        PRIMARY KEY (run_id,path)
    );
    CREATE TABLE IF NOT EXISTS run_visual_settings (
        run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        settings TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS run_console (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        offset INTEGER NOT NULL, line TEXT NOT NULL, PRIMARY KEY(run_id,offset)
    );
    CREATE TABLE IF NOT EXISTS run_system (
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        offset INTEGER NOT NULL, line TEXT NOT NULL, PRIMARY KEY(run_id,offset)
    );
"""

VISUAL_TYPES = {
    "image-file": "image", "images/separated": "image",
    "audio-file": "audio", "audio": "audio",
    "video-file": "video", "videos": "video",
    "html-file": "html", "html": "html",
    "table-file": "table", "incremental-table-file": "table", "partitioned-table": "table", "joined-table": "table",
    "histogram": "histogram", "plotly-file": "plotly", "bokeh-file": "bokeh",
    "object3D-file": "object3d", "object3D": "object3d",
    "molecule-file": "molecule", "molecule": "molecule", "graph-file": "graph",
    "eval-table": "external", "trace-tree": "external", "wb_trace_tree": "external",
}

IMAGE = {"png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
         "gif": "image/gif", "webp": "image/webp", "bmp": "image/bmp"}
AUDIO = {"wav": "audio/wav", "mp3": "audio/mpeg", "ogg": "audio/ogg",
         "flac": "audio/flac", "m4a": "audio/mp4", "aac": "audio/aac", "webm": "audio/webm"}
VIDEO = {"mp4": "video/mp4", "webm": "video/webm", "ogg": "video/ogg",
         "mov": "video/quicktime", "gif": "image/gif"}

MEDIA = {
    "images": {**IMAGE, "json": "application/json"}, "audio": AUDIO, "videos": VIDEO,
    "html": {"html": "text/html"}, "table": {"json": "application/json"},
    "plotly": {"json": "application/json"}, "bokeh": {"json": "application/json"},
    "graph": {"json": "application/json"}, "classes": {"json": "application/json"},
    "object3D": {"json": "application/json", "obj": "text/plain", "gltf": "application/json",
                 "glb": "application/octet-stream", "babylon": "application/json", "stl": "application/octet-stream"},
    "molecule": dict.fromkeys(("pdb", "pqr", "mmcif", "mcif", "cif", "sdf", "sd", "gro", "mol2", "mmtf", "mol"), "application/octet-stream"),
}


def media_type(path):
    if (not isinstance(path, str) or len(path) > 1024 or "\\" in path
            or any(ord(char) < 32 or ord(char) == 127 for char in path)):
        return None
    parts = path.split("/")
    if len(parts) < 3 or parts[0] != "media" or any(part in ("", ".", "..") for part in parts):
        return None
    if parts[1:3] == ["metadata", "boxes2D"] and len(parts) >= 4:
        return "application/json" if parts[-1].endswith(".boxes2D.json") else None
    _, separator, suffix = parts[-1].rpartition(".")
    return MEDIA.get(parts[1], {}).get(suffix.lower()) if separator else None


def uploaded_image(path):
    # The SDK may upload an image even when its callback logs at a step already closed.
    match = re.fullmatch(r"media/images/([^/]{1,200})_([0-9]{1,12})_[a-f0-9]{20}\.[a-z]+", path)
    if match is None:
        return None
    return match[1], int(match[2])


def finite_json(value):
    if isinstance(value, float) and not math.isfinite(value):
        return None
    if isinstance(value, list):
        return [finite_json(item) for item in value]
    if isinstance(value, dict):
        return {key: finite_json(item) for key, item in value.items()}
    return value


def array(value):
    return value if isinstance(value, list) else []


def display_values(record, prefix=""):
    for key, value in record.items():
        if key.startswith("_"):
            continue
        name = prefix + key
        if len(name) > 200:
            continue
        if isinstance(value, str) and len(value) <= 65536:
            yield name, "text", value
        elif isinstance(value, dict):
            kind = VISUAL_TYPES.get(value.get("_type")) if isinstance(value.get("_type"), str) else None
            if kind:
                yield name, kind, finite_json(value)
            elif "_type" not in value:
                yield from display_values(value, name + ".")
        elif isinstance(value, list) and value and all(isinstance(item, dict) for item in value):
            kinds = [VISUAL_TYPES.get(str(item.get("_type"))) for item in value]
            if kinds[0] and all(kind == kinds[0] for kind in kinds):
                yield name, kinds[0], finite_json(value)


def settings_from_config(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return {}
    if not isinstance(raw, dict):
        return {}
    wandb = raw.get("_wandb")
    if not isinstance(wandb, dict):
        return {}
    wandb = wandb.get("value", wandb)
    if not isinstance(wandb, dict):
        return {}
    definitions = {}
    for namespace in ("visualize", "viz"):
        charts = wandb.get(namespace)
        if not isinstance(charts, dict):
            continue
        for key, chart in charts.items():
            if not isinstance(chart, dict):
                continue
            options = chart.get("panel_config")
            if isinstance(options, dict) and isinstance(options.get("panelDefId"), str):
                table = key + "_table"
                query = options.get("userQuery")
                for field in array(query.get("queryFields")) if isinstance(query, dict) else []:
                    if not isinstance(field, dict):
                        continue
                    for child in array(field.get("fields")):
                        if isinstance(child, dict) and child.get("name") == "summaryTable":
                            for arg in array(child.get("args")):
                                if isinstance(arg, dict) and arg.get("name") == "tableKey" and isinstance(arg.get("value"), str):
                                    table = arg["value"]
                if len(table) > 200 or len(key) > 200:
                    continue
                fields = options.get("fieldSettings")
                strings = options.get("stringSettings")
                definitions[table] = {"name": key, "spec": options["panelDefId"][:256],
                                      "fields": fields if isinstance(fields, dict) else {},
                                      "strings": strings if isinstance(strings, dict) else {}}
            elif isinstance(chart.get("id"), str):
                definitions[key] = {"name": key, "spec": chart["id"], "fields": {}, "strings": {}}
    records = array(wandb.get("m"))
    metrics = {}
    for record in records:
        if not isinstance(record, dict) or not isinstance(record.get("1"), str):
            continue
        label = record["1"]
        step = record.get("4")
        index = record.get("5")
        if type(index) is int and 1 <= index <= len(records) and isinstance(records[index - 1], dict):
            step = records[index - 1].get("1")
        options = record.get("6")
        hidden = isinstance(options, dict) and bool(options.get("2"))
        if len(label) <= 200:
            metrics[label] = {"stepMetric": step if isinstance(step, str) and len(step) <= 200 else None, "hidden": hidden}
    return {"charts": finite_json(definitions), "metrics": metrics}


def system_scalars(record, prefix=""):
    for key, value in record.items():
        if key.startswith("_"):
            continue
        name = prefix + key
        if isinstance(value, dict):
            yield from system_scalars(value, name + ".")
        elif isinstance(value, (int, float)) and not isinstance(value, bool):
            try:
                valid = math.isfinite(value)
            except OverflowError:
                valid = False
            if valid and len(name) <= 190:
                yield "System/" + name.removeprefix("system."), value


def clean_log(line):
    # Keep the contents readable without terminal control sequences.
    return re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)", "", line)


def valid_media(mime, data):
    if not data:
        return False
    signatures = {
        "image/png": (b"\x89PNG\r\n\x1a\n",), "image/jpeg": (b"\xff\xd8",),
        "image/gif": (b"GIF87a", b"GIF89a"), "image/webp": (b"RIFF",), "image/bmp": (b"BM",),
        "audio/wav": (b"RIFF",), "audio/ogg": (b"OggS",), "video/ogg": (b"OggS",),
        "audio/flac": (b"fLaC",), "video/webm": (b"\x1a\x45\xdf\xa3",), "audio/webm": (b"\x1a\x45\xdf\xa3",),
    }
    if mime in signatures:
        return data.startswith(signatures[mime])
    if mime == "application/json":
        try:
            return isinstance(json.loads(data), (list, dict))
        except (UnicodeError, ValueError, RecursionError):
            return False
    if mime.startswith("text/"):
        try:
            data.decode("utf-8")
        except UnicodeError:
            return False
    return True
