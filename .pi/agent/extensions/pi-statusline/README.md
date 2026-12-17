# pi-statusline

Config-driven status line / footer for pi.

Renders dense session info (title, cwd, git branch, model, thinking, service tier, token/cost usage, context bar, task elapsed time, TTFT, TPS, focus, and other extensions' `ext-status` values) into a multi-line footer.

## Usage

- `/statusline` — toggle footer on/off.
- `/statusline reload` — reload config after edits.
- `/statusline focus` — show focus state and pi-focus event status.
- `/statusline-reset` — clear TTFT/TPS/prefill/decode/task-elapsed history.

## Configuration

Precedence (later overrides earlier):
1. `~/.pi/agent/pi-statusline.json`
2. `config.json` next to this extension
3. `<cwd>/.pi/pi-statusline.json` (trusted projects only)
4. `~/.pi/agent/pi-statusline-sidebar.json` (sidebar cards only)
5. `<cwd>/.pi/pi-statusline-sidebar.json` (trusted projects only, sidebar cards only)

Configs deep-merge over built-in defaults. Define `lines` and `modules`; modules use sources such as `session.cwd`, `model`, `thinking`, `usage.*`, `ctx.*`, `task.elapsed`, `task.elapsedTotal`, `ttft`, `tps`, `prefill`, `decode`, `focus`, `ext-status`, and `literal`. See `config.example.json` for the full template.

Adding `"breakdown": true` to an elapsed module appends session totals as `100s(25s/33s)` — prefill (request start → first token) / decode (first token → message end). Both windows exclude tool execution, so the pair adds up to response time, not `task.elapsedTotal`. `breakdownColor` (default `comment`) colors the parentheses.

All spacing and grouping lives in `lines` — there is no global separator config. Each line accepts `sep` (spacer between same-group items), `sepLeft` / `sepRight` (per-side overrides), and `groupSep` (spacer between module groups, default `" │ "`).

Each module optionally carries a `priority` number (default 50): when a line overflows, modules with priority < 90 are dropped lowest-first. Modules with `truncate: "end"` are ellipsized instead of dropped.

tmux users: add `set -g focus-events on` for focus module updates.

Layers 4 and 5 are sidebar-only overrides: they only affect renders with `variant: "sidebar"` (the pi-status sidebar cards), are deep-merged on top of the statusline config, and are read fresh on every sidebar render. With neither sidebar file present the cards match this extension's footer exactly. An edit to a sidebar override file therefore shows up on the next sidebar refresh with no `/statusline reload`; the terminal footer still needs `/statusline reload`. Both files are optional user files and are not listed in `config.example.json`.

## Sidebar cards (pi-status)

Each card in the pi-status sidebar shows the same footer this extension renders in that agent's session (same config layers, module and style system, line count), clipped or padded by the card renderer to the card content width.

- Sidebar renders run with focus forced to `"focused"`, so `focus.enabled` / `focus.dimUnfocused` never dim a card: the sidebar marks the focused card with its own gray background.
- The cards request the sidebar's `tmux.sidebar.width` minus 4 columns (minimum 8). The render service floors every request to 20 columns, so with very narrow sidebars the extra columns are clipped at the card edge with `…`.
- pi-status requests a render on activation, after every state publish, and once every 1000 ms; it waits 500 ms for the reply and does not republish unchanged lines.
- `lines` is exactly what the footer renderer returns — same line count, truecolor ANSI included; the sidebar strips ANSI when its own color mode is off.
- When this extension is not loaded, no footer context has been captured (headless/print session or before the footer was installed), the render fails, or the reply has no lines, the sidebar shows its fallback two-line card layout instead.

## Cross-extension render protocol

Sibling extensions in the same pi process can ask this extension to render a footer over the `pi.events` bus.

- Request channel: `pi-statusline:render` with `{ requestId: string, width: number, variant?: "statusline" | "sidebar" }`.
- Reply channel: `pi-statusline:render:reply:<requestId>` with `{ lines: string[] }` or `{ error: string }`. The reply is emitted synchronously inside the request handler, once per accepted request.
- Requests are ignored entirely (no reply) when the payload is not a plain object (null, array, primitive), `requestId` is missing or not a non-empty string, or `variant` is present and is neither `"statusline"` nor `"sidebar"`.
- A missing, non-numeric or non-finite `width` replies `{ error: "invalid width" }`. A valid width is clamped with `Math.max(20, Math.floor(width))` (`20.9` → 20, `5` → 20).
- Before any footer context has been captured (headless or print session, or before the footer was installed) the reply is `{ lines: [] }`.
- `variant: "sidebar"` renders the sidebar config (layers 1–5 above) in `"focused"` mode; an omitted `variant` or `"statusline"` renders the active statusline config in `"auto"` mode (`!focus.enabled || focused ? "focused" : "unfocused"`).
- `lines` is exactly what the footer renderer returns: same line count, truecolor ANSI included. If rendering throws, the reply is `{ error: <message> }`.
- The listener is registered when the extension loads, removed on `session_shutdown`, and re-registered on `session_start` (idempotent — a new registration replaces the old one, so no listener leaks).

Exported helpers for other extensions: `RENDER_REQUEST_CHANNEL`, `renderReplyChannel(requestId)`, `SIDEBAR_CONFIG_NAME`, `resolveConfigFromLayers(base, layers)`, `resolveSidebarConfig(base, layers)`, and `renderFooter(ctx, footerData, width, cfg?, focus?)` with `focus` defaulting to `"auto"`.

