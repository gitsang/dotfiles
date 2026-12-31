import test from "node:test";
import assert from "node:assert/strict";
import { HistoryIndex } from "../src/history.ts";
import { decodeEntryCursor } from "../src/entries.ts";
import { NOOP_LOGGER } from "../src/log.ts";
import { RegistryError, SessionRegistry, WEB_FOCUS_DEDUPE_MS, type SessionRegistryOptions } from "../src/sessions.ts";
import type { ExtensionConnection, ExtensionHello } from "../src/extension-server.ts";
import type { CommandResult, StreamSubscriber } from "../src/wire.ts";
import { DEFAULT_COMMAND_TIMEOUT_MS, DEFAULT_SNAPSHOT_TAIL_ENTRIES, MAX_ENTRY_FULL_BYTES, MAX_SNAPSHOT_TAIL_ENTRIES } from "../src/wire.ts";
import { PROMPT_COMMAND_TIMEOUT_MS } from "../src/wire.ts";
import { STREAM_RESUME_MAX_BYTES, STREAM_RESUME_MAX_EVENTS } from "../src/wire.ts";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { CliLaunchError, LAUNCH_TOKEN_ENV_VAR, type CliLaunchHandle, type CliLaunchRequest, type CliLauncher } from "../src/cli-launcher.ts";
import { SOCKET_PATH_ENV_VAR } from "../src/paths.ts";
import { makeTempDir, messageEntry, removeDir, waitForAsync, waitForValue, writeSessionFile } from "./helpers.ts";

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
	/** Test-side write access to the (readonly on the wire type) connection state. */
	closed: boolean;
	destroyed: boolean;
	requests: Record<string, unknown>[];
	timeouts: number[];
	/** Every frame written to this connection (commands AND notifications). */
	sent: unknown[];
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
		sent: [] as unknown[],
		send(frame: unknown) {
			conn.sent.push(frame);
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
		closed: boolean;
		destroyed: boolean;
		requests: Record<string, unknown>[];
		timeouts: number[];
		sent: unknown[];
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

test("lists live sessions sorted with busy first; everything else is unknown", async () => {
	const sessionsDir = makeTempDir("pi-web-registry-");
	const ctx = makeRegistry({ sessionsDir });
	try {
		// a session file on disk is NOT a registry session any more (live only)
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
			entries: [messageEntry("u1", null, "user", "disk only", "2025-01-01T00:00:10.000Z")],
		});
		assert.deepEqual(await ctx.registry.listSessions(), []);

		// live extension session: its session file fills in metadata until the first snapshot
		const conn = fakeConn({ sessionId: "live-1" });
		ctx.registry.handleHello(conn as any, hello("live-1", { state: "idle", cwd: "/work/alpha" }));
		await waitForAsync(async () => (await ctx.registry.listSessions())[0]?.messageCount === 1);
		const hydrated = (await ctx.registry.listSessions())[0];
		assert.equal(hydrated.id, "live-1");
		assert.equal(hydrated.createdAt, "2025-01-01T00:00:00.000Z");
		assert.equal(hydrated.title, "disk only");

		ctx.registry.handleSnapshot(conn as any, snapshot("live-1", { state: "idle" }));
		const list = await ctx.registry.listSessions();
		assert.deepEqual(list.map((s) => s.id), ["live-1"]);
		const liveSummary = list[0];
		assert.equal(liveSummary.source, "live");
		assert.equal(liveSummary.owner, "cli");
		assert.equal(liveSummary.live, true);
		assert.equal(liveSummary.title, "Fix the bug");
		assert.equal(liveSummary.project, "alpha");
		assert.equal(liveSummary.messageCount, 1);
		assert.equal(liveSummary.pid, 4242);
		assert.deepEqual(liveSummary.model, { provider: "anthropic", id: "claude-x" });

		// busy session sorts first
		const connBusy = fakeConn({ sessionId: "live-busy" });
		ctx.registry.handleHello(connBusy as any, hello("live-busy", { state: "busy" }));
		const list3 = await ctx.registry.listSessions();
		assert.deepEqual(list3.map((s) => s.id), ["live-busy", "live-1"]);
		assert.equal(list3[0].state, "busy");

		// non-live ids are unknown on every query
		for (const id of ["hist-1", "nope"]) {
			assert.equal(await ctx.registry.getSession(id), null, `getSession ${id}`);
			assert.equal(await ctx.registry.getSummary(id), null, `getSummary ${id}`);
			assert.equal(await ctx.registry.getSnapshotForStream(id), null, `getSnapshotForStream ${id}`);
			assert.equal(await ctx.registry.entriesPage(id), null, `entriesPage ${id}`);
			assert.equal(await ctx.registry.entryFull(id, "x"), null, `entryFull ${id}`);
			assert.equal(await ctx.registry.modelsFor(id), null, `modelsFor ${id}`);
			assert.equal(await ctx.registry.commandsFor(id), null, `commandsFor ${id}`);
			assert.equal(await ctx.registry.streamBootstrap(id), null, `streamBootstrap ${id}`);
			await assert.rejects(
				() => ctx.registry.command(id, "prompt", { text: "hi" }),
				(error: unknown) => error instanceof RegistryError && error.code === "not_found",
			);
			await assert.rejects(
				() => ctx.registry.stopSession(id),
				(error: unknown) => error instanceof RegistryError && error.code === "not_found",
			);
		}
	} finally {
		ctx.cleanup();
	}
});

test("live session: compaction state is tracked from state/snapshot and cleared on state", async () => {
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

	// disconnect drops the live record: the session is unknown (no offline row)
	ctx.registry.handleExtensionClose(conn as any);
	assert.equal(await ctx.registry.getSession(id), null);
	const lastSession = sub.named("session").slice(-1)[0].data;
	assert.equal(lastSession.live, true, "no offline summary is emitted on disconnect");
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

	// disconnect → the live record is gone; the stream stays open for a reconnect
	const sessionsBefore = sub.named("session").length;
	ctx.registry.handleExtensionClose(conn as any);
	assert.equal(sub.named("session").length, sessionsBefore, "no offline summary on disconnect");
	assert.equal(sub.closed, false);
	assert.equal(await ctx.registry.getSession(id), null);
	// stale close from a non-owning connection is ignored
	ctx.registry.handleExtensionClose(otherConn as any);
	ctx.cleanup();
});

