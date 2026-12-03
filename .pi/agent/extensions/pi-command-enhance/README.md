# pi-command-enhance

Slash-command enhancements for pi's interactive editor (no custom panel —
everything uses pi's native autocomplete menu).

## 1. Enter runs `/` commands even when Enter is bound to newline

If you remap `tui.input.newLine` to `enter` (Enter = newline, Ctrl+Enter = submit)
in `keybindings.json`, pi's built-in "Enter confirms the command-name menu" stops
working — the key is claimed by newline first.

This extension intercepts Enter **only** while you are typing a command name
(single line, starts with `/`, no space yet):

- command-name autocomplete open → apply the selected item and run it (same as stock Enter)
- menu closed (full name typed, e.g. `/reload`) → run it directly
- trailing `\` + Enter still forces a newline (built-in escape hatch)
- argument/path menus keep stock behavior (Enter completes, Ctrl+Enter submits)

Everything else passes through untouched: normal text Enter = newline,
Ctrl+Enter / Ctrl+S = submit.

## 2. Shortcut to open the native command completion (default Ctrl+P)

- empty editor → inserts `/` and opens the native command list
- typing a command name (`/mo`) → force-refreshes the command list
- `/cmd args` or other text → triggers native argument/path completion

The menu is pi's own autocomplete: ↑/↓ select, Tab/Enter complete, Esc cancel —
all following your keybindings.

### Configure via keybindings.json

```json
{
  "app.commandComplete.open": "ctrl+shift+p"
}
```

- unset → default `ctrl+p`
- string or array of keys → your binding
- `[]` → disable the shortcut

Run `/reload` after editing.
