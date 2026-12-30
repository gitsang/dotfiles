/**
 * Pure conversation reducer: SessionSnapshot + SSE `{seq, event}` envelopes ->
 * ConversationState. Handles streaming text/thinking drafts, `message_end`
 * reconciliation, tool lifecycle and state updates.
 *
 * No DOM / React imports so `node --test` can run this file directly.
 */

import {
  addUsage,
  entriesToItems,
  entryTruncation,
  mergeConversationItem,
  messageToItems,
  messageUsageSummary,
  summarizeUsage,
  toolItemId,
} from "./entries.ts";
import { hashString, isRecord, truncate } from "./format.ts";
import { normalizeQueue } from "./queue.ts";
import type {
  CompactionInfo,
  ConversationItem,
  ConversationState,
  EventEnvelope,
  ImageContent,
  ModelRef,
  SessionEntriesPage,
  SessionSnapshot,
  SessionSummary,
  StreamDraft,
  StreamSegment,
  ToolItem,
  UserItem,
} from "./types.ts";

const MAX_PARTIAL_CHARS = 4000;

function normalizeCompaction(value: unknown): CompactionInfo | null {
  if (!isRecord(value)) return null;
  if (value.reason === "manual" || value.reason === "threshold" || value.reason === "overflow") {
    return { reason: value.reason };
  }
  return null;
}

/** Build reducer state from a fresh `snapshot` SSE frame (connect / reconnect). */
export function conversationFromSnapshot(snapshot: SessionSnapshot): ConversationState {
  const entries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
  const entriesStart =
    typeof snapshot.entriesStart === "number" && Number.isFinite(snapshot.entriesStart) && snapshot.entriesStart > 0
      ? Math.floor(snapshot.entriesStart)
      : 0;
  let streaming: StreamDraft | null = null;
  const rawStreaming = snapshot.streaming;
  if (rawStreaming && (typeof rawStreaming.messageTs === "number" || rawStreaming.text || rawStreaming.thinking)) {
    streaming = {
      messageTs: typeof rawStreaming.messageTs === "number" ? rawStreaming.messageTs : null,
      baseText: typeof rawStreaming.text === "string" ? rawStreaming.text : "",
      baseThinking: typeof rawStreaming.thinking === "string" ? rawStreaming.thinking : "",
      segments: {},
    };
  }
  return {
    sessionId: typeof snapshot.id === "string" ? snapshot.id : "",
    seq: typeof snapshot.seq === "number" && Number.isFinite(snapshot.seq) ? snapshot.seq : 0,
    source: snapshot.source === "starting" ? "starting" : "live",
    owner: snapshot.owner ?? null,
    live: snapshot.live === true,
    state: snapshot.state === "busy" ? "busy" : "idle",
    compaction: normalizeCompaction(snapshot.compaction),
    title: typeof snapshot.title === "string" ? snapshot.title : "",
    cwd: typeof snapshot.cwd === "string" ? snapshot.cwd : "",
    sessionFile: snapshot.sessionFile ?? null,
    model: snapshot.model ?? null,
    thinkingLevel: snapshot.thinkingLevel ?? null,
    contextUsage: snapshot.contextUsage ?? null,
    models: Array.isArray(snapshot.models) ? snapshot.models : [],
    items: entriesToItems(entries, entriesStart),
    streaming,
    queue: normalizeQueue(snapshot.queue),
    usage: snapshot.usage ?? summarizeUsage(entries),
    hasMoreOlder: snapshot.entriesTruncated === true,
    olderCursor: typeof snapshot.entriesBefore === "string" && snapshot.entriesBefore ? snapshot.entriesBefore : null,
    entryCount:
      typeof snapshot.entryCount === "number" && Number.isFinite(snapshot.entryCount)
        ? snapshot.entryCount
        : entries.length,
  };
}

// ---------------------------------------------------------------------------
// Local optimistic echoes (R1)
// ---------------------------------------------------------------------------

/**
 * Deterministic id of a local optimistic echo. The `local-user:` prefix keeps it
 * disjoint from real entry ids (`user:<ts>:<hash>` from entries.ts), so the real
 * `message_end` never collides with an echo.
 */
