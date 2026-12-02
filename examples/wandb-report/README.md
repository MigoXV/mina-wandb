# 最小 W&B 上报示例

在仓库根目录启动示例容器，使用容器能访问的 Mina 服务地址：

```bash
WANDB_BASE_URL=http://100.64.0.7:18013 ./examples/wandb-report/run.sh
```

脚本构建带有 `wandb==0.28.0` 的示例镜像，通过 `docker run --env` 注入基地址，由 W&B SDK 自动读取。需要手工启动时，可以复用构建好的镜像：

```bash
docker run --rm -e WANDB_BASE_URL=http://100.64.0.7:18013 mina-wandb-report-example
```

示例在 `mina-example` 项目下创建一个 Run，实际写入 5 条 `loss`，并打印 Run 链接。

也可以在宿主机直接运行：

```bash
poetry install
WANDB_BASE_URL=http://127.0.0.1:18013 poetry run python examples/wandb-report/report.py
```
