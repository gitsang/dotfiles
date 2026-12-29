# v6 — pi-status becomes the render library; pi-statusline & pi-panel are surfaces

**No backward compatibility needed** (single user). Break old config files/keys freely.

Target architecture:

```
pi-status  (library + data layer; NO window placement, NO ctx.ui.setFooter/setStatus)
  - config: lines + modules + focus   (the ONLY place modules live)
  - renderLines(ctx, footerData, width, opts?) -> string[]   (pure render of the config)
  - session signals: state/usage/context/worktree/subagents + timing (ttft/tps/task)
  - store: <pid>.json (records + published card snapshot `card`)
        ▲ import                    ▲ import
  pi-statusline (thin footer shell)   pi-panel (new extension: sidebar now, kanban later)
  - ctx.ui.setFooter(renderLines)     - sidebar-cli/ensure-all/close-all/reload-all/pane.ts (moved)
  - /pi-statusline cmd (reload/focus)    - agent side: calls renderLines -> publishes `card` into store
  - config: lines only (optional)     - viewer side: reads store, draws frames/layout/click/collapse
                                       - command: /pi-panel [enable|disable|reload|toggle]
                                       - config: panel layout + optional lines
```

Rules: erasable TypeScript only, explicit `.ts` value imports, `import type` for types, tabs,
double quotes, semicolons, node builtins only (+ `@earendil-works/pi-tui` allowed in
pi-status/pi-statusline; pi-panel computes cell widths itself — it already has wcwidth
helpers in sidebar.ts). Tests `node:test` + `node:assert/strict`, NEVER invoke the real tmux
binary (inject fake runners; tests must pass with TMUX/TMUX_PANE unset).

Paths: `PS=~/.pi/agent/extensions/pi-status`, `SL=~/.pi/agent/extensions/pi-statusline`,
`PP=~/.pi/agent/extensions/pi-panel` (new directory; you may `mkdir -p` it).

---

## F1 — `render-lib` (owns `PS/render.ts` (new), `PS/render.test.ts` (new), `PS/config-render.ts` (new), `PS/config-render.test.ts` (new), and may read `SL/index.ts` as source material)

Move the rendering kernel of `SL/index.ts` into `pi-status` as a importable library.

- `PS/render.ts` exports:
  - `export interface RenderOptions { lines?: LineConfig[]; focus?: "focused" | "unfocused"; }`
  - `export function renderLines(ctx: ExtensionContext, footerData: FooterDataLike | undefined, width: number, opts?: RenderOptions): string[]`
    — the old `renderFooter` body, but: takes the **config from the pi-status render config**
    (`loadRenderConfig(ctx)` inside, cached per (cwd, config files mtime)? simplest: load each
    call is too slow — cache by ctx.cwd + a `resetRenderConfigCache()` export used by reload),
    `opts.lines` overrides `cfg.lines`, `opts.focus` overrides focus state (default:
    pi-focus event state, same as today).
  - Keep the whole source registry/data (cwd, model, usage, ctx.*, ttft/tps/prefill/decode,
    task.elapsed/elapsedTotal, thinking, branch, title, ext-status, literal, …) and the
    module/line renderer (priority, glyph, format, color map/thresholds, truncate,
    valueMap, prefix/suffix, groupSep, break down etc.) behavior **identical** to today's
    pi-statusline output.
  - The `pi-status` "state" source: replace the old `ext-status` key `"pi-status"` with a
    built-in source `"state"` that reads from pi-status's own per-process state (no
    `ctx.ui.setStatus`). Keep `ext-status` reading `footerData.getExtensionStatuses()` for
    other keys.
  - Timing state (ttft/tps/task elapsed/history) moves here too, as module-level state with
    exported lifecycle hooks the pi-status extension calls:
    `export function beginTurn()`, `finishTurn()`, `noteRequestStart()`, `noteMessageStart()`,
    `noteMessageUpdate()`, `noteMessageEnd(event)`, `noteThinkingLevel()`, `resetTiming()`,
    `currentTaskTiming()` — whatever subset the kernel needs (mirror today's index.ts
    handlers 1:1).
  - Export `export function resetRenderConfigCache(): void`, and
    `export function loadRenderConfig(ctx: ExtensionContext): RenderConfig` (resolved config
    with `lines`, `modules`, `focus`).
