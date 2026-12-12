import { useRef, useState, type HTMLAttributes, type PointerEvent } from "react";
import type { PanelGrip } from "./charts/heading";
import type { VisualPanel } from "./charts/model";

export type PanelOrder = Record<string, string[]>;
type Target = { group: string; id?: string; after?: boolean };

export function orderedPanelIds(ids: string[], saved: string[] = []) {
  return [...new Set([...(Array.isArray(saved) ? saved : []), ...ids])];
}

export function orderPanels(panels: VisualPanel[], saved?: string[]) {
  if (!Array.isArray(saved) || !saved.length) return panels;
  const byId = new Map(panels.map(panel => [panel.id, panel]));
  return orderedPanelIds([...byId.keys()], saved).flatMap(id => {
    const panel = byId.get(id);
    return panel ? [panel] : [];
  });
}

export function movePanel(order: PanelOrder, panel: VisualPanel, target: Target, sourceIds: string[], destinationIds: string[]) {
  const source = orderedPanelIds(sourceIds, order[panel.group]).filter(id => id !== panel.id);
  const destination = target.group === panel.group ? source :
    orderedPanelIds(destinationIds, order[target.group]).filter(id => id !== panel.id);
  const index = target.id ? destination.indexOf(target.id) : -1;
  destination.splice(index < 0 ? destination.length : index + Number(!!target.after), 0, panel.id);
  return { ...order, [panel.group]: source, [target.group]: destination };
}

export function usePanelReorder(onMove: (id: string, target: Target) => void) {
  const drag = useRef<{ id: string; pointer: number; x: number; y: number }>(undefined);
  const [drop, setDrop] = useState<Target>();

  function hit(event: PointerEvent<HTMLDivElement>): Target | undefined {
    const source = drag.current;
    if (source?.pointer !== event.pointerId || Math.hypot(event.clientX - source.x, event.clientY - source.y) < 5) return;
    const node = document.elementFromPoint(event.clientX, event.clientY);
    if (node?.closest("[data-panel-scope]") !== event.currentTarget) return;
    const card = node.closest<HTMLElement>("[data-panel-card]");
    const group = node.closest<HTMLElement>("[data-section-id]")?.dataset.sectionId;
    if (group === undefined) return;
    if (card?.dataset.panelCard !== undefined) {
      if (card.dataset.panelCard === source.id) return;
      const bounds = card.getBoundingClientRect();
      const columns = Number(card.parentElement?.dataset.panelColumns ?? 1);
      const after = columns > 1 ? event.clientX >= bounds.left + bounds.width / 2 :
        event.clientY >= bounds.top + bounds.height / 2;
      return { group, id: card.dataset.panelCard, after };
    }
    if (node.closest(".run-section-heading")) return { group };
  }

  function stop(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = undefined;
    setDrop(undefined);
  }

  function grip(id: string, group: string, shown: string[]): PanelGrip {
    return {
      onPointerDown(event) {
        if (!event.isPrimary || event.button !== 0) return;
        drag.current = { id, pointer: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onKeyDown(event) {
        const offset = ["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 :
          ["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : 0;
        if (!offset) return;
        event.preventDefault();
        const neighbor = shown[shown.indexOf(id) + offset];
        if (neighbor !== undefined) onMove(id, { group, id: neighbor, after: offset > 0 });
      },
    };
  }

  const scope: HTMLAttributes<HTMLDivElement> = {
    onPointerMove(event) {
      if (drag.current?.pointer !== event.pointerId) return;
      const next = hit(event);
      setDrop(current => current?.group === next?.group && current?.id === next?.id &&
        current?.after === next?.after ? current : next);
    },
    onPointerUp(event) {
      const source = drag.current;
      const target = hit(event);
      stop(event);
      if (source && target) onMove(source.id, target);
    },
    onPointerCancel: stop,
    onLostPointerCapture: stop,
    onKeyDown(event) {
      if (event.key !== "Escape" || !drag.current) return;
      drag.current = undefined;
      setDrop(undefined);
    },
  };
  return { drop, grip, scope };
}
