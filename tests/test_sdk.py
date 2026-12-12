import os
import socket
import subprocess
import sys
import threading
import time
import wave

import httpx
import uvicorn
from fastapi.responses import JSONResponse

from mina_wandb.commands.server import create_app


def test_official_sdk(tmp_path, monkeypatch):
    monkeypatch.delenv("MINA_WANDB_SECRET", raising=False)
    monkeypatch.delenv("MINA_WANDB_ADMIN_KEY", raising=False)
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
        listener.listen()
        app = create_app(tmp_path / "sdk.sqlite3", dist=None)
        observed_unavailable = False

        @app.middleware("http")
        async def transient_network_failure(request, call_next):
            nonlocal observed_unavailable
            if not observed_unavailable and request.url.path.endswith("/file_stream"):
                observed_unavailable = True
                return JSONResponse({"detail": "temporary outage"}, status_code=503)
            return await call_next(request)

        server = uvicorn.Server(uvicorn.Config(app, log_level="warning"))
        thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]}, daemon=True)
        thread.start()
        base = f"http://127.0.0.1:{port}"
        try:
            deadline = time.monotonic() + 5
            while not server.started:
                assert time.monotonic() < deadline
                time.sleep(0.05)
            env = {**os.environ, "WANDB_BASE_URL": base, "WANDB_MODE": "online", "WANDB_DIR": str(tmp_path)}
            env.pop("WANDB_API_KEY", None)
            with wave.open(str(tmp_path / "sample.wav"), "wb") as sound:
                sound.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
                sound.writeframes(bytes(320))
            finished = subprocess.run([
                sys.executable, "-c", """
import numpy as np
from PIL import Image
import wandb
from wandb.sdk.artifacts._internal_artifact import InternalArtifact
from wandb.sdk.data_types.table import PartitionedTable
s = wandb.Settings(api_key="0" * 40, init_timeout=5, finish_timeout=10, x_disable_stats=True,
                   x_disable_meta=True, disable_git=True, disable_code=True, console="wrap")
r = wandb.init(entity="mina", project="project", id="test-sdk", settings=s,
               group="group-a", job_type="train", tags=["demo"], notes="sdk note",
               config={"batch_size": 4, "epochs": 3, "imgsz": 320, "internal_path": "/secret"})
r.define_metric("loss", step_metric="epoch_index")
Image.new("RGB", (12, 8), "navy").save("sample.png")
Image.new("RGB", (12, 8), "navy").save("sample.gif", save_all=True,
           append_images=[Image.new("RGB", (12, 8), "red")], duration=150)
image = wandb.Image("sample.png", caption="sample", boxes={"objects": {
    "box_data": [{"position": {"minX": 1, "minY": 1, "maxX": 6, "maxY": 5},
                  "domain": "pixel", "class_id": 1}],
    "class_labels": {1: "sample"},
}})
audio = wandb.Audio("sample.wav", caption="probe")
r.log({"loss": 1.5, "trainer/global_step": 17, "epoch_index": 2, "caption": "第一条",
       "audio": audio, "pictures": [image], "hist": wandb.Histogram(np.array([1, 2, 3])),
       "video": wandb.Video("sample.gif", format="gif"), "markup": wandb.Html("<b>Visual demo</b>")})
truth = np.array([0, 0, 1, 1])
probs = np.array([[.9, .1], [.6, .4], [.2, .8], [.55, .45]])
r.log({"loss": .8, "trainer/global_step": 18, "epoch_index": 3,
       "samples": wandb.Table(columns=["label", "image"], data=[["navy", image]]),
       "confusion": wandb.plot.confusion_matrix(y_true=truth, preds=probs.argmax(axis=1), class_names=["a", "b"]),
       "pr": wandb.plot.pr_curve(truth, probs, labels=["a", "b"]),
       "roc": wandb.plot.roc_curve(truth, probs, labels=["a", "b"])})
increments = wandb.Table(columns=["id"], log_mode="INCREMENTAL")
increments.add_data(1)
r.log({"曲线/Precision-Recall(B)": wandb.Table(columns=["index"], data=[[i] for i in range(27)]), "increments": increments})
increments.add_data(2)
r.log({"increments": increments})
left = wandb.Table(columns=["id", "actual"], data=[[1, "a"], [2, "b"]])
right = wandb.Table(columns=["id", "predicted"], data=[[2, "a"], [3, "b"]])
r.log({"joined": wandb.JoinedTable(left, right, "id")})
partitioned = PartitionedTable("parts")
parts = InternalArtifact("run-test-sdk-partitioned", "run_table")
parts.add(wandb.Table(columns=["id"], data=[[1]]), "parts/01")
parts.add(wandb.Table(columns=["id"], data=[[2]]), "parts/02")
parts.add(partitioned, "partitioned")
r.log_artifact(parts)
r.log({"partitioned": partitioned})
print("visual test stdout")
r.finish()
""",
            ], cwd=tmp_path, env=env, timeout=30, capture_output=True, text=True)
            assert finished.returncode == 0, finished.stderr
            head = httpx.get(base + "/mina/api/v1/runs/test-sdk").raise_for_status().json()
            series = httpx.get(base + "/mina/api/v1/runs/test-sdk/series",
                               params={"metric": "loss"}).json()
            assert [(point["step"], point["value"]) for point in series["items"]] == [
                (17, 1.5), (18, 0.8)
            ], finished.stderr
            assert head["state"] == "finished"
            assert httpx.post(base + "/graphql", json={"operationName": "UpsertBucket", "variables": {
                "entity": "mina", "project": "other-project", "name": "test-sdk",
            }}).status_code == 409
            assert httpx.post(base + "/files/mina/other-project/test-sdk/file_stream", json={}).status_code == 403
            assert head["config"] == {"batch_size": 4, "epochs": 3, "imgsz": 320}
            records = httpx.post(base + "/mina/api/v1/projects/mina/project/runs/query", json={}).raise_for_status().json()
            record = records["items"][0]
            assert (record["run_group"], record["job_type"], record["tags"], record["notes"]) == (
                "group-a", "train", ["demo"], "sdk note")
            catalog = httpx.get(base + "/mina/api/v1/runs/test-sdk/visuals").raise_for_status().json()
            kinds = {item["key"]: item["kind"] for item in catalog["items"]}
            assert kinds.items() >= {"caption": "text", "audio": "audio", "pictures": "image",
                                     "hist": "histogram", "samples": "table", "confusion_table": "table",
                                     "pr_table": "table", "roc_table": "table", "video": "video", "markup": "html"}.items()
            assert catalog["settings"]["charts"]["confusion_table"]["spec"] == "wandb/confusion_matrix/v1"
            assert catalog["settings"]["charts"]["pr_table"]["fields"]["x"] == "recall"
            assert catalog["settings"]["charts"]["roc_table"]["fields"]["x"] == "fpr"
            assert [row.get("sdk_step") for row in series["items"]] == [2, 3]
            root = base + "/mina/api/v1/runs/test-sdk"

            def sample_record(key):
                return httpx.get(root + "/visual-samples", params={"key": key}).raise_for_status().json()["items"][0]

            def sample(key):
                return sample_record(key)["value"]

            def asset(path, headers=None):
                return httpx.get(root + "/visual-asset", params={"path": path}, headers=headers)

            sound = asset(sample("audio")["path"], {"Range": "bytes=0-3"})
            assert sound.status_code == 206 and sound.content == b"RIFF"
            assert asset(sample("pictures")["filenames"][0]).headers["content-type"] == "image/png"
            boxes_path = sample("pictures")["all_boxes"][0]["objects"]["path"]
            assert asset(boxes_path).raise_for_status().json()["box_data"][0]["class_id"] == 1
            assert asset(sample("video")["path"]).headers["content-type"] == "image/gif"
            assert "sandbox" in asset(sample("markup")["path"]).headers["content-security-policy"]
            table_ref = sample("samples")["artifact_path"]
            table = asset(table_ref).raise_for_status().json()
            assert table["columns"] == ["label", "image"] and table["data"][0][0] == "navy"
            table_image = table["data"][0][1]["path"]
            assert asset(table_ref.rsplit("/", 1)[0] + "/" + table_image).is_success
            curve = sample_record("曲线/Precision-Recall(B)")
            assert asset(curve["value"]["artifact_path"]).is_success
            page = httpx.get(root + "/visual-table", params={"key": "曲线/Precision-Recall(B)", "offset": curve["offset"],
                                                             "cursor": 25}).raise_for_status().json()
            assert page == {"columns": ["index"], "data": [[25], [26]], "total": 27, "next_cursor": None}
            incremental = sample_record("increments")
            page = httpx.get(root + "/visual-table", params={"key": "increments", "offset": incremental["offset"]})
            assert page.raise_for_status().json()["data"] == [[1], [2]], incremental
            joined = sample_record("joined")
            page = httpx.get(root + "/visual-table", params={"key": "joined", "offset": joined["offset"]})
            assert page.raise_for_status().json()["data"] == [[2, "b", 2, "a"]], joined
            partitioned = sample_record("partitioned")
            page = httpx.get(root + "/visual-table", params={"key": "partitioned", "offset": partitioned["offset"]})
            assert page.raise_for_status().json()["data"] == [[1], [2]], partitioned
            out_of_step = "media/images/confusion_matrix_4_0123456789abcdef0123.png"
            assert httpx.put(base + "/sdk-files/test-sdk/" + out_of_step,
                             content=(tmp_path / "sample.png").read_bytes()).is_success
            assert sample_record("confusion_matrix")["step"] == 4
            matrix = asset(sample("confusion_table")["artifact_path"]).raise_for_status().json()
            assert ["b", "a", 1] in matrix["data"]
            snapshot = httpx.post(base + "/mina/api/v1/shares", json={
                "kind": "panel", "title": "Snapshot", "runs": ["test-sdk"], "panels": [{
                    "id": "sample-table", "metric": "samples", "options": {},
                    "sources": ["samples"], "visual": "table", "visual_offset": 1,
                }],
            }).raise_for_status().json()
            logs = httpx.get(root + "/logs").raise_for_status().json()["items"]
            assert any("visual test stdout" in row["line"] for row in logs)
            assert httpx.post(base + "/files/mina/project/test-sdk/file_stream", json={"files": {
                                  "wandb-events.jsonl": {"offset": 0, "content": ['{"system.cpu":31,"_timestamp":120}']},
                              }}).is_success
            assert httpx.get(root + "/series", params={"metric": "System/cpu"}).json()["items"][0]["value"] == 31
            assert httpx.delete(base + "/mina/api/v1/projects/mina/project").status_code == 204
            assert asset(table_ref).status_code == 404
            share = base + "/mina/api/v1/shares/" + snapshot["id"]
            assert httpx.get(share).json()["visuals"][0]["sample"]["step"] == 18
            frozen_table = httpx.get(share).json()["visuals"][0]["sample"]["value"]["snapshot_table"]
            assert frozen_table["data"][0][1]["path"].startswith("wandb-client-artifact://")
            assert httpx.get(share + "/visual-asset", params={"run_id": "test-sdk", "path": table_ref}).json() == table
            assert httpx.get(share + "/visual-asset", params={"run_id": "test-sdk", "path": table_ref.rsplit("/", 1)[0] + "/" + table_image}).is_success
            assert observed_unavailable
        finally:
            server.should_exit = True
            thread.join(5)
