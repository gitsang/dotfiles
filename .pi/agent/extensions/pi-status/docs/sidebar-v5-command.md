# pi-status sidebar v5 — `/pi-status:sidebar [enable|disable|reload|toggle]`, all windows by default

Replaces the `/pi-status sidebar ...` subcommand with a dedicated command and drops the
`allWindows` option: the sidebar is always maintained in **every** tmux window of the
server (the `ensure-all` daemon). Owns ONLY the files listed per feature.

Same rules: erasable TypeScript, explicit `.ts` value imports, `import type`, tabs/double
quotes/semicolons, node builtins only, `node:test` (`node --test <file>.test.ts`).

---

## F1 — `cli-ops` (owns `sidebar-cli.ts`, `sidebar-cli.test.ts`)

**Decouple scopes in `parseArgs`:**

- `--session` / `--all-sessions` now ONLY set `options.allSessions` (display scope, forwarded
  to the spawned `watch` command). They must NOT change the window scope any more.
- `--current-session` / `--all-windows` set `options.windowScope` (`"current"` / `"all"`,
  default `"all"`, last flag wins). Independent of `allSessions`.

**New subcommands** (add to COMMANDS/usage/dispatch; `ensure-all`, `ensure`, `toggle`,
`watch` stay):

- `close-all [--store DIR]`:
  1. Stop the `ensure-all` daemon for this tmux server: lock file
     `<store>/sidebar-ensure-all-<hash>.lock` (same path formula as `ensure-all`); if it
     exists and the pid is alive (`isProcessAlive`), send SIGTERM and wait up to ~500 ms
     (poll 20 ms) for it to exit; then remove the lock file if it still exists.
  2. Kill every sidebar pane on the tmux server:
     `tmux list-panes -a -F '#{pane_id}\t#{@pi_sidebar}'`, and for each line whose marker is
     `1` run `tmux kill-pane -t <pane_id>`. A failed list-panes or kill-pane is skipped
     (not fatal). Exit 0.
- `reload-all [--store DIR] [--width N] [--all-sessions|--session]
  [--exit-when-empty SECONDS]`:
  1. Run the same close-all steps synchronously.
  2. Start a fresh `ensure-all` daemon in the background the same way the extension does:
     `tmux run-shell -b <shell-quoted command>` where the command is
     `<process.execPath> <absolute sidebar-cli.ts> ensure-all --store DIR --width N
     --all-windows (<--all-sessions|--session>) --exit-when-empty N` (shellQuote each token;
     use the same builder the daemon itself would accept). The daemon then re-creates the
     sidebar panes in every window on its first tick.
  3. Exit 0.

Export `closeAll(run: TmuxRunner, storeDir: string, env: NodeJS.ProcessEnv): { killed: string[]; daemonStopped: boolean }`
and `reloadAll(options, run, cwd, env): { killed: string[]; daemonStopped: boolean; started: boolean }`
(or equivalents) so tests can call them directly without loops.

Tests (extend `sidebar-cli.test.ts`):
- `--session` no longer restricts `ensure-all` windows (still forwards `--session` to the
  watch command), `--current-session` restricts to `list-windows -t $TMUX_PANE`, last flag
  wins for each group independently.
- `close-all`: list-panes across `-a`, kills only `@pi_sidebar=1` panes (never unmarked),
  handles empty/failing list-panes, stops an alive daemon pid from the lock file
  (fake pid + real short-lived child or injected killer), removes the stale lock, returns
  `daemonStopped`.
- `reload-all`: close-all happens before the new `run-shell -b` command; the quoted
  command contains `ensure-all --store ... --width ... --all-windows` and a `--session`
  when allSessions is false; returns started true/false.

## F2 — `pane-api` (owns `pane.ts`, `pane.test.ts`, `config.json`, `config.example.json`)

- Remove `allWindows` from `TmuxSidebarConfig` and every config file / doc string in these
  files. `ensureAll()` always passes `--all-windows` (never `--session` for the window
  scope) and keeps forwarding display scope: `--all-sessions` when `config.allSessions`,
  `--session` when false (both flags are now independent in the CLI — see F1).
- Add to `TmuxSidebar`:
  - `closeAll(): void` — `invoke(run, ["run-shell", "-b", <cli> close-all --store DIR])`
    (shell-quoted full command using nodePath, entryScript).
  - `reloadAll(): void` — like ensureAll: `run-shell -b <cli> reload-all --store DIR --width N
    --all-windows (--all-sessions|--session) --exit-when-empty N`.
  - `hasAnyPane(): boolean` — `invoke(run, ["list-panes", "-a", "-F", "#{pane_id}\t#{@pi_sidebar}"])`
    and true iff any line's second tab field is `1`. Returns false on failure/empty.
  - keep `ensure()`, `ensureAll()`, `stop()`, `windowId`, `paneId` behavior unchanged
    otherwise.
