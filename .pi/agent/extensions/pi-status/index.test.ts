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
import { parseStatusRecord } from "./store.ts";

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
	"",
].join("\n");
const STUB_URL = "data:text/javascript," + encodeURIComponent(STUB_SOURCE);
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
};

for (const name of ["config.json", "config.example.json"]) {
	test(`${name} ships the tmux.sidebar defaults`, () => {
		const config = readJson(name);
		const tmux = config.tmux as Record<string, unknown> | undefined;
		assert.ok(tmux && typeof tmux === "object", "tmux block present");
		assert.deepEqual(tmux.sidebar, SIDEBAR_DEFAULTS);
	});
}

test("config.example.json documents the top-level blocks", () => {
	const example = readJson("config.example.json");
	for (const key of ["enabled", "store", "tmux", "statusline"]) {
		assert.ok(key in example, `missing top-level key: ${key}`);
	}
	assert.equal(typeof example._comment, "string");
	assert.match(example._comment as string, /tmux\.sidebar/);
});

test("config.json keeps the existing tmux and statusline blocks", () => {
	const config = readJson("config.json");
	const tmux = config.tmux as Record<string, unknown>;
	for (const key of ["enabled", "idle", "busy", "done", "activeGlyph", "inactiveGlyph"]) {
		assert.ok(key in tmux, `missing tmux key: ${key}`);
	}
	const statusline = config.statusline as Record<string, unknown>;
	assert.equal(statusline.enabled, true);
	assert.equal(statusline.key, "pi-status");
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
} {
	const notifications: Array<{ message: string; level: string }> = [];
	const statusCalls: Array<[string, string | undefined]> = [];
	const sessionId = options.sessionId ?? "session-1";
	const sessionName = options.sessionName ?? "";
	const branch: unknown[] = options.branch ?? [];
	const ctx: FakeCtx = {
		hasUI: options.hasUI ?? true,
		mode: options.mode ?? "tui",
		cwd: options.cwd ?? process.cwd(),
		sessionManager: {
			getSessionId: () => sessionId,
			getSessionName: () => sessionName,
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
	return { ctx, notifications, statusCalls, branch, setContextUsage };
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
	writeEnvConfig(agentDir, { store: { directory: storeDir } });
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

test("DEFAULTS and sidebar constants expose the documented values", { skip: noHooks }, () => {
	const mod = getModule();
	assert.deepEqual(mod.DEFAULTS.tmux.sidebar, SIDEBAR_DEFAULTS);
	assert.equal(Object.hasOwn(mod.DEFAULTS.tmux.sidebar, "allWindows"), false);
	assert.equal(mod.SIDEBAR_WIDTH_MIN, 4);
	assert.equal(mod.SIDEBAR_WIDTH_MAX, 500);
	assert.equal(mod.SB_PUBLISH_DEBOUNCE_MS, 200);
});

test("resolveConfig fills defaults", { skip: noHooks }, () => {
	const { resolveConfig } = getModule();
	const resolved = resolveConfig({});
	assert.deepEqual(resolved.tmux.sidebar, SIDEBAR_DEFAULTS);
	assert.equal(Object.hasOwn(resolved.tmux.sidebar, "allWindows"), false);
	assert.equal(typeof resolved.store.directory, "string");
	assert.ok(resolved.store.directory.length > 0);
	assert.equal(resolved.enabled, true);
	assert.equal(resolved.statusline.enabled, true);
	assert.equal(resolved.statusline.key, "pi-status");
});

test("resolveConfig clamps sidebar width and exitWhenEmptySeconds and falls back on garbage", { skip: noHooks }, () => {
	const { resolveConfig } = getModule();
	const width = (value: unknown): number =>
		resolveConfig({ tmux: { sidebar: { width: value as number } } }).tmux.sidebar.width;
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
		resolveConfig({ tmux: { sidebar: { exitWhenEmptySeconds: value as number } } }).tmux
			.sidebar.exitWhenEmptySeconds;
	assert.equal(exitAfter(-5), 0);
	assert.equal(exitAfter(0), 0);
	assert.equal(exitAfter(1e20), Number.MAX_SAFE_INTEGER);
	assert.equal(exitAfter("x"), 600);

	const resolved = resolveConfig({
		tmux: {
			sidebar: {
				enabled: "yes" as unknown as boolean,
				allSessions: 1 as unknown as boolean,
			},
		},
	});
	assert.deepEqual(resolved.tmux.sidebar, SIDEBAR_DEFAULTS);

	// Legacy allWindows keys in raw config are ignored without error.
	for (const value of [false, true, "yes", 0, null, undefined]) {
		const legacy = resolveConfig({ tmux: { sidebar: { allWindows: value as boolean } } });
		assert.deepEqual(legacy.tmux.sidebar, SIDEBAR_DEFAULTS);
		assert.equal("allWindows" in legacy.tmux.sidebar, false);
	}
});

test("mergeConfig deep-merges tmux.sidebar across layers", { skip: noHooks }, () => {
	const { mergeConfig, resolveConfig } = getModule();
	const merged = mergeConfig(
		{ tmux: { sidebar: { width: 40 } } },
		{ tmux: { sidebar: { enabled: false } } },
	);
	assert.equal(merged.tmux?.sidebar?.width, 40);
	assert.equal(merged.tmux?.sidebar?.enabled, false);
	assert.deepEqual(resolveConfig(merged).tmux.sidebar, {
		enabled: false,
		width: 40,
		allSessions: true,
		exitWhenEmptySeconds: 600,
	});

	// A legacy allWindows layer flows through the raw merge but is ignored.
	const legacyMerged = mergeConfig(
		{ tmux: { sidebar: { width: 40 } } },
		{ tmux: { sidebar: { allWindows: false } } },
	);
	const resolvedLegacy = resolveConfig(legacyMerged).tmux.sidebar;
	assert.equal("allWindows" in resolvedLegacy, false);
	assert.deepEqual(resolvedLegacy, {
		enabled: true,
		width: 40,
		allSessions: true,
		exitWhenEmptySeconds: 600,
	});
});

test("normalizeConfigLayer maps legacy flat fields without dropping tmux.sidebar", { skip: noHooks }, () => {
	const { normalizeConfigLayer, mergeConfig, resolveConfig } = getModule();
	const legacy = {
		statusKey: "x",
		idle: "a",
		busy: "b",
		done: "c",
		tmuxGlyph: { activeGlyph: "p", inactiveGlyph: "q" },
	};
	const normalized = normalizeConfigLayer(legacy);
	assert.equal(normalized.statusline?.key, "x");
	assert.equal(normalized.tmux?.idle, "a");
	assert.equal(normalized.tmux?.busy, "b");
	assert.equal(normalized.tmux?.done, "c");
	assert.equal(normalized.tmux?.activeGlyph, "p");
	assert.equal(normalized.tmux?.inactiveGlyph, "q");

	const merged = mergeConfig({ tmux: { sidebar: { width: 40 } } }, legacy);
	assert.equal(merged.tmux?.sidebar?.width, 40);
	const resolved = resolveConfig(merged);
	assert.equal(resolved.statusline.key, "x");
	assert.equal(resolved.tmux.idle, "a");
	assert.equal(resolved.tmux.busy, "b");
	assert.equal(resolved.tmux.done, "c");
	assert.equal(resolved.tmux.activeGlyph, "p");
	assert.equal(resolved.tmux.inactiveGlyph, "q");
	assert.equal(resolved.tmux.sidebar.width, 40);
});

test("malformed tmux.sidebar layers do not throw and resolve to sidebar defaults", { skip: noHooks }, () => {
	const { mergeConfig, resolveConfig } = getModule();
	for (const bad of [null, "x", 42]) {
		const merged = mergeConfig({}, { tmux: { sidebar: bad as never } });
		assert.deepEqual(resolveConfig(merged).tmux.sidebar, SIDEBAR_DEFAULTS);
	}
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

test("pi-status and pi-status:sidebar are registered with documented descriptions", { skip: noHooks }, () => {
	const pi = createFakePi();
	getExtension()(pi);
	const names = pi.commandNames();
	assert.equal(names.includes("pi-status"), true, names.join(","));
	assert.equal(names.includes("pi-status:sidebar"), true, names.join(","));
	assert.equal(pi.getCommand("pi-status")?.description.includes("sidebar"), false);
	const sidebar = pi.getCommand("pi-status:sidebar");
	assert.ok(sidebar, "pi-status:sidebar registered");
	assert.equal(sidebar.description, "pi-status sidebar: [enable|disable|reload|toggle]");
});

test("sidebarCompletions offers the four subcommands and null on no match", { skip: noHooks }, () => {
	const { sidebarCompletions, SIDEBAR_SUBCOMMANDS } = getModule();
	assert.deepEqual([...SIDEBAR_SUBCOMMANDS], ["enable", "disable", "reload", "toggle"]);
	assert.deepEqual(sidebarCompletions(""), [
		{ value: "enable", label: "enable" },
		{ value: "disable", label: "disable" },
		{ value: "reload", label: "reload" },
		{ value: "toggle", label: "toggle" },
	]);
	assert.deepEqual(sidebarCompletions("re"), [{ value: "reload", label: "reload" }]);
	assert.deepEqual(sidebarCompletions("en"), [{ value: "enable", label: "enable" }]);
	assert.deepEqual(sidebarCompletions("TOGGLE"), [{ value: "toggle", label: "toggle" }]);
	assert.equal(sidebarCompletions("zz"), null);

	const pi = createFakePi();
	getExtension()(pi);
	const completions = pi.getCommand("pi-status:sidebar")?.getArgumentCompletions;
	assert.ok(completions, "pi-status:sidebar declares completions");
	assert.deepEqual(completions("en"), [{ value: "enable", label: "enable" }]);
	assert.equal(completions("zz"), null);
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

test("session_start with sidebar enabled spawns the ensure-all daemon via run-shell -b", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({ cwd: harness.root, sessionId: "sess-allwin" });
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
	assert.equal(command.startsWith("node "), false, command);
	assert.equal(command.includes("TMUX_PANE="), false, command);
	assert.equal(command.includes(join(EXT_DIR, "sidebar-cli.ts")), true, command);
	assert.equal(command.includes(" ensure-all "), true, command);
	assert.equal(command.includes(`--store ${harness.storeDir}`), true, command);
	assert.equal(command.includes("--width 34"), true, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes("--all-sessions"), true, command);
	assert.equal(command.includes("--session "), false, command);
	assert.equal(command.includes("--exit-when-empty 600"), true, command);
	// ensureAll never touches panes directly; the daemon does.
	assert.equal(tmux.commands("list-panes").length, 0);
	assert.equal(tmux.commands("split-window").length, 0);
	assert.equal(tmux.commands("set-option").length, 0);
});

test("session_start passes --session to ensure-all when allSessions is false", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	writeProjectConfig(harness.root, { tmux: { sidebar: { allSessions: false } } });
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-allwin-session",
		projectTrusted: true,
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const shell = shells[0] ?? [];
	assert.equal(shell.length, 3);
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false);
	const command = shell[2] ?? "";
	assert.equal(command.startsWith("TMUX_PANE="), false, command);
	assert.equal(command.includes(" ensure-all "), true, command);
	assert.equal(command.includes(" --session "), true, command);
	assert.equal(command.includes("--all-sessions"), false, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes("--exit-when-empty 600"), true, command);
	assert.equal(tmux.commands("split-window").length, 0);
});

test("session_start skips the sidebar when enabled is false", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	writeProjectConfig(harness.root, {
		tmux: { sidebar: { enabled: false, width: 44, allSessions: false } },
	});
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-off",
		projectTrusted: true,
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	assert.equal(tmux.commands("run-shell").length, 0);
	assert.equal(tmux.commands("list-panes").length, 0);
	assert.equal(tmux.commands("split-window").length, 0);

	await pi.runCommandNamed("pi-status:sidebar", "enable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar enabled",
		level: "info",
	});
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const command = shells[0]?.[2] ?? "";
	assert.equal(command.includes(" ensure-all "), true, command);
	assert.equal(command.includes(`--store ${harness.storeDir}`), true, command);
	assert.equal(command.includes("--width 44"), true, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes(" --session "), true, command);
	assert.equal(command.includes("--all-sessions"), false, command);
	assert.equal(command.includes("--exit-when-empty 600"), true, command);
	assert.equal(tmux.commands("split-window").length, 0);
});

test("legacy allWindows config keys are ignored without error", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	writeProjectConfig(harness.root, { tmux: { sidebar: { allWindows: false } } });
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-legacy-allwindows",
		projectTrusted: true,
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const shell = shells[0] ?? [];
	assert.equal(shell.length, 3);
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false);
	const command = shell[2] ?? "";
	assert.equal(command.includes(" ensure-all "), true, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes("TMUX_PANE="), false, command);
	assert.equal(tmux.commands("split-window").length, 0);
	assert.equal(tmux.commands("list-panes").length, 0);

	const { resolveConfig } = getModule();
	const resolved = resolveConfig({ tmux: { sidebar: { allWindows: false } } });
	assert.deepEqual(resolved.tmux.sidebar, SIDEBAR_DEFAULTS);
	assert.equal("allWindows" in resolved.tmux.sidebar, false);
});

test("pi-status:sidebar enable spawns the ensure-all daemon", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-enable",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	tmux.clear();

	await pi.runCommandNamed("pi-status:sidebar", "enable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar enabled",
		level: "info",
	});
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const shell = shells[0] ?? [];
	assert.equal(shell.length, 3);
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false);
	const command = shell[2] ?? "";
	assert.equal(command.startsWith(process.execPath), true, command);
	assert.equal(command.includes(join(EXT_DIR, "sidebar-cli.ts")), true, command);
	assert.equal(command.includes(" ensure-all "), true, command);
	assert.equal(command.includes(`--store ${harness.storeDir}`), true, command);
	assert.equal(command.includes("--width 34"), true, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes("--all-sessions"), true, command);
	assert.equal(command.includes("--session "), false, command);
	assert.equal(command.includes("--exit-when-empty 600"), true, command);
	assert.equal(command.includes("TMUX_PANE="), false, command);
	assert.equal(tmux.commands("split-window").length, 0);
	assert.equal(tmux.commands("list-panes").length, 0);
	assert.equal(tmux.commands("set-option").length, 0);
});

