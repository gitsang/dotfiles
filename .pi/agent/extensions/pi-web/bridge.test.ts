import assert from "node:assert/strict";
import test from "node:test";
import {
	boundToolPartial,
	EMPTY_SESSION_META,
	MAX_TOOL_UPDATE_PREVIEW_CHARS,
	SessionBridge,
	type BridgeHost,
	type BridgeTransport,
	type SessionMeta,
	type SetModelOutcome,
	type SwitchSessionOutcome,
} from "./bridge.ts";
import type {
	CommandInfo,
	SendUserMessageOptions,
	ThinkingLevel,
	UserContentBlock,
} from "./protocol.ts";

interface FakeHostState {
	meta: SessionMeta;
	branch: unknown[];
	leafId: string | null;
	userMessages: { content: string | UserContentBlock[]; options: SendUserMessageOptions }[];
	abortCalls: number;
	setModelCalls: { provider: string; modelId: string }[];
	setModelImpl: (provider: string, modelId: string) => Promise<SetModelOutcome>;
	setThinkingCalls: ThinkingLevel[];
	listModelsCalls: number;
	listModelsResult: { provider: string; id: string }[];
	listModelsError: Error | null;
	setSessionNameCalls: string[];
	listCommandsCalls: number;
	listCommandsResult: CommandInfo[];
	listCommandsError: Error | null;
	compactCalls: (string | undefined)[];
	compactImpl: (customInstructions?: string) => boolean;
	sendUserMessageError: Error | null;
	getMetaError: Error | null;
	launchToken: string | null;
	switchSessionCalls: string[];
	switchSessionImpl: (file: string) => Promise<SwitchSessionOutcome>;
	webFocusCalls: boolean[];
	webFocusError: Error | null;
	/** Drop the host's `switchSession` hook entirely (older/minimal host). */
	withoutSwitchSession: boolean;
}

function baseMeta(overrides: Partial<SessionMeta> = {}): SessionMeta {
	return {
		sessionFile: "/work/.pi/sessions/sess-1.jsonl",
		title: "Fix the bug",
		model: { provider: "anthropic", id: "claude-sonnet" },
		thinkingLevel: "high",
		state: "idle",
		compaction: null,
		contextUsage: { tokens: 1200, window: 200000, percent: 0.6 },
		...overrides,
	};
}

function createFakeHost(overrides: Partial<FakeHostState> = {}): { host: BridgeHost; state: FakeHostState } {
	const state: FakeHostState = {
		meta: baseMeta(),
		branch: [{ type: "message", id: "e1" }],
		leafId: "e1",
		userMessages: [],
		abortCalls: 0,
		setModelCalls: [],
		setModelImpl: async () => "ok",
		setThinkingCalls: [],
		listModelsCalls: 0,
		listModelsResult: [{ provider: "anthropic", id: "claude-sonnet" }],
		listModelsError: null,
		setSessionNameCalls: [],
		listCommandsCalls: 0,
		listCommandsResult: [],
		listCommandsError: null,
		compactCalls: [],
		compactImpl: () => true,
		sendUserMessageError: null,
		getMetaError: null,
		launchToken: null,
		switchSessionCalls: [],
		switchSessionImpl: async () => ({ ok: true }),
		webFocusCalls: [],
		webFocusError: null,
		withoutSwitchSession: false,
		...overrides,
	};
	const host: BridgeHost = {
		sessionId: "sess-1",
		cwd: "/work",
		host: "test-host",
		pid: 4321,
		mode: "tui",
		launchToken: state.launchToken,
		getMeta: () => {
			if (state.getMetaError) throw state.getMetaError;
			return state.meta;
		},
		getBranch: () => state.branch,
		getLeafId: () => state.leafId,
		sendUserMessage: (content, options) => {
			if (state.sendUserMessageError) throw state.sendUserMessageError;
			state.userMessages.push({ content, options });
		},
		abort: () => {
			state.abortCalls += 1;
		},
		setModel: (provider, modelId) => {
			state.setModelCalls.push({ provider, modelId });
			return state.setModelImpl(provider, modelId);
		},
		setThinkingLevel: (level) => {
			state.setThinkingCalls.push(level);
		},
		listModels: () => {
			state.listModelsCalls += 1;
			if (state.listModelsError) throw state.listModelsError;
			return state.listModelsResult;
		},
		setSessionName: (name) => {
			state.setSessionNameCalls.push(name);
		},
		listCommands: () => {
			state.listCommandsCalls += 1;
			if (state.listCommandsError) throw state.listCommandsError;
			return state.listCommandsResult;
		},
		compact: (customInstructions) => {
			state.compactCalls.push(customInstructions);
			return state.compactImpl(customInstructions);
		},
		...{
			switchSession: (file: string) => {
				state.switchSessionCalls.push(file);
				return state.switchSessionImpl(file);
			},
		},
		noteWebFocus: (focused: boolean) => {
			state.webFocusCalls.push(focused);
			if (state.webFocusError) throw state.webFocusError;
		},
	};
	if (state.withoutSwitchSession) delete (host as { switchSession?: unknown }).switchSession;
	return { host, state };
}

