import csv
import io
import json

import pytest
from fastapi.testclient import TestClient

from mina_wandb.commands.server import create_app
from mina_wandb.workspace.statistics import backfill_chunk, pending_runs

API = "/mina/api/v1"
ROOT = API + "/projects/mina/demo"
RUNS = ROOT + "/runs/"
ADMIN = {"Authorization": "Bearer " + "a" * 32}


@pytest.fixture
def service(tmp_path):
    app = create_app(tmp_path / "db.sqlite3", "s" * 32, "a" * 32, dist=None)
    with TestClient(app) as client:
        store = app.state.store
        for index in range(6):
            key = f"r{index}"
            store.register(key, "mina", "demo", f"example-{index}")
            store.activate(key, None, {"seed": index % 2})
            if index != 5:
                send(store, key, 0, [(2, index), (2, 8), (1, index), (0, 9)])
        store.register("outside", "other", "demo", "Other")
        assert client.put(ROOT + "/metric-settings", headers=ADMIN, json={
            "primary": "score", "direction": "min", "unit": "percent"}).is_success
        yield client, store


def send(store, key, offset, values):
    store.ingest(key, offset=offset, rows=[json.dumps({"score": v, "_step": s}) for s, v in values],
                 summary={"score": 99}, complete=False, exitcode=None)


def test_distinct_raw_summary_tie_replay_and_recovery(service):
    client, store = service
    send(store, "r0", 2, [(1, 0), (0, 9)])
    fields = [k + ":score" for k in ["summary", "last", "best", "step", "mean", "count", "max"]]
    body = {"fields": fields, "ids": ["r0"]}
    row = client.post(RUNS+"query", json=body).json()["items"][0]
    assert [row[k] for k in fields] == [99, 9, 0, 2, 4.25, 4, 9]
    with store.connection(immediate=True) as db:
        for table in ("metric_stats", "stats_progress"):
            db.exec_driver_sql(f"DELETE FROM {table} WHERE run_id='r0'")
    assert pending_runs(store) == ["r0"]
    assert backfill_chunk(store, "r0", size=2)
    pending = client.post(RUNS+"query", json=body).json()["items"][0]
    assert pending["pending"] and pending["best:score"] is None
    send(store, "r0", 4, [(7, -1)])
    assert not backfill_chunk(store, "r0")
    assert not backfill_chunk(store, "r0")
    row = client.post(RUNS+"query", json=body).json()["items"][0]
    assert [row[k] for k in fields] == [99, -1, -1, 7, 3.2, 5, 9]
    assert not pending_runs(store)


def test_full_project_query_export_and_compare(service):
    client, _ = service
    catalog = client.get(ROOT+"/run-fields").json()
    assert catalog["total"] == 6 and not catalog["can_manage"]
    assert next(f["count"] for f in catalog["fields"] if f["key"] == "last:score") == 5
    q = {"fields": ["best:score", "config:seed"], "limit": 2,
         "sort": [{"field": "best:score", "desc": True}, {"field": "created_at"}]}
    result = []
    while True:
        page = client.post(RUNS+"query", json=q).json()
        result.extend(r["id"] for r in page["items"])
        if not page["next_cursor"]:
            break
        q["cursor"] = page["next_cursor"]
    assert result == ["r4", "r3", "r2", "r1", "r0", "r5"]
    assert client.post(RUNS+"query", json={**q, "search": "r4"}).status_code == 422
    q.pop("cursor")
    data = client.post(RUNS+"export", json=q).content.decode("utf-8-sig")
    assert [r["id"] for r in csv.DictReader(io.StringIO(data))] == result
    q.update(filters=[{"field": "best:score", "op": "lte", "value": 1},
                      {"field": "best:score", "op": "missing"}], logic="or",
             group="config:seed", aggregate="best:score")
    grouped = client.post(RUNS+"query", json=q).json()
    assert grouped["matched"] == 3
    assert grouped["groups"] == [{"value": 0, "size": 1, "mean": 0}, {"value": 1, "size": 2, "mean": 1}]
    body = {"ids": ["r0", "r2", "r5"], "baseline": "r2"}
    comparison = client.post(RUNS+"compare", json=body).json()
    assert next(r["deltas"] for r in comparison["rows"] if r["key"] == "best:score") == [-2, 0, None]
    assert client.post(RUNS+"compare", json={**body, "baseline": "outside"}).status_code == 422
    assert client.post(RUNS+"compare", json={**body, "ids": ["outside", "r2"]}).status_code == 404


