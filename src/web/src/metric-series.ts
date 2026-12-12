import { smoothSegment, smoothingSettings, type Smoothing } from "./charts/smoothing";

export type MetricEvent = {
  sequence?: number;
  stage?: string;
  event?: string;
  epoch?: number | null;
  global_step?: number | null;
  optimizer_steps?: number | null;
  timestamp?: string | null;
  learning_rates?: (number | null)[];
  batch?: { dataloader_index?: number | null; completed?: number | null };
  metrics?: Record<string, unknown>;
};

export type MetricPoint = {
  globalStep: number | null;
  optimizerStep: number | null;
  epoch: number | null;
  value: number | null;
  timestamp?: number | null;
};

export type MetricSeries = {
  id: string;
  name: string;
  label: string;
  points: MetricPoint[];
  stage?: string;
  timeOrigin?: number | null;
};

export type MetricAxis =
  | "auto"
  | "globalStep"
  | "optimizerStep"
  | "epoch"
  | "timestamp"
  | "relativeTime";
const trainName = (name: string) => /^(train[_/]|batch_loss$)/.test(name);
const validationName = (name: string) => /^(val[_/]|validation\/)/.test(name);

function metricPoint(event: MetricEvent, value: number | null): MetricPoint {
  const stamp =
    typeof event.timestamp === "string" &&
    /(?:Z|[+-]\d{2}:\d{2})$/.test(event.timestamp)
      ? Date.parse(event.timestamp)
      : NaN;
  return {
    globalStep: count(event.global_step),
    optimizerStep: count(event.optimizer_steps),
    epoch: count(event.epoch),
    timestamp: Number.isFinite(stamp) ? stamp : null,
    value: value !== null && Number.isFinite(value) ? value : null,
  };
}

const count = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;

function isSample(event: MetricEvent, name: string) {
  // callback_metrics is a snapshot: another phase may carry an old value.
  if (event.stage === "sanity_validation") return false;
  if (validationName(name))
    return (
      event.stage === "validation" &&
      event.event === "phase_completed" &&
      event.batch?.completed !== 0
    );
  if (trainName(name))
    return (
      event.stage === "train" &&
      ["progress", "epoch_completed"].includes(event.event || "")
    );
  return (
    (event.stage === "train" &&
      ["progress", "epoch_completed"].includes(event.event || "")) ||
    (event.event === "phase_completed" && event.batch?.completed !== 0)
  );
}

export function metricSeries(events: MetricEvent[]): MetricSeries[] {
  const series = new Map<string, MetricSeries>();
  const positions = new Map<string, Map<string, number>>();
  for (const [eventIndex, event] of events.entries()) {
    for (const [name, value] of Object.entries(event.metrics || {})) {
      if (!isSample(event, name)) continue;
      if (value !== null && typeof value !== "number") continue;
      const loader =
        event.stage === "validation"
          ? count(event.batch?.dataloader_index)
          : null;
      const stage =
        trainName(name) || validationName(name) ? undefined : event.stage;
      const id = JSON.stringify(stage ? [name, loader, stage] : [name, loader]);
      if (!series.has(id)) {
        series.set(id, { id, name, label: name, stage, points: [] });
        positions.set(id, new Map());
      }
      const item = series.get(id)!;
      const point = metricPoint(event, value as number | null);
      // Keep distinct samples with no coordinate; never invent their Step.
      const key = JSON.stringify([
        point.epoch,
        point.globalStep ?? point.optimizerStep ?? `event-${eventIndex}`,
      ]);
      const previous = positions.get(id)!.get(key);
      if (previous === undefined) {
        positions.get(id)!.set(key, item.points.length);
        item.points.push(point);
      } else item.points[previous] = point;
    }
  }
  for (const item of series.values()) {
    const sameName = [...series.values()].filter(
      (other) => other.name === item.name,
    );
    if (sameName.length > 1) {
      const loader = JSON.parse(item.id)[1];
      const distinctLoaders = sameName.some(
        (other) => JSON.parse(other.id)[1] !== loader,
      );
      item.label = `${item.name}${item.stage ? ` · ${item.stage}` : ""}${distinctLoaders ? ` · loader ${loader ?? "未知"}` : ""}`;
    }
  }
  return [...series.values()];
}

