import { useEffect, useRef, useState } from "react";
import { api, ApiError, type MetricSummary, type ProjectKey, type RunDetailRecord } from "./api";
import { panelTitle, type VisualPanel } from "./charts/model";
import { sameProject, watchLive } from "./live";
import type { VisualCatalog, VisualDefinition, VisualKind } from "./run-visual-data";
import { defaultPanel, panelGroup } from "./workspace-state";

export async function readRunCharts(id: string, signal: AbortSignal, scope?: ProjectKey) {
  const path = "/runs/" + encodeURIComponent(id);
  const run = await api<RunDetailRecord>(path, { signal });
  if (scope && !sameProject(run, scope)) throw new ApiError(404, "运行不属于当前 Project。");
  const [catalog, visuals] = await Promise.all([
    api<{ items: MetricSummary[] }>(path + "/metrics", { signal }),
    api<VisualCatalog>(path + "/visuals", { signal }),
  ]);
  return { run, metrics: catalog.items.map(item => item.metric).sort(), visuals };
}

export type RunChartsData = Awaited<ReturnType<typeof readRunCharts>>;

let catalogBatchAvailable = true;

async function readCatalogBatch(ids: string[], signal: AbortSignal, scope?: ProjectKey) {
  if (scope && catalogBatchAvailable) {
    const path = `/projects/${encodeURIComponent(scope.entity)}/${encodeURIComponent(scope.project)}/workspace-catalog`;
    try {
      const { items } = await api<{ items: RunChartsData[] }>(path, {
        method: "POST", signal, body: JSON.stringify({ runs: ids }),
      });
      const byId = new Map(items.map(item => [item.run.id, item]));
      return ids.map(id => ({ status: "fulfilled" as const, value: byId.get(id) }));
    } catch (cause) {
      if (!(cause instanceof ApiError) || ![404, 405].includes(cause.status)) throw cause;
      catalogBatchAvailable = false;
    }
  }
  return Promise.allSettled(ids.map(async id => {
    try { return await readRunCharts(id, signal, scope); }
    catch (cause) {
      if (cause instanceof ApiError && cause.status === 404) return undefined;
      throw cause;
    }
  }));
}

export function reportedMetrics(metrics: string[], visuals: VisualCatalog) {
  return metrics.filter(metric => !visuals.settings.metrics?.[metric]?.hidden);
}

const mediaKinds = new Set<VisualKind>(["image", "audio", "video", "html", "object3d", "molecule", "plotly", "bokeh"]);
const mediaGroup = "Media";

export function isMediaKind(kind: VisualPanel["visual"]) {
  return kind !== undefined && mediaKinds.has(kind);
}

export function reportedVisualGroup(name: string, kind: VisualKind) {
  return !name.includes("/") && isMediaKind(kind) ? mediaGroup : panelGroup(name);
}

export function isMediaSection(group: string) {
  return group === mediaGroup || group.startsWith(mediaGroup + "/");
}

export function withReportedGroup(panel: VisualPanel, name: string, group: string, prefix = "") {
  if (panel.moved) return panel;
  if (/^system\/disk\.$/i.test(panel.group.slice(prefix.length)) && panel.group.startsWith(prefix) && panelGroup(name) === "System") {
    return { ...panel, group: prefix + "System" };
  }
  if (panel.visual && panel.group === prefix + panelGroup(name) && panel.group !== group) {
    return { ...panel, group };
  }
  return panel;
}

export function reportedVisual(item: VisualCatalog["items"][number], visuals: VisualCatalog) {
  const definitions = visuals.settings.charts;
  const definition = definitions && Object.hasOwn(definitions, item.key) ? definitions[item.key] : undefined;
  const name = definition?.name || item.key;
  return { name, group: reportedVisualGroup(name, item.kind), title: definition?.strings?.title || name, definition };
}

export type VisualSource = { run: RunDetailRecord; key: string; definition?: VisualDefinition; step: number; title: string };

export function visualSourceId(panelId: string, source: VisualSource) {
  // The SDK can report a raw table before the chart definition gives its panel a different name.
  // The underlying sample stream stays the same. User-created copies keep their own selections.
  return JSON.stringify([panelId.startsWith("_visual:") ? null : panelId, source.run.id, source.key]);
}