export function localUserMessageId(text: string, now: number = Date.now()): string {
  return `local-user:${now}:${hashString(text)}`;
}

/**
 * Append a local optimistic echo of a user message the browser just sent, marked
 * `pending`. The conversation itself is 100% SSE-driven, so without this a sent
 * message stays invisible until pi reports it back (for a steered message on a
 * busy session that only happens once the current turn finishes).
 *
 * `seq`, `entryCount` and the pagination cursor are left untouched: the echo is
 * not a server entry, and bumping `entryCount` would make the next snapshot look
 * like a shrunken branch and drop the already loaded older pages.
 */
export function appendLocalUserMessage(
  state: ConversationState,
  text: string,
  now: number = Date.now(),
  images: ImageContent[] = [],
): ConversationState {
  const item: UserItem = {
    kind: "user",
    id: localUserMessageId(text, now),
    timestamp: now,
    text,
    images,
    pending: true,
  };
  return { ...state, items: [...state.items, item] };
}

/** Remove one pending echo again (the send failed, so the draft stays in the composer). */
export function removeLocalUserMessage(state: ConversationState, id: string): ConversationState {
  const index = state.items.findIndex((item) => item.id === id && item.kind === "user" && item.pending === true);
  if (index === -1) return state;
  return { ...state, items: [...state.items.slice(0, index), ...state.items.slice(index + 1)] };
}

/**
 * Drop every pending echo. Used when a session's stream is (re)opened (session
 * switch): the fresh snapshot / replayed events then carry the real messages, so
 * an echo can never linger in a cached conversation.
 */
export function dropPendingLocalMessages(state: ConversationState): ConversationState {
  if (!state.items.some((item) => item.kind === "user" && item.pending === true)) return state;
  return { ...state, items: state.items.filter((item) => item.kind !== "user" || item.pending !== true) };
}

/** Index of the earliest pending echo with this text, or -1. */
function pendingEchoIndex(items: ConversationItem[], text: string): number {
  return items.findIndex((item) => item.kind === "user" && item.pending === true && item.text === text);
}

/**
 * Index where a NEW server item belongs: before the pending local echoes, which
 * are local-only previews of messages pi has not reported back yet and therefore
 * stay at the very tail of the list.
 *
 * This is what keeps a steered message in pi's order. On a busy session pi
 * only appends the steered user message when the in-flight assistant message
 * ends, so the server items that arrive while the echo is pending (that
 * assistant message, plus the tool cards of its tool calls) belong BEFORE the
 * user message in the branch. Appending them after the echo and then replacing
 * the echo in place would render user-then-assistant, the opposite of the
 * branch order.
 */
function serverItemInsertIndex(items: ConversationItem[]): number {
  const echoIndex = items.findIndex((item) => item.kind === "user" && item.pending === true);
  return echoIndex === -1 ? items.length : echoIndex;
}

/** Append server items at the tail, or just before the pending echoes when any are pending. */
function appendServerItems(items: ConversationItem[], additions: ConversationItem[]): ConversationItem[] {
  if (additions.length === 0) return items;
  const index = serverItemInsertIndex(items);
  if (index === items.length) return [...items, ...additions];
  return [...items.slice(0, index), ...additions, ...items.slice(index)];
}

/** Upsert a server item, inserting new ids before the pending echoes (see above). */
function upsertServerItem(items: ConversationItem[], incoming: ConversationItem): ConversationItem[] {
  const index = items.findIndex((item) => item.id === incoming.id);
  if (index === -1) return appendServerItems(items, [incoming]);
  const next = items.slice();
  next[index] = mergeConversationItem(items[index], incoming);
  return next;
}

/** User texts of `items`, split into real messages and pending local echoes. */
function countUserTexts(items: ConversationItem[], pending: boolean): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== "user" || (item.pending === true) !== pending) continue;
    counts.set(item.text, (counts.get(item.text) ?? 0) + 1);
  }
  return counts;
}

/**
 * Pending echoes a fresh snapshot does not account for, oldest first. Only real
 * user messages that are NEW compared to the cached state retire an echo: a
 * snapshot that merely still contains an older message with the same text must
 * not swallow a new one.
 */
