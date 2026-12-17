# pi-status

Publishes each pi process's `idle` / `gen` / `done` state to a shared runtime store, then projects it to tmux, pi-statusline, and a tmux sidebar pane.

- tmux sink aggregates all live records for the same tmux server + window and writes `@pi_t`.
- statusline sink publishes this process's state via `ctx.ui.setStatus("pi-status", state)`.
- sidebar: a left tmux pane running `sidebar-cli.ts watch` draws one card per agent showing that agent's own pi-statusline footer, with a collapsible subagent section. Left-clicking a card jumps to that agent's tmux window and pane, left-clicking the `Subagents` header toggles the subagent section, and the card of the agent in the sidebar pane's own tmux window gets a gray background. A per-server `ensure-all` daemon keeps a sidebar pane in every tmux window on the server (not just the window where pi runs); `allSessions` only scopes which agents a pane lists.

## Usage

- `/pi-status` or `/pi-status reload` — reload config.
- `/pi-status status` — show store, tmux, state, focus, cwd/title/worktree, subagents, and sidebar info.
- `/pi-status on` / `off` — enable/disable.
- `/pi-status state idle|gen|done` — force this process's state.
- `/pi-status:sidebar [enable|disable|reload|toggle]` — control the tmux sidebar (see "Control: /pi-status:sidebar" below); with no argument it prints the current state plus usage.
- `/pi-status` takes only `reload|on|off|state <s>|status`; the old `/pi-status sidebar ...` subcommand was removed in v5 (it now just prints the usage notice, with no sidebar side effects).

Inside tmux, use `set -g focus-events on` if you rely on pi-focus state.

Only interactive TUI sessions activate: in-process subagent sessions (`hasUI=false`, `mode="print"`) never publish, never remove the parent's store record, and never touch shared state.

`/pi-status reload`, `/pi-status on`, and `/pi-status state <s>` re-capture the session context (`cwd`, `title`, `worktree`) and recompute `usage`/`context` after reactivating, so the published record keeps those fields until the next `session_start`.

## Sidebar

When `tmux.sidebar.enabled` is true (default), `session_start` inside tmux spawns the per-server `ensure-all` daemon (`TmuxSidebar.ensureAll()`), which creates a sidebar pane in every tmux window of the server. The pane runs `node sidebar-cli.ts watch ...`.

- The pane is marked `@pi_sidebar=1` so every pi process in the window reuses one pane.
- Session shutdown, `/pi-status off`, and deactivation never kill the pane. Only `/pi-status:sidebar disable` (or `toggle` when a sidebar pane exists, or `node sidebar-cli.ts close-all`) stops the `ensure-all` daemon and kills the panes.
- The pane exits by itself after `exitWhenEmptySeconds` (default 600 s) with no live records; `0` means never exit. Closing the pane is always safe.

### Control: /pi-status:sidebar [enable|disable|reload|toggle]

`/pi-status:sidebar [enable|disable|reload|toggle]` controls the tmux sidebar from any pi session. Only the first word is read, it is case-insensitive, extra words are ignored, and `enable`, `disable`, `reload`, `toggle` are offered as argument completions. With no argument (or an unknown one) it prints one state line plus usage, e.g. `pi-status: sidebar enabled=true panes=no width=34` followed by `usage: /pi-status:sidebar [enable|disable|reload|toggle]`. `panes=yes|no` reports whether any pane marked `@pi_sidebar=1` exists anywhere on the tmux server (`tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`), and `width=<w>` is the configured `tmux.sidebar.width`. The no-argument notice is `info`; an unrecognized argument prints the same two lines as a `warning`.

