import type {
  ConnectionState,
  ConversationState,
  SessionSource,
  SessionState,
  SessionSummary,
} from "../types.ts";
import { shortCwd, sourceLabel } from "../format.ts";
import { canCloseSession, isStartingSession } from "../launch.ts";
import { Check, CircleOff, Import, Menu, Power, Terminal } from "lucide-react";
import { IconButton } from "./kit/IconButton.tsx";

export interface HeaderProps {
  summary: SessionSummary | null;
  conv: ConversationState | null;
  conn: ConnectionState;
  /** `navigator.onLine === false`: the browser reports no network at all. */
  offline?: boolean;
  hasSelection: boolean;
  onMenu: () => void;
  /** Open the Start CLI dialog (`POST /api/cli`). */
  onStartCli: () => void;
  /** Open the Import session dialog (`GET /api/sessions/importable`). */
  onImport: () => void;
  /** Close the selected live session: asks the terminal pi to quit (`POST .../close`). */
  onCloseSession: () => void;
}

/**
 * Session-window header: state indicator, title / source / connection badges
 * and the session actions (Import, Start CLI, Close session). Settings live in
 * the settings page (sidebar footer gear), not in the header.
 */
export function Header({
  summary,
  conv,
  conn,
  offline = false,
  hasSelection,
  onMenu,
  onStartCli,
  onImport,
  onCloseSession,
}: HeaderProps) {
  if (!hasSelection && !conv && !summary) {
    return (
      <header className="main-header main-header-empty">
        <IconButton
          label="Open sidebar"
          icon={<Menu className="size-[18px]" />}
          className="menu-btn"
          onClick={onMenu}
        />
        <div className="header-info">
          <div className="header-title-row">
            <h1 className="header-title">pi-web</h1>
            {offline && (
              <span className="badge conn-warn" title="No network connection — reconnecting when it returns">
                offline
              </span>
            )}
          </div>
          <div className="header-sub">No session selected</div>
        </div>
        <div className="header-controls">
          <IconButton
            label="Import session"
            tooltip="Import a saved session from disk"
            icon={<Import />}
            onClick={onImport}
          />
          <IconButton
            label="Start CLI"
            tooltip="Start a new pi CLI in tmux"
            variant="default"
            icon={<Terminal />}
            onClick={onStartCli}
          />
        </div>
      </header>
    );
  }

  const state: SessionState = conv?.state ?? summary?.state ?? "idle";
  const compaction = conv?.compaction ?? summary?.compaction ?? null;
  const source: SessionSource = conv?.source ?? summary?.source ?? "live";
  const starting = isStartingSession(summary) || source === "starting";
  const title = conv?.title || summary?.title || "Untitled session";
  const cwd = conv?.cwd || summary?.cwd || "";
  const stateLabel = compaction ? "compacting" : starting ? "starting" : state;
  const busyVisual = state === "busy" || Boolean(compaction) || starting;

  return (
    <header className="main-header">
      <span
        className={`state-indicator state-${stateLabel}`}
        role="img"
        aria-label={`Session state: ${stateLabel}`}
        title={starting ? "Session state: starting (waiting for the pi CLI to connect)" : `Session state: ${stateLabel}`}
      >
        {busyVisual ? (
          <span className="spinner spinner-xs" aria-hidden="true" />
        ) : state === "idle" ? (
          <Check size={14} aria-hidden="true" />
        ) : (
          <CircleOff size={14} aria-hidden="true" />
        )}
      </span>
      <IconButton
        label="Open sidebar"
        icon={<Menu className="size-[18px]" />}
        className="menu-btn"
        onClick={onMenu}
      />
      <div className="header-info">
        <div className="header-title-row">
          <h1 className="header-title" title={title}>
            {title}
          </h1>
          <span
            className={`badge source-${source}`}
            title={
              starting
                ? "Launching a pi CLI window (tmux session pi-web) — waiting for it to connect"
                : "Live pi CLI session bridged through the pi-web extension"
            }
          >
            {sourceLabel(source)}
          </span>
          {offline ? (
            <span className="badge conn-warn" title="No network connection — reconnecting when it returns">
              offline
            </span>
          ) : (
            conn === "reconnecting" && <span className="badge conn-warn">reconnecting…</span>
          )}
          {conn === "connecting" && <span className="badge conn-warn">connecting…</span>}
        </div>
        <div className="header-sub" title={cwd}>
          {cwd ? shortCwd(cwd) : "No working directory"}
        </div>
      </div>
      <div className="header-controls">
        <IconButton
          label="Import session"
          tooltip="Import a saved session from disk"
          icon={<Import />}
          onClick={onImport}
        />
        <IconButton
          label="Start CLI"
          tooltip="Start a new pi CLI in tmux"
          icon={<Terminal />}
          onClick={onStartCli}
        />
        {canCloseSession(summary ?? (conv ? { source: conv.source } : null)) && (
          <IconButton
            label="Close session"
            tooltip="Close session (asks the terminal pi to quit)"
            icon={<Power />}
            onClick={onCloseSession}
          />
        )}
      </div>
    </header>
  );
}
