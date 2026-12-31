/**
 * Session bridge: turns pi session state/events into pi-web protocol messages
 * and executes daemon commands against the host.
 *
 * It is transport-agnostic (a `BridgeTransport` with `send`) and host-agnostic
 * (`BridgeHost`), so it is unit-testable without pi or a socket.
 */

import { formatError, type LoggerLike } from "./log.ts";
import {
	CLIENT_NAME,
	CLIENT_VERSION,
	PROTO_VERSION,
	isDeliverAs,
	isRecord,
	isThinkingLevel,
	NEW_SESSION_INTERNAL_COMMAND,
	QUIT_INTERNAL_COMMAND,
	RELOAD_INTERNAL_COMMAND,
	SWITCH_SESSION_INTERNAL_COMMAND,
	type CommandInfo,
	type CompactionInfo,
	type ContextUsageInfo,
	type DeltaKind,
	type HandoffPayload,
	type HelloMessage,
	type MessageDeltaMessage,
	type MessageEndMessage,
	type ModelRef,
	type PromptImage,
	type QueueMessage,
	type QueueState,
	type ResultMessage,
	type SendUserMessageOptions,
	type SessionDescriptor,
	type SessionState,
	type SnapshotMessage,
	type SnapshotReason,
	type StateMessage,
	type ThinkingLevel,
	type ToolEndMessage,
	type ToolStartMessage,
	type ToolUpdateMessage,
	type UserContentBlock,
} from "./protocol.ts";

/** Max chars of a serialized `tool_update.partial` before truncation. */
export const MAX_TOOL_UPDATE_PREVIEW_CHARS = 8 * 1024;

export type SetModelOutcome = "ok" | "not_found" | "no_auth" | "error";

/** Result of asking the terminal pi to switch to another session file. */
export interface SwitchSessionOutcome {
	ok: boolean;
	/** Error code (`invalid_request`, `not_found`, `cancelled`, `switch_failed`, ...). */
	error?: string;
	/** Human-readable detail (e.g. the exception `ctx.switchSession` threw). */
	message?: string;
}

export interface SessionMeta {
	sessionFile: string | null;
	title: string | null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	state: SessionState;
	compaction: CompactionInfo | null;
	contextUsage: ContextUsageInfo | null;
}

export const EMPTY_SESSION_META: Readonly<SessionMeta> = {
	sessionFile: null,
	title: null,
	model: null,
	thinkingLevel: null,
	state: "idle",
	compaction: null,
	contextUsage: null,
};

/** Everything the bridge needs from pi/ctx, isolated for testability. */
export interface BridgeHost {
	readonly sessionId: string;
	readonly cwd: string;
	readonly host: string;
	readonly pid: number;
	readonly mode: string;
	/** Echo of `PI_WEB_LAUNCH_TOKEN` when the daemon launched this pi (else null/absent). */
	readonly launchToken?: string | null;
	getMeta(): SessionMeta;
	getBranch(): unknown[];
	getLeafId(): string | null;
	sendUserMessage(content: string | UserContentBlock[], options: SendUserMessageOptions): void;
	abort(): void;
	setModel(provider: string, modelId: string): Promise<SetModelOutcome>;
	setThinkingLevel(level: ThinkingLevel): void;
	/** Models available in the running pi session. */
	listModels(): ModelRef[];
	/** Set the session display name (`pi.setSessionName`). */
	setSessionName(name: string): void;
	/** Slash commands available via `prompt` (`pi.getCommands()`). */
	listCommands(): CommandInfo[];
	/** Starts compaction asynchronously (`ctx.compact`); false when it cannot start. */
	compact(customInstructions?: string): boolean;
	/**
	 * Switches the terminal pi to another session file through the hidden
	 * `/pi-web-internal-switch-session` command (`ctx.switchSession(file)` in a
	 * command context) and resolves with that handler's outcome. Optional so a
	 * minimal host can omit it — the bridge then only dispatches the command.
	 */
	switchSession?(file: string): Promise<SwitchSessionOutcome>;
	/**
	 * Web focus evidence from a daemon `web_focus` notification (the browser UI
	 * is (un)focused on this session). Optional so a minimal host can omit it.
	 */
	noteWebFocus?(focused: boolean): void;
}


