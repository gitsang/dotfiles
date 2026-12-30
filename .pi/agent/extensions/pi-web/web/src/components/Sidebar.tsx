import { useCallback, useMemo } from "react";
import type { SessionSummary } from "../types.ts";
import type { ToastKind } from "./Toasts.tsx";
import { PluginSlot } from "../plugins/Slot.tsx";
import { usePluginErrors } from "../plugins/runtime.tsx";
import { resolveAgentSession, sessionNotFoundMessage } from "../plugins/session.ts";
import type { HostPanelControls, HostSlotProps, HostViewControls } from "../plugins/types.ts";
import { GearIcon } from "./Icons.tsx";
import { SETTINGS_SHORTCUT_LABEL } from "../settings.ts";

export interface SidebarProps {
  sessions: SessionSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToast: (text: string, kind?: ToastKind) => void;
  /** Open the settings dialog (the one settings entry, bottom-left of the shell). */
  onOpenSettings: () => void;
  /**
   * Force-refresh the session list (`GET /api/sessions`) and return it; used to
   * retry a `host.openSession(agentId)` that misses the cached `sessions`.
   * Without it, a miss is reported straight away.
   */
  onRefreshSessions?: () => Promise<SessionSummary[] | null>;
  /** Right-hand dock panel controls, passed through to slot contributions. */
  panel: HostPanelControls;
  /** Main view controls (replaces the session window), passed through too. */
  view: HostViewControls;
}

/**
 * The sidebar column is the plugin surface: `<aside class="sidebar">` only
 * carries the width/mobile drawer, the host-owned footer with the settings
 * gear, and the `sidebar.actions` (compact button row on top) + `sidebar.left`
 * (workspace) slots.
 */
export function Sidebar({ sessions, selectedId, onSelect, onToast, onRefreshSessions, onOpenSettings, panel, view }: SidebarProps) {
  const selectedSummary = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [sessions, selectedId],
  );

  const openSession = useCallback(
    (agentId: string) => {
      // A miss is usually a stale list (poll interval / hidden tab), so refresh
      // once and retry before telling the user the session is not here.
      void (async () => {
        const target = await resolveAgentSession(sessions, agentId, onRefreshSessions);
        if (target) onSelect(target.id);
        else onToast(sessionNotFoundMessage(agentId), "error");
      })();
    },
    [sessions, onSelect, onToast, onRefreshSessions],
  );
  const slotHost = useMemo<HostSlotProps>(
    () => ({
      selectedSession: selectedSummary ? { id: selectedSummary.id, pid: selectedSummary.pid ?? null } : null,
      openSession,
      toast: onToast,
      panel,
      view,
    }),
    [selectedSummary, openSession, onToast, panel, view],
  );
  const pluginErrors = usePluginErrors();

  return (
    <aside className="sidebar">
      <PluginSlot name="sidebar.actions" host={slotHost} />
      <PluginSlot name="sidebar.left" host={slotHost} />

      {pluginErrors.length > 0 && (
        <div className="plugin-errors" role="status">
          {pluginErrors.map((error, index) => (
            <div className="sidebar-note plugin-error" key={`${error.plugin}:${index}`} title={error.message}>
              {error.plugin === "*" ? "Plugins failed to load" : `Plugin ${error.plugin} failed to load`}
            </div>
          ))}
        </div>
      )}

      {/* Host-owned footer: the only settings entry in the shell. Sits at the
          bottom of the sidebar column (left-bottom of the screen on desktop; at
          the bottom of the drawer on narrow layouts, so it stays reachable
          while a plugin main view replaces the session window). */}
      <div className="sidebar-footer">
        <button
          type="button"
          className="btn btn-ghost btn-sm sidebar-settings-btn"
          aria-label="Settings"
          title={`Settings (${SETTINGS_SHORTCUT_LABEL})`}
          onClick={onOpenSettings}
        >
          <GearIcon size={15} />
          <span className="sidebar-settings-label">Settings</span>
        </button>
      </div>
    </aside>
  );
}
