import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after, afterEach, before } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
	buildWatchCommand,
	closeAll,
	daemonCodeCurrent,
	daemonStatusLine,
	ensureAllServerId,
	ensureAllTick,
	ensurePainterBinary,
	main,
	parseArgs,
	shellQuote,
	shouldSpawnDaemon,
} from "./sidebar-cli.ts";
import type { CliIO, CliStdin } from "./sidebar-cli.ts";
import {
	SIDEBAR_PROTO,
	acquireDaemonLock,
	decodeMessages,
	encodeMessage,
	readDaemonLockFingerprint,
	readLiveDaemonLockPid,
	sidebarCodeFingerprint,
	sidebarDaemonLockPath,
	sidebarDaemonSocketPath,
} from "./sidebar-protocol.ts";
import type { SidebarDaemonFrame, SidebarDaemonMessage } from "./sidebar-protocol.ts";
import { createSidebarUiState, sidebarUiStatePath } from "./sidebar-state.ts";

const cliPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
const TMUX_ENV = "/tmp/pi-panel-cli-daemon-tmux,7,0";
const TMUX_SERVER = "/tmp/pi-panel-cli-daemon-tmux,7";
const DEAD_PID = 2147483647;
const FRAME_MARKER = "\x1b[H";
const ROW_TAIL = "\x1b[0m\x1b[K";

// Test isolation: no test in this file may reach the real tmux binary, the live tmux
// server, the user's runtime dir or the shipped pi-status animation config.
const savedEnv: Record<string, string | undefined> = {};
const ENV_KEYS = ["TMUX", "TMUX_PANE", "TMUX_TMPDIR", "XDG_RUNTIME_DIR", "PI_STATUS_TEST_EXT_CONFIG", "PI_CODING_AGENT_DIR"];
let moduleRoot = "";
let sharedRuntime = "";
const children: ChildProcess[] = [];

before(() => {
	for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
	moduleRoot = mkdtempSync(join(tmpdir(), "pi-panel-cli-daemon-"));
	sharedRuntime = join(moduleRoot, "runtime");
	mkdirSync(sharedRuntime, { recursive: true });
	delete process.env.TMUX;
	delete process.env.TMUX_PANE;
	process.env.TMUX_TMPDIR = join(moduleRoot, "tmux-tmp");
	mkdirSync(process.env.TMUX_TMPDIR, { recursive: true });
	process.env.XDG_RUNTIME_DIR = sharedRuntime;
	process.env.PI_STATUS_TEST_EXT_CONFIG = join(tmpdir(), "pi-panel-no-extension-config.json");
	process.env.PI_CODING_AGENT_DIR = join(tmpdir(), "pi-panel-no-agent-dir");
});

after(() => {
	for (const child of children) {
		try {
			child.kill("SIGKILL");
		} catch {
			// already gone
		}
	}
	for (const key of ENV_KEYS) {
		const value = savedEnv[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	rmSync(moduleRoot, { recursive: true, force: true });
});

afterEach(() => {
	assert.deepEqual(tmuxAttempts.splice(0), [], "a test reached the default tmux runner");
});

const tmuxAttempts: string[][] = [];
const refuseTmux = (args: string[]): string => {
	tmuxAttempts.push(args.slice());
	throw new Error(`refusing to run tmux: ${args.join(" ")}`);
};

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
	return { stream, text: () => buffer };
}

interface FakeStdin {
	stdin: CliStdin;
	emit: (chunk: Buffer | string) => void;
}

function fakeStdin(): FakeStdin {
	const listeners: Array<(chunk: Buffer | string) => void> = [];
	const stdin: CliStdin = {
		on(event: string, listener: (chunk: Buffer | string) => void): void {
			if (event !== "data") return;
			listeners.push(listener);
		},
		off(event: string, listener: (chunk: Buffer | string) => void): void {
			if (event !== "data") return;
			const index = listeners.indexOf(listener);
			if (index >= 0) listeners.splice(index, 1);
		},
		setRawMode(): void {},
	};
	return {
		stdin,
		emit: (chunk: Buffer | string) => {
			for (const listener of listeners.slice()) listener(chunk);
		},
	};
}

function waitFor(predicate: () => boolean, timeoutMs = 3000, what = "condition"): Promise<void> {
	return new Promise((resolveWait, rejectWait) => {
		const started = Date.now();
		const check = () => {
			if (predicate()) {
				resolveWait();
				return;
			}
			if (Date.now() - started >= timeoutMs) {
				rejectWait(new Error(`timed out waiting for ${what}`));
				return;
			}
			setTimeout(check, 5);
		};
		check();
	});
}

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

function frameScreens(output: string): string[][] {
	const screens: string[][] = [];
	let screen: string[] = [];
	for (const raw of output.split(FRAME_MARKER).slice(1)) {
		const chunk = raw.replace(/\x1b\[\?[0-9;]*[a-zA-Z]/g, "");
		if (!/\x1b\[\d+;1H/.test(chunk)) continue;
		screen = applyPaint(screen, chunk);
		screens.push(screen);
	}
	return screens;
}

function latestFrame(out: { text: () => string }): string[] {
	const screens = frameScreens(out.text());
	const screen = screens[screens.length - 1] ?? [];
	let end = screen.length;
	while (end > 0 && screen[end - 1] === "") end -= 1;
	return screen.slice(0, end);
}

function trimTrailingEmpty(lines: string[]): string[] {
	const copy = lines.slice();
	while (copy.length > 0 && copy[copy.length - 1] === "") copy.pop();
	return copy;
}

async function withTempStore(run: (dir: string) => Promise<void> | void): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "pi-panel-cli-daemon-test-"));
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

function baseRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		version: 1,
		pid: process.pid,
		sessionId: "s-cli-daemon",
		state: "idle",
		updatedAt: Date.now(),
		title: "daemon record",
		cwd: "/work/proj",
		card: { width: 40, lines: ["row-one", "row-two"] },
		...overrides,
	};
}

