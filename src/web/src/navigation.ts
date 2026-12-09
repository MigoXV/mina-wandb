import { useSyncExternalStore } from "react";
import type { ProjectKey } from "./api";

import { embedded, engineBase, engineHref } from "./mount";

const event = "mina-wandb:navigate";
export const projectDirectoryHref = embedded ? "/" : "/projects";

function subscribe(callback: () => void) {
  window.addEventListener("popstate", callback);
  window.addEventListener(event, callback);
  return () => {
    window.removeEventListener("popstate", callback);
    window.removeEventListener(event, callback);
  };
}

export function navigate(href: string, options: { replace?: boolean; origin?: string } = {}) {
  const state = options.origin ? { workspaceOrigin: options.origin } : null;
  if (options.replace) history.replaceState(state, "", engineHref(href));
  else history.pushState(state, "", engineHref(href));
  window.dispatchEvent(new Event(event));
}

export function useWorkspaceUrl() {
  const href = useSyncExternalStore(subscribe, () => location.href);
  return readWorkspaceUrl(href);
}

export function readWorkspaceUrl(href = location.href) {
  const url = new URL(href);
  url.pathname = url.pathname.slice(engineBase.length) || "/";
  return url;
}

export function localHref(url: URL) {
  return url.pathname + url.search;
}

export function projectHref(key: ProjectKey) {
  return "/?" + new URLSearchParams({ entity: key.entity, project: key.project }).toString();
}

export function projectPath(key: ProjectKey) {
  return "/projects/" + encodeURIComponent(key.entity) + "/" + encodeURIComponent(key.project);
}

export function projectScope(query: URLSearchParams): ProjectKey | undefined {
  const entity = query.get("entity");
  const project = query.get("project");
  return entity && project ? { entity, project } : undefined;
}

export function sdkRoute(path: string) {
  const route = /^\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9_-]{1,128})(?:\/runs\/([A-Za-z0-9_-]{1,128}))?\/?$/.exec(path);
  if (!route || (route[1] === "runs" && !route[3])) return;
  const [, entity, project, run] = route;
  return { entity, project, run };
}

export function compareHref(url: URL) {
  const query = new URLSearchParams(url.search);
  query.delete("tab");
  query.delete("view");
  return "/?" + query.toString();
}

export type ProjectView = "workspace" | "overview" | "comparison";

export function projectView(query: URLSearchParams): ProjectView {
  const selected = query.get("projectView");
  return selected === "overview" || selected === "comparison" ? selected : "workspace";
}

export function projectViewHref(url: URL, view: ProjectView) {
  const target = new URL(compareHref(url), url.origin);
  if (view === "workspace") target.searchParams.delete("projectView");
  else target.searchParams.set("projectView", view);
  return localHref(target);
}

export function workspaceRunsHref(url: URL, ids: readonly string[]) {
  const target = new URL(projectViewHref(url, "workspace"), url.origin);
  target.searchParams.delete("run");
  target.searchParams.delete("hiddenRun");
  target.searchParams.set("selection", "custom");
  ids.forEach(id => target.searchParams.append("run", id));
  return localHref(target);
}

export const runTabs = [["charts", "图表"], ["overview", "概览"], ["model", "模型"], ["logs", "日志"]] as const;
export type RunTab = typeof runTabs[number][0];

export function runHref(id: string, workspaceHref: string, tab: RunTab = "charts") {
  const query = new URLSearchParams(workspaceHref.split("?")[1]);
  if (tab !== "charts") query.set("tab", tab);
  else query.delete("tab");
  return "/runs/" + encodeURIComponent(id) + (query.size ? "?" + query : "");
}
