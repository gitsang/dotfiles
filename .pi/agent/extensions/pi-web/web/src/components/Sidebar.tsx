import { useCallback, useMemo } from "react";
import type { SessionSummary } from "../types.ts";
import type { ToastKind } from "./Toasts.tsx";
import { PluginSlot } from "../plugins/Slot.tsx";
import { usePluginErrors } from "../plugins/runtime.tsx";
import { findSessionByAgentId } from "../plugins/session.ts";
import type { HostSlotProps } from "../plugins/types.ts";

export interface SidebarProps {
  sessions: SessionSummary[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onToast: (text: string, kind?: ToastKind) => void;
}

/**
 * The sidebar column is the plugin surface: `<aside class="sidebar">` only
 * carries the width/mobile drawer, and everything visible inside it comes from
 * the `sidebar.left` slot.
 */
export function Sidebar({ sessions, selectedId, onSelect, onToast }: SidebarProps) {
  const selectedSummary = useMemo(
    () => sessions.find((session) => session.id === selectedId) ?? null,
    [sessions, selectedId],
  );

  const openSession = useCallback(
    (agentId: string) => {
      const target = findSessionByAgentId(sessions, agentId);
      if (target) onSelect(target.id);
      else onToast(`No session found for agent ${agentId}`, "info");
    },
    [sessions, onSelect, onToast],
  );
  const slotHost = useMemo<HostSlotProps>(
    () => ({
      selectedSession: selectedSummary ? { id: selectedSummary.id, pid: selectedSummary.pid ?? null } : null,
      openSession,
      toast: onToast,
    }),
    [selectedSummary, openSession, onToast],
  );
  const pluginErrors = usePluginErrors();

  return (
    <aside className="sidebar">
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
    </aside>
  );
}
