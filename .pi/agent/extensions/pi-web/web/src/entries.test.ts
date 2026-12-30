import { test } from "node:test";
import assert from "node:assert/strict";

import {
  applyMessageEnd,
  deriveTitle,
  entriesToItems,
  entryTruncation,
  mergeConversationItem,
  messageToItems,
  summarizeUsage,
  upsertConversationItem,
} from "./entries.ts";
import type { AssistantItem, CustomItem, CompactionItem, ToolItem, UserItem } from "./types.ts";

function messageEntry(id: string, message: Record<string, unknown>, timestamp = "2024-12-03T14:00:01.000Z") {
  return { type: "message", id, parentId: null, timestamp, message };
}

const userEntry = messageEntry("e-user", { role: "user", content: "Fix the bug", timestamp: 1733234401000 });
const assistantEntry = messageEntry("e-assistant", {
  role: "assistant",
  content: [
    { type: "thinking", thinking: "Let me look at the file" },
    { type: "text", text: "Sure, reading `a.ts`." },
    { type: "toolCall", id: "call_1", name: "read", arguments: { path: "a.ts" } },
  ],
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0, totalTokens: 170, cost: { total: 0.0123 } },
  stopReason: "toolUse",
  timestamp: 1733234402000,
});
const toolResultEntry = messageEntry("e-result", {
  role: "toolResult",
  toolCallId: "call_1",
  toolName: "read",
  content: [{ type: "text", text: "file contents" }],
  isError: false,
  timestamp: 1733234403000,
});
const finalAssistantEntry = messageEntry("e-final", {
  role: "assistant",
  content: [{ type: "text", text: "Done" }],
  provider: "anthropic",
  model: "claude-sonnet-4-5",
  usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.001 } },
  stopReason: "stop",
  timestamp: 1733234404000,
});

test("entriesToItems: user, assistant blocks, tool call/result pairing, order", () => {
  const entries = [
    { type: "session", version: 3, id: "sess", timestamp: "2024-12-03T14:00:00.000Z", cwd: "/repo" },
    messageEntry("e-system", { role: "system", content: "", timestamp: 1733234400000 }),
    userEntry,
    { type: "model_change", id: "e-model", parentId: "e-user", timestamp: "2024-12-03T14:00:01.500Z", provider: "openai", modelId: "gpt-4o" },
    assistantEntry,
    { type: "thinking_level_change", id: "e-think", parentId: "e-assistant", timestamp: "2024-12-03T14:00:02.500Z", thinkingLevel: "high" },
    toolResultEntry,
    finalAssistantEntry,
  ];

  const items = entriesToItems(entries);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["user", "assistant", "tool", "assistant"],
  );

  const user = items[0] as UserItem;
  assert.equal(user.text, "Fix the bug");
  assert.equal(user.timestamp, 1733234401000);
  assert.deepEqual(user.images, []);
  assert.ok(user.id.startsWith("user:"));

  const assistant = items[1] as AssistantItem;
  assert.deepEqual(assistant.blocks, [
    { type: "thinking", thinking: "Let me look at the file" },
    { type: "text", text: "Sure, reading `a.ts`." },
  ]);
  assert.deepEqual(assistant.model, { provider: "anthropic", model: "claude-sonnet-4-5" });
  assert.deepEqual(assistant.usage, {
    input: 100,
    output: 50,
    cacheRead: 20,
    cacheWrite: 0,
    totalTokens: 170,
    costTotal: 0.0123,
  });
  assert.equal(assistant.stopReason, "toolUse");
  assert.equal(assistant.errorMessage, null);

  const tool = items[2] as ToolItem;
  assert.equal(tool.id, "tool:call_1");
  assert.equal(tool.toolCallId, "call_1");
  assert.equal(tool.toolName, "read");
  assert.deepEqual(tool.args, { path: "a.ts" });
  assert.equal(tool.status, "ok");
  assert.equal(tool.resultText, "file contents");
  assert.equal(tool.isError, false);
  assert.equal(tool.endedAt, 1733234403000);
  assert.equal(tool.timestamp, 1733234402000);

  const final = items[3] as AssistantItem;
  assert.deepEqual(final.blocks, [{ type: "text", text: "Done" }]);
  assert.equal(final.timestamp, 1733234404000);
});

