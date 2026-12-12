import { embedded, engineBase, workspacePermalink } from "./mount";
import { display, label, post, useCatalog, type Metric, type Page } from "./experiments";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { ApiError, type ProjectKey, type RunDetailRecord } from "./api";
import { readRunCharts, type RunChartsData } from "./chart-catalog";
import { sameProject, watchLive } from "./live";
import { runColor } from "./charts/colors";
import { VisualIcon } from "./charts/icon";
import { WorkspaceMark } from "./charts/logo";
import { navigate, projectDirectoryHref, projectHref, projectPath, projectScope as scopeFromQuery, projectView, runHref, runTabs, type RunTab } from "./navigation";
import { tryCopy } from "./report-data";
import { ShareLink } from "./reports";
import { RunCharts } from "./run-charts";
import { runStateLabels } from "./run-fields";
import { RunMenu } from "./run-menu";
import { RunLogs } from "./run-logs";
import { RunVisualSample } from "./run-visual-card";
import type { VisualCatalog } from "./run-visual-data";
import { WorkspaceLink } from "./workspace-link";
import "./run-detail.css";

const configLabels: Record<string, string> = {
  batch: "Batch size", batch_size: "Batch size", device: "设备", epochs: "Epochs", imgsz: "输入尺寸",
  max_epochs: "Max Epochs", max_steps: "Max Steps", optimizer: "优化器",
};
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" });
const numberFormat = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 7, useGrouping: false });

function RunModels({ run, visuals }: { run: string; visuals: VisualCatalog }) {
  const models = visuals.items.filter(item => item.kind === "graph");
  if (!models.length) return <p className="notice" role="status">本次运行尚未上报模型结构。</p>;
  return <div className="run-models">
    {models.map(({ key }) => <section key={key} aria-label={key}>
      <h3>{key}</h3>
      <RunVisualSample run={run} name={key} title={key} kind="graph" modelDetail />
    </section>)}
  </div>;
}

function RunOverview({ run }: { run: RunDetailRecord }) {
  return <div className="run-overview">
    <dl>
      <dt>状态</dt><dd>{runStateLabels[run.state]}</dd>
      <dt>登记时间</dt><dd><time dateTime={run.created_at}>{dateFormat.format(new Date(run.created_at))}</time></dd>
      <dt>Run ID</dt><dd>{run.id}</dd>
      <dt>Project</dt><dd><WorkspaceLink href={projectHref(run)}>{run.entity}/{run.project}</WorkspaceLink></dd>
    </dl>
    <h3>配置</h3>
    <ValueList values={run.config ?? {}} labels={configLabels} empty="未记录配置。" />
    {engineBase ? <><h3>指标摘要</h3><ValueList values={run.summary} empty="尚无指标摘要。" /></> :
      <RunStatistics run={run} />}
  </div>;
}

function RunStatistics({ run }: { run: RunDetailRecord }) {
  const { catalog, error } = useCatalog(run);
  const [record, setRecord] = useState<Page["items"][number]>();
  const [problem, setProblem] = useState("");
  const path = projectPath(run);
  const primary = catalog?.settings.primary;
  const fields = catalog?.fields.filter(f => f.key.startsWith("extra:") ||
    (primary && ["last:", "best:", "step:"].some(kind => f.key === kind + primary))).map(f => f.key) ?? [];
  const request = JSON.stringify({ ids: [run.id], fields: fields.slice(0, 48), archive: "all" });
  useEffect(() => {
    if (!catalog) return;
    const controller = new AbortController();
    const { signal } = controller;
    post<Page>(path + "/runs/query", JSON.parse(request), signal).then(result => {
      if (!signal.aborted) { setRecord(result.items[0]); setProblem(""); }
    }).catch(e => { if (!signal.aborted) setProblem(e.message); });
    return () => controller.abort();
  }, [path, request, catalog]);
  return <>
    {(problem || error) && <p role="alert">{problem || error}</p>}
    {record && catalog && <dl>{["tags", "run_group", "job_type", "notes", "reported_at", ...fields].map(k =>
      record[k] != null && String(record[k]) ? <div key={k}><dt>{label(k)}</dt>
        <dd title={String(record[k])}>{display(k, record[k], catalog.settings)}</dd></div> : null)}</dl>}
    <h3>指标摘要 · SDK</h3>
    <ValueList values={run.summary} metric={catalog?.settings} empty="尚无指标摘要。" />
  </>;
}

function ValueList({ values, labels, empty, metric }: {
  values: Record<string, string | number>; labels?: Record<string, string>; empty: string; metric?: Metric;
}) {
  const keys = Object.keys(values).sort();
  if (!keys.length) return <p className="notice">{empty}</p>;
  return <dl>{keys.map(key => {
    const value = values[key];
    return <div key={key}><dt>{labels && Object.hasOwn(labels, key) ? labels[key] : key}</dt>
      <dd title={String(value)}>{metric && key === metric.primary ? display("summary:" + key, value, metric) :
        typeof value === "number" ? numberFormat.format(value) : value}</dd></div>;
  })}</dl>;
}

