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
| `delete` | `{ project, number, force?, base?, expectedRev? }` | `{ item, cleaned, comments }` |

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
- **Close / reopen is `archive`**: closing an item is the store's `archived`
  flag (the wire and the files keep saying `archived`, the UI says
  *Close* / *Closed* / *Reopen*). `archive { archived: true }` hides the item
  from `board` (unless `filter.includeArchived`), keeps every field and can be
  undone with `archived: false`.
- **Delete is guarded** (`delete`, same shape as `archive`): an item that is not
  closed is refused with `code: "not-archived"` (carrying `current` +
  `fields: ["archived"]`, zero writes — the store never touches the file) unless
  `force: true` is passed; only an explicit `true` forces it (`force: 1`,
  `force: "true"` are ignored). The reply carries the deleted `item`, the
  `comments` count that was removed with it and `cleaned`: every other item
  whose `parent` or `links` pointed at it, rewritten with a bumped `rev` and its
  own `parent` / `unlink` event (`{ number, parent?, links? }` per entry) — no
  dangling reference is left behind. The number is never reused (`nextNumber`
  is written back) and the item's history stays in `events.jsonl` (the `delete`
  event). A missing item — and an unreadable item file, which is never deleted —
  answers `code: "not-found"`; `expectedRev` / `base` guard the item itself
  plus `parent`, `comments` and `links` (`code: "conflict"` + `current` +
  `fields`). Once it is deleted, `item` answers `not-found`.
- **`board` and closed items**: `filter.includeArchived: true` shows closed
  items (`archived: true` on the card). Without it a column carries
  `closed: N` when it hides closed items (counted among the items matching every
  other filter), so the board can say "this column has 2 closed items" instead
  of silently dropping them. The global overview drops empty columns, so it only
  counts closed items on columns that still show one.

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

- **toolbar** — one `.pi-kanban-bar` holding the wide board's two rows (a
  `.pi-kanban-bar-break` span forces the wrap at 821 px and above; a phone drops
  it and re-orders the same children into one row):
  - *row 1* — project select (`All projects` — the default view — plus every
    registered project), `New project`, `⚙` project settings (only while a
    project is selected), a live connection dot (`live` / `reconnecting` /
    `offline`, derived from the last pushed frame — no extra timer), `+ New` and
    `⟳` (the three tools carry `data-kb-wide-only`: they live in the filters
    sheet on a phone);
  - *row 2* (`.pi-kanban-filters`, the same DOM the mobile filters sheet shows)
    — search (title + description, 250 ms debounce, capped at 200 chars),
    assignee filter, label filter (pools come from the server payload), a
    removable chip per active filter, `Clear` when anything is filtered, a
    `Show closed` toggle (`aria-pressed`: sends `filter.includeArchived` to the
    board RPC and `includeArchived=1` to the stream, so the board refetches and
    the stream re-opens) and a `N items · M columns` result count.
    `Show closed` is its own state, not a `BoardFilter`: it is not part of the
    query text, not counted by `activeFilterCount` and `Clear` leaves it alone;
