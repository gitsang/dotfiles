/**
 * Pure helpers for the CLI launch flows ("Start CLI" dialog, import dialog and
 * the `source: "starting"` launch placeholders). No DOM / React imports so
 * `node --test` can run this file directly.
 */

import type { SessionSummary } from "./types.ts";

/** Shown under the Start CLI path field (server's cwd policy, WEB_PROTOCOL.md). */
export const CWD_POLICY_HINT =
  "Must be an existing absolute directory inside the allowed roots (PI_WEB_CLI_CWD_ROOTS, default $HOME).";

/** Label used wherever a launch placeholder is rendered. */
export const STARTING_LABEL = "Starting…";

export interface CwdInputCheck {
  ok: boolean;
  /** Trimmed path (only meaningful when `ok`). */
  cwd: string;
  message?: string;
}

/** Result of a dialog action (Start CLI / Import / Switch): `error` is shown inline. */
export interface ActionResult {
  ok: boolean;
  error?: string;
}

/** Trim the path field; no `~` expansion happens anywhere (the daemon needs an absolute path). */
export function normalizeCwdInput(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Client-side pre-check for the Start CLI path field. The daemon re-validates
 * the path (`invalid_cwd` / `cwd_not_allowed`); this catches the obvious cases
 * before a round-trip and explains the leading `~` pitfall.
 */
export function validateCwdInput(value: unknown): CwdInputCheck {
  const cwd = normalizeCwdInput(value);
  if (cwd.length === 0) {
    return {
      ok: false,
      cwd,
      message: "Enter an absolute path to an existing directory (allowed roots default to $HOME).",
    };
  }
  if (cwd.startsWith("~")) {
    return {
      ok: false,
      cwd,
      message: "The daemon does not expand ~ — enter the absolute path (e.g. /home/you/project).",
    };
  }
  if (!cwd.startsWith("/")) {
    return { ok: false, cwd, message: "Working directory must be an absolute path starting with /." };
  }
  if (cwd.includes("\0")) {
    return { ok: false, cwd, message: "Working directory must not contain control characters." };
  }
  return { ok: true, cwd };
}

/** De-duplicated non-empty paths, preserving first-seen order. */
export function uniqueCwds(values: readonly (string | null | undefined)[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of values) {
    const value = normalizeCwdInput(raw);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * Best-effort home directory guess from known session paths (`/home/<user>` /
 * `/Users/<user>` / `/root`) so the Start CLI dialog can offer/prefill `$HOME`
 * without a dedicated endpoint. Returns `null` when nothing looks like a home.
 */
export function guessHomeDir(paths: readonly (string | null | undefined)[]): string | null {
  for (const raw of paths) {
    const path = normalizeCwdInput(raw);
    if (!path) continue;
    const match = /^(\/home\/[^/]+|\/Users\/[^/]+|\/root)(?:\/|$)/.exec(path);
    if (match) return match[1];
  }
  return null;
}

/** True for a `source: "starting"` launch placeholder (no stream/commands yet). */
export function isStartingSession(
  summary: Pick<SessionSummary, "source"> | null | undefined,
): boolean {
  return summary?.source === "starting";
}

/**
 * A session may only be attached to (selected/streamed) once it is `live`:
 * `starting` placeholders have no snapshot yet and `GET /api/sessions/:id`
 * answers 404 for them, so the UI never auto-selects them.
 */
export function isSelectableSession(
  summary: Pick<SessionSummary, "source"> | null | undefined,
): boolean {
  return summary?.source === "live";
}

/** Close session is only meaningful for a live session (asks the pi CLI to quit). */
export function canCloseSession(summary: Pick<SessionSummary, "source"> | null | undefined): boolean {
  return summary?.source === "live";
}

/** The composer can send commands only to a live session. */
export function canSendToSession(
  summary: Pick<SessionSummary, "source"> | null | undefined,
): boolean {
  return summary?.source === "live";
}
