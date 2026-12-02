import { useEffect, useRef, useState } from "react";
import { api, ApiError, loadPages, type Page, type Project, type ProjectKey, type ProjectSummary } from "./api";
import { watchLive } from "./live";
import { projectPath } from "./navigation";

export const catalogSearchKey = "mina-wandb:project-search";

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

function getProjects(search: string, signal: AbortSignal, cursor?: string) {
  const query = new URLSearchParams({ search });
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

export function useProjectCatalog(search: string, favoriteKeys: string[] | null) {
  const actions = useRef<{ more: () => void; refresh: () => void }>(null);
  const favoriteQuery = favoriteKeys === null ? null : JSON.stringify([...favoriteKeys].sort());
  const serverSearch = favoriteQuery === null ? search : "";
  const key = JSON.stringify([serverSearch, favoriteQuery]);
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
          ? await loadPages(cursor => getProjects(serverSearch, signal, cursor), requested)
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
  }, [key, favoriteQuery, serverSearch]);

  const page = current?.page;
  return {
    page: page && favoriteQuery !== null ? { ...page, items: page.items.filter(project => matchesProject(project, search)) } : page,
    error: current?.error, loadingMore: pagination === key,
    more: () => { if (!current?.error && page?.next_cursor) actions.current?.more(); },
    retry: () => actions.current?.refresh(),
  };
}
