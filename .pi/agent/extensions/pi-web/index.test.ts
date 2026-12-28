import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import extension from "./index.ts";
import { HANDOFF_SYMBOL } from "./handoff.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createFakeDaemon, framesOn, waitFor, type FakeDaemon } from "./testing.ts";

// ---------------------------------------------------------------------------
// Fakes
// ---------------------------------------------------------------------------

interface ModelLike {
	provider: string;
	id: string;
}

type Handler = (event: any, ctx: any) => unknown;

interface FakePi {
	handlers: Map<string, Handler[]>;
	commands: Map<
		string,
		{ description?: string; getArgumentCompletions?: (prefix: string) => unknown; handler: (args: string, ctx: any) => Promise<void> }
	>;
	userMessages: { content: any; options: any }[];
	setModelCalls: unknown[];
	setModelResult: boolean;
	setThinkingCalls: string[];
	thinkingLevel: string;
	sessionName: string | undefined;
	commandsResult: unknown;
	commandsError: Error | null;
	getCommandsCalls: number;
	getCommands(): unknown;
	on(event: string, handler: Handler): () => void;
	registerCommand(name: string, def: any): void;
	sendUserMessage(content: any, options?: any): void;
	setModel(model: unknown): Promise<boolean>;
	setThinkingLevel(level: string): void;
	getThinkingLevel(): string;
	getSessionName(): string | undefined;
	emit(event: string, payload: any, ctx?: any): Promise<void>;
	runCommand(name: string, args: string, ctx?: any): Promise<void>;
}

function createFakePi(): FakePi {
	const handlers = new Map<string, Handler[]>();
	const commands = new Map<string, any>();
	const pi: FakePi = {
		handlers,
		commands,
		userMessages: [],
		setModelCalls: [],
		setModelResult: true,
		setThinkingCalls: [],
		thinkingLevel: "high",
		sessionName: undefined,
		commandsResult: [],
		commandsError: null,
		getCommandsCalls: 0,
		getCommands() {
			pi.getCommandsCalls += 1;
			if (pi.commandsError) throw pi.commandsError;
			return pi.commandsResult;
		},
		on(event, handler) {
			const list = handlers.get(event) ?? [];
			list.push(handler);
			handlers.set(event, list);
			return () => {};
		},
		registerCommand(name, def) {
			commands.set(name, def);
		},
		sendUserMessage(content, options) {
			pi.userMessages.push({ content, options: options ?? {} });
		},
		async setModel(model) {
			pi.setModelCalls.push(model);
			return pi.setModelResult;
		},
		setThinkingLevel(level) {
			pi.setThinkingCalls.push(level);
			pi.thinkingLevel = level;
		},
		getThinkingLevel() {
			return pi.thinkingLevel;
		},
		getSessionName() {
			return pi.sessionName;
		},
		async emit(event, payload, ctx) {
			for (const handler of handlers.get(event) ?? []) {
				await handler(payload, ctx);
			}
		},
		async runCommand(name, args, ctx) {
			const def = commands.get(name);
			if (!def) throw new Error(`command ${name} not registered`);
			await def.handler(args, ctx);
		},
	};
	return pi;
}

interface FakeUi {
	calls: { confirm: number; select: number; input: number; editor: number };
	originalConfirm: (title: string, message: string, opts?: any) => Promise<boolean>;
	originalSelect: (title: string, options: string[], opts?: any) => Promise<string | undefined>;
	originalInput: (title: string, placeholder?: string, opts?: any) => Promise<string | undefined>;
	originalEditor: (title: string, prefill?: string) => Promise<string | undefined>;
	originalNotify: (message: string, level?: string) => void;
	originalSetStatus: (key: string, text: string | undefined) => void;
	originalSetWidget: (key: string, content: unknown, options?: unknown) => void;
	originalSetHeader: (factory: unknown) => void;
	originalSetFooter: (factory: unknown) => void;
	originalSetTitle: (title: string) => void;
	originalSetEditorText: (text: string) => void;
	originalPasteToEditor: (text: string) => void;
}

/** Calls recorded by the fake ctx.ui surface methods (the "terminal" side). */
interface SurfaceCalls {
	setWidget: { key: string; content: unknown; options?: unknown }[];
	setHeader: unknown[];
	setFooter: unknown[];
	setTitle: string[];
	setEditorText: string[];
	pasteToEditor: string[];
}

interface FakeCtx {
	mode: string;
	hasUI: boolean;
	cwd: string;
	sessionId: string;
	sessionFile: string | undefined;
	sessionName: string | undefined;
	branch: unknown[];
	leafId: string | null;
	availableModels: ModelLike[];
	modelRegistry: { getAvailable(): ModelLike[] };
	model: ModelLike | undefined;
	thinkingLevel?: string;
	idle: boolean;
	abortCalls: number;
	compactCalls: any[];
	compactBehavior: (options: any) => void;
	usage: { tokens: number | null; contextWindow: number; percent: number | null } | undefined;
	signal: AbortSignal | undefined;
	ui: {
		confirm(title: string, message: string, opts?: any): Promise<boolean>;
		select(title: string, options: string[], opts?: any): Promise<string | undefined>;
		input(title: string, placeholder?: string, opts?: any): Promise<string | undefined>;
		editor(title: string, prefill?: string): Promise<string | undefined>;
		notify(message: string, level?: string): void;
		setStatus(key: string, text: string | undefined): void;
		setWidget(key: string, content: unknown, options?: unknown): void;
		setHeader(factory: unknown): void;
		setFooter(factory: unknown): void;
		setTitle(title: string): void;
		setEditorText(text: string): void;
		pasteToEditor(text: string): void;
		readonly theme: {
			fg(role: string, text: string): string;
			bg(role: string, text: string): string;
			bold(text: string): string;
			dim(text: string): string;
		};
	};
	surfaceCalls: SurfaceCalls;
	sessionManager: {
		getSessionId(): string;
		getSessionFile(): string | undefined;
		getSessionName(): string | undefined;
		getBranch(): unknown[];
		getLeafId(): string | null;
	};
	statuses: { key: string; text: string | undefined }[];
	notices: { message: string; level?: string }[];
	newSessionCalls: number;
	reloadCalls: number;
	isIdle(): boolean;
	abort(): void;
	compact(options: any): void;
	getContextUsage(): { tokens: number | null; contextWindow: number; percent: number | null } | undefined;
	newSession(): Promise<{ cancelled: boolean }>;
	reload(): Promise<void>;
	fakeUi: FakeUi;
}

