import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOOP_LOGGER } from "../src/log.ts";
import {
	PanelManager,
	parsePanelFrame,
	validatePanelDescriptor,
	type PanelDescriptor,
	type PanelSubscriber,
} from "../src/panels.ts";
import { makePanelFrame, makeTempDir, removeDir, startFakePanelServer, waitFor } from "./helpers.ts";

function baseDescriptor(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
	return {
		proto: 1,
		id: "pi-panel.sidebar",
		title: "Agents",
		provider: "pi-panel",
		panelProto: "pi-panel/sidebar@1",
		transport: { kind: "uds-ndjson", path: "/tmp/does-not-matter.sock" },
		pid: process.pid,
		updatedAt: 1_750_000_000_000,
		defaultWidth: 34,
		...overrides,
	};
}

const alwaysAlive = () => true;
const socketAlways = () => true;

test("validatePanelDescriptor accepts valid descriptors and rejects invalid ones", () => {
	const now = 1_750_000_000_000;
	const valid = validatePanelDescriptor(baseDescriptor(), now, { isPidAlive: alwaysAlive, socketExists: socketAlways });
	assert.ok(valid);
	assert.equal(valid?.id, "pi-panel.sidebar");
	assert.equal(valid?.title, "Agents");
	assert.equal(valid?.panelProto, "pi-panel/sidebar@1");
	assert.deepEqual(valid?.transport, { kind: "uds-ndjson", path: "/tmp/does-not-matter.sock" });
	assert.equal(valid?.defaultWidth, 34);
	assert.equal(valid?.storeDir, undefined);

	const withExtras = validatePanelDescriptor(
		baseDescriptor({ storeDir: "/run/store", tmuxServerId: "default", title: "  ", defaultWidth: 40 }),
		now,
		{ isPidAlive: alwaysAlive, socketExists: socketAlways },
	);
	assert.equal(withExtras?.title, "pi-panel.sidebar"); // blank title falls back to id
	assert.equal(withExtras?.storeDir, "/run/store");
	assert.equal(withExtras?.tmuxServerId, "default");
	assert.equal(withExtras?.defaultWidth, 40);

	const reject = (raw: unknown) => assert.equal(validatePanelDescriptor(raw, now, { isPidAlive: alwaysAlive, socketExists: socketAlways }), null);
	reject(null);
	reject("string");
	reject(baseDescriptor({ proto: 2 }));
	reject(baseDescriptor({ panelProto: "pi-panel/sidebar@2" }));
	reject(baseDescriptor({ panelProto: "other/panel@1" }));
	reject(baseDescriptor({ id: "bad id!" }));
	reject(baseDescriptor({ id: "" }));
	reject(baseDescriptor({ provider: "" }));
	reject(baseDescriptor({ transport: { kind: "tcp", path: "/x" } }));
	reject(baseDescriptor({ transport: { kind: "uds-ndjson", path: "" } }));
	reject(baseDescriptor({ pid: 0 }));
	reject(baseDescriptor({ updatedAt: "now" }));
	// stale (> 60s) and wildly future timestamps
	reject(baseDescriptor({ updatedAt: now - 61_000 }));
	reject(baseDescriptor({ updatedAt: now + 61_000 }));
	assert.ok(validatePanelDescriptor(baseDescriptor({ updatedAt: now - 59_000 }), now, { isPidAlive: alwaysAlive, socketExists: socketAlways }));

	// pid dead
	assert.equal(validatePanelDescriptor(baseDescriptor(), now, { isPidAlive: () => false, socketExists: socketAlways }), null);
	// socket missing
	assert.equal(validatePanelDescriptor(baseDescriptor(), now, { isPidAlive: alwaysAlive, socketExists: () => false }), null);
	// custom TTL
	assert.equal(
		validatePanelDescriptor(baseDescriptor({ updatedAt: now - 5000 }), now, { ttlMs: 1000, isPidAlive: alwaysAlive, socketExists: socketAlways }),
		null,
	);
});

