/**
 * pi-web wire types shared by the daemon (WEB_PROTOCOL.md v1) and the
 * extension protocol shapes it forwards (PROTOCOL.md v1).
 *
 * Pure module: no I/O, no pi host imports.
 */

export const PROTO_VERSION = 1;
export const VERSION = "0.1.0";
export const SERVER_NAME = "pi-web";
export const DAEMON_CLIENT_NAME = "pi-web-daemon";
export const DAEMON_CLIENT_VERSION = VERSION;

export const DEFAULT_PORT = 7717;
export const DEFAULT_HOSTNAME = "0.0.0.0";
export const DEFAULT_HEARTBEAT_MS = 15_000;
export const DEFAULT_UI_PROMPT_TIMEOUT_MS = 300_000;
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
export const COMPACT_COMMAND_TIMEOUT_MS = 600_000;
export const MODELS_COMMAND_TIMEOUT_MS = 10_000;
/** Auto-resume on interaction: max wait for a spawned rpc child to become ready. */
export const AUTO_RESUME_TIMEOUT_MS = 15_000;
/** Daemon-owned sessions idle this long (no command, no SSE subscriber) are auto-stopped; 0 disables. */
export const DEFAULT_IDLE_TIMEOUT_MS = 600_000;

/** Max inbound NDJSON frame accepted from an extension connection (snapshots can be large). */
export const MAX_EXTENSION_FRAME_BYTES = 256 * 1024 * 1024;
/** Max HTTP JSON request body accepted (prompt images are base64 in JSON). */
export const MAX_HTTP_BODY_BYTES = 64 * 1024 * 1024;

/** Bound for `tool_update.partial` (same rule as the extension bridge). */
export const MAX_TOOL_UPDATE_PREVIEW_CHARS = 8 * 1024;

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export const UI_PROMPT_KINDS = ["confirm", "select", "input", "editor"] as const;
export type UiPromptKind = (typeof UI_PROMPT_KINDS)[number];

export const UI_PROMPT_SOURCES = ["web", "terminal", "timeout", "aborted"] as const;
export type UiPromptSource = (typeof UI_PROMPT_SOURCES)[number];

export interface ModelRef {
	provider: string;
	id: string;
}

export interface ContextUsage {
	tokens: number | null;
	window: number;
	percent: number | null;
}

export interface UiPromptRequest {
	requestId: string;
	kind: UiPromptKind;
	title: string;
	message?: string;
	options?: string[];
	placeholder?: string;
	prefill?: string;
	timeoutMs: number;
}

export interface UiPromptOutcome {
	answered: boolean;
	cancelled?: boolean;
	confirmed?: boolean;
	value?: string;
}

export type UiPlacement = "aboveEditor" | "belowEditor";
export type NoticeLevel = "info" | "warning" | "error";

export interface UiWidget {
	key: string;
	placement: UiPlacement;
	lines: string[];
}

/** Current plugin UI surfaces (PROTOCOL.md / WEB_PROTOCOL.md UiSurfaces). */
export interface UiSurfaces {
	statuses: Record<string, string>;
	widgets: UiWidget[];
	header: string[] | null;
	footer: string[] | null;
	windowTitle: string | null;
}

export interface CommandInfo {
	name: string;
	description?: string;
	source: string;
}

export type SessionSource = "live" | "daemon" | "history";
export type SessionState = "busy" | "idle" | "offline";
export type SessionOwner = "cli" | "daemon" | null;

export interface SessionSummary {
	id: string;
	sessionFile: string | null;
	cwd: string;
	title: string;
	project: string;
	createdAt: string;
	updatedAt: string;
	messageCount: number;
	source: SessionSource;
	live: boolean;
	state: SessionState;
	owner: SessionOwner;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsage | null;
	pid?: number;
	error?: string | null;
}

export interface StreamingDraft {
	messageTs: number | null;
	text: string;
	thinking: string;
}

export interface SessionSnapshot {
	id: string;
	source: SessionSource;
	state: SessionState;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsage | null;
	title: string;
	cwd: string;
	sessionFile: string | null;
	live: boolean;
	owner: SessionOwner;
	seq: number;
	entries: unknown[];
	streaming: StreamingDraft | null;
	pendingUiPrompts: UiPromptRequest[];
	models: ModelRef[];
	ui: UiSurfaces;
}

/** Wire event forwarded to browsers (PROTOCOL.md event shapes + sessionId). */
export interface WireEvent {
	type: string;
	sessionId: string;
	[key: string]: unknown;
}

export interface CommandResult {
	ok: boolean;
	error?: string;
	data?: unknown;
}

