import type { ButtonHTMLAttributes, ReactNode } from "react";
import { VisualIcon } from "./icon";

export type PanelGrip = ButtonHTMLAttributes<HTMLButtonElement>;

export function PanelHeading({ title, grip, actions, children }: {
  title: string; grip?: PanelGrip; actions?: ReactNode; children?: ReactNode;
}) {
  if (!grip) return <header><h3 title={title}>{title}</h3>{children}{actions}</header>;
  return <header className="panel-heading">
    <div className="panel-control-row">
      <button {...grip} className="icon-button panel-grip" type="button"
        title="拖动或用方向键排序" aria-label={`调整面板顺序 ${title}`}
        aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight">
        <VisualIcon name="grip" />
      </button>
      <div className="panel-heading-actions">{children}{actions}</div>
    </div>
    <h3 title={title}>{title}</h3>
  </header>;
}
