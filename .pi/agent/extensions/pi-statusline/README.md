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

- `session_start` → `resetTiming()`, load the shell `lines` (`resolveShellLines` over the three layers), and — when the shell is enabled — install the footer with `ctx.ui.setFooter(...)` only in `ctx.mode === "tui"` (never in print/headless sessions) and start the pi-web statusline publisher in `tui` and `rpc` modes (see [pi-web plugin](#pi-web-plugin)).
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

- `/pi-statusline` (no argument) — toggle the statusline. In `tui`/`rpc` modes, turning it on reloads the shell lines, re-installs the footer only in the TUI, (re)starts the pi-web statusline publisher, and notifies `statusline enabled`; turning it off calls `ctx.ui.setFooter(undefined)` to restore the default footer, stops the publisher (removing its published record), and notifies `statusline disabled (default footer restored)`. In `rpc` mode no TUI footer is ever installed, but the toggle still controls the pi-web publisher. In other modes (`print`, etc.) the toggle always lands in the disable branch — no footer is installed and nothing is published.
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

## pi-web plugin

`pi-statusline/pi-web/` is a pi-web plugin (`plugin.json` name `pi-statusline.footer`) with a server facet (`server.ts`) and a web facet (`web.tsx` → `web.js`):

- **Publisher** (this extension): in `tui` and `rpc` modes it renders the shell lines as a structured `WebCard` (using the web-only `lines` override from `pi-web/config.json` when present), strips the animated `state` frame, and writes one record per live process into the `<pi-status runtime>/statusline` sub-store (overridable with `PI_STATUSLINE_WEB_STORE_DIR`). tmux sidebar / pi-panel records in the parent store are not touched. The record dedupe key includes session id, session title, render state and card, so a title change republishes. The record carries `renderState` (from `getRenderState()`: `idle` | `gen` | `waiting` | `done`) next to the primary `state`; because `state` must stay an `idle`|`gen`|`done` literal (older readers reject anything else and delete the record), a `waiting` render state publishes `state: "idle"` as a placeholder and the accurate value in `renderState`. The footer itself does not draw the state (the `source: "state"` item is stripped from the web card), so this is a passthrough for future surfaces. Publishing starts on `session_start` and stops (removing the record) on `session_shutdown`, on the `/pi-statusline` toggle off, and on process exit.
- **Server facet**: registers the `statusline` stream (`?sessionId=<id>&pid=<pid>`) which watches that sub-store and sends `{ sessionId, pid, state, renderState, updatedAt, web: WebCard | null }` (`renderState` falls back to `state` for records written by an older pi-statusline, and is `null` when there is no matching record). Dead pids and records without a valid `card.web` are ignored; when both `sessionId` and `pid` are supplied the record must match both (so a reused pid never leaks another session's card). A missing match yields `web: null`.
- **Web facet**: registers the `composer.status` slot to render the line below the pi-web composer. With no live statusline (history/offline/loading, or `web: null`) it falls back to the host composer hint (`host.composer.hint`).
- `/pi-statusline` toggle controls the publisher: off removes the record, on republishes it.
- **Plugin config**: `pi-web/config.json` (`.pi/agent/extensions/pi-statusline/pi-web/config.json`, overridable with `PI_STATUSLINE_WEB_CONFIG`) uses the existing lines-only shell config shape `{ "lines": LineConfig[] }`. Effective web rows = plugin `lines` ?? shell `lines` ?? pi-status `render.lines`; it is web-only, so the TUI footer still uses the shell `lines` unchanged. Read on `session_start` and `/pi-statusline reload` (missing/invalid file falls back). See `pi-web/README.md`.

The browser bundle `pi-web/web.js` is built from `web.tsx`; rebuild it after editing the web facet with:

```bash
node <pi-web>/scripts/build-plugin-web.mjs <pi-statusline>/pi-web
```

See `pi-web/README.md` for the plugin file layout and stream contract.
