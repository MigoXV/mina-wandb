import { embedded, workspacePermalink } from "./mount";
import { useEffect, useState, type ReactNode } from "react";
import { ApiError, type ProjectKey, type RunDetailRecord } from "./api";
import { readRunCharts, type RunChartsData } from "./chart-catalog";
import { sameProject, watchLive } from "./live";
import { runColor } from "./charts/colors";
import { VisualIcon } from "./charts/icon";
import { WorkspaceMark } from "./charts/logo";
import { navigate, projectHref, projectScope as scopeFromQuery, runHref, type RunTab } from "./navigation";
import { tryCopy } from "./report-data";
import { ShareLink } from "./reports";
import { RunCharts, RunMenu } from "./run-charts";
import { RunLogs } from "./run-logs";
import { WorkspaceLink } from "./workspace-link";
import "./run-detail.css";

const stateLabels = { registered: "等待指标", receiving: "接收中", finished: "已完成", failed: "已失败" };
const configLabels: Record<string, string> = {
  batch: "Batch size", batch_size: "Batch size", device: "设备", epochs: "Epochs", imgsz: "输入尺寸",
  max_epochs: "Max Epochs", max_steps: "Max Steps", optimizer: "优化器",
};
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" });
const numberFormat = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 7, useGrouping: false });

function RunOverview({ run }: { run: RunDetailRecord }) {
  return <div className="run-overview">
    <dl>
      <dt>状态</dt><dd>{stateLabels[run.state]}</dd>
      <dt>登记时间</dt><dd><time dateTime={run.created_at}>{dateFormat.format(new Date(run.created_at))}</time></dd>
      <dt>Run ID</dt><dd>{run.id}</dd>
      <dt>Project</dt><dd><WorkspaceLink href={projectHref(run)}>{run.entity}/{run.project}</WorkspaceLink></dd>
    </dl>
    <h3>配置</h3>
    <ValueList values={run.config ?? {}} labels={configLabels} empty="未记录配置。" />
    <h3>指标摘要</h3>
    <ValueList values={run.summary} empty="尚无指标摘要。" />
  </div>;
}

function ValueList({ values, labels, empty }: {
  values: Record<string, string | number>; labels?: Record<string, string>; empty: string;
}) {
  const keys = Object.keys(values).sort();
  if (!keys.length) return <p className="notice">{empty}</p>;
  return <dl>{keys.map(key => {
    const value = values[key];
    return <div key={key}><dt>{labels && Object.hasOwn(labels, key) ? labels[key] : key}</dt>
      <dd>{typeof value === "number" ? numberFormat.format(value) : value}</dd></div>;
  })}</dl>;
}

export function RunDetail({ id, tab, workspaceHref, origin, workspaceControl, projectScope }: {
  id: string; tab: RunTab; workspaceHref: string; origin?: string; workspaceControl: ReactNode; projectScope?: ProjectKey;
}) {
  const [data, setData] = useState<RunChartsData>();
  const [error, setError] = useState("");
  const [link, setLink] = useState("");
  const [copied, setCopied] = useState(false);
  const entity = projectScope?.entity;
  const project = projectScope?.project;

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
  const backHref = origin?.startsWith("/?") && scopeFromQuery(new URLSearchParams(origin.slice(2)))
    ? origin
    : run ? projectHref(run) : workspaceHref || "/";
  const chartToolbar = tab === "charts" && !!run;
  const copyRun = <button onClick={async () => {
    const url = workspacePermalink(runHref(id, workspaceHref, tab));
    if (await tryCopy(url)) setCopied(true);
    else setLink(url);
  }}>复制 Run 链接</button>;
  const embeddedActions = embedded ? <>
    {chartToolbar && <div className="run-menu-context">
      <strong>{run.name}</strong><span className="status-chip" data-state={run.state}>{stateLabels[run.state]}</span>
    </div>}
    <WorkspaceLink href="/">Projects</WorkspaceLink>
    {run && <WorkspaceLink href={projectHref(run)}>当前 Project</WorkspaceLink>}
    {chartToolbar && <WorkspaceLink href={backHref} back>返回工作台</WorkspaceLink>}
    {workspaceControl}
    {copyRun}
  </> : undefined;
  const tabs = <nav className="run-tabs" aria-label="Run 详情">
          <WorkspaceLink aria-current={tab === "charts" ? "page" : undefined} href={runHref(id, workspaceHref)} origin={origin} replace>Charts</WorkspaceLink>
          <WorkspaceLink aria-current={tab === "overview" ? "page" : undefined} href={runHref(id, workspaceHref, "overview")} origin={origin} replace>Overview</WorkspaceLink>
          <WorkspaceLink aria-current={tab === "logs" ? "page" : undefined} href={runHref(id, workspaceHref, "logs")} origin={origin} replace>Logs</WorkspaceLink>
        </nav>;
  const title = <div className="run-detail-title">
          <WorkspaceLink className="link-button run-back" href={backHref} back aria-label="返回工作台" title="返回工作台">
            <VisualIcon name="move" />{tab !== "charts" && "工作台"}
          </WorkspaceLink>
          <span className="run-dot" aria-hidden="true" style={{ color: runColor(id) }} />
          <h2>{run?.name ?? id}</h2>{run && <span className="status-chip" data-state={run.state}>{stateLabels[run.state]}</span>}
          <div className="run-title-actions"><RunMenu label="运行操作">{embeddedActions ?? copyRun}</RunMenu></div>
        </div>;
  return <>
    {!embedded && <header className="workspace-header run-app-header"><h1><WorkspaceMark />{tab === "charts" ? "Mina W&B" : "训练可视化"}</h1>
      {run && <nav className="run-breadcrumbs" aria-label="运行路径">
        <WorkspaceLink href="/">Projects</WorkspaceLink><span aria-hidden="true">/</span>
        <WorkspaceLink href={projectHref(run)}>{run.entity}/{run.project}</WorkspaceLink>
      </nav>}{chartToolbar && title}{workspaceControl}</header>}
    <main className="run-detail" data-chart-toolbar={chartToolbar} data-embedded={embedded || undefined}>
      {!chartToolbar && <div className="run-detail-header">
        {(tab !== "charts" || !embedded) && title}
        {tabs}
      </div>}
      <div className="run-detail-content" data-tab={tab} role="region" aria-label={tab === "charts" ? "图表内容" : tab === "logs" ? "运行日志" : "运行概览"} tabIndex={0}>
        {error && <p role="alert" className="notice">{error}</p>}
        {!run && !error && <p role="status" className="notice">正在读取 Run…</p>}
        {run && tab === "overview" && <RunOverview run={run} />}
        {run && tab === "logs" && <RunLogs id={id} />}
        {run && <div hidden={tab !== "charts"}><RunCharts navigation={chartToolbar ? tabs : undefined}
          workspaceActions={embeddedActions} run={run} metrics={data.metrics} visuals={data.visuals} /></div>}
      </div>
    </main>
    {link && <ShareLink url={link} onClose={() => setLink("")} />}
    {copied && <div className="workspace-feedback" role="status">已复制 Run 链接<button onClick={() => setCopied(false)}>关闭消息</button></div>}
  </>;
}
