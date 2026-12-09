import { useContext, useEffect, useState } from "react";
import { api, ApiError, type Page, type Project, type ProjectKey, type RunDetailRecord } from "./api";
import { sameProject, watchLive } from "./live";
import { embedded } from "./mount";
import { projectPath } from "./navigation";
import { ProjectPermissions, type ProjectAccess } from "./project-access";

export function readProjectRuns(signal: AbortSignal, entity: string, project: string, search = "", cursor?: string) {
  const query = new URLSearchParams({ search, entity, project });
  if (cursor) query.set("cursor", cursor);
  return api<Page<RunDetailRecord>>("/runs?" + query, { signal });
}

export function useProjectInfo({ entity, project }: ProjectKey) {
  const path = projectPath({ entity, project });
  const [record, setRecord] = useState<Project>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const live = watchLive(async () => {
      try {
        const next = await api<Project>(path, { signal });
        if (!signal.aborted) { setRecord(next); setError(""); }
      } catch (cause) {
        if (signal.aborted) return;
        const missing = cause instanceof ApiError && cause.status === 404;
        if (missing) setRecord(undefined);
        setError((cause as Error).message);
        return missing;
      }
    }, event => event.kind === "projects" && event.projects.some(item => sameProject(item, { entity, project })));
    return () => { live.close(); controller.abort(); };
  }, [path, entity, project]);
  return { project: record, error, setProject: setRecord };
}

export function useProjectEditAccess({ entity, project }: ProjectKey) {
  const { can_save } = useContext(ProjectPermissions);
  const [allowed, setAllowed] = useState<string>();
  const query = new URLSearchParams({ entity, project }).toString();
  useEffect(() => {
    if (!embedded || !can_save) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetch("/api/v2/visualization/context?" + query, { signal })
      .then(async response => {
        if (!response.ok || signal.aborted) return;
        const context: ProjectAccess = await response.json();
        if (!signal.aborted) setAllowed(context.can_save ? query : undefined);
      }).catch(() => {});
    return () => controller.abort();
  }, [can_save, query]);
  return can_save && (!embedded || allowed === query);
}
