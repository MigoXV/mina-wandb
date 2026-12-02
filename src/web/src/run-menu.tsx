import { useId, useRef, type ReactNode } from "react";
import { VisualIcon } from "./charts/icon";

export function RunMenu({ label, children }: { label: string; children: ReactNode }) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  return <>
    <button ref={trigger} type="button" className="icon-button" aria-label={label} title={label} popoverTarget={id}>
      <VisualIcon name="more" />
    </button>
    <div id={id} ref={menu} popover="auto" className="directory-menu run-action-menu" aria-label={label}
      onToggle={event => {
        if (event.newState !== "open" || !trigger.current) return;
        const popup = event.currentTarget;
        const anchor = trigger.current.getBoundingClientRect();
        const below = anchor.bottom + 4;
        const above = anchor.top - popup.offsetHeight - 4;
        const right = Math.min(Math.max(8, innerWidth - anchor.right), innerWidth - popup.offsetWidth - 8);
        popup.style.right = right + "px";
        popup.style.top = Math.max(8, below + popup.offsetHeight <= innerHeight - 8 ? below : above) + "px";
        popup.querySelector<HTMLElement>("button:not(:disabled), a[href]")?.focus({ preventScroll: true });
      }}
      onClick={event => { if ((event.target as Element).closest("button, a[href]")) menu.current?.hidePopover(); }}>{children}</div>
  </>;
}