- `enable` — sets `tmux.sidebar.enabled = true` at runtime and calls `TmuxSidebar.ensureAll()`, which fires the detached command `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`: the per-server `ensure-all` daemon starts so every tmux window on the server gets a sidebar pane. Notifies `pi-status: sidebar enabled`; when tmux is unavailable it warns `pi-status: sidebar enabled (tmux unavailable)` and the runtime flag is still set to true.
- `disable` — sets `tmux.sidebar.enabled = false` at runtime and calls `TmuxSidebar.closeAll()`, which fires the detached command `tmux run-shell -b '<node> <abs sidebar-cli.ts> close-all --store <dir>'`: stops the `ensure-all` daemon (SIGTERM the pid from the lock file, wait up to ~500 ms polling every 20 ms, then remove the lock file) and kills every tmux pane marked `@pi_sidebar=1` on the server. Notifies `pi-status: sidebar disabled`; when tmux is unavailable it warns `pi-status: sidebar disabled (tmux unavailable)` and the runtime flag is still set to false. Repeating it is safe: a missing or dead lock and an empty pane list are not errors.
- `reload` — calls `TmuxSidebar.reloadAll()`, which fires the detached command `tmux run-shell -b '<node> <abs sidebar-cli.ts> reload-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`: closes every sidebar pane and the daemon, then restarts the daemon so every window gets a fresh pane built from the current config. It never changes `tmux.sidebar.enabled` and restarts the daemon even when `enabled` is false, always with `--all-windows`. Notifies `pi-status: sidebar reloaded`; when tmux is unavailable it warns `pi-status: sidebar reloaded (tmux unavailable)`.
- `toggle` — uses `TmuxSidebar.hasAnyPane()`: if any pane on the tmux server is marked `@pi_sidebar=1` (`tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`), behaves like `disable` and notifies `pi-status: sidebar off` (warning `pi-status: sidebar off (tmux unavailable)`); otherwise it behaves like `enable` and notifies `pi-status: sidebar on` (warning `pi-status: sidebar on (tmux unavailable)`). When tmux is unavailable `hasAnyPane()` is false, so it takes the enable path.
- `enable`, `disable` and `reload` shell out through `tmux run-shell -b`, so `close-all`/`reload-all` run detached: panes disappear and the daemon restarts a moment later (next tick, default ~1 s), not synchronously inside the command handler. Re-running the command while one is in flight is safe (lock file + marker check).
- `enable`/`disable` change the runtime setting only; they are never written back to a config file, so a later `/pi-status reload` or a new pi process re-reads `tmux.sidebar.enabled` from config.
- Outside the TUI the command warns `pi-status: sidebar unavailable outside the TUI` and does nothing. When not inside tmux (`TmuxSidebar.create` returns null) it warns; `enable`/`disable` still flip the runtime `tmux.sidebar.enabled`.
- `close-all` kills only panes whose `@pi_sidebar` marker is `1` and is server-wide: sidebar panes in other tmux sessions go away too, and unmarked panes are never touched.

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

- `watch|ensure|toggle` (pane creation/rendering): `[--store DIR] [--interval-ms MS] [--all-sessions|--session] [--cols N] [--no-mouse] [--color|--no-color] [--exit-when-empty SECONDS] [--once]` (`--width N` sets the pane width for `ensure`/`toggle`; `--cols N` sets the render width for `watch`). `--all-sessions|--session` only selects the display scope; the window-scope flags below belong to a separate group, so in each group the last flag on the command line wins.
- `ensure-all` (the per-server daemon, run in the foreground until interrupted): `node sidebar-cli.ts ensure-all [--store DIR] [--width N] [--all-windows|--current-session] [--all-sessions|--session] [--interval-ms MS] [--exit-when-empty SECONDS]`. `--all-windows` (default) targets every window on the tmux server (`tmux list-windows -a`); `--current-session` targets only the session containing `$TMUX_PANE` (`tmux list-windows -t "$TMUX_PANE"`) and, when `TMUX_PANE` is unset, prints `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` and exits 0 without taking the lock. `--all-windows|--current-session` and `--all-sessions|--session` are two independent groups: the display group is only forwarded to the `watch` panes it creates and no longer influences the window scope, and in each group the last flag wins. Defaults: `--interval-ms 1000` (min 50), `--width 34` (clamped 4–500), `--exit-when-empty 0` (never exit).
- `close-all`: `node sidebar-cli.ts close-all [--store DIR]` — stops the `ensure-all` daemon for this tmux server (lock file `<store>/sidebar-ensure-all-<hash>.lock`, same path formula as `ensure-all`; if it holds a live pid, SIGTERM it and poll up to ~500 ms at 20 ms intervals, then remove the lock file if it still exists), then runs `tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'` and `tmux kill-pane -t <pane_id>` for every line marked `@pi_sidebar=1`. Unmarked panes are never touched, but it is server-wide: sidebar panes in other tmux sessions are killed too. A failing `list-panes` or `kill-pane` is skipped, not fatal; exit 0.
- `reload-all`: `node sidebar-cli.ts reload-all [--store DIR] [--width N] [--all-windows|--current-session] [--all-sessions|--session] [--exit-when-empty SECONDS]` — runs the same close-all steps synchronously, then starts a fresh `ensure-all` daemon in the background with `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`. The daemon recreates the sidebar panes in every window on its first tick. Exit 0.

