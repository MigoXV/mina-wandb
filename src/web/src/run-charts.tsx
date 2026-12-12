import { useRef, useState, type CSSProperties } from "react";
import type { RunDetailRecord } from "./api";
import { AlertDialog } from "./alerts";
import { panelSearch } from "./chart-catalog";
import { useAlerts } from "./alert-state";
import { ChartCard, type PanelAction } from "./charts/card";
import type { PanelGrip } from "./charts/heading";
import type { RawSeries } from "./charts/data";
import { VisualIcon } from "./charts/icon";
import { panelTitle, type VisualPanel } from "./charts/model";
import { ChartDefaultsDialog, CurveAnalysis, Modal, SettingsDialog } from "./dialogs";
import { addToReport, makeShare, tryCopy, type ReportDraft } from "./report-data";
import { ReportDialog, ShareLink } from "./reports";
import { initialRunLayout, runSections, scalarPanel, updateRunLayout, visualPanel, withPanel, withSection, type RunLayout } from "./run-layout";
import { RunMenu } from "./run-menu";
import { RunVisualCard, VisualSourceAction, type VisualBrowse } from "./run-visual-card";
import type { VisualCatalog } from "./run-visual-data";
import { SectionHeading } from "./section-heading";
import { moveSection, useSectionReorder } from "./section-reorder";
import { SectionPage } from "./section-page";
import { movePanel, usePanelReorder } from "./panel-reorder";
import { useProjectChartRanges, useProjectSmoothing } from "./project-smoothing";
import { freezePanel, newPanelId, usePreference } from "./workspace-state";

type Section = ReturnType<typeof runSections>[number];
type Dialog =
  | { kind: "add"; group?: string }
  | { kind: "section"; section?: Section; near?: string; after?: boolean }
  | { kind: "delete"; section: Section }
  | { kind: "settings" | "analysis" | "move" | "alert" | "full"; panel: VisualPanel; raw: RawSeries[] }
  | { kind: "report" | "alerts" }
  | { kind: "link"; url: string };

