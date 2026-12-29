import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { ProcessStatusRecord } from "../../pi-status/store.ts";
import type { WebCard } from "../../pi-status/web-card.ts";
import { activate, type FrameContent } from "./server.ts";

interface StreamClientCapture {
	query: Record<string, string>;
	frames: FrameContent[];
	closed: boolean;
	send(event: string, data: unknown): void;
	onClose(callback: () => void): void;
	close(): void;
}

function makeClient(query: Record<string, string> = {}): StreamClientCapture {
	const closeCallbacks: Array<() => void> = [];
	const client: StreamClientCapture = {
		query,
		frames: [],
		closed: false,
		send(event, data) {
			if (event === "frame") client.frames.push(data as FrameContent);
		},
		onClose(callback) {
			closeCallbacks.push(callback);
		},
		close() {
			client.closed = true;
			for (const callback of closeCallbacks) callback();
		},
	};
	return client;
}

function makeRecord(overrides: Partial<ProcessStatusRecord> & Pick<ProcessStatusRecord, "pid" | "sessionId" | "state" | "updatedAt">): ProcessStatusRecord {
	return {
		version: 1,
		...overrides,
	};
}

test("auto scope matches the tmux sidebar scope and all scope returns every record", async (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-panel-web-plugin-"));
	const agentDir = join(root, "agent");
	const storeDir = join(root, "store");
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(storeDir, { recursive: true });
	writeFileSync(join(agentDir, "pi-panel.json"), JSON.stringify({ store: { directory: storeDir } }));
	const savedAgentDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	const children = [
		spawn("sleep", ["30"]),
		spawn("sleep", ["30"]),
		spawn("sleep", ["30"]),
		spawn("sleep", ["30"]),
	];
	const pids = children.map((child) => child.pid as number);
	let dispose: (() => void) | undefined;
	t.after(async () => {
		try {
			dispose?.();
		} catch {
			// ignore
		}
		for (const child of children) child.kill();
		if (savedAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = savedAgentDir;
		rmSync(root, { recursive: true, force: true });
	});

	const webCard: WebCard = {
		version: 1,
		lines: [
			{
				left: [
					{ key: "cwd", source: "session.cwd", text: "~/demo", color: "194;202;245", group: 0, priority: 100 },
				],
				right: [
					{ key: "branch", source: "footer.branch", text: "main", color: "158;206;106", group: 0, priority: 60 },
				],
			},
		],
	};
	const records: ProcessStatusRecord[] = [
		makeRecord({
			pid: pids[0]!,
			sessionId: "old-server",
			state: "idle",
			updatedAt: 1000,
			lastDoneAt: 1000,
			title: "old agent",
			tmux: { serverId: "/tmp/tmux-1001/default,111", windowId: "@1", paneId: "%1" },
		}),
		makeRecord({
			pid: pids[1]!,
			sessionId: "active-server-1",
			state: "gen",
			updatedAt: 3000,
			lastDoneAt: 2500,
			title: "active agent",
			cwd: "/work/active",
			worktree: { root: "/work/active", name: "active", branch: "main", linked: false },
			usage: { input: 1200, output: 3400, cacheRead: 0, cacheWrite: 0, cost: 0.25, total: 4600 },
			tmux: { serverId: "/tmp/tmux-1001/default,222", windowId: "@2", paneId: "%2" },
		}),
		makeRecord({
			pid: pids[2]!,
			sessionId: "active-server-2",
			state: "done",
			updatedAt: 2000,
			lastDoneAt: 2000,
			title: "structured agent",
			tmux: { serverId: "/tmp/tmux-1001/default,222", windowId: "@2", paneId: "%3" },
			card: { width: 30, lines: ["terminal line"], web: webCard },
		}),
		makeRecord({
			pid: pids[3]!,
			sessionId: "tmux-less",
			state: "done",
			updatedAt: 4000,
			lastDoneAt: 4000,
			title: "orphan pi",
		}),
	];
	for (const record of records) {
		writeFileSync(join(storeDir, `${record.pid}.json`), JSON.stringify(record));
	}

	let streamHandler:
		| ((client: StreamClientCapture, req: { method: string; path: string; query: Record<string, string> }) => void | (() => void))
		| undefined;
	const ctx = {
		name: "pi-panel.sidebar",
		version: "0.2.0",
		log: { debug() {}, info() {}, warn() {}, error() {} },
		rpc: {
			register() {
				return () => {};
			},
		},
		events: {
			stream(_name: string, handler: typeof streamHandler) {
				streamHandler = handler;
				return () => {};
			},
		},
	};
	dispose = await activate(ctx as never);
	assert.ok(streamHandler, "frames stream registered");

	const autoClient = makeClient();
	const autoReq = { method: "GET", path: "/api/plugins/pi-panel.sidebar/events/frames", query: {} };
	const stopAuto = streamHandler!(autoClient, autoReq);
	assert.equal(autoClient.frames.length, 1);
	const autoFrame = autoClient.frames[0]!;
	assert.equal(autoFrame.storeRecordCount, 4);
	assert.equal(autoFrame.totalAgents, 2);
	assert.equal(autoFrame.genCount, 1);
	assert.equal(autoFrame.scope.mode, "auto");
	assert.equal(autoFrame.scope.tmuxScoped, true);
	assert.equal(autoFrame.scope.serverId, "/tmp/tmux-1001/default,222");
	assert.equal(autoFrame.scope.hasTmux, true);
	assert.deepEqual(autoFrame.agents.map((agent) => agent.agentId).sort(), ["active-server-1", "active-server-2"]);
	// Structured web model from the record's card is passed through unchanged.
	const structured = autoFrame.agents.find((agent) => agent.agentId === "active-server-2");
	assert.deepEqual(structured?.card, webCard);
	// Legacy record without card.web gets a semantic fallback built from fields.
	const fallback = autoFrame.agents.find((agent) => agent.agentId === "active-server-1");
	assert.ok(fallback);
	assert.ok(fallback.card.lines.length > 0);
	assert.equal(JSON.stringify(fallback.card).includes("\\u001b"), false);
	const flat = fallback.card.lines.flatMap((line) => [...(line.left ?? []), ...(line.right ?? []), ...(line.full ?? [])]);
	assert.ok(flat.some((item) => item.key === "cost" && item.text === "$0.250"));
	assert.ok(flat.some((item) => item.key === "branch" && item.text === "main"));
	stopAuto?.();

	const allClient = makeClient({ scope: "all" });
	const stopAll = streamHandler!(allClient, { ...autoReq, query: { scope: "all" } });
	assert.equal(allClient.frames.length, 1);
	const allFrame = allClient.frames[0]!;
	assert.equal(allFrame.scope.mode, "all");
	assert.equal(allFrame.scope.tmuxScoped, false);
	assert.equal(allFrame.scope.hasTmux, true);
	assert.equal(allFrame.totalAgents, 4);
	stopAll?.();
});
