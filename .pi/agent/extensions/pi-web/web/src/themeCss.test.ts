/**
 * Theme stylesheet contract: the light + dark token blocks must stay in sync,
 * no raw colours may leak outside them, `index.html` must boot the theme before
 * the bundle, the palettes must carry the shadcn preset `b5de5C07U` (style
 * `mira`, base colour `neutral`, teal `theme` + `chartColor`) values rather
 * than a brand palette, and both palettes must hit WCAG AA contrast on every
 * text token. Also guards the plugin-facing variable contract
 * (`PIWEB_PLUGIN_SPEC.md` + `web/README.md`).
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { SYSTEM_LIGHT_QUERY, THEME_COLORS, THEME_STORAGE_KEY } from "./theme.ts";

const css = readFileSync(new URL("./styles.css", import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const spec = readFileSync(new URL("../../PIWEB_PLUGIN_SPEC.md", import.meta.url), "utf8");
const webReadme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
const rootReadme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "");
}

interface Block {
  start: number;
  end: number;
  body: string;
}

function findBlock(source: string, selector: RegExp): Block {
  const match = selector.exec(source);
  assert.ok(match, `missing selector ${selector}`);
  const open = source.indexOf("{", match.index + match[0].length - 1);
  assert.ok(open >= match.index, `missing opening brace for ${selector}`);
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return { start: match.index, end: index + 1, body: source.slice(open + 1, index) };
      }
    }
  }
  throw new Error(`unterminated block ${selector}`);
}

/** Extract `--name: value;` declarations from a CSS fragment. */
function declarations(body: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
    result.set(match[1].slice(2), match[2].trim());
  }
  return result;
}

