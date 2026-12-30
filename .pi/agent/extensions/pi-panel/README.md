# pi-panel

Panel surfaces for Pi: the tmux sidebar (pane lifecycle, per-server `ensure-all` daemon, per-store renderer daemon + thin painter panes, card rendering, click jump / collapse) and the agent-side card publisher that feeds it. `pi-panel` imports from `../pi-status` (`render.ts`, `store.ts`, `aggregate.ts`, `worktree.ts`); `pi-status` never imports `pi-panel`.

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
   │ /pi-statusline                   │                 │ /pi-panel:sidebar │
   └──────────────────────────────────┘                 └────────────────────┘
pi-statusline ──import──▶ pi-status ◀──import── pi-panel   (never the reverse)
```

Sidebar render path (default `sidebar.renderer: "daemon"`; `"local"` keeps the old per-pane watch):

```
tmux server
  ensure-all (node, once per tmux server) ── every ~2s: dead lock pid → spawn renderer daemon
     ├─ splits one sidebar pane per window (painter, or node watch as fallback)
     ▼
  renderer daemon (node, one per store + tmux server)
     ├─ single store fs.watch + list() · single renderSidebarLogicalFrame per (scope, width, color)
     ├─ single `list-panes -a` active-pane query · <store>/sidebar-ui.json (shared collapsed set)
     ▼  UDS $XDG_RUNTIME_DIR/pi-panel/d-<hash12>.sock  (NDJSON, proto 1)
  sidebar pane viewers (one per window; scroll + focus + clipping are local)
     ├─ sidebar-painter  (Go, built on demand from sidebar-painter.go)
     └─ node watch --renderer daemon  (used when the painter cannot be built)
