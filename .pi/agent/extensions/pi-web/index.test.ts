import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import extension from "./index.ts";
import { HANDOFF_SYMBOL } from "./handoff.ts";
import { QUEUE_GRACE_MS } from "./queue.ts";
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
	/** Test hook: dispatch `/command args` through `registerCommand` handlers on sendUserMessage. */
	autoDispatchCommands: boolean;
	commandCtx: FakeCtx | null;
	/** `pi.events` stub: records every emit and dispatches to `on` subscribers. */
	events: {
		emitted: { channel: string; data: unknown }[];
		on(channel: string, handler: (data: unknown) => void): () => void;
		emit(channel: string, data: unknown): void;
	};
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
	const eventHandlers = new Map<string, Array<(data: unknown) => void>>();
	const events = {
		emitted: [] as { channel: string; data: unknown }[],
		on(channel: string, handler: (data: unknown) => void) {
			const list = eventHandlers.get(channel) ?? [];
			list.push(handler);
			eventHandlers.set(channel, list);
			return () => {
				const current = eventHandlers.get(channel);
				if (!current) return;
				const index = current.indexOf(handler);
				if (index >= 0) current.splice(index, 1);
			};
		},
		emit(channel: string, data: unknown) {
			events.emitted.push({ channel, data });
			for (const handler of [...(eventHandlers.get(channel) ?? [])]) handler(data);
		},
	};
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
		autoDispatchCommands: false,
		commandCtx: null,
		events,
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
			if (!pi.autoDispatchCommands || !pi.commandCtx) return;
			if (options?.expandPromptTemplates !== true) return;
			if (typeof content !== "string" || !content.startsWith("/")) return;
			const space = content.indexOf(" ");
			const name = space === -1 ? content.slice(1) : content.slice(1, space);
			const args = space === -1 ? "" : content.slice(space + 1);
			const def = commands.get(name);
			if (!def) return;
			void Promise.resolve(def.handler(args, pi.commandCtx)).catch(() => {});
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
	shutdownCalls: number;
	switchSessionCalls: string[];
	/** What `ctx.switchSession(file)` does (default: `{ cancelled: false }`). */
	switchSessionBehavior: (file: string) => Promise<{ cancelled: boolean }>;
	isIdle(): boolean;
	abort(): void;
	compact(options: any): void;
	getContextUsage(): { tokens: number | null; contextWindow: number; percent: number | null } | undefined;
	newSession(): Promise<{ cancelled: boolean }>;
	reload(): Promise<void>;
	shutdown(): void;
	switchSession(file: string): Promise<{ cancelled: boolean }>;
	/** pi's `ctx.hasPendingMessages()`: true while any steer/follow-up message is queued. */
	pendingMessages: boolean;
	hasPendingMessages: () => boolean;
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
		shutdownCalls: 0,
		switchSessionCalls: [],
		switchSessionBehavior: async () => ({ cancelled: false }),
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
		shutdown() {
			ctx.shutdownCalls += 1;
		},
		async switchSession(file: string) {
			ctx.switchSessionCalls.push(file);
			return ctx.switchSessionBehavior(file);
		},
		pendingMessages: false,
		hasPendingMessages: () => ctx.pendingMessages,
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

test("session_start connects, sends hello + snapshot, sets footer status and leaves ctx.ui untouched", async (t) => {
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
		compaction: null,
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

	// ctx.ui is never wrapped: dialogs/surfaces stay owned by pi/terminal
	assert.equal(ctx.ui.confirm, ctx.fakeUi.originalConfirm);
	assert.equal(ctx.ui.select, ctx.fakeUi.originalSelect);
	assert.equal(ctx.ui.input, ctx.fakeUi.originalInput);
	assert.equal(ctx.ui.editor, ctx.fakeUi.originalEditor);
	assert.equal(ctx.ui.notify, ctx.fakeUi.originalNotify);
	assert.equal(ctx.ui.setStatus, ctx.fakeUi.originalSetStatus);
	assert.equal(ctx.ui.setWidget, ctx.fakeUi.originalSetWidget);
	assert.equal("ui" in snapshot, false);
});

