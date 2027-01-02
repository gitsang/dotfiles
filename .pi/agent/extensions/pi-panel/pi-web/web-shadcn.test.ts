/**
 * The sidebar plugin's browser facet on shadcn/ui + Tailwind + lucide (the
 * sidebar half of the shadcn migration; the kanban facet's
 * `kanban/web-shadcn.test.ts` is the same contract for the board).
 *
 * `web-style.test.ts` pins the stylesheet contract; this suite pins the
 * *migration contract*:
 *
 *  1. the chrome (cards, chips, fold heads, subagent rows, header actions, empty
 *     state, divider, context bar) is built from the host's vendored shadcn
 *     primitives with lucide icons — no hand-written `<svg>`, no innerHTML, no
 *     text glyphs;
 *  2. every interactive element is a real control (a shadcn `Button`, a
 *     `CollapsibleTrigger`, or the `role="button"` `Card` with tabIndex and
 *     Enter/Space) — the old `<div onClick>` subagent rows are gone;
 *  3. the plugin compiles its own Tailwind sheet (`web.css`), injects it into a
 *     plugin-owned `<style data-plugin-css="pi-panel.sidebar">`, and every host
 *     component it imports is listed in the sheet's `@source` globs;
 *  4. the hand-written CSS that is left is the whitelist (the state dots'
 *     keyframes + reduced motion) and the migrated component rules stay deleted;
 *  5. the DOM-fit algorithm and its markers, the self-scrolling column (never a
 *     `ScrollArea`) and the state-dot shapes/rhythm survive the migration;
 *  6. the bundle stays one self-contained ES module whose only external is the
 *     host import map (`react`, `react/jsx-runtime`, `react-dom`).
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
const HOST_SRC = resolve(HERE, "../../pi-web/web/src");
const BUILD_SCRIPT = resolve(HERE, "../../pi-web/scripts/build-plugin-web.mjs");

/** The hand-written CSS constant (the whitelisted keyframes + reduced motion). */
function legacyCss(): string {
	const css = /const CSS = `([\s\S]*?)`;/.exec(TSX)?.[1] ?? "";
	assert.ok(css.length > 100, "the legacy CSS constant was not found in web.tsx");
	return css;
}

/** `@/components/<dir>/<name>` imports of web.tsx, e.g. `components/ui/card`. */
function hostImports(): string[] {
	const out = new Set<string>();
	for (const match of TSX.matchAll(/from\s+"@\/(components\/(?:ui|kit)\/[A-Za-z0-9._-]+)"/g)) {
		out.add(match[1].replace(/\.tsx?$/, ""));
	}
	return [...out].sort();
}

