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
export const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
/**
 * `prompt` waits longer than every other command: pi answers it only once its
 * prompt preflight succeeds (auto-compaction check + `before_agent_start`
 * extensions), which can take far longer than a normal command on a big
 * session. Timing out is not a failure either — the message is already queued
 * in pi, so the command reports `disposition: "pending"` instead of an error.
 */
export const PROMPT_COMMAND_TIMEOUT_MS = 120_000;
export const COMPACT_COMMAND_TIMEOUT_MS = 600_000;
export const MODELS_COMMAND_TIMEOUT_MS = 10_000;

/** Default page size for `GET /api/sessions/:id/entries?limit=` (tail pages included). */
export const DEFAULT_ENTRY_PAGE_SIZE = 80;
/** Hard cap for `GET /api/sessions/:id/entries?limit=` (larger values clamp). */
export const MAX_ENTRY_PAGE_SIZE = 200;

/** Default tail window size for snapshots (`GET /api/sessions/:id`, SSE `snapshot` frames). */
export const DEFAULT_SNAPSHOT_TAIL_ENTRIES = 10;
/** Hard cap for `?tail=` on snapshots and `/stream` (larger values clamp). */
export const MAX_SNAPSHOT_TAIL_ENTRIES = 80;

/**
 * Byte budget for one snapshot tail window or one entries page. Entries whose
 * serialized size would exceed it are dropped from the OLD end (content is never
 * truncated); the response still carries `entriesBefore`/`entriesTruncated` so the
 * client can page further back.
 */
export const DEFAULT_ENTRY_RESPONSE_MAX_BYTES = 1024 * 1024;

/**
 * Per-entry text cap (方案 A): a single oversized TEXT field (tool result
 * content, `details` strings, `bashExecution.output`) is cut to this many UTF-8
 * bytes and the entry is marked `truncated: true` + `originalBytes`/`keptBytes`/
 * `entryRef`. Structured fields (ids, timestamps, tool names, args) and entries
 * below the cap are left untouched. Applied BEFORE the byte budget above, so the
 * budget is computed on the truncated sizes.
 */
export const MAX_ENTRY_TEXT_BYTES = 32 * 1024;

/**
 * Upper bound for one full-entry response (`GET /api/sessions/:id/entries/:ref/full`).
 * Larger entries are refused with `413 entry_too_large` instead of buffering an
 * unbounded payload in the daemon.
 */
export const MAX_ENTRY_FULL_BYTES = 16 * 1024 * 1024;

/** Per-session resume buffer bounds (bounded in both events and bytes). */
export const STREAM_RESUME_MAX_EVENTS = 200;
export const STREAM_RESUME_MAX_BYTES = 4 * 1024 * 1024;

/** Max inbound NDJSON frame accepted from an extension connection (snapshots can be large). */
export const MAX_EXTENSION_FRAME_BYTES = 256 * 1024 * 1024;
/** Max HTTP JSON request body accepted (prompt images are base64 in JSON). */
export const MAX_HTTP_BODY_BYTES = 64 * 1024 * 1024;

/** Bound for `tool_update.partial` (same rule as the extension bridge). */
export const MAX_TOOL_UPDATE_PREVIEW_CHARS = 8 * 1024;

/**
 * Pending-queue mirror (steer/follow-up messages pi has queued but not delivered
 * yet). The extension cannot subscribe to pi's own `queue_update` (session event
 * only, not exposed to extensions), so it mirrors the queue and emits it in the
 * same `{steering, followUp}` shape; display-only, hence bounded.
 */
export const MAX_QUEUE_ITEMS = 20;
export const MAX_QUEUE_ITEM_CHARS = 512;

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const COMPACTION_REASONS = ["manual", "threshold", "overflow"] as const;
export type CompactionReason = (typeof COMPACTION_REASONS)[number];
export interface CompactionInfo {
	reason: CompactionReason;
}
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export interface ModelRef {
	provider: string;
	id: string;
}

export interface ContextUsage {
	tokens: number | null;
	window: number;
	percent: number | null;
}

export interface CommandInfo {
	name: string;
	description?: string;
	source: string;
}

export type SessionSource = "live" | "starting";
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
	compaction: CompactionInfo | null;
	owner: SessionOwner;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsage | null;
	pid?: number;
	/** Only on `source: "starting"` placeholders: the launch token the daemon is waiting for. */
	launchToken?: string;
	error?: string | null;
}

/** Pending messages queued in pi, newest last (same shape as pi's `queue_update`). */
export interface SessionQueue {
	steering: string[];
	followUp: string[];
}

export interface StreamingDraft {
	messageTs: number | null;
	text: string;
	thinking: string;
}

/** Full-branch usage totals (structurally identical to web's `UsageSummary`). */
export interface UsageSummary {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	costTotal: number;
}

