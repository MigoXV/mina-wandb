import { ProjectPermissions } from "./project-access";
import { embedded, workspacePermalink } from "./mount";
import { useContext, useEffect, useEffectEvent, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { api, type Project } from "./api";
import { VisualIcon } from "./charts/icon";
import { WorkspaceMark } from "./charts/logo";
import { Modal } from "./dialogs";
import { navigate, projectHref, projectPath } from "./navigation";
import { watchLive } from "./live";
import { catalogProjectKey, catalogSearchKey, catalogSortKey, getProjectsByKey, projectSortFields, readCatalogSetting,
  readProjectSort, storeCatalogSetting, useProjectCatalog, useProjectSummary, type ProjectSort } from "./project-catalog";
import { ProjectCreateDrawer } from "./project-create";
import { tryCopy } from "./report-data";
import { ShareLink } from "./reports";
import { WorkspaceLink } from "./workspace-link";
import { usePreference } from "./workspace-state";
import "./project-directory.css";

export function ProjectEditor({ project, onSave, onClose }: {
  project: Project; onSave: (project: Project) => void; onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const metadata = { description: String(form.get("description") ?? "").trim() };
    setError("");
    setBusy(true);
    try {
      onSave(await api<Project>(projectPath(project), {
        method: "PUT", body: JSON.stringify(metadata),
      }));
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }

  return <Modal title="编辑 Project" onClose={onClose}>
    <form className="dialog-body" onSubmit={event => void save(event)}>
      <label>Entity<input name="entity" defaultValue={project.entity} readOnly /></label>
      <label>Project 名称<input name="project" defaultValue={project.project} readOnly /></label>
      <label>说明<textarea name="description" defaultValue={project.description} rows={3} maxLength={2000} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="project-form-actions">
        <button type="button" onClick={onClose}>取消</button>
        <button type="submit" className="primary-button" disabled={busy}>保存</button>
      </div>
    </form>
  </Modal>;
}

const favoriteFilterKey = "mina-wandb:project-only-favorites";
type ProjectDialog = { kind: "create" } | { kind: "edit"; project: Project } | { kind: "link"; url: string } | { kind: "delete"; projects: Project[] };

const numberFormat = new Intl.NumberFormat("zh-CN");
const relativeTime = new Intl.RelativeTimeFormat("zh-CN");
const dateFormat = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" });
const fullTime = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "medium" });
const minuteMs = 60_000;

function projectRunTime(timestamp: string | null, now: number) {
  if (!timestamp) return undefined;
  const date = new Date(timestamp);
  const minutesAgo = Math.floor((now - date.getTime()) / minuteMs);
  if (!Number.isFinite(minutesAgo)) return undefined;

  let label = dateFormat.format(date);
  if (minutesAgo >= -1 && minutesAgo < 1) label = "刚刚";
  else if (minutesAgo >= 1 && minutesAgo < 60) label = relativeTime.format(-minutesAgo, "minute");
  else if (minutesAgo >= 60 && minutesAgo < 24 * 60) label = relativeTime.format(-Math.floor(minutesAgo / 60), "hour");
  return { timestamp, label, exact: fullTime.format(date) };
}

function DirectoryOverview() {
  const { summary, error } = useProjectSummary();
  const counts = summary
    ? `${numberFormat.format(summary.project_count)} 个项目 · ${numberFormat.format(summary.run_count)} 次运行`
    : error ? "暂时无法读取项目概况" : "正在读取项目概况…";
  return <section className="directory-overview" aria-labelledby="directory-overview-title">
    <h1 id="directory-overview-title">训练可视化</h1>
    <p role="status">{counts}</p>
  </section>;
}

