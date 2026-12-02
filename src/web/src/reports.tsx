import { engineHref } from "./mount";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { ChartCard } from "./charts/card";
import { defaultSettings, type VisualPanel } from "./charts/model";
import { Modal } from "./dialogs";
import { FrozenVisualCard, FrozenVisualSample } from "./run-visual-card";
import { VisualComparison } from "./visual-comparison";
import { type SavedShare } from "./workspace-state";

import { makeShare, tryCopy, type ReportDraft } from "./report-data";

export function ShareLink({ url, onClose }: { url: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  async function copy() {
    if (await tryCopy(url)) { setCopied(true); return; }
    field.current?.focus();
    field.current?.select();
    try { setCopied(document.execCommand("copy")); }
    catch { setCopied(false); }
  }
  return <Modal title="分享链接" onClose={onClose}>
    <div className="dialog-body">
      <label>链接<input ref={field} readOnly value={url} onFocus={event => event.currentTarget.select()} /></label>
      <div className="share-actions">
        <a className="link-button" href={url} target="_blank" rel="noreferrer">打开分享</a>
        <button type="button" className="primary-button" onClick={() => void copy()}>{copied ? "已复制" : "复制链接"}</button>
      </div>
    </div>
  </Modal>;
}

export function ReportDialog({ report, onChange, onLink, onClose }: {
  report: ReportDraft; onChange: (next: ReportDraft) => void;
  onLink: (url: string) => void; onClose: () => void;
}) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function share() {
    setBusy(true);
    setError("");
    try {
      const runs = [...new Set(report.items.flatMap(item => item.runs))];
      onLink(await makeShare("report", report.title.trim() || "训练指标报告", runs, report.items.map(item => item.panel)));
    } catch (cause) { setError((cause as Error).message); }
    finally { setBusy(false); }
  }
  return <Modal title="报告草稿" onClose={onClose}>
    <div className="dialog-body">
      <label>报告名称<input value={report.title} maxLength={160} onChange={event => onChange({ ...report, title: event.target.value })} /></label>
      {!report.items.length && <p>从面板菜单添加要分享的图表。</p>}
      {report.items.map((item, index) => <section className="analysis-row" key={item.panel.id}>
        <header><strong>{item.panel.options.title || item.panel.metric}</strong>
          <button type="button" onClick={() => onChange({ ...report, items: report.items.filter((_, i) => i !== index) })}>移出报告</button></header>
        <p>{item.runs.length} 个运行</p>
      </section>)}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="primary-button" disabled={!report.items.length || busy} onClick={() => void share()}>
        {busy ? "正在生成…" : "生成分享链接"}
      </button>
    </div>
  </Modal>;
}

export function SharedWorkspace({ id }: { id: string }) {
  const [share, setShare] = useState<SavedShare>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void api<SavedShare>("/shares/" + encodeURIComponent(id), { signal: controller.signal })
      .then(setShare).catch(cause => { if (!controller.signal.aborted) setError((cause as Error).message); });
    return () => controller.abort();
  }, [id]);
  return <>
    <header className="workspace-header"><h1>{share?.title || "训练指标分享"}</h1><a href={engineHref("/")}>返回工作台</a></header>
    <main className="shared-workspace" tabIndex={0}>
      {error && <p role="alert">{error}</p>}
      {!error && !share && <p role="status">正在读取快照…</p>}
      {share && <><p className="notice">固定于 {new Date(share.created_at).toLocaleString("zh-CN")}</p>
        <div className={share.kind === "panel" ? "shared-single" : "chart-grid panel-grid"}>
          {share.panels.map(saved => {
            if (saved.visual) {
              const samples = share.visuals?.filter(item => item.panel_id === saved.id) ?? [];
              const title = saved.options.title || saved.metric;
              if (!saved.visual_sources && samples.length <= 1) return samples.map(item =>
                <FrozenVisualCard key={saved.id + ":" + item.run_id} run={item.run_id} title={title}
                  fullscreen={share.kind === "panel"}
                  runLabel={share.runs.find(run => run.id === item.run_id)?.name}
                  share={id} sample={item.sample} definition={item.definition ?? undefined} />);
              return <VisualComparison key={saved.id} panelId={saved.id} title={title} kind={saved.visual} fullscreen={share.kind === "panel"} items={samples.map(item => ({
                id: item.run_id, name: share.runs.find(run => run.id === item.run_id)?.name ?? item.run_id,
                definition: item.definition ?? undefined,
                content: <FrozenVisualSample run={item.run_id} runLabel={share.runs.find(run => run.id === item.run_id)?.name}
                  title={title} share={id} sample={item.sample}
                  definition={item.definition ?? undefined} fullscreen={share.kind === "panel"} showStep />,
              }))} />;
            }
            const panel: VisualPanel = { ...saved, group: "" };
            const active = new Set(saved.run_ids ?? share.runs.map(run => run.id));
            return <ChartCard key={saved.id} panel={panel}
              runs={share.runs.filter(run => active.has(run.id))} defaults={defaultSettings}
              fixed={share.series} fullscreen={share.kind === "panel"} onError={setError} />;
          })}
        </div></>}
    </main>
  </>;
}

