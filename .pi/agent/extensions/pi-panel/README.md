# pi-panel

Panel surfaces for Pi: the tmux sidebar (pane lifecycle, per-server `ensure-all` daemon, card rendering, click jump / collapse) and the agent-side card publisher that feeds it. `pi-panel` imports from `../pi-status` (`render.ts`, `store.ts`, `aggregate.ts`, `worktree.ts`); `pi-status` never imports `pi-panel`.

## Architecture

```
              ~/.pi/agent/pi-status.json   render.{lines,modules,focus}
                             │
                ┌───────────────────────────────────────┐
                │ pi-status    library + data           │
                │ render.ts    renderLines() + timing   │
                │ config-render.ts · store.ts · tmux.ts │
                └────────────┬───────────┬──────────────┘
                             │           │
                     ┌───────┘           └───────────────────────┐
                     ▼ import only                               ▼ import only
   ┌──────────────────────────────────┐                 ┌────────────────────┐
   │ pi-statusline  thin footer shell │                 │ pi-panel           │
   │ ctx.ui.setFooter()               │                 │ sidebar + cards    │
   │ /statusline                      │                 │ /pi-panel:sidebar │
   └──────────────────────────────────┘                 └────────────────────┘
pi-statusline ──import──▶ pi-status ◀──import── pi-panel   (never the reverse)
```

Files: `index.ts` (extension: config, card publisher, panel table + `/pi-panel:sidebar`), `pane.ts` (`TmuxSidebar`: detached tmux commands), `sidebar.ts` (`renderSidebarLines`: card layout + click hits), `sidebar-cli.ts` (the standalone CLI run inside the sidebar pane and as the `ensure-all` daemon).

## Card publisher

The agent side renders its own footer lines into `card: { width, lines }` in the pi-status store record, which is what the sidebar draws.

