# pi-status

Publishes each pi process's `idle` / `gen` / `done` state to a shared runtime store, then projects it to tmux, pi-statusline, and a tmux sidebar pane.

- tmux sink aggregates all live records for the same tmux server + window and writes `@pi_t`.
- statusline sink publishes this process's state via `ctx.ui.setStatus("pi-status", state)`.
- sidebar: a left tmux pane running `sidebar-cli.ts watch` draws one card per agent showing that agent's own pi-statusline footer, with a collapsible subagent section. Left-clicking a card jumps to that agent's tmux window and pane, left-clicking the `Subagents` header toggles the subagent section, and the card of the agent in the sidebar pane's own tmux window gets a gray background. With `tmux.sidebar.allWindows` (default) a per-server `ensure-all` daemon keeps a sidebar pane in every tmux window on the server (subject to `allSessions` scope), not just the window where pi runs.

## Usage

- `/pi-status` or `/pi-status reload` — reload config.
- `/pi-status status` — show store, tmux, state, focus, cwd/title/worktree, subagents, and sidebar info.
- `/pi-status on` / `off` — enable/disable.
- `/pi-status state idle|gen|done` — force this process's state.
- `/pi-status sidebar [on|off|ensure|all|toggle]` — control the tmux sidebar pane. `ensure` (the default) reuses or creates the pane, `on`/`off` flip `tmux.sidebar.enabled` at runtime (`off` only forgets the pane locally and never kills it), `all` starts the per-server `ensure-all` daemon (`pi-status: sidebar ensure-all started`), `toggle` delegates to `sidebar-cli.ts toggle`.

Inside tmux, use `set -g focus-events on` if you rely on pi-focus state.

Only interactive TUI sessions activate: in-process subagent sessions (`hasUI=false`, `mode="print"`) never publish, never remove the parent's store record, and never touch shared state.

`/pi-status reload`, `/pi-status on`, and `/pi-status state <s>` re-capture the session context (`cwd`, `title`, `worktree`) and recompute `usage`/`context` after reactivating, so the published record keeps those fields until the next `session_start`.

## Sidebar

When `tmux.sidebar.enabled` is true (default), `session_start` inside tmux either spawns the per-server `ensure-all` daemon (`TmuxSidebar.ensureAll()`) when `tmux.sidebar.allWindows` is true (default — see "All windows: allWindows" below), or runs `TmuxSidebar.ensure()` when `allWindows` is false: reuse the pane marked `@pi_sidebar=1` in the current window, else split a full-height left column of `tmux.sidebar.width` columns without stealing focus. The pane runs `node sidebar-cli.ts watch ...`.

- The pane is marked `@pi_sidebar=1` so every pi process in the window reuses one pane.
- Session shutdown, `/pi-status off`, and deactivation never kill the pane.
- The pane exits by itself after `exitWhenEmptySeconds` (default 600 s) with no live records; `0` means never exit. Closing the pane is always safe.

### Card layout

```
Pi agents · 2 · 1 running

▌ pi-status
|------------------------------------------------------|
|  title  auto high                                    |
|  ~/container/aigw  main                              |
|  42M 135k 0 0 0% $0.000 25% 254k/1.0M                |
|  0s(2m11s/2s) 5.7s 178.7tok/s                        |
|------------------------------------------------------|
| Subagents · 2 · 1 running                          ▾ |
|   - ✓ explore scan tests · 3.1k tok · 45s            |
| - ● worker login endpoint · 12.4k tok · 50s          |
|------------------------------------------------------|

|------------------------------------------------------|
| - ○ main sess-222                                    |
|   8s                                                 |
|------------------------------------------------------|
```

