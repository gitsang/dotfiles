import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { StatusStore, defaultStatusStoreDirectory } from "../pi-status/store.ts";
import { updateProject } from "./kanban/projects.ts";
import type { CardSnapshot } from "../pi-status/store.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

// index.ts (and ../pi-status/render.ts) value-import the pi host packages.
// Map both to data-URL stubs so the module imports under plain `node --test`.
const CODING_STUB_SOURCE = [
	"export const CONFIG_DIR_NAME = \".pi\";",
	"export function getAgentDir() {",
	"\treturn process.env.PI_PANEL_TEST_AGENT_DIR ?? \"/nonexistent-pi-agent-dir\";",
	"}",
	"export function buildSessionContext(branch) {",
	"\treturn { messages: [] };",
	"}",
	"export function estimateTokens(message) {",
	"\treturn 0;",
	"}",
	"",
].join("\n");
const TUI_STUB_SOURCE = [
	"const ANSI_RE = /\\x1b\\[[0-9;]*m/g;",
	"export function visibleWidth(text) {",
	"\treturn [...String(text).replace(ANSI_RE, \"\")].length;",
	"}",
	"export function truncateToWidth(text, width, ellipsis = \"…\") {",
	"\tconst value = String(text);",
	"\tif (visibleWidth(value) <= width) return value;",
	"\tconst ell = visibleWidth(ellipsis) <= width ? ellipsis : \"\";",
	"\tconst chars = [...value.replace(ANSI_RE, \"\")];",
	"\tconst keep = Math.max(0, width - visibleWidth(ell));",
	"\treturn chars.slice(0, keep).join(\"\") + ell;",
	"}",
	"",
].join("\n");
// kanban-tool.ts imports "typebox" (the pi extension loader aliases it to the
// host's TypeBox). Resolve it from the installed pi release; if this machine has
// no pi install, fall back to a stub that only builds plain objects.
const TYPEBOX_STUB_SOURCE = [
	"const build = (schema) => (options) => ({ ...schema, ...(options ?? {}) });",
	"const object = (properties, options) => ({ type: \"object\", properties, ...(options ?? {}) });",
	"export const Type = {",
	"\tObject: object,",
	"\tOptional: (schema) => ({ ...schema, optional: true }),",
	"\tString: build({ type: \"string\" }),",
	"\tNumber: build({ type: \"number\" }),",
	"\tInteger: build({ type: \"integer\" }),",
	"\tBoolean: build({ type: \"boolean\" }),",
	"\tArray: (items, options) => ({ type: \"array\", items, ...(options ?? {}) }),",
	"\tUnsafe: (schema, options) => ({ ...schema, ...(options ?? {}) }),",
	"};",
	"",
].join("\n");
const TYPEBOX_STUB_URL = "data:text/javascript," + encodeURIComponent(TYPEBOX_STUB_SOURCE);

function typeboxEntry(): string | undefined {
	const candidates: string[] = [];
	const fromEnv = process.env.PI_TYPEBOX_ENTRY;
	if (typeof fromEnv === "string" && fromEnv.length > 0) candidates.push(fromEnv);
	const releases = join(homedir(), ".pi", "agent", "install", "releases");
	try {
		for (const name of readdirSync(releases).sort().reverse()) {
			candidates.push(join(releases, name, "node_modules", "typebox", "build", "index.mjs"));
		}
	} catch {
		// no pi install tree here
	}
	candidates.push(join(homedir(), ".pi", "agent", "npm", "node_modules", "typebox", "build", "index.mjs"));
	return candidates.find((candidate) => existsSync(candidate));
}

const CODING_STUB_URL = "data:text/javascript," + encodeURIComponent(CODING_STUB_SOURCE);
const TUI_STUB_URL = "data:text/javascript," + encodeURIComponent(TUI_STUB_SOURCE);
const hooksAvailable = typeof registerHooks === "function";

type ExtensionFactory = (pi: unknown) => void;
type IndexModule = typeof import("./index.ts");

let extension: ExtensionFactory | undefined;
let indexModule: IndexModule | undefined;

