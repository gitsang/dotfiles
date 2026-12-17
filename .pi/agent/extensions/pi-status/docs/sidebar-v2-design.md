# pi-status sidebar v2: allSessions, click-jump, project hierarchy, UI polish

Builds on `docs/sidebar-design.md` (v1) and the files in this directory. All v1 rules still
apply: erasable TypeScript only (no enum/namespace/parameter properties), explicit `.ts`
value imports, `import type` for types, node builtins only, tabs + double quotes +
semicolons, `node:test` + `node:assert/strict`, `node --test <file>.test.ts`.

Each feature owns ONLY its listed files. Never edit another feature's files.

---

## F1 — `data`: store usage/context fields (owns `store.ts`, `store.test.ts`)

Add to `store.ts`:

```ts
export interface AgentUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	/** input + output + cacheRead + cacheWrite */
	total: number;
}

export interface ContextUsage {
	tokens: number;
	window: number;
	/** 0..100 (may exceed 100 only if upstream reports it; do not clamp here) */
	percent: number;
}
```

- `ProcessStatusRecord` and `PublishedStatus` gain optional `usage?: AgentUsage` and
  `context?: ContextUsage`. Still `RECORD_VERSION = 1`, omitted when undefined.
- `StatusStore.publish` copies them only when defined.
- `parseStatusRecord` validates them when present: every `AgentUsage` field a finite number
  ≥ 0; `ContextUsage.tokens` finite ≥ 0, `window` finite > 0, `percent` finite ≥ 0.
  Malformed → `null` (record pruned, as for v1 optional fields).
- Tests: round-trip with both fields, omission when undefined, malformed patch table
  (negative usage, NaN, window 0, percent string, usage null, context array), legacy v1
  record still parses.

## F2 — `project-name`: worktree project helper (owns `worktree.ts`, `worktree.test.ts`)

Add to `worktree.ts`:

```ts
export function parseProjectName(root: string): string;
```

Rules (deterministic):

- `""` or only separators → `""`.
- Workmux layout: a path segment ending in `__worktrees` (e.g.
  `/repo/foo__worktrees/feature-auth` or `/repo/foo__worktrees`) → the segment name
  without the `__worktrees` suffix (`foo`); a trailing slash is ignored.
- Otherwise `basename(root)`; `/` → `/` (keep non-empty).

Do not change existing exports (`parseWorktreeName`, `buildWorktreeInfo`, `detectWorktree`,
`clearWorktreeCache`). Add tests for workmux nested paths, plain repo roots, trailing
slashes, deep subdirectories, empty input, root `/`.

## F3 — `pane-config`: forward allSessions to the CLI (owns `pane.ts`, `pane.test.ts`)

`TmuxSidebar` currently always passes `--all-sessions` to the sidebar CLI. Change:

