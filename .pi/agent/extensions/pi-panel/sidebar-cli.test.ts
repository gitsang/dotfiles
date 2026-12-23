import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import test, { after, afterEach, before } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
	acquireEnsureAllLock,
	buildEnsureAllCommand,
	buildWatchCommand,
	CLOSE_ALL_POLL_MS,
	CLOSE_ALL_WAIT_MS,
	closeAll,
	ensureAllLockPath,
	ensureAllServerId,
	ensureAllTick,
	main,
	parseArgs,
	paintDiff,
	reloadAll,
	resolveHostPaneId,
	resolveRenderHeight,
	resolveHostWindowId,
	shellQuote,
} from "./sidebar-cli.ts";
import type { CliIO, CliStdin } from "./sidebar-cli.ts";
import { sidebarGuardValue, sidebarLayoutHookArgs, sidebarResizeHookArgs } from "./sidebar-resize.ts";

const cliPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
const DEAD_PID = 2147483647;
const TMUX_ENV = "/tmp/tmux-1000/default,42,0";
const TMUX_SERVER = "/tmp/tmux-1000/default,42";
const LONG_TITLE = "abcdefghij".repeat(6);
const FRAME_MARKER = "\x1b[H";
const hooksAvailable = typeof registerHooks === "function";

// Test isolation: no test in this file may ever reach the real tmux binary or the live
// tmux server. Three layers: (1) process.env loses TMUX/TMUX_PANE and gets a private
// TMUX_TMPDIR for the whole file, (2) in-process callers inject `refuseTmux`, which
// records the argv and throws, (3) child CLI processes get a PATH holding only a
// recording `tmux` shim that exits 127, plus the same private TMUX_TMPDIR.
const tmuxAttempts: string[][] = [];

const refuseTmux = (args: string[]): string => {
	tmuxAttempts.push(args.slice());
	throw new Error(`refusing to run tmux: ${args.join(" ")}`);
};

let guardRoot = "";

const savedTmuxEnv: {
	TMUX: string | undefined;
	TMUX_PANE: string | undefined;
	TMUX_TMPDIR: string | undefined;
} = {
	TMUX: process.env.TMUX,
	TMUX_PANE: process.env.TMUX_PANE,
	TMUX_TMPDIR: process.env.TMUX_TMPDIR,
};

// The shipped pi-status render config animates `piState.gen` with braille frames,
// which would make the watch loop repaint at 10 Hz in every subagent test. Point
// both pi-status config layers at nothing for this file; the animation tests swap
// PI_STATUS_TEST_EXT_CONFIG for a temp config of their own.
const savedFramesEnv: {
	PI_STATUS_TEST_EXT_CONFIG: string | undefined;
	PI_CODING_AGENT_DIR: string | undefined;
} = {
	PI_STATUS_TEST_EXT_CONFIG: process.env.PI_STATUS_TEST_EXT_CONFIG,
	PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
};
const NO_EXTENSION_CONFIG = join(tmpdir(), "pi-panel-no-extension-config.json");
const NO_AGENT_DIR = join(tmpdir(), "pi-panel-no-agent-dir");

function restoreEnvVar(
	name: "TMUX" | "TMUX_PANE" | "TMUX_TMPDIR",
	value: string | undefined,
): void {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

before(() => {
	guardRoot = mkdtempSync(join(tmpdir(), "pi-status-guard-"));
	mkdirSync(join(guardRoot, "tmux-tmp"), { recursive: true });
	delete process.env.TMUX;
	delete process.env.TMUX_PANE;
	process.env.TMUX_TMPDIR = join(guardRoot, "tmux-tmp");
	process.env.PI_STATUS_TEST_EXT_CONFIG = NO_EXTENSION_CONFIG;
	process.env.PI_CODING_AGENT_DIR = NO_AGENT_DIR;
});

after(() => {
	restoreEnvVar("TMUX", savedTmuxEnv.TMUX);
	restoreEnvVar("TMUX_PANE", savedTmuxEnv.TMUX_PANE);
	restoreEnvVar("TMUX_TMPDIR", savedTmuxEnv.TMUX_TMPDIR);
	if (savedFramesEnv.PI_STATUS_TEST_EXT_CONFIG === undefined) delete process.env.PI_STATUS_TEST_EXT_CONFIG;
	else process.env.PI_STATUS_TEST_EXT_CONFIG = savedFramesEnv.PI_STATUS_TEST_EXT_CONFIG;
	if (savedFramesEnv.PI_CODING_AGENT_DIR === undefined) delete process.env.PI_CODING_AGENT_DIR;
	else process.env.PI_CODING_AGENT_DIR = savedFramesEnv.PI_CODING_AGENT_DIR;
	rmSync(guardRoot, { recursive: true, force: true });
});

afterEach(() => {
	assert.deepEqual(tmuxAttempts.splice(0), [], "a test reached the default tmux runner");
});

interface TmuxGuard {
	socketDir: string;
	env: (extra?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
	attempts: () => string[];
	logPath: string;
}

// Child-process guard: a private bin dir holding the only `tmux` a guarded child can
// resolve (a shim logging its argv and exiting 127) plus a private empty TMUX_TMPDIR.
// PATH is the shim dir alone, so a child cannot resolve the real tmux even if it shells
// out to it; anything else it tries to exec fails loudly with ENOENT instead.
function tmuxGuard(t: TestContext, base: NodeJS.ProcessEnv = process.env): TmuxGuard {
	const root = mkdtempSync(join(tmpdir(), "pi-status-childguard-"));
	const binDir = join(root, "bin");
	const socketDir = join(root, "tmux-tmp");
	const logPath = join(root, "tmux-attempts.log");
	mkdirSync(binDir, { recursive: true });
	mkdirSync(socketDir, { recursive: true });
	writeFileSync(logPath, "", "utf8");
	const script = [
		"#!/bin/sh",
		"if [ -n \"$PI_STATUS_TMUX_LOG\" ]; then printf '%s\\n' \"$*\" >> \"$PI_STATUS_TMUX_LOG\"; fi",
		"exit 127",
		"",
	].join("\n");
	writeFileSync(join(binDir, "tmux"), script, { mode: 0o755 });
	t.after(() => {
		rmSync(root, { recursive: true, force: true });
	});
	const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
		const result: NodeJS.ProcessEnv = {
			...base,
			PATH: binDir,
			TMUX_TMPDIR: socketDir,
			PI_STATUS_TMUX_LOG: logPath,
		};
		delete result.TMUX;
		delete result.TMUX_PANE;
		return { ...result, ...extra };
	};
	const attempts = (): string[] => {
		const raw = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
		return raw.split("\n").filter((line) => line.length > 0);
	};
	return { socketDir, env, attempts, logPath };
}

interface CaptureStream {
	write(chunk: string): boolean;
	isTTY?: boolean;
}

function capture(options: { isTTY?: boolean } = {}): { stream: CaptureStream; text: () => string } {
	let buffer = "";
	const stream: CaptureStream = {
		write(chunk: string): boolean {
			buffer += chunk;
			return true;
		},
	};
	if (options.isTTY !== undefined) stream.isTTY = options.isTTY;
	return {
		stream,
		text: () => buffer,
	};
}

interface FakeStdin {
	stdin: CliStdin;
	rawModes: boolean[];
	onCalls: () => number;
	listenerCount: () => number;
	emit: (chunk: Buffer | string) => void;
}

function fakeStdin(options: { raw?: boolean; off?: boolean } = {}): FakeStdin {
	const listeners: Array<(chunk: Buffer | string) => void> = [];
	const rawModes: boolean[] = [];
	let onCalls = 0;
	const stdin: CliStdin = {
		on(event: string, listener: (chunk: Buffer | string) => void): void {
			if (event !== "data") return;
			onCalls += 1;
			listeners.push(listener);
		},
	};
	if (options.off !== false) {
		stdin.off = (event: string, listener: (chunk: Buffer | string) => void): void => {
			if (event !== "data") return;
			const index = listeners.indexOf(listener);
			if (index >= 0) listeners.splice(index, 1);
		};
	}
	if (options.raw !== false) {
		stdin.setRawMode = (mode: boolean): void => {
			rawModes.push(mode);
		};
	}
	return {
		stdin,
		rawModes,
		onCalls: () => onCalls,
		listenerCount: () => listeners.length,
		emit: (chunk: Buffer | string) => {
			for (const listener of listeners.slice()) listener(chunk);
		},
	};
}

function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
	return new Promise((resolveWait, rejectWait) => {
		const started = Date.now();
		const check = () => {
			if (predicate()) {
				resolveWait();
				return;
			}
			if (Date.now() - started >= timeoutMs) {
				rejectWait(new Error("timed out waiting for condition"));
				return;
			}
			setTimeout(check, 5);
		};
		check();
	});
}

function stripSgr(text: string): string {
	return text.replace(/\x1b\[[0-9;]*m/g, "");
}

function visibleWidth(line: string): number {
	return [...stripSgr(line)].length;
}

function cardFrame(kind: "top" | "bottom", width = 80): string {
	const [left, right] = kind === "top" ? ["╭", "╮"] : ["╰", "╯"];
	return `${left}${"─".repeat(width - 2)}${right}`;
}

function cardRow(text: string, width = 80): string {
	const inner = width - 4;
	const pad = Math.max(0, inner - [...text].length);
	return `│ ${text}${" ".repeat(pad)} │`;
}

function outputLines(text: string): string[] {
	const lines = text.split("\n");
	if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
	return lines;
}

const ROW_TAIL = "\x1b[0m\x1b[K";

/** Apply one diff-paint chunk to a simulated pane screen (rows). */
function applyPaint(screen: string[], body: string): string[] {
	const next = screen.slice();
	const parts = body.split(/\x1b\[(\d+);1H/);
	for (let index = 1; index + 1 < parts.length; index += 2) {
		const row = Number(parts[index]) - 1;
		let content = parts[index + 1] ?? "";
		if (content === "\x1b[J") {
			next.length = Math.min(next.length, row);
			continue;
		}
		content = content.endsWith(ROW_TAIL) ? content.slice(0, -ROW_TAIL.length) : content;
		while (next.length < row) next.push("");
		next[row] = content;
	}
	return next;
}

/**
 * Replay every paint chunk in the output stream and return the full screen
 * (row list) after each repaint. Frames are diff-based now, so a chunk only
 * carries the rows that changed.
 */
function frameScreens(output: string): string[][] {
	const screens: string[][] = [];
	let screen: string[] = [];
	for (const raw of output.split(FRAME_MARKER).slice(1)) {
		// strip terminal protocol sequences (cursor hide/show, mouse on/off)
		const chunk = raw.replace(/\x1b\[\?[0-9;]*[a-zA-Z]/g, "");
		if (!/\x1b\[\d+;1H/.test(chunk)) continue;
		screen = applyPaint(screen, chunk);
		screens.push(screen);
	}
	return screens;
}

function frameBodies(output: string): string[] {
	return frameScreens(output).map((screen) => screen.join("\n"));
}

function frameRows(body: string): string[] {
	return body.length === 0 ? [] : body.split("\n");
}

function latestFrame(out: ReturnType<typeof capture>): string[] {
	const screens = frameScreens(out.text());
	const screen = screens[screens.length - 1] ?? [];
	let end = screen.length;
	while (end > 0 && screen[end - 1] === "") end -= 1;
	return screen.slice(0, end);
}

async function withTempStore(run: (dir: string) => Promise<void> | void): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "pi-status-test-"));
	try {
		await run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function writeRecord(storeDir: string, record: Record<string, unknown>): void {
	mkdirSync(storeDir, { recursive: true });
	writeFileSync(join(storeDir, `${String(record.pid)}.json`), `${JSON.stringify(record)}\n`, "utf8");
}

// v4.3 cards render the record's own statusline snapshot (never the legacy title line), so
// fixtures carry a two-line snapshot that keeps the card geometry every assertion expects.
function withStatusline(record: Record<string, unknown>): Record<string, unknown> {
	if (record.card !== undefined) return record;
	const title = typeof record.title === "string" ? record.title : "session";
	return { ...record, card: { width: 120, lines: [title, "ctx 0%"] } };
}

function liveRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return withStatusline({
		version: 1,
		pid: process.pid,
		sessionId: "s-live",
		state: "gen",
		updatedAt: Date.now(),
		title: "live session",
		...overrides,
	});
}

// A valid record whose pid is process.ppid (a second live pid).
function parentRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return withStatusline({
		version: 1,
		pid: process.ppid,
		sessionId: "s-parent",
		state: "idle",
		updatedAt: Date.now(),
		title: "parent session",
		...overrides,
	});
}

interface FakeRunner {
	calls: string[][];
	run: (args: string[]) => string;
}

function scriptedRun(responder: (args: string[]) => string): FakeRunner {
	const calls: string[][] = [];
	return {
		calls,
		run: (args: string[]) => {
			calls.push(args.slice());
			return responder(args);
		},
	};
}

function defaultResponder(overrides: Record<string, string> = {}): (args: string[]) => string {
	return (args) => {
		const command = args[0] ?? "";
		if (command in overrides) return overrides[command] ?? "";
		switch (command) {
			case "display-message":
				return "@3\n";
			case "list-panes":
				return "";
			case "split-window":
				return "%9\n";
			default:
				return "";
		}
	};
}

function watchResponder(
	options: { width?: string; hostWindow?: string; hostPane?: string; height?: string; sessionPanes?: string } = {},
): (args: string[]) => string {
	return (args) => {
		const command = args[0] ?? "";
		if (command === "display-message") {
			if (args[4] === "#{pane_width}") return options.width ?? "80";
			if (args[4] === "#{window_id}") return `${options.hostWindow ?? "@3"}\n`;
			if (args[4] === "#{pane_height}") return `${options.height ?? ""}`;
			if (args[4] === "#{pane_id}") return `${options.hostPane ?? ""}\n`;
			return "";
		}
		if (command === "list-panes") {
			if (args.includes("-s")) return options.sessionPanes ?? "";
			return "";
		}
		if (command === "split-window") return "%9\n";
		return "";
	};
}

function ensureAllResponder(
	windows: { all?: string; current?: string } = {},
	panes: Record<string, string> = {},
	splits: Record<string, string> = {},
): (args: string[]) => string {
	return (args) => {
		const command = args[0] ?? "";
		switch (command) {
			case "list-windows":
				if (args[1] === "-a") return windows.all ?? "";
				return windows.current ?? "";
			case "list-panes":
				return panes[args[2] ?? ""] ?? "";
			case "split-window":
				return splits[args[2] ?? ""] ?? "";
			default:
				return "";
		}
	};
}

interface EnsureAllHarness {
	fake: FakeRunner;
	out: ReturnType<typeof capture>;
	err: ReturnType<typeof capture>;
	promise: Promise<number>;
	settled: () => boolean;
	finish: () => Promise<number>;
}

interface EnsureAllLoopOptions {
	env?: NodeJS.ProcessEnv;
	run?: (args: string[]) => string;
	cwd?: string;
}

async function withEnsureAllLoop(
	argv: string[],
	options: EnsureAllLoopOptions,
	body: (harness: EnsureAllHarness) => Promise<void> | void,
): Promise<void> {
	const out = capture();
	const err = capture();
	const fake = scriptedRun(options.run ?? refuseTmux);
	let settled = false;
	const promise = main(argv, {
		env: options.env ?? {},
		run: fake.run,
		stdout: out.stream,
		stderr: err.stream,
		...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
	}).then((code) => {
		settled = true;
		return code;
	});
	const harness: EnsureAllHarness = {
		fake,
		out,
		err,
		promise,
		settled: () => settled,
		finish: async () => {
			process.emit("SIGINT");
			return await promise;
		},
	};
	try {
		await body(harness);
	} finally {
		process.emit("SIGINT");
		await promise.catch(() => 0);
	}
}

async function runMain(
	argv: string[],
	io: CliIO = {},
	options: { stdoutIsTTY?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	const out = capture(options.stdoutIsTTY !== undefined ? { isTTY: options.stdoutIsTTY } : {});
	const err = capture();
	const code = await main(argv, {
		...io,
		// Never let a caller fall back to the default tmux runner, even via `run: undefined`.
		run: io.run ?? refuseTmux,
		stdout: out.stream,
		stderr: err.stream,
	});
	return { code, stdout: out.text(), stderr: err.text() };
}

// Three live records covering every scope filter branch: in-scope pane, out-of-scope pane,
// and a record without a tmux location.
function scopeRecords(): Record<string, unknown>[] {
	return [
		liveRecord({
			title: "in session",
			state: "idle",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@1", paneId: "%5" },
		}),
		parentRecord({
			sessionId: "s-other-session",
			title: "other session",
			cwd: "/work/other",
			tmux: { serverId: TMUX_SERVER, windowId: "@2", paneId: "%9" },
		}),
		withStatusline({
			version: 1,
			pid: 1,
			sessionId: "s-no-tmux",
			state: "idle",
			updatedAt: Date.now(),
			title: "no tmux record",
			cwd: "/work/plain",
		}),
	];
}

const CLICK_RECORD = liveRecord({
	title: "click target",
	cwd: "/work/proj",
	tmux: { serverId: TMUX_SERVER, windowId: "@7", paneId: "%5" },
});

interface ClickHarness {
	store: string;
	stdin: FakeStdin;
	fake: FakeRunner;
	out: ReturnType<typeof capture>;
	selectCalls: () => string[][];
	finish: () => Promise<number>;
}

interface ClickLoopOptions {
	argv?: string[];
	env?: NodeJS.ProcessEnv;
	responder?: (args: string[]) => string;
}

async function withClickLoop(
	record: Record<string, unknown>,
	options: ClickLoopOptions,
	run: (harness: ClickHarness) => void | Promise<void>,
): Promise<void> {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, record);
		const stdin = fakeStdin();
		const fake = scriptedRun(options.responder ?? watchResponder());
		const out = capture();
		// `run` is mandatory here: the fake runner is always injected.
		const promise = main(["watch", "--store", store, ...(options.argv ?? ["--no-color"])], {
			env: options.env ?? {},
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			await run({
				store,
				stdin,
				fake,
				out,
				selectCalls: () =>
					fake.calls.filter(
						(call) => call[0] === "select-window" || call[0] === "select-pane",
					),
				finish: async () => {
					process.emit("SIGINT");
					return await promise;
				},
			});
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
}

test("watch --once renders an empty store, creating a missing store dir", async () => {
	await withTempStore(async (root) => {
		const store = join(root, "does", "not", "exist", "yet");
		const result = await runMain(["watch", "--once", "--store", store], { env: {} });
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 0/);
		assert.match(result.stdout, /no active agents/);
		assert.equal(result.stderr, "");
	});
});

test("watch --once renders live records and prunes dead pids", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		writeRecord(store, {
			version: 1,
			pid: DEAD_PID,
			sessionId: "s-dead",
			state: "idle",
			updatedAt: Date.now(),
			title: "dead session",
		});
		const result = await runMain(["watch", "--once", "--store", store], { env: {} });
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 1/);
		assert.match(result.stdout, /live session/);
		assert.doesNotMatch(result.stdout, /dead session/);
		assert.equal(existsSync(join(store, `${DEAD_PID}.json`)), false);
	});
});

