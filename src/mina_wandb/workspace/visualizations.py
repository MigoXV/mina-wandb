import json

from sqlalchemy import select

from mina_wandb.models.tables import visual_samples
from mina_wandb.services.errors import NotFound
from mina_wandb.workspace.artifacts import table_reference
from mina_wandb.workspace.table_views import sample_table


def read_table(store, run_id, key, offset, cursor, limit):
    store.require_run(run_id)
    with store.connection() as db:
        value = db.scalar(select(visual_samples.c.value).where(
            visual_samples.c.run_id == run_id, visual_samples.c.key == key,
            visual_samples.c.offset == offset, visual_samples.c.kind == "table",
        ))
        table = sample_table(db, run_id, json.loads(value)) if value is not None else None
    if table is None:
        raise NotFound("未收到表格载荷，或来源位于此服务之外。")
    count = len(table["data"])
    end = min(cursor + limit, count)
    return {"columns": table["columns"], "data": table["data"][cursor:end], "total": count,
            "next_cursor": end if end < count else None}


def read_asset(store, run_id, path):
    store.require_run(run_id)
    with store.connection() as db:
        path = table_reference(db, run_id, path)
    item = store.visual_asset(run_id, path) if path is not None else None
    if item is None:
        raise NotFound("未收到该可视化数据")
    return item
