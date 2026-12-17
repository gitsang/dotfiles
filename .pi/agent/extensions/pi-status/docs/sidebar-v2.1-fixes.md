# pi-status sidebar v2.1 fixes (from the end-to-end tmux verification)

All v1/v2 rules still apply (erasable TS, `.ts` imports, tabs/dquotes/semicolons, node
builtins only, `node:test`). Each feature owns ONLY its listed files.

## Fix A — `split-window` target (owns `sidebar-cli.ts`, `sidebar-cli.test.ts`, `pane.ts`, `pane.test.ts`)

Observed bug: in a tmux session with several windows, `node sidebar-cli.ts ensure` run from
a process with `TMUX_PANE` in window `@0` created the sidebar pane in another window
(`@1`) because `tmux split-window` had no explicit `-t`. tmux then splits whatever window
it considers current, which is wrong when no client is attached.

Required:

- Both `sidebar-cli.ts` `ensure` and `pane.ts` `ensure` must pass
  `-t <windowId>` (the window of `$TMUX_PANE`, from
  `tmux display-message -p -t "$TMUX_PANE" '#{window_id}'`) to `split-window`, so the
  sidebar lands in the target pane's own window. Keep the existing flags (`-hbf -l <w> -d -P
  -F '#{pane_id}' -c <cwd> <cmd>`), only add the target.
- `tmux set-option -p -t <newPane> @pi_sidebar 1` stays as is.
- Tests: assert the `-t <windowId>` argument is present in the recorded tmux argv for both
  modules (fake `run` answers `display-message` with `@0`, `list-panes` with an empty
  window list, `split-window` with `%9`), and that an existing `@pi_sidebar` pane in the
  target window still short-circuits without a split.

## Fix B — one project block per project name (owns `sidebar.ts`, `sidebar.test.ts`)

Observed in the e2e render: the main worktree (`moore`, branch `main`) and its linked
worktree (`.../moore__worktrees/auth-flow`, project `moore`) produced two `▌ moore`
blocks. The requested layout has ONE `▌ <project-name>` header with every agent of that
project under it, each agent row carrying its own `<branch>`/`<worktree>` label.

Required:

- Group agents by **project name** (`parseProjectName(worktree?.root ?? cwd ?? "")`,
  `""` → `?`), not by worktree root. One `▌ <project>` header per project.
- Within a project block: sort agents by (worktree label asc, state priority
  `gen` < `done` < `idle`, `updatedAt` desc, `pid` asc) — label as in the v2 contract
  (`worktree.branch` ?? `worktree.name` ?? project name of cwd ?? `-`). Projects sorted by
  name asc; blocks separated by one blank line as before.
- Everything else (line formats, detail lines, subagent indent/depth, `… +k more`, hits,
  width clipping, colors) stays exactly as in `docs/sidebar-v2-design.md` F5. A
  `SidebarHit` for the project header still points at the first agent's tmux location.
- Update tests: replace the per-root grouping expectations with per-project grouping,
  add a case with main + linked worktree of the same project under one `▌` header, and
  keep all other golden tests green.

## Fix C — docs touch-ups (owns `README.md`, `README.zh-CN.md`)

- Reactivation re-capture now also recomputes `usage`/`context` (README lists only
  cwd/title/worktree).
- "label falls back to the project name" → "project name of the cwd".
- "omitted when unknown or all zero" for `usage` → omitted when total === 0 and cost === 0.
- "Every line is truncated with a trailing …" → only lines wider than the width are
  truncated.
- Describe the project grouping as one block per project name (agents from the main repo
  and its linked worktrees share the block, each row labelled with its branch/worktree).
