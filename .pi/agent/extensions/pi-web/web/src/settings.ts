/**
 * Settings page model + per-browser preference helpers.
 *
 * pi-web keeps every preference in this browser only (`localStorage`:
 * `pi-web.theme`, `pi-web.keymap`, `pi-web.layout`, `pi-web.drafts`,
 * `pi-web.folds`) — there is no `/api/settings` route. The single settings
 * page (`components/SettingsDialog.tsx`, opened from the sidebar footer gear
 * or `Ctrl+,`) groups them into three sections:
 *
 *  1. `appearance` — Auto / Dark / Light theme (`theme.ts`).
 *  2. `shortcuts` — composer keybindings: TUI baseline + per-browser overrides
 *     (`keymap.ts`).
 *  3. `other` — layout widths reset, local storage keys, read-only connection
 *     state.
 *
 * Pure module (no DOM / React imports) so `node --test` can run this file.
 */

import {
  KEYMAP_STORAGE_KEY,
  formatChord,
  formatChords,
  type KeyAction,
  type KeyEventLike,
  type ResolvedKeymap,
} from "./keymap.ts";
import { THEME_STORAGE_KEY } from "./theme.ts";
import { LAYOUT_STORAGE_KEY } from "./layout.ts";
import { DRAFTS_STORAGE_KEY, type StorageLike } from "./drafts.ts";
import { FOLD_STORAGE_KEY } from "./collapse.ts";

// ---------------------------------------------------------------------------
// Sections (left-hand nav in the settings dialog)
// ---------------------------------------------------------------------------

export type SettingsGroupId = "appearance" | "shortcuts" | "other";

export interface SettingsGroup {
  id: SettingsGroupId;
  /** Tab label, also the left-hand nav item. */
  label: string;
  /** One-line hint under the group heading. */
  hint: string;
}

/** Sections of the settings page, in display order. */
export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  { id: "appearance", label: "Appearance", hint: "Theme for this browser — applies immediately." },
  { id: "shortcuts", label: "Shortcuts", hint: "Composer keybindings: TUI baseline + per-browser overrides." },
  { id: "other", label: "Other", hint: "Column widths, local browser storage and connection state." },
];

export const DEFAULT_SETTINGS_GROUP: SettingsGroupId = "appearance";

export function isSettingsGroupId(value: unknown): value is SettingsGroupId {
  return value === "appearance" || value === "shortcuts" || value === "other";
}

// ---------------------------------------------------------------------------
// Opening the settings page (`Ctrl+,` / `Cmd+,`)
// ---------------------------------------------------------------------------

/** Human label for the shell shortcut that opens the settings page. */
export const SETTINGS_SHORTCUT_LABEL = "Ctrl+,";

/** True for `Ctrl+,` / `Cmd+,` (no other modifier): opens the settings dialog. */
export function isSettingsShortcut(event: KeyEventLike): boolean {
  if (event.key !== ",") return false;
  if (event.altKey === true || event.shiftKey === true) return false;
  return event.ctrlKey === true || event.metaKey === true;
}

// ---------------------------------------------------------------------------
// Shortcuts section: composer keybinding overrides
// ---------------------------------------------------------------------------

export const SHORTCUT_ACTIONS: readonly KeyAction[] = ["submit", "newline", "interrupt"];

export const SHORTCUT_ACTION_LABELS: Record<KeyAction, string> = {
  submit: "Send",
  newline: "Newline",
  interrupt: "Stop",
};

export const SHORTCUT_ACTION_HINTS: Record<KeyAction, string> = {
  submit: "Send the prompt — steers the running turn while the agent is busy.",
  newline: "Insert a newline in the composer.",
  interrupt: "Stop the running turn.",
};

