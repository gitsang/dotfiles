/**
 * pi-web wire + view types.
 *
 * Wire shapes mirror WEB_PROTOCOL.md (daemon <-> browser, CLI Live only) and
 * PROTOCOL.md (extension events on the wire). Keep this file in sync with
 * those documents.
 */

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

/**
 * `live` = a pi CLI/TUI process bridged through the pi-web extension;
 * `starting` = a launch placeholder while a fresh/imported tmux CLI window
 * connects (no stream, no commands, `GET /api/sessions/:id` 404s).
 */
export type SessionSource = "live" | "starting";
export type SessionState = "busy" | "idle" | "offline";
export type SessionOwner = "cli" | "daemon" | null;
export type DeliverAs = "steer" | "followUp";
export type DeltaKind = "text" | "thinking";
export type ConnectionState = "idle" | "connecting" | "open" | "reconnecting";

export interface ModelRef {
  provider: string;
  id: string;
}

export interface ContextUsage {
  tokens: number | null;
  window: number;
  percent: number | null;
}

export type CompactionReason = "manual" | "threshold" | "overflow";
export interface CompactionInfo {
  reason: CompactionReason;
}

// ---------------------------------------------------------------------------
// REST shapes (WEB_PROTOCOL.md)
// ---------------------------------------------------------------------------

export interface AuthStatus {
  authenticated: boolean;
  passwordRequired: boolean;
}

export interface SessionSummary {
  id: string;
  sessionFile: string | null;
  cwd: string;
  title: string;
  project: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
  source: SessionSource;
  live: boolean;
  state: SessionState;
  compaction?: CompactionInfo | null;
  owner: SessionOwner;
  model: ModelRef | null;
  thinkingLevel: string | null;
  contextUsage: ContextUsage | null;
  pid?: number;
  /** Only on `source: "starting"` placeholders: token the daemon waits for in `hello.launchToken`. */
  launchToken?: string;
  error?: string | null;
}

/** Metadata row of `GET /api/sessions/importable` (never message content). */
export interface ImportableSession {
  id: string;
  sessionFile: string;
  cwd: string;
  title: string;
  messageCount: number;
  createdAt: string;
  updatedAt: string;
  size: number;
  /** Connected to this daemon right now. */
  live: boolean;
  /** The live pi process when `live` is true. */
  pid?: number;
  /** Another pi process holds this session (pi-status / pi-telecom presence). */
  foreign?: { pid: number };
}

/** Result of `POST /api/sessions/import` / `POST /api/sessions/:id/resume-into`. */
export interface LaunchSessionResult {
  /** Nothing had to be launched/switched: the session was already live. */
  already: boolean;
  session: SessionSummary;
}

export interface StreamingSnapshot {
  messageTs: number | null;
  text: string;
  thinking: string;
}

/** Slash command entry from `GET /api/sessions/:id/commands` (`pi.getCommands()`). */
export interface UiCommand {
  name: string;
  description?: string;
  /** `extension` | `prompt` | `skill` | `builtin` (kept open for forward compatibility). */
  source: string;
}

/**
 * Pending steer/follow-up messages pi has queued but not delivered yet.
 *
 * Shape identical to pi's own `queue_update` event (`{steering, followUp}`,
 * whole queue, oldest first). pi does not expose `queue_update` to extensions,
 * so the pi-web extension mirrors the queue and emits these in the same shape:
 * display-only, best effort (see WEB_PROTOCOL.md "Pending queue").
 */
export interface SessionQueue {
  steering: string[];
  followUp: string[];
}

export interface SessionSnapshot {
  id: string;
  source: SessionSource;
  state: SessionState;
  compaction?: CompactionInfo | null;
  model: ModelRef | null;
  thinkingLevel: string | null;
  contextUsage: ContextUsage | null;
  title: string;
  cwd: string;
  sessionFile: string | null;
  live: boolean;
  owner: SessionOwner;
  seq: number;
  entries: unknown[];
  /** True when the snapshot only carries the tail of the active branch. */
  entriesTruncated?: boolean;
  /** Opaque cursor for loading entries immediately older than `entries[0]`. */
  entriesBefore?: string | null;
  /** Absolute active-branch index of `entries[0]` (defaults to 0). */
  entriesStart?: number;
  /** Total number of entries on the active branch. */
  entryCount?: number;
  /** Authoritative full-session usage; falls back to tail-only summarization when absent. */
  usage?: UsageSummary | null;
  /** Pending queue mirror (absent on snapshots from an older extension -> empty). */
  queue?: SessionQueue;
  streaming: StreamingSnapshot | null;
  models: ModelRef[];
}

