# pi-panel.kanban — pi-web plugin

Second `pi-web` plugin shipped inside the pi-panel extension (the first is
`../` = `pi-panel.sidebar`). It puts a kanban board into the pi-web page as a
**main view** — replacing the session window (header + chat + composer) while it
is open — and reads/writes the same kanban store the CLI and the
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
defaulting to `resolveKanbanDir()` (`~/.pi/agent/kanban`). There is no
auto-registration and no cwd → project lookup: a project is a logical project a
human maintains, and the panel creates/edits/deletes it explicitly.

`rpc.ts` holds the handlers as pure `(method, params, deps) → result` functions
so tests can drive every method without a daemon. Nothing throws: every reply
is structured, `{ ok: true, … }` or `{ ok: false, code, error }`, and a
`conflict` also carries `current` (the on-disk item) and `fields`.

| method | params | reply |
|---|---|---|
| `board` | `{ scope?: "project"\|"all", project?, filter?: { q?, assignee?, label?, status?, includeArchived? } }` | `{ scope, project, board (BoardView), projects, labels, assignees, filter, actor }` |
| `projects` | `{}` | `{ projects, actor }` |
| `project_create` | `{ name, id?, description?, repos?, paths?, columns?, labels? }` | `{ project }` |
| `project_update` | `{ project, patch: { name?, description?, repos?, paths?, columns?, labels? } }` | `{ project }` |
| `project_delete` | `{ project, force? }` | `{ project, items, trashed }` |
| `item` | `{ project, number }` | `{ view (itemView: children/links/comments/events tail), childItems, parentItem, columns, actor }` |
| `create` | `{ project, title, description?, status?, order?, assignees?, labels?, weight?, startDate?, dueDate?, parent? }` | `{ item }` |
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
- **Views**: an explicit `project` is a project view; without one the RPC
  answers the global overview (`scope: "all"`) unless the caller asks for
  `scope: "project"` with no project (an empty board). A `cwd` in the request
  is ignored — nothing is derived from a directory or a git repository.
- **Project registry**: projects are maintained explicitly. `project_create`
  needs a `name` and keeps an explicit `id` unique (`conflict`); an explicit id
  is slugified (`My Project` → `my-project`, the same rule the tool, the CLI and
  the web dialog use) and `name`/`description` are folded onto one line;
  `project_update` replaces only the fields in its `patch` (`description: null`
  clears it, `columns: []` resets to the five defaults);
  `project_delete` refuses a board that still holds items (`conflict` with
  `items`) unless `force: true`, in which case the board is moved to
  `boards/.trash/<id>-<ts>` (`trashed`) — nothing is dropped silently. That
  move never degrades into a recursive delete: the item count and the decision
  are taken under the board lock, a taken trash name gets a `-2`, `-3`, …
  suffix, and a board that can not be moved fails the call (`lock` / `io`, the
  message says the board is still at `boards/<id>`) with the board, its items
  and its registry entry untouched. A
  project id that is not registered is answered with an empty board
  (`columns: []`) by `board`, and `create` refuses it (`code: "not-found"`).
  The RPC never invents a registry entry on its own.
- **Status validation**: `move` requires `status` to be one of the project's
  own columns (`boardColumns`), otherwise `{ ok: false, code: "invalid", error }`
  listing the available columns.
- **Optimistic concurrency**: `expectedRev` / `base` are passed straight to the
  store, so a stale write fails with `code: "conflict"` + `current`. An explicit
  `expectedRev` that is not a non-negative integer is rejected with
  `code: "invalid"` instead of being ignored.

### SSE stream `board`

`GET /api/plugins/pi-panel.kanban/events/board?scope=project|all&project=&q=&assignee=&label=&status=&includeArchived=1`

Query params are the `board` RPC params flattened; `scope` defaults to `all`
(the global overview), `scope=project&project=<id>` narrows to one board. The stream sends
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
  compact `Kanban` button that calls `host.view.toggle("pi-panel.kanban")` and
  highlights (`aria-pressed`) while the board is the active main view;
- `main` → `pi-panel.kanban` (order 50, title `Kanban`): the board itself as a
  pi-web **main view**. While it is active it replaces the whole session window
  (shell header + chat + composer) and fills the main area at full width; the
  host renders its own chrome above it (title `Kanban` + a `Back to session`
  button, `Escape` also returns to the session, as does picking a session).
  Its id matches the toggle, so the button above opens exactly this view.