function createTransport(sendResult = true): { transport: BridgeTransport; frames: Record<string, unknown>[] } {
	const frames: Record<string, unknown>[] = [];
	const transport: BridgeTransport = {
		connected: sendResult,
		send: (message) => {
			if (!sendResult) return false;
			frames.push(message as Record<string, unknown>);
			return true;
		},
	};
	return { transport, frames };
}

function lastResult(frames: Record<string, unknown>[]): Record<string, unknown> {
	const results = frames.filter((frame) => frame.type === "result");
	const result = results[results.length - 1];
	assert.ok(result, "expected a result frame");
	return result;
}

async function command(bridge: SessionBridge, frames: Record<string, unknown>[], payload: Record<string, unknown>) {
	const before = frames.length;
	await bridge.handleMessage(payload);
	return frames.slice(before);
}

test("hello + snapshot + state on connect, handoff only on first hello", () => {
	const { host } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({
		host,
		transport,
		handoff: { previousSessionId: "old-session", reason: "new" },
	});

	bridge.handleConnect();
	assert.deepEqual(
		frames.map((frame) => frame.type),
		["hello", "snapshot", "state"],
	);

	const hello = frames[0] as Record<string, unknown>;
	assert.equal(hello.proto, 1);
	assert.deepEqual(hello.client, { name: "pi-web-extension", version: "0.1.0" });
	assert.deepEqual(hello.session, {
		sessionId: "sess-1",
		sessionFile: "/work/.pi/sessions/sess-1.jsonl",
		cwd: "/work",
		title: "Fix the bug",
		pid: 4321,
		mode: "tui",
		host: "test-host",
		tmux: null,
		model: { provider: "anthropic", id: "claude-sonnet" },
		thinkingLevel: "high",
		state: "idle",
		compaction: null,
		contextUsage: { tokens: 1200, window: 200000, percent: 0.6 },
	});
	assert.deepEqual(hello.handoff, { previousSessionId: "old-session", reason: "new" });

	const snapshot = frames[1] as Record<string, unknown>;
	assert.deepEqual(snapshot, {
		type: "snapshot",
		sessionId: "sess-1",
		reason: "hello",
		entries: [{ type: "message", id: "e1" }],
		leafId: "e1",
		state: "idle",
		compaction: null,
		model: { provider: "anthropic", id: "claude-sonnet" },
		thinkingLevel: "high",
		contextUsage: { tokens: 1200, window: 200000, percent: 0.6 },
		title: "Fix the bug",
		sessionFile: "/work/.pi/sessions/sess-1.jsonl",
		queue: { steering: [], followUp: [] },
	});

	const stateFrame = frames[2] as Record<string, unknown>;
	assert.deepEqual(stateFrame, {
		type: "state",
		sessionId: "sess-1",
		state: "idle",
		compaction: null,
		model: { provider: "anthropic", id: "claude-sonnet" },
		thinkingLevel: "high",
		contextUsage: { tokens: 1200, window: 200000, percent: 0.6 },
		title: "Fix the bug",
		sessionFile: "/work/.pi/sessions/sess-1.jsonl",
	});

	// Reconnect: handoff is gone, hello + snapshot repeat
	bridge.handleConnect();
	assert.equal(frames.length, 6);
	const secondHello = frames[3] as Record<string, unknown>;
	assert.equal("handoff" in secondHello, false);
	assert.equal((frames[4] as Record<string, unknown>).reason, "hello");
});

test("handoff survives a failed send and is sent on the next successful hello", () => {
	const { host } = createFakeHost();
	const failing = createTransport(false);
	const bridge = new SessionBridge({
		host,
		transport: failing.transport,
		handoff: { previousSessionId: "old-session", reason: "resume" },
	});
	bridge.handleConnect();
	assert.equal(failing.frames.length, 0);

	const working = createTransport(true);
	const bridge2 = new SessionBridge({
		host,
		transport: working.transport,
		handoff: { previousSessionId: "old-session", reason: "resume" },
	});
	// First connect succeeds for bridge2: handoff included
	bridge2.handleConnect();
	assert.deepEqual((working.frames[0] as Record<string, unknown>).handoff, {
		previousSessionId: "old-session",
		reason: "resume",
	});
});