if (hooksAvailable) {
	registerHooks({
		resolve(specifier, context, nextResolve) {
			if (specifier === "@earendil-works/pi-coding-agent") {
				return { url: CODING_STUB_URL, shortCircuit: true };
			}
			if (specifier === "@earendil-works/pi-tui") {
				return { url: TUI_STUB_URL, shortCircuit: true };
			}
			if (specifier === "typebox") {
				const entry = typeboxEntry();
				return {
					url: entry === undefined ? TYPEBOX_STUB_URL : pathToFileURL(entry).href,
					shortCircuit: true,
				};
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

function readJson(name: string): Record<string, unknown> {
	const raw = readFileSync(join(EXT_DIR, name), "utf8");
	const parsed = JSON.parse(raw);
	assert.ok(parsed && typeof parsed === "object" && !Array.isArray(parsed));
	return parsed as Record<string, unknown>;
}

const SIDEBAR_DEFAULTS = {
	enabled: true,
	width: 34,
	allSessions: true,
	exitWhenEmptySeconds: 600,
	renderer: "daemon",
};

for (const name of ["config.json", "config.example.json"]) {
	test(`${name} ships the sidebar defaults`, () => {
		const config = readJson(name);
		const sidebar = config.sidebar as Record<string, unknown> | undefined;
		assert.ok(sidebar && typeof sidebar === "object", "sidebar block present");
		assert.deepEqual(sidebar, SIDEBAR_DEFAULTS);
		assert.equal(Object.hasOwn(sidebar, "allWindows"), false);
	});
}

test("config.example.json documents the panel blocks, precedence and command", () => {
	const example = readJson("config.example.json");
	for (const key of ["enabled", "store", "sidebar"]) {
		assert.ok(key in example, `missing top-level key: ${key}`);
	}
	assert.equal(typeof example._comment, "string");
	const comment = example._comment as string;
	assert.match(comment, /pi-panel\.json/);
	assert.match(comment, /pi-panel \[enable\|disable\|reload\|toggle\]/);
	assert.match(comment, /pi-status/);
	assert.match(comment, /renderer/);
	assert.match(comment, /sidebar-ui\.json/);
});

test("config.json ships the documented top-level keys", () => {
	const config = readJson("config.json");
	assert.equal(config.enabled, true);
	assert.deepEqual(config.store, {});
	assert.deepEqual(config.sidebar, SIDEBAR_DEFAULTS);
});

interface FakeEvents {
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
	getArgumentCompletions?: (prefix: string) => Array<{ value: string; label: string }> | null;
	handler: (args: string, ctx: unknown) => Promise<void> | void;
}

interface FakeTool {
	name: string;
	description?: string;
	parameters?: unknown;
	outputSchema?: unknown;
	execute?: (toolCallId: string, params: unknown, signal: unknown, onUpdate: unknown, ctx: unknown) => Promise<unknown>;
}

interface FakePi {
	events: FakeEvents;
	on(name: string, handler: LifecycleHandler): () => void;
	registerCommand(name: string, def: CommandDef): void;
	registerTool(tool: FakeTool): void;
	getCommands(): Array<{ name: string }>;
	emitLifecycle(name: string, event: unknown, ctx: unknown): void;
	commandNames(): string[];
	getCommand(name: string): CommandDef | undefined;
	toolNames(): string[];
	getTool(name: string): FakeTool | undefined;
	runCommand(args: string, ctx: unknown): Promise<void>;
	runNamedCommand(name: string, args: string, ctx: unknown): Promise<void>;
}

interface FakeCtx {
	hasUI: boolean;
	mode: string;
	cwd: string;
	model: { id: string; contextWindow: number };
	sessionManager: {
		getSessionId(): string;
		getSessionName(): string;
		getBranch(): unknown[];
		getCwd(): string;
	};
	ui: {
		notify(message: string, level?: string): void;
	};
	isProjectTrusted(): boolean;
	getContextUsage(): unknown;
}

function createFakeEvents(): FakeEvents {
	const listeners = new Map<string, Set<(data: unknown) => void>>();
	return {
		on(event, handler) {
			let set = listeners.get(event);
			if (!set) {
				set = new Set();
				listeners.set(event, set);
			}
			set.add(handler);
			return () => {
				set.delete(handler);
				if (set.size === 0) listeners.delete(event);
			};
		},
		emit(event, data) {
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
	const tools = new Map<string, FakeTool>();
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
		registerTool(tool) {
			tools.set(tool.name, tool);
		},
		getCommands() {
			return [...commands.keys()].map((name) => ({ name }));
		},
		emitLifecycle(name, event, ctx) {
			for (const handler of [...(lifecycle.get(name) ?? [])]) handler(event, ctx);
		},
		async runCommand(args, ctx) {
			await this.runNamedCommand("pi-panel:sidebar", args, ctx);
		},
		async runNamedCommand(name, args, ctx) {
			const def = commands.get(name);
			if (!def) throw new Error(`${name} command not registered`);
			await def.handler(args, ctx);
		},
		commandNames() {
			return [...commands.keys()];
		},
		getCommand(name) {
			return commands.get(name);
		},
		toolNames() {
			return [...tools.keys()];
		},
		getTool(name) {
			return tools.get(name);
		},
	};
}

interface FakeCtxOptions {
	mode?: string;
	hasUI?: boolean;
	cwd?: string;
	sessionId?: string;
	sessionName?: string;
	contextUsage?: unknown;
	projectTrusted?: boolean;
}

function createFakeCtx(options: FakeCtxOptions = {}): {
	ctx: FakeCtx;
	notifications: Array<{ message: string; level: string }>;
} {
	const notifications: Array<{ message: string; level: string }> = [];
	const sessionId = options.sessionId ?? "session-1";
	const sessionName = options.sessionName ?? "";
	const branch: unknown[] = [];
	const cwd = options.cwd ?? process.cwd();
	const ctx: FakeCtx = {
		hasUI: options.hasUI ?? true,
		mode: options.mode ?? "tui",
		cwd,
		model: { id: "test-model", contextWindow: 200000 },
		sessionManager: {
			getSessionId: () => sessionId,
			getSessionName: () => sessionName,
			getBranch: () => branch,
			getCwd: () => cwd,
		},
		ui: {
			notify(message, level) {
				notifications.push({ message, level: level ?? "info" });
			},
		},
		isProjectTrusted: () => options.projectTrusted ?? true,
		getContextUsage: () => options.contextUsage ?? { tokens: 4000, contextWindow: 200000, percent: 2 },
	};
	return { ctx, notifications };
}

function writeGlobalConfig(agentDir: string, config: unknown): void {
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "pi-panel.json"), `${JSON.stringify(config)}\n`, "utf8");
}

function writeProjectConfig(cwd: string, config: unknown): void {
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	writeFileSync(join(cwd, ".pi", "pi-panel.json"), `${JSON.stringify(config)}\n`, "utf8");
}

function writeRenderConfig(agentDir: string, marker: string): void {
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(agentDir, "pi-status.json"),
		`${JSON.stringify({
			render: {
				modules: { mark: { source: "literal", text: marker } },
				lines: [{ full: ["mark"] }],
			},
		})}\n`,
		"utf8",
	);
}

function recordPath(storeDir: string): string {
	return join(storeDir, `${process.pid}.json`);
}

function readRecord(storeDir: string): Record<string, unknown> | null {
	const path = recordPath(storeDir);
	if (!existsSync(path)) return null;
	return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function publishRecord(storeDir: string, sessionId: string, state: "idle" | "gen" | "done" = "idle"): void {
	const store = new StatusStore(storeDir);
	try {
		store.publish({ sessionId, state });
	} finally {
		store.close();
	}
}

function startSession(pi: FakePi, ctx: FakeCtx, agentDir: string): void {
	process.env.PI_PANEL_TEST_AGENT_DIR = agentDir;
	pi.emitLifecycle("session_start", {}, ctx);
}

interface SavedEnv {
	TMUX: string | undefined;
	TMUX_PANE: string | undefined;
	PI_PANEL_TEST_AGENT_DIR: string | undefined;
	PI_STATUS_TEST_EXT_CONFIG: string | undefined;
	PI_CODING_AGENT_DIR: string | undefined;
	PATH: string | undefined;
	FAKE_TMUX_LOG: string | undefined;
	FAKE_TMUX_PANES: string | undefined;
}

function saveEnv(): SavedEnv {
	return {
		TMUX: process.env.TMUX,
		TMUX_PANE: process.env.TMUX_PANE,
		PI_PANEL_TEST_AGENT_DIR: process.env.PI_PANEL_TEST_AGENT_DIR,
		PI_STATUS_TEST_EXT_CONFIG: process.env.PI_STATUS_TEST_EXT_CONFIG,
		PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
		PATH: process.env.PATH,
		FAKE_TMUX_LOG: process.env.FAKE_TMUX_LOG,
		FAKE_TMUX_PANES: process.env.FAKE_TMUX_PANES,
	};
}

function restoreEnv(saved: SavedEnv): void {
	const values: Record<keyof SavedEnv, string | undefined> = saved;
	for (
		const key of [
			"TMUX",
			"TMUX_PANE",
			"PI_PANEL_TEST_AGENT_DIR",
			"PI_STATUS_TEST_EXT_CONFIG",
			"PI_CODING_AGENT_DIR",
			"PATH",
			"FAKE_TMUX_LOG",
			"FAKE_TMUX_PANES",
		] as const
	) {
		const value = values[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

interface Harness {
	root: string;
	agentDir: string;
	storeDir: string;
	shutdown(pi: FakePi, ctx: FakeCtx): void;
}

// Each test gets its own temp agent dir (with a per-test store directory so
// same-process pid records never collide across tests) and tmux-free env.
function createHarness(t: { after(fn: () => void): void }): Harness {
	const saved = saveEnv();
	delete process.env.TMUX;
	delete process.env.TMUX_PANE;
	delete process.env.PI_PANEL_TEST_AGENT_DIR;
	delete process.env.FAKE_TMUX_PANES;
	const root = mkdtempSync(join(tmpdir(), "pi-panel-"));
	const agentDir = join(root, "agent");
	const storeDir = join(root, "store");
	// Keep the shipped pi-status/config.json render section (the extension layer,
	// which overrides the global layer's `lines` wholesale) out of these tests.
	process.env.PI_STATUS_TEST_EXT_CONFIG = join(root, "no-extension-config.json");
	// pi-panel/sidebar.ts reads piState frames host-free from $PI_CODING_AGENT_DIR
	// (the real getAgentDir() fallback), so point it at the temp agent dir too.
	process.env.PI_CODING_AGENT_DIR = agentDir;
	writeGlobalConfig(agentDir, { store: { directory: storeDir } });
	const shutdowns: Array<() => void> = [];
	t.after(() => {
		for (const fn of shutdowns.reverse()) {
			try {
				fn();
			} catch {
				// Best-effort teardown.
			}
		}
		rmSync(root, { recursive: true, force: true });
		restoreEnv(saved);
	});
	return {
		root,
		agentDir,
		storeDir,
		shutdown(pi, ctx) {
			shutdowns.push(() => {
				pi.emitLifecycle("session_shutdown", {}, ctx);
			});
		},
	};
}

interface FakeTmux {
	logPath: string;
	calls(): string[][];
	commands(name: string): string[][];
	clear(): void;
	setPanes(lines: string[]): void;
}

// Shadow `tmux` on PATH with a recording shim so wiring tests can assert the
// exact argv the extension hands tmux without a real tmux server. The shim never
// executes run-shell commands, so no daemon is actually spawned. Call it after
// createHarness: its teardown restores PATH, FAKE_TMUX_LOG, TMUX and TMUX_PANE.
function installFakeTmux(root: string): FakeTmux {
	const binDir = join(root, "bin");
	mkdirSync(binDir, { recursive: true });
	const logPath = join(root, "tmux.log");
	writeFileSync(logPath, "", "utf8");
	const scriptPath = join(binDir, "tmux");
	const script = [
		"#!/bin/sh",
		"if [ -n \"$FAKE_TMUX_LOG\" ]; then",
		"\t{ printf 'CALL'; for arg in \"$@\"; do printf '\\t%s' \"$arg\"; done; printf '\\n'; } >> \"$FAKE_TMUX_LOG\"",
		"fi",
		"case \"$1\" in",
		"\tdisplay-message) printf '%s\\n' '@3' ;;",
		"\tsplit-window) printf '%s\\n' '%9' ;;",
		"\tlist-panes)",
		"\t\tif [ -n \"$FAKE_TMUX_PANES\" ]; then printf '%s\\n' \"$FAKE_TMUX_PANES\"; fi ;;",
		"esac",
		"exit 0",
		"",
	].join("\n");
	writeFileSync(scriptPath, script, { mode: 0o755 });
	process.env.PATH = `${binDir}:${process.env.PATH ?? ""}`;
	process.env.FAKE_TMUX_LOG = logPath;
	delete process.env.FAKE_TMUX_PANES;
	process.env.TMUX = "/tmp/tmux-1000/default,42,0";
	process.env.TMUX_PANE = "%1";
	const read = (): string[][] => {
		const raw = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
		return raw
			.split("\n")
			.filter((line) => line.length > 0)
			.map((line) => line.split("\t").slice(1));
	};
	return {
		logPath,
		calls: read,
		commands(name: string): string[][] {
			return read().filter((args) => args[0] === name);
		},
		clear(): void {
			writeFileSync(logPath, "", "utf8");
		},
		setPanes(lines: string[]): void {
			process.env.FAKE_TMUX_PANES = lines.join("\n");
		},
	};
}

// ---------------------------------------------------------------------------
// Pure exports
// ---------------------------------------------------------------------------

test("PANEL_SUBCOMMANDS, panelCompletions and constants", { skip: noHooks }, () => {
	const mod = getModule();
	assert.deepEqual([...mod.PANEL_SUBCOMMANDS], ["enable", "disable", "reload", "toggle"]);
	assert.equal(mod.CARD_RENDER_INTERVAL_MS, 1000);
	assert.equal(mod.PANEL_SIDEBAR_WIDTH_MIN, 4);
	assert.equal(mod.PANEL_SIDEBAR_WIDTH_MAX, 500);
	assert.deepEqual(mod.panelCompletions(""), [
		{ value: "enable", label: "enable" },
		{ value: "disable", label: "disable" },
		{ value: "reload", label: "reload" },
		{ value: "toggle", label: "toggle" },
	]);
	assert.deepEqual(mod.panelCompletions("re"), [{ value: "reload", label: "reload" }]);
	assert.deepEqual(mod.panelCompletions("en"), [{ value: "enable", label: "enable" }]);
	assert.deepEqual(mod.panelCompletions("TOGGLE"), [{ value: "toggle", label: "toggle" }]);
	assert.equal(mod.panelCompletions("zz"), null);
});

test("computeCardWidth clamps and falls back on non-finite input", { skip: noHooks }, () => {
	const { computeCardWidth } = getModule();
	assert.equal(computeCardWidth(4), 8);
	assert.equal(computeCardWidth(10), 8);
	assert.equal(computeCardWidth(12), 8);
	assert.equal(computeCardWidth(13), 9);
	assert.equal(computeCardWidth(30), 26);
	assert.equal(computeCardWidth(34), 30);
	assert.equal(computeCardWidth(34.9), 30);
	assert.equal(computeCardWidth(500), 496);
	assert.equal(computeCardWidth(Number.NaN), 30);
	assert.equal(computeCardWidth(Number.POSITIVE_INFINITY), 30);
	assert.equal(computeCardWidth(-1), 8);
});

test("isTuiContext accepts only interactive TUI contexts", { skip: noHooks }, () => {
	const { isTuiContext } = getModule();
	const check = (hasUI: boolean, mode: string): boolean =>
		isTuiContext({ hasUI, mode } as Parameters<typeof isTuiContext>[0]);
	assert.equal(check(true, "tui"), true);
	assert.equal(check(true, "print"), false);
	assert.equal(check(false, "tui"), false);
	assert.equal(check(false, "print"), false);
});

test("DEFAULTS and resolveConfig fill documented defaults", { skip: noHooks }, () => {
	const mod = getModule();
	assert.equal(mod.DEFAULTS.enabled, true);
	assert.equal(typeof mod.DEFAULTS.store.directory, "string");
	assert.ok(mod.DEFAULTS.store.directory.length > 0);
	assert.deepEqual(mod.DEFAULTS.sidebar, SIDEBAR_DEFAULTS);
	const resolved = mod.resolveConfig({});
	assert.equal(resolved.enabled, true);
	assert.deepEqual(resolved.sidebar, SIDEBAR_DEFAULTS);
	assert.ok(resolved.store.directory.length > 0);
});

test("resolveConfig clamps sidebar width and exitWhenEmptySeconds and falls back on garbage", { skip: noHooks }, () => {
	const { resolveConfig } = getModule();
	const width = (value: unknown): number =>
		resolveConfig({ sidebar: { width: value as number } }).sidebar.width;
	assert.equal(width(1), 4);
	assert.equal(width(3), 4);
	assert.equal(width(4), 4);
	assert.equal(width(34.9), 34);
	assert.equal(width(500), 500);
	assert.equal(width(501), 500);
	assert.equal(width(999), 500);
	assert.equal(width(-1), 4);
	assert.equal(width("40"), 34);
	assert.equal(width(Number.NaN), 34);
	assert.equal(width(Number.POSITIVE_INFINITY), 34);

	const exitAfter = (value: unknown): number =>
		resolveConfig({ sidebar: { exitWhenEmptySeconds: value as number } }).sidebar
			.exitWhenEmptySeconds;
	assert.equal(exitAfter(-5), 0);
	assert.equal(exitAfter(0), 0);
	assert.equal(exitAfter(1e20), Number.MAX_SAFE_INTEGER);
	assert.equal(exitAfter("x"), 600);

	const resolved = resolveConfig({
		enabled: "yes" as unknown as boolean,
		sidebar: {
			enabled: "yes" as unknown as boolean,
			allSessions: 1 as unknown as boolean,
		},
	});
	assert.equal(resolved.enabled, true);
	assert.deepEqual(resolved.sidebar, SIDEBAR_DEFAULTS);

	assert.equal(resolveConfig({ store: { directory: "" } }).store.directory, defaultStatusStoreDirectory());

	// Legacy allWindows keys and unknown garbage are ignored without error.
	for (const value of [false, true, "yes", 0, null, undefined]) {
		const legacy = resolveConfig({ sidebar: { allWindows: value as boolean } });
		assert.deepEqual(legacy.sidebar, SIDEBAR_DEFAULTS);
		assert.equal("allWindows" in legacy.sidebar, false);
	}
	for (const bad of [null, "x", 42, []]) {
		const merged = { enabled: undefined, sidebar: bad as never, store: bad as never };
		const resolved = resolveConfig(merged as never);
		assert.equal(resolved.enabled, true);
		assert.deepEqual(resolved.sidebar, SIDEBAR_DEFAULTS);
	}
});

test("resolveConfig resolves sidebar.renderer to daemon unless explicitly local", { skip: noHooks }, () => {
	const { resolveConfig, toRenderer, mergeConfig } = getModule();
	const renderer = (value: unknown): string =>
		resolveConfig({ sidebar: { renderer: value as string } }).sidebar.renderer;
	assert.equal(renderer("daemon"), "daemon");
	assert.equal(renderer("local"), "local");
	for (const invalid of [undefined, null, "", "LOCAL", "Local", "daemonish", "x", 1, true, {}, []]) {
		assert.equal(renderer(invalid), "daemon", `renderer=${String(invalid)}`);
	}
	assert.equal(toRenderer("local"), "local");
	assert.equal(toRenderer("daemon"), "daemon");
	assert.equal(toRenderer(undefined), "daemon");
	assert.equal(toRenderer({ renderer: "local" }), "daemon");
	// A project layer can opt out of the extension default without touching the rest.
	const merged = mergeConfig(
		{ sidebar: { renderer: "daemon" } },
		{ sidebar: { renderer: "local" } },
	);
	assert.equal(resolveConfig(merged).sidebar.renderer, "local");
});

test("mergeConfig deep-merges store and sidebar across layers", { skip: noHooks }, () => {
	const { mergeConfig, resolveConfig } = getModule();
	const merged = mergeConfig(
		{ store: { directory: "/a" }, sidebar: { width: 40 } },
		{ store: { directory: "/b" }, sidebar: { enabled: false } },
	);
	assert.equal(merged.store?.directory, "/b");
	assert.equal(merged.sidebar?.width, 40);
	assert.equal(merged.sidebar?.enabled, false);
	assert.deepEqual(resolveConfig(merged).sidebar, {
		enabled: false,
		width: 40,
		allSessions: true,
		exitWhenEmptySeconds: 600,
		renderer: "daemon",
	});
	assert.equal(mergeConfig({ enabled: false }, null).enabled, false);

	// A malformed override layer is ignored without throwing.
	const malformed = mergeConfig(
		{ sidebar: { width: 40 } },
		{ sidebar: "x" as never, store: 42 as never },
	);
	const resolved = resolveConfig(malformed);
	assert.equal(resolved.sidebar.width, 40);
});

test("sameCard compares width and lines safely", { skip: noHooks }, () => {
	const { sameCard } = getModule();
	const a: CardSnapshot = { width: 30, lines: ["a", "b"] };
	assert.equal(sameCard(undefined, undefined), true);
	assert.equal(sameCard(a, { width: 30, lines: ["a", "b"] }), true);
	assert.equal(sameCard(a, undefined), false);
	assert.equal(sameCard(undefined, a), false);
	assert.equal(sameCard(a, { width: 31, lines: ["a", "b"] }), false);
	assert.equal(sameCard(a, { width: 30, lines: ["a"] }), false);
	assert.equal(sameCard(a, { width: 30, lines: ["a", "c"] }), false);
	const web = { version: 1 as const, lines: [] };
	const withWeb: CardSnapshot = { ...a, web };
	assert.equal(sameCard(withWeb, { ...a, web }), true);
	assert.equal(sameCard(withWeb, a), false);
	assert.equal(sameCard(withWeb, { ...a, web: { version: 1, lines: [{ full: [] }] } }), false);
});

test("loadConfig layers defaults, global, extension config and trusted project", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	process.env.PI_PANEL_TEST_AGENT_DIR = harness.agentDir;
	const { loadConfig } = getModule();
	const { ctx } = createFakeCtx({ cwd: harness.root });

	// Harness global pi-panel.json sets store.directory; PP/config.json supplies
	// sidebar defaults.
	let resolved = loadConfig(ctx);
	assert.equal(resolved.store.directory, harness.storeDir);
	assert.deepEqual(resolved.sidebar, SIDEBAR_DEFAULTS);

	// Extension config.json wins over the global layer for keys it ships...
	writeGlobalConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		sidebar: { width: 40 },
	});
	assert.equal(loadConfig(ctx).sidebar.width, 34);

	// ...but a trusted project layer overrides config.json.
	writeProjectConfig(harness.root, { sidebar: { width: 44, allSessions: false } });
	resolved = loadConfig(ctx);
	assert.equal(resolved.sidebar.width, 44);
	assert.equal(resolved.sidebar.allSessions, false);

	// Untrusted projects are ignored.
	const untrusted = createFakeCtx({ cwd: harness.root, projectTrusted: false }).ctx;
	assert.equal(loadConfig(untrusted).sidebar.width, 34);

	// Malformed layers are ignored.
	writeFileSync(join(harness.root, ".pi", "pi-panel.json"), "{not json", "utf8");
	writeFileSync(join(harness.agentDir, "pi-panel.json"), "[]", "utf8");
	resolved = loadConfig(ctx);
	assert.deepEqual(resolved.sidebar, SIDEBAR_DEFAULTS);
	assert.equal(resolved.store.directory, defaultStatusStoreDirectory());
});

// ---------------------------------------------------------------------------
// Session lifecycle: ensure-all + card publisher
// ---------------------------------------------------------------------------

test("non-TUI sessions publish nothing and never touch tmux", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		hasUI: false,
		mode: "print",
		cwd: harness.root,
		sessionId: "child",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
	assert.deepEqual(tmux.calls(), []);
	pi.emitLifecycle("session_shutdown", {}, ctx);
});

test("session_start with sidebar enabled spawns the ensure-all daemon via run-shell -b", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-ensure" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const shell = shells[0] ?? [];
	assert.equal(shell.length, 3);
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false);
	const command = shell[2] ?? "";
	assert.equal(command.startsWith(process.execPath), true, command);
	assert.equal(command.includes("TMUX_PANE="), false, command);
	assert.equal(command.includes(join(EXT_DIR, "sidebar-cli.ts")), true, command);
	assert.equal(command.includes("ensure-all"), true, command);
	assert.equal(command.includes(`--store ${harness.storeDir}`), true, command);
	assert.equal(command.includes("--width 34"), true, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes("--all-sessions"), true, command);
	assert.equal(command.includes("--exit-when-empty 600"), true, command);
	// The shipped default config renders through the daemon.
	assert.equal(command.includes("--renderer daemon"), true, command);
});

test("session_start passes --renderer daemon unless sidebar.renderer is local", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	writeProjectConfig(harness.root, { sidebar: { renderer: "local" } });
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-renderer-local" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const command = shells[0]?.[2] ?? "";
	assert.equal(command.includes("ensure-all"), true, command);
	assert.equal(command.includes("--renderer"), false, command);
});

