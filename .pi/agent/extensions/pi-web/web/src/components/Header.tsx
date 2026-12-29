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
  onStopDaemon: () => void;
}

export function Header({ summary, conv, conn, hasSelection, onMenu, onStopDaemon }: HeaderProps) {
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
      {source === "daemon" && (
        <div className="header-controls">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onStopDaemon} title="Stop the daemon-owned pi process">
            Stop daemon
          </button>
        </div>
      )}
    </header>
  );
}
