import { useEffect, useRef, useState } from "react";
import { api, ApiError, loadPages, type Page, type Project, type ProjectKey, type ProjectSummary } from "./api";
import { watchLive } from "./live";
import { projectPath } from "./navigation";

export const catalogSearchKey = "mina-wandb:project-search";
export const catalogSortKey = "mina-wandb:project-sort";
export const projectSortFields = [["name", "项目名称"], ["run_count", "运行数"], ["last_run_at", "最近运行"]] as const;
export type ProjectSort = { field: typeof projectSortFields[number][0]; direction: "asc" | "desc" };
const defaultSort: ProjectSort = { field: "last_run_at", direction: "desc" };

export function readProjectSort(value: string): ProjectSort {
  const [field, direction] = value.split(":");
  const match = projectSortFields.find(([key]) => key === field);
  if (match && (direction === "asc" || direction === "desc")) return { field: match[0], direction };
  return defaultSort;
}

export function useProjectSummary() {
  const [summary, setSummary] = useState<ProjectSummary>();
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const live = watchLive(async () => {
      try {
        const value = await api<ProjectSummary>("/projects/summary", { signal });
        if (!signal.aborted) {
          setSummary(value);
          setError(false);
        }
      } catch {
        if (signal.aborted) return;
        setError(true);
        return false;
      }
    }, event => event.kind === "projects" || (event.kind === "run" && event.listChanged));
    return () => { live.close(); controller.abort(); };
  }, []);
  return { summary, error };
}

export function readCatalogSetting(key: string) {
  try { return sessionStorage.getItem(key) ?? ""; }
  catch { return ""; }
}

export function storeCatalogSetting(key: string, value: string) {
  try { sessionStorage.setItem(key, value); }
  catch { /* The current tab remains usable without session storage. */ }
}

function getProjects(search: string, sort: ProjectSort, signal: AbortSignal, cursor?: string) {
  const query = new URLSearchParams({ search, sort: sort.field, direction: sort.direction });
  if (cursor) query.set("cursor", cursor);
  return api<Page<Project>>("/projects?" + query, { signal });
}

export function catalogProjectKey(project: ProjectKey) {
  return project.entity + "/" + project.project;
}

function matchesProject(project: Project, search: string) {
  const normalized = search.toLowerCase();
  return project.name.toLowerCase().includes(normalized) || catalogProjectKey(project).toLowerCase().includes(normalized);
}

function compare<T extends string | number | bigint>(left: T, right: T) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function projectTime(timestamp: string | null) {
  if (!timestamp) return null;
  const value = Date.parse(timestamp);
  if (!Number.isFinite(value)) return null;
  const fraction = /\.\d{3}(\d{1,3})/.exec(timestamp)?.[1] ?? "";
  return BigInt(value) * 1000n + BigInt(fraction.padEnd(3, "0"));
}

function compareProjects(left: Project, right: Project, sort: ProjectSort) {
  let order;
  if (sort.field === "last_run_at") {
    const a = projectTime(left.last_run_at), b = projectTime(right.last_run_at);
    if ((a === null) !== (b === null)) return a === null ? 1 : -1;
    order = compare(a ?? 0n, b ?? 0n);
  } else if (sort.field === "run_count") {
    order = compare(left.run_count, right.run_count);
  } else {
    order = compare(left.name.toLowerCase(), right.name.toLowerCase());
  }
  return (sort.direction === "asc" ? order : -order) ||
    compare(left.entity, right.entity) || compare(left.project, right.project);
}

export async function getProjectsByKey(keys: string[], signal: AbortSignal): Promise<Page<Project>> {
  const items: Project[] = [];
  for (let index = 0; index < keys.length; index += 6) {
    const batch = await Promise.all(keys.slice(index, index + 6).map(async key => {
      const [entity, project] = key.split("/");
      if (!entity || !project) return null;
      try {
        return await api<Project>(projectPath({ entity, project }), { signal });
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 404) return null;
        throw cause;
      }
    }));
    items.push(...batch.filter(project => project !== null));
  }
  return { items, next_cursor: null };
}

type Result = { key: string; page?: Page<Project>; error?: string };

export function useProjectCatalog(search: string, favoriteKeys: string[] | null, sort: ProjectSort) {
  const actions = useRef<{ more: () => void; refresh: () => void }>(null);
  const favoriteQuery = favoriteKeys === null ? null : JSON.stringify([...favoriteKeys].sort());
  const serverSearch = favoriteQuery === null ? search : "";
  const { field, direction } = favoriteQuery === null ? sort : defaultSort;
  const key = JSON.stringify([serverSearch, favoriteQuery, favoriteQuery === null ? [field, direction] : null]);
  const [result, setResult] = useState<Result>();
  const [pagination, setPagination] = useState<string>();
  const current = result?.key === key ? result : undefined;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const favoriteSet = favoriteQuery === null ? null : new Set(JSON.parse(favoriteQuery) as string[]);
    let depth = 1;
    let loadingMore = false;
    const live = watchLive(async () => {
      const requested = depth;
      try {
        const page = favoriteSet === null
          ? await loadPages(cursor => getProjects(serverSearch, { field, direction }, signal, cursor), requested)
          : await getProjectsByKey([...favoriteSet], signal);
        if (!signal.aborted) setResult({ key, page });
      } catch (cause) {
        if (signal.aborted) return;
        setResult(previous => ({ key, page: previous?.key === key ? previous.page : undefined,
          error: (cause as Error).message }));
        return false;
      } finally {
        if (!signal.aborted && requested === depth && loadingMore) {
          loadingMore = false;
          setPagination(undefined);
        }
      }
    }, event => event.kind === "projects" && (favoriteSet === null ||
      event.projects.some(project => favoriteSet.has(catalogProjectKey(project)))), serverSearch ? 180 : 0);
    actions.current = {
      refresh: live.refresh,
      more: () => {
        if (loadingMore) return;
        loadingMore = true;
        depth++;
        setPagination(key);
        live.refresh();
      },
    };
    return () => {
      live.close();
      controller.abort();
      actions.current = null;
      if (loadingMore) setPagination(previous => previous === key ? undefined : previous);
    };
  }, [key, favoriteQuery, serverSearch, field, direction]);

  const page = current?.page;
  return {
    page: page && favoriteQuery !== null ? {
      ...page, items: page.items.filter(project => matchesProject(project, search)).sort((left, right) => compareProjects(left, right, sort)),
    } : page,
    error: current?.error, loadingMore: pagination === key,
    more: () => { if (!current?.error && page?.next_cursor) actions.current?.more(); },
    retry: () => actions.current?.refresh(),
  };
}
