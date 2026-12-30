import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StatusStore } from "../../pi-status/store.ts";
import type { WebCard } from "../../pi-status/web-card.ts";
import { activate, type StatuslinePayload } from "./server.ts";

const webCard: WebCard = {
	version: 1,
	lines: [
		{
			left: [{ key: "model", source: "model.id", text: "m", color: "122;162;247", group: 0, priority: 95 }],
			right: [{ key: "branch", source: "footer.branch", text: "main", color: "158;206;106", group: 0, priority: 60 }],
		},
	],
};

interface ClientCapture {
	query: Record<string, string>;
	events: Array<{ event: string; data: unknown }>;
	closed: boolean;
	send(event: string, data: unknown): void;
	onClose(cb: () => void): void;
	close(): void;
}

function makeClient(query: Record<string, string>): ClientCapture {
	const closeCbs: Array<() => void> = [];
	const client: ClientCapture = {
		query,
		events: [],
		closed: false,
		send(event, data) {
			client.events.push({ event, data });
		},
		onClose(cb) {
			closeCbs.push(cb);
		},
		close() {
			client.closed = true;
			for (const cb of closeCbs) cb();
		},
	};
	return client;
}

function clientLog(client: ClientCapture): StatuslinePayload[] {
	return client.events.filter((entry) => entry.event === "statusline").map((entry) => entry.data as StatuslinePayload);
}

async function waitFor(fn: () => boolean, timeoutMs = 1000): Promise<void> {
	const start = Date.now();
	while (!fn()) {
		if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

test("statusline stream matches by session/pid and updates on store writes", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-statusline-plugin-"));
	const storeDir = join(root, "statusline");
	const saved = process.env.PI_STATUSLINE_WEB_STORE_DIR;
	process.env.PI_STATUSLINE_WEB_STORE_DIR = storeDir;
	const store = new StatusStore(storeDir);
	let dispose: (() => void) | undefined;
	let handler:
		| ((client: ClientCapture, req: { method: string; path: string; query: Record<string, string> }) => void | (() => void))
		| undefined;
	const ctx = {
		name: "pi-statusline.footer",
		version: "0.1.0",
		log: { debug() {}, info() {}, warn() {}, error() {} },
		rpc: { register() { return () => {}; } },
		events: {
			stream(_name: string, h: typeof handler) {
				handler = h;
				return () => {};
			},
		},
	};
	dispose = await activate(ctx as never);
	assert.ok(handler, "statusline stream registered");
	t.after(() => {
		try { dispose?.(); } catch { /* ignore */ }
		try { store.close(); } catch { /* ignore */ }
		if (saved === undefined) delete process.env.PI_STATUSLINE_WEB_STORE_DIR;
		else process.env.PI_STATUSLINE_WEB_STORE_DIR = saved;
		rmSync(root, { recursive: true, force: true });
	});

	const pid = process.pid;
	store.publish({
		sessionId: "session-a",
		state: "idle",
		cwd: "/work/a",
		card: { width: 1, lines: [], web: webCard },
	});
	const client = makeClient({ sessionId: "session-a", pid: String(pid) });
	const req = { method: "GET", path: "/api/plugins/pi-statusline.footer/events/statusline", query: { sessionId: "session-a", pid: String(pid) } };
	const stop = handler!(client, req);
	assert.equal(clientLog(client).length, 1);
	assert.deepEqual(clientLog(client)[0]?.web, webCard);
	assert.equal(clientLog(client)[0]?.sessionId, "session-a");

	const updated: WebCard = {
		version: 1,
		lines: [{
			left: [{ key: "model", source: "model.id", text: "m2", color: "122;162;247", group: 0, priority: 95 }],
		}],
	};
	store.publish({
		sessionId: "session-a",
		state: "gen",
		cwd: "/work/a",
		card: { width: 1, lines: [], web: updated },
	});
	await waitFor(() => clientLog(client).some((p) => p.web?.lines[0]?.left?.[0]?.text === "m2"));
	assert.equal(clientLog(client).at(-1)?.state, "gen");
	stop?.();
	client.close();

	const missing = makeClient({ sessionId: "session-none" });
	const stopMissing = handler!(missing, { ...req, query: { sessionId: "session-none" } });
	assert.equal(clientLog(missing).length, 1);
	assert.equal(clientLog(missing)[0]?.web, null);
	stopMissing?.();
	missing.close();
});

interface StreamHarness {
	storeDir: string;
	root: string;
	handler: (client: ClientCapture, req: { method: string; path: string; query: Record<string, string> }) => void | (() => void);
	cleanup(): void;
}

async function withStream(t: { after(fn: () => void): void }): Promise<StreamHarness> {
	const root = mkdtempSync(join(tmpdir(), "pi-statusline-plugin-"));
	const storeDir = join(root, "statusline");
	const saved = process.env.PI_STATUSLINE_WEB_STORE_DIR;
	process.env.PI_STATUSLINE_WEB_STORE_DIR = storeDir;
	let dispose: (() => void) | undefined;
	let handler: StreamHarness["handler"] | undefined;
	const ctx = {
		name: "pi-statusline.footer",
		version: "0.1.0",
		log: { debug() {}, info() {}, warn() {}, error() {} },
		rpc: { register() { return () => {}; } },
		events: {
			stream(_name: string, h: typeof handler) {
				handler = h;
				return () => {};
			},
		},
	};
	dispose = await activate(ctx as never);
	assert.ok(handler, "statusline stream registered");
	const cleanup = (): void => {
		try { dispose?.(); } catch { /* ignore */ }
		if (saved === undefined) delete process.env.PI_STATUSLINE_WEB_STORE_DIR;
		else process.env.PI_STATUSLINE_WEB_STORE_DIR = saved;
		rmSync(root, { recursive: true, force: true });
	};
	t.after(cleanup);
	return { storeDir, root, handler: handler!, cleanup };
}

test("statusline stream ignores records whose pid is dead", async (t) => {
	const h = await withStream(t);
	const deadPid = spawnSync(process.execPath, ["-e", ""]).pid!;
	writeFileSync(
		join(h.storeDir, `${deadPid}.json`),
		`${JSON.stringify({
			version: 1,
			pid: deadPid,
			sessionId: "session-dead",
			state: "idle",
			updatedAt: Date.now(),
			card: { width: 1, lines: [], web: webCard },
		})}\n`,
	);
	const client = makeClient({ sessionId: "session-dead", pid: String(deadPid) });
	const stop = h.handler(client, {
		method: "GET",
		path: "/api/plugins/pi-statusline.footer/events/statusline",
		query: { sessionId: "session-dead", pid: String(deadPid) },
	});
	assert.equal(clientLog(client).length, 1);
	assert.equal(clientLog(client)[0]?.web, null, "dead pid record is filtered out");
	assert.equal(clientLog(client)[0]?.state, null);
	stop?.();
	client.close();
});

test("statusline stream returns no web card when sessionId and pid belong to different records", async (t) => {
	const h = await withStream(t);
	const store = new StatusStore(h.storeDir);
	store.publish({
		sessionId: "new-session",
		state: "idle",
		cwd: "/work/new",
		card: { width: 1, lines: [], web: webCard },
	});
	store.close();
	const client = makeClient({ sessionId: "old-session", pid: String(process.pid) });
	const stop = h.handler(client, {
		method: "GET",
		path: "/api/plugins/pi-statusline.footer/events/statusline",
		query: { sessionId: "old-session", pid: String(process.pid) },
	});
	assert.equal(clientLog(client).length, 1);
	assert.equal(clientLog(client)[0]?.web, null, "reused pid must not leak the new session's card");
	stop?.();
	client.close();
});

test("activate rejects and cleans up when stream registration fails", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-statusline-plugin-fail-"));
	const saved = process.env.PI_STATUSLINE_WEB_STORE_DIR;
	process.env.PI_STATUSLINE_WEB_STORE_DIR = join(root, "statusline");
	t.after(() => {
		if (saved === undefined) delete process.env.PI_STATUSLINE_WEB_STORE_DIR;
		else process.env.PI_STATUSLINE_WEB_STORE_DIR = saved;
		rmSync(root, { recursive: true, force: true });
	});
	const ctx = {
		name: "pi-statusline.footer",
		version: "0.1.0",
		log: { debug() {}, info() {}, warn() {}, error() {} },
		rpc: { register() { return () => {}; } },
		events: {
			stream() {
				throw new Error("stream already registered");
			},
		},
	};
	await assert.rejects(() => activate(ctx as never), /stream already registered/);
});