/** A record with one idle subagent: renders a toggle hit row ("Subagents · 1"). */
function subagentRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return baseRecord({
		title: "daemon toggle target",
		tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
		subagents: [
			{
				id: "sub-1",
				type: "explore",
				description: "look around",
				status: "idle",
				depth: 1,
				startedAt: 1000,
				durationMs: 0,
			},
		],
		...overrides,
	});
}

async function runCli(
	argv: string[],
	io: CliIO = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	const out = capture();
	const err = capture();
	const code = await main(argv, {
		...io,
		run: io.run ?? refuseTmux,
		stdout: out.stream,
		stderr: err.stream,
	});
	return { code, stdout: out.text(), stderr: err.text() };
}

function scriptedRun(responder: (args: string[]) => string): {
	calls: string[][];
	run: (args: string[]) => string;
} {
	const calls: string[][] = [];
	return {
		calls,
		run: (args: string[]) => {
			calls.push(args.slice());
			return responder(args);
		},
	};
}

/** Fake tmux for daemon-mode flows: one window @3 whose active pane is %5. */
function daemonTmux(): { calls: string[][]; run: (args: string[]) => string } {
	return scriptedRun((args) => {
		const command = args[0] ?? "";
		if (command === "list-panes") {
			if (args.includes("-a")) return "@3\t%5\t1\n";
			return "%5\n";
		}
		if (command === "display-message") {
			if (args.includes("#{window_id}")) return "@3\n";
			if (args.includes("#{session_id}")) return "$1\n";
			if (args.includes("#{pane_width}")) return "80\n";
			if (args.includes("#{pane_height}")) return "50\n";
			return "";
		}
		return "";
	});
}

interface RawClient {
	frames: SidebarDaemonFrame[];
	messages: SidebarDaemonMessage[];
	close: () => void;
}

function rawClient(socketPath: string, hello: Record<string, unknown>): RawClient {
	const socket: Socket = connect({ path: socketPath });
	const frames: SidebarDaemonFrame[] = [];
	const messages: SidebarDaemonMessage[] = [];
	let buffer = "";
	socket.setEncoding("utf8");
	socket.on("error", () => {});
	socket.on("data", (chunk: string) => {
		const decoded = decodeMessages<SidebarDaemonMessage>(buffer + chunk);
		buffer = decoded.rest;
		for (const message of decoded.messages) {
			messages.push(message);
			if (message.t === "frame") frames.push(message);
		}
	});
	socket.on("connect", () => {
		socket.write(encodeMessage(hello as never));
	});
	return { frames, messages, close: () => socket.destroy() };
}

function spawnSleep(seconds: string): ChildProcess {
	const child = spawn("sleep", [seconds], { stdio: "ignore" });
	children.push(child);
	assert.ok(typeof child.pid === "number" && child.pid > 0, "spawned sleep pid");
	return child;
}

// ---------------------------------------------------------------------------
// go painter build helper
// ---------------------------------------------------------------------------

