/**
 * On-demand session entry paging helpers (WEB_PROTOCOL.md):
 * tail windows for snapshots, opaque cursors and backward page slicing over
 * the active branch, per-entry text truncation (方案 A) plus full-branch usage
 * summarization.
 *
 * Pure module: no I/O, no pi host imports.
 */

import {
	DEFAULT_ENTRY_PAGE_SIZE,
	DEFAULT_ENTRY_RESPONSE_MAX_BYTES,
	DEFAULT_SNAPSHOT_TAIL_ENTRIES,
	MAX_ENTRY_PAGE_SIZE,
	MAX_ENTRY_TEXT_BYTES,
	MAX_SNAPSHOT_TAIL_ENTRIES,
	isRecord,
	type SessionEntriesPage,
	type UsageSummary,
} from "./wire.ts";

export interface EntryWindow {
	entries: unknown[];
	entriesTruncated: boolean;
	entriesBefore: string | null;
	entriesStart: number;
	entryCount: number;
}

export type EntryCursor = { id: string } | { i: number };

export type EntryPageResult =
	| { ok: true; page: SessionEntriesPage }
	| { ok: false; error: "cursor_stale" };

export interface EntryPageOptions {
	sessionId: string;
	/** Opaque cursor from a previous snapshot/page; absent/null → tail page. */
	before?: string | null;
	/** Raw `limit` query value (string or number); defaults/caps are applied here. */
	limit?: string | number | null;
	/** Serialized byte budget for the page (default DEFAULT_ENTRY_RESPONSE_MAX_BYTES). */
	maxBytes?: string | number | null;
	/** Per-entry text cap (default MAX_ENTRY_TEXT_BYTES); injected by tests. */
	maxTextBytes?: number | null;
}

// ---------------------------------------------------------------------------
// Usage totals (structurally identical to web/src/entries.ts summarizeUsage)
// ---------------------------------------------------------------------------

export function emptyUsage(): UsageSummary {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 };
}

function readUsageSummary(raw: unknown): UsageSummary | null {
	if (!isRecord(raw)) return null;
	const num = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
	const cost = isRecord(raw.cost) ? raw.cost : {};
	const input = num(raw.input);
	const output = num(raw.output);
	const cacheRead = num(raw.cacheRead);
	const cacheWrite = num(raw.cacheWrite);
	const totalTokens = num(raw.totalTokens) || input + output + cacheRead + cacheWrite;
	const costTotal = num(cost.total);
	if (totalTokens === 0 && costTotal === 0) return null;
	return { input, output, cacheRead, cacheWrite, totalTokens, costTotal };
}

export function addUsage(a: UsageSummary | null | undefined, b: UsageSummary | null | undefined): UsageSummary {
	const base = a ?? emptyUsage();
	if (!b) return { ...base };
	return {
		input: base.input + b.input,
		output: base.output + b.output,
		cacheRead: base.cacheRead + b.cacheRead,
		cacheWrite: base.cacheWrite + b.cacheWrite,
		totalTokens: base.totalTokens + b.totalTokens,
		costTotal: base.costTotal + b.costTotal,
	};
}

/**
 * Full-branch usage totals: assistant messages, tool-result nested usage and
 * standalone `usage` / `compaction` / `branch_summary` entries.
 */
export function summarizeUsage(entries: unknown): UsageSummary {
	let total = emptyUsage();
	if (!Array.isArray(entries)) return total;
	for (const raw of entries) {
		if (!isRecord(raw)) continue;
		if (raw.type === "message" && isRecord(raw.message)) {
			const role = raw.message.role;
			if (role === "assistant" || role === "toolResult") {
				total = addUsage(total, readUsageSummary(raw.message.usage));
			}
		} else if (raw.type === "usage" || raw.type === "compaction" || raw.type === "branch_summary") {
			total = addUsage(total, readUsageSummary(raw.usage));
		}
	}
	return total;
}

// ---------------------------------------------------------------------------
// Limit normalization
// ---------------------------------------------------------------------------

/** Clamps `limit` to 1..MAX_ENTRY_PAGE_SIZE; invalid/<=0/absent → DEFAULT_ENTRY_PAGE_SIZE. */
export function normalizeEntryPageSize(raw: unknown): number {
	return normalizeBounded(raw, DEFAULT_ENTRY_PAGE_SIZE, MAX_ENTRY_PAGE_SIZE);
}

/**
 * Clamps a snapshot `?tail=` value to 1..MAX_SNAPSHOT_TAIL_ENTRIES; absent,
 * invalid or `<= 0` falls back to DEFAULT_SNAPSHOT_TAIL_ENTRIES.
 */
