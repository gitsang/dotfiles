import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import { HistoryIndex } from "../src/history.ts";
import { decodeEntryCursor } from "../src/entries.ts";
import { NOOP_LOGGER } from "../src/log.ts";
import {
	RegistryError,
	SessionRegistry,
	type DaemonSessionLike,
	type SessionRegistryOptions,
} from "../src/sessions.ts";
import type { ExtensionConnection, ExtensionHello } from "../src/extension-server.ts";
import type { RpcSessionOptions } from "../src/rpc-session.ts";
import type { CommandResult, ContextUsage, ModelRef, StreamSubscriber, WireEvent } from "../src/wire.ts";
import { DEFAULT_COMMAND_TIMEOUT_MS, DEFAULT_SNAPSHOT_TAIL_ENTRIES, MAX_ENTRY_FULL_BYTES, MAX_SNAPSHOT_TAIL_ENTRIES } from "../src/wire.ts";
import { PROMPT_COMMAND_TIMEOUT_MS } from "../src/wire.ts";
import { STREAM_RESUME_MAX_BYTES, STREAM_RESUME_MAX_EVENTS } from "../src/wire.ts";
import { makeTempDir, messageEntry, removeDir, waitFor, waitForAsync, waitForValue, writeSessionFile } from "./helpers.ts";

interface Recorded {
	event: string | null;
	data: any;
	id?: number;
}

class RecordingSubscriber implements StreamSubscriber {
	events: Recorded[] = [];
	closed = false;
	send(event: string | null, data: unknown, id?: number): void {
		if (this.closed) return;
		this.events.push({ event, data, ...(id !== undefined ? { id } : {}) });
	}
	close(): void {
		this.closed = true;
	}
	named(name: string): Recorded[] {
		return this.events.filter((e) => e.event === name);
	}
	live(): Recorded[] {
		return this.events.filter((e) => e.event === "event");
	}
}

interface FakeConnOptions {
	sessionId?: string;
	onRequest?: (command: Record<string, unknown>) => CommandResult | Promise<CommandResult>;
}

function fakeConn(options: FakeConnOptions = {}): ExtensionConnection & {
	destroyed: boolean;
	requests: Record<string, unknown>[];
	timeouts: number[];
} {
	const conn = {
		id: Math.floor(Math.random() * 1e9),
		socket: {} as ExtensionConnection["socket"],
		sessionId: options.sessionId ?? null,
		hello: null,
		connectedAt: Date.now(),
		closed: false,
		destroyed: false,
		requests: [] as Record<string, unknown>[],
		timeouts: [] as number[],
		send() {
			return true;
		},
		async request(command: Record<string, unknown> & { type: string }, timeoutMs?: number): Promise<CommandResult> {
			conn.requests.push(command);
			conn.timeouts.push(timeoutMs ?? -1);
			if (options.onRequest) return options.onRequest(command);
			return { ok: true, data: { pong: true } };
		},
		destroy() {
			conn.destroyed = true;
			conn.closed = true;
		},
		end() {
			conn.closed = true;
		},
	};
	return conn as unknown as ExtensionConnection & {
		destroyed: boolean;
		requests: Record<string, unknown>[];
		timeouts: number[];
	};
}

function hello(sessionId: string, overrides: Partial<ExtensionHello["session"]> = {}, handoff?: ExtensionHello["handoff"]): ExtensionHello {
	return {
		proto: 1,
		client: { name: "pi-web-extension", version: "0.1.0" },
		session: {
			sessionId,
			sessionFile: `/tmp/${sessionId}.jsonl`,
			cwd: "/work/proj",
			title: null,
			pid: 4242,
			mode: "tui",
			host: "host",
			tmux: null,
			model: { provider: "anthropic", id: "claude-x" },
			thinkingLevel: "high",
			state: "idle",
			compaction: null,
			contextUsage: { tokens: 10, window: 100, percent: 10 },
			...overrides,
		},
		...(handoff ? { handoff } : {}),
	};
}

function snapshot(sessionId: string, overrides: Record<string, unknown> = {}): any {
	return {
		sessionId,
		reason: "hello",
		entries: [
			{ type: "message", id: "sys", parentId: null, timestamp: "2025-01-01T00:00:00.000Z", message: { role: "system", content: "prompt" } },
			messageEntry("u1", "sys", "user", "Fix the bug"),
		],
		leafId: "u1",
		state: "idle",
		compaction: null,
		model: { provider: "anthropic", id: "claude-x" },
		thinkingLevel: "high",
		contextUsage: { tokens: 10, window: 100, percent: 10 },
		title: null,
		sessionFile: `/tmp/${sessionId}.jsonl`,
		...overrides,
	};
}

function makeRegistry(options: Partial<SessionRegistryOptions> & { sessionsDir?: string; nowRef?: { now: number } } = {}): {
	registry: SessionRegistry;
	history: HistoryIndex;
	dir: string;
	setNow(value: number): void;
	cleanup(): void;
} {
	const dir = options.sessionsDir ?? makeTempDir("pi-web-registry-");
	const history = new HistoryIndex(dir);
	const nowRef = options.nowRef ?? { now: 1_750_000_000_000 };
	const registry = new SessionRegistry({
		history,
		log: NOOP_LOGGER,
		now: () => nowRef.now,
		defaultCwd: "/work/default",
		commandTimeouts: { defaultMs: 500, compactMs: 800, modelsMs: 300 },
		...options,
	});
	return {
		registry,
		history,
		dir,
		setNow(value: number) {
			nowRef.now = value;
		},
		cleanup() {
			removeDir(dir);
		},
	};
}

/** Structural fake for daemon-owned RPC sessions. */
class FakeDaemonSession implements DaemonSessionLike {
	id = "daemon-1";
	cwd = "/work/daemon";
	sessionFile: string | null = null;
	pid: number | null = 5150;
	createdAt = new Date(1_750_000_000_000).toISOString();
	updatedAt = new Date(1_750_000_000_000).toISOString();
	state: "idle" | "busy" = "idle";
	compaction: { reason: "manual" | "threshold" | "overflow" } | null = null;
	model: ModelRef | null = { provider: "fake", id: "fake-model" };
	thinkingLevel: string | null = "medium";
	contextUsage: ContextUsage | null = { tokens: 5, window: 100, percent: 5 };
	sessionName: string | null = null;
	entries: unknown[] = [];
	leafId: string | null = null;
	branchEntries: unknown[] = [];
	models: ModelRef[] = [{ provider: "fake", id: "fake-model" }];
	messageCount = 0;
	onEvent: ((event: WireEvent) => void) | null = null;
	onEntries: ((entries: unknown[], leafId: string | null, reason: "init" | "refresh" | "snapshot") => void) | null = null;
	onSessionIdChange: ((oldId: string, newId: string) => void) | null = null;
	onExit: ((info: { code: number | null; signal: string | null; error?: string; expected: boolean }) => void) | null = null;
	commands: Array<{ command: string; fields: Record<string, unknown> }> = [];
	started = false;
	stopped = false;
	startError: Error | null = null;

	constructor(id = "daemon-1") {
		this.id = id;
	}

	async start(): Promise<void> {
		if (this.startError) throw this.startError;
		this.started = true;
	}

	async sendCommand(command: string, fields: Record<string, unknown>): Promise<CommandResult> {
		this.commands.push({ command, fields });
		if (command === "get_models") return { ok: true, data: { models: this.models } };
		if (command === "get_commands") return { ok: true, data: { commands: [{ name: "fake-cmd", description: "Fake", source: "extension", sourceInfo: { path: "/x" } }] } };
		if (command === "get_snapshot") return { ok: true };
		if (command === "prompt") return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
		return { ok: true };
	}

	async stop(): Promise<void> {
		this.stopped = true;
		if (this.onExit) {
			const exit = this.onExit;
			this.onExit = null;
			exit({ code: 0, signal: null, expected: true });
		}
	}
}

/** Builds a `createRpc` hook that mirrors pi: resuming a file keeps its session id. */
function fakeDaemonFactory(
	daemons: FakeDaemonSession[],
	options: { startDelayMs?: number; startError?: Error; sessionFileDelayMs?: number } = {},
): (rpcOptions: RpcSessionOptions) => DaemonSessionLike {
	return (rpcOptions) => {
		const fromFile = rpcOptions.sessionFile
			? rpcOptions.sessionFile.split("/").pop()!.replace(/\.jsonl$/, "").split("_").pop()
			: null;
		const session = new FakeDaemonSession(fromFile || `daemon-${daemons.length + 1}`);
		session.cwd = rpcOptions.cwd;
		session.sessionFile = rpcOptions.sessionFile ?? null;
		if (options.startError) session.startError = options.startError;
		const delay = options.startDelayMs ?? 0;
		if (delay > 0) {
			const originalStart = session.start.bind(session);
			session.start = async () => {
				await new Promise((resolveDelay) => setTimeout(resolveDelay, delay));
				await originalStart();
			};
		}
		daemons.push(session);
		return session;
	};
}

test("merges live, daemon and history with dedup and sorting", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		writeSessionFile(sessionsDir, {
			id: "hist-1",
			cwd: "/work/alpha",
			createdAt: "2025-01-01T00:00:00.000Z",
			entries: [messageEntry("u1", null, "user", "history one", "2025-01-01T00:00:10.000Z")],
		});
		writeSessionFile(sessionsDir, {
			id: "live-1",
			cwd: "/work/alpha",
			createdAt: "2025-01-01T00:00:00.000Z",
			entries: [messageEntry("u1", null, "user", "stale on disk", "2025-01-01T00:00:10.000Z")],
		});
		writeSessionFile(sessionsDir, {
			id: "live-2",
			cwd: "/work/beta",
			createdAt: "2025-01-01T00:00:00.000Z",
			entries: [messageEntry("u1", null, "user", "disk only", "2025-01-01T00:00:10.000Z")],
		});

		// live extension session (same id as a history file → live wins)
		const conn = fakeConn({ sessionId: "live-1" });
		ctx.registry.handleHello(conn as any, hello("live-1", { state: "idle", cwd: "/work/alpha" }));
		ctx.registry.handleSnapshot(conn as any, snapshot("live-1", { state: "idle" }));

		// daemon session
		const daemon = new FakeDaemonSession("daemon-1");
		daemon.sessionFile = "/tmp/daemon-1.jsonl";
		daemon.updatedAt = new Date(1_760_000_000_000).toISOString();
		const factory = { create: () => daemon };
		const ctx2 = makeRegistry({ sessionsDir, createRpc: () => factory.create() });
		// reuse the same registry? create a fresh registry for daemon flow instead.

		const list = await ctx.registry.listSessions();
		const ids = list.map((s) => s.id);
		assert.deepEqual(ids, ["live-1", "hist-1", "live-2"]);
		const liveSummary = list.find((s) => s.id === "live-1")!;
		assert.equal(liveSummary.source, "live");
		assert.equal(liveSummary.owner, "cli");
		assert.equal(liveSummary.live, true);
		assert.equal(liveSummary.title, "Fix the bug");
		assert.equal(liveSummary.project, "alpha");
		assert.equal(liveSummary.messageCount, 1);
		assert.equal(liveSummary.pid, 4242);
		assert.deepEqual(liveSummary.model, { provider: "anthropic", id: "claude-x" });
		assert.equal(list.find((s) => s.id === "live-2")?.source, "history");
		assert.equal(list.find((s) => s.id === "hist-1")?.source, "history");
		assert.equal(list.find((s) => s.id === "hist-1")?.owner, null);
		assert.equal(list.find((s) => s.id === "hist-1")?.live, false);

		// daemon session via newSession + sorting (busy first)
		const created = await ctx2.registry.newSession("/tmp");
		assert.equal(created.id, "daemon-1");
		const list2 = await ctx2.registry.listSessions();
		const daemonSummary = list2.find((s) => s.id === "daemon-1")!;
		assert.equal(daemonSummary.source, "daemon");
		assert.equal(daemonSummary.owner, "daemon");
		assert.equal(daemonSummary.pid, 5150);
		assert.equal(daemonSummary.sessionFile, "/tmp/daemon-1.jsonl");

		// busy session sorts first
		const connBusy = fakeConn({ sessionId: "live-busy" });
		ctx2.registry.handleHello(connBusy as any, hello("live-busy", { state: "busy" }));
		const list3 = await ctx2.registry.listSessions();
		assert.equal(list3[0].id, "live-busy");
		assert.equal(list3[0].state, "busy");
		ctx2.cleanup();
		void join;
	} finally {
		ctx.cleanup();
	}
});

