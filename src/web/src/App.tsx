import { AccountViewButton, AccountViews } from "./account-views";
import { ProjectPermissions, type ProjectAccess } from "./project-access";
import { embedded } from "./mount";
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, loadPages, type Page, type Project, type ProjectKey, type Run } from "./api";
import { AlertDialog } from "./alerts";
import { useAlerts } from "./alert-state";
import { panelSearch, useWorkspaceCatalog, visualPanelId, visualSourceId, withReportedGroup, workspacePanels } from "./chart-catalog";
import type { PanelAction } from "./charts/card";
import { runColor } from "./charts/colors";
import { panelRuns, type RawSeries } from "./charts/data";
import { VisualIcon } from "./charts/icon";
import { WorkspaceMark } from "./charts/logo";
import { defaultSettings, panelSources, panelTitle, type ChartSettings, type VisualPanel } from "./charts/model";
import { ChartDefaultsDialog, CurveAnalysis, Modal, SettingsDialog } from "./dialogs";
import { connectLive, sameProject, watchLive } from "./live";
import { compareHref, localHref, navigate, projectDirectoryHref, projectHref, projectPath, projectScope, runHref, sdkRoute, useWorkspaceUrl } from "./navigation";
import { ProjectDirectory, ProjectEditor } from "./projects";
import { ReportDialog, SharedWorkspace, ShareLink } from "./reports";
import { addToReport, makeShare, tryCopy, type ReportDraft } from "./report-data";
import { RunMenu } from "./run-menu";
import { RunDetail } from "./run-detail";
import { ProjectPanel } from "./project-panel";
import type { VisualBrowse } from "./run-visual-card";
import { SectionHeading } from "./section-heading";
import { moveSection, useSectionReorder } from "./section-reorder";
import { SectionPage } from "./section-page";
import { StandaloneCover } from "./standalone-cover";
import { WorkspaceLink } from "./workspace-link";
import { freezePanel, newPanelId, usePreference } from "./workspace-state";

type Dialog =
  | { kind: "settings" | "move" | "analysis" | "alert"; panel: VisualPanel; raw: RawSeries[] }
  | { kind: "report" | "alerts" | "defaults" }
  | { kind: "link"; url: string };

