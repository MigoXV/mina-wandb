import { useState, type ReactNode } from "react";
import { Modal } from "./dialogs";
import { baseLabels, label, operators, type Catalog, type Condition, type Metric, type RecordRow, type View } from "./experiments";
import { runStateLabels } from "./run-fields";

type Dialog = { close: () => void };
export function FormDialog({ title, close, submit, action = "应用", children }: Dialog & {
  title: string; action?: string; submit: (data: FormData) => Promise<void> | void; children: ReactNode;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return <Modal title={title} onClose={close} closeDisabled={busy} restoreFocus className="experiment-form">
    <form onSubmit={async e => {
      e.preventDefault();
      setBusy(true);
      try { await submit(new FormData(e.currentTarget)); close(); }
      catch (err) { setError((err as Error).message); setBusy(false); }
    }}>
      <div className="dialog-body">{children}
        {error && <p role="alert">{error}</p>}
      </div>
      <footer><button type="button" onClick={close} disabled={busy}>取消</button>
        <button type="submit" disabled={busy} className="primary-button">{action}</button></footer>
    </form>
  </Modal>;
}

type Options = Dialog & { catalog: Catalog; view: View; apply: (patch: Partial<View>) => void };
export function ColumnOptions({ close, catalog, view, apply, fields }: Options & { fields: string[] }) {
  const [keys, setKeys] = useState(fields);
  const [pins, setPins] = useState(view.pins);
  const [search, setSearch] = useState("");
  const all = [...Object.keys(baseLabels).filter(k => k !== "name" && k !== "id"), ...catalog.fields.map(f => f.key)];
  const order = [...keys, ...all.filter(key => !keys.includes(key))];
  return <FormDialog title="列设置" close={close} submit={() => {
    if (keys.length > 48) throw new Error("最多显示 48 列");
    apply({ fields: keys, pins: pins.filter(k => keys.includes(k)) });
  }}>
    <input type="search" placeholder="搜索字段" value={search} onChange={e => setSearch(e.target.value)} />
    <div className="field-list">{order.filter(k => (k + label(k)).toLowerCase().includes(search.toLowerCase())).map(k => {
      const i = keys.indexOf(k);
      const field = catalog.fields.find(f => f.key === k);
      return <div key={k}><label><input type="checkbox" checked={i >= 0}
        onChange={() => setKeys(i < 0 ? [...keys, k] : keys.filter(f => f !== k))} />{label(k)}</label>
        {field && <small title="有数据的运行数">{field.count}/{catalog.total}</small>}
        {i >= 0 && <>
          <button type="button" aria-pressed={pins.includes(k)} onClick={() => setPins(
            pins.includes(k) ? pins.filter(p => p !== k) : [...pins, k])}>{pins.includes(k) ? "取消固定" : "固定"}</button>
          <button type="button" disabled={!i} aria-label={"上移 " + label(k)} onClick={() => {
            const next = [...keys];
            next.splice(i, 1);
            next.splice(i-1, 0, k);
            setKeys(next);
          }}>↑</button>
        </>}
      </div>;
    })}</div>
    <button type="button" onClick={() => { apply({ fields: undefined, widths: {}, pins: [] }); close(); }}>恢复默认列</button>
  </FormDialog>;
}

const initial: Condition = { field: "state", op: "eq", value: "finished" };
export function FieldOptions({ catalog, numeric }: { catalog: Catalog; numeric?: boolean }) {
  return <>{!numeric && Object.keys(baseLabels).map(k => <option value={k} key={k}>{label(k)}</option>)}
    {catalog.fields.filter(f => !numeric || f.numeric).map(f => <option key={f.key} value={f.key}>{label(f.key)}</option>)}</>;
}

export function Filters({ close, catalog, view, apply }: Options) {
  const [rows, setRows] = useState<Condition[]>(view.filters.length ? view.filters : [initial]);
  const change = (i: number, next: Partial<Condition>) => setRows(rows.map((r, j) => i === j ? { ...r, ...next } : r));
  const numeric = (key: string) => key === "archived" || catalog.fields.some(f => f.key === key && f.numeric);
  return <FormDialog title="筛选运行" close={close} action="应用筛选" submit={data => {
    const filters = rows.map(r => {
      if (["present", "missing"].includes(r.op)) return { ...r, value: "" };
      if (r.value === "") throw new Error("请填写完整的筛选条件");
      if (numeric(r.field) && r.op !== "contains") {
        if (!Number.isFinite(Number(r.value))) throw new Error("请输入有效数字");
        return { ...r, value: Number(r.value) };
      }
      return r;
    });
    apply({ filters, logic: data.get("logic") as View["logic"], archive: data.get("archive") as View["archive"] });
  }}>
    <div className="filter-options"><select aria-label="条件组合" name="logic" defaultValue={view.logic}>
      <option value="and">全部条件均满足</option><option value="or">任一条件满足</option></select>
      <select aria-label="归档状态" name="archive" defaultValue={view.archive}><option value="active">未归档</option>
        <option value="archived">仅已归档</option><option value="all">包含已归档</option></select></div>
    {rows.map((r, i) => <div key={i} className="filter-line">
      <select aria-label="筛选字段" value={r.field} onChange={e => {
        const field = e.target.value;
        change(i, field === "state" ? initial : { field, op: field === "tags" ? "tag" : "eq", value: "" });
      }}><FieldOptions catalog={catalog} /></select>
      <select aria-label="条件" value={r.op} onChange={e => change(i, { op: e.target.value })}>
        {Object.entries(operators).filter(([k]) => k !== "tag" || r.field === "tags")
          .map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
      {["missing", "present"].includes(r.op) ? <span /> : r.field === "state" ?
        <select aria-label="运行状态" value={r.value} onChange={e => change(i, { value: e.target.value })}>
          {Object.entries(runStateLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select> :
        <input type={numeric(r.field) ? "number" : "text"} step="any" value={r.value} aria-label="条件值"
          placeholder={r.field.endsWith("_at") ? "ISO 日期" : "原始值"} onChange={e => change(i, { value: e.target.value })} />}
      <button type="button" aria-label="移除条件" onClick={() => setRows(rows.filter((_, j) => j !== i))}>×</button>
    </div>)}
    <small>指标按原始数值筛选，例如 1.5% 输入 0.015。时间使用 ISO 格式。</small>
    <div className="filter-options"><button type="button" disabled={rows.length >= 20}
      onClick={() => setRows([...rows, initial])}>＋ 添加条件</button>
      <button type="button" onClick={() => { apply({ filters: [], archive: "active" }); close(); }}>清除筛选</button></div>
  </FormDialog>;
}

export function MetricOptions({ close, catalog, save }: Dialog & { catalog: Catalog; save: (metric: Metric) => Promise<void> }) {
  const current = catalog.settings;
  const metrics = new Set(catalog.fields.filter(f => /^(last|summary):/.test(f.key)).map(f => f.key.slice(f.key.indexOf(":")+1)));
  if (current.primary) metrics.add(current.primary);
  return <FormDialog title="工程主指标" close={close} action="保存" submit={data => save({
    primary: String(data.get("primary")), unit: data.get("unit") as Metric["unit"],
    direction: data.get("direction") as Metric["direction"], precision: Number(data.get("precision")),
  })}>
    <label>主指标<select name="primary" defaultValue={current.primary}><option value="">未指定</option>
      {[...metrics].map(k => <option key={k}>{k}</option>)}</select></label>
    <label>优化方向<select name="direction" defaultValue={current.direction}>
      <option value="none">未指定</option><option value="min">越小越好 ↓</option><option value="max">越大越好 ↑</option>
    </select></label>
    <label>显示单位<select name="unit" defaultValue={current.unit}>
      <option value="number">原始数值</option><option value="percent">百分比（原始值 × 100）</option></select></label>
    <label>小数位数<input type="number" min={0} max={10} required name="precision" defaultValue={current.precision} /></label>
    <small>影响整个工程的指标展示和排名。最终值取最后上报的原始点，最佳值取未平滑的极值。</small>
  </FormDialog>;
}

export function MetadataFields({ row }: { row: RecordRow }) {
  return <>
    <label>运行名称<input name="name" required maxLength={200} defaultValue={row.name} /></label>
    <label>标签（逗号分隔）<input name="tags" defaultValue={row.tags.join(", ")} /></label>
    <label>实验组<input name="run_group" maxLength={128} defaultValue={String(row.run_group ?? "")} /></label>
    <label>任务类型<input name="job_type" maxLength={128} defaultValue={String(row.job_type ?? "")} /></label>
    <label>备注<textarea name="notes" maxLength={4000} defaultValue={String(row.notes ?? "")} /></label>
    <small>工程可见。请勿填写密钥或私有路径。</small>
  </>;
}
