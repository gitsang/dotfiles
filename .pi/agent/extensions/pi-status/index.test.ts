import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { StatusStore, parseStatusRecord } from "./store.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

// index.ts value-imports the pi host package (CONFIG_DIR_NAME, getAgentDir);
// ExtensionAPI/ExtensionContext are type-only and erased before resolution.
// Map the host package to a data-URL stub so index.ts imports under plain
// `node --test`. The stub must keep exporting every runtime symbol index.ts
// imports from "@earendil-works/pi-coding-agent".
const STUB_SOURCE = [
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
const STUB_URL = "data:text/javascript," + encodeURIComponent(STUB_SOURCE);
// index.ts imports ./render.ts, which value-imports pi-tui for width helpers.
const TUI_STUB_SOURCE = [
	"const ANSI_RE = /\\x1b\\[[0-9;]*m/g;",
	"export function visibleWidth(s) {",
	"\treturn [...String(s).replace(ANSI_RE, \"\")].length;",
	"}",
	"export function truncateToWidth(s, max, ellipsis = \"…\") {",
	"\tconst str = String(s);",
	"\tif (visibleWidth(str) <= max) return str;",
	"\tif (max <= 0) return \"\";",
	"\tconst el = visibleWidth(ellipsis) <= max ? ellipsis : \"\";",
	"\tconst chars = [...str.replace(ANSI_RE, \"\")];",
	"\treturn chars.slice(0, Math.max(0, max - visibleWidth(el))).join(\"\") + el;",
	"}",
	"",
].join("\n");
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
				return { url: STUB_URL, shortCircuit: true };
			}
			if (specifier === "@earendil-works/pi-tui") {
				return { url: TUI_STUB_URL, shortCircuit: true };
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

for (const name of ["config.json", "config.example.json"]) {
	test(`${name} omits the removed sidebar and statusline blocks`, () => {
		const config = readJson(name);
		const tmux = config.tmux as Record<string, unknown> | undefined;
		assert.ok(tmux && typeof tmux === "object", "tmux block present");
		assert.equal(Object.hasOwn(tmux, "sidebar"), false);
		assert.equal(Object.hasOwn(config, "statusline"), false);
	});
}

test("config.example.json documents the top-level blocks and points at pi-panel", () => {
	const example = readJson("config.example.json");
	for (const key of ["enabled", "store", "tmux"]) {
		assert.ok(key in example, `missing top-level key: ${key}`);
	}
	assert.equal(typeof example._comment, "string");
	assert.match(example._comment as string, /pi-panel/);
	assert.doesNotMatch(example._comment as string, /pi-status:sidebar/);
	assert.doesNotMatch(example._comment as string, /tmux\.sidebar/);
});

test("config.json keeps the tmux block", () => {
	const config = readJson("config.json");
	const tmux = config.tmux as Record<string, unknown>;
	for (const key of ["enabled", "idle", "busy", "done", "activeGlyph", "inactiveGlyph"]) {
		assert.ok(key in tmux, `missing tmux key: ${key}`);
	}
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

interface FakePi {
	events: FakeEvents;
	on(name: string, handler: LifecycleHandler): () => void;
	registerCommand(name: string, def: CommandDef): void;
	emitLifecycle(name: string, event: unknown, ctx: unknown): void;
	commandNames(): string[];
	getCommand(name: string): CommandDef | undefined;
	runCommand(args: string, ctx: unknown): Promise<void>;
	runCommandNamed(name: string, args: string, ctx: unknown): Promise<void>;
}

interface FakeCtx {
	hasUI: boolean;
	mode: string;
	cwd: string;
	sessionManager: {
		getSessionId(): string;
		getSessionName(): string;
		getSessionFile(): string | undefined;
		getBranch(): unknown[];
	};
	ui: {
		notify(message: string, level?: string): void;
		setStatus(key: string, value: string | undefined): void;
	};
	isProjectTrusted(): boolean;
	getContextUsage?: unknown;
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
		async runCommand(args, ctx) {
			const def = commands.get("pi-status");
			if (!def) throw new Error("pi-status command not registered");
			await def.handler(args, ctx);
		},
		commandNames() {
			return [...commands.keys()];
		},
		getCommand(name) {
			return commands.get(name);
		},
		async runCommandNamed(name, args, ctx) {
			const def = commands.get(name);
			if (!def) throw new Error(`${name} command not registered`);
			await def.handler(args, ctx);
		},
	};
}

type ContextUsageImpl = unknown | (() => unknown);

interface FakeCtxOptions {
	mode?: string;
	hasUI?: boolean;
	cwd?: string;
	sessionId?: string;
	sessionName?: string;
	sessionFile?: string;
	branch?: unknown[];
	contextUsage?: ContextUsageImpl;
	projectTrusted?: boolean;
}

function createFakeCtx(options: FakeCtxOptions = {}): {
	ctx: FakeCtx;
	notifications: Array<{ message: string; level: string }>;
	statusCalls: Array<[string, string | undefined]>;
	branch: unknown[];
	setContextUsage(impl: ContextUsageImpl): void;
	/** Simulate a rename: the session manager's name is what `getSessionName()` reads. */
	setSessionName(name: string): void;
} {
	const notifications: Array<{ message: string; level: string }> = [];
	const statusCalls: Array<[string, string | undefined]> = [];
	const sessionId = options.sessionId ?? "session-1";
	let sessionName = options.sessionName ?? "";
	const branch: unknown[] = options.branch ?? [];
	const ctx: FakeCtx = {
		hasUI: options.hasUI ?? true,
		mode: options.mode ?? "tui",
		cwd: options.cwd ?? process.cwd(),
		sessionManager: {
			getSessionId: () => sessionId,
			getSessionName: () => sessionName,
			getSessionFile: () => options.sessionFile,
			getBranch: () => branch,
		},
		ui: {
			notify(message: string, level = "info") {
				notifications.push({ message, level });
			},
			setStatus(key: string, value: string | undefined) {
				statusCalls.push([key, value]);
			},
		},
		isProjectTrusted: () => options.projectTrusted ?? false,
	};
	// getContextUsage stays absent unless a test installs one, so unrelated tests
	// keep their historical record shape.
	const setContextUsage = (impl: ContextUsageImpl): void => {
		if (impl === undefined) {
			delete ctx.getContextUsage;
			return;
		}
		ctx.getContextUsage = typeof impl === "function" ? impl : () => impl;
	};
	setContextUsage(options.contextUsage);
	const setSessionName = (name: string): void => {
		sessionName = name;
	};
	return { ctx, notifications, statusCalls, branch, setContextUsage, setSessionName };
}

function assistantMessage(
	usage: Record<string, unknown> | undefined,
	costTotal?: unknown,
): Record<string, unknown> {
	return {
		type: "message",
		message: {
			role: "assistant",
			...(usage !== undefined ? { usage } : {}),
			...(costTotal !== undefined ? { cost: { total: costTotal } } : {}),
		},
	};
}

function usageOf(record: Record<string, unknown> | null): unknown {
	return record?.usage;
}

function contextOf(record: Record<string, unknown> | null): Record<string, unknown> {
	return (record?.context as Record<string, unknown> | undefined) ?? {};
}

function writeEnvConfig(agentDir: string, config: unknown): void {
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "pi-status.json"), `${JSON.stringify(config)}\n`, "utf8");
}

// Highest-precedence config layer: only read when the project is trusted.
function writeProjectConfig(cwd: string, config: unknown): void {
	mkdirSync(join(cwd, ".pi"), { recursive: true });
	writeFileSync(join(cwd, ".pi", "pi-status.json"), `${JSON.stringify(config)}\n`, "utf8");
}

function recordPath(storeDir: string): string {
	return join(storeDir, `${process.pid}.json`);
}

