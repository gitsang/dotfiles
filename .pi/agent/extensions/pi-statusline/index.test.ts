import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import type { LineConfig } from "../pi-status/render.ts";
import { StatusStore } from "../pi-status/store.ts";

// index.ts value-imports the pi host packages (and so do ../pi-status/render.ts
// and ../pi-status/config-render.ts transitively); map them to data-URL stubs
// so everything imports under plain `node --test`. Type-only imports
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
const SELF_DIR = dirname(fileURLToPath(import.meta.url));

type IndexModule = typeof import("./index.ts");
type RenderModule = typeof import("../pi-status/render.ts");
type ExtensionFactory = (pi: unknown) => void;

let indexModule: IndexModule | undefined;
let renderModule: RenderModule | undefined;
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
	// Dynamic imports: static imports hoist above registerHooks().
	indexModule = (await import("./index.ts")) as IndexModule;
	renderModule = (await import("../pi-status/render.ts")) as RenderModule;
	extension = indexModule.default;
}

const noHooks = hooksAvailable ? false : "node:module registerHooks unavailable";

function getModule(): IndexModule {
	if (!indexModule) throw new Error("index.ts was not loaded");
	return indexModule;
}

function getRender(): RenderModule {
	if (!renderModule) throw new Error("../pi-status/render.ts was not loaded");
	return renderModule;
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
	branchListenerCount(): number;
	emitBranchChange(): void;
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
		getSessionId(): string;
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
	sessionId?: string;
	projectTrusted?: boolean;
	getContextUsage?: () => unknown;
}

