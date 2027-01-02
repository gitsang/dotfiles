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
| `board` | `{ scope?: "project"\|"all", project?, filter?: { q?, assignee?, label?, includeArchived? } }` | `{ scope, project, board (BoardView), listOptions, projects, labels, assignees, filter, actor }` |
| `projects` | `{}` | `{ projects, actor }` |
| `project_create` | `{ name, id?, description?, repos?, paths?, columns?, labels? }` | `{ project }` |
| `project_update` | `{ project, patch: { name?, description?, repos?, paths?, columns?, board?, labels? } }` | `{ project }` |
| `project_delete` | `{ project, force? }` | `{ project, items, trashed }` |
| `global_board_update` | `{ patch: { lists?, showOpenList?, showClosedList? } }` | `{ globalBoard }` |
| `item` | `{ project, number }` | `{ view (itemView: children/links/comments/events tail), childItems, parentItem, columns (deprecated), lists, boardColumns, listOptions, actor }` |
| `create` | `{ project, title, description?, order?, assignees?, labels?, weight?, startDate?, dueDate?, parent? }` | `{ item, note? }` |
| `update` | `{ project, number, patch: { title?, description?, order?, assignees?, labels?, weight?, startDate?, dueDate?, archived? }, base?, expectedRev? }` | `{ item }` |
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
  - a **label list** = the items carrying its label. Every label is the same
    kind of list: `state::doing`, `priority::high` and `yauth` are label lists
    with no privilege between them, and `done` marks the **Closed** list only.
    A brand-new project's board carries **no** label list at all (`lists: []`,
    the GitLab default: Open + Closed, the user adds the lists they want with
    `Add list`); no label name is seeded anywhere — the historical v3 seed
    (`state::doing / state::todo / state::idea / state::done`) lives privately
    in `kanban/migrate.ts` and is only used to migrate a pre-v3 store;
  - **Closed** = every archived item (the board hides it by default).
  **One item can sit in two lists at once** (Open + every label list it
  carries) — that is the intended GitLab behaviour, so anything that counts
  cards de-duplicates by `project#number` (`boardItemCount` in `ui.ts`, the
  tool's `list` action).
  Every column of `board.columns` carries `{ id, kind ("label"|"open"|"closed"),
  name (Open/Closed/Doing/…), label? (the full label name), canonical
  (doing/todo/open/closed/…), done, items, closed? }`; a label list whose
  archived items are hidden because the Closed list is off reports them as
  `closed: N` (counted among the items matching every other filter). The board
  view also carries `closedCount: number` — the archived items matching the
  filters, independent of the label columns (the Closed list's own size) — so a
  board with zero label lists still knows it hides closed items and the web
  board shows a notice naming them and offering to open the Closed list or add
  a label list (`closedNoticeOf` in `ui.ts`: no label column rendered, Closed
  list hidden, `closedCount > 0`; a board with a label column keeps the per-list
  `+N closed` chip instead). With
  `showOpenList` off, a **label-less** item belongs to no list at all, so the
  view counts them in `board.hiddenUnlabeled` (omitted when zero) — the web
  board renders that count as a notice instead of dropping the items silently.
  The global overview counts the same way against its **own** board config
  (`projects.json.globalBoard`).
- **List Options** are part of the board: `board.listOptions` (`showOpenList`
  default `true`, `showClosedList` default `false`) is the project's board
  config for a project view and `projects.json.globalBoard` for the global
  overview (also mirrored at the top level of the payload). They change through
  `project_update { patch: { board: { showOpenList?, showClosedList?, lists? } } }`
  in a project view and `global_board_update { patch }` in the global overview:
  a **partial** patch merges onto the stored board (`updateProject` /
  `updateGlobalBoard`), so setting one switch never resets the lists, and the
  write lands in `projects.json` —
  the root the SSE watcher already watches, so the board stream pushes the new
  frame by itself (there is no extra method and no extra watcher).
  `globalBoard` is stored next to the project registry and survives every
  project write (`createProject` / `updateProject` / `deleteProject` keep it);
  an absent one reads as the default (`lists: []`, `showOpenList: true`,
  `showClosedList: false`) — a brand-new global overview therefore shows the
  Open list only.
- **board lists are editable (GitLab `Add list` / reorder / `Remove list`)** in
  **both** views: every one of those is the same `lists` array write
  (`project_update { patch: { board: { lists } } }` in a project view,
  `global_board_update { patch: { lists } }` in the global overview) carrying the
  whole label-list array (`boardListPatch()` in `ui.ts`:
  `[{ id, kind: "label", label }]` — `open`/`closed` are not part of it, List
  Options own them). `Add list` (the board-end button + the List Options item)
  opens a label picker (`AddListDialog`: the payload's label pool — every
  project's labels in the global overview — with a search
  field and a `＋ Add list for “<new label>”` row); the list id is
  `listIdForLabel(label)` (`priority::high` → `priority-high`, de-duped against
  the ids in use), a label that already has a list is shown but can not be added
  twice. `Remove list` (a per-column `…` menu, label lists only) drops that
  entry — **the items keep their labels**, only the board's list config changes.
  Reordering is a drag on the column header handle (`data-kanban-column-handle`,
  a second drag kind next to the card drag: `columnDropIndex()` counts the label
  columns whose x midpoint is left of the pointer, `moveLabelList()` rewrites the
  order) and, for keyboard and touch (a finger has no drag), the same `…` menu's
  `Move list left` / `Move list right`. Open and Closed stay pinned (first /
  last, `visibleLists`). The global overview has its own board config, so its
  lists are edited exactly like a project's (`global_board_update`); each of its
  label lists **buckets the items of every project** that carry the label.
  `lists: []` is a legal config (0 label lists, only
  Open/Closed), so `Remove list` on the LAST list works and sticks on read
  (`normalizeBoardConfig` keeps the fallback lists only when `lists` is absent,
  or a non-empty array holds no usable entry). Every list write awaits its RPC
  reply before toasting: a refused write reports the failure through
  `run` (notice + error toast) and shows no success toast.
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
- **there is no `move` method: a drop is an `update`**. `update.patch` carries
  the whole `labels` array (same-scope exclusivity applies, so adding
  `state::doing` replaces `state::todo`), the float `order` and the
  `archived` flag (close = `true` + `closedAt`, reopen = `false` clears it), and
  the RPC exposes no list target at all — `move` answers `unknown-method`. The
  web board computes the patch itself (`planDrop` in `ui.ts`): a drop onto a
  label list **adds that list's label and drops the label of the label list the
  card came from** (`dropLabels`), so `state::todo` → `state::doing` and
  `yauth` → `ui` are the same kind of move; Open = `{ archived: false }` (labels
  untouched), Closed = `{ archived: true }`, and a closed card dropped onto any
  label list is reopened (`labels` + `archived: false` — a label patch alone
  never touches `closedAt`). Same-column drops send `{ order }` only. There is
  **no `status` alias**: `status` on `create` or in an `update` patch answers
  `invalid` (`status was removed: …`), and an unknown field (an old `list`)
  leaves the patch empty (`invalid`).
- **close / reopen is `archive`** (or `update { archived }` / the Closed list).
  `closedAt` is written only by the close axis, so a label patch never closes or
  reopens an item.
- **Optimistic concurrency**: `expectedRev` / `base` are passed straight to the
  store, so a stale write fails with `code: "conflict"` + `current`. An explicit
  `expectedRev` that is not a non-negative integer is rejected with
  `code: "invalid"` instead of being ignored.
- **Close / reopen is `archive`** (and the Closed list): closing an item is the
  store's `archived` flag (the wire and the files keep saying `archived`, the UI
  says *Close* / *Closed* / *Reopen*). `archive { archived: true }` keeps every
  label (GitLab closes without touching labels), stamps `closedAt` and moves the
  card into the Closed list; `archived: false` clears both. No label ever closes
  an item — only close/archive does.
- **an item has NO `status`** — it carries `labels` only. `create` therefore
  applies no label of its own (a label-less item shows up in the Open list only)
  and applies same-scope exclusivity on write (the last label of a scope wins
  and the reply carries a `note` saying so). `status` on `create` or in an
  `update` patch is an `invalid` request (`status was removed: … pass
  \`labels\` instead`), never a silent no-op; `item.childItems[]` /
  `parentItem` summarise **`labels`** plus `archived` (true when the referenced
  item is closed — the drawer's child progress counts closed children), and
  `update { labels }` stays the only label write.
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
  hidden from every list — a view still reports it in its label lists as
  `closed: N` (counted among the items matching every other filter) so the board
  can say "this list has 2 closed items" instead of silently dropping them, and
  `Show Closed list` is the way in (a board config switch; `filter.includeArchived:
  true` remains available to the RPC / CLI `--closed` / tool for a one-off
  listing). Both views keep their columns when they are empty, so the global
  overview counts closed items per label list exactly like a project view, and
  its `closedCount` is the archived items of every project matching the
  filters.

### SSE stream `board`

`GET /api/plugins/pi-panel.kanban/events/board?scope=project|all&project=&q=&assignee=&label=&includeArchived=1`

Query params are the `board` RPC params flattened (`q`, `assignee`, `label`,
`includeArchived`) — a `status=` param is dropped like any unknown key, since
the filter has no status any more; `scope` defaults to `all`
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

The board is built on the **host's** shadcn/ui + kit components, Tailwind
utilities and lucide icons — compiled *into this plugin's own* `web.js` (the
plugin build helper resolves `@/components/*` and the host `node_modules` and
inlines `web.css` as a compiled Tailwind string; see
`pi-web/PIWEB_PLUGIN_SPEC.md` → **Web facet**). `react*` stays the only external.

**K2 is complete: no component styling is left in the hand-written CSS.** Since
K3 the *controls* are complete too — every remaining self-drawn widget was
replaced by the shadcn primitive (see **Phase K3** below); what is left
hand-written is **markdown rendering, the drag / long-press geometry, the
plugin's `--kb-*` layout variables with their breakpoints, the in-tree detail
drawer and the filters group's "one DOM, two shapes"**. `const CSS` is down to
114 lines of *layout* (the `--kb-*` tokens, the two keyframes, the media-query
column / drawer widths, the host's `keyboard-open` height, the phone filters
sheet and reduced motion) and contains no rule for a card, column, chip,
button, field, drawer, dialog, popover, select, sheet or skeleton.

| surface | before | now |
|---|---|---|
| sidebar launcher `.pi-kanban-action` | hand-written button + CSS pill | kit `Btn` (`outline`, `w-full justify-start rounded-md` — the launcher owns the whole sidebar row; `aria-pressed:` utilities) + lucide `Columns3`; `.pi-kanban-action` is a marker class |
| toolbar `New project` / `+ New` / `Clear` / `Clear filters` / `Done` / `Retry`, the comment `Comment` button, the add-child/link buttons, the drawer's Edit-mode `Save` / `Cancel` | `.pi-kanban-btn` (+ `.primary` / `.ghost` / `.danger`) | kit `Btn` (`outline` / `default` / `ghost` / `destructive`). The drawer's `Claim` / `Release` / `Close` / `Reopen` / `Delete…` are `DropdownMenu` items now (the header's `…` menu) |
| every icon-only action (project settings, refresh, filters, sheet close, notice dismiss, column `+`, card `⋮`… ) | `.pi-kanban-btn.icon` / `.pi-kanban-col-btn` / `.pi-kanban-rail-edit` with text glyphs `⚙` `⟳` `✕` | kit `IconButton` (shadcn `Button` + Radix `Tooltip`, hover-only) + lucide icons — **no text glyph is left** |
| card item actions (the old `Close` / `Delete…` quick-action row) | — | **gone**: closing, reopening and deleting an item are the drawer's header `…` menu at every width (the card keeps its chips, meta, drag, title `Button` and mobile `⋮`) |
| **List Options** menu | hand-written `role=menu` + effects | shadcn `DropdownMenu` + two `DropdownMenuCheckboxItem`s (Radix supplies `role=menu` / `menuitemcheckbox` / `aria-checked` / `aria-expanded` / `aria-controls`, Escape, outside click, focus return) |
| **new item / project / delete confirm** | in-tree `.pi-kanban-drawer` / `.pi-kanban-modal` markup | kit `AppDialog` (Radix `Dialog`, portaled to `document.body`, centred) + `Field` + shadcn `Input` / `Textarea` + kit `Btn`; `aria-modal="true"` comes from `AppDialog` (the host's Escape shield); a **dirty draft** blocks outside-click and the × button (`if (dirty) return;` in `onOpenChange`) — Escape is only blocked while focus is in a field, see **Known limitations**; the confirm dialog keeps its `titleId` / `descriptionId` |
| **detail drawer** (header actions + article, 232 px rail of 4 fields, inline edits, scoped label/assignee popover, Linked Items, merged Activity, Children) | ~700 lines of CSS | Tailwind utilities (`grid-cols-[minmax(0,1fr)_232px]`, the hairline gradient, the sticky rail, the mobile bottom bar) + kit `Btn` / `IconButton` + shadcn `Textarea` / `Input` / `DropdownMenu` / `Checkbox` / `Select`; the in-tree `role="dialog" aria-modal` drawer keeps its own DOM (it needs the plugin's own scrim + `--kb-*` drawer width) |
| **labels sheet / filters sheet** | `.pi-kanban-sheet*` CSS | the labels sheet is the shadcn `Sheet` (`side="bottom"`, see **Phase K3**); the filters sheet keeps the `SHEET_*` Tailwind constants (52 px `SHEET_ROW` rows, grip, sticky footer) — the filters group is still one DOM for the wide row 2 and the phone sheet |
| **cards / columns / board / tab strip / empty states / skeleton / notices / toolbar / filter chips** | component CSS | Tailwind utilities; tone colours come from the `TONE_DOT` / `TONE_TEXT` maps (host tokens: `bg-primary`, `bg-warning`, `bg-destructive`, `bg-faint`, `bg-[var(--blue)]`, `bg-[var(--purple)]`) and, for the scoped pill, from `TONE_SOFT_BG` / `TONE_SOLID_BG` / `TONE_ON_SOLID` (host `--<tone>` / `--<tone>-soft` / `--accent-contrast`) |
| markdown | `.pi-kanban-md-*` rules + the host `.markdown` class | Tailwind utilities; the host `markdown` class is **dropped** on purpose (its unlayered `.markdown *` rules would outrank every utility inside) |
| every icon | hand-written `<svg>` `Glyph` components | `lucide-react` |

How the styling is wired:

- `web.css` — the plugin's Tailwind v4 sheet (`@import "tailwindcss" source(none)`
  + `tw-animate-css` + `shadcn/tailwind.css`), `dark:` keyed on
  `[data-theme="dark"]`, an `@theme inline` **mirror** of the host bridge
  (`pi-web/web/src/styles.css`, kept identical by `web-css.test.ts`; the plugin
  ships no palette), and an explicit `@source` list: `./*.tsx` plus **exactly**
  the host components the plugin renders (`ui/{avatar,badge,button,card,checkbox,collapsible,command,dialog,dropdown-menu,empty,input-group,input,label,popover,progress,select,sheet,skeleton,textarea,tooltip}.tsx`,
  `kit/{Btn,Dialog,Field,IconButton}.tsx` — the transitive dependencies the kit
  wrappers and the shadcn compositions render included, e.g. `ui/button`,
  `ui/dialog` via `AppDialog`, `ui/label` via `Field`, `ui/input-group` via
  `Command`). Adding a shadcn component means adding its file here;
  `web-shadcn.test.ts` fails otherwise.
- `web.tsx` imports it (`import kanbanTw from "./web.css"`) and renders
  `<style data-plugin-css="pi-panel.kanban">{kanbanTw}</style>` next to the
  layout-only `const CSS` (both contributions do this).
- **Provider rule**: the bundle carries its own `radix-ui`, so the shell's
  `TooltipProvider` is a *different* React context — each contribution wraps its
  tree in `<TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>` from
  `@/components/ui/tooltip`. (`Dialog` / `Popover` need no provider.)
- **Portal rule**: the portaled content (`DropdownMenuContent`, `AppDialog`,
  the Assignees / Labels `PopoverContent`, the labels `SheetContent`, the `Select`
  content and the `Command` popover) is outside `.pi-kanban`, so it may only use
  **host** tokens — the plugin's `--kb-*` variables (shadows, scrim, column /
  drawer widths) are declared on `.pi-kanban` and are never referenced from a
  portal. That is why the dialogs became centred modals (`AppDialog`) instead of
  right-hand drawers: `--kb-*` was the only thing that made them
  `.pi-kanban`-scoped. (The labels sheet gets its scrim from the primitive's own
  `SheetOverlay`; the in-tree drawer and the filters sheet keep `--kb-scrim`.)
- **Cascade rule**: the compiled utilities live in `@layer utilities`, while the
  remaining layout `const CSS` is *unlayered*. It therefore only sets layout
  properties Tailwind does not (`position`, `--kb-col-w` per breakpoint,
  `height: var(--app-h)`, the phone sheet's `display` / `inset`), never a colour
  or spacing a utility owns.
- **Raw-colour contract**: `web.css` and the layout `const CSS` stay literal-free
  (host tokens only, `var(--x)` without a fallback; the `--kb-card-shadow*` /
  `--kb-scrim` block keeps the only `rgba()` values, both themes overriding
  them). The *compiled* sheet does contain Tailwind's own default theme entries
  (`--color-black` for the vendored `bg-black/80` dialog overlay) — that is the
  framework palette, not the plugin's; `web-shadcn.test.ts` asserts every bridged
  shadcn colour still resolves to a host `var(--*)`.
- **Touch targets** come from the host kit (`[data-kit="btn"]` / `[data-kit="icon-btn"]`
  are 30 px on a pointer device and 40 px on a coarse pointer) plus the mobile
  utilities: `max-[820px]:h-11` = 44 px on the controls the host kit does not
  size (the shadcn `Select` triggers, the shadcn `Input`s, the drawer's
  bottom-bar `Btn`s) and `max-[820px]:h-10` = 40 px for the card's `⋮` /
  the closed chip.
  The rail pencils carry `max-[820px]:size-11`, but the host's **unlayered**
  `[data-kit="icon-btn"] { width/height: 40px }` (≤ 820 px) rule wins over the
  `@layer utilities` class, so they render **40 px** on a phone (44 px before
  K2-B) — still on the 40 px floor; see **Known limitations**.

### Phase K3 — the last hand-written controls are shadcn primitives

K2 moved the *styling* (CSS → Tailwind + kit); K3 moved the **controls**: every
widget the board still drew by hand (a native `<select>`, a `<details>`, a bare
`<input>`, a `role="checkbox"` row, a `role="button"` card, an absolutely
positioned popover, the bottom labels sheet) is now the vendored shadcn primitive,
so the ARIA, focus management, dismissal and keyboard handling come from Radix /
cmdk instead of the plugin.

| surface (before) | shadcn primitive (now) | what was kept |
|---|---|---|
| History `<details>`/`<summary>` + the ≤820px `Properties` button | `Collapsible` + `CollapsibleTrigger asChild` + `Button` + lucide `ChevronRight` (rotates on `group-data-[state=open]`) | `.pi-kanban-rail-summary` marker, `aria-expanded` / `aria-controls` / `data-state` (Radix), the 44 px rail trigger, the rail is never a scroll container, `drawerRailOpen()` media query. The **History fold is gone** (the comment thread and the history tail are the merged Activity section now, so the rail fold is the one `Collapsible` left) |
| label chips (`LABEL_CHIP` / `LABEL_CHIP_PLAIN` / `LABEL_CHIP_SCOPED` / `LabelChipBody`) | `Badge` (`variant="secondary"`) | the scoped **two-tone pill** (`LABEL_CHIP_SCOPED` + `LabelChipBody`: soft scope segment + solid name segment, no `::` glyph), the plain chip's tone dot, `max-w-[130px]`, the `pi-kanban-label(-plain)` / `pi-kanban-scoped` markers |
| (gone with the status model) the drawer rail's state chips | — | the `Toggle` chips, `STATE_CHIP`, `pi-kanban-state-chip(s)`, the derived state and the State group were removed when an item lost its `status`: its `state::*` label is edited in the Labels group like any other label |
| the four native `<select>`s (new-item project, board view, assignee, label) + the Activity order select | `Select` (`SelectTrigger` / `SelectValue` / `SelectContent` / `SelectGroup` / `SelectLabel` / `SelectItem`) | `aria-label`s, the single `Labels` group heading, 44 px on a phone, the `pi-kanban-project` marker. Radix refuses an empty item value, so the "All projects" / "Anyone" / "Any label" rows carry a **sentinel** (`SELECT_ALL_PROJECTS` / `SELECT_ANY`) that maps back to the `""` the board state uses; the Activity order select reads `Newest First` / `Oldest First` |
| the drawer's 6 bare `<input>`s + 3 `Input`s (+ the bare description `<textarea>`) | `Input` (6 in the drawer: title, weight, parent + the child/link add-rows) and `Textarea` (description + comment) | `onBlur`/Enter commit, Escape cancel, `data-kb-field`, `autoFocus`, `pi-kanban-title-input` / `pi-kanban-inline-input` / `pi-kanban-desc-textarea` markers, the 16 px iOS guard. The Start / Due date inputs went with their rail rows; the header's Edit mode reuses the title `Input` and the description `Textarea` (same two elements, bound to the two-field draft) |
| the drawer's `…` menu | `DropdownMenu` (`Claim`/`Release`, `Close`/`Reopen`, `Delete…`) | `modal={false}` like the list menu, `aria-label="Item actions"`, the `pi-kanban-detail-menu-*` markers, the same four calls the old meta row sent, one kit `ConfirmDialog` for the delete question |
| the Activity toggles | `Checkbox` inside `<label>` rows | `checked` / `onCheckedChange`, the `pi-kanban-activity-controls` row, `mergeActivity()` in `ui.ts` (the comment's own `op:"comment"` event is dropped) |
| the Assignees / Labels popover (`role="dialog"` + `role=listbox` by hand) | `Popover` + `PopoverAnchor` (the rail group) + `PopoverContent` + `Command` / `CommandInput` / `CommandList` / `CommandItem` | `aria-haspopup` / `aria-controls` / `aria-expanded` on the pencils and the chips, `data-kb-pop-toggle`, `data-kb-field`, the `pi-kanban-pop*` markers, Filter + `Add “…”`, Enter toggles the typed value (the default is prevented so cmdk does not select), one `Apply` = one RPC, `toggleScopedValue` exclusivity, the `pi-kanban-label-pool` datalist, focus returns to the field |
| the card (`role="button"` div with buttons nested inside) | `Card` + a real `Button` for the title row (`pi-kanban-card-open`) | drag / long-press (`onPointerDown` on the Card), `data-kanban-card`, `aria-label="<key> <title>"`, Enter/Space + `h`/`l` on the title button (`labelByColumn` keeps focus on it), the `⋮` (40 px on a phone), the ghost + drop line. The `a11y` hole is gone: no button sits inside a `role="button"` box — the `⋮` is a sibling |
| `BoardSkeleton` + the drawer skeleton (`div` + pulse) | `Skeleton` | `pi-kanban-skel`, `data-kanban-loading` / `data-kanban-detail-loading`, `aria-hidden`, the plugin's own `pi-kanban-pulse` keyframes, reduced motion |
| the child progress bar (`3px` `span`) | `Progress` | the 3 px track on `--bg-active`, the `bg-primary` fill, the `done/total` `title`, a `done of total children done` `aria-label` |
| the initials circles (card 18 px stack, rail chips, comment 24 px) | `Avatar` + `AvatarFallback` | the 18 px overlap (`-ml-[5px] first:ml-0`), the `meId` highlight, the `title`, the 24 px comment avatar, `after:hidden` (the primitive's ring is off) |
| the four empty screens | `Empty` / `EmptyHeader` / `EmptyMedia` / `EmptyTitle` / `EmptyDescription` / `EmptyContent` | the `pi-kanban-empty` marker and all four copies (no projects / unknown project / no items / no matches) with their actions |
| the bottom sheet (`<div>` + scrim + hand-written dialog ARIA) | `Sheet` + `SheetContent side="bottom"` (`showCloseButton={false}`) | `82dvh` cap, `env(safe-area-inset-bottom)`, `data-kanban-sheet="labels"` / `-row` / `-label`, `aria-pressed` on the label rows, `aria-modal="true"` (Radix does not set it — the host Escape shield needs it), the 52 px rows, the 450 ms long press + `swallowLiftClick`, the focus hand-back (`onCloseAutoFocus` is prevented so the plugin's own `preventScroll` handover wins), Escape in the capture phase |
| the filters sheet's two `role="checkbox" aria-checked` rows | `Checkbox` inside a `<label>` row | the `data-kanban-sheet-row` markers, the 52 px rows, `checked` / `onCheckedChange`, the same board-config write (`project_update { board }` in a project view, `global_board_update` in the global overview) |
| the `⋮` bare button + the `+N closed` chip | kit `IconButton` + lucide `EllipsisVertical`; `Badge asChild` around the chip button | `pi-kanban-card-more` / `pi-kanban-closed-chip`, `aria-haspopup="dialog"`, the 40 px phone targets |

What K3 deliberately leaves alone (the **keep list**):

- **markdown rendering** — `parseMarkdown()` → React elements, no `innerHTML`
  (`ui.test.ts` still pins that the bundle's only `dangerouslySetInnerHTML` is
  Radix `Select`'s own constant scrollbar `<style>`);
- **drag, the ghost, the drop line, the long press, `swallowLiftClick` and the
  lift-focus handover** — no shadcn DnD exists;
- **the plugin's `--kb-*` layout variables and their breakpoints**, the host's
  `html.keyboard-open` height and the phone filters sheet geometry;
- **the detail drawer stays in-tree** (`role="dialog" aria-modal="true"`, the
  232 px rail grid, the 880 px width): it is a *panel inside the main view*, not
  a viewport overlay, and its Escape layering (card modal — the drawer's own
  `Delete…` opens it — → drawer) plus `--kb-drawer-w` depend on living inside
  `.pi-kanban`;
- **the filters group is still one DOM for the wide row 2 and the phone sheet** —
  `Sheet` needs a separate root/content, so switching it would mean copying the
  fields, which contradicts the documented "the same DOM, never a copy".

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
    hooks; a click writes the board config of the view on screen —
    `project_update { patch: { board } }` in a project view,
    `global_board_update { patch }` in the global overview — so the choice is
    persisted and pushed back over the stream. Both views behave the same: the
    global overview has its own board config, so nothing in this menu is
    disabled; `role="menu"`,
    `role="menuitemcheckbox"`, `aria-checked`, `aria-expanded`, `aria-controls`,
    Escape / outside click and the focus return all come from Radix) and a refresh
    `IconButton` (`RefreshCw`). `New project`, the settings button, the List
    Options trigger and refresh carry `data-kb-wide-only` (`max-[820px]:hidden`):
    on a phone they live in the filters sheet. The List Options menu also carries
    `Add list…` (`data-kanban-listoption="add-list"`), in both views;
  - *row 2* (`.pi-kanban-filters`, the same DOM the mobile filters sheet shows)
    — search (title + description, 250 ms debounce, capped at 200 chars),
    assignee filter, label filter (the pool comes from the server payload, sorted
    alphabetically in ONE flat `Labels` group — an item has no status, so a
    `state::*` label is just a label; there is no `State` group and no status
    filter),
    a removable chip per active filter, `Clear` when anything is filtered, and a
    `N items · M lists` result count (`N` de-duplicated: an item in the Open list
    and in a label list counts once). The old `Show closed` toggle is gone —
    the List Options menu is what switches the Closed list now, in both views (no
    `includeArchived` fallback is left in the web facet: the Closed list is a
    board-config switch, not a filter), and list options
    are not a `BoardFilter`: they are not part of the query text, not counted by
    `activeFilterCount` and `Clear` leaves them alone;
- **board** — one column per rendered LIST (`view.board.columns`:
  `[Open?] + the board config's label lists + [Closed?]` — the project's board
  config in a project view, `projects.json.globalBoard` in the global overview,
  where every label list buckets the matching items of **every** project —, each
  `data-kanban-column="<list id>" data-kanban-list="<label|open|closed>"`),
  cards sorted by `order` (within a column: `order`, then project index, project
  id, item number). The board
  scrolls horizontally while each column scrolls vertically, columns are equal
  height and `288 / 264 / 240 / min(82vw, 320px)` px wide at the
  `1200 / 900 / 640` breakpoints (`columnWidthPx` / `columnWidthCss` in `ui.ts`
  mirror the `@media` rules that still set `--kb-col-w`, the one layout value
  Tailwind can not express per breakpoint). A column header
  is a tone dot (`listTone`: Open blue, Closed dim, every label list hashes
  like the label it names) + the short name
  (`Open`/`Doing`/`Todo`/`Idea`/`Done`/`Closed`, the tooltip gives the full
  `state::doing`) + count pill; while a label list hides closed items a
  `+N closed` chip sits next to the count and clicks straight to the Closed list
  (a `showClosedList: true` board-config write in either view). A board with
  **no label list** has no such chip: while the
  Closed list is hidden and `board.closedCount > 0` the board shows a
  `pi-kanban-closed-notice` banner (`N closed item(s) — enable the Closed list
  (List Options) or add a label list to see them`, with the same `Show Closed
  list` action), so the archived cards never look lost. Its `+` button (add item to that list, a kit `IconButton`)
  is hover/focus-within only and is always visible on touch widths; the Closed
  list has no `+` and a `+` on a label list presets that list's label (`labels =
  [column.label]`; a `+` on Open presets nothing). A label list — in either
  view, the global overview included — also carries a hover-revealed drag handle
  (`pi-kanban-col-handle`,
  `data-kanban-column-handle`) for reordering the list column and a `…` menu
  (`pi-kanban-col-menu-btn`, `data-kanban-column-menu`) with `Move list left` /
  `Move list right` / `Remove list` / `Collapse list` — Open and Closed are
  pinned and have
  neither. After the last column the board offers the `Add list` button
  (`data-kanban-addlist`, `.pi-kanban-addlist-btn`). A 10 px gap
  between columns (8 px below 820 px) and a dim card-meta row (due date, weight,
  children, comments) keep the 2-line cards readable;
- **card** — `#number` (or `project#number` in the global view) + optional
  `closed` chip, a 2-line clamped 13 px title, a chip row (labels up to 3 + `+n`,
  then stacked 18 px initial avatars for the
  assignees, `mine` highlighted) and a meta row: due date (red when overdue,
  amber today/within two days, dimmed in a done column), weight (`w3`), child
  count, comment count. A scoped label chip (`state::doing`, `priority::high`)
  is the GitLab two-tone pill – a soft-tinted scope segment (`state`) and a
  solid name segment, **no `::` glyph on screen**; a plain label keeps its dot
  + text. The card carries **no item actions of its own**: `Close` / `Reopen`
  and `Delete…` are the drawer's header `…` menu at every width (the old
  hover/touch quick-action row and the `⋮` sheet's archive/delete rows are
  gone). Each card is a shadcn `Card` whose own control is a real
  `Button` on the title row (`.pi-kanban-card-open`), and it sits in a
  `.pi-kanban-card-row` next to its mobile-only `⋮` (`.pi-kanban-card-more`, a
  kit `IconButton`; it opens the labels sheet) — the two are **siblings**, so no
  button is nested inside another control's box;
- **detail drawer (v3: GitLab issue page — header actions, one article, 4-field rail)** —
  a right-hand overlay over a scrim (880 px, 780 px ≤ 1100 px, full width ≤ 820 px).
  The head is `<project>#<number>` (mono, `.pi-kanban-detail-key`) on the left and
  `Edit` / `…` / `Reload` / `Close` on the right;
  the single scroll container is a grid of **article + 232 px sticky property rail**
  (≤ 820 px the rail folds into a collapsible `PROPERTIES` block above the article).
  - **head**: `Edit` (`.pi-kanban-detail-edit`, `aria-pressed`) toggles the **Edit
    mode**: the title `Input` and the description `Textarea` open together and one
    `Save` commits both (`validateForm` + `patchFromForm` + `expectedRev`); the
    `Save`/`Cancel` live in the `.pi-kanban-detail-meta` row (below the title on a
    desktop, the fixed mobile bottom bar) and Enter/Escape do the same in either
    editor. `…` (`.pi-kanban-detail-menu-btn`, a Radix `DropdownMenu`) carries the
    item's actions: **Claim/Release** (whichever the item needs, `mine`),
    **Close/Reopen** (the store's `archived` flag — closing also closes the
    drawer) and the red **`Delete…`**, which opens the kit `ConfirmDialog`. No new
    RPC: the same `claim` / `release` / `archive` / `delete` calls the old meta row
    sent. `Reload` re-reads the item and the board, `Close` closes the drawer.
    The meta row no longer holds any item action: it is the Edit-mode action bar
    (and the `closed` chip, and the mobile bottom bar the body's `pb` clears).
  - **article** (top to bottom): the 20 px title → the **markdown-rendered
    description** (`parseMarkdown()` in `ui.ts` → React elements, no innerHTML) →
    **Children** (progress bar `done/total` + open / add / remove, the bar counting
    the children that are closed — `archived` is the only done) → **Linked Items**
    (the item's `links`: type badge, `#number`, title, open / unlink, plus the add
    row with a type and an item `#` — `link` / `unlink` RPCs; it keeps the
    `pi-kanban-rail-related` marker but is no longer a rail group) → **Activity**,
    the **one merged feed** of the comment thread and the history tail
    (`mergeActivity()` in `ui.ts`): two `Checkbox`es (`Comments` / `History`) and an
    `Activity order` `Select` (`Newest First` default / `Oldest First`), a
    `pi-kanban-comment` row per comment (24 px `Avatar` fallback, author, age,
    markdown body) or a `pi-kanban-event` row per event (`actor · eventSummary · ago`),
    and the comment composer at the bottom. A comment also writes an
    `op: "comment"` event, so `mergeActivity` drops those: a comment prints once.
    The `History` `Collapsible` is gone (and with it `DETAILS_SUMMARY` /
    `pi-kanban-details`).
  - **232 px rail** — exactly four groups, in order: **Assignees**, **Labels** (a
    scoped label renders as the dual-segment `Badge`; the popover (`Popover` +
    `Command`) lists the label pool alphabetically and picking one drops its
    same-scope sibling — `toggleScopedValue` — before one `Apply` sends one
    `update { labels }`), **Parent** (`#number title` or `—`, opens the parent item,
    `X` clears it, `parent` RPC) and **Weight**. `Fields` / `Start` / `Due`, the
    `Related` group and the `rev`/timestamps footer are gone (`startDate`/`dueDate`
    stay on the item and in the RPC/tool; the card's meta row still shows the due
    date).
  - **There is no State group and no state select any more**: an item has no
    status, its `state::*` label is just one label in the Labels group.
  - **Nothing is a form by default**: every value is display state (text, tone
    chip, avatar, `—` when empty) and clicking it opens one inline editor
    (title input, description textarea with Save/Cancel, weight/parent inputs, a
    multi-select popover for assignees/labels with one `Apply` = one RPC) — the
    header's `Edit` is the one control that opens two editors at once.
    Enter/blur commits through `validateForm` + `patchFromForm` + `expectedRev`
    (Escape cancels and returns focus; an invalid value keeps the editor open with
    a hint), the patch is always computed against the last server read so a
    single-field edit never reverts someone else's change. Every field is a
    shadcn `Input` / `Textarea`; the comment textarea is the only permanent text
    field;
- **new item** — `+ New` (or a list's `+`, which presets that list's label:
  `labels = [column.label]`) opens
  a centred kit `AppDialog` (`.pi-kanban-dialog-new`, 560 px) with project,
  title, **Labels** (comma separated — `state::todo, bug, web`; scoped labels
  are mutually exclusive) and description; `create` sends `labels` only (there
  is no State field and no `status` param any more);
- **project dialog** — `New project` (`.pi-kanban-dialog-project`) with **name**,
  optional **id** (new projects only) and **description**, and the `Settings`
  icon button for the selected project. The id accepts
  any text and shows the slug it will be saved under (`my-project`), like the
  tool/CLI/RPC. The dialog edits those two fields ONLY:
  `ProjectFormValues` is `{ id, name, description }`, `project_create` sends
  `name`/`id`/`description`, and `project_update` patches only the fields that
  actually changed (`projectPatchFromForm`). `repos`, `paths` and `columns` are
  still part of the project record and of the RPC/tool surface (`PROJECT_PATCH_FIELDS`),
  but the dialog neither shows nor sends them — `updateProject` overwrites a
  field only when the patch carries it, so an existing project keeps its stored
  values (a legacy `columns` list still feeds `projectColumns` /
  `boardConfigFor` for old payloads). `Delete project` on a
  project that still holds items first answers `conflict` with the item count:
  the dialog shows `Delete project (N items)`, which sends `force: true` and
  moves the board to `boards/.trash/`;
- **empty states** — no projects yet ("Create your first project" + a
  `New project` button), a deleted/unknown selected project, no items yet (with
  a `Show Closed list` shortcut next to `+ New`), **all items closed** ("All N
  items are closed" + `Show Closed list`, instead of a misleading "No items
  yet"; the count is `closedCountOf(board)` — the `closed` counts of the rendered
  columns — so it needs at least one list column that can carry them), a
  filter that matches nothing ("No items match your filters" + `Clear filters`),
  and an unparseable board ("Board unavailable." + `Retry`);
  both views keep their columns when they are empty, so an empty board shows its
  columns (the column `+` stays reachable) instead of an empty screen;
- **deleting an item asks first** — one question for the whole board: the
  drawer's `…` → `Delete…` opens the kit confirm
  dialog (`.pi-kanban-dialog-confirm`, 420 px, `titleId`/`descriptionId`), warn
  when the item is not closed ("Delete anyway" sends `force`), renders a failure
  inline, and re-snapshots on `conflict` (it takes the `current` item the RPC
  reported, so the next press goes through) or closes on `not-found`. The drawer
  reports the request through `actions.requestDelete()` (`setCardDelete(item)` in
  the panel): the old inline `pi-kanban-confirm` block and the drawer's own
  Escape guard (`onConfirmChange`) are gone — Escape closes this dialog first,
  then the drawer;
- **an item deleted elsewhere closes its drawer** — `loadItem` receiving
  `not-found` (the item was deleted here or by an agent/CLI) closes the drawer
  and toasts `… is gone — it was deleted` instead of keeping stale data on
  screen (`item` answers `not-found` for a deleted item, and a pushed frame
  re-reads the open item);
- **dialogs own Escape** — the two in-tree drawers (the detail drawer and its
  loading skeleton) are `role="dialog" aria-modal="true"` and take focus on
  open, and so are the three kit dialogs (`AppDialog` sets an explicit
  `aria-modal="true"`, which Radix itself does not), so the host's
  Escape (`escapeIsFree` yields to `[aria-modal="true"]`) closes only the
  open surface instead of leaving the kanban main view; Escape inside a text
  field is left alone (an inline editor cancels itself and returns focus to the
  value it was opened from, a popover closes itself and stops the event) and the
  `Close`/`Cancel` buttons still work. Escape priority: the delete
  dialog first (the drawer's `…` → `Delete…` opens it), and only then the
  drawer. The labels sheet is the shadcn `Sheet` (Radix
  dialog: Escape, the overlay click and the focus trap come from the primitive)
  and the plugin keeps its **capture-phase** Escape handler in front of it, so
  one press closes only the sheet and never a drawer underneath; the filters
  sheet (still
  in-tree, one DOM with the wide toolbar) owns Escape in the capture phase the
  same way. Clicking the drawer's scrim also closes it — except while
  the open drawer holds unsaved edits (an open inline editor or popover, or the
  header's Edit mode), where the click is ignored so a draft is never dropped
  silently (`onDirtyChange`). The kit form dialogs block the dialog's own
  dismiss paths (outside click, the × button) while the form is dirty, and block
  Escape only while focus sits in a field — see **Known limitations** for the
  exact rule.

### Mobile board (≤ 820 px, 390×844 portrait)

The 820 px breakpoint is the host's `MOBILE_LAYOUT_QUERY`, the drawer's rail
breakpoint and `MOBILE_LAYOUT_BREAKPOINT_PX` in `ui.ts` — one number, three
surfaces. Below it the board switches to `data-kanban-layout="mobile"`; a wide
board keeps `wide` and is unchanged, and every mobile-only node is hidden above
the breakpoint (the `max-[820px]:*` utilities and the layout CSS's
`.pi-kanban-filters { display: none }`):

- **one-row toolbar** — project select · search · `+ New` · filters · live dot.
  `New project`, the settings button, the List Options menu and refresh
  (`data-kb-wide-only`), the filter selects, the chips, `Clear` and the result
  count move into the
  **filters sheet**: `.pi-kanban-filterbtn` (funnel + `activeFilterCount` badge)
  sets `data-kanban-filters="open"` on `.pi-kanban`, and the very same
  `.pi-kanban-filters` container becomes a bottom sheet (`role="dialog"
  aria-modal="true"`, `aria-labelledby`, `tabIndex={-1}` + focus, Escape in the
  capture phase, backdrop click, `Done` / `Clear filters`) — that layout (fixed
  `inset`, `max-height: 82dvh`, the sticky footer) is the one piece of the
  filters sheet that stays in the layout CSS, because it is a positioned
  container and not a control's appearance. The two `<select>`s
  are rendered **once** — the sheet never copies them — plus labels, a `List
  options` block with two checkbox rows (`Show Open list` / `Show Closed list`,
  a shadcn `Checkbox` inside a 52 px `<label>` row, writing the same board
  config the desktop menu writes — in both views, nothing is disabled) and
  `New project` /
  `Project settings` / `Refresh board`
  rows (52 px rows, `SHEET_ROW`). The trigger carries `aria-haspopup="dialog"
  aria-expanded aria-controls` and takes focus back on close;
- **column strip** — `.pi-kanban-cols-nav` (`role="group"`, `aria-label="Board
  columns"`) lists every rendered LIST as a 44 px tab: tone dot + name + count
  (`Open`/`Doing`/… — the strip, `jumpToColumn` and `activeColumn` follow
  `view.board.columns`, so hiding Open with the List Options menu renumbers the
  tabs by itself). The
  current tab is `aria-current="true"` (accent underline) and the current column
  gets `data-active="true"`; tapping a tab scrolls the board to it
  (`columnScrollLeft`), a swipe scrolls it back (`columnIndexFromScroll` on a
  rAF-throttled `scroll` listener), and the position is announced through a
  visually hidden `aria-live="polite"` span (`.pi-kanban-sr`, `columnPositionLabel`,
  e.g. `Todo — column 2 of 6`). The strip keeps the active tab in view when it
  scrolls;
- **one column per swipe** — ≤ 820 px the board gets `scroll-snap-type: x
  proximity` + `scroll-padding-left: 8px` + `overscroll-behavior-x: contain`; ≤
  640 px it hardens to `x mandatory`, and every column is `scroll-snap-stop:
  always` so a flick never skips one (the `scroll-snap-*` values are
  `max-[820px]:[…]` / `max-[640px]:[…]` utilities on `.pi-kanban-board` and
  `.pi-kanban-col`). The column width is unchanged
  (`min(82vw, 320px)` on a phone, 240 px at 641–820) and the 54 px peek of the
  next column is the only "there is more" hint — the scrollbars are hidden;
- **cards** — `min-height: 64px`, padding 11/12, title 14.5/1.4 (3 lines), meta
  11.5 px, labels 20 px, column `+` 40×40 on touch, and `touch-action: pan-x
  pan-y` so iOS keeps the horizontal pan;
- **no touch drag: the labels sheet** — a `pointerType === "touch"` press never
  starts the pointer drag (the browser cancels it anyway and the board needs the
  pan). Instead `⋮` on the card — or resting a finger on it for 450 ms
  (`LONG_PRESS_MS`, 8 px slop, a short `navigator.vibrate`) and **lifting it** —
  opens `[data-kanban-sheet="labels"]`: the shadcn `Sheet` (`SheetContent
  side="bottom"`, portalled to `document.body`, `aria-label="Labels for <key>"`,
  `aria-modal="true"` added explicitly because Radix does not set it, `82dvh`,
  the safe-area padding and the `pi-kanban-sheet` marker). It is a **Labels
  panel, not a move-to picker**: `labelTargets()` lists the item's board label
  lists in board order plus any other label the card carries that has no list of
  its own, so `state::todo` and `yauth` are rows of the same checklist. A row
  shows the full label, its `labelTone` dot, the column count when the board
  renders it as a column and a ✓ while the card carries it
  (`aria-pressed`); ticking adds the label, unticking removes it — one
  `update { labels }` (`toggleScopedValue`: a scoped label replaces its
  same-scope sibling) per tap, toasting `#9 + yauth` / `#9 − yauth`. The sheet
  **stays open** so several labels can be changed in a row, and the rows follow
  the board as it refreshes; below them a single `Open details` row (the sheet
  carries **no** `Close` / `Reopen` / `Delete…` rows any more — those are the
  drawer's `…` menu). **The sheet opens on
  the release, never on the timer while the finger is still down**: a row
  mounted under a resting finger receives the click the browser synthesizes
  when that finger lifts (measured before: it moved the item two columns over
  and closed the sheet). The 450 ms timer only arms the press, `pointerup`
  opens it, and the lift's own click is swallowed by a one-shot **capture-phase**
  guard (`swallowLiftClick`) that disarms on the first click, after 600 ms, or —
  the important part — on the next `pointerdown`/`touchstart`, so a real tap on a
  row right after the sheet opens is never eaten. Focus: the sheet takes it,
  Escape closes **only** the sheet (capture phase, so a drawer underneath stays)
  and focus goes back to the `⋮` with `preventScroll`. A sheet whose item
  disappears (deleted elsewhere, or the card left every rendered list after its
  last label was unticked with Open hidden) closes itself. Desktop and pen drag
  are untouched;
- **detail drawer = full-screen sheet + fixed bottom action bar** — the drawer
  root carries `max-[820px]:fixed max-[820px]:inset-0 max-[820px]:h-[100dvh]
  max-[820px]:w-full max-[820px]:pt-[env(safe-area-inset-top)]` (and the layout
  CSS re-imposes `height: var(--app-h)` while `html.keyboard-open`), so it
  covers the host's `Back to session` header. The existing
  `.pi-kanban-detail-meta` row becomes the fixed bottom bar
  (`max-[820px]:fixed max-[820px]:inset-x-0 max-[820px]:bottom-0`, same
  `--app-h` lift) — **no DOM is copied**: it carries the Edit mode's
  `Save`/`Cancel` (44 px) and the `closed` chip; the item's actions
  (Claim/Release, Close/Reopen, `Delete…`) live in the header's `…` menu at every
  width, the Labels group (44 px chips, in the property rail above the article)
  is one tap away, and `.pi-kanban-drawer-body.pi-kanban-detail-body` gets a 96 px +
  safe-area `padding-bottom` so the last block and the composer clear it. The
  kit dialogs are centred modals at every width;
- **reading comfort** — title 19 px, description 15.5/1.65, comments 15/1.6,
  comment author 13 px, code 13/1.55, the `PROPERTIES` summary is a 44 px row, the
  rail group pencils are 40×40 on a phone (see **Known limitations**), inline
  editors 40 px. The composer textarea is 16 px (`min-height: 88px`,
  `enterKeyHint`, scrolls itself into view on focus) — it used to lose to
  `.pi-kanban-composer .pi-kanban-textarea { font-size: 12.5px }`, which made
  iOS Safari zoom on focus;
- **no 300 ms delay / no tap highlight** — `.pi-kanban {
  -webkit-tap-highlight-color: transparent }` and `touch-action: manipulation`
  on every control (the kind buttons through the mobile CSS block, the rest as
  utilities), `overscroll-behavior: contain` on the board and the sheets.
  At 390×844 `document.scrollWidth === innerWidth` in every state (board, both
  sheets, drawer, confirm dialog).

Markers, data attributes and pure helpers. The components are Tailwind now, so
the `pi-kanban-*` classes that remain are **markers** (hooks for the e2e checks
and the layout CSS), not styling: `.pi-kanban-sr`, `.pi-kanban-bar-break`,
`.pi-kanban-filters`, `.pi-kanban-cols-nav`, `.pi-kanban-cols-tab`,
`.pi-kanban-filterbtn`, `.pi-kanban-card-row`, `.pi-kanban-card-more`,
`.pi-kanban-card`, `.pi-kanban-card-title`, `.pi-kanban-num`, `.pi-kanban-col`,
`.pi-kanban-col-name`, `.pi-kanban-col-actions`, `.pi-kanban-closed-chip`,
`.pi-kanban-drop`, `.pi-kanban-ghost`, `.pi-kanban-live`, `.pi-kanban-search`,
`.pi-kanban-resultcount`, `.pi-kanban-filter-chip`, `.pi-kanban-listmenu-btn`,
`.pi-kanban-listmenu-content`, `.pi-kanban-new-item`, `.pi-kanban-refresh`,
`.pi-kanban-notice-dismiss`, `.pi-kanban-notice-retry`, `.pi-kanban-empty`,
`.pi-kanban-skel`, `.pi-kanban-drawer`, `.pi-kanban-drawer-body`,
`.pi-kanban-detail-body`, `.pi-kanban-article`, `.pi-kanban-detail-title`,
`.pi-kanban-title-input`, `.pi-kanban-detail-key`, `.pi-kanban-detail-edit`,
`.pi-kanban-detail-menu-btn`, `.pi-kanban-detail-menu-content`,
`.pi-kanban-detail-meta`, `.pi-kanban-edit-save`, `.pi-kanban-edit-cancel`,
`.pi-kanban-activity-controls`, `.pi-kanban-activity-order`, `.pi-kanban-desc`,
`.pi-kanban-desc-actions`, `.pi-kanban-desc-empty`, `.pi-kanban-desc-textarea`,
`.pi-kanban-rail`, `.pi-kanban-rail-summary`, `.pi-kanban-rail-edit`,
`.pi-kanban-rail-related` (the article's Linked Items section),
`.pi-kanban-editable`, `.pi-kanban-editable-hint`, `.pi-kanban-inline-input`,
`.pi-kanban-chip-btn`,
`.pi-kanban-label`, `.pi-kanban-pop`, `.pi-kanban-pop-filter`,
`.pi-kanban-pop-opt`, `.pi-kanban-pop-foot`, `.pi-kanban-composer`,
`.pi-kanban-composer-row`, `.pi-kanban-comment`, `.pi-kanban-event`,
`.pi-kanban-dc-section`,
`.pi-kanban-md`, `.pi-kanban-md-*`,
`.pi-kanban-dialog-{new,project,confirm}`, `.pi-kanban-sheet`,
`.pi-kanban-sheet-scrim`, `.pi-kanban-sheet-row`, `.pi-kanban-scrim`,
`.pi-kanban-action`, `.pi-kanban-card-open`, `.pi-kanban-labels-sheet`,
`.pi-kanban-scoped` / `.pi-kanban-label-plain` (the two-tone pill), the column
fold / menu / addlist markers (`.pi-kanban-col-fold`, `.pi-kanban-col-menu-btn`,
`.pi-kanban-colmenu-content`, `.pi-kanban-addlist*`), the dialogs' markers
(`.pi-kanban-dialog-addlist`, `.pi-kanban-new-*`, `.pi-kanban-project-*`) and the
notices (`.pi-kanban-closed-notice`, `.pi-kanban-unlabeled-notice`).
(Gone with the redraw: `.pi-kanban-details` / `.pi-kanban-details-summary` — the
History `Collapsible` is the merged Activity section now — and
`.pi-kanban-confirm`, the drawer's inline delete confirmation; and with the
un-gated global view `.pi-kanban-card-btn` / `.pi-kanban-card-actions` — the
card has no item actions any more.)
**Replaced hooks** (K2-B): the old `data-kanban-new` / `data-kanban-project`
attributes are gone — the two form dialogs are addressed by
`pi-kanban-dialog-new` / `pi-kanban-dialog-project` (and the confirm by
`pi-kanban-dialog-confirm`); the `data-tone` attributes on the chips, the column
dot and the popover options are gone — the tone is a `TONE_DOT` / `TONE_TEXT`
utility now (nothing else in the repo referenced either hook).

Data attributes that stay: `data-kanban-layout`, `data-kanban-filters`,
`data-kb-wide-only`, `data-kanban-sheet`, `data-kanban-sheet-row`,
`data-kanban-sheet-label`, `data-kanban-list` (`label`/`open`/`closed` on a
column and on a labels-sheet row), `data-kanban-listoption`
(`show-open-list`/`show-closed-list`/`add-list`), `data-kanban-column`,
`data-kanban-column-handle`, `data-kanban-column-menu`,
`data-kanban-column-move` (`left`/`right`), `data-kanban-column-remove`,
`data-kanban-column-collapse` (the header chevron) /
`data-kanban-column-collapse-menu` (the same fold in the `…` menu),
`data-kanban-column-collapsed`, `data-kanban-column-dragging`,
`data-kanban-addlist`, `data-kanban-card`,
`data-kanban-detail`, `data-kanban-detail-loading`, `data-active`,
`data-kb-field`, `data-kb-pop-toggle`.

Pure helpers in `ui.ts`: `MOBILE_LAYOUT_BREAKPOINT_PX`, `isMobileLayout`,
`boardGapPx`, `columnIndexFromScroll`, `columnScrollLeft`,
`columnPositionLabel`, `labelTargets` (`LabelTarget` — the Labels sheet rows),
`currentListId`, plus the label/list model: `labelScope` / `labelName` /
`isScopedLabel` / `canonicalScopedLabel` / `withScopedLabel` /
`withoutScopedLabel` / `labelMatches` / `listIdForLabel` (mirrors of
`kanban/model.ts`, asserted against it in `ui.test.ts`), `DEFAULT_BOARD_LISTS`
(**empty** — a new board has no label list, mirroring `defaultBoardConfig()`)
/ `OPEN_LIST` / `CLOSED_LIST` /
`DEFAULT_LIST_OPTIONS` / `listName` / `listTone` / `visibleLists` /
`listForId` / `projectBoardLists` / `itemInList` / `listMoveLabels` /
`dropLabels` (add the target label, drop the source list's label) /
`listOptionsOf`, the board-list config edits `labelListsOf` / `boardListPatch` /
`addLabelList` / `removeLabelList` / `moveLabelList` / `columnDropIndex`, the
drop plan `planDrop` (`DropPlan` — labels + archive + order, for a drag step and
for `h`/`l` alike), `toggleScopedValue`, and the de-duplicating
`boardItemCount`. `statusOfItem`, `statusOfLabels`, `normalizeStateName`,
`LEGACY_STATE_ALIASES`, `planMove`, `columnDropStatus`, `STATE_SCOPE` /
`DEFAULT_STATE` / `DEFAULT_STATE_LABELS`, `isStateLabel` / `stateLabel`,
`moveTargets` / `MoveTarget`, `planListMove` / `listDropPlan` are **gone**:
there is no state special case and no move-to concept left.

Theme:

- every colour is a **host CSS variable** — either through the bridged Tailwind
  palette (`bg-primary` = `--accent`, `bg-secondary` = `--bg-elev-2`,
  `bg-card` = `--bg-elev`, `bg-accent` = `--bg-hover`, `border-input` =
  `--border-strong`, `text-muted-foreground` = `--text-dim`, `text-faint` =
  `--text-faint`, `bg-warning` / `bg-destructive` / `text-destructive-foreground`
  = the `--amber*` / `--red*` families) or as a single `var(--x)` reference for
  the two tokens the bridge does not expose (`bg-[var(--bg-active)]`,
  `bg-[var(--blue)]`, `bg-[var(--purple)]`), so the board follows
  `<html data-theme>` (Auto / Dark / Light in the pi-web chrome) with no JS of
  its own; `ui.test.ts` fails on any literal colour in `web.css` or in the
  layout CSS (outside the `--kb-card-shadow*` / `--kb-scrim` block) and on a
  `var(--x, fallback)` that would shadow the theme. The only variable
  the mobile rules read beyond that list is the host's `--app-h`, and only
  under `html.keyboard-open` (the host sets both together), which is why it is
  in `HOST_TOKENS` with no fallback;
- the layer order is **canvas `--bg` → column → card**, one 1px border and a
  very low shadow per layer. The light theme's elev tokens go the other way, so
  the flip is one Tailwind variant pair: the column is `bg-secondary
  dark:bg-card`, the card `bg-card dark:bg-secondary` (the plugin-local block is
  only the column width / radii / drawer width, the card shadows and the
  scrim — those are the three `--kb-*` values the light theme still overrides);
- column and label dots are semantic buckets (`listTone` / `labelTone` in
  `ui.ts`: `accent` / `amber` / `blue` / `purple` / `red` / `dim`), mapped by the
  `TONE_DOT` / `TONE_TEXT` tables in `web.tsx` to `bg-primary` / `bg-warning` /
  `bg-[var(--blue)]` / `bg-[var(--purple)]` / `bg-destructive` / `bg-faint` (and
  the matching `text-*` for a scoped chip's scope segment). `Open` is blue,
  `Closed` dim and **every** label list hashes like the label it names —
  `state::todo` and `yauth` are coloured by the same rule (a label chip uses the
  same colour for its name segment, so a `state::*` chip matches its list dot).
  The neutral dot is the host `--text-faint` in both themes (no
  lighter override): a 6 px dot is a non-text indicator and has to clear 3:1 on
  every surface it sits on (`#5a6574` light → 5.22:1 on a column, 5.92:1 on a
  card, 4.72:1 on a chip; `#788494` dark → 4.83:1 / 4.51:1 / 3.82:1), and
  `ui.test.ts` computes those ratios. A label's bucket is a stable FNV-1a hash
  of its lowercase name, so the same label keeps its dot in every project and
  both themes, and the chip text always stays `--text-dim` on `--bg-active`
  (≥ 5.9:1 dark, ≥ 7.0:1 light);
- a **scoped label** (`state::doing`, `priority::high`) is the GitLab two-tone
  pill: ONE pill, two flush segments, **no `::` glyph on screen** — the scope on
  the tone's soft tint (`TONE_SOFT_BG` + `TONE_TEXT`) and the name on the tone's
  solid fill (`TONE_SOLID_BG` + `TONE_ON_SOLID`). The three pill tables live
  next to the dot tables and cover every tone (`dim` falls back to
  `--bg-active`); every value is a single host token (`--accent[-soft]`,
  `--amber[-soft]`, … , `--accent-contrast`, `text-background`), so no literal,
  no `color-mix` and no extra `@theme` bridge entry — `web-css.test.ts` keeps
  the `@theme inline` mirror verbatim. The container (`LABEL_CHIP_SCOPED` on a
  card, `CHIP_BTN_SCOPED` in the drawer rail) carries no padding, no gap and no
  fill of its own: the segments own all three, and `items-stretch` makes the
  split run the full 18 px / 22 px pill height. Contrast: the name segment is
  `text-background` on the solid tone (dark ≈7–9:1 on `--amber`/`--purple`/
  `--blue`/`--red`, light ≈5.2–6.5:1, the tightest being `--red #cf0009` at
  ≈5.2:1) and the scope segment reuses the host pair the palette already
  guarantees on its own soft tint. A plain label keeps its tone dot + text;
- `prefers-reduced-motion: reduce` drops the skeleton pulse, the sheet
  animation and the transitions (the closed chip / rail pencil /
  column handle / column fold chevron transitions included — their selectors
  stay listed in the layout CSS for that reason only);
- the closed chip, the List Options menu
  (`bg-popover`, `text-muted-foreground` items that go `text-foreground` on
  hover, accent ✓), the scoped pill (soft scope segment, solid name segment),
  the Add list picker and the confirm dialog (the one delete question, opened by
  the drawer's `…` → `Delete…`) use
  only those tokens too, so they follow the theme with no extra colour of their
  own.

**Folded lists.** A column head carries a chevron `IconButton`
(`data-kanban-column-collapse`, `aria-expanded={!isCollapsed}`,
`label="Collapse <list>"` / `"Expand <list>"`); the `…` menu repeats the same
handler as `Collapse list` / `Expand list` (a finger has no hover to reveal the
chevron). A folded column is a **narrow strip** (`w-[168px] flex-[0_0_auto]
self-start` instead of `flex-[0_0_var(--kb-col-w)]`, so it no longer stretches
to the board height) that keeps its head — tone dot, name, `ColumnCount`, the
`+N closed` chip, the chevron and the `…` menu (the head's `+` is dropped while
folded) and renders **no** `pi-kanban-col-items` / `data-kanban-card` (the
items container is conditionally rendered; the local `collapsed` Set is the
source of truth). The fold state is a **view preference, not board config**:
`collapsed: Set<string>` of column ids, lazily read from `localStorage` under
`collapsedKey(scope)` (`pi-kanban:collapsed:<projectId|all>`, the pure helper in
`ui.ts`) and written back on every toggle, with the storage access guarded the
same way `pi-web/tree.ts` guards its fold state (`globalThis.localStorage`
probe + `try/catch`; a browser that refuses storage keeps the Set in memory).
Switching the view (All projects ↔ a project) reloads the fold state from the
new key. **A folded column is never filtered out of `cols`**: it keeps its
`[data-kanban-column]` element (168 px wide, head-only height), so
`resolveDropTarget` still picks it by horizontal distance (it reads the cards
*inside* the column — there are none, so the drop index is 0), `planDrop` still
adds the list's label, and `columnMidpoints` still sees it as a reorder slot.
The only feedback lost is the `pi-kanban-drop` line inside the column; the
column's own `isTarget` outline (`drop border-primary-border
shadow-[0_0_0_2px_var(--accent-soft)]`) marks the landing spot. The mobile tab
strip is unchanged: tapping a tab still only jumps to the column.

Interactions:

- **drag & drop** (pointer events, no DnD dependency): pointerdown on a card,
  ≥6 px movement starts the drag (a click without movement opens the drawer; a
  click right after a drag is swallowed). A **touch** pointer never drags: it
  goes to the 450 ms long-press / labels sheet described above, so a phone can
  label a card at all and the board keeps its horizontal pan. While dragging,
  the drag remembers the list it started in (`from`), the source card stays
  in place dimmed (`.dragging`: `opacity-40 rotate-[1.5deg]`), the pointer picks
  the column by horizontal band and the
  insertion index by the cards' vertical midpoints (the dragged card excluded),
  the target column gets a ring + a drop line at the insertion slot (column
  tail included), the pointer near the board edge auto-scrolls it, and a ghost
  follows the cursor. The drop runs `planDrop` (labels + archive + `order`) and
  sends **`update { patch: { labels?, archived?, order? }, expectedRev }`** —
  there is no `move` RPC and no list target: a label list adds its label and
  drops the label of the list the card came from (`dropLabels`, so
  `state::todo` → `state::doing` and `yauth` → `ui` are the same move), a closed
  card dropped onto ANY label list is reopened (`archived: false`), Open reopens
  and Closed closes (labels untouched), and a drop that changes nothing is a
  no-op (no write). In the global view the drop only changes the labels/archive
  (the `order` of several boards is unrelated), so the item goes to the tail of
  its own project's list;
- **keyboard**: `Tab` to a card, `Enter`/`Space` opens it, `h`/`l` (or
  `←`/`→`) step it to the previous/next rendered list (the list it starts from
  is the first label list it carries, else Open/Closed — `currentListId`, with
  no state priority — and the step is the same `planDrop` as a drag, so the
  adjacent label list gains its label and the one the card leaves drops its own,
  and a list the card is already in is a no-op) and keep focus on it; `Esc`
  closes the drawer (but not while a text field is focused — the host then
  handles it), and the card only reacts to its own keydown (a key press on the
  card's `⋮` / title button belongs to that button);
- **detail editing**: every edit goes through an RPC and is applied from the
  response; after each write the board and the open item are re-read. The form
  sends only the fields that changed (`patchFromForm`) with `expectedRev`; a
  `conflict` raises a toast + inline notice and reloads the item from disk;
- **live refresh**: the `board` stream keeps the cards current, and a new frame
  re-reads the open drawer while keeping the user's unsaved draft.

### Known limitations & intentional behaviour differences

The shadcn migration (K2) changed three behaviours on purpose, and a few
pre-existing rough edges are still open:

- **the three forms are centred modals, not right-hand drawers.** `New item`,
  `Project settings` / `New project` and the delete confirmation are the kit
  `AppDialog` (Radix `Dialog`, portalled to `document.body`) at 560 / 560 /
  420 px. They used to be `.pi-kanban-drawer` panels docked to the right. Reason:
  the plugin's `--kb-*` variables live on `.pi-kanban`, so a portalled surface
  can only use host tokens, and a centred modal is what the host's own dialogs
  look like. Focus is trapped inside, returned to the opener on close, and
  `aria-modal="true"` is set explicitly (the host's Escape shield needs it).
- **a dirty form blocks outside-click and ×, not Escape.** Both form dialogs
  return early from `onOpenChange` while the form is dirty (`if (dirty)
  return;`), so a scrim click and the header × are ignored until `Cancel` (or
  the primary action). **Escape is only blocked while focus is in a field**
  (`AppDialog`'s `ownsEscape`, plus the panel's window handler, both skip
  `input`/`textarea`/`select`): with focus anywhere else in the dialog, Escape
  still closes it and the draft goes — the panel's own window-Escape handler
  (`setDetail(null)`, unchanged since before the migration) closes the open
  dialog. That matches the pre-shadcn behaviour, where the *drawer* scrim was
  guarded but Escape outside a field closed the panel.
- **the confirm dialog's `busy` now swallows Escape and outside clicks** while
  the delete RPC is in flight (`AppDialog`'s busy rule: every dismiss path is
  ignored). Before, only the confirm button was disabled.
- **the rail pencils are 40 px on a phone, not 44 px.** `RAIL_EDIT` asks for
  `max-[820px]:size-11`, but the host's **unlayered**
  `@media (max-width: 820px) { [data-kit="icon-btn"] { width: 40px; height: 40px } }`
  wins over a `@layer utilities` class, so the kit `IconButton` renders 40×40
  (they were 44×44 before K2-B). Still above the 40 px touch floor; the other
  phone targets (selects, `Input`s and the drawer's bottom-bar `Btn`s through
  `h-11`, card actions / `⋮` through `h-10`) are 44 / 40 px as documented.
- **the markdown container no longer carries the host `markdown` class** — the
  host's `.markdown *` rules are unlayered and would outrank every Tailwind
  utility inside, so the plugin brings its own typography utilities instead.
- **the child progress bar carries its value in text, not in `aria-valuenow`.**
  The vendored `ui/progress.tsx` destructures `value` but does not forward it to
  `ProgressPrimitive.Root`, so the Radix root stays `data-state="indeterminate"`
  and emits no `aria-valuenow` / `data-value` (only the indicator's
  `translateX` reflects the ratio). The plugin therefore labels the bar with
  `aria-label="N of M children done"`, keeps the `done/total` `title` and renders
  the same numbers as visible text next to it. Fixing it belongs in the host
  component (`value={value}` on the root), not in the plugin.
- **pre-existing, not introduced by K2 or K3**: in the aggregated (All projects) view
  an item that sits in Open and in a label list renders in **both** columns
  (`boardItemCount` is de-duplicated, the cards are not); the `red` tone chip
  text is **3.92:1** in the dark theme and the `amber` tone **4.49:1** in the
  light theme (both just under AA for text — the dot itself is a non-text
  indicator and clears 3:1); closing the detail drawer does not restore focus
  to the card that opened it (focus falls to `<body>`); at **641–820 px** the
  tab strip can snap back — `boardGapPx()` returns 10 px above 640 px while the
  `@media (max-width: 820px)` board rule sets `gap: 8px`, and at 800×900 the
  four 240 px columns only leave `maxScrollLeft = 200`, so tapping a later tab
  scrolls as far as it can and `onBoardScroll` re-derives the second column.
- the labels sheet keeps its focus on the sheet itself (a tick no longer closes
  it and jumps columns), so the old long-press focus handover to the target
  column's tab is gone with the move sheet.
- **the project dialog edits name + id (new) + description only** — the
  Repositories, Local paths and Columns textareas are gone. The fields stay on
  the project record and in the RPC / tool / CLI surface (`PROJECT_PATCH_FIELDS`,
  `projects.ts`, `kanban-tool.ts`), and a save never sends them, so a stored
  `repos` / `paths` / `columns` value is preserved (an old `columns` list still
  feeds `projectColumns` / `boardConfigFor`). Editing them is the `projects`
  tool, the CLI or `boards/projects.json`.
- **the drawer's Activity `Oldest First` is the item view's tail** — `itemView`
  sends the last 20 events (`ITEM_VIEW_EVENTS_TAIL`), so chronological order
  starts at the 20th-newest event, not at the item's `create`; comments (up to
  200) are complete. Widening the tail is a `query.ts` / RPC change, deliberately
  out of the web-only pass. Comments and events share one `ts` space: an event
  and a comment written in the same millisecond keep the comment first.
- **the drawer's `…` menu replaces the article's action row** — Claim/Release,
  Close/Reopen and `Delete…` are menu items at every width (the mobile bottom bar
  keeps the Edit-mode `Save`/`Cancel` and the `closed` chip, but no item action),
  and the delete question is the one kit `ConfirmDialog` (the card carries no
  `Delete…` of its own any more). The
  `reload` / `expectedRev` / conflict-reload paths are unchanged.
- **the fold state is a browser view preference** — `localStorage` under
  `pi-kanban:collapsed:<projectId|all>` (`collapsedKey`), never board config and
  never written to `projects.json`: another browser, another profile or a
  cleared storage opens every list unfolded, and a list folded in one view
  (All projects vs a project) stays independent from the other.
- **the global overview's empty-board edge** — the overview's board config is
  `projects.json.globalBoard` (written by `global_board_update`, kept through
  every project write). With `lists: []` **and** `showOpenList: false` the board
  has no column at all: `emptyStateOf` falls back to its "No items yet" screen
  (`closedCountOf` only sums rendered columns) while the closed notice above it
  still names the hidden closed items and offers `Show Closed list` — turn the
  Open list or a label list back on to see them. Removing the last label list is
  a legal write either way (`lists: []`); Add list is the way back, in both
  views.
- **`global_board_update` validates in the RPC, not in the kernel** — the store
  helper `updateGlobalBoard` merges whatever it is handed, so a caller that
  bypasses the RPC (`updateGlobalBoard(root, { lists: "x" })`) is a silent no-op
  rather than an error. The RPC rejects a non-array `lists` / a non-boolean
  switch (`invalid`, nothing written).
- **the `blue` and `accent` tones are the same host token** (`--blue ==
  --accent`, `#00bba7` dark / `#00786f` light), so two labels hashing to those
  buckets get indistinguishable scoped pills — the same limit the tone dots have
  and a property of the host palette, not of the hash.

### Board lists: known behaviour & trade-offs

- **an item shows in two lists at once** — Open holds every non-archived item
  and every label list it carries holds it too (GitLab behaviour, not a bug).
  `N items` is de-duplicated, but a card really is on screen twice. Dragging it
  out of one list leaves it in the other: dropping the Todo card onto Doing
  removes `state::todo` and adds `state::doing`, and the Open column still shows
  it. `h`/`l` starts from the first label list it carries so it does not
  ping-pong.
- **`order` is one value per item** — an item has the same position in every
  list it sits in; the drop `order` is computed inside the target list.
- **no bulk edit** (multi-select cards + bulk label/close).
- **list edits are last-write-wins**: `Add list`, `Remove list` and a reorder all
  send the WHOLE `board.lists` array and neither `project_update` nor
  `global_board_update` carries an
  `expectedRev`, so two tabs editing the lists at the same moment end with the
  later write. Opening or closing a card never touches the list config (and vice
  versa).
- **the list toasts follow the reply**: `Add list` / `Remove list` await the
  board-config answer (`project_update` / `global_board_update`) and only toast
  on success — a refusal is reported by
  `run()` (notice + error toast), never as a fake "Removed the … list". Removing
  the LAST list is a real edit: the board is left with Open/Closed only
  (`lists: []`, accepted by the RPC, the tool and `normalizeBoardConfig`).
- **a label-less item disappears when Open is hidden**: it sits in the Open list
  only, so with `showOpenList` off it is in no column. `board.hiddenUnlabeled`
  counts them and the board shows a notice ("N unlabeled item(s) are hidden
  because the Open list is off — turn on Show Open list (List Options) or give
  them a label") instead of hiding them without a word. Items whose labels match
  no board list are not counted — only truly label-less ones.
- **a stale `closedAt` on an unarchived item is ignored**: items closed by the
  pre-GitLab `status` → `closed` mirror can still carry a `closedAt` timestamp
  while `archived` is false. `archived` is the only authority for the Closed
  list / `closedAt` never drives a render; the v4 cleanup migration drops the
  stale stamp and nothing here rewrites item data for it.
- **a `…` menu / drag handle only exists on a label list**: Open and Closed are
  structurally pinned by `visibleLists` (first / last). The global overview has
  its own board config (`projects.json.globalBoard`, `global_board_update`), so
  its label lists carry the same controls as a project's — the only difference
  is that a label list there **buckets the items of every project** that carry
  the label.
- **a finger has no column drag**: `pointermove` is cancelled for touch (the
  board needs the horizontal pan), so reordering on a phone/tablet goes through
  the `…` menu's `Move list left` / `Move list right`.
- **the history's `move` op is a historical classification**: the store logs a
  patch that touches only `labels`, `order` and/or `closedAt` under the op
  `move` (`EVENT_OPS` in `kanban/model.ts`, picked by `eventOpFor` in
  `kanban/store.ts`) although the facet has no `move` method and no list target
  — a close/reopen is `archive`, any other patch `update`. A history line reads
  `move · labels: — → state::doing`. No new op is ever invented, so an old
  reader keeps every event.
- **an item has no `status`**: it carries `labels` and `archived` and nothing
  else. A label-less item sits in the Open list only; `childProgress` counts a
  child as done when it is **closed** (`item.childItems[].archived`, the only
  done — `done` marks the Closed list only), and a `status` row in an OLD event
  line is dropped when the history is rendered.
- **label colours are hashed**, not stored: there is no label colour field and
  no built-in label palette — every label (a `state::*` one included) hashes
  to its tone. `columnTone` / `CANONICAL_TONE` in `ui.ts` are **legacy only**:
  they colour a pre-v3 `{id, canonical}` column payload that still reaches
  `listTone`; a board list itself is coloured by `labelTone`.
- **columns are deprecated**: `columns` stays in every payload and in
  `projects.json` for old readers; the board renders `board.lists`.
- **unknown fields in `meta.json` / `projects.json` are dropped on any rewrite**
  (a pre-existing rule of the store, not new to the web facet): both files are
  re-serialised from their normalised shape whenever the store, the tool, the
  CLI or this RPC writes them, so a hand-added key in `meta.json` or in a
  project entry does not survive the next write. Item files go through
  `normalizeItem` on an ordinary write (same rule); only the board-list
  migration overlays `labels` / `rev` onto the raw JSON (and drops the legacy
  `status` field), so an extra per-item key survives that one pass and is then
  dropped by the next ordinary write.

## Build

```bash
cd /home/sang/.pi/agent/extensions/pi-panel && \
node /home/sang/.pi/agent/extensions/pi-web/scripts/build-plugin-web.mjs pi-web/kanban
# built /home/sang/.pi/agent/extensions/pi-panel/pi-web/kanban/web.js (841734 bytes)
```

Run it **from `pi-panel`** (Rolldown labels every inlined module with a
cwd-relative comment, so another cwd yields different bytes for identical
sources). The committed bundle was built from that cwd: 841,734 bytes, md5
`00c6a14a3986de92fa03297bb550328a` (rebuilding twice from the same cwd is
byte-identical). Size history: 836,556 bytes in the K3 bundle (`4b581617…`),
847,995 bytes after the GitLab board-list work (`2a5fa38b…`: Add list / reorder
/ Remove list, the drawer's Related group), 848,850 bytes after the
hidden-unlabeled notice and the reply-gated list toasts (`719a07a5…`),
847,444 bytes after the pure-label pass (−1,406: `planDrop` / `dropLabels` /
`labelTargets` replace `planListMove` / `listDropPlan` / `moveTargets`,
`STATE_TONE` and the state branches are gone, and the move-to sheet became the
Labels checklist on `update { labels }`), 847,451 bytes after the naming pass
(+7: `moveByColumn` → `labelByColumn` and the card's title tooltip says
`Drag to label · Enter to open · h/l labels the adjacent list`), 847,405
bytes after the empty default board (−46: `SEED_BOARD_LABELS` and the list
build it fed are gone, `DEFAULT_BOARD_LISTS` is `[]`), 848,807 bytes after
the empty-default-board closed notice (+1,402: `closedNoticeOf` + the
`closedCount` notice banner), 844,255 bytes after the un-gated global view
(−4,552: the `globalView` branches, the
`showClosedLocal`/`includeArchived` fallback, the global-only Closed wording and
the five `disabled={globalView}` rows are gone, and the card's
Close/Reopen/Delete quick-action row plus the `⋮` sheet's archive/delete rows
were deleted), 850,701 bytes after the scoped label's two-tone pill
(+6,446: the three tone tables
`TONE_SOFT_BG`/`TONE_SOLID_BG`/`TONE_ON_SOLID`, `LABEL_CHIP_SCOPED` /
`CHIP_BTN_SCOPED` and the two-segment `LabelChipBody`; the folded columns —
`collapsedKey` + the guarded localStorage helpers, the `collapsed` Set, the
header chevron with its `aria-expanded` / `data-kanban-column-collapse`, the
`Collapse list` / `Expand list` menu item and the narrow-strip column; the
full-row sidebar launcher; plus the utilities the compiled sheet gained for
them), and 841,380 bytes after wave 3c
(−9,321: the project dialog drops its repos / paths / columns textareas and the
three text round-trip helpers behind them; the drawer's header gains the Edit
toggle and the `…` DropdownMenu while the article's action row and the inline
delete confirmation go (`pi-kanban-confirm`, `onConfirmChange`,
`confirmInDrawer`, the delete state machine); the rail drops the Related group
(moved into the article as Linked Items), the Fields grid (`RAIL_ROWS` /
`RAIL_KEY`), Start/Due and the rev footer; `DETAILS_SUMMARY` and the History
`Collapsible` go with the merged Activity section (`mergeActivity` + two
`Checkbox`es + the order `Select`)), and 841,734 bytes after the pre-commit
review pass (+354: the drawer's header Edit mode seeds its drafts from the live
`form` instead of the server view — a single-field commit lands before the item
refreshes, so `item` is behind —, the single-field description editor renders
its own `formError`, and the column header's icon group is `flex-none` inside
the 168 px folded strip). The K3 growth itself
was the bundled `select`, `popover`, `command` (cmdk), `sheet`, `checkbox`,
`collapsible`, `card`, `badge`, `avatar`, `progress`, `skeleton` and `empty`
primitives plus their utilities in the compiled sheet (24 host component files
are scanned now — `toggle.tsx` went with the State chips, see the `@source`
list).

What the helper bakes in (see `pi-web/PIWEB_PLUGIN_SPEC.md` → **Web facet**):

- `@/components/*` → `pi-web/web/src` and the host's `node_modules` for bare
  specifiers (`lucide-react`, `cn`), so the plugin uses the very same
  `ui/*` / `kit/*` components the shell renders;
- `web.css` compiled with the host's Tailwind v4 (`@tailwindcss/node` +
  `@tailwindcss/oxide`, no new dependency) and inlined as a module string
  (86,994 B minified);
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
  the list model mirrored against `kanban/model.ts` (`DEFAULT_BOARD_LISTS` = `[]`
  = `defaultBoardConfig().lists` — no seeded label list,
  `labelScope`/`labelName`/`isScopedLabel`/`canonicalScopedLabel`/`labelMatches`/
  `listIdForLabel`/`withScopedLabel`/`withoutScopedLabel`/`itemInList`/
  `listMoveLabels`/`listName`/`listForId` compared sample by sample, mixed-case
  scopes (`State::Doing`, `STATE::TODO`, `priority::High`) and the canonical
  lowercase spelling included, and that no state-only helper is exported), the
  board-list config edits (`boardListPatch` / `labelListsOf` / `addLabelList` /
  `removeLabelList` / `moveLabelList` / `columnDropIndex` / `currentListId` with
  no state priority), `listTone` (open blue, closed dim, every label list
  hashing like its label) / `labelTone` / `columnTone`, `visibleLists`,
  `listOptionsOf`, `projectBoardLists`, the generic drop plan (`dropLabels` /
  `planDrop` for any label list — `state::todo` → `state::doing` and `yauth` →
  `ui` alike — Open and Closed, the closed card reopening on any label list, the
  global view dropping the order, a keyboard step leaving the order alone, and
  `labelTargets` for the labels sheet), due-date state, relative time,
  `formFromItem`/`patchFromForm`/`validateForm`,
  `eventSummary`, `mergeActivity` (the drawer's one Activity feed: comments + the
  event tail, `op: "comment"` events dropped so a comment prints once, the two
  `showComments`/`showHistory` switches and the `newest`/`oldest` order with a
  comment-first tie-break), the project form helpers (`PROJECT_ID_PATTERN`,
  `projectFormFromProject` (**name / description / id only** — no repos / paths /
  columns text fields), `projectPatchFromForm` (a two-field patch: a save never
  carries `repos`/`paths`/`columns`/`board`/`labels`), `validateProjectForm`,
  `projectIdPreview`, plus a source contract that the dialog renders exactly the
  three `Field`s and that `project_create` / `project_update` never send those
  fields — the RPC keeps its `PROJECT_PATCH_FIELDS`), the redesign helpers
  (`hash32`, `columnWidthPx`/
  `columnWidthCss` breakpoints, `normalizeQuery`/`activeFilterCount`/
  `hasActiveFilters`, the de-duplicating `boardItemCount`, `closedCountOf`,
  `closedNoticeOf` (the empty-default-board closed-items notice: no label column,
  Closed hidden, `closedCount > 0`), `emptyStateOf` for both
  payload shapes and the all-closed case, `shortActor`/`avatarInitial`,
  `childProgress` by `archived`), the detail-drawer helpers
  (`parseMarkdown`/`parseMarkdownInline` for the GFM subset, `safeUrl` scheme
  filtering, `dueLabel`, `isoDateTime`, `toggleValue`, `toggleScopedValue`,
  `drawerWidthCss` /
  `drawerRailOpen` breakpoints), linear-time guards for the markdown parser (a
  200k-char description of stray `[` parses in tens of milliseconds: the inline
  probe is bounded and its `]`/`)` lookaheads memoised), plus guards that
  `ORDER_STEP`, `DEFAULT_COLUMNS` and `slugifyProjectId` still match
  `kanban/model.ts`; **every kanban surface is a modal dialog** (each of the two
  in-tree drawer root tags carries `role="dialog"` + `aria-modal="true"` itself,
  the three forms/confirm are `AppDialog` with their marker classes, and the
  bundle carries the markers); **the leftover CSS is layout only** (≤ 120 lines
  budget since K3, the 1200/1100/900/820/640 breakpoints, `html.keyboard-open`,
  the phone
  filters sheet, the two keyframes, reduced motion, and a denylist of the old
  component rules); the **tone maps** cover every `COLUMN_TONES` / `LABEL_TONES`
  value with host-token utilities (and the neutral dot is the host
  `--text-faint` with the 3:1 math); **the layer flip is a Tailwind variant**
  (`bg-secondary dark:bg-card` / `bg-card dark:bg-secondary`) with the light
  theme overriding only the card shadows + the scrim; a v2 drawer contract (no
  `dangerouslySetInnerHTML` in `web.tsx`, and the bundle's only such surface is
  Radix `Select`'s constant scrollbar `<style>`; the 232 px rail column
  matching its hairline gradient, the 880/780/100 % detail widths on both the
  drawer and its loading skeleton, the rail never being a scroll container, and
  the article/rail/popover marker names); a **List Options contract** (no
  `pi-kanban-toggle` left, a `role="menu"` with exactly two
  `menuitemcheckbox` rows checked from `board.listOptions`, the
  `project_update { patch: { board } }` writes **and** the
  `global_board_update { patch }` writes of the global overview — the overview has
  its own board config, so nothing is `disabled` and there is no `select a
  project` hint -, no `includeArchived` left in the web facet (no local
  fallback on the board query or the stream), Escape / outside click
  + focus return, the two sheet rows, reduced motion); a **board-list edit
  contract** (`Add list` at the board end + in List Options, the picker rows +
  the new-label row, `patch.board.lists`, `Remove list` + `Move list left` /
  `right` in the per-column `…` menu, the header drag handle + the column drag
  kind); a
  close/delete contract (the closed chip / confirm markers are
  Tailwind utilities, the card carries **no** `Close` / `Reopen` / `Delete…`
  button and the `⋮` sheet no archive/delete row any more — `pi-kanban-card-btn`
  / `pi-kanban-card-actions` are gone from the source and the bundle —,
  reduced motion still covers the surviving transitions, the card keydown ignores
  its buttons, `loadItem` handles
  `not-found`); the delete confirmation is the kit `AppDialog` (marker
  `pi-kanban-dialog-confirm`, `titleId`/`descriptionId`); a **board-list contract**
  (`data-kanban-list`, the short names + full-label tooltips, the `+N closed`
  chip opening the Closed list, no `+` on the Closed list, the list count
  wording, the all-closed / no-items `Show Closed list` actions); a **drawer
  contract** (no `statusOfItem` / `Move to column` / `pi-kanban-status-select` /
  `State` rail group, the rail's exactly four groups in order Assignees → Labels
  → Parent → Weight (no `Fields`, no `Related`, no `rev` footer), scoped label
  chips + `toggleScopedValue`, Linked Items = links with link/unlink/add in the
  ARTICLE (the `pi-kanban-rail-related` marker moved with it), the article's
  section order title → description → Children → Linked Items → Activity, the
  header's `<project>#<number>` + `Edit` (`aria-pressed`) + `…` menu
  (`Claim`/`Release`, `Close`/`Reopen`, `Delete…` → `actions.requestDelete()`),
  no inline `pi-kanban-confirm` left, scoped label chips, Linked Items =
  links with link/unlink/add, the card chips scoped; plus a **drawer editor
  contract**: the header Edit mode seeds `titleDraft` / `descDraft` from the live
  `form` — never from the server view, which lags a single-field commit —, an
  open single-field editor hands its field over (`setEdit(null)`), and a
  single-field description edit renders its own `formError`); a **new-item
  labels contract** (no `State` field, no
  built-in states, the labels field, the `+` presets `labels = [column.label]`,
  the create payload without a status, and that no detail status-select rules
  are left in the CSS); a **filters sheet contract** (the two List Options rows,
  the single flat `Labels` optgroup, and that neither row is gated on the global
  overview); a
  keyboard `h`/`l`
  contract over the rendered lists; the labels-sheet contract (the title
  `Labels`, the label rows with `aria-pressed` + `labelTone` dots + counts and
  no `Move to` copy, `labelTargets` over the lists incl. the closed-card case,
  and the tick → `update { labels }` write); a **mobile board contract**
  (`isMobileLayout`/`boardGapPx` at the 820/640 edges, `columnIndexFromScroll`
  ↔ `columnScrollLeft` round-trip one column per swipe, `columnPositionLabel`,
  `labelTargets` over the lists incl. the closed-card case, and the source/CSS
  rules for the one-row
  toolbar, the column strip, `scroll-snap-stop: always`, the `x mandatory` phone
  snap, the 64 px cards, the full-screen drawer with its fixed `detail-meta`
  bar, the 16 px composer, the 15.5/1.65 body text, the `--app-h` keyboard lift,
  the rail-pencil 44 px utility (40 px at runtime — see **Known limitations**),
  the sheet keyframes/reduced motion, and that the two filter selects are
  rendered once and no button was nested inside the card),
  plus a dedicated **long-press contract** test (the 450 ms timer only arms the
  press, `pointerup` opens the sheet, the capture click guard and its `disarm`,
  the slop/`pointercancel` cancels, and the focus handoff after a move); a
  **scoped-pill contract** (`TONE_SOFT_BG`/`TONE_SOLID_BG`/`TONE_ON_SOLID` cover
  every tone with one host token each, `LABEL_CHIP_SCOPED` / `CHIP_BTN_SCOPED` +
  `LabelChipBody` render exactly two segments and no `::` glyph, a plain label
  keeps its dot + text, and no CSS rule for `pi-kanban-scoped`); a
  **column-fold contract** (`collapsedKey(scope)` for both the global and a
  project view, the guarded `localStorage` probe + the three `try/catch`, the
  chevron's `data-kanban-column-collapse` / `aria-expanded` / `Expand|Collapse
  <list>` name, the `…` menu's `Collapse list` / `Expand list`, the narrow strip,
  no `pi-kanban-col-items` while folded, and that no fold ever filters a column
  out of `cols`, the header's icon group stays `flex-none` in the 168 px strip);
  the launcher as a full-row `Btn` (`w-full justify-start
  rounded-md`, no `rounded-full`); and a `web.tsx`/`web.js`
  marker list that keeps every interaction (project select, filters,
  Claim/Release, Close/Reopen, children, links, comments, history, drag, tail,
  the List Options menu, Show Open list / Show Closed list, Add list / Remove
  list / Move list left+right, the column handle, Related, the scoped chips, the
  column strip, the sheets and the card `⋮`) and the new class
  names in both the source and the built bundle;
- `rpc.test.ts` — every RPC method against a throwaway kanban root: board views
  (project/global/filters/pools, list ids + kinds, `listOptions`, no cwd lookup;
  the global overview's own board config — `global_board_update` validated patch
  by patch (every invalid shape answers `invalid` **without writing**), its
  serialised `{ lists, showOpenList, showClosedList }` reply, the
  `board scope=all` columns / buckets / kept empty columns / `closedCount`, and a
  held `projects.json` lock reporting `code: "lock"`),
  project CRUD
  (create/update/delete incl. duplicate id, `patch.board` merging onto the stored
  board and persisting, force + trash, broken item files),
  item view (children/parent summaries carrying `labels` + `archived`,
  links/comments/events + `lists` / `boardColumns` / `listOptions`, `done`
  marking the Closed list only — a `state::done` label list is an ordinary label
  list), create validation (labels, no forced label, `status` refused on
  `create` and `update`), update conflicts with `current` + `fields`,
  clear-with-null, a drop as `update { labels, archived }` for any label list
  (`state::*`, `priority::*`, `yauth`) / Open / Closed, the `move` method gone
  (`unknown-method`), claim/release, comment, link/unlink, parent (incl. cycle),
  archive/restore, the Closed list visibility (`showClosedList`),
  delete (the `not-archived` guard + `force`, a closed item going without
  force, `cleaned` child/link repair, `expectedRev`/`base` conflicts on the
  item's own fields plus `parent`/`comments`/`links`, `not-found`, param
  validation, and that the number is not reused), and malformed params;
- `server.test.ts` — `activate` registers/disposes every method + the stream,
  `resolveKanbanDeps`, `paramsFromQuery` (global default),
  `watchedProjectsOf`, the SSE stream (initial frame, push on an external write,
  **push after a `project_update { patch: { board } }` / `global_board_update`
  board-config write**,
  dedup on a no-op write, cleanup on close, global scope following every board)
  and `watchset.ts` (board/registry watching, re-arming a board that appears
  later, close).

Note: `node --test *.test.ts` at the `pi-panel` root only collects that
directory's files, so these suites run from this directory (or
`node --test pi-web/kanban/*.test.ts` from `pi-panel`: 150 tests).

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
- `web-shadcn.test.ts` (6 tests) — the K2/K3 migration contract: the plugin imports
  `@/components/kit/{Btn,Dialog,Field,IconButton}` and the vendored
  `ui/*` primitives it renders (`button`, `input`, `textarea`, `tooltip`,
  `dropdown-menu` from K2; `avatar`, `badge`, `card`, `checkbox`, `collapsible`,
  `command`, `empty`, `popover`, `progress`, `select`, `sheet`, `skeleton`,
  `toggle` from K3) plus `lucide-react`; no hand-written `<svg>`, no text glyph
  (`⚙`, `⟳`), no innerHTML in the source and only Radix `Select`'s constant
  style tag in the bundle; the toolbar carries no legacy `pi-kanban-btn`;
  every `IconButton` accessible name (`Project settings`, `Refresh`, `Filters and
  board tools`, `List options`, `Dismiss`, tooltip `Close (Esc)`) is in the
  source and the bundle; the plugin mounts its own Radix `TooltipProvider`
  around both contributions; the compiled sheet is injected into
  `<style data-plugin-css="pi-panel.kanban">` twice and `web.css`'s `@source`
  list covers every host component the plugin imports (plus the transitive
  `ui/button`, `ui/dialog`, `ui/input-group`, `ui/label`); the compiled output
  drives the utilities from host `var(--*)` (only Tailwind's own default theme
  literals remain) and has no `.dark` root; the bundle's externals are `react*`
  only and it carries the K3 markers (`pi-kanban-card-open`,
  `pi-kanban-rail-summary`, `pi-kanban-detail-edit`,
  `pi-kanban-activity-controls`, `pi-kanban-pop-opt`, `pi-kanban-closed-chip`,
  `pi-kanban-sheet-row`) together with the bundled
  `data-slot` markers of the primitives; and **the hand-written CSS is down to
  the layout rules**: its line budget is enforced (≤ 120 since K3), the old
  component rules (`.pi-kanban-card`, `.pi-kanban-col`, `.pi-kanban-rail`,
  `.pi-kanban-md`, `.pi-kanban-btn`, `.pi-kanban-sheet-row`, `.pi-kanban-modal`,
  `.pi-kanban-state-chip`, …) must not come back, and the layout rules that stay
  (token block, keyframes, breakpoints, `keyboard-open`, the phone filters sheet,
  reduced motion) must still be there.
- In `ui.test.ts` the **K3 contract** (`K3: the last hand-written controls are
  the shadcn primitives`) pins the source side of the same migration: the 13
  primitives are imported by path, no `<select>` / `<details>` / `<summary>` /
  `role="checkbox"` / `role="button"` is hand-written any more, the rail fold is
  the `Collapsible` + `CollapsibleTrigger asChild` it always was (the History
  fold became the merged Activity section), the chips are `Badge` (the `Toggle`
  chips went with the State group), the five `SelectTrigger`s + their groups,
  the drawer's `Input`/`Textarea` counts (6 / 2, zero bare `<input>`/`<textarea>`), the `Popover` + `Command`
  popover (filter marker, `CommandItem` rows, `data-checked`, `onInteractOutside`),
  the `Card` + title `Button`, 13 `Skeleton`s, the `Progress` + its title, the
  `Empty` screens' copy, the bottom `Sheet` (+ its 82dvh / safe-area / focus
  hand-back) and the `Checkbox` rows — plus the 120-line CSS budget.
- In `ui.test.ts` the K2-B contracts replace the old CSS ones: the board layer
  flip is a Tailwind variant (`bg-secondary dark:bg-card` / `bg-card dark:bg-secondary`),
  the tone maps cover every `COLUMN_TONES` / `LABEL_TONES` value with host-token
  utilities, the neutral dot is the host `--text-faint` (3:1 contrast math kept),
  the new-item / project / confirm surfaces are `AppDialog` (marker classes
  `pi-kanban-dialog-{new,project,confirm}`), a dirty form blocks outside-click
  and × (`if (dirty) return;` in both form dialogs) while Escape is only
  swallowed inside a field (the panel's window Escape handler still closes the
  dialog otherwise — the pre-migration behaviour), the board drawer keeps its own
  scrim guard, the detail drawer keeps its 232 px rail grid + hairline gradient and
  the 880 px width, the phone layout rules are the `max-[820px]:*` utilities
  (one-row toolbar order, snap, 44/40 px targets, full-screen drawer + fixed
  bottom bar, 16 px iOS guard) and the `keyboard-open` / filters-sheet layout
  rules stay in the CSS.

Mobile + desktop verification (headless Chromium against an isolated daemon on
7796 with a `cp -a` copy of the kanban store via `PI_KANBAN_DIR`, driving CDP
with real mouse / touch / key events): both themes × 1440×900 and 390×844 —
the board (55 Skeleton bars on the first throttled load, `aria-hidden`, the
`pi-kanban-pulse` animation), the card `Button` (Enter opens, `h`/`l` moves and
keeps focus, a body click still opens the drawer), the pointer drag
(ghost + drop line + a real `update { labels }` write), the `Select`s (board view, the grouped
label filter), the Label popover (`Popover` + `Command`: filter, Enter to add,
`Apply`, Escape closes it without closing the drawer, focus returns to the
field), the drawer (232 px rail, Labels + Related, the
History `Collapsible`, the child `Progress` 64×3, the comment `Avatar`), the
empty screen (`Empty`), the mobile filters sheet (52 px `Checkbox` rows writing
the board config). (That run predates the pure-label pass: the bottom sheet was
then a move-to picker on `move { list }`; it is the Labels checklist on
`update { labels }` now — see **Mobile board**.) Screenshots land in
`/tmp/kb-harness/shots/` (temporary).

One **pre-existing** harness observation, also reproduced with the K2 bundle:
under viewport/touch emulation the first board load occasionally logs a React
`#185` (max update depth) whose stack ends in the plugin's media-query listener
as the host flips its own media-query listeners during emulation. It is not
caused by K3 (identical on the pre-K3 `web.js`), never appeared in a non-emulated
desktop run, and leaves the board fully functional (the state re-settles with
120+ cards rendered).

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
  with the generic drop plan `planDrop` / `dropLabels` and the labels-sheet
  rows `labelTargets`, the tone buckets, column-width breakpoints,
  filter/empty-state helpers, avatar initials and the mobile board's layout
  helpers: `isMobileLayout`, `boardGapPx`, `columnIndexFromScroll`,
  `columnScrollLeft`, `columnPositionLabel`)
- `web.js` — built browser facet (ESM, shared React external)
- `*.test.ts` — `node:test` suites for the above
- `README.md` — this file
