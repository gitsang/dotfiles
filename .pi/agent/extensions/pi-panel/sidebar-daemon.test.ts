import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { StatusStore } from "../pi-status/store.ts";
import type { ProcessStatusRecord, PublishedStatus } from "../pi-status/store.ts";
import { runDaemon } from "./sidebar-daemon.ts";
import type { DaemonRunOptions } from "./sidebar-daemon.ts";
import { renderSidebarLogicalFrame } from "./sidebar.ts";
import { sidebarUiStatePath } from "./sidebar-state.ts";
import type { TmuxRunner } from "./sidebar-input.ts";
import {
	SIDEBAR_PROTO,
	readLiveDaemonLockPid,
	tmuxServerIdFromEnv,
} from "./sidebar-protocol.ts";
import type { SidebarDaemonFrame, SidebarDaemonMessage } from "./sidebar-protocol.ts";

// No host/extension config: piState animation frames stay undefined (static glyphs),
// so frames are fully deterministic under a fixed `now`.
process.env.PI_STATUS_TEST_EXT_CONFIG = join(tmpdir(), "pi-panel-no-extension-config.json");
process.env.PI_CODING_AGENT_DIR = join(tmpdir(), "pi-panel-no-agent-dir");

/** Fixed render clock, comfortably ahead of the records' updatedAt. */
const FIXED_NOW = Date.now() + 120_000;
const TMUX_ENV = "/tmp/pi-panel-test-tmux,1,0";
const SERVER_ID = tmuxServerIdFromEnv(TMUX_ENV) ?? "default";
const DEFAULT_SOCKET = "d.sock";

const tempDirs: string[] = [];
const children: ChildProcess[] = [];

function makeDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

/** A real, live pid (files in the status store are pruned when their pid is dead). */
function alivePid(): number {
	const child = spawn("sleep", ["600"], { stdio: "ignore" });
	children.push(child);
	assert.ok(typeof child.pid === "number" && child.pid > 0, "spawned sleep pid");
	return child.pid;
}

function publishRecord(storeDir: string, status: PublishedStatus): ProcessStatusRecord {
	const store = new StatusStore(storeDir, alivePid());
	return store.publish(status);
}

afterEach(async () => {
	await delay(10);
});

after(() => {
	for (const child of children) {
		try {
			child.kill("SIGKILL");
		} catch {
			// best effort
		}
	}
	for (const dir of tempDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort
		}
	}
});

// ---------------------------------------------------------------------------
// Fake tmux runner
// ---------------------------------------------------------------------------

interface FakePane {
	windowId: string;
	paneId: string;
	active?: boolean;
	sessionId: string;
}

interface FakeTmuxState {
	panes: FakePane[];
	fail: boolean;
	calls: string[][];
}

function makeFakeTmux(panes: FakePane[]): { state: FakeTmuxState; run: TmuxRunner } {
	const state: FakeTmuxState = { panes, fail: false, calls: [] };
	const run: TmuxRunner = (args) => {
		state.calls.push(args);
		if (state.fail) throw new Error("tmux unavailable");
		const command = args[0];
		if (command === "list-panes") {
			if (args.includes("-a")) {
				return state.panes
					.map((pane) => `${pane.windowId}\t${pane.paneId}\t${pane.active === true ? "1" : "0"}`)
					.join("\n");
			}
			const targetIndex = args.indexOf("-t");
			const sessionId = targetIndex >= 0 ? args[targetIndex + 1] : undefined;
			return state.panes
				.filter((pane) => pane.sessionId === sessionId)
				.map((pane) => pane.paneId)
				.join("\n");
		}
		if (command === "display-message") {
			const targetIndex = args.indexOf("-t");
			const target = targetIndex >= 0 ? args[targetIndex + 1] : undefined;
			const pane = state.panes.find((candidate) => candidate.paneId === target);
			return pane !== undefined ? pane.sessionId : "";
		}
		return "";
	};
	return { state, run };
}

