import { SettingsRow } from "./SettingsRow.tsx";
import { Btn } from "./kit/Btn.tsx";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { DEFAULT_CHAT_WIDTH, DEFAULT_SIDEBAR_WIDTH, isDefaultLayout, type LayoutPrefs } from "../layout.ts";
import { LOCAL_STORAGE_KEYS, settingsStorage, storedPreferenceKeys } from "../settings.ts";
import type { ConnectionState } from "../types.ts";

export interface SettingsOtherProps {
  /** Current column widths (`pi-web.layout`); also draggable on their handles. */
  layout: LayoutPrefs;
  /** Restore the default widths (300px sidebar / 920px chat column). */
  onResetLayout: () => void;
  /** Connection state of the selected session (read-only). */
  conn: ConnectionState;
  /** `navigator.onLine === false`: the browser reports no network at all. */
  offline?: boolean;
}

/**
 * Settings → Other: the remaining per-browser state. Column widths can be
 * reset here; the storage-key list and the connection state are read-only
 * (pi-web has no `/api/settings` route — every preference lives in this
 * browser's `localStorage`).
 */
export function SettingsOther({ layout, onResetLayout, conn, offline = false }: SettingsOtherProps) {
  const stored = storedPreferenceKeys(settingsStorage());
  const defaultLayout = isDefaultLayout(layout);
  return (
    <>
      <SettingsRow
        title="Column widths"
        description={`Sidebar and chat column widths — also draggable from the resizer handles in the shell. Reset restores the defaults (${DEFAULT_SIDEBAR_WIDTH}px sidebar / ${DEFAULT_CHAT_WIDTH}px chat column).`}
        current={`Sidebar ${layout.sidebarWidth}px · Chat ${layout.chatWidth}px`}
      >
        <Btn
          variant="ghost"
          size="sm"
          disabled={defaultLayout}
          onClick={onResetLayout}
          title="Reset the sidebar and chat column to their default widths"
        >
          Reset layout
        </Btn>
      </SettingsRow>
      <SettingsRow
        title="Local browser storage"
        description="Every pi-web preference is stored in this browser's localStorage — the daemon stores none of them. Change theme, shortcuts and layout in their groups above; the keys below are the ones this browser currently holds."
        current={stored.length === 0 ? "no keys stored" : `${stored.length} of ${LOCAL_STORAGE_KEYS.length} keys stored`}
      >
        <ul className="flex flex-wrap gap-1.5 p-0">
          {LOCAL_STORAGE_KEYS.map((key) => {
            const present = stored.includes(key);
            return (
              <li key={key}>
                {/* shadcn `Badge`; `data-stored` marks the keys this browser holds. */}
                <Badge
                  variant="outline"
                  data-stored={present}
                  className={cn(
                    "h-auto rounded-full px-2 py-0.5 font-mono text-[10.5px] font-normal",
                    present
                      ? "border-primary-border bg-primary-soft text-primary"
                      : "border-border bg-secondary text-faint",
                  )}
                  title={present ? `${key} is stored in this browser` : `${key} is not stored (default)`}
                >
                  {key}
                </Badge>
              </li>
            );
          })}
        </ul>
      </SettingsRow>
      <SettingsRow
        title="Connection"
        description="Daemon connection state of the selected session (read-only)."
        current={offline ? "offline" : conn}
      />
    </>
  );
}
