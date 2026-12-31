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
| `board` | `{ scope?: "project"\|"all", project?, filter?: { q?, assignee?, label?, status?, includeArchived? } }` | `{ scope, project, board (BoardView), listOptions, projects, labels, assignees, filter, actor }` |
| `projects` | `{}` | `{ projects, actor }` |
| `project_create` | `{ name, id?, description?, repos?, paths?, columns?, labels? }` | `{ project }` |
| `project_update` | `{ project, patch: { name?, description?, repos?, paths?, columns?, board?, labels? } }` | `{ project }` |
| `project_delete` | `{ project, force? }` | `{ project, items, trashed }` |
| `item` | `{ project, number }` | `{ view (itemView: children/links/comments/events tail), childItems, parentItem, columns (deprecated), lists, boardColumns, listOptions, actor }` |
| `create` | `{ project, title, description?, status?, order?, assignees?, labels?, weight?, startDate?, dueDate?, parent? }` | `{ item }` |
| `update` | `{ project, number, patch, base?, expectedRev? }` | `{ item }` |
| `move` | `{ project, number, list \| status, order?, base?, expectedRev? }` | `{ item, note? }` |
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
- **The board is LISTs** (GitLab model). A board renders, in order,
  `[Open] + the label lists of the project's board config + [Closed]`:
  - **Open** = every non-archived item (whatever its labels);
  - a **label list** = the items carrying its label — the four built-in
    `state::todo / state::doing / state::idea / state::done` lists are the state
    columns (`state::done` is the done list);
  - **Closed** = every archived item (the board hides it by default).
  **One item can sit in two lists at once** (Open + its state list) — that is
  the intended GitLab behaviour, so anything that counts cards de-duplicates by
  `project#number` (`boardItemCount` in `ui.ts`, the tool's `list` action).
  Every column of `board.columns` carries `{ id, kind ("label"|"open"|"closed"),
  name (Open/Closed/Doing/…), label? (the full label name), canonical
  (doing/todo/open/closed/…), done, items, closed? }`; a label list whose
  archived items are hidden because the Closed list is off reports them as
  `closed: N` (counted among the items matching every other filter).
- **List Options** are part of the board: `board.listOptions` (`showOpenList`
  default `true`, `showClosedList` default `false`) is the project's board
  config for a project view and the union of every project's for the global
  overview (also mirrored at the top level of the payload). They change through
  `project_update { patch: { board: { showOpenList?, showClosedList?, lists? } } }`:
  a **partial** patch merges onto the stored board (`updateProject`), so setting
  one switch never resets the lists, and the write lands in `projects.json` —
  the root the SSE watcher already watches, so the board stream pushes the new
  frame by itself (there is no extra method and no extra watcher).
- **Views**: an explicit `project` is a project view; without one the RPC
  answers the global overview (`scope: "all"`) unless the caller asks for
  `scope: "project"` with no project (an empty board). A `cwd` in the request
  is ignored — nothing is derived from a directory or a git repository.
- **Project registry**: projects are maintained explicitly. `project_create`
  needs a `name` and keeps an explicit `id` unique (`conflict`); an explicit id
  is slugified (`My Project` → `my-project`, the same rule the tool, the CLI and
  the web dialog use) and `name`/`description` are folded onto one line;
  `project_update` replaces only the fields in its `patch` (`description: null`
  clears it, `columns: []` resets to the five defaults, `board` merges);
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
- **`move` takes a LIST or the `status` alias**: `list` is resolved with
  `listForId` — a list id (`state-doing`), a label (`state::doing`), a short
  name (`doing`), `open` or `closed` — and applied through the store's
  `moveItemToList` in one write (one rev bump, one event): a state list replaces
  the state label of its scope (mutually exclusive), mirrors `status` and
  reopens a closed item; any other label list adds its label with same-scope
  exclusivity and leaves the state alone; `open` reopens (labels untouched) and
  `closed` closes (archived + `closedAt`, labels untouched). `status` is the
  state alias (`doing`, `state::doing`, `planning` → `idea`), validated against
  the board's state labels (`unknown state "…"; state labels: …`), and the
  project's own legacy column ids stay accepted for custom boards. Passing both
  `list` and `status` is `invalid` (no silent precedence), and an unknown list
  answers `unknown list "…" for <project>; lists: open, …, closed`.
  `closedAt` / `archived` are CLOSE semantics: reaching `state::done` never
  closes an item.
- **Optimistic concurrency**: `expectedRev` / `base` are passed straight to the
  store, so a stale write fails with `code: "conflict"` + `current`. An explicit
  `expectedRev` that is not a non-negative integer is rejected with
  `code: "invalid"` instead of being ignored.
- **Close / reopen is `archive`** (and the Closed list): closing an item is the
  store's `archived` flag (the wire and the files keep saying `archived`, the UI
  says *Close* / *Closed* / *Reopen*). `archive { archived: true }` keeps every
  label (GitLab closes without touching labels), stamps `closedAt` and moves the
  card into the Closed list; `archived: false` clears both. Reaching
  `state::done` does NOT close an item — only close/archive does.
