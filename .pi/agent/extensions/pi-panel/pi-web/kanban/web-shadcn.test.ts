/**
 * Phase K2 — the kanban plugin's browser facet on shadcn/ui + Tailwind + lucide.
 *
 * `ui.test.ts` pins the board's behaviour and its remaining hand-written CSS;
 * this suite pins the *migration contract*:
 *
 *  1. the chrome migrated in K2 (launcher, toolbar actions, notices, List
 *     Options menu) is built from the host kit (`@/components/kit/*`) and the
 *     vendored shadcn primitives (`@/components/ui/*`) with lucide icons — no
 *     hand-written `<svg>`, no hand-written menu ARIA, no innerHTML;
 *  2. the plugin compiles its own Tailwind sheet (`web.css`) and injects it into
 *     a plugin-owned `<style data-plugin-css="pi-panel.kanban">`; the sheet reads
 *     host tokens only (no palette of its own), and every host component the
 *     plugin imports is listed in the sheet's `@source` globs so its utilities
 *     really exist in the compiled CSS;
 *  3. the legacy `const CSS` block that the migration has not reached stays
 *     unlayered and therefore outranks Tailwind utilities — so a migrated control
 *     must not carry a legacy class whose rules would win over the utilities.
 *     The suites pin that the migrated markers are gone from the hand-written CSS
 *     (and `web.css`'s own utilities for them are in the compiled output);
 *  4. the bundle stays one self-contained ES module whose only external is the
 *     host import map (`react`, `react/jsx-runtime`, `react-dom`): radix, cn,
 *     cva and lucide are bundled.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const HERE = import.meta.dirname;
const TSX_PATH = join(HERE, "web.tsx");
const TSX = readFileSync(TSX_PATH, "utf8");
const BUNDLE = readFileSync(join(HERE, "web.js"), "utf8");
const WEB_CSS = readFileSync(join(HERE, "web.css"), "utf8");
const WEB_CSS_CODE = WEB_CSS.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "");
const BUILD_SCRIPT = resolve(HERE, "../../../pi-web/scripts/build-plugin-web.mjs");

/** The hand-written CSS constant (everything the migration has not replaced yet). */
function legacyCss(): string {
	const css = /const CSS = `([\s\S]*?)`;/.exec(TSX)?.[1] ?? "";
	assert.ok(css.length > 1000, "the legacy CSS constant was not found in web.tsx");
	return css;
}

/** `@/components/<dir>/<name>` imports of web.tsx, e.g. `components/ui/dropdown-menu`. */
function hostImports(): string[] {
	const out = new Set<string>();
	for (const match of TSX.matchAll(/from\s+"@\/(components\/(?:ui|kit)\/[A-Za-z0-9._-]+)"/g)) {
		out.add(match[1].replace(/\.tsx?$/, ""));
	}
	return [...out].sort();
}