```

Files: `index.ts` (extension: config, card publisher, panel table + `/pi-panel:sidebar`), `pane.ts` (`TmuxSidebar`: detached tmux commands), `sidebar.ts` (`renderSidebarLines` + `renderSidebarLogicalFrame`: card layout, click hits), `sidebar-cli.ts` (the standalone CLI: `watch` viewer, `ensure`/`ensure-all`/`close-all`/`reload-all`, `daemon` + `status`), `sidebar-daemon.ts` (the renderer daemon), `sidebar-viewer.ts` (node daemon client, `watch --renderer daemon`), `sidebar-protocol.ts` (wire protocol, socket/lock paths, daemon lock), `sidebar-state.ts` (`sidebar-ui.json` shared collapsed state), `sidebar-paint.ts` (`paintDiff`), `sidebar-input.ts` (mouse parser + click jump), `sidebar-painter.go` (Go thin viewer). Tests: `sidebar.test.ts`, `sidebar-cli.test.ts`, `sidebar-cli-daemon.test.ts`, `sidebar-daemon.test.ts`, `sidebar-viewer.test.ts`, `sidebar-state.test.ts`, `index.test.ts`, `pane.test.ts`.

## Card publisher

The agent side renders its own footer lines into `card: { width, lines }` in the pi-status store record, which is what the sidebar draws.

- Activation: `session_start` in a TUI session (`hasUI && mode === "tui"`) with `cfg.enabled` true opens `new StatusStore(cfg.store.directory)`, renders once immediately, and starts a `CARD_RENDER_INTERVAL_MS = 1000` ms timer (unref'd). A `session_start` while `enabled` is false skips activation entirely.
- Each tick (and each reaction to an event) computes `width = computeCardWidth(cfg.sidebar.width)` — `Math.max(8, Math.trunc(width) - 4)` for the `│ ` and ` │` chrome, and `30` when the configured width is not a finite number — then calls `renderLines(ctx, width, {})`, so card content follows pi-status's `render` config (`lines`, `modules`, `focus`). Branch and the `ext-status` modules (service-tier, orchestrate, pi-title, metrics-today-*) come from the pi-status render kernel (`readGitBranch`, `setExternalStatus`), so the card shows the same values as the footer without needing a FooterDataProvider of its own.
- It re-renders on every `pi-status:update` whose `directory` matches its own store directory and whose `pid` is absent or its own pid, and on every pi-status `subscribeRenderInvalidation` notification (state/focus/timing changes, the 1 s elapsed ticker and the 100 ms animation frame ticker). This is what makes an array `valueMap` entry (e.g. an animated `piState` spinner) repaint faster than the 1 s card timer; `sameCard` keeps identical snapshots from being written.
- The snapshot is written with `store.publishCard({ width, lines })` only when the record exists for this pid and the new snapshot differs from the on-disk `card` (`sameCard` compares width and every line). A render throw, a missing record, or a failed patch is a silent no-op retried on the next tick / update.
- `session_shutdown` clears the timer and closes the store handle; the record, its `card` key and any sidebar panes are left untouched.

## Sidebar lifecycle

- `session_start` (TUI, `cfg.enabled` and `cfg.sidebar.enabled` true) calls `TmuxSidebar.ensureAll()`, which fires the detached command `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n> [--renderer daemon]'` (`--renderer daemon` is only appended in daemon mode, the default; the CLI's own default is `local`). `<node>` is the absolute `process.execPath` (the tmux server's `PATH` is not guaranteed).
- `TmuxSidebar.create()` returns `null` (and the sidebar stays off) when `config.enabled` is false, when `$TMUX` or `$TMUX_PANE` is missing, or when `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` yields nothing. Because `sidebar.enabled: false` turns auto-open off through this same guard, the `/pi-panel:sidebar` command calls `TmuxSidebar.create()` with `{ ...cfg.sidebar, enabled: true }`, so `enable`, `disable`, `reload` and `toggle` still work while auto-open is off.
- The `ensure-all` daemon is a per-tmux-server singleton: it holds `<store>/sidebar-ensure-all-<hash>.lock` (12 hex chars of the sha256 of the tmux server id from `$TMUX`, `default` when `TMUX` is unset; the pid inside, mode 0600). A second daemon that finds a live pid there exits 0 silently; a malformed or dead-pid lock is replaced atomically; the lock is removed on normal exit, SIGINT and SIGTERM.
- Every window on the tmux server gets a sidebar pane: the daemon always runs with `--all-windows` and creates a left pane (`split-window -hbf -l <width> -d`) in each window that has no `@pi_sidebar=1` pane. The pane is marked `@pi_sidebar=1` and runs the compiled Go painter in daemon mode (`sidebar-painter --socket <path> --window <window id> --all-sessions|--session --color --exit-when-empty <n>`) or, while the painter is unavailable, `node <abs sidebar-cli.ts> watch ... --renderer daemon`; in local mode it runs `node <abs sidebar-cli.ts> watch ...` (see Renderer daemon). Creating a pane also guards it: the pane option `synchronize-panes off` keeps it out of `synchronize-panes on` windows, and per-window `window-resized[9999]` / `window-layout-changed[9999]` hooks keep the sidebar at `sidebar.width` columns across terminal resizes and layout commands (`select-layout`, `resize-pane`, splits); tmux clamps it to leave at least one column when the window is narrower than the sidebar. When a layout would stack the sidebar as a full-width row (`tiled`, `even-vertical`, `main-horizontal`, ...), the layout hook detects it (`window_id == <this window>`, and `pane_height != window_height` or `pane_left != 0`) and re-opens the sidebar as the full-height left column (`break-pane -d` + `join-pane -hbfd -l <width>`), keeping the previously active pane active; both hooks are wrapped in `if-shell -F '#{==:#{window_zoomed_flag},0}'` so they skip while a pane is zoomed (resizing would unzoom the window) and run again on unzoom. The layout hook ends outside that wrapper with an auto-exit check: when the sidebar is the only pane left in its window (`window_panes == 1`, the lone pane is the active one so `@pi_sidebar == 1` holds, and `@pi_sidebar_moving != 1`) it runs `kill-pane` on itself, so closing the last agent pane destroys the window instead of leaving a sidebar-only one. The rebuild is latched by the window option `@pi_sidebar_rebuild` (set before break, cleared when the column is back): a rebuild that fails to restore the column can never loop, and the latch is also cleared by the next layout change once the column is good or by `ensure-all`. While the pane is being relocated the hook sets the window option `@pi_sidebar_moving`; `ensure-all` skips sidebar creation for a window carrying that marker (and clears both transient markers) so it never mistakes the `break-pane` gap for a missing sidebar and splits a second one. `ensure-all` enforces **one sidebar per window**: if a window ever holds several `@pi_sidebar=1` panes it keeps the canonical one (full-height left column, else the current guard, else first), re-applies the guard hooks to it and kills the extras; `toggle` kills every marked pane. The pane option `@pi_sidebar_guard` records `<version>:<width>` (currently `5:<width>`); `ensure-all` repairs existing sidebar panes once when that marker is missing or stale (re-applying the sync opt-out, both hooks, the resize and the marker) or when the pane's effective `synchronize-panes` is on.
- In daemon mode `ensure-all` also supervises the renderer daemon: at most once every 2 s it checks the daemon lock's pid and spawns a detached `node sidebar-cli.ts daemon --store <dir> --renderer daemon` when no live daemon holds it. The renderer daemon is a separate process, not part of `ensure-all`.
- `sidebar.allSessions` only selects the display scope forwarded to the panes (`--all-sessions` lists every agent on the tmux server, `--session` lists only agents in the tmux session containing the pane). It never changes which windows the daemon targets.
- `sidebar.exitWhenEmptySeconds` (default 600, `0` = never) is forwarded as `--exit-when-empty`: the pane (and in local mode the `watch` loop) exits after that many seconds with no live records in the store, and the `ensure-all` daemon exits after that many seconds with an empty store. In daemon mode the viewport's exit is driven by each frame's `storeRecordCount`.
- Panes are never killed on `session_shutdown`, `enabled: false` or deactivation. Only `/pi-panel:sidebar disable` (or `toggle` when a pane exists) or `sidebar-cli.ts close-all` stops the ensure-all daemon and the renderer daemon (both SIGTERM) and kills the `@pi_sidebar=1` panes. Closing one pane is safe: while `ensure-all` is alive the next tick recreates it.

## Renderer daemon (`sidebar.renderer: "daemon"`, default)

In daemon mode the sidebar is rendered by a separate process that owns the only store watch, the only render pass and the only active-pane tmux probe; the panes are thin viewers that only paint frames and report input.

- **Process and lock.** One daemon runs per `(store, tmux server)`; it holds `<store>/sidebar-daemon-<hash12>.lock` (first 12 hex chars of sha256 of the tmux server id, pid inside, mode 0600; a malformed or dead-pid lock is replaced atomically, a live one makes a second daemon return 0 at once). `ensure-all` supervises it — at most once every 2 s it checks that pid (`readLiveDaemonLockPid`) and spawns a detached `node sidebar-cli.ts daemon --store <dir> --renderer daemon` when it is missing or dead. The daemon exits 0 after 60 s with no connected clients (the idle timer is armed at listen and after the last client disconnects), on SIGINT/SIGTERM, or when the socket server errors; it unlinks its socket and releases the lock on shutdown.
- **Work per refresh.** The daemon owns one `StatusStore.subscribe` watch and calls `store.list()` once per refresh (1 s tick plus a 10 ms-debounced wake on store or shared-state changes); records are kept only when `record.tmux.serverId` matches the tmux server id (`default` when `TMUX` is unset). Per frame key `(scopeKey, width, color)` — `scopeKey` is `*` for `--all-sessions`, else `session:<sessionId>` (from `hello.sessionId`, else one `tmux display-message -p -t <paneId> '#{session_id}'`) — it calls `renderSidebarLogicalFrame` once. Session scopes additionally keep only records whose pane is in `tmux list-panes -s -t <sessionId> -F '#{pane_id}'` (re-queried per refresh; a failed or empty answer yields the empty-state rows, unlike local mode's no-filter fallback). A single `tmux list-panes -a -F '#{window_id}\t#{pane_id}\t#{pane_active}'`, throttled to 500 ms, fills `activePaneByWindow` for every client. While any cached frame is `animating` the daemon re-renders at the 100 ms frame cadence from cached records (no store read, no tmux). A frame whose content (everything except `seq`) is unchanged is not re-sent. Per-client backpressure keeps at most one pending frame; malformed lines are skipped and socket errors drop only that client.
- **Socket and protocol.** `$XDG_RUNTIME_DIR/pi-panel/d-<hash12>.sock` (12 hex chars of sha256 of `<store>\0<serverId>`), mode 0600 in a 0700 directory; when `XDG_RUNTIME_DIR` is unset the directory is `$TMPDIR/pi-panel-<uid>`, which is also the fallback when the socket path would exceed 100 bytes. NDJSON, `proto: 1`. Clients send `hello {proto, client?, paneId?, windowId?, sessionId?, allSessions, width, color}`, `resize {width}` (clamped 4–500, re-renders for the new key), `toggle {agentId}` and `ping`. The daemon sends `hello_ok {proto, pid, seq}`, `frame`, `pong`, `error` and `bye`. Access control is the 0700 directory / 0600 socket mode only — there is no peer-credential check.
- **Frame.** Viewport-independent: `seq`, `width`, `totalRows`, `animating`, `collapsed[]`, `rows[]` (`{text, focused?, agentId?, animating?}`; `focused` — the focus-styled variant — is present only when the client requested color), `hits[]` (logical row index into `rows`), `agents[]` (`agentId` plus `paneId`/`windowId`/`serverId` when known), `activePaneByWindow`, `storeRecordCount`. Clipping, scroll and focus are resolved by each viewer.
- **Viewers.** `ensure-all` prefers the compiled Go painter `$XDG_RUNTIME_DIR/pi-panel/sidebar-painter`, built on demand from `sidebar-painter.go` with `go build` (30 s timeout, tmp + rename, mode 0755, reused while its mtime is ≥ the source's; a failed build is not retried for 30 s). If `go` or the source is unavailable the pane runs `node sidebar-cli.ts watch ... --renderer daemon` instead. The painter connects to the socket, sends `hello` (width = terminal cols), and paints the same `paintDiff` output as the node viewer (absolute row positions, `\x1b[H`, never ED 2, empty chunk when nothing changed), hiding the cursor, enabling mouse reporting unless `--no-mouse`, putting stdin in raw mode and restoring both on exit, and showing a dim `… connecting` placeholder (when stdout is a TTY) until the first frame. It takes its viewport from `TIOCGWINSZ` (`--rows`/`--cols` override for testing), re-reads rows locally on `SIGWINCH` and sends `resize` when the width changed, scrolls locally (wheel ±3, clamped to `0 .. max(0, totalRows - rows)`), sends `toggle` to the daemon for a toggle-row click, and runs `select-window`/`select-pane` (or `switch-client` across sessions) itself for a jump click. `\x03`, SIGINT and SIGTERM exit.
- **Node viewer.** `sidebar-cli.ts watch --renderer daemon` runs the same viewer in Node (`sidebar-viewer.ts`). If no `hello_ok`/frame arrives within 2 s of start it restores the terminal and falls back to the legacy local watch loop, which shares the collapsed set through `sidebar-ui.json`. `--once` ignores `--renderer daemon` and the shared state file (it always renders every section expanded).
- **Shared vs per-window state.** `collapsed` (which subagent sections are folded) is shared across all windows through `<store>/sidebar-ui.json`. Scroll offset, the focus highlight and the viewport are per-window: a viewer focuses every agent whose `paneId` equals `activePaneByWindow[windowId]` (so agents sharing the active pane are all focused), draws `row.focused` for those agents' rows in color mode, clamps its own scroll offset, and reports its own width (`resize`).
- **Failure.** When the daemon connection drops or closes, a viewer keeps the last frame on screen with its last visible row replaced by the dim `… stale` marker (or just the marker when no row is visible) and reconnects with backoff 500 ms doubling to 5 s; after `hello_ok` it clears its painted-row cache so the next frame is a full repaint. A protocol mismatch makes the daemon reply `{t:"error", message:"unsupported proto: expected 1"}` and close; viewers treat `error`/`bye` like a dropped connection (stale marker + reconnect loop) without any separate error message. If the daemon dies, `ensure-all` respawns it on its next ≤ 2 s supervision tick; if `ensure-all` dies, a fresh one starts the daemon again.
- **Exit when empty.** With `--exit-when-empty N` a daemon-mode viewer exits 0 after N seconds of frames whose `storeRecordCount` is 0 (the node viewer checks each frame plus every 500 ms); a non-zero count resets the timer.
- **`"local"` mode.** `sidebar.renderer: "local"` keeps the legacy per-pane `watch` loop: each pane reads the store itself and renders with `renderSidebarLines`. The collapsed set is still shared through `sidebar-ui.json` (each pane writes it under the file lock and watches for changes); store-empty exit is based on the pane's own `list()` count.

## Command `/pi-panel:sidebar`

Panel commands live under the `pi-panel:` namespace: every panel entry in the extension's panel table registers `/pi-panel:<panel>`, so future panels are `/pi-panel:<panel>` too (e.g. `/pi-panel:kanban`). The extension directory and its config file keep the `pi-panel` / `pi-panel.json` names regardless of the command namespace.

`/pi-panel:sidebar [enable|disable|reload|toggle]` is registered with argument completions (`panelCompletions` offers `enable`, `disable`, `reload`, `toggle`). Only the first word is read, it is lower-cased (case-insensitive), extra words are ignored, and each action is repeat-safe. Outside the TUI it warns `pi-panel:sidebar: unavailable outside the TUI` and does nothing (the notice is skipped when the host has no UI at all).

- `enable` — sets `sidebar.enabled = true` at runtime and ensures the sidebar (`pi-panel:sidebar: enabled`; when tmux is unavailable it warns `pi-panel:sidebar: enabled (tmux unavailable)` and the runtime flag is still set).
- `disable` — sets `sidebar.enabled = false` at runtime and runs `close-all` (stops the ensure-all daemon and the renderer daemon with SIGTERM, removes the daemon lock/socket, kills every `@pi_sidebar=1` pane server-wide); notifies `pi-panel:sidebar: disabled` (warning suffix ` (tmux unavailable)`). The store record is not removed.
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
- Viewport: when `rows` is set (`--rows N`, or the pane's `#{pane_height}` in the `watch` loop; `0`/omitted = unlimited), the render is clipped to the window `scrollOffset .. scrollOffset + rows - 1` and hits are re-based to viewport rows; `scrollOffset` is clamped to `0 .. max(0, totalRows - rows)`. `renderSidebarLines` reports `totalRows`, `scrollOffset`, `maxScrollOffset` and `animating` (true when a *visible* row is driven by the frame clock: a drawn `running` subagent row with a ≥2-frame `piState` array — collapsed sections, rows hidden by `maxSubagents` and rows clipped out of the viewport do not count). At scroll offset 0 the top of the list is always visible, so overflow no longer pushes earlier lines off-screen. In daemon mode the daemon renders the full logical frame (`renderSidebarLogicalFrame`, no `rows`/`scrollOffset`) and each viewer clips the visible slice and its own scroll offset; `animating` is computed over all logical rows, so the daemon keeps the 100 ms cadence while any viewer has an animating row.
- Focused cards: every agent whose `tmux.paneId` equals the active pane of the sidebar pane's own tmux window is drawn with a gray background `\x1b[48;2;54;58;79m` across every line of that card, re-applied right after every inner `\x1b[0m` and reset at the end of the line, and its frame lines use the blue accent instead of the comment gray. This only happens in color mode — with `color: false` the render returns plain text with no SGR bytes (card ANSI is stripped too) and no active-pane query is made. Records without `tmux` and records in other panes — including other agents sharing one window, while every agent on the active pane is focused — are never focused; the highlight follows pane focus on the next redraw. In local mode the focused pane is `hostPaneId`, re-probed with `tmux display-message -p -t <window> '#{pane_id}'` on a data refresh (interval tick, store change, resize) at most once per `HOST_PANE_PROBE_MS` (500 ms), skipped entirely when the sidebar's window hosts no agent record or when color is off, never on scroll or toggle repaints; the window comes from `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'` resolved once at start. In daemon mode the daemon renders one logical frame with a `focused` variant per card row, and each viewer picks the focused agents from `agents` + `activePaneByWindow[window]` (from the daemon's single `list-panes -a` query; every agent whose `paneId` equals the active pane) and substitutes `row.focused` for those agents' rows locally.
- Every returned line is at most `W` visible columns and lines never wrap.
- Color is on for a TTY stdout in `watch` or with `--color`, off for `--once` unless `--color`; `--no-color` forces it off, so the render emits no SGR bytes and the card's ANSI is stripped. `--no-color`/`--color` is the last flag on the command line that wins. This escape-free guarantee covers the card content only: the `watch` loop and both daemon viewers still write cursor and repaint sequences regardless of color — `\x1b[?25l` on start, `paintDiff` for every frame and `\x1b[?25h` on exit (plus the `\x1b[?1000h\x1b[?1006h` / `\x1b[?1000l\x1b[?1006l` mouse sequences when mouse is on). Only `--once` writes just the frame text, and without `--color` that output contains no escape bytes at all.

## Clicks

- `watch` (local mode and the node daemon viewer) enables mouse reporting with `\x1b[?1000h\x1b[?1006h` when stdout is a TTY and `--no-mouse` was not given, unconditionally hides the cursor (`\x1b[?25l`) on start and restores it (`\x1b[?25h`) on exit, plus `\x1b[?1000l\x1b[?1006l` on exit when mouse is on; the Go painter does the same (it enables mouse reporting unless `--no-mouse`). tmux needs `set -g mouse on` so clicks reach the pane. `--no-mouse` disables mouse handling; `--once` prints one plain frame and never handles clicks.
- Left click (SGR mouse button 0, final `M`) on any card line — border, content line, divider, subagent row — or on the project header (which jumps to the first agent of that block) jumps to that agent's pane: when the agent lives in the sidebar's own tmux session it runs `tmux select-window -t <window>` (if the agent has a window) then `tmux select-pane -t <pane>`; when the agent lives in another session (possible with `--all-sessions`) it resolves the sidebar's session and the target pane's session with `display-message`, then runs `tmux switch-client -c <client> -t <pane>` for every client attached to the sidebar's session (that single command switches session, current window, and active pane).
- Mouse wheel up/down (SGR mouse buttons 64/65, final `M`) scrolls the viewport by 3 lines per notch (`SCROLL_STEP`), clamped to `0 .. maxScrollOffset`, repainting immediately with no daemon roundtrip in daemon mode and with no store read and no tmux call in local mode. Scroll offset is per-window in both modes. Click hits are matched against the visible row (viewport row plus the viewer's scroll offset, which is the logical row in daemon mode).
- Left click on the `Subagents … ▾/▸` toggle row flips that agent's subagent section between collapsed and expanded; it never runs `select-window` or `select-pane`. In local mode the `watch` loop toggles `sidebar-ui.json` under the file lock, applies the returned set and redraws immediately from cached records (bypassing the 100 ms draw throttle); in daemon mode the viewer sends `{t:"toggle", agentId}` and the daemon writes the shared state, re-renders and pushes the new frame to every client.
- The `  … +<k> more` overflow row has no hit and is not clickable.
- Clicks are ignored when the hit belongs to another tmux server, has no `paneId`, or the record has no tmux location (records without `tmux` produce no hits at all).
- Collapsed state is shared across all windows through `<store>/sidebar-ui.json`: `{ rev, collapsed: string[] }`, keyed by agent id (`sessionId`, else `String(pid)`). Writes are serialized with a lock file `<store>/sidebar-ui.lock` (`O_EXCL`, ~50 × 4 ms retries, a lock older than 2000 ms is treated as stale): the writer re-reads the file under the lock, applies the toggle, bumps `rev` only when the set actually changes, and replaces the file atomically (tmp file mode 0600 + rename); readers are notified by watching the store directory for that filename (20 ms debounce). The daemon is the single writer in daemon mode; local-mode `watch` processes also write under the same lock, so a toggle in one pane is picked up by every other pane and by the next daemon frame. `--once` never reads the file and always renders every section expanded.
- In raw mode Ctrl-C arrives as byte `\x03` and stops the pane.

## Manual CLI (`sidebar-cli.ts`)

`node sidebar-cli.ts <command>` — `-h` / `--help` prints the usage to stderr and exits 0; a parse error prints `sidebar: <error>` plus the usage and exits 2. The usage text is:

```
Usage:
  sidebar-cli.ts watch [--store DIR] [--interval-ms MS] [--exit-when-empty SECONDS]
                       [--all-sessions|--session] [--cols N] [--rows N] [--no-mouse]
                       [--color|--no-color] [--renderer daemon|local] [--once]
  sidebar-cli.ts ensure [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS] [--renderer daemon|local]
  sidebar-cli.ts toggle [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS] [--renderer daemon|local]
  sidebar-cli.ts ensure-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session]
                            [--interval-ms MS] [--exit-when-empty SECONDS]
                            [--renderer daemon|local]
  sidebar-cli.ts close-all [--store DIR]
  sidebar-cli.ts reload-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session] [--exit-when-empty SECONDS]
                            [--renderer daemon|local]
  sidebar-cli.ts daemon [--store DIR] [--renderer daemon|local]
  sidebar-cli.ts status [--store DIR]
```

Defaults: `--interval-ms 1000` (minimum 50), `--width 34` (clamped 4–500), `--cols 0` (0 = resolve from the pane), `--rows 0` (0 = resolve the pane's `#{pane_height}` in the `watch` loop; `--once` only clips with an explicit `--rows` and never queries the pane height), `--exit-when-empty 0` (never exit), `--all-sessions` (otherwise `--session`), `--all-windows` (otherwise `--current-session`), mouse on, `--renderer local` (the CLI's own default; the extension config default is `daemon`). `--renderer` accepts only `daemon` or `local` — anything else is a parse error — and generated pane / ensure-all commands spell it out only when it is `daemon`. `--all-windows|--current-session` and `--all-sessions|--session` are two independent groups; in each group the last flag on the command line wins. `--interval-ms`, `--width`, `--cols` and `--rows` are truncated to integers and clamped (to ≥ 50, 4–500, 0–500 and 0–500 respectively). `--exit-when-empty` is clamped to 0 … `Number.MAX_SAFE_INTEGER` but is **not** truncated, so fractional seconds are accepted by `parseArgs` and used as-is by `watch` (`seconds * 1000`); the daemon commands built for `ensure-all` / `reload-all` truncate it with `Math.trunc` before forwarding. A non-numeric value for any numeric flag is a parse error.

- `watch` repaints in place with `paintDiff(prev, lines)`, a row diff: only rows whose text changed are written, each as `\x1b[<n>;1H` + row + `\x1b[0m\x1b[K`; each paint chunk starts with `\x1b[H` (cursor home, never `\x1b[2J`). It never emits ED 2 (`\x1b[2J`) — tmux turns ED 2 into a scroll-up of the visible screen, so a clear+redraw every tick/frame pushed one full frame per repaint into that pane's scrollback (17 sidebars × 1M-line history limit ballooned the tmux server's memory and redraw cost over hours) — and no newlines, so it never scrolls. Repainting every row on every frame also made tmux re-send the whole pane to the client and bounce the terminal cursor between panes (visible flicker); with the diff, a 10 Hz spinner rewrites exactly one row. A chunk is empty when nothing changed (idle tick), and the very first paint clears below the frame once with `\x1b[J`. The daemon viewers (node and Go) paint the same way.
- `watch` — the pane viewer. With `--renderer daemon` (and not `--once`) it runs the node daemon viewer: it resolves the render width and the sidebar's tmux window once, connects to the daemon socket and paints the frames it receives (see Renderer daemon). On `SIGWINCH` it re-resolves the viewport height locally and the width, sending `resize {width}` when the width changed. Scroll, focus and clipping are local; there is no store read, no render and no active-pane probe. If no `hello_ok`/frame arrives within 2 s of start it restores the terminal and falls back to the local watch loop below (which shares the collapsed set through `sidebar-ui.json`). `--once` ignores `--renderer daemon` and the shared state file (it renders every section expanded). With `--renderer local` (the default when the CLI is run directly) `watch` is the local pane renderer: it resolves the render width once (`--cols` when > 0, else the tmux `#{pane_width}` of `$TMUX_PANE`, else 80, capped at 500), resolves the sidebar's tmux window once, the viewport height (`--rows` when > 0, else the tmux `#{pane_height}` of `$TMUX_PANE`, else unlimited) at start and again on `SIGWINCH`, and (with `--session`) the pane set of its tmux session. It redraws on every store change, on every `--interval-ms` tick, and on `SIGWINCH`, at most once per 100 ms (`MIN_DRAW_GAP_MS`) — card content that animates (e.g. an array `valueMap` entry in pi-status) repaints as the card publisher rewrites the store record. In addition, while the last rendered frame reported `animating`, the loop requests its own draws at the 100 ms frame cadence (the pi-status valueMap frame length, still capped by `MIN_DRAW_GAP_MS`) from cached records: it neither raises the 1 s data tick nor re-reads the store or probes tmux, and `paintDiff` writes only the row whose glyph changed, so an idle parent with a running subagent costs one row per frame. The animation stops on its own once no visible running subagent row is drawn (e.g. after the record reports the subagent completed, the section is collapsed, or the row scrolls out of view). Data refreshes (tick, store change, resize) re-read the store and, in color mode, re-resolve the active pane of the sidebar's window so the focused card follows pane focus; scroll and toggle repaints reuse the cached records and focused pane without reading the store or calling tmux. The collapsed set is read from `<store>/sidebar-ui.json` at start, toggles are written there under the file lock, and the loop subscribes to changes of that file so a toggle in another pane repaints this one. `--once` prints a single frame (clipped only by an explicit `--rows`) and exits 0 without mouse handling or the shared collapsed state. With `--exit-when-empty N` (`N > 0`) it exits 0 after N seconds in which the store listed zero records.
- `ensure` / `toggle` — require `$TMUX` and `$TMUX_PANE`; without them they print `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` to stderr and exit 0. Both resolve the current window with `display-message #{window_id}` and read its panes; `ensure` reuses an existing `@pi_sidebar=1` pane or splits a left pane `-hbf -l <width> -d -P -F '#{pane_id}' -c <cwd> <watch command>` and marks it `@pi_sidebar=1`; `toggle` kills the existing marked pane instead, or ensures one when none exists. The watch command carries `--renderer daemon` in daemon mode (the panes they create are node viewers; only `ensure-all` uses the Go painter).
- `ensure-all` — the per-server daemon (runs in the foreground until interrupted). With `--current-session` and no `$TMUX_PANE` it prints `sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)` and exits 0 without taking the lock. Otherwise it takes the lock and loops: list target windows (`--all-windows` = `tmux list-windows -a`, `--current-session` = `tmux list-windows -t "$TMUX_PANE"`), skip windows that already have a `@pi_sidebar=1` pane, split a left pane in each remaining window with the pane command (`--color` is always used for panes the daemon creates), then sleep out the rest of the interval. A window whose pane list is empty is skipped — a failed read never causes a duplicate split. In daemon mode (`--renderer daemon`) each tick also supervises the renderer daemon — at most once every 2 s, when no live pid holds `<store>/sidebar-daemon-<hash>.lock` it spawns a detached `node <abs sidebar-cli.ts> daemon --store <dir> --renderer daemon` — and the pane command prefers the compiled Go painter (`sidebar-painter --socket <path> --window <window id> --all-sessions|--session --color --exit-when-empty <n>`); when the painter cannot be built or `go` is missing it falls back to `node <abs sidebar-cli.ts> watch ... --renderer daemon`. It exits 0 when tmux can no longer list target windows, or after `--exit-when-empty N` (N > 0) seconds with no live records in the store; the timer starts at the first scan that sees zero records and resets whenever any record is seen. The lock is released on normal exit, SIGINT and SIGTERM.
- `close-all --store DIR` — stops the ensure-all daemon for this tmux server (SIGTERM the pid from the lock file, poll up to 500 ms at 20 ms intervals, remove the lock), stops the renderer daemon for this store when its lock pid is alive (SIGTERM, same bounded wait), removes the daemon socket best-effort, then runs `tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'` and `tmux kill-pane -t <pane_id>` for every line marked `@pi_sidebar=1`. Unmarked panes are never touched, but it is server-wide: sidebar panes in other tmux sessions go too. A failing `list-panes` or `kill-pane` is skipped; never writes to stdout/stderr and exits 0.
- `reload-all` — runs the same `close-all` steps synchronously, then starts a fresh `ensure-all` daemon detached through `tmux run-shell -b '<node> <abs sidebar-cli.ts> ensure-all --store <dir> --width <w> --all-windows (--all-sessions|--session) --exit-when-empty <n> [--renderer daemon]'`. The daemon recreates the sidebar panes on its first tick (and respawns the renderer daemon on its first supervision check). Exits 0.
- `daemon --store DIR` — runs the renderer daemon in the foreground (the command `ensure-all` spawns detached). It derives the tmux server id from `$TMUX` (`default` when unset), takes `<store>/sidebar-daemon-<hash>.lock` (returns 0 immediately when a live daemon already owns it), listens on the daemon socket and exits 0 on SIGINT/SIGTERM, on a socket-server error, or after 60 s with no connected clients. `--renderer` is accepted and ignored.
- `status --store DIR` — prints one line to stdout and exits 0: `daemon pid=<pid|-> alive=<yes|no> socket=<path> state.rev=<n> collapsed=<count>`. It is file-based (lock pid liveness, socket path, `sidebar-ui.json`) and never connects to the daemon.

Lock and runtime paths: the ensure-all lock is `<store>/sidebar-ensure-all-<hash>.lock` and the renderer daemon lock is `<store>/sidebar-daemon-<hash>.lock`, where `<hash>` is the first 12 hex characters of sha256 of the tmux server id (from `$TMUX`, or the literal `default` when `TMUX` is unset). The renderer daemon socket is `$XDG_RUNTIME_DIR/pi-panel/d-<hash>.sock` (hash of `<store>\0<serverId>`; `$TMPDIR/pi-panel-<uid>` when `XDG_RUNTIME_DIR` is unset or the path would exceed 100 bytes), and the shared collapsed state lives in `<store>/sidebar-ui.json` (lock `<store>/sidebar-ui.lock`).

Session scope: `allSessions: true` (`--all-sessions`) lists every live pi agent recorded for the same tmux server; `allSessions: false` (`--session`) lists only records whose `tmux.paneId` belongs to the pane set of the tmux session containing `$TMUX_PANE` (`tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`), dropping records without a `tmux` location. In local mode, if tmux cannot answer the pane query, `--session` falls back to no filtering and the pane keeps running; in daemon mode the daemon instead treats the session's pane set as empty, so that client sees the empty-state rows until tmux answers.

## Kanban

The kanban board is pi-panel's third surface: `kanban/` is the store and query kernel, `kanban-tool.ts` the model-facing tool, `kanban-command.ts` the human `/pi-panel:kanban` command, `kanban-cli.ts` + `kanban-tui.ts` the tmux popup TUI, and `pi-web/` the browser panel. Storage lives in `~/.pi/agent/kanban` (`kanban.directory` overrides, `PI_KANBAN_DIR` overrides the default):

```
~/.pi/agent/kanban/
  projects.json                                registry (id, name, paths/repos, columns, labels)
  boards/<projectId>/meta.json                 {v, columns, labels, nextNumber}
  boards/<projectId>/items/<number>.json       one item per file (atomic tmp + rename)
  boards/<projectId>/comments/<number>.jsonl   one comment per line, appended
  boards/<projectId>/events.jsonl              board history, rotated at 1 MiB
  boards/<projectId>/.lock                     O_EXCL board lock, 50 × 4 ms, 2 s stale
```

Surfaces:

- `/pi-panel:kanban` (and the top-level alias `/kanban`): `open` (tmux popup TUI), `board [project|--all]` (plain text), `new <title…>`, `claim <id>`, `release <id>`, `done <id>`, `move <id> <status>`, `comment <id> <text…>`, `projects`, `sync`. `<id>` is `<project>#<number>` or a bare number in the session's project; writes use the human actor (`human:$USER`). Flags (`--project`/`-p`, `--all`, `--limit`) are parsed only in the leading segment right after the subcommand: the first non-flag word starts the free text, and `--` ends the flags explicitly (`new --project p -- a title --all`), so a title or comment body keeps `--all` / `--project x` verbatim.
- `kanban` tool (model-facing): `board`, `list`, `show`, `new`, `update`, `move`, `claim`, `release`, `comment`, `link`, `unlink`, `parent`, `archive`, `projects`, `events`, `sync`. Every call resolves the project from the registry or the session cwd (auto-registering on first use) and attributes writes through `PI_TELECOM_CALLSIGN` → session name → `agent:<id8>`.
- tmux popup TUI: `kanban-cli.ts tui --store <dir> [--project <id> | --all]`, which `kanban-popup.ts` opens with `tmux display-popup -E -B -w 90% -h 90%`. It reads the board and only moves / claims / comments — long-form editing stays in the web panel.
- Web panel: the pi-web facet (`pi-web/`) serves the same store over HTTP/SSE.
- `kanban-cli.ts board [--project ID | --all]` prints the plain-text board for scripts and non-TTY use; `kanban-cli.ts rebuild` runs `rebuildDerived` (participants, comment counts).

### Popup TUI

Layout tiers: `W ≥ 100` two-line cards (title, then `● 2 ◐ me`), `80 ≤ W < 100` single-line cards, `W < 80` single-line cards with only the `focus ± 1` columns visible; `z` zooms the focused column to the full width. Columns are equal width — `colW = floor((W - 4) / 5)`, the tail column eats the remainder — and scroll independently, ending in a `⋮ +N` row when they overflow. The title bar carries project · view (project/global) · `/filter` chip · message · status; the focused column header is inverse **and** marked `▶`, the selected card `▸`, so nothing relies on colour alone. Only single-width glyphs are used (✓ ● ◐ ○ ▶ ▸ · ✎ ⧉ ⋮ …).

| key | action |
| --- | --- |
| `q` / `Ctrl-C` | quit (`Esc` never quits: it cancels an input, closes a layer or clears the filter) |
| `h` `l` `←` `→`, `1..5` | focus column / jump straight to a column |
| `j` `k` `↓` `↑`, `g` `G`, `PgUp` `PgDn` | select card, first/last in column, page |
| `⏎` | detail overlay (read-only: status, assignees, labels, weight, dates, parent/children, links, description head, comments, recent events, `✎ edit in web`) |
| `m` then `1..5` / `h l`, `⏎`, `Esc` | move mode: pick the target column, confirm, cancel |
| `H` / `L` | move the card one column left / right |
| `a` / `u` | claim (`assignees += actor`) / release |
| `c` | single-line comment (`⏎` submit, `Esc` cancel, backspace edits) |
| `p` | project picker (the global view included) |
| `/` | live filter across columns (`Esc` or an empty `⏎` clears) |
| `r` / `z` / `?` | reload / zoom the focused column / help overlay |

Writes go through the store with `expectedRev`: a conflict shows one line and reloads the item instead of crashing. A `watchBoard` reload (30 ms debounce, throttled to 100 ms) keeps the board live while other agents or the web panel edit it, and redraws are row-diffed (`paintTuiFrame`, never `\x1b[2J`). The TUI does not use `Ctrl-b` / `Ctrl-s` / `Ctrl-z` / `Home` / `End` / `Ctrl-Shift-arrows` (tmux bindings) and flushes a lone `Esc` after 30 ms so it works even with a non-zero `escape-time`. It needs a TTY: without one it prints a message and exits 2 (use `kanban-cli.ts board`).

Custom columns and projects: each entry in `~/.pi/agent/kanban/projects.json` declares its `columns` (`{id, name, canonical, done}` — the five defaults are doing/todo/planning/idea/done, and `canonical` groups a project-specific column under a board-wide one, e.g. `shipping → done`), its `labels` pool, and the `paths`/`repos` that own a cwd (`resolveProjectForCwd`: longest registered path, then the git checkout/repo, then the normalised remote url). A project's own `.pi/pi-panel.json` may only hint `kanban.id` / `kanban.name` for auto-registration; the registry itself is always the global `projects.json`.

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
    "exitWhenEmptySeconds": 600,
    "renderer": "daemon"
  },
  "kanban": {
    "enabled": true,
    "directory": "",
    "autoRegisterProjects": true
  }
}
```

- `enabled` — master switch for the extension: when false the agent side does not activate at all (no card publishing, no `ensure-all` on `session_start`).
- `store.directory` — must match pi-status's `store.directory` so the card patch and the sidebar's record watch see the same `<pid>.json` files. Empty (or non-string) uses the default (`$XDG_RUNTIME_DIR/pi-status`, else `/tmp/pi-status-<uid>`).
- `sidebar.enabled` — auto-start the `ensure-all` daemon on `session_start`.
- `sidebar.width` — sidebar pane width in columns, an integer clamped to 4–500 (the published card renders at `width - 4`, minimum 8).
- `sidebar.allSessions` — boolean, selects the daemon's `--all-sessions` (true) or `--session` (false) display scope.
- `sidebar.exitWhenEmptySeconds` — integer clamped to ≥ 0; the pane / daemon exits after that many seconds without live records, `0` means never exit (default 600).
- `kanban.enabled` — turn the kanban surface (tool, commands, popup) on; `false` answers every kanban command with `kanban: disabled`.
- `kanban.directory` — absolute kanban storage root; empty uses `resolveKanbanDir()` (`~/.pi/agent/kanban`, `PI_KANBAN_DIR` overrides it).
- `kanban.autoRegisterProjects` — register a project on first use when no registry entry owns the session cwd (a project's `.pi/pi-panel.json` may hint `kanban.id` / `kanban.name`). The registry itself is always the global `projects.json` under the kanban root.
- `sidebar.renderer` — `"daemon"` (default) renders through the per-store renderer daemon and thin painter panes; `"local"` keeps the legacy per-pane `watch` renderer. Only the exact string `"local"` opts out of the daemon; missing or any other value uses `"daemon"`. Collapsed state is shared through `<store>/sidebar-ui.json` in both modes; scroll position and the focused row stay per-window.

Booleans (`enabled`, `sidebar.enabled`, `sidebar.allSessions`) accept only real `true`/`false`; anything else falls back to the default. Non-numeric `width` / `exitWhenEmptySeconds` fall back to their defaults. `sidebar.renderer` falls back to `"daemon"` unless it is exactly `"local"`. See `config.example.json` for the annotated template.

## Tests

`node --test *.test.ts` in this directory runs the suite (about 360 tests, including subprocess integration tests for the CLI, daemon and node viewer). `sidebar-state.test.ts` covers the shared state file, `sidebar-daemon.test.ts` the daemon protocol/frames/lock/idle exit, `sidebar-viewer.test.ts` the node viewer (scroll, focus, stale/reconnect, fallback), and `sidebar-cli-daemon.test.ts` the CLI integration (painter `go build`, daemon supervision, `status`, `close-all`, legacy shared collapsed state, node viewer fallback).

## Notes

- Everything here is TUI-driven: non-TUI sessions (`hasUI=false` or `mode !== "tui"`) publish nothing, touch no store and run no tmux command.
- Card content follows pi-status's `render` config in `~/.pi/agent/pi-status.json`.
- Run `/pi-panel:sidebar reload` (resets the render config cache and restarts the panes and the renderer daemon) or `/reload` after config or code edits.
- `sidebar-cli.ts status --store <dir>` prints the renderer daemon's lock pid, liveness, socket path and shared collapsed-state revision in one line.
- tmux users: `set -g mouse on` for clicks, `set -g focus-events on` for focus state.