export function RunDetail({ id, tab, workspaceHref, origin, workspaceControl, projectScope }: {
  id: string; tab: RunTab; workspaceHref: string; origin?: string; workspaceControl: ReactNode; projectScope?: ProjectKey;
}) {
  const [data, setData] = useState<RunChartsData>();
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const [chartSettingsOpen, setChartSettingsOpen] = useState(false);
  const entity = projectScope?.entity;
  const project = projectScope?.project;

  useLayoutEffect(() => {
    window.scrollTo(0, 0);
  }, [id, tab]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let scope: ProjectKey | undefined;
    const live = watchLive(async () => {
      try {
        const catalog = await readRunCharts(id, signal, entity && project ? {entity, project} : undefined);
        if (signal.aborted) return;
        const { run } = catalog;
        scope = { entity: run.entity, project: run.project };
        if (embedded && !entity) {
          // Direct Run links restore Project context once the run is loaded.
          const query = new URLSearchParams({entity: run.entity, project: run.project});
          const tab = new URLSearchParams(location.search).get("tab");
          if (tab) query.set("tab", tab);
          navigate("/runs/" + encodeURIComponent(id) + "?" + query, {replace: true, origin: history.state?.workspaceOrigin});
          return;
        }
        setData(catalog);
        setError("");
      } catch (cause) {
        if (signal.aborted) return;
        const missing = cause instanceof ApiError && cause.status === 404;
        if (missing) setData(undefined);
        setError((cause as Error).message);
        return missing;
      }
    }, event => event.kind === "run" ? event.id === id :
      event.deleted && event.projects.some(project => !scope || sameProject(project, scope)));
    return () => { live.close(); controller.abort(); };
  }, [id, entity, project]);

  const run = data?.run;
  const runProject = run ?? projectScope;
  const backHref = origin?.startsWith("/?") && scopeFromQuery(new URLSearchParams(origin.slice(2)))
    ? origin
    : workspaceHref || (run ? projectHref(run) : projectDirectoryHref);
  const backLabel = projectView(new URL(backHref, location.origin).searchParams) === "comparison" ? "返回运行列表" :
    projectView(new URL(backHref, location.origin).searchParams) === "overview" ? "返回工程概览" : "返回工作台";
  const copyRun = <button onClick={async () => {
    const url = workspacePermalink(runHref(id, workspaceHref, tab));
    if (await tryCopy(url)) setCopied(true);
    else setLink(url);
  }}>复制 Run 链接</button>;
  const actions = <>
    {embedded && <WorkspaceLink href={projectDirectoryHref}>Projects</WorkspaceLink>}
    {runProject && <WorkspaceLink href={projectHref(runProject)}>打开项目工作台</WorkspaceLink>}
    {embedded && workspaceControl}
    {copyRun}
  </>;
  const tabs = <nav className="run-tabs" aria-label="运行详情">
    {runTabs.map(([key, label]) =>
      <WorkspaceLink key={key} aria-current={tab === key ? "page" : undefined} href={runHref(id, workspaceHref, key)}
        origin={origin} replace>{label}</WorkspaceLink>)}
  </nav>;
  const title = <div className="run-detail-title">
    <WorkspaceLink className="icon-button run-back" href={backHref} back aria-label={backLabel} title={backLabel}>
      <VisualIcon name="back" />
    </WorkspaceLink>
    <span className="run-dot" aria-hidden="true" style={{ color: runColor(id) }} />
    <h2 title={run?.name}>{run?.name ?? id}</h2>
    {run && <span className="status-chip" data-state={run.state}>{runStateLabels[run.state]}</span>}
    <div className="run-title-actions">
      {run && <button type="button" className="icon-button" aria-label="运行图表设置" title="运行图表设置"
        onClick={() => setChartSettingsOpen(true)}><VisualIcon name={engineBase ? "settings" : "adjustments"} /></button>}
      <RunMenu label="运行操作">{actions}</RunMenu>
    </div>
  </div>;
  return <>
    {!embedded && <header className="workspace-header"><h1><WorkspaceMark />Mina W&amp;B</h1>{workspaceControl}</header>}
    <main className="run-detail" data-embedded={embedded || undefined}>
      <div className="run-detail-header">
        {title}
        {tabs}
      </div>
      <div className="run-detail-content" data-tab={tab} role="region"
        aria-label={tab === "charts" ? "图表内容" : `运行${runTabs.find(([key]) => key === tab)?.[1]}`} tabIndex={0}>
        {error && <p role="alert" className="notice">{error}</p>}
        {!run && !error && <p role="status" className="notice">正在读取 Run…</p>}
        {run && tab === "overview" && <RunOverview run={run} />}
        {run && tab === "model" && <RunModels run={run.id} visuals={data.visuals} />}
        {run && tab === "logs" && <RunLogs id={run.id} />}
        {run && <RunCharts run={run} metrics={data.metrics} visuals={data.visuals} visible={tab === "charts"}
          defaultsOpen={chartSettingsOpen} onDefaultsClose={() => setChartSettingsOpen(false)} />}
      </div>
    </main>
    {link && <ShareLink url={link} onClose={() => setLink("")} />}
    {copied && <div className="workspace-feedback" role="status">已复制 Run 链接<button onClick={() => setCopied(false)}>关闭消息</button></div>}
  </>;
}
