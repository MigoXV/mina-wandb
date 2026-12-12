import { AccountViewButton, AccountViews } from "./account-views";
import { ProjectPermissions, type ProjectAccess } from "./project-access";
import { embedded, engineBase } from "./mount";
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, ApiError, loadPages, type ProjectKey, type Run, type RunDetailRecord } from "./api";
import { AlertDialog } from "./alerts";
import { useAlerts } from "./alert-state";
import { panelSearch, useWorkspaceCatalog, visualPanelId, visualSourceId, withReportedGroup, workspacePanels } from "./chart-catalog";
import type { PanelAction } from "./charts/card";
import { runColor } from "./charts/colors";
import { panelRuns, type RawSeries } from "./charts/data";
import { VisualIcon } from "./charts/icon";
import { WorkspaceMark } from "./charts/logo";
import { defaultSettings, panelSources, panelTitle, type ChartDefaults, type ChartSettings, type VisualPanel } from "./charts/model";
import { ChartDefaultsDialog, CurveAnalysis, Modal, SettingsDialog } from "./dialogs";
import { connectLive, sameProject, watchLive } from "./live";
import { compareHref, workspaceRunsHref, localHref, navigate, projectDirectoryHref, projectHref, projectPath, projectScope, projectView, runHref, runTabs, sdkRoute, useWorkspaceUrl } from "./navigation";
import { ProjectDirectory, ProjectEditor } from "./projects";
import { ProjectNavigation } from "./project-navigation";
import { readProjectRuns, useProjectEditAccess, useProjectInfo } from "./project-data";
import { ProjectOverview } from "./project-overview";
import { RunComparison } from "./run-comparison";
import { RunBrowser } from "./run-browser";
import { matchingIds, post, type Page as ExperimentPage } from "./experiments";
import { ReportDialog, SharedWorkspace, ShareLink } from "./reports";
import { addToReport, makeShare, tryCopy, type ReportDraft } from "./report-data";
import { RunMenu } from "./run-menu";
import { RunDetail } from "./run-detail";
import { ProjectPanel } from "./project-panel";
import { useProjectChartRanges, useProjectSmoothing } from "./project-smoothing";
import { movePanel, orderPanels, usePanelReorder, type PanelOrder } from "./panel-reorder";
import type { VisualBrowse } from "./run-visual-card";
import { SectionHeading } from "./section-heading";
import { moveSection, useSectionReorder } from "./section-reorder";
import { SectionPage } from "./section-page";
import { StandaloneCover } from "./standalone-cover";
import { WorkspaceLink } from "./workspace-link";
import { freezePanel, newPanelId, orderSectionGroups, usePreference } from "./workspace-state";

type Dialog =
  | { kind: "settings" | "move" | "analysis" | "alert"; panel: VisualPanel; raw: RawSeries[] }
  | { kind: "report" | "alerts" | "defaults" }
  | { kind: "link"; url: string };

