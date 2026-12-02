export function chartPalette(host: HTMLElement) {
  const style = getComputedStyle(host);
  return {
    background: style.getPropertyValue("--surface").trim(),
    text: style.getPropertyValue("--text-primary").trim(),
    muted: style.getPropertyValue("--text-secondary").trim(),
    grid: style.getPropertyValue("--border").trim(),
    border: style.getPropertyValue("--border-strong").trim(),
    accent: style.getPropertyValue("--accent-strong").trim(),
    scheme: style.colorScheme === "dark" ? "dark" : "light",
  };
}

export function watchChartPalette(host: HTMLElement, update: (palette: ReturnType<typeof chartPalette>) => void) {
  const observer = new MutationObserver(() => update(chartPalette(host)));
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  update(chartPalette(host));
  return () => observer.disconnect();
}

export const barHoverCursor = { fill: "color-mix(in srgb, var(--accent) 12%, transparent)" };
export const lineStrokeWidth = 1.5;
