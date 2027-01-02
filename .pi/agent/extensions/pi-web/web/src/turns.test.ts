import { test } from "node:test";
import assert from "node:assert/strict";

import {
  ACTIVE_TURN_OFFSET,
  CUSTOM_FOLD_MIN_CHARS,
  NAV_TEXT_MAX,
  answerPreviewText,
  buildTurns,
  firstLinePreview,
  formatToolSummary,
  isAnswerItem,
  isFoldableCustomText,
  isInjectedTurnOpener,
  isTurnRunning,
  itemSteps,
  pickActiveTurnKey,
  runningStepName,
  splitTurnItems,
  summarizeThinking,
  summarizeTurnTools,
  textSizeLabel,
  turnDurationMs,
  turnFoldAria,
  turnFoldCounts,
  turnFoldLabel,
  turnFoldMeta,
  turnNavEntries,
  turnProcessLabel,
  turnProcessMeta,
  TURN_OPENER_CUSTOM_TYPES,
  type TurnAnchor,
} from "./turns.ts";
import type {
  AssistantBlock,
  AssistantItem,
  CompactionItem,
  ConversationItem,
  CustomItem,
  ToolItem,
  UserItem,
} from "./types.ts";

function user(id: string, text: string, timestamp: number | null = null): UserItem {
  return { kind: "user", id, timestamp, text, images: [] };
}

function assistant(id: string, blocks: AssistantBlock[], extra: Partial<AssistantItem> = {}): AssistantItem {
  return {
    kind: "assistant",
    id,
    timestamp: null,
    blocks,
    model: null,
    usage: null,
    stopReason: null,
    errorMessage: null,
    ...extra,
  };
}

function tool(id: string, name: string, extra: Partial<ToolItem> = {}): ToolItem {
  return { kind: "tool", id: `tool:${id}`, toolCallId: id, toolName: name, args: {}, status: "ok", ...extra };
}

function custom(
  id: string,
  text: string,
  customType: string = "notice",
  extra: Partial<CustomItem> = {},
): CustomItem {
  return { kind: "custom", id, timestamp: null, customType, text, images: [], ...extra };
}

function compaction(id: string): CompactionItem {
  return { kind: "compaction", id, timestamp: null, summary: "summary", tokensBefore: 1000 };
}

test("buildTurns: multi-turn grouping, consecutive assistant items and trailing unfinished turn", () => {
  const items: ConversationItem[] = [
    user("u1", "first question"),
    assistant("a1", [{ type: "thinking", thinking: "hmm" }]),
    assistant("a2", [{ type: "text", text: "Let me check." }]),
    tool("c1", "read"),
    user("u2", "second question"),
    assistant("a3", [{ type: "text", text: "Second answer." }]),
    user("u3", "third question"), // unfinished turn: no assistant items yet
  ];
  const turns = buildTurns(items);
  assert.equal(turns.length, 3);
  assert.deepEqual(
    turns.map((turn) => turn.user?.id),
    ["u1", "u2", "u3"],
  );
  assert.deepEqual(
    turns.map((turn) => turn.key),
    ["turn:u1", "turn:u2", "turn:u3"],
  );
  assert.deepEqual(
    turns.map((turn) => turn.index),
    [0, 1, 2],
  );
  // Both consecutive assistant items + the tool card belong to the first turn.
  assert.deepEqual(
    turns[0].items.map((item) => item.id),
    ["a1", "a2", "tool:c1"],
  );
  assert.equal(turns[1].items.length, 1);
  assert.equal(turns[2].items.length, 0, "trailing turn with only a user message is kept");
  assert.equal(turns[2].steps, 0);
});

test("buildTurns: items before the first user message form one leading turn", () => {
  const items: ConversationItem[] = [
    custom("c-early", "extension notice"),
    compaction("cmp1"),
    user("u1", "hello"),
    assistant("a1", [{ type: "text", text: "hi" }]),
  ];
  const turns = buildTurns(items);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].key, "turn:lead");
  assert.equal(turns[0].user, null);
  assert.deepEqual(
    turns[0].items.map((item) => item.id),
    ["c-early", "cmp1"],
  );
  assert.equal(turns[0].steps, 2);
  assert.equal(turns[1].user?.id, "u1");
});

test("buildTurns: custom / shell / compaction items stay in their own turn", () => {
  const items: ConversationItem[] = [
    user("u1", "run it"),
    assistant("a1", [{ type: "text", text: "Running." }]),
    tool("c1", "bash"),
    custom("c1", "$ ls\nfile.txt", "bash"),
    custom("c2", "telecom message from other", "telecom-message"),
    user("u2", "next"),
    assistant("a2", [{ type: "text", text: "ok" }]),
  ];
  const turns = buildTurns(items);
  assert.equal(turns.length, 2);
  assert.deepEqual(
    turns[0].items.map((item) => item.id),
    ["a1", "tool:c1", "c1", "c2"],
  );
  assert.deepEqual(
    turns[1].items.map((item) => item.id),
    ["a2"],
  );
});

test("buildTurns: invisible assistant stubs are skipped", () => {
  const items: ConversationItem[] = [
    user("u1", "q"),
    assistant("empty", []),
    assistant("real", [{ type: "text", text: "answer" }]),
  ];
  const turns = buildTurns(items);
  assert.equal(turns.length, 1);
  assert.deepEqual(
    turns[0].items.map((item) => item.id),
    ["real"],
  );
  // A stub with no blocks and no error renders nothing, so it must not count as a step either.
  assert.equal(itemSteps(assistant("blank", [{ type: "text", text: "   " }])), 0);
  assert.deepEqual(buildTurns([]), []);
  assert.deepEqual(buildTurns([assistant("lonely", [])]), []);
});