test("live session: compaction state is tracked from state/snapshot and cleared on end/offline", async () => {
	const ctx = makeRegistry();
	const id = "sess-compact";
	const sub = new RecordingSubscriber();
	ctx.registry.addSubscriber(id, sub);
	const conn = fakeConn({ sessionId: id });
	ctx.registry.handleHello(conn as any, hello(id, { state: "busy", compaction: { reason: "manual" } }));
	ctx.registry.handleSnapshot(conn as any, snapshot(id, { state: "busy", compaction: { reason: "manual" } }));
	let detail = await ctx.registry.getSession(id);
	assert.deepEqual(detail?.session.compaction, { reason: "manual" });
	assert.deepEqual(detail?.snapshot.compaction, { reason: "manual" });

	// state event clears compaction (idle after manual compaction)
	ctx.registry.handleExtensionEvent(conn as any, {
		type: "state",
		sessionId: id,
		state: "idle",
		compaction: null,
		model: { provider: "anthropic", id: "claude-x" },
		thinkingLevel: "high",
		contextUsage: null,
		title: null,
		sessionFile: null,
	});
	detail = await ctx.registry.getSession(id);
	assert.equal(detail?.session.compaction, null);
	assert.equal(detail?.snapshot.compaction, null);
	assert.equal(detail?.session.state, "idle");
	const lastEvent = sub.live().at(-1)?.data.event as Record<string, unknown>;
	assert.equal(lastEvent.type, "state");
	assert.equal("compaction" in lastEvent, true);
	assert.equal(lastEvent.compaction, null);

	// auto-compaction reason round-trips through snapshots too
	ctx.registry.handleExtensionEvent(conn as any, {
		type: "state",
		sessionId: id,
		state: "busy",
		compaction: { reason: "threshold" },
		model: null,
		thinkingLevel: null,
		contextUsage: null,
		title: null,
		sessionFile: null,
	});
	detail = await ctx.registry.getSession(id);
	assert.deepEqual(detail?.snapshot.compaction, { reason: "threshold" });

	// disconnect clears compaction in the offline summary event
	ctx.registry.handleExtensionClose(conn as any);
	const offline = sub.named("session").slice(-1)[0].data;
	assert.equal(offline.state, "offline");
	assert.equal(offline.compaction, null);
	ctx.cleanup();
});

test("live session: snapshot/summary/seq/streaming/events/ui prompts", async () => {
	const ctx = makeRegistry();
	const id = "sess-live";
	const sub = new RecordingSubscriber();
	ctx.registry.addSubscriber(id, sub);
	const conn = fakeConn({ sessionId: id, onRequest: async (cmd) => (cmd.type === "get_models" ? { ok: true, data: { models: [{ provider: "anthropic", id: "m1" }] } } : { ok: true }) });
	ctx.registry.handleHello(conn as any, hello(id, { title: "Named session" }));
	ctx.registry.handleSnapshot(conn as any, snapshot(id, { title: "Named session" }));

	const detail = await ctx.registry.getSession(id);
	assert.ok(detail);
	assert.equal(detail!.session.title, "Named session");
	assert.equal(detail!.snapshot.seq, 1);
	assert.equal(detail!.snapshot.entries.length, 2);
	assert.equal(detail!.snapshot.source, "live");
	assert.equal(detail!.snapshot.live, true);
	assert.equal(detail!.snapshot.owner, "cli");
	assert.equal(detail!.snapshot.streaming, null);
	await new Promise((r) => setTimeout(r, 20));
	const afterModels = await ctx.registry.getSnapshotForStream(id);
	assert.deepEqual(afterModels?.models, [{ provider: "anthropic", id: "m1" }]);

	// snapshot SSE + session SSE were emitted to the subscriber
	assert.ok(sub.named("snapshot").length >= 1);
	const snapEvent = sub.named("snapshot")[sub.named("snapshot").length - 1].data;
	assert.equal(snapEvent.seq, 1);
	assert.equal(snapEvent.entries.length, 2);

	// message_delta accumulates streaming and increments seq
	ctx.setNow(1_750_000_005_000);
	ctx.registry.handleExtensionEvent(conn as any, { type: "message_delta", sessionId: id, messageTs: 111, contentIndex: 0, kind: "text", delta: "Hel" });
	ctx.registry.handleExtensionEvent(conn as any, { type: "message_delta", sessionId: id, messageTs: 111, contentIndex: 0, kind: "text", delta: "lo" });
	ctx.registry.handleExtensionEvent(conn as any, { type: "message_delta", sessionId: id, messageTs: 111, contentIndex: 1, kind: "thinking", delta: "hmm" });
	const liveEvents = sub.live();
	assert.equal(liveEvents.length, 3);
	assert.deepEqual(liveEvents.map((e) => e.id), [2, 3, 4]);
	assert.deepEqual(liveEvents[0].data, {
		seq: 2,
		event: { type: "message_delta", sessionId: id, messageTs: 111, contentIndex: 0, kind: "text", delta: "Hel" },
	});
	const mid = await ctx.registry.getSnapshotForStream(id);
	assert.equal(mid?.seq, 4);
	assert.deepEqual(mid?.streaming, { messageTs: 111, text: "Hello", thinking: "hmm" });

	// message_end appends a synthetic entry and clears the assistant draft
	const assistantMessage = { role: "assistant", content: [{ type: "text", text: "Hello" }], api: "x", provider: "anthropic", model: "claude-x", timestamp: 111 };
	ctx.registry.handleExtensionEvent(conn as any, { type: "message_end", sessionId: id, message: assistantMessage });
	const afterEnd = await ctx.registry.getSnapshotForStream(id);
	assert.equal(afterEnd?.seq, 5);
	assert.equal(afterEnd?.streaming, null);
	assert.equal(afterEnd?.entries.length, 3);
	const lastEntry = afterEnd?.entries[2] as any;
	assert.equal(lastEntry.type, "message");
	assert.equal(lastEntry.parentId, "u1");
	assert.deepEqual(lastEntry.message, assistantMessage);
	assert.equal(afterEnd?.title, "Named session");
	assert.equal((await ctx.registry.getSession(id))?.session.messageCount, 2);
	// session update emitted on message_end
	assert.ok(sub.named("session").length >= 2);

	// tool events
	ctx.registry.handleExtensionEvent(conn as any, { type: "tool_start", sessionId: id, toolCallId: "t1", toolName: "bash", args: { command: "ls" } });
	ctx.registry.handleExtensionEvent(conn as any, { type: "tool_update", sessionId: id, toolCallId: "t1", toolName: "bash", partial: { stdout: "x" } });
	ctx.registry.handleExtensionEvent(conn as any, { type: "tool_end", sessionId: id, toolCallId: "t1", toolName: "bash", isError: false, durationMs: 12 });
	const toolEvents = sub.live().slice(-3).map((e) => e.data.event);
	assert.equal(toolEvents[0].type, "tool_start");
	assert.equal(toolEvents[1].type, "tool_update");
	assert.equal(toolEvents[2].type, "tool_end");
	assert.equal(toolEvents[2].durationMs, 12);

	// state event updates metadata
	ctx.registry.handleExtensionEvent(conn as any, {
		type: "state",
		sessionId: id,
		state: "busy",
		model: { provider: "openai", id: "gpt-4o" },
		thinkingLevel: "high",
		contextUsage: { tokens: 50, window: 200, percent: 25 },
		title: "Renamed",
		sessionFile: "/tmp/renamed.jsonl",
	});
	const afterState = await ctx.registry.getSession(id);
	assert.equal(afterState?.session.state, "busy");
	assert.equal(afterState?.session.title, "Renamed");
	assert.deepEqual(afterState?.session.model, { provider: "openai", id: "gpt-4o" });
	assert.equal(afterState?.session.sessionFile, "/tmp/renamed.jsonl");

	// ctx.ui bridge events are no longer forwarded (removed in v1)
	const liveBeforeRemoved = sub.live().length;
	ctx.registry.handleExtensionEvent(conn as any, { type: "ui_prompt", sessionId: id, requestId: "req-1", kind: "confirm", title: "Proceed?", timeoutMs: 5000 });
	ctx.registry.handleExtensionEvent(conn as any, { type: "notice", sessionId: id, level: "warning", message: "dropped" });
	assert.equal(sub.live().length, liveBeforeRemoved);

	// events from a stale connection are ignored
	const otherConn = fakeConn({ sessionId: id });
	ctx.registry.handleExtensionEvent(otherConn as any, { type: "message_delta", sessionId: id, messageTs: null, contentIndex: 0, kind: "text", delta: "stale" });
	assert.equal(sub.live().length, liveBeforeRemoved);

	// disconnect → offline/history summary; stream stays open
	ctx.registry.handleExtensionClose(conn as any);
	const offline = sub.named("session").slice(-1)[0].data;
	assert.equal(offline.source, "history");
	assert.equal(offline.live, false);
	assert.equal(offline.state, "offline");
	assert.equal(offline.owner, null);
	assert.equal(sub.closed, false);
	const gone = await ctx.registry.getSession(id);
	assert.equal(gone, null); // no file on disk → unknown after disconnect
	// stale close from a non-owning connection is ignored
	ctx.registry.handleExtensionClose(otherConn as any);
	ctx.cleanup();
});

test("handoff moves old session to history and notifies old subscribers", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		const oldId = "old-session";
		const newId = "new-session";
		writeSessionFile(sessionsDir, {
			id: oldId,
			cwd: "/work/proj",
			entries: [messageEntry("u1", null, "user", "old stuff")],
		});
		await ctx.history.scan();
		const oldSub = new RecordingSubscriber();
		ctx.registry.addSubscriber(oldId, oldSub);
		const oldConn = fakeConn({ sessionId: oldId });
		ctx.registry.handleHello(oldConn as any, hello(oldId));
		ctx.registry.handleSnapshot(oldConn as any, snapshot(oldId));

		const newConn = fakeConn({ sessionId: newId });
		ctx.registry.handleHello(newConn as any, hello(newId, {}, { previousSessionId: oldId, reason: "new" }));
		ctx.registry.handleSnapshot(newConn as any, snapshot(newId));

		assert.equal(oldConn.destroyed, true);
		assert.equal(oldSub.closed, true);
		const handoffEvents = oldSub.named("handoff");
		assert.equal(handoffEvents.length, 1);
		assert.deepEqual(handoffEvents[0].data, { previousSessionId: oldId, sessionId: newId, reason: "new" });
		const sessionEvents = oldSub.named("session");
		const lastSession = sessionEvents[sessionEvents.length - 1].data;
		assert.equal(lastSession.id, oldId);
		assert.equal(lastSession.source, "history");
		assert.equal(lastSession.live, false);
		assert.equal(lastSession.state, "offline");

		const list = await ctx.registry.listSessions();
		assert.deepEqual(list.map((s) => s.id).sort(), [newId, oldId].sort());
		assert.equal(list.find((s) => s.id === newId)?.source, "live");
		assert.equal(list.find((s) => s.id === oldId)?.source, "history");
		// old connection's late close is ignored
		ctx.registry.handleExtensionClose(oldConn as any);
		assert.equal((await ctx.registry.getSession(newId))?.session.live, true);
	} finally {
		ctx.cleanup();
	}
});

