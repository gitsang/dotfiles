import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyEvent,
  applyOlderPage,
  applySessionSummary,
  conversationFromSnapshot,
  setConversationModels,
  streamDraftText,
} from "./stream.ts";
import type {
  AssistantItem,
  ConversationState,
  EventEnvelope,
  SessionEntriesPage,
  SessionSnapshot,
  SessionSummary,
  ToolItem,
  UserItem,
} from "./types.ts";

function makeSnapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    id: "sess-1",
    source: "daemon",
    state: "idle",
    model: { provider: "anthropic", id: "claude-sonnet-4-5" },
    thinkingLevel: "medium",
    contextUsage: { tokens: 1000, window: 200000, percent: 0.5 },
    title: "Test session",
    cwd: "/repo",
    sessionFile: "/tmp/sess-1.jsonl",
    live: true,
    owner: "daemon",
    seq: 5,
    entries: [],
    streaming: null,
    models: [{ provider: "anthropic", id: "claude-sonnet-4-5" }],
    ...overrides,
  };
}

function envelope(seq: number, event: Record<string, unknown>): EventEnvelope {
  return { seq, event: event as never };
}

function messageEntry(id: string, message: Record<string, unknown>) {
  return { type: "message", id, parentId: null, timestamp: "2024-12-03T14:00:01.000Z", message };
}

function baseState(overrides: Partial<SessionSnapshot> = {}): ConversationState {
  return conversationFromSnapshot(makeSnapshot(overrides));
}

test("conversationFromSnapshot builds state, items, usage and streaming draft", () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, timestamp: "2024-12-03T14:00:01.000Z", message: { role: "user", content: "Hi", timestamp: 1000 } },
    {
      type: "message",
      id: "e2",
      parentId: "e1",
      timestamp: "2024-12-03T14:00:02.000Z",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "Hello" }],
        usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.002 } },
        timestamp: 1100,
      },
    },
  ];
  const state = conversationFromSnapshot(
    makeSnapshot({
      entries,
      streaming: { messageTs: 2000, text: "Hel", thinking: "thinking..." },
    }),
  );

  assert.equal(state.sessionId, "sess-1");
  assert.equal(state.seq, 5);
  assert.equal(state.state, "idle");
  assert.equal(state.source, "daemon");
  assert.equal(state.title, "Test session");
  assert.equal(state.cwd, "/repo");
  assert.deepEqual(state.model, { provider: "anthropic", id: "claude-sonnet-4-5" });
  assert.equal(state.thinkingLevel, "medium");
  assert.deepEqual(state.contextUsage, { tokens: 1000, window: 200000, percent: 0.5 });
  assert.equal(state.items.length, 2);
  assert.equal((state.items[0] as UserItem).text, "Hi");
  assert.equal((state.items[1] as AssistantItem).blocks[0]?.type, "text");
  assert.equal(state.usage.totalTokens, 15);
  assert.equal(state.usage.costTotal, 0.002);
  assert.ok(state.streaming);
  assert.deepEqual(streamDraftText(state.streaming), { text: "Hel", thinking: "thinking..." });
  assert.equal(state.models.length, 1);
});

test("streaming: deltas accumulate text and thinking by contentIndex and messageTs", () => {
  let state = baseState({ state: "busy" });
  state = applyEvent(state, envelope(6, { type: "message_delta", messageTs: 100, contentIndex: 1, kind: "text", delta: "Hel" }), 1000);
  assert.ok(state.streaming);
  assert.equal(state.seq, 6);
  state = applyEvent(state, envelope(7, { type: "message_delta", messageTs: 100, contentIndex: 1, kind: "text", delta: "lo" }), 1001);
  state = applyEvent(state, envelope(8, { type: "message_delta", messageTs: 100, contentIndex: 0, kind: "thinking", delta: "hm" }), 1002);
  state = applyEvent(state, envelope(9, { type: "message_delta", messageTs: 100, contentIndex: 0, kind: "thinking", delta: "mm" }), 1003);
  assert.deepEqual(streamDraftText(state.streaming!), { text: "Hello", thinking: "hmmm" });

  // A delta for a new message resets the draft (no stale base/segments).
  state = applyEvent(state, envelope(10, { type: "message_delta", messageTs: 200, contentIndex: 0, kind: "text", delta: "Next" }), 1004);
  assert.deepEqual(streamDraftText(state.streaming!), { text: "Next", thinking: "" });
  assert.equal(state.streaming!.messageTs, 200);
});

