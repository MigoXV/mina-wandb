import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { Run } from "../api";
import { makeMetric, panelRuns, usePanelData, type RawSeries } from "./data";
import { exportChart } from "./export";
import type { PanelGrip } from "./heading";
import { VisualIcon, type VisualIconName } from "./icon";
import { chartRangeKey, panelSources, panelTitle, resolveChartSettings, type ChartDefaults, type VisualPanel } from "./model";
import { MetricPanel } from "./panel";

export type PanelAction = "alert" | "fullscreen" | "settings" | "analysis" | "report" | "panel-link" | "report-link" | "copy" | "move" | "remove";

const menuItems: readonly [PanelAction, string, VisualIconName][] = [
  ["analysis", "分析曲线", "analysis"], ["report", "添加到报告", "report"], ["panel-link", "复制面板链接", "link"],
  ["report-link", "在报告中分享", "share"], ["copy", "复制面板", "copy"], ["move", "移至分组", "move"], ["remove", "删除面板", "remove"],
];

export function ChartCard({ panel, runs, defaults, fixed, fullscreen, onAction, onError, grip, dropEdge }: {
  panel: VisualPanel; runs: Run[]; defaults: ChartDefaults; fixed?: RawSeries[]; fullscreen?: boolean;
  onAction?: (action: PanelAction, panel: VisualPanel, raw: RawSeries[]) => void;
  onError: (error: string) => void;
  grip?: PanelGrip; dropEdge?: "before" | "after";
}) {
  const settings = useMemo(() => resolveChartSettings(defaults, panel.options), [defaults, panel.options]);
  const chosenRuns = useMemo(() => panelRuns(runs, settings.maxRuns), [runs, settings.maxRuns]);
  const host = useRef<HTMLDivElement>(null);
  const nearViewport = useRef(true);
  const [activated, setActivated] = useState(false);
  const priority = useCallback(() => nearViewport.current, []);
  useEffect(() => {
    const card = host.current;
    if (!card || fullscreen || fixed) return;
    const root = card.closest(".metric-scroll, .run-detail-content");
    const observer = new IntersectionObserver(([entry]) => {
      nearViewport.current = entry.isIntersecting;
      if (entry.isIntersecting) setActivated(true);
    }, { root, rootMargin: "160px 0px" });
    observer.observe(card);
    return () => observer.disconnect();
  }, [fixed, fullscreen]);
  const { raw, error, loading } = usePanelData(panel, chosenRuns, settings, fixed, !!fullscreen || activated, priority);
  const metric = useMemo(() => makeMetric(panel, chosenRuns, raw, settings), [panel, chosenRuns, raw, settings]);
  const title = panelTitle(panel);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const button = useRef<HTMLButtonElement>(null);
  function select(action: PanelAction) {
    menu.current?.hidePopover();
    const data = action === "analysis" && raw.length ? metricInputs() : raw;
    onAction?.(action, panel, data);
  }
  function metricInputs() {
    if (!settings.axisField || !raw.length) return raw;
    const sources = new Set(panelSources(panel));
    return raw.filter(series => sources.has(series.metric));
  }
  async function download(format: "csv" | "svg" | "png") {
    menu.current?.hidePopover();
    try {
      if (host.current) await exportChart(format, title, host.current, format === "csv" ? metricInputs() : raw, chosenRuns);
    } catch (cause) {
      onError((cause as Error).message);
    }
  }

  const actions = onAction && (
    <div className="panel-actions">
      <button type="button" title="指标告警" aria-label={"指标告警 " + title} onClick={() => select("alert")}><VisualIcon name="bell" /></button>
      {!fullscreen && <button type="button" title="全屏查看" aria-label={"全屏查看 " + title} onClick={() => select("fullscreen")}><VisualIcon name="full" /></button>}
      <button type="button" title="面板设置" aria-label={"面板设置 " + title} onClick={() => select("settings")}><VisualIcon name="settings" /></button>
      <button type="button" ref={button} popoverTarget={menuId} title="更多操作" aria-label={"更多操作 " + title}
        onClick={event => {
          const anchor = event.currentTarget.getBoundingClientRect();
          const popup = menu.current;
          if (!popup) return;
          popup.style.top = Math.min(anchor.bottom + 4, window.innerHeight - Math.min(428, window.innerHeight - 12)) + "px";
          popup.style.right = Math.max(8, window.innerWidth - anchor.right) + "px";
        }}><VisualIcon name="more" /></button>
      <div popover="auto" ref={menu} id={menuId} className="panel-menu" aria-label={"面板操作 " + title}
        onToggle={event => { if (event.newState === "open") menu.current?.querySelector("button")?.focus(); }}
        onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button, summary")].filter(node => node.getClientRects().length);
          if (!items.length) return;
          const position = items.indexOf(document.activeElement as HTMLElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
            : (position + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
          event.preventDefault();
          items[next]?.focus();
        }}>
        {menuItems.slice(0, 3).map(([action, label, icon]) => <button type="button" key={action} onClick={() => select(action)}><VisualIcon name={icon} />{label}</button>)}
        <details className="panel-download">
          <summary><VisualIcon name="download" />下载<VisualIcon name="chevron" size={14} /></summary>
          {(["csv", "svg", "png"] as const).map(format => (
            <button type="button" key={format} disabled={loading} onClick={() => void download(format)}>{format.toUpperCase()}</button>
          ))}
        </details>
        {menuItems.slice(3).map(([action, label, icon]) => (
          <button type="button" key={action} data-action={action} onClick={() => select(action)}><VisualIcon name={icon} />{label}</button>
        ))}
      </div>
    </div>
  );
  return (
    <div ref={host} className={`chart-shell${fullscreen ? " chart-shell-full" : ""}`}
      data-panel-card={grip ? panel.id : undefined} data-panel-drop={dropEdge}>
      <MetricPanel panel={panel} metric={metric} settings={settings} loading={loading}
        actions={actions} grip={grip} syncId={fullscreen ? undefined : "metric-" + chartRangeKey(settings.axis, settings.axisField)} fullscreen={fullscreen} />
      {error && <p className="chart-error" role="status">{error}</p>}
    </div>
  );
}
