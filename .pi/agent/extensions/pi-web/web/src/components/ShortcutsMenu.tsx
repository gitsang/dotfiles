import type { KeyAction, ResolvedKeymap } from "../keymap.ts";
import { formatChord, formatChords } from "../keymap.ts";
import { Menu } from "./Menu.tsx";
import { GearIcon } from "./Icons.tsx";

/** Common single-chord presets offered in the per-browser shortcut panel. */
const PRESETS: Record<KeyAction, string[][]> = {
  submit: [["enter"], ["ctrl+enter"], ["super+enter"], ["ctrl+s"], ["alt+enter"], ["shift+enter"], ["ctrl+j"]],
  newline: [["shift+enter"], ["ctrl+j"], ["enter"], ["ctrl+enter"], ["alt+enter"], ["super+enter"]],
  interrupt: [["escape"], ["ctrl+c"], ["ctrl+enter"]],
};

const ACTION_LABELS: Record<KeyAction, string> = {
  submit: "Send",
  newline: "Newline",
  interrupt: "Stop",
};

const ACTIONS: KeyAction[] = ["submit", "newline", "interrupt"];

export interface ShortcutsMenuProps {
  keymap: ResolvedKeymap;
  /** Set (or clear with `null`) the per-browser override for one action. */
  onSetOverride: (action: KeyAction, chords: string[] | null) => void;
  onReset: () => void;
}

/**
 * Per-browser keyboard shortcut overrides. By default every action follows the
 * pi TUI keybindings (`<agent-dir>/keybindings.json`, served by the daemon);
 * picking a value here overrides it for this browser only.
 */
export function ShortcutsMenu({ keymap, onSetOverride, onReset }: ShortcutsMenuProps) {
  const anyOverride = ACTIONS.some((action) => keymap.sources[action] === "web");
  const tuiSummary = ACTIONS.map((action) => `${ACTION_LABELS[action]} ${formatChords(keymap.tui[action])}`).join(" · ");
  return (
    <Menu
      className="shortcuts-menu"
      label={<GearIcon size={15} />}
      title="Keyboard shortcuts"
    >
      {(close) => (
        <>
          <div className="shortcuts-head">
            <span className="shortcuts-title">Keyboard shortcuts</span>
            <span className="shortcuts-sub">TUI: {tuiSummary}</span>
          </div>
          {ACTIONS.map((action) => {
            const effective = keymap[action];
            // "" = follow the TUI binding (no override); "[]" = bound to nothing.
            const value = keymap.sources[action] === "web" ? JSON.stringify(effective) : "";
            const presets = PRESETS[action];
            // Presets are declared as lowercase specs; the effective bindings are
            // canonical labels (`Ctrl+Enter`), so compare in canonical form.
            const presetValues = presets.map((preset) => JSON.stringify(preset.map(formatChord)));
            const isPreset = presetValues.includes(value);
            return (
              <label className="shortcuts-row" key={action}>
                <span className="shortcuts-label">{ACTION_LABELS[action]}</span>
                <select
                  className="shortcuts-select"
                  value={value}
                  onChange={(event) => {
                    const next = event.target.value;
                    onSetOverride(action, next === "" ? null : (JSON.parse(next) as string[]));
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
              </label>
            );
          })}
          <div className="shortcuts-foot">
            <span className="shortcuts-note">
              “Follow TUI” reads ~/.pi/agent/keybindings.json; a pick here overrides it for this browser only.
            </span>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={!anyOverride}
              onClick={() => {
                onReset();
                close();
              }}
            >
              Reset to TUI
            </button>
          </div>
        </>
      )}
    </Menu>
  );
}