function readRecord(storeDir: string): Record<string, unknown> | null {
	const path = recordPath(storeDir);
	if (!existsSync(path)) return null;
	return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

function startSession(pi: FakePi, ctx: FakeCtx, agentDir: string): void {
	process.env.PI_STATUS_TEST_AGENT_DIR = agentDir;
	pi.emitLifecycle("session_start", {}, ctx);
}

interface SavedEnv {
	TMUX: string | undefined;
	TMUX_PANE: string | undefined;
	PI_STATUS_TEST_AGENT_DIR: string | undefined;
	PATH: string | undefined;
	FAKE_TMUX_LOG: string | undefined;
	FAKE_TMUX_PANES: string | undefined;
}

function saveEnv(): SavedEnv {
	return {
		TMUX: process.env.TMUX,
		TMUX_PANE: process.env.TMUX_PANE,
		PI_STATUS_TEST_AGENT_DIR: process.env.PI_STATUS_TEST_AGENT_DIR,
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
			"PI_STATUS_TEST_AGENT_DIR",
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
	delete process.env.PI_STATUS_TEST_AGENT_DIR;
	delete process.env.FAKE_TMUX_PANES;
	const root = mkdtempSync(join(tmpdir(), "pi-status-wiring-"));
	const agentDir = join(root, "agent");
	const storeDir = join(root, "store");
	// Hermetic wiring tests: the async-file subagent source must not scan the
	// machine's real pi-subagents temp scopes (the host machine may have live runs).
	writeEnvConfig(agentDir, { store: { directory: storeDir }, subagents: { asyncRoots: [] } });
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

function gitInit(dir: string): boolean {
	mkdirSync(dir, { recursive: true });
	const result = spawnSync("git", ["init", "-q", dir], { encoding: "utf8" });
	return result.status === 0;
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

// The fake tmux recorder joins argv with tabs, so an argument that itself
// contains a tab (the list-panes format string) spans several recorded args.
function panesQuery(args: string[]): string[] {
	return [...args.slice(0, 3), args.slice(3).join("\t")];
}

function subagentsOf(record: Record<string, unknown>): Array<Record<string, unknown>> {
	return (record.subagents as Array<Record<string, unknown>> | undefined) ?? [];
}

type FakeSession = ReturnType<typeof createFakeCtx>;

function startOn(harness: Harness, pi: FakePi, options: FakeCtxOptions = {}): FakeSession {
	const session = createFakeCtx(options);
	harness.shutdown(pi, session.ctx);
	startSession(pi, session.ctx, harness.agentDir);
	return session;
}

const SUBAGENT_CHANNELS = [
	"subagents:created",
	"subagents:started",
	"subagents:completed",
	"subagents:failed",
	"subagents:steered",
	"subagents:compacted",
	"subagents:ready",
];

test("isTuiContext accepts only interactive TUI contexts", { skip: noHooks }, () => {
	const { isTuiContext } = getModule();
	const check = (hasUI: boolean, mode: string): boolean =>
		isTuiContext({ hasUI, mode } as Parameters<typeof isTuiContext>[0]);
	assert.equal(check(true, "tui"), true);
	assert.equal(check(true, "print"), false);
	assert.equal(check(false, "tui"), false);
	assert.equal(check(false, "print"), false);
});

test("DEFAULTS and resolveConfig expose data, tmux-sink and subagents config", { skip: noHooks }, () => {
	const mod = getModule();
	assert.equal(mod.SB_PUBLISH_DEBOUNCE_MS, 200);
	assert.deepEqual(mod.DEFAULTS.tmux, {
		enabled: true,
		idle: "\ue22c",
		busy: "\uf110",
		done: "\uf00c",
		activeGlyph: "\ue795",
		inactiveGlyph: "\uf489",
	});
	assert.equal(Object.hasOwn(mod.DEFAULTS.tmux, "sidebar"), false);
	assert.equal(Object.hasOwn(mod.DEFAULTS, "statusline"), false);
	for (const removed of [
		"SIDEBAR_WIDTH_MIN",
		"SIDEBAR_WIDTH_MAX",
		"SIDEBAR_SUBCOMMANDS",
		"sidebarCompletions",
		"computeStatuslineWidth",
		"STATUSLINE_RENDER_CHANNEL",
		"STATUSLINE_REPLY_CHANNEL_PREFIX",
		"STATUSLINE_RENDER_TIMEOUT_MS",
		"STATUSLINE_RENDER_INTERVAL_MS",
	]) {
		assert.equal(removed in mod, false, `removed export still present: ${removed}`);
	}

	const resolved = mod.resolveConfig({});
	assert.deepEqual(resolved.tmux, mod.DEFAULTS.tmux);
	assert.equal(Object.hasOwn(resolved, "statusline"), false);
	assert.equal(typeof resolved.store.directory, "string");
	assert.ok(resolved.store.directory.length > 0);
	assert.equal(resolved.enabled, true);
	assert.deepEqual(resolved.subagents, {
		asyncRoots: mod.DEFAULTS.subagents.asyncRoots,
		busyOnRunning: true,
		busyPollMs: 1000,
		busyExitDelayMs: 1200,
		busyStaleMs: 900000,
		// The sidebar's subagent retention equals pi-subagents' TUI widget
		// retention (`completionRetentionMs` = 10 s), so both show one set.
		keepCompletedMs: 10000,
	});
	assert.ok(Array.isArray(resolved.subagents.asyncRoots));
	assert.ok(resolved.subagents.asyncRoots.length > 0);
});

test("resolveConfig ignores removed sidebar/statusline config keys", { skip: noHooks }, () => {
	const { resolveConfig } = getModule();
	const resolved = resolveConfig({
		tmux: { sidebar: { width: 40 } },
		statusline: { enabled: false, key: "x" },
	} as never);
	assert.equal("sidebar" in resolved.tmux, false);
	assert.equal(Object.hasOwn(resolved, "statusline"), false);
});

test("mergeConfig deep-merges store, tmux and subagents across layers", { skip: noHooks }, () => {
	const { mergeConfig, resolveConfig } = getModule();
	const merged = mergeConfig(
		{ store: { directory: "/a" }, tmux: { idle: "i", activeGlyph: "p" }, subagents: { asyncRoots: ["/x"] } },
		{ store: { directory: "/b" }, tmux: { busy: "b" }, subagents: { asyncRoots: ["/y"] } },
	);
	assert.equal(merged.store?.directory, "/b");
	assert.equal(merged.tmux?.idle, "i");
	assert.equal(merged.tmux?.busy, "b");
	assert.equal(merged.tmux?.activeGlyph, "p");
	assert.deepEqual(merged.subagents?.asyncRoots, ["/y"]);
	const resolved = resolveConfig(merged);
	assert.equal(resolved.store.directory, "/b");
	assert.equal(resolved.tmux.busy, "b");
	assert.deepEqual(resolved.subagents.asyncRoots, ["/y"]);
});

test("resolveConfig validates subagents.asyncRoots: empty array disables, junk falls back", { skip: noHooks }, () => {
	const { resolveConfig } = getModule();
	assert.deepEqual(resolveConfig({ subagents: { asyncRoots: [] } }).subagents.asyncRoots, []);
	assert.deepEqual(
		resolveConfig({ subagents: { asyncRoots: ["/tmp/x", "", 3, null] } as never }).subagents.asyncRoots,
		["/tmp/x"],
	);
	assert.deepEqual(
		resolveConfig({ subagents: { asyncRoots: "nope" } as never }).subagents.asyncRoots,
		[tmpdir()],
	);
});

test("resolveConfig validates the subagent busy keys: defaults on, junk falls back", { skip: noHooks }, () => {
	const { resolveConfig } = getModule();
	const defaults = resolveConfig({ subagents: { asyncRoots: [] } }).subagents;
	assert.equal(defaults.busyOnRunning, true);
	assert.equal(defaults.busyPollMs, 1000);
	assert.equal(defaults.busyExitDelayMs, 1200);
	assert.equal(defaults.busyStaleMs, 900000);
	assert.equal(defaults.keepCompletedMs, 10000, "a finished subagent lingers 10 s, like the pi-subagents TUI widget");

	const off = resolveConfig({
		subagents: { busyOnRunning: false, busyPollMs: 50, busyExitDelayMs: 0, busyStaleMs: 1000, keepCompletedMs: 0 },
	}).subagents;
	assert.equal(off.busyOnRunning, false);
	assert.equal(off.busyPollMs, 50);
	assert.equal(off.busyExitDelayMs, 0, "0 is a valid value (disables the exit linger)");
	assert.equal(off.busyStaleMs, 1000);
	assert.equal(off.keepCompletedMs, 0, "0 is a valid value (drop a finished row at once)");

	const longer = resolveConfig({ subagents: { asyncRoots: [], keepCompletedMs: 60000 } }).subagents;
	assert.equal(longer.keepCompletedMs, 60000);

	const junk = resolveConfig({
		subagents: {
			busyOnRunning: "yes",
			busyPollMs: -1,
			busyExitDelayMs: -5,
			busyStaleMs: "soon",
			keepCompletedMs: -5,
		} as never,
	}).subagents;
	assert.equal(junk.busyOnRunning, true, "non-boolean falls back to the default");
	assert.equal(junk.busyPollMs, 1000);
	assert.equal(junk.busyExitDelayMs, 1200, "a negative exit delay falls back to the default");
	assert.equal(junk.busyStaleMs, 900000);
	assert.equal(junk.keepCompletedMs, 10000, "a negative retention falls back to the default");

	const junkString = resolveConfig({ subagents: { asyncRoots: [], keepCompletedMs: "soon" } as never }).subagents;
	assert.equal(junkString.keepCompletedMs, 10000, "a non-numeric retention falls back to the default");
});

test("normalizeConfigLayer maps legacy flat fields to the tmux block", { skip: noHooks }, () => {
	const { normalizeConfigLayer, resolveConfig } = getModule();
	const legacy = {
		idle: "a",
		busy: "b",
		done: "c",
		tmuxGlyph: { activeGlyph: "p", inactiveGlyph: "q" },
	};
	const normalized = normalizeConfigLayer(legacy);
	assert.equal(normalized.tmux?.idle, "a");
	assert.equal(normalized.tmux?.busy, "b");
	assert.equal(normalized.tmux?.done, "c");
	assert.equal(normalized.tmux?.activeGlyph, "p");
	assert.equal(normalized.tmux?.inactiveGlyph, "q");

	const resolved = resolveConfig(normalized);
	assert.equal(resolved.tmux.idle, "a");
	assert.equal(resolved.tmux.busy, "b");
	assert.equal(resolved.tmux.done, "c");
	assert.equal(resolved.tmux.activeGlyph, "p");
	assert.equal(resolved.tmux.inactiveGlyph, "q");
});

test("non-TUI sessions publish nothing and never create a record", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		hasUI: false,
		mode: "print",
		cwd: harness.root,
		sessionId: "child",
		branch: [assistantMessage({ input: 500, output: 250, cacheRead: 10, cacheWrite: 5 }, 0.9)],
		contextUsage: { tokens: 4000, contextWindow: 200000, percent: 2 },
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
	assert.equal(readRecord(harness.storeDir), null);
	pi.emitLifecycle("message_end", { message: { role: "assistant" } }, ctx);
	pi.emitLifecycle("before_provider_request", {}, ctx);
	pi.emitLifecycle("agent_settled", {}, ctx);
	assert.equal(readRecord(harness.storeDir), null);
	assert.equal(notifications.length, 0);
	pi.emitLifecycle("session_shutdown", {}, ctx);
	assert.equal(readRecord(harness.storeDir), null);
});

test("non-TUI session cannot clobber or remove the parent record", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const parentPi = createFakePi();
	getExtension()(parentPi);
	const parent = createFakeCtx({
		cwd: harness.root,
		sessionId: "parent",
		sessionName: "Parent",
	});
	harness.shutdown(parentPi, parent.ctx);
	startSession(parentPi, parent.ctx, harness.agentDir);
	const initial = readRecord(harness.storeDir);
	assert.ok(initial, "parent record exists");
	assert.equal(initial.sessionId, "parent");
	assert.equal(initial.state, "idle");
	assert.equal(initial.cwd, harness.root);
	assert.equal(initial.title, "Parent");

	const childPi = createFakePi();
	getExtension()(childPi);
	const child = createFakeCtx({
		hasUI: false,
		mode: "print",
		cwd: harness.root,
		sessionId: "child",
	});
	harness.shutdown(childPi, child.ctx);
	startSession(childPi, child.ctx, harness.agentDir);
	childPi.emitLifecycle("before_provider_request", {}, child.ctx);
	childPi.emitLifecycle("session_shutdown", {}, child.ctx);

	const preserved = readRecord(harness.storeDir);
	assert.ok(preserved, "parent record still exists");
	assert.equal(preserved.sessionId, "parent");
	assert.equal(preserved.state, "idle");
	assert.equal(preserved.cwd, harness.root);
	assert.equal(preserved.title, "Parent");

	parentPi.emitLifecycle("session_shutdown", {}, parent.ctx);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
});

test("TUI session_start publishes cwd, title, worktree and subagents", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const repoDir = join(harness.root, "repo");
	if (!gitInit(repoDir)) {
		t.skip("git unavailable");
		return;
	}
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: repoDir,
		sessionId: "sess-1",
		sessionName: "feature-x",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.equal(record.sessionId, "sess-1");
	assert.equal(record.state, "idle");
	assert.equal(record.cwd, repoDir);
	assert.equal(record.title, "feature-x");
	const worktree = record.worktree as Record<string, unknown>;
	assert.ok(worktree && typeof worktree === "object", "worktree present");
	assert.equal(worktree.name, basename(repoDir));
	assert.equal(worktree.linked, false);
	assert.equal(typeof worktree.root, "string");
	assert.ok((worktree.root as string).length > 0);
	assert.deepEqual(subagentsOf(record), []);
});

test("TUI session_start omits title and worktree when unknown", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-2",
		sessionName: "",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.equal(record.cwd, workDir);
	assert.equal("title" in record, false);
	assert.equal("worktree" in record, false);
	assert.deepEqual(subagentsOf(record), []);
});