test("the sidebar chrome is built from the host's shadcn primitives with lucide icons", () => {
	// vendored primitives, imported by path (the bundle inlines them)
	for (const specifier of [
		"@/components/ui/badge",
		"@/components/ui/button",
		"@/components/ui/card",
		"@/components/ui/collapsible",
		"@/components/ui/empty",
		"@/components/ui/progress",
		"@/components/ui/separator",
	]) {
		assert.ok(TSX.includes(`from "${specifier}"`), `web.tsx must import ${specifier}`);
	}
	assert.ok(/import\s*\{[^}]*\}\s*from\s*"lucide-react"/.test(TSX), "icons come from lucide-react");
	assert.ok(/import\s*\{\s*cn\s*\}\s*from\s*"cn"/.test(TSX), "class strings merge with the host's cn");

	// no hand-written icon SVG anywhere in the facet: every icon is a lucide
	// component, and the old text glyphs (`▸`) are gone with them
	assert.equal(TSX.includes("<svg"), false, "web.tsx must not hand-write an <svg> icon");
	assert.equal(BUNDLE.includes("<svg"), false, "web.js must not hand-write an <svg> icon");
	for (const glyph of ["▸", "▾", "•"]) {
		assert.equal(TSX.includes(glyph), false, `web.tsx still uses the text glyph ${glyph}`);
		assert.equal(BUNDLE.includes(glyph), false, `web.js still uses the text glyph ${glyph}`);
	}
	// no innerHTML surface in source or bundle
	assert.equal(TSX.includes("dangerouslySetInnerHTML"), false, "web.tsx must not inject HTML");
	assert.equal(BUNDLE.includes("dangerouslySetInnerHTML"), false, "web.js must not inject HTML");

	// every migrated surface really renders the shadcn component
	for (const call of [
		"<Card",
		"<Badge",
		"<Button",
		"<Collapsible",
		"<CollapsibleTrigger asChild>",
		"<CollapsibleContent",
		"<Progress",
		"<Separator",
		"<Empty",
		"<EmptyDescription",
	]) {
		assert.ok(TSX.includes(call), `web.tsx lost the ${call} call`);
	}
	// …and the marker classes the facet is addressed by are still on them
	for (const marker of [
		"pi-panel-card",
		"pi-panel-chip",
		"pi-panel-count",
		"pi-panel-divider",
		"pi-panel-head-action",
		"pi-panel-ctxbar",
		"pi-panel-sub-row",
		"pi-panel-group-toggle",
		"pi-panel-sub-toggle",
		"pi-panel-empty",
	]) {
		assert.ok(TSX.includes(marker), `web.tsx lost the ${marker} marker`);
		assert.ok(BUNDLE.includes(marker), `web.js lost the ${marker} marker`);
	}
});

test("every interactive control is a real control, and no tooltip ships without a provider", () => {
	// The facet uses no IconButton/Tooltip (all controls have visible labels), so
	// it needs no Radix TooltipProvider of its own — but if one is ever added, the
	// bundle's own radix copy means the shell's provider is a different context.
	const usesTooltip = /from\s+"@\/components\/(kit\/IconButton|ui\/tooltip)"/.test(TSX) || TSX.includes("<IconButton");
	if (usesTooltip) {
		assert.ok(TSX.includes("TooltipProvider"), "IconButton/Tooltip needs the plugin's own TooltipProvider");
	} else {
		assert.equal(TSX.includes("TooltipProvider"), false, "no tooltip is rendered, so no provider is mounted");
	}

	// the fold heads are `CollapsibleTrigger asChild` → shadcn `Button` (Radix owns
	// aria-expanded; the trigger's click must not reach the card)
	assert.equal(TSX.split("<CollapsibleTrigger asChild>").length - 1, 2, "both folds (lead group, subagents) use a trigger");
	assert.equal(TSX.split("event.stopPropagation()").length - 1, 2, "the subagent fold trigger and rows stop their clicks reaching the card");
	// the subagent rows are `<Button variant="ghost" size="xs">`, not `<div onClick>`
	const rowAt = TSX.indexOf("className={cn(SUB_ROW_UTIL");
	assert.ok(rowAt > 0, "the subagent row markup was not found");
	const row = TSX.slice(TSX.lastIndexOf("<Button", rowAt), rowAt);
	assert.ok(row.includes('variant="ghost"') && row.includes('size="xs"'), "a subagent row is a ghost/xs shadcn Button");
	assert.equal(/<(div|span|li)\s[^>]*onClick/.test(TSX), false, "no non-interactive element carries a bare onClick");
	// the card keeps its `role="button"` + tabIndex + Enter/Space (it nests controls,
	// so it can not be a <button>) and its own 2px accent focus outline
	const cardStart = TSX.indexOf("<Card");
	const card = TSX.slice(cardStart, TSX.indexOf("</Card>", cardStart));
	for (const part of ['role="button"', "tabIndex={0}", 'event.key === "Enter"', 'event.key === " "', "focus-visible:outline-2", "focus-visible:outline-primary"]) {
		assert.ok(card.includes(part), `the card lost ${part}`);
	}
	// the subagent rows / fold heads carry the ≤820px 40px touch minimum, the card 44px
	assert.ok(BUNDLE.includes("max-[820px]:min-h-10"), "the 40px touch utility is missing from the bundle");
	assert.ok(BUNDLE.includes("max-[820px]:min-h-11"), "the 44px card touch utility is missing from the bundle");
});

