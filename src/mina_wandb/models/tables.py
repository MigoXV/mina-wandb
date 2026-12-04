from sqlalchemy import REAL, Column, ForeignKey, Index, Integer, LargeBinary, MetaData, Table, Text, UniqueConstraint, text

metadata = MetaData()

projects = Table(
    "projects", metadata,
    Column("entity", Text, primary_key=True),
    Column("project", Text, primary_key=True),
    Column("name", Text, nullable=False),
    Column("description", Text, nullable=False, server_default=""),
    Column("created_at", Text, nullable=False),
)

runs = Table(
    "runs", metadata,
    Column("id", Text, primary_key=True, nullable=True),
    Column("entity", Text, nullable=False),
    Column("project", Text, nullable=False),
    Column("name", Text, nullable=False),
    Column("created_at", Text, nullable=False),
    Column("state", Text, nullable=False, server_default="registered"),
    Column("summary", Text, nullable=False, server_default="{}"),
    Column("config", Text, nullable=False, server_default="{}"),
)

history = Table(
    "history", metadata,
    Column("run_id", Text, ForeignKey(runs.c.id), primary_key=True),
    Column("offset", Integer, primary_key=True),
    Column("line", Text, nullable=False),
)

points = Table(
    "points", metadata,
    Column("run_id", Text, ForeignKey(runs.c.id), primary_key=True),
    Column("metric", Text, primary_key=True),
    Column("offset", Integer, primary_key=True),
    Column("step", Integer, nullable=False),
    Column("timestamp", REAL),
    Column("value", REAL, nullable=False),
)
Index("points_step", points.c.run_id, points.c.metric, points.c.step, points.c.offset)
Index("runs_project", runs.c.project, runs.c.created_at.desc(), runs.c.id.desc())
Index("runs_entity_project", runs.c.entity, runs.c.project, runs.c.created_at.desc(), runs.c.id.desc())

visual_samples = Table(
    "visual_samples", metadata,
    Column("run_id", Text, ForeignKey(runs.c.id, ondelete="CASCADE"), primary_key=True),
    Column("key", Text, primary_key=True),
    Column("offset", Integer, primary_key=True),
    Column("step", Integer, nullable=False),
    Column("kind", Text, nullable=False),
    Column("value", Text, nullable=False),
)

visual_assets = Table(
    "visual_assets", metadata,
    Column("run_id", Text, ForeignKey(runs.c.id, ondelete="CASCADE"), primary_key=True),
    Column("path", Text, primary_key=True),
    Column("size", Integer, nullable=False),
    Column("mime", Text, nullable=False),
    Column("digest", Text, nullable=False),
    Column("data", LargeBinary, nullable=False),
)

run_visual_settings = Table(
    "run_visual_settings", metadata,
    Column("run_id", Text, ForeignKey(runs.c.id, ondelete="CASCADE"), primary_key=True, nullable=True),
    Column("settings", Text, nullable=False),
)

run_console = Table(
    "run_console", metadata,
    Column("run_id", Text, ForeignKey(runs.c.id, ondelete="CASCADE"), primary_key=True),
    Column("offset", Integer, primary_key=True),
    Column("line", Text, nullable=False),
)

run_system = Table(
    "run_system", metadata,
    Column("run_id", Text, ForeignKey(runs.c.id, ondelete="CASCADE"), primary_key=True),
    Column("offset", Integer, primary_key=True),
    Column("line", Text, nullable=False),
)

visual_tables = Table(
    "visual_tables", metadata,
    Column("id", Text, primary_key=True, nullable=True),
    Column("run_id", Text, ForeignKey(runs.c.id, ondelete="CASCADE"), nullable=False),
    Column("client_id", Text, nullable=False),
    Column("collection", Text, nullable=False),
    Column("version", Integer, nullable=False),
    Column("digest", Text, nullable=False),
    Column("committed", Integer, nullable=False, server_default=text("0")),
    UniqueConstraint("run_id", "client_id"),
)

visual_table_entries = Table(
    "visual_table_entries", metadata,
    Column("id", Text, primary_key=True, nullable=True),
    Column("table_id", Text, ForeignKey(visual_tables.c.id, ondelete="CASCADE"), nullable=False),
    Column("path", Text, nullable=False),
    Column("digest", Text, nullable=False),
    Column("mime", Text, nullable=False),
    UniqueConstraint("table_id", "path"),
)

shares = Table(
    "shares", metadata,
    Column("id", Text, primary_key=True, nullable=True),
    Column("snapshot", Text, nullable=False),
)

share_visual_assets = Table(
    "share_visual_assets", metadata,
    Column("share_id", Text, ForeignKey(shares.c.id, ondelete="CASCADE"), primary_key=True),
    Column("run_id", Text, primary_key=True),
    Column("path", Text, primary_key=True),
    Column("mime", Text, nullable=False),
    Column("digest", Text, nullable=False),
    Column("data", LargeBinary, nullable=False),
)