test("watch --once toggles ANSI color only with --color, even on a TTY stream", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		const plain = await runMain(["watch", "--once", "--store", store], { env: {} });
		assert.equal(plain.code, 0);
		assert.equal(plain.stdout.includes("\x1b["), false);
		const ttyPlain = await runMain(
			["watch", "--once", "--store", store],
			{ env: {} },
			{ stdoutIsTTY: true },
		);
		assert.equal(ttyPlain.code, 0);
		assert.equal(ttyPlain.stdout.includes("\x1b["), false);
		const colored = await runMain(["watch", "--once", "--store", store, "--color"], { env: {} });
		assert.equal(colored.code, 0);
		assert.equal(colored.stdout.includes("\x1b["), true);
	});
});

test("watch --once filters records to the current tmux server without touching tmux", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const otherPid = process.ppid;
		writeRecord(store, liveRecord({
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%1" },
			title: "matching server",
		}));
		writeRecord(store, withStatusline({
			version: 1,
			pid: otherPid,
			sessionId: "s-other",
			state: "idle",
			updatedAt: Date.now(),
			title: "other server",
			tmux: { serverId: "other,9", windowId: "@1", paneId: "%4" },
		}));
		const fake = scriptedRun(defaultResponder());
		const result = await runMain(["watch", "--once", "--store", store], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 1/);
		assert.match(result.stdout, /matching server/);
		assert.doesNotMatch(result.stdout, /other server/);
		assert.equal(fake.calls.length, 0);
	});
});

test("watch --once --all-sessions never resolves the session pane set", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: "all sessions",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%1" },
		}));
		const fake = scriptedRun(watchResponder({ width: "80" }));
		const result = await runMain(["watch", "--once", "--all-sessions", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /all sessions/);
		assert.equal(fake.calls.some((call) => call[0] === "list-panes"), false);
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{pane_width}"],
			["display-message", "-p", "-t", "%2", "#{window_id}"],
		]);
	});
});

test("watch --once resolves width from the tmux pane_width when TMUX_PANE is set", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: LONG_TITLE,
			cwd: "/work/project",
			tmux: { serverId: TMUX_SERVER, windowId: "@1", paneId: "%5" },
		}));
		const fake = scriptedRun(watchResponder({ width: "18" }));
		const result = await runMain(["watch", "--once", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{pane_width}"],
			["display-message", "-p", "-t", "%2", "#{window_id}"],
		]);
		const lines = outputLines(result.stdout);
		for (const line of lines) assert.ok(visibleWidth(line) <= 18, line);
		assert.ok(lines.some((line) => line.endsWith("…")));
	});
});

test("watch --once falls back to width 80 when pane_width is empty or garbage", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: LONG_TITLE,
			cwd: "/work/project",
			tmux: { serverId: TMUX_SERVER, windowId: "@1", paneId: "%5" },
		}));
		for (const output of ["", "abc", "0"]) {
			const fake = scriptedRun(watchResponder({ width: output }));
			const result = await runMain(["watch", "--once", "--store", store], {
				env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
				run: fake.run,
			});
			assert.equal(result.code, 0, `output ${JSON.stringify(output)}`);
			assert.deepEqual(fake.calls, [
				["display-message", "-p", "-t", "%2", "#{pane_width}"],
				["display-message", "-p", "-t", "%2", "#{window_id}"],
			]);
			const lines = outputLines(result.stdout);
			assert.ok(lines.some((line) => line.includes(LONG_TITLE)), output);
			for (const line of lines) assert.ok(visibleWidth(line) <= 80, line);
		}
	});
});

test("watch --once --cols clips every line and suppresses the tmux pane_width query", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: LONG_TITLE,
			cwd: "/work/project",
			tmux: { serverId: TMUX_SERVER, windowId: "@1", paneId: "%5" },
		}));
		const fake = scriptedRun(watchResponder({ width: "120" }));
		const result = await runMain(["watch", "--once", "--store", store, "--cols", "20"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.deepEqual(fake.calls, [["display-message", "-p", "-t", "%2", "#{window_id}"]]);
		assert.equal(fake.calls.some((call) => call.includes("#{pane_width}")), false);
		const lines = outputLines(result.stdout);
		for (const line of lines) assert.ok(visibleWidth(line) <= 20, line);
		assert.ok(lines.some((line) => line.endsWith("…")));
	});
});

test("watch --once --cols clips without wrapping and keeps the same row count as width 80", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: LONG_TITLE, cwd: "/work/project" }));
		const fake = scriptedRun(watchResponder());
		const wide = await runMain(["watch", "--once", "--store", store], { env: {}, run: fake.run });
		const narrow = await runMain(["watch", "--once", "--store", store, "--cols", "24"], {
			env: {},
			run: fake.run,
		});
		assert.equal(wide.code, 0);
		assert.equal(narrow.code, 0);
		assert.equal(fake.calls.length, 0);
		const wideLines = outputLines(wide.stdout);
		const narrowLines = outputLines(narrow.stdout);
		assert.equal(narrowLines.length, wideLines.length);
		for (const line of narrowLines) assert.ok(visibleWidth(line) <= 24, line);
		assert.ok(narrowLines.some((line) => line.endsWith("…")));
		assert.ok(wideLines.some((line) => line.includes(LONG_TITLE)));
		assert.equal(wideLines.some((line) => line.endsWith("…")), false);
	});
});

test("watch --once --session keeps only records whose pane is in the current tmux session", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		for (const record of scopeRecords()) writeRecord(store, record);
		const fake = scriptedRun(watchResponder({ width: "80", sessionPanes: "%1\n%5\n" }));
		const result = await runMain(["watch", "--once", "--session", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 1/);
		assert.match(result.stdout, /in session/);
		assert.doesNotMatch(result.stdout, /other session/);
		assert.doesNotMatch(result.stdout, /no tmux record/);
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{pane_width}"],
			["display-message", "-p", "-t", "%2", "#{window_id}"],
			["list-panes", "-s", "-t", "%2", "-F", "#{pane_id}"],
		]);
	});
});

test("watch --once --session falls back to no filtering when tmux cannot answer", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		for (const record of scopeRecords()) writeRecord(store, record);

		const empty = scriptedRun(watchResponder({ width: "80", sessionPanes: "" }));
		const first = await runMain(["watch", "--once", "--session", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: empty.run,
		});
		assert.equal(first.code, 0);
		// No session filtering happened (both panes shown), but the server filter still
		// drops the tmux-less record.
		assert.match(first.stdout, /Pi agents · 2/);
		assert.match(first.stdout, /in session/);
		assert.match(first.stdout, /other session/);
		assert.doesNotMatch(first.stdout, /no tmux record/);
		assert.deepEqual(empty.calls[2], ["list-panes", "-s", "-t", "%2", "-F", "#{pane_id}"]);

		const noTmux = scriptedRun(watchResponder());
		const second = await runMain(["watch", "--once", "--session", "--store", store], {
			env: {},
			run: noTmux.run,
		});
		assert.equal(second.code, 0);
		assert.match(second.stdout, /Pi agents · 3/);
		assert.match(second.stdout, /no tmux record/);
		assert.equal(noTmux.calls.length, 0);

		// Without TMUX_PANE there is no session lookup, but the server filter still applies.
		const tmuxOnly = scriptedRun(watchResponder());
		const third = await runMain(["watch", "--once", "--session", "--store", store], {
			env: { TMUX: TMUX_ENV },
			run: tmuxOnly.run,
		});
		assert.equal(third.code, 0);
		assert.match(third.stdout, /Pi agents · 2/);
		assert.match(third.stdout, /in session/);
		assert.match(third.stdout, /other session/);
		assert.doesNotMatch(third.stdout, /no tmux record/);
		assert.equal(tmuxOnly.calls.some((call) => call[0] === "list-panes"), false);
	});
});

test("watch --once --session renders the empty layout when nothing matches", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		for (const record of scopeRecords()) writeRecord(store, record);
		const fake = scriptedRun(watchResponder({ width: "80", sessionPanes: "%7\n" }));
		const result = await runMain(["watch", "--once", "--session", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 0/);
		assert.match(result.stdout, /no active agents/);
		assert.deepEqual(fake.calls[2], ["list-panes", "-s", "-t", "%2", "-F", "#{pane_id}"]);
	});
});

test("watch --once --session keeps the tmux server filter on top of the pane set", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: "in set other server",
			state: "idle",
			cwd: "/work/a",
			tmux: { serverId: "other,9", windowId: "@1", paneId: "%5" },
		}));
		writeRecord(store, parentRecord({
			sessionId: "s-outside-set",
			title: "same server outside set",
			cwd: "/work/b",
			tmux: { serverId: TMUX_SERVER, windowId: "@2", paneId: "%9" },
		}));
		writeRecord(store, withStatusline({
			version: 1,
			pid: 1,
			sessionId: "s-visible",
			state: "idle",
			updatedAt: Date.now(),
			title: "visible one",
			cwd: "/work/c",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
		}));
		const fake = scriptedRun(watchResponder({ width: "80", sessionPanes: "%5\n" }));
		const result = await runMain(["watch", "--once", "--session", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 1/);
		assert.match(result.stdout, /visible one/);
		assert.doesNotMatch(result.stdout, /in set other server/);
		assert.doesNotMatch(result.stdout, /same server outside set/);
	});
});

test("watch --once applies the last of --all-sessions/--session", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: "in scope",
			state: "idle",
			cwd: "/work/a",
			tmux: { serverId: TMUX_SERVER, windowId: "@1", paneId: "%5" },
		}));
		writeRecord(store, parentRecord({
			sessionId: "s-out",
			title: "out of scope",
			cwd: "/work/b",
			tmux: { serverId: TMUX_SERVER, windowId: "@2", paneId: "%9" },
		}));

		const allFake = scriptedRun(watchResponder({ width: "80", sessionPanes: "%5\n" }));
		const all = await runMain(
			["watch", "--once", "--session", "--all-sessions", "--store", store],
			{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, run: allFake.run },
		);
		assert.equal(all.code, 0);
		assert.match(all.stdout, /Pi agents · 2/);
		assert.match(all.stdout, /out of scope/);
		assert.equal(allFake.calls.some((call) => call[0] === "list-panes"), false);

		const singleFake = scriptedRun(watchResponder({ width: "80", sessionPanes: "%5\n" }));
		const single = await runMain(
			["watch", "--once", "--all-sessions", "--session", "--store", store],
			{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, run: singleFake.run },
		);
		assert.equal(single.code, 0);
		assert.match(single.stdout, /Pi agents · 1/);
		assert.doesNotMatch(single.stdout, /out of scope/);
		assert.ok(singleFake.calls.some((call) => call[0] === "list-panes"));
	});
});

test("watch --once never emits cursor/mouse escapes and never touches stdin", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: "plain once", cwd: "/work/proj" }));
		const stdin = fakeStdin();
		const out = capture({ isTTY: true });
		const err = capture();
		const code = await main(["watch", "--once", "--store", store], {
			env: {},
			run: refuseTmux,
			stdout: out.stream,
			stderr: err.stream,
			stdin: stdin.stdin,
		});
		assert.equal(code, 0);
		assert.equal(out.text().includes("\x1b"), false);
		assert.match(out.text(), /plain once/);
		assert.equal(stdin.onCalls(), 0);
		assert.deepEqual(stdin.rawModes, []);
		assert.equal(stdin.listenerCount(), 0);
		assert.equal(err.text(), "");
	});
});

test("ensure splits a sidebar pane and marks it", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%1\t\n" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			cwd: "/work/project",
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%9\n");
		assert.equal(result.stderr, "");
		assert.equal(fake.calls.length, 8);
		assert.deepEqual(fake.calls[0], ["display-message", "-p", "-t", "%2", "#{window_id}"]);
		assert.deepEqual(fake.calls[1], [
			"list-panes",
			"-t",
			"@3",
			"-F",
			"#{pane_id}\t#{@pi_sidebar}",
		]);
		const split = fake.calls[2] ?? [];
		assert.equal(split.length, 13);
		assert.equal(split[1], "-t");
		assert.equal(split[2], "@3");
		assert.deepEqual(split.slice(0, 12), [
			"split-window",
			"-t",
			"@3",
			"-hbf",
			"-l",
			"34",
			"-d",
			"-P",
			"-F",
			"#{pane_id}",
			"-c",
			"/work/project",
		]);
		assert.equal(typeof split[12], "string");
		assert.deepEqual(fake.calls[3], ["set-option", "-p", "-t", "%9", "@pi_sidebar", "1"]);
		assert.deepEqual(fake.calls[4], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"synchronize-panes",
			"off",
		]);
		assert.deepEqual(fake.calls[5], sidebarResizeHookArgs("@3", "%9", 34));
		assert.deepEqual(fake.calls[6], sidebarLayoutHookArgs("@3", "%9", 34));
		assert.deepEqual(fake.calls[7], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"@pi_sidebar_guard",
			sidebarGuardValue(34),
		]);
	});
});

test("ensure quotes the watch command and forwards width/exit-when-empty/all-sessions", async () => {
	await withTempStore(async (root) => {
		const store = resolve(join(root, "store dir", "it's"));
		const fake = scriptedRun(defaultResponder({ "list-panes": "" }));
		const result = await runMain([
			"ensure",
			"--store",
			store,
			"--width",
			"40",
			"--exit-when-empty",
			"600",
			"--all-sessions",
		], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			cwd: "/work",
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%9\n");
		const split = fake.calls.find((call) => call[0] === "split-window") ?? [];
		assert.equal(split[1], "-t");
		assert.equal(split[2], "@3");
		assert.equal(split[5], "40");
		const command = split[12] ?? "";
		const expected = buildWatchCommand({
			entryScript: cliPath,
			store,
			allSessions: true,
			exitWhenEmptySeconds: 600,
			color: true,
		});
		assert.equal(command, expected);
		assert.equal(
			command,
			[
				process.execPath,
				cliPath,
				"watch",
				"--store",
				store,
				"--all-sessions",
				"--exit-when-empty",
				"600",
				"--color",
			].map(shellQuote).join(" "),
		);
		assert.ok(command.includes(shellQuote(store)));
		assert.ok(command.endsWith(" --color"));
	});
});

test("ensure and toggle forward --session to the watch command", async () => {
	await withTempStore(async (root) => {
		const store = resolve(join(root, "store dir", "it's"));
		const fake = scriptedRun(defaultResponder({ "list-panes": "" }));
		const result = await runMain(["ensure", "--store", store, "--session"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			cwd: "/work",
		});
		assert.equal(result.code, 0);
		const split = fake.calls.find((call) => call[0] === "split-window") ?? [];
		assert.equal(split[1], "-t");
		assert.equal(split[2], "@3");
		const command = split[12] ?? "";
		assert.equal(
			command,
			buildWatchCommand({
				entryScript: cliPath,
				store,
				allSessions: false,
				exitWhenEmptySeconds: 0,
				color: true,
			}),
		);
		assert.ok(command.includes(" --session "));
		assert.equal(command.includes("--all-sessions"), false);
		assert.ok(command.includes(shellQuote(store)));

		const toggleFake = scriptedRun(defaultResponder({ "list-panes": "" }));
		const toggled = await runMain(["toggle", "--store", store, "--session"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: toggleFake.run,
			cwd: "/work",
		});
		assert.equal(toggled.code, 0);
		const toggleSplit = toggleFake.calls.find((call) => call[0] === "split-window") ?? [];
		assert.equal(toggleSplit[1], "-t");
		assert.equal(toggleSplit[2], "@3");
		assert.ok((toggleSplit[12] ?? "").includes(" --session "));
		assert.equal((toggleSplit[12] ?? "").includes("--all-sessions"), false);
	});
});

test("buildWatchCommand always emits a scope flag", () => {
	const base = {
		node: "node",
		entryScript: "/ext/sidebar-cli.ts",
		store: "/tmp/store dir",
		exitWhenEmptySeconds: 600,
		color: true,
	};
	const allTokens = [
		"node",
		"/ext/sidebar-cli.ts",
		"watch",
		"--store",
		"/tmp/store dir",
		"--all-sessions",
		"--exit-when-empty",
		"600",
		"--color",
	];
	assert.equal(
		buildWatchCommand({ ...base, allSessions: true }),
		allTokens.map(shellQuote).join(" "),
	);
	const single = buildWatchCommand({ ...base, allSessions: false });
	assert.equal(
		single,
		[
			"node",
			"/ext/sidebar-cli.ts",
			"watch",
			"--store",
			"/tmp/store dir",
			"--session",
			"--exit-when-empty",
			"600",
			"--color",
		].map(shellQuote).join(" "),
	);
	assert.equal(single.includes("--all-sessions"), false);
});

test("buildWatchCommand appends --renderer daemon only for the daemon renderer", () => {
	const base = {
		node: "node",
		entryScript: "/ext/sidebar-cli.ts",
		store: "/tmp/store",
		allSessions: true,
		exitWhenEmptySeconds: 600,
		color: true,
	};
	const plain = buildWatchCommand(base);
	assert.equal(buildWatchCommand({ ...base, renderer: "local" }), plain);
	assert.equal(plain.includes("--renderer"), false);
	const daemon = buildWatchCommand({ ...base, renderer: "daemon" });
	assert.equal(daemon, `${plain} --renderer daemon`);
	const parsed = parseArgs(daemon.split(" ").slice(2));
	assert.ok("options" in parsed);
	if ("options" in parsed) assert.equal(parsed.options.renderer, "daemon");
});

test("shellQuote leaves safe tokens alone and single-quotes the rest", () => {
	assert.equal(shellQuote(""), "''");
	assert.equal(shellQuote("safe/path-1.ts"), "safe/path-1.ts");
	assert.equal(shellQuote("--store"), "--store");
	assert.equal(shellQuote("@3"), "@3");
	assert.equal(shellQuote("a b"), "'a b'");
	assert.equal(shellQuote("it's"), "'it'\\''s'");
	assert.equal(shellQuote(""), "''");
});

test("ensure reuses an existing @pi_sidebar pane without splitting", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%4\t1\n" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%4\n");
		assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
		assert.equal(fake.calls.some((call) => call[0] === "set-option"), false);
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{window_id}"],
			["list-panes", "-t", "@3", "-F", "#{pane_id}\t#{@pi_sidebar}"],
		]);
	});
});

