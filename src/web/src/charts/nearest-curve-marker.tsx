import { useEffect, useMemo, useRef, useState } from "react";
import { usePlotArea, useXAxisScale, useYAxisScale } from "recharts";

type Curve = { key: string; color: string };
type Sample = { x: number; y: number };
type Scale = (value: number) => number | undefined;

function indexCurves(rows: readonly Record<string, number | string>[], xKey: string, curves: readonly Curve[]) {
  const points = new Map(curves.map(curve => [curve.key, [] as Sample[]]));
  for (const row of rows) {
    const x = row[xKey];
    if (typeof x !== "number") continue;
    for (const [key, y] of Object.entries(row)) {
      if (typeof y === "number" && Number.isFinite(y)) points.get(key)?.push({ x, y });
    }
  }
  return curves.map(curve => ({ ...curve, points: points.get(curve.key)! }));
}

function curveY(points: Sample[], target: number, scaleX: Scale, scaleY: Scale) {
  // Binary search the chart's sorted samples, then interpolate in screen coordinates.
  let low = 0;
  let high = points.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const x = scaleX(points[mid].x);
    if (x === undefined) return undefined;
    if (x < target) low = mid + 1;
    else high = mid;
  }
  const right = points[low];
  const left = points[low - 1];
  const rightX = right && scaleX(right.x);
  const leftX = left && scaleX(left.x);
  if (rightX !== undefined && Math.abs(rightX - target) < 0.01) return scaleY(right.y);
  if (leftX !== undefined && Math.abs(leftX - target) < 0.01) return scaleY(left.y);
  if (leftX === undefined || rightX === undefined) return undefined;
  const leftY = scaleY(left.y);
  const rightY = scaleY(right.y);
  if (leftY === undefined || rightY === undefined) return undefined;
  return leftY + (rightY - leftY) * (target - leftX) / (rightX - leftX);
}

export function NearestCurveMarker({ rows, xKey, curves }: {
  rows: readonly Record<string, number | string>[];
  xKey: string;
  curves: readonly Curve[];
}) {
  const layer = useRef<SVGGElement>(null);
  const [pointer, setPointer] = useState<Sample>();
  const plot = usePlotArea();
  const scaleX = useXAxisScale();
  const scaleY = useYAxisScale();

  useEffect(() => {
    const surface = layer.current?.ownerSVGElement;
    if (!surface) return;
    function move(event: PointerEvent) {
      if (!surface || event.pointerType === "touch") return;
      const bounds = surface.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const view = surface.viewBox.baseVal;
      setPointer({
        x: view.x + (event.clientX - bounds.left) * (view.width || bounds.width) / bounds.width,
        y: view.y + (event.clientY - bounds.top) * (view.height || bounds.height) / bounds.height,
      });
    }
    function clear() { setPointer(undefined); }
    surface.addEventListener("pointermove", move);
    surface.addEventListener("pointerleave", clear);
    return () => {
      surface.removeEventListener("pointermove", move);
      surface.removeEventListener("pointerleave", clear);
    };
  }, []);

  const inside = !!(pointer && plot && pointer.x >= plot.x && pointer.x <= plot.x + plot.width &&
    pointer.y >= plot.y && pointer.y <= plot.y + plot.height);
  const indexed = useMemo(() => inside ? indexCurves(rows, xKey, curves) : [], [inside, rows, xKey, curves]);
  let marker: { x: number; y: number; color: string } | undefined;
  if (inside && pointer && plot && scaleX && scaleY) {
    let distance = Infinity;
    for (const curve of indexed) {
      const y = curveY(curve.points, pointer.x, scaleX, scaleY);
      if (y === undefined || y < plot.y || y > plot.y + plot.height) continue;
      const offset = Math.abs(y - pointer.y);
      if (offset >= distance || !Number.isFinite(offset)) continue;
      distance = offset;
      marker = { x: pointer.x, y, color: curve.color };
    }
  }

  return <g ref={layer} pointerEvents="none" aria-hidden="true">
    {marker && <circle data-nearest-curve-marker="" cx={marker.x} cy={marker.y}
      r={4} fill="var(--bg-primary)" stroke={marker.color} strokeWidth={2} />}
  </g>;
}