test("streaming: snapshot base text is preserved and appended to", () => {
  let state = baseState({ state: "busy", streaming: { messageTs: 100, text: "Hello ", thinking: "plan:" } });
  state = applyEvent(state, envelope(6, { type: "message_delta", messageTs: 100, contentIndex: 1, kind: "text", delta: "world" }), 1000);
  state = applyEvent(state, envelope(7, { type: "message_delta", messageTs: 100, contentIndex: 0, kind: "thinking", delta: " done" }), 1001);
  assert.deepEqual(streamDraftText(state.streaming!), { text: "Hello world", thinking: "plan: done" });

  // Null messageTs delta applies to the current draft.
  state = applyEvent(state, envelope(8, { type: "message_delta", messageTs: null, contentIndex: 1, kind: "text", delta: "!" }), 1002);
  assert.equal(streamDraftText(state.streaming!).text, "Hello world!");
});

test("seq filtering: events with seq <= snapshot.seq are ignored", () => {
  const state = baseState();
  const same = applyEvent(state, envelope(5, { type: "state", state: "busy" }));
  assert.equal(same, state);
  const older = applyEvent(state, envelope(3, { type: "message_delta", messageTs: 1, contentIndex: 0, kind: "text", delta: "x" }));
  assert.equal(older, state);

  const next = applyEvent(state, envelope(6, { type: "state", state: "busy" }));
  assert.equal(next.seq, 6);
  assert.equal(next.state, "busy");
  // Replaying seq 6 after it was applied is a no-op.
  const replay = applyEvent(next, envelope(6, { type: "state", state: "idle" }));
  assert.equal(replay, next);
  assert.equal(replay.state, "busy");
});

test("message_end: clears matching streaming draft, appends assistant, dedupes entries, counts usage once", () => {
  const entries = [
    { type: "message", id: "e1", parentId: null, timestamp: "2024-12-03T14:00:01.000Z", message: { role: "user", content: "Hi", timestamp: 1000 } },
  ];
  let state = baseState({ entries, state: "busy", streaming: { messageTs: 2000, text: "Hel", thinking: "" } });
  state = applyEvent(state, envelope(6, { type: "message_delta", messageTs: 2000, contentIndex: 0, kind: "text", delta: "lo" }), 1000);
  assert.equal(streamDraftText(state.streaming!).text, "Hello");

  const assistantMessage = {
    role: "assistant",
    content: [{ type: "text", text: "Hello" }],
    usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.003 } },
    timestamp: 2000,
  };
  state = applyEvent(state, envelope(7, { type: "message_end", message: assistantMessage }), 1100);
  assert.equal(state.streaming, null);
  assert.equal(state.items.length, 2);
  const assistant = state.items[1] as AssistantItem;
  assert.deepEqual(assistant.blocks, [{ type: "text", text: "Hello" }]);
  assert.equal(state.usage.totalTokens, 15);

  // Same message_end replayed (e.g. reconnect/overlap): no duplicate item, no double usage.
  const before = state;
  state = applyEvent(state, envelope(8, { type: "message_end", message: assistantMessage }), 1200);
  assert.equal(state.items.length, before.items.length);
  assert.equal(state.usage.totalTokens, 15);
  assert.equal(state.usage.costTotal, 0.003);

  // Duplicate user message already in snapshot entries is not appended either.
  state = applyEvent(state, envelope(9, { type: "message_end", message: { role: "user", content: "Hi", timestamp: 1000 } }), 1300);
  assert.equal(state.items.length, 2);
});

test("message_end: assistant message with older timestamp does not clear a newer streaming draft", () => {
  const state = baseState({ state: "busy", streaming: { messageTs: 5000, text: "newer", thinking: "" } });
  const next = applyEvent(
    state,
    envelope(6, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "older" }], timestamp: 4000 } }),
    1000,
  );
  assert.ok(next.streaming);
  assert.equal(streamDraftText(next.streaming!).text, "newer");
  assert.equal(next.items.length, 1);
});