// ---------------------------------------------------------------------------
// Daemon + client helpers
// ---------------------------------------------------------------------------

interface StartInput {
	store: string;
	runtime: string;
	run: TmuxRunner;
	now?: () => number;
	tickMs?: number;
	frameGapMs?: number;
	hostProbeMs?: number;
	idleMs?: number;
	socketPath?: string;
}

interface DaemonHandle {
	socketPath: string;
	done: Promise<number>;
}

function startDaemon(input: StartInput): DaemonHandle {
	const socketPath = input.socketPath ?? join(input.runtime, DEFAULT_SOCKET);
	const options: DaemonRunOptions = {
		store: input.store,
		env: { TMUX: TMUX_ENV, XDG_RUNTIME_DIR: input.runtime },
		run: input.run,
		now: input.now ?? (() => FIXED_NOW),
		tickMs: input.tickMs ?? 40,
		frameGapMs: input.frameGapMs ?? 20,
		hostProbeMs: input.hostProbeMs ?? 0,
		idleMs: input.idleMs ?? 150,
		socketPath,
	};
	return { socketPath, done: runDaemon(options) };
}

async function stopDaemon(daemon: DaemonHandle): Promise<void> {
	const code = await Promise.race([
		daemon.done,
		delay(3000).then(() => -1),
	]);
	assert.equal(code, 0, "daemon must exit with code 0");
}

interface TestClient {
	socket: Socket;
	messages: SidebarDaemonMessage[];
	isClosed(): boolean;
	send(message: unknown): void;
	writeRaw(chunk: string): void;
	close(): void;
}

function connectClient(socketPath: string): Promise<TestClient> {
	return new Promise((resolve, reject) => {
		const socket = connect(socketPath);
		const messages: SidebarDaemonMessage[] = [];
		let buffer = "";
		let closed = false;
		let settled = false;
		const client: TestClient = {
			socket,
			messages,
			isClosed: () => closed,
			send: (message) => {
				socket.write(`${JSON.stringify(message)}\n`);
			},
			writeRaw: (chunk) => {
				socket.write(chunk);
			},
			close: () => {
				socket.destroy();
			},
		};
		socket.setEncoding("utf8");
		socket.on("connect", () => {
			settled = true;
			resolve(client);
		});
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				if (line.length > 0) {
					try {
						messages.push(JSON.parse(line) as SidebarDaemonMessage);
					} catch {
						// ignore
					}
				}
				newline = buffer.indexOf("\n");
			}
		});
		socket.on("error", (error) => {
			closed = true;
			if (!settled) {
				settled = true;
				reject(error);
			}
		});
		socket.on("close", () => {
			closed = true;
		});
	});
}

async function connectWithRetry(socketPath: string, timeoutMs = 2000): Promise<TestClient> {
	const deadline = Date.now() + timeoutMs;
	let lastError: unknown = new Error("connect timed out");
	while (Date.now() < deadline) {
		try {
			return await connectClient(socketPath);
		} catch (error) {
			lastError = error;
			await delay(10);
		}
	}
	throw lastError instanceof Error ? lastError : new Error("connect failed");
}

async function waitForMessage<T extends SidebarDaemonMessage["t"]>(
	client: TestClient,
	sinceIndex: number,
	type: T,
	predicate: (message: Extract<SidebarDaemonMessage, { t: T }>) => boolean = () => true,
	timeoutMs = 2500,
): Promise<Extract<SidebarDaemonMessage, { t: T }>> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		for (let index = sinceIndex; index < client.messages.length; index += 1) {
			const message = client.messages[index];
			if (
				message !== undefined &&
				message.t === type &&
				predicate(message as Extract<SidebarDaemonMessage, { t: T }>)
			) {
				return message as Extract<SidebarDaemonMessage, { t: T }>;
			}
		}
		if (Date.now() >= deadline) {
			const seen = client.messages.map((message) => message.t).join(", ") || "(none)";
			throw new Error(`timeout waiting for "${type}"; received: ${seen}`);
		}
		await delay(5);
	}
}

