# pi-command-enhance

Slash-command enhancements for pi's interactive editor, merged into one custom editor:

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

## 2. Command panel with a configurable shortcut

A fuzzy-searchable panel listing built-in, extension, prompt-template and skill
commands.

Open it with:

- the panel shortcut (default **Ctrl+P**)
- typing `/` into an empty editor
- the `/panel` command

Inside the panel: type to fuzzy-filter, ↑/↓ (or Ctrl+P/Ctrl+N) to navigate,
Enter runs the selected command immediately, Tab completes `/<cmd> ` into the
editor, Esc cancels. Your in-progress editor draft is preserved and restored
for non-navigating commands.

### Configure the shortcut via keybindings.json

```json
{
  "app.commandPanel.open": "ctrl+shift+p"
}
```

- unset → default `ctrl+p`
- string or array of keys → your binding
- `[]` → disable the shortcut (panel still available via `/` and `/panel`)

Run `/reload` after editing. The custom editor reads the injected keybindings
manager, so it also survives shortcut-conflict resolution.

## Files

- `index.ts` — merged editor: slash-enter interception + panel wiring
- `panel.ts` — command panel UI and dispatch (from the former pi-command-panel)