test("session_info_changed refreshes record.title and removes it when the name is cleared", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const updates: unknown[] = [];
	pi.events.on("pi-status:update", (data) => updates.push(data));
	const { ctx, setSessionName } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-rename",
		sessionName: "old-name",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(readRecord(harness.storeDir)?.title, "old-name");

	// A rename reaches pi-status as session_info_changed (the host sends the
	// normalized name, `undefined` once it is cleared).
	const updatesBefore = updates.length;
	setSessionName("new-name");
	pi.emitLifecycle("session_info_changed", { type: "session_info_changed", name: "new-name" }, ctx);
	assert.equal(readRecord(harness.storeDir)?.title, "new-name", "the published record follows the rename");
	assert.ok(
		updates.length > updatesBefore,
		"the rename publishes to the store right away (no debounce), so subscribers see it",
	);

	setSessionName("");
	pi.emitLifecycle("session_info_changed", { type: "session_info_changed", name: undefined }, ctx);
	const cleared = readRecord(harness.storeDir);
	assert.ok(cleared, "the record survives a cleared name");
	assert.equal("title" in cleared, false, "a cleared name removes the title key");

	pi.emitLifecycle("session_shutdown", {}, ctx);
	pi.emitLifecycle("session_info_changed", { type: "session_info_changed", name: "after-shutdown" }, ctx);
	assert.equal(readRecord(harness.storeDir), null, "a rename after a shutdown publishes nothing");
});

test("session_info_changed without a name field reads the live session manager", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, setSessionName } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-live-name",
		sessionName: "start-name",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	setSessionName("live-name");
	pi.emitLifecycle("session_info_changed", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.title, "live-name");
});

test("session_info_changed from a non-active session never touches the parent record", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const parentPi = createFakePi();
	getExtension()(parentPi);
	const parent = createFakeCtx({
		cwd: harness.root,
		sessionId: "parent",
		sessionName: "Parent",
	});
	harness.shutdown(parentPi, parent.ctx);
	startSession(parentPi, parent.ctx, harness.agentDir);
	assert.equal(readRecord(harness.storeDir)?.title, "Parent");

	// In-process subagent child (hasUI=false, mode=print): its own extension
	// instance is never active, so a child rename must publish nothing.
	const childPi = createFakePi();
	getExtension()(childPi);
	const child = createFakeCtx({
		hasUI: false,
		mode: "print",
		cwd: harness.root,
		sessionId: "child",
		sessionName: "Child",
	});
	harness.shutdown(childPi, child.ctx);
	startSession(childPi, child.ctx, harness.agentDir);
	childPi.emitLifecycle("session_info_changed", { type: "session_info_changed", name: "Child renamed" }, child.ctx);

	const preserved = readRecord(harness.storeDir);
	assert.ok(preserved, "parent record still exists");
	assert.equal(preserved.sessionId, "parent");
	assert.equal(preserved.title, "Parent", "a child rename never clobbers the parent's title");
});

test("/pi-status on, state and reload recapture session context", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const repoDir = join(harness.root, "repo");
	if (!gitInit(repoDir)) {
		t.skip("git unavailable");
		return;
	}
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: repoDir,
		sessionId: "sess-react",
		sessionName: "reactivate",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const assertContextFields = (record: Record<string, unknown> | null): void => {
		assert.ok(record, "record exists");
		assert.equal(record.cwd, repoDir);
		assert.equal(record.title, "reactivate");
		const worktree = record.worktree as Record<string, unknown> | undefined;
		assert.ok(worktree && typeof worktree === "object", "worktree present");
		assert.equal(worktree.name, basename(repoDir));
	};

	assertContextFields(readRecord(harness.storeDir));

	await pi.runCommand("off", ctx);
	assert.equal(readRecord(harness.storeDir), null);

	await pi.runCommand("on", ctx);
	const afterOn = readRecord(harness.storeDir);
	assertContextFields(afterOn);
	assert.equal(afterOn?.state, "idle");

	await pi.runCommand("off", ctx);
	assert.equal(readRecord(harness.storeDir), null);
	await pi.runCommand("state gen", ctx);
	const afterState = readRecord(harness.storeDir);
	assertContextFields(afterState);
	assert.equal(afterState?.state, "gen");

	writeEnvConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		tmux: { sidebar: { enabled: true } },
	});
	await pi.runCommand("reload", ctx);
	const last = notifications[notifications.length - 1];
	assert.ok(last, "reload notified");
	assert.match(last.message, /pi-status: config reloaded/);
	assertContextFields(readRecord(harness.storeDir));
});

test("subagent changes publish after the 200 ms debounce and coalesce", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sub",
		sessionName: "subagents",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const initial = readRecord(harness.storeDir);
	assert.ok(initial, "record published");
	assert.deepEqual(subagentsOf(initial), []);

	const t0 = Date.now();
	pi.events.emit("subagents:created", {
		id: "a1",
		type: "explore",
		description: "look around",
		status: "running",
		depth: 1,
		startedAt: t0,
		tokens: { total: 1200 },
	});
	const immediate = readRecord(harness.storeDir);
	assert.deepEqual(subagentsOf(immediate), []);
	await delay(80);
	const beforeDebounce = readRecord(harness.storeDir);
	assert.deepEqual(subagentsOf(beforeDebounce), []);

	await delay(350);
	const published = readRecord(harness.storeDir);
	const oneAgent = subagentsOf(published);
	assert.equal(oneAgent.length, 1);
	assert.equal(oneAgent[0].id, "a1");
	assert.equal(oneAgent[0].status, "running");
	assert.equal(oneAgent[0].tokens, 1200);

	pi.events.emit("subagents:created", {
		id: "a2",
		type: "explore",
		description: "second pass",
		status: "queued",
		depth: 1,
		startedAt: t0 + 1,
	});
	pi.events.emit("subagents:completed", {
		id: "a1",
		type: "explore",
		description: "look around",
		status: "completed",
		depth: 1,
		startedAt: t0,
		completedAt: t0 + 100,
		durationMs: 100,
		tokens: { total: 1200 },
	});
	await delay(350);
	const coalesced = subagentsOf(readRecord(harness.storeDir));
	assert.deepEqual(
		coalesced.map((agent) => agent.id),
		["a1", "a2"],
	);
	assert.equal(coalesced[0].status, "completed");
	assert.equal(coalesced[1].status, "queued");
});