test("ensure never splits when the current pane itself is the sidebar", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%1\t\n%2\t1\n" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%2\n");
		assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
		assert.equal(fake.calls.some((call) => call[0] === "set-option"), false);
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{window_id}"],
			["list-panes", "-t", "@3", "-F", "#{pane_id}\t#{@pi_sidebar}"],
		]);
	});
});

test("ensure and toggle split into the TMUX_PANE window when no client is attached", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const responder = defaultResponder({
			"display-message": "@0\n",
			"list-panes": "",
			"split-window": "%9\n",
		});

		const ensureFake = scriptedRun(responder);
		const ensured = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: ensureFake.run,
			cwd: "/work/project",
		});
		assert.equal(ensured.code, 0);
		assert.equal(ensured.stdout, "%9\n");
		assert.equal(ensured.stderr, "");
		assert.equal(ensureFake.calls.length, 8);
		assert.deepEqual(ensureFake.calls[0], [
			"display-message",
			"-p",
			"-t",
			"%2",
			"#{window_id}",
		]);
		assert.deepEqual(ensureFake.calls[1], [
			"list-panes",
			"-t",
			"@0",
			"-F",
			"#{pane_id}\t#{@pi_sidebar}",
		]);
		const ensureSplit = ensureFake.calls[2] ?? [];
		assert.equal(ensureSplit.length, 13);
		assert.deepEqual(ensureSplit.slice(0, 12), [
			"split-window",
			"-t",
			"@0",
			"-hbf",
			"-l",
			"34",
			"-d",
			"-P",
			"-F",
			"#{pane_id}",
			"-c",
			"/work/project",
		]);
		assert.deepEqual(ensureFake.calls[3], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"@pi_sidebar",
			"1",
		]);
		assert.deepEqual(ensureFake.calls[4], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"synchronize-panes",
			"off",
		]);
		assert.deepEqual(ensureFake.calls[5], sidebarResizeHookArgs("@0", "%9", 34));
		assert.deepEqual(ensureFake.calls[6], sidebarLayoutHookArgs("@0", "%9", 34));
		assert.deepEqual(ensureFake.calls[7], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"@pi_sidebar_guard",
			sidebarGuardValue(34),
		]);

		const toggleFake = scriptedRun(responder);
		const toggled = await runMain(["toggle", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: toggleFake.run,
			cwd: "/work/project",
		});
		assert.equal(toggled.code, 0);
		assert.equal(toggled.stdout, "%9\n");
		const toggleSplit = toggleFake.calls.find((call) => call[0] === "split-window") ?? [];
		assert.equal(toggleSplit[1], "-t");
		assert.equal(toggleSplit[2], "@0");
		assert.equal(toggleFake.calls.filter((call) => call[0] === "split-window").length, 1);
		assert.deepEqual(toggleFake.calls[toggleFake.calls.length - 1], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"@pi_sidebar_guard",
			sidebarGuardValue(34),
		]);
	});
});

test("ensure outside tmux exits 0 with a stderr message and makes no tmux calls", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder());
		const noEnv = await runMain(["ensure", "--store", store], { env: {}, run: fake.run });
		assert.equal(noEnv.code, 0);
		assert.ok(noEnv.stderr.length > 0);
		assert.equal(fake.calls.length, 0);

		const noPane = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
		});
		assert.equal(noPane.code, 0);
		assert.ok(noPane.stderr.length > 0);
		assert.equal(fake.calls.length, 0);
	});
});

test("ensure fails with exit 1 when split-window fails", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "", "split-window": "" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 1);
		assert.ok(result.stderr.length > 0);
		assert.equal(result.stdout, "");
		assert.equal(fake.calls.some((call) => call[0] === "set-option"), false);
		const split = fake.calls.find((call) => call[0] === "split-window") ?? [];
		assert.equal(split[1], "-t");
		assert.equal(split[2], "@3");
	});
});

test("toggle kills an existing @pi_sidebar pane", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%4\t1\n" }));
		const result = await runMain(["toggle", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "");
		assert.equal(result.stderr, "");
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{window_id}"],
			["list-panes", "-t", "@3", "-F", "#{pane_id}\t#{@pi_sidebar}"],
			["kill-pane", "-t", "%4"],
		]);
	});
});

test("toggle ensures a pane when none exists", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "" }));
		const result = await runMain(["toggle", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			cwd: "/work",
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%9\n");
		assert.equal(fake.calls.filter((call) => call[0] === "split-window").length, 1);
		const split = fake.calls.find((call) => call[0] === "split-window") ?? [];
		assert.equal(split[1], "-t");
		assert.equal(split[2], "@3");
		assert.deepEqual(fake.calls[fake.calls.length - 1], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"@pi_sidebar_guard",
			sidebarGuardValue(34),
		]);
	});
});

test("bad usage exits 2 and prints usage", async () => {
	const unknown = await runMain(["bogus"], { env: {} });
	assert.equal(unknown.code, 2);
	assert.match(unknown.stderr, /unknown command/);
	assert.match(unknown.stderr, /Usage:/);

	const badWidth = await runMain(["watch", "--width", "abc"], { env: {} });
	assert.equal(badWidth.code, 2);
	assert.match(badWidth.stderr, /invalid value/);
	assert.match(badWidth.stderr, /Usage:/);

	const badCols = await runMain(["watch", "--cols", "abc"], { env: {} });
	assert.equal(badCols.code, 2);
	assert.match(badCols.stderr, /invalid value for --cols/);
	assert.match(badCols.stderr, /Usage:/);

	const missingCols = await runMain(["watch", "--cols"], { env: {} });
	assert.equal(missingCols.code, 2);
	assert.match(missingCols.stderr, /missing value for --cols/);

	const sessionValue = await runMain(["watch", "--session=1"], { env: {} });
	assert.equal(sessionValue.code, 2);
	assert.match(sessionValue.stderr, /does not take a value/);
	assert.match(sessionValue.stderr, /Usage:/);

	const allSessionsValue = await runMain(["watch", "--all-sessions=x"], { env: {} });
	assert.equal(allSessionsValue.code, 2);
	assert.match(allSessionsValue.stderr, /does not take a value/);

	const noMouseValue = await runMain(["watch", "--no-mouse=1"], { env: {} });
	assert.equal(noMouseValue.code, 2);
	assert.match(noMouseValue.stderr, /does not take a value/);

	const missingStore = await runMain(["watch", "--store"], { env: {} });
	assert.equal(missingStore.code, 2);
	assert.match(missingStore.stderr, /missing value/);

	const unknownOption = await runMain(["watch", "--nope"], { env: {} });
	assert.equal(unknownOption.code, 2);
	assert.match(unknownOption.stderr, /unknown option/);
});

test("--help prints usage to stderr and exits 0", async () => {
	const result = await runMain(["--help"], { env: {} });
	assert.equal(result.code, 0);
	assert.match(result.stderr, /Usage:/);
	assert.equal(result.stdout, "");
});

test("parseArgs parses flags, defaults and clamps", () => {
	const defaults = parseArgs([]);
	assert.ok("options" in defaults);
	if (!("options" in defaults)) return;
	assert.equal(defaults.options.command, "watch");
	assert.equal(defaults.options.intervalMs, 1000);
	assert.equal(defaults.options.exitWhenEmptySeconds, 0);
	assert.equal(defaults.options.allSessions, true);
	assert.equal(defaults.options.color, undefined);
	assert.equal(defaults.options.once, false);
	assert.equal(defaults.options.width, 34);
	assert.equal(defaults.options.cols, 0);
	assert.equal(defaults.options.mouse, true);
	assert.equal(isAbsolute(defaults.options.store), true);

	const parsed = parseArgs([
		"--store=/tmp/x",
		"watch",
		"--interval-ms",
		"10",
		"--width=9999",
		"--no-color",
		"--once",
		"--exit-when-empty",
		"-5",
	]);
	assert.ok("options" in parsed);
	if (!("options" in parsed)) return;
	assert.equal(parsed.options.command, "watch");
	assert.equal(parsed.options.store, "/tmp/x");
	assert.equal(parsed.options.intervalMs, 50);
	assert.equal(parsed.options.width, 500);
	assert.equal(parsed.options.cols, 0);
	assert.equal(parsed.options.color, false);
	assert.equal(parsed.options.once, true);
	assert.equal(parsed.options.exitWhenEmptySeconds, 0);

	const bad = parseArgs(["watch", "--exit-when-empty", "soon"]);
	assert.ok("error" in bad);
});

test("parseArgs handles --session, --cols, and --no-mouse", () => {
	const optionsOf = (argv: string[]) => {
		const parsed = parseArgs(argv);
		if (!("options" in parsed)) throw new Error(`expected options for ${argv.join(" ")}`);
		return parsed.options;
	};

	assert.equal(optionsOf([]).allSessions, true);
	assert.equal(optionsOf(["--session"]).allSessions, false);
	assert.equal(optionsOf(["--session", "--all-sessions"]).allSessions, true);
	assert.equal(optionsOf(["--all-sessions", "--session"]).allSessions, false);

	assert.equal(optionsOf(["--cols", "40"]).cols, 40);
	assert.equal(optionsOf(["--cols=0"]).cols, 0);
	assert.equal(optionsOf(["--cols", "-5"]).cols, 0);
	assert.equal(optionsOf(["--cols", "9999"]).cols, 500);
	assert.equal(optionsOf(["--cols", "12.9"]).cols, 12);

	const widthOnly = optionsOf(["--width", "40"]);
	assert.equal(widthOnly.width, 40);
	assert.equal(widthOnly.cols, 0);
	const colsOnly = optionsOf(["--cols", "40"]);
	assert.equal(colsOnly.width, 34);
	assert.equal(colsOnly.cols, 40);

	assert.equal(optionsOf(["--no-mouse"]).mouse, false);
	assert.equal(optionsOf(["--no-color", "--no-mouse"]).color, false);

	for (const argv of [["--session=1"], ["--all-sessions=x"], ["--no-mouse=1"]]) {
		const parsed = parseArgs(argv);
		assert.ok("error" in parsed, argv.join(" "));
		if ("error" in parsed) assert.match(parsed.error, /does not take a value/);
	}
	for (const argv of [["--cols", "abc"], ["--cols"], ["--cols="]]) {
		const parsed = parseArgs(argv);
		assert.ok("error" in parsed, argv.join(" "));
	}
});

test("parseArgs parses --rows and clamps it", () => {
	const optionsOf = (argv: string[]) => {
		const parsed = parseArgs(argv);
		if (!("options" in parsed)) throw new Error(`expected options for ${argv.join(" ")}`);
		return parsed.options;
	};
	assert.equal(optionsOf([]).rows, 0);
	assert.equal(optionsOf(["--rows", "10"]).rows, 10);
	assert.equal(optionsOf(["--rows=8"]).rows, 8);
	assert.equal(optionsOf(["--rows", "-5"]).rows, 0);
	assert.equal(optionsOf(["--rows", "9999"]).rows, 500);
	assert.equal(optionsOf(["--rows", "12.9"]).rows, 12);
	for (const argv of [["--rows", "abc"], ["--rows"], ["--rows="]]) {
		const parsed = parseArgs(argv);
		assert.ok("error" in parsed, argv.join(" "));
	}
});

test("parseArgs parses --renderer, daemon and status", () => {
	const optionsOf = (argv: string[]) => {
		const parsed = parseArgs(argv);
		if (!("options" in parsed)) throw new Error(`expected options for ${argv.join(" ")}`);
		return parsed.options;
	};
	assert.equal(optionsOf([]).renderer, "local");
	assert.equal(optionsOf(["watch"]).renderer, "local");
	assert.equal(optionsOf(["--renderer", "daemon"]).renderer, "daemon");
	assert.equal(optionsOf(["--renderer=daemon"]).renderer, "daemon");
	assert.equal(optionsOf(["--renderer", "local"]).renderer, "local");
	assert.equal(optionsOf(["--renderer", "daemon", "--renderer", "local"]).renderer, "local");
	assert.equal(optionsOf(["--renderer", "local", "--renderer", "daemon"]).renderer, "daemon");

	const daemon = optionsOf(["daemon", "--renderer", "daemon", "--store", "/tmp/x"]);
	assert.equal(daemon.command, "daemon");
	assert.equal(daemon.renderer, "daemon");
	assert.equal(daemon.store, "/tmp/x");
	assert.equal(optionsOf(["daemon"]).command, "daemon");

	const status = optionsOf(["status", "--store=/tmp/y"]);
	assert.equal(status.command, "status");
	assert.equal(status.store, "/tmp/y");
	assert.equal(status.renderer, "local");

	const invalid = parseArgs(["--renderer", "auto"]);
	assert.ok("error" in invalid);
	if ("error" in invalid) assert.equal(invalid.error, "invalid value for --renderer: auto");
	for (const argv of [["--renderer"], ["--renderer="], ["--renderer=DAEMON"], ["--renderer", "x"]]) {
		const parsed = parseArgs(argv);
		assert.ok("error" in parsed, argv.join(" "));
	}
});

test("resolveRenderHeight reads pane_height only inside tmux and honors --rows first", () => {
	const none = scriptedRun(() => "30\n");
	assert.equal(resolveRenderHeight({ rows: 7 }, {}, none.run), 7);
	assert.deepEqual(none.calls, []);
	for (const env of [{}, { TMUX: TMUX_ENV }, { TMUX_PANE: "%2" }]) {
		const fake = scriptedRun(() => "30\n");
		assert.equal(resolveRenderHeight({ rows: 0 }, env, fake.run), 0);
		assert.deepEqual(fake.calls, []);
	}
	const fake = scriptedRun(() => "30\n");
	assert.equal(resolveRenderHeight({ rows: 0 }, { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, fake.run), 30);
	assert.deepEqual(fake.calls, [["display-message", "-p", "-t", "%2", "#{pane_height}"]]);
	for (const output of ["", "abc", "0", "-4"]) {
		const bad = scriptedRun(() => output);
		assert.equal(resolveRenderHeight({ rows: 0 }, { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, bad.run), 0, output);
	}
	const huge = scriptedRun(() => "9999\n");
	assert.equal(resolveRenderHeight({ rows: 0 }, { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, huge.run), 500);
});

test("watch --once --rows clips the frame to the viewport and never queries pane_height", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			pid: process.pid,
			sessionId: "vp-a",
			state: "idle",
			updatedAt: 2000,
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
			card: { width: 30, lines: ["row-A0", "row-A1"] },
		}));
		writeRecord(store, parentRecord({
			pid: process.ppid,
			sessionId: "vp-b",
			state: "idle",
			updatedAt: 1000,
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%9" },
			card: { width: 30, lines: ["row-B0", "row-B1"] },
		}));
		const fake = scriptedRun(watchResponder({ width: "80" }));
		const result = await runMain(["watch", "--once", "--store", store, "--rows", "5", "--no-color"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		const lines = outputLines(result.stdout);
		assert.equal(lines.length, 5);
		assert.equal(lines[0], "Pi agents · 2");
		assert.ok(result.stdout.includes("row-A0") || result.stdout.includes("row-B0"));
		assert.equal(result.stdout.includes("row-B1"), false);
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{pane_width}"],
			["display-message", "-p", "-t", "%2", "#{window_id}"],
		]);
	});
});

test("watch loop enables mouse reporting on start and restores it on exit", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: "loop record", cwd: "/work/proj" }));
		const stdin = fakeStdin();
		const fake = scriptedRun(watchResponder());
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-color"], {
			env: {},
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			assert.deepEqual(stdin.rawModes, [true]);
			assert.equal(stdin.listenerCount(), 1);
			const started = out.text();
			const hideCursor = started.indexOf("\x1b[?25l");
			const mouseOn = started.indexOf("\x1b[?1000h\x1b[?1006h");
			const firstFrame = started.indexOf(FRAME_MARKER);
			assert.ok(hideCursor >= 0);
			assert.ok(mouseOn > hideCursor);
			assert.ok(firstFrame > mouseOn);

			process.emit("SIGINT");
			assert.equal(await promise, 0);
			const finished = out.text();
			assert.deepEqual(stdin.rawModes, [true, false]);
			assert.equal(stdin.listenerCount(), 0);
			const mouseOff = finished.indexOf("\x1b[?1000l\x1b[?1006l");
			const showCursor = finished.indexOf("\x1b[?25h");
			assert.ok(mouseOff > firstFrame);
			assert.ok(showCursor > mouseOff);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop --no-mouse disables mouse reporting without touching stdin", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: "no mouse", cwd: "/work/proj" }));
		const stdin = fakeStdin();
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-color", "--no-mouse"], {
			env: {},
			run: refuseTmux,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			process.emit("SIGINT");
			assert.equal(await promise, 0);
			const finished = out.text();
			assert.equal(finished.includes("\x1b[?1000h"), false);
			assert.equal(finished.includes("\x1b[?1006h"), false);
			assert.equal(finished.includes("\x1b[?1000l"), false);
			assert.equal(finished.includes("\x1b[?1006l"), false);
			assert.equal(stdin.onCalls(), 0);
			assert.deepEqual(stdin.rawModes, []);
			assert.ok(finished.includes("\x1b[?25l"));
			assert.ok(finished.includes("\x1b[?25h"));
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop disables mouse reporting when stdout is not a TTY", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: "not a tty", cwd: "/work/proj" }));
		const stdin = fakeStdin();
		const out = capture({ isTTY: false });
		const promise = main(["watch", "--store", store], {
			env: {},
			run: refuseTmux,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			process.emit("SIGINT");
			assert.equal(await promise, 0);
			const finished = out.text();
			assert.equal(finished.includes("\x1b[?1000h"), false);
			assert.equal(finished.includes("\x1b[?1006h"), false);
			assert.equal(finished.includes("\x1b[?1000l"), false);
			assert.equal(finished.includes("\x1b[?1006l"), false);
			assert.equal(stdin.onCalls(), 0);
			assert.deepEqual(stdin.rawModes, []);
			assert.ok(finished.includes("\x1b[?25l"));
			assert.ok(finished.includes("\x1b[?25h"));
			const rows = frameRows(frameBodies(finished)[0] ?? "");
			assert.ok(rows.length > 0);
			for (const row of rows) assert.equal(row.includes("\x1b["), false, row);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop color defaults on for TTY-like stdout and --no-color wins", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: "loop color", cwd: "/work/proj" }));
		const scenarios = [
			{ argv: ["--no-mouse"], isTTY: undefined, colored: true },
			{ argv: ["--no-mouse", "--no-color"], isTTY: undefined, colored: false },
			{ argv: ["--no-mouse"], isTTY: false, colored: false },
		];
		for (const scenario of scenarios) {
			const stdin = fakeStdin();
			const out = capture(scenario.isTTY !== undefined ? { isTTY: scenario.isTTY } : {});
			const promise = main(["watch", "--store", store, ...scenario.argv], {
				env: {},
				run: refuseTmux,
				stdin: stdin.stdin,
				stdout: out.stream,
				stderr: capture().stream,
			});
			try {
				await waitFor(() => out.text().includes(FRAME_MARKER));
				process.emit("SIGINT");
				assert.equal(await promise, 0);
				const body = frameBodies(out.text())[0] ?? "";
				if (scenario.colored) {
					assert.match(body, /\x1b\[38;2;86;95;137m/);
				} else {
					const rows = frameRows(body);
					assert.ok(rows.length > 0);
					for (const row of rows) assert.equal(row.includes("\x1b["), false, row);
				}
			} finally {
				process.emit("SIGINT");
				await promise.catch(() => 0);
			}
		}
	});
});

