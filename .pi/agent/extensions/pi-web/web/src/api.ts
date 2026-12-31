/**
 * HTTP + SSE client for the pi-web daemon (WEB_PROTOCOL.md).
 *
 * Cookie auth: `fetch(..., { credentials: "same-origin" })`; EventSource sends
 * same-origin cookies automatically. Any authenticated API call that returns
 * 401 invokes the global unauthorized handler so the app returns to login.
 */

import { isRecord } from "./format.ts";
import type {
  AuthStatus,
  CommandResponse,
  DeliverAs,
  EventEnvelope,
  ModelRef,
  PromptImage,
  SessionEntriesPage,
  SessionEntryFull,
  SessionSnapshot,
  SessionSummary,
  ImportableSession,
  LaunchSessionResult,
  ThinkingLevel,
  UiCommand,
} from "./types.ts";

export class ApiError extends Error {
  status: number;
  code: string;
  /** Set with `live_elsewhere` / `already_live`: the terminal pi process holding the session. */
  pid?: number;

  constructor(status: number, code: string, message?: string, pid?: number) {
    super(message ?? code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    if (pid !== undefined) this.pid = pid;
  }
}

let unauthorizedHandler: (() => void) | null = null;

/** Registered by App: called whenever an authenticated request returns 401. */
export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

const ERROR_HINTS: Record<string, string> = {
  invalid_password: "Invalid password",
  unauthorized: "Session expired — please sign in again",
  not_live: "Session is not live",
  already_live: "Session is already running in a terminal pi process",
  // Legacy code the daemon no longer emits (kept as a defensive hint only).
  live_elsewhere: "Session is already running in a terminal pi process",
  quit_failed: "Could not close the terminal pi session",
  not_found: "Not found",
  busy: "Session is busy",
  timeout: "Command timed out",
  network_error: "Cannot reach the pi-web daemon",
  unknown_command: "Command not supported by this session",
  no_auth: "Model has no credentials available",
  list_models_failed: "Could not list models",
  compact_failed: "Compaction failed",
  session_mismatch: "Session changed on the pi side — refresh",
  cursor_stale: "Conversation history changed on the server — retry to refresh",
  entry_not_found: "That output is no longer on the server's active branch",
  entry_too_large: "That output is too large to load in one piece",
  invalid_cwd: "Working directory must be an existing absolute directory",
  cwd_not_allowed: "Working directory is outside the allowed roots (PI_WEB_CLI_CWD_ROOTS, default $HOME)",
  tmux_unavailable: "tmux is required (session pi-web) — start tmux and retry",
  launch_failed: "Could not start the tmux window",
  launch_timeout: "The pi CLI did not connect in time — check the pi-web tmux session",
  window_died: "The new pi CLI window exited before it connected",
  switch_failed: "Could not switch the terminal pi to that session",
};

export function describeError(error: unknown, prefix?: string): string {
  let message: string;
  if (error instanceof ApiError) {
    const hint = ERROR_HINTS[error.code];
    const detail = error.message && error.message !== error.code ? error.message : "";
    if (hint) {
      const detailMentionsPid = error.pid !== undefined && detail.includes(String(error.pid));
      const pidTag = error.pid !== undefined && !detailMentionsPid ? ` (pid ${error.pid})` : "";
      message = `${hint}${pidTag}${detail ? ` — ${detail}` : ""}`;
    } else {
      message = detail || error.code;
    }
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    message = String(error);
  }
  return prefix ? `${prefix}: ${message}` : message;
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  /** Set false for /api/auth* endpoints (401 = wrong password, not session expiry). */
  auth?: boolean;
  /** Optional abort signal for on-demand requests the user may cancel. */
  signal?: AbortSignal;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, auth = true, signal } = options;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    throw new ApiError(0, "network_error", error instanceof Error ? error.message : "Network error");
  }

  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = null;
    }
  }
  const record = isRecord(payload) ? payload : {};

  if (response.status === 401) {
    if (auth) unauthorizedHandler?.();
    throw new ApiError(
      401,
      typeof record.error === "string" ? record.error : "unauthorized",
      typeof record.message === "string" ? record.message : undefined,
    );
  }
  if (!response.ok) {
    throw new ApiError(
      response.status,
      typeof record.error === "string" ? record.error : `http_${response.status}`,
      typeof record.message === "string" ? record.message : undefined,
      typeof record.pid === "number" ? record.pid : undefined,
    );
  }
  return payload as T;
}