test("parsePanelFrame sanitizes wire frames", () => {
	const frame = parsePanelFrame({
		t: "frame",
		seq: 7,
		width: 40,
		totalRows: 3,
		animating: true,
		collapsed: ["a", 5, "b"],
		rows: [{ text: "one", agentId: "a" }, { text: 5 }, { nope: true }, { text: "two", focused: "x", animating: true }],
		hits: [
			{ row: 0, kind: "toggle", agentId: "a", paneId: "%1" },
			{ row: 1, kind: "jump", agentId: "b", windowId: "@2", serverId: "s" },
			{ row: 2, kind: "bogus", agentId: "c" },
			{ row: 3, kind: "toggle" },
		],
		agents: [{ agentId: "a", paneId: "%1" }, { paneId: "%2" }],
		activePaneByWindow: { "@1": "%1" },
		storeRecordCount: 4,
	});
	assert.ok(frame);
	assert.equal(frame?.seq, 7);
	assert.equal(frame?.width, 40);
	assert.equal(frame?.totalRows, 3);
	assert.equal(frame?.animating, true);
	assert.deepEqual(frame?.collapsed, ["a", "b"]);
	assert.equal(frame?.rows.length, 2);
	assert.deepEqual(frame?.rows[0], { text: "one", agentId: "a" });
	assert.deepEqual(frame?.rows[1], { text: "two", focused: "x", animating: true });
	assert.equal(frame?.hits.length, 2);
	assert.deepEqual(frame?.hits[0], { row: 0, kind: "toggle", agentId: "a", paneId: "%1" });
	assert.deepEqual(frame?.hits[1], { row: 1, kind: "jump", agentId: "b", windowId: "@2", serverId: "s" });
	assert.deepEqual(frame?.agents, [{ agentId: "a", paneId: "%1" }]);
	assert.equal(frame?.storeRecordCount, 4);

	const minimal = parsePanelFrame({ t: "frame", rows: [], hits: [], agents: [] });
	assert.equal(minimal?.totalRows, 0);
	assert.equal(minimal?.animating, false);
});

class RecordingPanelSub implements PanelSubscriber {
	events: Array<{ event: string; data: any }> = [];
	closed = false;
	send(event: string, data: unknown): void {
		this.events.push({ event, data });
	}
	close(): void {
		this.closed = true;
	}
	find(event: string): any[] {
		return this.events.filter((e) => e.event === event).map((e) => e.data);
	}
}

async function startManager(panelsDir: string, overrides: Partial<ConstructorParameters<typeof PanelManager>[0]> = {}): Promise<PanelManager> {
	const manager = new PanelManager({
		panelsDir,
		log: NOOP_LOGGER,
		rescanIntervalMs: 150,
		pingIntervalMs: 60_000,
		reconnectBaseMs: 30,
		reconnectMaxMs: 120,
		...overrides,
	});
	manager.start();
	return manager;
}

test("panel manager connects, caches frames, fans out and forwards actions", async () => {
	const root = makeTempDir("pi-web-panels-");
	const panelsDir = join(root, "panels");
	mkdirSync(panelsDir, { recursive: true });
	const panel = await startFakePanelServer(panelsDir, { defaultWidth: 38 });
	const manager = await startManager(panelsDir);
	try {
		await waitFor(() => manager.list().length === 1 && manager.list()[0].available === true, 4000);
		const status = manager.get("pi-panel.sidebar");
		assert.equal(status?.available, true);
		assert.equal(status?.descriptor.title, "Agents");
		assert.equal(status?.error, undefined);

		// hello handshake from the daemon
		await waitFor(() => panel.hellos.length === 1);
		assert.deepEqual(panel.hellos[0], {
			t: "hello",
			proto: 1,
			client: "webui",
			allSessions: true,
			width: 38,
			color: false,
		});

		// frame cached and delivered
		await waitFor(() => manager.latestFrame("pi-panel.sidebar") !== null, 2000);
		const frame = manager.latestFrame("pi-panel.sidebar")!;
		assert.equal(frame.rows.length, 2);
		assert.equal(frame.hits[0].kind, "toggle");
		assert.equal(frame.agents[0].agentId, "sess-1");

		const sub = new RecordingPanelSub();
		const unsubscribe = manager.subscribe("pi-panel.sidebar", sub);
		panel.sendFrame({ seq: 2, totalRows: 1, rows: [{ text: "Updated" }], hits: [], agents: [] });
		await waitFor(() => sub.find("frame").length === 1, 2000);
		assert.equal(sub.find("frame")[0].seq, 2);
		assert.equal(sub.find("frame")[0].rows[0].text, "Updated");

		// actions forwarded verbatim
		assert.deepEqual(manager.action("pi-panel.sidebar", { t: "resize", width: 50 }), { ok: true });
		assert.deepEqual(manager.action("pi-panel.sidebar", { t: "toggle", agentId: "sess-1" }), { ok: true });
		assert.deepEqual(manager.action("pi-panel.sidebar", { t: "ping" }), { ok: true });
		await waitFor(() => panel.messages.some((m) => m.t === "resize"), 2000);
		assert.ok(panel.messages.some((m) => m.t === "resize" && m.width === 50));
		assert.ok(panel.messages.some((m) => m.t === "toggle" && m.agentId === "sess-1"));
		assert.ok(panel.messages.some((m) => m.t === "ping"));

		// validation / errors
		const missing = manager.action("nope", { t: "ping" });
		assert.equal(missing.ok, false);
		if (!missing.ok) assert.equal(missing.status, 404);
		const badResize = manager.action("pi-panel.sidebar", { t: "resize", width: 2 });
		assert.equal(badResize.ok, false);
		if (!badResize.ok) assert.equal(badResize.status, 400);
		const badToggle = manager.action("pi-panel.sidebar", { t: "toggle" });
		assert.equal(badToggle.ok, false);
		if (!badToggle.ok) assert.equal(badToggle.status, 400);
		const badAction = manager.action("pi-panel.sidebar", { t: "explode" });
		assert.equal(badAction.ok, false);
		if (!badAction.ok) assert.equal(badAction.status, 400);

		// descriptor removal → feed stopped, subscriber notified unavailable
		panel.cleanup();
		await waitFor(() => manager.list().length === 0, 3000);
		assert.equal(sub.find("panel").at(-1).available, false);
		unsubscribe();

		// rescan is idempotent
		await manager.rescan();
		assert.equal(manager.list().length, 0);
	} finally {
		manager.stop();
		await panel.close().catch(() => {});
		removeDir(root);
	}
});

