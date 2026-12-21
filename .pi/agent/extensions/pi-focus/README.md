# pi-focus

Single focus-reporting owner for pi extensions.

- Broadcasts `pi-focus:change` with `{ focused: boolean }`.
- Focus is evidence-driven. Strong evidence that a human is attending this pane:
  - keyboard / paste / mouse input delivered to this pane's stdin (terminal-generated replies — device attributes, cursor position reports, color reports — are filtered out)
  - an interactive prompt submission (`input` with source `interactive`) or a `!` command (`user_bash`)
  - DEC 1004 `ESC[I` (focus-in), enabling `ESC[?1004h` in TUI mode
- Every piece of focus-in evidence is rebroadcast, even when already focused, so listeners can react to each sign of attention (e.g. clearing a `done` state).
- Blur is only DEC 1004's `ESC[O`. tmux pane/window state is deliberately ignored (it changes for reasons unrelated to this process).
- Other extensions (e.g. pi-statusline, pi-status) subscribe to this event; do not enable or consume DEC 1004 yourself.

## Usage

- `/pi-focus` — show listener state.

Inside tmux, add `set -g focus-events on` so pane/window focus changes are forwarded.

No configuration.