interface FakeCtxHandle {
	ctx: FakeCtx;
	notifications: Array<{ message: string; level: string }>;
	footerData: FakeFooterData;
	setTrusted(value: boolean): void;
	footerFactory(): FooterFactory | null;
	installFooter(footerData?: FakeFooterData): FooterComponent | null;
	disposeFooter(): void;
	installedComponent(): FooterComponent | null;
	renderRequests(): number;
	resetRenderRequests(): void;
	setFooterCalls(): unknown[];
	emitBranchChange(): void;
	branchListenerCount(): number;
	lastNotification(): string;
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
		async runCommand(args, ctx, name = "pi-statusline") {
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
	let renderRequests = 0;
	const tui = {
		requestRender() {
			renderRequests += 1;
		},
	};
	// Branch comes from the pi-status kernel (it parses <cwd>/.git/HEAD); give the temp
	// cwd a minimal git dir so the default footer renders "main" like the fake footerData did.
	mkdirSync(join(cwd, ".git"), { recursive: true });
	writeFileSync(join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
	const branchListeners = new Set<() => void>();
	const footerData: FakeFooterData = {
		getGitBranch: () => "main",
		getExtensionStatuses: () => new Map(),
		onBranchChange(cb) {
			branchListeners.add(cb);
			return () => {
				branchListeners.delete(cb);
			};
		},
		branchListenerCount: () => branchListeners.size,
		emitBranchChange() {
			for (const cb of [...branchListeners]) cb();
		},
	};
	let storedFactory: FooterFactory | null = null;
	let component: FooterComponent | null = null;
	const setFooterCalls: unknown[] = [];
	const disposeComponent = (): void => {
		if (!component) return;
		try {
			component.dispose();
		} catch { /* ignore */ }
		component = null;
	};
	const ctx: FakeCtx = {
		mode: options.mode ?? "tui",
		cwd,
		sessionManager: {
			getBranch: () => [],
			getCwd: () => cwd,
			getSessionName: () => sessionName,
			getSessionId: () => options.sessionId ?? "session-test",
		},
		getContextUsage: options.getContextUsage ?? (() => null),
		model: { id: "m", contextWindow: 1000 },
		isProjectTrusted: () => trusted,
		ui: {
			notify(message: string, level = "info") {
				notifications.push({ message, level });
			},
			setFooter(factory: unknown) {
				setFooterCalls.push(factory);
				storedFactory = typeof factory === "function" ? (factory as FooterFactory) : null;
				if (!storedFactory) disposeComponent();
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
			disposeComponent();
			component = storedFactory(tui, {}, data);
			return component;
		},
		disposeFooter() {
			disposeComponent();
		},
		installedComponent: () => component,
		renderRequests: () => renderRequests,
		resetRenderRequests() {
			renderRequests = 0;
		},
		setFooterCalls: () => setFooterCalls,
		emitBranchChange() {
			footerData.emitBranchChange();
		},
		branchListenerCount: () => branchListeners.size,
		lastNotification() {
			const last = notifications[notifications.length - 1];
			return last ? last.message : "";
		},
	};
}

// ─── per-test temp harness ───────────────────────────────────────────────────
interface SavedEnv {
	PI_STATUSLINE_TEST_AGENT_DIR: string | undefined;
	PI_STATUS_TEST_EXT_CONFIG: string | undefined;
	PI_STATUSLINE_WEB_STORE_DIR: string | undefined;
	PI_STATUSLINE_WEB_CONFIG: string | undefined;
}

function writeJsonFile(path: string, value: unknown): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(value)}\n`, "utf8");
}

function writeRawFile(path: string, text: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text, "utf8");
}

function stripAnsi(s: string): string {
	return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function visibleWidth(s: string): number {
	return [...stripAnsi(s)].length;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Harness {
	root: string;
	agentDir: string;
	cwd: string;
	webStoreDir: string;
	pi: FakePi;
	agentShellPath: string;
	projectShellPath: string;
	agentRenderPath: string;
	projectRenderPath: string;
	webConfigPath: string;
	makeCtx(options?: FakeCtxOptions): FakeCtxHandle;
	start(handle: FakeCtxHandle): void;
	shutdown(handle: FakeCtxHandle): void;
	writeAgentConfig(config: unknown): void;
	writeAgentConfigRaw(text: string): void;
	writeProjectConfig(config: unknown): void;
	writeAgentRender(config: unknown): void;
	writeProjectRender(config: unknown): void;
	writeWebConfig(config: unknown): void;
	writeWebConfigRaw(text: string): void;
}

// Every test gets a temp agent dir + temp project cwd, so the real user's
// ~/.pi/agent/pi-status.json / pi-statusline.json is never read and pi-status
// render-config cache keys are unique per test.
function createHarness(t: { after(fn: () => void): void }): Harness {
	const saved: SavedEnv = {
		PI_STATUSLINE_TEST_AGENT_DIR: process.env.PI_STATUSLINE_TEST_AGENT_DIR,
		PI_STATUS_TEST_EXT_CONFIG: process.env.PI_STATUS_TEST_EXT_CONFIG,
		PI_STATUSLINE_WEB_STORE_DIR: process.env.PI_STATUSLINE_WEB_STORE_DIR,
		PI_STATUSLINE_WEB_CONFIG: process.env.PI_STATUSLINE_WEB_CONFIG,
	};
	const root = mkdtempSync(join(tmpdir(), "pi-statusline-shell-"));
	const agentDir = join(root, "agent");
	const cwd = join(root, "work");
	const webStoreDir = join(root, "web-statusline");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	process.env.PI_STATUSLINE_TEST_AGENT_DIR = agentDir;
	// Keep the shipped pi-status/config.json render section (the extension layer,
	// which overrides the global layer's `lines` wholesale) out of these tests.
	process.env.PI_STATUS_TEST_EXT_CONFIG = join(root, "no-extension-config.json");
	process.env.PI_STATUSLINE_WEB_STORE_DIR = webStoreDir;
	const pi = createFakePi();
	getExtension()(pi);
	const handles: FakeCtxHandle[] = [];
	const projectPiDir = join(cwd, ".pi");
	const agentShellPath = join(agentDir, "pi-statusline.json");
	const projectShellPath = join(projectPiDir, "pi-statusline.json");
	const agentRenderPath = join(agentDir, "pi-status.json");
	const projectRenderPath = join(projectPiDir, "pi-status.json");
	const webConfigPath = join(root, "web-config.json");
	// Never pick up the shipped pi-web/config.json (it hides row 0); tests opt in
	// by writing this isolated file.
	process.env.PI_STATUSLINE_WEB_CONFIG = webConfigPath;
	t.after(() => {
		for (const handle of handles) {
			try {
				handle.disposeFooter();
			} catch { /* ignore */ }
			try {
				handle.ctx.ui.setFooter(undefined);
			} catch { /* ignore */ }
		}
		try {
			pi.events.emit("pi-focus:change", { focused: true });
		} catch { /* ignore */ }
		try {
			getRender().setRenderFocus(true);
		} catch { /* ignore */ }
		try {
			getRender().setRenderState("idle");
		} catch { /* ignore */ }
		try {
			pi.emitLifecycle("session_shutdown", {}, handles[0]?.ctx ?? null);
		} catch { /* ignore */ }
		try {
			getRender().resetTiming();
		} catch { /* ignore */ }
		rmSync(root, { recursive: true, force: true });
		if (saved.PI_STATUSLINE_TEST_AGENT_DIR === undefined) {
			delete process.env.PI_STATUSLINE_TEST_AGENT_DIR;
		} else {
			process.env.PI_STATUSLINE_TEST_AGENT_DIR = saved.PI_STATUSLINE_TEST_AGENT_DIR;
		}
		if (saved.PI_STATUS_TEST_EXT_CONFIG === undefined) {
			delete process.env.PI_STATUS_TEST_EXT_CONFIG;
		} else {
			process.env.PI_STATUS_TEST_EXT_CONFIG = saved.PI_STATUS_TEST_EXT_CONFIG;
		}
		if (saved.PI_STATUSLINE_WEB_STORE_DIR === undefined) {
			delete process.env.PI_STATUSLINE_WEB_STORE_DIR;
		} else {
			process.env.PI_STATUSLINE_WEB_STORE_DIR = saved.PI_STATUSLINE_WEB_STORE_DIR;
		}
		if (saved.PI_STATUSLINE_WEB_CONFIG === undefined) {
			delete process.env.PI_STATUSLINE_WEB_CONFIG;
		} else {
			process.env.PI_STATUSLINE_WEB_CONFIG = saved.PI_STATUSLINE_WEB_CONFIG;
		}
	});
	return {
		root,
		agentDir,
		cwd,
		webStoreDir,
		pi,
		agentShellPath,
		projectShellPath,
		agentRenderPath,
		projectRenderPath,
		webConfigPath,
		makeCtx(options = {}) {
			const handle = createFakeCtx({ cwd, ...options });
			handles.push(handle);
			return handle;
		},
		start(handle) {
			const mod = getRender();
			mod.resetGitBranchCache();
			mod.clearExternalStatuses();
			mod.setRenderFocus(true);
			mod.setRenderState("idle");
			mod.resetTiming();
			pi.emitLifecycle("session_start", {}, handle.ctx);
		},
		shutdown(handle) {
			pi.emitLifecycle("session_shutdown", {}, handle.ctx);
		},
		writeAgentConfig(config) {
			writeJsonFile(agentShellPath, config);
		},
		writeAgentConfigRaw(text) {
			writeRawFile(agentShellPath, text);
		},
		writeProjectConfig(config) {
			writeJsonFile(projectShellPath, config);
		},
		writeAgentRender(config) {
			writeJsonFile(agentRenderPath, config);
		},
		writeProjectRender(config) {
			writeJsonFile(projectRenderPath, config);
		},
		writeWebConfig(config) {
			writeJsonFile(webConfigPath, config);
		},
		writeWebConfigRaw(text) {
			writeRawFile(webConfigPath, text);
		},
	};
}

// Render the default pi-status footer directly for the same fake ctx/footerData
// (the oracle for "no shell config → pi-status defaults").
function defaultLines(handle: FakeCtxHandle, width: number): string[] {
	return getRender().renderLines(handle.ctx as any, width);
}

// Forward one measured assistant message through the lifecycle hooks.
async function measureTurn(_h: Harness, _handle: FakeCtxHandle): Promise<void> {
	const mod = getRender();
	mod.noteRequestStart();
	mod.noteMessageStart();
	mod.noteMessageUpdate({ assistantMessageEvent: { type: "text_delta" } });
	await sleep(25);
	mod.noteMessageEnd({ message: { role: "assistant", usage: { output: 10 } } });
}

// ─── pure shell config resolver ──────────────────────────────────────────────
test("resolveShellLines: no layers / empty / non-lines layers → undefined", { skip: noHooks }, () => {
	const mod = getModule();
	assert.equal(mod.resolveShellLines([]), undefined);
	assert.equal(mod.resolveShellLines([null, undefined, {}]), undefined);
	assert.equal(
		mod.resolveShellLines([
			{ modules: { a: { source: "literal", text: "A" } }, focus: { enabled: true }, _comment: "hi" },
		]),
		undefined,
	);
});

test("resolveShellLines: takes the last array `lines` wholesale, ignores non-array lines and non-object layers", { skip: noHooks }, () => {
	const mod = getModule();
	const a: LineConfig[] = [{ full: ["a"] }];
	const b: LineConfig[] = [{ full: ["b"] }, { left: ["b"], right: ["c"] }];
	assert.deepEqual(mod.resolveShellLines([{ lines: a }]), a);
	// later layer replaces earlier wholesale (no merge / append)
	assert.deepEqual(mod.resolveShellLines([{ lines: a }, { lines: b }]), b);
	// non-array `lines` never clears an earlier layer
	assert.deepEqual(
		mod.resolveShellLines([
			{ lines: a },
			{ lines: "nope" },
			{ lines: 42 },
			{ lines: null },
			{ lines: { full: ["x"] } },
		]),
		a,
	);
	// non-object layers are skipped
	assert.deepEqual(mod.resolveShellLines([null, "str", 42, [1, 2], { lines: b }]), b);
});

// ─── shipped config files ────────────────────────────────────────────────────
test("shipped shell config files are lines-only", { skip: noHooks }, () => {
	const cfg = JSON.parse(readFileSync(join(SELF_DIR, "config.json"), "utf8"));
	assert.deepEqual(cfg, {});
	assert.equal("lines" in cfg, false);
	assert.equal("modules" in cfg, false);
	assert.equal("focus" in cfg, false);
	const example = JSON.parse(readFileSync(join(SELF_DIR, "config.example.json"), "utf8"));
	assert.ok(Array.isArray(example.lines) && example.lines.length > 0);
	assert.equal("modules" in example, false);
	assert.equal("focus" in example, false);
	assert.equal(typeof example._comment, "string");
});

// ─── footer install / render ─────────────────────────────────────────────────
test("footer is installed only in tui mode", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const printCtx = h.makeCtx({ mode: "print" });
	h.start(printCtx);
	assert.equal(printCtx.setFooterCalls().length, 0);
	assert.equal(printCtx.footerFactory(), null);
	const tuiCtx = h.makeCtx({ mode: "tui" });
	h.start(tuiCtx);
	assert.equal(tuiCtx.setFooterCalls().length, 1);
	assert.ok(tuiCtx.footerFactory());
	assert.equal(printCtx.setFooterCalls().length, 0);
});

test("footer component renders one bounded string per configured line and supports invalidate/dispose", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({
		render: {
			modules: {
				a: { source: "literal", text: "ALPHA", color: "blue" },
				b: { source: "literal", text: "BETA", color: "green" },
			},
		},
	});
	h.writeAgentConfig({ lines: [{ full: ["a", "b"] }, { left: ["a"], right: ["b"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	assert.equal(typeof comp!.render, "function");
	assert.equal(typeof comp!.dispose, "function");
	assert.equal(typeof comp!.invalidate, "function");
	assert.doesNotThrow(() => comp!.invalidate());
	for (const width of [30, 12, 4]) {
		const lines = comp!.render(width);
		assert.equal(lines.length, 2, "one string per configured line");
		for (const line of lines) {
			assert.ok(visibleWidth(line) <= width, `line width ${visibleWidth(line)} <= ${width}`);
		}
	}
});

test("shell config lines reach renderLines (literal marker)", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({ render: { modules: { marker: { source: "literal", text: "SHELL-OK" } } } });
	h.writeAgentConfig({ lines: [{ full: ["marker"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	const lines = comp!.render(40);
	assert.equal(lines.length, 1);
	assert.equal(stripAnsi(lines[0]!), "SHELL-OK");
});

test("no shell lines → footer matches pi-status default render", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	const width = 80;
	const lines = comp!.render(width);
	const expected = defaultLines(ctx, width);
	assert.deepEqual(lines, expected);
	assert.ok(lines.length > 0, "default footer renders at least one line");
	assert.ok(lines.some((line) => stripAnsi(line).trim().length > 0));
});

test("malformed / non-object / non-array-lines shell config layers fall back to pi-status defaults", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	const width = 60;
	const expected = defaultLines(ctx, width);
	for (const raw of ["{not json", "\"str\"\n", "[1,2]\n", "{\"lines\":\"nope\"}\n", "null\n"]) {
		h.writeAgentConfigRaw(raw);
		h.start(ctx);
		ctx.ctx.ui.setFooter(undefined);
		h.start(ctx);
		const comp = ctx.installFooter();
		assert.ok(comp, `footer installed for ${JSON.stringify(raw)}`);
		assert.deepEqual(comp!.render(width), expected, `defaults for ${JSON.stringify(raw)}`);
	}
});

test("trusted project shell config overrides global; untrusted project config is ignored", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	h.writeAgentRender({
		render: {
			modules: {
				a: { source: "literal", text: "GLOBAL-LINE" },
				b: { source: "literal", text: "PROJECT-LINE" },
			},
		},
	});
	h.writeAgentConfig({ lines: [{ full: ["a"] }] });
	h.writeProjectConfig({ lines: [{ full: ["b"] }] });

	const untrusted = h.makeCtx({ projectTrusted: false });
	h.start(untrusted);
	const comp1 = untrusted.installFooter();
	assert.ok(comp1);
	assert.equal(stripAnsi(comp1!.render(40)[0]!), "GLOBAL-LINE");
	untrusted.ctx.ui.setFooter(undefined);

	const trusted = h.makeCtx({ projectTrusted: true });
	h.start(trusted);
	const comp2 = trusted.installFooter();
	assert.ok(comp2);
	assert.equal(stripAnsi(comp2!.render(40)[0]!), "PROJECT-LINE");
});

test("shell config `modules` and `focus` are ignored (only `lines` is read)", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentConfig({
		lines: [{ full: ["probe"] }, { full: ["foc"] }],
		modules: { probe: { source: "literal", text: "HACK" } },
		focus: { enabled: true, dimUnfocused: true, unfocusedColor: "red" },
	});
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	const lines = comp!.render(40);
	assert.equal(lines.length, 2);
	assert.equal(lines.join("\n").includes("HACK"), false, "shell config module is never rendered");
	// `probe` is not a module in pi-status → unresolved item is dropped → empty line
	assert.equal(stripAnsi(lines[0]!), "");
	// `foc` is also unknown in pi-status → empty as well
	assert.equal(stripAnsi(lines[1]!), "");
});

test("extension layer config.json is inert", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({ render: { modules: { a: { source: "literal", text: "AGENT-OK" } } } });
	h.writeAgentConfig({ lines: [{ full: ["a"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	// SL/config.json ships {} → it does not replace the global layer's lines
	assert.equal(stripAnsi(comp!.render(40)[0]!), "AGENT-OK");
});

test("renderLines error path falls back to a blank line of the requested width through the footer", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({
		getContextUsage: () => {
			throw new Error("boom");
		},
	});
	h.writeAgentConfig({ lines: [{ full: ["a"] }] });
	h.writeAgentRender({ render: { modules: { a: { source: "literal", text: "A" } } } });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	assert.deepEqual(comp!.render(33), [" ".repeat(33)]);
});

test("footer requests a render on kernel invalidation (branch + statuses share it); dispose unsubscribes", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	// the footer no longer subscribes to pi's footerData branch notifications: the pi-status
	// kernel's git watcher and setExternalStatus() both call notifyRenderInvalidation()
	assert.equal(ctx.branchListenerCount(), 0);
	ctx.resetRenderRequests();
	getRender().setExternalStatus("probe", "on");
	assert.ok(ctx.renderRequests() >= 1, "a status publish invalidates the footer");
	comp!.dispose();
	ctx.resetRenderRequests();
	getRender().setExternalStatus("probe", undefined);
	assert.equal(ctx.renderRequests(), 0, "disposed footer no longer listens to invalidation");
	getRender().setRenderState("gen");
	assert.equal(ctx.renderRequests(), 0, "disposed footer no longer listens to invalidation");
	getRender().setRenderState("idle");
});

// ─── commands ────────────────────────────────────────────────────────────────
test("/pi-statusline reload re-reads shell config and re-installs the footer", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({
		render: {
			modules: {
				one: { source: "literal", text: "SHELL-1" },
				two: { source: "literal", text: "SHELL-2" },
			},
		},
	});
	h.writeAgentConfig({ lines: [{ full: ["one"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	assert.equal(stripAnsi(comp!.render(30)[0]!), "SHELL-1");
	h.writeAgentConfig({ lines: [{ full: ["two"] }] });
	// installed footer keeps the lines captured at install time until reload
	assert.equal(stripAnsi(comp!.render(30)[0]!), "SHELL-1");
	ctx.resetRenderRequests();
	await h.pi.runCommand("reload", ctx.ctx);
	assert.match(ctx.lastNotification(), /config reloaded/);
	assert.ok(ctx.renderRequests() >= 1, "reload requests a render");
	const comp2 = ctx.installFooter();
	assert.ok(comp2);
	assert.equal(stripAnsi(comp2!.render(30)[0]!), "SHELL-2");
});

test("/pi-statusline reload clears the pi-status render config cache", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	const fixed = new Date(1700000000000);
	const oldCfg = { render: { modules: { marker: { source: "literal", text: "AAA" } } } };
	const newCfg = { render: { modules: { marker: { source: "literal", text: "BBB" } } } };
	h.writeAgentRender(oldCfg);
	utimesSync(h.agentRenderPath, fixed, fixed);
	h.writeAgentConfig({ lines: [{ full: ["marker"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	assert.equal(stripAnsi(comp!.render(30)[0]!), "AAA");
	writeJsonFile(h.agentRenderPath, newCfg);
	utimesSync(h.agentRenderPath, fixed, fixed);
	assert.equal(
		statSync(h.agentRenderPath).size,
		JSON.stringify(newCfg).length + 1,
		"same byte size so the mtimeMs:size cache key is unchanged",
	);
	// cache key unchanged → the cached render config still wins before reload
	assert.equal(stripAnsi(comp!.render(30)[0]!), "AAA");
	await h.pi.runCommand("reload", ctx.ctx);
	assert.equal(stripAnsi(comp!.render(30)[0]!), "BBB");
});

test("/pi-statusline (no arg) toggles the footer off and back on (re-reading shell config)", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({
		render: {
			modules: {
				a: { source: "literal", text: "TOGGLE-OK" },
				b: { source: "literal", text: "RE-ENABLED" },
			},
		},
	});
	h.writeAgentConfig({ lines: [{ full: ["a"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	assert.equal(stripAnsi(comp!.render(30)[0]!), "TOGGLE-OK");

	await h.pi.runCommand("", ctx.ctx);
	assert.equal(ctx.footerFactory(), null);
	assert.ok(ctx.lastNotification().includes("statusline disabled (default footer restored)"));
	ctx.resetRenderRequests();
	h.pi.emitLifecycle("model_select", {}, ctx.ctx);
	assert.equal(ctx.renderRequests(), 0, "requestRender cleared while disabled");

	// rewrite shell config; toggling back on must re-read it
	h.writeAgentConfig({ lines: [{ full: ["b"] }] });
	await h.pi.runCommand("", ctx.ctx);
	assert.ok(ctx.lastNotification().includes("statusline enabled"));
	assert.ok(ctx.footerFactory());
	const comp2 = ctx.installFooter();
	assert.ok(comp2);
	assert.equal(stripAnsi(comp2!.render(30)[0]!), "RE-ENABLED");
});

test("/pi-statusline (no arg) in non-tui mode goes to the disabled branch and never installs a footer", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx({ mode: "print" });
	h.start(ctx);
	assert.equal(ctx.setFooterCalls().length, 0);
	await h.pi.runCommand("", ctx.ctx);
	assert.ok(ctx.lastNotification().includes("statusline disabled (default footer restored)"));
	assert.equal(ctx.footerFactory(), null);
	await h.pi.runCommand("", ctx.ctx);
	assert.ok(ctx.lastNotification().includes("statusline disabled (default footer restored)"));
	assert.equal(ctx.footerFactory(), null);
	assert.ok(ctx.setFooterCalls().every((arg) => arg === undefined));
});

test("focus events dim the footer via the pi-status focus state", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({
		render: {
			modules: { foc: { source: "literal", text: "FOC", color: "blue" } },
			focus: { enabled: true, dimUnfocused: true, unfocusedColor: "red" },
		},
	});
	h.writeAgentConfig({ lines: [{ full: ["foc"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	const focusedLine = comp!.render(20)[0]!;
	assert.ok(focusedLine.includes("\x1b[38;2;122;162;247m"), "blue module color when focused");
	assert.equal(focusedLine.includes("\x1b[38;2;247;118;142m"), false);

	// pi-status converts the pi-focus event into the kernel's focus state; its
	// invalidation is what repaints the footer.
	ctx.resetRenderRequests();
	getRender().setRenderFocus(false);
	assert.ok(ctx.renderRequests() >= 1, "focus change invalidates and requests a render");
	const unfocusedLine = comp!.render(20)[0]!;
	assert.ok(unfocusedLine.includes("\x1b[38;2;247;118;142m"), "dimmed to unfocusedColor when unfocused");
	assert.equal(unfocusedLine.includes("\x1b[38;2;122;162;247m"), false);

	getRender().setRenderFocus(true);
	const backLine = comp!.render(20)[0]!;
	assert.ok(backLine.includes("\x1b[38;2;122;162;247m"), "blue again after refocus");
	assert.equal(backLine.includes("\x1b[38;2;247;118;142m"), false);
});

test("/pi-statusline focus reports focus config + event state", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({ render: { focus: { enabled: true } } });
	h.start(ctx);
	await h.pi.runCommand("focus", ctx.ctx);
	assert.match(ctx.lastNotification(), /^statusline focus: focused \| via pi-focus \(waiting for event\)/);
	h.pi.events.emit("pi-focus:change", { focused: false });
	await h.pi.runCommand("focus", ctx.ctx);
	assert.match(ctx.lastNotification(), /^statusline focus: unfocused \| via pi-focus \(event seen\)/);
	h.pi.events.emit("pi-focus:change", { focused: true });
	await h.pi.runCommand("focus", ctx.ctx);
	assert.match(ctx.lastNotification(), /^statusline focus: focused \| via pi-focus \(event seen\)/);

	// focus tracking disabled in the pi-status render config
	h.writeAgentRender({ render: { focus: { enabled: false } } });
	await h.pi.runCommand("focus", ctx.ctx);
	assert.match(ctx.lastNotification(), /^statusline focus: focused \| via pi-focus \(disabled\)/);
});

test("/pi-statusline:reset clears timing history and requests a render", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({
		render: { modules: { mytps: { source: "tps", format: "tps1", nullText: "0.0tok/s" } } },
	});
	h.writeAgentConfig({ lines: [{ full: ["mytps"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	await measureTurn(h, ctx);
	const measured = stripAnsi(comp!.render(40)[0]!);
	assert.match(measured, /\d+\.\dtok\/s/);
	assert.notEqual(measured, "0.0tok/s");
	ctx.resetRenderRequests();
	await h.pi.runCommand("", ctx.ctx, "pi-statusline:reset");
	assert.ok(ctx.lastNotification().includes("timing history reset"));
	assert.equal(stripAnsi(comp!.render(40)[0]!), "0.0tok/s");
	assert.ok(ctx.renderRequests() >= 1, "reset requests a render");
});

// ─── lifecycle forwarding ────────────────────────────────────────────────────
test("timing lifecycle chain (before_provider_request → message_start/update/end) yields a measured tps", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({
		render: { modules: { mytps: { source: "tps", format: "tps1", nullText: "0.0tok/s" } } },
	});
	h.writeAgentConfig({ lines: [{ full: ["mytps"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	assert.equal(stripAnsi(comp!.render(40)[0]!), "0.0tok/s");
	await measureTurn(h, ctx);
	const measured = stripAnsi(comp!.render(40)[0]!);
	assert.match(measured, /\d+\.\dtok\/s/);
	assert.notEqual(measured, "0.0tok/s");
});

test("the shell repaints on kernel invalidation and model_select only; session_shutdown clears requestRender", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({
		render: { modules: { mytps: { source: "tps", format: "tps1", nullText: "0.0tok/s" } } },
	});
	h.writeAgentConfig({ lines: [{ full: ["mytps"] }] });
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	await measureTurn(h, ctx);
	assert.notEqual(stripAnsi(comp!.render(40)[0]!), "0.0tok/s");

	// session lifecycle events are consumed by pi-status now: the shell does not listen
	for (const event of ["agent_start", "agent_settled", "thinking_level_select", "message_end"]) {
		ctx.resetRenderRequests();
		h.pi.emitLifecycle(event, { message: {} }, ctx.ctx);
		assert.equal(ctx.renderRequests(), 0, `${event} is not the shell's concern`);
	}
	// model change still repaints (kernel model source reads ctx.model at render time)
	ctx.resetRenderRequests();
	h.pi.emitLifecycle("model_select", {}, ctx.ctx);
	assert.ok(ctx.renderRequests() >= 1, "model_select requests a render");

