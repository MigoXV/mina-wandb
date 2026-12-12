import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { isRunPreference, TaskPreferences, type Preferences } from "./account-preferences";
import { Modal } from "./dialogs";
import { embedded } from "./mount";
import { navigate, localHref, projectPath, readWorkspaceUrl } from "./navigation";
import type { ProjectKey } from "./api";
import { defaultSettings, isChartRangeKey, type VisualPanel, type PanelOptions } from "./charts/model";
import { isSmoothingMethod } from "./charts/smoothing";
import { asObject } from "./run-visual-data";

type Configuration = {
  schema_version: 1;
  selected_run_ids: string[];
  baseline_run_id: string | null;
  layout: Record<string, unknown>;
  sections: Record<string, unknown>[];
  panels: Record<string, unknown>[];
  filters: Record<string, unknown>;
};
type Item = { id: string; name: string; version: number; is_default: boolean };
type RecordView = Item & { configuration: Configuration };
type Page = { items: Item[]; default_view_id: string | null };
const Actions = createContext<(() => void) | null>(null);

async function request<T>(path: string, signal?: AbortSignal, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    signal,
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(
      response.status === 409
        ? "视图已更新。当前编辑已保留，可另存或重新载入。"
        : typeof error.detail === "string"
          ? error.detail
          : "账号视图请求失败。",
    );
  }
  return response.json();
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
const stringValue = (value: unknown) => (typeof value === "string" ? value : "");
const panelOrder = (value: unknown) => Object.fromEntries(
  Object.entries(asObject(value)).map(([group, ids]) => [group, strings(ids)]),
);

function options(value: unknown): PanelOptions {
  const data = asObject(value);
  const result: PanelOptions = {};
  for (const key of ["title", "expression", "xLabel", "yLabel"] as const)
    if (typeof data[key] === "string") result[key] = data[key];
  for (const key of ["raw", "logarithmic"] as const)
    if (typeof data[key] === "boolean") result[key] = data[key];
  for (const key of ["smoothing", "xMin", "xMax", "yMin", "yMax", "maxRuns"] as const)
    if (typeof data[key] === "number") result[key] = data[key];
  if (isSmoothingMethod(data.smoothingMethod)) result.smoothingMethod = data.smoothingMethod;
  if (data.axis === "timestamp" || data.axis === "globalStep") result.axis = data.axis;
  if (data.axis === "field" && typeof data.axisField === "string" && data.axisField) {
    result.axis = data.axis;
    result.axisField = data.axisField;
  }
  if (typeof data.xRangeAxis === "string" && isChartRangeKey(data.xRangeAxis)) result.xRangeAxis = data.xRangeAxis;
  if (
    data.legend === "none" ||
    data.legend === "top" ||
    data.legend === "bottom" ||
    data.legend === "left" ||
    data.legend === "right"
  )
    result.legend = data.legend;
  if (data.fontSize === 10 || data.fontSize === 12 || data.fontSize === 14) result.fontSize = data.fontSize;
  if (
    data.groupBy === "none" ||
    data.groupBy === "project" ||
    data.groupBy === "model_name" ||
    data.groupBy === "precision" ||
    data.groupBy === "strategy"
  )
    result.groupBy = data.groupBy;
  if (Array.isArray(data.metrics)) result.metrics = strings(data.metrics);
  return result;
}

// schema v1 stored scalar IDs as a JSON tuple of metric name and loader index.
function metricName(id: string) {
  if (!id.startsWith("[")) return id;
  try {
    const key = JSON.parse(id);
    return Array.isArray(key) && typeof key[0] === "string" ? key[0] : id;
  } catch {
    return id;
  }
}