- **`create` defaults to `state::todo`**: a `state::*` label in `labels` is the
  state (`labels: ["state::done"]` → `status: "done"`, same-scope exclusivity,
  no `closedAt`); when both `status` and a state label are given the label wins
  and the store says so. `update` keeps `status` as the state alias and `labels`
  as the authority, with same-scope exclusivity applied on write.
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
- **`board` and closed items**: without the Closed list an archived item is
  hidden from every list — a project view still reports it in its state list as
  `closed: N` (counted among the items matching every other filter) so the board
  can say "this list has 2 closed items" instead of silently dropping them, and
  `Show Closed list` (or `filter.includeArchived: true`) is the way in. The
  global overview drops empty columns, so it only counts closed items on
  columns that still show one.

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

### shadcn/ui + Tailwind CSS + lucide (Phase K2)

The board is being migrated onto the **host's** shadcn/ui + kit components, Tailwind
utilities and lucide icons — compiled *into this plugin's own* `web.js` (the
plugin build helper resolves `@/components/*` and the host `node_modules`, and
inlines `web.css` as a compiled Tailwind string; see
`pi-web/PIWEB_PLUGIN_SPEC.md` → **Web facet**). `react*` stays the only external.

What K2 has already moved onto the kit:

| control | before | now |
|---|---|---|
| sidebar launcher `.pi-kanban-action` | hand-written button + CSS pill | kit `Btn` (`variant="outline"`, `rounded-full`, `aria-pressed:` utilities) + lucide `Columns3`; `.pi-kanban-action` is a marker class only |
| toolbar `New project` / `+ New` / `Clear` / `Clear filters` / `Done` / `Retry` | `.pi-kanban-btn` (+ `.primary`) | kit `Btn` (`outline` / `default` / `ghost`) |
| toolbar project settings / refresh / filters / sheet close / notice dismiss | `.pi-kanban-btn.icon` with the text glyphs `⚙` `⟳` `✕` | kit `IconButton` (shadcn `Button` + Radix `Tooltip`, hover-only) + lucide `Settings` / `RefreshCw` / `Funnel` / `X` |
| filter chips' `✕` | text glyph | lucide `X` |
| **List Options** menu | hand-written `role=menu` panel + outside-click/Escape effects + refs | shadcn `DropdownMenu` + `DropdownMenuTrigger` + `DropdownMenuContent` + two `DropdownMenuCheckboxItem`s (Radix supplies `role=menu` / `role=menuitemcheckbox` / `aria-checked` / `aria-expanded` / `aria-controls`, Escape + outside-click dismissal, focus return) |
| every icon | hand-written `<svg>` `Glyph` components | `lucide-react` (`Columns3`, `MessageSquare`, `CornerDownRight`, `Calendar`, `TriangleAlert`, `Search`, `X`, `Plus`, `RefreshCw`, `Pencil`, `Funnel`, `EllipsisVertical`, `SlidersHorizontal`, `Settings`) |

Still hand-written (the remaining K2 work, tracked here so the state is honest):
**cards, columns, the mobile tab strip and sheets, the detail drawer (article +
232 px rail, scoped label/assignee popovers, markdown, comments), the new-item /
project / delete dialogs, the mobile move sheet and filters sheet, the native
`<select>`s and the `.pi-kanban-btn` family those surfaces still use.** The
new-item, project and confirm dialogs live inside `.pi-kanban` on purpose: the
`--kb-*` layout/colour tokens are declared on `.pi-kanban`, so a dialog portaled
to `document.body` would lose them.

How the styling is wired:

- `web.css` — the plugin's Tailwind v4 sheet (`@import "tailwindcss" source(none)`
  + `tw-animate-css` + `shadcn/tailwind.css`), `dark:` keyed on
  `[data-theme="dark"]`, an `@theme inline` **mirror** of the host bridge
  (`pi-web/web/src/styles.css`, kept identical by `web-css.test.ts`; the plugin
  ships no palette), and an explicit `@source` list: `./*.tsx` (this plugin's
  markup) plus **exactly** the host components the plugin imports
  (`ui/{button,tooltip,dropdown-menu}.tsx`, `kit/{Btn,IconButton}.tsx`). Adding a
  shadcn component means adding its file here — `web-shadcn.test.ts` fails
  otherwise.
- `web.tsx` imports it (`import kanbanTw from "./web.css"`) and renders
  `<style data-plugin-css="pi-panel.kanban">{kanbanTw}</style>` next to the
  remaining hand-written `const CSS` (both contributions do this).
- **Provider rule**: the bundle carries its own `radix-ui`, so the shell's
  `TooltipProvider` is a *different* React context — each contribution wraps its
  tree in `<TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>` from
  `@/components/ui/tooltip`. Without it `IconButton` throws
  `Tooltip must be used within TooltipProvider`.