export function workspacePanels(catalogs: RunChartsData[]) {
  const scalars = new Map<string, RunDetailRecord[]>();
  const visuals = new Map<string, Map<string, VisualSource>>();
  const panels = new Map<string, VisualPanel>();
  for (const catalog of catalogs) {
    for (const metric of reportedMetrics(catalog.metrics, catalog.visuals)) {
      const runs = scalars.get(metric) ?? [];
      if (!runs.length) panels.set(metric, defaultPanel(metric));
      runs.push(catalog.run);
      scalars.set(metric, runs);
    }
    for (const item of catalog.visuals.items) {
      const { name, group, title, definition } = reportedVisual(item, catalog.visuals);
      // Reported scalar keys cannot start with an underscore.
      const id = visualPanelId(item.kind, name);
      const sources = visuals.get(id) ?? new Map<string, VisualSource>();
      const previous = sources.get(catalog.run.id);
      if (!previous || item.latest_step > previous.step) {
        sources.set(catalog.run.id, { run: catalog.run, key: item.key, definition, step: item.latest_step, title });
      }
      visuals.set(id, sources);
      if (!panels.has(id)) panels.set(id, { id, metric: name, group, visual: item.kind, options: {} });
    }
  }
  for (const [id, sources] of visuals) {
    const titles = new Set([...sources.values()].map(source => source.title));
    const title = titles.values().next().value;
    if (titles.size === 1 && title) panels.get(id)!.options.title = title;
  }
  const ordered = [...panels.values()].sort((left, right) => left.metric.localeCompare(right.metric) || left.id.localeCompare(right.id));
  return { panels: new Map(ordered.map(panel => [panel.id, panel])), scalars, visuals };
}

export function visualPanelId(kind: NonNullable<VisualPanel["visual"]>, name: string) {
  return "_visual:" + kind + ":" + name;
}

export function panelSearch(value: string) {
  const filter = value.trim();
  const fields = (panel: VisualPanel) => [panelTitle(panel), panel.metric, panel.group];
  if (filter.startsWith("/") && filter.endsWith("/") && filter.length > 1) {
    try {
      const expression = new RegExp(filter.slice(1, -1), "i");
      return { match: (panel: VisualPanel) => fields(panel).some(text => expression.test(text)) };
    } catch {
      return { match: () => false, error: "正则表达式无效。" };
    }
  }
  const term = filter.toLowerCase();
  return { match: (panel: VisualPanel) => fields(panel).some(text => text.toLowerCase().includes(term)) };
}

export function useWorkspaceCatalog(selection: string, entity?: string, project?: string) {
  const cache = useRef(new Map<string, RunChartsData>());
  const [result, setResult] = useState({ entries: new Map<string, RunChartsData>(), selection: "", retrying: false });
  useEffect(() => {
    const ids = JSON.parse(selection) as string[];
    if (!ids.length) return;
    const requested = new Set(ids);
    const data = cache.current;
    const controller = new AbortController();
    const { signal } = controller;
    const scope = entity && project ? {entity, project} : undefined;
    const failed = new Set<string>();
    let initial = true;
    const live = watchLive(async refresh => {
      const changed = refresh.kind === "changes" && refresh.changes.every(event => event.kind === "run")
        ? [...new Set(refresh.changes.flatMap(event => event.kind === "run" ? [event.id] : []))] : ids;
      const targets = refresh.kind === "poll" && failed.size ? [...failed] : changed.filter(id => requested.has(id));
      for (let index = 0; index < targets.length && !signal.aborted;) {
        // Publish a small lead batch so chart reads overlap the rest of the catalog.
        const size = initial && index === 0 ? 8 : scope && catalogBatchAvailable ? 24 : 8;
        const batch = targets.slice(index, index + size);
        index += batch.length;
        try {
          const results = await readCatalogBatch(batch, signal, scope);
          if (signal.aborted) return;
          results.forEach((entry, position) => {
            const id = batch[position];
            if (entry.status === "rejected") { failed.add(id); return; }
            failed.delete(id);
            if (entry.value) data.set(id, entry.value);
            else data.delete(id);
          });
        } catch {
          if (signal.aborted) return;
          batch.forEach(id => failed.add(id));
        }
        if (initial && index === batch.length && index < targets.length && data.size) {
          setResult({ entries: new Map(data), selection: "", retrying: false });
        }
      }
      initial = false;
      if (!signal.aborted) setResult({ entries: new Map(data), selection, retrying: !!failed.size });
      return !failed.size;
    }, event => event.kind === "run"
      ? requested.has(event.id) && (!entity || !project || sameProject(event, { entity, project })) &&
        (event.registered || event.listChanged || event.seriesChanged || !!event.visualsChanged)
      : event.deleted && event.projects.some(item => !entity || !project || sameProject(item, { entity, project })));
    return () => { live.close(); controller.abort(); };
  }, [selection, entity, project]);
  return result;
}
