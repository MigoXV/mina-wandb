import { useState } from "react";
import type { ProjectKey } from "./api";
import { VisualIcon } from "./charts/icon";
import { projectDirectoryHref } from "./navigation";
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
    </> : !error && <p className="notice" role="status">正在读取工程概览…</p>}
    {editing && project && canEdit && <ProjectEditor project={project} onClose={() => setEditing(false)}
      onSave={saved => { setProject(saved); setEditing(false); }} />}
  </main>;
}