test("watch loop --cols clips frame lines to the requested width", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: LONG_TITLE, cwd: "/work/project" }));
		const stdin = fakeStdin();
		const out = capture();
		const fake = scriptedRun(watchResponder());
		const promise = main(["watch", "--store", store, "--cols", "20", "--no-color", "--no-mouse"], {
			env: {},
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			process.emit("SIGINT");
			assert.equal(await promise, 0);
			assert.equal(fake.calls.length, 0);
			const lines = frameRows(frameBodies(out.text())[0] ?? "");
			assert.ok(lines.length >= 4);
			for (const line of lines) assert.ok(visibleWidth(line) <= 20, line);
			assert.ok(lines.some((line) => line.endsWith("…")));
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop exits 0 when the store stays empty past --exit-when-empty", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const stdin = fakeStdin();
		const out = capture();
		const code = await main([
			"watch",
			"--store",
			store,
			"--interval-ms",
			"50",
			"--exit-when-empty",
			"0.05",
			"--no-mouse",
		], {
			env: {},
			run: refuseTmux,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		assert.equal(code, 0);
		assert.match(out.text(), /Pi agents · 0/);
		assert.equal(stdin.onCalls(), 0);
	});
});

test("watch loop stops on a raw Ctrl-C byte and restores the terminal", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({ title: "ctrl c", cwd: "/work/proj" }));
		const stdin = fakeStdin();
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-color"], {
			env: {},
			run: refuseTmux,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			stdin.emit("\x03");
			assert.equal(await promise, 0);
			const finished = out.text();
			const firstFrame = finished.indexOf(FRAME_MARKER);
			const mouseOff = finished.indexOf("\x1b[?1000l\x1b[?1006l");
			const showCursor = finished.indexOf("\x1b[?25h");
			assert.ok(mouseOff > firstFrame);
			assert.ok(showCursor > mouseOff);
			assert.deepEqual(stdin.rawModes, [true, false]);
			assert.equal(stdin.listenerCount(), 0);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop works with a stdin lacking setRawMode and off", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, CLICK_RECORD);
		const stdin = fakeStdin({ raw: false, off: false });
		const fake = scriptedRun(watchResponder());
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-color"], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			stdin.emit("\x1b[<0;5;3M");
			assert.deepEqual(fake.calls, [
				["select-window", "-t", "@7"],
				["select-pane", "-t", "%5"],
			]);
			process.emit("SIGINT");
			assert.equal(await promise, 0);
			assert.deepEqual(stdin.rawModes, []);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop click jumps to the hit window then pane in order", { timeout: 5000 }, async () => {
	await withClickLoop(
		CLICK_RECORD,
		{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, responder: watchResponder({ width: "80" }) },
		async (harness) => {
			const body = frameBodies(harness.out.text())[0] ?? "";
			assert.match(body, /click target/);
			assert.ok(!body.includes("▌ proj"));
			harness.stdin.emit("\x1b[<0;5;3M"); // y=3 → row 2: card top border
			assert.deepEqual(harness.selectCalls(), [
				["select-window", "-t", "@7"],
				["select-pane", "-t", "%5"],
			]);
			harness.stdin.emit("\x1b[<0;5;4M"); // y=4 → row 3: card content
			harness.stdin.emit("\x1b[<0;5;5M"); // y=5 → row 4: card bottom border
			assert.deepEqual(harness.selectCalls(), [
				["select-window", "-t", "@7"],
				["select-pane", "-t", "%5"],
				["select-window", "-t", "@7"],
				["select-pane", "-t", "%5"],
				["select-window", "-t", "@7"],
				["select-pane", "-t", "%5"],
			]);
			assert.equal(await harness.finish(), 0);
		},
	);
});

test("watch loop cross-session click switches attached clients to the target pane", { timeout: 5000 }, async () => {
	const responder = (args: string[]): string => {
		const command = args[0] ?? "";
		if (command === "display-message") {
			if (args[4] === "#{pane_width}") return "80";
			if (args[4] === "#{window_id}") return "@3";
			if (args[4] === "#{session_id}") {
				if (args[3] === "%5") return "$2\n";
				if (args[3] === "%2") return "$1\n";
			}
			return "";
		}
		if (command === "list-clients") return "/dev/pts/1\n/dev/pts/2\n";
		return "";
	};
	await withClickLoop(
		CLICK_RECORD,
		{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, responder },
		async (harness) => {
			harness.stdin.emit("\x1b[<0;5;3M"); // y=3 → row 2: project header hit (pane %5, session $2)
			assert.deepEqual(harness.selectCalls(), []);
			assert.deepEqual(
				harness.fake.calls.filter((call) => call[0] === "switch-client"),
				[
					["switch-client", "-c", "/dev/pts/1", "-t", "%5"],
					["switch-client", "-c", "/dev/pts/2", "-t", "%5"],
				],
			);
			assert.deepEqual(
				harness.fake.calls.find((call) => call[0] === "list-clients"),
				["list-clients", "-t", "$1", "-F", "#{client_name}"],
			);
			assert.equal(await harness.finish(), 0);
		},
	);
});

test("watch loop same-session and detached-session clicks fall back to select-window/select-pane", { timeout: 5000 }, async () => {
	for (const [targetSession, clients] of [["$1", ""], ["$2", ""]] as const) {
		const responder = (args: string[]): string => {
			const command = args[0] ?? "";
			if (command === "display-message") {
				if (args[4] === "#{pane_width}") return "80";
				if (args[4] === "#{window_id}") return "@3";
				if (args[4] === "#{session_id}") return args[3] === "%2" ? "$1\n" : `${targetSession}\n`;
				return "";
			}
			if (command === "list-clients") return clients;
			return "";
		};
		await withClickLoop(
			CLICK_RECORD,
			{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, responder },
			async (harness) => {
				harness.stdin.emit("\x1b[<0;5;3M");
				assert.deepEqual(harness.selectCalls(), [
					["select-window", "-t", "@7"],
					["select-pane", "-t", "%5"],
				]);
				assert.equal(harness.fake.calls.some((call) => call[0] === "switch-client"), false);
				assert.equal(await harness.finish(), 0);
			},
		);
	}
});

test("watch loop click on subagent rows jumps to the parent agent pane", { timeout: 5000 }, async () => {
	const record = liveRecord({
		title: "with subagent",
		cwd: "/work/proj",
		tmux: { serverId: TMUX_SERVER, windowId: "@7", paneId: "%5" },
		subagents: [
			{
				id: "sub-1",
				type: "explore",
				description: "look around",
				status: "running",
				depth: 1,
				startedAt: 1000,
				durationMs: 0,
			},
		],
	});
	await withClickLoop(record, { env: { TMUX: TMUX_ENV } }, async (harness) => {
		harness.stdin.emit("\x1b[<0;5;4M"); // y=4 → row 3: card detail line
		harness.stdin.emit("\x1b[<0;5;5M"); // y=5 → row 4: separator border line
		assert.deepEqual(harness.selectCalls(), [
			["select-window", "-t", "@7"],
			["select-pane", "-t", "%5"],
			["select-window", "-t", "@7"],
			["select-pane", "-t", "%5"],
		]);
		assert.equal(await harness.finish(), 0);
	});
});

test("watch loop click on a '… +k more' row does nothing", { timeout: 5000 }, async () => {
	const subagents = Array.from({ length: 9 }, (_, index) => ({
		id: `sub-${index + 1}`,
		type: "task",
		description: `job ${index + 1}`,
		status: "completed",
		depth: 1,
		startedAt: 1000 + index,
		durationMs: 1000,
	}));
	const record = liveRecord({
		title: "many subagents",
		cwd: "/work/proj",
		tmux: { serverId: TMUX_SERVER, windowId: "@7", paneId: "%5" },
		subagents,
	});
	await withClickLoop(record, { env: { TMUX: TMUX_ENV } }, async (harness) => {
		const lines = frameRows(frameBodies(harness.out.text())[0] ?? "");
		const overflowRow = lines.findIndex((line) => line.includes("… +1 more"));
		const toggleRow = lines.findIndex((line) => line.includes("Subagents · 9"));
		assert.ok(overflowRow > 0 && toggleRow > 0);
		assert.match(lines[overflowRow] ?? "", /^│ .*… \+1 more.* │$/);
		harness.stdin.emit(`\x1b[<0;5;${overflowRow + 1}M`);
		assert.deepEqual(harness.selectCalls(), []);
		harness.stdin.emit(`\x1b[<0;5;${toggleRow + 2}M`); // first subagent row → jumps
		assert.deepEqual(harness.selectCalls(), [
			["select-window", "-t", "@7"],
			["select-pane", "-t", "%5"],
		]);
		assert.equal(await harness.finish(), 0);
	});
});

test("resolveHostWindowId queries window_id only inside tmux with a pane id", () => {
	for (const env of [{}, { TMUX: TMUX_ENV }, { TMUX_PANE: "%2" }]) {
		const fake = scriptedRun(() => "@7\n");
		assert.equal(resolveHostWindowId(env, fake.run), undefined);
		assert.deepEqual(fake.calls, []);
	}
	const fake = scriptedRun(() => "@7\n");
	assert.equal(resolveHostWindowId({ TMUX: TMUX_ENV, TMUX_PANE: "%2" }, fake.run), "@7");
	assert.deepEqual(fake.calls, [["display-message", "-p", "-t", "%2", "#{window_id}"]]);

	const empty = scriptedRun(() => "");
	assert.equal(resolveHostWindowId({ TMUX: TMUX_ENV, TMUX_PANE: "%2" }, empty.run), undefined);
	assert.equal(empty.calls.length, 1);
});

test("resolveHostPaneId queries the active pane of the host window", () => {
	const noWindow = scriptedRun(() => "%5\n");
	assert.equal(resolveHostPaneId(undefined, noWindow.run), undefined);
	assert.equal(resolveHostPaneId("", noWindow.run), undefined);
	assert.deepEqual(noWindow.calls, []);

	const fake = scriptedRun(() => "%7\n");
	assert.equal(resolveHostPaneId("@3", fake.run), "%7");
	assert.deepEqual(fake.calls, [["display-message", "-p", "-t", "@3", "#{pane_id}"]]);

	const empty = scriptedRun(() => "");
	assert.equal(resolveHostPaneId("@3", empty.run), undefined);
	assert.equal(empty.calls.length, 1);
});

test("watch --once focuses only the active pane's card with --color (two agents in one window)", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			pid: process.pid,
			sessionId: "s-left",
			title: "left pane card",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
		}));
		writeRecord(store, parentRecord({
			pid: process.ppid,
			sessionId: "s-right",
			title: "right pane card",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%9" },
		}));
		const focusBg = "\x1b[48;2;54;58;79m";
		const focusedCardTitle = (stdout: string): string => {
			const lines = outputLines(stdout);
			const hit = lines.find((line) => line.includes(focusBg) && /left pane card|right pane card/.test(line));
			return hit === undefined ? "" : hit.includes("left pane card") ? "left" : "right";
		};
		const focusedCount = (stdout: string): number =>
			outputLines(stdout).filter((line) => line.startsWith(focusBg) && stripSgr(line).startsWith("╭")).length;

		const leftFocus = scriptedRun(watchResponder({ width: "80", hostWindow: "@3", hostPane: "%5" }));
		const left = await runMain(["watch", "--once", "--store", store, "--color"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: leftFocus.run,
		});
		assert.equal(left.code, 0);
		assert.equal(focusedCardTitle(left.stdout), "left");
		assert.equal(focusedCount(left.stdout), 1);
		assert.deepEqual(leftFocus.calls, [
			["display-message", "-p", "-t", "%2", "#{pane_width}"],
			["display-message", "-p", "-t", "%2", "#{window_id}"],
			["display-message", "-p", "-t", "@3", "#{pane_id}"],
		]);

		const rightFocus = scriptedRun(watchResponder({ width: "80", hostWindow: "@3", hostPane: "%9" }));
		const right = await runMain(["watch", "--once", "--store", store, "--color"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: rightFocus.run,
		});
		assert.equal(right.code, 0);
		assert.equal(focusedCardTitle(right.stdout), "right");
		assert.equal(focusedCount(right.stdout), 1);

		const other = scriptedRun(watchResponder({ width: "80", hostWindow: "@9", hostPane: "%99" }));
		const unfocused = await runMain(["watch", "--once", "--store", store, "--color"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: other.run,
		});
		assert.equal(unfocused.code, 0);
		assert.equal(unfocused.stdout.includes(focusBg), false);

		const noColor = scriptedRun(watchResponder({ width: "80", hostWindow: "@3", hostPane: "%5" }));
		const plain = await runMain(["watch", "--once", "--store", store, "--no-color"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: noColor.run,
		});
		assert.equal(plain.code, 0);
		assert.equal(plain.stdout.includes("\x1b"), false);
		assert.deepEqual(noColor.calls, [
			["display-message", "-p", "-t", "%2", "#{pane_width}"],
			["display-message", "-p", "-t", "%2", "#{window_id}"],
		]);

		const noPane = scriptedRun(watchResponder({ width: "80", hostWindow: "@3", hostPane: "%5" }));
		const tmuxOnly = await runMain(["watch", "--once", "--store", store, "--color"], {
			env: { TMUX: TMUX_ENV },
			run: noPane.run,
		});
		assert.equal(tmuxOnly.code, 0);
		assert.equal(tmuxOnly.stdout.includes(focusBg), false);
		assert.deepEqual(noPane.calls, []);
	});
});

