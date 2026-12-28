/**
 * Daemon-owned pi session: a `pi --mode rpc` child process driven over JSONL
 * (docs/rpc.md, rpc-commands.md, json.md, rpc-extension-ui.md).
 *
 * Responsibilities:
 * - spawn `pi --mode rpc [--session <abs>]` with `PI_WEB_DISABLE=1`
 * - initialize state via `get_state` / `get_entries` / `get_available_models` /
 *   `get_session_stats`
 * - normalize RPC session events into the pi-web wire event shapes
 *   (`message_delta`, `message_end`, `tool_*`, `state`, `ui_prompt`,
 *   `ui_prompt_settled`)
 * - translate wire commands (`prompt`, `abort`, `set_model`, `set_thinking`,
 *   `compact`, `get_snapshot`, `get_models`, `new_session`, `ui_prompt_result`,
 *   `ping`) into RPC commands / `extension_ui_response`
 * - graceful shutdown: close stdin, SIGTERM after 3s, SIGKILL after 5s
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { formatError, type LoggerLike } from "./log.ts";
import { reconstructBranch } from "./history.ts";
import {
	DEFAULT_UI_PROMPT_TIMEOUT_MS,
	UI_PROMPT_KINDS,
	boundToolPartial,
	isDeliverAs,
	isRecord,
	isThinkingLevel,
	sanitizeCommands,
	sanitizeModels,
	sanitizeModel,
	sanitizeNoticeLevel,
	sanitizeUiPlacement,
	type CommandResult,
	type ContextUsage,
	type ModelRef,
	type UiPromptKind,
	type UiPromptOutcome,
	type UiPromptRequest,
	type WireEvent,
} from "./wire.ts";

export interface RpcResponse {
	success: boolean;
	data?: unknown;
	error?: string;
}

export interface RpcExitInfo {
	code: number | null;
	signal: string | null;
	error?: string;
	expected: boolean;
}

export type EntriesReason = "init" | "refresh" | "snapshot";

export interface RpcSessionOptions {
	cwd: string;
	sessionFile?: string | null;
	piBin: string;
	env?: NodeJS.ProcessEnv;
	log: LoggerLike;
	now?: () => number;
	initTimeoutMs?: number;
	requestTimeoutMs?: number;
	/** Shutdown escalation delays (defaults: 3s SIGTERM, 5s SIGKILL, 6s give up). */
	stopGraceMs?: number;
	stopKillMs?: number;
	stopForceMs?: number;
}

interface PendingRequest {
	resolve: (response: RpcResponse) => void;
	timer: ReturnType<typeof setTimeout>;
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const ENTRIES_TIMEOUT_MS = 15_000;

export class RpcSession {
	// Identity / metadata (kept in sync with RPC responses and events)
	id = "";
	readonly cwd: string;
	sessionFile: string | null;
	sessionName: string | null = null;
	model: ModelRef | null = null;
	thinkingLevel: string | null = null;
	contextUsage: ContextUsage | null = null;
	state: "idle" | "busy" = "idle";
	messageCount = 0;
	/** Raw append-order entries from `get_entries`. */
	entries: unknown[] = [];
	leafId: string | null = null;
	/** Active branch (root → leaf). */
	branchEntries: unknown[] = [];
	models: ModelRef[] = [];
	pendingUiPrompts = new Map<string, UiPromptRequest>();
	createdAt: string;
	updatedAt: string;
	pid: number | null = null;
	exited = false;

	// Hooks wired by the session registry
	onEvent: ((event: WireEvent) => void) | null = null;
	onEntries: ((entries: unknown[], leafId: string | null, reason: EntriesReason) => void) | null = null;
	onSessionIdChange: ((oldId: string, newId: string) => void) | null = null;
	onExit: ((info: RpcExitInfo) => void) | null = null;

	private readonly options: RpcSessionOptions;
	private readonly log: LoggerLike;
	private readonly now: () => number;
	private readonly requestTimeoutMs: number;
	private child: ChildProcessWithoutNullStreams | null = null;
	private stdin: NodeJS.WritableStream | null = null;
	private stdout: NodeJS.ReadableStream | null = null;
	private stderrTail: string[] = [];
	private lineBuffer = "";
	private stderrBuffer = "";
	private requestSeq = 0;
	private readonly pending = new Map<string, PendingRequest>();
	private readonly uiTimers = new Map<string, ReturnType<typeof setTimeout>>();
	private currentAssistantTs: number | null = null;
	private eventCounter = 0;
	private initialized = false;
	private stopping = false;
	private closed = false;
	private stopPromise: Promise<void> | null = null;
	private exitWaiters: Array<() => void> = [];
	private stopTimers: Array<ReturnType<typeof setTimeout>> = [];
	private entriesDirty = false;
	private entriesDirtyReason: EntriesReason = "refresh";
	private entriesInFlight = false;
	private entriesChain: Promise<void> = Promise.resolve();