function remainingPendingEchoes(cached: ConversationItem[], fresh: ConversationItem[]): ConversationItem[] {
  const pending = cached.filter((item): item is UserItem => item.kind === "user" && item.pending === true);
  if (pending.length === 0) return [];
  const cachedReal = countUserTexts(cached, false);
  const budget = new Map<string, number>();
  for (const [text, count] of countUserTexts(fresh, false)) {
    const gained = count - (cachedReal.get(text) ?? 0);
    if (gained > 0) budget.set(text, gained);
  }
  const kept: ConversationItem[] = [];
  for (const echo of pending) {
    const remaining = budget.get(echo.text) ?? 0;
    if (remaining > 0) {
      budget.set(echo.text, remaining - 1);
      continue;
    }
    kept.push(echo);
  }
  return kept;
}

/**
 * Identity-preserving merge of a fresh snapshot into cached conversation state.
 *
 * Snapshots now carry only the last ~10 entries, so replacing the cached state
 * wholesale would throw away older pages the user already loaded. When the
 * snapshot's tail overlaps the cached items, the older cached items (before the
 * overlap) are kept and the tail is merged by item id, reusing cached item
 * objects whose content is unchanged so `React.memo` stays effective.
 *
 * Continuity cannot be proven when the branch shrank (compaction/fork), the
 * snapshot is older than the cache, or the tail no longer overlaps any cached
 * item: then the cache is dropped and the conversation is rebuilt from the
 * snapshot (better to reload than to render the wrong history).
 *
 * An item that keeps its id but differs from the cached item is replaced by the
 * fresh item, so a branch switch cannot carry over stale tool results. The one
 * exception is an *orphan* tool card (`args === undefined`, produced when the
 * tail window starts at its `toolResult`): it is merged with
 * `mergeConversationItem` so the complete cached card keeps its `args`.
 */
export function reconcileSnapshot(state: ConversationState | null, snapshot: SessionSnapshot): ConversationState {
  const fresh = conversationFromSnapshot(snapshot);
  if (!state || !state.sessionId || state.sessionId !== fresh.sessionId) return fresh;
  if (fresh.entryCount < state.entryCount) return fresh;
  if (fresh.seq < state.seq) return fresh;
  if (fresh.entryCount === 0 || fresh.items.length === 0) return fresh;

  const anchorIndex = state.items.findIndex((item) => item.id === fresh.items[0].id);
  if (anchorIndex === -1) return fresh;

  const cachedById = new Map<string, ConversationItem>();
  for (const item of state.items) {
    if (!cachedById.has(item.id)) cachedById.set(item.id, item);
  }
  const items = state.items.slice(0, anchorIndex);
  for (const item of fresh.items) {
    const cached = cachedById.get(item.id);
    if (!cached) {
      items.push(item);
      continue;
    }
    // Same id: keep the cached object when nothing changed, otherwise the fresh
    // item wins — merging unconditionally would keep a stale `status`/`resultText`
    // when the branch moved back to before the cached `toolResult`. A snapshot
    // window can start in the middle of a tool call (its `toolCall` sits outside
    // the window), which yields an orphan card with no `args`; only that case is
    // merged, so the cached card keeps its args while status/result come from the
    // snapshot.
    items.push(
      sameConversationItem(cached, item)
        ? cached
        : item.kind === "tool" && item.args === undefined
          ? mergeConversationItem(cached, item)
          : item,
    );
  }
  // Pending local echoes live at the tail of the cached items and are never in a
  // snapshot: carry the ones the snapshot still does not contain.
  const echoes = remainingPendingEchoes(state.items, fresh.items);
  return {
    ...fresh,
    items: echoes.length > 0 ? [...items, ...echoes] : items,
    // Older pages loaded before the snapshot window remain the pagination baseline.
    ...(anchorIndex > 0 ? { hasMoreOlder: state.hasMoreOlder, olderCursor: state.olderCursor } : {}),
  };
}

