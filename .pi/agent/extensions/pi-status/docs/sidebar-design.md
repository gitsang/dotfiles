# pi-status sidebar: design contract

Goal: a **persistent left tmux pane** that shows every live Pi agent (all sessions on this
tmux server), its state, its **worktree**, and its **subagent tree** (pi-subagents).
Built as an extension of `pi-status`: one JSON record per Pi process in the shared store,
plus a renderer CLI that the tmux pane runs.

Constraints for every module in this directory:

- TypeScript that runs under plain `node` (v26, type stripping). **Erasable syntax only**:
  no `enum`, no `namespace`, no parameter properties, no decorators. Value imports carry
  explicit `.ts` extensions; type-only imports use `import type`.
- No new npm dependencies. Node builtins only (`node:fs`, `node:path`, `node:child_process`, ...).
- Tabs for indentation, double quotes, semicolons (match existing files).
- Tests: `node:test` + `node:assert/strict`, files `*.test.ts`, run with
  `node --test <file>.test.ts` from this directory.
- Do not change `aggregate.ts`, `statusline.ts`, `pi-status` existing semantics unless a
  feature explicitly owns that file.

## Data model (`store.ts`)

`ProcessStatusRecord` keeps `version: 1` and all existing required fields; new fields are
**optional** so old readers and old records remain valid.

```ts
export interface WorktreeInfo {
	/** absolute git worktree root (`git rev-parse --show-toplevel`) */
	root: string;
	/** display name: workmux handle (`<repo>__worktrees/<handle>` → `<handle>`) or basename(root) */
	name: string;
	/** current branch, or short commit sha when detached; absent when unknown */
	branch?: string;
	/** true when this is a linked worktree (not the repo's main worktree) */
	linked: boolean;
}

export interface SubagentSnapshot {
	id: string;
	type: string;
	description: string;
	/** pi-subagents AgentRecord status: queued|running|completed|steered|aborted|stopped|error */
	status: string;
	depth: number;
	parentAgentId?: string;
	workflowId?: string;
	startedAt: number;
	completedAt?: number;
	durationMs: number;
	/** total tokens (info.tokens.total), when reported */
	tokens?: number;
	error?: string;
}

export interface ProcessStatusRecord {
	version: typeof RECORD_VERSION; // 1
	pid: number;
	sessionId: string;
	state: State;
	updatedAt: number;
	tmux?: TmuxLocation;
	// optional additions
	cwd?: string;
	title?: string;        // session name, ctx.sessionManager.getSessionName()
	worktree?: WorktreeInfo;
	subagents?: SubagentSnapshot[];
}
```

`PublishedStatus` gains the same optional fields (`cwd`, `title`, `worktree`, `subagents`),
and `StatusStore.publish` copies them into the record only when defined.
`parseStatusRecord` validates the optional fields when present (malformed → `null`).
`defaultStatusStoreDirectory`, `isProcessAlive`, `StatusStore` API keep their signatures.

## Worktree detection (`worktree.ts`)

```ts
export function parseWorktreeName(root: string): string;
export function buildWorktreeInfo(input: {
	root: string;
	branch?: string;
	gitDir?: string;
	commonDir?: string;
}): WorktreeInfo;
export function detectWorktree(cwd: string): WorktreeInfo | undefined;
export function clearWorktreeCache(): void;
```

- `parseWorktreeName`: `/repo/foo__worktrees/feature-auth` → `feature-auth`;
  anything else → `basename(root)`.
- `buildWorktreeInfo`: `linked` = both dirs given and their resolved absolute paths differ;
  no dirs → `linked: false`. `name` from `parseWorktreeName`.
- `detectWorktree(cwd)`: cached per `cwd` (Map). Runs `git -C cwd rev-parse --show-toplevel`;
  non-repo / error / timeout (1.5 s) → `undefined`. Branch: `git -C root rev-parse --abbrev-ref HEAD`
  (`HEAD` → `git -C root rev-parse --short HEAD`). Dirs:
  `git -C root rev-parse --path-format=absolute --git-dir --git-common-dir` (two lines;
  fall back gracefully if the flag is unsupported). `cwd` itself may be a subdirectory.

## Subagent tracking (`subagents.ts`)

Reads `pi-subagents` (`@tintinweb/pi-subagents`) lifecycle events off the `pi.events` bus.

```ts
export interface SubagentEventBus {
	on(event: string, handler: (data: unknown) => void): () => void;
	emit(event: string, data: unknown): void;
}

export class SubagentTracker {
	constructor(events: SubagentEventBus, options?: {
		keepCompletedMs?: number;  // default 10 * 60 * 1000
		maxRecords?: number;       // default 50
		now?: () => number;        // default Date.now
	});
	subscribe(): void;           // listen + request backfill; idempotent
	backfill(): void;            // emit `subagents:rpc:list` {requestId}
	snapshot(): SubagentSnapshot[]; // pruned, sorted by startedAt asc (stable by id)
	activeCount(): number;       // statuses queued or running
	onChange(cb: () => void): () => void; // fires after state changes (not after pruned reads)
	dispose(): void;             // unsubscribe everything
}

export function toSubagentSnapshot(info: unknown): SubagentSnapshot | null;
```