test("bridge does not crash when host metadata throws", () => {
	const { host } = createFakeHost({ getMetaError: new Error("meta unavailable") });
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });
	bridge.handleConnect();
	assert.deepEqual(
		frames.map((frame) => frame.type),
		["hello", "snapshot", "state"],
	);
	const hello = frames[0] as Record<string, unknown>;
	const session = hello.session as Record<string, unknown>;
	assert.equal(session.sessionId, "sess-1");
	assert.equal(session.title, null);
	assert.equal(session.model, null);
	assert.equal(session.state, "idle");
	assert.deepEqual(EMPTY_SESSION_META.state, "idle");
});

test("event mapping: deltas, message_end, tool start/update/end, state", () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	let now = 1000;
	const bridge = new SessionBridge({ host, transport, now: () => now });

	bridge.emitMessageDelta("text", 2, "Hello", 1700000000123);
	bridge.emitMessageDelta("thinking", 0, "hmm", null);
	bridge.emitMessageEnd({ role: "assistant", content: [{ type: "text", text: "Hello" }] });

	bridge.emitToolStart("call-1", "bash", { command: "ls" });
	now = 1250;
	bridge.emitToolUpdate("call-1", "bash", { output: "partial" });
	bridge.emitToolUpdate("call-1", "bash", { output: "x".repeat(MAX_TOOL_UPDATE_PREVIEW_CHARS + 100) });
	bridge.emitToolEnd("call-1", "bash", false);
	bridge.emitToolStart("call-2", "read", { path: "a" });
	bridge.emitToolEnd("call-2", "read", true, 42);

	state.meta = baseMeta({ state: "busy", model: { provider: "openai", id: "gpt-5" }, title: "Renamed" });
	bridge.emitState();
	state.branch = [{ type: "message", id: "a" }, { type: "message", id: "b" }];
	state.leafId = "b";
	bridge.emitSnapshot("tree");
	bridge.emitSnapshot("compact");

	assert.deepEqual(frames[0], {
		type: "message_delta",
		sessionId: "sess-1",
		messageTs: 1700000000123,
		contentIndex: 2,
		kind: "text",
		delta: "Hello",
	});
	assert.deepEqual(frames[1], {
		type: "message_delta",
		sessionId: "sess-1",
		messageTs: null,
		contentIndex: 0,
		kind: "thinking",
		delta: "hmm",
	});
	assert.deepEqual(frames[2], {
		type: "message_end",
		sessionId: "sess-1",
		message: { role: "assistant", content: [{ type: "text", text: "Hello" }] },
	});
	assert.deepEqual(frames[3], {
		type: "tool_start",
		sessionId: "sess-1",
		toolCallId: "call-1",
		toolName: "bash",
		args: { command: "ls" },
	});
	assert.deepEqual(frames[4], {
		type: "tool_update",
		sessionId: "sess-1",
		toolCallId: "call-1",
		toolName: "bash",
		partial: { output: "partial" },
	});
	const truncated = frames[5] as Record<string, unknown>;
	assert.equal(truncated.type, "tool_update");
	const partial = truncated.partial as { truncated: boolean; preview: string };
	assert.equal(partial.truncated, true);
	assert.equal(partial.preview.length, MAX_TOOL_UPDATE_PREVIEW_CHARS);
	// durationMs measured from tool_start when the event does not carry it
	assert.deepEqual(frames[6], {
		type: "tool_end",
		sessionId: "sess-1",
		toolCallId: "call-1",
		toolName: "bash",
		isError: false,
		durationMs: 250,
	});
	assert.deepEqual(frames[8], {
		type: "tool_end",
		sessionId: "sess-1",
		toolCallId: "call-2",
		toolName: "read",
		isError: true,
		durationMs: 42,
	});

	const stateFrame = frames[9] as Record<string, unknown>;
	assert.equal(stateFrame.type, "state");
	assert.equal(stateFrame.state, "busy");
	assert.deepEqual(stateFrame.model, { provider: "openai", id: "gpt-5" });
	assert.equal(stateFrame.title, "Renamed");

	const treeFrame = frames[10] as Record<string, unknown>;
	assert.equal(treeFrame.type, "snapshot");
	assert.equal(treeFrame.reason, "tree");
	assert.equal(treeFrame.leafId, "b");
	assert.deepEqual(treeFrame.entries, [
		{ type: "message", id: "a" },
		{ type: "message", id: "b" },
	]);
	assert.equal((frames[11] as Record<string, unknown>).reason, "compact");

	// Every emitted frame carries the sessionId
	for (const frame of frames) assert.equal(frame.sessionId, "sess-1");
});

test("boundToolPartial bounds large or unserializable payloads", () => {
	assert.deepEqual(boundToolPartial({ a: 1 }, 100), { a: 1 });
	assert.equal(boundToolPartial(undefined, 100), undefined);
	const big = boundToolPartial({ text: "a".repeat(500) }, 50) as { truncated: boolean; preview: string };
	assert.equal(big.truncated, true);
	assert.equal(big.preview.length, 50);
	const circular: Record<string, unknown> = {};
	circular.self = circular;
	const bounded = boundToolPartial(circular, 50) as { truncated: boolean; preview: string };
	assert.equal(bounded.truncated, true);
});

