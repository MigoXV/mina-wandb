import { useRef, useState, type ButtonHTMLAttributes, type HTMLAttributes, type PointerEvent } from "react";

export function moveSection(order: string[], from: string, to: string) {
  const next = order.filter(id => id !== from);
  next.splice(order.indexOf(to), 0, from);
  return next;
}

export function useSectionReorder(order: string[], onMove: (from: string, to: string) => void,
  canMove?: (from: string, to: string) => boolean) {
  const drag = useRef<{ id: string; pointer: number; y: number }>(undefined);
  const [drop, setDrop] = useState<{ id: string; edge: "before" | "after" }>();

  function isTarget(from: string, to: string) {
    return from !== to && order.includes(to) && (canMove?.(from, to) ?? true);
  }

  function target(event: PointerEvent<HTMLDivElement>) {
    const source = drag.current;
    if (source?.pointer !== event.pointerId || Math.abs(event.clientY - source.y) < 5) return;
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-section-id]");
    const id = row?.dataset.sectionId;
    if (id !== undefined && row?.closest("[data-section-scope]") === event.currentTarget
      && isTarget(source.id, id)) return id;
  }

  function stop(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = undefined;
    setDrop(undefined);
  }

  function grip(id: string): ButtonHTMLAttributes<HTMLButtonElement> {
    return {
      onPointerDown(event) {
        if (!event.isPrimary || event.button !== 0) return;
        drag.current = { id, pointer: event.pointerId, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      },
      onKeyDown(event) {
        const offset = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (!offset) return;
        event.preventDefault();
        const to = order[order.indexOf(id) + offset];
        if (to !== undefined && isTarget(id, to)) onMove(id, to);
      },
    };
  }

  const scope: HTMLAttributes<HTMLDivElement> = {
    onPointerMove(event) {
      const source = drag.current;
      if (source?.pointer !== event.pointerId) return;
      const to = target(event);
      const edge = order.indexOf(source.id) > order.indexOf(to ?? "") ? "before" : "after";
      setDrop(current => to === undefined ? undefined :
        current?.id === to && current.edge === edge ? current : { id: to, edge });
    },
    onPointerUp(event) {
      const source = drag.current;
      const to = target(event);
      stop(event);
      if (source && to !== undefined) onMove(source.id, to);
    },
    onPointerCancel: stop,
    onLostPointerCapture: stop,
  };

  return { grip, drop, scope };
}
