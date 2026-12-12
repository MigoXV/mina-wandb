"""One project-scoped field vocabulary for the grid, groups, comparison and CSV."""

import base64
import hashlib
import json

from mina_wandb.schemas.experiments import Metric, Query, Sort
from mina_wandb.services.errors import InvalidInput, NotFound

BASE = {
    "id": "r.id", "name": "r.name", "state": "r.state", "created_at": "r.created_at",
    "tags": "coalesce(a.tags,'[]')", "notes": "a.notes", "run_group": "a.run_group",
    "job_type": "a.job_type", "archived": "coalesce(a.archived,0)",
    "reported_at": "a.reported_at", "updated_at": "a.updated_at",
}
STATS = {"last": "last", "min": "low", "max": "high", "mean": "average", "count": "samples"}
SOURCE = """ FROM runs r LEFT JOIN run_annotations a ON r.id=a.run_id
             LEFT JOIN stats_progress p ON p.run_id=r.id """
SCOPE = "r.entity=:entity AND r.project=:project"
PENDING = """coalesce(p.pending, EXISTS(SELECT 1 FROM history h WHERE h.run_id=r.id)
                              OR EXISTS(SELECT 1 FROM run_system s WHERE s.run_id=r.id))"""


def settings(db, entity, project):
    record = db.exec_driver_sql("""
        SELECT s.settings FROM projects j LEFT JOIN metric_settings s USING(entity,project)
        WHERE j.entity=? AND j.project=?""", (entity, project)).first()
    if not record:
        raise NotFound("工程不存在")
    if record[0]:
        return Metric.model_validate_json(record[0])
    return Metric()


def catalog(db, entity, project):
    policy = settings(db, entity, project)
    params = {"entity": entity, "project": project}
    fields = []
    for kind, col in (("config", "r.config"), ("summary", "r.summary"), ("extra", "a.extra")):
        rows = db.exec_driver_sql(f"""
            SELECT j.key, count(*), count(distinct j.value), min(typeof(j.value)!='text')
            {SOURCE} JOIN json_each({col}) j WHERE {SCOPE} GROUP BY j.key""", params)
        for name, count, distinct, numeric in rows:
            fields.append(dict(key=f"{kind}:{name}", count=count, distinct=distinct, numeric=bool(numeric)))
    metrics = db.exec_driver_sql(f"""
        SELECT m.metric, count(*), count(distinct m.last),count(distinct m.low),
               count(distinct m.high),count(distinct m.average),count(distinct m.samples),
               count(distinct m.low_step),count(distinct m.high_step)
        {SOURCE} JOIN metric_stats m ON m.run_id=r.id
        WHERE {SCOPE} AND p.pending=0 GROUP BY m.metric""", params).all()
    for name, count, *counts in metrics:
        kinds = dict(zip(STATS, counts))
        if name == policy.primary and policy.direction != "none":
            kinds["best"] = kinds[policy.direction]
            kinds["step"] = counts[-2 if policy.direction == "min" else -1]
        for kind, distinct in kinds.items():
            fields.append(dict(key=f"{kind}:{name}", count=count, distinct=distinct, numeric=True))
    states = dict(db.exec_driver_sql(
        f"SELECT r.state,count(*) {SOURCE} WHERE {SCOPE} GROUP BY r.state", params).all())
    pending = db.exec_driver_sql(f"SELECT count(*) {SOURCE} WHERE {SCOPE} AND {PENDING}", params).scalar()
    return dict(settings=policy, fields=fields, states=states, total=sum(states.values()), pending=pending)


