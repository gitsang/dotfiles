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

/** Default local timeout for a bridged `ctx.ui` dialog (5 minutes). */
export const DEFAULT_UI_PROMPT_TIMEOUT_MS = 300_000;

export const DEFAULT_RECONNECT_BASE_MS = 500;
export const DEFAULT_RECONNECT_MAX_MS = 5000;

export const SOCKET_ENV_VAR = "PI_WEB_SOCKET";
export const XDG_RUNTIME_DIR_ENV_VAR = "XDG_RUNTIME_DIR";

export const UI_PROMPT_MODES = ["off", "web", "both"] as const;
export type UiPromptMode = (typeof UI_PROMPT_MODES)[number];

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const SNAPSHOT_REASONS = ["hello", "tree", "compact", "request"] as const;
export type SnapshotReason = (typeof SNAPSHOT_REASONS)[number];

export const UI_PROMPT_KINDS = ["confirm", "select", "input", "editor"] as const;
export type UiPromptKind = (typeof UI_PROMPT_KINDS)[number];

export const UI_PROMPT_SOURCES = ["web", "terminal", "timeout", "aborted"] as const;
export type UiPromptSource = (typeof UI_PROMPT_SOURCES)[number];

export const HANDOFF_REASONS = ["new", "resume", "fork", "reload"] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

export const NOTICE_LEVELS = ["info", "warning", "error"] as const;
export type NoticeLevel = (typeof NOTICE_LEVELS)[number];

export const WIDGET_PLACEMENTS = ["aboveEditor", "belowEditor"] as const;
export type WidgetPlacement = (typeof WIDGET_PLACEMENTS)[number];

export type EditorTextMode = "set" | "append";

export const COMMAND_SOURCES = ["extension", "prompt", "skill"] as const;
export type SlashCommandSource = (typeof COMMAND_SOURCES)[number];

/** Caps for one UI surface update (lines and UTF-8 bytes). */
export const MAX_SURFACE_LINES = 200;
export const MAX_SURFACE_BYTES = 64 * 1024;

export type SessionState = "idle" | "busy";
export type DeliverAs = "steer" | "followUp";
export type DeltaKind = "text" | "thinking";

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
	contextUsage: ContextUsageInfo | null;
}

export interface HelloMessage {
	type: "hello";
	proto: number;
	client: { name: string; version: string };
	session: SessionDescriptor;
	handoff?: HandoffPayload;
}

/** A widget as tracked by the extension (`lines` are plain text, ANSI stripped). */
export interface UiWidgetSurface {
	key: string;
	placement: WidgetPlacement;
	lines: string[];
}

/** Current plugin UI state mirrored from `ctx.ui` (PROTOCOL.md §UI surfaces). */
export interface UiSurfaces {
	/** `setStatus` map; key insertion order is preserved. */
	statuses: Record<string, string>;
	/** Widgets in set order; updating an existing key keeps its position. */
	widgets: UiWidgetSurface[];
	/** `setHeader` lines, or null when no custom header is set. */
	header: string[] | null;
	/** `setFooter` lines, or null when no custom footer is set. */
	footer: string[] | null;
	/** `setTitle` value, or null when unset. */
	windowTitle: string | null;
}

export function emptyUiSurfaces(): UiSurfaces {
	return { statuses: {}, widgets: [], header: null, footer: null, windowTitle: null };
}

export interface SnapshotMessage {
	type: "snapshot";
	sessionId: string;
	reason: SnapshotReason;
	entries: unknown[];
	leafId: string | null;
	state: SessionState;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsageInfo | null;
	title: string | null;
	sessionFile: string | null;
	/** Present when the UI surface bridge is active (TUI + `uiPrompt !== "off"`). */
	ui?: UiSurfaces;
}

