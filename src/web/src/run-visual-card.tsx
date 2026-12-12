import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useEffectEvent, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { isMediaKind } from "./chart-catalog";
import { VisualIcon } from "./charts/icon";
import { PanelHeading, type PanelGrip } from "./charts/heading";
import { downloadFile, quoteCsv } from "./charts/export";
import { Modal } from "./dialogs";
import { watchLive } from "./live";
import { embedded } from "./mount";
import { PanelLoading } from "./panel-loading";
import { asObject, assetHref, knownTableChart, number, readTable, type TableData, type VisualDefinition, type VisualKind, type VisualPage, type VisualSample } from "./run-visual-data";
import { Histogram, TableChart } from "./run-visual-plots";
import { LocalTableChart } from "./run-local-chart";
import { RunMediaPlayer } from "./run-media-player";
import { localTemplate } from "./run-local-spec";
import { RunMenu } from "./run-menu";
import { readHistogram, tableComparisonPlot, VisualPlotRegistry, VisualPreviewActive, type CartesianPlot } from "./visual-plot-data";
import { VisualPlotContribution } from "./visual-plot-comparison";
import { readUploadedPlot } from "./uploaded-plot-data";

const AdvancedVisual = lazy(() => import("./run-advanced-view"));

type ContentContext = { run: string; runLabel?: string; artifactBase?: string; version: number; share?: string; runControls?: boolean; fullscreen?: boolean; modelDetail?: boolean };

function scopedPath(path: string, artifactBase?: string) {
  return artifactBase && !path.startsWith("wandb-") ? artifactBase + "/" + path : path;
}

function sourcePath(value: Record<string, unknown>, context: ContentContext) {
  const path = typeof value.path === "string" ? scopedPath(value.path, context.artifactBase)
    : typeof value.artifact_path === "string" ? value.artifact_path : "";
  return path ? assetHref(context.run, path, context.share) : "";
}

function caption(value: Record<string, unknown>, fallback: string) {
  return typeof value.caption === "string" && value.caption ? value.caption : fallback;
}

function MediaPreview({ kind, context, value, label, standaloneImage }: {
  kind: VisualKind; context: ContentContext; value: Record<string, unknown>; label: string; standaloneImage?: boolean;
}) {
  const [errorVersion, setErrorVersion] = useState(-1);
  const path = sourcePath(value, context);
  if (!path) return <p className="notice">此样本没有可读取的本地载荷。</p>;
  const failed = errorVersion === context.version;
  const src = errorVersion >= 0 ? path + "&revision=" + context.version : path;
  const onError = () => setErrorVersion(context.version);
  if (failed) return <p className="notice">未收到可播放的载荷，或当前浏览器不支持它的格式。</p>;
  const animation = kind === "video" && typeof value.path === "string" && value.path.toLowerCase().endsWith(".gif");
  if (context.runControls && (kind === "audio" || (kind === "video" && !animation)))
    return <RunMediaPlayer key={src} kind={kind} src={src} label={label} onError={onError} />;
  if (kind === "audio") return <audio controls preload="metadata" src={src} onError={onError} aria-label={label} />;
  if (kind === "video") return animation
    ? <img src={src} alt={label} onError={onError} loading="lazy" />
    : <video controls preload="metadata" src={src} onError={onError} aria-label={label} />;
  if (kind === "html") return <iframe title={label} src={src} sandbox="" loading="lazy" referrerPolicy="no-referrer" />;
  return <AnnotatedImage context={context} value={value} src={src} label={label} onError={onError} standalone={standaloneImage} />;
}

function useVisualJson(context: ContentContext, paths: string[]) {
  const request = JSON.stringify([context.run, paths, context.share ?? null, context.version]);
  const [result, setResult] = useState<{ request: string; value?: unknown; artifactBase?: string; error?: string }>();
  useEffect(() => {
    const [run, paths, share] = JSON.parse(request) as [string, string[], string | null];
    if (!paths.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      for (const path of paths) {
        try {
          const response = await fetch(assetHref(run, path, share ?? undefined), { signal });
          if (!response.ok) continue;
          const value: unknown = await response.json();
          if (signal.aborted) return;
          const artifactBase = path.match(/^wandb-(?:client-)?artifact:\/\/[^/]+/)?.[0];
          setResult({ request, value, artifactBase });
          return;
        } catch { if (signal.aborted) return; }
      }
      if (!signal.aborted) setResult({ request, error: "未收到此样本的可视化载荷。" });
    }
    void read();
    return () => controller.abort();
  }, [request]);
  return result?.request === request ? result : undefined;
}