test("ensurePainterBinary builds once, caches, executes, and retries failures after 30s", { timeout: 60000 }, async () => {
	await withTempStore(async (dir) => {
		const runtime = join(dir, "run");
		mkdirSync(runtime, { recursive: true });
		const env = { XDG_RUNTIME_DIR: runtime };
		// sidebarRuntimeDir() appends "pi-panel" to an XDG_RUNTIME_DIR.
		const target = join(runtime, "pi-panel", "sidebar-painter");
		const source = join(dir, "fake-painter.go");
		writeFileSync(
			source,
			'package main\n\nimport "fmt"\n\nfunc main() { fmt.Println("fake-painter ok") }\n',
			"utf8",
		);
		let clock = 1_000_000;
		const now = () => clock;

		const binary = ensurePainterBinary(env, now, source);
		assert.equal(binary, target);
		assert.ok(existsSync(target));
		assert.ok((statSync(target).mode & 0o111) !== 0, "binary must be executable");
		const ran = spawnSync(target, [], { encoding: "utf8" });
		assert.equal(ran.status, 0);
		assert.match(ran.stdout, /fake-painter ok/);

		// Up-to-date target: no compile at all.
		let spawns = 0;
		const countingSpawn = ((...args: Parameters<typeof spawnSync>) => {
			spawns += 1;
			return spawnSync(...args);
		}) as typeof spawnSync;
		assert.equal(ensurePainterBinary(env, now, source, countingSpawn), target);
		assert.equal(spawns, 0, "an up-to-date target must not recompile");

		// Missing source: null, no spawn.
		assert.equal(ensurePainterBinary(env, now, join(dir, "missing.go"), countingSpawn), null);
		assert.equal(spawns, 0);

		// Broken source: build fails → null, cached for 30s, then retried.
		const badSource = join(dir, "bad-painter.go");
		writeFileSync(badSource, "package main\n\nfunc main() { this is not go }\n", "utf8");
		let badSpawns = 0;
		const badSpawn = ((...args: Parameters<typeof spawnSync>) => {
			badSpawns += 1;
			return spawnSync(...args);
		}) as typeof spawnSync;
		assert.equal(ensurePainterBinary(env, now, badSource, badSpawn), null);
		assert.equal(badSpawns, 1);
		clock += 29_000;
		assert.equal(ensurePainterBinary(env, now, badSource, badSpawn), null);
		assert.equal(badSpawns, 1, "a failed build must be cached for 30s");
		clock += 2_000;
		assert.equal(ensurePainterBinary(env, now, badSource, badSpawn), null);
		assert.equal(badSpawns, 2, "a failed build must be retried after 30s");
	});
});

// ---------------------------------------------------------------------------
// ensure-all: painter command + daemon supervision
// ---------------------------------------------------------------------------

test("ensureAllTick with renderer daemon splits the painter command and falls back to the daemon watch command", () => {
	const store = "/tmp/store dir";
	const env = { TMUX: TMUX_ENV, XDG_RUNTIME_DIR: sharedRuntime };
	const responder = (args: string[]): string => {
		const command = args[0] ?? "";
		if (command === "list-windows") return "@1\n@2\n";
		if (command === "list-panes") return args[2] === "@1" ? "%1\t\n" : "%2\t\n";
		if (command === "split-window") return args[2] === "@1" ? "%10\n" : "%11\n";
		return "";
	};
	const fake = scriptedRun(responder);
	let painterRequests = 0;
	const result = ensureAllTick({
		env,
		store,
		width: 34,
		allSessions: false,
		exitWhenEmptySeconds: 60,
		renderer: "daemon",
		resolvePainter: () => {
			painterRequests += 1;
			return "/rt/sidebar-painter";
		},
	}, fake.run, "/work");
	assert.equal(painterRequests, 1);
	assert.deepEqual(result.created, ["%10", "%11"]);
	const socketPath = sidebarDaemonSocketPath(store, TMUX_SERVER, env);
	const splits = fake.calls.filter((call) => call[0] === "split-window");
	assert.equal(splits.length, 2);
	assert.equal(
		splits[0]?.[12],
		[
			"/rt/sidebar-painter",
			"--socket",
			socketPath,
			"--window",
			"@1",
			"--session",
			"--color",
			"--exit-when-empty",
			"60",
		].map(shellQuote).join(" "),
	);
	assert.equal(
		splits[1]?.[12],
		[
			"/rt/sidebar-painter",
			"--socket",
			socketPath,
			"--window",
			"@2",
			"--session",
			"--color",
			"--exit-when-empty",
			"60",
		].map(shellQuote).join(" "),
	);

	// Painter unavailable (no go / build failure): plain node watch with the daemon flag.
	const fallbackFake = scriptedRun(responder);
	ensureAllTick({
		env,
		store,
		width: 34,
		allSessions: false,
		exitWhenEmptySeconds: 60,
		renderer: "daemon",
		resolvePainter: () => null,
	}, fallbackFake.run, "/work");
	const fallbackSplit = fallbackFake.calls.find((call) => call[0] === "split-window");
	assert.equal(
		fallbackSplit?.[12],
		buildWatchCommand({
			entryScript: cliPath,
			store,
			allSessions: false,
			exitWhenEmptySeconds: 60,
			color: true,
			renderer: "daemon",
		}),
	);
});

