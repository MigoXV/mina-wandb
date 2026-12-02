import { useEffect, useRef, useState } from "react";
import { chartPalette, watchChartPalette } from "./charts/appearance";
import { runColor } from "./charts/colors";
import { asObject, number, type VisualKind } from "./run-visual-data";
import scrollbarStyles from "./scrollbars.css?raw";
import tooltipStyles from "./charts/tooltip.css?raw";

function items(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function solidPlotlyLine(value: unknown): Record<string, unknown> {
  const record = asObject(value);
  const line = asObject(record.line);
  return line.dash === undefined ? record : { ...record, line: { ...line, dash: "solid" } };
}

function safeBokeh(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(safeBokeh);
  if (typeof value !== "object" || value === null) return true;
  const record = asObject(value);
  if ([record.type, record.name].some(text => typeof text === "string" &&
    /(?:CustomJS|OpenURL|AjaxDataSource|ServerSentDataSource|HTMLTemplateFormatter)/.test(text))) return false;
  return Object.values(record).every(safeBokeh);
}

function BokehView({ href }: { href: string }) {
  const [frame, setFrame] = useState<{ html: string; href: string }>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState<{ href: string; result: string }>();
  const iframe = useRef<HTMLIFrameElement>(null);
  const ready = status?.href === href && status.result === "ready";
  useEffect(() => {
    const frame = iframe.current;
    if (!ready || !frame) return;
    return watchChartPalette(frame, palette => frame.contentWindow?.postMessage({ minaChartPalette: palette }, "*"));
  }, [ready]);
  useEffect(() => {
    function receive(event: MessageEvent) {
      const result = asObject(event.data).minaBokeh;
      if (event.source === iframe.current?.contentWindow && (result === "ready" || result === "failed")) {
        setStatus({ href, result });
      }
    }
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [href]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      const [response, library] = await Promise.all([
        fetch(href, { signal }), import("@bokeh/bokehjs/build/js/bokeh.min.js?raw"),
      ]);
      if (!response.ok) throw new Error("未收到 Bokeh 数据。");
      const doc: unknown = await response.json();
      if (!safeBokeh(doc)) throw new Error("此 Bokeh 图包含无法预览的脚本或远程数据源。");
      const roots = items(asObject(doc).roots);
      if (!roots.length) throw new Error("此 Bokeh 文档没有可预览的图形。");
      const encoded = JSON.stringify(doc, (key, value: unknown) => /(?:^|_)line_dash$/.test(key) ? [] : value)
        .replaceAll("<", "\\u003c");
      const script = library.default.replace(/<\/script/gi, "<\\/script");
      const colors = JSON.stringify(chartPalette(document.documentElement)).replaceAll("<", "\\u003c");
      const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy"
        content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:">
        <style>${scrollbarStyles}${tooltipStyles}
          :root{--av-radius-sm:6px}
          body{margin:4px;background:transparent;color:var(--text-primary)}
          html.fit-plot{overflow:hidden}#plot{width:100%}
          .bk-Tooltip{--tooltip-arrow-color:var(--border-strong)!important;--tooltip-arrow-inner-color:var(--surface)!important}
        </style></head><body><div id="plot"></div><script>${script}</script>
        <script>const doc=${encoded};
        const rootId=doc.roots[0].id;
        const page=document.documentElement;
        function applyTheme(model, colors) {
          page.style.colorScheme=colors.scheme;
          for (const [name, value] of Object.entries({
            "--surface":colors.background, "--text-primary":colors.text, "--text-secondary":colors.muted,
            "--border":colors.grid, "--border-strong":colors.border, "--bokeh-icon-color":colors.muted,
            "--bokeh-icon-color-disabled":colors.grid,
          })) page.style.setProperty(name,value);
          if (!model) return;
          for (const node of new Set([model, ...model.references()])) {
            const properties=node.properties;
            const theme={
              axis_line_color:colors.border, major_tick_line_color:colors.muted, minor_tick_line_color:colors.border,
              major_label_text_color:colors.muted, axis_label_text_color:colors.text,
              grid_line_color:colors.grid, minor_grid_line_color:colors.grid,
              label_text_color:colors.text, title_text_color:colors.text,
            };
            if (properties.x_range && properties.y_range) Object.assign(theme,{
              background_fill_color:colors.background, border_fill_color:colors.background,
              outline_line_color:colors.grid, border_line_color:colors.grid,
            });
            if (node.type==="Title") theme.text_color=colors.text;
            const patch=Object.fromEntries(Object.entries(theme).filter(([key]) => properties[key] && node[key]!=null));
            if (Object.keys(patch).length) node.setv(patch);
          }
        }
        const colors=${colors};
        applyTheme(null,colors);
        Promise.resolve().then(()=>Bokeh.embed.embed_item({doc,root_id:rootId,target_id:"plot"}))
          .then(views=>{
            const model=views.get_by_id(rootId)?.model;
            applyTheme(model,colors);
            window.addEventListener("message",event=>{
              if(event.source===parent && event.data?.minaChartPalette) applyTheme(model,event.data.minaChartPalette);
            });
            if(model?.properties.x_range && model.properties.y_range){
              const fit=()=>{
                const width=window.innerWidth-8, height=window.innerHeight-8;
                if(width>0 && height>0)model.setv({width,height,sizing_mode:"fixed",width_policy:"fixed",height_policy:"fixed",
                  min_width:null,min_height:null,max_width:null,max_height:null,aspect_ratio:null});
              };
              page.classList.add("fit-plot");
              fit();
              window.addEventListener("resize",fit);
            }
            parent.postMessage({minaBokeh:"ready"},"*");
          })
          .catch(()=>parent.postMessage({minaBokeh:"failed"},"*"));</script></body></html>`;
      if (!signal.aborted) { setFrame({ html, href }); setError(""); }
    }
    void read().catch(cause => { if (!signal.aborted) setError((cause as Error).message); });
    return () => controller.abort();
  }, [href]);
  if (error) return <p className="notice">{error}</p>;
  const result = status?.href === href ? status.result : undefined;
  if (result === "failed") return <p className="notice">此 Bokeh 文档版本无法预览。</p>;
  return frame?.href === href ? <iframe ref={iframe} data-status={result} className="run-advanced-frame"
    title="Bokeh 图表" sandbox="allow-scripts" srcDoc={frame.html} />
    : <p className="notice" role="status">正在读取图形…</p>;
}

function ModelDiagram({ titles, edges }: { titles: Map<string, string>; edges: string[][] }) {
  const ids = [...titles.keys()];
  if (!ids.length || ids.length > 40) return null;
  const remaining = new Set(ids);
  const positions = new Map<string, [number, number]>();
  const edgesByTarget = new Map<string, string[]>();
  for (const [from, to] of edges) {
    const parents = edgesByTarget.get(to) ?? [];
    parents.push(from);
    edgesByTarget.set(to, parents);
  }
  let height = 58;
  let column = 0;
  while (remaining.size) {
    const ready = [...remaining].filter(id => !edgesByTarget.get(id)?.some(node => remaining.has(node)));
    const layer = ready.length ? ready : [...remaining];
    layer.forEach((id, row) => { positions.set(id, [12 + column * 154, 12 + row * 43]); remaining.delete(id); });
    height = Math.max(height, 12 + layer.length * 43);
    column++;
  }
  return <div className="run-table-scroll run-graph-diagram" tabIndex={0}>
    <svg width={column * 154 + 12} height={height} role="img" aria-label="模型节点连接图">
      {edges.map(([from, to], i) => {
        const start = positions.get(from);
        const end = positions.get(to);
        return start && end ? <path key={i} d={`M${start[0] + 126} ${start[1] + 16} H${(start[0] + end[0] + 126) / 2} V${end[1] + 16} H${end[0]}`}
          stroke="var(--accent-strong)" fill="none" /> : null;
      })}
      {ids.map(id => {
        const [x, y] = positions.get(id)!;
        const title = titles.get(id) ?? id;
        return <g key={id} transform={`translate(${x},${y})`}>
          <title>{title}</title><rect width="126" height="32" rx="5" fill="var(--surface)" stroke="var(--border)" />
          <text x="8" y="20" fill="var(--text-primary)" fontSize="11">{title.length > 17 ? title.slice(0, 16) + "…" : title}</text>
        </g>;
      })}
    </svg>
  </div>;
}

function graphField(value: unknown) {
  if (value == null || value === "") return "—";
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function GraphView({ href, modelDetail, revision }: { href: string; modelDetail?: boolean; revision?: number }) {
  const [graph, setGraph] = useState<{ nodes: unknown[]; edges: unknown[] }>();
  const [error, setError] = useState("");
  const [selected, setSelected] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    async function read() {
      const response = await fetch(href, { signal: controller.signal });
      if (!response.ok) throw new Error("未收到模型结构图。");
      const source = asObject(await response.json());
      if (controller.signal.aborted) return;
      setGraph({ nodes: items(source.nodes), edges: items(source.edges) });
      setError("");
    }
    void read().catch(cause => { if (!controller.signal.aborted) setError((cause as Error).message); });
    return () => controller.abort();
  }, [href, revision]);
  if (error) return <p className="notice" role="alert">{error}</p>;
  if (!graph) return <p className="notice" role="status">正在读取模型结构…</p>;
  const nodes = graph.nodes.map(value => asObject(value)).filter(node => node.id !== undefined);
  if (!nodes.length) return <p className="notice" role="status">此模型结构没有节点。</p>;
  const titles = new Map(nodes.map(node => [String(node.id), String(node.name || node.class_name || node.id)]));
  const edges = graph.edges.map(items).filter(edge => edge.length === 2).map(edge => edge.map(String));
  const details = nodes.find(node => String(node.id) === selected);
  return <>
    <div className="run-visual-controls"><label>查阅节点<select value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">全部节点</option>{nodes.map(node => <option key={String(node.id)} value={String(node.id)}>{titles.get(String(node.id))}</option>)}
    </select></label><span>{nodes.length} 个节点 · {edges.length} 条连接</span></div>
    {details ? <div className="run-graph-detail">
      <dl>{Object.entries(details).filter(([key]) => ["name", "class_name", "size", "num_parameters", "output_shape"].includes(key))
        .map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{typeof value === "object" ? JSON.stringify(value) : String(value)}</dd></div>)}</dl>
      <p>上游：{edges.filter(([, to]) => to === selected).map(([from]) => titles.get(from) || from).join("、") || "—"}</p>
      <p>下游：{edges.filter(([from]) => from === selected).map(([, to]) => titles.get(to) || to).join("、") || "—"}</p>
    </div> : <><ModelDiagram titles={titles} edges={edges} /><div className="run-table-scroll run-graph-nodes" role="region" aria-label="模型节点" tabIndex={0}><table className="run-value-table">
      <thead><tr><th scope="col">{modelDetail ? "名称" : "节点"}</th><th scope="col">类型</th>
        {modelDetail && <><th scope="col">参数量</th><th scope="col">输出形状</th></>}
        <th scope="col">下游</th></tr></thead>
      <tbody>{nodes.map(node => <tr key={String(node.id)}><th scope="row">{titles.get(String(node.id))}</th>
        <td>{String(node.class_name ?? "—")}</td>
        {modelDetail && <><td>{graphField(node.num_parameters)}</td><td>{graphField(node.output_shape)}</td></>}
        <td>{edges.filter(([from]) => from === String(node.id)).map(([, to]) => titles.get(to) || to).join("、") || "—"}</td>
      </tr>)}</tbody>
    </table></div></>}
  </>;
}

async function drawObject(host: HTMLElement, response: Response, extension: string, signal: AbortSignal) {
    const [THREE, { OrbitControls }] = await Promise.all([import("three"), import("three/addons/controls/OrbitControls.js")]);
    if (signal.aborted) return;
    const manager = new THREE.LoadingManager();
    manager.setURLModifier(url => {
      if (url.startsWith("data:") || url.startsWith("blob:")) return url;
      throw new Error("此 3D 模型引用了未包含在载荷里的资源。");
    });
    const colors = chartPalette(host);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 5000);
    const group = new THREE.Group();
    const material = new THREE.MeshStandardMaterial({ color: colors.accent, side: THREE.DoubleSide });
    if (extension === "obj") {
      const { OBJLoader } = await import("three/addons/loaders/OBJLoader.js");
      group.add(new OBJLoader(manager).parse(await response.text()));
    } else if (extension === "stl") {
      const { STLLoader } = await import("three/addons/loaders/STLLoader.js");
      group.add(new THREE.Mesh(new STLLoader(manager).parse(await response.arrayBuffer()), material));
    } else if (extension === "gltf" || extension === "glb") {
      const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
      group.add((await new GLTFLoader(manager).parseAsync(await response.arrayBuffer(), "")).scene);
    } else {
      const value: unknown = await response.json();
      if (extension === "babylon") {
        for (const entry of items(asObject(value).meshes)) {
          const mesh = asObject(entry);
          const positions = items(mesh.positions).map(Number);
          if (!positions.length || positions.some(item => !Number.isFinite(item))) continue;
          const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
          const indices = items(mesh.indices).map(Number);
          if (indices.length) geometry.setIndex(indices);
          geometry.computeVertexNormals();
          group.add(new THREE.Mesh(geometry, material));
        }
      } else {
        const points = Array.isArray(value) ? value : items(asObject(value).points);
        const positions: number[] = [];
        const colorsByPoint: number[] = [];
        const pointColor = new THREE.Color();
        const theme = document.documentElement.dataset.theme === "abyssus" ? "abyssus" : "vallum";
        for (const point of points) {
          const [x, y, z, red, green, blue] = items(point).map(number);
          if (x === undefined || y === undefined || z === undefined) continue;
          positions.push(x, y, z);
          if (red !== undefined && green !== undefined && blue !== undefined) {
            pointColor.setRGB(red / 255, green / 255, blue / 255, THREE.SRGBColorSpace);
          } else pointColor.set(red === undefined ? colors.accent : runColor(String(red), theme));
          colorsByPoint.push(pointColor.r, pointColor.g, pointColor.b);
        }
        if (positions.length) {
          const geometry = new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(positions, 3))
            .setAttribute("color", new THREE.Float32BufferAttribute(colorsByPoint, 3));
          group.add(new THREE.Points(geometry, new THREE.PointsMaterial({ vertexColors: true, size: 2, sizeAttenuation: false })));
        }
        for (const box of items(asObject(value).boxes)) {
          const corners = items(asObject(box).corners);
          const vertices = corners.map(point => new THREE.Vector3(...items(point).slice(0, 3).map(Number)));
          if (vertices.length !== 8) continue;
          const [red, green, blue] = items(asObject(box).color).map(number);
          const color = red !== undefined && green !== undefined && blue !== undefined
            ? new THREE.Color().setRGB(red, green, blue, THREE.SRGBColorSpace) : colors.accent;
          const segments = [0,1, 0,2, 0,4, 1,3, 1,5, 2,3, 2,6, 3,7, 4,5, 4,6, 5,7, 6,7];
          group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(segments.map(index => vertices[index])),
            new THREE.LineBasicMaterial({ color })));
        }
      }
    }
    if (signal.aborted) return;
    if (!group.children.length) throw new Error("此 3D 载荷没有可预览的几何数据。");
    const box = new THREE.Box3().setFromObject(group);
    const center = box.getCenter(new THREE.Vector3());
    const scale = Math.max(box.getSize(new THREE.Vector3()).length(), .05);
    camera.position.copy(center).add(new THREE.Vector3(scale, scale * .75, scale));
    const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    host.appendChild(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.copy(center);
    scene.add(group, new THREE.HemisphereLight(0xffffff, 0x666666, 2.5));
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.copy(camera.position);
    scene.add(light);
    const render = () => renderer.render(scene, camera);
    const resize = new ResizeObserver(() => {
      camera.aspect = host.clientWidth / Math.max(1, host.clientHeight);
      camera.updateProjectionMatrix();
      renderer.setSize(host.clientWidth, host.clientHeight, false);
      render();
    });
    resize.observe(host);
    controls.addEventListener("change", render);
    controls.update();
    return () => {
      resize.disconnect();
      controls.dispose();
      group.traverse(child => {
        const mesh = child as InstanceType<typeof THREE.Mesh>;
        mesh.geometry?.dispose();
        if (Array.isArray(mesh.material)) mesh.material.forEach(item => item.dispose());
        else mesh.material?.dispose();
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
}

function Drawing({ kind, href, extension }: { kind: VisualKind; href: string; extension: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const controller = new AbortController();
    const { signal } = controller;
    let dispose: (() => void) | undefined;
    async function draw(element: HTMLElement) {
      const response = await fetch(href, { signal });
      if (!response.ok) throw new Error("未收到可视化载荷。");
      if (kind === "object3d") return drawObject(element, response, extension, signal);
      if (kind === "molecule") {
        const { Stage } = await import("ngl");
        if (signal.aborted) return;
        const stage = new Stage(element, { backgroundColor: chartPalette(element).background, workerDefault: false });
        const blob = await response.blob();
        const component = await stage.loadFile(blob, { ext: extension, defaultRepresentation: true }).catch(cause => {
          stage.dispose();
          throw cause;
        });
        if (component) stage.autoView();
        const size = new ResizeObserver(() => stage.handleResize());
        size.observe(element);
        const stopTheme = watchChartPalette(element, colors => stage.setParameters({ backgroundColor: colors.background }));
        return () => { stopTheme(); size.disconnect(); stage.dispose(); };
      }
      const { default: plotly } = await import("plotly.js-dist-min");
      if (signal.aborted) return;
      const payload = asObject(await response.json());
      const traces = items(payload.data).map(solidPlotlyLine).filter(trace =>
        Object.keys(trace).length && !/(map|geo|choropleth)/i.test(String(trace.type ?? "")) && !trace.source);
      if (!traces.length) throw new Error("此 Plotly 文件没有可绘制的序列。");
      const layout = asObject(payload.layout);
      const colors = chartPalette(element);
      const { images: _images, template: _template, ...safeLayout } = layout;
      void _images; void _template;
      const margins = asObject(layout.margin);
      await plotly.newPlot(element, traces, { ...safeLayout, shapes: items(layout.shapes).map(solidPlotlyLine),
        autosize: true, width: undefined, height: undefined,
        margin: { ...margins, t: number(margins.t) ?? (layout.title ? 40 : 16), b: number(margins.b) ?? 40 },
        paper_bgcolor: colors.background, plot_bgcolor: colors.background,
        font: { ...asObject(layout.font), color: colors.text } }, { responsive: true, displaylogo: false, showLink: false,
        modeBarButtonsToRemove: ["sendDataToCloud"] });
      const resize = new ResizeObserver(() => {
        if (element.clientWidth && element.clientHeight) void plotly.Plots.resize(element).catch(() => {});
      });
      resize.observe(element);
      const axisNames = new Set([...Object.keys(safeLayout).filter(key => /^(x|y)axis\d*$/.test(key)),
        ...traces.flatMap(trace => Array.isArray(trace.x) || Array.isArray(trace.y)
          ? [String(trace.xaxis ?? "x").replace(/^x/, "xaxis"), String(trace.yaxis ?? "y").replace(/^y/, "yaxis")] : [])]);
      const stopTheme = watchChartPalette(element, colors => {
        const rgb = colors.background.slice(1).match(/.{2}/g)?.map(channel => parseInt(channel, 16)).join(",");
        const axisStyles = [...axisNames].flatMap(axis => [
          [axis + ".gridcolor", colors.grid], [axis + ".zerolinecolor", colors.border], [axis + ".linecolor", colors.border],
          [axis + ".tickfont.color", colors.muted], [axis + ".title.font.color", colors.text],
        ]);
        void plotly.relayout(element, {
          paper_bgcolor: colors.background, plot_bgcolor: colors.background, "font.color": colors.text,
          "hoverlabel.bgcolor": rgb ? "rgba(" + rgb + ",0.84)" : colors.background,
          "hoverlabel.bordercolor": colors.border, "hoverlabel.font.color": colors.text,
          ...Object.fromEntries(axisStyles),
        }).catch(() => {});
      });
      return () => { stopTheme(); resize.disconnect(); plotly.purge(element); };
    }
    void draw(container).then(cleanup => {
      if (signal.aborted) cleanup?.();
      else { dispose = cleanup; setError(""); }
    }).catch(cause => { if (!signal.aborted) setError((cause as Error).message); });
    return () => { controller.abort(); dispose?.(); };
  }, [href, kind, extension]);

  return <>
    <div className="run-advanced-drawing" ref={host} aria-label={`${kind} 可视化`} />
    {error && <p className="notice" role="status">{error}</p>}
  </>;
}

export default function AdvancedVisual({ kind, href, path, modelDetail, graphRevision }: {
  kind: VisualKind; href: string; path: string; modelDetail?: boolean; graphRevision?: number;
}) {
  if (kind === "bokeh") return <BokehView href={href} />;
  if (kind === "graph") return <GraphView key={href} href={href} modelDetail={modelDetail} revision={graphRevision} />;
  return <Drawing kind={kind} href={href} extension={path.split(".").at(-1)?.toLowerCase() ?? ""} />;
}