export interface StateMessage {
	type: "state";
	sessionId: string;
	state: SessionState;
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

export interface UiPromptOutcome {
	answered: boolean;
	cancelled?: boolean;
	confirmed?: boolean;
	value?: string;
}

export interface UiPromptMessage {
	type: "ui_prompt";
	requestId: string;
	sessionId: string;
	kind: UiPromptKind;
	title: string;
	message?: string;
	options?: string[];
	placeholder?: string;
	prefill?: string;
	timeoutMs: number;
}

export interface UiPromptSettledMessage {
	type: "ui_prompt_settled";
	requestId: string;
	sessionId: string;
	outcome: UiPromptOutcome;
	source: UiPromptSource;
}

export interface NoticeMessage {
	type: "notice";
	sessionId: string;
	level: NoticeLevel;
	message: string;
}

export interface StatusMessage {
	type: "status";
	sessionId: string;
	key: string;
	/** null clears the key. */
	text: string | null;
}

export interface WidgetMessage {
	type: "widget";
	sessionId: string;
	key: string;
	placement: WidgetPlacement;
	/** null clears the key. */
	lines: string[] | null;
}

export interface HeaderMessage {
	type: "header";
	sessionId: string;
	/** null restores the built-in header. */
	lines: string[] | null;
}

export interface FooterMessage {
	type: "footer";
	sessionId: string;
	/** null restores the built-in footer. */
	lines: string[] | null;
}

export interface WindowTitleMessage {
	type: "window_title";
	sessionId: string;
	title: string | null;
}

export interface EditorTextMessage {
	type: "editor_text";
	sessionId: string;
	text: string;
	mode: EditorTextMode;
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
	| UiPromptMessage
	| UiPromptSettledMessage
	| NoticeMessage
	| StatusMessage
	| WidgetMessage
	| HeaderMessage
	| FooterMessage
	| WindowTitleMessage
	| EditorTextMessage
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

export interface UiPromptResultCommand {
	type: "ui_prompt_result";
	id: string;
	sessionId?: string;
	requestId: string;
	outcome: UiPromptOutcome;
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
	| UiPromptResultCommand
	| PingCommand;

/** Hidden internal commands dispatched through `pi.sendUserMessage(..., { expandPromptTemplates: true })`. */
export const NEW_SESSION_INTERNAL_COMMAND = "pi-web-internal-new";
export const RELOAD_INTERNAL_COMMAND = "pi-web-internal-reload";

// ---------------------------------------------------------------------------
// Runtime guards
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export function isUiPromptMode(value: unknown): value is UiPromptMode {
	return typeof value === "string" && (UI_PROMPT_MODES as readonly string[]).includes(value);
}

export function isHandoffReason(value: unknown): value is HandoffReason {
	return typeof value === "string" && (HANDOFF_REASONS as readonly string[]).includes(value);
}

export function isDeliverAs(value: unknown): value is DeliverAs {
	return value === "steer" || value === "followUp";
}

export function isWidgetPlacement(value: unknown): value is WidgetPlacement {
	return value === "aboveEditor" || value === "belowEditor";
}

export function normalizeNoticeLevel(value: unknown): NoticeLevel {
	return value === "warning" || value === "error" ? value : "info";
}

export function isSlashCommandSource(value: unknown): value is SlashCommandSource {
	return value === "extension" || value === "prompt" || value === "skill";
}

/**
 * Truncates `text` to at most `maxBytes` UTF-8 bytes without splitting a code
 * point. Used to bound UI surface payloads (64 KiB per update).
 */
export function truncateUtf8(text: string, maxBytes: number = MAX_SURFACE_BYTES): string {
	if (typeof text !== "string" || text.length === 0) return "";
	const limit = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : 0;
	if (limit === 0) return "";
	if (Buffer.byteLength(text, "utf8") <= limit) return text;
	let bytes = 0;
	let out = "";
	for (const char of text) {
		const size = Buffer.byteLength(char, "utf8");
		if (bytes + size > limit) break;
		out += char;
		bytes += size;
	}
	return out;
}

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
