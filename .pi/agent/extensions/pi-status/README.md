# pi-status

Library + data layer for Pi status surfaces. Each interactive Pi process publishes its `idle` / `gen` / `done` state and session metadata to a shared runtime store, the tmux sink aggregates the live records of a tmux window onto the `@pi_t` window option, and the render kernel (`render.ts` + `config-render.ts`) is exported for the surface extensions to import. pi-status does **not** install a footer, does **not** call `ctx.ui.setStatus`, and does **not** own any tmux pane — those belong to `pi-statusline` (footer), `pi-panel` (sidebar + card publisher) and the tmux sink itself.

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
   ┌──────────────────────────────────┐                 ┌─────────────────┐
   │ pi-statusline  thin footer shell │                 │ pi-panel        │
   │ ctx.ui.setFooter()               │                 │ sidebar + cards │
   │ /pi-statusline                   │                 │ /pi-panel       │
   └──────────────────────────────────┘                 └─────────────────┘
pi-statusline ──import──▶ pi-status ◀──import── pi-panel   (never the reverse)
```

Imports are strictly one-way: `pi-statusline` and `pi-panel` import from `pi-status` (`render.ts`, `config-render.ts`, `store.ts`, `aggregate.ts`, `worktree.ts`); `pi-status` never imports either of them and knows nothing about footers, sidebar panes or cards.

## Render library

`render.ts` is the render kernel; `config-render.ts` is its config loader. Both are ordinary modules any extension can import (no extension initialisation needed, no event-bus protocol).

```ts
import { renderLines, renderWebCard, resetRenderConfigCache } from "../pi-status/render.ts";
```

`renderLines(ctx, width, opts?) -> string[]`

- Resolves the render config for `ctx` through the layered loader (`loadRenderConfig(ctx)`), so it honours `~/.pi/agent/pi-status.json` `.render`, this extension's `config.json` `.render`, and a trusted project's `<cwd>/.pi/pi-status.json` `.render` (see "Render configuration").
- `opts.lines` overrides the configured line list for this one call (the footer shell passes its `lines` here); without it the resolved `cfg.lines` is used.
- `opts.focus` (`"focused"` | `"unfocused"`) overrides the focus state for this one call. When omitted the default is `renderFocused` (set by `setRenderFocus`), gated by `focus.enabled`: with `focus.enabled: false` the result is always `"focused"`. Dimming (`focus.dimUnfocused` → every color forced to `focus.unfocusedColor`) only happens when the resolved focus is `"unfocused"` **and** `focus.dimUnfocused` is set.
- Each configured line is rendered: `full` lines are a single block, `left`/`right` lines are padded so the right block is flush with `width`. Every returned line is at most `width` visible columns; overflowing items are dropped lowest-`priority`-first (only items with `priority < 90` and without `truncate: "end"`), then the left block is ellipsized (`…`), then the line is clipped.
- On any error the function returns a single blank line padded to `width`: `["".padEnd(width)]`.

`renderWebCard(ctx, opts?) -> WebCard`

- Structured, ANSI-free counterpart of `renderLines()` for browser surfaces: resolves the same render config and sources, but returns `{ version: 1, lines: [{ left?, right?, full? }] }` where each item is `{ key, source, text, color, group, priority, extKey?, lead?, estimated?, bar?, truncate?, state? }`.
- Drops Nerd Font glyphs and layout padding; `ctx.bar` carries `bar: { percent, cells, estimated? }` for a native progress bar, `ext-status` items expose `extKey`, and items from a module marked `lead` carry `lead: true` (a browser surface hoists those into the card header, before the title). A `source: "state"` item also carries `state` — the render-kernel state its glyph was drawn from — so a reader can compare the card's frame with the record's effective state (`effectiveRecordState`); the two must agree, and a mismatch means the publisher and the store drifted apart. Older cards omit the field.
- pi-panel publishes this model alongside the terminal lines in the status store (`card.web`), so web plugins render native DOM without parsing ANSI or depending on terminal fonts.

`FooterDataLike` is `{ getGitBranch?(): string | null; getExtensionStatuses?(): Map<string, string> | undefined }` — the footer data object the surface receives; `undefined` is fine and simply leaves `footer.branch` / `ext-status` empty.

Deprecated: the kernel no longer reads it. `footer.branch` and `ext-status` now come from the kernel itself (next section).

### Extension statuses & branch (the kernel API)

Surfaces no longer borrow pi's `FooterDataProvider` (only the extension that calls `ctx.ui.setFooter()` ever gets one). Two things live in the render kernel instead:

- **Extension statuses** — `setExternalStatus(key, text | undefined)` publishes a status, `getExternalStatuses()` returns the live `Map`, `clearExternalStatuses()` drops them all. Extensions that used to call `ctx.ui.setStatus(key, text)` (`pi-orchestrate`, `pi-service-tier`, `pi-title`, `pi-metrics`) call `setExternalStatus` instead; `ext-status` modules read this map, so every surface (footer shell, sidebar card) sees the same values from one write.
- **Status presentations** — `registerExtStatusSource(key, { glyph?, color?, priority? })` lets the extension that publishes a key register how its segment looks, so the render config only has to name `source: "ext-status"` + `key` for it. `getExtStatusSources()` returns the registered presentations, `clearExtStatusSources()` forgets them (tests / teardown). A registered field is used only where the render config's module leaves it unset — anything the module spells out itself (a user restyling the segment, say) wins.

`LEAD_STATUS_KEY = "ext-lead"` is the ext-status key of the generic **lead slot**: the module the shipped `config.json` puts right before `title` on line 0 and marks `lead: true`, which is also what a web card hoists into the card header before the title (`WebCardItem.lead`). An extension that owns the leading identity of a session registers that key's presentation and publishes its display text under it; while nothing is published the slot renders nothing at all (no text, no spacer), and while nothing is registered the module still renders the bare text. Any other extension can publish or restyle the slot — the kernel knows nothing about who does.
- **Git branch** — `readGitBranch(cwd)` walks up to the git dir, parses `HEAD` (`ref: refs/heads/<name>`, else the short sha for a detached HEAD), caches per cwd for 1 s, and watches the git dir so an external `git switch` fires `notifyRenderInvalidation()`. `resetGitBranchCache()` forgets the cache (tests / cwd changes). `footer.branch` reads it.

Both are stored in the same `globalThis` kernel slot as the render state ("Shared kernel state" below), so any extension that imports `render.ts` shares them — including the registered status presentations.

### Who feeds the kernel (the pi-status extension itself)

The pi-status extension owns the session lifecycle side, so the footer shell and the sidebar card only render:

- `setRenderState(idle|gen|waiting|done)` — derived from the published record state: `agent_start` / `before_provider_request` → `gen`, `agent_settled` → `done`, focus-in clears `done` → `idle`, plus one derivation: while THIS session still has a subagent in flight the kernel state is `waiting` even when the main session is `idle` / `done`. A real turn always wins (`gen` > `waiting`); see "State model" and "Subagent waiting" below.
- `setRenderFocus(focused)` — converted from the `pi-focus:change` event pi-focus emits.
- timing — `agent_start → beginTurn()`, `agent_settled → finishTurn()`, `before_provider_request → noteRequestStart()`, `message_start → noteMessageStart()`, `message_update → noteMessageUpdate(event)`, `message_end → noteMessageEnd(event)`, `thinking_level_select → noteThinkingLevel()`; `resetTiming()` on `session_start` / `session_shutdown` and from `/pi-statusline:reset`.
- usage / context / model / cwd / session name are **not** pushed: `renderLines()` reads them from `ctx` at render time.

Exported types: `ColorSpec`, `FocusConfig`, `LineConfig`, `ModuleConfig`, `RawRenderConfig`, `RenderConfig` (re-exported from `config-render.ts`), `RenderOptions`, `RenderState`, `RenderFocus`, `FooterDataLike`, `TaskTiming`, `WebCard`, `WebCardLine`, `WebCardItem`, `WebCardBar`; plus the loader re-exports `loadRenderConfig`, `resetRenderConfigCache` and the constant `MAX_PLAUSIBLE_TPS`.

### Shared kernel state

The mutable kernel state — `renderState`, `renderFocused`, `renderClock`, the `subscribeRenderInvalidation` listener set, the elapsed / frame tickers and all timing/task state — lives in one process-global slot (`Symbol.for("pi-status.render.kernel.v1")`). Pi loads every extension with its own jiti instance and `moduleCache: false`, so `pi-status`, `pi-statusline` and `pi-panel` each evaluate their own copy of `render.ts`; a plain module-level variable would fork per extension (pi-status's `setRenderState` would be invisible to pi-panel's `renderLines`). All copies read and write the same kernel object, so state, focus, timing and invalidation are shared across extensions.

### Lifecycle hooks (timing state)

Timing/task/tps state lives in `render.ts` as module state and is driven by the surface extension forwarding Pi lifecycle events:

- `beginTurn()` / `finishTurn()` — task elapsed window (`task.elapsed`, accumulated into `task.elapsedTotal`); `beginTurn()` starts a 1 s invalidation ticker.
- `noteRequestStart()` — marks request start (prefill window start).
- `noteMessageStart()` — anchors the message window at the request start.
- `noteMessageUpdate(event)` — the first `*_delta` assistant message event records the first token (TTFT anchor).
- `noteMessageEnd(event)` — for an assistant message, computes TTFT and TPS and accumulates the session totals; always clears the request anchor.
- `noteThinkingLevel()` — re-notifies invalidation (the `thinking` source reads the session branch lazily).
- `resetTiming()` — clears TTFT/TPS history, prefill/decode totals, task elapsed and anchors; keeps render state and focus untouched.
- `currentTaskTiming() -> TaskTiming` — `{ elapsed, elapsedTotal, ttft, tps, ttftAvg, tpsAvg, prefill, decode, measured }`.

Timing notes:

- `ttft` = request start → first delta; `tps` = output tokens / (first token → message end).
- Buffering-gateway fallback: when the first-token → end window implies more than `MAX_PLAUSIBLE_TPS = 1000` tok/s, the whole response arrived in one burst, so that window is discarded and TPS is computed end-to-end from the request start instead.
- `tps.avg` is the aggregate Σ output tokens / Σ generation ms (not a mean of per-message rates); `ttft.avg` is the mean of measured TTFTs.
- `prefill` / `decode` are session totals for the `breakdown` parens (also exposed as the standalone `task.breakdown` source so the `(prefill/decode)` text can be its own module with its own priority): prefill = Σ (request start → first token), decode = Σ (first token → message end), with the buffering fallback splitting the request time into TTFT + remainder. Both only accumulate from real measurements (`measured: true`).

### State / focus / clock accessors

- `setRenderState(state)` / `getRenderState()` — the render kernel's module-level state (`"idle"` | `"gen"` | `"waiting"` | `"done"`, default `"idle"`), read by the built-in `state` source. Invalid values are ignored; a real change notifies invalidation. pi-status mirrors the **effective** state into it on every state change (activation, `agent_start`/`before_provider_request` → `gen`, `agent_settled` → `done`, focus-in `done` → `idle`, `/pi-status state <s>`, and every subagent-busy flip) and resets it to `idle` on deactivation, so the footer and the sidebar cards always show what the store record's `renderState` says. `getRenderState()` therefore **can return `waiting`**. `RenderState = "idle" | "gen" | "waiting" | "done"` is defined in the host-free `aggregate.ts` (re-exported from `render.ts`), next to `RENDER_STATE_PRIORITY` (`gen: 0, waiting: 1, done: 2, idle: 3`) and `effectiveRecordState(record)`. RPC sessions (no TUI footer, no store activation) mirror the same transitions directly from `session_start`/`agent_start`/`agent_settled`/`session_shutdown` for the pi-web statusline publisher; print/headless child sessions never touch the kernel state.
- `setRenderFocus(focused)` / `isRenderFocused()` — focus state consumed by default focus resolution (default `true`; non-boolean values ignored; a change notifies invalidation).
- `subscribeRenderInvalidation(listener)` — called when state, focus, timing or task elapsed actually changes; returns an unsubscribe function.
- `setRenderClock(now | undefined)` — test hook to inject the clock (`Date.now` by default).

## Render configuration

The render config lives under the `render` key of `pi-status.json`:

```json
{
  "render": {
    "lines": [{ "left": ["cwd"], "right": ["branch"] }],
    "modules": { "branch": { "source": "footer.branch", "color": "green" } },
    "focus": { "enabled": true, "dimUnfocused": true, "unfocusedColor": "comment" }
  }
}
```

Layers, later overrides earlier:

1. built-in defaults (`DEFAULT_RENDER_RAW`)
2. `~/.pi/agent/pi-status.json` → `.render`
3. `pi-status/config.json` → `.render` (optional; the shipped file has no `render` key)
4. trusted `<cwd>/.pi/pi-status.json` → `.render` (skipped for untrusted projects)

A missing/unreadable file, malformed JSON, a non-object file or a non-object `render` section skips that layer. Merge semantics: `lines` is replaced wholesale by a later layer, `modules` merges shallowly per key (a later module definition replaces the earlier one for that name, earlier-only names are kept), `focus` merges per field. pi-status's own keys (`enabled`, `store`, `tmux`) live in the same file and are ignored by the render loader.

Line fields (all optional): `left`, `right`, `full` (module-name arrays), `sep` (item spacer, default `" "`), `sepLeft` / `sepRight` (per-side overrides), `groupSep` (spacer between different `group` values, default `" │ "`).

Module fields: `source`, `key` (`ext-status` key), `text` (`literal` text), `glyph`, `format`, `valueMap`, `color`, `estimateColor`, `prefix`, `suffix`, `breakdown`, `breakdownColor`, `cells` (`ctx.bar` width), `nullText`, `estimateMarker`, `group`, `priority`, `truncate` (`"start"` | `"end"`), `lead` (web cards: hoist this module's chip before the title).

`valueMap` maps a raw source value to its display text. A value may be a **string** (fixed) or an **array of strings** — an animation: the displayed frame is `entry[Math.floor(now / VALUE_MAP_FRAME_MS) % entry.length]` with `now = renderClock()` and `VALUE_MAP_FRAME_MS = 100`, so it is deterministic per render and advances whenever the caller re-renders at a later clock. An empty array renders empty (item dropped); a non-finite clock uses frame 0. `color.map` / thresholds still key on the raw value, not on the frame. While an array entry is actually selected by a rendered module, `renderLines` runs a 100 ms frame ticker that calls the `subscribeRenderInvalidation` listeners (so the footer shell and the card publisher repaint); the ticker stops on the first render that no longer uses one. Helper exports: `valueMapDisplay(entry, now)`, `isValueMapAnimationActive()`, and — from the host-free `pi-state-frames.ts` that holds the frame clock so consumers without the pi host module loader can use it — `piStateAnimationFrames()`, which resolves the `piState` module's `gen` valueMap frames from the global + extension config layers. Example — an animated `piState`:

```json
{ "source": "state",
  "valueMap": {
    "idle": " ",
    "gen": ["⠦", "⠧", "⠇", "⠏", "⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠤"],
    "done": " ",
    "waiting": ["⠁ ", "⠈ ", "⠐ ", "⠠ ", "⢀ ", "⡀ ", "⠄ ", "⠂ "] } }
