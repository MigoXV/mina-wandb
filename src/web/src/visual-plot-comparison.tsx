import { useContext, useEffect, useMemo } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis } from "recharts";
import { runColor } from "./charts/colors";
import { barHoverCursor, lineStrokeWidth } from "./charts/appearance";
import { sameBinEdges, VisualPlotRegistry, type ComparisonPlot } from "./visual-plot-data";

export type PlottedRun = { id: string; name: string; plot: ComparisonPlot; step: number };

export function VisualPlotContribution({ run, plot, step, download }: { run: string; plot?: ComparisonPlot; step: number; download?: string }) {
  const register = useContext(VisualPlotRegistry);
  useEffect(() => register?.(run, { plot, step, download }), [run, plot, step, download, register]);
  return null;
}

const axisTick = { fill: "var(--text-secondary)", fontSize: 11 };
const compactNumber = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 4 });

function comparisonBars(runs: PlottedRun[]) {
  const first = runs[0].plot;
  const rows = new Map<string | number, Record<string, string | number>>();
  const put = (x: string | number, run: number, y: number, label?: string) => {
    const row = rows.get(x) ?? (label === undefined ? { x } : { x, label });
    row[`run${run}`] = y;
    rows.set(x, row);
  };
  if (first.kind === "bar") {
    runs.forEach(({ plot }, run) => {
      if (plot.kind === "bar") plot.points.forEach(point => put(point.x, run, point.y));
    });
  } else if (first.kind === "bins" || first.kind === "histogram") {
    let edges: number[];
    if (first.kind === "bins") edges = first.edges;
    else {
      let min = Infinity;
      let max = -Infinity;
      runs.forEach(({ plot }) => {
        if (plot.kind === "histogram") plot.values.forEach(value => { min = Math.min(min, value); max = Math.max(max, value); });
      });
      const size = max > min ? 12 : 1;
      const width = (max - min) / size || 1;
      edges = Array.from({ length: size + 1 }, (_, index) => min + index * width);
    }
    const labels = edges.slice(0, -1).map((edge, i) => `${compactNumber.format(edge)}–${compactNumber.format(edges[i + 1])}`);
    runs.forEach(({ plot }, run) => {
      if (plot.kind === "bins") plot.counts.forEach((count, i) => put(i, run, count, labels[i]));
      if (plot.kind === "histogram") {
        const counts = Array<number>(labels.length).fill(0);
        const width = edges[1] - edges[0];
        plot.values.forEach(value => counts[Math.min(labels.length - 1, Math.floor((value - edges[0]) / width))]++);
        counts.forEach((count, i) => put(i, run, count, labels[i]));
      }
    });
  }
  return [...rows.values()];
}

type PlotPoint = { x: string | number; y: number; group: string; runLabel: string; interval?: string; middle?: boolean };

function runLabel(run: PlottedRun) {
  return `${run.name} · Step ${run.step}`;
}