test("pi-status:sidebar enable is safe to repeat and is case-insensitive with extra words", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-repeat",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	const started = tmux.commands("run-shell");
	assert.equal(started.length, 1);
	tmux.clear();

	await pi.runCommandNamed("pi-status:sidebar", "enable", ctx);
	await pi.runCommandNamed("pi-status:sidebar", "enable", ctx);
	await pi.runCommandNamed("pi-status:sidebar", "  ENABLE  now please ", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar enabled",
		level: "info",
	});
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 3);
	assert.deepEqual(shells[0], started[0]);
	assert.deepEqual(shells[1], started[0]);
	assert.deepEqual(shells[2], started[0]);
	for (const shell of shells) {
		assert.equal(shell.length, 3);
		assert.equal(shell[1], "-b");
		assert.equal(shell.includes("-t"), false);
		assert.equal((shell[2] ?? "").includes("TMUX_PANE="), false);
	}
	assert.equal(tmux.commands("split-window").length, 0);
});

test("pi-status:sidebar disable closes all sidebar panes and persists enabled=false", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-disable",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	tmux.clear();

	await pi.runCommandNamed("pi-status:sidebar", "disable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar disabled",
		level: "info",
	});
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const shell = shells[0] ?? [];
	assert.equal(shell.length, 3);
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false);
	const command = shell[2] ?? "";
	assert.equal(command.includes(" close-all "), true, command);
	assert.equal(command.includes(`--store ${harness.storeDir}`), true, command);
	assert.equal(command.includes("--width"), false, command);
	assert.equal(tmux.commands("split-window").length, 0);

	await pi.runCommandNamed("pi-status:sidebar", "", ctx);
	const state = notifications[notifications.length - 1];
	assert.ok(state, "state notified");
	assert.equal(state.level, "info");
	assert.equal(state.message.includes("enabled=false"), true, state.message);
});

