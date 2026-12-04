from collections import Counter
import json
import re
import subprocess
import sys
from queue import Empty, Queue
from random import Random
from threading import Thread
from time import monotonic
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from uuid import uuid4

from .runner import CheckFailure, CheckStopped, expect
from .sample_data import CLASSES, evaluation_note, evaluation_samples, prediction_rows
from .sdk_process import WORKER, sdk_environment


API = "/mina/api/v1"
PROJECTS = f"{API}/projects"
RUNS = f"{API}/runs"
SHARES = f"{API}/shares"
ENTITY = "mina"
LOSS = "train/loss"
SCORE = "eval/score"
GLOBAL_STEP = "trainer/global_step"
PUBLIC_CONFIG = {"batch_size": 4}
SDK_SUMMARY = 0.875
ID = re.compile(r"[A-Za-z0-9_-]{1,128}")

ROUTES = {
    "/healthz": {"get"},
    PROJECTS: {"get", "post"},
    PROJECTS + "/{entity}/{project}": {"get", "put"},
    RUNS: {"get", "post"},
    RUNS + "/{run_id}": {"get"},
    RUNS + "/{run_id}/metrics": {"get"},
    RUNS + "/{run_id}/series": {"get"},
    SHARES: {"post"},
    SHARES + "/{share_id}": {"get"},
}


def check_service(s):
    with s.case("health", "服务与路由", "健康检查") as run:
        if run:
            expect(s.request("GET", "/healthz")["status"] == "ok", "健康状态应为 ok")
    with s.case("openapi", "服务与路由", "OpenAPI 声明所有业务路由") as run:
        if run:
            paths = s.request("GET", "/openapi.json")["paths"]
            for path, methods in ROUTES.items():
                expect(methods <= paths.get(path, {}).keys(), f"缺少路由声明 {path}")
    with s.case("unknown", "服务与路由", "未知 API 返回 JSON 404") as run:
        if run:
            for method in ("GET", "HEAD"):
                body = s.request(method, f"{API}/fixture-missing", 404, headers={"Accept": "text/html"})
                expect("detail" in body if method == "GET" else
                       "application/json" in body.get("content-type", ""), "未知 API 应返回 JSON 404")


def valid_id(value):
    expect(isinstance(value, str) and ID.fullmatch(value), "服务返回了无效的资源标识")
    return value


def page(s, path, cursor_type, **params):
    body = s.request("GET", path, params=params)
    cursor = body["next_cursor"]
    expect(isinstance(body["items"], list) and (cursor is None or type(cursor) is cursor_type),
           "分页字段类型无效")
    return body["items"], cursor


def project_link(s, entity, project, label):
    s.artifact(label, "/?" + urlencode({"entity": entity, "project": project}))


def run_link(s, run_id, label):
    s.artifact(label, f"/runs/{run_id}?tab=overview")


def check_share(s, share_id):
    snapshot = s.request("GET", f"{SHARES}/{share_id}")
    expect(snapshot["id"] == share_id and snapshot["kind"] in ("panel", "report")
           and isinstance(snapshot["panels"], list) and snapshot["panels"]
           and isinstance(snapshot["runs"], list) and snapshot["runs"]
           and isinstance(snapshot["series"], list), "分享快照缺少有效的面板、运行或数据")
    return snapshot


