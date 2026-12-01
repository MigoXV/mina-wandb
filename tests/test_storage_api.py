import json

from fastapi.testclient import TestClient

from mina_wandb.web.app import create_app


def test_receiver_replays_offsets_and_persists_data(tmp_path):
    path = tmp_path / "data.sqlite"
    admin = {"Authorization": "Bearer " + "a" * 32}

    def client():
        return TestClient(create_app(path, "s" * 32, "a" * 32, dist=None))

    def register(session, key):
        response = session.post("/api/v1/runs", headers=admin, json={"id": key, "project": "speech"})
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
        assert server.get("/api/v1/runs").status_code == 200
        assert server.post("/api/v1/runs", json={"id": "anonymous", "project": "speech"}).status_code == 401
        assert server.post(endpoint, json=chunk).status_code == 403
        assert server.post(endpoint, headers=first, json=chunk).status_code == 200
        assert server.post(endpoint, headers=first, json=chunk).status_code == 200
        chunk["files"]["wandb-history.jsonl"]["content"][1] = json.dumps({"_step": 1, "train_loss": 5})
        assert server.post(endpoint, headers=first, json=chunk).status_code == 409

    with client() as restarted:
        route = "/api/v1/runs/one/series"
        query = {"metric": "train_loss", "limit": 1}
        page = restarted.get(route, params=query).json()
        assert page["items"][0]["value"] == 0.5
        query["cursor"] = page["next_cursor"]
        next_page = restarted.get(route, params=query).json()
        assert [row["value"] for row in next_page["items"]] == [0.2]
        assert next_page["next_cursor"] is None