export interface BridgeTransport {
	send(message: unknown): boolean;
	readonly connected?: boolean;
}

export interface SessionBridgeOptions {
	host: BridgeHost;
	transport: BridgeTransport;
	logger?: LoggerLike;
	/** Included in the first `hello` only (session replacement handoff). */
	handoff?: HandoffPayload;
	now?: () => number;
	/** Called when the daemon reports a fatal protocol error (`unsupported_proto`). */
	onFatal?: (error: string) => void;
}

export interface BoundToolPartial {
	truncated: true;
	preview: string;
}

/** Bounds a `tool_update.partial` payload so noisy tools cannot flood the wire. */
export function boundToolPartial(
	partial: unknown,
	maxChars: number = MAX_TOOL_UPDATE_PREVIEW_CHARS,
): unknown {
	if (partial === undefined) return undefined;
	let serialized: string | undefined;
	try {
		serialized = JSON.stringify(partial);
	} catch {
		return { truncated: true, preview: "[unserializable]" } satisfies BoundToolPartial;
	}
	if (typeof serialized !== "string") return { truncated: true, preview: "[unserializable]" } satisfies BoundToolPartial;
	if (serialized.length <= maxChars) return partial;
	return { truncated: true, preview: serialized.slice(0, maxChars) } satisfies BoundToolPartial;
}

/** Deep equality of two pending-queue mirrors (used to dedupe `setQueue`). */
function sameQueue(a: QueueState, b: QueueState): boolean {
	if (a.steering.length !== b.steering.length || a.followUp.length !== b.followUp.length) return false;
	for (let index = 0; index < a.steering.length; index += 1) {
		if (a.steering[index] !== b.steering[index]) return false;
	}
	for (let index = 0; index < a.followUp.length; index += 1) {
		if (a.followUp[index] !== b.followUp[index]) return false;
	}
	return true;
}

export class SessionBridge {
	readonly sessionId: string;
	private readonly host: BridgeHost;
	private readonly transport: BridgeTransport;
	private readonly logger?: LoggerLike;
	private readonly now: () => number;
	private readonly onFatal?: (error: string) => void;
	private handoff: HandoffPayload | undefined;
	private active = true;
	private generation = 0;
	private readonly toolStarts = new Map<string, number>();
	/** Pending-queue mirror last sent to the daemon (see `setQueue`). */
	private queue: QueueState = { steering: [], followUp: [] };

	constructor(options: SessionBridgeOptions) {
		this.host = options.host;
		this.sessionId = options.host.sessionId;
		this.transport = options.transport;
		this.logger = options.logger;
		this.now = options.now ?? Date.now;
		this.onFatal = options.onFatal;
		this.handoff = options.handoff ? { ...options.handoff } : undefined;
	}

	get isActive(): boolean {
		return this.active;
	}

	/** Session generation, bumped by `stop()`. Late async command results check it. */
	get currentGeneration(): number {
		return this.generation;
	}

	/**
	 * Called by the connection on every successful connect: sends `hello`, then
	 * a full `snapshot` (reason "hello"), then a `state` sync.
	 */
	handleConnect(): void {
		if (!this.active) return;
		try {
			this.sendHello();
		} catch (error) {
			this.logger?.error?.("failed to send hello", formatError(error));
		}
		this.emitSnapshot("hello");
		this.emitState();
	}

	stop(): void {
		if (!this.active) return;
		this.active = false;
		this.generation += 1;
		this.toolStarts.clear();
		this.queue = { steering: [], followUp: [] };
	}

	// -----------------------------------------------------------------------
	// Outbound events
	// -----------------------------------------------------------------------