async function waitClosed(client: TestClient, timeoutMs = 2500): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!client.isClosed()) {
		if (Date.now() >= deadline) throw new Error("socket did not close");
		await delay(5);
	}
}

async function waitForPath(path: string, timeoutMs = 2500): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!existsSync(path)) {
		if (Date.now() >= deadline) throw new Error(`path never appeared: ${path}`);
		await delay(5);
	}
}

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set<string>();

function makeSubagent(overrides: Partial<NonNullable<PublishedStatus["subagents"]>[number]> = {}): NonNullable<PublishedStatus["subagents"]>[number] {
	return {
		id: "s1",
		type: "explore",
		description: "scan code",
		status: "completed",
		depth: 1,
		startedAt: FIXED_NOW - 5000,
		completedAt: FIXED_NOW - 1000,
		durationMs: 4000,
		tokens: 1200,
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("hello replies hello_ok then a frame whose rows match renderSidebarLogicalFrame", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([
		{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" },
		{ windowId: "@1", paneId: "%2", active: false, sessionId: "$1" },
	]);
	const records = [
		publishRecord(store, {
			sessionId: "agent-a",
			state: "idle",
			tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
			worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
			card: { width: 30, lines: ["alpha card"] },
		}),
		publishRecord(store, {
			sessionId: "agent-b",
			state: "gen",
			tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%2" },
			worktree: { root: "/srv/beta", name: "beta", branch: "feat", linked: false },
			card: { width: 30, lines: ["beta card"] },
		}),
	].sort((a, b) => a.pid - b.pid);
	const daemon = startDaemon({ store, runtime, run: tmux.run });
	let client: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 50,
			color: false,
		});
		const helloOk = await waitForMessage(client, 0, "hello_ok");
		assert.equal(helloOk.proto, SIDEBAR_PROTO);
		assert.equal(helloOk.pid, process.pid);
		assert.equal(typeof helloOk.seq, "number");

		const frame = await waitForMessage(client, 0, "frame");
		const expected = renderSidebarLogicalFrame(records, {
			now: FIXED_NOW,
			color: false,
			width: 50,
			serverId: SERVER_ID,
			collapsed: EMPTY_COLLAPSED,
		});
		assert.equal(frame.width, 50);
		assert.equal(frame.totalRows, expected.totalRows);
		assert.equal(frame.animating, false);
		assert.deepEqual(frame.collapsed, []);
		assert.deepEqual(frame.rows, expected.rows);
		assert.deepEqual(frame.hits, expected.hits);
		assert.deepEqual(frame.agents, expected.agents);
		assert.deepEqual(frame.activePaneByWindow, { "@1": "%1" });
		assert.equal(frame.storeRecordCount, 2);
	} finally {
		client?.close();
		await stopDaemon(daemon);
	}
});