function Workspace({ scope, url, workspaceControl, inactive }: { scope: ProjectKey; url: URL; workspaceControl: ReactNode; inactive: boolean }) {
  const permissions = useContext(ProjectPermissions);
  const projectResource = projectPath(scope);
  const { entity, project: projectKey } = scope;
  const { project, error: projectError, setProject } = useProjectInfo(scope);
  const canEditProject = useProjectEditAccess(scope);
  const [editingProject, setEditingProject] = useState(false);
  const [runs, setRuns] = useState<Run[]>([]);
  const [pinnedIds, setPinnedIds] = usePreference<string[]>("pinned-runs" + projectResource, []);
  const [pinnedRuns, setPinnedRuns] = useState<Run[]>([]);
  const [matches, setMatches] = useState<string[]>();
  const [restoreSelection, setRestoreSelection] = useState("");
  const [deletingRun, setDeletingRun] = useState<string>();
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
  const [smoothing, setSmoothing] = useProjectSmoothing(scope);
  const [projectRanges, setProjectRanges] = useProjectChartRanges(scope);
  const [axis, setAxis] = usePreference<ChartSettings["axis"]>("axis" + projectResource, "globalStep");
  const [axisField, setAxisField] = usePreference("axis-field" + projectResource, "");
  const [panels, setPanels] = usePreference<VisualPanel[]>("panels" + projectResource, []);
  const [hiddenPanels, setHiddenPanels] = usePreference<string[]>("hidden-panels" + projectResource, []);
  const [storedGroupOrder, setGroupOrder] = usePreference<string[]>("section-order" + projectResource, []);
  const [panelOrder, setPanelOrder] = usePreference<PanelOrder>("panel-order" + projectResource, {});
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
  const priorWindowScroll = useRef(0);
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
  const axisMetrics = [...new Set(selectedCatalogs.flatMap(catalog => catalog.metrics))].sort();
  const catalogsLoading = !!selectedIds.length && catalogs.selection !== selection;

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
        const page = await loadPages(cursor => readProjectRuns(signal, entity, projectKey, runSearch, cursor), requested);
        if (!engineBase && runSearch.trim()) {
          const match = await matchingIds(projectResource, { search: runSearch.trim(), archive: "all" }, signal);
          if (!signal.aborted) setMatches(match);
        }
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
  }, [runSearch, entity, projectKey, projectResource]);

  useEffect(() => {
    if (explicitSelection) return;
    const controller = new AbortController();
    const { signal } = controller;
    const live = watchLive(async () => {
      try {
        const page = engineBase
          ? await loadPages(cursor => readProjectRuns(signal, entity, projectKey, "", cursor), Infinity)
          : await loadPages(cursor => post<{ items: { id: string }[]; next_cursor: string | null }>(
            projectResource + "/runs/query", { ids_only: true, archive: "all", cursor, limit: 10000 }, signal), Infinity);
        if (!signal.aborted) {
          setAllRunIds([...new Set(page.items.map(run => run.id))]);
          setSelectionError("");
        }
      } catch (err) {
        if (signal.aborted) return;
        setSelectionError((err as Error).message);
        return false;
      }
    }, event => event.kind === "run" ? (event.registered || event.deleted === true) && inProject(event, entity, projectKey) :
      event.deleted && event.projects.some(item => inProject(item, entity, projectKey)));
    return () => { live.close(); controller.abort(); };
  }, [entity, projectKey, explicitSelection, projectResource]);

  const priority = !engineBase && explicitSelection ? [...new Set([...pinnedIds, ...selectedIds.slice(0, 50)])] : pinnedIds;
  const pinnedSelection = JSON.stringify(priority);
  useEffect(() => {
    const ids: string[] = JSON.parse(pinnedSelection);
    if (!ids.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const live = watchLive(async () => {
      if (!engineBase) {
        try {
          const records = await loadPages(cursor => post<ExperimentPage>(projectResource + "/runs/query",
            { ids, archive: "all", limit: 100, cursor }, signal), Infinity);
          if (signal.aborted) return;
          setPinnedRuns(records.items.map(row => ({ ...row, project: projectKey, entity })));
          const valid = new Set(records.items.map(row => row.id));
          const target = new URL(location.href);
          const selected = target.searchParams.getAll("run");
          if (selected.some(id => ids.includes(id) && !valid.has(id))) {
            target.searchParams.delete("run");
            target.searchParams.set("selection", "custom");
            selected.filter(id => !ids.includes(id) || valid.has(id)).forEach(id => target.searchParams.append("run", id));
            setFeedback("已从绘图范围移除不存在的运行");
            navigate(localHref(target), { replace: true });
          }
          return;
        } catch (cause) {
          if (!signal.aborted) setRunListError((cause as Error).message);
          return false;
        }
      }
      const records = await Promise.allSettled(ids.map(id => api<RunDetailRecord>(`/runs/${encodeURIComponent(id)}`, { signal })));
      if (signal.aborted) return;
      setPinnedRuns(records.flatMap(result => result.status === "fulfilled" &&
        inProject(result.value, entity, projectKey) ? [result.value] : []));
      return records.every(result => result.status === "fulfilled" ||
        (result.reason instanceof ApiError && result.reason.status === 404));
    }, event => event.kind === "run" ? ids.includes(event.id) && event.listChanged :
      event.deleted && event.projects.some(item => inProject(item, entity, projectKey)));
    return () => { live.close(); controller.abort(); };
  }, [pinnedSelection, entity, projectKey, projectResource]);

  async function removeRun(run: Run) {
    if (deletingRun) return;
    setDeletingRun(run.id);
    setError("");
    try {
      await api(`/runs/${encodeURIComponent(run.id)}`, { method: "DELETE" });
      setRuns(previous => previous.filter(item => item.id !== run.id));
      setAllRunIds(previous => previous.filter(id => id !== run.id));
      setPinnedIds(previous => previous.filter(id => id !== run.id));
      const target = new URL(location.href);
      const selected = target.searchParams.getAll("run");
      if (selected.includes(run.id)) {
        target.searchParams.delete("run");
        target.searchParams.set("selection", "custom");
        selected.filter(id => id !== run.id).forEach(id => target.searchParams.append("run", id));
        navigate(localHref(target), { replace: true });
      }
      setFeedback(`已删除运行「${run.name}」`);
    } catch (cause) {
      setError(`删除运行失败：${(cause as Error).message}`);
    } finally {
      setDeletingRun(undefined);
    }
  }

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
  const initialGroup = sections.has("train") ? "train" : orderSectionGroups([], [...sections.keys()])[0];
  const groupOrder = orderSectionGroups(storedGroupOrder, ["train", "val", ...sections.keys()]);
  const filter = metricSearch.trim();
  const { match, error: searchError } = panelSearch(filter);
  function change(panel: VisualPanel) {
    setPanels(previous => {
      const i = previous.findIndex(item => item.id === panel.id);
      return i === -1 ? [...previous, panel] : previous.map(item => item.id === panel.id ? panel : item);
    });
  }
  const visibleGroups = groupOrder.flatMap(group => {
    const members = orderPanels(sections.get(group) ?? [], panelOrder[group]).filter(match);
    return members?.length ? [{ group, panels: members }] : [];
  });
  const panelReorder = usePanelReorder((id, target) => {
    const source = allPanels.get(id);
    const destination = sections.get(target.group);
    if (!source || !destination) return;
    const sourceIds = (sections.get(source.group) ?? []).map(panel => panel.id);
    setPanelOrder(previous => movePanel(previous, source, target, sourceIds, destination.map(panel => panel.id)));
    if (source.group !== target.group) {
      change({ ...source, group: target.group, moved: true });
      if (filter) setSearchOverrides(previous => new Map(previous).set(target.group, true));
      else setGroupOverrides(previous => ({ ...previous, [target.group]: true }));
    }
  });
  const reorder = useSectionReorder(visibleGroups.map(({ group }) => group),
    (from, to) => setGroupOrder(moveSection(groupOrder, from, to)));
  const ordered = visibleGroups.flatMap(group => group.panels);
  const position = ordered.findIndex(panel => panel.id === full);
  const current = ordered[position];
  const defaults: ChartDefaults = { ...defaultSettings, axis, axisField: axisField || undefined, ...smoothing, projectRanges };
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
  const closeFull = useCallback(() => {
    setFull(undefined);
    window.requestAnimationFrame(() => {
      if (metricsScroll.current) metricsScroll.current.scrollTop = priorScroll.current;
      window.scrollTo({ top: priorWindowScroll.current });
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
      priorWindowScroll.current = window.scrollY;
      priorPanel.current = panel.id;
      setFull(panel.id);
      window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>(".fullscreen-close")?.focus({ preventScroll: true }));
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

  const runById = new Map([...pinnedRuns, ...runs].map(run => [run.id, run]));
  const normalizedRunSearch = runSearch.trim();
  const foldedRunSearch = normalizedRunSearch.toLowerCase();
  const pinnedRows = priority.flatMap(id => {
    const run = runById.get(id);
    return run && (run.name.toLowerCase().includes(foldedRunSearch) ||
      id.includes(normalizedRunSearch)) ? [run] : [];
  });
  const sidebarRuns = [...pinnedRows, ...runs.filter(run => !priority.includes(run.id))];
  const canDeleteRun = permissions.can_delete && !embedded;
  const runList = (
    <>
      <div className="run-toolbar">
        <header>
          <div className="run-heading"><h2>运行</h2><span className="run-counter" aria-live="polite">
            {!engineBase && normalizedRunSearch && "匹配 " + (matches?.length ?? "…") + " 条 · "}
            {engineBase ? "已选 " : "绘图 "}{selectedIds.length} 条</span></div>
          <button type="button" className="drawer-close icon-button" title="关闭" aria-label="关闭" onClick={() => drawer.current?.close()}><VisualIcon name="close" /></button>
        </header>
        <label className="search-control">
          <VisualIcon name="search" />
          <input type="search" aria-label="搜索运行" placeholder="搜索运行" value={runSearch} onChange={event => {
            setRuns([]);
            setCursor(null);
            setMatches(undefined);
            setRunSearch(event.target.value);
          }} />
        </label>
        {!engineBase && (normalizedRunSearch || restoreSelection || explicitSelection) &&
          <div className="plot-range">
            {normalizedRunSearch && <button type="button" disabled={!matches?.length} onClick={() => {
              if (!matches?.length) return;
              setRestoreSelection(restoreSelection || workspaceUrl);
              navigate(workspaceRunsHref(url, matches));
            }}>仅显示匹配项</button>}
            {restoreSelection ? <button type="button" onClick={() => {
              navigate(restoreSelection);
              setRestoreSelection("");
            }}>恢复原范围</button> : explicitSelection && <button type="button" onClick={() => {
              const next = new URL(workspaceUrl, location.origin);
              for (const key of ["selection", "run", "hiddenRun"]) next.searchParams.delete(key);
              navigate(localHref(next));
            }}>显示全部</button>}
          </div>}
      </div>
      <div className="run-scroll" role="region" aria-label="运行条目" tabIndex={0}>
        <div className="run-list">
          {sidebarRuns.map(run => {
            const visible = selectedIds.includes(run.id);
            const pinned = pinnedIds.includes(run.id);
            const href = runHref(run.id, workspaceUrl);
            return <div className="run-row" key={run.id}>
              <button className="icon-button run-visibility" type="button" aria-pressed={visible}
                aria-label={`切换曲线显隐 ${run.name}`} title="切换曲线显隐" onClick={() => toggle(run.id)}>
                <VisualIcon name={visible ? "eye" : "eyeOff"} />
              </button>
              <WorkspaceLink className="run-link" href={href} origin={localHref(url)} title={run.name + " · " + run.id} data-run-link={run.id}
                onClick={event => {
                  openedRun.current = { id: run.id, drawerWasOpen: !!drawer.current?.open,
                    metricsTop: metricsScroll.current?.scrollTop ?? 0,
                    runsTop: event.currentTarget.closest(".run-scroll")?.scrollTop ?? 0 };
                  drawer.current?.close();
                }}>
                <span className="run-dot" aria-hidden="true" style={{ color: runColor(run.id) }} />
                <span className="run-label">{!engineBase && run.name.length > 22 ?
                  <><span>{run.name.slice(0, 10)}…</span><span><bdi>{run.name.slice(-18)}</bdi></span></> : run.name}</span>
              </WorkspaceLink>
              <div className="run-row-actions">
                {canDeleteRun && <RunMenu label={`运行操作：${run.name}`}>
                  <button type="button" disabled={deletingRun !== undefined} onClick={() => void removeRun(run)}>
                    {deletingRun === run.id ? "正在删除…" : "删除"}
                  </button>
                </RunMenu>}
                <button type="button" className="icon-button run-pin" aria-pressed={pinned}
                  aria-label={`固定运行：${run.name}`} title={pinned ? "取消固定" : "固定到顶部"}
                  onClick={() => setPinnedIds(ids => pinned ? ids.filter(id => id !== run.id) : [...ids, run.id])}>
                  <VisualIcon name="pin" />
                </button>
              </div>
            </div>;
          })}
        </div>
        {cursor && <button type="button" className="more-runs quiet-button" onClick={() => loadMoreRuns.current?.()}>更多运行</button>}
      </div>
    </>
  );
  const projectDirectory = <WorkspaceLink className="icon-button project-back" href={projectDirectoryHref}
    aria-label="返回项目目录" title="返回项目目录"><VisualIcon name="back" /></WorkspaceLink>;
  const projectIdentity = <div>
    <h2>{project?.name ?? scope.project}</h2>
    {project?.description && <p title={project.description}>{project.description}</p>}
  </div>;
  const editProject = project && canEditProject &&
    <button type="button" onClick={() => setEditingProject(true)}>编辑项目</button>;
  const reportActions = <>
    {!!alerts.rules.length && <button onClick={() => { alerts.clearNotice(); setModal({ kind: "alerts" }); }}>告警</button>}
    <button onClick={() => setModal({ kind: "report" })}>报告</button>
  </>;
  const mobileRuns = <button ref={drawerTrigger} className="mobile-control quiet-button" aria-haspopup="dialog" aria-controls="run-drawer" aria-expanded={drawerOpen} onClick={() => {
    drawer.current?.showModal();
    setDrawerOpen(true);
  }}>运行</button>;
  return (
    <>
      <div className="workspace" data-workspace="project" data-panel-scope="" {...panelReorder.scope}>
        <aside className="desktop-runs" aria-label="运行列表">{runList}</aside>
        <main className="metrics-workspace">
          {current ? <div className="toolbar fullscreen-toolbar">
            <button type="button" onClick={closeFull}>返回工作台</button>
            <div>
              <button type="button" disabled={position <= 0} onClick={() => setFull(ordered[position - 1].id)}>上一张</button>
              <button type="button" disabled={position >= ordered.length - 1} onClick={() => setFull(ordered[position + 1].id)}>下一张</button>
              <button type="button" className="icon-button fullscreen-close" aria-label="关闭全屏" title="关闭全屏"
                onClick={closeFull}><VisualIcon name="close" size={20} /></button>
            </div>
          </div> : <div className="toolbar project-toolbar">
            <div className="project-context">{projectDirectory}{projectIdentity}{mobileRuns}</div>
            <label className="search-control metric-search">
              <VisualIcon name="search" />
              <input type="search" aria-label="搜索面板" value={metricSearch} placeholder="搜索面板，支持 /正则/"
                maxLength={200} aria-invalid={!!searchError} onChange={event => {
                setMetricSearch(event.target.value);
                setSearchOverrides(new Map());
              }} />
            </label>
            <button type="button" className="icon-button" aria-label="工作台图表设置" title="工作台图表设置"
              onClick={() => setModal({ kind: "defaults" })}><VisualIcon name={engineBase ? "settings" : "adjustments"} /></button>
            <RunMenu label="工作台操作">
              {editProject}
              {reportActions}
              {embedded && workspaceControl}
            </RunMenu>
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
                    data-drop-edge={reorder.drop?.id === group ? reorder.drop.edge : undefined}
                    data-panel-drop-group={panelReorder.drop?.group === group && !panelReorder.drop.id || undefined}>
                    <SectionHeading title={group} count={panels.length} expanded={open}
                      grip={reorder.grip(group)} controls={controls} onToggle={() => {
                        if (filter) setSearchOverrides(current => new Map(current).set(group, !open));
                        else setGroupOverrides(current => ({...current, [group]: !open}));
                      }} />
                    {open && <div className="chart-grid section-panel-grid panel-grid" data-panel-columns={columns}
                      style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>{visible.map(panel =>
                      <ProjectPanel key={panel.id} panel={panel} runs={runsFor(panel)} sources={sourcesFor(panel)} {...panelProps}
                        grip={panelReorder.grip(panel.id, group, visible.map(item => item.id))}
                        dropEdge={panelReorder.drop?.id === panel.id ? (panelReorder.drop.after ? "after" : "before") : undefined} />)}</div>}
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
      {modal?.kind === "defaults" && <ChartDefaultsDialog defaults={defaults} metrics={axisMetrics} onClose={close}
        onApply={(nextAxis, field, nextSmoothing, nextRanges) => {
          setAxis(nextAxis); setAxisField(field ?? ""); setSmoothing(nextSmoothing); setProjectRanges(nextRanges);
        }} />}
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
        metrics={metrics} axisMetrics={axisMetrics} onClose={close} onApply={panel => { change(panel); close(); }} />)}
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
      {editingProject && project && canEditProject && <ProjectEditor project={project} onClose={() => setEditingProject(false)}
        onSave={saved => { setProject(saved); setEditingProject(false); }} />}
    </>
  );
}

function inProject(item: ProjectKey, entity: string, project: string) {
  return sameProject(item, { entity, project });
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
  const view = projectView(url.searchParams);
  const tabParam = url.searchParams.get("tab");
  const tab = runTabs.find(([key]) => key === tabParam)?.[0] ?? "charts";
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
  const themeAction = theme === "vallum" ? "切换苍渊" : "切换白垣";
  const workspaceControl = embedded ? <AccountViewButton /> : <button type="button" className="icon-button theme-toggle"
    aria-label={themeAction} title={themeAction} onClick={() => {
    setTheme(theme === "vallum" ? "abyssus" : "vallum");
  }}>
    <VisualIcon name={theme === "vallum" ? "moon" : "sun"} size={20} />
  </button>;
  if (share) return <SharedWorkspace key={share} id={share} />;
  if (legacyComparison || legacyList) {
    return <LegacyDirectoryLink key={path} selection={JSON.stringify(url.searchParams.getAll("run"))} />;
  }
  if (cover) return <StandaloneCover themeControl={workspaceControl} />;
  if (!runId && !scope) return <ProjectDirectory themeControl={workspaceControl} />;
  return <AccountViews scope={scope}>
    {scope && <div key={projectPath(scope)} className="workbench-route" data-embedded={embedded || undefined} hidden={!!runId} inert={!!runId}>
      {!embedded && <header className="workspace-header"><h1><WorkspaceMark />Mina W&amp;B</h1>{workspaceControl}</header>}
      <div className="project-frame">
        <ProjectNavigation url={url} view={view} name={scope.project} />
        {view === "overview" && !runId && <ProjectOverview scope={scope} />}
        {view === "workspace" && <Workspace scope={scope} url={url} workspaceControl={workspaceControl} inactive={!!runId} />}
        {view === "comparison" && (engineBase ? <RunComparison scope={scope} url={url} /> : <RunBrowser scope={scope} url={url} />)}
      </div>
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