test("stale descriptors (old updatedAt, dead pid, bad proto) are ignored; unavailability yields 502", async () => {
	const root = makeTempDir("pi-web-panels-");
	const panelsDir = join(root, "panels");
	mkdirSync(panelsDir, { recursive: true });
	// silent panel: accepts the UDS connection but never sends hello_ok
	const silent = await startFakePanelServer(panelsDir, { id: "pi-panel.silent", title: "Silent", silent: true });
	const manager = await startManager(panelsDir);
	try {
		await waitFor(() => manager.list().length === 1, 3000);
		const status = manager.get("pi-panel.silent");
		assert.ok(status);
		assert.equal(status?.available, false);
		const act = manager.action("pi-panel.silent", { t: "ping" });
		assert.equal(act.ok, false);
		if (!act.ok) assert.equal(act.status, 502);

		// stale descriptor written on disk is ignored by the scanner
		const stalePath = join(panelsDir, "pi-panel.stale.json");
		writeFileSync(
			stalePath,
			JSON.stringify({
				proto: 1,
				id: "pi-panel.stale",
				title: "Stale",
				provider: "pi-panel",
				panelProto: "pi-panel/sidebar@1",
				transport: { kind: "uds-ndjson", path: silent.socketPath },
				pid: process.pid,
				updatedAt: Date.now() - 120_000,
			}),
		);
		const deadPidPath = join(panelsDir, "pi-panel.dead.json");
		writeFileSync(
			deadPidPath,
			JSON.stringify({
				proto: 1,
				id: "pi-panel.dead",
				title: "Dead",
				provider: "pi-panel",
				panelProto: "pi-panel/sidebar@1",
				transport: { kind: "uds-ndjson", path: silent.socketPath },
				pid: 999999,
				updatedAt: Date.now(),
			}),
		);
		const badProtoPath = join(panelsDir, "pi-panel.bad.json");
		writeFileSync(badProtoPath, JSON.stringify({ ...JSON.parse(JSON.stringify(manager.get("pi-panel.silent")!.descriptor)), id: "pi-panel.bad", panelProto: "other/proto@9" }));
		const garbagePath = join(panelsDir, "garbage.json");
		writeFileSync(garbagePath, "{not json");
		for (const p of [stalePath, deadPidPath, badProtoPath, garbagePath]) utimesSync(p, new Date(), new Date());

		await waitFor(() => manager.list().length === 1, 3000);
		await manager.rescan();
		assert.deepEqual(
			manager.list().map((p) => p.descriptor.id),
			["pi-panel.silent"],
		);
	} finally {
		manager.stop();
		await silent.close().catch(() => {});
		removeDir(root);
	}
});

test("panel reconnects with backoff when the panel restarts", async () => {
	const root = makeTempDir("pi-web-panels-");
	const panelsDir = join(root, "panels");
	mkdirSync(panelsDir, { recursive: true });
	const panel = await startFakePanelServer(panelsDir);
	const manager = await startManager(panelsDir);
	try {
		await waitFor(() => manager.get("pi-panel.sidebar")?.available === true, 3000);
		const firstConnections = panel.connectionCount;
		// simulate the panel daemon restarting: drop client connections and re-accept
		panel.hellos.length = 0;
		panel.sendRaw({ t: "bye", reason: "restart" });
		await waitFor(() => panel.connectionCount > firstConnections, 3000);
		await waitFor(() => manager.get("pi-panel.sidebar")?.available === true, 3000);
		assert.ok(panel.hellos.length >= 1);
		assert.equal(panel.hellos[0].client, "webui");
	} finally {
		manager.stop();
		await panel.close().catch(() => {});
		removeDir(root);
	}
});

test("panel manager handles missing panels dir gracefully", async () => {
	const root = makeTempDir("pi-web-panels-");
	const panelsDir = join(root, "does", "not", "exist");
	const manager = new PanelManager({ panelsDir, log: NOOP_LOGGER, rescanIntervalMs: 60_000 });
	manager.start();
	try {
		await waitFor(() => join(panelsDir, "") !== "", 500);
		assert.deepEqual(manager.list(), []);
		assert.equal(manager.get("x"), null);
		assert.equal(manager.latestFrame("x"), null);
	} finally {
		manager.stop();
		removeDir(root);
	}
});

const _descriptorTypeCheck: PanelDescriptor | null = null;
void _descriptorTypeCheck;
void makePanelFrame;