function AnnotatedImage({ value, context, src, label, onError, standalone }: {
  value: Record<string, unknown>; context: ContentContext; src: string; label: string; onError: () => void; standalone?: boolean;
}) {
  const [showLayers, setShowLayers] = useState(true);
  const [size, setSize] = useState<{ width: number; height: number }>();
  const [originalOpen, setOriginalOpen] = useState(false);
  const [originalFailed, setOriginalFailed] = useState(false);
  const originalButton = useRef<HTMLButtonElement>(null);
  const boxes = Object.values(asObject(value.boxes)).filter(item => Object.keys(asObject(item)).length);
  const masks = Object.values(asObject(value.masks)).flatMap(item => sourcePath(asObject(item), context) || []);
  const paths = boxes.flatMap(item => typeof asObject(item).path === "string" ? scopedPath(String(asObject(item).path), context.artifactBase) : []);
  const hasLayers = masks.length > 0 || paths.length > 0;
  const description = caption(value, "");
  const width = size?.width || number(value.width) || undefined;
  const height = size?.height || number(value.height) || undefined;
  const ratio = width && height ? width / height : 1;
  const frame = <div className="run-image-frame" style={standalone ? {
      "--image-aspect": ratio, "--image-inline-size": width ? width + "px" : "100cqi",
    } as CSSProperties : undefined}>
      <img src={src} alt={label} width={width} height={height} onError={onError} loading="lazy"
        onLoad={event => setSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })} />
      {showLayers && masks.map(path => <img className="run-image-mask" key={path} src={path} alt="" loading="lazy" />)}
      {showLayers && paths.map(path => <BoxOverlay key={path} context={context} path={path} width={width} height={height} />)}
      {standalone && <button ref={originalButton} type="button" className="icon-button image-original"
        title="查看原图" aria-label={`查看原图 ${label}`} aria-haspopup="dialog" onClick={() => {
          setOriginalFailed(false);
          setOriginalOpen(true);
        }}><VisualIcon name="full" size={16} /></button>}
    </div>;
  return <>
    <figure className={standalone ? "run-image run-image-standalone" : "run-image"}>
      {standalone ? <div className="run-image-slot">{frame}</div> : frame}
      {(description || hasLayers) && <figcaption>{description && <span title={description}>{description}</span>}{hasLayers && <label>
        <input type="checkbox" checked={showLayers} onChange={event => setShowLayers(event.target.checked)} />显示标注
      </label>}</figcaption>}
    </figure>
    {originalOpen && <Modal title="查看原图" className="original-image-dialog" captureEscape onClose={() => {
      setOriginalOpen(false);
      requestAnimationFrame(() => originalButton.current?.focus({ preventScroll: true }));
    }}>
      <div className="original-image-content">
        {originalFailed ? <p className="notice" role="alert">原图加载失败。</p>
          : <img src={src} alt={label} onError={() => setOriginalFailed(true)} />}
      </div>
    </Modal>}
  </>;
}

function BoxOverlay({ context, path, width = 1, height = 1 }: {
  context: ContentContext; path: string; width?: number; height?: number;
}) {
  const payload = useVisualJson(context, [path])?.value;
  const data = Array.isArray(payload) ? payload : asObject(payload).box_data;
  if (!Array.isArray(data)) return null;
  return <div className="run-boxes" aria-hidden="true">{data.map((value, index) => {
    const record = asObject(value);
    const pos = asObject(record.position);
    const middle = Array.isArray(pos.middle) ? pos.middle : [];
    const pixel = record.domain === "pixel";
    const pWidth = number(pos.width);
    const pHeight = number(pos.height);
    const x = number(middle[0]);
    const y = number(middle[1]);
    const left = number(pos.minX) ?? (x !== undefined && pWidth !== undefined ? x - pWidth / 2 : undefined);
    const top = number(pos.minY) ?? (y !== undefined && pHeight !== undefined ? y - pHeight / 2 : undefined);
    const right = number(pos.maxX) ?? (left !== undefined && pWidth !== undefined ? left + pWidth : undefined);
    const bottom = number(pos.maxY) ?? (top !== undefined && pHeight !== undefined ? top + pHeight : undefined);
    if (left === undefined || top === undefined || right === undefined || bottom === undefined) return null;
    const sx = 100 / (pixel ? width : 1);
    const sy = 100 / (pixel ? height : 1);
    return <div key={index} className="run-image-box" style={{ left: left * sx + "%", top: top * sy + "%",
      width: (right - left) * sx + "%", height: (bottom - top) * sy + "%" }}>
      <span>{String(record.box_caption ?? record.class_id ?? "")}</span>
    </div>;
  })}</div>;
}

