# pi-status sidebar v4 — reuse pi-statusline for the cards

Goal: stop drawing our own status layout. Each agent's card in the sidebar shows the
**same footer that `pi-statusline` renders in that agent's own pi session** (same config
layers and module/style system), boxed in a card. Subagents get a collapsible section
inside the card (click to toggle). The card of the agent in the sidebar's own tmux window
gets a gray background ("focused").

```
▌ sang

|--------------------------------------------------------------|
|   o11y 时间选择器与日志表改造                     auto high |
| ~/container/aigw                                       main |
|  42M  135k  0  0  0%  $0.000  [██░░░░░░] 25% 254k/1.0M |
|  0s(2m11s/2s)  5.7s 󰓅 178.7tok/s             45M  $0.000 |
|--------------------------------------------------------------|
| Subagents · 3 · 1 running                                    |
| - ● worker implement login endpoint · 12.4k tok · 50s        |
|--------------------------------------------------------------|

|--------------------------------------------------------------|
| ...second agent card...                                      |
|--------------------------------------------------------------|
```

Same rules as before: erasable TypeScript, explicit `.ts` value imports, `import type`,
tabs/double quotes/semicolons, node builtins only, `node:test` tests
(`node --test <file>.test.ts`). Each feature owns ONLY its listed files. Never edit docs/*.

Base paths: PS = `~/.pi/agent/extensions/pi-status`, SL = `~/.pi/agent/extensions/pi-statusline`.

---

## F1 — `statusline-service` (owns `SL/index.ts`, `SL/index.test.ts` (new))

Make the statusline renderer available to sibling extensions in the same pi process over
the `pi.events` bus, and add sidebar-only config overrides. Default sidebar config MUST be
identical to the statusline's own config.

**Render API (no module-state mutation):**

- Refactor `renderFooter(ctx, footerData, width)` so it takes an explicit config and focus
  mode: `renderFooter(ctx, footerData, width, cfg = activeConfig, focus: "focused" | "unfocused" | "auto" = "auto")`.
  `"auto"` keeps today's behavior (`!cfg.focus.enabled || focused ? "focused" : "unfocused"`).
  A call with an explicit `cfg`/`focus` must not read or write the module-level
  `activeConfig`/`forceColor` in a way that leaks between calls.
- Capture the live footer context: inside the `ctx.ui.setFooter((tui, _theme, footerData) => ...)`
  callback store `{ ctx, footerData }` in module state; clear it in `session_shutdown` /
  when the footer is disposed.

**Sidebar config layers (`variant: "sidebar"`):**

- Resolution order (later overrides earlier, deep-merged with the existing `mergeRaw`
  semantics, starting from `DEFAULT_RAW`, i.e. the same layers `loadConfig` uses):
  1. `~/.pi/agent/pi-statusline.json`
  2. `SL/config.json` (extension defaults)
  3. `<cwd>/.pi/pi-statusline.json` (trusted projects only)
  4. `~/.pi/agent/pi-statusline-sidebar.json` (sidebar-only override, new)
  5. `<cwd>/.pi/pi-statusline-sidebar.json` (sidebar-only project override, new; trusted)
- So with no sidebar files present the sidebar renders exactly the statusline config.
- Extract a pure `resolveConfigFromLayers(base, layers)` style helper and export
  `resolveSidebarConfig(base: StatuslineConfig, layers: RawConfig[]): StatuslineConfig`
  for tests.

**Event protocol (handlers registered in `default(pi)`):**

- Request channel `pi-statusline:render`, payload `{ requestId: string, width: number, variant?: "statusline" | "sidebar" }`.
  Invalid payload / missing requestId → silently ignore.
- Reply on `pi-statusline:render:reply:<requestId>` with `{ lines: string[] }` or
  `{ error: string }`.
  - `width` is clamped with `Math.max(20, Math.floor(width))` (NaN → error reply).
  - No captured footer context yet (headless/print session, or before the footer was
    installed) → `{ lines: [] }`.
  - `variant === "sidebar"` → resolve the sidebar config from the layers above and call
    `renderFooter(ctx, footerData, width, cfg, "focused")` (sidebar focus is shown by the
    sidebar's own gray background, not by dimming).
  - `variant` omitted/`"statusline"` → `renderFooter(ctx, footerData, width, activeConfig, "auto")`.
  - `lines` is exactly what `renderFooter` returns (same count, ANSI truecolor included).
- No listener leak: store the unsubscribe from `pi.events.on` and drop it on
  `session_shutdown`; re-register on `session_start` (idempotent).
- Tests (`SL/index.test.ts`, stub `@earendil-works/pi-coding-agent` via
  `module.registerHooks` like `PS/index.test.ts` does, or test exported pure helpers):
  at minimum `resolveSidebarConfig` layering (no sidebar files → equals base; sidebar file
  overrides one module/lines; project layer wins over global) and the event handler:
  responds with `{ lines }` for `variant:"sidebar"` using the sidebar config, `{lines:[]}`
  before any footer context, `{error}` on bad width, no listener after shutdown.

## F2 — `statusline-publish` (owns `PS/store.ts`, `PS/store.test.ts`, `PS/index.ts`, `PS/index.test.ts`)

**store.ts:**

- Export `interface StatuslineSnapshot { width: number; lines: string[] }`.
- `ProcessStatusRecord` gains optional `statusline?: StatuslineSnapshot` (still
  `RECORD_VERSION = 1`; omitted when undefined).
- `parseStatusRecord` validates `statusline` when present: object, `width` finite > 0,
  `lines` array of strings; malformed → `null` (record pruned, like other optional fields).
- New method `StatusStore.publishStatusline(statusline: StatuslineSnapshot | undefined): void`
  — patches ONLY the `statusline` key of this process's record (`<pid>.json`), leaving
  `state`, `updatedAt`, `sessionId`, etc. untouched; `undefined` removes the key. No-op
  when the record does not exist / is unreadable / invalid. Atomic write (same
  tmp+rename as `publish`), emits the normal store update event. `StatusStore.publish`
  itself does NOT take `statusline` (no change to PublishedStatus).

**index.ts (pi-status extension):**

- After a successful activate (TUI session only, same guard) and after each
  `publishState`, and then once every 1000 ms while active, request the statusline render:
  `pi.events.emit("pi-statusline:render", { requestId: crypto.randomUUID(), width: computeStatuslineWidth(cfg.tmux.sidebar.width), variant: "sidebar" })`,
  listen once on `pi-statusline:render:reply:<id>`; on `{ lines: string[] }` with
  `lines.length > 0` call `store.publishStatusline({ width, lines })` only when the lines
  differ from the last published ones; ignore/expire the listener after 500 ms; `{ error }`
  or timeout is silent (record keeps no `statusline` → sidebar falls back to the v2 layout).
- Export `computeStatuslineWidth(sidebarWidth: number): number` = `Math.max(8, trunc(sidebarWidth) - 4)`
  (card inner width = sidebar width − 4 for `| `, ` |`).
- Stop the timer and drop pending reply listeners in `deactivate`; clear the dedupe cache.
- Tests: `store.test.ts` — publishStatusline patches only that key and preserves
  updatedAt/state; removes key with undefined; no-op without record; parse rejects bad
  snapshots. `index.test.ts` — `computeStatuslineWidth`; a render request is emitted on
  session_start with width = sidebarWidth-4 and `variant:"sidebar"`; a reply with lines
  writes `statusline` into the record file; identical repeated reply does not rewrite
  (assert file mtime unchanged or compare behavior); error reply/timeout leaves the record
  without `statusline`; non-TUI session emits no request. (Fake `pi.events` already exists
  in index.test.ts — extend it.)

## F3 — `card-renderer` (owns `PS/sidebar.ts`, `PS/sidebar.test.ts`)

Rewrite the renderer to the card layout. Exports:

```ts
export interface SidebarHit {
	row: number;
	kind: "jump" | "toggle";
	agentId: string;
	paneId?: string;
	windowId?: string;
	serverId?: string;
}
export interface SidebarRenderOptions {
	now?: number;
	allSessions?: boolean;
	serverId?: string;
	currentWindowId?: string;
	hostWindowId?: string;           // sidebar pane's own tmux window → focused card
	color?: boolean;                 // default false → no ANSI bytes anywhere
	maxSubagents?: number;           // default 8 (collapsed hides them anyway)
	width?: number;                  // default 80, minimum 12
	collapsed?: ReadonlySet<string> | readonly string[];
}
export function renderSidebarLines(records: ProcessStatusRecord[], options?: SidebarRenderOptions): SidebarRenderResult;
export function renderSidebar(records: ProcessStatusRecord[], options?: SidebarRenderOptions): string[];
export function formatDuration(ms: number): string;
export function formatTokens(n: number): string;
```

Layout (exact; `W = Math.max(12, trunc(width))`; content width `C = W - 4`):

1. Header line: `Pi agents · <N>` plus ` · <G> running` when any record has state `gen`
   (`N` = records after filtering). Then one blank line. Empty store → exactly
   `["Pi agents · 0", "", "no active agents"]`.
2. Project blocks: group by project name `parseProjectName(worktree?.root ?? cwd ?? "")`
   (`""` → `?`), sorted asc; agents within a project sorted by (label asc, state priority
   `gen`<`done`<`idle`, `updatedAt` desc, `pid` asc). Block header `▌ <project>`.
   Blocks and cards are separated by one blank line.
3. Each agent is a **card** of width `W`:
   - border line: `|` + `"-"` repeated `W-2` + `|`
   - content lines: `| ` + padded/clipped content of width `C` + ` |`
   - content = `record.statusline.lines` (clip each to `C` ANSI-aware, pad with spaces to
     `C`) when `statusline.lines` is non-empty.
   - fallback when no `statusline`: the two v2 content strings
     `- <stat> <label> <title>` and the v2 detail line (tokens + `(<pct>%)` + `· duration`),
     with the same omission rules as v2, rendered as content lines.
   - subagent section, only when `record.subagents.length > 0`:
     - a border line
     - a toggle header content line: left `Subagents · <N>` plus ` · <R> running` when
       `R>0` (`R` = queued|running), right-aligned marker `▾` (expanded) or `▸`
       (collapsed), padded to `C`
     - when expanded: subagent rows (sorted startedAt asc, id asc; capped at
       `maxSubagents`, overflow line `… +<k> more` at indent 2), each as a content line:
       `"  ".repeat(min(depth,3)-1) + "- " + stat + " " + type + " " + description`
       + (tokens !== undefined ? ` · ${formatTokens(tokens)} tok` : "")
       + ` · ` + duration ; `stat` glyphs as v2; description whitespace-collapsed; when
       `record.subagents.length > maxSubagents` the overflow line carries no hit.
     - when collapsed: no subagent rows.
   - bottom border line `|` + `"-"`*(W-2) + `|`.
   - a card is fully followed by one blank line before the next card / project / end
     (no trailing blank line at the very end of the output).
4. **Focused card**: when `color` is true and `options.hostWindowId` is set and
   `record.tmux?.windowId === hostWindowId`, every line of that card is wrapped with a gray
   background: prefix `\x1b[48;2;54;58;79m`, re-apply that background right after every
   `\x1b[0m` inside the line, and terminate with `\x1b[0m`. Every card line is exactly `W`
   visible columns so the bg spans the card. With `color: false` output has no `\x1b` at
   all.
5. **Colors** (only when `color` is true; statusline lines keep their own ANSI): project
   header bold blue `\x1b[1;38;2;122;162;247m`; border lines comment
   `\x1b[38;2;86;95;137m`; toggle header label comment, marker yellow
   `\x1b[38;2;224;175;104m`; fallback card content colored as v2 (gen cyan, done green,
   idle dim, tokens green, pct yellow/red ≥80, duration comment); subagent row glyph by
   state, type label, description title color.
6. **Hits**:
   - every card line except the toggle header and overflow lines → one `kind:"jump"` hit
     with the agent's tmux location (`paneId`/`windowId`/`serverId` copied from
     `record.tmux`; when the record has no `tmux`, the hit still exists with `agentId`
     and no location fields);
   - the toggle header line → one `kind:"toggle"` hit (`agentId`, plus tmux location fields
     when known);
   - the project header line → one `kind:"jump"` hit pointing at the first agent of the
     block (omitted when that agent has no tmux).
   `row` indexes into the returned `lines`; hits sorted by row asc.
7. `currentWindowId` (`*` suffix) is no longer used by the card layout; the option stays
   accepted for API compatibility (ignored by the renderer).
8. Width clipping: every returned line's visible width ≤ `W` (ANSI-aware; truncate with
   trailing `…`).

Tests: golden strings with fixed `now` for a card with statusline lines (plain and
`color:true`), a fallback card, collapsed vs expanded subagents, toggle hit, jump hits on
every card line, focused gray background only for `hostWindowId` window (and none when
`color:false`), two projects / two agents sort order, overflow line, clipping at narrow
`width` (incl. ANSI-aware), empty store, `renderSidebar` wrapper.

## F4 — `cli-cards` (owns `PS/sidebar-cli.ts`, `PS/sidebar-cli.test.ts`)

- Resolve the sidebar pane's own tmux window once at watch start (`display-message -p -t
  "$TMUX_PANE" '#{window_id}'` through the existing runner) and pass it as
  `hostWindowId` to `renderSidebarLines`; pass `collapsed` state.
- Keep a per-watch `collapsed: Set<string>` of agent ids. On a left-press mouse hit
  (`b === 0`, row = `y - 1`):
  - `hit.kind === "toggle"` → flip `collapsed` for `hit.agentId`, re-render the frame
    immediately; do NOT run `select-window`/`select-pane`.
  - `hit.kind === "jump"` (or missing kind for backward compat) → existing jump behavior
    (server check, `select-window` when windowId present, `select-pane` when paneId
    present; skip jump when the hit has no paneId).
- Keep all existing flags (`--session`, `--cols`, `--no-mouse`, `--color`, `--once`,
  `ensure`, `toggle`, `ensure-all`) working; `--width` in ensure/ensure-all unchanged.
- Tests: click on toggle header row flips collapsed and the next frame hides subagent
  rows; second click expands; toggle click issues no tmux select-* calls; jump click
  still selects window+pane (and skips when paneId missing); `hostWindowId` from
  `display-message` reaches the renderer (assert a focused card's bg appears with
  `--color`).

## F5 — `docs-v4` (owns `PS/README.md`, `PS/README.zh-cn.md`, `SL/README.md`, `SL/README.zh-cn.md`)

Document: sidebar cards render the agent's own pi-statusline footer (same config layers
by default); sidebar-only override files `~/.pi/agent/pi-statusline-sidebar.json` and
`<cwd>/.pi/pi-statusline-sidebar.json`; the `pi-statusline:render` / reply protocol;
`statusline` record field + `publishStatusline`; card layout (borders, subagent section,
toggle header click to collapse/expand, overflow); focused card gray background =
agent in the sidebar pane's own tmux window; fallback layout when no statusline data.
Keep both zh files in sync. No JSON shape changes beyond the documented sidebar override
files (those are optional user files, do not add them to config.example.json).