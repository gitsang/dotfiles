import { useEffect, useRef } from "react";
import { Menu } from "lucide-react";
import { IconButton } from "./kit/IconButton.tsx";
import { Btn } from "./kit/Btn.tsx";
import { PluginSlot, useSlotContribution } from "../plugins/Slot.tsx";
import {
  MAIN_VIEW_BACK_CLASS,
  MAIN_VIEW_BACK_LABEL,
  MAIN_VIEW_BODY_CLASS,
  MAIN_VIEW_CLASS,
  MAIN_VIEW_HEADER_CLASS,
  MAIN_VIEW_TITLE_CLASS,
} from "../plugins/mainView.ts";
import type { HostSlotProps } from "../plugins/types.ts";

export interface MainViewProps {
  /** Contribution id of the active `main` contribution. */
  viewId: string;
  /** Slot props handed to the contribution (includes `host.view`). */
  host: HostSlotProps;
  /** Return to the session window (the host "Back to session" button / `Escape`). */
  onClose: () => void;
  /** Toggle the sidebar drawer (narrow layouts: the shell header is replaced too). */
  onMenu: () => void;
}

/**
 * Host-owned main view (`main` slot). While a plugin's main view is active it
 * **replaces the whole session window** — the shell header, the chat view and
 * the composer are not rendered at all; the host renders only a chrome bar
 * (title + `Back to session`, plus the sidebar menu button on narrow layouts)
 * and the plugin's contribution, full width of the main area. Nothing is
 * rendered while the id has no live contribution (plugin unloaded), so the
 * session window comes back instead of an empty takeover.
 *
 * Settings are not in the chrome bar: the sidebar column (and its footer
 * gear) stays mounted next to the takeover on desktop and opens as a drawer
 * from `.menu-btn` on narrow layouts, so the one settings entry stays
 * reachable while a main view is active.
 *
 * The `MAIN_VIEW_*_CLASS` names stay on the elements: they are the plugin-facing
 * hook documented in `PIWEB_PLUGIN_SPEC.md`, and `styles.css` keeps the
 * narrow-layout chrome paddings / safe-area insets on them. Everything else is
 * Tailwind.
 */
export function MainView({ viewId, host, onClose, onMenu }: MainViewProps) {
  const contribution = useSlotContribution("main", viewId);
  const rootRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  // The launcher button that opened the view is unmounted with the session
  // window, so focus would fall back to `<body>`: park it on the host-owned
  // "Back to session" button instead. A contribution that already moved focus
  // into its own body (autofocused input) is left alone.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && root.contains(active)) return;
    backRef.current?.focus();
  }, [viewId]);
  if (!contribution) return null;
  const title = contribution.title ?? contribution.id;

  return (
    <div
      className={`${MAIN_VIEW_CLASS} flex min-h-0 w-full min-w-0 flex-1 flex-col overflow-hidden bg-background`}
      data-main-view={viewId}
      ref={rootRef}
    >
      <header
        className={`${MAIN_VIEW_HEADER_CLASS} flex flex-none items-center gap-2 border-b border-border bg-card px-3.5 py-[9px]`}
      >
        <IconButton
          label="Open sidebar"
          icon={<Menu className="size-[18px]" />}
          className="menu-btn"
          onClick={onMenu}
        />
        <h1
          className={`${MAIN_VIEW_TITLE_CLASS} m-0 min-w-0 flex-auto truncate text-[15px] font-semibold`}
          title={title}
        >
          {title}
        </h1>
        <Btn
          variant="ghost"
          size="sm"
          className={`${MAIN_VIEW_BACK_CLASS} flex-none`}
          title="Back to session (Esc)"
          aria-label={MAIN_VIEW_BACK_LABEL}
          onClick={onClose}
          ref={backRef}
        >
          {MAIN_VIEW_BACK_LABEL}
        </Btn>
      </header>
      <div className={`${MAIN_VIEW_BODY_CLASS} flex min-h-0 min-w-0 flex-1 flex-col overflow-auto`}>
        <PluginSlot name="main" host={host} only={viewId} />
      </div>
    </div>
  );
}
