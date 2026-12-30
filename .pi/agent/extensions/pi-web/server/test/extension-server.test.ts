import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
	ExtensionServer,
	type ExtensionConnection,
	type ExtensionEvent,
	type ExtensionHello,
	type ExtensionSnapshot,
} from "../src/extension-server.ts";
import { NOOP_LOGGER } from "../src/log.ts";
import { connectExtensionClient, makeTempDir, removeDir, waitFor } from "./helpers.ts";

function helloFrame(sessionId: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: "hello",
		proto: 1,
		client: { name: "pi-web-extension", version: "0.1.0" },
		session: {
			sessionId,
			sessionFile: `/tmp/${sessionId}.jsonl`,
			cwd: "/tmp/project",
			title: null,
			pid: 1234,
			mode: "tui",
			host: "test-host",
			tmux: null,
			model: { provider: "anthropic", id: "claude-x" },
			thinkingLevel: "high",
			state: "idle",
			contextUsage: { tokens: 10, window: 100, percent: 10 },
			...overrides,
		},
	};
}

interface Harness {
	dir: string;
	socketPath: string;
	server: ExtensionServer;
	hellos: Array<{ conn: ExtensionConnection; hello: ExtensionHello }>;
	snapshots: Array<{ conn: ExtensionConnection; snapshot: ExtensionSnapshot }>;
	events: Array<{ conn: ExtensionConnection; event: ExtensionEvent }>;
	closes: ExtensionConnection[];
	protocolErrors: string[];
	cleanup(): Promise<void>;
}

async function startHarness(options: { maxFrameBytes?: number } = {}): Promise<Harness> {
	const dir = makeTempDir("pi-web-ext-");
	const socketPath = join(dir, "nested", "agent.sock");
	const harness: Harness = {
		dir,
		socketPath,
		server: null as unknown as ExtensionServer,
		hellos: [],
		snapshots: [],
		events: [],
		closes: [],
		protocolErrors: [],
		async cleanup() {
			await harness.server.close();
			removeDir(dir);
		},
	};
	const server = new ExtensionServer({
		socketPath,
		log: NOOP_LOGGER,
		...(options.maxFrameBytes !== undefined ? { maxFrameBytes: options.maxFrameBytes } : {}),
		onHello: (conn, hello) => harness.hellos.push({ conn, hello }),
		onSnapshot: (conn, snapshot) => harness.snapshots.push({ conn, snapshot }),
		onEvent: (conn, event) => harness.events.push({ conn, event }),
		onClose: (conn) => harness.closes.push(conn),
		onProtocolError: (conn, error) => harness.protocolErrors.push(`${conn.id}:${error}`),
	});
	harness.server = server;
	await server.listen();
	return harness;
}

test("listen creates 0700 dir / 0600 socket and cleans up on close", async () => {
	const h = await startHarness();
	try {
		const dirMode = statSync(join(h.dir, "nested")).mode & 0o777;
		assert.equal(dirMode, 0o700);
		const sockMode = statSync(h.socketPath).mode & 0o777;
		assert.equal(sockMode, 0o600);
	} finally {
		await h.cleanup();
	}
	assert.equal(h.server.connectionCount, 0);
});

test("hello with unsupported proto gets result + close", async () => {
	const h = await startHarness();
	try {
		const client = await connectExtensionClient(h.socketPath);
		client.send({ ...helloFrame("s1"), proto: 2 });
		const result = await client.waitForFrame((f) => f.type === "result");
		assert.equal(result.ok, false);
		assert.equal(result.error, "unsupported_proto");
		assert.equal(result.command, "hello");
		await client.waitClosed();
		assert.equal(h.hellos.length, 0);
		assert.deepEqual(h.protocolErrors, ["1:unsupported_proto"]);
	} finally {
		await h.cleanup();
	}
});

