import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyEditorText,
  applyEvent,
  applySessionSummary,
  conversationFromSnapshot,
  emptyUiSurfaces,
  normalizeUiSurfaces,
  pendingPrompt,
  removePendingPrompt,
  setConversationModels,
  streamDraftText,
} from "./stream.ts";
import type {
  AssistantItem,
  ConversationState,
  EventEnvelope,
  SessionSnapshot,
  SessionSummary,
  ToolItem,
  UiPromptRequest,
  UiSurfaces,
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
    pendingUiPrompts: [],
    models: [{ provider: "anthropic", id: "claude-sonnet-4-5" }],
    ...overrides,
  };
}

function envelope(seq: number, event: Record<string, unknown>): EventEnvelope {
  return { seq, event: event as never };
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
      pendingUiPrompts: [{ requestId: "req-1", kind: "confirm", title: "Run?", timeoutMs: 5000 }],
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
  assert.equal(state.pendingUiPrompts.length, 1);
  assert.equal(state.pendingUiPrompts[0]?.requestId, "req-1");
  assert.equal(state.models.length, 1);
});

test("conversationFromSnapshot normalizes missing/odd prompt fields", () => {
  const state = conversationFromSnapshot(
    makeSnapshot({
      pendingUiPrompts: [
        { requestId: "req-x", kind: "bogus", title: "T", options: ["a", 2], timeoutMs: 0 } as unknown as UiPromptRequest,
        { kind: "confirm", title: "no id" } as unknown as UiPromptRequest,
      ],
      streaming: { messageTs: null, text: "", thinking: "" },
    }),
  );
  assert.equal(state.streaming, null);
  assert.equal(state.pendingUiPrompts.length, 1);
  const prompt = state.pendingUiPrompts[0];
  assert.equal(prompt?.requestId, "req-x");
  assert.equal(prompt?.kind, "input");
  assert.deepEqual(prompt?.options, ["a"]);
  assert.equal(prompt?.timeoutMs, 300000);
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

test("ui_prompt lifecycle: queue, dedupe, settle, helper removal", () => {
  let state = baseState();
  state = applyEvent(
    state,
    envelope(6, { type: "ui_prompt", requestId: "req-1", kind: "confirm", title: "Proceed?", message: "Run the command?", timeoutMs: 60000 }),
    1000,
  );
  assert.equal(state.pendingUiPrompts.length, 1);
  assert.equal(pendingPrompt(state)?.requestId, "req-1");
  assert.equal(pendingPrompt(state)?.message, "Run the command?");

  // Same requestId again is deduped.
  state = applyEvent(state, envelope(7, { type: "ui_prompt", requestId: "req-1", kind: "confirm", title: "Proceed?" }), 1100);
  assert.equal(state.pendingUiPrompts.length, 1);

  // Queue a second prompt; only the first is returned by pendingPrompt.
  state = applyEvent(
    state,
    envelope(8, { type: "ui_prompt", requestId: "req-2", kind: "select", title: "Pick one", options: ["a", "b"] }),
    1200,
  );
  assert.equal(state.pendingUiPrompts.length, 2);
  assert.equal(pendingPrompt(state)?.requestId, "req-1");
  assert.equal(state.pendingUiPrompts[1]?.timeoutMs, 300000);
  assert.deepEqual(state.pendingUiPrompts[1]?.options, ["a", "b"]);

  // Settle by terminal/timeout: removed from the queue.
  state = applyEvent(state, envelope(9, { type: "ui_prompt_settled", requestId: "req-1", source: "terminal" }), 1300);
  assert.deepEqual(state.pendingUiPrompts.map((p) => p.requestId), ["req-2"]);
  assert.equal(pendingPrompt(state)?.requestId, "req-2");

  // Settling an unknown request is a no-op except seq.
  const before = state;
  state = applyEvent(state, envelope(10, { type: "ui_prompt_settled", requestId: "nope" }), 1400);
  assert.equal(state.seq, 10);
  assert.deepEqual(state.pendingUiPrompts, before.pendingUiPrompts);

  // Optimistic removal after ui_prompt_result succeeds.
  state = removePendingPrompt(state, "req-2");
  assert.equal(state.pendingUiPrompts.length, 0);
  assert.equal(pendingPrompt(state), null);
  assert.equal(pendingPrompt(null), null);
});

test("applySessionSummary: offline clears streaming/prompts; other session ids ignored", () => {
  let state = baseState({
    state: "busy",
    streaming: { messageTs: 1, text: "work", thinking: "" },
    pendingUiPrompts: [{ requestId: "req-1", kind: "confirm", title: "?", timeoutMs: 1000 }],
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
  assert.equal(state.pendingUiPrompts.length, 0);

  const other = { ...summary, id: "sess-other", state: "busy" as const, title: "Other" };
  const unchanged = applySessionSummary(state, other);
  assert.equal(unchanged, state);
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

// ---------------------------------------------------------------------------
// P1 plugin UI surfaces (snapshot.ui + status/widget/header/footer/title)
// ---------------------------------------------------------------------------

test("conversationFromSnapshot: ui defaults to empty surfaces when absent", () => {
  const state = baseState();
  assert.deepEqual(state.ui, { statuses: {}, widgets: [], header: null, footer: null, windowTitle: null });
  assert.deepEqual(normalizeUiSurfaces(undefined), emptyUiSurfaces());
  assert.deepEqual(normalizeUiSurfaces(null), emptyUiSurfaces());
  assert.deepEqual(normalizeUiSurfaces("nope"), emptyUiSurfaces());
  // Every normalize call returns fresh collections (never shared).
  assert.notEqual(emptyUiSurfaces().statuses, emptyUiSurfaces().statuses);
});

test("conversationFromSnapshot: ui is normalized defensively (order, drops, defaults)", () => {
  const raw = {
    statuses: { a: "1", bad: 2, "": "x" },
    widgets: [
      { key: "w1", placement: "belowEditor", lines: ["one", 3, "two"] },
      { key: "", placement: "aboveEditor", lines: ["no key"] },
      { key: "empty", placement: "aboveEditor", lines: [] },
      { key: "w3", placement: "sideways", lines: ["x"] },
      { key: "w1", placement: "nope", lines: ["replaced"] },
      "garbage",
    ],
    header: "not-an-array",
    footer: ["f1", "f2"],
    windowTitle: "   ",
  } as unknown as UiSurfaces;
  const state = baseState({ ui: raw });
  assert.deepEqual(state.ui.statuses, { a: "1" });
  // Upsert by key keeps the first-set position; invalid placement -> aboveEditor.
  assert.deepEqual(state.ui.widgets, [
    { key: "w1", placement: "aboveEditor", lines: ["replaced"] },
    { key: "w3", placement: "aboveEditor", lines: ["x"] },
  ]);
  assert.equal(state.ui.header, null);
  assert.deepEqual(state.ui.footer, ["f1", "f2"]);
  assert.equal(state.ui.windowTitle, null);

  const titled = baseState({
    ui: { statuses: {}, widgets: [], header: [], footer: [], windowTitle: "Build: green" },
  });
  assert.equal(titled.ui.header, null);
  assert.equal(titled.ui.footer, null);
  assert.equal(titled.ui.windowTitle, "Build: green");
});

test("status events: set/update/clear preserve insertion order and advance seq", () => {
  let state = baseState(); // snapshot seq = 5
  state = applyEvent(state, envelope(6, { type: "status", key: "a", text: "1" }), 1000);
  state = applyEvent(state, envelope(7, { type: "status", key: "b", text: "2" }), 1000);
  state = applyEvent(state, envelope(8, { type: "status", key: "a", text: "1b" }), 1000);
  assert.deepEqual(Object.keys(state.ui.statuses), ["a", "b"]);
  assert.equal(state.ui.statuses.a, "1b");
  assert.equal(state.ui.statuses.b, "2");
  assert.equal(state.seq, 8);

  // Clearing removes the key; remaining keys keep their order.
  state = applyEvent(state, envelope(9, { type: "status", key: "a", text: null }), 1000);
  assert.deepEqual(state.ui.statuses, { b: "2" });
  assert.equal(state.seq, 9);

  // Clearing an unknown key or a malformed event still advances seq, no crash.
  state = applyEvent(state, envelope(10, { type: "status", key: "zzz", text: null }), 1000);
  assert.deepEqual(state.ui.statuses, { b: "2" });
  assert.equal(state.seq, 10);
  state = applyEvent(state, envelope(11, { type: "status", text: "orphan" }), 1000);
  assert.deepEqual(state.ui.statuses, { b: "2" });
  assert.equal(state.seq, 11);
  // Re-setting a cleared key appends it at the end again.
  state = applyEvent(state, envelope(12, { type: "status", key: "a", text: "1c" }), 1000);
  assert.deepEqual(Object.keys(state.ui.statuses), ["b", "a"]);
});

test("widget events: upsert by key keeps first-set order; null/[] clears", () => {
  let state = baseState();
  state = applyEvent(state, envelope(6, { type: "widget", key: "w1", placement: "aboveEditor", lines: ["a"] }), 1000);
  state = applyEvent(state, envelope(7, { type: "widget", key: "w2", placement: "belowEditor", lines: ["b"] }), 1000);
  // Omitted placement keeps the existing placement.
  state = applyEvent(state, envelope(8, { type: "widget", key: "w1", lines: ["a2"] }), 1000);
  assert.deepEqual(state.ui.widgets, [
    { key: "w1", placement: "aboveEditor", lines: ["a2"] },
    { key: "w2", placement: "belowEditor", lines: ["b"] },
  ]);
  // Explicit placement change replaces in place (first-set position kept).
  state = applyEvent(state, envelope(9, { type: "widget", key: "w1", placement: "belowEditor", lines: ["a3", "x"] }), 1000);
  assert.deepEqual(state.ui.widgets.map((widget) => widget.key), ["w1", "w2"]);
  assert.deepEqual(state.ui.widgets[0], { key: "w1", placement: "belowEditor", lines: ["a3", "x"] });
  // A new key without placement defaults to aboveEditor.
  state = applyEvent(state, envelope(10, { type: "widget", key: "w0", lines: ["top"] }), 1000);
  assert.deepEqual(state.ui.widgets.map((widget) => widget.key), ["w1", "w2", "w0"]);
  assert.equal(state.ui.widgets[2].placement, "aboveEditor");
  // lines: null removes the key; an empty array also clears it.
  state = applyEvent(state, envelope(11, { type: "widget", key: "w1", lines: null }), 1000);
  assert.deepEqual(state.ui.widgets.map((widget) => widget.key), ["w2", "w0"]);
  state = applyEvent(state, envelope(12, { type: "widget", key: "w2", lines: [] }), 1000);
  assert.deepEqual(state.ui.widgets.map((widget) => widget.key), ["w0"]);
  // Missing key / unknown clear is ignored but advances seq.
  state = applyEvent(state, envelope(13, { type: "widget", lines: ["orphan"] }), 1000);
  assert.equal(state.seq, 13);
  assert.deepEqual(state.ui.widgets.map((widget) => widget.key), ["w0"]);
  state = applyEvent(state, envelope(14, { type: "widget", key: "ghost", lines: null }), 1000);
  assert.equal(state.seq, 14);
  assert.deepEqual(state.ui.widgets.map((widget) => widget.key), ["w0"]);
});

test("header/footer/window_title events set and clear independently", () => {
  let state = baseState();
  state = applyEvent(state, envelope(6, { type: "header", lines: ["H1", "H2"] }), 1000);
  state = applyEvent(state, envelope(7, { type: "footer", lines: ["F1"] }), 1000);
  state = applyEvent(state, envelope(8, { type: "window_title", title: "Build status" }), 1000);
  state = applyEvent(state, envelope(9, { type: "status", key: "pi-web", text: "web ●" }), 1000);
  assert.deepEqual(state.ui.header, ["H1", "H2"]);
  assert.deepEqual(state.ui.footer, ["F1"]);
  assert.equal(state.ui.windowTitle, "Build status");

  state = applyEvent(state, envelope(10, { type: "header", lines: null }), 1000);
  assert.equal(state.ui.header, null);
  assert.deepEqual(state.ui.footer, ["F1"]);
  assert.equal(state.ui.windowTitle, "Build status");
  assert.deepEqual(state.ui.statuses, { "pi-web": "web ●" });

  state = applyEvent(state, envelope(11, { type: "footer", lines: [] }), 1000);
  assert.equal(state.ui.footer, null);
  assert.deepEqual(state.ui.header, null);

  state = applyEvent(state, envelope(12, { type: "window_title", title: null }), 1000);
  assert.equal(state.ui.windowTitle, null);
  // Empty title clears too; non-string title is ignored as a clear.
  state = applyEvent(state, envelope(13, { type: "window_title", title: "Again" }), 1000);
  assert.equal(state.ui.windowTitle, "Again");
  state = applyEvent(state, envelope(14, { type: "window_title", title: "  " }), 1000);
  assert.equal(state.ui.windowTitle, null);
  assert.equal(state.seq, 14);
});

test("notice/editor_text advance seq without mutating state; stale envelopes ignored", () => {
  let state = baseState({
    ui: { statuses: { s: "1" }, widgets: [], header: null, footer: null, windowTitle: null },
  });
  const before = state;
  state = applyEvent(state, envelope(6, { type: "notice", level: "warning", message: "careful" }), 1000);
  assert.equal(state.seq, 6);
  assert.equal(state.ui, before.ui);
  assert.equal(state.items, before.items);

  state = applyEvent(state, envelope(7, { type: "editor_text", text: "hello", mode: "set" }), 1000);
  assert.equal(state.seq, 7);
  assert.equal(state.ui, before.ui);
  assert.equal(state.items, before.items);
  assert.deepEqual(state.ui.statuses, { s: "1" });

  // Stale surface envelopes (seq <= state.seq) are ignored entirely.
  const stale = applyEvent(state, envelope(7, { type: "status", key: "s", text: "late" }), 1000);
  assert.equal(stale, state);
  assert.equal(stale.ui.statuses.s, "1");
  const staleNotice = applyEvent(state, envelope(6, { type: "notice", level: "info", message: "late" }), 1000);
  assert.equal(staleNotice, state);
});

test("applySessionSummary: offline clears plugin surfaces", () => {
  let state = baseState({
    state: "busy",
    ui: {
      statuses: { pi: "web ●" },
      widgets: [{ key: "w", placement: "aboveEditor", lines: ["x"] }],
      header: ["H"],
      footer: ["F"],
      windowTitle: "T",
    },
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
  assert.deepEqual(state.ui, emptyUiSurfaces());

  // Non-offline summaries leave surfaces untouched.
  let busy = baseState({
    ui: { statuses: { pi: "web ●" }, widgets: [], header: ["H"], footer: null, windowTitle: null },
  });
  const busySummary: SessionSummary = { ...summary, source: "daemon", live: true, state: "busy", owner: "daemon" };
  busy = applySessionSummary(busy, busySummary);
  assert.equal(busy.state, "busy");
  assert.deepEqual(busy.ui.statuses, { pi: "web ●" });
  assert.deepEqual(busy.ui.header, ["H"]);
});

test("applyEditorText: set replaces the draft, append appends at the end", () => {
  assert.equal(applyEditorText("draft", { text: "hello", mode: "set" }), "hello");
  assert.equal(applyEditorText("draft", { text: "hello world", mode: "set" }), "hello world");
  assert.equal(applyEditorText("hello", { text: " world", mode: "append" }), "hello world");
  assert.equal(applyEditorText("", { text: "pasted", mode: "append" }), "pasted");
  assert.equal(applyEditorText("keep", { text: "", mode: "append" }), "keep");
  assert.equal(applyEditorText("gone", { text: "", mode: "set" }), "");
  assert.equal(applyEditorText("draft", { text: 42, mode: "set" } as unknown as { text: string; mode: "set" }), "");
});
