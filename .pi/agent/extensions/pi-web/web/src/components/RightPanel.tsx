import { XIcon } from "./Icons.tsx";
import { PluginSlot, useSlotContribution } from "../plugins/Slot.tsx";
import type { HostSlotProps } from "../plugins/types.ts";

export interface RightPanelProps {
  /** Contribution id of the open `sidebar.right` panel, or `null` when closed. */
  panelId: string | null;
  /** Slot props handed to the panel contribution (includes `host.panel`). */
  host: HostSlotProps;
  onClose: () => void;
}

/**
 * Host-owned right-hand dock panel. The host renders the chrome (header with the
 * contribution's title and a close button) and the plugin renders the content of
 * its `sidebar.right` contribution. Nothing is rendered while the dock is closed
 * or while the open id has no live contribution (e.g. the plugin was unloaded),
 * so a closed dock never leaves an empty column behind.
 */
export function RightPanel({ panelId, host, onClose }: RightPanelProps) {
  const contribution = useSlotContribution("sidebar.right", panelId ?? undefined);
  if (panelId === null || !contribution) return null;
  const title = contribution.title ?? contribution.id;

  return (
    <aside className="right-panel" aria-label={`${title} panel`} data-panel={panelId}>
      <header className="right-panel-header">
        <h2 className="right-panel-title" title={title}>
          {title}
        </h2>
        <button
          type="button"
          className="icon-btn right-panel-close"
          aria-label="Close panel"
          title="Close panel (Esc)"
          onClick={onClose}
        >
          <XIcon size={14} />
        </button>
      </header>
      <div className="right-panel-body">
        <PluginSlot name="sidebar.right" host={host} only={panelId} />
      </div>
    </aside>
  );
}
