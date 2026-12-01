// The same build serves SDK links at / and the authenticated Mina mount.
export const engineBase = location.pathname.startsWith("/visual-engine/") ? "/visual-engine" : "";
export const embedded = Boolean(engineBase) && parent !== window;

export function engineHref(path: string) {
  return engineBase + path;
}

export function workspacePermalink(path: string) {
  if (!engineBase) return new URL(path, location.origin).href;
  return new URL("/runs?" + new URLSearchParams({ workspace: path }), location.origin).href;
}