function unpack(config: Configuration, scope: string): Preferences {
  const values: Preferences = {};
  for (const [key, raw] of Object.entries(asObject(config.layout.wandb))) {
    if (key.startsWith("run-filter/")) {
      values[key] = stringValue(raw);
      continue;
    }
    if (key.startsWith("run-sections/")) {
      values[key] = Object.fromEntries(Object.entries(asObject(raw)).filter(([, open]) => typeof open === "boolean"));
      continue;
    }
    if (!key.startsWith("run-layout/")) continue;
    const run = asObject(raw);
    values[key] = {
      reportedPrefixes: run.reportedPrefixes === true,
      sections: Array.isArray(run.sections)
        ? run.sections.filter((s) => typeof s?.id === "string" && typeof s.title === "string")
        : [],
      panels: Array.isArray(run.panels)
        ? run.panels
            .filter(
              (p) => typeof p?.id === "string" && typeof p.metric === "string" && typeof p.group === "string",
            )
            .map((p) => ({ ...p, options: options(p.options) }))
        : [],
      defaults: { ...defaultSettings, ...options(run.defaults) },
      order: strings(run.order),
      panelOrder: panelOrder(run.panelOrder),
      hidden: strings(run.hidden),
    };
  }
  values["panels" + scope] = config.panels.flatMap((panel) => {
    const metric = stringValue(panel.metric_id) || stringValue(panel.metric);
    if (!metric) return [];
    return [
      {
        id: stringValue(panel.id) || metric,
        metric: metricName(metric),
        group: stringValue(panel.section_id).replace(/^group:/, "") || "指标",
        options: {
          ...options(panel.settings),
          ...(typeof panel.title === "string" ? { title: panel.title } : {}),
        },
        ...(typeof panel.visual === "string" ? { visual: panel.visual } : {}),
        ...(panel.moved ? { moved: true } : {}),
      },
    ];
  });
  values["section-order" + scope] = config.sections.map((s) => String(s.name ?? s.id));
  values["panel-order" + scope] = panelOrder(config.layout.panel_order);
  values["collapsed-groups" + scope] = Object.fromEntries(
    config.sections
      .filter((s) => typeof s.collapsed === "boolean")
      .map((s) => [String(s.name ?? s.id), !s.collapsed]),
  );
  const settings = options(config.layout.settings);
  values["axis" + scope] = settings.axis ?? "globalStep";
  values["axis-field" + scope] = settings.axisField;
  values["smoothing" + scope] = settings.smoothing ?? 0;
  values["smoothing-method" + scope] = settings.smoothingMethod;
  values["axis-ranges" + scope] = asObject(config.layout.settings).axisRanges;
  values["hidden-panels" + scope] = strings(config.layout.removed_metrics).map(metricName);
  values["metric-search" + scope] = stringValue(config.filters.panel_search);
  values["run-search" + scope] = stringValue(config.filters.run_search);
  return values;
}

function pack(
  values: Preferences,
  scope: string,
  selected: string[],
  previous?: Configuration,
): Configuration {
  const order = (values["section-order" + scope] ?? []) as string[];
  const open = (values["collapsed-groups" + scope] ?? {}) as Record<string, boolean>;
  const panels = (values["panels" + scope] ?? []) as VisualPanel[];
  const baseline = previous?.baseline_run_id;
  return {
    schema_version: 1,
    selected_run_ids: selected,
    baseline_run_id: baseline && selected.includes(baseline) ? baseline : null,
    layout: {
      ...previous?.layout,
      settings: {
        ...asObject(previous?.layout.settings),
        axis: values["axis" + scope] || "globalStep",
        axisField: values["axis-field" + scope],
        smoothing: values["smoothing" + scope] || 0,
        smoothingMethod: values["smoothing-method" + scope],
        axisRanges: values["axis-ranges" + scope],
      },
      removed_metrics: values["hidden-panels" + scope] ?? [],
      panel_order: values["panel-order" + scope] ?? {},
      wandb: Object.fromEntries(Object.entries(values).filter(([key]) => isRunPreference(key))),
    },
    sections: [...new Set([...order, ...Object.keys(open)])].map((id) => ({
      ...previous?.sections.find((section) => (section.name ?? section.id) === id),
      id,
      name: id,
      ...(id in open ? { collapsed: !open[id] } : {}),
    })),
    panels: panels.map((p) => ({
      ...previous?.panels.find((panel) => panel.id === p.id),
      id: p.id,
      metric_id: p.metric,
      section_id: p.group,
      settings: p.options,
      visual: p.visual,
      moved: p.moved,
    })),
    filters: {
      ...previous?.filters,
      panel_search: values["metric-search" + scope] ?? "",
      run_search: values["run-search" + scope] ?? "",
    },
  };
}

export function AccountViewButton() {
  const show = useContext(Actions);
  return show ? (
    <button type="button" onClick={show}>
      个人视图
    </button>
  ) : null;
}

export function AccountViews({ scope, children }: { scope?: ProjectKey; children: ReactNode }) {
  if (!embedded || scope?.entity !== "mina") return children;
  return (
    <TaskViews key={scope.project} scope={scope}>
      {children}
    </TaskViews>
  );
}