test("a finished subagent leaves the record on its own after keepCompletedMs; the state stays done", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	writeEnvConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		// 1500 ms: long enough that the "just finished" publish (200 ms debounce)
		// lands and is asserted with slack, short enough for the expiry publish to
		// be awaited below.
		subagents: { asyncRoots: [], keepCompletedMs: 1500 },
	});
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-expire",
		sessionName: "expire",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	// Settle the main session first, so the record's drawn state is `done` and
	// cannot be confused with the subagent-busy `waiting` state.
	pi.emitLifecycle("agent_start", {}, ctx);
	pi.emitLifecycle("agent_settled", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.renderState, "done");

	const t0 = Date.now();
	pi.events.emit("subagents:created", {
		id: "e1",
		type: "worker",
		description: "one shot",
		status: "running",
		depth: 1,
		startedAt: t0,
	});
	await delay(350);
	assert.deepEqual(subagentsOf(readRecord(harness.storeDir)).map((agent) => agent.id), ["e1"]);

	pi.events.emit("subagents:completed", {
		id: "e1",
		type: "worker",
		description: "one shot",
		status: "completed",
		depth: 1,
		startedAt: t0,
		completedAt: Date.now(),
		durationMs: 100,
	});
	await delay(350);
	assert.deepEqual(
		subagentsOf(readRecord(harness.storeDir)).map((agent) => agent.status),
		["completed"],
		"a just-finished row is still published",
	);

	// No other event arrives in between: the expiry timer alone republishes the
	// record without the expired row (1500 ms retention + 200 ms publish
	// debounce). Without it the row used to stay in the store — and in both
	// sidebars — until the next session event.
	await delay(2000);
	const expired = readRecord(harness.storeDir);
	assert.ok(expired, "record still published");
	assert.deepEqual(subagentsOf(expired), [], "the expired subagent row is gone");
	assert.equal(expired.renderState, "done", "an expired subagent is not a busy one");
});

test("session_shutdown disposes the subagent tracker listeners", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-dispose",
		sessionName: "dispose",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	for (const channel of SUBAGENT_CHANNELS) {
		assert.equal(pi.events.listenerCount(channel), 1, `${channel} listener registered`);
	}
	const replyKeys = (): string[] =>
		pi.events.keys().filter((key) => key.startsWith("subagents:rpc:list:reply:"));
	assert.equal(replyKeys().length, 1);

	pi.emitLifecycle("session_shutdown", {}, ctx);
	for (const channel of SUBAGENT_CHANNELS) {
		assert.equal(pi.events.listenerCount(channel), 0, `${channel} listener removed`);
	}
	assert.equal(replyKeys().length, 0);
	assert.equal(readRecord(harness.storeDir), null);
});

test("/pi-status no longer accepts the sidebar subcommand", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-unknown-sub",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.ok(readRecord(harness.storeDir), "record published");
	tmux.clear();

	for (const command of ["sidebar", "sidebar on", "sidebar all"]) {
		await pi.runCommand(command, ctx);
		assert.deepEqual(
			notifications[notifications.length - 1],
			{ message: "usage: /pi-status [reload|on|off|state <s>|status]", level: "warning" },
			command,
		);
	}
	assert.deepEqual(tmux.calls(), []);
	assert.ok(readRecord(harness.storeDir), "record intact");
});

test("pi-status registers only the pi-status command", { skip: noHooks }, () => {
	const pi = createFakePi();
	getExtension()(pi);
	assert.deepEqual(pi.commandNames(), ["pi-status"]);
	const status = pi.getCommand("pi-status");
	assert.ok(status, "pi-status registered");
	assert.equal(status.description.includes("sidebar"), false);
	assert.equal(status.getArgumentCompletions, undefined);
});

test("non-TUI /pi-status commands refuse to mutate state", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	// hasUI=true so notifications are observable, mode=print so isTuiContext is false.
	const { ctx, notifications, statusCalls } = createFakeCtx({
		hasUI: true,
		mode: "print",
		cwd: harness.root,
		sessionId: "sess-print",
	});

	for (const command of ["sidebar", "sidebar ensure", "sidebar all"]) {
		await pi.runCommand(command, ctx);
		assert.deepEqual(
			notifications[notifications.length - 1],
			{ message: "usage: /pi-status [reload|on|off|state <s>|status]", level: "warning" },
			command,
		);
	}
	for (const command of ["off", "on", "state gen"]) {
		await pi.runCommand(command, ctx);
		assert.deepEqual(
			notifications[notifications.length - 1],
			{ message: "pi-status: command requires the TUI", level: "warning" },
			command,
		);
	}
	await pi.runCommand("reload", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: reload requires the TUI",
		level: "warning",
	});
	assert.equal(notifications.length, 7);
	assert.equal(readRecord(harness.storeDir), null);
	assert.equal(statusCalls.length, 0);
});

test("/pi-status status reports session, worktree and subagents", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const repoDir = join(harness.root, "repo");
	if (!gitInit(repoDir)) {
		t.skip("git unavailable");
		return;
	}
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: repoDir,
		sessionId: "sess-status",
		sessionName: "status-demo",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	pi.events.emit("subagents:created", {
		id: "run-1",
		type: "explore",
		description: "scan",
		status: "running",
		depth: 1,
		startedAt: Date.now(),
		tokens: { total: 50 },
	});
	await delay(350);
	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	const worktree = record.worktree as { name: string; branch?: string };
	const worktreeLabel = worktree.branch
		? `${worktree.name} (${worktree.branch})`
		: worktree.name;

	await pi.runCommand("status", ctx);
	const entry = notifications[notifications.length - 1];
	assert.ok(entry, "status notified");
	assert.equal(entry.level, "info");
	const lines = entry.message.split("\n");
	for (const expected of [
		"active: true",
		"state: idle",
		"renderState: idle",
		`cwd: ${repoDir}`,
		"title: status-demo",
		`worktree: ${worktreeLabel}`,
		"subagents: 1 active / 1 shown",
		`store: ${resolve(harness.storeDir)}`,
	]) {
		assert.ok(lines.includes(expected), `status output missing line: ${expected}`);
	}
	for (const line of lines) {
		assert.equal(line.startsWith("sidebar:"), false, `unexpected sidebar line: ${line}`);
		assert.equal(line.startsWith("statusline key:"), false, `unexpected statusline line: ${line}`);
	}
});

test("/pi-status state validates input and keeps record context", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-state",
		sessionName: "state-demo",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	await pi.runCommand("state bogus", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "usage: /pi-status state idle|gen|done",
		level: "warning",
	});
	const unchanged = readRecord(harness.storeDir);
	assert.equal(unchanged?.state, "idle");

	await pi.runCommand("state done", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: state -> done",
		level: "info",
	});
	const updated = readRecord(harness.storeDir);
	assert.ok(updated, "record exists");
	assert.equal(updated.state, "done");
	assert.equal(updated.cwd, workDir);
	assert.equal(updated.title, "state-demo");
});