test("entriesToItems: error tool results and orphan tool results", () => {
  const failed = messageEntry("e-fail", {
    role: "assistant",
    content: [{ type: "toolCall", id: "call_2", name: "bash", arguments: { command: "false" } }],
    timestamp: 2000,
  });
  const failedResult = messageEntry("e-fail-result", {
    role: "toolResult",
    toolCallId: "call_2",
    toolName: "bash",
    content: [{ type: "text", text: "boom" }],
    isError: true,
    timestamp: 2100,
  });
  const orphanResult = messageEntry("e-orphan", {
    role: "toolResult",
    toolCallId: "call_9",
    toolName: "read",
    content: [{ type: "text", text: "orphan output" }],
    isError: false,
    timestamp: 2200,
  });

  const items = entriesToItems([failed, failedResult, orphanResult]);
  assert.deepEqual(
    items.map((item) => item.kind),
    ["assistant", "tool", "tool"],
  );
  const errorTool = items[1] as ToolItem;
  assert.equal(errorTool.id, "tool:call_2");
  assert.equal(errorTool.status, "error");
  assert.equal(errorTool.isError, true);
  assert.equal(errorTool.resultText, "boom");

  const orphan = items[2] as ToolItem;
  assert.equal(orphan.id, "tool:call_9");
  assert.equal(orphan.status, "ok");
  assert.equal(orphan.toolName, "read");
  assert.equal(orphan.resultText, "orphan output");
  assert.equal(orphan.args, undefined);
});

test("entriesToItems: tool card stays in place when tool result is far later", () => {
  const items = entriesToItems([
    assistantEntry,
    messageEntry("e-user-2", { role: "user", content: "also check b", timestamp: 1733234402500 }),
    toolResultEntry,
  ]);
  // assistant, tool, user, no second tool appended
  assert.deepEqual(
    items.map((item) => item.kind),
    ["assistant", "tool", "user"],
  );
  assert.equal((items[1] as ToolItem).status, "ok");
  assert.equal((items[1] as ToolItem).resultText, "file contents");
});

test("entriesToItems: redacted thinking, empty text blocks skipped, errorMessage kept", () => {
  const items = entriesToItems([
    messageEntry("e-err", {
      role: "assistant",
      content: [{ type: "text", text: "" }, { type: "thinking", thinking: "", redacted: true }],
      provider: "anthropic",
      model: "claude",
      errorMessage: "overloaded",
      stopReason: "error",
      timestamp: 3000,
    }),
  ]);
  const assistant = items[0] as AssistantItem;
  assert.deepEqual(assistant.blocks, [{ type: "thinking", thinking: "", redacted: true }]);
  assert.equal(assistant.errorMessage, "overloaded");
  assert.equal(assistant.stopReason, "error");
  assert.equal(assistant.usage, null);
});