	emitSnapshot(reason: SnapshotReason = "request"): void {
		if (!this.active) return;
		try {
			let entries: unknown[] = [];
			try {
				const branch = this.host.getBranch();
				if (Array.isArray(branch)) entries = branch;
			} catch (error) {
				this.logger?.warn?.("failed to read session branch", formatError(error));
			}
			let leafId: string | null = null;
			try {
				leafId = this.host.getLeafId() ?? null;
			} catch (error) {
				this.logger?.warn?.("failed to read leaf id", formatError(error));
			}
			const meta = this.meta();
			const message: SnapshotMessage = {
				type: "snapshot",
				sessionId: this.sessionId,
				reason,
				entries,
				leafId,
				state: meta.state,
				compaction: meta.compaction,
				model: meta.model,
				thinkingLevel: meta.thinkingLevel,
				contextUsage: meta.contextUsage,
				title: meta.title,
				sessionFile: meta.sessionFile,
				queue: { steering: [...this.queue.steering], followUp: [...this.queue.followUp] },
			};
			this.send(message);
		} catch (error) {
			this.logger?.error?.("failed to emit snapshot", formatError(error));
		}
	}

	emitState(): void {
		if (!this.active) return;
		try {
			const meta = this.meta();
			const message: StateMessage = {
				type: "state",
				sessionId: this.sessionId,
				state: meta.state,
				compaction: meta.compaction,
				model: meta.model,
				thinkingLevel: meta.thinkingLevel,
				contextUsage: meta.contextUsage,
				title: meta.title,
				sessionFile: meta.sessionFile,
			};
			this.send(message);
		} catch (error) {
			this.logger?.error?.("failed to emit state", formatError(error));
		}
	}

	emitMessageDelta(kind: DeltaKind, contentIndex: number, delta: string, messageTs: number | null): void {
		if (!this.active) return;
		const message: MessageDeltaMessage = {
			type: "message_delta",
			sessionId: this.sessionId,
			messageTs: typeof messageTs === "number" && Number.isFinite(messageTs) ? messageTs : null,
			contentIndex: Number.isFinite(contentIndex) ? Math.max(0, Math.trunc(contentIndex)) : 0,
			kind: kind === "thinking" ? "thinking" : "text",
			delta: typeof delta === "string" ? delta : "",
		};
		this.send(message);
	}

	emitMessageEnd(message: unknown): void {
		if (!this.active) return;
		const frame: MessageEndMessage = { type: "message_end", sessionId: this.sessionId, message };
		this.send(frame);
	}

	/**
	 * Publishes the pending steer/follow-up mirror (whole queue). Sent only when
	 * the value actually changed, so repeated syncs are free and idempotent.
	 */
	setQueue(steering: string[], followUp: string[]): void {
		if (!this.active) return;
		const next: QueueState = {
			steering: (Array.isArray(steering) ? steering : []).filter((item): item is string => typeof item === "string"),
			followUp: (Array.isArray(followUp) ? followUp : []).filter((item): item is string => typeof item === "string"),
		};
		if (sameQueue(this.queue, next)) return;
		this.queue = next;
		const frame: QueueMessage = {
			type: "queue",
			sessionId: this.sessionId,
			steering: [...next.steering],
			followUp: [...next.followUp],
		};
		this.send(frame);
	}

	emitToolStart(toolCallId: string, toolName: string, args: unknown): void {
		if (!this.active) return;
		this.toolStarts.set(toolCallId, this.now());
		const frame: ToolStartMessage = {
			type: "tool_start",
			sessionId: this.sessionId,
			toolCallId,
			toolName,
			args,
		};
		this.send(frame);
	}

	emitToolUpdate(toolCallId: string, toolName: string, partialResult: unknown): void {
		if (!this.active) return;
		if (partialResult === undefined) return;
		const frame: ToolUpdateMessage = {
			type: "tool_update",
			sessionId: this.sessionId,
			toolCallId,
			toolName,
			partial: boundToolPartial(partialResult),
		};
		this.send(frame);
	}

