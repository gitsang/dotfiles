import { SettingsRow } from "./SettingsRow.tsx";
import { Btn } from "./kit/Btn.tsx";
import { formatChords, type KeyAction, type ResolvedKeymap } from "../keymap.ts";
import {
  SHORTCUT_ACTIONS,
  SHORTCUT_ACTION_HINTS,
  SHORTCUT_ACTION_LABELS,
  SHORTCUT_PRESETS,
  hasShortcutOverride,
  parseShortcutSelectValue,
  shortcutPresetValue,
  shortcutSelectValue,
  shortcutSourceLabel,
  tuiShortcutSummary,
} from "../settings.ts";

export interface SettingsShortcutsProps {
  keymap: ResolvedKeymap;
  /** Set (or clear with `null`) the per-browser override for one action. */
  onSetOverride: (action: KeyAction, chords: string[] | null) => void;
  onReset: () => void;
}

/** Inline `<code>` chips inside the notes (`~/.pi/agent/keybindings.json`, `pi-web.keymap`). */
const CODE_CLASS =
  "[&_code]:rounded [&_code]:border [&_code]:border-border [&_code]:bg-[var(--code-inline-bg)] [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[11px]";

/** Native `<select>` styled with the shell tokens (keeps the OS picker + type-ahead). */
const SELECT_CLASS =
  "max-w-full min-w-0 rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 max-[820px]:min-h-10";

/**
 * Settings → Shortcuts: per-browser keyboard shortcut overrides. By default
 * every composer action follows the pi TUI keybindings
 * (`<agent-dir>/keybindings.json`, served by the daemon); picking a value here
 * overrides it for this browser only (`pi-web.keymap`).
 *
 * The rows keep a native `<select>` (the OS picker on touch, type-ahead and
 * `Escape`-to-close on desktop — the dialog's Escape rule leaves the key to it),
 * drawn with the shadcn tokens; the action's effective chords + source are the
 * row's mono "keycap" (`SettingsRow` → `current`).
 */
export function SettingsShortcuts({ keymap, onSetOverride, onReset }: SettingsShortcutsProps) {
  const anyOverride = hasShortcutOverride(keymap);
  const tuiSummary = tuiShortcutSummary(keymap);
  return (
    <>
      <div className="flex flex-col gap-0.5 rounded-md border border-border bg-secondary px-2.5 py-2">
        <span className="text-[11px] font-semibold text-muted-foreground">TUI baseline</span>
        <span className="font-mono text-[11px] leading-[1.45] break-words text-faint" title={tuiSummary}>
          {tuiSummary}
        </span>
      </div>
      {SHORTCUT_ACTIONS.map((action) => {
        const effective = keymap[action];
        const value = shortcutSelectValue(keymap, action);
        const presets = SHORTCUT_PRESETS[action];
        // Presets are declared as lowercase specs; the effective bindings are
        // canonical labels (`Ctrl+Enter`), so compare in canonical form.
        const presetValues = presets.map((preset) => shortcutPresetValue(preset));
        const isPreset = presetValues.includes(value);
        return (
          <SettingsRow
            key={action}
            title={SHORTCUT_ACTION_LABELS[action]}
            description={SHORTCUT_ACTION_HINTS[action]}
            current={`${formatChords(effective)} · ${shortcutSourceLabel(keymap, action)}`}
          >
            <select
              className={SELECT_CLASS}
              value={value}
              aria-label={`${SHORTCUT_ACTION_LABELS[action]} shortcut`}
              onChange={(event) => {
                onSetOverride(action, parseShortcutSelectValue(event.target.value));
              }}
            >
              <option value="">Follow TUI ({formatChords(keymap.tui[action])})</option>
              <option value="[]">Unbound</option>
              {presets.map((preset, index) => (
                <option key={presetValues[index]} value={presetValues[index]}>
                  {formatChords(preset)}
                </option>
              ))}
              {value !== "" && value !== "[]" && !isPreset && (
                <option value={value}>{formatChords(effective)} (custom)</option>
              )}
            </select>
          </SettingsRow>
        );
      })}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-border pt-3">
        <span className={`min-w-0 flex-[1_1_200px] text-[11.5px] leading-[1.45] text-faint ${CODE_CLASS}`}>
          “Follow TUI” reads <code>~/.pi/agent/keybindings.json</code>; a pick here overrides it for this browser only
          (<code>pi-web.keymap</code>) and never touches the TUI config.
        </span>
        <Btn
          variant="ghost"
          size="sm"
          disabled={!anyOverride}
          onClick={onReset}
          title="Drop every per-browser override and follow the TUI bindings again"
        >
          Reset to TUI
        </Btn>
      </div>
    </>
  );
}