- **Cascade rule**: the compiled utilities live in `@layer utilities`, while the
  remaining hand-written `const CSS` is *unlayered* and therefore wins. A
  migrated control must not keep a legacy class whose rules would override the
  utilities (that is why the list-menu / launcher rules were deleted together
  with their markup). The mobile toolbar rules that used to target
  `.pi-kanban-btn.primary` now target the kit button (`[data-kit="btn"]` /
  `.pi-kanban-new-item`).
- **Raw-colour contract**: `web.css` and the hand-written `const CSS` stay
  literal-free (host tokens only, `var(--x)` without a fallback; the existing
  `--kb-*` block keeps its shadows/scrim). The *compiled* sheet does contain
  Tailwind's own default theme entries (`--color-black` for the vendored
  `bg-black/80` overlays) — that is the framework palette, not the plugin's;
  `web-shadcn.test.ts` asserts every bridged shadcn colour still resolves to a
  host `var(--*)`.
- **Touch targets** for the migrated controls come from the host kit:
  `[data-kit="btn"]` is 30 px on a pointer device and 40 px on a coarse pointer
  (`[data-kit="icon-btn"]` 30/40 px likewise), and the mobile block adds
  `touch-action: manipulation` to the kit buttons.

Layout:

- **toolbar** — one `.pi-kanban-bar` holding the wide board's two rows (a
  `.pi-kanban-bar-break` span forces the wrap at 821 px and above; a phone drops
  it and re-orders the same children into one row):
  - *row 1* — project select (`All projects` — the default view — plus every
    registered project), `New project` (kit `Btn`, `outline`), the project
    settings `IconButton` (`Settings`, only while a project is selected), a live
    connection dot (`live` / `reconnecting` / `offline`, derived from the last
    pushed frame — no extra timer), `+ New` (kit `Btn`, `default`, lucide `Plus` +
    `New`), the **List Options** menu (an `IconButton` — lucide
    `SlidersHorizontal`, `.pi-kanban-listmenu-btn` — as the trigger of a Radix
    `DropdownMenu` of two `DropdownMenuCheckboxItem`s: `Show Open list` /
    `Show Closed list`, `checked` from `board.listOptions`, `data-kanban-listoption`
    hooks; a click writes `project_update { patch: { board } }` so the choice is
    persisted in the project's board config and pushed back over the stream; in
    the global overview both rows are `disabled` with a `select a project` hint,
    because list options belong to a project; `role="menu"`,
    `role="menuitemcheckbox"`, `aria-checked`, `aria-expanded`, `aria-controls`,
    Escape / outside click and the focus return all come from Radix) and a refresh
    `IconButton` (`RefreshCw`). `New project`, the settings button, the List
    Options trigger and refresh carry
    `data-kb-wide-only`: on a phone they live in the filters sheet;
  - *row 2* (`.pi-kanban-filters`, the same DOM the mobile filters sheet shows)
    — search (title + description, 250 ms debounce, capped at 200 chars),
    assignee filter, label filter (the pool comes from the server payload; the
    `state::*` labels are grouped first under `State`, the rest under `Labels`),
    a removable chip per active filter, `Clear` when anything is filtered, and a
    `N items · M lists` result count (`N` de-duplicated: an item in the Open list
    and in its state list counts once). The old `Show closed` toggle is gone —
    the List Options menu is what switches the Closed list now, and list options
    are not a `BoardFilter`: they are not part of the query text, not counted by
    `activeFilterCount` and `Clear` leaves them alone. The global overview has no
    board config of its own, so there the Closed list entry falls back to a local
    `filter.includeArchived` toggle (the board RPC and the stream get
    `includeArchived`), exactly the old inline behaviour;
- **board** — one column per rendered LIST (`view.board.columns`:
  `[Open?] + the project's label lists + [Closed?]`, each
  `data-kanban-column="<list id>" data-kanban-list="<label|open|closed>"`),
  cards sorted by `order`. The board
  scrolls horizontally while each column scrolls vertically, columns are equal
  height and `288 / 264 / 240 / min(82vw, 320px)` px wide at the
  `1200 / 900 / 640` breakpoints (`columnWidthPx` / `columnWidthCss` in `ui.ts`
  mirror the CSS). A column header is a tone dot (`listTone`: Open blue, Closed
  dim, `state::*` by state, any other label hashed) + the short name
  (`Open`/`Doing`/`Todo`/`Idea`/`Done`/`Closed`, the tooltip gives the full
  `state::doing`) + count pill; while a label list hides closed items a
  `+N closed` chip sits next to the count and clicks straight to the Closed list
  (`showClosedList: true` for a project, the local `includeArchived` in the
  global overview). Its `+` button (add item to that list) is hover/focus-within
  only and is always visible on touch widths; the Closed list has no `+` and a
  `+` on a state list presets that state (a `+` on another label list presets its
  label, one on Open leaves `state::todo`). A 10 px gap between columns (8 px below
  640 px) and a dim card-meta row (due date, weight, children, comments) keep
  the 2-line cards readable;