test("extension instances keep independent closure state", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const agentDirB = join(harness.root, "agent-b");
	const storeDirB = join(harness.root, "store-b");
	writeEnvConfig(agentDirB, { store: { directory: storeDirB } });
	const workA = join(harness.root, "work-a");
	const workB = join(harness.root, "work-b");
	mkdirSync(workA, { recursive: true });
	mkdirSync(workB, { recursive: true });

	const piA = createFakePi();
	const piB = createFakePi();
	getExtension()(piA);
	getExtension()(piB);
	const a = createFakeCtx({
		cwd: workA,
		sessionId: "a",
		sessionName: "Alpha",
		branch: [assistantMessage({ input: 100, output: 10, cacheRead: 0, cacheWrite: 0 }, 0.5)],
		contextUsage: { tokens: 1000, contextWindow: 200000, percent: 0.5 },
	});
	const b = createFakeCtx({
		cwd: workB,
		sessionId: "b",
		sessionName: "Beta",
		branch: [assistantMessage({ input: 7, output: 3, cacheRead: 0, cacheWrite: 0 }, 0.25)],
		contextUsage: { tokens: 2000, contextWindow: 100000, percent: 2 },
	});
	harness.shutdown(piB, b.ctx);
	harness.shutdown(piA, a.ctx);

	startSession(piA, a.ctx, harness.agentDir);
	startSession(piB, b.ctx, agentDirB);

	const recordA = readRecord(harness.storeDir);
	const recordB = readRecord(storeDirB);
	assert.ok(recordA && recordB);
	assert.equal(recordA.sessionId, "a");
	assert.equal(recordA.cwd, workA);
	assert.equal(recordA.state, "idle");
	assert.equal(recordB.sessionId, "b");
	assert.equal(recordB.cwd, workB);
	assert.equal(recordB.state, "idle");
	assert.deepEqual(usageOf(recordA), {
		input: 100,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.5,
		total: 110,
	});
	assert.deepEqual(contextOf(recordA), { tokens: 1000, window: 200000, percent: 0.5 });
	assert.deepEqual(usageOf(recordB), {
		input: 7,
		output: 3,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.25,
		total: 10,
	});
	assert.deepEqual(contextOf(recordB), { tokens: 2000, window: 100000, percent: 2 });

	piA.events.emit("pi-focus:change", { focused: false });
	piA.emitLifecycle("agent_settled", {}, a.ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "done");
	const afterSettleB = readRecord(storeDirB);
	assert.equal(afterSettleB?.state, "idle");
	assert.equal(afterSettleB?.sessionId, "b");
	assert.equal(afterSettleB?.cwd, workB);
	assert.deepEqual(usageOf(afterSettleB), {
		input: 7,
		output: 3,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.25,
		total: 10,
	});

	// Interleaved message_end on A only updates A's record.
	a.branch.push(assistantMessage({ input: 5, output: 5, cacheRead: 0, cacheWrite: 0 }));
	a.setContextUsage({ tokens: 1500, contextWindow: 200000, percent: 0.75 });
	piA.emitLifecycle("message_end", { message: { role: "assistant" } }, a.ctx);
	await delay(350);
	const updatedA = readRecord(harness.storeDir);
	const untouchedB = readRecord(storeDirB);
	assert.equal((usageOf(updatedA) as { total: number }).total, 120);
	assert.equal(contextOf(updatedA).tokens, 1500);
	assert.deepEqual(usageOf(untouchedB), {
		input: 7,
		output: 3,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.25,
		total: 10,
	});
	assert.deepEqual(contextOf(untouchedB), { tokens: 2000, window: 100000, percent: 2 });

	piA.emitLifecycle("session_shutdown", {}, a.ctx);
	piB.emitLifecycle("session_shutdown", {}, b.ctx);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
	assert.equal(existsSync(recordPath(storeDirB)), false);
});

test("computeUsage tolerates a broken session manager and malformed entries", { skip: noHooks }, () => {
	const { computeUsage } = getModule();
	const call = (ctx: unknown): unknown =>
		computeUsage(ctx as Parameters<typeof computeUsage>[0]);

	assert.equal(call({}), undefined, "missing sessionManager");
	assert.equal(call({ sessionManager: {} }), undefined, "missing getBranch");
	assert.equal(
		call({
			sessionManager: {
				getBranch: () => {
					throw new Error("boom");
				},
			},
		}),
		undefined,
		"getBranch throws",
	);
	assert.equal(call({ sessionManager: { getBranch: () => null } }), undefined);
	assert.equal(call({ sessionManager: { getBranch: () => ({ length: 1 }) } }), undefined);
	assert.equal(
		call({
			sessionManager: {
				getBranch: () => [
					null,
					42,
					{},
					{ type: "message" },
					{ type: "message", message: null },
					{ type: "message", message: { role: "assistant", usage: null } },
					{ type: "message", message: { role: "user", usage: { input: 500 } } },
					{ type: "other", message: { role: "assistant", usage: { input: 500 } } },
				],
			},
		}),
		undefined,
		"no assistant usage found",
	);

	// A throwing entry is swallowed; accumulation before it is kept.
	const exploding = {
		type: "message",
		get message(): never {
			throw new Error("boom");
		},
	};
	assert.deepEqual(
		call({
			sessionManager: {
				getBranch: () => [
					assistantMessage({ input: 3, output: 2, cacheRead: 1, cacheWrite: 0 }),
					exploding,
				],
			},
		}),
		{ input: 3, output: 2, cacheRead: 1, cacheWrite: 0, cost: 0, total: 6 },
	);
});

test("computeContext validates the host sample and omits invalid results", { skip: noHooks }, () => {
	const { computeContext } = getModule();
	const call = (ctx: unknown): unknown =>
		computeContext(ctx as Parameters<typeof computeContext>[0]);
	const base = { tokens: 10, contextWindow: 1000, percent: 1 };

	assert.equal(call({}), undefined, "property absent");
	assert.equal(call({ getContextUsage: undefined }), undefined, "undefined probe");
	assert.equal(call({ getContextUsage: "nope" }), undefined, "not a function");
	assert.equal(
		call({
			getContextUsage: () => {
				throw new Error("boom");
			},
		}),
		undefined,
		"probe throws",
	);
	const throwingGetter: Record<string, unknown> = {};
	Object.defineProperty(throwingGetter, "getContextUsage", {
		get() {
			throw new Error("boom");
		},
	});
	assert.equal(call(throwingGetter), undefined, "throwing getter");
	for (const raw of [undefined, null, [], [{ ...base }], "x", 7]) {
		assert.equal(call({ getContextUsage: () => raw }), undefined, `raw=${JSON.stringify(raw)}`);
	}
	const invalid: Array<Record<string, unknown>> = [
		{ ...base, tokens: null },
		{ ...base, tokens: -1 },
		{ ...base, tokens: Number.NaN },
		{ ...base, tokens: "10" },
		{ ...base, contextWindow: 0 },
		{ ...base, contextWindow: -10 },
		{ ...base, contextWindow: "1000" },
		{ ...base, contextWindow: Number.POSITIVE_INFINITY },
		{ ...base, percent: Number.NaN },
		{ ...base, percent: Number.POSITIVE_INFINITY },
		{ ...base, percent: "0.6" },
		{ ...base, percent: -1 },
	];
	for (const raw of invalid) {
		assert.equal(
			call({ getContextUsage: () => raw }),
			undefined,
			`invalid sample accepted: ${JSON.stringify(raw)}`,
		);
	}

	// Zeros are valid and percent is passed through unclamped.
	assert.deepEqual(
		call({ getContextUsage: () => ({ tokens: 0, contextWindow: 100000, percent: 0 }) }),
		{ tokens: 0, window: 100000, percent: 0 },
	);
	assert.deepEqual(
		call({ getContextUsage: () => ({ tokens: 100, contextWindow: 100, percent: 150 }) }),
		{ tokens: 100, window: 100, percent: 150 },
	);

	// The probe is called with the context as receiver.
	const bound = {
		tokens: 5,
		getContextUsage(): unknown {
			return { tokens: this.tokens, contextWindow: 100, percent: 5 };
		},
	};
	assert.deepEqual(call(bound), { tokens: 5, window: 100, percent: 5 });
});

test("session_start publishes usage and context from the assistant branch", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const repoDir = join(harness.root, "repo");
	if (!gitInit(repoDir)) {
		t.skip("git unavailable");
		return;
	}
	const pi = createFakePi();
	getExtension()(pi);
	startOn(harness, pi, {
		cwd: repoDir,
		sessionId: "sess-usage",
		sessionName: "usage-demo",
		branch: [
			{
				type: "message",
				message: {
					role: "user",
					usage: { input: 999, output: 999, cost: { total: 9 } },
				},
			},
			assistantMessage({ input: 100, output: 50, cacheRead: 20, cacheWrite: 5 }, 0.0123),
		],
		contextUsage: { tokens: 1234, contextWindow: 200000, percent: 0.617 },
	});

	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.deepEqual(record.usage, {
		input: 100,
		output: 50,
		cacheRead: 20,
		cacheWrite: 5,
		cost: 0.0123,
		total: 175,
	});
	assert.deepEqual(record.context, { tokens: 1234, window: 200000, percent: 0.617 });
	assert.equal("contextWindow" in contextOf(record), false);
	// Fields survive the second publish after the blocking git worktree probe.
	const worktree = record.worktree as Record<string, unknown> | undefined;
	assert.ok(worktree && typeof worktree === "object", "worktree present");
	assert.equal(worktree.name, basename(repoDir));
	assert.equal(record.cwd, repoDir);
	assert.equal(record.title, "usage-demo");
});

test("usage sums assistant messages with message cost taking precedence", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-sum",
		branch: [
			assistantMessage(
				{ input: 10, output: 5, cacheRead: 1, cacheWrite: 2, cost: { total: 9 } },
				0.5,
			),
			assistantMessage({ input: 20, output: 10, cacheRead: 0, cacheWrite: 0, cost: { total: 0.25 } }),
			assistantMessage({ input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }),
			{ type: "message", message: { role: "tool", usage: { input: 1000 } } },
		],
	});
	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.deepEqual(record.usage, {
		input: 31,
		output: 16,
		cacheRead: 1,
		cacheWrite: 2,
		cost: 0.75,
		total: 50,
	});
	assert.equal("context" in record, false);
});

test("usage is omitted at zero and cost-only usage still publishes", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);

	const zero = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-zero",
		branch: [
			{ type: "message", message: { role: "user", usage: { input: 12 } } },
			assistantMessage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, 0),
		],
	});
	const zeroRecord = readRecord(harness.storeDir);
	assert.ok(zeroRecord, "record published");
	assert.equal("usage" in zeroRecord, false);
	assert.equal("context" in zeroRecord, false);
	assert.equal(zeroRecord.cwd, workDir);
	pi.emitLifecycle("session_shutdown", {}, zero.ctx);

	startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-cost",
		branch: [assistantMessage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, 0.1)],
	});
	const costRecord = readRecord(harness.storeDir);
	assert.ok(costRecord, "record published");
	assert.deepEqual(costRecord.usage, {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.1,
		total: 0,
	});
});

