from contextlib import contextmanager
from enum import Enum
from time import monotonic

import httpx
from pydantic import BaseModel, ConfigDict, Field, model_validator

from mina_wandb.project_names import ProjectKey


class Mode(str, Enum):
    read_only = "read-only"
    full = "full"


class CheckInput(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)
    mode: Mode = Mode.read_only
    run_id: str | None = Field(None, pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    share_id: str | None = Field(None, pattern=r"^[a-zA-Z0-9_-]{1,128}$")
    interval: float = Field(default=1, ge=0, le=60, allow_inf_nan=False)
    steps: int = Field(default=100, strict=True, ge=1, le=1000)
    project_name: ProjectKey | None = None

    @model_validator(mode="after")
    def sample_mode(self):
        if self.mode == Mode.full and (self.run_id or self.share_id):
            raise ValueError("仅只读模式可以指定 Run 或分享 ID")
        return self


class CheckFailure(Exception):
    pass

class CheckStopped(Exception):
    pass


def expect(condition, message):
    if not condition:
        raise CheckFailure(message)


def elapsed(start):
    return round((monotonic() - start) * 1000)


class Suite:
    def __init__(self, client, emit=None, stop=None):
        self.client = client
        self.results = {}
        self.artifacts = []
        self.requests = []
        self.reachable = True
        self.emit = emit or (lambda event: None)
        self.stop = stop

    @contextmanager
    def case(self, key, group, label, *, after=(), skip=None):
        if self.stop and self.stop.is_set():
            raise CheckStopped()
        result = {"id": key, "group": group, "label": label, "status": "skip",
                  "message": "", "elapsed_ms": 0, "requests": []}
        self.results[key] = result
        self.emit({"type": "case", "id": key, "group": group, "label": label, "status": "running"})
        missing = [self.results[item]["label"] for item in after if self.results[item]["status"] != "pass"]
        if not self.reachable or missing or skip:
            result["message"] = (
                "目标服务不可达" if not self.reachable else
                "前置检查未通过：" + "、".join(missing) if missing else skip
            )
            self.emit({"type": "case", **result})
            yield False
            return
        self.requests = result["requests"]
        start = monotonic()
        try:
            yield True
        except CheckFailure as exc:
            result.update(status="fail", message=str(exc))
        except (TypeError, KeyError, IndexError, AttributeError, ValueError):
            result.update(status="fail", message="响应字段或数据类型与接口契约不符")
        else:
            result.update(status="pass", message="断言通过")
        finally:
            result["elapsed_ms"] = elapsed(start)
            self.emit({"type": "case", **result})

    def request(self, method, path, status=200, *, key=None, raw=False, **kwargs):
        headers = kwargs.pop("headers", {})
        if key:
            headers["Authorization"] = f"Bearer {key}"
        entry = {"method": method, "path": path, "expected_status": status,
                 "actual_status": None, "elapsed_ms": 0}
        self.requests.append(entry)
        start = monotonic()
        try:
            response = self.client.request(method, path, headers=headers, **kwargs)
        except httpx.TimeoutException as exc:
            if path == "/healthz":
                self.reachable = False
            raise CheckFailure("请求超时") from exc
        except httpx.RequestError as exc:
            if path == "/healthz":
                self.reachable = False
            raise CheckFailure("连接目标服务或读取响应失败") from exc
        finally:
            entry["elapsed_ms"] = elapsed(start)
        entry["actual_status"] = response.status_code
        if path == "/api/v1/runs" and method == "POST" and key and response.status_code == 401:
            raise CheckFailure("目标服务拒绝了管理凭据")
        expect(response.status_code == status, f"预期 HTTP {status}，实际 HTTP {response.status_code}")
        if raw:
            return response
        if method == "HEAD":
            return response.headers
        body = response.json()
        expect(isinstance(body, dict), "预期 JSON 对象")
        return body

    def artifact(self, label, path):
        self.artifacts.append({"label": label, "url": f"{str(self.client.base_url).rstrip('/')}{path}"})
        self.emit({"type": "artifact", **self.artifacts[-1]})


def normalize_target(value):
    from urllib.parse import urlsplit

    try:
        raw = value.strip()
        url = urlsplit(raw)
        url.port
        if (url.scheme in ("http", "https") and url.hostname and url.username is None
                and url.path in ("", "/") and "?" not in raw and "#" not in raw
                and not any(char.isspace() for char in raw) and "\\" not in raw):
            return str(httpx.URL(raw)).rstrip("/")
    except (ValueError, httpx.InvalidURL):
        pass
    raise ValueError("服务地址应为 HTTP 或 HTTPS 源地址，例如 http://127.0.0.1:18013")


def run_checks(target, options, admin, emit=None, stop=None):
    from .scenarios import check_service, full, read_only

    if options.mode == Mode.full and not admin:
        raise ValueError("请配置 MINA_WANDB_ADMIN_KEY 后运行完整测试")
    start = monotonic()
    with httpx.Client(base_url=target, timeout=5, trust_env=False, follow_redirects=False) as client:
        suite = Suite(client, emit, stop)
        if options.mode == Mode.full:
            full(suite, admin, options.interval, options.project_name, options.steps)
        else:
            check_service(suite)
            read_only(suite, options)
    checks = list(suite.results.values())
    return {"target": target, "mode": options.mode.value, "elapsed_ms": elapsed(start),
            "checks": checks, "artifacts": suite.artifacts}