export function normalizeSnapshotTail(raw: unknown): number {
	return normalizeBounded(raw, DEFAULT_SNAPSHOT_TAIL_ENTRIES, MAX_SNAPSHOT_TAIL_ENTRIES);
}

/** Raw `maxBytes` → byte budget; absent/invalid/<=0 → DEFAULT_ENTRY_RESPONSE_MAX_BYTES. */
function normalizeMaxBytes(raw: unknown): number {
	let value: number;
	if (typeof raw === "number") value = raw;
	else if (typeof raw === "string" && raw.trim().length > 0) value = Number(raw.trim());
	else return DEFAULT_ENTRY_RESPONSE_MAX_BYTES;
	if (!Number.isFinite(value)) return DEFAULT_ENTRY_RESPONSE_MAX_BYTES;
	const int = Math.trunc(value);
	if (int <= 0) return DEFAULT_ENTRY_RESPONSE_MAX_BYTES;
	return int;
}

function normalizeBounded(raw: unknown, fallback: number, max: number): number {
	let value: number;
	if (typeof raw === "number") value = raw;
	else if (typeof raw === "string" && raw.trim().length > 0) value = Number(raw.trim());
	else return fallback;
	if (!Number.isFinite(value)) return fallback;
	const int = Math.trunc(value);
	if (int <= 0) return fallback;
	return Math.min(max, Math.max(1, int));
}

// ---------------------------------------------------------------------------
// Opaque cursors (base64url JSON: {id} for tree entries, {i} for legacy no-id)
// ---------------------------------------------------------------------------

function encodeCursorPayload(payload: unknown): string {
	return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

/** Cursor pointing at `entry` (the first entry of a page) at `absoluteIndex` from root. */
export function encodeEntryCursor(entry: unknown, absoluteIndex: number): string {
	if (isRecord(entry) && typeof entry.id === "string" && entry.id.length > 0) {
		return encodeCursorPayload({ id: entry.id });
	}
	return encodeCursorPayload({ i: absoluteIndex });
}

export function decodeEntryCursor(cursor: string): EntryCursor | null {
	if (typeof cursor !== "string" || cursor.length === 0) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
	} catch {
		return null;
	}
	if (!isRecord(parsed)) return null;
	if (typeof parsed.id === "string" && parsed.id.length > 0) return { id: parsed.id };
	if (typeof parsed.i === "number" && Number.isInteger(parsed.i) && parsed.i >= 0) return { i: parsed.i };
	return null;
}

/**
 * Resolves a cursor to its absolute index in the current active branch, or
 * null when it cannot be resolved (malformed, missing id, out-of-range index).
 */
export function resolveEntryCursor(entries: unknown[], cursor: string): number | null {
	const decoded = decodeEntryCursor(cursor);
	if (!decoded) return null;
	if ("id" in decoded) {
		for (let index = 0; index < entries.length; index += 1) {
			const entry = entries[index];
			if (isRecord(entry) && typeof entry.id === "string" && entry.id === decoded.id) return index;
		}
		return null;
	}
	if (decoded.i >= entries.length) return null;
	return decoded.i;
}

/**
 * Resolves an `entryRef` (the opaque ref from a truncation marker, or any entry
 * cursor) to its entry. A raw `entry.id` is accepted as well, so callers can
 * pass an id straight from the wire/debugging tools. `null` when it resolves to
 * nothing on the current active branch.
 */
export function findEntryByRef(entries: unknown[], entryRef: string): { entry: unknown; index: number } | null {
	if (typeof entryRef !== "string" || entryRef.length === 0) return null;
	const index = resolveEntryCursor(entries, entryRef);
	if (index !== null) return { entry: entries[index], index };
	for (let i = 0; i < entries.length; i += 1) {
		const entry = entries[i];
		if (isRecord(entry) && typeof entry.id === "string" && entry.id === entryRef) return { entry, index: i };
	}
	return null;
}

// ---------------------------------------------------------------------------
// Per-entry text truncation (方案 A)
// ---------------------------------------------------------------------------

/** Recursion guard for `details` walks (session entries are shallow JSON). */
const MAX_DETAILS_DEPTH = 8;

interface TruncationState {
	originalBytes: number;
	keptBytes: number;
	changed: boolean;
}

function normalizeMaxTextBytes(raw: unknown): number {
	if (typeof raw === "number" && Number.isFinite(raw)) {
		const int = Math.trunc(raw);
		if (int > 0) return int;
	}
	return MAX_ENTRY_TEXT_BYTES;
}

/**
 * Cuts `text` to at most `maxBytes` UTF-8 bytes without splitting a multi-byte
 * character (the prefix never ends in a partial code point, so no U+FFFD garbage
 * appears). Returns `text` unchanged when it already fits.
 */
