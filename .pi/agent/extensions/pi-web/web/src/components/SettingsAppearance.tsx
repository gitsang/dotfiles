import { Check, Monitor, Moon, Sun } from "lucide-react";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { SettingsRow } from "./SettingsRow.tsx";
import {
  THEME_HINTS,
  THEME_LABELS,
  THEME_PREFS,
  isThemePref,
  type ResolvedTheme,
  type ThemePref,
} from "../theme.ts";

const THEME_ICONS = { auto: Monitor, dark: Moon, light: Sun } as const;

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
 *
 * The picker is a shadcn/Radix `RadioGroup`: each option is a `RadioGroupItem`
 * inside a `<Label>` card (icon + label + hint + check), so arrow keys move the
 * selection, the group is announced as a radiogroup, and clicking anywhere on
 * the card picks the option.
 */
export function SettingsAppearance({ theme, resolved, onThemeChange }: SettingsAppearanceProps) {
  return (
    <SettingsRow
      title="Theme"
      description="Applies to the whole shell at once; plugins follow the same CSS variables. Auto tracks the OS light/dark preference live; Dark / Light override it."
      current={theme === "auto" ? `${THEME_LABELS[theme]} (${resolved})` : THEME_LABELS[theme]}
    >
      <RadioGroup
        value={theme}
        onValueChange={(next) => {
          if (!isThemePref(next) || next === theme) return;
          onThemeChange(next);
        }}
        aria-label="Theme"
        className="flex w-full flex-col gap-1.5"
      >
        {THEME_PREFS.map((pref) => {
          const Icon = THEME_ICONS[pref];
          const active = theme === pref;
          return (
            <Label
              key={pref}
              htmlFor={`settings-theme-${pref}`}
              title={THEME_HINTS[pref]}
              data-active={active}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2.5 rounded-md border border-border bg-secondary px-2.5 py-2 text-left transition-colors",
                "hover:border-input hover:bg-accent",
                "data-active:border-primary-strong data-active:bg-primary-soft",
                "max-[820px]:min-h-10",
              )}
            >
              <RadioGroupItem id={`settings-theme-${pref}`} value={pref} className="shrink-0" />
              <Icon
                className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")}
                aria-hidden="true"
              />
              <span className="flex min-w-0 flex-1 flex-col gap-px">
                <span className="text-[12.5px] leading-tight font-semibold text-foreground">{THEME_LABELS[pref]}</span>
                <span className="text-[11px] leading-tight text-muted-foreground">{THEME_HINTS[pref]}</span>
              </span>
              {active && <Check className="size-3.5 shrink-0 text-primary" aria-hidden="true" />}
            </Label>
          );
        })}
      </RadioGroup>
    </SettingsRow>
  );
}
