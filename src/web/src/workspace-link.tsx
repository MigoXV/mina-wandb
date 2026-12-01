import { workspacePermalink, engineBase } from "./mount";
import type { AnchorHTMLAttributes } from "react";
import { navigate } from "./navigation";

export function WorkspaceLink({ href, origin, replace, back, onClick, ...props }: AnchorHTMLAttributes<HTMLAnchorElement> & {
  href: string; origin?: string; replace?: boolean; back?: boolean;
}) {
  return <a {...props} href={engineBase ? workspacePermalink(href) : href} onClick={event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    onClick?.(event);
    if (event.defaultPrevented) return;
    event.preventDefault();
    if (back && history.state?.workspaceOrigin === href) history.back();
    else navigate(href, { origin, replace });
  }} />;
}
