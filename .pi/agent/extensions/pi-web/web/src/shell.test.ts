/**
 * Phase 2a contract: the app shell chrome — `Sidebar`, `Header`, `Selectors` +
 * `Menu`, `Login`, `MainView`, `RightPanel` and the `App.tsx` / `styles.css`
 * shell — is shadcn/ui + Tailwind.
 *
 * `node --test` never imports `.tsx`, so the contract is pinned on the sources
 * (`readFileSync`): which shadcn/kit primitives each component renders, which
 * `aria-*` / `role` / lucide semantics survive, that the plugin DOM contract
 * (`.plugin-slot[data-slot=…]`, `MAIN_VIEW_*_CLASS`, `.sidebar-footer`) is
 * intact, that the old hand-written CSS rules are gone, and that the global
 * layout / mobile / safe-area layer is still there.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const css = read("./styles.css");
const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** The components migrated in Phase 2a (+ the shell that renders them). */
const PHASE_2A = [
  "./App.tsx",
  "./components/Sidebar.tsx",
  "./components/Header.tsx",
  "./components/Selectors.tsx",
  "./components/Menu.tsx",
  "./components/Login.tsx",
  "./components/MainView.tsx",
  "./components/RightPanel.tsx",
] as const;

test("2a components: no legacy hand-written class hooks and no variable fallbacks", () => {
  const legacyClasses = [
    // header chrome
    "header-info",
    "header-title-row",
    "header-title",
    "header-sub",
    "state-indicator",
    "conn-warn",
    "source-live",
    // menu chrome
    "menu-pop",
    "menu-filter",
    "menu-empty",
    "menu-item",
    "menu-trigger",
    // login chrome
    "login-screen",
    "login-card",
    "login-title",
    "login-sub",
    "login-input",
    "login-error",
    "login-hint",
    // shell chrome
    "boot-screen",
    "boot-text",
    "main-area",
    "main-body",
    "sidebar-note",
    "sidebar-settings-btn",
    "plugin-error",
    "right-panel-header",
    "right-panel-title",
    "right-panel-close",
    "right-panel-body",
  ];
  for (const path of PHASE_2A) {
    const source = read(path);
    for (const cls of legacyClasses) {
      assert.doesNotMatch(
        source,
        new RegExp(`["\`\\s]${cls}["\`\\s]`),
        `${path} still renders the legacy .${cls} class`,
      );
    }
    // No `var(--token, fallback)` pairs in component code (token fallbacks hide
    // a missing palette entry and are banned by the design contract).
    assert.doesNotMatch(source, /var\(--[a-z0-9-]+\s*,/, `${path} uses a var(--x, fallback)`);
  }
});

test("stylesheet: the migrated component rules are gone, the global layer stays", () => {
  const gone = [
    ".sidebar-footer {",
    ".sidebar-note {",
    ".sidebar-settings-btn",
    ".boot-screen",
    ".boot-text",
    ".login-screen",
    ".login-card",
    ".login-title",
    ".login-input",
    ".login-error",
    ".main-area",
    ".main-body",
    ".header-info",
    ".header-title",
    ".header-sub",
    ".state-indicator",
    ".conn-warn",
    ".status-dot",
    ".menu {",
    ".menu-pop",
    ".menu-trigger",
    ".menu-item",
    ".menu-filter",
    ".right-panel-header",
    ".right-panel-title",
    ".right-panel-body",
    ".plugin-errors",
  ];
  // `.sidebar` / `.main-header` / `.main-view*` keep only their mobile +
  // safe-area hooks: the desktop chrome boxes are Tailwind now.
  for (const legacy of [
    /\.sidebar \{[^}]*width: var\(--sidebar-w\)/,
    /\.sidebar \{[^}]*background: var\(--bg-elev\)/,
    /\.main-header \{[^}]*padding: 9px 14px/,
    /\.main-view-header \{[^}]*padding: 9px 14px/,
    /\.main-view \{[^}]*width: 100%/,
  ]) {
    assert.doesNotMatch(cleanCss, legacy, `styles.css still carries ${legacy}`);
  }
  for (const selector of gone) {
    assert.ok(
      !cleanCss.includes(selector),
      `styles.css still carries the migrated rule "${selector}"`,
    );
  }
  // Phase 2c-1 removed the `.chip` pill with its last user (`StartCliDialog`'s
  // recent-directory chips are shadcn `Button`s), Phase 2b the `.brand*` rules
  // and Phase 2c-2 the `.badge*` / `.text-input` blocks of the last hand-written
  // dialog (`ImportDialog` is on `AppDialog` + Tailwind now) — all pinned as
  // removed below so they are never silently re-added.
  for (const gone2 of [
    ".brand {",
    ".brand-mark {",
    ".brand-name {",
    ".chat-view {",
    ".chat-jump-latest {",
    ".chip {",
    ".badge {",
    ".badge-sm {",
    ".text-input {",
    ".modal-backdrop {",
    ".modal-card {",
  ]) {
    assert.ok(!cleanCss.includes(`\n${gone2}`), `migrated component CSS "${gone2}" must be gone`);
  }

  // --- the global layout / mobile layer -----------------------------------
  // app shell box + soft-keyboard height (`--app-h`, written by App.tsx).
  assert.match(cleanCss, /\.app-shell \{[^}]*display: flex;[^}]*height: 100dvh;[^}]*overflow: hidden;/);
  assert.match(cleanCss, /@supports \(height: 100dvh\) \{\s*\.app-shell \{\s*height: var\(--app-h, 100dvh\);/);
  // ≤820px drawer + backdrop + drawer toggle.
  const narrow = cleanCss.slice(cleanCss.indexOf("@media (max-width: 820px)"));
  assert.match(narrow, /\.sidebar \{[^}]*position: fixed;[^}]*z-index: 60;[^}]*width: min\(86vw, 325px\);[^}]*transform: translateX\(-102%\);/);
  assert.match(narrow, /\.app-shell\.sidebar-open \.sidebar \{\s*transform: none;/);
  assert.match(narrow, /\.sidebar-backdrop \{[^}]*position: fixed;[^}]*z-index: 55;[^}]*background: var\(--scrim\);/);
  assert.match(narrow, /\.menu-btn \{[^}]*display: inline-flex;/);
  assert.match(narrow, /\.main-header \{\s*padding: 8px 10px;/);
  // ≤900px: the dock becomes a full-screen sheet.
  assert.match(cleanCss, /@media \(max-width: 900px\) \{[\s\S]*?\.right-panel \{[^}]*position: fixed;[^}]*z-index: 65;/);
  // Touch targets (≥40px) and 16px inputs on the narrow layout.
  assert.match(narrow, /\[data-kit="icon-btn"\] \{[^}]*width: 40px;[^}]*height: 40px;/);
  assert.match(narrow, /\[data-kit="btn"\] \{[^}]*min-height: 40px;/);
  assert.match(narrow, /\.kit-menu-item \{[^}]*min-height: 40px;/);
  assert.match(narrow, /\[data-slot="input"\] \{\s*font-size: 16px;/);
  // Safe-area insets for the chrome the shell renders.
  const safeArea = css.slice(css.indexOf("Safe-area insets"));
  for (const cls of ["main-header", "main-view-header", "main-view-body", "sidebar", "right-panel"]) {
    assert.match(safeArea, new RegExp(`\\.${cls} \\{`), `safe-area rule for .${cls}`);
  }
  assert.match(safeArea, /padding-top: calc\(8px \+ env\(safe-area-inset-top, 0px\)\)/);
  assert.match(safeArea, /padding-bottom: env\(safe-area-inset-bottom, 0px\)/);
  // The resizer box / hairline / chat-column geometry moved to Tailwind in
  // `LayoutResizer.tsx` (Phase 2c); only the ≤900px `display: none` hook and the
  // body cursor guard stay in the stylesheet.
  const resizer = read("./components/LayoutResizer.tsx");
  assert.match(resizer, /"layout-resizer relative z-20 w-\[9px\] min-w-0 flex-none cursor-col-resize touch-none\b/, "handle box is Tailwind");
  assert.match(resizer, /left-\[min\(calc\(\(100%_-_var\(--turn-nav-w\)\)_\/_2_\+_var\(--chat-w\)_\/_2\),calc\(100%_-_var\(--turn-nav-w\)\)\)\]/, "chat handle rides the column edge");
  assert.doesNotMatch(cleanCss, /\.layout-resizer \{[^}]*cursor: col-resize;/, "hand-written resizer box removed");
  assert.doesNotMatch(cleanCss, /\.layout-resizer-chat \{[^}]*left: min\(/, "hand-written chat handle geometry removed");
  assert.match(cleanCss, /body\.layout-resizing \{[^}]*cursor: col-resize;/, "drag cursor guard stays");
  assert.match(cleanCss, /\.layout-resizer \{\s*display: none;/, "≤900px hides the handles");
});

test("sidebar: Tailwind column, plugin slots, footer + gear, no session-list DOM in the host", () => {
  const sidebar = read("./components/Sidebar.tsx");
  // Width comes from `--sidebar-w` (LayoutResizer, Phase 2c), still adjustable.
  assert.match(sidebar, /className="sidebar flex w-\[var\(--sidebar-w\)\] min-h-0 shrink-0 grow-0 flex-col border-r border-border bg-card"/);
  // Plugin DOM contract: the slots stay, unchanged.
  assert.match(sidebar, /<PluginSlot name="sidebar\.actions" host=\{slotHost\} \/>/);
  assert.match(sidebar, /<PluginSlot name="sidebar\.left" host=\{slotHost\} \/>/);
  // The host owns the footer (`.sidebar-footer` is the documented hook) with
  // the one settings entry; the session list / search UI lives in the plugin.
  assert.match(sidebar, /className="sidebar-footer mt-auto flex shrink-0/);
  assert.match(sidebar, /<IconButton/);
  assert.doesNotMatch(sidebar, /<input|type="search"|session-item|aria-selected/, "the host renders no session list");
  // Plugin load errors are a status region, still rendered above the footer.
  assert.match(sidebar, /role="status"/);
});

test("header: shadcn Badge + kit IconButtons, lucide icons, state semantics, mobile hooks", () => {
  const header = read("./components/Header.tsx");
  assert.match(header, /from "@\/components\/ui\/badge"/, "source / connection badges are shadcn Badge");
  assert.match(header, /import \{[^}]*\} from "lucide-react"/, "icons come from lucide-react");
  assert.doesNotMatch(header, /<svg/, "no hand-drawn svg");
  // Icon buttons (with tooltips) keep every aria-label.
  for (const label of ["Open sidebar", "Import session", "Start CLI", "Close session"]) {
    assert.ok(header.includes(`label="${label}"`), `icon button labelled ${label}`);
  }
  // State indicator: aria-label carries the state, `role="img"`, tuned by token.
  assert.match(header, /role="img"/);
  assert.match(header, /aria-label=\{`Session state: \$\{stateLabel\}`\}/);
  assert.match(header, /const indicatorTone = busyVisual \? "text-warning" : state === "idle" \? "text-success" : "text-faint";/);
  assert.match(header, /<LoaderCircle className="size-3 animate-spin" aria-hidden="true" \/>/, "busy spinner is a lucide icon");
  // Source badge tones stay on the status tokens.
  assert.match(header, /if \(source === "live"\) return "border-primary-border bg-success-soft text-success";/);
  assert.match(header, /if \(source === "starting"\) return "border-warning-border bg-warning-soft text-warning";/);
  assert.match(header, /return "border-destructive-border bg-destructive-soft text-destructive-foreground";/);
  // Layout hooks the ≤820px block + safe-area rules key on.
  assert.match(header, /className="main-header flex shrink-0 flex-wrap/);
  assert.match(header, /className="header-controls flex flex-wrap/);
  assert.match(header, /className="menu-btn"/);
  // Nothing settings-related in the header (single settings entry contract).
  assert.doesNotMatch(header, /onThemeChange|SettingsDialog|theme=/);
});

test("selectors + menu: filtered Popover/cmdk combo, unfiltered KitMenu, refresh-on-open, truncation", () => {
  const selectors = read("./components/Selectors.tsx");
  const menu = read("./components/Menu.tsx");

  // The filtered panel is a portaled Radix popover hosting cmdk (shadcn's
  // Combobox recipe). It is a *labelled group*, not a `role="menu"`: ARIA
  // forbids a combobox/listbox inside a menu (axe aria-required-children), and
  // the unfiltered path is a real Radix menu (`KitMenu`).
  assert.match(menu, /from "@\/components\/ui\/popover"/);
  assert.match(menu, /from "@\/components\/ui\/command"/);
  assert.match(menu, /<Command\s+shouldFilter=\{false\}/, "cmdk owns the listbox, our filter the items");
  assert.match(menu, /<PopoverContent[\s\S]*?role="group"/, "the cmdk panel is a labelled group");
  const menuCode = menu.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(menuCode, /role="menu"/, "no menu role around a combobox (ARIA forbids it)");
  // …and it is named, so the panel is not an anonymous landmark.
  assert.match(menu, /<PopoverContent[\s\S]*?aria-label=\{title\}/);
  const app = read("./App.tsx");
  assert.match(
    app,
    /document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\)/,
    "the shell Escape / Ctrl+, shield probes the popover panel too",
  );
  const kitMenu = read("./components/kit/Menu.tsx");
  assert.match(kitMenu, /<DropdownMenuContent[\s\S]*?aria-label=\{title\}/, "KitMenu panel is named too");
  assert.match(menu, /aria-haspopup="menu"/);
  assert.match(menu, /aria-expanded=\{open\}/);
  // Unfiltered menus are Radix `DropdownMenu` items (`role="menuitem"`), whose
  // kit item keeps `data-active` / `aria-current` for the current choice.
  assert.match(kitMenu, /<DropdownMenuItem\b/, "items are the shadcn DropdownMenuItem (role=menuitem)");
  assert.match(kitMenu, /aria-current=\{current \? "true" : undefined\}/);
  assert.match(kitMenu, /data-active=\{active \? "true" : undefined\}/);
  assert.match(selectors, /aria-current=\{active \? "true" : undefined\}/);
  assert.match(selectors, /data-active=\{active \? "true" : undefined\}/);
  assert.match(selectors, /data-checked=\{active \? "true" : undefined\}/, "cmdk's check marks the current model");
  // The trigger is a shadcn Button (kit `Btn`), so it shares the 30/40px box.
  assert.match(menu, /import \{ Btn \} from "\.\/kit\/Btn\.tsx"/);
  assert.match(menu, /<PopoverTrigger asChild>\s*<Btn/);
  assert.match(kitMenu, /import \{ Btn \} from "\.\/Btn\.tsx"/, "KitMenu trigger is the kit Btn too");
  assert.match(kitMenu, /<DropdownMenuTrigger asChild>\s*<Btn/, "KitMenu trigger keeps the kit hit box");
  // label truncation: the trigger label is ellipsized, the chevron is lucide.
  assert.match(menu, /kit-menu-trigger-label truncate/);
  assert.match(menu, /<ChevronDown className=\{cn\("kit-menu-chevron size-3 shrink-0", open && "open"\)\}/);
  // Collision padding keeps the 10px viewport gap `POPOVER_VIEWPORT_MARGIN` promised.
  assert.match(menu, /collisionPadding=\{10\}/);
  assert.match(kitMenu, /collisionPadding=\{10\}/, "KitMenu keeps the same 10px viewport gap");
  // Disabled triggers stay disabled, `onOpenChange` still fires both ways.
  assert.match(menu, /disabled=\{disabled\}/);
  assert.match(menu, /onOpenChange\?\.\(next\)/);

  // Model menu: cmdk filter input (autofocused), refresh on open when empty,
  // 26-char label truncation, disabled, no-match + no-model states.
  assert.match(selectors, /import \{[^}]*\bCommandInput\b[^}]*\} from "@\/components\/ui\/command"/);
  assert.match(selectors, /<CommandList label="Models"/, "the cmdk listbox is named");
  assert.match(selectors, /models\.length > 8 && \(/);
  assert.match(selectors, /placeholder="Filter models…"/);
  assert.match(selectors, /autoFocus/);
  assert.match(selectors, /No models available/);
  assert.match(selectors, /No matching models/);
  assert.match(selectors, /if \(models\.length === 0\) onRefresh\(\);/);
  assert.match(selectors, /truncate\(model\.id \|\| model\.provider, 26\)/);
  assert.match(selectors, /disabled=\{disabled\}/);
  assert.match(selectors, /if \(!active\) onSelect\(entry\.provider, entry\.id\)/);
  // Thinking menu: unfiltered → kit KitMenu, current level marked with a lucide
  // check, same close-first flow.
  assert.match(selectors, /<KitMenu\s+label=\{level \?\? "–"\}/, "the unfiltered menu is the kit KitMenu");
  assert.match(selectors, /<KitMenuItem/);
  assert.match(selectors, /THINKING_LEVELS\.map/);
  assert.match(selectors, /import \{ Check \} from "lucide-react"/);
  assert.match(selectors, /if \(!active\) onSelect\(option\)/);
  // No hand-written menu chrome left: no `<button role="menuitem">` rows.
  const selectorsCode = selectors.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  assert.doesNotMatch(selectors, /className="(?:menu|chip|model-menu|thinking-menu)/);
  assert.doesNotMatch(selectors, /<input/, "the filter field is the cmdk CommandInput");
  assert.doesNotMatch(selectorsCode, /<button|role="menuitem"/, "rows are shadcn/cmdk primitives");
  // The one hand-authored `option` is the disabled empty row (cmdk's own
  // `CommandEmpty` is pinned to `role="presentation"`, which leaves the listbox
  // with no required children — axe `aria-required-children`).
  assert.equal(selectorsCode.match(/role="option"/g)?.length, 1, "only the empty row is a hand-authored option");
  assert.match(selectorsCode, /role="option"\s+aria-disabled="true"\s+aria-selected=\{false\}\s+data-empty="true"/);
  assert.doesNotMatch(selectorsCode, /data-empty[\s\S]{0,120}cmdk-item/, "the empty row is never a cmdk item");
});

test("login: shadcn Input + kit Button, password semantics, autoFocus, error alert", () => {
  const login = read("./components/Login.tsx");
  assert.match(login, /import \{ Input \} from "@\/components\/ui\/input"/);
  assert.match(login, /import \{ Card \} from "@\/components\/ui\/card"/, "the login card is the shadcn Card");
  assert.match(login, /<Card className="w-\[min\(380px,100%\)\]/, "380px Card");
  assert.match(login, /import \{ Btn \} from "\.\/kit\/Btn\.tsx"/);
  assert.match(login, /<Input[\s\S]*?type="password"/);
  assert.match(login, /autoFocus/);
  assert.match(login, /autoComplete="current-password"/);
  assert.match(login, /aria-label="Password"/);
  assert.match(login, /disabled=\{busy\}/);
  // Error surface keeps `role="alert"`, busy submit still blocked.
  assert.match(login, /role="alert"/);
  assert.match(login, /if \(busy\) return;/);
  assert.match(login, /\{busy \? "Signing in…" : "Sign in"\}/);
  // Password-less daemons keep the informational branch (no password field).
  assert.match(login, /passwordRequired/);
  assert.match(login, /type="submit"/);
  assert.match(login, /shadow-\[var\(--shadow-card\)\]/);
  assert.doesNotMatch(login, /className="text-input|login-card|brand/);
});

test("login backdrop: surface colour and glows are two separate background layers", () => {
  // Regression guard for the `bg-[…,var(--bg)]` trap: `radial-gradient()` is an
  // `<image>`, so a colour token in that value list invalidates the whole
  // `background-image` declaration at computed-value time (verified in the
  // headless smoke: `background-image: none`, `background-color: rgba(0,0,0,0)`
  // → the old `.login-screen` glow and canvas colour were both gone). The
  // surface colour has to be its own `bg-background` layer.
  const login = read("./components/Login.tsx");
  const code = login.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  // `bg-background` (= `--bg`) is present as its own utility…
  assert.match(code, /className="[^"]*\bbg-background\b/);
  // …and immediately followed by the two-gradient layer.
  assert.match(code, /\bbg-background bg-\[radial-gradient\(900px_500px_at_20%_-10%,var\(--glow-accent\)/);
  const glow = /bg-\[([^\]]*radial-gradient[^\]]*)\]/.exec(code);
  assert.ok(glow, "login keeps its glow backdrop");
  assert.match(glow[1], /var\(--glow-info\)/, "second glow layer");
  // Only images belong in that value: every `var()` there must be a glow token,
  // never a colour surface.
  const tokens = [...glow[1].matchAll(/var\((--[a-z0-9-]+)\)/g)].map((match) => match[1]);
  assert.deepEqual(tokens, ["--glow-accent", "--glow-info"], "gradient list carries glow tokens only");
  assert.doesNotMatch(
    glow[1],
    /var\(--(?:bg|bg-elev|bg-elev-2|bg-popover|text|accent|border|amber|red|blue|success|purple)\)/,
    "no colour token inside the gradient list (it would kill the declaration)",
  );
  // The stylesheet still defines both glow tokens in both palettes, so the
  // layers actually resolve in dark and light.
  for (const token of ["--glow-accent", "--glow-info"]) {
    assert.equal(css.split(`${token}:`).length - 1, 2, `${token} declared in both palettes`);
  }
});

test("main view + right panel: hooks, chrome primitives, width and focus contracts", () => {
  const mainView = read("./components/MainView.tsx");
  const rightPanel = read("./components/RightPanel.tsx");

  // Main view: chrome hooks stay, the chrome itself is Tailwind + kit buttons.
  assert.match(mainView, /MAIN_VIEW_CLASS/);
  assert.match(mainView, /data-main-view=\{viewId\}/);
  assert.match(mainView, /aria-label=\{MAIN_VIEW_BACK_LABEL\}/);
  assert.match(mainView, /backRef\.current\?\.focus\(\)/);
  assert.match(mainView, /root\.contains\(active\)\) return;/);
  assert.match(mainView, /<PluginSlot name="main" host=\{host\} only=\{viewId\} \/>/);
  assert.match(mainView, /className="menu-btn"/);

  // Right dock: width var, panel aria-label, close button, plugin slot.
  assert.match(rightPanel, /w-\[clamp\(320px,var\(--right-panel-w\),60vw\)\]/);
  assert.match(rightPanel, /aria-label=\{`\$\{title\} panel`\}/);
  assert.match(rightPanel, /data-panel=\{panelId\}/);
  assert.match(rightPanel, /<IconButton[\s\S]*?label="Close panel"/);
  assert.match(rightPanel, /<PluginSlot name="sidebar\.right" host=\{host\} only=\{panelId\} \/>/);
  // The body stays a plain flex column: the plugin slot is the scroll container
  // (a `ScrollArea` around it would break `.plugin-slot[data-slot="sidebar.right"]`).
  for (const path of ["./components/RightPanel.tsx", "./components/Sidebar.tsx", "./components/MainView.tsx"] as const) {
    const code = read(path).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(code, /ScrollArea|<ScrollArea/, `${path} must not wrap a plugin slot in a ScrollArea`);
  }
});

test("app shell: Tailwind layout, --app-h shell box, Escape shield on [role=menu]", () => {
  const app = read("./App.tsx");
  // The shell box itself stays CSS (soft keyboard height + drawer state hook).
  assert.match(app, /<div className=\{`app-shell\$\{sidebarOpen \? " sidebar-open" : ""\}`\}>/);
  assert.match(app, /<main className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">/);
  assert.match(app, /<div className="relative flex min-h-0 min-w-0 flex-1 flex-col" ref=\{mainRef\}>/);
  assert.match(app, /className="sidebar-backdrop"/);
  // Boot screen is Tailwind + lucide.
  assert.match(app, /<LoaderCircle className="size-\[22px\] animate-spin" aria-hidden="true" \/>/);
  // Escape layering: drawer / dock / main view only close when no menu, modal or
  // text field owns the key.
  const escape = app.slice(app.indexOf("function escapeIsFree("), app.indexOf("export default function App()"));
  assert.match(escape, /if \(event\.key !== "Escape" \|\| event\.defaultPrevented\) return false;/);
  assert.match(escape, /isContentEditable \|\| \/\^\(input\|textarea\|select\)\$\/i\.test\(target\.tagName\)/);
  assert.match(escape, /return !document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\);/);
  // All three shell overlays use it (drawer, dock, main view).
  assert.equal(app.match(/if \(!escapeIsFree\(event\)\) return;/g)?.length, 3, "drawer / dock / main-view Escape guards");
  // Ctrl+, is shielded by the same [aria-modal] / [role=menu] pair.
  assert.match(app, /if \(document\.querySelector\('\[role="menu"\], \[data-slot="popover-content"\], \[aria-modal="true"\]'\)\) return;/);
});
