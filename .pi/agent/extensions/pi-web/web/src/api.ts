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
  PanelAction,
  PanelFrame,
  PanelInfo,
  PromptImage,
  SessionSnapshot,
  SessionSummary,
  ThinkingLevel,
  UiCommand,
  UiPromptOutcome,
} from "./types.ts";

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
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
  already_live: "Session is already live",
  not_daemon_owned: "Session is not owned by the daemon",
  not_found: "Not found",
  busy: "Session is busy",
  timeout: "Command timed out",
  network_error: "Cannot reach the pi-web daemon",
  unknown_command: "Command not supported by this session",
  no_auth: "Model has no credentials available",
  list_models_failed: "Could not list models",
  spawn_failed: "Could not wake the session (spawn failed)",
  compact_failed: "Compaction failed",
  session_mismatch: "Session changed on the pi side — refresh",
};

export function describeError(error: unknown, prefix?: string): string {
  let message: string;
  if (error instanceof ApiError) {
    const hint = ERROR_HINTS[error.code];
    message = hint ?? (error.message && error.message !== error.code ? error.message : error.code);
    if (hint && error.message && error.message !== error.code && error.message !== hint) message = `${hint} (${error.message})`;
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
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const { method = "GET", body, auth = true } = options;
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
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
// Sessions
// ---------------------------------------------------------------------------

export async function listSessions(): Promise<SessionSummary[]> {
  const payload = await request<{ sessions?: unknown }>("/api/sessions");
  return isRecord(payload) && Array.isArray(payload.sessions) ? (payload.sessions as SessionSummary[]) : [];
}

export function getSession(id: string): Promise<{ session: SessionSummary; snapshot: SessionSnapshot }> {
  return request(`/api/sessions/${encodeURIComponent(id)}`);
}

export async function createSession(cwd?: string): Promise<{ id: string }> {
  const payload = await request<{ id?: unknown }>("/api/sessions/new", {
    method: "POST",
    body: cwd ? { cwd } : {},
  });
  const id = isRecord(payload) && typeof payload.id === "string" ? payload.id : "";
  if (!id) throw new ApiError(500, "bad_response", "missing session id");
  return { id };
}

export async function resumeSession(id: string): Promise<void> {
  await request(`/api/sessions/${encodeURIComponent(id)}/resume`, { method: "POST" });
}

export async function stopSession(id: string): Promise<void> {
  await request(`/api/sessions/${encodeURIComponent(id)}/stop`, { method: "POST" });
}

/**
 * Start the daemon's transparent auto-resume in the background for a history
 * session (single-flight, idempotent). Live/daemon sessions answer 200 with
 * `starting: false`. Best-effort: callers swallow errors.
 */
export async function prewarmSession(id: string): Promise<void> {
  await request(`/api/sessions/${encodeURIComponent(id)}/prewarm`, { method: "POST" });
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
    throw new ApiError(200, typeof payload.error === "string" ? payload.error : "command_failed", typeof payload.message === "string" ? payload.message : undefined);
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

export function abortSession(sessionId: string): Promise<CommandResponse> {
  return sendCommand(sessionId, { command: "abort" });
}

export function setSessionModel(sessionId: string, provider: string, modelId: string): Promise<CommandResponse> {
  return sendCommand(sessionId, { command: "set_model", provider, modelId });
}

export function setSessionThinking(sessionId: string, level: ThinkingLevel | string): Promise<CommandResponse> {
  return sendCommand(sessionId, { command: "set_thinking", level });
}

export function submitUiPromptResult(sessionId: string, requestId: string, outcome: UiPromptOutcome): Promise<CommandResponse> {
  return sendCommand(sessionId, { command: "ui_prompt_result", requestId, outcome });
}

/** `GET /api/sessions/:id/commands` -> the session's slash commands (history -> []). */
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
// Panels (pi-panel sidebar)
// ---------------------------------------------------------------------------

export async function listPanels(): Promise<PanelInfo[]> {
  const payload = await request<{ panels?: unknown }>("/api/panels");
  if (!isRecord(payload) || !Array.isArray(payload.panels)) return [];
  return payload.panels.filter((entry): entry is PanelInfo => isRecord(entry) && isRecord(entry.descriptor));
}

export async function sendPanelAction(panelId: string, action: PanelAction): Promise<void> {
  await request(`/api/panels/${encodeURIComponent(panelId)}/action`, { method: "POST", body: action });
}

// ---------------------------------------------------------------------------
// SSE streams
// ---------------------------------------------------------------------------

export interface SessionHandoff {
  previousSessionId: string;
  sessionId: string;
  reason?: string;
}

export interface SessionStreamHandlers {
  onSnapshot(snapshot: SessionSnapshot): void;
  onEvent(envelope: EventEnvelope): void;
  onSession(summary: SessionSummary): void;
  /** The pi process replaced this session (`/new`, `/resume`, `/fork`); follow the new one. */
  onHandoff?(handoff: SessionHandoff): void;
  onOpen?(): void;
  onError?(): void;
}

/**
 * Open `GET /api/sessions/:id/stream`. The daemon always sends a fresh
 * `snapshot` first (also after EventSource auto-reconnect), then `event`
 * envelopes, `session` summary updates and `ping` heartbeats.
 */
export function openSessionStream(sessionId: string, handlers: SessionStreamHandlers): EventSource {
  const source = new EventSource(`/api/sessions/${encodeURIComponent(sessionId)}/stream`);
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
  source.onopen = () => handlers.onOpen?.();
  source.onerror = () => handlers.onError?.();
  return source;
}

export interface PanelStreamHandlers {
  onPanel(info: { id: string; title?: string; available: boolean }): void;
  onFrame(frame: PanelFrame): void;
  onOpen?(): void;
  onError?(): void;
}

/** Open `GET /api/panels/:id/stream` for a pi-panel sidebar frame feed. */
export function openPanelStream(panelId: string, handlers: PanelStreamHandlers): EventSource {
  const source = new EventSource(`/api/panels/${encodeURIComponent(panelId)}/stream`);
  source.addEventListener("panel", (event) => {
    const data = parseJson((event as MessageEvent).data);
    if (!isRecord(data)) return;
    handlers.onPanel({
      id: typeof data.id === "string" ? data.id : panelId,
      title: typeof data.title === "string" ? data.title : undefined,
      available: data.available !== false,
    });
  });
  source.addEventListener("frame", (event) => {
    const data = parseJson((event as MessageEvent).data);
    if (isRecord(data) && Array.isArray(data.rows) && Array.isArray(data.hits)) {
      handlers.onFrame(data as unknown as PanelFrame);
    }
  });
  source.addEventListener("ping", () => {
    // heartbeat only
  });
  source.onopen = () => handlers.onOpen?.();
  source.onerror = () => handlers.onError?.();
  return source;
}