/** Common single-chord presets offered per action (web override side). */
export const SHORTCUT_PRESETS: Record<KeyAction, readonly string[][]> = {
  submit: [["enter"], ["ctrl+enter"], ["super+enter"], ["ctrl+s"], ["alt+enter"], ["shift+enter"], ["ctrl+j"]],
  newline: [["shift+enter"], ["ctrl+j"], ["enter"], ["ctrl+enter"], ["alt+enter"], ["super+enter"]],
  interrupt: [["escape"], ["ctrl+c"], ["ctrl+enter"]],
};

/**
 * Sentinel `SelectItem` value for "follow the TUI binding". Radix `Select.Item`
 * rejects an empty value, so the picker cannot use `""` (the old native
 * `<select>` option value) for the no-override case.
 */
export const SHORTCUT_TUI_SELECT_VALUE = "follow-tui";

/**
 * `SelectItem` value for one action: `SHORTCUT_TUI_SELECT_VALUE` = follow the
 * TUI binding (no override), `"[]"` = bound to nothing, a JSON array = this
 * browser's web override. Mirrors `keymap.sources[action] === "web"`.
 */
export function shortcutSelectValue(keymap: ResolvedKeymap, action: KeyAction): string {
  return keymap.sources[action] === "web" ? JSON.stringify(keymap[action]) : SHORTCUT_TUI_SELECT_VALUE;
}

/** Canonical `SelectItem` value of a preset (chords labelled like the select shows them). */
export function shortcutPresetValue(preset: readonly string[]): string {
  return JSON.stringify(preset.map(formatChord));
}

/**
 * Parse a select value back into the override stored by `applyOverride`:
 * `SHORTCUT_TUI_SELECT_VALUE` (and the legacy `""`) → `null` (follow the TUI
 * binding), `"[]"` → `[]` (unbound), a JSON array of chords → those chords.
 * Unusable input falls back to `null`.
 */
export function parseShortcutSelectValue(value: string): string[] | null {
  if (typeof value !== "string" || value === "" || value === SHORTCUT_TUI_SELECT_VALUE) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  return parsed.map((entry) => String(entry));
}

/** True when at least one action carries a per-browser override. */
export function hasShortcutOverride(keymap: ResolvedKeymap): boolean {
  return SHORTCUT_ACTIONS.some((action) => keymap.sources[action] === "web");
}

/** The TUI baseline shown above the per-action pickers. */
export function tuiShortcutSummary(keymap: ResolvedKeymap): string {
  return SHORTCUT_ACTIONS.map((action) => `${SHORTCUT_ACTION_LABELS[action]} ${formatChords(keymap.tui[action])}`).join(
    " · ",
  );
}

/** Where one action's effective chord comes from (shown next to the value). */
export function shortcutSourceLabel(keymap: ResolvedKeymap, action: KeyAction): string {
  const source = keymap.sources[action];
  if (source === "web") return "override";
  return source === "tui" ? "TUI" : "TUI default";
}

// ---------------------------------------------------------------------------
// Other section: browser-local preferences (no server-side settings)
// ---------------------------------------------------------------------------

/** Every `localStorage` key pi-web remembers in this browser. */
export const LOCAL_STORAGE_KEYS: readonly string[] = [
  THEME_STORAGE_KEY,
  KEYMAP_STORAGE_KEY,
  LAYOUT_STORAGE_KEY,
  DRAFTS_STORAGE_KEY,
  FOLD_STORAGE_KEY,
];

/** Guarded `localStorage` accessor (`null` when storage is unavailable). */
export function settingsStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (candidate && typeof candidate.getItem === "function") return candidate;
  } catch {
    // Private mode / disabled storage: report nothing stored.
  }
  return null;
}

/** Which of `LOCAL_STORAGE_KEYS` currently hold a value in this browser. */
export function storedPreferenceKeys(storage?: StorageLike | null): string[] {
  if (!storage) return [];
  const present: string[] = [];
  for (const key of LOCAL_STORAGE_KEYS) {
    try {
      if (storage.getItem(key) !== null) present.push(key);
    } catch {
      return present;
    }
  }
  return present;
}
