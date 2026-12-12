import { useEffect, useState } from "react";
import type { Point, Run } from "../api";
import { currentSeriesRevision, watchLive } from "../live";
import { queueSeriesPage } from "./series-queue";
import { parseExpression } from "./expression";
import { chartSources, panelSources, panelTitle, type ChartSettings, type Metric, type VisualPanel } from "./model";
import type { MetricPoint } from "../metric-series";

export type RawSeries = { run_id: string; metric: string; points: Point[] };

type CachedSeries = RawSeries & { revision: number };
const seriesCache = new Map<string, CachedSeries>();
let cachedPoints = 0;
const defaultPriority = () => true;

function saveSeries(key: string, value: CachedSeries) {
  const previous = seriesCache.get(key);
  if (previous?.revision === value.revision &&
      (previous.points.at(-1)?.offset ?? -1) > (value.points.at(-1)?.offset ?? -1)) return;
  cachedPoints -= previous?.points.length ?? 0;
  seriesCache.delete(key);
  seriesCache.set(key, value);
  cachedPoints += value.points.length;
  while (cachedPoints > 300_000 || seriesCache.size > 1_000) {
    const oldest = seriesCache.keys().next().value!;
    cachedPoints -= seriesCache.get(oldest)!.points.length;
    seriesCache.delete(oldest);
  }
}