function createFakeCtx(overrides: Partial<FakeCtx> = {}): FakeCtx {
	const calls = { confirm: 0, select: 0, input: 0, editor: 0 };
	const originalConfirm = async (_title: string, _message: string, _opts?: any) => {
		calls.confirm += 1;
		return true;
	};
	const originalSelect = async (_title: string, options: string[], _opts?: any) => {
		calls.select += 1;
		return options[0];
	};
	const originalInput = async (_title: string, _placeholder?: string, _opts?: any) => {
		calls.input += 1;
		return "input-value";
	};
	const originalEditor = async (_title: string, _prefill?: string) => {
		calls.editor += 1;
		return "editor-value";
	};
	const statuses: { key: string; text: string | undefined }[] = [];
	const notices: { message: string; level?: string }[] = [];
	const surfaceCalls: SurfaceCalls = {
		setWidget: [],
		setHeader: [],
		setFooter: [],
		setTitle: [],
		setEditorText: [],
		pasteToEditor: [],
	};
	const originalNotify = (message: string, level?: string) => {
		notices.push({ message, ...(level !== undefined ? { level } : {}) });
	};
	const originalSetStatus = (key: string, text: string | undefined) => {
		statuses.push({ key, text });
	};
	const originalSetWidget = (key: string, content: unknown, options?: unknown) => {
		surfaceCalls.setWidget.push({ key, content, ...(options !== undefined ? { options } : {}) });
	};
	const originalSetHeader = (factory: unknown) => {
		surfaceCalls.setHeader.push(factory);
	};
	const originalSetFooter = (factory: unknown) => {
		surfaceCalls.setFooter.push(factory);
	};
	const originalSetTitle = (title: string) => {
		surfaceCalls.setTitle.push(title);
	};
	const originalSetEditorText = (text: string) => {
		surfaceCalls.setEditorText.push(text);
	};
	const originalPasteToEditor = (text: string) => {
		surfaceCalls.pasteToEditor.push(text);
	};
	const ctx: FakeCtx = {
		mode: "tui",
		hasUI: true,
		cwd: "/project",
		sessionId: "sess-index-1",
		sessionFile: "/tmp/pi-web-test-session.jsonl",
		sessionName: "Index session",
		branch: [
			{ type: "message", id: "e1", parentId: null },
			{ type: "message", id: "e2", parentId: "e1" },
		],
		leafId: "e2",
		availableModels: [
			{ provider: "anthropic", id: "claude-x" },
			{ provider: "openai", id: "gpt-x" },
		],
		modelRegistry: { getAvailable: () => ctx.availableModels },
		model: { provider: "anthropic", id: "claude-x" },
		thinkingLevel: "high",
		idle: true,
		abortCalls: 0,
		compactCalls: [],
		compactBehavior: (options) => {
			options.onComplete?.({});
		},
		usage: { tokens: 50, contextWindow: 1000, percent: 5 },
		signal: undefined,
		ui: {
			confirm: originalConfirm,
			select: originalSelect,
			input: originalInput,
			editor: originalEditor,
			notify: originalNotify,
			setStatus: originalSetStatus,
			setWidget: originalSetWidget,
			setHeader: originalSetHeader,
			setFooter: originalSetFooter,
			setTitle: originalSetTitle,
			setEditorText: originalSetEditorText,
			pasteToEditor: originalPasteToEditor,
			theme: {
				fg: (_role: string, text: string) => `\u001b[36m${text}\u001b[39m`,
				bg: (_role: string, text: string) => `\u001b[44m${text}\u001b[49m`,
				bold: (text: string) => `\u001b[1m${text}\u001b[22m`,
				dim: (text: string) => `\u001b[2m${text}\u001b[22m`,
			},
		},
		surfaceCalls,
		sessionManager: {
			getSessionId: () => ctx.sessionId,
			getSessionFile: () => ctx.sessionFile,
			getSessionName: () => ctx.sessionName,
			getBranch: () => ctx.branch,
			getLeafId: () => ctx.leafId,
		},
		statuses,
		notices,
		newSessionCalls: 0,
		reloadCalls: 0,
		isIdle: () => ctx.idle,
		abort() {
			ctx.abortCalls += 1;
		},
		compact(options) {
			ctx.compactCalls.push(options);
			ctx.compactBehavior(options);
		},
		getContextUsage: () => ctx.usage,
		async newSession() {
			ctx.newSessionCalls += 1;
			return { cancelled: false };
		},
		async reload() {
			ctx.reloadCalls += 1;
		},
		fakeUi: {
			calls,
			originalConfirm,
			originalSelect,
			originalInput,
			originalEditor,
			originalNotify,
			originalSetStatus,
			originalSetWidget,
			originalSetHeader,
			originalSetFooter,
			originalSetTitle,
			originalSetEditorText,
			originalPasteToEditor,
		},
		...overrides,
	};
	return ctx;
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

function tempDir(t: test.TestContext, prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function setupEnv(t: test.TestContext, daemon: FakeDaemon): string {
	const agentDir = tempDir(t, "pi-web-agent-");
	const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
	const previousSocket = process.env.PI_WEB_SOCKET;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	process.env.PI_WEB_SOCKET = daemon.socketPath;
	t.after(() => {
		if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
		if (previousSocket === undefined) delete process.env.PI_WEB_SOCKET;
		else process.env.PI_WEB_SOCKET = previousSocket;
	});
	return agentDir;
}

function writeConfig(agentDir: string, config: unknown): void {
	writeFileSync(join(agentDir, "pi-web.json"), typeof config === "string" ? config : JSON.stringify(config));
}

interface Harness {
	daemon: FakeDaemon;
	agentDir: string;
	pi: FakePi;
	ctx: FakeCtx;
	api: ExtensionAPI;
}

async function startHarness(
	t: test.TestContext,
	options: { config?: unknown; ctx?: Partial<FakeCtx>; reason?: string; daemon?: FakeDaemon } = {},
): Promise<Harness> {
	const daemon = options.daemon ?? createFakeDaemon();
	if (!options.daemon) await daemon.listen();
	t.after(async () => {
		await daemon.close().catch(() => {});
		daemon.cleanup();
	});
	const agentDir = setupEnv(t, daemon);
	if (options.config !== undefined) writeConfig(agentDir, options.config);
	const pi = createFakePi();
	const api = pi as unknown as ExtensionAPI;
	extension(api);
	const ctx = createFakeCtx(options.ctx);
	await pi.emit("session_start", { type: "session_start", reason: options.reason ?? "startup" }, ctx);
	t.after(async () => {
		await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx).catch(() => {});
	});
	return { daemon, agentDir, pi, ctx, api };
}

async function sendCommand(daemon: FakeDaemon, frame: Record<string, unknown>): Promise<Record<string, unknown>> {
	const id = frame.id;
	daemon.send(frame);
	return daemon.waitForRecorded((recorded) => recorded.type === "result" && recorded.id === id);
}

function footerTexts(ctx: FakeCtx): (string | undefined)[] {
	return ctx.statuses.filter((entry) => entry.key === "pi-web").map((entry) => entry.text);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test("session_start connects, sends hello + snapshot, sets footer status and wraps ui dialogs", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	const connection = await daemon.waitForConnection(1);
	assert.ok(connection);

	const hello = await daemon.waitForFrameType("hello");
	const snapshot = await daemon.waitForFrameType("snapshot");
	const state = await daemon.waitForFrameType("state");

	assert.equal(hello.proto, 1);
	assert.deepEqual(hello.client, { name: "pi-web-extension", version: "0.1.0" });
	assert.deepEqual(hello.session, {
		sessionId: "sess-index-1",
		sessionFile: "/tmp/pi-web-test-session.jsonl",
		cwd: "/project",
		title: "Index session",
		pid: process.pid,
		mode: "tui",
		host: hostname(),
		tmux: null,
		model: { provider: "anthropic", id: "claude-x" },
		thinkingLevel: "high",
		state: "idle",
		contextUsage: { tokens: 50, window: 1000, percent: 5 },
	});
	assert.equal("handoff" in hello, false);

	assert.equal(snapshot.sessionId, "sess-index-1");
	assert.equal(snapshot.reason, "hello");
	assert.deepEqual(snapshot.entries, [
		{ type: "message", id: "e1", parentId: null },
		{ type: "message", id: "e2", parentId: "e1" },
	]);
	assert.equal(snapshot.leafId, "e2");
	assert.equal(snapshot.state, "idle");
	assert.equal(state.type, "state");
	assert.equal(state.sessionId, "sess-index-1");

	assert.deepEqual(
		framesOn(daemon, 0).slice(0, 3).map((frame) => frame.type),
		["hello", "snapshot", "state"],
	);

	// Footer status: retrying marker first, then connected marker
	await waitFor(() => footerTexts(ctx).includes("web ●"));
	assert.equal(footerTexts(ctx)[0], "web ○");
	assert.equal(footerTexts(ctx).at(-1), "web ●");
	assert.equal(pi.thinkingLevel, "high");

	// UI bridge installed on the shared ctx.ui object
	assert.notEqual(ctx.ui.confirm, ctx.fakeUi.originalConfirm);
	assert.notEqual(ctx.ui.select, ctx.fakeUi.originalSelect);
	assert.notEqual(ctx.ui.input, ctx.fakeUi.originalInput);
	assert.notEqual(ctx.ui.editor, ctx.fakeUi.originalEditor);
});

test("non-TUI modes leave ctx.ui untouched (pi RPC owns dialogs there)", async (t) => {
	const { daemon, ctx, pi } = await startHarness(t, { ctx: { mode: "rpc" } });
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("state");

	// The bridge is not installed, so the originals are still in place.
	assert.equal(ctx.ui.confirm, ctx.fakeUi.originalConfirm);
	assert.equal(ctx.ui.select, ctx.fakeUi.originalSelect);
	assert.equal(ctx.ui.input, ctx.fakeUi.originalInput);
	assert.equal(ctx.ui.editor, ctx.fakeUi.originalEditor);
	assert.equal(ctx.ui.notify, ctx.fakeUi.originalNotify);
	assert.equal(ctx.ui.setStatus, ctx.fakeUi.originalSetStatus);
	assert.equal(ctx.ui.setWidget, ctx.fakeUi.originalSetWidget);

	// UI surfaces are not mirrored in non-TUI modes: no events, snapshot.ui omitted
	const rpcSnapshot = await daemon.waitForFrameType("snapshot", { connection: 0 });
	assert.equal("ui" in rpcSnapshot, false);
	ctx.ui.notify("rpc notice", "warning");
	ctx.ui.setStatus("rpc-status", "on");
	ctx.ui.setWidget("rpc-widget", ["x"]);
	assert.equal(ctx.notices.at(-1)?.message, "rpc notice");
	assert.equal(ctx.surfaceCalls.setWidget.at(-1)?.key, "rpc-widget");

	// A dialog opened by another extension resolves through the original (not web).
	const answer = await ctx.ui.confirm("Proceed?", "rpc mode");
	assert.equal(answer, true);
	assert.equal(ctx.fakeUi.calls.confirm, 1);
	assert.equal(
		framesOn(daemon, 0).some((frame) => frame.type === "ui_prompt"),
		false,
	);

	// The rest of the bridge still works in rpc mode.
	const result = await sendCommand(daemon, { type: "ping", id: "rpc-ping", sessionId: "sess-index-1" });
	assert.equal(result.ok, true);
	await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
});

test("pi events are mapped to protocol frames", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("state");
	const start = daemon.recorded.length;

	await pi.emit(
		"message_update",
		{
			type: "message_update",
			message: { timestamp: 1700000000000 },
			assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "Hello" },
		},
		ctx,
	);
	await pi.emit(
		"message_update",
		{
			type: "message_update",
			message: {},
			assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "thinking..." },
		},
		ctx,
	);
	await pi.emit(
		"message_update",
		{
			type: "message_update",
			message: {},
			assistantMessageEvent: { type: "toolcall_delta", contentIndex: 2, delta: "{\"x\":" },
		},
		ctx,
	);
	await pi.emit("message_end", { type: "message_end", message: { role: "user", content: "hi", timestamp: 5 } }, ctx);

	await pi.emit("tool_execution_start", { type: "tool_execution_start", toolCallId: "tc-1", toolName: "bash", args: { command: "ls" } }, ctx);
	const toolStart = await daemon.waitForRecorded((frame) => frame.type === "tool_start");
	assert.deepEqual(toolStart, {
		type: "tool_start",
		sessionId: "sess-index-1",
		toolCallId: "tc-1",
		toolName: "bash",
		args: { command: "ls" },
	});
	await pi.emit(
		"tool_execution_update",
		{ type: "tool_execution_update", toolCallId: "tc-1", toolName: "bash", args: {}, partialResult: { output: "part" } },
		ctx,
	);
	await pi.emit(
		"tool_execution_end",
		{ type: "tool_execution_end", toolCallId: "tc-1", toolName: "bash", result: {}, isError: false, durationMs: 123 },
		ctx,
	);

	// model / thinking / title / busy state changes
	ctx.model = { provider: "openai", id: "gpt-x" };
	await pi.emit("model_select", { type: "model_select", model: ctx.model, previousModel: undefined, source: "set" }, ctx);
	pi.thinkingLevel = "low";
	await pi.emit("thinking_level_select", { type: "thinking_level_select", level: "low", previousLevel: "high" }, ctx);
	ctx.sessionName = "Renamed session";
	await pi.emit("session_info_changed", { type: "session_info_changed", name: "Renamed session" }, ctx);
	ctx.idle = false;
	await pi.emit("agent_start", { type: "agent_start" }, ctx);
	ctx.idle = true;
	await pi.emit("agent_settled", { type: "agent_settled", aborted: false }, ctx);

	// tree + compaction snapshots
	ctx.branch = [{ type: "message", id: "e3", parentId: null }];
	ctx.leafId = "e3";
	await pi.emit("session_tree", { type: "session_tree", newLeafId: "e3", oldLeafId: "e2" }, ctx);
	await pi.emit(
		"session_compact",
		{ type: "session_compact", compactionEntry: {}, fromExtension: false, reason: "manual", willRetry: false },
		ctx,
	);
	await pi.emit(
		"session_compact_failed",
		{ type: "session_compact_failed", reason: "manual", aborted: false, willRetry: false, fromExtension: false },
		ctx,
	);

	await waitFor(() => daemon.recorded.length >= start + 13);
	const frames = daemon.recorded.slice(start).map((entry) => entry.frame);

	const deltas = frames.filter((frame) => frame.type === "message_delta");
	assert.deepEqual(deltas, [
		{
			type: "message_delta",
			sessionId: "sess-index-1",
			messageTs: 1700000000000,
			contentIndex: 1,
			kind: "text",
			delta: "Hello",
		},
		{
			type: "message_delta",
			sessionId: "sess-index-1",
			messageTs: null,
			contentIndex: 0,
			kind: "thinking",
			delta: "thinking...",
		},
	]);

	const messageEnd = frames.find((frame) => frame.type === "message_end");
	assert.deepEqual(messageEnd, {
		type: "message_end",
		sessionId: "sess-index-1",
		message: { role: "user", content: "hi", timestamp: 5 },
	});
	const toolUpdate = frames.find((frame) => frame.type === "tool_update");
	assert.deepEqual(toolUpdate, {
		type: "tool_update",
		sessionId: "sess-index-1",
		toolCallId: "tc-1",
		toolName: "bash",
		partial: { output: "part" },
	});
	const toolEnd = frames.find((frame) => frame.type === "tool_end");
	assert.deepEqual(toolEnd, {
		type: "tool_end",
		sessionId: "sess-index-1",
		toolCallId: "tc-1",
		toolName: "bash",
		isError: false,
		durationMs: 123,
	});

	const states = frames.filter((frame) => frame.type === "state");
	assert.ok(states.length >= 5);
	assert.deepEqual(states[0]?.model, { provider: "openai", id: "gpt-x" });
	assert.equal(states[1]?.thinkingLevel, "low");
	assert.equal(states[2]?.title, "Renamed session");
	assert.equal(states[3]?.state, "busy");
	assert.equal(states[4]?.state, "idle");

	const snapshots = frames.filter((frame) => frame.type === "snapshot");
	assert.deepEqual(
		snapshots.map((frame) => frame.reason),
		["tree", "compact", "compact"],
	);
	assert.deepEqual(snapshots[0]?.entries, [{ type: "message", id: "e3", parentId: null }]);
	assert.equal(snapshots[0]?.leafId, "e3");

	for (const frame of frames) assert.equal(frame.sessionId, "sess-index-1");
});

