/**
 * On-demand session entry paging helpers (WEB_PROTOCOL.md):
 * tail windows for snapshots, opaque cursors and backward page slicing over
 * the active branch, plus full-branch usage summarization.
 *
 * Pure module: no I/O, no pi host imports.
 */

import {
	DEFAULT_ENTRY_PAGE_SIZE,
	MAX_ENTRY_PAGE_SIZE,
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
	let value: number;
	if (typeof raw === "number") value = raw;
	else if (typeof raw === "string" && raw.trim().length > 0) value = Number(raw.trim());
	else return DEFAULT_ENTRY_PAGE_SIZE;
	if (!Number.isFinite(value)) return DEFAULT_ENTRY_PAGE_SIZE;
	const int = Math.trunc(value);
	if (int <= 0) return DEFAULT_ENTRY_PAGE_SIZE;
	return Math.min(MAX_ENTRY_PAGE_SIZE, Math.max(1, int));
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

// ---------------------------------------------------------------------------
// Tail window / page slicing
// ---------------------------------------------------------------------------

/** Tail window of the active branch (what snapshots carry). */
export function sliceTailWindow(entries: unknown[], limit: number = DEFAULT_ENTRY_PAGE_SIZE): EntryWindow {
	const pageSize = normalizeEntryPageSize(limit);
	const entryCount = entries.length;
	const start = Math.max(0, entryCount - pageSize);
	const hasOlder = start > 0;
	return {
		entries: entries.slice(start, entryCount),
		entriesTruncated: hasOlder,
		entriesBefore: hasOlder ? encodeEntryCursor(entries[start], start) : null,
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
	const start = Math.max(0, end - limit);
	const hasMore = start > 0;
	const pageEntries = entries.slice(start, end);
	const page: SessionEntriesPage = {
		sessionId: options.sessionId,
		entries: pageEntries,
		before: hasMore ? encodeEntryCursor(entries[start], start) : null,
		hasMore,
		startIndex: start,
		entryCount,
	};
	return { ok: true, page };
}