test("handoff drops the old live session and notifies its subscribers", async () => {
	const ctx = makeRegistry();
	try {
		const oldId = "old-session";
		const newId = "new-session";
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

		// only the new session is live; the old id is unknown
		const list = await ctx.registry.listSessions();
		assert.deepEqual(list.map((s) => s.id), [newId]);
		assert.equal(list[0].source, "live");
		assert.equal(await ctx.registry.getSession(oldId), null);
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
		// closing the old connection must not drop the live record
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

test("commandsFor maps the live extension get_commands list", async () => {
	const ctx = makeRegistry();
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

		// unknown session → null; extension error → empty list
		assert.equal(await ctx.registry.commandsFor("nope"), null);
		const failing = fakeConn({ sessionId: "cmd-list-fail", onRequest: () => ({ ok: false, error: "list_commands_failed" }) });
		ctx.registry.handleHello(failing as any, hello("cmd-list-fail"));
		assert.deepEqual(await ctx.registry.commandsFor("cmd-list-fail"), { commands: [] });
	} finally {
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

test("entries: live snapshot, full usage, backward paging and read-only page reads", async () => {
	const ctx = makeRegistry();
	try {
		const count = 130;
		const id = "live-paging";
		const entries = numberedBranch(count);
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber(id, sub);
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries, leafId: "e129" }));

		const detail = await ctx.registry.getSession(id);
		assert.ok(detail);
		const snap = detail!.snapshot;
		assert.equal(snap.source, "live");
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
		const wide = await ctx.registry.getSession(id, { tail: "80" });
		assert.equal(wide!.snapshot.entries.length, 80);
		assert.equal(wide!.snapshot.entriesStart, 50);
		assert.equal((wide!.snapshot.entries[0] as any).id, "e50");
		assert.equal((await ctx.registry.getSession(id, { tail: 500 }))!.snapshot.entries.length, 80);
		assert.equal(
			(await ctx.registry.getSession(id, { tail: "abc" }))!.snapshot.entries.length,
			DEFAULT_SNAPSHOT_TAIL_ENTRIES,
		);

		// the `/entries` tail page keeps its own default of 80 entries (unchanged)
		const tail = await ctx.registry.entriesPage(id);
		assert.ok(tail);
		assert.equal(tail!.sessionId, id);
		assert.deepEqual(tail!.entries.map((e: any) => e.id), wide!.snapshot.entries.map((e: any) => e.id));
		assert.equal(tail!.startIndex, 50);
		assert.equal(tail!.entryCount, count);
		assert.equal(tail!.hasMore, true);
		assert.equal(tail!.before, wide!.snapshot.entriesBefore);

		// the snapshot's own (shorter) cursor still pages back from its window
		const fromSnapshot = await ctx.registry.entriesPage(id, { before: snap.entriesBefore, limit: "30" });
		assert.equal(fromSnapshot!.startIndex, 90);
		assert.deepEqual(fromSnapshot!.entries.map((e: any) => e.id), entries.slice(90, 120).map((e) => e.id));

		// follow cursors backwards with limit 30: 20..49 then 0..19
		const collected: string[] = [];
		const starts: number[] = [];
		const lengths: number[] = [];
		let before: string | null = tail!.before;
		while (before) {
			const page = await ctx.registry.entriesPage(id, { before, limit: "30" });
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

		// read-only: page reads bump no seq and emit no SSE frame
		const eventsBefore = sub.events.length;
		await ctx.registry.entriesPage(id, { limit: "30" });
		assert.equal(ctx.registry.currentSeq(id), 1);
		assert.equal(sub.events.length, eventsBefore);
	} finally {
		ctx.cleanup();
	}
});

test("entries: stale cursors (malformed, missing id, branch changed), limit clamp, unknown session", async () => {
	const ctx = makeRegistry();
	try {
		assert.equal(await ctx.registry.entriesPage("does-not-exist"), null);

		// branch change: a cursor pointing at a leaf that is no longer on the active branch
		const id = "sess-branch";
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		const entries = [
			messageEntry("a1", null, "user", "one"),
			messageEntry("a2", "a1", "assistant", "two"),
			messageEntry("b1", "a1", "user", "sibling"),
		];
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries, leafId: "b1" }));
		const tail = await ctx.registry.entriesPage(id, { limit: "1" });
		assert.ok(tail);
		assert.deepEqual(tail!.entries.map((e: any) => e.id), ["b1"]);
		assert.equal(tail!.startIndex, 2);
		assert.deepEqual(decodeEntryCursor(tail!.before!), { id: "b1" });
		const b1Cursor = tail!.before!;

		await assert.rejects(
			() => ctx.registry.entriesPage(id, { before: "not-a-cursor" }),
			(error: unknown) => error instanceof RegistryError && error.code === "cursor_stale",
		);
		// the b1 cursor resolves to the two entries before it
		const beforeLeaf = await ctx.registry.entriesPage(id, { before: b1Cursor, limit: "2" });
		assert.deepEqual(beforeLeaf!.entries.map((e: any) => e.id), ["a1", "a2"]);
		assert.equal(beforeLeaf!.startIndex, 0);
		assert.equal(beforeLeaf!.hasMore, false);
		assert.equal(beforeLeaf!.before, null);

		// a branch switch (refresh snapshot without b1) makes the old cursor stale
		ctx.registry.handleSnapshot(
			conn as any,
			snapshot(id, { entries: [messageEntry("a1", null, "user", "one"), messageEntry("c1", "a1", "user", "new leaf")], leafId: "c1" }),
		);
		await assert.rejects(
			() => ctx.registry.entriesPage(id, { before: b1Cursor, limit: "2" }),
			(error: unknown) => error instanceof RegistryError && error.code === "cursor_stale",
		);
		const fresh = await ctx.registry.entriesPage(id, { limit: "5" });
		assert.deepEqual(fresh!.entries.map((e: any) => e.id), ["a1", "c1"]);

		// limit normalization/clamp
		const clampId = "sess-clamp";
		const clampConn = fakeConn({ sessionId: clampId });
		ctx.registry.handleHello(clampConn as any, hello(clampId));
		ctx.registry.handleSnapshot(clampConn as any, snapshot(clampId, { entries: numberedBranch(230, "b") }));
		const clamped = await ctx.registry.entriesPage(clampId, { limit: "999" });
		assert.equal(clamped!.entries.length, 200);
		assert.equal(clamped!.startIndex, 30);
		assert.equal(clamped!.hasMore, true);
		const zero = await ctx.registry.entriesPage(clampId, { limit: "0" });
		assert.equal(zero!.entries.length, 80);
		const invalid = await ctx.registry.entriesPage(clampId, { limit: "abc" });
		assert.equal(invalid!.entries.length, 80);
		const small = await ctx.registry.entriesPage(clampId, { limit: "2" });
		assert.equal(small!.entries.length, 2);
		assert.equal(small!.startIndex, 228);
	} finally {
		ctx.cleanup();
	}
});

test("entries: legacy no-id branch pages with index cursors", async () => {
	const ctx = makeRegistry();
	try {
		const id = "sess-legacy";
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		const entries = Array.from({ length: 5 }, (_, index) => ({
			type: "message",
			timestamp: `2025-01-02T03:05:0${index}.000Z`,
			message: { role: "user", content: `legacy ${index}` },
		}));
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { entries }));
		const tail = await ctx.registry.entriesPage(id, { limit: "2" });
		assert.equal(tail!.startIndex, 3);
		assert.equal(tail!.hasMore, true);
		assert.deepEqual(decodeEntryCursor(tail!.before!), { i: 3 });
		assert.deepEqual(tail!.entries.map((e: any) => e.message.content), ["legacy 3", "legacy 4"]);

		const middle = await ctx.registry.entriesPage(id, { before: tail!.before, limit: "2" });
		assert.equal(middle!.startIndex, 1);
		assert.equal(middle!.hasMore, true);
		assert.deepEqual(decodeEntryCursor(middle!.before!), { i: 1 });
		assert.deepEqual(middle!.entries.map((e: any) => e.message.content), ["legacy 1", "legacy 2"]);

		const root = await ctx.registry.entriesPage(id, { before: middle!.before, limit: "2" });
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

		// a second live session goes through the same construction
		const other = makeRegistry();
		try {
			const otherConn = fakeConn({ sessionId: "live-trunc-2" });
			other.registry.handleHello(otherConn as any, hello("live-trunc-2"));
			other.registry.handleSnapshot(otherConn as any, snapshot("live-trunc-2", { entries: [smallEntry, bigEntry], leafId: "tool-1" }));
			const otherDetail = await other.registry.getSession("live-trunc-2");
			const otherEntry = (otherDetail!.snapshot.entries as any[])[1];
			assert.equal(otherEntry.truncated, true);
			assert.equal(otherEntry.originalBytes, Buffer.byteLength(huge, "utf8"));
			const otherFull = await other.registry.entryFull("live-trunc-2", otherEntry.entryRef);
			assert.equal((otherFull!.entry as any).message.content, huge);
			// reading pages/full entries stays read-only (no seq bump)
			assert.equal(other.registry.currentSeq("live-trunc-2"), 1);
		} finally {
			other.cleanup();
		}
	} finally {
		ctx.cleanup();
	}
});

test("findForeignLive probes other pi processes and excludes the pids it is given", async () => {
	const probeCalls: Array<{ id: string; excludePids: number[] }> = [];
	const ctx = makeRegistry({
		findForeignLive: (id, excludePids) => {
			probeCalls.push({ id, excludePids: [...excludePids] });
			return id === "live-elsewhere" ? { pid: 9001, source: "status" } : null;
		},
	});
	try {
		assert.deepEqual(ctx.registry.findForeignLive("live-elsewhere"), { pid: 9001, source: "status" });
		assert.deepEqual(probeCalls.at(-1), { id: "live-elsewhere", excludePids: [] });
		assert.equal(ctx.registry.findForeignLive("live-nowhere"), null);
		// pids of processes this daemon started itself are passed through as exclusions
		ctx.registry.findForeignLive("live-elsewhere", [4242, null, 0]);
		assert.deepEqual(probeCalls.at(-1), { id: "live-elsewhere", excludePids: [4242] });
	} finally {
		ctx.cleanup();
	}
});