test("session-scoped and all-sessions clients get identical rows; activePaneByWindow carries focus data", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([
		{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" },
		{ windowId: "@1", paneId: "%2", active: false, sessionId: "$1" },
		{ windowId: "@2", paneId: "%3", active: true, sessionId: "$1" },
		{ windowId: "@3", paneId: "%4", active: true, sessionId: "$2" },
	]);
	publishRecord(store, {
		sessionId: "agent-a",
		state: "idle",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
	});
	publishRecord(store, {
		sessionId: "agent-b",
		state: "done",
		tmux: { serverId: SERVER_ID, windowId: "@2", paneId: "%3" },
		worktree: { root: "/srv/beta", name: "beta", branch: "feat", linked: false },
		card: { width: 30, lines: ["beta card"] },
	});
	const daemon = startDaemon({ store, runtime, run: tmux.run });
	let all: TestClient | null = null;
	let scoped: TestClient | null = null;
	try {
		all = await connectWithRetry(daemon.socketPath);
		all.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		});
		await waitForMessage(all, 0, "hello_ok");
		const frameAll = await waitForMessage(all, 0, "frame");

		// No sessionId in hello for the scoped client: the daemon resolves it via
		// `display-message -p -t <paneId> '#{session_id}'` (pane %2 is in $1).
		scoped = await connectWithRetry(daemon.socketPath);
		scoped.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%2",
			windowId: "@2",
			allSessions: false,
			width: 44,
			color: false,
		});
		await waitForMessage(scoped, 0, "hello_ok");
		const frameScoped = await waitForMessage(scoped, 0, "frame");

		assert.deepEqual(frameScoped.rows, frameAll.rows);
		assert.deepEqual(frameScoped.hits, frameAll.hits);
		assert.deepEqual(frameScoped.agents, frameAll.agents);
		assert.deepEqual(frameAll.agents.map((agent) => agent.paneId), ["%3", "%1"]);
		assert.equal(frameAll.rows.length, frameAll.totalRows);
		assert.deepEqual(frameAll.activePaneByWindow, { "@1": "%1", "@2": "%3", "@3": "%4" });
		assert.deepEqual(frameScoped.activePaneByWindow, frameAll.activePaneByWindow);
		// Both frames carry the whole-server focus map, so each client resolves focus locally.
		assert.equal(frameScoped.activePaneByWindow["@2"], "%3");
	} finally {
		all?.close();
		scoped?.close();
		await stopDaemon(daemon);
	}
});

test("toggle from one client updates shared collapsed state, bumps rev, and reaches every client", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" }]);
	publishRecord(store, {
		sessionId: "agent-a",
		state: "idle",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
		subagents: [makeSubagent()],
	});
	const daemon = startDaemon({ store, runtime, run: tmux.run });
	let clientA: TestClient | null = null;
	let clientB: TestClient | null = null;
	try {
		const hello = {
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		};
		clientA = await connectWithRetry(daemon.socketPath);
		clientA.send(hello);
		await waitForMessage(clientA, 0, "hello_ok");
		const frameA0 = await waitForMessage(clientA, 0, "frame");

		clientB = await connectWithRetry(daemon.socketPath);
		clientB.send(hello);
		await waitForMessage(clientB, 0, "hello_ok");
		const frameB0 = await waitForMessage(clientB, 0, "frame");
		assert.deepEqual(frameB0.rows, frameA0.rows);

		const beforeA = clientA.messages.length;
		const beforeB = clientB.messages.length;
		clientA.send({ t: "toggle", agentId: "agent-a" });
		const frameA1 = await waitForMessage(clientA, beforeA, "frame");
		const frameB1 = await waitForMessage(clientB, beforeB, "frame");

		assert.ok(frameA1.collapsed.includes("agent-a"));
		assert.ok(frameB1.collapsed.includes("agent-a"));
		assert.ok(frameA1.seq > frameA0.seq);
		assert.notDeepEqual(frameA1.rows, frameA0.rows, "collapsing must change the card rows");
		assert.deepEqual(frameB1.rows, frameA1.rows);
		assert.deepEqual(frameB1.collapsed, ["agent-a"]);

		const onDisk = JSON.parse(readFileSync(sidebarUiStatePath(store), "utf8")) as {
			rev: number;
			collapsed: string[];
		};
		assert.equal(onDisk.rev, 1);
		assert.deepEqual(onDisk.collapsed, ["agent-a"]);

		// Toggling back restores the expanded rows.
		const beforeA2 = clientA.messages.length;
		const beforeB2 = clientB.messages.length;
		clientB.send({ t: "toggle", agentId: "agent-a" });
		const frameA2 = await waitForMessage(clientA, beforeA2, "frame");
		const frameB2 = await waitForMessage(clientB, beforeB2, "frame");
		assert.deepEqual(frameA2.collapsed, []);
		assert.deepEqual(frameB2.rows, frameA0.rows);
		assert.deepEqual(frameA2.rows, frameA0.rows);
		const onDisk2 = JSON.parse(readFileSync(sidebarUiStatePath(store), "utf8")) as {
			rev: number;
		};
		assert.equal(onDisk2.rev, 2);
	} finally {
		clientA?.close();
		clientB?.close();
		await stopDaemon(daemon);
	}
});