- **board** — one column per board column (`doing`/`todo`/`planning`/`idea`/
  `done`, or the project's own `columns`), cards sorted by `order`. The board
  scrolls horizontally while each column scrolls vertically, columns are equal
  height and `288 / 264 / 240 / min(82vw, 320px)` px wide at the
  `1200 / 900 / 640` breakpoints (`columnWidthPx` / `columnWidthCss` in `ui.ts`
  mirror the CSS). A column header is just a tone dot + name + count pill;
  while the column hides closed items (and `Show closed` is off) a `+N closed`
  chip sits next to the count and clicks straight to `Show closed`. Its `+`
  button (add item to that column) is hover/focus-within only and is
  always visible on touch widths. A 10 px gap between columns (8 px below
  640 px) and a dim card-meta row (due date, weight, children, comments) keep
  the 2-line cards readable;
- **card** — `#number` (or `project#number` in the global view) + optional
  `closed` chip, a 2-line clamped 13 px title, a chip row (labels with a
  colour dot, up to 3 + `+n`, then stacked 18 px initial avatars for the
  assignees, `mine` highlighted) and a meta row: due date (red when overdue,
  amber today/within two days, dimmed in a done column), weight (`w3`), child
  count, comment count. On hover (and `focus-within`) the card also shows its
  **quick actions** — `Close` / `Reopen` (whichever the item is) and a red
  `Delete…` — pinned to the card's top-right corner; below 820 px and on touch
  they become the card's own last row, always visible and 40 px tall, so a
  card's centre never lands on a button. They never open the drawer and never
  start a drag (`stopPropagation` on pointerdown/click), carry an `aria-label`
  with the item key and title, and send `archive { expectedRev }` or open the
  delete confirmation. Each card sits in a `.pi-kanban-card-row` next to its
  mobile-only `⋮` (`.pi-kanban-card-more`, a sibling — never a button inside the
  card's `role="button"` box) that opens the move sheet;
- **detail drawer (v2: article + property rail)** — a right-hand overlay over a
  scrim (880 px, 780 px ≤ 1100 px, full width ≤ 820 px) laid out like a GitLab
  issue page: the head is only the `#number · project` crumb, `Reload` and
  `Close`; the single scroll container is a grid of **article + 232 px sticky
  property rail** (≤ 820 px the rail folds into a collapsible `PROPERTIES` block
  above the article). The article is the 20 px title, a meta row (status chip =
  native select inside a pill, Claim/Release, `closed` chip, **`Close` /
  `Reopen`** — the store's `archived` flag, the title says so — and a red
  **`Delete…`**),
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
  `New project` button), a deleted/unknown selected project, no items yet (with
  a `Show closed` shortcut next to `+ New`), **all items closed** ("All N items
  are closed" + `Show closed`, instead of a misleading "No items yet"; the count
  comes from `columns[].closed`, so it shows on a project board — the global
  overview drops empty columns and cannot count them), a
  filter that matches nothing ("No items match your filters" + `Clear filters`),
  a board error banner with `Retry`, a line when item files could not be parsed,
  and a 5-column skeleton for the first board load. `emptyStateOf()` in `ui.ts`
  decides between them (the global overview drops empty columns, a project
  board keeps them, so a filtered-out board is detected in both shapes; an
  empty project board keeps rendering its columns so the `+` buttons stay
  reachable; `all-closed` is checked before "no items" because `closed` is
  already counted among the items that match the other filters). A
  `boards/<id>/` directory with no registry entry is never listed —
  the registry is the only source of projects — but its data stays on disk;
  registering the same id again (`project_create { name, id }`,
  `/pi-panel:kanban project new <name> --id <id>`) re-attaches that board with
  its items.
- **deleting an item asks first** — the card's `Delete…` opens a modal
  (`role="dialog" aria-modal="true"`, `aria-labelledby` / `aria-describedby`,
  `.pi-kanban-modal`): `Cancel` takes the initial focus and gets it back
  (focus returns to the trigger) on close, Escape / the scrim / `Cancel` all
  cancel, and the red `Delete anyway` key sends `delete` with the card's
  `expectedRev`. An item that is not closed is called out in the dialog ("This
  item is not closed — Delete anyway removes it with force.") and is deleted
  with `force: true`; a closed one is deleted without force. Inside the drawer
  the question is asked **inline** (`role="alert"`, `.pi-kanban-confirm`, same
  wording / `Cancel` + `Delete item`) so the item stays on screen behind it;
  Escape cancels the question and keeps the drawer (the drawer reports the open
  confirmation through `onConfirmChange`, so the panel's Escape handler yields
  to it), `Cancel` returns focus to the `Delete…` button, and the open
  confirmation counts as a draft — a scrim click can not close the drawer
  half-way through the question. On success the drawer closes, the board is
  refetched and a toast names the deleted key; a failure is rendered inside the
  confirmation and reported through the usual notice + toast. A `conflict` (the
  item moved on — another tab, an agent, the CLI — while the question was open)
  does not loop: the RPC failure carries the store's on-disk `current` item, the
  card's modal replaces its snapshot with it (current rev, closed flag, title,
  so the very next press goes through without Cancel + re-open; the drawer
  rebuilds its actions from the reloaded item) and `not-found` closes the
  dialog.
- **an item deleted elsewhere closes its drawer** — `loadItem` receiving
  `not-found` (the item was deleted here or by an agent/CLI) closes the drawer
  and toasts `… is gone — it was deleted` instead of keeping stale data on
  screen (`item` answers `not-found` for a deleted item, and a pushed frame
  re-reads the open item).
- **dialogs own Escape** — every drawer (detail, new item, project new/settings)
  is `role="dialog" aria-modal="true"` and takes focus on open, and so is the
  delete modal, so the host's
  Escape (`escapeIsFree` yields to `[aria-modal="true"]`) closes only the
  drawer instead of leaving the kanban main view; Escape inside a text field is
  left alone (an inline editor cancels itself and returns focus to the value it
  was opened from, a popover closes itself and stops the event) and the
  `Close`/`Cancel` buttons still work. Escape priority: the delete modal first,
  then an open confirmation inside the drawer (it cancels itself), and only
  then the drawer. The two mobile bottom sheets (move / filters) own Escape in
  the **capture** phase and stop it, so they close without closing a drawer
  under them. Clicking the scrim also closes the
  drawer — except while the open drawer holds unsaved edits (an open inline
  editor or popover, a new item's title/description, a project form, an open
  delete confirmation), where the
  click is ignored so a draft is never dropped silently (`onDirtyChange`).

### Mobile board (≤ 820 px, 390×844 portrait)

The 820 px breakpoint is the host's `MOBILE_LAYOUT_QUERY`, the drawer's rail
breakpoint and `MOBILE_LAYOUT_BREAKPOINT_PX` in `ui.ts` — one number, three
surfaces. Below it the board switches to `data-kanban-layout="mobile"`; a wide
board keeps `wide` and is unchanged (the wide toolbar is still 92 px = 47 + 45),
and every mobile-only node is `display: none` above the breakpoint:

- **one-row toolbar** — project select · search · `+ New` · filters · live dot
  (57 px instead of 157 px). `New project`, `⚙` and `⟳` (`data-kb-wide-only`),
  the filter selects, the chips, `Clear` and the result count move into the
  **filters sheet**: `.pi-kanban-filterbtn` (funnel + `activeFilterCount` badge)
  sets `data-kanban-filters="open"` on `.pi-kanban`, and the very same
  `.pi-kanban-filters` container becomes a bottom sheet (`role="dialog"
  aria-modal="true"`, `aria-labelledby`, `tabIndex={-1}` + focus, Escape in the
  capture phase, backdrop click, `Done` / `Clear filters`). The two `<select>`s
  are rendered **once** — the sheet never copies them — plus labels, a `Show
  closed items` row and `New project` / `Project settings` / `Refresh board`
  rows. The trigger carries `aria-haspopup="dialog" aria-expanded
  aria-controls` and takes focus back on close;
- **column strip** — `.pi-kanban-cols-nav` (`role="group"`, `aria-label="Board
  columns"`) lists every column as a 44 px tab: tone dot + name + count. The
  current tab is `aria-current="true"` (accent underline) and the current column
  gets `data-active="true"`; tapping a tab scrolls the board to it
  (`columnScrollLeft`), a swipe scrolls it back (`columnIndexFromScroll` on a
  rAF-throttled `scroll` listener), and the position is announced through a
  visually hidden `aria-live="polite"` span (`columnPositionLabel`, e.g.
  `Todo — column 2 of 6`). The strip keeps the active tab in view when it
  scrolls;
- **one column per swipe** — ≤ 820 px the board gets `scroll-snap-type: x
  proximity` + `scroll-padding-left: 8px` + `overscroll-behavior-x: contain`; ≤
  640 px it hardens to `x mandatory`, and every column is `scroll-snap-stop:
  always` so a flick never skips one. The column width is unchanged
  (`min(82vw, 320px)` on a phone, 240 px at 641–820) and the 54 px peek of the
  next column is the only "there is more" hint — the scrollbars are hidden;
- **cards** — `min-height: 64px`, padding 11/12, title 14.5/1.4 (3 lines), meta
  11.5 px, labels 20 px, column `+` 40×40, and `touch-action: pan-x pan-y` so
  iOS keeps the horizontal pan;
- **no touch drag: the move sheet** — a `pointerType === "touch"` press never
  starts the pointer drag (the browser cancels it anyway and the board needs the
  pan). Instead `⋮` on the card — or resting a finger on it for 450 ms
  (`LONG_PRESS_MS`, 8 px slop, a short `navigator.vibrate`) and **lifting it** —
  opens `[data-kanban-sheet="move"]`: a bottom sheet (`role="dialog"
  aria-modal="true"`, `aria-label="Move <key>"`) listing the columns from
  `moveTargets()` (current column `aria-current="true"` + disabled + ✓, the
  `unknown` bucket skipped, a column with no matching status disabled), then
  `Open details`, `Close` / `Reopen` and a red `Delete…`. One tap sends the same
  `move` RPC as a drop (`expectedRev`), toasts `#9 → Done`, closes the sheet and
  scrolls to the target column; `Delete…` hands over to the board's confirm
  modal. **The sheet opens on the release, never on the timer while the finger
  is still down**: a row mounted under a resting finger receives the click the
  browser synthesizes when that finger lifts (measured: it moved the item two
  columns over and closed the sheet). The 450 ms timer only arms the press,
  `pointerup` opens it, and the lift's own click is swallowed by a one-shot
  **capture-phase** guard (`swallowLiftClick`) that disarms on the first click,
  after 600 ms, or — the important part — on the next `pointerdown`/`touchstart`,
  so a real tap on a row right after the sheet opens is never eaten. Focus: the
  sheet takes it, Escape closes **only** the sheet (capture phase, so a drawer
  underneath stays) and focus goes back to the `⋮` with `preventScroll`
  (returning it must not drag the board back to the old column). After a move it
  **tries to** hand focus to the target column's tab (the `⋮` is leaving with
  the card); when that cannot happen focus falls back to the page. Known
  limitation: the handover is only made while `document.activeElement ===
  document.body` in the rAF tick after the move, so it lands in roughly 3 of 4
  runs (measured ≈ 71%) — a miss leaves focus on the page rather than on a
  detached node, and the strip and the toolbar stay keyboard operable.
  A sheet whose item disappears (deleted elsewhere) closes itself. Desktop and
  pen drag are untouched;