test("pi-status:sidebar reload restarts the daemon without changing enabled", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-reload",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	tmux.clear();

	await pi.runCommandNamed("pi-status:sidebar", "disable", ctx);
	assert.equal(tmux.commands("run-shell").length, 1);
	tmux.clear();

	await pi.runCommandNamed("pi-status:sidebar", "reload", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar reloaded",
		level: "info",
	});
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	const shell = shells[0] ?? [];
	assert.equal(shell.length, 3);
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false);
	const command = shell[2] ?? "";
	assert.equal(command.includes(" reload-all "), true, command);
	assert.equal(command.includes(`--store ${harness.storeDir}`), true, command);
	assert.equal(command.includes("--width 34"), true, command);
	assert.equal(command.includes("--all-windows"), true, command);
	assert.equal(command.includes("--all-sessions"), true, command);
	assert.equal(command.includes("--exit-when-empty 600"), true, command);
	assert.equal(command.includes("TMUX_PANE="), false, command);

	await pi.runCommandNamed("pi-status:sidebar", "", ctx);
	const state = notifications[notifications.length - 1];
	assert.ok(state, "state notified");
	assert.equal(state.message.includes("enabled=false"), true, state.message);
});

test("pi-status:sidebar toggle opens when no sidebar pane exists", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	tmux.setPanes([]);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-toggle-on",
	});

	await pi.runCommandNamed("pi-status:sidebar", "toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar on",
		level: "info",
	});
	const lists = tmux.commands("list-panes");
	assert.equal(lists.length, 1);
	// The recorder splits argv on tabs, so the `#{pane_id}\t#{@pi_sidebar}` format
	// arrives as two recorded args.
	assert.deepEqual(panesQuery(lists[0] ?? []), ["list-panes", "-a", "-F", "#{pane_id}\t#{@pi_sidebar}"]);
	const shells = tmux.commands("run-shell");
	assert.equal(shells.length, 1);
	assert.equal(shells[0]?.length, 3);
	assert.equal(shells[0]?.[1], "-b");
	assert.equal((shells[0]?.[2] ?? "").includes(" ensure-all "), true);
	assert.equal(tmux.commands("split-window").length, 0);
});