test("stopSession/closeSession: quit failure and a pi that never disconnects are reported, never faked", async () => {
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

test("stopSession/closeSession: a socket that closes before the quit ack is read counts as closed", async () => {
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

// ---------------------------------------------------------------------------
// CLI launcher (tmux) + import + switch_session (CLI Live only)
// ---------------------------------------------------------------------------

interface FakeLauncherOptions {
	/** Called from `launch()` before it returns (schedule the fake pi's hello here). */
	onLaunch?: (request: CliLaunchRequest, handle: CliLaunchHandle) => void;
	launchError?: CliLaunchError;
	/** false → the window is gone on the first liveness poll (`window_died`). */
	staysAlive?: boolean;
}

function fakeLauncher(options: FakeLauncherOptions = {}): CliLauncher & {
	launches: CliLaunchRequest[];
	killed: string[];
	tags: Array<{ target: string; launchToken: string; sessionId?: string | null }>;
	aliveChecks: number;
} {
	const launcher = {
		launches: [] as CliLaunchRequest[],
		killed: [] as string[],
		tags: [] as Array<{ target: string; launchToken: string; sessionId?: string | null }>,
		aliveChecks: 0,
		launch(request: CliLaunchRequest): CliLaunchHandle {
			launcher.launches.push(request);
			if (options.launchError) throw options.launchError;
			const handle: CliLaunchHandle = {
				target: `pi-web:${request.label}`,
				label: request.label,
				windowId: `@${launcher.launches.length}`,
				mode: launcher.launches.length === 1 ? "new-session" : "new-window",
			};
			options.onLaunch?.(request, handle);
			return handle;
		},
		windowAlive(_target: string): boolean {
			launcher.aliveChecks += 1;
			return options.staysAlive !== false;
		},
		killWindow(target: string): boolean {
			launcher.killed.push(target);
			return true;
		},
		tagWindow(target: string, tags: { launchToken: string; sessionId?: string | null }): void {
			launcher.tags.push({ target, ...tags });
		},
		listWindows() {
			return [];
		},
	};
	return launcher;
}

function launchEnv(request: CliLaunchRequest): { token: string; socket: string | undefined } {
	const env = request.env ?? {};
	return { token: env[LAUNCH_TOKEN_ENV_VAR] ?? "", socket: env[SOCKET_PATH_ENV_VAR] };
}

/** A launcher+registry pair where `onLaunch` can reach the registry (set after creation). */
function launchFixture(
	options: FakeLauncherOptions & Partial<SessionRegistryOptions> & { root?: string } = {},
): ReturnType<typeof makeRegistry> & { launcher: ReturnType<typeof fakeLauncher>; root: string } {
	const root = options.root ?? makeTempDir("pi-web-launch-");
	const home = join(root, "home");
	mkdirSync(home, { recursive: true });
	const launcher = fakeLauncher(options);
	const ctx = makeRegistry({
		env: { HOME: home, PATH: "" },
		socketPath: "/run/pi-web/agent.sock",
		cliLauncher: launcher,
		launchTimeoutMs: 400,
		windowAliveTimeoutMs: 20,
		switchTimeoutMs: 400,
		...options,
	});
	return { ...ctx, launcher, root };
}

test("startCli: launches a tmux window, shows a starting placeholder, then the live session", async () => {
	const fixture = launchFixture();
	const { registry, launcher, root } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		const conn = fakeConn({ sessionId: "cli-sess" });
		let token = "";
		launcher.launch = (request: CliLaunchRequest) => {
			launcher.launches.push(request);
			token = launchEnv(request).token;
			const handle: CliLaunchHandle = { target: `pi-web:${request.label}`, label: request.label, windowId: "@1", mode: "new-session" };
			// the launched pi connects a bit later, echoing the launch token in its hello
			setTimeout(() => {
				registry.handleHello(conn as any, { ...hello("cli-sess", { cwd: request.cwd }), launchToken: token });
				registry.handleSnapshot(conn as any, snapshot("cli-sess"));
			}, 20);
			return handle;
		};

		const pending = registry.startCli({ cwd: project });
		// while the launch is in flight the placeholder is listed as `starting`
		await waitForAsync(async () => (await registry.listSessions()).some((s) => s.source === "starting"));
		const starting = (await registry.listSessions()).find((s) => s.source === "starting");
		assert.ok(starting);
		assert.equal(starting.source, "starting");
		assert.equal(starting.live, false);
		assert.equal(starting.cwd, realpathSync(project));
		assert.equal(starting.launchToken, token);
		assert.equal(starting.id, `cli-${token.slice(0, 8)}`);

		const summary = await pending;
		assert.equal(summary.id, "cli-sess");
		assert.equal(summary.source, "live");
		assert.equal(summary.live, true);

		// argv/env: the daemon socket + the launch token go into the window
		assert.equal(launcher.launches.length, 1);
		assert.equal(launchEnv(launcher.launches[0]).token.length, 24);
		assert.equal(launchEnv(launcher.launches[0]).socket, "/run/pi-web/agent.sock");
		assert.equal(launcher.launches[0].cwd, realpathSync(project));
		assert.equal(launcher.launches[0].sessionFile, null);
		assert.equal(launcher.launches[0].label, `cli-${launchEnv(launcher.launches[0]).token.slice(0, 8)}`);
		// window tagged after the hello matched (best effort)
		assert.deepEqual(launcher.tags, [{ target: `pi-web:${launcher.launches[0].label}`, launchToken: token, sessionId: "cli-sess" }]);
		// the placeholder is gone, only the live session remains
		const after = await registry.listSessions();
		assert.deepEqual(after.map((s) => [s.id, s.source]), [["cli-sess", "live"]]);
	} finally {
		removeDir(root);
	}
});

test("startCli: window_died / launch_timeout / tmux_unavailable leave no placeholder behind", async () => {
	const dead = launchFixture({ staysAlive: false });
	try {
		const project = join(dead.root, "home");
		await assert.rejects(
			() => dead.registry.startCli({ cwd: project }),
			(error: unknown) => error instanceof RegistryError && error.code === "window_died",
		);
		assert.deepEqual(await dead.registry.listSessions(), [], "no starting placeholder survives a dead window");
		assert.deepEqual(dead.launcher.killed, [], "a window that is already gone is not killed again");
	} finally {
		removeDir(dead.root);
	}

	// the pi never connects → launch_timeout + the window is killed
	const silent = launchFixture();
	try {
		const project = join(silent.root, "home");
		await assert.rejects(
			() => silent.registry.startCli({ cwd: project }),
			(error: unknown) => error instanceof RegistryError && error.code === "launch_timeout" && /did not connect within 400ms/.test(error.message),
		);
		assert.equal(silent.launcher.killed.length, 1);
		assert.match(silent.launcher.killed[0], /^pi-web:cli-/);
		assert.deepEqual(await silent.registry.listSessions(), []);
	} finally {
		removeDir(silent.root);
	}

	// tmux is not installed at all
	const noTmux = launchFixture({ launchError: new CliLaunchError("tmux_unavailable", "spawnSync tmux ENOENT") });
	try {
		const project = join(noTmux.root, "home");
		await assert.rejects(
			() => noTmux.registry.startCli({ cwd: project }),
			(error: unknown) => error instanceof RegistryError && error.code === "tmux_unavailable",
		);
		assert.deepEqual(await noTmux.registry.listSessions(), []);
	} finally {
		removeDir(noTmux.root);
	}
});

test("startCli: cwd policy — missing/relative cwd is invalid_cwd, outside the roots is cwd_not_allowed", async () => {
	const fixture = launchFixture();
	try {
		const home = join(fixture.root, "home");
		const outside = join(fixture.root, "outside");
		mkdirSync(outside, { recursive: true });

		await assert.rejects(
			() => fixture.registry.startCli({ cwd: "home/proj" }),
			(error: unknown) => error instanceof RegistryError && error.code === "invalid_cwd" && /absolute path/.test(error.message),
		);
		await assert.rejects(
			() => fixture.registry.startCli({ cwd: join(home, "nope") }),
			(error: unknown) => error instanceof RegistryError && error.code === "invalid_cwd",
		);
		await assert.rejects(
			() => fixture.registry.startCli({ cwd: undefined }),
			(error: unknown) => error instanceof RegistryError && error.code === "invalid_cwd",
		);
		assert.equal(fixture.launcher.launches.length, 0);

		const denied = await fixture.registry.startCli({ cwd: outside }).then(
			() => null,
			(error: unknown) => error,
		);
		assert.ok(denied instanceof RegistryError);
		assert.equal(denied.code, "cwd_not_allowed");
		assert.match(denied.message, /outside the allowed roots/);
		assert.equal(fixture.launcher.launches.length, 0, "a disallowed cwd never reaches tmux");
	} finally {
		removeDir(fixture.root);
	}
});

test("importSession: resumes an on-disk session with --session, idempotent when live, refuses foreign/already live", async () => {
	const fixture = launchFixture();
	const { registry, launcher, root } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		const file = writeSessionFile(fixture.dir, {
			id: "hist-1",
			cwd: project,
			createdAt: "2025-01-02T03:04:05.000Z",
			entries: [messageEntry("u1", null, "user", "history one", "2025-01-02T03:05:00.000Z")],
		});

		let conn: ReturnType<typeof fakeConn>;
		launcher.launch = (request: CliLaunchRequest) => {
			launcher.launches.push(request);
			const handle: CliLaunchHandle = { target: `pi-web:${request.label}`, label: request.label, windowId: "@1", mode: "new-session" };
			setTimeout(() => {
				conn = fakeConn({ sessionId: "hist-1" });
				// token + session file both point at the pending launch
				registry.handleHello(conn as any, {
					...hello("hist-1", { cwd: request.cwd, sessionFile: realpathSync(file) }),
					launchToken: launchEnv(request).token,
				});
			}, 15);
			return handle;
		};

		const result = await registry.importSession({ id: "hist-1" });
		assert.equal(result.already, false);
		assert.equal(result.session.id, "hist-1");
		assert.equal(result.session.source, "live");
		// `pi --session <file>` and the header cwd (realpath) are handed to the launcher
		assert.equal(launcher.launches.length, 1);
		assert.equal(launcher.launches[0].sessionFile, realpathSync(file));
		assert.equal(launcher.launches[0].cwd, realpathSync(project));
		assert.equal(launcher.launches[0].name, null);

		// already live in THIS daemon → the live summary, no second launch (idempotent)
		const again = await registry.importSession({ id: "hist-1" });
		assert.equal(again.already, true);
		assert.equal(again.session.id, "hist-1");
		assert.equal(launcher.launches.length, 1);
	} finally {
		removeDir(root);
	}
});

test("importSession: a concurrent duplicate import coalesces onto the in-flight launch (one pi spawned)", async () => {
	const fixture = launchFixture();
	const { registry, launcher, root } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		const file = writeSessionFile(fixture.dir, {
			id: "hist-dup",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "import me once")],
		});

		launcher.launch = (request: CliLaunchRequest) => {
			launcher.launches.push(request);
			const handle: CliLaunchHandle = { target: `pi-web:${request.label}`, label: request.label, windowId: "@1", mode: "new-session" };
			setTimeout(() => {
				const conn = fakeConn({ sessionId: "hist-dup" });
				registry.handleHello(conn as any, {
					...hello("hist-dup", { cwd: request.cwd, sessionFile: realpathSync(file) }),
					launchToken: launchEnv(request).token,
				});
			}, 30);
			return handle;
		};

		// two concurrent requests for the same session (double click / two tabs)
		const [first, second] = await Promise.all([
			registry.importSession({ id: "hist-dup" }),
			registry.importSession({ id: "hist-dup" }),
		]);
		assert.equal(launcher.launches.length, 1, "exactly one tmux window is spawned");
		assert.equal(first.session.id, "hist-dup");
		assert.equal(second.session.id, "hist-dup");
		// the later caller learns nothing had to be started for it
		assert.deepEqual([first.already, second.already].sort(), [false, true]);
		assert.deepEqual((await registry.listSessions()).map((s) => [s.id, s.source]), [["hist-dup", "live"]]);
	} finally {
		removeDir(root);
	}
});