test("tool lifecycle: start/update/end updates the entry tool card and preserves args", () => {
  const entries = [
    {
      type: "message",
      id: "e1",
      parentId: null,
      timestamp: "2024-12-03T14:00:01.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "call_1", name: "bash", arguments: { command: "ls -la" } }],
        timestamp: 1000,
      },
    },
  ];
  let state = baseState({ entries, state: "busy" });
  assert.equal(state.items.length, 2);
  const initial = state.items[1] as ToolItem;
  assert.equal(initial.status, "pending");
  assert.deepEqual(initial.args, { command: "ls -la" });

  state = applyEvent(state, envelope(6, { type: "tool_start", toolCallId: "call_1", toolName: "bash", args: { command: "ls -la" } }), 5000);
  let tool = state.items[1] as ToolItem;
  assert.equal(tool.status, "running");
  assert.equal(tool.startedAt, 5000);
  assert.equal(tool.id, "tool:call_1");

  state = applyEvent(
    state,
    envelope(7, { type: "tool_update", toolCallId: "call_1", toolName: "bash", partial: { text: "total 0\n" } }),
    5100,
  );
  tool = state.items[1] as ToolItem;
  assert.equal(tool.partial, "total 0\n");
  assert.equal(tool.status, "running");

  state = applyEvent(
    state,
    envelope(8, { type: "tool_end", toolCallId: "call_1", toolName: "bash", isError: false, durationMs: 250 }),
    5300,
  );
  tool = state.items[1] as ToolItem;
  assert.equal(tool.status, "ok");
  assert.equal(tool.isError, false);
  assert.equal(tool.durationMs, 250);
  assert.equal(tool.endedAt, 5300);
  assert.deepEqual(tool.args, { command: "ls -la" });

  // The toolResult message_end attaches the output without losing args/duration.
  state = applyEvent(
    state,
    envelope(9, {
      type: "message_end",
      message: { role: "toolResult", toolCallId: "call_1", toolName: "bash", content: [{ type: "text", text: "a.txt" }], isError: false, timestamp: 5400 },
    }),
    5400,
  );
  assert.equal(state.items.length, 2);
  tool = state.items[1] as ToolItem;
  assert.equal(tool.resultText, "a.txt");
  assert.equal(tool.status, "ok");
  assert.equal(tool.durationMs, 250);
  assert.deepEqual(tool.args, { command: "ls -la" });
});

test("tool lifecycle: unknown tool call creates a running card, error end, computed duration", () => {
  let state = baseState({ state: "busy" });
  state = applyEvent(state, envelope(6, { type: "tool_start", toolCallId: "call_new", toolName: "grep", args: { pattern: "x" } }), 1000);
  assert.equal(state.items.length, 1);
  const tool = state.items[0] as ToolItem;
  assert.equal(tool.status, "running");
  assert.equal(tool.args && (tool.args as Record<string, unknown>).pattern, "x");

  state = applyEvent(state, envelope(7, { type: "tool_end", toolCallId: "call_new", toolName: "grep", isError: true }), 1450);
  const ended = state.items[0] as ToolItem;
  assert.equal(ended.status, "error");
  assert.equal(ended.isError, true);
  assert.equal(ended.durationMs, 450);

  // tool_update for an unknown call also creates a card.
  state = applyEvent(state, envelope(8, { type: "tool_update", toolCallId: "call_late", toolName: "read", partial: "abc" }), 1500);
  const late = state.items[1] as ToolItem;
  assert.equal(late.status, "running");
  assert.equal(late.partial, "abc");

  // tool_end for an unknown call creates a completed card.
  state = applyEvent(state, envelope(9, { type: "tool_end", toolCallId: "call_ghost", toolName: "write", isError: false, durationMs: 12 }), 1600);
  const ghost = state.items[2] as ToolItem;
  assert.equal(ghost.status, "ok");
  assert.equal(ghost.durationMs, 12);
});

test("tool_update truncates large partial payloads", () => {
  let state = baseState({ state: "busy" });
  state = applyEvent(
    state,
    envelope(6, { type: "tool_update", toolCallId: "call_big", toolName: "bash", partial: "x".repeat(10000) }),
    1000,
  );
  const tool = state.items[0] as ToolItem;
  assert.ok(tool.partial);
  assert.equal(tool.partial!.length, 4000);
  assert.ok(tool.partial!.endsWith("…"));
});

