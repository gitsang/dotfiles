/**
 * Style contract for the sidebar web facet (`web.tsx` → `web.js`) — rewritten
 * for the shadcn/Tailwind migration (the facet used to ship a 510-line
 * hand-written `const CSS`; that block is down to the state dots' keyframes and
 * the reduced-motion switch, and every colour/spacing/radius is a utility over
 * the plugin's own `web.css`).
 *
 * What is pinned here is the *style* contract against the host stylesheet
 * (`pi-web/web/src/styles.css`), the way the kanban facet's `web-css.test.ts` /
 * `ui.test.ts` pair does for the board:
 *
 *   1. `web.css` is a self-contained Tailwind v4 sheet (host `tailwindcss` /
 *      `tw-animate-css` / `shadcn/tailwind.css`, `dark:` on `data-theme`,
 *      `source(none)` + explicit `@source`), and its `@theme inline` block is a
 *      mirror of the host's bridge — so the plugin ships no colour of its own
 *      and both themes stay driven by the host palette;
 *   2. the *compiled* sheet (the host's Tailwind, the same call the build helper
 *      makes) really carries the utilities the facet relies on: the host
 *      `--radius-sm` card radius, the host `--sans` stack, the accent focus
 *      ring (shadcn Button's `focus-visible:ring` + the card's 2px accent
 *      outline), the ≤820px 40/44px touch sizes and the 52×5px context bar;
 *   3. the retained hand-written CSS is exactly the whitelisted part: the two
 *      keyframes the state dots animate with plus `prefers-reduced-motion`,
 *      nothing that could style a component or shadow a utility (budget ≤80
 *      lines, and no rule outside those two blocks);
 *   4. the built `web.js` carries the same sheet, keyframes and markers, so a
 *      stale bundle fails.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const HERE = import.meta.dirname;
const TSX = readFileSync(join(HERE, "web.tsx"), "utf8");
const BUNDLE = readFileSync(join(HERE, "web.js"), "utf8");
const WEB_CSS = readFileSync(join(HERE, "web.css"), "utf8");
const HOST_CSS_PATH = resolve(HERE, "../../pi-web/web/src/styles.css");
const HOST_CSS = readFileSync(HOST_CSS_PATH, "utf8");
const BUILD_SCRIPT = resolve(HERE, "../../pi-web/scripts/build-plugin-web.mjs");

/** `web.css` without its line-leading comments (the docstrings name tokens too). */
const WEB_CSS_CODE = WEB_CSS.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "");
/** The host stylesheet without comments. */
const HOST_CODE = HOST_CSS.replace(/\/\*[\s\S]*?\*\//g, "");
/** The hand-written constant the migration left behind (keyframes + reduced motion). */
const LEGACY = /const CSS = `([\s\S]*?)`;/.exec(TSX)?.[1] ?? "";

/** The body of the first `<at-rule> … { … }` block, braces balanced. */
function blockOf(css: string, header: RegExp): string {
	const match = header.exec(css);
	assert.ok(match, `missing ${header}`);
	const open = css.indexOf("{", match.index + match[0].length - 1);
	let depth = 0;
	for (let index = open; index < css.length; index += 1) {
		if (css[index] === "{") depth += 1;
		else if (css[index] === "}") {
			depth -= 1;
			if (depth === 0) return css.slice(open + 1, index);
		}
	}
	throw new Error(`unterminated block ${header}`);
}

/** `--name: value;` declarations of a CSS fragment. */
function declarations(body: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;{}]+);/g)) out.set(match[1], match[2].trim());
	return out;
}

