FROM registry.cn-hangzhou.aliyuncs.com/migo-dl/node:24-alpine-pnpm-builder AS frontend
WORKDIR /src/web
COPY src/web/package.json src/web/pnpm-lock.yaml src/web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY src/web ./
RUN pnpm run build

FROM registry.cn-hangzhou.aliyuncs.com/migo-dl/python:3.10.18-poetry-0-4-1
WORKDIR /app
ENV POETRY_VIRTUALENVS_IN_PROJECT=true PYTHONUNBUFFERED=1 PATH="/app/.venv/bin:$PATH"
COPY pyproject.toml poetry.lock README.md ./
RUN poetry env use /usr/local/bin/python3.10 && poetry install --only main --no-root --no-interaction
COPY src/mina_wandb src/mina_wandb
COPY --from=frontend /src/web/dist src/web/dist
RUN poetry install --only-root --no-interaction
ENV MINA_WANDB_DB=/data/experiments.sqlite3 MINA_WANDB_HOST=0.0.0.0
EXPOSE 18013
CMD ["mina-wandb", "serve"]
