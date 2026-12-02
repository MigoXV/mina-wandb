#!/bin/sh
set -eu

: "${WANDB_BASE_URL:?请设置容器能访问的 Mina 服务基地址}"
example_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)

docker build --tag mina-wandb-report-example "$example_dir"
exec docker run --rm --env "WANDB_BASE_URL=$WANDB_BASE_URL" mina-wandb-report-example
