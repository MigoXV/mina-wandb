import json

import pytest
from fastapi.testclient import TestClient

from mina_wandb.commands.server import create_app


def test_panel_share_freezes_points_and_is_readable_after_restart(tmp_path):
    database = tmp_path / "history.sqlite3"

    def client():
        return TestClient(create_app(database, "s" * 32, "a" * 32, dist=None))

    with client() as server:
        key = server.post("/mina/api/v1/runs", headers={"Authorization": "Bearer " + "a" * 32},
                          json={"id": "training", "project": "speech"}).json()["api_key"]

        def ingest(offset, value):
            return server.post("/files/mina/speech/training/file_stream",
                               headers={"Authorization": f"Bearer {key}"}, json={"files": {
                "wandb-history.jsonl": {"offset": offset, "content": [json.dumps({"score": value})]},
            }})

        assert ingest(0, .4).status_code == 200
        request = {"kind": "panel", "title": "Score", "runs": ["training"],
                   "panels": [{"id": "score", "metric": "score", "sources": ["score"],
                               "options": {"legend": "bottom"}}]}
        created = server.post("/mina/api/v1/shares", json=request)
        assert created.status_code == 201
        share = created.json()
        assert ingest(1, .6).status_code == 200
        assert server.post("/mina/api/v1/shares", json={**request, "runs": ["unknown"]}).status_code == 404

    with client() as restarted:
        frozen = restarted.get("/mina/api/v1/shares/" + share["id"]).json()
        assert frozen["panels"][0]["options"] == {"legend": "bottom"}
        assert [point["value"] for point in frozen["series"][0]["points"]] == [.4]
        assert len(restarted.get("/mina/api/v1/runs/training/series?metric=score").json()["items"]) == 2


def test_share_freezes_each_visual_source_using_its_run_key_and_offset(tmp_path):
    with TestClient(create_app(tmp_path / "visuals.sqlite3", "s" * 32, "a" * 32, dist=None)) as server:
        def add_run(run, key, spec):
            receipt = server.post("/mina/api/v1/runs", headers={"Authorization": "Bearer " + "a" * 32},
                                  json={"id": run, "project": "compare"}).json()
            headers = {"Authorization": "Bearer " + receipt["api_key"]}
            config = {"_wandb": {"value": {"visualize": {key: {"id": spec}}}}}
            server.post("/graphql", headers=headers, json={"operationName": "UpsertBucket", "variables": {
                "entity": "mina", "project": "compare", "name": run, "config": config,
            }}).raise_for_status()
            for step in range(2):
                path = f"media/table/{run}-{step}.table.json"
                server.put(f"/sdk-files/{run}/{path}", headers=headers,
                           json={"columns": ["score"], "data": [[step]]}).raise_for_status()
                server.post(f"/files/mina/compare/{run}/file_stream", headers=headers, json={"files": {
                    "wandb-history.jsonl": {"offset": step, "content": [
                        json.dumps({"_step": step, key: {"_type": "table-file", "path": path}}),
                    ]},
                }}).raise_for_status()

        add_run("first", "curves/first_table", "wandb/line/v0")
        add_run("second", "Custom Chart Tables/second_table", "wandb/scatter/v0")
        sources = [{"run_id": "first", "key": "curves/first_table", "offset": 0},
                   {"run_id": "second", "key": "Custom Chart Tables/second_table"}]
        panel = {"id": "curve", "metric": "curves/precision", "sources": ["curves/precision"],
                 "options": {}, "visual": "table", "visual_sources": sources}
        request = {"kind": "panel", "title": "Comparison", "runs": ["first", "second"], "panels": [panel]}
        created = server.post("/mina/api/v1/shares", json=request).raise_for_status().json()
        assert server.post("/mina/api/v1/shares", json={**request, "runs": ["first"]}).status_code == 422
        duplicate = {**panel, "visual_sources": [sources[0], sources[0]]}
        assert server.post("/mina/api/v1/shares", json={**request, "panels": [duplicate]}).status_code == 422
        missing = {**panel, "visual_sources": [{**sources[0], "offset": 8}, sources[1]]}
        assert server.post("/mina/api/v1/shares", json={**request, "panels": [missing]}).status_code == 404
        server.delete("/mina/api/v1/projects/mina/compare").raise_for_status()

        share = "/mina/api/v1/shares/" + created["id"]
        visuals = server.get(share).raise_for_status().json()["visuals"]
        assert [(item["run_id"], item["sample"]["offset"], item["definition"]["spec"]) for item in visuals] == [
            ("first", 0, "wandb/line/v0"), ("second", 1, "wandb/scatter/v0"),
        ]
        for item, score in zip(visuals, (0, 1)):
            assert item["sample"]["value"]["snapshot_table"]["data"] == [[score]]
            params = {"run_id": item["run_id"], "path": item["sample"]["value"]["path"]}
            assert server.get(share + "/visual-asset", params=params).raise_for_status().json()["data"] == [[score]]


@pytest.mark.parametrize("axis", [{"axis": "epoch"}, {"axis": "field", "axisField": "train/epoch", "xMin": 1, "xMax": 5}])
def test_native_share_keeps_raw_epoch_and_chart_settings(tmp_path, axis):
    with TestClient(create_app(tmp_path / "native.sqlite3", "s" * 32, "a" * 32, dist=None)) as server:
        receipt = server.post(
            "/mina/api/v1/runs",
            headers={"Authorization": "Bearer " + "a" * 32},
            json={"id": "native-run", "project": "native"},
        ).raise_for_status().json()
        server.post(
            "/files/mina/native/native-run/file_stream",
            headers={"Authorization": "Bearer " + receipt["api_key"]},
            json={"files": {"wandb-history.jsonl": {"offset": 0, "content": [
                json.dumps({"train/loss": 0.5, "train/epoch": 3}),
            ]}}},
        ).raise_for_status()
        options = {**axis, "aggregate": "median", "smoothing": 0.6, "smoothingMethod": "gaussian", "interval": "extent"}
        share = server.post("/mina/api/v1/shares", json={
            "kind": "panel", "title": "Native chart", "runs": ["native-run"],
            "panels": [{"id": "loss", "metric": "train/loss", "sources": ["train/loss"],
                        "chart_kind": "area", "options": options}],
        }).raise_for_status().json()
        frozen = server.get(f"/mina/api/v1/shares/{share['id']}").raise_for_status().json()
        assert frozen["panels"][0]["chart_kind"] == "area"
        assert frozen["panels"][0]["options"] == options
        assert {series["metric"]: series["points"][0]["value"] for series in frozen["series"]} == {
            "train/loss": 0.5, "train/epoch": 3.0,
        }
        assert frozen["series"][0]["points"][0]["offset"] == frozen["series"][1]["points"][0]["offset"]