test("splitTurnItems / isAnswerItem: final answer stays visible, process folds", () => {
  const items: ConversationItem[] = [
    assistant("a1", [{ type: "thinking", thinking: "plan" }, { type: "text", text: "Checking first." }]),
    tool("c1", "read"),
    custom("cm1", "notice"),
    assistant("a2", [{ type: "thinking", thinking: "done thinking" }, { type: "text", text: "Final answer." }]),
  ];
  const { process, answer } = splitTurnItems(items);
  assert.deepEqual(
    process.map((item) => item.id),
    ["a1", "tool:c1", "cm1"],
  );
  // The last assistant text (and anything after it) is the answer.
  assert.deepEqual(
    answer.map((item) => item.id),
    ["a2"],
  );
  assert.equal(isAnswerItem(assistant("x", [{ type: "thinking", thinking: "t" }])), false);
  assert.equal(isAnswerItem(assistant("y", [{ type: "text", text: "text" }])), true);
  assert.equal(isAnswerItem(assistant("z", [], { errorMessage: "boom" })), true);
  assert.equal(isAnswerItem(tool("c1", "read")), false);
  assert.equal(isAnswerItem(custom("cm1", "notice")), false);
});

test("splitTurnItems: no answer => everything is process; trailing items after the answer stay visible", () => {
  const toolsOnly: ConversationItem[] = [tool("c1", "read"), custom("cm1", "notice")];
  const first = splitTurnItems(toolsOnly);
  assert.deepEqual(
    first.process.map((item) => item.id),
    ["tool:c1", "cm1"],
  );
  assert.deepEqual(first.answer, []);

  const withTail: ConversationItem[] = [
    tool("c1", "read"),
    assistant("a1", [{ type: "text", text: "Answer." }]),
    custom("cm2", "late notice"),
  ];
  const second = splitTurnItems(withTail);
  assert.deepEqual(
    second.process.map((item) => item.id),
    ["tool:c1"],
  );
  assert.deepEqual(
    second.answer.map((item) => item.id),
    ["a1", "cm2"],
  );
});

test("itemSteps: thinking blocks, text, errors, tools, custom and compaction each count once", () => {
  assert.equal(itemSteps(assistant("a", [{ type: "thinking", thinking: "t1" }, { type: "thinking", thinking: "t2" }])), 2);
  assert.equal(itemSteps(assistant("b", [{ type: "thinking", thinking: "t" }, { type: "text", text: "hi" }])), 2);
  assert.equal(itemSteps(assistant("c", [{ type: "text", text: "   " }])), 0);
  assert.equal(itemSteps(assistant("d", [], { errorMessage: "failed" })), 1);
  assert.equal(itemSteps(tool("c1", "bash")), 1);
  assert.equal(itemSteps(custom("cm", "notice")), 1);
  assert.equal(itemSteps(compaction("cmp")), 1);
  assert.equal(itemSteps(user("u", "q")), 0);
});

test("buildTurns: step count, tool summary, duration and error flag of a process", () => {
  const items: ConversationItem[] = [
    user("u1", "do it", 1_000),
    assistant("a1", [{ type: "thinking", thinking: "plan" }], { timestamp: 1_200 }),
    tool("c1", "bash", { status: "error", isError: true, timestamp: 1_300, endedAt: 2_100, durationMs: 800 }),
    tool("c2", "bash", { timestamp: 2_200 }),
    tool("c3", "read", { timestamp: 2_300 }),
    assistant("a2", [{ type: "text", text: "Done." }], { timestamp: 3_400 }),
  ];
  const [turn] = buildTurns(items);
  assert.equal(turn.process.length, 4);
  assert.equal(turn.answer.length, 1);
  // 1 thinking + 3 tool cards; the answer text is not part of the process.
  assert.equal(turn.steps, 4);
  assert.deepEqual(turn.tools, [
    { name: "bash", count: 2 },
    { name: "read", count: 1 },
  ]);
  assert.equal(turn.durationMs, 2_400);
  assert.equal(turn.hasError, true);
  assert.equal(turnProcessLabel(turn), "本轮过程 · 4 步");
  assert.equal(turnProcessMeta(turn), "bash ×2, read · 2.4s");
});

test("turnDurationMs: tool duration spans, missing timestamps and single-point turns", () => {
  const start = 10_000;
  const withTools: ConversationItem[] = [
    assistant("a1", [{ type: "thinking", thinking: "t" }], { timestamp: start + 100 }),
    tool("c1", "bash", { startedAt: start + 200, durationMs: 1_500, endedAt: start + 1_700 }),
  ];
  assert.equal(turnDurationMs(user("u1", "q", start), withTools), 1_700);
  assert.equal(turnDurationMs(null, withTools), 1_600);
  // No timestamps at all / only one distinct timestamp: unknown duration.
  assert.equal(turnDurationMs(user("u1", "q"), []), null);
  assert.equal(turnDurationMs(user("u1", "q", 5_000), []), null);
  assert.equal(turnDurationMs(user("u1", "q", 5_000), [assistant("a", [{ type: "text", text: "x" }], { timestamp: 5_000 })]), null);
});