test("session_start passes --session to ensure-all when allSessions is false", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	writeProjectConfig(harness.root, { sidebar: { allSessions: false } });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-session-scope" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const command = shells[0]?.[2] ?? "";
	assert.equal(command.includes("--session"), true, command);
	assert.equal(command.includes("--all-sessions"), false, command);
});

test("session_start skips ensure-all when sidebar.enabled is false but still publishes card", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	writeProjectConfig(harness.root, { sidebar: { enabled: false, width: 44, allSessions: false } });
	publishRecord(harness.storeDir, "sess-sidebar-off");
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-sidebar-off" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	assert.deepEqual(tmux.commands("run-shell"), []);
	const record = readRecord(harness.storeDir);
	const card = record?.card as CardSnapshot;
	assert.ok(card, "card published");
	assert.equal(card.width, 40);
	assert.ok(card.lines.length > 0);
});

test("session_start skips activation entirely when top-level enabled is false", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	writeProjectConfig(harness.root, { enabled: false });
	publishRecord(harness.storeDir, "sess-disabled");
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-disabled" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	assert.deepEqual(tmux.commands("run-shell"), []);
	const record = readRecord(harness.storeDir);
	assert.equal(Object.hasOwn(record as object, "card"), false);
});

test("card publisher writes renderLines output into the store card", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-card");
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-card" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const card = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.ok(card, "card written");
	assert.equal(card.width, 30);
	assert.equal(card.lines.length, 4);
	for (const line of card.lines) {
		assert.equal(typeof line, "string");
	}
	assert.equal(card.lines.every((line) => line.length > 0), true);
	assert.ok(card.web, "structured web card published");
	assert.equal(card.web.version, 1);
	assert.ok(card.web.lines.length > 0, "web model carries lines");
	assert.equal(JSON.stringify(card.web).includes("\\u001b"), false);
});