export interface SessionEntriesPage {
  sessionId: string;
  /** Ascending root->leaf entries immediately older than the requested `before` cursor. */
  entries: unknown[];
  /** Next older cursor, or null when there is nothing older. */
  before: string | null;
  hasMore: boolean;
  startIndex: number;
  entryCount: number;
}

/**
 * Response of `GET /api/sessions/:id/entries/:entryRef/full`: one FULL,
 * untruncated entry, fetched on demand for an entry the server capped
 * (`truncated: true` marker).
 */
export interface SessionEntryFull {
  sessionId: string;
  /** The `entryRef` (or raw entry id) that was requested. */
  entryRef: string;
  /** Full entry exactly as stored on the server (never truncated). */
  entry: unknown;
  /** Serialized UTF-8 size of the whole `entry`. */
  entryBytes: number;
}

export interface CommandResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export interface PromptImage {
  mimeType: string;
  data: string;
}

export interface PromptPayload {
  text: string;
  images?: PromptImage[];
  deliverAs?: DeliverAs;
  expandPromptTemplates?: boolean;
}

// ---------------------------------------------------------------------------
// Live events on the wire (PROTOCOL.md shapes; daemon adds `seq` envelope)
// ---------------------------------------------------------------------------

export interface StateEvent {
  type: "state";
  sessionId?: string;
  state: SessionState;
  compaction?: CompactionInfo | null;
  model?: ModelRef | null;
  thinkingLevel?: string | null;
  contextUsage?: ContextUsage | null;
  title?: string | null;
  sessionFile?: string | null;
}

export interface MessageDeltaEvent {
  type: "message_delta";
  sessionId?: string;
  messageTs: number | null;
  contentIndex: number;
  kind: DeltaKind;
  delta: string;
}

export interface MessageEndEvent {
  type: "message_end";
  sessionId?: string;
  message: unknown;
  /**
   * Truncation marker (方案 A): present only when the server capped this
   * message's text, in which case `message` is only a prefix and the full entry
   * lives at `GET /api/sessions/:id/entries/:entryRef/full`.
   */
  truncated?: true;
  originalBytes?: number;
  keptBytes?: number;
  entryRef?: string;
}

export interface ToolStartEvent {
  type: "tool_start";
  sessionId?: string;
  toolCallId: string;
  toolName: string;
  args?: unknown;
}

export interface ToolUpdateEvent {
  type: "tool_update";
  sessionId?: string;
  toolCallId: string;
  toolName?: string;
  partial?: unknown;
}

export interface ToolEndEvent {
  type: "tool_end";
  sessionId?: string;
  toolCallId: string;
  toolName?: string;
  isError: boolean;
  durationMs?: number;
}

/** Whole pending queue after a change (replaces the previous queue). */
export interface QueueEvent {
  type: "queue";
  sessionId?: string;
  steering: string[];
  followUp: string[];
}

export type SessionEvent =
  | StateEvent
  | MessageDeltaEvent
  | MessageEndEvent
  | ToolStartEvent
  | ToolUpdateEvent
  | ToolEndEvent
  | QueueEvent;

export interface EventEnvelope {
  seq: number;
  event: SessionEvent;
}

// ---------------------------------------------------------------------------
// Message content (docs/message-types.md)
// ---------------------------------------------------------------------------

export interface UsageCost {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  total?: number;
}

export interface Usage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
  reasoning?: number;
  totalTokens?: number;
  cost?: UsageCost;
}

export interface TextContent {
  type: "text";
  text: string;
}

export interface ImageContent {
  type: "image";
  data: string;
  mimeType: string;
}

export interface ThinkingContent {
  type: "thinking";
  thinking: string;
  redacted?: boolean;
}