test("importSession: a coalesced waiter gets the same error code when the shared launch fails", async () => {
	const fixture = launchFixture();
	const { registry, launcher, root } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		writeSessionFile(fixture.dir, {
			id: "hist-doomed",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "never connects")],
		});
		// the launched pi never sends its hello → the shared launch times out

		const both = await Promise.all([
			registry.importSession({ id: "hist-doomed" }).then(
				() => null,
				(error: unknown) => error,
			),
			registry.importSession({ id: "hist-doomed" }).then(
				() => null,
				(error: unknown) => error,
			),
		]);
		assert.equal(launcher.launches.length, 1, "the waiter must not start a second launch");
		for (const error of both) {
			assert.ok(error instanceof RegistryError);
			assert.equal(error.code, "launch_timeout");
		}
		// the timed-out window is killed once, and nothing is left behind
		assert.equal(launcher.killed.length, 1);
		assert.deepEqual(await registry.listSessions(), []);
	} finally {
		removeDir(root);
	}
});

test("importSession: a hello without a launch token (session-file fallback) settles and kills our duplicate window", async () => {
	const warnings: string[] = [];
	const fixture = launchFixture({
		log: {
			debug: () => {},
			info: () => {},
			warn: (message: string) => warnings.push(message),
			error: () => {},
		},
	});
	const { registry, launcher, root } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		const file = writeSessionFile(fixture.dir, {
			id: "hist-fallback",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "opened elsewhere")],
		});

		launcher.launch = (request: CliLaunchRequest) => {
			launcher.launches.push(request);
			const handle: CliLaunchHandle = { target: `pi-web:${request.label}`, label: request.label, windowId: "@1", mode: "new-session" };
			// another pi (an older extension that sends no launchToken) opens the same
			// session file: only the session-file fallback matches our placeholder.
			setTimeout(() => {
				const conn = fakeConn({ sessionId: "hist-fallback" });
				registry.handleHello(conn as any, hello("hist-fallback", { cwd: request.cwd, sessionFile: realpathSync(file) }));
			}, 15);
			return handle;
		};

		const result = await registry.importSession({ id: "hist-fallback" });
		assert.equal(result.session.id, "hist-fallback");
		assert.equal(result.session.source, "live");
		assert.equal(launcher.launches.length, 1);
		// the window we launched is a duplicate of the pi that connected → killed
		assert.deepEqual(launcher.killed, [`pi-web:${launcher.launches[0].label}`]);
		// and the fallback is logged, not silent
		assert.ok(
			warnings.some((message) => /settled by session file/.test(message)),
			`expected a session-file fallback warning, got ${JSON.stringify(warnings)}`,
		);
		// no window tags were written for a window we killed
		assert.deepEqual(launcher.tags, []);
	} finally {
		removeDir(root);
	}
});

test("importSession: unknown id, foreign live and out-of-root files are refused before spawning", async () => {
	const fixture = launchFixture();
	try {
		const home = join(fixture.root, "home");
		await assert.rejects(
			() => fixture.registry.importSession({ id: "nope" }),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);
		// path-ish ids never reach the index
		await assert.rejects(
			() => fixture.registry.importSession({ id: "../etc/passwd" }),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);
		assert.equal(fixture.launcher.launches.length, 0);

		// another pi process holds the session (pi-status / pi-telecom presence probe)
		writeSessionFile(fixture.dir, {
			id: "hist-foreign",
			cwd: home,
			entries: [messageEntry("u1", null, "user", "held elsewhere")],
		});
		const busy = launchFixture({ findForeignLive: (id) => (id === "hist-foreign" ? { pid: 9091, source: "status" } : null) });
		try {
			const error = await busy.registry.importSession({ id: "hist-foreign" }).then(
				() => null,
				(err: unknown) => err,
			);
			assert.ok(error instanceof RegistryError);
			assert.equal(error.code, "already_live");
			assert.equal(error.data.pid, 9091);
			assert.equal(busy.launcher.launches.length, 0, "a foreign-live session is never spawned");
		} finally {
			removeDir(busy.root);
		}
	} finally {
		removeDir(fixture.root);
	}
});

