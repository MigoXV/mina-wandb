import { engineApiHref } from "./mount";
export type Run = {
  id: string;
  entity?: string;
  project: string;
  name: string;
  state: "registered" | "receiving" | "finished" | "failed";
  created_at: string;
  config?: Record<string, string | number>;
};
export type RunDetailRecord = Run & { entity: string; summary: Record<string, number> };
export type ProjectKey = { entity: string; project: string };
export type Project = ProjectKey & {
  name: string;
  description: string;
  created_at: string;
  run_count: number;
  last_run_at: string | null;
};
export type ProjectSummary = {
  project_count: number;
  run_count: number;
  recent_run: (ProjectKey & Pick<Run, "id" | "name">) | null;
};
export type Point = { step: number; sdk_step?: number; timestamp: number | null; value: number; offset: number };
export type MetricSummary = { metric: string; points: number };
export type Page<T, Cursor = string> = { items: T[]; next_cursor: Cursor | null };

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const result = await fetch(engineApiHref(path), {
    ...options,
    headers: { "Content-Type": "application/json", ...options.headers },
  });
  if (!result.ok) {
    const body = await result.json().catch(() => null);
    throw new ApiError(result.status, typeof body?.detail === "string" ? body.detail : "请求失败");
  }
  return result.status === 204 ? undefined as T : result.json();
}

export async function loadPages<T>(getPage: (cursor?: string) => Promise<Page<T>>, count: number): Promise<Page<T>> {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let index = 0; index < count; index++) {
    const page = await getPage(cursor ?? undefined);
    items.push(...page.items);
    cursor = page.next_cursor;
    if (cursor === null) break;
  }
  return { items, next_cursor: cursor };
}

export async function loadSeries(run: string, metric: string, signal: AbortSignal, after = -1) {
  const points: Point[] = [];
  let cursor: number | null = after;
  while (cursor !== null) {
    const page = await loadSeriesPage(run, metric, cursor, signal);
    points.push(...page.items);
    cursor = page.next_cursor;
  }
  return points;
}

export function loadSeriesPage(run: string, metric: string, cursor: number, signal?: AbortSignal) {
  const query = new URLSearchParams({ metric, cursor: String(cursor), limit: "2000" });
  return api<Page<Point, number>>(`/runs/${encodeURIComponent(run)}/series?${query}`, { signal });
}
