import { Fragment, useMemo, useState, type ReactNode } from "react";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { metricChart } from "../metric-series";
import { embedded } from "../mount";
import { runColor } from "./colors";
import { PanelHeading, type PanelGrip } from "./heading";
import { panelTitle, type ChartSettings, type Metric, type VisualPanel } from "./model";

const metricValue = (value: number) =>
  Number(value.toPrecision(6)).toString();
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
}: {
  panel: VisualPanel;
  metric?: Metric;
  settings: ChartSettings;
  syncId?: string;
  actions?: ReactNode;
  grip?: PanelGrip;
  fullscreen?: boolean;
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
      { axis: settings.axis, smoothing: settings.smoothing, smoothingMethod: settings.smoothingMethod },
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
  const axisTitle = settings.xLabel ?? (embedded ? "" : projected.axisLabel);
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
                {series.label}
              </li>
            ))}
          </ul>
        )}
        <div
          className="native-metric-plot"
          role="img"
          aria-label={`${title}，${projected.axisLabel}，${metric?.series.map((s) => s.runName).join("、") || "无运行"}`}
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
                allowDecimals={
                  settings.axis === "timestamp"
                }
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
                content={({ active, label, payload }) =>
                  active && payload?.length ? (
                    <div className="native-chart-tooltip">
                      <strong>
                        {projected.axisLabel}{" "}
                        {settings.axis === "timestamp"
                          ? new Date(Number(label)).toLocaleString()
                          : label}
                      </strong>
                      {payload.map((entry) => (
                        <div key={String(entry.dataKey)}>
                          <span>{entry.name}</span>
                          <b>
                            {typeof entry.value === "number"
                              ? metricValue(entry.value)
                              : "未回报"}
                          </b>
                        </div>
                      ))}
                    </div>
                  ) : null
                }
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
                      activeDot={{ r: 3, opacity }}
                      connectNulls
                      isAnimationActive={false}
                    />
                  </Fragment>
                );
              })}
            </LineChart>
          </ResponsiveContainer>
        </div>
        </div>
      ) : (
        <div className="native-metric-empty">
          {metric
            ? "此坐标下尚无可绘制的有效回报。"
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