test("watch loop follows active pane changes on redraw", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			pid: process.pid,
			sessionId: "s-left",
			title: "left pane card",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
		}));
		writeRecord(store, parentRecord({
			pid: process.ppid,
			sessionId: "s-right",
			title: "right pane card",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%9" },
		}));
		let activePane = "%5";
		const responder = (args: string[]): string => {
			const command = args[0] ?? "";
			if (command === "display-message") {
				if (args[4] === "#{pane_width}") return "80";
				if (args[4] === "#{window_id}") return "@3";
				if (args[4] === "#{pane_id}") return activePane;
			}
			return "";
		};
		const fake = scriptedRun(responder);
		const stdin = fakeStdin();
		const out = capture();
		const focusBg = "\x1b[48;2;54;58;79m";
		const focusedTitle = (): string => {
			const hit = latestFrame(out).find((line) => line.includes(focusBg) && /left pane card|right pane card/.test(line));
			return hit === undefined ? "" : hit.includes("left pane card") ? "left" : "right";
		};
		const promise = main(["watch", "--store", store, "--color", "--interval-ms", "50"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			assert.equal(focusedTitle(), "left");
			activePane = "%9";
			await waitFor(() => focusedTitle() === "right");
			activePane = "%5";
			await waitFor(() => focusedTitle() === "left");
			process.emit("SIGINT");
			assert.equal(await promise, 0);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop clips to the pane height, scrolls with the wheel, and keeps clicks hit-accurate", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			pid: process.pid,
			sessionId: "scroll-a",
			state: "idle",
			updatedAt: 2000,
			cwd: "/work/proj",
			worktree: { root: "/work/proj", name: "a", branch: "a", linked: false },
			tmux: { serverId: TMUX_SERVER, windowId: "@7", paneId: "%5" },
			card: { width: 30, lines: ["ROW-A0", "ROW-A1"] },
		}));
		writeRecord(store, parentRecord({
			pid: process.ppid,
			sessionId: "scroll-b",
			state: "idle",
			updatedAt: 1000,
			cwd: "/work/proj",
			worktree: { root: "/work/proj", name: "b", branch: "b", linked: false },
			tmux: { serverId: TMUX_SERVER, windowId: "@7", paneId: "%9" },
			card: { width: 30, lines: ["ROW-B0", "ROW-B1"] },
		}));
		const stdin = fakeStdin();
		const fake = scriptedRun(watchResponder({ width: "80", height: "5" }));
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-color"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		const frameCount = (): number => frameBodies(out.text()).length;
		const step = (sequence: string): void => {
			const before = frameCount();
			stdin.emit(sequence);
			assert.equal(frameCount(), before + 1, `wheel must repaint immediately: ${sequence}`);
		};
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			assert.deepEqual(latestFrame(out), [
				"Pi agents · 2",
				"",
				cardFrame("top", 80),
				cardRow("ROW-A0", 80),
				cardRow("ROW-A1", 80),
			]);
			step("\x1b[<65;5;3M"); // wheel down: +3 rows
			assert.deepEqual(latestFrame(out), [
				cardRow("ROW-A0", 80),
				cardRow("ROW-A1", 80),
				cardFrame("bottom", 80),
				cardFrame("top", 80),
				cardRow("ROW-B0", 80),
			]);
			step("\x1b[<65;5;3M"); // wheel down again: clamps to maxScrollOffset 5 (10 rows - 5)
			assert.deepEqual(latestFrame(out), [
				cardFrame("bottom", 80),
				cardFrame("top", 80),
				cardRow("ROW-B0", 80),
				cardRow("ROW-B1", 80),
				cardFrame("bottom", 80),
			]);
			// clicking a scrolled row still hits that row's card (row 2 → card B, pane %9)
			stdin.emit("\x1b[<0;5;3M");
			assert.deepEqual(
				fake.calls.filter((call) => call[0] === "select-window" || call[0] === "select-pane"),
				[
					["select-window", "-t", "@7"],
					["select-pane", "-t", "%9"],
				],
			);
			step("\x1b[<64;5;3M"); // wheel up: -3 rows
			assert.equal(latestFrame(out)[0], cardFrame("top", 80));
			assert.ok(latestFrame(out).some((line) => line.includes("ROW-A0")));
			process.emit("SIGINT");
			assert.equal(await promise, 0);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("paintDiff paints in place without ED(2) or newlines and only emits changed rows", () => {
	const lines = [cardFrame("top", 20), "line-two", ""];
	const first = paintDiff([], lines);
	// tmux turns ED(2) (\x1b[2J) into a scroll-up of the screen, filling scrollback
	// on every repaint; the painter must never emit it, nor bare newlines.
	assert.equal(first.includes("\x1b[2J"), false);
	assert.equal(first.includes("\n"), false);
	// first paint: every row positioned absolutely + cleared to end-of-line, then
	// the area below the frame cleared once.
	assert.equal(
		first,
		"\x1b[H" +
			`\x1b[1;1H${lines[0]}${ROW_TAIL}` +
			`\x1b[2;1H${lines[1]}${ROW_TAIL}` +
			`\x1b[3;1H${ROW_TAIL}` +
			"\x1b[4;1H\x1b[J",
	);
	// identical frame: no bytes at all
	assert.equal(paintDiff(lines, lines), "");
	// a spinner touching one row rewrites exactly that row
	const spinning = ["\x1b[48;2;54;58;79m│ ⠴ spin │\x1b[0m", lines[1], lines[2]];
	const diff = paintDiff(lines, spinning);
	assert.equal(diff, `\x1b[H\x1b[1;1H${spinning[0]}${ROW_TAIL}`);
	assert.equal(diff.includes("\x1b[2;1H"), false);
	// a grown frame paints only the new rows
	const grown = [...lines, cardFrame("bottom", 20)];
	assert.equal(paintDiff(lines, grown), `\x1b[H\x1b[4;1H${grown[3]}${ROW_TAIL}`);
	// a shrunk frame clears the rows that disappeared
	assert.equal(paintDiff(grown, lines), `\x1b[H\x1b[4;1H${ROW_TAIL}`);
	assert.equal(paintDiff([], []), "");
});

test("watch loop paints without clear-screen and skips identical tick repaints", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: "steady",
			state: "idle",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
			card: { width: 30, lines: ["steady-row"] },
		}));
		const stdin = fakeStdin();
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-color", "--no-mouse", "--cols", "40", "--interval-ms", "50"], {
			env: {},
			run: refuseTmux,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			const framesAfterFirst = frameBodies(out.text()).length;
			await delay(300);
			// unchanged ticks must not rewrite the pane (and must not push scrollback)
			assert.equal(frameBodies(out.text()).length, framesAfterFirst);
			assert.equal(out.text().includes("\x1b[2J"), false);
			const lines = latestFrame(out);
			assert.ok(lines.some((line) => line.includes("steady-row")));
			process.emit("SIGINT");
			assert.equal(await promise, 0);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop throttles the tmux active-pane probe across rapid refreshes", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			title: "probe count",
			state: "gen",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
			card: { width: 30, lines: ["spinning"] },
		}));
		const stdin = fakeStdin();
		const fake = scriptedRun(watchResponder({ width: "40", hostPane: "%5" }));
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-mouse", "--interval-ms", "50"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		const probeCount = (): number => fake.calls.filter((call) => call[4] === "#{pane_id}").length;
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			await delay(400);
			// 8 ticks in 400 ms, but the active-pane probe is throttled to 500 ms
			assert.equal(probeCount(), 1);
			await waitFor(() => probeCount() >= 2, 1500);
			process.emit("SIGINT");
			assert.equal(await promise, 0);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop re-resolves the pane height on SIGWINCH", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			pid: process.pid,
			sessionId: "resize-a",
			state: "idle",
			cwd: "/work/proj",
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
			card: { width: 30, lines: ["r0", "r1"] },
		}));
		let height = "3";
		const responder = (args: string[]): string => {
			const command = args[0] ?? "";
			if (command === "display-message") {
				if (args[4] === "#{window_id}") return "@3";
				if (args[4] === "#{pane_height}") return height;
			}
			return "";
		};
		const stdin = fakeStdin();
		const fake = scriptedRun(responder);
		const out = capture();
		const promise = main(["watch", "--store", store, "--no-color", "--no-mouse", "--cols", "40", "--interval-ms", "60000"], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			stdin: stdin.stdin,
			stdout: out.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => out.text().includes(FRAME_MARKER));
			assert.equal(latestFrame(out).length, 3);
			height = "7";
			process.emit("SIGWINCH");
			await waitFor(() => latestFrame(out).length === 6);
			assert.ok(fake.calls.some((call) => call[4] === "#{pane_height}"));
			process.emit("SIGINT");
			assert.equal(await promise, 0);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("watch loop toggle click collapses and expands subagents without jumping", { timeout: 5000 }, async () => {
	const record = liveRecord({
		title: "toggle target",
		cwd: "/work/proj",
		tmux: { serverId: TMUX_SERVER, windowId: "@7", paneId: "%5" },
		subagents: [
			{
				id: "sub-1",
				type: "explore",
				description: "look around",
				status: "running",
				depth: 1,
				startedAt: 1000,
				durationMs: 0,
			},
		],
	});
	await withClickLoop(
		record,
		{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" } },
		async (harness) => {
			const first = latestFrame(harness.out);
			const toggleRow = first.findIndex((line) => line.includes("Subagents · 1"));
			assert.ok(toggleRow > 0);
			assert.ok((first[toggleRow] ?? "").includes("▾"));
			assert.ok((first[toggleRow + 1] ?? "").includes("look around"));
			assert.equal(first.length, 9);

			harness.stdin.emit(`\x1b[<0;5;${toggleRow + 1}M`);
			await waitFor(() => (latestFrame(harness.out)[toggleRow] ?? "").includes("▸"));
			const collapsed = latestFrame(harness.out);
			assert.equal(collapsed.some((line) => line.includes("look around")), false);
			assert.equal(collapsed.length, first.length - 1);
			assert.ok((collapsed[toggleRow] ?? "").includes("Subagents · 1"));
			assert.deepEqual(harness.selectCalls(), []);

			harness.stdin.emit(`\x1b[<0;5;${toggleRow + 1}M`);
			await waitFor(() => (latestFrame(harness.out)[toggleRow] ?? "").includes("▾"));
			const expanded = latestFrame(harness.out);
			assert.ok((expanded[toggleRow + 1] ?? "").includes("look around"));
			assert.equal(expanded.length, first.length);
			assert.deepEqual(harness.selectCalls(), []);
			assert.equal(await harness.finish(), 0);
		},
	);
});

test(
	"watch loop animates a running subagent at the frame cadence and stops when it completes",
	{ timeout: 10000 },
	async () => {
		const frames = ["⠦", "⠧", "⠇"];
		const configDir = mkdtempSync(join(tmpdir(), "pi-panel-frames-"));
		const configPath = join(configDir, "pi-status.json");
		writeFileSync(
			configPath,
			JSON.stringify({ render: { modules: { piState: { source: "state", valueMap: { gen: frames } } } } }),
			"utf8",
		);
		const saved = process.env.PI_STATUS_TEST_EXT_CONFIG;
		process.env.PI_STATUS_TEST_EXT_CONFIG = configPath;
		try {
			await withTempStore(async (dir) => {
				const store = join(dir, "store");
				const subagent = {
					id: "sub-1",
					type: "explore",
					description: "look around",
					status: "running",
					depth: 1,
					startedAt: Date.now(),
					durationMs: 0,
				};
				const record = liveRecord({
					title: "animated subagent",
					cwd: "/work/proj",
					subagents: [subagent],
				});
				writeRecord(store, record);
				const stdin = fakeStdin();
				const fake = scriptedRun(watchResponder());
				const out = capture();
				// --interval-ms 5000: no data tick can explain a repaint inside the
				// window below, so every frame comes from the sidebar's frame clock.
				const promise = main(
					[
						"watch",
						"--store",
						store,
						"--no-color",
						"--cols",
						"80",
						"--rows",
						"20",
						"--interval-ms",
						"5000",
					],
					{
						env: {},
						run: fake.run,
						stdin: stdin.stdin,
						stdout: out.stream,
						stderr: capture().stream,
					},
				);
				try {
					await waitFor(() => out.text().includes(FRAME_MARKER));
					const first = frameScreens(out.text()).length;
					// the store file is never touched, yet the glyph keeps advancing
					await waitFor(() => frameScreens(out.text()).length >= first + 3, 2000);
					const chunks = out
						.text()
						.split(FRAME_MARKER)
						.slice(1)
						.filter((chunk) => /\x1b\[\d+;1H/.test(chunk));
					assert.ok(chunks.length >= 4, "at least three animation frames");
					for (const chunk of chunks.slice(1)) {
						// diff painting: an animation frame rewrites only the glyph row
						assert.equal(
							(chunk.match(/\x1b\[\d+;1H/g) ?? []).length,
							1,
							`one row per animation frame: ${JSON.stringify(chunk)}`,
						);
					}
					const seen = new Set<string>();
					for (const screen of frameScreens(out.text())) {
						const row = screen.find((line) => line.includes("look around"));
						const glyph = row === undefined ? undefined : /[⠦⠧⠇]/.exec(row)?.[0];
						if (glyph !== undefined) seen.add(glyph);
					}
					assert.ok(seen.size >= 2, `expected the glyph to advance, saw ${JSON.stringify([...seen])}`);
					assert.deepEqual(fake.calls, [], "animation frames never probe tmux or re-read data");
					// Complete the subagent: one store change repaints the row, then the
					// frame clock stops requesting draws.
					writeRecord(store, {
						...record,
						subagents: [{ ...subagent, status: "completed", durationMs: 4000 }],
					});
					await waitFor(() => latestFrame(out).some((line) => line.includes("✓ explore look around")), 2000);
					const settled = frameScreens(out.text()).length;
					await delay(350);
					assert.equal(frameScreens(out.text()).length, settled, "no frames after completion");
					process.emit("SIGINT");
					assert.equal(await promise, 0);
				} finally {
					process.emit("SIGINT");
					await promise.catch(() => 0);
				}
			});
		} finally {
			process.env.PI_STATUS_TEST_EXT_CONFIG = saved;
			rmSync(configDir, { recursive: true, force: true });
		}
	},
);

test(
	"watch loop does not repaint on its own without a piState valueMap array",
	{ timeout: 10000 },
	async () => {
		await withTempStore(async (dir) => {
			const store = join(dir, "store");
			writeRecord(
				store,
				liveRecord({
					title: "static subagent",
					cwd: "/work/proj",
					subagents: [
						{
							id: "sub-1",
							type: "explore",
							description: "look around",
							status: "running",
							depth: 1,
							startedAt: Date.now(),
							durationMs: 0,
						},
					],
				}),
			);
			const stdin = fakeStdin();
			const fake = scriptedRun(watchResponder());
			const out = capture();
			const promise = main(
				["watch", "--store", store, "--no-color", "--cols", "80", "--rows", "20", "--interval-ms", "5000"],
				{
					env: {},
					run: fake.run,
					stdin: stdin.stdin,
					stdout: out.stream,
					stderr: capture().stream,
				},
			);
			try {
				await waitFor(() => out.text().includes(FRAME_MARKER));
				const first = latestFrame(out);
				assert.ok(first.some((line) => line.includes("● explore look around")), `static ● glyph: ${first.join("\n")}`);
				const frames = frameScreens(out.text()).length;
				await delay(350);
				assert.equal(frameScreens(out.text()).length, frames, "no 10 Hz repaint without frames");
				process.emit("SIGINT");
				assert.equal(await promise, 0);
			} finally {
				process.emit("SIGINT");
				await promise.catch(() => 0);
			}
		});
	},
);

test("watch loop toggle click on a tmux-less card creates no tmux calls", { timeout: 5000 }, async () => {
	const record = liveRecord({
		title: "no tmux toggle",
		cwd: "/work/proj",
		subagents: [
			{
				id: "sub-1",
				type: "explore",
				description: "look around",
				status: "running",
				depth: 1,
				startedAt: 1000,
				durationMs: 0,
			},
		],
	});
	await withClickLoop(record, { env: {} }, async (harness) => {
		const first = latestFrame(harness.out);
		const toggleRow = first.findIndex((line) => line.includes("Subagents · 1"));
		assert.ok(toggleRow > 0);
		assert.ok((first[toggleRow] ?? "").includes("▾"));
		harness.stdin.emit(`\x1b[<0;5;${toggleRow + 1}M`);
		await waitFor(() => (latestFrame(harness.out)[toggleRow] ?? "").includes("▸"));
		assert.equal(latestFrame(harness.out).some((line) => line.includes("look around")), false);
		assert.deepEqual(harness.fake.calls, []);
		assert.equal(await harness.finish(), 0);
	});
});

test(
	"watch loop click dispatches toggle and jump hits by kind",
	{ skip: !hooksAvailable, timeout: 5000 },
	async () => {
		// The mocked renderer changes its first row after each toggle render, so a
		// toggle click is observable as a diff-painted row (identical frames are
		// not written at all).
		const mockSource = [
			"let toggles = 0;",
			"export function renderSidebarLines() {",
			"\ttoggles += 1;",
			"\treturn {",
			"\t\tlines: [`row zero ${toggles}`, \"row one\", \"row two\"],",
			"\t\thits: [",
			"\t\t\t{ row: 0, kind: \"toggle\", agentId: \"a\" },",
			"\t\t\t{ row: 1, kind: \"jump\", agentId: \"b\", windowId: \"@8\" },",
			"\t\t\t{ row: 2, kind: \"jump\", agentId: \"c\", paneId: \"%5\", windowId: \"@8\" },",
			"\t\t],",
			"\t};",
			"}",
			"",
		].join("\n");
		const mockUrl = "data:text/javascript," + encodeURIComponent(mockSource);
		registerHooks({
			resolve(specifier, context, nextResolve) {
				if (specifier === "./sidebar.ts" && context.parentURL?.includes("mock-toggle-kinds")) {
					return { url: mockUrl, shortCircuit: true };
				}
				return nextResolve(specifier, context);
			},
		});
		const mocked = (await import("./sidebar-cli.ts?mock-toggle-kinds")) as typeof import("./sidebar-cli.ts");
		await withTempStore(async (dir) => {
			const store = join(dir, "store");
			const stdin = fakeStdin();
			const fake = scriptedRun(watchResponder());
			const out = capture();
			const promise = mocked.main(["watch", "--store", store, "--no-color"], {
				env: {},
				run: fake.run,
				stdin: stdin.stdin,
				stdout: out.stream,
				stderr: capture().stream,
			});
			try {
				await waitFor(() => out.text().includes(FRAME_MARKER));
				assert.equal(frameBodies(out.text()).length, 1);
				stdin.emit("\x1b[<0;5;1M"); // y=1 → row 0: toggle hit
				assert.equal(frameBodies(out.text()).length, 2);
				assert.deepEqual(fake.calls, []);
				stdin.emit("\x1b[<0;5;2M"); // y=2 → row 1: jump hit without paneId
				assert.equal(frameBodies(out.text()).length, 2);
				assert.deepEqual(fake.calls, []);
				stdin.emit("\x1b[<0;5;3M"); // y=3 → row 2: jump hit with windowId and paneId
				assert.deepEqual(fake.calls, [
					["select-window", "-t", "@8"],
					["select-pane", "-t", "%5"],
				]);
				process.emit("SIGINT");
				assert.equal(await promise, 0);
			} finally {
				process.emit("SIGINT");
				await promise.catch(() => 0);
			}
		});
	},
);

test("watch loop click skips hits from another tmux server", { timeout: 5000 }, async () => {
	const record = liveRecord({
		title: "foreign server",
		cwd: "/work/proj",
		tmux: { serverId: "other,9", windowId: "@1", paneId: "%5" },
	});
	await withClickLoop(record, { env: {} }, async (harness) => {
		const body = frameBodies(harness.out.text())[0] ?? "";
		assert.match(body, /foreign server/);
		harness.stdin.emit("\x1b[<0;5;3M");
		harness.stdin.emit("\x1b[<0;5;4M");
		assert.deepEqual(harness.fake.calls, []);
		assert.equal(await harness.finish(), 0);
	});
});

test("watch loop click on header or blank rows does nothing but keeps the listener live", { timeout: 5000 }, async () => {
	await withClickLoop(CLICK_RECORD, { env: { TMUX: TMUX_ENV } }, async (harness) => {
		harness.stdin.emit("\x1b[<0;5;1M"); // y=1 → row 0: header line
		harness.stdin.emit("\x1b[<0;5;2M"); // y=2 → row 1: blank line
		assert.deepEqual(harness.selectCalls(), []);
		harness.stdin.emit("\x1b[<0;5;3M"); // y=3 → row 2: project header hit
		assert.deepEqual(harness.selectCalls(), [
			["select-window", "-t", "@7"],
			["select-pane", "-t", "%5"],
		]);
		assert.equal(await harness.finish(), 0);
	});
});

test("watch loop ignores non-left buttons, motion, release, y=0, and non-mouse input", { timeout: 5000 }, async () => {
	await withClickLoop(CLICK_RECORD, { env: { TMUX: TMUX_ENV } }, async (harness) => {
		for (const sequence of [
			"\x1b[<32;5;3M",
			"\x1b[<64;5;3M",
			"\x1b[<2;5;3M",
			"\x1b[<1;5;3M",
			"\x1b[<0;5;3m",
			"\x1b[<0;5;0M",
			"\x1b[A",
			"plain text",
		]) {
			harness.stdin.emit(sequence);
		}
		assert.deepEqual(harness.selectCalls(), []);
		harness.stdin.emit("\x1b[<0;5;3M");
		assert.deepEqual(harness.selectCalls(), [
			["select-window", "-t", "@7"],
			["select-pane", "-t", "%5"],
		]);
		assert.equal(await harness.finish(), 0);
	});
});

test("watch loop parses split mouse sequences and survives garbage", { timeout: 5000 }, async () => {
	await withClickLoop(CLICK_RECORD, { env: { TMUX: TMUX_ENV } }, async (harness) => {
		harness.stdin.emit("\x1b[<0;5");
		harness.stdin.emit(";3M");
		assert.equal(harness.selectCalls().length, 2);
		harness.stdin.emit("\x1b[A\x1b[<0;5;3M");
		assert.equal(harness.selectCalls().length, 4);
		harness.stdin.emit("\x1b[<");
		harness.stdin.emit("unrelated");
		assert.equal(harness.selectCalls().length, 4);
		harness.stdin.emit(Buffer.from("\x1b[<0;5;3M"));
		assert.equal(harness.selectCalls().length, 6);
		harness.stdin.emit("\x1b[<0;5;3M");
		assert.deepEqual(harness.selectCalls().slice(4), [
			["select-window", "-t", "@7"],
			["select-pane", "-t", "%5"],
			["select-window", "-t", "@7"],
			["select-pane", "-t", "%5"],
		]);
		assert.equal(await harness.finish(), 0);
	});
});

test(
	"watch loop click: missing windowId selects the pane only and missing serverId skips the server check",
	{ skip: !hooksAvailable, timeout: 5000 },
	async () => {
		const mockSource = [
			"export function renderSidebarLines() {",
			"\treturn {",
			"\t\tlines: [\"row zero\", \"row one\", \"row two\"],",
			"\t\thits: [",
			`\t\t\t{ row: 0, paneId: "%5", serverId: ${JSON.stringify(TMUX_SERVER)}, agentId: "a" },`,
			"\t\t\t{ row: 1, paneId: \"%6\", windowId: \"@8\", agentId: \"b\" },",
			"\t\t],",
			"\t};",
			"}",
			"",
		].join("\n");
		const mockUrl = "data:text/javascript," + encodeURIComponent(mockSource);
		registerHooks({
			resolve(specifier, context, nextResolve) {
				if (specifier === "./sidebar.ts" && context.parentURL?.includes("mock-no-window-id")) {
					return { url: mockUrl, shortCircuit: true };
				}
				return nextResolve(specifier, context);
			},
		});
		const mocked = (await import("./sidebar-cli.ts?mock-no-window-id")) as typeof import("./sidebar-cli.ts");
		await withTempStore(async (dir) => {
			const store = join(dir, "store");
			const stdin = fakeStdin();
			const fake = scriptedRun(watchResponder({ width: "80" }));
			const out = capture();
			const promise = mocked.main(["watch", "--store", store, "--no-color"], {
				env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
				run: fake.run,
				stdin: stdin.stdin,
				stdout: out.stream,
				stderr: capture().stream,
			});
			try {
				await waitFor(() => out.text().includes(FRAME_MARKER));
				stdin.emit("\x1b[<0;5;1M"); // y=1 → row 0: hit without windowId
				stdin.emit("\x1b[<0;5;2M"); // y=2 → row 1: hit without serverId
				const selectCalls = fake.calls.filter(
					(call) => call[0] === "select-window" || call[0] === "select-pane",
				);
				assert.deepEqual(selectCalls, [
					["select-pane", "-t", "%5"],
					["select-window", "-t", "@8"],
					["select-pane", "-t", "%6"],
				]);
				process.emit("SIGINT");
				assert.equal(await promise, 0);
			} finally {
				process.emit("SIGINT");
				await promise.catch(() => 0);
			}
		});
	},
);

test("direct invocation runs the CLI and exits 0 for watch --once", async (t) => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		const guard = tmuxGuard(t);
		const result = spawnSync(
			process.execPath,
			[cliPath, "watch", "--once", "--store", store],
			{
				encoding: "utf8",
				timeout: 15000,
				env: guard.env(),
			},
		);
		assert.equal(result.status, 0);
		assert.match(result.stdout, /Pi agents · 1/);
		assert.deepEqual(guard.attempts(), [], "watch --once must never invoke tmux");
		assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");
	});
});