test("the plugin injects its compiled Tailwind sheet and every imported host component is scanned", () => {
	assert.ok(TSX.includes('import sidebarTw from "./web.css";'), "web.css must be imported for compilation");
	// injected by the browser facet itself: no stylesheet is fetched, and the host
	// stylesheet is never touched (one contribution → one injection)
	assert.equal(
		TSX.split('<style data-plugin-css="pi-panel.sidebar">{sidebarTw}</style>').length - 1,
		1,
		"the sidebar must inject its compiled sheet",
	);
	assert.ok(TSX.includes("<style>{CSS}</style>"), "the retained keyframes sheet is injected next to it");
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
	const imported = hostImports();
	const rendered = imported.filter((specifier) => {
		const file = join(HOST_SRC, `${specifier}.tsx`);
		return existsSync(file) && /className/.test(readFileSync(file, "utf8"));
	});
	assert.ok(rendered.length >= 6, `expected the vendored primitives to be imported, got ${rendered.join(", ")}`);
	for (const specifier of rendered) {
		assert.ok(scanned.includes(specifier), `web.css does not scan ${specifier} — its utilities would be missing`);
	}
	for (const specifier of scanned) {
		assert.ok(existsSync(join(HOST_SRC, `${specifier}.tsx`)), `web.css scans ${specifier}, which does not exist`);
	}
	// none of the scanned primitives pulls in another host component the sheet
	// would have to scan transitively (their own imports are bare or `cn`)
	for (const specifier of rendered) {
		const body = readFileSync(join(HOST_SRC, `${specifier}.tsx`), "utf8");
		for (const dep of body.matchAll(/from\s+"@\/(components\/(?:ui|kit)\/[A-Za-z0-9._-]+)"/g)) {
			assert.ok(
				scanned.includes(dep[1].replace(/\.tsx$/, "")),
				`${specifier} renders ${dep[1]}, which web.css does not scan`,
			);
		}
	}
});

