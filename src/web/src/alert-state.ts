import { useEffect, useState } from "react";
import { loadSeries } from "./api";
import { usePreference } from "./workspace-state";

type AlertEvent = { offset: number; step: number; value: number };
export type Operator = "above" | "below";
export type Rule = {
  id: string; runId: string; runName: string; metric: string;
  threshold: number; operator: Operator; cursor: number; inside: boolean; events: AlertEvent[];
};

export function useAlerts() {
  const [rules, setRules] = usePreference<Rule[]>("metric-alerts", []);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!rules.length) return;
    const controller = new AbortController();
    let busy = false;
    async function refresh() {
      if (busy) return;
      busy = true;
      try {
        const results = await Promise.allSettled(rules.map(async rule => {
          const points = await loadSeries(rule.runId, rule.metric, controller.signal, rule.cursor);
          if (!points.length) return null;
          const events: AlertEvent[] = [];
          let inside = rule.inside;
          for (const point of points) {
            const match = rule.operator === "above" ? point.value > rule.threshold : point.value < rule.threshold;
            if (match && !inside) events.push({ offset: point.offset, step: point.step, value: point.value });
            inside = match;
          }
          return { ...rule, inside, cursor: points.at(-1)!.offset, events: [...rule.events, ...events].slice(-50),
            fresh: events.length };
        }));
        if (controller.signal.aborted) return;
        const changed = results.flatMap(item => item.status === "fulfilled" && item.value ? [item.value] : []);
        if (changed.length) {
          const latest = new Map(changed.map(item => [item.id, item]));
          setRules(current => current.map(item => {
            const update = latest.get(item.id);
            if (!update || update.cursor <= item.cursor) return item;
            const { fresh: _fresh, ...saved } = update;
            void _fresh;
            return saved;
          }));
          const triggered = changed.filter(item => item.fresh);
          if (triggered.length) setNotice(triggered.map(item => `${item.runName} · ${item.metric}`).join("、") + "触发告警");
        }
      } finally {
        busy = false;
      }
    }
    void refresh();
    const timer = window.setInterval(refresh, 4500);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [rules, setRules]);
  return { rules, setRules, notice, clearNotice: () => setNotice("") };
}

