import { X } from "lucide-react";
import { IconButton } from "./kit/IconButton.tsx";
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
 *
 * `.right-panel` stays as the width / sheet hook (`clamp(320px, --right-panel-w,
 * 60vw)` here, full-screen sheet at ≤900px + the top safe-area inset in
 * `styles.css`). The body is a plain flex column, not a `ScrollArea`: the
 * plugin slot is the scroll container (`.plugin-slot[data-slot="sidebar.right"]`).
 */
export function RightPanel({ panelId, host, onClose }: RightPanelProps) {
  const contribution = useSlotContribution("sidebar.right", panelId ?? undefined);
  if (panelId === null || !contribution) return null;
  const title = contribution.title ?? contribution.id;

  return (
    <aside
      className="right-panel flex w-[clamp(320px,var(--right-panel-w),60vw)] min-h-0 min-w-0 shrink-0 grow-0 flex-col border-l border-border bg-card"
      aria-label={`${title} panel`}
      data-panel={panelId}
    >
      <header className="flex flex-none items-center gap-2 border-b border-border py-2 pr-2 pl-3">
        <h2 className="m-0 min-w-0 flex-auto truncate text-[13px] font-semibold text-foreground" title={title}>
          {title}
        </h2>
        <IconButton
          label="Close panel"
          tooltip="Close panel (Esc)"
          icon={<X />}
          className="flex-none"
          onClick={onClose}
        />
      </header>
      <div className="flex min-h-0 min-w-0 flex-auto flex-col">
        <PluginSlot name="sidebar.right" host={host} only={panelId} />
      </div>
    </aside>
  );
}
