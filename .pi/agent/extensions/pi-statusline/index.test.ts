import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import type { RawConfig, StatuslineConfig } from "./index.ts";

// index.ts value-imports the pi host packages; map them to data-URL stubs so
// it imports under plain `node --test`. Type-only imports
// (ExtensionAPI/ExtensionContext) are erased before resolution.
const CODING_AGENT_STUB = [
	"export const CONFIG_DIR_NAME = \".pi\";",
	"export function getAgentDir() {",
	"\treturn process.env.PI_STATUSLINE_TEST_AGENT_DIR ?? \"/nonexistent-pi-agent-dir\";",
	"}",
	"export function buildSessionContext() {",
	"\treturn { messages: [] };",
	"}",
	"export function estimateTokens() {",
	"\treturn 0;",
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

type IndexModule = typeof import("./index.ts");
type ExtensionFactory = (pi: unknown) => void;

let indexModule: IndexModule | undefined;
let extension: ExtensionFactory | undefined;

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
	indexModule = (await import("./index.ts")) as IndexModule;
	extension = indexModule.default;
}

const noHooks = hooksAvailable ? false : "node:module registerHooks unavailable";

function getModule(): IndexModule {
	if (!indexModule) throw new Error("index.ts was not loaded");
	return indexModule;
}

function getExtension(): ExtensionFactory {
	if (!extension) throw new Error("index.ts was not loaded");
	return extension;
}

// ─── fake pi host ────────────────────────────────────────────────────────────
interface Emitted {
	event: string;
	data: unknown;
}

interface FakeEvents {
	emits: Emitted[];
	on(event: string, handler: (data: unknown) => void): () => void;
	emit(event: string, data: unknown): void;
	listenerCount(event: string): number;
	keys(): string[];
}

interface LifecycleHandler {
	(event: unknown, ctx: unknown): unknown;
}

interface CommandDef {
	description: string;
	handler: (args: string, ctx: unknown) => Promise<void> | void;
}

interface FakePi {
	events: FakeEvents;
	on(name: string, handler: LifecycleHandler): () => void;
	registerCommand(name: string, def: CommandDef): void;
	emitLifecycle(name: string, event: unknown, ctx: unknown): void;
	runCommand(args: string, ctx: unknown, name?: string): Promise<void>;
}

interface FakeFooterData {
	getGitBranch(): string | null;
	getExtensionStatuses(): Map<string, string>;
	onBranchChange(cb: () => void): () => void;
}

interface FooterComponent {
	dispose(): void;
	invalidate(): void;
	render(width: number): string[];
}

type FooterFactory = (tui: unknown, theme: unknown, footerData: unknown) => FooterComponent;

interface FakeCtx {
	mode: string;
	cwd: string;
	sessionManager: {
		getBranch(): unknown[];
		getCwd(): string;
		getSessionName(): string;
	};
	getContextUsage(): unknown;
	model: { id: string; contextWindow: number };
	isProjectTrusted(): boolean;
	ui: {
		notify(message: string, level?: string): void;
		setFooter(factory: unknown): void;
	};
}

interface FakeCtxOptions {
	mode?: string;
	cwd?: string;
	sessionName?: string;
	projectTrusted?: boolean;
}

interface FakeCtxHandle {
	ctx: FakeCtx;
	notifications: Array<{ message: string; level: string }>;
	footerData: FakeFooterData;
	setTrusted(value: boolean): void;
	footerFactory(): FooterFactory | null;
	installFooter(footerData?: FakeFooterData): FooterComponent | null;
}

function createFakeEvents(): FakeEvents {
	const listeners = new Map<string, Set<(data: unknown) => void>>();
	const emits: Emitted[] = [];
	return {
		emits,
		on(event, handler) {
			let set = listeners.get(event);
			if (!set) {
				set = new Set();
				listeners.set(event, set);
			}
			const target = set;
			target.add(handler);
			return () => {
				target.delete(handler);
				if (target.size === 0) listeners.delete(event);
			};
		},
		emit(event, data) {
			emits.push({ event, data });
			const set = listeners.get(event);
			if (!set) return;
			for (const handler of [...set]) handler(data);
		},
		listenerCount(event) {
			return listeners.get(event)?.size ?? 0;
		},
		keys() {
			return [...listeners.keys()];
		},
	};
}

