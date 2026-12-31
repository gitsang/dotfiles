import type {
  ConnectionState,
  ConversationState,
  SessionSource,
  SessionState,
  SessionSummary,
} from "../types.ts";
import { shortCwd, sourceLabel } from "../format.ts";
import { canCloseSession, isStartingSession } from "../launch.ts";
import { Check, CircleOff, Import, LoaderCircle, Menu, Power, Terminal } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { IconButton } from "./kit/IconButton.tsx";
import { cn } from "@/lib/utils";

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

/** Badge tones for the session source (`live` / `starting` / `foreign`). */
function sourceTone(source: SessionSource): string {
  if (source === "live") return "border-primary-border bg-success-soft text-success";
  if (source === "starting") return "border-warning-border bg-warning-soft text-warning";
  return "border-destructive-border bg-destructive-soft text-destructive-foreground";
}

/**
 * Session-window header: state indicator, title / source / connection badges
 * and the session actions (Import, Start CLI, Close session). Settings live in
 * the settings page (sidebar footer gear), not in the header.
 *
 * `.main-header` / `.header-controls` / `.menu-btn` stay as layout hooks: the
 * narrow layout (`≤820px`) and the safe-area insets are media-query rules in
 * `styles.css` → "Mobile & touch" (the drawer toggle only shows there).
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
      <header className="main-header flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2 border-b border-border bg-card px-3.5 py-[9px]">
        <IconButton
          label="Open sidebar"
          icon={<Menu className="size-[18px]" />}
          className="menu-btn"
          onClick={onMenu}
        />
        <div className="flex min-w-0 grow shrink basis-[200px] flex-col gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <h1 className="m-0 max-w-full truncate text-[14.5px] leading-[1.3] font-semibold">pi-web</h1>
            {offline && (
              <Badge
                variant="secondary"
                className="border-warning-border bg-warning-soft text-[11px] lowercase text-warning"
                title="No network connection — reconnecting when it returns"
              >
                offline
              </Badge>
            )}
          </div>
          <div className="truncate font-mono text-[11px] text-faint">No session selected</div>
        </div>
        <div className="header-controls flex flex-wrap items-center justify-end gap-1.5">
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
  const indicatorTone = busyVisual ? "text-warning" : state === "idle" ? "text-success" : "text-faint";

  return (
    <header className="main-header flex shrink-0 flex-wrap items-center gap-x-2.5 gap-y-2 border-b border-border bg-card px-3.5 py-[9px]">
      <span
        className={cn("inline-flex size-[22px] flex-none items-center justify-center", indicatorTone)}
        role="img"
        aria-label={`Session state: ${stateLabel}`}
        title={starting ? "Session state: starting (waiting for the pi CLI to connect)" : `Session state: ${stateLabel}`}
      >
        {busyVisual ? (
          <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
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
      <div className="flex min-w-0 grow shrink basis-[200px] flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <h1 className="m-0 max-w-full truncate text-[14.5px] leading-[1.3] font-semibold" title={title}>
            {title}
          </h1>
          <Badge
            variant="secondary"
            className={cn("text-[11px] lowercase", sourceTone(source))}
            title={
              starting
                ? "Launching a pi CLI window (tmux session pi-web) — waiting for it to connect"
                : "Live pi CLI session bridged through the pi-web extension"
            }
          >
            {sourceLabel(source)}
          </Badge>
          {offline ? (
            <Badge
              variant="secondary"
              className="border-warning-border bg-warning-soft text-[11px] text-warning"
              title="No network connection — reconnecting when it returns"
            >
              offline
            </Badge>
          ) : (
            conn === "reconnecting" && (
              <Badge variant="secondary" className="border-warning-border bg-warning-soft text-[11px] text-warning">
                reconnecting…
              </Badge>
            )
          )}
          {conn === "connecting" && (
            <Badge variant="secondary" className="border-warning-border bg-warning-soft text-[11px] text-warning">
              connecting…
            </Badge>
          )}
        </div>
        <div className="truncate font-mono text-[11px] text-faint" title={cwd}>
          {cwd ? shortCwd(cwd) : "No working directory"}
        </div>
      </div>
      <div className="header-controls flex flex-wrap items-center justify-end gap-1.5">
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