test("formatToolSummary: counts, overflow and empty tools", () => {
  assert.equal(formatToolSummary([]), "");
  assert.equal(formatToolSummary([{ name: "read", count: 1 }]), "read");
  assert.equal(formatToolSummary([{ name: "bash", count: 2 }, { name: "read", count: 1 }]), "bash ×2, read");
  assert.equal(
    formatToolSummary([
      { name: "bash", count: 2 },
      { name: "read", count: 1 },
      { name: "edit", count: 1 },
      { name: "grep", count: 1 },
    ]),
    "bash ×2, read, edit +1",
  );
  assert.equal(formatToolSummary([{ name: "a", count: 1 }, { name: "b", count: 1 }], 1), "a +1");
  assert.equal(formatToolSummary([{ name: "a", count: 1 }], 0), "a");
});

test("summarizeTurnTools: counts by name, most used first, alphabetical tie-break", () => {
  const items: ConversationItem[] = [
    tool("c1", "read"),
    tool("c2", "bash"),
    tool("c3", "bash"),
    tool("c4", "edit"),
    tool("c5", ""),
    assistant("a1", [{ type: "text", text: "x" }]),
  ];
  assert.deepEqual(summarizeTurnTools(items), [
    { name: "bash", count: 2 },
    { name: "edit", count: 1 },
    { name: "read", count: 1 },
    { name: "tool", count: 1 },
  ]);
  assert.deepEqual(summarizeTurnTools([assistant("a1", [])]), []);
});

test("turnProcessMeta: tools only, duration only, both, neither", () => {
  const base = buildTurns([user("u1", "q", 1_000), assistant("a1", [{ type: "thinking", thinking: "t" }], { timestamp: 2_500 })])[0];
  assert.equal(turnProcessMeta(base), "1.5s");
  const onlyThinking = buildTurns([user("u1", "q"), assistant("a1", [{ type: "thinking", thinking: "t" }])])[0];
  assert.equal(turnProcessMeta(onlyThinking), "");
  assert.equal(turnProcessLabel(onlyThinking), "本轮过程 · 1 步");
});

test("previews: firstLinePreview, textSizeLabel, isFoldableCustomText, summarizeThinking", () => {
  assert.equal(firstLinePreview("", 80), "");
  assert.equal(firstLinePreview("\n\n   \n"), "");
  assert.equal(firstLinePreview("\n  hello   world  \nsecond line", 80), "hello world");
  assert.equal(firstLinePreview("abcdefghij", 5), "abcd…");
  assert.equal(firstLinePreview("single line", 80), "single line");

  assert.equal(textSizeLabel(""), "");
  assert.equal(textSizeLabel("one line"), "8 chars");
  assert.equal(textSizeLabel("a\nb\nc"), "3 lines");

  assert.equal(isFoldableCustomText(""), false);
  assert.equal(isFoldableCustomText("short notice"), false);
  assert.equal(isFoldableCustomText("$ ls\nfile.txt"), true, "shell output is multi-line");
  assert.equal(isFoldableCustomText("x".repeat(CUSTOM_FOLD_MIN_CHARS)), false);
  assert.equal(isFoldableCustomText("x".repeat(CUSTOM_FOLD_MIN_CHARS + 1)), true);

  assert.deepEqual(summarizeThinking("first line\nsecond"), { preview: "first line", meta: "2 lines" });
  assert.deepEqual(summarizeThinking("just one line here"), {
    preview: "just one line here",
    meta: `${"just one line here".length} chars`,
  });
  assert.deepEqual(summarizeThinking("secret", true), { preview: "", meta: "" });
});

test("turnNavEntries: numbering, truncated user preview, tooltip summary and error flag", () => {
  const longText = "Please refactor the whole module and ".repeat(4);
  const turns = buildTurns([
    user("u1", longText, 1_000),
    tool("c1", "bash", { status: "error", isError: true, timestamp: 1_500 }),
    assistant("a1", [{ type: "text", text: "Done." }], { timestamp: 2_000 }),
    user("u2", "second"),
  ]);
  const entries = turnNavEntries(turns);
  assert.equal(entries.length, 2);
  assert.equal(entries[0].number, 1);
  assert.equal(entries[0].key, "turn:u1");
  assert.equal(entries[0].text.length, NAV_TEXT_MAX);
  assert.ok(entries[0].text.endsWith("…"));
  assert.equal(entries[0].steps, 1);
  assert.equal(entries[0].tools, "bash");
  assert.equal(entries[0].durationMs, 1_000);
  assert.equal(entries[0].hasError, true);
  assert.equal(entries[0].title, `#1 · ${entries[0].text} · 1 步 · bash · 1s · error`);

  assert.equal(entries[1].number, 2);
  assert.equal(entries[1].text, "second");
  assert.equal(entries[1].steps, 0);
  assert.equal(entries[1].title, "#2 · second");
  assert.equal(entries[1].hasError, false);
});

test("turnNavEntries: leading turn (no user message) has no text preview", () => {
  const entries = turnNavEntries(buildTurns([custom("cm", "early notice"), user("u1", "hello")]));
  assert.equal(entries.length, 2);
  assert.equal(entries[0].number, 1);
  assert.equal(entries[0].text, "");
  assert.equal(entries[0].title, "#1 · 1 步");
  assert.equal(entries[1].text, "hello");
});

