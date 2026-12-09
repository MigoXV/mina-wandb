import { engineApiHref } from "./mount";
import type { ProjectKey } from "./api";

type ProjectChange = { kind: "projects"; projects: ProjectKey[]; deleted: boolean };
type RunChange = ProjectKey & {
  kind: "run"; id: string; registered: boolean; listChanged: boolean; seriesChanged: boolean;
  visualsChanged?: boolean; logsChanged?: boolean; axesChanged?: boolean; deleted?: boolean;
};
export type LiveChange = ProjectChange | RunChange;
type LiveMessage = LiveChange | { kind: "sync" };
type Refresh = { kind: "poll" | "sync" } | { kind: "changes"; changes: LiveChange[] };

const pollInterval = 4000;
const listeners = new Set<(message: LiveMessage) => void>();
let connected = false;
let seriesRevision = 0;
let streamRevision = 0;
const runRevisions = new Map<string, number>();

export function currentSeriesRevision(run: string) {
  return Math.max(streamRevision, runRevisions.get(run) ?? 0);
}

export function sameProject(a: ProjectKey, b: ProjectKey) {
  return a.entity === b.entity && a.project === b.project;
}

function notify(message: LiveMessage) {
  if (message.kind === "sync") {
    streamRevision = ++seriesRevision;
    runRevisions.clear();
  } else if (message.kind === "run" && (message.axesChanged || message.registered || message.deleted)) {
    runRevisions.set(message.id, ++seriesRevision);
  }
  for (const listener of listeners) listener(message);
}

export function connectLive() {
  if (!window.EventSource) return;
  let source: EventSource;
  let reconnect = 0;

  function open() {
    source = new EventSource(engineApiHref("/events"));
    source.addEventListener("sync", () => {
      connected = true;
      notify({ kind: "sync" });
    });
    function change(kind: LiveChange["kind"], event: MessageEvent<string>) {
      try { notify({ ...JSON.parse(event.data), kind } as LiveChange); }
      catch { notify({ kind: "sync" }); }
    }
    source.addEventListener("projects", event => change("projects", event));
    source.addEventListener("run", event => change("run", event));
    source.onerror = () => {
      connected = false;
      if (source.readyState === EventSource.CLOSED) reconnect = window.setTimeout(open, pollInterval);
    };
  }

  open();
  return () => {
    window.clearTimeout(reconnect);
    source.close();
    connected = false;
  };
}

// Keep one request in flight per consumer and retain an invalidation received during a read.
export function watchLive(
  read: (refresh: Refresh) => Promise<void | boolean>,
  matches: (event: LiveChange) => boolean,
  initialDelay = 0,
) {
  let pending: Refresh | undefined;
  let timer: number | undefined;
  let retry: number | undefined;
  let running = false;
  let closed = false;

  function schedule(refresh: Refresh, delay = 250) {
    if (closed) return;
    if (refresh.kind === "sync" || !pending) pending = refresh;
    else if (pending.kind !== "sync" && refresh.kind === "poll") pending = refresh;
    else if (pending.kind === "changes" && refresh.kind === "changes") {
      pending.changes.push(...refresh.changes);
      if (pending.changes.length > 256) pending = { kind: "sync" };
    }
    if (running || timer !== undefined) return;
    timer = window.setTimeout(() => void flush(), delay);
  }

  async function flush() {
    timer = undefined;
    if (!pending || closed) return;
    const next = pending;
    pending = undefined;
    running = true;
    try {
      if (await read(next) === false && !closed && retry === undefined) {
        retry = window.setTimeout(() => {
          retry = undefined;
          schedule(next.kind === "sync" ? next : { kind: "poll" }, 0);
        }, pollInterval);
      }
    } finally {
      running = false;
      if (pending) schedule(pending, 0);
    }
  }

  function onMessage(message: LiveMessage) {
    if (message.kind === "sync") schedule(message);
    else if (matches(message)) schedule({ kind: "changes", changes: [message] });
  }

  listeners.add(onMessage);
  const fallback = window.setInterval(() => { if (!connected) schedule({ kind: "poll" }, 0); }, pollInterval);
  schedule({ kind: "poll" }, initialDelay);
  return {
    refresh: () => schedule({ kind: "poll" }, 0),
    close: () => {
      closed = true;
      listeners.delete(onMessage);
      window.clearTimeout(timer);
      window.clearTimeout(retry);
      window.clearInterval(fallback);
    },
  };
}