- Header: `Pi agents · <N>`, plus ` · <G> running` when any visible record is in state `gen`, followed by one blank line. With no records the whole render is `Pi agents · 0`, a blank line, `no active agents`.
- Project blocks: records are grouped by project name `parseProjectName(worktree.root ?? cwd ?? "")` (`?` when empty); blocks are sorted by project name ascending and headed by `▌ <project>`. Inside a block agents are sorted by label ascending, then state priority `gen` < `done` < `idle`, then `updatedAt` descending, then `pid` ascending.
- Card: each agent is a card of the render width `W` (`--cols N`, else the tmux `#{pane_width}`, else 80 columns; minimum 12) — a border line `|` + `W-2` dashes + `|`, one content line per card content line as `| ` + content fitted to `W-4` visible columns + ` |`, and the bottom border. Card content is `record.statusline.lines`; each line is clipped ANSI-aware to `W-4` with a trailing `…` and padded with spaces so the borders align (see "Cards: pi-statusline reuse"; the fallback in "Fallback card content" applies when there is no statusline data).
- Cards and blocks are separated by one blank line, with no blank line after the last card.
- Subagent section, rendered only when `record.subagents` is non-empty: a divider border, a toggle header content line `Subagents · <N>` (plus ` · <R> running` when `R` subagents are `queued`/`running`) with a right-aligned `▾` (expanded) or `▸` (collapsed), then the rows, then the card's bottom border. Rows are sorted by `startedAt` ascending then `id` ascending and rendered as `"  ".repeat(min(depth, 3) - 1) + "- <glyph> <type> <description>[ · <tokens> tok] · <duration>"`; glyphs are running `●`, queued `○`, completed `✓`, steered `»`, aborted/stopped `■`, error/failed `✗`, other `·`; the description is whitespace-collapsed (falls back to `type`); `running`/`queued` rows show `now - startedAt` and finished rows show `durationMs`. At most 8 rows (`maxSubagents`), followed by one `  … +<k> more` line when more were hidden.
- The `*` marker for the current window is gone: `currentWindowId` is no longer drawn (`renderSidebarLines` still accepts it and still uses it to filter `allSessions: false` records).
- Every returned line is at most `W` visible columns; clipping is ANSI-aware, keeps SGR sequences intact and terminates a clipped colored line with `\x1b[0m`. Lines never wrap.
- Color is on when stdout is a TTY in `watch` (or with `--color`), off for `--once` unless `--color`; `--no-color` forces it off. With color off the output contains no escape bytes at all; with color on, the chrome uses the palette (bold blue project header, gray-blue borders, yellow toggle marker) and fallback lines are colored by state (gen cyan, done green, idle dim, tokens green, percent yellow/red at 80+).

### Fallback card content

When a record has no `statusline` (or `statusline.lines` is empty) the card shows two content lines instead:

- `- <glyph> <label> <title>` — glyph `●` gen, `○` idle, `✓` done; `<label>` is `worktree.branch`, else `worktree.name`, else the project name of `cwd`, else `-`; `<title>` is the session name, else the first 8 chars of `sessionId`, else `-`.
- `  <tokens> token (<pct>%) · <duration>` — tokens from `usage.total`, percent from `context.percent` (rounded), duration `now - updatedAt` clamped to `0s`. A missing `usage` (or non-finite total) drops the tokens part, a missing `context` drops `(<pct>%)`, and with neither only the duration remains. Durations read `45s` / `2m` / `1h30m`, tokens `950` / `12.3k` / `1.2M` (a trailing `.0` is dropped, so `1000000` reads `1M`); the percent is yellow below 80 and red at 80+ in color mode.

The fallback also applies when pi-statusline is not installed, has no live footer context (headless/print session), replies `{ error }`, times out, or returns no lines. Subagents still come from `pi-subagents` events on the `pi.events` bus, independent of the card content.

### Focused card

The card of the agent whose `tmux.windowId` equals the sidebar pane's own tmux window is drawn with a gray background `\x1b[48;2;54;58;79m` across every line of that card (borders, content lines, divider, subagent rows). `watch` resolves its own window once at start with `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` and passes it as `hostWindowId`.

