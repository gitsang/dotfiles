# pi-status

Publishes each pi process's `idle` / `gen` / `done` state to a shared runtime store, then projects it to tmux, pi-statusline, and a tmux sidebar pane.

- tmux sink aggregates all live records for the same tmux server + window and writes `@pi_t`.
- statusline sink publishes this process's state via `ctx.ui.setStatus("pi-status", state)`.
- sidebar: a left tmux pane running `sidebar-cli.ts watch` renders a project → agent → subagent hierarchy with a token / context-percent / duration detail line per row, clipped to the pane width; clicking a row jumps to that agent's tmux window and pane.

## Usage

- `/pi-status` or `/pi-status reload` — reload config.
- `/pi-status status` — show store, tmux, state, focus, cwd/title/worktree, subagents, and sidebar info.
- `/pi-status on` / `off` — enable/disable.
- `/pi-status state idle|gen|done` — force this process's state.
- `/pi-status sidebar [on|off|ensure|toggle]` — control the tmux sidebar pane. `ensure` (the default) reuses or creates the pane, `on`/`off` flip `tmux.sidebar.enabled` at runtime (`off` only forgets the pane locally and never kills it), `toggle` delegates to `sidebar-cli.ts toggle`.

Inside tmux, use `set -g focus-events on` if you rely on pi-focus state.

Only interactive TUI sessions activate: in-process subagent sessions (`hasUI=false`, `mode="print"`) never publish, never remove the parent's store record, and never touch shared state.

`/pi-status reload`, `/pi-status on`, and `/pi-status state <s>` re-capture the session context (`cwd`, `title`, `worktree`) and recompute `usage`/`context` after reactivating, so the published record keeps those fields until the next `session_start`.

## Sidebar

When `tmux.sidebar.enabled` is true (default), `session_start` inside tmux runs `TmuxSidebar.ensure()`: it reuses the pane marked `@pi_sidebar=1` in the current window, or splits a full-height left column of `tmux.sidebar.width` columns without stealing focus. The pane runs `node sidebar-cli.ts watch ...`.

- The pane is marked `@pi_sidebar=1` so every pi process in the window reuses one pane.
- Session shutdown, `/pi-status off`, and deactivation never kill the pane.
- The pane exits by itself after `exitWhenEmptySeconds` (default 600 s) with no live records; `0` means never exit. Closing the pane is always safe.

Layout:

```
Pi agents · 2 · 1 running

▌ pi-status
  - ● feature-auth Fix sidebar clipping
    12.3k token (42%) · 2m
    - ● explore scan store tests
      3.1k token · 45s
  - ○ main Idle session
    8s
```

- Rows are grouped into one block per project name (`parseProjectName(worktree.root ?? cwd ?? "")`, `?` when empty): agents from the main repo and its linked worktrees share the block, each agent row labelled with its own branch/worktree; blocks are sorted by project name and nested as project → agent → subagent.
- Agent row: `- <glyph> <branch-or-worktree> <title>` with `●` gen, `○` idle, `✓` done; `<label>` is `worktree.branch`, else `worktree.name`, else the project name of the cwd, else `-`; `<title>` is the session name, else the first 8 chars of `sessionId`.
- Agent detail line: `<tokens> token (<pct>%) · <duration>`. The tokens segment comes from `usage.total`, the percent from `context.percent` (rounded); each piece is omitted together with its separator when the record has no `usage` / `context` — a record with neither shows only the duration.
- Subagent rows are indented by depth (`- <glyph> <type> <description>`, glyphs running `●`, queued `○`, completed `✓`, steered `»`, aborted/stopped `■`, error/failed `✗`, other `·`) with a detail line `<tokens> token · <duration>` (no percent); at most 8 subagents per agent, followed by one `… +<k> more` line when more were dropped. Subagents come from `pi-subagents` events on the `pi.events` bus; without `pi-subagents` installed the agent rows still render.
- Only lines wider than the render width are truncated to the width with a trailing `…` (render width: `--cols N`, else tmux `#{pane_width}`, else 80 columns); lines never wrap.
- Color is on when stdout is a TTY in `watch` (or with `--color`), off for `--once` unless `--color`; `--no-color` forces it off. A record with neither `usage` nor `context` still renders — missing pieces are simply omitted. Context percent is yellow below 80 and red at 80+.
- Click-to-jump: in `watch` with a TTY stdout, mouse reporting is enabled by default (`\x1b[?1000h\x1b[?1006h`; cursor hidden while running, restored plus `\x1b[?1000l\x1b[?1006l` on exit). Left-clicking an agent or subagent row (or its detail line, or its project header) runs `tmux select-window -t <window>` (when present) then `tmux select-pane -t <pane>` for that agent's tmux location; clicks on rows without a tmux location or from another tmux server are ignored. Requires `set -g mouse on` in tmux so clicks reach the pane; pass `--no-mouse` (or wire it into the pane command) to disable mouse handling.
- Manual control: `node sidebar-cli.ts watch|ensure|toggle [--store DIR] [--all-sessions|--session] [--cols N] [--no-mouse] [--color|--no-color] [--exit-when-empty SECONDS]` (`--width N` sets the pane width for `ensure`/`toggle`; `--cols N` sets the render width for `watch`).

### Session scope: allSessions

- `tmux.sidebar.allSessions: true` (default) forwards `--all-sessions`: the pane lists every live pi agent recorded for the same tmux server.
- `tmux.sidebar.allSessions: false` forwards `--session`: the pane lists only records whose `tmux.paneId` belongs to the tmux session that contains the sidebar pane (`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`). Records without a `tmux` location are dropped.
- If tmux cannot answer the pane query, `--session` falls back to no filtering and the pane keeps running.
- `--all-sessions` and `--session` are mutually exclusive; the last one on the command line wins.

## Store record

Each process publishes `<pid>.json` with the required fields `version` (1), `pid`, `sessionId`, `state`, `updatedAt`, and the optional `tmux` location. Optional additions are omitted when unknown so older readers and older records stay valid:

- `cwd` — session working directory (`ctx.cwd`).
- `title` — session name (`ctx.sessionManager.getSessionName()`); omitted when empty.
- `worktree` — `{ root, name, branch?, linked }` from `detectWorktree(cwd)`; omitted outside a git repository.
- `subagents` — array of `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }` from `SubagentTracker.snapshot()`.
- `usage` — `{ input, output, cacheRead, cacheWrite, cost, total }` token usage accumulated from the session branch's assistant messages (`total = input + output + cacheRead + cacheWrite`); omitted when `total === 0` and `cost === 0`.
- `context` — `{ tokens, window, percent }` from `ctx.getContextUsage()`; `percent` is context used (yellow below 80, red at 80+ in the sidebar); omitted when the host does not report it.

Optional fields added in v2 are validated on read: `usage` fields and `context.tokens`/`percent` must be finite and ≥ 0 and `context.window` finite > 0; a record with malformed values is skipped, exactly as for other optional fields. The record is still `version: 1`, and older readers ignore fields they do not know.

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
