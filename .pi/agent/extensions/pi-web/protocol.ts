/**
 * pi-web protocol v1 wire types, constants and socket path resolution.
 *
 * This module is pure: no pi host imports and no I/O, so it can be imported
 * from every other module (and from tests) without side effects.
 * The contract of record is PROTOCOL.md in this directory.
 */

import { join } from "node:path";

export const PROTO_VERSION = 1;
export const CLIENT_NAME = "pi-web-extension";
export const CLIENT_VERSION = "0.1.0";

/** Max inbound frame (one NDJSON line) accepted from the daemon. */
export const MAX_FRAME_BYTES = 64 * 1024 * 1024;

export const DEFAULT_RECONNECT_BASE_MS = 500;
export const DEFAULT_RECONNECT_MAX_MS = 5000;

export const SOCKET_ENV_VAR = "PI_WEB_SOCKET";
export const LAUNCH_TOKEN_ENV_VAR = "PI_WEB_LAUNCH_TOKEN";
export const XDG_RUNTIME_DIR_ENV_VAR = "XDG_RUNTIME_DIR";

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const SNAPSHOT_REASONS = ["hello", "tree", "compact", "request"] as const;
export type SnapshotReason = (typeof SNAPSHOT_REASONS)[number];

export const HANDOFF_REASONS = ["new", "resume", "fork", "reload"] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

export const COMMAND_SOURCES = ["extension", "prompt", "skill"] as const;
export type SlashCommandSource = (typeof COMMAND_SOURCES)[number];

export type SessionState = "idle" | "busy";
export type DeliverAs = "steer" | "followUp";
export type DeltaKind = "text" | "thinking";

export const COMPACTION_REASONS = ["manual", "threshold", "overflow"] as const;
export type CompactionReason = (typeof COMPACTION_REASONS)[number];
export interface CompactionInfo {
	reason: CompactionReason;
}

export function isCompactionReason(value: unknown): value is CompactionReason {
	return typeof value === "string" && (COMPACTION_REASONS as readonly string[]).includes(value);
}

export interface ModelRef {
	provider: string;
	id: string;
}

export interface ContextUsageInfo {
	/** Estimated context tokens; null right after compaction or when unknown. */
	tokens: number | null;
	window: number;
	percent: number | null;
}

export interface PromptImage {
	mimeType: string;
	data: string;
}

export type UserContentBlock =
	| { type: "text"; text: string }
	| { type: "image"; data: string; mimeType: string };

export interface SendUserMessageOptions {
	deliverAs?: DeliverAs;
	expandPromptTemplates?: boolean;
}

export interface HandoffPayload {
	previousSessionId: string;
	reason: HandoffReason;
}

// ---------------------------------------------------------------------------
// Extension → daemon
// ---------------------------------------------------------------------------

export interface SessionDescriptor {
	sessionId: string;
	sessionFile: string | null;
	cwd: string;
	title: string | null;
	pid: number;
	mode: string;
	host: string;
	tmux: null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	state: SessionState;
	compaction?: CompactionInfo | null;
	contextUsage: ContextUsageInfo | null;
}

export interface HelloMessage {
	type: "hello";
	proto: number;
	client: { name: string; version: string };
	session: SessionDescriptor;
	handoff?: HandoffPayload;
	/** Echo of `PI_WEB_LAUNCH_TOKEN` when the daemon launched this pi (correlates the launch). */
	launchToken?: string;
}

export interface SnapshotMessage {
	type: "snapshot";
	sessionId: string;
	reason: SnapshotReason;
	entries: unknown[];
	leafId: string | null;
	state: SessionState;
	compaction?: CompactionInfo | null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsageInfo | null;
	title: string | null;
	sessionFile: string | null;
	/** Pending steer/follow-up mirror at snapshot time (whole queue). */
	queue?: QueueState;
}

export interface StateMessage {
	type: "state";
	sessionId: string;
	state: SessionState;
	compaction?: CompactionInfo | null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsageInfo | null;
	title: string | null;
	sessionFile: string | null;
}

export interface MessageDeltaMessage {
	type: "message_delta";
	sessionId: string;
	messageTs: number | null;
	contentIndex: number;
	kind: DeltaKind;
	delta: string;
}

export interface MessageEndMessage {
	type: "message_end";
	sessionId: string;
	message: unknown;
}

/**
 * Pending steer/follow-up queue, WHOLE queue, oldest first — identical shape to
 * pi's own `queue_update` event (`{steering, followUp}`). pi does not expose
 * `queue_update` to extensions, so the extension mirrors the queue (see
 * `queue.ts` and PROTOCOL.md "Pending queue").
 */
export interface QueueState {
	steering: string[];
	followUp: string[];
}

export interface QueueMessage {
	type: "queue";
	sessionId: string;
	steering: string[];
	followUp: string[];
}

export interface ToolStartMessage {
	type: "tool_start";
	sessionId: string;
	toolCallId: string;
	toolName: string;
	args: unknown;
}

export interface ToolUpdateMessage {
	type: "tool_update";
	sessionId: string;
	toolCallId: string;
	toolName: string;
	partial: unknown;
}

export interface ToolEndMessage {
	type: "tool_end";
	sessionId: string;
	toolCallId: string;
	toolName: string;
	isError: boolean;
	durationMs?: number;
}

/** One entry of `get_commands` data (`pi.getCommands()` mapped). */
export interface CommandInfo {
	name: string;
	description?: string;
	source: SlashCommandSource;
}

export interface ResultMessage {
	type: "result";
	id: string;
	command: string;
	ok: boolean;
	error?: string;
	data?: unknown;
}

