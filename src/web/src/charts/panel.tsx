import { Fragment, useMemo, useState, type ReactNode } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
  ZIndexLayer,
} from "recharts";
import { metricChart } from "../metric-series";
import { embedded } from "../mount";
import { PanelLoading } from "../panel-loading";
import { runColor } from "./colors";
import { PanelHeading, type PanelGrip } from "./heading";
import { panelTitle, type ChartSettings, type Metric, type VisualPanel } from "./model";
import { NearestCurveMarker } from "./nearest-curve-marker";

function tooltipCoordinate(value: number) {
  const magnitude = Math.abs(value);
  if (magnitude > 0 && magnitude < 0.0001) {
    const [mantissa, exponent] = value.toExponential(2).split("e");
    return `${Number(mantissa)}e${exponent}`;
  }
  return String(Number(value.toFixed(5)));
}

function tooltipParts(value: number, scientific: boolean) {
  const formatted = scientific ? value.toExponential(4) : value.toPrecision(5);
  const decimal = formatted.indexOf(".");
  return decimal === -1 ? [formatted, ""] : [formatted.slice(0, decimal), formatted.slice(decimal)];
}

function tickValue(value: number) {
  const magnitude = Math.abs(value);
  return magnitude > 0 && (magnitude < 0.01 || magnitude >= 100000)
    ? value.toExponential(3).replace(/\.?0+e/, "e")
    : Number(value.toPrecision(6)).toString();
}