test("manual compaction is mirrored as busy + reason, then idle with the compaction entry", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	ctx.idle = false;
	await pi.emit(
		"session_before_compact",
		{ type: "session_before_compact", reason: "manual", customInstructions: undefined, willRetry: false },
		ctx,
	);
	const startState = await daemon.waitForRecorded(
		(frame) => frame.type === "state" && (frame.compaction as { reason?: string } | null)?.reason === "manual",
	);
	assert.equal(startState.state, "busy");
	assert.deepEqual(startState.compaction, { reason: "manual" });

	ctx.branch = [{ type: "compaction", id: "c1", parentId: null, timestamp: "2025-01-01T00:00:00.000Z", summary: "s", tokensBefore: 1000 }];
	ctx.leafId = "c1";
	ctx.idle = true;
	await pi.emit(
		"session_compact",
		{ type: "session_compact", compactionEntry: { id: "c1" }, fromExtension: false, reason: "manual", willRetry: false },
		ctx,
	);
	const snap = await daemon.waitForRecorded(
		(frame) => frame.type === "snapshot" && Array.isArray(frame.entries) && frame.entries.some((e: any) => e.type === "compaction"),
	);
	assert.equal(snap.state, "idle");
	assert.equal(snap.compaction, null);
	assert.deepEqual((snap.entries as unknown[]).map((e: any) => e.type), ["compaction"]);
	const endState = await daemon.waitForRecorded((frame) => frame.type === "state" && frame.compaction === null && frame.state === "idle");
	assert.equal(endState.compaction, null);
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

	// compact starts asynchronously and acks immediately
	result = await sendCommand(daemon, {
		type: "compact",
		id: "c-compact1",
		sessionId: "sess-index-1",
		customInstructions: "keep tests",
	});
	assert.deepEqual(result, {
		type: "result",
		id: "c-compact1",
		command: "compact",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});
	assert.equal(ctx.compactCalls.at(-1)?.customInstructions, "keep tests");
	ctx.compactBehavior = (options) => options.onError?.(new Error("summary failed"));
	result = await sendCommand(daemon, { type: "compact", id: "c-compact2", sessionId: "sess-index-1" });
	assert.equal(result.ok, true);
	ctx.compactBehavior = (options) => options.onComplete?.({});
	result = await sendCommand(daemon, { type: "compact", id: "c-compact3", sessionId: "sess-index-1", customInstructions: 5 });
	assert.equal(result.error, "invalid_request");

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
	result = await sendCommand(daemon, { type: "quit", id: "c-quit", sessionId: "sess-index-1" });
	assert.deepEqual(result, {
		type: "result",
		id: "c-quit",
		command: "quit",
		ok: true,
		data: { disposition: "dispatched_unconfirmed" },
	});
	assert.deepEqual(pi.userMessages.at(-1), { content: "/pi-web-internal-quit", options: { expandPromptTemplates: true } });

	// removed ui_prompt_result is an unknown command, as is anything else
	result = await sendCommand(daemon, { type: "ui_prompt_result", id: "c-ui", sessionId: "sess-index-1" });
	assert.equal(result.error, "unknown_command");
	result = await sendCommand(daemon, { type: "wat", id: "c-unknown", sessionId: "sess-index-1" });
	assert.equal(result.error, "unknown_command");
	result = await sendCommand(daemon, { type: "prompt", id: "c-stale", sessionId: "old-session", text: "stale" });
	assert.equal(result.error, "session_mismatch");

	// hidden commands are registered and call the command-context methods
	assert.ok(pi.commands.has("pi-web-internal-new"));
	assert.ok(pi.commands.has("pi-web-internal-reload"));
	assert.ok(pi.commands.has("pi-web-internal-quit"));
	await pi.runCommand("pi-web-internal-new", "", ctx);
	assert.equal(ctx.newSessionCalls, 1);
	await pi.runCommand("pi-web-internal-reload", "", ctx);
	assert.equal(ctx.reloadCalls, 1);
	// /pi-web-internal-quit shuts pi down (POST /api/sessions/:id/stop on a live session)
	await pi.runCommand("pi-web-internal-quit", "", ctx);
	assert.equal(ctx.shutdownCalls, 1);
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

test("disabled config: no connection, no status, ctx.ui untouched", async (t) => {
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

test("session_shutdown cleans up, stores handoff for session replacement, and the next instance sends it once", async (t) => {
	const daemon = createFakeDaemon();
	await daemon.listen();
	t.after(async () => {
		await daemon.close().catch(() => {});
		daemon.cleanup();
	});
	const agentDir = setupEnv(t, daemon);

	// First instance
	const pi1 = createFakePi();
	extension(pi1 as unknown as ExtensionAPI);
	const ctx1 = createFakeCtx();
	await pi1.emit("session_start", { type: "session_start", reason: "startup" }, ctx1);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	assert.equal(ctx1.ui.confirm, ctx1.fakeUi.originalConfirm);

	await pi1.emit("session_shutdown", { type: "session_shutdown", reason: "new" }, ctx1);

	// Socket closed, footer cleared, ctx.ui remains untouched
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

test("hello echoes PI_WEB_LAUNCH_TOKEN when the daemon launched this pi (CLI launcher)", async (t) => {
	const previous = process.env.PI_WEB_LAUNCH_TOKEN;
	process.env.PI_WEB_LAUNCH_TOKEN = "  launch-token-42  ";
	t.after(() => {
		if (previous === undefined) delete process.env.PI_WEB_LAUNCH_TOKEN;
		else process.env.PI_WEB_LAUNCH_TOKEN = previous;
	});
	const { daemon } = await startHarness(t);
	await daemon.waitForConnection(1);
	const hello = await daemon.waitForFrameType("hello");
	assert.equal(hello.launchToken, "launch-token-42");
});

test("switch_session: dispatches the hidden command, calls ctx.switchSession(file) and reports structured errors", async (t) => {
	const dir = tempDir(t, "pi-web-switch-");
	const sessionFile = join(dir, "target.jsonl");
	writeFileSync(sessionFile, `${JSON.stringify({ type: "session", version: 3, id: "target", timestamp: "2025-01-01T00:00:00.000Z", cwd: "/work" })}\n`);

	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	// let the fake pi's sendUserMessage run the registered hidden command handler
	pi.autoDispatchCommands = true;
	pi.commandCtx = ctx;

	// happy path: the handler runs ctx.switchSession(file) and the bridge acks `switching`
	const ok = await sendCommand(daemon, { type: "switch_session", id: "sw-ok", sessionId: "sess-index-1", file: ` ${sessionFile} ` });
	assert.deepEqual(ok, {
		type: "result",
		id: "sw-ok",
		command: "switch_session",
		ok: true,
		data: { disposition: "switching" },
	});
	assert.deepEqual(ctx.switchSessionCalls, [sessionFile], "the trimmed file path reaches ctx.switchSession");
	assert.equal(pi.userMessages.at(-1)?.content, `/pi-web-internal-switch-session ${sessionFile}`);
	assert.deepEqual(pi.userMessages.at(-1)?.options, { expandPromptTemplates: true });
	assert.equal(pi.commands.has("pi-web-internal-switch-session"), true, "the hidden command is registered");

	// the file does not exist → not_found with a message
	const missing = await sendCommand(daemon, {
		type: "switch_session",
		id: "sw-missing",
		sessionId: "sess-index-1",
		file: join(dir, "nope.jsonl"),
	});
	assert.equal(missing.ok, false);
	assert.equal(missing.error, "not_found");
	assert.match(String((missing.data as Record<string, unknown> | undefined)?.message), /session file not found/);
	assert.equal(ctx.switchSessionCalls.length, 1, "a missing file never reaches ctx.switchSession");

	// ctx.switchSession throws (busy / broken session) → switch_failed with the message
	ctx.switchSessionBehavior = async () => {
		throw new Error("ctx is busy");
	};
	const threw = await sendCommand(daemon, { type: "switch_session", id: "sw-threw", sessionId: "sess-index-1", file: sessionFile });
	assert.equal(threw.ok, false);
	assert.equal(threw.error, "switch_failed");
	assert.match(String((threw.data as Record<string, unknown> | undefined)?.message), /ctx is busy/);
	assert.match(ctx.notices.at(-1)?.message ?? "", /pi-web: switch session failed: ctx is busy/);

	// a vetoed switch (`{ cancelled: true }`) is reported as cancelled
	ctx.switchSessionBehavior = async () => ({ cancelled: true });
	const cancelled = await sendCommand(daemon, { type: "switch_session", id: "sw-cancelled", sessionId: "sess-index-1", file: sessionFile });
	assert.equal(cancelled.ok, false);
	assert.equal(cancelled.error, "cancelled");

	// the hidden command itself rejects a missing argument
	ctx.switchSessionBehavior = async () => ({ cancelled: false });
	await pi.runCommand("pi-web-internal-switch-session", "   ", ctx);
	assert.equal(ctx.switchSessionCalls.length, 3, "only the two real files reached ctx.switchSession");
	assert.match(ctx.notices.at(-1)?.message ?? "", /missing session file/);
});

// ---------------------------------------------------------------------------
// Pending-queue mirror (pi exposes no `queue_update` to extensions)
// ---------------------------------------------------------------------------

function queueFrames(daemon: FakeDaemon, connectionIndex = 0): Record<string, unknown>[] {
	return framesOn(daemon, connectionIndex).filter((frame) => frame.type === "queue");
}

test("queued input (steer/followUp) is mirrored as a `queue` frame; idle input is never queued", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	// The `input` handler must never change how pi delivers the message.
	const handlers = pi.handlers.get("input") ?? [];
	assert.equal(handlers.length, 1, "exactly one input handler is registered");
	const idleResult = await handlers[0]({ type: "input", text: "straight through", source: "interactive" }, ctx);
	assert.deepEqual(idleResult, { action: "continue" });
	assert.equal(queueFrames(daemon).length, 0, "an idle send (no streamingBehavior) is not queued");

	await pi.emit("input", { type: "input", text: "first steer", source: "interactive", streamingBehavior: "steer" }, ctx);
	const first = await daemon.waitForRecorded((frame) => frame.type === "queue");
	assert.deepEqual(first, {
		type: "queue",
		sessionId: "sess-index-1",
		steering: ["first steer"],
		followUp: [],
	});

	await pi.emit("input", { type: "input", text: "later", source: "rpc", streamingBehavior: "followUp" }, ctx);
	await waitFor(() => queueFrames(daemon).length === 2);
	assert.deepEqual(queueFrames(daemon).at(-1), {
		type: "queue",
		sessionId: "sess-index-1",
		steering: ["first steer"],
		followUp: ["later"],
	});

	// Image-only input has no text: the mirror shows a placeholder instead.
	await pi.emit(
		"input",
		{ type: "input", text: "", images: [{ type: "image", data: "AA", mimeType: "image/png" }], source: "interactive", streamingBehavior: "steer" },
		ctx,
	);
	await waitFor(() => queueFrames(daemon).length === 3);
	assert.deepEqual(queueFrames(daemon).at(-1), {
		type: "queue",
		sessionId: "sess-index-1",
		steering: ["first steer", "[1 image]"],
		followUp: ["later"],
	});

	// An idle send right after all that changes nothing.
	const continueResult = await handlers[0]({ type: "input", text: "another direct send", source: "interactive" }, ctx);
	assert.deepEqual(continueResult, { action: "continue" });
	await delay(20);
	assert.equal(queueFrames(daemon).length, 3);
});

test("message_start of a user message dequeues it (steering first, then follow-up)", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	// pi still reports pending work: the dequeue must come from message_start, not from the probe.
	ctx.pendingMessages = true;

	await pi.emit("input", { type: "input", text: "steer one", source: "interactive", streamingBehavior: "steer" }, ctx);
	await pi.emit("input", { type: "input", text: "steer two", source: "interactive", streamingBehavior: "steer" }, ctx);
	await pi.emit("input", { type: "input", text: "after the turn", source: "interactive", streamingBehavior: "followUp" }, ctx);
	await waitFor(() => queueFrames(daemon).length === 3);

	// The assistant message that was streaming ends: no queue change.
	await pi.emit("message_start", { type: "message_start", message: { role: "assistant", content: [] } }, ctx);
	await delay(20);
	assert.equal(queueFrames(daemon).length, 3);

	// "steer one" is delivered → it leaves the queue (earliest steering match).
	await pi.emit("message_start", { type: "message_start", message: { role: "user", content: "steer one" } }, ctx);
	await waitFor(() => queueFrames(daemon).length === 4);
	assert.deepEqual(queueFrames(daemon).at(-1), {
		type: "queue",
		sessionId: "sess-index-1",
		steering: ["steer two"],
		followUp: ["after the turn"],
	});

	// The follow-up message is delivered (content as blocks, as pi stores text+images).
	await pi.emit(
		"message_start",
		{ type: "message_start", message: { role: "user", content: [{ type: "text", text: "after the turn" }] } },
		ctx,
	);
	await waitFor(() => queueFrames(daemon).length === 5);
	assert.deepEqual(queueFrames(daemon).at(-1), {
		type: "queue",
		sessionId: "sess-index-1",
		steering: ["steer two"],
		followUp: [],
	});
});

test("hasPendingMessages() === false clears the mirror once the grace window has passed", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	ctx.pendingMessages = true;

	await pi.emit("input", { type: "input", text: "ghost", source: "interactive", streamingBehavior: "steer" }, ctx);
	await waitFor(() => queueFrames(daemon).length === 1);

	// Inside the grace window an empty probe must NOT clear: pi has not queued it yet.
	ctx.pendingMessages = false;
	await pi.emit("turn_end", { type: "turn_end" }, ctx);
	await delay(20);
	assert.equal(queueFrames(daemon).length, 1, "the grace window protects a freshly recorded enqueue");

	// After the grace window the probe wins: the mirror clears (Esc / clearQueue).
	await delay(QUEUE_GRACE_MS + 50);
	await pi.emit("turn_end", { type: "turn_end" }, ctx);
	await waitFor(() => queueFrames(daemon).length === 2);
	assert.deepEqual(queueFrames(daemon).at(-1), {
		type: "queue",
		sessionId: "sess-index-1",
		steering: [],
		followUp: [],
	});
});

test("snapshot frames carry the queue mirror and reconnect restores it", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	const connection = await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");
	ctx.pendingMessages = true;

	await pi.emit("input", { type: "input", text: "steer me", source: "interactive", streamingBehavior: "steer" }, ctx);
	await waitFor(() => queueFrames(daemon).length === 1);

	// get_snapshot → a fresh snapshot carrying the mirror.
	await sendCommand(daemon, { type: "get_snapshot", id: "snap-1", sessionId: "sess-index-1" });
	const snapshot = await daemon.waitForRecorded(
		(frame) => frame.type === "snapshot" && frame.reason === "request",
	);
	assert.deepEqual(snapshot.queue, { steering: ["steer me"], followUp: [] });

	// Reconnect: the hello snapshot repeats the queue (the socket dropped, pi did not).
	daemon.closeConnection(connection.index);
	const second = await daemon.waitForConnection(2);
	await waitFor(() => framesOn(daemon, second.index).some((frame) => frame.type === "snapshot"));
	const reconnected = framesOn(daemon, second.index).find((frame) => frame.type === "snapshot");
	assert.deepEqual(reconnected?.queue, { steering: ["steer me"], followUp: [] });
});

test("session_start resets the queue mirror", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	await pi.emit("input", { type: "input", text: "old session steer", source: "interactive", streamingBehavior: "steer" }, ctx);
	await waitFor(() => queueFrames(daemon).length === 1);

	await pi.emit("session_start", { type: "session_start", reason: "startup" }, ctx);
	const second = await daemon.waitForConnection(2);
	await waitFor(() => framesOn(daemon, second.index).some((frame) => frame.type === "snapshot"));
	const snapshot = framesOn(daemon, second.index).find((frame) => frame.type === "snapshot");
	assert.deepEqual(snapshot?.queue, { steering: [], followUp: [] });
});

