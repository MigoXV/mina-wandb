import type { RawSeries } from "./data";
import type { Run } from "../api";

export function downloadFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename.replace(/[\\/:*?"<>|]+/g, "_");
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function quoteCsv(value: string | number | null) {
  if (typeof value === "number") return String(value);
  const text = value ?? "";
  return '"' + text.replace(/^(?=\s*[=+@-]|[\t\r\n])/, "'").replaceAll('"', '""') + '"';
}

export async function exportChart(format: "csv" | "svg" | "png", title: string,
                                  holder: HTMLElement, raw: RawSeries[], runs: Run[]) {
  if (format === "csv") {
    const rows = raw.flatMap(series => series.points.map(point => [
      series.run_id, runs.find(run => run.id === series.run_id)?.name ?? series.run_id,
      series.metric, point.step, point.timestamp, point.value, point.offset,
    ].map(quoteCsv).join(",")));
    downloadFile(new Blob(["\ufeffrun_id,run_name,metric,step,timestamp,value,offset\r\n", rows.join("\r\n")],
                      { type: "text/csv;charset=utf-8" }), title + ".csv");
    return;
  }
  const chart = holder.querySelector<SVGSVGElement>(".native-metric-plot svg.recharts-surface");
  if (!chart) throw new Error("当前面板没有可导出的曲线");
  const clone = chart.cloneNode(true) as SVGSVGElement;
  const originals = [chart, ...chart.querySelectorAll<SVGElement>("*")];
  [clone, ...clone.querySelectorAll<SVGElement>("*")].forEach((element, i) => {
    const style = getComputedStyle(originals[i]);
    for (const key of ["fill", "stroke", "stroke-width", "stroke-opacity", "fill-opacity", "font-family", "font-size", "font-weight"]) {
      element.style.setProperty(key, style.getPropertyValue(key));
    }
  });
  const { width, height } = chart.getBoundingClientRect();
  const header = 36;
  const labels = [...holder.querySelectorAll<HTMLLIElement>(".chart-legend li")].map(node => node.textContent || "");
  const legendHeight = labels.length ? 18 * labels.length : 0;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height + header + legendHeight));
  const css = getComputedStyle(holder);
  const rect = document.createElementNS(svg.namespaceURI, "rect");
  rect.setAttribute("width", "100%");
  rect.setAttribute("height", "100%");
  rect.setAttribute("fill", css.getPropertyValue("--bg-primary").trim());
  svg.append(rect);
  function addText(content: string, y: number, size: string, color: string) {
    const text = document.createElementNS(svg.namespaceURI, "text");
    text.setAttribute("x", "10");
    text.setAttribute("y", String(y));
    text.setAttribute("font-size", size);
    text.setAttribute("font-family", "sans-serif");
    text.setAttribute("fill", css.getPropertyValue(color).trim());
    text.textContent = content;
    svg.append(text);
  }
  addText(title, 24, "16", "--text-primary");
  labels.forEach((label, index) => addText(label, 48 + index * 18, "12", "--text-secondary"));
  clone.setAttribute("y", String(header + legendHeight));
  svg.append(clone);
  const source = new Blob([new XMLSerializer().serializeToString(svg)], { type: "image/svg+xml;charset=utf-8" });
  if (format === "svg") {
    downloadFile(source, title + ".svg");
    return;
  }
  const url = URL.createObjectURL(source);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(width * 2);
    canvas.height = Math.ceil((height + header + legendHeight) * 2);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器无法导出 PNG");
    ctx.scale(2, 2);
    ctx.drawImage(image, 0, 0);
    const png = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG 导出失败")), "image/png");
    });
    downloadFile(png, title + ".png");
  } finally {
    URL.revokeObjectURL(url);
  }
}