function TaskViews({ scope, children }: { scope: ProjectKey; children: ReactNode }) {
  const [path, setPath] = useState("");
  const [writer, setWriter] = useState(false);
  const [items, setItems] = useState<Item[]>([]);
  const [saved, setSaved] = useState<RecordView>();
  const [values, setValues] = useState<Preferences>({});
  const [dialog, setDialog] = useState(false);
  const [name, setName] = useState("");
  const [isDefault, setDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const pending = useRef({ key: "", id: "" });
  const controller = useRef<AbortController | null>(null);
  const resource = projectPath(scope);

  const restore = useCallback((record: RecordView, initial: boolean) => {
    setSaved(record);
    setName(record.name);
    setDefault(record.is_default);
    setValues(unpack(record.configuration, resource));
    const target = readWorkspaceUrl();
    if (
      initial &&
      (target.searchParams.has("run") ||
        target.searchParams.has("hiddenRun") ||
        target.searchParams.has("selection"))
    )
      return;
    target.searchParams.delete("run");
    target.searchParams.delete("hiddenRun");
    target.searchParams.delete("selection");
    const mode = record.configuration.layout.selection;
    if (mode === "all") {
      const hidden = record.configuration.filters.hidden_runs;
      if (Array.isArray(hidden)) hidden.forEach((id) => target.searchParams.append("hiddenRun", String(id)));
    } else {
      target.searchParams.set("selection", "custom");
      record.configuration.selected_run_ids.forEach((id) => target.searchParams.append("run", id));
    }
    navigate(localHref(target), { replace: true, origin: history.state?.workspaceOrigin });
  }, [resource]);

  useEffect(() => {
    const abort = new AbortController();
    controller.current = abort;
    void (async () => {
      const context = await request<{ task_id: string | null; can_save: boolean }>(
        "/api/v2/visualization/context?" +
          new URLSearchParams({ entity: scope.entity, project: scope.project }),
        abort.signal,
      );
      if (!context.task_id) return;
      const base = "/api/v2/me/tasks/" + encodeURIComponent(context.task_id) + "/training-views";
      setPath(base);
      setWriter(context.can_save);
      const page = await request<Page>(base, abort.signal);
      setItems(page.items);
      if (page.default_view_id) {
        const record = await request<RecordView>(base + "/" + page.default_view_id, abort.signal);
        if (!abort.signal.aborted) restore(record, true);
      }
    })()
      .catch((reason) => {
        if (!abort.signal.aborted) setError(reason.message);
      })
      .finally(() => {
        if (!abort.signal.aborted) setReady(true);
      });
    return () => abort.abort();
  }, [restore, scope.entity, scope.project]);

  async function perform(action: "save" | "copy" | "load" | "delete", item?: Item) {
    setBusy(true);
    setError("");
    const signal = controller.current?.signal;
    try {
      if (action === "load" && item) {
        const record = await request<RecordView>(path + "/" + item.id, signal);
        if (!signal?.aborted) restore(record, false);
      } else {
        const { searchParams: query } = readWorkspaceUrl();
        const selected = [...new Set(query.getAll("run"))];
        const config = pack(values, resource, selected, saved?.configuration);
        config.layout.selection = selected.length || query.get("selection") === "custom" ? "custom" : "all";
        config.filters.hidden_runs = query.getAll("hiddenRun");
        const update = action === "save" && saved;
        const deleting = action === "delete" && item;
        const url = path + (deleting ? "/" + item.id + "/delete" : update ? "/" + saved.id : "");
        const body = deleting
          ? { expected_version: item.version }
          : {
              name,
              is_default: isDefault,
              configuration: config,
              ...(update ? { expected_version: saved.version } : {}),
            };
        const key = JSON.stringify([url, body]);
        if (pending.current.key !== key) pending.current = { key, id: crypto.randomUUID() };
        const result = await request<RecordView>(url, signal, update ? "PUT" : "POST", {
          ...body,
          request_id: pending.current.id,
        });
        pending.current.key = "";
        if (!deleting) {
          setSaved(result);
          setName(result.name);
        } else if (item.id === saved?.id) {
          setSaved(undefined);
          setName("");
          setDefault(false);
        }
        setItems((await request<Page>(path, signal)).items);
      }
      setDialog(false);
    } catch (reason) {
      if (!signal?.aborted) setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!ready)
    return (
      <p role="status" className="notice">
        正在读取可视化工作台…
      </p>
    );
  if (!path)
    return (
      <>
        {error && <p role="alert" className="workspace-feedback">{error}</p>}
        {children}
      </>
    );
  return (
    <TaskPreferences.Provider value={{ values, change: setValues }}>
      <Actions.Provider value={() => setDialog(true)}>
        {children}
        {error && !dialog && (
          <p role="alert" className="workspace-feedback">
            {error}
          </p>
        )}
        {dialog && (
          <Modal title="个人视图" closeDisabled={busy} onClose={() => setDialog(false)}>
            <div className="dialog-body">
              {items.map((item) => (
                <div key={item.id} className="project-form-actions">
                  <button disabled={busy} onClick={() => void perform("load", item)}>
                    {item.name}
                    {item.is_default ? " · 默认" : ""}
                  </button>
                  {writer && (
                    <button
                      disabled={busy}
                      onClick={() => {
                        if (confirm("删除个人视图「" + item.name + "」？")) void perform("delete", item);
                      }}
                    >
                      删除
                    </button>
                  )}
                </div>
              ))}
              {writer && (
                <>
                  <label>
                    视图名称
                    <input value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
                  </label>
                  <label>
                    <input
                      type="checkbox"
                      checked={isDefault}
                      onChange={(e) => setDefault(e.target.checked)}
                    />
                    默认视图
                  </label>
                  <div className="project-form-actions">
                    {saved && (
                      <button disabled={busy || !name.trim()} onClick={() => void perform("copy")}>
                        另存为
                      </button>
                    )}
                    <button
                      className="primary-button"
                      disabled={busy || !name.trim()}
                      onClick={() => void perform("save")}
                    >
                      保存视图
                    </button>
                  </div>
                </>
              )}
              {error && <p role="alert">{error}</p>}
            </div>
          </Modal>
        )}
      </Actions.Provider>
    </TaskPreferences.Provider>
  );
}