def read_only(s, options):
    project_sample = None
    run_id = options.run_id
    metric = None
    with s.case("projects", "Projects", "项目目录与游标") as run:
        if run:
            items, cursor = page(s, PROJECTS, str, limit=1)
            if items:
                project_sample = (valid_id(items[0]["entity"]), valid_id(items[0]["project"]))
            if cursor is not None:
                following, _ = page(s, PROJECTS, str, limit=1, cursor=cursor)
                expect(following and (following[0]["entity"], following[0]["project"]) != project_sample,
                       "项目游标未返回下一页")
    with s.case("project", "Projects", "项目详情", after=("projects",),
                skip=None if project_sample else "目录中暂无 Project") as run:
        if run:
            entity, project = project_sample
            item = s.request("GET", f"{PROJECTS}/{entity}/{project}")
            expect((item["entity"], item["project"]) == project_sample and type(item["run_count"]) is int,
                   "项目详情与列表不一致")
            project_link(s, entity, project, "抽样 Project")
    with s.case("runs", "Runs 与指标", "运行列表与游标") as run:
        if run:
            items, cursor = page(s, RUNS, str, limit=1)
            sample = valid_id(items[0]["id"]) if items else None
            run_id = run_id or sample
            if cursor is not None:
                following, _ = page(s, RUNS, str, limit=1, cursor=cursor)
                expect(following and following[0]["id"] != sample, "运行游标未返回下一页")
    with s.case("run", "Runs 与指标", "运行详情", skip=None if run_id else "暂无可抽样的 Run") as run:
        if run:
            head = s.request("GET", f"{RUNS}/{run_id}")
            expect(head["id"] == run_id and isinstance(head["config"], dict)
                   and isinstance(head["summary"], dict), "运行标识、配置或摘要无效")
            run_link(s, run_id, "抽样 Run")
    with s.case("metrics", "Runs 与指标", "指标目录", after=("run",)) as run:
        if run:
            metrics = s.request("GET", f"{RUNS}/{run_id}/metrics")["items"]
            expect(isinstance(metrics, list) and all(isinstance(item["metric"], str)
                   and type(item["points"]) is int and item["points"] > 0 for item in metrics), "指标目录无效")
            metric = metrics[0]["metric"] if metrics else None
    with s.case("series", "Runs 与指标", "指标历史与游标", after=("metrics",),
                skip=None if metric else "抽样 Run 暂无指标") as run:
        if run:
            points, cursor = page(s, f"{RUNS}/{run_id}/series", int, metric=metric, limit=1)
            expect(len(points) == 1 and type(points[0]["offset"]) is int
                   and type(points[0]["step"]) is int and type(points[0]["value"]) in (int, float),
                   "缺少有效的标量点")
            if cursor is not None:
                following, _ = page(s, f"{RUNS}/{run_id}/series", int, metric=metric, limit=1, cursor=cursor)
                expect(following and following[0]["offset"] > cursor, "指标游标未向前推进")
    with s.case("share", "分享", "读取分享快照", skip=None if options.share_id else "指定分享 ID 后可检查") as run:
        if run:
            check_share(s, options.share_id)
            s.artifact("抽样分享", f"/?share={options.share_id}")
    with s.case("missing-share", "分享", "不存在的分享返回 404") as run:
        if run:
            s.request("GET", f"{SHARES}/fixture-{uuid4().hex}", 404)


def register(s, admin, project, run_id, name):
    body = {"id": run_id, "entity": ENTITY, "project": project, "name": name}
    record = s.request("POST", RUNS, key=admin, json=body)
    expect(record["id"] == run_id and record["entity"] == ENTITY and record["project"] == project
           and record["state"] == "registered", "运行登记返回的身份或初始状态不一致")
    key = record["api_key"]
    expect(isinstance(key, str) and len(key) == 40, "运行写入凭据格式不符")
    return key


def build_fixture(project, run_id, steps, interval):
    rng = Random(f"{run_id}:training")
    loss_scale = rng.uniform(.94, 1.06)
    samples = []
    for step in range(1, steps + 1):
        score = step / steps + rng.uniform(-.015, .015)
        samples.append({
            GLOBAL_STEP: step,
            LOSS: round(loss_scale * rng.uniform(.96, 1.04) / step, 6),
            SCORE: round(max(0.0, min(1.0, score)), 6),
        })
    return {
        "entity": ENTITY, "project": project, "id": run_id,
        "name": f"夹具 · 官方 SDK {run_id.removesuffix('-sdk')[-8:]}",
        "config": {**PUBLIC_CONFIG, "fixture_private": "synthetic"},
        "samples": samples, "score": round(SDK_SUMMARY + rng.uniform(-.02, .02), 6), "interval": interval,
    }


