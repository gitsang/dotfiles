/**
 * pi-web wire + view types.
 *
 * Wire shapes mirror WEB_PROTOCOL.md (daemon <-> browser) and PROTOCOL.md
 * (extension events on the wire, normalized by the daemon for live and
 * daemon-owned rpc sessions). Keep this file in sync with those documents.
 */

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

export type SessionSource = "live" | "daemon" | "history";
export type SessionState = "busy" | "idle" | "offline";
export type SessionOwner = "cli" | "daemon" | null;
export type DeliverAs = "steer" | "followUp";
export type DeltaKind = "text" | "thinking";
export type UiPromptKind = "confirm" | "select" | "input" | "editor";
export type ConnectionState = "idle" | "connecting" | "open" | "reconnecting";
export type NoticeLevel = "info" | "warning" | "error";
export type WidgetPlacement = "aboveEditor" | "belowEditor";
export type EditorTextMode = "set" | "append";

export interface ModelRef {
  provider: string;
  id: string;
}

export interface ContextUsage {
  tokens: number | null;
  window: number;
  percent: number | null;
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
  owner: SessionOwner;
  model: ModelRef | null;
  thinkingLevel: string | null;
  contextUsage: ContextUsage | null;
  pid?: number;
  error?: string | null;
}

export interface StreamingSnapshot {
  messageTs: number | null;
  text: string;
  thinking: string;
}

export interface UiPromptRequest {
  requestId: string;
  kind: UiPromptKind;
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeoutMs: number;
}

export interface UiPromptOutcome {
  answered: boolean;
  cancelled?: boolean;
  confirmed?: boolean;
  value?: string;
}

/** One `ctx.ui.setWidget` surface; `lines` are plain text (ANSI stripped on render). */
export interface UiWidget {
  key: string;
  placement: WidgetPlacement;
  lines: string[];
}

/**
 * Current plugin UI surfaces (WEB_PROTOCOL.md §SessionSnapshot, PROTOCOL.md
 * §UI surfaces). `statuses` preserves insertion order; `header`/`footer` are
 * `null` when no custom component is set; `windowTitle` is `null` when unset.
 */
export interface UiSurfaces {
  statuses: Record<string, string>;
  widgets: UiWidget[];
  header: string[] | null;
  footer: string[] | null;
  windowTitle: string | null;
}

/** Slash command entry from `GET /api/sessions/:id/commands` (`pi.getCommands()`). */
export interface UiCommand {
  name: string;
  description?: string;
  /** `extension` | `prompt` | `skill` | `builtin` (kept open for forward compatibility). */
  source: string;
}

/** App -> Composer bridge for `editor_text` events (`setEditorText` / `pasteToEditor`). */
export interface EditorTextInjection {
  seq: number;
  text: string;
  mode: EditorTextMode;
}

export interface SessionSnapshot {
  id: string;
  source: SessionSource;
  state: SessionState;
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
  streaming: StreamingSnapshot | null;
  pendingUiPrompts: UiPromptRequest[];
  models: ModelRef[];
  /** Plugin UI surfaces; absent on older daemons / history -> empty defaults. */
  ui?: UiSurfaces;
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

export interface UiPromptEvent {
  type: "ui_prompt";
  sessionId?: string;
  requestId: string;
  kind: UiPromptKind;
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
  timeoutMs?: number;
}

export interface UiPromptSettledEvent {
  type: "ui_prompt_settled";
  sessionId?: string;
  requestId: string;
  outcome?: UiPromptOutcome;
  source?: string;
}

export interface NoticeEvent {
  type: "notice";
  sessionId?: string;
  level?: NoticeLevel | string;
  message: string;
}

export interface StatusEvent {
  type: "status";
  sessionId?: string;
  key: string;
  /** `null` clears the status entry. */
  text: string | null;
}

export interface WidgetEvent {
  type: "widget";
  sessionId?: string;
  key: string;
  placement?: WidgetPlacement | string;
  /** `null` clears the widget. */
  lines: string[] | null;
}

export interface HeaderEvent {
  type: "header";
  sessionId?: string;
  /** `null` restores the built-in header (clear). */
  lines: string[] | null;
}

export interface FooterEvent {
  type: "footer";
  sessionId?: string;
  /** `null` restores the built-in footer (clear). */
  lines: string[] | null;
}

export interface WindowTitleEvent {
  type: "window_title";
  sessionId?: string;
  /** `null` clears the custom window title. */
  title: string | null;
}

export interface EditorTextEvent {
  type: "editor_text";
  sessionId?: string;
  text: string;
  mode: EditorTextMode;
}

export type SessionEvent =
  | StateEvent
  | MessageDeltaEvent
  | MessageEndEvent
  | ToolStartEvent
  | ToolUpdateEvent
  | ToolEndEvent
  | UiPromptEvent
  | UiPromptSettledEvent
  | NoticeEvent
  | StatusEvent
  | WidgetEvent
  | HeaderEvent
  | FooterEvent
  | WindowTitleEvent
  | EditorTextEvent;

export interface EventEnvelope {
  seq: number;
  event: SessionEvent;
}

// ---------------------------------------------------------------------------
// Panels (WEB_PROTOCOL.md §Panels)
// ---------------------------------------------------------------------------

export interface PanelDescriptor {
  proto: number;
  id: string;
  title: string;
  provider: string;
  panelProto: string;
  transport: { kind: string; path: string };
  pid: number;
  storeDir?: string;
  tmuxServerId?: string;
  defaultWidth?: number;
  updatedAt?: number;
}

export interface PanelInfo {
  descriptor: PanelDescriptor;
  available: boolean;
  error?: string;
}

export interface PanelRow {
  text: string;
  focused?: string;
  agentId?: string;
  animating?: boolean;
}

export interface PanelHit {
  row: number;
  kind: "jump" | "toggle";
  agentId: string;
  paneId?: string;
  windowId?: string;
  serverId?: string;
}

export interface PanelAgent {
  agentId: string;
  paneId?: string;
  windowId?: string;
  serverId?: string;
}

export interface PanelFrame {
  rows: PanelRow[];
  hits: PanelHit[];
  totalRows: number;
  animating: boolean;
  agents?: PanelAgent[];
  collapsed?: string[];
  storeRecordCount?: number;
  width?: number;
  seq?: number;
}

export type PanelAction =
  | { t: "resize"; width: number }
  | { t: "toggle"; agentId: string }
  | { t: "ping" };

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
}

export interface CustomItem {
  kind: "custom";
  id: string;
  timestamp: number | null;
  customType: string;
  text: string;
  images: ImageContent[];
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
  title: string;
  cwd: string;
  sessionFile: string | null;
  model: ModelRef | null;
  thinkingLevel: string | null;
  contextUsage: ContextUsage | null;
  models: ModelRef[];
  items: ConversationItem[];
  streaming: StreamDraft | null;
  pendingUiPrompts: UiPromptRequest[];
  usage: UsageSummary;
  /** Plugin UI surfaces tracked from `snapshot.ui` + surface events. */
  ui: UiSurfaces;
}