test("resize re-renders at the new width and clamps to 4..500", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" }]);
	const record = publishRecord(store, {
		sessionId: "agent-a",
		state: "idle",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
	});
	const daemon = startDaemon({ store, runtime, run: tmux.run });
	let client: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		});
		await waitForMessage(client, 0, "hello_ok");
		const frame0 = await waitForMessage(client, 0, "frame");
		assert.equal(frame0.width, 44);

		const before1 = client.messages.length;
		client.send({ t: "resize", width: 60 });
		const frame1 = await waitForMessage(client, before1, "frame");
		assert.equal(frame1.width, 60);
		assert.notDeepEqual(frame1.rows, frame0.rows);
		const expected = renderSidebarLogicalFrame([record], {
			now: FIXED_NOW,
			color: false,
			width: 60,
			serverId: SERVER_ID,
			collapsed: EMPTY_COLLAPSED,
		});
		assert.deepEqual(frame1.rows, expected.rows);

		const before2 = client.messages.length;
		client.send({ t: "resize", width: 9999 });
		const frame2 = await waitForMessage(client, before2, "frame");
		assert.equal(frame2.width, 500);

		const before3 = client.messages.length;
		client.send({ t: "resize", width: 1 });
		const frame3 = await waitForMessage(client, before3, "frame");
		assert.equal(frame3.width, 4);

		// Same clamped width again is a no-op (no new frame).
		const before4 = client.messages.length;
		client.send({ t: "resize", width: 2 });
		await delay(100);
		assert.equal(client.messages.length, before4);
	} finally {
		client?.close();
		await stopDaemon(daemon);
	}
});

test("proto mismatch replies with an error and closes the connection", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([]);
	const daemon = startDaemon({ store, runtime, run: tmux.run });
	let client: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO + 1,
			allSessions: true,
			width: 40,
			color: false,
		});
		const error = await waitForMessage(client, 0, "error");
		assert.match(error.message, /proto/);
		await waitClosed(client);
		assert.equal(client.messages.some((message) => message.t === "frame"), false);
		assert.equal(client.messages.some((message) => message.t === "hello_ok"), false);
	} finally {
		client?.close();
		await stopDaemon(daemon);
	}
});

test("a second daemon returns 0 immediately while the first holds the lock", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([]);
	const first = startDaemon({ store, runtime, run: tmux.run, idleMs: 300 });
	try {
		await waitForPath(first.socketPath);
		const otherSocket = join(runtime, "other.sock");
		const started = Date.now();
		const secondOptions: DaemonRunOptions = {
			store,
			env: { TMUX: TMUX_ENV, XDG_RUNTIME_DIR: runtime },
			run: tmux.run,
			now: () => FIXED_NOW,
			tickMs: 40,
			frameGapMs: 20,
			hostProbeMs: 0,
			idleMs: 150,
			socketPath: otherSocket,
		};
		const code = await runDaemon(secondOptions);
		assert.equal(code, 0);
		assert.ok(Date.now() - started < 200, "second daemon must not wait for the lock");
		assert.equal(existsSync(otherSocket), false, "second daemon must not touch the socket");
		assert.notEqual(readLiveDaemonLockPid(store, SERVER_ID), null);
	} finally {
		assert.equal(await first.done, 0);
	}
	assert.equal(readLiveDaemonLockPid(store, SERVER_ID), null);
	assert.equal(existsSync(first.socketPath), false);
});