test("pi-status:sidebar toggle closes when a sidebar pane exists anywhere on the server", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-toggle-off",
	});

	tmux.setPanes(["%7\t1"]);
	await pi.runCommandNamed("pi-status:sidebar", "toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar off",
		level: "info",
	});
	const markedLists = tmux.commands("list-panes");
	assert.equal(markedLists.length, 1);
	assert.deepEqual(panesQuery(markedLists[0] ?? []), ["list-panes", "-a", "-F", "#{pane_id}\t#{@pi_sidebar}"]);
	const offShells = tmux.commands("run-shell");
	assert.equal(offShells.length, 1);
	assert.equal((offShells[0]?.[2] ?? "").includes(" close-all "), true);
	assert.equal(tmux.commands("split-window").length, 0);

	// Only unmarked panes on the server -> treated as "no sidebar pane" -> opens.
	tmux.clear();
	tmux.setPanes(["%7\t0"]);
	await pi.runCommandNamed("pi-status:sidebar", "toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar on",
		level: "info",
	});
	const onShells = tmux.commands("run-shell");
	assert.equal(onShells.length, 1);
	assert.equal((onShells[0]?.[2] ?? "").includes(" ensure-all "), true);
	assert.equal((onShells[0]?.[2] ?? "").includes(" close-all "), false);

	// One marked pane among unmarked ones anywhere on the server -> closes.
	tmux.clear();
	tmux.setPanes(["%7\t0", "%8\t1"]);
	await pi.runCommandNamed("pi-status:sidebar", "toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar off",
		level: "info",
	});
	const mixedShells = tmux.commands("run-shell");
	assert.equal(mixedShells.length, 1);
	assert.equal((mixedShells[0]?.[2] ?? "").includes(" close-all "), true);
});

