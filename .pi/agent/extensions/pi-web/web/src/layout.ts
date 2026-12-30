/**
 * App-shell layout preferences: the sidebar column width and the chat column's
 * max width (the transcript column *and* the composer column share it).
 *
 * Both are user-draggable (`components/LayoutResizer.tsx`) and remembered in
 * `localStorage` under `pi-web.layout` as
 * `{ "sidebarWidth": number, "chatWidth": number }`. Every value is clamped to
 * its bounds on read and on write, so a corrupt or hand-edited entry can never
 * produce an unusable layout; an absent entry falls back to the defaults
 * (300px sidebar, 920px chat column — the pre-resize look).
 *
 * Pure module (no DOM / React imports) so `node --test` can run this file.
 */

import type { StorageLike } from "./drafts.ts";

export const LAYOUT_STORAGE_KEY = "pi-web.layout";

/** Sidebar column width. Keep in sync with `--sidebar-w` in `styles.css`. */
export const DEFAULT_SIDEBAR_WIDTH = 300;
export const MIN_SIDEBAR_WIDTH = 200;
export const MAX_SIDEBAR_WIDTH = 560;

/** Chat column max width. Keep in sync with `--chat-w` in `styles.css`. */
export const DEFAULT_CHAT_WIDTH = 920;
export const MIN_CHAT_WIDTH = 320;
/** Hard cap; the main area caps a drag further (see `chatWidthBounds`). */
export const MAX_CHAT_WIDTH = 1600;

/**
 * Width the chat column can never use inside `.main-body`: the in-flow turn
 * rail (`--turn-nav-w`, 34px) plus the resizer hit area.
 */
export const CHAT_COLUMN_GUTTER = 40;

/** Width change per arrow-key press on a focused resizer handle. */
export const RESIZE_KEY_STEP = 16;

export interface LayoutPrefs {
  sidebarWidth: number;
  chatWidth: number;
}

export interface WidthBounds {
  min: number;
  max: number;
}

export const SIDEBAR_BOUNDS: WidthBounds = { min: MIN_SIDEBAR_WIDTH, max: MAX_SIDEBAR_WIDTH };
export const CHAT_BOUNDS: WidthBounds = { min: MIN_CHAT_WIDTH, max: MAX_CHAT_WIDTH };

export const DEFAULT_LAYOUT: LayoutPrefs = {
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  chatWidth: DEFAULT_CHAT_WIDTH,
};

function positiveScale(value: number | undefined): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : 1;
}

/** Clamp `value` into `bounds`; non-finite input falls back to the minimum. */
export function clampWidth(value: number, bounds: WidthBounds): number {
  const max = Math.max(bounds.min, bounds.max);
  const numeric = Number.isFinite(value) ? Math.round(value) : bounds.min;
  return Math.min(max, Math.max(bounds.min, numeric));
}

export function clampSidebarWidth(value: number): number {
  return clampWidth(value, SIDEBAR_BOUNDS);
}

export function clampChatWidth(value: number): number {
  return clampWidth(value, CHAT_BOUNDS);
}

/** Normalise a (possibly partial / untrusted) value into clamped prefs. */
export function normalizeLayout(value: unknown): LayoutPrefs {
  const source =
    value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const read = (entry: unknown, fallback: number, clamp: (width: number) => number): number => {
    const numeric =
      typeof entry === "number" ? entry : typeof entry === "string" && entry.trim() !== "" ? Number(entry) : NaN;
    return Number.isFinite(numeric) ? clamp(numeric) : fallback;
  };
  return {
    sidebarWidth: read(source.sidebarWidth, DEFAULT_SIDEBAR_WIDTH, clampSidebarWidth),
    chatWidth: read(source.chatWidth, DEFAULT_CHAT_WIDTH, clampChatWidth),
  };
}