function createFakePi(): FakePi {
	const events = createFakeEvents();
	const lifecycle = new Map<string, LifecycleHandler[]>();
	const commands = new Map<string, CommandDef>();
	return {
		events,
		on(name, handler) {
			const list = lifecycle.get(name) ?? [];
			list.push(handler);
			lifecycle.set(name, list);
			return () => {
				const current = lifecycle.get(name);
				if (!current) return;
				const index = current.indexOf(handler);
				if (index >= 0) current.splice(index, 1);
			};
		},
		registerCommand(name, def) {
			commands.set(name, def);
		},
		emitLifecycle(name, event, ctx) {
			for (const handler of [...(lifecycle.get(name) ?? [])]) handler(event, ctx);
		},
		async runCommand(args, ctx, name = "statusline") {
			const def = commands.get(name);
			if (!def) throw new Error(`command not registered: ${name}`);
			await def.handler(args, ctx);
		},
	};
}

function createFakeCtx(options: FakeCtxOptions = {}): FakeCtxHandle {
	const notifications: Array<{ message: string; level: string }> = [];
	const cwd = options.cwd ?? process.cwd();
	const sessionName = options.sessionName ?? "test-session";
	let trusted = options.projectTrusted ?? false;
	const footerData: FakeFooterData = {
		getGitBranch: () => "main",
		getExtensionStatuses: () => new Map(),
		onBranchChange: () => () => {},
	};
	let storedFactory: FooterFactory | null = null;
	let component: FooterComponent | null = null;
	const ctx: FakeCtx = {
		mode: options.mode ?? "tui",
		cwd,
		sessionManager: {
			getBranch: () => [],
			getCwd: () => cwd,
			getSessionName: () => sessionName,
		},
		getContextUsage: () => null,
		model: { id: "m", contextWindow: 1000 },
		isProjectTrusted: () => trusted,
		ui: {
			notify(message: string, level = "info") {
				notifications.push({ message, level });
			},
			setFooter(factory: unknown) {
				storedFactory = typeof factory === "function" ? (factory as FooterFactory) : null;
				if (!storedFactory) component = null;
			},
		},
	};
	return {
		ctx,
		notifications,
		footerData,
		setTrusted(value: boolean) {
			trusted = value;
		},
		footerFactory: () => storedFactory,
		installFooter(data = footerData) {
			if (!storedFactory) return null;
			component = storedFactory({ requestRender() {} }, {}, data);
			return component;
		},
	};
}

// ─── per-test temp harness ───────────────────────────────────────────────────
interface SavedEnv {
	PI_STATUSLINE_TEST_AGENT_DIR: string | undefined;
}