test("ensure-all --renderer daemon spawns the daemon when the lock is dead, throttled to once per 2s", { timeout: 30000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const env = { TMUX: TMUX_ENV, TMUX_PANE: "%2", XDG_RUNTIME_DIR: sharedRuntime };
		assert.equal(shouldSpawnDaemon(store, env), true);
		const spawned: string[][] = [];
		const out = capture();
		const err = capture();
		const fake = scriptedRun((args) => (args[0] === "list-windows" ? "@1\n" : args[0] === "list-panes" ? "%1\t1\n" : ""));
		const promise = main(
			["ensure-all", "--store", store, "--renderer", "daemon", "--interval-ms", "30"],
			{
				env,
				run: fake.run,
				stdout: out.stream,
				stderr: err.stream,
				spawnDaemon: (argv) => spawned.push(argv),
			},
		);
		try {
			await waitFor(() => spawned.length === 1, 5000, "daemon spawn");
			await delay(200);
			assert.equal(spawned.length, 1, "supervision must be throttled to once per 2s");
			assert.deepEqual(spawned[0], [cliPath, "daemon", "--store", store, "--renderer", "daemon"]);
		} finally {
			process.emit("SIGINT");
			assert.equal(await promise, 0);
		}
	});
});

test("ensure-all --renderer daemon skips spawning when a live daemon holds the lock", { timeout: 30000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const env = { TMUX: TMUX_ENV, TMUX_PANE: "%2", XDG_RUNTIME_DIR: sharedRuntime };
		mkdirSync(store, { recursive: true });
		const lock = acquireDaemonLock(store, ensureAllServerId(env));
		assert.ok(lock !== null, "test must own the daemon lock");
		if (lock === null) return;
		try {
			assert.equal(shouldSpawnDaemon(store, env), false);
			const spawned: string[][] = [];
			const fake = scriptedRun((args) => (args[0] === "list-windows" ? "@1\n" : args[0] === "list-panes" ? "%1\t1\n" : ""));
			const promise = main(
				["ensure-all", "--store", store, "--renderer", "daemon", "--interval-ms", "30"],
				{
					env,
					run: fake.run,
					stdout: capture().stream,
					stderr: capture().stream,
					spawnDaemon: (argv) => spawned.push(argv),
				},
			);
			try {
				await delay(300);
				assert.deepEqual(spawned, [], "a live daemon lock must suppress spawning");
			} finally {
				process.emit("SIGINT");
				assert.equal(await promise, 0);
			}
		} finally {
			lock.release();
		}
	});
});

// ---------------------------------------------------------------------------
// daemon code-fingerprint supervision (restart a daemon running stale code)
// ---------------------------------------------------------------------------

/** `DAEMON_SUPERVISE_INTERVAL_MS` in sidebar-cli.ts: past this, a supervision tick runs. */
const SUPERVISE_THROTTLE_MS = 2000;

/** Runs one ensure-all supervisor with stub spawn/signal seams (no real daemon is touched). */
async function withEnsureAllStubs(
	store: string,
	env: NodeJS.ProcessEnv,
	run: (spawned: string[][], signalled: number[]) => Promise<void>,
): Promise<void> {
	const spawned: string[][] = [];
	const signalled: number[] = [];
	const fake = scriptedRun((args) => (args[0] === "list-windows" ? "@1\n" : args[0] === "list-panes" ? "%1\t1\n" : ""));
	const promise = main(
		["ensure-all", "--store", store, "--renderer", "daemon", "--interval-ms", "30"],
		{
			env,
			run: fake.run,
			stdout: capture().stream,
			stderr: capture().stream,
			spawnDaemon: (argv) => spawned.push(argv),
			signalDaemon: (pid) => signalled.push(pid),
		},
	);
	try {
		await run(spawned, signalled);
	} finally {
		process.emit("SIGINT");
		assert.equal(await promise, 0);
	}
}

test("ensure-all restarts a live daemon once when its code fingerprint is stale", { timeout: 30000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const env = { TMUX: TMUX_ENV, TMUX_PANE: "%2", XDG_RUNTIME_DIR: sharedRuntime };
		mkdirSync(store, { recursive: true });
		const child = spawnSleep("30");
		assert.ok(typeof child.pid === "number");
		writeFileSync(
			sidebarDaemonLockPath(store, TMUX_SERVER),
			`${String(child.pid)}\n0000000000000000\n`,
			"utf8",
		);
		assert.equal(daemonCodeCurrent(store, TMUX_SERVER), false);
		assert.equal(shouldSpawnDaemon(store, env), true, "a stale daemon must be replaced");

		await withEnsureAllStubs(store, env, async (spawned, signalled) => {
			await waitFor(() => spawned.length === 1, 5000, "restart spawn");
			// The old daemon is stopped first, then its replacement is spawned.
			assert.deepEqual(signalled, [child.pid], "the stale daemon pid is signalled exactly once");
			assert.deepEqual(spawned[0], [cliPath, "daemon", "--store", store, "--renderer", "daemon"]);
			// Same stale fingerprint + a daemon that never dies: no per-tick storm.
			// The supervision throttle is 2 s, so waiting past it guarantees at least
			// one MORE supervision tick ran — only the fingerprint-restart memory
			// keeps it from killing and respawning again.
			await delay(SUPERVISE_THROTTLE_MS + 400);
			assert.deepEqual(signalled, [child.pid], "the same stale fingerprint is acted on once");
			assert.equal(spawned.length, 1, "a stuck stale daemon must not respawn every tick");
		});
	});
});