	// kernel invalidation reaches the shell
	ctx.resetRenderRequests();
	getRender().setRenderState("gen");
	assert.ok(ctx.renderRequests() >= 1, "kernel invalidation requests a render");

	// a fresh session_start resets the kernel timing state (pi-status does this in production)
	h.start(ctx);
	const comp2 = ctx.installFooter();
	assert.ok(comp2);
	assert.equal(stripAnsi(comp2!.render(40)[0]!), "0.0tok/s");

	// shutdown clears requestRender; later events become harmless no-ops
	h.shutdown(ctx);
	ctx.resetRenderRequests();
	assert.doesNotThrow(() => h.pi.emitLifecycle("model_select", {}, ctx.ctx));
	assert.equal(ctx.renderRequests(), 0, "requestRender cleared after session_shutdown");
	assert.doesNotThrow(() => h.pi.emitLifecycle("message_end", { message: {} }, ctx.ctx));
});

test("pi-status render invalidation (state/focus) triggers the shell's tui.requestRender", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	const rm = getRender();
	ctx.resetRenderRequests();
	rm.setRenderState("gen");
	assert.ok(ctx.renderRequests() >= 1, "setRenderState notifies the shell");
	rm.setRenderState("idle");
	ctx.resetRenderRequests();
	rm.setRenderFocus(false);
	assert.ok(ctx.renderRequests() >= 1, "setRenderFocus notifies the shell");
	rm.setRenderFocus(true);
	comp!.dispose();
	ctx.resetRenderRequests();
	rm.setRenderState("gen");
	assert.equal(ctx.renderRequests(), 0, "unsubscribed after dispose");
	rm.setRenderState("idle");
});