test("daemon commands are executed and produce exactly one result each", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	// ping
	assert.deepEqual(await sendCommand(daemon, { type: "ping", id: "c-ping", sessionId: "sess-index-1" }), {
		type: "result",
		id: "c-ping",
		command: "ping",
		ok: true,
		data: { pong: true },
	});

	// prompt (idle)
	let result = await sendCommand(daemon, { type: "prompt", id: "c-p1", sessionId: "sess-index-1", text: "hello" });
	assert.deepEqual(result, {
		type: "result",
		id: "c-p1",
		command: "prompt",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});
	assert.deepEqual(pi.userMessages.at(-1), { content: "hello", options: {} });

	// prompt while busy without deliverAs → busy
	ctx.idle = false;
	result = await sendCommand(daemon, { type: "prompt", id: "c-p2", sessionId: "sess-index-1", text: "nope" });
	assert.deepEqual(result, { type: "result", id: "c-p2", command: "prompt", ok: false, error: "busy" });
	// with steer → dispatched
	result = await sendCommand(daemon, {
		type: "prompt",
		id: "c-p3",
		sessionId: "sess-index-1",
		text: "steer",
		deliverAs: "steer",
		images: [{ mimeType: "image/png", data: "AAAA" }],
	});
	assert.equal(result.ok, true);
	assert.deepEqual(pi.userMessages.at(-1), {
		content: [
			{ type: "text", text: "steer" },
			{ type: "image", data: "AAAA", mimeType: "image/png" },
		],
		options: { deliverAs: "steer" },
	});

	// abort while busy, then while idle
	result = await sendCommand(daemon, { type: "abort", id: "c-abort1", sessionId: "sess-index-1" });
	assert.equal(result.ok, true);
	assert.equal(ctx.abortCalls, 1);
	ctx.idle = true;
	result = await sendCommand(daemon, { type: "abort", id: "c-abort2", sessionId: "sess-index-1" });
	assert.equal(result.ok, true);
	assert.equal(ctx.abortCalls, 1);

	// set_thinking
	result = await sendCommand(daemon, { type: "set_thinking", id: "c-think", sessionId: "sess-index-1", level: "medium" });
	assert.deepEqual(result, { type: "result", id: "c-think", command: "set_thinking", ok: true });
	assert.deepEqual(pi.setThinkingCalls, ["medium"]);
	result = await sendCommand(daemon, { type: "set_thinking", id: "c-think2", sessionId: "sess-index-1", level: "bogus" });
	assert.equal(result.error, "invalid_level");

	// set_model: ok, not_found, no_auth
	result = await sendCommand(daemon, {
		type: "set_model",
		id: "c-model1",
		sessionId: "sess-index-1",
		provider: "openai",
		modelId: "gpt-x",
	});
	assert.deepEqual(result, { type: "result", id: "c-model1", command: "set_model", ok: true });
	assert.deepEqual(pi.setModelCalls.at(-1), { provider: "openai", id: "gpt-x" });
	result = await sendCommand(daemon, {
		type: "set_model",
		id: "c-model2",
		sessionId: "sess-index-1",
		provider: "openai",
		modelId: "missing",
	});
	assert.equal(result.error, "not_found");
	pi.setModelResult = false;
	result = await sendCommand(daemon, {
		type: "set_model",
		id: "c-model3",
		sessionId: "sess-index-1",
		provider: "openai",
		modelId: "gpt-x",
	});
	assert.equal(result.error, "no_auth");
	pi.setModelResult = true;

	// compact complete + error
	result = await sendCommand(daemon, {
		type: "compact",
		id: "c-compact1",
		sessionId: "sess-index-1",
		customInstructions: "keep tests",
	});
	assert.deepEqual(result, { type: "result", id: "c-compact1", command: "compact", ok: true });
	assert.equal(ctx.compactCalls.at(-1)?.customInstructions, "keep tests");
	ctx.compactBehavior = (options) => options.onError?.(new Error("summary failed"));
	result = await sendCommand(daemon, { type: "compact", id: "c-compact2", sessionId: "sess-index-1" });
	assert.deepEqual(result, { type: "result", id: "c-compact2", command: "compact", ok: false, error: "compact_failed" });
	ctx.compactBehavior = (options) => options.onComplete?.({});

	// get_snapshot emits snapshot(reason request) before the result
	const before = daemon.recorded.length;
	result = await sendCommand(daemon, { type: "get_snapshot", id: "c-snap", sessionId: "sess-index-1" });
	assert.deepEqual(result, { type: "result", id: "c-snap", command: "get_snapshot", ok: true });
	const emitted = daemon.recorded.slice(before).map((entry) => entry.frame);
	const originalSnapshot = emitted.find((frame) => frame.type === "snapshot");
	assert.equal(originalSnapshot?.reason, "request");

	// new_session / reload
	result = await sendCommand(daemon, { type: "new_session", id: "c-new", sessionId: "sess-index-1" });
	assert.deepEqual(result, {
		type: "result",
		id: "c-new",
		command: "new_session",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});
	assert.deepEqual(pi.userMessages.at(-1), { content: "/pi-web-internal-new", options: { expandPromptTemplates: true } });
	result = await sendCommand(daemon, { type: "reload", id: "c-reload", sessionId: "sess-index-1" });
	assert.equal(result.ok, true);
	assert.deepEqual(pi.userMessages.at(-1), { content: "/pi-web-internal-reload", options: { expandPromptTemplates: true } });

	// ui_prompt_result not_found, unknown command, session mismatch
	result = await sendCommand(daemon, {
		type: "ui_prompt_result",
		id: "c-ui",
		sessionId: "sess-index-1",
		requestId: "nope",
		outcome: { answered: true },
	});
	assert.equal(result.error, "not_found");
	result = await sendCommand(daemon, { type: "wat", id: "c-unknown", sessionId: "sess-index-1" });
	assert.equal(result.error, "unknown_command");
	result = await sendCommand(daemon, { type: "prompt", id: "c-stale", sessionId: "old-session", text: "stale" });
	assert.equal(result.error, "session_mismatch");

	// hidden commands are registered and call the command-context methods
	assert.ok(pi.commands.has("pi-web-internal-new"));
	assert.ok(pi.commands.has("pi-web-internal-reload"));
	await pi.runCommand("pi-web-internal-new", "", ctx);
	assert.equal(ctx.newSessionCalls, 1);
	await pi.runCommand("pi-web-internal-reload", "", ctx);
	assert.equal(ctx.reloadCalls, 1);
});