test("ensure-all upgrades a legacy daemon whose lock carries no fingerprint, once", { timeout: 30000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const env = { TMUX: TMUX_ENV, TMUX_PANE: "%2", XDG_RUNTIME_DIR: sharedRuntime };
		mkdirSync(store, { recursive: true });
		const child = spawnSleep("30");
		assert.ok(typeof child.pid === "number");
		// A pid-only lock is what a daemon older than the fingerprint writes.
		writeFileSync(sidebarDaemonLockPath(store, TMUX_SERVER), `${String(child.pid)}\n`, "utf8");
		assert.equal(readLiveDaemonLockPid(store, TMUX_SERVER), child.pid, "the legacy lock still reads");
		assert.equal(readDaemonLockFingerprint(store, TMUX_SERVER), null);
		assert.equal(shouldSpawnDaemon(store, env), true, "a fingerprint-less lock is stale");

		await withEnsureAllStubs(store, env, async (spawned, signalled) => {
			await waitFor(() => spawned.length === 1, 5000, "legacy upgrade spawn");
			assert.deepEqual(signalled, [child.pid]);
			// Outlast the 2 s supervision throttle: a second tick must not upgrade again.
			await delay(SUPERVISE_THROTTLE_MS + 400);
			assert.equal(spawned.length, 1, "the upgrade happens once, not every tick");
			assert.deepEqual(signalled, [child.pid]);
		});
	});
});

test("ensure-all leaves a daemon running the current code alone", { timeout: 30000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const env = { TMUX: TMUX_ENV, TMUX_PANE: "%2", XDG_RUNTIME_DIR: sharedRuntime };
		mkdirSync(store, { recursive: true });
		const lock = acquireDaemonLock(store, ensureAllServerId(env));
		assert.ok(lock !== null, "test must own the daemon lock");
		if (lock === null) return;
		try {
			assert.equal(daemonCodeCurrent(store, TMUX_SERVER), true, "the lock records the current code");
			assert.equal(shouldSpawnDaemon(store, env), false);
			await withEnsureAllStubs(store, env, async (spawned, signalled) => {
				await delay(300);
				assert.deepEqual(spawned, [], "a current daemon is never respawned");
				assert.deepEqual(signalled, [], "a current daemon is never killed");
			});
		} finally {
			lock.release();
		}
	});
});

test("the daemon lock keeps the pid on line 1 and the code fingerprint on line 2", { timeout: 10000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const lock = acquireDaemonLock(store, TMUX_SERVER);
		assert.ok(lock !== null);
		if (lock === null) return;
		try {
			const lines = readFileSync(lock.path, "utf8").split("\n");
			assert.equal(lines[0], String(process.pid), "line 1 stays a bare pid for older readers");
			assert.equal(lines[1], sidebarCodeFingerprint());
			assert.equal(readLiveDaemonLockPid(store, TMUX_SERVER), process.pid);
			assert.equal(readDaemonLockFingerprint(store, TMUX_SERVER), sidebarCodeFingerprint());
		} finally {
			lock.release();
		}
		assert.equal(readDaemonLockFingerprint(store, TMUX_SERVER), null);
	});
});

// ---------------------------------------------------------------------------
// status command
// ---------------------------------------------------------------------------

