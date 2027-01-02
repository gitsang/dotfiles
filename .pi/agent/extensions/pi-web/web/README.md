# pi-web frontend

React + TypeScript + Vite UI for **pi-web** — a lightweight local web UI for the
[pi](https://github.com/earendil-works/pi) coding agent.

The frontend talks **only** to the pi-web daemon over HTTP + SSE, strictly
following [`../WEB_PROTOCOL.md`](../WEB_PROTOCOL.md) (daemon ↔ browser, **CLI
Live only**) and the event shapes of [`../PROTOCOL.md`](../PROTOCOL.md)
(extension ↔ daemon). Every session is a pi CLI/TUI process bridged through
the pi-web extension; there is no daemon-owned rpc session, no history browsing
and no prewarm. The frontend is **Vite + React 19 + TypeScript** with **Tailwind
CSS v4 + shadcn/ui** on top: the shadcn preset is `b5de5C07U` (style
`radix-mira`, base colour `neutral`, `theme: teal`, `chartColor: teal`, font
`inter`, radius `default`, `--base radix`), the vendored primitives live in
`src/components/ui/*`, the thin typed wrappers every page migrated onto in
`src/components/kit/*`, icons come from `lucide-react` and toasts from `sonner`.
The pi-web palette (`--*` tokens) stays the single source of truth: the
Tailwind bridge at the bottom of `src/styles.css` points the shadcn semantic
names at those tokens, so both themes and the plugin contract are unchanged.
See **Stack** below.

## Quick start

Requires Node 22+ and npm (developed/verified on Node 26).

```bash
cd ~/.pi/agent/extensions/pi-web/web
npm install

# production build -> web/dist (served by the pi-web daemon)
npm run build

# dev server on http://localhost:5173 with /api proxied to the daemon
npm run dev

# checks
npm test            # node --test src/*.test.ts (pure modules, no bundler)
npm run typecheck   # tsc --noEmit
```

The daemon serves `web/dist` by default (`PI_WEB_WEB_DIR` / `--web-dir`
override); if `dist/` is missing, build it with `npm run build`.

### Stack

- **Vite 8 + React 19 + TypeScript** (`strict`, `react-jsx`, `@/` → `src/`).
- **Tailwind CSS v4** through `@tailwindcss/vite` — no `tailwind.config.js`;
  the theme lives in the `@theme inline` block at the bottom of
  `src/styles.css` (see **Styling** below).
- **shadcn/ui**, generated from preset **`b5de5C07U`** with
  `npx shadcn@latest init --base radix --preset b5de5C07U` and recorded in
  `components.json` (`style: "radix-mira"`, `baseColor: "neutral"`,
  `menuColor: "default"`, `menuAccent: "subtle"`, `cssVariables: true`,
  `iconLibrary: "lucide"`, `tailwind.css:
  "src/styles.css"`, aliases `@/components`, `@/components/ui`, `@/lib/utils`,
  `@/hooks`). The preset code itself is not a `components.json` field: it lives
  in the header comment of `src/styles.css` (and the init command above). The
  preset's `theme` / `chartColor` (`teal`) shows up only as colour *values*, so
  re-running `shadcn add <name>` keeps writing into
  `src/components/ui/*`, which is committed (vendored) like the rest of `src/`.
- **Kit layer** `src/components/kit/*`: `Btn` (text button), `IconButton`
  (icon-only button + Radix tooltip, hover-only on coarse pointers),
  `AppDialog` (modal dialog with an explicit `aria-modal`), `KitMenu` (Radix
  dropdown menu), `Field` (label/hint/error layout), `Tabs` (forwards
  `orientation`) plus the pure `model.ts` / `dialogEscape.ts` contracts.
- **`src/lib/utils.ts`** — `cn` (the `cn` package), the shadcn class helper.
- **`lucide-react`** icons and **`sonner`** toasts (`components/Toasts.tsx` +
  `src/toast.ts`); `marked` + `dompurify` still render the Markdown.
- The `--*` palette of `src/styles.css` is **not** replaced by shadcn's oklch
  defaults: the bridge maps `--color-*` onto the pi-web tokens, so `Auto` /
  `Dark` / `Light` (`data-theme`) and every plugin keep working unchanged.

### Environment

| variable | default | effect |
|---|---|---|
| `VITE_PI_WEB_TARGET` | `http://127.0.0.1:7717` | Daemon target for the Vite dev proxy (`/api` → target, SSE streams included). Read at dev-server start from `.env` files / process env. |

No other build-time env is needed: the app always uses same-origin relative
URLs (`/api/...`), so the production build works behind whatever host/port the
daemon is bound to.

## Using the UI

- **Login**: `GET /api/auth/status` on load → password card → `POST /api/auth`
  sets the `pi_web` cookie. Wrong password shows an inline error. Any later
  authenticated API call returning `401` sends the app back to the login card.
  Logout (`POST /api/logout`) is in the sidebar header.
- **Session list source**: `GET /api/sessions` (polled every 6s while the tab is
  visible, paused when hidden + refreshed on focus/visibility change and after
  actions). The daemon's list is **live + starting only** (tiny payload — no
  on-disk scan); the sidebar column itself is the plugin surface
  (`sidebar.actions` button row + `sidebar.left` workspace, e.g. the pi-panel
  agents tree), and selecting a session resolves `agentId` against the cached
  list (a miss refreshes once). A selected session that disappears from two
  consecutive polls is deselected (a 15s grace period protects freshly launched
  sessions). `source: "starting"` launch placeholders are **never auto-selected**
  (plugin `openSession` skips them; `findSessionByAgentId` ignores them). The
  sidebar column is a flex column: `sidebar.actions` on top, the `sidebar.left`
  workspace filling and scrolling the middle, and the host-owned
  `.sidebar-footer` (the Settings gear) pinned at the bottom.
- **Plugins**: after login the page fetches `GET /api/plugins` once and
  dynamically imports each enabled + loaded web facet (`web` entry URL),
  calling its exported `activate(ctx)`. Plugins register React components into
  host-declared slots with `ctx.slots.register(slot, {id, order?, title?},
  component)`; v1 renders `main` (a **main view** that replaces the whole
  session window — header, chat and composer — open on demand via
  `host.view`), `sidebar.actions` (compact button row on top of the
  sidebar), `sidebar.left` (the sidebar workspace), `sidebar.right` (a
  right-hand dock panel, open on demand via `host.panel`) and
  `composer.status` (line below the composer). Slot components receive
  `{ plugin, host }`: `plugin` is the plugin's own client API (`name`,
  `version`, `title`, `rpc.call`, `events.open`, `host`) and `host` is
  `{ selectedSession, openSession, toast, openImport, openStartCli, panel, view }`, plus `composer: { hint,
  sessionId, source, state }` in the `composer.status` slot. Each contribution
  has its own error boundary; load/activation failures are logged and shown as
  a small non-blocking note under the slot. See **Plugin host** below.
