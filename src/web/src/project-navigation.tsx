import { VisualIcon, type VisualIconName } from "./charts/icon";
import { projectViewHref, type ProjectView } from "./navigation";
import { WorkspaceLink } from "./workspace-link";
import "./project-navigation.css";

const entries: readonly [ProjectView, string, VisualIconName][] = [
  ["overview", "工程概览", "info"],
  ["workspace", "工作台", "workspace"],
  ["comparison", "运行", "table"],
];

export function ProjectNavigation({ url, view, name }: { url: URL; view: ProjectView; name: string }) {
  return <nav className="project-navigation" aria-label="工程导航">
    <span className="project-navigation-name" title={name}>{name}</span>
    {entries.map(([id, label, icon]) => <WorkspaceLink key={id} href={projectViewHref(url, id)}
      aria-current={view === id ? "page" : undefined} aria-label={label} data-label={label} className="icon-button">
      <VisualIcon name={icon} size={20} /><span>{label}</span>
    </WorkspaceLink>)}
  </nav>;
}
