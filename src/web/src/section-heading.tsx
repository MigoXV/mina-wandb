import type { ButtonHTMLAttributes, ReactNode } from "react";
import { VisualIcon } from "./charts/icon";

export function SectionHeading({ title, count, expanded, onToggle, grip, controls, children }: {
  title: string;
  count: number;
  expanded: boolean;
  onToggle: () => void;
  grip: ButtonHTMLAttributes<HTMLButtonElement>;
  controls: ReactNode;
  children?: ReactNode;
}) {
  return <header className="run-section-heading">
    <button {...grip} type="button" className="icon-button section-grip"
      aria-label={`拖动 ${title}`} title="拖动或用上下方向键排序">
      <VisualIcon name="grip" size={20} />
    </button>
    <h3><button type="button" className="run-section-toggle" aria-expanded={expanded} onClick={onToggle}>
      <VisualIcon name="chevron" size={16} />
      <span className="run-section-label" title={title}>{title}</span>
      <span className="run-section-count" aria-label={`${count} 个面板`}>{count}</span>
    </button></h3>
    {controls}
    {children}
  </header>;
}
