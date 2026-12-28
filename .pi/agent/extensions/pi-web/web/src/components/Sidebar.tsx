import { useMemo, useState } from "react";
import type { SessionSummary } from "../types.ts";
import { basename, formatRelativeTime, shortCwd, sourceLabel, truncate } from "../format.ts";
import type { ToastKind } from "./Toasts.tsx";
import { ChevronIcon, LogoutIcon, PlusIcon } from "./Icons.tsx";
import { PanelHost } from "./PanelHost.tsx";

export interface SidebarProps {
  sessions: SessionSummary[];
  sessionsLoaded: boolean;
  daemonReachable: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onNewSession: () => void;
  onLogout: () => void;
  onToast: (text: string, kind?: ToastKind) => void;
}

interface SessionGroup {
  project: string;
  sessions: SessionSummary[];
}

/** Group sessions by `project` (preserving server order inside each group). */
export function groupSessions(sessions: SessionSummary[]): SessionGroup[] {
  const groups = new Map<string, SessionSummary[]>();
  for (const session of sessions) {
    const project = session.project || basename(session.cwd) || "sessions";
    const bucket = groups.get(project);
    if (bucket) bucket.push(session);
    else groups.set(project, [session]);
  }
  return Array.from(groups.entries()).map(([project, list]) => ({ project, sessions: list }));
}

/** Client-side session filter over title, cwd, project, id and model. */
export function filterSessions(sessions: SessionSummary[], query: string): SessionSummary[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return sessions;
  return sessions.filter((session) => {
    const haystack = [
      session.title,
      session.cwd,
      session.project,
      session.id,
      session.model ? `${session.model.provider}/${session.model.id}` : "",
    ];
    return haystack.some((value) => typeof value === "string" && value.toLowerCase().includes(needle));
  });
}

function SessionRow({
  session,
  selected,
  onSelect,
}: {
  session: SessionSummary;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  return (
    <button
      type="button"
      className={`session-row${selected ? " selected" : ""}`}
      onClick={() => onSelect(session.id)}
      title={`${session.title || "(untitled)"}\n${session.cwd}`}
      aria-current={selected ? "true" : undefined}
    >
      <span className={`status-dot ${session.state}`} aria-label={`state: ${session.state}`} />
      <span className="session-main">
        <span className="session-title">{session.title || "(untitled)"}</span>
        <span className="session-meta">
          <span className={`badge badge-sm source-${session.source}`}>{sourceLabel(session.source)}</span>
          <span className="session-cwd">{shortCwd(session.cwd)}</span>
          <span className="session-time">{formatRelativeTime(session.updatedAt)}</span>
        </span>
        {session.error && <span className="session-error">{truncate(session.error, 90)}</span>}
      </span>
    </button>
  );
}

export function Sidebar({
  sessions,
  sessionsLoaded,
  daemonReachable,
  selectedId,
  onSelect,
  onNewSession,
  onLogout,
  onToast,
}: SidebarProps) {
  const [filter, setFilter] = useState("");
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());

  const filtered = useMemo(() => filterSessions(sessions, filter), [sessions, filter]);
  const groups = useMemo(() => groupSessions(filtered), [filtered]);
  const selectedSummary = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [sessions, selectedId],
  );
  const filtering = filter.trim().length > 0;

  const toggleGroup = (project: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(project)) next.delete(project);
      else next.add(project);
      return next;
    });
  };

  return (
    <aside className="sidebar">
      <div className="sidebar-head">
        <div className="brand">
          <span className="brand-mark">π</span>
          <span className="brand-name">pi-web</span>
        </div>
        <button type="button" className="icon-btn" title="Log out" aria-label="Log out" onClick={onLogout}>
          <LogoutIcon size={16} />
        </button>
      </div>

      <div className="sidebar-tools">
        <button type="button" className="btn btn-primary btn-block" onClick={onNewSession}>
          <PlusIcon size={15} /> New session
        </button>
        <input
          className="text-input filter-input"
          type="search"
          placeholder="Filter sessions…"
          aria-label="Filter sessions"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
          spellCheck={false}
          autoComplete="off"
        />
      </div>

      <div className="sessions-scroll">
        {!sessionsLoaded && <div className="sidebar-note">Loading sessions…</div>}
        {sessionsLoaded && sessions.length === 0 && <div className="sidebar-note">No sessions yet.</div>}
        {sessionsLoaded && sessions.length > 0 && filtered.length === 0 && (
          <div className="sidebar-note">No sessions match “{truncate(filter.trim(), 24)}”.</div>
        )}
        {groups.map((group) => {
          const isCollapsed = collapsed.has(group.project) && !filtering;
          return (
            <section className="session-group" key={group.project}>
              <button
                type="button"
                className="group-head"
                onClick={() => toggleGroup(group.project)}
                aria-expanded={!isCollapsed}
              >
                <ChevronIcon open={!isCollapsed} size={12} />
                <span className="group-name">{group.project}</span>
                <span className="group-count">{group.sessions.length}</span>
              </button>
              {!isCollapsed && (
                <div className="group-rows">
                  {group.sessions.map((session) => (
                    <SessionRow
                      key={session.id}
                      session={session}
                      selected={session.id === selectedId}
                      onSelect={onSelect}
                    />
                  ))}
                </div>
              )}
            </section>
          );
        })}
        {!daemonReachable && <div className="sidebar-warn">Daemon unreachable — retrying…</div>}
      </div>

      <PanelHost
        sessions={sessions}
        selectedSession={selectedSummary}
        onSelectSession={onSelect}
        onToast={onToast}
      />
    </aside>
  );
}