- **detail drawer = full-screen sheet + fixed bottom action bar** — pure CSS on
  the v2 structure: `.pi-kanban-drawer` becomes `position: fixed; inset` with
  `height: 100dvh` (and `var(--app-h)` while `html.keyboard-open`), so it covers
  the host's `Back to session` header, and `padding-top:
  env(safe-area-inset-top)`. The existing `.pi-kanban-detail-meta` row becomes
  the fixed bottom bar (`position: fixed; bottom: 0`, `z-index: 41`, same
  `--app-h` lift) — **no DOM is copied**: the status chip, Claim/Release,
  `closed` chip, `Close`/`Reopen` and `Delete…` are all 44 px and always in
  reach, and `.pi-kanban-drawer-body.pi-kanban-detail-body` gets a 96 px +
  safe-area `padding-bottom` / `scroll-padding-bottom` so the last block and the
  composer clear it. New item and project forms inherit the fixed drawer;
- **reading comfort** — title 19 px, description 15.5/1.65, comments 15/1.6,
  comment author 13 px, code 13/1.55, `PROPERTIES` summary 44 px, the rail
group pencils (`.pi-kanban-rail-edit`, 20 px on a pointer device) 44×44, inline
  editors 40 px. The composer textarea is 16 px (`min-height: 88px`, `enterKeyHint`,
  scrolls itself into view on focus) — it used to lose to
  `.pi-kanban-composer .pi-kanban-textarea { font-size: 12.5px }`, which made
  iOS Safari zoom on focus;
- **no 300 ms delay / no tap highlight** — `.pi-kanban {
  -webkit-tap-highlight-color: transparent }` and `touch-action: manipulation`
  on every control, `overscroll-behavior: contain` on the board and the sheets.
  At 390×844 `document.scrollWidth === innerWidth` in every state (board, both
  sheets, drawer, delete modal).

New classes: `.pi-kanban-sr`, `.pi-kanban-bar-break`, `.pi-kanban-filters`,
`.pi-kanban-cols-nav`, `.pi-kanban-cols-tab`, `.pi-kanban-filterbtn`,
`.pi-kanban-filterbtn-badge`, `.pi-kanban-card-row`, `.pi-kanban-card-more`,
`.pi-kanban-sheet*` (`-scrim`, `-grip`, `-head`, `-title`, `-sub`, `-body`,
`-label`, `-sep`, `-row`, `-foot`). New data attributes: `data-kanban-layout`,
`data-kanban-filters`, `data-kb-wide-only`, `data-kanban-sheet`,
`data-kanban-sheet-row`, `data-kanban-sheet-column`, `data-active`.

Pure helpers in `ui.ts`: `MOBILE_LAYOUT_BREAKPOINT_PX`, `isMobileLayout`,
`boardGapPx`, `columnIndexFromScroll`, `columnScrollLeft`,
`columnPositionLabel`, `moveTargets` (`MoveTarget`).

Theme:

- every colour is a **host CSS variable** (`--bg`, `--bg-elev`, `--bg-elev-2`,
  `--bg-hover`, `--bg-active`, `--border*`, `--text*`, `--accent*`, `--amber*`,
  `--red*`, `--blue`, `--purple`, `--scrollbar-thumb`, `--shadow-pop`,
  `--shadow-sheet`, `--mono`, `--sans`, `--radius-sm`), so the board follows
  `<html data-theme>` (Auto / Dark / Light in the pi-web chrome) with no JS of
  its own; `ui.test.ts` fails on any literal colour outside the `--kb-*` block
  and on a `var(--x, fallback)` that would shadow the theme. The only variable
  the mobile rules read beyond that list is the host's `--app-h`, and only
  under `html.keyboard-open` (the host sets both together), which is why it is
  in `HOST_TOKENS` with no fallback;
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
- `prefers-reduced-motion: reduce` drops the skeleton pulse and the transitions
  (the new closed chip / card action / toggle transitions included);
- the closed chip, the card quick actions, the `Show closed` toggle, the delete
  modal and the inline confirmation use only those tokens too (`--text-dim` on
  `--bg-active` for the chip, `--red-text` / `--red-soft` / `--red-border` for
  the danger keys, `--amber-soft` + `--amber-border` for the "not closed"
  warning, `--bg-elev` + `--shadow-sheet` for the modal), so they follow the
  theme with no extra colour of their own.

Interactions:

- **drag & drop** (pointer events, no DnD dependency): pointerdown on a card,
  ≥6 px movement starts the drag (a click without movement opens the drawer; a
  click right after a drag is swallowed). A **touch** pointer never drags: it
  goes to the 450 ms long-press / move sheet described above, so a phone can
  move a card at all and the board keeps its horizontal pan. While dragging, the
  source card stays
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
  handles it), a key press on one of the card's quick actions belongs to that
  button (the card only reacts to its own keydown);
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
  `hasActiveFilters`, `boardItemCount`, `closedCountOf`, `emptyStateOf` for both
  payload shapes and the all-closed case, `shortActor`/`avatarInitial`,
  `childProgress`), the detail-drawer helpers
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
  44 px touch targets, reduced motion); a v2 drawer contract (no
  `dangerouslySetInnerHTML` in `web.tsx` or `web.js`, the 232 px rail column
  matching its hairline gradient, the 880/780/100 % detail widths on both the
  drawer and its loading skeleton, the rail never being a scroll container, and
  the article/rail/popover class names); a close/delete contract (`showClosed`
  is its own state and not a `BoardFilter`, the board RPC sends
  `filter.includeArchived` and the stream `includeArchived=1`, the pressed
  toggle / closed chip / card action / modal / inline-confirm rules exist, the
  card actions are hover-revealed, always visible at ≤ 820 px and 40 px tall,
  reduced motion covers their transitions, the card keydown ignores its
  buttons, `loadItem` handles `not-found`); the delete modal is checked to be a
  `role="dialog" aria-modal="true"` dialog as well; a **mobile board contract**
  (`isMobileLayout`/`boardGapPx` at the 820/640 edges, `columnIndexFromScroll`
  ↔ `columnScrollLeft` round-trip one column per swipe, `columnPositionLabel`,
  `moveTargets` for the project and global views incl. the `unknown` bucket and
  a column with no canonical match, and the source/CSS rules for the one-row
  toolbar, the column strip, `scroll-snap-stop: always`, the `x mandatory` phone
  snap, the 64 px cards, the full-screen drawer with its fixed `detail-meta`
  bar, the 16 px composer, the 15.5/1.65 body text, the `--app-h` keyboard lift,
  the 44 px rail-group pencil, the sheet keyframes/reduced motion, and that the
  two filter selects are rendered once and no button was nested inside the card),
  plus a dedicated **long-press contract** test (the 450 ms timer only arms the
  press, `pointerup` opens the sheet, the capture click guard and its `disarm`,
  the slop/`pointercancel` cancels, and the focus handoff after a move); and a `web.tsx`/`web.js`
  marker list that keeps every interaction (project select, filters,
  Claim/Release, Close/Reopen, children, links, comments, history, drag, tail,
  Show closed, Delete…, the column strip, the sheets and the card `⋮`) and the
  new class names in both the source and the built bundle;
- `rpc.test.ts` — every RPC method against a throwaway kanban root: board views
  (project/global/filters/pools, no cwd lookup), project CRUD
  (create/update/delete incl. duplicate id, force + trash, broken item files),
  item view (children/parent/links/comments/events), create validation,
  update/move conflicts with `current` + `fields`, clear-with-null,
  claim/release, comment, link/unlink, parent (incl. cycle), archive/restore,
  delete (the `not-archived` guard + `force`, a closed item going without
  force, `cleaned` child/link repair, `expectedRev`/`base` conflicts on the
  item's own fields plus `parent`/`comments`/`links`, `not-found`, param
  validation, and that the number is not reused), and malformed params;
- `server.test.ts` — `activate` registers/disposes every method + the stream,
  `resolveKanbanDeps`, `paramsFromQuery` (global default),
  `watchedProjectsOf`, the SSE stream (initial frame, push on an external write,
  dedup on a no-op write, cleanup on close, global scope following every board)
  and `watchset.ts` (board/registry watching, re-arming a board that appears
  later, close).

Note: `node --test *.test.ts` at the `pi-panel` root only collects that
directory's files, so these suites run from this directory (or
`node --test pi-web/kanban/*.test.ts` from `pi-panel`).

Mobile verification (headless Chromium against the isolated 7794 daemon in
`/tmp/kanban-ui-harness`): `node kanban-smoke.mjs` also runs a 390×844 portrait
slice per theme — the real one-row toolbar height, the column strip
(`aria-current` follows a tap and a swipe), `x mandatory` + `scroll-snap-stop:
always`, card size and `⋮`, the touch press opening the move sheet, a `move` RPC
round-trip, the filters sheet (badge / Clear / Escape / backdrop), the
full-screen drawer with its pinned bottom bar, the composer at 16 px, the
`Close`/`Reopen`/`Delete…` path, zero horizontal overflow in every state, and a
≥ 4.5:1 contrast sample in both themes. Screenshots land in
`/tmp/kanban-mobile-shots-v2/`.

## Files

- `plugin.json` — manifest (`piWeb.api: ^1`, `server: server.ts`, `web: web.js`)
- `server.ts` — server facet: RPC registration + `board` SSE stream
- `rpc.ts` — the RPC handlers over `kanban/{store,query,projects,config}`
- `watchset.ts` — watcher set for one stream subscriber (root, boards, boards/*)
- `web.tsx` — browser facet source (launcher button + board main view + drawer)
- `ui.ts` — pure browser-safe model shared by `web.tsx` and the tests (order
  math, form diffs, plus the redesign's tone buckets, column-width breakpoints,
  filter/empty-state helpers, avatar initials and the mobile board's layout
  helpers: `isMobileLayout`, `boardGapPx`, `columnIndexFromScroll`,
  `columnScrollLeft`, `columnPositionLabel`, `moveTargets`)
- `web.js` — built browser facet (ESM, shared React external)
- `*.test.ts` — `node:test` suites for the above
- `README.md` — this file
