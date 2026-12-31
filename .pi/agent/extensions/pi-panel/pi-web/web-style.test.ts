/**
 * Style contract for the sidebar web facet (`web.tsx` → `web.js`).
 *
 * The facet is a *plugin*: Rolldown bundles its React component and it ships
 * its own `const CSS` block (no Tailwind, no shadcn at runtime), so "aligns
 * with the host's visual language" can only be a CSS contract. This test pins
 * it against the host stylesheet itself (`pi-web/web/src/styles.css`):
 *
 *   1. every `var(--token)` is declared by the host — no typos, no local
 *      palette of its own;
 *   2. no `var(--x, <dark fallback>)`: the host always defines the palette, and
 *      a fallback would win over the light theme (the kanban facet's contract
 *      in `kanban/ui.test.ts` has the same rule);
 *   3. no colour literal (`#hex`, `rgb()`, `hsl()`) anywhere in the CSS;
 *   4. the focus ring is the host accent outline (`2px solid var(--accent)`),
 *      as on the shadcn buttons and in the kanban facet;
 *   5. the card radius is the host `--radius-sm` and the font the host
 *      `--sans` (one font stack across shell + plugins);
 *   6. the ≤820px block carries the host's touch sizes (≥40px chrome rows,
 *      ≥44px card) — the sidebar is a drawer at that width;
 *   7. the built `web.js` really contains those rules (a stale bundle fails).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SOURCE = readFileSync(join(import.meta.dirname, "web.tsx"), "utf8");
const BUNDLE = readFileSync(join(import.meta.dirname, "web.js"), "utf8");
const HOST_CSS = readFileSync(join(import.meta.dirname, "../../pi-web/web/src/styles.css"), "utf8");

/** The plugin's own `const CSS` block (the only stylesheet it ships). */
function pluginCss(source: string): string {
	const css = source.match(/const CSS = `([\s\S]*?)`;/)?.[1] ?? "";
	assert.ok(css.length > 1000, "the CSS constant was not found in web.tsx");
	return css;
}

const CSS = pluginCss(SOURCE);
/** The CSS without comments (the docstrings name tokens too). */
const CODE = CSS.replace(/\/\*[\s\S]*?\*\//g, "");

/** Every custom property the host stylesheet declares (`--bg`, `--radius-sm`, …). */
function hostTokens(css: string): Set<string> {
	const stripped = css.replace(/\/\*[\s\S]*?\*\//g, "");
	const names = [...stripped.matchAll(/(^|[\s{;])(--[a-z0-9-]+)\s*:/g)].map((match) => match[2]);
	return new Set(names);
}

const HOST_TOKENS = hostTokens(HOST_CSS);
/** `--app-h` is the one host variable JS writes (`viewport.ts`), not CSS. */
HOST_TOKENS.add("--app-h");

test("sidebar plugin CSS uses host tokens only (no typos, no local palette, no colour literals)", () => {
	assert.ok(HOST_TOKENS.has("--bg-elev") && HOST_TOKENS.has("--radius-sm"), "host tokens were parsed from styles.css");
	// every var() is a host token
	for (const match of CODE.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
		assert.ok(HOST_TOKENS.has(match[1]), `unknown CSS variable ${match[1]}`);
	}
	// no `var(--x, <fallback>)`: a fallback would shadow the light theme
	assert.equal(/var\(\s*--[a-z0-9-]+\s*,/.test(CODE), false, "var() fallbacks shadow the host theme");
	// and no colour literal at all — the host palette is the only colour source
	assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(CODE), false, "hard-coded hex colour in the plugin CSS");
	assert.equal(/\brgba?\s*\(|\bhsla?\s*\(/.test(CODE), false, "hard-coded rgb()/hsl() colour in the plugin CSS");
	// derived tints go through color-mix on the host token
	assert.match(CODE, /color-mix\(in srgb, var\(--accent\) 13%, transparent\)/, "selected card tint on --accent");
	// the host font stack, not a private system-ui list
	assert.match(CODE, /\.pi-panel-section \{[^}]*font-family: var\(--sans\);/, "the facet uses the host --sans stack");
});

test("sidebar plugin controls carry the host accent focus ring", () => {
	// Every focusable control class of the facet, with the exact rule the kanban
	// facet and the shadcn buttons (--ring = --accent) use.
	for (const selector of [
		".pi-panel-scope:focus-visible",
		".pi-panel-group-toggle:focus-visible",
		".pi-panel-card:focus-visible",
		".pi-panel-sub-toggle:focus-visible",
	]) {
		const rule = new RegExp(
			`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{[^}]*outline:\\s*2px solid var\\(--accent\\)`,
		);
		assert.match(CODE, rule, `${selector} keeps the accent outline`);
	}
	// the card's base rule must not leave the outline suppressed on keyboard focus
	assert.match(CODE, /\.pi-panel-card \{[^}]*outline: none;/, "base card rule resets the UA outline");
});

test("sidebar plugin geometry follows the host: --radius-sm card, 40/44px touch sizes", () => {
	assert.match(CODE, /\.pi-panel-card \{[^}]*border-radius: var\(--radius-sm\);/, "card radius is the host --radius-sm");
	// ≤820px is the host's drawer breakpoint (and the width its kit targets step up at)
	const narrow = /@media \(max-width: 820px\) \{([\s\S]*?)\n\}/.exec(CODE);
	assert.ok(narrow, "the ≤820px touch block is missing");
	const body = narrow[1];
	for (const selector of [".pi-panel-scope", ".pi-panel-group-toggle", ".pi-panel-sub-toggle", ".pi-panel-sub-row"]) {
		assert.ok(body.includes(selector), `${selector} has a touch size at ≤820px`);
	}
	assert.match(body, /min-height: 40px;/, "compact rows reach 40px on touch");
	assert.match(CODE, /\.pi-panel-card \{ min-height: 44px; \}/, "cards reach 44px on touch");
	// no touch block outside the drawer breakpoint (desktop density stays compact)
	assert.equal((CODE.match(/@media \(max-width: \d+px\)/g) ?? []).length, 1, "one breakpoint block only");
});

test("the built web.js carries the same style contract (no stale bundle)", () => {
	const css = pluginCss(BUNDLE);
	assert.equal(/var\(\s*--[a-z0-9-]+\s*,/.test(css), false, "the bundle carries no var() fallbacks");
	assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, "")), false, "the bundle carries no hex colour");
	assert.match(css, /outline: 2px solid var\(--accent\)/, "the bundle carries the accent focus ring");
	assert.match(css, /border-radius: var\(--radius-sm\)/, "the bundle carries the host card radius");
	assert.match(css, /@media \(max-width: 820px\) \{/, "the bundle carries the touch block");
});