test("entriesToItems: custom entries, custom messages, bash execution, compaction", () => {
  const items = entriesToItems([
    { type: "message", id: "c1", timestamp: "2024-12-03T14:00:00.000Z", message: { role: "custom", customType: "note", content: "visible custom", display: true, timestamp: 4000 } },
    { type: "message", id: "c2", timestamp: "2024-12-03T14:00:00.000Z", message: { role: "custom", customType: "note", content: "hidden custom", display: false, timestamp: 4100 } },
    { type: "message", id: "c3", timestamp: "2024-12-03T14:00:00.000Z", message: { role: "bashExecution", command: "ls", output: "a.ts\nb.ts", exitCode: 0, timestamp: 4200 } },
    { type: "message", id: "c4", timestamp: "2024-12-03T14:00:00.000Z", message: { role: "bashExecution", command: "false", output: "", exitCode: 1, timestamp: 4300 } },
    { type: "custom_message", id: "cm1", parentId: null, timestamp: "2024-12-03T14:00:05.000Z", customType: "inject", content: "injected context", display: true },
    { type: "custom_message", id: "cm2", parentId: null, timestamp: "2024-12-03T14:00:05.000Z", customType: "inject", content: "hidden", display: false },
    { type: "custom", id: "x1", parentId: null, timestamp: "2024-12-03T14:00:06.000Z", customType: "state", data: { count: 1 } },
    { type: "label", id: "l1", parentId: null, timestamp: "2024-12-03T14:00:07.000Z", targetId: "c1", label: "checkpoint" },
    { type: "compaction", id: "comp1", parentId: null, timestamp: "2024-12-03T14:10:00.000Z", summary: "Summarized earlier work", tokensBefore: 50000 },
  ]);

  assert.deepEqual(
    items.map((item) => item.kind),
    ["custom", "custom", "custom", "custom", "compaction"],
  );
  const first = items[0] as CustomItem;
  assert.equal(first.customType, "note");
  assert.equal(first.text, "visible custom");
  const bash = items[1] as CustomItem;
  assert.equal(bash.customType, "bash");
  assert.equal(bash.text, "$ ls\na.ts\nb.ts");
  const failing = items[2] as CustomItem;
  assert.equal(failing.text, "$ false\n[exit code 1]");
  const injected = items[3] as CustomItem;
  assert.equal(injected.customType, "inject");
  assert.equal(injected.text, "injected context");
  assert.equal(injected.timestamp, Date.parse("2024-12-03T14:00:05.000Z"));

  const compaction = items[4] as CompactionItem;
  assert.equal(compaction.kind, "compaction");
  assert.equal(compaction.summary, "Summarized earlier work");
  assert.equal(compaction.tokensBefore, 50000);
  assert.equal(compaction.id, "compaction:comp1");
});

test("entriesToItems: images in user/tool content", () => {
  const items = entriesToItems([
    messageEntry("img-user", {
      role: "user",
      content: [
        { type: "text", text: "look at this" },
        { type: "image", data: "QUJD", mimeType: "image/png" },
      ],
      timestamp: 5000,
    }),
    {
      type: "message",
      id: "img-tool",
      timestamp: "2024-12-03T14:00:01.000Z",
      message: {
        role: "toolResult",
        toolCallId: "call_img",
        toolName: "screenshot",
        content: [
          { type: "text", text: "captured" },
          { type: "image", data: "REVG", mimeType: "image/jpeg" },
        ],
        isError: false,
        timestamp: 5100,
      },
    },
  ]);
  const user = items[0] as UserItem;
  assert.equal(user.text, "look at this");
  assert.deepEqual(user.images, [{ type: "image", data: "QUJD", mimeType: "image/png" }]);
  const tool = items[1] as ToolItem;
  assert.equal(tool.resultText, "captured");
  assert.deepEqual(tool.resultImages, [{ type: "image", data: "REVG", mimeType: "image/jpeg" }]);
});

test("entriesToItems: startIndex offsets fallback ids for entries without ids", () => {
  const entries = [
    { type: "custom_message", customType: "note", content: "a", display: true, timestamp: "2024-12-03T14:00:00.000Z" },
    { type: "custom_message", customType: "note", content: "b", display: true, timestamp: "2024-12-03T14:00:01.000Z" },
    { type: "compaction", id: "comp1", summary: "c", timestamp: "2024-12-03T14:00:02.000Z" },
    { type: "custom_message", customType: "note", content: "c", display: true, timestamp: "2024-12-03T14:00:03.000Z" },
  ];
  const head = entriesToItems(entries);
  assert.equal(head[0].id, "custom-entry:e1");
  assert.equal(head[1].id, "custom-entry:e2");
  assert.equal(head[2].id, "compaction:comp1");
  assert.equal(head[3].id, "custom-entry:e4");

  const tail = entriesToItems(entries, 80);
  assert.equal(tail[0].id, "custom-entry:e81");
  assert.equal(tail[1].id, "custom-entry:e82");
  assert.equal(tail[2].id, "compaction:comp1");
  assert.equal(tail[3].id, "custom-entry:e84");
});