test("answerPreviewText: last assistant text, first line only, truncated at NAV_TEXT_MAX", () => {
  const [oneLine] = buildTurns([
    user("u1", "question"),
    tool("c1", "bash"),
    assistant("a1", [{ type: "text", text: "  Refactored the module  \nand updated the tests" }]),
  ]);
  assert.equal(answerPreviewText(oneLine), "Refactored the module");

  // The last assistant item carrying text wins; a trailing thinking-only / tool
  // item inside the answer tail is skipped.
  const [multi] = buildTurns([
    user("u1", "question"),
    assistant("a1", [{ type: "text", text: "first reply" }]),
    assistant("a2", [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "final reply" }]),
    assistant("a3", [{ type: "thinking", thinking: "still thinking" }]),
    tool("c1", "bash"),
  ]);
  assert.equal(answerPreviewText(multi), "final reply");

  // Text blocks of one assistant item are joined before the first line is taken.
  const [blocks] = buildTurns([
    user("u1", "question"),
    assistant("a1", [
      { type: "text", text: "line one" },
      { type: "text", text: "line two" },
    ]),
  ]);
  assert.equal(answerPreviewText(blocks), "line one");

  const long = "word ".repeat(NAV_TEXT_MAX);
  const [longTurn] = buildTurns([user("u1", "question"), assistant("a1", [{ type: "text", text: long }])]);
  assert.equal(answerPreviewText(longTurn).length, NAV_TEXT_MAX);
  assert.ok(answerPreviewText(longTurn).endsWith("…"));

  // No assistant text at all: tools only, an error-only reply, or no reply yet.
  const [toolsOnly] = buildTurns([user("u1", "question"), tool("c1", "bash")]);
  assert.equal(answerPreviewText(toolsOnly), "");
  const [errorOnly] = buildTurns([user("u1", "question"), assistant("a1", [], { errorMessage: "boom" })]);
  assert.equal(answerPreviewText(errorOnly), "");
  const [noReply] = buildTurns([user("u1", "question")]);
  assert.equal(answerPreviewText(noReply), "");
});

test("turnNavEntries: entries carry the answer preview, the title sentence stays unchanged", () => {
  const turns = buildTurns([
    user("u1", "first question", 1_000),
    tool("c1", "bash", { status: "ok", timestamp: 1_200 }),
    assistant("a1", [{ type: "text", text: "Done: refactored.\nMore detail." }], { timestamp: 2_000 }),
    user("u2", "second question"),
  ]);
  const entries = turnNavEntries(turns);
  assert.equal(entries[0].text, "first question");
  assert.equal(entries[0].answer, "Done: refactored.");
  // The hover card has its own line for the answer; `title` keeps the old sentence.
  assert.ok(!entries[0].title.includes("Done: refactored."), "the answer preview stays out of title");
  assert.equal(entries[1].answer, "");
  assert.equal(entries[1].text, "second question");
  assert.equal(entries[1].title, "#2 · second question");
});

test("pickActiveTurnKey: first anchor, middle anchors, gaps and bottom stickiness", () => {
  const anchors: TurnAnchor[] = [
    { key: "t1", top: 0 },
    { key: "t2", top: 600 },
    { key: "t3", top: 1_200 },
  ];
  const view = (scrollTop: number, viewportHeight = 500, scrollHeight = 2_000) => ({
    scrollTop,
    viewportHeight,
    scrollHeight,
  });

  assert.equal(pickActiveTurnKey([], view(0)), null);
  // Above the first anchor (e.g. negative overscroll): the first turn wins.
  assert.equal(pickActiveTurnKey(anchors, view(0)), "t1");
  // Scrolled to the top: t1 is still the current one.
  assert.equal(pickActiveTurnKey(anchors, view(10)), "t1");
  // t2's head is within the offset of the viewport top.
  assert.equal(pickActiveTurnKey(anchors, view(600 - ACTIVE_TURN_OFFSET)), "t2");
  assert.equal(pickActiveTurnKey(anchors, view(600 - ACTIVE_TURN_OFFSET - 1)), "t1");
  // Deep inside t2's long body the previous turn stays active until t3 arrives.
  assert.equal(pickActiveTurnKey(anchors, view(1_000)), "t2");
  // A custom offset shifts the threshold: at scrollTop 400 the default 64px
  // offset still picks t1, while an offset of 200 reaches t2 (top 600).
  assert.equal(pickActiveTurnKey(anchors, view(400)), "t1");
  assert.equal(pickActiveTurnKey(anchors, view(400), 200), "t2");
  // Stuck to the bottom of a scrollable transcript: the newest turn is active.
  assert.equal(pickActiveTurnKey(anchors, view(1_500)), "t3");
  // Bottom detection tolerates sub-pixel rounding (>= scrollHeight - 4).
  assert.equal(pickActiveTurnKey(anchors, view(1_497)), "t3");
  assert.equal(pickActiveTurnKey(anchors, view(1_490)), "t3");
  // A transcript that fits the viewport is not "stuck to bottom": the
  // top-of-viewport rule applies, so clicking an older chip stays highlighted.
  assert.equal(pickActiveTurnKey(anchors, view(0, 900, 700)), "t1");
  assert.equal(pickActiveTurnKey(anchors, view(0, 700, 700)), "t1");
  // An empty scrollHeight (not laid out yet) is not treated as bottom either.
  assert.equal(pickActiveTurnKey(anchors, view(0, 0, 0)), "t1");
});