test("state event updates state/model/thinking/context/title and clears streaming when idle", () => {
  let state = baseState({ state: "busy", streaming: { messageTs: 1, text: "partial", thinking: "" } });
  state = applyEvent(
    state,
    envelope(6, {
      type: "state",
      state: "busy",
      model: { provider: "openai", id: "gpt-5" },
      thinkingLevel: "high",
      contextUsage: { tokens: 5000, window: 400000, percent: 1.25 },
      title: "Renamed session",
      sessionFile: "/tmp/other.jsonl",
    }),
    1000,
  );
  assert.equal(state.state, "busy");
  assert.deepEqual(state.model, { provider: "openai", id: "gpt-5" });
  assert.equal(state.thinkingLevel, "high");
  assert.deepEqual(state.contextUsage, { tokens: 5000, window: 400000, percent: 1.25 });
  assert.equal(state.title, "Renamed session");
  assert.equal(state.sessionFile, "/tmp/other.jsonl");
  assert.ok(state.streaming);

  // Omitted fields are preserved.
  state = applyEvent(state, envelope(7, { type: "state", state: "idle" }), 1100);
  assert.equal(state.state, "idle");
  assert.equal(state.title, "Renamed session");
  assert.equal(state.thinkingLevel, "high");
  assert.equal(state.streaming, null);
});

test("state event: explicit null model/thinking clears values, empty title is ignored", () => {
  let state = baseState();
  state = applyEvent(
    state,
    envelope(6, { type: "state", state: "idle", model: null, thinkingLevel: null, contextUsage: null, title: "" }),
    1000,
  );
  assert.equal(state.model, null);
  assert.equal(state.thinkingLevel, null);
  assert.equal(state.contextUsage, null);
  assert.equal(state.title, "Test session");
});

test("applySessionSummary: offline clears streaming; other session ids ignored", () => {
  let state = baseState({
    state: "busy",
    streaming: { messageTs: 1, text: "work", thinking: "" },
  });
  const summary: SessionSummary = {
    id: "sess-1",
    sessionFile: "/tmp/sess-1.jsonl",
    cwd: "/repo",
    title: "Test session",
    project: "repo",
    createdAt: "2024-12-03T14:00:00.000Z",
    updatedAt: "2024-12-03T14:01:00.000Z",
    messageCount: 3,
    source: "history",
    live: false,
    state: "offline",
    owner: null,
    model: null,
    thinkingLevel: null,
    contextUsage: null,
  };
  state = applySessionSummary(state, summary);
  assert.equal(state.state, "offline");
  assert.equal(state.source, "history");
  assert.equal(state.live, false);
  assert.equal(state.owner, null);
  assert.equal(state.streaming, null);

  const other = { ...summary, id: "sess-other", state: "busy" as const, title: "Other" };
  const unchanged = applySessionSummary(state, other);
  assert.equal(unchanged, state);
});

test("compaction state comes from snapshot/state events/session summaries", () => {
  let state = baseState({ state: "busy", compaction: { reason: "manual" } });
  assert.deepEqual(state.compaction, { reason: "manual" });

  state = applyEvent(state, envelope(6, { type: "state", state: "busy", compaction: { reason: "threshold" } }));
  assert.deepEqual(state.compaction, { reason: "threshold" });

  // Malformed/unknown reasons normalize to null; omitted fields keep state.
  state = applyEvent(state, envelope(7, { type: "state", state: "busy", compaction: { reason: "bogus" } }));
  assert.equal(state.compaction, null);
  state = applyEvent(state, envelope(8, { type: "state", state: "busy", compaction: { reason: "manual" } }));
  assert.deepEqual(state.compaction, { reason: "manual" });

  state = applyEvent(state, envelope(9, { type: "state", state: "idle", compaction: null }));
  assert.equal(state.compaction, null);

  const summary: SessionSummary = {
    id: "sess-1",
    sessionFile: "/tmp/sess-1.jsonl",
    cwd: "/repo",
    title: "Test session",
    project: "repo",
    createdAt: "2024-12-03T14:00:00.000Z",
    updatedAt: "2024-12-03T14:01:00.000Z",
    messageCount: 1,
    source: "live",
    live: true,
    state: "busy",
    compaction: { reason: "manual" },
    owner: "cli",
    model: null,
    thinkingLevel: null,
    contextUsage: null,
  };
  state = applySessionSummary(state, summary);
  assert.deepEqual(state.compaction, { reason: "manual" });
  state = applySessionSummary(state, { ...summary, source: "history", live: false, state: "offline", compaction: null });
  assert.equal(state.state, "offline");
  assert.equal(state.compaction, null);
});