test("replacement connection for the same session id supersedes the old one", async () => {
	const ctx = makeRegistry();
	try {
		const first = fakeConn({ sessionId: "same-id" });
		ctx.registry.handleHello(first as any, hello("same-id", { state: "busy" }));
		ctx.registry.handleSnapshot(first as any, snapshot("same-id", { state: "busy" }));
		const second = fakeConn({ sessionId: "same-id" });
		ctx.registry.handleHello(second as any, hello("same-id", { state: "idle" }));
		assert.equal(first.destroyed, true);
		const detail = await ctx.registry.getSession("same-id");
		assert.equal(detail?.session.live, true);
		// closing the old connection must not mark the session offline
		ctx.registry.handleExtensionClose(first as any);
		assert.equal((await ctx.registry.getSession("same-id"))?.session.live, true);
		// new connection works
		ctx.registry.handleSnapshot(second as any, snapshot("same-id", { entries: [], leafId: null }));
		const snap = await ctx.registry.getSnapshotForStream("same-id");
		assert.equal(snap?.entries.length, 0);
	} finally {
		ctx.cleanup();
	}
});

test("live commands: validation, routing, result mapping and models cache", async () => {
	const ctx = makeRegistry();
	try {
		const conn = fakeConn({
			sessionId: "cmd-sess",
			onRequest: (cmd) => {
				if (cmd.type === "prompt") return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
				if (cmd.type === "set_model") return { ok: false, error: "not_found" };
				if (cmd.type === "get_models") return { ok: true, data: { models: [{ provider: "p", id: "m" }] } };
				if (cmd.type === "ping") return { ok: true, data: { pong: true } };
				return { ok: true };
			},
		});
		ctx.registry.handleHello(conn as any, hello("cmd-sess"));
		ctx.registry.handleSnapshot(conn as any, snapshot("cmd-sess"));

		const r1 = await ctx.registry.command("cmd-sess", "prompt", { text: "hello", deliverAs: "steer", expandPromptTemplates: true, id: "evil", sessionId: "evil" });
		assert.equal(r1.ok, true);
		const sent = conn.requests.find((r) => r.type === "prompt")!;
		assert.equal(sent.text, "hello");
		assert.equal(sent.deliverAs, "steer");
		assert.equal(sent.expandPromptTemplates, true);
		assert.equal(sent.sessionId, "cmd-sess");
		assert.notEqual(sent.id, "evil");
		assert.equal(typeof sent.id, "string");

		// invalid field values are rejected locally
		const badPrompt = await ctx.registry.command("cmd-sess", "prompt", { text: 5 });
		assert.deepEqual(badPrompt, { ok: false, error: "invalid_request" });
		const badDeliver = await ctx.registry.command("cmd-sess", "prompt", { text: "x", deliverAs: "nope" });
		assert.deepEqual(badDeliver, { ok: false, error: "invalid_request" });
		const badModel = await ctx.registry.command("cmd-sess", "set_model", { provider: "p" });
		assert.deepEqual(badModel, { ok: false, error: "invalid_request" });
		const unknown = await ctx.registry.command("cmd-sess", "frobnicate", {});
		assert.deepEqual(unknown, { ok: false, error: "unknown_command" });

		// error result passed through
		const r2 = await ctx.registry.command("cmd-sess", "set_model", { provider: "p", modelId: "missing" });
		assert.deepEqual(r2, { ok: false, error: "not_found" });

		// set_thinking validates string level, extension validates enum
		const r3 = await ctx.registry.command("cmd-sess", "set_thinking", { level: "high" });
		assert.equal(r3.ok, true);

		// removed ctx.ui command is rejected as unknown
		const r4 = await ctx.registry.command("cmd-sess", "ui_prompt_result", { requestId: "r1", outcome: { answered: true } });
		assert.deepEqual(r4, { ok: false, error: "unknown_command" });

		// compact timeout override option is accepted (result from fake too)
		const r5 = await ctx.registry.command("cmd-sess", "compact", { customInstructions: "focus" });
		assert.equal(r5.ok, true);

		// models: cached after automatic fetch on hello, or fetched via modelsFor
		const models = await ctx.registry.modelsFor("cmd-sess");
		assert.deepEqual(models, { models: [{ provider: "p", id: "m" }] });
	} finally {
		ctx.cleanup();
	}
});

test("prompt timeouts report `pending` (not an error) and wait the longer prompt timeout", async () => {
	// default command timeouts: prompt waits PROMPT_COMMAND_TIMEOUT_MS, others the default
	const ctx = makeRegistry({ commandTimeouts: undefined });
	try {
		const conn = fakeConn({ sessionId: "pending-sess", onRequest: () => ({ ok: false, error: "timeout" }) });
		ctx.registry.handleHello(conn as any, hello("pending-sess"));
		ctx.registry.handleSnapshot(conn as any, snapshot("pending-sess"));

		// pi answers `prompt` only after its preflight; a missing ack is not a lost message
		const prompt = await ctx.registry.command("pending-sess", "prompt", { text: "still queued" });
		assert.deepEqual(prompt, { ok: true, data: { disposition: "pending" } });
		assert.equal(conn.timeouts.at(-1), PROMPT_COMMAND_TIMEOUT_MS);

		// every other command keeps its own timeout and still reports the timeout error
		const abort = await ctx.registry.command("pending-sess", "abort", {});
		assert.deepEqual(abort, { ok: false, error: "timeout" });
		assert.equal(conn.timeouts.at(-1), DEFAULT_COMMAND_TIMEOUT_MS);
	} finally {
		ctx.cleanup();
	}
});

test("history commands: read-only ones work without resume, auto-resume commands spawn and run, others not_live", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons) });
	try {
		const histFile = writeSessionFile(sessionsDir, {
			id: "hist-cmd",
			cwd: "/w/p",
			entries: [messageEntry("u1", null, "user", "hello")],
		});
		const snap = await ctx.registry.command("hist-cmd", "get_snapshot", {});
		assert.deepEqual(snap, { ok: true });
		const models = await ctx.registry.command("hist-cmd", "get_models", {});
		assert.deepEqual(models, { ok: true, data: { models: [] } });
		const commands = await ctx.registry.command("hist-cmd", "get_commands", {});
		assert.deepEqual(commands, { ok: true, data: { commands: [] } });
		assert.deepEqual(await ctx.registry.commandsFor("hist-cmd"), { commands: [] });
		// history + read-only commands never spawn a child
		assert.equal(daemons.length, 0);

		for (const cmd of ["abort", "ping", "ui_prompt_result"]) {
			await assert.rejects(
				() => ctx.registry.command("hist-cmd", cmd, {}),
				(error: unknown) => error instanceof RegistryError && error.code === "not_live",
				`expected not_live for ${cmd}`,
			);
		}
		await assert.rejects(
			() => ctx.registry.command("missing", "ping", {}),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);
		assert.equal(daemons.length, 0);

		// prompt transparently resumes the history session, then runs on the child
		const promptResult = await ctx.registry.command("hist-cmd", "prompt", { text: "hello again" });
		assert.deepEqual(promptResult, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
		assert.equal(daemons.length, 1);
		assert.equal(daemons[0].sessionFile, histFile);
		assert.deepEqual(daemons[0].commands.at(-1), { command: "prompt", fields: { text: "hello again" } });
		const detail = await ctx.registry.getSession("hist-cmd");
		assert.equal(detail?.session.source, "daemon");
		assert.equal("ui" in (detail?.snapshot ?? {}), false);

		// a second command now routes to the live child without spawning again
		await ctx.registry.command("hist-cmd", "set_thinking", { level: "high" });
		assert.equal(daemons.length, 1);

		// unknown session and history read-only helpers
		assert.equal(await ctx.registry.modelsFor("nope"), null);
		assert.equal(await ctx.registry.commandsFor("nope"), null);
	} finally {
		await ctx.registry.shutdown();
		ctx.cleanup();
	}
});

test("auto-resume: single-flight spawn, subscriber update, each auto-resume command", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons, { startDelayMs: 40 }) });
	try {
		const histFile = writeSessionFile(sessionsDir, {
			id: "hist-auto",
			cwd: "/w/auto",
			entries: [messageEntry("u1", null, "user", "resume me")],
		});
		await ctx.history.scan();
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber("hist-auto", sub);

		// concurrent commands share one in-flight resume
		const [promptResult, thinkingResult] = await Promise.all([
			ctx.registry.command("hist-auto", "prompt", { text: "concurrent" }),
			ctx.registry.command("hist-auto", "set_thinking", { level: "low" }),
		]);
		assert.equal(promptResult.ok, true);
		assert.equal(thinkingResult.ok, true);
		assert.equal(daemons.length, 1);
		assert.equal(daemons[0].sessionFile, histFile);
		const names = daemons[0].commands.map((c) => c.command);
		assert.ok(names.includes("prompt"));
		assert.ok(names.includes("set_thinking"));
		// subscribers on the history id saw the session become live
		assert.ok(sub.named("session").some((e) => e.data.source === "daemon" && e.data.live === true));
		assert.ok(sub.named("snapshot").some((e) => e.data.source === "daemon"));

		// every auto-resume command spawns (fresh history session each time)
		const autoCommands: Array<[string, Record<string, unknown>]> = [
			["set_model", { provider: "p", modelId: "m" }],
			["compact", {}],
			["new_session", {}],
			["reload", {}],
			["set_session_name", { name: "Auto name" }],
		];
		for (const [index, [cmd, fields]] of autoCommands.entries()) {
			const id = `hist-cmd-${index}`;
			writeSessionFile(sessionsDir, { id, cwd: "/w/auto", entries: [messageEntry("u1", null, "user", "x")] });
			await ctx.history.scan();
			const before: number = daemons.length;
			const result = await ctx.registry.command(id, cmd, fields);
			assert.equal(result.ok, true, `expected ok for ${cmd}`);
			assert.equal(daemons.length, before + 1, `expected a spawn for ${cmd}`);
			assert.equal(daemons.at(-1)!.commands.at(-1)?.command, cmd);
		}
	} finally {
		await ctx.registry.shutdown();
		ctx.cleanup();
	}
});

test("auto-resume failures: spawn_failed, slow resume stays pending and forwards, next command retries", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const failing: FakeDaemonSession[] = [];
	const failCtx = makeRegistry({
		sessionsDir,
		createRpc: fakeDaemonFactory(failing, { startError: new Error("ENOENT pi") }),
	});
	const slow: FakeDaemonSession[] = [];
	const slowCtx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(slow, { startDelayMs: 120 }), resumeTimeoutMs: 30 });
	try {
		writeSessionFile(sessionsDir, { id: "hist-fail", cwd: "/w/fail", entries: [messageEntry("u1", null, "user", "x")] });
		await failCtx.history.scan();
		const failed = await failCtx.registry.command("hist-fail", "prompt", { text: "hi" });
		assert.deepEqual(failed, { ok: false, error: "spawn_failed" });
		assert.equal(failing.length, 1);
		// the in-flight entry was cleared: the next command retries with a fresh spawn
		const retried = await failCtx.registry.command("hist-fail", "prompt", { text: "hi" });
		assert.deepEqual(retried, { ok: false, error: "spawn_failed" });
		assert.equal(failing.length, 2);

		// a resume slower than resumeTimeoutMs is not a failure: the spawn keeps running
		// in the background, the command is reported pending and forwarded when it lands
		const timedOut = await slowCtx.registry.command("hist-fail", "prompt", { text: "hi" });
		assert.deepEqual(timedOut, { ok: true, data: { disposition: "pending" } });
		assert.equal(slow.length, 1);
		// the background resume still completes and the session becomes daemon-owned
		await waitForValue(() => (slowCtx.registry as any).daemon.get("hist-fail"));
		// ...and the pending prompt was forwarded to it (no second spawn, no lost message)
		await waitFor(() => slow[0].commands.some((c) => c.command === "prompt" && c.fields.text === "hi"));
		assert.equal(slow.length, 1);
		const detail = await slowCtx.registry.getSession("hist-fail");
		assert.equal(detail?.session.source, "daemon");
		// subsequent command routes to the resumed child without another spawn
		const after = await slowCtx.registry.command("hist-fail", "prompt", { text: "after" });
		assert.equal(after.ok, true);
		assert.equal(slow.length, 1);
	} finally {
		await failCtx.registry.shutdown();
		await slowCtx.registry.shutdown();
		failCtx.cleanup();
	}
});

