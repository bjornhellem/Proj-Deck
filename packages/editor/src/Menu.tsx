import { useEffect, useRef, useState, type ReactNode } from "react";

/** A toolbar button that opens a dropdown list of actions. Closes on pick, Esc or a click outside. */
export function Menu({ label, title, testId, children }: { label: string; title?: string; testId?: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key, true);
    };
  }, [open]);
  return (
    <div className="menu" ref={root}>
      <button className={open ? "on" : ""} onClick={() => setOpen(!open)} title={title} aria-haspopup="menu" aria-expanded={open} data-testid={testId}>
        {label} <span className="caret">▾</span>
      </button>
      {open && (
        <div className="menu-list" role="menu" onClick={() => setOpen(false)}>
          {children}
        </div>
      )}
    </div>
  );
}