	constructor(options: RpcSessionOptions) {
		this.options = options;
		this.log = options.log;
		this.now = options.now ?? Date.now;
		this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
		this.cwd = options.cwd;
		this.sessionFile = options.sessionFile ?? null;
		const nowIso = new Date(this.now()).toISOString();
		this.createdAt = nowIso;
		this.updatedAt = nowIso;
	}

	get running(): boolean {
		return this.child !== null && !this.exited;
	}

	// -----------------------------------------------------------------------
	// Lifecycle
	// -----------------------------------------------------------------------

	async start(): Promise<void> {
		if (this.child) return;
		this.spawnChild();
		await this.initialize();
	}

	private spawnChild(): void {
		const args = ["--mode", "rpc"];
		if (this.sessionFile) args.push("--session", this.sessionFile);
		const env: NodeJS.ProcessEnv = { ...process.env, ...(this.options.env ?? {}), PI_WEB_DISABLE: "1" };
		this.child = spawn(this.options.piBin, args, {
			cwd: this.cwd,
			env,
			stdio: ["pipe", "pipe", "pipe"],
		});
		this.pid = this.child.pid ?? null;
		this.stdin = this.child.stdin;
		this.stdout = this.child.stdout;

		this.child.stdin.on("error", (error) => this.log.debug("rpc stdin error", formatError(error)));
		this.child.stdout.on("error", (error) => this.log.debug("rpc stdout error", formatError(error)));
		this.child.stderr.on("error", (error) => this.log.debug("rpc stderr error", formatError(error)));

		// LF-only framing (never readline: it splits on U+2028/U+2029).
		this.child.stdout.setEncoding("utf8");
		this.child.stdout.on("data", (chunk: string) => {
			if (this.exited) return;
			this.lineBuffer += chunk;
			let nl = this.lineBuffer.indexOf("\n");
			while (nl !== -1) {
				let line = this.lineBuffer.slice(0, nl);
				this.lineBuffer = this.lineBuffer.slice(nl + 1);
				if (line.endsWith("\r")) line = line.slice(0, -1);
				if (line.trim().length > 0) this.handleLine(line);
				nl = this.lineBuffer.indexOf("\n");
			}
		});
		this.child.stdout.on("end", () => {
			if (this.lineBuffer.trim().length > 0) this.handleLine(this.lineBuffer);
			this.lineBuffer = "";
		});

		this.child.stderr.setEncoding("utf8");
		this.child.stderr.on("data", (chunk: string) => {
			this.stderrBuffer += chunk;
			let nl = this.stderrBuffer.indexOf("\n");
			while (nl !== -1) {
				const line = this.stderrBuffer.slice(0, nl).trim();
				this.stderrBuffer = this.stderrBuffer.slice(nl + 1);
				if (line.length > 0) {
					this.stderrTail.push(line);
					if (this.stderrTail.length > 20) this.stderrTail.shift();
					this.log.debug("pi rpc stderr", line);
				}
				nl = this.stderrBuffer.indexOf("\n");
			}
		});

		this.child.on("error", (error) => {
			this.handleChildGone(null, null, formatError(error));
		});
		this.child.on("exit", (code, signal) => {
			this.handleChildGone(code, signal);
		});
	}

	private async initialize(): Promise<void> {
		const timeout = this.options.initTimeoutMs ?? 15_000;
		const stateRes = await this.request({ type: "get_state" }, timeout);
		if (!stateRes.success) {
			const error = stateRes.error ?? "get_state_failed";
			return Promise.reject(new Error(`pi rpc init failed: ${error}`));
		}
		if (!isRecord(stateRes.data)) return Promise.reject(new Error("pi rpc get_state returned no data"));
		this.applyState(stateRes.data);
		if (!this.id) return Promise.reject(new Error("pi rpc did not report a session id"));
		const [entriesRes, modelsRes, statsRes] = await Promise.all([
			this.request({ type: "get_entries" }, timeout),
			this.request({ type: "get_available_models" }, timeout),
			this.request({ type: "get_session_stats" }, timeout),
		]);
		if (entriesRes.success) this.applyEntries(entriesRes.data, "init");
		else this.log.debug("rpc get_entries failed during init", entriesRes.error);
		if (modelsRes.success && isRecord(modelsRes.data)) this.models = sanitizeModels(modelsRes.data.models);
		if (statsRes.success) this.applyStats(statsRes.data);
		this.initialized = true;
		this.updatedAt = new Date(this.now()).toISOString();
	}

