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
	isWidgetPlacement,
	normalizeNoticeLevel,
	NEW_SESSION_INTERNAL_COMMAND,
	RELOAD_INTERNAL_COMMAND,
	type CommandInfo,
	type ContextUsageInfo,
	type DeltaKind,
	type EditorTextMode,
	type EditorTextMessage,
	type FooterMessage,
	type HandoffPayload,
	type HeaderMessage,
	type HelloMessage,
	type MessageDeltaMessage,
	type MessageEndMessage,
	type ModelRef,
	type NoticeLevel,
	type NoticeMessage,
	type PromptImage,
	type ResultMessage,
	type SendUserMessageOptions,
	type SessionDescriptor,
	type SessionState,
	type SnapshotMessage,
	type SnapshotReason,
	type StateMessage,
	type StatusMessage,
	type ThinkingLevel,
	type ToolEndMessage,
	type ToolStartMessage,
	type ToolUpdateMessage,
	type UiPromptOutcome,
	type UiSurfaces,
	type UserContentBlock,
	type WidgetMessage,
	type WidgetPlacement,
	type WindowTitleMessage,
} from "./protocol.ts";

/** Max chars of a serialized `tool_update.partial` before truncation. */
export const MAX_TOOL_UPDATE_PREVIEW_CHARS = 8 * 1024;

export type SetModelOutcome = "ok" | "not_found" | "no_auth" | "error";

export interface SessionMeta {
	sessionFile: string | null;
	title: string | null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	state: SessionState;
	contextUsage: ContextUsageInfo | null;
}

export const EMPTY_SESSION_META: Readonly<SessionMeta> = {
	sessionFile: null,
	title: null,
	model: null,
	thinkingLevel: null,
	state: "idle",
	contextUsage: null,
};

/** Everything the bridge needs from pi/ctx, isolated for testability. */
export interface BridgeHost {
	readonly sessionId: string;
	readonly cwd: string;
	readonly host: string;
	readonly pid: number;
	readonly mode: string;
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
	/** Current mirrored `ctx.ui` surfaces; null/undefined when the surface bridge is not installed. */
	getUiSurfaces?(): UiSurfaces | null;
	/** Resolves when compaction completes, rejects on failure. */
	compact(customInstructions?: string): Promise<void>;
	/** Resolves a pending bridged dialog; false when no such pending prompt exists. */
	resolveUiPrompt(requestId: string, outcome: UiPromptOutcome): boolean;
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
				model: meta.model,
				thinkingLevel: meta.thinkingLevel,
				contextUsage: meta.contextUsage,
				title: meta.title,
				sessionFile: meta.sessionFile,
			};
			const ui = this.uiSurfaces();
			if (ui) message.ui = ui;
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

	// --- UI surface events (payloads are bounded by the surface tracker) ---

	emitNotice(level: NoticeLevel, message: string): void {
		if (!this.active) return;
		const frame: NoticeMessage = {
			type: "notice",
			sessionId: this.sessionId,
			level: normalizeNoticeLevel(level),
			message: typeof message === "string" ? message : String(message ?? ""),
		};
		this.send(frame);
	}

	emitStatus(key: string, text: string | null): void {
		if (!this.active) return;
		const frame: StatusMessage = {
			type: "status",
			sessionId: this.sessionId,
			key,
			text: typeof text === "string" ? text : null,
		};
		this.send(frame);
	}

	emitWidget(key: string, placement: WidgetPlacement, lines: string[] | null): void {
		if (!this.active) return;
		const frame: WidgetMessage = {
			type: "widget",
			sessionId: this.sessionId,
			key,
			placement: isWidgetPlacement(placement) ? placement : "aboveEditor",
			lines: Array.isArray(lines) ? lines.map((line) => (typeof line === "string" ? line : String(line ?? ""))) : null,
		};
		this.send(frame);
	}

	emitHeader(lines: string[] | null): void {
		if (!this.active) return;
		const frame: HeaderMessage = {
			type: "header",
			sessionId: this.sessionId,
			lines: Array.isArray(lines) ? lines.map((line) => (typeof line === "string" ? line : String(line ?? ""))) : null,
		};
		this.send(frame);
	}

	emitFooter(lines: string[] | null): void {
		if (!this.active) return;
		const frame: FooterMessage = {
			type: "footer",
			sessionId: this.sessionId,
			lines: Array.isArray(lines) ? lines.map((line) => (typeof line === "string" ? line : String(line ?? ""))) : null,
		};
		this.send(frame);
	}

	emitWindowTitle(title: string | null): void {
		if (!this.active) return;
		const frame: WindowTitleMessage = {
			type: "window_title",
			sessionId: this.sessionId,
			title: typeof title === "string" ? title : null,
		};
		this.send(frame);
	}

	emitEditorText(text: string, mode: EditorTextMode): void {
		if (!this.active) return;
		const frame: EditorTextMessage = {
			type: "editor_text",
			sessionId: this.sessionId,
			text: typeof text === "string" ? text : String(text ?? ""),
			mode: mode === "append" ? "append" : "set",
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
			case "ui_prompt_result": {
				if (typeof raw.requestId !== "string" || raw.requestId.length === 0) {
					this.reply(generation, id, command, { ok: false, error: "invalid_request" });
					return;
				}
				if (!isRecord(raw.outcome)) {
					this.reply(generation, id, command, { ok: false, error: "invalid_request" });
					return;
				}
				const outcome: UiPromptOutcome = {
					answered: raw.outcome.answered === true,
					...(raw.outcome.cancelled === true ? { cancelled: true } : {}),
					...(typeof raw.outcome.confirmed === "boolean" ? { confirmed: raw.outcome.confirmed } : {}),
					...(typeof raw.outcome.value === "string" ? { value: raw.outcome.value } : {}),
				};
				let found = false;
				try {
					found = this.host.resolveUiPrompt(raw.requestId, outcome);
				} catch (error) {
					this.logger?.warn?.("resolve ui prompt result failed", formatError(error));
					found = false;
				}
				this.reply(generation, id, command, found ? { ok: true } : { ok: false, error: "not_found" });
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
		try {
			await this.host.compact(customInstructions);
		} catch (error) {
			this.logger?.warn?.("compaction failed", formatError(error));
			this.reply(generation, id, command, { ok: false, error: "compact_failed" });
			return;
		}
		this.reply(generation, id, command, { ok: true });
	}

	private dispatchInternalCommand(
		id: string,
		command: string,
		generation: number,
		internalCommand: string,
	): void {
		try {
			this.host.sendUserMessage(`/${internalCommand}`, { expandPromptTemplates: true });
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

	private uiSurfaces(): UiSurfaces | null {
		if (typeof this.host.getUiSurfaces !== "function") return null;
		try {
			return this.host.getUiSurfaces() ?? null;
		} catch (error) {
			this.logger?.warn?.("failed to read ui surfaces", formatError(error));
			return null;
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
		else if (outcome.data !== undefined) message.data = outcome.data;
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