test("unknown event types advance seq without touching state", () => {
  const state = baseState();
  const next = applyEvent(state, envelope(6, { type: "something_new", payload: 1 }), 1000);
  assert.equal(next.seq, 6);
  assert.equal(next.state, state.state);
  assert.deepEqual(next.items, state.items);
  // Malformed envelopes are ignored.
  assert.equal(applyEvent(state, envelope(7, { noType: true }), 1000).seq, 7);
  assert.equal(applyEvent(state, null as unknown as EventEnvelope), state);
});

test("setConversationModels dedupes and ignores empty updates", () => {
  const state = baseState({ models: [] });
  assert.equal(setConversationModels(state, []), state);
  const next = setConversationModels(state, [
    { provider: "anthropic", id: "claude" },
    { provider: "anthropic", id: "claude" },
    { provider: "openai", id: "gpt" },
  ]);
  assert.deepEqual(next.models, [
    { provider: "anthropic", id: "claude" },
    { provider: "openai", id: "gpt" },
  ]);
});

test("message_end: assistant arriving after tool_start is placed before its tool card", () => {
  let state = baseState({ state: "busy" });
  state = applyEvent(state, envelope(6, { type: "tool_start", toolCallId: "call_x", toolName: "bash", args: { command: "x" } }), 1000);
  assert.equal(state.items.length, 1);
  assert.equal(state.items[0]?.kind, "tool");

  state = applyEvent(
    state,
    envelope(7, {
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          { type: "text", text: "Working on it" },
          { type: "toolCall", id: "call_x", name: "bash", arguments: { command: "x" } },
        ],
        timestamp: 5000,
      },
    }),
    1100,
  );
  assert.deepEqual(
    state.items.map((item) => item.kind),
    ["assistant", "tool"],
  );
  const tool = state.items[1] as ToolItem;
  assert.equal(tool.id, "tool:call_x");
  assert.equal(tool.status, "running");
  assert.equal(tool.startedAt, 1000);
  assert.deepEqual(tool.args, { command: "x" });

  // A replayed message_end for an assistant that is already in the entries must
  // not move it (or its tool card) to the end of the conversation.
  const entries = [
    { type: "message", id: "e1", parentId: null, timestamp: "2024-12-03T14:00:01.000Z", message: { role: "user", content: "first", timestamp: 1000 } },
    {
      type: "message",
      id: "e2",
      parentId: "e1",
      timestamp: "2024-12-03T14:00:02.000Z",
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "call_a", name: "read", arguments: { path: "a" } }],
        timestamp: 2000,
      },
    },
    { type: "message", id: "e3", parentId: "e2", timestamp: "2024-12-03T14:00:03.000Z", message: { role: "user", content: "second", timestamp: 3000 } },
  ];
  let replayed = baseState({ entries, state: "busy" });
  assert.deepEqual(
    replayed.items.map((item) => item.kind),
    ["user", "assistant", "tool", "user"],
  );
  replayed = applyEvent(
    replayed,
    envelope(6, { type: "message_end", message: { role: "assistant", content: [{ type: "toolCall", id: "call_a", name: "read", arguments: { path: "a" } }], timestamp: 2000 } }),
    1100,
  );
  assert.deepEqual(
    replayed.items.map((item) => item.kind),
    ["user", "assistant", "tool", "user"],
  );
});

test("usage accounting: toolResult and user message_end do not add usage", () => {
  let state = baseState();
  state = applyEvent(
    state,
    envelope(6, {
      type: "message_end",
      message: { role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: "ok" }], usage: { input: 1, totalTokens: 1 }, timestamp: 1 },
    }),
    1000,
  );
  assert.equal(state.usage.totalTokens, 0);
  state = applyEvent(state, envelope(7, { type: "message_end", message: { role: "user", content: "hi", timestamp: 2 } }), 1100);
  assert.equal(state.usage.totalTokens, 0);
  assert.equal(state.items.length, 2);
});