test("malformed usage numbers are sanitized before publishing", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);

	const garbage = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-garbage",
		branch: [
			assistantMessage(
				{
					input: Number.NaN,
					output: -5,
					cacheRead: "abc",
					cacheWrite: Number.POSITIVE_INFINITY,
				},
				Number.NaN,
			),
		],
		contextUsage: { tokens: Number.NaN, contextWindow: 200000, percent: 1 },
	});
	const garbageRecord = readRecord(harness.storeDir);
	assert.ok(garbageRecord, "record published");
	assert.equal("usage" in garbageRecord, false);
	assert.equal("context" in garbageRecord, false);
	assert.ok(parseStatusRecord(garbageRecord), "sanitized record still parses");
	assert.equal(garbageRecord.cwd, workDir);
	pi.emitLifecycle("session_shutdown", {}, garbage.ctx);

	startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-mixed",
		branch: [
			assistantMessage(
				{ input: Number.NaN, output: 7, cacheRead: -1, cacheWrite: "5" },
				Number.NaN,
			),
		],
	});
	const mixed = readRecord(harness.storeDir);
	assert.ok(mixed, "record published");
	assert.deepEqual(mixed.usage, {
		input: 0,
		output: 7,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		total: 7,
	});
	assert.ok(parseStatusRecord(mixed), "mixed record still parses");
});

test("broken getBranch and absent or garbage getContextUsage omit fields without breaking publishing", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);

	const first = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-broken",
		sessionName: "broken",
	});
	first.ctx.sessionManager.getBranch = () => {
		throw new Error("boom");
	};
	// Re-run session_start with the broken session manager in place.
	startSession(pi, first.ctx, harness.agentDir);
	const firstRecord = readRecord(harness.storeDir);
	assert.ok(firstRecord, "record published despite throwing getBranch");
	assert.equal(firstRecord.cwd, workDir);
	assert.equal(firstRecord.title, "broken");
	assert.equal("usage" in firstRecord, false);
	assert.equal("context" in firstRecord, false);
	pi.emitLifecycle("session_shutdown", {}, first.ctx);

	const throwingContext = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-throwing-ctx",
		contextUsage: () => {
			throw new Error("boom");
		},
	});
	const throwingRecord = readRecord(harness.storeDir);
	assert.ok(throwingRecord, "record published despite throwing getContextUsage");
	assert.equal("context" in throwingRecord, false);
	assert.equal(throwingRecord.sessionId, "sess-throwing-ctx");
	pi.emitLifecycle("session_shutdown", {}, throwingContext.ctx);

	const compacted = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-compacted",
		contextUsage: { tokens: null, contextWindow: 200000, percent: 0 },
	});
	const compactedRecord = readRecord(harness.storeDir);
	assert.ok(compactedRecord, "record published");
	assert.equal("context" in compactedRecord, false);
	pi.emitLifecycle("session_shutdown", {}, compacted.ctx);

	// Zero tokens/percent is a valid sample and must be published.
	startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-zero-ctx",
		contextUsage: { tokens: 0, contextWindow: 1000, percent: 0 },
	});
	const zeroRecord = readRecord(harness.storeDir);
	assert.deepEqual(contextOf(zeroRecord), { tokens: 0, window: 1000, percent: 0 });
});

test("message_end updates usage and context after the 200 ms debounce and coalesces", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, branch, setContextUsage } = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-msg",
		sessionName: "message-end",
	});
	const initial = readRecord(harness.storeDir);
	assert.ok(initial, "record published");
	assert.equal("usage" in initial, false);
	assert.equal("context" in initial, false);

	branch.push(assistantMessage({ input: 100, output: 25, cacheRead: 0, cacheWrite: 0 }, 0.0123));
	setContextUsage({ tokens: 5000, contextWindow: 200000, percent: 2.5 });
	pi.emitLifecycle("message_end", { message: { role: "assistant" } }, ctx);
	const immediate = readRecord(harness.storeDir);
	assert.equal("usage" in (immediate ?? {}), false);
	await delay(80);
	const beforeDebounce = readRecord(harness.storeDir);
	assert.equal("usage" in (beforeDebounce ?? {}), false);
	assert.equal("context" in (beforeDebounce ?? {}), false);

	await delay(350);
	const published = readRecord(harness.storeDir);
	assert.deepEqual(usageOf(published), {
		input: 100,
		output: 25,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.0123,
		total: 125,
	});
	assert.deepEqual(contextOf(published), { tokens: 5000, window: 200000, percent: 2.5 });

	// Two message_end events in one window coalesce into a single publish.
	branch.push(assistantMessage({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }));
	branch.push(assistantMessage({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }));
	setContextUsage({ tokens: 7000, contextWindow: 200000, percent: 3.5 });
	pi.emitLifecycle("message_end", { message: { role: "assistant" } }, ctx);
	pi.emitLifecycle("message_end", { message: { role: "assistant" } }, ctx);
	assert.equal(contextOf(readRecord(harness.storeDir)).tokens, 5000, "debounced publish pending");
	await delay(80);
	assert.equal(contextOf(readRecord(harness.storeDir)).tokens, 5000, "still debouncing");
	await delay(350);
	const coalesced = readRecord(harness.storeDir);
	assert.deepEqual(usageOf(coalesced), {
		input: 120,
		output: 35,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.0123,
		total: 155,
	});
	assert.deepEqual(contextOf(coalesced), { tokens: 7000, window: 200000, percent: 3.5 });
});

test("message_end recomputes for any message and tolerates a missing event payload", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, branch, setContextUsage } = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-any-msg",
	});

	branch.push(assistantMessage({ input: 40, output: 2, cacheRead: 0, cacheWrite: 0 }));
	setContextUsage({ tokens: 900, contextWindow: 1000, percent: 90 });
	pi.emitLifecycle("message_end", { message: { role: "user" } }, ctx);
	await delay(350);
	const afterUser = readRecord(harness.storeDir);
	assert.deepEqual(usageOf(afterUser), {
		input: 40,
		output: 2,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		total: 42,
	});
	assert.deepEqual(contextOf(afterUser), { tokens: 900, window: 1000, percent: 90 });

	branch.push(assistantMessage({ input: 1, output: 0, cacheRead: 0, cacheWrite: 0 }));
	setContextUsage({ tokens: 950, contextWindow: 1000, percent: 95 });
	pi.emitLifecycle("message_end", undefined, ctx);
	await delay(350);
	const afterUndefined = readRecord(harness.storeDir);
	assert.deepEqual(usageOf(afterUndefined), {
		input: 41,
		output: 2,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		total: 43,
	});
	assert.deepEqual(contextOf(afterUndefined), { tokens: 950, window: 1000, percent: 95 });
});

test("reactivation recomputes usage and context", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, branch, setContextUsage } = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-reactivate-usage",
		sessionName: "react-usage",
	});
	const initial = readRecord(harness.storeDir);
	assert.ok(initial, "record published");
	assert.equal("usage" in initial, false);
	assert.equal("context" in initial, false);

	branch.push(assistantMessage({ input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, 0.5));
	setContextUsage({ tokens: 1000, contextWindow: 100000, percent: 1 });
	await pi.runCommand("off", ctx);
	assert.equal(readRecord(harness.storeDir), null);
	await pi.runCommand("on", ctx);
	const afterOn = readRecord(harness.storeDir);
	assert.ok(afterOn, "record exists after on");
	assert.deepEqual(usageOf(afterOn), {
		input: 10,
		output: 5,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.5,
		total: 15,
	});
	assert.deepEqual(contextOf(afterOn), { tokens: 1000, window: 100000, percent: 1 });

	branch.push(assistantMessage({ input: 5, output: 5, cacheRead: 0, cacheWrite: 0 }));
	setContextUsage({ tokens: 2000, contextWindow: 100000, percent: 2 });
	await pi.runCommand("off", ctx);
	assert.equal(readRecord(harness.storeDir), null);
	await pi.runCommand("state gen", ctx);
	const afterState = readRecord(harness.storeDir);
	assert.ok(afterState, "record exists after state");
	assert.equal(afterState.state, "gen");
	assert.deepEqual(usageOf(afterState), {
		input: 15,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.5,
		total: 25,
	});
	assert.deepEqual(contextOf(afterState), { tokens: 2000, window: 100000, percent: 2 });

	branch.push(assistantMessage({ input: 5, output: 0, cacheRead: 0, cacheWrite: 0 }));
	setContextUsage({ tokens: 3000, contextWindow: 100000, percent: 3 });
	await pi.runCommand("reload", ctx);
	const afterReload = readRecord(harness.storeDir);
	assert.ok(afterReload, "record exists after reload");
	assert.deepEqual(usageOf(afterReload), {
		input: 20,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.5,
		total: 30,
	});
	assert.deepEqual(contextOf(afterReload), { tokens: 3000, window: 100000, percent: 3 });
});