```

**If you customise `render.modules.piState` yourself, remember to add the `waiting` key** (and `waiting` in `color.map`). `render.modules` is replaced per module by the later config layer, so a user-level `piState` block without a `waiting` entry replaces the shipped one whole — the raw value `waiting` then has no mapping and the module renders the literal string `waiting` in the default color.

Sources: `session.cwd`, `session.name`, `footer.branch`, `model.id`, `thinking`, `usage.input`, `usage.output`, `usage.cacheRead`, `usage.cacheWrite`, `usage.ch`, `usage.cost`, `ctx.percent`, `ctx.tokens`, `ctx.window`, `ctx.nums`, `ctx.bar`, `ttft`, `ttft.avg`, `prefill`, `decode`, `tps`, `tps.avg`, `task.elapsed`, `task.elapsedTotal`, `task.breakdown`, `ext-status` (matched with `key`), `state`, `literal` (uses `text`), `focus`. `ext-status` is the hook for anything an outside extension publishes (`setExternalStatus`), which is also how a session-level identity segment reaches the line: the shipped `config.json` carries an `extLead` module (`source: "ext-status"`, `key: "ext-lead"`, `lead: true`) before `title` on line 0, with no glyph/color/priority of its own — those come from whichever extension registers `ext-lead` with `registerExtStatusSource`, and nothing renders while no status is published under it. An unknown source, a missing module name or a null value without `nullText` drops that item from the line.

Formats: `tok`, `pct`, `sec0`, `sec1`, `hms`, `tps1`, `dollars3`, `int`, `raw` (default).

Color specs: a Tokyo Night palette name (`fg`, `fgDark`, `comment`, `dark5`, `blue`, `cyan`, `blue5`, `magenta`, `purple`, `orange`, `yellow`, `green`, `green1`, `red`), an `"R;G;B"` truecolor triple, `{ "map": { value: color }, "default": color }`, or `{ "thresholds": [{ "op": "gte" | "gt" | "lte" | "lt", "n": number, "color": color }], "default": color }` (first match wins, `default` otherwise). `color` defaults to the palette's `fg`.

Focus config: `{ enabled, dimUnfocused, unfocusedColor }` with defaults `false`, `false`, `"comment"`. `enabled` is true only when the config says literally `true`; `dimUnfocused` is coerced to boolean. Nothing is dimmed unless `enabled && dimUnfocused` and the resolved focus is `"unfocused"`.

Default lines (4):

```json
[
  { "left": ["cwd"], "right": ["branch"], "sepLeft": " ", "sepRight": " " },
  { "left": ["title"], "right": ["model", "thinking", "stier"], "sepLeft": " ", "sepRight": "  " },
  {
    "left": ["tokIn", "tokOut", "cacheR", "cacheW", "cacheHit", "cost"],
    "right": ["ctxLabel", "ctxBar", "ctxPct", "ctxNums"],
    "sepLeft": "  ",
    "sepRight": " ",
    "groupSep": " │ "
  },
  { "full": ["elapsed", "ttft", "ttftAvg", "tps", "tpsAvg"], "sep": "  " }
]
```

Default module names: `cwd`, `title`, `branch`, `model`, `thinking`, `stier` (service tier from `ext-status`), `tokIn`, `tokOut`, `cacheR`, `cacheW`, `cacheHit`, `cost`, `elapsed`, `ctxLabel`, `ctxBar`, `ctxPct`, `ctxNums`, `ttft`, `ttftAvg`, `tps`, `tpsAvg`. There is no built-in `state`, `focus` or `extLead` module — add one in `render.modules` if you want it on a line. The shipped `config.json` replaces the line list (line 0 reads `piState autoTitle extLead title`) and defines the modules it names, including the `extLead` lead slot described under "Extension statuses" above.

Caching: `loadRenderConfig(ctx)` caches the resolved config keyed by the layer paths plus each file's `mtimeMs:size` signature, so untouched files return the same `RenderConfig` reference. Call `resetRenderConfigCache()` (the shells do this on their reload commands) after edits that keep a file's byte size within one mtime tick.

## State model (`idle` / `gen` / `waiting` / `done`)

`state` — the store record's primary field — keeps exactly three values: `idle`, `gen`, `done`. `waiting` is a **derived** render state: the main session is not generating, but this session still has an in-flight subagent (`queued` or `running` in its own pi-subagents async run file). It is exposed as `RenderState = "idle" | "gen" | "waiting" | "done"` (the render kernel + `record.renderState`), never as `record.state`.

| effective state | glyph (`piState.valueMap`) | columns | animation | color (`color.map`) | when |
|---|---|---|---|---|---|
| `idle` | `"\ue22c "` (Nerd Font) | 2 | static | `comment` | activated, or focus-in cleared a done |
| `gen` | 11 braille frames `⠦⠧⠇⠏⠋⠙⠹⠸⠼⠴⠤` | 1 | 100 ms/frame (1.1 s) | `cyan` | `agent_start` / `before_provider_request` |
| `waiting` | 8 single-dot braille frames `⠁ ⠈ ⠐ ⠠ ⢀ ⡀ ⠄ ⠂` (each glyph + space) | 2 | 100 ms/frame (0.8 s) | `purple` | main state not `gen` **and** this session has an in-flight subagent |
| `done` | `"\uf05d "` (Nerd Font) | 2 | static | `green` | `agent_settled` (and nothing left in flight) |

Priority is a strict total order: **`gen` > `waiting` > `done` / `idle`**. A real turn always shows `gen` (even with subagents running); `waiting` only when the main state is `idle` or `done`; when the last run ends the icon returns to the main state. `waiting` is 2 columns wide like `idle` and `done`, so switching between them never shifts the line; `gen ↔ waiting` is the same 1-column change as the existing `gen ↔ done`. The shipped `waiting` color is `purple` (157;124;216): 5.13:1 on the Tokyo Night dark background and 3.08:1 on a light one — the only palette purple that clears 3:1 on both, and 64° of hue away from `cyan`.

`effectiveRecordState(record)` (host-free, `aggregate.ts`) is the reader rule every surface uses: `state === "gen"` → `gen` (defensive: a stale `renderState` can never hide a real turn); else `renderState === "waiting"` → `waiting`; else `state`. Its writer counterpart lives in the same file: `deriveRenderState(state, subagentBusy)` (`gen` wins, else busy → `waiting`, else `state`). pi-status calls that once per state change and feeds **both** consumers from one computed value — the render kernel (`setRenderState()`, i.e. the footer and the card's piState module) and the published record (`record.renderState`) — so the card body and the state dot drawn by a reader cannot diverge, and `effectiveRecordState({ state, renderState: deriveRenderState(state, busy) })` returns `deriveRenderState(state, busy)` for every input. Compatibility matrix:

| writer → reader | record | reader shows |
|---|---|---|
| new → new | `state:"done"`, `renderState:"waiting"` | `waiting` |
| new → old (an older `store.ts` / sidebar / daemon) | same | `state` (`done`) — the record is still valid, never dropped, because `state` did not change vocabulary |
| old → new | no `renderState` key | `state` (`effectiveRecordState` falls back) |
| any → any | invalid `renderState` | the field is dropped on read; the record is kept and `state` wins |

`waiting` is **not** derived for:
- **tmux window markers** (`@pi_t`) — the aggregate marker in `tmux.ts` / `formatAggregateMarker` keeps counting primary `state` only, so a waiting session counts as `done` (or `idle`) there. Adding a `tmux.waiting` glyph is a separate change.
- **RPC / pi-web sessions** — no store activation and no busy monitor, so they only ever publish `idle` / `gen` / `done`.
- sessions with `subagents.busyOnRunning: false` or `subagents.asyncRoots: []`.

## Store record

Every interactive Pi process (TUI only: `hasUI && mode === "tui"`) atomically publishes `<pid>.json` (temp file + rename, mode 0600) into `store.directory`, default `$XDG_RUNTIME_DIR/pi-status`, else `/tmp/pi-status-<uid>`. A `fs.watch` on the directory turns record changes into the process-local `pi-status:update` event (`{ directory, pid? }`), which surfaces subscribe to.

Required fields: `version: 1`, `pid`, `sessionId`, `state` (`idle` | `gen` | `done`), `updatedAt`. Optional fields are omitted when unknown:

- `renderState` — derived display state (`idle` | `gen` | `waiting` | `done`). Written by pi-status alongside `state` (`deriveRenderState(state, subagentBusy)`): `gen` while a turn runs, `waiting` while the main session is not generating but this session still has an in-flight subagent, else the primary state. **`state` never becomes `waiting`** — see "State model" for why and for the reader rule (`effectiveRecordState`). Readers must treat a missing `renderState` as "fall back to `state`"; an invalid value is dropped on read (the record itself is kept and `state` is still authoritative).

- `lastDoneAt` — the last time this process entered the DRAWN `done` state (`effectiveRecordState`): its turn finished and no subagent of this session is in flight any more. Written on that transition only: `gen`, `waiting` (a main turn that settled while subagents still run) and `idle` updates keep the previous stamp, and so do repeats of an unchanged `done` (session rename, usage capture) — a first publish seeds it with `updatedAt`. Both sidebars (the tmux sidebar and the pi-web agent list) order their cards by this field, which is why a busy card never jumps to the top and only a card that completes does.

- `tmux` — `{ serverId, windowId, paneId }` of this process's tmux pane.
- `cwd` — session working directory.
- `title` — session name (omitted when empty).
- `worktree` — `{ root, name, branch?, linked }` from `detectWorktree(cwd)`.
- `subagents` — array of `{ id, type, description, status, depth, parentAgentId?, workflowId?, startedAt, completedAt?, durationMs, tokens?, error? }`: the tracker's current window, i.e. the live rows plus the terminal rows still inside `subagents.keepCompletedMs` (default 10 s, matching pi-subagents' own TUI widget finished-job retention), sorted by `startedAt` asc and capped at 50. Both sidebars render exactly this array, so a finished run leaves the record — and both subagent sections — on its own when the window passes (the tracker re-publishes at the earliest expiry, no other event needed).
- `usage` — `{ input, output, cacheRead, cacheWrite, cost, total }`; omitted when nothing was used.
- `context` — `{ tokens, window, percent }`; omitted when the host does not report it.
- `card` — `{ width, lines, web? }`: rendered terminal footer lines plus the optional structured `renderWebCard()` model (`web`). **This key is published by `pi-panel`**, not by pi-status; see `web-card.ts` for the model shape and validator.

`publish()` writes the full record (`renderState` only when provided, so a record from an older writer keeps no such key) and preserves an existing on-disk `card` (`status.card ?? existing.card`), so a pi-status state update never drops the panel's snapshot. `publishCard(snapshot | undefined)` patches only the `card` key of this process's own record (`undefined` removes the key) and is a strict no-op — no write, no event — when the record is missing, unreadable, invalid or belongs to another pid.

Records are validated on read: malformed optional fields (`worktree`, `subagents`, `usage`, `context`, `card` — e.g. `card.width <= 0`, `card.lines` holding non-strings or an invalid `card.web` model) reject the whole record, which is then skipped (and pruned on `list()`). `publish()` and `publishCard()` are the only writers in this extension; pi-status never writes `card`.

## tmux sink

When tmux is available (`$TMUX` and `$TMUX_PANE` are set) and `tmux.enabled` is true, `TmuxStatusSink` aggregates every live record whose `tmux` location has the same tmux server and window:

- The marker is written to the window option `@pi_t` (`set-window-option @pi_t "<marker> "`), built from the window's record states: all idle → `tmux.idle`; otherwise the busy glyph with a superscript count of `gen` records and/or the done glyph with a superscript count of `done` records (idle is implicit). No records → the option is unset.
- On start the sink patches `window-status-format` / `window-status-current-format` in this window, replacing `tmux.activeGlyph` / `tmux.inactiveGlyph` with `#{@pi_t}`, and turns off `monitor-activity` / `monitor-bell`; both are restored when the sink stops with no records left.
- The sink re-syncs on every `pi-status:update` for its own store directory and skips writes when the record fingerprint and marker are unchanged.

