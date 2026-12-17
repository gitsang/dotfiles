import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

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
	handler: (args: string, ctx: unknown) => Promise<void> | void;
}

interface FakePi {
	events: FakeEvents;
	on(name: string, handler: LifecycleHandler): () => void;
	registerCommand(name: string, def: CommandDef): void;
	emitLifecycle(name: string, event: unknown, ctx: unknown): void;
	runCommand(args: string, ctx: unknown): Promise<void>;
}

interface FakeCtx {
	hasUI: boolean;
	mode: string;
	cwd: string;
	sessionManager: {
		getSessionId(): string;
		getSessionName(): string;
	};
	ui: {
		notify(message: string, level?: string): void;
		setStatus(key: string, value: string | undefined): void;
	};
	isProjectTrusted(): boolean;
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
	};
}

interface FakeCtxOptions {
	mode?: string;
	hasUI?: boolean;
	cwd?: string;
	sessionId?: string;
	sessionName?: string;
}

function createFakeCtx(options: FakeCtxOptions = {}): {
	ctx: FakeCtx;
	notifications: Array<{ message: string; level: string }>;
	statusCalls: Array<[string, string | undefined]>;
} {
	const notifications: Array<{ message: string; level: string }> = [];
	const statusCalls: Array<[string, string | undefined]> = [];
	const sessionId = options.sessionId ?? "session-1";
	const sessionName = options.sessionName ?? "";
	const ctx: FakeCtx = {
		hasUI: options.hasUI ?? true,
		mode: options.mode ?? "tui",
		cwd: options.cwd ?? process.cwd(),
		sessionManager: {
			getSessionId: () => sessionId,
			getSessionName: () => sessionName,
		},
		ui: {
			notify(message: string, level = "info") {
				notifications.push({ message, level });
			},
			setStatus(key: string, value: string | undefined) {
				statusCalls.push([key, value]);
			},
		},
		isProjectTrusted: () => false,
	};
	return { ctx, notifications, statusCalls };
}

function writeEnvConfig(agentDir: string, config: unknown): void {
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(join(agentDir, "pi-status.json"), `${JSON.stringify(config)}\n`, "utf8");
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
}

function saveEnv(): SavedEnv {
	return {
		TMUX: process.env.TMUX,
		TMUX_PANE: process.env.TMUX_PANE,
		PI_STATUS_TEST_AGENT_DIR: process.env.PI_STATUS_TEST_AGENT_DIR,
	};
}

function restoreEnv(saved: SavedEnv): void {
	const values: Record<keyof SavedEnv, string | undefined> = saved;
	for (const key of ["TMUX", "TMUX_PANE", "PI_STATUS_TEST_AGENT_DIR"] as const) {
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

function subagentsOf(record: Record<string, unknown>): Array<Record<string, unknown>> {
	return (record.subagents as Array<Record<string, unknown>> | undefined) ?? [];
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
	assert.equal(mod.SIDEBAR_WIDTH_MIN, 4);
	assert.equal(mod.SIDEBAR_WIDTH_MAX, 500);
	assert.equal(mod.SB_PUBLISH_DEBOUNCE_MS, 200);
});

test("resolveConfig fills defaults", { skip: noHooks }, () => {
	const { resolveConfig } = getModule();
	const resolved = resolveConfig({});
	assert.deepEqual(resolved.tmux.sidebar, SIDEBAR_DEFAULTS);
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
	});
	harness.shutdown(pi, ctx);
	startSession(pi, ctx, harness.agentDir);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
	assert.equal(readRecord(harness.storeDir), null);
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

// `sidebar toggle` is not covered here: it spawns `node sidebar-cli.ts toggle`
// via spawnSync, which is slow and couples this file to the concurrently edited
// CLI; sidebar-cli.test.ts covers toggle and index.ts only delegates to it.
test("/pi-status sidebar subcommands without tmux", { skip: noHooks }, async (t) => {
	createHarness(t);
	const pi = createFakePi();
	getExtension()(pi);
	const { ctx, notifications } = createFakeCtx({ sessionId: "sess-sidebar" });
	const last = (): { message: string; level: string } => {
		const entry = notifications[notifications.length - 1];
		assert.ok(entry, "notification emitted");
		return entry;
	};

	await pi.runCommand("sidebar", ctx);
	assert.deepEqual(last(), {
		message: "pi-status: sidebar unavailable (not in tmux or disabled)",
		level: "warning",
	});
	await pi.runCommand("sidebar ensure", ctx);
	assert.deepEqual(last(), {
		message: "pi-status: sidebar unavailable (not in tmux or disabled)",
		level: "warning",
	});
	await pi.runCommand("sidebar off", ctx);
	assert.deepEqual(last(), {
		message: "pi-status: sidebar disabled (pane left running)",
		level: "info",
	});
	await pi.runCommand("sidebar on", ctx);
	assert.deepEqual(last(), {
		message: "pi-status: sidebar enabled, pane unavailable (not in tmux)",
		level: "warning",
	});
	await pi.runCommand("sidebar bogus", ctx);
	assert.deepEqual(last(), {
		message: "usage: /pi-status sidebar [on|off|ensure|toggle]",
		level: "warning",
	});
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

	await pi.runCommand("sidebar ensure", ctx);
	assert.deepEqual(notifications[notifications.length - 1], {
		message: "pi-status: sidebar unavailable outside the TUI",
		level: "warning",
	});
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
	assert.equal(notifications.length, 5);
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
	const a = createFakeCtx({ cwd: workA, sessionId: "a", sessionName: "Alpha" });
	const b = createFakeCtx({ cwd: workB, sessionId: "b", sessionName: "Beta" });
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

	piA.events.emit("pi-focus:change", { focused: false });
	piA.emitLifecycle("agent_settled", {}, a.ctx);
	assert.equal(readRecord(harness.storeDir)?.state, "done");
	const afterSettleB = readRecord(storeDirB);
	assert.equal(afterSettleB?.state, "idle");
	assert.equal(afterSettleB?.sessionId, "b");
	assert.equal(afterSettleB?.cwd, workB);

	piA.emitLifecycle("session_shutdown", {}, a.ctx);
	piB.emitLifecycle("session_shutdown", {}, b.ctx);
	assert.equal(existsSync(recordPath(harness.storeDir)), false);
	assert.equal(existsSync(recordPath(storeDirB)), false);
});