	emitToolEnd(toolCallId: string, toolName: string, isError: boolean, durationMs?: number): void {
		if (!this.active) return;
		const startedAt = this.toolStarts.get(toolCallId);
		this.toolStarts.delete(toolCallId);
		let duration = typeof durationMs === "number" && Number.isFinite(durationMs) ? durationMs : undefined;
		if (duration === undefined && startedAt !== undefined) {
			duration = Math.max(0, this.now() - startedAt);
		}
		const frame: ToolEndMessage = {
			type: "tool_end",
			sessionId: this.sessionId,
			toolCallId,
			toolName,
			isError: isError === true,
			...(duration !== undefined ? { durationMs: duration } : {}),
		};
		this.send(frame);
	}

	// -----------------------------------------------------------------------
	// Inbound messages (commands + daemon results)
	// -----------------------------------------------------------------------

	async handleMessage(raw: unknown): Promise<void> {
		try {
			if (!isRecord(raw)) return;
			const type = raw.type;
			if (typeof type !== "string" || type.length === 0) return;

			if (type === "result") {
				this.handleDaemonResult(raw);
				return;
			}

			// A notification, not a command: no `id`, never answered with a `result`.
			// Handled before the `id` check below (which drops id-less frames).
			if (type === "web_focus") {
				this.handleWebFocus(raw);
				return;
			}

			const id = raw.id;
			if (typeof id !== "string" || id.length === 0) {
				this.logger?.debug?.("ignoring daemon message without id", type);
				return;
			}
			if (!this.active) return;

			if (typeof raw.sessionId === "string" && raw.sessionId !== this.sessionId) {
				this.sendResult(id, type, { ok: false, error: "session_mismatch" });
				return;
			}

			const generation = this.generation;
			await this.executeCommand(raw, id, type, generation);
		} catch (error) {
			this.logger?.error?.("command handling failed", formatError(error));
			if (isRecord(raw) && typeof raw.id === "string" && typeof raw.type === "string" && raw.type !== "result") {
				this.sendResult(raw.id, raw.type, { ok: false, error: "internal_error" });
			}
		}
	}

	/**
	 * `web_focus` notification: the browser UI is (un)focused on this session.
	 * Forwarded to the host as focus evidence; never answered.
	 */
	private handleWebFocus(raw: Record<string, unknown>): void {
		if (typeof raw.focused !== "boolean") {
			this.logger?.warn?.("ignoring web_focus with a non-boolean focused flag");
			return;
		}
		if (!this.active) return;
		const sessionId = raw.sessionId;
		if (sessionId !== undefined && typeof sessionId !== "string") {
			this.logger?.warn?.("ignoring web_focus with an invalid sessionId");
			return;
		}
		if (typeof sessionId === "string" && sessionId.length > 0 && sessionId !== this.sessionId) return;
		try {
			this.host.noteWebFocus?.(raw.focused);
		} catch (error) {
			this.logger?.warn?.("web focus handler failed", formatError(error));
		}
	}

	private handleDaemonResult(message: Record<string, unknown>): void {
		if (message.ok === false && message.error === "unsupported_proto") {
			this.logger?.warn?.("daemon rejected protocol version", "unsupported_proto");
			try {
				this.onFatal?.("unsupported_proto");
			} catch (error) {
				this.logger?.error?.("onFatal handler failed", formatError(error));
			}
			return;
		}
		if (message.ok === false) {
			this.logger?.debug?.(
				"daemon reported error result",
				`${typeof message.command === "string" ? message.command : "?"}: ${String(message.error ?? "error")}`,
			);
		}
	}

