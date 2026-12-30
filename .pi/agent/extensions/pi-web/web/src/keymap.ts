/**
 * Composer keyboard shortcuts, aligned with pi's TUI keybindings
 * (`<agent-dir>/keybindings.json`, docs/keybindings.md).
 *
 * The daemon serves the user's TUI keybinding file over `GET /api/keybindings`
 * (`tui.input.submit`, `tui.input.newLine`, `app.interrupt`), so the browser
 * follows the same chords the terminal uses. A small per-browser override
 * (stored in localStorage by the composer's shortcut panel) can replace any
 * action without touching the TUI config.
 *
 * Pure module (no DOM / React imports) so `node --test` can run this file.
 */

export type KeyAction = "submit" | "newline" | "interrupt";

/** pi keybinding action ids, in the order the composer resolves them. */
export const TUI_KEY_ACTIONS: Record<KeyAction, string> = {
  submit: "tui.input.submit",
  newline: "tui.input.newLine",
  interrupt: "app.interrupt",
};

export interface KeyBindings {
  submit: string[];
  newline: string[];
  interrupt: string[];
}

/** TUI defaults (docs/keybindings.md); used when no file / no binding is set. */
export const DEFAULT_KEYBINDINGS: KeyBindings = {
  submit: ["enter"],
  newline: ["shift+enter", "ctrl+j"],
  interrupt: ["escape"],
};

export type BindingSource = "web" | "tui" | "default";

export interface ResolvedKeymap extends KeyBindings {
  /** Effective TUI binding per action (defaults + keybindings.json, no web override). */
  tui: KeyBindings;
  /** Where each effective binding came from. */
  sources: Record<KeyAction, BindingSource>;
}

/** Per-browser overrides: `null` / missing = follow the TUI binding. */
export interface KeybindingOverrides {
  submit?: string[] | null;
  newline?: string[] | null;
  interrupt?: string[] | null;
}

export const KEYMAP_STORAGE_KEY = "pi-web.keymap";

export interface KeyChord {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
}

const MODIFIER_RE = /^(ctrl|control|shift|alt|option|opt|meta|super|cmd|command|win)\+/;

const KEY_ALIASES: Record<string, string> = {
  escape: "escape",
  esc: "escape",
  enter: "enter",
  return: "enter",
  tab: "tab",
  space: "space",
  backspace: "backspace",
  delete: "delete",
  del: "delete",
  insert: "insert",
  ins: "insert",
  clear: "clear",
  home: "home",
  end: "end",
  pageup: "pageup",
  pagedown: "pagedown",
  // `formatChord` labels (`PgUp` / `PgDn` / arrows) must parse back, so a
  // persisted or displayed chord round-trips through parseChord.
  pgup: "pageup",
  pgdn: "pagedown",
  up: "up",
  down: "down",
  left: "left",
  right: "right",
  "↑": "up",
  "↓": "down",
  "←": "left",
  "→": "right",
};

function normalizeKeyName(token: string): string | null {
  const key = token.trim().toLowerCase();
  if (!key) return null;
  const alias = KEY_ALIASES[key];
  if (alias) return alias;
  if (/^f([1-9]|1[0-2])$/.test(key)) return key;
  if (key.length === 1) return key;
  return null;
}

/**
 * Parse a pi-style chord string ("ctrl+enter", "shift+enter", "super+k",
 * "alt+ctrl+x") into a normalized chord. Returns null for invalid specs.
 */
export function parseChord(spec: string): KeyChord | null {
  if (typeof spec !== "string") return null;
  let rest = spec.trim().toLowerCase().replace(/\s+/g, "");
  if (!rest) return null;
  const chord: KeyChord = { ctrl: false, alt: false, shift: false, meta: false, key: "" };
  for (;;) {
    const match = MODIFIER_RE.exec(rest);
    if (!match) break;
    switch (match[1]) {
      case "ctrl":
      case "control":
        chord.ctrl = true;
        break;
      case "shift":
        chord.shift = true;
        break;
      case "alt":
      case "option":
      case "opt":
        chord.alt = true;
        break;
      default:
        chord.meta = true;
        break;
    }
    rest = rest.slice(match[0].length);
  }
  const key = normalizeKeyName(rest);
  if (!key) return null;
  chord.key = key;
  return chord;
}

export function chordsEqual(a: KeyChord, b: KeyChord): boolean {
  return a.key === b.key && a.ctrl === b.ctrl && a.alt === b.alt && a.shift === b.shift && a.meta === b.meta;
}