test("hello, snapshot and live events are normalized and routed", async () => {
	const h = await startHarness();
	try {
		const client = await connectExtensionClient(h.socketPath);
		client.send(helloFrame("sess-a", { title: "My session", state: "busy", compaction: { reason: "threshold" } }));
		await waitFor(() => h.hellos.length === 1);
		const hello = h.hellos[0].hello;
		assert.equal(hello.proto, 1);
		assert.equal(hello.session.sessionId, "sess-a");
		assert.equal(hello.session.title, "My session");
		assert.equal(hello.session.state, "busy");
		assert.deepEqual(hello.session.compaction, { reason: "threshold" });
		assert.deepEqual(hello.session.model, { provider: "anthropic", id: "claude-x" });
		assert.equal(h.hellos[0].conn.sessionId, "sess-a");

		client.send({
			type: "snapshot",
			sessionId: "sess-a",
			reason: "hello",
			entries: [{ type: "message", id: "u1", parentId: null, timestamp: "2025-01-01T00:00:00.000Z", message: { role: "user", content: "hi" } }],
			leafId: "u1",
			state: "busy",
			compaction: { reason: "manual" },
			model: { provider: "anthropic", id: "claude-x" },
			thinkingLevel: "high",
			contextUsage: null,
			title: "My session",
			sessionFile: "/tmp/sess-a.jsonl",
		});
		await waitFor(() => h.snapshots.length === 1);
		assert.equal(h.snapshots[0].snapshot.reason, "hello");
		assert.equal(h.snapshots[0].snapshot.entries.length, 1);
		assert.equal(h.snapshots[0].snapshot.leafId, "u1");
		assert.deepEqual(h.snapshots[0].snapshot.compaction, { reason: "manual" });

		// events: sessionId is filled from the handshake when omitted
		client.send({ type: "message_delta", sessionId: "sess-a", messageTs: 100, contentIndex: 0, kind: "text", delta: "Hel" });
		client.send({ type: "state", state: "idle", compaction: { reason: "manual" }, model: null, thinkingLevel: null, contextUsage: null, title: null, sessionFile: null });
		client.send({ type: "unknown_event_type", foo: 1 });
		client.socket.write("this is not json\n\n");
		client.socket.write("{\"not\":\"an object?\"}\n");
		client.send({ type: "tool_start", sessionId: "sess-a", toolCallId: "c1", toolName: "bash", args: { command: "ls" } });
		await waitFor(() => h.events.length === 3);
		assert.equal(h.events[0].event.type, "message_delta");
		assert.equal(h.events[0].event.sessionId, "sess-a");
		assert.equal(h.events[0].event.delta, "Hel");
		assert.equal(h.events[1].event.type, "state");
		assert.equal(h.events[1].event.sessionId, "sess-a");
		assert.deepEqual((h.events[1].event as any).compaction, { reason: "manual" });
		assert.equal(h.events[2].event.type, "tool_start");

		// connection close triggers onClose once with the connection
		client.close();
		await waitFor(() => h.closes.length === 1);
		assert.equal(h.closes[0].sessionId, "sess-a");
		await h.server.close();
		assert.equal(h.closes.length, 1);
	} finally {
		await h.cleanup();
	}
});

test("commands correlate results by id, propagate errors and time out", async () => {
	const h = await startHarness();
	try {
		const client = await connectExtensionClient(h.socketPath);
		client.send(helloFrame("sess-cmd"));
		await waitFor(() => h.hellos.length === 1);
		const conn = h.hellos[0].conn;

		// success
		const pending = conn.request({ type: "ping", id: "cmd-1", sessionId: "sess-cmd" }, 1000);
		const frame = await client.waitForFrame((f) => f.type === "ping");
		assert.equal(frame.id, "cmd-1");
		assert.equal(frame.sessionId, "sess-cmd");
		client.send({ type: "result", id: "cmd-1", command: "ping", ok: true, data: { pong: true } });
		assert.deepEqual(await pending, { ok: true, data: { pong: true } });

		// session_mismatch / error propagation
		const pendingErr = conn.request({ type: "prompt", id: "cmd-2", sessionId: "sess-cmd", text: "hi" }, 1000);
		await client.waitForFrame((f) => f.id === "cmd-2");
		client.send({ type: "result", id: "cmd-2", command: "prompt", ok: false, error: "session_mismatch" });
		assert.deepEqual(await pendingErr, { ok: false, error: "session_mismatch" });

		// unknown id result is ignored, later results still work
		client.send({ type: "result", id: "nope", command: "ping", ok: true });
		const ping2 = conn.request({ type: "ping", id: "cmd-3", sessionId: "sess-cmd" }, 1000);
		await client.waitForFrame((f) => f.id === "cmd-3");
		client.send({ type: "result", id: "cmd-3", command: "ping", ok: true, data: { pong: true } });
		assert.equal((await ping2).ok, true);

		// timeout
		const timedOut = await conn.request({ type: "ping", id: "cmd-4" }, 40);
		assert.deepEqual(timedOut, { ok: false, error: "timeout" });

		// pending commands reject on connection close
		const pendingClose = conn.request({ type: "prompt", id: "cmd-5", text: "x" }, 5000);
		client.close();
		assert.deepEqual(await pendingClose, { ok: false, error: "disconnected" });
	} finally {
		await h.cleanup();
	}
});