test("prewarm: starts background resume, idempotent, live/unknown/failure handling", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons, { startDelayMs: 60 }) });
	const failing: FakeDaemonSession[] = [];
	const failCtx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(failing, { startError: new Error("no pi") }) });
	try {
		writeSessionFile(sessionsDir, { id: "hist-warm", cwd: "/w/warm", entries: [messageEntry("u1", null, "user", "x")] });
		writeSessionFile(sessionsDir, { id: "hist-warm-fail", cwd: "/w/warm", entries: [messageEntry("u1", null, "user", "x")] });
		await ctx.history.scan();
		await failCtx.history.scan();

		assert.equal(await ctx.registry.prewarm("nope"), null);
		// idempotent while in flight → a single spawn
		assert.equal(await ctx.registry.prewarm("hist-warm"), "starting");
		assert.equal(await ctx.registry.prewarm("hist-warm"), "starting");
		await waitForValue(() => (ctx.registry as any).daemon.get("hist-warm"));
		assert.equal(daemons.length, 1);
		// now live → "live" (no second spawn)
		assert.equal(await ctx.registry.prewarm("hist-warm"), "live");
		// a follow-up command uses the prewarmed child
		const result = await ctx.registry.command("hist-warm", "prompt", { text: "warm" });
		assert.equal(result.ok, true);
		assert.equal(daemons.length, 1);

		// prewarm failure is logged, not thrown; next call retries
		assert.equal(await failCtx.registry.prewarm("hist-warm-fail"), "starting");
		await waitFor(() => failing.length === 1 && failing[0].startError !== null && !(failCtx.registry as any).resumeInFlight.has("hist-warm-fail"));
		assert.equal((failCtx.registry as any).daemon.has("hist-warm-fail"), false);
		assert.equal(await failCtx.registry.prewarm("hist-warm-fail"), "starting");
		await waitFor(() => failing.length === 2);
		assert.equal((await failCtx.registry.command("hist-warm-fail", "prompt", { text: "x" })).error, "spawn_failed");
	} finally {
		await ctx.registry.shutdown();
		await failCtx.registry.shutdown();
		ctx.cleanup();
	}
});

test("daemon sessions: new/resume/stop, events, entries, rekey, exit", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({
		sessionsDir,
		createRpc: (rpcOptions) => {
			// Emulate pi: resuming a session file keeps the header's session id.
			const fromFile = rpcOptions.sessionFile
				? rpcOptions.sessionFile.split("/").pop()!.replace(/\.jsonl$/, "").split("_").pop()
				: null;
			const d = new FakeDaemonSession(fromFile || `daemon-${daemons.length + 1}`);
			d.cwd = rpcOptions.cwd;
			d.sessionFile = rpcOptions.sessionFile ?? null;
			daemons.push(d);
			return d;
		},
	});
	try {
		// invalid cwd rejected
		await assert.rejects(
			() => ctx.registry.newSession("/definitely/not/a/dir"),
			(error: unknown) => error instanceof RegistryError && error.code === "invalid_cwd",
		);

		const created = await ctx.registry.newSession("/tmp");
		const d1 = daemons[0];
		assert.equal(created.id, "daemon-1");
		assert.equal(d1.started, true);
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber("daemon-1", sub);

		let detail = await ctx.registry.getSession("daemon-1");
		assert.equal(detail?.session.source, "daemon");
		assert.equal(detail?.session.owner, "daemon");
		assert.equal(detail?.snapshot.source, "daemon");
		assert.equal(detail?.snapshot.seq, 1);

		// normalized events from the rpc child flow through applyWireEvent
		d1.state = "busy";
		d1.onEvent?.({ type: "state", sessionId: "daemon-1", state: "busy", model: d1.model, thinkingLevel: "medium", contextUsage: d1.contextUsage, title: null, sessionFile: d1.sessionFile });
		d1.onEvent?.({ type: "message_delta", sessionId: "daemon-1", messageTs: 5, contentIndex: 0, kind: "text", delta: "hi" });
		d1.onEvent?.({ type: "message_end", sessionId: "daemon-1", message: { role: "user", content: "prompt" } });
		const events = sub.live();
		assert.equal(events.length, 3);
		assert.deepEqual(events.map((e) => e.id), [2, 3, 4]);
		detail = await ctx.registry.getSession("daemon-1");
		assert.equal(detail?.session.state, "busy");
		assert.equal(detail?.snapshot.entries.length, 1);
		assert.equal(detail?.snapshot.entries[0] && (detail?.snapshot.entries[0] as any).message.role, "user");

		// authoritative entries refresh replaces synthetic entries
		d1.branchEntries = [messageEntry("real-1", null, "user", "authoritative")];
		d1.leafId = "real-1";
		d1.entries = d1.branchEntries;
		d1.onEntries?.(d1.branchEntries, "real-1", "snapshot");
		detail = await ctx.registry.getSession("daemon-1");
		assert.equal(detail?.snapshot.entries.length, 1);
		assert.equal((detail?.snapshot.entries[0] as any).id, "real-1");
		assert.equal(detail?.session.title, "authoritative");
		assert.ok(sub.named("snapshot").length >= 1);

		// command routing to daemon
		const cmdResult = await ctx.registry.command("daemon-1", "prompt", { text: "hello" });
		assert.equal(cmdResult.ok, true);
		assert.deepEqual(d1.commands.at(-1), { command: "prompt", fields: { text: "hello" } });
		const models = await ctx.registry.modelsFor("daemon-1");
		assert.deepEqual(models, { models: [{ provider: "fake", id: "fake-model" }] });

		// session id change (new_session) rekeys and closes old subscribers
		const oldOfflineSub = sub;
		d1.id = "daemon-renamed";
		d1.sessionName = "Fresh";
		d1.onSessionIdChange?.("daemon-1", "daemon-renamed");
		assert.equal(oldOfflineSub.closed, true);
		const oldSessionEvents = oldOfflineSub.named("session");
		assert.equal(oldSessionEvents.at(-1)?.data.state, "offline");
		detail = await ctx.registry.getSession("daemon-renamed");
		assert.equal(detail?.session.source, "daemon");
		assert.equal(detail?.snapshot.entries.length, 0);
		d1.onEntries?.([], null, "snapshot");

		// chained new session then stop
		d1.id = "daemon-2";
		d1.onSessionIdChange?.("daemon-renamed", "daemon-2");
		const sub2 = new RecordingSubscriber();
		ctx.registry.addSubscriber("daemon-2", sub2);
		await ctx.registry.stopSession("daemon-2");
		assert.equal(d1.stopped, true);
		assert.equal(d1.onEvent, null);
		assert.equal(sub2.closed, true);
		const finalSession = sub2.named("session").at(-1)?.data;
		assert.equal(finalSession.state, "offline");
		assert.equal(finalSession.source, "history");
		assert.equal(finalSession.live, false);
		await assert.rejects(
			() => ctx.registry.stopSession("daemon-2"),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);

		// resume errors
		await assert.rejects(
			() => ctx.registry.resumeSession("does-not-exist"),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);

		// resume a history session
		const histFile = writeSessionFile(sessionsDir, {
			id: "hist-resume",
			cwd: "/tmp",
			entries: [messageEntry("u1", null, "user", "resume me")],
		});
		await ctx.history.scan();
		// already live check
		const liveConn = fakeConn({ sessionId: "live-x" });
		ctx.registry.handleHello(liveConn as any, hello("live-x"));
		await assert.rejects(
			() => ctx.registry.resumeSession("live-x"),
			(error: unknown) => error instanceof RegistryError && error.code === "already_live",
		);
		const resumed = await ctx.registry.resumeSession("hist-resume");
		assert.equal(resumed.id, "hist-resume");
		const d3 = daemons.at(-1)!;
		assert.equal(d3.cwd, "/tmp");
		assert.equal(d3.sessionFile, histFile);
		const resumedDetail = await ctx.registry.getSession("hist-resume");
		assert.equal(resumedDetail?.session.source, "daemon");

		// stop a live extension session: `quit` goes to the extension and the socket
		// closing is what completes the stop
		const quitFrames: Record<string, unknown>[] = [];
		const closingConn = fakeConn({
			sessionId: "live-quit",
			onRequest: (command) => {
				quitFrames.push(command);
				if (command.type === "quit") {
					// pi shuts down on the internal quit command → its socket closes
					setTimeout(() => ctx.registry.handleExtensionClose(closingConn as any), 5);
				}
				return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
			},
		});
		ctx.registry.handleHello(closingConn as any, hello("live-quit"));
		assert.deepEqual(await ctx.registry.stopSession("live-quit"), { closed: "live" });
		assert.equal(quitFrames.at(-1)?.type, "quit");
		assert.equal(await ctx.registry.getSession("live-quit"), null);
		// stop history → not_daemon_owned
		writeSessionFile(sessionsDir, { id: "hist-other", cwd: "/tmp", entries: [] });
		await ctx.history.scan();
		await assert.rejects(
			() => ctx.registry.stopSession("hist-other"),
			(error: unknown) => error instanceof RegistryError && error.code === "not_daemon_owned",
		);

		// unexpected exit marks the session offline and closes the stream
		const sub3 = new RecordingSubscriber();
		ctx.registry.addSubscriber("hist-resume", sub3);
		d3.onExit?.({ code: 1, signal: null, error: "pi rpc exited (code 1)", expected: false });
		assert.equal(sub3.closed, true);
		const exitSession = sub3.named("session").at(-1)?.data;
		assert.equal(exitSession.state, "offline");
		assert.equal(exitSession.error, "pi rpc exited (code 1)");

		// spawn failure surfaces as spawn_failed
		const failing = makeRegistry({
			sessionsDir,
			createRpc: () => {
				const d = new FakeDaemonSession("never");
				d.startError = new Error("ENOENT pi");
				return d;
			},
		});
		await assert.rejects(
			() => failing.registry.newSession("/tmp"),
			(error: unknown) => error instanceof RegistryError && error.code === "spawn_failed",
		);
	} finally {
		ctx.cleanup();
	}
});

test("sequence numbers stay monotonic across reconnects", async () => {
	const ctx = makeRegistry();
	try {
		const conn = fakeConn({ sessionId: "seq-sess" });
		ctx.registry.handleHello(conn as any, hello("seq-sess"));
		ctx.registry.handleSnapshot(conn as any, snapshot("seq-sess"));
		ctx.registry.handleExtensionEvent(conn as any, { type: "tool_start", sessionId: "seq-sess", toolCallId: "t", toolName: "bash", args: {} });
		const snap1 = await ctx.registry.getSnapshotForStream("seq-sess");
		assert.equal(snap1?.seq, 2);
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber("seq-sess", sub);
		ctx.registry.handleExtensionEvent(conn as any, { type: "tool_end", sessionId: "seq-sess", toolCallId: "t", toolName: "bash", isError: true });
		const ev = sub.live()[0];
		assert.equal(ev.id, 3);
		assert.equal(ev.data.seq, 3);
		assert.ok(ev.data.seq > snap1!.seq);
	} finally {
		ctx.cleanup();
	}
});

