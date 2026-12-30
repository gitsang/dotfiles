import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FULL_OUTPUT_CACHE_MAX_ENTRIES,
  FullOutputCache,
  fullEntryResultText,
  fullOutputKey,
  loadFullToolOutput,
} from "./fulloutput.ts";
import { entriesToItems } from "./entries.ts";
import type { SessionEntryFull } from "./types.ts";

function fullEntry(sessionId: string, entryRef: string, text: string): SessionEntryFull {
  return {
    sessionId,
    entryRef,
    entryBytes: text.length + 200,
    entry: {
      type: "message",
      id: entryRef,
      parentId: null,
      timestamp: "2025-01-01T00:00:00.000Z",
      message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: text, timestamp: 1 },
    },
  };
}

test("fullEntryResultText extracts the tool result text of a full entry", () => {
  const text = "the whole 1.7MB output";
  assert.equal(fullEntryResultText(fullEntry("s1", "r1", text).entry), text);
  // block content is joined the same way the truncated render path does
  const blocks = {
    type: "message",
    id: "b1",
    parentId: null,
    message: {
      role: "toolResult",
      toolCallId: "c2",
      toolName: "read",
      content: [
        { type: "text", text: "line 1" },
        { type: "text", text: "line 2" },
      ],
    },
  };
  assert.equal(fullEntryResultText(blocks), "line 1\nline 2");
  // bashExecution entries render as shell text
  const bash = { type: "message", id: "b2", parentId: null, message: { role: "bashExecution", command: "ls", output: "a\nb" } };
  assert.equal(fullEntryResultText(bash), "$ ls\na\nb");
  // entries with nothing renderable report null (the UI shows a retry)
  assert.equal(fullEntryResultText({ type: "compaction", id: "c1", summary: "x" }), null);
  assert.equal(fullEntryResultText(null), null);
});

test("loadFullToolOutput fetches once per entry and reuses the cached text", async () => {
  const cache = new FullOutputCache();
  const calls: { sessionId: string; entryRef: string }[] = [];
  const fetchEntry = async (sessionId: string, entryRef: string): Promise<SessionEntryFull> => {
    calls.push({ sessionId, entryRef });
    return fullEntry(sessionId, entryRef, `full text for ${entryRef}`);
  };

  const first = await loadFullToolOutput({ sessionId: "s1", entryRef: "ref-1", fetchEntry, cache });
  assert.equal(first, "full text for ref-1");
  assert.equal(calls.length, 1);

  // same entry again (e.g. the card remounted / switched sessions and came back): no request
  const second = await loadFullToolOutput({ sessionId: "s1", entryRef: "ref-1", fetchEntry, cache });
  assert.equal(second, "full text for ref-1");
  assert.equal(calls.length, 1);
  assert.equal(cache.get(fullOutputKey("s1", "ref-1")), "full text for ref-1");

  // a different entry (or the same ref in another session) is a separate request
  await loadFullToolOutput({ sessionId: "s1", entryRef: "ref-2", fetchEntry, cache });
  await loadFullToolOutput({ sessionId: "s2", entryRef: "ref-1", fetchEntry, cache });
  assert.equal(calls.length, 3);
});

test("loadFullToolOutput replaces the capped shell text with the full bashExecution output", async () => {
  const cache = new FullOutputCache();
  const fullOutput = `line ${"y".repeat(50)}`;
  const fetchEntry = async (sessionId: string, entryRef: string): Promise<SessionEntryFull> => ({
    sessionId,
    entryRef,
    entryBytes: fullOutput.length + 200,
    entry: {
      type: "message",
      id: entryRef,
      parentId: null,
      timestamp: "2025-01-01T00:00:00.000Z",
      message: { role: "bashExecution", command: "cat big.log", output: fullOutput, exitCode: 0, timestamp: 1 },
    },
  });

  // the truncated render item the bubble shows before expanding
  const [item] = entriesToItems([
    {
      type: "message",
      id: "ref-bash",
      parentId: null,
      timestamp: "2025-01-01T00:00:00.000Z",
      message: { role: "bashExecution", command: "cat big.log", output: "y".repeat(8), exitCode: 0, timestamp: 1 },
      truncated: true,
      originalBytes: 900_000,
      keptBytes: 32_768,
      entryRef: "ref-bash",
    },
  ]);
  assert.equal(item.kind, "custom");
  const entryRef = item.kind === "custom" ? item.truncated?.entryRef ?? "" : "";
  assert.equal(entryRef, "ref-bash");

  // the text the component swaps in after the user expands the hint
  const text = await loadFullToolOutput({ sessionId: "s1", entryRef, fetchEntry, cache });
  assert.equal(text, `$ cat big.log\n${fullOutput}`);
  assert.notEqual(text, item.kind === "custom" ? item.text : "");
  assert.equal(cache.get(fullOutputKey("s1", "ref-bash")), text);
});

test("loadFullToolOutput de-duplicates concurrent requests for the same entry", async () => {
  const cache = new FullOutputCache();
  let calls = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = () => resolve();
  });
  const fetchEntry = async (sessionId: string, entryRef: string): Promise<SessionEntryFull> => {
    calls += 1;
    await gate;
    return fullEntry(sessionId, entryRef, "shared");
  };

  const a = loadFullToolOutput({ sessionId: "s1", entryRef: "ref-1", fetchEntry, cache });
  const b = loadFullToolOutput({ sessionId: "s1", entryRef: "ref-1", fetchEntry, cache });
  assert.equal(calls, 1, "only one request is in flight");
  release();
  const [first, second] = await Promise.all([a, b]);
  assert.equal(first, "shared");
  assert.equal(second, "shared");
  assert.equal(calls, 1);
});

test("loadFullToolOutput does not cache failures (a retry requests again)", async () => {
  const cache = new FullOutputCache();
  let calls = 0;
  const fetchEntry = async (sessionId: string, entryRef: string): Promise<SessionEntryFull> => {
    calls += 1;
    if (calls === 1) throw new Error("boom");
    return fullEntry(sessionId, entryRef, "recovered");
  };

  await assert.rejects(() => loadFullToolOutput({ sessionId: "s1", entryRef: "ref-1", fetchEntry, cache }), /boom/);
  assert.equal(cache.get(fullOutputKey("s1", "ref-1")), null);
  const retried = await loadFullToolOutput({ sessionId: "s1", entryRef: "ref-1", fetchEntry, cache });
  assert.equal(retried, "recovered");
  assert.equal(calls, 2);
});

test("FullOutputCache keeps a bounded LRU", () => {
  const cache = new FullOutputCache(2);
  assert.equal(FULL_OUTPUT_CACHE_MAX_ENTRIES, 16);
  cache.set("a", "1");
  cache.set("b", "2");
  cache.set("c", "3");
  assert.equal(cache.size, 2);
  assert.equal(cache.get("a"), null, "the oldest entry is evicted");
  assert.equal(cache.get("b"), "2");
  assert.equal(cache.get("c"), "3");
  // re-setting an entry refreshes its recency
  cache.set("b", "2b");
  cache.set("d", "4");
  assert.equal(cache.get("c"), null);
  assert.equal(cache.get("b"), "2b");
  assert.equal(cache.get("d"), "4");
  cache.clear();
  assert.equal(cache.size, 0);
  assert.equal(cache.get("b"), null);
});
