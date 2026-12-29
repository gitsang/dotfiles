# pi-panel.sidebar — pi-web plugin

First `pi-web` plugin shipped inside the pi-panel extension. It brings the
pi-panel agent sidebar (agent cards + subagents) into the pi-web page's left
sidebar, sharing the same pi-status store and collapsed-agent state as the tmux
sidebar. No new daemon, socket, or runtime descriptor is introduced.

## Manifest

`plugin.json`

```json
{
  "name": "pi-panel.sidebar",
  "version": "0.2.0",
  "title": "Agents",
  "description": "Agent cards and subagents from the pi-panel sidebar",
  "icon": "panel-left",
  "default": "on",
  "requires": [],
  "piWeb": { "api": "^1", "server": "server.ts", "web": "web.js" }
}
```

Discovered by the pi-web daemon at
`<agentDir>/extensions/*/pi-web/plugin.json`.

## Server facet (`server.ts`)

Trusted Node facet loaded by the pi-web daemon (Node native type stripping,
erasable TypeScript only, no external dependencies). It:

- resolves `store.directory` from the same config layers as pi-panel:
  `~/.pi/agent/pi-panel.json` (respecting `$PI_CODING_AGENT_DIR`) merged with
  `../config.json`, defaulting to `defaultStatusStoreDirectory()`;
- opens one `StatusStore(storeDir)` and one `createSidebarUiState(storeDir)`
  at activation and closes both on dispose;
- registers RPC `toggle` (`{ agentId }` → `{ collapsed: string[] }`), which
  updates `<storeDir>/sidebar-ui.json` through `sidebar-state`'s lock-protected
  read-modify-write (same shared state the tmux sidebar daemon uses, so
  collapse toggles agree across tmux and web);
- registers SSE stream `frames?width=N` (width clamped 4..500, default 34) that
  renders **all** store records via `renderSidebarLogicalFrame(..., { color:
  false, width, collapsed })` — no tmux filter, no tmux calls, no child
  processes. Each client is independent (own width, seq, timers, last content),
  receives an initial `frame` immediately, re-renders on store/state changes, a
  1 s tick, and ~100 ms animation ticks while a row is animating; frames are
  sent only when content (excluding per-connection `seq`) changes.

`event: frame` payload:

```json
{
  "seq": 1,
  "width": 34,
  "totalRows": 8,
  "animating": false,
  "collapsed": [],
  "rows": [{ "text": "Pi agents · 1 · 1 running", "agentId": "…" }],
  "hits": [{ "row": 5, "kind": "toggle", "agentId": "…" }],
  "agents": [{ "agentId": "…" }],
  "storeRecordCount": 1
}
```

There is no TUI focus / active-pane field (`focused`, `activePaneByWindow` are
omitted); focus and selection are resolved client-side.

## Web facet (`web.tsx` → `web.js`)

Browser ES module with React 19 externalized (the host resolves `react` and
`react/jsx-runtime` through its import map). `activate(ctx)` registers the
`Sidebar` component into the `sidebar.left` slot as `pi-panel.sidebar`
(order 50). The component:

- measures its container with a `ResizeObserver` and derives columns as
  `clamp(16..120, round(px / 8))` (debounced ~150 ms, default 34); changing the
  width reopens the `frames` SSE stream with the new `width` query parameter;
- renders `frame.rows[].text` verbatim (monospace, `white-space: pre`), mapping
  `hits` to clickable rows: `toggle` calls the `toggle` RPC (errors surface via
  `host.toast(..., "error")`), `jump` calls `host.openSession(agentId)`;
- highlights rows whose `row.agentId` / `hit.agentId` match
  `host.selectedSession.id` or `String(host.selectedSession.pid)` (`.selected`)
  and marks animated rows (`.animating`); shows `Loading agents…` until the
  first frame and a small empty state when there are no rows;
- ships scoped `.pi-panel-*` CSS with host CSS-var fallbacks; no global
  selectors, no `document.body` mutation.

### Rebuild `web.js`

After editing `web.tsx`, rebuild with pi-web's helper (Rolldown, from
`pi-web/web/node_modules`):

```bash
node /home/sang/.pi/agent/extensions/pi-web/scripts/build-plugin-web.mjs \
  /home/sang/.pi/agent/extensions/pi-panel/pi-web
```

The helper externalizes `react`, `react/jsx-runtime`, `react-dom` and
`react-dom/client`; `web.js` is the built ESM bundle that the manifest points
at and must stay in the repository alongside `web.tsx`.

## Files

- `plugin.json` — manifest (`piWeb.api: ^1`, `server: server.ts`, `web: web.js`)
- `server.ts` — server facet (pi-status store read + sidebar-ui state + SSE/RPC)
- `web.tsx` — browser facet source (React component + slot registration)
- `web.js` — built browser facet (ESM, shared React external)
- `README.md` — this file
