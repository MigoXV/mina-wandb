import json
import socket
import threading
import time

import httpx
import uvicorn

from mina_wandb.commands.server import create_app


def read_events(response):
    fields = {}
    for line in response.iter_lines():
        if not line and "event" in fields:
            event = (fields["event"], json.loads(fields["data"]))
            fields.clear()
            yield event
        elif line and not line.startswith(":"):
            key, _, value = line.partition(":")
            fields[key] = value.lstrip()


def test_events_follow_committed_workspace_changes(tmp_path):
    admin = "a" * 32
    app = create_app(tmp_path / "events.sqlite3", "s" * 32, admin, dist=None)
    server = uvicorn.Server(uvicorn.Config(app, log_level="warning", timeout_graceful_shutdown=1))
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        base = f"http://127.0.0.1:{listener.getsockname()[1]}"
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        try:
            deadline = time.monotonic() + 5
            while not server.started:
                assert time.monotonic() < deadline
                time.sleep(0.02)
            check_workspace_events(base, admin)
        finally:
            server.should_exit = True
            thread.join(5)


def check_workspace_events(base, admin):
    main = {"entity": "mina", "project": "training"}
    peer = {"entity": "peer", "project": "training"}
    registration = {**main, "id": "test-run"}
    path = "/files/mina/training/test-run/file_stream"
    with httpx.Client(base_url=base, timeout=2) as client:
        with client.stream("GET", "/mina/api/v1/events") as response:
            assert response.headers["content-type"].startswith("text/event-stream")
            assert response.headers["x-accel-buffering"] == "no"
            events = read_events(response)
            assert next(events) == ("sync", {})

            def projects(*keys, deleted=False):
                assert next(events) == ("projects", {"projects": list(keys), "deleted": deleted})

            def run_event(*, registered=False, list_changed=False, series_changed=False):
                assert next(events) == ("run", {**registration, "registered": registered,
                                                "listChanged": list_changed, "seriesChanged": series_changed})

            assert client.post("/mina/api/v1/projects", json=peer).status_code == 201
            projects(peer)
            assert client.get("/mina/api/v1/projects/peer/training").json()["name"] == "training"
            assert client.put("/mina/api/v1/projects/peer/training", json={"description": "Updated"}).status_code == 200
            projects(peer)

            headers = {"Authorization": f"Bearer {admin}"}
            record = client.post("/mina/api/v1/runs", headers=headers, json=registration).json()
            projects(main)
            run_event(registered=True, list_changed=True)
            assert client.get("/mina/api/v1/projects/mina/training").json()["run_count"] == 1
            assert client.post("/mina/api/v1/runs", headers=headers, json=registration).status_code == 200

            writer = {"Authorization": "Bearer " + record["api_key"]}
            activation = {"operationName": "UpsertBucket", "variables": {
                "entity": "mina", "project": "training", "name": "test-run", "displayName": "Training",
            }}
            assert client.post("/graphql", headers=writer, json=activation).status_code == 200
            run_event(list_changed=True)
            assert client.post("/graphql", headers=writer, json=activation).status_code == 200

            def ingest(offset, *rows, **fields):
                return client.post(path, headers=writer, json={**fields, "files": {
                    "wandb-history.jsonl": {"offset": offset, "content": list(rows)},
                }})

            assert ingest(0, '{"loss": 0.2}', "invalid").status_code == 422
            assert ingest(0, '{"loss": 0.5}').status_code == 200
            run_event(series_changed=True)
            assert client.get("/mina/api/v1/runs/test-run/series?metric=loss").json()["items"][0]["value"] == 0.5
            assert ingest(0, '{"loss": 0.5}').status_code == 200
            summary = {"files": {"wandb-summary.json": {"content": ['{"loss": 0.3}']}}}
            assert client.post(path, headers=writer, json=summary).status_code == 200
            run_event()
            assert client.get("/mina/api/v1/runs/test-run").json()["summary"] == {"loss": 0.3}
            assert client.post(path, headers=writer, json=summary).status_code == 200
            assert ingest(1, '{"loss": 0.3}', complete=True).status_code == 200
            run_event(list_changed=True, series_changed=True)
            assert client.get("/mina/api/v1/runs/test-run").json()["state"] == "finished"

            missing = {**main, "project": "missing"}
            assert client.post("/mina/api/v1/projects/delete", json={"projects": [main, missing]}).status_code == 409
            assert client.delete("/mina/api/v1/projects/peer/training").status_code == 204
            projects(peer, deleted=True)
            assert client.get("/mina/api/v1/runs/test-run").status_code == 200
            assert client.post("/mina/api/v1/projects/delete", json={"projects": [main]}).status_code == 204
            projects(main, deleted=True)
            assert client.get("/mina/api/v1/runs/test-run").status_code == 404

        with client.stream("GET", "/mina/api/v1/events") as response:
            assert next(read_events(response)) == ("sync", {})