export function MetricPanel({
  panel,
  metric,
  settings,
  syncId,
  actions,
  grip,
  fullscreen = false,
  loading = false,
}: {
  panel: VisualPanel;
  metric?: Metric;
  settings: ChartSettings;
  syncId?: string;
  actions?: ReactNode;
  grip?: PanelGrip;
  fullscreen?: boolean;
  loading?: boolean;
}) {
  const title = panelTitle(panel);
  const [hoveredSeries, setHoveredSeries] = useState<string>();
  const [focusedSeries, setFocusedSeries] = useState<string>();
  const projected = useMemo(() => {
    const series = metric?.series || [];
    const nonPositive = settings.logarithmic
      ? series.reduce(
          (total, item) =>
            total +
            item.points.filter(
              (point) => point.value !== null && point.value <= 0,
            ).length,
          0,
        )
      : 0;
    const chart = metricChart(
      settings.logarithmic
        ? series.map((item) => ({
            ...item,
            points: item.points.map((point) => ({
              ...point,
              value:
                point.value !== null && point.value <= 0 ? null : point.value,
            })),
          }))
        : series,
      { axis: settings.axis === "field" ? "globalStep" : settings.axis, smoothing: settings.smoothing, smoothingMethod: settings.smoothingMethod },
    );
    return { ...chart, nonPositive };
  }, [metric, settings.axis, settings.smoothing, settings.smoothingMethod, settings.logarithmic]);
  const seriesOwners = new Map(metric?.series.map(series => [series.id, series.runId]));
  const availableSeries = new Set(projected.lines.map(line => line.series.id));
  // Recharts orders integer SVG layers. A stable layer per series restores the original overlap on leave.
  const seriesLayers = new Map([...availableSeries].map((id, index) => [id, index + 2]));
  const highlightLayer = seriesLayers.size + 2;
  const highlighted = settings.legend && settings.legend !== "none"
    ? [hoveredSeries, focusedSeries].find(id => id !== undefined && availableSeries.has(id)) : undefined;
  const tooltipLines = highlighted === undefined ? projected.lines : [
    ...projected.lines.filter(line => line.series.id === highlighted),
    ...projected.lines.filter(line => line.series.id !== highlighted),
  ];
  const axisLabel = settings.axisField ?? projected.axisLabel;
  const axisTitle = settings.xLabel ?? (embedded ? "" : axisLabel);
  const xLabel = (value: number) =>
    settings.axis === "timestamp"
      ? new Date(value).toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        })
      : Number(value.toPrecision(5)).toString();
  return (
    <article
      className={`native-metric-panel${fullscreen ? " is-fullscreen" : ""}`}
      data-panel-id={panel.id}
    >
      <PanelHeading title={title} grip={grip} actions={actions} />
      {projected.rows.length ? (
        <div className={`chart-content legend-${settings.legend ?? "none"}`}>
        {settings.legend && settings.legend !== "none" && (
          <ul className="chart-legend" aria-label="图例" onPointerLeave={() => setHoveredSeries(undefined)}>
            {metric?.series.filter(series => availableSeries.has(series.id)).map(series => (
              <li key={series.id} tabIndex={0} data-series-highlighted={highlighted === series.id || undefined}
                onPointerEnter={event => { if (event.pointerType !== "touch") setHoveredSeries(series.id); }}
                onPointerLeave={() => setHoveredSeries(undefined)}
                onFocus={() => setFocusedSeries(series.id)} onBlur={() => setFocusedSeries(undefined)}>
                <svg viewBox="0 0 18 8" width="18" height="8" aria-hidden="true"><path d="M0 4h18" stroke={runColor(series.runId)} strokeWidth="2" /></svg>
                <span title={series.label}>{series.label}</span>
              </li>
            ))}
          </ul>
        )}
        <div
          className="native-metric-plot"
          role="img"
          aria-label={`${title}，${axisLabel}，${metric?.series.map((s) => s.runName).join("、") || "无运行"}`}
        >
          <ResponsiveContainer width="100%" height="100%">
            <LineChart
              data={projected.rows}
              margin={{ top: 8, right: 8, bottom: embedded ? 4 : 12, left: 0 }}
              syncId={syncId}
              syncMethod="value"
            >
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="step"
                type="number"
                domain={[settings.xMin ?? "dataMin", settings.xMax ?? "dataMax"]}
                allowDataOverflow
                label={axisTitle ? { value: axisTitle, position: embedded ? "insideBottom" : "insideBottomRight",
                  fontSize: settings.fontSize ?? 11, fill: "var(--text-secondary)", ...(embedded ? {} : { offset: -8 }) } : undefined}
                allowDecimals={settings.axis !== "globalStep"}
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: settings.fontSize ?? 10, fill: "var(--text-secondary)" }}
                tickFormatter={xLabel}
                minTickGap={14}
              />
              <YAxis
                type="number"
                domain={[settings.yMin ?? "auto", settings.yMax ?? "auto"]}
                allowDataOverflow
                label={settings.yLabel ? { value: settings.yLabel, angle: -90, position: "insideLeft", fill: "var(--text-secondary)" } : undefined}
                scale={settings.logarithmic ? "log" : "auto"}
                width="auto"
                axisLine={false}
                tickLine={false}
                tick={{ fontSize: settings.fontSize ?? 10, fill: "var(--text-secondary)" }}
                tickFormatter={tickValue}
                tickCount={4}
              />
              <Tooltip
                filterNull
                content={({ active, label, payload }) => {
                  if (!active || !payload?.length) return null;
                  const values = new Map(payload.map(entry => [entry.dataKey, entry.value]));
                  const seen = new Set<string>();
                  const rows = [];
                  for (const { key, series } of tooltipLines) {
                    const value = values.get(key);
                    const runId = seriesOwners.get(series.id) ?? series.id;
                    if (typeof value !== "number" || !Number.isFinite(value) || seen.has(runId)) continue;
                    seen.add(runId);
                    const raw = values.get(`${key}_raw`);
                    rows.push({ runId, label: series.label, value,
                      raw: typeof raw === "number" && Number.isFinite(raw) ? raw : undefined });
                    if (rows.length === 3) break;
                  }
                  if (!rows.length) return null;
                  const scientific = rows.some(row => [row.value, row.raw].some(value =>
                    value !== undefined && value !== 0 &&
                    (Math.abs(value) < 0.0001 || value.toPrecision(5).includes("e"))));
                  return (
                    <div className="native-chart-tooltip">
                      <strong>
                        {axisLabel}{" "}
                        {settings.axis === "timestamp"
                          ? new Date(Number(label)).toLocaleString()
                          : typeof label === "number" ? tooltipCoordinate(label) : label}
                      </strong>
                      <div className="tooltip-run-list">
                        {rows.map(row => {
                          const [whole, fraction] = tooltipParts(row.value, scientific);
                          const raw = row.raw === undefined ? undefined : tooltipParts(row.raw, scientific);
                          return <div key={row.runId} className="tooltip-run-row">
                            <b className="tooltip-value">
                              <span className="tooltip-integer">{whole}</span><span>{fraction}</span>
                            </b>
                            <span className="tooltip-raw-value">
                              {raw && <><span>(</span><span className="tooltip-integer">{raw[0]}</span><span>{raw[1]})</span></>}
                            </span>
                            <span className="tooltip-run-name" title={row.label}
                              style={{ color: runColor(row.runId) }}>{row.label}</span>
                          </div>;
                        })}
                      </div>
                    </div>
                  );
                }}
              />
              {projected.lines.map((line) => {
                const stroke = runColor(seriesOwners.get(line.series.id) ?? line.series.id);
                const emphasized = line.series.id === highlighted;
                const opacity = highlighted === undefined || emphasized ? 1 : 0.25;
                return (
                  <Fragment key={line.key}>
                    {!!settings.smoothing && settings.raw && (
                      <Line
                        name={`${line.series.label} · 原始值`}
                        dataKey={`${line.key}_raw`}
                        type="linear"
                        stroke={stroke}
                        strokeOpacity={opacity * 0.25}
                        zIndex={emphasized ? highlightLayer : 1}
                        strokeWidth={1}
                        dot={false}
                        activeDot={false}
                        connectNulls
                        isAnimationActive={false}
                      />
                    )}
                    <Line
                      name={line.series.label}
                      dataKey={line.key}
                      type="linear"
                      stroke={stroke}
                      strokeOpacity={opacity}
                      zIndex={emphasized ? highlightLayer + 1 : seriesLayers.get(line.series.id)}
                      strokeWidth={1.5}
                      dot={line.count === 1 ? { r: 2.5, opacity } : false}
                      activeDot={false}
                      connectNulls
                      isAnimationActive={false}
                    />
                  </Fragment>
                );
              })}
              <ZIndexLayer zIndex={highlightLayer + 2}>
                <NearestCurveMarker rows={projected.rows} xKey="step" curves={projected.lines.flatMap(line => {
                  const color = runColor(seriesOwners.get(line.series.id) ?? line.series.id);
                  const curve = { key: line.key, color };
                  return settings.smoothing && settings.raw ? [curve, { key: line.key + "_raw", color }] : [curve];
                })} />
              </ZIndexLayer>
            </LineChart>
          </ResponsiveContainer>
        </div>
        </div>
      ) : loading ? <PanelLoading label="正在加载曲线" /> : (
        <div className="native-metric-empty">
          {metric
            ? settings.axis === "field" && !projected.nonPositive
              ? "横轴与纵轴指标尚无相同 Step 的有效回报。"
              : "此坐标下尚无可绘制的有效回报。"
            : "当前运行未回报此面板需要的指标。"}
        </div>
      )}
      {(projected.missingCoordinates > 0 || projected.nonPositive > 0) && (
        <p className="native-chart-note">
          {projected.missingCoordinates > 0 &&
            `${projected.missingCoordinates} 个点缺少坐标。`}
          {projected.nonPositive > 0 &&
            `${projected.nonPositive} 个非正值不能显示在对数轴。`}
        </p>
      )}
    </article>
  );
}