test("entriesToItems: malformed input is tolerated", () => {
  const items = entriesToItems([
    null,
    42,
    "nope",
    { type: "message" },
    { type: "message", id: "bad", message: null },
    { type: "message", id: "empty-user", message: { role: "user", content: "   ", timestamp: 1 } },
    { type: "unknown_entry", id: "u" },
    { noType: true },
  ]);
  assert.deepEqual(items, []);
  assert.deepEqual(entriesToItems(null), []);
  assert.deepEqual(entriesToItems({}), []);
});

test("messageToItems + applyMessageEnd: dedupe with entries and attach tool results", () => {
  const entries = [userEntry, assistantEntry, finalAssistantEntry];
  const base = entriesToItems(entries);
  assert.equal(base.length, 4); // user, assistant, tool(pending), assistant
  const pendingTool = base[2] as ToolItem;
  assert.equal(pendingTool.status, "pending");
  assert.deepEqual(pendingTool.args, { path: "a.ts" });

  // Duplicate user + assistant messages (already in entries) must not be appended.
  let items = applyMessageEnd(base, { role: "user", content: "Fix the bug", timestamp: 1733234401000 });
  items = applyMessageEnd(items, {
    role: "assistant",
    content: assistantEntry.message.content,
    provider: "anthropic",
    model: "claude-sonnet-4-5",
    usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0, totalTokens: 170, cost: { total: 0.0123 } },
    stopReason: "toolUse",
    timestamp: 1733234402000,
  });
  assert.equal(items.length, 4);

  // Tool result attaches to the existing tool card in place.
  items = applyMessageEnd(items, {
    role: "toolResult",
    toolCallId: "call_1",
    toolName: "read",
    content: [{ type: "text", text: "file contents" }],
    isError: false,
    timestamp: 1733234403000,
  });
  assert.equal(items.length, 4);
  const attached = items[2] as ToolItem;
  assert.equal(attached.id, "tool:call_1");
  assert.equal(attached.status, "ok");
  assert.equal(attached.resultText, "file contents");
  assert.deepEqual(attached.args, { path: "a.ts" });

  // New live messages append in order.
  items = applyMessageEnd(items, { role: "user", content: "next question", timestamp: 1733234500000 });
  items = applyMessageEnd(items, {
    role: "assistant",
    content: [{ type: "text", text: "new answer" }],
    timestamp: 1733234501000,
  });
  assert.equal(items.length, 6);
  assert.equal((items[4] as UserItem).text, "next question");
  assert.equal((items[5] as AssistantItem).blocks[0]?.type, "text");
});

test("messageToItems: live assistant message with tool call creates assistant + tool card", () => {
  const items = messageToItems({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "hmm" },
      { type: "toolCall", id: "call_live", name: "bash", arguments: { command: "ls" } },
    ],
    timestamp: 9000,
  });
  assert.deepEqual(
    items.map((item) => item.kind),
    ["assistant", "tool"],
  );
  const assistant = items[0] as AssistantItem;
  assert.deepEqual(assistant.blocks, [{ type: "thinking", thinking: "hmm" }]);
  const tool = items[1] as ToolItem;
  assert.equal(tool.id, "tool:call_live");
  assert.deepEqual(tool.args, { command: "ls" });
  assert.equal(tool.status, "pending");
});

test("upsertConversationItem: merges tool fields without downgrading status", () => {
  const existing: ToolItem = {
    kind: "tool",
    id: "tool:call_x",
    toolCallId: "call_x",
    toolName: "read",
    args: { path: "x.ts" },
    status: "running",
    startedAt: 1000,
  };
  const merged = upsertConversationItem([existing], {
    kind: "tool",
    id: "tool:call_x",
    toolCallId: "call_x",
    toolName: "read",
    args: undefined,
    status: "pending",
    timestamp: 2000,
  })[0] as ToolItem;
  assert.equal(merged.status, "running");
  assert.deepEqual(merged.args, { path: "x.ts" });
  assert.equal(merged.startedAt, 1000);

  const withResult = mergeConversationItem(
    { ...merged, durationMs: 250 },
    {
      kind: "tool",
      id: "tool:call_x",
      toolCallId: "call_x",
      toolName: "read",
      args: undefined,
      status: "ok",
      resultText: "done",
      isError: false,
      timestamp: 3000,
    },
  ) as ToolItem;
  assert.equal(withResult.status, "ok");
  assert.equal(withResult.resultText, "done");
  assert.deepEqual(withResult.args, { path: "x.ts" });
  assert.equal(withResult.durationMs, 250);
});