function asMedia(value: unknown, kind: VisualKind) {
  if (Array.isArray(value)) return value.map(asObject);
  const record = asObject(value);
  if (typeof record.path === "string" || typeof record.artifact_path === "string") return [record];
  const nested = record[kind] ?? record[kind + "s"];
  if (Array.isArray(nested)) return nested.map(asObject);
  if (kind === "object3d" && Array.isArray(record.objects)) return record.objects.map(asObject);
  if (Array.isArray(record.filenames)) return record.filenames.flatMap((path, i) => typeof path === "string"
    ? [{ ...record, path: path.startsWith("wandb-") ? undefined : kind === "object3d" && !path.startsWith("media/") ? "media/object3D/" + path : path,
      artifact_path: path.startsWith("wandb-") ? path : undefined, caption: Array.isArray(record.captions) ? record.captions[i] : undefined,
      boxes: Array.isArray(record.all_boxes) ? record.all_boxes[i] : undefined,
      masks: Array.isArray(record.all_masks) ? record.all_masks[i] : undefined }] : []);
  return [];
}

function Cell({ value, context }: { value: unknown; context: ContentContext }) {
  const record = asObject(value);
  const kind = typeof record._type === "string" ? record._type.split("-")[0] : "";
  if (kind === "image" || kind === "audio" || kind === "video" || kind === "html") {
    return <MediaPreview value={record} context={context} kind={kind} label={caption(record, kind)} />;
  }
  if (value == null) return <span aria-label="缺失">—</span>;
  return <>{typeof value === "object" ? JSON.stringify(value) : String(value)}</>;
}

const tablePageSize = 25;
const maxTableRows = 10_000;
type TablePage = TableData & { total: number; next_cursor: number | null };
type TableSource = { context: ContentContext; value: unknown; name: string; title: string; offset: number; step: number };

function fetchSampleTable(run: string, name: string, offset: number, cursor: number, limit: number, signal: AbortSignal) {
  const query = new URLSearchParams({ key: name, offset: String(offset), cursor: String(cursor), limit: String(limit) });
  return api<TablePage>(`/runs/${encodeURIComponent(run)}/visual-table?${query}`, { signal });
}

function useSampleTable(value: unknown, context: ContentContext, name: string, offset: number, index: number, forChart: boolean) {
  const info = asObject(value);
  const { run, version } = context;
  const frozen = !!context.share;
  const [view, setView] = useState<{ index: number; page?: TablePage; error?: string }>();
  useEffect(() => {
    if (frozen) return;
    const controller = new AbortController();
    fetchSampleTable(run, name, offset, index * tablePageSize, forChart ? maxTableRows : tablePageSize, controller.signal)
      .then(page => { if (!controller.signal.aborted) setView({ index, page }); })
      .catch(cause => { if (!controller.signal.aborted) setView(previous => ({ index, page: previous?.page, error: (cause as Error).message })); });
    return () => controller.abort();
  }, [frozen, forChart, index, name, offset, run, version]);
  const snapshot = useMemo(() => readTable(info.snapshot_table), [info.snapshot_table]);
  const paths = frozen && !snapshot ? [info.artifact_path, info.path].filter((item): item is string => typeof item === "string") : [];
  const old = useVisualJson(context, paths);
  const legacy = useMemo(() => readTable(old?.value), [old?.value]);
  const current = view?.index === index ? view : undefined;
  const table = frozen ? snapshot ?? legacy : (forChart ? current : view)?.page;
  return { table, total: view?.page?.total, error: frozen ? old?.error : current?.error,
    pending: !frozen && !current, context: { ...context, artifactBase: old?.artifactBase } };
}

function csvTableCell(value: unknown, context: ContentContext) {
  if (value == null) return quoteCsv(null);
  if (typeof value === "number" || typeof value === "string") return quoteCsv(value);
  const record = asObject(value);
  const kind = typeof record._type === "string" ? record._type.split("-")[0] : "";
  if (kind === "image" || kind === "audio" || kind === "video" || kind === "html") {
    if (typeof record.path === "string") return quoteCsv(scopedPath(record.path, context.artifactBase));
    if (typeof record.artifact_path === "string") return quoteCsv(record.artifact_path);
  }
  return quoteCsv(typeof value === "object" ? JSON.stringify(value) : String(value));
}

