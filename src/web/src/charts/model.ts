import type { MetricSeries } from "../metric-series";
import { parseExpression } from "./expression";
import type { VisualKind } from "../run-visual-data";

export type ChartSettings = {
  axis: "globalStep" | "timestamp";
  smoothing: number;
  raw: boolean;
  logarithmic: boolean;
  xMin?: number;
  xMax?: number;
  yMin?: number;
  yMax?: number;
  xLabel?: string;
  yLabel?: string;
  legend?: "none" | "top" | "bottom" | "left" | "right";
  fontSize?: 10 | 12 | 14;
  maxRuns?: number;
  groupBy?: "none" | "project" | "model_name" | "precision" | "strategy";
};

export type PanelOptions = Partial<ChartSettings> & {
  title?: string;
  metrics?: string[];
  expression?: string;
};

export type VisualPanel = { id: string; metric: string; group: string; options: PanelOptions; visual?: VisualKind; moved?: true };

export type Metric = {
  label: string;
  series: (MetricSeries & { runId: string; runName: string })[];
};

export function panelSources(panel: VisualPanel): string[] {
  if (panel.options.expression) return parseExpression(panel.options.expression).metrics;
  return panel.options.metrics?.length ? panel.options.metrics : [panel.metric];
}

export function panelTitle(panel: VisualPanel) {
  return panel.options.title?.trim() || panel.metric;
}

export const defaultSettings: ChartSettings = {
  axis: "globalStep", smoothing: 0, raw: true, logarithmic: false, legend: "top",
};
