"""Ephemeral local browser fixture. Never connect browser tests to the deployment."""

import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory

import uvicorn

from mina_wandb.commands.server import WEB_DIST, create_app


if __name__ == "__main__":
    with TemporaryDirectory() as tmp:
        for name in ("MINA_WANDB_SECRET", "MINA_WANDB_ADMIN_KEY"):
            os.environ.pop(name, None)
        app = create_app(Path(tmp) / "browser.db", dist=Path(os.getenv("TEST_WEB_DIST", WEB_DIST)))
        store = app.state.store
        for i in range(45):
            key = f"sample-{i:02}"
            store.register(key, "demo", "speech", f"speech-experiment-common-prefix-with-a-long-name-{i}")
            store.activate(key, None, {"seed": i % 3, **({"batch_size": 4} if i == 0 else {})})
            rows = [json.dumps({"val/wer": (i+1)/1000, "val/loss": i, "_step": 50}),
                    json.dumps({"val/wer": (i+4)/1000, "_step": 51})]
            store.ingest(key, offset=0, rows=rows, summary={"val/wer": 0.77}, complete=True, exitcode=0)
        with store.connection() as db:
            db.exec_driver_sql("INSERT INTO metric_settings VALUES (?,?,?)", ("demo", "speech", json.dumps({
                "primary": "val/wer", "unit": "percent", "direction": "min", "precision": 2})))
        uvicorn.run(app, host="127.0.0.1", port=18174, log_level="warning", timeout_graceful_shutdown=1)