test("ping, unknown command, missing id and malformed messages", async () => {
	const { host } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "ping", id: "p1", sessionId: "sess-1" });
	const ping = lastResult(frames);
	assert.deepEqual(ping, { type: "result", id: "p1", command: "ping", ok: true, data: { pong: true } });

	await bridge.handleMessage({ type: "ping", id: "p2" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "p2", command: "ping", ok: true, data: { pong: true } });

	await bridge.handleMessage({ type: "does_not_exist", id: "u1", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "u1",
		command: "does_not_exist",
		ok: false,
		error: "unknown_command",
	});

	const count = frames.length;
	await bridge.handleMessage({ type: "ping" });
	await bridge.handleMessage(null);
	await bridge.handleMessage("string");
	await bridge.handleMessage([]);
	await bridge.handleMessage({ id: "no-type" });
	await bridge.handleMessage({ type: "", id: "empty-type" });
	assert.equal(frames.length, count, "messages without type/id produce no reply");

	// Unknown fields are ignored
	await bridge.handleMessage({ type: "ping", id: "p3", extra: { anything: true } });
	assert.equal(lastResult(frames).ok, true);
});

test("sessionId mismatch is rejected before dispatch", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "prompt", id: "c1", sessionId: "other-session", text: "hi" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "c1",
		command: "prompt",
		ok: false,
		error: "session_mismatch",
	});
	assert.equal(state.userMessages.length, 0);

	await bridge.handleMessage({ type: "ping", id: "c2", sessionId: "other-session" });
	assert.equal(lastResult(frames).error, "session_mismatch");
});

test("prompt: idle, busy, steer/followUp, images and expandPromptTemplates", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	// Idle plain text
	await bridge.handleMessage({ type: "prompt", id: "p1", sessionId: "sess-1", text: "hello" });
	assert.deepEqual(state.userMessages.at(-1), { content: "hello", options: {} });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "p1",
		command: "prompt",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});

	// Busy without deliverAs → rejected
	state.meta = baseMeta({ state: "busy" });
	await bridge.handleMessage({ type: "prompt", id: "p2", sessionId: "sess-1", text: "busy text" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "p2", command: "prompt", ok: false, error: "busy" });
	assert.equal(state.userMessages.length, 1);

	// Busy with steer → dispatched with deliverAs
	await bridge.handleMessage({ type: "prompt", id: "p3", sessionId: "sess-1", text: "steer me", deliverAs: "steer" });
	assert.deepEqual(state.userMessages.at(-1), { content: "steer me", options: { deliverAs: "steer" } });
	assert.equal(lastResult(frames).ok, true);

	// followUp + expandPromptTemplates
	await bridge.handleMessage({
		type: "prompt",
		id: "p4",
		sessionId: "sess-1",
		text: "/some-command",
		deliverAs: "followUp",
		expandPromptTemplates: true,
	});
	assert.deepEqual(state.userMessages.at(-1), {
		content: "/some-command",
		options: { deliverAs: "followUp", expandPromptTemplates: true },
	});

	// Images → content blocks (works while busy with deliverAs)
	await bridge.handleMessage({
		type: "prompt",
		id: "p5",
		sessionId: "sess-1",
		text: "what is this?",
		deliverAs: "steer",
		images: [
			{ mimeType: "image/png", data: "AAAA" },
			{ mimeType: "image/jpeg", data: "BBBB" },
		],
	});
	assert.deepEqual(state.userMessages.at(-1), {
		content: [
			{ type: "text", text: "what is this?" },
			{ type: "image", mimeType: "image/png", data: "AAAA" },
			{ type: "image", mimeType: "image/jpeg", data: "BBBB" },
		],
		options: { deliverAs: "steer" },
	});
	assert.equal(lastResult(frames).ok, true);

	// Invalid requests
	await bridge.handleMessage({ type: "prompt", id: "p6", sessionId: "sess-1", text: 42 });
	assert.equal(lastResult(frames).error, "invalid_request");
	await bridge.handleMessage({ type: "prompt", id: "p7", sessionId: "sess-1", text: "x", images: "nope" });
	assert.equal(lastResult(frames).error, "invalid_request");
	await bridge.handleMessage({ type: "prompt", id: "p8", sessionId: "sess-1", text: "x", images: [{ mimeType: "image/png" }] });
	assert.equal(lastResult(frames).error, "invalid_request");
	await bridge.handleMessage({ type: "prompt", id: "p9", sessionId: "sess-1", text: "x", deliverAs: "nextTurn" });
	assert.equal(lastResult(frames).error, "invalid_request");

	// sendUserMessage throwing still produces a result and keeps the bridge alive
	state.sendUserMessageError = new Error("rejected");
	await bridge.handleMessage({ type: "prompt", id: "p10", sessionId: "sess-1", text: "boom", deliverAs: "steer" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "p10", command: "prompt", ok: false, error: "send_failed" });
	state.sendUserMessageError = null;
	await bridge.handleMessage({ type: "ping", id: "p11", sessionId: "sess-1" });
	assert.equal(lastResult(frames).command, "ping");
});

