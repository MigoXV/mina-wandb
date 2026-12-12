import { useEffect, useState } from "react";
import { api, type ProjectKey, type Run } from "./api";
import { sameProject, watchLive } from "./live";
import { projectPath } from "./navigation";
import { runStateLabels } from "./run-fields";
import { engineApiHref } from "./mount";

export type Metric = { primary: string; direction: "min" | "max" | "none"; unit: "percent" | "number"; precision: number };
export type Field = { key: string; count: number; numeric: boolean; distinct: number };
export type Catalog = { settings: Metric; fields: Field[]; states: Record<string, number>; total: number;
  pending: number; can_manage: boolean };
export type Value = string | number | null | string[] | boolean;
export type RecordRow = { created_at: string; id: string; name: string; tags: string[]; state: Run["state"]; pending: boolean;
  archived: number; [field: string]: Value };
export type Condition = { field: string; op: string; value: string | number };
export type Sort = { field: string; desc: boolean };
export type View = { search: string; archive: "active" | "archived" | "all"; filters: Condition[]; logic: "and" | "or";
  sort: Sort[]; group: string; aggregate: string; fields?: string[]; widths: Record<string, number>; pins: string[] };
export type Page = { items: RecordRow[]; next_cursor: string | null; total: number; matched: number;
  groups: { value: Value; size: number; mean: number | null }[] };
export type Difference = { ids: string[]; baseline: string; pending: boolean;
  rows: { key: string; values: Value[]; deltas: (number | null)[]; different: boolean }[] };
export const emptyView: View = { search: "", archive: "active", filters: [], logic: "and", sort: [],
  group: "", aggregate: "", widths: {}, pins: [] };

export const baseLabels: Record<string, string> = {
  name: "运行名称", id: "运行 ID", state: "状态", created_at: "创建时间", tags: "标签", notes: "备注",
  run_group: "实验组", job_type: "任务类型", reported_at: "最近上报", updated_at: "最近更新", archived: "归档",
};
const stats: Record<string, string> = {
  summary: "SDK 摘要", config: "配置", extra: "扩展配置", last: "最终", best: "最佳", step: "最佳 Step",
  mean: "平均", min: "最小", max: "最大", count: "点数",
};
export function label(key: string) {
  const cut = key.indexOf(":");
  if (cut < 0) return baseLabels[key] ?? key;
  const kind = key.slice(0, cut);
  return key.slice(cut+1) + " · " + stats[kind];
}
export function measured(key: string, metric: Metric) {
  return !!metric.primary && /^(last|best|mean|min|max|summary):/.test(key)
    && key.slice(key.indexOf(":")+1) === metric.primary;
}
const dateFormat = new Intl.DateTimeFormat("zh-CN", { dateStyle: "short", timeStyle: "short" });
export function display(key: string, value: Value, metric: Metric, delta = false): string {
  if (value == null || value === "" || (Array.isArray(value) && !value.length)) return "—";
  if (Array.isArray(value)) return value.join("、");
  if (key === "state") return runStateLabels[value as Run["state"]] ?? String(value);
  if (key === "archived") return value ? "已归档" : "活跃";
  if (key.endsWith("_at") && !key.includes(":")) return dateFormat.format(new Date(String(value)));
  if (typeof value !== "number") return String(value);
  const plus = delta && value > 0 ? "+" : "";
  if (measured(key, metric)) {
    const pct = metric.unit === "percent";
    return plus + (value * (pct ? 100 : 1)).toFixed(metric.precision) + (pct ? delta ? " 个百分点" : "%" : "");
  }
  return plus + String(Number(value.toPrecision(7)));
}

export function suggested(c: Catalog) {
  const primary = c.settings.primary;
  const available = new Set(c.fields.map(f => f.key));
  const main = ["last", "best", "step"].map(k => k + ":" + primary).filter(k => available.has(k));
  if (!main.length && available.has("summary:" + primary)) main.push("summary:" + primary);
  const priority = (key: string) => /^(last|summary):(val|validation|eval|test)[/_]/i.test(key) ? 0 : 1;
  const rank = c.fields.filter(f => f.distinct > 1 && f.count >= c.total * 0.25)
    .sort((a, b) => b.count - a.count || b.distinct - a.distinct || a.key.localeCompare(b.key));
  const metric = rank.filter(f => /^(last|summary):/.test(f.key) && !main.includes(f.key) &&
    !f.key.includes(":System/") && (!f.key.startsWith("summary:") || !available.has("last:" + f.key.slice(8))))
    .sort((a, b) => priority(a.key) - priority(b.key));
  const config = rank.filter(f => /^(config|extra):/.test(f.key)).slice(0, main.length >= 3 ? 0 : 2);
  return ["state", ...main, ...metric.slice(0, Math.max(1, 4 - main.length)).map(f => f.key),
    ...config.map(f => f.key), "created_at"];
}

export function requestFor(view: View, fields: string[]) {
  const { search, archive, filters, logic, sort, group, aggregate } = view;
  return { search, archive, filters, logic, sort, group: group || null, aggregate: aggregate || null, fields };
}

export function post<T>(path: string, body: unknown, signal?: AbortSignal, headers?: HeadersInit) {
  return api<T>(path, { method: "POST", body: JSON.stringify(body), signal, headers });
}

export async function matchingIds(path: string, request: object, signal?: AbortSignal) {
  const ids: string[] = [];
  let cursor: string | null = null;
  do {
    const page: Page = await post(path + "/runs/query", { ...request, fields: [], ids_only: true, cursor, limit: 10000 }, signal);
    if (page.matched > 10000) throw new Error("单次最多选择 10,000 条运行，请缩小筛选范围");
    ids.push(...page.items.map(row => row.id));
    cursor = page.next_cursor;
  } while (cursor);
  return [...new Set(ids)];
}

export function saveFile(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export async function exportRows(path: string, request: object) {
  const result = await fetch(engineApiHref(path + "/runs/export"), {
    method: "POST", body: JSON.stringify(request), headers: { "Content-Type": "application/json" },
  });
  if (!result.ok) throw new Error("导出失败，请重试");
  saveFile(await result.blob(), "runs.csv");
}

export function useCatalog(scope: ProjectKey, token = "") {
  const { entity, project } = scope;
  const [catalog, setCatalog] = useState<Catalog>();
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const key = { entity, project };
    const { signal } = controller;
    const live = watchLive(async () => {
      try {
        const data = await api<Catalog>(projectPath(key) + "/run-fields", {
          signal, headers: token ? { Authorization: "Bearer " + token } : {},
        });
        if (!signal.aborted) { setCatalog(data); setError(""); }
      } catch (cause) {
        if (!signal.aborted) setError((cause as Error).message);
        return false;
      }
    }, change => change.kind === "run" ? sameProject(change, key) : change.projects.some(p => sameProject(p, key)));
    return () => { controller.abort(); live.close(); };
  }, [entity, project, refresh, token]);
  return { catalog, error, reload: () => setRefresh(r => r + 1) };
}

export const operators: Record<string, string> = { eq: "等于", ne: "不等于", gt: "大于", gte: "大于等于",
  lt: "小于", lte: "小于等于", contains: "包含", missing: "未上报", present: "有值", tag: "有标签" };
