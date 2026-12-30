import type {
  ConnectionState,
  ConversationState,
  SessionSource,
  SessionState,
  SessionSummary,
} from "../types.ts";
import { shortCwd, sourceLabel } from "../format.ts";
import { CheckIcon, MenuIcon, OfflineIcon } from "./Icons.tsx";

export interface HeaderProps {
  summary: SessionSummary | null;
  conv: ConversationState | null;
  conn: ConnectionState;
  hasSelection: boolean;
  onMenu: () => void;
  /** Close the selected session: asks a terminal pi to quit, stops a daemon child. */
  onCloseSession: () => void;
  /** Client-side only: drop the selection and its subscriptions (no process touched). */
  onDisconnect: () => void;
}

export function Header({ summary, conv, conn, hasSelection, onMenu, onCloseSession, onDisconnect }: HeaderProps) {
  if (!hasSelection && !conv && !summary) {
    return (
      <header className="main-header main-header-empty">
        <button type="button" className="icon-btn menu-btn" aria-label="Open sidebar" onClick={onMenu}>
          <MenuIcon size={18} />
        </button>
        <div className="header-info">
          <div className="header-title-row">
            <h1 className="header-title">pi-web</h1>
          </div>
          <div className="header-sub">No session selected</div>
        </div>
      </header>
    );
  }

  const state: SessionState = conv?.state ?? summary?.state ?? "offline";
  const compaction = conv?.compaction ?? summary?.compaction ?? null;
  const source: SessionSource = conv?.source ?? summary?.source ?? "history";
  const title = conv?.title || summary?.title || "Untitled session";
  const cwd = conv?.cwd || summary?.cwd || "";
  // History sessions are woken transparently by the first command (prompt /
  // set_model / set_thinking / ...): no explicit Resume button.
  const history = source === "history";
  const stateLabel = compaction ? "compacting" : state;
  const busyVisual = state === "busy" || Boolean(compaction);

  return (
    <header className="main-header">
      <span
        className={`state-indicator state-${stateLabel}`}
        role="img"
        aria-label={`Session state: ${stateLabel}`}
        title={`Session state: ${stateLabel}`}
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
            title={history ? "History session — send a message to wake it automatically" : undefined}
          >
            {sourceLabel(source)}
          </span>
          {conn === "reconnecting" && <span className="badge conn-warn">reconnecting…</span>}
          {conn === "connecting" && <span className="badge conn-warn">connecting…</span>}
        </div>
        <div className="header-sub" title={cwd}>
          {cwd ? shortCwd(cwd) : "No working directory"}
        </div>
      </div>
      <div className="header-controls">
        {(source === "live" || source === "daemon") && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onCloseSession}
            title={
              source === "live"
                ? "Close session (asks the terminal pi to quit)"
                : "Close session (stops the daemon-owned pi process)"
            }
          >
            Close session
          </button>
        )}
        {hasSelection && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onDisconnect}
            title="Disconnect (stop watching this session; the pi process keeps running)"
          >
            Disconnect
          </button>
        )}
      </div>
    </header>
  );
}
