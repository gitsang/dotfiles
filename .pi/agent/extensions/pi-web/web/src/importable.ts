/**
 * Pure helpers for the Import session dialog: filtering, sorting, grouping by
 * cwd, per-row status (live / foreign / idle) and the import/switch action state
 * machine. No DOM / React imports so `node --test` can run this file directly.
 *
 * The import dialog lists **metadata only** (`GET /api/sessions/importable`):
 * title, id, timestamps (createdAt/updatedAt), cwd, messageCount, size and the
 * live/foreign flags — never message content. A future message-preview column
 * can be added on top of `ImportableSession` rows without touching this module.
 */

import { basename } from "./format.ts";
import type { ImportableSession } from "./types.ts";

/** `limit` sent with `GET /api/sessions/importable` (server caps at 200). */
export const IMPORTABLE_DIALOG_LIMIT = 200;

/** Case-insensitive substring filter over the row's metadata fields. */
export function filterImportable(rows: readonly ImportableSession[], query: string): ImportableSession[] {
  const needle = typeof query === "string" ? query.trim().toLowerCase() : "";
  if (!needle) return [...rows];
  return rows.filter((row) => {
    const haystack = [row.id, row.title, row.cwd, row.sessionFile, row.pid !== undefined ? String(row.pid) : ""];
    return haystack.some((value) => value.toLowerCase().includes(needle));
  });
}

/** Newest `updatedAt` first; session id breaks ties (server order). */
export function compareImportableRows(a: ImportableSession, b: ImportableSession): number {
  const at = Date.parse(a.updatedAt);
  const bt = Date.parse(b.updatedAt);
  const aTime = Number.isNaN(at) ? 0 : at;
  const bTime = Number.isNaN(bt) ? 0 : bt;
  if (aTime !== bTime) return bTime - aTime;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Sorted copy (newest first); never mutates its input. */
export function sortImportable(rows: readonly ImportableSession[]): ImportableSession[] {
  return [...rows].sort(compareImportableRows);
}

export interface ImportableGroup {
  cwd: string;
  /** Display name of the directory (basename, or the path itself for `/`). */
  project: string;
  rows: ImportableSession[];
}

/**
 * Group rows by `cwd` (sorted newest first; groups ordered by their newest row
 * so the most recently used directory comes first).
 */
export function groupImportableByCwd(rows: readonly ImportableSession[]): ImportableGroup[] {
  const groups: ImportableGroup[] = [];
  const byCwd = new Map<string, ImportableGroup>();
  for (const row of sortImportable(rows)) {
    const key = row.cwd || "(unknown directory)";
    let group = byCwd.get(key);
    if (!group) {
      group = { cwd: key, project: basename(key) || key, rows: [] };
      byCwd.set(key, group);
      groups.push(group);
    }
    group.rows.push(row);
  }
  return groups;
}

export type ImportableRowKind = "live" | "foreign" | "idle";

export interface ImportableRowStatus {
  kind: ImportableRowKind;
  /** Status chip label: `live`, `running (pid N)` or empty for an idle row. */
  label: string;
  pid: number | null;
  /** Live in this daemon: open it directly (no import needed). */
  openable: boolean;
  /** Importable into a new tmux CLI window (`POST /api/sessions/import`). */
  importable: boolean;
  /** Can be resumed into an existing live CLI (`POST /api/sessions/:id/resume-into`). */
  switchable: boolean;
}

/**
 * What the UI may do with one importable row:
 * - `live`: already connected to this daemon → open directly; no import/switch.
 * - `foreign`: held by another pi process (`running (pid N)`) → neither import
 *   (the daemon refuses with `already_live`) nor switch (not live here).
 * - `idle`: on disk only → import into a new CLI window or switch a live CLI to it.
 */
export function importableRowStatus(row: ImportableSession): ImportableRowStatus {
  if (row.live) {
    const pid = typeof row.pid === "number" ? row.pid : null;
    return {
      kind: "live",
      label: pid !== null ? `live (pid ${pid})` : "live",
      pid,
      openable: true,
      importable: false,
      switchable: false,
    };
  }
  if (row.foreign && typeof row.foreign.pid === "number") {
    return {
      kind: "foreign",
      label: `running (pid ${row.foreign.pid})`,
      pid: row.foreign.pid,
      openable: false,
      importable: false,
      switchable: false,
    };
  }
  return { kind: "idle", label: "", pid: null, openable: false, importable: true, switchable: true };
}

// ---------------------------------------------------------------------------
// Import / switch action state machine
// ---------------------------------------------------------------------------

export type ImportFlowPhase = "loading" | "idle" | "importing" | "switching";

export interface ImportFlowState {
  phase: ImportFlowPhase;
  /** Row id of the in-flight import/switch, or null. */
  pendingId: string | null;
  /** Last load/action error shown above the list. */
  error: string | null;
}

export type ImportFlowAction =
  | { type: "load_start" }
  | { type: "load_success" }
  | { type: "load_error"; error: string }
  | { type: "import_start"; id: string }
  | { type: "switch_start"; id: string }
  | { type: "action_error"; error: string }
  | { type: "action_success" };

export const INITIAL_IMPORT_FLOW: ImportFlowState = { phase: "loading", pendingId: null, error: null };

/**
 * Reducer for the dialog's async states. A search reload never clobbers an
 * in-flight import/switch, and an action error returns to `idle` (the list is
 * then refreshed by the dialog) with the message kept for the error banner.
 */
export function importFlowReducer(state: ImportFlowState, action: ImportFlowAction): ImportFlowState {
  switch (action.type) {
    case "load_start":
      if (state.phase === "importing" || state.phase === "switching") return state;
      // Keep the last error visible while the refresh is in flight; a successful
      // load clears it (`load_success`).
      return { ...state, phase: "loading" };
    case "load_success":
      if (state.phase !== "loading") return state;
      return { phase: "idle", pendingId: null, error: null };
    case "load_error":
      if (state.phase !== "loading") return state;
      return { phase: "idle", pendingId: null, error: action.error };
    case "import_start":
      return { phase: "importing", pendingId: action.id, error: null };
    case "switch_start":
      return { phase: "switching", pendingId: action.id, error: null };
    case "action_error":
      return { phase: "idle", pendingId: null, error: action.error };
    case "action_success":
      return { phase: "idle", pendingId: null, error: null };
    default:
      return state;
  }
}
