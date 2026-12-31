/**
 * Phase 2c-1 contract: the dialogs + settings page + resizer are shadcn/ui.
 *
 *  - `SettingsDialog` + `Settings{Appearance,Shortcuts,Other,Row}`,
 *    `StartCliDialog` and `LayoutResizer` render the kit `AppDialog` / shadcn
 *    `Tabs` / `RadioGroup` / `Input` / `Button` + Tailwind, with no hand-written
 *    modal/`.btn`/chip/`.settings-*` classes left.
 *  - The modal wiring the shell depends on still holds: `[aria-modal="true"]`
 *    for `App.tsx`'s Escape shield, Escape/focus/trap from Radix, `Escape`
 *    never closing from a text field or native `<select>`, and one Escape press
 *    closing the dialog even while a hover tooltip is showing (S1).
 *  - `LayoutResizer` keeps its pointer/keyboard logic verbatim and only moved
 *    its visuals onto Tailwind + the accent tokens.
 *  - `styles.css` lost the legacy `.btn*` / `.icon-btn` / `.toast*` / `.chip` /
 *    `.settings-*` / `.cwd-*` rules (Phase 2c-1) and the hand-written
 *    `.modal-*` / `.field*` / `.text-input` / `.badge*` / `.import-*` layer
 *    (Phase 2c-2, when `ImportDialog` moved onto `AppDialog`).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
/** Source without comments (prose must not trip the class scans). */
const code = (path: string): string =>
  read(path)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
const css = read("./styles.css");
const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The components migrated in Phase 2c-1. */
const PHASE_2C1 = [
  "./components/SettingsDialog.tsx",
  "./components/SettingsAppearance.tsx",
  "./components/SettingsShortcuts.tsx",
  "./components/SettingsOther.tsx",
  "./components/SettingsRow.tsx",
  "./components/StartCliDialog.tsx",
  "./components/LayoutResizer.tsx",
] as const;

/** Class names the retired hand-written primitives used. */
const RETIRED = [
  "modal-backdrop",
  "modal-card",
  "modal-card-wide",
  "modal-head",
  "modal-title",
  "modal-text",
  "modal-spacer",
  "modal-actions",
  "modal-error",
  "settings-dialog",
  "settings-head",
  "settings-body",
  "settings-nav",
  "settings-tab",
  "settings-panel",
  "settings-panel-head",
  "settings-panel-title",
  "settings-panel-hint",
  "settings-row",
  "settings-row-head",
  "settings-row-title",
  "settings-row-current",
  "settings-row-desc",
  "settings-row-control",
  "settings-tui-summary",
  "settings-tui-label",
  "settings-tui-value",
  "settings-select",
  "settings-foot",
  "settings-note",
  "settings-key",
  "settings-key-list",
  "settings-theme-options",
  "settings-theme-option",
  "settings-theme-icon",
  "settings-theme-text",
  "settings-theme-label",
  "settings-theme-hint",
  "settings-theme-check",
  "cwd-suggestions",
  "cwd-suggestion-list",
  "cwd-suggestion",
  "chip",
  "text-input",
  "field",
  "field-label",
  "field-hint",
  "badge",
  "badge-sm",
  "btn",
  "btn-primary",
  "btn-ghost",
  "btn-danger-ghost",
  "btn-block",
  "btn-sm",
  "btn-icon",
  "icon-btn",
];

