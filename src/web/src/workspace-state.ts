import { useContext, useEffect, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import type { ChartDefaults, VisualPanel } from "./charts/model";
import type { Point, Run } from "./api";
import { panelSources, resolveChartSettings } from "./charts/model";
import type { VisualDefinition, VisualSample } from "./run-visual-data";

import { TaskPreferences, isLayoutKey } from "./account-preferences";

export function readPreference<T>(key: string, initial: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T ?? initial;
  } catch {
    return initial;
  }
}

export function usePreference<T>(name: string, initial: T, persistLocally = true): [T, Dispatch<SetStateAction<T>>] {
  const context = useContext(TaskPreferences);
  const account = isLayoutKey(name) ? context : null;
  const key = "mina-wandb:" + name;
  const [value, setValue] = useState(() => !account && persistLocally ? readPreference(key, initial) : initial);
  useEffect(() => {
    if (account || !persistLocally) return;
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch { /* The workspace remains usable when browser storage is unavailable. */ }
  }, [key, value, account, persistLocally]);
  if (account) {
    return [(account.values[name] as T | undefined) ?? initial, update => account.change(old => ({
      ...old, [name]: typeof update === "function" ? (update as (v: T) => T)((old[name] as T | undefined) ?? initial) : update,
    }))];
  }
  return [value, setValue];
}

export function panelGroup(key: string) {
  if (/^system\/disk\.\//i.test(key)) return "System";
  const slash = key.lastIndexOf("/");
  return slash > 0 ? key.slice(0, slash) : key;
}

export function orderSectionGroups(saved: string[], groups: string[], prefix = "") {
  const isSystem = (group: string) => group.toLowerCase() === prefix + "system";
  const defaults = groups.filter(group => !isSystem(group)).concat(groups.filter(isSystem));
  return [...new Set([...saved, ...defaults])];
}

export function defaultPanel(metric: string): VisualPanel {
  return { id: metric, metric, group: panelGroup(metric), options: {} };
}

export function newPanelId() {
  return "panel-" + Array.from(crypto.getRandomValues(new Uint32Array(4)), word => word.toString(16)).join("-");
}

export function freezePanel(panel: VisualPanel, defaults: ChartDefaults, offset?: number) {
  const options = { ...panel.options, ...resolveChartSettings(defaults, panel.options), xRangeAxis: undefined };
  if (options.title) options.title = Array.from(options.title).slice(0, 180).join("");
  return { id: panel.id, metric: panel.metric, sources: panelSources(panel), options,
    visual: panel.visual, visual_offset: panel.visual ? offset : undefined };
}

export type FrozenVisualSource = { run_id: string; key: string; offset?: number };
export type FrozenPanel = ReturnType<typeof freezePanel> & {
  run_ids?: string[]; visual_sources?: FrozenVisualSource[];
};
export type SavedShare = {
  id: string;
  kind: "panel" | "report";
  title: string;
  created_at: string;
  panels: FrozenPanel[];
  runs: Run[];
  series: { run_id: string; metric: string; points: Point[] }[];
  visuals?: { panel_id: string; run_id: string; sample: VisualSample; definition?: VisualDefinition }[];
};
