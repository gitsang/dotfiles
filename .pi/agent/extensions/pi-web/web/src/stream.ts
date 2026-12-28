/**
 * Pure conversation reducer: SessionSnapshot + SSE `{seq, event}` envelopes ->
 * ConversationState. Handles streaming text/thinking drafts, `message_end`
 * reconciliation, tool lifecycle, state updates and bridged UI prompts.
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
  ConversationState,
  EditorTextMode,
  EventEnvelope,
  ModelRef,
  SessionSnapshot,
  SessionSummary,
  StreamDraft,
  StreamSegment,
  ToolItem,
  UiPromptRequest,
  UiSurfaces,
  UiWidget,
  WidgetPlacement,
} from "./types.ts";

const DEFAULT_UI_PROMPT_TIMEOUT_MS = 300_000;
const MAX_PARTIAL_CHARS = 4000;

function normalizePrompt(raw: Record<string, unknown>): UiPromptRequest | null {
  const requestId = typeof raw.requestId === "string" && raw.requestId ? raw.requestId : "";
  if (!requestId) return null;
  const kind =
    raw.kind === "confirm" || raw.kind === "select" || raw.kind === "input" || raw.kind === "editor" ? raw.kind : "input";
  const options = Array.isArray(raw.options)
    ? raw.options.filter((option): option is string => typeof option === "string")
    : undefined;
  return {
    requestId,
    kind,
    title: typeof raw.title === "string" ? raw.title : "",
    message: typeof raw.message === "string" ? raw.message : undefined,
    options,
    placeholder: typeof raw.placeholder === "string" ? raw.placeholder : undefined,
    prefill: typeof raw.prefill === "string" ? raw.prefill : undefined,
    timeoutMs:
      typeof raw.timeoutMs === "number" && Number.isFinite(raw.timeoutMs) && raw.timeoutMs > 0
        ? raw.timeoutMs
        : DEFAULT_UI_PROMPT_TIMEOUT_MS,
  };
}

/** Empty UI surfaces (history/offline snapshots, older daemons, missing `ui`). */
export function emptyUiSurfaces(): UiSurfaces {
  return { statuses: {}, widgets: [], header: null, footer: null, windowTitle: null };
}

function normalizeLines(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const lines = raw.filter((line): line is string => typeof line === "string");
  return lines.length > 0 ? lines : null;
}

function normalizePlacement(raw: unknown, fallback: WidgetPlacement): WidgetPlacement {
  if (raw === "aboveEditor" || raw === "belowEditor") return raw;
  return fallback;
}

/** Insert or replace a widget by key, preserving the first-set position. */
function upsertWidget(widgets: UiWidget[], widget: UiWidget): UiWidget[] {
  const index = widgets.findIndex((entry) => entry.key === widget.key);
  if (index === -1) return [...widgets, widget];
  const next = widgets.slice();
  next[index] = widget;
  return next;
}

/** Defensively normalize `snapshot.ui` (absent/malformed -> empty defaults). */
export function normalizeUiSurfaces(raw: unknown): UiSurfaces {
  if (!isRecord(raw)) return emptyUiSurfaces();
  const statuses: Record<string, string> = {};
  if (isRecord(raw.statuses)) {
    for (const [key, value] of Object.entries(raw.statuses)) {
      if (!key || typeof value !== "string") continue;
      statuses[key] = value;
    }
  }
  let widgets: UiWidget[] = [];
  if (Array.isArray(raw.widgets)) {
    for (const entry of raw.widgets) {
      if (!isRecord(entry)) continue;
      const key = typeof entry.key === "string" ? entry.key : "";
      const lines = normalizeLines(entry.lines);
      if (!key || !lines) continue;
      widgets = upsertWidget(widgets, {
        key,
        placement: normalizePlacement(entry.placement, "aboveEditor"),
        lines,
      });
    }
  }
  const rawTitle = raw.windowTitle;
  return {
    statuses,
    widgets,
    header: normalizeLines(raw.header),
    footer: normalizeLines(raw.footer),
    windowTitle: typeof rawTitle === "string" && rawTitle.trim() ? rawTitle : null,
  };
}