- Tests: `ensureAll` always emits `--all-windows` (and `--session`/`--all-sessions` for the
  display scope: both `allSessions` values); `closeAll` argv; `reloadAll` argv incl.
  width/scope/exit flags; `hasAnyPane` true for a marked pane, false for none/unmarked,
  false on empty/failing list-panes; existing tests adjusted for the removed `allWindows`.

## F3 — `command` (owns `index.ts`, `index.test.ts`)

- Remove `allWindows` from `DEFAULTS.tmux.sidebar`, config normalization and merge. After
  `activate`, if `cfg.tmux.sidebar.enabled` → `ensureSidebarAll()` (no `ensure()` path).
- Remove the `sidebar` subcommand from the `/pi-status` command (and its old
  `on|off|ensure|all|toggle` handling and `runSidebarCli` helper). `/pi-status` keeps
  `reload|on|off|state <s>|status` only; update its description string.
- Register a new command:

```ts
pi.registerCommand("pi-status:sidebar", {
  description: "pi-status sidebar: [enable|disable|reload|toggle]",
  getArgumentCompletions: (prefix) => ... // ["enable","disable","reload","toggle"]
  handler: async (args, ctx) => { ... },
});
```

Subcommands (case-insensitive, first word; extra words ignored):

- `enable` — set the runtime `cfg.tmux.sidebar.enabled = true`; call
  `ensureSidebarAll()` (all windows, create the daemon/pane set). Notify
  `pi-status: sidebar enabled` / warning when tmux is unavailable.
- `disable` — set the runtime `cfg.tmux.sidebar.enabled = false`; call `closeAllSidebar()`
  (stops the ensure-all daemon and closes every sidebar pane on the server). Notify
  `pi-status: sidebar disabled`.
- `reload` — call `reloadAllSidebar()` (closes every sidebar pane and restarts the daemon
  so all windows get fresh panes with the current config). Notify
  `pi-status: sidebar reloaded`. Does not change `enabled`.
- `toggle` — if `hasAnySidebarPane()` → behave like `disable` (disable auto-open + close
  all), notify `pi-status: sidebar off`; else behave like `enable`, notify
  `pi-status: sidebar on`.
- no argument / anything else — notify a one-line state + usage, e.g.
  `pi-status: sidebar enabled=<bool> panes=<n> width=<w>\nusage: /pi-status:sidebar [enable|disable|reload|toggle]`.

Outside the TUI (`!isTuiContext(ctx)`) the command must notify
`pi-status: sidebar unavailable outside the TUI` (warning) and do nothing. When not inside
tmux (`TmuxSidebar.create` returns null): notify a warning, still flip `enabled` for
enable/disable.

State helpers live in the per-instance closure like `ensureSidebarAll` today:
`ensureSidebarAll(): boolean`, `closeAllSidebar(): boolean`, `reloadAllSidebar(): boolean`,
`hasAnySidebarPane(): boolean`, using `TmuxSidebar.create(cfg.tmux.sidebar, { storeDir })`.

Tests (`index.test.ts`, extend the existing registerHooks-based harness):
- `/pi-status` no longer accepts `sidebar` (returns the usage/unknown notice, no sidebar side effects).
- `pi-status:sidebar enable`: sets enabled true, emits the run-shell-b -quoted ensure-all
  command (assert argv/command shape via the fake tmux runner used by tests — if tmux
  isn't injected there, assert the notification and that TmuxSidebar.ensureAll was reached
  through the existing fake binary/tmux stub pattern);
- `disable`: enabled false + close-all command; `reload`: reload-all command; `toggle`:
  when `list-panes -a` reports a marked pane → closes; when none → opens;
- no-arg prints usage/state; non-TUI warning; config without allWindows resolves
  (defaults / legacy files that still contain allWindows are ignored without error);
- `session_start` with `enabled: true` triggers ensureAll; with `enabled: false` nothing.

## F4 — `docs` (owns `README.md`, `README.zh-cn.md`)

Document the new command (`/pi-status:sidebar [enable|disable|reload|toggle]`, no arg shows
state), the removed `/pi-status sidebar` subcommand, all-windows-by-default (no
`allWindows` config), what enable/disable/reload/toggle each do (enable = auto-open on +
start daemon all windows; disable = auto-open off + daemon stopped + all sidebar panes
closed; reload = close all panes + restart daemon; toggle = flip based on whether any
sidebar pane exists). Mention `sidebar-cli.ts close-all` / `reload-all`. Keep zh in sync.
Drop allWindows mentions from both READMEs and from the config example snippet.
