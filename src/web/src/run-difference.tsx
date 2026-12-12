import { useEffect, useState } from "react";
import { Modal } from "./dialogs";
import { display, label, measured, post, saveFile, type Catalog, type Difference, type Value } from "./experiments";
import { runColor } from "./charts/colors";

function cell(value: string) {
  const safe = /^[\s]*[+\-=@]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function RunDifference({ ids, catalog, path, close, plot }: {
  ids: string[]; catalog: Catalog; path: string; close: () => void; plot: () => void;
}) {
  const [baseline, setBaseline] = useState(ids[0]);
  const [only, setOnly] = useState(false);
  const [data, setData] = useState<Difference>();
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const metric = catalog.settings;
  const body = JSON.stringify({ ids, baseline });
  useEffect(() => {
    const controller = new AbortController();
    post<Difference>(path + "/runs/compare", JSON.parse(body), controller.signal)
      .then(result => { if (!controller.signal.aborted) { setData(result); setError(""); } })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => controller.abort();
  }, [path, body, catalog]);
  const current = data?.baseline === baseline ? data : undefined;
  const score = (key: string) => key === "name" ? -6 : key === "last:" + metric.primary ? -5 :
    key === "best:" + metric.primary ? -4 : key.startsWith("step:") ? -3 : measured(key, metric) ? -1 :
    /^(config|extra):/.test(key) ? 0 : 1;
  const rows = current?.rows.filter(r => (!only || r.different) && label(r.key).toLowerCase().includes(search.toLowerCase()))
    .sort((a, b) => score(a.key) - score(b.key)) ?? [];
  const format = (key: string, v: Value) => display(key, v, metric);
  const delta = (key: string, d: number | null, i: number) =>
    ids[i] === baseline || d == null ? "" : display(key, d, metric, true);
  function download() {
    const csv = [["字段", ...ids.flatMap(id => [id, "差值 vs " + baseline])],
      ...rows.map(r => [label(r.key), ...r.values.flatMap((v, i) => [format(r.key, v), delta(r.key, r.deltas[i], i)])])];
    saveFile(new Blob(["\ufeff" + csv.map(r => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }), "comparison.csv");
  }
  return <Modal title="比较差异" onClose={close} className="difference-modal" restoreFocus>
    <div className="difference-tools">
      <label>基线 <select value={baseline} onChange={e => setBaseline(e.target.value)}>
        {ids.map(id => <option key={id}>{id}</option>)}</select></label>
      <label><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> 只看差异</label>
      <input type="search" placeholder="搜索字段" value={search} onChange={e => setSearch(e.target.value)} />
      <button onClick={download} disabled={!rows.length}>导出对比</button>
      <button className="primary-button" onClick={plot}>在工作台查看</button>
    </div>
    <p>差值按当前运行减去基线计算。请核对评估集与指标口径。{current?.pending && " 正在补算历史指标。"}</p>
    {error ? <p role="alert">{error}</p> : !current ? <p>正在比较…</p> : !rows.length ? <p>没有符合条件的字段</p> :
      <div className="difference-scroll"><table>
        <thead><tr><th>字段</th>{ids.map(id => <th key={id}><span className="run-dot" style={{ color: runColor(id) }} />
          {id}{baseline === id && " · 基线"}</th>)}</tr></thead>
        <tbody>{rows.map(r => <tr key={r.key}>
          <th>{label(r.key)}</th>
          {r.values.map((v, i) => {
            const d = r.deltas[i];
            const better = d != null && d !== 0 && measured(r.key, metric) && metric.direction !== "none"
              && (metric.direction === "min" ? d < 0 : d > 0);
            return <td key={ids[i]} data-better={better || undefined} title={v == null ? "未上报" : String(v)}>
              {format(r.key, v)}<small>{delta(r.key, d, i)}{better && " · 优于基线"}</small></td>;
          })}
        </tr>)}</tbody>
      </table></div>}
  </Modal>;
}
