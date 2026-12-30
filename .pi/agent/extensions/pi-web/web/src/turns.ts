/**
 * Pure turn grouping for the chat transcript.
 *
 * A turn is one user message plus every assistant/thinking/tool/custom/
 * compaction item up to the next user message (items before the first user
 * message form a single leading turn; the trailing unfinished turn is kept).
 * Inside a turn the trailing answer (last assistant message carrying visible
 * text or an error) is split out so the whole "process" in front of it can be
 * folded in one click without hiding the user message or the final answer.
 *
 * Also hosts the pure helpers the folding UI and the right-hand turn navigation
 * need: step counts, tool/duration summaries, previews and active-turn picking.
 *
 * No DOM / React imports so `node --test` can run this file directly.
 */

import { formatDuration, truncate } from "./format.ts";
import type { AssistantItem, ConversationItem, UserItem } from "./types.ts";

export interface TurnToolCount {
  name: string;
  count: number;
}

export interface Turn {
  /** Stable identity: `turn:<userItemId>`, or `turn:lead` for items before any user message. */
  key: string;
  /** 0-based ordinal of the turn within the conversation. */
  index: number;
  /** The user message that opens this turn (null for the leading turn). */
  user: UserItem | null;
  /** Every non-user item of the turn, in render order. */
  items: ConversationItem[];
  /** Collapsible intermediate process: the items before the final answer. */
  process: ConversationItem[];
  /** Always-visible answer tail: the last assistant text/error item and anything after it. */
  answer: ConversationItem[];
  /** Number of steps in `process` (see `itemSteps`). */
  steps: number;
  /** Tools called by the turn, most used first. */
  tools: TurnToolCount[];
  /** Wall-clock span of the turn from message/tool timestamps (null when unknown). */
  durationMs: number | null;
  /** True when a tool of this turn failed. */
  hasError: boolean;
}

const LEAD_TURN_KEY = "turn:lead";

/** A custom/telecom body longer than this (or multi-line) can be folded. */
export const CUSTOM_FOLD_MIN_CHARS = 200;

/** Width of the user-message preview inside turn-navigation tooltips. */
export const NAV_TEXT_MAX = 60;

/** Tool names counted as shell commands in the turn fold header. */
export const SHELL_TOOL_NAMES: ReadonlySet<string> = new Set(["bash", "shell", "sh", "zsh"]);

/** Tail sentence of a collapsed fold header (hidden on narrow screens, kept in `aria-label`). */
export const TURN_FOLD_HINT = "，点击展开";

/** Distance from the viewport top still counted as "at" a turn (message head + padding). */
export const ACTIVE_TURN_OFFSET = 64;

function hasVisibleText(item: AssistantItem): boolean {
  return item.blocks.some((block) => block.type === "text" && block.text.trim().length > 0);
}

/**
 * Number of foldable steps an item contributes: one per thinking block, one for
 * an assistant text/error, one for a tool card, custom item or compaction
 * divider. Mirrors the units the transcript renders inside a turn's process.
 */
export function itemSteps(item: ConversationItem): number {
  switch (item.kind) {
    case "assistant": {
      let steps = 0;
      for (const block of item.blocks) {
        if (block.type === "thinking") steps += 1;
        else if (block.type === "text" && block.text.trim().length > 0) steps += 1;
      }
      if (item.errorMessage) steps += 1;
      return steps;
    }
    case "tool":
    case "custom":
    case "compaction":
      return 1;
    default:
      return 0;
  }
}

/** The trailing answer: an assistant message that carries text or an error. */
export function isAnswerItem(item: ConversationItem): boolean {
  return item.kind === "assistant" && (hasVisibleText(item) || Boolean(item.errorMessage));
}