test("pi-status:sidebar without arguments prints state and usage", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	tmux.setPanes(["%7\t1"]);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({
		cwd: harness.root,
		sessionId: "sess-sidebar-state",
	});
	const expected = [
		"pi-status: sidebar enabled=true panes=yes width=34",
		"usage: /pi-status:sidebar [enable|disable|reload|toggle]",
	].join("\n");

	await pi.runCommandNamed("pi-status:sidebar", "", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: expected,
		level: "info",
	});
	await pi.runCommandNamed("pi-status:sidebar", "frobnicate", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: expected,
		level: "warning",
	});
});

test("pi-status:sidebar outside tmux warns and still flips enabled", { skip: noHooks }, async (t) => {
	createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ sessionId: "sess-sidebar-no-tmux" });
	const usage = "usage: /pi-status:sidebar [enable|disable|reload|toggle]";

	await pi.runCommandNamed("pi-status:sidebar", "enable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar enabled (tmux unavailable)",
		level: "warning",
	});
	await pi.runCommandNamed("pi-status:sidebar", "", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: `pi-status: sidebar enabled=true panes=no width=34\n${usage}`,
		level: "info",
	});
	await pi.runCommandNamed("pi-status:sidebar", "disable", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar disabled (tmux unavailable)",
		level: "warning",
	});
	await pi.runCommandNamed("pi-status:sidebar", "", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: `pi-status: sidebar enabled=false panes=no width=34\n${usage}`,
		level: "info",
	});
	await pi.runCommandNamed("pi-status:sidebar", "reload", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar reloaded (tmux unavailable)",
		level: "warning",
	});
	await pi.runCommandNamed("pi-status:sidebar", "toggle", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar on (tmux unavailable)",
		level: "warning",
	});
});