- **card** — `#number` (or `project#number` in the global view) + optional
  `closed` chip, a 2-line clamped 13 px title, a chip row (labels up to 3 + `+n`,
  then stacked 18 px initial avatars for the
  assignees, `mine` highlighted) and a meta row: due date (red when overdue,
  amber today/within two days, dimmed in a done column), weight (`w3`), child
  count, comment count. A scoped label chip (`state::doing`, `priority::high`)
  reads GitLab style as two segments — a dim scope (`state`), `::` and the name
  in the label's tone; a plain label keeps its dot + text. On hover (and
  `focus-within`) the card also shows its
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
  above the article). The article is the 20 px title, a meta row (Claim/Release,
  `closed` chip, **`Close` / `Reopen`** — the store's `archived` flag, the title
  says so — and a red **`Delete…`**),
  the **markdown-rendered description** (`parseMarkdown()` in `ui.ts` → React
  elements, no innerHTML), Children (progress bar `done/total` + open / add /
  remove), Links (open / unlink / add with a type), the comment thread (24 px
  avatar, author, age, markdown body) with the comment composer at its bottom
  and a collapsed `<details>` History tail. The rail holds **State** (4
  scoped chips, one per built-in state label, `aria-pressed` on the derived
  state, a click sends `move { list: state-<x> }` so the state label is replaced
  with same-scope exclusivity), Assignees, Labels (a scoped label renders as
  the dual-segment chip; the popover lists the `state::*` labels first and
  picking one drops its same-scope sibling — `toggleScopedValue` — before one
  `Apply` sends one `update { labels }`), Fields (Weight / Start / Due / Parent)
  and the `rev`/timestamps footer. The old `Move to column` select is gone: the
  State chips replaced it (the meta row keeps Claim/Release/Close/Delete, which
  is also the mobile bottom action bar).
  **Nothing is a form by default**: every value is display state (text, tone
  chip, avatar, `—` when empty) and clicking it opens one inline editor
  (title input, description textarea with Save/Cancel, weight/date/parent
  inputs, a multi-select popover for assignees/labels with one `Apply` = one
  RPC). Enter/blur commits through `validateForm` + `patchFromForm` +
  `expectedRev` (Escape cancels and returns focus; an invalid value keeps the
  editor open with a hint), the patch is always computed against the last
  server read so a single-field edit never reverts someone else's change. The
  comment textarea is the only permanent text field;
- **new item** — `+ New` (or a list's `+`, which presets that list: a state list
  its state, another label list its label, Open the default `state::todo`) opens
  the same drawer with project, **State** (the four built-in states, default
  Todo), title, **Labels** (comma separated) and description; `create` sends the
  state as `status` plus the non-state labels;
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
  a `Show Closed list` shortcut next to `+ New`), **all items closed** ("All N
  items are closed" + `Show Closed list`, instead of a misleading "No items
  yet"; the count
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
  its items. The same goes for the board-list migration (`migrate`): it walks the
  registry, so an unregistered `boards/<id>` is never migrated and never
  rewritten — its files stay exactly as they are, and registering the id again
  gives the board its items back (they read through the legacy `status`
  fallback) without a `state::*` label until the migration runs for it.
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
  (57 px instead of 157 px). `New project`, `⚙`, the List Options menu and `⟳`
  (`data-kb-wide-only`), the filter selects, the chips, `Clear` and the result
  count move into the
  **filters sheet**: `.pi-kanban-filterbtn` (funnel + `activeFilterCount` badge)
  sets `data-kanban-filters="open"` on `.pi-kanban`, and the very same
  `.pi-kanban-filters` container becomes a bottom sheet (`role="dialog"
  aria-modal="true"`, `aria-labelledby`, `tabIndex={-1}` + focus, Escape in the
  capture phase, backdrop click, `Done` / `Clear filters`). The two `<select>`s
  are rendered **once** — the sheet never copies them — plus labels, a `List
  options` block with two checkbox rows (`Show Open list` / `Show Closed list`,
  `role="checkbox" aria-checked`, writing the same board config the desktop
  menu writes and disabled in the global overview) and `New project` /
  `Project settings` / `Refresh board`
  rows. The trigger carries `aria-haspopup="dialog" aria-expanded
  aria-controls` and takes focus back on close;
- **column strip** — `.pi-kanban-cols-nav` (`role="group"`, `aria-label="Board
  columns"`) lists every rendered LIST as a 44 px tab: tone dot + name + count
  (`Open`/`Doing`/… — the strip, `jumpToColumn` and `activeColumn` follow
  `view.board.columns`, so hiding Open with the List Options menu renumbers the
  tabs by itself). The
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
  aria-modal="true"`, `aria-label="Move <key>"`) listing the lists from
  `moveTargets()` — `[Open] + the item's board label lists + [Closed]`, so Open
  and Closed are offered even while the board hides them: the current list is
  `aria-current="true"` + disabled + ✓, every row carries its list dot and the
  count of the column that renders it (a closed card's current list is Closed
  only, so it can be dragged back onto a state list to reopen it) — then
  `Open details`, `Close` / `Reopen` and a red `Delete…`. One tap sends the same
  `move { list }` RPC as a drop (`expectedRev`), toasts `#9 → Done`, closes the
  sheet and scrolls to the target column when the board renders it; `Delete…`
  hands over to the board's confirm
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
  `--app-h` lift) — **no DOM is copied**: Claim/Release,
  `closed` chip, `Close`/`Reopen` and `Delete…` are all 44 px and always in
  reach, the State chips (44 px, in the property rail above the article) are
  one tap away, and `.pi-kanban-drawer-body.pi-kanban-detail-body` gets a 96 px +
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
`.pi-kanban-listmenu`, `.pi-kanban-listmenu-btn`, `.pi-kanban-menu`,
`.pi-kanban-menu-title`, `.pi-kanban-menuitem`, `.pi-kanban-menu-check`,
`.pi-kanban-menu-hint`, `.pi-kanban-scoped`, `.pi-kanban-scoped-scope`,
`.pi-kanban-scoped-sep`, `.pi-kanban-scoped-name`, `.pi-kanban-state-chips`,
`.pi-kanban-state-chip`,
`.pi-kanban-sheet*` (`-scrim`, `-grip`, `-head`, `-title`, `-sub`, `-body`,
`-label`, `-sep`, `-row`, `-foot`). New data attributes: `data-kanban-layout`,
`data-kanban-filters`, `data-kb-wide-only`, `data-kanban-sheet`,
`data-kanban-sheet-row`, `data-kanban-sheet-column`, `data-kanban-list`
(`label`/`open`/`closed` on a column and on a move row),
`data-kanban-listoption` (`show-open-list`/`show-closed-list`), `data-active`,
`data-tone` on the scoped chips.