def test_management_is_atomic_and_scoped(service):
    client, _ = service
    batch = {"ids": ["r0", "r1"], "action": "archive"}
    assert client.post(RUNS+"batch", json=batch).status_code == 401
    assert client.put(ROOT+"/metric-settings", json={}).status_code == 401
    assert client.patch(API+"/runs/r0/metadata", json={"name": "x"}).status_code == 401
    assert client.post(RUNS+"batch", headers=ADMIN, json={**batch, "ids": ["r0", "outside"]}).status_code == 404
    assert client.post(RUNS+"query", json={}).json()["matched"] == 6
    assert client.post(RUNS+"batch", headers=ADMIN, json=batch).json()["updated"] == 2
    assert client.post(RUNS+"query", json={"archive": "archived"}).json()["matched"] == 2
    for action in ("restore", "tag", "tag"):
        assert client.post(RUNS+"batch", headers=ADMIN, json={**batch, "action": action, "tag": "A"}).is_success
    assert client.patch(API+"/runs/r0/metadata", headers=ADMIN, json={"name": "=formula", "notes": "ok"}).is_success
    rows = client.post(RUNS+"query", json={"filters": [{"field": "tags", "op": "tag", "value": "A"}]}).json()
    assert rows["matched"] == 2 and all(row["tags"] == ["A"] for row in rows["items"])
    assert "'=formula" in client.post(RUNS+"export", json={}).text
    assert "notes" not in client.get(API+"/runs/r0").json()
    assert client.delete(ROOT).is_success


def test_sdk_metadata_excludes_secrets(tmp_path, monkeypatch):
    monkeypatch.setenv("MINA_WANDB_EXTRA_CONFIG", "lr,secret_key,data_path,source")
    app = create_app(tmp_path / "sdk.db", dist=None)
    with TestClient(app) as client:
        body = {"operationName": "UpsertBucket", "variables": {
            "name": "abc", "project": "demo", "groupName": "experiment", "jobType": "train",
            "tags": ["small"], "notes": "note", "config": json.dumps({
                "lr": 0.1, "source": "/home/user", "secret_key": "private", "data_path": "sensitive"})}}
        assert client.post("/graphql", json=body).is_success
        fields = client.get(ROOT+"/run-fields").json()["fields"]
        assert [f["key"] for f in fields] == ["extra:lr"]
        row = client.post(RUNS+"query", json={"fields": ["extra:lr"]}).json()["items"][0]
        assert (row["run_group"], row["job_type"], row["tags"], row["extra:lr"]) == (
            "experiment", "train", ["small"], 0.1)
        assert client.get(API+"/runs/abc").json()["config"] == {}


def test_independent_system_stream_and_late_sample(service):
    client, store = service
    for offset, value in ((3, 3), (4, 4), (1, 1), (4, 4)):
        store.ingest("r0", offset=0, rows=[], summary=None, complete=False, exitcode=None,
                     system=(offset, [json.dumps({"system.cpu": value})]))
    fields = ["count:score", "count:System/cpu", "last:System/cpu", "min:System/cpu"]
    query = {"fields": fields, "ids": ["r0"], "group": "config:seed"}
    for _ in range(2):
        row = client.post(RUNS + "query", json=query).json()["items"][0]
        assert [row[k] for k in fields] == [4, 3, 4, 1]
        assert row["config:seed"] == 0
        with store.connection(immediate=True) as db:
            db.exec_driver_sql("DELETE FROM metric_stats WHERE run_id='r0'")
            db.exec_driver_sql("DELETE FROM stats_progress WHERE run_id='r0'")
        while backfill_chunk(store, "r0", 2):
            pass