test("pi-status:sidebar refuses to run outside the TUI", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const tmux = installFakeTmux(harness.root);
	const pi = createFakePi();
	getExtension()(pi);
	const printed = createFakeCtx({
		hasUI: true,
		mode: "print",
		cwd: harness.root,
		sessionId: "sess-sidebar-print",
	});
	await pi.runCommandNamed("pi-status:sidebar", "enable", printed.ctx);
	assert.deepEqual(printed.notifications[printed.notifications.length - 1], {
		message: "pi-status: sidebar unavailable outside the TUI",
		level: "warning",
	});
	assert.deepEqual(tmux.calls(), []);

	for (const options of [
		{ hasUI: false, mode: "print" },
		{ hasUI: false, mode: "tui" },
	]) {
		const headless = createFakeCtx({
			...options,
			cwd: harness.root,
			sessionId: `sess-sidebar-headless-${options.mode}`,
		});
		await pi.runCommandNamed("pi-status:sidebar", "toggle", headless.ctx);
		assert.equal(headless.notifications.length, 0);
		assert.deepEqual(tmux.calls(), []);
	}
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

test("/pi-status status reports session, worktree, subagents and sidebar", { skip: noHooks }, async (t) => {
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
		`cwd: ${repoDir}`,
		"title: status-demo",
		`worktree: ${worktreeLabel}`,
		"subagents: 1 active / 1 shown",
		`store: ${resolve(harness.storeDir)}`,
		`sidebar: enabled, pane=-, window=-`,
	]) {
		assert.ok(lines.includes(expected), `status output missing line: ${expected}`);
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

interface FakeStatusline {
	requests: Array<Record<string, unknown>>;
	setResponder(fn: (request: Record<string, unknown>) => unknown): void;
}

// Stands in for pi-statusline's render service over the documented protocol:
// requests arrive on `pi-statusline:render`, replies are emitted synchronously
// on `pi-statusline:render:reply:<id>` (which is what the extension's
// register-listener-before-emit order expects). Install before startSession.
function installFakeStatusline(pi: FakePi): FakeStatusline {
	const requests: Array<Record<string, unknown>> = [];
	let responder: (request: Record<string, unknown>) => unknown = () => undefined;
	pi.events.on("pi-statusline:render", (data) => {
		const request = data as Record<string, unknown>;
		requests.push(request);
		const reply = responder(request);
		if (reply === undefined) return;
		pi.events.emit(`pi-statusline:render:reply:${String(request.requestId)}`, reply);
	});
	return {
		requests,
		setResponder(fn) {
			responder = fn;
		},
	};
}

function renderReplyListeners(pi: FakePi): string[] {
	return pi.events.keys().filter((key) => key.startsWith("pi-statusline:render:reply:"));
}

function statuslineOf(record: Record<string, unknown> | null): unknown {
	return record?.statusline;
}

test("computeStatuslineWidth and the statusline protocol constants", { skip: noHooks }, () => {
	const mod = getModule();
	assert.equal(mod.STATUSLINE_RENDER_CHANNEL, "pi-statusline:render");
	assert.equal(mod.STATUSLINE_REPLY_CHANNEL_PREFIX, "pi-statusline:render:reply:");
	assert.equal(mod.STATUSLINE_RENDER_TIMEOUT_MS, 500);
	assert.equal(mod.STATUSLINE_RENDER_INTERVAL_MS, 1000);
	const cases: Array<[number, number]> = [
		[4, 8],
		[12, 8],
		[13, 9],
		[30, 26],
		[34, 30],
		[34.9, 30],
		[500, 496],
	];
	for (const [input, expected] of cases) {
		assert.equal(mod.computeStatuslineWidth(input), expected, `width(${input})`);
	}
});

test("TUI session_start requests a sidebar statusline render", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-request",
		sessionName: "statusline",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	// session_start publishes several times (activate + captureSessionContext),
	// so only assert that at least one request happened and every one is valid.
	assert.ok(fake.requests.length >= 1, "render requested");
	const { computeStatuslineWidth } = getModule();
	for (const request of fake.requests) {
		assert.equal(request.variant, "sidebar");
		assert.equal(request.width, computeStatuslineWidth(34));
		assert.equal(typeof request.requestId, "string");
		assert.ok((request.requestId as string).length > 0);
	}
	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.equal(Object.hasOwn(record, "statusline"), false, "no reply yet -> no statusline");
});

test("a statusline reply writes the snapshot and survives a state change", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	const lines = ["\x1b[38;2;122;162;247m~/repo\x1b[0m main", "42M 135k $0.000"];
	fake.setResponder(() => ({ lines }));
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-reply",
		sessionName: "statusline",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.equal(record.state, "idle");
	assert.equal(record.sessionId, "sess-sl-reply");
	assert.equal(record.cwd, workDir);
	assert.deepEqual(statuslineOf(record), { width: 30, lines });
	const updatedAt = record.updatedAt;

	// A state change publishes while no statusline reply arrives at all: publish()
	// itself must carry the last rendered snapshot, so the record keeps `statusline`.
	fake.setResponder(() => undefined);
	const requestsBefore = fake.requests.length;
	pi.emitLifecycle("before_provider_request", {}, ctx);
	assert.ok(fake.requests.length > requestsBefore, "state publish requested a render");
	const afterGen = readRecord(harness.storeDir);
	assert.ok(afterGen, "record republished");
	assert.equal(afterGen.state, "gen");
	assert.equal(afterGen.sessionId, "sess-sl-reply");
	assert.equal(afterGen.cwd, workDir);
	assert.deepEqual(statuslineOf(afterGen), { width: 30, lines });
	assert.ok((afterGen.updatedAt as number) >= (updatedAt as number));

	// The periodic pump still refreshes, but an unchanged reply is a no-op because
	// `lastStatusline` survives publishes (same inode/mtime, statusline unchanged).
	const path = recordPath(harness.storeDir);
	const before = statSync(path, { bigint: true });
	fake.setResponder(() => ({ lines }));
	const pumpRequestsBefore = fake.requests.length;
	await delay(1300);
	assert.ok(
		fake.requests.length > pumpRequestsBefore,
		"the 1 Hz pump rendered again during the wait",
	);
	const unchanged = statSync(path, { bigint: true });
	assert.equal(unchanged.ino, before.ino, "unchanged reply must not rewrite the record");
	assert.equal(unchanged.mtimeNs, before.mtimeNs, "unchanged reply must not touch the record");
	const after = readRecord(harness.storeDir);
	assert.equal(after?.state, "gen");
	assert.deepEqual(statuslineOf(after), { width: 30, lines });
});