test("turnFoldLabel: open, closed and a step-less process", () => {
  const turn = buildTurns([
    user("u1", "q"),
    tool("c1", "bash"),
    assistant("a1", [{ type: "text", text: "Done." }]),
  ])[0];
  assert.equal(turn.steps, 1);
  assert.equal(turnFoldLabel(turn, true), "本轮过程 · 1 步");
  assert.equal(turnFoldLabel(turn, false), "已折叠 1 步");
  // The old label stays untouched (turn-nav tooltip + meta contract).
  assert.equal(turnProcessLabel(turn), "本轮过程 · 1 步");

  // A process without steps (whitespace-only commentary) has no count to show.
  const blank = buildTurns([user("u2", "q"), assistant("a2", [{ type: "text", text: "   " }])])[0];
  assert.equal(blank.process.length, 1, "the blank commentary is still a (foldable) process item");
  assert.equal(blank.steps, 0);
  assert.equal(turnFoldLabel(blank, true), "本轮过程");
  assert.equal(turnFoldLabel(blank, false), "本轮过程");
});

test("turnFoldCounts: tools and shell commands of the process only", () => {
  const turn = buildTurns([
    user("u1", "q"),
    assistant("a1", [{ type: "thinking", thinking: "plan" }]),
    tool("c1", "bash"),
    tool("c2", "bash"),
    tool("c3", "read"),
    custom("cm1", "$ ls\nfile.txt", "bash"),
    custom("cm2", "telecom notice", "telecom-message"),
    compaction("cmp1"),
    assistant("a2", [{ type: "text", text: "Done." }]),
    tool("c4", "bash"), // after the final answer: answer tail, never counted
  ])[0];
  assert.equal(turn.answer.length, 2);
  assert.deepEqual(turnFoldCounts(turn), { tools: 3, commands: 3 });

  // thinking only / shell aliases / no process at all.
  const thinkingOnly = buildTurns([user("u2", "q"), assistant("a3", [{ type: "thinking", thinking: "t" }])])[0];
  assert.deepEqual(turnFoldCounts(thinkingOnly), { tools: 0, commands: 0 });
  const shellAliases = buildTurns([
    user("u3", "q"),
    tool("s1", "sh"),
    tool("s2", "zsh"),
    tool("s3", "shell"),
    tool("s4", "grep"),
    assistant("a4", [{ type: "text", text: "ok" }]),
  ])[0];
  assert.deepEqual(turnFoldCounts(shellAliases), { tools: 4, commands: 3 });
});

test("turnFoldMeta: counts, duration, running prefix and error suffix", () => {
  const timed = buildTurns([
    user("u1", "q", 1_000),
    assistant("a1", [{ type: "thinking", thinking: "plan" }], { timestamp: 1_200 }),
    tool("c1", "bash", { timestamp: 1_300 }),
    tool("c2", "bash", { timestamp: 1_500 }),
    tool("c3", "read", { timestamp: 1_700 }),
    custom("cm1", "$ ls\nfile.txt", "bash"),
    assistant("a2", [{ type: "text", text: "Done." }], { timestamp: 3_400 }),
  ])[0];
  assert.equal(turnFoldMeta(timed), "3 工具 · 3 命令 · 2.4s");

  // Thinking only: the duration alone.
  const thinkingOnly = buildTurns([
    user("u2", "q", 1_000),
    assistant("a3", [{ type: "thinking", thinking: "t" }], { timestamp: 2_500 }),
  ])[0];
  assert.equal(turnFoldMeta(thinkingOnly), "1.5s");
  // Nothing countable and no timestamps at all: empty (no empty separator).
  const bare = buildTurns([user("u3", "q"), assistant("a4", [{ type: "thinking", thinking: "t" }])])[0];
  assert.equal(turnFoldMeta(bare), "");
  assert.equal(turnFoldMeta(bare, true), "运行中");

  // Running: `运行中 · <step>` prefix.
  const running = buildTurns([user("u4", "q"), tool("c4", "bash", { status: "running" })])[0];
  assert.equal(turnFoldMeta(running, true), "运行中 · bash · 1 工具 · 1 命令");
  assert.equal(turnFoldMeta(running), "1 工具 · 1 命令");

  // Error: ` · error` suffix (or `error` alone when there is nothing else).
  const failed = buildTurns([
    user("u5", "q"),
    tool("c5", "bash", { status: "error", isError: true }),
    assistant("a5", [{ type: "text", text: "It failed." }]),
  ])[0];
  assert.equal(turnFoldMeta(failed), "1 工具 · 1 命令 · error");
  const failedRunning = buildTurns([
    user("u6", "q"),
    tool("c6", "read", { status: "error", isError: true }),
    tool("c7", "bash", { status: "running" }),
  ])[0];
  assert.equal(turnFoldMeta(failedRunning, true), "运行中 · bash · 2 工具 · 1 命令 · error");
});

