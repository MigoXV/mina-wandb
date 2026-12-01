import { lazy, Suspense, useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { isMediaKind } from "./chart-catalog";
import { watchLive } from "./live";
import { asObject, assetHref, knownTableChart, number, readTable, type TableData, type VisualDefinition, type VisualKind, type VisualPage, type VisualSample } from "./run-visual-data";
import { Histogram, TableChart } from "./run-visual-plots";
import { LocalTableChart } from "./run-local-chart";
import { RunMediaPlayer } from "./run-media-player";
import { localTemplate } from "./run-local-spec";

const AdvancedVisual = lazy(() => import("./run-advanced-view"));

type ContentContext = { run: string; artifactBase?: string; version: number; share?: string; runControls?: boolean };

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

function MediaPreview({ kind, context, value, label }: {
  kind: VisualKind; context: ContentContext; value: Record<string, unknown>; label: string;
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
  return <AnnotatedImage context={context} value={value} src={src} label={label} onError={onError} />;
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

function AnnotatedImage({ value, context, src, label, onError }: {
  value: Record<string, unknown>; context: ContentContext; src: string; label: string; onError: () => void;
}) {
  const [showLayers, setShowLayers] = useState(true);
  const boxes = Object.values(asObject(value.boxes)).filter(item => Object.keys(asObject(item)).length);
  const masks = Object.values(asObject(value.masks)).flatMap(item => sourcePath(asObject(item), context) || []);
  const paths = boxes.flatMap(item => typeof asObject(item).path === "string" ? scopedPath(String(asObject(item).path), context.artifactBase) : []);
  const hasLayers = masks.length > 0 || paths.length > 0;
  const description = caption(value, "");
  return <figure className="run-image">
    <div className="run-image-frame">
      <img src={src} alt={label} width={number(value.width)} height={number(value.height)} onError={onError} loading="lazy" />
      {showLayers && masks.map(path => <img className="run-image-mask" key={path} src={path} alt="" loading="lazy" />)}
      {showLayers && paths.map(path => <BoxOverlay key={path} context={context} path={path} width={number(value.width)} height={number(value.height)} />)}
    </div>
    {(description || hasLayers) && <figcaption>{description}{hasLayers && <label>
      <input type="checkbox" checked={showLayers} onChange={event => setShowLayers(event.target.checked)} />显示标注
    </label>}</figcaption>}
  </figure>;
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
type TablePage = TableData & { total: number; next_cursor: number | null };

function TableView({ table, context, total, index, onPage }: {
  table: TableData; context: ContentContext; total?: number; index?: number; onPage?: (page: number) => void;
}) {
  const [page, setPage] = useState(0);
  const count = total ?? table.data.length;
  const last = Math.max(0, Math.ceil(count / tablePageSize) - 1);
  const current = Math.min(index ?? page, last);
  const rows = onPage ? table.data : table.data.slice(current * tablePageSize, (current + 1) * tablePageSize);
  const changePage = onPage ?? setPage;
  return <>
    <div className="run-table-scroll" tabIndex={0}>
      <table className="run-value-table"><thead><tr>{table.columns.map((column, i) => <th scope="col" key={i}>{column}</th>)}</tr></thead>
        <tbody>{rows.map((row, rowIndex) =>
          <tr key={rowIndex}>{table.columns.map((_column, index) => <td key={index}><Cell value={row[index]} context={context} /></td>)}</tr>)}</tbody>
      </table>
    </div>
    <div className="run-visual-controls"><span>{count} 行 · 第 {current + 1} / {last + 1} 页</span>
      <button type="button" disabled={current <= 0} onClick={() => changePage(current - 1)}>上一页</button>
      <button type="button" disabled={current >= last} onClick={() => changePage(current + 1)}>下一页</button></div>
  </>;
}

function TableSample({ value, context, definition, name, offset }: {
  value: unknown; context: ContentContext; definition?: VisualDefinition; name: string; offset: number;
}) {
  const info = asObject(value);
  const known = !!definition && knownTableChart(definition.spec);
  const custom = definition && !known ? localTemplate(definition.spec) : undefined;
  const full = known || !!custom;
  const [index, setIndex] = useState(0);
  const run = context.run;
  const frozen = !!context.share;
  const version = context.version;
  const [view, setView] = useState<{ index: number; page?: TablePage; error?: string }>();
  useEffect(() => {
    if (frozen) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ key: name, offset: String(offset),
      cursor: String(full ? 0 : index * tablePageSize), limit: String(full ? 10000 : tablePageSize) });
    api<TablePage>(`/runs/${encodeURIComponent(run)}/visual-table?${query}`, { signal: controller.signal })
      .then(page => { if (!controller.signal.aborted) setView({ index, page }); })
      .catch(cause => { if (!controller.signal.aborted) setView({ index, error: (cause as Error).message }); });
    return () => controller.abort();
  }, [frozen, full, index, name, offset, run, version]);
  const snapshot = readTable(info.snapshot_table);
  const paths = frozen && !snapshot ? [info.artifact_path, info.path].filter((item): item is string => typeof item === "string") : [];
  const old = useVisualJson(context, paths);
  const current = view?.index === index ? view : undefined;
  const table = frozen ? snapshot ?? readTable(old?.value) : current?.page;
  const error = frozen ? old?.error : current?.error;
  if (!table) return <p className="notice" role="status">{error ?? "正在读取表格…"}</p>;
  const ready = { ...context, artifactBase: old?.artifactBase };
  const source = <TableView table={table} context={ready} total={current?.page?.total}
    index={frozen || full ? undefined : index} onPage={frozen || full ? undefined : setIndex} />;
  return <>
    {definition && known && <TableChart table={table} definition={definition} />}
    {custom && <LocalTableChart template={custom} table={table} />}
    {definition ? <details className="run-source-table">
      <summary>{full ? "源表" : "查看源表（未找到图表模板）"}</summary>
      {source}
    </details> : source}
  </>;
}

function VisualContent({ kind, value, context, title, definition, name, offset }: {
  kind: VisualKind; value: unknown; context: ContentContext; title: string; definition?: VisualDefinition; name: string; offset: number;
}) {
  if (kind === "text") return <pre className="run-visual-text">{String(value)}</pre>;
  if (kind === "histogram") return <Histogram value={value} />;
  if (kind === "table") return <TableSample value={value} context={context} definition={definition} name={name} offset={offset} />;
  if (kind === "external") return <p className="notice">SDK 仅提供外部引用，此服务未收到可渲染的数据。</p>;
  if (kind === "image" || kind === "audio" || kind === "video" || kind === "html") {
    const entries = asMedia(value, kind);
    const scrollable = entries.length > 1;
    return entries.length ? <div className="run-media-gallery" role={scrollable ? "region" : undefined}
      aria-label={scrollable ? `${title} 的媒体样本` : undefined} tabIndex={scrollable ? 0 : undefined}>{entries.map((entry, index) =>
      <MediaPreview key={index} kind={kind} context={context} value={entry} label={caption(entry, title + (entries.length > 1 ? ` · ${index + 1}` : ""))} />)}</div>
      : <p className="notice">SDK 未提供本地媒体路径。</p>;
  }
  const entries = asMedia(value, kind);
  return <>{entries.length ? entries.map((entry, index) => {
    const href = sourcePath(entry, context);
    if (!href) return <p className="notice" key={index}>尚未收到可视化载荷。</p>;
    return <Suspense key={index} fallback={<p className="notice" role="status">正在加载查看器…</p>}>
      <AdvancedVisual kind={kind} href={href} path={String(entry.path ?? entry.artifact_path ?? "")} />
      <a href={href} download>下载可视化原始数据</a>
    </Suspense>;
  }) : <p className="notice">尚未收到可视化载荷。</p>}</>;
}

export type VisualBrowse = { older: number[]; offset?: number };

type VisualSampleProps = {
  run: string; name: string; kind: VisualKind; title: string; definition?: VisualDefinition; actions?: ReactNode;
  onSample?: (offset?: number) => void;
  browsing?: VisualBrowse; onBrowse?: (browse: VisualBrowse) => void; runControls?: boolean;
};

export function RunVisualSample({ run, name, kind, title, definition, onSample, browsing, onBrowse, runControls }: VisualSampleProps) {
  const [result, setResult] = useState<{ cursor?: number; page: VisualPage }>();
  const [localBrowse, setLocalBrowse] = useState<VisualBrowse>({ older: [] });
  const { older, offset } = browsing ?? localBrowse;
  const browse = onBrowse ?? setLocalBrowse;
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const cursor = older.at(-1);
  const page = result?.cursor === cursor ? result?.page : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ key: name, kind, limit: "20" });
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

  const sample = page?.items.find(item => item.offset === offset) ?? page?.items[0];
  const activeOffset = sample?.offset;
  const canBrowse = !isMediaKind(kind) || (page?.items.length ?? 0) > 1 || older.length > 0 || page?.next_cursor != null;
  const updateSample = useEffectEvent(() => onSample?.(activeOffset));
  useEffect(() => updateSample(), [activeOffset]);
  return <div data-visual-key={name}>
    {error && <p className="notice" role="alert">{error}</p>}
    {sample ? <>
      {canBrowse && <div className="run-visual-controls">
        <label>训练步次<select value={offset === undefined ? "latest" : String(sample.offset)} onChange={event =>
          browse({ older, offset: event.target.value === "latest" ? undefined : Number(event.target.value) })}>
          <option value="latest">{cursor === undefined ? "最新" : "本页最新"} · Step {page?.items[0]?.step}</option>
          {page?.items.map(item => <option value={item.offset} key={item.offset}>Step {item.step}（记录 {item.offset + 1}）</option>)}
        </select></label>
        {!!older.length && <button type="button" onClick={() => browse({ older: older.slice(0, -1) })}>较新步次</button>}
        {page?.next_cursor != null && <button type="button" onClick={() => {
          browse({ older: [...older, page.next_cursor!] });
        }}>较早步次</button>}
      </div>}
      <VisualContent key={sample.offset} kind={sample.kind} value={sample.value} title={title} definition={definition} name={name} offset={sample.offset}
        context={{ run, version, runControls }} />
    </> : !error && <p className="notice" role="status">{page ? "尚未收到样本。" : "正在读取样本…"}</p>}
  </div>;
}

export function RunVisualCard(props: VisualSampleProps) {
  return <article className={isMediaKind(props.kind) ? "run-visual-card media-panel" : "run-visual-card"} data-panel-id={props.name}>
    <header><h3 title={props.title}>{props.title}</h3>{props.actions}</header>
    <RunVisualSample {...props} runControls />
  </article>;
}

type FrozenVisualProps = {
  run: string; title: string; definition?: VisualDefinition; share: string; sample: VisualSample;
};

export function FrozenVisualSample({ run, title, definition, share, sample }: FrozenVisualProps) {
  return <VisualContent kind={sample.kind} value={sample.value} title={title} definition={definition} name="" offset={sample.offset}
    context={{ run, share, version: 0 }} />;
}

export function FrozenVisualCard(props: FrozenVisualProps) {
  return <article className="run-visual-card">
    <header><h3>{props.title}</h3><span>Step {props.sample.step}</span></header>
    <FrozenVisualSample {...props} />
  </article>;
}
