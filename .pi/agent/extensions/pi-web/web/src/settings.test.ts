/**
 * Settings page contract: the pure settings model (sections, `Ctrl+,`
 * shortcut detection, composer shortcut select values, browser storage keys)
 * plus source/stylesheet assertions pinning the "one settings page" layout —
 * no theme/shortcut menus in the header, main view or composer, a single
 * settings entry in the sidebar footer, and a `role="dialog"` +
 * `aria-modal="true"` settings dialog with the three groups.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

import {
  DEFAULT_SETTINGS_GROUP,
  LOCAL_STORAGE_KEYS,
  SETTINGS_GROUPS,
  SETTINGS_SHORTCUT_LABEL,
  SHORTCUT_ACTIONS,
  SHORTCUT_ACTION_HINTS,
  SHORTCUT_ACTION_LABELS,
  SHORTCUT_PRESETS,
  SHORTCUT_TUI_SELECT_VALUE,
  hasShortcutOverride,
  isSettingsGroupId,
  isSettingsShortcut,
  parseShortcutSelectValue,
  shortcutPresetValue,
  shortcutSelectValue,
  shortcutSourceLabel,
  storedPreferenceKeys,
  tuiShortcutSummary,
} from "./settings.ts";
import { KEYMAP_STORAGE_KEY, formatChords, resolveKeymap, type KeybindingOverrides } from "./keymap.ts";
import { THEME_STORAGE_KEY } from "./theme.ts";
import { LAYOUT_STORAGE_KEY } from "./layout.ts";
import { DRAFTS_STORAGE_KEY, type StorageLike } from "./drafts.ts";
import { FOLD_STORAGE_KEY } from "./collapse.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");

// ---------------------------------------------------------------------------
// Pure model
// ---------------------------------------------------------------------------

test("settings sections: Appearance / Shortcuts / Other in display order", () => {
  assert.deepEqual(
    SETTINGS_GROUPS.map((group) => group.id),
    ["appearance", "shortcuts", "other"],
  );
  assert.deepEqual(
    SETTINGS_GROUPS.map((group) => group.label),
    ["Appearance", "Shortcuts", "Other"],
  );
  for (const group of SETTINGS_GROUPS) {
    assert.ok(group.hint.length > 0, `${group.id} hint`);
  }
  assert.equal(DEFAULT_SETTINGS_GROUP, "appearance");
  assert.equal(isSettingsGroupId("appearance"), true);
  assert.equal(isSettingsGroupId("shortcuts"), true);
  assert.equal(isSettingsGroupId("other"), true);
  assert.equal(isSettingsGroupId("appearance "), false);
  assert.equal(isSettingsGroupId("theme"), false);
  assert.equal(isSettingsGroupId(null), false);
  assert.equal(isSettingsGroupId(3), false);
});

test("isSettingsShortcut: only Ctrl+, / Cmd+, opens the settings page", () => {
  assert.equal(SETTINGS_SHORTCUT_LABEL, "Ctrl+,");
  assert.equal(isSettingsShortcut({ key: ",", ctrlKey: true }), true);
  assert.equal(isSettingsShortcut({ key: ",", metaKey: true }), true);
  // Plain comma (typed in the composer), other modifiers and other keys do not.
  assert.equal(isSettingsShortcut({ key: "," }), false);
  assert.equal(isSettingsShortcut({ key: ",", shiftKey: true, ctrlKey: true }), false);
  assert.equal(isSettingsShortcut({ key: ",", altKey: true, ctrlKey: true }), false);
  assert.equal(isSettingsShortcut({ key: "<", shiftKey: true, ctrlKey: true }), false);
  assert.equal(isSettingsShortcut({ key: ".", ctrlKey: true }), false);
  assert.equal(isSettingsShortcut({ key: "Escape", ctrlKey: true }), false);
  // The TUI keymap's own chords never collide with the settings shortcut.
  const keymap = resolveKeymap(null, null);
  for (const action of SHORTCUT_ACTIONS) {
    for (const chord of keymap[action]) {
      assert.equal(isSettingsShortcut({ key: chord, ctrlKey: true }), false, chord);
    }
  }
});

test("shortcut select model: follow TUI / unbound / preset / custom round-trip", () => {
  const tui = { submit: ["ctrl+enter", "ctrl+s"], newline: ["enter", "shift+enter", "ctrl+j"], interrupt: ["escape"] };

  // No overrides: every action is on the "follow the TUI" sentinel (Radix
  // `Select.Item` rejects an empty value, so `""` cannot be the item value).
  const base = resolveKeymap(tui, null);
  for (const action of SHORTCUT_ACTIONS) {
    assert.equal(shortcutSelectValue(base, action), SHORTCUT_TUI_SELECT_VALUE, action);
    assert.ok(SHORTCUT_TUI_SELECT_VALUE.length > 0, "the sentinel is a real item value for Radix Select");
    assert.equal(shortcutSourceLabel(base, action), "TUI", action);
  }
  assert.equal(hasShortcutOverride(base), false);
  assert.equal(
    tuiShortcutSummary(base),
    "Send Ctrl+Enter / Ctrl+S · Newline Enter / Shift+Enter / Ctrl+J · Stop Esc",
  );

  // A web override wins and is persisted as a JSON chord list.
  const overrides: KeybindingOverrides = { submit: ["alt+enter"], interrupt: [] };
  const resolved = resolveKeymap(tui, overrides);
  assert.equal(hasShortcutOverride(resolved), true);
  assert.equal(shortcutSelectValue(resolved, "submit"), '["Alt+Enter"]');
  assert.equal(shortcutSourceLabel(resolved, "submit"), "override");
  assert.equal(shortcutSelectValue(resolved, "interrupt"), "[]");
  assert.equal(shortcutSourceLabel(resolved, "interrupt"), "override");
  assert.equal(shortcutSelectValue(resolved, "newline"), SHORTCUT_TUI_SELECT_VALUE);
  assert.equal(shortcutSourceLabel(resolved, "newline"), "TUI");
  assert.equal(formatChords(resolved.interrupt), "unbound");
  // The sentinel (follow TUI) never counts as an override.
  const cleared = resolveKeymap(tui, { submit: null, newline: null, interrupt: null });
  assert.equal(hasShortcutOverride(cleared), false);
  assert.equal(shortcutSelectValue(cleared, "submit"), SHORTCUT_TUI_SELECT_VALUE);

  // TUI defaults apply when keybindings.json has no entry for an action.
  const defaults = resolveKeymap(null, null);
  assert.equal(shortcutSourceLabel(defaults, "submit"), "TUI default");
  assert.equal(tuiShortcutSummary(defaults), "Send Enter · Newline Shift+Enter / Ctrl+J · Stop Esc");
});

test("parseShortcutSelectValue: follow TUI (null), unbound ([]), chords, bad input", () => {
  assert.equal(parseShortcutSelectValue(SHORTCUT_TUI_SELECT_VALUE), null, "the Select sentinel means follow TUI");
  assert.equal(parseShortcutSelectValue(""), null, "the legacy empty option value still means follow TUI");
  assert.deepEqual(parseShortcutSelectValue("[]"), []);
  assert.deepEqual(parseShortcutSelectValue('["Ctrl+Enter"]'), ["Ctrl+Enter"]);
  assert.deepEqual(parseShortcutSelectValue('["Enter","Ctrl+J"]'), ["Enter", "Ctrl+J"]);
  // Unusable values fall back to "follow the TUI binding", never throw.
  assert.equal(parseShortcutSelectValue("not json"), null);
  assert.equal(parseShortcutSelectValue('{"submit":["enter"]}'), null);
  assert.equal(parseShortcutSelectValue("12"), null);
  // Every preset value parses back into the canonical chords shown in the select.
  for (const action of SHORTCUT_ACTIONS) {
    assert.ok(SHORTCUT_ACTION_LABELS[action].length > 0, action);
    assert.ok(SHORTCUT_ACTION_HINTS[action].length > 0, action);
    assert.ok(SHORTCUT_PRESETS[action].length > 0, action);
    for (const preset of SHORTCUT_PRESETS[action]) {
      const value = shortcutPresetValue(preset);
      const parsed = parseShortcutSelectValue(value);
      assert.deepEqual(parsed, preset.map((chord) => formatChords([chord])));
    }
  }
  // Presets are canonical single chords, so the select can compare them to the
  // stored override value (`shortcutSelectValue`) directly.
  assert.equal(shortcutPresetValue(["ctrl+enter"]), '["Ctrl+Enter"]');
  assert.equal(shortcutPresetValue(["shift+enter"]), '["Shift+Enter"]');
});

test("local storage keys: the settings page lists every key pi-web remembers", () => {
  assert.deepEqual(LOCAL_STORAGE_KEYS, [
    THEME_STORAGE_KEY,
    KEYMAP_STORAGE_KEY,
    LAYOUT_STORAGE_KEY,
    DRAFTS_STORAGE_KEY,
    FOLD_STORAGE_KEY,
  ]);
  assert.deepEqual(LOCAL_STORAGE_KEYS, [
    "pi-web.theme",
    "pi-web.keymap",
    "pi-web.layout",
    "pi-web.drafts",
    "pi-web.folds",
  ]);
});

test("storedPreferenceKeys: reports which keys are set, tolerates missing/throwing storage", () => {
  const data: Record<string, string> = { "pi-web.theme": "dark", "pi-web.layout": "{}", other: "x" };
  const storage: StorageLike = {
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
    removeItem: (key) => {
      delete data[key];
    },
  };
  assert.deepEqual(storedPreferenceKeys(storage), ["pi-web.theme", "pi-web.layout"]);
  assert.deepEqual(storedPreferenceKeys(null), []);
  // An empty value still counts as stored (the key exists).
  data["pi-web.keymap"] = "";
  assert.deepEqual(storedPreferenceKeys(storage), ["pi-web.theme", "pi-web.keymap", "pi-web.layout"]);
  // A storage that throws on read degrades to what was readable so far.
  const throwing: StorageLike = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {},
    removeItem: () => {},
  };
  assert.deepEqual(storedPreferenceKeys(throwing), []);
});

// ---------------------------------------------------------------------------
// Source contract: one settings entry, one settings page
// ---------------------------------------------------------------------------

test("the old theme / shortcuts menus are gone and no component still references them", () => {
  // `ThemeMenu.tsx` / `ShortcutsMenu.tsx` were folded into the settings dialog.
  assert.equal(existsSync(new URL("./components/ThemeMenu.tsx", import.meta.url)), false, "ThemeMenu.tsx removed");
  assert.equal(existsSync(new URL("./components/ShortcutsMenu.tsx", import.meta.url)), false, "ShortcutsMenu.tsx removed");

  const header = read("./components/Header.tsx");
  assert.doesNotMatch(header, /ThemeMenu|ShortcutsMenu|theme-menu|shortcuts-menu/, "Header has no theme/shortcut menu");
  assert.doesNotMatch(header, /theme|onThemeChange/, "Header takes no theme props");
  const mainView = read("./components/MainView.tsx");
  assert.doesNotMatch(mainView, /ThemeMenu|ShortcutsMenu|theme-menu|shortcuts-menu/, "MainView chrome has no settings menu");
  assert.doesNotMatch(mainView, /onThemeChange/, "MainView takes no theme props");
  const composer = read("./components/Composer.tsx");
  assert.doesNotMatch(composer, /ShortcutsMenu|shortcuts-menu/, "Composer has no shortcuts menu");
  assert.doesNotMatch(composer, /onSetKeybindingOverride|onResetKeybindings/, "Composer takes no shortcut handlers");
  // The composer still resolves its own keymap (submit / newline / interrupt).
  assert.match(composer, /actionForEvent\(keymap, event\)/);
});

test("settings entry: a single gear button in the sidebar footer", () => {
  const sidebar = read("./components/Sidebar.tsx");
  assert.match(sidebar, /onOpenSettings: \(\) => void/, "Sidebar takes onOpenSettings");
  assert.match(sidebar, /className="sidebar-footer\b/, "host-owned sidebar footer hook");
  // The footer is pinned to the bottom of the sidebar column by Tailwind
  // (`mt-auto` + `shrink-0`), so it stays there even when the plugin slots
  // render nothing (the pre-shadcn `.sidebar-footer` CSS rule is gone).
  assert.match(sidebar, /sidebar-footer mt-auto flex shrink-0/, "footer is pushed to the bottom of the column");
  // One icon-only settings entry: the kit `IconButton` (shadcn Button + Radix
  // Tooltip) carries `aria-label="Settings"` from `label`, a lucide `Settings`
  // icon, and the Ctrl+, shortcut in its tooltip. No hand-drawn SVG remains.
  assert.match(sidebar, /<IconButton/, "footer gear is a kit IconButton");
  assert.match(sidebar, /label="Settings"/, "gear button is labelled Settings (aria-label)");
  assert.match(sidebar, /icon=\{<Settings \/>\}/, "gear icon is lucide Settings");
  assert.match(sidebar, /import \{[^}]*\bSettings\b[^}]*\} from "lucide-react"/, "icon comes from lucide-react");
  assert.match(sidebar, /tooltip=\{`Settings \(\$\{SETTINGS_SHORTCUT_LABEL\}\)`\}/, "tooltip names the shortcut");
  assert.doesNotMatch(sidebar, /<svg|GearIcon|<button/, "no hand-drawn svg / raw button in the footer");
  assert.match(sidebar, /onClick=\{onOpenSettings\}/, "footer button opens the dialog");
  // The footer sits after the plugin surface, so it is pinned to the bottom of
  // the sidebar column (and of the mobile drawer).
  const footer = sidebar.indexOf("sidebar-footer");
  assert.ok(footer > sidebar.indexOf('name="sidebar.left"'), "footer follows the sidebar.left slot");
  assert.ok(footer > sidebar.indexOf("pluginErrors"), "footer follows plugin errors");

  const app = read("./App.tsx");
  assert.match(app, /onOpenSettings=\{openSettings\}/, "App wires the sidebar gear to the dialog");
  assert.match(app, /const \[settingsOpen, setSettingsOpen\] = useState\(false\)/, "settingsOpen state");
  assert.match(app, /const openSettings = useCallback\(\(\) => setSettingsOpen\(true\), \[\]\)/);
  assert.match(app, /const closeSettings = useCallback\(\(\) => setSettingsOpen\(false\), \[\]\)/);
  // The shell shortcut opens the settings page, never while a modal or a
  // dropdown owns the key, and only once the shell is ready (not at login).
  assert.match(app, /if \(!isSettingsShortcut\(event\) \|\| event\.defaultPrevented\) return;/);
  // Phase 2a: the menus are portaled to `<body>` — `[role="menu"]` (the kit
  // `KitMenu` / Radix `DropdownMenu`) plus the filtered picker's
  // `[data-slot="popover-content"]` panel (Popover + cmdk) are what shield
  // them now, not the old `.menu-pop` class.
  assert.match(app, /document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\)\) return;/);
  assert.doesNotMatch(
    app.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""),
    /\.menu-pop/,
    "no legacy .menu-pop probe left",
  );
  assert.match(app, /if \(phase !== "ready"\) return;\n    const onKeyDown = \(event: KeyboardEvent\) => \{\n      if \(!isSettingsShortcut/);
});

test("App renders SettingsDialog with theme, keymap, layout and connection props", () => {
  const app = read("./App.tsx");
  assert.match(app, /\{settingsOpen && \(\n        <SettingsDialog/);
  const start = app.indexOf("<SettingsDialog");
  const end = app.indexOf("/>", start);
  assert.ok(start > 0 && end > start, "SettingsDialog render block");
  const block = app.slice(start, end);
  for (const prop of [
    "onClose={closeSettings}",
    "theme={themePref}",
    "resolvedTheme={resolvedTheme}",
    "onThemeChange={handleThemeChange}",
    "keymap={keymap}",
    "onSetKeybindingOverride={handleSetKeybindingOverride}",
    "onResetKeybindings={handleResetKeybindings}",
    "layout={layout}",
    "onResetLayout={handleResetLayout}",
    "conn={conn}",
    "offline={!online}",
  ]) {
    assert.ok(block.includes(prop), `SettingsDialog missing ${prop}`);
  }
  // Header / MainView are rendered without the removed theme props.
  const headerStart = app.indexOf("<Header");
  const headerBlock = app.slice(headerStart, app.indexOf("/>", headerStart));
  assert.doesNotMatch(headerBlock, /theme=|onThemeChange=/, "Header rendered without theme props");
  const mainStart = app.indexOf("<MainView");
  const mainBlock = app.slice(mainStart, app.indexOf("/>", mainStart));
  assert.doesNotMatch(mainBlock, /theme=|onThemeChange=/, "MainView rendered without theme props");
  // Settings → Other resets the layout through the same commit path as the resizer.
  assert.match(app, /const handleResetLayout = useCallback\(\(\) => \{\n    commitLayout\(\{ sidebarWidth: DEFAULT_SIDEBAR_WIDTH, chatWidth: DEFAULT_CHAT_WIDTH \}\);/);
});

test("SettingsDialog: AppDialog modal semantics, three Tabs groups, Escape / focus handling", () => {
  const dialog = read("./components/SettingsDialog.tsx");
  // Phase 2c: the modal shell is the kit `AppDialog` (Radix `Dialog`). It — not
  // this file — carries `role="dialog"`, `aria-modal="true"` (the shell's
  // Escape handlers key on `[aria-modal="true"]`), `aria-labelledby`,
  // the focus trap and Escape (see `kit.test.ts` + `dialogs.test.ts`).
  assert.match(dialog, /import \{ AppDialog \} from "\.\/kit\/Dialog\.tsx"/, "settings shell is the kit AppDialog");
  assert.match(dialog, /<AppDialog\n\s+open\n/, "mounted dialogs are always open (App gates the mount)");
  assert.match(dialog, /onOpenChange=\{\(next\) => \{\n\s+if \(!next\) onClose\(\);/, "Escape / close funnels into onClose");
  assert.match(dialog, /titleId="settings-dialog-title"/, "aria-labelledby target");
  assert.match(dialog, /title="Settings"/, "heading is the dialog title");
  assert.match(dialog, /closeLabel="Close settings"/, "close icon button stays labelled");
  // The three groups are shadcn/Radix `Tabs` driven by the pure settings model.
  assert.match(dialog, /import \{ Tabs, TabsContent, TabsList, TabsTrigger \} from "\.\/kit\/Tabs\.tsx"/, "section nav is the shadcn Tabs wrapper");
  assert.match(dialog, /<Tabs\n\s+value=\{group\}/, "controlled Tabs value");
  assert.match(dialog, /if \(isSettingsGroupId\(next\)\) setGroup\(next\)/, "only known group ids are accepted");
  assert.match(dialog, /orientation=\{narrowTabs \? "horizontal" : "vertical"\}/, "vertical rail on desktop, horizontal row on phones");
  assert.match(dialog, /<TabsList aria-label="Settings sections"/, "tablist keeps its accessible name");
  assert.match(dialog, /SETTINGS_GROUPS\.map/, "groups come from the pure settings model");
  assert.match(dialog, /\{entry\.id === "appearance" && \(\n\s+<SettingsAppearance/);
  assert.match(dialog, /\{entry\.id === "shortcuts" && \(\n\s+<SettingsShortcuts/);
  assert.match(dialog, /\{entry\.id === "other" && \(\n\s+<SettingsOther/);
  // `role="tab"`, `role="tabpanel"`, `aria-selected`, the tab/panel ids, the
  // focus trap, `Tab` wrapping and the Escape handler are Radix's now: none of
  // the hand-written trap / keydown / focus-restore code may come back.
  const code = dialog.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  for (const legacy of [
    /role="dialog"/,
    /aria-modal/,
    /role="tablist"/,
    /role="tabpanel"/,
    /FOCUSABLE_SELECTOR/,
    /addEventListener\("keydown"/,
    /onDialogKeyDown|onTabListKeyDown/,
    /onCloseRef/,
    /tabIndex=\{/,
  ]) {
    assert.doesNotMatch(code, legacy, `hand-written modal code came back: ${legacy}`);
  }
  // Group components exist.
  for (const file of [
    "./components/SettingsAppearance.tsx",
    "./components/SettingsShortcuts.tsx",
    "./components/SettingsOther.tsx",
    "./components/SettingsRow.tsx",
  ]) {
    assert.equal(existsSync(new URL(file, import.meta.url)), true, file);
  }
});

test("settings groups: appearance RadioGroup, shortcut overrides, other prefs", () => {
  const appearance = read("./components/SettingsAppearance.tsx");
  assert.match(appearance, /from "@\/components\/ui\/radio-group"/, "theme picker is a shadcn RadioGroup");
  assert.match(appearance, /<RadioGroup\n\s+value=\{theme\}/, "controlled by the stored preference");
  assert.match(appearance, /if \(!isThemePref\(next\) \|\| next === theme\) return;/, "only theme prefs, no-op on the active one");
  assert.match(appearance, /onThemeChange\(next\)/, "theme applies immediately, no Save button");
  assert.match(appearance, /THEME_PREFS\.map/, "options come from the pure theme model");
  assert.match(appearance, /<RadioGroupItem id=\{`settings-theme-\$\{pref\}`\} value=\{pref\}/, "one radio item per pref");
  assert.match(appearance, /aria-label="Theme"/, "radiogroup name");
  assert.match(appearance, /import \{ Check, Monitor, Moon, Sun \} from "lucide-react"/, "lucide icons (no Icons.tsx shim)");
  assert.doesNotMatch(appearance, /role="radiogroup"|role="radio"|aria-checked/, "ARIA comes from Radix RadioGroup");
  assert.doesNotMatch(appearance, /settings-theme-option|Icons\.tsx/, "no legacy pill classes / icon shim");

  const shortcuts = read("./components/SettingsShortcuts.tsx");
  assert.match(shortcuts, /SHORTCUT_ACTIONS\.map/);
  // shadcn `Select` (Radix): the sentinel item keeps “Follow TUI”, “[]” is
  // Unbound, presets are JSON chords and an unknown override adds a custom row.
  assert.match(shortcuts, /import \{[^}]*\bSelectTrigger\b[^}]*\} from "@\/components\/ui\/select"/, "each row is the shadcn Select");
  assert.match(shortcuts, /<Select\s+value=\{value\}/, "controlled by the stored override value");
  assert.match(shortcuts, /<SelectItem value=\{SHORTCUT_TUI_SELECT_VALUE\}>/, "Follow TUI uses the sentinel value");
  assert.match(shortcuts, /Follow TUI \(\{formatChords\(keymap\.tui\[action\]\)\}\)/);
  assert.match(shortcuts, /<SelectItem value="\[\]">Unbound<\/SelectItem>/);
  assert.match(shortcuts, /onSetOverride\(action, parseShortcutSelectValue\(next\)\)/, "onValueChange parses the picked value");
  assert.match(shortcuts, /<SelectTrigger className=\{SELECT_CLASS\} aria-label=\{`\$\{SHORTCUT_ACTION_LABELS\[action\]\} shortcut`\}/, "each select is named");
  assert.match(shortcuts, /<SelectValue \/>/, "the current value is shown by SelectValue");
  assert.match(
    shortcuts,
    /value !== SHORTCUT_TUI_SELECT_VALUE && value !== "\[\]" && !isPreset && \(/,
    "an unknown override still gets a custom row",
  );
  assert.doesNotMatch(shortcuts, /<select|<option/, "no hand-styled native select left");
  assert.match(shortcuts, /<Btn/, "reset button is the kit Btn");
  assert.match(shortcuts, /Reset to TUI/);
  assert.match(shortcuts, /disabled=\{!anyOverride\}/);
  assert.doesNotMatch(shortcuts, /settings-select|settings-tui|settings-foot|settings-note/, "no legacy settings class hooks");

  const other = read("./components/SettingsOther.tsx");
  assert.match(other, /title="Column widths"/);
  assert.match(other, /<Btn/, "Reset layout is the kit Btn");
  assert.match(other, /Reset layout/);
  assert.match(other, /disabled=\{defaultLayout\}/);
  assert.match(other, /LOCAL_STORAGE_KEYS\.map/);
  assert.match(other, /import \{ Badge \} from "@\/components\/ui\/badge"/, "storage keys are shadcn Badges");
  assert.match(other, /<Badge\s+variant="outline"\s+data-stored=\{present\}/, "each pill is a Badge marked stored/absent");
  assert.match(other, /storedPreferenceKeys\(settingsStorage\(\)\)/);
  assert.match(other, /title="Connection"/);
  assert.match(other, /data-stored=\{present\}/, "stored keys are marked for styling/tests");
  assert.doesNotMatch(other, /settings-key|settings-row/, "no legacy settings class hooks");

  // `SettingsRow` keeps its prop contract; only the styling changed.
  const row = read("./components/SettingsRow.tsx");
  assert.match(row, /export interface SettingsRowProps/);
  for (const prop of ["title: string;", "description?: ReactNode;", "current?: ReactNode;", "children?: ReactNode;"]) {
    assert.ok(row.includes(prop), `SettingsRowProps keeps ${prop}`);
  }
  assert.match(row, /export function SettingsRow\(\{ title, description, current, children \}: SettingsRowProps\)/);
  assert.match(row, /current !== undefined && \(/, "current is optional (read-only rows omit it)");
  assert.match(row, /<h3 className="text-\[13px\] font-semibold text-foreground">\{title\}<\/h3>/);
  assert.match(row, /font-mono text-\[11px\]/, "the current value keeps its mono keycap");
  assert.doesNotMatch(row, /settings-row-title|settings-row-current|settings-row-desc/, "no legacy settings class hooks");
});

test("stylesheet: sidebar footer pin, settings dialog is Tailwind + Tabs, no .settings-* rules left", () => {
  const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  // No leftover theme/shortcut popover styling.
  assert.doesNotMatch(clean, /\.theme-menu/, "theme menu CSS removed");
  assert.doesNotMatch(clean, /\.shortcuts-/, "shortcuts menu CSS removed");
  assert.doesNotMatch(clean, /pointer:\s*coarse/, "shortcuts editor no longer hidden on touch devices");

  // Sidebar footer is pinned to the bottom of the column and flex-fixed — by
  // Tailwind now (`mt-auto shrink-0`); the old `.sidebar-footer` rule is gone.
  assert.doesNotMatch(clean, /\.sidebar-footer\s*\{/, ".sidebar-footer component rule removed");
  const sidebar = read("./components/Sidebar.tsx");
  assert.match(sidebar, /sidebar-footer mt-auto flex shrink-0 items-center/, "footer pin is Tailwind now");
  // The footer gear is an icon-only kit button: its 30px desktop / 40px touch
  // hit box comes from `[data-kit="icon-btn"]` and its muted colour from
  // `text-muted-foreground`; no `.sidebar-settings-*` rule (or text-label
  // residue) may come back.
  assert.match(sidebar, /className="text-muted-foreground hover:text-foreground"/, "gear muted colour");
  assert.doesNotMatch(clean, /\.sidebar-settings-btn/, ".sidebar-settings-btn rule removed");
  assert.doesNotMatch(clean, /\.sidebar-settings-label/, "dead gear text-label rule removed");
  assert.match(clean, /\[data-kit="icon-btn"\]\s*\{\s*width:\s*30px;\s*height:\s*30px;\s*\}/, "desktop gear hit box is 30×30");

  // Phase 2c: the whole `.settings-*` block and the `.modal-card.settings-dialog`
  // override are gone — the dialog is `AppDialog` + `Tabs` + Tailwind.
  for (const selector of [
    ".settings-dialog",
    ".settings-head",
    ".settings-body",
    ".settings-nav",
    ".settings-tab",
    ".settings-panel",
    ".settings-row",
    ".settings-tui-summary",
    ".settings-select",
    ".settings-foot",
    ".settings-note",
    ".settings-key",
    ".settings-theme-option",
    ".settings-theme-icon",
    ".settings-theme-check",
  ]) {
    assert.ok(!clean.includes(selector), `styles.css still carries the retired rule "${selector}"`);
  }

  // The dialog card, the tab rail and the scrollable panel are Tailwind in
  // `SettingsDialog.tsx`: fixed height + inner scrolling on desktop, the phone
  // bottom sheet + horizontal tab row through `max-sm:` classes, the inactive
  // Radix panel hidden by `data-[state=inactive]:hidden` (a plain `hidden`
  // attribute would lose to `display: flex`).
  const dialog = read("./components/SettingsDialog.tsx");
  assert.match(dialog, /h-\[min\(600px,calc\(var\(--app-h,100dvh\)-32px\)\)\]/, "fixed card height");
  assert.match(dialog, /grid-rows-\[auto_1fr\]/, "header + body rows");
  assert.match(dialog, /overflow-hidden p-0/, "card padding/overflow owned by the shell");
  assert.match(dialog, /w-\[min\(720px,100%\)\] max-w-\[calc\(100%-2rem\)\] sm:max-w-\[720px\]/, "720px card (beats the preset sm:max-w-sm)");
  assert.match(dialog, /max-sm:top-auto max-sm:bottom-0 max-sm:h-\[calc\(var\(--app-h,100dvh\)-12px\)\]/, "phone bottom sheet");
  assert.match(dialog, /max-sm:w-full max-sm:max-w-none max-sm:translate-y-0 max-sm:rounded-t-2xl max-sm:rounded-b-none/);
  assert.match(dialog, /border-r border-border bg-transparent p-2\.5/, "vertical section rail");
  assert.match(dialog, /max-sm:flex-row max-sm:items-center/, "horizontal tab row on phones");
  assert.match(dialog, /max-sm:overflow-x-auto/, "phone tab row scrolls");
  assert.match(dialog, /overflow-y-auto/, "panel scrolls");
  assert.match(dialog, /data-\[state=inactive\]:hidden/, "inactive panels hidden");
  assert.match(dialog, /data-active:border-primary-border data-active:bg-primary-soft data-active:text-primary/, "active tab on the accent tokens");
  assert.match(dialog, /max-sm:min-h-10/, "phone tab touch target ≥40px");
  assert.match(dialog, /NARROW_TABS_QUERY = "\(max-width: 639\.98px\)"/, "same breakpoint as the max-sm: sheet");

  // Touch targets ≤820px: the theme options, the shortcut selects and the kit
  // buttons (gear included) stay ≥40px.
  const appearance = read("./components/SettingsAppearance.tsx");
  assert.match(appearance, /max-\[820px\]:min-h-10/, "theme options ≥40px on touch");
  const shortcuts = read("./components/SettingsShortcuts.tsx");
  assert.match(shortcuts, /max-\[820px\]:min-h-10/, "shortcut selects ≥40px on touch");
  assert.match(
    css,
    /@media \(max-width: 820px\) \{[\s\S]*?\/\* Touch targets: ≥40px[\s\S]*?\[data-kit="icon-btn"\]\s*\{\s*width:\s*40px;\s*height:\s*40px;\s*\}/,
    "gear touch target ≥40px ≤820px",
  );
  assert.doesNotMatch(clean, /\.sidebar-settings-btn\s*\{[^}]*min-height:/, "no per-gear touch-size override");
});

test("docs describe the settings page (web/README.md, README.md, plugin spec, FLOW.md)", () => {
  const webReadme = read("../README.md");
  assert.match(webReadme, /Settings/);
  assert.match(webReadme, /Ctrl\+,/);
  assert.match(webReadme, /sidebar footer/);
  assert.match(webReadme, /SettingsDialog\.tsx/);
  const rootReadme = read("../../README.md");
  assert.match(rootReadme, /settings page|Settings page/);
  const spec = read("../../PIWEB_PLUGIN_SPEC.md");
  assert.match(spec, /settings page|Settings dialog/);
  const flow = read("../../docs/FLOW.md");
  assert.match(flow, /Settings/);
});
