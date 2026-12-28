import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { backoffDelay, Connection, encodeFrame, NdjsonDecoder, type ConnectionStatus } from "./connection.ts";
import { createFakeDaemon, waitFor } from "./testing.ts";

function tempDir(t: test.TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-web-conn-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("backoffDelay doubles from base and caps at max", () => {
	assert.equal(backoffDelay(1), 500);
	assert.equal(backoffDelay(2), 1000);
	assert.equal(backoffDelay(3), 2000);
	assert.equal(backoffDelay(4), 4000);
	assert.equal(backoffDelay(5), 5000);
	assert.equal(backoffDelay(6), 5000);
	assert.equal(backoffDelay(100), 5000);
	assert.deepEqual([1, 2, 3, 4, 5].map((n) => backoffDelay(n, 10, 30)), [10, 20, 30, 30, 30]);
	assert.equal(backoffDelay(0), 500);
});

test("encodeFrame emits one JSON object per line", () => {
	assert.equal(encodeFrame({ type: "ping" }), '{"type":"ping"}\n');
});

test("NdjsonDecoder handles fragmentation, coalescing, CRLF and empty lines", () => {
	const decoder = new NdjsonDecoder({ maxFrameBytes: 1024 });
	assert.deepEqual(decoder.push('{"type":"a"'), []);
	assert.deepEqual(decoder.push(',"n":1}\n{"type":"b"}\n{"type":"c'), ['{"type":"a","n":1}', '{"type":"b"}']);
	assert.deepEqual(decoder.push('"}\r\n\n\n{"type":"d"}\n'), ['{"type":"c"}', '{"type":"d"}']);
	assert.deepEqual(decoder.push(""), []);
});

test("NdjsonDecoder drops oversized lines and keeps parsing afterwards", () => {
	const dropped: number[] = [];
	const decoder = new NdjsonDecoder({ maxFrameBytes: 32, onOversize: (bytes) => dropped.push(bytes) });
	// Oversized complete line in one chunk
	assert.deepEqual(decoder.push(`{"type":"big","x":"${"x".repeat(80)}"}\n{"type":"ok"}\n`), ['{"type":"ok"}']);
	assert.equal(dropped.length, 1);
	assert.ok((dropped[0] ?? 0) > 32);

	// Oversized line split across chunks: discard until the newline, keep the next line
	assert.deepEqual(decoder.push('{"type":"big2","x":"'), []);
	assert.deepEqual(decoder.push("y".repeat(200)), []);
	assert.deepEqual(decoder.push('"}\n{"type":"after"}\n'), ['{"type":"after"}']);
	assert.equal(dropped.length, 2);

	// A line exactly at the limit is kept
	const exact = JSON.stringify({ t: "z".repeat(20) });
	assert.ok(Buffer.byteLength(exact) <= 32);
	assert.deepEqual(decoder.push(`${exact}\n`), [exact]);

	decoder.reset();
	assert.deepEqual(decoder.push('{"type":"after-reset"}\n'), ['{"type":"after-reset"}']);
});

test("Connection connects, calls onOpen, receives frames and skips malformed/oversized ones", async (t) => {
	const daemon = createFakeDaemon();
	await daemon.listen();
	t.after(async () => {
		await daemon.close();
		daemon.cleanup();
	});

	const received: Record<string, unknown>[] = [];
	const messages: unknown[] = [];
	const statuses: ConnectionStatus[] = [];
	const connection = new Connection({
		socketPath: daemon.socketPath,
		reconnectBaseMs: 10,
		reconnectMaxMs: 40,
		maxFrameBytes: 96,
		onOpen: () => {
			connection.send({ type: "hello", open: true });
		},
		onMessage: (message) => {
			received.push(message as Record<string, unknown>);
			messages.push(message);
		},
		onStatusChange: (status) => statuses.push(status),
	});
	t.after(() => connection.stop());

	assert.equal(connection.connected, false);
	assert.equal(connection.send({ type: "before-connect" }), false);

	connection.start();
	const serverConn = await daemon.waitForConnection(1);
	await waitFor(() => daemon.recorded.some((entry) => entry.frame.type === "hello"));
	assert.equal(connection.connected, true);
	assert.deepEqual(statuses, ["connecting", "connected"]);

	// hello was written by onOpen
	const hello = daemon.recorded.find((entry) => entry.frame.type === "hello");
	assert.deepEqual(hello?.frame, { type: "hello", open: true });

	// Server → client: fragmented + coalesced frames in one write sequence
	serverConn.socket.write('{"type":"first","n":1}\n{"type":"sec');
	await waitFor(() => received.some((frame) => frame.type === "first"));
	serverConn.socket.write('ond","n":2}\n');
	await waitFor(() => received.some((frame) => frame.type === "second"));

	// Malformed line and non-object frame are skipped; connection stays open
	serverConn.socket.write('not-json\n[1,2,3]\n{"type":"third"}\n');
	await waitFor(() => received.some((frame) => frame.type === "third"));

	// Oversized frame (single chunk) is dropped, next line still delivered
	serverConn.socket.write(`{"type":"huge","blob":"${"x".repeat(200)}"}\n{"type":"after-huge"}\n`);
	await waitFor(() => received.some((frame) => frame.type === "after-huge"));
	assert.equal(received.some((frame) => frame.type === "huge"), false);

	// Oversized frame split across chunks
	serverConn.socket.write('{"type":"huge2","blob":"');
	serverConn.socket.write(`${"y".repeat(200)}`);
	serverConn.socket.write('"}\n{"type":"after-huge2"}\n');
	await waitFor(() => received.some((frame) => frame.type === "after-huge2"));
	assert.equal(received.some((frame) => frame.type === "huge2"), false);

	// Still connected and can send
	assert.equal(connection.connected, true);
	assert.equal(connection.send({ type: "ping", id: "p1" }), true);
	await waitFor(() => daemon.recorded.some((entry) => entry.frame.type === "ping"));
});

test("Connection retries with backoff and resets backoff after a successful connect", async (t) => {
	const dir = tempDir(t);
	const socketPath = join(dir, "agent.sock");
	const retries: number[] = [];
	const statuses: ConnectionStatus[] = [];
	let opens = 0;
	let messagesSeen = 0;

	const connection = new Connection({
		socketPath,
		reconnectBaseMs: 10,
		reconnectMaxMs: 30,
		onOpen: () => {
			opens += 1;
		},
		onMessage: () => {
			messagesSeen += 1;
		},
		onStatusChange: (status) => statuses.push(status),
		onRetryScheduled: (delayMs) => retries.push(delayMs),
	});
	t.after(() => connection.stop());

	connection.start();
	assert.equal(connection.status, "connecting");

	// No daemon yet: retries schedule with 10, 20, 30 (capped) ...
	await waitFor(() => retries.length >= 3, 2000);
	assert.deepEqual(retries.slice(0, 3), [10, 20, 30]);
	assert.equal(connection.connected, false);
	assert.equal(connection.status, "retrying");
	assert.ok(statuses.includes("connecting"));
	assert.ok(statuses.includes("retrying"));

	// Same error text keeps status stable and records lastError
	await waitFor(() => retries.length >= 5, 2000);
	for (const value of retries) assert.ok(value === 10 || value === 20 || value === 30);
	assert.ok(connection.lastError && /ENOENT|connect/i.test(connection.lastError));

	// Now start the daemon: the next retry connects
	const daemon = createFakeDaemon(socketPath);
	await daemon.listen();
	t.after(async () => {
		await daemon.close();
		daemon.cleanup();
	});
	await waitFor(() => connection.connected, 2000);
	assert.equal(opens, 1);
	assert.equal(connection.status, "connected");
	assert.equal(connection.lastError, undefined);

	// Connection accepted and inbound data works
	const firstConnection = await daemon.waitForConnection(1);
	firstConnection.socket.write('{"type":"tick"}\n');
	await waitFor(() => messagesSeen === 1);

	// Server drops the connection: backoff resets to the base delay (10)
	const retriesBeforeDrop = retries.length;
	daemon.closeConnection(0);
	await waitFor(() => retries.length > retriesBeforeDrop, 2000);
	assert.equal(retries[retriesBeforeDrop], 10);

	// Reconnect succeeds while the server is still listening
	await daemon.waitForConnection(2, 2000);
	await waitFor(() => connection.connected && opens === 2, 2000);
});

test("Connection stop() stops retrying and stays stopped; reconnectNow reconnects immediately", async (t) => {
	const dir = tempDir(t);
	const socketPath = join(dir, "agent.sock");
	let retriesAfterStop = 0;
	let stopped = false;
	let opens = 0;
	const connection = new Connection({
		socketPath,
		reconnectBaseMs: 10,
		reconnectMaxMs: 20,
		onOpen: () => {
			opens += 1;
		},
		onStatusChange: (status) => {
			if (status === "stopped") stopped = true;
		},
		onRetryScheduled: () => {
			if (stopped) retriesAfterStop += 1;
		},
	});
	t.after(() => connection.stop());

	connection.start();
	await waitFor(() => stopped === false && connection.status === "retrying", 1000);
	connection.stop();
	assert.equal(connection.status, "stopped");
	assert.equal(connection.connected, false);
	const retriesAtStop = retriesAfterStop;
	await delay(60);
	assert.equal(retriesAfterStop, retriesAtStop, "no retries after stop()");
	assert.equal(connection.send({ type: "x" }), false);

	// Manual reconnect after the daemon appears
	const daemon = createFakeDaemon(socketPath);
	await daemon.listen();
	t.after(async () => {
		await daemon.close();
		daemon.cleanup();
	});
	stopped = false;
	connection.reconnectNow();
	await daemon.waitForConnection(1, 2000);
	await waitFor(() => connection.connected && opens === 1, 2000);

	// stop() while connected closes the socket and never retries
	connection.stop();
	await waitFor(() => daemon.connections[0]?.closed === true, 1000);
	assert.equal(connection.status, "stopped");
	assert.equal(connection.connected, false);
});
