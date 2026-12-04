import logging
from typing import Annotated

import typer
import uvicorn

app = typer.Typer(help="运行 Mina 独立训练可视化服务")


@app.callback()
def configure_logging():
    logging.basicConfig(level=logging.INFO)


@app.command()
def serve(
    host: Annotated[str, typer.Option(envvar="MINA_WANDB_HOST")] = "127.0.0.1",
    port: Annotated[int, typer.Option(envvar="MINA_WANDB_PORT")] = 18013,
):
    uvicorn.run("mina_wandb.commands.server:create_app", factory=True, host=host, port=port,
                timeout_graceful_shutdown=5)


if __name__ == "__main__":
    app()