test("multiple concurrent sessions and superseding connections", async () => {
	const h = await startHarness();
	try {
		const c1 = await connectExtensionClient(h.socketPath);
		const c2 = await connectExtensionClient(h.socketPath);
		c1.send(helloFrame("sess-1"));
		c2.send(helloFrame("sess-2"));
		await waitFor(() => h.hellos.length === 2);
		const conn1 = h.hellos[0].conn;
		const conn2 = h.hellos[1].conn;
		assert.notEqual(conn1.id, conn2.id);

		// commands route to the right connection
		const r1 = conn1.request({ type: "ping", id: "p1" }, 1000);
		const r2 = conn2.request({ type: "ping", id: "p2" }, 1000);
		await c1.waitForFrame((f) => f.id === "p1");
		await c2.waitForFrame((f) => f.id === "p2");
		c1.send({ type: "result", id: "p1", command: "ping", ok: true, data: { pong: 1 } });
		c2.send({ type: "result", id: "p2", command: "ping", ok: true, data: { pong: 2 } });
		assert.deepEqual((await r1).data, { pong: 1 });
		assert.deepEqual((await r2).data, { pong: 2 });

		// supersede (destroy sets closed before socket close → no onClose for the old connection)
		const pendingOnOld = conn1.request({ type: "ping", id: "p3" }, 5000);
		h.server.supersede(conn1);
		assert.deepEqual(await pendingOnOld, { ok: false, error: "disconnected" });
		await c1.waitClosed();
		await new Promise((r) => setTimeout(r, 30));
		assert.equal(h.closes.some((c) => c.id === conn1.id), false);

		// c2 is unaffected
		const r4 = conn2.request({ type: "ping", id: "p4" }, 1000);
		await c2.waitForFrame((f) => f.id === "p4");
		c2.send({ type: "result", id: "p4", command: "ping", ok: true, data: { pong: true } });
		assert.equal((await r4).ok, true);
	} finally {
		await h.cleanup();
	}
});

test("fragmented/coalesced frames and oversized frames", async () => {
	const h = await startHarness({ maxFrameBytes: 512 });
	try {
		const client = await connectExtensionClient(h.socketPath);
		// coalesced: hello + snapshot in one write, then a fragmented event across writes
		const hello = JSON.stringify(helloFrame("sess-frag"));
		const snap = JSON.stringify({ type: "snapshot", sessionId: "sess-frag", reason: "hello", entries: [], leafId: null, state: "idle", model: null, thinkingLevel: null, contextUsage: null, title: null, sessionFile: null });
		client.socket.write(`${hello}\n${snap}\n`);
		await waitFor(() => h.snapshots.length === 1);

		const eventJson = JSON.stringify({ type: "message_delta", sessionId: "sess-frag", messageTs: null, contentIndex: 0, kind: "text", delta: "split" });
		client.socket.write(eventJson.slice(0, 10));
		client.socket.write(eventJson.slice(10));
		client.socket.write("\n");
		await waitFor(() => h.events.length === 1);
		assert.equal(h.events[0].event.delta, "split");

		// oversized frame is dropped up to the next newline; the connection survives
		const big = JSON.stringify({ type: "message_delta", sessionId: "sess-frag", kind: "text", delta: "x".repeat(2000) });
		client.socket.write(`${big}\n`);
		client.send({ type: "message_delta", sessionId: "sess-frag", messageTs: null, contentIndex: 0, kind: "text", delta: "after-big" });
		await waitFor(() => h.events.length === 2);
		assert.equal(h.events[1].event.delta, "after-big");

		// malformed snapshot (no sessionId) is ignored
		client.send({ type: "snapshot", entries: [] });
		await new Promise((r) => setTimeout(r, 20));
		assert.equal(h.snapshots.length, 1);
	} finally {
		await h.cleanup();
	}
});