export function RunCharts({ run, metrics, visuals, visible, defaultsOpen, onDefaultsClose }: {
  run: RunDetailRecord; metrics: string[]; visuals: VisualCatalog;
  visible: boolean; defaultsOpen: boolean; onDefaultsClose: () => void;
}) {
  const [storedLayout, save] = usePreference("run-layout/" + run.id, initialRunLayout);
  const layout = updateRunLayout(storedLayout, visuals);
  const [history, setHistory] = useState<{ undo: RunLayout[]; redo: RunLayout[] }>({ undo: [], redo: [] });
  const [report, setReport] = usePreference<ReportDraft>("report-draft", { title: "", items: [] });
  const [search, setSearch] = usePreference("run-filter/" + run.id, "", false);
  const [open, setOpen] = usePreference<Record<string, boolean>>("run-sections/" + run.id, {}, false);
  const [visualBrowsing, setVisualBrowsing] = useState(new Map<string, VisualBrowse>());
  const [dialog, setDialog] = useState<Dialog>();
  const [notice, setNotice] = useState("");
  const alerts = useAlerts();
  const samples = useRef(new Map<string, number>());
  const sections = runSections(metrics, visuals, layout);
  const available = [...metrics.map(scalarPanel),
    ...visuals.items.map(item => visualPanel(item, visuals))];
  const groupIds = sections.map(section => section.id);
  const [smoothing, setSmoothing] = useProjectSmoothing(run);
  const [projectRanges, setProjectRanges] = useProjectChartRanges(run);
  const defaults = { ...layout.defaults, ...smoothing, projectRanges };
  const filter = search.trim();
  const { match, error: searchError } = panelSearch(filter);
  const visibleSections = sections.map(section => ({ section, panels: section.panels.filter(match) }))
    .filter(({ panels }) => !filter || panels.length);
  const pinned = new Set(sections.filter(section => section.pinned).map(section => section.id));

  function edit(next: RunLayout) {
    setHistory(current => ({ undo: [...current.undo.slice(-39), layout], redo: [] }));
    save({ ...next, order: [...new Set([...next.order, ...groupIds])] });
  }

  const reorder = useSectionReorder(visibleSections.map(({ section }) => section.id),
    (from, to) => edit({ ...layout, order: moveSection(groupIds, from, to) }),
    (from, to) => pinned.has(from) === pinned.has(to));
  const panelReorder = usePanelReorder((id, target) => {
    const source = sections.find(section => section.panels.some(panel => panel.id === id));
    const destination = sections.find(section => section.id === target.group);
    const panel = source?.panels.find(item => item.id === id);
    if (!source || !destination || !panel) return;
    const ids = (section: Section) => section.panels.map(item => item.id);
    const saved = { ...layout.panelOrder };
    for (const section of [source, destination]) if (section.sort) saved[section.id] = ids(section);
    let next: RunLayout = { ...layout, panelOrder: movePanel(saved, panel, target, ids(source), ids(destination)) };
    if (source.id === destination.id) {
      if (source.sort) next = withSection(next, { ...source, sort: false });
    } else {
      next = withPanel(next, { ...panel, group: destination.id, moved: true });
      if (destination.sort) next = withSection(next, { ...destination, sort: false });
      setOpen(current => ({ ...current, [destination.id]: true }));
    }
    edit(next);
  });

  function restore(direction: "undo" | "redo") {
    const next = history[direction].at(-1);
    if (!next) return;
    const other = direction === "undo" ? "redo" : "undo";
    setHistory({ ...history, [direction]: history[direction].slice(0, -1), [other]: [...history[other], layout] });
    save(next);
  }

  function addReport(panels: VisualPanel[]) {
    const selection = panels.map(panel => ({ panel, offset: samples.current.get(panel.id) }));
    setReport(current => selection.reduce((draft, { panel, offset }) => addToReport(draft, panel, defaults, [run], offset), current));
    setDialog({ kind: "report" });
  }

  async function share(panel: VisualPanel, kind: "panel" | "report") {
    try {
      const url = await makeShare(kind, panelTitle(panel), [run.id], [freezePanel(panel, defaults, samples.current.get(panel.id))]);
      if (kind === "panel" && await tryCopy(url)) setNotice("已复制面板链接");
      else setDialog({ kind: "link", url });
    } catch (cause) { setNotice((cause as Error).message); }
  }

  function act(kind: PanelAction, panel: VisualPanel, raw: RawSeries[]) {
    if (kind === "copy") edit(withPanel(layout, { ...panel, id: newPanelId(),
      options: { ...panel.options, title: panelTitle(panel).slice(0, 150) + " · 副本" } }));
    else if (kind === "remove") edit({ ...layout, hidden: [...layout.hidden, panel.id] });
    else if (kind === "report") addReport([panel]);
    else if (kind === "panel-link" || kind === "report-link") void share(panel, kind === "panel-link" ? "panel" : "report");
    else setDialog({ kind: kind === "fullscreen" ? "full" : kind, panel, raw });
  }

  function renderCard(panel: VisualPanel, fullscreen = false, grip?: PanelGrip) {
    const dropEdge = panelReorder.drop?.id === panel.id ? (panelReorder.drop.after ? "after" : "before") : undefined;
    if (!panel.visual) return <ChartCard key={panel.id} panel={panel} runs={[run]} defaults={defaults}
      onAction={act} onError={setNotice} fullscreen={fullscreen} grip={grip} dropEdge={dropEdge} />;
    return <RunVisualCard key={panel.id} panelId={panel.id} run={run.id} runLabel={run.name} name={panel.metric} kind={panel.visual}
      title={panelTitle(panel)} fullscreen={fullscreen} grip={grip} dropEdge={dropEdge}
      definition={visuals.settings.charts?.[panel.metric]}
      browsing={visualBrowsing.get(panel.id)}
      onBrowse={browse => setVisualBrowsing(current => new Map(current).set(panel.id, browse))}
      onSample={offset => {
        if (offset === undefined) samples.current.delete(panel.id);
        else samples.current.set(panel.id, offset);
      }} actions={<div className="panel-actions">
        {!fullscreen && <button title="全屏查看" aria-label={`全屏查看 ${panelTitle(panel)}`}
          onClick={() => act("fullscreen", panel, [])}><VisualIcon name="full" /></button>}
        <button title="面板设置" aria-label={`面板设置 ${panelTitle(panel)}`}
          onClick={() => act("settings", panel, [])}><VisualIcon name="settings" /></button>
        <RunMenu label={`更多操作 ${panelTitle(panel)}`}>
          <VisualSourceAction />
          <button onClick={() => act("report", panel, [])}>添加到报告</button>
          <button onClick={() => act("panel-link", panel, [])}>复制面板链接</button>
          <button onClick={() => act("copy", panel, [])}>复制面板</button>
          <button onClick={() => act("move", panel, [])}>移至分区</button>
          <button onClick={() => { act("remove", panel, []); if (fullscreen) setDialog(undefined); }}>隐藏面板</button>
        </RunMenu>
      </div>} />;
  }

  const close = () => setDialog(undefined);
  return <>
    <div hidden={!visible}>
    <div className="run-chart-toolbar">
      <label className="search-control"><VisualIcon name="search" />
        <input type="search" aria-label="搜索面板" placeholder="搜索面板，支持 /正则/" value={search} maxLength={200}
          aria-invalid={!!searchError} onChange={event => setSearch(event.target.value)} />
      </label>
      <div className="run-chart-actions">
        <button type="button" className="quiet-button run-add-panel" onClick={() => setDialog({ kind: "add" })}>
          <VisualIcon name="plus" />添加面板
        </button>
        <RunMenu label="图表操作">
          <button type="button" onClick={() => setDialog({ kind: "report" })}>新建报告</button>
          <button onClick={() => setOpen(Object.fromEntries(groupIds.map(id => [id, true])))}>展开所有分区</button>
          <button onClick={() => setOpen(Object.fromEntries(groupIds.map(id => [id, false])))}>折叠所有分区</button>
          <button disabled={!history.undo.length} onClick={() => restore("undo")}>撤销</button>
          <button disabled={!history.redo.length} onClick={() => restore("redo")}>重做</button>
          {!!alerts.rules.length && <button onClick={() => setDialog({ kind: "alerts" })}>查看告警</button>}
        </RunMenu>
      </div>
    </div>
    <div data-panel-scope="" {...panelReorder.scope}><div className="run-sections" data-section-scope="" {...reorder.scope}>
      {visibleSections.map(({ section, panels }) => {
        const expanded = !!filter || (open[section.id] ?? section.id === groupIds[0]);
        return <SectionPage key={section.id} title={section.title} panels={panels} query={filter} expanded={expanded}
          maxColumns={section.columns}>{(visible, controls, columns) =>
        <section className="run-chart-section" data-section-id={section.id}
          data-drop-edge={reorder.drop?.id === section.id ? reorder.drop.edge : undefined}
          data-panel-drop-group={panelReorder.drop?.group === section.id && !panelReorder.drop.id || undefined}>
          <SectionHeading title={section.title} count={panels.length} expanded={expanded}
            grip={reorder.grip(section.id)} controls={controls}
            onToggle={() => setOpen(current => ({ ...current, [section.id]: !expanded }))}>
            <button type="button" className="icon-button" aria-label={`置顶 ${section.title}`} title="置顶分区" aria-pressed={!!section.pinned}
              onClick={() => edit(withSection(layout, { ...section, pinned: !section.pinned }))}><VisualIcon name="pin" /></button>
            <button type="button" className="icon-button" aria-label={`分区设置 ${section.title}`} title="分区设置"
              onClick={() => setDialog({ kind: "section", section })}><VisualIcon name="settings" /></button>
            <RunMenu label={`分区操作 ${section.title}`}>
              <button onClick={() => setDialog({ kind: "add", group: section.id })}>添加面板</button>
              <button onClick={() => setDialog({ kind: "section", section })}>重命名分区</button>
              <button onClick={() => edit(withSection(layout, { ...section, sort: !section.sort }))}>{section.sort ? "取消名称排序" : "按名称排序面板"}</button>
              <button onClick={() => setDialog({ kind: "section", near: section.id })}>在上方新增分区</button>
              <button onClick={() => setDialog({ kind: "section", near: section.id, after: true })}>在下方新增分区</button>
              <button disabled={!section.panels.length} onClick={() => addReport(section.panels)}>将分区加入报告</button>
              <button onClick={() => setDialog({ kind: "delete", section })}>删除分区</button>
            </RunMenu>
          </SectionHeading>
          {expanded && (visible.length ? <div className="run-section-grid panel-grid" data-panel-columns={columns}
            style={{ "--panel-columns": columns } as CSSProperties}>
            {visible.map(panel => renderCard(panel, false, panelReorder.grip(panel.id, section.id, visible.map(item => item.id))))}
          </div> : <p className="notice">此分区暂无面板。</p>)}
        </section>}</SectionPage>;
      })}
      {!sections.some(section => section.panels.some(match)) &&
        <p className="notice" role="status">{searchError ?? (filter ? "没有匹配的面板。" : "尚未收到指标。")}</p>}
      <div className="run-section-footer"><button type="button" onClick={() => setDialog({ kind: "section" })}><VisualIcon name="plus" />添加分区</button></div>
    </div></div>
    </div>
    {(notice || alerts.notice) && <div className="workspace-feedback" role="status">{notice || alerts.notice}
      <button onClick={() => { setNotice(""); alerts.clearNotice(); }}>关闭消息</button></div>}
    {dialog?.kind === "section" && <Modal title={dialog.section ? "分区设置" : "添加分区"} onClose={close}>
      <form className="dialog-body" onSubmit={event => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const title = String(form.get("title")).trim();
        if (!title) return;
        const { section, near, after } = dialog;
        const id = section?.id ?? newPanelId();
        const { pinned, sort } = section ?? {};
        const next = withSection(layout, { id, title, pinned, sort, columns: Number(form.get("columns")) });
        if (!section) {
          const order = [...groupIds];
          const at = near ? order.indexOf(near) + Number(!!after) : order.length;
          order.splice(at, 0, id);
          next.order = order;
          setOpen(current => ({ ...current, [id]: true }));
        }
        edit(next);
        close();
      }}>
        <label>分区名称<input name="title" defaultValue={dialog.section?.title} required maxLength={80} /></label>
        <label>最大列数<select name="columns" defaultValue={dialog.section?.columns ?? 3}>
          <option>1</option><option>2</option><option>3</option>
        </select></label>
        <button className="primary-button" type="submit">保存</button>
      </form>
    </Modal>}
    {dialog?.kind === "add" && <Modal title="添加面板" onClose={close}><form className="dialog-body" onSubmit={event => {
      event.preventDefault();
      const form = new FormData(event.currentTarget);
      const selected = available.find(item => item.id === form.get("metric"));
      if (!selected) return;
      const group = String(form.get("group") || selected.group);
      edit(withPanel(layout, { ...selected, id: newPanelId(), group, moved: group === selected.group ? undefined : true }));
      setOpen(current => ({ ...current, [group]: true }));
      close();
    }}>
      <label>数据来源<select name="metric" required>{available.map(panel => <option key={panel.id} value={panel.id}>
        {panelTitle(panel)}{panel.visual ? ` · ${panel.visual}` : ""}
      </option>)}</select></label>
      <label>分区<select name="group" defaultValue={dialog.group ?? ""}>
        <option value="">按上报前缀</option>
        {sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}
      </select></label>
      <button className="primary-button" disabled={!available.length} type="submit">添加面板</button>
    </form></Modal>}
    {dialog?.kind === "delete" && <Modal title="删除分区" onClose={close}><div className="dialog-body">
      <p>移除「{dialog.section.title}」及其中的面板。可通过撤销恢复布局。</p>
      <button type="button" onClick={() => { edit(withSection(layout, { ...dialog.section, hidden: true })); close(); }}>删除分区</button>
    </div></Modal>}
    {defaultsOpen && <ChartDefaultsDialog defaults={defaults} metrics={metrics} onClose={onDefaultsClose}
      onApply={(axis, axisField, smoothing, ranges) => {
        setSmoothing(smoothing);
        setProjectRanges(ranges);
        if (axis !== layout.defaults.axis || axisField !== layout.defaults.axisField) {
          edit({ ...layout, defaults: { ...layout.defaults, axis, axisField } });
        }
      }} />}
    {dialog?.kind === "settings" && (dialog.panel.visual ? <Modal title="面板设置" onClose={close}>
      <form className="dialog-body" onSubmit={event => {
        event.preventDefault();
        const title = String(new FormData(event.currentTarget).get("title")).trim();
        edit(withPanel(layout, { ...dialog.panel, options: { ...dialog.panel.options, title } }));
        close();
      }}>
        <label>标题<input name="title" maxLength={160} defaultValue={panelTitle(dialog.panel)} /></label>
        <button type="submit" className="primary-button">保存</button>
      </form></Modal> : <SettingsDialog panel={dialog.panel} runs={[run]} metrics={metrics} defaults={defaults}
      onClose={close} onApply={panel => { edit(withPanel(layout, panel)); close(); }} />)}
    {dialog?.kind === "analysis" && <CurveAnalysis panel={dialog.panel} runs={[run]} raw={dialog.raw} onClose={close} />}
    {dialog?.kind === "full" && <Modal title={panelTitle(dialog.panel)} onClose={close} className="run-full-dialog" restoreFocus>
      {renderCard(dialog.panel, true)}
    </Modal>}
    {dialog?.kind === "move" && <Modal title="移至分区" onClose={close}><form className="dialog-body" onSubmit={event => {
      event.preventDefault();
      const group = String(new FormData(event.currentTarget).get("group"));
      edit(withPanel(layout, { ...dialog.panel, group, moved: true }));
      setOpen(current => ({ ...current, [group]: true }));
      close();
    }}>
      <label>分区<select name="group" defaultValue={dialog.panel.group}>
        {sections.map(section => <option key={section.id} value={section.id}>{section.title}</option>)}
      </select></label>
      <button type="submit" className="primary-button">移动</button>
    </form></Modal>}
    {(dialog?.kind === "alert" || dialog?.kind === "alerts") && <AlertDialog metric={dialog.kind === "alert" ? dialog.panel.metric : undefined}
      series={dialog.kind === "alert" ? dialog.raw : []} runs={[run]} rules={alerts.rules}
      onAdd={rule => alerts.setRules(previous => [...previous, rule])}
      onRemove={id => alerts.setRules(previous => previous.filter(rule => rule.id !== id))} onClose={close} />}
    {dialog?.kind === "report" && <ReportDialog report={report} onChange={setReport} onClose={close}
      onLink={url => setDialog({ kind: "link", url })} />}
    {dialog?.kind === "link" && <ShareLink url={dialog.url} onClose={close} />}
  </>;
}