function SampleTable({ source, tools }: { source: TableSource; tools?: boolean }) {
  const [index, setIndex] = useState(0);
  const [retry, retryRead] = useState(0);
  const [hidden, setHidden] = useState<number[]>([]);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);
  const frozen = !!source.context.share;
  const { table, total, error, context, pending } = useSampleTable(source.value,
    { ...source.context, version: source.context.version + retry }, source.name, source.offset, index, false);
  if (!table) return error ? <div role="alert"><p>{error}</p>
    {!frozen && <button type="button" onClick={() => retryRead(n => n + 1)}>重试</button>}</div>
    : <PanelLoading label="正在读取表格" />;
  const count = total ?? table.data.length;
  const last = Math.max(0, Math.ceil(count / tablePageSize) - 1);
  const current = Math.min(index, last);
  const rows = frozen ? table.data.slice(current * tablePageSize, (current + 1) * tablePageSize) : table.data;
  const columns = table.columns.flatMap((name, i) => hidden.includes(i) ? [] : [{ name, i }]);

  async function exportRows() {
    if (request.current || !table || !columns.length) return;
    const controller = new AbortController();
    request.current = controller;
    setExporting(true);
    setExportError("");
    try {
      const allRows = frozen ? table.data : [];
      if (!frozen) {
        let cursor: number | null = 0;
        while (cursor !== null) {
          const page = await fetchSampleTable(context.run, source.name, source.offset, cursor, maxTableRows, controller.signal);
          if (page.next_cursor !== null && page.next_cursor <= cursor) throw new Error("表格分页位置无效。");
          allRows.push(...page.data);
          cursor = page.next_cursor;
        }
      }
      if (controller.signal.aborted) return;
      const header = columns.map(({ name }) => quoteCsv(name)).join(",");
      const body = allRows.map(row => columns.map(({ i }) => csvTableCell(row[i], context)).join(","));
      const fileName = `${source.title} · ${context.runLabel ?? context.run} · Step ${source.step}.csv`;
      downloadFile(new Blob(["\ufeff", [header, ...body].join("\r\n")], { type: "text/csv;charset=utf-8" }), fileName);
    } catch (cause) {
      if (!controller.signal.aborted) setExportError((cause as Error).message);
    } finally {
      if (request.current === controller) request.current = null;
      if (!controller.signal.aborted) setExporting(false);
    }
  }

  return <div className="sample-table">
    {tools && <div className="sample-table-toolbar">
      <details className="table-column-options">
        <summary>列</summary>
        <div className="table-column-list" role="group" aria-label="可见列">
          {table.columns.map((column, i) => <label key={i}>
            <input type="checkbox" checked={!hidden.includes(i)} disabled={columns.length === 1 && !hidden.includes(i)}
              onChange={event => {
                const checked = event.target.checked;
                setHidden(current => checked ? current.filter(index => index !== i) : [...current, i]);
              }} />{column}
          </label>)}
          <button type="button" disabled={!hidden.length} onClick={() => setHidden([])}>恢复默认列</button>
        </div>
      </details>
      <button type="button" className="table-export" disabled={exporting || !columns.length} onClick={() => void exportRows()}>
        {exporting ? "正在导出…" : "导出 CSV"}
      </button>
    </div>}
    {exportError && <p className="notice" role="alert">{exportError}</p>}
    <div className="run-table-scroll" role="region" aria-label="表格数据" tabIndex={0}>
      {error ? <div role="alert"><p>{error}</p>
        <button type="button" onClick={() => retryRead(n => n + 1)}>重试</button></div>
        : pending ? <PanelLoading label="正在读取表格" />
        : <table className="run-value-table"><thead><tr>
          {columns.map(({ name, i }) => <th scope="col" key={i}>{name}</th>)}
        </tr></thead><tbody>{rows.map((row, rowIndex) => <tr key={rowIndex}>
          {columns.map(({ i }) => <td key={i}><Cell value={row[i]} context={context} /></td>)}
        </tr>)}</tbody></table>}
    </div>
    <div className="run-visual-controls sample-table-pages">
      <span role="status">{count} 行 · 第 {current + 1} / {last + 1} 页</span>
      {last > 0 && <>
        <button type="button" disabled={pending || current <= 0} onClick={() => setIndex(current - 1)}>上一页</button>
        <button type="button" disabled={pending || current >= last} onClick={() => setIndex(current + 1)}>下一页</button>
      </>}
    </div>
  </div>;
}