export interface StreamSubscriber {
	/** Named SSE `event` channel for live session events (`{seq, event}` payload). */
	send(event: string | null, data: unknown, id?: number): void;
	close(): void;
	readonly closed: boolean;
}

// ---------------------------------------------------------------------------
// Guards / sanitizers
// ---------------------------------------------------------------------------

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isThinkingLevel(value: unknown): value is ThinkingLevel {
	return typeof value === "string" && (THINKING_LEVELS as readonly string[]).includes(value);
}

export function isDeliverAs(value: unknown): value is "steer" | "followUp" {
	return value === "steer" || value === "followUp";
}

export function sanitizeModel(value: unknown): ModelRef | null {
	if (!isRecord(value)) return null;
	const provider = value.provider;
	const id = value.id;
	if (typeof provider !== "string" || provider.length === 0) return null;
	if (typeof id !== "string" || id.length === 0) return null;
	return { provider, id };
}

export function sanitizeModels(value: unknown): ModelRef[] {
	if (!Array.isArray(value)) return [];
	const out: ModelRef[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		const ref = sanitizeModel(item);
		if (!ref) continue;
		const key = `${ref.provider}\u0000${ref.id}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(ref);
	}
	return out;
}

export function sanitizeContextUsage(value: unknown): ContextUsage | null {
	if (!isRecord(value)) return null;
	const windowVal = value.window;
	if (typeof windowVal !== "number" || !Number.isFinite(windowVal) || windowVal < 0) return null;
	const tokens = typeof value.tokens === "number" && Number.isFinite(value.tokens) ? value.tokens : null;
	const percent = typeof value.percent === "number" && Number.isFinite(value.percent) ? value.percent : null;
	return { tokens, window: windowVal, percent };
}

export function sanitizeUiPromptRequest(raw: Record<string, unknown>): UiPromptRequest | null {
	const requestId = raw.requestId;
	const kind = raw.kind;
	if (typeof requestId !== "string" || requestId.length === 0) return null;
	if (typeof kind !== "string" || !(UI_PROMPT_KINDS as readonly string[]).includes(kind)) return null;
	const req: UiPromptRequest = {
		requestId,
		kind: kind as UiPromptKind,
		title: typeof raw.title === "string" ? raw.title : "",
		timeoutMs:
			typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
				? Math.trunc(raw.timeoutMs)
				: DEFAULT_UI_PROMPT_TIMEOUT_MS,
	};
	if (typeof raw.message === "string") req.message = raw.message;
	if (Array.isArray(raw.options)) req.options = raw.options.filter((o): o is string => typeof o === "string");
	if (typeof raw.placeholder === "string") req.placeholder = raw.placeholder;
	if (typeof raw.prefill === "string") req.prefill = raw.prefill;
	return req;
}

export function sanitizeUiPromptOutcome(value: unknown): UiPromptOutcome {
	const outcome: UiPromptOutcome = { answered: isRecord(value) && value.answered === true };
	if (!isRecord(value)) return outcome;
	if (value.cancelled === true) outcome.cancelled = true;
	if (typeof value.confirmed === "boolean") outcome.confirmed = value.confirmed;
	if (typeof value.value === "string") outcome.value = value.value;
	return outcome;
}

export function sanitizeUiPromptSource(value: unknown): UiPromptSource {
	return typeof value === "string" && (UI_PROMPT_SOURCES as readonly string[]).includes(value)
		? (value as UiPromptSource)
		: "web";
}

export function sanitizeNoticeLevel(value: unknown): NoticeLevel {
	return value === "warning" || value === "error" || value === "info" ? value : "info";
}

export function sanitizeUiPlacement(value: unknown): UiPlacement {
	return value === "belowEditor" ? "belowEditor" : "aboveEditor";
}

export function emptyUiSurfaces(): UiSurfaces {
	return { statuses: {}, widgets: [], header: null, footer: null, windowTitle: null };
}

export function cloneUiSurfaces(ui: UiSurfaces): UiSurfaces {
	const statuses: Record<string, string> = {};
	for (const [key, text] of Object.entries(ui.statuses)) statuses[key] = text;
	return {
		statuses,
		widgets: ui.widgets.map((widget) => ({ key: widget.key, placement: widget.placement, lines: widget.lines.slice() })),
		header: ui.header ? ui.header.slice() : null,
		footer: ui.footer ? ui.footer.slice() : null,
		windowTitle: ui.windowTitle,
	};
}

/** Returns the array when every element is a string, else null. */
export function sanitizeStringLines(value: unknown): string[] | null {
	if (!Array.isArray(value)) return null;
	const out: string[] = [];
	for (const item of value) {
		if (typeof item !== "string") return null;
		out.push(item);
	}
	return out;
}

/** Defensive normalization of a `UiSurfaces` value (invalid fields fall back to empty). */
export function sanitizeUiSurfaces(value: unknown): UiSurfaces {
	const out = emptyUiSurfaces();
	if (!isRecord(value)) return out;
	if (isRecord(value.statuses)) {
		for (const [key, text] of Object.entries(value.statuses)) {
			if (typeof text === "string") out.statuses[key] = text;
		}
	}
	if (Array.isArray(value.widgets)) {
		const seen = new Set<string>();
		for (const item of value.widgets) {
			if (!isRecord(item)) continue;
			const key = item.key;
			if (typeof key !== "string" || key.length === 0 || seen.has(key)) continue;
			const lines = sanitizeStringLines(item.lines) ?? [];
			seen.add(key);
			out.widgets.push({ key, placement: sanitizeUiPlacement(item.placement), lines });
		}
	}
	const header = sanitizeStringLines(value.header);
	if (header) out.header = header;
	const footer = sanitizeStringLines(value.footer);
	if (footer) out.footer = footer;
	if (typeof value.windowTitle === "string") out.windowTitle = value.windowTitle;
	return out;
}

/** Normalizes a command list (extension / RPC `get_commands`): keeps name/description/source only. */
export function sanitizeCommands(value: unknown): CommandInfo[] {
	if (!Array.isArray(value)) return [];
	const out: CommandInfo[] = [];
	const seen = new Set<string>();
	for (const item of value) {
		if (!isRecord(item)) continue;
		const name = item.name;
		if (typeof name !== "string" || name.length === 0 || seen.has(name)) continue;
		seen.add(name);
		const command: CommandInfo = {
			name,
			source: typeof item.source === "string" && item.source.length > 0 ? item.source : "extension",
		};
		if (typeof item.description === "string" && item.description.length > 0) command.description = item.description;
		out.push(command);
	}
	return out;
}

export function boundToolPartial(partial: unknown, maxChars: number = MAX_TOOL_UPDATE_PREVIEW_CHARS): unknown {
	if (partial === undefined) return undefined;
	let serialized: string | undefined;
	try {
		serialized = JSON.stringify(partial);
	} catch {
		return { truncated: true, preview: "[unserializable]" };
	}
	if (typeof serialized !== "string") return { truncated: true, preview: "[unserializable]" };
	if (serialized.length <= maxChars) return partial;
	return { truncated: true, preview: serialized.slice(0, maxChars) };
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** Extracts displayable text from a message content value (string or block array). */
export function extractMessageText(message: unknown): string {
	if (typeof message === "string") return message;
	if (!isRecord(message)) return "";
	const content = message.content;
	if (typeof content === "string") return content;
	if (Array.isArray(content)) {
		const parts: string[] = [];
		for (const block of content) {
			if (typeof block === "string") parts.push(block);
			else if (isRecord(block) && block.type === "text" && typeof block.text === "string") parts.push(block.text);
		}
		return parts.join(" ");
	}
	return "";
}

/** Collapses whitespace/newlines and truncates to ~max chars with an ellipsis. */
export function previewText(text: string, max = 80): string {
	const collapsed = text.replace(/\s+/g, " ").trim();
	if (collapsed.length <= max) return collapsed;
	return `${collapsed.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** First user-message preview among session entries (file/branch order). */
export function firstUserPreview(entries: unknown[], max = 80): string | null {
	for (const entry of entries) {
		if (!isRecord(entry) || entry.type !== "message") continue;
		const message = entry.message;
		if (!isRecord(message) || message.role !== "user") continue;
		const text = extractMessageText(message);
		const preview = previewText(text, max);
		if (preview.length > 0) return preview;
	}
	return null;
}

/** Counts user-visible messages in raw session entries (system prompt entries excluded). */
export function countMessages(entries: unknown[]): number {
	let count = 0;
	for (const entry of entries) {
		if (!isRecord(entry) || entry.type !== "message") continue;
		const message = entry.message;
		if (isRecord(message) && message.role === "system") continue;
		count += 1;
	}
	return count;
}

export function projectName(cwd: string): string {
	const trimmed = cwd.replace(/\/+$/, "");
	if (!trimmed) return "";
	const idx = trimmed.lastIndexOf("/");
	const base = idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
	return base || trimmed;
}

export function basenameOf(path: string): string {
	const trimmed = path.replace(/\/+$/, "");
	if (!trimmed) return "";
	const idx = trimmed.lastIndexOf("/");
	return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

export function randomId(prefix = "id"): string {
	return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}
