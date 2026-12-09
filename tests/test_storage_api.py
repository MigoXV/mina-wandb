import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier

from fastapi.testclient import TestClient

from mina_wandb.commands.server import create_app


def test_receiver_replays_offsets_and_persists_data(tmp_path):
    path = tmp_path / "data.sqlite"
    admin = {"Authorization": "Bearer " + "a" * 32}

    def client():
        return TestClient(create_app(path, "s" * 32, "a" * 32, dist=None))

    def register(session, key):
        response = session.post("/mina/api/v1/runs", headers=admin, json={"id": key, "project": "speech"})
        return {"Authorization": "Bearer " + response.json()["api_key"]}

    with client() as server:
        first = register(server, "one")
        second = register(server, "two")
        assert first == register(server, "one")
        endpoint = "/files/mina/speech/one/file_stream"
        chunk = {"files": {"wandb-history.jsonl": {"offset": 0, "content": [
            json.dumps({"_step": 0, "train_loss": 0.5, "artifact": {"name": "ignored"}}),
            json.dumps({"_step": 1, "train_loss": 0.2}),
        ]}}}
        assert server.post(endpoint, headers=second, json=chunk).status_code == 403
        assert server.get("/mina/api/v1/runs").status_code == 200
        assert server.post("/mina/api/v1/runs", json={"id": "anonymous", "project": "speech"}).status_code == 401
        assert server.post(endpoint, json=chunk).status_code == 403
        assert server.post(endpoint, headers=first, json=chunk).status_code == 200
        assert server.post(endpoint, headers=first, json=chunk).status_code == 200
        chunk["files"]["wandb-history.jsonl"]["content"][1] = json.dumps({"_step": 1, "train_loss": 5})
        assert server.post(endpoint, headers=first, json=chunk).status_code == 409

    with client() as restarted:
        route = "/mina/api/v1/runs/one/series"
        query = {"metric": "train_loss", "limit": 1}
        page = restarted.get(route, params=query).json()
        assert page["items"][0]["value"] == 0.5
        query["cursor"] = page["next_cursor"]
        next_page = restarted.get(route, params=query).json()
        assert [row["value"] for row in next_page["items"]] == [0.2]
        assert next_page["next_cursor"] is None


def test_concurrent_stream_writes_commit_one_value_per_offset(tmp_path):
    app = create_app(tmp_path / "concurrent.sqlite3", "s" * 32, "a" * 32, dist=None)
    admin = {"Authorization": "Bearer " + "a" * 32}
    endpoint = "/files/mina/speech/shared/file_stream"
    with TestClient(app) as server:
        registered = server.post("/mina/api/v1/runs", headers=admin, json={"id": "shared", "project": "speech"})
        writer = {"Authorization": "Bearer " + registered.json()["api_key"]}
        start = Barrier(2)

        def write(value):
            start.wait(timeout=5)
            result = server.post(endpoint, headers=writer, json={"files": {"wandb-history.jsonl": {
                "offset": 0, "content": [json.dumps({"loss": value})],
            }}})
            return result.status_code, value

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = sorted(pool.map(write, (0.1, 0.2)))
        assert [status for status, _ in results] == [200, 409]
        page = server.get("/mina/api/v1/runs/shared/series", params={"metric": "loss"}).json()
        assert [(point["offset"], point["value"]) for point in page["items"]] == [(0, results[0][1])]


def test_delete_run_requires_admin_and_preserves_its_project(tmp_path):
    app = create_app(tmp_path / "delete.sqlite3", "s" * 32, "a" * 32, dist=None)
    admin = {"Authorization": "Bearer " + "a" * 32}
    route = "/mina/api/v1/runs/delete-me"
    with TestClient(app) as server:
        registration = {"id": "delete-me", "project": "speech"}
        response = server.post("/mina/api/v1/runs", headers=admin, json=registration)
        writer = {"Authorization": "Bearer " + response.json()["api_key"]}
        stream = "/files/mina/speech/delete-me/file_stream"
        chunk = {"files": {"wandb-history.jsonl": {"offset": 0, "content": ['{"train_loss":0.5}']}}}
        assert server.post(stream, headers=writer, json=chunk).status_code == 200
        assert server.delete(route, headers=writer).status_code == 401
        assert server.delete(route, headers=admin).status_code == 204
        assert server.get(route).status_code == 404
        assert server.delete(route, headers=admin).status_code == 404
        assert server.get("/mina/api/v1/projects/mina/speech").json()["run_count"] == 0
        assert server.post("/mina/api/v1/runs", headers=admin, json=registration).status_code == 200
        assert server.get(route + "/metrics").json() == {"items": []}
        assert server.post(stream, headers=writer, json=chunk).status_code == 200


def test_workspace_chart_batches_match_run_routes_and_scope(tmp_path):
    app = create_app(tmp_path / "workspace.sqlite3", dist=None)
    store = app.state.store
    store.register("one", "mina", "speech", "One")
    store.register("peer", "mina", "other", "Peer")
    store.set_visual_settings("one", {"metrics": {"loss": {"stepMetric": "epoch"}}})
    store.ingest("one", offset=0, rows=[
        json.dumps({"_step": step, "loss": step / 10, "epoch": step * 2})
        for step in range(2001)
    ], summary=None, complete=False, exitcode=0)

    root = "/mina/api/v1"
    workspace = root + "/projects/mina/speech"
    with TestClient(app) as server:
        response = server.post(workspace + "/workspace-catalog", json={"runs": ["one", "peer", "missing", "one"]})
        assert response.json() == {"items": [{
            "run": server.get(root + "/runs/one").json(),
            "metrics": ["epoch", "loss"],
            "visuals": server.get(root + "/runs/one/visuals").json(),
        }]}
        query = {"run_id": "one", "metric": "loss", "cursor": -1}
        first, second, outside = server.post(workspace + "/workspace-series", json={"series": [
            query, {**query, "cursor": 1999}, {**query, "run_id": "peer"},
        ]}).json()["items"]
        assert outside is None
        assert first == server.get(root + "/runs/one/series", params={"metric": "loss", "limit": 2000}).json()
        assert first["next_cursor"] == 1999
        assert second == {"items": [{"step": 2000, "timestamp": None, "value": 200, "offset": 2000,
                                     "sdk_step": 4000}], "next_cursor": None}
        assert server.post(workspace + "/workspace-series", json={"series": [query] * 17}).status_code == 422