test("deactivate clears usage and context so stale values never republish", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, branch, setContextUsage } = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-clear",
		sessionName: "clear",
		branch: [assistantMessage({ input: 20, output: 10, cacheRead: 0, cacheWrite: 0 }, 0.25)],
		contextUsage: { tokens: 4000, contextWindow: 200000, percent: 2 },
	});
	const initial = readRecord(harness.storeDir);
	assert.deepEqual(usageOf(initial), {
		input: 20,
		output: 10,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0.25,
		total: 30,
	});
	assert.deepEqual(contextOf(initial), { tokens: 4000, window: 200000, percent: 2 });

	await pi.runCommand("off", ctx);
	assert.equal(readRecord(harness.storeDir), null);

	// message_end while deactivated recomputes nothing and schedules no publish.
	branch.length = 0;
	setContextUsage(undefined);
	pi.emitLifecycle("message_end", { message: { role: "assistant" } }, ctx);
	await delay(350);
	assert.equal(readRecord(harness.storeDir), null);

	await pi.runCommand("state idle", ctx);
	const reactivated = readRecord(harness.storeDir);
	assert.ok(reactivated, "record exists after reactivation");
	assert.equal("usage" in reactivated, false);
	assert.equal("context" in reactivated, false);

	// Values captured in this activation do publish, then session_start clears them.
	branch.push(assistantMessage({ input: 8, output: 2, cacheRead: 0, cacheWrite: 0 }));
	setContextUsage({ tokens: 100, contextWindow: 1000, percent: 10 });
	await pi.runCommand("on", ctx);
	const withUsage = readRecord(harness.storeDir);
	assert.deepEqual(usageOf(withUsage), {
		input: 8,
		output: 2,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		total: 10,
	});
	assert.deepEqual(contextOf(withUsage), { tokens: 100, window: 1000, percent: 10 });

	pi.emitLifecycle("session_shutdown", {}, ctx);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
	branch.length = 0;
	setContextUsage(undefined);
	startSession(pi, ctx, harness.agentDir);
	const fresh = readRecord(harness.storeDir);
	assert.ok(fresh, "record exists after fresh session_start");
	assert.equal("usage" in fresh, false);
	assert.equal("context" in fresh, false);
});

test("session_shutdown before the debounce fires does not resurrect the record", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, branch, setContextUsage } = startOn(harness, pi, {
		cwd: workDir,
		sessionId: "sess-no-resurrect",
	});

	branch.push(assistantMessage({ input: 3, output: 2, cacheRead: 0, cacheWrite: 0 }));
	setContextUsage({ tokens: 50, contextWindow: 1000, percent: 5 });
	pi.emitLifecycle("message_end", { message: { role: "assistant" } }, ctx);
	pi.emitLifecycle("session_shutdown", {}, ctx);
	assert.equal(readRecord(harness.storeDir), null);
	await delay(350);
	assert.equal(readRecord(harness.storeDir), null);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
});

test("pi-status never publishes card or registers statusline/sidebar surfaces", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-no-card",
		sessionName: "no-card",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	pi.emitLifecycle("message_end", { message: { role: "assistant" } }, ctx);
	pi.emitLifecycle("before_provider_request", {}, ctx);
	pi.emitLifecycle("agent_settled", {}, ctx);
	await delay(300);

	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.equal(Object.hasOwn(record, "card"), false);
	const keys = pi.events.keys();
	assert.deepEqual(keys.filter((key) => key.startsWith("pi-statusline:")), []);
	assert.deepEqual(pi.commandNames(), ["pi-status"]);
});

test("pi-status mirrors its process state into the render kernel's state source", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	render.setRenderState("idle");
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-render-state" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(render.getRenderState(), "idle");

	pi.emitLifecycle("before_provider_request", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "gen");
	assert.equal(render.getRenderState(), "gen");

	pi.emitLifecycle("agent_settled", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "done");
	assert.equal(render.getRenderState(), "done");

	// any strong focus signal from pi-focus clears done -> idle
	pi.events.emit("pi-focus:change", { focused: true });
	assert.equal(readRecord(harness.storeDir)?.state, "idle");
	assert.equal(render.getRenderState(), "idle");

	// an aborted run still settles to done; the Esc keystroke itself is the
	// strong focus evidence that clears it
	pi.emitLifecycle("agent_start", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "gen");
	pi.emitLifecycle("agent_settled", { aborted: true }, ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "done");
	assert.equal(render.getRenderState(), "done");
	pi.events.emit("pi-focus:change", { focused: true });
	assert.equal(render.getRenderState(), "idle");

	// the /pi-status state command drives it too
	await pi.runCommand("state gen", ctx);
	assert.equal(render.getRenderState(), "gen");

	pi.emitLifecycle("session_shutdown", {}, ctx);
	assert.equal(render.getRenderState(), "idle");
	render.setRenderState("idle");
});

test("print/headless child sessions never mirror their state into the render kernel", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	render.setRenderState("idle");

	// Parent TUI session running a turn -> kernel state gen.
	const parentPi = createFakePi();
	getExtension()(parentPi);
	const parent = createFakeCtx({ cwd: harness.root, sessionId: "parent-render-state" });
	harness.shutdown(parentPi, parent.ctx);
	startSession(parentPi, parent.ctx, harness.agentDir);
	parentPi.emitLifecycle("agent_start", {}, parent.ctx);
	assert.equal(render.getRenderState(), "gen");

	// In-process subagent child (hasUI=false, mode=print) must not clobber it.
	const childPi = createFakePi();
	getExtension()(childPi);
	const child = createFakeCtx({
		hasUI: false,
		mode: "print",
		cwd: harness.root,
		sessionId: "print-child",
	});
	harness.shutdown(childPi, child.ctx);
	startSession(childPi, child.ctx, harness.agentDir);
	assert.equal(render.getRenderState(), "gen", "print session_start does not reset kernel state");
	childPi.emitLifecycle("agent_settled", {}, child.ctx);
	assert.equal(render.getRenderState(), "gen", "print agent_settled does not set done");
	childPi.emitLifecycle("session_shutdown", {}, child.ctx);
	assert.equal(render.getRenderState(), "gen", "print session_shutdown does not reset kernel state");

	// Parent settles -> done; a print child's agent_start/shutdown must keep done.
	parentPi.emitLifecycle("agent_settled", {}, parent.ctx);
	assert.equal(render.getRenderState(), "done");
	const child2Pi = createFakePi();
	getExtension()(child2Pi);
	const child2 = createFakeCtx({
		hasUI: false,
		mode: "print",
		cwd: harness.root,
		sessionId: "print-child-2",
	});
	harness.shutdown(child2Pi, child2.ctx);
	startSession(child2Pi, child2.ctx, harness.agentDir);
	child2Pi.emitLifecycle("agent_start", {}, child2.ctx);
	assert.equal(render.getRenderState(), "done", "print agent_start does not set gen");
	child2Pi.emitLifecycle("session_shutdown", {}, child2.ctx);
	assert.equal(render.getRenderState(), "done", "print session_shutdown does not set idle");

	parentPi.emitLifecycle("session_shutdown", {}, parent.ctx);
	render.setRenderState("idle");
});

test("rpc sessions mirror render kernel state for the pi-web publisher without publishing a record", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	render.setRenderState("gen");
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		hasUI: false,
		mode: "rpc",
		cwd: harness.root,
		sessionId: "rpc-render-state",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(render.getRenderState(), "idle", "rpc session_start resets kernel state");
	assert.equal(readRecord(harness.storeDir), null, "rpc sessions do not publish to the status store");

	pi.emitLifecycle("agent_start", {}, ctx);
	assert.equal(render.getRenderState(), "gen", "rpc agent_start mirrors gen");
	pi.emitLifecycle("agent_settled", {}, ctx);
	assert.equal(render.getRenderState(), "done", "rpc agent_settled mirrors done");
	pi.emitLifecycle("agent_start", {}, ctx);
	assert.equal(render.getRenderState(), "gen");
	pi.emitLifecycle("session_shutdown", {}, ctx);
	assert.equal(render.getRenderState(), "idle", "rpc session_shutdown resets kernel state");
	render.setRenderState("idle");
});

test("pi-status feeds the render kernel's focus and timing (ttft/tps/elapsed)", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-render-timing" });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	render.resetTiming();

	// focus: pi-focus's event lands in the kernel focus state (line dimming)
	render.setRenderFocus(true);
	pi.events.emit("pi-focus:change", { focused: false });
	assert.equal(render.isRenderFocused(), false);
	pi.events.emit("pi-focus:change", { focused: true });
	assert.equal(render.isRenderFocused(), true);

	// timing: agent_start opens the task, the message events measure ttft/tps
	pi.emitLifecycle("agent_start", {}, ctx);
	pi.emitLifecycle("before_provider_request", {}, ctx);
	pi.emitLifecycle("message_start", {}, ctx);
	pi.emitLifecycle("message_update", { assistantMessageEvent: { type: "text_delta" } }, ctx);
	await new Promise((resolve) => setTimeout(resolve, 20));
	pi.emitLifecycle("message_end", { message: { role: "assistant", usage: { output: 10 } } }, ctx);
	const during = render.currentTaskTiming();
	assert.ok(during.ttft !== null, "ttft measured from message_start -> first token");
	assert.ok(during.tps !== null && during.tps > 0, "tps measured from first token -> message_end");
	assert.equal(during.measured, true);

	pi.emitLifecycle("agent_settled", {}, ctx);
	const after = render.currentTaskTiming();
	assert.ok(after.elapsedTotal >= 0, "task elapsed recorded on settle");
	assert.equal(after.measured, true);

	render.resetTiming();
	pi.emitLifecycle("session_shutdown", {}, ctx);
});