test("idle auto-stop: stops idle daemon sessions, activity/subscribers reset, 0 disables, env override", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const emptyFile = writeSessionFile(sessionsDir, {
		id: "daemon-1",
		cwd: "/tmp",
		entries: [messageEntry("u1", null, "user", "idle")],
	});
	assert.ok(emptyFile.length > 0);

	// a) small timeout via options → idle child stopped, back to history
	const daemons1: FakeDaemonSession[] = [];
	const ctx1 = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons1), idleTimeoutMs: 70 });
	try {
		await ctx1.history.scan();
		const created = await ctx1.registry.newSession("/tmp");
		assert.equal(created.id, "daemon-1");
		await waitFor(() => daemons1[0].stopped, 2000);
		await waitForAsync(async () => (await ctx1.registry.getSession("daemon-1"))?.session.source === "history", 2000);
		const detail = await ctx1.registry.getSession("daemon-1");
		assert.equal(detail?.session.source, "history");
		assert.equal("ui" in (detail?.snapshot ?? {}), false);
	} finally {
		await ctx1.registry.shutdown();
	}

	// b) activity (commands) resets the timer
	const daemons2: FakeDaemonSession[] = [];
	const ctx2 = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons2), idleTimeoutMs: 400 });
	try {
		const created = await ctx2.registry.newSession("/tmp");
		await delay(200);
		await ctx2.registry.command(created.id, "ping", {});
		await delay(250);
		assert.equal(daemons2[0].stopped, false, "command must have reset the idle timer");
		await waitFor(() => daemons2[0].stopped, 2000);
	} finally {
		await ctx2.registry.shutdown();
	}

	// c) an SSE subscriber keeps the session alive; unsubscribe arms the timer
	const daemons3: FakeDaemonSession[] = [];
	const ctx3 = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons3), idleTimeoutMs: 80 });
	try {
		const created = await ctx3.registry.newSession("/tmp");
		const unsubscribe = ctx3.registry.addSubscriber(created.id, new RecordingSubscriber());
		await delay(220);
		assert.equal(daemons3[0].stopped, false, "subscribers must pause idle auto-stop");
		unsubscribe();
		await waitFor(() => daemons3[0].stopped, 2000);
	} finally {
		await ctx3.registry.shutdown();
	}

	// d) busy state (or a command in flight) pauses the timer
	const daemons4: FakeDaemonSession[] = [];
	const ctx4 = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons4), idleTimeoutMs: 70 });
	try {
		const created = await ctx4.registry.newSession("/tmp");
		daemons4[0].onEvent?.({ type: "state", sessionId: created.id, state: "busy", model: null, thinkingLevel: null, contextUsage: null, title: null, sessionFile: null });
		await delay(200);
		assert.equal(daemons4[0].stopped, false, "busy sessions must not be auto-stopped");
		daemons4[0].onEvent?.({ type: "state", sessionId: created.id, state: "idle", model: null, thinkingLevel: null, contextUsage: null, title: null, sessionFile: null });
		await waitFor(() => daemons4[0].stopped, 2000);
	} finally {
		await ctx4.registry.shutdown();
	}

	// e) env PI_WEB_IDLE_TIMEOUT_MS=0 disables; a small env value works without the option
	const daemons5: FakeDaemonSession[] = [];
	const ctx5 = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons5), env: { PI_WEB_IDLE_TIMEOUT_MS: "0" } });
	const daemons6: FakeDaemonSession[] = [];
	const ctx6 = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons6), env: { PI_WEB_IDLE_TIMEOUT_MS: "60" } });
	try {
		await ctx5.registry.newSession("/tmp");
		await ctx6.registry.newSession("/tmp");
		await waitFor(() => daemons6[0].stopped, 2000);
		assert.equal(daemons5[0].stopped, false, "PI_WEB_IDLE_TIMEOUT_MS=0 must disable auto-stop");
	} finally {
		await ctx5.registry.shutdown();
		await ctx6.registry.shutdown();
		removeDir(sessionsDir);
	}
});

test("daemon commands endpoint helpers: commandsFor maps extension/rpc get_commands", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons) });
	try {
		// live extension: sanitized to name/description/source
		const conn = fakeConn({
			sessionId: "cmd-list-live",
			onRequest: (cmd) =>
				cmd.type === "get_commands"
					? {
							ok: true,
							data: {
								commands: [
									{ name: "deploy", description: "Deploy app", source: "extension", extra: "drop" },
									{ name: "skill:x", source: "skill" },
									{ name: "", source: "bad" },
									{ name: "deploy", source: "duplicate" },
								],
							},
						}
					: { ok: true },
		});
		ctx.registry.handleHello(conn as any, hello("cmd-list-live"));
		ctx.registry.handleSnapshot(conn as any, snapshot("cmd-list-live"));
		assert.deepEqual(await ctx.registry.commandsFor("cmd-list-live"), {
			commands: [
				{ name: "deploy", description: "Deploy app", source: "extension" },
				{ name: "skill:x", source: "skill" },
			],
		});
		const viaCommand = await ctx.registry.command("cmd-list-live", "get_commands", {});
		assert.deepEqual(viaCommand, {
			ok: true,
			data: { commands: [{ name: "deploy", description: "Deploy app", source: "extension" }, { name: "skill:x", source: "skill" }] },
		});
		assert.equal((conn as any).requests.at(-1).type, "get_commands");

		// daemon rpc: routed through rpc.sendCommand("get_commands")
		const created = await ctx.registry.newSession("/tmp");
		assert.deepEqual(await ctx.registry.commandsFor(created.id), {
			commands: [{ name: "fake-cmd", description: "Fake", source: "extension" }],
		});
		assert.equal(daemons[0].commands.at(-1)?.command, "get_commands");

		// unknown session → null; extension error → empty list
		assert.equal(await ctx.registry.commandsFor("nope"), null);
		const failing = fakeConn({ sessionId: "cmd-list-fail", onRequest: () => ({ ok: false, error: "list_commands_failed" }) });
		ctx.registry.handleHello(failing as any, hello("cmd-list-fail"));
		assert.deepEqual(await ctx.registry.commandsFor("cmd-list-fail"), { commands: [] });
	} finally {
		await ctx.registry.shutdown();
		ctx.cleanup();
	}
});

// ---------------------------------------------------------------------------
// On-demand session entry pagination (server side)
// ---------------------------------------------------------------------------

function numberedBranch(count: number, prefix = "e"): Record<string, unknown>[] {
	const entries: Record<string, unknown>[] = [];
	for (let index = 0; index < count; index += 1) {
		const id = `${prefix}${index}`;
		const parentId = index === 0 ? null : `${prefix}${index - 1}`;
		entries.push(index % 2 === 0 ? messageEntry(id, parentId, "user", `msg ${index}`) : messageEntry(id, parentId, "assistant", `reply ${index}`));
	}
	return entries;
}

test("entries: history snapshot, full usage, backward paging and read-only page reads", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	let rpcCalls = 0;
	const ctx = makeRegistry({
		sessionsDir,
		createRpc: (rpcOptions) => {
			rpcCalls += 1;
			return fakeDaemonFactory([], {})(rpcOptions);
		},
	});
	try {
		const count = 130;
		const entries = numberedBranch(count);
		writeSessionFile(sessionsDir, { id: "hist-big", cwd: "/w/big", entries });

		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber("hist-big", sub);

		const detail = await ctx.registry.getSession("hist-big");
		assert.ok(detail);
		const snap = detail!.snapshot;
		assert.equal(snap.source, "history");
		assert.equal(snap.seq, 1);
		assert.equal(snap.entryCount, count);
		// default snapshot tail window is the last 10 entries
		assert.equal(snap.entriesStart, 120);
		assert.equal(snap.entries.length, 10);
		assert.equal(snap.entriesTruncated, true);
		assert.equal((snap.entries[0] as any).id, "e120");
		assert.deepEqual(decodeEntryCursor(snap.entriesBefore!), { id: "e120" });
		// usage totals the FULL branch (65 assistant entries), not just the tail
		assert.deepEqual(snap.usage, { input: 65, output: 65, cacheRead: 0, cacheWrite: 0, totalTokens: 130, costTotal: 0 });

		// `tail` widens the snapshot window and clamps to MAX_SNAPSHOT_TAIL_ENTRIES (80);
		// invalid values fall back to the default of 10
		const wide = await ctx.registry.getSession("hist-big", { tail: "80" });
		assert.equal(wide!.snapshot.entries.length, 80);
		assert.equal(wide!.snapshot.entriesStart, 50);
		assert.equal((wide!.snapshot.entries[0] as any).id, "e50");
		assert.equal((await ctx.registry.getSession("hist-big", { tail: 500 }))!.snapshot.entries.length, 80);
		assert.equal(
			(await ctx.registry.getSession("hist-big", { tail: "abc" }))!.snapshot.entries.length,
			DEFAULT_SNAPSHOT_TAIL_ENTRIES,
		);

		// the `/entries` tail page keeps its own default of 80 entries (unchanged)
		const tail = await ctx.registry.entriesPage("hist-big");
		assert.ok(tail);
		assert.equal(tail!.sessionId, "hist-big");
		assert.deepEqual(tail!.entries.map((e: any) => e.id), wide!.snapshot.entries.map((e: any) => e.id));
		assert.equal(tail!.startIndex, 50);
		assert.equal(tail!.entryCount, count);
		assert.equal(tail!.hasMore, true);
		assert.equal(tail!.before, wide!.snapshot.entriesBefore);

		// the snapshot's own (shorter) cursor still pages back from its window
		const fromSnapshot = await ctx.registry.entriesPage("hist-big", { before: snap.entriesBefore, limit: "30" });
		assert.equal(fromSnapshot!.startIndex, 90);
		assert.deepEqual(fromSnapshot!.entries.map((e: any) => e.id), entries.slice(90, 120).map((e) => e.id));

		// follow cursors backwards with limit 30: 20..49 then 0..19
		const collected: string[] = [];
		const starts: number[] = [];
		const lengths: number[] = [];
		let before: string | null = tail!.before;
		while (before) {
			const page = await ctx.registry.entriesPage("hist-big", { before, limit: "30" });
			assert.ok(page);
			starts.push(page!.startIndex);
			lengths.push(page!.entries.length);
			assert.equal(page!.entryCount, count);
			assert.equal((page!.entries[0] as any).id, `e${page!.startIndex}`);
			assert.equal((page!.entries[page!.entries.length - 1] as any).id, `e${page!.startIndex + page!.entries.length - 1}`);
			assert.equal(page!.hasMore, page!.startIndex > 0);
			assert.equal(page!.before !== null, page!.hasMore);
			collected.unshift(...page!.entries.map((e: any) => e.id));
			before = page!.before;
		}
		assert.deepEqual(starts, [20, 0]);
		assert.deepEqual(lengths, [30, 20]);
		assert.deepEqual(collected, entries.slice(0, 50).map((e) => e.id));

		// read-only: no seq bump, no SSE broadcast, no auto-resume/rpc spawn
		assert.equal(ctx.registry.currentSeq("hist-big"), 1);
		assert.equal(sub.events.length, 0);
		assert.equal(rpcCalls, 0);
	} finally {
		ctx.cleanup();
	}
});