test("stale footer dispose does not clear the newer footer's requestRender", { skip: noHooks }, async (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.start(ctx);
	const first = ctx.installFooter();
	assert.ok(first);
	await h.pi.runCommand("reload", ctx.ctx);
	const second = ctx.installFooter();
	assert.ok(second);
	assert.notEqual(first, second);
	first!.dispose();
	ctx.resetRenderRequests();
	h.pi.emitLifecycle("model_select", {}, ctx.ctx);
	assert.equal(ctx.renderRequests(), 1, "newer footer still receives render requests");
	h.pi.emitLifecycle("model_select", {}, ctx.ctx);
	assert.equal(ctx.renderRequests(), 2);
});

// ─── no render service / no sidebar config ───────────────────────────────────
test("no pi-statusline:render event service is registered", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	assert.equal(h.pi.events.listenerCount("pi-statusline:render"), 0);
	assert.deepEqual(h.pi.events.keys().filter((k) => k.startsWith("pi-statusline:render")), []);
	const ctx = h.makeCtx();
	h.start(ctx);
	assert.equal(h.pi.events.listenerCount("pi-statusline:render"), 0);
	assert.deepEqual(h.pi.events.keys().filter((k) => k.startsWith("pi-statusline:render")), []);
	const before = h.pi.events.emits.length;
	assert.doesNotThrow(() => h.pi.events.emit("pi-statusline:render", { requestId: "r1", width: 80, variant: "sidebar" }));
	const replies = h.pi.events.emits
		.slice(before)
		.filter((e) => e.event.startsWith("pi-statusline:render:reply:"));
	assert.equal(replies.length, 0);
});