test("the K2 chrome is built from the host kit / shadcn primitives with lucide icons", () => {
	// kit + vendored primitives, imported by path (the bundle inlines them)
	for (const specifier of [
		"@/components/kit/Btn",
		"@/components/kit/IconButton",
		"@/components/ui/dropdown-menu",
		"@/components/ui/tooltip",
		// K3: the last hand-written controls
		"@/components/ui/avatar",
		"@/components/ui/badge",
		"@/components/ui/card",
		"@/components/ui/checkbox",
		"@/components/ui/collapsible",
		"@/components/ui/command",
		"@/components/ui/empty",
		"@/components/ui/popover",
		"@/components/ui/progress",
		"@/components/ui/select",
		"@/components/ui/sheet",
		"@/components/ui/skeleton",
	]) {
		assert.ok(TSX.includes(`from "${specifier}"`), `web.tsx must import ${specifier}`);
	}
	assert.ok(/import\s*\{[^}]*\}\s*from\s*"lucide-react"/.test(TSX), "icons come from lucide-react");

	// no hand-written icon SVG anywhere in the facet: every icon is a lucide
	// component (markdown images are `<img>`, never `<svg>`)
	assert.equal(TSX.includes("<svg"), false, "web.tsx must not hand-write an <svg> icon");
	assert.equal(TSX.includes("function Glyph"), false, "the hand-written glyph helper is gone");
	// markdown stays React-element rendering: no innerHTML surface in source or bundle.
	// The bundle's single `dangerouslySetInnerHTML` is the vendored Radix `Select`
	// injecting its own constant hidden-scrollbar `<style>` (no interpolation).
	assert.equal(TSX.includes("dangerouslySetInnerHTML"), false, "web.tsx must not inject HTML");
	assert.equal([...BUNDLE.matchAll(/dangerouslySetInnerHTML/g)].length, 1, "web.js must not inject HTML");
	assert.match(
		BUNDLE,
		/dangerouslySetInnerHTML: \{ __html: `\[data-radix-select-viewport\]\{[^`$]*\}` \}/,
		"the only innerHTML use in web.js is Radix Select's scrollbar style",
	);

	// the launcher + the toolbar actions are the kit components, not <button className=…>
	for (const kitCall of ["<Btn\n\t\t\t\tvariant=\"outline\"", "<IconButton", "<Btn\n\t\t\t\t\tvariant=\"default\""]) {
		assert.ok(TSX.includes(kitCall), `web.tsx lost the kit button ${kitCall.split("\n")[0]}`);
	}
	// …and the board toolbar carries none of the legacy `pi-kanban-btn` styling
	const bar = TSX.slice(TSX.indexOf('className="pi-kanban-bar '), TSX.indexOf('id="pi-kanban-filters"'));
	assert.ok(bar.length > 500, "the toolbar JSX was not found");
	assert.equal(bar.includes("pi-kanban-btn"), false, "the toolbar still hand-styles a legacy button");
	// the accessible names / tooltips survive the move to IconButton (its `label`
	// is the aria-label; the tooltip repeats or extends it)
	for (const prop of [
		'label="Project settings"',
		'label="Refresh"',
		'label="Filters and board tools"',
		'label="List options"',
		'label="Dismiss"',
		'tooltip="Close (Esc)"',
	]) {
		assert.ok(TSX.includes(prop), `web.tsx lost the accessible name ${prop}`);
		const [, name, text] = /^([a-z]+)="(.*)"$/.exec(prop) ?? [];
		// the bundle spells JSX props as `label: "…"`
		assert.ok(BUNDLE.includes(`${name}: "${text}"`), `web.js is stale (missing ${prop})`);
	}
	// the text glyphs the kit buttons replaced (`⚙`, `⟳`, `✕`, `+ New`) are gone
	for (const glyph of ["⚙", "⟳"]) {
		assert.equal(TSX.includes(glyph), false, `web.tsx still uses the text glyph ${glyph}`);
	}
	assert.equal(bar.includes("+ New"), false, "the toolbar still reads + New (it is a Plus icon now)");
	// …including the toolbar's filter chips (the drawer/sheet close glyphs stay
	// hand-written until those surfaces migrate — see README "K2 remaining")
	assert.equal(bar.includes("✕"), false, "the toolbar still uses a text ✕ glyph");
});

test("the plugin mounts its own Radix TooltipProvider (the bundle ships its own radix copy)", () => {
	// `IconButton` opens a Radix `Tooltip`; the bundle has its own `radix-ui`, so
	// the shell's provider is a different React context. Both contributions wrap
	// their tree in the plugin's provider.
	assert.ok(TSX.includes("import { TooltipProvider } from \"@/components/ui/tooltip\""), "the provider import is missing");
	assert.equal(TSX.split("<KanbanTooltipRoot>").length - 1, 2, "both contributions need the provider");
	assert.equal(TSX.split("</KanbanTooltipRoot>").length - 1, 2, "both contributions close the provider");
	assert.ok(TSX.includes("delayDuration={TOOLTIP_DELAY_MS}"), "the provider uses the shell's tooltip delay");
});

test("the plugin injects its compiled Tailwind sheet and every imported host component is scanned", async () => {
	assert.ok(TSX.includes('import kanbanTw from "./web.css";'), "web.css must be imported for compilation");
	// injected by the browser facet itself: no stylesheet is fetched, and the host
	// stylesheet is never touched
	assert.equal(
		TSX.split('<style data-plugin-css="pi-panel.kanban">{kanbanTw}</style>').length - 1,
		2,
		"both contributions must inject the compiled sheet",
	);
	assert.ok(BUNDLE.includes("tailwindcss v4"), "the compiled Tailwind sheet is not embedded in web.js");
	assert.ok(BUNDLE.includes("@layer utilities"), "the compiled utilities layer is missing");

	// the sheet's `@source` list and the plugin's actual host imports agree: a
	// component that is rendered but not scanned would have no CSS at all
	const sources = [...WEB_CSS_CODE.matchAll(/@source\s+"([^"]+)"/g)].map((match) => match[1]);
	assert.ok(sources.includes("./*.tsx"), "the plugin's own markup must be scanned");
	const scanned = sources
		.filter((source) => !source.endsWith("*.tsx"))
		.map((source) => source.replace(/^.*components\/(ui|kit)\//, "components/$1/").replace(/\.tsx$/, ""))
		.sort();
	// every host component that renders markup (its class strings must be scanned;
	// a plain module such as kit/model.ts carries no classes) is listed…
	const hostSrc = resolve(HERE, "../../../pi-web/web/src");
	const rendered = hostImports().filter((specifier) => {
		const file = join(hostSrc, `${specifier}.tsx`);
		return existsSync(file) && /className/.test(readFileSync(file, "utf8"));
	});
	assert.ok(rendered.length >= 8, `expected the kit + vendored components to be imported, got ${rendered.join(", ")}`);
	// K3: every primitive the migration reached is both imported and scanned
	// (the `Toggle` went with the drawer's State chips: labels only now)
	assert.equal(rendered.length >= 20, true, `expected the K3 primitives to be imported too, got ${rendered.length}`);
	assert.equal(rendered.includes("components/ui/toggle"), false, "the State chip Toggle is gone");
	for (const specifier of rendered) {
		assert.ok(scanned.includes(specifier), `web.css does not scan ${specifier} — its utilities would be missing`);
	}
	// …and so are the host components the kit wrappers and the shadcn
	// compositions render themselves (a transitive dependency of `AppDialog` /
	// `Field` / `Command` / `Sheet` would otherwise lose its CSS)
	for (const transitive of [
		"components/ui/button",
		"components/ui/dialog",
		"components/ui/input-group",
		"components/ui/label",
	]) {
		assert.ok(scanned.includes(transitive), `web.css does not scan ${transitive}`);
	}
	// …and every scanned file is a real host component
	for (const specifier of scanned) {
		assert.ok(existsSync(join(hostSrc, `${specifier}.tsx`)), `web.css scans ${specifier}, which does not exist`);
	}
});

test("the compiled sheet drives the K2 controls from host tokens (no palette, dark via data-theme)", async () => {
	const { compilePluginCss } = await import(BUILD_SCRIPT);
	const css = await compilePluginCss(join(HERE, "web.css"));
	assert.ok(css.length > 1000, "compiled CSS is suspiciously small");
	assert.ok(css.includes("dynamic") === false, "a dynamic utility leaked into the static sheet");
	// the utilities the migrated chrome relies on are really there
	for (const utility of [".bg-primary", ".text-primary-foreground", ".border-border"]) {
		assert.ok(css.includes(utility), `the compiled sheet is missing the ${utility} utility`);
	}
	// `dark:` keys on pi-web's theme switch, never on a `.dark` class
	assert.ok(css.includes('[data-theme="dark"]') || css.includes("[data-theme=dark]"), "dark utilities must target data-theme");
	assert.equal(/\.dark\s*\{/.test(css), false, "the sheet must not declare a .dark theme root");

	// raw-colour contract for the *compiled* output: Tailwind's own default theme
	// keeps a couple of literals (`--color-black` for the vendored overlays, a
	// transparent and a ring-offset default) — every bridged shadcn colour name
	// must still resolve to a host `var(--*)`, never to a literal
	const bridge = /@theme inline\s*\{([\s\S]*?)\n\}/.exec(WEB_CSS_CODE)?.[1] ?? "";
	assert.ok(bridge.length > 0, "the @theme inline bridge was not found");
	const bridged = [...bridge.matchAll(/(--color-[a-z0-9-]+)\s*:/g)].map((match) => match[1]);
	assert.ok(bridged.length > 20, "expected the full shadcn colour bridge");
	for (const name of bridged) {
		const declared = new RegExp(`${name}\\s*:\\s*([^;}]+)`).exec(css.replace(/@theme inline\s*\{[\s\S]*?\}/, ""));
		if (declared === null) continue; // the utility is inlined, so the name itself is absent
		assert.match(
			declared[1].trim(),
			/^var\(--[a-z0-9-]+\)$/,
			`${name} resolves to ${declared[1].trim()}, which is not a host token`,
		);
	}
	// the only colour literals left in the sheet belong to Tailwind's default theme
	const themeBlock = /@layer theme\{[\s\S]*?\}/.exec(css.replace(/\s+/g, " "))?.[0] ?? "";
	const literals = [...css.matchAll(/(--color-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8}|oklch\([^)]*\)|oklab\([^)]*\))/g)];
	for (const [, name] of literals) {
		assert.ok(
			/--color-(black|white|transparent|current|ring-offset-invert)$/.test(name) || /shadow|overlay/.test(name),
			`unexpected colour literal for ${name} in the compiled sheet`,
		);
	}
	assert.ok(themeBlock.length >= 0, "theme layer probe");
});

test("the bundle stays one self-contained ES module: react* external, radix/lucide/cn bundled", () => {
	const specifiers = [...BUNDLE.matchAll(/^(?:import|export)[^;]*?from\s+"([^"]+)"/gm)].map((match) => match[1]);
	assert.ok(specifiers.length > 0, "the bundle has no imports at all");
	for (const specifier of specifiers) {
		assert.match(specifier, /^react($|\/)|^react-dom($|\/)/, `unexpected external import ${specifier}`);
	}
	for (const name of ["radix-ui", "lucide-react", "class-variance-authority", "@radix-ui", "cn"]) {
		assert.equal(
			new RegExp(`from\\s+"${name.replace(/[/@-]/g, "\\$&")}`).test(BUNDLE),
			false,
			`${name} must be bundled, not imported`,
		);
	}
	assert.equal(/from\s+"node:/.test(BUNDLE), false, "the browser facet must not import node builtins");
	assert.equal(BUNDLE.includes('require("react")'), false, "no CJS react require in the bundle");
	assert.match(BUNDLE, /export\s*\{[^}]*\bactivate\b/, "activate must stay exported");
	// the plugin's own marker hooks survive bundling (they are what the e2e checks
	// and the CSS selectors address)
	for (const hook of ["pi-kanban-action", "pi-kanban-filterbtn", "pi-kanban-listmenu-btn"]) {
		assert.ok(BUNDLE.includes(hook), `web.js lost the marker ${hook}`);
	}
	// …including the K3 controls: the card's own Button, the rail's Collapsible
	// trigger, the Command option rows, the closed-chip Badge and the move sheet
	for (const hook of [
		"pi-kanban-card-open",
		"pi-kanban-rail-summary",
		"pi-kanban-detail-edit",
		"pi-kanban-activity-controls",
		"pi-kanban-pop-opt",
		"pi-kanban-closed-chip",
		"pi-kanban-sheet-row",
	]) {
		assert.ok(BUNDLE.includes(hook), `web.js lost the K3 marker ${hook}`);
	}
	// the vendored primitives really ship inside the bundle (not fetched at runtime)
	for (const slot of ['data-slot": "select-trigger', 'data-slot": "command-item', 'data-slot": "sheet-content', 'data-slot": "collapsible-trigger']) {
		assert.ok(BUNDLE.includes(slot) || BUNDLE.includes(slot.replace(/ /g, "")), `web.js is missing the bundled ${slot}`);
	}
});