The board used to live in the `sidebar.right` dock; it is a main view now (not
both — the dock registration is gone), so the board gets the whole window.

The view is only mounted while it is open, so a closed board costs nothing.

Layout:

- **toolbar row 1** — project select (`All projects` — the default view — plus
  every registered project), `New project`, `⚙` project settings (only while a
  project is selected), a live connection dot (`live` / `reconnecting` /
  `offline`, derived from the last pushed frame — no extra timer), `+ New` and
  `⟳`;
- **toolbar row 2** — search (title + description, 250 ms debounce, capped at
  200 chars), assignee filter, label filter (pools come from the server
  payload), a removable chip per active filter, `Clear` when anything is
  filtered and a `N items · M columns` result count;
- **board** — one column per board column (`doing`/`todo`/`planning`/`idea`/
  `done`, or the project's own `columns`), cards sorted by `order`. The board
  scrolls horizontally while each column scrolls vertically, columns are equal
  height and `288 / 264 / 240 / min(82vw, 320px)` px wide at the
  `1200 / 900 / 640` breakpoints (`columnWidthPx` / `columnWidthCss` in `ui.ts`
  mirror the CSS). A column header is just a tone dot + name + count pill;
  its `+` button (add item to that column) is hover/focus-within only and is
  always visible on touch widths. A 10 px gap between columns (8 px below
  640 px) and a dim card-meta row (due date, weight, children, comments) keep
  the 2-line cards readable;
- **card** — `#number` (or `project#number` in the global view) + optional
  `archived` chip, a 2-line clamped 13 px title, a chip row (labels with a
  colour dot, up to 3 + `+n`, then stacked 18 px initial avatars for the
  assignees, `mine` highlighted) and a meta row: due date (red when overdue,
  amber today/within two days, dimmed in a done column), weight (`w3`), child
  count, comment count;
- **detail drawer (v2: article + property rail)** — a right-hand overlay over a
  scrim (880 px, 780 px ≤ 1100 px, full width ≤ 820 px) laid out like a GitLab
  issue page: the head is only the `#number · project` crumb, `Reload` and
  `Close`; the single scroll container is a grid of **article + 232 px sticky
  property rail** (≤ 820 px the rail folds into a collapsible `PROPERTIES` block
  above the article). The article is the 20 px title, a meta row (status chip =
  native select inside a pill, Claim/Release, `archived` chip, Archive/Restore),
  the **markdown-rendered description** (`parseMarkdown()` in `ui.ts` → React
  elements, no innerHTML), Children (progress bar `done/total` + open / add /
  remove), Links (open / unlink / add with a type), the comment thread (24 px
  avatar, author, age, markdown body) with the comment composer at its bottom
  and a collapsed `<details>` History tail. The rail holds Assignees, Labels,
  Fields (Weight / Start / Due / Parent) and the `rev`/timestamps footer.
  **Nothing is a form by default**: every value is display state (text, tone
  chip, avatar, `—` when empty) and clicking it opens one inline editor
  (title input, description textarea with Save/Cancel, weight/date/parent
  inputs, a multi-select popover for assignees/labels with one `Apply` = one
  RPC). Enter/blur commits through `validateForm` + `patchFromForm` +
  `expectedRev` (Escape cancels and returns focus; an invalid value keeps the
  editor open with a hint), the patch is always computed against the last
  server read so a single-field edit never reverts someone else's change. The
  comment textarea is the only permanent text field;
- **new item** — `+ New` (or a column's `+`, which preselects that column)
  opens the same drawer with project, column (tone dot + name), title and
  description;
- **project dialog** — `New project` (name, optional id, description, repos one
  per line, local paths one per line, columns as `id | Name | canonical | done`
  lines) and `⚙` settings for the selected project. The id accepts any text and
  shows the slug it will be saved under (`my-project`), like the tool/CLI/RPC;
  the repos textarea shows `remote ?? path` per line but an untouched line
  keeps the `path`/`branch` it does not display, so editing a project never
  drops them. `Delete project` on a
  project that still holds items first answers `conflict` with the item count:
  the dialog shows `Delete project (N items)`, which sends `force: true` and
  moves the board to `boards/.trash/`;
- **empty states** — no projects yet ("Create your first project" + a
  `New project` button), a deleted/unknown selected project, no items yet, a
  filter that matches nothing ("No items match your filters" + `Clear filters`),
  a board error banner with `Retry`, a line when item files could not be parsed,
  and a 5-column skeleton for the first board load. `emptyStateOf()` in `ui.ts`
  decides between them (the global overview drops empty columns, a project
  board keeps them, so a filtered-out board is detected in both shapes; an
  empty project board keeps rendering its columns so the `+` buttons stay
  reachable). A `boards/<id>/` directory with no registry entry is never listed —
  the registry is the only source of projects — but its data stays on disk;
  registering the same id again (`project_create { name, id }`,
  `/pi-panel:kanban project new <name> --id <id>`) re-attaches that board with
  its items.
- **dialogs own Escape** — every drawer (detail, new item, project new/settings)
  is `role="dialog" aria-modal="true"` and takes focus on open, so the host's
  Escape (`escapeIsFree` yields to `[aria-modal="true"]`) closes only the
  drawer instead of leaving the kanban main view; Escape inside a text field is
  left alone (an inline editor cancels itself and returns focus to the value it
  was opened from, a popover closes itself and stops the event) and the
  `Close`/`Cancel` buttons still work. Clicking the scrim also closes the
  drawer — except while the open drawer holds unsaved edits (an open inline
  editor or popover, a new item's title/description, a project form), where the
  click is ignored so a draft is never dropped silently (`onDirtyChange`).

Theme:

- every colour is a **host CSS variable** (`--bg`, `--bg-elev`, `--bg-elev-2`,
  `--bg-hover`, `--bg-active`, `--border*`, `--text*`, `--accent*`, `--amber*`,
  `--red*`, `--blue`, `--purple`, `--scrollbar-thumb`, `--shadow-pop`,
  `--shadow-sheet`, `--mono`, `--sans`, `--radius-sm`), so the board follows
  `<html data-theme>` (Auto / Dark / Light in the pi-web chrome) with no JS of
  its own; `ui.test.ts` fails on any literal colour outside the `--kb-*` block
  and on a `var(--x, fallback)` that would shadow the theme;
- the layer order is **canvas `--bg` → column → card**, one 1px border and a
  very low shadow per layer. The light theme's elev tokens go the other way, so
  `:root[data-theme="light"] .pi-kanban` swaps the two (`--kb-col-bg: var(--bg-elev-2)`,
  `--kb-card-bg: var(--bg-elev)`); the plugin-local block is only the column
  width/radii/drawer width, the card shadows and the scrim;
- column and label dots are semantic buckets (`columnTone` / `labelTone` in
  `ui.ts`: `accent` / `amber` / `blue` / `purple` / `red` / `dim`), mapped to
  `--accent`, `--amber`, `--blue`, `--purple`, `--red` and the neutral
  `--kb-dot-dim`. `--kb-dot-dim` is the host `--text-faint` in both themes (no
  lighter override): a 6 px dot is a non-text indicator and has to clear 3:1 on
  every surface it sits on (`#5a6574` light → 5.22:1 on a column, 5.92:1 on a
  card, 4.72:1 on a chip; `#788494` dark → 4.83:1 / 4.51:1 / 3.82:1), and
  `ui.test.ts` computes those ratios. A label's bucket is a stable FNV-1a hash
  of its lowercase name, so the same label keeps its dot in every project and
  both themes, and the chip text always stays `--text-dim` on `--bg-active`
  (≥ 5.9:1 dark, ≥ 7.0:1 light);
- `prefers-reduced-motion: reduce` drops the skeleton pulse and the transitions.

Interactions:

- **drag & drop** (pointer events, no DnD dependency): pointerdown on a card,
  ≥6 px movement starts the drag (a click without movement opens the drawer; a
  click right after a drag is swallowed). While dragging, the source card stays
  in place dimmed, the pointer picks the column by horizontal band and the
  insertion index by the cards' vertical midpoints (the dragged card excluded),
  the target column gets a ring + a drop line at the insertion slot (column
  tail included), the pointer near the board edge auto-scrolls it, and a ghost
  follows the cursor. The drop computes the new
  `order` with `insertionOrder` (midpoint of the new neighbours) and sends
  `move` with `expectedRev`. In the global view the target column is a
  canonical group, so a drop maps it onto the item's own board column and
  appends to the column tail (`columnDropStatus`); `unknown` buckets are never
  drop targets;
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
  `eventSummary`, the project form helpers (`PROJECT_ID_PATTERN`,
  `reposToText`/`reposFromText`, `pathsToText`/`pathsFromText`,
  `columnsToText`/`columnsFromText`, `projectFormFromProject`,
  `projectPatchFromForm` (incl. keeping the repos fields the textarea does not
  show), `validateProjectForm`, `projectIdPreview`), the redesign helpers
  (`hash32`/`labelTone`/`columnTone` tone buckets, `columnWidthPx`/
  `columnWidthCss` breakpoints, `normalizeQuery`/`activeFilterCount`/
  `hasActiveFilters`, `boardItemCount`, `emptyStateOf` for both payload shapes,
  `shortActor`/`avatarInitial`, `childProgress`), the detail-drawer helpers
  (`parseMarkdown`/`parseMarkdownInline` for the GFM subset, `safeUrl` scheme
  filtering, `dueLabel`, `isoDateTime`, `toggleValue`, `drawerWidthCss` /
  `drawerRailOpen` breakpoints), linear-time guards for the markdown parser (a
  200k-char description of stray `[` parses in tens of milliseconds: the inline
  probe is bounded and its `]`/`)` lookaheads memoised), plus guards that
  `ORDER_STEP`, `DEFAULT_COLUMNS` and `slugifyProjectId` still match
  `kanban/model.ts`; a source check that every drawer in `web.tsx` (and the
  built `web.js`) is a `role="dialog" aria-modal="true"` modal; a style
  contract (host variables only, no literal colour outside the `--kb-*` block,
  a dot rule per tone, both themes' layer flip, the 1200/900/820/640 breakpoints,
  40 px touch targets, reduced motion); a v2 drawer contract (no
  `dangerouslySetInnerHTML` in `web.tsx` or `web.js`, the 232 px rail column
  matching its hairline gradient, the 880/780/100 % detail widths on both the
  drawer and its loading skeleton, the rail never being a scroll container, and
  the article/rail/popover class names); and a `web.tsx`/`web.js` marker list
  that keeps every interaction (project select, filters, Claim/Release, Archive,
  children, links, comments, history, drag, tail) and the new class names in
  both the source and the built bundle;
- `rpc.test.ts` — every RPC method against a throwaway kanban root: board views
  (project/global/filters/pools, no cwd lookup), project CRUD
  (create/update/delete incl. duplicate id, force + trash, broken item files),
  item view (children/parent/links/comments/events), create validation,
  update/move conflicts with `current` + `fields`, clear-with-null,
  claim/release, comment, link/unlink, parent (incl. cycle), archive/restore,
  and malformed params;
- `server.test.ts` — `activate` registers/disposes every method + the stream,
  `resolveKanbanDeps`, `paramsFromQuery` (global default),
  `watchedProjectsOf`, the SSE stream (initial frame, push on an external write,
  dedup on a no-op write, cleanup on close, global scope following every board)
  and `watchset.ts` (board/registry watching, re-arming a board that appears
  later, close).

Note: `node --test *.test.ts` at the `pi-panel` root only collects that
directory's files, so these suites run from this directory (or
`node --test pi-web/kanban/*.test.ts` from `pi-panel`).

## Files

- `plugin.json` — manifest (`piWeb.api: ^1`, `server: server.ts`, `web: web.js`)
- `server.ts` — server facet: RPC registration + `board` SSE stream
- `rpc.ts` — the RPC handlers over `kanban/{store,query,projects,config}`
- `watchset.ts` — watcher set for one stream subscriber (root, boards, boards/*)
- `web.tsx` — browser facet source (launcher button + board main view + drawer)
- `ui.ts` — pure browser-safe model shared by `web.tsx` and the tests (order
  math, form diffs, plus the redesign's tone buckets, column-width breakpoints,
  filter/empty-state helpers and avatar initials)
- `web.js` — built browser facet (ESM, shared React external)
- `*.test.ts` — `node:test` suites for the above
- `README.md` — this file