test("status prints one line with lock pid, socket path and shared state", { timeout: 10000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const env = { TMUX: TMUX_ENV, XDG_RUNTIME_DIR: sharedRuntime };
		const socketPath = sidebarDaemonSocketPath(store, TMUX_SERVER, env);

		const empty = await runCli(["status", "--store", store], { env });
		assert.equal(empty.code, 0);
		assert.equal(empty.stderr, "");
		assert.equal(
			empty.stdout,
			`daemon pid=- alive=no socket=${socketPath} state.rev=0 collapsed=0 code=-\n`,
		);
		assert.equal(existsSync(store), false, "status must not create the store dir");

		// Dead pid in the lock file reads as no daemon.
		mkdirSync(store, { recursive: true });
		writeFileSync(sidebarDaemonLockPath(store, TMUX_SERVER), `${DEAD_PID}\n`, "utf8");
		writeFileSync(sidebarUiStatePath(store), JSON.stringify({ rev: 3, collapsed: ["b", "a"] }), "utf8");
		const dead = await runCli(["status", "--store", store], { env });
		assert.equal(dead.code, 0);
		assert.equal(
			dead.stdout,
			`daemon pid=- alive=no socket=${socketPath} state.rev=3 collapsed=2 code=-\n`,
		);

		// Live pid in a legacy (pid-only) lock reads as a live daemon whose code is
		// stale: it cannot prove it was built from the current modules, so the next
		// ensure-all tick restarts it once.
		const child = spawnSleep("30");
		writeFileSync(sidebarDaemonLockPath(store, TMUX_SERVER), `${String(child.pid)}\n`, "utf8");
		const live = await runCli(["status", "--store", store], { env });
		assert.equal(live.code, 0);
		assert.equal(
			live.stdout,
			`daemon pid=${String(child.pid)} alive=yes socket=${socketPath} state.rev=3 collapsed=2 code=stale\n`,
		);
		assert.equal(daemonStatusLine(store, env), live.stdout.trimEnd());

		// A lock carrying the current code fingerprint reads as `ok`.
		writeFileSync(
			sidebarDaemonLockPath(store, TMUX_SERVER),
			`${String(child.pid)}\n${sidebarCodeFingerprint()}\n`,
			"utf8",
		);
		const current = await runCli(["status", "--store", store], { env });
		assert.equal(current.code, 0);
		assert.equal(
			current.stdout,
			`daemon pid=${String(child.pid)} alive=yes socket=${socketPath} state.rev=3 collapsed=2 code=ok\n`,
		);
		assert.equal(daemonCodeCurrent(store, TMUX_SERVER), true);
		// A different fingerprint (the daemon was started from other code) is stale.
		writeFileSync(
			sidebarDaemonLockPath(store, TMUX_SERVER),
			`${String(child.pid)}\n0000000000000000\n`,
			"utf8",
		);
		assert.equal(daemonCodeCurrent(store, TMUX_SERVER), false);
		assert.equal(shouldSpawnDaemon(store, env), true);
	});
});

// ---------------------------------------------------------------------------
// close-all: renderer daemon shutdown
// ---------------------------------------------------------------------------

test("close-all SIGTERMs a live renderer daemon from its lock file and unlinks the socket", { timeout: 10000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const runtime = join(dir, "run");
		mkdirSync(store, { recursive: true });
		mkdirSync(runtime, { recursive: true });
		const env = { TMUX: TMUX_ENV, XDG_RUNTIME_DIR: runtime };
		const socketPath = sidebarDaemonSocketPath(store, TMUX_SERVER, env);
		mkdirSync(dirname(socketPath), { recursive: true });
		writeFileSync(socketPath, "stale-socket-placeholder", "utf8");
		const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
			stdio: "ignore",
		});
		try {
			await new Promise<void>((resolveReady) => {
				child.once("spawn", () => resolveReady());
			});
			assert.ok(typeof child.pid === "number");
			writeFileSync(sidebarDaemonLockPath(store, TMUX_SERVER), `${String(child.pid)}\n`, "utf8");
			const exited = new Promise<string | null>((resolveExit) => {
				child.once("exit", (_code, signal) => resolveExit(signal));
			});
			const fake = scriptedRun(() => "");
			const result = await closeAll(fake.run, store, env);
			assert.equal(result.daemonStopped, true);
			assert.deepEqual(result.killed, []);
			assert.equal(await exited, "SIGTERM");
			assert.equal(existsSync(socketPath), false, "socket path must be unlinked");
			assert.equal(readLiveDaemonLockPid(store, TMUX_SERVER), null);
		} finally {
			try {
				child.kill("SIGKILL");
			} catch {
				// already exited
			}
		}
	});
});

// ---------------------------------------------------------------------------
// legacy (local renderer) watch: shared collapsed state via sidebar-ui.json
// ---------------------------------------------------------------------------