test("an externally published card survives a later pi-status state publish", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-keep-card",
		sessionName: "keep-card",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const card = { width: 30, lines: ["external card"] };
	const store = new StatusStore(harness.storeDir);
	try {
		store.publishCard(card);
	} finally {
		store.close();
	}
	assert.deepEqual(readRecord(harness.storeDir)?.card, card);

	pi.emitLifecycle("before_provider_request", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "gen");
	assert.deepEqual(readRecord(harness.storeDir)?.card, card);

	pi.emitLifecycle("agent_settled", {}, ctx);
	const settled = readRecord(harness.storeDir);
	assert.equal(settled?.state, "done");
	assert.deepEqual(settled?.card, card);
	pi.events.emit("pi-focus:change", { focused: true });
	const attended = readRecord(harness.storeDir);
	assert.equal(attended?.state, "idle");
	assert.deepEqual(attended?.card, card);
});

test("async file source wiring: asyncRoots config scans runs filtered by sessionFile", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const runsRoot = join(harness.root, "tmp-scope");
	const myRun = join(runsRoot, "pi-subagents-shared", "async-subagent-runs", "mine");
	const otherRun = join(runsRoot, "pi-subagents-shared", "async-subagent-runs", "theirs");
	mkdirSync(myRun, { recursive: true });
	mkdirSync(otherRun, { recursive: true });
	const sessionFile = join(harness.root, "mine.jsonl");
	writeFileSync(
		join(myRun, "status.json"),
		JSON.stringify({
			runId: "mine",
			sessionId: sessionFile,
			mode: "single",
			state: "running",
			startedAt: Date.now() - 50,
			steps: [{ agent: "worker", description: "own run" }],
		}),
	);
	writeFileSync(
		join(otherRun, "status.json"),
		JSON.stringify({
			runId: "theirs",
			sessionId: join(harness.root, "other.jsonl"),
			mode: "single",
			state: "running",
			startedAt: Date.now() - 40,
		}),
	);
	writeEnvConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		subagents: { asyncRoots: [runsRoot] },
	});
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-files",
		sessionFile,
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	// The initial file scan is synchronous at subscribe, so the first publish
	// already carries this session's run — and only this session's run.
	await delay(50);
	const agents = subagentsOf(readRecord(harness.storeDir));
	assert.deepEqual(agents.map((a) => a.id), ["mine"]);
	assert.equal(agents[0].status, "running");
	assert.equal(agents[0].type, "worker");
	assert.equal(agents[0].description, "own run");
});

test("a running subagent of this session derives the waiting render state while the main session is idle", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	render.setRenderState("idle");
	const runsRoot = join(harness.root, "tmp-scope");
	const runDir = join(runsRoot, "pi-subagents-shared", "async-subagent-runs", "mine");
	mkdirSync(runDir, { recursive: true });
	const sessionFile = join(harness.root, "mine.jsonl");
	const statusPath = join(runDir, "status.json");
	const writeStatus = (state: string): void => {
		const now = Date.now();
		writeFileSync(
			statusPath,
			JSON.stringify({
				runId: "mine",
				sessionId: sessionFile,
				mode: "single",
				state,
				startedAt: now - 50,
				lastUpdate: now,
				lastActivityAt: now,
				...(state === "complete" ? { endedAt: now } : {}),
			}),
		);
	};
	writeStatus("running");
	// busyExitDelayMs 0: the exit linger is covered by subagent-busy.test.ts with
	// an injected clock; these flows assert the immediate transitions.
	writeEnvConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		subagents: { asyncRoots: [runsRoot], busyPollMs: 25, busyExitDelayMs: 0 },
	});
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-busy", sessionFile });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	// The store record keeps the main session state and carries the derived
	// renderState, so every surface (card, sidebar, pi-web) sees the same thing.
	assert.equal(readRecord(harness.storeDir)?.state, "idle");
	assert.equal(readRecord(harness.storeDir)?.renderState, "waiting");
	assert.equal(render.getRenderState(), "waiting", "running subagent → piState waiting");

	// A real turn always wins over the waiting derivation.
	pi.emitLifecycle("agent_start", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "gen");
	assert.equal(readRecord(harness.storeDir)?.renderState, "gen");
	assert.equal(render.getRenderState(), "gen", "a running turn outranks waiting");

	// Settled while the child still runs: state is done, the icon stays waiting.
	pi.emitLifecycle("agent_settled", {}, ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "done");
	assert.equal(readRecord(harness.storeDir)?.renderState, "waiting");
	assert.equal(render.getRenderState(), "waiting", "subagent still running → still waiting");

	// The run ends: the icon falls back to the main session state.
	writeStatus("complete");
	await delay(200);
	assert.equal(render.getRenderState(), "done", "all subagents done → back to the main state");
	assert.equal(readRecord(harness.storeDir)?.renderState, "done");

	// Focus attention clears done → idle as before.
	pi.events.emit("pi-focus:change", { focused: true });
	assert.equal(render.getRenderState(), "idle");

	// A new run while the main session is idle makes it wait again; shutdown resets.
	writeStatus("running");
	await delay(200);
	assert.equal(render.getRenderState(), "waiting");
	assert.equal(readRecord(harness.storeDir)?.renderState, "waiting");
	pi.emitLifecycle("session_shutdown", {}, ctx);
	assert.equal(render.getRenderState(), "idle");
	render.setRenderState("idle");
});

test("agent_settled settles straight to done when the subagent already ended", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	render.setRenderState("idle");
	const runsRoot = join(harness.root, "tmp-scope");
	const runDir = join(runsRoot, "pi-subagents-shared", "async-subagent-runs", "mine");
	mkdirSync(runDir, { recursive: true });
	const sessionFile = join(harness.root, "mine.jsonl");
	const statusPath = join(runDir, "status.json");
	const writeStatus = (state: string): void => {
		const now = Date.now();
		writeFileSync(
			statusPath,
			JSON.stringify({
				runId: "mine",
				sessionId: sessionFile,
				mode: "single",
				state,
				startedAt: now - 50,
				lastUpdate: now,
				lastActivityAt: now,
				...(state === "complete" ? { endedAt: now } : {}),
			}),
		);
	};
	writeStatus("running");
	writeEnvConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		subagents: { asyncRoots: [runsRoot], busyPollMs: 25, busyExitDelayMs: 0 },
	});
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-settle", sessionFile });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	// The run finishes while the turn is still generating; the poll has not seen
	// it yet when agent_settled arrives.
	pi.emitLifecycle("agent_start", {}, ctx);
	writeStatus("complete");
	const seen: string[] = [];
	const unsubscribe = render.subscribeRenderInvalidation(() => {
		seen.push(render.getRenderState());
	});
	pi.emitLifecycle("agent_settled", {}, ctx);
	unsubscribe();
	assert.equal(render.getRenderState(), "done", "finished child → settled is plain done");
	assert.equal(readRecord(harness.storeDir)?.state, "done");
	assert.equal(readRecord(harness.storeDir)?.renderState, "done");
	assert.equal(seen.includes("waiting"), false, "never a transient waiting frame");
	render.setRenderState("idle");
});

test("another session's running subagent never makes piState busy", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	render.setRenderState("idle");
	const runsRoot = join(harness.root, "tmp-scope");
	const runDir = join(runsRoot, "pi-subagents-shared", "async-subagent-runs", "theirs");
	mkdirSync(runDir, { recursive: true });
	const now = Date.now();
	writeFileSync(
		join(runDir, "status.json"),
		JSON.stringify({
			runId: "theirs",
			sessionId: join(harness.root, "other.jsonl"),
			mode: "single",
			state: "running",
			startedAt: now - 50,
			lastUpdate: now,
		}),
	);
	writeEnvConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		subagents: { asyncRoots: [runsRoot], busyPollMs: 25 },
	});
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-other-busy",
		sessionFile: join(harness.root, "mine.jsonl"),
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(render.getRenderState(), "idle");
	await delay(200);
	assert.equal(render.getRenderState(), "idle", "other sessions' subagents are ignored");
	render.setRenderState("idle");
});

test("busyOnRunning:false keeps piState on the main session state", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const render = await import("./render.ts");
	render.setRenderState("idle");
	const runsRoot = join(harness.root, "tmp-scope");
	const runDir = join(runsRoot, "pi-subagents-shared", "async-subagent-runs", "mine");
	mkdirSync(runDir, { recursive: true });
	const sessionFile = join(harness.root, "mine.jsonl");
	const now = Date.now();
	writeFileSync(
		join(runDir, "status.json"),
		JSON.stringify({
			runId: "mine",
			sessionId: sessionFile,
			mode: "single",
			state: "running",
			startedAt: now - 50,
			lastUpdate: now,
		}),
	);
	writeEnvConfig(harness.agentDir, {
		store: { directory: harness.storeDir },
		subagents: { asyncRoots: [runsRoot], busyPollMs: 25, busyOnRunning: false },
	});
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-busy-off", sessionFile });
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(render.getRenderState(), "idle");
	await delay(150);
	assert.equal(render.getRenderState(), "idle", "the busy source is switched off");
	render.setRenderState("idle");
});