test("deleted render-service / sidebar exports are gone; shell exports remain", { skip: noHooks }, () => {
	const mod = getModule() as unknown as Record<string, unknown>;
	for (const removed of [
		"RENDER_REQUEST_CHANNEL",
		"renderReplyChannel",
		"renderFooter",
		"resolveSidebarConfig",
		"resolveConfigFromLayers",
		"SIDEBAR_CONFIG_NAME",
	]) {
		assert.equal(removed in mod, false, `${removed} should be gone`);
	}
	assert.equal(mod.SHELL_CONFIG_NAME, "pi-statusline.json");
	assert.equal(typeof mod.resolveShellLines, "function");
	assert.equal(typeof mod.loadWebConfigLines, "function");
	assert.equal(typeof mod.default, "function");
});

test("pi-statusline-sidebar.json is never read", { skip: noHooks }, (t) => {
	const h = createHarness(t);
	const ctx = h.makeCtx();
	h.writeAgentRender({ render: { modules: { a: { source: "literal", text: "A-OK" } } } });
	writeJsonFile(join(h.agentDir, "pi-statusline-sidebar.json"), {
		lines: [{ full: ["evil"] }],
		modules: { evil: { source: "literal", text: "EVIL" } },
	});
	h.start(ctx);
	const comp = ctx.installFooter();
	assert.ok(comp);
	const lines = comp!.render(60);
	assert.deepEqual(lines, defaultLines(ctx, 60), "sidebar override file has no effect");
	assert.equal(lines.join("\n").includes("EVIL"), false);
});