test("card publisher uses the configured sidebar width", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	writeProjectConfig(harness.root, { sidebar: { width: 64 } });
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-width");
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-width" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const card = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.equal(card.width, 60);
});

test("card publisher waits for pi-status record and retries on pi-status:update", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-retry" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);

	publishRecord(harness.storeDir, "sess-retry");
	assert.equal(Object.hasOwn(readRecord(harness.storeDir) as object, "card"), false);

	pi.events.emit("pi-status:update", { directory: resolve(harness.storeDir), pid: process.pid });
	const card = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.ok(card, "card published after update event");
	assert.equal(card.width, 30);
});

test("pi-status:update only triggers for the same store directory and own pid", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-filter");
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-filter" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.ok(readRecord(harness.storeDir)?.card);

	const stale = { width: 30, lines: ["stale"] };
	const store = new StatusStore(harness.storeDir);
	try {
		store.publishCard(stale);
	} finally {
		store.close();
	}
	assert.deepEqual(readRecord(harness.storeDir)?.card, stale);

	// Wrong directory and other pid are ignored.
	pi.events.emit("pi-status:update", { directory: join(harness.root, "other"), pid: process.pid });
	assert.deepEqual(readRecord(harness.storeDir)?.card, stale);
	pi.events.emit("pi-status:update", { directory: resolve(harness.storeDir), pid: process.pid + 1 });
	assert.deepEqual(readRecord(harness.storeDir)?.card, stale);

	// Same directory with pid undefined or own pid refreshes the card.
	pi.events.emit("pi-status:update", { directory: resolve(harness.storeDir) });
	const refreshed = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.notDeepEqual(refreshed, stale);
	assert.equal(refreshed.width, 30);
});

test("card timer dedupes identical snapshots and republishes changed renders", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	writeRenderConfig(harness.agentDir, "MARKER-A");
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-timer");
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-timer" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const path = recordPath(harness.storeDir);
	const cardA = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.ok(cardA.lines.join("").includes("MARKER-A"), cardA.lines.join(""));
	const before = statSync(path, { bigint: true });

	await delay(1200);
	const deduped = statSync(path, { bigint: true });
	assert.equal(deduped.mtimeNs, before.mtimeNs, "identical timer render must not rewrite");
	assert.equal(deduped.ino, before.ino);

	// Change the render config (size change invalidates the cache); the timer
	// picks up the new lines on its next tick.
	writeRenderConfig(harness.agentDir, "MARKER-BB");
	await delay(1200);
	const cardB = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.ok(cardB.lines.join("").includes("MARKER-BB"), cardB.lines.join(""));
});

test("card publisher dedupes when only sub-second elapsed changes in the web model", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	mkdirSync(harness.agentDir, { recursive: true });
	writeFileSync(
		join(harness.agentDir, "pi-status.json"),
		`${JSON.stringify({
			render: {
				modules: { elapsed: { source: "task.elapsedTotal", format: "hms", color: "yellow" } },
				lines: [{ full: ["elapsed"] }],
			},
		})}\n`,
		"utf8",
	);
	const render = await import("../pi-status/render.ts");
	render.resetRenderConfigCache();
	let now = 10_000;
	render.setRenderClock(() => now);
	render.beginTurn();
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-elapsed");
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-elapsed" });
	harness.shutdown(pi, ctx);
	try {
		startSession(pi, ctx, harness.agentDir);
		const path = recordPath(harness.storeDir);
		const before = statSync(path, { bigint: true });
		now = 10_400;
		await delay(1200);
		const after = statSync(path, { bigint: true });
		assert.equal(after.mtimeNs, before.mtimeNs, "sub-second elapsed changes must not rewrite the card");
	} finally {
		render.finishTurn();
		render.setRenderClock(undefined);
		render.resetRenderConfigCache();
	}
});

test("card publisher republishes animated valueMap frames before the 1 s card timer", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	mkdirSync(harness.agentDir, { recursive: true });
	writeFileSync(
		join(harness.agentDir, "pi-status.json"),
		`${JSON.stringify({
			render: {
				modules: { spin: { source: "state", valueMap: { gen: ["0", "1", "2", "3", "4", "5", "6", "7"] } } },
				lines: [{ full: ["spin"] }],
			},
		})}\n`,
		"utf8",
	);
	const render = await import("../pi-status/render.ts");
	render.resetRenderConfigCache();
	render.setRenderState("gen");
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-animated");
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-animated" });
	harness.shutdown(pi, ctx);
	try {
		startSession(pi, ctx, harness.agentDir);
		const first = (readRecord(harness.storeDir)?.card as CardSnapshot).lines[0];
		assert.ok(first !== undefined);
		const deadline = Date.now() + 600;
		let changed = false;
		while (Date.now() < deadline && !changed) {
			await delay(40);
			const now = (readRecord(harness.storeDir)?.card as CardSnapshot).lines[0];
			changed = now !== first;
		}
		assert.equal(changed, true, "card must repaint as the valueMap frame advances");
	} finally {
		pi.emitLifecycle("session_shutdown", {}, ctx);
		render.setRenderState("idle");
		render.resetRenderConfigCache();
	}
});

test("session_shutdown clears the timer and leaves record, card and panes intact", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-shutdown");
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-shutdown" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	const before = readRecord(harness.storeDir);
	assert.ok(before?.card, "card published");
	const statBefore = statSync(recordPath(harness.storeDir), { bigint: true });
	const callsBefore = tmux.calls().length;

	pi.emitLifecycle("session_shutdown", {}, ctx);
	await delay(1150);
	const after = readRecord(harness.storeDir);
	assert.ok(after, "record kept");
	assert.deepEqual(after.card, before.card);
	assert.equal(statSync(recordPath(harness.storeDir), { bigint: true }).mtimeNs, statBefore.mtimeNs);
	assert.equal(tmux.calls().length, callsBefore, "shutdown must not touch tmux");
	assert.deepEqual(tmux.commands("kill-pane"), []);
});

// ---------------------------------------------------------------------------
// /pi-panel:sidebar command
// ---------------------------------------------------------------------------

test("pi-panel:sidebar command is registered with completions and no pi-panel command exists", { skip: noHooks }, () => {
	const mod = getModule();
	const pi = createFakePi();
	getExtension()(pi);
	assert.deepEqual(pi.commandNames(), ["pi-panel:sidebar", "pi-panel:kanban", "kanban"]);
	assert.equal(pi.commandNames().includes("pi-panel"), false);
	assert.equal(pi.getCommand("pi-panel"), undefined);
	assert.equal(mod.panelCommandName("sidebar"), "pi-panel:sidebar");
	assert.equal(mod.SIDEBAR_PANEL_ID, "sidebar");
	assert.equal(mod.PANEL_COMMAND_NAMESPACE, "pi-panel");
	assert.equal(mod.panelUsage("sidebar"), "usage: /pi-panel:sidebar [enable|disable|reload|toggle]");
	const command = pi.getCommand("pi-panel:sidebar");
	assert.ok(command, "pi-panel:sidebar registered");
	assert.equal(command.description, "pi-panel:sidebar: [enable|disable|reload|toggle]");
	const completions = command.getArgumentCompletions;
	assert.ok(completions, "pi-panel:sidebar declares completions");
	assert.deepEqual(completions("en"), [{ value: "enable", label: "enable" }]);
	assert.equal(completions("zz"), null);
});

test("pi-panel:sidebar refuses to run outside the TUI", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	// hasUI=true (print mode) can notify; headless contexts have no UI to notify.
	for (const options of [
		{ hasUI: true, mode: "print" },
		{ hasUI: false, mode: "tui" },
		{ hasUI: false, mode: "print" },
	]) {
		const { ctx, notifications } = createFakeCtx({
			...options,
			cwd: harness.root,
			sessionId: "sess-non-tui",
		});
		for (const args of ["enable", "disable", "reload", "toggle", ""]) {
			await pi.runCommand(args, ctx);
			if (options.hasUI) {
				assert.deepEqual(notifications[notifications.length - 1], {
					message: "pi-panel:sidebar: unavailable outside the TUI",
					level: "warning",
				});
			}
		}
		if (!options.hasUI) assert.equal(notifications.length, 0);
	}
	assert.deepEqual(tmux.calls(), []);
});

test("pi-panel:sidebar enable spawns ensure-all and is repeat-safe, case-insensitive and ignores extra words", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-enable",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	tmux.clear();
	notifications.length = 0;

	await pi.runCommand("enable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: enabled",
		level: "info",
	});
	await pi.runCommand("enable", ctx);
	await pi.runCommand("  ENABLE  now please ", ctx);
	assert.equal(notifications.length, 3);
	assert.equal(notifications[2].message, "pi-panel:sidebar: enabled");
	assert.equal(notifications[2].level, "info");

	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 3);
	for (const shell of shells) {
		assert.equal(shell[1], "-b");
		const command = shell[2] ?? "";
		assert.equal(command.includes(join(EXT_DIR, "sidebar-cli.ts")), true, command);
		assert.equal(command.includes("ensure-all"), true, command);
		assert.equal(command.includes(`--store ${harness.storeDir}`), true, command);
		assert.equal(command.includes("--width 34"), true, command);
		assert.equal(command.includes("--all-windows"), true, command);
		assert.equal(command.includes("--all-sessions"), true, command);
		assert.equal(command.includes("--exit-when-empty 600"), true, command);
		assert.equal(command.includes("TMUX_PANE="), false, command);
	}

	await pi.runCommand("", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: enabled=true panes=no width=34\nusage: /pi-panel:sidebar [enable|disable|reload|toggle]",
		level: "info",
	});
});

