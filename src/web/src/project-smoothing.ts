import { useCallback, useContext, useSyncExternalStore } from "react";
import { TaskPreferences } from "./account-preferences";
import type { ProjectKey } from "./api";
import { isChartRangeKey, validAxisRange, type AxisRange, type ProjectChartRanges } from "./charts/model";
import { smoothingSettings, type Smoothing } from "./charts/smoothing";
import { projectPath } from "./navigation";

const changes = new EventTarget();
const currentSettings = new Map<string, string>();

function useProjectChartStorage(key: string, useAccount: boolean) {
  const storageKey = "mina-wandb:" + key;
  const subscribe = useCallback((notify: () => void) => {
    function sync(event: StorageEvent) {
      if (event.key !== storageKey && event.key !== null) return;
      currentSettings.delete(storageKey);
      notify();
    }
    if (useAccount) return () => {};
    changes.addEventListener(storageKey, notify);
    window.addEventListener("storage", sync);
    return () => {
      changes.removeEventListener(storageKey, notify);
      window.removeEventListener("storage", sync);
    };
  }, [storageKey, useAccount]);
  const snapshot = useCallback(() => {
    try { return currentSettings.get(storageKey) ?? localStorage.getItem(storageKey); }
    catch { return currentSettings.get(storageKey) ?? null; }
  }, [storageKey]);
  const stored = useSyncExternalStore(subscribe, snapshot);
  let local: unknown;
  try { local = stored === null ? null : JSON.parse(stored); }
  catch { local = null; }
  function write(next: unknown) {
    const serialized = JSON.stringify(next);
    currentSettings.set(storageKey, serialized);
    try { localStorage.setItem(storageKey, serialized); }
    catch { /* The live project setting is still available in this session. */ }
    changes.dispatchEvent(new Event(storageKey));
  }
  return [local, write] as const;
}

export function useProjectSmoothing(project: ProjectKey) {
  const account = useContext(TaskPreferences);
  const path = projectPath(project);
  const valueKey = "smoothing" + path;
  const methodKey = "smoothing-method" + path;
  const [local, write] = useProjectChartStorage(valueKey, !!account);
  const saved = local && typeof local === "object" ? local as Partial<Smoothing> : null;
  const settings = account
    ? smoothingSettings(account.values[valueKey], account.values[methodKey])
    : smoothingSettings(saved?.smoothing ?? local, saved?.smoothingMethod);
  function setSettings(next: Smoothing) {
    if (account) {
      account.change(previous => ({ ...previous, [valueKey]: next.smoothing, [methodKey]: next.smoothingMethod }));
      return;
    }
    write(next);
  }
  return [settings, setSettings] as const;
}

export function useProjectChartRanges(project: ProjectKey) {
  const account = useContext(TaskPreferences);
  const key = "axis-ranges" + projectPath(project);
  const [local, write] = useProjectChartStorage(key, !!account);
  const stored = account ? account.values[key] : local;
  const ranges: ProjectChartRanges = {};
  if (stored && typeof stored === "object") {
    for (const [axis, value] of Object.entries(stored)) {
      if (!isChartRangeKey(axis)) continue;
      if (!value || typeof value !== "object") continue;
      const { min, max } = value as AxisRange;
      if (validAxisRange({ min, max })) ranges[axis] = { min, max };
    }
  }
  return [ranges, (next: ProjectChartRanges) => {
    if (account) account.change(previous => ({ ...previous, [key]: next }));
    else write(next);
  }] as const;
}