	/** Graceful stop: close stdin, SIGTERM after 3s, SIGKILL after 5s. */
	stop(): Promise<void> {
		if (!this.child || this.exited) {
			this.closed = true;
			return Promise.resolve();
		}
		if (this.stopPromise) return this.stopPromise;
		this.stopping = true;
		this.stopPromise = new Promise<void>((resolvePromise) => {
			this.exitWaiters.push(resolvePromise);
			try {
				this.child?.stdin.end();
			} catch {
				// ignore
			}
			const t1 = setTimeout(() => {
				try {
					this.child?.kill("SIGTERM");
				} catch {
					// ignore
				}
			}, this.options.stopGraceMs ?? 3000);
			const t2 = setTimeout(() => {
				try {
					this.child?.kill("SIGKILL");
				} catch {
					// ignore
				}
			}, this.options.stopKillMs ?? 5000);
			const t3 = setTimeout(() => {
				this.resolveExitWaiters();
			}, this.options.stopForceMs ?? 6000);
			for (const timer of [t1, t2, t3]) timer.unref?.();
			this.stopTimers.push(t1, t2, t3);
		});
		return this.stopPromise;
	}

	private resolveExitWaiters(): void {
		for (const timer of this.stopTimers) clearTimeout(timer);
		this.stopTimers = [];
		const waiters = this.exitWaiters;
		this.exitWaiters = [];
		for (const resolvePromise of waiters) resolvePromise();
	}

	private handleChildGone(code: number | null, signal: NodeJS.Signals | null, error?: string): void {
		if (this.exited) return;
		this.exited = true;
		this.closed = true;
		for (const [id, pending] of this.pending) {
			clearTimeout(pending.timer);
			this.pending.delete(id);
			pending.resolve({ success: false, error: "exited" });
		}
		for (const timer of this.uiTimers.values()) clearTimeout(timer);
		this.uiTimers.clear();
		this.pendingUiPrompts.clear();
		this.resolveExitWaiters();
		const info: RpcExitInfo = { code, signal, expected: this.stopping, ...(error ? { error } : {}) };
		if (!error && !this.stopping) {
			const tail = this.stderrTail.join(" | ");
			info.error = `pi rpc exited (code ${code ?? "null"}, signal ${signal ?? "none"})${tail ? `: ${tail}` : ""}`;
		}
		try {
			this.onExit?.(info);
		} catch (handlerError) {
			this.log.error("rpc onExit handler failed", formatError(handlerError));
		}
	}

	// -----------------------------------------------------------------------
	// Transport
	// -----------------------------------------------------------------------

	private write(record: Record<string, unknown>): boolean {
		const stdin = this.stdin;
		if (!stdin || this.exited || this.closed) return false;
		try {
			stdin.write(`${JSON.stringify(record)}\n`);
			return true;
		} catch (error) {
			this.log.debug("rpc stdin write failed", formatError(error));
			return false;
		}
	}

