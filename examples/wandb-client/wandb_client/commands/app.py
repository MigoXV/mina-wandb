import json
import logging
import os
from typing import Annotated

import typer
from pydantic import ValidationError

from ..runner import CheckInput, Mode, normalize_target, run_checks

app = typer.Typer(help="检查 Mina W&B 服务的接口和官方 SDK 写入链路", no_args_is_help=True)
Target = Annotated[str, typer.Option("--base-url", envvar="WANDB_BASE_URL", help="目标服务源地址")]
DEFAULT_TARGET = "http://127.0.0.1:18013"


@app.callback()
def configure_logging():
    logging.basicConfig(level=logging.INFO)
    logging.getLogger("httpx").setLevel(logging.WARNING)


def target_url(base_url):
    try:
        return normalize_target(base_url)
    except ValueError as exc:
        raise typer.BadParameter(str(exc), param_hint="--base-url") from exc


@app.command()
def serve(base_url: Target = DEFAULT_TARGET,
          host: Annotated[str, typer.Option(help="工作台监听地址")] = "0.0.0.0",
          port: Annotated[int, typer.Option(min=1, max=65535)] = 18014):
    """启动浏览器工作台。"""
    import uvicorn

    from ..web import create_app

    uvicorn.run(create_app(target_url(base_url), os.environ.get("MINA_WANDB_ADMIN_KEY")),
                host=host, port=port)


@app.command()
def check(
    base_url: Target = DEFAULT_TARGET,
    mode: Annotated[Mode, typer.Option()] = Mode.read_only,
    run_id: Annotated[str | None, typer.Option(help="只读模式抽样的 Run ID")] = None,
    share_id: Annotated[str | None, typer.Option(help="只读模式读取的分享 ID")] = None,
    project_name: Annotated[str | None, typer.Option(help="完整模式的 Project 名称，留空自动生成")] = None,
):
    """运行检查并在标准输出返回 JSON 报告。"""
    try:
        options = CheckInput(mode=mode, run_id=run_id, share_id=share_id, project_name=project_name)
    except ValidationError as exc:
        raise typer.BadParameter("请检查模式及 Run、分享 ID 的格式") from exc
    target = target_url(base_url)
    try:
        report = run_checks(target, options, os.environ.get("MINA_WANDB_ADMIN_KEY"))
    except ValueError as exc:
        raise typer.BadParameter(str(exc)) from exc
    typer.echo(json.dumps(report, ensure_ascii=False, indent=2))
    if any(item["status"] == "fail" for item in report["checks"]):
        raise typer.Exit(1)