test("pi-panel:sidebar disable closes all panes and flips enabled false without removing the record", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-disable");
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-disable",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	const card = readRecord(harness.storeDir)?.card;
	assert.ok(card, "card published before disable");
	tmux.clear();

	await pi.runCommand("disable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: disabled",
		level: "info",
	});
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	assert.equal(shells[0][1], "-b");
	assert.equal((shells[0][2] ?? "").includes("close-all"), true, shells[0][2]);

	await pi.runCommand("", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: enabled=false panes=no width=34\nusage: /pi-panel:sidebar [enable|disable|reload|toggle]",
		level: "info",
	});
	const record = readRecord(harness.storeDir);
	assert.ok(record, "record not removed by disable");
	assert.deepEqual(record.card, card);
});

test("pi-panel:sidebar reload restarts the daemon and resets the render config cache without changing enabled", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	writeRenderConfig(harness.agentDir, "MARKER-A");
	const pi = createFakePi();
	getExtension()(pi);
	publishRecord(harness.storeDir, "sess-reload");
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-reload",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	const first = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.ok(first.lines.join("").includes("MARKER-A"), first.lines.join(""));
	tmux.clear();

	await pi.runCommand("disable", ctx);
	tmux.clear();
	await pi.runCommand("reload", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: reloaded",
		level: "info",
	});
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const command = shells[0][2] ?? "";
	assert.equal(command.includes("reload-all"), true, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes("--width 34"), true, command);
	assert.equal(command.includes("--all-sessions"), true, command);

	// enabled is unchanged by reload.
	await pi.runCommand("", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: enabled=false panes=no width=34\nusage: /pi-panel:sidebar [enable|disable|reload|toggle]",
		level: "info",
	});

	// reload clears the cached render config even when mtime and size are
	// restored after the edit.
	const renderPath = join(harness.agentDir, "pi-status.json");
	const st = statSync(renderPath);
	const second = readRecord(harness.storeDir);
	assert.ok(second);
	writeRenderConfig(harness.agentDir, "MARKER-B");
	const replaced = statSync(renderPath);
	if (replaced.size === st.size) {
		utimesSync(renderPath, st.atime, st.mtime);
	}
	await pi.runCommand("reload", ctx);
	pi.events.emit("pi-status:update", { directory: resolve(harness.storeDir), pid: process.pid });
	const updated = readRecord(harness.storeDir)?.card as CardSnapshot;
	assert.ok(updated.lines.join("").includes("MARKER-B"), updated.lines.join(""));
});

test("pi-panel:sidebar toggle opens when no sidebar pane exists and closes when one does", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-toggle",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	tmux.clear();
	notifications.length = 0;

	// No sidebar pane -> toggle opens.
	await pi.runCommand("toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: on",
		level: "info",
	});
	let shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	assert.equal((shells[0][2] ?? "").includes("ensure-all"), true);
	assert.equal(shells[0][2].includes("close-all"), false);

	// list-panes reports one sidebar pane -> toggle closes.
	tmux.clear();
	tmux.setPanes(["%5\t1"]);
	await pi.runCommand("toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: off",
		level: "info",
	});
	shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	assert.equal((shells[0][2] ?? "").includes("close-all"), true);
	const listCalls = tmux.commands("list-panes");
	assert.equal(listCalls.length, 1);
	const listArgs = listCalls[0] ?? [];
	// The recorder splits argv on tabs, so join the format string back.
	assert.deepEqual(
		[...listArgs.slice(0, 3), listArgs.slice(3).join("\t")],
		["list-panes", "-a", "-F", "#{pane_id}\t#{@pi_sidebar}"],
	);

	await pi.runCommand("", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: enabled=false panes=yes width=34\nusage: /pi-panel:sidebar [enable|disable|reload|toggle]",
		level: "info",
	});
});

test("pi-panel:sidebar warns when tmux is unavailable but still flips enabled", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-no-tmux",
	});
	const usage = "usage: /pi-panel:sidebar [enable|disable|reload|toggle]";

	await pi.runCommand("enable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: enabled (tmux unavailable)",
		level: "warning",
	});
	await pi.runCommand("", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: `pi-panel:sidebar: enabled=true panes=no width=34\n${usage}`,
		level: "info",
	});
	await pi.runCommand("disable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: disabled (tmux unavailable)",
		level: "warning",
	});
	await pi.runCommand("", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: `pi-panel:sidebar: enabled=false panes=no width=34\n${usage}`,
		level: "info",
	});
	await pi.runCommand("reload", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: reloaded (tmux unavailable)",
		level: "warning",
	});
	await pi.runCommand("toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: on (tmux unavailable)",
		level: "warning",
	});
});

test("pi-panel:sidebar unknown subcommand prints state with a warning level", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-unknown",
	});
	await pi.runCommand("frobnicate", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:sidebar: enabled=true panes=no width=34\nusage: /pi-panel:sidebar [enable|disable|reload|toggle]",
		level: "warning",
	});
});

test("panel table registers pi-panel:<id> for each entry and dispatches generically", { skip: noHooks }, async () => {
	const { registerPanels } = getModule();
	const pi = createFakePi();
	const calls: string[] = [];
	const makePanel = (id: string, width: number) => ({
		id,
		description: `pi-panel:${id}: [enable|disable|reload|toggle]`,
		completions: (prefix: string) =>
			prefix.trim() === "" ? [{ value: "enable", label: "enable" }] : null,
		commands: {
			enable: () => {
				calls.push(`${id}:enable`);
				return { word: "enabled", ok: true };
			},
			disable: () => {
				calls.push(`${id}:disable`);
				return { word: "disabled", ok: false };
			},
			toggle: () => {
				calls.push(`${id}:toggle`);
				return { word: "on", ok: true };
			},
			reload: () => {
				calls.push(`${id}:reload`);
				return { word: "reloaded", ok: false };
			},
			state: () => ({ enabled: true, panes: false, width }),
		},
	});
	registerPanels(pi, [makePanel("kanban", 20), makePanel("notes", 12)]);
	assert.deepEqual(pi.commandNames(), ["pi-panel:kanban", "pi-panel:notes"]);

	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban, "pi-panel:kanban registered");
	assert.equal(kanban.description, "pi-panel:kanban: [enable|disable|reload|toggle]");
	const completions = kanban.getArgumentCompletions;
	assert.ok(completions, "pi-panel:kanban declares completions");
	assert.deepEqual(completions(""), [{ value: "enable", label: "enable" }]);
	assert.equal(completions("x"), null);
	const notes = pi.getCommand("pi-panel:notes");
	assert.ok(notes, "pi-panel:notes registered");

	const { ctx, notifications } = createFakeCtx({ sessionId: "sess-panel-table" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];

	await kanban.handler("enable", ctx);
	assert.deepEqual(last(), { message: "pi-panel:kanban: enabled", level: "info" });
	await kanban.handler("toggle", ctx);
	assert.deepEqual(last(), { message: "pi-panel:kanban: on", level: "info" });
	await kanban.handler("disable", ctx);
	assert.deepEqual(last(), {
		message: "pi-panel:kanban: disabled (tmux unavailable)",
		level: "warning",
	});
	await kanban.handler("  RELOAD  extra words ", ctx);
	assert.deepEqual(last(), {
		message: "pi-panel:kanban: reloaded (tmux unavailable)",
		level: "warning",
	});
	await kanban.handler("", ctx);
	assert.deepEqual(last(), {
		message: "pi-panel:kanban: enabled=true panes=no width=20\nusage: /pi-panel:kanban [enable|disable|reload|toggle]",
		level: "info",
	});
	await kanban.handler("bogus", ctx);
	assert.deepEqual(last(), {
		message: "pi-panel:kanban: enabled=true panes=no width=20\nusage: /pi-panel:kanban [enable|disable|reload|toggle]",
		level: "warning",
	});
	await notes.handler("", ctx);
	assert.deepEqual(last(), {
		message: "pi-panel:notes: enabled=true panes=no width=12\nusage: /pi-panel:notes [enable|disable|reload|toggle]",
		level: "info",
	});
	assert.deepEqual(calls, ["kanban:enable", "kanban:toggle", "kanban:disable", "kanban:reload"]);

	// Non-TUI contexts get the per-panel warning; headless contexts stay silent.
	const print = createFakeCtx({ hasUI: true, mode: "print", sessionId: "sess-panel-print" });
	await kanban.handler("enable", print.ctx);
	assert.deepEqual(print.notifications[print.notifications.length - 1], {
		message: "pi-panel:kanban: unavailable outside the TUI",
		level: "warning",
	});
	const headless = createFakeCtx({ hasUI: false, mode: "print", sessionId: "sess-panel-headless" });
	await kanban.handler("enable", headless.ctx);
	assert.equal(headless.notifications.length, 0);
});

// ---------------------------------------------------------------------------
// kanban: the `kanban` tool, `/pi-panel:kanban` and its `/kanban` alias
// ---------------------------------------------------------------------------

/** A throwaway kanban root under the harness dir (never the real ~/.pi/agent/kanban). */
function kanbanRoot(harness: Harness, t: { after(fn: () => void): void }): string {
	const dir = join(harness.root, "kanban");
	const saved = process.env.PI_KANBAN_DIR;
	process.env.PI_KANBAN_DIR = dir;
	t.after(() => {
		if (saved === undefined) delete process.env.PI_KANBAN_DIR;
		else process.env.PI_KANBAN_DIR = saved;
	});
	return dir;
}

/** A stable project directory under the harness root (project id `project`). */
function kanbanProjectDir(harness: Harness): string {
	const dir = join(harness.root, "project");
	mkdirSync(dir, { recursive: true });
	return dir;
}

/**
 * The four label lists the v3 seed used to ship. A new project's board carries
 * no label list any more (Open/Closed only), so a test that asserts board lists
 * declares them on the project first.
 */
const STATE_LISTS = ["state::doing", "state::todo", "state::idea", "state::done"];

/** Give a registered project the four label lists, through the kernel registry. */
function withStateLists(root: string, id: string): void {
	const updated = updateProject(id, { board: { lists: STATE_LISTS } }, root);
	assert.equal(updated.ok, true, `updateProject failed: ${JSON.stringify(updated)}`);
}