### Session scope: allSessions

- `tmux.sidebar.allSessions: true` (default) forwards `--all-sessions`: the pane lists every live pi agent recorded for the same tmux server.
- `tmux.sidebar.allSessions: false` forwards `--session`: the pane lists only records whose `tmux.paneId` belongs to the tmux session that contains the sidebar pane (`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`). Records without a `tmux` location are dropped.
- If tmux cannot answer the pane query, `--session` falls back to no filtering and the pane keeps running.
- `--all-sessions` and `--session` are mutually exclusive; the last one on the command line wins.
- `allSessions` only selects which records a pane lists (`--all-sessions` / `--session`, forwarded by the daemon to the panes it creates). It no longer restricts which windows the `ensure-all` daemon targets — those are always every window on the tmux server (see below).

### All windows (always on)

The sidebar is kept in **every** tmux window on the tmux server — including windows with no pi session (nvim, shells, ssh), both windows that already exist and ones created later. There is no option to restrict it to the current window any more (removed in v5): the `ensure-all` daemon is always started with `--all-windows`.

- On `session_start`, and again whenever the extension activates (reactivation via `/pi-status reload`, `/pi-status on`, or `/pi-status state <s>` when inactive), `tmux.sidebar.enabled` makes `activate()` call `TmuxSidebar.ensureAll()`, which runs `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows --all-sessions|--session --exit-when-empty <n>'`. The window scope is always `--all-windows`, and `--all-sessions`/`--session` only carry the display scope the daemon forwards to the panes it creates. The daemon is started detached by the tmux server, so it keeps running after the pi process exits and is unaffected by `/pi-status off`, deactivation or pane kills. `<node>` is the absolute `process.execPath` (the tmux server's `PATH` is not guaranteed). `--exit-when-empty` is `tmux.sidebar.exitWhenEmptySeconds` (truncated to an integer; `0` = never exit).
- Singleton per tmux server: the daemon holds a lock file `<storeDir>/sidebar-ensure-all-<hash>.lock` (12 hex chars of the sha256 of the tmux server id from `$TMUX`; `default` when `TMUX` is unset) containing its pid, mode 0600. A second daemon that finds a live pid there exits 0 silently; a malformed or dead-pid lock is replaced atomically (temp file + rename); the lock is removed on normal exit, SIGINT and SIGTERM. Repeated `ensureAll()` calls (many pi sessions, `/pi-status:sidebar enable`/`reload`, reactivations) therefore never stack daemons.
- Each tick (every `--interval-ms`, default 1000 ms) the daemon lists every window on the server (`tmux list-windows -a -F '#{window_id}'`), reads each window's panes (`tmux list-panes -t <window> -F '#{pane_id}\t#{@pi_sidebar}'`), skips windows that already have a `@pi_sidebar=1` pane, and otherwise splits a left pane (`-hbf -l <width> -d -t <window>`) running the same `watch` command with `--color`, using the daemon's own working directory, then marks it `@pi_sidebar=1`. A window whose pane list cannot be read is skipped — a failed read never causes a duplicate split.
- The daemon exits 0 when tmux can no longer list windows (the server is gone) or, with `--exit-when-empty N` (`N > 0`), after `N` seconds with no live records in the store. As in `watch`, the timer starts at the first scan that sees zero records and resets whenever any record is seen.
- Nothing kills the daemon on pi shutdown, `/pi-status off` or deactivation; it ends with the tmux server or through `--exit-when-empty`. Closing one of its panes is still safe: while the daemon is alive, the next tick recreates it. To stop it use `/pi-status:sidebar disable` (or `toggle` when a sidebar pane exists), `node sidebar-cli.ts close-all`, or kill the pid recorded in the lock file (`pkill -f 'sidebar-cli.ts ensure-all'`).
- Panes are created by the daemon, not by the pi process, so `/pi-status status` shows `pane=-` (and `window=<window>` of the pi's own window).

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
      "exitWhenEmptySeconds": 600
    }
  }
}
```

`width` is clamped to 4–500; non-numeric values fall back to the defaults. Booleans (`enabled`, `allSessions`) accept only `true`/`false`; any other value falls back to the default. Unknown keys in an existing config file — including keys removed in v5 — are ignored without error, and a config layer that only sets `tmux.sidebar.width` keeps the other sidebar defaults above. The sidebar is always maintained in every tmux window, so there is no window-scope option.

See `config.example.json`.