test("the compiled sheet drives the migrated controls from host tokens (no palette, dark via data-theme)", async () => {
	const { compilePluginCss } = await import(BUILD_SCRIPT);
	const css = await compilePluginCss(join(HERE, "web.css"));
	assert.ok(css.length > 5000, "compiled CSS is suspiciously small");
	// the utilities the migrated chrome relies on are really there
	for (const utility of [
		".bg-card",
		".text-primary-foreground",
		".border-border",
		".bg-primary-soft",
		".ring-primary-border",
		".bg-\\[var\\(--bg-active\\)\\]{background-color:var(--bg-active)}",
		".text-warning",
		".bg-destructive",
	]) {
		assert.ok(css.includes(utility), `the compiled sheet is missing the ${utility} utility`);
	}
	// `dark:` keys on pi-web's theme switch, never on a `.dark` class
	assert.ok(css.includes('[data-theme="dark"]') || css.includes("[data-theme=dark]"), "dark utilities must target data-theme");
	assert.equal(/\.dark\s*\{/.test(css), false, "the sheet must not declare a .dark theme root");
	// the card's measured box and the context bar's 52×5px geometry are utilities
	assert.ok(css.includes(".h-\\[5px\\]{height:5px}"), "the context bar height utility is missing");
	assert.ok(css.includes(".w-\\[52px\\]{width:52px}"), "the context bar width utility is missing");
	assert.ok(css.includes(".gap-\\[3px\\]{gap:3px}"), "the 3px line gap utility is missing");
	// the progress indicator takes the item's colour through its own selector
	assert.ok(
		/\[data-slot=progress-indicator\]\{background-color:var\(--ctxbar\)\}/.test(css),
		"the context bar indicator must read the item colour variable",
	);
	// the card's 6/4/5px padding overrides the host Card's `py-(--card-spacing)`
	// with important utilities: the kanban facet's compiled sheet lands later in
	// the document and ships the same `py-(--card-spacing)`, which at equal
	// specificity beat the plain `pb-[5px]` and widened every card by 7px as soon
	// as the board view opened. `pt-1!` is the symmetric half: a sheet that ships
	// only `py-(--card-spacing)` must not push the 4px top back to 12px either.
	assert.ok(TSX.includes("pt-1! pb-[5px]! text-xs"), "the card's 4px top and 5px bottom padding must both stay important");
	assert.ok(
		css.includes(".pb-\\[5px\\]\\!{padding-bottom:5px!important}"),
		"the compiled sheet must carry the important pb-[5px] rule",
	);
	assert.ok(
		css.includes(".pt-1\\!{padding-top:var(--spacing)!important}"),
		"the compiled sheet must carry the important pt-1 rule",
	);
	// raw-colour contract for the compiled output: no bridged shadcn colour name
	// may resolve to a literal, and the only literals left belong to Tailwind's
	// own defaults (transparent / ring offset / ring shadows)
	const bridge = /@theme inline\s*\{([\s\S]*?)\n\}/.exec(WEB_CSS_CODE)?.[1] ?? "";
	const bridged = [...bridge.matchAll(/(--color-[a-z0-9-]+)\s*:/g)].map((match) => match[1]);
	assert.ok(bridged.length > 20, "expected the full shadcn colour bridge");
	for (const name of bridged) {
		const declared = new RegExp(`${name}\\s*:\\s*([^;}]+)`).exec(css.replace(/@theme inline\s*\{[\s\S]*?\}/, ""));
		if (declared === null) continue; // `inline` substituted the value into the utility
		assert.match(declared[1].trim(), /^var\(--[a-z0-9-]+\)$/, `${name} resolves to ${declared[1].trim()}, not a host token`);
	}
	const literals = [...css.matchAll(/(--color-[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8}|oklch\([^)]*\)|oklab\([^)]*\))/g)];
	for (const [, name] of literals) {
		assert.ok(
			/--color-(black|white|transparent|current|ring-offset-invert)$/.test(name) || /shadow|overlay/.test(name),
			`unexpected colour literal for ${name} in the compiled sheet`,
		);
	}
});

test("the store-wide `all N` scope switch is gone: the sidebar lists only the active tmux server", () => {
	// The user asked for the `（all 17）` pill to go and for the list to stop
	// probing the whole store (`{ scope: "all" }`): one frame stream, always on
	// the server's default scope. The server facet keeps its scope/selectScoped
	// path (`server.test.ts` pins it); the client no longer reads it.
	for (const gone of ["scopeMode", "setScopeMode", "pi-panel-scope", "showAllToggle", "showTmuxToggle", "storeCount", 'scope: "all"']) {
		assert.equal(TSX.includes(gone), false, `web.tsx still carries the scope switch: ${gone}`);
		assert.equal(BUNDLE.includes(gone), false, `web.js still carries the scope switch: ${gone}`);
	}
	for (const gone of ["all 17", "tmux only", "Showing active tmux scope"]) {
		assert.equal(TSX.includes(gone), false, `web.tsx still renders the scope pill: ${gone}`);
	}
	// the frames scope is no longer typed or read on the client
	assert.equal(TSX.includes("FrameScope"), false, "web.tsx still types the frame scope");
	assert.equal(/frame\??\.scope\b/.test(TSX), false, "web.tsx still reads the frame scope");
	// the `N` count Badge is NOT the scope pill — it stays
	assert.ok(TSX.includes("pi-panel-count"), "the agent-count badge must stay in the header");
	assert.ok(BUNDLE.includes("pi-panel-count"), "the agent-count badge must stay in the bundle");
	// the freed space now carries the two host-dialog buttons, after the spacer
	const headStart = TSX.indexOf('className="pi-panel-head ');
	const head = TSX.slice(headStart, TSX.indexOf('<div className={AGENTS_UTIL}>', headStart));
	const spacerAt = head.indexOf("pi-panel-head-spacer");
	assert.ok(spacerAt > 0, "the header spacer is missing");
	const afterSpacer = head.slice(spacerAt);
	assert.ok(afterSpacer.includes('aria-label="Import session"'), "Import must sit right of the spacer");
	assert.ok(afterSpacer.includes('aria-label="Start CLI"'), "Start CLI must sit right of the spacer");
	assert.ok(afterSpacer.indexOf("Import session") < afterSpacer.indexOf("Start CLI"), "Import comes before Start CLI");
	assert.equal(head.includes("onClick={() => host.openImport()}"), true, "Import calls host.openImport()");
	assert.equal(head.includes("onClick={() => host.openStartCli()}"), true, "Start CLI calls host.openStartCli()");
});