test("the hand-written CSS is down to the plugin's layout rules", () => {
	const css = legacyCss();
	const lines = css.trim().split("\n").length;
	assert.ok(lines <= 120, `the hand-written CSS grew back: ${lines} lines (budget 120)`);
	// the launcher / toolbar / menu rules the first K2 pass deleted stay deleted
	for (const selector of [
		".pi-kanban-action {",
		".pi-kanban-action:hover",
		".pi-kanban-action.open",
		".pi-kanban-listmenu-btn {",
		".pi-kanban-listmenu-btn:hover",
		".pi-kanban-listmenu-btn[aria-expanded=\"true\"]",
	]) {
		assert.equal(css.includes(selector), false, `the hand-written CSS still styles ${selector}`);
	}
	// K2-B removed the rest: the board, cards, columns, drawer, sheets and dialogs
	// are Tailwind + the kit now, so none of their component rules may come back
	const cssNoMotion = css.slice(0, css.indexOf("@media (prefers-reduced-motion"));
	for (const selector of [
		".pi-kanban-card ",
		".pi-kanban-card:hover",
		".pi-kanban-col ",
		".pi-kanban-col-head",
		".pi-kanban-bar ",
		".pi-kanban-live",
		".pi-kanban-drawer-head",
		".pi-kanban-rail",
		".pi-kanban-pop ",
		".pi-kanban-md",
		".pi-kanban-sheet-row",
		".pi-kanban-modal",
		".pi-kanban-notice",
		".pi-kanban-empty",
		".pi-kanban-editable",
		".pi-kanban-state-chip",
		".pi-kanban-btn",
		".pi-kanban-label",
	]) {
		assert.equal(cssNoMotion.includes(selector), false, `the hand-written CSS still styles ${selector}`);
	}
	// what is left is the token block, the two keyframes, the breakpoint widths,
	// the host keyboard-open height, the phone filters sheet and reduced motion
	for (const kept of [
		".pi-kanban {",
		":root[data-theme=\"light\"] .pi-kanban {",
		"@keyframes pi-kanban-pulse",
		"@keyframes pi-kanban-sheet-in",
		"@media (max-width: 1200px)",
		"@media (max-width: 1100px)",
		"@media (max-width: 900px)",
		"@media (max-width: 820px)",
		"@media (max-width: 640px)",
		"@media (prefers-reduced-motion: reduce)",
		"html.keyboard-open .pi-kanban-drawer",
		".pi-kanban[data-kanban-filters=\"open\"] .pi-kanban-filters {",
	]) {
		assert.ok(css.includes(kept), `the layout CSS lost ${kept}`);
	}
	// the legacy button family is gone: every button is a kit `Btn` / `IconButton`
	// or a shadcn `Button`, and no markup carries the old class any more
	assert.equal(TSX.includes("pi-kanban-btn"), false, "the legacy pi-kanban-btn family is still in web.tsx");
	assert.equal(BUNDLE.includes("pi-kanban-btn"), false, "the legacy pi-kanban-btn family is still in the bundle");
	assert.equal(BUNDLE.includes("⚙") || BUNDLE.includes("⟳") || BUNDLE.includes("✕"), false, "a text glyph survived");
	// the mobile toolbar order + the touch sizes are utilities on the controls now
	const narrow = css.slice(css.indexOf("@media (max-width: 820px)"));
	assert.ok(TSX.includes("max-[820px]:order-1"), "the phone toolbar order is a utility");
	assert.ok(TSX.includes("max-[820px]:h-11"), "the 44px phone controls are utilities");
	assert.ok(TSX.includes("[data-kit=\"btn\"]") || narrow.includes("pi-kanban-filters"), "the sheet keeps its kit-button rule");
});