- The background is only emitted in color mode (`--color`, or TTY stdout in `watch`); with color off the renderer emits no escape bytes at all — statusline ANSI is stripped too.
- The background is re-applied right after every inner `\x1b[0m` and reset at the end of the line; every card line is exactly `W` visible columns so the highlight spans the card and its borders.
- Records without `tmux` and records in other windows are never focused; several agents in the same tmux window are all focused.
- The sidebar does not use pi-focus dimming: cards always render in `focused` mode (pi-statusline renders `variant: "sidebar"` with focus forced to `focused`) and the gray background is the focus indicator.

### Clicks: jump and collapse toggle

- Mouse reporting in `watch` with a TTY stdout is unchanged: `\x1b[?1000h\x1b[?1006h` on start, cursor hidden while running, restored plus `\x1b[?1000l\x1b[?1006l` on exit. tmux needs `set -g mouse on` so clicks reach the pane; `--no-mouse` disables mouse handling; `--once` prints a single plain frame and never handles clicks.
- Left-clicking any card line — border, content line, divider, subagent row — or the project header (which jumps to the first agent of that block) runs `tmux select-window -t <window>` (when the agent has a window) then `tmux select-pane -t <pane>`.
- Left-clicking the `Subagents … ▾/▸` toggle header row flips that agent's subagent section between collapsed and expanded and redraws immediately; it never runs `select-window` or `select-pane`.
- The `  … +<k> more` overflow row is not clickable.
- Clicks are ignored when the hit belongs to another tmux server, the record has no tmux location, or the hit has no `paneId`.
- Collapsed state lives in the `watch` process's memory only, keyed by agent id (`sessionId`, else `String(pid)`): restarting the pane or `--once` resets every section to expanded.

### Cards: pi-statusline reuse

A card shows the agent's own pi-statusline footer: `pi-status` asks the pi-statusline extension in that agent's process how it would render its footer for the sidebar, and boxes those lines.

