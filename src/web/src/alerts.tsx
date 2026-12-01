import { useState, type FormEvent } from "react";
import { loadSeries, type Run } from "./api";
import { Modal } from "./dialogs";
import { newPanelId } from "./workspace-state";
import type { RawSeries } from "./charts/data";

import type { Operator, Rule } from "./alert-state";

export function AlertDialog({ metric, series, runs, rules, onAdd, onRemove, onClose }: {
  metric?: string; series: RawSeries[]; runs: Run[]; rules: Rule[];
  onAdd: (rule: Rule) => void; onRemove: (id: string) => void; onClose: () => void;
}) {
  const [operator, setOperator] = useState<Operator>("above");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const available = [...new Set([...(metric ? [metric] : []), ...series.map(item => item.metric)])];
  const [source, setSource] = useState(available[0] ?? "");
  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = String(form.get("threshold") || "");
    const threshold = Number(value);
    if (!source || !value || !Number.isFinite(threshold) || !runs.length) {
      setError("请选择运行并填写阈值。");
      return;
    }
    if (rules.length + runs.length > 60) {
      setError("当前浏览器最多保留 60 条告警规则。");
      return;
    }
    const controller = new AbortController();
    setBusy(true);
    try {
      // Read the authoritative offset even when the panel is still loading.
      const latest = await Promise.all(runs.map(run => loadSeries(run.id, source, controller.signal)));
      runs.forEach((run, index) => onAdd({
        id: newPanelId(), runId: run.id, runName: run.name, metric: source,
        threshold, operator, cursor: latest[index].at(-1)?.offset ?? -1, inside: false, events: [],
      }));
      setError("");
    } catch {
      setError("无法读取当前上报位置，请重试。");
    } finally { setBusy(false); }
  }
  return <Modal title={metric ? "指标告警 · " + metric : "指标告警"} onClose={onClose}>
    <div className="dialog-body">
      {metric && <form className="alert-controls" onSubmit={event => void add(event)}>
        <label>原始指标<select value={source} onChange={event => setSource(event.target.value)}>
          {available.map(name => <option key={name}>{name}</option>)}</select></label>
        <label>条件<select value={operator} onChange={event => setOperator(event.target.value as Operator)}>
          <option value="above">大于</option><option value="below">小于</option></select></label>
        <label>阈值<input name="threshold" type="number" step="any" required /></label>
        <p>适用于当前所选的 {runs.length} 个运行。页面重新打开后会补查新上报。</p>
        <button type="submit" className="primary-button" disabled={busy}>新增告警</button>
      </form>}
      {error && <p role="alert">{error}</p>}
      {!rules.length && <p>当前没有告警规则。</p>}
      {rules.map(rule => <section className="analysis-row" key={rule.id}>
        <header><strong>{rule.runName} · {rule.metric} {rule.operator === "above" ? ">" : "<"} {rule.threshold}</strong>
          <button type="button" onClick={() => onRemove(rule.id)}>移除规则</button></header>
        {rule.events.length ? <ul>{[...rule.events].reverse().map(event => <li key={event.offset}>Step {event.step} · {event.value.toPrecision(5)}</li>)}</ul> : <p>等待新上报。</p>}
      </section>)}
    </div>
  </Modal>;
}