export function VisualPlotComparison({ runs }: { runs: PlottedRun[] }) {
  const first = runs[0].plot;
  const stepped = first.kind === "bins" && runs.some(run => run.plot.kind === "bins" && !sameBinEdges(first.edges, run.plot.edges));
  const grouped = first.kind === "bar" || first.kind === "histogram" || (first.kind === "bins" && !stepped);
  const bars = useMemo(() => grouped ? comparisonBars(runs) : [], [runs, grouped]);
  const { groups, series } = useMemo(() => {
    const groups = new Set<string>();
    const series = runs.flatMap(run => {
      const label = runLabel(run);
      if (run.plot.kind === "bins" && stepped) {
        const { edges, counts } = run.plot;
        const points = counts.flatMap((y, i) => {
          const left = edges[i];
          const right = edges[i + 1];
          const base = { y, group: "", runLabel: label, interval: `${compactNumber.format(left)}–${compactNumber.format(right)}` };
          return [{ ...base, x: left }, { ...base, x: left / 2 + right / 2, middle: true }, { ...base, x: right }];
        });
        return [{ run, group: "", points }];
      }
      if (run.plot.kind !== "line" && run.plot.kind !== "scatter") return [];
      const byGroup = new Map<string, PlotPoint[]>();
      for (const point of run.plot.points) {
        groups.add(point.group);
        const points = byGroup.get(point.group) ?? [];
        points.push({ ...point, runLabel: label });
        byGroup.set(point.group, points);
      }
      return [...byGroup].map(([group, points]) => ({ run, group, points }));
    });
    return { groups: [...groups].sort(), series };
  }, [runs, stepped]);
  const title = "title" in first && runs.every(({ plot }) => "title" in plot && plot.title === first.title) ? first.title : undefined;
  const xLabel = "xLabel" in first ? first.xLabel : "区间";
  const yLabel = "yLabel" in first ? first.yLabel : "计数";
  const tickLabel = (value: number | string) => {
    if (grouped && (first.kind === "bins" || first.kind === "histogram")) return String(bars[Number(value)]?.label ?? "");
    return typeof value === "number" ? compactNumber.format(value) : String(value);
  };
  const grid = <CartesianGrid stroke="var(--border)" vertical={false} />;
  const xAxis = <XAxis dataKey="x" name={xLabel} type={grouped ? "category" : "number"} tick={axisTick}
    domain={grouped ? undefined : ["auto", "auto"]} tickFormatter={tickLabel}
    label={{ value: xLabel, position: "insideBottomRight", fontSize: 11, fill: "var(--text-secondary)" }} height={36} />;
  const yAxis = <YAxis type="number" dataKey={grouped ? undefined : "y"} name={yLabel} tick={axisTick} width={46}
    tickFormatter={value => compactNumber.format(value)}
    label={{ value: yLabel, angle: -90, position: "insideLeft", fontSize: 11, fill: "var(--text-secondary)" }} />;
  return <div className="comparison-plot">
    {title && <p className="comparison-plot-title" title={title}>{title}</p>}
    <div className="comparison-plot-drawing" data-plot-kind={first.kind}>
      <ResponsiveContainer width="100%" height="100%" minWidth={0} minHeight={0}>
        {grouped ? <BarChart data={bars} margin={{ top: 5, right: 10, bottom: 0, left: 4 }}>
          {grid}{xAxis}{yAxis}<Tooltip cursor={barHoverCursor} content={({ active, label, payload }) => {
            if (!active || !payload?.length) return null;
            const ordered = [...payload].sort((a, b) => Number(String(a.dataKey).slice(3)) - Number(String(b.dataKey).slice(3)));
            return <div className="native-chart-tooltip">
              <strong>{typeof label === "number" || typeof label === "string" ? tickLabel(label) : label}</strong>
              {ordered.map(entry => <div key={String(entry.dataKey)}>
                <span className="tooltip-run-label">
                  <span aria-hidden="true" className="run-dot" style={{ color: entry.color }} />{entry.name}
                </span>
                <b>{entry.value}</b>
              </div>)}
            </div>;
          }} />
          {runs.map((run, index) => <Bar key={run.id} dataKey={`run${index}`} name={runLabel(run)}
            fill={runColor(run.id)} isAnimationActive={false} maxBarSize={28} />)}
        </BarChart> : <ScatterChart margin={{ top: 5, right: 10, bottom: 0, left: 4 }}>
          {grid}{xAxis}{yAxis}<Tooltip content={({ active, payload }) => {
            const point = payload?.[0]?.payload as PlotPoint | undefined;
            if (!active || !point) return null;
            if (first.kind === "line" && runs.length > 1 && groups.length === 1 && !groups[0]) {
              const matched = series.flatMap(({ run, points }) => points.filter(item => item.x === point.x)
                .map((item, index) => ({ run, value: item.y, index })));
              return <div className="native-chart-tooltip">
                <strong>{xLabel} {point.x}</strong>
                {matched.map(({ run, value, index }) => <div key={`${run.id}:${index}`}>
                  <span className="tooltip-run-label">
                    <span aria-hidden="true" className="run-dot" style={{ color: runColor(run.id) }} />{runLabel(run)}
                  </span>
                  <b>{value}</b>
                </div>)}
              </div>;
            }
            return <div className="native-chart-tooltip">
              <strong>{point.runLabel}</strong>{point.group && <p>{point.group}</p>}
              <div><span>{xLabel}</span><span>{point.interval ?? point.x}</span></div>
              <div><span>{yLabel}</span><span>{point.y}</span></div>
            </div>;
          }} />
          {series.map(({ run, group, points }) => {
            const color = runColor(run.id);
            const connected = first.kind === "line" || stepped;
            return <Scatter key={`${run.id}:${group}`} data={points}
              name={group ? `${runLabel(run)} · ${group}` : runLabel(run)} fill={color}
              line={connected ? { stroke: color, strokeWidth: stepped ? 2 : lineStrokeWidth } : false}
              lineJointType="linear"
              shape={connected ? ({ cx, cy, payload }) => {
                if (stepped && !payload?.middle) return <g />;
                // Keep the hover hit area for samples on the line.
                const fill = stepped || points.length === 1 ? color : "transparent";
                return <circle cx={cx} cy={cy} r={2} fill={fill} />;
              } : "circle"} isAnimationActive={false} />;
          })}
        </ScatterChart>}
      </ResponsiveContainer>
    </div>
    {first.kind === "line" && groups.some(Boolean) && <ul className="comparison-line-legend" aria-label="曲线序列">
      {groups.filter(Boolean).map(group => <li key={group}>{group}</li>)}
    </ul>}
  </div>;
}