export function learningRateSeries(events: MetricEvent[]): MetricSeries[] {
  const groups = new Map<number, MetricSeries>();
  for (const event of events) {
    if (
      event.stage !== "train" ||
      !["progress", "epoch_completed"].includes(event.event || "")
    )
      continue;
    (event.learning_rates || []).forEach((value, index) => {
      const name = `lr/group_${index}`;
      if (!groups.has(index))
        groups.set(index, {
          id: JSON.stringify(["learning_rates", index]),
          name,
          label: name,
          stage: "train",
          points: [],
        });
      const item = groups.get(index)!;
      const point = metricPoint(event, value);
      const previous = item.points.at(-1);
      if (
        previous &&
        point.globalStep !== null &&
        previous.globalStep === point.globalStep &&
        previous.epoch === point.epoch
      )
        item.points[item.points.length - 1] = point;
      else item.points.push(point);
    });
  }
  return [...groups.values()];
}

export function metricChart(
  series: MetricSeries[],
  options: Partial<Smoothing> & { axis?: MetricAxis } = {},
) {
  const automatic = series.some((item) =>
    item.points.some((point) => point.globalStep !== null),
  )
    ? "globalStep"
    : "optimizerStep";
  const axis =
    !options.axis || options.axis === "auto" ? automatic : options.axis;
  const smoothing = smoothingSettings(options.smoothing, options.smoothingMethod);
  const rows = new Map<number, Record<string, number>>();
  const lines: { key: string; series: MetricSeries; count: number }[] = [];
  let missingCoordinates = 0;
  for (const [index, item] of series.entries()) {
    let segment = 0;
    let steps: number[] = [];
    let values: number[] = [];
    let epochs: (number | null)[] = [];
    function flush() {
      if (!steps.length) return;
      const key = `series_${index}_${segment++}`;
      const smoothed = smoothSegment(values, steps, smoothing);
      let count = 0;
      steps.forEach((step, i) => {
        const row = rows.get(step) ?? { step };
        if (row[key] === undefined) count++;
        row[key] = smoothed[i];
        if (smoothing.smoothing) row[`${key}_raw`] = values[i];
        const epoch = epochs[i];
        if (epoch !== null) row[`${key}_epoch`] = epoch + 1;
        rows.set(step, row);
      });
      lines.push({ key, series: item, count });
      steps = [];
      values = [];
      epochs = [];
    }
    for (const point of item.points) {
      const step =
        axis === "relativeTime"
          ? point.timestamp != null &&
            item.timeOrigin != null &&
            point.timestamp >= item.timeOrigin
            ? (point.timestamp - item.timeOrigin) / 1000
            : null
          : axis === "epoch"
            ? point.epoch === null
              ? null
              : point.epoch + 1
            : point[axis];
      if (step == null || !Number.isFinite(step)) {
        missingCoordinates++;
        flush();
        continue;
      }
      if (point.value === null || !Number.isFinite(point.value)) {
        // Explicit unknown/non-finite values break a line. Unsampled Steps do not.
        flush();
        continue;
      }
      steps.push(step);
      values.push(point.value);
      epochs.push(point.epoch);
    }
    flush();
  }
  return {
    axisLabel: {
      globalStep: "Step",
      optimizerStep: "Optimizer Step",
      epoch: "Epoch",
      timestamp: "时间",
      relativeTime: "运行后（秒）",
    }[axis],
    rows: [...rows.values()].sort((a, b) => a.step - b.step),
    lines,
    missingCoordinates,
  };
}

export function metricMinimum(series: MetricSeries) {
  return series.points.reduce<MetricPoint | null>(
    (best, point) =>
      point.value !== null && (best === null || point.value < best.value!)
        ? point
        : best,
    null,
  );
}