test("entries: stale cursors (malformed, missing id, branch changed), limit clamp, unknown session", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		assert.equal(await ctx.registry.entriesPage("does-not-exist"), null);

		// branch change: cursor pointing at a leaf that is no longer on the active branch
		const entries = [
			messageEntry("a1", null, "user", "one"),
			messageEntry("a2", "a1", "assistant", "two"),
			messageEntry("b1", "a1", "user", "sibling"),
		];
		writeSessionFile(sessionsDir, { id: "hist-branch", cwd: "/w/branch", entries });
		const tail = await ctx.registry.entriesPage("hist-branch", { limit: "1" });
		assert.ok(tail);
		assert.deepEqual(tail!.entries.map((e: any) => e.id), ["b1"]);
		assert.equal(tail!.startIndex, 1);
		assert.deepEqual(decodeEntryCursor(tail!.before!), { id: "b1" });
		const b1Cursor = tail!.before!;

		await assert.rejects(
			() => ctx.registry.entriesPage("hist-branch", { before: "not-a-cursor" }),
			(error: unknown) => error instanceof RegistryError && error.code === "cursor_stale",
		);
		// before the branch change, the b1 cursor resolves to the leaf at index 1
		const beforeLeaf = await ctx.registry.entriesPage("hist-branch", { before: b1Cursor, limit: "2" });
		assert.deepEqual(beforeLeaf!.entries.map((e: any) => e.id), ["a1"]);
		assert.equal(beforeLeaf!.startIndex, 0);
		assert.equal(beforeLeaf!.hasMore, false);
		assert.equal(beforeLeaf!.before, null);

		// append a new leaf branching off a1 → active branch is a1,c1 and the old b1 cursor is stale
		writeSessionFile(sessionsDir, {
			id: "hist-branch",
			cwd: "/w/branch",
			entries: [...entries, messageEntry("c1", "a1", "user", "new leaf")],
		});
		await assert.rejects(
			() => ctx.registry.entriesPage("hist-branch", { before: b1Cursor, limit: "2" }),
			(error: unknown) => error instanceof RegistryError && error.code === "cursor_stale",
		);
		const fresh = await ctx.registry.entriesPage("hist-branch", { limit: "5" });
		assert.deepEqual(fresh!.entries.map((e: any) => e.id), ["a1", "c1"]);

		// limit normalization/clamp
		const bigEntries = numberedBranch(230, "b");
		writeSessionFile(sessionsDir, { id: "hist-clamp", cwd: "/w/clamp", entries: bigEntries });
		const clamped = await ctx.registry.entriesPage("hist-clamp", { limit: "999" });
		assert.equal(clamped!.entries.length, 200);
		assert.equal(clamped!.startIndex, 30);
		assert.equal(clamped!.hasMore, true);
		const zero = await ctx.registry.entriesPage("hist-clamp", { limit: "0" });
		assert.equal(zero!.entries.length, 80);
		const invalid = await ctx.registry.entriesPage("hist-clamp", { limit: "abc" });
		assert.equal(invalid!.entries.length, 80);
		const small = await ctx.registry.entriesPage("hist-clamp", { limit: "2" });
		assert.equal(small!.entries.length, 2);
		assert.equal(small!.startIndex, 228);
	} finally {
		ctx.cleanup();
	}
});

test("entries: legacy no-id history branch pages with index cursors", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		const entries = Array.from({ length: 5 }, (_, index) => ({
			type: "message",
			timestamp: `2025-01-02T03:05:0${index}.000Z`,
			message: { role: "user", content: `legacy ${index}` },
		}));
		writeSessionFile(sessionsDir, { id: "hist-legacy", cwd: "/w/legacy", entries });
		const tail = await ctx.registry.entriesPage("hist-legacy", { limit: "2" });
		assert.equal(tail!.startIndex, 3);
		assert.equal(tail!.hasMore, true);
		assert.deepEqual(decodeEntryCursor(tail!.before!), { i: 3 });
		assert.deepEqual(tail!.entries.map((e: any) => e.message.content), ["legacy 3", "legacy 4"]);

		const middle = await ctx.registry.entriesPage("hist-legacy", { before: tail!.before, limit: "2" });
		assert.equal(middle!.startIndex, 1);
		assert.equal(middle!.hasMore, true);
		assert.deepEqual(decodeEntryCursor(middle!.before!), { i: 1 });
		assert.deepEqual(middle!.entries.map((e: any) => e.message.content), ["legacy 1", "legacy 2"]);

		const root = await ctx.registry.entriesPage("hist-legacy", { before: middle!.before, limit: "2" });
		assert.equal(root!.startIndex, 0);
		assert.equal(root!.hasMore, false);
		assert.equal(root!.before, null);
		assert.deepEqual(root!.entries.map((e: any) => e.message.content), ["legacy 0"]);
	} finally {
		ctx.cleanup();
	}
});

test("entries: live snapshots/broadcasts are tail-trimmed while the full branch stays server-side", async () => {
	const ctx = makeRegistry();
	try {
		const id = "live-big";
		const entries = numberedBranch(90, "l");
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber(id, sub);
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries }));

		const detail = await ctx.registry.getSession(id);
		assert.ok(detail);
		const snap = detail!.snapshot;
		assert.equal(snap.entryCount, 90);
		assert.equal(snap.entriesStart, 80);
		assert.equal(snap.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(snap.entriesTruncated, true);
		assert.equal((snap.entries[0] as any).id, "l80");
		assert.deepEqual(decodeEntryCursor(snap.entriesBefore!), { id: "l80" });
		// full-branch usage: 45 assistant entries (indices 1,3,...,89)
		assert.deepEqual(snap.usage, { input: 45, output: 45, cacheRead: 0, cacheWrite: 0, totalTokens: 90, costTotal: 0 });

		// the snapshot broadcast from handleSnapshot is trimmed identically
		const broadcasts = sub.named("snapshot");
		assert.equal(broadcasts.length, 1);
		const broadcast = broadcasts[0].data;
		assert.equal(broadcast.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(broadcast.entriesStart, 80);
		assert.equal(broadcast.entriesTruncated, true);
		assert.equal(broadcast.entryCount, 90);
		assert.equal(broadcast.entriesBefore, snap.entriesBefore);

		// older pages slice the live record's full active branch (80 → the whole prefix)
		const older = await ctx.registry.entriesPage(id, { before: snap.entriesBefore, limit: "80" });
		assert.ok(older);
		assert.deepEqual(older!.entries.map((e: any) => e.id), entries.slice(0, 80).map((e) => e.id));
		assert.equal(older!.startIndex, 0);
		assert.equal(older!.hasMore, false);
		assert.equal(older!.before, null);
		assert.equal(ctx.registry.currentSeq(id), 1);

		// full record.entries was kept: an appended event still yields entryCount 91
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "message_end",
			sessionId: id,
			message: { role: "assistant", content: [{ type: "text", text: "new" }] },
		});
		const after = await ctx.registry.getSession(id);
		assert.equal(after!.snapshot.entryCount, 91);
		assert.equal(after!.snapshot.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(after!.snapshot.entriesStart, 81);
		assert.equal(ctx.registry.currentSeq(id), 2);
		// the `tail` query value is honored per request
		const wide = await ctx.registry.getSession(id, { tail: MAX_SNAPSHOT_TAIL_ENTRIES });
		assert.equal(wide!.snapshot.entries.length, MAX_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(wide!.snapshot.entriesStart, 11);
	} finally {
		ctx.cleanup();
	}
});

test("entries: daemon records slice uniformly and snapshot broadcasts are trimmed", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons), idleTimeoutMs: 0 });
	try {
		const created = await ctx.registry.newSession(sessionsDir);
		const daemon = daemons[0];
		const entries = numberedBranch(85, "d");
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber(daemon.id, sub);
		daemon.branchEntries = entries;
		daemon.onEntries?.(entries, "d84", "snapshot");

		const detail = await ctx.registry.getSession(created.id);
		assert.ok(detail);
		const snap = detail!.snapshot;
		assert.equal(snap.source, "daemon");
		assert.equal(snap.entryCount, 85);
		assert.equal(snap.entriesStart, 75);
		assert.equal(snap.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(snap.entriesTruncated, true);
		assert.equal((snap.entries[0] as any).id, "d75");
		assert.deepEqual(decodeEntryCursor(snap.entriesBefore!), { id: "d75" });

		const broadcasts = sub.named("snapshot");
		assert.ok(broadcasts.length >= 1);
		const last = broadcasts[broadcasts.length - 1].data;
		assert.equal(last.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(last.entriesStart, 75);
		assert.equal(last.entriesTruncated, true);
		assert.equal(last.entryCount, 85);
		assert.equal(last.entriesBefore, snap.entriesBefore);

		const older = await ctx.registry.entriesPage(created.id, { before: snap.entriesBefore, limit: "75" });
		assert.ok(older);
		assert.equal(older!.entries.length, 75);
		assert.equal((older!.entries[0] as any).id, "d0");
		assert.equal((older!.entries[74] as any).id, "d74");
		assert.equal(older!.startIndex, 0);
		assert.equal(older!.hasMore, false);
		assert.equal(older!.before, null);
		assert.equal(ctx.registry.currentSeq(created.id), 1);

		// exit broadcast (offline snapshot) is tail-trimmed too
		await ctx.registry.stopSession(created.id);
		const afterExit = sub.named("snapshot");
		const exitSnap = afterExit[afterExit.length - 1].data;
		assert.equal(exitSnap.source, "history");
		assert.equal(exitSnap.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(exitSnap.entriesStart, 75);
		assert.equal(exitSnap.entriesTruncated, true);
		assert.equal(exitSnap.entryCount, 85);
		assert.equal(exitSnap.entriesBefore, snap.entriesBefore);
	} finally {
		ctx.cleanup();
	}
});

test("entries: spawn snapshot broadcast is tail-trimmed", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const entries = numberedBranch(85, "s");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({
		sessionsDir,
		createRpc: (rpcOptions) => {
			const session = fakeDaemonFactory(daemons, {})(rpcOptions);
			const originalStart = session.start.bind(session);
			session.start = async () => {
				session.branchEntries = entries;
				session.leafId = "s84";
				session.onEntries?.(entries, "s84", "init");
				await originalStart();
			};
			return session;
		},
	});
	try {
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber("daemon-1", sub);
		const created = await ctx.registry.newSession(sessionsDir);
		assert.equal(created.id, "daemon-1");
		const snaps = sub.named("snapshot");
		assert.ok(snaps.length >= 1);
		const first = snaps[0].data;
		assert.equal(first.source, "daemon");
		assert.equal(first.entryCount, 85);
		assert.equal(first.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(first.entriesStart, 75);
		assert.equal(first.entriesTruncated, true);
		assert.deepEqual(decodeEntryCursor(first.entriesBefore), { id: "s75" });
	} finally {
		ctx.cleanup();
	}
});

test("entries: page reads do not reset daemon idle auto-stop", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons), idleTimeoutMs: 80 });
	try {
		const created = await ctx.registry.newSession(sessionsDir);
		const daemon = daemons[0];
		daemon.branchEntries = [messageEntry("d0", null, "user", "only")];
		daemon.onEntries?.(daemon.branchEntries, "d0", "init");
		const started = Date.now();
		while (!daemon.stopped && Date.now() - started < 1000) {
			const page = await ctx.registry.entriesPage(created.id, { limit: "1" });
			if (!page) break;
			await delay(20);
		}
		assert.equal(daemon.stopped, true);
		assert.ok(Date.now() - started < 800);
	} finally {
		ctx.cleanup();
	}
});