export function cutTextBytes(text: string, maxBytes: number): string {
	if (typeof text !== "string" || text.length === 0) return "";
	const limit = Number.isFinite(maxBytes) ? Math.trunc(maxBytes) : 0;
	if (limit <= 0) return "";
	if (Buffer.byteLength(text, "utf8") <= limit) return text;
	const buf = Buffer.from(text, "utf8").subarray(0, limit);
	let end = buf.length;
	let index = end - 1;
	// Walk back over UTF-8 continuation bytes (10xxxxxx) to the last lead byte.
	while (index >= 0 && (buf[index] & 0xc0) === 0x80) index -= 1;
	if (index >= 0) {
		const lead = buf[index];
		const length = lead < 0x80 ? 1 : lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
		// The sequence starting at `index` does not fit completely → drop it.
		if (index + length > end) end = index;
	}
	return buf.subarray(0, end).toString("utf8");
}

function cutString(value: string, maxBytes: number, state: TruncationState): string {
	const bytes = Buffer.byteLength(value, "utf8");
	if (bytes <= maxBytes) return value;
	const kept = cutTextBytes(value, maxBytes);
	state.originalBytes += bytes;
	state.keptBytes += Buffer.byteLength(kept, "utf8");
	state.changed = true;
	return kept;
}

/**
 * Message `content`: a string or a block array. Text blocks share ONE byte
 * budget (earlier blocks keep their bytes), non-text blocks (images) are kept.
 */
function cutContent(content: unknown, maxBytes: number, state: TruncationState): unknown {
	if (typeof content === "string") return cutString(content, maxBytes, state);
	if (!Array.isArray(content)) return content;
	let remaining = maxBytes;
	let changed = false;
	const out = content.map((block) => {
		const text =
			typeof block === "string"
				? block
				: isRecord(block) && block.type === "text" && typeof block.text === "string"
					? block.text
					: null;
		if (text === null) return block;
		const bytes = Buffer.byteLength(text, "utf8");
		if (bytes <= remaining) {
			remaining -= bytes;
			return block;
		}
		const kept = cutTextBytes(text, remaining);
		remaining = 0;
		state.originalBytes += bytes;
		state.keptBytes += Buffer.byteLength(kept, "utf8");
		state.changed = true;
		changed = true;
		return typeof block === "string" ? kept : { ...(block as Record<string, unknown>), text: kept };
	});
	return changed ? out : content;
}

/** Cuts oversized strings inside a JSON value (`details`), keeping its shape. */
function cutStringsIn(value: unknown, maxBytes: number, state: TruncationState, depth = 0): unknown {
	if (typeof value === "string") return cutString(value, maxBytes, state);
	if (depth >= MAX_DETAILS_DEPTH) return value;
	if (Array.isArray(value)) {
		let changed = false;
		const out = value.map((item) => {
			const next = cutStringsIn(item, maxBytes, state, depth + 1);
			if (next !== item) changed = true;
			return next;
		});
		return changed ? out : value;
	}
	if (isRecord(value)) {
		let changed = false;
		const out: Record<string, unknown> = {};
		for (const [key, item] of Object.entries(value)) {
			const next = cutStringsIn(item, maxBytes, state, depth + 1);
			if (next !== item) changed = true;
			out[key] = next;
		}
		return changed ? out : value;
	}
	return value;
}

/**
 * Cuts the oversized TEXT fields of one entry and marks the copy:
 * `truncated: true`, `originalBytes` (total bytes of the cut text fields),
 * `keptBytes` and `entryRef` (opaque ref for the on-demand full entry).
 *
 * Truncated fields: `toolResult` content text (string or text blocks) and
 * oversized strings inside `toolResult` `details`; `bashExecution` `output`.
 * Everything else — ids, timestamps, tool name, toolCallId, args (`toolCall`
 * arguments), roles, usage — is never touched, and an entry that already fits
 * is returned AS IS (same object, no marker, unchanged wire shape).
 */
export function truncateEntryText(entry: unknown, entryRef: string, maxTextBytes: number = MAX_ENTRY_TEXT_BYTES): unknown {
	if (!isRecord(entry)) return entry;
	const message = isRecord(entry.message) ? entry.message : null;
	if (!message) return entry;
	const max = normalizeMaxTextBytes(maxTextBytes);
	const state: TruncationState = { originalBytes: 0, keptBytes: 0, changed: false };
	let nextMessage = message;
	if (message.role === "toolResult") {
		if (message.content !== undefined) {
			const content = cutContent(message.content, max, state);
			if (content !== message.content) nextMessage = { ...nextMessage, content };
		}
		if (message.details !== undefined) {
			const details = cutStringsIn(message.details, max, state);
			if (details !== message.details) nextMessage = { ...nextMessage, details };
		}
	} else if (message.role === "bashExecution" && typeof message.output === "string") {
		const output = cutString(message.output, max, state);
		if (output !== message.output) nextMessage = { ...nextMessage, output };
	}
	if (!state.changed) return entry;
	return {
		...entry,
		message: nextMessage,
		truncated: true,
		originalBytes: state.originalBytes,
		keptBytes: state.keptBytes,
		entryRef,
	};
}