def write_sdk(target, key, fixture, emit, stop):
    with TemporaryDirectory(prefix="mina-wandb-sdk-") as directory:
        process = subprocess.Popen([sys.executable, str(WORKER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.DEVNULL, text=True, cwd=directory,
                                   env=sdk_environment(target, key, directory))
        lines = Queue()
        def read():
            for line in process.stdout:
                lines.put(line)
            lines.put(None)
        reader = Thread(target=read, daemon=True)
        reader.start()
        deadline = monotonic() + 30 + fixture["interval"] * (len(fixture["samples"]) - 1)
        stopping = False
        try:
            process.stdin.write(json.dumps(fixture))
            process.stdin.close()
            while True:
                if stop and stop.is_set() and not stopping:
                    stopping = True
                    process.terminate()
                    deadline = monotonic() + 20
                try:
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        raise CheckFailure("官方 W&B SDK 上报超时")
                    line = lines.get(timeout=min(0.2, remaining))
                except Empty:
                    continue
                if line is None:
                    break
                event = json.loads(line)
                emit(event)
            process.wait(timeout=max(0.1, deadline - monotonic()))
            if stopping or (stop and stop.is_set()):
                raise CheckStopped()
            expect(process.returncode == 0, f"官方 W&B SDK 退出码为 {process.returncode}")
        except subprocess.TimeoutExpired as exc:
            raise CheckFailure("官方 W&B SDK 上报超时") from exc
        finally:
            if process.poll() is None:
                process.kill()
            process.wait()
            reader.join(timeout=1)
            process.stdout.close()


def full(s, admin, interval, project_name, steps):
    suffix = uuid4().hex
    project = project_name or f"fixture-{suffix}"
    run_id = f"fixture-{suffix}-sdk"
    project_path = f"{PROJECTS}/{ENTITY}/{project}"
    fixture = build_fixture(project, run_id, steps, interval)
    samples = fixture["samples"]

    with s.case("register-sdk", "准备训练", "登记 Run 并获取写入凭据") as run:
        if run:
            key = register(s, admin, project, run_id, fixture["name"])
            record = s.request("GET", project_path)
            expect((record["entity"], record["project"], record["name"]) == (ENTITY, project, project),
                   "Run 的工程与指定名称不符")
            project_link(s, ENTITY, project, "测试 Project")
            run_link(s, run_id, "官方 SDK Run")

    with s.case("official-sdk", "W&B SDK", "初始化 Run、上报指标并结束", after=("register-sdk",)) as run:
        if run:
            write_sdk(str(s.client.base_url).rstrip("/"), key, fixture, s.emit, s.stop)

    with s.case("sdk-readback", "服务端读回", "验证运行状态、配置、摘要和指标", after=("official-sdk",)) as run:
        if run:
            head = s.request("GET", f"{RUNS}/{run_id}")
            expect((head["entity"], head["project"]) == (ENTITY, project), "Project 中未找到此次 SDK 运行")
            expect(head["state"] == "finished" and head["name"] == fixture["name"]
                   and head["config"] == PUBLIC_CONFIG and head["summary"].get(SCORE) == fixture["score"],
                   "SDK 运行状态、名称、公开配置或摘要不符")
            metrics = s.request("GET", f"{RUNS}/{run_id}/metrics")["items"]
            for metric in (LOSS, SCORE):
                points, cursor = page(s, f"{RUNS}/{run_id}/series", int, metric=metric, limit=steps)
                expect(cursor is None and [(point["step"], point["value"]) for point in points]
                       == [(sample[GLOBAL_STEP], sample[metric]) for sample in samples], f"{metric} 的步数或数值不符")
                expect(any(item["metric"] == metric and item["points"] == steps for item in metrics),
                       f"{metric} 的目录点数不符")

    with s.case("sdk-visuals", "服务端读回", "验证 SDK 图表、表格和媒体", after=("official-sdk",)) as run:
        if run:
            check_visuals(s, run_id, samples[:2])


def check_visuals(s, run_id, increments):
    root = f"{RUNS}/{run_id}"
    catalog = s.request("GET", f"{root}/visuals")
    kinds = {item["key"]: item["kind"] for item in catalog["items"]}

    def read_sample(key, kind):
        expect(kinds.get(key) == kind, f"可视化目录缺少 {key}（{kind}）")
        items = s.request("GET", f"{root}/visual-samples", params={"key": key, "kind": kind})["items"]
        expect(bool(items), f"未读回 {key} 的样本")
        return items[0]

    truth, probabilities, train_loss, _ = evaluation_samples(run_id)
    rows = prediction_rows(truth, probabilities)
    note = read_sample("eval/note", "text")["value"]
    expect(note == evaluation_note(rows), "评估文本与上报内容不符")
    histogram = read_sample("eval/confidence", "histogram")["value"]
    expect(sum(histogram["values"]) == len(rows), "置信度直方图的样本数不符")

    charts = catalog["settings"].get("charts", {})
    for key, spec in (
        ("eval/predictions", None),
        ("eval/confusion_table", "wandb/confusion_matrix/v1"),
        ("eval/precision_recall_table", "wandb/area-under-curve/v0"),
        ("eval/roc_table", "wandb/area-under-curve/v0"),
        ("eval/class_counts_table", "wandb/bar/v0"),
        ("eval/loss_curve_table", "wandb/line/v0"),
        ("eval/score_scatter_table", "wandb/scatter/v0"),
        ("eval/score_histogram_table", "wandb/histogram/v0"),
        ("eval/split_curves_table", "wandb/lineseries/v0"),
        ("eval/joined_predictions", None),
        ("eval/incremental", None),
        ("eval/partitioned", None),
    ):
        sample = read_sample(key, "table")
        table = s.request("GET", f"{root}/visual-table", params={"key": key, "offset": sample["offset"]})
        expect(bool(table["columns"] and table["data"]), f"{key} 的表格为空")
        if spec:
            expect(charts.get(key, {}).get("spec") == spec, f"{key} 的图表类型不符")
        if key == "eval/confusion_table":
            counts = Counter((actual, predicted) for actual, predicted, _ in rows)
            expected = [[actual, predicted, counts[actual, predicted]] for actual in CLASSES for predicted in CLASSES]
            expect(sorted(table["data"]) == sorted(expected), "混淆矩阵的分类计数不符")
        if key == "eval/class_counts_table":
            expect(table["data"] == [[name, truth.count(index)] for index, name in enumerate(CLASSES)],
                   "类别样本数不符")
        if key == "eval/loss_curve_table":
            expect(table["data"] == [[step, loss] for step, loss in enumerate(train_loss, 1)], "损失折线数值不符")
        if key == "eval/score_scatter_table":
            expect(table["data"] == [[index, row[2]] for index, row in enumerate(rows, 1)], "置信度散点数值不符")
        if key == "eval/predictions":
            expect(table["columns"] == ["真实类别", "预测类别", "置信度", "预览"] and table["total"] == len(rows)
                   and [row[:3] for row in table["data"]] == rows, "预测表格列名、样本数或预测值不符")
            image_path = table["data"][0][3]["path"]
            image = s.request("GET", f"{root}/visual-asset", params={"path": image_path}, raw=True)
            expect(image.headers["content-type"] == "image/png" and bool(image.content), "无法读回预测表格内的图片")
        if key == "eval/incremental":
            expect(table["data"] == [[sample[GLOBAL_STEP], sample[LOSS]] for sample in increments],
                   "增量表格未读回全部已提交的分片")
        if key == "eval/joined_predictions":
            expect(table["data"] == [[2, "狗", 2, "狗"]], "关联表格未按 id 合并")
        if key == "eval/partitioned":
            expect(table["data"] == [["猫"], ["狗"], ["鸟"]], "分区表格未读回全部分区")

    for key, kind, mime in (
        ("media/images", "image", "image/png"),
        ("media/annotated_image", "image", "image/png"),
        ("media/audio", "audio", "audio/wav"),
        ("media/video", "video", "image/gif"),
        ("media/html", "html", "text/html"),
        ("media/point_cloud", "object3d", "application/json"),
        ("media/water", "molecule", "application/octet-stream"),
        ("model/graph", "graph", "application/json"),
        ("eval/plotly", "plotly", "application/json"),
        ("eval/bokeh", "bokeh", "application/json"),
    ):
        value = read_sample(key, kind)["value"]
        path = value["filenames"][0] if kind == "image" else value["path"]
        asset = s.request("GET", f"{root}/visual-asset", params={"path": path}, raw=True)
        expect(asset.headers["content-type"].split(";", 1)[0] == mime and bool(asset.content),
               f"{key} 的文件类型或内容不符")
        if key == "media/annotated_image":
            mask = s.request("GET", f"{root}/visual-asset",
                             params={"path": value["all_masks"][0]["分割"]["path"]}, raw=True)
            expect(mask.content.startswith(b"\x89PNG\r\n\x1a\n"), "分割掩码未能读回")
            boxes = s.request("GET", f"{root}/visual-asset",
                              params={"path": value["all_boxes"][0]["检测"]["path"]})
            expect(boxes["box_data"][0]["class_id"] == 1, "检测框未能读回")
