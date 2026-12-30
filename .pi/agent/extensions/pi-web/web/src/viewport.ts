/**
 * Mobile viewport math: when the soft keyboard opens, the *layout* viewport
 * (`window.innerHeight`, `100dvh`) does not shrink on iOS/Android Safari — the
 * keyboard just covers the bottom of the page (the composer). `visualViewport`
 * reports the actually visible height, so the shell can follow it.
 *
 * `computeViewportAdjustment` is pure (no DOM / React imports) so `node --test`
 * can run this file directly; `App.tsx` owns the DOM wiring (listeners +
 * `--app-h` / `html.keyboard-open`).
 */

/**
 * Media query the shell switches to its mobile layout on (drawer sidebar,
 * full-screen dock panel). Keep in sync with `@media (max-width: 820px)` in
 * `styles.css`.
 */
export const MOBILE_LAYOUT_QUERY = "(max-width: 820px)";

/** CSS custom property `.app-shell` reads as its height (`var(--app-h, 100dvh)`). */
export const APP_HEIGHT_VAR = "--app-h";

/** Class on `<html>` while the soft keyboard is shrinking the visible viewport. */
export const KEYBOARD_OPEN_CLASS = "keyboard-open";

/**
 * An inset smaller than this is browser chrome settling (URL bar, toolbar
 * collapse), not a soft keyboard — resizing the shell for it would make the
 * layout jump.
 */
export const KEYBOARD_MIN_INSET_PX = 120;

export interface ViewportMetrics {
  /** Layout viewport height (`window.innerHeight`). */
  layoutHeight: number;
  /** Visual viewport height (`window.visualViewport.height`); absent → no adjustment. */
  visualHeight?: number | null;
  /** True when the mobile layout (narrow viewport) is active. */
  mobileLayout: boolean;
}

export interface ViewportAdjustment {
  /**
   * Height (px) the shell should use, or `null` to keep the CSS `100dvh`
   * default (desktop, no visualViewport, keyboard closed).
   */
  appHeight: number | null;
  /** True while the soft keyboard covers part of the layout viewport. */
  keyboardOpen: boolean;
}

function positiveFinite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

/**
 * Decide whether the app shell has to shrink for the soft keyboard.
 *
 * Only the mobile layout is adjusted: on a desktop (or a narrow desktop window)
 * a shrinking `visualViewport` means browser zoom, and the shell must keep its
 * `100dvh` height.
 */
export function computeViewportAdjustment(metrics: ViewportMetrics): ViewportAdjustment {
  const visual = positiveFinite(metrics.visualHeight);
  const layout = positiveFinite(metrics.layoutHeight);
  if (!metrics.mobileLayout || visual === null || layout === null) return { appHeight: null, keyboardOpen: false };
  if (layout - visual < KEYBOARD_MIN_INSET_PX) return { appHeight: null, keyboardOpen: false };
  return { appHeight: Math.round(visual), keyboardOpen: true };
}