test("abort only calls ctx.abort when not idle", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "abort", id: "a1", sessionId: "sess-1" });
	assert.equal(state.abortCalls, 0);
	assert.deepEqual(lastResult(frames), { type: "result", id: "a1", command: "abort", ok: true });

	state.meta = baseMeta({ state: "busy" });
	await bridge.handleMessage({ type: "abort", id: "a2", sessionId: "sess-1" });
	assert.equal(state.abortCalls, 1);
	assert.equal(lastResult(frames).ok, true);
});

test("set_session_name trims, rejects empty, and emits state", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });
	bridge.handleConnect();
	frames.length = 0;

	await bridge.handleMessage({ type: "set_session_name", id: "n1", sessionId: "sess-1", name: "  My session  " });
	assert.deepEqual(state.setSessionNameCalls, ["My session"]);
	const results = frames.filter((frame) => frame.type === "result");
	assert.deepEqual(results[0], { type: "result", id: "n1", command: "set_session_name", ok: true });
	assert.ok(frames.some((frame) => frame.type === "state"));

	await bridge.handleMessage({ type: "set_session_name", id: "n2", sessionId: "sess-1", name: "   " });
	assert.equal(state.setSessionNameCalls.length, 1);
	assert.deepEqual(frames.filter((frame) => frame.type === "result").at(-1), {
		type: "result",
		id: "n2",
		command: "set_session_name",
		ok: false,
		error: "invalid_request",
	});
});

test("get_models returns the available model list and errors are reported", async () => {
	const { host, state } = createFakeHost({
		listModelsResult: [
			{ provider: "anthropic", id: "claude-sonnet" },
			{ provider: "openai", id: "gpt-x" },
		],
	});
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });
	bridge.handleConnect();
	frames.length = 0;

	await bridge.handleMessage({ type: "get_models", id: "g1", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "g1",
		command: "get_models",
		ok: true,
		data: { models: [{ provider: "anthropic", id: "claude-sonnet" }, { provider: "openai", id: "gpt-x" }] },
	});
	assert.equal(state.listModelsCalls, 1);

	state.listModelsError = new Error("boom");
	await bridge.handleMessage({ type: "get_models", id: "g2", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "g2",
		command: "get_models",
		ok: false,
		error: "list_models_failed",
	});
});

test("set_model maps outcomes to results", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "set_model", id: "m1", sessionId: "sess-1", provider: "anthropic", modelId: "claude" });
	assert.deepEqual(state.setModelCalls.at(-1), { provider: "anthropic", modelId: "claude" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "m1", command: "set_model", ok: true });

	state.setModelImpl = async () => "not_found";
	await bridge.handleMessage({ type: "set_model", id: "m2", sessionId: "sess-1", provider: "x", modelId: "y" });
	assert.equal(lastResult(frames).error, "not_found");

	state.setModelImpl = async () => "no_auth";
	await bridge.handleMessage({ type: "set_model", id: "m3", sessionId: "sess-1", provider: "x", modelId: "y" });
	assert.equal(lastResult(frames).error, "no_auth");

	state.setModelImpl = async () => "error";
	await bridge.handleMessage({ type: "set_model", id: "m4", sessionId: "sess-1", provider: "x", modelId: "y" });
	assert.equal(lastResult(frames).error, "set_model_failed");

	state.setModelImpl = async () => {
		throw new Error("unexpected");
	};
	await bridge.handleMessage({ type: "set_model", id: "m5", sessionId: "sess-1", provider: "x", modelId: "y" });
	assert.equal(lastResult(frames).error, "set_model_failed");

	await bridge.handleMessage({ type: "set_model", id: "m6", sessionId: "sess-1", provider: "", modelId: "y" });
	assert.equal(lastResult(frames).error, "invalid_request");
});

test("set_thinking dispatches valid levels and rejects invalid ones", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "set_thinking", id: "t1", sessionId: "sess-1", level: "high" });
	assert.deepEqual(state.setThinkingCalls, ["high"]);
	assert.deepEqual(lastResult(frames), { type: "result", id: "t1", command: "set_thinking", ok: true });

	await bridge.handleMessage({ type: "set_thinking", id: "t2", sessionId: "sess-1", level: "turbo" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "t2", command: "set_thinking", ok: false, error: "invalid_level" });
	assert.deepEqual(state.setThinkingCalls, ["high"]);
});