test("stream bootstrap: ?since resumes from the ring buffer, otherwise a trimmed snapshot", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		const id = "resume-live";
		const entries = numberedBranch(12, "r");
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries }));

		// no `since` → trimmed snapshot (default tail 10 of 12 entries)
		const initial = await ctx.registry.streamBootstrap(id);
		assert.ok(initial);
		assert.equal(initial!.mode, "snapshot");
		if (initial!.mode !== "snapshot") return;
		assert.equal(initial!.snapshot.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(initial!.snapshot.entriesStart, 2);
		assert.equal(initial!.snapshot.entriesTruncated, true);
		assert.equal(initial!.session.id, id);

		// two live events advance seq to 3
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "message_end",
			sessionId: id,
			message: { role: "assistant", content: [{ type: "text", text: "new" }] },
		});
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "tool_end",
			sessionId: id,
			toolCallId: "t1",
			toolName: "read",
			isError: false,
		});
		assert.equal(ctx.registry.currentSeq(id), 3);
		assert.equal(initial!.snapshot.seq, 1);

		// the snapshot at seq 1 was a structural refresh → barrier: a client whose
		// watermark is still at 1 cannot prove its cached branch is current
		const atBarrier = await ctx.registry.streamBootstrap(id, { since: "1" });
		assert.equal(atBarrier!.mode, "snapshot");
		assert.equal(atBarrier!.mode === "snapshot" ? atBarrier!.snapshot.seq : -1, 3);

		// since=2 (post-barrier watermark) replays exactly the missed events
		const resumed = await ctx.registry.streamBootstrap(id, { since: 2 });
		assert.ok(resumed);
		assert.equal(resumed!.mode, "resume");
		if (resumed!.mode !== "resume") return;
		assert.equal(resumed!.session.id, id);
		assert.equal(resumed!.seq, 3);
		assert.deepEqual(resumed!.events.map((entry) => entry.seq), [3]);
		assert.equal((resumed!.events[0].event as any).type, "tool_end");

		// since=current → resume with no events at all
		const upToDate = await ctx.registry.streamBootstrap(id, { since: 3 });
		assert.equal(upToDate!.mode, "resume");
		assert.deepEqual(upToDate!.mode === "resume" ? upToDate!.events : ["unexpected"], []);

		// a seq ahead of the server, or malformed, falls back to a snapshot
		for (const since of [99, "abc", "-1", ""]) {
			const fallback = await ctx.registry.streamBootstrap(id, { since });
			assert.equal(fallback!.mode, "snapshot", `expected snapshot for since=${JSON.stringify(since)}`);
		}

		// history sessions keep no authoritative ring: always a fresh snapshot,
		// even when `since` equals the current seq
		writeSessionFile(sessionsDir, { id: "resume-history", cwd: "/w/hist", entries: numberedBranch(14, "h") });
		const historySnap = await ctx.registry.streamBootstrap("resume-history", { since: 1 });
		assert.equal(historySnap!.mode, "snapshot");
		if (historySnap!.mode !== "snapshot") return;
		assert.equal(historySnap!.snapshot.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
		assert.equal(historySnap!.snapshot.entriesStart, 4);
		// unknown session → null (HTTP 404)
		assert.equal(await ctx.registry.streamBootstrap("does-not-exist", { since: 1 }), null);

		// a ring buffer overflow drops the oldest events → resume degrades to a snapshot
		const overflowId = "resume-overflow";
		const overflowConn = fakeConn({ sessionId: overflowId });
		ctx.registry.handleHello(overflowConn as any, hello(overflowId));
		ctx.registry.handleSnapshot(overflowConn as any, snapshot(overflowId));
		for (let index = 0; index < STREAM_RESUME_MAX_EVENTS + 5; index += 1) {
			ctx.registry.handleExtensionEvent(overflowConn as any, {
				type: "tool_end",
				sessionId: overflowId,
				toolCallId: `t${index}`,
				toolName: "read",
				isError: false,
			});
		}
		const current = ctx.registry.currentSeq(overflowId);
		assert.equal(current, 1 + STREAM_RESUME_MAX_EVENTS + 5);
		// from 1 is below the structural barrier, from 2 is past it but outside the ring
		assert.equal((await ctx.registry.streamBootstrap(overflowId, { since: 1 }))!.mode, "snapshot");
		assert.equal((await ctx.registry.streamBootstrap(overflowId, { since: 2 }))!.mode, "snapshot");
		const covered = await ctx.registry.streamBootstrap(overflowId, { since: current - 3 });
		assert.equal(covered!.mode, "resume");
		assert.deepEqual(covered!.mode === "resume" ? covered!.events.map((entry) => entry.seq) : [], [current - 2, current - 1, current]);
		// disconnect drops the ring: the next bootstrap is a snapshot again
		ctx.registry.handleExtensionClose(overflowConn as any);
		assert.equal(await ctx.registry.streamBootstrap(overflowId, { since: current }), null);
	} finally {
		ctx.cleanup();
	}
});

test("stream bootstrap: event bytes are bounded in the resume ring (large message_end drops old events)", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		const id = "resume-bytes";
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id));
		// two huge message_end frames (> STREAM_RESUME_MAX_BYTES together) evict the
		// earlier small event and then the first huge one from the ring
		const payload = "x".repeat(Math.ceil(STREAM_RESUME_MAX_BYTES * 0.6));
		ctx.registry.handleExtensionEvent(conn as any, { type: "tool_end", sessionId: id, toolCallId: "t0", toolName: "read", isError: false });
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "message_end",
			sessionId: id,
			message: { role: "assistant", content: [{ type: "text", text: payload }] },
		});
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "message_end",
			sessionId: id,
			message: { role: "assistant", content: [{ type: "text", text: payload }] },
		});
		assert.equal(ctx.registry.currentSeq(id), 4);
		// the client needs event 3, which the byte cap already dropped → snapshot
		const stale = await ctx.registry.streamBootstrap(id, { since: 2 });
		assert.equal(stale!.mode, "snapshot");
		// the newest event is always kept → resuming from seq 3 replays it
		const resumed = await ctx.registry.streamBootstrap(id, { since: 3 });
		assert.equal(resumed!.mode, "resume");
		assert.deepEqual(resumed!.mode === "resume" ? resumed!.events.map((entry) => entry.seq) : [], [4]);
		// watermark past the last event: nothing to replay, no snapshot needed
		assert.equal((await ctx.registry.streamBootstrap(id, { since: 4 }))!.mode, "resume");
	} finally {
		ctx.cleanup();
	}
});

test("stream bootstrap: a structural snapshot refresh forces a snapshot on reconnect (compaction while disconnected)", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		const id = "resume-compact";
		const conn = fakeConn({ sessionId: id });
		const before = numberedBranch(22, "c");
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries: before }));

		// a browser connects, gets the snapshot at seq 1 (its watermark) and drops off
		const connected = await ctx.registry.streamBootstrap(id);
		assert.equal(connected!.mode, "snapshot");
		const watermark = connected!.mode === "snapshot" ? connected!.snapshot.seq : -1;
		assert.equal(watermark, 1);

		// while nobody is connected the extension compacts: the branch shrinks from
		// 22 to 3 entries, but the snapshot neither advances `seq` nor emits events
		const compacted = numberedBranch(3, "c");
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries: compacted, reason: "compact" }));
		assert.equal(ctx.registry.currentSeq(id), 1);

		// reconnecting with the old watermark must NOT be told "you are up to date":
		// the client would keep the 20 pre-compaction items forever
		const reconnect = await ctx.registry.streamBootstrap(id, { since: watermark });
		assert.equal(reconnect!.mode, "snapshot");
		if (reconnect!.mode !== "snapshot") return;
		assert.equal(reconnect!.snapshot.entryCount, 3);
		assert.equal(reconnect!.snapshot.entries.length, 3);
		assert.equal(reconnect!.snapshot.entriesTruncated, false);
		assert.deepEqual(reconnect!.snapshot.entries.map((entry: any) => entry.id), ["c0", "c1", "c2"]);

		// one event after the refresh moves the watermark past the barrier → resume again
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "message_end",
			sessionId: id,
			message: { role: "assistant", content: [{ type: "text", text: "after compact" }] },
		});
		assert.equal(ctx.registry.currentSeq(id), 2);
		const resumed = await ctx.registry.streamBootstrap(id, { since: 2 });
		assert.equal(resumed!.mode, "resume");
		assert.deepEqual(resumed!.mode === "resume" ? resumed!.events : [], []);

		// a branch switch without compaction is a structural refresh too
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries: numberedBranch(2, "t"), reason: "tree" }));
		const afterTree = await ctx.registry.streamBootstrap(id, { since: 2 });
		assert.equal(afterTree!.mode, "snapshot");
		assert.equal(afterTree!.mode === "snapshot" ? afterTree!.snapshot.entryCount : -1, 2);
	} finally {
		ctx.cleanup();
	}
});

test("entry text cap (方案 A): snapshots/pages are truncated, entryFull returns the original entry", async () => {
	const ctx = makeRegistry();
	try {
		const id = "sess-trunc";
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		const huge = `giant output ${"g".repeat(80 * 1024)}`;
		const bigEntry = {
			type: "message",
			id: "tool-1",
			parentId: "u1",
			timestamp: "2025-01-01T00:00:01.000Z",
			message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: huge, timestamp: 1 },
		};
		const smallEntry = messageEntry("u1", "sys", "user", "please run it");
		ctx.registry.handleSnapshot(
			conn as any,
			snapshot(id, {
				entries: [
					{ type: "message", id: "sys", parentId: null, timestamp: "2025-01-01T00:00:00.000Z", message: { role: "system", content: "prompt" } },
					smallEntry,
					bigEntry,
				],
				leafId: "tool-1",
			}),
		);

		// snapshots carry the truncated copy + marker
		const detail = await ctx.registry.getSession(id, { tail: 10 });
		const snapEntries = detail!.snapshot.entries as any[];
		const truncated = snapEntries[2];
		assert.equal(truncated.truncated, true);
		assert.equal(truncated.originalBytes, Buffer.byteLength(huge, "utf8"));
		assert.equal(truncated.keptBytes, 32 * 1024);
		assert.ok(huge.startsWith(truncated.message.content));
		assert.equal(typeof truncated.entryRef, "string");
		// entries below the cap keep the old wire shape
		assert.equal(snapEntries[1].truncated, undefined);

		// the entries page truncates identically
		const page = await ctx.registry.entriesPage(id, { limit: 10 });
		const pageEntry = (page!.entries as any[])[2];
		assert.equal(pageEntry.truncated, true);
		assert.equal(pageEntry.entryRef, truncated.entryRef);
		// the live record itself keeps the original entry
		const full = await ctx.registry.entryFull(id, truncated.entryRef);
		assert.equal((full!.entry as any).message.content, huge);
		assert.equal(full!.entryBytes, JSON.stringify(bigEntry).length);

		// unknown ref → entry_not_found, unknown session → null
		await assert.rejects(
			() => ctx.registry.entryFull(id, "no-such-ref"),
			(error: unknown) => error instanceof RegistryError && error.code === "entry_not_found",
		);
		assert.equal(await ctx.registry.entryFull("nope", "x"), null);

		// an entry above MAX_ENTRY_FULL_BYTES is refused instead of buffered
		const giant = {
			type: "message",
			id: "giant-1",
			parentId: "tool-1",
			timestamp: "2025-01-01T00:00:02.000Z",
			message: { role: "toolResult", toolCallId: "c2", toolName: "read", content: "x".repeat(MAX_ENTRY_FULL_BYTES + 1024), timestamp: 2 },
		};
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries: [smallEntry, giant], leafId: "giant-1" }));
		await assert.rejects(
			() => ctx.registry.entryFull(id, "giant-1"),
			(error: unknown) => error instanceof RegistryError && error.code === "entry_too_large",
		);

		// history sessions go through the same construction
		const dir = makeTempDir("pi-web-registry-trunc-");
		try {
			writeSessionFile(dir, { id: "hist-trunc", cwd: "/work/t", entries: [smallEntry, bigEntry] });
			const hist = makeRegistry({ sessionsDir: dir });
			try {
				const histDetail = await hist.registry.getSession("hist-trunc");
				const histEntry = (histDetail!.snapshot.entries as any[])[1];
				assert.equal(histEntry.truncated, true);
				assert.equal(histEntry.originalBytes, Buffer.byteLength(huge, "utf8"));
				const histFull = await hist.registry.entryFull("hist-trunc", histEntry.entryRef);
				assert.equal((histFull!.entry as any).message.content, huge);
				// reading pages/full entries stays read-only (no seq bump, no resume)
				assert.equal(hist.registry.currentSeq("hist-trunc"), 1);
			} finally {
				hist.cleanup();
			}
		} finally {
			removeDir(dir);
		}
	} finally {
		ctx.cleanup();
	}
});