function writeJsonFile(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value)}\n`, "utf8");
}

interface Harness {
	root: string;
	agentDir: string;
	cwd: string;
	agentSidebarPath: string;
	projectSidebarPath: string;
	pi: FakePi;
	makeCtx(options?: FakeCtxOptions): FakeCtxHandle;
	start(handle: FakeCtxHandle): void;
	shutdown(handle: FakeCtxHandle): void;
	writeAgentConfig(config: unknown): void;
	writeProjectConfig(config: unknown): void;
	writeSidebarConfig(kind: "agent" | "project", content: unknown): void;
	replyEvents(payload: unknown): Emitted[];
}

// Every test gets its own temp agent dir / project cwd. SL/config.json (the
// real extension layer) is always in the stack for both variants, so it
// cancels out in equality assertions; deterministic tests use trusted project
// layers (which win over the extension layer).
function createHarness(t: { after(fn: () => void): void }): Harness {
	const saved: SavedEnv = {
		PI_STATUSLINE_TEST_AGENT_DIR: process.env.PI_STATUSLINE_TEST_AGENT_DIR,
	};
	const root = mkdtempSync(join(tmpdir(), "pi-statusline-service-"));
	const agentDir = join(root, "agent");
	const cwd = join(root, "work");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	process.env.PI_STATUSLINE_TEST_AGENT_DIR = agentDir;
	const pi = createFakePi();
	getExtension()(pi);
	const agentSidebarPath = join(agentDir, "pi-statusline-sidebar.json");
	const projectPiDir = join(cwd, ".pi");
	const projectSidebarPath = join(projectPiDir, "pi-statusline-sidebar.json");
	t.after(() => {
		try {
			pi.events.emit("pi-focus:change", { focused: true });
		} catch { /* ignore */ }
		try {
			pi.emitLifecycle("session_shutdown", {}, null);
		} catch { /* ignore */ }
		rmSync(root, { recursive: true, force: true });
		if (saved.PI_STATUSLINE_TEST_AGENT_DIR === undefined) {
			delete process.env.PI_STATUSLINE_TEST_AGENT_DIR;
		} else {
			process.env.PI_STATUSLINE_TEST_AGENT_DIR = saved.PI_STATUSLINE_TEST_AGENT_DIR;
		}
	});
	const replyEvents = (payload: unknown): Emitted[] => {
		const start = pi.events.emits.length;
		pi.events.emit(getModule().RENDER_REQUEST_CHANNEL, payload);
		return pi.events.emits
			.slice(start)
			.filter((e) => e.event.startsWith("pi-statusline:render:reply:"));
	};
	return {
		root,
		agentDir,
		cwd,
		agentSidebarPath,
		projectSidebarPath,
		pi,
		makeCtx(options = {}) {
			return createFakeCtx({ cwd, ...options });
		},
		start(handle) {
			pi.emitLifecycle("session_start", {}, handle.ctx);
		},
		shutdown(handle) {
			pi.emitLifecycle("session_shutdown", {}, handle.ctx);
		},
		writeAgentConfig(config) {
			writeJsonFile(join(agentDir, "pi-statusline.json"), config);
		},
		writeProjectConfig(config) {
			writeJsonFile(join(projectPiDir, "pi-statusline.json"), config);
		},
		writeSidebarConfig(kind, content) {
			const path = kind === "agent" ? agentSidebarPath : projectSidebarPath;
			if (typeof content === "string") {
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, content, "utf8");
			} else {
				writeJsonFile(path, content);
			}
		},
		replyEvents,
	};
}

interface LinesReply {
	lines?: string[];
	error?: string;
}

function replyOf(value: unknown): LinesReply {
	assert.ok(value && typeof value === "object" && !Array.isArray(value), "reply is an object");
	return value as LinesReply;
}

function requestRender(h: Harness, requestId: string, width: unknown, variant?: unknown): LinesReply {
	const payload: Record<string, unknown> = { requestId, width };
	if (variant !== undefined) payload.variant = variant;
	const replies = h.replyEvents(payload);
	assert.equal(replies.length, 1, `expected exactly one reply for ${requestId}`);
	assert.equal(replies[0]!.event, `pi-statusline:render:reply:${requestId}`);
	return replyOf(replies[0]!.data);
}

function stripAnsi(s: string): string {
	return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function visibleWidth(s: string): number {
	return [...stripAnsi(s)].length;
}

function baseConfig(): StatuslineConfig {
	return {
		lines: [{ full: ["a"], sep: "  " }, { left: ["b"], right: ["c"] }],
		modules: {
			a: { source: "literal", text: "A", color: "green" },
			b: { source: "literal", text: "B", color: "blue" },
			c: { source: "literal", text: "C", color: "red" },
		},
		focus: { enabled: true, dimUnfocused: true, unfocusedColor: "red" },
	};
}

// Trusted-project base config for deterministic end-to-end assertions.
function deterministicBase(): RawConfig {
	return {
		lines: [{ full: ["a", "b"] }],
		modules: {
			a: { source: "literal", text: "ALPHA", color: "blue" },
			b: { source: "literal", text: "BETA", color: "green" },
		},
		focus: { enabled: true, dimUnfocused: true, unfocusedColor: "red" },
	};
}

// ─── pure config layering ────────────────────────────────────────────────────
test("resolveSidebarConfig with no layers returns a config deep-equal to base", { skip: noHooks }, (t) => {
	const mod = getModule();
	const base = baseConfig();
	const out = mod.resolveSidebarConfig(base, []);
	assert.deepEqual(out, base);
	assert.notEqual(out, base);
});

test("resolveSidebarConfig overrides one module/lines and merges partial focus", { skip: noHooks }, (t) => {
	const mod = getModule();
	const base = baseConfig();
	const out = mod.resolveSidebarConfig(base, [
		{ modules: { b: { source: "literal", text: "B2" } }, focus: { dimUnfocused: false } },
		{ lines: [{ full: ["b"] }] },
	]);
	assert.deepEqual(out.lines, [{ full: ["b"] }]);
	assert.deepEqual(out.modules.b, { source: "literal", text: "B2" });
	assert.deepEqual(out.modules.a, base.modules.a);
	assert.deepEqual(out.modules.c, base.modules.c);
	assert.deepEqual(out.focus, { enabled: true, dimUnfocused: false, unfocusedColor: "red" });
});

test("resolveSidebarConfig merges modules across layers and later layers win", { skip: noHooks }, (t) => {
	const mod = getModule();
	const base = baseConfig();
	const out = mod.resolveSidebarConfig(base, [
		{ lines: [{ full: ["a"] }], modules: { d: { source: "literal", text: "D" } } },
		{
			lines: [{ full: ["b"] }],
			modules: { d: { source: "literal", text: "D2" }, e: { source: "literal", text: "E" } },
		},
	]);
	assert.deepEqual(out.lines, [{ full: ["b"] }]);
	assert.equal(out.modules.d?.text, "D2");
	assert.equal(out.modules.e?.text, "E");
	assert.deepEqual(out.modules.a, base.modules.a);
});

test("resolveSidebarConfig skips null/undefined layers and normalizes focus", { skip: noHooks }, (t) => {
	const mod = getModule();
	const base = baseConfig();
	const same = mod.resolveSidebarConfig(base, [null, undefined]);
	assert.deepEqual(same, base);
	const normalized = mod.resolveSidebarConfig(base, [
		null,
		{ focus: { enabled: "yes" as unknown as boolean, unfocusedColor: 42 as unknown as string } },
	]);
	assert.deepEqual(normalized.focus, { enabled: false, dimUnfocused: true, unfocusedColor: "comment" });
});

test("resolveConfigFromLayers skips empty layers and applies normalization defaults", { skip: noHooks }, (t) => {
	const mod = getModule();
	const out = mod.resolveConfigFromLayers(
		{ lines: [{ full: ["x"] }], modules: { x: { source: "literal", text: "X" } } },
		[null, undefined, {}, { focus: { enabled: true } }],
	);
	assert.deepEqual(out.lines, [{ full: ["x"] }]);
	assert.deepEqual(out.modules, { x: { source: "literal", text: "X" } });
	assert.deepEqual(out.focus, { enabled: true, dimUnfocused: false, unfocusedColor: "comment" });

	const empty = mod.resolveConfigFromLayers({}, [null]);
	assert.ok(Array.isArray(empty.lines) && empty.lines.length > 0);
	assert.deepEqual(empty.modules, {});
	assert.deepEqual(empty.focus, { enabled: false, dimUnfocused: false, unfocusedColor: "comment" });
});

// ─── event protocol ──────────────────────────────────────────────────────────
test("render requests before any footer context reply with empty lines", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const sidebar = requestRender(h, "n1", 80, "sidebar");
	assert.deepEqual(sidebar, { lines: [] });
	assert.equal("error" in sidebar, false);
	const statusline = requestRender(h, "n2", 80);
	assert.deepEqual(statusline, { lines: [] });
});

test("non-TUI session_start leaves no captured footer context", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ mode: "print" });
	h.start(ctx);
	assert.equal(ctx.footerFactory(), null);
	assert.deepEqual(requestRender(h, "n3", 80, "sidebar"), { lines: [] });
});

test("default sidebar config renders identically to the statusline config", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.start(ctx);
	assert.ok(ctx.installFooter());
	const statusline = requestRender(h, "d1", 80, "statusline");
	const sidebar = requestRender(h, "d2", 80, "sidebar");
	assert.ok(Array.isArray(statusline.lines));
	assert.ok(statusline.lines!.length > 0);
	assert.deepEqual(sidebar.lines, statusline.lines);
	const omitted = requestRender(h, "d3", 80);
	assert.deepEqual(omitted.lines, statusline.lines);
});

test("sidebar override file replaces lines/modules without changing the statusline variant", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.writeSidebarConfig("agent", {
		lines: [{ full: ["sideText"] }],
		modules: { sideText: { source: "literal", text: "SIDEBAR-OVERRIDE" } },
	});
	h.start(ctx);
	assert.ok(ctx.installFooter());
	const statusline = requestRender(h, "o1", 80, "statusline");
	assert.equal(statusline.lines!.length, 1);
	assert.equal(stripAnsi(statusline.lines![0]!), "ALPHA BETA");
	assert.ok(!statusline.lines!.join("\n").includes("SIDEBAR-OVERRIDE"));
	const sidebar = requestRender(h, "o2", 80, "sidebar");
	assert.equal(sidebar.lines!.length, 1);
	assert.equal(stripAnsi(sidebar.lines![0]!), "SIDEBAR-OVERRIDE");
});

test("project sidebar override wins over global only when the project is trusted", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: false });
	h.writeProjectConfig(deterministicBase());
	h.writeSidebarConfig("agent", {
		lines: [{ full: ["g"] }],
		modules: { g: { source: "literal", text: "GLOBAL" } },
	});
	h.writeSidebarConfig("project", {
		lines: [{ full: ["p"] }],
		modules: { p: { source: "literal", text: "PROJECT" } },
	});
	h.start(ctx);
	assert.ok(ctx.installFooter());
	const untrusted = requestRender(h, "t1", 80, "sidebar");
	assert.equal(stripAnsi(untrusted.lines![0]!), "GLOBAL");
	ctx.setTrusted(true);
	const trusted = requestRender(h, "t2", 80, "sidebar");
	assert.equal(stripAnsi(trusted.lines![0]!), "PROJECT");
});

test("malformed sidebar files are ignored", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.start(ctx);
	assert.ok(ctx.installFooter());
	const baseReply = requestRender(h, "m0", 80, "sidebar");
	assert.equal(stripAnsi(baseReply.lines![0]!), "ALPHA BETA");
	h.writeSidebarConfig("agent", "{ not json");
	assert.deepEqual(requestRender(h, "m1", 80, "sidebar").lines, baseReply.lines);
	h.writeSidebarConfig("agent", "[1, 2, 3]");
	assert.deepEqual(requestRender(h, "m2", 80, "sidebar").lines, baseReply.lines);
	h.writeSidebarConfig("agent", "\"just a string\"");
	assert.deepEqual(requestRender(h, "m3", 80, "sidebar").lines, baseReply.lines);
});

test("render width is validated and clamped to at least 20 columns", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig({
		lines: [{ full: ["long"] }],
		modules: {
			long: {
				source: "literal",
				text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789",
				color: "blue",
				priority: 100,
			},
		},
	});
	h.start(ctx);
	assert.ok(ctx.installFooter());
	const w20 = requestRender(h, "w1", 20, "sidebar");
	assert.equal(w20.lines!.length, 1);
	assert.equal(visibleWidth(w20.lines![0]!), 20);
	const w4 = requestRender(h, "w2", 4, "sidebar");
	assert.deepEqual(w4.lines, w20.lines);
	const w0 = requestRender(h, "w3", 0, "sidebar");
	assert.deepEqual(w0.lines, w20.lines);
	const wNeg = requestRender(h, "w4", -3, "sidebar");
	assert.deepEqual(wNeg.lines, w20.lines);
	const w50 = requestRender(h, "w5", 50, "sidebar");
	assert.equal(visibleWidth(w50.lines![0]!), 36);
	const w509 = requestRender(h, "w6", 50.9, "sidebar");
	assert.deepEqual(w509.lines, w50.lines);
	const w30 = requestRender(h, "w7", 30, "sidebar");
	assert.equal(visibleWidth(w30.lines![0]!), 30);
	assert.ok(w30.lines![0]!.endsWith("…"));
	for (const width of [NaN, Infinity, -Infinity, "80", undefined, null]) {
		const bad = requestRender(h, `bad-${String(width)}`, width, "sidebar");
		assert.equal(typeof bad.error, "string");
		assert.ok((bad.error as string).length > 0);
		assert.equal("lines" in bad, false);
	}
});

test("invalid render payloads are silently ignored", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.start(ctx);
	assert.ok(ctx.installFooter());
	const channel = getModule().RENDER_REQUEST_CHANNEL;
	const before = h.pi.events.listenerCount(channel);
	const invalidPayloads: unknown[] = [
		null,
		undefined,
		"x",
		42,
		[],
		{},
		{ requestId: "" },
		{ requestId: 5, width: 80 },
		{ requestId: null, width: 80 },
		{ requestId: "ok", width: 80, variant: "bogus" },
		{ requestId: "ok", width: 80, variant: 3 },
	];
	for (const payload of invalidPayloads) {
		assert.equal(h.replyEvents(payload).length, 0, `payload ${JSON.stringify(payload)} emitted nothing`);
	}
	assert.equal(h.pi.events.listenerCount(channel), before);
});

test("sidebar variant is focused and does not leak dim state into statusline renders", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.start(ctx);
	assert.ok(ctx.installFooter());
	h.pi.events.emit("pi-focus:change", { focused: false });
	const statusline = requestRender(h, "f1", 80, "statusline");
	assert.ok(statusline.lines!.join("\n").includes("\x1b[38;2;247;118;142m"));
	const sidebar = requestRender(h, "f2", 80, "sidebar");
	const sidebarText = sidebar.lines!.join("\n");
	assert.ok(!sidebarText.includes("247;118;142"));
	assert.ok(sidebarText.includes("\x1b[38;2;122;162;247m"));
	assert.ok(sidebarText.includes("\x1b[38;2;158;206;106m"));
	const statuslineAgain = requestRender(h, "f3", 80, "statusline");
	assert.ok(statuslineAgain.lines!.join("\n").includes("\x1b[38;2;247;118;142m"));
});

test("renderFooter honors explicit cfg and focus without reading or leaking module state", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.start(ctx);
	assert.ok(ctx.installFooter());
	h.pi.events.emit("pi-focus:change", { focused: false });
	const cfg: StatuslineConfig = {
		lines: [{ full: ["only"] }],
		modules: { only: { source: "literal", text: "ONLY", color: "blue" } },
		focus: { enabled: true, dimUnfocused: true, unfocusedColor: "red" },
	};
	const focused = mod.renderFooter(ctx.ctx, ctx.footerData, 60, cfg, "focused");
	assert.equal(focused.length, 1);
	assert.ok(!focused[0]!.includes("247;118;142"));
	assert.ok(focused[0]!.includes("\x1b[38;2;122;162;247mONLY\x1b[0m"));
	assert.ok(!focused[0]!.includes("ALPHA"));
	const autoUnfocused = mod.renderFooter(ctx.ctx, ctx.footerData, 60, cfg, "auto");
	assert.ok(autoUnfocused[0]!.includes("247;118;142"));
	// A preceding explicit-focus call must not leak into the next auto call.
	const focusedAgain = mod.renderFooter(ctx.ctx, ctx.footerData, 60, cfg, "focused");
	assert.ok(!focusedAgain[0]!.includes("247;118;142"));
	const autoAgain = mod.renderFooter(ctx.ctx, ctx.footerData, 60, cfg, "auto");
	assert.ok(autoAgain[0]!.includes("247;118;142"));
	// Explicit "unfocused" forces the dim color even while the module is focused.
	h.pi.events.emit("pi-focus:change", { focused: true });
	const forcedUnfocused = mod.renderFooter(ctx.ctx, ctx.footerData, 60, cfg, "unfocused");
	assert.ok(forcedUnfocused[0]!.includes("247;118;142"));
	const focusedAfter = mod.renderFooter(ctx.ctx, ctx.footerData, 60, cfg, "auto");
	assert.ok(!focusedAfter[0]!.includes("247;118;142"));
	// The default render path still uses the active config.
	const defaultRender = mod.renderFooter(ctx.ctx, ctx.footerData, 60);
	assert.equal(defaultRender.length, 1);
	assert.equal(stripAnsi(defaultRender[0]!), "ALPHA BETA");
});

test("config resolution errors reply with { error }", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.start(ctx);
	assert.ok(ctx.installFooter());
	Object.defineProperty(ctx.ctx, "cwd", {
		configurable: true,
		get() {
			throw new Error("cwd boom");
		},
	});
	const reply = requestRender(h, "e1", 80, "sidebar");
	assert.equal(reply.error, "cwd boom");
	assert.equal("lines" in reply, false);
});

test("sidebar override leaves the default 4-line statusline untouched", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.start(ctx);
	assert.ok(ctx.installFooter());
	const before = requestRender(h, "r1", 80, "statusline");
	assert.equal(before.lines!.length, 4);
	h.writeSidebarConfig("agent", {
		lines: [{ full: ["sideText"] }],
		modules: { sideText: { source: "literal", text: "SIDEBAR-OVERRIDE" } },
	});
	const sidebar = requestRender(h, "r2", 80, "sidebar");
	assert.equal(sidebar.lines!.length, 1);
	assert.equal(stripAnsi(sidebar.lines![0]!), "SIDEBAR-OVERRIDE");
	const after = requestRender(h, "r3", 80, "statusline");
	assert.equal(after.lines!.length, 4);
	assert.ok(!after.lines!.join("\n").includes("SIDEBAR-OVERRIDE"));
});

test("renderFooter error path returns one padded blank line", { skip: noHooks }, (t) => {
	const mod = getModule();
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.start(ctx);
	const cfg = baseConfig();
	const brokenCtx = { ...ctx.ctx, getContextUsage() { throw new Error("boom"); } };
	assert.deepEqual(mod.renderFooter(brokenCtx, ctx.footerData, 30, cfg, "unfocused"), [" ".repeat(30)]);
	const badLines = { ...cfg, lines: null as unknown as StatuslineConfig["lines"] };
	assert.deepEqual(mod.renderFooter(ctx.ctx, ctx.footerData, 25, badLines, "unfocused"), [" ".repeat(25)]);
	const next = mod.renderFooter(ctx.ctx, ctx.footerData, 60, cfg, "focused");
	assert.equal(stripAnsi(next[0]!), "A");
});

// ─── lifecycle ───────────────────────────────────────────────────────────────
test("render listener is idempotent across session_start, dropped on shutdown, restored on next start", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const channel = getModule().RENDER_REQUEST_CHANNEL;
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	assert.equal(h.pi.events.listenerCount(channel), 1);
	h.start(ctx);
	h.start(ctx);
	assert.equal(h.pi.events.listenerCount(channel), 1);
	assert.ok(ctx.installFooter());
	const first = h.replyEvents({ requestId: "l1", width: 80, variant: "sidebar" });
	assert.equal(first.length, 1);
	h.shutdown(ctx);
	assert.equal(h.pi.events.listenerCount(channel), 0);
	const afterShutdown = h.replyEvents({ requestId: "l2", width: 80, variant: "sidebar" });
	assert.equal(afterShutdown.length, 0);
	h.start(ctx);
	assert.equal(h.pi.events.listenerCount(channel), 1);
	assert.ok(ctx.installFooter());
	const restored = h.replyEvents({ requestId: "l3", width: 80, variant: "sidebar" });
	assert.equal(restored.length, 1);
	assert.equal(stripAnsi(replyOf(restored[0]!.data).lines![0]!), "ALPHA BETA");
});

test("footer dispose and /statusline toggle-off clear the captured footer context", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ projectTrusted: true });
	h.writeProjectConfig(deterministicBase());
	h.start(ctx);
	const component = ctx.installFooter();
	assert.ok(component);
	const before = requestRender(h, "c1", 80, "sidebar");
	assert.equal(stripAnsi(before.lines![0]!), "ALPHA BETA");
	// A stale footer's dispose must not clear a newer footer's capture.
	const newer = ctx.installFooter();
	assert.ok(newer);
	component.dispose();
	const afterStale = requestRender(h, "c2", 80, "sidebar");
	assert.deepEqual(afterStale.lines, before.lines);
	newer.dispose();
	assert.deepEqual(requestRender(h, "c3", 80, "sidebar"), { lines: [] });
	// Re-install, then toggle off via /statusline (no arg): capture cleared.
	assert.ok(ctx.installFooter());
	const active = requestRender(h, "c4", 80, "sidebar");
	assert.equal(stripAnsi(active.lines![0]!), "ALPHA BETA");
	await h.pi.runCommand("", ctx.ctx);
	assert.deepEqual(requestRender(h, "c5", 80, "sidebar"), { lines: [] });
	assert.ok(ctx.notifications.some((n) => n.message.includes("statusline disabled")));
	// Toggle back on and re-install the footer; renders resume.
	await h.pi.runCommand("", ctx.ctx);
	assert.ok(ctx.installFooter());
	const resumed = requestRender(h, "c6", 80, "sidebar");
	assert.equal(stripAnsi(resumed.lines![0]!), "ALPHA BETA");
	assert.ok(ctx.notifications.some((n) => n.message.includes("statusline enabled")));
});
