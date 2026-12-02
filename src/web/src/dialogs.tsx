import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import type { Run } from "./api";
import { makeMetric, panelRuns, usePanelData, type RawSeries } from "./charts/data";
import { parseExpression } from "./charts/expression";
import { VisualIcon } from "./charts/icon";
import { panelTitle, type ChartSettings, type PanelOptions, type VisualPanel } from "./charts/model";
import { MetricPanel } from "./charts/panel";

export function Modal({ title, children, onClose, className = "", closeDisabled, initialFocus, captureEscape }: {
  title: string; children: ReactNode; onClose: () => void; className?: string; closeDisabled?: boolean; captureEscape?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    dialog?.showModal();
    initialFocus?.current?.focus();
    return () => {
      dialog?.close();
      if (initialFocus && opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [initialFocus]);
  return (
    <dialog ref={ref} aria-label={title} className={`workspace-dialog ${className}`}
      onKeyDown={captureEscape ? event => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (!closeDisabled) onClose();
      } : undefined}
      onCancel={event => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!closeDisabled) onClose();
      }}>
      <header><h2>{title}</h2>
        <button type="button" className="icon-button" aria-label="关闭"
          disabled={closeDisabled} onClick={onClose}><VisualIcon name="close" /></button>
      </header>
      {children}
    </dialog>
  );
}

export function ChartDefaultsDialog({ defaults, onApply, onClose }: {
  defaults: ChartSettings; onApply: (axis: ChartSettings["axis"], smoothing: number) => void; onClose: () => void;
}) {
  return <Modal title="图表设置" onClose={onClose}><form className="dialog-body" onSubmit={event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    onApply(form.get("axis") === "timestamp" ? "timestamp" : "globalStep", Number(form.get("smoothing")));
    onClose();
  }}>
    <label>横轴<select name="axis" defaultValue={defaults.axis}>
      <option value="globalStep">Step</option><option value="timestamp">实际时间</option>
    </select></label>
    <label>平滑<input name="smoothing" type="range" min="0" max=".99" step=".01" defaultValue={defaults.smoothing} /></label>
    <button className="primary-button" type="submit">保存</button>
  </form></Modal>;
}

