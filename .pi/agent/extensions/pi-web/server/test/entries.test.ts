import test from "node:test";
import assert from "node:assert/strict";
import {
	budgetStartIndex,
	buildEntriesPage,
	cutTextBytes,
	decodeEntryCursor,
	encodeEntryCursor,
	findEntryByRef,
	jsonByteSize,
	normalizeEntryPageSize,
	normalizeSnapshotTail,
	resolveEntryCursor,
	sliceTailWindow,
	summarizeUsage,
	truncateEntryText,
} from "../src/entries.ts";
import {
	DEFAULT_ENTRY_PAGE_SIZE,
	DEFAULT_SNAPSHOT_TAIL_ENTRIES,
	MAX_ENTRY_FULL_BYTES,
	MAX_ENTRY_PAGE_SIZE,
	MAX_ENTRY_TEXT_BYTES,
	MAX_SNAPSHOT_TAIL_ENTRIES,
} from "../src/wire.ts";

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

test("normalizeSnapshotTail clamps to 1..MAX_SNAPSHOT_TAIL_ENTRIES and falls back to the default of 10", () => {
	assert.equal(DEFAULT_SNAPSHOT_TAIL_ENTRIES, 10);
	assert.equal(MAX_SNAPSHOT_TAIL_ENTRIES, 80);
	for (const invalid of [undefined, null, "", "   ", "abc", "12abc", 0, -1, -100, NaN, Number.POSITIVE_INFINITY, {}]) {
		assert.equal(normalizeSnapshotTail(invalid), DEFAULT_SNAPSHOT_TAIL_ENTRIES, `expected default for ${String(invalid)}`);
	}
	assert.equal(normalizeSnapshotTail("1"), 1);
	assert.equal(normalizeSnapshotTail(10), 10);
	assert.equal(normalizeSnapshotTail("37"), 37);
	assert.equal(normalizeSnapshotTail("80.9"), 80);
	assert.equal(normalizeSnapshotTail("81"), MAX_SNAPSHOT_TAIL_ENTRIES);
	assert.equal(normalizeSnapshotTail(500), MAX_SNAPSHOT_TAIL_ENTRIES);
	// the page size default (80) and the snapshot tail default (10) stay independent
	assert.equal(normalizeEntryPageSize(undefined), 80);
	assert.equal(normalizeSnapshotTail(undefined), 10);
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
	assert.equal(window.entriesStart, 90);
	assert.equal(window.entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
	assert.equal((window.entries[0] as any).id, "e90");
	assert.equal((window.entries[9] as any).id, "e99");
	assert.equal(window.entriesTruncated, true);
	assert.deepEqual(decodeEntryCursor(window.entriesBefore!), { id: "e90" });

	const small = numberedEntries(3);
	const full = sliceTailWindow(small);
	assert.equal(full.entryCount, 3);
	assert.equal(full.entriesStart, 0);
	assert.equal(full.entries.length, 3);
	assert.equal(full.entriesTruncated, false);
	assert.equal(full.entriesBefore, null);

	const empty = sliceTailWindow([]);
	assert.deepEqual(empty, { entries: [], entriesTruncated: false, entriesBefore: null, entriesStart: 0, entryCount: 0 });

	// explicit tail window; clamps to MAX_SNAPSHOT_TAIL_ENTRIES (80), not the page cap of 200
	const explicit = sliceTailWindow(entries, 40);
	assert.equal(explicit.entries.length, 40);
	assert.equal(explicit.entriesStart, 60);
	assert.equal(sliceTailWindow(entries, 500).entries.length, MAX_SNAPSHOT_TAIL_ENTRIES);
	assert.equal(sliceTailWindow(entries, 500).entriesStart, 20);
	// invalid / <= 0 falls back to the default of 10
	assert.equal(sliceTailWindow(entries, "abc").entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
	assert.equal(sliceTailWindow(entries, 0).entries.length, DEFAULT_SNAPSHOT_TAIL_ENTRIES);
});

test("byte budget drops the oldest entries instead of truncating content (snapshots and pages)", () => {
	const bigEntries = [0, 1, 2, 3].map((index) => ({
		type: "message",
		id: `b${index}`,
		parentId: index === 0 ? null : `b${index - 1}`,
		message: { role: "toolResult", content: `payload-${index}-${"x".repeat(400)}` },
	}));
	// budget fits exactly the two newest entries
	const twoNewest = jsonByteSize(bigEntries[2]) + jsonByteSize(bigEntries[3]);
	const budget = twoNewest + 10;

	const window = sliceTailWindow(bigEntries, 10, budget);
	assert.equal(window.entryCount, 4);
	assert.deepEqual(window.entries.map((entry: any) => entry.id), ["b2", "b3"]);
	assert.equal(window.entriesStart, 2);
	assert.equal(window.entriesTruncated, true);
	assert.deepEqual(decodeEntryCursor(window.entriesBefore!), { id: "b2" });
	// entry content is returned verbatim (方案 B: no per-entry truncation)
	assert.equal((window.entries[1] as any).message.content.length, String("payload-3-" + "x".repeat(400)).length);

	// a single entry larger than the whole budget is still returned so paging progresses
	const huge = [{ type: "message", id: "h0", parentId: null, message: { role: "toolResult", content: "y".repeat(5000) } }];
	const single = sliceTailWindow(huge, 10, 100);
	assert.equal(single.entries.length, 1);
	assert.equal(single.entriesStart, 0);
	assert.equal(single.entriesTruncated, false);
	assert.equal(single.entriesBefore, null);

	// the page result keeps a correct cursor for the trimmed (older) end
	const page = buildEntriesPage(bigEntries, { sessionId: "s1", limit: 10, maxBytes: budget });
	assert.ok(page.ok);
	if (!page.ok) return;
	assert.deepEqual(page.page.entries.map((entry: any) => entry.id), ["b2", "b3"]);
	assert.equal(page.page.startIndex, 2);
	assert.equal(page.page.hasMore, true);
	assert.deepEqual(decodeEntryCursor(page.page.before!), { id: "b2" });
	// following that cursor pages further back with the same budget
	const older = buildEntriesPage(bigEntries, { sessionId: "s1", before: page.page.before, limit: 10, maxBytes: budget });
	assert.ok(older.ok);
	if (!older.ok) return;
	assert.deepEqual(older.page.entries.map((entry: any) => entry.id), ["b0", "b1"]);
	assert.equal(older.page.startIndex, 0);
	assert.equal(older.page.hasMore, false);
	assert.equal(older.page.before, null);

	// budgetStartIndex never crosses the requested window and keeps >= 1 entry
	assert.equal(budgetStartIndex(bigEntries, 1, 4, budget), 2);
	assert.equal(budgetStartIndex(bigEntries, 3, 4, budget), 3);
	assert.equal(budgetStartIndex([], 0, 0, budget), 0);
	// a generous budget keeps everything inside the window
	assert.equal(budgetStartIndex(bigEntries, 1, 4, 10_000_000), 1);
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

// ---------------------------------------------------------------------------
// Per-entry text truncation (方案 A)
// ---------------------------------------------------------------------------

function toolResultEntry(id: string, content: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "2025-01-02T03:05:00.000Z",
		message: { role: "toolResult", toolCallId: `call-${id}`, toolName: "read", content, timestamp: 1, ...extra },
	};
}

test("cutTextBytes cuts at UTF-8 character boundaries (no replacement characters)", () => {
	assert.equal(MAX_ENTRY_TEXT_BYTES, 32 * 1024);
	assert.equal(MAX_ENTRY_FULL_BYTES, 16 * 1024 * 1024);
	// short values are returned unchanged
	assert.equal(cutTextBytes("hello", 5), "hello");
	assert.equal(cutTextBytes("hello", 4), "hell");
	assert.equal(cutTextBytes("hello", 0), "");
	assert.equal(cutTextBytes("", 10), "");
	// 2-byte characters: never split, never longer than the byte cap
	const twoByte = "é".repeat(10); // 20 bytes
	assert.equal(cutTextBytes(twoByte, 5), "éé");
	assert.equal(Buffer.byteLength(cutTextBytes(twoByte, 5), "utf8"), 4);
	// 3-byte characters
	const threeByte = "中".repeat(10); // 30 bytes
	const cutThree = cutTextBytes(threeByte, 7);
	assert.equal(cutThree, "中中");
	assert.equal(Buffer.byteLength(cutThree, "utf8"), 6);
	// 4-byte characters (astral plane / emoji)
	const fourByte = "😀".repeat(4); // 16 bytes
	assert.equal(cutTextBytes(fourByte, 7), "😀");
	assert.equal(cutTextBytes(fourByte, 3), "");
	// mixed content stays valid UTF-8 and never gains U+FFFD
	const mixed = `aé中😀${"z".repeat(5)}`;
	for (let limit = 1; limit <= Buffer.byteLength(mixed, "utf8"); limit += 1) {
		const cut = cutTextBytes(mixed, limit);
		assert.ok(Buffer.byteLength(cut, "utf8") <= limit, `limit ${limit}`);
		assert.ok(!cut.includes("\ufffd"), `limit ${limit} produced a replacement character`);
		assert.ok(mixed.startsWith(cut), `limit ${limit} is not a prefix`);
	}
});

test("truncateEntryText caps oversized tool result text and marks the entry", () => {
	const big = `header\n${"y".repeat(40 * 1024)}`;
	const entry = toolResultEntry("big-1", big) as any;
	const shaped = truncateEntryText(entry, "ref-1") as any;

	assert.equal(shaped.truncated, true);
	assert.equal(shaped.originalBytes, Buffer.byteLength(big, "utf8"));
	assert.equal(shaped.keptBytes, MAX_ENTRY_TEXT_BYTES);
	assert.equal(shaped.entryRef, "ref-1");
	assert.equal(Buffer.byteLength(shaped.message.content, "utf8"), MAX_ENTRY_TEXT_BYTES);
	assert.ok(big.startsWith(shaped.message.content));
	// structural fields are untouched
	assert.equal(shaped.id, "big-1");
	assert.equal(shaped.type, "message");
	assert.equal(shaped.timestamp, "2025-01-02T03:05:00.000Z");
	assert.equal(shaped.message.role, "toolResult");
	assert.equal(shaped.message.toolCallId, "call-big-1");
	assert.equal(shaped.message.toolName, "read");

	// entry that already fits is returned as-is: no copy, no marker, same shape
	const small = toolResultEntry("small-1", "ok");
	assert.equal(truncateEntryText(small, "ref-small"), small);
	assert.equal((truncateEntryText(small, "ref-small") as any).truncated, undefined);

	// explicit cap (test injection)
	const custom = truncateEntryText(toolResultEntry("cap-1", "x".repeat(100)), "ref-cap", 10) as any;
	assert.equal(custom.keptBytes, 10);
	assert.equal(custom.originalBytes, 100);
	assert.equal(custom.message.content, "x".repeat(10));
});

test("truncateEntryText handles text blocks, images, details and bashExecution output", () => {
	// content block array: text blocks share one budget, image blocks survive
	const imageBlock = { type: "image", data: "aGVsbG8=", mimeType: "image/png" };
	const blocksEntry = toolResultEntry("blocks-1", [
		{ type: "text", text: "a".repeat(60) },
		{ type: "text", text: "b".repeat(60) },
		imageBlock,
	]) as any;
	const shapedBlocks = truncateEntryText(blocksEntry, "ref-blocks", 50) as any;
	assert.equal(shapedBlocks.message.content[0].text, "a".repeat(50));
	assert.equal(shapedBlocks.message.content[1].text, "");
	assert.deepEqual(shapedBlocks.message.content[2], imageBlock);
	assert.equal(shapedBlocks.originalBytes, 120);
	assert.equal(shapedBlocks.keptBytes, 50);
	// the original entry object is not mutated
	assert.equal(blocksEntry.message.content[0].text, "a".repeat(60));

	// details: oversized strings are cut in place, shape and other keys survive
	const detailsEntry = toolResultEntry("details-1", "short output", {
		details: { truncation: { truncated: true, totalBytes: 99, content: "d".repeat(200) }, fullOutputPath: "/tmp/out" },
	}) as any;
	const shapedDetails = truncateEntryText(detailsEntry, "ref-details", 32) as any;
	assert.equal(shapedDetails.truncated, true);
	assert.equal(shapedDetails.message.content, "short output");
	assert.equal(shapedDetails.message.details.truncation.content, "d".repeat(32));
	assert.equal(shapedDetails.message.details.truncation.truncated, true);
	assert.equal(shapedDetails.message.details.truncation.totalBytes, 99);
	assert.equal(shapedDetails.message.details.fullOutputPath, "/tmp/out");
	assert.equal(shapedDetails.originalBytes, 200);
	assert.equal(shapedDetails.keptBytes, 32);

	// bashExecution output is text too
	const bashEntry = { type: "message", id: "bash-1", parentId: null, message: { role: "bashExecution", command: "ls", output: "o".repeat(100) } } as any;
	const shapedBash = truncateEntryText(bashEntry, "ref-bash", 20) as any;
	assert.equal(shapedBash.truncated, true);
	assert.equal(shapedBash.message.output, "o".repeat(20));
	assert.equal(shapedBash.message.command, "ls");

	// user / assistant messages are never truncated
	const assistantEntry = {
		type: "message",
		id: "asst-1",
		parentId: null,
		message: { role: "assistant", content: [{ type: "text", text: "z".repeat(500) }] },
	};
	assert.equal(truncateEntryText(assistantEntry, "ref-asst", 10), assistantEntry);
	const userEntry = { type: "message", id: "user-1", parentId: null, message: { role: "user", content: "u".repeat(500) } };
	assert.equal(truncateEntryText(userEntry, "ref-user", 10), userEntry);
	// non-message entries are left alone
	const compaction = { type: "compaction", id: "c1", summary: "s".repeat(500) };
	assert.equal(truncateEntryText(compaction, "ref-c", 10), compaction);
});

test("sliceTailWindow / buildEntriesPage truncate entries before applying the byte budget", () => {
	const bigEntries = Array.from({ length: 4 }, (_, index) =>
		toolResultEntry(`t${index}`, `payload ${index} ${"x".repeat(120 * 1024)}`),
	);
	// every entry is ~120KB on disk, but only ~32 KiB after truncation
	const window = sliceTailWindow(bigEntries, 10);
	assert.equal(window.entries.length, 4);
	assert.equal(window.entriesTruncated, false);
	for (const entry of window.entries as any[]) {
		assert.equal(entry.truncated, true);
		assert.ok(entry.keptBytes <= MAX_ENTRY_TEXT_BYTES);
		assert.equal(typeof entry.entryRef, "string");
		assert.equal(Buffer.byteLength(entry.message.content, "utf8"), MAX_ENTRY_TEXT_BYTES);
	}
	// the entryRef points at the truncated entry's position on the branch
	const first = window.entries[0] as any;
	assert.equal(first.entryRef, encodeEntryCursor(bigEntries[0], 0));
	assert.equal(findEntryByRef(bigEntries, first.entryRef)?.entry, bigEntries[0]);

	// budget is measured on the TRUNCATED sizes: two truncated entries fit, three do not
	const oneTruncated = jsonByteSize(window.entries[3]);
	const budget = oneTruncated * 2 + 16;
	const trimmed = sliceTailWindow(bigEntries, 10, budget);
	assert.equal(trimmed.entries.length, 2);
	assert.deepEqual(trimmed.entries.map((entry: any) => entry.id), ["t2", "t3"]);
	assert.equal(trimmed.entriesStart, 2);
	assert.equal(trimmed.entriesTruncated, true);
	// untruncated, a single entry is bigger than that budget — proving the budget
	// was computed after truncation (方案 A before 方案 B)
	assert.ok(jsonByteSize(bigEntries[3]) > budget);

	// the same holds for an entries page and its cursors
	const page = buildEntriesPage(bigEntries, { sessionId: "s1", limit: 10, maxBytes: budget });
	assert.ok(page.ok);
	if (!page.ok) return;
	assert.deepEqual(page.page.entries.map((entry: any) => entry.id), ["t2", "t3"]);
	assert.equal(page.page.startIndex, 2);
	assert.equal(page.page.hasMore, true);
	assert.equal((page.page.entries[0] as any).truncated, true);
	const older = buildEntriesPage(bigEntries, { sessionId: "s1", before: page.page.before, limit: 10, maxBytes: budget });
	assert.ok(older.ok);
	if (!older.ok) return;
	assert.deepEqual(older.page.entries.map((entry: any) => entry.id), ["t0", "t1"]);
	assert.equal(older.page.hasMore, false);
	assert.equal(older.page.before, null);

	// maxTextBytes is injectable on both paths
	const tiny = sliceTailWindow(bigEntries, 10, undefined, 8);
	assert.equal((tiny.entries[3] as any).keptBytes, 8);
	const tinyPage = buildEntriesPage(bigEntries, { sessionId: "s1", limit: 10, maxTextBytes: 8 });
	assert.ok(tinyPage.ok);
	if (!tinyPage.ok) return;
	assert.equal((tinyPage.page.entries[3] as any).keptBytes, 8);
});

test("findEntryByRef resolves opaque refs, raw ids and legacy index refs", () => {
	const entries = numberedEntries(3);
	assert.equal(findEntryByRef(entries, encodeEntryCursor(entries[1], 1))?.index, 1);
	assert.equal(findEntryByRef(entries, "e2")?.index, 2);
	assert.equal(findEntryByRef(entries, "missing"), null);
	assert.equal(findEntryByRef(entries, ""), null);
	assert.equal(findEntryByRef([], "e0"), null);
	// legacy no-id entry: index cursor from a truncation marker
	const legacy = legacyEntries(3);
	const indexRef = encodeEntryCursor(legacy[2], 2);
	assert.equal(findEntryByRef(legacy, indexRef)?.index, 2);
	assert.equal(findEntryByRef(legacy, encodeEntryCursor(legacy[0], 9)), null);
});
