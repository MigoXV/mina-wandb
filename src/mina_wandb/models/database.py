from contextlib import closing, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import URL, create_engine, event, func, inspect, select
from sqlalchemy.dialects.sqlite import insert
from sqlalchemy.engine import Engine
from sqlalchemy.pool import NullPool
from sqlalchemy.schema import CreateColumn

from mina_wandb.models.tables import metadata, points, projects, runs


def timestamp_microseconds(value):
    if value is None:
        return None
    try:
        timestamp = datetime.fromisoformat(value.removesuffix("Z") + "+00:00" if value.endswith("Z") else value)
    except ValueError:
        return None
    if timestamp.tzinfo is None:
        timestamp = timestamp.replace(tzinfo=timezone.utc)
    return (timestamp - datetime(1970, 1, 1, tzinfo=timezone.utc)) // timedelta(microseconds=1)


@contextmanager
def transaction(engine: Engine, *, immediate: bool = False):
    with engine.connect().execution_options(sqlite_immediate=immediate) as connection, connection.begin():
        yield connection


def open_database(path: Path) -> Engine:
    path.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(URL.create("sqlite", database=str(path)),
                           connect_args={"timeout": 10}, poolclass=NullPool)

    @event.listens_for(engine, "connect")
    def configure_connection(connection, _record):
        connection.isolation_level = None
        with closing(connection.cursor()) as cursor:
            cursor.execute("PRAGMA foreign_keys=ON")
        connection.create_function("timestamp_microseconds", 1, timestamp_microseconds, deterministic=True)

    @event.listens_for(engine, "begin")
    def begin(connection):
        immediate = connection.get_execution_options().get("sqlite_immediate")
        connection.exec_driver_sql("BEGIN IMMEDIATE" if immediate else "BEGIN")

    # SQLite changes the journal mode outside a transaction.
    with closing(engine.raw_connection()) as connection, closing(connection.cursor()) as cursor:
        cursor.execute("PRAGMA journal_mode=WAL")
    with transaction(engine, immediate=True) as connection:
        metadata.create_all(connection)
        if "config" not in {column["name"] for column in inspect(connection).get_columns("runs")}:
            config = CreateColumn(runs.c.config).compile(dialect=connection.dialect)
            connection.exec_driver_sql(f"ALTER TABLE runs ADD COLUMN {config}")
        for table in (runs, points):
            for index in table.indexes:
                index.create(connection, checkfirst=True)
        backfill = select(runs.c.entity, runs.c.project, runs.c.project, func.min(runs.c.created_at)).group_by(
            runs.c.entity, runs.c.project
        )
        connection.execute(insert(projects).prefix_with("OR IGNORE").from_select(
            ["entity", "project", "name", "created_at"], backfill
        ))
    return engine