export function SettingsDialog({ panel, runs, defaults, metrics, onClose, onApply }: {
  panel: VisualPanel; runs: Run[]; defaults: ChartSettings; metrics: string[];
  onClose: () => void; onApply: (panel: VisualPanel) => void;
}) {
  const [draft, setDraft] = useState<PanelOptions>(panel.options);
  const [tab, setTab] = useState<"数据" | "分组" | "显示" | "表达式">("数据");
  const [error, setError] = useState("");
  const edited = { ...panel, options: draft };
  const settings = { ...defaults, ...draft };
  const chosenRuns = panelRuns(runs, settings.maxRuns);
  const { raw, error: readError } = usePanelData(edited, chosenRuns);
  const metric = makeMetric(edited, chosenRuns, raw, settings);
  const update = <K extends keyof PanelOptions>(key: K, value: PanelOptions[K]) => {
    setError("");
    setDraft(current => ({ ...current, [key]: value }));
  };
  const numberField = (label: string, key: "xMin" | "xMax" | "yMin" | "yMax" | "maxRuns") => (
    <label>{label}<input type="number" step={key === "maxRuns" ? 1 : "any"} value={draft[key] ?? ""}
      onChange={event => update(key, event.target.value === "" ? undefined : event.target.valueAsNumber)} /></label>
  );
  function apply() {
    try {
      if (draft.expression?.trim()) parseExpression(draft.expression);
      if (draft.maxRuns !== undefined && (!Number.isInteger(draft.maxRuns) || draft.maxRuns < 1 || draft.maxRuns > 30)) {
        throw new Error("最大运行数须为 1 至 30");
      }
      for (const [min, max] of [[draft.xMin, draft.xMax], [draft.yMin, draft.yMax]]) {
        if ((min !== undefined && !Number.isFinite(min)) || (max !== undefined && !Number.isFinite(max)) ||
            (min !== undefined && max !== undefined && min >= max)) throw new Error("最小值须小于最大值");
      }
      if (draft.logarithmic && [draft.yMin, draft.yMax].some(value => value !== undefined && value <= 0)) {
        throw new Error("对数纵轴范围必须大于零");
      }
      if ((draft.metrics?.length ?? 0) > 12) throw new Error("最多选择 12 项指标");
      onApply({ ...edited, options: { ...draft, expression: draft.expression?.trim() || undefined } });
    } catch (cause) { setError((cause as Error).message); }
  }
  return (
    <Modal title="面板设置" onClose={onClose} className="settings-dialog">
      <div className="settings-layout">
        <div className="settings-preview">
          <MetricPanel panel={edited} metric={metric} settings={settings} fullscreen />
          {readError && <p role="status" className="notice">{readError}</p>}
        </div>
        <div className="settings-options">
          <div className="settings-tabs" aria-label="设置分类">
            {(["数据", "分组", "显示", "表达式"] as const).map(name => (
              <button type="button" aria-pressed={tab === name} key={name} onClick={() => setTab(name)}>{name}</button>
            ))}
          </div>
          <div className="settings-fields">
            {tab === "数据" && <>
              <label>图表标题<input value={draft.title ?? ""} placeholder={panel.metric} maxLength={160} onChange={event => update("title", event.target.value)} /></label>
              <label>横轴<select value={settings.axis} onChange={event => update("axis", event.target.value as ChartSettings["axis"])}>
                <option value="globalStep">Step</option><option value="timestamp">实际时间（毫秒）</option>
              </select></label>
              <div className="field-pair">{numberField("横轴最小值", "xMin")}{numberField("横轴最大值", "xMax")}</div>
              <label>横轴标签<input value={draft.xLabel ?? ""} maxLength={80} onChange={event => update("xLabel", event.target.value)} /></label>
              <label>纵轴指标<select multiple size={Math.min(5, metrics.length || 1)}
                value={draft.metrics?.length ? draft.metrics : [panel.metric]}
                onChange={event => update("metrics", [...event.target.selectedOptions].map(option => option.value))}>
                {[...new Set([panel.metric, ...(draft.metrics ?? []), ...metrics])].map(name => <option key={name}>{name}</option>)}
              </select></label>
              <div className="field-pair">{numberField("纵轴最小值", "yMin")}{numberField("纵轴最大值", "yMax")}</div>
              <label>纵轴标签<input value={draft.yLabel ?? ""} maxLength={80} onChange={event => update("yLabel", event.target.value)} /></label>
              {numberField("最大运行数", "maxRuns")}
            </>}
            {tab === "分组" && <>
              <label>按运行配置分组<select value={draft.groupBy ?? "none"} onChange={event => update("groupBy", event.target.value as ChartSettings["groupBy"])}>
                <option value="none">逐运行</option><option value="project">项目</option>
                <option value="model_name">模型</option><option value="precision">精度</option><option value="strategy">训练策略</option>
              </select></label>
              {draft.groupBy && draft.groupBy !== "none" && <p>按相同横坐标计算各组均值。缺少配置的运行归入「未记录」。</p>}
            </>}
            {tab === "显示" && <>
              <label>图例位置<select value={draft.legend ?? "top"} onChange={event => update("legend", event.target.value as ChartSettings["legend"])}>
                <option value="top">上方</option><option value="bottom">下方</option><option value="left">左侧</option><option value="right">右侧</option><option value="none">隐藏</option>
              </select></label>
              <label>坐标文字<select value={draft.fontSize ?? 10} onChange={event => update("fontSize", Number(event.target.value) as ChartSettings["fontSize"])}>
                <option value="10">小</option><option value="12">中</option><option value="14">大</option>
              </select></label>
              <label>平滑<input type="range" min="0" max=".99" step=".01" value={settings.smoothing} onChange={event => update("smoothing", event.target.valueAsNumber)} /></label>
              <label className="inline-field"><input type="checkbox" checked={settings.raw} onChange={event => update("raw", event.target.checked)} />同时显示原始曲线</label>
              <label className="inline-field"><input type="checkbox" checked={settings.logarithmic} onChange={event => update("logarithmic", event.target.checked)} />纵轴使用对数</label>
            </>}
            {tab === "表达式" && <>
              <label>计算表达式<textarea rows={4} maxLength={400} value={draft.expression ?? ""}
                placeholder={'metric("train_loss_step") * 100'} onChange={event => update("expression", event.target.value)} /></label>
              <p>使用数字、metric("指标名")、括号和四则运算。清空后显示纵轴所选指标。</p>
            </>}
          </div>
        </div>
      </div>
      <footer>
        {error && <p className="settings-error" role="alert">{error}</p>}
        <button type="button" onClick={onClose}>取消</button><button type="button" className="primary-button" onClick={apply}>应用</button>
      </footer>
    </Modal>
  );
}

export function CurveAnalysis({ panel, runs, raw, onClose }: {
  panel: VisualPanel; runs: Run[]; raw: RawSeries[]; onClose: () => void;
}) {
  const rows = raw.filter(series => series.points.length).map(series => {
    const { points } = series;
    const first = points[0].value;
    const last = points.at(-1)!.value;
    const range = points.reduce(([min, max], item) => [Math.min(min, item.value), Math.max(max, item.value)], [first, first]);
    return { ...series, first, last, range };
  });
  const runsById = new Map(runs.map(run => [run.id, run.name]));
  const number = (value: number) => value.toPrecision(5);
  const differences = rows.flatMap((row, i) => {
    const prior = rows.slice(0, i).find(item => item.metric === row.metric);
    if (!prior) return [];
    const earlier = new Map(prior.points.map(point => [point.step, point.value]));
    const pair = [...row.points].reverse().find(point => earlier.has(point.step));
    return pair ? [{
      key: row.run_id + row.metric,
      label: `${runsById.get(row.run_id)} 与 ${runsById.get(prior.run_id)} · ${row.metric} · Step ${pair.step}`,
      difference: pair.value - earlier.get(pair.step)!,
    }] : [];
  });
  return <Modal title={"分析曲线 · " + panelTitle(panel)} onClose={onClose}>
    <div className="dialog-body">
      {!rows.length && <p>当前还没有可分析的原始数据。</p>}
      {rows.map(row => <div className="analysis-row" key={JSON.stringify([row.run_id, row.metric])}>
        <strong>{runsById.get(row.run_id)} · {row.metric}</strong>
        <p>{row.points.length} 点 ｜ 首值 {number(row.first)} ｜ 末值 {number(row.last)} ｜ 变化 {number(row.last - row.first)}</p>
        <p>最小 {number(row.range[0])} ｜ 最大 {number(row.range[1])}</p>
      </div>)}
      {differences.map(row => <p key={row.key}>{row.label}，差值 {number(row.difference)}</p>)}
    </div>
  </Modal>;
}
