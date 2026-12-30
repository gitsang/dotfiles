import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { ChevronIcon } from "./Icons.tsx";
import { fitPopoverLeft } from "../popover.ts";

export interface MenuProps {
  label: ReactNode;
  title?: string;
  disabled?: boolean;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  children: (close: () => void) => ReactNode;
}

/** Minimal click-to-open dropdown anchored to a chip trigger. */
export function Menu({ label, title, disabled, className, onOpenChange, children }: MenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  useEffect(() => {
    onOpenChangeRef.current?.(open);
  }, [open]);

  // Keep the opened popover inside the viewport horizontally. The stylesheet
  // anchors `.menu-pop` to the chip's right edge (`right: 0`), which runs off
  // the left edge when the chip sits at the left edge (narrow header controls)
  // and off the right edge for a wide popover near the right edge. Measured
  // before paint, so the default placement never flickers; a popover that
  // already fits keeps the plain stylesheet placement (no inline styles).
  useLayoutEffect(() => {
    if (!open) return;
    const root = rootRef.current;
    const pop = popRef.current;
    if (!root || !pop) return;
    const place = () => {
      pop.style.left = "";
      pop.style.right = "";
      const rootRect = root.getBoundingClientRect();
      const popRect = pop.getBoundingClientRect();
      const left = fitPopoverLeft({
        anchorLeft: rootRect.left,
        popLeft: popRect.left,
        popWidth: popRect.width,
        viewportWidth: document.documentElement.clientWidth || window.innerWidth,
      });
      if (left === null) return;
      pop.style.left = `${left}px`;
      pop.style.right = "auto";
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className={`menu${className ? ` ${className}` : ""}`} ref={rootRef}>
      <button
        type="button"
        className="chip menu-trigger"
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        aria-haspopup="menu"
        aria-expanded={open}
        title={title}
      >
        <span className="menu-trigger-label">{label}</span>
        <ChevronIcon open={open} size={12} />
      </button>
      {open && (
        <div className="menu-pop" role="menu" ref={popRef}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export function MenuItem({
  active,
  disabled,
  title,
  current,
  onClick,
  children,
}: {
  active?: boolean;
  disabled?: boolean;
  title?: string;
  /** Marks the item as the current choice of the menu (`aria-current`). */
  current?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      aria-current={current ? "true" : undefined}
      className={`menu-item${active ? " active" : ""}`}
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
