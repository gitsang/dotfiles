import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import type { ImportableSession, SessionSummary } from "../types.ts";
import type { ActionResult } from "../launch.ts";
import {
  INITIAL_IMPORT_FLOW,
  filterImportable,
  groupImportableByCwd,
  importFlowReducer,
  importableRowStatus,
} from "../importable.ts";
import { basename, formatBytes, formatRelativeTime, shortCwd, truncate } from "../format.ts";
import { describeError } from "../api.ts";
import { RefreshIcon, XIcon } from "./Icons.tsx";

export interface ImportDialogProps {
  onClose: () => void;
  /** `GET /api/sessions/importable?q=&limit=` (metadata only, never message content). */
  loadImportable: (query: string) => Promise<ImportableSession[]>;
  /** Direct open for a row that is already live in this daemon. */
  onOpenSession: (id: string) => void;
  /** `POST /api/sessions/import { id }` — resume in a new tmux CLI window. */
  onImport: (row: ImportableSession) => Promise<ActionResult>;
  /** `POST /api/sessions/:id/resume-into { target }` — switch an existing live CLI. */
  onResumeInto: (row: ImportableSession, target: SessionSummary) => Promise<ActionResult>;
  /** Live sessions that can be chosen as the `resume-into` target. */
  liveSessions: SessionSummary[];
}

const SEARCH_DEBOUNCE_MS = 250;

/**
 * Import a saved session from disk (CLI Live only). Lists metadata only
 * (`title`, id, time, messageCount, size, cwd) — no message preview; a preview
 * column can be added on top of the rows later without touching the API shape.
 */