test("summarizeUsage totals assistant messages, toolResult usage and usage entries", () => {
  const usage = summarizeUsage([
    { type: "message", message: { role: "system", content: "", timestamp: 1 } },
    {
      type: "message",
      message: {
        role: "assistant",
        content: [{ type: "text", text: "a" }],
        usage: { input: 100, output: 50, cacheRead: 20, cacheWrite: 0, totalTokens: 170, cost: { total: 0.01 } },
        timestamp: 2,
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        toolCallId: "c",
        toolName: "read",
        content: [],
        usage: { input: 10, output: 5, totalTokens: 15, cost: { total: 0.002 } },
        timestamp: 3,
      },
    },
    {
      type: "usage",
      kind: "cache_warm",
      usage: { input: 0, output: 0, cacheRead: 50000, totalTokens: 50000, cost: { total: 0.015 } },
    },
    { type: "compaction", summary: "s", usage: { input: 1, output: 1, totalTokens: 2, cost: { total: 0.001 } } },
    { type: "message", message: { role: "user", content: "hi", timestamp: 4 } },
  ]);
  assert.deepEqual(usage, {
    input: 111,
    output: 56,
    cacheRead: 50020,
    cacheWrite: 0,
    totalTokens: 50187,
    costTotal: 0.028,
  });
});

test("deriveTitle: session name, then first user message preview, then fallback", () => {
  const withName = deriveTitle([
    { type: "session", id: "s" },
    userEntry,
    { type: "session_info", id: "i1", name: "Refactor auth module" },
    { type: "session_info", id: "i2", name: "Latest Name" },
  ]);
  assert.equal(withName, "Latest Name");

  const withUser = deriveTitle([userEntry]);
  assert.equal(withUser, "Fix the bug");

  const longUser = deriveTitle([
    messageEntry("long", { role: "user", content: `${"x".repeat(200)}\nsecond line`, timestamp: 1 }),
  ]);
  assert.ok(longUser.length <= 80);
  assert.ok(longUser.endsWith("…"));
  assert.ok(!longUser.includes("\n"));

  assert.equal(deriveTitle([{ type: "session", id: "s" }], "my-project"), "my-project");
  assert.equal(deriveTitle(null, "fallback"), "fallback");
});

test("entriesToItems: a server-truncated entry gives the tool item its truncation marker", () => {
  const truncatedEntry = {
    ...messageEntry("e-trunc", {
      role: "toolResult",
      toolCallId: "call_1",
      toolName: "bash",
      content: [{ type: "text", text: "y".repeat(64) }],
      isError: false,
      timestamp: 1733234403000,
    }),
    truncated: true,
    originalBytes: 120_000,
    keptBytes: 32_768,
    entryRef: "ref-1",
  };
  const items = entriesToItems([assistantEntry, truncatedEntry]);
  const tool = items.find((item) => item.kind === "tool") as ToolItem;
  assert.equal(tool.toolCallId, "call_1");
  assert.equal(tool.resultText, "y".repeat(64));
  assert.deepEqual(tool.truncated, { originalBytes: 120_000, keptBytes: 32_768, entryRef: "ref-1" });

  // an untruncated entry must not grow the field (old wire shape stays as-is)
  const plain = entriesToItems([assistantEntry, toolResultEntry]).find((item) => item.kind === "tool") as ToolItem;
  assert.equal(plain.truncated, undefined);
  assert.equal("truncated" in plain, false);

  // an orphan tool result (window starts at the toolResult) keeps the marker too
  const orphan = entriesToItems([truncatedEntry])[0] as ToolItem;
  assert.equal(orphan.kind, "tool");
  assert.equal(orphan.args, undefined);
  assert.deepEqual(orphan.truncated, { originalBytes: 120_000, keptBytes: 32_768, entryRef: "ref-1" });

  // a marker without a usable entryRef is ignored (nothing to fetch)
  const broken = entriesToItems([{ ...truncatedEntry, entryRef: "" }])[0] as ToolItem;
  assert.equal(broken.truncated, undefined);
});

