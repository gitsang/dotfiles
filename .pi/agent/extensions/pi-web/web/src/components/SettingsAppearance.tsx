import { CheckIcon, MonitorIcon, MoonIcon, SunIcon } from "./Icons.tsx";
import { SettingsRow } from "./SettingsRow.tsx";
import { THEME_HINTS, THEME_LABELS, THEME_PREFS, type ResolvedTheme, type ThemePref } from "../theme.ts";

const THEME_ICONS = { auto: MonitorIcon, dark: MoonIcon, light: SunIcon } as const;

export interface SettingsAppearanceProps {
  /** Stored preference (`auto` follows the OS). */
  theme: ThemePref;
  /** Applied theme after resolving `auto` against the OS (`data-theme`). */
  resolved: ResolvedTheme;
  /** Persist + apply a new preference (takes effect immediately). */
  onThemeChange: (theme: ThemePref) => void;
}

/**
 * Settings → Appearance: the three-way per-browser theme picker (`Auto` /
 * `Dark` / `Light`, `pi-web.theme`). Picking an option takes effect
 * immediately — no reload, no Save button.
 */
export function SettingsAppearance({ theme, resolved, onThemeChange }: SettingsAppearanceProps) {
  return (
    <SettingsRow
      title="Theme"
      description="Applies to the whole shell at once; plugins follow the same CSS variables. Auto tracks the OS light/dark preference live; Dark / Light override it."
      current={theme === "auto" ? `${THEME_LABELS[theme]} (${resolved})` : THEME_LABELS[theme]}
    >
      <div className="settings-theme-options" role="radiogroup" aria-label="Theme">
        {THEME_PREFS.map((pref) => {
          const Icon = THEME_ICONS[pref];
          const active = theme === pref;
          return (
            <button
              key={pref}
              type="button"
              role="radio"
              aria-checked={active}
              className={`settings-theme-option${active ? " active" : ""}`}
              title={THEME_HINTS[pref]}
              onClick={() => {
                if (!active) onThemeChange(pref);
              }}
            >
              <span className="settings-theme-icon">
                <Icon size={15} />
              </span>
              <span className="settings-theme-text">
                <span className="settings-theme-label">{THEME_LABELS[pref]}</span>
                <span className="settings-theme-hint">{THEME_HINTS[pref]}</span>
              </span>
              {active && (
                <span className="settings-theme-check" aria-hidden="true">
                  <CheckIcon size={14} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    </SettingsRow>
  );
}