test("a store change produces a new frame within a tick", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([
		{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" },
		{ windowId: "@1", paneId: "%2", active: false, sessionId: "$1" },
	]);
	const first = publishRecord(store, {
		sessionId: "agent-a",
		state: "idle",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
	});
	const daemon = startDaemon({ store, runtime, run: tmux.run });
	let client: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		});
		await waitForMessage(client, 0, "hello_ok");
		const frame0 = await waitForMessage(client, 0, "frame");
		assert.equal(frame0.storeRecordCount, 1);
		assert.deepEqual(frame0.agents.map((agent) => agent.agentId), ["agent-a"]);

		const before1 = client.messages.length;
		publishRecord(store, {
			sessionId: "agent-b",
			state: "gen",
			tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%2" },
			worktree: { root: "/srv/beta", name: "beta", branch: "feat", linked: false },
			card: { width: 30, lines: ["beta card"] },
		});
		const frame1 = await waitForMessage(client, before1, "frame");
		assert.equal(frame1.storeRecordCount, 2);
		assert.ok(frame1.seq > frame0.seq);
		assert.ok(frame1.totalRows > frame0.totalRows);
		assert.deepEqual(frame1.agents.map((agent) => agent.agentId).sort(), ["agent-a", "agent-b"]);

		// Removing a record (file deleted) also triggers a fresh frame.
		const before2 = client.messages.length;
		rmSync(join(store, `${first.pid}.json`), { force: true });
		const frame2 = await waitForMessage(client, before2, "frame");
		assert.equal(frame2.storeRecordCount, 1);
		assert.deepEqual(frame2.agents.map((agent) => agent.agentId), ["agent-b"]);
	} finally {
		client?.close();
		await stopDaemon(daemon);
	}
});

test("daemon reports storeRecordCount and exits 0 after the idle timeout", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([
		{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" },
		{ windowId: "@1", paneId: "%2", active: false, sessionId: "$1" },
	]);
	publishRecord(store, {
		sessionId: "agent-a",
		state: "idle",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
	});
	publishRecord(store, {
		sessionId: "agent-b",
		state: "done",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%2" },
		worktree: { root: "/srv/beta", name: "beta", branch: "feat", linked: false },
		card: { width: 30, lines: ["beta card"] },
	});

	// Never any client: exits 0 after idleMs.
	const lonely = startDaemon({ store, runtime, run: tmux.run, idleMs: 80 });
	const lonelyStart = Date.now();
	assert.equal(await lonely.done, 0);
	assert.ok(Date.now() - lonelyStart >= 50, "idle exit must wait for idleMs");
	assert.equal(existsSync(lonely.socketPath), false, "socket must be unlinked on shutdown");
	assert.equal(readLiveDaemonLockPid(store, SERVER_ID), null, "lock must be released on shutdown");

	// A client keeps it alive; disconnecting arms the idle timer.
	const daemon = startDaemon({ store, runtime, run: tmux.run, idleMs: 80 });
	let client: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		});
		await waitForMessage(client, 0, "hello_ok");
		const frame = await waitForMessage(client, 0, "frame");
		assert.equal(frame.storeRecordCount, 2);
		// Still alive well past one idle window while a client is connected.
		await delay(160);
		assert.equal(client.isClosed(), false);
		const closedAt = Date.now();
		client.close();
		client = null;
		assert.equal(await daemon.done, 0);
		assert.ok(Date.now() - closedAt >= 50, "idle timer starts at the last disconnect");
		assert.equal(existsSync(daemon.socketPath), false);
		assert.equal(readLiveDaemonLockPid(store, SERVER_ID), null);
	} finally {
		client?.close();
	}
});

