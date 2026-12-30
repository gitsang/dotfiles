import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { ModuleConfig, RenderConfigSources } from "./config-render.ts";

// config-render.ts value-imports the pi host package (CONFIG_DIR_NAME,
// getAgentDir); ExtensionContext is type-only and erased before resolution.
// Map the host package to a data-URL stub so the module imports under plain
// `node --test`.
const CODING_AGENT_STUB = [
	"export const CONFIG_DIR_NAME = \".pi\";",
	"export function getAgentDir() {",
	"\treturn process.env.PI_STATUS_TEST_AGENT_DIR ?? \"/nonexistent-pi-agent-dir\";",
	"}",
	"export function buildSessionContext() {",
	"\treturn { messages: [] };",
	"}",
	"export function estimateTokens() {",
	"\treturn 0;",
	"}",
	"",
].join("\n");
const CODING_AGENT_URL = "data:text/javascript," + encodeURIComponent(CODING_AGENT_STUB);
const hooksAvailable = typeof registerHooks === "function";

type ConfigRenderModule = typeof import("./config-render.ts");

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

let cr: ConfigRenderModule | undefined;

if (hooksAvailable) {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "@earendil-works/pi-coding-agent") {
				return { url: CODING_AGENT_URL, shortCircuit: true };
			}
			return nextResolve(specifier, context);
		},
	});
	// Dynamic import: static imports hoist above registerHooks().
	cr = (await import("./config-render.ts")) as ConfigRenderModule;
}

const noHooks = hooksAvailable ? false : "node:module registerHooks unavailable";

function getModule(): ConfigRenderModule {
	if (!cr) throw new Error("config-render.ts was not loaded");
	return cr;
}

// ─── helpers ─────────────────────────────────────────────────────────────────
function lit(text: string): ModuleConfig {
	return { source: "literal", text };
}

