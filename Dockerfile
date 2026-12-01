FROM node:24-bookworm AS frontend
WORKDIR /src/web
RUN corepack enable && corepack prepare pnpm@10.33.0 --activate
COPY src/web/package.json src/web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY src/web ./
RUN pnpm run build

FROM python:3.10-slim-bookworm
ENV POETRY_VIRTUALENVS_CREATE=false PYTHONUNBUFFERED=1
WORKDIR /app
RUN pip install --no-cache-dir poetry==2.4.1
COPY pyproject.toml poetry.lock README.md ./
RUN poetry install --only main --no-root --no-interaction
COPY src/mina_wandb src/mina_wandb
COPY --from=frontend /src/web/dist src/web/dist
RUN poetry install --only-root --no-interaction
ENV MINA_WANDB_DB=/data/experiments.sqlite3 MINA_WANDB_HOST=0.0.0.0
EXPOSE 18013
CMD ["mina-wandb", "serve"]