- Events carrying `SubagentInfo` payloads (flat object with `id`, `type`, `description`,
  `status`, `depth`, `startedAt`, ...): `subagents:created`, `subagents:started`,
  `subagents:completed`, `subagents:failed`, `subagents:steered`, `subagents:compacted`.
  Upsert by `id`; ignore unknown shapes. `tokens` = `info.tokens?.total`.
- Backfill: on `subscribe()` and on `subagents:ready`, emit
  `subagents:rpc:list` with `{ requestId: crypto.randomUUID() }`, and listen once on
  `subagents:rpc:list:reply:<requestId>` for `{ success: true, data: { agents: [...] } }`;
  adopt every agent through `toSubagentSnapshot`. Clean up the reply listener after reply
  (or after a short timeout) — do not leak listeners. Backfill only adds ids not already
  tracked with a newer status; it must never downgrade a `completed` record to `running`.
- `snapshot()` drops completed/failed/aborted/stopped/error records whose
  `completedAt ?? startedAt` is older than `keepCompletedMs`, then caps at `maxRecords`
  keeping the newest. Sorted ascending by `startedAt`, tie-broken by `id`.

## Renderer (`sidebar.ts`)

Pure functions; no I/O, no fs.

```ts
export interface SidebarRenderOptions {
	now?: number;                  // default Date.now()
	allSessions?: boolean;         // default true
	serverId?: string;             // when set, drop records whose tmux.serverId differs
	currentWindowId?: string;      // marks the agent in this tmux window
	color?: boolean;               // default false; ANSI colors only when true
	maxSubagents?: number;         // default 8 per agent
}

export function renderSidebar(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): string[];

export function formatDuration(ms: number): string;   // "12s", "3m", "1h2m"
export function formatTokens(n: number): string;      // "812", "12.3k", "1.2M"
```

Line format (deterministic; tests rely on it):

1. `Pi agents · <N>` — plus ` · <G> running` when any record has state `gen`.
2. Blank line, then groups by `worktree.root ?? cwd ?? ""`. Groups sorted by display name
   (`worktree.name` or basename(cwd) or `?`) ascending, then by root. Group header:
   `▌ <name>  <branch>` (branch omitted when absent; `main` marker not required).
3. Agents inside a group: sorted by state priority (`gen` < `done` < `idle`), then
   `updatedAt` descending, then `pid`. Agent line:
   `  {glyph} {stateWord} {title} {duration} {pane}`
   - glyph/stateWord: `gen` → `●` `gen`, `idle` → `○` `idle`, `done` → `✓` `done`
   - `title` = record.title, else `sessionId` first 8 chars; truncated to 24 chars with `…`
   - `duration` = `formatDuration(now - updatedAt)` clamped at 0
   - `pane` = `@window/%pane` when `tmux` present (e.g. `@3/%5`), `*` appended when
     `currentWindowId` equals the record's `windowId`; `-` when absent
4. Subagent rows, indented 4 spaces below their agent, at most `maxSubagents` (then a line
   `    … +<k> more`):
   `    ↳ {statusGlyph} {type} {description} {duration} {tokens}`
   - statusGlyph: running `●`, queued `○`, completed `✓`, steered `»`, aborted/stopped `■`,
     error/failed `✗`, unknown `·`
   - `type` truncated to 12, `description` single-line truncated to 40 (`…`), `duration` =
     running/queued → `formatDuration(now - startedAt)` else `formatDuration(durationMs)`,
     tokens `formatTokens(...)` when present.
5. Empty store (after filtering): `Pi agents · 0` then `no active agents`.

With `color: true`, wrap state words in ANSI (Gen cyan `\x1b[36m`, done green `\x1b[32m`,
idle dim `\x1b[2m`, group header bold `\x1b[1m`, reset `\x1b[0m`). With `color: false`
(default) output contains no escape sequences.

## CLI (`sidebar-cli.ts`)

Standalone entry executed by node (and importable in tests: export `main(argv: string[], io?)`).

```
node sidebar-cli.ts watch [--store DIR] [--interval-ms 1000] [--exit-when-empty SECONDS]
                          [--all-sessions] [--color|--no-color] [--once]
node sidebar-cli.ts ensure [--store DIR] [--width 34] [--all-sessions]
                           [--exit-when-empty SECONDS]
node sidebar-cli.ts toggle [same flags as ensure]
```