test("parseArgs handles ensure-all window scope flags", () => {
	const optionsOf = (argv: string[]) => {
		const parsed = parseArgs(argv);
		if (!("options" in parsed)) throw new Error(`expected options for ${argv.join(" ")}`);
		return parsed.options;
	};

	const defaults = optionsOf(["ensure-all"]);
	assert.equal(defaults.command, "ensure-all");
	assert.equal(defaults.windowScope, "all");
	assert.equal(defaults.allSessions, true);
	assert.equal(defaults.intervalMs, 1000);
	assert.equal(defaults.width, 34);

	const currentSession = optionsOf(["ensure-all", "--current-session"]);
	assert.equal(currentSession.windowScope, "current");
	assert.equal(currentSession.allSessions, true);

	const session = optionsOf(["ensure-all", "--session"]);
	// --session only sets the display scope; the window scope stays at its "all" default.
	assert.equal(session.windowScope, "all");
	assert.equal(session.allSessions, false);

	const allSessions = optionsOf(["ensure-all", "--all-sessions"]);
	assert.equal(allSessions.windowScope, "all");
	assert.equal(allSessions.allSessions, true);

	const allWindows = optionsOf(["ensure-all", "--all-windows"]);
	assert.equal(allWindows.windowScope, "all");
	assert.equal(allWindows.allSessions, true);

	// Last flag wins inside each group only.
	const lastWins: Array<[string[], string, boolean]> = [
		[["ensure-all", "--current-session", "--all-windows"], "all", true],
		[["ensure-all", "--all-windows", "--current-session"], "current", true],
		[["ensure-all", "--session", "--all-sessions"], "all", true],
		[["ensure-all", "--all-sessions", "--session"], "all", false],
	];
	for (const [argv, windowScope, allSessionsFlag] of lastWins) {
		const parsed = optionsOf(argv);
		assert.equal(parsed.windowScope, windowScope, argv.join(" "));
		assert.equal(parsed.allSessions, allSessionsFlag, argv.join(" "));
	}

	// Cross-group independence: the two groups never influence each other.
	const independent: Array<[string[], string, boolean]> = [
		[["ensure-all", "--session", "--current-session"], "current", false],
		[["ensure-all", "--current-session", "--session"], "current", false],
		// The argv pane.ts emits for `--all-windows --session`.
		[["ensure-all", "--all-windows", "--session"], "all", false],
		[["ensure-all", "--current-session", "--all-sessions"], "current", true],
		[["ensure-all", "--all-sessions", "--current-session"], "current", true],
	];
	for (const [argv, windowScope, allSessionsFlag] of independent) {
		const parsed = optionsOf(argv);
		assert.equal(parsed.windowScope, windowScope, argv.join(" "));
		assert.equal(parsed.allSessions, allSessionsFlag, argv.join(" "));
	}

	for (const argv of [["ensure-all", "--all-windows=1"], ["ensure-all", "--current-session=x"]]) {
		const parsed = parseArgs(argv);
		assert.ok("error" in parsed, argv.join(" "));
		if ("error" in parsed) assert.match(parsed.error, /does not take a value/);
	}
});

test("ensure-all is listed in the usage/help text", async () => {
	const result = await runMain(["--help"], { env: {} });
	assert.equal(result.code, 0);
	assert.match(result.stderr, /ensure-all/);
	assert.match(result.stderr, /close-all/);
	assert.match(result.stderr, /reload-all/);
	assert.match(result.stderr, /--current-session/);
	assert.match(result.stderr, /--all-windows/);
	assert.equal(result.stdout, "");
});

test("ensureAllTick creates a pane in each window without one and skips windows that already have @pi_sidebar=1", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n@2\n@3\n" },
		{ "@1": "%1\t\n", "@2": "%2\t\n%3\t1\t0\t" + sidebarGuardValue(34) + "\n", "@3": "%4\t\n" },
		{ "@1": "%10\n", "@3": "%11\n" },
	));
	const result = ensureAllTick({
		env: { TMUX: TMUX_ENV },
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, ["%10", "%11"]);
	assert.deepEqual(result.targets, ["@1", "@2", "@3"]);
	assert.deepEqual(fake.calls[0], ["list-windows", "-a", "-F", "#{window_id}"]);
	const splits = fake.calls.filter((call) => call[0] === "split-window");
	assert.equal(splits.length, 2);
	const split1 = splits[0] ?? [];
	assert.equal(split1.length, 13);
	assert.deepEqual(split1.slice(0, 12), [
		"split-window",
		"-t",
		"@1",
		"-hbf",
		"-l",
		"34",
		"-d",
		"-P",
		"-F",
		"#{pane_id}",
		"-c",
		"/work",
	]);
	assert.equal(
		split1[12],
		buildWatchCommand({
			entryScript: cliPath,
			store: "/tmp/store",
			allSessions: true,
			exitWhenEmptySeconds: 0,
			color: true,
		}),
	);
	assert.equal(splits[1]?.[2], "@3");
	assert.deepEqual(fake.calls.filter((call) => call[0] === "set-option"), [
		["set-option", "-p", "-t", "%10", "@pi_sidebar", "1"],
		["set-option", "-p", "-t", "%10", "synchronize-panes", "off"],
		["set-option", "-p", "-t", "%10", "@pi_sidebar_guard", sidebarGuardValue(34)],
		["set-option", "-p", "-t", "%11", "@pi_sidebar", "1"],
		["set-option", "-p", "-t", "%11", "synchronize-panes", "off"],
		["set-option", "-p", "-t", "%11", "@pi_sidebar_guard", sidebarGuardValue(34)],
	]);
	assert.equal(
		fake.calls.some(
			(call) =>
				(call[0] === "split-window" || call[0] === "set-option") && call[2] === "@2",
		),
		false,
	);
	assert.equal(fake.calls.filter((call) => call[0] === "list-panes" && call[2] === "@2").length, 1);
});

test("ensureAllTick repairs an unguarded sidebar pane with sync opt-out, hooks and width", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		{ "@1": "%3\t1\n" },
		{ "@1": "%10\n" },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, []);
	assert.equal(result.targets?.[0], "@1");
	assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
	assert.deepEqual(fake.calls[1], [
		"list-panes",
		"-t",
		"@1",
		"-F",
		"#{pane_id}\t#{@pi_sidebar}\t#{synchronize-panes}\t#{@pi_sidebar_guard}\t#{pane_left}\t#{pane_height}\t#{window_height}\t#{@pi_sidebar_moving}\t#{@pi_sidebar_rebuild}",
	]);
	assert.deepEqual(fake.calls.slice(2), [
		["set-option", "-p", "-t", "%3", "synchronize-panes", "off"],
		sidebarResizeHookArgs("@1", "%3", 34),
		sidebarLayoutHookArgs("@1", "%3", 34),
		["set-option", "-p", "-t", "%3", "@pi_sidebar_guard", sidebarGuardValue(34)],
		["resize-pane", "-t", "%3", "-x", "34"],
	]);
});

test("ensureAllTick turns synchronize-panes off for a guarded sidebar pane when it inherits on", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		{ "@1": "%3\t1\t1\t" + sidebarGuardValue(34) + "\n" },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, []);
	assert.deepEqual(fake.calls.slice(2), [
		["set-option", "-p", "-t", "%3", "synchronize-panes", "off"],
	]);
});

test("ensureAllTick leaves a guarded sidebar pane with synchronize-panes off untouched", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		{ "@1": "%3\t1\t0\t" + sidebarGuardValue(34) + "\n" },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, []);
	assert.deepEqual(fake.calls, [
		["list-windows", "-a", "-F", "#{window_id}"],
		[
			"list-panes",
			"-t",
			"@1",
			"-F",
			"#{pane_id}\t#{@pi_sidebar}\t#{synchronize-panes}\t#{@pi_sidebar_guard}\t#{pane_left}\t#{pane_height}\t#{window_height}\t#{@pi_sidebar_moving}\t#{@pi_sidebar_rebuild}",
		],
	]);
});

test("ensureAllTick skips a window whose sidebar is mid-relocation and clears the transient markers", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		// The sidebar pane was just broken out of the window and the layout hook
		// set the moving marker before break-pane.
		{ "@1": "%1\t\t0\t\t35\t20\t20\t1\t0\n" },
		{ "@1": "%10\n" },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, []);
	assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
	assert.deepEqual(fake.calls.slice(2), [
		["set-option", "-wu", "-t", "@1", "@pi_sidebar_moving"],
		["set-option", "-wu", "-t", "@1", "@pi_sidebar_rebuild"],
	]);
});

test("ensureAllTick clears a stale rebuild latch but still repairs the sidebar", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		{ "@1": `%3\t1\t0\t${sidebarGuardValue(34)}\t0\t20\t20\t\t1\n` },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, []);
	assert.deepEqual(fake.calls[2], [
		"set-option",
		"-wu",
		"-t",
		"@1",
		"@pi_sidebar_rebuild",
	]);
});

test("ensureAllTick keeps exactly one sidebar per window and kills extra marker panes", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		// %4 is the canonical full-height left column; %3 is a duplicate right of it.
		{
			"@1": `%3\t1\t0\t${sidebarGuardValue(34)}\t35\t20\t20\t\t\n` +
				`%4\t1\t0\t${sidebarGuardValue(34)}\t0\t20\t20\t\t\n` +
				"%1\t\t0\t\t35\t20\t20\t\t\n",
		},
		{ "@1": "%10\n" },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, []);
	assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
	assert.deepEqual(fake.calls.slice(2), [
		["set-option", "-p", "-t", "%4", "synchronize-panes", "off"],
		sidebarResizeHookArgs("@1", "%4", 34),
		sidebarLayoutHookArgs("@1", "%4", 34),
		["set-option", "-p", "-t", "%4", "@pi_sidebar_guard", sidebarGuardValue(34)],
		["kill-pane", "-t", "%3"],
	]);
});

test("ensureAllTick re-guards the kept sidebar when duplicate sidebars carry a stale guard", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		{
			"@1": "%3\t1\t0\t3:34\t12\t10\t20\t\t\n" +
				"%4\t1\t0\t3:34\t0\t20\t20\t\t\n",
		},
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, []);
	const calls = fake.calls.slice(2);
	assert.equal(calls.some((call) => call[0] === "kill-pane" && call[2] === "%3"), true);
	assert.equal(calls.some((call) => call[0] === "split-window"), false);
	assert.deepEqual(
		calls.filter((call) => call[0] === "set-option" && call[4] === "@pi_sidebar_guard"),
		[["set-option", "-p", "-t", "%4", "@pi_sidebar_guard", sidebarGuardValue(34)]],
	);
});

test("ensureAllTick dedupes duplicate window ids and ignores blank lines", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n\n@2\n@1\n  @2  \n" },
		{ "@1": "%1\t\n", "@2": "%2\t1\n" },
		{ "@1": "%10\n" },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.targets, ["@1", "@2"]);
	assert.deepEqual(result.created, ["%10"]);
	assert.equal(fake.calls.filter((call) => call[0] === "split-window").length, 1);
});

test("ensureAllTick forwards store/width/allSessions/exit-when-empty/color into the created pane's watch command", () => {
	const store = "/tmp/store dir/it's";
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n" },
		{ "@1": "%1\t\n" },
		{ "@1": "%10\n" },
	));
	const result = ensureAllTick({
		store,
		width: 40,
		allSessions: false,
		exitWhenEmptySeconds: 600,
	}, fake.run, "/work/project");
	assert.deepEqual(result.created, ["%10"]);
	const split = fake.calls.find((call) => call[0] === "split-window") ?? [];
	assert.equal(split.length, 13);
	assert.equal(split[5], "40");
	assert.equal(split[11], "/work/project");
	const command = split[12] ?? "";
	assert.equal(
		command,
		buildWatchCommand({
			entryScript: cliPath,
			store,
			allSessions: false,
			exitWhenEmptySeconds: 600,
			color: true,
		}),
	);
	assert.ok(command.endsWith(" --color"));
	assert.ok(command.includes(shellQuote(store)));
});

test("ensureAllTick never calls split-window when list-panes fails or returns empty output", () => {
	const empty = scriptedRun(ensureAllResponder(
		{ all: "@1\n@2\n" },
		{ "@1": "", "@2": "\t\n" },
		{ "@1": "%10\n", "@2": "%11\n" },
	));
	const emptyResult = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, empty.run, "/work");
	assert.deepEqual(emptyResult.created, []);
	assert.deepEqual(emptyResult.targets, ["@1", "@2"]);
	assert.equal(empty.calls.filter((call) => call[0] === "split-window").length, 0);
	assert.equal(empty.calls.filter((call) => call[0] === "set-option").length, 0);

	const throwing = scriptedRun((args) => {
		if (args[0] === "list-windows") return "@1\n";
		if (args[0] === "list-panes") throw new Error("tmux failed");
		return "%10\n";
	});
	const throwingResult = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, throwing.run, "/work");
	assert.deepEqual(throwingResult.created, []);
	assert.equal(throwing.calls.some((call) => call[0] === "split-window"), false);
});

test("ensureAllTick skips a failed split without blocking other windows", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n@2\n" },
		{ "@1": "%1\t\n", "@2": "%2\t\n" },
		{ "@1": "", "@2": "%11\n" },
	));
	const result = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, fake.run, "/work");
	assert.deepEqual(result.created, ["%11"]);
	assert.deepEqual(fake.calls.filter((call) => call[0] === "set-option"), [
		["set-option", "-p", "-t", "%11", "@pi_sidebar", "1"],
		["set-option", "-p", "-t", "%11", "synchronize-panes", "off"],
		["set-option", "-p", "-t", "%11", "@pi_sidebar_guard", sidebarGuardValue(34)],
	]);
});