test("conversationFromSnapshot: pagination fields, authoritative usage and fallback entry ids", () => {
  const entries = [
    { type: "custom_message", customType: "note", content: "older", display: true, timestamp: "2024-12-03T14:00:00.000Z" },
    messageEntry("m1", {
      role: "assistant",
      content: [{ type: "text", text: "hi" }],
      usage: { input: 1, output: 1, totalTokens: 2, cost: { total: 0.01 } },
      timestamp: 1000,
    }),
  ];
  const authoritative = { input: 100, output: 50, cacheRead: 10, cacheWrite: 0, totalTokens: 160, costTotal: 0.5 };
  const state = conversationFromSnapshot(
    makeSnapshot({
      entries,
      entriesTruncated: true,
      entriesBefore: "cursor-older",
      entriesStart: 80,
      entryCount: 120,
      usage: authoritative,
    }),
  );
  assert.equal(state.hasMoreOlder, true);
  assert.equal(state.olderCursor, "cursor-older");
  assert.equal(state.entryCount, 120);
  assert.deepEqual(state.usage, authoritative);
  assert.equal(state.items[0]?.id, "custom-entry:e81");

  // Back-compat: absent pagination fields default to no older entries and the
  // tail-only usage summarization.
  const fallbackState = conversationFromSnapshot(makeSnapshot({ entries }));
  assert.equal(fallbackState.hasMoreOlder, false);
  assert.equal(fallbackState.olderCursor, null);
  assert.equal(fallbackState.entryCount, 2);
  assert.equal(fallbackState.usage.totalTokens, 2);
  assert.equal(fallbackState.usage.costTotal, 0.01);
  assert.equal(fallbackState.items[0]?.id, "custom-entry:e1");

  // Explicit null usage also falls back to the tail summary.
  const nullUsage = conversationFromSnapshot(makeSnapshot({ entries, usage: null }));
  assert.equal(nullUsage.usage.totalTokens, 2);
});

test("applyOlderPage: ignores wrong-session/missing pages and updates metadata on empty pages", () => {
  const state = baseState({
    entries: [messageEntry("t1", { role: "user", content: "tail", timestamp: 2000 })],
    entriesTruncated: true,
    entriesBefore: "cursor-tail",
    entriesStart: 2,
    entryCount: 10,
  });

  const wrongSession = applyOlderPage(state, {
    sessionId: "sess-other",
    entries: [messageEntry("o1", { role: "user", content: "older", timestamp: 1000 })],
    before: null,
    hasMore: false,
    startIndex: 0,
    entryCount: 11,
  });
  assert.equal(wrongSession, state);

  const missing = applyOlderPage(state, null as unknown as SessionEntriesPage);
  assert.equal(missing, state);

  // An empty page that changes nothing keeps state identity (avoids loops).
  const unchanged = applyOlderPage(state, {
    sessionId: "sess-1",
    entries: [],
    before: "cursor-tail",
    hasMore: true,
    startIndex: 0,
    entryCount: 10,
  });
  assert.equal(unchanged, state);

  const done = applyOlderPage(state, {
    sessionId: "sess-1",
    entries: [],
    before: null,
    hasMore: false,
    startIndex: 0,
    entryCount: 10,
  });
  assert.notEqual(done, state);
  assert.equal(done.hasMoreOlder, false);
  assert.equal(done.olderCursor, null);
  assert.equal(done.entryCount, 10);
  assert.equal(done.items, state.items);
});

test("applyOlderPage: prepends older items, preserves state fields and advances pagination", () => {
  const state = baseState({
    entries: [messageEntry("t1", { role: "user", content: "tail question", timestamp: 2000 })],
    entriesTruncated: true,
    entriesBefore: "cursor-tail",
    entriesStart: 2,
    entryCount: 4,
    seq: 9,
    state: "busy",
    title: "Kept title",
    compaction: { reason: "manual" },
    streaming: { messageTs: 3000, text: "part", thinking: "" },
  });
  const tailItem = state.items[0];

  const next = applyOlderPage(state, {
    sessionId: "sess-1",
    entries: [
      messageEntry("o1", { role: "user", content: "older question", timestamp: 1000 }),
      messageEntry("o2", { role: "assistant", content: [{ type: "text", text: "older answer" }], timestamp: 1500 }),
    ],
    before: "cursor-more",
    hasMore: true,
    startIndex: 0,
    entryCount: 4,
  });

  assert.equal(next.sessionId, "sess-1");
  assert.equal(next.seq, 9);
  assert.equal(next.state, "busy");
  assert.equal(next.title, "Kept title");
  assert.deepEqual(next.compaction, { reason: "manual" });
  assert.deepEqual(next.streaming, state.streaming);
  assert.deepEqual(next.usage, state.usage);
  assert.deepEqual(next.models, state.models);
  assert.equal(next.source, state.source);
  assert.equal(next.live, state.live);
  assert.equal(next.hasMoreOlder, true);
  assert.equal(next.olderCursor, "cursor-more");
  assert.equal(next.entryCount, 4);
  assert.deepEqual(
    next.items.map((item) => item.kind),
    ["user", "assistant", "user"],
  );
  assert.equal(next.items[2], tailItem);

  const finished = applyOlderPage(next, {
    sessionId: "sess-1",
    entries: [messageEntry("o0", { role: "user", content: "root", timestamp: 500 })],
    before: null,
    hasMore: false,
    startIndex: 0,
    entryCount: 4,
  });
  assert.equal(finished.hasMoreOlder, false);
  assert.equal(finished.olderCursor, null);
  assert.deepEqual(
    finished.items.map((item) => item.kind),
    ["user", "user", "assistant", "user"],
  );
});