test("the kanban tool and both kanban commands are registered at load, outside the TUI-only session_start guard", { skip: noHooks }, () => {
	const mod = getModule();
	const pi = createFakePi();
	getExtension()(pi);
	// no session_start has fired yet: tool + commands already exist
	assert.equal(pi.toolNames().includes("kanban"), true);
	assert.equal(pi.commandNames().includes("pi-panel:kanban"), true);
	assert.equal(pi.commandNames().includes("kanban"), true);
	assert.equal(mod.KANBAN_PANEL_ID, "kanban");
	assert.equal(mod.KANBAN_COMMAND_ALIAS, "kanban");

	const tool = pi.getTool("kanban");
	assert.ok(tool, "kanban tool registered");
	assert.equal(typeof tool.execute, "function");
	assert.equal(typeof tool.description, "string");

	const panel = pi.getCommand("pi-panel:kanban");
	assert.ok(panel, "pi-panel:kanban registered");
	assert.equal(
		panel.description,
		"pi-panel:kanban: [open|board|new|claim|release|close|reopen|delete|label|comment|projects|project|sync|lists|option|migrate]",
	);
	assert.equal(mod.panelUsage("kanban", mod.KANBAN_SUBCOMMANDS), "usage: /pi-panel:kanban [open|board|new|claim|release|close|reopen|delete|label|comment|projects|project|sync|lists|option|migrate]");
	const completions = panel.getArgumentCompletions;
	assert.ok(completions, "pi-panel:kanban declares completions");
	assert.deepEqual(completions(""), [...mod.KANBAN_SUBCOMMANDS].map((word: string) => ({ value: word, label: word })));
	// `cl` hits both claim and close
	assert.deepEqual(completions("cl"), [
		{ value: "claim", label: "claim" },
		{ value: "close", label: "close" },
	]);
	assert.deepEqual(completions("del"), [{ value: "delete", label: "delete" }]);
	assert.deepEqual(completions("PROJECT"), [
		{ value: "projects", label: "projects" },
		{ value: "project", label: "project" },
	]);
	assert.equal(completions("zz"), null);

	// the sidebar panel keeps its own completions and its byte-stable usage line
	assert.equal(mod.panelUsage("sidebar"), "usage: /pi-panel:sidebar [enable|disable|reload|toggle]");
	assert.deepEqual(mod.panelCompletions(""), [
		{ value: "enable", label: "enable" },
		{ value: "disable", label: "disable" },
		{ value: "reload", label: "reload" },
		{ value: "toggle", label: "toggle" },
	]);

	// the alias runs the very same dispatcher
	const alias = pi.getCommand("kanban");
	assert.ok(alias, "/kanban registered");
	assert.equal(alias.description, panel.description);
	assert.deepEqual(alias.getArgumentCompletions?.("bo"), [{ value: "board", label: "board" }]);

	// a non-TUI session_start leaves the registrations alone
	const { ctx } = createFakeCtx({ hasUI: false, mode: "print", sessionId: "sess-non-tui" });
	pi.emitLifecycle("session_start", {}, ctx);
	assert.equal(pi.toolNames().includes("kanban"), true);
	assert.equal(pi.commandNames().includes("pi-panel:kanban"), true);
});

test("registerPanelAlias leaves an existing /kanban command alone", { skip: noHooks }, () => {
	const { registerPanelAlias } = getModule();
	const pi = createFakePi();
	const existing = { description: "someone else's kanban", handler: async () => {} };
	pi.registerCommand("kanban", existing);
	const panel = {
		id: "kanban",
		description: "pi-panel:kanban: [open]",
		completions: () => null,
		run: () => {},
	};
	// the fake pi/ctx objects are structural stand-ins for the host types
	const registrar = pi as never;
	const def = panel as never;
	assert.equal(registerPanelAlias(registrar, def, "kanban"), false);
	assert.equal(pi.getCommand("kanban"), existing, "the host's own command wins");
	assert.equal(registerPanelAlias(registrar, def, "pi-kanban"), true);
	assert.equal(pi.commandNames().includes("pi-kanban"), true);
});

test("dispatchPanelCommand hands a subcommand panel the raw remainder", { skip: noHooks }, async () => {
	const { dispatchPanelCommand } = getModule();
	const calls: Array<[string, string]> = [];
	const panel = {
		id: "kanban",
		description: "pi-panel:kanban: [new|board]",
		subcommands: ["new", "board"],
		completions: () => null,
		run: (sub: string, rest: string) => {
			calls.push([sub, rest]);
		},
	};
	const { ctx, notifications } = createFakeCtx({ sessionId: "sess-dispatch" });
	const fakeCtx = ctx as never;
	const fakePanel = panel as never;
	await dispatchPanelCommand(fakePanel, "  NEW   a title with  spaces  ", fakeCtx);
	assert.deepEqual(calls, [["new", "a title with  spaces"]]);

	await dispatchPanelCommand(fakePanel, "", fakeCtx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:kanban: usage: /pi-panel:kanban [new|board]",
		level: "info",
	});
	await dispatchPanelCommand(fakePanel, "frobnicate", fakeCtx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:kanban: usage: /pi-panel:kanban [new|board]",
		level: "warning",
	});
	assert.equal(calls.length, 1, "unknown subcommands never reach run");

	// a throwing handler becomes a notification, never an exception
	const boom = {
		...panel,
		run: () => {
			throw new Error("boom");
		},
	};
	await dispatchPanelCommand(boom as never, "board", fakeCtx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-panel:kanban: boom",
		level: "warning",
	});
});

