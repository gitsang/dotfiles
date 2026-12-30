import { test } from "node:test";
import assert from "node:assert/strict";

import {
  appendLocalUserMessage,
  applyEvent,
  applyOlderPage,
  applySessionSummary,
  conversationFromSnapshot,
  dropPendingLocalMessages,
  localUserMessageId,
  reconcileSnapshot,
  removeLocalUserMessage,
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
    source: "live",
    state: "idle",
    model: { provider: "anthropic", id: "claude-sonnet-4-5" },
    thinkingLevel: "medium",
    contextUsage: { tokens: 1000, window: 200000, percent: 0.5 },
    title: "Test session",
    cwd: "/repo",
    sessionFile: "/tmp/sess-1.jsonl",
    live: true,
    owner: "cli",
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
  assert.equal(state.source, "live");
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

test("applySessionSummary: idle clears streaming; starting/source updates; other session ids ignored", () => {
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
    source: "live",
    live: true,
    state: "idle",
    owner: "cli",
    model: null,
    thinkingLevel: null,
    contextUsage: null,
  };
  state = applySessionSummary(state, summary);
  assert.equal(state.state, "idle");
  assert.equal(state.source, "live");
  assert.equal(state.live, true);
  assert.equal(state.owner, "cli");
  assert.equal(state.streaming, null);

  // A `starting` placeholder summary updates the source (CLI Live only allows
  // live | starting) and never invents an offline row.
  state = applySessionSummary(state, { ...summary, source: "starting", live: false });
  assert.equal(state.source, "starting");
  assert.equal(state.live, false);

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
  state = applySessionSummary(state, { ...summary, source: "starting", live: false, state: "idle", compaction: null });
  assert.equal(state.state, "idle");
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

test("reconcileSnapshot: a tail-only snapshot keeps loaded older items and reuses unchanged item identity", () => {
  // Cached state: an older page (entries 0..1) + a 2-entry tail (entries 2..3).
  const cached = conversationFromSnapshot(
    makeSnapshot({
      entries: [
        messageEntry("e0", { role: "user", content: "old question", timestamp: 1000 }),
        messageEntry("e1", { role: "assistant", content: [{ type: "text", text: "old answer" }], timestamp: 1100 }),
      ],
      entriesTruncated: true,
      entriesBefore: "cursor-cached",
      entriesStart: 0,
      entryCount: 4,
      seq: 3,
    }),
  );
  const olderTail = conversationFromSnapshot(
    makeSnapshot({
      entries: [
        messageEntry("e2", { role: "user", content: "recent question", timestamp: 2000 }),
        messageEntry("e3", { role: "assistant", content: [{ type: "text", text: "recent answer" }], timestamp: 2100 }),
      ],
      entriesTruncated: true,
      entriesBefore: "cursor-recent",
      entriesStart: 2,
      entryCount: 4,
      seq: 3,
    }),
  );
  const withOlder: ConversationState = {
    ...olderTail,
    items: [...cached.items, ...olderTail.items],
    hasMoreOlder: true,
    olderCursor: "cursor-older",
  };
  const olderItem = withOlder.items[0];
  const keptTailItem = withOlder.items[2];
  assert.equal(withOlder.items.length, 4);

  // Fresh snapshot: same branch, tail now covers entries 3..4 (one new message).
  const next = reconcileSnapshot(
    withOlder,
    makeSnapshot({
      entries: [
        messageEntry("e3", { role: "assistant", content: [{ type: "text", text: "recent answer" }], timestamp: 2100 }),
        messageEntry("e4", { role: "user", content: "newest question", timestamp: 3000 }),
      ],
      entriesTruncated: true,
      entriesBefore: "cursor-newest",
      entriesStart: 3,
      entryCount: 5,
      seq: 5,
    }),
  );

  // older loaded items survive, and the overlapping tail item keeps its object identity
  assert.equal(next.items.length, 5);
  assert.deepEqual(
    next.items.map((item) => item.kind),
    ["user", "assistant", "user", "assistant", "user"],
  );
  assert.equal(next.items[0], olderItem);
  assert.equal(next.items[2], keptTailItem);
  assert.equal((next.items[4] as UserItem).text, "newest question");
  // metadata comes from the snapshot, the cached pagination baseline is kept
  assert.equal(next.seq, 5);
  assert.equal(next.entryCount, 5);
  assert.equal(next.hasMoreOlder, true);
  assert.equal(next.olderCursor, "cursor-older");
});

test("reconcileSnapshot: drops the cache when continuity cannot be proven", () => {
  const cached = baseState({
    entries: [
      messageEntry("e0", { role: "user", content: "one", timestamp: 1000 }),
      messageEntry("e1", { role: "assistant", content: [{ type: "text", text: "two" }], timestamp: 1100 }),
    ],
    entriesStart: 0,
    entryCount: 2,
    seq: 4,
  });

  // branch switch / tail moved past the cache: no overlapping item id
  const branched = reconcileSnapshot(
    cached,
    makeSnapshot({
      entries: [messageEntry("b9", { role: "user", content: "other branch", timestamp: 2000 })],
      entriesTruncated: true,
      entriesBefore: "cursor-tail",
      entriesStart: 5,
      entryCount: 9,
      seq: 6,
    }),
  );
  assert.deepEqual(
    branched.items.map((item) => item.kind),
    ["user"],
  );
  assert.equal((branched.items[0] as UserItem).text, "other branch");
  assert.equal(branched.hasMoreOlder, true);
  assert.equal(branched.olderCursor, "cursor-tail");

  // compaction/fork shrank the branch → rebuild from the snapshot
  const shrank = reconcileSnapshot(
    cached,
    makeSnapshot({
      entries: [messageEntry("c0", { role: "user", content: "compacted", timestamp: 3000 })],
      entriesStart: 1,
      entryCount: 1,
      seq: 7,
    }),
  );
  assert.deepEqual(
    shrank.items.map((item) => item.kind),
    ["user"],
  );
  assert.equal((shrank.items[0] as UserItem).text, "compacted");

  // an older snapshot (seq went backwards) never merges into the cache
  const stale = reconcileSnapshot(
    cached,
    makeSnapshot({
      entries: [messageEntry("e1", { role: "assistant", content: [{ type: "text", text: "two" }], timestamp: 1100 })],
      entriesStart: 1,
      entryCount: 2,
      seq: 2,
    }),
  );
  assert.equal(stale.items.length, 1);
  assert.equal(stale.seq, 2);

  // a different session id never reuses the cache
  const other = reconcileSnapshot(cached, makeSnapshot({ id: "sess-2", entries: [], entryCount: 0, seq: 1 }));
  assert.equal(other.sessionId, "sess-2");

  // no cached state at all: plain snapshot conversion
  const fresh = reconcileSnapshot(null, makeSnapshot({ entries: [messageEntry("e0", { role: "user", content: "hi", timestamp: 1 })] }));
  assert.deepEqual(
    fresh.items.map((item) => item.kind),
    ["user"],
  );
});

test("reconcileSnapshot: tail starting at the cached start takes the snapshot pagination and streaming draft", () => {
  const cached = baseState({
    entries: [messageEntry("e0", { role: "user", content: "hello", timestamp: 1000 })],
    entriesTruncated: false,
    entriesStart: 0,
    entryCount: 1,
    seq: 2,
    streaming: { messageTs: 1500, text: "par", thinking: "" },
  });
  const next = reconcileSnapshot(
    cached,
    makeSnapshot({
      entries: [
        messageEntry("e0", { role: "user", content: "hello", timestamp: 1000 }),
        messageEntry("e1", { role: "assistant", content: [{ type: "text", text: "hi there" }], timestamp: 1200 }),
      ],
      entriesTruncated: true,
      entriesBefore: "cursor-here",
      entriesStart: 0,
      entryCount: 2,
      seq: 4,
      streaming: null,
    }),
  );
  assert.equal(next.items.length, 2);
  // same content → identical object reused (React.memo stays effective)
  assert.equal(next.items[0], cached.items[0]);
  assert.equal(next.hasMoreOlder, true);
  assert.equal(next.olderCursor, "cursor-here");
  assert.equal(next.entryCount, 2);
  assert.equal(next.streaming, null);
});

test("reconcileSnapshot: a tail window cut between toolCall and toolResult keeps the cached card's args", () => {
  // Cached conversation: the whole exchange (assistant toolCall + its toolResult).
  const cached = conversationFromSnapshot(
    makeSnapshot({
      entries: [
        messageEntry("a1", {
          role: "assistant",
          content: [
            { type: "text", text: "Reading the file" },
            { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.ts" } },
          ],
          timestamp: 1500,
        }),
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
      entriesStart: 0,
      entryCount: 3,
      seq: 4,
    }),
  );
  const cardBefore = cached.items.find((item) => item.id === "tool:call_1") as ToolItem;
  assert.equal(cardBefore.kind, "tool");
  assert.deepEqual(cardBefore.args, { path: "a.ts" });
  assert.equal(cardBefore.resultText, "file contents");
  const precedingItems = cached.items.slice(0, cached.items.findIndex((item) => item.id === "tool:call_1"));
  assert.ok(precedingItems.length > 0);

  // Fresh snapshot whose tail starts AT the toolResult: its toolCall is outside the
  // window, so the tail alone yields an orphan card without args.
  const next = reconcileSnapshot(
    cached,
    makeSnapshot({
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
      entriesBefore: "cursor-orphan",
      entriesStart: 1,
      entryCount: 3,
      seq: 5,
    }),
  );

  // the complete card survives (args kept, no duplicate, older item untouched)
  const cards = next.items.filter((item) => item.id === "tool:call_1");
  assert.equal(cards.length, 1);
  const card = cards[0] as ToolItem;
  assert.deepEqual(card.args, { path: "a.ts" });
  assert.equal(card.toolName, "read");
  assert.equal(card.resultText, "file contents");
  assert.equal(card.status, "ok");
  assert.equal(card.isError, false);
  assert.equal(next.items[0], precedingItems[0]);
  assert.equal(next.items.length, cached.items.length);
  // the merged card is a fresh object (content/state came from the snapshot-merged
  // item) while the untouched user message keeps its object identity
  const cachedUser = cached.items[cached.items.length - 1];
  assert.equal(next.items[next.items.length - 1], cachedUser);
  assert.notEqual(next.items[1], cardBefore);
});

test("reconcileSnapshot: branching back before a cached toolResult drops the stale result", () => {
  const toolCallEntry = messageEntry("a1", {
    role: "assistant",
    content: [
      { type: "text", text: "Reading the file" },
      { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.ts" } },
    ],
    timestamp: 1500,
  });
  // Cached conversation of the older branch: the toolCall already has its result.
  const cached = conversationFromSnapshot(
    makeSnapshot({
      entries: [
        toolCallEntry,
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
      entriesStart: 0,
      entryCount: 3,
      seq: 4,
    }),
  );
  const cachedCard = cached.items.find((item) => item.id === "tool:call_1") as ToolItem;
  assert.equal(cachedCard.status, "ok");
  assert.equal(cachedCard.resultText, "file contents");
  const cachedUser = cached.items[cached.items.length - 1];

  // Branch switched to one that stops before the toolResult (its entryCount is not
  // smaller than the cache), so the snapshot's card is pending and has no result.
  const next = reconcileSnapshot(
    cached,
    makeSnapshot({
      entries: [
        toolCallEntry,
        messageEntry("u2", { role: "user", content: "next", timestamp: 2500 }),
      ],
      entriesTruncated: true,
      entriesBefore: "cursor-branch",
      entriesStart: 1,
      entryCount: 3,
      seq: 5,
    }),
  );

  const cards = next.items.filter((item) => item.id === "tool:call_1");
  assert.equal(cards.length, 1);
  const card = cards[0] as ToolItem;
  // status/result come from the fresh snapshot, not from the cached completed card
  assert.equal(card.status, "pending");
  assert.equal(card.resultText, undefined);
  assert.equal(card.isError, undefined);
  // the fresh card still carries its own args (it is not the orphan case)
  assert.deepEqual(card.args, { path: "a.ts" });
  // the unchanged user message keeps its cached object identity
  assert.equal(next.items[next.items.length - 1], cachedUser);
});

test("truncated tool output: the marker survives snapshots, older pages and reconcile", () => {
  const truncatedEntry = {
    ...messageEntry("e-trunc", {
      role: "toolResult",
      toolCallId: "call_9",
      toolName: "bash",
      content: "prefix of a huge output",
      isError: false,
      timestamp: 2000,
    }),
    truncated: true,
    originalBytes: 1_800_000,
    keptBytes: 32_768,
    entryRef: "ref-trunc",
  };
  const state = baseState({ entries: [truncatedEntry], entriesTruncated: true, entriesBefore: "cursor-1", entryCount: 2 });
  const card = state.items.find((item) => item.kind === "tool") as ToolItem;
  assert.equal(card.resultText, "prefix of a huge output");
  assert.deepEqual(card.truncated, { originalBytes: 1_800_000, keptBytes: 32_768, entryRef: "ref-trunc" });

  // an older page of a DIFFERENT entry keeps its own marker info
  const olderEntry = {
    ...truncatedEntry,
    id: "e-trunc-older",
    entryRef: "ref-older",
    message: { ...truncatedEntry.message, toolCallId: "call_8" },
  };
  const page: SessionEntriesPage = {
    sessionId: "sess-1",
    entries: [olderEntry],
    before: "cursor-2",
    hasMore: false,
    startIndex: 0,
    entryCount: 2,
  };
  const withOlder = applyOlderPage(state, page);
  const olderCard = withOlder.items[0] as ToolItem;
  assert.equal(olderCard.toolCallId, "call_8");
  assert.equal(olderCard.truncated?.entryRef, "ref-older");

  // a page repeating the same entry merges into the cached card and keeps the
  // newer (cached) ref, so the card never points at a stale one
  const mergedPage: SessionEntriesPage = { ...page, entries: [{ ...truncatedEntry, entryRef: "ref-stale" }], entryCount: 3 };
  const merged = applyOlderPage(state, mergedPage);
  const mergedCards = merged.items.filter((item) => item.kind === "tool") as ToolItem[];
  assert.equal(mergedCards.length, 1);
  assert.equal(mergedCards[0].truncated?.entryRef, "ref-trunc");

  // a fresh snapshot with the same truncated entry keeps the marker
  const next = reconcileSnapshot(state, makeSnapshot({ entries: [truncatedEntry], entriesBefore: "cursor-1", entryCount: 2, seq: 6 }));
  const nextCard = next.items.find((item) => item.kind === "tool") as ToolItem;
  assert.deepEqual(nextCard.truncated, { originalBytes: 1_800_000, keptBytes: 32_768, entryRef: "ref-trunc" });
});

// ---------------------------------------------------------------------------
// R1: local optimistic echoes of sent user messages
// ---------------------------------------------------------------------------

test("local echo: a sent message appears immediately, once, and is replaced in place by the real message_end", () => {
  const entries = [
    messageEntry("e1", { role: "user", content: "first", timestamp: 1000 }),
    messageEntry("e2", { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 1100 }),
  ];
  let state = baseState({ entries, state: "busy", seq: 5, entryCount: 2 });
  const before = state;

  state = appendLocalUserMessage(state, "follow up", 5000);
  assert.equal(state.items.length, 3);
  const echo = state.items[2] as UserItem;
  assert.equal(echo.kind, "user");
  assert.equal(echo.text, "follow up");
  assert.equal(echo.pending, true);
  assert.equal(echo.timestamp, 5000);
  assert.equal(echo.id, localUserMessageId("follow up", 5000));
  assert.ok(echo.id.startsWith("local-user:"), "echo ids never collide with real entry ids (user:<ts>:<hash>)");
  // not a server entry: seq / entryCount / pagination stay untouched
  assert.equal(state.seq, before.seq);
  assert.equal(state.entryCount, before.entryCount);
  assert.equal(state.hasMoreOlder, before.hasMoreOlder);
  assert.equal(state.olderCursor, before.olderCursor);

  // the real user message arrives (after the current turn, for a steered message)
  state = applyEvent(
    state,
    envelope(6, { type: "message_end", message: { role: "user", content: "follow up", timestamp: 6000 } }),
    6000,
  );
  assert.equal(state.items.length, 3, "no duplicate: the echo is replaced, not appended next to");
  const real = state.items[2] as UserItem;
  assert.equal(real.text, "follow up");
  assert.equal(real.pending, undefined);
  assert.equal(real.timestamp, 6000);
  assert.notEqual(real.id, echo.id);
  // order preserved: the message stays where the echo was, before the new reply
  state = applyEvent(
    state,
    envelope(7, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "reply" }], timestamp: 6100 } }),
    6100,
  );
  assert.deepEqual(
    state.items.map((item) => item.kind),
    ["user", "assistant", "user", "assistant"],
  );
});

test("local echo: a steered message on a busy session renders AFTER the in-flight assistant message", () => {
  // pi only appends a steered user message when the current assistant message
  // ends, so the assistant `message_end` arrives BEFORE the real user one.
  const entries = [
    messageEntry("e1", { role: "user", content: "first", timestamp: 1000 }),
    messageEntry("e2", { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 1100 }),
  ];
  let state = baseState({ entries, state: "busy", seq: 5, entryCount: 2 });

  // 1. the user steers while the assistant is streaming: local echo at the tail
  state = appendLocalUserMessage(state, "steer this", 5000);
  assert.deepEqual(
    state.items.map((item) => item.kind),
    ["user", "assistant", "user"],
  );
  assert.equal((state.items[2] as UserItem).pending, true);

  // 2. the in-flight assistant message_end lands FIRST: it belongs before the echo
  state = applyEvent(
    state,
    envelope(6, { type: "message_end", message: { role: "assistant", content: [{ type: "text", text: "in-flight reply" }], timestamp: 6000 } }),
    6000,
  );
  assert.deepEqual(
    state.items.map((item) => item.kind),
    ["user", "assistant", "assistant", "user"],
  );
  const assistant = state.items[2] as AssistantItem;
  assert.deepEqual(assistant.blocks, [{ type: "text", text: "in-flight reply" }]);
  assert.equal((state.items[3] as UserItem).pending, true, "the echo stays a pending tail item");

  // 3. the real user message_end then retires the echo in place, i.e. at the tail:
  // branch order is assistant-then-user, so the render order must be too
  state = applyEvent(
    state,
    envelope(7, { type: "message_end", message: { role: "user", content: "steer this", timestamp: 6100 } }),
    6100,
  );
  assert.deepEqual(
    state.items.map((item) => item.kind),
    ["user", "assistant", "assistant", "user"],
  );
  const steer = state.items[3] as UserItem;
  assert.equal(steer.text, "steer this");
  assert.equal(steer.pending, undefined);
  assert.equal(steer.timestamp, 6100);
  assert.equal(state.items.filter((item) => item.kind === "user" && item.pending === true).length, 0);
  assert.equal(state.items.filter((item) => item.kind === "user").length, 2, "no duplicate, nothing dropped");

  // 4. a tool card of the in-flight turn also lands before the pending echo
  let withEcho = appendLocalUserMessage(state, "second steer", 7000);
  withEcho = applyEvent(withEcho, envelope(8, { type: "tool_start", toolCallId: "call_9", toolName: "bash", args: {} }), 7000);
  assert.deepEqual(
    withEcho.items.map((item) => item.kind),
    ["user", "assistant", "assistant", "user", "tool", "user"],
  );
  assert.equal((withEcho.items[5] as UserItem).pending, true);
});

test("local echo: two identical sends resolve oldest-first (FIFO), and pending echoes never render twice", () => {
  let state = baseState({ entries: [messageEntry("e1", { role: "user", content: "hi", timestamp: 1000 })], state: "busy" });
  state = appendLocalUserMessage(state, "ping", 5000);
  state = appendLocalUserMessage(state, "ping", 5001);
  assert.deepEqual(
    state.items.filter((item) => item.kind === "user").map((item) => (item as UserItem).pending === true),
    [false, true, true],
  );

  // first real "ping" retires the oldest echo only
  state = applyEvent(state, envelope(6, { type: "message_end", message: { role: "user", content: "ping", timestamp: 6000 } }), 6000);
  const afterFirst = state.items.filter((item) => item.kind === "user") as UserItem[];
  assert.equal(afterFirst.length, 3);
  assert.equal(afterFirst[1].pending, undefined);
  assert.equal(afterFirst[1].timestamp, 6000);
  assert.equal(afterFirst[2].pending, true, "the second echo is still waiting");

  // second real "ping" retires the remaining echo
  state = applyEvent(state, envelope(7, { type: "message_end", message: { role: "user", content: "ping", timestamp: 7000 } }), 7000);
  const afterSecond = state.items.filter((item) => item.kind === "user") as UserItem[];
  assert.equal(afterSecond.length, 3);
  assert.deepEqual(afterSecond.map((item) => item.pending === true), [false, false, false]);
  assert.equal(state.items.filter((item) => item.kind === "user" && item.pending === true).length, 0);
});

test("local echo: a replayed real message (already in the snapshot) keeps a single copy", () => {
  // the snapshot already carries the message the echo was created for
  const realMessage = { role: "user", content: "already there", timestamp: 6000 };
  const entries = [messageEntry("e1", realMessage)];
  let state = baseState({ entries });
  state = appendLocalUserMessage(state, "already there", 5000);
  assert.equal(state.items.length, 2);

  state = applyEvent(state, envelope(6, { type: "message_end", message: realMessage }), 6000);
  const users = state.items.filter((item) => item.kind === "user") as UserItem[];
  assert.equal(users.length, 1);
  assert.equal(users[0].pending, undefined);
  assert.equal(users[0].timestamp, 6000);
});

test("local echo: reconcileSnapshot keeps an unconfirmed echo, drops one the fresh snapshot contains", () => {
  const base = baseState({
    entries: [
      messageEntry("e1", { role: "user", content: "first", timestamp: 1000 }),
      messageEntry("e2", { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 1100 }),
    ],
    entriesTruncated: true,
    entriesBefore: "cursor-1",
    entriesStart: 0,
    entryCount: 2,
    seq: 5,
  });

  // (a) the snapshot does not contain the sent message yet → the echo survives
  const withEcho = appendLocalUserMessage(base, "not yet persisted", 5000);
  const kept = reconcileSnapshot(
    withEcho,
    makeSnapshot({
      entries: [
        messageEntry("e1", { role: "user", content: "first", timestamp: 1000 }),
        messageEntry("e2", { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 1100 }),
      ],
      entriesTruncated: true,
      entryCount: 2,
      seq: 6,
    }),
  );
  const echoed = kept.items.filter((item) => item.kind === "user") as UserItem[];
  assert.equal(echoed.length, 2);
  assert.equal(echoed[1].text, "not yet persisted");
  assert.equal(echoed[1].pending, true);
  assert.equal(kept.entryCount, 2, "the echo must not inflate entryCount (pagination baseline)");

  // (b) the snapshot now contains the real message → the echo is retired, no duplicate
  const retired = reconcileSnapshot(
    withEcho,
    makeSnapshot({
      entries: [
        messageEntry("e2", { role: "assistant", content: [{ type: "text", text: "ok" }], timestamp: 1100 }),
        messageEntry("e3", { role: "user", content: "not yet persisted", timestamp: 6000 }),
      ],
      entriesTruncated: true,
      entriesBefore: "cursor-2",
      entriesStart: 1,
      entryCount: 3,
      seq: 6,
    }),
  );
  const users = retired.items.filter((item) => item.kind === "user") as UserItem[];
  assert.equal(users.length, 2);
  assert.equal(users.filter((item) => item.pending === true).length, 0);
  assert.deepEqual(
    users.map((item) => item.text),
    ["first", "not yet persisted"],
  );

  // (c) an OLD real message with the same text does not swallow a new echo
  const sameTextBase = baseState({
    entries: [messageEntry("e1", { role: "user", content: "ping", timestamp: 1000 })],
    seq: 5,
  });
  const withNewEcho = appendLocalUserMessage(sameTextBase, "ping", 5000);
  const carried = reconcileSnapshot(
    withNewEcho,
    makeSnapshot({
      entries: [messageEntry("e1", { role: "user", content: "ping", timestamp: 1000 })],
      seq: 6,
    }),
  );
  const sameText = carried.items.filter((item) => item.kind === "user") as UserItem[];
  assert.equal(sameText.length, 2);
  assert.equal(sameText[1].pending, true);
});

test("local echo: failed sends remove the echo again, session switches drop all pending ones", () => {
  let state = baseState({ entries: [messageEntry("e1", { role: "user", content: "hi", timestamp: 1000 })] });
  const echoId = localUserMessageId("will fail", 5000);
  state = appendLocalUserMessage(state, "will fail", 5000);
  assert.equal(state.items.length, 2);

  // other items are never touched by a foreign id
  assert.equal(removeLocalUserMessage(state, "user:1:nope"), state);
  const removed = removeLocalUserMessage(state, echoId);
  assert.equal(removed.items.length, 1);
  assert.equal((removed.items[0] as UserItem).text, "hi");

  // session switch / reopen: pending echoes are dropped, real items stay
  const withEcho = appendLocalUserMessage(removed, "pending one", 6000);
  const dropped = dropPendingLocalMessages(withEcho);
  assert.equal(dropped.items.length, 1);
  assert.equal((dropped.items[0] as UserItem).text, "hi");
  // idempotent and free of allocations when there is nothing to drop
  assert.equal(dropPendingLocalMessages(dropped), dropped);
});

// ---------------------------------------------------------------------------
// Live `message_end` truncation marker (方案 A) + pending queue mirror
// ---------------------------------------------------------------------------

test("applyEvent(message_end): a capped live toolResult carries the marker, an assistant message does not", () => {
  // no toolCall in the history: the toolResult becomes an orphan card
  const state = baseState();
  const liveTruncated = applyEvent(
    state,
    envelope(6, {
      type: "message_end",
      message: {
        role: "toolResult",
        toolCallId: "call_7",
        toolName: "bash",
        content: "live prefix",
        isError: false,
        timestamp: 2000,
      },
      truncated: true,
      originalBytes: 120_000,
      keptBytes: 32_768,
      entryRef: "ref-live-7",
    }),
  );
  const card = liveTruncated.items.find((item) => item.kind === "tool") as ToolItem;
  assert.equal(card.resultText, "live prefix");
  assert.equal(card.status, "ok");
  assert.deepEqual(card.truncated, { originalBytes: 120_000, keptBytes: 32_768, entryRef: "ref-live-7" });

  // the same message WITHOUT a marker produces a card with no truncated field
  const plain = applyEvent(
    state,
    envelope(6, {
      type: "message_end",
      message: { role: "toolResult", toolCallId: "call_8", toolName: "bash", content: "small", timestamp: 2000 },
    }),
  );
  const plainCard = plain.items.find((item) => item.kind === "tool") as ToolItem;
  assert.equal("truncated" in plainCard, false);

  // assistant text is never capped: no marker, no truncated field
  const assistant = applyEvent(
    state,
    envelope(6, {
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text: "a".repeat(50_000) }], timestamp: 2000 },
    }),
  );
  const assistantItem = assistant.items.find((item) => item.kind === "assistant") as AssistantItem;
  assert.equal("truncated" in assistantItem, false);
  assert.equal(assistantItem.blocks[0].type, "text");
  assert.equal(assistantItem.blocks[0].type === "text" ? assistantItem.blocks[0].text.length : 0, 50_000);

  // a capped bashExecution (custom card) carries the marker too
  const bash = applyEvent(
    state,
    envelope(6, {
      type: "message_end",
      message: { role: "bashExecution", command: "cat big", output: "bash prefix", timestamp: 3000 },
      truncated: true,
      originalBytes: 90_000,
      keptBytes: 32_768,
      entryRef: "ref-bash",
    }),
  );
  const custom = bash.items.find((item) => item.kind === "custom");
  assert.equal(custom?.kind === "custom" ? custom.truncated?.entryRef : null, "ref-bash");
});

