import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { XIcon } from "./Icons.tsx";
import { SettingsAppearance } from "./SettingsAppearance.tsx";
import { SettingsShortcuts } from "./SettingsShortcuts.tsx";
import { SettingsOther } from "./SettingsOther.tsx";
import {
  DEFAULT_SETTINGS_GROUP,
  SETTINGS_GROUPS,
  type SettingsGroupId,
} from "../settings.ts";
import type { KeyAction, ResolvedKeymap } from "../keymap.ts";
import type { LayoutPrefs } from "../layout.ts";
import type { ResolvedTheme, ThemePref } from "../theme.ts";
import type { ConnectionState } from "../types.ts";

/** Elements the Tab trap cycles through inside the dialog. */
const FOCUSABLE_SELECTOR = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

export interface SettingsDialogProps {
  onClose: () => void;
  /** Stored theme preference (`auto` follows the OS). */
  theme: ThemePref;
  /** Applied theme after resolving `auto` (`data-theme`). */
  resolvedTheme: ResolvedTheme;
  onThemeChange: (theme: ThemePref) => void;
  /** Effective composer keybindings (TUI baseline + per-browser overrides). */
  keymap: ResolvedKeymap;
  /** Pick (or clear with `null`) a per-browser override for one shortcut action. */
  onSetKeybindingOverride: (action: KeyAction, chords: string[] | null) => void;
  onResetKeybindings: () => void;
  /** Current column widths (`pi-web.layout`) + reset to the defaults. */
  layout: LayoutPrefs;
  onResetLayout: () => void;
  /** Connection state of the selected session (read-only row). */
  conn: ConnectionState;
  offline?: boolean;
}

/**
 * The one settings page of pi-web. Opened from the sidebar footer gear or
 * `Ctrl+,`; every per-browser preference lives in exactly one of its three
 * sections (nothing else in the shell opens a settings menu):
 *
 *  - **Appearance** — Auto / Dark / Light theme (`pi-web.theme`).
 *  - **Shortcuts** — composer keybindings, TUI baseline + web overrides
 *    (`pi-web.keymap`).
 *  - **Other** — column widths reset (`pi-web.layout`), local storage keys and
 *    the read-only connection state.
 *
 * Modal behaviour: `role="dialog"` + `aria-modal="true"` (the shell's Escape
 * handlers check `[aria-modal="true"]`, so they never close the drawer / dock /
 * main view underneath this dialog), focus moves into the dialog on open and
 * back to the button that opened it on close, `Tab` cycles inside the dialog,
 * and `Escape` closes it (never while a text field or select owns the key).
 */
export function SettingsDialog({
  onClose,
  theme,
  resolvedTheme,
  onThemeChange,
  keymap,
  onSetKeybindingOverride,
  onResetKeybindings,
  layout,
  onResetLayout,
  conn,
  offline = false,
}: SettingsDialogProps) {
  const [group, setGroup] = useState<SettingsGroupId>(DEFAULT_SETTINGS_GROUP);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const tabsRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Focus moves into the dialog on open and returns to the button that opened
  // it (sidebar gear / composer) when the dialog closes.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (opener && opener.isConnected) opener.focus();
    };
  }, []);

  // Escape closes the dialog. A native `<select>` / text field keeps the key
  // for itself (closing its own popup), and `defaultPrevented` means someone
  // inside already handled it.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || /^(input|textarea|select)$/i.test(target.tagName))) return;
      event.preventDefault();
      onCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  /** Tab / Shift+Tab wrap inside the dialog instead of leaving it. */
  const onDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const root = dialogRef.current;
    if (!root) return;
    const focusables = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (node) => !node.hasAttribute("disabled") && node.tabIndex >= 0 && node.getClientRects().length > 0,
    );
    if (focusables.length === 0) {
      event.preventDefault();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || active === root) {
        event.preventDefault();
        last.focus();
      }
      return;
    }
    if (active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  /** Arrow keys move between the section tabs (roving tabindex, no extra stops). */
  const onTabListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = SETTINGS_GROUPS.findIndex((entry) => entry.id === group);
    let next = -1;
    if (event.key === "ArrowDown" || event.key === "ArrowRight") next = (index + 1) % SETTINGS_GROUPS.length;
    else if (event.key === "ArrowUp" || event.key === "ArrowLeft")
      next = (index - 1 + SETTINGS_GROUPS.length) % SETTINGS_GROUPS.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = SETTINGS_GROUPS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const id = SETTINGS_GROUPS[next].id;
    setGroup(id);
    tabsRef.current?.querySelector<HTMLButtonElement>(`#settings-tab-${id}`)?.focus();
  };

  return (
    <div className="modal-backdrop" role="presentation">
      <div
        className="modal-card modal-card-wide settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        tabIndex={-1}
        ref={dialogRef}
        onKeyDown={onDialogKeyDown}
      >
        <div className="modal-head settings-head">
          <h2 id="settings-dialog-title" className="modal-title">
            Settings
          </h2>
          <div className="modal-spacer" />
          <button
            type="button"
            className="icon-btn"
            aria-label="Close settings"
            title="Close settings (Esc)"
            onClick={onClose}
          >
            <XIcon size={16} />
          </button>
        </div>
        <div className="settings-body">
          <div
            className="settings-nav"
            role="tablist"
            aria-orientation="vertical"
            aria-label="Settings sections"
            ref={tabsRef}
            onKeyDown={onTabListKeyDown}
          >
            {SETTINGS_GROUPS.map((entry) => {
              const active = entry.id === group;
              return (
                <button
                  key={entry.id}
                  type="button"
                  role="tab"
                  id={`settings-tab-${entry.id}`}
                  className={`settings-tab${active ? " active" : ""}`}
                  aria-selected={active}
                  aria-controls={`settings-panel-${entry.id}`}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setGroup(entry.id)}
                >
                  {entry.label}
                </button>
              );
            })}
          </div>
          {SETTINGS_GROUPS.map((entry) => (
            <div
              key={entry.id}
              className="settings-panel"
              role="tabpanel"
              id={`settings-panel-${entry.id}`}
              aria-labelledby={`settings-tab-${entry.id}`}
              hidden={entry.id !== group}
              tabIndex={0}
            >
              <div className="settings-panel-head">
                <h3 className="settings-panel-title">{entry.label}</h3>
                <p className="settings-panel-hint">{entry.hint}</p>
              </div>
              {entry.id === "appearance" && (
                <SettingsAppearance theme={theme} resolved={resolvedTheme} onThemeChange={onThemeChange} />
              )}
              {entry.id === "shortcuts" && (
                <SettingsShortcuts keymap={keymap} onSetOverride={onSetKeybindingOverride} onReset={onResetKeybindings} />
              )}
              {entry.id === "other" && (
                <SettingsOther layout={layout} onResetLayout={onResetLayout} conn={conn} offline={offline} />
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
