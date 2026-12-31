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

  // No overrides: every action follows the TUI baseline (`""`).
  const base = resolveKeymap(tui, null);
  for (const action of SHORTCUT_ACTIONS) {
    assert.equal(shortcutSelectValue(base, action), "", action);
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
  assert.equal(shortcutSelectValue(resolved, "newline"), "");
  assert.equal(shortcutSourceLabel(resolved, "newline"), "TUI");
  assert.equal(formatChords(resolved.interrupt), "unbound");
  // `""` (follow TUI) never counts as an override.
  const cleared = resolveKeymap(tui, { submit: null, newline: null, interrupt: null });
  assert.equal(hasShortcutOverride(cleared), false);
  assert.equal(shortcutSelectValue(cleared, "submit"), "");

  // TUI defaults apply when keybindings.json has no entry for an action.
  const defaults = resolveKeymap(null, null);
  assert.equal(shortcutSourceLabel(defaults, "submit"), "TUI default");
  assert.equal(tuiShortcutSummary(defaults), "Send Enter · Newline Shift+Enter / Ctrl+J · Stop Esc");
});

test("parseShortcutSelectValue: follow TUI (null), unbound ([]), chords, bad input", () => {
  assert.equal(parseShortcutSelectValue(""), null);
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
  // Phase 2a: the menus are Radix popovers portaled to `<body>` with
  // `role="menu"` — that (not the old `.menu-pop` class) is what shields them.
  assert.match(app, /document\.querySelector\('\[aria-modal="true"\], \[role="menu"\]'\)\) return;/);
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

test("SettingsDialog: modal dialog semantics, three groups, Escape / focus / tab handling", () => {
  const dialog = read("./components/SettingsDialog.tsx");
  assert.match(dialog, /role="dialog"/);
  assert.match(dialog, /aria-modal="true"/);
  assert.match(dialog, /aria-labelledby="settings-dialog-title"/);
  assert.match(dialog, /id="settings-dialog-title"/);
  assert.match(dialog, /role="tablist"/);
  assert.match(dialog, /role="tab"/);
  assert.match(dialog, /role="tabpanel"/);
  // The three groups are the tabs from the pure settings model, and every group
  // component is rendered.
  assert.match(dialog, /SETTINGS_GROUPS\.map/);
  assert.match(dialog, /entry\.id === "appearance" && \(\n\s+<SettingsAppearance/);
  assert.match(dialog, /entry\.id === "shortcuts" && \(\n\s+<SettingsShortcuts/);
  assert.match(dialog, /entry\.id === "other" && \(\n\s+<SettingsOther/);
  // Escape closes the dialog (never from a text field / select, never when
  // another handler already consumed the key).
  assert.match(dialog, /if \(event\.key !== "Escape" \|\| event\.defaultPrevented\) return;/);
  assert.match(dialog, /\/\^\(input\|textarea\|select\)\$\/i\.test\(target\.tagName\)\)\) return;/);
  assert.match(dialog, /onCloseRef\.current\(\)/);
  // Focus moves into the dialog on open and back to the opener on close.
  assert.match(dialog, /const opener = document\.activeElement instanceof HTMLElement \? document\.activeElement : null;/);
  assert.match(dialog, /dialogRef\.current\?\.focus\(\)/);
  assert.match(dialog, /if \(opener && opener\.isConnected\) opener\.focus\(\)/);
  // Tab wraps inside the dialog; arrow keys move between the tabs.
  assert.match(dialog, /if \(event\.key !== "Tab"\) return;/);
  assert.match(dialog, /last\.focus\(\)/);
  assert.match(dialog, /first\.focus\(\)/);
  assert.match(dialog, /event\.key === "ArrowDown" \|\| event\.key === "ArrowRight"/);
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

test("settings groups: appearance theme picker, shortcut overrides, other prefs", () => {
  const appearance = read("./components/SettingsAppearance.tsx");
  assert.match(appearance, /role="radiogroup"/);
  assert.match(appearance, /role="radio"/);
  assert.match(appearance, /aria-checked=\{active\}/);
  assert.match(appearance, /THEME_PREFS\.map/);
  assert.match(appearance, /if \(!active\) onThemeChange\(pref\)/, "theme applies immediately, no Save button");

  const shortcuts = read("./components/SettingsShortcuts.tsx");
  assert.match(shortcuts, /SHORTCUT_ACTIONS\.map/);
  assert.match(shortcuts, /Follow TUI \(\{formatChords\(keymap\.tui\[action\]\)\}\)/);
  assert.match(shortcuts, /<option value="\[\]">Unbound<\/option>/);
  assert.match(shortcuts, /onSetOverride\(action, parseShortcutSelectValue\(event\.target\.value\)\)/);
  assert.match(shortcuts, /Reset to TUI/);
  assert.match(shortcuts, /disabled=\{!anyOverride\}/);

  const other = read("./components/SettingsOther.tsx");
  assert.match(other, /title="Column widths"/);
  assert.match(other, /Reset layout/);
  assert.match(other, /disabled=\{defaultLayout\}/);
  assert.match(other, /LOCAL_STORAGE_KEYS\.map/);
  assert.match(other, /storedPreferenceKeys\(settingsStorage\(\)\)/);
  assert.match(other, /title="Connection"/);

  const row = read("./components/SettingsRow.tsx");
  assert.match(row, /className="settings-row-title"/);
  assert.match(row, /className="settings-row-current"/);
  assert.match(row, /className="settings-row-desc"/);
});

test("stylesheet: sidebar footer pin, settings dialog layout and mobile sheet", () => {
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

  // Settings dialog overrides the modal card: fixed height, inner scrolling.
  assert.match(
    clean,
    /\.modal-card\.settings-dialog\s*\{[^}]*height:\s*min\(600px,\s*calc\(var\(--app-h,\s*100dvh\)\s*-\s*32px\)\)\s*;[^}]*overflow:\s*hidden\s*;/,
  );
  assert.match(clean, /\.modal-card\.settings-dialog\s*\{[^}]*padding:\s*0\s*;/);
  assert.match(clean, /\.settings-nav\s*\{[^}]*border-right:\s*1px solid var\(--border\)\s*;/);
  assert.match(clean, /\.settings-panel\s*\{[^}]*overflow-y:\s*auto\s*;/);
  // Inactive tabpanels are `hidden`; the flex display must not beat it.
  assert.match(clean, /\.settings-panel\[hidden\]\s*\{[^}]*display:\s*none\s*;/);
  // Theme option active state uses the accent tokens (both palettes).
  assert.match(clean, /\.settings-theme-option\.active\s*\{[^}]*background:\s*var\(--accent-soft\)\s*;/);
  assert.match(clean, /\.settings-tab\.active\s*\{[^}]*color:\s*var\(--accent\)\s*;/);

  // Phones: the settings dialog becomes a full-height bottom sheet with the
  // section nav as a horizontal tab row.
  const phones = /@media \(max-width: 640px\)\s*\{([\s\S]*)\n\}\s*$/.exec(clean);
  assert.ok(phones, "≤640px block");
  assert.match(phones[1], /\.modal-card\.settings-dialog\s*\{[^}]*height:\s*calc\(var\(--app-h,\s*100dvh\)\s*-\s*12px\)\s*;/);
  assert.match(phones[1], /\.settings-body\s*\{[^}]*flex-direction:\s*column\s*;/);
  assert.match(phones[1], /\.settings-nav\s*\{[^}]*flex-direction:\s*row\s*;/);

  // Touch targets: ≥40px for the gear button, tabs, theme options and selects.
  const narrow = /@media \(max-width: 820px\)\s*\{([\s\S]*?)\n\}\n/.exec(clean);
  assert.ok(narrow, "≤820px block");
  assert.match(clean, /\.settings-theme-option,\s*\n\s*\.settings-select\s*\{[^}]*min-height:\s*40px\s*;/);
  // The gear's ≥40px touch box comes from the kit icon-button rule inside the
  // ≤820px touch block (the per-gear `.sidebar-settings-btn` override is gone).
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