function webFocusEmissions(pi: FakePi): unknown[] {
	return pi.events.emitted.filter((entry) => entry.channel === "pi-focus:web").map((entry) => entry.data);
}

test("daemon web_focus notifications are forwarded to pi-focus on pi-focus:web", async (t) => {
	const { daemon, pi } = await startHarness(t);
	await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	// A notification: no `id`, and no `result` comes back.
	daemon.send({ type: "web_focus", sessionId: "sess-index-1", focused: true });
	await waitFor(() => webFocusEmissions(pi).length === 1);
	assert.deepEqual(webFocusEmissions(pi), [{ focused: true, sessionId: "sess-index-1" }]);
	assert.equal(daemon.recorded.some((entry) => entry.frame.type === "result"), false);

	daemon.send({ type: "web_focus", sessionId: "sess-index-1", focused: false });
	await waitFor(() => webFocusEmissions(pi).length === 2);
	assert.deepEqual(webFocusEmissions(pi)[1], { focused: false, sessionId: "sess-index-1" });

	// Evidence addressed to another session, and malformed frames, stay silent.
	daemon.send({ type: "web_focus", sessionId: "another-session", focused: true });
	daemon.send({ type: "web_focus", sessionId: "sess-index-1", focused: "yes" });
	await delay(80);
	assert.equal(webFocusEmissions(pi).length, 2);
	assert.equal(daemon.recorded.some((entry) => entry.frame.type === "result"), false);
});

test("web_focus notifications are not forwarded after session_shutdown", async (t) => {
	const { daemon, pi, ctx } = await startHarness(t);
	const connection = await daemon.waitForConnection(1);
	await daemon.waitForFrameType("snapshot");

	daemon.send({ type: "web_focus", sessionId: "sess-index-1", focused: true });
	await waitFor(() => webFocusEmissions(pi).length === 1);

	await pi.emit("session_shutdown", { type: "session_shutdown", reason: "quit" }, ctx);
	await waitFor(() => connection.closed);
	daemon.send({ type: "web_focus", sessionId: "sess-index-1", focused: false });
	await delay(80);
	assert.deepEqual(webFocusEmissions(pi), [{ focused: true, sessionId: "sess-index-1" }]);
});
