/**
 * pi-web theme preference: `Auto` (follow the OS) / `Dark` / `Light`.
 *
 * Stored per browser in `localStorage` under `pi-web.theme` (`"auto"`,
 * `"dark"` or `"light"`). The resolved theme is applied to the document as
 * `data-theme="light" | "dark"` on `<html>` (`document.documentElement`), which
 * selects the matching CSS token block in `styles.css` (`color-scheme` +
 * `--*` variables). `Auto` follows `prefers-color-scheme: light` live (the
 * listener lives in `App.tsx`); an explicit choice overrides the OS.
 *
 * `web/index.html` carries a tiny inline bootstrap that mirrors this logic
 * before the bundle loads, so the very first paint already has the right theme
 * (no white/dark flash).
 *
 * Pure module (no DOM / React imports) so `node --test` can run this file.
 */

import type { StorageLike } from "./drafts.ts";

export const THEME_STORAGE_KEY = "pi-web.theme";

export type ThemePref = "auto" | "dark" | "light";
export type ResolvedTheme = "dark" | "light";

/** Missing / unusable preference → follow the system. */
export const DEFAULT_THEME_PREF: ThemePref = "auto";

/** Offered order in the theme menu. */
export const THEME_PREFS: readonly ThemePref[] = ["auto", "dark", "light"];

export const THEME_LABELS: Record<ThemePref, string> = {
  auto: "Auto",
  dark: "Dark",
  light: "Light",
};

/** One-line explanation shown next to each option in the theme menu. */
export const THEME_HINTS: Record<ThemePref, string> = {
  auto: "Follow system",
  dark: "Always dark",
  light: "Always light",
};

/** `matchMedia` query used for `Auto`: matches when the OS prefers a light UI. */
export const SYSTEM_LIGHT_QUERY = "(prefers-color-scheme: light)";

/**
 * Canvas colour per resolved theme, written to `<meta name="theme-color">`
 * (mobile browser chrome). Keep in sync with `--bg` in `styles.css` and the
 * first-paint inline style in `index.html`.
 */
export const THEME_COLORS: Record<ResolvedTheme, string> = {
  dark: "#0a0a0a",
  light: "#ffffff",
};

export function isThemePref(value: unknown): value is ThemePref {
  return value === "auto" || value === "dark" || value === "light";
}

/** Parse a stored `pi-web.theme` value; anything else falls back to `"auto"`. */
export function parseThemePref(raw: unknown): ThemePref {
  if (typeof raw !== "string") return DEFAULT_THEME_PREF;
  const value = raw.trim().toLowerCase();
  return isThemePref(value) ? value : DEFAULT_THEME_PREF;
}

/**
 * Resolve the stored preference against the OS setting: explicit `dark` /
 * `light` always win, `auto` follows `systemPrefersDark`.
 */
export function resolveTheme(pref: ThemePref, systemPrefersDark: boolean): ResolvedTheme {
  if (pref === "dark") return "dark";
  if (pref === "light") return "light";
  return systemPrefersDark ? "dark" : "light";
}

/** Read the stored preference; unavailable / throwing storage reads as `"auto"`. */
export function readTheme(storage?: StorageLike | null): ThemePref {
  if (!storage) return DEFAULT_THEME_PREF;
  try {
    return parseThemePref(storage.getItem(THEME_STORAGE_KEY));
  } catch {
    return DEFAULT_THEME_PREF;
  }
}

/**
 * Persist the preference (invalid input is normalised to `"auto"`; `"auto"` is
 * stored explicitly). Returns `false` when storage is unavailable / throws —
 * the caller still applies the theme for this tab.
 */
export function writeTheme(pref: unknown, storage?: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    storage.setItem(THEME_STORAGE_KEY, parseThemePref(pref));
    return true;
  } catch {
    return false;
  }
}

/** Drop the stored preference (the next read falls back to `"auto"`). */
export function clearTheme(storage?: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    storage.removeItem(THEME_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

/** `localStorage` when usable (private modes can throw on access), else `null`. */
export function themeStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (candidate && typeof candidate.getItem === "function") return candidate;
  } catch {
    // Private mode / disabled storage: the theme still applies for this tab.
  }
  return null;
}

/** Minimal `<html>` surface needed to apply a theme (DOM + test fakes). */
export interface ThemeRootLike {
  dataset: Record<string, string | undefined>;
  style: { colorScheme: string };
}

/** Write the resolved theme onto the root element (`data-theme` + `color-scheme`). */
export function applyResolvedTheme(resolved: ResolvedTheme, root: ThemeRootLike): void {
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}
