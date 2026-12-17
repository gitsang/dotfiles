# pi-status sidebar v3 — sidebar in every tmux window ("allWindows")

Today the sidebar pane only appears in the window where a pi session calls
`TmuxSidebar.ensure()` on `session_start`. Windows without a pi (nvim, shells, ssh)
get no sidebar. workmux's sidebar has a global mode: the pane appears in every existing
and newly created tmux window across all sessions. This file specifies the same for
pi-status.

Same rules as before: erasable TypeScript, explicit `.ts` value imports, `import type`,
tabs/double quotes/semicolons, node builtins only, `node:test` tests with `node --test`.

Each feature owns ONLY its listed files.

## F1 — CLI `ensure-all` daemon (owns `sidebar-cli.ts`, `sidebar-cli.test.ts`)

New subcommand: `ensure-all` (add to COMMANDS, usage text, parseArgs/subcommand dispatch).

```
sidebar-cli.ts ensure-all [--store DIR] [--width N] [--all-sessions|--session]
                          [--interval-ms MS] [--exit-when-empty SECONDS]
                          [--all-windows|--current-session]
```

Semantics:

- Runs until interrupted; every `--interval-ms` (default 1000) it enumerates target
  windows and makes sure each has exactly one `@pi_sidebar=1` pane.
  - Target windows: `--all-windows` (default): every window on the tmux server:
    `tmux list-windows -a -F '#{window_id}'`.  `--current-session`: only the session
    containing `$TMUX_PANE`:
    `tmux list-windows -t "$TMUX_PANE" -F '#{window_id}'` (tmux resolves a pane target to
    its session). `--all-sessions` is accepted as an alias for `--all-windows`; last flag
    wins.
  - For each window id, reuse the existing pane-listing logic: read
    `tmux list-panes -t <windowId> -F '#{pane_id}\t#{@pi_sidebar}'`; if any pane has
    `@pi_sidebar=1`, skip. Otherwise `tmux split-window -hbf -l <width> -d -P -F '#{pane_id}'
    -t <windowId> -c <cwd> <watch command>` (same watch command builder as `ensure`,
    passing through `--store`, `--all-sessions|--session`, `--exit-when-empty`, `--color`),
    then `tmux set-option -p -t <newPane> @pi_sidebar 1`, and
    `tmux set-option -w -t <newPane> @pi_sidebar_daemon 1` is NOT needed — only the
    `@pi_sidebar` marker matters. Never `split-window` when the pane count read fails.
  - `-c <cwd>`: the daemon's `process.cwd()`.
- Singleton per tmux server: lock file `<storeDir>/sidebar-ensure-all-<hash>.lock` where
  `<hash>` is a filesystem-safe short hash of the tmux server id (`tmuxServerId` of
  `$TMUX`; fall back to `"default"` when unset). The lock file contains the daemon pid.
  On start: if the lock exists and its pid is alive (`process.kill(pid,0)` per
  `isProcessAlive` from store.ts) → exit 0 silently (another daemon already runs).
  Otherwise write the lock atomically (tmp+rename, mode 0600) and remove it on exit
  (SIGINT/SIGTERM/normal exit). Stale locks (dead pid or malformed) are replaced.
- Exit conditions: `--exit-when-empty SECONDS` > 0: exit when **no live pi records** have
  been listed from the store for that many seconds (the same semantics as `watch`: reset
  on any record, timer starts at the first scan with zero records; `0` = never exit).
  Also exit when tmux cannot list windows any more (server gone).
- Signals: exit 0 cleanly on SIGINT/SIGTERM; restore nothing (no alternate screen used).
- Testability: keep the pure/loop pieces injectable like the rest of this file. Export at
  least `ensureAllTick(options, run, cwd): { created: string[] }` (one scan, returns
  created pane ids) so tests can call it without loops. Tests must cover: creates a pane in
  each window without one, skips windows that already have `@pi_sidebar=1`, never calls
  split-window when list-panes fails/empty output, session scope uses
  `list-windows -t <TMUX_PANE>`, lock file prevents a second daemon (fake dead/alive pids),
  stale lock replaced, `--exit-when-empty` loop exits (fake clock or short interval), lock
  removed on exit.

## F2 — enable allWindows from the extension (owns `pane.ts`, `pane.test.ts`,
`index.ts`, `index.test.ts`, `config.json`, `config.example.json`)

- `TmuxSidebarConfig` gains `allWindows: boolean` (default `true`).
- `TmuxSidebar` gains `ensureAll(): void` (idempotent, never throws):
  - spawns the daemon **detached in tmux**: `tmux run-shell -b <cmd>` where `<cmd>` is the
    shell-quoted string `<absolute node> <absolute sidebar-cli.ts> ensure-all --store
    <storeDir> --width <width> --session|--all-windows --exit-when-empty <n>`.
    Use `process.execPath` for node (tmux server PATH is not guaranteed). The
    `--session` form is passed when `allSessions` is false, `--all-windows` when true.
    `run`/`invoke` injection must be reused so tests can assert the argv and the quoted
    string (no `--color`/`--no-mouse` needed; the spawned watch panes get `--color` from
    the CLI's own `ensure-all` logic).
  - `create()` still returns null outside tmux or when disabled.
- `index.ts` `activate()`: when `cfg.tmux.sidebar.enabled` and `cfg.tmux.sidebar.allWindows`
  → `sidebar.ensureAll()`; when `allWindows` is false keep the existing `sidebar.ensure()`
  (single pane in the pi's own window).
- `/pi-status sidebar` subcommands: add `all` → `sidebar.ensureAll()` (works in both
  modes; prints the same "no tmux" message when sidebar is null).
- Config: add `allWindows` to DEFAULTS (`true` in `index.ts`), `config.json`,
  `config.example.json`; clamp/merge like the other booleans (non-boolean → default);
  update the config JSON tests in `index.test.ts`.
- Tests: `pane.test.ts` — `ensureAll` runs `run-shell -b` with a quoted command containing
  absolute node path, `ensure-all`, `--store`, `--width`, scope flag (`--all-windows` default,
  `--session` when allSessions=false), `--exit-when-empty`; disabled/outside-tmux returns
  null and does nothing; `ensureAll()` is safe to call twice. `index.test.ts` — config
  default allWindows true; `session_start` in TUI chooses ensureAll vs ensure by config.

## F3 — docs (owns `README.md`, `README.zh-CN.md`, `config.example.json`)

Document `allWindows` (default true): every tmux window on the server gets a sidebar pane,
maintained by a per-server `ensure-all` daemon (singleton lock in the store directory,
started via `tmux run-shell -b`); `allWindows: false` restores the old behavior (only the
window where pi runs). Document `sidebar-cli.ts ensure-all` and
`/pi-status sidebar all`. Keep zh in sync.