test("ui dialog bridge end-to-end: web answer and agent abort", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t, { config: { uiPrompt: "web" } });
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	// Web answers a confirm dialog from another extension
	const confirmPromise = ctx.ui.confirm("Allow?", "Run rm -rf?");
	const prompt = await daemon.waitForFrameType("ui_prompt");
	assert.equal(prompt.sessionId, "sess-index-1");
	assert.equal(prompt.kind, "confirm");
	assert.equal(prompt.title, "Allow?");
	assert.equal(prompt.message, "Run rm -rf?");
	assert.equal(prompt.timeoutMs, 300000);
	const requestId = prompt.requestId as string;
	const resolved = await sendCommand(daemon, {
		type: "ui_prompt_result",
		id: "ui-1",
		sessionId: "sess-index-1",
		requestId,
		outcome: { answered: true, confirmed: true },
	});
	assert.deepEqual(resolved, { type: "result", id: "ui-1", command: "ui_prompt_result", ok: true });
	assert.equal(await confirmPromise, true);
	const settled = await daemon.waitForFrameType("ui_prompt_settled");
	assert.equal(settled.requestId, requestId);
	assert.equal(settled.source, "web");
	assert.deepEqual(settled.outcome, { answered: true, confirmed: true });
	assert.equal(ctx.fakeUi.calls.confirm, 0, "terminal dialog not used in web mode");

	// Agent abort settles a pending prompt as aborted
	const pending = ctx.ui.select("Pick", ["A", "B"]);
	const prompt2 = await daemon.waitForFrameType("ui_prompt", { since: daemon.recorded.length - 1 });
	const settledBefore = daemon.recorded.filter((entry) => entry.frame.type === "ui_prompt_settled").length;
	await pi.emit("agent_settled", { type: "agent_settled", aborted: true }, ctx);
	assert.equal(await pending, undefined);
	await waitFor(
		() => daemon.recorded.filter((entry) => entry.frame.type === "ui_prompt_settled").length > settledBefore,
	);
	const lastSettled = daemon.recorded
		.filter((entry) => entry.frame.type === "ui_prompt_settled")
		.at(-1)?.frame;
	assert.equal(lastSettled?.requestId, prompt2.requestId);
	assert.equal(lastSettled?.source, "aborted");
	assert.deepEqual(lastSettled?.outcome, { answered: false, cancelled: true });
});

