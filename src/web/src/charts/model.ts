import type { MetricSeries } from "../metric-series";
import { parseExpression } from "./expression";
import type { VisualKind } from "../run-visual-data";
import { smoothingSettings, type Smoothing } from "./smoothing";

export type ChartSettings = Smoothing & {
  axis: "globalStep" | "timestamp" | "field";
  axisField?: string;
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

export type AxisRange = { min?: number; max?: number };
export type ChartRangeKey = "globalStep" | "timestamp" | "y" | `field:${string}`;
export type ProjectChartRanges = Partial<Record<ChartRangeKey, AxisRange>>;
export type ChartDefaults = ChartSettings & { projectRanges?: ProjectChartRanges };

export function validAxisRange({ min, max }: AxisRange) {
  return (min === undefined || Number.isFinite(min)) && (max === undefined || Number.isFinite(max)) &&
    (min === undefined || max === undefined || min < max);
}

export type PanelOptions = Partial<ChartSettings> & {
  title?: string;
  xRangeAxis?: ChartRangeKey;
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

export function chartSources(panel: VisualPanel, settings: ChartSettings) {
  const sources = panelSources(panel);
  return settings.axis === "field" && settings.axisField ? [...new Set([...sources, settings.axisField])] : sources;
}

export function isChartRangeKey(key: string): key is ChartRangeKey {
  return key === "globalStep" || key === "timestamp" || key === "y" || (key.startsWith("field:") && key.length > 6);
}

export function chartRangeKey(axis: ChartSettings["axis"], field?: string): ChartRangeKey | undefined {
  return axis === "field" ? (field ? `field:${field}` : undefined) : axis;
}

export function panelXRangeKey(options: PanelOptions, key: ChartRangeKey | undefined) {
  return options.xRangeAxis ?? (options.axis === undefined && key?.startsWith("field:") ? "globalStep" : key);
}

export function panelTitle(panel: VisualPanel) {
  return panel.options.title?.trim() || panel.metric;
}

export const defaultSettings: ChartSettings = {
  axis: "globalStep", smoothing: 0, raw: true, logarithmic: false, legend: "top",
};

function resolveRange(inherited: AxisRange | undefined, min: number | undefined, max: number | undefined, positive = false): AxisRange {
  const inheritedMin = inherited?.min;
  const inheritedMax = inherited?.max;
  return {
    min: min ?? (inheritedMin !== undefined && (!positive || inheritedMin > 0) &&
      (max === undefined || inheritedMin < max) ? inheritedMin : undefined),
    max: max ?? (inheritedMax !== undefined && (!positive || inheritedMax > 0) &&
      (min === undefined || inheritedMax > min) ? inheritedMax : undefined),
  };
}

export function resolveChartSettings(defaults: ChartDefaults, options: PanelOptions): ChartSettings {
  const { projectRanges, ...base } = defaults;
  const requested = options.axis ?? base.axis;
  const axisField = requested === "field" ? (options.axis === undefined ? base.axisField : options.axisField) : undefined;
  const axis = requested === "field" && !axisField ? "globalStep" : requested;
  const logarithmic = options.logarithmic ?? base.logarithmic;
  const key = chartRangeKey(axis, axisField);
  const inheritedX = key === undefined ? undefined : projectRanges?.[key];
  const ownX = panelXRangeKey(options, key) === key ? options : {};
  const x = resolveRange(inheritedX ?? (axis === base.axis && axisField === base.axisField ? { min: base.xMin, max: base.xMax } : undefined),
    ownX.xMin, ownX.xMax);
  const y = resolveRange(projectRanges?.y ?? { min: base.yMin, max: base.yMax },
    options.yMin, options.yMax, logarithmic);
  const smoothing = options.smoothing === undefined
    ? smoothingSettings(defaults.smoothing, defaults.smoothingMethod)
    : smoothingSettings(options.smoothing, options.smoothingMethod);
  return { ...base, ...options, ...smoothing, axis, axisField, logarithmic, xMin: x.min, xMax: x.max, yMin: y.min, yMax: y.max };
}