test("applyEvent(message_end): a capped live tool result merges into its snapshot-capped card (reconcile keeps the marker)", () => {
  const truncatedEntry = {
    ...messageEntry("e-trunc", {
      role: "toolResult",
      toolCallId: "call_9",
      toolName: "bash",
      content: "prefix of a huge output",
      isError: false,
      timestamp: 2000,
    }),
    truncated: true,
    originalBytes: 1_800_000,
    keptBytes: 32_768,
    entryRef: "ref-trunc",
  };
  const cached = baseState({ entries: [truncatedEntry], entryCount: 1 });
  assert.equal((cached.items[0] as ToolItem).truncated?.entryRef, "ref-trunc");

  // the live frame repeats the same (capped) message with the same marker
  const live = applyEvent(
    cached,
    envelope(6, {
      type: "message_end",
      message: truncatedEntry.message,
      truncated: true,
      originalBytes: 1_800_000,
      keptBytes: 32_768,
      entryRef: "ref-trunc",
    }),
  );
  const cards = live.items.filter((item) => item.kind === "tool") as ToolItem[];
  assert.equal(cards.length, 1, "no duplicate card for a capped live frame");
  assert.equal(cards[0].truncated?.entryRef, "ref-trunc");
  assert.equal(cards[0].resultText, "prefix of a huge output");

  // reconciling a later snapshot keeps exactly one capped card
  const next = reconcileSnapshot(live, makeSnapshot({ entries: [truncatedEntry], entryCount: 1, seq: 7 }));
  const nextCards = next.items.filter((item) => item.kind === "tool") as ToolItem[];
  assert.equal(nextCards.length, 1);
  assert.deepEqual(nextCards[0].truncated, { originalBytes: 1_800_000, keptBytes: 32_768, entryRef: "ref-trunc" });
});