test("a second state publish without any statusline reply leaves no statusline", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	fake.setResponder(() => undefined);
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-noreply",
		sessionName: "noreply",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.equal(Object.hasOwn(record, "statusline"), false, "no reply -> no statusline");

	pi.emitLifecycle("before_provider_request", {}, ctx);
	const afterGen = readRecord(harness.storeDir);
	assert.ok(afterGen, "record republished");
	assert.equal(afterGen.state, "gen");
	assert.equal(
		Object.hasOwn(afterGen, "statusline"),
		false,
		"publish without a snapshot ever received keeps the key absent",
	);
});

test("publishState carries `lastStatusline` even when the on-disk record is gone", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	const lines = ["~/repo main", "42M 135k"];
	fake.setResponder(() => ({ lines }));
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-detached",
		sessionName: "detached",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published");
	assert.deepEqual(statuslineOf(record), { width: 30, lines });

	// Discriminate the publishState() spread from store.publish()'s on-disk
	// fallback: with the record file gone there is no on-disk statusline to
	// preserve, so the snapshot can only survive via publishState() itself.
	rmSync(recordPath(harness.storeDir));
	assert.equal(existsSync(recordPath(harness.storeDir)), false, "record removed");
	fake.setResponder(() => undefined);
	pi.emitLifecycle("before_provider_request", {}, ctx);

	const republished = readRecord(harness.storeDir);
	assert.ok(republished, "record republished after deletion");
	assert.equal(republished.state, "gen");
	assert.equal(republished.sessionId, "sess-sl-detached");
	assert.equal(republished.cwd, workDir);
	assert.deepEqual(statuslineOf(republished), { width: 30, lines });
});

test("the 1000 ms pump dedupes identical replies and republishes changed ones", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	let lines = ["L1"];
	fake.setResponder(() => ({ lines }));
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-pump",
		sessionName: "statusline",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const initial = readRecord(harness.storeDir);
	assert.ok(initial, "record published");
	assert.deepEqual(statuslineOf(initial), { width: 30, lines: ["L1"] });
	const updatedAt = initial.updatedAt;
	const path = recordPath(harness.storeDir);
	const before = statSync(path, { bigint: true });
	const requestsBefore = fake.requests.length;

	// One tick at 1000 ms with identical lines: the record must not be rewritten
	// (same inode because the atomic tmp+rename write is what would replace it).
	await delay(1300);
	assert.ok(fake.requests.length > requestsBefore, "the 1 Hz pump requested a render");
	const unchanged = statSync(path, { bigint: true });
	assert.equal(unchanged.ino, before.ino, "identical lines must not rewrite the record");
	assert.equal(unchanged.mtimeNs, before.mtimeNs, "identical lines must not touch the record");
	const same = readRecord(harness.storeDir);
	assert.deepEqual(statuslineOf(same), { width: 30, lines: ["L1"] });
	assert.equal(same?.updatedAt, updatedAt);

	// Changed lines are published on the next tick; updatedAt stays untouched so
	// sidebar sort order and staleness semantics keep following `publish`.
	lines = ["L2"];
	await delay(1300);
	const changed = readRecord(harness.storeDir);
	assert.deepEqual(statuslineOf(changed), { width: 30, lines: ["L2"] });
	assert.equal(changed?.updatedAt, updatedAt, "a statusline patch must not refresh updatedAt");
	assert.equal(changed?.state, "idle");
	assert.equal(changed?.sessionId, "sess-sl-pump");
	const after = statSync(path, { bigint: true });
	assert.notEqual(after.ino, before.ino, "changed lines rewritten atomically");
});