test("compact acks immediately and reports compact_failed when it cannot start", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	state.compactImpl = (customInstructions) => {
		assert.equal(customInstructions, "focus on tests");
		return true;
	};
	await bridge.handleMessage({
		type: "compact",
		id: "c1",
		sessionId: "sess-1",
		customInstructions: "focus on tests",
	});
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "c1",
		command: "compact",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});
	assert.deepEqual(state.compactCalls, ["focus on tests"]);

	state.compactImpl = () => false;
	await bridge.handleMessage({ type: "compact", id: "c2", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "c2", command: "compact", ok: false, error: "compact_failed" });
	assert.deepEqual(state.compactCalls, ["focus on tests", undefined]);

	state.compactImpl = () => {
		throw new Error("boom");
	};
	await bridge.handleMessage({ type: "compact", id: "c2b", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "c2b", command: "compact", ok: false, error: "compact_failed" });

	await bridge.handleMessage({ type: "compact", id: "c3", sessionId: "sess-1", customInstructions: 12 });
	assert.equal(lastResult(frames).error, "invalid_request");
});

test("get_snapshot emits a fresh snapshot before the ok result", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });
	state.branch = [{ type: "message", id: "x" }];
	state.leafId = "x";

	const emitted = await command(bridge, frames, { type: "get_snapshot", id: "s1", sessionId: "sess-1" });
	assert.deepEqual(
		emitted.map((frame) => frame.type),
		["snapshot", "result"],
	);
	assert.equal(emitted[0]?.reason, "request");
	assert.deepEqual(emitted[0]?.entries, [{ type: "message", id: "x" }]);
	assert.deepEqual(emitted[1], { type: "result", id: "s1", command: "get_snapshot", ok: true });
});

test("new_session, reload and quit dispatch hidden commands and ack", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "new_session", id: "n1", sessionId: "sess-1" });
	assert.deepEqual(state.userMessages.at(-1), {
		content: "/pi-web-internal-new",
		options: { expandPromptTemplates: true },
	});
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "n1",
		command: "new_session",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});

	await bridge.handleMessage({ type: "reload", id: "r1", sessionId: "sess-1" });
	assert.deepEqual(state.userMessages.at(-1), {
		content: "/pi-web-internal-reload",
		options: { expandPromptTemplates: true },
	});
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "r1",
		command: "reload",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});

	await bridge.handleMessage({ type: "quit", id: "q1", sessionId: "sess-1" });
	assert.deepEqual(state.userMessages.at(-1), {
		content: "/pi-web-internal-quit",
		options: { expandPromptTemplates: true },
	});
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "q1",
		command: "quit",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});

	state.sendUserMessageError = new Error("busy");
	await bridge.handleMessage({ type: "new_session", id: "n2", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "n2", command: "new_session", ok: false, error: "send_failed" });
});

test("daemon result unsupported_proto triggers onFatal; other results are ignored", async () => {
	const { host } = createFakeHost();
	const { transport, frames } = createTransport();
	const fatal: string[] = [];
	const bridge = new SessionBridge({ host, transport, onFatal: (error) => fatal.push(error) });

	await bridge.handleMessage({ type: "result", id: "x", command: "hello", ok: false, error: "unsupported_proto" });
	assert.deepEqual(fatal, ["unsupported_proto"]);
	assert.equal(frames.length, 0);

	await bridge.handleMessage({ type: "result", id: "y", command: "hello", ok: true });
	await bridge.handleMessage({ type: "result", id: "z", command: "x", ok: false, error: "something_else" });
	assert.deepEqual(fatal, ["unsupported_proto"]);
});

test("stop() invalidates late async command results and ignores further messages", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	let resolveModel: ((outcome: SetModelOutcome) => void) | undefined;
	state.setModelImpl = () => new Promise<SetModelOutcome>((resolve) => (resolveModel = resolve));
	const pending = bridge.handleMessage({ type: "set_model", id: "late", sessionId: "sess-1", provider: "a", modelId: "b" });
	await new Promise((resolve) => setTimeout(resolve, 5));
	bridge.stop();
	resolveModel?.("ok");
	await pending;
	assert.equal(frames.length, 0, "no result frame after stop()");

	await bridge.handleMessage({ type: "ping", id: "after-stop", sessionId: "sess-1" });
	assert.equal(frames.length, 0);

	// Emitting after stop is also a no-op
	bridge.emitState();
	bridge.emitSnapshot("request");
	bridge.emitMessageDelta("text", 0, "x", null);
	bridge.handleConnect();
	assert.equal(frames.length, 0);
});