test("turnFoldAria: full sentence with the action hint and the tool summary", () => {
  const turn = buildTurns([
    user("u1", "q", 1_000),
    assistant("a1", [{ type: "thinking", thinking: "plan" }], { timestamp: 1_100 }),
    tool("c1", "bash", { timestamp: 1_200 }),
    tool("c2", "bash", { timestamp: 1_300 }),
    tool("c3", "read", { timestamp: 1_400 }),
    assistant("a2", [{ type: "text", text: "Done." }], { timestamp: 3_400 }),
  ])[0];
  assert.equal(turn.steps, 4);
  assert.equal(turnFoldAria(turn, false), "已折叠 4 步，点击展开 · bash ×2, read · 2.4s");
  assert.equal(turnFoldAria(turn, true), "本轮过程 · 4 步，点击折叠 · bash ×2, read · 2.4s");

  // Running prefix without a step name, error suffix.
  const running = buildTurns([
    user("u2", "q", 1_000),
    assistant("a3", [{ type: "thinking", thinking: "t" }], { timestamp: 2_500 }),
  ])[0];
  assert.equal(turnFoldAria(running, false, true), "已折叠 1 步，点击展开 · 运行中 · 1.5s");
  const failed = buildTurns([
    user("u3", "q"),
    tool("c4", "bash", { status: "error", isError: true }),
    assistant("a4", [{ type: "text", text: "It failed." }]),
  ])[0];
  assert.equal(turnFoldAria(failed, false), "已折叠 1 步，点击展开 · bash · error");

  // While running, the tool overview does not repeat the announced step name.
  const runningBash = buildTurns([
    user("u5", "q", 1_000),
    tool("c5", "bash", { status: "running", timestamp: 1_000 }),
    tool("c6", "read", { timestamp: 1_200 }),
    assistant("a6", [{ type: "text", text: "Done." }], { timestamp: 3_400 }),
  ])[0];
  assert.equal(runningBash.steps, 2);
  assert.equal(turnFoldAria(runningBash, true, true), "本轮过程 · 2 步，点击折叠 · 运行中 · bash · read · 2.4s");

  // ... and neither does the COUNTED form (`bash ×3, read`) of a step that already
  // ran twice in this turn.
  const countedBash = buildTurns([
    user("u7", "q", 1_000),
    tool("c7", "bash", { timestamp: 1_000 }),
    tool("c8", "bash", { timestamp: 1_100 }),
    tool("c9", "bash", { status: "running", timestamp: 1_200 }),
    tool("c10", "read", { timestamp: 1_300 }),
    assistant("a7", [{ type: "text", text: "Done." }], { timestamp: 3_400 }),
  ])[0];
  assert.equal(countedBash.steps, 4);
  assert.deepEqual(countedBash.tools, [
    { name: "bash", count: 3 },
    { name: "read", count: 1 },
  ]);
  assert.equal(turnProcessMeta(countedBash), "bash ×3, read · 2.4s");
  assert.equal(turnFoldAria(countedBash, true, true), "本轮过程 · 4 步，点击折叠 · 运行中 · bash · read · 2.4s");
  assert.equal(turnFoldAria(countedBash, false, true), "已折叠 4 步，点击展开 · 运行中 · bash · read · 2.4s");
  // When the announced step is the turn's only tool, the overview disappears
  // entirely instead of leaving an empty separator behind.
  const onlyBash = buildTurns([
    user("u8", "q", 1_000),
    tool("c11", "bash", { timestamp: 1_000 }),
    tool("c12", "bash", { status: "running", timestamp: 1_200 }),
    assistant("a8", [{ type: "text", text: "Done." }], { timestamp: 3_400 }),
  ])[0];
  assert.equal(turnProcessMeta(onlyBash), "bash ×2 · 2.4s");
  assert.equal(turnFoldAria(onlyBash, true, true), "本轮过程 · 2 步，点击折叠 · 运行中 · bash · 2.4s");

  // Nothing to summarize: just the head sentence.
  const bare = buildTurns([user("u4", "q"), assistant("a5", [{ type: "thinking", thinking: "t" }])])[0];
  assert.equal(turnFoldAria(bare, false), "已折叠 1 步，点击展开");
});

test("isTurnRunning: a live tool of the turn, else only the newest turn of a busy session", () => {
  const idleTurn = buildTurns([user("u1", "q"), tool("c1", "read")])[0];
  const runningTurn = buildTurns([user("u2", "q"), tool("c2", "bash", { status: "running" })])[0];
  const pendingTurn = buildTurns([user("u3", "q"), tool("c3", "bash", { status: "pending" })])[0];
  const answerTailRunning = buildTurns([
    user("u4", "q"),
    assistant("a1", [{ type: "text", text: "Let me look." }]),
    tool("c4", "bash", { status: "running" }),
  ])[0];

  assert.equal(answerTailRunning.process.length, 0, "the running tool sits in the answer tail");
  assert.equal(isTurnRunning(idleTurn, false, false), false);
  assert.equal(isTurnRunning(idleTurn, false, true), false, "an older idle turn stays finished while a later one runs");
  assert.equal(isTurnRunning(idleTurn, true, false), false);
  assert.equal(isTurnRunning(idleTurn, true, true), true, "the newest turn of a busy session is still running");
  assert.equal(isTurnRunning(runningTurn, false, false), true, "a lingering live tool keeps its turn running");
  assert.equal(isTurnRunning(runningTurn, false, true), true);
  assert.equal(isTurnRunning(pendingTurn, false, false), true);
  assert.equal(isTurnRunning(answerTailRunning, false, false), true);
  assert.equal(isTurnRunning(buildTurns([user("u5", "q")])[0], true, false), false);
});