test("entryTruncation: reads the marker fields defensively", () => {
  assert.deepEqual(entryTruncation({ truncated: true, originalBytes: 10, keptBytes: 4, entryRef: "r" }), {
    originalBytes: 10,
    keptBytes: 4,
    entryRef: "r",
  });
  assert.equal(entryTruncation({ truncated: true, entryRef: "r" })?.originalBytes, 0);
  assert.equal(entryTruncation({ truncated: false, entryRef: "r" }), undefined);
  assert.equal(entryTruncation({ entryRef: "r" }), undefined);
  assert.equal(entryTruncation({ truncated: true }), undefined);
  assert.equal(entryTruncation(null), undefined);
  assert.equal(entryTruncation("nope"), undefined);
});

test("entriesToItems: a server-truncated bashExecution entry gives the custom item the same marker", () => {
  const truncatedBash = {
    ...messageEntry("e-bash", {
      role: "bashExecution",
      command: "cat big.log",
      output: "z".repeat(64),
      exitCode: 0,
      timestamp: 1733234405000,
    }),
    truncated: true,
    originalBytes: 900_000,
    keptBytes: 32_768,
    entryRef: "ref-bash",
  };
  const shell = entriesToItems([truncatedBash])[0] as CustomItem;
  assert.equal(shell.kind, "custom");
  assert.equal(shell.customType, "bash");
  assert.equal(shell.text, `$ cat big.log\n${"z".repeat(64)}`);
  assert.deepEqual(shell.truncated, { originalBytes: 900_000, keptBytes: 32_768, entryRef: "ref-bash" });

  // an untruncated bashExecution entry must not grow the field
  const plain = entriesToItems([
    messageEntry("e-bash-plain", { role: "bashExecution", command: "ls", output: "a", exitCode: 0, timestamp: 1 }),
  ])[0] as CustomItem;
  assert.equal(plain.truncated, undefined);
  assert.equal("truncated" in plain, false);

  // a marker without a usable entryRef is ignored (nothing to fetch)
  const broken = entriesToItems([{ ...truncatedBash, entryRef: "" }])[0] as CustomItem;
  assert.equal(broken.truncated, undefined);
});

test("mergeConversationItem keeps the truncation marker on a custom item across merges", () => {
  const base: CustomItem = {
    kind: "custom",
    id: "bash:1:abc",
    timestamp: 1000,
    customType: "bash",
    text: "$ cat big.log\nkept prefix",
    images: [],
    truncated: { originalBytes: 900_000, keptBytes: 32_768, entryRef: "ref-bash" },
  };
  // a live message_end of the same shell item carries the FULL text and no marker:
  // the cached marker (and its “load full output” path) survives
  const merged = mergeConversationItem(base, { ...base, text: "$ cat big.log\nfull output", truncated: undefined });
  assert.equal(merged.kind, "custom");
  assert.equal(merged.kind === "custom" ? merged.text : "", "$ cat big.log\nfull output");
  assert.deepEqual(merged.kind === "custom" ? merged.truncated : null, {
    originalBytes: 900_000,
    keptBytes: 32_768,
    entryRef: "ref-bash",
  });

  // an incoming capped item wins over a cached untruncated one
  const uncapped: CustomItem = { ...base, truncated: undefined };
  const recapped = mergeConversationItem(uncapped, base);
  assert.deepEqual(recapped.kind === "custom" ? recapped.truncated : null, {
    originalBytes: 900_000,
    keptBytes: 32_768,
    entryRef: "ref-bash",
  });
});

