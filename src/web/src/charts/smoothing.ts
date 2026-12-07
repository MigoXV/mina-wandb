export type SmoothingMethod = "ema" | "time" | "average" | "gaussian";
export type Smoothing = { smoothing: number; smoothingMethod?: SmoothingMethod };

export function isSmoothingMethod(value: unknown): value is SmoothingMethod {
  return value === "ema" || value === "time" || value === "average" || value === "gaussian";
}

export function smoothingSettings(weight: unknown, method: unknown): Smoothing {
  const smoothing = typeof weight === "number" && Number.isFinite(weight) && weight >= 0 && weight <= 1 ? weight : 0;
  return { smoothing, smoothingMethod: isSmoothingMethod(method) ? method : "ema" };
}

export function smoothingSize(method: SmoothingMethod) {
  return method === "average" ? 25 : method === "gaussian" ? 12 : 100;
}

export function smoothSegment(values: number[], steps: number[], options: Smoothing) {
  if (!options.smoothing || values.length < 2) return values;
  const method = options.smoothingMethod ?? "ema";
  if (method === "average" || method === "gaussian") {
    const size = Math.max(1, Math.round(options.smoothing * smoothingSize(method)));
    const radius = method === "gaussian" ? size * 3 : size;
    const weights = Array.from({ length: radius + 1 }, (_, i) =>
      method === "gaussian" ? Math.exp(-0.5 * (i / size) ** 2) : 1);
    return values.map((_, index) => {
      const start = Math.max(0, index - radius);
      const end = Math.min(values.length - 1, index + radius);
      let weightTotal = 0;
      for (let i = start; i <= end; i++) weightTotal += weights[Math.abs(i - index)];
      let sum = 0;
      for (let i = start; i <= end; i++) sum += (weights[Math.abs(i - index)] / weightTotal) * values[i];
      return sum;
    });
  }
  const gaps = method === "time" ? steps.slice(1).map((step, index) => Math.abs(step - steps[index])) : [];
  const positiveGaps = gaps.filter(gap => gap > 0 && Number.isFinite(gap)).sort((a, b) => a - b);
  const typicalGap = positiveGaps[Math.floor(positiveGaps.length / 2)] ?? 1;
  let previous = values[0];
  return values.map((value, index) => {
    if (index === 0) return value;
    const gap = gaps[index - 1];
    const weight = method === "time" && gap > 0 && Number.isFinite(gap)
      ? options.smoothing ** (gap / typicalGap) : options.smoothing;
    previous = weight * previous + (1 - weight) * value;
    return previous;
  });
}