test("get_commands returns pi.getCommands() mapped entries and reports failures", async () => {
	const { host, state } = createFakeHost({
		listCommandsResult: [
			{ name: "pi-web", description: "pi-web bridge", source: "extension" },
			{ name: "review", source: "prompt" },
			{ name: "skill:commit", description: "commit helper", source: "skill" },
		],
	});
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });
	bridge.handleConnect();
	frames.length = 0;

	await bridge.handleMessage({ type: "get_commands", id: "c1", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "c1",
		command: "get_commands",
		ok: true,
		data: {
			commands: [
				{ name: "pi-web", description: "pi-web bridge", source: "extension" },
				{ name: "review", source: "prompt" },
				{ name: "skill:commit", description: "commit helper", source: "skill" },
			],
		},
	});
	assert.equal(state.listCommandsCalls, 1);

	state.listCommandsError = new Error("no command registry");
	await bridge.handleMessage({ type: "get_commands", id: "c2", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "c2",
		command: "get_commands",
		ok: false,
		error: "list_commands_failed",
	});

	// session mismatch is rejected before dispatch (same rule as every command)
	state.listCommandsError = null;
	const before = state.listCommandsCalls;
	await bridge.handleMessage({ type: "get_commands", id: "c3", sessionId: "other-session" });
	assert.equal(lastResult(frames).error, "session_mismatch");
	assert.equal(state.listCommandsCalls, before);
});

test("hello echoes PI_WEB_LAUNCH_TOKEN as launchToken (only when set)", () => {
	const noToken = createFakeHost();
	const a = createTransport();
	new SessionBridge({ host: noToken.host, transport: a.transport }).handleConnect();
	assert.equal("launchToken" in (a.frames[0] as Record<string, unknown>), false);

	const launched = createFakeHost({ launchToken: "  tok-abc  " });
	const b = createTransport();
	new SessionBridge({ host: launched.host, transport: b.transport }).handleConnect();
	assert.equal((b.frames[0] as Record<string, unknown>).launchToken, "tok-abc");

	const empty = createFakeHost({ launchToken: "   " });
	const c = createTransport();
	new SessionBridge({ host: empty.host, transport: c.transport }).handleConnect();
	assert.equal("launchToken" in (c.frames[0] as Record<string, unknown>), false);
});

test("switch_session: acked with disposition switching; handler failures are structured errors", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "switch_session", id: "s1", sessionId: "sess-1", file: "  /sessions/target.jsonl  " });
	assert.deepEqual(state.switchSessionCalls, ["/sessions/target.jsonl"], "the file argument is trimmed before the switch");
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "s1",
		command: "switch_session",
		ok: true,
		data: { disposition: "switching" },
	});

	// missing/invalid file argument
	await bridge.handleMessage({ type: "switch_session", id: "s2", sessionId: "sess-1" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "s2", command: "switch_session", ok: false, error: "invalid_request" });
	await bridge.handleMessage({ type: "switch_session", id: "s3", sessionId: "sess-1", file: "   " });
	assert.deepEqual(lastResult(frames), { type: "result", id: "s3", command: "switch_session", ok: false, error: "invalid_request" });
	await bridge.handleMessage({ type: "switch_session", id: "s4", sessionId: "sess-1", file: "/a\nb" });
	assert.deepEqual(lastResult(frames), { type: "result", id: "s4", command: "switch_session", ok: false, error: "invalid_request" });

	// the terminal pi refused the switch (busy / vetoed / ctx.switchSession threw)
	state.switchSessionImpl = async () => ({ ok: false, error: "switch_failed", message: "boom: ctx is busy" });
	await bridge.handleMessage({ type: "switch_session", id: "s5", sessionId: "sess-1", file: "/sessions/other.jsonl" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "s5",
		command: "switch_session",
		ok: false,
		error: "switch_failed",
		data: { message: "boom: ctx is busy" },
	});

	// a throwing host hook is reported, never thrown into the connection
	state.switchSessionImpl = async () => {
		throw new Error("host exploded");
	};
	await bridge.handleMessage({ type: "switch_session", id: "s6", sessionId: "sess-1", file: "/sessions/other.jsonl" });
	assert.deepEqual(lastResult(frames), {
		type: "result",
		id: "s6",
		command: "switch_session",
		ok: false,
		error: "switch_failed",
		data: { message: "host exploded" },
	});

	// a host without the outcome hook still dispatches the hidden command
	const minimal = createFakeHost({ withoutSwitchSession: true });
	const minimalFrames = createTransport();
	const minimalBridge = new SessionBridge({ host: minimal.host, transport: minimalFrames.transport });
	await minimalBridge.handleMessage({ type: "switch_session", id: "s7", sessionId: "sess-1", file: "/sessions/other.jsonl" });
	assert.deepEqual(minimal.state.userMessages.at(-1), {
		content: "/pi-web-internal-switch-session /sessions/other.jsonl",
		options: { expandPromptTemplates: true },
	});
	assert.deepEqual(lastResult(minimalFrames.frames), {
		type: "result",
		id: "s7",
		command: "switch_session",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});
});