test("legacy watch switches share the collapsed state through sidebar-ui.json", { timeout: 15000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, subagentRecord());
		const stdinA = fakeStdin();
		const stdinB = fakeStdin();
		const outA = capture();
		const outB = capture();
		const argvBase = ["watch", "--store", store, "--no-color", "--interval-ms", "50"];
		const promiseA = main(argvBase, {
			env: {},
			run: refuseTmux,
			stdin: stdinA.stdin,
			stdout: outA.stream,
			stderr: capture().stream,
		});
		const promiseB = main(argvBase, {
			env: {},
			run: refuseTmux,
			stdin: stdinB.stdin,
			stdout: outB.stream,
			stderr: capture().stream,
		});
		try {
			await waitFor(() => outA.text().includes(FRAME_MARKER), 3000, "watch A first frame");
			await waitFor(() => outB.text().includes(FRAME_MARKER), 3000, "watch B first frame");
			const first = latestFrame(outA);
			const toggleRow = first.findIndex((line) => line.includes("Subagents · 1"));
			assert.ok(toggleRow > 0);
			assert.ok((first[toggleRow] ?? "").includes("▾"));
			assert.ok((first[toggleRow + 1] ?? "").includes("look around"));
			assert.deepEqual(latestFrame(outB), first, "both watches start from the same (empty) state");

			// Toggle in watch A: writes sidebar-ui.json; watch B picks it up via subscribe.
			stdinA.emit(`\x1b[<0;5;${toggleRow + 1}M`);
			await waitFor(() => (latestFrame(outA)[toggleRow] ?? "").includes("▸"), 3000, "A collapsed");
			const handle = createSidebarUiState(store);
			const stateAfterFirst = handle.read();
			handle.close();
			assert.deepEqual(stateAfterFirst.collapsed, ["s-cli-daemon"]);
			assert.equal(stateAfterFirst.rev, 1);
			assert.ok(readFileSync(sidebarUiStatePath(store), "utf8").includes("s-cli-daemon"));

			await waitFor(() => (latestFrame(outB)[toggleRow] ?? "").includes("▸"), 3000, "B collapsed");
			const collapsed = latestFrame(outB);
			assert.equal(collapsed.some((line) => line.includes("look around")), false);

			// Toggle back from watch B; watch A expands again.
			stdinB.emit(`\x1b[<0;5;${toggleRow + 1}M`);
			await waitFor(() => (latestFrame(outB)[toggleRow] ?? "").includes("▾"), 3000, "B expanded");
			await waitFor(() => (latestFrame(outA)[toggleRow] ?? "").includes("▾"), 3000, "A expanded");
			assert.ok((latestFrame(outA)[toggleRow + 1] ?? "").includes("look around"));

			process.emit("SIGINT");
			assert.equal(await promiseA, 0);
			assert.equal(await promiseB, 0);
		} finally {
			process.emit("SIGINT");
			await promiseA.catch(() => 0);
			await promiseB.catch(() => 0);
		}
	});
});

test("watch --once ignores --renderer daemon and the shared collapsed file", { timeout: 10000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, subagentRecord());
		mkdirSync(store, { recursive: true });
		writeFileSync(
			sidebarUiStatePath(store),
			JSON.stringify({ rev: 4, collapsed: ["s-cli-daemon"] }),
			"utf8",
		);
		const result = await runCli(["watch", "--once", "--renderer", "daemon", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: daemonTmux().run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Subagents · 1/);
		assert.match(result.stdout, /look around/);
		const parsed = parseArgs(["watch", "--once", "--renderer", "daemon"]);
		assert.ok("options" in parsed);
		if ("options" in parsed) assert.equal(parsed.options.once, true);
	});
});

// ---------------------------------------------------------------------------
// daemon-mode end-to-end: daemon + two node viewers + shared toggle
// ---------------------------------------------------------------------------

