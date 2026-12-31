import { useEffect, useState } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./kit/Tabs.tsx";
import { AppDialog } from "./kit/Dialog.tsx";
import { SettingsAppearance } from "./SettingsAppearance.tsx";
import { SettingsShortcuts } from "./SettingsShortcuts.tsx";
import { SettingsOther } from "./SettingsOther.tsx";
import {
  DEFAULT_SETTINGS_GROUP,
  SETTINGS_GROUPS,
  isSettingsGroupId,
  type SettingsGroupId,
} from "../settings.ts";
import type { KeyAction, ResolvedKeymap } from "../keymap.ts";
import type { LayoutPrefs } from "../layout.ts";
import type { ResolvedTheme, ThemePref } from "../theme.ts";
import type { ConnectionState } from "../types.ts";

/** Same breakpoint as the Tailwind `max-sm:` sheet layout below (40rem). */
const NARROW_TABS_QUERY = "(max-width: 639.98px)";

/** True while the settings dialog is rendered as the phone bottom sheet. */
function useNarrowTabs(): boolean {
  const read = (): boolean =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(NARROW_TABS_QUERY).matches;
  const [narrow, setNarrow] = useState(read);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(NARROW_TABS_QUERY);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return narrow;
}

/** Dialog card box: fixed height, no card padding (the shell owns the rows). */
const DIALOG_CLASS = [
  "grid-rows-[auto_1fr] gap-0 overflow-hidden p-0",
  "w-[min(720px,100%)] max-w-[calc(100%-2rem)] sm:max-w-[720px]",
  "h-[min(600px,calc(var(--app-h,100dvh)-32px))]",
  // ≤640px: full-height bottom sheet (the old `.modal-card.settings-dialog` rule).
  "max-sm:top-auto max-sm:bottom-0 max-sm:h-[calc(var(--app-h,100dvh)-12px)]",
  "max-sm:w-full max-sm:max-w-none max-sm:translate-y-0 max-sm:rounded-t-2xl max-sm:rounded-b-none",
].join(" ");

/** Section nav: a vertical rail on desktop, a horizontal tab row on phones. */
const TAB_LIST_CLASS = [
  "w-[152px] flex-none flex-col items-stretch gap-0.5 rounded-none",
  "border-r border-border bg-transparent p-2.5",
  "max-sm:h-auto max-sm:w-full max-sm:flex-row max-sm:items-center max-sm:gap-1",
  "max-sm:overflow-x-auto max-sm:border-r-0 max-sm:border-b max-sm:p-2",
].join(" ");

const TAB_CLASS = [
  "min-h-8 justify-start gap-2 rounded-md px-2.5 py-1 text-[12.5px] font-medium",
  "text-muted-foreground hover:bg-accent hover:text-foreground",
  "data-active:border-primary-border data-active:bg-primary-soft data-active:text-primary",
  "dark:text-muted-foreground dark:data-active:border-primary-border dark:data-active:bg-primary-soft",
  "dark:data-active:text-primary max-sm:h-auto max-sm:min-h-10",
].join(" ");

/** Panel: the scroll container of one group (Radix hides the inactive ones). */
const PANEL_CLASS = [
  "flex min-h-0 min-w-0 flex-1 flex-col gap-3.5 overflow-y-auto",
  "px-4 pt-3.5 pb-4 outline-none data-[state=inactive]:hidden",
  "focus-visible:shadow-[inset_0_0_0_1px_var(--accent-strong)] max-sm:px-3.5 max-sm:pt-3",
].join(" ");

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
 * Modal behaviour comes from the kit `AppDialog` (Radix `Dialog`):
 * `role="dialog"` + explicit `aria-modal="true"` (the shell's Escape handlers
 * check `[aria-modal="true"]`, so they never close the drawer / dock / main
 * view underneath), `aria-labelledby` → the `Settings` heading, focus moved in
 * on open and back to the button that opened it on close, `Tab` trapped inside
 * and `Escape` closing it (never while a text field or native `<select>` owns
 * the key, and never while a hover tooltip is showing — the tooltip forwards
 * `Escape` to the dialog instead of swallowing it).
 *
 * The three groups are shadcn/Radix `Tabs` (vertical tabs on desktop, the same
 * tabs as a row inside the phone bottom sheet).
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
  const narrowTabs = useNarrowTabs();

  return (
    <AppDialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      titleId="settings-dialog-title"
      title="Settings"
      closeLabel="Close settings"
      className={DIALOG_CLASS}
      headerClassName="flex-none border-b border-border pt-3 pr-2.5 pb-2.5 pl-4"
      bodyClassName="flex min-h-0 min-w-0 flex-col"
    >
      <Tabs
        value={group}
        onValueChange={(next) => {
          if (isSettingsGroupId(next)) setGroup(next);
        }}
        orientation={narrowTabs ? "horizontal" : "vertical"}
        className="flex min-h-0 min-w-0 flex-1 flex-row gap-0 max-sm:flex-col"
      >
        <TabsList aria-label="Settings sections" className={TAB_LIST_CLASS}>
          {SETTINGS_GROUPS.map((entry) => (
            <TabsTrigger key={entry.id} value={entry.id} className={TAB_CLASS}>
              {entry.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {SETTINGS_GROUPS.map((entry) => (
          <TabsContent key={entry.id} value={entry.id} className={PANEL_CLASS}>
            <div className="flex flex-none flex-col gap-0.5">
              <h3 className="text-[13px] font-semibold text-foreground">{entry.label}</h3>
              <p className="text-xs leading-[1.45] text-muted-foreground">{entry.hint}</p>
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
          </TabsContent>
        ))}
      </Tabs>
    </AppDialog>
  );
}
