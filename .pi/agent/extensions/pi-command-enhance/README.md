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

Works at **any cursor position**:

- empty editor or mid-text → opens the full command list; selecting inserts
  `/name ` **at the cursor**, surrounding text untouched
- typing a command name at line start (`/mo`) → native fuzzy-filtered list

The menu is pi's own autocomplete: ↑/↓ select, Tab/Enter complete, Esc cancel —
all following your keybindings.

Known limitation: typing after the mid-text menu opens falls back to native
filtering (the insert-at-cursor mode does not keep filtering).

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