test("importSession: recorded cwd missing falls back to $HOME, outside the roots is cwd_not_allowed", async () => {
	const fixture = launchFixture();
	const { registry, launcher, root, dir } = fixture;
	try {
		const home = join(root, "home");
		writeSessionFile(dir, {
			id: "hist-gone",
			cwd: join(home, "deleted-dir"),
			entries: [messageEntry("u1", null, "user", "gone cwd")],
		});
		const outside = join(root, "outside");
		mkdirSync(outside, { recursive: true });
		writeSessionFile(dir, {
			id: "hist-outside",
			cwd: outside,
			entries: [messageEntry("u1", null, "user", "outside cwd")],
		});

		launcher.launch = (request: CliLaunchRequest) => {
			launcher.launches.push(request);
			const handle: CliLaunchHandle = { target: `pi-web:${request.label}`, label: request.label, windowId: "@1", mode: "new-session" };
			setTimeout(() => {
				const conn = fakeConn({ sessionId: "hist-gone" });
				registry.handleHello(conn as any, { ...hello("hist-gone", { cwd: request.cwd }), launchToken: launchEnv(request).token });
			}, 10);
			return handle;
		};
		const result = await registry.importSession({ id: "hist-gone" });
		assert.equal(result.session.id, "hist-gone");
		assert.equal(launcher.launches[0].cwd, realpathSync(home), "a vanished cwd falls back to $HOME");

		const denied = await registry.importSession({ id: "hist-outside" }).then(
			() => null,
			(error: unknown) => error,
		);
		assert.ok(denied instanceof RegistryError);
		assert.equal(denied.code, "cwd_not_allowed");
		assert.equal(launcher.launches.length, 1);
	} finally {
		removeDir(root);
	}
});

test("resumeInto: switches a live CLI to another session file via switch_session + hello.handoff", async () => {
	const fixture = launchFixture();
	const { registry, root, dir } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		const file = writeSessionFile(dir, {
			id: "hist-target",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "switch me")],
		});

		let nextConn!: ReturnType<typeof fakeConn>;
		const conn = fakeConn({
			sessionId: "cli-live",
			onRequest: (command) => {
				if (command.type !== "switch_session") return { ok: true, data: { pong: true } };
				// ctx.switchSession: the old connection closes, the new session says hello with handoff
				setTimeout(() => {
					registry.handleExtensionClose(conn as any);
					nextConn = fakeConn({ sessionId: "hist-target" });
					registry.handleHello(
						nextConn as any,
						hello("hist-target", { cwd: realpathSync(project) }, { previousSessionId: "cli-live", reason: "resume" }),
					);
				}, 10);
				// the old socket is torn down before the ack is written
				return { ok: false, error: "disconnected" };
			},
		});
		registry.handleHello(conn as any, hello("cli-live", { cwd: realpathSync(project) }));

		const result = await registry.resumeInto({ id: "hist-target", target: "cli-live" });
		assert.equal(result.already, false);
		assert.equal(result.session.id, "hist-target");
		assert.equal(result.session.source, "live");
		// the extension got exactly one switch_session with the resolved session file
		const switchCalls = conn.requests.filter((request) => request.type === "switch_session");
		assert.equal(switchCalls.length, 1);
		assert.equal(switchCalls[0].file, realpathSync(file));
		assert.equal(switchCalls[0].sessionId, "cli-live");
		// the live record moved to the new id
		assert.deepEqual((await registry.listSessions()).map((s) => s.id), ["hist-target"]);
		assert.equal(await registry.getSession("cli-live"), null);

		// switching the live session into itself is a no-op
		const same = await registry.resumeInto({ id: "hist-target", target: "hist-target" });
		assert.equal(same.already, true);
	} finally {
		removeDir(root);
	}
});

test("resumeInto: a concurrent duplicate call for the same target joins the in-flight switch (one waiter, one command)", async () => {
	const fixture = launchFixture();
	const { registry, root, dir } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		writeSessionFile(dir, {
			id: "hist-join",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "switch once")],
		});
		writeSessionFile(dir, {
			id: "hist-other",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "another")],
		});

		let nextConn!: ReturnType<typeof fakeConn>;
		const conn = fakeConn({
			sessionId: "cli-join",
			onRequest: (command) => {
				if (command.type !== "switch_session") return { ok: true, data: { pong: true } };
				// the switch takes a while: the second caller arrives in the meantime
				setTimeout(() => {
					registry.handleExtensionClose(conn as any);
					nextConn = fakeConn({ sessionId: "hist-join" });
					registry.handleHello(
						nextConn as any,
						hello("hist-join", { cwd: realpathSync(project) }, { previousSessionId: "cli-join", reason: "resume" }),
					);
				}, 150);
				return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
			},
		});
		registry.handleHello(conn as any, hello("cli-join", { cwd: realpathSync(project) }));

		const first = registry.resumeInto({ id: "hist-join", target: "cli-join" });
		// wait until the switch is really in flight (the command reached the pi)
		await waitForValue(
			() => conn.requests.find((request) => request.type === "switch_session"),
			2000,
			"switch_session command",
		);
		const second = registry.resumeInto({ id: "hist-join", target: "cli-join" });
		// a different session on a target that is already switching is refused
		const conflicting = registry.resumeInto({ id: "hist-other", target: "cli-join" }).then(
			() => null,
			(error: unknown) => error,
		);
		const [a, b] = await Promise.all([first, second]);

		assert.equal(a.session.id, "hist-join");
		assert.equal(b.session.id, "hist-join");
		assert.deepEqual([a.already, b.already].sort(), [false, true]);
		// one switch_session, one handoff waiter
		assert.equal(conn.requests.filter((request) => request.type === "switch_session").length, 1);

		const conflict = await conflicting;
		assert.ok(conflict instanceof RegistryError);
		assert.equal(conflict.code, "switch_failed");
		assert.match(conflict.message, /already switching to hist-join/);

		// after the switch finished the target is free again: a new switch really sends a
		// new command (no leaked in-flight state / handoff waiter)
		const restarted = await registry.resumeInto({ id: "hist-other", target: "hist-join" }).then(
			() => null,
			(error: unknown) => error,
		);
		assert.ok(restarted instanceof RegistryError);
		assert.equal(restarted.code, "switch_failed");
		assert.match(restarted.message, /did not switch sessions/);
		assert.equal(nextConn.requests.filter((request) => request.type === "switch_session").length, 1);
	} finally {
		removeDir(root);
	}
});

test("resumeInto: two live targets asking for the same session send ONE switch_session (the loser waits, then already_live)", async () => {
	const fixture = launchFixture();
	const { registry, root, dir } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		writeSessionFile(dir, {
			id: "hist-race",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "one file, two targets")],
		});

		let nextConn!: ReturnType<typeof fakeConn>;
		const connA = fakeConn({
			sessionId: "cli-a",
			onRequest: (command) => {
				if (command.type !== "switch_session") return { ok: true, data: { pong: true } };
				// the switch takes a while: the second target arrives in the meantime
				setTimeout(() => {
					registry.handleExtensionClose(connA as any);
					nextConn = fakeConn({ sessionId: "hist-race" });
					registry.handleHello(
						nextConn as any,
						hello("hist-race", { cwd: realpathSync(project) }, { previousSessionId: "cli-a", reason: "resume" }),
					);
				}, 150);
				return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
			},
		});
		// the second target would happily run the same switch: it must never be asked to
		const connB = fakeConn({ sessionId: "cli-b" });
		registry.handleHello(connA as any, hello("cli-a", { cwd: realpathSync(project) }));
		registry.handleHello(connB as any, hello("cli-b", { cwd: realpathSync(project) }));

		const winner = registry.resumeInto({ id: "hist-race", target: "cli-a" });
		await waitForValue(
			() => connA.requests.find((request) => request.type === "switch_session"),
			2000,
			"switch_session command",
		);
		// different target, same session file: waits for the in-flight switch
		const loser = registry.resumeInto({ id: "hist-race", target: "cli-b" }).then(
			() => null,
			(error: unknown) => error,
		);
		const [first, second] = await Promise.all([winner, loser]);

		assert.equal(first.session.id, "hist-race");
		assert.equal(first.already, false);
		// the second target did not open the same session file a second time
		assert.equal(connA.requests.filter((request) => request.type === "switch_session").length, 1);
		assert.equal(connB.requests.filter((request) => request.type === "switch_session").length, 0);
		// ... instead it fails exactly like a call that arrived after the switch:
		// the session is live now (`already_live`, with the pid of the winner)
		assert.ok(second instanceof RegistryError);
		assert.equal(second.code, "already_live");
		assert.match(second.message, /already live in pi pid 4242/);
		assert.deepEqual(second.data, { pid: 4242 });
		// only the winner's record moved: cli-a is gone, cli-b untouched, one hist-race
		assert.deepEqual((await registry.listSessions()).map((s) => s.id).sort(), ["cli-b", "hist-race"]);
		assert.equal(nextConn.requests.filter((request) => request.type === "switch_session").length, 0);
	} finally {
		removeDir(root);
	}
});

