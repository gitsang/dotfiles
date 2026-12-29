# pi-statusline

Thin footer shell over the `pi-status` render library. This extension owns only the footer surface: it installs `ctx.ui.setFooter`, forwards the pi lifecycle and `pi-focus` events to the render kernel, and accepts an optional lines-only shell config. All rendering — modules, palette, formatters, timing state, focus dimming — lives in `../pi-status/render.ts`; there is no render event-bus service and no sidebar code here.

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

Imports are strictly one-way: `pi-statusline` imports from `../pi-status/render.ts`; `pi-status` never imports `pi-statusline`.

## What it does

- `session_start` → `resetTiming()`, load the shell `lines` (`resolveShellLines` over the three layers), and install the footer with `ctx.ui.setFooter(...)` only when the shell is enabled and `ctx.mode === "tui"` (never in print/headless sessions).
- The installed footer object is `{ dispose(), invalidate(), render(width) }`:
  - `render(width)` returns `renderLines(ctx, width, shellLines ? { lines: shellLines } : undefined)` — the shell config's `lines` is a per-call override, everything else comes from pi-status's `render` config (line styling, `modules`, `focus`).
  - It does **not** use pi's `footerData` at all: `footer.branch` and the `ext-status` modules are served by the pi-status render kernel (`readGitBranch`, `setExternalStatus`).
  - `dispose()` unsubscribes both the footer-data branch hook and the render-invalidation listener; a stale footer's `dispose()` never clears a newer footer's re-render callback.
- Lifecycle events are forwarded 1:1 into the render kernel: `agent_start` → `beginTurn()`, `agent_settled` → `finishTurn()`, `before_provider_request` → `noteRequestStart()`, `message_start` → `noteMessageStart()`, `message_update` → `noteMessageUpdate(event)`, `message_end` → `noteMessageEnd(event)`, `thinking_level_select` → `noteThinkingLevel()`; `model_select` simply requests a re-render.
- `pi-focus:change` (`{ focused: boolean }`) is only tracked for the `/pi-statusline focus` message — the kernel focus state (`setRenderFocus`) and the state/timing feed are owned by pi-status. pi-statusline never owns DEC 1004 itself — the standalone `pi-focus` extension is the sole focus source.
- Re-rendering: the footer subscribes `subscribeRenderInvalidation(...)` and calls `tui.requestRender()` — that fires on pi-status kernel changes (state, focus, timing tickers, `setExternalStatus`, the git-branch watcher). `model_select` also requests a render (the model source reads `ctx.model` at render time); session lifecycle events are pi-status's business, not the shell's.
- `session_shutdown` → `resetTiming()` and drops the cached re-render callback.

Timing/tps/task-elapsed state and focus state are module state inside pi-status's `render.ts` (see its README); `resetTiming()` clears timing history but leaves render state and focus alone.

## Commands

- `/pi-statusline` (no argument) — toggle the footer. Turning it on (TUI only) reloads the shell lines and re-installs the footer, notifying `statusline enabled`; turning it off calls `ctx.ui.setFooter(undefined)` to restore the default footer and notifies `statusline disabled (default footer restored)`. Outside the TUI (`ctx.mode !== "tui"`) the toggle always lands in that disable branch — no footer is ever installed there.
- `/pi-statusline reload` — `resetRenderConfigCache()`, re-read the shell lines, re-install the footer when enabled in the TUI, notify `pi-statusline config reloaded`, and request a re-render. This also picks up edits to pi-status's own `render` section.
- `/pi-statusline focus` — print the focus state: `statusline focus: <focused|unfocused> | via pi-focus (<event seen|waiting for event|disabled>)`, plus ` | tmux: needs 'set -g focus-events on'` when `$TMUX` is set. `<state>` is `focused` when focus tracking is disabled or the state is focused; the parenthesised tracking text is `disabled` when `focus.enabled` is false, else `event seen` or `waiting for event`.
- `/pi-statusline:reset` — `resetTiming()` and notify `statusline timing history reset`; clears TTFT/TPS/prefill/decode/task-elapsed history.

## Config

The shell config is lines-only:

```json
{
  "lines": [
    { "left": ["cwd"], "right": ["branch"], "sepLeft": " ", "sepRight": " " },
    { "full": ["elapsed", "ttft", "tps"], "sep": "  " }
  ]
}
```

Layers (later wins):

1. `~/.pi/agent/pi-statusline.json`
2. `pi-statusline/config.json` next to this extension (ships `{}`)
3. `<cwd>/.pi/pi-statusline.json` (trusted projects only)

Only `lines` is read. A later layer with an array `lines` replaces the earlier one wholesale; non-object layers and non-array `lines` are ignored. When no layer supplies `lines`, pi-status's `render.lines` (or its built-in defaults) apply, so the footer stays identical to a plain `renderLines()` call for the same session.

`modules` and `focus` are **not** read here — a shell config that carries them is ignored for those keys; they live under `render` in `~/.pi/agent/pi-status.json` (pi-status's config). Line shape: `{ left?, right?, full?, sep?, sepLeft?, sepRight?, groupSep? }` — module names come from pi-status's `render.modules` (`cwd`, `title`, `branch`, `model`, `thinking`, `stier`, `tokIn`, `tokOut`, `cacheR`, `cacheW`, `cacheHit`, `cost`, `elapsed`, `ctxLabel`, `ctxBar`, `ctxPct`, `ctxNums`, `ttft`, `ttftAvg`, `tps`, `tpsAvg`, plus any module you define there).

Run `/pi-statusline reload` after edits. See `config.example.json` for the annotated template.