test("kanban board/new/claim/release/comment/label write as the human actor", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-writes" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban, "pi-panel:kanban registered");

	// a project is registered explicitly; an item never inherits one from the cwd
	await kanban.handler("new First task", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /new needs --project <id>/);

	await kanban.handler("project new Project --id project", ctx);
	assert.match(last()?.message ?? "", /^kanban: project project created \(Project\)/);
	assert.equal(last()?.level, "info");

	await kanban.handler("new --project project First task", ctx);
	assert.match(last()?.message ?? "", /^kanban: created project#1: First task$/);
	assert.equal(last()?.level, "info");

	// the human actor is $USER, never the agent's session id
	await kanban.handler("claim project#1", ctx);
	assert.match(last()?.message ?? "", /^kanban: project#1 assignees: human:/);
	await kanban.handler("comment project#1 looks fine", ctx);
	assert.equal(last()?.message, "kanban: commented on project#1 (1 comment)");

	await kanban.handler("label add project#1 state::doing", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: state::doing");
	// a scoped label replaces the item's label of its scope, a plain one is added
	await kanban.handler("label add project#1 state::done priority::high", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: state::done, priority::high");
	await kanban.handler("label rm project#1 priority::high", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: state::done");
	await kanban.handler("release project#1", ctx);
	assert.equal(last()?.message, "kanban: project#1 assignees: nobody");

	// and the stored item agrees: a human assignee/comment author
	const item = JSON.parse(readFileSync(join(root, "boards", "project", "items", "1.json"), "utf8")) as {
		assignees: string[];
		labels: string[];
		archived?: boolean;
	};
	assert.deepEqual(item.labels, ["state::done"], "the labels are whatever label add/rm wrote");
	assert.deepEqual(item.assignees, []);
	assert.equal(item.archived, undefined, "a label never closes an item");
	const comments = readFileSync(join(root, "boards", "project", "comments", "1.jsonl"), "utf8");
	assert.match(comments, /"kind":"human"/);
	assert.equal(comments.includes('"kind":"agent"'), false, "a human write must not be attributed to an agent");

	// readable errors, never throws
	await kanban.handler("claim project#9", ctx);
	assert.deepEqual(last(), { message: "kanban: item project#9 not found", level: "warning" });
	await kanban.handler("new", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /new needs a title/);
	await kanban.handler("label", ctx);
	assert.match(last()?.message ?? "", /label needs add\|rm/);
	assert.equal(last()?.level, "warning");
	await kanban.handler("label add project#1", ctx);
	assert.match(last()?.message ?? "", /needs at least one label/);
	assert.equal(last()?.level, "warning");
	await kanban.handler("comment project#1", ctx);
	assert.match(last()?.message ?? "", /comment needs text/);
	await kanban.handler("claim", ctx);
	assert.equal(last()?.level, "warning");
});

test("kanban board prints the column table and the alias runs the same handler", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-board" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];

	const kanban = pi.getCommand("pi-panel:kanban");
	const alias = pi.getCommand("kanban");
	assert.ok(kanban && alias);

	await kanban.handler("project new Project --id project", ctx);
	withStateLists(root, "project");
	await kanban.handler("new --project project Alpha", ctx);
	await alias?.handler("new --project project -- Beta", ctx);
	// `new` leaves the item label-less: give Alpha a label so it lands in its list
	await kanban.handler("label add project#1 state::todo", ctx);

	notifications.length = 0;
	await alias?.handler("board", ctx);
	const message = last()?.message ?? "";
	// 2 items, not 3: a card sits in Open AND in its state list
	assert.match(message, /^kanban project: 2 items \(open 2, state-doing 0, state-todo 1, state-idea 0, state-done 0\)/);
	assert.match(message, /Open \(2\):\n  project#1  Alpha  #state::todo\n  project#2  Beta/);
	assert.match(message, /Todo \(1\):\n  project#1  Alpha  #state::todo/);
	assert.equal(last()?.level, "info");

	await kanban.handler("board --limit 1", ctx);
	assert.match(last()?.message ?? "", /… 1 more/);

	await kanban.handler("projects", ctx);
	assert.match(last()?.message ?? "", /^kanban projects \(1\) in /);
	assert.match(last()?.message ?? "", /project: Project — 2 items/);
	assert.equal((last()?.message ?? "").includes("cwd "), false, "no cwd attribution any more");

	await kanban.handler("sync", ctx);
	assert.match(last()?.message ?? "", /^kanban sync: local only in v1 \(no remote sync\) — project/);
});

test("kanban close/reopen/delete run as the human actor and delete is guarded by --force", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-close" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const itemFile = (number: number): string => join(root, "boards", "project", "items", `${number}.json`);
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	await kanban.handler("project new Project --id project", ctx);
	withStateLists(root, "project");
	await kanban.handler("new --project project Alpha", ctx);
	await kanban.handler("new --project project Beta", ctx);
	await kanban.handler("new --project project Gamma", ctx);
	// `new` leaves an item label-less: put all three on the Todo list
	await kanban.handler("label add project#1 state::todo", ctx);
	await kanban.handler("label add project#2 state::todo", ctx);
	await kanban.handler("label add project#3 state::todo", ctx);

	// close hides the item and keeps it on disk (archived: true)
	await kanban.handler("close project#1", ctx);
	assert.equal(
		last()?.message,
		"kanban: closed project#1 (reopen with /pi-panel:kanban reopen project#1)",
	);
	assert.equal(last()?.level, "info");
	assert.equal(JSON.parse(readFileSync(itemFile(1), "utf8")).archived, true);

	// the default board hides it and counts it; --closed shows it again
	await kanban.handler("board", ctx);
	assert.match(last()?.message ?? "", /^kanban project: 2 items/);
	assert.match(last()?.message ?? "", /… 1 closed \(pass includeArchived: true, or show the Closed list\)/);
	await kanban.handler("board --closed", ctx);
	assert.match(last()?.message ?? "", /^kanban project: 3 items/);
	assert.match(last()?.message ?? "", /project#1  Alpha  #state::todo  \(closed\)/);
	// a trailing --closed works on `board` too
	await kanban.handler("board project --closed", ctx);
	assert.match(last()?.message ?? "", /^kanban project: 3 items/);

	// reopen restores it
	await kanban.handler("reopen project#1", ctx);
	assert.equal(last()?.message, "kanban: reopened project#1");
	assert.equal(JSON.parse(readFileSync(itemFile(1), "utf8")).archived, undefined);

	// delete on an open item is refused with a readable warning and writes nothing
	await kanban.handler("delete project#1", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /project#1 is not closed — close it first \(\/pi-panel:kanban close project#1\), or pass --force/);
	assert.equal(existsSync(itemFile(1)), true, "the refused delete removed nothing");

	// close then delete works; the delete is attributed to the human and the file is gone
	await kanban.handler("close project#1", ctx);
	await kanban.handler("delete project#1", ctx);
	assert.equal(last()?.message, "kanban: deleted project#1");
	assert.equal(last()?.level, "info");
	assert.equal(existsSync(itemFile(1)), false);
	const events = readFileSync(join(root, "boards", "project", "events.jsonl"), "utf8");
	assert.match(events, /"op":"delete"/);
	assert.match(events, /"kind":"human"/);

	// --force deletes an open item directly, whether leading or trailing
	await kanban.handler("delete --project project 2 --force", ctx);
	assert.equal(last()?.message, "kanban: deleted project#2");
	await kanban.handler("delete project#3 --force", ctx);
	assert.equal(last()?.message, "kanban: deleted project#3");
	assert.equal(existsSync(itemFile(2)), false);
	assert.equal(existsSync(itemFile(3)), false);

	// readable failures, never throws
	await kanban.handler("delete project#9", ctx);
	assert.deepEqual(last(), { message: "kanban: item project#9 not found", level: "warning" });
	await kanban.handler("close", ctx);
	assert.equal(last()?.level, "warning");
});

test("kanban -- force/--closed after `--` are escaped text, not flags", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-escape" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const itemFile = (number: number): string => join(root, "boards", "project", "items", `${number}.json`);
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	await kanban.handler("project new Project --id project", ctx);
	withStateLists(root, "project");
	await kanban.handler("new --project project Alpha", ctx);
	await kanban.handler("new --project project Beta", ctx);
	await kanban.handler("label add project#1 state::todo", ctx);
	await kanban.handler("label add project#2 state::todo", ctx);
	await kanban.handler("close project#1", ctx);

	// board: `--closed` before `--` still counts, after `--` it is just text
	await kanban.handler("board --closed project", ctx);
	assert.match(last()?.message ?? "", /^kanban project: 2 items/);
	assert.match(last()?.message ?? "", /project#1  Alpha  #state::todo  \(closed\)/);
	await kanban.handler("board project -- --closed", ctx);
	assert.match(last()?.message ?? "", /^kanban project: 1 item/);
	assert.match(last()?.message ?? "", /… 1 closed \(pass includeArchived: true, or show the Closed list\)/);

	// delete: `--force` after `--` does NOT force, so the open item is refused
	await kanban.handler("delete project#2 -- --force", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /project#2 is not closed/);
	assert.equal(existsSync(itemFile(2)), true, "the escaped --force did not delete the open item");

	// the same words before `--` do force the delete
	await kanban.handler("delete project#2 --force", ctx);
	assert.equal(last()?.message, "kanban: deleted project#2");
	assert.equal(existsSync(itemFile(2)), false);
});

test("kanban command parses flags only in the leading segment and keeps the body verbatim", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-args" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	await kanban.handler("project new Project --id project", ctx);

	// `--all` inside a quoted title is text, never a flag
	await kanban.handler('new --project project "title with --all inside"', ctx);
	assert.equal(last()?.message, 'kanban: created project#1: "title with --all inside"');

	// flags before the body still work, with or without `--`
	await kanban.handler("new --project project -- Dash title --all", ctx);
	assert.equal(last()?.message, "kanban: created project#2: Dash title --all");
	await kanban.handler("new --project=project Bare flag prefix", ctx);
	assert.equal(last()?.message, "kanban: created project#3: Bare flag prefix");

	// a comment body keeps `--all` / `--project foo` verbatim (no project lookup)
	await kanban.handler("comment project#1 please check --all the entries and --project foo too", ctx);
	assert.equal(last()?.message, "kanban: commented on project#1 (1 comment)");
	const comments = readFileSync(join(root, "boards", "project", "comments", "1.jsonl"), "utf8");
	assert.match(comments, /"body":"please check --all the entries and --project foo too"/);

	// `--` ends the flag segment, so a leading `--all` is a title
	await kanban.handler("new --project project -- --all title", ctx);
	assert.equal(last()?.message, "kanban: created project#4: --all title");

	// project CRUD through the slash command
	await kanban.handler("project new Yvault family --id yvault --repo git@github.com:org/yvault.git --path /tmp/yvault", ctx);
	assert.match(last()?.message ?? "", /^kanban: project yvault created \(Yvault family\)/);
	await kanban.handler("projects", ctx);
	assert.match(last()?.message ?? "", /yvault: Yvault family — 0 items/);
	assert.match(last()?.message ?? "", /repo: git@github\.com:org\/yvault\.git/);
	assert.match(last()?.message ?? "", /paths: \/tmp\/yvault/);
	await kanban.handler("project update yvault --name Yvault --desc the yvault family", ctx);
	assert.equal(last()?.message, "kanban: project yvault updated (Yvault)");
	await kanban.handler("project delete yvault", ctx);
	assert.equal(last()?.message, "kanban: project yvault deleted (0 items)");
	await kanban.handler("project delete nope", ctx);
	assert.match(last()?.message ?? "", /no kanban project "nope"/);
	await kanban.handler("project", ctx);
	assert.match(last()?.message ?? "", /^kanban projects \(1\) in /);
});

test("kanban open falls back to the board text outside the TUI and without tmux", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	// TUI, no tmux: the popup launcher falls back to the board text
	const tui = createFakeCtx({ cwd, sessionId: "sess-kanban-open" });
	await kanban.handler("project new Project --id project", tui.ctx);
	await kanban.handler("new --project project In the board", tui.ctx);
	tui.notifications.length = 0;
	await kanban.handler("open", tui.ctx);
	assert.equal(tui.notifications.length, 1);
	assert.match(tui.notifications[0].message, /kanban: tmux popup unavailable \(no TMUX_PANE\)/);
	assert.match(tui.notifications[0].message, /kanban project: 1 item/);
	assert.match(tui.notifications[0].message, /In the board/);
	assert.equal(tui.notifications[0].level, "info");

	// print/rpc mode with a UI: no popup, a hint plus the board text
	const print = createFakeCtx({ cwd, hasUI: true, mode: "print", sessionId: "sess-kanban-open" });
	await kanban.handler("open", print.ctx);
	assert.equal(print.notifications.length, 1);
	assert.match(print.notifications[0].message, /the board popup needs the TUI/);
	assert.match(print.notifications[0].message, /\/pi-panel:kanban board/);
	assert.match(print.notifications[0].message, /In the board/);

	// headless: nothing to notify, and nothing throws
	const headless = createFakeCtx({ cwd, hasUI: false, mode: "print", sessionId: "sess-kanban-open" });
	await kanban.handler("open", headless.ctx);
	assert.equal(headless.notifications.length, 0);

	// an unknown project is a readable warning
	await kanban.handler("open nope", tui.ctx);
	assert.deepEqual(tui.notifications[tui.notifications.length - 1], {
		message: 'kanban: no kanban project "nope" (available: project)',
		level: "warning",
	});
	assert.equal(existsSync(join(root, "boards", "project", "items", "1.json")), true);
});

test("kanban open in the TUI runs tmux display-popup with the kanban CLI argv", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-popup" });
	await pi.runNamedCommand("pi-panel:kanban", "project new Project --id project", ctx);
	await pi.runNamedCommand("pi-panel:kanban", "new --project project Popup me", ctx);
	tmux.clear();
	notifications.length = 0;

	await pi.runNamedCommand("pi-panel:kanban", "open", ctx);
	const popups = tmux.commands("display-popup");
	assert.equal(popups.length, 1);
	const argv = popups[0];
	assert.deepEqual(argv.slice(0, 13), [
		"display-popup",
		"-E",
		"-B",
		"-w",
		"90%",
		"-h",
		"90%",
		"-d",
		cwd,
		"-T",
		" kanban ",
		"-t",
		"%1",
	]);
	assert.equal(argv[13], "--");
	assert.equal(argv[14], process.execPath);
	assert.equal(argv[15], join(EXT_DIR, "kanban-cli.ts"));
	assert.deepEqual(argv.slice(16), ["tui", "--store", join(harness.root, "kanban"), "--project", "project"]);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "kanban: popup opened (project)",
		level: "info",
	});
});

test("kanban is disableable through the config and then says so", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	writeProjectConfig(cwd, { kanban: { enabled: false } });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-off", projectTrusted: true });
	await pi.runNamedCommand("pi-panel:kanban", "board", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "kanban: disabled (kanban.enabled is false in the pi-panel config)",
		level: "warning",
	});
});

