# pi-status

Publishes each pi process's `idle` / `gen` / `done` state to a shared runtime store, then projects it to tmux, pi-statusline, and a tmux sidebar pane.

- tmux sink aggregates all live records for the same tmux server + window and writes `@pi_t`.
- statusline sink publishes this process's state via `ctx.ui.setStatus("pi-status", state)`.
- sidebar: a left tmux pane running `sidebar-cli.ts watch` lists every live pi agent, its worktree, and its subagent tree.

## Usage

- `/pi-status` or `/pi-status reload` — reload config.
- `/pi-status status` — show store, tmux, state, focus, cwd/title/worktree, subagents, and sidebar info.
- `/pi-status on` / `off` — enable/disable.
- `/pi-status state idle|gen|done` — force this process's state.
- `/pi-status sidebar [on|off|ensure|toggle]` — control the tmux sidebar pane. `ensure` (the default) reuses or creates the pane, `on`/`off` flip `tmux.sidebar.enabled` at runtime (`off` only forgets the pane locally and never kills it), `toggle` delegates to `sidebar-cli.ts toggle`.

Inside tmux, use `set -g focus-events on` if you rely on pi-focus state.

Only interactive TUI sessions activate: in-process subagent sessions (`hasUI=false`, `mode="print"`) never publish, never remove the parent's store record, and never touch shared state.

`/pi-status reload`, `/pi-status on`, and `/pi-status state <s>` re-capture the session context (`cwd`, `title`, `worktree`) after reactivating, so the published record keeps those fields until the next `session_start`.

## Sidebar

When `tmux.sidebar.enabled` is true (default), `session_start` inside tmux runs `TmuxSidebar.ensure()`: it reuses the pane marked `@pi_sidebar=1` in the current window, or splits a full-height left column of `tmux.sidebar.width` columns without stealing focus. The pane runs `node sidebar-cli.ts watch ...`.

- The pane is marked `@pi_sidebar=1` so every pi process in the window reuses one pane.
- Session shutdown, `/pi-status off`, and deactivation never kill the pane.
- The pane exits by itself after `exitWhenEmptySeconds` (default 600 s) with no live records; `0` means never exit. Closing the pane is always safe.
- Rows group by worktree (header shows `name` and `branch`) and list the agent title (session name, else the first 8 chars of `sessionId`), state, duration since the last update, and tmux pane (`*` marks the pane's own window).
- Subagent rows (`↳ type description duration tokens`) come from `pi-subagents` events on the `pi.events` bus; without `pi-subagents` installed the agent rows still render.
- Manual control: `node sidebar-cli.ts watch|ensure|toggle [--store DIR] [--width N] [--all-sessions] [--exit-when-empty SECONDS]`.

Limitation: `tmux.sidebar.allSessions: false` (current window only) is not expressible through the current CLI/pane. `sidebar-cli.ts` only accepts `--all-sessions` and defaults to true, so the flag is always forwarded and the pane shows every agent on the tmux server.

## Store record

Each process publishes `<pid>.json` with the required fields `version` (1), `pid`, `sessionId`, `state`, `updatedAt`, and the optional `tmux` location. Optional additions are omitted when unknown so older readers and older records stay valid:

- `cwd` — session working directory (`ctx.cwd`).
- `title` — session name (`ctx.sessionManager.getSessionName()`); omitted when empty.
- `worktree` — `{ root, name, branch?, linked }` from `detectWorktree(cwd)`; omitted outside a git repository.
- `subagents` — array of `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }` from `SubagentTracker.snapshot()`.

## Configuration

Precedence (later overrides earlier):
1. `~/.pi/agent/pi-status.json` (legacy `~/.pi/agent/pi-tmux-status.json` is also readable)
2. `config.json` next to this extension
3. `<cwd>/.pi/pi-status.json` (trusted projects only; legacy `pi-tmux-status.json` is also readable)

```json
{
  "tmux": {
    "enabled": true,
    "sidebar": {
      "enabled": true,
      "width": 34,
      "allSessions": true,
      "exitWhenEmptySeconds": 600
    }
  }
}
```

`width` is clamped to 4–500; non-numeric values fall back to the defaults. A config layer that only sets `tmux.sidebar.width` keeps the other sidebar defaults above.

See `config.example.json`.
