import { useLayoutEffect, useRef } from "preact/hooks";

export default function CitationLink({ label, description, children, ...linkProps }) {
  const linkRef = useRef(null);
  const labelRef = useRef(null);

  useLayoutEffect(() => {
    const link = linkRef.current;
    const text = labelRef.current;
    const viewport = text.parentElement;
    function measure() {
      const overflow = Math.max(0, text.scrollWidth - viewport.clientWidth);
      link.style.setProperty("--citation-pan-distance", `${-overflow}px`);
      link.toggleAttribute("data-pan", link.getBoundingClientRect().width >= 200 && overflow > 0);
    }
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(link, { box: "border-box" });
    observer.observe(viewport);
    observer.observe(text);
    return () => observer.disconnect();
  }, [label]);

  return (
    <a
      {...linkProps}
      ref={linkRef}
      title={description ? `${label}\n${description}` : label}
      className="citation-link bg-theme-surface/60 border-theme-border/40 hover:bg-theme-surface-strong text-theme-text-muted hover:text-theme-text ease-snappy inline-flex max-w-[min(100%,200px)] items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors duration-75">
      {children}
      <span className="min-w-0 overflow-hidden">
        <span ref={labelRef} className="citation-label block w-max transform-gpu truncate">
          {label}
        </span>
      </span>
    </a>
  );
}
