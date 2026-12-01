import { useEffect, useRef, useState } from "react";
import { loadSeries, type Point, type Run } from "../api";
import { watchLive } from "../live";
import { parseExpression } from "./expression";
import { panelSources, panelTitle, type ChartSettings, type Metric, type VisualPanel } from "./model";
import type { MetricPoint } from "../metric-series";

export type RawSeries = { run_id: string; metric: string; points: Point[] };

export function usePanelData(panel: VisualPanel, runs: Run[], fixed?: RawSeries[]) {
  let sourceNames: string[] = [];
  let error = "";
  try {
    sourceNames = panelSources(panel);
  } catch (cause) {
    error = (cause as Error).message;
  }
  const seriesKey = (run: Pick<Run, "id" | "created_at">, metric: string) => JSON.stringify([run.id, run.created_at, metric]);
  const keys = runs.flatMap(run => sourceNames.map(metric => seriesKey(run, metric)));
  const request = JSON.stringify(keys);
  const cache = useRef(new Map<string, RawSeries>());
  const [result, setResult] = useState<{ raw: Map<string, RawSeries>; failed: boolean }>();

  useEffect(() => {
    if (fixed) return;
    const requested = JSON.parse(request) as string[];
    if (!requested.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const series = new Map(requested.map(key => {
      const [run_id, , metric] = JSON.parse(key) as [string, string, string];
      return [key, cache.current.get(key) ?? { run_id, metric, points: [] }];
    }));
    const runIds = new Set([...series.values()].map(item => item.run_id));
    const reset = new Set<string>();
    const failed = new Set<string>();
    const live = watchLive(async refresh => {
      const changed = refresh.kind === "changes" ? new Set<string>() : undefined;
      const registered = new Set<string>();
      if (refresh.kind === "changes") {
        for (const event of refresh.changes) {
          if (event.kind !== "run") continue;
          changed?.add(event.id);
          if (event.registered || event.axesChanged) registered.add(event.id);
        }
      }
      await Promise.all([...series].map(async ([key, item]) => {
        if (changed && !changed.has(item.run_id)) return;
        if (refresh.kind === "sync" || registered.has(item.run_id)) reset.add(key);
        try {
          const replace = reset.has(key);
          const points = await loadSeries(item.run_id, item.metric, signal, replace ? -1 : item.points.at(-1)?.offset);
          if (replace || points.length) series.set(key, { ...item, points: replace ? points : item.points.concat(points) });
          reset.delete(key);
          failed.delete(key);
        } catch {
          failed.add(key);
        }
      }));
      if (signal.aborted) return;
      cache.current = series;
      setResult({ raw: new Map(series), failed: failed.size > 0 });
      return !failed.size;
    }, event => event.kind === "run" && (event.seriesChanged || event.registered || !!event.axesChanged) && runIds.has(event.id));
    return () => { live.close(); controller.abort(); };
  }, [request, fixed]);

  return { raw: fixed?.filter(item => sourceNames.includes(item.metric) && runs.some(run => run.id === item.run_id)) ??
    keys.flatMap(key => result?.raw.get(key) ?? []), error: error || (result?.failed ? "部分曲线暂时不可用" : "") };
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
  if (panel.options.expression) {
    let expression;
    try { expression = parseExpression(panel.options.expression); }
    catch { return result; }
    for (const run of runs) {
      const rows = new Map<number, { point: Point; values: Map<string, number> }>();
      for (const series of raw.filter(item => item.run_id === run.id)) {
        for (const sample of series.points) {
        const coordinate = settings.axis === "timestamp" ? sample.timestamp : sample.sdk_step ?? sample.step;
          if (coordinate === null) continue;
          const row = rows.get(coordinate) ?? { point: sample, values: new Map() };
          row.values.set(series.metric, sample.value);
          rows.set(coordinate, row);
        }
      }
      result.series.push({
        id: run.id, name: label, label: run.name, runId: run.id, runName: run.name,
        points: [...rows].sort(([a], [b]) => a - b).map(([, row]) => point(row.point, expression.evaluate(row.values))),
      });
    }
  } else {
    const multiple = (panel.options.metrics?.length ?? 0) > 1;
    for (const item of raw) {
      const run = runs.find(run => run.id === item.run_id);
      if (!run) continue;
      result.series.push({
        id: JSON.stringify([run.id, item.metric]), name: item.metric,
        label: multiple ? `${run.name} · ${item.metric}` : run.name,
        runId: run.id, runName: run.name, points: item.points.map(sample => point(sample)),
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