	/** Sends one RPC command and correlates the `response` by id. */
	request(command: Record<string, unknown>, timeoutMs: number = this.requestTimeoutMs): Promise<RpcResponse> {
		if (!this.child || this.exited) return Promise.resolve({ success: false, error: "not_running" });
		const id = `r${++this.requestSeq}`;
		return new Promise<RpcResponse>((resolvePromise) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				resolvePromise({ success: false, error: "timeout" });
			}, timeoutMs);
			timer.unref?.();
			this.pending.set(id, { resolve: resolvePromise, timer });
			if (!this.write({ ...command, id })) {
				clearTimeout(timer);
				this.pending.delete(id);
				resolvePromise({ success: false, error: "not_running" });
			}
		});
	}

	private handleLine(line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			this.log.debug("ignoring non-JSON pi rpc stdout line", line.slice(0, 120));
			return;
		}
		if (!isRecord(parsed)) return;
		this.handleRecord(parsed);
	}

	private handleRecord(record: Record<string, unknown>): void {
		const type = record.type;
		if (type === "response") {
			const id = record.id;
			if (typeof id !== "string" || id.length === 0) return;
			const pending = this.pending.get(id);
			if (!pending) return;
			clearTimeout(pending.timer);
			this.pending.delete(id);
			const response: RpcResponse = { success: record.success === true };
			if (record.success !== true) response.error = typeof record.error === "string" ? record.error : "rpc_error";
			if (record.data !== undefined) response.data = record.data;
			pending.resolve(response);
			return;
		}
		if (type === "extension_ui_request") {
			this.handleUiRequest(record);
			return;
		}
		this.eventCounter += 1;
		const event = this.normalizeEvent(record);
		if (event) {
			this.updatedAt = new Date(this.now()).toISOString();
			try {
				this.onEvent?.(event);
			} catch (error) {
				this.log.error("rpc onEvent handler failed", formatError(error));
			}
		}
	}

	// -----------------------------------------------------------------------
	// Event normalization (RPC docs/json.md → PROTOCOL.md wire events)
	// -----------------------------------------------------------------------

	private normalizeEvent(record: Record<string, unknown>): WireEvent | null {
		const type = record.type;
		if (typeof type !== "string") return null;
		switch (type) {
			case "agent_start": {
				this.state = "busy";
				return this.stateEvent();
			}
			case "agent_settled": {
				this.state = "idle";
				void this.refreshStatsQuietly();
				return this.stateEvent();
			}
			case "message_start": {
				const message = record.message;
				if (isRecord(message) && message.role === "assistant" && typeof message.timestamp === "number") {
					this.currentAssistantTs = message.timestamp;
				}
				return null;
			}
			case "message_update": {
				const inner = record.assistantMessageEvent;
				if (!isRecord(inner)) return null;
				if (inner.type !== "text_delta" && inner.type !== "thinking_delta") return null;
				const delta = inner.delta;
				if (typeof delta !== "string") return null;
				return {
					type: "message_delta",
					sessionId: this.id,
					messageTs: this.currentAssistantTs,
					contentIndex: typeof inner.contentIndex === "number" && Number.isFinite(inner.contentIndex) ? Math.max(0, Math.trunc(inner.contentIndex)) : 0,
					kind: inner.type === "thinking_delta" ? "thinking" : "text",
					delta,
				};
			}
			case "message_end": {
				this.currentAssistantTs = null;
				const message = record.message;
				if (isRecord(message) && message.role === "user") {
					this.messageCount += 1;
				} else if (isRecord(message) && message.role !== "system") {
					this.messageCount += 1;
				}
				this.scheduleEntriesRefresh("refresh");
				return { type: "message_end", sessionId: this.id, message };
			}
			case "tool_execution_start": {
				return {
					type: "tool_start",
					sessionId: this.id,
					toolCallId: typeof record.toolCallId === "string" ? record.toolCallId : "",
					toolName: typeof record.toolName === "string" ? record.toolName : "",
					args: record.args,
				};
			}
			case "tool_execution_update": {
				const partial = boundToolPartial(record.partialResult);
				if (partial === undefined) return null;
				return {
					type: "tool_update",
					sessionId: this.id,
					toolCallId: typeof record.toolCallId === "string" ? record.toolCallId : "",
					toolName: typeof record.toolName === "string" ? record.toolName : "",
					partial,
				};
			}
			case "tool_execution_end": {
				return {
					type: "tool_end",
					sessionId: this.id,
					toolCallId: typeof record.toolCallId === "string" ? record.toolCallId : "",
					toolName: typeof record.toolName === "string" ? record.toolName : "",
					isError: record.isError === true,
					...(typeof record.durationMs === "number" ? { durationMs: record.durationMs } : {}),
				};
			}
			case "thinking_level_changed": {
				if (typeof record.level !== "string" || record.level.length === 0) return null;
				const changed = record.level !== this.thinkingLevel;
				this.thinkingLevel = record.level;
				return changed ? this.stateEvent() : null;
			}
			case "session_info_changed": {
				const name = typeof record.name === "string" && record.name.trim().length > 0 ? record.name.trim() : null;
				this.sessionName = name;
				return this.stateEvent();
			}
			case "compaction_end": {
				if (isRecord(record.result)) this.scheduleEntriesRefresh("refresh");
				return null;
			}
			case "entry_appended": {
				this.scheduleEntriesRefresh("refresh");
				return null;
			}
			case "extension_error": {
				this.log.warn("pi rpc extension error", typeof record.error === "string" ? record.error : String(record.error));
				return null;
			}
			default:
				// queue_update, turn_start, turn_end, agent_end, compaction_start,
				// auto_retry_*, summarization_retry_*, bash_execution_update, ...
				return null;
		}
	}

	private stateEvent(): WireEvent {
		return {
			type: "state",
			sessionId: this.id,
			state: this.state,
			model: this.model,
			thinkingLevel: this.thinkingLevel,
			contextUsage: this.contextUsage,
			title: this.sessionName,
			sessionFile: this.sessionFile,
		};
	}

	// -----------------------------------------------------------------------
	// Extension UI records → wire ui_prompt / extension_ui_response
	// -----------------------------------------------------------------------

	private handleUiRequest(record: Record<string, unknown>): void {
		const requestId = record.id;
		const method = record.method;
		if (typeof requestId !== "string" || requestId.length === 0) return;
		if (typeof method !== "string") return;
		if (!(UI_PROMPT_KINDS as readonly string[]).includes(method)) {
			this.handleUiFireAndForget(record, method);
			return;
		}
		const timeoutMs =
			typeof record.timeout === "number" && Number.isFinite(record.timeout) && record.timeout > 0
				? Math.trunc(record.timeout)
				: DEFAULT_UI_PROMPT_TIMEOUT_MS;
		const request: UiPromptRequest = {
			requestId,
			kind: method as UiPromptKind,
			title: typeof record.title === "string" ? record.title : "",
			timeoutMs,
		};
		if (typeof record.message === "string") request.message = record.message;
		if (Array.isArray(record.options)) request.options = record.options.filter((o): o is string => typeof o === "string");
		if (typeof record.placeholder === "string") request.placeholder = record.placeholder;
		if (typeof record.prefill === "string") request.prefill = record.prefill;
		this.pendingUiPrompts.set(requestId, request);
		const timer = setTimeout(() => {
			// pi auto-resolves dialogs on timeout; drop the stale pending prompt.
			if (!this.pendingUiPrompts.has(requestId)) return;
			this.pendingUiPrompts.delete(requestId);
			this.uiTimers.delete(requestId);
			const event: WireEvent = {
				type: "ui_prompt_settled",
				sessionId: this.id,
				requestId,
				outcome: { answered: false, cancelled: true },
				source: "timeout",
			};
			this.onEvent?.(event);
		}, timeoutMs + 1000);
		timer.unref?.();
		this.uiTimers.set(requestId, timer);
		this.updatedAt = new Date(this.now()).toISOString();
		const event: WireEvent = {
			type: "ui_prompt",
			sessionId: this.id,
			requestId,
			kind: request.kind,
			title: request.title,
			...(request.message !== undefined ? { message: request.message } : {}),
			...(request.options !== undefined ? { options: request.options } : {}),
			...(request.placeholder !== undefined ? { placeholder: request.placeholder } : {}),
			...(request.prefill !== undefined ? { prefill: request.prefill } : {}),
			timeoutMs: request.timeoutMs,
		};
		this.onEvent?.(event);
	}

	/**
	 * Fire-and-forget `extension_ui_request` methods (rpc-extension-ui.md) are mapped
	 * to the pi-web UI surface wire events; the registry tracks them per session.
	 */
	private handleUiFireAndForget(record: Record<string, unknown>, method: string): void {
		let event: WireEvent | null = null;
		switch (method) {
			case "notify": {
				const message = record.message;
				if (typeof message !== "string") return;
				event = { type: "notice", sessionId: this.id, level: sanitizeNoticeLevel(record.notifyType), message };
				break;
			}
			case "setStatus": {
				const key = record.statusKey;
				if (typeof key !== "string" || key.length === 0) return;
				const statusText = record.statusText;
				const text = statusText === undefined || statusText === null || statusText === "" ? null : String(statusText);
				event = { type: "status", sessionId: this.id, key, text };
				break;
			}
			case "setWidget": {
				const key = record.widgetKey;
				if (typeof key !== "string" || key.length === 0) return;
				const lines = Array.isArray(record.widgetLines) ? record.widgetLines.map((line) => String(line)) : null;
				event = { type: "widget", sessionId: this.id, key, placement: sanitizeUiPlacement(record.widgetPlacement), lines };
				break;
			}
			case "setTitle": {
				const title = typeof record.title === "string" && record.title.length > 0 ? record.title : null;
				event = { type: "window_title", sessionId: this.id, title };
				break;
			}
			case "set_editor_text": {
				const text = record.text;
				if (typeof text !== "string") return;
				event = { type: "editor_text", sessionId: this.id, text, mode: "set" };
				break;
			}
			default:
				// setHeader/setFooter are no-ops in RPC mode; unknown methods are ignored.
				this.log.debug("ignoring rpc extension_ui_request", method);
				return;
		}
		this.emitEvent(event);
	}

	private emitEvent(event: WireEvent): void {
		this.updatedAt = new Date(this.now()).toISOString();
		try {
			this.onEvent?.(event);
		} catch (error) {
			this.log.error("rpc onEvent handler failed", formatError(error));
		}
	}

	// -----------------------------------------------------------------------
	// State refreshes
	// -----------------------------------------------------------------------

	private applyState(data: Record<string, unknown>): void {
		const rawId = typeof data.sessionId === "string" && data.sessionId.length > 0 ? data.sessionId : this.id;
		if (rawId && rawId !== this.id) {
			const oldId = this.id;
			this.id = rawId;
			if (oldId) {
				try {
					this.onSessionIdChange?.(oldId, rawId);
				} catch (error) {
					this.log.error("rpc onSessionIdChange handler failed", formatError(error));
				}
			}
		}
		if (typeof data.sessionFile === "string" && data.sessionFile.length > 0) this.sessionFile = data.sessionFile;
		this.sessionName = typeof data.sessionName === "string" && data.sessionName.trim().length > 0 ? data.sessionName.trim() : null;
		this.model = sanitizeModel(data.model);
		this.thinkingLevel = typeof data.thinkingLevel === "string" && data.thinkingLevel.length > 0 ? data.thinkingLevel : null;
		this.state = data.isStreaming === true ? "busy" : "idle";
		if (typeof data.messageCount === "number" && Number.isFinite(data.messageCount)) this.messageCount = Math.max(0, Math.trunc(data.messageCount));
		this.updatedAt = new Date(this.now()).toISOString();
	}

	private applyStats(data: unknown): void {
		if (!isRecord(data) || !isRecord(data.contextUsage)) return;
		const cu = data.contextUsage;
		const windowValue = typeof cu.contextWindow === "number" && Number.isFinite(cu.contextWindow) ? cu.contextWindow : 0;
		if (windowValue <= 0 && cu.tokens === null && cu.percent === null) {
			this.contextUsage = null;
			return;
		}
		this.contextUsage = {
			tokens: typeof cu.tokens === "number" && Number.isFinite(cu.tokens) ? cu.tokens : null,
			window: windowValue,
			percent: typeof cu.percent === "number" && Number.isFinite(cu.percent) ? cu.percent : null,
		};
	}

	private applyEntries(data: unknown, reason: EntriesReason): void {
		if (!isRecord(data) || !Array.isArray(data.entries)) return;
		this.entries = data.entries;
		const requestedLeaf = typeof data.leafId === "string" && data.leafId.length > 0 ? data.leafId : null;
		const branch = reconstructBranch(this.entries, requestedLeaf);
		this.branchEntries = branch.entries;
		this.leafId = branch.leafId ?? requestedLeaf;
		this.updatedAt = new Date(this.now()).toISOString();
		try {
			this.onEntries?.(this.branchEntries, this.leafId, reason);
		} catch (error) {
			this.log.error("rpc onEntries handler failed", formatError(error));
		}
	}

	scheduleEntriesRefresh(reason: EntriesReason = "refresh"): void {
		if (this.exited) return;
		if (reason === "snapshot") this.entriesDirtyReason = "snapshot";
		this.entriesDirty = true;
		if (this.entriesInFlight) return;
		this.entriesInFlight = true;
		this.entriesChain = this.entriesChain
			.then(async () => {
				while (this.entriesDirty && !this.exited) {
					this.entriesDirty = false;
					const reasonNow = this.entriesDirtyReason;
					this.entriesDirtyReason = "refresh";
					const res = await this.request({ type: "get_entries" }, ENTRIES_TIMEOUT_MS);
					if (res.success && !this.exited) this.applyEntries(res.data, reasonNow);
				}
				this.entriesInFlight = false;
			})
			.catch((error) => {
				this.entriesInFlight = false;
				this.log.debug("rpc entries refresh failed", formatError(error));
			});
	}

	async refreshEntries(reason: EntriesReason = "refresh"): Promise<void> {
		this.scheduleEntriesRefresh(reason);
		await this.entriesChain;
	}

	async refreshState(): Promise<void> {
		const res = await this.request({ type: "get_state" });
		if (res.success && isRecord(res.data)) this.applyState(res.data);
	}

	async refreshModels(): Promise<void> {
		const res = await this.request({ type: "get_available_models" });
		if (res.success && isRecord(res.data)) this.models = sanitizeModels(res.data.models);
	}

	async refreshStats(): Promise<void> {
		const res = await this.request({ type: "get_session_stats" });
		if (res.success) this.applyStats(res.data);
	}

	private async refreshStatsQuietly(): Promise<void> {
		if (this.exited) return;
		try {
			await this.refreshStats();
		} catch {
			// ignore
		}
	}

	// -----------------------------------------------------------------------
	// Wire commands → RPC commands
	// -----------------------------------------------------------------------

	async sendCommand(command: string, fields: Record<string, unknown>): Promise<CommandResult> {
		if (this.exited || !this.child) return { ok: false, error: "not_connected" };
		switch (command) {
			case "ping":
				return { ok: true, data: { pong: true } };
			case "prompt":
				return this.cmdPrompt(fields);
			case "abort":
				return this.cmdAbort();
			case "set_model":
				return this.cmdSetModel(fields);
			case "set_thinking":
				return this.cmdSetThinking(fields);
			case "compact":
				return this.cmdCompact(fields);
			case "get_snapshot":
				return this.cmdGetSnapshot();
			case "get_models":
				return this.cmdGetModels();
			case "get_commands":
				return this.cmdGetCommands();
			case "new_session":
				return this.cmdNewSession();
			case "set_session_name":
				return this.cmdSetSessionName(fields);
			case "reload":
				return this.cmdReload();
			case "ui_prompt_result":
				return this.cmdUiPromptResult(fields);
			default:
				return { ok: false, error: "unknown_command" };
		}
	}

	private async cmdPrompt(fields: Record<string, unknown>): Promise<CommandResult> {
		const text = fields.text;
		if (typeof text !== "string") return { ok: false, error: "invalid_request" };
		const images: Array<{ type: "image"; data: string; mimeType: string }> = [];
		if (fields.images !== undefined) {
			if (!Array.isArray(fields.images)) return { ok: false, error: "invalid_request" };
			for (const item of fields.images) {
				if (!isRecord(item) || typeof item.data !== "string" || typeof item.mimeType !== "string" || item.mimeType.length === 0) {
					return { ok: false, error: "invalid_request" };
				}
				images.push({ type: "image", data: item.data, mimeType: item.mimeType });
			}
		}
		if (fields.deliverAs !== undefined && !isDeliverAs(fields.deliverAs)) return { ok: false, error: "invalid_request" };
		const deliverAs = isDeliverAs(fields.deliverAs) ? fields.deliverAs : undefined;
		const busy = this.state === "busy";
		if (busy && !deliverAs) return { ok: false, error: "busy" };

		let request: Record<string, unknown>;
		if (busy && deliverAs === "steer") {
			request = { type: "steer", message: text, ...(images.length > 0 ? { images } : {}) };
		} else if (busy && deliverAs === "followUp") {
			request = { type: "follow_up", message: text, ...(images.length > 0 ? { images } : {}) };
		} else {
			request = { type: "prompt", message: text, ...(images.length > 0 ? { images } : {}) };
		}
		const epochBefore = this.eventCounter;
		const res = await this.request(request, this.requestTimeoutMs);
		if (!res.success) {
			const lower = (res.error ?? "").toLowerCase();
			if (lower.includes("streaming") || lower.includes("busy") || lower.includes("already")) return { ok: false, error: "busy" };
			if (lower === "timeout" || lower === "exited" || lower === "not_running") return { ok: false, error: lower };
			return { ok: false, error: "send_failed" };
		}
		const disposition = isRecord(res.data) && typeof res.data.disposition === "string" ? res.data.disposition : "started";
		// Only mark busy optimistically when no session events raced ahead of the
		// response (agent_start/agent_settled already carry the authoritative state).
		if ((disposition === "started" || disposition === "queued") && this.eventCounter === epochBefore) {
			this.state = "busy";
		}
		return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
	}

	private async cmdAbort(): Promise<CommandResult> {
		const res = await this.request({ type: "abort" });
		if (!res.success) return { ok: false, error: res.error === "timeout" ? "timeout" : "abort_failed" };
		this.state = "idle";
		return { ok: true };
	}

	private async cmdSetModel(fields: Record<string, unknown>): Promise<CommandResult> {
		const provider = fields.provider;
		const modelId = fields.modelId;
		if (typeof provider !== "string" || provider.length === 0 || typeof modelId !== "string" || modelId.length === 0) {
			return { ok: false, error: "invalid_request" };
		}
		const res = await this.request({ type: "set_model", provider, modelId });
		if (!res.success) {
			const lower = (res.error ?? "").toLowerCase();
			if (lower === "timeout") return { ok: false, error: "timeout" };
			if (lower.includes("not found") || lower.includes("unknown model") || lower.includes("no such model")) return { ok: false, error: "not_found" };
			if (lower.includes("auth") || lower.includes("api key") || lower.includes("credential") || lower.includes("login")) return { ok: false, error: "no_auth" };
			return { ok: false, error: "set_model_failed" };
		}
		const ref = sanitizeModel(res.data);
		if (ref) {
			this.model = ref;
			this.emitStateEvent();
		}
		return { ok: true };
	}

	private async cmdSetThinking(fields: Record<string, unknown>): Promise<CommandResult> {
		const level = fields.level;
		if (!isThinkingLevel(level)) return { ok: false, error: "invalid_level" };
		const res = await this.request({ type: "set_thinking_level", level });
		if (!res.success) {
			if (res.error === "timeout") return { ok: false, error: "timeout" };
			return { ok: false, error: "set_thinking_failed" };
		}
		if (this.thinkingLevel !== level) {
			this.thinkingLevel = level;
			this.emitStateEvent();
		}
		return { ok: true };
	}

	private async cmdCompact(fields: Record<string, unknown>): Promise<CommandResult> {
		if (fields.customInstructions !== undefined && typeof fields.customInstructions !== "string") {
			return { ok: false, error: "invalid_request" };
		}
		const request: Record<string, unknown> = { type: "compact" };
		if (typeof fields.customInstructions === "string") request.customInstructions = fields.customInstructions;
		const res = await this.request(request, 600_000);
		if (!res.success) {
			if (res.error === "timeout") return { ok: false, error: "timeout" };
			return { ok: false, error: "compact_failed" };
		}
		this.scheduleEntriesRefresh("refresh");
		return { ok: true };
	}

	private async cmdGetSnapshot(): Promise<CommandResult> {
		await this.refreshState();
		await this.refreshEntries("snapshot");
		await this.refreshStats();
		return { ok: true };
	}

	private async cmdGetModels(): Promise<CommandResult> {
		if (this.models.length === 0) await this.refreshModels();
		return { ok: true, data: { models: this.models } };
	}

	private async cmdGetCommands(): Promise<CommandResult> {
		const res = await this.request({ type: "get_commands" }, this.requestTimeoutMs);
		if (!res.success) {
			if (res.error === "timeout") return { ok: false, error: "timeout" };
			return { ok: false, error: "list_commands_failed" };
		}
		const raw = isRecord(res.data) ? res.data.commands : undefined;
		return { ok: true, data: { commands: sanitizeCommands(raw) } };
	}

	private async cmdNewSession(): Promise<CommandResult> {
		const res = await this.request({ type: "new_session" }, this.requestTimeoutMs);
		if (!res.success) {
			if (res.error === "timeout") return { ok: false, error: "timeout" };
			return { ok: false, error: "new_session_failed" };
		}
		const cancelled = isRecord(res.data) && res.data.cancelled === true;
		const previousId = this.id;
		await this.refreshState();
		if (!cancelled) {
			this.messageCount = 0;
			this.contextUsage = null;
			await this.refreshEntries("snapshot");
			await this.refreshStats();
		}
		this.updatedAt = new Date(this.now()).toISOString();
		const data: Record<string, unknown> = { cancelled };
		if (this.id !== previousId) data.id = this.id;
		return { ok: true, data };
	}

	private async cmdSetSessionName(fields: Record<string, unknown>): Promise<CommandResult> {
		const name = fields.name;
		if (typeof name !== "string" || name.trim().length === 0) return { ok: false, error: "invalid_request" };
		const res = await this.request({ type: "set_session_name", name: name.trim() }, this.requestTimeoutMs);
		if (!res.success) {
			if (res.error === "timeout") return { ok: false, error: "timeout" };
			return { ok: false, error: "set_name_failed" };
		}
		await this.refreshState();
		this.updatedAt = new Date(this.now()).toISOString();
		return { ok: true };
	}

	/**
	 * Reload extensions/skills/templates through the same hidden command the
	 * live-extension bridge uses (`/pi-web-internal-reload`), after confirming
	 * the pi-web extension registered it. pi's RPC mode has no native reload
	 * command, but extension commands execute with a command context whose
	 * reload() action is wired to session.reload().
	 */
	private async cmdReload(): Promise<CommandResult> {
		const commandsRes = await this.request({ type: "get_commands" }, this.requestTimeoutMs);
		if (!commandsRes.success || !isRecord(commandsRes.data) || !Array.isArray(commandsRes.data.commands)) {
			return { ok: false, error: commandsRes.error === "timeout" ? "timeout" : "reload_failed" };
		}
		const hasHidden = commandsRes.data.commands.some(
			(entry) => isRecord(entry) && entry.name === "pi-web-internal-reload",
		);
		if (!hasHidden) return { ok: false, error: "unsupported" };
		const res = await this.request({ type: "prompt", message: "/pi-web-internal-reload" }, this.requestTimeoutMs);
		if (!res.success) {
			if (res.error === "timeout") return { ok: false, error: "timeout" };
			return { ok: false, error: "reload_failed" };
		}
		try {
			await this.refreshState();
		} catch {
			// Best effort: the session may be mid-rebind right after reload.
		}
		return { ok: true, data: { disposition: "handled" } };
	}

	private async cmdUiPromptResult(fields: Record<string, unknown>): Promise<CommandResult> {
		const requestId = fields.requestId;
		if (typeof requestId !== "string" || requestId.length === 0 || !isRecord(fields.outcome)) {
			return { ok: false, error: "invalid_request" };
		}
		const pending = this.pendingUiPrompts.get(requestId);
		if (!pending) return { ok: false, error: "not_found" };
		const rawOutcome = fields.outcome;
		const outcome: UiPromptOutcome = { answered: rawOutcome.answered === true };
		if (rawOutcome.cancelled === true) outcome.cancelled = true;
		if (typeof rawOutcome.confirmed === "boolean") outcome.confirmed = rawOutcome.confirmed;
		if (typeof rawOutcome.value === "string") outcome.value = rawOutcome.value;

		const cancelled = outcome.answered !== true || outcome.cancelled === true;
		let response: Record<string, unknown>;
		if (cancelled) {
			response = { type: "extension_ui_response", id: requestId, cancelled: true };
		} else if (pending.kind === "confirm") {
			response = { type: "extension_ui_response", id: requestId, confirmed: outcome.confirmed === true };
		} else {
			response = { type: "extension_ui_response", id: requestId, value: typeof outcome.value === "string" ? outcome.value : "" };
		}
		const timer = this.uiTimers.get(requestId);
		if (timer) clearTimeout(timer);
		this.uiTimers.delete(requestId);
		this.pendingUiPrompts.delete(requestId);
		if (!this.write(response)) return { ok: false, error: "not_connected" };
		this.updatedAt = new Date(this.now()).toISOString();
		const event: WireEvent = {
			type: "ui_prompt_settled",
			sessionId: this.id,
			requestId,
			outcome,
			source: "web",
		};
		try {
			this.onEvent?.(event);
		} catch (error) {
			this.log.error("rpc onEvent handler failed", formatError(error));
		}
		return { ok: true };
	}

	private emitStateEvent(): void {
		try {
			this.onEvent?.(this.stateEvent());
		} catch (error) {
			this.log.error("rpc onEvent handler failed", formatError(error));
		}
	}
}
