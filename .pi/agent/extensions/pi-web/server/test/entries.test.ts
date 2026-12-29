import test from "node:test";
import assert from "node:assert/strict";
import {
	buildEntriesPage,
	decodeEntryCursor,
	encodeEntryCursor,
	normalizeEntryPageSize,
	resolveEntryCursor,
	sliceTailWindow,
	summarizeUsage,
} from "../src/entries.ts";
import { DEFAULT_ENTRY_PAGE_SIZE, MAX_ENTRY_PAGE_SIZE } from "../src/wire.ts";

function numberedEntries(count: number): Array<{ type: string; id: string; parentId: string | null; message: { role: string; content: string } }> {
	const entries = [];
	for (let index = 0; index < count; index += 1) {
		entries.push({
			type: "message",
			id: `e${index}`,
			parentId: index === 0 ? null : `e${index - 1}`,
			message: { role: "user", content: `message ${index}` },
		});
	}
	return entries;
}

function legacyEntries(count: number): Array<{ type: string; message: { role: string; content: string } }> {
	const entries = [];
	for (let index = 0; index < count; index += 1) {
		entries.push({ type: "message", message: { role: "user", content: `legacy ${index}` } });
	}
	return entries;
}

test("normalizeEntryPageSize clamps to 1..MAX and falls back to default for invalid input", () => {
	assert.equal(DEFAULT_ENTRY_PAGE_SIZE, 80);
	assert.equal(MAX_ENTRY_PAGE_SIZE, 200);
	for (const invalid of [undefined, null, "", "   ", "abc", "12abc", 0, -1, -100, NaN, Number.POSITIVE_INFINITY, {}]) {
		assert.equal(normalizeEntryPageSize(invalid), DEFAULT_ENTRY_PAGE_SIZE, `expected default for ${String(invalid)}`);
	}
	assert.equal(normalizeEntryPageSize("1"), 1);
	assert.equal(normalizeEntryPageSize(1), 1);
	assert.equal(normalizeEntryPageSize("37"), 37);
	assert.equal(normalizeEntryPageSize("80.9"), 80);
	assert.equal(normalizeEntryPageSize("200"), 200);
	assert.equal(normalizeEntryPageSize("201"), MAX_ENTRY_PAGE_SIZE);
	assert.equal(normalizeEntryPageSize("9999"), MAX_ENTRY_PAGE_SIZE);
	assert.equal(normalizeEntryPageSize(500), MAX_ENTRY_PAGE_SIZE);
});

test("entry cursors encode/decode ids and legacy index fallback", () => {
	const withId = encodeEntryCursor({ type: "message", id: "entry-42" }, 7);
	const decodedId = decodeEntryCursor(withId);
	assert.deepEqual(decodedId, { id: "entry-42" });
	// base64url JSON payload
	assert.deepEqual(JSON.parse(Buffer.from(withId, "base64url").toString("utf8")), { id: "entry-42" });

	const noId = encodeEntryCursor({ type: "message", message: { role: "user" } }, 7);
	assert.deepEqual(decodeEntryCursor(noId), { i: 7 });
	assert.deepEqual(JSON.parse(Buffer.from(noId, "base64url").toString("utf8")), { i: 7 });

	const emptyId = encodeEntryCursor({ type: "message", id: "", message: {} }, 3);
	assert.deepEqual(decodeEntryCursor(emptyId), { i: 3 });

	for (const malformed of ["", "garbage", "!!!", Buffer.from("not-json").toString("base64url"), Buffer.from("[]").toString("base64url"), Buffer.from(JSON.stringify({ id: "" })).toString("base64url"), Buffer.from(JSON.stringify({ i: -1 })).toString("base64url"), Buffer.from(JSON.stringify({ i: 1.5 })).toString("base64url")]) {
		assert.equal(decodeEntryCursor(malformed), null, `expected null for ${JSON.stringify(malformed)}`);
	}
});

test("resolveEntryCursor resolves ids and absolute indexes; reports stale cursors", () => {
	const entries = numberedEntries(10);
	assert.equal(resolveEntryCursor(entries, encodeEntryCursor(entries[4], 4)), 4);
	assert.equal(resolveEntryCursor(entries, encodeEntryCursor({ message: {} }, 9)), 9);
	assert.equal(resolveEntryCursor(entries, "garbage"), null);
	// id not in the branch
	assert.equal(resolveEntryCursor(entries, encodeEntryCursor({ id: "missing" }, 0)), null);
	// index out of range for legacy cursors
	assert.equal(resolveEntryCursor(entries, encodeEntryCursor({ message: {} }, 10)), null);
	assert.equal(resolveEntryCursor([], encodeEntryCursor({ message: {} }, 0)), null);
});