Pure helpers in `ui.ts`: `MOBILE_LAYOUT_BREAKPOINT_PX`, `isMobileLayout`,
`boardGapPx`, `columnIndexFromScroll`, `columnScrollLeft`,
`columnPositionLabel`, `moveTargets` (`MoveTarget`), plus the list model:
`STATE_SCOPE` / `DEFAULT_STATE` / `DEFAULT_STATE_LABELS` / `LEGACY_STATE_ALIASES`,
`labelScope` / `labelName` / `isScopedLabel` / `isStateLabel` / `stateLabel` /
`normalizeStateName` / `withScopedLabel` / `withoutScopedLabel` /
`statusOfLabels` / `statusOfItem` (mirrors of `kanban/model.ts`, asserted
against it in `ui.test.ts`), `DEFAULT_BOARD_LISTS` / `OPEN_LIST` /
`CLOSED_LIST` / `DEFAULT_LIST_OPTIONS` / `listName` / `listTone` /
`visibleLists` / `listForId` / `projectBoardLists` / `itemInList` /
`listMoveLabels` / `listOptionsOf`, the drop plans `planListMove` /
`listDropPlan`, `toggleScopedValue`, and the de-duplicating `boardItemCount`.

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
- column and label dots are semantic buckets (`listTone` / `labelTone` in
  `ui.ts`: `accent` / `amber` / `blue` / `purple` / `red` / `dim`), mapped to
  `--accent`, `--amber`, `--blue`, `--purple`, `--red` and the neutral
  `--kb-dot-dim`. `Open` is blue, `Closed` dim, a `state::*` list takes its
  state colour (`todo` blue, `doing` amber, `idea` purple, `done` accent — a
  state label chip uses the same colour for its name segment) and any other
  label hashes. `--kb-dot-dim` is the host `--text-faint` in both themes (no
  lighter override): a 6 px dot is a non-text indicator and has to clear 3:1 on
  every surface it sits on (`#5a6574` light → 5.22:1 on a column, 5.92:1 on a
  card, 4.72:1 on a chip; `#788494` dark → 4.83:1 / 4.51:1 / 3.82:1), and
  `ui.test.ts` computes those ratios. A label's bucket is a stable FNV-1a hash
  of its lowercase name, so the same label keeps its dot in every project and
  both themes, and the chip text always stays `--text-dim` on `--bg-active`
  (≥ 5.9:1 dark, ≥ 7.0:1 light);
- `prefers-reduced-motion: reduce` drops the skeleton pulse and the transitions
  (the new closed chip / card action / List Options menu / State chip
  transitions included);
- the closed chip, the card quick actions, the List Options menu
  (`.pi-kanban-menu` on `--bg-popover`, `--text-dim` items that go `--text` on
  hover, accent ✓), the scoped chip (dim scope segment, name in the label's
  tone, `--text-dim` for `dim`), the State chip (accent pill when pressed), the
  delete modal and the inline confirmation use only those tokens too
  (`--text-dim` on `--bg-active` for the chip, `--red-text` / `--red-soft` /
  `--red-border` for the danger keys, `--amber-soft` + `--amber-border` for the
  "not closed" warning, `--bg-elev` + `--shadow-sheet` for the modal), so they
  follow the theme with no extra colour of their own.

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
  follows the cursor. The drop runs `planListMove` (labels + archive + `order`) and
  sends `move { list: targetList.id, order?, expectedRev }`: a state list
  replaces the state label (same-scope exclusivity) and reopens a closed card,
  another label list adds its label, Open reopens and Closed closes (labels
  untouched). In the global view the drop only changes the list (the `order` of
  several boards is unrelated), so the item goes to the tail of its own
  project's list;