- `PS/config-render.ts`: config loading for the render kernel:
  - Layers (later overrides earlier, deep-merged `mergeRaw` semantics like today):
    1. built-in defaults (`DEFAULT_RAW` from the old statusline: default 4-line footer + modules)
    2. `~/.pi/agent/pi-status.json` → `render` section, i.e. `{ "render": { "lines": [...], "modules": {...}, "focus": {...} } }`
    3. `PS/config.json` → `render` section (pi-status ships the default module set there? keep
       DEFAULTS in code; `PS/config.json`'s `render` is optional)
    4. trusted project `<cwd>/.pi/pi-status.json` → `render`
    5. component overrides: callers use `opts.lines` (not here).
  - NOTE: pi-status's existing config (`tmux`, `statusline`, `enabled`, `store`) stays in
    `PS/index.ts` for now (it moves to pi-panel in F3 — keep a compatible merge there).
    `pi-status.json` therefore may contain both the existing keys and `render`.
- Tests: port the old statusline config tests (layering, defaults, invalid values) and add
  golden render tests for `renderLines` (small fake ctx/footerData) covering: default config
  4 lines non-empty; `opts.lines` override wins; `opts.focus: "unfocused"` dims when
  `focus.dimUnfocused`; built-in `state` source returns pi-status state (set via exported
  setter or via the lifecycle hooks — export `setRenderState(state: "idle"|"gen"|"done")`).

## F2 — `statusline-shell` (owns `SL/index.ts`, `SL/index.test.ts`, `SL/config.json`, `SL/config.example.json`)

Rewrite `pi-statusline` as a thin footer shell.

- Delete the render kernel, the `pi-statusline:render` event service, all `modules` config
  handling, sidebar config (`pi-statusline-sidebar.json`), and the timing/usage source code
  (now in pi-status).
- `SL/index.ts`:
  - `import { renderLines, resetRenderConfigCache, ...lifecycle... } from "../pi-status/render.ts"`.
  - `pi.on("session_start")`: load the shell config (global `~/.pi/agent/pi-statusline.json`,
    project `.pi/pi-statusline.json`, trusted only) — only `{ "lines": [...] }` is
    recognized; if absent, `opts.lines` undefined → pi-status defaults. Then
    `ctx.ui.setFooter((tui, _theme, footerData) => ({ render: (w) => renderLines(ctx, footerData, w, { lines }), ... }))`
    in `ctx.mode === "tui"` only (same as today).
  - Forward the pi session lifecycle events the render kernel needs to the pi-status
    exported lifecycle functions (`before_provider_request`, `message_start/update/end`,
    `agent_start`, `agent_settled`, `thinking_level_select`, etc.).
  - Subscribe `pi-focus:change` (consumer stays same) and forward focus into renderOptions or
    a `setRenderFocus(focused)` export from pi-status/render.ts.
  - Keep `/pi-statusline [reload|focus]` (toggle footer on/off, reload shell config, show focus
    state). `reload` also calls `resetRenderConfigCache()`.
- `SL/config.json` / `config.example.json`: only `{ "lines": [...] }` shape (examples: omit
  `lines` entirely = use pi-status defaults; or a lines-only override). Remove modules.
- Tests: stub the pi host via `module.registerHooks` as before; cover: footer installed only
  in tui; `lines` from shell config reach `renderLines` (assert via a fake ctx whose
  `sessionManager`/`model` give a deterministic line — or assert the footer's rendered output
  contains a marker from the config, e.g. `{ "source": "literal", "text": "SHELL-OK" }`);
  no `lines` → default (non-empty, matches pi-status default render for the same fake ctx);
  `/pi-statusline reload` clears cache and re-renders; no `pi-statusline:render` handler is
  registered anymore; no modules config accepted (a config with `modules` is ignored).

## F3 — `panel` (new extension `~/.pi/agent/extensions/pi-panel`: owns `PP/index.ts`, `PP/pane.ts`, `PP/sidebar.ts`, `PP/sidebar-cli.ts`, `PP/config.json`, `PP/config.example.json`, `PP/index.test.ts`, `PP/pane.test.ts`, `PP/sidebar.test.ts`, `PP/sidebar-cli.test.ts`; and REDUCES `PS/*` — see the removals)

Create the `pi-panel` extension by moving the panel code out of pi-status.

- Move these files from `PS/` to `PP/` **body unchanged** except imports/paths: `sidebar.ts`,
  `sidebar-cli.ts`, `pane.ts`, and their tests. Fix imports (`store.ts`, `worktree.ts`,
  `aggregate.ts` etc. now live in `PS/`): import them via relative path
  `../pi-status/store.ts` etc. (both dirs are siblings under `~/.pi/agent/extensions/`).
  pi-panel imports pi-status (allowed: `pi-panel → pi-status`), never the reverse.
- `PP/index.ts` (new): the panel extension:
  - config layers: defaults → `~/.pi/agent/pi-panel.json` → `PP/config.json` →
    trusted `<cwd>/.pi/pi-panel.json`. Shape:
    ```json
    {
      "enabled": true,
      "store": {},              // same meaning as before (empty = default store dir)
      "sidebar": {
        "enabled": true,
        "width": 34,
        "allSessions": true,
        "exitWhenEmptySeconds": 600
      }
    }
    ```
  - registers command `pi-panel` with args `[enable|disable|reload|toggle]` (replaces
    `/pi-status:sidebar`; same semantics: enable = start ensure-all, disable = close-all +
    enabled false, reload = close-all + ensure-all, toggle = closeAll if hasAnyPane else
    enable; no arg = state line + usage; case-insensitive; argument completions). Outside
    TUI → warning + no-op.
  - on `session_start` (TUI only): if sidebar enabled → `ensureAll()` (daemon via
    `tmux run-shell -b`, all windows, `--all-sessions` per config). Deactivate never kills panes.
  - the panel publisher: every state change + 1 s timer, call
    `renderLines(ctx, footerData?, width = width-4, {})` from `../pi-status/render.ts` and
    publish the string array into the store record field `card: string[]` (replace the old
    `statusline: {width, lines}` field; in `PS/store.ts` rename `statusline` →
    `card: { width: number; lines: string[] }` if you need a shape — keep `{ width, lines }`
    but rename the key to `card`). Use the store's existing `publishCard` (rename of
    `publishStatusline`), preserving-on-publish behavior stays (F3 also adjusts `PS/store.ts`
    and `PS/index.ts` — see below).
  - `footerData`: the panel publisher has no footer data; pass `undefined` to `renderLines`.
  - pi-status must NOT publish card/statusline anymore, must NOT register `pi-status:sidebar`
    or read `tmux.sidebar` config, must NOT build/own `TmuxSidebar`/`StatuslineStatusSink`.