export function ImportDialog({
  onClose,
  loadImportable,
  onOpenSession,
  onImport,
  onResumeInto,
  liveSessions,
}: ImportDialogProps) {
  const [query, setQuery] = useState("");
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [rows, setRows] = useState<ImportableSession[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [targetId, setTargetId] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [flow, dispatch] = useReducer(importFlowReducer, INITIAL_IMPORT_FLOW);
  const requestSeq = useRef(0);

  const busy = flow.phase === "importing" || flow.phase === "switching";

  useEffect(() => {
    let cancelled = false;
    const seq = ++requestSeq.current;
    const timer = window.setTimeout(() => {
      dispatch({ type: "load_start" });
      void loadImportable(query)
        .then((list) => {
          if (cancelled || seq !== requestSeq.current) return;
          setRows(list);
          setLoadedQuery(query);
          dispatch({ type: "load_success" });
        })
        .catch((error) => {
          if (cancelled || seq !== requestSeq.current) return;
          dispatch({ type: "load_error", error: describeError(error, "Could not list saved sessions") });
        });
    }, SEARCH_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [query, reloadTick, loadImportable]);

  // While a new search is in flight, narrow the previous result client-side for
  // instant feedback; once the server answered for this query its rows are used
  // as-is (the server also matches name/preview fields the rows do not carry).
  const visibleRows = useMemo(
    () => (loadedQuery === query ? rows : filterImportable(rows, query)),
    [rows, loadedQuery, query],
  );
  const groups = useMemo(() => groupImportableByCwd(visibleRows), [visibleRows]);
  const selectedRow = selectedId ? (rows.find((row) => row.id === selectedId) ?? null) : null;
  const target = useMemo(
    () => liveSessions.find((session) => session.id === targetId) ?? liveSessions[0] ?? null,
    [liveSessions, targetId],
  );

  const reload = useCallback(() => setReloadTick((tick) => tick + 1), []);

  const runImport = useCallback(
    async (row: ImportableSession) => {
      if (busy) return;
      setSelectedId(row.id);
      dispatch({ type: "import_start", id: row.id });
      const result = await onImport(row);
      if (result.ok) {
        dispatch({ type: "action_success" });
        return;
      }
      dispatch({ type: "action_error", error: result.error ?? "Could not import the session" });
      reload();
    },
    [busy, onImport, reload],
  );

  const runSwitch = useCallback(async () => {
    if (busy || !selectedRow || !target) return;
    dispatch({ type: "switch_start", id: selectedRow.id });
    const result = await onResumeInto(selectedRow, target);
    if (result.ok) {
      dispatch({ type: "action_success" });
      return;
    }
    dispatch({ type: "action_error", error: result.error ?? "Could not switch session" });
    reload();
  }, [busy, selectedRow, target, onResumeInto, reload]);

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal-card modal-card-wide import-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-dialog-title"
      >
        <div className="modal-head">
          <h2 id="import-dialog-title" className="modal-title">
            Import session
          </h2>
          <div className="modal-spacer" />
          <button
            type="button"
            className="icon-btn"
            aria-label="Refresh saved sessions"
            title="Refresh saved sessions"
            onClick={reload}
            disabled={busy}
          >
            <RefreshIcon size={15} />
          </button>
          <button type="button" className="icon-btn" aria-label="Close" onClick={onClose} disabled={busy}>
            <XIcon size={16} />
          </button>
        </div>
        <p className="modal-text">
          Sessions saved on disk. Import resumes one in a new pi CLI window (tmux session <code>pi-web</code>), or switch
          a live CLI to it. Metadata only — no message preview.
        </p>
        <div className="import-toolbar">
          <input
            className="text-input import-search"
            type="search"
            placeholder="Search title, id, cwd, path…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            disabled={busy}
            autoFocus
            spellCheck={false}
            aria-label="Search saved sessions"
          />
          {flow.phase === "loading" && <span className="spinner import-loading" aria-label="Loading sessions" />}
        </div>
        {flow.error && (
          <div className="modal-error import-error" role="alert">
            {flow.error}
          </div>
        )}
        <div className="import-list" role="listbox" aria-label="Saved sessions" aria-busy={flow.phase === "loading"}>
          {groups.length === 0 ? (
            <div className="import-empty">
              {flow.phase === "loading"
                ? "Loading saved sessions…"
                : query.trim()
                  ? `No sessions match “${query.trim()}”.`
                  : "No saved sessions on disk yet."}
            </div>
          ) : (
            groups.map((group) => (
              <div className="import-group" key={group.cwd}>
                <div className="import-group-head" title={group.cwd}>
                  <span className="import-group-name">{group.project || basename(group.cwd) || group.cwd}</span>
                  <span className="import-group-cwd">{shortCwd(group.cwd)}</span>
                  <span className="import-group-count">{group.rows.length}</span>
                </div>
                {group.rows.map((row) => {
                  const status = importableRowStatus(row);
                  const pending = busy && flow.pendingId === row.id;
                  const selected = selectedId === row.id;
                  return (
                    <div
                      key={row.id}
                      className={`import-row${selected ? " selected" : ""}`}
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        if (!busy) setSelectedId(row.id);
                      }}
                    >
                      <div className="import-row-main">
                        <span className="import-row-title" title={row.title || row.id}>
                          {row.title || "(untitled session)"}
                        </span>
                        <span className="import-row-meta">
                          <span className="import-row-id" title={row.id}>
                            {truncate(row.id, 18)}
                          </span>
                          <span>
                            {row.messageCount} {row.messageCount === 1 ? "msg" : "msgs"}
                          </span>
                          <span>{formatBytes(row.size)}</span>
                          <span title={row.updatedAt}>{formatRelativeTime(row.updatedAt)}</span>
                        </span>
                      </div>
                      <div className="import-row-actions">
                        {status.kind === "live" && (
                          <span className="badge source-live" title="Live in this pi-web daemon">
                            {status.label}
                          </span>
                        )}
                        {status.kind === "foreign" && (
                          <span
                            className="badge source-foreign"
                            title="Another pi process holds this session — close it there first"
                          >
                            {status.label}
                          </span>
                        )}
                        {row.live ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            title="Open this live session"
                            onClick={(event) => {
                              event.stopPropagation();
                              onOpenSession(row.id);
                            }}
                          >
                            Open
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={busy || !status.importable}
                            title={
                              status.kind === "foreign"
                                ? `Already running in terminal pi process ${status.pid ?? "?"} — close it there first`
                                : "Resume this session in a new pi CLI window"
                            }
                            onClick={(event) => {
                              event.stopPropagation();
                              void runImport(row);
                            }}
                          >
                            {pending && flow.phase === "importing" ? (
                              <>
                                <span className="spinner spinner-xs" aria-hidden="true" /> Starting…
                              </>
                            ) : (
                              "Import"
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            ))
          )}
        </div>
        {selectedRow && !selectedRow.live && importableRowStatus(selectedRow).switchable && liveSessions.length > 0 && (
          <div className="import-switch">
            <label className="field import-switch-field">
              <span className="field-label">Resume into a live CLI</span>
              <select
                className="text-input"
                value={target?.id ?? ""}
                onChange={(event) => setTargetId(event.target.value)}
                disabled={busy}
                aria-label="Target live CLI session"
              >
                {liveSessions.map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.title || session.id} · {shortCwd(session.cwd)}
                    {session.pid ? ` · pid ${session.pid}` : ""}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy || !target}
              title="Switch the selected live pi CLI to this session (switch_session)"
              onClick={() => void runSwitch()}
            >
              {busy && flow.phase === "switching" && flow.pendingId === selectedRow.id ? (
                <>
                  <span className="spinner spinner-xs" aria-hidden="true" /> Switching…
                </>
              ) : (
                "Switch session"
              )}
            </button>
          </div>
        )}
        {selectedRow && !selectedRow.live && importableRowStatus(selectedRow).switchable && liveSessions.length === 0 && (
          <span className="field-hint">No live CLI sessions to switch into — Import starts a new tmux window.</span>
        )}
        <div className="modal-actions">
          <span className="import-count">
            {visibleRows.length} {visibleRows.length === 1 ? "session" : "sessions"} · click a row to select it
          </span>
          <div className="modal-spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