test("sliceTailWindow returns the tail window and cursor to the next older page", () => {
	const entries = numberedEntries(100);
	const window = sliceTailWindow(entries);
	assert.equal(window.entryCount, 100);
	assert.equal(window.entriesStart, 20);
	assert.equal(window.entries.length, 80);
	assert.equal((window.entries[0] as any).id, "e20");
	assert.equal((window.entries[79] as any).id, "e99");
	assert.equal(window.entriesTruncated, true);
	assert.deepEqual(decodeEntryCursor(window.entriesBefore!), { id: "e20" });

	const small = numberedEntries(3);
	const full = sliceTailWindow(small);
	assert.equal(full.entryCount, 3);
	assert.equal(full.entriesStart, 0);
	assert.equal(full.entries.length, 3);
	assert.equal(full.entriesTruncated, false);
	assert.equal(full.entriesBefore, null);

	const empty = sliceTailWindow([]);
	assert.deepEqual(empty, { entries: [], entriesTruncated: false, entriesBefore: null, entriesStart: 0, entryCount: 0 });

	// custom limit is normalized/clamped too (clamps to 200, branch only has 100 entries here)
	const limited = sliceTailWindow(entries, 500);
	assert.equal(limited.entries.length, 100);
	assert.equal(limited.entriesStart, 0);
	assert.equal(limited.entriesTruncated, false);
	const big = numberedEntries(250);
	assert.equal(sliceTailWindow(big, 500).entries.length, MAX_ENTRY_PAGE_SIZE);
	assert.equal(sliceTailWindow(big, 500).entriesStart, 50);
});

test("buildEntriesPage pages backwards to root with cursor ids (limit respected)", () => {
	const entries = numberedEntries(100);
	const tail = buildEntriesPage(entries, { sessionId: "s1", limit: 30 });
	assert.ok(tail.ok);
	if (!tail.ok) return;
	assert.equal(tail.page.sessionId, "s1");
	assert.deepEqual(tail.page.entries.map((e: any) => e.id), entries.slice(70).map((e) => e.id));
	assert.equal(tail.page.startIndex, 70);
	assert.equal(tail.page.entryCount, 100);
	assert.equal(tail.page.hasMore, true);
	assert.deepEqual(decodeEntryCursor(tail.page.before!), { id: "e70" });

	const collected: string[] = [];
	let before: string | null = tail.page.before;
	let expectedStart = 70;
	let lastPage = tail.page;
	while (before) {
		const next = buildEntriesPage(entries, { sessionId: "s1", before, limit: 30 });
		assert.ok(next.ok);
		if (!next.ok) return;
		lastPage = next.page;
		expectedStart = Math.max(0, expectedStart - 30);
		assert.equal(next.page.startIndex, expectedStart);
		assert.equal(next.page.entryCount, 100);
		assert.equal(next.page.hasMore, expectedStart > 0);
		assert.equal(next.page.before !== null, expectedStart > 0);
		collected.unshift(...next.page.entries.map((e: any) => e.id));
		before = next.page.before;
	}
	assert.deepEqual(collected, entries.slice(0, 70).map((e) => e.id));
	assert.equal(lastPage.startIndex, 0);
	assert.equal(lastPage.hasMore, false);
	assert.equal(lastPage.before, null);
	assert.equal(lastPage.entries.length, 10);
});

test("buildEntriesPage supports legacy no-id branches with index cursors", () => {
	const entries = legacyEntries(5);
	const tail = buildEntriesPage(entries, { sessionId: "legacy", limit: 2 });
	assert.ok(tail.ok);
	if (!tail.ok) return;
	assert.equal(tail.page.startIndex, 3);
	assert.equal(tail.page.hasMore, true);
	assert.deepEqual(decodeEntryCursor(tail.page.before!), { i: 3 });
	assert.deepEqual(tail.page.entries.map((e: any) => e.message.content), ["legacy 3", "legacy 4"]);

	const p1 = buildEntriesPage(entries, { sessionId: "legacy", before: tail.page.before, limit: 2 });
	assert.ok(p1.ok);
	if (!p1.ok) return;
	assert.equal(p1.page.startIndex, 1);
	assert.equal(p1.page.hasMore, true);
	assert.deepEqual(decodeEntryCursor(p1.page.before!), { i: 1 });
	assert.deepEqual(p1.page.entries.map((e: any) => e.message.content), ["legacy 1", "legacy 2"]);

	const p2 = buildEntriesPage(entries, { sessionId: "legacy", before: p1.page.before, limit: 2 });
	assert.ok(p2.ok);
	if (!p2.ok) return;
	assert.equal(p2.page.startIndex, 0);
	assert.equal(p2.page.hasMore, false);
	assert.equal(p2.page.before, null);
	assert.deepEqual(p2.page.entries.map((e: any) => e.message.content), ["legacy 0"]);
});