	private async executeCommand(
		raw: Record<string, unknown>,
		id: string,
		command: string,
		generation: number,
	): Promise<void> {
		switch (command) {
			case "ping": {
				this.reply(generation, id, command, { ok: true, data: { pong: true } });
				return;
			}
			case "prompt": {
				await this.handlePrompt(raw, id, command, generation);
				return;
			}
			case "abort": {
				try {
					if (!this.hostIsIdle()) this.host.abort();
				} catch (error) {
					this.logger?.warn?.("abort failed", formatError(error));
				}
				this.reply(generation, id, command, { ok: true });
				return;
			}
			case "set_model": {
				await this.handleSetModel(raw, id, command, generation);
				return;
			}
			case "set_thinking": {
				if (!isThinkingLevel(raw.level)) {
					this.reply(generation, id, command, { ok: false, error: "invalid_level" });
					return;
				}
				try {
					this.host.setThinkingLevel(raw.level);
				} catch (error) {
					this.logger?.warn?.("set thinking level failed", formatError(error));
					this.reply(generation, id, command, { ok: false, error: "set_thinking_failed" });
					return;
				}
				this.reply(generation, id, command, { ok: true });
				return;
			}
			case "compact": {
				await this.handleCompact(raw, id, command, generation);
				return;
			}
			case "get_snapshot": {
				if (!this.isCurrent(generation)) return;
				this.emitSnapshot("request");
				this.reply(generation, id, command, { ok: true });
				return;
			}
			case "get_models": {
				let models: ModelRef[];
				try {
					models = this.host.listModels();
				} catch (error) {
					this.logger?.warn?.("list models failed", formatError(error));
					this.reply(generation, id, command, { ok: false, error: "list_models_failed" });
					return;
				}
				const list = Array.isArray(models) ? models : [];
				this.reply(generation, id, command, { ok: true, data: { models: list } });
				return;
			}
			case "set_session_name": {
				if (typeof raw.name !== "string" || raw.name.trim().length === 0) {
					this.reply(generation, id, command, { ok: false, error: "invalid_request" });
					return;
				}
				try {
					this.host.setSessionName(raw.name.trim());
				} catch (error) {
					this.logger?.warn?.("set session name failed", formatError(error));
					this.reply(generation, id, command, { ok: false, error: "set_name_failed" });
					return;
				}
				this.reply(generation, id, command, { ok: true });
				this.emitState();
				return;
			}
			case "get_commands": {
				let commands: CommandInfo[];
				try {
					commands = this.host.listCommands();
				} catch (error) {
					this.logger?.warn?.("list commands failed", formatError(error));
					this.reply(generation, id, command, { ok: false, error: "list_commands_failed" });
					return;
				}
				const list = Array.isArray(commands) ? commands : [];
				this.reply(generation, id, command, { ok: true, data: { commands: list } });
				return;
			}
			case "new_session": {
				this.dispatchInternalCommand(id, command, generation, NEW_SESSION_INTERNAL_COMMAND);
				return;
			}
			case "reload": {
				this.dispatchInternalCommand(id, command, generation, RELOAD_INTERNAL_COMMAND);
				return;
			}
			case "quit": {
				this.dispatchInternalCommand(id, command, generation, QUIT_INTERNAL_COMMAND);
				return;
			}
			case "switch_session": {
				await this.handleSwitchSession(raw, id, command, generation);
				return;
			}
			default: {
				this.reply(generation, id, command, { ok: false, error: "unknown_command" });
				return;
			}
		}
	}

