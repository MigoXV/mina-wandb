import { useEffect, useRef, useState, type ReactNode } from "react";
import { VisualIcon } from "./charts/icon";
import type { VisualPanel } from "./charts/model";

function columnCount(width: number) {
  return width <= 640 ? 1 : width <= 999 ? 2 : 3;
}

export function SectionPage({ title, panels, query, maxColumns = 3, expanded, children }: {
  title: string; panels: VisualPanel[]; query: string; maxColumns?: number; expanded: boolean;
  children: (visible: VisualPanel[], controls: ReactNode, columns: number) => ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [available, setAvailable] = useState(3);
  const [position, setPosition] = useState({ query, index: 0 });
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(entries => setAvailable(columnCount(entries[0].contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const columns = Math.max(1, Math.min(available, maxColumns));
  const size = columns * 2;
  const index = position.query === query ? Math.min(position.index, Math.max(0, panels.length - 1)) : 0;
  if (position.query !== query || position.index !== index) setPosition({ query, index });
  const start = Math.floor(index / size) * size;
  const end = Math.min(start + size, panels.length);
  const controls = expanded && panels.length > 0 && (
    <nav className="section-page" aria-label={`${title} 分区分页`}>
      <span role="status" aria-live="polite">{start + 1}–{end} / {panels.length}</span>
      <button type="button" className="icon-button" aria-label="上一页面板" title="上一页面板"
        aria-disabled={start === 0} onClick={() => {
          if (start > 0) setPosition({ query, index: start - size });
        }}><VisualIcon name="chevron" size={16} /></button>
      <button type="button" className="icon-button" aria-label="下一页面板" title="下一页面板"
        aria-disabled={end === panels.length} onClick={() => {
          if (end < panels.length) setPosition({ query, index: end });
        }}><VisualIcon name="chevron" size={16} /></button>
    </nav>
  );
  return <div ref={host} className="section-page-layout">{children(panels.slice(start, end), controls, columns)}</div>;
}
