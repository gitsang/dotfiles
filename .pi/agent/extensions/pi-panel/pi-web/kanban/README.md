# pi-panel.kanban — pi-web plugin

Second `pi-web` plugin shipped inside the pi-panel extension (the first is
`../` = `pi-panel.sidebar`). It puts a kanban board into the pi-web page's
right-hand dock panel and reads/writes the same kanban store the CLI and the
agent tools use (`pi-panel/kanban/*`, storage root `~/.pi/agent/kanban`). No new
daemon, socket or dependency.

## Manifest

`plugin.json`

```json
{
  "name": "pi-panel.kanban",
  "version": "0.1.0",
  "title": "Kanban",
  "description": "Kanban board (projects, items, comments, history) from the pi-panel kanban store",
  "icon": "columns",
  "default": "on",
  "requires": [],
  "piWeb": { "api": "^1", "server": "server.ts", "web": "web.js" }
}
```

Discovered as a sub-plugin of pi-panel's `pi-web` directory
(`<agentDir>/extensions/pi-panel/pi-web/kanban/plugin.json`), so it gets its own
plugin name, routes and static-file namespace:
`/api/plugins/pi-panel.kanban/{rpc,events,web}/…`.

## Server facet (`server.ts`)

Runs in the pi-web daemon process and opens the kanban store directly (same
files, same locks as the CLI). The storage root comes from the same config
layers as pi-panel's kanban config — `kanban.directory` in
`~/.pi/agent/pi-panel.json` merged with the extension's `config.json`,
defaulting to `resolveKanbanDir()` (`~/.pi/agent/kanban`) — plus
`kanban.autoRegisterProjects`.

`rpc.ts` holds the handlers as pure `(method, params, deps) → result` functions
so tests can drive every method without a daemon. Nothing throws: every reply
is structured, `{ ok: true, … }` or `{ ok: false, code, error }`, and a
`conflict` also carries `current` (the on-disk item) and `fields`.

| method | params | reply |
|---|---|---|
| `board` | `{ scope?: "project"\|"all", project?, cwd?, filter?: { q?, assignee?, label?, status?, includeArchived? } }` | `{ scope, project, board (BoardView), projects, labels, assignees, filter, actor, current: { cwd, projectId } }` |
| `projects` | `{ cwd? }` | `{ projects, current: { cwd, projectId }, created, actor }` |
| `item` | `{ project, number }` | `{ view (itemView: children/links/comments/events tail), childItems, parentItem, columns, actor }` |
| `create` | `{ project, title, description?, status?, order?, assignees?, labels?, weight?, startDate?, dueDate?, parent?, autoRegister? }` | `{ item }` |
| `update` | `{ project, number, patch, base?, expectedRev? }` | `{ item }` |
| `move` | `{ project, number, status, order?, base?, expectedRev? }` | `{ item }` |
| `claim` / `release` | `{ project, number, base?, expectedRev? }` | `{ item }` |
| `comment` | `{ project, number, body, base?, expectedRev? }` | `{ item, comment }` |
| `link` | `{ project, number, type?, item, base?, expectedRev? }` | `{ item }` |
| `unlink` | `{ project, number, type?, item, base?, expectedRev? }` | `{ item }` |
| `parent` | `{ project, number, parent: number\|null, base?, expectedRev? }` | `{ item }` |
| `archive` | `{ project, number, archived?: boolean, base?, expectedRev? }` | `{ item }` |

- **Actor**: the browser talks to a local daemon as the local user, so every
  mutation is recorded as `human:$USER` (`humanActor()`); an `actor` param is
  not accepted. Agent writes arrive through the store itself (CLI/tools).
- **cwd → project**: an absolute `cwd` is matched against the registry
  (`resolveProjectForCwd`, longest path prefix → repo path → git remote). With
  `autoRegisterProjects` an unregistered cwd is registered on first use
  (`ensureProject`, a project-level `.pi/pi-panel.json` `kanban.id`/`name` only
  hints the id/name). A relative `cwd` is ignored.