/** Structural equality used only to decide whether a cached item object can be reused. */
function sameConversationItem(a: ConversationItem, b: ConversationItem): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * Prepend older-page items before existing tail items. Duplicates are merged by
 * id into the earlier (older) position; tail items that are not duplicated
 * keep their object identity for React.memo.
 */
export function prependOlderItems(older: ConversationItem[], existing: ConversationItem[]): ConversationItem[] {
  if (older.length === 0) return existing;

  const olderIndexById = new Map<string, number>();
  const mergedOlder: ConversationItem[] = [];
  for (const item of older) {
    const index = olderIndexById.get(item.id);
    if (index === undefined) {
      olderIndexById.set(item.id, mergedOlder.length);
      mergedOlder.push(item);
    } else {
      mergedOlder[index] = mergeConversationItem(mergedOlder[index], item);
    }
  }

  const existingById = new Map<string, ConversationItem>();
  for (const item of existing) {
    if (!existingById.has(item.id)) existingById.set(item.id, item);
  }

  const mergedIds = new Set(mergedOlder.map((item) => item.id));
  const result: ConversationItem[] = mergedOlder.map((item) => {
    const later = existingById.get(item.id);
    return later ? mergeConversationItem(item, later) : item;
  });
  for (const item of existing) {
    if (!mergedIds.has(item.id)) result.push(item);
  }
  return result;
}

/**
 * Apply an older entries page: prepend its items (merging boundary duplicates)
 * and advance the pagination metadata while preserving all other state fields.
 */
export function applyOlderPage(state: ConversationState, page: SessionEntriesPage): ConversationState {
  if (!isRecord(page)) return state;
  if (page.sessionId !== state.sessionId) return state;

  const pageEntries = Array.isArray(page.entries) ? page.entries : [];
  const startIndex =
    typeof page.startIndex === "number" && Number.isFinite(page.startIndex) && page.startIndex > 0
      ? Math.floor(page.startIndex)
      : 0;
  const olderItems = pageEntries.length > 0 ? entriesToItems(pageEntries, startIndex) : [];
  const items = olderItems.length > 0 ? prependOlderItems(olderItems, state.items) : state.items;
  const hasMoreOlder = page.hasMore === true;
  const olderCursor = hasMoreOlder ? (typeof page.before === "string" && page.before ? page.before : null) : null;
  const entryCount =
    typeof page.entryCount === "number" && Number.isFinite(page.entryCount) ? page.entryCount : state.entryCount;

  if (
    items === state.items &&
    hasMoreOlder === state.hasMoreOlder &&
    olderCursor === state.olderCursor &&
    entryCount === state.entryCount
  ) {
    return state;
  }
  return { ...state, items, hasMoreOlder, olderCursor, entryCount };
}

/** Combined streaming text/thinking for a draft (base from snapshot + deltas). */
export function streamDraftText(draft: StreamDraft): { text: string; thinking: string } {
  const indices = Object.keys(draft.segments)
    .map((key) => Number(key))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  let text = draft.baseText;
  let thinking = draft.baseThinking;
  for (const index of indices) {
    const segment = draft.segments[String(index)];
    if (!segment) continue;
    if (segment.kind === "thinking") thinking += segment.text;
    else text += segment.text;
  }
  return { text, thinking };
}

function ensureDraft(draft: StreamDraft | null, messageTs: number | null): StreamDraft {
  if (draft) {
    if (messageTs === null || draft.messageTs === null || draft.messageTs === messageTs) {
      if (draft.messageTs === null && messageTs !== null) return { ...draft, messageTs };
      return draft;
    }
  }
  return { messageTs, baseText: "", baseThinking: "", segments: {} };
}

function applyDelta(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const delta = typeof event.delta === "string" ? event.delta : "";
  const messageTs = typeof event.messageTs === "number" && Number.isFinite(event.messageTs) ? event.messageTs : null;
  if (!delta) {
    if (!state.streaming) return { ...state, seq };
    return { ...state, seq, streaming: ensureDraft(state.streaming, messageTs) };
  }
  const kind = event.kind === "thinking" ? "thinking" : "text";
  const contentIndex = typeof event.contentIndex === "number" && Number.isFinite(event.contentIndex) ? event.contentIndex : 0;
  const draft = ensureDraft(state.streaming, messageTs);
  const key = String(contentIndex);
  const existing = draft.segments[key];
  const segment: StreamSegment =
    existing && existing.kind === kind ? { kind, text: existing.text + delta } : { kind, text: delta };
  return { ...state, seq, streaming: { ...draft, segments: { ...draft.segments, [key]: segment } } };
}

