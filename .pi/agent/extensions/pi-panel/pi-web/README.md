# pi-panel.sidebar — pi-web plugin

First `pi-web` plugin shipped inside the pi-panel extension. It brings the
pi-panel agent sidebar (agent cards + subagents) into the pi-web page's left
sidebar, sharing the same pi-status store and collapsed-agent state as the tmux
sidebar. No new daemon, socket, or runtime descriptor is introduced.

The sibling sub-plugin [`kanban/`](./kanban/README.md) (`pi-panel.kanban`) is a
separate plugin discovered from `pi-web/kanban/plugin.json`; its board is a
pi-web **main view** (slot `main`, opened by the `Kanban` button in
`sidebar.actions`), i.e. it replaces the session window instead of docking on
the right.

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
  "waitingCount": 0,
  "collapsed": [],
  "agents": [
    {
      "agentId": "…",
      "pid": 123,
      "sessionId": "…",
      "state": "gen",
      "renderState": "gen",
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

`state` is the record's primary state (`idle` | `gen` | `done`) and never
changes vocabulary; `renderState` is the **normalized state to draw**
(`idle` | `gen` | `waiting` | `done`), computed on the server as
`effectiveRecordState(record)`: `gen` while the agent generates, `waiting`
while the main session is not generating but this session still has an
in-flight subagent, else the primary state. `genCount` counts agents with
`renderState === "gen"` and `waitingCount` counts `renderState === "waiting"` —
the two never overlap. An older server facet sends no `renderState` and no
`waitingCount`; the web facet falls back to `state` (and `0`).

Frames are sent when the store or shared collapse state changes (content
deduped per connection, excluding `seq`). There is no TUI focus / active-pane
field; selection is resolved client-side against `host.selectedSession`.

## Web facet (`web.tsx` → `web.js`)

Browser ES module with React 19 externalized (the host resolves `react` and
`react/jsx-runtime` through its import map). `activate(ctx)` registers the
`Sidebar` component into the `sidebar.left` slot as `pi-panel.sidebar`
(order 50). The component renders native React DOM rather than terminal text:

- header `Pi agents` + count pill + running indicator (`N running`, accent
  color) + a waiting indicator (`N waiting`, purple) placed right after it when
  any agent is waiting, then two icon-only buttons at the right end — `Import
  session` and `Start CLI` (lucide `Import` / `Terminal`, `aria-label` +
  `title`), which call `host.openImport()` / `host.openStartCli()` and open the
  host's own dialogs. There is no scope switch: the facet always subscribes to
  the server's default scope (the active tmux server — "only the current
  one"), so the `all N` / `tmux only` pill and the `{ scope: "all" }` query are
  gone (the server facet still supports `?scope=all`);
  the header counts are the frame's `genCount`/`waitingCount`, computed by the
  server facet from `effectiveRecordState` — the same values the tmux sidebar
  header (`Pi agents · N · G running · W waiting`) derives from the same
  records;
- agent cards with a native state dot / CSS spinner, title, and model /
  thinking / service-tier chips hoisted from the **first configured line**
  only (later lines keep their configured placement, e.g. `orchestrate` stays
  on the cwd/branch line), semantic rows from `card.web` (cwd, branch, metric
  icons for tokens/cache/cost/elapsed/speed, context progress bar), and
  click-to-open. The card title comes from the card's own `session.name` item
  (the same text the tmux card body draws, re-rendered every second from the
  live session), then `record.title`, then `Session <agentId8>` — one rule,
  `cardTitle()` in `tree.ts`. `record.title` is written by pi-status, which
  listens to `session_info_changed`, so `/name`, `pi.setSessionName()`,
  pi-title auto-name, pi-bot, pi-telecom and the web rename all refresh it;
  preferring the card item keeps the title right even for a record published
  before a rename. A chip from the first line whose module its render config
  marks `lead` (`WebCardItem.lead`, set by `render.modules.<name>.lead` in
  pi-status) is hoisted as a chip BEFORE the title, mirroring the terminal
  footer's order, so a leading segment never becomes a row of its own. The
  card draws the state itself, so the `card.web` `source: "state"` (piState)
  item is skipped — its `state` field (the render kernel state the terminal
  glyph was drawn from, added by pi-status) stays in the model for diagnostics
  and parity assertions;
- card state visuals (`state-<renderState>` on `.pi-panel-card`, the state dot
  is `aria-hidden` with a `.pi-panel-sr-only` label next to it —
  `running` / `waiting for subagents` / `done` / `idle`):
  `idle` = faint filled dot; `gen` = solid 1.5px ring in `--blue` spinning at
  0.8 s; `waiting` = **dashed** 1.5px ring in `var(--purple)` spinning
  at 1.2 s (shape + rhythm differ from `gen`, not color alone; 7.28:1 on the
  dark `--bg`, 6.57:1 on the light one); `done` = filled `--accent` dot. A
  `@media (prefers-reduced-motion: reduce)` block turns off the `gen`,
  `waiting`, running-chip dot and running subagent-dot animations. The render
  state is **not** computed here: the card dot, the sr label, the sort and the
  grouping all call the one implementation in `tree.ts`
  (`agentRenderState(agent)`, i.e. `state === "gen"` → `gen`, else
  `renderState === "waiting"` → `waiting`, else `state`) — the exact rule
  pi-status's `effectiveRecordState` applies and the tmux sidebar draws/counts
  with, so an older server without `renderState` keeps showing `state` and no
  surface can drift from another. Colors and shapes are the *web* theme's own
  (`--blue` / `--purple` / `--accent` / `--text-faint`), not pi-status's
  terminal RGB palette: semantics, counts and order are identical to the tmux
  sidebar, the color values come from each surface's theme;
- lines are fitted against their actual rendered width: whole non-path items
  are hidden lowest-priority-first until the line fits, so chips never shrink
  or clip and lines never wrap/overflow; the cwd item alone stays flexible and
  ellipsizes from the left (`…yops/yauth-manager`), matching the terminal
  card's `truncate: "start"`;
- **flat agent list + `Bots` lead group (the tmux sidebar's shape)**: the
  sidebar renders ONE flat list of agent cards in the sidebar's own recency
  order — most recently completed turn first (`lastDoneAt`, else `updatedAt`,
  with a generating agent pinned to the bottom while its `updatedAt` moves),
  ties broken by state priority (`gen` < `waiting` < `done` < `idle`, ranked on
  the agent's `renderState`) then pid — and never
  groups agents by path: `cwd` / `worktree.root` do not affect the order or the
  grouping at all, so two sessions in the same directory sit wherever the
  recency order puts them, exactly like the tmux pane. Agents whose structured
  card model carries a `lead` item (set by `render.modules.<name>.lead` in
  pi-status — the generic lead slot pi-bot publishes the bot name to) are
  lifted into a top group of their own labelled `Bots` (key `<lead>`), so every
  bot-flagged session sits at the top; a divider
  (`<div class="pi-panel-divider">`, the same border rule) separates that group
  from the flat list below. Without a lead agent, or without any ordinary agent,
  neither the group header nor the divider appears. `tree.ts` does the ordering
  and the split (`sidebarSections` = `compareAgentsByRecency` sort + lead
  split), so the web list order is the one the tmux sidebar's
  `renderSidebarLogicalFrame` produces for the same records (asserted in
  `tree.test.ts`). The lead group is a collapsible header (chevron + label +
  agent count + running count + waiting count) whose cards sit behind a guide rail; the flat
  list has no header, no fold and no rail. Each card keeps its own indented
  subagent list. Subagent rows indent one
  step further per `depth` (`subagentRowIndent`, 10px per level — depth 2 is a
  nested subagent, like the tmux sidebar's `  ` prefix). The lead group fold
  defaults to expanded and is browser-local: `localStorage` key
  `pi-web.sidebarTree` as `{ "collapsedGroups": ["<group key>", …] }` (capped
  at 200 keys, an entry with nothing collapsed is removed again, corrupt values
  read as empty; values written by the old directory-grouped tree
  (`collapsedProjects`) are ignored instead of migrated, since there are no
  directory groups left to fold).
  The subagent fold is **not** duplicated there — it stays on the shared
  `toggle` RPC so the browser and the tmux sidebar keep agreeing;
- native subagent list with status dots, type, description, tokens and live
  duration (queued/running duration derived client-side from `startedAt`);
  collapse/expand calls the shared `toggle` RPC. Its `N running` count is
  `status === "running" || status === "queued"` — the same rule as the tmux
  sidebar's `Subagents · N · R running` header and pi-status's busy derivation
  (a queued subagent is still in flight), so the two surfaces never report
  different running counts;
- highlights the card matching `host.selectedSession.id` / pid (`.selected`);
  shows `Loading agents…` until the first frame and `No active agents` when
  empty.

The chrome is **shadcn/ui + Tailwind + lucide** (the same migration the kanban
facet went through, Phase K1/K2); the plugin ships its own compiled Tailwind
sheet and the host stylesheet is never touched.

| surface | component |
|---|---|
| section / head / list column / group containers | Tailwind utilities over the host token bridge |
| agent card | shadcn `Card` (`size="sm"`, `role="button"` + `tabIndex` + Enter/Space) |
| header count, card chips (model / thinking / ext / branch), group count | shadcn `Badge` (the card chips keep the item's own pi-status RGB as `color`, fill = 13 % currentColor) |
| lead (`Bots`) group fold, per-card subagent fold | `Collapsible` + `CollapsibleTrigger asChild` + `Button` (two independent folds — never an `Accordion`) |
| fold triggers, subagent rows | shadcn `Button` (`ghost`, `size="xs"`, `rounded-full`) |
| header actions (`Import session` / `Start CLI`) | shadcn `Button` (`ghost`, `size="icon-xs"`, 18px square, lucide `Import` / `Terminal` 12px — the host `IconButton` would drag a Radix `Tooltip` in and need a plugin-owned `TooltipProvider`) |
| rule between the lead group and the flat list | `Separator` (non-decorative → keeps `role="separator"`) |
| context progress bar | `Progress` (52×5px, `--bg-active` track, the item's colour on the indicator via a `--ctxbar` variable on the root, `aria-valuenow` stated by the plugin because `ui/progress` keeps `value` for the transform and does not forward it to the Radix root) |
| `Loading agents…` / `No active agents` | `Empty` + `EmptyDescription` |
| icons (metrics, branch, orchestrate, fold chevrons) | `lucide-react` (no hand-written `<svg>`, no text glyphs) |

**What stays hand-written (whitelist — no shadcn equivalent):**

- the **DOM-fit algorithm** (`fitLineDom` / `fitHeadDom` + `CardLine`): hide whole
  items lowest-priority-first until a line fits. Its `data-fit-item` /
  `data-fit-badge` / `data-fit-side` / `data-priority` markers and the `cwd`
  class (`visibleWidthOf` reads them, not CSS) are unchanged; only the styling
  moved to utilities. `LINE_GAP_PX = 3` mirrors the `gap-[3px]` / `gap-x-[3px]`
  utilities on the line and its sides;
- the **state-dot shapes + rhythm**: `gen` a solid 1.5px `--blue` ring spinning
  at 0.8 s, `waiting` a **dashed** 1.5px `--purple` ring spinning at 1.2 s
  (shape *and* rhythm differ, not colour alone), `done` a filled `--accent` dot,
  plus the running/subagent pulse. The two `@keyframes` and the
  `prefers-reduced-motion` switch stay in the plugin's own `<style>`;
- the **self-scrolling agent column** (`overflow-y-auto`): never a `ScrollArea` —
  the fit measurement reads `clientWidth` / `getBoundingClientRect()` of the
  boxes inside it.

`const CSS` is down from 510 lines to the two keyframes + the reduced-motion
block (14 lines, budget 80, `web-style.test.ts`); every colour, spacing, radius
and breakpoint is a Tailwind utility over `web.css`, whose `@theme inline` block
is a verbatim mirror of the host bridge (`pi-web/web/src/styles.css`, 52
declarations) so the facet still ships **no colour of its own** — no
`var(--x, <fallback>)`, no hex/rgb literal, `dark:` keyed on `[data-theme="dark"]`.
The host accent focus ring survives as the shadcn `Button`
`focus-visible:ring-2` + the card's `focus-visible:outline-2
focus-visible:outline-solid focus-visible:outline-offset-1
focus-visible:outline-primary`, the card radius is the host `--radius-sm`, the
type the host `--sans` stack, and the ≤820px drawer keeps the host touch sizes
(`max-[820px]:min-h-10` rows / `min-h-11` cards). No global selectors, no
`document.body` mutation.

### Rebuild `web.js`

After editing `web.tsx` **or `web.css`**, rebuild with pi-web's helper (Rolldown,
from `pi-web/web/node_modules`). **Run it from the extensions root** — Rolldown
labels each inlined module with a cwd-relative comment, so another cwd produces
different bytes for identical sources:

```bash
cd /home/sang/.pi/agent/extensions && \
node pi-web/scripts/build-plugin-web.mjs pi-panel/pi-web
# built /home/sang/.pi/agent/extensions/pi-panel/pi-web/web.js (196284 bytes)
```

(The committed file was built from that cwd: 196284 bytes, md5
`48921ac6c9f1e67c82e7bf0acf165459`. Rebuilding twice from the same cwd is byte-identical; rebuilding
from `~` produces the same size but different module comments, so keep the cwd
fixed when checking `git diff`.)

The helper externalizes `react`, `react/jsx-runtime`, `react-dom` and
`react-dom/client`; `web.js` is the built ESM bundle that the manifest points
at and must stay in the repository alongside `web.tsx` **and `web.css`** — the
sheet is compiled at build time and inlined into the bundle, so both tracked
files are part of the same change. `web.tsx` may import local modules
(`./tree.ts`) and host components (`@/components/ui/*`); Rolldown inlines them
into the bundle.

## Tests

```bash
cd /home/sang/.pi/agent/extensions/pi-panel/pi-web && node --test
# or one file at a time: node --test server.test.ts / node --test tree.test.ts /
#                        node --test web-style.test.ts / node --test web-shadcn.test.ts
```

`tree.test.ts` covers the pure list module (recency ordering / state + pid
tie-breaks, parity of the rendered agent order with the tmux sidebar's
`renderSidebarLogicalFrame`, the flat list with no directory grouping, the
lead (bot) group and its divider, lead-group fold toggling, `pi-web.sidebarTree`
parse + storage round-trip, subagent depth indentation, `cardTitle` on all
three name sources); `server.test.ts` covers
the server facet; `state-parity.test.ts` is the cross-surface contract: one
synthetic four-state store (idle / gen / done / waiting) rendered through the
tmux sidebar, this facet's `buildFrame`/`toWebAgent` and `tree.ts`, asserting
that the header counts (`1 running · 1 waiting`), the card order
(`gen → waiting → done → idle`), `renderState`, `agentRenderState ===
effectiveRecordState` for every (state, renderState) combination, the
`piState` card item's own `state` field and the card title (a renamed session
titles the same on tmux and web) all agree; `web-style.test.ts` is the style
contract of this facet, rewritten for the shadcn sheet: `web.css` as a Tailwind
v4 source (host imports, `data-theme` dark variant, `source(none)` + explicit
`@source`, the `@theme inline` bridge mirroring `pi-web/web/src/styles.css`
verbatim, no colour of its own), the **compiled** sheet
(`compilePluginCss`) carrying the host-token utilities, the ring/outline and
the ≤820px 40/44px touch sizes, the retained `const CSS` being only the
keyframes + reduced motion (≤80 lines, no rule outside them), and the built
`web.js` carrying the same sheet and markers (a stale bundle fails);
`web-shadcn.test.ts` is the migration contract (the same six checks as
`kanban/web-shadcn.test.ts`): the chrome really renders the host's shadcn
primitives with lucide icons (no `<svg>`, no innerHTML, no text glyphs), every
interactive element is a real control (no bare `div` + `onClick`, the fold heads
are `CollapsibleTrigger asChild` + `Button`, the card keeps `role="button"` +
`tabIndex` + Enter/Space, no tooltip ships without a provider), the compiled
sheet is injected into `<style data-plugin-css="pi-panel.sidebar">` and its
`@source` list matches the actual host imports, the hand-written CSS stays
whitelisted while the DOM-fit markers / state-dot shapes / self-scrolling
column / SSE + collapse-RPC behaviour survive, and the bundle stays one
self-contained ES module (`react*` external, radix/lucide/cn bundled).

## Files

- `plugin.json` — manifest (`piWeb.api: ^1`, `server: server.ts`, `web: web.js`)
- `server.ts` — server facet (pi-status store read + sidebar-ui state + SSE/RPC)
- `web.tsx` — browser facet source (React component + slot registration)
- `web.css` — the plugin's Tailwind v4 sheet (host token bridge mirror + the `@source` list of the host `ui/*` components it renders); compiled into `web.js` by the build helper
- `web-style.test.ts` — style contract (web.css bridge/source + compiled-sheet utilities, ring, touch sizes, legacy-CSS budget, bundle in sync)
- `web-shadcn.test.ts` — shadcn migration contract (host primitives + lucide, real controls, `data-plugin-css` injection, `@source` ↔ import alignment, whitelist survivals, self-contained bundle)
- `tree.ts` — pure sidebar-list model: recency ordering (`compareAgentsByRecency`), lead (bot) split + `sidebarSections` (lead group + one flat list, no directory grouping), lead-group fold state + `pi-web.sidebarTree`, `cardTitle` (the card title rule shared with the tmux card body)
- `../lead.ts` — the generic `lead` card-flag reader shared with the tmux sidebar (inlined into `web.js` by Rolldown)
- `web.js` — built browser facet (ESM, shared React external)
- `README.md` — this file