export interface ToolCallContent {
  type: "toolCall";
  id: string;
  name: string;
  arguments?: Record<string, unknown>;
  namespace?: string;
}

export type ContentBlock = TextContent | ImageContent | ThinkingContent | ToolCallContent;

export interface RawMessage {
  role?: string;
  content?: unknown;
  timestamp?: number;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// Render model (pure output of entries.ts / stream.ts)
// ---------------------------------------------------------------------------

export type AssistantBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string; redacted?: boolean };

export interface UsageSummary {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  costTotal: number;
}

export type ToolStatus = "pending" | "running" | "ok" | "error";

export interface UserItem {
  kind: "user";
  id: string;
  timestamp: number | null;
  text: string;
  images: ImageContent[];
  /**
   * Local optimistic echo: the browser sent this message and the daemon
   * accepted it, but pi has not reported it back via `message_end` yet (R1).
   * Cleared when the real message lands or the stream is reopened.
   */
  pending?: boolean;
}

export interface AssistantItem {
  kind: "assistant";
  id: string;
  timestamp: number | null;
  blocks: AssistantBlock[];
  model: { provider: string; model: string } | null;
  usage: UsageSummary | null;
  stopReason: string | null;
  errorMessage: string | null;
}

/** Marker the server adds to an entry whose text it capped (WEB_PROTOCOL.md). */
export interface ToolTruncation {
  /** UTF-8 bytes of the entry's text fields before truncation. */
  originalBytes: number;
  /** UTF-8 bytes kept in the entry carried by the snapshot/page. */
  keptBytes: number;
  /** Opaque ref for `GET /api/sessions/:id/entries/:entryRef/full`. */
  entryRef: string;
}

export interface ToolItem {
  kind: "tool";
  /** Stable identity: `tool:<toolCallId>`. */
  id: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  status: ToolStatus;
  resultText?: string;
  resultImages?: ImageContent[];
  details?: unknown;
  /** Bounded preview of the latest `tool_update.partial`. */
  partial?: string;
  isError?: boolean;
  startedAt?: number | null;
  endedAt?: number | null;
  durationMs?: number | null;
  timestamp?: number | null;
  /**
   * Present when the server truncated this entry's text (`resultText` is only a
   * prefix). The UI shows a collapsed hint and loads the full output on demand.
   */
  truncated?: ToolTruncation;
}

export interface CustomItem {
  kind: "custom";
  id: string;
  timestamp: number | null;
  customType: string;
  text: string;
  images: ImageContent[];
  /**
   * Present when the server capped this entry's text (`bashExecution` `output`,
   * WEB_PROTOCOL.md "Entry text cap"): `text` is then only a prefix and the UI
   * shows a collapsed hint that loads the full output on demand.
   */
  truncated?: ToolTruncation;
}

export interface CompactionItem {
  kind: "compaction";
  id: string;
  timestamp: number | null;
  summary: string;
  tokensBefore?: number;
}

export type ConversationItem = UserItem | AssistantItem | ToolItem | CustomItem | CompactionItem;

export interface StreamSegment {
  kind: DeltaKind;
  text: string;
}

/** In-progress assistant message assembled from `message_delta` frames. */
export interface StreamDraft {
  messageTs: number | null;
  /** Text/thinking already accumulated in the snapshot when the draft was seeded. */
  baseText: string;
  baseThinking: string;
  /** Deltas received after the snapshot, keyed by `contentIndex`. */
  segments: Record<string, StreamSegment>;
}

export interface ConversationState {
  sessionId: string;
  seq: number;
  source: SessionSource;
  owner: SessionOwner;
  live: boolean;
  state: SessionState;
  compaction: CompactionInfo | null;
  title: string;
  cwd: string;
  sessionFile: string | null;
  model: ModelRef | null;
  thinkingLevel: string | null;
  contextUsage: ContextUsage | null;
  models: ModelRef[];
  items: ConversationItem[];
  streaming: StreamDraft | null;
  /** Pending steer/follow-up messages pi has queued (mirror, display only). */
  queue: SessionQueue;
  usage: UsageSummary;
  hasMoreOlder: boolean;
  olderCursor: string | null;
  entryCount: number;
}
