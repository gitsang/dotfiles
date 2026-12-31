import { useCallback, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import {
  clampWidth,
  dragResizeWidth,
  keyboardResizeWidth,
  type LayoutStyleTarget,
  type WidthBounds,
} from "../layout.ts";
import { cn } from "@/lib/utils";

export interface LayoutResizerProps {
  /** Which column this handle drives (carried as `data-resizer` for the shell + tests). */
  kind: "sidebar" | "chat";
  /** Accessible name, e.g. "Resize sidebar". */
  label: string;
  /** Committed width this handle currently represents (aria-valuenow). */
  width: number;
  /** Hard bounds of the column (aria + keyboard / drag baseline). */
  bounds: WidthBounds;
  /**
   * Optional live cap, e.g. the chat column can never take the whole main area.
   * Only read when a drag starts / a key is pressed, never during render.
   */
  availableMax?: () => number;
  /** Width change per pixel of pointer travel (2 for the centered chat column). */
  scale?: number;
  /** CSS custom property driven by this handle (`--sidebar-w` / `--chat-w`). */
  cssVar: string;
  /** Style target the custom property is written to (`documentElement.style`). */
  target: LayoutStyleTarget | null;
  /** Persist the dragged / nudged width. */
  onCommit: (width: number) => void;
  /** Double-click: back to the default width. */
  onReset: () => void;
}

interface DragState {
  pointerId: number;
  startX: number;
  startWidth: number;
  width: number;
  frame: number;
}

/**
 * Draggable divider for the app shell (pointer events: mouse, touch and pen).
 *
 * The live width is applied to the CSS custom property straight on the style
 * target (rAF-throttled) instead of through React state, so a drag never
 * re-renders the tree and a streaming re-render cannot snap the preview back;
 * the width is committed (state + `localStorage`) once the pointer is released.
 */
export function LayoutResizer({
  kind,
  label,
  width,
  bounds,
  availableMax,
  scale = 1,
  cssVar,
  target,
  onCommit,
  onReset,
}: LayoutResizerProps) {
  const ref = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const resolveBounds = useCallback((): WidthBounds => {
    if (!availableMax) return bounds;
    const available = availableMax();
    if (!Number.isFinite(available)) return bounds;
    return { min: bounds.min, max: Math.max(bounds.min, Math.min(bounds.max, Math.floor(available))) };
  }, [availableMax, bounds]);

  const preview = useCallback(
    (px: number) => {
      target?.setProperty(cssVar, `${px}px`);
    },
    [cssVar, target],
  );

  const stopTracking = useCallback((pointerId: number) => {
    const node = ref.current;
    if (node) {
      node.classList.remove("dragging");
      try {
        if (node.hasPointerCapture(pointerId)) node.releasePointerCapture(pointerId);
      } catch {
        // The capture is already gone; nothing to release.
      }
    }
    try {
      document.body.classList.remove("layout-resizing");
    } catch {
      // No document (tests): the handle still works.
    }
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    // Primary button only; touch / pen always have `button === 0`.
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const node = ref.current;
    if (!node) return;
    event.preventDefault();
    // A stored width can exceed the current viewport cap: start the drag clamped.
    const startWidth = clampWidth(width, resolveBounds());
    try {
      node.setPointerCapture(event.pointerId);
    } catch {
      // Synthetic events in tests have no active pointer to capture.
    }
    node.classList.add("dragging");
    try {
      document.body.classList.add("layout-resizing");
    } catch {
      // No document (tests): the drag still works.
    }
    dragRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth, width: startWidth, frame: 0 };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.width = dragResizeWidth({
      startWidth: drag.startWidth,
      startX: drag.startX,
      x: event.clientX,
      bounds: resolveBounds(),
      scale,
    });
    if (drag.frame) return;
    drag.frame = requestAnimationFrame(() => {
      drag.frame = 0;
      const current = dragRef.current;
      if (current) preview(current.width);
    });
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>, commit: boolean) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    if (drag.frame) {
      cancelAnimationFrame(drag.frame);
      drag.frame = 0;
    }
    stopTracking(event.pointerId);
    if (commit) {
      preview(drag.width);
      onCommit(drag.width);
      return;
    }
    // Cancelled pointer: put the last committed width back.
    preview(width);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const next = keyboardResizeWidth({ current: width, key: event.key, bounds: resolveBounds(), scale });
    if (next === null) return;
    event.preventDefault();
    preview(next);
    onCommit(next);
  };

  return (
    <div
      ref={ref}
      className={cn(
        // `.layout-resizer` is the hook the ≤900px `display: none` rule keys on;
        // the desktop box, hairline, focus ring and drag state are Tailwind on
        // the accent tokens (the geometry variables stay in `styles.css`).
        "layout-resizer relative z-20 w-[9px] min-w-0 flex-none cursor-col-resize touch-none bg-transparent outline-none select-none",
        "before:absolute before:left-1 before:w-px before:bg-primary before:opacity-0 before:transition-opacity",
        "hover:before:opacity-100 focus-visible:before:opacity-100 [&.dragging]:before:opacity-100",
        "focus-visible:rounded-[3px] focus-visible:bg-primary-soft",
        // Straddles the sidebar's right border without taking layout space, or
        // rides on the centered chat column's right edge.
        kind === "sidebar"
          ? "layout-resizer-sidebar -mr-[5px] -ml-1 before:inset-y-0"
          : "layout-resizer-chat absolute inset-y-0 -ml-1 before:inset-y-2 left-[min(calc((100%_-_var(--turn-nav-w))_/_2_+_var(--chat-w)_/_2),calc(100%_-_var(--turn-nav-w)))]",
      )}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={bounds.min}
      aria-valuemax={bounds.max}
      aria-valuenow={width}
      tabIndex={0}
      title={`${label} — drag, double-click to reset`}
      data-resizer={kind}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(event) => endDrag(event, true)}
      onPointerCancel={(event) => endDrag(event, false)}
      onKeyDown={handleKeyDown}
      onDoubleClick={onReset}
    />
  );
}
