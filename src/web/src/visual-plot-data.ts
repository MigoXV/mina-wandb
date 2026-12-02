import { createContext } from "react";
import { asObject, knownTableChart, number, type TableData, type VisualDefinition } from "./run-visual-data";

export type ComparisonPoint = { x: string | number; y: number; group: string };
export type CartesianPlot = {
  kind: "line" | "scatter" | "bar"; xLabel: string; yLabel: string; points: ComparisonPoint[]; signature: string; title?: string;
};

export type ComparisonPlot =
  | CartesianPlot
  | { kind: "histogram"; xLabel: string; values: number[] }
  | { kind: "bins"; edges: number[]; counts: number[] };

export type PlotRegistry = (id: string, entry: { plot?: ComparisonPlot; step: number; download?: string }) => () => void;
export const VisualPlotRegistry = createContext<PlotRegistry | undefined>(undefined);
export const VisualPreviewActive = createContext(true);

export function comparableTable(definition?: VisualDefinition) {
  return !!definition && (definition.spec === "mina/table-line/v1" ||
    (knownTableChart(definition.spec) && !definition.spec.includes("/confusion_matrix/")));
}

export function readHistogram(value: unknown): ComparisonPlot | undefined {
  const { bins, values } = asObject(value);
  if (!Array.isArray(bins) || !Array.isArray(values) || !values.length || bins.length !== values.length + 1 ||
      !bins.every((edge, i) => number(edge) !== undefined && (i === 0 || edge > bins[i - 1])) ||
      !values.every(count => number(count) !== undefined && count >= 0)) return;
  return { kind: "bins", edges: bins, counts: values };
}

export function tableComparisonPlot(table: TableData, definition: VisualDefinition): ComparisonPlot | undefined {
  if (!comparableTable(definition)) return;
  const { columns, data } = table;
  const { spec, fields, strings } = definition;
  const kind = /\/bar\/|feature_importances|class_proportions|\/metrics\//.test(spec) ? "bar" :
    /\/scatter\/|residuals_plot|outliers/.test(spec) ? "scatter" : "line";
  const x = [fields.x, fields.step, fields.label, fields.value, "step", "x", "label", "class", "Feature", "Metric", "fpr", "recall"]
    .map(field => columns.indexOf(field)).find(index => index >= 0) ?? -1;
  const xLabel = strings["x-axis-title"] || strings.xname || columns[x];
  if (x < 0) return;
  if (spec.includes("/histogram/")) {
    const values = data.flatMap(row => number(row[x]) ?? []);
    return values.length ? { kind: "histogram", values, xLabel } : undefined;
  }
  const y = [fields.y, fields.lineVal, fields.value, "value", "lineVal", "height", "y", "tpr", "precision"]
    .map(field => columns.indexOf(field)).find(index => index >= 0) ?? -1;
  const yLabel = strings["y-axis-title"] || columns[y];
  if (y < 0) return;
  const group = [fields.stroke, fields.class, fields.lineKey, fields.color, "class", "lineKey", "series"]
    .map(field => columns.indexOf(field)).find(index => index >= 0) ?? -1;
  const points = data.flatMap(row => {
    const xValue = kind === "bar" && typeof row[x] === "string" ? row[x] : number(row[x]);
    const yValue = number(row[y]);
    return xValue === undefined || yValue === undefined ? [] : [{ x: xValue, y: yValue, group: String(row[group] ?? "") }];
  });
  if (!points.length) return;
  if (kind === "bar" && new Set(points.map(point => point.x)).size !== points.length) return;
  const signature = JSON.stringify([spec, columns[x], columns[y], columns[group]]);
  return { kind, xLabel, yLabel, points, signature };
}

export function plotsShareAxes(left: ComparisonPlot, right: ComparisonPlot) {
  if (left.kind !== right.kind) return false;
  if (left.kind === "bins" && right.kind === "bins") return true;
  if (left.kind === "histogram" && right.kind === "histogram") return left.xLabel === right.xLabel;
  return "signature" in left && "signature" in right && left.signature === right.signature &&
    left.xLabel === right.xLabel && left.yLabel === right.yLabel;
}

export function sameBinEdges(left: number[], right: number[]) {
  return left.length === right.length && left.every((edge, index) => edge === right[index]);
}
