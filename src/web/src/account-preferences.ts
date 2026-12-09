import { createContext, type Dispatch, type SetStateAction } from "react";

export type Preferences = Record<string, unknown>;
export const TaskPreferences = createContext<{
  values: Preferences;
  change: Dispatch<SetStateAction<Preferences>>;
} | null>(null);

export const isRunPreference = (key: string) => /^run-(layout|filter|sections)\//.test(key);

export function isLayoutKey(key: string) {
  return (
    /^(?:panels|hidden-panels|section-order|panel-order|axis|axis-field|axis-ranges|smoothing|smoothing-method|metric-search|run-search|collapsed-groups)\/projects\//.test(
      key,
    ) || isRunPreference(key)
  );
}