test("kanban lists / option / migrate and label add-rm run as the human actor", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-lists" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const itemFile = (number: number): string => join(root, "boards", "project", "items", `${number}.json`);
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	await kanban.handler("project new Project --id project", ctx);
	await kanban.handler("new --project project Alpha", ctx);
	await kanban.handler("new --project project Beta", ctx);
	// Beta gets a label right away: the migration backfills state::todo onto
	// any item that has none, so a label-less item would always be "changed"
	await kanban.handler("label add project#2 state::todo", ctx);

	// label add writes the whole label list: a scoped label replaces the item's label
	// of that scope, a plain one is just added; label rm takes them off again
	await kanban.handler("label add project#1 state::doing", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: state::doing");
	await kanban.handler("label add project#1 state::idea", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: state::idea");
	await kanban.handler("label add project#1 verify", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: state::idea, verify");
	// a scoped rm drops the whole scope, a plain rm just that label
	await kanban.handler("label rm project#1 state::whatever", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: verify");
	await kanban.handler("label rm project#1 verify", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: (none)");
	// readable failures, never throws
	await kanban.handler("label", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /label needs add\|rm/);
	await kanban.handler("label bogus project#1 x", ctx);
	assert.equal(last()?.level, "warning");
	await kanban.handler("label add project#1", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /needs at least one label/);
	await kanban.handler("label add project#9 state::todo", ctx);
	assert.deepEqual(last(), { message: "kanban: item project#9 not found", level: "warning" });

	// closing is its own axis: a label patch never reopens (or closes) an item
	await kanban.handler("label add project#1 state::idea", ctx);
	await kanban.handler("close project#1", ctx);
	await kanban.handler("label add project#1 state::done", ctx);
	const closedItem = JSON.parse(readFileSync(itemFile(1), "utf8")) as {
		labels: string[];
		archived?: boolean;
		closedAt: number | null;
	};
	assert.deepEqual(closedItem.labels, ["state::done"]);
	assert.equal(closedItem.archived, true, "a label never reopens a closed item");
	assert.notEqual(closedItem.closedAt, null);

	// lists: every board list with counts, the List Options and the deduplicated total
	await kanban.handler("lists", ctx);
	const lists = last()?.message ?? "";
	assert.match(lists, /^kanban lists project: 2 items \(1 open, 1 closed\)/);
	assert.match(lists, /List Options: showOpenList=true {2}showClosedList=false/);
	assert.match(lists, /\n {2}open +Open +1 item\n/);
	assert.match(lists, /\n {2}closed +Closed +1 item {2}\(hidden: showClosedList is false\)\n/);
	assert.equal(last()?.level, "info");

	// option: flip a List Option, persisted on the project board
	await kanban.handler("option show-closed on", ctx);
	assert.equal(last()?.message, "kanban: project project List Options: showOpenList=true showClosedList=true");
	const projectsFile = JSON.parse(readFileSync(join(root, "projects.json"), "utf8")) as {
		projects: Array<{ id: string; board: { showOpenList: boolean; showClosedList: boolean } }>;
	};
	assert.equal(projectsFile.projects[0]?.board.showClosedList, true);
	assert.equal(projectsFile.projects[0]?.board.showOpenList, true);
	// `--project` may also come after the two words
	await kanban.handler("option show-open off --project project", ctx);
	assert.equal(last()?.message, "kanban: project project List Options: showOpenList=false showClosedList=true");
	await kanban.handler("option show-closed maybe", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /option needs show-open\|show-closed and on\|off/);

	// the board now renders the Closed list and no Open list
	await kanban.handler("board", ctx);
	assert.match(last()?.message ?? "", /Closed \(1\):\n {2}project#1 {2}Alpha/);
	assert.equal((last()?.message ?? "").includes("\nOpen ("), false);

	// migrate: dry-run reports only, the real run is idempotent
	await kanban.handler("migrate --dry-run", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate \(dry run\): 1 project, 0 items changed/);
	assert.match(last()?.message ?? "", /already migrated — nothing was written/);
	await kanban.handler("migrate", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate: 1 project, 0 items changed/);
	assert.equal(last()?.level, "info");
	await kanban.handler("migrate nope", ctx);
	assert.equal(last()?.level, "warning");
	assert.match(last()?.message ?? "", /no kanban project "nope"/);
});

test("kanban label add is not a close and the usage lists the subcommands", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-done" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	await kanban.handler("project new Project --id project", ctx);
	await kanban.handler("new --project project Alpha", ctx);
	await kanban.handler("label add project#1 state::done", ctx);
	assert.equal(last()?.message, "kanban: project#1 labels: state::done");
	const item = JSON.parse(readFileSync(join(root, "boards", "project", "items", "1.json"), "utf8")) as {
		labels: string[];
		closedAt: number | null;
		archived?: boolean;
	};
	assert.deepEqual(item.labels, ["state::done"]);
	assert.equal(item.closedAt, null, "state::done is an ordinary label, not a close");
	assert.equal(item.archived, undefined);

	const mod = getModule();
	const usage = mod.panelUsage("kanban", mod.KANBAN_SUBCOMMANDS);
	for (const sub of ["lists", "option", "migrate", "label"]) {
		assert.ok(mod.KANBAN_SUBCOMMANDS.includes(sub), `KANBAN_SUBCOMMANDS lists ${sub}`);
		assert.ok(usage.includes(sub), `usage names ${sub}`);
	}
	// there is no state-specific done and no move-to subcommand any more
	assert.equal(mod.KANBAN_SUBCOMMANDS.includes("done"), false);
	assert.equal(mod.KANBAN_SUBCOMMANDS.includes("move"), false);
});

test("kanban migrate --dry-run counts leading or trailing, and `--` escapes it (F1)", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-dryrun" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const boardDir = join(root, "boards", "demo");
	const itemFile = join(boardDir, "items", "1.json");
	const backups = join(root, "backups");
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	await kanban.handler("project new Demo --id demo", ctx);
	// make the store genuinely pre-v3 — the registry entry carries no `board` config
	// and there is no meta.json, so the HISTORICAL migration is what applies here
	const registryFile = join(root, "projects.json");
	const registry = JSON.parse(readFileSync(registryFile, "utf8")) as {
		projects: Array<Record<string, unknown>>;
	};
	delete registry.projects[0].board;
	writeFileSync(registryFile, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
	// forge a legacy item (no state:: label) so a real migration has something to do
	mkdirSync(join(boardDir, "items"), { recursive: true });
	writeFileSync(
		itemFile,
		`${JSON.stringify({ v: 1, number: 1, project: "demo", title: "Legacy", description: "", status: "doing", order: 1048576, assignees: [], labels: ["old"], links: [], comments: 0, createdAt: 1, updatedAt: 1, closedAt: null, rev: 1 })}\n`,
		"utf8",
	);
	const readItem = (): { labels: string[]; status: string; rev: number } =>
		JSON.parse(readFileSync(itemFile, "utf8"));
	const snapshot = (): string => readFileSync(itemFile, "utf8");

	// trailing `--dry-run` after the project word: reports only, writes nothing, no backup
	const before = snapshot();
	await kanban.handler("migrate demo --dry-run", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate \(dry run\): 1 project, 1 item changed/);
	assert.equal(last()?.level, "info");
	assert.equal(snapshot(), before, "the trailing --dry-run wrote nothing");
	assert.equal(existsSync(backups), false, "and took no backup");

	// leading `--dry-run` behaves the same
	await kanban.handler("migrate --dry-run demo", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate \(dry run\): 1 project, 1 item changed/);
	assert.equal(snapshot(), before);
	assert.equal(existsSync(backups), false);

	// after `--` the flag is escaped text: this is a REAL migration of `demo`
	await kanban.handler("migrate demo -- --dry-run", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate: 1 project, 1 item changed/);
	assert.deepEqual(readItem().labels, ["old", "state::doing"], "the escaped --dry-run migrated for real");
	assert.equal(existsSync(backups), true, "a real run backs the store up first");

	// and a real run is idempotent: the second call reports nothing to do
	await kanban.handler("migrate demo", ctx);
	assert.match(last()?.message ?? "", /already migrated — nothing was written/);
});

test("kanban migrate --dry-run with a project flag after the words also stays a dry run", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const root = kanbanRoot(harness, t);
	const cwd = kanbanProjectDir(harness);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ cwd, sessionId: "sess-kanban-dryrun2" });
	const last = (): { message: string; level: string } | undefined =>
		notifications[notifications.length - 1];
	const kanban = pi.getCommand("pi-panel:kanban");
	assert.ok(kanban);

	await kanban.handler("project new Demo --id demo", ctx);
	// a pre-v3 registry entry (no `board` config): the migration backfills the label
	const registryFile = join(root, "projects.json");
	const registry = JSON.parse(readFileSync(registryFile, "utf8")) as {
		projects: Array<Record<string, unknown>>;
	};
	delete registry.projects[0].board;
	writeFileSync(registryFile, `${JSON.stringify(registry, null, 2)}\n`, "utf8");
	const itemFile = join(root, "boards", "demo", "items", "1.json");
	mkdirSync(join(root, "boards", "demo", "items"), { recursive: true });
	writeFileSync(
		itemFile,
		`${JSON.stringify({ v: 1, number: 1, project: "demo", title: "Legacy", description: "", status: "todo", order: 1048576, assignees: [], labels: [], links: [], comments: 0, createdAt: 1, updatedAt: 1, closedAt: null, rev: 1 })}\n`,
		"utf8",
	);
	const before = readFileSync(itemFile, "utf8");
	// `--dry-run` first, then the project: still a dry run (leading flag segment)
	await kanban.handler("migrate --dry-run --project demo", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate \(dry run\): 1 project, 1 item changed/);
	assert.equal(readFileSync(itemFile, "utf8"), before);
	// flag order does not matter while only flags are given
	await kanban.handler("migrate --project demo --dry-run", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate \(dry run\): 1 project, 1 item changed/);
	assert.equal(readFileSync(itemFile, "utf8"), before);
	// no `--dry-run` at all: the migration really runs
	await kanban.handler("migrate --project demo", ctx);
	assert.match(last()?.message ?? "", /^kanban migrate: 1 project, 1 item changed/);
	assert.deepEqual(JSON.parse(readFileSync(itemFile, "utf8")).labels, ["state::todo"]);
});