/** Every quoted token a source renders or sets as a class (incl. `const …_CLASS`). */
function classTokens(source: string): string[] {
  const tokens: string[] = [];
  for (const match of source.matchAll(/"([^"\n]*)"/g)) {
    for (const token of match[1].split(/\s+/)) tokens.push(token);
  }
  for (const match of source.matchAll(/`([^`\n]*)`/g)) {
    for (const token of match[1].replace(/\$\{[^}]*\}/g, " ").split(/\s+/)) tokens.push(token);
  }
  return tokens;
}

// ---------------------------------------------------------------------------
// Sources: shadcn/kit primitives only
// ---------------------------------------------------------------------------

test("2c-1 components: shadcn/kit primitives, no retired class hooks, no fallbacks", () => {
  for (const path of PHASE_2C1) {
    const source = code(path);
    // No hand-drawn SVG, no raw colour (token utilities / `var(--token)` only).
    assert.doesNotMatch(source, /<svg/i, `${path} draws its own SVG`);
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/, `${path} hard-codes a colour`);
    // Never a `var(--token, fallback)` for a palette token: the palette owns the
    // values. `--app-h` is the one exception — `App.tsx` writes the visible
    // height there at runtime (soft keyboard), so `var(--app-h, 100dvh)` is the
    // documented fallback for browsers without `visualViewport`.
    assert.doesNotMatch(source, /var\(--(?!app-h\s*,)[a-z0-9-]+\s*,/, `${path} falls back from a token`);
    // No retired primitive class may come back.
    for (const token of classTokens(source)) {
      if (RETIRED.includes(token)) {
        assert.fail(`${path} still renders the retired class "${token}"`);
      }
    }
  }
});

test("SettingsDialog: AppDialog + Tabs + RadioGroup, groups and props unchanged", () => {
  const dialog = code("./components/SettingsDialog.tsx");
  assert.match(dialog, /from "\.\/kit\/Tabs\.tsx"/, "section nav is the shadcn Tabs wrapper");
  assert.match(dialog, /from "\.\/kit\/Dialog\.tsx"/, "modal shell is the kit AppDialog");
  // The props contract with `App.tsx` is untouched (it is what the settings
  // page is: theme, keymap, layout, connection).
  for (const prop of [
    "onClose: () => void;",
    "theme: ThemePref;",
    "resolvedTheme: ResolvedTheme;",
    "onThemeChange: (theme: ThemePref) => void;",
    "keymap: ResolvedKeymap;",
    "onSetKeybindingOverride: (action: KeyAction, chords: string[] | null) => void;",
    "onResetKeybindings: () => void;",
    "layout: LayoutPrefs;",
    "onResetLayout: () => void;",
    "conn: ConnectionState;",
    "offline?: boolean;",
  ]) {
    assert.ok(dialog.includes(prop), `SettingsDialogProps keeps ${prop}`);
  }
  // The three groups come from the pure model and each panel renders its component.
  assert.match(dialog, /SETTINGS_GROUPS\.map/, "groups come from settings.ts");
  assert.match(dialog, /entry\.id === "appearance" && \(/, "appearance panel");
  assert.match(dialog, /entry\.id === "shortcuts" && \(/, "shortcuts panel");
  assert.match(dialog, /entry\.id === "other" && \(/, "other panel");
  assert.match(dialog, /DEFAULT_SETTINGS_GROUP/, "opens on the default group");
  assert.match(dialog, /isSettingsGroupId\(next\)/, "value guard");
  // `Ctrl+,` stays App logic (the dialog never listens for keys itself).
  assert.doesNotMatch(dialog, /Ctrl|,`|isSettingsShortcut/, "the dialog does not own the shortcut");

  const appearance = code("./components/SettingsAppearance.tsx");
  assert.match(appearance, /RadioGroup/, "theme picker is a Radix RadioGroup");
  assert.match(appearance, /isThemePref\(next\)/, "value guard from theme.ts");
  assert.match(appearance, /THEME_HINTS\[pref\]/);
  assert.match(appearance, /THEME_LABELS\[pref\]/);
  assert.match(appearance, /resolved/, "the Auto hint still shows the resolved theme");
  assert.match(appearance, /data-active=\{active\}/, "active card marked for styling/measurement");

  const row = code("./components/SettingsRow.tsx");
  assert.match(row, /export function SettingsRow\(\{ title, description, current, children \}: SettingsRowProps\)/);
  assert.match(row, /<section/, "rows are sections");
  assert.match(row, /<h3/, "row heading");
});