export function ProjectDirectory({ themeControl }: { themeControl: ReactNode }) {
  const permissions = useContext(ProjectPermissions);
  const [search, setSearch] = useState(() => readCatalogSetting(catalogSearchKey));
  const [favoritesOnly, setFavoritesOnly] = useState(() => readCatalogSetting(favoriteFilterKey) === "true");
  const [sort, setSort] = useState(() => readProjectSort(readCatalogSetting(catalogSortKey)));
  const [favorites, setFavorites] = usePreference<string[]>("project-favorites", []);
  const [dialog, setDialog] = useState<ProjectDialog>();
  const [feedback, setFeedback] = useState("");
  const [managing, setManaging] = useState(false);
  const [selected, setSelected] = useState<Record<string, Project>>({});
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [now, setNow] = useState(Date.now);
  const term = search.trim();
  const records = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), minuteMs / 2);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (records.current) records.current.scrollTop = 0;
  }, [term, favoritesOnly, sort]);
  const { page, error, loadingMore, more, retry } = useProjectCatalog(term, favoritesOnly ? favorites : null, sort);

  const checkSelectedProjects = useEffectEvent(async (signal: AbortSignal, changed?: Set<string>) => {
    const keys = [...new Set([...Object.keys(selected),
      ...(dialog?.kind === "delete" && !deleting ? dialog.projects.map(catalogProjectKey) : [])])];
    const candidates = changed ? keys.filter(key => changed.has(key)) : keys;
    if (!candidates.length) return;
    try {
      const { items } = await getProjectsByKey(candidates, signal);
      if (signal.aborted) return;
      const existing = new Set(items.map(catalogProjectKey));
      const missing = new Set(candidates.filter(key => !existing.has(key)));
      if (!missing.size) return;
      setSelected(current => Object.fromEntries(Object.entries(current).filter(([key]) => !missing.has(key))));
      setDialog(current => {
        if (current?.kind !== "delete" || deleting) return current;
        const projects = current.projects.filter(project => !missing.has(catalogProjectKey(project)));
        return projects.length ? { ...current, projects } : undefined;
      });
    } catch {
      if (!signal.aborted) return false;
    }
  });

  useEffect(() => {
    const controller = new AbortController();
    const live = watchLive(refresh => checkSelectedProjects(controller.signal, refresh.kind === "changes"
      ? new Set(refresh.changes.flatMap(event => event.kind === "projects" ? event.projects.map(catalogProjectKey) : []))
      : undefined), event => event.kind === "projects" && event.deleted);
    return () => { live.close(); controller.abort(); };
  }, []);

  function updateSearch(value: string) {
    setSearch(value);
    storeCatalogSetting(catalogSearchKey, value);
  }

  function updateSort(next: ProjectSort) {
    setSort(next);
    storeCatalogSetting(catalogSortKey, `${next.field}:${next.direction}`);
  }

  function toggleFavorite(key: string) {
    setFavorites(current => current.includes(key) ? current.filter(entry => entry !== key) : [...current, key]);
  }

  async function copy(project: Project) {
    const url = workspacePermalink(projectHref(project));
    if (await tryCopy(url)) setFeedback("Project 链接已复制");
    else setDialog({ kind: "link", url });
  }

  async function remove(projects: Project[]) {
    setDeleting(true);
    setDeleteError("");
    try {
      await api<void>("/projects/delete", { method: "POST", body: JSON.stringify({
        projects: projects.map(({ entity, project }) => ({ entity, project })),
      }) });
      const keys = new Set(projects.map(catalogProjectKey));
      setFavorites(current => current.filter(key => !keys.has(key)));
      setSelected(current => Object.fromEntries(Object.entries(current).filter(([key]) => !keys.has(key))));
      setDialog(undefined);
      setFeedback(`已删除 ${projects.length} 个 Project`);
      retry();
    } catch (cause) { setDeleteError((cause as Error).message); }
    finally { setDeleting(false); }
  }

  const actions = <div className="directory-heading-actions">
    {permissions.can_delete && <button type="button" aria-pressed={managing} onClick={() => { setManaging(!managing); setSelected({}); }}>
      {managing ? "退出管理" : "批量管理"}
    </button>}
    {permissions.can_save && <button type="button" className="primary-button directory-create" onClick={() => setDialog({ kind: "create" })}>
      {embedded ? "新建 Project" : "新建项目"}
    </button>}
  </div>;

  return <>
    {!embedded && <header className="workspace-header directory-app-header">
      <div className="workspace-brand"><WorkspaceMark />Mina W&amp;B</div>{themeControl}
    </header>}
    <div className="directory-shell project-catalog-shell" data-embedded={embedded || undefined}>
      <main className="project-directory">
        <div className="directory-content">
          {embedded ? <div className="directory-heading">
            <h2>项目目录</h2>
            {actions}
          </div> : <DirectoryOverview />}
          <section className="directory-panel" aria-label="Project 目录">
            <div className="directory-search">
              <div className="catalog-filters" aria-label="项目筛选">
                {[{ only: false, label: "全部项目" }, { only: true, label: "仅收藏" }].map(({ only, label }) => (
                  <button key={label} type="button" aria-pressed={favoritesOnly === only} onClick={() => {
                    setFavoritesOnly(only);
                    storeCatalogSetting(favoriteFilterKey, String(only));
                  }}>{label}</button>
                ))}
                <select className="catalog-sort" aria-label="项目排序" value={`${sort.field}:${sort.direction}`}
                  onChange={event => updateSort(readProjectSort(event.target.value))}>
                  <option value="last_run_at:desc">最近运行 · 从新到旧</option>
                  <option value="last_run_at:asc">最近运行 · 从旧到新</option>
                  <option value="name:asc">项目名称 · A–Z</option>
                  <option value="name:desc">项目名称 · Z–A</option>
                  <option value="run_count:desc">运行数 · 从多到少</option>
                  <option value="run_count:asc">运行数 · 从少到多</option>
                </select>
              </div>
              <label className="search-control"><VisualIcon name="search" />
                <input type="search" aria-label={embedded ? "搜索 Project" : "搜索项目"} placeholder={embedded ? "搜索 Project" : "搜索项目"} maxLength={200}
                  value={search} onChange={event => updateSearch(event.target.value)} />
              </label>
              {!embedded && actions}
            </div>
            {managing && <div className="directory-management">
              <label><input type="checkbox" checked={!!page?.items.length && page.items.every(item => !!selected[catalogProjectKey(item)])}
                onChange={event => setSelected(current => {
                  const next = { ...current };
                  page?.items.forEach(item => { const key = catalogProjectKey(item); if (event.target.checked) next[key] = item; else delete next[key]; });
                  return next;
                })} />全选已加载的 Projects</label>
              <span>已选 {Object.keys(selected).length} 项</span>
              <button type="button" disabled={!Object.keys(selected).length} onClick={() => {
                setDeleteError(""); setDialog({ kind: "delete", projects: Object.values(selected) });
              }}>删除所选</button>
            </div>}
            <div ref={embedded ? records : undefined} className="catalog-records" role={embedded ? "region" : undefined}
              aria-label={embedded ? "项目记录" : undefined} tabIndex={embedded ? 0 : undefined}>
            <table className="directory-table" aria-label="Projects">
              <thead><tr>{managing && <th scope="col" className="directory-select"><span className="sr-only">选择</span></th>}
                {projectSortFields.map(([field, label], index) => {
                  const active = sort.field === field;
                  const direction = active ? (sort.direction === "asc" ? "desc" : "asc") : field === "name" ? "asc" : "desc";
                  const order = active ? (sort.direction === "asc" ? "ascending" : "descending") : undefined;
                  const name = field === "name" && embedded ? "Project" : label;
                  return <th key={field} scope="col" aria-label={name} aria-sort={order}
                    className={["directory-name", "directory-count", "directory-date"][index]}>
                    <button type="button" className="catalog-sort-heading" onClick={() => updateSort({ field, direction })}>
                      {name}{active && <VisualIcon name="chevron" size={14} />}
                    </button>
                  </th>;
                })}
                <th scope="col" className="directory-actions-heading"><span className="sr-only">操作</span></th></tr></thead>
              <tbody>{page?.items.map(project => {
                const key = catalogProjectKey(project);
                return <ProjectRow key={key} project={project} now={now} favorite={favorites.includes(key)} onFavorite={() => toggleFavorite(key)}
                  managing={managing} selected={!!selected[key]} onSelect={checked => setSelected(current => {
                    const next = { ...current }; if (checked) next[key] = project; else delete next[key]; return next;
                  })} onDelete={() => { setDeleteError(""); setDialog({ kind: "delete", projects: [project] }); }}
                  onEdit={() => setDialog({ kind: "edit", project })} onCopy={() => void copy(project)} />;
              })}</tbody>
            </table>
            {error && <div className="directory-message"><p role="alert">{error}</p>
              <button type="button" onClick={retry}>重试</button></div>}
            {!page && !error && <p className="directory-message" role="status">正在读取 Projects…</p>}
            {page && !page.items.length && !error && <div className="directory-message">
              <p role="status">{term ? "没有匹配的 Project" : favoritesOnly ? "暂无收藏的 Project" : "暂无 Project"}</p>
              {term && <button type="button" onClick={() => updateSearch("")}>清空搜索</button>}
            </div>}
            </div>
            {page?.next_cursor && !error && <div className="directory-footer">
              <button type="button" disabled={loadingMore} onClick={() => void more()}>{loadingMore ? "正在加载…" : "更多 Projects"}</button>
            </div>}
          </section>
        </div>
      </main>
    </div>
    {feedback && <div className="workspace-feedback" role="status">{feedback}
      <button type="button" onClick={() => setFeedback("")}>关闭消息</button></div>}
    {dialog?.kind === "create" && <ProjectCreateDrawer entities={page?.items.map(project => project.entity) ?? []}
      onClose={() => setDialog(undefined)} onSave={project => navigate(projectHref(project))} />}
    {dialog?.kind === "edit" && <ProjectEditor project={dialog.project} onClose={() => setDialog(undefined)}
      onSave={() => { retry(); setDialog(undefined); }} />}
    {dialog?.kind === "link" && <ShareLink url={dialog.url} onClose={() => setDialog(undefined)} />}
    {dialog?.kind === "delete" && <Modal title="删除 Projects" onClose={() => { if (!deleting) setDialog(undefined); }}>
      <div className="dialog-body">
        <p>确定删除以下 {dialog.projects.length} 个 Project？其全部 runs、历史记录和指标也将被永久删除，此操作无法撤销。</p>
        <ul className="directory-delete-list">{dialog.projects.map(project => <li key={catalogProjectKey(project)}>{project.name}（{catalogProjectKey(project)}，{project.run_count} runs）</li>)}</ul>
        <p>正在写入的训练可能重新创建 Project；已生成的分享快照不会被删除。</p>
        {deleteError && <p role="alert">删除失败：{deleteError}</p>}
        <div className="project-form-actions"><button type="button" disabled={deleting} onClick={() => setDialog(undefined)}>取消</button>
          <button type="button" className="primary-button" disabled={deleting} onClick={() => void remove(dialog.projects)}>{deleting ? "正在删除…" : "确认删除"}</button></div>
      </div>
    </Modal>}
  </>;
}