/** Parse a stored `pi-web.layout` value; anything unusable falls back to defaults. */
export function parseLayout(raw: string | null | undefined): LayoutPrefs {
  if (typeof raw !== "string" || raw.trim() === "") return DEFAULT_LAYOUT;
  try {
    return normalizeLayout(JSON.parse(raw));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

export function serializeLayout(prefs: LayoutPrefs): string {
  const normalized = normalizeLayout(prefs);
  return JSON.stringify({ sidebarWidth: normalized.sidebarWidth, chatWidth: normalized.chatWidth });
}

export function isDefaultLayout(prefs: LayoutPrefs): boolean {
  return prefs.sidebarWidth === DEFAULT_SIDEBAR_WIDTH && prefs.chatWidth === DEFAULT_CHAT_WIDTH;
}

/** Read the stored layout (`DEFAULT_LAYOUT` when storage is missing / disabled). */
export function readLayout(storage: StorageLike | null | undefined): LayoutPrefs {
  if (!storage) return DEFAULT_LAYOUT;
  try {
    return parseLayout(storage.getItem(LAYOUT_STORAGE_KEY));
  } catch {
    return DEFAULT_LAYOUT;
  }
}

/** Persist the layout; the defaults are stored as "nothing" (the key is removed). */
export function persistLayout(prefs: LayoutPrefs, storage: StorageLike | null | undefined): void {
  if (!storage) return;
  const normalized = normalizeLayout(prefs);
  try {
    if (isDefaultLayout(normalized)) storage.removeItem(LAYOUT_STORAGE_KEY);
    else storage.setItem(LAYOUT_STORAGE_KEY, serializeLayout(normalized));
  } catch {
    // Quota / disabled storage: the in-memory layout still applies for this tab.
  }
}

/** CSS custom properties that drive the shell columns (`styles.css`). */
export function layoutCssVariables(prefs: LayoutPrefs): Record<string, string> {
  const normalized = normalizeLayout(prefs);
  return {
    "--sidebar-w": `${normalized.sidebarWidth}px`,
    "--chat-w": `${normalized.chatWidth}px`,
  };
}

/** Style target the CSS custom properties are written to (`documentElement.style`). */
export interface LayoutStyleTarget {
  setProperty(property: string, value: string): void;
}

/**
 * Apply the layout to a style target. The variables are written straight onto
 * `:root` instead of through a React `style` prop so that a re-render during a
 * drag (streaming deltas, session list polls) cannot snap the live preview back
 * to the last committed width.
 */
export function applyLayoutVariables(prefs: LayoutPrefs, target: LayoutStyleTarget | null | undefined): void {
  if (!target) return;
  for (const [name, value] of Object.entries(layoutCssVariables(prefs))) target.setProperty(name, value);
}

/**
 * Width while dragging. `scale` is how much the column grows per pixel the
 * handle travels: 1 for the sidebar (the handle is the column's own edge) and 2
 * for the centered chat column (both edges move, so the handle has to move with
 * the pointer to stay under it).
 */
export function dragResizeWidth(options: {
  startWidth: number;
  startX: number;
  x: number;
  bounds: WidthBounds;
  scale?: number;
}): number {
  const scale = positiveScale(options.scale);
  const delta = Number.isFinite(options.x) && Number.isFinite(options.startX) ? options.x - options.startX : 0;
  return clampWidth(options.startWidth + delta * scale, options.bounds);
}

/** Keyboard nudge for a focused resizer handle; `null` means "key not handled". */
export function keyboardResizeWidth(options: {
  current: number;
  key: string;
  bounds: WidthBounds;
  step?: number;
  scale?: number;
}): number | null {
  const step = (options.step !== undefined && options.step > 0 ? options.step : RESIZE_KEY_STEP) * positiveScale(options.scale);
  switch (options.key) {
    case "ArrowLeft":
      return clampWidth(options.current - step, options.bounds);
    case "ArrowRight":
      return clampWidth(options.current + step, options.bounds);
    case "Home":
      return clampWidth(options.bounds.min, options.bounds);
    case "End":
      return clampWidth(options.bounds.max, options.bounds);
    default:
      return null;
  }
}

/** Bounds for the chat column given the width the main area can give it. */
export function chatWidthBounds(availableWidth: number): WidthBounds {
  const available = Number.isFinite(availableWidth) ? availableWidth : MAX_CHAT_WIDTH;
  return { min: MIN_CHAT_WIDTH, max: Math.max(MIN_CHAT_WIDTH, Math.min(MAX_CHAT_WIDTH, Math.floor(available))) };
}

/** Guarded `localStorage` accessor (`null` when storage is unavailable). */
export function layoutStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (candidate && typeof candidate.getItem === "function") return candidate;
  } catch {
    // Private mode / disabled storage: the layout stays in memory for this tab.
  }
  return null;
}