test("runningStepName: first running tool wins, pending as fallback, empty when idle", () => {
  assert.equal(runningStepName(buildTurns([user("u1", "q"), tool("c1", "bash", { status: "running" })])[0]), "bash");
  assert.equal(runningStepName(buildTurns([user("u2", "q"), tool("c2", "read", { status: "pending" })])[0]), "read");
  const both = buildTurns([
    user("u3", "q"),
    tool("c3", "read", { status: "pending" }),
    tool("c4", "bash", { status: "running" }),
  ])[0];
  assert.equal(runningStepName(both), "bash", "running wins over an earlier pending tool");
  assert.equal(runningStepName(buildTurns([user("u4", "q"), tool("c5", "bash")])[0]), "");
  assert.equal(runningStepName(buildTurns([user("u5", "q")])[0]), "");
});

test("TURN_OPENER_CUSTOM_TYPES / isInjectedTurnOpener: only the telecom wake family opens a round", () => {
  assert.deepEqual([...TURN_OPENER_CUSTOM_TYPES].sort(), ["telecom-ask", "telecom-message", "telecom-reply"]);
  assert.equal(isInjectedTurnOpener(custom("c1", "x", "telecom-message")), true);
  assert.equal(isInjectedTurnOpener(custom("c2", "x", "telecom-ask")), true);
  assert.equal(isInjectedTurnOpener(custom("c3", "x", "telecom-reply")), true);
  assert.equal(isInjectedTurnOpener(custom("c4", "x", "telecom-brief")), false);
  assert.equal(isInjectedTurnOpener(custom("c5", "x", "bash")), false);
  assert.equal(isInjectedTurnOpener(custom("c6", "x")), false);
  assert.equal(isInjectedTurnOpener(user("u1", "q")), false);
  assert.equal(isInjectedTurnOpener(assistant("a1", [{ type: "text", text: "hi" }])), false);
});

test("buildTurns: an injected telecom message after a settled turn opens a new round", () => {
  // Shape of the real admin session (entries 504-531): user → tool work →
  // reply 1 → telecom-message → reply 2 → telecom-message → reply 3.
  const items: ConversationItem[] = [
    user("u1", "piweb folds everything by default", 1_000),
    custom("cm0", "team update", "telecom-brief"),
    assistant("a1", [{ type: "thinking", thinking: "plan" }], { timestamp: 1_100 }),
    tool("c1", "bash", { timestamp: 1_200 }),
    assistant("a2", [{ type: "text", text: "Reply 1." }], { timestamp: 2_000 }),
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    assistant("a3", [{ type: "text", text: "Reply 2." }], { timestamp: 3_000 }),
    custom("cm2", "📡 Message from pi-extension", "telecom-message"),
    assistant("a4", [{ type: "text", text: "Reply 3." }], { timestamp: 4_000 }),
  ];
  const turns = buildTurns(items);
  assert.equal(turns.length, 3, "three rounds instead of one merged turn");
  assert.deepEqual(
    turns.map((turn) => turn.key),
    ["turn:u1", "turn:cm1", "turn:cm2"],
  );
  assert.deepEqual(
    turns.map((turn) => turn.opener?.id),
    ["u1", "cm1", "cm2"],
  );
  assert.deepEqual(
    turns.map((turn) => turn.user?.id ?? null),
    ["u1", null, null],
  );
  assert.deepEqual(
    turns.map((turn) => turn.answer.map((item) => item.id)),
    [["a2"], ["a3"], ["a4"]],
  );
  // The opener never enters `items`: no process step, no fold, not counted.
  assert.deepEqual(
    turns[1].items.map((item) => item.id),
    ["a3"],
  );
  assert.deepEqual(turns[1].process, []);
  assert.equal(turns[1].steps, 0);
  // The passive brief stays a process step of the user turn.
  assert.deepEqual(
    turns[0].process.map((item) => item.id),
    ["cm0", "a1", "tool:c1"],
  );
  assert.equal(turns[0].steps, 3);
});

test("buildTurns: an injected telecom message arriving mid-run does not split the turn", () => {
  const duringTools: ConversationItem[] = [
    user("u1", "do it"),
    assistant("a1", [{ type: "text", text: "Let me check." }]),
    tool("c1", "bash"),
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    assistant("a2", [{ type: "text", text: "Done." }]),
  ];
  const one = buildTurns(duringTools);
  assert.equal(one.length, 1);
  assert.equal(one[0].key, "turn:u1");
  assert.deepEqual(
    one[0].items.map((item) => item.id),
    ["a1", "tool:c1", "cm1", "a2"],
  );

  // Still running (a pending/running tool card) → not settled either.
  const withRunningTool: ConversationItem[] = [
    user("u1", "do it"),
    tool("c1", "bash", { status: "running" }),
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    assistant("a1", [{ type: "text", text: "Done." }]),
  ];
  assert.equal(buildTurns(withRunningTool).length, 1);

  // Last working item is a thinking-only assistant: not an answer → not settled.
  const thinkingOnly: ConversationItem[] = [
    user("u1", "do it"),
    assistant("a1", [{ type: "thinking", thinking: "hmm" }]),
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    assistant("a2", [{ type: "text", text: "Done." }]),
  ];
  assert.equal(buildTurns(thinkingOnly).length, 1);
});