- **keyboard**: `Tab` to a card, `Enter`/`Space` opens it, `h`/`l` (or
  `←`/`→`) move it to the previous/next rendered list (the item's state list is
  the list it starts from, resolved through `listDropPlan` so a list the card is
  already in is a no-op) and keep focus on it; `Esc`
  closes the drawer (but not while a text field is focused — the host then
  handles it), a key press on one of the card's quick actions belongs to that
  button (the card only reacts to its own keydown);
- **detail editing**: every edit goes through an RPC and is applied from the
  response; after each write the board and the open item are re-read. The form
  sends only the fields that changed (`patchFromForm`) with `expectedRev`; a
  `conflict` raises a toast + inline notice and reloads the item from disk;
- **live refresh**: the `board` stream keeps the cards current, and a new frame
  re-reads the open drawer while keeping the user's unsaved draft.

- **live refresh**: the `board` stream keeps the cards current, and a new frame
  re-reads the open drawer while keeping the user's unsaved draft.

### Board lists: known behaviour & trade-offs

- **an item shows in two lists at once** — Open holds every non-archived item
  and the state lists hold it too (GitLab behaviour, not a bug). `N items` is
  de-duplicated, but a card really is on screen twice. Dragging it out of one
  list leaves it in the other: dropping the Todo card onto Doing removes it from
  Todo (the state label moved) and the Open column still shows it. `h`/`l` starts
  from the state list so it does not ping-pong.
- **`order` is one value per item** — an item has the same position in every
  list it sits in; the drop `order` is computed inside the target list.
- **no bulk edit** (multi-select cards + bulk label/close) and **no list
  reordering / list add-remove UI**: the board config already accepts
  `project_update { patch: { board: { lists } } }`, so lists can be changed from
  the tool/CLI; the web only switches `Show Open list` / `Show Closed list`.
  A column header menu is the next step.
- **label colours are hashed**, not stored: there is no label colour field. The
  four built-in `state::*` labels map to the board's state colours.
- **`state` is derived**: `state::*` in `labels` is the truth and `status` is its
  mirrored field; a hand-edited file that only changes `status` still reads
  (fallback) but the next write re-derives it from the labels.
- **columns are deprecated**: `columns` stays in every payload and in
  `projects.json` for old readers; the board renders `board.lists`.
- **unknown fields in `meta.json` / `projects.json` are dropped on any rewrite**
  (a pre-existing rule of the store, not new to the web facet): both files are
  re-serialised from their normalised shape whenever the store, the tool, the
  CLI or this RPC writes them, so a hand-added key in `meta.json` or in a
  project entry does not survive the next write. Item files go through
  `normalizeItem` on an ordinary write (same rule); only the board-list
  migration overlays `labels` / `status` / `rev` onto the raw JSON, so an
  extra per-item key survives that one pass and is then dropped by the next
  ordinary write.

## Build

```bash
cd /home/sang/.pi/agent/extensions/pi-panel && \
node /home/sang/.pi/agent/extensions/pi-web/scripts/build-plugin-web.mjs pi-web/kanban
# built /home/sang/.pi/agent/extensions/pi-panel/pi-web/kanban/web.js (640948 bytes)
```

Run it **from `pi-panel`** (Rolldown labels every inlined module with a
cwd-relative comment, so another cwd yields different bytes for identical
sources). The committed bundle was built from that cwd: 640,948 bytes, md5
`33a533378e423c77c49891a7ef675517` (rebuilding twice from the same cwd is
byte-identical). Before K2 the bundle was 261,521 bytes (`98bcf2c1…`): the growth
is the bundled `radix-ui` (dropdown-menu + tooltip), `class-variance-authority`,
`cn`, `lucide-react` and the ≈ 31 KB compiled Tailwind sheet.

What the helper bakes in (see `pi-web/PIWEB_PLUGIN_SPEC.md` → **Web facet**):

- `@/components/*` → `pi-web/web/src` and the host's `node_modules` for bare
  specifiers (`lucide-react`, `cn`), so the plugin uses the very same
  `ui/*` / `kit/*` components the shell renders;
- `web.css` compiled with the host's Tailwind v4 (`@tailwindcss/node` +
  `@tailwindcss/oxide`, no new dependency) and inlined as a module string
  (≈ 31 KB minified);
- `react`, `react/jsx-runtime`, `react-dom` external, everything else bundled
  (`radix-ui`, `class-variance-authority`, `cn`, `lucide-react`).

`web.js` is the built ESM bundle the manifest points at and must stay in the
repository alongside `web.tsx` and `web.css`. It contains no
`dangerouslySetInnerHTML` (`web-shadcn.test.ts`).

## Tests

```bash
cd /home/sang/.pi/agent/extensions/pi-panel/pi-web/kanban && node --test *.test.ts
```