test("resumeInto: structured errors for unknown/non-live targets, unknown files, refused switches and timeouts", async () => {
	const fixture = launchFixture();
	const { registry, root, dir } = fixture;
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		writeSessionFile(dir, { id: "hist-a", cwd: project, entries: [messageEntry("u1", null, "user", "a")] });

		// target not live
		await assert.rejects(
			() => registry.resumeInto({ id: "hist-a", target: "nope" }),
			(error: unknown) => error instanceof RegistryError && error.code === "not_live",
		);
		await assert.rejects(
			() => registry.resumeInto({ id: "hist-a", target: "" }),
			(error: unknown) => error instanceof RegistryError && error.code === "not_live",
		);

		const refusing = fakeConn({
			sessionId: "cli-refuse",
			onRequest: (command) =>
				command.type === "switch_session"
					? { ok: false, error: "cancelled", data: { message: "the session switch was cancelled" } }
					: { ok: true, data: { pong: true } },
		});
		registry.handleHello(refusing as any, hello("cli-refuse", { cwd: realpathSync(project) }));

		// the extension refused the switch (busy / vetoed / ctx.switchSession threw)
		const refused = await registry.resumeInto({ id: "hist-a", target: "cli-refuse" }).then(
			() => null,
			(error: unknown) => error,
		);
		assert.ok(refused instanceof RegistryError);
		assert.equal(refused.code, "switch_failed");
		assert.match(refused.message, /cancelled/);

		// unknown session id
		await assert.rejects(
			() => registry.resumeInto({ id: "hist-missing", target: "cli-refuse" }),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);

		// the extension acks but never sends the handoff → switch_failed after the timeout
		const silent = fakeConn({ sessionId: "cli-silent" });
		registry.handleHello(silent as any, hello("cli-silent", { cwd: realpathSync(project) }));
		const timedOut = await registry.resumeInto({ id: "hist-a", target: "cli-silent" }).then(
			() => null,
			(error: unknown) => error,
		);
		assert.ok(timedOut instanceof RegistryError);
		assert.equal(timedOut.code, "switch_failed");
		assert.match(timedOut.message, /did not switch sessions within 400ms/);
	} finally {
		removeDir(root);
	}
});

test("closeSession: asks the live pi to quit (ctx.shutdown) and keeps the stop error semantics", async () => {
	const ctx = makeRegistry({ liveQuitTimeoutMs: 60 });
	try {
		const conn = fakeConn({
			sessionId: "live-close",
			onRequest: (command) => {
				if (command.type !== "quit") return { ok: true, data: { pong: true } };
				ctx.registry.handleExtensionClose(conn as any);
				return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
			},
		});
		ctx.registry.handleHello(conn as any, hello("live-close"));
		assert.deepEqual(await ctx.registry.closeSession("live-close"), { closed: "live" });
		assert.equal(await ctx.registry.getSession("live-close"), null);
		await assert.rejects(
			() => ctx.registry.closeSession("live-close"),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);

		// quit refused by the extension → quit_failed, the session stays live
		const stubborn = fakeConn({
			sessionId: "live-stubborn",
			onRequest: (command) => (command.type === "quit" ? { ok: false, error: "unknown_command" } : { ok: true }),
		});
		ctx.registry.handleHello(stubborn as any, hello("live-stubborn"));
		await assert.rejects(
			() => ctx.registry.closeSession("live-stubborn"),
			(error: unknown) => error instanceof RegistryError && error.code === "quit_failed",
		);
		assert.equal((await ctx.registry.getSession("live-stubborn"))?.session.source, "live");
	} finally {
		ctx.cleanup();
	}
});

test("listImportable: metadata rows sorted by updatedAt, filtered by q, capped by limit, live/foreign flagged", async () => {
	const ctx = makeRegistry({ findForeignLive: (id) => (id === "hist-foreign" ? { pid: 5150, source: "telecom" } : null) });
	try {
		writeSessionFile(ctx.dir, {
			id: "hist-old",
			cwd: "/work/alpha",
			createdAt: "2025-01-01T00:00:00.000Z",
			entries: [messageEntry("u1", null, "user", "old session", "2025-01-01T00:00:10.000Z")],
		});
		writeSessionFile(ctx.dir, {
			id: "hist-new",
			cwd: "/work/beta",
			createdAt: "2025-02-01T00:00:00.000Z",
			entries: [messageEntry("u1", null, "user", "newest session", "2025-02-01T00:00:10.000Z")],
		});
		writeSessionFile(ctx.dir, {
			id: "hist-foreign",
			cwd: "/work/gamma",
			createdAt: "2025-01-15T00:00:00.000Z",
			entries: [messageEntry("u1", null, "user", "foreign session", "2025-01-15T00:00:10.000Z")],
		});
		writeSessionFile(ctx.dir, {
			id: "hist-live",
			cwd: "/work/delta",
			createdAt: "2025-01-20T00:00:00.000Z",
			entries: [messageEntry("u1", null, "user", "live session", "2025-01-20T00:00:10.000Z")],
		});
		const conn = fakeConn({ sessionId: "hist-live" });
		ctx.registry.handleHello(conn as any, hello("hist-live", { cwd: "/work/delta", pid: 777 }));

		const all = await ctx.registry.listImportable();
		assert.deepEqual(
			all.map((row) => row.id),
			["hist-new", "hist-live", "hist-foreign", "hist-old"],
		);
		const row = all.find((entry) => entry.id === "hist-new");
		assert.ok(row);
		assert.equal(row.cwd, "/work/beta");
		assert.equal(row.live, false);
		assert.equal(row.foreign, undefined);
		assert.equal(row.messageCount, 1);
		assert.ok(row.size > 0);
		assert.ok(row.sessionFile.endsWith("hist-new.jsonl"));
		// metadata only — no entry/message payloads in the listing
		assert.equal("entries" in row, false);
		assert.equal("preview" in row, false);
		assert.equal("branch" in row, false);

		const live = all.find((entry) => entry.id === "hist-live");
		assert.equal(live?.live, true);
		assert.equal(live?.pid, 777);
		assert.equal(live?.foreign, undefined);
		const foreign = all.find((entry) => entry.id === "hist-foreign");
		assert.equal(foreign?.live, false);
		assert.deepEqual(foreign?.foreign, { pid: 5150 });

		// q filters id/title/cwd
		const filtered = await ctx.registry.listImportable({ q: "BETA" });
		assert.deepEqual(filtered.map((entry) => entry.id), ["hist-new"]);
		assert.deepEqual((await ctx.registry.listImportable({ q: "old session" })).map((entry) => entry.id), ["hist-old"]);
		// limit
		assert.deepEqual((await ctx.registry.listImportable({ limit: 2 })).map((entry) => entry.id), ["hist-new", "hist-live"]);
		assert.equal((await ctx.registry.listImportable({ limit: "0" })).length, 4, "an invalid limit falls back to the default");
	} finally {
		ctx.cleanup();
	}
});