function applyStateEvent(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const next: ConversationState = { ...state, seq };
  if (event.state === "busy" || event.state === "idle") next.state = event.state;
  if ("compaction" in event) next.compaction = normalizeCompaction(event.compaction);
  if ("model" in event) next.model = (event.model as ModelRef | null) ?? null;
  if ("thinkingLevel" in event) next.thinkingLevel = typeof event.thinkingLevel === "string" ? event.thinkingLevel : null;
  if ("contextUsage" in event) next.contextUsage = (event.contextUsage as ConversationState["contextUsage"]) ?? null;
  if (typeof event.title === "string" && event.title) next.title = event.title;
  if ("sessionFile" in event) next.sessionFile = typeof event.sessionFile === "string" ? event.sessionFile : null;
  if (next.state === "idle") next.streaming = null;
  return next;
}

function applyQueueEvent(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  // The event always carries the WHOLE queue (same contract as pi's queue_update).
  return { ...state, seq, queue: normalizeQueue(event) };
}

function applyMessageEndEvent(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const message = event.message;
  if (!isRecord(message)) return { ...state, seq };
  // 方案 A also caps live frames: the marker sits on the event next to `message`.
  const incoming = messageToItems(message, entryTruncation(event));
  let items = state.items;
  let usage = state.usage;
  if (incoming.length > 0) {
    // A pending local echo of the same user message (appendLocalUserMessage) is
    // replaced IN PLACE by the real item: the real entry has its own id, so
    // without this the message would render twice (echo at the tail + real entry).
    // In place is the branch position too: pending echoes always stay at the tail
    // (server items are inserted before them, see serverItemInsertIndex), so a
    // steered message that pi appended after the in-flight assistant message lands
    // behind that assistant message instead of jumping in front of it.
    const echoIndex =
      message.role === "user" && incoming[0].kind === "user" ? pendingEchoIndex(state.items, incoming[0].text) : -1;
    if (echoIndex !== -1) {
      const real = incoming[0];
      const next: ConversationItem[] = [];
      for (let index = 0; index < state.items.length; index += 1) {
        const item = state.items[index];
        if (index === echoIndex) {
          next.push(real);
          continue;
        }
        // A snapshot may already carry this very message: keep a single copy.
        if (item.id === real.id) continue;
        next.push(item);
      }
      items = next;
    } else {
      const existingIds = new Set(state.items.map((item) => item.id));
      const incomingIds = new Set(incoming.map((item) => item.id));
      const assistant = incoming.find((item) => item.kind === "assistant");
      const assistantIsNew = Boolean(assistant) && !existingIds.has(assistant!.id);
      if (assistantIsNew) {
        // Live assistant message that is not in the snapshot entries yet: place it
        // (and its tool cards, which may have arrived earlier via tool_start) at
        // the tail in message order, merging any state already on the tool card,
        // but BEFORE any still-pending local echo (a steered message is appended
        // by pi only after this assistant message, see serverItemInsertIndex).
        const existingById = new Map(state.items.map((item) => [item.id, item]));
        const rest = state.items.filter((item) => !incomingIds.has(item.id));
        const additions: ConversationItem[] = [];
        for (const item of incoming) {
          const existing = existingById.get(item.id);
          additions.push(existing ? mergeConversationItem(existing, item) : item);
        }
        items = appendServerItems(rest, additions);
      } else {
        for (const item of incoming) items = upsertServerItem(items, item);
      }
      const hasNewAssistant = incoming.some((item) => item.kind === "assistant" && !existingIds.has(item.id));
      if (hasNewAssistant) {
        const deltaUsage = messageUsageSummary(message);
        if (deltaUsage) usage = addUsage(state.usage, deltaUsage);
      }
    }
  }
  let streaming = state.streaming;
  if (message.role === "assistant" && streaming) {
    const messageTs = typeof message.timestamp === "number" && Number.isFinite(message.timestamp) ? message.timestamp : null;
    if (streaming.messageTs === null || messageTs === null || messageTs >= streaming.messageTs) streaming = null;
  }
  return { ...state, seq, items, usage, streaming };
}