type SourceRegistry = { register: (source: TableSource) => () => void; available: boolean; open: () => void };
const visualSources = createContext<SourceRegistry | null>(null);

export function VisualSourceScope({ children, order, selectedRun }: { children: ReactNode; order?: string[]; selectedRun?: string }) {
  const [sources, setSources] = useState(new Map<string, TableSource>());
  const [opened, setOpened] = useState<{ entries: TableSource[]; initial: number }>();
  const register = useCallback((source: TableSource) => {
    const id = source.context.run;
    setSources(current => new Map(current).set(id, source));
    return () => setSources(current => {
      if (current.get(id) !== source) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);
  const entries = order ? order.flatMap(id => sources.get(id) ?? []) : [...sources.values()];
  return <visualSources.Provider value={{ register, available: entries.length > 0,
    open: () => setOpened({ entries, initial: Math.max(0, entries.findIndex(entry => entry.context.run === selectedRun)) }) }}>
    {children}
    {!!opened?.entries.length && <SourceTableDialog sources={opened.entries} initial={opened.initial} onClose={() => setOpened(undefined)} />}
  </visualSources.Provider>;
}

export function VisualSourceAction({ menuLabel }: { menuLabel?: string }) {
  const registry = useContext(visualSources);
  if (!registry?.available) return null;
  const action = <button type="button" onClick={registry.open}>查看源表</button>;
  return menuLabel ? <div className="panel-actions"><RunMenu label={menuLabel}>{action}</RunMenu></div> : action;
}

function SourceTableDialog({ sources, initial, onClose }: { sources: TableSource[]; initial: number; onClose: () => void }) {
  const [index, setIndex] = useState(initial);
  const source = sources[index];
  const runLabel = (entry: TableSource) => {
    const { run, runLabel = run } = entry.context;
    return sources.some(other => other !== entry && (other.context.runLabel ?? other.context.run) === runLabel)
      ? `${runLabel} · ${run.slice(-12)}` : runLabel;
  };
  return <Modal title="查看源表" onClose={onClose} className="visual-source-dialog" captureEscape>
    <div className="dialog-body">
      <div className="visual-source-heading">
        {sources.length > 1 ? <label>运行
          <select value={index} onChange={event => setIndex(Number(event.target.value))}>
            {sources.map((entry, index) =>
              <option key={entry.context.run} value={index}>{runLabel(entry)}</option>)}
          </select>
        </label> : <span>{source.context.runLabel ?? source.context.run}</span>}
        <span>{source.title} · Step {source.step}</span>
      </div>
      <SampleTable key={source.context.run} source={source} tools />
    </div>
  </Modal>;
}

function TableSample({ value, context, definition, name, offset, step, title }: {
  value: unknown; context: ContentContext; definition?: VisualDefinition; name: string; offset: number; step: number; title: string;
}) {
  const known = !!definition && knownTableChart(definition.spec);
  const template = definition && !known ? localTemplate(definition.spec) : undefined;
  if (definition && (known || template)) {
    return <ChartTableSample source={{ value, context, name, offset, step, title }} definition={definition} template={template} />;
  }
  return <SampleTable source={{ value, context, name, offset, step, title }} tools={context.fullscreen} />;
}

function ChartTableSample({ source, definition, template }: {
  source: TableSource; definition: VisualDefinition; template?: ReturnType<typeof localTemplate>;
}) {
  const { value, context, name, offset, step, title } = source;
  const comparing = !!useContext(VisualPlotRegistry);
  const { table, error } = useSampleTable(value, context, name, offset, 0, true);
  const register = useContext(visualSources)?.register;
  const { run, runLabel, share } = context;
  const sourceInfo = useMemo(() => ({ context: { run, runLabel, share, version: 0 }, value: share ? value : undefined,
    name, offset, step, title }), [run, runLabel, share, value, name, offset, step, title]);
  const hasTable = !!table;
  useEffect(() => hasTable ? register?.(sourceInfo) : undefined, [hasTable, register, sourceInfo]);
  const plot = useMemo(() => comparing && table ? tableComparisonPlot(table, definition) : undefined,
    [comparing, table, definition]);
  if (!table) return error ? <p className="notice" role="status">{error}</p> : <PanelLoading label="正在读取表格" />;
  const preview = template ? <LocalTableChart template={template} table={table} /> : <TableChart table={table} definition={definition} />;
  return comparing ? <><VisualPlotContribution run={run} plot={plot} step={step} />{!plot && preview}</> : preview;
}

function HtmlPreview({ entries, context, title }: {
  entries: Record<string, unknown>[]; context: ContentContext; title: string;
}) {
  const [index, setIndex] = useState(0);
  const selected = Math.min(index, entries.length - 1);
  const entry = entries[selected];
  if (!entry) return <p className="notice">SDK 未提供本地媒体路径。</p>;
  return <div className="run-html-preview">
    {entries.length > 1 && <div className="run-visual-controls"><label>预览
      <select value={selected} onChange={event => setIndex(Number(event.target.value))}>
        {entries.map((item, index) => <option key={index} value={index}>{caption(item, `样本 ${index + 1}`)}</option>)}
      </select>
    </label></div>}
    <MediaPreview kind="html" context={context} value={entry} label={caption(entry, title)} />
  </div>;
}

function ImagePreview({ entries, context, title }: {
  entries: Record<string, unknown>[]; context: ContentContext; title: string;
}) {
  const [index, setIndex] = useState(0);
  const selected = Math.min(index, entries.length - 1);
  const entry = entries[selected];
  if (!entry) return <p className="notice">SDK 未提供本地媒体路径。</p>;
  return <div className="run-image-gallery">
    {entries.length > 1 && <div className="run-visual-controls"><label>图片
      <select value={selected} onChange={event => setIndex(Number(event.target.value))}>
        {entries.map((item, index) => <option key={index} value={index}>{caption(item, `图片 ${index + 1}`)}</option>)}
      </select>
    </label></div>}
    <MediaPreview key={selected} kind="image" context={context} value={entry} label={caption(entry, title)} standaloneImage />
  </div>;
}

function VisualContent({ kind, value, context, title, definition, name, offset, step }: {
  kind: VisualKind; value: unknown; context: ContentContext; title: string; definition?: VisualDefinition; name: string; offset: number; step: number;
}) {
  if (kind === "text") return <pre className="run-visual-text">{String(value)}</pre>;
  if (kind === "histogram") return <HistogramSample value={value} run={context.run} step={step} />;
  if (kind === "table") return <TableSample value={value} context={context} definition={definition} name={name} offset={offset} step={step} title={title} />;
  if (kind === "external") return <p className="notice">SDK 仅提供外部引用，此服务未收到可渲染的数据。</p>;
  if (kind === "html") return <HtmlPreview entries={asMedia(value, kind)} context={context} title={title} />;
  if (kind === "image") return <ImagePreview entries={asMedia(value, kind)} context={context} title={title} />;
  if (kind === "audio" || kind === "video") {
    const entries = asMedia(value, kind);
    const scrollable = entries.length > 1;
    return entries.length ? <div className="run-media-gallery" role={scrollable ? "region" : undefined}
      aria-label={scrollable ? `${title} 的媒体样本` : undefined} tabIndex={scrollable ? 0 : undefined}>{entries.map((entry, index) =>
      <MediaPreview key={index} kind={kind} context={context} value={entry} label={caption(entry, title + (entries.length > 1 ? ` · ${index + 1}` : ""))} />)}</div>
      : <p className="notice">SDK 未提供本地媒体路径。</p>;
  }
  const entries = asMedia(value, kind);
  if (kind === "bokeh" || kind === "plotly") return <UploadedChartSample kind={kind} entries={entries} context={context} step={step} />;
  return <AdvancedPreviews kind={kind} entries={entries} context={context} />;
}

function UploadedChartSample({ kind, entries, context, step }: {
  kind: "bokeh" | "plotly"; entries: Record<string, unknown>[]; context: ContentContext; step: number;
}) {
  const comparing = !!useContext(VisualPlotRegistry);
  const active = useContext(VisualPreviewActive);
  const entry = entries.length === 1 ? entries[0] : undefined;
  const asset = entry && (typeof entry.path === "string" ? scopedPath(entry.path, context.artifactBase) : entry.artifact_path);
  const payload = useVisualJson(context, comparing && typeof asset === "string" ? [asset] : []);
  const [parsed, setParsed] = useState<{ payload: typeof payload; plot?: CartesianPlot }>();
  useEffect(() => {
    if (!comparing || !payload) return;
    let cancelled = false;
    void readUploadedPlot(kind, payload.value).then(plot => {
      if (!cancelled) setParsed({ payload, plot });
    });
    return () => { cancelled = true; };
  }, [comparing, kind, payload]);
  const raw = <AdvancedPreviews kind={kind} entries={entries} context={context} />;
  if (!comparing) return raw;
  if (typeof asset === "string" && (!payload || parsed?.payload !== payload)) {
    return <PanelLoading label="正在读取曲线" />;
  }
  const plot = parsed?.payload === payload ? parsed?.plot : undefined;
  const download = entry && sourcePath(entry, context);
  return <><VisualPlotContribution run={context.run} plot={plot} step={step} download={download} />
    {!plot && active && raw}</>;
}

function AdvancedPreviews({ entries, kind, context }: {
  entries: Record<string, unknown>[]; kind: VisualKind; context: ContentContext;
}) {
  return <>{entries.length ? entries.map((entry, index) => {
    const href = sourcePath(entry, context);
    if (!href) return <p className="notice" key={index}>尚未收到可视化载荷。</p>;
    return <div className="run-advanced-sample" key={index}><Suspense fallback={<PanelLoading label="正在加载查看器" />}>
      <AdvancedVisual kind={kind} href={href} path={String(entry.path ?? entry.artifact_path ?? "")}
        modelDetail={context.modelDetail} graphRevision={context.modelDetail ? context.version : undefined} />
      <a href={href} download>下载可视化原始数据</a>
    </Suspense></div>;
  }) : <p className="notice">尚未收到可视化载荷。</p>}</>;
}

function HistogramSample({ value, run, step }: { value: unknown; run: string; step: number }) {
  const comparing = !!useContext(VisualPlotRegistry);
  const plot = useMemo(() => comparing ? readHistogram(value) : undefined, [comparing, value]);
  return comparing ? <><VisualPlotContribution run={run} plot={plot} step={step} />
    {!plot && <Histogram value={value} />}</> : <Histogram value={value} />;
}

export type VisualBrowse = { older: number[]; offset?: number; page?: VisualPage };

function SampleSteps({ page, sample, browsing, browse }: {
  page: VisualPage; sample: VisualSample; browsing: VisualBrowse; browse: (next: VisualBrowse) => void;
}) {
  const { older, offset } = browsing;
  const latest = !older.length && offset === undefined;
  const hasNavigation = page.items.length > 1 || older.length > 0 || page.next_cursor != null;
  const previous = page.next_cursor;
  return <div className="visual-steps" role="group" aria-label="训练步次">
    <span className="visual-step-label" role="status">{latest && hasNavigation ? "最新 · " : ""}Step {sample.step}</span>
    {hasNavigation && <div className="visual-step-dots">
      {previous != null && <button type="button" className="icon-button visual-step-earlier" title="较早步次"
        aria-label="较早步次" onClick={() => browse({ older: [...older, previous] })}><VisualIcon name="chevron" size={14} /></button>}
      {[...page.items].reverse().map(item => {
        const label = `Step ${item.step} · 记录 ${item.offset + 1}`;
        return <button type="button" className="visual-step-dot" key={item.offset} title={label} aria-label={label}
          aria-current={item.offset === sample.offset ? "step" : undefined} onClick={() => {
            if (latest && item.offset === sample.offset) return;
            browse({ older, offset: item.offset, page });
          }} />;
      })}
      {!!older.length && <button type="button" className="icon-button" title="较新步次"
        aria-label="较新步次" onClick={() => browse({ older: older.slice(0, -1) })}><VisualIcon name="chevron" size={14} /></button>}
    </div>}
    {!latest && <button type="button" className="visual-step-latest" onClick={() => browse({ older: [] })}>回到最新</button>}
  </div>;
}

type VisualSampleProps = {
  run: string; runLabel?: string; name: string; kind: VisualKind; title: string; definition?: VisualDefinition; actions?: ReactNode;
  onSample?: (offset?: number) => void;
  browsing?: VisualBrowse; onBrowse?: (browse: VisualBrowse) => void; runControls?: boolean; fullscreen?: boolean; modelDetail?: boolean;
};

export function RunVisualSample({ run, runLabel, name, kind, title, definition, onSample, browsing, onBrowse, runControls, fullscreen, modelDetail }: VisualSampleProps) {
  const [result, setResult] = useState<{ cursor?: number; page: VisualPage }>();
  const [localBrowse, setLocalBrowse] = useState<VisualBrowse>({ older: [] });
  const selection = browsing ?? localBrowse;
  const { older, offset } = selection;
  const browse = onBrowse ?? setLocalBrowse;
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const cursor = older.at(-1);
  const livePage = result?.cursor === cursor ? result?.page : undefined;
  const page = selection.page ?? livePage;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ key: name, kind, limit: "5" });
    if (cursor !== undefined) query.set("cursor", String(cursor));
    const live = watchLive(async () => {
      try {
        const value = await api<VisualPage>(`/runs/${encodeURIComponent(run)}/visual-samples?${query}`, { signal });
        if (!signal.aborted) { setResult({ cursor, page: value }); setVersion(n => n + 1); setError(""); }
      } catch (cause) {
        if (signal.aborted) return;
        setError((cause as Error).message);
        return cause instanceof ApiError && cause.status === 404;
      }
    }, event => event.kind === "run" && event.id === run && !!event.visualsChanged);
    return () => { controller.abort(); live.close(); };
  }, [cursor, kind, name, run]);

  const sample = offset === undefined ? page?.items[0] :
    livePage?.items.find(item => item.offset === offset) ?? page?.items.find(item => item.offset === offset);
  const activeOffset = sample?.offset;
  const updateSample = useEffectEvent(() => onSample?.(activeOffset));
  useEffect(() => updateSample(), [activeOffset]);
  return <div className="visual-sample" data-visual-key={name}>
    {error && <p className="notice" role="alert">{error}</p>}
    {sample && page ? <>
      <div className="visual-sample-content" tabIndex={sample.kind === "html" || sample.kind === "image" ? undefined : 0}
        role="region" aria-label={title}>
        <VisualContent key={sample.offset} kind={sample.kind} value={sample.value} title={title} definition={definition} name={name} offset={sample.offset}
          step={sample.step} context={{ run, runLabel, version, runControls, fullscreen, modelDetail }} />
      </div>
      <SampleSteps page={page} sample={sample} browsing={selection} browse={browse} />
    </> : !error && (!page ? <PanelLoading label="正在读取样本" /> : !embedded && kind === "image"
      ? <p className="run-image-empty" role="status">本次运行未上报图像</p>
      : <p className="notice" role="status">尚未收到样本。</p>)}
    {!sample && !!older.length && <div className="visual-steps">
      <button type="button" className="visual-step-latest" onClick={() => browse({ older: [] })}>回到最新</button>
    </div>}
  </div>;
}