test("web.css is a Tailwind v4 sheet over the host's shadcn layers, bridged to the host palette", () => {
	assert.ok(WEB_CSS_CODE.includes('@import "tailwindcss" source(none);'), "tailwindcss must be imported with source(none)");
	assert.ok(WEB_CSS_CODE.includes('@import "tw-animate-css";'), "tw-animate-css import is missing");
	assert.ok(WEB_CSS_CODE.includes('@import "shadcn/tailwind.css";'), "shadcn/tailwind.css import is missing");
	// pi-web's only theme switch is the root `data-theme` attribute (never a `.dark` class)
	assert.ok(
		WEB_CSS_CODE.includes('@custom-variant dark (&:where([data-theme="dark"] *, [data-theme="dark"]));'),
		"dark: must key on pi-web's root data-theme attribute",
	);
	// the plugin's own markup + every host component it renders (the rest of the
	// alignment is checked in web-shadcn.test.ts against the actual imports)
	assert.ok(WEB_CSS_CODE.includes('@source "./*.tsx";'), "the plugin's own markup must be scanned");
	const sources = [...WEB_CSS_CODE.matchAll(/@source\s+"([^"]+)"/g)].map((match) => match[1]);
	assert.ok(sources.length >= 4, "expected the plugin markup plus the host ui/kit @source lines");
	for (const source of sources) {
		const target = resolve(HERE, source.replace(/\/?\*.*$/, ""));
		assert.ok(existsSync(target), `@source ${source} does not exist`);
	}

	// the `@theme inline` bridge is a copy of the host's: same names, same host
	// tokens, nothing of the plugin's own
	const host = declarations(blockOf(HOST_CODE, /@theme inline\s*\{/));
	const plugin = declarations(blockOf(WEB_CSS_CODE, /@theme inline\s*\{/));
	assert.ok(host.size > 40, "host @theme inline bridge was parsed from styles.css");
	assert.deepEqual(
		[...plugin.entries()],
		[...host.entries()],
		"web.css @theme inline must mirror pi-web/web/src/styles.css",
	);
	const hostTokens = new Set(declarations(HOST_CODE).keys());
	for (const [name, value] of plugin) {
		const single = /^var\((--[a-z0-9-]+)\)$/.exec(value);
		const scaled = /^calc\(var\((--[a-z0-9-]+)\) \* [0-9.]+\)$/.exec(value);
		assert.ok(single !== null || scaled !== null, `${name}: value must be a single host token, got ${value}`);
		assert.ok(hostTokens.has((single ?? scaled)![1]), `${name} references a token the host does not declare`);
	}
	// nothing else declares a custom property: the plugin owns no palette
	const withoutBridge = WEB_CSS_CODE.replace(/@theme inline\s*\{[\s\S]*?\n\}/, "");
	assert.deepEqual([...declarations(withoutBridge).keys()], [], "web.css must not declare its own custom properties");
	// no `var(--x, <fallback>)` (a fallback would win over the light theme) and no
	// colour literal anywhere: the host palette is the only colour source
	assert.equal(/var\(\s*--[a-z0-9-]+\s*,/.test(WEB_CSS_CODE), false, "var() fallbacks shadow the host theme");
	assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(WEB_CSS_CODE), false, "hard-coded hex colour in web.css");
	assert.equal(/\b(?:rgba?|hsla?|oklch|oklab)\(/.test(WEB_CSS_CODE), false, "hard-coded colour function in web.css");
});

test("the compiled sheet carries the facet's host-token utilities, ring and touch sizes", async () => {
	const { compilePluginCss } = await import(BUILD_SCRIPT);
	const css = await compilePluginCss(join(HERE, "web.css"));
	assert.ok(css.length > 5000, "compiled CSS is suspiciously small");
	assert.ok(css.includes("tailwindcss v4"), "expected Tailwind's banner in the output");
	assert.ok(css.includes("@layer utilities"), "utility layer missing");

	// the surface + type the section/card chrome relies on, resolved to host tokens
	assert.ok(css.includes(".bg-card{background-color:var(--bg-elev)}"), "card surface must be --bg-elev");
	assert.ok(css.includes(".text-muted-foreground{color:var(--text-dim)}"), "muted text must be --text-dim");
	assert.ok(css.includes(".font-sans{font-family:var(--sans)}"), "the facet uses the host --sans stack");
	// the card radius is the host --radius-sm (round(0.6 × --radius), bridged inline)
	assert.match(css, /\.rounded-sm\{border-radius:calc\(var\(--radius\) \* \.6\)\}/, "the card radius is the host --radius-sm");
	assert.ok(css.includes(".border-border{border-color:var(--border)}"), "hairlines use the host --border");
	// the host-vendored primitives were scanned (their own class strings are in the
	// sheet — Separator's `data-horizontal:h-px data-horizontal:w-full` hairline,
	// Card's `ring-1 ring-foreground/10`, Badge's/Button's variants)
	assert.ok(css.includes(".bg-border{background-color:var(--border)}"), "the Separator hairline colour is missing");
	assert.ok(css.includes("data-horizontal"), "the Separator's orientation utilities are missing (host component not scanned)");
	assert.ok(css.includes("has-data-"), "the vendored primitives' variant classes are missing (host component not scanned)");
	assert.ok(css.includes(".ring-foreground\\/10{--tw-ring-color:"), "Card's ring colour is missing");
	assert.ok(css.includes(".select-none"), "Button's base utilities are missing");
	// the card's measured geometry: 52×5px context bar, 3px line gap, tabular numbers
	for (const utility of [
		".h-\\[5px\\]{height:5px}",
		".w-\\[52px\\]{width:52px}",
		".gap-\\[3px\\]{gap:3px}",
		".tabular-nums",
	]) {
		assert.ok(css.includes(utility), `the compiled sheet is missing ${utility}`);
	}
	// focus rings: the shadcn Button ring (--ring = --accent) and the card's 2px
	// accent outline (its `outline-none` must not swallow it: the solid style has
	// to come after the base reset)
	assert.ok(css.includes(".focus-visible\\:ring-2:focus-visible"), "shadcn Button focus ring missing");
	assert.ok(css.includes(".focus-visible\\:outline-primary:focus-visible{outline-color:var(--accent)}"), "card focus outline must be --accent");
	assert.ok(css.includes(".focus-visible\\:outline-solid:focus-visible"), "the card focus outline needs the solid style");
	assert.ok(
		css.indexOf(".outline-none") < css.indexOf(".focus-visible\\:outline-solid"),
		"focus-visible:outline-solid must outrank the base outline-none",
	);
	// the ≤820px drawer keeps the host touch sizes (10 = 40px rows, 11 = 44px cards)
	assert.ok(css.includes("max-\\[820px\\]\\:min-h-10"), "the 40px touch utility is missing");
	assert.ok(css.includes("max-\\[820px\\]\\:min-h-11"), "the 44px card touch utility is missing");
	assert.ok(
		/@media not all and \(min-width:820px\)/.test(css),
		"the touch step must be a width media query (the drawer breakpoint)",
	);
	// dark: keys on pi-web's theme switch, never a `.dark` class, and the plugin
	// still declares no colour of its own
	assert.ok(css.includes("[data-theme=dark]"), "dark utilities must target data-theme");
	assert.equal(/\.dark\s*\{/.test(css), false, "the sheet must not declare a .dark theme root");
	for (const token of ["--bg:", "--text:", "--accent:", "--border:", "--red:"]) {
		assert.equal(css.includes(token), false, `compiled CSS declares the host palette token ${token}`);
	}
});

test("the retained hand-written CSS is only the state-dot keyframes and reduced motion (≤80 lines)", () => {
	assert.ok(LEGACY.length > 100, "the hand-written CSS constant was not found in web.tsx");
	const lines = LEGACY.trim().split("\n").length;
	assert.ok(lines <= 80, `the hand-written CSS grew back: ${lines} lines (budget 80)`);
	// the two keyframes the state dots animate with (shape + rhythm, not colour alone)
	assert.ok(LEGACY.includes("@keyframes pi-panel-spin"), "the gen/waiting spin keyframes are missing");
	assert.ok(LEGACY.includes("@keyframes pi-panel-pulse"), "the running/subagent pulse keyframes are missing");
	assert.ok(LEGACY.includes("transform: rotate(360deg)"), "the spin keyframe lost its rotation");
	// reduced motion turns the three animations + the chevron rotation off
	const reduced = blockOf(LEGACY, /@media \(prefers-reduced-motion: reduce\)\s*\{/);
	for (const selector of [".pi-panel-state-dot", ".pi-panel-running-dot", ".pi-panel-sub-dot", ".pi-panel-chevron"]) {
		assert.ok(reduced.includes(selector), `reduced motion must cover ${selector}`);
	}
	assert.match(reduced, /animation:\s*none/, "reduced motion must stop the animations");
	// …and nothing else: strip the keyframes + the reduced-motion block and no
	// rule may be left (no component styling, no unlayered rule that could
	// shadow a Tailwind utility)
	const rest = LEGACY.replace(/@keyframes[^{]*\{[\s\S]*?\n\}/g, "")
		.replace(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/g, "")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.trim();
	assert.equal(/[{}]/.test(rest), false, `the hand-written CSS still carries rules outside keyframes/reduced motion:\n${rest}`);
	// the old component rules are gone for good
	for (const selector of [
		".pi-panel-section {",
		".pi-panel-card {",
		".pi-panel-chip {",
		".pi-panel-sub-row {",
		".pi-panel-ctxbar {",
		".pi-panel-scope",
		".pi-panel-group-toggle",
		"@media (max-width: 820px)",
	]) {
		assert.equal(LEGACY.includes(selector), false, `the hand-written CSS still styles ${selector}`);
	}
	// the ≤820px touch sizes are utilities on the controls now (40px rows, 44px
	// cards) — the same 10/11 steps the host's kit uses
	assert.ok(TSX.includes("max-[820px]:min-h-10"), "the 40px touch utility is missing from web.tsx");
	assert.ok(TSX.includes("max-[820px]:min-h-11"), "the 44px card touch utility is missing from web.tsx");
});

test("the built web.js carries the same sheet, keyframes and markers (no stale bundle)", () => {
	// the compiled Tailwind sheet is embedded (the plugin renders it itself)
	assert.ok(BUNDLE.includes("tailwindcss v4"), "the compiled Tailwind sheet is not embedded in web.js");
	assert.ok(BUNDLE.includes("@layer utilities"), "the compiled utilities layer is missing in web.js");
	for (const utility of ["--radius-sm", "[data-theme=dark]", "not all and (min-width:820px)"]) {
		assert.ok(BUNDLE.includes(utility), `web.js is stale: the compiled sheet lost ${utility}`);
	}
	// no host palette declared by the bundle, no var() fallbacks (the compiled
	// sheet substitutes host tokens; the keyframes/reduced-motion block has none)
	const legacyInBundle = /const CSS = `([\s\S]*?)`;/.exec(BUNDLE)?.[1] ?? LEGACY;
	assert.equal(/var\(\s*--[a-z0-9-]+\s*,/.test(legacyInBundle), false, "the bundle carries a var() fallback");
	assert.ok(BUNDLE.includes("@keyframes pi-panel-spin"), "web.js lost the spin keyframes");
	assert.ok(BUNDLE.includes("@keyframes pi-panel-pulse"), "web.js lost the pulse keyframes");
	assert.ok(BUNDLE.includes("prefers-reduced-motion"), "web.js lost the reduced-motion block");
	// the hooks the e2e checks and the fit code address survive bundling
	for (const hook of [
		"pi-panel-section",
		"pi-panel-card",
		"pi-panel-state-dot",
		"pi-panel-sr-only",
		"pi-panel-ctxbar",
		"pi-panel-sub-row",
		"data-plugin-css",
		"data-fit-item",
		"data-fit-badge",
		"data-priority",
	]) {
		assert.ok(BUNDLE.includes(hook), `web.js lost the marker ${hook}`);
	}
});