function ProjectRow({ project, now, favorite, onFavorite, onEdit, onCopy, managing, selected, onSelect, onDelete }: {
  project: Project; now: number; favorite: boolean; onFavorite: () => void; onEdit: () => void; onCopy: () => void;
  managing: boolean; selected: boolean; onSelect: (checked: boolean) => void; onDelete: () => void;
}) {
  const permissions = useContext(ProjectPermissions);
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const recent = projectRunTime(project.last_run_at, now);
  const date = recent ? <time dateTime={recent.timestamp} title={recent.exact}>{recent.label}</time> : "—";
  const projectKey = catalogProjectKey(project);
  const title = recent ? `${projectKey} · 最近运行 ${recent.exact}` : projectKey;
  return <tr>
    {managing && <td className="directory-select"><input type="checkbox" aria-label={`选择 ${project.name}`} checked={selected} onChange={event => onSelect(event.target.checked)} /></td>}
    <th scope="row">
      <WorkspaceLink className="directory-project-link" href={projectHref(project)} title={title}>{project.name}</WorkspaceLink>
      {!embedded && <small className="catalog-mobile-meta">
        <span>{project.entity}</span><span>{project.run_count} 次运行</span><span>{date}</span>
      </small>}
    </th>
    <td className="directory-count">{project.run_count}</td>
    <td className="directory-date">{date}</td>
    <td className="directory-actions">
      <div>
        <button type="button" className="icon-button directory-favorite" aria-pressed={favorite}
          aria-label={`收藏 ${project.name}`} title={favorite ? "取消收藏" : "收藏"} onClick={onFavorite}>
          <VisualIcon name="star" />
        </button>
        <button type="button" className="icon-button directory-menu-trigger" popoverTarget={menuId}
          aria-label={`${project.name} 的操作`} title="更多操作" onClick={event => {
            const popup = menu.current;
            if (!popup) return;
            const anchor = event.currentTarget.getBoundingClientRect();
            popup.style.right = Math.max(8, innerWidth - anchor.right) + "px";
            popup.style.top = Math.max(8, anchor.bottom + 145 <= innerHeight ? anchor.bottom + 4 : anchor.top - 140) + "px";
          }}><VisualIcon name="more" /></button>
        <div ref={menu} id={menuId} popover="auto" className="directory-menu" aria-label="Project 操作"
          onToggle={event => { if (event.newState === "open") menu.current?.querySelector("button")?.focus(); }}>
          {permissions.can_save && <button type="button" onClick={() => { menu.current?.hidePopover(); onEdit(); }}><VisualIcon name="edit" />编辑 Project</button>}
          <button type="button" onClick={() => { menu.current?.hidePopover(); onCopy(); }}><VisualIcon name="link" />复制链接</button>
          {permissions.can_delete && <button type="button" onClick={() => { menu.current?.hidePopover(); onDelete(); }}>删除 Project</button>}
        </div>
      </div>
    </td>
  </tr>;
}