test("statusline width follows the configured sidebar width", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	writeProjectConfig(workDir, { tmux: { sidebar: { width: 50 } } });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	fake.setResponder(() => ({ lines: ["wide"] }));
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-width",
		sessionName: "width",
		projectTrusted: true,
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	assert.ok(fake.requests.length >= 1);
	for (const request of fake.requests) {
		assert.equal(request.width, 46, "50 - 4");
		assert.equal(request.variant, "sidebar");
	}
	assert.deepEqual(statuslineOf(readRecord(harness.storeDir)), { width: 46, lines: ["wide"] });
});

test("statusline error replies and timeouts leave the record without statusline", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	fake.setResponder(() => ({ error: "bad width" }));
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-error",
		sessionName: "error",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	const record = readRecord(harness.storeDir);
	assert.ok(record, "record published despite the error reply");
	assert.equal(Object.hasOwn(record, "statusline"), false, "{ error } leaves no statusline");
	assert.equal(renderReplyListeners(pi).length, 0, "error reply drops its listener");

	// No reply at all: the request is pending until the 500 ms timeout expires.
	fake.setResponder(() => undefined);
	const before = fake.requests.length;
	pi.emitLifecycle("before_provider_request", {}, ctx);
	assert.ok(fake.requests.length > before, "new render request emitted");
	assert.ok(renderReplyListeners(pi).length >= 1, "pending reply listener registered");
	await delay(560);
	assert.equal(renderReplyListeners(pi).length, 0, "timeout removes the reply listener");
	assert.equal(
		Object.hasOwn(readRecord(harness.storeDir) as Record<string, unknown>, "statusline"),
		false,
		"timeout leaves no statusline",
	);
});

test("statusline replies with empty or malformed lines are ignored", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	// Answer the session_start requests so only loop-driven requests are pending.
	fake.setResponder(() => ({ error: "no footer" }));
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-malformed",
		sessionName: "malformed",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(renderReplyListeners(pi).length, 0);

	const replies: unknown[] = [
		{ lines: [] },
		{ lines: ["a", 3] },
		{ lines: ["a", null] },
		{ lines: "nope" },
		{ lines: ["multi\nline"] },
		{ lines: ["cr\rline"] },
		{},
		null,
		"x",
		5,
		[],
	];
	for (const reply of replies) {
		fake.setResponder(() => reply);
		pi.emitLifecycle("before_provider_request", {}, ctx);
		const record = readRecord(harness.storeDir);
		assert.ok(record, "record still present");
		assert.equal(
			Object.hasOwn(record, "statusline"),
			false,
			`ignored reply: ${JSON.stringify(reply)}`,
		);
		assert.equal(renderReplyListeners(pi).length, 0, "reply listener always cleaned up");
	}

	// A valid reply after the garbage still lands.
	fake.setResponder(() => ({ lines: ["ok"] }));
	pi.emitLifecycle("before_provider_request", {}, ctx);
	assert.deepEqual(statuslineOf(readRecord(harness.storeDir)), { width: 30, lines: ["ok"] });
});

test("non-TUI sessions emit no statusline render request", { skip: noHooks }, (t) => {
	const harness = createHarness(t);
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		hasUI: false,
		mode: "print",
		sessionId: "sess-sl-print",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);

	assert.equal(fake.requests.length, 0);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
});

test("session_shutdown stops the statusline pump and drops pending replies", { skip: noHooks }, async (t) => {
	const harness = createHarness(t);
	const workDir = join(harness.root, "work");
	mkdirSync(workDir, { recursive: true });
	const pi = createFakePi();
	const fake = installFakeStatusline(pi);
	fake.setResponder(() => ({ lines: ["L1"] }));
	getExtension()(pi);
	const { ctx } = createFakeCtx({
		cwd: workDir,
		sessionId: "sess-sl-shutdown",
		sessionName: "shutdown",
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.deepEqual(statuslineOf(readRecord(harness.storeDir)), { width: 30, lines: ["L1"] });

	// Leave a request unanswered so a pending reply listener exists at shutdown.
	fake.setResponder(() => undefined);
	pi.emitLifecycle("before_provider_request", {}, ctx);
	assert.ok(renderReplyListeners(pi).length >= 1, "pending reply listener present");

	pi.emitLifecycle("session_shutdown", {}, ctx);
	assert.equal(renderReplyListeners(pi).length, 0, "pending reply listeners dropped");
	assert.equal(existsSync(recordPath(harness.storeDir)), false, "record removed");
	const requestsAtShutdown = fake.requests.length;
	await delay(1200);
	assert.equal(fake.requests.length, requestsAtShutdown, "no render request after shutdown");

	// A fresh activation publishes the same lines again (dedupe cache cleared).
	fake.setResponder(() => ({ lines: ["L1"] }));
	startSession(pi, ctx, harness.agentDir);
	assert.deepEqual(statuslineOf(readRecord(harness.storeDir)), { width: 30, lines: ["L1"] });
});