- **Header**: icon-only session state indicator at the far left (spinner
  while busy/compacting/**starting**, check when idle, offline icon otherwise),
  title, short cwd, source badge (`live` / `starting`), connection state
  (`connecting…` / `reconnecting…`), and:
  - **Start CLI** (`POST /api/cli`) and **Import** (saved sessions dialog) in
    the header controls (also on the empty state card and empty header).
  - **Close session** only when the selected session is `live` (`POST
    /api/sessions/:id/close`, no confirmation dialog). Tooltip: `Close session
    (asks the terminal pi to quit)` — the daemon sends the internal `quit`
    command (`ctx.shutdown()`), the pi exits and its tmux window closes.
    Success shows `Asked the terminal pi to quit`; a pi that does not disconnect
    in time surfaces `quit_failed` as an error toast (never a fake success).
    A `starting` placeholder shows no Close button (it is not attachable yet).
  - There is **no Disconnect button / no "stop watching" state**: under CLI Live
    only a session is either `live` or `starting`, and the only session action is
    **Close session** (which really closes the terminal pi — nothing is
    "detached" client-side). To look at another session, pick it in the sidebar; if
    the selected session disappears (closed elsewhere, two polls), the selection is
    cleared automatically and the empty state is shown.
  There is **no Resume/New session button**: new CLIs are started with **Start
  CLI**, saved sessions resumed with **Import**. Model/thinking selectors live
  in the composer toolbar and stay enabled only for a live session; context and
  session usage chips are not shown. **Settings are not in the header** — the
  header only carries session actions; every preference lives in the settings
  page (see **Settings page** below).
- **Settings page** (`components/SettingsDialog.tsx`): the single home of every
  pi-web preference — nothing else in the shell opens a settings/theme/shortcut
  menu.
  - **Entry**: one **gear button in the sidebar footer**, pinned to the bottom
    of the sidebar column (`components/Sidebar.tsx`, `.sidebar-footer`;
    left-bottom of the screen on desktop, bottom of the drawer on narrow
    layouts). It is the only settings entry: the sidebar column stays mounted
    while a plugin main view (kanban) replaces the session window (and its
    drawer opens from the main-view `.menu-btn` on a phone), so settings stay
    reachable from the main view too. `Ctrl+,` (`Cmd+,`) opens the same dialog
    from anywhere in the shell once logged in (never while another modal or a
    `Menu` dropdown is open). The button's `title` names the shortcut.
  - **Sections** (left-hand tab nav on desktop, horizontal tab row on phones;
    `role="tablist"` / `role="tab"` / `role="tabpanel"`, arrow keys move
    between tabs):
    1. **Appearance** (`SettingsAppearance.tsx`) — **Theme** `Auto` / `Dark` /
       `Light` as a `radiogroup` of three option buttons (`Auto` follows the OS
       live). Picking one applies immediately (no Save button) through the same
       `pi-web.theme` path as before; the current value reads e.g. `Auto
       (light)`.
    2. **Shortcuts** (`SettingsShortcuts.tsx`) — the former keyboard-shortcut
       panel, moved verbatim in behaviour: the **TUI baseline** summary
       (`TUI: Send … · Newline … · Stop …`) and a selector per composer action
       (`Follow TUI (…)`, a preset, or `Unbound`) plus **Reset to TUI**. Picks
       are the same per-browser overrides persisted in `localStorage`
       (`pi-web.keymap`); the row shows the effective chords + source (`TUI` /
       `TUI default` / `override`).
    3. **Other** (`SettingsOther.tsx`) — **Column widths**: current
       `Sidebar Npx · Chat Npx` with **Reset layout** back to the defaults
       (300 / 920 px, through the same `commitLayout` path as the resizer and
       `pi-web.layout`); **Local browser storage**: the five `localStorage` keys
       (`pi-web.theme`, `pi-web.keymap`, `pi-web.layout`, `pi-web.drafts`,
       `pi-web.folds`) marked stored/default as shadcn `Badge`s; **Connection**: the selected
       session's connection state, read-only.
  - **Modal behaviour**: `role="dialog"`, `aria-modal="true"`,
    `aria-labelledby="settings-dialog-title"`. Focus moves into the dialog on
    open (the dialog container) and back to the button that opened it on close;
    `Tab` / `Shift`+`Tab` cycle inside the dialog; `Escape` closes it (never
    while a text field or `<select>` owns the key — the `ownsEscape` rule in
    `kit/Dialog.tsx`; the shortcut rows and the import dialog's target picker are
    shadcn `Select`s, whose listbox is a higher layer and takes the first
    `Escape` itself). Because the shell's own
    `escapeIsFree()` checks `[aria-modal="true"]`, pressing `Escape` in the
    settings dialog never also closes the sidebar drawer, the dock panel or a
    main view underneath.
  - **No server side**: there is no `/api/settings` route; every setting stays
    in this browser's `localStorage` (see **Other** above).
- **Start CLI dialog** (`components/StartCliDialog.tsx`): pick an absolute
  working directory (defaults to the selected session's cwd, else a guessed
  `$HOME` / most recent directory; recent directories appear as one-click
  chips; the field is client-validated — empty, `~`, relative paths and control
  chars are rejected with hints) → `POST /api/cli { cwd }`. The button shows
  `Starting…` while the daemon launches the tmux window and waits for the new
  pi's `hello` (up to ~15s). Errors are shown inline from the server code:
  `tmux_unavailable` → “tmux is required (session pi-web)…”, `cwd_not_allowed`
  (with the allowed roots in the server message), `invalid_cwd`,
  `launch_timeout`, `window_died`, `launch_failed`. On success the new live
  session is selected and the list refreshed. See `src/launch.ts`.
- **Import session dialog** (`components/ImportDialog.tsx`): opened from
  **Import**; loads `GET /api/sessions/importable?q=&limit=200` (debounced
  250ms search; metadata only — title, id, `messageCount`, size, relative
  `updatedAt`, cwd — **no message preview**, a preview column can be added on
  top of the rows later). It renders the **kit `AppDialog`** (`role="dialog"` +
  `aria-modal="true"`, `aria-labelledby`, focus trapped inside and returned to
  the opener — the header **Import** button — on close; `Escape`, outside click
  and the close button all close it, never while an import/switch is in flight,
  and never from the search box, which owns the key) and offers two projections
  of the same loaded rows, switchable in the toolbar (`List` / `Tree`
  `ToggleGroup`, **not persisted**: every open starts on the list view):
  - **List** — rows grouped by `cwd` (newest group first, newest row first,
    `groupImportableByCwd`, raw `cwd` keys kept).
  - **Tree** — the **file tree view** (`components/ImportTree.tsx` +
    `components/ImportableRow.tsx` + the pure `src/sessionTree.ts`): a directory
    tree built from each session's `cwd`, common prefixes collapsed
    (`a` → `a/b/c` becomes one node), the home directory folded to `~` (first
    root) and rows without a `cwd` bucketed under `(no cwd)` (always last), a
    relative `cwd` under `(relative)`, Windows drive paths under `C:`. The tree
    normalises paths lexically (trailing `/`, `..`, duplicate separators — so
    `/a/b/` and `/a/b` merge here, unlike the list groups; symlinks and case are
    not resolved and the home guess is the `/home/<u>` · `/Users/<u>` · `/root`
    heuristic from `launch.ts`). Two lexical limits worth knowing: a `cwd` that
    literally starts with `~` (`~`, `~/x` — the daemon never expands it) forms
    its **own** `~` root next to the guessed home's `~` (deliberately not
    merged), and a real directory named `~` under `/` (`/~`, `/~/x`) is labelled
    `/~` so it can never be mistaken for the home root. Every node's sessions are
    ordered newest first (id tiebreak), nested nodes and collapsed chains
    included. Top-level nodes are expanded by default
    (`DEFAULT_EXPANDED_DEPTH = 0`); folder rows are `<button role="treeitem">`
    with `aria-expanded` / `aria-level` / `aria-posinset` / `aria-setsize` and a
    subtree count badge (the tooltip explains own vs total), session rows are
    `role="treeitem"` + `aria-selected`. One roving tab stop over the visible
    rows: `ArrowUp/Down` move, `Home/End` jump, `ArrowRight` expands a folder
    (then enters its first child), `ArrowLeft` collapses it (or jumps to the
    parent), `Enter`/`Space` toggles a folder or selects a session
    (`treeNavTarget`). A non-empty search expands the whole tree and highlights
    the literal hit (`highlightParts` → `<mark>`, no HTML injection); clearing
    it restores the user's expand/collapse overrides. Indentation is
    `6px + level * var(--import-tree-indent)` (14px desktop, 10px ≤640px, level
    capped at 6) so deep paths stay readable at 390px.
  Both views share the selection (looked up in the loaded rows, so it survives
  a view switch and shows the **Resume into a live CLI** footer), the in-flight
  action state and the error banner. Rows show a status chip: `live (pid N)` for
  a session connected to this daemon (**Open** opens it directly), `running
  (pid N)` for a session held by another pi process (`foreign`, **Import**
  disabled), nothing for a disk-only session. Per row **Import** →
  `POST /api/sessions/import { id }` (resumes the session file in a new tmux CLI
  window; button shows `Starting…`; on success the live session is selected).
  Clicking a non-live row selects it and reveals the **Resume into a live CLI**
  footer: pick a live CLI target (a shadcn `Select` over the `live` sessions
  only) → **Switch
  session** → `POST /api/sessions/:id/resume-into { target }` (`switch_session` +
  `hello.handoff`; the switched-to session is selected). Failures are shown
  inline (`role="alert"`, e.g. `already_live` + `pid` → “already running in a
  terminal pi process (pid N)…”), and the list is refreshed so the row flags
  catch up. When the daemon returns the full 200-row cap the footer adds
  “Showing the 200 most recent sessions — refine the search.”. Empty states
  (loading / no match / nothing on disk) are shared by both views. Pure
  filter/sort/group/row-status/action-state helpers live in `src/importable.ts`,
  the tree model in `src/sessionTree.ts`.
- **Starting placeholders (`source: "starting"`)**: while a launch is in flight
  the daemon lists a placeholder (`live:false`, `launchToken`, no stream: `GET
  /api/sessions/:id` 404s). If selected (e.g. the imported session id), the
  header badge reads `starting` with a spinner, the chat pane shows
  `Starting pi CLI…`, the composer is disabled (`Starting pi CLI…`), slash
  commands/streams are not opened, and no Close button is shown; once the live
  summary appears the normal snapshot/stream attaches, and a failed launch
  removes the placeholder (selection clears after two polls).
- **Conversation**: built from `snapshot.entries` (raw pi session branch
  entries) and live events — user/assistant messages, collapsible
  `Thinking` blocks (collapsed by default), Markdown text (rendered with
  `marked`, sanitized with `DOMPurify`, links forced to
  `target="_blank" rel="noopener noreferrer"`), tool call cards paired with
  their `toolResult` by `toolCallId` (status, args summary, collapsible
  args/result/error, duration, images), custom messages (`custom` /
  `custom_message` with `display !== false`), `bashExecution` as a shell card,
  a subtle divider for `compaction` entries (expandable summary), and image
  attachments (`data:` thumbnails). System messages and metadata entries
  (`model_change`, `thinking_level_change`, `label`, `custom`, `usage`, …) are
  not rendered. Assistant stubs without text/tools are hidden.
- **Turn folding**: `src/turns.ts` groups the visible items into turns — one
  opener plus every following assistant/thinking/tool/custom/compaction item up
  to the next opener (items before the first opener form a leading `turn:lead`
  turn; the unfinished trailing turn is kept; invisible assistant stubs are
  skipped). The opener is the user message (`turn:<userItemId>`) or — pi records
  telecom injections as `custom_message`, not `role:"user"` — an injected
  message of a `TURN_OPENER_CUSTOM_TYPES` type (`telecom-message`,
  `telecom-ask`, `telecom-reply`), keyed `turn:<openerItemId>` with
  `Turn.opener` set and `Turn.user === null`. An injected opener only starts a
  new round once the current turn has settled (`turnSettled`: after skipping
  custom/compaction items, the last working item is an answer and is not an
  assistant with `stopReason: "toolUse"` — a commentary message that is still
  calling tools is mid-run, not a reply), so a message arriving mid-run stays
  part of the running turn's process and consecutive
  openers merge into one round (the first is the opener, the rest are process
  steps). Passive custom types (`telecom-brief`, `telecom-change`,
  `telecom-reminder`, `telecom-claim`, `telecom-broadcast`, `bash`, …) never
  open a round. The opener lives outside `items`, so it is never folded and
  never counted as a step; an opener custom message also skips the 200-char /
  multi-line body fold below and keeps its full body visible. Every
  `customType` starting with `telecom-` renders its role chip as `Telecom`
  (opener and in-process injections alike), like `bash` renders `Shell`. The
  round's fold key follows the opener item id, so it changes once on the first
  snapshot after a live run (`turn:turn:custom:<ts>:<hash>` →
  `turn:turn:custom-entry:<id>`): a manual expand/collapse of a live injected
  round is lost once then (same id rule every custom item already has). A
  non-wake `telecom-message`/`telecom-reply` arriving on an already settled idle
  turn can produce a round with the message but no answer yet — expected, the
  UI renders it normally and folds nothing. Inside a turn the
  trailing answer (the last
  assistant item with visible text or an error, plus anything after it) stays
  visible, and everything before it is the collapsible **process**. Each turn
  with a non-empty process renders exactly one fold header: `已折叠 N 步` plus
  the `，点击展开` hint while folded (the hint is hidden below 480px and kept in
  `aria-label`), `本轮过程 · N 步` while open, and the counted meta
  `3 工具 · 1 命令 · 12.4s` (`turnFoldLabel` / `turnFoldMeta` / `turnFoldAria`
  / `turnFoldCounts` / `isTurnRunning` / `runningStepName`; a running turn is
  prefixed `运行中 · <step>`, an errored turn suffixed ` · error`, and a process
  without steps is just `本轮过程`). The head is a native
  `<button aria-expanded aria-controls aria-label>` (Enter/Space toggle it) and
  its body unmounts while folded, so a folded turn costs no DOM.
  Steps are counting units: one per thinking block, one per tool card, one per
  custom/shell/compaction item, one per assistant text/error (a turn opener is
  never inside `items`, so it is never a step). **Default:
  collapsed.** The one exception is a turn that is still running —
  `isTurnRunning(turn, isLast, busy)`: any `pending`/`running` tool card of the
  turn, else the newest turn of a `busy` session — whose fallback is expanded so
  live work is never hidden; it folds itself as soon as the turn finishes (the
  wrapper is `aria-busy`, and a manually folded running turn keeps its spinner +
  `运行中 · <step>` prefix). An explicit click always wins over that default. A
  turn with an empty process (plain question + answer, or an opener followed
  directly by the answer) renders no fold header at all, and the opener, the
  final answer and the streaming draft stay visible regardless. Individual items
  fold too: `Thinking` blocks collapse to a
  one-line summary (first line + `N lines`/`N chars`) and are collapsed by
  default; tool cards are collapsed by default and **remembered**
  (`tool:<itemId>`, an error card still opens by default, a capped result shows
  a `truncated` chip on its head); custom/shell messages with a multi-line or
  >200-char body get a fold toggle in the message head (default collapsed,
  first-line preview + size when folded, `· truncated` appended when the daemon
  capped the text, and the body is not rendered at all while folded); compaction
  dividers stay `<details>`. Open/collapsed choices live in the render layer
  only — `src/collapse.ts` (`FoldStore`, `localStorage` key `pi-web.folds` as
  `{ [sessionId]: { [foldKey]: boolean } }`, values are "open" semantics,
  capped at 12 sessions × 400 keys; keys are `turn:<turnKey>`
  (`turnFoldKey`, so the stored key is `turn:turn:<openerItemId>` or
  `turn:turn:lead` — the turn's own key already starts with `turn:`; an
  injected-opener round has no legacy entry and simply uses the collapsed
  default),
  `thinking:<itemId>:<index>`, `custom:<itemId>`, `tool:<itemId>`
  (`toolFoldKey`)) — never inside `ConversationState`, so snapshots/reconcile
  cannot reset them and a fold click cannot invalidate item identity or the
  scroll logic. Only an explicit click is persisted and defaults never touch
  storage, which is also why changing a default needs no migration: every
  stored value already is the user's own choice (a legacy `true` stays open, a
  legacy `false` matches the new collapsed default). `ChatView` subscribes to
  `useFoldVersion()` and re-measures the follow state (never `scrollTop`) after a
  fold click, so expanding an old turn above the tail drops the "stick to
  bottom" flag before the next streaming delta arrives.
- **Turn navigation**: `components/TurnNav.tsx` renders a narrow rail on the
  right of the transcript (in flow — it never covers messages): one chip per
  turn with the turn number and a red dot when a tool failed; `title`/
  `aria-label` carry `#n · <first opener line, 60 chars> · N 步 · tools ·
  duration · error` (the opener is the user message or the injected custom
  message that started the round; a plain leading turn has no preview). Each
  turn renders `<section data-turn-key="…">` as its
  stable anchor. Clicking a chip scrolls it to the top of the transcript
  (`scrollTo` smooth, `auto` with `prefers-reduced-motion`); the active chip
  follows scrolling — `ChatView` measures the anchors in a `requestAnimationFrame`
  -throttled scroll handler and only re-renders when the active turn changes
  (`pickActiveTurnKey`: last anchor at/above `scrollTop + 64`, the newest turn
  when stuck to the bottom). `ArrowUp`/`ArrowDown`/`Home`/`End` move between
  turns from the keyboard, and the rail keeps the active chip in view when it
  overflows. Below 900px it shrinks to 8px ticks, below 560px it is hidden.
- **Truncated entry text (方案 A)**: the daemon caps one entry's text at 32 KiB
  and marks the entry (`truncated: true`, `originalBytes`, `keptBytes`,
  `entryRef`). The same cap applies to a **live `message_end`** frame: the marker
  sits on the event next to `message`, `applyMessageEndEvent` passes it into
  `messageToItems(message, entryTruncation(event))`, so a live capped card shows
  the hint immediately (no need to wait for the next snapshot). `src/entries.ts`
  carries that marker onto the item it renders as —
  the tool card (`ToolItem.truncated`, capped `toolResult`) and the shell / custom
  card (`CustomItem.truncated`, capped `bashExecution.output`); a capped entry
  renders a collapsed hint —
  `output truncated — 1.7 MB total, 32 KB kept` plus a **Click to load full
  output** button (`Loading full output…` while in flight, `Retry loading full
  output` + the error text on failure). Folding/unfolding a turn, a tool card or
  a custom message never fetches (`/full` is strictly on demand, one request per
  entry); the folded head of a capped entry carries a `truncated` marker
  (`tool-truncated-chip` on the tool head, `· truncated` next to the
  line/char count on a custom head) so the capped state is visible before
  expanding. Clicking calls
  `GET /api/sessions/:id/entries/:entryRef/full` (`api.getEntryFull`), extracts
  the tool result / shell text from the returned entry, and renders it in place of
  the capped text (the custom card shows the hint above the kept prefix, the tool
  card replaces its result section). Loaded text is cached module-level per
  `(sessionId, entryRef)` in
  `src/fulloutput.ts` (`FULL_OUTPUT_CACHE_MAX_ENTRIES = 16`, LRU) and concurrent
  loads share one request, so an entry is fetched at most once per tab; a
  failed load is not cached and can be retried. Only the card body changes on
  expand, so the rest of the list keeps its `React.memo` identity. Entries the
  server did not cap are rendered exactly as before (no marker, no button).
- **Live streaming**: `EventSource("/api/sessions/:id/stream")` per selected
  session; the stream is closed when switching sessions. The last
  `CONVERSATION_CACHE_MAX_ENTRIES = 6` conversations are cached module-level
  (`web/src/cache.ts`), so switching back renders instantly and reconnects with
  `?since=<seq>` (server replays missed events with `session` + `resume` + `event`
  frames instead of a snapshot whenever its ring buffer covers `seq` and no
  structural snapshot refresh — compaction/branch switch) happened at or after
  that watermark).
  `snapshot` is merged into the cached state by `reconcileSnapshot` (older loaded
  items kept, tail upserted by item id; a cached item whose id matches and whose
  content is unchanged is reused as-is so `React.memo` stays effective, and
  otherwise the fresh item replaces it — merging unconditionally would carry a
  stale `status`/`resultText` across a branch switch. The only exception is an
  orphan tool card, i.e. `kind === "tool" && args === undefined`, produced when
  the snapshot window starts at its `toolResult`: that one is merged with
  `mergeConversationItem` so the cached card keeps its `args` while status/result
  come from the snapshot); the cache is
  dropped and rebuilt when continuity cannot be proven (branch switch/compaction,
  `entryCount` shrink, older `seq`); `event` envelopes with
  `seq <= snapshot.seq` are ignored; `session` updates the summary/state
  (idle clears streaming; `source` is `live` or `starting`); `ping` is a no-op.
  `message_delta` accumulates text/thinking per `contentIndex`/`messageTs`
  (seeded from `snapshot.streaming` if present); `message_end` replaces the
  streaming draft (matching/newer assistant timestamp) and reconciles with
  entries by message id (role + timestamp + content hash), attaches
  `toolResult`s to tool cards and appends new live messages, and carries the
  server's truncation marker (`truncated`/`originalBytes`/`keptBytes`/
  `entryRef`) onto the tool / custom card; `tool_start` /
  `tool_update` / `tool_end` drive the in-flight tool card; `queue` replaces
  `ConversationState.queue` (the whole pending queue, rendered as the composer's
  queue strip: `steer 1`, `steer 2`, `follow-up 1`, …); `state` updates
  header fields, `compaction` (`manual` → “Compacting context…”, otherwise
  “Auto-compacting…”) and clears streaming on idle. While compacting, the chat
  shows a spinner status row and the header badge reads `compacting`; the
  snapshot's compaction entry appears as a divider when compaction finishes.
  `ctx.ui` events are not bridged (removed surface/dialog event types are
  ignored).
- **Resizable columns**: the sidebar column and the chat column (transcript
  **and** composer/extension surfaces, which share `--chat-w`) are draggable:
  `components/LayoutResizer.tsx` renders a `role="separator"` handle between
  the sidebar and the main area, plus a second one on the chat column's right
  edge. Pointer events cover mouse, touch and pen (`setPointerCapture`, so a
  fast drag keeps tracking outside the handle); the live width is written
  straight onto `:root` as `--sidebar-w` / `--chat-w` (rAF-throttled) and only
  committed to React state + `localStorage` on pointer-up, so a streaming
  re-render cannot snap the preview back and the drag costs no re-renders.
  Bounds come from `src/layout.ts`: sidebar `200–560px` (default `300`), chat
  column `320px` up to `min(1600, main area − 40px)` (default `920`, the old
  static column). The chat column is centered, so its handle scales 2× — the
  handle always stays under the pointer. Double-click resets a column to its
  default; a focused handle also takes `ArrowLeft`/`ArrowRight` (16px step,
  32px for the chat column), `Home`/`End`, with `aria-valuenow/min/max` kept in
  sync. Preferences live in `localStorage` under `pi-web.layout`
  (`{ sidebarWidth, chatWidth }`, clamped on read and write; the defaults are
  stored as an absent key). Below 900px both handles are hidden and the stored
  values are ignored (`--sidebar-w: 300px`, `--chat-w: 920px` with
  `!important`, plus the existing drawer sidebar below 820px and the compressed
  turn rail), so a wide saved layout can never squeeze a phone viewport.
  `--turn-nav-w` (34px, 14px below 900px, 0 below 560px) reserves the in-flow
  turn rail so the composer stays centered on the chat column and the chat
  handle rides exactly on the column edge.
- **Composer**: auto-resizing textarea; the send/newline/stop chords follow the
  pi TUI keybindings (see **Keyboard shortcuts** below; with TUI defaults Enter
  sends and Shift+Enter newlines, and the send chord while busy steers with
  `deliverAs:"steer"`). A vertical toolbar sits below the input: attach
  (paperclip) on the left, and on the right the model picker
  (`snapshot.models`, filled via `GET /api/sessions/:id/models` when the snapshot
  list is empty; `set_model`), the thinking picker (shows the level only —
  `high` / `low` / … — with the full name in its title; `set_thinking`), and the
  **Send** (`prompt` without `deliverAs`) or **Stop** (`abort`) button. Send/Stop
  are icon-only buttons (spinner while sending; `aria-label` + `title` carry the
  text and the bound chord). Selectors are enabled only for a live session.
  Optional image attachments (paperclip, up to 4 images ≤5MB each,
  base64 + mimeType in `images`).
  **Pending queue strip**: while pi has messages queued (`conv.queue`, the
  extension-side mirror of pi's steer/follow-up queue — see
  `../WEB_PROTOCOL.md` “Pending queue”), a strip between the attachments and the
  input lists them (`steer 1`, `steer 2`, `follow-up 1`, …, single line ellipsis,
  full text in the title) and disappears as soon as the queue drains. It is
  display only: there is no cancel action (the daemon has no `clear_queue`).
  Command errors surface as toasts. While the request is in flight the send
  button is disabled (`aria-label`/`title` read `Sending…`) and the textarea is
  `readOnly` (so the soft keyboard stays open on a phone; `readOnly`, not
  `disabled`), and sending is unavailable while the selected session is a
  `starting` placeholder. The draft is only cleared once the command succeeded
  (failures keep it and show a toast).
- **Keyboard shortcuts (TUI-aligned)**: on login the app fetches
  `GET /api/keybindings` — the daemon reads the user's pi TUI keybinding file
  (`<agent-dir>/keybindings.json`, docs/keybindings.md) read-only and returns
  `{ exists, actions }` — and maps `tui.input.submit`, `tui.input.newLine` and
  `app.interrupt` onto the composer (`src/keymap.ts`). The TUI defaults
  (`enter` submit, `shift+enter` / `ctrl+j` newline, `escape` interrupt) apply
  when the file is missing or the daemon predates the endpoint. Chords are
  parsed with pi's syntax (`ctrl`, `shift`, `alt`, `super`; `enter`/`return`,
  `esc`, `f1`-`f12`, arrows, …) and matched on normalized keydown events
  (`Ctrl+Enter` vs `Enter` vs `Shift+Enter` vs `Cmd+Enter`). A newline chord
  that the browser does not insert natively (`ctrl+j`, `alt+enter`) is inserted
  at the caret by the composer; a plain Enter / Shift+Enter is left to the
  textarea. The slash-command menu keeps `Tab` / plain `Enter` for completion
  and `Esc` to dismiss (so `Esc` only aborts a busy turn when the menu is
  closed). A chord bound to several actions resolves newline → submit →
  interrupt. The **Settings → Shortcuts** section
  (`components/SettingsShortcuts.tsx`, opened from the sidebar footer gear or
  `Ctrl+,`) shows
  the effective chords plus the TUI baseline (`TUI: Submit Ctrl+Enter / Ctrl+S ·
  Newline Enter / Shift+Enter / Ctrl+J · Stop Esc`) with a selector per action
  (`Follow TUI (…)`, a preset, or `Unbound` to disable the action) and **Reset
  to TUI**; picks are a per-browser
  override persisted in `localStorage` (`pi-web.keymap`) and never touch the TUI
  config. Because newline is resolved before submit, picking a Send chord that
  is currently bound to Newline (e.g. `Shift+Enter`) drops that chord from the
  newline binding instead of silently doing nothing. The hints under the
  composer and the Send/Stop tooltips show the
  effective chords.
- **Drafts per session**: the composer text is kept per `sessionId` in
  `src/drafts.ts` (`DraftStore`, mirrored to `localStorage` under `pi-web.drafts`
  as `{ [sessionId]: text }`), so switching sessions restores what was being
  typed for that session, and a reload/reconnect keeps it too. Text is saved on
  every edit (empty text removes the entry); a successful send clears the
  session's draft (a failed send keeps it); the draft is restored during render
  when the session changes (no flash of the previous session's text) and
  cleared when the selected session has disappeared from the session list.
  A send is bound to the session it was started from: if it resolves after the
  user switched sessions, the visible input and every session's draft are left
  untouched (`sendCompletion` in `src/drafts.ts`), so a slow send can never wipe
  the new session's typing.
  Capacity: `MAX_DRAFTS = 50` sessions (least recently updated evicted first),
  `MAX_DRAFT_LENGTH = 100k` characters per draft; storage failures fall back to
  the in-memory map.
- **Optimistic echo (R1)**: because the conversation is 100% SSE-driven, a sent
  message is echoed locally right away (`appendLocalUserMessage` in `stream.ts`)
  as a `pending` `UserItem` (`sending…` next to `You`), so it is visible even
  while pi is mid-turn — a steered message only comes back from pi once the
  running turn ends. The echo is replaced **in place** by the real
  `message_end` when the user text matches (oldest pending echo first, so
  sending the same text twice stays two messages) and is retired by a snapshot
  that already carries the message (only real messages *new* compared to the
  cached state count). It is dropped again when the send fails, and pending
  echoes are dropped whenever a session's stream is (re)opened. `seq`,
  `entryCount` and the pagination cursor are never touched by an echo. Slash
  prompts (`/…`) are not echoed (pi may add no user entry for them).
- **`disposition:"pending"` (R2)**: a `prompt` that the daemon accepted but could
  not have acknowledged in time (slow pi prompt preflight) answers
  `{ok:true, data:{disposition:"pending"}}` instead of an error.
  `api.promptDisposition()` detects it: the UI shows an info toast (`Sent — the
  agent is still busy…`), keeps the local echo, clears the draft and never
  offers a retry (which would deliver the message twice).
- **Session live elsewhere**: when a send/command fails with `already_live` (the
  session is live in another terminal pi process; the daemon no longer emits the
  legacy `live_elsewhere` code, which `reportLiveElsewhere` still accepts
  defensively), the UI
toasts `This session is already running in terminal pi process <pid>. Use
  Close session to quit it there.`, refreshes the session list and re-attaches,
  so the session appears as `live` as soon as its extension reconnects. The
  import dialog uses the same `already_live` + `pid` hint inline.
- **Slash commands (P1)**: on selection (and again once the session is live,
  so freshly loaded extension commands appear) the UI fetches
  `GET /api/sessions/:id/commands` (`starting` placeholders skip the request;
  unknown/non-live → 404 → `[]`). When the composer text
  starts with `/` and the first token has no whitespace yet, a suggestion menu
  opens above the input (`matchSlashCommands` in `commands.ts`): prefix match
  on command names (case-insensitive, includes `skill:` names), each row shows
  `/name`, the description and the source. `ArrowUp` / `ArrowDown` navigate,
  `Tab` / `Enter` complete the highlighted item to `/<name> ` (arguments
  preserved; Enter completes instead of sending), `Esc` closes the menu (then
  Enter sends), mouse hover/click selects. A space after the command or no
  match hides the menu. Prompts whose trimmed text starts with `/` are sent
  with `expandPromptTemplates: true`; other prompts are unchanged.

## Styling (`src/styles.css`)

One stylesheet, two halves: the **pi-web token + global layer** (hand-written)
and the **Tailwind v4 ↔ token bridge** (`@theme inline`, written last so it
wins over whatever `shadcn init` emits). Everything a page paints is either a
Tailwind utility whose `--color-*` resolves to a pi-web token, a kit component
built from those utilities, or one of the small number of hooks below — the
hand-written chrome (`.modal-*`, `.btn-*`, `.icon-btn`, `.menu-pop`, `.toast`,
`.text-input`, `.badge*`, `.surface*`, `.settings-*`, `.import-*`, `empty-card`,
… ) is gone.

`src/styles.css`, in file order:

1. **`@import`s + `@source not`** — `tailwindcss`, `tw-animate-css`,
   `shadcn/tailwind.css` and `@fontsource-variable/inter` (the preset's
   `font: inter` — `--sans` leads with `Inter Variable`, so vite emits the
   variable woff2 faces into `dist/assets`), plus `@source not "../README.md"`:
   Tailwind v4 scans the project for class names, and this README *documents*
   utilities (`max-sm:bottom-0`, …) that would otherwise compile their own dead
   rules into the bundle (`src/**` stays in the scan). There is **no**
   `tailwind.config.js`. `themeCss.test.ts` pins the pairing: the font import
   exists exactly when `--sans` asks for `Inter Variable` (so the ~320 KB of
   woff2 files can never come back as dead weight).
2. **`@custom-variant dark (&:where([data-theme="dark"] *, [data-theme="dark"]))`**
   — every `dark:` utility follows the root `data-theme` attribute; there is no
   `.dark` class anywhere (and no `.dark {}` palette block).
3. **Token blocks** (see **Theme**): `:root` (shared, theme independent),
   `:root, :root[data-theme="dark"]` (dark palette + `color-scheme: dark`) and
   `:root[data-theme="light"]` (light palette + `color-scheme: light`), both
   palettes declaring the same token names.
4. **`@layer base`** — the element reset (`box-sizing`, `html, body, #root`
   height, body background / colour / `var(--sans)`, `touch-action:
   manipulation` on controls, `::selection`, scrollbars). Layered on purpose:
   unlayered rules beat every Tailwind layer, so the old unlayered
   `button, input, textarea { font: inherit; color: inherit }` would have
   swallowed `text-*` utilities on shadcn buttons and fields. Everything that
   must *beat* utilities — the layout hooks, the mobile block and `.markdown` —
   stays unlayered.
5. **Primitives + kit hooks** — `.spinner` / `.spinner-xs` / `.spinner-lg` and
   the keyframes, then the kit geometry the denser `radix-mira` preset would
   otherwise shrink: `[data-kit="icon-btn"]` 30×30, `[data-kit="btn"]`
   `min-height: 30px`, `.kit-field*`, `.kit-menu-trigger-label`,
   `.kit-menu-chevron` (`.open` rotates 180°) and
   `.kit-menu-item[data-active="true"]` (accent-soft fill, accent text).
6. **z-index layers** — Radix portals the dialog / tooltip / menu / popover /
   select content into `document.body`, where the preset's layered `z-50` loses
   to the shell's unlayered layers. The portal surfaces therefore carry explicit
   layers: sidebar drawer `.sidebar` **60** (its backdrop 55), right-hand dock
   sheet `.right-panel` **65**, `[data-slot="dialog-overlay"]` /
   `[data-slot="dialog-content"]` **70** (any modal covers the phone drawer),
   and `[data-slot="tooltip-content"]` / `[data-slot="dropdown-menu-content"]`
   / `[data-slot="popover-content"]` / `[data-slot="select-content"]` **100**
   (a tooltip or a `Select` listbox opened from inside a dialog is never
   clipped under its scrim). Sonner's toaster renders inline
   with its own `999999999` layer, above all of them.
7. **App shell** — `.app-shell` (`height: 100%; height: 100dvh` plus
   `@supports (height: 100dvh) { height: var(--app-h, 100dvh) }`, so the soft
   keyboard can shrink it — `src/viewport.ts`).
8. **Plugin slot hooks** — `.plugin-slot` (fills and scrolls its column),
   `.plugin-slot[data-slot="sidebar.actions"]` (compact, non-scrolling button
   row), `.plugin-slot[data-slot="sidebar.right"]`,
   `.plugin-slot[data-slot="composer.status"]` and `.plugin-slot-error`. These
   are the only element shapes the host lends a plugin (see **Plugin host**).
9. **Shell layout hooks** — `.menu-btn` (hidden on desktop, shown ≤820px),
   `.main-view-body > .plugin-slot`, `body.layout-resizing` (cursor guard while
   a column drag is in flight) and `.header-controls`.
10. **Chat geometry** — `.chat-scroll` (the scroll container with
    `overflow-anchor: none`), `.chat-inner` (`max-width: var(--chat-w)`),
    `.composer-dock` (`padding-right: var(--turn-nav-w)`), `.composer`,
    `.composer-attach`, `.composer-hint`.
11. **`.markdown`** — the rendered transcript Markdown: headings, lists
    (`list-style: revert`, because Tailwind's preflight resets them), links,
    `code` / `pre` on `--code-inline-bg` / `--code-bg`, blockquotes, tables that
    scroll in their own box, `img { display: inline }`.
12. **`.import-tree { --import-tree-indent: 14px }`** — the one custom property
    the import tree rows read
    (`paddingInlineStart: calc(6px + level * var(--import-tree-indent))`,
    level capped at 6); 10px at ≤640px so deep paths stay readable at 390px.
13. **Responsive** — `@media (max-width: 820px)`: the sidebar becomes a fixed
    drawer (`translateX(-102%)`, `--shadow-drawer`), `.sidebar-backdrop` on
    `--scrim`, `.menu-btn` shows, header / main-view-header / chat / composer
    paddings shrink, `.command-desc` hides. `≤520px`: the header title steps
    down. `prefers-reduced-motion: reduce`: `.spinner`, `.animate-spin` and the
    chevron transitions stop.
14. **Fold + turn-rail leftovers** — `.turn-process-body[hidden]`,
    `.tool-body[hidden]`, `.msg-body-collapsed { display: none }` (a Tailwind
    `flex` would beat the UA `[hidden]` rule); `≤480px` drops
    `.turn-process-hint`; `≤900px` compresses the rail into 8px ticks and turns
    the dock into a full-screen sheet; `≤560px` hides the rail.
15. **Mobile & touch** — `html.keyboard-open` paddings; `≤820px` the 16px
    inputs (`.composer-input`, `[data-slot="input"]`), the ≥40px kit targets
    (`[data-kit="icon-btn"]` 40×40, `[data-kit="btn"]` `min-height: 40px`),
    the ≥44px composer actions (`.composer-attach`, `.composer-send` 48×44,
    `.composer-stop`), `.chat-jump-latest`, `.kit-menu-item` / `.tool-head`
    `min-height: 40px`, `.turn-process-head` padding, and
    `env(safe-area-inset-*)` on the header, main-view chrome, drawer, dock and
    composer; `≤640px` the import-tree indent and the jump-to-latest box.
16. **`@theme inline` bridge** — written last, and every value is a single
    `var(--pi-web-token)` (no `oklch()`, no `var(--x, fallback)`):
    `--color-background|foreground|card|card-foreground|popover|popover-foreground|primary|primary-foreground|secondary|secondary-foreground|muted|muted-foreground|accent|accent-foreground|destructive|border|input|ring`,
    the extra status tones the migrated chrome needs (`--color-faint`,
    `--color-primary-strong|soft|border`, `--color-success|success-soft`,
    `--color-warning|warning-foreground|warning-soft|warning-border`,
    `--color-destructive-soft|border|foreground|foreground-strong`,
    `--color-purple-soft`, `--color-code`, `--color-scrim-strong`,
    `--color-on-scrim`, `--color-sidebar*`), `--font-sans` / `--font-mono` /
    `--font-heading` (`var(--sans)` / `var(--mono)`) and the radius scale off
    `--radius` (`--radius-sm` 0.6×, `--radius-md` 0.8×, `--radius-lg` 1×,
    `--radius-xl` 1.4×, …).
    **Naming trap:** `--color-accent` maps to `--bg-hover` — shadcn's `accent`
    is a subtle hover surface, while pi-web's `--accent` is the primary colour
    (`primary` / `ring`). Because the palette carries the preset's teal `theme`
    values, `.bg-primary` is the preset's teal primary and `.bg-accent` its grey
    hover fill, so the radix-mira components render their native look with no
    per-component colour overrides. `shadcn init`'s oklch `:root` palette, its `.dark {}` block and its
    `@layer base { * { @apply border-border } }` were deliberately not kept.

`src/themeCss.test.ts` enforces the file: dark/light token parity,
`color-scheme`, **no raw colour outside the three token blocks**, every
`var(--…)` defined, no `oklch()` / fallbacks in the bridge, the z-index layers,
the absence of each retired hand-written rule (`.menu-pop`, `.btn-primary`,
`.btn-ghost`, `.icon-btn`, `.toast`, `.toasts`, `.modal-backdrop`, the
`.sidebar` box, `.tool-card`, `.turn-nav-item.active`, the fold rules, …) and
WCAG AA contrast for every text token pair in both themes.

## Theme

pi-web ships two themes (dark + a light palette) and a three-way per-browser
preference. Everything is driven by CSS variables, so plugins follow along
without their own theme code (contract for plugins: `../PIWEB_PLUGIN_SPEC.md` →
"Theming & CSS variables").

- **Entry**: **Settings → Appearance** in the settings page
  (`components/SettingsDialog.tsx`, `components/SettingsAppearance.tsx`) — the
  three-way `Auto` / `Dark` / `Light` picker. The settings page is opened from
  the sidebar footer gear (bottom-left; bottom of the drawer on narrow layouts)
  or `Ctrl+,`, and stays reachable while a plugin main view (kanban) replaces
  the session window because the sidebar column is still mounted. Picking an
  option takes effect immediately — no reload, no Save button. The options are
  `role="radio"` buttons inside a `role="radiogroup"` whose active one carries
  `aria-checked="true"` (the visible ✓ stays).
- **Storage**: `localStorage["pi-web.theme"]` = `"auto" | "dark" | "light"`.
  Default `"auto"` (also used when the key is missing, empty or holds an
  unknown value). Stored values are trimmed and lower-cased before matching
  (`"Dark"`, `" light "` → `dark` / `light`). Pure module `src/theme.ts`:
  `parseThemePref`, `resolveTheme(pref, systemPrefersDark)`, `readTheme`,
  `writeTheme`, `clearTheme`, `applyResolvedTheme`, `themeStorage` — storage
  failures are swallowed (the theme still applies for the tab).
- **Resolution**: `Dark` / `Light` always win; `Auto` follows
  `prefers-color-scheme: light` (query constant `SYSTEM_LIGHT_QUERY`) and
  tracks live OS switches through a `matchMedia(...).addEventListener("change",
  …)` listener in `App.tsx`.
- **Applying**: `document.documentElement.dataset.theme = "light" | "dark"`,
  `root.style.colorScheme = resolved`, and `<meta name="theme-color">` is set
  to `--bg` (`#0a0a0a` dark / `#ffffff` light). CSS also declares
  `color-scheme: dark` on `:root` and `color-scheme: light` on
  `:root[data-theme="light"]`, so native controls, `<select>` and scrollbars
  follow the active theme.
- **No first-paint flash**: `index.html` runs a tiny inline bootstrap **before**
  the import map / module bundle that reads the same `pi-web.theme` key
  (trimmed + lower-cased like `parseThemePref`) + `prefers-color-scheme`, sets
  `data-theme` + `colorScheme` + `<meta name="theme-color">` (`#0a0a0a` /
  `#ffffff`, so mobile browser chrome matches before React mounts), and an
  inline `<style>` paints the first canvas (`#0a0a0a` / `#ffffff`, kept equal
  to `--bg`) until the stylesheet loads. `App.tsx` takes over on mount and
  keeps it in sync afterwards.
- **Server**: nothing — there is no `/api/settings` route; the preference is
  per browser, like `pi-web.layout`, `pi-web.keymap` and `pi-web.drafts`.

### Token blocks

`src/styles.css` has three declaration blocks:

1. `:root` — theme-independent typography, radii and layout vars (`--mono`,
   `--sans`, `--radius`, `--radius-sm`, `--sidebar-w`, `--right-panel-w`,
   `--chat-w`, `--turn-nav-w`).
2. `:root, :root[data-theme="dark"]` — the dark palette (default, also what a
   page without `data-theme` gets).
3. `:root[data-theme="light"]` — the light palette, overriding the **same**
   token names.

All other rules in `styles.css` only use `var(--…)` — no raw hex / `rgb()` /
`rgba()` colours remain outside the token blocks (`src/themeCss.test.ts`
enforces this, and that both blocks declare the same token set; the Tailwind
bridge in the same file only *references* these tokens, see
**Styling (`src/styles.css`)**). `--selection-bg`
(`::selection`), `--scrollbar-thumb` (`scrollbar-color` + `::-webkit-scrollbar`),
`--bg-popover` (menus/toasts/notices), `--bg-error` (error toast/banner),
`--code-bg` / `--code-inline-bg` (Markdown + tool output), `--scrim` /
`--scrim-strong` (modal/drawer backdrops, image remove button),
`--shadow-pop` / `--shadow-card` / `--shadow-drawer` / `--shadow-sheet`
(elevation) and the `--glow-*` login backdrop gradients all have per-theme
values, so nothing snaps back to a dark colour in light mode.

**The palette is the shadcn preset `b5de5C07U`** (`style: mira`, `baseColor:
neutral`, `theme: teal`, `chartColor: teal`, `font: inter`, `radius: default`):
the preset's neutral grey base with its **teal** accent theme. Every value below
is the preset's oklch token converted to sRGB; the dark block is the preset's
`.dark`, the light block its `:root`:

- dark `--background` `oklch(0.145 0 0)` → `--bg: #0a0a0a`, card/popover/sidebar
  `oklch(0.205 0 0)` → `--bg-elev: #171717`, secondary
  `oklch(0.274 0.006 286.033)` → `--bg-elev-2: #27272a`, muted/accent
  `oklch(0.269 0 0)` → `--bg-hover: #262626`, border `oklch(1 0 0 / 10%)` / input
  `oklch(1 0 0 / 15%)` → `--border` / `--border-strong`, teal
  `--sidebar-primary` `oklch(0.704 0.14 182.503)` → `--accent: #00bba7` with
  `--sidebar-primary-foreground` `oklch(0.277 0.046 192.524)` →
  `--accent-contrast: #022f2e`, `--chart-1` `oklch(0.855 0.138 181.071)` →
  `--accent-strong: #46ecd5`, foreground `oklch(0.985 0 0)` → `--text: #fafafa`,
  muted-foreground `oklch(0.708 0 0)` → `--text-dim: #a1a1a1`, destructive
  `oklch(0.704 0.191 22.216)` → `--red: #ff6467`;
- light `--background`/card/popover `oklch(1 0 0)` → `--bg: #ffffff`, sidebar
  `oklch(0.985 0 0)` → `--bg-elev: #fafafa`, secondary
  `oklch(0.967 0.001 286.375)` → `--bg-elev-2: #f4f4f5`, accent
  `oklch(0.97 0 0)` → `--bg-hover: #f5f5f5`, border/input
  `oklch(0.922 0 0)` → `--border: #e5e5e5`, teal primary
  `oklch(0.511 0.096 186.391)` → `--accent: #00786f` with primary-foreground
  `oklch(0.984 0.014 180.72)` → `--accent-contrast: #f0fdfa`, `--chart-5`
  `oklch(0.437 0.078 188.216)` → `--accent-strong: #005f5a`, foreground
  `oklch(0.145 0 0)` → `--text: #0a0a0a`, destructive
  `oklch(0.577 0.245 27.325)` → `--red`.

So `--accent` (the semantic primary: primary buttons, active states, focus) is
**teal in both palettes** — the preset's teal `theme`, not a brand colour:
`#00bba7` / `--accent-contrast: #022f2e` in dark (the preset's own dark
`--sidebar-primary` pair), `#00786f` / `#f0fdfa` in light (the preset's
light `--primary` pair). `--accent-strong` / `--accent-soft` /
`--accent-border` are derived from that primary, `--bg-hover` is the preset's
subtle grey `accent` surface, `--blue` (info / links) carries the same teal hue
(`--chart-2` in dark, `--chart-4` — the light primary — in light) so links read
as part of the theme, and `--red` is the preset's `destructive`. The preset's
`theme` and `chartColor` are a single teal scale, so `--amber` (warning),
`--purple` (custom message) and `--success` stay independent muted status
hues. Host values that deviate from the raw preset, all for WCAG AA:

| Token | Preset | Host | Why |
| --- | --- | --- | --- |
| dark `--accent` | `--primary` `oklch(0.437 0.078 188.216)` `#005f5a` | `#00bba7` (dark `--sidebar-primary`) | pi-web also paints *text* with `--accent` (`text-primary`); `#005f5a` is only 2.59:1 on `--bg` (AA needs 4.5) |
| light `--text-dim` | `oklch(0.556 0 0)` `#737373` | `#525252` | `#737373` is 4.19:1 on the `oklch(0.97 0 0)` fills (AA needs 4.5) |
| light `--text-faint` | — | `#666666` | one step lighter than `--text-dim`, still ≥ 4.8:1 on `--bg-active` |
| dark `--text-faint` | — | `#969696` | one step dimmer than `--text-dim`, still ≥ 4.5:1 on `--bg-active` |
| light `--red` | `oklch(0.577 0.245 27.325)` `#e7000b` | `#cf0009` | destructive text/chips need AA on the muted fills |
| light `--accent-soft` | — | `rgba(0, 120, 111, 0.05)` | `--accent` text on the tinted fill needs AA over `--bg-elev-2` (5% → 4.57:1, 8% → 4.37:1) |

`--success` is no longer an alias of `--accent`: it is its own muted green
(`#86c6a2` dark / `#2b7149` light) so "ok / live / idle" reads as a status and
not as the primary action colour. Alias tokens `--success`/`--success-soft`,
`--warn`/`--warn-soft`, `--error`/`--error-soft`, `--info`/`--info-soft` still
mirror `--success` / `--amber` / `--red` / `--blue` for plugins.

| Token | Dark | Light |
| --- | --- | --- |
| `--bg` | `#0a0a0a` | `#ffffff` |
| `--bg-elev` | `#171717` | `#fafafa` |
| `--bg-elev-2` | `#27272a` | `#f4f4f5` |
| `--bg-popover` | `#171717` | `#ffffff` |
| `--bg-hover` | `#262626` | `#f5f5f5` |
| `--bg-active` | `#2e2e2e` | `#ebebeb` |
| `--bg-hover-overlay` | `rgba(255, 255, 255, 0.08)` | `rgba(0, 0, 0, 0.06)` |
| `--bg-error` | `#2b1616` | `#fef2f2` |
| `--scrim` | `rgba(0, 0, 0, 0.66)` | `rgba(0, 0, 0, 0.42)` |
| `--scrim-strong` | `rgba(0, 0, 0, 0.7)` | `rgba(0, 0, 0, 0.7)` |
| `--border` | `rgba(255, 255, 255, 0.1)` | `#e5e5e5` |
| `--border-strong` | `rgba(255, 255, 255, 0.15)` | `#d4d4d4` |
| `--border-hover` | `rgba(255, 255, 255, 0.24)` | `#a1a1a1` |
| `--text` | `#fafafa` | `#0a0a0a` |
| `--text-dim` | `#a1a1a1` | `#525252` |
| `--text-faint` | `#969696` | `#666666` |
| `--text-on-scrim` | `#ffffff` | `#ffffff` |
| `--accent` | `#00bba7` | `#00786f` |
| `--accent-strong` | `#46ecd5` | `#005f5a` |
| `--accent-soft` | `rgba(0, 187, 167, 0.14)` | `rgba(0, 120, 111, 0.05)` |
| `--accent-border` | `rgba(0, 187, 167, 0.4)` | `rgba(0, 120, 111, 0.35)` |
| `--accent-contrast` | `#022f2e` | `#f0fdfa` |
| `--amber` | `#d9ab63` | `#8a580a` |
| `--amber-soft` | `rgba(217, 171, 99, 0.14)` | `rgba(138, 88, 10, 0.1)` |
| `--amber-border` | `rgba(217, 171, 99, 0.4)` | `rgba(138, 88, 10, 0.4)` |
| `--amber-text` | `#e8cc9a` | `#7a4d05` |
| `--red` | `#ff6467` | `#cf0009` |
| `--red-soft` | `rgba(255, 100, 103, 0.14)` | `rgba(207, 0, 9, 0.08)` |
| `--red-border` | `rgba(255, 100, 103, 0.45)` | `rgba(207, 0, 9, 0.35)` |
| `--red-border-strong` | `rgba(255, 100, 103, 0.6)` | `rgba(207, 0, 9, 0.55)` |
| `--red-text` | `#ff8f92` | `#b3000a` |
| `--red-text-strong` | `#ffc7c9` | `#8a0007` |
| `--blue` | `#00bba7` | `#00786f` |
| `--blue-soft` | `rgba(0, 187, 167, 0.14)` | `rgba(0, 120, 111, 0.05)` |
| `--purple` | `#b3a2dd` | `#5f4b8b` |
| `--purple-soft` | `rgba(179, 162, 221, 0.1)` | `rgba(95, 75, 139, 0.08)` |
| `--success` | `#86c6a2` | `#2b7149` |
| `--success-soft` | `rgba(134, 198, 162, 0.14)` | `rgba(43, 113, 73, 0.1)` |
| `--warn` / `--warn-soft` | `var(--amber)` / `var(--amber-soft)` | same |
| `--error` / `--error-soft` | `var(--red)` / `var(--red-soft)` | same |
| `--info` / `--info-soft` | `var(--blue)` / `var(--blue-soft)` | same |
| `--code-bg` | `#171717` | `#ffffff` |
| `--code-inline-bg` | `#262626` | `#f5f5f5` |
| `--dot-muted` | `#737373` | `#a1a1a1` |
| `--selection-bg` | `rgba(0, 187, 167, 0.22)` | `rgba(0, 120, 111, 0.14)` |
| `--scrollbar-thumb` | `rgba(255, 255, 255, 0.16)` | `#d4d4d4` |
| `--glow-accent` | `rgba(0, 187, 167, 0.06)` | `rgba(0, 120, 111, 0.05)` |
| `--glow-info` | `rgba(0, 187, 167, 0.06)` | `rgba(0, 120, 111, 0.05)` |
| `--shadow-pop` | `0 14px 38px rgba(0, 0, 0, 0.5)` | `0 12px 32px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.07)` |
| `--shadow-card` | `0 24px 60px rgba(0, 0, 0, 0.45)` | `0 20px 50px rgba(0, 0, 0, 0.12)` |
| `--shadow-drawer` | `18px 0 48px rgba(0, 0, 0, 0.5)` | `18px 0 48px rgba(0, 0, 0, 0.16)` |
| `--shadow-sheet` | `-18px 0 48px rgba(0, 0, 0, 0.5)` | `-18px 0 48px rgba(0, 0, 0, 0.16)` |

Shared (theme independent, on `:root`): `--mono`, `--sans` (`'Inter Variable'`
first, then the system UI stack as the fallback — the preset's `font: inter`),
`--radius` (`0.625rem`, the preset's `radius: default`), `--radius-sm`
(`calc(var(--radius) * 0.6)` = 6px, the preset's own scale; `--radius-md` …
`--radius-4xl` in the bridge are 0.8× / 1× / 1.4× / …), `--sidebar-w` (300px),
`--right-panel-w` (420px), `--chat-w` (920px), `--turn-nav-w` (34px).

### Contrast (WCAG 2.x, computed from the tokens)

`src/themeCss.test.ts` recomputes every pair below and fails below 4.5:1 (AA
for normal text). Measured ratios:

| Pair | Light | Dark |
| --- | --- | --- |
| `--text` on `--bg` | 19.80:1 | 18.97:1 |
| `--text` on `--bg-elev` | 18.97:1 | 17.18:1 |
| `--text` on `--bg-elev-2` | 18.01:1 | 14.27:1 |
| `--text-dim` on `--bg-elev` | 7.49:1 | 6.94:1 |
| `--text-dim` on `--bg` | 7.81:1 | 7.66:1 |
| `--text-dim` on `--bg-elev-2` | 7.11:1 | 5.76:1 |
| `--text-faint` on `--bg-elev` | 5.50:1 | 6.06:1 |
| `--text-faint` on `--bg` | 5.74:1 | 6.69:1 |
| `--text-faint` on `--bg-elev-2` | 5.22:1 | 5.04:1 |
| `--text-faint` on `--bg-active` | 4.82:1 | 4.59:1 |
| `--accent` on `--bg-elev` | 5.14:1 | 7.40:1 |
| `--accent-contrast` on `--accent` | 5.14:1 | 5.98:1 |
| `--blue` on `--bg-elev` | 5.14:1 | 7.40:1 |
| `--red` on `--bg-elev` | 5.50:1 | 6.21:1 |
| `--red` on `--bg-elev-2` | 5.22:1 | 5.16:1 |
| `--red-text` on `--bg-elev` | 6.89:1 | 8.19:1 |
| `--red-text-strong` on `--bg-error` | 9.21:1 | 11.61:1 |
| `--amber` on `--bg-elev` | 5.78:1 | 8.50:1 |
| `--amber-text` on `--bg-elev` | 6.96:1 | 11.55:1 |
| `--success` on `--bg-elev` | 5.65:1 | 9.06:1 |
| `--purple` on `--bg-elev` | 7.02:1 | 7.79:1 |

### Plugin theming

Plugins inherit the host variables on `<html>` (including plugin-injected
`<style>` and inline `style={{}}`). The contract is documented in
`../PIWEB_PLUGIN_SPEC.md` → "Theming & CSS variables": never hard-code colours,
write plain `var(--token)` (no fallback — the host always defines the palette,
and a `var(--x, #dark)` fallback would shadow the light theme), use
`color-mix(in srgb, var(--accent) …)` for derived tints, and read
`document.documentElement.dataset.theme` / observe it with a `MutationObserver`
if JS must branch on the theme. Both shipped facets follow it: `pi-panel.sidebar`
and `pi-panel.kanban` declare exactly the same rules (host tokens only, zero
colour literals, accent focus ring, 40/44px touch targets). The host side of
the contract is enforced by `themeCss.test.ts` (both palettes define every
plugin-used token, and the spec + this README document them); the plugin side
by the style contracts in `../../pi-panel/pi-web/web-style.test.ts` (sidebar
facet) and `../../pi-panel/pi-web/kanban/ui.test.ts` (kanban facet).

## Plugin host

pi-web is a plugin host (spec: [`../PIWEB_PLUGIN_SPEC.md`](../PIWEB_PLUGIN_SPEC.md));
the page shell is composed from fixed slots that plugins contribute to. A plugin
is a directory with `plugin.json` plus optional `server.ts|js` and `web.tsx|js`
facets. The browser loads only the web facet.

- **Loading lifecycle**: on auth phase `ready`, `loadPlugins()` in
  `src/plugins/runtime.tsx` calls `GET /api/plugins` once, then for each
  `enabled && loaded && web` plugin does
  `import(/* @vite-ignore */ url)`, checks the named `activate` export and
  awaits `activate(ctx)`. A returned function is remembered as a disposer.
  Failures (list fetch, import, missing `activate`, or a throw from `activate`)
  are isolated per plugin: partial registrations/streams are rolled back, the
  error is logged to the console and surfaced through `usePluginErrors()`.
  Logout/unauthenticated transitions call `unloadPlugins()`, disposing slot
  registrations, closing plugin event streams and calling activation
  disposers.
- **`PluginWebContext`** (`src/plugins/types.ts`): readonly `name`, `version`,
  `title`; `slots.register(slot, {id, order?, title?}, component) => disposer`;
  `rpc.call<T>(method, params?)`; `events.open(stream, query?) =>
  PluginEventConnection`; `host.openSession(agentId)` /
  `host.toast(text, kind?)` / `host.openImport()` / `host.openStartCli()`
  (the host's Import-session and Start-CLI dialogs, the same two the header
  buttons open). Only declared slots are accepted; registration
  into an undeclared slot (or with a duplicate id) is ignored with a console
  warning.
- **Slots** (`src/plugins/registry.ts` + `src/plugins/Slot.tsx`): declared
  slots in v1 = `main`, `sidebar.actions`, `sidebar.left`, `sidebar.right` and
  `composer.status`. Contributions sort by ascending `order` (default 100)
  then `id`; snapshots are cached and exposed via `useSyncExternalStore`.
  `<PluginSlot name="..." host={...} only?={...} />` wraps each contribution in
  a React error boundary and passes `{ plugin: { name, version, title, rpc,
  events, host }, host }`; `only` narrows the slot to one contribution id
  (`selectContributions` in the registry) and is what the right-hand dock
  panel and the main view use to show a single contribution. A slot with no
  (matching) contributions
  renders nothing at all, so an unused slot takes no space.
  `host` is `{ selectedSession: { id, pid? } | null, openSession(agentId),
  toast(text, kind?), openImport(), openStartCli(), panel, view }`; `openSession` resolves `agentId` against sessions by
  `id === agentId` or `String(pid) === agentId` / `Number(agentId) === pid`.
  A miss on the cached list forces one refresh of `GET /api/sessions` and
  retries (the browser list lags behind the plugin's own view: 6 s poll,
  paused while the tab is hidden); only if the retry misses too does it toast
  `No session for agent … in this pi-web instance — it may still be starting,
  or belongs to another pi-web daemon.` (error level, so it stays long enough
  to read). `starting` launch placeholders are skipped by the lookup (not
  attachable yet). Sidebar card clicks go through the same path.
  `composer.status` is rendered inside the composer card: when at least one
  contribution is registered, the slot replaces the default
  `<div class="composer-hint">` and receives `host.composer = { hint,
  sessionId, source, state }`; a plugin with no live data renders
  `host.composer.hint` itself (fallback semantics), so the host hint is not
  lost. With no contributions the bare hint element renders as before.
- **Sidebar button row + workspace** (`src/components/Sidebar.tsx`,
  `styles.css`): `<aside class="sidebar">` renders
  `<PluginSlot name="sidebar.actions" />` *above*
  `<PluginSlot name="sidebar.left" />`. The actions slot is `flex: 0 0 auto`
  with a bottom hairline and padding; the workspace slot keeps `flex: 1 1 auto`
  and scrolls internally. The empty actions slot renders no element at all, so
  it takes no height. Width still comes from `--sidebar-w` (`LayoutResizer`)
  and at ≤820px the column is a drawer.
- **Right-hand dock panel** (`src/components/RightPanel.tsx`): `App.tsx` keeps
  `rightPanelId: string | null` next to `sidebarOpen` and exposes
  `host.panel = { id, open(id), close(), toggle(id) }` to every slot
  contribution. While `rightPanelId !== null` and a `sidebar.right`
  contribution with that id is registered, `<aside class="right-panel">` is
  rendered after `<main>` with host-owned chrome (header showing the
  contribution's `title` — or its id — plus a close button,
  `aria-label="Close panel"`) and `<PluginSlot name="sidebar.right" only={...}
  />` as the body. Closed (or no matching contribution) renders nothing, so no
  empty column is left. `Escape` closes the dock only when the key is not
  owned by something else: never from an input/textarea/select/contenteditable
  (the composer uses Esc to interrupt) and never while a menu
  (`[role="menu"]`, the kit/Radix dropdown panels), the filtered model picker
  (`[data-slot="popover-content"]`, the portaled `Popover` + cmdk `Command`
  panel) or an `aria-modal` dialog is open.
  Width is `clamp(320px, --right-panel-w, 60vw)`
  (default `--right-panel-w: 420px`); at ≤900px the panel becomes a fixed
  full-screen sheet instead of squeezing the chat column.
- **Main view** (`src/components/MainView.tsx`, `src/plugins/mainView.ts`):
  the `main` slot is the **session-window takeover** — a plugin renders its
  panel in place of `<Header>` + `<ChatView>` + `<Composer>` instead of docking
  next to them. `App.tsx` keeps `mainViewId: string | null` (`null` = the
  session window) and exposes `host.view = { id, open(id), close(),
  toggle(id) }` to every slot contribution (the kanban launcher in
  `sidebar.actions` calls `host.view.toggle("pi-panel.kanban")`). The id is
  resolved with `resolveActiveMainView(requested, contributions)`: a request
  for an id no plugin contributes (unloaded plugin, typo) falls back to the
  session window instead of an empty takeover, and `host.view.id` reports the
  resolved id so launcher buttons never show an open state they cannot leave.
  While a view is active the host renders its own chrome —
  `<div class="main-view" data-main-view="<id>">` with
  `.main-view-header` (mobile `.menu-btn`, `h1.main-view-title` = the
  contribution's `title` or id, and a `Back to session` button) plus
  `.main-view-body` holding `<PluginSlot name="main" only={...} />` at the full
  width of the main area (the chat resizer and the dock column math do not
  apply). Returning to the session window: the `Back to session` button, the
  launcher's `toggle(id)` again, `Escape` (same guards as the dock), or
  **selecting a session** (`selectSession` closes the main view). Opening a
  main view also closes the narrow-layout sidebar drawer, because the launcher
  lives in it. The state is not persisted: a main view is a per-tab takeover
  like the right-hand dock, and the 401/logout reset (`setUnauthorizedHandler`)
  clears `mainViewId` and `rightPanelId` with the rest of the session state so a
  re-login does not pop the previous takeover/dock back open when the plugins
  register again. The launcher button is unmounted with the session window, so
  `MainView` moves focus to the host-owned `Back to session` button on
  mount (a contribution that already focused something inside keeps it) and
  `App.tsx` hands focus back to the remembered launcher when the session window
  returns. On narrow layouts the takeover carries the same safe-area insets as
  the shell it replaces (`.main-view-header` top, `.main-view-body` bottom).
  Nothing is rendered (and the session window stays)
  when the contribution is missing, and a contribution that throws is caught
  by its own error boundary inside `.main-view-body`.
- **Shared React platform**: `src/main.tsx` sets
  `globalThis.__PI_WEB_PLATFORM__ = { React, ReactDOM, ReactDOMClient,
  jsxRuntime }` from namespace imports of `react`, `react-dom`,
  `react-dom/client`, `react/jsx-runtime` before rendering. `index.html`
  contains a document `<script type="importmap">` mapping `react` →
  `/sdk/react.js`, `react/jsx-runtime` → `/sdk/jsx-runtime.js`, `react-dom` →
  `/sdk/react-dom.js`, `react-dom/client` → `/sdk/react-dom-client.js`.
  `public/sdk/*.js` are static shims generated by `web/scripts/gen-sdk.mjs`
  (`npm run gen-sdk`, also run by `npm run build`); they re-export the host's
  namespaces without importing React so plugin bundles (built with
  `../scripts/build-plugin-web.mjs`, which externalizes the four modules)
  share the single host React instance. Vite copies `public/sdk` to
  `dist/sdk` and preserves the import map in `dist/index.html`.
- **HTTP API** (`src/api.ts`):
  - `GET /api/plugins` → `listPlugins()` (`PluginInfo[]`, filtered to valid
    descriptors).
  - `POST /api/plugins/:name/rpc/:method` with JSON `params` →
    `callPluginRpc<T>(name, method, params)`, expects `{ok:true,data}` and
    returns `data`, otherwise throws `ApiError` with the backend message.
  - `GET /api/plugins/:name/events/:stream?…` → `ctx.events.open(stream,
    query?)`; EventSource auto-reconnects, named events are JSON-parsed and
    dispatched to `on(event, handler)` listeners, `ping` is ignored, and
    `close()` closes the connection.
- **Files**: `src/plugins/registry.ts` (pure registry), `src/plugins/types.ts`
  (web-facet TS contracts), `src/plugins/runtime.tsx` (loading, ctx, host
  actions, event streams, error store, slot API lookup, hooks),
  `src/plugins/Slot.tsx` (`<PluginSlot>` + per-contribution error boundary),
  `src/plugins/session.ts` (pure `agentId` → session resolution),
  `src/plugins.test.ts` (registry unit tests),
  `scripts/gen-sdk.mjs` + `public/sdk/*.js` (shared React shims),
  `src/global.d.ts` (`__PI_WEB_PLATFORM__` type).
- **Security**: plugins are trusted local code running same-origin under the
  signed-in user's cookie; there is no sandbox. Reloading plugin code requires
  a daemon restart and browser refresh.

## Mapping to `WEB_PROTOCOL.md`

| Protocol piece | Where |
|---|---|
| cookie auth: `GET /api/auth/status`, `POST /api/auth`, `POST /api/logout`, 401 handling | `src/api.ts`, `src/components/Login.tsx`, `src/App.tsx` |
| `SessionSummary` / `SessionSnapshot` / `UiCommand` / events types | `src/types.ts` |
| `GET /api/sessions` (live + starting only; poll 6s, 20s while the stream is open, paused while hidden) | `src/api.ts` (`listSessions`), `src/App.tsx`, `src/lifecycle.ts`, `src/plugins/session.ts` |
| `POST /api/cli { cwd }` (Start CLI dialog) | `src/api.ts` (`startCli`), `src/components/StartCliDialog.tsx`, `src/launch.ts`, `src/App.tsx` |
| `GET /api/sessions/importable?q=&limit=` + `POST /api/sessions/import { id }` + `POST /api/sessions/:id/resume-into { target }` (Import dialog) | `src/api.ts`, `src/importable.ts`, `src/sessionTree.ts`, `src/components/ImportDialog.tsx`, `ImportableRow.tsx`, `ImportTree.tsx`, `src/App.tsx` |
| `POST /api/sessions/:id/close` (Header Close session) | `src/api.ts` (`closeSession`), `src/App.tsx`, `src/components/Header.tsx` |
| `GET /api/sessions/:id/commands` + slash menu / `expandPromptTemplates` | `src/api.ts` (`getSessionCommands`), `src/commands.ts`, `src/App.tsx`, `src/components/Composer.tsx` |
| `GET /api/sessions/:id/stream` (snapshot → events → session → ping) | `src/api.ts` (`openSessionStream`), `src/App.tsx` effect |
| `POST /api/sessions/:id/command` (`prompt`/`abort`/`set_model`/`set_thinking`/`compact`/`set_session_name`/`get_models`) | `src/api.ts`, `src/App.tsx`, `Header.tsx`, `Composer.tsx` |
| `GET /api/sessions/:id/models` (`get_models` shorthand) | `src/api.ts` (`getSessionModels`) |
| `GET /api/plugins`, `POST /api/plugins/:name/rpc/:method`, `GET /api/plugins/:name/events/:stream`, web facet dynamic import | `src/api.ts` (`listPlugins`, `callPluginRpc`), `src/plugins/runtime.tsx`, `src/plugins/Slot.tsx` |
| shared React import map (`/sdk/*.js`) + `__PI_WEB_PLATFORM__` | `index.html`, `src/main.tsx`, `src/global.d.ts`, `public/sdk/*.js`, `scripts/gen-sdk.mjs` |
| raw `entries` (docs/session-format.md, message-types.md) → render model | `src/entries.ts` |
| snapshot + events → conversation state reducer | `src/stream.ts` |
| truncation marker → full entry text on demand (cache + single flight) | `src/entries.ts` (`entryTruncation`), `src/api.ts` (`getEntryFull`), `src/fulloutput.ts`, `ToolCard.tsx`, `MessageItems.tsx` (`CustomMessage`) |
| pending queue mirror (`snapshot.queue` / `queue` event) → composer strip | `src/queue.ts` (`normalizeQueue`, `queueRows`), `src/stream.ts` (`conversationFromSnapshot`, `applyQueueEvent`), `src/components/Composer.tsx` |
| tokens/cost/time/args/cwd/bytes formatting | `src/format.ts` |

Event flow in the reducer: `conversationFromSnapshot(snapshot)` builds initial
state → `applyEvent(state, {seq, event})` per SSE `event` frame →
`applySessionSummary(state, summary)` per SSE `session` frame. All pure and
unit-tested without React or a bundler.

## Structure

```
web/
  index.html               Vite entry: early theme bootstrap (pi-web.theme + prefers-color-scheme,
                           normalised like parseThemePref; data-theme + color-scheme +
                           meta theme-color), first-paint canvas style, shared React import map (/sdk/*.js)
  components.json          shadcn/ui config (style `radix-mira`, baseColor neutral, menuColor default,
                           menuAccent subtle, cssVariables, iconLibrary lucide, `@/` aliases,
                           tailwind.css = src/styles.css) — written by
                           `npx shadcn@latest init --base radix --preset b5de5C07U` (the preset
                           code is not a components.json field; it is recorded in the header
                           comment of src/styles.css)
  package.json             scripts: dev / gen-sdk / build / preview / typecheck / test
  tsconfig.json            strict TS, react-jsx, bundler resolution, noEmit
  vite.config.ts           React + Tailwind v4 plugin, `@/` alias, dev proxy /api ->
                           VITE_PI_WEB_TARGET, outDir dist
  scripts/gen-sdk.mjs      generates public/sdk/*.js from installed React exports
  public/sdk/*.js          shared React shims (react, jsx-runtime, react-dom, react-dom/client)
  src/
    global.d.ts            global __PI_WEB_PLATFORM__ type
    main.tsx               React root; installs globalThis.__PI_WEB_PLATFORM__; mounts the sonner
                           `<Toaster />` (bottom-right, safe-area offset on phones) inside the
                           shadcn `TooltipProvider`
    App.tsx                auth, sessions polling, SSE lifecycle, actions, plugin host actions,
                           settings dialog state (`settingsOpen` + `Ctrl+,`)
    api.ts                 fetch wrappers, ApiError/describeError, plugin API + SSE helpers
    types.ts               WEB_PROTOCOL.md + PROTOCOL.md + render-model types
    entries.ts             pure: raw entries / messages -> ConversationItem[], usage, titles
    stream.ts              pure: snapshot + events reducer, reconcileSnapshot, models
    cache.ts               module-level LRU of per-session ConversationState
    lifecycle.ts           pure: poll interval (6s / 20s with an open stream), visibility
                           reconnect threshold, toast dedupe window
    viewport.ts            pure: soft-keyboard / visualViewport math (`--app-h`, `keyboard-open`)
    summaryCache.ts        last-selected summary in sessionStorage (cold-start header)
    fulloutput.ts          on-demand full tool output: bounded LRU + single-flight loader
    commands.ts            pure: slash-command matching / completion / isSlashPrompt
    launch.ts              pure: Start CLI cwd validation/suggestions/home guess, starting-placeholder rules
    importable.ts          pure: import dialog filter/sort/group-by-cwd, row status (live/foreign/idle), action state machine
    sessionTree.ts         pure: import dialog file-tree view — cwd parsing/normalising (`~`/home,
                           `/`-named-`~`, Windows, UNC/relative), directory tree with collapsed
                           single-child chains (`~` first, `(no cwd)` last), per-node newest-first
                           session order, flat rows with aria-posinset/setsize, expansion overrides,
                           literal search highlighting, roving-tabindex keyboard model
                           (`treeNavTarget`), indent cap
    layout.ts              pure: sidebar / chat column widths — bounds, clamp, drag + keyboard
                           math, `pi-web.layout` persistence, `--sidebar-w` / `--chat-w` CSS vars
    theme.ts               pure: Auto/Dark/Light preference (`pi-web.theme`), parse/resolve/read/
                           write/clear, apply `data-theme` + `color-scheme` (+ THEME_COLORS)
    settings.ts            pure: settings page model — sections (Appearance/Shortcuts/Other),
                           `Ctrl+,` detection (`isSettingsShortcut`), composer shortcut select
                           values, browser-local storage key list + `storedPreferenceKeys`
    toast.ts               pure: toast presentation model (kinds, 3.5s / 6.5s durations, dedupe key,
                           sonner variant mapping)
    focus.ts               pure: web-focus reporting rule (`reportWebFocus` — user gestures only)
    popover.ts             pure: `fitPopoverLeft` viewport-clamp math (10px margin). No longer wired
                           into a component: the filtered model picker (`Menu.tsx`) is a
                           portaled `Popover` + cmdk `Command` placed by Popper (and the
                           unfiltered selectors are the kit `KitMenu`, Radix `DropdownMenu`);
                           the module documents the placement rule and is pinned by
                           `popover.test.ts`
    format.ts              pure: tokens/cost/bytes/duration/relative-time/args/cwd/hash/stripAnsi helpers
    styles.css             pi-web tokens (dark + light `:root[data-theme=…]`) + global layer
                           (`@layer base`, plugin-slot / layout hooks, `.markdown`, responsive,
                           mobile + safe-area) + the Tailwind v4 ↔ token `@theme inline` bridge
    lib/utils.ts           `cn` (shadcn class helper, re-exported from the `cn` package)
    entries.test.ts        node:test — entry parsing, tool pairing, dedupe, usage, titles, truncation marker
    stream.test.ts         node:test — deltas, message_end, tools, seq filter, state, queue, reconcileSnapshot
    queue.test.ts          node:test — pending-queue normalization + composer strip rows
    api.test.ts            node:test — stream URL params (`since`/`tail`) + SSE frame wiring, `getEntryFull`,
                           `/api/cli` · `/sessions/importable` · `/import` · `/resume-into` · `/close` wiring,
                           error hints (`tmux_unavailable`, `cwd_not_allowed`, `launch_timeout`, `already_live`+pid…)
    fulloutput.test.ts     node:test — full-output cache, request de-duplication, entry text extraction
    cache.test.ts          node:test — per-session conversation LRU
    lifecycle.test.ts      node:test — poll interval gating, visibility reconnect, toast dedupe
    viewport.test.ts       node:test — keyboard/visualViewport adjustment thresholds
    summaryCache.test.ts   node:test — `pi-web.lastSummary` parse/persist/clear + placeholder summary
    commands.test.ts       node:test — slash-command matching, completion, prompt detection
    keymap.test.ts         node:test — TUI keybinding parsing/mapping + `pi-web.keymap` overrides
    drafts.test.ts         node:test — per-session draft store (isolation, caps, storage failures)
    layout.test.ts         node:test — width clamps, `pi-web.layout` parse/persist, drag + keyboard math
    turns.test.ts          node:test — turn grouping/folding model (openers, steps, running/error meta)
    collapse.test.ts       node:test — `FoldStore` (`pi-web.folds`) caps, keys, persistence
    format.test.ts         node:test — formatting + stripAnsi helpers
    launch.test.ts         node:test — cwd validation/suggestions, home guess, starting placeholder rules
    focus.test.ts          node:test — `reportWebFocus` (user vs programmatic selection, failures)
    importable.test.ts     node:test — import filter/sort/group, row status, import/switch state machine
    sessionTree.test.ts    node:test — import file-tree model: cwd parsing (home/~, `/~`, Windows,
                           UNC/relative, `..`), chain collapsing, ordering (nested + collapsed nodes
                           included), flatten + posinset/setsize, expansion overrides, highlightParts
                           (literal, regex-safe), treeNavTarget keys, indent cap
    importDialog.test.ts   node:test — Import dialog contract: AppDialog/Input/ToggleGroup/kit Btn,
                           list + tree views, ARIA tree item set, roving tabindex wiring, <mark>
                           highlights (no raw HTML), row status actions, empty states, 200-row hint,
                           sampling-only import-* hooks and the removed legacy CSS
    shell.test.ts          node:test — app-shell contract: Sidebar/Header/RightPanel/MainView/
                           LayoutResizer/Login/Selectors primitives, hooks the stylesheet still
                           keeps, and no hand-written `.menu-*` / `.sidebar` box left
    chat.test.ts           node:test — ChatView/TurnNav/TurnProcess/ToolCard/MessageItems/Composer/
                           Markdown/ImageGrid contract: shadcn primitives, token utilities, fold
                           affordances, sampling hooks, composer keymap/queue/attachments
    dialogs.test.ts        node:test — Settings/Start CLI dialogs on the kit `AppDialog`:
                           `role=dialog` + `aria-modal`, Esc/focus/Tab, tabs wrapper, busy-safe
                           dismissal, removed `.modal-*` / `.settings-*` CSS
    kit.test.ts            node:test — kit layer: `IconButton`/`Btn`/`AppDialog`/`KitMenu`/`Field`/
                           `Tabs` props contracts, hover-only tooltip, `cn` utility, 30/40px hit boxes
    plugins.test.ts        node:test — slot registry: declared slots, register/order/dispose/
                           unknown/duplicate, title, selectContributions (`only`),
                           resolveAgentSession (cached hit / refresh-then-retry / still missing,
                           `starting` placeholders skipped)
    theme.test.ts          node:test — `pi-web.theme`: parse/resolve (Auto/Dark/Light × OS),
                           read/write/clear, bad values, throwing storage, applyResolvedTheme
    themeCss.test.ts       node:test — stylesheet contract: dark/light token parity, `color-scheme`,
                           no raw colours outside token blocks, every var() defined, the Tailwind
                           bridge mapping, index.html bootstrap before bundle + its resolved
                           theme/theme-color (run against fake DOM), WCAG AA contrast per token
                           pair, plugin docs
    settings.test.ts       node:test — settings page: sections, `Ctrl+,` shortcut detection,
                           shortcut select values, storage keys + source/CSS contract (no
                           theme/shortcut menus in header/main view/composer, sidebar footer gear,
                           `role="dialog"`/`aria-modal`, three groups, Esc/focus/tab handling,
                           mobile sheet)
    popover.test.ts        node:test — menu contract: `Menu.tsx` is a portaled Radix Popover +
                           cmdk `Command` whose panel is a named `group` (no `role="menu"`
                           around a combobox), unfiltered selectors are the kit `KitMenu`
                           (DropdownMenu), no `.menu-pop` / `.menu` / `.menu-trigger` CSS, the
                           Escape shield probes `[role="menu"]`,
                           `[data-slot="popover-content"]`, `[aria-modal="true"]`, plus the
                           `fitPopoverLeft` math
    plugins/
      registry.ts          pure slot registry (declared slots, `only` filter, stable snapshots, subscribe)
      types.ts             web-facet contract types (PluginWebContext, slots, panel, events, rpc)
      runtime.tsx          plugin loading, ctx APIs, host actions, errors, slot plugin lookup
      Slot.tsx             <PluginSlot> (+ `only`) + per-contribution error boundary
      session.ts           pure agentId/pid -> session resolution
    components/
      Login.tsx            password card
      Sidebar.tsx          sidebar.actions slot (button row) + sidebar.left slot (workspace), host
                           sidebar footer with the settings gear, plugin errors
      RightPanel.tsx       right-hand dock panel shell (header + close) for the sidebar.right slot
      MainView.tsx         main view shell (title + Back to session) for the main slot
      LayoutResizer.tsx    draggable column divider (`role="separator"`): pointer + keyboard, reset on double-click
      Header.tsx           state indicator, title/source badges, Start CLI / Import / Close session
      SettingsDialog.tsx   the one settings page (kit `AppDialog`): Appearance / Shortcuts / Other
                           tabs, Esc + focus handover + Tab trap
      SettingsAppearance.tsx  settings group: Theme (Auto / Dark / Light radiogroup)
      SettingsShortcuts.tsx   settings group: TUI baseline + per-action override selects, Reset to TUI
      SettingsOther.tsx       settings group: column-width reset, localStorage keys, connection state
      SettingsRow.tsx      one setting row: title + current value + description + control
      ChatView.tsx         conversation scroll area, auto-follow, jump-to-latest, empty/loading/starting states
      MessageItems.tsx     user/assistant/custom/compaction items, streaming message
      TurnNav.tsx          right-hand turn rail (in flow, `--turn-nav-w`)
      TurnProcess.tsx      collapsible process group of a turn (fold head + steps)
      ToolCard.tsx         collapsible tool call card
      Markdown.tsx         marked + DOMPurify (+ link hardening)
      ImageGrid.tsx        base64 image thumbnails
      Composer.tsx         textarea, slash-command menu, vertical toolbar (attach, model, thinking, Send/Stop), image attachments
      Selectors.tsx        ModelMenu and ThinkingMenu used by the composer toolbar
      StartCliDialog.tsx   cwd dialog (kit `AppDialog`) + recent-directory chips for POST /api/cli
      ImportDialog.tsx     import/switch dialog (AppDialog): search, List/Tree view toggle, Resume-into footer
      ImportableRow.tsx    shared session row (list option / tree item): live Open, foreign disabled, Import
      ImportTree.tsx       file-tree view: role=tree, folder/session treeitems, roving tabindex keyboard
      Menu.tsx             the filtered model picker on shadcn's Combobox recipe (`Popover` +
                           cmdk `Command`): portaled, named `group` panel over cmdk's
                           `listbox` / `option` rows, Popper flip/collision placement
                           (`collisionPadding={10}`), focus back to the trigger (the unfiltered
                           `ThinkingMenu` is `kit/Menu.tsx` → Radix `DropdownMenu`)
      Toasts.tsx           sonner bridge (`showToast`/`dismissToast`); policy in `src/toast.ts`
      useFold.ts           render-layer fold store hook (`pi-web.folds`)
      kit/Btn.tsx, IconButton.tsx, Dialog.tsx, Menu.tsx, Field.tsx, Tabs.tsx, index.ts
                           the typed wrappers every page migrated onto (Phase 1): text button,
                           icon-only button + hover-only tooltip, modal dialog (explicit
                           `aria-modal`, busy-safe dismissal), Radix dropdown menu, label/hint/
                           error layout, Tabs root (forwards `orientation`)
      kit/model.ts, dialogEscape.ts, useCoarsePointer.ts
                           pure kit contracts (accessible name, tooltip gating, dismiss rules)
      ui/*.tsx             shadcn/ui primitives, vendored from preset `b5de5C07U` (style
                           `radix-mira`): button, badge, card, checkbox, collapsible, command,
                           dialog, alert-dialog, dropdown-menu, input, input-group, kbd, label,
                           popover, radio-group, scroll-area, select, separator, sheet, sonner,
                           switch, tabs, textarea, toggle, toggle-group, tooltip
  dist/                    build output (npm run build) — served by the daemon: index.html,
                           assets/index-<hash>.js + assets/index-<hash>.css + the preset's
                           inter-*-wght-normal-<hash>.woff2 faces (plus sdk/*.js)
```

Flowcharts for the whole client lifecycle (boot, snapshot, SSE events /
reconnect, polling, session switch, pagination, optimistic echo, launch/import
flows, mobile viewport): [`../docs/FLOW.md`](../docs/FLOW.md).

Dependencies: `react`, `react-dom` (UI), `radix-ui` (shadcn primitives),
`@fontsource-variable/inter` (the preset's Inter Variable font — see **Styling**),
`class-variance-authority` + `cn` (shadcn class helpers), `cmdk`
(`ui/command.tsx`), `lucide-react` (icons), `sonner` (toasts), `marked`
(Markdown), `dompurify` (sanitizing rendered Markdown), `tw-animate-css`.
Dev: `vite`, `@vitejs/plugin-react`, `tailwindcss` + `@tailwindcss/vite`,
`shadcn` (CLI, writes `src/components/ui/*`), `typescript`, `@types/react`,
`@types/react-dom`, `@types/node`. `package-lock.json` is checked in.

## Tests

```bash
npm test                                    # node --test src/*.test.ts → 352 tests
node --test src/*.test.ts
# or one file at a time, e.g.
node --test src/entries.test.ts src/stream.test.ts src/queue.test.ts src/fulloutput.test.ts src/cache.test.ts src/api.test.ts src/format.test.ts src/commands.test.ts src/plugins.test.ts src/keymap.test.ts src/drafts.test.ts src/layout.test.ts src/turns.test.ts src/collapse.test.ts src/launch.test.ts src/focus.test.ts src/importable.test.ts src/sessionTree.test.ts src/importDialog.test.ts src/shell.test.ts src/chat.test.ts src/dialogs.test.ts src/kit.test.ts src/lifecycle.test.ts src/viewport.test.ts src/summaryCache.test.ts src/theme.test.ts src/themeCss.test.ts src/popover.test.ts src/settings.test.ts
npm run typecheck
npm run build
```

The `*.test.ts` files import only pure `.ts` modules (no JSX, no React,
no DOM) and run directly under Node 26's native TypeScript type stripping and
under `tsc --noEmit` (`allowImportingTsExtensions`, `erasableSyntaxOnly`). The
UI contract suites (`shell.test.ts`, `chat.test.ts`, `dialogs.test.ts`,
`kit.test.ts`, `importDialog.test.ts`) read the `.tsx` sources and
`src/styles.css` as text: they pin **which** shadcn/kit primitive each
component renders, **which** token utility replaced a hand-written rule, and
that the retired rule is really gone (the same technique `settings.test.ts` /
`themeCss.test.ts` use for the shell and the theme). Browser APIs (`index.html`
bootstrap, `applyResolvedTheme`) are exercised against a tiny fake DOM built in
the test.
Coverage includes deltas, `message_end` reconciliation (including the live
truncation marker), `reconcileSnapshot`, the pending-queue mirror
(`snapshot.queue` + `queue` events + composer rows),
tool lifecycle, seq filtering, state + compaction updates, the conversation
cache LRU, `stripAnsi`, slash-command
matching/completion, the truncation marker + on-demand full output
(cache, request de-duplication, text extraction, tool and
`bashExecution`/custom items), local-echo ordering on a busy session
(steer: assistant before the user message), composer keybinding parsing /
TUI-config mapping / override persistence, the per-session draft store
(isolation, reload rehydration, capacity + length caps, storage failures),
the layout width bounds / `pi-web.layout` round-trip / drag + keyboard math,
the theme preference (`resolveTheme` matrix, `pi-web.theme` parse/persist/clear,
bad values + throwing storage, `applyResolvedTheme`), the settings page model
(sections, `Ctrl+,` detection, shortcut select value round-trip, storage keys)
and its source/CSS contract (no theme/shortcut menus in the header, main view
or composer, a single sidebar-footer gear entry, `role="dialog"` +
`aria-modal` + three groups + Esc/focus/Tab handling, phone bottom sheet), and
the theme stylesheet
contract (dark/light token parity, `color-scheme`, zero raw colours outside the
token blocks, every `var()` defined, early-bootstrap placement in `index.html`
plus its resolved `data-theme` / `color-scheme` / `theme-color` for stored,
mixed-case, invalid and blocked-storage values, WCAG AA contrast for every text
token pair in both themes, plugin token docs, the Tailwind bridge mapping and
its `@fontsource-variable/inter` pairing), the shell/transcript/dialog
component contracts on shadcn + the kit (`shell.test.ts`, `chat.test.ts`,
`dialogs.test.ts`, `kit.test.ts`), the menu contract (`Menu.tsx` is a portaled
Radix Popover + cmdk `Command` whose panel is a named `group` — no `role="menu"`
around a combobox — and the unfiltered `ThinkingMenu` is the kit `KitMenu` on
Radix `DropdownMenu`; the Escape shield probes `[role="menu"]`,
`[data-slot="popover-content"]`, `[aria-modal="true"]`; no `.menu-pop` rule is
left) plus the retained `fitPopoverLeft` placement math,
the CLI launch helpers (cwd validation/hints, directory suggestions, home
guess, starting-placeholder rules), the import dialog helpers (filter, sort,
cwd grouping, live/foreign/idle row status, import/switch state machine), the
import file-tree model (cwd parsing/normalising, collapsed chains, `~` first /
`(no cwd)` last ordering, flat rows with `aria-posinset`/`aria-setsize`,
expansion overrides, literal `<mark>` highlighting, `treeNavTarget` keyboard
moves, indent cap) and its component contract (AppDialog shell, list + tree
views, ARIA tree item set, roving tabindex, sampling-only `import-*` hooks, the
removed `.modal-*`/`.field*`/`.text-input`/`.badge*`/`.import-*` CSS), and
the plugin slot registry
(declared slots/register/order/dispose/undeclared slot/duplicate id/stable
snapshots/title/`selectContributions` for the `only` filter), and (mobile &
lifecycle) the poll-interval gating (`6s` / `20s` with an open stream, forced
loads bypassing it), the hidden-tab reconnect threshold, the toast dedupe
window, the soft-keyboard viewport math (`--app-h` / `keyboard-open`
thresholds) and the `pi-web.lastSummary` sessionStorage cache.

## Mobile & client lifecycle

The full flowcharts (mermaid: boot/snapshot, SSE events, disconnect + resume
barrier, polling, session switch, pagination + 方案 A, optimistic echo,
launch/import flows, soft keyboard) live in
[`../docs/FLOW.md`](../docs/FLOW.md), derived from the current code.

What the client does on a phone / weak link:

- **Soft keyboard** (`src/viewport.ts` + `App.tsx`): on the narrow layout
  (`max-width: 820px`) the shell height follows `window.visualViewport.height`
  while the keyboard is open (`--app-h` on `:root`, plus `html.keyboard-open`),
  so the composer stays above the keyboard instead of being covered by it. An
  inset below `KEYBOARD_MIN_INSET_PX` (120px) is treated as browser chrome, not
  a keyboard. Desktop / wide windows keep the CSS `100dvh` height untouched.
- **Composer on touch** (`Composer.tsx`): the TUI keymap binds `enter` to
  newline and `ctrl+enter`/`ctrl+s` to submit, so on a soft keyboard the Send
  button is the primary action (≥48×44 px). `onMouseDown.preventDefault()`
  keeps focus in the textarea, and the field is `readOnly` (not `disabled`)
  while a send is in flight — `disabled` dropped focus and dismissed the
  keyboard after every send. Inputs are 16px on the narrow layout so iOS does
  not zoom the page in on focus.
- **Layout** (`styles.css`): sidebar drawer at ≤820px (backdrop tap, selection
  or `Escape` closes it; the layout resizer is hidden and the stored widths are
  ignored so a desktop layout can never squeeze the chat), right dock as a
  full-screen sheet at ≤900px, turn rail hidden at ≤560px, modals as bottom
  sheets at ≤640px, `env(safe-area-inset-*)` padding on header/drawer/dock/
  composer/toasts/sheets, `touch-action: manipulation` and ≥40px touch targets.
- **Settings on touch**: the gear sits in the sidebar footer (bottom of the
  drawer), so it is a ≥40px tap target reachable from the drawer; the settings
  dialog is a full-height bottom sheet at ≤640px (`max-sm:` Tailwind classes on
  the dialog box) whose section nav becomes a horizontal tab row (`max-sm:` on
  the tab list), with ≥40px option buttons / selects and an internally
  scrolling panel. The composer shortcut editor is no longer hidden on
  `pointer: coarse` — it lives in the settings page now.
- **Cold start**: the last selected session's `id/title/cwd/source` is kept in
  `sessionStorage` (`pi-web.lastSummary`, `src/summaryCache.ts`) and used only
  until the first `GET /api/sessions` answers — the header shows the real title
  instead of "Untitled session" on a slow link.
- **Polling** (`src/lifecycle.ts`): the 6s `/api/sessions` ticker is skipped
  while the selected session's stream is open until `STREAM_OPEN_POLL_MS`
  (20s) elapsed; hidden tabs never poll (`visibilitychange` forces a refresh on
  return).
- **Resume**: `focus`, `visibilitychange`, `online` and `pageshow.persisted`
  force a list refresh; `online`, a hidden trip of ≥ `VISIBILITY_RECONNECT_MS`
  (20s) and a bfcache restore also reopen the SSE stream from the cached `seq`
  (`streamEpoch`), which the daemon answers with `resume` + the missed frames,
  or a fresh snapshot when its ring no longer covers it. `offline` shows an
  `offline` header badge instead of toasts.
- **Toasts**: identical `kind + text` within `TOAST_DEDUPE_MS` (4s) collapse to
  one notification.
- **Reading**: `chat-jump-latest` ("↓ Latest") appears when the transcript is
  scrolled more than 80px away from the tail; code blocks and tables scroll in
  their own box, so the page never scrolls sideways.
- **Selector menus** (`Menu.tsx`, the filtered model picker, on the shadcn
  `Popover` + cmdk `Command`; the unfiltered `ThinkingMenu` is the kit `KitMenu`
  on Radix `DropdownMenu`): the panel is portaled to `<body>
  (`data-slot="popover-content"`, z-index 100) and placed by Popper
  (`align="end"`, `sideOffset={6}`, `collisionPadding={10}`), so no ancestor
  can clip it and a chip at either viewport edge (the left-justified header
  controls on the narrow layout) is shifted into view instead of running off
  screen — the pre-shadcn hand-measured `fitPopoverLeft` wiring is gone (`src/
  popover.ts` keeps the pure rule + its tests). `Escape` / outside click dismiss
  it and focus returns to the trigger. The filtered panel is a named `group`
  over cmdk's `listbox` (`role="menu"` would forbid a combobox inside it), which
  is why the shell's Escape shield also probes `[data-slot="popover-content"]`.

## Known limitations / notes

- **Image attachments** are supported in the composer (up to 4 images, ≤5MB
  each, base64) and rendered in messages/tool results; there is no paste-into-
  composer handler or drag-and-drop yet.
- **No session deletion / tree / fork** actions in the UI (the protocol's
  `DELETE /api/sessions/:id` is optional v1; `/tree` and `/fork` are
  non-goals in PROTOCOL.md). `/compact [instructions]` works via the composer
  slash command; there is no dedicated compact button.
- **Start CLI cwd default**: no API exposes the daemon's `$HOME`, so the dialog
  defaults to the selected session's cwd, else a guessed home from known
  `cwd` prefixes (`/home/<user>`, `/Users/<user>`, `/root`), else the most
  recent directory; the field and recent-directory chips remain editable.
- **Import dialog has no message preview**: `GET /api/sessions/importable`
  carries metadata only (no entries/preview); rows show title, id, relative
  updated time, `messageCount`, size and cwd. A preview column can be added on
  top of the row shape later without an API change to the rest of the dialog.
- **No `ctx.ui` bridging**: extension dialogs and TUI surfaces (widgets,
  notices, header/footer, window title, editor text injection) are not shown in
  the web UI; they remain terminal-only. The one mirrored surface is the
  statusline: the pi-statusline plugin renders the footer as the
  `composer.status` slot from its own published snapshot (see
  `../../pi-statusline/pi-web/README.md`), falling back to the composer hint.
- **The pending queue is a mirror, not `queue_update`**: pi 1.12.0 does not
  expose its queue to extensions — `queue_update` is an `AgentSession` session
  event (JSON/RPC only, **not** in the extension event union) and
  `ExtensionContext` has only the boolean `hasPendingMessages()`. The pi-web
  extension therefore mirrors the queue itself (enqueue on `input` carrying a
  `streamingBehavior`, dequeue on the delivered user `message_start`, negative
  sync from `hasPendingMessages()` after a 2s grace window, reset on
  `session_start`) and emits `{ steering, followUp }` in pi's own `queue_update`
  shape as a `queue` wire event plus `snapshot.queue` (see
  `../WEB_PROTOCOL.md` “Pending queue”) — rendered as the composer's queue
  strip. It is display only and approximate: counts are inferred (pi never tells
  an extension *what* or *how many* are queued), a template/skill text that
  expands differently is cleared only by the `hasPendingMessages()` correction,
  input typed during compaction shows up once pi actually accepts it, and with
  no pi event at all a stale row can linger until the next event.
- **Theme**: Auto / Dark / Light picked in **Settings → Appearance**
  (`pi-web.theme`, default Auto follows `prefers-color-scheme` live), applied as
  `data-theme` + `color-scheme` on `<html>` with an inline first-paint bootstrap
  in `index.html`. Dark + light token palettes live in `src/styles.css`; plugins
  share the same variables (see **Theme** above and
  `../PIWEB_PLUGIN_SPEC.md`). Both shipped plugin facets
  (`pi-panel.sidebar`, `pi-panel.kanban`) are on those tokens now — host
  variables only, no colour literals and no `var(--x, fallback)` — so they flip
  with `data-theme` like the shell.
- **Plugins**: `main`, `sidebar.actions`, `sidebar.left`, `sidebar.right` and
  `composer.status` are rendered in v1 (the other slot names are reserved:
  `statusbar`, `composer.actions`, `message.renderer`, `tool.renderer`,
  `settings.section`). The `main` slot is a full takeover of the session
  window (no dock width, no chat resizer; full width on every viewport). The
  right-hand dock panel has a fixed default width
  (`--right-panel-w: 420px`, `clamp(320px, var(--right-panel-w), 60vw)`, full
  screen at ≤900px); it is not user-draggable. Plugin loading happens once per login; enabling,
  disabling or changing plugin code needs a daemon restart and browser
  refresh. Activation failures are logged and shown as a small sidebar note
  (tooltip has the message); a slot component that throws is caught by its
  per-contribution error boundary. There is no sandbox: plugins are trusted
  local code.
- **Streaming Markdown** re-renders the whole partial message on each delta
  (memoized per text, fine for typical response sizes).
- **Full output**: the full entry is loaded only on click and rendered in
  one `<pre>` (no virtual scrolling of a multi-MB output), cached per tab for
  up to 16 entries. A capped `bashExecution` card shows the same hint above its
  kept prefix and loads its full text through the same path. Live
  `message_end` frames are capped by the same server rule (方案 A: only
  `toolResult`/`bashExecution` text, never assistant text), so a huge tool
  result arrives on the stream as ≤ ~32 KiB plus the marker; assistant text is
  still sent in full because the client accumulated it from `message_delta`
  (measured on 21k local assistant messages: 1.6 KB median / 8.7 KB p90 /
  43 KB p99 / 1 MB max). Non-streaming JSON and static
  assets are gzip-compressed instead (`server/src/compress.ts`), which is where
  the MiB-sized payloads live.
- **Session `title`** in the snapshot is used as-is; `deriveTitle(entries,
  fallback)` in `entries.ts` is available if the daemon ever sends an empty
  title and the UI needs a client-side fallback.
- **Usage totals** in the conversation state are computed from assistant messages (plus
  `usage`/`compaction`/`branch_summary` entries and tool-result usage in
  snapshots); live updates add each new assistant `message_end` once.
- **Reconnect**: EventSource auto-reconnect retries the same URL (same
  `since=` / `Last-Event-ID`); the daemon answers with `resume` + replayed
  frames when its ring covers the watermark and no structural barrier sits at or
  after it, otherwise with a fresh `snapshot` (`reconcileSnapshot` keeps older
  loaded pages). `online`, a long hidden trip and a bfcache restore force a
  reconnect from the cached `seq` (`streamEpoch` in `App.tsx`). If the
  selected session disappears, selection is cleared after two consecutive
  polls (a 15s grace period protects freshly launched sessions). `starting`
  placeholders are never auto-selected; a selected placeholder waits for its
  live summary (or clears once the failed launch removes it).

### Notes for the daemon implementer

- SSE frames expected: `event: snapshot` (SessionSnapshot JSON), `event: event`
  (`{seq, event}` with PROTOCOL.md event shapes; `seq > snapshot.seq`),
  `event: session` (SessionSummary) and `event: ping` (`{}`).
- `snapshot.id` must equal the session id; `snapshot.models` may be `[]` (the
  UI then calls `GET /api/sessions/:id/models`; `source` is `live` only for
  streamed sessions — `starting` placeholders are never streamed).
- Command responses: HTTP 200 `{ok:true, data?}` / `{ok:false, error}`, or any
  4xx/5xx JSON `{ok:false, error, message?}` — both are surfaced as toasts with
  friendly hints for `not_live`, `already_live`, `busy`, `timeout`,
  `not_found`, `no_auth`, etc.
- The composer sends `images: [{mimeType, data}]` (base64, no data-URL prefix)
  and `deliverAs: "steer"` only for Enter while busy, and
  `expandPromptTemplates: true` only when the trimmed prompt starts with `/`.
- `GET /api/sessions/:id/commands` must return `{ commands: [{ name,
  description?, source }] }` (names without leading `/`; unknown/non-live → 404,
  which the UI treats as `[]`). The UI fetches it on selection and again once
  the session is live.
- The UI no longer calls the removed routes (`/api/sessions/new`, `/resume`,
  `/prewarm`, `/stop`). Launching/importing/closing goes through `POST /api/cli
  { cwd }` → `{ ok:true, session }`, `POST /api/sessions/import { id }` and
  `POST /api/sessions/:id/resume-into { target }` → `{ ok:true, already,
  session }`, `POST /api/sessions/:id/close` → `{ ok:true, closed:"live" }`, and
  `GET /api/sessions/importable?q=&limit=` → `{ ok:true, sessions }`. Errors
  carry `{ ok:false, error, message?, pid? }`; the UI maps `tmux_unavailable`,
  `cwd_not_allowed`, `invalid_cwd`, `launch_timeout`, `window_died`,
  `already_live` (+ `pid`), `switch_failed` and `quit_failed` to inline/toast
  hints.
- Plugin host API expected: `GET /api/plugins` returns `{ plugins: [{ name,
  version, title, description?, icon?, enabled, loaded, error?, web?,
  hasServer, hasWeb }] }`; the `web` URL is dynamically imported by the
  browser (ES module with bare `react` / `react/jsx-runtime` imports resolved
  by the import map to `/sdk/*.js`), so the daemon must serve
  `GET /api/plugins/:name/web/*` and the built `dist/sdk/*.js` files (or let
  the web dir serve them). Plugin RPC expects JSON `{ok:true, data}`; plugin
  SSE streams send named events with JSON data plus `ping` heartbeats.
- The UI renders `toolResult` cards from the assistant's `toolCall` blocks in
  entries and pairs results by `toolCallId`; live `tool_start` arriving before
  the assistant `message_end` is also handled (the card is moved after the
  assistant message when it lands).


## Built-in slash commands (web)

`pi.getCommands()` only lists extension / prompt-template / skill commands, so the
composer also ships pi's built-in slash command catalogue (`src/commands.ts`):
`/reload`, `/new`, `/compact [instructions]`, `/name <name>`,
`/model provider/id`, `/thinking <level>` are mapped onto daemon commands
(`reload`, `new_session`, `compact`, `set_session_name`, `set_model`,
`set_thinking`). `/model` and `/thinking` without arguments (and the remaining
TUI-only built-ins such as `/resume`, `/tree`, `/fork`, `/export`, `/mcp`,
`/settings`, `/login`, `/quit`) show a hint that they need the pi terminal.