function applyToolStart(state: ConversationState, event: Record<string, unknown>, seq: number, now: number): ConversationState {
  const toolCallId = typeof event.toolCallId === "string" && event.toolCallId ? event.toolCallId : "";
  if (!toolCallId) return { ...state, seq };
  const toolName = typeof event.toolName === "string" ? event.toolName : "";
  const args = event.args;
  const id = toolItemId(toolCallId);
  const index = state.items.findIndex((item) => item.id === id);
  if (index === -1) {
    const item: ToolItem = {
      kind: "tool",
      id,
      toolCallId,
      toolName: toolName || "tool",
      args: args ?? {},
      status: "running",
      startedAt: now,
      endedAt: null,
    };
    return { ...state, seq, items: appendServerItems(state.items, [item]) };
  }
  const existing = state.items[index];
  if (existing.kind !== "tool") return { ...state, seq };
  const next = state.items.slice();
  next[index] = {
    ...existing,
    toolName: toolName || existing.toolName,
    args: args !== undefined ? args : existing.args,
    status: "running",
    startedAt: typeof existing.startedAt === "number" ? existing.startedAt : now,
    endedAt: existing.endedAt ?? null,
  };
  return { ...state, seq, items: next };
}

function summarizePartial(partial: unknown): string {
  if (partial === null || partial === undefined) return "";
  let text: string;
  if (typeof partial === "string") {
    text = partial;
  } else if (isRecord(partial) && typeof partial.text === "string") {
    text = partial.text;
  } else if (isRecord(partial) && typeof partial.output === "string") {
    text = partial.output;
  } else {
    try {
      text = JSON.stringify(partial) ?? String(partial);
    } catch {
      text = String(partial);
    }
  }
  return truncate(text, MAX_PARTIAL_CHARS);
}

function applyToolUpdate(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const toolCallId = typeof event.toolCallId === "string" && event.toolCallId ? event.toolCallId : "";
  if (!toolCallId) return { ...state, seq };
  const partial = summarizePartial(event.partial);
  const toolName = typeof event.toolName === "string" && event.toolName ? event.toolName : "";
  const id = toolItemId(toolCallId);
  const index = state.items.findIndex((item) => item.id === id);
  if (index === -1) {
    const item: ToolItem = {
      kind: "tool",
      id,
      toolCallId,
      toolName: toolName || "tool",
      args: {},
      status: "running",
      partial: partial || undefined,
      startedAt: null,
    };
    return { ...state, seq, items: appendServerItems(state.items, [item]) };
  }
  const existing = state.items[index];
  if (existing.kind !== "tool") return { ...state, seq };
  const next = state.items.slice();
  next[index] = {
    ...existing,
    toolName: toolName || existing.toolName,
    partial: partial || existing.partial,
    status: existing.status === "pending" ? "running" : existing.status,
  };
  return { ...state, seq, items: next };
}

function applyToolEnd(state: ConversationState, event: Record<string, unknown>, seq: number, now: number): ConversationState {
  const toolCallId = typeof event.toolCallId === "string" && event.toolCallId ? event.toolCallId : "";
  if (!toolCallId) return { ...state, seq };
  const isError = event.isError === true;
  const toolName = typeof event.toolName === "string" && event.toolName ? event.toolName : "";
  const givenDuration =
    typeof event.durationMs === "number" && Number.isFinite(event.durationMs) ? Math.max(0, event.durationMs) : null;
  const id = toolItemId(toolCallId);
  const index = state.items.findIndex((item) => item.id === id);
  if (index === -1) {
    const item: ToolItem = {
      kind: "tool",
      id,
      toolCallId,
      toolName: toolName || "tool",
      args: {},
      status: isError ? "error" : "ok",
      isError,
      durationMs: givenDuration,
      endedAt: now,
    };
    return { ...state, seq, items: appendServerItems(state.items, [item]) };
  }
  const existing = state.items[index];
  if (existing.kind !== "tool") return { ...state, seq };
  const computedDuration =
    givenDuration ??
    (typeof existing.startedAt === "number" ? Math.max(0, now - existing.startedAt) : existing.durationMs ?? null);
  const next = state.items.slice();
  next[index] = {
    ...existing,
    toolName: toolName || existing.toolName,
    status: isError ? "error" : "ok",
    isError,
    durationMs: computedDuration,
    endedAt: now,
  };
  return { ...state, seq, items: next };
}

