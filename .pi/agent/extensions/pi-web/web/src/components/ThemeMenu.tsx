import { Menu, MenuItem } from "./Menu.tsx";
import { MonitorIcon, MoonIcon, SunIcon } from "./Icons.tsx";
import { THEME_HINTS, THEME_LABELS, THEME_PREFS, type ThemePref } from "../theme.ts";

const THEME_ICONS = { auto: MonitorIcon, dark: MoonIcon, light: SunIcon } as const;

export interface ThemeMenuProps {
  /** Stored preference (`auto` follows the OS). */
  theme: ThemePref;
  /** Persist + apply a new preference (takes effect immediately). */
  onSelect: (theme: ThemePref) => void;
}

/**
 * Per-browser theme picker: `Auto` (follow the system), `Dark`, or `Light`.
 * Stored in `localStorage` under `pi-web.theme` (see `../theme.ts`). Rendered
 * in the main header and in the main-view chrome bar, so it stays reachable on
 * touch devices (where the keyboard-shortcut panel is hidden) and while a
 * plugin main view (e.g. the kanban board) replaces the session window.
 */
export function ThemeMenu({ theme, onSelect }: ThemeMenuProps) {
  const CurrentIcon = THEME_ICONS[theme];
  return (
    <Menu
      className="theme-menu"
      label={
        <>
          <span className="theme-menu-icon">
            <CurrentIcon size={14} />
          </span>
          <span className="theme-menu-label">{THEME_LABELS[theme]}</span>
        </>
      }
      title={`Theme: ${THEME_LABELS[theme]} — ${THEME_HINTS[theme].toLowerCase()}`}
    >
      {(close) => (
        <>
          {THEME_PREFS.map((pref) => {
            const Icon = THEME_ICONS[pref];
            const active = theme === pref;
            return (
              <MenuItem
                key={pref}
                active={active}
                current={active}
                title={THEME_HINTS[pref]}
                onClick={() => {
                  close();
                  if (!active) onSelect(pref);
                }}
              >
                <span className="menu-item-main theme-menu-option">
                  <Icon size={13} />
                  {THEME_LABELS[pref]}
                </span>
                <span className="menu-item-sub">
                  {THEME_HINTS[pref]}
                  {active && <span className="menu-item-check"> ✓</span>}
                </span>
              </MenuItem>
            );
          })}
        </>
      )}
    </Menu>
  );
}