function Workspace({ scope, url, workspaceControl, inactive }: { scope: ProjectKey; url: URL; workspaceControl: ReactNode; inactive: boolean }) {
  const permissions = useContext(ProjectPermissions);
  const projectResource = projectPath(scope);
  const [scopedAccess, setScopedAccess] = useState<{ key: string; canSave: boolean }>();
  const entity = scope.entity;
  const projectKey = scope.project;
  useEffect(() => {
    if (!embedded) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ entity, project: projectKey });
    void fetch("/api/v2/visualization/context?" + query, { signal: controller.signal })
      .then(async response => {
        if (!response.ok || controller.signal.aborted) return;
        const context: ProjectAccess = await response.json();
        if (!controller.signal.aborted) setScopedAccess({ key: projectResource, canSave: context.can_save });
      }).catch(() => {});
    return () => controller.abort();
  }, [entity, projectKey, projectResource]);
  const [project, setProject] = useState<Project>();
  const [projectError, setProjectError] = useState("");
  const [editingProject, setEditingProject] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]);
  const [allRunIds, setAllRunIds] = useState<string[]>([]);
  const explicitSelection = url.searchParams.has("run") || url.searchParams.get("selection") === "custom";
  const hiddenIds = url.searchParams.getAll("hiddenRun");
  const selectedIds = explicitSelection ? [...new Set(url.searchParams.getAll("run"))] :
    allRunIds.filter(id => !hiddenIds.includes(id));
  const [cursor, setCursor] = useState<string | null>(null);
  const loadMoreRuns = useRef<() => void>(null);
  const [runSearch, setRunSearch] = usePreference("run-search" + projectResource, "", false);
  const [metricSearch, setMetricSearch] = usePreference("metric-search" + projectResource, "", false);
  const [groupOverrides, setGroupOverrides] = usePreference<Record<string, boolean>>("collapsed-groups" + projectResource, {}, false);
  const [searchOverrides, setSearchOverrides] = useState<Map<string, boolean>>(new Map());
  const [smoothing, setSmoothing] = usePreference("smoothing" + projectResource, 0, false);
  const [axis, setAxis] = usePreference<ChartSettings["axis"]>("axis" + projectResource, "globalStep", false);
  const [panels, setPanels] = usePreference<VisualPanel[]>("panels" + projectResource, []);
  const [hiddenPanels, setHiddenPanels] = usePreference<string[]>("hidden-panels" + projectResource, []);
  const [storedGroupOrder, setGroupOrder] = usePreference<string[]>("section-order" + projectResource, []);
  const [visualBrowsing, setVisualBrowsing] = useState(new Map<string, VisualBrowse>());
  const [focusedRuns, setFocusedRuns] = useState(new Map<string, string>());
  const [sampleOffsets, setSampleOffsets] = useState(new Map<string, number>());
  const [report, setReport] = usePreference<ReportDraft>("report-draft", { title: "", items: [] });
  const [modal, setModal] = useState<Dialog>();
  const [full, setFull] = useState<string>();
  const [feedback, setFeedback] = useState("");
  const [undo, setUndo] = useState<string>();
  const justRemoved = useRef<string>(null);
  const metricsScroll = useRef<HTMLDivElement>(null);
  const priorScroll = useRef(0);
  const priorPanel = useRef<string | null>(null);
  const alerts = useAlerts();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const drawer = useRef<HTMLDialogElement>(null);
  const drawerTrigger = useRef<HTMLButtonElement>(null);
  const openedRun = useRef<{ id: string; drawerWasOpen: boolean; metricsTop: number; runsTop: number }>(null);
  const [error, setError] = useState("");
  const [runListError, setRunListError] = useState("");
  const [selectionError, setSelectionError] = useState("");
  const selection = JSON.stringify(selectedIds);
  const workspaceUrl = compareHref(url);
  const catalogs = useWorkspaceCatalog(selection, entity, projectKey);
  const selectedCatalogs = selectedIds.flatMap(id => catalogs.entries.get(id) ?? []);
  const selectedRuns = selectedCatalogs.map(item => item.run);
  const { panels: allPanels, scalars, visuals } = workspacePanels(selectedCatalogs);
  const metrics = [...scalars.keys()].sort();
  const catalogsLoading = !!selectedIds.length && catalogs.selection !== selection;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const live = watchLive(async () => {
      try {
        const record = await api<Project>(projectResource, { signal });
        if (!signal.aborted) { setProject(record); setProjectError(""); }
      } catch (cause) {
        if (signal.aborted) return;
        const missing = cause instanceof ApiError && cause.status === 404;
        if (missing) { setProject(undefined); setEditingProject(false); }
        setProjectError((cause as Error).message);
        return missing;
      }
    }, event => event.kind === "projects" && event.projects.some(item => sameProject(item, { entity, project: projectKey })));
    return () => { live.close(); controller.abort(); };
  }, [projectResource, entity, projectKey]);

  useEffect(() => {
    if (inactive || !openedRun.current) return;
    const { id, drawerWasOpen, metricsTop, runsTop } = openedRun.current;
    const frame = requestAnimationFrame(() => {
      openedRun.current = null;
      const mobile = matchMedia("(max-width: 740px)").matches;
      if (mobile && drawerWasOpen && !drawer.current?.open) {
        drawer.current?.showModal();
        setDrawerOpen(true);
      }
      const selector = (mobile ? "#run-drawer" : ".desktop-runs") + ` [data-run-link="${CSS.escape(id)}"]`;
      if (metricsScroll.current) metricsScroll.current.scrollTop = metricsTop;
      const list = document.querySelector<HTMLElement>((mobile ? "#run-drawer" : ".desktop-runs") + " .run-scroll");
      if (list) list.scrollTop = runsTop;
      document.querySelector<HTMLAnchorElement>(selector)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [inactive]);

  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 741px)");
    function closeAtDesktop() {
      if (desktop.matches) drawer.current?.close();
    }
    desktop.addEventListener("change", closeAtDesktop);
    return () => desktop.removeEventListener("change", closeAtDesktop);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let depth = 1;
    let loadingMore = false;
    const live = watchLive(async () => {
      const requested = depth;
      try {
        const page = await loadPages(cursor => readRuns(signal, entity, projectKey, runSearch, cursor), requested);
        if (!signal.aborted) { setRuns(page.items); setCursor(page.next_cursor); setRunListError(""); }
      } catch (err) {
        if (signal.aborted) return;
        setRunListError((err as Error).message);
        return false;
      } finally {
        if (requested === depth) loadingMore = false;
      }
    }, event => event.kind === "run" ? event.listChanged && inProject(event, entity, projectKey) :
      event.deleted && event.projects.some(item => inProject(item, entity, projectKey)));
    loadMoreRuns.current = () => {
      if (loadingMore) return;
      loadingMore = true;
      depth++;
      live.refresh();
    };
    return () => { live.close(); controller.abort(); loadMoreRuns.current = null; };
  }, [runSearch, entity, projectKey]);

  useEffect(() => {
    if (explicitSelection) return;
    const controller = new AbortController();
    const { signal } = controller;
    const live = watchLive(async () => {
      try {
        const page = await loadPages(cursor => readRuns(signal, entity, projectKey, "", cursor), Infinity);
        if (!signal.aborted) {
          setAllRunIds([...new Set(page.items.map(run => run.id))]);
          setSelectionError("");
        }
      } catch (err) {
        if (signal.aborted) return;
        setSelectionError((err as Error).message);
        return false;
      }
    }, event => event.kind === "run" ? event.registered && inProject(event, entity, projectKey) :
      event.deleted && event.projects.some(item => inProject(item, entity, projectKey)));
    return () => { live.close(); controller.abort(); };
  }, [entity, projectKey, explicitSelection]);

  function toggle(id: string) {
    const target = new URL(workspaceUrl, location.origin);
    if (explicitSelection) {
      const next = selectedIds.includes(id) ? selectedIds.filter(value => value !== id) : [...selectedIds, id];
      target.searchParams.delete("run");
      target.searchParams.set("selection", "custom");
      next.forEach(value => target.searchParams.append("run", value));
    } else {
      const next = hiddenIds.includes(id) ? hiddenIds.filter(value => value !== id) : [...hiddenIds, id];
      target.searchParams.delete("hiddenRun");
      next.forEach(value => target.searchParams.append("hiddenRun", value));
    }
    navigate(localHref(target), { replace: true });
  }

  for (const panel of panels) {
    const reported = allPanels.get(panel.visual ? visualPanelId(panel.visual, panel.metric) : panel.metric);
    if (reported) allPanels.set(panel.id, withReportedGroup(panel, reported.metric, reported.group));
  }
  const sections = new Map<string, VisualPanel[]>();
  for (const panel of allPanels.values()) {
    if (hiddenPanels.includes(panel.id)) continue;
    const members = sections.get(panel.group) ?? [];
    if (panel.id === "train_loss_step") members.unshift(panel);
    else members.push(panel);
    sections.set(panel.group, members);
  }
  const initialGroup = sections.has("train") ? "train" : sections.keys().next().value;
  const groupOrder = [...new Set([...storedGroupOrder, "train", "val", ...sections.keys()])];
  const filter = metricSearch.trim();
  const { match, error: searchError } = panelSearch(filter);
  const visibleGroups = groupOrder.flatMap(group => {
    const members = sections.get(group)?.filter(match);
    return members?.length ? [{ group, panels: members }] : [];
  });
  const reorder = useSectionReorder(visibleGroups.map(({ group }) => group),
    (from, to) => setGroupOrder(moveSection(groupOrder, from, to)));
  const ordered = visibleGroups.flatMap(group => group.panels);
  const position = ordered.findIndex(panel => panel.id === full);
  const current = ordered[position];
  const defaults: ChartSettings = { ...defaultSettings, axis, smoothing };
  function sourcesFor(panel: VisualPanel) {
    return panel.visual ? [...(visuals.get(visualPanelId(panel.visual, panel.metric))?.values() ?? [])] : [];
  }
  function runsFor(panel: VisualPanel) {
    if (panel.visual) return sourcesFor(panel).map(source => source.run);
    const names = panelSources(panel);
    if (names.length === 1 && names[0] === panel.metric) return scalars.get(panel.metric) ?? [];
    const ids = new Set(names.flatMap(name => (scalars.get(name) ?? []).map(run => run.id)));
    return selectedRuns.filter(run => ids.has(run.id));
  }
  const close = () => setModal(undefined);
  function change(panel: VisualPanel) {
    setPanels(previous => {
      const i = previous.findIndex(item => item.id === panel.id);
      return i === -1 ? [...previous, panel] : previous.map(item => item.id === panel.id ? panel : item);
    });
  }
  const closeFull = useCallback(() => {
    setFull(undefined);
    window.requestAnimationFrame(() => {
      if (metricsScroll.current) metricsScroll.current.scrollTop = priorScroll.current;
      const panel = priorPanel.current && document.querySelector<HTMLButtonElement>(
        `[data-panel-id="${CSS.escape(priorPanel.current)}"] button[title="全屏查看"]`,
      );
      if (panel) panel.focus({ preventScroll: true });
      else metricsScroll.current?.focus({ preventScroll: true });
    });
  }, []);
  useEffect(() => {
    if (!current || modal || drawerOpen || inactive) return;
    function dismissFullscreen(event: KeyboardEvent) {
      if (event.key === "Escape" && !document.querySelector("dialog[open], :is(.panel-menu, .run-action-menu):popover-open")) closeFull();
    }
    window.addEventListener("keydown", dismissFullscreen);
    return () => window.removeEventListener("keydown", dismissFullscreen);
  }, [closeFull, current, modal, drawerOpen, inactive]);
  function freezeVisualSources(panel: VisualPanel, runs: Run[]) {
    if (!panel.visual) return;
    const runIds = new Set(runs.map(run => run.id));
    return sourcesFor(panel).filter(source => runIds.has(source.run.id)).map(source => {
      const id = visualSourceId(panel.id, source);
      return { run_id: source.run.id, key: source.key, offset: visualBrowsing.get(id)?.offset ?? sampleOffsets.get(id) };
    });
  }
  function reportPanel(panel: VisualPanel, runs: Run[]) {
    if (!runs.length) {
      setError("请先选择要加入报告的运行。");
      return;
    }
    const visualSources = freezeVisualSources(panel, runs);
    setReport(draft => addToReport(draft, panel, defaults, runs, undefined, visualSources));
    setModal({ kind: "report" });
  }
  async function publishPanel(kind: "panel" | "report", panel: VisualPanel, runs: Run[]) {
    if (!runs.length) {
      setError("请先选择要分享的运行。");
      return;
    }
    try {
      const frozen = { ...freezePanel(panel, defaults), visual_sources: freezeVisualSources(panel, runs) };
      const url = await makeShare(kind, panelTitle(panel).slice(0, 160), runs.map(run => run.id), [frozen]);
      if (kind === "panel" && await tryCopy(url)) setFeedback("面板链接已复制");
      else setModal({ kind: "link", url });
    } catch (cause) { setError((cause as Error).message); }
  }
  function action(kind: PanelAction, panel: VisualPanel, raw: RawSeries[]) {
    setError("");
    const panelSelection = panelRuns(runsFor(panel), panel.options.maxRuns);
    if (kind === "fullscreen") {
      priorScroll.current = metricsScroll.current?.scrollTop ?? 0;
      priorPanel.current = panel.id;
      setFull(panel.id);
      window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".fullscreen-toolbar button")?.focus());
    } else if (kind === "copy") {
      change({ ...panel, id: newPanelId(), options: { ...panel.options, title: panelTitle(panel).slice(0, 150) + " · 副本" } });
      setGroupOverrides(previous => ({...previous, [panel.group]: true}));
    } else if (kind === "remove") {
      setHiddenPanels(previous => [...previous, panel.id]);
      justRemoved.current = panel.id;
      setUndo(panelTitle(panel));
      if (full === panel.id) closeFull();
    } else if (kind === "panel-link" || kind === "report-link") {
      void publishPanel(kind === "panel-link" ? "panel" : "report", panel, panelSelection);
    } else if (kind === "report") {
      reportPanel(panel, panelSelection);
    } else {
      setModal({ kind, panel, raw });
    }
  }

  function recordSample(source: string, offset?: number) {
    setSampleOffsets(current => {
      if (current.get(source) === offset) return current;
      const updated = new Map(current);
      if (offset === undefined) updated.delete(source);
      else updated.set(source, offset);
      return updated;
    });
  }
  const panelProps = {
    defaults, workspaceHref: workspaceUrl, origin: localHref(url), browsing: visualBrowsing,
    focusedRuns, onFocusRun: (panel: string, run: string) => setFocusedRuns(current => new Map(current).set(panel, run)),
    onBrowse: (source: string, browse: VisualBrowse) => {
      recordSample(source, browse.offset);
      setVisualBrowsing(current => new Map(current).set(source, browse));
    },
    onSample: recordSample,
    onAction: action, onError: setError,
  };

  const runList = (
    <>
      <div className="run-toolbar">
        <header>
          <div className="run-heading"><h2>运行</h2><span className="run-counter">已选 {selectedIds.length}</span></div>
          <button type="button" className="drawer-close icon-button" title="关闭" aria-label="关闭" onClick={() => drawer.current?.close()}><VisualIcon name="close" /></button>
        </header>
        <label className="search-control">
          <VisualIcon name="search" />
          <input type="search" aria-label="搜索运行" placeholder="搜索运行" value={runSearch} onChange={event => {
            setRuns([]);
            setCursor(null);
            setRunSearch(event.target.value);
          }} />
        </label>
      </div>
      <div className="run-columns">
        <VisualIcon name="eye" /><span>名称</span><span className="run-count">{runs.length} 条{cursor ? "已加载" : ""}</span>
      </div>
      <div className="run-scroll" role="region" aria-label="运行条目" tabIndex={0}>
        <div className="run-list">
          {runs.map(run => {
            const visible = selectedIds.includes(run.id);
            const href = runHref(run.id, workspaceUrl);
            return <div className="run-row" key={run.id}>
              <button className="icon-button run-visibility" type="button" aria-pressed={visible}
                aria-label={`比较 ${run.name}`} title="切换曲线显隐" onClick={() => toggle(run.id)}>
                <VisualIcon name={visible ? "eye" : "eyeOff"} />
              </button>
              <WorkspaceLink className="run-link" href={href} origin={localHref(url)} title={run.name} data-run-link={run.id}
                onClick={event => {
                  openedRun.current = { id: run.id, drawerWasOpen: !!drawer.current?.open,
                    metricsTop: metricsScroll.current?.scrollTop ?? 0,
                    runsTop: event.currentTarget.closest(".run-scroll")?.scrollTop ?? 0 };
                  drawer.current?.close();
                }}>
                <span className="run-dot" aria-hidden="true" style={{ color: runColor(run.id) }} />
                <span className="run-label">{run.name}</span>
              </WorkspaceLink>
            </div>;
          })}
        </div>
        {cursor && <button className="more-runs" onClick={() => loadMoreRuns.current?.()}>更多运行</button>}
      </div>
    </>
  );
  const projectDirectory = <WorkspaceLink className="link-button" href={projectDirectoryHref}>{embedded ? "‹ Projects" : "‹ 项目目录"}</WorkspaceLink>;
  const projectIdentity = <div>
    <h2>{project?.name ?? scope.project}</h2>
    {project?.description && <p title={project.description}>{project.description}</p>}
  </div>;
  const editProject = project && permissions.can_save && (!embedded || (scopedAccess?.key === projectResource && scopedAccess.canSave)) &&
    <button type="button" onClick={() => setEditingProject(true)}>编辑 Project</button>;
  const reportActions = <>
    {!!alerts.rules.length && <button onClick={() => { alerts.clearNotice(); setModal({ kind: "alerts" }); }}>告警</button>}
    <button onClick={() => setModal({ kind: "report" })}>报告</button>
  </>;
  const mobileRuns = <button ref={drawerTrigger} className="mobile-control" aria-haspopup="dialog" aria-controls="run-drawer" aria-expanded={drawerOpen} onClick={() => {
    drawer.current?.showModal();
    setDrawerOpen(true);
  }}>运行</button>;
  return (
    <>
      {!embedded && <div className="workspace-top"><header className="workspace-header">
        <h1><WorkspaceMark />Mina W&amp;B</h1>
        <div className="header-actions">
          {reportActions}{workspaceControl}{mobileRuns}
        </div>
      </header></div>}
      <div className="workspace" data-workspace="project">
        <aside className="desktop-runs" aria-label="运行列表">{runList}</aside>
        <main className="metrics-workspace">
          {current ? <div className="toolbar fullscreen-toolbar">
            <button type="button" onClick={closeFull}>返回工作台</button>
            <div>
              <button type="button" disabled={position <= 0} onClick={() => setFull(ordered[position - 1].id)}>上一张</button>
              <button type="button" disabled={position >= ordered.length - 1} onClick={() => setFull(ordered[position + 1].id)}>下一张</button>
            </div>
          </div> : <div className="toolbar">
            {embedded && <div className="project-context embedded-project-context">{projectDirectory}{projectIdentity}{mobileRuns}</div>}
            {!embedded && <div className="project-context standalone-project-context">{projectDirectory}{projectIdentity}{editProject}</div>}
            <label className="search-control metric-search">
              <VisualIcon name="search" />
              <input type="search" aria-label="搜索面板" value={metricSearch} placeholder="搜索面板，支持 /正则/"
                maxLength={200} aria-invalid={!!searchError} onChange={event => {
                setMetricSearch(event.target.value);
                setSearchOverrides(new Map());
              }} />
            </label>
            <button type="button" className="workspace-settings" onClick={() => setModal({ kind: "defaults" })}>
              <VisualIcon name="settings" />图表设置
            </button>
            {embedded && <RunMenu label="工作台操作">{editProject}{reportActions}{workspaceControl}</RunMenu>}
          </div>}
          <div ref={metricsScroll} className={"metric-scroll" + (current ? " fullscreen-scroll" : "")} role="region" aria-label="面板内容" tabIndex={0} data-section-scope="" {...reorder.scope}>
            {projectError && <p className="notice" role="alert">{projectError}</p>}
            {(error || runListError || (!explicitSelection && selectionError)) && <p className="notice" role="alert">
              {error || runListError || selectionError}
            </p>}
            {catalogs.selection === selection && catalogs.retrying &&
              <p className="notice" role="status">部分运行的面板暂时不可读，正在重试。</p>}
            {current ? <ProjectPanel key={current.id} panel={current} runs={runsFor(current)} sources={sourcesFor(current)}
              {...panelProps} fullscreen /> : <>
              {!visibleGroups.length && !projectError && <p className="notice" role="status">{searchError ??
                (catalogsLoading ? "正在读取可见运行的面板…" : selectedIds.length ? "当前没有匹配的面板" :
                project?.run_count === 0 ? "该 Project 暂无运行" : "用眼睛按钮选择要比较的运行")}</p>}
              {visibleGroups.map(({ group, panels }) => {
                const open = filter ? searchOverrides.get(group) ?? true : groupOverrides[group] ?? group === initialGroup;
                return <SectionPage key={group} title={group} panels={panels} query={filter} expanded={open}>{(visible, controls, columns) =>
                  <section className="run-chart-section" aria-label={group} data-section-id={group}
                    data-drop-edge={reorder.drop?.id === group ? reorder.drop.edge : undefined}>
                    <SectionHeading title={group} count={panels.length} expanded={open}
                      grip={reorder.grip(group)} controls={controls} onToggle={() => {
                        if (filter) setSearchOverrides(current => new Map(current).set(group, !open));
                        else setGroupOverrides(current => ({...current, [group]: !open}));
                      }} />
                    {open && <div className="chart-grid section-panel-grid panel-grid" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>{visible.map(panel =>
                      <ProjectPanel key={panel.id} panel={panel} runs={runsFor(panel)} sources={sourcesFor(panel)} {...panelProps} />)}</div>}
                  </section>
                }</SectionPage>;
              })}
            </>}
          </div>
        </main>
        <dialog ref={drawer} id="run-drawer" className="run-drawer" aria-label="运行抽屉" onClick={event => {
          if (event.target === event.currentTarget) drawer.current?.close();
        }} onClose={() => {
          setDrawerOpen(false);
          drawerTrigger.current?.focus();
        }}>
          <div className="drawer-content">{runList}</div>
        </dialog>
      </div>
      {(feedback || undo || alerts.notice) && <div className="workspace-feedback" role="status">
        {undo ? <>已删除「{undo}」<button onClick={() => {
          setHiddenPanels(ids => ids.filter(id => id !== justRemoved.current));
          setUndo(undefined);
        }}>撤销</button></> : feedback || alerts.notice}
        <button onClick={() => { setFeedback(""); setUndo(undefined); alerts.clearNotice(); }}>关闭消息</button>
      </div>}
      {modal?.kind === "defaults" && <ChartDefaultsDialog defaults={defaults} onClose={close}
        onApply={(nextAxis, nextSmoothing) => { setAxis(nextAxis); setSmoothing(nextSmoothing); }} />}
      {modal?.kind === "settings" && (modal.panel.visual ? <Modal title="面板设置" onClose={close}>
        <form className="dialog-body" onSubmit={event => {
          event.preventDefault();
          const title = String(new FormData(event.currentTarget).get("title")).trim();
          change({ ...modal.panel, options: { ...modal.panel.options, title } });
          close();
        }}>
          <label>标题<input name="title" maxLength={160} defaultValue={panelTitle(modal.panel)} /></label>
          <button type="submit" className="primary-button">保存</button>
        </form>
      </Modal> : <SettingsDialog panel={modal.panel} runs={selectedRuns} defaults={defaults}
        metrics={metrics} onClose={close} onApply={panel => { change(panel); close(); }} />)}
      {modal?.kind === "analysis" && <CurveAnalysis panel={modal.panel} runs={selectedRuns} raw={modal.raw} onClose={close} />}
      {modal?.kind === "move" && <MoveDialog panel={modal.panel} groups={[...sections.keys()]} onClose={close} onApply={group => {
        change({ ...modal.panel, group, moved: true });
        setGroupOverrides(previous => ({...previous, [group]: true}));
        close();
      }} />}
      {(modal?.kind === "alert" || modal?.kind === "alerts") && <AlertDialog
        metric={modal.kind === "alert" ? modal.panel.metric : undefined}
        series={modal.kind === "alert" ? modal.raw : []}
        runs={modal.kind === "alert" ? panelRuns(runsFor(modal.panel), modal.panel.options.maxRuns) : selectedRuns}
        rules={alerts.rules}
        onAdd={rule => alerts.setRules(previous => [...previous, rule])}
        onRemove={id => alerts.setRules(previous => previous.filter(rule => rule.id !== id))}
        onClose={close} />}
      {modal?.kind === "report" && <ReportDialog report={report} onChange={setReport} onClose={close}
        onLink={url => setModal({ kind: "link", url })} />}
      {modal?.kind === "link" && <ShareLink url={modal.url} onClose={close} />}
      {editingProject && project && <ProjectEditor project={project} onClose={() => setEditingProject(false)}
        onSave={saved => { setProject(saved); setEditingProject(false); }} />}
    </>
  );
}