export function RunVisualCard(props: VisualSampleProps & { panelId?: string; grip?: PanelGrip; dropEdge?: "before" | "after" }) {
  return <VisualSourceScope><article className={"run-visual-card" + (isMediaKind(props.kind) ? " media-panel" : "") +
    (props.kind === "image" ? " image-panel" : "")} data-panel-id={props.panelId ?? props.name}
    data-panel-card={props.grip ? props.panelId : undefined} data-panel-drop={props.dropEdge}>
    <PanelHeading title={props.title} grip={props.grip} actions={props.actions} />
    <RunVisualSample {...props} runControls />
  </article></VisualSourceScope>;
}

type FrozenVisualProps = {
  run: string; runLabel?: string; title: string; definition?: VisualDefinition; share: string; sample: VisualSample; fullscreen?: boolean;
};

export function FrozenVisualSample({ run, runLabel, title, definition, share, sample, showStep, fullscreen }: FrozenVisualProps & { showStep?: boolean }) {
  return <div className="visual-sample">
    <div className="visual-sample-content" tabIndex={sample.kind === "html" || sample.kind === "image" ? undefined : 0}
      role="region" aria-label={title}>
      <VisualContent kind={sample.kind} value={sample.value} title={title} definition={definition} name="" offset={sample.offset}
        step={sample.step} context={{ run, runLabel, share, version: 0, runControls: true, fullscreen }} />
    </div>
    {showStep && <div className="visual-steps">Step {sample.step}</div>}
  </div>;
}

export function FrozenVisualCard(props: FrozenVisualProps) {
  return <VisualSourceScope><article className={props.sample.kind === "image" ? "run-visual-card image-panel" : "run-visual-card"}>
    <header><h3>{props.title}</h3><VisualSourceAction menuLabel={`更多操作 ${props.title}`} /></header>
    <FrozenVisualSample {...props} showStep />
  </article></VisualSourceScope>;
}
