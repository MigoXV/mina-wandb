import { api, ApiError, loadSeriesPage, type Page, type Point, type Run } from "../api";

type SeriesPage = Page<Point, number>;
type SeriesRun = Pick<Run, "id" | "entity" | "project" | "created_at">;
type Consumer = {
  resolve: (page: SeriesPage) => void;
  reject: (reason: unknown) => void;
  priority: () => boolean;
};
type Job = {
  key: string;
  run: SeriesRun;
  metric: string;
  cursor: number;
  scope: string | undefined;
  consumers: Set<Consumer>;
};

const jobs = new Map<string, Job>();
const pending = new Set<Job>();
let active = 0;
let scheduled = false;
let batchAvailable = true;
const empty: SeriesPage = { items: [], next_cursor: null };

function schedule() {
  if (scheduled || active >= 3 || !pending.size) return;
  scheduled = true;
  window.setTimeout(() => {
    scheduled = false;
    while (active < 3 && pending.size) {
      const ordered = [...pending].filter(job => {
        if (job.consumers.size) return true;
        pending.delete(job);
        return false;
      });
      const preferred = ordered.filter(job => [...job.consumers].some(consumer => consumer.priority()));
      const first = preferred[0] ?? ordered[0];
      if (!first) break;
      const order = preferred.length ? preferred : ordered;
      const batch = order.filter(job => job.scope === first.scope).slice(0, batchAvailable && first.scope ? 16 : 2);
      batch.forEach(job => pending.delete(job));
      active++;
      void dispatch(batch).finally(() => {
        for (const job of batch) if (jobs.get(job.key) === job) jobs.delete(job.key);
        active--;
        schedule();
      });
    }
  }, 0);
}

async function dispatch(batch: Job[]) {
  try {
    const scope = batch[0].scope;
    if (scope && batchAvailable) {
      try {
        const { items } = await api<{ items: (SeriesPage | null)[] }>(scope + "/workspace-series", {
          method: "POST",
          signal: AbortSignal.timeout(30_000),
          body: JSON.stringify({ series: batch.map(({ run, metric, cursor }) => ({ run_id: run.id, metric, cursor })) }),
        });
        if (!Array.isArray(items) || items.length !== batch.length) throw new Error("曲线批量响应不完整");
        batch.forEach((job, index) => {
          jobs.delete(job.key);
          for (const consumer of job.consumers) consumer.resolve(items[index] ?? empty);
        });
        return;
      } catch (cause) {
        if (!(cause instanceof ApiError) || ![404, 405].includes(cause.status)) throw cause;
        batchAvailable = false;
      }
    }
    // Each worker issues at most two legacy requests at a time.
    for (let index = 0; index < batch.length; index += 2) {
      await Promise.all(batch.slice(index, index + 2).map(async job => {
        if (!job.consumers.size) { jobs.delete(job.key); return; }
        try {
          const page = await loadSeriesPage(job.run.id, job.metric, job.cursor, AbortSignal.timeout(30_000));
          jobs.delete(job.key);
          for (const consumer of job.consumers) consumer.resolve(page);
        } catch (cause) {
          jobs.delete(job.key);
          for (const consumer of job.consumers) {
            if (cause instanceof ApiError && cause.status === 404) consumer.resolve(empty);
            else consumer.reject(cause);
          }
        }
      }));
    }
  } catch (cause) {
    for (const job of batch) {
      jobs.delete(job.key);
      for (const consumer of job.consumers) consumer.reject(cause);
    }
  }
}

export function queueSeriesPage(run: SeriesRun, metric: string, cursor: number, revision: number,
  signal: AbortSignal, priority: () => boolean): Promise<SeriesPage> {
  signal.throwIfAborted();
  const scope = run.entity ? `/projects/${encodeURIComponent(run.entity)}/${encodeURIComponent(run.project)}` : undefined;
  const key = JSON.stringify([scope, run.id, run.created_at, metric, cursor, revision]);
  let job = jobs.get(key);
  if (!job) {
    job = { key, run, metric, cursor, scope, consumers: new Set() };
    jobs.set(key, job);
    pending.add(job);
  }
  const entry = job;
  return new Promise((resolve, reject) => {
    function finish() {
      signal.removeEventListener("abort", cancel);
      entry.consumers.delete(consumer);
      if (!entry.consumers.size && pending.delete(entry) && jobs.get(key) === entry) {
        jobs.delete(key);
      }
    }
    function cancel() { finish(); reject(signal.reason); }
    const consumer: Consumer = {
      priority,
      resolve: page => { finish(); resolve(page); },
      reject: reason => { finish(); reject(reason); },
    };
    entry.consumers.add(consumer);
    signal.addEventListener("abort", cancel, { once: true });
    schedule();
  });
}