test("kit Tabs wrapper forwards orientation (the vendored ui/tabs root drops it)", () => {
  const wrapper = code("./components/kit/Tabs.tsx");
  assert.match(wrapper, /import \{ Tabs as TabsPrimitive \} from "radix-ui"/, "same Radix primitive as the vendor file");
  assert.match(wrapper, /(?<!data-)orientation=\{orientation\}/, "orientation reaches the Radix root (roving focus + aria-orientation)");
  assert.match(wrapper, /data-orientation=\{orientation\}/, "and still drives the Tailwind variants");
  assert.match(wrapper, /export \{ TabsContent, TabsList, TabsTrigger \}/, "vendored subcomponents are re-exported");
  // The vendor file stays untouched: it destructures `orientation` without
  // forwarding it, which is why the wrapper exists.
  const vendor = read("./components/ui/tabs.tsx");
  assert.match(vendor, /function Tabs\(\{\s+className,\s+orientation = "horizontal",\s+\.\.\.props\s+\}/, "vendor Tabs unchanged");
  assert.doesNotMatch(vendor, /(?<!data-)orientation=\{orientation\}/, "vendor still drops orientation (wrapper owns the fix)");
});

test("StartCliDialog: AppDialog + Input + kit Btn + Field, chips, error alert, busy", () => {
  const source = code("./components/StartCliDialog.tsx");
  assert.match(source, /import \{ AppDialog \} from "\.\/kit\/Dialog\.tsx"/);
  assert.match(source, /import \{ Input \} from "@\/components\/ui\/input"/);
  assert.match(source, /import \{ Button \} from "@\/components\/ui\/button"/, "recent-directory pills are shadcn Buttons");
  assert.match(source, /import \{ Btn \} from "\.\/kit\/Btn\.tsx"/, "Start / Cancel are kit Btns");
  assert.match(source, /import \{ Field \} from "\.\/kit\/Field\.tsx"/, "the path field uses the kit Field layout");

  // Dialog shell contract: heading, close label, busy lock, Escape → onCancel.
  assert.match(source, /<AppDialog\s+open\s+onOpenChange=\{\(next\) => \{/, "cancel/Escape funnels through onOpenChange");
  assert.match(source, /titleId="start-cli-title"/);
  assert.match(source, /title="Start pi CLI"/);
  assert.match(source, /closeLabel="Close"/);
  assert.match(source, /busy=\{busy\}/, "busy blocks Escape / outside / close in AppDialog");
  assert.match(source, /description=\{/, "the explanatory paragraph is the dialog description");

  // The cwd field keeps its label, hint, validation and error semantics.
  assert.match(source, /<Field label="Working directory" htmlFor="start-cli-cwd" hint=\{CWD_POLICY_HINT\}>/);
  assert.match(source, /<Input\s+id="start-cli-cwd"/, "shadcn Input wired to the Field label");
  assert.match(source, /aria-invalid=\{error \? true : undefined\}/, "invalid state exposed");
  assert.match(source, /disabled=\{busy\}/, "the field locks while starting");
  assert.match(source, /spellCheck=\{false\}/, "no autocorrect on a path");
  assert.match(source, /validateCwdInput\(cwd\)/, "the pure cwd validation is unchanged");
  assert.match(source, /await onStart\(check\.cwd\)/);
  assert.match(source, /if \(result\.ok\) onCancel\(\);\s+else setError\(result\.error \?\? "Could not start the pi CLI"\);/, "success cancels, failure shows inline");
  assert.match(source, /role="alert"/, "errors are a live alert region");
  assert.match(source, /editedRef\.current = true;/, "typing / picking a chip stops the async prefill");

  // Recent directories: one-click pills that fill the field, mark the active one.
  assert.match(source, /suggestions\.slice\(0, 8\)\.map\(\(dir\) => \{/, "at most 8 suggestions");
  assert.match(source, /const active = dir === cwd\.trim\(\);/, "active pill follows the field");
  assert.match(source, /data-active=\{active \? "true" : undefined\}/);
  assert.match(source, /title=\{dir\}/, "full path stays in the title");
  assert.match(source, /role="group" aria-label="Recent directories"/, "grouped + named");
  assert.match(source, /setCwd\(dir\);/, "click fills the field");

  // Actions: Cancel (ghost) + Start (default primary), spinner while busy.
  assert.match(source, /<Btn variant="ghost" size="default" onClick=\{onCancel\} disabled=\{busy\}>/, "Cancel");
  assert.match(source, /<Btn type="submit" variant="default" size="default" disabled=\{busy\}>/, "Start");
  assert.match(source, /<span className="spinner spinner-xs" aria-hidden="true" \/> Starting…/, "busy spinner kept");
  assert.match(source, /onSubmit=\{\(event\) => \{\s+event\.preventDefault\(\);\s+void submit\(\);\s+\}\}/, "the form still submits");

  // Phone: bottom sheet with the safe-area inset, ≥40px pills.
  assert.match(source, /max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0/);
  assert.match(source, /max-sm:pb-\[calc\(14px\+env\(safe-area-inset-bottom,0px\)\)\]/, "home-bar inset");
  assert.match(source, /max-\[820px\]:min-h-10/, "pills stay ≥40px on touch");
});

test("LayoutResizer: pointer/keyboard logic verbatim, visuals Tailwind on the accent tokens", () => {
  const source = code("./components/LayoutResizer.tsx");
  // --- logic: untouched ---------------------------------------------------
  for (const [pattern, label] of [
    [/import \{[\s\S]*?\bclampWidth\b[\s\S]*?\bdragResizeWidth\b[\s\S]*?\bkeyboardResizeWidth\b[\s\S]*?\} from "\.\.\/layout\.ts"/, "pure layout helpers"],
    [/if \(event\.pointerType === "mouse" && event\.button !== 0\) return;/, "primary button only"],
    [/const startWidth = clampWidth\(width, resolveBounds\(\)\);/, "drag starts clamped"],
    [/node\.setPointerCapture\(event\.pointerId\);/, "pointer capture"],
    [/node\.classList\.add\("dragging"\);/, "drag state class (no re-render)"],
    [/document\.body\.classList\.add\("layout-resizing"\);/, "body cursor guard"],
    [/drag\.frame = requestAnimationFrame\(\(\) => \{/, "rAF-throttled preview"],
    [/target\?\.setProperty\(cssVar, `\$\{px\}px`\);/, "writes the CSS variable straight to the target"],
    [/onCommit\(drag\.width\);/, "commits once on release"],
    [/preview\(width\);/, "cancelled drag restores the committed width"],
    [/keyboardResizeWidth\(\{ current: width, key: event\.key, bounds: resolveBounds\(\), scale \}\)/, "keyboard resize kept"],
    [/onDoubleClick=\{onReset\}/, "double-click resets"],
    [/role="separator"/, "separator role"],
    [/aria-orientation="vertical"/, "orientation"],
    [/aria-valuemin=\{bounds\.min\}[\s\S]*?aria-valuemax=\{bounds\.max\}[\s\S]*?aria-valuenow=\{width\}/, "aria values"],
    [/tabIndex=\{0\}/, "keyboard focusable"],
    [/data-resizer=\{kind\}/, "stable test hook"],
  ] as const) {
    assert.match(source, pattern, `LayoutResizer lost ${label}`);
  }
  // Not a Radix Slider: the shell's width variables are drag-driven.
  assert.doesNotMatch(source, /ui\/slider|Slider/, "kept as a pointer handle, not a Radix Slider");
  // --- visuals: Tailwind + tokens ----------------------------------------
  assert.match(source, /cursor-col-resize touch-none/, "handle cursor / touch-action");
  assert.match(source, /before:bg-primary before:opacity-0 before:transition-opacity/, "accent hairline");
  assert.match(source, /hover:before:opacity-100 focus-visible:before:opacity-100 \[&\.dragging\]:before:opacity-100/, "hairline appears on hover / focus / drag");
  assert.match(source, /focus-visible:bg-primary-soft/, "focus ring on the accent-soft token");
  assert.match(source, /layout-resizer relative z-20 w-\[9px\]/, "`.layout-resizer` stays as the ≤900px hook");
  assert.match(source, /left-\[min\(calc\(\(100%_-_var\(--turn-nav-w\)\)_\/_2_\+_var\(--chat-w\)_\/_2\),calc\(100%_-_var\(--turn-nav-w\)\)\)\]/, "chat handle geometry");
  // The hand-written box rules are gone; the drag cursor guard stays.
  for (const gone of [".layout-resizer::before", ".layout-resizer-sidebar", ".layout-resizer-chat", ".layout-resizer:focus-visible", ".layout-resizer:hover"]) {
    assert.ok(!cleanCss.includes(gone), `styles.css still carries "${gone}"`);
  }
  assert.doesNotMatch(cleanCss, /\.layout-resizer \{[^}]*cursor: col-resize;/, "hand-written resizer box removed");
  assert.match(cleanCss, /body\.layout-resizing \{[^}]*cursor: col-resize;[^}]*user-select: none;/, "drag cursor guard");
  assert.match(cleanCss, /@media \(max-width: 900px\) \{[\s\S]*?\.layout-resizer \{\s*display: none;/, "≤900px hides the handles");
});

// ---------------------------------------------------------------------------
// Modal wiring + S1
// ---------------------------------------------------------------------------

test("modal wiring: AppDialog's aria-modal, the shell Escape shield and every dialog on the kit shell", () => {
  const app = code("./App.tsx");
  // The shell still backs off while a modal is open...
  assert.match(app, /return !document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\);/, "escapeIsFree shield");
  assert.match(app, /if \(document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\)\) return;/, "Ctrl+, shield");
  // ...because every dialog renders it through the kit `AppDialog`, which sets
  // `aria-modal="true"` explicitly (Radix omits it).
  const kitDialog = code("./components/kit/Dialog.tsx");
  assert.match(kitDialog, /aria-modal="true"/, "AppDialog sets aria-modal explicitly");
  assert.match(kitDialog, /role="dialog"/);
  for (const file of [
    "./components/SettingsDialog.tsx",
    "./components/StartCliDialog.tsx",
    "./components/ImportDialog.tsx",
  ]) {
    const source = code(file);
    assert.match(source, /<AppDialog/, `${file} renders AppDialog`);
    assert.doesNotMatch(source, /DialogTrigger|aria-modal|role="dialog"/, `${file} does not hand-roll the modal shell`);
  }
  // Phase 2c-2: `ImportDialog` (the last hand-written dialog) is on the kit
  // shell too — its heading/close/busy contract is unchanged.
  const importDialog = code("./components/ImportDialog.tsx");
  assert.match(importDialog, /titleId="import-dialog-title"/, "aria-labelledby target kept");
  assert.match(importDialog, /closeLabel="Close"/, "close icon button label kept");
  assert.match(importDialog, /busy=\{busy\}/, "busy locks Escape / outside / close while importing or switching");
  assert.match(importDialog, /onOpenChange=\{\(next\) => \{\s+if \(!next\) onClose\(\);/, "close funnels into onClose");
  assert.equal(existsSync(new URL("./components/ImportDialog.tsx", import.meta.url)), true);
  // App still mounts the three dialogs the same way (settings gated on state,
  // Start CLI / Import unmounted when closed).
  assert.match(app, /\{settingsOpen && \(\n\s+<SettingsDialog/);
  assert.match(app, /\{startCliOpen && \(\n\s+<StartCliDialog/);
  assert.match(app, /\{importOpen && \(\n\s+<ImportDialog/);
});

test("S1: hover-only tooltips forward Escape to the enclosing dialog", () => {
  const escapeModule = read("./components/kit/dialogEscape.ts");
  assert.match(escapeModule, /export const DialogEscapeProvider = DialogEscapeContext\.Provider/);
  assert.match(escapeModule, /export function useDialogEscape\(\): DialogEscape \| null/);
  assert.match(escapeModule, /closeFromTooltip: \(\) => void/, "the forwarder contract");

  const kitDialog = code("./components/kit/Dialog.tsx");
  assert.match(kitDialog, /<DialogEscapeProvider value=\{escapeForwarder\}>/, "AppDialog provides the forwarder");
  assert.match(kitDialog, /closeFromTooltip: \(\) => requestClose\("escape"\)/, "forwarded Escape goes through the busy gate");

  const iconButton = code("./components/kit/IconButton.tsx");
  // Hover-only, controlled: focus can never open the tooltip (Radix's own
  // open-on-focus path is disabled by not passing `onOpenChange`).
  assert.match(iconButton, /const \[hoverOpen, setHoverOpen\] = React\.useState\(false\)/);
  assert.match(iconButton, /<Tooltip open=\{hoverOpen\}>/);
  assert.doesNotMatch(iconButton, /onOpenChange/);
  assert.doesNotMatch(iconButton, /onFocus/);
  // While a modal is open, the tooltip is the top DismissableLayer: it closes
  // itself and forwards the key so ONE Escape closes the dialog (the old
  // behaviour needed two — the first only dismissed the tooltip).
  assert.match(iconButton, /onEscapeKeyDown=\{\(event\) => \{/);
  // Escape always dismisses the hover tooltip — Radix's own `onDismiss` only
  // calls `setOpen(false)`, which is a no-op while `open` is `hoverOpen`.
  assert.match(iconButton, /onEscapeKeyDown=\{\(event\) => \{[\s\S]{0,400}?setHoverOpen\(false\);/, "Escape closes the tooltip (dialog or not)");
  assert.match(iconButton, /setHoverOpen\(false\);[\s\S]{0,400}?if \(!dialogEscape\) return;/, "outside a dialog Radix keeps the key");
  assert.match(iconButton, /event\.preventDefault\(\);\s+dialogEscape\.closeFromTooltip\(\);/, "inside a modal the dialog closes on the same press");
  // Touch / disabled / opted-out keep their old behaviour: no tooltip root.
  assert.match(iconButton, /if \(!showTooltip\) return button;/);
  // Both migrated dialogs' close controls are IconButtons inside the provider
  // (`ImportDialog` joins them in 2c-2).
  for (const file of [
    "./components/SettingsDialog.tsx",
    "./components/StartCliDialog.tsx",
    "./components/ImportDialog.tsx",
  ]) {
    assert.match(code(file), /<AppDialog/, `${file} is inside the provider`);
  }
});

test("AppDialog: the opener is captured before commit (autoFocus-safe) and focus is returned on close", () => {
  const kitDialog = code("./components/kit/Dialog.tsx");
  // Radix `DialogContentModal` preventDefaults `onCloseAutoFocus` and focuses
  // its (absent) trigger, so AppDialog restores the opener itself.
  assert.match(kitDialog, /onCloseAutoFocus=\{\(event\) => \{[\s\S]{0,200}?event\.preventDefault\(\);/, "Radix's null-trigger focus is suppressed");
  // Captured **during render**: `StartCliDialog` mounts `<Input autoFocus />`,
  // whose `commitMount` runs before both layout and passive effects, so an
  // effect would capture the dialog's own field and the restore would then
  // be a no-op (`isConnected` false) — focus fell to `<body>` on close.
  assert.match(
    kitDialog,
    /if \(open && openerRef\.current === null && typeof document !== "undefined"\) \{\s+const active = document\.activeElement;\s+if \(active instanceof HTMLElement && isDialogOpener\(active\)\) openerRef\.current = active;/,
    "render-phase opener capture",
  );
  assert.match(kitDialog, /import \{[^}]*\bisDialogOpener\b[^}]*\} from "\.\/model\.ts"/, "opener predicate comes from the pure model");
  assert.doesNotMatch(kitDialog, /openerRef\.current = document\.activeElement/, "no effect-time capture (autoFocus already moved focus in)");
  assert.doesNotMatch(kitDialog, /useLayoutEffect/, "not a layout effect either — commitMount beats it");
  // The restore itself: on unmount / close, focus the opener if it still exists.
  assert.match(kitDialog, /return \(\) => \{\s+const opener = openerRef\.current;\s+openerRef\.current = null;\s+if \(opener && opener\.isConnected\) opener\.focus\(\);/, "focus returns to the opener");
  // The reason the timing matters: the Start CLI body auto-focuses its field.
  assert.match(code("./components/StartCliDialog.tsx"), /<Input\s+id="start-cli-cwd"[\s\S]{0,200}?autoFocus/, "Start CLI still auto-focuses the cwd field");
});

// ---------------------------------------------------------------------------
// Stylesheet: what went away and what `ImportDialog` still needs
// ---------------------------------------------------------------------------

test("stylesheet: legacy primitives + dialog rules removed, ImportDialog's layer + globals kept", () => {
  const gone = [
    ".btn {",
    ".btn-primary {",
    ".btn-ghost {",
    ".btn-danger-ghost {",
    ".btn-block",
    ".btn-sm {",
    ".btn-icon",
    ".icon-btn {",
    ".toasts {",
    ".toast {",
    ".toast-error {",
    ".toast-close {",
    ".chip {",
  ];
  for (const selector of gone) {
    assert.ok(!cleanCss.includes(selector), `styles.css still carries the retired rule "${selector}"`);
  }
  for (const selector of [
    ".settings-dialog",
    ".settings-head",
    ".settings-body",
    ".settings-nav",
    ".settings-tab",
    ".settings-panel",
    ".settings-row",
    ".settings-select",
    ".settings-foot",
    ".settings-note",
    ".settings-key",
    ".settings-theme-option",
    ".cwd-suggestions",
    ".cwd-suggestion-list",
    "button.cwd-suggestion",
  ]) {
    assert.ok(!cleanCss.includes(selector), `styles.css still carries the retired rule "${selector}"`);
  }
  // The legacy `.btn` touch overrides went with the rules themselves.
  assert.doesNotMatch(cleanCss, /\.btn-sm\s*\{[^}]*min-height/, "no .btn-sm touch rule");
  assert.doesNotMatch(cleanCss, /\.btn-icon/, "no .btn-icon touch rule");
  assert.doesNotMatch(cleanCss, /\.toast-close/, "no .toast-close touch rule");

  // Phase 2c-2: `ImportDialog` migrated as well, so the hand-written modal
  // layer it used to render is gone — every `.modal-*` / `.field*` /
  // `.text-input` / `.badge*` / `.import-*` rule and the compact 36px row-button
  // override with it. What stays for the import dialog is the tree indent
  // custom property (14px desktop / 10px ≤640px).
  for (const gone of [
    ".modal-backdrop {",
    ".modal-card {",
    ".modal-head {",
    ".modal-title {",
    ".modal-text {",
    ".modal-spacer {",
    ".modal-actions {",
    ".modal-error {",
    ".modal-card-wide {",
    ".field {",
    ".field-label {",
    ".field-hint {",
    ".text-input {",
    ".badge {",
    ".badge.source-foreign {",
    ".import-dialog {",
    ".import-list {",
    ".import-row {",
    ".import-row.selected {",
    ".import-switch {",
  ]) {
    assert.ok(!cleanCss.includes(gone), `ImportDialog's retired rule "${gone}" must be gone`);
  }
  assert.doesNotMatch(cleanCss, /\.import-row-actions \[data-kit="btn"\]/, "the 36px row-button touch override is gone (≥40px now)");
  assert.doesNotMatch(cleanCss, /@media \(max-width: 640px\) \{[\s\S]*?\.modal-backdrop \{/, "the hand-written phone sheet is gone (Tailwind max-sm: now)");
  assert.match(cleanCss, /\n\.import-tree \{\s*--import-tree-indent: 14px;\s*\}/, "tree indent custom property (desktop)");
  assert.match(
    cleanCss,
    /@media \(max-width: 640px\) \{[\s\S]*?\.import-tree \{\s*--import-tree-indent: 10px;\s*\}/,
    "tree indent steps down on phones",
  );

  // Dead kit class names (`kit-btn`, `kit-icon-btn`, `kit-dialog*` — no CSS rule
  // anywhere) were dropped from the kit JSX in Phase 2c; the real hooks are the
  // `data-kit` / `data-slot` attributes, which the stylesheet and tests key on.
  for (const file of ["kit/Btn.tsx", "kit/IconButton.tsx", "kit/Dialog.tsx"]) {
    const source = code(`./components/${file}`);
    for (const dead of ["kit-btn", "kit-icon-btn", "kit-dialog"]) {
      assert.doesNotMatch(source, new RegExp(`"${dead}[\s"]`), `${file} still renders the dead "${dead}" class`);
    }
  }
  assert.match(code("./components/kit/Btn.tsx"), /data-kit="btn"/, "Btn keeps the data-kit hook");
  assert.match(code("./components/kit/IconButton.tsx"), /data-kit="icon-btn"/, "IconButton keeps the data-kit hook");
  assert.match(code("./components/ui/dialog.tsx"), /data-slot="dialog-content"/, "the dialog content hook lives in the vendor layer");
  assert.match(cleanCss, /\[data-kit="icon-btn"\] \{[^}]*width: 30px;/, "the hit-box rule stays keyed on data-kit");

  // Global layer untouched: palette + bridge, base layer, markdown renderer,
  // plugin slots, shell geometry, safe-area, spinner/chevron hooks.
  assert.match(cleanCss, /:root,\s*\n:root\[data-theme="dark"\] \{/, "dark palette");
  assert.match(cleanCss, /:root\[data-theme="light"\] \{/, "light palette");
  assert.match(cleanCss, /@theme inline \{/, "token bridge");
  assert.match(cleanCss, /@layer base \{/, "base element layer");
  assert.match(cleanCss, /\.markdown pre \{/, "markdown renderer");
  assert.match(cleanCss, /\.plugin-slot \{/, "plugin slots");
  assert.match(cleanCss, /\.app-shell \{[\s\S]*?height: 100dvh;/, "app shell box");
  assert.match(cleanCss, /\.spinner \{/, "shared spinner (StartCliDialog / ImportDialog)");
  assert.match(cleanCss, /\.chevron\.open \{/, "fold chevron rotation");
  assert.match(cleanCss, /env\(safe-area-inset-bottom, 0px\)/, "safe-area insets");
});