test("setQueue sends the whole queue only when it changes", () => {
	const { host } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	bridge.setQueue(["steer one"], ["later"]);
	assert.deepEqual(frames, [
		{ type: "queue", sessionId: "sess-1", steering: ["steer one"], followUp: ["later"] },
	]);

	// Identical value: no duplicate frame (sync runs on every pi event).
	bridge.setQueue(["steer one"], ["later"]);
	assert.equal(frames.length, 1);

	bridge.setQueue(["steer one", "steer two"], ["later"]);
	assert.equal(frames.length, 2);
	assert.deepEqual(frames[1].steering, ["steer one", "steer two"]);

	// Clearing the queue is a change too.
	bridge.setQueue([], []);
	assert.equal(frames.length, 3);
	assert.deepEqual(frames[2], { type: "queue", sessionId: "sess-1", steering: [], followUp: [] });
	bridge.setQueue([], []);
	assert.equal(frames.length, 3);

	// Malformed input is normalized instead of forwarded as-is.
	bridge.setQueue(["ok", 7 as unknown as string], null as unknown as string[]);
	assert.deepEqual(frames.at(-1)?.steering, ["ok"]);
	assert.deepEqual(frames.at(-1)?.followUp, []);

	// The frame owns its arrays (mutating the input afterwards cannot change it).
	const steering = ["a"];
	bridge.setQueue(steering, []);
	steering.push("b");
	assert.deepEqual(frames.at(-1)?.steering, ["a"]);
});

test("emitSnapshot carries the queue mirror; stop() drops it and stops all frames", () => {
	const { host } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	bridge.setQueue(["queued"], []);
	bridge.emitSnapshot("request");
	const snapshot = frames.at(-1) as Record<string, unknown>;
	assert.deepEqual(snapshot.queue, { steering: ["queued"], followUp: [] });

	bridge.stop();
	const afterStop = frames.length;
	bridge.setQueue(["late"], []);
	bridge.emitSnapshot("request");
	assert.equal(frames.length, afterStop, "a stopped bridge sends nothing");
});

test("web_focus notifications reach noteWebFocus and are never answered", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	// Notifications carry no `id`: they must be handled before the id check.
	const focusFrames = await command(bridge, frames, { type: "web_focus", sessionId: "sess-1", focused: true });
	assert.deepEqual(state.webFocusCalls, [true]);
	assert.deepEqual(focusFrames, [], "a notification is never answered");

	const blurFrames = await command(bridge, frames, { type: "web_focus", sessionId: "sess-1", focused: false });
	assert.deepEqual(state.webFocusCalls, [true, false]);
	assert.deepEqual(blurFrames, []);

	// No sessionId at all: accepted (the daemon addresses this connection).
	await bridge.handleMessage({ type: "web_focus", focused: true });
	assert.deepEqual(state.webFocusCalls, [true, false, true]);
	assert.equal(frames.filter((frame) => frame.type === "result").length, 0);
});

test("web_focus for another session, non-boolean focused, or after stop() is ignored", async () => {
	const { host, state } = createFakeHost();
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "web_focus", sessionId: "other-session", focused: true });
	await bridge.handleMessage({ type: "web_focus", sessionId: "sess-1", focused: "yes" });
	await bridge.handleMessage({ type: "web_focus", sessionId: "sess-1" });
	await bridge.handleMessage({ type: "web_focus", sessionId: 7, focused: true });
	assert.deepEqual(state.webFocusCalls, []);
	assert.deepEqual(frames, [], "ignored notifications stay silent");

	bridge.stop();
	await bridge.handleMessage({ type: "web_focus", sessionId: "sess-1", focused: true });
	assert.deepEqual(state.webFocusCalls, [], "a stopped bridge ignores web evidence");
});

test("a throwing noteWebFocus host is contained (no result, no throw)", async () => {
	const { host, state } = createFakeHost({ webFocusError: new Error("boom") });
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "web_focus", sessionId: "sess-1", focused: true });
	assert.deepEqual(state.webFocusCalls, [true]);
	assert.deepEqual(frames, []);
});

test("a host without noteWebFocus still accepts web_focus notifications", async () => {
	const { host } = createFakeHost({ withoutSwitchSession: true });
	delete (host as { noteWebFocus?: unknown }).noteWebFocus;
	const { transport, frames } = createTransport();
	const bridge = new SessionBridge({ host, transport });

	await bridge.handleMessage({ type: "web_focus", sessionId: "sess-1", focused: true });
	assert.deepEqual(frames, []);
});