/**
 * Apply one `{seq, event}` SSE envelope. Envelopes with `seq <= state.seq`
 * are ignored (already reflected in the snapshot).
 */
export function applyEvent(state: ConversationState, envelope: EventEnvelope, now: number = Date.now()): ConversationState {
  if (!isRecord(envelope)) return state;
  const rawSeq = (envelope as { seq?: unknown }).seq;
  if (typeof rawSeq === "number" && Number.isFinite(rawSeq) && rawSeq <= state.seq) return state;
  const seq = typeof rawSeq === "number" && Number.isFinite(rawSeq) ? rawSeq : state.seq;
  const rawEvent = (envelope as { event?: unknown }).event;
  if (!isRecord(rawEvent)) return seq === state.seq ? state : { ...state, seq };
  const type = typeof rawEvent.type === "string" ? rawEvent.type : "";
  switch (type) {
    case "state":
      return applyStateEvent(state, rawEvent, seq);
    case "message_delta":
      return applyDelta(state, rawEvent, seq);
    case "message_end":
      return applyMessageEndEvent(state, rawEvent, seq);
    case "tool_start":
      return applyToolStart(state, rawEvent, seq, now);
    case "tool_update":
      return applyToolUpdate(state, rawEvent, seq);
    case "tool_end":
      return applyToolEnd(state, rawEvent, seq, now);
    case "queue":
      return applyQueueEvent(state, rawEvent, seq);
    default:
      // Unknown event types are ignored (forward compatibility), seq advances.
      return seq === state.seq ? state : { ...state, seq };
  }
}

/** Apply an SSE `session` frame (SessionSummary) to a live conversation. */
export function applySessionSummary(state: ConversationState, summary: SessionSummary): ConversationState {
  if (!isRecord(summary)) return state;
  const summaryId = typeof summary.id === "string" ? summary.id : "";
  if (summaryId && state.sessionId && summaryId !== state.sessionId) return state;
  const next: ConversationState = { ...state };
  if (summary.state === "busy" || summary.state === "idle") next.state = summary.state;
  if ("compaction" in summary) next.compaction = normalizeCompaction(summary.compaction);
  if (summary.source === "live" || summary.source === "starting") next.source = summary.source;
  if ("owner" in summary) next.owner = summary.owner ?? null;
  if (typeof summary.live === "boolean") next.live = summary.live;
  if (typeof summary.title === "string" && summary.title) next.title = summary.title;
  if (typeof summary.cwd === "string" && summary.cwd) next.cwd = summary.cwd;
  if ("sessionFile" in summary) next.sessionFile = summary.sessionFile ?? null;
  if ("model" in summary) next.model = summary.model ?? null;
  if ("thinkingLevel" in summary) next.thinkingLevel = summary.thinkingLevel ?? null;
  if ("contextUsage" in summary) next.contextUsage = summary.contextUsage ?? null;
  if (next.state === "idle") next.streaming = null;
  return next;
}

/** Merge a model list (snapshot.models may be empty; `get_models` fills it). */
export function setConversationModels(state: ConversationState, models: ModelRef[]): ConversationState {
  const seen = new Set<string>();
  const clean: ModelRef[] = [];
  for (const model of Array.isArray(models) ? models : []) {
    if (!isRecord(model) || typeof model.provider !== "string" || typeof model.id !== "string") continue;
    const key = `${model.provider}\u0000${model.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    clean.push({ provider: model.provider, id: model.id });
  }
  if (clean.length === 0) return state;
  return { ...state, models: clean };
}
