import { asObject, number } from "./run-visual-data";
import type { CartesianPlot } from "./visual-plot-data";

type PlotKind = "bokeh" | "plotly";
type TraceKind = "line" | "scatter";
type Trace = { kind: TraceKind; name?: string; x: unknown; y: unknown };
type ValueReader = (data: DataView, offset: number, littleEndian: boolean) => number;

const formats: Record<string, [number, ValueReader]> = {
  i1: [1, (data, offset) => data.getInt8(offset)],
  u1: [1, (data, offset) => data.getUint8(offset)],
  i2: [2, (data, offset, little) => data.getInt16(offset, little)],
  u2: [2, (data, offset, little) => data.getUint16(offset, little)],
  i4: [4, (data, offset, little) => data.getInt32(offset, little)],
  u4: [4, (data, offset, little) => data.getUint32(offset, little)],
  f4: [4, (data, offset, little) => data.getFloat32(offset, little)],
  f8: [8, (data, offset, little) => data.getFloat64(offset, little)],
};
const bokehTypes: Record<string, string> = { int8: "i1", uint8: "u1", int16: "i2", uint16: "u2",
  int32: "i4", uint32: "u4", float32: "f4", float64: "f8" };

async function inflate(bytes: Uint8Array<ArrayBuffer>, expected: number) {
  const result = new Uint8Array(expected);
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  let position = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return position === expected ? result : undefined;
      if (position + value.length > expected) return;
      result.set(value, position);
      position += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function numericValues(value: unknown): Promise<number[] | undefined> {
  if (Array.isArray(value)) return value.every(item => number(item) !== undefined) ? value : undefined;
  const record = asObject(value);
  const bokeh = record.type === "ndarray";
  const dtype = String(record.dtype ?? "");
  const format = bokeh ? bokehTypes[dtype] : dtype;
  if (!Object.hasOwn(formats, format)) return;
  const [size, read] = formats[format];
  // Plotly publishes little-endian bytes. Bokeh also publishes the byte order and length.
  const encoded = bokeh ? asObject(record.array).data : record.bdata;
  const shape = Array.isArray(record.shape) ? record.shape : record.shape === undefined ? [] : [Number(record.shape)];
  if (typeof encoded !== "string" || shape.length > 1 || (bokeh && shape.length !== 1)) return;
  const data = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
  const length = shape.length ? shape[0] : data.length / size;
  if (!Number.isSafeInteger(length) || length < 0 || length * size > 64 * 1024 * 1024) return;
  const expected = length * size;
  const decoded = bokeh && data[0] === 0x1f && data[1] === 0x8b ? await inflate(data, expected) : data;
  if (decoded?.length !== expected) return;
  const view = new DataView(decoded.buffer, decoded.byteOffset, decoded.byteLength);
  const values = Array.from({ length }, (_, index) => read(view, index * size, !bokeh || record.order !== "big"));
  return values.every(Number.isFinite) ? values : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

async function cartesian(traces: Trace[], source: PlotKind, xLabel: string, yLabel: string, title?: string): Promise<CartesianPlot | undefined> {
  if (!traces.length || traces.some(trace => trace.kind !== traces[0].kind)) return;
  const points: CartesianPlot["points"] = [];
  for (const [index, trace] of traces.entries()) {
    const y = await numericValues(trace.y);
    const x = trace.x === undefined && y ? y.map((_, index) => index) : await numericValues(trace.x);
    if (!x?.length || x.length !== y?.length) return;
    const group = traces.length === 1 ? "" : !trace.name ? `序列 ${index + 1}` :
      traces.some((other, i) => i !== index && other.name === trace.name) ? `${trace.name} · ${index + 1}` : trace.name;
    for (let i = 0; i < x.length; i++) points.push({ x: x[i], y: y[i], group });
  }
  return { kind: traces[0].kind, xLabel, yLabel, title, points, signature: source };
}

function plotly(value: unknown) {
  const { data, layout } = asObject(value);
  const settings = asObject(layout);
  const x = asObject(settings.xaxis);
  const y = asObject(settings.yaxis);
  const title = (value: unknown) => text(value) ?? text(asObject(value).text);
  if (!Array.isArray(data) || Object.keys(settings).some(key => /^([xy]axis\d+|grid|shapes|annotations|images)$/.test(key)) ||
      [x.type, y.type].some(type => type && type !== "-" && type !== "linear")) return;
  const traces: Trace[] = [];
  for (const entry of data) {
    const item = asObject(entry);
    if (item.visible === false || item.visible === "legendonly") continue;
    if (item.type && item.type !== "scatter" && item.type !== "scattergl") return;
    if ((item.xaxis && item.xaxis !== "x") || (item.yaxis && item.yaxis !== "y") ||
        (item.fill && item.fill !== "none") || item.stackgroup || item.transforms ||
        item.error_x || item.error_y || (asObject(item.line).shape && asObject(item.line).shape !== "linear") ||
        (item.x === undefined && (item.x0 !== undefined || item.dx !== undefined))) return;
    const mode = text(item.mode);
    if (mode && mode !== "lines" && mode !== "markers" && mode !== "lines+markers") return;
    traces.push({ kind: mode === "markers" ? "scatter" : "line", name: text(item.name),
      x: item.x, y: item.y });
  }
  return cartesian(traces, "plotly", title(x.title) ?? "x", title(y.title) ?? "y", title(settings.title));
}

function bokeh(value: unknown) {
  const doc = asObject(value);
  const content = Array.isArray(doc.roots) ? doc : asObject(doc.doc);
  const { roots } = content;
  if (!Array.isArray(roots) || roots.length !== 1) return;
  const objects = new Map<string, Record<string, unknown>>();
  function index(value: unknown) {
    if (Array.isArray(value)) { value.forEach(index); return; }
    if (value === null || typeof value !== "object") return;
    const object = asObject(value);
    if (object.type === "object" && typeof object.id === "string") objects.set(object.id, object);
    Object.values(object).forEach(index);
  }
  index(roots);
  function node(value: unknown) {
    const object = asObject(value);
    return typeof object.id === "string" ? objects.get(object.id) ?? object : object;
  }
  const attrs = (value: unknown) => asObject(node(value).attributes);
  const root = node(roots[0]);
  if (root.name !== "Figure" && root.name !== "Plot") return;
  const settings = attrs(root);
  if ([settings.x_scale, settings.y_scale].some(scale => scale && node(scale).name !== "LinearScale") ||
      [settings.x_range, settings.y_range].some(range => range &&
        !["DataRange1d", "Range1d"].includes(String(node(range).name))) || !Array.isArray(settings.renderers)) return;
  const xAxis = [settings.below, settings.above].flatMap(items => Array.isArray(items) ? items : [])
    .filter(item => String(node(item).name ?? "").endsWith("Axis"));
  const yAxis = [settings.left, settings.right].flatMap(items => Array.isArray(items) ? items : [])
    .filter(item => String(node(item).name ?? "").endsWith("Axis"));
  if ([xAxis, yAxis].some(axes => axes.length > 1 || axes.some(axis => node(axis).name !== "LinearAxis"))) return;
  const traces: Trace[] = [];
  for (const renderer of settings.renderers) {
    const item = attrs(renderer);
    if (item.visible === false) continue;
    if (node(renderer).name !== "GlyphRenderer" || node(item.data_source).name !== "ColumnDataSource" ||
        (item.x_range_name && item.x_range_name !== "default") || (item.y_range_name && item.y_range_name !== "default")) return;
    const filter = attrs(item.view).filter;
    if (filter && node(filter).name !== "AllIndices") return;
    const name = node(item.glyph).name;
    if (name !== "Line" && name !== "Scatter" && name !== "Circle") return;
    const glyph = attrs(item.glyph);
    const source = asObject(attrs(item.data_source).data);
    const columns = source.type === "map" && Array.isArray(source.entries) ? Object.fromEntries(source.entries) : source;
    function column(key: "x" | "y") {
      const field = glyph[key];
      if (field === undefined || typeof field === "string") return columns[field ?? key];
      const spec = asObject(field);
      return typeof spec.field === "string" && !spec.transform ? columns[spec.field] : undefined;
    }
    const x = column("x");
    const y = column("y");
    if (x === undefined || y === undefined) return;
    traces.push({ kind: name === "Line" ? "line" : "scatter", name: text(item.name) ?? text(glyph.name), x, y });
  }
  return cartesian(traces, "bokeh", text(attrs(xAxis[0]).axis_label) ?? "x", text(attrs(yAxis[0]).axis_label) ?? "y",
    text(settings.title) ?? text(attrs(settings.title).text));
}

export async function readUploadedPlot(kind: PlotKind, value: unknown) {
  try {
    return await (kind === "bokeh" ? bokeh(value) : plotly(value));
  } catch {
    return undefined;
  }
}