export interface SessionSnapshot {
	id: string;
	source: SessionSource;
	state: SessionState;
	compaction: CompactionInfo | null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsage | null;
	title: string;
	cwd: string;
	sessionFile: string | null;
	live: boolean;
	owner: SessionOwner;
	seq: number;
	/** Tail window of the active branch (or the full branch when it fits in the page size). */
	entries: unknown[];
	/** True when older entries exist before `entries[0]`. Emitted on every server-built snapshot. */
	entriesTruncated?: boolean;
	/** Opaque cursor for the next older page (points at `entries[0]`); null when no older entries. */
	entriesBefore?: string | null;
	/** Absolute active-branch index of `entries[0]`. */
	entriesStart?: number;
	/** Total number of entries on the active branch. */
	entryCount?: number;
	/** Authoritative usage totals over the FULL active branch. */
	usage?: UsageSummary | null;
	/** Pending steer/follow-up messages (extension-side mirror, display only). */
	queue?: SessionQueue;
	streaming: StreamingDraft | null;
	models: ModelRef[];
}

/** One replayed wire event in a `resume` stream bootstrap (`seq > since`). */
export interface SequencedWireEvent {
	seq: number;
	event: WireEvent;
}

/** Marker added to an entry whose text was cut (方案 A). */
export interface EntryTruncationMarker {
	truncated: true;
	/** UTF-8 bytes of the text fields before truncation (content + details strings). */
	originalBytes: number;
	/** UTF-8 bytes kept after truncation. */
	keptBytes: number;
	/** Opaque reference for `GET /api/sessions/:id/entries/:entryRef/full`. */
	entryRef: string;
}

/** Response of `GET /api/sessions/:id/entries/:entryRef/full` (untruncated entry). */
export interface SessionEntryFull {
	sessionId: string;
	/** The `entryRef` (or raw entry id) that was requested. */
	entryRef: string;
	/** Full entry exactly as stored on disk / held by the daemon (never truncated). */
	entry: unknown;
	/** Serialized UTF-8 size of the whole `entry` (not just its text fields). */
	entryBytes: number;
}

/** Response of `GET /api/sessions/:id/entries?before=<cursor>&limit=<n>`. */
export interface SessionEntriesPage {
	sessionId: string;
	/** Ascending root → leaf entries, immediately older than `before` (or the tail page). */
	entries: unknown[];
	/** Opaque cursor for the next older page; null when `hasMore` is false. */
	before: string | null;
	hasMore: boolean;
	/** Absolute active-branch index of `entries[0]`. */
	startIndex: number;
	/** Total active-branch entry count. */
	entryCount: number;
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

/**
 * `data.disposition` of an accepted command (WEB_PROTOCOL.md):
 * - `dispatched_unconfirmed`: pi acknowledged the command; completion arrives
 *   later as session events.
 * - `pending`: the wait for that acknowledgement timed out (pi was still in
 *   prompt preflight, or the daemon was still spawning the session), but the
 *   command reached pi and will be delivered — clients must NOT retry it.
 * - `switching`: `switch_session` was handed to the terminal pi; the actual
 *   switch arrives later as `hello.handoff` (new session id).
 */
export type CommandDisposition = "dispatched_unconfirmed" | "pending" | "switching";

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

export function isCompactionReason(value: unknown): value is CompactionReason {
	return typeof value === "string" && (COMPACTION_REASONS as readonly string[]).includes(value);
}

/** Normalizes `{reason}` compaction info; malformed/unknown values become null. */
export function sanitizeCompaction(value: unknown): CompactionInfo | null {
	if (!isRecord(value)) return null;
	return isCompactionReason(value.reason) ? { reason: value.reason } : null;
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

/** An empty pending queue (the value used when a snapshot carries none). */
export function emptyQueue(): SessionQueue {
	return { steering: [], followUp: [] };
}

/**
 * Normalizes a pending queue: a missing/malformed value becomes the empty queue
 * (so a snapshot from an older extension never produces a phantom queue), each
 * list is capped at `maxItems` and each item at `maxChars` characters.
 */
export function sanitizeQueue(
	value: unknown,
	options: { maxItems?: number; maxChars?: number } = {},
): SessionQueue {
	const maxItems = options.maxItems ?? MAX_QUEUE_ITEMS;
	const maxChars = options.maxChars ?? MAX_QUEUE_ITEM_CHARS;
	const list = (raw: unknown): string[] => {
		if (!Array.isArray(raw)) return [];
		const out: string[] = [];
		for (const item of raw) {
			if (typeof item !== "string") continue;
			out.push(item.length > maxChars ? item.slice(0, maxChars) : item);
			if (out.length >= maxItems) break;
		}
		return out;
	};
	if (!isRecord(value)) return emptyQueue();
	return { steering: list(value.steering), followUp: list(value.followUp) };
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
