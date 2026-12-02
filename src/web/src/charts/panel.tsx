import { Fragment, useMemo, type ReactNode } from "react";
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
  fullscreen = false,
}: {
  panel: VisualPanel;
  metric?: Metric;
  settings: ChartSettings;
  syncId?: string;
  actions?: ReactNode;
  fullscreen?: boolean;
}) {
  const title = panelTitle(panel);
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
      { axis: settings.axis, smoothing: settings.smoothing },
    );
    return { ...chart, nonPositive };
  }, [metric, settings.axis, settings.smoothing, settings.logarithmic]);
  const seriesOwners = new Map(metric?.series.map(series => [series.id, series.runId]));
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
      <header>
        <h3 title={title}>{title}</h3>
        {actions}
      </header>
      {projected.rows.length ? (
        <div className={`chart-content legend-${settings.legend ?? "none"}`}>
        {settings.legend && settings.legend !== "none" && (
          <ul className="chart-legend" aria-label="图例">
            {metric?.series.filter(series => series.points.some(point => point.value !== null)).map(series => {
              return <li key={series.id}><svg viewBox="0 0 18 8" width="18" height="8" aria-hidden="true"><path d="M0 4h18" stroke={runColor(series.runId)} strokeWidth="2" /></svg>{series.label}</li>;
            })}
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
                return (
                  <Fragment key={line.key}>
                    {!!settings.smoothing && settings.raw && (
                      <Line
                        name={`${line.series.label} · 原始值`}
                        dataKey={`${line.key}_raw`}
                        type="linear"
                        stroke={stroke}
                        strokeOpacity={0.25}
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
                      strokeWidth={1.5}
                      dot={line.count === 1 ? { r: 2.5 } : false}
                      activeDot={{ r: 3 }}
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