test("watch --renderer daemon paints daemon frames and syncs toggles through the daemon", { timeout: 20000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const runtime = join(dir, "run");
		mkdirSync(runtime, { recursive: true });
		const env = { TMUX: TMUX_ENV, TMUX_PANE: "%2", XDG_RUNTIME_DIR: runtime };
		writeRecord(store, subagentRecord());
		const tmux = daemonTmux();
		const socketPath = sidebarDaemonSocketPath(store, TMUX_SERVER, env);

		const daemonPromise = main(["daemon", "--store", store, "--renderer", "daemon"], {
			env,
			run: tmux.run,
		});

		const watchArgv = [
			"watch",
			"--renderer",
			"daemon",
			"--store",
			store,
			"--all-sessions",
			"--cols",
			"80",
			"--rows",
			"50",
			"--no-color",
		];
		const stdin1 = fakeStdin();
		const stdin2 = fakeStdin();
		const out1 = capture();
		const out2 = capture();
		let probe: RawClient | null = null;
		let watch1: Promise<number> | null = null;
		let watch2: Promise<number> | null = null;
		try {
			await waitFor(() => existsSync(socketPath), 5000, "daemon socket");
			assert.equal(readLiveDaemonLockPid(store, TMUX_SERVER), process.pid);

			// Probe client: read the daemon frame (and its toggle hit row) directly.
			probe = rawClient(socketPath, {
				t: "hello",
				proto: SIDEBAR_PROTO,
				client: "test",
				allSessions: true,
				width: 80,
				color: false,
			});
			await waitFor(() => (probe?.frames.length ?? 0) >= 1, 5000, "daemon frame");
			const firstFrame = probe.frames[0];
			assert.ok(firstFrame !== undefined);
			const toggleHit = firstFrame.hits.find((hit) => hit.kind === "toggle");
			assert.ok(toggleHit !== undefined, "record with a subagent must expose a toggle hit");
			if (toggleHit === undefined) return;
			assert.equal(toggleHit.agentId, "s-cli-daemon");
			const expandedRows = firstFrame.rows.map((row) => row.text);
			assert.ok(expandedRows.some((line) => line.includes("look around")));

			watch1 = main(watchArgv, {
				env,
				run: tmux.run,
				stdin: stdin1.stdin,
				stdout: out1.stream,
				stderr: capture().stream,
			});
			watch2 = main(watchArgv, {
				env,
				run: tmux.run,
				stdin: stdin2.stdin,
				stdout: out2.stream,
				stderr: capture().stream,
			});
			await waitFor(() => latestFrame(out1).length > 0, 5000, "viewer 1 first paint");
			await waitFor(() => latestFrame(out2).length > 0, 5000, "viewer 2 first paint");
			assert.deepEqual(latestFrame(out1), trimTrailingEmpty(expandedRows));
			assert.deepEqual(latestFrame(out2), trimTrailingEmpty(expandedRows));

			// Click the toggle row in viewer 1: routed to the daemon, which owns the state.
			stdin1.emit(`\x1b[<0;5;${toggleHit.row + 1}M`);
			await waitFor(() => existsSync(sidebarUiStatePath(store)), 5000, "sidebar-ui.json written");
			const handle = createSidebarUiState(store);
			const state = handle.read();
			handle.close();
			assert.deepEqual(state.collapsed, ["s-cli-daemon"]);
			assert.equal(state.rev, 1);

			await waitFor(() => (probe?.frames.length ?? 0) >= 2, 5000, "collapsed frame");
			const collapsedFrame = probe.frames[probe.frames.length - 1];
			assert.ok(collapsedFrame !== undefined);
			assert.deepEqual(collapsedFrame.collapsed, ["s-cli-daemon"]);
			const collapsedRows = collapsedFrame.rows.map((row) => row.text);
			assert.equal(collapsedRows.length, expandedRows.length - 1);
			assert.equal(collapsedRows.some((line) => line.includes("look around")), false);

			// Both viewers repaint the collapsed frame pushed by the daemon.
			await waitFor(
				() => latestFrame(out1).length === trimTrailingEmpty(collapsedRows).length,
				5000,
				"viewer 1 collapsed paint",
			);
			await waitFor(
				() => latestFrame(out2).length === trimTrailingEmpty(collapsedRows).length,
				5000,
				"viewer 2 collapsed paint",
			);
			assert.deepEqual(latestFrame(out1), trimTrailingEmpty(collapsedRows));
			assert.deepEqual(latestFrame(out2), trimTrailingEmpty(collapsedRows));

			// Toggle back from viewer 2: both viewers and the shared file expand again.
			stdin2.emit(`\x1b[<0;5;${toggleHit.row + 1}M`);
			await waitFor(
				() => latestFrame(out1).length === trimTrailingEmpty(expandedRows).length,
				5000,
				"viewer 1 expanded paint",
			);
			assert.deepEqual(latestFrame(out1), trimTrailingEmpty(expandedRows));
			const handle2 = createSidebarUiState(store);
			const state2 = handle2.read();
			handle2.close();
			assert.deepEqual(state2.collapsed, []);
			assert.equal(state2.rev, 2);

			// Ctrl-C exits both viewers cleanly (not the fallback exit code).
			stdin1.emit("\x03");
			stdin2.emit("\x03");
			assert.equal(await watch1, 0);
			assert.equal(await watch2, 0);
			watch1 = null;
			watch2 = null;
		} finally {
			probe?.close();
			if (watch1 !== null) {
				stdin1.emit("\x03");
				await watch1.catch(() => 0);
			}
			if (watch2 !== null) {
				stdin2.emit("\x03");
				await watch2.catch(() => 0);
			}
			process.emit("SIGINT");
			assert.equal(await daemonPromise, 0);
		}
		assert.equal(existsSync(socketPath), false, "daemon must unlink its socket on exit");
	});
});

test("watch --renderer daemon falls back to the legacy watch loop when no daemon answers", { timeout: 15000 }, async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const runtime = join(dir, "run");
		mkdirSync(runtime, { recursive: true });
		writeRecord(store, baseRecord({
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%5" },
			card: { width: 40, lines: ["fallback-row"] },
		}));
		const stdin = fakeStdin();
		const out = capture();
		const env = { TMUX: TMUX_ENV, TMUX_PANE: "%2", XDG_RUNTIME_DIR: runtime };
		const fake = daemonTmux();
		const promise = main(
			["watch", "--renderer", "daemon", "--store", store, "--cols", "40", "--rows", "10", "--no-color"],
			{
				env,
				run: fake.run,
				stdin: stdin.stdin,
				stdout: out.stream,
				stderr: capture().stream,
			},
		);
		try {
			await waitFor(() => out.text().includes("… connecting"), 2000, "viewer placeholder");
			await waitFor(
				() => latestFrame(out).some((line) => line.includes("fallback-row")),
				10000,
				"legacy fallback frame",
			);
			// The legacy loop is live now: Ctrl-C exits 0.
			stdin.emit("\x03");
			assert.equal(await promise, 0);
		} finally {
			process.emit("SIGINT");
			await promise.catch(() => 0);
		}
		// The fallback is the local watch loop: no store file was written by it.
		assert.equal(existsSync(sidebarUiStatePath(store)), false);
	});
});
