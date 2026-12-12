import json
from datetime import datetime, timezone

from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert

from mina_wandb.models.tables import annotations, runs
from mina_wandb.services.errors import InvalidInput, NotFound


def update_annotations(store, ids, fields, *, scope=None, batch=None, extra=None):
    ids = list(dict.fromkeys(ids))
    time = datetime.now(timezone.utc).isoformat()
    with store.connection(immediate=True) as db:
        query = select(runs.c.id, runs.c.entity, runs.c.project, annotations.c.tags, annotations.c.extra).select_from(
            runs.outerjoin(annotations, runs.c.id == annotations.c.run_id)
        ).where(runs.c.id.in_(ids))
        if scope:
            query = query.where(runs.c.entity == scope[0], runs.c.project == scope[1])
        records = db.execute(query).mappings().all()
        if len(records) != len(ids):
            raise NotFound("存在已删除或不属于本工程的运行")
        updates = []
        for record in records:
            values = dict(fields, updated_at=time)
            if "name" in values:
                name = values.pop("name").strip()
                if not name:
                    raise InvalidInput("运行名称不能为空")
                db.execute(update(runs).where(runs.c.id == record["id"]).values(name=name))
            if extra:
                values["extra"] = json.dumps({**json.loads(record["extra"] or "{}"), **extra})
            if batch:
                if batch.action in ("archive", "restore"):
                    values["archived"] = int(batch.action == "archive")
                else:
                    if not batch.tag:
                        raise InvalidInput("请提供标签")
                    old = json.loads(record["tags"] or "[]")
                    values["tags"] = old + [batch.tag] if batch.action == "tag" else [
                        tag for tag in old if tag != batch.tag]
            if "tags" in values:
                tags = list(dict.fromkeys(values["tags"]))
                if len(tags) > 64:
                    raise InvalidInput("每条运行最多 64 个标签")
                values["tags"] = json.dumps(tags, ensure_ascii=False)
            updates.append(dict(run_id=record["id"], **values))
        stmt = insert(annotations)
        db.execute(stmt.on_conflict_do_update(index_elements=["run_id"], set_={
            k: stmt.excluded[k] for k in updates[0] if k != "run_id"
        }), updates)
    if batch:
        store._projects_changed([scope])
    else:
        store.notify_run_changed(records[0], list_changed=True)