test("ensureAllTick returns targets null when list-windows fails", () => {
	const empty = scriptedRun(ensureAllResponder(
		{ all: "" },
		{ "@1": "%1\t\n" },
		{ "@1": "%10\n" },
	));
	const emptyResult = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, empty.run, "/work");
	assert.deepEqual(emptyResult, { created: [], targets: null });
	assert.deepEqual(empty.calls, [["list-windows", "-a", "-F", "#{window_id}"]]);

	const throwing = scriptedRun((args) => {
		if (args[0] === "list-windows") throw new Error("no server");
		return "%1\t\n";
	});
	const throwingResult = ensureAllTick({
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, throwing.run, "/work");
	assert.deepEqual(throwingResult, { created: [], targets: null });
	assert.equal(throwing.calls.length, 1);
});

test("ensureAllTick targets the current session via list-windows -t <TMUX_PANE>", () => {
	const fake = scriptedRun(ensureAllResponder(
		{ all: "@1\n", current: "@7\n" },
		{ "@1": "%1\t\n", "@7": "%7\t\n" },
		{ "@1": "%10\n", "@7": "%17\n" },
	));
	const current = ensureAllTick({
		env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
		windowScope: "current",
	}, fake.run, "/work");
	assert.deepEqual(current.targets, ["@7"]);
	assert.deepEqual(current.created, ["%17"]);
	assert.deepEqual(fake.calls[0], ["list-windows", "-t", "%2", "-F", "#{window_id}"]);

	const allFake = scriptedRun(ensureAllResponder({ all: "@1\n" }, { "@1": "%1\t1\n" }));
	const all = ensureAllTick({
		env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	}, allFake.run, "/work");
	assert.deepEqual(all.targets, ["@1"]);
	assert.deepEqual(allFake.calls[0], ["list-windows", "-a", "-F", "#{window_id}"]);

	const noPane = scriptedRun(ensureAllResponder({ all: "@1\n" }));
	const noPaneResult = ensureAllTick({
		env: {},
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
		windowScope: "current",
	}, noPane.run, "/work");
	assert.deepEqual(noPaneResult, { created: [], targets: null });
	assert.equal(noPane.calls.length, 0);
});

test("ensureAllServerId hashes the tmux server id and falls back to default", () => {
	assert.equal(ensureAllServerId({}), "default");
	assert.equal(ensureAllServerId({ TMUX: "" }), "default");
	assert.equal(ensureAllServerId({ TMUX: TMUX_ENV }), TMUX_SERVER);
	assert.match(ensureAllLockPath("/tmp/store", "default"), /sidebar-ensure-all-[0-9a-f]{12}\.lock$/);
	assert.match(ensureAllLockPath("/tmp/store", TMUX_SERVER), /sidebar-ensure-all-[0-9a-f]{12}\.lock$/);
	assert.notEqual(
		ensureAllLockPath("/tmp/store", "default"),
		ensureAllLockPath("/tmp/store", TMUX_SERVER),
	);
});

test("acquireEnsureAllLock creates an exclusive lock, refuses a live holder, replaces stale locks and releases safely", async () => {
	await withTempStore(async (root) => {
		const dir = join(root, "store");
		const path = ensureAllLockPath(dir, TMUX_SERVER);
		const lock = acquireEnsureAllLock(dir, TMUX_SERVER, { pid: 4242, alive: () => true });
		assert.ok(lock);
		if (!lock) return;
		assert.equal(lock.path, path);
		assert.equal(readFileSync(path, "utf8"), "4242\n");
		assert.equal(statSync(path).mode & 0o077, 0);

		assert.equal(acquireEnsureAllLock(dir, TMUX_SERVER, { pid: 4242, alive: () => true }), null);
		assert.equal(acquireEnsureAllLock(dir, TMUX_SERVER, { pid: 5555, alive: () => true }), null);
		assert.equal(readFileSync(path, "utf8"), "4242\n");

		const stale = acquireEnsureAllLock(dir, TMUX_SERVER, { pid: 5555, alive: () => false });
		assert.ok(stale);
		assert.equal(readFileSync(path, "utf8"), "5555\n");
		assert.equal(statSync(path).mode & 0o077, 0);

		// The old holder's release must not delete the successor's lock.
		lock.release();
		assert.equal(readFileSync(path, "utf8"), "5555\n");
		stale?.release();
		assert.equal(existsSync(path), false);

		const again = acquireEnsureAllLock(dir, TMUX_SERVER, { pid: 7777, alive: () => false });
		assert.ok(again);
		assert.equal(readFileSync(path, "utf8"), "7777\n");
		again?.release();
		assert.equal(existsSync(path), false);
	});
});

test("acquireEnsureAllLock replaces malformed and dead-pid lock files", async () => {
	await withTempStore(async (root) => {
		const dir = join(root, "store");
		const path = ensureAllLockPath(dir, "default");
		mkdirSync(dir, { recursive: true });
		for (const content of ["", "\n", "garbage\n", "not-a-pid\n", "0\n", "-5\n", "12.5\n", `${DEAD_PID}\n`]) {
			writeFileSync(path, content, "utf8");
			const lock = acquireEnsureAllLock(dir, "default", {
				pid: 4321,
				alive: (pid) => pid !== DEAD_PID,
			});
			assert.ok(lock, JSON.stringify(content));
			assert.equal(readFileSync(path, "utf8"), "4321\n", JSON.stringify(content));
			assert.equal(statSync(path).mode & 0o077, 0);
			lock?.release();
			assert.equal(existsSync(path), false, JSON.stringify(content));
		}
	});
});

test("ensure-all loop creates one pane per window, stays idempotent, and removes the lock on SIGINT", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		let splitCount = 0;
		const run = (args: string[]): string => {
			const command = args[0] ?? "";
			if (command === "list-windows") return "@1\n@2\n";
			if (command === "list-panes") {
				const windowId = args[2] ?? "";
				if (windowId === "@1") return splitCount === 0 ? "%1\t\n" : "%1\t\n%10\t1\n";
				if (windowId === "@2") return "%2\t1\n";
				return "";
			}
			if (command === "split-window") {
				splitCount += 1;
				return "%10\n";
			}
			return "";
		};
		const sigintBaseline = process.listenerCount("SIGINT");
		const sigtermBaseline = process.listenerCount("SIGTERM");
		await withEnsureAllLoop(
			["ensure-all", "--store", store, "--interval-ms", "50"],
			{ env: { TMUX: TMUX_ENV }, run },
			async (harness) => {
				await waitFor(() => harness.fake.calls.some((call) => call[0] === "split-window"));
				assert.equal(harness.fake.calls.filter((call) => call[0] === "split-window").length, 1);
				assert.equal(process.listenerCount("SIGINT"), sigintBaseline + 1);
				assert.equal(process.listenerCount("SIGTERM"), sigtermBaseline + 1);
				assert.equal(existsSync(lockPath), true);
				assert.equal(readFileSync(lockPath, "utf8"), `${process.pid}\n`);
				await new Promise((resolveWait) => setTimeout(resolveWait, 150));
				assert.equal(harness.fake.calls.filter((call) => call[0] === "split-window").length, 1);
				assert.equal(harness.fake.calls.filter((call) => call[0] === "list-windows").length >= 2, true);
				const code = await harness.finish();
				assert.equal(code, 0);
				assert.equal(harness.out.text(), "");
				assert.equal(harness.err.text(), "");
				assert.equal(existsSync(lockPath), false);
				assert.equal(process.listenerCount("SIGINT"), sigintBaseline);
				assert.equal(process.listenerCount("SIGTERM"), sigtermBaseline);
			},
		);
	});
});

test("ensure-all exits 0 on SIGTERM and removes the lock", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		const run = (args: string[]): string => {
			if (args[0] === "list-windows") return "@1\n";
			if (args[0] === "list-panes") return "%1\t1\n";
			return "";
		};
		const fake = scriptedRun(run);
		const out = capture();
		const err = capture();
		const promise = main(["ensure-all", "--store", store, "--interval-ms", "50"], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
			stdout: out.stream,
			stderr: err.stream,
		});
		try {
			await waitFor(() => existsSync(lockPath) && fake.calls.some((call) => call[0] === "list-windows"));
			process.emit("SIGTERM");
			assert.equal(await promise, 0);
			assert.equal(existsSync(lockPath), false);
			assert.equal(out.text(), "");
			assert.equal(err.text(), "");
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
	});
});

test("ensure-all is a singleton: a live lock pid makes the second daemon exit 0 with no tmux calls", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		mkdirSync(store, { recursive: true });
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		for (const pid of [process.pid, process.ppid]) {
			writeFileSync(lockPath, `${pid}\n`, "utf8");
			const fake = scriptedRun(() => "@1\n");
			const result = await runMain(["ensure-all", "--store", store], {
				env: { TMUX: TMUX_ENV },
				run: fake.run,
			});
			assert.equal(result.code, 0);
			assert.equal(result.stdout, "");
			assert.equal(result.stderr, "");
			assert.equal(fake.calls.length, 0);
			assert.equal(readFileSync(lockPath, "utf8"), `${pid}\n`);
		}
	});
});

test("ensure-all refuses a second daemon in the same process while the first is running", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		const run = (args: string[]): string => {
			if (args[0] === "list-windows") return "@1\n";
			if (args[0] === "list-panes") return "%1\t1\n";
			return "";
		};
		await withEnsureAllLoop(
			["ensure-all", "--store", store, "--interval-ms", "50"],
			{ env: { TMUX: TMUX_ENV }, run },
			async (harness) => {
				await waitFor(() => harness.fake.calls.some((call) => call[0] === "list-windows"));
				const secondFake = scriptedRun(() => "@1\n");
				const second = await runMain(["ensure-all", "--store", store], {
					env: { TMUX: TMUX_ENV },
					run: secondFake.run,
				});
				assert.equal(second.code, 0);
				assert.equal(second.stdout, "");
				assert.equal(second.stderr, "");
				assert.equal(secondFake.calls.length, 0);
				assert.equal(readFileSync(lockPath, "utf8"), `${process.pid}\n`);
				const code = await harness.finish();
				assert.equal(code, 0);
				assert.equal(existsSync(lockPath), false);
			},
		);
	});
});

test("ensure-all replaces a stale or malformed lock and removes it on exit", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		mkdirSync(store, { recursive: true });
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		for (const content of [`${DEAD_PID}\n`, "not-a-pid\n", ""]) {
			writeFileSync(lockPath, content, "utf8");
			const observed: string[] = [];
			const run = (args: string[]): string => {
				if (args[0] === "list-windows") {
					observed.push(existsSync(lockPath) ? readFileSync(lockPath, "utf8") : "");
					return "@1\n";
				}
				if (args[0] === "list-panes") return "%1\t1\n";
				return "";
			};
			const result = await runMain([
				"ensure-all",
				"--store",
				store,
				"--interval-ms",
				"50",
				"--exit-when-empty",
				"0.05",
			], {
				env: { TMUX: TMUX_ENV },
				run,
			});
			assert.equal(result.code, 0, JSON.stringify(content));
			assert.equal(result.stdout, "");
			assert.equal(result.stderr, "");
			assert.equal(observed.length >= 1, true, JSON.stringify(content));
			assert.equal(observed[0], `${process.pid}\n`, JSON.stringify(content));
			assert.equal(existsSync(lockPath), false, JSON.stringify(content));
		}
	});
});

test("ensure-all --exit-when-empty exits 0 when the store stays empty and removes the lock", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		const run = (args: string[]): string => {
			if (args[0] === "list-windows") return "@1\n";
			if (args[0] === "list-panes") return "%1\t1\n";
			return "";
		};
		const fake = scriptedRun(run);
		const result = await runMain([
			"ensure-all",
			"--store",
			store,
			"--interval-ms",
			"50",
			"--exit-when-empty",
			"0.05",
		], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "");
		assert.equal(result.stderr, "");
		assert.equal(fake.calls.filter((call) => call[0] === "list-windows").length >= 1, true);
		assert.equal(existsSync(lockPath), false);
	});
});

test("ensure-all --exit-when-empty keeps running while a live record exists", { timeout: 5000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		const run = (args: string[]): string => {
			if (args[0] === "list-windows") return "@1\n";
			if (args[0] === "list-panes") return "%1\t1\n";
			return "";
		};
		await withEnsureAllLoop(
			["ensure-all", "--store", store, "--interval-ms", "50", "--exit-when-empty", "0.05"],
			{ env: { TMUX: TMUX_ENV }, run },
			async (harness) => {
				await waitFor(() => harness.fake.calls.filter((call) => call[0] === "list-windows").length >= 2);
				await new Promise((resolveWait) => setTimeout(resolveWait, 250));
				assert.equal(harness.settled(), false);
				assert.equal(harness.fake.calls.filter((call) => call[0] === "list-windows").length >= 2, true);
				const code = await harness.finish();
				assert.equal(code, 0);
				assert.equal(existsSync(lockPath), false);
			},
		);
	});
});

test("ensure-all exits 0 when tmux cannot list windows", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		const fake = scriptedRun(() => "");
		const result = await runMain(["ensure-all", "--store", store, "--interval-ms", "50"], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "");
		assert.equal(result.stderr, "");
		assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
		assert.deepEqual(fake.calls, [["list-windows", "-a", "-F", "#{window_id}"]]);
		assert.equal(existsSync(lockPath), false);
	});
});

test("ensure-all --current-session without TMUX_PANE exits 0 with a stderr message and takes no lock", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(() => "@1\n");
		const result = await runMain(["ensure-all", "--store", store, "--current-session"], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.ok(result.stderr.length > 0);
		assert.equal(result.stdout, "");
		assert.equal(fake.calls.length, 0);
		assert.equal(existsSync(store), false);
		assert.equal(existsSync(ensureAllLockPath(store, TMUX_SERVER)), false);

		// --all-windows with no TMUX at all uses the "default" lock hash.
		const defaultStore = join(dir, "default-store");
		const defaultLockPath = ensureAllLockPath(defaultStore, "default");
		let observedLock = "";
		const run = (args: string[]): string => {
			if (args[0] === "list-windows") {
				observedLock = existsSync(defaultLockPath) ? readFileSync(defaultLockPath, "utf8") : "";
				return "";
			}
			return "";
		};
		const allFake = scriptedRun(run);
		const allResult = await runMain(["ensure-all", "--store", defaultStore, "--all-windows"], {
			env: {},
			run: allFake.run,
		});
		assert.equal(allResult.code, 0);
		assert.equal(allResult.stdout, "");
		assert.equal(allResult.stderr, "");
		assert.deepEqual(allFake.calls, [["list-windows", "-a", "-F", "#{window_id}"]]);
		assert.equal(observedLock, `${process.pid}\n`);
		assert.equal(existsSync(defaultLockPath), false);
	});
});

test("ensure-all forwards --width/--session/--exit-when-empty into created panes and targets list-windows -t TMUX_PANE for --current-session", { timeout: 5000 }, async () => {
	await withTempStore(async (root) => {
		const store = resolve(join(root, "store dir", "it's"));
		const lockPath = ensureAllLockPath(store, TMUX_SERVER);
		let created = false;
		const run = (args: string[]): string => {
			const command = args[0] ?? "";
			if (command === "list-windows") return "@7\n";
			if (command === "list-panes") {
				return created ? `%7\t\n%17\t1\t0\t${sidebarGuardValue(40)}\n` : "%7\t\n";
			}
			if (command === "split-window") {
				created = true;
				return "%17\n";
			}
			return "";
		};
		await withEnsureAllLoop(
			[
				"ensure-all",
				"--store",
				store,
				"--width",
				"40",
				"--current-session",
				"--session",
				"--exit-when-empty",
				"600",
				"--interval-ms",
				"50",
			],
			{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" }, run, cwd: "/work/project" },
			async (harness) => {
				await waitFor(() => harness.fake.calls.some((call) => call[0] === "split-window"));
				assert.deepEqual(harness.fake.calls[0], [
					"list-windows",
					"-t",
					"%2",
					"-F",
					"#{window_id}",
				]);
				const splits = harness.fake.calls.filter((call) => call[0] === "split-window");
				assert.equal(splits.length, 1);
				const split = splits[0] ?? [];
				assert.equal(split[1], "-t");
				assert.equal(split[2], "@7");
				assert.equal(split[5], "40");
				assert.equal(split[11], "/work/project");
				assert.equal(
					split[12],
					buildWatchCommand({
						entryScript: cliPath,
						store,
						allSessions: false,
						exitWhenEmptySeconds: 600,
						color: true,
					}),
				);
				assert.deepEqual(harness.fake.calls.filter((call) => call[0] === "set-option"), [
					["set-option", "-p", "-t", "%17", "@pi_sidebar", "1"],
					["set-option", "-p", "-t", "%17", "synchronize-panes", "off"],
					["set-option", "-p", "-t", "%17", "@pi_sidebar_guard", sidebarGuardValue(40)],
				]);
				const code = await harness.finish();
				assert.equal(code, 0);
				assert.equal(harness.out.text(), "");
				assert.equal(harness.err.text(), "");
				assert.equal(existsSync(lockPath), false);
			},
		);
	});
});

test("a lock file in the store does not disturb watch rendering", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		const result = await runMain([
			"ensure-all",
			"--store",
			store,
			"--interval-ms",
			"50",
			"--exit-when-empty",
			"0.05",
		], {
			env: { TMUX: TMUX_ENV },
			run: () => "",
		});
		assert.equal(result.code, 0);
		writeFileSync(ensureAllLockPath(store, TMUX_SERVER), `${process.pid}\n`, "utf8");
		const watch = await runMain(["watch", "--once", "--store", store], { env: {} });
		assert.equal(watch.code, 0);
		assert.match(watch.stdout, /Pi agents · 1/);
	});
});

test("direct invocation runs ensure-all --current-session and exits 0 without a lock file", async (t) => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const guard = tmuxGuard(t);
		const result = spawnSync(
			process.execPath,
			[cliPath, "ensure-all", "--current-session", "--store", store],
			{
				encoding: "utf8",
				timeout: 15000,
				env: guard.env(),
			},
		);
		assert.equal(result.status, 0);
		assert.match(result.stderr, /sidebar:/);
		assert.equal(result.stdout, "");
		assert.equal(existsSync(store), false);
		assert.deepEqual(guard.attempts(), [], "ensure-all outside tmux must never invoke tmux");
		assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");
	});
});

