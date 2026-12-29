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
  mergeConversationItem,
  messageToItems,
  messageUsageSummary,
  summarizeUsage,
  toolItemId,
  upsertConversationItem,
} from "./entries.ts";
import { isRecord, truncate } from "./format.ts";
import type {
  CompactionInfo,
  ConversationItem,
  ConversationState,
  EventEnvelope,
  ModelRef,
  SessionEntriesPage,
  SessionSnapshot,
  SessionSummary,
  StreamDraft,
  StreamSegment,
  ToolItem,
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
    source: snapshot.source ?? "history",
    owner: snapshot.owner ?? null,
    live: snapshot.live === true,
    state: snapshot.state ?? "offline",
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
    usage: snapshot.usage ?? summarizeUsage(entries),
    hasMoreOlder: snapshot.entriesTruncated === true,
    olderCursor: typeof snapshot.entriesBefore === "string" && snapshot.entriesBefore ? snapshot.entriesBefore : null,
    entryCount:
      typeof snapshot.entryCount === "number" && Number.isFinite(snapshot.entryCount)
        ? snapshot.entryCount
        : entries.length,
  };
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
  if (event.state === "busy" || event.state === "idle" || event.state === "offline") next.state = event.state;
  if ("compaction" in event) next.compaction = normalizeCompaction(event.compaction);
  if ("model" in event) next.model = (event.model as ModelRef | null) ?? null;
  if ("thinkingLevel" in event) next.thinkingLevel = typeof event.thinkingLevel === "string" ? event.thinkingLevel : null;
  if ("contextUsage" in event) next.contextUsage = (event.contextUsage as ConversationState["contextUsage"]) ?? null;
  if (typeof event.title === "string" && event.title) next.title = event.title;
  if ("sessionFile" in event) next.sessionFile = typeof event.sessionFile === "string" ? event.sessionFile : null;
  if (next.state === "idle" || next.state === "offline") next.streaming = null;
  return next;
}

function applyMessageEndEvent(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const message = event.message;
  if (!isRecord(message)) return { ...state, seq };
  const incoming = messageToItems(message);
  let items = state.items;
  let usage = state.usage;
  if (incoming.length > 0) {
    const existingIds = new Set(state.items.map((item) => item.id));
    const incomingIds = new Set(incoming.map((item) => item.id));
    const assistant = incoming.find((item) => item.kind === "assistant");
    const assistantIsNew = Boolean(assistant) && !existingIds.has(assistant!.id);
    if (assistantIsNew) {
      // Live assistant message that is not in the snapshot entries yet: place it
      // (and its tool cards, which may have arrived earlier via tool_start) at
      // the tail in message order, merging any state already on the tool card.
      const existingById = new Map(state.items.map((item) => [item.id, item]));
      const next = state.items.filter((item) => !incomingIds.has(item.id));
      for (const item of incoming) {
        const existing = existingById.get(item.id);
        next.push(existing ? mergeConversationItem(existing, item) : item);
      }
      items = next;
    } else {
      for (const item of incoming) items = upsertConversationItem(items, item);
    }
    const hasNewAssistant = incoming.some((item) => item.kind === "assistant" && !existingIds.has(item.id));
    if (hasNewAssistant) {
      const deltaUsage = messageUsageSummary(message);
      if (deltaUsage) usage = addUsage(state.usage, deltaUsage);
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
    return { ...state, seq, items: [...state.items, item] };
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
    return { ...state, seq, items: [...state.items, item] };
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
    return { ...state, seq, items: [...state.items, item] };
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
    default:
      // Unknown event types are ignored (forward compatibility), seq advances.
      return seq === state.seq ? state : { ...state, seq };
  }
}

/** Apply an SSE `session` frame (SessionSummary) when a session closes/stops. */
export function applySessionSummary(state: ConversationState, summary: SessionSummary): ConversationState {
  if (!isRecord(summary)) return state;
  const summaryId = typeof summary.id === "string" ? summary.id : "";
  if (summaryId && state.sessionId && summaryId !== state.sessionId) return state;
  const next: ConversationState = { ...state };
  if (summary.state === "busy" || summary.state === "idle" || summary.state === "offline") next.state = summary.state;
  if ("compaction" in summary) next.compaction = normalizeCompaction(summary.compaction);
  if (summary.source === "live" || summary.source === "daemon" || summary.source === "history") next.source = summary.source;
  if ("owner" in summary) next.owner = summary.owner ?? null;
  if (typeof summary.live === "boolean") next.live = summary.live;
  if (typeof summary.title === "string" && summary.title) next.title = summary.title;
  if (typeof summary.cwd === "string" && summary.cwd) next.cwd = summary.cwd;
  if ("sessionFile" in summary) next.sessionFile = summary.sessionFile ?? null;
  if ("model" in summary) next.model = summary.model ?? null;
  if ("thinkingLevel" in summary) next.thinkingLevel = summary.thinkingLevel ?? null;
  if ("contextUsage" in summary) next.contextUsage = summary.contextUsage ?? null;
  if (next.state === "offline") {
    next.streaming = null;
    next.compaction = null;
  }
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