- `PS/index.ts` (reduce to the data/library extension):
  - remove: sidebar setup (`TmuxSidebar`, `ensureSidebar*`, `sidebar` state), the
    `pi-status:sidebar` command, statusline render pumping (`requestStatuslineRender`,
    `STATUSLINE_*` constants, `publishStatuslineSnapshot`, `card` publishing),
    `StatuslineStatusSink` + `cfg.statusline` (the `ctx.ui.setStatus("pi-status")` bridge is
    gone — replace with the built-in `state` source in render.ts), timing/lifecycle handlers
    that moved to render.ts, and config sections `tmux.sidebar` / `statusline` (keep `tmux`
    sink? **Yes**: the tmux `@pi_t` window-status sink stays in pi-status for now? — NO:
    move the `tmux.ts` sink also to pi-panel is out of scope; KEEP the tmux sink in
    pi-status as-is, with its `tmux` config block, but drop `tmux.sidebar`).
  - keep: state publishing (record fields state/tmux/cwd/title/worktree/subagents/usage/
    context), focus→done/idle logic, `/pi-status [reload|on|off|state <s>|status]`,
    `store`, `cfg.enabled`, and config layers for its own keys.
  - `PS/store.ts`: rename `statusline` → `card` (`StatuslineSnapshot` → `CardSnapshot`
    type name may stay or rename; keep the same validation), rename `publishStatusline` →
    `publishCard`, `PublishedStatus.statusline` → `card`; keep preserve-on-publish.
  - delete moved files from `PS/`: `sidebar.ts`, `sidebar-cli.ts`, `pane.ts` (+ their tests).
  - delete `PS/statusline.ts` + `statusline.test.ts` (StatuslineStatusSink gone).
- `PS/index.test.ts`: drop tests for removed features; keep/adapt the rest; add a test that
  pi-status no longer registers any sidebar/render/card publishing (e.g. no
  `pi-status:sidebar` command, no `pi-statusline:render` request emits, record never gets
  `card` from pi-status).
- Tests in PP: port the moved sidebar/pane/cli tests (fix imports to `../pi-status/...`),
  add PP index tests (config layering incl. sidebar block; command `pi-panel`
  enable/disable/reload/toggle + no-arg state + non-TUI warning; session_start triggers
  ensureAll when enabled; card publishing writes `card` into the store record; 1 s timer
  dedupe). All with fake runners / TMUX unset — never invoke real tmux.
- Gate: `cd $PS && env -u TMUX -u TMUX_PANE node --test`, same in `$SL` and `$PP`.

## F4 — `docs` (owns `PS/README.md`, `PS/README.zh-cn.md`, `SL/README.md`, `SL/README.zh-cn.md`, `PP/README.md`, `PP/README.zh-cn.md`)

Write/refresh the three README pairs (en + zh) to describe the v6 architecture:
- pi-status = library + data (config `render.lines / render.modules / render.focus` in
  `~/.pi/agent/pi-status.json`, exported `renderLines`, built-in `state` source, store).
  Remove the old sidebar/statusline-command/tmux.sidebar docs from it.
- pi-statusline = thin footer shell, config has only `lines` (optional; defaults come from
  pi-status), `/pi-statusline reload|focus|on/off`.
- pi-panel = panel extension: sidebar (all windows via ensure-all daemon; `close-all` /
  `reload-all`), click jump / collapse, `/pi-panel [enable|disable|reload|toggle]`,
  config `~/.pi/agent/pi-panel.json` with `sidebar.{enabled,width,allSessions,exitWhenEmptySeconds}`
  and optional `lines` override if implemented (if not implemented, do not document it).
- A short architecture diagram (text) showing the one-way imports.
