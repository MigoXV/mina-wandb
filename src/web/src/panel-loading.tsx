import { useEffect, useRef } from "react";

export function PanelLoading({ label }: { label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      element.toggleAttribute("data-visible", entry.isIntersecting);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <div ref={ref} className="panel-loading" role="status">
    <span className="sr-only">{label}</span>
    <span className="panel-loading-dots" aria-hidden="true"><span /><span /><span /></span>
  </div>;
}