test("malformed client lines are ignored and oversized unterminated input drops the client", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([]);
	const daemon = startDaemon({ store, runtime, run: tmux.run, idleMs: 200 });
	let client: TestClient | null = null;
	let noisy: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 40,
			color: false,
		});
		await waitForMessage(client, 0, "hello_ok");
		await waitForMessage(client, 0, "frame");

		const before = client.messages.length;
		client.writeRaw(
			[
				"this is not json",
				"[1,2,3]",
				"",
				'{"t":"toggle","agentId":123}',
				'{"t":"bogus"}',
				'{"t":"ping"}',
				"",
			].join("\n"),
		);
		const pong = await waitForMessage(client, before, "pong");
		assert.equal(typeof pong.seq, "number");
		assert.equal(client.isClosed(), false, "malformed lines must not close the connection");

		// A second client that never sends a newline past the buffer cap is dropped.
		noisy = await connectWithRetry(daemon.socketPath);
		noisy.writeRaw("x".repeat(300 * 1024));
		await waitClosed(noisy);
		// The healthy client is unaffected.
		const beforePing2 = client.messages.length;
		client.send({ t: "ping" });
		await waitForMessage(client, beforePing2, "pong");
	} finally {
		client?.close();
		noisy?.close();
		await stopDaemon(daemon);
	}
});

test("changing the active pane resends frames to every client with the new activePaneByWindow", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const pane1: FakePane = { windowId: "@1", paneId: "%1", active: true, sessionId: "$1" };
	const pane2: FakePane = { windowId: "@1", paneId: "%2", active: false, sessionId: "$1" };
	const tmux = makeFakeTmux([pane1, pane2]);
	publishRecord(store, {
		sessionId: "agent-a",
		state: "idle",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
	});
	publishRecord(store, {
		sessionId: "agent-b",
		state: "done",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%2" },
		worktree: { root: "/srv/beta", name: "beta", branch: "feat", linked: false },
		card: { width: 30, lines: ["beta card"] },
	});
	const daemon = startDaemon({ store, runtime, run: tmux.run, tickMs: 30 });
	let clientA: TestClient | null = null;
	let clientB: TestClient | null = null;
	try {
		const hello = {
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		};
		clientA = await connectWithRetry(daemon.socketPath);
		clientA.send(hello);
		await waitForMessage(clientA, 0, "hello_ok");
		const frameA0 = await waitForMessage(clientA, 0, "frame");
		clientB = await connectWithRetry(daemon.socketPath);
		clientB.send(hello);
		await waitForMessage(clientB, 0, "hello_ok");
		const frameB0 = await waitForMessage(clientB, 0, "frame");
		assert.deepEqual(frameA0.activePaneByWindow, { "@1": "%1" });
		assert.deepEqual(frameB0.activePaneByWindow, { "@1": "%1" });

		const beforeA = clientA.messages.length;
		const beforeB = clientB.messages.length;
		pane1.active = false;
		pane2.active = true;
		const frameA1 = await waitForMessage(clientA, beforeA, "frame");
		const frameB1 = await waitForMessage(clientB, beforeB, "frame");
		assert.deepEqual(frameA1.activePaneByWindow, { "@1": "%2" });
		assert.deepEqual(frameB1.activePaneByWindow, { "@1": "%2" });
		assert.ok(frameA1.seq > frameA0.seq);
		assert.deepEqual(frameA1.rows, frameA0.rows, "rows are focus-independent");
	} finally {
		clientA?.close();
		clientB?.close();
		await stopDaemon(daemon);
	}
});

