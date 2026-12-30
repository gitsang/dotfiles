import type {
  ConnectionState,
  ConversationState,
  SessionSource,
  SessionState,
  SessionSummary,
} from "../types.ts";
import { shortCwd, sourceLabel } from "../format.ts";
import { canCloseSession, isStartingSession } from "../launch.ts";
import { CheckIcon, MenuIcon, OfflineIcon } from "./Icons.tsx";
import { ThemeMenu } from "./ThemeMenu.tsx";
import type { ThemePref } from "../theme.ts";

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
  /** Stored theme preference (`auto` follows the OS). */
  theme: ThemePref;
  onThemeChange: (theme: ThemePref) => void;
}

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
  theme,
  onThemeChange,
}: HeaderProps) {
  if (!hasSelection && !conv && !summary) {
    return (
      <header className="main-header main-header-empty">
        <button type="button" className="icon-btn menu-btn" aria-label="Open sidebar" onClick={onMenu}>
          <MenuIcon size={18} />
        </button>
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
          <ThemeMenu theme={theme} onSelect={onThemeChange} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={onImport} title="Import a saved session from disk">
            Import
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={onStartCli} title="Start a new pi CLI in tmux">
            Start CLI
          </button>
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
          <CheckIcon size={14} />
        ) : (
          <OfflineIcon size={14} />
        )}
      </span>
      <button type="button" className="icon-btn menu-btn" aria-label="Open sidebar" onClick={onMenu}>
        <MenuIcon size={18} />
      </button>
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
        <ThemeMenu theme={theme} onSelect={onThemeChange} />
        <button type="button" className="btn btn-ghost btn-sm" onClick={onImport} title="Import a saved session from disk">
          Import
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onStartCli} title="Start a new pi CLI in tmux">
          Start CLI
        </button>
        {canCloseSession(summary ?? (conv ? { source: conv.source } : null)) && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onCloseSession}
            title="Close session (asks the terminal pi to quit)"
          >
            Close session
          </button>
        )}
      </div>
    </header>
  );
}