function inProject(item: ProjectKey, entity: string, project: string) {
  return sameProject(item, { entity, project });
}

function readRuns(signal: AbortSignal, entity: string, project: string, search = "", cursor?: string) {
  const query = new URLSearchParams({ search, entity, project });
  if (cursor) query.set("cursor", cursor);
  return api<Page<Run>>("/runs?" + query, { signal });
}

function MoveDialog({ panel, groups, onClose, onApply }: {
  panel: VisualPanel; groups: string[]; onClose: () => void; onApply: (group: string) => void;
}) {
  const [group, setGroup] = useState(panel.group);
  return <Modal title="移至分组" onClose={onClose}>
    <form className="dialog-body" onSubmit={event => {
      event.preventDefault();
      if (group.trim()) onApply(group.trim());
    }}>
      <label>目标分组<input list="known-panel-groups" maxLength={80} required value={group} onChange={event => setGroup(event.target.value)} /></label>
      <datalist id="known-panel-groups">{groups.map(name => <option key={name}>{name}</option>)}</datalist>
      <button type="submit" className="primary-button">移动</button>
    </form>
  </Modal>;
}

export function App() {
  const publicShare = new URLSearchParams(location.search).has("share");
  const [permissions, setPermissions] = useState<ProjectAccess>({can_save: !embedded, can_delete: !embedded});
  useEffect(() => {
    if (!embedded || publicShare) return;
    const abort = new AbortController();
    void fetch("/api/v2/visualization/context", {signal: abort.signal}).then(async response => {
      if (response.ok) setPermissions(await response.json());
    }).catch(() => {});
    return () => abort.abort();
  }, [publicShare]);
  return <ProjectPermissions.Provider value={permissions}><WorkspaceRoutes /></ProjectPermissions.Provider>;
}

