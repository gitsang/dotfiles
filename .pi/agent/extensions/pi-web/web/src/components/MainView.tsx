import { useEffect, useRef } from "react";
import { MenuIcon } from "./Icons.tsx";
import { ThemeMenu } from "./ThemeMenu.tsx";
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
import type { ThemePref } from "../theme.ts";

export interface MainViewProps {
  /** Contribution id of the active `main` contribution. */
  viewId: string;
  /** Slot props handed to the contribution (includes `host.view`). */
  host: HostSlotProps;
  /** Return to the session window (the host "Back to session" button / `Escape`). */
  onClose: () => void;
  /** Toggle the sidebar drawer (narrow layouts: the shell header is replaced too). */
  onMenu: () => void;
  /** Stored theme preference (the shell header is not rendered in a main view). */
  theme: ThemePref;
  onThemeChange: (theme: ThemePref) => void;
}

/**
 * Host-owned main view (`main` slot). While a plugin's main view is active it
 * **replaces the whole session window** — the shell header, the chat view and
 * the composer are not rendered at all; the host renders only a chrome bar
 * (title + `Back to session`, plus the sidebar menu button on narrow layouts)
 * and the plugin's contribution, full width of the main area. Nothing is
 * rendered while the id has no live contribution (plugin unloaded), so the
 * session window comes back instead of an empty takeover.
 */
export function MainView({ viewId, host, onClose, onMenu, theme, onThemeChange }: MainViewProps) {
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
    <div className={MAIN_VIEW_CLASS} data-main-view={viewId} ref={rootRef}>
      <header className={MAIN_VIEW_HEADER_CLASS}>
        <button type="button" className="icon-btn menu-btn" aria-label="Open sidebar" onClick={onMenu}>
          <MenuIcon size={18} />
        </button>
        <h1 className={MAIN_VIEW_TITLE_CLASS} title={title}>
          {title}
        </h1>
        <ThemeMenu theme={theme} onSelect={onThemeChange} />
        <button
          type="button"
          className={`btn btn-ghost btn-sm ${MAIN_VIEW_BACK_CLASS}`}
          title="Back to session (Esc)"
          aria-label={MAIN_VIEW_BACK_LABEL}
          onClick={onClose}
          ref={backRef}
        >
          {MAIN_VIEW_BACK_LABEL}
        </button>
      </header>
      <div className={MAIN_VIEW_BODY_CLASS}>
        <PluginSlot name="main" host={host} only={viewId} />
      </div>
    </div>
  );
}
