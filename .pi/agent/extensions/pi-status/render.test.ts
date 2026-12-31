import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import type { ModuleConfig } from "./config-render.ts";
import type { RenderOptions, RenderState } from "./render.ts";

// render.ts value-imports the pi host packages; map them to data-URL stubs so
// it imports under plain `node --test`. Type-only imports are erased before
// resolution. The coding-agent stub exposes `fake` so tests can drive the
// post-compaction estimate path (buildSessionContext / estimateTokens).
const CODING_AGENT_STUB = [
	"export const CONFIG_DIR_NAME = \".pi\";",
	"export function getAgentDir() {",
	"\treturn process.env.PI_STATUS_TEST_AGENT_DIR ?? \"/nonexistent-pi-agent-dir\";",
	"}",
	"export const fake = { messages: [], estimate: 0, throwEstimate: false };",
	"export function buildSessionContext() {",
	"\treturn { messages: fake.messages };",
	"}",
	"export function estimateTokens() {",
	"\tif (fake.throwEstimate) throw new Error(\"estimate boom\");",
	"\treturn fake.estimate;",
	"}",
	"",
].join("\n");

// Only accurate for single-width codepoints (good enough for the fixtures).
const TUI_STUB = [
	"const ANSI_RE = /\\x1b\\[[0-9;]*m/g;",
	"export function visibleWidth(s) {",
	"\treturn [...String(s).replace(ANSI_RE, \"\")].length;",
	"}",
	"export function truncateToWidth(s, max, ellipsis) {",
	"\tconst str = String(s);",
	"\tif (visibleWidth(str) <= max) return str;",
	"\tif (max <= 0) return \"\";",
	"\tconst el = ellipsis === undefined ? \"…\" : String(ellipsis);",
	"\tconst elWidth = visibleWidth(el);",
	"\tconst plain = [...str.replace(ANSI_RE, \"\")];",
	"\tif (elWidth >= max) return [...el].slice(0, max).join(\"\");",
	"\treturn plain.slice(0, max - elWidth).join(\"\") + el;",
	"}",
	"",
].join("\n");

const CODING_AGENT_URL = "data:text/javascript," + encodeURIComponent(CODING_AGENT_STUB);
const TUI_URL = "data:text/javascript," + encodeURIComponent(TUI_STUB);
const hooksAvailable = typeof registerHooks === "function";

type RenderModule = typeof import("./render.ts");
type ConfigRenderModule = typeof import("./config-render.ts");
interface FakeKnobs {
	messages: unknown[];
	estimate: number;
	throwEstimate: boolean;
}

let renderModule: RenderModule | undefined;
let configModule: ConfigRenderModule | undefined;
let fake: FakeKnobs | undefined;

if (hooksAvailable) {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "@earendil-works/pi-coding-agent") {
				return { url: CODING_AGENT_URL, shortCircuit: true };
			}
			if (specifier === "@earendil-works/pi-tui") {
				return { url: TUI_URL, shortCircuit: true };
			}
			return nextResolve(specifier, context);
		},
	});
	// Dynamic import: static imports hoist above registerHooks().
	fake = ((await import(CODING_AGENT_URL)) as { fake: FakeKnobs }).fake;
	renderModule = (await import("./render.ts")) as RenderModule;
	configModule = (await import("./config-render.ts")) as ConfigRenderModule;
}

const noHooks = hooksAvailable ? false : "node:module registerHooks unavailable";

function getRenderModule(): RenderModule {
	if (!renderModule) throw new Error("render.ts was not loaded");
	return renderModule;
}

function getConfigModule(): ConfigRenderModule {
	if (!configModule) throw new Error("config-render.ts was not loaded");
	return configModule;
}

function getFake(): FakeKnobs {
	if (!fake) throw new Error("coding-agent stub was not loaded");
	return fake;
}

// ─── helpers ─────────────────────────────────────────────────────────────────
const RGB = {
	fg: "194;202;245",
	fgDark: "169;177;214",
	comment: "86;95;137",
	blue: "122;162;247",
	cyan: "125;207;255",
	magenta: "187;154;247",
	purple: "157;124;216",
	orange: "255;158;100",
	yellow: "224;175;104",
	green: "158;206;106",
	green1: "115;218;202",
	red: "247;118;142",
} as const;

