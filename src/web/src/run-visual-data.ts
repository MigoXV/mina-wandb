import { engineHref } from "./mount";
import type { Page } from "./api";

export type VisualKind = "text" | "image" | "audio" | "video" | "html" | "table" | "histogram" |
  "graph" | "plotly" | "bokeh" | "object3d" | "molecule" | "external";
export type VisualDefinition = { name: string; spec: string; fields: Record<string, string>; strings: Record<string, string> };
export type VisualCatalog = {
  items: { key: string; kind: VisualKind; samples: number; latest_step: number }[];
  settings: { charts?: Record<string, VisualDefinition>; metrics?: Record<string, { stepMetric: string | null; hidden: boolean }> };
};
export type VisualSample = { offset: number; step: number; kind: VisualKind; value: unknown };
export type VisualPage = Page<VisualSample, number>;

export function assetHref(run: string, path: string, share?: string) {
  if (share) return engineHref("/api/v1/shares/") + encodeURIComponent(share) + "/visual-asset?" + new URLSearchParams({ path, run_id: run });
  return engineHref("/api/v1/runs/") + encodeURIComponent(run) + "/visual-asset?" + new URLSearchParams({ path });
}

export function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export type TableData = { columns: string[]; data: unknown[][] };

export function readTable(value: unknown): TableData | undefined {
  const { columns, data } = asObject(value);
  if (!Array.isArray(columns) || !columns.every(cell => typeof cell === "string") || !Array.isArray(data)) return;
  return { columns, data: data.filter(Array.isArray) };
}

export function knownTableChart(spec: string) {
  return /^wandb\/(?:bar|scatter|line|lineseries|histogram|confusion_matrix|area-under-curve|metrics|silhouette_|residuals_plot|outliers|learning_curve|feature_importances|elbow|decision_boundaries|class_proportions|calibration)\/v\d+$/.test(spec);
}