function writeJson(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value)}\n`, "utf8");
}

interface Harness {
	root: string;
	agentDir: string;
	cwd: string;
	otherCwd: string;
	globalPath: string;
	extConfigPath: string;
	projectPath: string;
	sources(projectPath?: string | null): RenderConfigSources;
	ctx(options?: { cwd?: string; trusted?: boolean }): unknown;
	writeGlobal(content: unknown): void;
	writeProject(content: unknown): void;
}

function createHarness(t: { after(fn: () => void): void }): Harness {
	const savedAgentDir = process.env.PI_STATUS_TEST_AGENT_DIR;
	const savedExtConfig = process.env.PI_STATUS_TEST_EXT_CONFIG;
	const root = mkdtempSync(join(tmpdir(), "pi-status-config-render-"));
	const agentDir = join(root, "agent");
	const cwd = join(root, "work");
	const otherCwd = join(root, "work2");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	mkdirSync(otherCwd, { recursive: true });
	process.env.PI_STATUS_TEST_AGENT_DIR = agentDir;
	const extConfigPath = join(root, "ext", "config.json");
	process.env.PI_STATUS_TEST_EXT_CONFIG = extConfigPath;
	const globalPath = join(agentDir, "pi-status.json");
	const projectPath = join(cwd, ".pi", "pi-status.json");
	t.after(() => {
		try {
			getModule().resetRenderConfigCache();
		} catch { /* ignore */ }
		rmSync(root, { recursive: true, force: true });
		if (savedAgentDir === undefined) delete process.env.PI_STATUS_TEST_AGENT_DIR;
		else process.env.PI_STATUS_TEST_AGENT_DIR = savedAgentDir;
		if (savedExtConfig === undefined) delete process.env.PI_STATUS_TEST_EXT_CONFIG;
		else process.env.PI_STATUS_TEST_EXT_CONFIG = savedExtConfig;
	});
	return {
		root,
		agentDir,
		cwd,
		otherCwd,
		globalPath,
		extConfigPath,
		projectPath,
		sources(project = projectPath) {
			return { globalPath, extensionPath: extConfigPath, projectPath: project };
		},
		ctx(options = {}) {
			const trusted = options.trusted ?? true;
			return {
				cwd: options.cwd ?? cwd,
				isProjectTrusted: () => trusted,
			};
		},
		writeGlobal(content) {
			writeJson(globalPath, content);
		},
		writeProject(content) {
			writeJson(projectPath, content);
		},
	};
}

// ─── defaults ────────────────────────────────────────────────────────────────
test("DEFAULT_RENDER_CONFIG is the 4-line footer with the default module set", { skip: noHooks }, () => {
	const mod = getModule();
	const cfg = mod.DEFAULT_RENDER_CONFIG;
	assert.equal(cfg.lines.length, 4);
	assert.deepEqual(cfg.lines[0], { left: ["cwd"], right: ["branch"], sepLeft: " ", sepRight: " " });
	assert.deepEqual(cfg.lines[1], {
		left: ["title"],
		right: ["model", "thinking", "stier"],
		sepLeft: " ",
		sepRight: "  ",
	});
	assert.deepEqual(cfg.lines[2], {
		left: ["tokIn", "tokOut", "cacheR", "cacheW", "cacheHit", "cost"],
		right: ["ctxLabel", "ctxBar", "ctxPct", "ctxNums"],
		sepLeft: "  ",
		sepRight: " ",
		groupSep: " │ ",
	});
	assert.deepEqual(cfg.lines[3], { full: ["elapsed", "ttft", "ttftAvg", "tps", "tpsAvg"], sep: "  " });
	const expectedKeys = [
		"cwd", "title", "branch", "model", "thinking", "stier",
		"tokIn", "tokOut", "cacheR", "cacheW", "cacheHit", "cost", "elapsed",
		"ctxLabel", "ctxBar", "ctxPct", "ctxNums",
		"ttft", "ttftAvg", "tps", "tpsAvg",
	];
	assert.deepEqual(Object.keys(cfg.modules).sort(), [...expectedKeys].sort());
	assert.deepEqual(cfg.focus, { enabled: false, dimUnfocused: false, unfocusedColor: "comment" });
	// state / focus modules are opt-in user config, never built-in defaults
	assert.equal("state" in cfg.modules, false);
	assert.equal("focus" in cfg.modules, false);
	assert.deepEqual(cfg.modules.cwd, { source: "session.cwd", color: "fg", truncate: "start", priority: 100 });
	assert.equal(cfg.modules.ctxPct?.source, "ctx.percent");
	assert.equal(cfg.modules.stier?.key, "service-tier");
});

test("DEFAULT_RENDER_RAW carries no lines/modules/focus mutation from resolution", { skip: noHooks }, () => {
	const mod = getModule();
	const snapshot = structuredClone(mod.DEFAULT_RENDER_RAW);
	mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, [
		{ lines: [{ full: ["x"] }], modules: { x: lit("X") }, focus: { enabled: true, dimUnfocused: true } },
	]);
	assert.deepEqual(mod.DEFAULT_RENDER_RAW, snapshot);
	assert.deepEqual(mod.DEFAULT_RENDER_CONFIG.lines.length, 4);
	assert.equal(mod.DEFAULT_RENDER_CONFIG.modules.x, undefined);
});

// ─── layer resolution ────────────────────────────────────────────────────────
test("resolveRenderConfigFromLayers with no layers returns a fresh copy of the defaults", { skip: noHooks }, () => {
	const mod = getModule();
	const cfg = mod.DEFAULT_RENDER_CONFIG;
	for (const layers of [[], [null], [undefined], [null, undefined], [{}]]) {
		const out = mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, layers);
		assert.deepEqual(out, cfg);
		assert.notEqual(out, cfg);
		assert.notEqual(out, mod.DEFAULT_RENDER_RAW);
		assert.notEqual(out.lines, cfg.lines);
		assert.notEqual(out.modules, cfg.modules);
		assert.notEqual(out.focus, cfg.focus);
	}
});

test("resolveRenderConfigFromLayers replaces lines wholesale and merges modules per key", { skip: noHooks }, () => {
	const mod = getModule();
	const out = mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, [
		{ modules: { m1: lit("M1"), m2: lit("M2") } },
		{
			lines: [{ full: ["m1"] }],
			modules: { m2: lit("M2b"), m3: lit("M3") },
		},
		{ lines: [{ full: ["m3"] }] },
	]);
	assert.deepEqual(out.lines, [{ full: ["m3"] }]);
	assert.equal(out.modules.m1?.text, "M1");
	assert.equal(out.modules.m2?.text, "M2b");
	assert.equal(out.modules.m3?.text, "M3");
	assert.deepEqual(out.modules.cwd, mod.DEFAULT_RENDER_CONFIG.modules.cwd);

	// A later layer without `lines` leaves the earlier lines in place.
	const kept = mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, [
		{ lines: [{ full: ["m1"] }] },
		{ modules: { m1: lit("M1") } },
	]);
	assert.deepEqual(kept.lines, [{ full: ["m1"] }]);
});

test("resolveRenderConfigFromLayers replaces a module object shallowly (no per-field merge)", { skip: noHooks }, () => {
	const mod = getModule();
	const out = mod.resolveRenderConfigFromLayers(
		{ modules: { a: { source: "literal", text: "A", color: "red", glyph: "G" } } },
		[{ modules: { a: { source: "literal", text: "A2" } } }],
	);
	assert.deepEqual(out.modules.a, { source: "literal", text: "A2" });
});

test("resolveRenderConfigFromLayers merges partial focus across layers", { skip: noHooks }, () => {
	const mod = getModule();
	const out = mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, [
		{ focus: { enabled: true, unfocusedColor: "red" } },
		{ focus: { dimUnfocused: true } },
	]);
	assert.deepEqual(out.focus, { enabled: true, dimUnfocused: true, unfocusedColor: "red" });
});

test("resolveRenderConfigFromLayers normalizes invalid focus values", { skip: noHooks }, () => {
	const mod = getModule();
	const out = mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, [
		{
			focus: {
				enabled: "yes" as unknown as boolean,
				unfocusedColor: 42 as unknown as string,
				dimUnfocused: "x" as unknown as boolean,
			},
		},
	]);
	assert.deepEqual(out.focus, { enabled: false, dimUnfocused: true, unfocusedColor: "comment" });
	const falsy = mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, [
		{ focus: { enabled: 1 as unknown as boolean, dimUnfocused: 0 as unknown as boolean } },
	]);
	assert.deepEqual(falsy.focus, { enabled: false, dimUnfocused: false, unfocusedColor: "comment" });
});

test("resolveRenderConfigFromLayers ignores non-object layer fields", { skip: noHooks }, () => {
	const mod = getModule();
	const out = mod.resolveRenderConfigFromLayers(mod.DEFAULT_RENDER_RAW, [
		{ modules: { keep: lit("KEEP") }, focus: { enabled: true } },
		{
			lines: "x" as unknown as [],
			modules: [] as unknown as Record<string, ModuleConfig>,
			focus: "x" as unknown as Record<string, never>,
		},
	]);
	assert.deepEqual(out.lines, mod.DEFAULT_RENDER_CONFIG.lines);
	assert.equal(out.modules.keep?.text, "KEEP");
	assert.deepEqual(out.modules.cwd, mod.DEFAULT_RENDER_CONFIG.modules.cwd);
	assert.equal(out.modules.lines, undefined);
	assert.deepEqual(out.focus, { enabled: true, dimUnfocused: false, unfocusedColor: "comment" });
});

test("resolveRenderConfigFromLayers with an empty base falls back to default lines and empty modules", { skip: noHooks }, () => {
	const mod = getModule();
	const empty = mod.resolveRenderConfigFromLayers({}, [null, undefined]);
	assert.equal(empty.lines.length, 4);
	assert.deepEqual(empty.lines, mod.DEFAULT_RENDER_CONFIG.lines);
	assert.deepEqual(empty.modules, {});
	assert.deepEqual(empty.focus, { enabled: false, dimUnfocused: false, unfocusedColor: "comment" });
});

test("mergeRenderRaw never mutates its inputs and ignores non-object override fields", { skip: noHooks }, () => {
	const mod = getModule();
	const base = {
		lines: [{ full: ["a"] }],
		modules: { a: lit("A") },
		focus: { enabled: true },
	};
	const over = {
		lines: [{ full: ["b"] }],
		modules: { b: lit("B") },
		focus: { dimUnfocused: true },
	};
	const baseSnap = structuredClone(base);
	const overSnap = structuredClone(over);
	const merged = mod.mergeRenderRaw(base, over);
	assert.deepEqual(base, baseSnap);
	assert.deepEqual(over, overSnap);
	assert.deepEqual(merged.lines, over.lines);
	assert.deepEqual(Object.keys(merged.modules ?? {}), ["a", "b"]);
	assert.deepEqual(merged.focus, { enabled: true, dimUnfocused: true });

	const kept = mod.mergeRenderRaw(base, { modules: { c: lit("C") } });
	assert.deepEqual(kept.lines, base.lines);
	assert.deepEqual(Object.keys(kept.modules ?? {}), ["a", "c"]);
	assert.deepEqual(kept.focus, { enabled: true });

	const guarded = mod.mergeRenderRaw(base, {
		lines: "x" as unknown as [],
		modules: [] as unknown as Record<string, ModuleConfig>,
		focus: "x" as unknown as Record<string, never>,
	});
	assert.deepEqual(guarded.lines, base.lines);
	assert.deepEqual(Object.keys(guarded.modules ?? {}), ["a"]);
	assert.deepEqual(guarded.focus, { enabled: true });

	assert.deepEqual(base, baseSnap);
	assert.deepEqual(over, overSnap);
	const nil = mod.mergeRenderRaw(base, null);
	assert.deepEqual(nil.lines, base.lines);
	assert.deepEqual(Object.keys(nil.modules ?? {}), ["a"]);
	const undef = mod.mergeRenderRaw(base, undefined);
	assert.deepEqual(undef.lines, base.lines);
});

// ─── section extraction + file reading ───────────────────────────────────────
test("extractRenderSection pulls only object render sections", { skip: noHooks }, () => {
	const mod = getModule();
	const section = { lines: [{ full: ["a"] }], modules: { a: lit("A") } };
	assert.deepEqual(mod.extractRenderSection({ render: section }), section);
	assert.deepEqual(mod.extractRenderSection({ enabled: true, render: section, store: {} }), section);
	assert.equal(mod.extractRenderSection({ enabled: true, store: {}, tmux: {}, statusline: {} }), null);
	assert.equal(mod.extractRenderSection({ render: null }), null);
	assert.equal(mod.extractRenderSection({ render: [] }), null);
	assert.equal(mod.extractRenderSection({ render: "x" }), null);
	assert.equal(mod.extractRenderSection({ render: 42 }), null);
	assert.equal(mod.extractRenderSection([]), null);
	assert.equal(mod.extractRenderSection("x"), null);
	assert.equal(mod.extractRenderSection(null), null);
	assert.equal(mod.extractRenderSection(undefined), null);
	assert.equal(mod.extractRenderSection(42), null);
});

test("readRenderSection ignores missing files, malformed JSON and render-less configs", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const good = join(h.root, "good.json");
	writeJson(good, { enabled: true, render: { modules: { a: lit("A") } } });
	assert.deepEqual(mod.readRenderSection(good), { modules: { a: lit("A") } });

	const noRender = join(h.root, "no-render.json");
	writeJson(noRender, { enabled: true, store: {}, tmux: { enabled: true }, statusline: { enabled: true } });
	assert.equal(mod.readRenderSection(noRender), null);

	const malformed = join(h.root, "bad.json");
	writeFileSync(malformed, "{ not json", "utf8");
	assert.equal(mod.readRenderSection(malformed), null);

	const arrayFile = join(h.root, "array.json");
	writeFileSync(arrayFile, "[1, 2, 3]", "utf8");
	assert.equal(mod.readRenderSection(arrayFile), null);

	assert.equal(mod.readRenderSection(join(h.root, "missing.json")), null);
});

// ─── config sources ──────────────────────────────────────────────────────────
test("renderConfigSources resolves global, extension and project paths", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const trusted = mod.renderConfigSources(h.ctx({ trusted: true }) as never);
	assert.equal(trusted.globalPath, join(h.agentDir, "pi-status.json"));
	assert.equal(trusted.extensionPath, h.extConfigPath);
	// Without the test override the shipped extension config is used.
	delete process.env.PI_STATUS_TEST_EXT_CONFIG;
	const shipped = mod.renderConfigSources(h.ctx({ trusted: true }) as never);
	assert.equal(shipped.extensionPath, join(EXT_DIR, "config.json"));
	assert.ok(shipped.extensionPath.endsWith(join("pi-status", "config.json")));
	assert.equal(trusted.projectPath, join(h.cwd, ".pi", "pi-status.json"));

	const untrusted = mod.renderConfigSources(h.ctx({ trusted: false }) as never);
	assert.equal(untrusted.projectPath, null);

	const throwing = mod.renderConfigSources({
		cwd: h.cwd,
		isProjectTrusted() {
			throw new Error("boom");
		},
	} as never);
	assert.equal(throwing.projectPath, null);

	const missing = mod.renderConfigSources({ cwd: h.cwd } as never);
	assert.equal(missing.projectPath, null);
});

// ─── file layering end to end ────────────────────────────────────────────────
test("loadRenderConfigFromSources with all layers absent returns the defaults", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const out = mod.loadRenderConfigFromSources(h.sources() as never);
	assert.deepEqual(out, mod.DEFAULT_RENDER_CONFIG);
	assert.notEqual(out, mod.DEFAULT_RENDER_CONFIG);
});

test("loadRenderConfigFromSources layers global -> extension -> trusted project", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const sources = h.sources() as never;

	// global only
	h.writeGlobal({ render: { modules: { gonly: lit("G"), shared: lit("G") } } });
	const global = mod.loadRenderConfigFromSources(sources);
	assert.equal(global.modules.gonly?.text, "G");
	assert.equal(global.modules.shared?.text, "G");
	assert.deepEqual(global.lines, mod.DEFAULT_RENDER_CONFIG.lines);

	// extension overrides global per key, keeps global-only modules
	writeJson(h.extConfigPath, { render: { modules: { shared: lit("E"), eonly: lit("E") } } });
	const ext = mod.loadRenderConfigFromSources(sources);
	assert.equal(ext.modules.shared?.text, "E");
	assert.equal(ext.modules.eonly?.text, "E");
	assert.equal(ext.modules.gonly?.text, "G");
	assert.deepEqual(ext.lines, mod.DEFAULT_RENDER_CONFIG.lines);

	// trusted project overrides the extension (lines + modules)
	h.writeProject({ render: { lines: [{ full: ["eonly"] }], modules: { ponly: lit("P") } } });
	const trusted = mod.loadRenderConfigFromSources(sources);
	assert.deepEqual(trusted.lines, [{ full: ["eonly"] }]);
	assert.equal(trusted.modules.ponly?.text, "P");
	assert.equal(trusted.modules.shared?.text, "E");
	assert.equal(trusted.modules.gonly?.text, "G");

	// projectPath null ignores the project file on disk
	const noProject = mod.loadRenderConfigFromSources(h.sources(null) as never);
	assert.deepEqual(noProject.lines, mod.DEFAULT_RENDER_CONFIG.lines);
	assert.equal(noProject.modules.ponly, undefined);
	assert.equal(noProject.modules.shared?.text, "E");
});

test("loadRenderConfigFromSources ignores non-render pi-status keys and malformed files", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const sources = h.sources() as never;

	// pi-status.json carrying only pi-status's own keys contributes nothing
	h.writeGlobal({ enabled: true, store: { directory: "" }, tmux: { enabled: true }, statusline: { enabled: true, key: "pi-status" } });
	assert.deepEqual(mod.loadRenderConfigFromSources(sources), mod.DEFAULT_RENDER_CONFIG);

	// malformed global file is skipped, the extension layer still applies
	writeFileSync(h.globalPath, "{ not json", "utf8");
	writeJson(h.extConfigPath, { render: { modules: { eonly: lit("E") } } });
	const ext = mod.loadRenderConfigFromSources(sources);
	assert.equal(ext.modules.eonly?.text, "E");

	// malformed project file is skipped, extension still applies
	h.writeGlobal({ render: { modules: { gonly: lit("G") } } });
	mkdirSync(dirname(h.projectPath), { recursive: true });
	writeFileSync(h.projectPath, "[1,2,3]", "utf8");
	const fallback = mod.loadRenderConfigFromSources(sources);
	assert.equal(fallback.modules.gonly?.text, "G");
	assert.equal(fallback.modules.eonly?.text, "E");
});

test("loadRenderConfigFromSources lets the last layer that defines lines win", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const sources = h.sources() as never;
	h.writeGlobal({ render: { lines: [{ full: ["g"] }] } });
	writeJson(h.extConfigPath, { render: { lines: [{ full: ["e"] }] } });
	h.writeProject({ render: { lines: [{ full: ["p"] }] } });
	assert.deepEqual(mod.loadRenderConfigFromSources(sources).lines, [{ full: ["p"] }]);
	assert.deepEqual(mod.loadRenderConfigFromSources(h.sources(null) as never).lines, [{ full: ["e"] }]);

	// the extension layer omitting lines falls back to the global lines
	writeJson(h.extConfigPath, { render: { modules: { eonly: lit("E") } } });
	assert.deepEqual(mod.loadRenderConfigFromSources(h.sources(null) as never).lines, [{ full: ["g"] }]);
});

// ─── cached loader ───────────────────────────────────────────────────────────
test("loadRenderConfig caches per path signature and reloads after a file change", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	mod.resetRenderConfigCache();
	const ctx = h.ctx({ trusted: true }) as never;

	const absent1 = mod.loadRenderConfig(ctx);
	assert.deepEqual(absent1, mod.DEFAULT_RENDER_CONFIG);
	const absent2 = mod.loadRenderConfig(ctx);
	assert.equal(absent2, absent1, "untouched files return the cached object");

	h.writeGlobal({ render: { modules: { x: lit("X") } } });
	const first = mod.loadRenderConfig(ctx);
	assert.notEqual(first, absent1);
	assert.equal(first.modules.x?.text, "X");
	assert.equal(mod.loadRenderConfig(ctx), first);

	// Rewrite with a different size (mtime-safe even within one mtime tick).
	h.writeGlobal({ render: { modules: { x: lit("XXXXXXXXXX") } } });
	const second = mod.loadRenderConfig(ctx);
	assert.notEqual(second, first);
	assert.equal(second.modules.x?.text, "XXXXXXXXXX");
	assert.equal(mod.loadRenderConfig(ctx), second);

	// Removing the file falls back to the defaults again.
	rmSync(h.globalPath, { force: true });
	const removed = mod.loadRenderConfig(ctx);
	assert.notEqual(removed, second);
	assert.deepEqual(removed, mod.DEFAULT_RENDER_CONFIG);
});

test("loadRenderConfig keys on cwd and trust, and resetRenderConfigCache forces a reload", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	mod.resetRenderConfigCache();
	h.writeGlobal({ render: { modules: { gonly: lit("G") } } });
	h.writeProject({ render: { lines: [{ full: ["p"] }], modules: { ponly: lit("P") } } });

	const untrusted = mod.loadRenderConfig(h.ctx({ trusted: false }) as never);
	assert.deepEqual(untrusted.lines, mod.DEFAULT_RENDER_CONFIG.lines);
	assert.equal(untrusted.modules.ponly, undefined);
	assert.equal(untrusted.modules.gonly?.text, "G");

	// Toggling trust changes the key -> new resolved config.
	const trusted = mod.loadRenderConfig(h.ctx({ trusted: true }) as never);
	assert.notEqual(trusted, untrusted);
	assert.deepEqual(trusted.lines, [{ full: ["p"] }]);
	assert.equal(trusted.modules.ponly?.text, "P");

	// A different cwd has a different project path -> its own config.
	const other = mod.loadRenderConfig(h.ctx({ trusted: true, cwd: h.otherCwd }) as never);
	assert.notEqual(other, trusted);
	assert.deepEqual(other.lines, mod.DEFAULT_RENDER_CONFIG.lines);
	assert.equal(other.modules.ponly, undefined);

	// Reset drops the cache; the next call resolves a fresh (equal) config.
	mod.resetRenderConfigCache();
	const fresh = mod.loadRenderConfig(h.ctx({ trusted: true }) as never);
	assert.notEqual(fresh, trusted);
	assert.deepEqual(fresh, trusted);
	assert.equal(mod.loadRenderConfig(h.ctx({ trusted: true }) as never), fresh);
});

test("the shipped pi-status/config.json gives piState a `waiting` entry with 2-column frames", () => {
	// The waiting derivation is useless without a valueMap entry: an unmapped
	// raw value renders the literal string "waiting". These assertions pin the
	// shipped defaults so a config edit cannot silently drop it.
	const shipped = JSON.parse(
		readFileSync(join(EXT_DIR, "config.json"), "utf8"),
	) as { render: { modules: { piState: { valueMap: Record<string, unknown>; color: { map: Record<string, string> } } } } };
	const piState = shipped.render.modules.piState;
	const frames = piState.valueMap.waiting;
	assert.ok(Array.isArray(frames), "valueMap.waiting must be an array of animation frames");
	const waiting = frames as string[];
	assert.equal(waiting.length, 8, "an 8-frame, 100 ms/frame single-dot spinner (0.8 s period)");
	assert.equal(piState.color.map.waiting, "purple", "purple (157;124;216) — the only palette purple that passes both themes");

	const gen = piState.valueMap.gen as string[];
	// Every frame is one braille glyph + one space (2 columns, like idle/done), so
	// switching between idle, waiting and done never shifts the status line.
	for (const frame of waiting) {
		assert.equal([...frame].length, 2, `frame ${JSON.stringify(frame)} must be glyph + space`);
		assert.equal(frame[1], " ");
		assert.equal([...(frame[0] ?? "")].length, 1, "one grapheme per frame");
		assert.match(frame[0] ?? "", /^[\u2800-\u28ff]$/, "frames stay in the braille block (Neutral width)");
	}
	assert.deepEqual([...new Set(waiting)].sort(), [...waiting].sort(), "waiting frames are unique");
	assert.equal(waiting.some((frame) => gen.includes(frame)), false, "waiting never shares a frame with gen");
	assert.equal(waiting.some((frame) => gen.includes(frame.trim())), false, "nor with a bare gen glyph");
});