test("live message_end: a huge toolResult is capped on the wire, the record keeps the full text", async () => {
	const ctx = makeRegistry();
	try {
		const id = "sess-live-trunc";
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber(id, sub);
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id));
		const seqBefore = ctx.registry.currentSeq(id);
		const eventCountBefore = sub.live().length;

		const huge = `giant tool output ${"g".repeat(80 * 1024)}`;
		const toolMessage = { role: "toolResult", toolCallId: "c1", toolName: "bash", content: huge, timestamp: 7 };
		ctx.registry.handleExtensionEvent(conn as any, { type: "message_end", sessionId: id, message: toolMessage });

		// exactly one new event, carrying the capped message + the 方案 A marker as siblings
		assert.equal(ctx.registry.currentSeq(id), seqBefore + 1);
		const live = sub.live().slice(eventCountBefore);
		assert.equal(live.length, 1);
		const frame = live[0].data as { seq: number; event: Record<string, unknown> };
		assert.equal(frame.seq, seqBefore + 1);
		const event = frame.event;
		assert.equal(event.type, "message_end");
		assert.equal(event.sessionId, id);
		assert.equal(event.truncated, true);
		assert.equal(event.originalBytes, Buffer.byteLength(huge, "utf8"));
		assert.equal(event.keptBytes, 32 * 1024);
		assert.equal(typeof event.entryRef, "string");
		const wireMessage = event.message as Record<string, unknown>;
		assert.equal(wireMessage.role, "toolResult");
		assert.equal(wireMessage.toolCallId, "c1");
		assert.equal(typeof wireMessage.content, "string");
		assert.equal((wireMessage.content as string).length, 32 * 1024);
		assert.ok(huge.startsWith(wireMessage.content as string), "the wire message is a prefix of the full text");
		// the frame itself is bounded (the whole point: the resume ring is not flooded)
		assert.ok(Buffer.byteLength(JSON.stringify(frame), "utf8") < 40 * 1024);

		// the snapshot carries the same synthetic entry with the SAME entryRef
		const detail = await ctx.registry.getSession(id, { tail: 10 });
		const snapEntries = detail!.snapshot.entries as any[];
		const snapEntry = snapEntries[snapEntries.length - 1];
		assert.equal(snapEntry.truncated, true);
		assert.equal(snapEntry.entryRef, event.entryRef);
		assert.equal(snapEntry.originalBytes, event.originalBytes);
		assert.equal(snapEntry.keptBytes, event.keptBytes);
		assert.equal(snapEntry.message.content, wireMessage.content);

		// /full returns the untruncated entry; the read stays read-only
		const seqAtRead = ctx.registry.currentSeq(id);
		const full = await ctx.registry.entryFull(id, event.entryRef as string);
		assert.equal((full!.entry as any).message.content, huge);
		assert.equal(ctx.registry.currentSeq(id), seqAtRead);

		// a message below the cap keeps the old wire shape: no marker fields at all
		const smallMessage = { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 8 };
		ctx.registry.handleExtensionEvent(conn as any, { type: "message_end", sessionId: id, message: smallMessage });
		const smallEvent = (sub.live().at(-1)!.data as { event: Record<string, unknown> }).event;
		assert.deepEqual(smallEvent, { type: "message_end", sessionId: id, message: smallMessage });
		assert.equal("truncated" in smallEvent, false);
		assert.equal("entryRef" in smallEvent, false);
		assert.equal("originalBytes" in smallEvent, false);
		assert.equal("keptBytes" in smallEvent, false);

		// a long assistant message is NOT capped (方案 A only cuts toolResult/bashExecution)
		const longAssistant = { role: "assistant", content: [{ type: "text", text: "a".repeat(60 * 1024) }], timestamp: 9 };
		ctx.registry.handleExtensionEvent(conn as any, { type: "message_end", sessionId: id, message: longAssistant });
		const assistantEvent = (sub.live().at(-1)!.data as { event: Record<string, unknown> }).event;
		assert.deepEqual(assistantEvent, { type: "message_end", sessionId: id, message: longAssistant });
	} finally {
		ctx.cleanup();
	}
});

test("live message_end: resume replays the capped frame, and /full survives a structural snapshot", async () => {
	const ctx = makeRegistry();
	try {
		const id = "sess-live-resume";
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id));
		// one event past the structural-snapshot barrier (a client whose watermark is
		// at the barrier itself always falls back to a snapshot)
		ctx.registry.handleExtensionEvent(conn as any, { type: "tool_end", sessionId: id, toolCallId: "t0", toolName: "read", isError: false });
		const seqBefore = ctx.registry.currentSeq(id);

		const huge = `bash output ${"b".repeat(70 * 1024)}`;
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "message_end",
			sessionId: id,
			message: { role: "bashExecution", command: "cat big", output: huge, timestamp: 11 },
		});

		// a reconnecting client gets the SAME capped frame from the resume ring
		const resumed = await ctx.registry.streamBootstrap(id, { since: seqBefore });
		assert.equal(resumed!.mode, "resume");
		const replayed = (resumed as { events: { seq: number; event: Record<string, unknown> }[] }).events;
		assert.equal(replayed.length, 1);
		assert.equal(replayed[0].event.truncated, true);
		assert.equal(replayed[0].event.keptBytes, 32 * 1024);
		assert.ok(huge.startsWith((replayed[0].event.message as { output: string }).output));
		const entryRef = replayed[0].event.entryRef as string;

		// a structural snapshot replaces the live entries: the synthetic w<N> entry is gone…
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { reason: "tree", entries: [messageEntry("u1", null, "user", "rebased")] }));
		assert.equal((await ctx.registry.getSession(id))!.snapshot.entries.some((entry: any) => entry.truncated === true), false);
		// …but the bounded fallback still serves the full entry for the live entryRef
		const full = await ctx.registry.entryFull(id, entryRef);
		assert.equal((full!.entry as any).message.output, huge);

		// an unknown ref is still an error, and a disconnect drops the fallback
		await assert.rejects(
			() => ctx.registry.entryFull(id, "w999"),
			(error: unknown) => error instanceof RegistryError && error.code === "entry_not_found",
		);
		ctx.registry.handleExtensionClose(conn as any);
		const reopened = fakeConn({ sessionId: id });
		ctx.registry.handleHello(reopened as any, hello(id));
		await assert.rejects(
			() => ctx.registry.entryFull(id, entryRef),
			(error: unknown) => error instanceof RegistryError && error.code === "entry_not_found",
		);
	} finally {
		ctx.cleanup();
	}
});

test("queue wire event: seq, SSE frame, snapshot, snapshot overwrite and malformed payloads", async () => {
	const ctx = makeRegistry();
	try {
		const id = "sess-queue";
		const sub = new RecordingSubscriber();
		ctx.registry.addSubscriber(id, sub);
		const conn = fakeConn({ sessionId: id });
		ctx.registry.handleHello(conn as any, hello(id));
		ctx.registry.handleSnapshot(conn as any, snapshot(id));
		const seqBefore = ctx.registry.currentSeq(id);

		// a fresh session snapshot carries an empty queue (never a phantom)
		assert.deepEqual((await ctx.registry.getSession(id))!.snapshot.queue, { steering: [], followUp: [] });

		ctx.registry.handleExtensionEvent(conn as any, {
			type: "queue",
			sessionId: id,
			steering: ["steer one", "steer two"],
			followUp: ["after the turn"],
		});
		assert.equal(ctx.registry.currentSeq(id), seqBefore + 1);
		const frame = sub.live().at(-1)!.data as { seq: number; event: Record<string, unknown> };
		assert.equal(frame.seq, seqBefore + 1);
		assert.deepEqual(frame.event, {
			type: "queue",
			sessionId: id,
			steering: ["steer one", "steer two"],
			followUp: ["after the turn"],
		});
		assert.deepEqual((await ctx.registry.getSession(id))!.snapshot.queue, {
			steering: ["steer one", "steer two"],
			followUp: ["after the turn"],
		});
		// the summary stays queue-free (queue lives in snapshots + events only)
		assert.equal("queue" in (await ctx.registry.getSummary(id))!, false);

		// over-long items are capped, non-strings dropped, list length bounded
		const long = "q".repeat(600);
		ctx.registry.handleExtensionEvent(conn as any, {
			type: "queue",
			sessionId: id,
			steering: [long, 42, ...Array.from({ length: 25 }, (_, index) => `s${index}`)],
			followUp: "not a list",
		});
		const capped = (await ctx.registry.getSession(id))!.snapshot.queue!;
		assert.equal(capped.steering.length, 20);
		assert.equal(capped.steering[0].length, 512);
		assert.equal(capped.steering.includes("42" as unknown as string), false);
		assert.deepEqual(capped.followUp, []);

		// an event with no steering/followUp list at all is ignored (no seq, no frame)
		const seqAtMalformed = ctx.registry.currentSeq(id);
		const liveAtMalformed = sub.live().length;
		ctx.registry.handleExtensionEvent(conn as any, { type: "queue", sessionId: id });
		ctx.registry.handleExtensionEvent(conn as any, { type: "queue", sessionId: id, steering: "nope", followUp: 5 });
		ctx.registry.handleExtensionEvent(conn as any, { type: "queue_update", sessionId: id, steering: ["x"], followUp: [] });
		assert.equal(ctx.registry.currentSeq(id), seqAtMalformed);
		assert.equal(sub.live().length, liveAtMalformed);
		assert.deepEqual((await ctx.registry.getSession(id))!.snapshot.queue!.steering[1], "s0");

		// an extension snapshot (hello/tree/compact/request) overwrites the mirror
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { reason: "compact", queue: { steering: ["from snapshot"], followUp: [] } }));
		assert.deepEqual((await ctx.registry.getSession(id))!.snapshot.queue, { steering: ["from snapshot"], followUp: [] });
		// …and a snapshot without a queue field (older extension) degrades to the empty queue
		ctx.registry.handleSnapshot(conn as any, snapshot(id, { reason: "request" }));
		assert.deepEqual((await ctx.registry.getSession(id))!.snapshot.queue, { steering: [], followUp: [] });
	} finally {
		ctx.cleanup();
	}
});

