# pi-statusline.footer — pi-web plugin

pi-web plugin shipped inside the pi-statusline extension. It renders the
pi-statusline "footer" as a compact native line below the pi-web composer via
the `composer.status` slot, sharing the same `WebCard` render model as the TUI
footer and the pi-panel sidebar. No new daemon, socket, or runtime descriptor is
introduced.

## Manifest

`plugin.json`

```json
{
  "name": "pi-statusline.footer",
  "version": "0.1.0",
  "title": "Status line",
  "description": "pi-statusline status line below the pi-web composer",
  "default": "on",
  "requires": [],
  "piWeb": { "api": "^1", "server": "server.ts", "web": "web.js" }
}
```

Discovered by the pi-web daemon at
`<agentDir>/extensions/*/pi-web/plugin.json`.

## Publisher (extension side)

`../index.ts` (with helpers in `../web-snapshot.ts`) publishes a record per
live process while the shell is enabled and `ctx.mode` is `tui` or `rpc`:

- Snapshot: `renderWebCard(ctx, { lines })` with the effective web rows (see
  [Plugin config](#plugin-config)) → `sanitizeStatuslineWebCard()`
  (drops the animated `state` frame, removes lines that become empty) →
  `statusline.publish({ sessionId, state, cwd, title, card: { width: 1, lines: [],
  web } })`.
- Store: a `StatusStore` in `<pi-status-runtime-dir>/statusline`
  (`statuslineWebStoreDirectory()`; override with `PI_STATUSLINE_WEB_STORE_DIR`).
  Keeping it in a sub-store means tmux sidebar / pi-panel agent records in the
  parent store are untouched.
- Cadence: immediate publish on `session_start`, on every render-invalidation
  event subscribed through `subscribeRenderInvalidation`, on `model_select`,
  on `/pi-statusline:reset`, and every 1000 ms. The dedupe key covers
  `{ sessionId, title, state, card }` so a session rename republishes.
- Teardown: `session_shutdown`, `/pi-statusline` toggle off, and process
  `exit` stop the timer/subscription and remove the record.

## Server facet (`server.ts`)

Trusted Node facet loaded by the pi-web daemon (Node native type stripping,
erasable TypeScript only, no external dependencies). It:

- opens `StatusStore(statuslineWebStoreDirectory())` at activation and closes
  it on dispose;
- registers the SSE stream `statusline` (query `?sessionId=<id>&pid=<pid>`,
  both optional). It emits `event: statusline` with:

```json
{
  "sessionId": "…",
  "pid": 123,
  "state": "idle",
  "updatedAt": 0,
  "web": { "version": 1, "lines": [] }
}
```

  `web` is `null` when no live record matches. `sessionId`, `pid`, `state`
  and `updatedAt` are then echoed from the query (`null` when absent);
- selection (`selectStatuslineWebRecord` in `../web-snapshot.ts`):
  - both `sessionId` and `pid` supplied → the record must match **both**
    (pi-web's offline session summary keeps the previous pid, so a pid-only
    match could leak a new session's card into an old session);
  - only `pid` → match by pid; only `sessionId` → match by sessionId
    (latest `updatedAt` wins);
  - records whose pid is dead (`isProcessAlive`) or that lack a valid
    `card.web` are ignored;
- computes the payload once per debounced store change (10 ms) and sends it
  only when it differs from the last payload for that connection.

If stream registration throws, activation tears down the store/watch and
rethrows so the daemon marks the plugin `loaded: false`.

## Plugin config (web-only `lines`)

The web statusline has its own config file next to this plugin:

```
.pi/agent/extensions/pi-statusline/pi-web/config.json
```

(`~/.pi/agent/extensions/pi-statusline/pi-web/config.json`; override the path
with the `PI_STATUSLINE_WEB_CONFIG` env var for tests/custom layouts). It uses
the **existing** lines-only shell config shape — `{ "lines": LineConfig[] }`,
the same schema as `~/.pi/agent/pi-statusline.json` / `.pi/pi-statusline.json`
— and only tunes the pi-web statusline; the TUI footer never reads it.

- Effective web rows = plugin config `lines` ?? shell `lines` ?? pi-status
  `render.lines` / built-in defaults.
- Missing, malformed, or lines-less file falls back to the shell `lines` /
  pi-status `render.lines` (only `lines` is recognized, resolved by the same
  `resolveShellLines` helper as the shell config).
- The file is read on `session_start` and on `/pi-statusline reload`; existing
  pi processes need `/reload` (or a restart) to pick up edits.

The shipped config omits the first footer row (state/title + model/thinking/stier)
so the browser statusline shows only rows 2-4:

```json
{
  "lines": [
    { "left": ["cwd"], "sepLeft": " ", "right": ["branch", "orchestrate"], "sepRight": " " },
    { "left": ["tokIn", "tokOut", "cacheR", "cacheW", "cacheHit", "cost"], "sepLeft": " ", "right": ["ctxBar", "ctxPct", "ctxNums"], "sepRight": " " },
    { "left": ["elapsed", "elapsedBreakdown", "ttftAvg", "tpsAvg"], "sepLeft": " " }
  ]
}
```

Edit that `lines` array to show a different subset/order of rows in the
browser (module names come from pi-status's `render.modules`). To show the
full footer again, delete this `lines` (or the file) and reload.

## Web facet (`web.tsx` → `web.js`)

Browser ES module with React 19 externalized (the host resolves `react` and
`react/jsx-runtime` through its import map). `activate(ctx)` registers the
`StatusLine` component into the `composer.status` slot as
`pi-statusline.footer` (order 50).

- Opens the `statusline` stream with `host.selectedSession.id` (and `pid` when
  present) and renders `payload.web` as compact native rows (no ANSI, no Nerd
  Font glyphs): cwd with left ellipsis, branch icon, metric icons for
  in/out/cache/cost/elapsed/speed, context bar, and priority-based
  overflow fitting (`data-fit-item` / `data-priority`) so items are dropped
  lowest-priority-first instead of shrinking or wrapping.
- Skips the animated `state` frame, `session.name`, and `pi-title` extension
  statuses; whatever rows/items remain in the published `WebCard` are rendered
  as-is (which rows exist is controlled by the plugin config, not hardcoded).
- Falls back to the host composer hint (`host.composer.hint`) while loading or
  when `payload.web` is `null` (history, offline, or no live publisher) — so
  the host's own hint is never lost.

### Rebuild `web.js`

After editing `web.tsx`, rebuild with pi-web's helper (Rolldown, from
`pi-web/web/node_modules`):

```bash
node /home/sang/.pi/agent/extensions/pi-web/scripts/build-plugin-web.mjs \
  /home/sang/.pi/agent/extensions/pi-statusline/pi-web
```

The helper externalizes `react`, `react/jsx-runtime`, `react-dom` and
`react-dom/client`; `web.js` is the built ESM bundle that the manifest points
at and must stay in the repository alongside `web.tsx`.

## Files

- `plugin.json` — manifest (`piWeb.api: ^1`, `server: server.ts`, `web: web.js`)
- `server.ts` — server facet (statusline sub-store read + `statusline` stream)
- `server.test.ts` — node:test for the stream contract (match rules, dead pid,
  store updates, failed registration cleanup)
- `web.tsx` — browser facet source (React component + slot registration)
- `web.js` — built browser facet (ESM, shared React external)
- `README.md` — this file