test("foreign-live session: prewarm/resume/command never spawn a second pi on the same session", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	writeSessionFile(sessionsDir, { id: "hist-quiet", cwd: "/work/q", entries: [messageEntry("u1", null, "user", "quiet")] });
	const daemons: FakeDaemonSession[] = [];
	const probeCalls: Array<{ id: string; excludePids: number[] }> = [];
	let foreignPid: number | null = 9001;
	const ctx = makeRegistry({
		sessionsDir,
		createRpc: fakeDaemonFactory(daemons),
		findForeignLive: (id, excludePids) => {
			probeCalls.push({ id, excludePids: [...excludePids] });
			return foreignPid !== null && id === "hist-quiet" ? { pid: foreignPid, source: "status" } : null;
		},
	});
	try {
		// a daemon-owned child exists (its rpc pid must be excluded from the probe)
		const created = await ctx.registry.newSession("/tmp");
		const daemonPid = daemons[0].pid!;

		// prewarm: no spawn, answered as already live
		assert.equal(await ctx.registry.prewarm("hist-quiet"), "live");
		assert.equal(daemons.length, 1, "prewarm must not spawn for a foreign-live session");
		assert.ok(probeCalls.at(-1)?.excludePids.includes(daemonPid), "daemon rpc children must be excluded");

		// explicit resume → already_live with the foreign pid in the message
		await assert.rejects(
			() => ctx.registry.resumeSession("hist-quiet"),
			(error: unknown) => error instanceof RegistryError && error.code === "already_live" && error.message === "live in pi process 9001",
		);

		// auto-resume commands → live_elsewhere + pid, no spawn, nothing pending
		const prompt = await ctx.registry.command("hist-quiet", "prompt", { text: "hello" });
		assert.deepEqual(prompt, { ok: false, error: "live_elsewhere", pid: 9001, message: "live in pi process 9001" });
		const renamed = await ctx.registry.command("hist-quiet", "set_session_name", { name: "x" });
		assert.equal(renamed.ok, false);
		assert.equal(renamed.error, "live_elsewhere");
		await delay(50);
		assert.equal(daemons.length, 1, "no daemon child may be spawned for a foreign-live session");
		// the session is still served read-only from history
		assert.equal((await ctx.registry.getSession("hist-quiet"))?.session.source, "history");
		assert.ok(created.id.length > 0);

		// once the foreign process is gone the auto-resume works again
		foreignPid = null;
		const resumed = await ctx.registry.command("hist-quiet", "prompt", { text: "now resume" });
		assert.equal(resumed.ok, true);
		assert.equal(daemons.length, 2, "the session resumes normally after the foreign pi exited");
	} finally {
		await ctx.registry.shutdown();
		ctx.cleanup();
	}
});

test("spawn race: the session becomes live while the rpc child starts → child stopped, already_live, no daemon record", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	writeSessionFile(sessionsDir, { id: "hist-race-live", cwd: "/tmp", entries: [messageEntry("u1", null, "user", "race")] });
	writeSessionFile(sessionsDir, { id: "hist-race-foreign", cwd: "/tmp", entries: [messageEntry("u1", null, "user", "race")] });
	const daemons: FakeDaemonSession[] = [];
	let registryRef: SessionRegistry | null = null;
	let foreignAfterStart: number | null = null;
	const conns: Array<ReturnType<typeof fakeConn>> = [];

	const ctx = makeRegistry({
		sessionsDir,
		createRpc: (rpcOptions) => {
			const fromFile = rpcOptions.sessionFile
				? rpcOptions.sessionFile.split("/").pop()!.replace(/\.jsonl$/, "").split("_").pop()
				: null;
			const d = new FakeDaemonSession(fromFile || `daemon-${daemons.length + 1}`);
			d.cwd = rpcOptions.cwd;
			d.sessionFile = rpcOptions.sessionFile ?? null;
			const originalStart = d.start.bind(d);
			d.start = async () => {
				await originalStart();
				if (d.id === "hist-race-live") {
					// the terminal pi's extension reconnects to the socket mid-spawn
					const conn = fakeConn({ sessionId: d.id });
					conns.push(conn);
					registryRef!.handleHello(conn as any, hello(d.id, { pid: 31337 }));
				} else if (d.id === "hist-race-foreign") {
					// a terminal pi holds the session but its extension is still offline
					foreignAfterStart = 31337;
				}
			};
			daemons.push(d);
			return d;
		},
		findForeignLive: (id, excludePids) => {
			// our own freshly spawned rpc child publishes the same records: never foreign
			const own = daemons.at(-1)?.pid;
			if (own !== undefined && own === foreignAfterStart) return null;
			if (foreignAfterStart !== null && id === "hist-race-foreign" && !excludePids.has(foreignAfterStart)) {
				return { pid: foreignAfterStart, source: "status" };
			}
			return null;
		},
	});
	registryRef = ctx.registry;
	try {
		await ctx.history.scan();

		// (a) live hello arrived during rpc.start()
		await assert.rejects(
			() => ctx.registry.resumeSession("hist-race-live"),
			(error: unknown) => error instanceof RegistryError && error.code === "already_live" && error.message === "live in pi process 31337",
		);
		assert.equal(daemons[0].stopped, true, "the conflicting rpc child must be stopped");
		const liveDetail = await ctx.registry.getSession("hist-race-live");
		assert.equal(liveDetail?.session.source, "live");

		// (b) a foreign pi process holds the session (detected via the liveness records)
		await assert.rejects(
			() => ctx.registry.resumeSession("hist-race-foreign"),
			(error: unknown) => error instanceof RegistryError && error.code === "already_live" && error.message === "live in pi process 31337",
		);
		assert.equal(daemons[1].stopped, true, "the conflicting rpc child must be stopped");
		const foreignDetail = await ctx.registry.getSession("hist-race-foreign");
		assert.equal(foreignDetail?.session.source, "history", "no daemon record may be registered");
		assert.equal(foreignDetail?.session.live, false);
	} finally {
		await ctx.registry.shutdown();
		ctx.cleanup();
	}
});

test("a terminal pi reconnecting wins over the daemon-owned child (handleHello stops the rpc)", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const daemons: FakeDaemonSession[] = [];
	const ctx = makeRegistry({ sessionsDir, createRpc: fakeDaemonFactory(daemons) });
	try {
		const created = await ctx.registry.newSession("/tmp");
		const d1 = daemons[0];
		assert.equal(d1.started, true);
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber(created.id, sub);

		// the human's terminal pi reconnects for the same session
		const conn = fakeConn({ sessionId: created.id });
		ctx.registry.handleHello(conn as any, hello(created.id, { pid: 8080 }));
		assert.equal(d1.stopped, true, "daemon rpc child must be stopped");
		assert.equal(d1.onEvent, null, "hooks detached");
		const detail = await ctx.registry.getSession(created.id);
		assert.equal(detail?.session.source, "live");
		assert.equal(detail?.session.owner, "cli");
		assert.equal(detail?.session.pid, 8080);
		assert.deepEqual(detail?.snapshot.entries, [], "the fresh live record starts empty (snapshot follows)");

		// the daemon record is gone: once the live connection closes the session is history, not daemon
		ctx.registry.handleExtensionClose(conn as any);
		assert.equal(await ctx.registry.getSession(created.id), null);
		// an unexpected exit of the old child must not resurrect or re-notify it
		const updates = sub.named("session");
		sub.close?.();
		assert.ok(updates.length > 0);
	} finally {
		await ctx.registry.shutdown();
		ctx.cleanup();
	}
});

test("live /stop: quit failure and a pi that never disconnects are reported, never faked", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir, liveQuitTimeoutMs: 60 });
	try {
		// a) the extension answers `unknown_command` (pi-web extension too old)
		const refusing = fakeConn({ sessionId: "live-refuse", onRequest: () => ({ ok: false, error: "unknown_command" }) });
		ctx.registry.handleHello(refusing as any, hello("live-refuse"));
		await assert.rejects(
			() => ctx.registry.stopSession("live-refuse"),
			(error: unknown) => error instanceof RegistryError && error.code === "quit_failed" && /unknown_command/.test(error.message),
		);
		assert.equal((await ctx.registry.getSession("live-refuse"))?.session.source, "live", "the session stays live after a failed quit");

		// b) the extension acks quit but its socket never closes
		const silent = fakeConn({ sessionId: "live-silent", onRequest: () => ({ ok: true, data: { disposition: "dispatched_unconfirmed" } }) });
		ctx.registry.handleHello(silent as any, hello("live-silent"));
		await assert.rejects(
			() => ctx.registry.stopSession("live-silent"),
			(error: unknown) => error instanceof RegistryError && error.code === "quit_failed" && /did not quit within 60ms/.test(error.message),
		);
		await ctx.registry.shutdown();
	} finally {
		ctx.cleanup();
	}
});

test("live /stop: a socket that closes before the quit ack is read counts as closed", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir, liveQuitTimeoutMs: 200 });
	try {
		// a) the socket closes while the quit ack is in flight: `ConnectionImpl.failAll`
		//    fails the pending request with `disconnected` and `handleExtensionClose`
		//    drops the live record — the pi did quit, so the close is a success.
		let vanished!: ReturnType<typeof fakeConn>;
		vanished = fakeConn({
			sessionId: "live-vanished",
			onRequest: (command) => {
				if (command.type !== "quit") return { ok: true, data: { pong: true } };
				vanished.closed = true;
				ctx.registry.handleExtensionClose(vanished as any);
				return { ok: false, error: "disconnected" };
			},
		});
		ctx.registry.handleHello(vanished as any, hello("live-vanished"));
		assert.equal((await ctx.registry.getSession("live-vanished"))?.session.source, "live");
		assert.deepEqual(await ctx.registry.stopSession("live-vanished"), { closed: "live" });
		assert.equal(await ctx.registry.getSession("live-vanished"), null, "the live record is gone after the quit");

		// b) the connection is closed but its live record was not cleaned up yet: the
		//    observed disconnect is still a successful close (never a quit_failed toast).
		let orphaned!: ReturnType<typeof fakeConn>;
		orphaned = fakeConn({
			sessionId: "live-orphaned",
			onRequest: (command) => {
				if (command.type !== "quit") return { ok: true, data: { pong: true } };
				orphaned.closed = true;
				return { ok: false, error: "disconnected" };
			},
		});
		ctx.registry.handleHello(orphaned as any, hello("live-orphaned"));
		assert.deepEqual(await ctx.registry.stopSession("live-orphaned"), { closed: "live" });
	} finally {
		await ctx.registry.shutdown();
		ctx.cleanup();
	}
});