/** Build reducer state from a fresh `snapshot` SSE frame (connect / reconnect). */
export function conversationFromSnapshot(snapshot: SessionSnapshot): ConversationState {
  const entries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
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
  const pendingUiPrompts = Array.isArray(snapshot.pendingUiPrompts)
    ? snapshot.pendingUiPrompts
        .map((prompt) => normalizePrompt(prompt as unknown as Record<string, unknown>))
        .filter((prompt): prompt is UiPromptRequest => prompt !== null)
    : [];
  return {
    sessionId: typeof snapshot.id === "string" ? snapshot.id : "",
    seq: typeof snapshot.seq === "number" && Number.isFinite(snapshot.seq) ? snapshot.seq : 0,
    source: snapshot.source ?? "history",
    owner: snapshot.owner ?? null,
    live: snapshot.live === true,
    state: snapshot.state ?? "offline",
    title: typeof snapshot.title === "string" ? snapshot.title : "",
    cwd: typeof snapshot.cwd === "string" ? snapshot.cwd : "",
    sessionFile: snapshot.sessionFile ?? null,
    model: snapshot.model ?? null,
    thinkingLevel: snapshot.thinkingLevel ?? null,
    contextUsage: snapshot.contextUsage ?? null,
    models: Array.isArray(snapshot.models) ? snapshot.models : [],
    items: entriesToItems(entries),
    streaming,
    pendingUiPrompts,
    usage: summarizeUsage(entries),
    ui: normalizeUiSurfaces(snapshot.ui),
  };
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

function applyUiPrompt(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const prompt = normalizePrompt(event);
  if (!prompt) return { ...state, seq };
  if (state.pendingUiPrompts.some((entry) => entry.requestId === prompt.requestId)) return { ...state, seq };
  return { ...state, seq, pendingUiPrompts: [...state.pendingUiPrompts, prompt] };
}

function applyUiPromptSettled(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const requestId = typeof event.requestId === "string" ? event.requestId : "";
  if (!requestId) return { ...state, seq };
  const pending = state.pendingUiPrompts.filter((entry) => entry.requestId !== requestId);
  if (pending.length === state.pendingUiPrompts.length) return { ...state, seq };
  return { ...state, seq, pendingUiPrompts: pending };
}

/** `ctx.ui.setStatus(key, text|null)`: set/clear, preserving insertion order. */
function applyStatusEvent(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const key = typeof event.key === "string" ? event.key : "";
  if (!key) return { ...state, seq };
  const statuses = { ...state.ui.statuses };
  if (typeof event.text === "string") {
    statuses[key] = event.text;
  } else if (key in statuses) {
    delete statuses[key];
  } else {
    return { ...state, seq };
  }
  return { ...state, seq, ui: { ...state.ui, statuses } };
}

/** `ctx.ui.setWidget(key, lines|null, {placement})`: upsert by key; `null` clears. */
function applyWidgetEvent(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const key = typeof event.key === "string" ? event.key : "";
  if (!key) return { ...state, seq };
  const lines = normalizeLines(event.lines);
  if (!lines) {
    const widgets = state.ui.widgets.filter((entry) => entry.key !== key);
    if (widgets.length === state.ui.widgets.length) return { ...state, seq };
    return { ...state, seq, ui: { ...state.ui, widgets } };
  }
  const existing = state.ui.widgets.find((entry) => entry.key === key);
  const placement = normalizePlacement(event.placement, existing?.placement ?? "aboveEditor");
  const widgets = upsertWidget(state.ui.widgets, { key, placement, lines });
  return { ...state, seq, ui: { ...state.ui, widgets } };
}

/** `ctx.ui.setHeader` / `ctx.ui.setFooter`: replace lines or clear with `null`. */
function applyLinesEvent(
  state: ConversationState,
  event: Record<string, unknown>,
  seq: number,
  field: "header" | "footer",
): ConversationState {
  const lines = normalizeLines(event.lines);
  if (lines === null && state.ui[field] === null) return { ...state, seq };
  const ui = field === "header" ? { ...state.ui, header: lines } : { ...state.ui, footer: lines };
  return { ...state, seq, ui };
}

/** `ctx.ui.setTitle`: replace/clear the browser document title for this session. */
function applyWindowTitleEvent(state: ConversationState, event: Record<string, unknown>, seq: number): ConversationState {
  const raw = event.title;
  const title = typeof raw === "string" && raw.trim() ? raw : null;
  if (title === state.ui.windowTitle) return { ...state, seq };
  return { ...state, seq, ui: { ...state.ui, windowTitle: title } };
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
    case "ui_prompt":
      return applyUiPrompt(state, rawEvent, seq);
    case "ui_prompt_settled":
      return applyUiPromptSettled(state, rawEvent, seq);
    case "notice":
    case "editor_text":
      // Transient side effects (notice stack, composer injection) are handled
      // by App from the same envelope; the reducer only advances the watermark.
      return seq === state.seq ? state : { ...state, seq };
    case "status":
      return applyStatusEvent(state, rawEvent, seq);
    case "widget":
      return applyWidgetEvent(state, rawEvent, seq);
    case "header":
      return applyLinesEvent(state, rawEvent, seq, "header");
    case "footer":
      return applyLinesEvent(state, rawEvent, seq, "footer");
    case "window_title":
      return applyWindowTitleEvent(state, rawEvent, seq);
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
    next.pendingUiPrompts = [];
    // Offline == history: no live extension, so plugin surfaces are gone.
    next.ui = emptyUiSurfaces();
  }
  return next;
}

/**
 * Apply an `editor_text` event to the current composer draft (`set` replaces,
 * `append` appends at the end — `ctx.ui.setEditorText` / `pasteToEditor`).
 */
export function applyEditorText(current: string, evt: { text: string; mode: EditorTextMode }): string {
  const text = typeof evt?.text === "string" ? evt.text : "";
  if (evt?.mode === "append") return `${typeof current === "string" ? current : ""}${text}`;
  return text;
}

/** First pending bridged dialog (dialogs are answered one at a time). */
export function pendingPrompt(state: ConversationState | null | undefined): UiPromptRequest | null {
  if (!state || state.pendingUiPrompts.length === 0) return null;
  return state.pendingUiPrompts[0];
}

/** Optimistically drop a prompt after its `ui_prompt_result` command succeeded. */
export function removePendingPrompt(state: ConversationState, requestId: string): ConversationState {
  const pending = state.pendingUiPrompts.filter((entry) => entry.requestId !== requestId);
  if (pending.length === state.pendingUiPrompts.length) return state;
  return { ...state, pendingUiPrompts: pending };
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
