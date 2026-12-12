import { useEffect, useState } from "react";
import { engineBase } from "./mount";
import { display, post, useCatalog, type Page, type RecordRow } from "./experiments";
import { runStateLabels } from "./run-fields";
import type { ProjectKey } from "./api";
import { VisualIcon } from "./charts/icon";
import { projectDirectoryHref, projectPath, projectHref, runHref } from "./navigation";
import { useProjectEditAccess, useProjectInfo } from "./project-data";
import { ProjectEditor } from "./projects";
import { WorkspaceLink } from "./workspace-link";

const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" });
const numberFormat = new Intl.NumberFormat("zh-CN");

export function ProjectOverview({ scope }: { scope: ProjectKey }) {
  const { project, error, setProject } = useProjectInfo(scope);
  const canEdit = useProjectEditAccess(scope);
  const [editing, setEditing] = useState(false);
  return <main className="project-overview">
    <div className="project-view-heading">
      <WorkspaceLink className="icon-button project-back" href={projectDirectoryHref}
        aria-label="返回项目目录" title="返回项目目录"><VisualIcon name="back" /></WorkspaceLink>
      <h2>{project?.name ?? scope.project}</h2>
      {project && canEdit && <button type="button" onClick={() => setEditing(true)}>编辑说明</button>}
    </div>
    {error && <p className="notice" role="alert">{error}</p>}
    {project ? <>
      <p className="project-description">{project.description || "暂无工程说明"}</p>
      <dl className="project-facts">
        <dt>所属空间</dt><dd>{project.entity}</dd>
        <dt>创建时间</dt><dd><time dateTime={project.created_at}>{dateFormat.format(new Date(project.created_at))}</time></dd>
        <dt>运行总数</dt><dd>{numberFormat.format(project.run_count)}</dd>
        <dt>最近运行创建时间</dt><dd>{project.last_run_at
          ? <time dateTime={project.last_run_at}>{dateFormat.format(new Date(project.last_run_at))}</time> : "—"}</dd>
      </dl>
      {!engineBase && <Activity scope={scope} />}
    </> : !error && <p className="notice" role="status">正在读取工程概览…</p>}
    {editing && project && canEdit && <ProjectEditor project={project} onClose={() => setEditing(false)}
      onSave={saved => { setProject(saved); setEditing(false); }} />}
  </main>;
}

function Activity({ scope }: { scope: ProjectKey }) {
  const { catalog, error } = useCatalog(scope);
  const [recent, setRecent] = useState<RecordRow[]>([]);
  const [best, setBest] = useState<RecordRow>();
  const [problem, setProblem] = useState("");
  const path = projectPath(scope);
  const origin = projectHref(scope) + "&projectView=overview";
  useEffect(() => {
    if (!catalog) return;
    const controller = new AbortController();
    const { signal } = controller;
    const { primary, direction } = catalog.settings;
    const field = "best:" + primary;
    const read = (body: object) => post<Page>(path + "/runs/query", body, signal);
    Promise.all([
      read({ limit: 6, sort: [{ field: "updated_at", desc: true }, { field: "created_at", desc: true }] }),
      primary && direction !== "none" ? read({ fields: [field], limit: 1,
        filters: [{ field, op: "present" }], sort: [{ field, desc: direction === "max" }] }) : undefined,
    ]).then(([activity, leader]) => {
      if (signal.aborted) return;
      setRecent(activity.items);
      setBest(leader?.items[0]);
      setProblem("");
    }).catch(e => { if (!signal.aborted) setProblem(e.message); });
    return () => controller.abort();
  }, [catalog, path]);
  if (problem || error) return <p role="alert">{problem || error}</p>;
  if (!catalog) return <p>读取统计中…</p>;
  const metric = catalog.settings;
  const field = "best:" + metric.primary;
  return <>
    <dl className="overview-stats">
      <div><dt>运行总数</dt><dd>{catalog.total}</dd></div>
      {Object.entries(runStateLabels).map(([key, text]) => <div key={key}><dt>{text}</dt><dd>{catalog.states[key] ?? 0}</dd></div>)}
    </dl>
    {best && best[field] != null && <div className="overview-best">最佳 {metric.primary}
      <strong>{display(field, best[field], metric)}</strong>
      <WorkspaceLink href={runHref(best.id, origin)} origin={origin}>{best.name} · {best.id}</WorkspaceLink>
    </div>}
    <div className="project-view-heading overview-activity"><h3>最近活动</h3>
      <WorkspaceLink href={projectHref(scope)}>打开工作台</WorkspaceLink>
      <WorkspaceLink href={projectHref(scope) + "&projectView=comparison"}>查看运行</WorkspaceLink>
    </div>
    <div className="activity-list">{recent.map(row =>
      <WorkspaceLink key={row.id} href={runHref(row.id, origin)} origin={origin}>
        <span>{row.name}</span><small>{row.id}</small><span>{runStateLabels[row.state]}</span>
        <time>{dateFormat.format(new Date(String(row.updated_at || row.created_at)))}</time>
      </WorkspaceLink>)}</div>
  </>;
}
