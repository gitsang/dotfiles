# pi-command-enhance

Enter runs `/` commands even when Enter is bound to newline.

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
Ctrl+Enter / Ctrl+S = submit. No extra shortcuts, no panel — native pi
behavior everywhere else.
