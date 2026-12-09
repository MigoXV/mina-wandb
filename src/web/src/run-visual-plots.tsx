import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Scatter, ScatterChart, Tooltip, XAxis, YAxis, ZIndexLayer } from "recharts";
import { runColor } from "./charts/colors";
import { barHoverCursor, lineStrokeWidth } from "./charts/appearance";
import { NearestCurveMarker } from "./charts/nearest-curve-marker";
import { asObject, number, type TableData, type VisualDefinition } from "./run-visual-data";

export function Histogram({ value }: { value: unknown }) {
  const { bins, values } = asObject(value);
  if (!Array.isArray(bins) || !Array.isArray(values) || bins.length !== values.length + 1) return <p className="notice">直方图数据不完整。</p>;
  const data = values.flatMap((count, i) => number(count) !== undefined && number(bins[i]) !== undefined && number(bins[i + 1]) !== undefined
    ? [{ bin: `${bins[i]} – ${bins[i + 1]}`, count }] : []);
  return <div className="run-visual-plot"><ResponsiveContainer width="100%" height="100%">
    <BarChart data={data}><CartesianGrid stroke="var(--border)" vertical={false} />
      <XAxis dataKey="bin" tick={{ fill: "var(--text-secondary)", fontSize: 10 }} />
      <YAxis tick={{ fill: "var(--text-secondary)", fontSize: 10 }} />
      <Tooltip cursor={barHoverCursor} /><Bar dataKey="count" name="计数" fill="var(--accent-strong)" isAnimationActive={false} />
    </BarChart>
  </ResponsiveContainer></div>;
}