Config keys: `tmux.{enabled, idle, busy, done, activeGlyph, inactiveGlyph}`. The legacy flat `idle` / `busy` / `done` fields and the legacy `tmuxGlyph.{activeGlyph, inactiveGlyph}` block are still normalised and readable, as are the legacy files `~/.pi/agent/pi-tmux-status.json` and `<cwd>/.pi/pi-tmux-status.json`.

## Commands

`/pi-status [reload|on|off|state idle|gen|done|status]`

- No argument or `reload` — re-read config, re-activate and re-capture the session context; notifies `pi-status: config reloaded`. Outside the TUI it warns `pi-status: reload requires the TUI`.
- `on` / `off` — activate / deactivate the extension at runtime and flip the runtime `enabled` flag; notifies `pi-status: enabled` / `pi-status: disabled`. Outside the TUI it warns `pi-status: command requires the TUI`.
- `state idle|gen|done` — force this process's published record state (`pi-status: state -> <s>`); activates first when currently inactive. A bad value warns `usage: /pi-status state idle|gen|done`. Outside the TUI it warns `pi-status: command requires the TUI`.
- `status` — prints one info notification with `active`, `mode`, `process`, `session`, `state`, `renderState` (the derived display state), `cwd`, `title`, `worktree`, `subagents`, `subagent busy`, `store`, `store records`, `tmux`, `window states` (`idle=…, gen=…, done=…` — primary states of the window's records, waiting sessions still count as their primary state), `focused (via pi-focus)` and `focus event seen`.
- Any other argument warns `usage: /pi-status [reload|on|off|state <s>|status]`.

`on`, `state` (when reactivating) and `reload` all re-capture `cwd`, `title`, `worktree`, `usage` and `context` after activation, so those record fields stay populated without a new `session_start`. A rename refreshes `record.title` immediately through the host's `session_info_changed` event (clearing the name drops the key). There is no sidebar subcommand here; the sidebar is controlled by `/pi-panel` in the `pi-panel` extension.

## Config (`pi-status.json`)

Precedence (later overrides earlier):

1. `~/.pi/agent/pi-tmux-status.json` (legacy)
2. `~/.pi/agent/pi-status.json`
3. `pi-status/config.json` next to this extension
4. `<cwd>/.pi/pi-tmux-status.json` (legacy, trusted projects only)
5. `<cwd>/.pi/pi-status.json` (trusted projects only)

```json
{
  "enabled": true,
  "store": { "directory": "" },
  "tmux": { "enabled": true },
  "render": {
    "modules": { "branch": { "source": "footer.branch", "color": "green" } }
  }
}
```

The shipped `config.json` spells out the full `tmux` block with a Nerd-Font glyph set (`idle` U+E22C, `busy` U+F110, `done` U+F05D, `activeGlyph` U+E795, `inactiveGlyph` U+F489). When a key is absent the built-in defaults in `index.ts` apply: `idle` U+E22C, `busy` U+F110, `done` U+F00C, `activeGlyph` U+E795, `inactiveGlyph` U+F489 — note the shipped file's `done` (U+F05D) differs from the code default (U+F00C), which is also the value in `config.example.json`.

- `enabled` — master switch for this extension's activation in a TUI session.
- `store.directory` — shared runtime directory; empty uses the default (`$XDG_RUNTIME_DIR/pi-status`, else `/tmp/pi-status-<uid>`).
- `tmux.*` — the tmux sink keys above.
- `subagents.asyncRoots` — temp roots scanned for `pi-subagents-*/async-subagent-runs/*/status.json` records from the `pi-subagents` plugin. Default `[os.tmpdir()]` (the platform temp dir — `/tmp` on Linux, `/var/folders/…` on macOS; do not hardcode `/tmp`). **These temp scopes are machine-wide**: status files from other pi sessions of the same user live there too, so the file source filters every record by the current session's session file (`status.json.sessionId` must equal `ctx.sessionManager.getSessionFile()`), and is **fail-closed**: when the session file is unknown it emits nothing. Set `[]` to disable the file source entirely (fleet RPC and tool-event sources keep working); set specific directories to narrow the scan.
- Subagent source notes: the plugin already scopes its fleet RPC to the current session, so the fleet source applies no extra session filter. Fleet keys are opaque counters (`fleet-N`), not run ids, so a fleet row can appear alongside the file/tool row of the same run; the two are not merged (accepted limitation). When the plugin truncates the fleet (>16 active children) the source suppresses synthetic "stopped" records for keys missing from the bounded window.
- `subagents.busyOnRunning` — default `true`. While this session has a subagent in flight, the effective state is `waiting` (never `gen`): the render kernel state, the record's `renderState`, the pi-panel tmux sidebar header and the pi-panel web card all show that this session is waiting on its subagents even when the main session is `idle` or `done`. A real turn (`gen`) always outranks it. Read from the same `async-subagent-runs/*/status.json` files as the sidebar tracker, but judged independently (see "Subagent waiting" in Notes); `asyncRoots: []` disables it together with the file source. Set `false` to keep every surface on the main session state only (no `waiting` is ever derived).
- `subagents.busyPollMs` — default `1000`: poll interval of the subagent busy scan. Status files are cached by mtime + size, so a poll only parses the files that changed; files untouched for `busyStaleMs` are skipped unread. Tracker changes (a subagent event) and `agent_settled` also trigger an immediate scan, so the icon normally flips without waiting for the poll.
- `subagents.busyExitDelayMs` — default `1200` (`>= 0`, `0` disables): exit linger. Once busy, the flag stays busy for this long after the last in-flight run was observed before flipping back, so a sequential workflow (next run starts a few hundred ms after the previous one ends) or one unreadable poll never flickers the icon back to `done`. Entering is never delayed.
- `subagents.busyStaleMs` — default `900000` (15 min): a run whose status file has not been updated for longer stops counting as busy, so an abandoned run (killed runner, wiped temp dir, workflow host pid that outlived the run) can never pin the icon to busy.
- `subagents.keepCompletedMs` — default `10000` (10 s, `>= 0`; `0` drops a finished row at once): how long a FINISHED subagent row stays in the published `subagents` record that both sidebars (pi-panel tmux sidebar and pi-panel pi-web) render. The default equals the finished-job retention of the pi-subagents TUI widget (`completionRetentionMs = 10 s` in its `async-job-tracker`), so the sidebar's subagent section shows the same set as the pi TUI `Async agents` widget: running/queued rows plus the runs that were just finished. With the old 10-minute window the sidebar listed every run of the last ten minutes (`Subagents · 8 · 2 running`) while the TUI showed only the two rows still in the widget. A larger value keeps finished rows visible for longer, at the cost of being out of sync with the TUI. Expiry is driven by a single timer in the tracker: it prunes the expired terminal records and notifies, which makes pi-status republish the record, so an idle session never keeps a stale finished row on disk. Only terminal statuses expire — `queued`, `running` and `steered` are never dropped by age, and the `waiting` state is unaffected (see `subagents.busyOnRunning`).
- `render.{lines,modules,focus}` — the render config read by the render library (see "Render configuration"); the shipped `config.json` has no `render` key.

Footer line overrides (`lines` only) live in `~/.pi/agent/pi-statusline.json`; the sidebar lives in `~/.pi/agent/pi-panel.json`. See `config.example.json` for the annotated template.

## Notes

- Only interactive TUI sessions activate (`hasUI && mode === "tui"`). In-process subagent child sessions (`hasUI=false`, `mode="print"`) are ignored: they never publish, never remove the parent's record and never mirror render state into the shared kernel. RPC sessions (`mode="rpc"`, no TUI footer) do not publish to the store either, but they mirror their kernel render state (`idle` on `session_start`, `gen` on `agent_start`, `done` on `agent_settled`, `idle` on `session_shutdown`) so the pi-web statusline publisher renders the same state.
- Publication flow: `session_start` activates, opens the store and publishes; `agent_start`/`before_provider_request` sets the record state to `gen`; `agent_settled` sets it to `done`; any strong focus evidence from `pi-focus` (focus-in, see pi-focus) returns `done` to `idle`; every such change also mirrors into the render kernel via `setRenderState` (reset to `idle` on deactivation) and publishes `renderState` = the derived state. A subagent-busy flip publishes immediately too (`setSubagentBusy` → `publishState`), so the store record follows the icon. `message_end` recomputes `usage`/`context` and schedules a publish debounced by 200 ms, as do subagent tracker changes. `session_shutdown` removes the record and stops the tmux sink.
- The tmux sink returns to its unpatched state when the last record of the window disappears; `@pi_t` is unset at that point.
- **Subagent waiting** (`subagent-busy.ts`): while THIS session has a subagent in flight the effective state is `waiting`. Source: the pi-subagents `AsyncStatus` files (`<tmp>/pi-subagents-<scope>/async-subagent-runs/<runId>/status.json`) — the same files the sidebar tracker reads, but classified here instead of from the tracker's records, because the tracker maps run states into a display vocabulary (an unmapped state such as `partial` falls back to `running`) while the icon must only count real work. A run counts only when `state` is `queued` or `running` (complete/failed/partial/paused/stopped/rejected never do), `sessionId` equals this session's session file (fail-closed: no session file → nothing counts, other sessions' runs are ignored), `lastUpdate` (else `lastActivityAt`, else `startedAt`) is within `busyStaleMs`, the status file itself was touched within `busyStaleMs`, and a recorded `pid` is still alive (`process.kill(pid, 0)`). Missing roots, missing run dirs, corrupt or half-written status files are simply "no run". The scan runs every `busyPollMs` (never on render) and is also triggered by tracker changes and by `agent_settled` (which re-scans **before** publishing `done`, so a finished child settles straight to `done` with no transient waiting frame); the exit edge lingers for `busyExitDelayMs` so sequential runs do not flicker. A flip re-notifies `subscribeRenderInvalidation` through `setRenderState`, publishes the record, and the icon returns to the main session state (usually `done`, or `idle` when focus already cleared it) as soon as the last run ends. With no subagents and no status source the behavior is unchanged.
- Focus comes only from the standalone `pi-focus` extension over the `pi-focus:change` event (`{ focused }`), which pi-status converts with `setRenderFocus()`.
- Inside tmux, add `set -g focus-events on` if you rely on focus state.
- Run `/pi-status reload` after config edits, or `/reload` after code edits.
