import { useEffect, useRef, useState } from "react";
import { api, type ProjectKey } from "./api";
import { runColor } from "./charts/colors";
import { VisualIcon } from "./charts/icon";
import { Modal } from "./dialogs";
import { baseLabels, display, emptyView, operators, exportRows, label, matchingIds, measured, post, requestFor, suggested, useCatalog,
  type Catalog, type Page, type RecordRow, type View } from "./experiments";
import { navigate, projectDirectoryHref, projectPath, projectViewHref, runHref, workspaceRunsHref } from "./navigation";
import { RunDifference } from "./run-difference";
import { runStateLabels } from "./run-fields";
import { RunMenu } from "./run-menu";
import { ColumnOptions, FieldOptions, Filters, FormDialog, MetadataFields, MetricOptions } from "./run-options";
import { WorkspaceLink } from "./workspace-link";
import { usePreference } from "./workspace-state";
import "./run-browser.css";

type Props = { scope: ProjectKey; url: URL };
type Dialog = "columns" | "filters" | "group" | "save" | "metric" | "batch" | "difference" | "access" | "export";
type Position = { top: number; left: number; pages: number };
type Saved = { name: string; view: View };
type Session = { view: View; checked: string[]; position: Position; name: string };
const sessions = new Map<string, Session>();
const origin = (): Position => ({ top: 0, left: 0, pages: 1 });

function useResults(path: string, query: string, catalog: Catalog, pages: number, reload: number) {
  const [result, setResult] = useState<{ query: string; page: Page }>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const cache = useRef<{ query: string; page: Page; pages: number; catalog: Catalog }>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      setLoading(true);
      const prev = cache.current;
      const append = prev && prev.catalog === catalog && prev.query === query && prev.pages < pages;
      const read = (cursor?: string) => post<Page>(path + "/runs/query", { ...JSON.parse(query), cursor }, signal);
      const page = append ? { ...prev.page, items: [...prev.page.items] } : await read();
      let loaded = append ? prev.pages : 1;
      while (loaded < pages && page.next_cursor) {
        const next = await read(page.next_cursor);
        page.items.push(...next.items);
        page.next_cursor = next.next_cursor;
        loaded++;
      }
      if (signal.aborted) return;
      cache.current = { page, pages: loaded, query, catalog };
      setResult({ query, page });
      setError("");
    }
    const timer = window.setTimeout(() => {
      load().catch(e => { if (!signal.aborted) setError(e.message); })
        .finally(() => { if (!signal.aborted) setLoading(false); });
    }, 80);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [path, query, pages, catalog, reload]);
  return { page: result?.query === query ? result.page : undefined, error, loading };
}

export function RunBrowser(props: Props) {
  const [token, setToken] = useState("");
  const { catalog, error, reload } = useCatalog(props.scope, token);
  return <main className="run-browser">
    {error && <p className="notice" role="alert">{error} <button onClick={reload}>重试</button></p>}
    {catalog ? <BrowserContent {...props} catalog={catalog} reload={reload} token={token} setToken={setToken} />
      : !error && <p className="notice">正在读取工程字段…</p>}
  </main>;
}