function parseJson(data: unknown): unknown {
  if (typeof data !== "string" || !data) return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

export function getAuthStatus(): Promise<AuthStatus> {
  return request<AuthStatus>("/api/auth/status", { auth: false }).then((payload) => ({
    authenticated: isRecord(payload) && payload.authenticated === true,
    passwordRequired: !isRecord(payload) || payload.passwordRequired !== false,
  }));
}

export async function login(password: string): Promise<void> {
  await request("/api/auth", { method: "POST", body: { password }, auth: false });
}

export async function logout(): Promise<void> {
  try {
    await request("/api/logout", { method: "POST", auth: false });
  } catch {
    // Logging out is best-effort; the UI returns to login regardless.
  }
}

// ---------------------------------------------------------------------------
// TUI keybindings
// ---------------------------------------------------------------------------

/** `GET /api/keybindings` -> `{ exists, actions }` from `<agent-dir>/keybindings.json`. */
export async function getKeybindings(): Promise<{ exists: boolean; actions: Record<string, unknown> }> {
  const payload = await request<{ exists?: unknown; actions?: unknown }>("/api/keybindings");
  const exists = isRecord(payload) && payload.exists === true;
  const actions = isRecord(payload) && isRecord(payload.actions) ? (payload.actions as Record<string, unknown>) : {};
  return { exists, actions };
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

export async function listSessions(): Promise<SessionSummary[]> {
  const payload = await request<{ sessions?: unknown }>("/api/sessions");
  return isRecord(payload) && Array.isArray(payload.sessions) ? (payload.sessions as SessionSummary[]) : [];
}

export function getSession(id: string): Promise<{ session: SessionSummary; snapshot: SessionSnapshot }> {
  return request(`/api/sessions/${encodeURIComponent(id)}`);
}

/** `GET /api/sessions/:id/entries?before=<cursor>&limit=<n>` -> older entries page. */
export function getSessionEntries(
  sessionId: string,
  options: { before?: string | null; limit?: number } = {},
): Promise<SessionEntriesPage> {
  const params = new URLSearchParams();
  if (options.before) params.set("before", options.before);
  if (options.limit !== undefined && Number.isFinite(options.limit)) params.set("limit", String(options.limit));
  const query = params.toString();
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/entries${query ? `?${query}` : ""}`;
  return request<SessionEntriesPage>(path);
}

/**
 * `GET /api/sessions/:id/entries/:entryRef/full` -> one FULL, untruncated entry
 * (`entryRef` comes from a truncation marker). 404 `entry_not_found` when the
 * ref no longer resolves, 413 `entry_too_large` when the entry exceeds the
 * server's single-entry cap.
 */
export function getEntryFull(sessionId: string, entryRef: string, signal?: AbortSignal): Promise<SessionEntryFull> {
  const path = `/api/sessions/${encodeURIComponent(sessionId)}/entries/${encodeURIComponent(entryRef)}/full`;
  return request<SessionEntryFull>(path, { signal });
}

export async function startCli(cwd: string): Promise<SessionSummary> {
  const payload = await request<{ session?: unknown }>("/api/cli", { method: "POST", body: { cwd } });
  if (!isRecord(payload) || !isRecord(payload.session) || typeof payload.session.id !== "string") {
    throw new ApiError(500, "bad_response", "missing session in /api/cli response");
  }
  return payload.session as unknown as SessionSummary;
}

function parseLaunchResult(payload: unknown): LaunchSessionResult {
  if (!isRecord(payload) || !isRecord(payload.session) || typeof payload.session.id !== "string") {
    throw new ApiError(500, "bad_response", "missing session in launch response");
  }
  return { already: payload.already === true, session: payload.session as unknown as SessionSummary };
}

/** `GET /api/sessions/importable?q=&limit=` -> on-disk session metadata (never message content). */
export async function listImportable(
  options: { q?: string | null; limit?: number | null; signal?: AbortSignal } = {},
): Promise<ImportableSession[]> {
  const params = new URLSearchParams();
  const q = typeof options.q === "string" ? options.q.trim() : "";
  if (q.length > 0) params.set("q", q);
  if (typeof options.limit === "number" && Number.isFinite(options.limit) && options.limit > 0) {
    params.set("limit", String(Math.trunc(options.limit)));
  }
  const query = params.toString();
  const payload = await request<{ sessions?: unknown }>(
    `/api/sessions/importable${query ? `?${query}` : ""}`,
    options.signal ? { signal: options.signal } : {},
  );
  if (!isRecord(payload) || !Array.isArray(payload.sessions)) return [];
  const rows: ImportableSession[] = [];
  for (const entry of payload.sessions) {
    if (!isRecord(entry) || typeof entry.id !== "string" || entry.id.length === 0) continue;
    const row: ImportableSession = {
      id: entry.id,
      sessionFile: typeof entry.sessionFile === "string" ? entry.sessionFile : "",
      cwd: typeof entry.cwd === "string" ? entry.cwd : "",
      title: typeof entry.title === "string" ? entry.title : "",
      messageCount: typeof entry.messageCount === "number" && Number.isFinite(entry.messageCount) ? entry.messageCount : 0,
      createdAt: typeof entry.createdAt === "string" ? entry.createdAt : "",
      updatedAt: typeof entry.updatedAt === "string" ? entry.updatedAt : "",
      size: typeof entry.size === "number" && Number.isFinite(entry.size) ? entry.size : 0,
      live: entry.live === true,
    };
    if (typeof entry.pid === "number" && Number.isFinite(entry.pid)) row.pid = entry.pid;
    if (isRecord(entry.foreign) && typeof entry.foreign.pid === "number" && Number.isFinite(entry.foreign.pid)) {
      row.foreign = { pid: entry.foreign.pid };
    }
    rows.push(row);
  }
  return rows;
}

/** `POST /api/sessions/import { id }` -> resume that session in a new tmux CLI window. */
export async function importSession(id: string): Promise<LaunchSessionResult> {
  const payload = await request<unknown>("/api/sessions/import", { method: "POST", body: { id } });
  return parseLaunchResult(payload);
}

/** `POST /api/sessions/:id/close` -> ask the live terminal pi to quit (`ctx.shutdown()`). */
export async function closeSession(id: string): Promise<{ closed: "live" }> {
  await request<unknown>(`/api/sessions/${encodeURIComponent(id)}/close`, { method: "POST" });
  return { closed: "live" };
}

/** `POST /api/sessions/:id/resume-into { target }` -> switch the live CLI `target` to session `id`. */
export async function resumeInto(id: string, target: string): Promise<LaunchSessionResult> {
  const payload = await request<unknown>(`/api/sessions/${encodeURIComponent(id)}/resume-into`, {
    method: "POST",
    body: { target },
  });
  return parseLaunchResult(payload);
}

/**
 * `POST /api/sessions/:id/focus` -> the browser UI is looking at this session.
 * The only user-gesture report (see `focus.ts`); the daemon answers
 * `{ ok, live, notified }`, which nothing here needs, so the body is ignored.
 */
export async function focusSession(sessionId: string): Promise<void> {
  await request<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/focus`, { method: "POST" });
}

// ---------------------------------------------------------------------------
// Session commands (POST /api/sessions/:id/command)
// ---------------------------------------------------------------------------

export async function sendCommand<T = unknown>(
  sessionId: string,
  body: { command: string } & Record<string, unknown>,
): Promise<CommandResponse<T>> {
  const payload = await request<unknown>(`/api/sessions/${encodeURIComponent(sessionId)}/command`, {
    method: "POST",
    body,
  });
  if (!isRecord(payload)) throw new ApiError(500, "bad_response", "empty command response");
  if (payload.ok === false) {
    throw new ApiError(
      200,
      typeof payload.error === "string" ? payload.error : "command_failed",
      typeof payload.message === "string" ? payload.message : undefined,
      typeof payload.pid === "number" ? payload.pid : undefined,
    );
  }
  if (payload.ok !== true) throw new ApiError(500, "bad_response", "unexpected command response");
  return { ok: true, data: payload.data as T | undefined };
}

export function promptSession(
  sessionId: string,
  text: string,
  options: { deliverAs?: DeliverAs; images?: PromptImage[]; expandPromptTemplates?: boolean } = {},
): Promise<CommandResponse> {
  const body: { command: string } & Record<string, unknown> = { command: "prompt", text };
  if (options.deliverAs) body.deliverAs = options.deliverAs;
  if (options.images && options.images.length > 0) body.images = options.images;
  if (options.expandPromptTemplates !== undefined) body.expandPromptTemplates = options.expandPromptTemplates;
  return sendCommand(sessionId, body);
}

/** `data.disposition` of an accepted `prompt` (WEB_PROTOCOL.md). */
export type PromptDisposition = "dispatched_unconfirmed" | "pending";

/**
 * `disposition` of an accepted `prompt`: `"dispatched_unconfirmed"` (pi acked) or
 * `"pending"` (the daemon's wait timed out while pi was in prompt preflight or
 * the session was still starting — the message is queued and will be delivered,
 * so the UI must neither report a failure nor offer a retry). `null` when the
 * server sent no disposition.
 */
export function promptDisposition(response: CommandResponse | null | undefined): PromptDisposition | null {
  const data = response?.data;
  if (!isRecord(data) || typeof data.disposition !== "string") return null;
  if (data.disposition === "pending") return "pending";
  if (data.disposition === "dispatched_unconfirmed") return "dispatched_unconfirmed";
  return null;
}

export function abortSession(sessionId: string): Promise<CommandResponse> {
  return sendCommand(sessionId, { command: "abort" });
}

export function setSessionModel(sessionId: string, provider: string, modelId: string): Promise<CommandResponse> {
  return sendCommand(sessionId, { command: "set_model", provider, modelId });
}

export function setSessionThinking(sessionId: string, level: ThinkingLevel | string): Promise<CommandResponse> {
  return sendCommand(sessionId, { command: "set_thinking", level });
}


/** `GET /api/sessions/:id/commands` -> the live session's slash commands (unknown/non-live → 404). */
export async function getSessionCommands(sessionId: string): Promise<UiCommand[]> {
  const payload = await request<{ commands?: unknown }>(`/api/sessions/${encodeURIComponent(sessionId)}/commands`);
  if (!isRecord(payload) || !Array.isArray(payload.commands)) return [];
  const commands: UiCommand[] = [];
  for (const entry of payload.commands) {
    if (!isRecord(entry) || typeof entry.name !== "string") continue;
    const name = entry.name.trim().replace(/^\/+/, "");
    if (!name) continue;
    const command: UiCommand = {
      name,
      source: typeof entry.source === "string" && entry.source ? entry.source : "extension",
    };
    if (typeof entry.description === "string" && entry.description) command.description = entry.description;
    commands.push(command);
  }
  return commands;
}

export async function getSessionModels(sessionId: string): Promise<ModelRef[]> {
  const payload = await request<{ models?: unknown }>(`/api/sessions/${encodeURIComponent(sessionId)}/models`);
  if (!isRecord(payload) || !Array.isArray(payload.models)) return [];
  return payload.models.filter(
    (model): model is ModelRef => isRecord(model) && typeof model.provider === "string" && typeof model.id === "string",
  );
}

// ---------------------------------------------------------------------------
// Plugins (PIWEB_PLUGIN_SPEC.md)
// ---------------------------------------------------------------------------

export interface PluginInfo {
  name: string;
  version: string;
  title: string;
  description?: string;
  icon?: string;
  enabled: boolean;
  loaded: boolean;
  error?: string | null;
  /** Entry URL for dynamic import when the plugin has a loaded web facet. */
  web?: string;
  hasServer?: boolean;
  hasWeb?: boolean;
}

/** `GET /api/plugins` -> valid plugin descriptors (payload.plugins filtered). */
export async function listPlugins(): Promise<PluginInfo[]> {
  const payload = await request<{ plugins?: unknown }>("/api/plugins");
  if (!isRecord(payload) || !Array.isArray(payload.plugins)) return [];
  const plugins: PluginInfo[] = [];
  for (const entry of payload.plugins) {
    if (!isRecord(entry) || typeof entry.name !== "string" || entry.name.length === 0) continue;
    const info: PluginInfo = {
      name: entry.name,
      version: typeof entry.version === "string" ? entry.version : "",
      title: typeof entry.title === "string" && entry.title.length > 0 ? entry.title : entry.name,
      enabled: entry.enabled !== false,
      loaded: entry.loaded === true,
    };
    if (typeof entry.description === "string") info.description = entry.description;
    if (typeof entry.icon === "string") info.icon = entry.icon;
    if (entry.error === null || typeof entry.error === "string") info.error = entry.error;
    if (typeof entry.web === "string" && entry.web.length > 0) info.web = entry.web;
    if (typeof entry.hasServer === "boolean") info.hasServer = entry.hasServer;
    if (typeof entry.hasWeb === "boolean") info.hasWeb = entry.hasWeb;
    plugins.push(info);
  }
  return plugins;
}

/**
 * `POST /api/plugins/:name/rpc/:method` with a JSON body (`params`).
 * Expects `{ok:true, data}` and returns `data`; backend errors throw ApiError.
 */
export async function callPluginRpc<T = unknown>(name: string, method: string, params?: unknown): Promise<T> {
  const payload = await request<unknown>(
    `/api/plugins/${encodeURIComponent(name)}/rpc/${encodeURIComponent(method)}`,
    { method: "POST", body: params === undefined ? {} : params },
  );
  if (!isRecord(payload)) throw new ApiError(500, "bad_response", "empty plugin rpc response");
  if (payload.ok !== true) {
    throw new ApiError(
      200,
      typeof payload.error === "string" ? payload.error : "rpc_failed",
      typeof payload.message === "string" ? payload.message : undefined,
    );
  }
  return payload.data as T;
}

// ---------------------------------------------------------------------------
// SSE streams
// ---------------------------------------------------------------------------

export interface SessionHandoff {
  previousSessionId: string;
  sessionId: string;
  reason?: string;
}

/** Payload of a named SSE `resume` frame (incremental reconnect, no snapshot). */
export interface StreamResume {
  sessionId?: string;
  /** Current per-session seq (the replayed events end here). */
  seq?: number;
  /** The seq the daemon resumed from (`since`). */
  from?: number;
  /** Number of replayed `{seq, event}` frames that follow. */
  count?: number;
}

export interface SessionStreamOptions {
  /** Resume from this seq (`?since=`): missed events are replayed instead of a snapshot. */
  since?: number | null;
  /** Snapshot tail window (`?tail=`); daemon default (10) when omitted. */
  tail?: number | null;
}

export interface SessionStreamHandlers {
  onSnapshot(snapshot: SessionSnapshot): void;
  onEvent(envelope: EventEnvelope): void;
  onSession(summary: SessionSummary): void;
  /** The pi process replaced this session (`/new`, `/resume`, `/fork`); follow the new one. */
  onHandoff?(handoff: SessionHandoff): void;
  /** The daemon resumed the stream from our `since` instead of sending a snapshot. */
  onResume?(resume: StreamResume): void;
  onOpen?(): void;
  onError?(): void;
}

function seqParam(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.trunc(value) : null;
}

/**
 * Open `GET /api/sessions/:id/stream`. The daemon sends a fresh `snapshot`
 * first, unless we ask to resume from a `since` seq (or the browser's own
 * EventSource reconnect sends `Last-Event-ID`) and its ring buffer still covers
 * it: then it sends a `session` summary, a `resume` marker and the missed
 * `{seq, event}` frames. `event` envelopes, `session` summaries and `ping`
 * heartbeats follow either way.
 */
export function openSessionStream(
  sessionId: string,
  handlers: SessionStreamHandlers,
  options: SessionStreamOptions = {},
): EventSource {
  const params = new URLSearchParams();
  const since = seqParam(options.since);
  if (since !== null) params.set("since", String(since));
  const tail = seqParam(options.tail);
  if (tail !== null && tail > 0) params.set("tail", String(tail));
  const query = params.toString();
  const source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/stream${query ? `?${query}` : ""}`);
  source.addEventListener("snapshot", (event) => {
    const data = parseJson((event as MessageEvent).data);
    if (isRecord(data)) handlers.onSnapshot(data as unknown as SessionSnapshot);
  });
  source.addEventListener("event", (event) => {
    const data = parseJson((event as MessageEvent).data);
    if (isRecord(data) && typeof data.seq === "number" && isRecord(data.event)) {
      handlers.onEvent(data as unknown as EventEnvelope);
    }
  });
  source.addEventListener("session", (event) => {
    const data = parseJson((event as MessageEvent).data);
    if (isRecord(data)) handlers.onSession(data as unknown as SessionSummary);
  });
  source.addEventListener("handoff", (event) => {
    const data = parseJson((event as MessageEvent).data);
    if (
      isRecord(data) &&
      typeof data.previousSessionId === "string" &&
      typeof data.sessionId === "string" &&
      data.sessionId.length > 0
    ) {
      handlers.onHandoff?.({
        previousSessionId: data.previousSessionId,
        sessionId: data.sessionId,
        reason: typeof data.reason === "string" ? data.reason : undefined,
      });
    }
  });
  source.addEventListener("ping", () => {
    // heartbeat only
  });
  source.addEventListener("resume", (event) => {
    const data = parseJson((event as MessageEvent).data);
    if (isRecord(data)) handlers.onResume?.(data as unknown as StreamResume);
  });
  source.onopen = () => handlers.onOpen?.();
  source.onerror = () => handlers.onError?.();
  return source;
}