- `allSessions: true` → pass `--all-sessions` (unchanged).
- `allSessions: false` → pass `--session` instead (the CLI's session-scope flag, F5).
- `TmuxSidebarConfig` stays `{ enabled, width, allSessions, exitWhenEmptySeconds }`.
- Update/extend `pane.test.ts` to assert both command shapes (and quoting/dedupe as
  before). Existing tests asserting `--all-sessions` for the default stay valid.

## F4 — `usage-capture`: per-agent usage & context in `index.ts` (owns `index.ts`, `index.test.ts`)

Add to the extension's per-instance closure state: `usage?: AgentUsage`,
`context?: ContextUsage`.

- `computeUsage(ctx)`: iterate `ctx.sessionManager.getBranch()` (guard with try/catch);
  for entries `e.type === "message" && e.message?.role === "assistant"` accumulate
  `message.usage` `{ input, output, cacheRead, cacheWrite }` and
  `message.cost?.total ?? message.usage?.cost?.total ?? 0`; `total = input+output+cacheRead+cacheWrite`.
  Return `undefined` when total is 0 and cost is 0.
- `computeContext(ctx)`: `ctx.getContextUsage()` (guard with try/catch); when it returns
  `{ tokens, contextWindow, percent }` with finite `tokens >= 0`, finite `contextWindow > 0`
  and finite `percent`, return `{ tokens, window: contextWindow, percent }`; otherwise
  `undefined`. (Do NOT import anything from pi-statusline; the estimator fallback there is
  not required.)
- Recompute both on: `session_start` (inside `captureSessionContext`), `message_end`
  (any message; then debounced publish via the existing 200 ms debounce), and after
  `/pi-status on|state|reload` reactivation (inside `captureSessionContext`).
- `publishState` includes `usage` and `context` when defined (v1 fields unchanged).
- `deactivate` clears them.
- Extend `index.test.ts` (it already imports index.ts via `module.registerHooks`) with
  behavioural tests: a session whose branch contains assistant messages with usage
  publishes `usage`/`context`; `message_end` updates and debounces; absent
  `getContextUsage` (undefined / throws) omits `context`; non-TUI session publishes
  nothing.

## F5 — `renderer-v2`: project hierarchy + tokens/percent + width clipping + polish
(owns `sidebar.ts`, `sidebar.test.ts`)

New exports (keep existing `renderSidebar(records, options): string[]` as a thin wrapper
returning `renderSidebarLines(...).lines`; keep `formatDuration`, `formatTokens`):

```ts
export interface SidebarHit {
	/** 0-based line index in `lines` */
	row: number;
	paneId: string;
	windowId?: string;
	serverId?: string;
	/** agent identity: sessionId, else String(pid) */
	agentId: string;
}

export interface SidebarRenderResult {
	lines: string[];
	hits: SidebarHit[];
}

export interface SidebarRenderOptions {
	now?: number;                 // default Date.now()
	allSessions?: boolean;        // default true; false → only records whose tmux.windowId === currentWindowId
	serverId?: string;            // drop records whose tmux.serverId differs when set
	currentWindowId?: string;
	color?: boolean;              // default false; no ANSI escapes when false
	maxSubagents?: number;        // default 8 per agent
	width?: number;               // default 80; clip every line to this visible width
}

export function renderSidebarLines(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): SidebarRenderResult;
```

Layout (exact; tests rely on it; `indent(n)` = n spaces):

```
Pi agents · <N>[ · <G> running]          ← line 0; G = records with state "gen"
                                          ← line 1 blank
▌ <project>
  - <stat> <branch-or-worktree> <agent-title>
    <tokens> token (<pct>%) · <duration>
    - <stat> <type> <subagent-description>
      <tokens> token (<pct>%) · <duration>
    - ...
  - <stat> ... <agent-title>
    ...
                                          ← one blank line between project blocks
```

- **Project** = `parseProjectName(worktree?.root ?? cwd ?? "")`; empty → `?`. Blocks
  sorted by project asc, then group key (`worktree?.root ?? cwd ?? ""`) asc. Project
  header `▌ <project>` (truncate project name to fit).
- **Agents** in a block sorted by state priority (`gen` < `done` < `idle`), then
  `updatedAt` desc, then `pid` asc. Agent header at indent 2:
  `- <stat> <label> <title>`
  - `<stat>`: gen `●`, idle `○`, done `✓`
  - `<label>`: `worktree.branch` if present, else `worktree.name`, else
    `parseProjectName(cwd)` if non-empty, else `-`
  - `<title>`: `title` if non-empty else `sessionId.slice(0, 8)`
- **Agent detail** at indent 4: tokens segment from `usage.total` →
  `<formatTokens(total)> token`; percentage from `context.percent` → ` (<round(percent)>%)`;
  then ` · <formatDuration(now - updatedAt clamped ≥ 0)>`. When `usage` is absent, omit
  the tokens segment and the leading separator (line is just the duration). When
  `context` is absent, omit `(<pct>%)`.
- **Subagents** under their agent: filtered to that agent's own `subagents` array, sorted
  by `startedAt` asc then `id` asc, capped at `maxSubagents` (default 8); when more were
  dropped add one line at indent 6: `… +<k> more`. Subagent header at
  indent `2 + 2 * min(depth, 3)` (depth 1 → 4 spaces, depth 2 → 6 spaces):
  `- <stat> <type> <description>`
  - `<stat>`: running `●`, queued `○`, completed `✓`, steered `»`, aborted/stopped `■`,
    error/failed `✗`, other `·`
  - `<type>` is used as-is; `<description>` single-line (collapse whitespace), fall back
    to `<type>` when empty.
- **Subagent detail** at subagent indent + 2: tokens from `tokens` (number) →
  `<formatTokens(n)> token`, no percentage (not available), then ` · <duration>` where
  duration is `now - startedAt` for `queued`/`running` (clamped ≥ 0) else `durationMs`.
  When `tokens` missing, omit tokens segment (just duration).
- **Hits**: one `SidebarHit` for every agent header line AND its detail line, and for
  every subagent header AND its detail line, pointing at the parent agent's tmux location
  (`paneId`, `windowId`, `serverId` from `record.tmux`; omit the hit when the record has no
  `tmux`). Also a hit on the project header row pointing at the first agent's tmux
  location. `rows` index into `lines` after clipping. `hits` sorted by row asc.
- **Width clipping**: every returned line's visible width (ignoring ANSI SGR sequences)
  must be ≤ `width`. Truncate with a trailing `…` (the `…` counts as width 1) when
  needed. Never wrap. (Pad nothing; lines are left-aligned, trailing spaces optional.)
- **Color** (`color: true` only; Tokyo Night palette, 24-bit SGR):
  project header bold + blue (`\x1b[1;38;2;122;162;247m`), reset `\x1b[0m`;
  state words/glyphs: gen cyan (`125;207;255`), done green (`158;206;106`), idle dim
  (`\x1b[2m`); `- ` and separators comment (`86;95;137`); branch magenta (`187;154;247`);
  title default fg (`194;202;245`); duration comment; tokens green; percentage yellow
  (`224;175;104`) or red (`247;118;142`) when ≥ 80. Subagent rows: `↳` not required —
  keep the `- ` marker; color the status glyph by state, type yellow, description dim.
  With `color: false` (default) output contains zero `\x1b` bytes.
- Empty store (after filtering): `["Pi agents · 0", "", "no active agents"]`.

Tests must cover the exact layout (golden strings with fixed `now`), project grouping /
sorting, token+percent+duration formatting and omission rules, subagent depth indent,
maxSubagents + `… +k more`, width clipping including ANSI-aware clipping with `color:true`,
hits for project/agent/subagent rows incl. missing-tmux omission, no escapes when
`color:false`, and `renderSidebar` wrapper compatibility.

## F6 — `cli-v2`: session scope, width, click-to-jump (owns `sidebar-cli.ts`, `sidebar-cli.test.ts`)

Built on `renderSidebarLines` (F5 contract) and the existing `CliIO` injection.

Flags:

- `--all-sessions` (default) / `--session` — mutually exclusive scope; last one wins.
  `--session`: filter records to those whose `tmux.paneId` is in the pane id set of the
  tmux **session** that contains `$TMUX_PANE`:
  `tmux list-panes -s -t "$TMUX_PANE" -F '#{pane_id}'`. Records without `tmux` are dropped.
  When tmux cannot answer, fall back to no filtering (and keep going).
- `--cols N` (alias `--width N` already exists for ensure; keep `--width` meaning the new
  pane width in ensure). In `watch`, effective render width = `--cols` when > 0, else
  `tmux display-message -p -t "$TMUX_PANE" '#{pane_width}'` when in tmux, else 80.
  The renderer's `width` option is the number of columns to render.
- `--no-mouse` disables mouse handling (default: mouse enabled).

Color default in `watch`: on when stdout is a TTY (`io.stdout.isTTY !== false` and not
`--no-color`), off for `--once` unless `--color`.

Click-to-jump (only in `watch`, when stdout is a TTY-like and mouse enabled):

- On start: after entering the screen, write `\x1b[?1000h\x1b[?1006h`; on exit:
  `\x1b[?1000l\x1b[?1006l` and restore the cursor (`\x1b[?25h`). Hide cursor on start.
- Read stdin raw (`setRawMode(true)` if available; restore on exit). Parse SGR mouse
  sequences `\x1b[<b;x;yM`: when `b === 0` (left press), row = `y - 1`; find the last
  frame's hit with that row; if found and (hit.serverId is absent or equals this tmux
  server — computed like `tmuxServerId(process.env.TMUX)`), run
  `tmux select-window -t <windowId>` (when `windowId` present) then
  `tmux select-pane -t <paneId>` (via the injected `io.run`). Ignore other mouse events
  and prefix bytes. Never crash on partial sequences.
- `io` gains optional `stdin` (an object with `on(event, cb)`/`off`, optional `setRawMode`,
  optional `isTTY`) and `stdout.isTTY`. Existing tests must keep passing; add tests for
  click mapping (feed `\x1b[<0;5;3M` → row 2 → jump command order), server mismatch skip,
  no hit does nothing, `--session` filtering via fake run() returning pane ids,
  `--cols` width reaching the renderer (assert a long line is clipped), and `--no-mouse`
  emitting no mouse escapes.

## F7 — `docs`: README + config comments (owns `README.md`, `README.zh-cn.md`, `config.example.json`)

Update docs for: `allSessions` (now works: `--session` scoping to the current tmux
session), click-to-jump (click an agent/subagent row to jump to its pane; needs tmux
`mouse on`; `--no-mouse` to disable), hierarchy layout (project → agent → subagent with
token/percent/duration detail lines), width clipping, and the new record fields
`usage`/`context`. Keep `_comment` in `config.example.json` accurate; no JSON shape change
beyond what F1–F6 add (there is none).