// ---------------------------------------------------------------------------
// Web focus (`POST /api/sessions/:id/focus` → `web_focus` notifications)
// ---------------------------------------------------------------------------

/** One ordered log shared by several connections, so blur-before-focus is observable. */
function focusLog(): { log: { sessionId: string; frame: unknown }[]; conn(sessionId: string): ReturnType<typeof fakeConn> } {
	const log: { sessionId: string; frame: unknown }[] = [];
	return {
		log,
		conn(sessionId: string) {
			const conn = fakeConn({ sessionId });
			(conn as unknown as { send(frame: unknown): boolean }).send = (frame: unknown) => {
				log.push({ sessionId, frame });
				return true;
			};
			return conn;
		},
	};
}

test("focusSession notifies the target; moving A→B blurs A before focusing B", () => {
	const ctx = makeRegistry();
	const { log, conn } = focusLog();
	try {
		ctx.registry.handleHello(conn("A") as any, hello("A"));
		ctx.registry.handleHello(conn("B") as any, hello("B"));

		assert.deepEqual(ctx.registry.focusSession("A"), { live: true, notified: true });
		assert.deepEqual(log, [{ sessionId: "A", frame: { type: "web_focus", sessionId: "A", focused: true } }]);

		assert.deepEqual(ctx.registry.focusSession("B"), { live: true, notified: true });
		assert.deepEqual(log, [
			{ sessionId: "A", frame: { type: "web_focus", sessionId: "A", focused: true } },
			// blur of the previous session comes first, then the focus of the new one
			{ sessionId: "A", frame: { type: "web_focus", sessionId: "A", focused: false } },
			{ sessionId: "B", frame: { type: "web_focus", sessionId: "B", focused: true } },
		]);
	} finally {
		ctx.cleanup();
	}
});

test("focusSession deduplicates the same session within the window and replays afterwards", () => {
	const ctx = makeRegistry();
	const { log, conn } = focusLog();
	try {
		ctx.registry.handleHello(conn("A") as any, hello("A"));

		assert.deepEqual(ctx.registry.focusSession("A"), { live: true, notified: true });
		// double click / duplicate call inside WEB_FOCUS_DEDUPE_MS: no second frame
		ctx.setNow(1_750_000_000_000 + WEB_FOCUS_DEDUPE_MS - 1);
		assert.deepEqual(ctx.registry.focusSession("A"), { live: true, notified: false });
		assert.equal(log.length, 1);

		// past the window the same session is a new sign of attention
		ctx.setNow(1_750_000_000_000 + WEB_FOCUS_DEDUPE_MS);
		assert.deepEqual(ctx.registry.focusSession("A"), { live: true, notified: true });
		assert.equal(log.length, 2);
		assert.deepEqual(log[1], { sessionId: "A", frame: { type: "web_focus", sessionId: "A", focused: true } });

		// switching away and back re-notifies immediately (the window is per-run)
		ctx.registry.handleHello(conn("B") as any, hello("B"));
		ctx.setNow(1_750_000_000_000 + WEB_FOCUS_DEDUPE_MS + 10);
		assert.deepEqual(ctx.registry.focusSession("B"), { live: true, notified: true });
		ctx.setNow(1_750_000_000_000 + WEB_FOCUS_DEDUPE_MS + 20);
		assert.deepEqual(ctx.registry.focusSession("A"), { live: true, notified: true });
		assert.deepEqual(log.at(-1), { sessionId: "A", frame: { type: "web_focus", sessionId: "A", focused: true } });
	} finally {
		ctx.cleanup();
	}
});

test("focusSession on an unknown id is not_found (the old session is still blurred)", () => {
	const ctx = makeRegistry();
	const { log, conn } = focusLog();
	try {
		ctx.registry.handleHello(conn("A") as any, hello("A"));
		ctx.registry.focusSession("A");
		assert.throws(
			() => ctx.registry.focusSession("nope"),
			(error: unknown) => error instanceof RegistryError && error.code === "not_found",
		);
		assert.deepEqual(log.at(-1), { sessionId: "A", frame: { type: "web_focus", sessionId: "A", focused: false } });

		// the pointer was cleared: focusing another live session does not blur A again
		ctx.registry.handleHello(conn("B") as any, hello("B"));
		assert.deepEqual(ctx.registry.focusSession("B"), { live: true, notified: true });
		assert.equal(log.filter((entry) => (entry.frame as { focused: boolean }).focused === false).length, 1);
	} finally {
		ctx.cleanup();
	}
});

test("focusSession on a starting placeholder blurs the old session and reports not live", async () => {
	const fixture = launchFixture();
	const { registry, root } = fixture;
	const { log, conn } = focusLog();
	try {
		const home = join(root, "home");
		const project = join(home, "proj");
		mkdirSync(project, { recursive: true });
		registry.handleHello(conn("A") as any, hello("A"));
		assert.deepEqual(registry.focusSession("A"), { live: true, notified: true });

		const pending = registry.startCli({ cwd: project }).catch((error: unknown) => error);
		await waitForAsync(async () => (await registry.listSessions()).some((s) => s.source === "starting"));
		const starting = (await registry.listSessions()).find((s) => s.source === "starting");
		assert.ok(starting);

		assert.deepEqual(registry.focusSession(starting.id), { live: false, notified: false });
		assert.deepEqual(log.at(-1), { sessionId: "A", frame: { type: "web_focus", sessionId: "A", focused: false } });

		// nothing is focused now: focusing C does not blur A a second time
		registry.handleHello(conn("C") as any, hello("C"));
		assert.deepEqual(registry.focusSession("C"), { live: true, notified: true });
		assert.equal(log.filter((entry) => (entry.frame as { focused: boolean }).focused === false).length, 1);

		// the placeholder still times out on its own (nothing focus-related changed)
		const outcome = await pending;
		assert.ok(outcome instanceof RegistryError && outcome.code === "launch_timeout");
	} finally {
		removeDir(root);
	}
});

test("focusSession: a disconnected previous session does not break the move", () => {
	const ctx = makeRegistry();
	const { log, conn } = focusLog();
	try {
		const a = conn("A");
		ctx.registry.handleHello(a as any, hello("A"));
		assert.deepEqual(ctx.registry.focusSession("A"), { live: true, notified: true });
		ctx.registry.handleExtensionClose(a as any);

		ctx.registry.handleHello(conn("B") as any, hello("B"));
		assert.deepEqual(ctx.registry.focusSession("B"), { live: true, notified: true });
		// no blur frame: A has no connection left to receive it
		assert.equal(log.length, 2);
		assert.deepEqual(log.at(-1), { sessionId: "B", frame: { type: "web_focus", sessionId: "B", focused: true } });
	} finally {
		ctx.cleanup();
	}
});

test("focusSession: a handoff of the focused session clears the web focus pointer", () => {
	const ctx = makeRegistry();
	const { log, conn } = focusLog();
	try {
		ctx.registry.handleHello(conn("A") as any, hello("A"));
		assert.deepEqual(ctx.registry.focusSession("A"), { live: true, notified: true });
		// pi reloads / forks A into C: A is deleted and its connection destroyed
		ctx.registry.handleHello(conn("C") as any, hello("C", {}, { previousSessionId: "A", reason: "reload" }));
		log.length = 0;

		// A comes back later; focusing C must not blur it because the pointer is gone
		ctx.registry.handleHello(conn("A") as any, hello("A"));
		assert.deepEqual(ctx.registry.focusSession("C"), { live: true, notified: true });
		assert.deepEqual(log.filter((entry) => entry.sessionId === "A"), []);
	} finally {
		ctx.cleanup();
	}
});

test("focusSession: shutdown clears the web focus pointer", async () => {
	const ctx = makeRegistry();
	const { log, conn } = focusLog();
	try {
		ctx.registry.handleHello(conn("A") as any, hello("A"));
		ctx.registry.focusSession("A");
		await ctx.registry.shutdown();
		log.length = 0;

		ctx.registry.handleHello(conn("B") as any, hello("B"));
		assert.deepEqual(ctx.registry.focusSession("B"), { live: true, notified: true });
		assert.deepEqual(log, [{ sessionId: "B", frame: { type: "web_focus", sessionId: "B", focused: true } }]);
	} finally {
		ctx.cleanup();
	}
});