- Activation: `session_start` in a TUI session (`hasUI && mode === "tui"`) with `cfg.enabled` true opens `new StatusStore(cfg.store.directory)`, renders once immediately, and starts a `CARD_RENDER_INTERVAL_MS = 1000` ms timer (unref'd). A `session_start` while `enabled` is false skips activation entirely.
- Each tick (and each reaction to an event) computes `width = computeCardWidth(cfg.sidebar.width)` — `Math.max(8, Math.trunc(width) - 4)` for the `│ ` and ` │` chrome, and `30` when the configured width is not a finite number — then calls `renderLines(ctx, undefined, width, {})`, so card content follows pi-status's `render` config (`lines`, `modules`, `focus`) with no footer data.
- It re-renders on every `pi-status:update` whose `directory` matches its own store directory and whose `pid` is absent or its own pid, and on every pi-status `subscribeRenderInvalidation` notification (state/focus/timing changes, the 1 s elapsed ticker and the 100 ms animation frame ticker). This is what makes an array `valueMap` entry (e.g. an animated `piState` spinner) repaint faster than the 1 s card timer; `sameCard` keeps identical snapshots from being written.
- The snapshot is written with `store.publishCard({ width, lines })` only when the record exists for this pid and the new snapshot differs from the on-disk `card` (`sameCard` compares width and every line). A render throw, a missing record, or a failed patch is a silent no-op retried on the next tick / update.
- `session_shutdown` clears the timer and closes the store handle; the record, its `card` key and any sidebar panes are left untouched.

## Sidebar lifecycle

- `session_start` (TUI, `cfg.enabled` and `cfg.sidebar.enabled` true) calls `TmuxSidebar.ensureAll()`, which fires the detached command `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`. `<node>` is the absolute `process.execPath` (the tmux server's `PATH` is not guaranteed).
- `TmuxSidebar.create()` returns `null` (and the sidebar stays off) when `config.enabled` is false, when `$TMUX` or `$TMUX_PANE` is missing, or when `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` yields nothing. Because `sidebar.enabled: false` turns auto-open off through this same guard, the `/pi-panel:sidebar` command calls `TmuxSidebar.create()` with `{ ...cfg.sidebar, enabled: true }`, so `enable`, `disable`, `reload` and `toggle` still work while auto-open is off.
- The daemon is a per-tmux-server singleton: it holds `<store>/sidebar-ensure-all-<hash>.lock` (12 hex chars of the sha256 of the tmux server id from `$TMUX`, `default` when `TMUX` is unset; the pid inside, mode 0600). A second daemon that finds a live pid there exits 0 silently; a malformed or dead-pid lock is replaced atomically; the lock is removed on normal exit, SIGINT and SIGTERM.
- Every window on the tmux server gets a sidebar pane: the daemon always runs with `--all-windows` and creates a left pane (`split-window -hbf -l <width> -d`) in each window that has no `@pi_sidebar=1` pane. The pane is marked `@pi_sidebar=1` and runs `node <abs sidebar-cli.ts> watch ...`.
- `sidebar.allSessions` only selects the display scope forwarded to the panes (`--all-sessions` lists every agent on the tmux server, `--session` lists only agents in the tmux session containing the pane). It never changes which windows the daemon targets.
- `sidebar.exitWhenEmptySeconds` (default 600, `0` = never) is forwarded as `--exit-when-empty`: the pane / daemon exits after that many seconds with no live records in the store.
- Panes are never killed on `session_shutdown`, `enabled: false` or deactivation. Only `/pi-panel:sidebar disable` (or `toggle` when a pane exists) or `sidebar-cli.ts close-all` stops the daemon and kills the `@pi_sidebar=1` panes. Closing one pane is safe: while the daemon is alive the next tick recreates it.

## Command `/pi-panel:sidebar`

Panel commands live under the `pi-panel:` namespace: every panel entry in the extension's panel table registers `/pi-panel:<panel>`, so future panels are `/pi-panel:<panel>` too (e.g. `/pi-panel:kanban`). The extension directory and its config file keep the `pi-panel` / `pi-panel.json` names regardless of the command namespace.

`/pi-panel:sidebar [enable|disable|reload|toggle]` is registered with argument completions (`panelCompletions` offers `enable`, `disable`, `reload`, `toggle`). Only the first word is read, it is lower-cased (case-insensitive), extra words are ignored, and each action is repeat-safe. Outside the TUI it warns `pi-panel:sidebar: unavailable outside the TUI` and does nothing (the notice is skipped when the host has no UI at all).

- `enable` — sets `sidebar.enabled = true` at runtime and ensures the sidebar (`pi-panel:sidebar: enabled`; when tmux is unavailable it warns `pi-panel:sidebar: enabled (tmux unavailable)` and the runtime flag is still set).
- `disable` — sets `sidebar.enabled = false` at runtime and runs `close-all` (stops the daemon with SIGTERM, kills every `@pi_sidebar=1` pane server-wide); notifies `pi-panel:sidebar: disabled` (warning suffix ` (tmux unavailable)`). The store record is not removed.
- `reload` — calls `resetRenderConfigCache()` and fires `reload-all`, then notifies `pi-panel:sidebar: reloaded` (warning suffix ` (tmux unavailable)`). It never changes `sidebar.enabled`.
- `toggle` — if `hasAnyPane()` (any pane on the tmux server is marked `@pi_sidebar=1`) it behaves like `disable` and notifies `pi-panel:sidebar: off`, otherwise like `enable` and notifies `pi-panel:sidebar: on`; tmux being unavailable makes `hasAnyPane()` false, so the enable path is taken.
- No argument — info notification with two lines: `pi-panel:sidebar: enabled=<bool> panes=<yes|no> width=<w>` and `usage: /pi-panel:sidebar [enable|disable|reload|toggle]`; an unrecognized argument prints the same two lines at warning level.

`enable`/`disable` flip the runtime flag only; it is never written back to a config file. The commands go through `tmux run-shell -b`, so panes and the daemon change on the next daemon tick (about a second), not synchronously inside the handler.

## Card layout

```
Pi agents · 2 · 1 running

▌ pi-status
╭──────────────────────────────────────╮
│   ~/src/app   main                   │
│   claude-opus  high  priority        │
├──────────────────────────────────────┤
│ Subagents · 2 · 1 running          ▾ │
│ ⠧ worker login · 12.4k tok · 50s     │
│   ✓ explore scan · 3.1k tok · 45s    │
╰──────────────────────────────────────╯
▌ pi-panel
╭──────────────────────────────────────╮
│ statusline pending…                  │
╰──────────────────────────────────────╯
```

- Empty store: the whole render is `Pi agents · 0`, a blank line, `no active agents`.
- Header: `Pi agents · <N>`, plus ` · <G> running` when any visible record is in state `gen`, then one blank line.
- Project blocks: records are grouped by project name `parseProjectName(worktree.root ?? cwd ?? "")` (`?` when empty), blocks sorted by project name ascending and headed by `▌ <project>`. Inside a block agents are sorted by label ascending (worktree branch, else worktree name, else the project name of `cwd`, else `-`), then state priority `gen` < `done` < `idle`, then `updatedAt` descending, then `pid` ascending.
- Card frame: each agent is a card of width `W` — the render width is `--cols N`, else the tmux `#{pane_width}`, else 80, clamped to at least 12 columns (and at most 500). Frame lines are `╭─╮` (top), `├─┤` (separator) and `╰─╯` (bottom) of width `W`; each content line is `│ ` + content fitted to `W-4` visible columns + ` │`. Fitting is ANSI-aware and keeps SGR sequences, truncating with a trailing `…` and padding with spaces so the borders align.
- Card content is `record.card.lines` (the card lines published by this extension); ANSI is kept in color mode and stripped when color is off. When `card` is absent or empty the card shows a single dim placeholder line `statusline pending…` — no other content is synthesized.
- Subagent section (only when `record.subagents` is non-empty): a separator frame line, then a toggle header content line `Subagents · <N>` (plus ` · <R> running` when `R` subagents are `queued`/`running`) with a right-aligned `▾` (expanded) or `▸` (collapsed) marker, then the rows, then the card's bottom border. Rows start at the status glyph — no `- ` prefix — and are rendered as `"  ".repeat(min(depth, 3) - 1) + "<glyph> <type> <description>[ · <tokens> tok] · <duration>"`, so the nesting indent is the only indentation left; glyphs are running `●` (animated, see below), queued `○`, completed `✓`, steered `»`, aborted/stopped `■`, error/failed `✗`, anything else `·`; the description is whitespace-collapsed (falling back to `type`); `running`/`queued` rows show `now - startedAt`, finished rows show `durationMs` (`45s` / `2m` / `1h30m`); tokens read `950` / `12.3k` / `1.2M`. At most 8 rows (`maxSubagents`), followed by one `  … +<k> more` line when more were hidden.
- The `running` subagent glyph animates: it is drawn from pi-status's `piState` module `valueMap` array entry (shipped `piState.valueMap.gen` = braille frames, 100 ms per frame), picked as `frames[Math.floor(now / 100) % frames.length]` from the renderer's own `now` (`options.now`), so the store record stays static. Frames are read host-free from the same pi-status config layers (`~/.pi/agent/pi-status.json` then `pi-status/config.json`, the project layer is skipped since the sidebar does not know the agent's cwd); with no array entry configured (or a single frame) the row keeps the static `●`. Only `running` rows animate — `queued`, `completed`, `steered`, `aborted`, `stopped`, `error`, `failed` and the unknown `·` glyph never change, and neither colors nor the `Subagents · N · R running` / `Pi agents · N · R running` headers animate.
- Cards are stacked directly with no blank line between them (also between project blocks); there is no trailing blank line after the last card.
- Viewport: when `rows` is set (`--rows N`, or the pane's `#{pane_height}` in the `watch` loop; `0`/omitted = unlimited), the render is clipped to the window `scrollOffset .. scrollOffset + rows - 1` and hits are re-based to viewport rows; `scrollOffset` is clamped to `0 .. max(0, totalRows - rows)`. `renderSidebarLines` reports `totalRows`, `scrollOffset`, `maxScrollOffset` and `animating` (true when a *visible* row is driven by the frame clock: a drawn `running` subagent row with a ≥2-frame `piState` array — collapsed sections, rows hidden by `maxSubagents` and rows clipped out of the viewport do not count). At scroll offset 0 the top of the list is always visible, so overflow no longer pushes earlier lines off-screen.
- Focused card: only the agent whose `tmux.paneId` equals the active pane of the sidebar pane's own tmux window (`hostPaneId`, re-probed with `tmux display-message -p -t <window> '#{pane_id}'` on a data refresh — interval tick, store change, resize — at most once per `HOST_PANE_PROBE_MS` (500 ms), skipped entirely when the sidebar's window hosts no agent record or when color is off; not on scroll or toggle repaints. The window comes from `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` resolved once at start) is drawn with a gray background `\x1b[48;2;54;58;79m` across every line of that card, re-applied right after every inner `\x1b[0m` and reset at the end of the line, and its frame lines use the blue accent instead of the comment gray. This only happens in color mode — with `color: false` `renderSidebarLines` returns plain text with no SGR bytes (card ANSI is stripped too) and `watch` skips the active-pane query. Records without `tmux` and records in other panes — including several agents sharing one window — are never focused; the highlight follows pane focus on the next redraw (every `--interval-ms` tick, 1 s by default).
- Every returned line is at most `W` visible columns and lines never wrap.
- Color is on for a TTY stdout in `watch` or with `--color`, off for `--once` unless `--color`; `--no-color` forces it off, so `renderSidebarLines` emits no SGR bytes and the card's ANSI is stripped. `--no-color`/`--color` is the last flag on the command line that wins. This escape-free guarantee covers the card content only: `watch` still writes cursor and repaint sequences regardless of color — `\x1b[?25l` on start, `paintFrame` for every frame and `\x1b[?25h` on exit (plus the `\x1b[?1000h\x1b[?1006h` / `\x1b[?1000l\x1b[?1006l` mouse sequences when mouse is on). Only `--once` writes just the frame text, and without `--color` that output contains no escape bytes at all.

## Clicks

- `watch` enables mouse reporting with `\x1b[?1000h\x1b[?1006h` when stdout is a TTY and `--no-mouse` was not given, unconditionally hides the cursor (`\x1b[?25l`) on start and restores it (`\x1b[?25h`) on exit, plus `\x1b[?1000l\x1b[?1006l` on exit when mouse is on. tmux needs `set -g mouse on` so clicks reach the pane. `--no-mouse` disables mouse handling; `--once` prints one plain frame and never handles clicks.
- Left click (SGR mouse button 0, final `M`) on any card line — border, content line, divider, subagent row — or on the project header (which jumps to the first agent of that block) jumps to that agent's pane: when the agent lives in the sidebar's own tmux session it runs `tmux select-window -t <window>` (if the agent has a window) then `tmux select-pane -t <pane>`; when the agent lives in another session (possible with `--all-sessions`) it resolves the sidebar's session and the target pane's session with `display-message`, then runs `tmux switch-client -c <client> -t <pane>` for every client attached to the sidebar's session (that single command switches session, current window, and active pane).
- Mouse wheel up/down (SGR mouse buttons 64/65, final `M`) scrolls the viewport by 3 lines per notch (`SCROLL_STEP`), clamped to `0 .. maxScrollOffset`, repainting immediately from cached records with no store read and no tmux call. Click hits are matched against the visible (viewport-relative) hit rows.
- Left click on the `Subagents … ▾/▸` toggle row flips that agent's subagent section between collapsed and expanded and redraws immediately (bypassing the 100 ms draw throttle) from cached records; it never runs `select-window` or `select-pane`.
- The `  … +<k> more` overflow row has no hit and is not clickable.
- Clicks are ignored when the hit belongs to another tmux server, has no `paneId`, or the record has no tmux location (records without `tmux` produce no hits at all).
- Collapsed state lives in the `watch` process's memory only, keyed by agent id (`sessionId`, else `String(pid)`); restarting the pane or `--once` resets every section to expanded.
- In raw mode Ctrl-C arrives as byte `\x03` and stops the pane.

## Manual CLI (`sidebar-cli.ts`)

`node sidebar-cli.ts <command>` — `-h` / `--help` prints the usage to stderr and exits 0; a parse error prints `sidebar: <error>` plus the usage and exits 2. The usage text is:

```
Usage:
  sidebar-cli.ts watch [--store DIR] [--interval-ms MS] [--exit-when-empty SECONDS]
                       [--all-sessions|--session] [--cols N] [--rows N] [--no-mouse]
                       [--color|--no-color] [--once]
  sidebar-cli.ts ensure [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS]
  sidebar-cli.ts toggle [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS]
  sidebar-cli.ts ensure-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session]
                            [--interval-ms MS] [--exit-when-empty SECONDS]
  sidebar-cli.ts close-all [--store DIR]
  sidebar-cli.ts reload-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session] [--exit-when-empty SECONDS]
```

Defaults: `--interval-ms 1000` (minimum 50), `--width 34` (clamped 4–500), `--cols 0` (0 = resolve from the pane), `--rows 0` (0 = resolve the pane's `#{pane_height}` in the `watch` loop; `--once` only clips with an explicit `--rows` and never queries the pane height), `--exit-when-empty 0` (never exit), `--all-sessions` (otherwise `--session`), `--all-windows` (otherwise `--current-session`), mouse on. `--all-windows|--current-session` and `--all-sessions|--session` are two independent groups; in each group the last flag on the command line wins. `--interval-ms`, `--width`, `--cols` and `--rows` are truncated to integers and clamped (to ≥ 50, 4–500, 0–500 and 0–500 respectively). `--exit-when-empty` is clamped to 0 … `Number.MAX_SAFE_INTEGER` but is **not** truncated, so fractional seconds are accepted by `parseArgs` and used as-is by `watch` (`seconds * 1000`); the daemon commands built for `ensure-all` / `reload-all` truncate it with `Math.trunc` before forwarding. A non-numeric value for any numeric flag is a parse error.

- `watch` repaints in place with `paintDiff(prev, lines)`, a row diff: only rows whose text changed are written, each as `\x1b[<n>;1H` + row + `\x1b[0m\x1b[K`; each paint chunk starts with `\x1b[H` (cursor home, never `\x1b[2J`). It never emits ED 2 (`\x1b[2J`) — tmux turns ED 2 into a scroll-up of the visible screen, so a clear+redraw every tick/frame pushed one full frame per repaint into that pane's scrollback (17 sidebars × 1M-line history limit ballooned the tmux server's memory and redraw cost over hours) — and no newlines, so it never scrolls. Repainting every row on every frame also made tmux re-send the whole pane to the client and bounce the terminal cursor between panes (visible flicker); with the diff, a 10 Hz spinner rewrites exactly one row. A chunk is empty when nothing changed (idle tick), and the very first paint clears below the frame once with `\x1b[J`.
- `watch` — the pane renderer. It resolves the render width once (`--cols` when > 0, else the tmux `#{pane_width}` of `$TMUX_PANE`, else 80, capped at 500), resolves the sidebar's tmux window once, the viewport height (`--rows` when > 0, else the tmux `#{pane_height}` of `$TMUX_PANE`, else unlimited) at start and again on `SIGWINCH`, and (with `--session`) the pane set of its tmux session. It redraws on every store change, on every `--interval-ms` tick, and on `SIGWINCH`, at most once per 100 ms (`MIN_DRAW_GAP_MS`) — card content that animates (e.g. an array `valueMap` entry in pi-status) repaints as the card publisher rewrites the store record. In addition, while the last rendered frame reported `animating`, the loop requests its own draws at the 100 ms frame cadence (the pi-status valueMap frame length, still capped by `MIN_DRAW_GAP_MS`) from cached records: it neither raises the 1 s data tick nor re-reads the store or probes tmux, and `paintDiff` writes only the row whose glyph changed, so an idle parent with a running subagent costs one row per frame. The animation stops on its own once no visible running subagent row is drawn (e.g. after the record reports the subagent completed, the section is collapsed, or the row scrolls out of view). Data refreshes (tick, store change, resize) re-read the store and, in color mode, re-resolve the active pane of the sidebar's window so the focused card follows pane focus; scroll and toggle repaints reuse the cached records and focused pane without reading the store or calling tmux. `--once` prints a single frame (clipped only by an explicit `--rows`) and exits 0 without mouse handling. With `--exit-when-empty N` (`N > 0`) it exits 0 after N seconds in which the store listed zero records.
- `ensure` / `toggle` — require `$TMUX` and `$TMUX_PANE`; without them they print `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` to stderr and exit 0. Both resolve the current window with `display-message #{window_id}` and read its panes; `ensure` reuses an existing `@pi_sidebar=1` pane or splits a left pane `-hbf -l <width> -d -P -F '#{pane_id}' -c <cwd> <watch command>` and marks it `@pi_sidebar=1`; `toggle` kills the existing marked pane instead, or ensures one when none exists.
- `ensure-all` — the per-server daemon (runs in the foreground until interrupted). With `--current-session` and no `$TMUX_PANE` it prints `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` and exits 0 without taking the lock. Otherwise it takes the lock and loops: list target windows (`--all-windows` = `tmux list-windows -a`, `--current-session` = `tmux list-windows -t "$TMUX_PANE"`), skip windows that already have a `@pi_sidebar=1` pane, split a left pane in each remaining window with the same `watch` command (`--color` is always used for panes the daemon creates), then sleep out the rest of the interval. A window whose pane list is empty is skipped — a failed read never causes a duplicate split. It exits 0 when tmux can no longer list target windows, or after `--exit-when-empty N` (N > 0) seconds with no live records in the store; the timer starts at the first scan that sees zero records and resets whenever any record is seen. The lock is released on normal exit, SIGINT and SIGTERM.
- `close-all --store DIR` — stops the daemon for this tmux server (SIGTERM the pid from the lock file, poll up to 500 ms at 20 ms intervals, remove the lock), then runs `tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'` and `tmux kill-pane -t <pane_id>` for every line marked `@pi_sidebar=1`. Unmarked panes are never touched, but it is server-wide: sidebar panes in other tmux sessions go too. A failing `list-panes` or `kill-pane` is skipped; never writes to stdout/stderr and exits 0.
- `reload-all` — runs the same `close-all` steps synchronously, then starts a fresh `ensure-all` daemon detached through `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n>'`. The daemon recreates the sidebar panes on its first tick. Exits 0.

Lock path: `<store>/sidebar-ensure-all-<hash>.lock`, where `<hash>` is the first 12 hex characters of sha256 of the tmux server id (from `$TMUX`, or the literal `default` when `TMUX` is unset).

Session scope: `allSessions: true` (`--all-sessions`) lists every live pi agent recorded for the same tmux server; `allSessions: false` (`--session`) lists only records whose `tmux.paneId` belongs to the pane set of the tmux session containing `$TMUX_PANE` (`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`), dropping records without a `tmux` location. If tmux cannot answer the pane query, `--session` falls back to no filtering and the pane keeps running.

## Config (`~/.pi/agent/pi-panel.json`)

Layers (later overrides earlier):

1. built-in defaults
2. `~/.pi/agent/pi-panel.json`
3. `pi-panel/config.json` next to this extension
4. `<cwd>/.pi/pi-panel.json` (trusted projects only)

`mergeConfig` merges top-level keys shallowly and the `store` / `sidebar` blocks one level deep, so a layer that only sets `sidebar.width` keeps the other sidebar defaults.

```json
{
  "enabled": true,
  "store": { "directory": "" },
  "sidebar": {
    "enabled": true,
    "width": 34,
    "allSessions": true,
    "exitWhenEmptySeconds": 600
  }
}
```

- `enabled` — master switch for the extension: when false the agent side does not activate at all (no card publishing, no `ensure-all` on `session_start`).
- `store.directory` — must match pi-status's `store.directory` so the card patch and the sidebar's record watch see the same `<pid>.json` files. Empty (or non-string) uses the default (`$XDG_RUNTIME_DIR/pi-status`, else `/tmp/pi-status-<uid>`).
- `sidebar.enabled` — auto-start the `ensure-all` daemon on `session_start`.
- `sidebar.width` — sidebar pane width in columns, an integer clamped to 4–500 (the published card renders at `width - 4`, minimum 8).
- `sidebar.allSessions` — boolean, selects the daemon's `--all-sessions` (true) or `--session` (false) display scope.
- `sidebar.exitWhenEmptySeconds` — integer clamped to ≥ 0; the pane / daemon exits after that many seconds without live records, `0` means never exit (default 600).

Booleans (`enabled`, `sidebar.enabled`, `sidebar.allSessions`) accept only real `true`/`false`; anything else falls back to the default. Non-numeric `width` / `exitWhenEmptySeconds` fall back to their defaults. See `config.example.json` for the annotated template.

## Notes

- Everything here is TUI-driven: non-TUI sessions (`hasUI=false` or `mode !== "tui"`) publish nothing, touch no store and run no tmux command.
- Card content follows pi-status's `render` config in `~/.pi/agent/pi-status.json`.
- Run `/pi-panel:sidebar reload` (resets the render config cache and restarts the panes) or `/reload` after config or code edits.
- tmux users: `set -g mouse on` for clicks, `set -g focus-events on` for focus state.
