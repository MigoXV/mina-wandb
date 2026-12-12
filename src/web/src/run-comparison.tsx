import { useEffect, useRef, useState } from "react";
import { loadPages, type Page, type ProjectKey, type RunDetailRecord } from "./api";
import { runColor } from "./charts/colors";
import { VisualIcon } from "./charts/icon";
import { Modal } from "./dialogs";
import { sameProject, watchLive } from "./live";
import { navigate, projectDirectoryHref, projectViewHref, runHref, workspaceRunsHref } from "./navigation";
import { readProjectRuns } from "./project-data";
import { runStateLabels } from "./run-fields";
import { WorkspaceLink } from "./workspace-link";
import "./run-comparison.css";

const groups = [["config", "配置"], ["summary", "指标摘要"]] as const;
type ColumnGroup = typeof groups[number][0];
type Column = { group: ColumnGroup; name: string };
type Results = { term: string; page?: Page<RunDetailRecord>; error?: string };

const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });
const valueFormat = new Intl.NumberFormat("zh-CN", { maximumSignificantDigits: 7, useGrouping: false });

function columnKey({ group, name }: Column) {
  return group + ":" + name;
}

function columnNames(runs: RunDetailRecord[], group: ColumnGroup) {
  return [...new Set(runs.flatMap(run => Object.keys(run[group] ?? {})))].sort();
}

function formatValue(value: unknown) {
  if (typeof value === "number") return valueFormat.format(value);
  if (typeof value === "string" || typeof value === "boolean") return String(value);
  return "—";
}