function BrowserContent({ scope, url, catalog, reload, token, setToken }: Props & {
  catalog: Catalog; reload: () => void; token: string; setToken: (t: string) => void;
}) {
  const path = projectPath(scope);
  const tableHref = projectViewHref(url, "comparison");
  const [saved, setSaved] = usePreference<Saved[]>("run-views" + path, []);
  const [defaultName, setDefaultName] = usePreference("run-default" + path, "");
  const [initial] = useState(() => sessions.get(path) ?? { view: saved.find(v => v.name === defaultName)?.view ?? emptyView,
    checked: [], position: origin(), name: defaultName });
  const [name, setName] = useState(initial.name);
  const [view, setView] = useState(initial.view);
  const [checked, setChecked] = useState<string[]>(initial.checked);
  const [pages, setPages] = useState(initial.position.pages);
  const [dialog, setDialog] = useState<Dialog>();
  const [editing, setEditing] = useState<RecordRow>();
  const [detail, setDetail] = useState<RecordRow>();
  const [action, setAction] = useState("tag");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [refresh, setRefresh] = useState(0);
  const position = useRef({ ...initial.position });
  const [scrollTop, setScrollTop] = useState(initial.position.top);
  const [viewport, setViewport] = useState(900);
  const [mobile, setMobile] = useState(() => matchMedia("(max-width: 740px)").matches);
  const scroll = useRef<HTMLDivElement>(null);
  const { settings, can_manage: manage } = catalog;
  const headers: HeadersInit = token ? { Authorization: "Bearer " + token } : {};
  const fields = (view.fields ?? suggested(catalog)).slice().sort((a,b) =>
    Number(view.pins.includes(b)) - Number(view.pins.includes(a)));
  const request = requestFor(view, fields);
  const { page, error, loading } = useResults(path, JSON.stringify(request), catalog, pages, refresh);
  const rows = page?.items ?? [];
  const selected = new Set(checked);
  const unseen = checked.length - rows.filter(r => selected.has(r.id)).length;
  const close = () => setDialog(undefined);
  const metricField = fields.find(f => f.startsWith("best:")) ?? fields.find(f => /^(last|summary):/.test(f));
  const rowHeight = mobile ? 68 : 44;
  const width = (k: string) => view.widths[k] ?? (k === "name" ? 348 : k === "state" ? 105 :
    k.endsWith("_at") ? 170 : Math.max(132, label(k).length * 7 + 47));
  const pinned = (k: string) => k === "name" ? { left: 0 } : view.pins.includes(k) ?
    { left: width("name") + fields.slice(0, fields.indexOf(k)).reduce((n, f) => n + width(f), 0) } : {};
  const eligible = checked.length >= 2 && checked.length <= 50;
  const checkedKey = JSON.stringify(checked);

  useEffect(() => {
    sessions.set(path, { view, checked, position: position.current, name });
  }, [view, checked, path, name]);
  useEffect(() => {
    const el = scroll.current;
    if (!el) return;
    const resize = new ResizeObserver(() => {
      if (el.clientHeight) setViewport(el.clientHeight);
      setMobile(matchMedia("(max-width: 740px)").matches);
    });
    resize.observe(el);
    return () => resize.disconnect();
  }, []);
  useEffect(() => {
    const el = scroll.current;
    if (!el || !page || !el.clientHeight) return;
    el.scrollTo(position.current.left, position.current.top);
  }, [page]);
  useEffect(() => {
    const ids: string[] = JSON.parse(checkedKey);
    if (!ids.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(() => {
      matchingIds(path, { ids, archive: "all" }, signal).then(existing => {
        if (signal.aborted || existing.length === ids.length) return;
        const valid = new Set(existing);
        setChecked(ids.filter(id => valid.has(id)));
        setMessage("已移除不存在的运行，请核对剩余选择。");
        setDialog(undefined);
      }).catch(e => { if (!signal.aborted) setMessage(e.message); });
    }, 200);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [checkedKey, catalog, path]);

  function apply(patch: Partial<View>, selectedName = name) {
    setView({ ...view, ...patch });
    setName(selectedName);
    if (!patch.widths || Object.keys(patch).length > 1) {
      position.current = origin();
      setPages(1);
      setScrollTop(0);
      scroll.current?.scrollTo(0, 0);
    }
  }
  function toggle(ids: string[], add: boolean) {
    const next = new Set(checked);
    ids.forEach(id => add ? next.add(id) : next.delete(id));
    setChecked([...next]);
  }
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    try { await task(); } catch (cause) { setMessage((cause as Error).message); }
    finally { setBusy(false); }
  }
  function plot() {
    navigate(workspaceRunsHref(url, checked), { origin: tableHref });
  }
  function sort(key: string, multi: boolean) {
    const prev = view.sort.find(s => s.field === key);
    const rest = multi ? view.sort.filter(s => s.field !== key) : [];
    if (rest.length >= 5) return setMessage("最多同时使用 5 个排序字段");
    apply({ sort: prev?.desc ? rest : [...rest, { field: key, desc: !!prev }] });
  }
  const groupMap = new Map(page?.groups.map(g => [JSON.stringify(g.value), g]));
  const lines: (RecordRow | { group: Page["groups"][number] })[] = [];
  for (const [i, row] of rows.entries()) {
    if (view.group) {
      const key = JSON.stringify(row[view.group]);
      const group = groupMap.get(key);
      if (group && (!i || JSON.stringify(rows[i-1][view.group]) !== key)) lines.push({ group });
    }
    lines.push(row);
  }
  const from = Math.max(0, Math.floor(scrollTop / rowHeight) - 8);
  const to = Math.min(lines.length, from + Math.ceil(viewport / rowHeight) + 18);
  const options = { catalog, view, apply, close };
  const allLoaded = !!rows.length && rows.every(r => selected.has(r.id));
  const firstVisible = lines.slice(Math.floor(scrollTop / rowHeight)).find((line): line is RecordRow => "id" in line);
  const pageStart = firstVisible ? Math.floor(rows.indexOf(firstVisible) / 30) * 30 : 0;
  function header(k: string) {
    const index = view.sort.findIndex(s => s.field === k);
    const direction = index >= 0 ? view.sort[index].desc ? "descending" : "ascending" : "none";
    const changeWidth = (size: number) => apply({ widths: { ...view.widths, [k]: Math.min(700, Math.max(95, size)) } });
    return <th key={k} className={k === "name" || view.pins.includes(k) ? "sticky-col" : ""} style={{ ...pinned(k), width: width(k) }}
      aria-sort={direction} onDragOver={e => e.preventDefault()} onDrop={e => {
        e.preventDefault();
        const dragged = e.dataTransfer.getData("application/x-run-field");
        if (!dragged || k === "name" || !fields.includes(dragged)) return;
        const next = fields.filter(f => f !== dragged);
        next.splice(fields.indexOf(k), 0, dragged);
        apply({ fields: next });
      }}>
      <div className="run-heading-cell">
        {k === "name" && <input type="checkbox" aria-label="选择已加载的运行" checked={allLoaded}
          onChange={() => toggle(rows.map(r => r.id), !allLoaded)} />}
        <button onClick={e => sort(k, e.shiftKey)} title={label(k) + " · Shift 点击多列排序"}
          draggable={k !== "name"} onDragStart={e => { e.dataTransfer.setData("application/x-run-field", k); }}>
          {k === "name" ? "运行名称 / ID" : label(k)}
          {index >= 0 ? (view.sort[index].desc ? " ↓" : " ↑") + (view.sort.length > 1 ? index+1 : "") :
            measured(k, settings) && settings.direction !== "none" ? (settings.direction === "min" ? " ↓" : " ↑") : ""}
        </button>
        <span role="separator" aria-label={"调整列宽 " + label(k)} aria-orientation="vertical" tabIndex={0}
          aria-valuenow={width(k)} aria-valuemin={95} aria-valuemax={700}
          onKeyDown={e => { if (["ArrowLeft","ArrowRight"].includes(e.key)) changeWidth(width(k) + (e.key === "ArrowLeft" ? -16 : 16)); }}
          onPointerDown={e => {
            const start = e.clientX, size = width(k), target = e.currentTarget;
            target.setPointerCapture(e.pointerId);
            target.onpointermove = ev => changeWidth(size + ev.clientX - start);
            target.onlostpointercapture = () => { target.onpointermove = null; };
          }} />
      </div>
    </th>;
  }

  function renderRow(row: RecordRow) {
    const href = runHref(row.id, tableHref);
    const short = row.name.length > 30 ? row.name.slice(0, mobile ? 5 : 9) + "…" + row.name.slice(mobile ? -15 : -17) : row.name;
    const first = <div className="run-identity">
      <input type="checkbox" aria-label={"选择 " + row.id} checked={selected.has(row.id)}
        onChange={e => toggle([row.id], e.target.checked)} />
      <span className="run-dot" style={{ color: runColor(row.id) }} />
      <WorkspaceLink href={href} origin={tableHref} title={row.name + " · " + row.id} aria-label={row.name + " · " + row.id}>
        <span>{width("name") > 500 && !mobile ? row.name : short}</span><small>{row.id}{mobile && " · " + runStateLabels[row.state]}</small>
      </WorkspaceLink>
    </div>;
    const menu = <RunMenu label={"运行操作 " + row.id}>
      <button onClick={() => setDetail(row)}>查看全部字段</button>
      {manage && <button onClick={() => setEditing(row)}>编辑运行</button>}
      <button onClick={() => navigate(workspaceRunsHref(url, [row.id]))}>在工作台查看</button>
    </RunMenu>;
    const value = (k: string) => row.pending && /^(last|min|max|best|step|count|mean):/.test(k)
      ? "统计中…" : display(k, row[k], settings);
    return <tr key={row.id} data-selected={selected.has(row.id) || undefined} data-run={row.id}>
      <th scope="row" className="sticky-col" style={{ left: 0 }}>{first}</th>
      {mobile ? <td>{metricField ? value(metricField) : value("created_at")}</td> : fields.map(k =>
        <td key={k} className={view.pins.includes(k) ? "sticky-col" : ""} style={pinned(k)}>
          {k === "state" ? <span className="status-chip" data-state={row.state}>{value(k)}</span> :
            <span title={String(row[k] ?? "未上报")}>{value(k)}</span>}
        </td>)}
      <td>{menu}</td>
    </tr>;
  }
  const colSpan = mobile ? 3 : fields.length + 2;
  const spacer = (count: number) => count > 0 && <tr aria-hidden="true"><td colSpan={colSpan}
    style={{ height: count * rowHeight, border: 0, padding: 0 }} /></tr>;
  const activeFilter = view.filters.length || view.archive !== "active";
  const diffTools = checked.length > 0 && <>
    <button className="quiet-button" onClick={() => setChecked([])}>清除选择</button>
    {manage && <button onClick={() => { setAction("tag"); setDialog("batch"); }}>批量操作</button>}
    <button onClick={plot} disabled={checked.length > 50}>在工作台查看</button>
    <button className="primary-button" disabled={!eligible} onClick={() => setDialog("difference")}>比较差异</button>
  </>;
  return <>
    <div className="rb-header">
      <div className="project-view-heading">
        <WorkspaceLink className="icon-button project-back" href={projectDirectoryHref} aria-label="返回项目目录"><VisualIcon name="back" /></WorkspaceLink>
        <h2>{scope.project} <span>/ 运行</span></h2>
      </div>
      <select aria-label="运行视图" value={name} onChange={e => {
        const next = saved.find(s => s.name === e.target.value);
        apply({ ...emptyView, fields: undefined, ...next?.view }, e.target.value);
      }}>
        <option value="">默认视图</option>{saved.map(s => <option key={s.name} value={s.name}>{s.name}{s.name === defaultName && " ★"}</option>)}
      </select>
      <button onClick={() => setDialog("save")}>保存视图</button>
    </div>
    <div className="rb-tools">
      <label className="search-control"><VisualIcon name="search" />
        <input type="search" maxLength={200} aria-label="搜索运行" value={view.search} placeholder="搜索运行名称或 ID"
          onChange={e => apply({ search: e.target.value })} /></label>
      <button aria-pressed={!!activeFilter} onClick={() => setDialog("filters")}>筛选{view.filters.length ? " · " + view.filters.length : ""}</button>
      <button aria-pressed={!!view.group} onClick={() => setDialog("group")}>分组</button>
      <button onClick={() => setDialog("columns")}>列设置</button>
      {manage ? <button onClick={() => setDialog("metric")}>主指标</button> :
        <button onClick={() => setDialog("access")} title="使用管理凭据">只读</button>}
      <button className="rb-export" onClick={() => setDialog("export")}><VisualIcon name="download" size={16} />导出</button>
      <RunMenu label="表格操作">
        {rows.length > 0 && <button onClick={() => toggle(rows.slice(pageStart, pageStart + 30).map(row => row.id), true)}>
          选择本页（{pageStart + 1}–{Math.min(rows.length, pageStart + 30)}）</button>}
        <button onClick={() => apply({ ...emptyView, fields: undefined }, "")}>恢复默认表格</button>
        <button onClick={() => apply({ sort: [] })}>清除排序</button>
        {token && <button onClick={() => setToken("")}>退出管理</button>}
      </RunMenu>
    </div>
    {(activeFilter || view.group || view.sort.length > 0) && <div className="rb-chips">
      {view.archive !== "active" && <button onClick={() => apply({ archive: "active" })}>{view.archive === "all" ? "含归档" : "已归档"} ×</button>}
      {view.filters.map((f,i) => <button key={i} onClick={() => apply({ filters: view.filters.filter((_,j) => j !== i) })}>
        {label(f.field)} {operators[f.op]} {display(f.field, f.value, settings)} ×</button>)}
      {view.group && <button onClick={() => apply({ group: "", aggregate: "" })}>分组 · {label(view.group)} ×</button>}
      {view.sort.map(s => <button key={s.field} onClick={() => apply({ sort: view.sort.filter(t => s.field !== t.field) })}>
        {label(s.field)} {s.desc ? "↓" : "↑"} ×</button>)}
    </div>}
    <div className="rb-selection"><span aria-live="polite">{page ? page.matched + " / " + page.total + " 条" : "查询中…"}
      {checked.length > 0 && " 已选 " + checked.length + (unseen ? "（列表外 " + unseen + "）" : "")}</span>
      {page && page.matched > 0 && <button className="quiet-button" disabled={busy}
        onClick={() => perform(async () => setChecked(await matchingIds(path, request)))}>全选匹配项</button>}
      <span className="rb-fill" />{diffTools}
    </div>
    {checked.length > 50 && <p className="notice">比较与工作台一次最多选择 50 条。批量管理和导出可继续使用。</p>}
    {catalog.pending > 0 && <p className="notice">正在补算 {catalog.pending} 条运行的历史指标。</p>}
    {message && <p className="notice" role="status">{message} <button onClick={() => setMessage("")}>关闭</button></p>}
    {error && <p className="notice" role="alert">{error} <button onClick={() => setRefresh(r => r+1)}>重试</button></p>}
    <div className="rb-scroll" ref={scroll} onScroll={e => {
      const el = e.currentTarget;
      if (!page || !el.clientHeight) return;
      position.current.top = el.scrollTop;
      position.current.left = el.scrollLeft;
      setScrollTop(el.scrollTop);
    }}>
      <table className="rb-table" aria-label="实验运行" style={{ width: mobile ? "100%" :
        fields.reduce((n,k) => n + width(k), width("name") + 64) }}>
        <thead><tr>{mobile ? <><th style={{ width: "60%" }}>运行名称 / ID</th>
          <th><button onClick={() => sort(metricField ?? "created_at", false)}>{metricField?.startsWith("best:") ? "最佳 " : ""}
            {metricField?.split("/").pop()?.split(":").pop() ?? "创建时间"}</button></th></> :
          ["name", ...fields].map(k => header(k))}<th style={{ width: mobile ? 42 : 64 }}>操作</th></tr></thead>
        <tbody>{spacer(from)}
          {lines.slice(from,to).map(line => "id" in line ? renderRow(line) :
            <tr key={"group:" + JSON.stringify(line.group.value)} className="rb-group"><th colSpan={colSpan}>
              {label(view.group)} {display(view.group, line.group.value, settings)} · {line.group.size} 条
              {view.aggregate && " " + label(view.aggregate) + " 平均 " + display(view.aggregate, line.group.mean, settings)}
            </th></tr>)}
          {spacer(lines.length - to)}
        </tbody>
      </table>
      {!rows.length && !error && <p className="notice">{!page ? "正在读取运行…" : catalog.total ? "没有匹配的运行" : "该工程暂无运行"}</p>}
    </div>
    <div className="rb-footer"><span>已加载 {rows.length} / {page?.matched ?? "…"} 条</span>
      {page?.next_cursor && <button disabled={loading} onClick={() => {
        position.current.pages = pages + 1;
        setPages(pages+1);
      }}>{loading ? "加载中…" : "加载更多"}</button>}
    </div>
    {dialog === "columns" && <ColumnOptions {...options} fields={fields} />}
    {dialog === "filters" && <Filters {...options} />}
    {dialog === "group" && <FormDialog title="分组" close={close} submit={data => {
      apply({ group: String(data.get("group")), aggregate: String(data.get("aggregate")) });
    }}>
      <label>分组字段<select name="group" defaultValue={view.group}>
        <option value="">不分组</option><FieldOptions catalog={catalog} /></select></label>
      <label>统计平均值<select name="aggregate" defaultValue={view.aggregate || metricField}>
        <option value="">只显示数量</option><FieldOptions numeric catalog={catalog} /></select></label>
      <small>多标签按完整标签组合分组，统计覆盖全部匹配运行。</small>
    </FormDialog>}
    {dialog === "save" && <FormDialog title="保存视图" action="保存" close={close} submit={data => {
      const next = String(data.get("name")).trim();
      if (!next) throw new Error("请输入视图名称");
      if (saved.some(v => v.name === next) && next !== name) throw new Error("视图名称已存在");
      setSaved([...saved.filter(s => s.name !== next), { name: next, view }]);
      setName(next);
      if (data.has("default")) setDefaultName(next);
      else if (defaultName === next) setDefaultName("");
    }}>
      <label>视图名称<input name="name" maxLength={60} required defaultValue={name} /></label>
      <label className="rb-check"><input type="checkbox" name="default" defaultChecked={!!name && name === defaultName} />设为默认视图</label>
      <small>保存到当前浏览器，包含搜索、筛选、分组、排序和列设置。</small>
      {name && <button type="button" onClick={() => {
        setSaved(saved.filter(s => s.name !== name));
        if (defaultName === name) setDefaultName("");
        setName("");
        close();
      }}>删除当前视图</button>}
    </FormDialog>}
    {dialog === "access" && <FormDialog title="管理权限" action="验证" close={close} submit={async data => {
      const key = String(data.get("token"));
      const access = await api<Catalog>(path + "/run-fields", { headers: { Authorization: "Bearer " + key } });
      if (!access.can_manage) throw new Error("管理凭据无效");
      setToken(key);
    }}>
      <label>管理凭据<input autoComplete="off" name="token" type="password" required /></label>
      <small>凭据只在当前运行页面内存中使用，请使用可信连接。</small>
    </FormDialog>}
    {dialog === "metric" && manage && <MetricOptions close={close} catalog={catalog} save={async metric => {
      await api(path + "/metric-settings", { method: "PUT", headers, body: JSON.stringify(metric) });
      const valid = (f: string) => !/^(step|best):/.test(f) || (metric.direction !== "none" && f.slice(5) === metric.primary);
      apply({ fields: undefined, sort: view.sort.filter(s => valid(s.field)), filters: view.filters.filter(c => valid(c.field)),
        group: valid(view.group) ? view.group : "", aggregate: valid(view.aggregate) ? view.aggregate : "" });
      reload();
    }} />}
    {dialog === "batch" && manage && <FormDialog title={"批量操作 · " + checked.length + " 条"} action="确认" close={close}
      submit={async data => {
        await post(path + "/runs/batch", { ids: checked, action, tag: data.get("tag") }, undefined, headers);
        setChecked([]);
        reload();
      }}>
      <select value={action} aria-label="批量操作类型" onChange={e => setAction(e.target.value)}>
        <option value="tag">添加标签</option><option value="untag">移除标签</option>
        <option value="archive">归档</option><option value="restore">恢复</option></select>
      {["tag", "untag"].includes(action) && <label>标签<input name="tag" maxLength={64} required /></label>}
      {unseen > 0 && <p>包括当前列表外的 {unseen} 条已选运行。</p>}
      <small>归档只改变运行列表的默认范围，保留训练记录与已有工作台链接。</small>
    </FormDialog>}
    {dialog === "export" && <FormDialog title="导出运行" action="导出 CSV" close={close} submit={async data => {
      const selectedOnly = data.get("scope") === "checked";
      await exportRows(path, selectedOnly ? { ...request, archive: "all", filters: [], search: "", ids: checked } : request);
    }}>
      <select name="scope" aria-label="导出范围" defaultValue={checked.length ? "checked" : "all"}>
        <option value="all">全部匹配运行（{page?.matched}）</option>
        <option value="checked" disabled={!checked.length}>勾选运行（{checked.length}）</option>
      </select><small>导出当前显示列、运行名称和 ID。指标保持原始数值。</small>
    </FormDialog>}
    {dialog === "difference" && eligible && <RunDifference ids={checked} path={path} catalog={catalog} close={close} plot={plot} />}
    {editing && manage && <FormDialog title="编辑运行" close={() => setEditing(undefined)} action="保存" submit={async data => {
      const fields = { ...Object.fromEntries(data), tags: String(data.get("tags")).split(/[,，]/).map(t => t.trim()).filter(Boolean) };
      await api("/runs/" + encodeURIComponent(editing.id) + "/metadata", { method: "PATCH", headers, body: JSON.stringify(fields) });
      reload();
    }}><MetadataFields row={editing} /></FormDialog>}
    {detail && <AllFields path={path} catalog={catalog} row={detail} close={() => setDetail(undefined)} />}
  </>;
}

function AllFields({ row, path, catalog, close }: { row: RecordRow; path: string; catalog: Catalog; close: () => void }) {
  const [record, setRecord] = useState(row);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const result = { ...row };
      for (let i = 0; i < catalog.fields.length; i += 48) {
        const fields = catalog.fields.slice(i, i+48).map(f => f.key);
        const page = await post<Page>(path + "/runs/query", { ids: [row.id], archive: "all", fields }, signal);
        if (!page.items.length) throw new Error("运行已删除");
        Object.assign(result, page.items[0]);
      }
      if (!signal.aborted) setRecord(result);
    }
    read().catch(e => { if (!signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [catalog, path, row]);
  return <Modal title={"运行字段 · " + row.id} onClose={close} restoreFocus>
    {error && <p role="alert">{error}</p>}
    <dl className="rb-detail">{[...Object.keys(baseLabels), ...catalog.fields.map(f => f.key)].map(k =>
      <div key={k}><dt>{label(k)}</dt><dd>{display(k, record[k], catalog.settings)}</dd></div>)}</dl>
  </Modal>;
}