test("/pi-web status, reconnect and logs commands", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	// default (no args) shows status
	await pi.runCommand("pi-web", "", ctx);
	const statusNotice = ctx.notices.at(-1)?.message ?? "";
	assert.match(statusNotice, /pi-web: enabled/);
	assert.match(statusNotice, /socket: .*agent\.sock/);
	assert.match(statusNotice, /connection: connected/);
	assert.match(statusNotice, /session: sess-index-1/);
	assert.match(statusNotice, /uiPrompt: both/);
	assert.match(statusNotice, /last error: none/);

	// logs [n]
	await pi.runCommand("pi-web", "logs 2", ctx);
	const logLines = (ctx.notices.at(-1)?.message ?? "").split("\n");
	assert.equal(logLines.length, 2);
	await pi.runCommand("pi-web", "logs nope", ctx);
	assert.equal(ctx.notices.at(-1)?.level, "warning");
	await pi.runCommand("pi-web", "bogus", ctx);
	assert.match(ctx.notices.at(-1)?.message ?? "", /usage: \/pi-web/);

	// reconnect: new socket connection, hello + snapshot again, no handoff
	await pi.runCommand("pi-web", "reconnect", ctx);
	assert.match(ctx.notices.at(-1)?.message ?? "", /reconnecting/);
	const connection2 = await daemon.waitForConnection(2);
	assert.ok(connection2);
	await daemon.waitForFrameType("hello", { connection: 1 });
	await daemon.waitForFrameType("snapshot", { connection: 1 });
	const frames = framesOn(daemon, 1);
	assert.equal(frames[0]?.type, "hello");
	assert.equal("handoff" in (frames[0] as object), false);
	assert.equal(frames[1]?.type, "snapshot");
	assert.equal(frames[1]?.reason, "hello");
	await waitFor(() => footerTexts(ctx).at(-1) === "web ●");
	assert.ok(footerTexts(ctx).includes("web ○"));
});

test("disabled config: no connection, no status, no ui bridge", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t, { config: { enabled: false } });
	await delay(60);
	assert.equal(daemon.connections.length, 0);
	assert.deepEqual(ctx.statuses, []);
	assert.equal(ctx.ui.confirm, ctx.fakeUi.originalConfirm);
	assert.equal(ctx.ui.select, ctx.fakeUi.originalSelect);

	await pi.runCommand("pi-web", "status", ctx);
	assert.match(ctx.notices.at(-1)?.message ?? "", /pi-web: disabled/);
	await pi.runCommand("pi-web", "reconnect", ctx);
	assert.equal(ctx.notices.at(-1)?.level, "warning");
	assert.match(ctx.notices.at(-1)?.message ?? "", /disabled/);
});

