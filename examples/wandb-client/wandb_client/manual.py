"""One interactive SDK Run per local fixture process."""

from collections.abc import Callable
import json
from math import exp, sin
from queue import Empty, Queue
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Lock, Thread
from time import monotonic, sleep
from urllib.parse import urlencode
from uuid import uuid4

import httpx
from fastapi import HTTPException

from .scenarios import ENTITY, GLOBAL_STEP, LOSS, PUBLIC_CONFIG, SCORE
from .sdk_process import WORKER, sdk_environment


def simulated_sample(step):
    progress = 1 - exp(-step / 25)
    variation = sin(step * 1.7)
    return {
        GLOBAL_STEP: step,
        "epoch": (step - 1) // 10,
        LOSS: round(1.9 - 1.6 * progress + 0.06 * variation, 4),
        "eval/loss": round(2.1 - 1.65 * progress + 0.07 * variation, 4),
        SCORE: round(0.35 + 0.59 * progress - 0.01 * variation, 4),
        "train/learning_rate": round(0.0003 * exp(-step / 200), 8),
        "train/grad_norm": round(1.4 - 0.8 * progress + 0.13 * variation, 3),
        "performance/samples_per_sec": round(320 + 24 * variation, 1),
        "system/gpu_utilization": round(83 + 9 * variation, 1),
        "system/gpu_memory_gb": round(7.2 + 0.35 * variation, 2),
    }


class WorkerError(Exception):
    pass


class Worker:
    def __init__(self, target, key):
        self.directory = TemporaryDirectory(prefix="mina-wandb-manual-")
        try:
            self.process = subprocess.Popen(
                [sys.executable, str(WORKER), "interactive"],
                cwd=self.directory.name, env=sdk_environment(target, key, self.directory.name),
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                text=True, bufsize=1,
            )
        except OSError as exc:
            self.directory.cleanup()
            raise WorkerError("无法启动 W&B SDK 进程") from exc
        self.replies = Queue()
        self.reader = Thread(target=self.read_replies, daemon=True)
        self.reader.start()

    def read_replies(self):
        for line in self.process.stdout:
            self.replies.put(line.strip())
        self.replies.put(None)

    def send(self, payload, expected, timeout):
        try:
            self.process.stdin.write(json.dumps(payload) + "\n")
            self.process.stdin.flush()
            actual = self.replies.get(timeout=timeout)
        except Empty as exc:
            raise WorkerError("等待 W&B SDK 响应超时") from exc
        except OSError as exc:
            raise WorkerError("W&B SDK 进程已断开") from exc
        if actual != expected:
            raise WorkerError("W&B SDK 执行失败")

    def close(self):
        try:
            self.process.stdin.close()
        except BrokenPipeError:
            pass
        try:
            self.process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.process.kill()
            self.process.wait()
        self.reader.join(timeout=1)
        self.process.stdout.close()
        self.directory.cleanup()


class ManualRun:
    def __init__(self, target, admin):
        self.target = target
        self.admin = admin
        self.lock = Lock()
        self.worker = None
        self.state = {"status": "idle"}

    def snapshot(self):
        with self.lock:
            return dict(self.state)

    def request(self, client, method, path, status=200, **kwargs):
        response = client.request(method, path, **kwargs)
        if response.status_code == 401 and path == "/api/v1/runs":
            raise WorkerError("目标服务拒绝了管理凭据")
        if response.status_code != status:
            raise WorkerError(f"目标服务返回 HTTP {response.status_code}，预期 HTTP {status}")
        return response.json()

    def client(self):
        return httpx.Client(base_url=self.target, timeout=5, trust_env=False)

    def perform(self, action: str, operation: Callable):
        with self.lock:
            if not self.admin:
                raise HTTPException(422, "请配置 MINA_WANDB_ADMIN_KEY 后开始")
            if action == "start" and self.worker:
                raise HTTPException(409, "已有进行中的 Run")
            if action != "start" and not self.worker:
                raise HTTPException(409, "当前没有进行中的 Run")
            try:
                operation()
            except (WorkerError, httpx.RequestError, ValueError, KeyError, TypeError) as exc:
                if self.worker:
                    self.worker.close()
                    self.worker = None
                message = str(exc) if isinstance(exc, WorkerError) else "目标服务不可达或响应无效"
                self.state.update(status="failed", message=message)
                raise HTTPException(502, message) from exc
            return dict(self.state)

    def start(self, name):
        return self.perform("start", lambda: self.create_run(name))

    def create_run(self, name):
        suffix = uuid4().hex
        project = name or f"fixture-manual-{suffix}"
        run_id = f"fixture-manual-{suffix}-run"
        identity = {"entity": ENTITY, "project": project}
        self.state = {"status": "idle"}
        with self.client() as client:
            record = self.request(client, "POST", "/api/v1/runs",
                                  headers={"Authorization": f"Bearer {self.admin}"},
                                  json={**identity, "id": run_id, "name": "手动仿真训练"})
        self.state.update(project=project, project_name=project, project_url=f"{self.target}/?{urlencode(identity)}",
                          count=0, step=0, confirmed_step=None, sample=None)
        self.state.update(run_id=run_id, run_url=f"{self.target}/runs/{run_id}?tab=overview")
        key = record["api_key"]
        if not isinstance(key, str) or len(key) != 40:
            raise WorkerError("目标服务未返回有效的 Run 写入凭据")
        self.worker = Worker(self.target, key)
        self.worker.send({**identity, "id": run_id, "name": "手动仿真训练", "config": PUBLIC_CONFIG},
                         "ready", timeout=15)
        self.state.update(status="active")

    def log(self, increment=1):
        return self.perform("log", lambda: self.append(increment))

    def append(self, increment):
        step = self.state["step"] + increment
        if step > 2**53 - 1:
            raise HTTPException(422, "步数超过服务支持的上限")
        sample = simulated_sample(step)
        self.worker.send({"action": "log", "sample": sample}, "logged", timeout=5)
        self.state.update(count=self.state["count"] + 1, step=step, sample=sample)
        if self.received(step):
            self.state.update(confirmed_step=step)

    def received(self, step):
        deadline = monotonic() + 3
        with self.client() as client:
            while monotonic() < deadline:
                try:
                    response = client.get(f"/api/v1/runs/{self.state['run_id']}/series", timeout=1,
                                          params={"metric": LOSS, "start_step": step, "end_step": step})
                    if response.is_success and any(point["step"] == step for point in response.json()["items"]):
                        return True
                except (httpx.RequestError, ValueError, TypeError, KeyError):
                    pass
                sleep(0.25)
        return False

    def finish(self):
        return self.perform("finish", self.complete)

    def complete(self):
        self.worker.send({"action": "finish"}, "finished", timeout=20)
        self.worker.close()
        self.worker = None
        run_id = self.state["run_id"]
        with self.client() as client:
            head = self.request(client, "GET", f"/api/v1/runs/{run_id}")
            metrics = self.request(client, "GET", f"/api/v1/runs/{run_id}/metrics")["items"]
        loss = next((row for row in metrics if row["metric"] == LOSS), {})
        if head["state"] != "finished" or loss.get("points", 0) != self.state["count"]:
            raise WorkerError("SDK 已结束，目标服务的 Run 状态或日志条数与预期不符")
        self.state.update(status="finished", confirmed_step=self.state["step"] or None)

    def close(self):
        with self.lock:
            if self.worker:
                try:
                    self.worker.send({"action": "finish"}, "finished", timeout=20)
                except WorkerError:
                    pass
                finally:
                    self.worker.close()
                    self.worker = None