test("the hand-written CSS is down to the plugin's whitelisted keyframes and its markers survive", () => {
	const css = legacyCss();
	const lines = css.trim().split("\n").length;
	assert.ok(lines <= 80, `the hand-written CSS grew back: ${lines} lines (budget 80)`);
	// the migrated component rules stay deleted: the card, chip, item, ctxbar,
	// group/subagent head and scope switch are Tailwind + shadcn now
	const cssNoMotion = css.slice(0, css.indexOf("@media (prefers-reduced-motion"));
	for (const selector of [
		".pi-panel-section {",
		".pi-panel-head {",
		".pi-panel-card {",
		".pi-panel-card:hover",
		".pi-panel-card.selected",
		".pi-panel-card-head",
		".pi-panel-state-dot {",
		".pi-panel-agent-title",
		".pi-panel-badges",
		".pi-panel-chip ",
		".pi-panel-chip {",
		".pi-panel-chip.model",
		".pi-panel-lines",
		".pi-panel-line {",
		".pi-panel-item ",
		".pi-panel-item.cwd",
		".pi-panel-item.metric",
		".pi-panel-ctxbar {",
		".pi-panel-ctxbar-fill",
		".pi-panel-subagents",
		".pi-panel-sub-toggle {",
		".pi-panel-sub-list",
		".pi-panel-sub-row {",
		".pi-panel-sub-dot {",
		".pi-panel-empty {",
		".pi-panel-sr-only {",
		".pi-panel-scope {",
		".pi-panel-scope:focus-visible",
		".pi-panel-group-toggle {",
		".pi-panel-group-agents {",
		".pi-panel-divider {",
		".pi-panel-count {",
		".pi-panel-title {",
		"@media (max-width: 820px)",
	]) {
		assert.equal(cssNoMotion.includes(selector), false, `the hand-written CSS still styles ${selector}`);
	}
	// what is left: the two keyframes, the reduced-motion switch and nothing else
	assert.ok(cssNoMotion.includes("@keyframes pi-panel-spin"), "the spin keyframes are missing");
	assert.ok(cssNoMotion.includes("@keyframes pi-panel-pulse"), "the pulse keyframes are missing");
	assert.ok(css.includes("@media (prefers-reduced-motion: reduce)"), "the reduced-motion block is missing");
	const rest = cssNoMotion.replace(/@keyframes[^{]*\{[\s\S]*?\n\}/g, "").replace(/\/\*[\s\S]*?\*\//g, "").trim();
	assert.equal(/[{}]/.test(rest), false, `unexpected hand-written rules survived:\n${rest}`);

	// --- whitelist survivals (must not regress) --------------------------------
	// (a) the DOM-fit algorithm and the markers it reads
	for (const part of [
		"function fitLineDom(",
		"function fitHeadDom(",
		"function visibleWidthOf(",
		"function sideHasVisibleItems(",
		"const LINE_ITEM_SELECTOR = \"[data-fit-item]\"",
		"const BADGE_SELECTOR = \"[data-fit-badge]\"",
		"new ResizeObserver(",
		'data-fit-side="1"',
		'"data-fit-badge": "1"',
		'"data-fit-item": "1"',
		"data-priority",
		'el.classList.contains("cwd")',
	]) {
		assert.ok(TSX.includes(part), `web.tsx lost the DOM-fit piece ${part}`);
	}
	// the 3px gap the fit budget adds is the gap-[3px] utility on the line sides
	assert.ok(/const LINE_GAP_PX = 3;/.test(TSX), "LINE_GAP_PX must stay 3");
	assert.equal(TSX.split("gap-[3px]").length - 1, 3, "the three line containers carry gap-[3px]");
	assert.equal(TSX.split("gap-x-[3px]").length - 1, 1, "the line sides carry the 3px column gap");
	// (b) the state-dot shapes/rhythm: gen solid ring, waiting dashed purple ring,
	// subagent pulse — the keyframes stay in the plugin's own CSS
	assert.ok(TSX.includes("border-dashed border-[var(--purple)]"), "the waiting dot must stay a dashed purple ring");
	assert.ok(TSX.includes("border-[var(--blue)]"), "the gen dot must stay a blue ring");
	assert.ok(TSX.includes("animate-[pi-panel-spin_0.8s_linear_infinite]"), "the gen ring spins at 0.8s");
	assert.ok(TSX.includes("animate-[pi-panel-spin_1.2s_linear_infinite]"), "the waiting ring spins at 1.2s");
	assert.ok(TSX.includes("animate-[pi-panel-pulse_1.2s_ease-in-out_infinite]"), "the running dot pulses");
	assert.ok(css.includes(".pi-panel-state-dot") && css.includes(".pi-panel-running-dot") && css.includes(".pi-panel-sub-dot"));
	// (c) the agent column scrolls itself — never a ScrollArea (the fit measurement
	// reads clientWidth of boxes inside it)
	assert.equal(TSX.includes("<ScrollArea"), false, "the agent column must not become a ScrollArea");
	assert.equal(TSX.includes("components/ui/scroll-area"), false, "no ScrollArea import");
	assert.ok(TSX.includes("overflow-y-auto"), "the agent column keeps its own scroll container");
	// (d) the behaviour that must survive the chrome swap
	for (const part of [
		'eventsRef.current.open("frames")', // SSE frames, default (active tmux) scope
		'rpc.call("toggle", { agentId })', // the shared collapse RPC
		"Toggle failed: ${describeError(error)}",
		"host.openSession(agentId)",
		"host.openImport()", // the header's Import-session button
		"host.openStartCli()", // the header's Start CLI button
		'aria-label="Import session"',
		'aria-label="Start CLI"',
		"readTreeState(treeStorage())", // browser-local lead-group fold
		"writeTreeState(next, treeStorage())",
		"sidebarSections(frame.agents)",
		"agentRenderState(agent)",
		"setInterval(() => setNow(Date.now()), 1000)", // hasTimedSubagents 1s clock
		"selectedKeys.has(agent.agentId) || selectedKeys.has(String(agent.pid))",
		"pi-panel-sr-only",
		"STATE_LABEL[cardState]",
		"subagentRowIndent(sub.depth)",
		"status-${sub.status}",
		"state-${cardState}",
	]) {
		assert.ok(TSX.includes(part), `web.tsx lost the behaviour ${part}`);
	}
	assert.ok(REDUCED_MOTION_OK(cssNoMotion), "the keyframes must stay in the plugin's CSS, not in a utility");
});

/** The keyframes live in `const CSS` (an `animate-[…]` utility only names them). */
function REDUCED_MOTION_OK(cssNoMotion: string): boolean {
	return cssNoMotion.includes("@keyframes pi-panel-spin") && cssNoMotion.includes("@keyframes pi-panel-pulse");
}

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
	// the radix primitives really are inlined (collapsible/separator/progress/slot)
	assert.ok(BUNDLE.includes("data-slot"), "the vendored shadcn components were not bundled");
	assert.ok(/Collapsible|collapsible/.test(BUNDLE), "the Collapsible primitive was not bundled");
	// the slot registration the host loads stays intact
	assert.ok(BUNDLE.includes("sidebar.left"), "the sidebar.left slot registration is missing");
	assert.ok(BUNDLE.includes("pi-panel.sidebar"), "the plugin id is missing");
});