/** Truncated copies for `entries[start..end)`; entries that already fit stay identical. */
function shapeEntries(entries: unknown[], start: number, end: number, maxTextBytes: number): unknown[] {
	const out = entries.slice();
	for (let index = start; index < end; index += 1) {
		out[index] = truncateEntryText(entries[index], encodeEntryCursor(entries[index], index), maxTextBytes);
	}
	return out;
}

// ---------------------------------------------------------------------------
// Byte budget (content is bounded per entry, then entries are dropped from the old end)
// ---------------------------------------------------------------------------

/** Serialized UTF-8 size of a JSON value (0 when it cannot be serialized). */
export function jsonByteSize(value: unknown): number {
	try {
		const json = JSON.stringify(value ?? null);
		return typeof json === "string" ? Buffer.byteLength(json, "utf8") : 0;
	} catch {
		return 0;
	}
}

/**
 * First index of the suffix of `entries[start..end)` that fits `maxBytes`.
 * At least one entry (the newest) is always kept so paging always progresses,
 * even when that single entry exceeds the budget.
 */
export function budgetStartIndex(entries: unknown[], start: number, end: number, maxBytes: number): number {
	const budget = normalizeMaxBytes(maxBytes);
	let index = end;
	let total = 0;
	while (index > start) {
		const size = jsonByteSize(entries[index - 1]);
		if (index < end && total + size > budget) break;
		total += size;
		index -= 1;
	}
	return index;
}

// ---------------------------------------------------------------------------
// Tail window / page slicing
// ---------------------------------------------------------------------------

/**
 * Tail window of the active branch (what snapshots carry): the last `limit`
 * entries with per-entry text capped at `maxTextBytes`, further trimmed from
 * the old end until the truncated window fits `maxBytes`.
 */
export function sliceTailWindow(
	entries: unknown[],
	limit: number | string | null = DEFAULT_SNAPSHOT_TAIL_ENTRIES,
	maxBytes: number | string | null = DEFAULT_ENTRY_RESPONSE_MAX_BYTES,
	maxTextBytes: number = MAX_ENTRY_TEXT_BYTES,
): EntryWindow {
	const pageSize = normalizeSnapshotTail(limit);
	const entryCount = entries.length;
	const limitStart = Math.max(0, entryCount - pageSize);
	// 方案 A runs first: a single huge tool result must not crowd the window out
	// of cheap entries, and the budget must be computed on the truncated sizes.
	const shaped = shapeEntries(entries, limitStart, entryCount, maxTextBytes);
	const start = budgetStartIndex(shaped, limitStart, entryCount, normalizeMaxBytes(maxBytes));
	const hasOlder = start > 0;
	return {
		entries: shaped.slice(start, entryCount),
		entriesTruncated: hasOlder,
		entriesBefore: hasOlder ? encodeEntryCursor(shaped[start], start) : null,
		entriesStart: start,
		entryCount,
	};
}

/** One page of active-branch entries: tail page when `before` is omitted, else pages backwards. */
export function buildEntriesPage(entries: unknown[], options: EntryPageOptions): EntryPageResult {
	const limit = normalizeEntryPageSize(options.limit);
	const entryCount = entries.length;
	let end: number;
	const before = options.before;
	if (before === undefined || before === null || before === "") {
		end = entryCount;
	} else {
		const index = resolveEntryCursor(entries, before);
		if (index === null) return { ok: false, error: "cursor_stale" };
		end = index;
	}
	const limitStart = Math.max(0, end - limit);
	const shaped = shapeEntries(entries, limitStart, end, normalizeMaxTextBytes(options.maxTextBytes));
	const start = budgetStartIndex(shaped, limitStart, end, normalizeMaxBytes(options.maxBytes));
	const hasMore = start > 0;
	const pageEntries = shaped.slice(start, end);
	const page: SessionEntriesPage = {
		sessionId: options.sessionId,
		entries: pageEntries,
		before: hasMore ? encodeEntryCursor(shaped[start], start) : null,
		hasMore,
		startIndex: start,
		entryCount,
	};
	return { ok: true, page };
}