function Matrix({ table, definition }: { table: TableData; definition: VisualDefinition }) {
  const [normalized, setNormalized] = useState(false);
  const { columns, data } = table;
  const fields = definition.fields;
  const actual = columns.indexOf(fields.Actual || fields.actual || "Actual");
  const predicted = columns.indexOf(fields.Predicted || fields.predicted || "Predicted");
  const count = columns.indexOf(fields.nPredictions || fields.count || "nPredictions");
  const labels = [...new Set(data.flatMap(row => [String(row[actual] ?? ""), String(row[predicted] ?? "")]))].filter(Boolean);
  const records = new Map<string, Map<string, number>>();
  for (const row of data) {
    const label = String(row[actual]);
    const match = String(row[predicted]);
    const cells = records.get(label) ?? new Map<string, number>();
    cells.set(match, (cells.get(match) ?? 0) + (number(row[count]) ?? 0));
    records.set(label, cells);
  }
  const max = Math.max(1, ...data.map(row => number(row[count]) ?? 0));
  if (!labels.length || actual < 0 || predicted < 0 || count < 0) return <p className="notice">混淆矩阵需要实际类别、预测类别和计数。</p>;
  return <>
    <div className="run-visual-controls"><label><input type="checkbox" checked={normalized}
      onChange={event => setNormalized(event.target.checked)} />按真实类别归一化</label></div>
    <div className="run-table-scroll" tabIndex={0}>
      <table className="run-value-table run-confusion" aria-label="混淆矩阵">
        <thead><tr><th scope="col">真实 / 预测</th>{labels.map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
        <tbody>{labels.map(actualLabel => {
          const row = records.get(actualLabel);
          const total = [...(row?.values() ?? [])].reduce((sum, value) => sum + value, 0);
          return <tr key={actualLabel}><th scope="row">{actualLabel}</th>{labels.map(predictedLabel => {
            const value = row?.get(predictedLabel) ?? 0;
            const strength = normalized ? (total ? value / total : 0) : value / max;
            return <td key={predictedLabel} title={`真实 ${actualLabel} · 预测 ${predictedLabel} · ${value} 条`}
              style={{ backgroundColor: `color-mix(in srgb, var(--accent) ${Math.round(55 * strength)}%, var(--surface))` }}>
              {normalized ? (100 * strength).toFixed(1) + "%" : value}</td>;
          })}</tr>;
        })}</tbody>
      </table>
    </div>
  </>;
}

function fieldIndex(table: TableData, field: string | undefined, fallback: string[], index = -1) {
  for (const candidate of [field, ...fallback]) {
    if (!candidate) continue;
    const found = table.columns.indexOf(candidate);
    if (found >= 0) return found;
  }
  return index;
}

export function TableChart({ table, definition }: { table: TableData; definition: VisualDefinition }) {
  const spec = definition.spec;
  if (/confusion_matrix/.test(spec)) return <Matrix table={table} definition={definition} />;
  const { fields } = definition;
  const bar = /\/bar\/|feature_importances|class_proportions|\/metrics\//.test(spec);
  const scatter = /\/scatter\/|residuals_plot|outliers/.test(spec);
  const histogram = /\/histogram\//.test(spec);
  const recall = table.columns.findIndex(name => name.toLowerCase() === "recall");
  const precision = table.columns.findIndex(name => name.toLowerCase() === "precision");
  const precisionRecall = spec.includes("/area-under-curve/") && recall >= 0 && precision >= 0;
  const xIndex = precisionRecall ? recall : fieldIndex(table, fields.x || fields.label || fields.value,
    ["step", "x", "label", "class", "Feature", "Metric", "false_positive_rate", "recall"], 0);
  const yIndex = precisionRecall ? precision : fieldIndex(table, fields.y || (bar ? fields.value : fields.lineVal),
    ["value", "lineVal", "height", "y", "true_positive_rate", "precision"], 1);
  const groupIndex = fieldIndex(table, fields.stroke || fields.class || fields.lineKey || fields.color, ["class", "lineKey", "series"]);
  const points = table.data.flatMap(row => {
    const x = bar ? row[xIndex] : number(row[xIndex]);
    const y = number(row[yIndex]);
    if (typeof x !== "string" && typeof x !== "number") return [];
    return [{ x, y, group: groupIndex >= 0 ? String(row[groupIndex]) : "" }];
  });
  if (histogram) {
    const values = table.data.flatMap(row => number(row[xIndex]) ?? []);
    if (!values.length) return <p className="notice">没有可绘制的数值。</p>;
    const min = Math.min(...values);
    const width = (Math.max(...values) - min) / 20 || 1;
    const count = Array<number>(20).fill(0);
    values.forEach(value => count[Math.min(19, Math.floor((value - min) / width))]++);
    return <Histogram value={{ values: count, bins: Array.from({ length: 21 }, (_, i) => Number((min + width * i).toPrecision(6))) }} />;
  }
  if (!points.some(point => point.y !== undefined)) return <p className="notice">没有可绘制的数值。</p>;
  const names = [...new Set(points.map(point => point.group))];
  const category = bar ? "category" : "number";
  const xTitle = precisionRecall ? "Recall" : definition.strings["x-axis-title"];
  const yTitle = precisionRecall ? "Precision" : definition.strings["y-axis-title"];
  const axis = <XAxis type={category} dataKey="x" name={xTitle || table.columns[xIndex]}
    height={xTitle ? 38 : undefined}
    label={xTitle ? { value: xTitle, position: "insideBottomRight", fontSize: 11, fill: "var(--text-secondary)" } : undefined}
    tick={{ fill: "var(--text-secondary)", fontSize: 11 }} />;
  const common = <><CartesianGrid stroke="var(--border)" vertical={false} />{axis}<YAxis type="number"
    width={yTitle ? 48 : undefined}
    label={yTitle ? { value: yTitle, angle: -90, position: "insideLeft", fontSize: 11, fill: "var(--text-secondary)" } : undefined}
    tick={{ fill: "var(--text-secondary)", fontSize: 11 }} /><Tooltip cursor={bar ? barHoverCursor : undefined} /></>;
  const lines = new Map<string | number, Record<string, number | string>>();
  for (const point of points) {
    const row = lines.get(point.x) ?? { x: point.x };
    if (point.y !== undefined) row["line-" + names.indexOf(point.group)] = point.y;
    lines.set(point.x, row);
  }
  const projected = [...lines.values()].sort((a, b) => typeof a.x === "number" && typeof b.x === "number" ? a.x - b.x : 0);
  return <div className="run-visual-plot"><ResponsiveContainer width="100%" height="100%">
    {bar ? <BarChart data={points}>{common}<Bar dataKey="y" name={table.columns[yIndex]} fill="var(--accent-strong)" isAnimationActive={false} /></BarChart>
      : scatter ? <ScatterChart>{common}{names.map(name => <Scatter key={name} name={name || table.columns[yIndex]} data={points.filter(point => point.group === name)}
        fill={runColor(name)} isAnimationActive={false} />)}</ScatterChart>
      : <LineChart data={projected}>{common}{names.some(Boolean) && <Legend />}{names.map((name, index) => {
        const dataKey = "line-" + index;
        const singlePoint = projected.filter(row => typeof row[dataKey] === "number").length === 1;
        return <Line key={name} name={name || table.columns[yIndex]} dataKey={dataKey} dot={singlePoint} activeDot={false} connectNulls
          stroke={runColor(name)} strokeWidth={lineStrokeWidth} isAnimationActive={false} />;
      })}<ZIndexLayer zIndex={100}>
        <NearestCurveMarker rows={projected} xKey="x" curves={names.map((name, index) =>
          ({ key: "line-" + index, color: runColor(name) }))} />
      </ZIndexLayer></LineChart>}
  </ResponsiveContainer></div>;
}