- `ui.test.ts` — the browser-safe pure model (`ui.ts`): order/insertion math,
  the list model mirrored against `kanban/model.ts` (`DEFAULT_STATE_LABELS`,
  `DEFAULT_BOARD_LISTS` = `defaultBoardConfig().lists`, `labelScope`/
  `labelName`/`isScopedLabel`/`stateLabel`/`normalizeStateName`/
  `withScopedLabel`/`withoutScopedLabel`/`statusOfItem`/`itemInList`/
  `listMoveLabels`/`listName`/`listForId` compared sample by sample, mixed-case
  scopes and state labels (`State::Doing`, `STATE::TODO`, `priority::High`) and
  the `state::*` lowercase canonicalisation included),
  `listTone` (open blue, closed dim, states by state) / `labelTone` / `columnTone`,
  `visibleLists`, `listOptionsOf`, `projectBoardLists`, the drop plans
  (`planListMove` / `listDropPlan` for a state list, another label list, Open and
  Closed, the global view dropping the order, and the legacy `planMove` /
  `columnDropStatus` kept for the column math), due-date state, relative time,
  `formFromItem`/`patchFromForm`/`validateForm`,
  `eventSummary`, the project form helpers (`PROJECT_ID_PATTERN`,
  `reposToText`/`reposFromText`, `pathsToText`/`pathsFromText`,
  `columnsToText`/`columnsFromText`, `projectFormFromProject`,
  `projectPatchFromForm` (incl. keeping the repos fields the textarea does not
  show), `validateProjectForm`, `projectIdPreview`), the redesign helpers
  (`hash32`, `columnWidthPx`/
  `columnWidthCss` breakpoints, `normalizeQuery`/`activeFilterCount`/
  `hasActiveFilters`, the de-duplicating `boardItemCount`, `closedCountOf`,
  `emptyStateOf` for both
  payload shapes and the all-closed case, `shortActor`/`avatarInitial`,
  `childProgress` by derived state), the detail-drawer helpers
  (`parseMarkdown`/`parseMarkdownInline` for the GFM subset, `safeUrl` scheme
  filtering, `dueLabel`, `isoDateTime`, `toggleValue`, `toggleScopedValue`,
  `drawerWidthCss` /
  `drawerRailOpen` breakpoints), linear-time guards for the markdown parser (a
  200k-char description of stray `[` parses in tens of milliseconds: the inline
  probe is bounded and its `]`/`)` lookaheads memoised), plus guards that
  `ORDER_STEP`, `DEFAULT_COLUMNS` and `slugifyProjectId` still match
  `kanban/model.ts`; a source check that every drawer in `web.tsx` (and the
  built `web.js`) is a `role="dialog" aria-modal="true"` modal; a style
  contract (host variables only, no literal colour outside the `--kb-*` block,
  a dot rule per tone plus a scoped-chip tone rule per tone, both themes' layer
  flip, the 1200/900/820/640 breakpoints,
  44 px touch targets, reduced motion); a v2 drawer contract (no
  `dangerouslySetInnerHTML` in `web.tsx` or `web.js`, the 232 px rail column
  matching its hairline gradient, the 880/780/100 % detail widths on both the
  drawer and its loading skeleton, the rail never being a scroll container, and
  the article/rail/popover class names); a **List Options contract** (no
  `pi-kanban-toggle` left, a `role="menu"` with exactly two
  `menuitemcheckbox` rows checked from `board.listOptions`, the
  `project_update { patch: { board } }` writes, `aria-disabled` + the hint in the
  global overview, the local `includeArchived` fallback, Escape / outside click
  + focus return, the two sheet rows, the 44 px State chips, reduced motion); a
  close/delete contract (the closed chip / card action / modal / inline-confirm
  rules, the card actions hover-revealed, always visible at ≤ 820 px and 40 px
  tall, reduced motion covers their transitions, the card keydown ignores its
  buttons, `loadItem` handles `not-found`); the delete modal is checked to be a
  `role="dialog" aria-modal="true"` dialog as well; a **board-list contract**
  (`data-kanban-list`, the short names + full-label tooltips, the `+N closed`
  chip opening the Closed list, no `+` on the Closed list, the list count
  wording, the all-closed / no-items `Show Closed list` actions); a **drawer
  State chip contract** (no `Move to column` / `pi-kanban-status-select` in the
  drawer, the `State` rail group with `aria-pressed` on the derived state and
  `actions.moveToList`, scoped label chips + `toggleScopedValue` + state-first
  pool, the card chips scoped); a **new-item State contract** (`State` select of
  the four built-ins defaulting to Todo, the labels field, the `+` presets, the
  create payload, and that no detail status-select rules are left in the CSS);
  a **filters sheet contract** (the two List Options rows, the `State` / `Labels`
  optgroups, the global overview disabling the rows); a keyboard `h`/`l`
  contract over the rendered lists; the move-sheet contract (Open + label lists +
  Closed, `aria-current`, counts, `listTone`); a **mobile board contract**
  (`isMobileLayout`/`boardGapPx` at the 820/640 edges, `columnIndexFromScroll`
  ↔ `columnScrollLeft` round-trip one column per swipe, `columnPositionLabel`,
  `moveTargets` over the lists incl. the closed-card case, and the source/CSS
  rules for the one-row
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
  the List Options menu, Show Open list / Show Closed list, the State chips, the
  scoped chips, the column strip, the sheets and the card `⋮`) and the new class
  names in both the source and the built bundle;