- **Project registry**: an explicit `project` that is not registered is
  answered with an empty board (`columns: []`) by `board`, and `create`
  refuses it (`code: "not-found"`) unless the request passes
  `autoRegister: true` (then the project is registered on the fly). The RPC
  never invents a registry entry on its own.
- **Status validation**: `move` requires `status` to be one of the project's
  own columns (`boardColumns`), otherwise `{ ok: false, code: "invalid", error }`
  listing the available columns.
- **Optimistic concurrency**: `expectedRev` / `base` are passed straight to the
  store, so a stale write fails with `code: "conflict"` + `current`. An explicit
  `expectedRev` that is not a non-negative integer is rejected with
  `code: "invalid"` instead of being ignored.

### SSE stream `board`

`GET /api/plugins/pi-panel.kanban/events/board?scope=project|all&project=&cwd=&q=&assignee=&label=&status=&includeArchived=1`

Query params are the `board` RPC params flattened. The stream sends
`event: board` with `{ seq, …boardPayload }`:

- one frame right after the client connects;
- a frame whenever a watched board (`kanban/watch.ts` on
  `boards/<project>/` + `items/`) or the registry changes — an agent or the CLI
  writing an item shows up without a reload;
- content-deduped per connection (the frame is only sent when the payload
  changed, so a no-op write sends nothing);
- `watchset.ts` watches the kanban root (`projects.json`), `<root>/boards` (a
  board directory appearing) and each board of the current view; a board that
  does not exist yet is re-armed on the next `sync`, and everything is closed
  when the client disconnects.

The panel keeps a polling fallback: if no frame arrived for 15 s it re-fetches
the board over RPC every 8 s.

## Web facet (`web.tsx` → `web.js`)

Browser ES module with React 19 externalized (same import map as
`pi-panel.sidebar`). `activate(ctx)` registers two contributions:

- `sidebar.actions` → `pi-panel.kanban.action` (order 50, title `Kanban`): a
  compact `Kanban` button that calls `host.panel.toggle("pi-panel.kanban")` and
  highlights (`aria-pressed`) while the panel is open;
- `sidebar.right` → `pi-panel.kanban` (order 50, title `Kanban`): the board
  panel itself. Its id matches the toggle, so the host renders the dock header
  + close button around it.

The panel is only mounted while the dock is open, so a closed board costs
nothing.

Layout:

- **toolbar row 1** — `This project` / `All projects` segmented switch, project
  select (the session's project is marked `(this session)`), `+ New`, `⟳`;
- **toolbar row 2** — search (title + description, 250 ms debounce), assignee
  filter, label filter (pools come from the server payload);
- **board** — one column per board column (`doing`/`todo`/`planning`/`idea`/
  `done`, or the project's own `columns`), header with name + count, cards
  sorted by `order`. Columns are 208 px wide and the board scrolls horizontally,
  so it never breaks the layout — at ≤900 px the host turns the dock into a
  full-screen sheet (a 380 px viewport still scrolls the board, page overflow
  stays 0);
- **card** — `#number` (or `project#number` in the global view), title,
  assignees, labels, weight, due date (red when overdue, amber today/within two
  days, muted in a done column), child count, comment count;
- **detail drawer** — overlays the panel: title, column select
  (`move`), Claim/Release, Archive/Restore, assignee + label chips (add/remove
  commit immediately), weight/start/due (committed together by `Save changes`)
  and the description textarea, children (open / add / remove), links (open /
  unlink / add with a type), comments stream + composer, history tail
  (`eventSummary` of the last events), `rev`/timestamps footer, `Reload`;
- **new item** — `+ New` opens the same drawer with project, column, title and
  description;
- **empty states** — no project registered ("run `/pi-panel:kanban new "title"`
  from a session"), no items yet, board error banner with `Retry`, and a line
  when item files could not be parsed.

Interactions:

- **drag & drop** (pointer events, no DnD dependency): pointerdown on a card,
  ≥6 px movement starts the drag (a click without movement opens the drawer; a
  click right after a drag is swallowed). While dragging, the pointer picks the
  column by horizontal band and the insertion index by the cards' vertical
  midpoints (the dragged card excluded); the target column shows a drop line,
  the pointer near the board edge auto-scrolls it, and a ghost follows the
  cursor. The drop computes the new `order` with `insertionOrder` (midpoint of
  the new neighbours) and sends `move` with `expectedRev`. In the global view
  the target column is a canonical group, so a drop maps it onto the item's own
  board column and appends to the column tail (`columnDropStatus`); `unknown`
  buckets are never drop targets;
- **keyboard**: `Tab` to a card, `Enter`/`Space` opens it, `h`/`l` (or
  `←`/`→`) move it to the previous/next column and keep focus on it; `Esc`
  closes the drawer (but not while a text field is focused — the host then
  handles it);
- **detail editing**: every edit goes through an RPC and is applied from the
  response; after each write the board and the open item are re-read. The form
  sends only the fields that changed (`patchFromForm`) with `expectedRev`; a
  `conflict` raises a toast + inline notice and reloads the item from disk;
- **live refresh**: the `board` stream keeps the cards current, and a new frame
  re-reads the open drawer while keeping the user's unsaved draft.

## Build

```bash
node /home/sang/.pi/agent/extensions/pi-web/scripts/build-plugin-web.mjs \
  /home/sang/.pi/agent/extensions/pi-panel/pi-web/kanban
```

`web.js` is the built ESM bundle the manifest points at and must stay in the
repository alongside `web.tsx`. The bundle imports only `react` and
`react/jsx-runtime`.

## Tests

```bash
cd /home/sang/.pi/agent/extensions/pi-panel/pi-web/kanban && node --test *.test.ts
```

- `ui.test.ts` — the browser-safe pure model (`ui.ts`): order/insertion math,
  drop plans (`planMove`) for the project and global views, `columnDropStatus`,
  due-date state, relative time, `formFromItem`/`patchFromForm`/`validateForm`,
  `eventSummary`, plus guards that `ORDER_STEP` and `DEFAULT_COLUMNS` still
  match `kanban/model.ts`;
- `rpc.test.ts` — every RPC method against a throwaway kanban root: board views
  (project/global/filters/pools), cwd → project + auto-registration, item view
  (children/parent/links/comments/events), create validation, update/move
  conflicts with `current` + `fields`, clear-with-null, claim/release,
  comment, link/unlink, parent (incl. cycle), archive/restore, and malformed
  params;
- `server.test.ts` — `activate` registers/disposes every method + the stream,
  `paramsFromQuery`, `watchedProjectsOf`, the SSE stream (initial frame, push on
  an external write, dedup on a no-op write, cleanup on close, global scope
  following every board) and `watchset.ts` (board/registry watching, re-arming a
  board that appears later, close).

Note: `node --test *.test.ts` at the `pi-panel` root only collects that
directory's files, so these suites run from this directory (or
`node --test pi-web/kanban/*.test.ts` from `pi-panel`).

## Files

- `plugin.json` — manifest (`piWeb.api: ^1`, `server: server.ts`, `web: web.js`)
- `server.ts` — server facet: RPC registration + `board` SSE stream
- `rpc.ts` — the RPC handlers over `kanban/{store,query,projects,config}`
- `watchset.ts` — watcher set for one stream subscriber (root, boards, boards/*)
- `web.tsx` — browser facet source (launcher button + board panel + drawer)
- `ui.ts` — pure browser-safe model shared by `web.tsx` and the tests
- `web.js` — built browser facet (ESM, shared React external)
- `*.test.ts` — `node:test` suites for the above
- `README.md` — this file