/** Minimal `KeyboardEvent` shape (lets tests pass a plain object). */
export interface KeyEventLike {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}

const EVENT_KEY_NAMES: Record<string, string> = {
  Escape: "escape",
  Enter: "enter",
  Tab: "tab",
  Backspace: "backspace",
  Delete: "delete",
  Insert: "insert",
  Home: "home",
  End: "end",
  PageUp: "pageup",
  PageDown: "pagedown",
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

function eventKeyName(key: string): string | null {
  if (typeof key !== "string" || !key) return null;
  if (key.length === 1) return key === " " ? "space" : key.toLowerCase();
  const mapped = EVENT_KEY_NAMES[key];
  if (mapped) return mapped;
  if (/^F([1-9]|1[0-2])$/.test(key)) return key.toLowerCase();
  return null;
}

/** Normalize a browser keydown event into a chord (null for bare modifiers etc.). */
export function chordFromEvent(event: KeyEventLike): KeyChord | null {
  const key = eventKeyName(event.key);
  if (!key) return null;
  return {
    ctrl: event.ctrlKey === true,
    alt: event.altKey === true,
    shift: event.shiftKey === true,
    meta: event.metaKey === true,
    key,
  };
}

/** Precedence when one chord is bound to several actions: newline, submit, interrupt. */
const ACTION_ORDER: KeyAction[] = ["newline", "submit", "interrupt"];

/** Resolve which composer action (if any) a keydown event triggers. */
export function actionForEvent(bindings: KeyBindings, event: KeyEventLike): KeyAction | null {
  const chord = chordFromEvent(event);
  if (!chord) return null;
  for (const action of ACTION_ORDER) {
    for (const spec of bindings[action]) {
      const parsed = parseChord(spec);
      if (parsed && chordsEqual(parsed, chord)) return action;
    }
  }
  return null;
}

/**
 * True when the browser's own default for this keydown already inserts a
 * newline in a textarea (plain Enter / Shift+Enter). Other newline chords
 * (ctrl+j, alt+enter, ...) need the newline inserted by the composer.
 */
export function isNativeNewlineEvent(event: KeyEventLike): boolean {
  return event.key === "Enter" && event.ctrlKey !== true && event.metaKey !== true && event.altKey !== true;
}

/** Insert "\n" at the selection (used for non-native newline chords). */
export function insertNewline(value: string, selectionStart: number | null, selectionEnd: number | null): { text: string; caret: number } {
  const start = typeof selectionStart === "number" && selectionStart >= 0 ? Math.min(selectionStart, value.length) : value.length;
  const end = typeof selectionEnd === "number" && selectionEnd >= start ? Math.min(selectionEnd, value.length) : start;
  return { text: `${value.slice(0, start)}\n${value.slice(end)}`, caret: start + 1 };
}

function normalizeChordList(value: unknown): string[] | undefined {
  if (typeof value === "string") value = [value];
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string") continue;
    const chord = parseChord(entry);
    if (chord) out.push(formatChord(entry));
  }
  return out;
}

/** Extract the composer-relevant bindings from a `GET /api/keybindings` actions map. */
export function readTuiBindings(actions: Record<string, unknown> | null | undefined): Partial<KeyBindings> {
  const out: Partial<KeyBindings> = {};
  if (!actions) return out;
  for (const action of Object.keys(TUI_KEY_ACTIONS) as KeyAction[]) {
    const list = normalizeChordList(actions[TUI_KEY_ACTIONS[action]]);
    if (list !== undefined) out[action] = list;
  }
  return out;
}

/** Merge TUI defaults + the TUI keybinding file; empty list disables an action. */
export function tuiKeybindings(tui: Partial<KeyBindings> | null | undefined): KeyBindings {
  const out: KeyBindings = {
    submit: [...DEFAULT_KEYBINDINGS.submit],
    newline: [...DEFAULT_KEYBINDINGS.newline],
    interrupt: [...DEFAULT_KEYBINDINGS.interrupt],
  };
  if (tui) {
    for (const action of Object.keys(TUI_KEY_ACTIONS) as KeyAction[]) {
      const list = tui[action];
      if (Array.isArray(list)) out[action] = [...list];
    }
  }
  return out;
}