test("stale events from a closed/unknown session do not throw", async () => {
	const h = await startHarness();
	try {
		const client = await connectExtensionClient(h.socketPath);
		client.send({ type: "message_delta", sessionId: "ghost", kind: "text", delta: "x" });
		client.send(helloFrame("sess-ok"));
		await waitFor(() => h.hellos.length === 1);
		// event for a different session is still routed (registry filters by connection)
		client.send({ type: "message_delta", sessionId: "ghost", kind: "text", delta: "x" });
		await waitFor(() => h.events.length === 1);
		assert.equal(h.events[0].event.sessionId, "ghost");
	} finally {
		await h.cleanup();
	}
});

test("listen replaces nothing and close removes the socket", async () => {
	const dir = makeTempDir("pi-web-ext-");
	const socketPath = join(dir, "a.sock");
	mkdirSync(join(dir, "unused"), { recursive: true });
	const server = new ExtensionServer({ socketPath, log: NOOP_LOGGER });
	await server.listen();
	await server.close();
	assert.equal(statSync(dir) !== null, true);
	const second = new ExtensionServer({ socketPath, log: NOOP_LOGGER });
	await second.listen();
	await second.close();
	removeDir(dir);
});


test("queue: the `queue` event passes the whitelist and snapshot.queue is normalized", async () => {
	const h = await startHarness();
	try {
		const client = await connectExtensionClient(h.socketPath);
		client.send(helloFrame("sess-q"));
		await waitFor(() => h.hellos.length === 1);

		// snapshot with a queue mirror: lists kept, junk dropped
		client.send({
			type: "snapshot",
			sessionId: "sess-q",
			reason: "hello",
			entries: [],
			leafId: null,
			state: "busy",
			compaction: null,
			model: null,
			thinkingLevel: null,
			contextUsage: null,
			title: null,
			sessionFile: null,
			queue: { steering: ["steer one", 42], followUp: ["later"] },
		});
		await waitFor(() => h.snapshots.length === 1);
		assert.deepEqual(h.snapshots[0].snapshot.queue, { steering: ["steer one"], followUp: ["later"] });

		// a snapshot without a queue (older extension) leaves the field absent
		client.send({
			type: "snapshot",
			sessionId: "sess-q",
			reason: "request",
			entries: [],
			leafId: null,
			state: "idle",
			compaction: null,
			model: null,
			thinkingLevel: null,
			contextUsage: null,
			title: null,
			sessionFile: null,
		});
		await waitFor(() => h.snapshots.length === 2);
		assert.equal("queue" in h.snapshots[1].snapshot, false);

		// the `queue` live event is no longer dropped as an unknown type
		client.send({ type: "queue", sessionId: "sess-q", steering: ["steer one"], followUp: [] });
		client.send({ type: "queue", sessionId: "sess-q", steering: Array.from({ length: 25 }, (_, i) => `s${i}`), followUp: [] });
		await waitFor(() => h.events.length === 2);
		assert.equal(h.events[0].event.type, "queue");
		assert.deepEqual((h.events[0].event as any).steering, ["steer one"]);
		assert.equal((h.events[0].event as any).sessionId, "sess-q");
		// event payloads are forwarded as-is (the registry normalizes them again)
		assert.equal(((h.events[1].event as any).steering as string[]).length, 25);

		client.close();
		await h.server.close();
	} finally {
		await h.cleanup();
	}
});