	private async handlePrompt(
		raw: Record<string, unknown>,
		id: string,
		command: string,
		generation: number,
	): Promise<void> {
		if (typeof raw.text !== "string") {
			this.reply(generation, id, command, { ok: false, error: "invalid_request" });
			return;
		}
		const images: PromptImage[] = [];
		if (raw.images !== undefined) {
			if (!Array.isArray(raw.images)) {
				this.reply(generation, id, command, { ok: false, error: "invalid_request" });
				return;
			}
			for (const item of raw.images) {
				if (
					!isRecord(item) ||
					typeof item.data !== "string" ||
					typeof item.mimeType !== "string" ||
					item.mimeType.length === 0
				) {
					this.reply(generation, id, command, { ok: false, error: "invalid_request" });
					return;
				}
				images.push({ data: item.data, mimeType: item.mimeType });
			}
		}
		if (raw.deliverAs !== undefined && !isDeliverAs(raw.deliverAs)) {
			this.reply(generation, id, command, { ok: false, error: "invalid_request" });
			return;
		}
		const deliverAs = isDeliverAs(raw.deliverAs) ? raw.deliverAs : undefined;
		const expandPromptTemplates = raw.expandPromptTemplates === true;

		if (!this.hostIsIdle() && !deliverAs) {
			this.reply(generation, id, command, { ok: false, error: "busy" });
			return;
		}

		const content: string | UserContentBlock[] =
			images.length > 0
				? [
						{ type: "text", text: raw.text },
						...images.map((image): UserContentBlock => ({ type: "image", data: image.data, mimeType: image.mimeType })),
					]
				: raw.text;
		const options: SendUserMessageOptions = {
			...(deliverAs ? { deliverAs } : {}),
			...(expandPromptTemplates ? { expandPromptTemplates: true } : {}),
		};
		try {
			this.host.sendUserMessage(content, options);
		} catch (error) {
			this.logger?.warn?.("sendUserMessage failed", formatError(error));
			this.reply(generation, id, command, { ok: false, error: "send_failed" });
			return;
		}
		this.reply(generation, id, command, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
	}

	private async handleSetModel(
		raw: Record<string, unknown>,
		id: string,
		command: string,
		generation: number,
	): Promise<void> {
		if (typeof raw.provider !== "string" || raw.provider.length === 0 || typeof raw.modelId !== "string" || raw.modelId.length === 0) {
			this.reply(generation, id, command, { ok: false, error: "invalid_request" });
			return;
		}
		let outcome: SetModelOutcome;
		try {
			outcome = await this.host.setModel(raw.provider, raw.modelId);
		} catch (error) {
			this.logger?.warn?.("set model failed", formatError(error));
			outcome = "error";
		}
		if (outcome === "ok") this.reply(generation, id, command, { ok: true });
		else if (outcome === "not_found") this.reply(generation, id, command, { ok: false, error: "not_found" });
		else if (outcome === "no_auth") this.reply(generation, id, command, { ok: false, error: "no_auth" });
		else this.reply(generation, id, command, { ok: false, error: "set_model_failed" });
	}

	private async handleCompact(
		raw: Record<string, unknown>,
		id: string,
		command: string,
		generation: number,
	): Promise<void> {
		if (raw.customInstructions !== undefined && typeof raw.customInstructions !== "string") {
			this.reply(generation, id, command, { ok: false, error: "invalid_request" });
			return;
		}
		const customInstructions = typeof raw.customInstructions === "string" ? raw.customInstructions : undefined;
		let started = false;
		try {
			// `ctx.compact` is fire-and-forget: completion arrives later via the
			// `session_compact` / `session_compact_failed` hooks (which emit a snapshot).
			started = this.host.compact(customInstructions);
		} catch (error) {
			this.logger?.warn?.("failed to start compaction", formatError(error));
			started = false;
		}
		if (!started) {
			this.reply(generation, id, command, { ok: false, error: "compact_failed" });
			return;
		}
		this.reply(generation, id, command, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
	}

	private async handleSwitchSession(
		raw: Record<string, unknown>,
		id: string,
		command: string,
		generation: number,
	): Promise<void> {
		if (typeof raw.file !== "string" || raw.file.trim().length === 0) {
			this.reply(generation, id, command, { ok: false, error: "invalid_request" });
			return;
		}
		const file = raw.file.trim();
		if (file.length === 0 || /[\0\r\n]/.test(file)) {
			this.reply(generation, id, command, { ok: false, error: "invalid_request" });
			return;
		}
		const switchSession = this.host.switchSession;
		if (!switchSession) {
			// Host without the outcome hook: dispatch the internal command only.
			this.dispatchInternalCommand(id, command, generation, SWITCH_SESSION_INTERNAL_COMMAND, file);
			return;
		}
		let outcome: SwitchSessionOutcome;
		try {
			outcome = await switchSession.call(this.host, file);
		} catch (error) {
			this.logger?.warn?.("switch session failed", formatError(error));
			outcome = { ok: false, error: "switch_failed", message: formatError(error) };
		}
		if (!this.isCurrent(generation)) return;
		if (outcome.ok) {
			this.reply(generation, id, command, { ok: true, data: { disposition: "switching" } });
			return;
		}
		this.reply(generation, id, command, {
			ok: false,
			error: outcome.error && outcome.error.length > 0 ? outcome.error : "switch_failed",
			...(outcome.message ? { data: { message: outcome.message } } : {}),
		});
	}

	private dispatchInternalCommand(
		id: string,
		command: string,
		generation: number,
		internalCommand: string,
		args?: string,
	): void {
		const text = args && args.length > 0 ? `/${internalCommand} ${args}` : `/${internalCommand}`;
		try {
			this.host.sendUserMessage(text, { expandPromptTemplates: true });
		} catch (error) {
			this.logger?.warn?.(`${command} dispatch failed`, formatError(error));
			this.reply(generation, id, command, { ok: false, error: "send_failed" });
			return;
		}
		this.reply(generation, id, command, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
	}

	// -----------------------------------------------------------------------
	// Helpers
	// -----------------------------------------------------------------------

	private sendHello(): void {
		if (!this.active) return;
		const meta = this.meta();
		const session: SessionDescriptor = {
			sessionId: this.sessionId,
			sessionFile: meta.sessionFile,
			cwd: this.host.cwd,
			title: meta.title,
			pid: this.host.pid,
			mode: this.host.mode,
			host: this.host.host,
			tmux: null,
			model: meta.model,
			thinkingLevel: meta.thinkingLevel,
			state: meta.state,
			compaction: meta.compaction,
			contextUsage: meta.contextUsage,
		};
		const message: HelloMessage = {
			type: "hello",
			proto: PROTO_VERSION,
			client: { name: CLIENT_NAME, version: CLIENT_VERSION },
			session,
		};
		if (this.handoff) {
			message.handoff = { previousSessionId: this.handoff.previousSessionId, reason: this.handoff.reason };
		}
		const launchToken = typeof this.host.launchToken === "string" ? this.host.launchToken.trim() : "";
		if (launchToken.length > 0) message.launchToken = launchToken;
		const sent = this.send(message);
		if (sent && this.handoff) this.handoff = undefined;
	}

	private meta(): SessionMeta {
		try {
			const meta = this.host.getMeta();
			return meta ?? { ...EMPTY_SESSION_META };
		} catch (error) {
			this.logger?.warn?.("failed to read session metadata", formatError(error));
			return { ...EMPTY_SESSION_META };
		}
	}

	private hostIsIdle(): boolean {
		try {
			return this.host.getMeta()?.state === "idle";
		} catch (error) {
			this.logger?.warn?.("failed to read session state", formatError(error));
			return true;
		}
	}

	private isCurrent(generation: number): boolean {
		return this.active && generation === this.generation;
	}

	private reply(
		generation: number,
		id: string,
		command: string,
		outcome: { ok: boolean; error?: string; data?: unknown },
	): void {
		if (!this.isCurrent(generation)) return;
		this.sendResult(id, command, outcome);
	}

	private sendResult(
		id: string,
		command: string,
		outcome: { ok: boolean; error?: string; data?: unknown },
	): void {
		if (!this.active) return;
		const message: ResultMessage = { type: "result", id, command, ok: outcome.ok };
		if (!outcome.ok) message.error = outcome.error ?? "error";
		if (outcome.data !== undefined) message.data = outcome.data;
		this.send(message);
	}

	private send(message: unknown): boolean {
		if (!this.active) return false;
		try {
			return this.transport.send(message);
		} catch (error) {
			this.logger?.warn?.("transport send failed", formatError(error));
			return false;
		}
	}
}
