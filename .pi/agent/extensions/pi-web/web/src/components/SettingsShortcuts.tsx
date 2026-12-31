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

/**
 * Settings → Shortcuts: per-browser keyboard shortcut overrides. By default
 * every composer action follows the pi TUI keybindings
 * (`<agent-dir>/keybindings.json`, served by the daemon); picking a value here
 * overrides it for this browser only (`pi-web.keymap`).
 */
export function SettingsShortcuts({ keymap, onSetOverride, onReset }: SettingsShortcutsProps) {
  const anyOverride = hasShortcutOverride(keymap);
  const tuiSummary = tuiShortcutSummary(keymap);
  return (
    <>
      <div className="settings-tui-summary">
        <span className="settings-tui-label">TUI baseline</span>
        <span className="settings-tui-value" title={tuiSummary}>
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
              className="settings-select"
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
      <div className="settings-foot">
        <span className="settings-note">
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
