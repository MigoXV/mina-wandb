import { defaultSettings, panelTitle, type ChartSettings, type VisualPanel } from "./charts/model";
import { reportedMetrics, reportedVisual, reportedVisualGroup, withReportedGroup } from "./chart-catalog";
import { defaultPanel, orderSectionGroups, panelGroup } from "./workspace-state";
import type { VisualCatalog } from "./run-visual-data";
import { orderPanels, type PanelOrder } from "./panel-reorder";

export type RunSection = { id: string; title: string; pinned?: boolean; columns?: number; sort?: boolean; hidden?: boolean };
export type RunLayout = {
  reportedPrefixes?: true;
  sections: RunSection[];
  order: string[];
  panelOrder?: PanelOrder;
  panels: VisualPanel[];
  hidden: string[];
  defaults: ChartSettings;
};

export const initialRunLayout: RunLayout = {
  reportedPrefixes: true, sections: [], order: [], panels: [], hidden: [], defaults: defaultSettings,
};

const sectionPrefix = "metric:";

export function updateRunLayout(layout: RunLayout, visuals: VisualCatalog): RunLayout {
  if (layout.reportedPrefixes) return layout;
  return {
    ...layout,
    reportedPrefixes: true,
    sections: layout.sections.filter(section => !section.id.startsWith("visual:")),
    order: layout.order.filter(id => !id.startsWith("visual:")),
    panels: layout.panels.map(panel => {
      const previousPrefix = panel.metric.match(/^([^/_]+)[/_]/)?.[1] || "指标";
      if (!panel.group.startsWith("visual:") && (panel.visual || panel.group !== sectionPrefix + previousPrefix)) return panel;
      const key = (panel.visual && visuals.settings.charts?.[panel.metric]?.name) || panel.metric;
      return { ...panel, group: sectionPrefix + (panel.visual ? reportedVisualGroup(key, panel.visual) : panelGroup(key)) };
    }),
  };
}

export function visualPanel(item: VisualCatalog["items"][number], visuals: VisualCatalog): VisualPanel {
  const { group, title } = reportedVisual(item, visuals);
  return { id: "visual:" + item.kind + ":" + item.key, metric: item.key, group: sectionPrefix + group, visual: item.kind,
    options: { title } };
}

export function scalarPanel(metric: string): VisualPanel {
  const panel = defaultPanel(metric);
  return { ...panel, group: sectionPrefix + panel.group };
}

export function runSections(metrics: string[], visuals: VisualCatalog, layout: RunLayout) {
  const sections = new Map(layout.sections.map(section => [section.id, section]));
  const cards = new Map<string, VisualPanel>();
  const reported = new Set<string>();
  function addReported(panel: VisualPanel) {
    if (!sections.has(panel.group)) sections.set(panel.group, { id: panel.group, title: panel.group.slice(sectionPrefix.length) });
    reported.add(panel.group);
    cards.set(panel.id, panel);
  }
  for (const metric of reportedMetrics(metrics, visuals)) {
    addReported(scalarPanel(metric));
  }
  for (const item of visuals.items) {
    addReported(visualPanel(item, visuals));
  }
  for (const saved of layout.panels) {
    const name = (saved.visual && visuals.settings.charts?.[saved.metric]?.name) || saved.metric;
    const group = saved.visual ? sectionPrefix + reportedVisualGroup(name, saved.visual) : saved.group;
    const panel = withReportedGroup(saved, name, group, sectionPrefix);
    if (panel.group.startsWith(sectionPrefix) && !sections.has(panel.group)) {
      sections.set(panel.group, { id: panel.group, title: panel.group.slice(sectionPrefix.length) });
    }
    cards.set(panel.id, panel);
  }
  for (const id of layout.hidden) cards.delete(id);
  const members = new Map<string, VisualPanel[]>();
  for (const panel of cards.values()) {
    const group = members.get(panel.group) ?? [];
    group.push(panel);
    members.set(panel.group, group);
  }
  const order = orderSectionGroups(layout.order, [...sections.keys()], sectionPrefix);
  return order.flatMap(id => {
    const section = sections.get(id);
    if (!section || section.hidden) return [];
    const panels = orderPanels(members.get(id) ?? [], layout.panelOrder?.[id]);
    if (id.startsWith(sectionPrefix) && !reported.has(id) && !panels.length) return [];
    if (section.sort) panels.sort((a, b) => panelTitle(a).localeCompare(panelTitle(b)));
    return [{ ...section, panels }];
  }).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned));
}

export function withSection(layout: RunLayout, section: RunSection): RunLayout {
  const { id, title, pinned, columns, sort, hidden } = section;
  return { ...layout, sections: [...layout.sections.filter(item => item.id !== id), { id, title, pinned, columns, sort, hidden }] };
}

export function withPanel(layout: RunLayout, panel: VisualPanel): RunLayout {
  return { ...layout, panels: [...layout.panels.filter(item => item.id !== panel.id), panel],
    hidden: layout.hidden.filter(id => id !== panel.id) };
}