test("invalid config logs a warning but still connects", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t, { config: "{ broken json" });
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	await pi.runCommand("pi-web", "logs 50", ctx);
	assert.match(ctx.notices.at(-1)?.message ?? "", /config warning.*invalid JSON/);
});

test("uiPrompt off skips dialog wrapping while connection still works", async (t) => {
	const { daemon, ctx } = await startHarness(t, { config: { uiPrompt: "off" } });
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	assert.equal(ctx.ui.confirm, ctx.fakeUi.originalConfirm);
	assert.equal(ctx.ui.select, ctx.fakeUi.originalSelect);
	assert.equal(ctx.ui.input, ctx.fakeUi.originalInput);
	assert.equal(ctx.ui.editor, ctx.fakeUi.originalEditor);
});

test("session_shutdown cleans up, stores handoff for session replacement, and the next instance sends it once", async (t) => {
	const daemon = createFakeDaemon();
	await daemon.listen();
	t.after(async () => {
		await daemon.close().catch(() => {});
		daemon.cleanup();
	});
	const agentDir = setupEnv(t, daemon);
	writeConfig(agentDir, { uiPrompt: "web" });

	// First instance
	const pi1 = createFakePi();
	extension(pi1 as unknown as ExtensionAPI);
	const ctx1 = createFakeCtx();
	await pi1.emit("session_start", { type: "session_start", reason: "startup" }, ctx1);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	assert.notEqual(ctx1.ui.confirm, ctx1.fakeUi.originalConfirm);

	// Pending UI prompt is settled as aborted on shutdown
	const pendingConfirm = ctx1.ui.confirm("Pending", "Question");
	const prompt = await daemon.waitForFrameType("ui_prompt");
	assert.equal(ctx1.fakeUi.calls.confirm, 0);

	const settledBefore = daemon.recorded.filter((entry) => entry.frame.type === "ui_prompt_settled").length;
	await pi1.emit("session_shutdown", { type: "session_shutdown", reason: "new" }, ctx1);

	assert.equal(await pendingConfirm, false);
	await waitFor(
		() => daemon.recorded.filter((entry) => entry.frame.type === "ui_prompt_settled").length > settledBefore,
	);
	const settled = daemon.recorded
		.filter((entry) => entry.frame.type === "ui_prompt_settled")
		.at(-1)?.frame;
	assert.equal(settled?.requestId, prompt.requestId);
	assert.equal(settled?.source, "aborted");

	// Socket closed, footer cleared, ui restored
	await waitFor(() => daemon.connections[0]?.closed === true);
	assert.equal(ctx1.ui.confirm, ctx1.fakeUi.originalConfirm);
	assert.equal(footerTexts(ctx1).at(-1), undefined);

	// Handoff stored on the process-wide symbol
	const stored = (globalThis as Record<PropertyKey, unknown>)[HANDOFF_SYMBOL] as
		| { previousSessionId: string; reason: string; at: number }
		| undefined;
	assert.ok(stored);
	assert.equal(stored.previousSessionId, "sess-index-1");
	assert.equal(stored.reason, "new");
	assert.equal(typeof stored.at, "number");

	// Second instance consumes the handoff and sends it on the first hello
	const pi2 = createFakePi();
	extension(pi2 as unknown as ExtensionAPI);
	const ctx2 = createFakeCtx();
	ctx2.sessionId = "sess-index-2";
	await pi2.emit("session_start", { type: "session_start", reason: "new" }, ctx2);
	await daemon.waitForConnection(2);
	const hello2 = await daemon.waitForFrameType("hello", { connection: 1 });
	assert.equal(hello2.session && (hello2.session as any).sessionId, "sess-index-2");
	assert.deepEqual(hello2.handoff, { previousSessionId: "sess-index-1", reason: "new" });
	await daemon.waitForFrameType("snapshot", { connection: 1 });
	assert.equal((globalThis as Record<PropertyKey, unknown>)[HANDOFF_SYMBOL], undefined);
	await waitFor(() => footerTexts(ctx2).at(-1) === "web ●");

	// Manual reconnect on the same session does not repeat the handoff
	await pi2.runCommand("pi-web", "reconnect", ctx2);
	await daemon.waitForConnection(3);
	const hello3 = await daemon.waitForFrameType("hello", { connection: 2 });
	assert.equal("handoff" in hello3, false);

	// quit does not store a handoff
	await pi2.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx2);
	assert.equal((globalThis as Record<PropertyKey, unknown>)[HANDOFF_SYMBOL], undefined);
});

test("reload handoff reuses the session id and is still reported in hello", async (t) => {
	const daemon = createFakeDaemon();
	await daemon.listen();
	t.after(async () => {
		await daemon.close().catch(() => {});
		daemon.cleanup();
	});
	setupEnv(t, daemon);

	const pi1 = createFakePi();
	extension(pi1 as unknown as ExtensionAPI);
	const ctx1 = createFakeCtx();
	await pi1.emit("session_start", { type: "session_start", reason: "startup" }, ctx1);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	await pi1.emit("session_shutdown", { type: "session_shutdown", reason: "reload" }, ctx1);

	const pi2 = createFakePi();
	extension(pi2 as unknown as ExtensionAPI);
	const ctx2 = createFakeCtx();
	await pi2.emit("session_start", { type: "session_start", reason: "reload" }, ctx2);
	await daemon.waitForConnection(2);
	const hello = await daemon.waitForFrameType("hello", { connection: 1 });
	assert.deepEqual(hello.handoff, { previousSessionId: "sess-index-1", reason: "reload" });
	await pi2.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx2);
});

test("unsupported_proto stops retries until the next session or a manual reconnect", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	const requestedAt = daemon.recorded.length;
	daemon.send({ type: "result", id: "hello-0", command: "hello", ok: false, error: "unsupported_proto" });
	await waitFor(() => footerTexts(ctx).at(-1) === undefined);
	await waitFor(() => daemon.connections[0]?.closed === true);

	await pi.runCommand("pi-web", "status", ctx);
	assert.match(ctx.notices.at(-1)?.message ?? "", /connection: stopped/);
	assert.match(ctx.notices.at(-1)?.message ?? "", /last error: unsupported_proto/);

	// No automatic reconnect (default backoff would be 500ms; stay quiet past it)
	await delay(600);
	assert.equal(daemon.connections.length, 1);
	assert.equal(
		daemon.recorded.slice(requestedAt).filter((entry) => entry.frame.type === "hello").length,
		0,
		"no reconnect hello was sent",
	);

	// Manual reconnect still works
	await pi.runCommand("pi-web", "reconnect", ctx);
	await daemon.waitForConnection(2);
	await daemon.waitForFrameType("hello", { connection: 1 });
	await waitFor(() => footerTexts(ctx).at(-1) === "web ●");
});