const cleanCss = stripComments(css);
const darkBlock = findBlock(cleanCss, /:root,\s*\n\s*:root\[data-theme="dark"\]\s*\{/);
const lightBlock = findBlock(cleanCss, /:root\[data-theme="light"\]\s*\{/);
const rootBlock = findBlock(cleanCss, /^:root\s*\{/m);
const dark = declarations(darkBlock.body);
const light = declarations(lightBlock.body);
const shared = declarations(rootBlock.body);

/** Plugin-facing colour tokens (used by pi-panel / kanban facets, read-only). */
const PLUGIN_COLOR_TOKENS = [
  "bg",
  "bg-elev",
  "bg-elev-2",
  "bg-hover",
  "bg-active",
  "border",
  "border-strong",
  "text",
  "text-dim",
  "text-faint",
  "accent",
  "accent-strong",
  "accent-soft",
  "accent-contrast",
  "amber",
  "amber-soft",
  "red",
  "red-soft",
  "blue",
  "purple",
  "shadow-pop",
];

/** Plugin-facing non-colour tokens (shared `:root`, theme independent). */
const PLUGIN_SHARED_TOKENS = ["radius", "radius-sm", "mono", "sans"];

/** Every token the host palette is expected to expose in BOTH themes. */
const THEME_TOKENS = [
  // surfaces
  "bg",
  "bg-elev",
  "bg-elev-2",
  "bg-popover",
  "bg-hover",
  "bg-active",
  "bg-hover-overlay",
  "bg-error",
  "scrim",
  "scrim-strong",
  // borders
  "border",
  "border-strong",
  "border-hover",
  // text
  "text",
  "text-dim",
  "text-faint",
  "text-on-scrim",
  // accent
  "accent",
  "accent-strong",
  "accent-soft",
  "accent-border",
  "accent-contrast",
  // status
  "amber",
  "amber-soft",
  "amber-border",
  "amber-text",
  "red",
  "red-soft",
  "red-border",
  "red-border-strong",
  "red-text",
  "red-text-strong",
  "blue",
  "blue-soft",
  "purple",
  "purple-soft",
  "success",
  "success-soft",
  "warn",
  "warn-soft",
  "error",
  "error-soft",
  "info",
  "info-soft",
  // code + platform chrome
  "code-bg",
  "code-inline-bg",
  "dot-muted",
  "selection-bg",
  "scrollbar-thumb",
  "glow-accent",
  "glow-info",
  // elevation
  "shadow-pop",
  "shadow-card",
  "shadow-drawer",
  "shadow-sheet",
];

test("token blocks: dark + light both set color-scheme and define the same token set", () => {
  assert.match(darkBlock.body, /(?:^|\s)color-scheme:\s*dark;/);
  assert.match(lightBlock.body, /(?:^|\s)color-scheme:\s*light;/);
  assert.deepEqual([...dark.keys()].sort(), [...light.keys()].sort(), "dark/light declare different token names");
  for (const token of THEME_TOKENS) {
    assert.ok(dark.has(token), `dark missing --${token}`);
    assert.ok(light.has(token), `light missing --${token}`);
  }
  // The palettes must actually differ (not an accidental copy of dark).
  for (const token of ["bg", "bg-elev", "bg-elev-2", "border", "text", "text-dim", "accent"]) {
    assert.notEqual(dark.get(token), light.get(token), `--${token} identical in both themes`);
  }
  // Plugin contract: every plugin-used colour token + shared token is defined.
  for (const token of PLUGIN_COLOR_TOKENS) {
    assert.ok(dark.has(token), `plugin token --${token} missing from dark`);
    assert.ok(light.has(token), `plugin token --${token} missing from light`);
  }
  for (const token of PLUGIN_SHARED_TOKENS) {
    assert.ok(shared.has(token), `plugin token --${token} missing from :root`);
  }
});

test("no raw colours outside the token blocks; every var() reference is defined", () => {
  // Blank out the three token/shared declaration blocks, then look for colours.
  const blanked = (source: string, block: Block): string =>
    source.slice(0, block.start) + " ".repeat(block.end - block.start) + source.slice(block.end);
  let rest = blanked(cleanCss, darkBlock);
  // lightBlock / rootBlock offsets shifted by the same length after blanking.
  rest = blanked(rest, lightBlock);
  rest = blanked(rest, rootBlock);
  const rawColors = rest.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(/g) ?? [];
  assert.deepEqual(rawColors, [], `hard-coded colours outside the token blocks: ${rawColors.join(", ")}`);

  // Every `var(--x)` used anywhere must be declared (CSS token, or written by JS).
  const jsProvided = new Set(["--app-h"]);
  const declared = new Set<string>([
    ...[...dark.keys(), ...light.keys(), ...shared.keys()].map((name) => `--${name}`),
    ...jsProvided,
  ]);
  const refs = new Set([...cleanCss.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((match) => match[1]));
  const missing = [...refs].filter((name) => !declared.has(name));
  assert.deepEqual(missing, [], `undefined CSS variables: ${missing.join(", ")}`);
});

test("tailwind v4 + shadcn bridge: imports, data-theme dark variant and token mapping", () => {
  // Phase 0 foundation (preset b5de5C07U / radix-mira): Tailwind v4 imports at
  // the top of `styles.css`, shadcn's dark variant keyed on `data-theme` (never
  // a `.dark` class), and every shadcn semantic colour bridged onto a pi-web
  // palette token instead of `shadcn init`'s oklch defaults.
  for (const spec of [
    '@import "tailwindcss";',
    '@import "tw-animate-css";',
    '@import "shadcn/tailwind.css";',
  ]) {
    assert.ok(cleanCss.includes(spec), `missing ${spec}`);
  }
  // Phase 3A: the preset's `font: inter` is the host font — `--sans` asks for
  // `Inter Variable`, so the variable faces are imported (vite emits them into
  // `dist/assets`). The pairing is the contract: the import exists exactly when
  // `--sans` asks for `Inter Variable` (so the font is never imported unused).
  const usesInterVariable = /--sans:\s*[^;]*Inter Variable/.test(cleanCss);
  assert.ok(usesInterVariable, "`--sans` must lead with the preset's `Inter Variable` face");
  assert.equal(
    cleanCss.includes('@import "@fontsource-variable/inter";'),
    usesInterVariable,
    "`@fontsource-variable/inter` is imported exactly when `--sans` uses `Inter Variable`",
  );
  // Tailwind scans the project for class names and `web/README.md` documents
  // utilities this shell uses, so the doc is excluded from the content scan —
  // without it the docs compile their own dead rules into `dist/assets`.
  assert.ok(
    cleanCss.includes('@source not "../README.md";'),
    'web/README.md is excluded from the Tailwind content scan (`@source not`)',
  );
  assert.match(
    cleanCss,
    /@custom-variant\s+dark\s+\(&:where\(\[data-theme="dark"\]\s*\*,\s*\[data-theme="dark"\]\)\)/,
    "`dark:` must follow the root data-theme attribute",
  );
  assert.doesNotMatch(cleanCss, /(^|\})\s*\.dark\s*\{/m, "no `.dark {}` block: data-theme is the only source of truth");
  assert.doesNotMatch(cleanCss, /--background\s*:\s*oklch/, "`shadcn init`'s oklch --background palette was not kept");
  assert.doesNotMatch(cleanCss, /--accent\s*:\s*oklch/, "`shadcn init`'s oklch --accent override was not kept");

  const bridge = findBlock(cleanCss, /@theme\s+inline\s*\{/);
  const mapped = declarations(bridge.body);
  // Core mapping (pi-web `--accent` is the primary colour → shadcn `primary`;
  // shadcn `accent` is a subtle hover fill → pi-web `--bg-hover`).
  for (const [name, expected] of [
    ["color-background", "var(--bg)"],
    ["color-foreground", "var(--text)"],
    ["color-card", "var(--bg-elev)"],
    ["color-popover", "var(--bg-popover)"],
    ["color-primary", "var(--accent)"],
    ["color-primary-foreground", "var(--accent-contrast)"],
    ["color-secondary", "var(--bg-elev-2)"],
    ["color-muted-foreground", "var(--text-dim)"],
    ["color-accent", "var(--bg-hover)"],
    ["color-accent-foreground", "var(--text)"],
    ["color-destructive", "var(--red)"],
    ["color-border", "var(--border)"],
    ["color-input", "var(--border-strong)"],
    ["color-ring", "var(--accent)"],
    ["color-sidebar", "var(--bg-elev)"],
    ["font-sans", "var(--sans)"],
    ["font-mono", "var(--mono)"],
  ] as const) {
    assert.equal(mapped.get(name), expected, `--${name} must map to ${expected}`);
  }
  // Every bridged colour is a single pi-web token: no raw colours, no
  // `var(--x, fallback)` pairs and no oklch left behind.
  assert.doesNotMatch(bridge.body, /\boklch\(/, "bridge must not carry oklch colours");
  assert.doesNotMatch(bridge.body, /var\(--[a-z0-9-]+\s*,/, "bridge must not use var(--token, fallback)");
  for (const [name, value] of mapped) {
    if (!name.startsWith("color-")) continue;
    assert.match(value, /^var\(--[a-z0-9-]+\)$/, `--${name} must reference one pi-web token (got ${value})`);
  }
});

test("preset b5de5C07U (mira / neutral base + teal theme) palette: teal accent, Inter + 0.625rem radius", () => {
  // The palette must BE the preset (`style: mira`, `baseColor: neutral`,
  // `theme: teal`, `chartColor: teal`, `font: inter`, `radius: default`):
  // dark = preset `.dark` (background oklch(0.145 0 0), card oklch(0.205 0 0),
  // secondary oklch(0.274 0.006 286.033), muted-foreground oklch(0.708 0 0),
  // border oklch(1 0 0 / 10%), teal `--sidebar-primary` oklch(0.704 0.14
  // 182.503)); light = preset `:root` (background white, secondary
  // oklch(0.967 0.001 286.375), teal primary oklch(0.511 0.096 186.391)).
  assert.equal(hexOf(dark, "bg"), "#0a0a0a", "dark --bg is the preset background oklch(0.145 0 0)");
  assert.equal(hexOf(dark, "bg-elev"), "#171717", "dark --bg-elev is the preset card oklch(0.205 0 0)");
  assert.equal(hexOf(dark, "bg-elev-2"), "#27272a", "dark --bg-elev-2 is the preset secondary oklch(0.274 0.006 286.033)");
  assert.equal(hexOf(dark, "accent"), "#00bba7", "dark --accent is the preset teal oklch(0.704 0.14 182.503)");
  assert.equal(hexOf(dark, "text"), "#fafafa", "dark --text is the preset foreground oklch(0.985 0 0)");
  assert.equal(hexOf(light, "bg"), "#ffffff", "light --bg is the preset background oklch(1 0 0)");
  assert.equal(hexOf(light, "accent"), "#00786f", "light --accent is the preset teal primary oklch(0.511 0.096 186.391)");
  assert.equal(hexOf(light, "text"), "#0a0a0a", "light --text is the preset foreground oklch(0.145 0 0)");
  assert.equal(hexOf(light, "bg-elev-2"), "#f4f4f5", "light --bg-elev-2 is the preset secondary oklch(0.967 0.001 286.375)");

  // `theme: teal` / `chartColor: teal`: the accent (primary) and the info/link
  // hue are the preset's teal — green and blue above red, and the two share one
  // hue family, so neither the old neutral `mira/neutral` primary (#e5e5e5 dark,
  // #171717 light) nor the old pi-web brand colours (#4cc38a / #1d4ed8) are
  // still in the sheet.
  for (const [theme, tokens] of [
    ["dark", dark],
    ["light", light],
  ] as const) {
    for (const token of ["accent", "blue"] as const) {
      const [r, g, b] = hexToRgb(hexOf(tokens, token));
      assert.ok(g > r + 40 && b > r + 40, `${theme} --${token} must carry the preset's teal hue`);
      assert.ok(Math.abs(g - b) <= 32, `${theme} --${token} must be a teal (green ≈ blue), not a blue`);
    }
    const [ar, ag, ab] = hexToRgb(hexOf(tokens, "accent"));
    const [br, bg, bb] = hexToRgb(hexOf(tokens, "blue"));
    assert.ok(
      Math.abs(ag - bg) <= 16 && Math.abs(ab - bb) <= 16 && Math.abs(ar - br) <= 16,
      `${theme} --blue (info/links) follows the preset's teal accent hue`,
    );
  }
  // `--red` is the preset's `destructive` (dark oklch(0.704 0.191 22.216)) one
  // step darker in light for AA; `--success` is its own hue (never the accent).
  assert.equal(hexOf(dark, "red"), "#ff6467", "dark --red is the preset destructive oklch(0.704 0.191 22.216)");
  for (const [theme, tokens] of [
    ["dark", dark],
    ["light", light],
  ] as const) {
    assert.notEqual(hexOf(tokens, "success"), hexOf(tokens, "accent"), `${theme} --success must not be the accent`);
  }

  // Preset swaps: nothing from the previous `b1D0dv72` (mira/neutral) palette or
  // from pi-web's old brand palette may survive.
  for (const theme of ["dark", "light"] as const) {
    const tokens = theme === "dark" ? dark : light;
    const legacyNeutral = theme === "dark" ? "#e5e5e5" : "#171717";
    assert.notEqual(hexOf(tokens, "accent"), legacyNeutral, `${theme} --accent must not be the old neutral primary`);
  }
  for (const legacy of ["4cc38a", "1d4ed8", "0b0e12", "f5f6f8"]) {
    assert.ok(!cleanCss.toLowerCase().includes(legacy), `legacy brand colour #${legacy} still in styles.css`);
  }

  // Preset `font: inter`: `--sans` is the Inter Variable stack, `--mono` stays.
  assert.match(shared.get("sans") ?? "", /^["']Inter Variable["'],/, "`--sans` leads with Inter Variable");
  assert.ok(shared.has("mono"), "`--mono` stays a shared token");

  // Preset `radius: default` → `--radius: 0.625rem` and the preset's own
  // derived scale (`--radius-sm: calc(var(--radius) * 0.6)` = 6px).
  assert.equal(shared.get("radius"), "0.625rem", "`--radius` is the preset's 0.625rem");
  assert.equal(shared.get("radius-sm"), "calc(var(--radius) * 0.6)", "`--radius-sm` uses the preset's 0.6x step");
});

test("theme-sensitive surfaces stay on variables (selection, scrollbars, code, popovers, errors, scrims)", () => {
  const has = (pattern: RegExp, label: string): void => {
    assert.match(cleanCss, pattern, label);
  };
  has(/::selection\s*\{[^}]*background:\s*var\(--selection-bg\)/, "selection colour");
  has(/\*[^{]*\{[^}]*scrollbar-color:\s*var\(--scrollbar-thumb\)\s+transparent/, "scrollbar-color");
  has(/::-webkit-scrollbar-thumb\s*\{[^}]*background:\s*var\(--scrollbar-thumb\)/, "webkit scrollbar thumb");
  has(/\.markdown pre\s*\{[^}]*background:\s*var\(--code-bg\)/, "markdown code block");
  has(/\.markdown code\s*\{[^}]*background:\s*var\(--code-inline-bg\)/, "markdown inline code");
  // Surface tokens the Phase 2a chrome moved onto Tailwind (`bg-popover` for the
  // portaled menu panels, `bg-card` for the sidebar / header / dock / login
  // card). The bridge mappings are pinned in the Tailwind test above; here we
  // pin the components to the token utilities (no raw colour, no hex).
  has(/--color-popover:\s*var\(--bg-popover\)\s*;/, "popover surface token");
  has(/--color-card:\s*var\(--bg-elev\)\s*;/, "card surface token");
  const menu = readFileSync(new URL("./components/Menu.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(cleanCss, /\.menu-pop\s*\{/, "hand-written .menu-pop chrome removed (Radix Popover now)");
  assert.match(menu, /from "@\/components\/ui\/popover"/, "menu panel is the shadcn Popover (bg-popover / ring-1)");
  const rightPanel = readFileSync(new URL("./components/RightPanel.tsx", import.meta.url), "utf8");
  assert.match(rightPanel, /bg-card/, "right dock keeps the elevated surface token");
  assert.match(rightPanel, /border-border/, "right dock keeps the border token");
  // The desktop dock chrome moved to Tailwind; only the ≤900px full-screen
  // sheet rule (position/inset/z-index) stays in the stylesheet.
  assert.doesNotMatch(cleanCss, /\.right-panel \{[^}]*flex: 0 0 clamp\(/, "hand-written right dock box removed (Tailwind now)");
  assert.doesNotMatch(cleanCss, /\.right-panel \{[^}]*border-left: 1px solid var\(--border\)/, "hand-written right dock border removed (Tailwind now)");
  // Phase 2c: the legacy `.toast*` CSS is gone (sonner renders toasts inline
  // through `ui/sonner.tsx`, which follows `data-theme`; `kit.test.ts` pins the
  // bridge). Phase 2c-2 removed the hand-written `.modal-backdrop` scrim as well
  // (checked below).
  assert.doesNotMatch(cleanCss, /\.toast\s*\{/, "legacy toast rule removed (sonner)");
  assert.doesNotMatch(cleanCss, /\.toasts\s*\{/, "legacy toast container rule removed (sonner)");
  assert.match(
    readFileSync(new URL("./components/ui/sonner.tsx", import.meta.url), "utf8"),
    /dataset\.theme|data-theme/,
    "sonner follows the root data-theme",
  );
  // Phase 2c-2: the hand-written `.modal-backdrop` scrim is gone — every dialog
  // (including `ImportDialog`, the last one) is the kit `AppDialog`, whose Radix
  // overlay + content take the modal layer (`[data-slot="dialog-overlay"]`,
  // z-index 70 below). The `--scrim` token still backs the drawer backdrop.
  assert.doesNotMatch(cleanCss, /\.modal-backdrop\s*\{/, "hand-written modal scrim rule removed (AppDialog / Radix overlay now)");
  assert.match(cleanCss, /\.sidebar-backdrop\s*\{[^}]*background:\s*var\(--scrim\)/, "drawer scrim on the scrim token");
  has(/\[data-slot="dialog-overlay"\],\s*\n\[data-slot="dialog-content"\] \{\s*z-index:\s*70;/, "dialog overlay/content modal layer");
  // The sidebar surface moved to Tailwind (`bg-card` = `--bg-elev`); its
  // hand-written column box is gone (only the ≤820px drawer rule stays) and the
  // component carries the token utility.
  assert.doesNotMatch(cleanCss, /\.sidebar \{[^}]*background:\s*var\(--bg-elev\)/, "hand-written sidebar surface removed");
  assert.doesNotMatch(cleanCss, /\.sidebar \{[^}]*width:\s*var\(--sidebar-w\)/, "hand-written sidebar width removed");
  const sidebar = readFileSync(new URL("./components/Sidebar.tsx", import.meta.url), "utf8");
  assert.match(sidebar, /bg-card/, "sidebar keeps the elevated surface token");

  // Phase 2b: the transcript chrome (composer thumbnails, tool cards, turn rail)
  // moved onto token utilities as well. Each surface is pinned twice: the
  // bridge maps the token, the component uses the utility, and the old
  // hand-written rule is really gone (so it cannot shadow Tailwind again).
  const composer = readFileSync(new URL("./components/Composer.tsx", import.meta.url), "utf8");
  const toolCard = readFileSync(new URL("./components/ToolCard.tsx", import.meta.url), "utf8");
  const turnNav = readFileSync(new URL("./components/TurnNav.tsx", import.meta.url), "utf8");
  has(/--color-scrim-strong:\s*var\(--scrim-strong\)\s*;/i, "image remove scrim token bridge");
  assert.match(composer, /bg-scrim-strong/, "image remove button keeps the scrim token");
  assert.doesNotMatch(cleanCss, /\.composer-image-remove\s*\{/, "hand-written image remove rule removed");
  has(/--color-code:\s*var\(--code-bg\)\s*;/i, "tool output code token bridge");
  assert.match(toolCard, /bg-code/, "tool output keeps the code surface token");
  assert.doesNotMatch(cleanCss, /\.tool-card\s*\{/, "hand-written tool card rule removed");
  assert.match(toolCard, /bg-card/, "tool card keeps the elevated surface token");
  assert.match(turnNav, /bg-primary-soft text-primary/, "active turn chip keeps the accent-soft surface");
  assert.doesNotMatch(cleanCss, /\n\.turn-nav-item\.active\s*\{/, "hand-written turn nav active rule removed");
  // Phase 2c: the legacy `.btn*` / `.icon-btn` rules are gone — every button is
  // a kit `Btn` / `IconButton` or a shadcn `Button` on the accent tokens the
  // bridge maps (`--color-primary: var(--accent)`), which the Tailwind test
  // above pins. Nothing may reintroduce the hand-written primitives.
  assert.doesNotMatch(cleanCss, /\.btn-primary\s*\{/, "legacy .btn-primary rule removed");
  assert.doesNotMatch(cleanCss, /\.btn-ghost\s*\{/, "legacy .btn-ghost rule removed");
  assert.doesNotMatch(cleanCss, /\.icon-btn\s*\{/, "legacy .icon-btn rule removed");
  assert.match(cleanCss, /--color-primary:\s*var\(--accent\)\s*;/, "primary button colour comes from the bridge");
});

test("index.html: early theme bootstrap runs before the bundle and matches theme.ts", () => {
  const moduleIndex = html.indexOf('type="module"');
  const bootstrapIndex = html.indexOf(THEME_STORAGE_KEY);
  assert.ok(moduleIndex > 0, "module script missing");
  assert.ok(bootstrapIndex > 0, "theme bootstrap missing");
  assert.ok(bootstrapIndex < moduleIndex, "theme bootstrap must run before the bundle");
  const head = html.slice(0, moduleIndex);
  assert.match(head, /dataset\.theme\s*=/, "bootstrap must set data-theme");
  assert.match(head, /prefers-color-scheme:\s*light/, "bootstrap must read the OS preference");
  assert.match(head, /localStorage\.getItem\(\s*"pi-web\.theme"\s*\)/, "bootstrap must read the storage key");
  assert.match(head, /\.trim\(\)\s*\.toLowerCase\(\)/, "bootstrap must normalise the stored value like parseThemePref");
  assert.match(head, /style\.colorScheme\s*=/, "bootstrap must set color-scheme");
  assert.match(head, /meta\[name="theme-color"\]/, "bootstrap must find the theme-color meta");
  assert.match(html, /<meta name="color-scheme" content="light dark"\s*\/?>/, "color-scheme meta");
  assert.match(html, /<meta name="theme-color"/, "theme-color meta");
  // First-paint canvas style covers both themes with the same colours as `--bg`.
  const styleBlock = /<style>([\s\S]*?)<\/style>/.exec(head);
  assert.ok(styleBlock, "first-paint <style> missing");
  assert.ok(styleBlock[1].includes(THEME_COLORS.dark), "first-paint dark canvas must match --bg");
  const lightStyle = /html\[data-theme="light"\]\s*\{([^}]*)\}/.exec(styleBlock[1]);
  assert.ok(lightStyle, "first-paint light style missing");
  assert.ok(lightStyle[1].includes(THEME_COLORS.light), "first-paint light canvas must match --bg");
});

interface BootstrapResult {
  theme: string | undefined;
  colorScheme: string;
  /** `<meta name="theme-color">` content after the bootstrap ran. */
  meta: string | undefined;
  /** `matchMedia` queries the bootstrap asked for. */
  queries: string[];
}

/** Run index.html's inline theme `<script>` against a minimal fake window/document. */
function runBootstrap(options: { stored?: string | null; prefersLight: boolean; throwsStorage?: boolean }): BootstrapResult {
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const source = scripts.find((script) => script.includes(THEME_STORAGE_KEY));
  assert.ok(source, "index.html theme bootstrap <script> missing");
  const root: { dataset: Record<string, string | undefined>; style: { colorScheme: string } } = {
    dataset: {},
    style: { colorScheme: "" },
  };
  const meta = {
    content: THEME_COLORS.dark,
    setAttribute(name: string, value: string) {
      if (name === "content") this.content = value;
    },
  };
  const queries: string[] = [];
  const win = {
    localStorage: {
      getItem: () => {
        if (options.throwsStorage) throw new Error("storage blocked");
        return options.stored ?? null;
      },
    },
    matchMedia: (query: string) => {
      queries.push(query);
      return { matches: options.prefersLight };
    },
  };
  const doc = {
    documentElement: root,
    querySelector: (selector: string) => (selector.includes('meta[name="theme-color"]') ? meta : null),
  };
  new Function("window", "document", source)(win, doc);
  return { theme: root.dataset.theme, colorScheme: root.style.colorScheme, meta: meta.content, queries };
}

test("index.html bootstrap: resolves data-theme + colorScheme + theme-color before React mounts", () => {
  const cases: {
    label: string;
    stored?: string | null;
    prefersLight: boolean;
    throwsStorage?: boolean;
    expected: "dark" | "light";
  }[] = [
    { label: 'stored "light" + OS dark', stored: "light", prefersLight: false, expected: "light" },
    { label: 'stored "dark" + OS light', stored: "dark", prefersLight: true, expected: "dark" },
    { label: 'stored "Dark" (mixed case) + OS light', stored: "Dark", prefersLight: true, expected: "dark" },
    { label: 'stored " LIGHT " (padded) + OS dark', stored: " LIGHT ", prefersLight: false, expected: "light" },
    { label: 'stored "auto" + OS light', stored: "auto", prefersLight: true, expected: "light" },
    { label: "no key + OS light (auto)", stored: null, prefersLight: true, expected: "light" },
    { label: "no key + OS dark (auto)", stored: null, prefersLight: false, expected: "dark" },
    { label: 'stored "BLUE" + OS light (invalid → auto)', stored: "BLUE", prefersLight: true, expected: "light" },
    { label: 'stored "" + OS dark (auto)', stored: "", prefersLight: false, expected: "dark" },
    { label: "storage throws + OS light (auto)", stored: "dark", prefersLight: true, throwsStorage: true, expected: "light" },
  ];
  for (const { label, stored, prefersLight, throwsStorage, expected } of cases) {
    const result = runBootstrap({ stored, prefersLight, throwsStorage });
    assert.equal(result.theme, expected, `${label}: data-theme`);
    assert.equal(result.colorScheme, expected, `${label}: color-scheme`);
    assert.equal(result.meta, THEME_COLORS[expected], `${label}: meta theme-color`);
    assert.deepEqual(result.queries, [SYSTEM_LIGHT_QUERY], `${label}: OS preference query`);
  }
});

// --- contrast -------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((char) => char + char)
          .join("")
      : value;
  assert.match(full, /^[0-9a-f]{6}$/i, `not a 6-digit hex colour: ${hex}`);
  return [0, 2, 4].map((offset) => parseInt(full.slice(offset, offset + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.x contrast ratio between two hex colours. */
function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Resolve a token to its hex value (follows `var(--other)` aliases). */
function hexOf(tokens: Map<string, string>, name: string): string {
  let value = tokens.get(name);
  for (let depth = 0; depth < 6 && value; depth += 1) {
    const alias = /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(value.trim());
    if (!alias) break;
    value = tokens.get(alias[1]);
  }
  assert.ok(value, `--${name} has no value`);
  assert.match(value, /^#[0-9a-fA-F]{3,6}$/, `--${name} is not a solid hex colour (${value})`);
  return value;
}

/** [foreground token, background token] pairs that carry text / icons. */
const TEXT_PAIRS: [string, string][] = [
  ["text", "bg"],
  ["text", "bg-elev"],
  ["text", "bg-elev-2"],
  ["text-dim", "bg"],
  ["text-dim", "bg-elev"],
  ["text-dim", "bg-elev-2"],
  ["text-faint", "bg"],
  ["text-faint", "bg-elev"],
  ["text-faint", "bg-elev-2"],
  // Hover / active fills: folded-turn meta on `--bg-hover`, kanban chips and
  // counts on `--bg-active`.
  ["text-dim", "bg-hover"],
  ["text-faint", "bg-hover"],
  ["text-dim", "bg-active"],
  ["text-faint", "bg-active"],
  ["accent", "bg-elev"],
  ["accent", "bg"],
  ["accent", "bg-elev-2"],
  ["accent-contrast", "accent"],
  ["accent-contrast", "accent-strong"],
  ["blue", "bg-elev"],
  ["blue", "bg"],
  ["blue", "bg-elev-2"],
  ["red", "bg-elev"],
  ["red", "bg-elev-2"],
  ["red-text", "bg-elev"],
  ["red-text", "bg-error"],
  ["red-text-strong", "bg-error"],
  ["amber", "bg-elev"],
  ["amber", "bg-elev-2"],
  ["amber-text", "bg-elev"],
  ["success", "bg-elev"],
  ["success", "bg"],
  ["success", "bg-elev-2"],
  ["purple", "bg-elev"],
  ["purple", "bg-elev-2"],
];

test("light palette: every text pair meets WCAG AA (>= 4.5:1)", () => {
  for (const [foreground, background] of TEXT_PAIRS) {
    const ratio = contrast(hexOf(light, foreground), hexOf(light, background));
    assert.ok(
      ratio >= 4.5,
      `light --${foreground} on --${background}: ${ratio.toFixed(2)}:1 (needs >= 4.5)`,
    );
  }
});

test("dark palette: every text pair meets WCAG AA (>= 4.5:1)", () => {
  for (const [foreground, background] of TEXT_PAIRS) {
    const ratio = contrast(hexOf(dark, foreground), hexOf(dark, background));
    assert.ok(
      ratio >= 4.5,
      `dark --${foreground} on --${background}: ${ratio.toFixed(2)}:1 (needs >= 4.5)`,
    );
  }
});

// --- tinted / soft backgrounds (badges, active pills, notices) -------------

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function parseColor(value: string): Rgba {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) {
    const [r, g, b] = hexToRgb(trimmed);
    return { r, g, b, a: 1 };
  }
  const match = /^rgba?\(([^)]+)\)$/i.exec(trimmed);
  assert.ok(match, `not a colour: ${value}`);
  const parts = match[1]
    .split(/[,\s/]+/)
    .filter(Boolean)
    .map(Number);
  return { r: parts[0], g: parts[1], b: parts[2], a: parts.length > 3 ? parts[3] : 1 };
}

function tokenColor(tokens: Map<string, string>, name: string): Rgba {
  let value = tokens.get(name);
  for (let depth = 0; depth < 6 && value; depth += 1) {
    const alias = /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(value.trim());
    if (!alias) break;
    value = tokens.get(alias[1]);
  }
  assert.ok(value, `--${name} has no value`);
  return parseColor(value);
}

function rgbHex({ r, g, b }: Rgba): string {
  return `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, "0")).join("")}`;
}

/** Composite a (possibly translucent) layer over an opaque base colour. */
function compositeOver(layer: Rgba, baseHex: string): string {
  const [br, bg, bb] = hexToRgb(baseHex);
  return rgbHex({
    r: layer.r * layer.a + br * (1 - layer.a),
    g: layer.g * layer.a + bg * (1 - layer.a),
    b: layer.b * layer.a + bb * (1 - layer.a),
    a: 1,
  });
}

/** [foreground, tint layer, base surface]: text on a soft/tinted background. */
const SOFT_TEXT_PAIRS: [string, string, string][] = [
  ["accent", "accent-soft", "bg"],
  ["accent", "accent-soft", "bg-elev"],
  ["accent", "accent-soft", "bg-elev-2"],
  ["success", "success-soft", "bg-elev"],
  ["amber", "amber-soft", "bg-elev"],
  ["amber-text", "amber-soft", "bg-elev"],
  ["red-text", "red-soft", "bg-elev"],
  ["red", "red-soft", "bg-elev"],
  ["blue", "blue-soft", "bg-elev"],
  ["purple", "purple-soft", "bg-elev"],
];

test("light palette: text on tinted/active surfaces meets WCAG AA (>= 4.5:1)", () => {
  for (const [foreground, soft, base] of SOFT_TEXT_PAIRS) {
    const surface = compositeOver(tokenColor(light, soft), hexOf(light, base));
    const ratio = contrast(hexOf(light, foreground), surface);
    assert.ok(
      ratio >= 4.5,
      `light --${foreground} on --${soft} over --${base} (${surface}): ${ratio.toFixed(2)}:1`,
    );
  }
});

test("dark palette: text on tinted surfaces meets WCAG AA (>= 4.5:1)", () => {
  for (const [foreground, soft, base] of SOFT_TEXT_PAIRS) {
    const surface = compositeOver(tokenColor(dark, soft), hexOf(dark, base));
    const ratio = contrast(hexOf(dark, foreground), surface);
    assert.ok(
      ratio >= 4.5,
      `dark --${foreground} on --${soft} over --${base} (${surface}): ${ratio.toFixed(2)}:1`,
    );
  }
});

test("theme colours stay in sync across theme.ts, styles.css and index.html", () => {
  assert.equal(hexOf(dark, "bg").toLowerCase(), THEME_COLORS.dark.toLowerCase());
  assert.equal(hexOf(light, "bg").toLowerCase(), THEME_COLORS.light.toLowerCase());
});

test("plugin theming contract is documented (PIWEB_PLUGIN_SPEC.md + web/README.md + README.md)", () => {
  for (const doc of [spec, webReadme]) {
    assert.match(doc, /data-theme/, "document must mention the root data-theme attribute");
    assert.match(doc, /color-scheme/, "document must mention color-scheme");
    for (const token of [...PLUGIN_COLOR_TOKENS, ...PLUGIN_SHARED_TOKENS]) {
      assert.ok(doc.includes(`--${token}`), `document missing --${token}`);
    }
  }
  assert.match(spec, /prefers-color-scheme|data-theme/, "spec must describe theme following");
  assert.match(webReadme, /pi-web\.theme/, "web/README.md must document the storage key");
  assert.match(rootReadme, /theme|Theme|主题/, "root README.md must mention theming");
});

test("fold affordances: hint, running spinner, error edge and the truncation chip stay on tokens", () => {
  const has = (pattern: RegExp, label: string): void => {
    assert.match(cleanCss, pattern, label);
  };
  const turnProcess = readFileSync(new URL("./components/TurnProcess.tsx", import.meta.url), "utf8");
  const toolCard = readFileSync(new URL("./components/ToolCard.tsx", import.meta.url), "utf8");
  const messageItems = readFileSync(new URL("./components/MessageItems.tsx", import.meta.url), "utf8");

  // Phase 2b: the fold head is a shadcn `Button` painted with token utilities
  // (`TurnProcess.tsx`); the hand-written `.turn-process-*` colour rules are
  // gone. Every affordance is pinned on the token class that replaced the rule.
  for (const gone of [
    /\n\.turn-process-label\s*\{/,
    /\n\.turn-process-meta\s*\{/,
    /\n\.turn-process-head\s*\{/,
    /\.turn-process\.collapsed/,
    /\.turn-process\.has-error/,
    /\n\.turn-process-hint\s*\{/,
    /\.tool-truncated-chip\s*\{/,
    /\.thinking-block/,
    /\.msg-fold-btn/,
  ]) {
    assert.doesNotMatch(cleanCss, gone, `hand-written fold rule ${gone} removed (Tailwind now)`);
  }
  // Fold label colour: muted when open, foreground when the group is collapsed.
  assert.match(
    turnProcess,
    /open \? "text-muted-foreground" : "text-foreground"/,
    "fold label colour (collapsed label steps up to --text)",
  );
  // Meta counters / `，点击展开` hint sit on --text-faint and step up to
  // --text-dim on hover (--text-faint meets AA on --bg-hover in both palettes).
  assert.match(turnProcess, /group-hover\/button:text-muted-foreground/, "hovered fold meta + hint contrast");
  assert.match(turnProcess, /\? "text-destructive-foreground"\s*\n\s*: "text-faint group-hover\/button:text-muted-foreground"/, "errored fold meta");
  // Collapsed group gets the stronger edge; an errored turn the red one.
  assert.match(turnProcess, /open \? "border-border" : "border-input"/, "collapsed fold edge");
  assert.match(turnProcess, /turn\.hasError && "border-destructive-border"/, "errored fold edge");
  // Running turn: lucide spinner instead of the hand-sized CSS dot.
  assert.match(turnProcess, /running && <LoaderCircle className="size-3 animate-spin text-primary" aria-hidden="true" \/>/, "running spinner");
  assert.match(turnProcess, /import \{[^}]*\bLoaderCircle\b[^}]*\} from "lucide-react"/, "spinner icon is a lucide icon");
  // Truncated chip in the tool head: `--amber-text` through the bridge.
  assert.match(cleanCss, /--color-warning-foreground:\s*var\(--amber-text\)\s*;/, "truncated chip token bridge");
  assert.match(toolCard, /text-warning-foreground/, "truncated chip colour");
  // The custom / shell message fold toggle and the thinking disclosure are
  // shadcn `Button` / `Collapsible`, not hand-drawn `<summary>` rows.
  assert.match(messageItems, /from "@\/components\/ui\/collapsible"/, "thinking + compaction use the shadcn Collapsible");
  assert.match(messageItems, /from "@\/components\/ui\/button"/, "fold toggles are shadcn Buttons");
  // Folded bodies stay in the DOM for `aria-controls` but must not render
  // (the Tailwind `flex` would otherwise beat the UA `[hidden]` rule).
  has(/\.turn-process-body\[hidden\],\s*\n\s*\.tool-body\[hidden\],\s*\n\s*\.msg-body-collapsed\s*\{[^}]*display:\s*none/, "folded bodies hidden");
  // The trailing hint sentence is dropped below 480px (it stays in aria-label).
  const phoneBlock = findBlock(cleanCss, /@media\s*\(max-width:\s*480px\)\s*\{/);
  assert.match(phoneBlock.body, /\.turn-process-hint\s*\{[^}]*display:\s*none/, "fold hint hidden on phones");
});