test("conversationFromSnapshot reads the queue mirror (absent → empty, never a phantom)", () => {
  assert.deepEqual(baseState().queue, { steering: [], followUp: [] });
  const fromWire = baseState({ queue: { steering: ["steer one", "steer two"], followUp: ["later"] } });
  assert.deepEqual(fromWire.queue, { steering: ["steer one", "steer two"], followUp: ["later"] });
  // malformed payloads degrade to the empty queue
  const malformed = baseState({ queue: { steering: ["ok", 7] as unknown as string[], followUp: "nope" as unknown as string[] } });
  assert.deepEqual(malformed.queue, { steering: ["ok"], followUp: [] });
});

test("applyEvent(queue): replaces the whole queue, ignores stale seq and keeps the reducer state", () => {
  const state = baseState({ seq: 5, queue: { steering: ["a"], followUp: [] } });

  const next = applyEvent(state, envelope(6, { type: "queue", steering: ["a", "b"], followUp: ["c"] }));
  assert.deepEqual(next.queue, { steering: ["a", "b"], followUp: ["c"] });
  assert.equal(next.seq, 6);
  assert.equal(next.items, state.items, "a queue frame never touches the items");

  // draining the queue is an ordinary replacement
  const drained = applyEvent(next, envelope(7, { type: "queue", steering: [], followUp: [] }));
  assert.deepEqual(drained.queue, { steering: [], followUp: [] });

  // a stale envelope (<= seq) is dropped entirely
  const stale = applyEvent(drained, envelope(7, { type: "queue", steering: ["ghost"], followUp: [] }));
  assert.equal(stale, drained);

  // malformed values degrade to the empty queue instead of crashing
  const malformed = applyEvent(drained, envelope(8, { type: "queue", steering: null }));
  assert.deepEqual(malformed.queue, { steering: [], followUp: [] });

  // a snapshot with a queue overrides the cached one on reconnect
  const reconnected = reconcileSnapshot(drained, makeSnapshot({ seq: 9, queue: { steering: ["after reconnect"], followUp: [] } }));
  assert.deepEqual(reconnected.queue, { steering: ["after reconnect"], followUp: [] });
});