test("animating frames redraw on the frameGapMs cadence from cached records without a store read", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const configDir = makeDir("pi-sb-cfg-");
	const configPath = join(configDir, "pi-status.json");
	// 3 glyph frames (100ms each) for the piState valueMap of running subagents;
	// a 100ms clock step lands on the next glyph (300ms would cycle back).
	writeFileSync(
		configPath,
		JSON.stringify({
			render: { modules: { piState: { source: "state", valueMap: { gen: ["A", "B", "C"] } } } },
		}),
	);
	const savedConfig = process.env.PI_STATUS_TEST_EXT_CONFIG;
	process.env.PI_STATUS_TEST_EXT_CONFIG = configPath;
	let clock = FIXED_NOW;
	const tmux = makeFakeTmux([{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" }]);
	publishRecord(store, {
		sessionId: "agent-a",
		state: "gen",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
		subagents: [
			makeSubagent({
				status: "running",
				startedAt: FIXED_NOW - 5000,
				completedAt: undefined,
				durationMs: 0,
			}),
		],
	});
	const daemon = startDaemon({
		store,
		runtime,
		run: tmux.run,
		now: () => clock,
		tickMs: 5000,
		frameGapMs: 20,
	});
	let client: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		});
		await waitForMessage(client, 0, "hello_ok");
		const frame0 = await waitForMessage(client, 0, "frame");
		assert.equal(frame0.animating, true);
		const row0 = frame0.rows.find((row) => row.animating === true);
		assert.ok(row0 !== undefined, "one row is driven by the frame clock");

		// Frozen clock: the cadence timer runs but identical content is deduped.
		await delay(140);
		assert.equal(
			client.messages.filter((message) => message.t === "frame").length,
			1,
			"no duplicate frame while the animation clock is frozen",
		);

		const before = client.messages.length;
		clock += 100;
		const frame1 = await waitForMessage(client, before, "frame");
		assert.equal(frame1.animating, true);
		assert.ok(frame1.seq > frame0.seq);
		const row1 = frame1.rows.find((row) => row.animating === true);
		assert.ok(row1 !== undefined);
		assert.notEqual(row1.text, row0.text, "the animated glyph advanced with the clock");

		// Animation redraws use cached records/panes: only the hello refresh probed tmux.
		const probes = tmux.state.calls.filter(
			(args) => args[0] === "list-panes" && args.includes("-a"),
		).length;
		assert.equal(probes, 1);
	} finally {
		client?.close();
		process.env.PI_STATUS_TEST_EXT_CONFIG =
			savedConfig ?? join(tmpdir(), "pi-panel-no-extension-config.json");
		await stopDaemon(daemon);
	}
});

test("tmux failures degrade gracefully instead of crashing or wedging clients", async () => {
	const store = makeDir("pi-sb-store-");
	const runtime = makeDir("pi-sb-run-");
	const tmux = makeFakeTmux([{ windowId: "@1", paneId: "%1", active: true, sessionId: "$1" }]);
	publishRecord(store, {
		sessionId: "agent-a",
		state: "idle",
		tmux: { serverId: SERVER_ID, windowId: "@1", paneId: "%1" },
		worktree: { root: "/srv/alpha", name: "alpha", branch: "main", linked: false },
		card: { width: 30, lines: ["alpha card"] },
	});
	const daemon = startDaemon({ store, runtime, run: tmux.run });
	let client: TestClient | null = null;
	let scoped: TestClient | null = null;
	try {
		client = await connectWithRetry(daemon.socketPath);
		client.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: true,
			width: 44,
			color: false,
		});
		await waitForMessage(client, 0, "hello_ok");
		const frame0 = await waitForMessage(client, 0, "frame");
		assert.deepEqual(frame0.activePaneByWindow, { "@1": "%1" });

		const before = client.messages.length;
		tmux.state.fail = true;
		const frame1 = await waitForMessage(client, before, "frame");
		assert.deepEqual(frame1.activePaneByWindow, {});
		assert.equal(frame1.storeRecordCount, 1);
		assert.ok(frame1.rows.length > 0);

		const beforePing = client.messages.length;
		client.send({ t: "ping" });
		await waitForMessage(client, beforePing, "pong");

		// A session-scoped client whose session cannot be resolved gets the
		// empty state (distinct `session:?` scope with an empty pane set).
		scoped = await connectWithRetry(daemon.socketPath);
		scoped.send({
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			paneId: "%1",
			windowId: "@1",
			allSessions: false,
			width: 44,
			color: false,
		});
		await waitForMessage(scoped, 0, "hello_ok");
		const scopedFrame = await waitForMessage(scoped, 0, "frame");
		assert.deepEqual(scopedFrame.agents, []);
		assert.equal(scopedFrame.totalRows, 3);
		assert.equal(scopedFrame.storeRecordCount, 1);
	} finally {
		client?.close();
		scoped?.close();
		await stopDaemon(daemon);
	}
});
