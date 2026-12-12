import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { isMediaKind } from "./chart-catalog";
import { runColor } from "./charts/colors";
import { PanelHeading, type PanelGrip } from "./charts/heading";
import { VisualIcon } from "./charts/icon";
import { VisualSourceAction, VisualSourceScope } from "./run-visual-card";
import type { VisualDefinition, VisualKind } from "./run-visual-data";
import { VisualPlotComparison, type PlottedRun } from "./visual-plot-comparison";
import { comparableTable, plotsShareAxes, VisualPlotRegistry, VisualPreviewActive, type PlotRegistry } from "./visual-plot-data";
import { WorkspaceLink } from "./workspace-link";

type ComparisonEntry = { id: string; name: string; href?: string; origin?: string; definition?: VisualDefinition; content: ReactNode };

const mediaPreviews = new Set<VisualKind>(["image", "video", "audio", "html", "object3d", "molecule", "bokeh", "plotly"]);

export function VisualComparison({ title, items, panelId, actions, fullscreen, kind, selectedRun, onSelectRun, grip, dropEdge }: {
  title: string; items: ComparisonEntry[]; panelId: string; actions?: ReactNode; fullscreen?: boolean; kind: VisualKind;
  selectedRun?: string; onSelectRun?: (id: string) => void;
  grip?: PanelGrip; dropEdge?: "before" | "after";
}) {
  const [page, setPage] = useState(0);
  const [columns, setColumns] = useState(1);
  const [selected, select] = useState<string>();
  const [entries, setEntries] = useState(new Map<string, Parameters<PlotRegistry>[1]>());
  const host = useRef<HTMLElement>(null);
  const media = isMediaKind(kind);
  const images = kind === "image";
  const canCompare = items.length > 1 && (kind === "histogram" || kind === "bokeh" || kind === "plotly" ||
    (kind === "table" && items.every(item => comparableTable(item.definition))));
  const previews = !canCompare && mediaPreviews.has(kind);
  const oneRun = !canCompare && kind === "table";
  useEffect(() => {
    if (!previews || !host.current) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      setColumns(width >= 960 ? 3 : width >= 640 ? 2 : 1);
    });
    observer.observe(host.current);
    return () => observer.disconnect();
  }, [previews]);
  const register = useCallback<PlotRegistry>((id, entry) => {
    setEntries(current => new Map(current).set(id, entry));
    return () => setEntries(current => {
      if (current.get(id) !== entry) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);

  const active = items.find(item => item.id === (selectedRun ?? selected)) ?? items[0];
  const chooseRun = onSelectRun ?? select;
  const pageSize = previews ? columns : 4;
  const lastPage = Math.max(0, Math.ceil(items.length / pageSize) - 1);
  const current = Math.min(Math.floor(page / pageSize), lastPage);
  const start = current * pageSize;
  const shown = oneRun ? items.filter(item => item.id === active?.id) : items.slice(start, start + pageSize);
  const runLabel = (item: ComparisonEntry) => items.some(other => other.id !== item.id && other.name === item.name)
    ? `${item.name} · ${item.id.slice(-12)}` : item.name;
  const plotted: PlottedRun[] = canCompare ? items.flatMap(item => {
    const entry = entries.get(item.id);
    return entry?.plot ? [{ id: item.id, name: runLabel(item), plot: entry.plot, step: entry.step }] : [];
  }) : [];
  const first = plotted[0]?.plot;
  const compatible = !!first && plotted.every(run => plotsShareAxes(first, run.plot)) &&
    !items.some(item => entries.has(item.id) && !entries.get(item.id)?.plot);
  const currentRuns = compatible ? plotted : plotted.filter(run => run.id === active?.id);
  const download = active && entries.get(active.id)?.download;
  const independent = canCompare && (!compatible && items.some(item => entries.has(item.id)));
  const scrollable = !previews && !canCompare && shown.length > 1;
  const visible = canCompare ? items : shown;
  const nav = lastPage > 0 && !canCompare && !oneRun && <nav className="visual-run-pages" aria-label="比较运行">
    <span role="status" aria-live="polite">{start + 1}–{start + shown.length} / {items.length}</span>
    <button className="icon-button visual-run-prev" type="button" aria-label="上一页运行" title="上一页运行"
      disabled={!current} onClick={() => setPage(start - pageSize)}><VisualIcon name="chevron" size={16} /></button>
    <button className="icon-button" type="button" aria-label="下一页运行" title="下一页运行"
      disabled={current === lastPage} onClick={() => setPage(start + pageSize)}><VisualIcon name="chevron" size={16} /></button>
  </nav>;
  return <VisualSourceScope order={visible.map(item => item.id)} selectedRun={active?.id}>
    <VisualPlotRegistry.Provider value={canCompare ? register : undefined}>
      <article ref={host} className={"run-visual-card project-visual-panel" + (media ? " media-panel" : "") +
        (images ? " image-panel" : "") + (fullscreen ? " project-visual-full" : "") + (canCompare ? " compared-visual" : "")}
      data-panel-id={panelId} data-panel-card={grip ? panelId : undefined} data-panel-drop={dropEdge} data-has-plot={!!currentRuns.length || undefined}>
        <PanelHeading title={title} grip={grip} actions={actions ?? <VisualSourceAction menuLabel={`更多操作 ${title}`} />}>{nav}</PanelHeading>
        {oneRun && items.length > 1 && <div className="visual-run-toolbar">
          <label className="visual-run-select">运行
            <span className="run-dot" aria-hidden="true" style={{ color: runColor(active.id) }} />
            <select value={active.id} onChange={event => chooseRun(event.target.value)}>
              {items.map(item => <option key={item.id} value={item.id}>{runLabel(item)}</option>)}
            </select>
          </label>
          {active.href && <WorkspaceLink className="visual-open-run" href={active.href} origin={active.origin}
            aria-label={`打开运行 ${runLabel(active)}`} title={runLabel(active)}>打开运行</WorkspaceLink>}
        </div>}
        {canCompare && <div className="comparison-run-list" role="group" aria-label="选择要浏览步次的运行">
          {items.map(item => {
            const label = runLabel(item);
            const step = entries.get(item.id)?.step;
            const description = step == null ? label : `${label} · Step ${step}`;
            return <button key={item.id} type="button" className="comparison-run-choice" aria-pressed={active?.id === item.id}
              aria-label={description} title={description} onClick={() => chooseRun(item.id)}>
              <span className="run-dot" aria-hidden="true" style={{ color: runColor(item.id) }} />
              <span>{label.match(/\b([0-9a-f]{6,12})(?:-sdk)?$/i)?.[1] ?? label}</span>
              {!compatible && step != null && <small>Step {step}</small>}
            </button>;
          })}
        </div>}
        {!!currentRuns.length && <VisualPlotComparison runs={currentRuns} />}
        {independent && <p className="comparison-notice">图表结构或坐标不同，按运行查看</p>}
        {!!currentRuns.length && download && <a className="comparison-plot-download" href={download} download>
          下载当前运行原始图表
        </a>}
        <div className={media ? "visual-run-grid visual-media-runs" : "visual-run-grid"}
          data-preview-columns={previews ? columns : undefined} role={scrollable ? "region" : undefined}
          aria-label={scrollable ? `${title} 的运行预览` : undefined} tabIndex={scrollable ? 0 : undefined}>
          {visible.map(item => <section className="visual-run-pane" key={item.id} aria-label={runLabel(item)} data-visual-run={item.id}
            hidden={canCompare && item.id !== active?.id}>
            {(!oneRun || items.length <= 1) && <h4 className="visual-run-name">
              <span className="run-dot" aria-hidden="true" style={{ color: runColor(item.id) }} />
              {item.href ? <WorkspaceLink href={item.href} origin={item.origin}>{runLabel(item)}</WorkspaceLink> : runLabel(item)}
            </h4>}
            <VisualPreviewActive.Provider value={!canCompare || item.id === active?.id}>
              {item.content}
            </VisualPreviewActive.Provider>
          </section>)}
        </div>
      </article>
    </VisualPlotRegistry.Provider>
  </VisualSourceScope>;
}