/** Split a turn's non-user items into `process` (foldable) and `answer` (always visible). */
export function splitTurnItems(items: readonly ConversationItem[]): {
  process: ConversationItem[];
  answer: ConversationItem[];
} {
  for (let index = items.length - 1; index >= 0; index -= 1) {
    if (isAnswerItem(items[index])) {
      return { process: items.slice(0, index), answer: items.slice(index) };
    }
  }
  return { process: items.slice(), answer: [] };
}

export function summarizeTurnTools(items: readonly ConversationItem[]): TurnToolCount[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== "tool") continue;
    const name = item.toolName || "tool";
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** Wall-clock span of a turn: from the user message to the last item/tool activity. */
export function turnDurationMs(user: UserItem | null, items: readonly ConversationItem[]): number | null {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  const consider = (value: unknown): void => {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return;
    if (value < min) min = value;
    if (value > max) max = value;
  };
  consider(user?.timestamp ?? null);
  for (const item of items) {
    if (item.kind === "user") continue;
    consider(item.timestamp ?? null);
    if (item.kind === "tool") {
      consider(item.startedAt);
      consider(item.endedAt);
      if (typeof item.startedAt === "number" && typeof item.durationMs === "number" && item.startedAt > 0) {
        consider(item.startedAt + item.durationMs);
      }
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null;
  return max - min;
}

/**
 * Group conversation items into turns. Invisible assistant stubs (no blocks and
 * no error, the same ones `isVisibleItem` drops) are skipped so they neither
 * create a turn nor count as a step.
 */
export function buildTurns(items: readonly ConversationItem[]): Turn[] {
  const groups: { key: string; user: UserItem | null; items: ConversationItem[] }[] = [];
  let current: { key: string; user: UserItem | null; items: ConversationItem[] } | null = null;

  for (const item of items) {
    if (item.kind === "user") {
      current = { key: `turn:${item.id}`, user: item, items: [] };
      groups.push(current);
      continue;
    }
    if (item.kind === "assistant" && item.blocks.length === 0 && !item.errorMessage) continue;
    if (!current) {
      current = { key: LEAD_TURN_KEY, user: null, items: [] };
      groups.push(current);
    }
    current.items.push(item);
  }

  return groups.map((group, index) => {
    const { process, answer } = splitTurnItems(group.items);
    return {
      key: group.key,
      index,
      user: group.user,
      items: group.items,
      process,
      answer,
      steps: process.reduce((sum, item) => sum + itemSteps(item), 0),
      tools: summarizeTurnTools(group.items),
      durationMs: turnDurationMs(group.user, group.items),
      hasError: group.items.some((item) => item.kind === "tool" && (item.isError === true || item.status === "error")),
    };
  });
}

/** Tool overview: `bash ×2, read, edit +1` (empty when the turn called no tools). */
export function formatToolSummary(tools: readonly TurnToolCount[], max: number = 3): string {
  if (tools.length === 0) return "";
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 1;
  const shown = tools
    .slice(0, limit)
    .map((tool) => (tool.count > 1 ? `${tool.name} ×${tool.count}` : tool.name));
  const rest = tools.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} +${rest}` : shown.join(", ");
}

/** Fold header label: `本轮过程 · 5 步`. */
export function turnProcessLabel(turn: Turn): string {
  return `本轮过程 · ${turn.steps} 步`;
}

/** Fold header meta: `bash ×2, read · 12.4s` (empty when neither tools nor duration are known). */
export function turnProcessMeta(turn: Turn): string {
  const parts: string[] = [];
  const tools = formatToolSummary(turn.tools);
  if (tools) parts.push(tools);
  if (turn.durationMs !== null) parts.push(formatDuration(turn.durationMs));
  return parts.join(" · ");
}

export interface TurnFoldCounts {
  /** Tool cards inside the turn's process. */
  tools: number;
  /** Shell commands: shell-like tool cards plus `bashExecution` custom messages. */
  commands: number;
}

/**
 * Tool / command counts of a turn's process, mirroring the `steps` scope
 * (the always-visible answer tail is never counted).
 */
export function turnFoldCounts(turn: Turn): TurnFoldCounts {
  let tools = 0;
  let commands = 0;
  for (const item of turn.process) {
    if (item.kind === "tool") {
      tools += 1;
      if (SHELL_TOOL_NAMES.has(item.toolName)) commands += 1;
    } else if (item.kind === "custom" && item.customType === "bash") {
      commands += 1;
    }
  }
  return { tools, commands };
}

/**
 * Main fold header label: `本轮过程 · 5 步` when open, `已折叠 5 步` when folded,
 * and plain `本轮过程` when the process carries no steps at all.
 */
export function turnFoldLabel(turn: Turn, open: boolean): string {
  if (turn.steps <= 0) return "本轮过程";
  return open ? `本轮过程 · ${turn.steps} 步` : `已折叠 ${turn.steps} 步`;
}

/**
 * Fold header meta: `3 工具 · 1 命令 · 12.4s`. A running turn is prefixed with
 * `运行中 · <step>` and an errored turn is suffixed with `error`; a process with
 * nothing to count yields `""`.
 */
export function turnFoldMeta(turn: Turn, running: boolean = false): string {
  const parts: string[] = [];
  if (running) {
    const step = runningStepName(turn);
    parts.push(step ? `运行中 · ${step}` : "运行中");
  }
  const counts = turnFoldCounts(turn);
  if (counts.tools > 0) parts.push(`${counts.tools} 工具`);
  if (counts.commands > 0) parts.push(`${counts.commands} 命令`);
  if (turn.durationMs !== null) parts.push(formatDuration(turn.durationMs));
  const meta = parts.join(" · ");
  if (!turn.hasError) return meta;
  return meta ? `${meta} · error` : "error";
}

/**
 * Full fold header sentence for `aria-label`: `已折叠 5 步，点击展开 · bash ×2, read · 2.4s`
 * (open: `本轮过程 · 5 步，点击折叠 · …`), optionally prefixed with the running step
 * and suffixed with `error`.
 */
export function turnFoldAria(turn: Turn, open: boolean, running: boolean = false): string {
  const head = `${turnFoldLabel(turn, open)}，${open ? "点击折叠" : "点击展开"}`;
  const parts: string[] = [];
  let step = "";
  if (running) {
    step = runningStepName(turn);
    parts.push(step ? `运行中 · ${step}` : "运行中");
  }
  // The tool overview usually opens with the step already announced (`运行中 · bash`);
  // drop every mention of it so the accessible name does not read it out twice —
  // plain (`bash`, `bash, read`) as well as counted (`bash ×3, read`) forms.
  const segments = turnProcessMeta(turn)
    .split(" · ")
    .map((segment) =>
      step
        ? segment
            .split(", ")
            .filter((name) => name !== step && !name.startsWith(`${step} ×`))
            .join(", ")
        : segment,
    )
    .filter((segment) => segment.length > 0);
  const summary = segments.join(" · ");
  if (summary) parts.push(summary);
  if (turn.hasError) parts.push("error");
  const meta = parts.join(" · ");
  return meta ? `${head} · ${meta}` : head;
}

/**
 * True while the turn is still doing work: any of its tool cards is
 * `running`/`pending`, or it is the newest turn of a busy session. Used as the
 * fold default so a running turn reads open and folds itself once it finishes.
 */
export function isTurnRunning(turn: Turn, isLast: boolean, busy: boolean): boolean {
  for (const item of turn.items) {
    if (item.kind === "tool" && (item.status === "running" || item.status === "pending")) return true;
  }
  return isLast && busy;
}

/** Name of the step currently running (`running` wins over `pending`), or `""`. */
export function runningStepName(turn: Turn): string {
  let pending = "";
  for (const item of turn.items) {
    if (item.kind !== "tool") continue;
    if (item.status === "running") return item.toolName || "";
    if (item.status === "pending" && !pending) pending = item.toolName || "";
  }
  return pending;
}

/** First non-empty line of `text`, whitespace collapsed and truncated ("" when blank). */
export function firstLinePreview(text: string, max: number = 80): string {
  if (!text) return "";
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.replace(/\s+/g, " ").trim();
    if (trimmed) return truncate(trimmed, max);
  }
  return "";
}

/** Compact size hint for a folded body: `12 lines` / `340 chars` ("" for empty text). */
export function textSizeLabel(text: string): string {
  if (!text) return "";
  const lines = text.split(/\r?\n/).length;
  if (lines > 1) return `${lines} lines`;
  return `${text.length} chars`;
}

/** A custom/telecom body is worth a fold toggle when it is multi-line or long. */
export function isFoldableCustomText(text: string): boolean {
  if (!text) return false;
  return text.includes("\n") || text.length > CUSTOM_FOLD_MIN_CHARS;
}

export interface ThinkingSummary {
  /** First-line preview shown in the collapsed summary row ("" when none/redacted). */
  preview: string;
  /** `12 lines` / `340 chars` ("" for empty/redacted thinking). */
  meta: string;
}

export function summarizeThinking(text: string, redacted: boolean = false): ThinkingSummary {
  if (redacted) return { preview: "", meta: "" };
  return { preview: firstLinePreview(text, 72), meta: textSizeLabel(text) };
}

export interface TurnNavEntry {
  key: string;
  /** 1-based turn number shown in the rail. */
  number: number;
  /** Single-line preview of the opening user message ("" for the leading turn). */
  text: string;
  steps: number;
  tools: string;
  durationMs: number | null;
  hasError: boolean;
  /** Tooltip / aria-label: `#3 · fix the build · 5 步 · bash ×2 · 12.4s`. */
  title: string;
}

/** Navigation rail entries for `turns` (one chip per turn, numbered from 1). */
export function turnNavEntries(turns: readonly Turn[]): TurnNavEntry[] {
  return turns.map((turn, index) => {
    const number = index + 1;
    const text = turn.user ? firstLinePreview(turn.user.text, NAV_TEXT_MAX) : "";
    const tools = formatToolSummary(turn.tools);
    const parts: string[] = [`#${number}`];
    if (text) parts.push(text);
    if (turn.steps > 0) parts.push(`${turn.steps} 步`);
    if (tools) parts.push(tools);
    if (turn.durationMs !== null) parts.push(formatDuration(turn.durationMs));
    if (turn.hasError) parts.push("error");
    return {
      key: turn.key,
      number,
      text,
      steps: turn.steps,
      tools,
      durationMs: turn.durationMs,
      hasError: turn.hasError,
      title: parts.join(" · "),
    };
  });
}

export interface TurnAnchor {
  key: string;
  /** Anchor top in scroll-content coordinates (px from the top of the content). */
  top: number;
}

export interface TurnViewport {
  scrollTop: number;
  viewportHeight: number;
  scrollHeight: number;
}

/**
 * Key of the turn that is "current" for a scroll position: the last anchor at
 * or above `scrollTop + offset`, the first anchor when scrolled above all of
 * them, and the newest turn when a scrollable view is stuck to the bottom.
 * When the whole transcript fits in the viewport nothing is "followed", so the
 * top-of-viewport rule applies (the first turn).
 */
export function pickActiveTurnKey(
  anchors: readonly TurnAnchor[],
  view: TurnViewport,
  offset: number = ACTIVE_TURN_OFFSET,
): string | null {
  if (anchors.length === 0) return null;
  const scrolledToBottom =
    view.scrollHeight > view.viewportHeight + 4 && view.scrollTop + view.viewportHeight >= view.scrollHeight - 4;
  if (scrolledToBottom) return anchors[anchors.length - 1].key;
  const threshold = view.scrollTop + (Number.isFinite(offset) && offset > 0 ? offset : 0);
  let active = anchors[0].key;
  for (const anchor of anchors) {
    if (anchor.top <= threshold) active = anchor.key;
    else break;
  }
  return active;
}