test("loadWebConfigLines: plugin config uses the existing lines-only shell shape", { skip: noHooks }, () => {
	const mod = getModule();
	assert.equal(mod.WEB_CONFIG_ENV, "PI_STATUSLINE_WEB_CONFIG");
	const shippedPath = join(SELF_DIR, "pi-web", "config.json");
	const shipped = JSON.parse(readFileSync(shippedPath, "utf8"));
	assert.deepEqual(Object.keys(shipped), ["lines"], "plugin config only carries the existing `lines` key");
	const shippedLines = mod.loadWebConfigLines(shippedPath);
	assert.ok(shippedLines && shippedLines.length === 3, "shipped plugin config supplies web rows 2-4");
	// shipped rows mirror pi-status/config.json rows 2-4 (cwd/branch, tokens/ctx, timings)
	const renderConfig = JSON.parse(readFileSync(join(SELF_DIR, "..", "pi-status", "config.json"), "utf8"));
	assert.deepEqual(shippedLines, renderConfig.render.lines.slice(1));
	// missing / malformed / lines-less / non-object files yield undefined (fallback)
	const dir = mkdtempSync(join(tmpdir(), "pi-statusline-webcfg-"));
	try {
		const missing = join(dir, "missing.json");
		assert.equal(mod.loadWebConfigLines(missing), undefined);
		const bad = join(dir, "bad.json");
		writeRawFile(bad, "{ not json");
		assert.equal(mod.loadWebConfigLines(bad), undefined);
		const noLines = join(dir, "no-lines.json");
		writeJsonFile(noLines, { modules: { a: 1 }, other: true });
		assert.equal(mod.loadWebConfigLines(noLines), undefined);
		const badLines = join(dir, "bad-lines.json");
		writeJsonFile(badLines, { lines: "nope" });
		assert.equal(mod.loadWebConfigLines(badLines), undefined);
		const custom = join(dir, "custom.json");
		const lines = [{ left: ["cwd"], right: ["branch"] }];
		writeJsonFile(custom, { lines });
		assert.deepEqual(mod.loadWebConfigLines(custom), lines);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// ─── pi-web composer statusline publisher ────────────────────────────────────
test("web statusline snapshot is published for rpc/tui sessions and removed on shutdown", { skip: noHooks }, () => {
	const h = createHarness(test);
	const handle = h.makeCtx({ mode: "rpc", sessionId: "session-rpc", sessionName: "Web session" });
	h.start(handle);
	const store = new StatusStore(h.webStoreDir);
	const records = store.list();
	assert.equal(records.length, 1);
	const record = records[0]!;
	assert.equal(record.sessionId, "session-rpc");
	assert.equal(record.state, "idle");
	const web = record.card?.web;
	assert.ok(web && web.lines.length > 0, "published web card has lines");
	const flat = web.lines.flatMap((line) => [...(line.left ?? []), ...(line.right ?? []), ...(line.full ?? [])]);
	assert.equal(flat.some((item) => item.source === "state"), false, "animated state frames are stripped");
	assert.ok(flat.some((item) => item.key === "model" && item.text === "m"));
	assert.ok(flat.some((item) => item.key === "cwd"));
	assert.ok(flat.some((item) => item.key === "branch" && item.text === "main"));
	store.close();
	h.shutdown(handle);
	const after = new StatusStore(h.webStoreDir).list();
	assert.equal(after.length, 0);
});

test("web statusline honors the pi-statusline shell lines override", { skip: noHooks }, () => {
	const h = createHarness(test);
	h.writeAgentConfig({ lines: [{ left: ["model"], right: ["branch"] }] });
	const handle = h.makeCtx({ mode: "rpc", sessionId: "session-lines" });
	h.start(handle);
	const store = new StatusStore(h.webStoreDir);
	const web = store.list()[0]?.card?.web;
	store.close();
	assert.ok(web);
	assert.equal(web.lines.length, 1);
	assert.deepEqual((web.lines[0]?.left ?? []).map((item) => item.key), ["model"]);
	assert.deepEqual((web.lines[0]?.right ?? []).map((item) => item.key), ["branch"]);
});

test("web statusline honors plugin config lines override while the TUI footer stays unaffected", { skip: noHooks }, () => {
	const h = createHarness(test);
	h.writeAgentRender({
		render: {
			lines: [{ full: ["marker"] }],
			modules: {
				marker: { source: "literal", text: "ROW-OK" },
			},
		},
	});
	// TUI shell config renders the marker row; the web plugin config renders its own rows.
	h.writeAgentConfig({ lines: [{ full: ["marker"] }] });
	h.writeWebConfig({ lines: [{ left: ["model"], right: ["branch"] }] });
	const handle = h.makeCtx({ mode: "tui", sessionId: "session-webcfg" });
	h.start(handle);
	const store = new StatusStore(h.webStoreDir);
	const web = store.list()[0]?.card?.web;
	store.close();
	assert.ok(web);
	assert.equal(web.lines.length, 1);
	const flat = web.lines.flatMap((line) => [...(line.left ?? []), ...(line.right ?? []), ...(line.full ?? [])]);
	assert.equal(flat.some((item) => item.key === "marker"), false, "web override rows replace shell rows");
	assert.deepEqual((web.lines[0]?.left ?? []).map((item) => item.key), ["model"]);
	assert.deepEqual((web.lines[0]?.right ?? []).map((item) => item.key), ["branch"]);

	const comp = handle.installFooter();
	assert.ok(comp);
	const tuiLines = comp!.render(80).map(stripAnsi);
	assert.equal(tuiLines.length, 1, "TUI still renders the shell lines");
	assert.match(tuiLines[0]!, /ROW-OK/);
});

test("plugin config web lines fall back to shell lines / pi-status render lines when missing or without lines", { skip: noHooks }, () => {
	// Missing plugin config (harness env points at an isolated missing file) → shell lines apply to web.
	const h = createHarness(test);
	h.writeAgentConfig({ lines: [{ left: ["model"] }, { left: ["cwd"], right: ["branch"] }] });
	const handle = h.makeCtx({ mode: "rpc", sessionId: "session-fallback-shell" });
	h.start(handle);
	let store = new StatusStore(h.webStoreDir);
	let web = store.list()[0]?.card?.web;
	store.close();
	assert.ok(web);
	assert.equal(web.lines.length, 2, "shell lines used when plugin config is missing");
	assert.deepEqual((web.lines[0]?.left ?? []).map((item) => item.key), ["model"]);
	h.shutdown(handle);

	// Plugin config present but without a valid `lines` array → still falls back.
	const h2 = createHarness(test);
	h2.writeAgentConfig({ lines: [{ left: ["model"] }] });
	h2.writeWebConfig({ lines: "nope" });
	const handle2 = h2.makeCtx({ mode: "rpc", sessionId: "session-fallback-invalid" });
	h2.start(handle2);
	store = new StatusStore(h2.webStoreDir);
	web = store.list()[0]?.card?.web;
	store.close();
	assert.ok(web);
	assert.equal(web.lines.length, 1, "invalid plugin lines ignored → shell lines");
	assert.deepEqual((web.lines[0]?.left ?? []).map((item) => item.key), ["model"]);

	// Neither plugin config nor shell lines → pi-status render.lines.
	const h3 = createHarness(test);
	h3.writeAgentRender({
		render: {
			lines: [{ left: ["cwd"], right: ["branch"] }],
			modules: {
				cwd: { source: "session.cwd", color: "fg", truncate: "start", priority: 100 },
				branch: { source: "footer.branch", color: "green", priority: 60 },
			},
		},
	});
	const handle3 = h3.makeCtx({ mode: "rpc", sessionId: "session-fallback-render" });
	h3.start(handle3);
	store = new StatusStore(h3.webStoreDir);
	web = store.list()[0]?.card?.web;
	store.close();
	assert.ok(web);
	assert.equal(web.lines.length, 1);
	assert.deepEqual((web.lines[0]?.left ?? []).map((item) => item.key), ["cwd"]);
	assert.deepEqual((web.lines[0]?.right ?? []).map((item) => item.key), ["branch"]);
});

test("web config env override isolates tests from the shipped plugin config", { skip: noHooks }, () => {
	const h = createHarness(test);
	assert.equal(process.env.PI_STATUSLINE_WEB_CONFIG, h.webConfigPath, "harness points at an isolated temp config");
	// Default harness config file does not exist, so the shipped hide-first-row
	// config (pi-web/config.json lines 2-4) must not be applied.
	h.writeAgentConfig({ lines: [{ left: ["model"] }, { left: ["cwd"], right: ["branch"] }] });
	const handle = h.makeCtx({ mode: "rpc", sessionId: "session-env-isolation" });
	h.start(handle);
	const store = new StatusStore(h.webStoreDir);
	const web = store.list()[0]?.card?.web;
	store.close();
	assert.ok(web);
	assert.equal(web.lines.length, 2, "shipped plugin config is not read under test env");
	assert.deepEqual((web.lines[0]?.left ?? []).map((item) => item.key), ["model"]);
});

test("/pi-statusline reload picks up plugin web config changes", { skip: noHooks }, async () => {
	const h = createHarness(test);
	h.writeAgentRender({
		render: {
			lines: [{ full: ["marker"] }],
			modules: { marker: { source: "literal", text: "ROW-OK" } },
		},
	});
	h.writeAgentConfig({ lines: [{ full: ["marker"] }, { left: ["model"] }] });
	h.writeWebConfig({ lines: [{ left: ["model"] }] });
	const ctx = h.makeCtx({ mode: "rpc", sessionId: "session-reload-web" });
	h.start(ctx);
	const store = new StatusStore(h.webStoreDir);
	assert.equal(store.list()[0]?.card?.web?.lines.length, 1);
	h.writeWebConfig({ lines: [{ left: ["cwd"], right: ["branch"] }] });
	// cached until reload, even on an immediate publish trigger
	h.pi.emitLifecycle("model_select", {}, ctx.ctx);
	assert.deepEqual((store.list()[0]?.card?.web?.lines[0]?.left ?? []).map((item) => item.key), ["model"]);
	await h.pi.runCommand("reload", ctx.ctx);
	const reloaded = store.list()[0]?.card?.web;
	assert.deepEqual((reloaded?.lines[0]?.left ?? []).map((item) => item.key), ["cwd"], "reload republishes with the new web config");
	store.close();
});

test("web statusline is not published for non-interactive modes and follows the toggle", { skip: noHooks }, async () => {
	const h = createHarness(test);
	const printCtx = h.makeCtx({ mode: "print", sessionId: "session-print" });
	h.start(printCtx);
	assert.equal(new StatusStore(h.webStoreDir).list().length, 0);
	h.shutdown(printCtx);

	const ctx = h.makeCtx({ mode: "tui", sessionId: "session-toggle" });
	h.start(ctx);
	const store = new StatusStore(h.webStoreDir);
	assert.equal(store.list().length, 1);
	await h.pi.runCommand("", ctx.ctx);
	assert.equal(store.list().length, 0);
	await h.pi.runCommand("", ctx.ctx);
	assert.equal(store.list().length, 1);
	store.close();
});

test("web statusline toggle off→on works in rpc mode (no footer installed)", { skip: noHooks }, async () => {
	const h = createHarness(test);
	const ctx = h.makeCtx({ mode: "rpc", sessionId: "session-rpc-toggle" });
	h.start(ctx);
	assert.equal(ctx.setFooterCalls().length, 0, "rpc mode never installs a TUI footer");
	const store = new StatusStore(h.webStoreDir);
	assert.equal(store.list().length, 1);

	await h.pi.runCommand("", ctx.ctx);
	assert.ok(ctx.lastNotification().includes("statusline disabled"));
	assert.equal(store.list().length, 0);

	await h.pi.runCommand("", ctx.ctx);
	assert.ok(ctx.lastNotification().includes("statusline enabled"));
	assert.equal(store.list().length, 1);
	assert.equal(ctx.footerFactory(), null, "rpc mode toggle-on still installs no footer");
	store.close();
});

test("web statusline publisher never throws when the runtime store dir is unwritable", { skip: noHooks }, async () => {
	const h = createHarness(test);
	const blocker = join(h.root, "not-a-dir");
	writeFileSync(blocker, "x");
	process.env.PI_STATUSLINE_WEB_STORE_DIR = join(blocker, "statusline");
	const ctx = h.makeCtx({ mode: "rpc", sessionId: "session-unwritable" });
	assert.doesNotThrow(() => h.start(ctx));
	await assert.doesNotReject(() => h.pi.runCommand("", ctx.ctx));
	assert.ok(ctx.lastNotification().includes("statusline disabled"));
	await assert.doesNotReject(() => h.pi.runCommand("", ctx.ctx));
	assert.ok(ctx.lastNotification().includes("statusline enabled"));
});

test("web statusline republishes when the session title changes", { skip: noHooks }, () => {
	const h = createHarness(test);
	const ctx = h.makeCtx({ mode: "rpc", sessionId: "session-title", sessionName: "First title" });
	h.start(ctx);
	const store = new StatusStore(h.webStoreDir);
	assert.equal(store.list()[0]?.title, "First title");

	ctx.ctx.sessionManager.getSessionName = () => "Renamed title";
	// model_select triggers an immediate publish (and the 1s timer would too)
	h.pi.emitLifecycle("model_select", {}, ctx.ctx);
	assert.equal(store.list()[0]?.title, "Renamed title");
	store.close();
});

test("web statusline publishes waiting as renderState with a primary state placeholder", { skip: noHooks }, () => {
	const h = createHarness(test);
	const handle = h.makeCtx({ mode: "rpc", sessionId: "session-waiting" });
	try {
		h.start(handle);
		// The render kernel reports the derived `waiting` while the main session
		// is idle with an in-flight subagent; the invalidation republishes.
		getRender().setRenderState("waiting");
		const store = new StatusStore(h.webStoreDir);
		const record = store.list()[0];
		assert.ok(record);
		assert.equal(record.renderState, "waiting");
		// `state` must stay a primary idle|gen|done literal: older readers reject
		// an unknown state and delete the record.
		assert.equal(record.state, "idle");
		const web = record.card?.web;
		assert.ok(web && web.lines.length > 0);
		const flat = web.lines.flatMap((line) => [...(line.left ?? []), ...(line.right ?? []), ...(line.full ?? [])]);
		assert.equal(flat.some((item) => item.source === "state"), false, "animated state frames stay stripped");
		store.close();
	} finally {
		getRender().setRenderState("idle");
		h.shutdown(handle);
	}
});