test("ensure-all --session alone still targets list-windows -a and forwards --session to the pane watch command", { timeout: 5000 }, async () => {
	await withTempStore(async (root) => {
		const store = resolve(join(root, "store"));
		let created = false;
		const run = (args: string[]): string => {
			const command = args[0] ?? "";
			if (command === "list-windows") return "@3\n";
			if (command === "list-panes") return created ? "%1\t\n%2\t1\n" : "%1\t\n";
			if (command === "split-window") {
				created = true;
				return "%2\n";
			}
			return "";
		};
		await withEnsureAllLoop(
			["ensure-all", "--store", store, "--session", "--interval-ms", "50"],
			{ env: { TMUX: TMUX_ENV, TMUX_PANE: "%9" }, run, cwd: "/work" },
			async (harness) => {
				await waitFor(() => harness.fake.calls.some((call) => call[0] === "split-window"));
				assert.deepEqual(harness.fake.calls[0], ["list-windows", "-a", "-F", "#{window_id}"]);
				const split = harness.fake.calls.find((call) => call[0] === "split-window") ?? [];
				const watchCommand = split[12] ?? "";
				assert.equal(
					watchCommand,
					buildWatchCommand({
						entryScript: cliPath,
						store,
						allSessions: false,
						exitWhenEmptySeconds: 0,
						color: true,
					}),
				);
				assert.match(watchCommand, / --session /);
				assert.equal(watchCommand.includes("--all-sessions"), false);
				const code = await harness.finish();
				assert.equal(code, 0);
				assert.equal(harness.out.text(), "");
				assert.equal(harness.err.text(), "");
			},
		);
	});
});

test("buildEnsureAllCommand emits store/width/window-scope/display-scope/exit flags in order", () => {
	const store = "/tmp/store dir/it's";
	const command = buildEnsureAllCommand({
		node: "/usr/bin/node",
		entryScript: "/ext/x y/sidebar-cli.ts",
		store,
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	});
	const rawTokens = [
		"/usr/bin/node",
		"/ext/x y/sidebar-cli.ts",
		"ensure-all",
		"--store",
		store,
		"--width",
		"34",
		"--all-windows",
		"--all-sessions",
		"--exit-when-empty",
		"0",
	];
	assert.equal(command, rawTokens.map(shellQuote).join(" "));
	assert.ok(command.includes("--all-windows --all-sessions --exit-when-empty 0"));
	assert.equal(shellQuote(store), "'/tmp/store dir/it'\\''s'");
	assert.ok(command.includes(shellQuote(store)));

	const parsed = parseArgs(rawTokens.slice(2));
	assert.ok("options" in parsed);
	if ("options" in parsed) {
		assert.equal(parsed.options.width, 34);
		assert.equal(parsed.options.allSessions, true);
		assert.equal(parsed.options.windowScope, "all");
		assert.equal(parsed.options.exitWhenEmptySeconds, 0);
		assert.equal(parsed.options.store, resolve(store));
	}

	assert.equal(
		buildEnsureAllCommand({
			entryScript: "/e.ts",
			store: "/s",
			width: 20,
			allSessions: false,
			windowScope: "current",
			exitWhenEmptySeconds: 1.9,
		}),
		[
			process.execPath,
			"/e.ts",
			"ensure-all",
			"--store",
			"/s",
			"--width",
			"20",
			"--current-session",
			"--session",
			"--exit-when-empty",
			"1",
		].map(shellQuote).join(" "),
	);
	assert.match(
		buildEnsureAllCommand({
			entryScript: "/e.ts",
			store: "/s",
			width: 20,
			allSessions: true,
			exitWhenEmptySeconds: -3,
		}),
		/--exit-when-empty 0$/,
	);
});

test("buildEnsureAllCommand appends --renderer daemon only for the daemon renderer", () => {
	const base = {
		node: "/usr/bin/node",
		entryScript: "/ext/sidebar-cli.ts",
		store: "/tmp/store",
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 0,
	};
	const plain = buildEnsureAllCommand(base);
	assert.equal(buildEnsureAllCommand({ ...base, renderer: "local" }), plain);
	assert.equal(plain.includes("--renderer"), false);
	const daemon = buildEnsureAllCommand({ ...base, renderer: "daemon" });
	assert.equal(daemon, `${plain} --renderer daemon`);
	const parsed = parseArgs(daemon.split(" ").slice(2));
	assert.ok("options" in parsed);
	if ("options" in parsed) assert.equal(parsed.options.renderer, "daemon");
});

test("close-all kills only @pi_sidebar=1 panes listed with list-panes -a", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun((args) => {
			if (args[0] === "list-panes") return "%1\t\n%2\t1\n%3\t\n%4\t1\n";
			return "";
		});
		const result = await closeAll(fake.run, store, { TMUX: TMUX_ENV });
		assert.deepEqual(result.killed, ["%2", "%4"]);
		assert.equal(result.daemonStopped, false);
		assert.deepEqual(fake.calls, [
			["list-panes", "-a", "-F", "#{pane_id}\t#{@pi_sidebar}"],
			["kill-pane", "-t", "%2"],
			["kill-pane", "-t", "%4"],
		]);
	});
});

test("close-all tolerates empty or failing list-panes and a failing kill-pane", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");

		const empty = scriptedRun(() => "");
		const emptyResult = await closeAll(empty.run, store, {});
		assert.deepEqual(emptyResult, { killed: [], daemonStopped: false });
		assert.deepEqual(empty.calls, [["list-panes", "-a", "-F", "#{pane_id}\t#{@pi_sidebar}"]]);

		const failingCalls: string[][] = [];
		const failingResult = await closeAll((args) => {
			failingCalls.push(args.slice());
			if (args[0] === "list-panes") throw new Error("no server");
			return "";
		}, store, {});
		assert.deepEqual(failingResult.killed, []);
		assert.equal(failingCalls.filter((call) => call[0] === "kill-pane").length, 0);

		// Blank lines, tab-less lines and a whitespace marker are all ignored.
		const noisy = scriptedRun((args) => {
			if (args[0] === "list-panes") return "\n%0\n%1\t\n%2\t \n\n%3\t1\n";
			return "";
		});
		const noisyResult = await closeAll(noisy.run, store, {});
		assert.deepEqual(noisyResult.killed, ["%3"]);
		assert.deepEqual(noisy.calls.filter((call) => call[0] === "kill-pane"), [
			["kill-pane", "-t", "%3"],
		]);

		// A throwing kill-pane for one pane drops it from killed but kills the rest.
		const partialCalls: string[][] = [];
		const partial = await closeAll((args) => {
			partialCalls.push(args.slice());
			if (args[0] === "list-panes") return "%2\t1\n%4\t1\n";
			if (args[0] === "kill-pane" && args[2] === "%2") throw new Error("pane gone");
			return "";
		}, store, {});
		assert.deepEqual(partial.killed, ["%4"]);
		assert.equal(partialCalls.filter((call) => call[0] === "kill-pane").length, 2);
	});
});

test("close-all stops a live daemon pid from the lock file before killing panes and removes the lock", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		mkdirSync(store, { recursive: true });
		const lockPath = ensureAllLockPath(store, ensureAllServerId({ TMUX: TMUX_ENV }));
		writeFileSync(lockPath, "4242\n", "utf8");
		const events: string[] = [];
		const killedPids: number[] = [];
		let daemonAlive = true;
		const result = await closeAll((args) => {
			events.push(args[0] ?? "");
			if (args[0] === "list-panes") return "%2\t1\n";
			return "";
		}, store, { TMUX: TMUX_ENV }, {
			alive: () => daemonAlive,
			kill: (pid) => {
				killedPids.push(pid);
				daemonAlive = false;
				events.push("sigterm");
			},
			sleep: async () => {
				events.push("sleep");
			},
		});
		assert.deepEqual(killedPids, [4242]);
		assert.equal(result.daemonStopped, true);
		assert.deepEqual(result.killed, ["%2"]);
		assert.equal(existsSync(lockPath), false);
		const signalIndex = events.indexOf("sigterm");
		const listIndex = events.indexOf("list-panes");
		assert.ok(signalIndex >= 0 && listIndex > signalIndex, events.join(","));
	});
});

test("close-all waits out an unresponsive daemon and still removes the lock", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		mkdirSync(store, { recursive: true });
		const lockPath = ensureAllLockPath(store, "default");
		writeFileSync(lockPath, "4343\n", "utf8");
		const waits: number[] = [];
		let kills = 0;
		const result = await closeAll(() => "", store, {}, {
			alive: () => true,
			kill: () => {
				kills += 1;
			},
			sleep: async (ms) => {
				waits.push(ms);
			},
		});
		assert.equal(kills, 1);
		assert.equal(waits.length, CLOSE_ALL_WAIT_MS / CLOSE_ALL_POLL_MS);
		assert.equal(waits.every((ms) => ms === CLOSE_ALL_POLL_MS), true);
		assert.equal(result.daemonStopped, false);
		assert.equal(existsSync(lockPath), false);
	});
});

test("close-all removes a stale or malformed lock and never signals a dead pid", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		mkdirSync(store, { recursive: true });
		const lockPath = ensureAllLockPath(store, "default");

		writeFileSync(lockPath, `${DEAD_PID}\n`, "utf8");
		const killedPids: number[] = [];
		const stale = await closeAll(() => "", store, {}, {
			kill: (pid) => {
				killedPids.push(pid);
			},
		});
		assert.deepEqual(killedPids, []);
		assert.equal(stale.daemonStopped, false);
		assert.equal(existsSync(lockPath), false);

		for (const raw of ["", "0", "-5", "12.5", "abc"]) {
			writeFileSync(lockPath, raw, "utf8");
			const result = await closeAll(() => "", store, {}, {
				kill: (pid) => {
					killedPids.push(pid);
				},
			});
			assert.deepEqual(killedPids, [], JSON.stringify(raw));
			assert.equal(result.daemonStopped, false, JSON.stringify(raw));
			assert.equal(existsSync(lockPath), false, JSON.stringify(raw));
		}
	});
});

test("close-all signals a real short-lived child process", { timeout: 10000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		mkdirSync(store, { recursive: true });
		const lockPath = ensureAllLockPath(store, "default");
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
			stdio: "ignore",
		});
		try {
			await new Promise<void>((resolveReady) => {
				child.once("spawn", () => resolveReady());
			});
			assert.ok(typeof child.pid === "number");
			writeFileSync(lockPath, `${String(child.pid)}\n`, "utf8");
			const exited = new Promise<string | null>((resolveExit) => {
				child.once("exit", (_code, signal) => resolveExit(signal));
			});
			const result = await closeAll(() => "", store, {});
			assert.equal(result.daemonStopped, true);
			assert.equal(existsSync(lockPath), false);
			assert.equal(await exited, "SIGTERM");
		} finally {
			try {
				child.kill("SIGKILL");
			} catch {
				// Already exited.
			}
		}
	});
});

test("reload-all kills panes before spawning the daemon with a quoted ensure-all command", async () => {
	await withTempStore(async (dir) => {
		const store = resolve(join(dir, "store dir", "it's"));
		const fake = scriptedRun((args) => {
			if (args[0] === "list-panes") return "%2\t1\n%3\t\n";
			return "";
		});
		const result = await reloadAll({
			store,
			width: 34,
			allSessions: true,
			exitWhenEmptySeconds: 0,
		}, fake.run, "/work", { TMUX: TMUX_ENV });
		const expectedCommand = [
			process.execPath,
			cliPath,
			"ensure-all",
			"--store",
			store,
			"--width",
			"34",
			"--all-windows",
			"--all-sessions",
			"--exit-when-empty",
			"0",
		].map(shellQuote).join(" ");
		assert.equal(result.command, expectedCommand);
		assert.deepEqual(fake.calls.at(-1), ["run-shell", "-b", expectedCommand]);
		const killIndex = fake.calls.findIndex((call) => call[0] === "kill-pane");
		const runShellIndex = fake.calls.findIndex((call) => call[0] === "run-shell");
		assert.ok(killIndex >= 0 && runShellIndex > killIndex, fake.calls.map((call) => call[0]).join(","));
		assert.equal(result.started, true);
		assert.deepEqual(result.killed, ["%2"]);
		assert.equal(result.daemonStopped, false);
	});
});

test("reload-all forwards --session when allSessions is false and --current-session when window scope is current", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store dir");
		const fake = scriptedRun(() => "");
		const sessionReload = await reloadAll({
			store,
			width: 30,
			allSessions: false,
			exitWhenEmptySeconds: 60,
		}, fake.run, "/work", {});
		assert.ok(sessionReload.command.includes("--all-windows --session "));
		assert.equal(sessionReload.command.includes("--all-sessions"), false);
		assert.ok(sessionReload.command.includes(shellQuote(store)));
		assert.ok(sessionReload.command.includes("--exit-when-empty 60"));

		const currentReload = await reloadAll({
			store,
			width: 30,
			allSessions: true,
			windowScope: "current",
			exitWhenEmptySeconds: 0,
		}, fake.run, "/work", {});
		assert.ok(currentReload.command.includes("--current-session --all-sessions"));

		const parsed = parseArgs([
			"ensure-all",
			"--store",
			store,
			"--width",
			"30",
			"--all-windows",
			"--session",
			"--exit-when-empty",
			"60",
		]);
		assert.ok("options" in parsed);
		if ("options" in parsed) {
			assert.equal(parsed.options.allSessions, false);
			assert.equal(parsed.options.windowScope, "all");
			assert.equal(parsed.options.exitWhenEmptySeconds, 60);
		}
	});
});

test("reload-all reports started false when run-shell fails but still closes panes", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const calls: string[][] = [];
		const result = await reloadAll({
			store,
			width: 34,
			allSessions: true,
			exitWhenEmptySeconds: 0,
		}, (args) => {
			calls.push(args.slice());
			if (args[0] === "list-panes") return "%2\t1\n";
			if (args[0] === "run-shell") throw new Error("tmux run-shell failed");
			return "";
		}, "/work", {});
		assert.equal(result.started, false);
		assert.deepEqual(result.killed, ["%2"]);
		assert.ok(calls.some((call) => call[0] === "kill-pane"));
		assert.ok(calls.some((call) => call[0] === "run-shell"));
	});
});

test("close-all and reload-all exit 0 with empty output and no tmux server", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const failingRun = (): string => {
			throw new Error("no tmux");
		};

		const closeResult = await runMain(["close-all", "--store", store], {
			env: {},
			run: failingRun,
		});
		assert.deepEqual(closeResult, { code: 0, stdout: "", stderr: "" });

		const reloadResult = await runMain([
			"reload-all",
			"--store",
			store,
			"--width",
			"34",
			"--all-windows",
			"--all-sessions",
			"--exit-when-empty",
			"0",
		], { env: {}, run: failingRun });
		assert.deepEqual(reloadResult, { code: 0, stdout: "", stderr: "" });
		assert.equal(existsSync(store), false);

		const unknownOption = await runMain(["close-all", "--nope"], { env: {} });
		assert.equal(unknownOption.code, 2);
		assert.match(unknownOption.stderr, /unknown option: --nope/);
		assert.match(unknownOption.stderr, /Usage:/);

		const unknownCommand = await runMain(["kill-all"], { env: {} });
		assert.equal(unknownCommand.code, 2);
		assert.match(unknownCommand.stderr, /unknown command: kill-all/);
	});
});

test("direct invocation runs close-all and reload-all and exits 0 without tmux", { timeout: 20000 }, async (t) => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const guard = tmuxGuard(t);
		const invocations = [
			["close-all", "--store", store],
			[
				"reload-all",
				"--store",
				store,
				"--width",
				"34",
				"--all-windows",
				"--all-sessions",
				"--exit-when-empty",
				"0",
			],
		];
		for (const argv of invocations) {
			const before = guard.attempts().length;
			const result = spawnSync(process.execPath, [cliPath, ...argv], {
				encoding: "utf8",
				timeout: 10000,
				env: guard.env(),
			});
			assert.equal(result.status, 0, argv.join(" "));
			assert.equal(result.stdout, "", argv.join(" "));
			assert.equal(result.stderr, "", argv.join(" "));
			// The child may only probe tmux; every attempt dies on the 127-exit shim.
			const attempts = guard.attempts().slice(before);
			assert.equal(attempts.length, argv[0] === "close-all" ? 1 : 2, attempts.join(" | "));
			assert.equal(attempts[0]?.startsWith("list-panes -a "), true, attempts[0]);
			if (argv[0] === "reload-all") {
				assert.equal(attempts[1]?.startsWith("run-shell -b "), true, attempts[1]);
			}
		}
		assert.equal(existsSync(store), false);
		assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");
	});
});

test("tmux guard: refuseTmux records and throws, and a guarded child can never run real tmux", (t) => {
	// Tripwire runner: records the argv then refuses. Splice so afterEach stays green.
	assert.throws(() => refuseTmux(["list-panes", "-a"]), /refusing to run tmux/);
	assert.deepEqual(tmuxAttempts.splice(0), [["list-panes", "-a"]]);

	const guard = tmuxGuard(t);
	const probe = spawnSync("tmux", ["list-panes", "-a"], { encoding: "utf8", env: guard.env() });
	assert.equal(probe.status, 127, "the only tmux on PATH must be the 127-exit shim");
	assert.deepEqual(guard.attempts(), ["list-panes -a"]);

	// Even an environment that looks like a developer shell inside tmux still hits the shim.
	const hostile = spawnSync("tmux", ["list-panes", "-a"], {
		encoding: "utf8",
		env: { ...guard.env(), TMUX: TMUX_ENV, TMUX_PANE: "%1" },
	});
	assert.equal(hostile.status, 127, "TMUX in the env must not bypass the shim");
	assert.deepEqual(guard.attempts(), ["list-panes -a", "list-panes -a"]);

	// The shim never starts a server: the private socket dir stays empty.
	assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");

	// The file-level guard removed the developer's live-server variables.
	assert.equal(process.env.TMUX, undefined);
	assert.equal(process.env.TMUX_PANE, undefined);
});