test("statusline payload carries renderState, falling back to state for older records", async (t) => {
	const h = await withStream(t);
	const store = new StatusStore(h.storeDir);
	store.publish({
		sessionId: "session-waiting",
		state: "done",
		renderState: "waiting",
		cwd: "/work/wait",
		card: { width: 1, lines: [], web: webCard },
	});
	store.close();
	const pid = String(process.pid);
	const client = makeClient({ sessionId: "session-waiting", pid });
	const stop = h.handler(client, {
		method: "GET",
		path: "/api/plugins/pi-statusline.footer/events/statusline",
		query: { sessionId: "session-waiting", pid },
	});
	const waiting = clientLog(client)[0];
	assert.equal(waiting?.state, "done", "the primary state is unchanged");
	assert.equal(waiting?.renderState, "waiting");
	stop?.();
	client.close();

	// A record written by an older pi-statusline has no renderState at all.
	writeFileSync(
		join(h.storeDir, `${process.pid}.json`),
		`${JSON.stringify({
			version: 1,
			pid: process.pid,
			sessionId: "session-legacy",
			state: "gen",
			updatedAt: Date.now(),
			card: { width: 1, lines: [], web: webCard },
		})}\n`,
	);
	const legacy = makeClient({ sessionId: "session-legacy", pid });
	const stopLegacy = h.handler(legacy, {
		method: "GET",
		path: "/api/plugins/pi-statusline.footer/events/statusline",
		query: { sessionId: "session-legacy", pid },
	});
	const legacyPayload = clientLog(legacy)[0];
	assert.equal(legacyPayload?.renderState, "gen", "no renderState → falls back to state");
	stopLegacy?.();
	legacy.close();
});