export function usePanelData(panel: VisualPanel, runs: Run[], settings: ChartSettings, fixed?: RawSeries[],
  enabled = true, priority = defaultPriority) {
  let sourceNames: string[] = [];
  let error = "";
  try {
    sourceNames = chartSources(panel, settings);
  } catch (cause) {
    error = (cause as Error).message;
  }
  const request = JSON.stringify(runs.flatMap(({ id, entity, project, created_at }) =>
    sourceNames.map(metric => [id, entity, project, created_at, metric])));
  const [result, setResult] = useState<{ raw: Map<string, CachedSeries>; failed: boolean; loading: boolean }>();
  const keys = (JSON.parse(request) as unknown[][]).map(parts => JSON.stringify(parts));

  useEffect(() => {
    if (fixed || !enabled) return;
    const requested = JSON.parse(request) as [string, string | null, string, string, string][];
    if (!requested.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const sources = requested.map(parts => {
      const [id, entity, project, created_at, metric] = parts;
      return { key: JSON.stringify(parts), run: { id, entity: entity ?? undefined, project, created_at }, metric };
    });
    const runIds = new Set(sources.map(({ run }) => run.id));
    const series = new Map<string, CachedSeries>();
    const failed = new Set<string>();
    let initial = true;
    let previewTimer: number | undefined;
    for (const { key, run } of sources) {
      const cached = seriesCache.get(key);
      if (cached?.revision === currentSeriesRevision(run.id)) series.set(key, cached);
    }
    function publish(loading: boolean) {
      if (!signal.aborted) setResult({ raw: new Map(series), failed: failed.size > 0, loading });
    }
    const live = watchLive(async refresh => {
      const changed = refresh.kind === "changes" ? new Set(refresh.changes.flatMap(event =>
        event.kind === "run" ? [event.id] : [])) : undefined;
      const retryOnly = refresh.kind === "poll" && failed.size > 0;
      let updated = false;
      const preview = initial && sources.some(({ key }) => !series.has(key));
      if (initial) publish(preview);
      await Promise.all(sources.map(async ({ key, run, metric }) => {
        if ((changed && !changed.has(run.id)) || (retryOnly && !failed.has(key))) return;
        const previous = series.get(key);
        const revision = currentSeriesRevision(run.id);
        const prior = previous?.revision === revision ? previous : undefined;
        const added: Point[] = [];
        let cursor: number | null = prior?.points.at(-1)?.offset ?? -1;
        try {
          while (cursor !== null) {
            const page = await queueSeriesPage(run, metric, cursor, revision, signal, priority);
            added.push(...page.items);
            cursor = page.next_cursor;
          }
          if (signal.aborted) return;
          failed.delete(key);
          if (prior && !added.length) return;
          const value = { run_id: run.id, metric, revision, points: prior ? prior.points.concat(added) : added };
          series.set(key, value);
          if (revision === currentSeriesRevision(run.id)) saveSeries(key, value);
          updated = true;
          if (preview && added.length && previewTimer === undefined) {
            previewTimer = window.setTimeout(() => {
              previewTimer = undefined;
              publish(true);
            }, 120);
          }
        } catch {
          if (!signal.aborted) failed.add(key);
        }
      }));
      if (signal.aborted) return;
      window.clearTimeout(previewTimer);
      previewTimer = undefined;
      if (initial || updated || failed.size) publish(false);
      else setResult(current => current?.failed ? { ...current, failed: false } : current);
      initial = false;
      return !failed.size;
    }, event => event.kind === "run" && (event.seriesChanged || event.registered || !!event.axesChanged || !!event.deleted) &&
      runIds.has(event.id));
    return () => { live.close(); controller.abort(); window.clearTimeout(previewTimer); };
  }, [request, fixed, enabled, priority]);

  const raw = fixed?.filter(item => sourceNames.includes(item.metric) && runs.some(run => run.id === item.run_id)) ??
    keys.flatMap(key => result?.raw.get(key) ?? []);
  const loading = !fixed && keys.length > 0 && (!result || result.loading ||
    (!result.failed && keys.some(key => !result.raw.has(key))));
  return { raw, loading, error: error || (result?.failed ? "部分曲线暂时不可用" : "") };
}

function point(raw: Point, value: number | null = raw.value): MetricPoint {
  return {
    value, globalStep: raw.sdk_step ?? raw.step, optimizerStep: null, epoch: null,
    timestamp: raw.timestamp === null ? null : raw.timestamp * 1000,
  };
}

export function makeMetric(panel: VisualPanel, runs: Run[], raw: RawSeries[], settings: ChartSettings): Metric {
  const label = panelTitle(panel);
  const result: Metric = { label, series: [] };
  const field = settings.axis === "field" ? settings.axisField : undefined;
  const xByRun = new Map<string, Map<number, number>>();
  if (field) {
    for (const item of raw) {
      if (item.metric !== field) continue;
      const byStep = new Map<number, number>();
      for (const sample of item.points) if (Number.isFinite(sample.value)) byStep.set(sample.step, sample.value);
      xByRun.set(item.run_id, byStep);
    }
  }
  function coordinates(runId: string, samples: { point: Point; value: number | null }[]) {
    if (!field) return samples.map(sample => point(sample.point, sample.value));
    const byStep = xByRun.get(runId);
    if (!byStep) return [];
    const paired = new Map<number, { point: Point; value: number }>();
    for (const sample of samples) {
      const x = byStep.get(sample.point.step);
      if (x === undefined || sample.value === null || !Number.isFinite(sample.value)) continue;
      const previous = paired.get(x)?.point;
      if (!previous || sample.point.step > previous.step ||
        (sample.point.step === previous.step && sample.point.offset >= previous.offset)) {
        paired.set(x, { point: sample.point, value: sample.value });
      }
    }
    return [...paired].sort(([a], [b]) => a - b).map(([x, sample]) => ({
      ...point(sample.point, sample.value), globalStep: x,
    }));
  }
  if (panel.options.expression) {
    let expression;
    try { expression = parseExpression(panel.options.expression); }
    catch { return result; }
    const sources = new Set(expression.metrics);
    for (const run of runs) {
      const rows = new Map<number, { point: Point; values: Map<string, number> }>();
      for (const series of raw.filter(item => item.run_id === run.id)) {
        if (!sources.has(series.metric)) continue;
        for (const sample of series.points) {
          const coordinate = field ? sample.step : settings.axis === "timestamp" ? sample.timestamp : sample.sdk_step ?? sample.step;
          if (coordinate === null) continue;
          const row = rows.get(coordinate) ?? { point: sample, values: new Map() };
          row.values.set(series.metric, sample.value);
          rows.set(coordinate, row);
        }
      }
      result.series.push({
        id: run.id, name: label, label: run.name, runId: run.id, runName: run.name,
        points: coordinates(run.id, [...rows].sort(([a], [b]) => a - b)
          .map(([, row]) => ({ point: row.point, value: expression.evaluate(row.values) }))),
      });
    }
  } else {
    const sources = new Set(panelSources(panel));
    const multiple = (panel.options.metrics?.length ?? 0) > 1;
    for (const item of raw) {
      const run = runs.find(run => run.id === item.run_id);
      if (!run || !sources.has(item.metric)) continue;
      result.series.push({
        id: JSON.stringify([run.id, item.metric]), name: item.metric,
        label: multiple ? `${run.name} · ${item.metric}` : run.name,
        runId: run.id, runName: run.name, points: field
          ? coordinates(run.id, item.points.map(sample => ({ point: sample, value: sample.value })))
          : item.points.map(sample => point(sample)),
      });
    }
  }
  const groupBy = settings.groupBy;
  if (!groupBy || groupBy === "none") return result;
  const groups = new Map<string, { name: string; field: string; runs: Map<number, Map<string, MetricPoint>> }>();
  for (const series of result.series) {
    const run = runs.find(run => run.id === series.runId)!;
    const field = groupBy === "project" ? run.project : String(run.config?.[groupBy] ?? "未记录");
    const key = JSON.stringify([field, series.name]);
    const group = groups.get(key) ?? { name: series.name, field, runs: new Map() };
    for (const sample of series.points) {
      const x = settings.axis === "timestamp" ? sample.timestamp : sample.globalStep;
      if (x == null) continue;
      const perRun = group.runs.get(x) ?? new Map<string, MetricPoint>();
      perRun.set(run.id, sample);
      group.runs.set(x, perRun);
    }
    groups.set(key, group);
  }
  result.series = [...groups].map(([key, group]) => ({
    id: key, runId: key, name: group.name,
    runName: group.field, label: `${group.field} · ${group.name}（均值）`,
    points: [...group.runs].sort(([a], [b]) => a - b).flatMap(([, values]) => {
      const points = [...values.values()].filter(item => item.value !== null);
      return points.length ? [{
        ...points[0],
        value: points.reduce((sum, point) => sum + (point.value ?? 0) / points.length, 0),
      }] : [];
    }),
  }));
  return result;
}

export function panelRuns(runs: Run[], maxRuns?: number) {
  return maxRuns ? runs.slice(0, maxRuns) : runs;
}