- Config resolution for the sidebar variant: 1. `~/.pi/agent/pi-statusline.json`, 2. `pi-statusline/config.json`, 3. `<cwd>/.pi/pi-statusline.json` (trusted projects only), 4. `~/.pi/agent/pi-statusline-sidebar.json` (sidebar cards only), 5. `<cwd>/.pi/pi-statusline-sidebar.json` (trusted projects only, sidebar cards only). The layers deep-merge over pi-statusline's built-in defaults, so with neither `-sidebar.json` file present a card shows exactly what that agent's footer shows.
- `pi-statusline-sidebar.json` files are optional user files (nothing is added to pi-statusline's `config.example.json`). They are re-read on every sidebar render, so an edit shows up on the next refresh (within about a second) with no `/statusline reload` — the agent's own terminal footer still needs `/statusline reload`.
- Refresh flow: on activation, after every state publish, and once every 1000 ms while active, `pi-status` emits `pi-statusline:render` with `{ requestId, width: Math.max(8, trunc(tmux.sidebar.width) - 4), variant: "sidebar" }` and listens once on `pi-statusline:render:reply:<requestId>` with a 500 ms timeout. A `{ lines }` reply (non-empty array of single-line strings) is written with `store.publishStatusline` only when the width or lines differ from the last published snapshot; identical lines cause no rewrite.
- `{ error }`, a timeout, or a reply without usable lines is dropped silently. A state publish clears `statusline` first, so a failure right after one leaves the record without `statusline` (fallback layout); a failed periodic refresh keeps the last good snapshot until the next publish. Deactivation stops the timer, finishes pending reply listeners, and clears the dedupe cache.
- Lines are stored verbatim, including truecolor ANSI, and the card strips ANSI when its color mode is off. `publish()` overwrites the record without `statusline`, so each state publish immediately requests a fresh render.
- Only interactive TUI sessions (`hasUI && mode === "tui"`) request renders; non-TUI sessions never write `statusline`.

### Manual control: sidebar-cli.ts

`node sidebar-cli.ts <command>` (`--help` prints the full usage).

- `watch|ensure|toggle` (pane creation/rendering): `[--store DIR] [--interval-ms MS] [--all-sessions|--session] [--cols N] [--no-mouse] [--color|--no-color] [--exit-when-empty SECONDS] [--once]` (`--width N` sets the pane width for `ensure`/`toggle`; `--cols N` sets the render width for `watch`).
- `ensure-all` (the per-server daemon, run in the foreground until interrupted): `node sidebar-cli.ts ensure-all [--store DIR] [--width N] [--all-sessions|--session] [--interval-ms MS] [--exit-when-empty SECONDS] [--all-windows|--current-session]`. `--all-windows` (default) targets every window on the tmux server (`tmux list-windows -a`); `--current-session` targets only the session containing `$TMUX_PANE` (`tmux list-windows -t "$TMUX_PANE"`) and, when `TMUX_PANE` is unset, prints `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` and exits 0 without taking the lock. `--all-sessions`/`--session` are forwarded to the `watch` panes it creates; in `ensure-all`, `--all-sessions`/`--all-windows` also select all windows and `--session` also selects the current session, and the last of these flags wins. Defaults: `--interval-ms 1000` (min 50), `--width 34` (clamped 4–500), `--exit-when-empty 0` (never exit).

### Session scope: allSessions

- `tmux.sidebar.allSessions: true` (default) forwards `--all-sessions`: the pane lists every live pi agent recorded for the same tmux server.
- `tmux.sidebar.allSessions: false` forwards `--session`: the pane lists only records whose `tmux.paneId` belongs to the tmux session that contains the sidebar pane (`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`). Records without a `tmux` location are dropped.
- If tmux cannot answer the pane query, `--session` falls back to no filtering and the pane keeps running.
- `--all-sessions` and `--session` are mutually exclusive; the last one on the command line wins.
- `allSessions` also scopes the `ensure-all` daemon's target windows (see below).

### All windows: allWindows

`tmux.sidebar.allWindows: true` (default) keeps a sidebar pane in **every** tmux window on the tmux server — including windows with no pi session (nvim, shells, ssh), both windows that already exist and ones created later — as long as `allSessions` is true (the default; with `allSessions: false` the daemon only targets the pi's own tmux session, see below).

- On `session_start`, and again whenever the extension activates (reactivation via `/pi-status reload`, `/pi-status on`, or `/pi-status state <s>` when inactive), `tmux.sidebar.enabled` plus `allWindows` makes `activate()` call `TmuxSidebar.ensureAll()`, which runs `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows|--session --exit-when-empty <n>'`. The daemon is started detached by the tmux server, so it keeps running after the pi process exits and is unaffected by `/pi-status off`, deactivation or pane kills. `<node>` is the absolute `process.execPath` (the tmux server's `PATH` is not guaranteed). The scope flag mirrors `allSessions`: `--all-windows` when true, otherwise `--session` with `TMUX_PANE=<pi pane>` prefixed so the daemon targets the pi's own session. `--exit-when-empty` is `tmux.sidebar.exitWhenEmptySeconds` (truncated to an integer; `0` = never exit).
- Singleton per tmux server: the daemon holds a lock file `<storeDir>/sidebar-ensure-all-<hash>.lock` (12 hex chars of the sha256 of the tmux server id from `$TMUX`; `default` when `TMUX` is unset) containing its pid, mode 0600. A second daemon that finds a live pid there exits 0 silently; a malformed or dead-pid lock is replaced atomically (temp file + rename); the lock is removed on normal exit, SIGINT and SIGTERM. Repeated `ensureAll()` calls (many pi sessions, `/pi-status sidebar all`, reactivations) therefore never stack daemons.
- Each tick (every `--interval-ms`, default 1000 ms) the daemon lists the target windows (`tmux list-windows -a -F '#{window_id}'`, or `tmux list-windows -t "$TMUX_PANE" -F '#{window_id}'` for `--current-session`), reads each window's panes (`tmux list-panes -t <window> -F '#{pane_id}\t#{@pi_sidebar}'`), skips windows that already have a `@pi_sidebar=1` pane, and otherwise splits a left pane (`-hbf -l <width> -d -t <window>`) running the same `watch` command with `--color`, using the daemon's own working directory, then marks it `@pi_sidebar=1`. A window whose pane list cannot be read is skipped — a failed read never causes a duplicate split.
- The daemon exits 0 when tmux can no longer list windows (the server is gone) or, with `--exit-when-empty N` (`N > 0`), after `N` seconds with no live records in the store. As in `watch`, the timer starts at the first scan that sees zero records and resets whenever any record is seen.
- Nothing kills the daemon on pi shutdown, `/pi-status off` or deactivation; it ends with the tmux server or through `--exit-when-empty`. Closing one of its panes is still safe: while the daemon is alive, the next tick recreates it. To stop it manually, kill the pid recorded in the lock file (or `pkill -f 'sidebar-cli.ts ensure-all'`).
- `tmux.sidebar.allWindows: false` restores the previous behavior: only the window where pi runs gets a sidebar pane (`TmuxSidebar.ensure()` on `session_start`). `/pi-status sidebar all` still works in both modes and starts the daemon on demand; it reports `pi-status: sidebar ensure-all started` even when a daemon is already running (the duplicate exits on the lock).
- In `allWindows` mode the panes are created by the daemon, not by the pi process, so `/pi-status status` shows `pane=-` (and `window=<window>` of the pi's own window).

## Store record

Each process publishes `<pid>.json` with the required fields `version` (1), `pid`, `sessionId`, `state`, `updatedAt`, and the optional `tmux` location. Optional additions are omitted when unknown so older readers and older records stay valid:

- `cwd` — session working directory (`ctx.cwd`).
- `title` — session name (`ctx.sessionManager.getSessionName()`); omitted when empty.
- `worktree` — `{ root, name, branch?, linked }` from `detectWorktree(cwd)`; omitted outside a git repository.
- `subagents` — array of `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }` from `SubagentTracker.snapshot()`.
- `usage` — `{ input, output, cacheRead, cacheWrite, cost, total }` token usage accumulated from the session branch's assistant messages (`total = input + output + cacheRead + cacheWrite`); omitted when `total === 0` and `cost === 0`.
- `context` — `{ tokens, window, percent }` from `ctx.getContextUsage()`; `percent` is context used (yellow below 80, red at 80+ in fallback cards); omitted when the host does not report it.
- `statusline` — `{ width, lines }` snapshot of this agent's own `variant: "sidebar"` pi-statusline render, which the sidebar card draws (added in v4); omitted until a reply arrives. `width` is the card content width the lines were rendered for and `lines` are stored verbatim (truecolor ANSI kept). It is written by `StatusStore.publishStatusline(snapshot | undefined)`, which patches only the `statusline` key of `<pid>.json` (leaving `state`, `updatedAt`, `sessionId` and the other fields untouched; `undefined` removes the key; a strict no-op when the record is missing, unreadable or invalid; atomic temp+rename write). `publish()` does not take `statusline` and overwrites the record without it — a fresh render is requested right after.

Optional fields added in v2 are validated on read: `usage` fields and `context.tokens`/`percent` must be finite and ≥ 0 and `context.window` finite > 0; a record with malformed values is skipped, exactly as for other optional fields. The v4 `statusline` field is validated the same way: it must be an object with a finite `width > 0` and `lines` an array of strings, otherwise the record is skipped. The record is still `version: 1`, and older readers ignore fields they do not know.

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
      "allWindows": true,
      "exitWhenEmptySeconds": 600
    }
  }
}
```

`width` is clamped to 4–500; non-numeric values fall back to the defaults. Booleans (`enabled`, `allSessions`, `allWindows`) accept only `true`/`false`; any other value falls back to the default (`allWindows` defaults to `true`). A config layer that only sets `tmux.sidebar.width` keeps the other sidebar defaults above.

See `config.example.json`.
