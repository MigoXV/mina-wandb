import { useEffect, useState } from "react";
import { api, type Page } from "./api";
import { embedded } from "./mount";
import { watchLive } from "./live";

type ConsoleLine = { offset: number; line: string };
const size = 150;

export function RunLogs({ id }: { id: string }) {
  const [result, setResult] = useState<{ cursor?: number; page: Page<ConsoleLine, number> }>();
  const [before, setBefore] = useState<number[]>([]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const cursor = before.at(-1);
  const page = result?.cursor === cursor ? result?.page : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ limit: String(size) });
    if (cursor !== undefined) query.set("cursor", String(cursor));
    const live = watchLive(async () => {
      try {
        const value = await api<Page<ConsoleLine, number>>(`/runs/${encodeURIComponent(id)}/logs?${query}`, { signal });
        if (!signal.aborted) { setResult({ cursor, page: value }); setError(""); }
      } catch (cause) {
        if (signal.aborted) return;
        setError((cause as Error).message);
        return false;
      }
    }, event => event.kind === "run" && event.id === id && !!event.logsChanged);
    return () => { controller.abort(); live.close(); };
  }, [cursor, id]);

  const matches = page?.items.filter(row => row.line.toLowerCase().includes(search.toLowerCase())) ?? [];
  const rows = embedded ? matches.reverse() : matches;
  return <section className="run-logs" aria-label="运行日志">
    <div className="run-log-toolbar">
      <input type="search" aria-label="搜索当前日志页" placeholder="搜索当前日志页" value={search} onChange={event => setSearch(event.target.value)} />
      <button type="button" disabled={!before.length} onClick={() => setBefore([])}>最新日志</button>
      <button type="button" disabled={!before.length} onClick={() => setBefore(value => value.slice(0, -1))}>较新</button>
      <button type="button" disabled={page?.next_cursor == null} onClick={() => {
        if (page?.next_cursor != null) setBefore(value => [...value, page.next_cursor!]);
      }}>较早</button>
    </div>
    {error && <p role="alert" className="notice">{error}</p>}
    {!page && !error && <p role="status" className="notice">正在读取运行日志…</p>}
    {page && !matches.length && <p className="notice">{search ? "当前页无匹配日志。" : "SDK 尚未上报控制台日志。"}</p>}
    {!!rows.length && <ol className="run-log-stream">{rows.map(row =>
      <li key={row.offset}><span>{row.offset + 1}</span><code>{row.line}</code></li>)}</ol>}
  </section>;
}