/** Effective bindings: web override > TUI keybindings file > TUI default. */
export function resolveKeymap(
  tui: Partial<KeyBindings> | null | undefined,
  overrides?: KeybindingOverrides | null,
): ResolvedKeymap {
  const effectiveTui = tuiKeybindings(tui);
  const resolved: ResolvedKeymap = {
    submit: [...effectiveTui.submit],
    newline: [...effectiveTui.newline],
    interrupt: [...effectiveTui.interrupt],
    tui: effectiveTui,
    sources: { submit: "default", newline: "default", interrupt: "default" },
  };
  for (const action of Object.keys(TUI_KEY_ACTIONS) as KeyAction[]) {
    if (tui && Array.isArray(tui[action])) resolved.sources[action] = "tui";
    const override = overrides?.[action];
    if (Array.isArray(override)) {
      const list = normalizeChordList(override) ?? [];
      resolved[action] = list;
      resolved.sources[action] = "web";
    }
  }
  return resolved;
}

const KEY_LABELS: Record<string, string> = {
  enter: "Enter",
  escape: "Esc",
  tab: "Tab",
  space: "Space",
  backspace: "Backspace",
  delete: "Delete",
  insert: "Insert",
  clear: "Clear",
  home: "Home",
  end: "End",
  pageup: "PgUp",
  pagedown: "PgDn",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
};

/** Human label for a chord ("ctrl+enter" -> "Ctrl+Enter"). Invalid specs echo back. */
export function formatChord(spec: string): string {
  const chord = parseChord(spec);
  if (!chord) return typeof spec === "string" ? spec : "";
  const parts: string[] = [];
  if (chord.ctrl) parts.push("Ctrl");
  if (chord.alt) parts.push("Alt");
  if (chord.shift) parts.push("Shift");
  if (chord.meta) parts.push("Super");
  const label =
    KEY_LABELS[chord.key] ??
    (/^f([1-9]|1[0-2])$/.test(chord.key) ? chord.key.toUpperCase() : chord.key.length === 1 ? chord.key.toUpperCase() : chord.key);
  parts.push(label);
  return parts.join("+");
}

/** "Shift+Enter / Ctrl+J" for a list of chords; "unbound" when the action is disabled. */
export function formatChords(list: readonly string[]): string {
  const labels = list.map(formatChord).filter((label) => label.length > 0);
  return labels.length > 0 ? labels.join(" / ") : "unbound";
}

/** Short hint fragment: first chord of the list (or "unbound"). */
export function primaryChord(list: readonly string[]): string {
  const first = list[0];
  return first ? formatChord(first) : "unbound";
}

// ---------------------------------------------------------------------------
// Per-browser override persistence (localStorage)
// ---------------------------------------------------------------------------

/** Parse the persisted overrides JSON; invalid/unknown content is ignored. */
export function parseOverrides(raw: string | null | undefined): KeybindingOverrides {
  if (typeof raw !== "string" || !raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const record = parsed as Record<string, unknown>;
  const out: KeybindingOverrides = {};
  for (const action of Object.keys(TUI_KEY_ACTIONS) as KeyAction[]) {
    const value = record[action];
    if (!Array.isArray(value)) continue;
    const list = normalizeChordList(value);
    if (list !== undefined) out[action] = list;
  }
  return out;
}

export function serializeOverrides(overrides: KeybindingOverrides): string {
  const out: Record<string, string[]> = {};
  for (const action of Object.keys(TUI_KEY_ACTIONS) as KeyAction[]) {
    const value = overrides[action];
    if (Array.isArray(value)) out[action] = [...value];
  }
  return JSON.stringify(out);
}

/** Normalized equality of two chord specs (invalid specs are never equal). */
function sameChord(a: string, b: string): boolean {
  const left = parseChord(a);
  const right = parseChord(b);
  return left !== null && right !== null && chordsEqual(left, right);
}

/**
 * Fold one per-browser pick into the override map (`null` clears the override,
 * so the action follows the TUI binding again).
 *
 * `newline` takes precedence over `submit` when one chord is bound to both, so
 * picking a Send chord that is currently bound to Newline would silently do
 * nothing: that chord is dropped from the newline binding (as a web override,
 * because the TUI baseline would otherwise keep the conflict).
 */
export function applyOverride(
  overrides: KeybindingOverrides | null | undefined,
  tui: Partial<KeyBindings> | null | undefined,
  action: KeyAction,
  chords: string[] | null,
): KeybindingOverrides {
  const next: KeybindingOverrides = { ...(overrides ?? {}) };
  if (chords === null) delete next[action];
  else next[action] = [...chords];
  const picked = next.submit;
  if (action !== "submit" || !Array.isArray(picked) || picked.length === 0) return next;
  const newline = resolveKeymap(tui, next).newline;
  const remaining = newline.filter((chord) => !picked.some((submit) => sameChord(chord, submit)));
  if (remaining.length !== newline.length) next.newline = remaining;
  return next;
}
