"""Append-only reductions. The checkpoint and aggregates always commit together."""

import asyncio
import logging

from sqlalchemy import select

from mina_wandb.models.tables import runs

logger = logging.getLogger(__name__)

# Strict comparisons retain the first step on ties. The weighted form avoids
# overflow from summing an arbitrary number of large finite measurements.
MERGE = """
INSERT INTO metric_stats(run_id,metric,last,low,high,low_step,high_step,average,samples)
VALUES (?,?,?,?,?,?,?,?,?)
ON CONFLICT(run_id,metric) DO UPDATE SET
    last=excluded.last,
    low_step=CASE WHEN excluded.low<low THEN excluded.low_step ELSE low_step END,
    high_step=CASE WHEN excluded.high>high THEN excluded.high_step ELSE high_step END,
    low=min(low,excluded.low), high=max(high,excluded.high),
    average=average*(1.0*samples/(samples+excluded.samples))
            +excluded.average*(1.0*excluded.samples/(samples+excluded.samples)),
    samples=samples+excluded.samples
"""


def reduce_points(db, run_id, points, processed, system_processed, pending=False):
    values = {}
    for metric, value, step in points:
        if metric not in values:
            values[metric] = (value, value, value, step, step, value, 1)
            continue
        _, low, high, low_step, high_step, mean, n = values[metric]
        if value < low:
            low, low_step = value, step
        if value > high:
            high, high_step = value, step
        values[metric] = (value, low, high, low_step, high_step,
                          mean*(n/(n+1)) + value/(n+1), n+1)
    if values:
        db.exec_driver_sql(MERGE, [(run_id, name, *stats) for name, stats in values.items()])
    db.exec_driver_sql("INSERT OR REPLACE INTO stats_progress VALUES (?,?,?,?)",
                       (run_id, processed, system_processed, int(pending)))


def checkpoint(db, run_id):
    return db.exec_driver_sql("SELECT processed,system_processed FROM stats_progress WHERE run_id=?",
                              (run_id,)).first() or (0, 0)


def system_offset(db, run_id):
    return db.exec_driver_sql("SELECT coalesce(max(offset)+1,0) FROM run_system WHERE run_id=?",
                              (run_id,)).scalar()


def append_stats(db, run_id, points, first, end, sys_first, sys_end, late):
    pos, sys_pos = checkpoint(db, run_id)
    if late:
        # Sparse system streams can fill a gap before the checkpoint.
        # Re-read that prefix to preserve chronological last and first ties.
        db.exec_driver_sql("DELETE FROM metric_stats WHERE run_id=? AND metric GLOB 'System/*'", (run_id,))
        sys_pos = 0
        sys_first = 0
        points = [point for point in points if not point[0].startswith("System/")]
        points.extend(db.exec_driver_sql(
            "SELECT metric,value,step FROM points WHERE run_id=? AND metric GLOB 'System/*' ORDER BY offset",
            (run_id,)))
    # A live stream can advance while the other stream is still being backfilled.
    if first != pos or sys_pos != sys_first:
        db.exec_driver_sql("INSERT OR REPLACE INTO stats_progress VALUES (?,?,?,1)", (run_id, pos, sys_pos))
        return
    reduce_points(db, run_id, points, end, sys_end)


def backfill_chunk(store, run_id, size=2000):
    with store.connection(immediate=True) as db:
        run = db.execute(select(runs).where(runs.c.id == run_id)).mappings().first()
        if run is None:
            return False
        start, sys_start = checkpoint(db, run_id)
        end = store.next_offset(db, run_id)
        sys_end = system_offset(db, run_id)
        if start >= end and sys_start >= sys_end:
            return False
        stop = min(start + size, end)
        sys_stop = min(sys_start + size, sys_end)
        pending = stop < end or sys_stop < sys_end
        batch = db.exec_driver_sql(
            """SELECT metric,value,step FROM points WHERE run_id=? AND
               ((metric NOT GLOB 'System/*' AND offset>=? AND offset<?)
                OR (metric GLOB 'System/*' AND offset>=? AND offset<?)) ORDER BY offset""",
            (run_id, start, stop, sys_start, sys_stop))
        reduce_points(db, run_id, batch, stop, sys_stop, pending)
    if not pending:
        store.notify_run_changed(run, series_changed=True)
    return pending


def pending_runs(store):
    with store.connection() as db:
        return db.exec_driver_sql("""
            SELECT r.id FROM runs r LEFT JOIN stats_progress p ON p.run_id=r.id
            WHERE EXISTS (SELECT 1 FROM history h WHERE h.run_id=r.id
                          AND h.offset >= coalesce(p.processed,0))
               OR EXISTS (SELECT 1 FROM run_system s WHERE s.run_id=r.id
                          AND s.offset >= coalesce(p.system_processed,0))
        """).scalars().all()


async def backfill(store):
    try:
        for run_id in await asyncio.to_thread(pending_runs, store):
            while await asyncio.to_thread(backfill_chunk, store, run_id):
                await asyncio.sleep(0.02)
            await asyncio.sleep(0.01)
    except Exception:
        logger.exception("历史统计回填中断，重启后将从已提交的位置继续")