- `watch` (default command): read the store with `StatusStore.list()` (use its dead-pid
  pruning), filter to this tmux server when `TMUX` env is set, `renderSidebar(...)`,
  redraw with `\x1b[H\x1b[2J` (hide cursor `\x1b[?25l`, restore `\x1b[?25h` and show cursor
  on exit). Wake on `StatusStore.subscribe` events (throttled to ≥200 ms) and on
  `--interval-ms` ticks. Handle `SIGINT`/`SIGTERM` (exit 0 cleanly) and `SIGWINCH`
  (re-render). `--exit-when-empty SECONDS` > 0: exit when no live records have been seen
  for that long (timer starts at first render with zero records; a non-empty read resets it).
  `--once` prints one frame and exits.
- `ensure`: operates on the tmux window containing `$TMUX_PANE`
  (`tmux display-message -p -t $TMUX_PANE '#{window_id}'`). List
  `tmux list-panes -t <window> -F '#{pane_id}\t#{@pi_sidebar}'`; if a pane has
  `@pi_sidebar = 1`, print it and exit 0. Never act when the current pane itself is the
  sidebar (`@pi_sidebar = 1` on `$TMUX_PANE`). Otherwise create a full-height left column
  without stealing focus:
  `tmux split-window -hbf -l <width> -d -P -F '#{pane_id}' -c <cwd> <quoted command>` where
  the command is `node <abs sidebar-cli.ts> watch --store DIR [--all-sessions] --exit-when-empty N --color`,
  every argument shell-quoted, then `tmux set-option -p -t <pane> @pi_sidebar 1` and print
  the new pane id. tmux calls: `spawnSync("tmux", args, { timeout: 1500 })`; no tmux / no
  `TMUX_PANE` → exit 0 silently with a message on stderr.
- `toggle`: if the current window has a `@pi_sidebar` pane → `tmux kill-pane -t <pane>`;
  else run `ensure`.

## Pane manager (`pane.ts`)

The in-Pi side that asks for the sidebar pane (no rendering).

```ts
export interface TmuxSidebarConfig {
	enabled: boolean;
	width: number;               // default 34
	allSessions: boolean;        // default true
	exitWhenEmptySeconds: number; // default 600
}

export class TmuxSidebar {
	static create(
		config: TmuxSidebarConfig,
		options?: {
			environment?: NodeJS.ProcessEnv;
			storeDir?: string;
			entryScript?: string;   // abs path to sidebar-cli.ts
			run?: (args: string[]) => string; // injectable tmux runner
		},
	): TmuxSidebar | null;      // null when not in tmux (no TMUX/TMUX_PANE) or disabled
	ensure(): string | null;    // create the pane if the window has none; returns pane id
	readonly windowId: string;
	readonly paneId?: string;
	stop(): void;               // forget state; never kills the pane
}
```

`ensure()` reuses the `@pi_sidebar` pane in the same window, else calls the same
`tmux split-window -hbf ...` as the CLI's `ensure`. `TmuxSidebar.ensure()` may either
spawn `node sidebar-cli.ts ensure` (preferred: one implementation, CLI does the tmux work)
or run tmux directly — the CLI-spawn form is preferred and must be testable through the
injected `run`. Tests in `pane.test.ts` cover: null outside tmux, disabled config,
command construction/quoting, dedupe (existing pane returned, no split).

## Wiring (`index.ts`, config, README)

- **Per-instance state**: move module-level `state`/`store`/`tmuxSink`/`sessionId`/... into
  the `default(pi)` closure so an in-process subagent session (`createAgentSession` in
  `@tintinweb/pi-subagents`) cannot clobber the parent's state.
- **Top-level guard**: `activate()` returns early unless `ctx.hasUI && ctx.mode === "tui"`.
  Subagent child sessions run with a no-op UI context (`hasUI === false`, `mode === "print"`),
  so they must neither publish nor `remove()` `<pid>.json` nor update the parent's state.
- On `session_start` (after activate): `cwd = ctx.cwd`,
  `title = ctx.sessionManager.getSessionName()`, `worktree = detectWorktree(ctx.cwd)`.
- Wire `SubagentTracker(pi.events)` in activate; `onChange` → debounced (200 ms) `publishState`;
  `dispose()` in `deactivate`. Publish includes `subagents: tracker.snapshot()`.
- Wire `TmuxSidebar` from config `tmux.sidebar` (`enabled` default true, `width` 34,
  `allSessions` true, `exitWhenEmptySeconds` 600) → `ensure()` on activate.
- Config merge/`normalizeConfigLayer`/`DEFAULTS`/`config.json`/`config.example.json` gain the
  `tmux.sidebar` block. README documents the sidebar, the new record fields, and the
  optional `/pi-status sidebar` command (`ensure` / `toggle`).
- `sidebar` subcommand in `/pi-status`: `sidebar [on|off|ensure|toggle]` — delegates to
  `TmuxSidebar.ensure()` / the CLI's toggle.
