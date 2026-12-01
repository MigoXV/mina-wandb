import { useState, type ReactNode } from "react";
import { runColor } from "./charts/colors";
import { WorkspaceLink } from "./workspace-link";

type ComparisonEntry = { id: string; name: string; href?: string; origin?: string; content: ReactNode };

const runsPerPage = 4;

export function VisualComparison({ title, items, panelId, actions, fullscreen, media }: {
  title: string; items: ComparisonEntry[]; panelId: string; actions?: ReactNode; fullscreen?: boolean; media?: boolean;
}) {
  const [page, setPage] = useState(0);
  const lastPage = media ? 0 : Math.max(0, Math.ceil(items.length / runsPerPage) - 1);
  const current = Math.min(page, lastPage);
  const start = current * runsPerPage;
  const shown = media ? items : items.slice(start, start + runsPerPage);
  const scrollable = media && items.length > 1;
  return <article className={"run-visual-card project-visual-panel" + (media ? " media-panel" : "") +
    (fullscreen ? " project-visual-full" : "")} data-panel-id={panelId}>
    <header><h3 title={title}>{title}</h3>{actions}</header>
    {lastPage > 0 && <nav className="visual-run-pages" aria-label="比较运行">
      <span role="status">{start + 1}–{start + shown.length} / {items.length} 条运行</span>
      <button type="button" disabled={!current} onClick={() => setPage(current - 1)}>上一页运行</button>
      <button type="button" disabled={current === lastPage} onClick={() => setPage(current + 1)}>下一页运行</button>
    </nav>}
    <div className={media ? "visual-run-grid visual-media-runs" : "visual-run-grid"} role={scrollable ? "region" : undefined}
      aria-label={scrollable ? `${title} 的运行预览` : undefined} tabIndex={scrollable ? 0 : undefined}>
      {shown.map(item => <section className="visual-run-pane" key={item.id} aria-label={item.name} data-visual-run={item.id}>
        <h4 className="visual-run-name">
          <span className="run-dot" aria-hidden="true" style={{ color: runColor(item.id) }} />
          {item.href ? <WorkspaceLink href={item.href} origin={item.origin}>{item.name}</WorkspaceLink> : item.name}
        </h4>
        {item.content}
      </section>)}
    </div>
  </article>;
}