def expression(key, policy, params):
    if key in BASE:
        return BASE[key]
    kind, sep, name = key.partition(":")
    if not sep or not name:
        raise InvalidInput("无效字段")
    arg = "key" + str(len(params))
    params[arg] = name
    if kind in ("config", "summary", "extra"):
        col = {"config": "r.config", "summary": "r.summary", "extra": "a.extra"}[kind]
        return f"(SELECT j.value FROM json_each({col}) j WHERE j.key=:{arg})"
    column = STATS.get(kind)
    if kind in ("best", "step"):
        if name != policy.primary or policy.direction == "none":
            return "NULL"
        column = STATS[policy.direction] + ("_step" if kind == "step" else "")
    if not column:
        raise InvalidInput("未知的指标统计类型")
    return f"""(SELECT m.{column} FROM metric_stats m
                 WHERE m.run_id=r.id AND m.metric=:{arg} AND p.pending=0)"""


def predicate(condition, expr, params, i):
    op = condition.op
    if op == "missing":
        return f"{expr} IS NULL"
    if op == "present":
        return f"{expr} IS NOT NULL"
    key = f"v{i}"
    val = condition.value
    if isinstance(val, str) and len(val) > 4000:
        raise InvalidInput("筛选条件过长")
    params[key] = val
    if op == "tag":
        if condition.field != "tags":
            raise InvalidInput("标签筛选需要标签字段")
        return f"EXISTS(SELECT 1 FROM json_each(a.tags) WHERE value=:{key})"
    if op == "contains":
        return f"instr(lower({expr}),lower(:{key}))>0"
    symbol = {"eq": "=", "ne": "!=", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[op]
    if isinstance(val, float):
        return f"(typeof({expr}) IN ('integer','real') AND {expr}{symbol}:{key})"
    return f"{expr}{symbol}:{key}"


def resume(cursor, signature, order, params):
    try:
        token = json.loads(base64.urlsafe_b64decode(cursor))
        if (not isinstance(token, list) or len(token) != len(order)+1 or token[0] != signature
                or any(v is not None and not isinstance(v, (str, float, int)) for v in token[1:])):
            raise ValueError
    except (ValueError, TypeError):
        raise InvalidInput("分页条件已变更，请重新查询") from None
    clauses, prefix = [], []
    for i, (key, desc) in enumerate(order):
        val = token[i+1]
        if isinstance(val, int) and abs(val) >= 2**63:
            raise InvalidInput("无效游标")
        params[f"after{i}"] = val
        if val is not None:
            later = f"({key} IS NULL OR {key}{'<' if desc else '>'}:after{i})"
            clauses.append(" AND ".join([*prefix, later]))
        prefix.append(f"{key} IS :after{i}")
    if not clauses:
        raise InvalidInput("无效游标")
    return " WHERE (" + " OR ".join(clauses) + ")"


def query(db, entity, project, q: Query, *, export=False):
    if not q.ids_only and q.limit > 100:
        raise InvalidInput("每页最多读取 100 条完整记录")
    policy = settings(db, entity, project)
    params = {"entity": entity, "project": project}
    where = [SCOPE]
    if q.archive != "all":
        where.append(BASE["archived"] + ("=1" if q.archive == "archived" else "=0"))
    if q.search.strip():
        params["search"] = q.search.strip()
        where.append("(instr(lower(r.name),lower(:search)) OR instr(lower(r.id),lower(:search)))")
    if q.ids is not None:
        params["ids"] = json.dumps(q.ids)
        where.append("r.id IN (SELECT value FROM json_each(:ids))")
    if q.filters:
        conditions = [predicate(f, expression(f.field, policy, params), params, i)
                      for i, f in enumerate(q.filters)]
        where.append("(" + (" AND " if q.logic == "and" else " OR ").join(conditions) + ")")
    source = SOURCE + " WHERE " + " AND ".join(where)
    sorts = ([Sort(field=q.group)] if q.group else []) + (q.sort or [Sort(field="created_at", desc=True)])
    sorts.append(Sort(field="id", desc=True))
    columns = ["id"] if q.ids_only else list(dict.fromkeys([*BASE, *q.fields]))
    keys = list(dict.fromkeys(columns + [s.field for s in sorts] + ([q.aggregate] if q.aggregate else [])))
    aliases = {key: f"c{i}" for i, key in enumerate(keys)}
    select = [f"{expression(k, policy, params)} AS {aliases[k]}" for k in keys]
    select.append(f"{PENDING} AS pending")
    base = "SELECT " + ",".join(select) + source
    order = [(aliases[s.field], s.desc) for s in sorts]
    ordering = ", ".join(f"{k} IS NULL,{k} {'DESC' if desc else 'ASC'}" for k, desc in order)
    signature = hashlib.sha256((entity+"/"+project+q.model_dump_json(exclude={"cursor", "limit"})
                                + policy.model_dump_json()).encode()).hexdigest()[:16]
    after = resume(q.cursor, signature, order, params) if q.cursor and not export else ""
    sql = f"SELECT * FROM ({base}){after} ORDER BY {ordering}"
    if not export:
        sql += " LIMIT :take"
        params["take"] = q.limit + 1

    def unpack(row):
        obj = {key: row[aliases[key]] for key in columns}
        if not q.ids_only:
            if q.group:
                obj[q.group] = row[aliases[q.group]]
            obj["tags"] = json.loads(obj["tags"])
            obj["pending"] = bool(row["pending"])
        return obj

    if export:
        return (unpack(row) for row in db.exec_driver_sql(sql, params).mappings())
    rows = db.exec_driver_sql(sql, params).mappings().all()
    token = None
    if len(rows) > q.limit:
        rows.pop()
        values = [signature, *(rows[-1][k] for k, _ in order)]
        token = base64.urlsafe_b64encode(json.dumps(values, ensure_ascii=False).encode()).decode()
    groups = []
    if q.group and not q.cursor and not q.ids_only:
        group = aliases[q.group]
        agg = aliases[q.aggregate] if q.aggregate else "NULL"
        grouped = db.exec_driver_sql(f"""
            SELECT {group} AS value,count(*) AS size,
            avg(CASE WHEN typeof({agg}) IN ('integer','real') THEN {agg} END) AS mean
            FROM ({base}) GROUP BY {group} ORDER BY {group} IS NULL,{group}
        """, params)
        groups = [dict(row) for row in grouped.mappings()]
        if q.group == "tags":
            for group in groups:
                group["value"] = json.loads(group["value"])
    matched = db.exec_driver_sql("SELECT count(*)" + source, params).scalar()
    total = db.exec_driver_sql("SELECT count(*) FROM runs r WHERE " + SCOPE, params).scalar()
    return dict(items=list(map(unpack, rows)), total=total, matched=matched, next_cursor=token, groups=groups)


def compare(db, entity, project, body):
    ids = list(dict.fromkeys(body.ids))
    if len(ids) < 2 or body.baseline not in ids:
        raise InvalidInput("请选择至少两条不同运行，且基线须在其中")
    meta = catalog(db, entity, project)
    fields = [f["key"] for f in meta["fields"]]
    data = {}
    for start in range(0, max(1, len(fields)), 48):
        page = query(db, entity, project, Query(ids=ids, archive="all", fields=fields[start:start+48], limit=50))
        for row in page["items"]:
            data.setdefault(row["id"], {}).update(row)
    if len(data) != len(ids):
        raise NotFound("存在已删除或不属于本工程的运行")
    baseline = data[body.baseline]
    result = []
    for key in ["name", "state", "tags", "run_group", "job_type", "notes", *fields]:
        values = [data[i][key] for i in ids]
        if all(v is None for v in values):
            continue
        reference = baseline[key]
        deltas = [v - reference if isinstance(v, (int, float)) and isinstance(reference, (int, float))
                  else None for v in values]
        result.append(dict(key=key, values=values, deltas=deltas, different=any(v != reference for v in values)))
    return dict(ids=ids, baseline=body.baseline, rows=result, pending=any(row["pending"] for row in data.values()))