function stripAnsi(s: string): string {
	return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function visibleWidth(s: string): number {
	return [...stripAnsi(s)].length;
}

function fg(rgb: string, s: string): string {
	return `\x1b[38;2;${rgb}m${s}\x1b[0m`;
}

function lit(text: string, extra: Partial<ModuleConfig> = {}): ModuleConfig {
	return { source: "literal", text, ...extra };
}

function writeJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value)}\n`, "utf8");
}

interface FakeCtx {
	cwd: string;
	sessionManager: {
		getCwd(): string;
		getSessionName(): string | null;
		getBranch(): unknown[];
	};
	getContextUsage(): unknown;
	model: { id: string; contextWindow: number } | null;
	isProjectTrusted(): boolean;
}

interface CtxOptions {
	cwd?: string;
	sessionCwd?: string;
	sessionName?: string | null;
	branch?: unknown[];
	contextUsage?: unknown;
	model?: { id: string; contextWindow: number } | null;
	trusted?: boolean;
}

function makeCtx(h: Harness, options: CtxOptions = {}): FakeCtx {
	return {
		cwd: options.cwd ?? h.cwd,
		sessionManager: {
			getCwd: () => options.sessionCwd ?? h.cwd,
			getSessionName: () => (options.sessionName === undefined ? "sess" : options.sessionName),
			getBranch: () => options.branch ?? [],
		},
		getContextUsage: () => (options.contextUsage === undefined ? null : options.contextUsage),
		model: options.model === undefined ? { id: "test-model", contextWindow: 1000 } : options.model,
		isProjectTrusted: () => options.trusted ?? false,
	};
}

// Branch + extension statuses now come from the pi-status kernel, not from a
// FooterDataProvider: point HEAD at a branch, or publish statuses, then render with
// `undefined` as the (ignored) footerData argument.
function writeBranch(h: Harness, head: string | null): void {
	const file = join(h.cwd, ".git", "HEAD");
	if (head === null) rmSync(join(h.cwd, ".git"), { recursive: true, force: true });
	else writeFileSync(file, `ref: refs/heads/${head}\n`);
	getRenderModule().resetGitBranchCache();
}

function withStatuses(statuses: Record<string, string>): undefined {
	const mod = getRenderModule();
	mod.clearExternalStatuses();
	for (const [key, value] of Object.entries(statuses)) mod.setExternalStatus(key, value);
	return undefined;
}

function render(
	ctx: FakeCtx | Record<string, unknown>,
	width: number,
	opts?: RenderOptions,
): string[] {
	return getRenderModule().renderLines(ctx as never, width, opts);
}

// Write a `render` section into the global (agent) or project pi-status.json
// plus drop the config cache so the next render sees it immediately.
interface Harness {
	root: string;
	agentDir: string;
	cwd: string;
	home: string;
	globalPath: string;
	projectPath: string;
	writeRender(kind: "agent" | "project", render: unknown): void;
}

function createHarness(t: { after(fn: () => void): void }): Harness {
	const mod = getRenderModule();
	const knobs = getFake();
	const savedAgentDir = process.env.PI_STATUS_TEST_AGENT_DIR;
	const savedExtConfig = process.env.PI_STATUS_TEST_EXT_CONFIG;
	const savedHome = process.env.HOME;
	const root = mkdtempSync(join(tmpdir(), "pi-status-render-"));
	const agentDir = join(root, "agent");
	const cwd = join(root, "work");
	const home = join(root, "home");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	mkdirSync(home, { recursive: true });
	// A minimal git repo: the kernel reads <cwd>/.git/HEAD directly, so a HEAD file is enough.
	mkdirSync(join(cwd, ".git"), { recursive: true });
	writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
	process.env.PI_STATUS_TEST_AGENT_DIR = agentDir;
	// Keep the shipped extension config out of the defaults these tests pin.
	process.env.PI_STATUS_TEST_EXT_CONFIG = join(agentDir, "no-extension-config.json");
	const globalPath = join(agentDir, "pi-status.json");
	const projectPath = join(cwd, ".pi", "pi-status.json");
	knobs.messages = [];
	knobs.estimate = 0;
	knobs.throwEstimate = false;
	mod.setRenderClock(undefined);
	mod.resetTiming();
	mod.setRenderState("idle");
	mod.setRenderFocus(true);
	mod.resetRenderConfigCache();
	mod.clearExternalStatuses();
	mod.clearExtStatusSources();
	mod.resetGitBranchCache();
	t.after(() => {
		mod.setRenderFocus(true);
		mod.setRenderState("idle");
		mod.resetTiming();
		mod.setRenderClock(undefined);
		mod.resetRenderConfigCache();
		mod.clearExtStatusSources();
			knobs.messages = [];
		knobs.estimate = 0;
		knobs.throwEstimate = false;
		rmSync(root, { recursive: true, force: true });
		if (savedAgentDir === undefined) delete process.env.PI_STATUS_TEST_AGENT_DIR;
		else process.env.PI_STATUS_TEST_AGENT_DIR = savedAgentDir;
		if (savedExtConfig === undefined) delete process.env.PI_STATUS_TEST_EXT_CONFIG;
		else process.env.PI_STATUS_TEST_EXT_CONFIG = savedExtConfig;
		if (savedHome === undefined) delete process.env.HOME;
		else process.env.HOME = savedHome;
	});
	return {
		root,
		agentDir,
		cwd,
		home,
		globalPath,
		projectPath,
		writeRender(kind, section) {
			writeJson(kind === "agent" ? globalPath : projectPath, { render: section });
			mod.resetRenderConfigCache();
		},
	};
}

// Write one module per full line and render; returns the raw lines in module
// key order.
function renderSources(
	h: Harness,
	ctx: FakeCtx | Record<string, unknown>,
	modules: Record<string, ModuleConfig>,
	width = 80,
): string[] {
	const names = Object.keys(modules);
	h.writeRender("agent", {
		lines: names.map((name) => ({ full: [name] })),
		modules,
	});
	return render(ctx, width);
}

// ─── A. default config ───────────────────────────────────────────────────────
test("default config renders the 4-line footer", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = makeCtx(h);
	const lines = render(ctx, 80);
	assert.equal(lines.length, 4);
	for (const line of lines) {
		assert.ok(stripAnsi(line).trim().length > 0, `empty line: ${JSON.stringify(line)}`);
	}
	// line 0: cwd on the left, branch on the right, padded to exactly width
	assert.equal(visibleWidth(lines[0]!), 80);
	const first = stripAnsi(lines[0]!);
	assert.ok(first.startsWith(h.cwd), first);
	assert.ok(first.endsWith("main"), first);
	// line 1: session name left, model + thinking right (stier dropped: no ext-status)
	const second = stripAnsi(lines[1]!);
	assert.ok(second.startsWith("sess"), second);
	assert.ok(second.includes("test-model"), second);
	assert.ok(second.trimEnd().endsWith("med"), second);
	assert.equal(visibleWidth(lines[1]!), 80);
	// line 3: elapsed / ttft / tps (avg modules dropped while nothing is measured)
	const fourth = stripAnsi(lines[3]!);
	assert.ok(fourth.includes("0s"), fourth);
	assert.ok(fourth.includes("0.0s"), fourth);
	assert.ok(fourth.includes("0.0tok/s"), fourth);
	// output is identical across repeated calls
	assert.deepEqual(render(ctx, 80), lines);
});

test("render.ts re-exports the config loader and cache reset by identity", { skip: noHooks }, () => {
	const mod = getRenderModule();
	const cfg = getConfigModule();
	assert.equal(mod.loadRenderConfig, cfg.loadRenderConfig);
	assert.equal(mod.resetRenderConfigCache, cfg.resetRenderConfigCache);
});

// ─── B. opts.lines ───────────────────────────────────────────────────────────
test("opts.lines overrides the configured lines without mutating config or opts", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	h.writeRender("agent", { modules: { only: lit("ONLY", { color: "blue" }) } });
	const ctx = makeCtx(h);
	const opts: RenderOptions = { lines: [{ full: ["only"] }] };
	const optsSnap = structuredClone(opts);
	const cfgSnap = structuredClone(getConfigModule().loadRenderConfig(ctx as never));

	const lines = render(ctx, 40, opts);
	assert.deepEqual(lines, [fg(RGB.blue, "ONLY")]);
	assert.deepEqual(opts, optsSnap, "opts were mutated");
	assert.deepEqual(getConfigModule().loadRenderConfig(ctx as never), cfgSnap, "config was mutated");

	// empty override renders nothing
	assert.deepEqual(render(ctx, 40, { lines: [] }), []);
	// an empty lines array in the config layer renders nothing as well
	h.writeRender("agent", { lines: [], modules: { only: lit("ONLY", { color: "blue" }) } });
	assert.deepEqual(render(ctx, 40), []);
	// the configured default lines are still what an opts-less render uses
	h.writeRender("agent", { modules: { only: lit("ONLY", { color: "blue" }) } });
	assert.equal(render(ctx, 40).length, 4);
});

// ─── C. focus ────────────────────────────────────────────────────────────────
function focusConfig(focus: Partial<{ enabled: boolean; dimUnfocused: boolean; unfocusedColor: string; }>): unknown {
	return {
		lines: [{ full: ["probe"] }, { full: ["probe", "dot"] }],
		modules: {
			probe: lit("PROBE", { color: "blue" }),
			dot: {
				source: "focus",
				glyph: "*",
				color: { map: { focused: "green", unfocused: "magenta" }, default: "fg" },
			},
		},
		focus,
	};
}

test("opts.focus unfocused dims the whole line; focused never dims", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	h.writeRender("agent", focusConfig({ enabled: true, dimUnfocused: true, unfocusedColor: "red" }));
	const ctx = makeCtx(h);

	const unfocused = render(ctx, 30, { focus: "unfocused" });
	assert.equal(unfocused.length, 2);
	assert.equal(unfocused[0], fg(RGB.red, "PROBE"));
	assert.ok(!unfocused[0]!.includes(RGB.blue), "module color leaked through the dim");
	assert.ok(!unfocused[1]!.includes(RGB.magenta), "focus map color leaked through the dim");
	assert.ok(unfocused[1]!.includes(`\x1b[38;2;${RGB.red}m*\x1b[0m`), unfocused[1]);

	const focused = render(ctx, 30, { focus: "focused" });
	assert.equal(focused[0], fg(RGB.blue, "PROBE"));
	assert.ok(focused[1]!.includes(`\x1b[38;2;${RGB.green}m*\x1b[0m`), focused[1]);
	assert.ok(!focused[0]!.includes(RGB.red));

	// no forceColor leak between consecutive calls
	const again = render(ctx, 30, { focus: "focused" });
	assert.deepEqual(again, focused);
	const back = render(ctx, 30, { focus: "unfocused" });
	assert.deepEqual(back, unfocused);
});

test("setRenderFocus drives the default focus; explicit opts.focus wins over it and focus.enabled", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", focusConfig({ enabled: true, dimUnfocused: true, unfocusedColor: "red" }));
	const ctx = makeCtx(h);

	assert.equal(mod.isRenderFocused(), true);
	mod.setRenderFocus(false);
	assert.equal(mod.isRenderFocused(), false);
	const auto = render(ctx, 30);
	assert.deepEqual(auto, [fg(RGB.red, "PROBE"), `${fg(RGB.red, "PROBE")} ${fg(RGB.red, "*")}`]);

	// explicit "focused" overrides the unfocused state
	const explicitFocused = render(ctx, 30, { focus: "focused" });
	assert.equal(explicitFocused[0], fg(RGB.blue, "PROBE"));

	mod.setRenderFocus(true);
	const refocused = render(ctx, 30);
	assert.equal(refocused[0], fg(RGB.blue, "PROBE"));
	assert.ok(refocused[1]!.includes(`\x1b[38;2;${RGB.green}m*\x1b[0m`));
	// explicit "unfocused" overrides the focused state and does not leak
	assert.equal(render(ctx, 30, { focus: "unfocused" })[0], fg(RGB.red, "PROBE"));
	assert.equal(render(ctx, 30)[0], fg(RGB.blue, "PROBE"));

	// explicit opts.focus ignores focus.enabled
	h.writeRender("agent", focusConfig({ enabled: false, dimUnfocused: true, unfocusedColor: "red" }));
	assert.equal(render(ctx, 30, { focus: "unfocused" })[0], fg(RGB.red, "PROBE"));
	// ... while the default is always focused when focus.enabled is false
	mod.setRenderFocus(false);
	assert.equal(render(ctx, 30)[0], fg(RGB.blue, "PROBE"));
});

test("focus.dimUnfocused false keeps module colors but the focus source reads unfocused", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", {
		lines: [{ full: ["probe"] }, { full: ["dot", "focusText"] }],
		modules: {
			probe: lit("PROBE", { color: "blue" }),
			dot: {
				source: "focus",
				glyph: "*",
				color: { map: { focused: "green", unfocused: "magenta" }, default: "fg" },
			},
			focusText: {
				source: "focus",
				color: { map: { focused: "green", unfocused: "magenta" }, default: "fg" },
			},
		},
		focus: { enabled: true, dimUnfocused: false, unfocusedColor: "red" },
	});
	const ctx = makeCtx(h);
	mod.setRenderFocus(false);
	const lines = render(ctx, 40);
	assert.equal(lines[0], fg(RGB.blue, "PROBE"));
	assert.ok(!lines[0]!.includes(RGB.red), "dim color applied despite dimUnfocused:false");
	assert.equal(lines[1], `${fg(RGB.magenta, "*")} ${fg(RGB.magenta, "unfocused")}`);

	mod.setRenderFocus(true);
	const focusedLines = render(ctx, 40);
	assert.equal(focusedLines[1], `${fg(RGB.green, "*")} ${fg(RGB.green, "focused")}`);
});

test("focus.unfocusedColor accepts palette names and raw R;G;B", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	const ctx = makeCtx(h);

	h.writeRender("agent", focusConfig({ enabled: true, dimUnfocused: true, unfocusedColor: "comment" }));
	assert.equal(render(ctx, 30, { focus: "unfocused" })[0], fg(RGB.comment, "PROBE"));

	h.writeRender("agent", focusConfig({ enabled: true, dimUnfocused: true, unfocusedColor: "1;2;3" }));
	assert.equal(render(ctx, 30, { focus: "unfocused" })[0], fg("1;2;3", "PROBE"));

	// unknown palette name falls back to the default fg
	h.writeRender("agent", focusConfig({ enabled: true, dimUnfocused: true, unfocusedColor: "nosuch" }));
	assert.equal(render(ctx, 30, { focus: "unfocused" })[0], fg(RGB.fg, "PROBE"));

	// focus.enabled without dim keeps the focus source readable
	mod.setRenderFocus(false);
	h.writeRender("agent", focusConfig({ enabled: true, dimUnfocused: false, unfocusedColor: "comment" }));
	assert.equal(render(ctx, 30)[0], fg(RGB.blue, "PROBE"));
});

// ─── D. built-in state source ────────────────────────────────────────────────
const STATE_CONFIG = {
	lines: [{ full: ["st"] }, { full: ["stMap"] }, { full: ["extPi", "st"] }],
	modules: {
		st: { source: "state", color: "yellow" },
		stMap: {
			source: "state",
			valueMap: { idle: "I", gen: "BUSY", done: "D" },
			color: { map: { gen: "cyan", BUSY: "red" }, default: "comment" },
		},
		extPi: { source: "ext-status", key: "pi-status", color: "blue" },
	},
};

test("state source reads the built-in render state, not ext-status pi-status", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", STATE_CONFIG);
	const ctx = makeCtx(h);

	assert.equal(mod.getRenderState(), "idle");
	let lines = render(ctx, 60);
	assert.deepEqual(lines, [
		fg(RGB.yellow, "idle"),
		fg(RGB.comment, "I"),
		fg(RGB.yellow, "idle"), // ext-status "pi-status" missing -> dropped
	]);

	// setRenderState is reflected verbatim (valueMap + color.map keyed on the raw state)
	mod.setRenderState("gen");
	lines = render(ctx, 60);
	assert.deepEqual(lines, [
		fg(RGB.yellow, "gen"),
		fg(RGB.cyan, "BUSY"), // color.map["gen"] wins over color.map["BUSY"]
		fg(RGB.yellow, "gen"),
	]);

	mod.setRenderState("done");
	lines = render(ctx, 60);
	assert.deepEqual(lines, [
		fg(RGB.yellow, "done"),
		fg(RGB.comment, "D"),
		fg(RGB.yellow, "done"),
	]);

	// an ext-status entry named "pi-status" is read verbatim from the map and
	// has no effect on the built-in state source
	lines = (() => { withStatuses({ "pi-status": "done" }); return render(ctx, 60); })();
	assert.deepEqual(lines, [
		fg(RGB.yellow, "done"),
		fg(RGB.comment, "D"),
		`${fg(RGB.blue, "done")} ${fg(RGB.yellow, "done")}`,
	]);
	mod.setRenderState("idle");
	lines = (() => { withStatuses({ "pi-status": "gen" }); return render(ctx, 60); })();
	assert.deepEqual(lines, [
		fg(RGB.yellow, "idle"),
		fg(RGB.comment, "I"),
		`${fg(RGB.blue, "gen")} ${fg(RGB.yellow, "idle")}`,
	]);
});

test("waiting is a render state: valueMap/color.map key on it and it invalidates", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	const ctx = makeCtx(h);
	const modules: Record<string, ModuleConfig> = {
		st: { source: "state", color: "yellow" },
		stMap: {
			source: "state",
			valueMap: { idle: "I", gen: "BUSY", waiting: "W", done: "D" },
			color: { map: { waiting: "purple" }, default: "comment" },
		},
		anim: { source: "state", valueMap: { waiting: ["a", "b", "c"] }, color: "fg" },
	};
	let now = 0;
	mod.setRenderClock(() => now);
	const lines = (): string[] => renderSources(h, ctx, modules);
	mod.setRenderState("idle");
	t.after(() => {
		mod.setRenderClock(undefined);
		mod.setRenderState("idle");
	});
	let invalidations = 0;
	const unsubscribe = mod.subscribeRenderInvalidation(() => {
		invalidations += 1;
	});
	t.after(() => unsubscribe());

	mod.setRenderState("waiting");
	assert.equal(mod.getRenderState(), "waiting", "waiting is accepted by setRenderState");
	assert.equal(invalidations, 1, "a state change invalidates the render");
	mod.setRenderState("waiting");
	assert.equal(invalidations, 1, "an unchanged state does not invalidate again");

	const rendered = lines();
	// The state source is the raw value ("waiting"), so valueMap and color.map
	// both key on it — not on a frame.
	assert.equal(rendered[0], fg(RGB.yellow, "waiting"));
	assert.equal(rendered[1], fg(RGB.purple, "W"));
	// An array entry animates from the render clock and arms the frame ticker.
	assert.equal(stripAnsi(rendered[2]!).trimEnd(), "a");
	now = 100;
	assert.equal(stripAnsi(lines()[2]!).trimEnd(), "b");
	assert.equal(mod.isValueMapAnimationActive(), true, "an animated waiting frame keeps the ticker on");
});

test("setRenderState ignores invalid values and resetTiming leaves state/focus alone", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	mod.setRenderState("gen");
	mod.setRenderState("bogus" as unknown as RenderState);
	mod.setRenderState(undefined as unknown as RenderState);
	mod.setRenderState(42 as unknown as RenderState);
	assert.equal(mod.getRenderState(), "gen");
	mod.resetTiming();
	assert.equal(mod.getRenderState(), "gen");
	mod.setRenderFocus(false);
	mod.resetTiming();
	assert.equal(mod.isRenderFocused(), false);
});

// ─── E. source registry ──────────────────────────────────────────────────────
test("session.cwd folds HOME and truncate:'start' keeps the tail", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	process.env.HOME = h.home;
	const mods = { cwdMod: { source: "session.cwd", color: "fg" } };
	assert.equal(stripAnsi(renderSources(h, makeCtx(h, { sessionCwd: h.home }), mods)[0]!), "~");
	assert.equal(
		stripAnsi(renderSources(h, makeCtx(h, { sessionCwd: join(h.home, "work") }), mods)[0]!),
		`~${sep}work`,
	);
	assert.equal(
		stripAnsi(renderSources(h, makeCtx(h, { sessionCwd: "/srv/apps/demo" }), mods)[0]!),
		"/srv/apps/demo",
	);

	const startMods = { cwdMod: { source: "session.cwd", color: "blue", truncate: "start", priority: 100 } };
	const lines = renderSources(h, makeCtx(h, { sessionCwd: "/srv/apps/pi-status/demo" }), startMods, 10);
	assert.equal(stripAnsi(lines[0]!), "… tus/demo");
	assert.equal(visibleWidth(lines[0]!), 10);
	assert.ok(lines[0]!.includes(`\x1b[38;2;${RGB.blue}m`), "start truncation lost the module color");
});

test("session.name, footer.branch and model.id sources", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const mods = {
		name: { source: "session.name", color: "comment" },
		br: { source: "footer.branch", color: "green" },
		mid: { source: "model.id", color: "blue" },
	};
	const ctx = makeCtx(h, { sessionName: "my-session", model: { id: "claude-x", contextWindow: 1000 } });
	writeBranch(h, "feature/x");
	const lines = renderSources(h, ctx, mods);
	assert.equal(stripAnsi(lines[0]!), "my-session");
	assert.equal(stripAnsi(lines[1]!), "feature/x");
	assert.equal(stripAnsi(lines[2]!), "claude-x");
	assert.equal(lines[0], fg(RGB.comment, "my-session"));

	// outside a git repo there is no branch to read; nothing throws
	h.writeRender("agent", { lines: [{ full: ["br"] }], modules: mods });
	assert.deepEqual(render(makeCtx(h, { sessionCwd: h.home }), 40), [""]);

	// null session name and null model id drop
	const empty = makeCtx(h, { sessionName: null, model: null });
	const emptyLines = renderSources(h, empty, mods);
	assert.equal(emptyLines[0], "");
	assert.equal(stripAnsi(emptyLines[2]!), "");
});

test("thinking source uses the last thinking_level_change level", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const mods = { think: { source: "thinking", color: "magenta" } };
	const levels = (values: string[], extra: unknown[] = []) =>
		makeCtx(h, {
			branch: [...extra, ...values.map((thinkingLevel) => ({ type: "thinking_level_change", thinkingLevel }))],
		});
	const at = (ctx: FakeCtx) => stripAnsi(renderSources(h, ctx, mods)[0]!);

	assert.equal(at(levels(["high", "low"])), "low");
	assert.equal(at(levels(["off"])), "off");
	assert.equal(at(levels(["minimal"])), "min");
	assert.equal(at(levels(["medium"])), "med");
	assert.equal(at(levels(["xhigh"])), "xh");
	assert.equal(at(levels(["max"])), "max");
	assert.equal(at(levels(["turbo"])), "turbo");
	assert.equal(at(levels(["high"], [{ type: "message" }])), "high");
	assert.equal(at(makeCtx(h, { branch: [] })), "med");
	assert.equal(
		at(makeCtx(h, { branch: [{ type: "message", message: { role: "assistant" } }] })),
		"med",
	);

	const throwing = makeCtx(h);
	throwing.sessionManager.getBranch = () => {
		throw new Error("branch boom");
	};
	assert.equal(at(throwing), "med");
	assert.equal(renderSources(h, throwing, mods)[0], fg(RGB.magenta, "med"));
});

test("usage sources sum assistant messages and compute the cache hit rate", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const mods = {
		in: { source: "usage.input", format: "tok", color: "cyan" },
		out: { source: "usage.output", format: "tok", color: "green1" },
		cr: { source: "usage.cacheRead", format: "tok", color: "blue5" },
		cw: { source: "usage.cacheWrite", format: "tok", color: "purple" },
		ch: { source: "usage.ch", format: "pct", color: "yellow" },
		cost: { source: "usage.cost", format: "dollars3", color: "orange" },
	};
	const branch = [
		{ type: "message", message: { role: "user", usage: { input: 9999, output: 9999 } } },
		{
			type: "message",
			message: {
				role: "assistant",
				usage: { input: 100, output: 50, cacheRead: 200, cacheWrite: 10, cost: { total: 0.5 } },
			},
		},
		{
			type: "message",
			message: {
				role: "assistant",
				usage: { input: 50, output: 25, cacheRead: 0, cacheWrite: 0, cost: { total: 0.25 } },
				cost: { total: 0.1 },
			},
		},
		{ type: "session_info", message: { role: "assistant", usage: { input: 777 } } },
	];
	const lines = renderSources(h, makeCtx(h, { branch }), mods);
	assert.equal(stripAnsi(lines[0]!), "150");
	assert.equal(stripAnsi(lines[1]!), "75");
	assert.equal(stripAnsi(lines[2]!), "200");
	assert.equal(stripAnsi(lines[3]!), "10");
	// 200 / (150 + 200 + 10) * 100 = 55.6 -> 56%
	assert.equal(stripAnsi(lines[4]!), "56%");
	// message.cost.total wins over usage.cost.total: 0.5 + 0.1
	assert.equal(stripAnsi(lines[5]!), "$0.600");

	// no assistant usage -> null cache hit (nullText vs dropped) and zero totals
	const empty = renderSources(
		h,
		makeCtx(h, { branch: [] }),
		{
			ch: { source: "usage.ch", format: "pct", nullText: "0%" },
			chDropped: { source: "usage.ch", format: "pct" },
			in: { source: "usage.input", format: "tok" },
		},
	);
	assert.equal(stripAnsi(empty[0]!), "0%");
	assert.equal(empty[1], "");
	assert.equal(stripAnsi(empty[2]!), "0");

	// getBranch throwing -> zeros
	const throwing = makeCtx(h, { branch: [] });
	throwing.sessionManager.getBranch = () => {
		throw new Error("branch boom");
	};
	const thrown = renderSources(
		h,
		throwing,
		{
			in: { source: "usage.input", format: "tok" },
			ch: { source: "usage.ch", format: "pct", nullText: "n/a" },
		},
	);
	assert.equal(stripAnsi(thrown[0]!), "0");
	assert.equal(stripAnsi(thrown[1]!), "n/a");
});

test("ctx sources render percent, tokens, window, nums and the bar", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const thresholds = {
		thresholds: [
			{ op: "gte" as const, n: 80, color: "red" },
			{ op: "gte" as const, n: 50, color: "yellow" },
		],
		default: "green",
	};
	const mods = {
		pct: { source: "ctx.percent", format: "pct", color: thresholds },
		tokens: { source: "ctx.tokens", format: "tok", color: "cyan" },
		window: { source: "ctx.window", format: "tok", color: "blue" },
		nums: { source: "ctx.nums", color: "fgDark" },
		bar: { source: "ctx.bar", cells: 8, color: thresholds },
	};
	const ctxAt = (percent: number) =>
		makeCtx(h, { contextUsage: { tokens: Math.round(percent * 10), contextWindow: 1000, percent } });

	assert.equal(renderSources(h, ctxAt(49), mods)[0], fg(RGB.green, "49%"));
	assert.equal(renderSources(h, ctxAt(50), mods)[0], fg(RGB.yellow, "50%"));
	assert.equal(renderSources(h, ctxAt(79), mods)[0], fg(RGB.yellow, "79%"));
	assert.equal(renderSources(h, ctxAt(80), mods)[0], fg(RGB.red, "80%"));

	const half = renderSources(h, ctxAt(50), mods);
	assert.equal(stripAnsi(half[1]!), "500");
	assert.equal(stripAnsi(half[2]!), "1.0k");
	assert.equal(stripAnsi(half[3]!), "500/1.0k");
	assert.equal(stripAnsi(half[4]!), "[████░░░░]");
	assert.equal(half[4], `[${fg(RGB.yellow, "████")}${fg(RGB.comment, "░░░░")}]`);

	// null usage -> "?" / "?/window" and an all-empty bar
	const nullLines = renderSources(
		h,
		makeCtx(h, { contextUsage: null }),
		{
			pct: { source: "ctx.percent", format: "pct", nullText: "?" },
			pctDropped: { source: "ctx.percent", format: "pct" },
			tokens: { source: "ctx.tokens", format: "tok" },
			window: { source: "ctx.window", format: "tok", color: "blue" },
			nums: { source: "ctx.nums", color: "fgDark" },
			bar: { source: "ctx.bar", cells: 8, color: thresholds },
		},
	);
	assert.equal(stripAnsi(nullLines[0]!), "?");
	assert.equal(nullLines[1], "");
	assert.equal(nullLines[2], "");
	assert.equal(stripAnsi(nullLines[3]!), "1.0k");
	assert.equal(stripAnsi(nullLines[4]!), "?/1.0k");
	assert.equal(nullLines[5], `[${fg(RGB.comment, "░░░░░░░░")}]`);
});

test("estimated context falls back to buildSessionContext/estimateTokens after compaction", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const knobs = getFake();
	const ctx = makeCtx(h, { contextUsage: { tokens: null, contextWindow: 1000, percent: null } });
	knobs.messages = [{}, {}];
	knobs.estimate = 100;

	const mods = {
		pct: {
			source: "ctx.percent",
			format: "pct",
			color: "green",
			estimateColor: "yellow",
		},
		tokens: { source: "ctx.tokens", format: "tok", color: "cyan" },
		nums: { source: "ctx.nums", color: "fgDark" },
		bar: { source: "ctx.bar", cells: 8, color: "green" },
	};
	const est = renderSources(h, ctx, mods);
	assert.equal(stripAnsi(est[0]!), "≈20%");
	assert.equal(est[0], fg(RGB.yellow, "≈20%"), "estimateColor replaces color");
	assert.equal(stripAnsi(est[1]!), "≈200");
	assert.equal(stripAnsi(est[2]!), "≈200/1.0k");
	// ctx.bar prefixes the estimate marker and uses the module color (no estimateColor here)
	assert.equal(stripAnsi(est[3]!), "≈[██░░░░░░]");
	assert.equal(est[3], `${fg(RGB.green, "≈")}[${fg(RGB.green, "██")}${fg(RGB.comment, "░░░░░░")}]`);

	// estimateMarker "" disables the marker
	const unmarked = renderSources(
		h,
		ctx,
		{ pct: { source: "ctx.percent", format: "pct", color: "green", estimateMarker: "" } },
	);
	assert.equal(stripAnsi(unmarked[0]!), "20%");
	assert.equal(unmarked[0], fg(RGB.green, "20%"));

	// estimate unavailable (zero estimated tokens) -> the value stays unknown
	knobs.messages = [];
	knobs.estimate = 0;
	const unknown = renderSources(
		h,
		ctx,
		{
			pct: { source: "ctx.percent", format: "pct", nullText: "?" },
			tokens: { source: "ctx.tokens", format: "tok", nullText: "-" },
		},
	);
	assert.equal(stripAnsi(unknown[0]!), "?");
	assert.equal(stripAnsi(unknown[1]!), "-");

	// estimateTokens throwing is ignored -> still unknown
	knobs.messages = [{}];
	knobs.estimate = 100;
	knobs.throwEstimate = true;
	const thrown = renderSources(
		h,
		ctx,
		{
			pct: { source: "ctx.percent", format: "pct", nullText: "?" },
			tokens: { source: "ctx.tokens", format: "tok", nullText: "-" },
		},
	);
	assert.equal(stripAnsi(thrown[0]!), "?");
	assert.equal(stripAnsi(thrown[1]!), "-");

	// real usage (tokens present) never uses the estimate path
	knobs.throwEstimate = false;
	const real = renderSources(
		h,
		makeCtx(h, { contextUsage: { tokens: 400, contextWindow: 1000, percent: 40 } }),
		{ pct: { source: "ctx.percent", format: "pct", color: "green", estimateColor: "yellow" } },
	);
	assert.equal(real[0], fg(RGB.green, "40%"));
});

test("ttft/tps/prefill/decode sources reflect the timing state", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	const mods = {
		ttft: { source: "ttft", format: "sec1", color: "green" },
		ttftAvg: { source: "ttft.avg", format: "sec1", color: "comment" },
		tps: { source: "tps", format: "tps1", color: "cyan" },
		tpsAvg: { source: "tps.avg", format: "tps1", color: "comment" },
		prefill: { source: "prefill", format: "hms", color: "fgDark" },
		decode: { source: "decode", format: "hms", color: "fgDark" },
	};
	let now = 0;
	mod.setRenderClock(() => now);
	const ctx = makeCtx(h);

	// nothing measured yet -> every timing source drops
	const before = renderSources(h, ctx, mods);
	assert.deepEqual(before, ["", "", "", "", "", ""]);

	now = 1000;
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 3000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 6000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 300 } } });

	const after = renderSources(h, ctx, mods);
	assert.equal(stripAnsi(after[0]!), "2.0s");
	assert.equal(after[0], fg(RGB.green, "2.0s"));
	assert.equal(stripAnsi(after[1]!), "2.0s");
	assert.equal(stripAnsi(after[2]!), "100.0tok/s");
	assert.equal(stripAnsi(after[3]!), "100.0tok/s");
	assert.equal(stripAnsi(after[4]!), "2s");
	assert.equal(stripAnsi(after[5]!), "3s");
});

test("literal, ext-status, unknown sources, undefined modules and nullText", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const mods = {
		litText: { source: "literal", text: "L", color: "green" },
		litEmpty: { source: "literal", text: "" },
		litNoText: { source: "literal" },
		extOther: { source: "ext-status", key: "service-tier", color: "orange" },
		extMissing: { source: "ext-status", key: "nope", nullText: "-" },
		unknown: { source: "bogus", color: "red" },
		nullDropped: { source: "ext-status", key: "nope" },
	};
	const ctx = makeCtx(h);
	const lines = (() => { withStatuses({ "service-tier": "priority" }); return renderSources(h, ctx, mods); })();
	assert.equal(lines[0], fg(RGB.green, "L"));
	assert.equal(lines[1], "");
	assert.equal(lines[2], "");
	assert.equal(lines[3], fg(RGB.orange, "priority"));
	assert.equal(lines[4], fg(RGB.fg, "-"));
	assert.equal(lines[5], "");
	assert.equal(lines[6], "");

	// a module name not defined in the config is dropped safely
	h.writeRender("agent", {
		lines: [{ full: ["ghost"] }, { full: ["litText", "ghost"] }],
		modules: { litText: { source: "literal", text: "L" } },
	});
	const ghostLines = render(ctx, 40);
	assert.equal(ghostLines[0], "");
	assert.equal(stripAnsi(ghostLines[1]!), "L");

	// duplicate names on one line render twice without throwing
	h.writeRender("agent", {
		lines: [{ full: ["litText", "litText"] }],
		modules: { litText: { source: "literal", text: "L" } },
	});
	assert.equal(stripAnsi(render(ctx, 40)[0]!), "L L");
});

// ─── F. formatting ───────────────────────────────────────────────────────────
test("formatValue covers tok, pct, sec0, sec1, hms, tps1, dollars3, int, raw and unknown", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const cases: Array<[string, Partial<ModuleConfig>, string]> = [
		["999", { format: "tok" }, "999"],
		["1000", { format: "tok" }, "1.0k"],
		["9999", { format: "tok" }, "10.0k"],
		["10000", { format: "tok" }, "10k"],
		["999999", { format: "tok" }, "1000k"],
		["1000000", { format: "tok" }, "1.0M"],
		["9999999", { format: "tok" }, "10.0M"],
		["10000000", { format: "tok" }, "10M"],
		["50", { format: "pct" }, "50%"],
		["49.6", { format: "pct" }, "50%"],
		["1500", { format: "sec0" }, "2s"],
		["1500", { format: "sec1" }, "1.5s"],
		["3661000", { format: "hms" }, "1h1m1s"],
		["65000", { format: "hms" }, "1m5s"],
		["5000", { format: "hms" }, "5s"],
		["42.5", { format: "tps1" }, "42.5tok/s"],
		["3.5", { format: "dollars3" }, "$3.500"],
		["3.7", { format: "int" }, "4"],
		["abc", { format: "raw" }, "abc"],
		["abc", {}, "abc"],
		["1.5", { format: "bogus" }, "1.5"],
		["abc", { format: "tok" }, "0"],
	];
	const mods: Record<string, ModuleConfig> = {};
	for (const [index, [text, extra]] of cases.entries()) {
		mods[`f${index}`] = { source: "literal", text, ...extra };
	}
	const lines = renderSources(h, makeCtx(h), mods);
	for (const [index, [text, extra, expected]] of cases.entries()) {
		assert.equal(
			stripAnsi(lines[index]!),
			expected,
			`format ${String(extra.format)} of ${JSON.stringify(text)}`,
		);
	}
});

test("glyph/prefix/suffix order, valueMap display and color.map keyed on the raw value", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = makeCtx(h, { sessionName: null });
	const lines = renderSources(
		h,
		ctx,
		{
			dec: { source: "literal", text: "X", glyph: "G", prefix: "[", suffix: "]", color: "green" },
			vm: {
				source: "literal",
				text: "1",
				valueMap: { "1": "one" },
				color: { map: { "1": "red", one: "blue" }, default: "fg" },
			},
			nullDropped: { source: "session.name", nullText: "" },
			nullShown: { source: "session.name", nullText: "-" },
		},
	);
	assert.equal(stripAnsi(lines[0]!), "G [X]");
	assert.equal(lines[0], `${fg(RGB.green, "G")} ${fg(RGB.green, "[X]")}`);
	assert.equal(stripAnsi(lines[1]!), "one");
	assert.equal(lines[1], fg(RGB.red, "one"), "color.map must be keyed on the raw value, not the display text");
	assert.equal(lines[2], "");
	assert.equal(stripAnsi(lines[3]!), "-");
});

test("valueMap entries may be arrays of frames animated from the render clock", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const mod = getRenderModule();
	const ctx = makeCtx(h, { sessionName: null });
	const modules: Record<string, ModuleConfig> = {
		spinner: {
			source: "literal",
			text: "gen",
			valueMap: { gen: ["A", "B", "C"] },
			color: "cyan",
		},
		still: { source: "literal", text: "gen", valueMap: { gen: "S" } },
	};
	let now = 0;
	mod.setRenderClock(() => now);
	assert.equal(mod.VALUE_MAP_FRAME_MS, 100);
	const frame = (at: number): string => {
		now = at;
		const lines = renderSources(h, ctx, modules);
		return `${stripAnsi(lines[0]!).trimEnd()} ${stripAnsi(lines[1]!).trimEnd()}`;
	};
	assert.equal(frame(0), "A S");
	assert.equal(frame(99), "A S");
	assert.equal(frame(100), "B S");
	assert.equal(frame(200), "C S");
	assert.equal(frame(300), "A S", "wraps after the last frame");
	assert.equal(frame(Number.NaN), "A S");
	// color mapping still keys on the raw value, not the animated frame
	now = 100;
	const colored = renderSources(h, ctx, modules);
	assert.ok(colored[0]!.startsWith(fg(RGB.cyan, "B")), colored[0]);
	assert.ok(stripAnsi(colored[1]!).trimEnd() === "S");
});

test("kernel state is shared across separate module instances (jiti moduleCache:false)", async (t) => {
	const a = getRenderModule();
	// Pi loads each extension with its own jiti instance and moduleCache:false,
	// so pi-status and pi-panel hold two copies of render.ts. Both must see the
	// same render state / timing / invalidation listeners via the process-global kernel.
	const b = (await import("./render.ts?second-instance")) as RenderModule;
	assert.notEqual(a, b, "the second import must be a distinct module instance");
	assert.notEqual(a.setRenderState, b.setRenderState);
	t.after(() => {
		a.setRenderState("idle");
		a.resetTiming();
	});
	a.setRenderState("gen");
	assert.equal(b.getRenderState(), "gen");
	let notified = 0;
	const unsubscribe = b.subscribeRenderInvalidation(() => {
		notified += 1;
	});
	a.setRenderState("done");
	assert.equal(notified, 1);
	assert.equal(b.getRenderState(), "done");
	unsubscribe();
	// timing state lives in the same kernel
	a.noteRequestStart();
	a.noteMessageStart();
	a.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	a.setRenderClock(() => 1000);
	a.noteMessageEnd({ message: { role: "assistant", usage: { output: 10 } } });
	const timingA = a.currentTaskTiming();
	const timingB = b.currentTaskTiming();
	assert.deepEqual(timingB, timingA);
	assert.equal(timingA.measured, true);
	a.setRenderClock(undefined);
});

test("valueMapDisplay resolves strings, frames and empty arrays deterministically", () => {
	const mod = getRenderModule();
	assert.equal(mod.valueMapDisplay(undefined, 0), undefined);
	assert.equal(mod.valueMapDisplay("", 0), "");
	assert.equal(mod.valueMapDisplay("X", 12345), "X");
	assert.equal(mod.valueMapDisplay([], 0), "");
	assert.equal(mod.valueMapDisplay(["a", "b"], 0), "a");
	assert.equal(mod.valueMapDisplay(["a", "b"], 99), "a");
	assert.equal(mod.valueMapDisplay(["a", "b"], 100), "b");
	assert.equal(mod.valueMapDisplay(["a", "b"], 200), "a");
	assert.equal(mod.valueMapDisplay(["a", "b"], -100), "b");
	assert.equal(mod.valueMapDisplay(["a", "b"], Number.NaN), "a");
	assert.equal(mod.valueMapDisplay(["a", "b"], Number.POSITIVE_INFINITY), "a");
});

test("the frame ticker runs only while an animated valueMap entry is on screen", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const mod = getRenderModule();
	const ctx = makeCtx(h, { sessionName: null });
	mod.resetTiming();
	assert.equal(mod.isValueMapAnimationActive(), false);
	renderSources(
		h,
		ctx,
		{ spinner: { source: "literal", text: "gen", valueMap: { gen: ["A", "B"] } } },
	);
	assert.equal(mod.isValueMapAnimationActive(), true);
	// a render that only maps to a plain string stops the ticker again
	renderSources(h, ctx, { still: { source: "literal", text: "gen", valueMap: { gen: "S" } } });
	assert.equal(mod.isValueMapAnimationActive(), false);
	// an array entry that is not selected by the raw value does not animate
	renderSources(
		h,
		ctx,
		{ spinner: { source: "literal", text: "idle", valueMap: { gen: ["A", "B"], idle: "I" } } },
	);
	assert.equal(mod.isValueMapAnimationActive(), false);
});

test("palette names, raw RGB, unknown palette names and the ANSI escape form", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const lines = renderSources(
		h,
		makeCtx(h),
		{
			cy: { source: "literal", text: "C", color: "cyan" },
			rawRgb: { source: "literal", text: "R", color: "200;100;50" },
			unknownColor: { source: "literal", text: "U", color: "nosuchcolor" },
			noColor: { source: "literal", text: "N" },
		},
	);
	assert.equal(lines[0], "\x1b[38;2;125;207;255mC\x1b[0m");
	assert.equal(lines[1], "\x1b[38;2;200;100;50mR\x1b[0m");
	assert.equal(lines[2], fg(RGB.fg, "U"));
	assert.equal(lines[3], fg(RGB.fg, "N"));
});

test("threshold colors support gte/gt/lte/lt and default, only for numeric raw values", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctxAt = (percent: number) =>
		makeCtx(h, { contextUsage: { tokens: 1, contextWindow: 1000, percent } });
	const mods = {
		a: {
			source: "ctx.percent",
			color: {
				thresholds: [
					{ op: "gt" as const, n: 50, color: "red" },
					{ op: "lte" as const, n: 50, color: "green" },
				],
				default: "comment",
			},
		},
		b: {
			source: "ctx.percent",
			color: {
				thresholds: [
					{ op: "lt" as const, n: 50, color: "red" },
					{ op: "gte" as const, n: 50, color: "green" },
				],
				default: "comment",
			},
		},
		c: {
			source: "ctx.percent",
			color: { thresholds: [{ op: "gte" as const, n: 100, color: "red" }], default: "comment" },
		},
	};
	const at50 = renderSources(h, ctxAt(50), mods);
	assert.equal(at50[0], fg(RGB.green, "50"));
	assert.equal(at50[1], fg(RGB.green, "50"));
	assert.equal(at50[2], fg(RGB.comment, "50"));
	const at49 = renderSources(h, ctxAt(49), mods);
	assert.equal(at49[0], fg(RGB.green, "49"));
	assert.equal(at49[1], fg(RGB.red, "49"));
	const at51 = renderSources(h, ctxAt(51), mods);
	assert.equal(at51[0], fg(RGB.red, "51"));
	assert.equal(at51[1], fg(RGB.green, "51"));

	// string raw values never match thresholds -> default
	const strMods = {
		s: {
			source: "literal",
			text: "50",
			color: { thresholds: [{ op: "gte" as const, n: 0, color: "red" }], default: "comment" },
		},
	};
	assert.equal(renderSources(h, makeCtx(h), strMods)[0], fg(RGB.comment, "50"));
});

// ─── G. layout ───────────────────────────────────────────────────────────────
test("priority dropping drops low priorities first and clips pri >= 90 items", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = makeCtx(h);

	h.writeRender("agent", {
		lines: [{ full: ["a", "b", "c"] }],
		modules: {
			a: lit("AAAA", { priority: 100 }),
			b: lit("BBBB", { priority: 50 }),
			c: lit("CCCC", { priority: 40 }),
		},
	});
	assert.equal(stripAnsi(render(ctx, 10)[0]!), "AAAA BBBB");

	h.writeRender("agent", {
		lines: [{ full: ["a", "b"] }],
		modules: {
			a: lit("AAAAAA", { priority: 95 }),
			b: lit("BBBBBB", { priority: 90 }),
		},
	});
	const clipped = render(ctx, 10)[0]!;
	assert.equal(stripAnsi(clipped), "AAAAAA BB…");
	assert.equal(visibleWidth(clipped), 10);
});

test("truncate:'end' keeps the module and ellipsizes it instead of dropping", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = makeCtx(h);
	h.writeRender("agent", {
		lines: [{ full: ["long", "other"] }],
		modules: {
			long: lit("ABCDEFGH", { priority: 10, truncate: "end" }),
			other: lit("ZZZ", { priority: 20 }),
		},
	});
	const line = render(ctx, 6)[0]!;
	assert.equal(stripAnsi(line), "ABCDE…");
	assert.equal(visibleWidth(line), 6);

	// single from-start item keeps its tail with a spaced ellipsis
	h.writeRender("agent", {
		lines: [{ full: ["p"] }],
		modules: { p: lit("/very/long/path/project", { priority: 100, truncate: "start", color: "blue" }) },
	});
	const startLine = render(ctx, 12)[0]!;
	assert.equal(stripAnsi(startLine), "… th/project");
	assert.equal(visibleWidth(startLine), 12);
});

test("groups, groupSep and per-line sep/sepLeft/sepRight", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = makeCtx(h);

	h.writeRender("agent", {
		lines: [
			{ full: ["a", "b", "c"] },
			{ full: ["a", "b", "c"], sep: "  ", sepLeft: "|", sepRight: "|" },
		],
		modules: {
			a: lit("A", { group: 0 }),
			b: lit("B", { group: 1 }),
			c: lit("C", { group: 1 }),
		},
	});
	const grouped = render(ctx, 60);
	assert.equal(stripAnsi(grouped[0]!), "A │ B C");
	assert.equal(stripAnsi(grouped[1]!), "A │ B  C", "full lines use line.sep only");

	h.writeRender("agent", {
		lines: [
			{ full: ["a", "b"], groupSep: " | " },
			{ left: ["a", "c"], right: ["b"], sepLeft: "_", sepRight: "" },
			{ left: ["a"], right: ["b"] },
		],
		modules: { a: lit("A"), b: lit("B", { group: 1 }), c: lit("C") },
	});
	const sepLines = render(ctx, 20);
	assert.equal(stripAnsi(sepLines[0]!), "A | B");
	assert.equal(stripAnsi(sepLines[1]!), `A_C${" ".repeat(16)}B`);
	assert.equal(stripAnsi(sepLines[2]!), `A${" ".repeat(18)}B`);
});

test("split lines pad to exactly width; tiny widths never throw and never exceed width", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = makeCtx(h);

	// default 4-line config: split lines pad to the full width
	const wide = render(ctx, 60);
	assert.equal(wide.length, 4);
	assert.equal(visibleWidth(wide[0]!), 60);
	assert.equal(visibleWidth(wide[1]!), 60);
	assert.equal(visibleWidth(wide[2]!), 60);

	// width 0 -> nothing over-wide
	const zero = render(ctx, 0);
	assert.equal(zero.length, 4);
	for (const line of zero) assert.equal(line, "", JSON.stringify(line));

	// tiny widths never throw and never exceed the width
	for (const width of [1, 2, 3, 5, 8, 12, 19]) {
		const lines = render(ctx, width);
		assert.equal(lines.length, 4);
		for (const line of lines) {
			assert.ok(
				visibleWidth(line) <= width,
				`width ${width}: got ${visibleWidth(line)} from ${JSON.stringify(stripAnsi(line))}`,
			);
		}
	}

	// extreme overflow: an over-wide right block is clipped, never over-wide
	h.writeRender("agent", {
		lines: [{ left: ["l"], right: ["r"] }],
		modules: { l: lit("AAAAAAAAAA", { priority: 100 }), r: lit("BBBBBBBBBB", { priority: 100 }) },
	});
	for (const width of [0, 1, 5, 9, 10, 21]) {
		const line = render(ctx, width)[0]!;
		assert.ok(
			visibleWidth(line) <= width,
			`width ${width}: got ${visibleWidth(line)} from ${JSON.stringify(stripAnsi(line))}`,
		);
	}
});

test("error path returns one blank padded line and the next render recovers", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", {
		lines: [{ full: ["a"] }],
		modules: { a: lit("A", { color: "blue" }) },
		focus: { enabled: true, dimUnfocused: true, unfocusedColor: "red" },
	});
	const ctx = makeCtx(h, { trusted: true });
	assert.equal(render(ctx, 30)[0], fg(RGB.blue, "A"));

	// getContextUsage throwing
	const badUsage = { ...ctx, getContextUsage: () => { throw new Error("usage boom"); } };
	assert.deepEqual(render(badUsage, 30), [" ".repeat(30)]);
	assert.deepEqual(render(badUsage, 30, { focus: "unfocused" }), [" ".repeat(30)]);

	// ctx.cwd getter throwing (config load failure on a trusted project)
	const badCwd = { ...ctx } as FakeCtx;
	Object.defineProperty(badCwd, "cwd", {
		configurable: true,
		get() {
			throw new Error("cwd boom");
		},
	});
	assert.deepEqual(render(badCwd, 30), [" ".repeat(30)]);

	// non-array lines and null line entries
	assert.deepEqual(render(ctx, 30, { lines: "x" as unknown as [] }), [" ".repeat(30)]);
	h.writeRender("agent", { lines: [null as unknown as { full: string[] }] });
	assert.deepEqual(render(ctx, 30), [" ".repeat(30)]);

	// recovery: no stale forceColor from the failed unfocused renders
	h.writeRender("agent", {
		lines: [{ full: ["a"] }],
		modules: { a: lit("A", { color: "blue" }) },
		focus: { enabled: true, dimUnfocused: true, unfocusedColor: "red" },
	});
	mod.setRenderFocus(true);
	const recovered = render(ctx, 30);
	assert.equal(recovered[0], fg(RGB.blue, "A"));

	// session source failures are swallowed per module, never fatal
	h.writeRender("agent", {
		lines: [{ full: ["cwdMod"] }, { full: ["a"] }],
		modules: { cwdMod: { source: "session.cwd", color: "fg" }, a: lit("A", { color: "blue" }) },
	});
	const badSession = {
		...ctx,
		sessionManager: {
			getCwd: () => { throw new Error("getCwd boom"); },
			getSessionName: () => "s",
			getBranch: () => [],
		},
	};
	const badSessionLines = render(badSession, 30);
	assert.equal(badSessionLines[0], "");
	assert.equal(badSessionLines[1], fg(RGB.blue, "A"));
	const noManager = { ...ctx, sessionManager: undefined };
	const noManagerLines = render(noManager, 30);
	assert.equal(noManagerLines[0], "");
	assert.equal(noManagerLines[1], fg(RGB.blue, "A"));
});

// ─── H. timing lifecycle ─────────────────────────────────────────────────────
test("currentTaskTiming defaults and per-message ttft/tps/prefill/decode/averages", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	let now = 0;
	mod.setRenderClock(() => now);

	assert.deepEqual(mod.currentTaskTiming(), {
		elapsed: null,
		elapsedTotal: 0,
		ttft: null,
		tps: null,
		ttftAvg: null,
		tpsAvg: null,
		prefill: null,
		decode: null,
		measured: false,
	});

	// message 1: request at 1000, first delta at 3000 (ttft 2000), end at 6000, 300 tokens
	now = 1000;
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 3000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 6000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 300 } } });
	assert.deepEqual(mod.currentTaskTiming(), {
		elapsed: null,
		elapsedTotal: 0,
		ttft: 2000,
		tps: 100,
		ttftAvg: 2000,
		tpsAvg: 100,
		prefill: 2000,
		decode: 3000,
		measured: true,
	});

	// message 2: request at 10000, delta at 13000 (ttft 3000), end at 15000, 100 tokens -> 50 tok/s
	now = 10000;
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 13000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "reasoning_delta" } });
	now = 15000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 100 } } });
	const tt = mod.currentTaskTiming();
	assert.equal(tt.ttft, 3000);
	assert.equal(tt.tps, 50);
	assert.equal(tt.ttftAvg, 2500, "ttft avg is the mean of measured ttfts");
	assert.equal(tt.tpsAvg, 80, "tps avg is weighted Σtokens/Σms: 400 / 5s");
	assert.equal(tt.prefill, 5000);
	assert.equal(tt.decode, 5000);
	assert.equal(tt.measured, true);
});

test("only the first delta fixes the first-token time", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	let now = 20000;
	mod.setRenderClock(() => now);
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 21000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 25000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 26000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 100 } } });
	const tt = mod.currentTaskTiming();
	assert.equal(tt.ttft, 1000);
	assert.equal(tt.tps, 20);
	assert.equal(tt.decode, 5000);
});

test("buffering fallback: implausible tps switches to end-to-end request throughput", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	assert.equal(mod.MAX_PLAUSIBLE_TPS, 1000);
	let now = 0;
	mod.setRenderClock(() => now);
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 999;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 1000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 50 } } });
	const tt = mod.currentTaskTiming();
	assert.equal(tt.ttft, 999);
	assert.equal(tt.tps, 50, "50 tok over the 1 s end-to-end request window");
	assert.equal(tt.prefill, 999);
	assert.equal(tt.decode, 1, "decode falls back to requestMs - ttft");
	assert.equal(tt.measured, true);
});

test("assistant message_end without a delta leaves timing unmeasured", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	let now = 1000;
	mod.setRenderClock(() => now);
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 3000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 100 } } });
	const tt = mod.currentTaskTiming();
	assert.equal(tt.measured, false);
	assert.equal(tt.ttft, null);
	assert.equal(tt.tps, null);
	assert.equal(tt.prefill, null);
	assert.equal(tt.decode, null);
	assert.equal(tt.ttftAvg, null);
	assert.equal(tt.tpsAvg, null);
});

test("non-assistant message_end clears requestStart without updating timing; garbage events are safe", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	let now = 1000;
	mod.setRenderClock(() => now);
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 2000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 3000;
	mod.noteMessageEnd({ message: { role: "user" } });
	let tt = mod.currentTaskTiming();
	assert.equal(tt.measured, false);
	assert.equal(tt.ttft, null);
	assert.equal(tt.tps, null);

	// requestStart was cleared, so a later message_start has no start anchor
	now = 4000;
	mod.noteMessageStart();
	now = 5000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 6000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 10 } } });
	tt = mod.currentTaskTiming();
	assert.equal(tt.measured, false);
	assert.equal(tt.ttft, null);

	// malformed / null events must not throw
	const garbage: unknown[] = [
		null,
		undefined,
		{},
		"garbage",
		42,
		{ message: null },
		{ message: {} },
		{ message: { role: "assistant" } },
		{ message: { role: "assistant", usage: null } },
	];
	for (const event of garbage) {
		assert.doesNotThrow(() => mod.noteMessageEnd(event));
		assert.doesNotThrow(() => mod.noteMessageUpdate(event));
	}
	assert.equal(mod.currentTaskTiming().measured, false);
});

test("task elapsed/elapsedTotal accumulate across turns; breakdown only shows when measured", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	let now = 0;
	mod.setRenderClock(() => now);
	const ctx = makeCtx(h);
	const mods = {
		elapsed: { source: "task.elapsed", format: "hms", color: "yellow" },
		total: {
			source: "task.elapsedTotal",
			format: "hms",
			color: "yellow",
			breakdown: true,
			breakdownColor: "comment",
		},
	};

	// nothing yet: elapsed is unknown (dropped), elapsedTotal is 0s without a breakdown
	let lines = renderSources(h, ctx, mods);
	assert.equal(lines[0], "");
	assert.equal(lines[1], fg(RGB.yellow, "0s"));

	now = 0;
	mod.beginTurn();
	now = 5000;
	lines = renderSources(h, ctx, mods);
	assert.equal(lines[0], fg(RGB.yellow, "5s"));
	assert.equal(lines[1], fg(RGB.yellow, "5s"));

	// a measured message adds the prefill/decode breakdown (2s / 3s)
	now = 5000;
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 7000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 10000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 300 } } });
	lines = renderSources(h, ctx, mods);
	assert.equal(stripAnsi(lines[0]!), "10s");
	assert.equal(stripAnsi(lines[1]!), "10s(2s/3s)");
	assert.ok(
		lines[1]!.includes(`\x1b[38;2;${RGB.comment}m(2s/3s)\x1b[0m`),
		"breakdown color default (comment) not applied",
	);

	// finishTurn freezes elapsed and folds it into the session total
	mod.finishTurn();
	now = 25000;
	lines = renderSources(h, ctx, mods);
	assert.equal(stripAnsi(lines[0]!), "10s");
	assert.equal(stripAnsi(lines[1]!), "10s(2s/3s)");

	// second turn accumulates
	mod.beginTurn();
	now = 27000;
	lines = renderSources(h, ctx, mods);
	assert.equal(stripAnsi(lines[0]!), "2s");
	assert.equal(stripAnsi(lines[1]!), "12s(2s/3s)");
	mod.finishTurn();
	assert.equal(mod.currentTaskTiming().elapsed, 2000);
	assert.equal(mod.currentTaskTiming().elapsedTotal, 12000);
});

test("task.breakdown renders as its own item and is dropped before elapsed on overflow", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	let now = 0;
	mod.setRenderClock(() => now);
	const ctx = makeCtx(h);
	h.writeRender("agent", {
		lines: [{ full: ["elapsed", "breakdown"], sep: "" }],
		modules: {
			elapsed: { source: "task.elapsedTotal", format: "hms", color: "yellow", priority: 90 },
			breakdown: { source: "task.breakdown", color: "comment", priority: 20 },
		},
	});

	mod.beginTurn();
	now = 5000;
	// not measured yet: task.breakdown is null and drops out of the line
	let lines = render(ctx, 80);
	assert.equal(stripAnsi(lines[0]!).trimEnd(), "5s");

	// a measured message fills the breakdown parens
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 7000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 10000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 300 } } });
	lines = render(ctx, 80);
	assert.equal(stripAnsi(lines[0]!).trimEnd(), "10s(2s/3s)");
	assert.ok(lines[0]!.includes(`\x1b[38;2;${RGB.comment}m(2s/3s)\x1b[0m`), "breakdown color not applied");

	// overflow: the low-priority breakdown drops while elapsed survives
	lines = render(ctx, 4);
	assert.equal(stripAnsi(lines[0]!), "10s");

	// the inline `breakdown: true` flag on elapsedTotal still works
	mod.resetTiming();
});

test("resetTiming clears history, totals and task state but keeps render state/focus", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	let now = 0;
	mod.setRenderClock(() => now);
	mod.setRenderState("gen");
	mod.setRenderFocus(false);
	mod.beginTurn();
	now = 2000;
	mod.noteRequestStart();
	mod.noteMessageStart();
	now = 3000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 6000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 300 } } });
	mod.finishTurn();
	assert.equal(mod.currentTaskTiming().measured, true);

	mod.resetTiming();
	assert.deepEqual(mod.currentTaskTiming(), {
		elapsed: null,
		elapsedTotal: 0,
		ttft: null,
		tps: null,
		ttftAvg: null,
		tpsAvg: null,
		prefill: null,
		decode: null,
		measured: false,
	});
	assert.equal(mod.getRenderState(), "gen");
	assert.equal(mod.isRenderFocused(), false);
	// requestStart / msgStart / firstToken cleared: a stale requestStart can't leak in
	now = 10000;
	mod.noteMessageStart();
	now = 11000;
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	now = 12000;
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 10 } } });
	assert.equal(mod.currentTaskTiming().measured, false);
});

// ─── H. invalidation ─────────────────────────────────────────────────────────
test("invalidation fires on state changes and lifecycle events, not per-token hooks", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	let count = 0;
	const unsub = mod.subscribeRenderInvalidation(() => {
		count += 1;
	});
	t.after(unsub);

	// setRenderState / setRenderFocus notify only on change
	mod.setRenderState("gen");
	assert.equal(count, 1);
	mod.setRenderState("gen");
	assert.equal(count, 1);
	mod.setRenderState("done");
	assert.equal(count, 2);
	mod.setRenderFocus(false);
	assert.equal(count, 3);
	mod.setRenderFocus(false);
	assert.equal(count, 3);
	mod.setRenderFocus(true);
	assert.equal(count, 4);

	// requestStart / messageStart / messageUpdate are silent
	mod.noteRequestStart();
	mod.noteMessageStart();
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	assert.equal(count, 4);

	// noteMessageEnd always notifies (any message)
	mod.noteMessageEnd({ message: { role: "user" } });
	assert.equal(count, 5);
	mod.noteThinkingLevel();
	assert.equal(count, 6);
	mod.beginTurn();
	assert.equal(count, 7);
	mod.finishTurn();
	assert.equal(count, 8);
	mod.resetTiming();
	assert.equal(count, 9);

	// unsubscribe stops notifications
	unsub();
	mod.setRenderState("idle");
	mod.noteThinkingLevel();
	mod.resetTiming();
	assert.equal(count, 9);
});

test("a throwing listener does not break other listeners or the lifecycle", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	const calls: string[] = [];
	const unsubBad = mod.subscribeRenderInvalidation(() => {
		calls.push("bad");
		throw new Error("listener boom");
	});
	const unsubGood = mod.subscribeRenderInvalidation(() => {
		calls.push("good");
	});
	t.after(() => {
		unsubBad();
		unsubGood();
	});

	assert.doesNotThrow(() => mod.noteThinkingLevel());
	assert.deepEqual(calls, ["bad", "good"]);
	mod.setRenderState("gen");
	assert.deepEqual(calls, ["bad", "good", "bad", "good"]);
	assert.equal(mod.getRenderState(), "gen");
	assert.equal(mod.currentTaskTiming().measured, false);
});

test("elapsed ticker notifies every second during a turn and stops when the turn finishes", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	t.mock.timers.enable({ apis: ["setInterval"] });
	let ticks = 0;
	const unsub = mod.subscribeRenderInvalidation(() => {
		ticks += 1;
	});
	t.after(() => {
		unsub();
		mod.resetTiming();
	});

	mod.beginTurn();
	assert.equal(ticks, 1);
	t.mock.timers.tick(999);
	assert.equal(ticks, 1);
	t.mock.timers.tick(1);
	assert.equal(ticks, 2);
	t.mock.timers.tick(1000);
	assert.equal(ticks, 3);
	mod.finishTurn();
	assert.equal(ticks, 4);
	t.mock.timers.tick(5000);
	assert.equal(ticks, 4, "ticker still running after finishTurn");
});

test("the elapsed ticker interval is unref'd so it cannot hold the process open", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	createHarness(t);
	const original = globalThis.setInterval;
	const handles: unknown[] = [];
	globalThis.setInterval = ((fn: () => void, ms?: number, ...args: unknown[]) => {
		const handle = original(fn, ms, ...args);
		handles.push(handle);
		return handle;
	}) as typeof setInterval;
	t.after(() => {
		globalThis.setInterval = original;
		mod.resetTiming();
	});

	mod.beginTurn();
	assert.equal(handles.length, 1);
	const handle = handles[0] as { hasRef?: () => boolean };
	assert.equal(typeof handle.hasRef, "function");
	assert.equal(handle.hasRef?.(), false);
	mod.finishTurn();
});

test("a stale kernel from an older build is backfilled on reload (externalStatuses missing)", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const KEY = Symbol.for("pi-status.render.kernel.v1");
	const host = globalThis as unknown as Record<symbol, Record<string, unknown> | undefined>;
	const saved = host[KEY];
	t.after(() => {
		if (saved === undefined) delete host[KEY];
		else host[KEY] = saved;
	});

	// Simulate a kernel object created by an older build: no kernelVersion, no
	// externalStatuses / branchCache / branchWatchers, but existing listeners.
	const listeners = new Set<() => void>();
	const stale: Record<string, unknown> = host[KEY] ? { ...host[KEY] } : {};
	delete stale.kernelVersion;
	delete stale.externalStatuses;
	delete stale.branchCache;
	delete stale.branchWatchers;
	stale.renderListeners = listeners;
	host[KEY] = stale;

	let invalidations = 0;
	const unsub = mod.subscribeRenderInvalidation(() => {
		invalidations += 1;
	});
	try {
		mod.setExternalStatus("svc", "high");
		assert.equal(mod.getExternalStatuses().get("svc"), "high");
		assert.equal(host[KEY], stale, "kernel identity is preserved across the reload");
		assert.equal(host[KEY]!.renderListeners, listeners, "existing listeners survive");
		assert.equal(invalidations, 1);
		mod.setExternalStatus("svc", undefined);
		assert.equal(mod.getExternalStatuses().size, 0);
	} finally {
		unsub();
		mod.clearExternalStatuses();
	}
});


test("renderWebCard emits structured ANSI-free items and a bar model", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", {
		lines: [
			{ left: ["title", "badge"], right: ["model"] },
			{ full: ["ctx"] },
		],
		modules: {
			title: { source: "session.name", color: "yellow" },
			badge: { source: "ext-status", key: "svc", color: "blue" },
			model: { source: "model.id", color: "blue" },
			ctx: { source: "ctx.bar", cells: 4, color: "green" },
		},
	});
	mod.setExternalStatus("svc", "priority");
	const ctx = makeCtx(h, {
		sessionName: "My session",
		contextUsage: { tokens: 500, contextWindow: 1000, percent: 50 },
		model: { id: "auto", contextWindow: 1000 },
	});
	const card = mod.renderWebCard(ctx as never);
	assert.equal(card.version, 1);
	assert.equal(card.lines.length, 2);
	const first = card.lines[0];
	assert.ok(first);
	assert.deepEqual(
		first.left?.map((item) => [item.key, item.text, item.source]),
		[
			["title", "My session", "session.name"],
			["badge", "priority", "ext-status"],
		],
	);
	assert.equal(first.left?.[1]?.extKey, "svc");
	assert.equal(first.right?.[0]?.key, "model");
	assert.equal(first.right?.[0]?.text, "auto");
	const second = card.lines[1];
	const bar = second?.full?.[0];
	assert.ok(bar?.bar, "ctx.bar carries structured bar info");
	assert.equal(bar.bar.percent, 50);
	assert.equal(bar.bar.cells, 4);
	assert.equal(bar.text.includes("\x1b"), false);
	for (const line of card.lines) {
		for (const item of [...(line.left ?? []), ...(line.right ?? []), ...(line.full ?? [])]) {
			assert.equal(item.text.includes("\x1b"), false, item.text);
		}
	}
});


test("renderWebCard reports the kernel render state on the piState item", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", {
		lines: [{ left: ["piState", "title"] }],
		modules: {
			piState: {
				source: "state",
				valueMap: { idle: "i", gen: "g", waiting: "w", done: "d" },
				color: { map: { idle: "comment", gen: "cyan", waiting: "purple", done: "green" } },
			},
			title: { source: "session.name", color: "yellow" },
		},
	});
	const ctx = makeCtx(h, { sessionName: "My session" });
	for (const state of ["idle", "gen", "waiting", "done"] as const) {
		mod.setRenderState(state);
		const card = mod.renderWebCard(ctx as never);
		const item = card.lines[0]?.left?.[0];
		assert.equal(item?.source, "state");
		assert.equal(item?.state, state, "the item carries the kernel state its text was drawn from");
		assert.equal(mod.isWebCard(card), true, "the optional state field validates");
	}
	// Duration-style dedupe still holds: the field is an enum, never a clock value.
	mod.setRenderState("waiting");
	const first = mod.renderWebCard(ctx as never);
	const second = mod.renderWebCard(ctx as never);
	assert.deepEqual(first, second);
	// Other items stay untouched (no state key on a non-state module).
	assert.equal("state" in (first.lines[0]?.left?.[1] ?? {}), false);
	mod.setRenderState("idle");
});

test("renderWebCard omits clock-derived raw values so unchanged frames dedupe", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", {
		lines: [{ full: ["elapsed"] }],
		modules: {
			elapsed: { source: "task.elapsedTotal", format: "hms", color: "yellow" },
		},
	});
	let now = 10_000;
	mod.setRenderClock(() => now);
	mod.beginTurn();
	const ctx = makeCtx(h);
	const first = mod.renderWebCard(ctx as never);
	now = 10_400;
	const second = mod.renderWebCard(ctx as never);
	assert.equal(first.lines[0]?.full?.[0]?.text, "0s");
	assert.deepEqual(first, second);
	assert.equal(JSON.stringify(first), JSON.stringify(second));
});

// ─── P. ext-status sources: registration + the generic lead slot ─────────────
const EXTENSION_CONFIG = join(dirname(fileURLToPath(import.meta.url)), "config.json");

// The Nerd Font `nf-md-robot` glyph (U+F06A9) stands in for an arbitrary
// extension icon: one grapheme, one terminal cell (a Private Use codepoint,
// East Asian Width = Ambiguous, which `visibleWidth` counts as 1 like every
// other glyph in the shipped config). `"\u{F06A9}".length === 2` (surrogate
// pair), so a code-unit count would over-measure it; `[...s]` does not.
const TEST_GLYPH = "\u{F06A9}";
const TEST_SEG = `${TEST_GLYPH} alpha`;

test("ext-status: a registered source supplies glyph, color and priority to its module", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", {
		lines: [{ left: ["lead", "title"], sepLeft: " " }],
		// the module names nothing but the source and the key: the publisher owns
		// the presentation
		modules: {
			lead: { source: "ext-status", key: "ext-lead" },
			title: { source: "session.name", color: "yellow", priority: 30 },
		},
	});
	mod.registerExtStatusSource("ext-lead", { glyph: TEST_GLYPH, color: "orange", priority: 105 });
	assert.deepEqual(mod.getExtStatusSources().get("ext-lead"), {
		glyph: TEST_GLYPH,
		color: "orange",
		priority: 105,
	});
	// unpublished: nothing at all — no text, no spacer, byte-identical to a line
	// without the module
	const ctx = makeCtx(h, { sessionName: "sess" });
	assert.equal(render(ctx, 40)[0], render(ctx, 40, { lines: [{ left: ["title"], sepLeft: " " }] })[0]);
	assert.equal(stripAnsi(render(ctx, 40)[0]!).trimEnd(), "sess");

	// published: `<glyph> <value>` in the registered color
	mod.setExternalStatus("ext-lead", "alpha");
	const colored = render(ctx, 40)[0]!.trimEnd();
	assert.equal(colored, `${fg(RGB.orange, TEST_GLYPH)} ${fg(RGB.orange, "alpha")} ${fg(RGB.yellow, "sess")}`);
	assert.equal(stripAnsi(colored).trimEnd(), `${TEST_SEG} sess`);
	// one grapheme / one cell for the glyph, 7 for the segment: the clipping
	// engine measures the astral codepoint as a single column
	assert.equal([...TEST_GLYPH].length, 1);
	assert.equal(TEST_GLYPH.length, 2, "astral codepoint is a surrogate pair");
	assert.equal(visibleWidth(TEST_GLYPH), 1);
	assert.equal(visibleWidth(TEST_SEG), 7);
	const clipped = stripAnsi(render(ctx, 6)[0]!).trimEnd();
	assert.equal(clipped, `${TEST_GLYPH} alp…`);
	assert.equal(visibleWidth(clipped), 6);

	// clearing the status drops the segment again (no empty slot left behind)
	mod.setExternalStatus("ext-lead", undefined);
	assert.equal(stripAnsi(render(ctx, 40)[0]!).trimEnd(), "sess");
});

test("ext-status: a registered priority keeps the segment when the line overflows", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	const write = (titlePriority: number) => {
		h.writeRender("agent", {
			lines: [{ left: ["lead", "title"], sepLeft: " " }],
			// the module omits priority: the registration decides how it drops
			modules: {
				lead: { source: "ext-status", key: "ext-lead" },
				title: { source: "session.name", color: "yellow", priority: titlePriority },
			},
		});
	};
	mod.setExternalStatus("ext-lead", "alpha");
	const ctx = makeCtx(h, { sessionName: "a long session title" });
	// 105 (>= 90, never dropped) beats the title: at 12 columns the title goes
	// and the segment stays, glyph included
	write(30);
	mod.registerExtStatusSource("ext-lead", { glyph: TEST_GLYPH, color: "orange", priority: 105 });
	assert.equal(stripAnsi(render(ctx, 12)[0]!).trimEnd(), TEST_SEG);
	// a droppable registered priority (40) loses to a 105 title: the segment is
	// the one dropped, so the line is exactly what it is without the status
	const withStatus = stripAnsi(render(ctx, 12)[0]!).trimEnd();
	write(105);
	mod.registerExtStatusSource("ext-lead", { glyph: TEST_GLYPH, color: "orange", priority: 40 });
	const dropped = stripAnsi(render(ctx, 12)[0]!).trimEnd();
	mod.setExternalStatus("ext-lead", undefined);
	assert.equal(dropped, stripAnsi(render(ctx, 12)[0]!).trimEnd());
	assert.ok(withStatus !== dropped, `${withStatus} vs ${dropped}`);
});

test("ext-status: the module config wins over the registration", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	h.writeRender("agent", {
		lines: [{ full: ["lead"] }],
		modules: {
			lead: { source: "ext-status", key: "ext-lead", glyph: "*", color: "cyan", priority: 10 },
		},
	});
	mod.registerExtStatusSource("ext-lead", { glyph: TEST_GLYPH, color: "orange", priority: 105 });
	mod.setExternalStatus("ext-lead", "alpha");
	assert.equal(render(makeCtx(h, {}), 40)[0]!, `${fg(RGB.cyan, "*")} ${fg(RGB.cyan, "alpha")}`);
});

test("shipped config.json puts a generic ext-status slot before the title on line 0", { skip: noHooks }, (t) => {
	const mod = getRenderModule();
	const h = createHarness(t);
	const savedExtConfig = process.env.PI_STATUS_TEST_EXT_CONFIG;
	t.after(() => {
		if (savedExtConfig === undefined) delete process.env.PI_STATUS_TEST_EXT_CONFIG;
		else process.env.PI_STATUS_TEST_EXT_CONFIG = savedExtConfig;
	});
	// the shipped config, not the stub the harness points at
	process.env.PI_STATUS_TEST_EXT_CONFIG = EXTENSION_CONFIG;
	mod.resetRenderConfigCache();

	const shipped = getConfigModule().loadRenderConfig(makeCtx(h, {}) as never);
	const left = shipped.lines[0]!.left ?? [];
	assert.ok(left.includes("extLead"), `line 0 left: ${JSON.stringify(left)}`);
	assert.ok(left.indexOf("extLead") < left.indexOf("title"), `line 0 left: ${JSON.stringify(left)}`);
	const lead = shipped.modules.extLead;
	assert.equal(lead?.source, "ext-status");
	assert.equal(lead?.key, mod.LEAD_STATUS_KEY);
	assert.equal(lead?.lead, true, "the slot is marked lead for web cards");
	// the slot carries no presentation of its own: whatever an extension
	// registers for the key is what shows up
	assert.equal(lead?.glyph, undefined);
	assert.equal(lead?.color, undefined);
	assert.equal(lead?.priority, undefined);

	mod.registerExtStatusSource(mod.LEAD_STATUS_KEY, { glyph: TEST_GLYPH, color: "orange", priority: 105 });
	const ctx = makeCtx(h, { sessionName: "sess" });
	// nothing published -> line 0 shows the title and no trace of the slot
	const plainLine0 = stripAnsi(render(ctx, 80)[0]!);
	assert.ok(!plainLine0.includes(TEST_GLYPH), plainLine0);
	assert.ok(plainLine0.includes("sess"), plainLine0);
	mod.setExternalStatus(mod.LEAD_STATUS_KEY, "alpha");
	const line0 = stripAnsi(render(ctx, 80)[0]!);
	assert.ok(line0.includes(TEST_SEG), line0);
	assert.ok(line0.indexOf(TEST_SEG) < line0.indexOf("sess"), line0);
	// the glyph comes from the registration, not from the module config
	assert.ok(!plainLine0.includes("alpha"), plainLine0);

	// web card: the same segment, no Nerd Font glyph, flagged as the lead chip;
	// and it disappears entirely when nothing is published
	const card = mod.renderWebCard(ctx as never);
	const item = card.lines[0]?.left?.find((entry) => entry.key === "extLead");
	assert.equal(item?.text, "alpha");
	assert.equal(item?.source, "ext-status");
	assert.equal(item?.extKey, mod.LEAD_STATUS_KEY);
	assert.equal(item?.lead, true);
	assert.equal(mod.isWebCard(card), true, "the lead flag validates as part of the card model");
	assert.ok(!JSON.stringify(card).includes(TEST_GLYPH));
	const repoCard = (mod.setExternalStatus(mod.LEAD_STATUS_KEY, undefined), mod.renderWebCard(ctx as never));
	assert.ok(!repoCard.lines.some((l) => (l.left ?? []).some((entry) => entry.key === "extLead")));
});