test("mergeConversationItem keeps the truncation marker across merges", () => {
  const base: ToolItem = {
    kind: "tool",
    id: "tool:call_1",
    toolCallId: "call_1",
    toolName: "bash",
    args: {},
    status: "ok",
    resultText: "short",
    truncated: { originalBytes: 999, keptBytes: 5, entryRef: "ref-9" },
  };
  // an incoming item without a marker (e.g. a live message_end) keeps the cached one
  const merged = mergeConversationItem(base, { ...base, resultText: "other", truncated: undefined });
  assert.deepEqual(merged.kind === "tool" ? merged.truncated : null, {
    originalBytes: 999,
    keptBytes: 5,
    entryRef: "ref-9",
  });
});

test("messageToItems(message, truncation): a capped live toolResult carries the marker, others never do", () => {
  const marker = { originalBytes: 120_000, keptBytes: 32_768, entryRef: "ref-live" };

  // orphan toolResult (no toolCall in history) with a marker
  const capped = messageToItems(
    { role: "toolResult", toolCallId: "call_9", toolName: "bash", content: "live prefix", isError: false, timestamp: 9000 },
    marker,
  );
  assert.equal(capped.length, 1);
  const card = capped[0] as ToolItem;
  assert.equal(card.resultText, "live prefix");
  assert.equal(card.status, "ok");
  assert.deepEqual(card.truncated, marker);

  // without a marker the item has no `truncated` field at all
  const plain = messageToItems(
    { role: "toolResult", toolCallId: "call_9", toolName: "bash", content: "live prefix", isError: false, timestamp: 9000 },
  );
  assert.equal("truncated" in (plain[0] as ToolItem), false);

  // bashExecution (custom card) takes the marker too
  const bash = messageToItems({ role: "bashExecution", command: "cat big", output: "bash prefix", timestamp: 9100 }, marker);
  const custom = bash[0] as CustomItem;
  assert.equal(custom.customType, "bash");
  assert.equal(custom.truncated?.entryRef, "ref-live");
  assert.match(custom.text, /\$ cat big\nbash prefix/);
  const plainBash = messageToItems({ role: "bashExecution", command: "ls", output: "ok", timestamp: 9100 });
  assert.equal("truncated" in (plainBash[0] as CustomItem), false);

  // assistant / user / custom are not affected by a marker (方案 A never caps them)
  const assistant = messageToItems({ role: "assistant", content: [{ type: "text", text: "hi" }], timestamp: 9200 }, marker);
  const assistantItem = assistant[0] as AssistantItem;
  assert.equal("truncated" in assistantItem, false);
  const user = messageToItems({ role: "user", content: "hello", timestamp: 9300 }, marker);
  assert.equal("truncated" in (user[0] as UserItem), false);
  const customNote = messageToItems({ role: "custom", customType: "note", content: "note text", timestamp: 9400 }, marker);
  assert.equal("truncated" in (customNote[0] as CustomItem), false);
});

test("mergeConversationItem: a capped live item replaces the capped snapshot item; an unmarked live item keeps the old marker", () => {
  const marker = { originalBytes: 1_800_000, keptBytes: 32_768, entryRef: "ref-trunc" };
  const snapshotItem = messageToItems(
    { role: "bashExecution", command: "cat big", output: "prefix", timestamp: 9100 },
    marker,
  )[0] as CustomItem;

  // live frame with the same marker: one item, marker intact
  const liveCapped = messageToItems(
    { role: "bashExecution", command: "cat big", output: "prefix", timestamp: 9100 },
    marker,
  )[0] as CustomItem;
  const mergedCapped = mergeConversationItem(snapshotItem, liveCapped);
  assert.deepEqual(mergedCapped.kind === "custom" ? mergedCapped.truncated : null, marker);

  // live frame without a marker (an older/host-side frame): the marker survives
  const liveUnmarked = messageToItems({ role: "bashExecution", command: "cat big", output: "prefix", timestamp: 9100 })[0] as CustomItem;
  const mergedUnmarked = mergeConversationItem(snapshotItem, liveUnmarked);
  assert.deepEqual(mergedUnmarked.kind === "custom" ? mergedUnmarked.truncated : null, marker);
});
