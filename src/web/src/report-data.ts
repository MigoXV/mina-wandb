import { engineHref } from "./mount";
import { api, type Run } from "./api";
import { defaultSettings, panelTitle, type VisualPanel } from "./charts/model";
import { freezePanel, type FrozenPanel, type FrozenVisualSource, type SavedShare } from "./workspace-state";

export type ReportDraft = { title: string; items: { panel: FrozenPanel; runs: string[] }[] };

export async function makeShare(kind: SavedShare["kind"], title: string, runs: string[], panels: FrozenPanel[]) {
  const result = await api<{ id: string; path: string }>("/shares", {
    method: "POST", body: JSON.stringify({ kind, title, runs, panels }),
  });
  return new URL(engineHref(result.path), location.origin).href;
}

export async function tryCopy(url: string) {
  if (!navigator.clipboard) return false;
  try { await navigator.clipboard.writeText(url); return true; }
  catch { return false; }
}

export function addToReport(draft: ReportDraft, panel: VisualPanel, defaults: typeof defaultSettings, runs: Run[],
                            offset?: number, visualSources?: FrozenVisualSource[]): ReportDraft {
  const panelCopy = freezePanel(panel, defaults, offset);
  const ids = runs.map(run => run.id);
  const item = { panel: { ...panelCopy, run_ids: ids, visual_sources: visualSources }, runs: ids };
  return { title: draft.title || panelTitle(panel), items: [...draft.items.filter(entry => entry.panel.id !== panel.id), item] };
}