function WorkspaceRoutes() {
  const url = useWorkspaceUrl();
  const route = sdkRoute(url.pathname);
  if (route) {
    url.searchParams.set("entity", route.entity);
    url.searchParams.set("project", route.project);
  }
  const share = url.searchParams.get("share");
  const scope = projectScope(url.searchParams);
  const runId = route?.run ?? /^\/runs\/([A-Za-z0-9_-]{1,128})\/?$/.exec(url.pathname)?.[1];
  const tabParam = url.searchParams.get("tab");
  const tab = tabParam === "overview" || tabParam === "logs" ? tabParam : "charts";
  const legacyComparison = !runId && !scope && url.searchParams.has("run");
  const legacyList = !runId && !scope && url.searchParams.get("view") === "runs";
  const cover = !embedded && url.pathname === "/" && !scope && !runId && !legacyComparison && !legacyList && !share;
  const live = !share && !cover;
  const origin: string | undefined = runId ? history.state?.workspaceOrigin : undefined;
  const [theme, setTheme] = useState(() => {
    const current = embedded ? parent.document.documentElement.dataset.theme : localStorage.getItem("mina-wandb-theme");
    return current === "abyssus" ? "abyssus" : "vallum";
  });
  useEffect(() => { if (live) return connectLive(); }, [live]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    if (!embedded) localStorage.setItem("mina-wandb-theme", theme);
  }, [theme]);
  const path = localHref(url);
  useEffect(() => {
    if (embedded) parent.postMessage({type: "mina-workspace-route", path}, location.origin);
  }, [path]);
  useEffect(() => {
    if (!embedded) return;
    const sync = (event: MessageEvent) => {
      if (event.source === parent && event.origin === location.origin && event.data?.type === "mina-theme" &&
          ["abyssus","vallum"].includes(event.data.theme)) setTheme(event.data.theme);
    };
    window.addEventListener("message", sync);
    return () => window.removeEventListener("message", sync);
  }, []);
  const workspaceControl = embedded ? <AccountViewButton /> : <button type="button" onClick={() => {
    setTheme(theme === "vallum" ? "abyssus" : "vallum");
  }}>
    {theme === "vallum" ? "切换苍渊" : "切换白垣"}
  </button>;
  if (share) return <SharedWorkspace key={share} id={share} />;
  if (legacyComparison || legacyList) {
    return <LegacyDirectoryLink key={path} selection={JSON.stringify(url.searchParams.getAll("run"))} />;
  }
  if (cover) return <StandaloneCover themeControl={workspaceControl} />;
  if (!runId && !scope) return <ProjectDirectory themeControl={workspaceControl} />;
  return <AccountViews scope={scope}>
    {scope && <div className="workbench-route" data-embedded={embedded || undefined} hidden={!!runId} inert={!!runId}>
      <Workspace key={projectPath(scope)} scope={scope} url={url} workspaceControl={workspaceControl} inactive={!!runId} />
    </div>}
    {runId && <RunDetail key={`${scope?.entity}/${scope?.project}/${runId}`} id={runId} tab={tab} origin={origin} projectScope={scope}
      workspaceHref={scope ? compareHref(url) : ""} workspaceControl={workspaceControl} />}
  </AccountViews>;
}

function LegacyDirectoryLink({ selection }: { selection: string }) {
  useEffect(() => {
    const ids = [...new Set<string>((JSON.parse(selection) as string[]).filter(Boolean))];
    if (!ids.length || ids.length > 50 || ids.some(id => !/^[A-Za-z0-9_-]{1,128}$/.test(id))) {
      navigate(projectDirectoryHref, { replace: true });
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all(ids.map(id => api<Run & ProjectKey>("/runs/" + encodeURIComponent(id), { signal }))).then(runs => {
      if (signal.aborted) return;
      const first = runs[0];
      if (!runs.every(run => sameProject(run, first))) {
        navigate(projectDirectoryHref, { replace: true });
        return;
      }
      const query = new URLSearchParams();
      ids.forEach(id => query.append("run", id));
      navigate(projectHref(first) + "&" + query, { replace: true });
    }, () => {
      if (!signal.aborted) navigate(projectDirectoryHref, { replace: true });
    });
    return () => controller.abort();
  }, [selection]);
  return <p role="status">正在打开项目…</p>;
}