- `rpc.test.ts` — every RPC method against a throwaway kanban root: board views
  (project/global/filters/pools, list ids + kinds, `listOptions`, no cwd lookup),
  project CRUD
  (create/update/delete incl. duplicate id, `patch.board` merging onto the stored
  board and persisting, force + trash, broken item files),
  item view (children/parent/links/comments/events + `lists` / `boardColumns` /
  `listOptions`, a hand-written `State::Done` list reading as done like the board
  view does), create validation (`state::*` labels, default `state::todo`),
  update/move conflicts with `current` + `fields`, clear-with-null,
  `move { list }` for a state list / another label list / Open / Closed, the
  `status` alias (`planning` → `idea`), `list` + `status` refused, an unknown
  list,
  claim/release, comment, link/unlink, parent (incl. cycle), archive/restore,
  the Closed list visibility (`showClosedList`),
  delete (the `not-archived` guard + `force`, a closed item going without
  force, `cleaned` child/link repair, `expectedRev`/`base` conflicts on the
  item's own fields plus `parent`/`comments`/`links`, `not-found`, param
  validation, and that the number is not reused), and malformed params;
- `server.test.ts` — `activate` registers/disposes every method + the stream,
  `resolveKanbanDeps`, `paramsFromQuery` (global default),
  `watchedProjectsOf`, the SSE stream (initial frame, push on an external write,
  **push after a `project_update { patch: { board } }` List Options write**,
  dedup on a no-op write, cleanup on close, global scope following every board)
  and `watchset.ts` (board/registry watching, re-arming a board that appears
  later, close).

Note: `node --test *.test.ts` at the `pi-panel` root only collects that
directory's files, so these suites run from this directory (or
`node --test pi-web/kanban/*.test.ts` from `pi-panel`: 135 tests).

### K2 suites (`web-css.test.ts`, `web-shadcn.test.ts`)

- `web-css.test.ts` (4 tests) — the build infrastructure: `web.css` is a Tailwind
  v4 sheet with the `data-theme` dark variant and the explicit `@source` list
  (every target must exist); its `@theme inline` block is a **byte-for-byte
  mirror** of the host bridge (`pi-web/web/src/styles.css`) with every value a
  single `var(--host-token)`, and the sheet declares no custom property and no
  colour literal of its own; `compilePluginCss` compiles it with the host's
  Tailwind (host tokens inlined, `[data-theme=dark]` utilities, no palette); and
  the helper bundles a fixture plugin that imports `ui/` + `kit/` + `web.css`
  into one ES module whose only externals are `react*`.
- `web-shadcn.test.ts` (6 tests) — the K2 migration contract: the chrome imports
  `@/components/kit/{Btn,IconButton}` + `@/components/ui/{dropdown-menu,tooltip}`
  and `lucide-react`; no hand-written `<svg>`, no text glyph (`⚙`, `⟳`), no
  innerHTML in source *or* bundle; the toolbar carries no legacy `pi-kanban-btn`;
  every `IconButton` accessible name (`Project settings`, `Refresh`, `Filters and
  board tools`, `List options`, `Dismiss`, tooltip `Close (Esc)`) is in the
  source and the bundle; the plugin mounts its own Radix `TooltipProvider`
  around both contributions; the compiled sheet is injected into
  `<style data-plugin-css="pi-panel.kanban">` twice and `web.css`'s `@source`
  list matches exactly the host components `web.tsx` imports; the compiled output
  drives the utilities from host `var(--*)` (only Tailwind's own default theme
  literals remain) and has no `.dark` root; the bundle's externals are `react*`
  only; and the hand-written CSS rules of every migrated control (`.pi-kanban-action`,
  `.pi-kanban-listmenu-btn`, `.pi-kanban-menu*`) are gone while the mobile
  toolbar rules follow the kit button.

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
- `web.css` — the plugin's Tailwind v4 sheet (bridge mirror of the host
  `@theme inline` + the `@source` list); compiled into `web.js` and injected by
  `web.tsx` into `<style data-plugin-css="pi-panel.kanban">`
- `ui.ts` — pure browser-safe model shared by `web.tsx` and the tests (order
  math, form diffs, the scoped-label/board-list mirrors of `kanban/model.ts`
  with the drop plans `planListMove` / `listDropPlan`, the tone buckets,
  column-width breakpoints, filter/empty-state helpers, avatar initials and the
  mobile board's layout helpers: `isMobileLayout`, `boardGapPx`,
  `columnIndexFromScroll`, `columnScrollLeft`, `columnPositionLabel`,
  `moveTargets`)
- `web.js` — built browser facet (ESM, shared React external)
- `*.test.ts` — `node:test` suites for the above
- `README.md` — this file