test("applyOlderPage: tool call in older page merges with orphan toolResult in tail", () => {
  const state = baseState({
    entries: [
      messageEntry("r1", {
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        content: [{ type: "text", text: "file contents" }],
        isError: false,
        timestamp: 2000,
      }),
      messageEntry("u2", { role: "user", content: "next", timestamp: 2500 }),
    ],
    entriesTruncated: true,
    entriesBefore: "cursor-tail",
    entriesStart: 2,
    entryCount: 4,
  });
  // The tail alone yields an orphan tool card (its call lives in the older page).
  assert.deepEqual(
    state.items.map((item) => item.kind),
    ["tool", "user"],
  );
  const orphan = state.items[0] as ToolItem;
  assert.equal(orphan.id, "tool:call_1");
  assert.equal(orphan.resultText, "file contents");
  assert.equal(orphan.args, undefined);
  const tailUser = state.items[1];

  const next = applyOlderPage(state, {
    sessionId: "sess-1",
    entries: [
      messageEntry("u1", { role: "user", content: "read the file", timestamp: 1000 }),
      messageEntry("a1", {
        role: "assistant",
        content: [
          { type: "text", text: "Reading" },
          { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.ts" } },
        ],
        timestamp: 1500,
      }),
    ],
    before: null,
    hasMore: false,
    startIndex: 0,
    entryCount: 4,
  });

  assert.deepEqual(
    next.items.map((item) => item.kind),
    ["user", "assistant", "tool", "user"],
  );
  const tools = next.items.filter((item) => item.id === "tool:call_1");
  assert.equal(tools.length, 1);
  const tool = tools[0] as ToolItem;
  assert.equal(tool.status, "ok");
  assert.equal(tool.isError, false);
  assert.equal(tool.resultText, "file contents");
  assert.equal(tool.toolName, "read");
  assert.deepEqual(tool.args, { path: "a.ts" });
  assert.equal(tool.timestamp, 1500);
  assert.equal(tool.endedAt, 2000);
  assert.equal(next.items[3], tailUser);
});

test("applyOlderPage: duplicate ids are deduped into the older position", () => {
  const shared = messageEntry("shared", { role: "user", content: "same message", timestamp: 1000 });
  const state = baseState({
    entries: [shared, messageEntry("tail-2", { role: "user", content: "tail only", timestamp: 2000 })],
    entriesTruncated: true,
    entriesBefore: "cursor-tail",
    entriesStart: 1,
    entryCount: 3,
  });
  const tailOnly = state.items[1];

  const next = applyOlderPage(state, {
    sessionId: "sess-1",
    entries: [messageEntry("older-1", { role: "user", content: "older only", timestamp: 500 }), shared],
    before: null,
    hasMore: false,
    startIndex: 0,
    entryCount: 3,
  });

  assert.deepEqual(
    next.items.map((item) => item.kind),
    ["user", "user", "user"],
  );
  const ids = next.items.map((item) => item.id);
  assert.equal(new Set(ids).size, 3);
  assert.equal((next.items[0] as UserItem).text, "older only");
  assert.equal((next.items[1] as UserItem).text, "same message");
  assert.equal((next.items[2] as UserItem).text, "tail only");
  assert.equal(next.items[2], tailOnly);
});