function ComparisonColumns({ columns, runs, onApply, onClose }: {
  columns: Column[]; runs: RunDetailRecord[]; onApply: (columns: Column[]) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(columns);
  const selected = new Set(draft.map(columnKey));
  return <Modal title="选择对比列" onClose={onClose} restoreFocus>
    <form onSubmit={event => { event.preventDefault(); onApply(draft); }}>
      <div className="dialog-body comparison-column-picker">
        {groups.map(([group, title]) => {
          const names = [...new Set([...columnNames(runs, group), ...draft.filter(column => column.group === group).map(column => column.name)])].sort();
          return <fieldset className="settings-axis" key={group}>
            <legend>{title}</legend>
            {names.length ? names.map(name => {
              const column = { group, name };
              const key = columnKey(column);
              return <label key={key}>
                <input type="checkbox" checked={selected.has(key)} onChange={event => {
                  const checked = event.target.checked;
                  setDraft(current => checked ? [...current, column] : current.filter(item => columnKey(item) !== key));
                }} />{name}
              </label>;
            }) : <p>已加载的运行暂无可选字段</p>}
          </fieldset>;
        })}
      </div>
      <footer><button type="button" onClick={onClose}>取消</button><button type="submit" className="primary-button">应用</button></footer>
    </form>
  </Modal>;
}

export function RunComparison({ scope, url }: { scope: ProjectKey; url: URL }) {
  const { entity, project } = scope;
  const [search, setSearch] = useState("");
  const term = search.trim();
  const [results, setResults] = useState<Results>();
  const [checked, setChecked] = useState<string[]>([]);
  const [columns, setColumns] = useState<Column[]>();
  const [showColumns, setShowColumns] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const paging = useRef<{ more: () => void; retry: () => void }>(null);
  const current = results?.term === term ? results : undefined;
  const runs = current?.page?.items ?? [];
  const selected = new Set(checked);
  const tableHref = projectViewHref(url, "comparison");

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let depth = 1;
    let pendingPage = false;
    const live = watchLive(async refresh => {
      if (refresh.kind === "changes") {
        const removed = new Set(refresh.changes.flatMap(event =>
          event.kind === "run" && event.deleted ? [event.id] : []));
        if (removed.size) setChecked(ids => ids.filter(id => !removed.has(id)));
        if (refresh.changes.some(event => event.kind === "projects" && event.deleted)) setChecked([]);
      }
      const requested = depth;
      try {
        const page = await loadPages(cursor => readProjectRuns(signal, entity, project, term, cursor), requested);
        if (signal.aborted) return;
        setResults({ term, page });
        if (page.items.length) setColumns(current => current ?? [
          ...columnNames(page.items, "config").slice(0, 2).map(name => ({ group: "config" as const, name })),
          ...columnNames(page.items, "summary").slice(0, 3).map(name => ({ group: "summary" as const, name })),
        ]);
      } catch (cause) {
        if (signal.aborted) return;
        setResults(current => ({ term, page: current?.term === term ? current.page : undefined, error: (cause as Error).message }));
        return false;
      } finally {
        if (!signal.aborted && requested === depth) {
          pendingPage = false;
          setLoadingMore(false);
        }
      }
    }, event => event.kind === "run" ? (event.listChanged || !!event.deleted) && sameProject(event, { entity, project }) :
      event.deleted && event.projects.some(item => sameProject(item, { entity, project })), 150);
    paging.current = {
      more: () => {
        if (pendingPage) return;
        pendingPage = true;
        depth++;
        setLoadingMore(true);
        live.refresh();
      },
      retry: live.refresh,
    };
    return () => { live.close(); controller.abort(); paging.current = null; };
  }, [entity, project, term]);

  return <main className="run-comparison">
    <div className="comparison-header">
      <div className="project-view-heading">
        <WorkspaceLink className="icon-button project-back" href={projectDirectoryHref}
          aria-label="返回项目目录" title="返回项目目录"><VisualIcon name="back" /></WorkspaceLink>
        <h2>{project} <span>运行对比</span></h2>
      </div>
      <div className="comparison-tools">
        <label className="search-control">
          <VisualIcon name="search" />
          <input type="search" aria-label="搜索运行" placeholder="搜索运行名称或 ID" value={search} maxLength={200}
            onChange={event => {
              if (event.target.value.trim() !== term) setLoadingMore(false);
              setSearch(event.target.value);
            }} />
        </label>
        <button type="button" onClick={() => setShowColumns(true)} disabled={!runs.length && !columns?.length}>
          <VisualIcon name="table" size={16} />列
        </button>
        <span className="comparison-selection" role="status">已选 {checked.length} 项</span>
        {checked.length > 0 && <button type="button" onClick={() => setChecked([])}>清空选择</button>}
        <button type="button" className="primary-button" disabled={checked.length < 2}
          onClick={() => navigate(workspaceRunsHref(url, checked))}>在工作空间对比</button>
      </div>
    </div>
    {current?.error && <div className="comparison-notice" role="alert">
      <p>{current.error}</p><button type="button" onClick={() => paging.current?.retry()}>重试</button>
    </div>}
    <div className="comparison-scroll" role="region" aria-label="运行对比表" tabIndex={0} aria-busy={!current || loadingMore}>
      {runs.length ? <table aria-label="运行配置和指标摘要">
        <thead><tr>
          <th scope="col" className="comparison-frozen">运行名称</th>
          <th scope="col">状态</th>
          <th scope="col" aria-sort="descending">创建时间</th>
          {columns?.map(column => <th key={columnKey(column)} scope="col">
            <span className="comparison-column-group">{column.group === "config" ? "配置" : "指标摘要"}</span>
            <span className="comparison-cell-value" title={column.name}>{column.name}</span>
          </th>)}
        </tr></thead>
        <tbody>{runs.map(run => <tr key={run.id} data-selected={selected.has(run.id) || undefined}>
          <th scope="row" className="comparison-frozen">
            <div className="comparison-run">
              <input type="checkbox" checked={selected.has(run.id)} aria-label={`选择 ${run.name}（${run.id}）`}
                onChange={event => {
                  const checked = event.target.checked;
                  setChecked(ids => checked ? [...ids, run.id] : ids.filter(id => id !== run.id));
                }} />
              <span className="run-dot" aria-hidden="true" style={{ color: runColor(run.id) }} />
              <WorkspaceLink href={runHref(run.id, tableHref)} origin={tableHref} title={`${run.name}（${run.id}）`}>{run.name}</WorkspaceLink>
            </div>
          </th>
          <td><span className="status-chip" data-state={run.state}>{runStateLabels[run.state]}</span></td>
          <td><time dateTime={run.created_at}>{dateFormat.format(new Date(run.created_at))}</time></td>
          {columns?.map(column => {
            const fields = run[column.group];
            const value = formatValue(fields && Object.hasOwn(fields, column.name) ? fields[column.name] : undefined);
            return <td key={columnKey(column)}><span className="comparison-cell-value" title={value}>{value}</span></td>;
          })}
        </tr>)}</tbody>
      </table> : !current?.error && <p className="notice" role="status">{!current ? "正在读取运行…" :
        term ? "没有匹配的运行" : "该工程暂无运行"}</p>}
    </div>
    {runs.length > 0 && <div className="comparison-footer">
      <span>已加载 {runs.length} 条</span>
      {current?.page?.next_cursor && <button type="button" disabled={loadingMore || !!current.error}
        onClick={() => paging.current?.more()}>{loadingMore ? "加载中…" : "加载更多"}</button>}
    </div>}
    {showColumns && <ComparisonColumns columns={columns ?? []} runs={runs} onClose={() => setShowColumns(false)}
      onApply={next => { setColumns(next); setShowColumns(false); }} />}
  </main>;
}
