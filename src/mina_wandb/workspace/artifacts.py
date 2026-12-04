import re
from urllib.parse import unquote

from sqlalchemy import select

from mina_wandb.models.tables import visual_tables


def payload_key(table_id, path):
    return f"table-artifact/{table_id}/{path}"


def table_reference(db, run_id, path):
    match = re.fullmatch(r"wandb-(client-)?artifact://([^/]+)/(.+)", path)
    if not match:
        return path
    local, identity, entry = match.groups()
    entry = unquote(entry)
    column = visual_tables.c.client_id if local else visual_tables.c.id
    table_id = db.scalar(select(visual_tables.c.id).where(
        visual_tables.c.run_id == run_id, column == identity, visual_tables.c.committed == 1,
    ))
    return payload_key(table_id, entry) if table_id is not None else None
