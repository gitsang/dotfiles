/**
 * Popover placement: an opened `.menu-pop` is absolutely positioned inside its
 * `.menu` anchor (`position: relative`), anchored to the chip's **right** edge
 * (`right: 0`). On narrow layouts the anchor can sit at the left edge of the
 * viewport (the header controls are left-justified there), so a `right: 0`
 * popover runs off the left edge; the same happens near the right edge when a
 * wide popover would cross it.
 *
 * `fitPopoverLeft` is pure (no DOM / React imports) so `node --test` can run
 * this file directly; `Menu.tsx` owns the DOM wiring (measure before paint,
 * then write the offset as an inline `left` / `right: auto`).
 */

/** Horizontal gap (px) kept between an opened popover and the viewport edges. */
export const POPOVER_VIEWPORT_MARGIN = 10;

export interface PopoverFit {
  /** Viewport x of the anchor box's left edge (the popover's containing block). */
  anchorLeft: number;
  /** Viewport x the popover occupies with the stylesheet's default placement. */
  popLeft: number;
  /** Popover width in px. */
  popWidth: number;
  /** Viewport width in px (`document.documentElement.clientWidth`). */
  viewportWidth: number;
  /** Gap kept from both viewport edges; defaults to `POPOVER_VIEWPORT_MARGIN`. */
  margin?: number;
}

/**
 * `left` offset (px, relative to the anchor box) that keeps the popover fully
 * inside the viewport, or `null` when the default placement already fits —
 * then the stylesheet rules are left untouched.
 */
export function fitPopoverLeft(input: PopoverFit): number | null {
  const margin = input.margin ?? POPOVER_VIEWPORT_MARGIN;
  const viewportWidth = Math.max(0, input.viewportWidth);
  let left = input.popLeft;
  // Default placement overflowing the right edge → pull it back in.
  if (left + input.popWidth > viewportWidth - margin) left = viewportWidth - margin - input.popWidth;
  // ... and never past the left edge (a popover wider than the viewport is
  // pinned to the left margin; the stylesheet `max-width` keeps it narrower).
  if (left < margin) left = margin;
  if (Math.abs(left - input.popLeft) <= 0.5) return null;
  return left - input.anchorLeft;
}