test("UI surfaces: TUI sessions mirror ctx.ui surfaces to wire events and snapshot.ui", async (t) => {
	const { daemon, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("state");

	// hello + snapshot come first; state set before connect is only in the snapshot
	assert.deepEqual(
		framesOn(daemon, 0).slice(0, 3).map((frame) => frame.type),
		["hello", "snapshot", "state"],
	);
	const snapshot = await daemon.waitForFrameType("snapshot");
	assert.deepEqual(snapshot.ui, {
		statuses: { "pi-web": "web ●" },
		widgets: [],
		header: null,
		footer: null,
		windowTitle: null,
	});

	// wrappers replace the originals but the originals still run
	assert.notEqual(ctx.ui.notify, ctx.fakeUi.originalNotify);
	assert.notEqual(ctx.ui.setStatus, ctx.fakeUi.originalSetStatus);
	assert.notEqual(ctx.ui.setWidget, ctx.fakeUi.originalSetWidget);
	assert.notEqual(ctx.ui.setHeader, ctx.fakeUi.originalSetHeader);
	assert.notEqual(ctx.ui.setFooter, ctx.fakeUi.originalSetFooter);
	assert.notEqual(ctx.ui.setTitle, ctx.fakeUi.originalSetTitle);
	assert.notEqual(ctx.ui.setEditorText, ctx.fakeUi.originalSetEditorText);
	assert.notEqual(ctx.ui.pasteToEditor, ctx.fakeUi.originalPasteToEditor);

	const start = daemon.recorded.length;
	let disposed = 0;

	ctx.ui.notify("build started", "warning");
	ctx.ui.setStatus("build", "running");
	ctx.ui.setWidget("todo", ["\u001b[33m1. do it\u001b[0m", "", ""]);
	ctx.ui.setWidget("todo", (_tui: unknown, theme: FakeCtx["ui"]["theme"]) => ({
		render: (width: number) => [theme.fg("accent", `w=${width}`), ""],
		dispose: () => {
			disposed += 1;
		},
	}));
	ctx.ui.setWidget("todo", undefined);
	ctx.ui.setHeader((_tui: unknown, theme: FakeCtx["ui"]["theme"]) => ({
		render: () => [theme.fg("accent", "HEADER")],
	}));
	ctx.ui.setFooter(
		(
			_tui: unknown,
			theme: FakeCtx["ui"]["theme"],
			footerData: { getExtensionStatuses(): ReadonlyMap<string, string> },
		) => ({
			render: () => [theme.dim(`statuses=${footerData.getExtensionStatuses().get("build") ?? "-"}`)],
		}),
	);
	ctx.ui.setTitle("pi - index");
	ctx.ui.setEditorText("draft");
	ctx.ui.pasteToEditor(" more");
	ctx.ui.setHeader(undefined);
	ctx.ui.setFooter(undefined);

	const since = (): Record<string, unknown>[] =>
		daemon.recorded.slice(start).map((entry) => entry.frame);
	await waitFor(() => since().length >= 12);
	const events = since();

	assert.deepEqual(events[0], { type: "notice", sessionId: "sess-index-1", level: "warning", message: "build started" });
	assert.deepEqual(events[1], { type: "status", sessionId: "sess-index-1", key: "build", text: "running" });
	assert.deepEqual(events[2], {
		type: "widget",
		sessionId: "sess-index-1",
		key: "todo",
		placement: "aboveEditor",
		lines: ["1. do it"],
	});
	assert.deepEqual(events[3], {
		type: "widget",
		sessionId: "sess-index-1",
		key: "todo",
		placement: "aboveEditor",
		lines: ["w=100"],
	});
	assert.deepEqual(events[4], { type: "widget", sessionId: "sess-index-1", key: "todo", placement: "aboveEditor", lines: null });
	assert.deepEqual(events[5], { type: "header", sessionId: "sess-index-1", lines: ["HEADER"] });
	assert.deepEqual(events[6], { type: "footer", sessionId: "sess-index-1", lines: ["statuses=running"] });
	assert.deepEqual(events[7], { type: "window_title", sessionId: "sess-index-1", title: "pi - index" });
	assert.deepEqual(events[8], { type: "editor_text", sessionId: "sess-index-1", text: "draft", mode: "set" });
	assert.deepEqual(events[9], { type: "editor_text", sessionId: "sess-index-1", text: " more", mode: "append" });
	assert.deepEqual(events[10], { type: "header", sessionId: "sess-index-1", lines: null });
	assert.deepEqual(events[11], { type: "footer", sessionId: "sess-index-1", lines: null });

	// the original ctx.ui methods still received every call (TUI unaffected)
	assert.deepEqual(ctx.notices.at(-1), { message: "build started", level: "warning" });
	assert.deepEqual(ctx.statuses.at(-1), { key: "build", text: "running" });
	assert.equal(ctx.surfaceCalls.setWidget.length, 3);
	assert.equal(ctx.surfaceCalls.setHeader.length, 2);
	assert.equal(ctx.surfaceCalls.setFooter.length, 2);
	assert.deepEqual(ctx.surfaceCalls.setTitle, ["pi - index"]);
	assert.deepEqual(ctx.surfaceCalls.setEditorText, ["draft"]);
	assert.deepEqual(ctx.surfaceCalls.pasteToEditor, [" more"]);
	assert.equal(disposed, 1, "the headless component render is disposed");

	// snapshot.ui after the changes reflects the tracked state
	const result = await sendCommand(daemon, { type: "get_snapshot", id: "snap-ui", sessionId: "sess-index-1" });
	assert.equal(result.ok, true);
	const fresh = since().filter((frame) => frame.type === "snapshot").at(-1);
	assert.equal(fresh?.reason, "request");
	assert.deepEqual(fresh?.ui, {
		statuses: { "pi-web": "web ●", build: "running" },
		widgets: [],
		header: null,
		footer: null,
		windowTitle: "pi - index",
	});
});

test("UI surfaces: a throwing component factory is logged and skipped, never breaking the plugin", async (t) => {
	const { daemon, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("state");
	const start = daemon.recorded.length;

	// The original still runs; the tracker only logs the render failure and skips.
	ctx.ui.setHeader(() => {
		throw new Error("header exploded");
	});
	ctx.ui.setWidget("broken", () => {
		throw new Error("widget exploded");
	});

	await delay(30);
	const frames = daemon.recorded.slice(start).map((entry) => entry.frame);
	assert.equal(frames.some((frame) => frame.type === "header" || frame.type === "widget"), false);
	assert.equal(ctx.surfaceCalls.setHeader.length, 1);
	assert.equal(ctx.surfaceCalls.setWidget.length, 1);
	assert.equal(ctx.ui.setHeader !== ctx.fakeUi.originalSetHeader, true);

	await ctx.ui.confirm("still works?", "original dialog");
	assert.equal(ctx.fakeUi.calls.confirm, 1);
});

test("uiPrompt off: no dialog/surface wrappers, no surface events and snapshot.ui omitted", async (t) => {
	const { daemon, ctx } = await startHarness(t, { config: { uiPrompt: "off" } });
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("state");

	const snapshot = await daemon.waitForFrameType("snapshot");
	assert.equal("ui" in snapshot, false);

	assert.equal(ctx.ui.confirm, ctx.fakeUi.originalConfirm);
	assert.equal(ctx.ui.notify, ctx.fakeUi.originalNotify);
	assert.equal(ctx.ui.setStatus, ctx.fakeUi.originalSetStatus);
	assert.equal(ctx.ui.setWidget, ctx.fakeUi.originalSetWidget);
	assert.equal(ctx.ui.setHeader, ctx.fakeUi.originalSetHeader);
	assert.equal(ctx.ui.setFooter, ctx.fakeUi.originalSetFooter);
	assert.equal(ctx.ui.setTitle, ctx.fakeUi.originalSetTitle);
	assert.equal(ctx.ui.setEditorText, ctx.fakeUi.originalSetEditorText);
	assert.equal(ctx.ui.pasteToEditor, ctx.fakeUi.originalPasteToEditor);

	const start = daemon.recorded.length;
	ctx.ui.notify("quiet", "info");
	ctx.ui.setStatus("build", "running");
	ctx.ui.setWidget("todo", ["x"]);
	ctx.ui.setTitle("pi - off");
	ctx.ui.pasteToEditor("draft");

	assert.equal(ctx.notices.at(-1)?.message, "quiet");
	assert.deepEqual(ctx.statuses.at(-1), { key: "build", text: "running" });
	assert.equal(ctx.surfaceCalls.setWidget.at(-1)?.key, "todo");

	const result = await sendCommand(daemon, { type: "get_snapshot", id: "snap-off", sessionId: "sess-index-1" });
	assert.equal(result.ok, true);
	const frames = daemon.recorded.slice(start).map((entry) => entry.frame);
	const fresh = frames.filter((frame) => frame.type === "snapshot").at(-1);
	assert.equal(fresh?.reason, "request");
	assert.equal("ui" in (fresh ?? {}), false);
	assert.equal(
		frames.some((frame) =>
			["notice", "status", "widget", "header", "footer", "window_title", "editor_text"].includes(String(frame.type)),
		),
		false,
	);
});

test("session_shutdown restores ctx.ui surface wrappers and a reload does not stack them", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("state");
	assert.notEqual(ctx.ui.notify, ctx.fakeUi.originalNotify);
	assert.notEqual(ctx.ui.setWidget, ctx.fakeUi.originalSetWidget);

	await pi.emit("session_shutdown", { type: "session_shutdown", reason: "reload" }, ctx);
	assert.equal(ctx.ui.confirm, ctx.fakeUi.originalConfirm);
	assert.equal(ctx.ui.notify, ctx.fakeUi.originalNotify);
	assert.equal(ctx.ui.setStatus, ctx.fakeUi.originalSetStatus);
	assert.equal(ctx.ui.setWidget, ctx.fakeUi.originalSetWidget);
	assert.equal(ctx.ui.setHeader, ctx.fakeUi.originalSetHeader);
	assert.equal(ctx.ui.setFooter, ctx.fakeUi.originalSetFooter);
	assert.equal(ctx.ui.setTitle, ctx.fakeUi.originalSetTitle);
	assert.equal(ctx.ui.setEditorText, ctx.fakeUi.originalSetEditorText);
	assert.equal(ctx.ui.pasteToEditor, ctx.fakeUi.originalPasteToEditor);

	// Same process, same shared ctx.ui object: a new session instance re-wraps
	// it once (no stacking) and keeps mirroring events.
	await pi.emit("session_start", { type: "session_start", reason: "reload" }, ctx);
	await daemon.waitForConnection(2);
	await daemon.waitForFrameType("snapshot", { connection: 1 });
	await daemon.waitForFrameType("state", { connection: 1 });
	assert.notEqual(ctx.ui.notify, ctx.fakeUi.originalNotify);

	const before = daemon.recorded.length;
	ctx.ui.notify("after reload", "info");
	await waitFor(() => daemon.recorded.slice(before).some((entry) => entry.frame.type === "notice"));
	const notices = daemon.recorded
		.slice(before)
		.filter((entry) => entry.frame.type === "notice" && entry.frame.message === "after reload");
	assert.equal(notices.length, 1, "one wrapper, one notice");
	assert.deepEqual(notices[0]?.frame, {
		type: "notice",
		sessionId: "sess-index-1",
		level: "info",
		message: "after reload",
	});
});

test("get_commands maps pi.getCommands() and reports failures", async (t) => {
	const { daemon, pi } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("state");

	const sourceInfo = { path: "/x", source: "x", scope: "user", origin: "top-level" };
	pi.commandsResult = [
		{ name: "pi-web", description: "pi-web bridge: [status|reconnect|logs]", source: "extension", sourceInfo },
		{ name: "review", source: "prompt", sourceInfo },
		{ name: "skill:commit", description: "commit helper", source: "skill", sourceInfo },
		{ name: "", description: "empty name dropped", source: "extension", sourceInfo },
		{ description: "nameless dropped", source: "extension" },
		"junk",
		{ name: "weird-source", source: "builtin" },
	];

	const ok = await sendCommand(daemon, { type: "get_commands", id: "cmd-1", sessionId: "sess-index-1" });
	assert.deepEqual(ok, {
		type: "result",
		id: "cmd-1",
		command: "get_commands",
		ok: true,
		data: {
			commands: [
				{ name: "pi-web", description: "pi-web bridge: [status|reconnect|logs]", source: "extension" },
				{ name: "review", source: "prompt" },
				{ name: "skill:commit", description: "commit helper", source: "skill" },
				{ name: "weird-source", source: "extension" },
			],
		},
	});
	assert.equal(pi.getCommandsCalls, 1);

	pi.commandsError = new Error("registry unavailable");
	const failed = await sendCommand(daemon, { type: "get_commands", id: "cmd-2", sessionId: "sess-index-1" });
	assert.deepEqual(failed, { type: "result", id: "cmd-2", command: "get_commands", ok: false, error: "list_commands_failed" });

	pi.commandsError = null;
	pi.commandsResult = "not-an-array";
	const empty = await sendCommand(daemon, { type: "get_commands", id: "cmd-3", sessionId: "sess-index-1" });
	assert.deepEqual(empty, { type: "result", id: "cmd-3", command: "get_commands", ok: true, data: { commands: [] } });

	// hosts without pi.getCommands() (older pi) report an empty list
	delete (pi as unknown as { getCommands?: unknown }).getCommands;
	const missing = await sendCommand(daemon, { type: "get_commands", id: "cmd-4", sessionId: "sess-index-1" });
	assert.deepEqual(missing, { type: "result", id: "cmd-4", command: "get_commands", ok: true, data: { commands: [] } });

	// stale session ids are rejected before dispatch
	const mismatch = await sendCommand(daemon, { type: "get_commands", id: "cmd-5", sessionId: "other-session" });
	assert.deepEqual(mismatch, {
		type: "result",
		id: "cmd-5",
		command: "get_commands",
		ok: false,
		error: "session_mismatch",
	});
});