test("buildEntriesPage handles empty branches and defaults invalid limits", () => {
	const empty = buildEntriesPage([], { sessionId: "empty" });
	assert.ok(empty.ok);
	if (!empty.ok) return;
	assert.deepEqual(empty.page, { sessionId: "empty", entries: [], before: null, hasMore: false, startIndex: 0, entryCount: 0 });

	const entries = numberedEntries(100);
	const defaulted = buildEntriesPage(entries, { sessionId: "s1", limit: "not-a-number" });
	assert.ok(defaulted.ok);
	if (!defaulted.ok) return;
	assert.equal(defaulted.page.entries.length, DEFAULT_ENTRY_PAGE_SIZE);
	assert.equal(defaulted.page.startIndex, 20);

	const zero = buildEntriesPage(entries, { sessionId: "s1", limit: "0" });
	assert.ok(zero.ok);
	if (!zero.ok) return;
	assert.equal(zero.page.entries.length, DEFAULT_ENTRY_PAGE_SIZE);

	const clamped = buildEntriesPage(numberedEntries(250), { sessionId: "s1", limit: "999" });
	assert.ok(clamped.ok);
	if (!clamped.ok) return;
	assert.equal(clamped.page.entries.length, MAX_ENTRY_PAGE_SIZE);
	assert.equal(clamped.page.startIndex, 50);
	assert.equal(clamped.page.hasMore, true);
});

test("buildEntriesPage reports stale cursors (malformed, missing id, out of range, branch changed)", () => {
	const entries = numberedEntries(10);
	for (const before of ["garbage", encodeEntryCursor({ id: "gone" }, 0), encodeEntryCursor({ message: {} }, 10), encodeEntryCursor({ message: {} }, 50)]) {
		const result = buildEntriesPage(entries, { sessionId: "s1", before });
		assert.deepEqual(result, { ok: false, error: "cursor_stale" }, `expected stale for ${before}`);
	}
	// a cursor from an older branch snapshot (entry replaced) is stale
	const stale = encodeEntryCursor({ id: "only-on-old-branch" }, 3);
	assert.deepEqual(buildEntriesPage(entries, { sessionId: "s1", before: stale }), { ok: false, error: "cursor_stale" });
	// older sibling branch entry was dropped from the active branch
	const branched = [
		...numberedEntries(3),
		{ type: "message", id: "abandoned", parentId: "e1", message: { role: "user", content: "x" } },
		{ type: "message", id: "active", parentId: "e1", message: { role: "user", content: "y" } },
	];
	const activeBranch = [branched[0], branched[1], branched[4]];
	assert.deepEqual(buildEntriesPage(activeBranch, { sessionId: "s1", before: encodeEntryCursor({ id: "abandoned" }, 2) }), {
		ok: false,
		error: "cursor_stale",
	});
});

test("summarizeUsage totals assistant, toolResult and standalone usage entries", () => {
	assert.deepEqual(summarizeUsage([]), { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 });
	const entries = [
		{ type: "message", message: { role: "user", content: "hi" } },
		{
			type: "message",
			message: {
				role: "assistant",
				usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 1, totalTokens: 18, cost: { total: 0.5 } },
			},
		},
		{
			type: "message",
			message: {
				role: "toolResult",
				usage: { input: 3, output: 4, cacheRead: 0, cacheWrite: 0, cost: { total: 0.25 } },
			},
		},
		{ type: "compaction", usage: { input: 1, output: 1, totalTokens: 2, cost: { total: 0.125 } } },
		{ type: "branch_summary", usage: { input: 2, output: 0, totalTokens: 2, cost: { total: 0.125 } } },
		{ type: "usage", usage: { input: 0, output: 0, cacheRead: 5, cacheWrite: 0, totalTokens: 5, cost: { total: 0 } } },
		{ type: "model_change" },
	];
	assert.deepEqual(summarizeUsage(entries), {
		input: 16,
		output: 10,
		cacheRead: 7,
		cacheWrite: 1,
		totalTokens: 34,
		costTotal: 1,
	});
});
