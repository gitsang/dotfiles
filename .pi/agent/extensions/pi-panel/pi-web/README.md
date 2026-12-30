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
- registers SSE stream `frames` (query `?scope=auto|all`) that emits a
  **structured** agent frame (no terminal lines, no ANSI, no Nerd Font glyphs).
  Default `auto` scope selects the tmux server with the most recently updated
  record — the same server a tmux sidebar daemon scopes to — so the web header
  count matches `Pi agents · N` in tmux. `?scope=all` streams every live store
  record (all tmux servers + tmux-less processes). When no record carries a
  tmux location, `auto` falls back to all records. No tmux calls and no child
  processes are ever spawned here.
- Each agent carries the structured card model from pi-status's
  `renderWebCard()` (stored by pi-panel's agent-side publisher as `card.web`).
  Legacy records without `card.web` get a small semantic fallback built from
  `ProcessStatusRecord` fields (`cwd`, `worktree.branch`, `usage`, `context`),
  so the browser never parses terminal text.

`event: frame` payload:

```json
{
  "seq": 1,
  "scope": {
    "mode": "auto",
    "tmuxScoped": true,
    "serverId": "/tmp/tmux-1001/default,71560",
    "hasTmux": true
  },
  "storeRecordCount": 15,
  "totalAgents": 3,
  "genCount": 1,
  "collapsed": [],
  "agents": [
    {
      "agentId": "…",
      "pid": 123,
      "sessionId": "…",
      "state": "gen",
      "updatedAt": 0,
      "title": "…",
      "cwd": "/work/repo",
      "worktree": { "root": "/work/repo", "name": "repo", "branch": "main", "linked": false },
      "subagents": [],
      "card": { "version": 1, "lines": [{ "left": [{ "key": "cwd", "source": "session.cwd", "text": "~/repo", "color": "194;202;245", "group": 0, "priority": 100 }] }] }
    }
  ]
}
```

Frames are sent when the store or shared collapse state changes (content
deduped per connection, excluding `seq`). There is no TUI focus / active-pane
field; selection is resolved client-side against `host.selectedSession`.

## Web facet (`web.tsx` → `web.js`)

Browser ES module with React 19 externalized (the host resolves `react` and
`react/jsx-runtime` through its import map). `activate(ctx)` registers the
`Sidebar` component into the `sidebar.left` slot as `pi-panel.sidebar`
(order 50). The component renders native React DOM rather than terminal text:

- header `Pi agents` + count pill + running indicator; when the active tmux
  scope hides other live records it shows an `all N` switch (and `tmux only`
  to switch back), with a tooltip explaining the scope;
- agent cards with a native state dot / CSS spinner, title, and model /
  thinking / service-tier chips hoisted from the **first configured line**
  only (later lines keep their configured placement, e.g. `orchestrate` stays
  on the cwd/branch line), semantic rows from `card.web` (cwd, branch, metric
  icons for tokens/cache/cost/elapsed/speed, context progress bar), and
  click-to-open. A chip from the first line whose module its render config marks
  `lead` (`WebCardItem.lead`, set by `render.modules.<name>.lead` in pi-status)
  is hoisted as a chip BEFORE the title, mirroring the terminal footer's order,
  so a leading segment never becomes a row of its own;
- lines are fitted against their actual rendered width: whole non-path items
  are hidden lowest-priority-first until the line fits, so chips never shrink
  or clip and lines never wrap/overflow; the cwd item alone stays flexible and
  ellipsizes from the left (`…yops/yauth-manager`), matching the terminal
  card's `truncate: "start"`;
- **project → session/agent → subagent tree**: agents are grouped into
  projects by `cwd` (falling back to `worktree.root`, else a single
  `No project` group); `tree.ts` does the grouping (`groupAgentsByProject`,
  which keeps the frame's own agent order both across and inside groups). Each
  project is a collapsible header (chevron + basename label + agent count +
  running count, full path in `title`), its cards indented behind a guide rail,
  and each card keeps its own indented subagent list. Subagent rows indent one
  step further per `depth` (`subagentRowIndent`, 10px per level — depth 2 is a
  nested subagent, like the tmux sidebar's `  ` prefix). Project folds default
  to expanded and are browser-local: `localStorage` key `pi-web.sidebarTree` as
  `{ "collapsedProjects": ["<project path>", …] }` (capped at 200 keys, an
  entry with nothing collapsed is removed again, corrupt values read as empty).
  The subagent fold is **not** duplicated there — it stays on the shared
  `toggle` RPC so the browser and the tmux sidebar keep agreeing;
- native subagent list with status dots, type, description, tokens and live
  duration (queued/running duration derived client-side from `startedAt`);
  collapse/expand calls the shared `toggle` RPC;
- highlights the card matching `host.selectedSession.id` / pid (`.selected`);
  shows `Loading agents…` until the first frame and `No active agents` when
  empty; ships scoped `.pi-panel-*` CSS with host CSS-var fallbacks; no global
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
at and must stay in the repository alongside `web.tsx`. `web.tsx` may import
local modules (`./tree.ts`); Rolldown inlines them into the bundle.

## Tests

```bash
cd /home/sang/.pi/agent/extensions/pi-panel/pi-web && node --test
# or one file at a time: node --test server.test.ts / node --test tree.test.ts
```

`tree.test.ts` covers the pure tree module (project grouping / labels / order,
project fold toggling, `pi-web.sidebarTree` parse + storage round-trip,
subagent depth indentation); `server.test.ts` covers the server facet.

## Files

- `plugin.json` — manifest (`piWeb.api: ^1`, `server: server.ts`, `web: web.js`)
- `server.ts` — server facet (pi-status store read + sidebar-ui state + SSE/RPC)
- `web.tsx` — browser facet source (React component + slot registration)
- `tree.ts` — pure sidebar-tree model: project grouping + project fold state + `pi-web.sidebarTree`
- `web.js` — built browser facet (ESM, shared React external)
- `README.md` — this file