test("buildTurns: a commentary assistant with stopReason toolUse is mid-run, not settled", () => {
  // pi can write `stopReason: "toolUse"` with text (a commentary message before
  // the tool call): the injected message must stay in that running turn.
  const turns = buildTurns([
    user("u1", "do it"),
    assistant("a1", [{ type: "text", text: "Let me check." }], { stopReason: "toolUse" }),
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    tool("c1", "bash"),
    assistant("a2", [{ type: "text", text: "Done." }], { stopReason: "stop" }),
  ]);
  assert.equal(turns.length, 1, "the toolUse commentary does not settle the turn");
  assert.equal(turns[0].key, "turn:u1");
  assert.deepEqual(
    turns[0].items.map((item) => item.id),
    ["a1", "cm1", "tool:c1", "a2"],
  );

  // Once the last assistant really stopped, the next injection opens a round.
  const settled = buildTurns([
    user("u1", "do it"),
    assistant("a1", [{ type: "text", text: "Let me check." }], { stopReason: "toolUse" }),
    tool("c1", "bash"),
    assistant("a2", [{ type: "text", text: "Done." }], { stopReason: "stop" }),
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    assistant("a3", [{ type: "text", text: "Reply 2." }], { stopReason: "stop" }),
  ]);
  assert.equal(settled.length, 2);
  assert.equal(settled[1].key, "turn:cm1");
});

test("buildTurns: consecutive injected openers merge into one round (first is the opener)", () => {
  const turns = buildTurns([
    user("u1", "q"),
    assistant("a1", [{ type: "text", text: "Reply 1." }]),
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    custom("cm2", "📡 second message", "telecom-message"),
    custom("cm3", "📡 question", "telecom-ask"),
    assistant("a2", [{ type: "text", text: "Reply 2." }]),
  ]);
  assert.equal(turns.length, 2);
  assert.equal(turns[1].key, "turn:cm1");
  assert.equal(turns[1].opener?.id, "cm1");
  assert.equal(turns[1].user, null);
  assert.deepEqual(
    turns[1].items.map((item) => item.id),
    ["cm2", "cm3", "a2"],
  );
  assert.deepEqual(
    turns[1].process.map((item) => item.id),
    ["cm2", "cm3"],
  );
  assert.deepEqual(
    turns[1].answer.map((item) => item.id),
    ["a2"],
  );
  assert.equal(turns[1].steps, 2);
});

test("buildTurns: a leading injected opener keeps `turn:lead` with that item as opener", () => {
  const turns = buildTurns([
    custom("cm1", "📡 Message from pi-extension", "telecom-message"),
    assistant("a1", [{ type: "text", text: "Reply 1." }]),
    custom("cm2", "📡 Message from pi-extension", "telecom-message"),
    assistant("a2", [{ type: "text", text: "Reply 2." }]),
    user("u1", "hello"),
    assistant("a3", [{ type: "text", text: "hi" }]),
  ]);
  assert.equal(turns.length, 3);
  assert.equal(turns[0].key, "turn:lead");
  assert.equal(turns[0].opener?.id, "cm1");
  assert.equal(turns[0].user, null);
  assert.deepEqual(
    turns[0].items.map((item) => item.id),
    ["a1"],
  );
  assert.equal(turns[1].key, "turn:cm2", "later openers get their own key once the lead settled");
  assert.equal(turns[2].key, "turn:u1");
});

test("buildTurns: passive custom types never open a round, even after a settled turn", () => {
  const passiveTypes = ["telecom-brief", "telecom-change", "telecom-reminder", "telecom-claim", "telecom-broadcast", "bash", "notice"];
  for (const customType of passiveTypes) {
    const turns = buildTurns([
      user("u1", "q"),
      assistant("a1", [{ type: "text", text: "Reply 1." }]),
      custom("cm1", "payload", customType),
      assistant("a2", [{ type: "text", text: "Reply 2." }]),
    ]);
    assert.equal(turns.length, 1, `${customType} must not split the turn`);
    assert.deepEqual(
      turns[0].items.map((item) => item.id),
      ["a1", "cm1", "a2"],
      `${customType} stays in the process`,
    );
    assert.equal(turns[0].opener?.id, "u1");
  }
  // A passive notice directly after a user message cannot split either.
  const briefAfterUser = buildTurns([
    user("u1", "q"),
    custom("cm1", "team update", "telecom-brief"),
    assistant("a1", [{ type: "text", text: "Reply." }]),
  ]);
  assert.equal(briefAfterUser.length, 1);
});

test("turnDurationMs / turnNavEntries: the injected opener supplies the start time and the preview", () => {
  const turns = buildTurns([
    user("u1", "first question", 4_000),
    assistant("a1", [{ type: "text", text: "Reply 1." }], { timestamp: 4_500 }),
    custom("cm1", "📡 Message from pi-extension\n\nbody text", "telecom-message", { timestamp: 5_000 }),
    assistant("a2", [{ type: "text", text: "Reply 2." }], { timestamp: 6_500 }),
  ]);
  assert.equal(turns.length, 2);
  assert.equal(turns[1].durationMs, 1_500);
  assert.equal(turnDurationMs(turns[1].opener, turns[1].items), 1_500);
  assert.equal(turnDurationMs(null, []), null);

  const entries = turnNavEntries(turns);
  assert.equal(entries[0].text, "first question");
  assert.equal(entries[1].key, "turn:cm1");
  assert.equal(entries[1].text, "📡 Message from pi-extension");
  assert.equal(entries[1].title, "#2 · 📡 Message from pi-extension · 1.5s");
  assert.equal(entries[1].steps, 0);

  // A pure lead turn has no opener and therefore no preview.
  const lead = turnNavEntries(buildTurns([custom("cm", "early notice"), user("u2", "hello")]));
  assert.equal(lead[0].text, "");
});

