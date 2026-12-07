import type { Run } from "./api";
import { visualSourceId, type VisualSource } from "./chart-catalog";
import { ChartCard, type PanelAction } from "./charts/card";
import type { RawSeries } from "./charts/data";
import type { PanelGrip } from "./charts/heading";
import { VisualIcon } from "./charts/icon";
import { panelTitle, type ChartSettings, type VisualPanel } from "./charts/model";
import { runHref } from "./navigation";
import { RunMenu } from "./run-menu";
import { RunVisualSample, VisualSourceAction, type VisualBrowse } from "./run-visual-card";
import { VisualComparison } from "./visual-comparison";

export function ProjectPanel({ panel, runs, sources, defaults, fullscreen, workspaceHref, origin, browsing,
  onBrowse, onSample, onAction, onError, focusedRuns, onFocusRun, grip, dropEdge }: {
  panel: VisualPanel; runs: Run[]; sources: VisualSource[]; defaults: ChartSettings; fullscreen?: boolean;
  workspaceHref: string; origin: string; browsing: Map<string, VisualBrowse>;
  onBrowse: (source: string, browse: VisualBrowse) => void;
  onSample: (source: string, offset?: number) => void;
  onAction: (kind: PanelAction, panel: VisualPanel, raw: RawSeries[]) => void; onError: (error: string) => void;
  focusedRuns: Map<string, string>; onFocusRun: (panel: string, run: string) => void;
  grip?: PanelGrip; dropEdge?: "before" | "after";
}) {
  if (!panel.visual) return <ChartCard panel={panel} runs={runs} defaults={defaults}
    onAction={onAction} onError={onError} fullscreen={fullscreen} grip={grip} dropEdge={dropEdge} />;
  const kind = panel.visual;
  const title = panelTitle(panel);
  const act = (action: PanelAction) => onAction(action, panel, []);
  return <VisualComparison panelId={panel.id} title={title} fullscreen={fullscreen} kind={kind} grip={grip} dropEdge={dropEdge}
    selectedRun={focusedRuns.get(panel.id)} onSelectRun={run => onFocusRun(panel.id, run)}
    items={sources.map(source => {
      const sourceId = visualSourceId(panel.id, source);
      return {
        id: source.run.id, name: source.run.name, href: runHref(source.run.id, workspaceHref), origin, definition: source.definition,
        content: <RunVisualSample key={sourceId} run={source.run.id} runLabel={source.run.name} name={source.key} title={source.title}
          kind={kind} definition={source.definition} browsing={browsing.get(sourceId)} runControls fullscreen={fullscreen}
          onBrowse={browse => onBrowse(sourceId, browse)} onSample={offset => onSample(sourceId, offset)} />,
      };
    })} actions={<div className="panel-actions">
      {!fullscreen && <button type="button" title="全屏查看" aria-label={`全屏查看 ${title}`}
        onClick={() => act("fullscreen")}><VisualIcon name="full" /></button>}
      <button type="button" title="面板设置" aria-label={`面板设置 ${title}`}
        onClick={() => act("settings")}><VisualIcon name="settings" /></button>
      <RunMenu label={`更多操作 ${title}`}>
        <VisualSourceAction />
        <button type="button" onClick={() => act("report")}>添加到报告</button>
        <button type="button" onClick={() => act("panel-link")}>复制面板链接</button>
        <button type="button" onClick={() => act("report-link")}>在报告中分享</button>
        <button type="button" onClick={() => act("copy")}>复制面板</button>
        <button type="button" onClick={() => act("move")}>移至分组</button>
        <button type="button" onClick={() => act("remove")}>隐藏面板</button>
      </RunMenu>
    </div>} />;
}
