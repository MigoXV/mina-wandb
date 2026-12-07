import { useCallback, useContext, useSyncExternalStore } from "react";
import { TaskPreferences } from "./account-preferences";
import type { ProjectKey } from "./api";
import { smoothingSettings, type Smoothing } from "./charts/smoothing";
import { projectPath } from "./navigation";

const changes = new EventTarget();
const currentSettings = new Map<string, string>();

export function useProjectSmoothing(project: ProjectKey) {
  const account = useContext(TaskPreferences);
  const useAccount = !!account;
  const path = projectPath(project);
  const valueKey = "smoothing" + path;
  const methodKey = "smoothing-method" + path;
  const storageKey = "mina-wandb:" + valueKey;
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
  const saved = local && typeof local === "object" ? local as Partial<Smoothing> : null;
  const settings = account
    ? smoothingSettings(account.values[valueKey], account.values[methodKey])
    : smoothingSettings(saved?.smoothing ?? local, saved?.smoothingMethod);
  function setSettings(next: Smoothing) {
    if (account) {
      account.change(previous => ({ ...previous, [valueKey]: next.smoothing, [methodKey]: next.smoothingMethod }));
      return;
    }
    const serialized = JSON.stringify(next);
    currentSettings.set(storageKey, serialized);
    try { localStorage.setItem(storageKey, serialized); }
    catch { /* The live project setting is still available in this session. */ }
    changes.dispatchEvent(new Event(storageKey));
  }
  return [settings, setSettings] as const;
}