export type ExtensionToDaemonMessage =
	| HelloMessage
	| SnapshotMessage
	| StateMessage
	| MessageDeltaMessage
	| MessageEndMessage
	| ToolStartMessage
	| ToolUpdateMessage
	| ToolEndMessage
	| QueueMessage
	| ResultMessage;

// ---------------------------------------------------------------------------
// Daemon → extension (commands; reply with a `result`)
// ---------------------------------------------------------------------------

export interface PromptCommand {
	type: "prompt";
	id: string;
	sessionId?: string;
	text: string;
	images?: PromptImage[];
	deliverAs?: DeliverAs;
	expandPromptTemplates?: boolean;
}

export interface AbortCommand {
	type: "abort";
	id: string;
	sessionId?: string;
}

export interface SetModelCommand {
	type: "set_model";
	id: string;
	sessionId?: string;
	provider: string;
	modelId: string;
}

export interface SetThinkingCommand {
	type: "set_thinking";
	id: string;
	sessionId?: string;
	level: ThinkingLevel;
}

export interface CompactCommand {
	type: "compact";
	id: string;
	sessionId?: string;
	customInstructions?: string;
}

export interface GetSnapshotCommand {
	type: "get_snapshot";
	id: string;
	sessionId?: string;
}

export interface NewSessionCommand {
	type: "new_session";
	id: string;
	sessionId?: string;
}

export interface ReloadCommand {
	type: "reload";
	id: string;
	sessionId?: string;
}

/** Ask the terminal pi to quit (`ctx.shutdown()`); used by `POST /api/sessions/:id/close`. */
export interface QuitCommand {
	type: "quit";
	id: string;
	sessionId?: string;
}

/** Switch the terminal pi to another session file (`ctx.switchSession(file)`). */
export interface SwitchSessionCommand {
	type: "switch_session";
	id: string;
	sessionId?: string;
	/** Absolute path of the session file to switch to. */
	file: string;
}

export interface GetModelsCommand {
	type: "get_models";
	id: string;
	sessionId?: string;
}

export interface GetCommandsCommand {
	type: "get_commands";
	id: string;
	sessionId?: string;
}

export interface SetSessionNameCommand {
	type: "set_session_name";
	id: string;
	sessionId?: string;
	name: string;
}

export interface PingCommand {
	type: "ping";
	id: string;
	sessionId?: string;
}

export type DaemonCommand =
	| PromptCommand
	| AbortCommand
	| SetModelCommand
	| SetThinkingCommand
	| CompactCommand
	| GetSnapshotCommand
	| GetModelsCommand
	| GetCommandsCommand
	| SetSessionNameCommand
	| NewSessionCommand
	| ReloadCommand
	| QuitCommand
	| SwitchSessionCommand
	| PingCommand;

// ---------------------------------------------------------------------------
// Daemon → extension (notifications; no `id`, never answered with a `result`)
// ---------------------------------------------------------------------------

/**
 * The pi-web browser UI is (un)focused on this session — evidence for the
 * pi-focus extension (see PROTOCOL.md "Notifications"). Notifications carry no
 * `id` and are never answered; an older extension drops them because they have
 * no `id`.
 */
export interface WebFocusMessage {
	type: "web_focus";
	sessionId?: string;
	focused: boolean;
}

export type DaemonNotification = WebFocusMessage;

/** Hidden internal commands dispatched through `pi.sendUserMessage(..., { expandPromptTemplates: true })`. */
export const NEW_SESSION_INTERNAL_COMMAND = "pi-web-internal-new";
export const RELOAD_INTERNAL_COMMAND = "pi-web-internal-reload";
export const QUIT_INTERNAL_COMMAND = "pi-web-internal-quit";
export const SWITCH_SESSION_INTERNAL_COMMAND = "pi-web-internal-switch-session";

// ---------------------------------------------------------------------------
// Runtime guards
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export function isHandoffReason(value: unknown): value is HandoffReason {
	return typeof value === "string" && (HANDOFF_REASONS as readonly string[]).includes(value);
}

export function isDeliverAs(value: unknown): value is DeliverAs {
	return value === "steer" || value === "followUp";
}

export function isSlashCommandSource(value: unknown): value is SlashCommandSource {
	return value === "extension" || value === "prompt" || value === "skill";
}

/** Max characters of ONE queued message kept for display (the wire is display-only). */
export const MAX_QUEUE_ITEM_CHARS = 512;

// ---------------------------------------------------------------------------
// Socket path resolution
// ---------------------------------------------------------------------------

export interface SocketPathOptions {
	env?: Record<string, string | undefined>;
	configSocket?: string | null;
	uid?: number;
}

/**
 * Socket path precedence (PROTOCOL.md):
 *   1. PI_WEB_SOCKET env var (set and non-empty)
 *   2. config.socket (set and non-empty)
 *   3. $XDG_RUNTIME_DIR/pi-web/agent.sock when XDG_RUNTIME_DIR is absolute
 *   4. /tmp/pi-web-<uid>/agent.sock
 * The extension only connects; it never creates the directory or socket.
 */
export function resolveSocketPath(options: SocketPathOptions = {}): string {
	const env = options.env ?? process.env;
	const envSocket = env[SOCKET_ENV_VAR]?.trim();
	if (envSocket) return envSocket;

	const configSocket = typeof options.configSocket === "string" ? options.configSocket.trim() : "";
	if (configSocket) return configSocket;

	const xdg = env[XDG_RUNTIME_DIR_ENV_VAR]?.trim();
	if (xdg && xdg.startsWith("/")) return join(xdg, "pi-web", "agent.sock");

	const uid =
		typeof options.uid === "number" && Number.isFinite(options.uid)
			? Math.trunc(options.uid)
			: typeof process.getuid === "function"
				? process.getuid()
				: 0;
	return join("/tmp", `pi-web-${uid}`, "agent.sock");
}
