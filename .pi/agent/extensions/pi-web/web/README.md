# pi-web frontend

React + TypeScript + Vite UI for **pi-web** — a lightweight local web UI for the
[pi](https://github.com/earendil-works/pi) coding agent.

The frontend talks **only** to the pi-web daemon over HTTP + SSE, strictly
following [`../WEB_PROTOCOL.md`](../WEB_PROTOCOL.md) (daemon ↔ browser) and the
event shapes of [`../PROTOCOL.md`](../PROTOCOL.md) (extension ↔ daemon; the
daemon normalizes CLI and rpc sessions to the same events). It is plain React +
TypeScript + Vite with no external UI kit; the runtime dependencies are just
`react`, `react-dom`, `marked` and `dompurify`.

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
- **Sidebar**: sessions from `GET /api/sessions` (polled every 6s while the tab is
  visible, paused when hidden + refreshed on focus/visibility change and after
  actions), grouped by `project` (collapsible group headers), client-side
  filter, and per-row status dot (`busy` pulsing / `idle` green / `offline`
  grey), source badge (`live` / `daemon` / `history`) and relative
  `updatedAt`. **New session** opens a small dialog (optional cwd) →
  `POST /api/sessions/new`.
- **Plugins**: after login the page fetches `GET /api/plugins` once and
  dynamically imports each enabled + loaded web facet (`web` entry URL),
  calling its exported `activate(ctx)`. Plugins register React components into
  host-declared slots with `ctx.slots.register(slot, {id, order?, title?},
  component)`; v1 renders `sidebar.actions` (compact button row on top of the
  sidebar), `sidebar.left` (the sidebar workspace), `sidebar.right` (a
  right-hand dock panel, open on demand via `host.panel`) and
  `composer.status` (line below the composer). Slot components receive
  `{ plugin, host }`: `plugin` is the plugin's own client API (`name`,
  `version`, `title`, `rpc.call`, `events.open`, `host`) and `host` is
  `{ selectedSession, openSession, toast, panel }`, plus `composer: { hint,
  sessionId, source, state }` in the `composer.status` slot. Each contribution
  has its own error boundary; load/activation failures are logged and shown as
  a small non-blocking note under the slot. See **Plugin host** below.
- **Header**: icon-only session state indicator at the far left (spinner
  while busy/compacting, check when idle, offline icon otherwise), title, short
  cwd, source badge (`live` / `daemon` / `history`), connection state
  (`connecting…` / `reconnecting…`), and:
  - **Close session** when `source === "live"` or `source === "daemon"`
    (`POST /api/sessions/:id/stop`, no confirmation dialog). For a `live`
    session the tooltip reads `Close session (asks the terminal pi to quit)`:
    the daemon sends the internal `quit` command and the pi process exits
    (`ctx.shutdown()`); for a `daemon` session it stops the rpc child. Success
    shows `Asked the terminal pi to quit` / `Stopped the daemon-owned session`;
    a pi that does not disconnect in time surfaces `quit_failed` as an error
    toast (never a fake success).
  - **Disconnect** (any selected session): client-side only — clears the
    selection and closes its SSE stream, no pi process is touched.
  There is **no Resume button**: history sessions are woken transparently by the
  first command (see below). Model/thinking selectors live in the composer
  toolbar; context and session usage chips are not shown.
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
  user message plus every following assistant/thinking/tool/custom/compaction
  item up to the next user message (items before the first user message form a
  leading `turn:lead` turn; the unfinished trailing turn is kept; invisible
  assistant stubs are skipped). Inside a turn the trailing answer (the last
  assistant item with visible text or an error, plus anything after it) stays
  visible, and everything before it is the collapsible **process**. Each turn
  renders a fold header — `本轮过程 · N 步` plus tool overview and duration
  (`bash ×2, read · 12.4s`) — that folds the whole process in one click
  (`aria-expanded` button; default **expanded**, so a running tool card or an
  error is never hidden). Steps are counting units: one per thinking block, one
  per tool card, one per custom/shell/compaction item, one per assistant
  text/error. Individual items fold too: `Thinking` blocks collapse to a
  one-line summary (first line + `N lines`/`N chars`) and are collapsed by
  default; tool cards keep their existing behaviour; custom/shell messages with
  a multi-line or >200-char body get a fold toggle in the message head
  (default open, first-line preview + size when folded); compaction dividers
  stay `<details>`. Open/collapsed choices live in the render layer only —
  `src/collapse.ts` (`FoldStore`, `localStorage` key `pi-web.folds` as
  `{ [sessionId]: { [foldKey]: boolean } }`, values are "open" semantics,
  capped at 12 sessions × 200 keys; keys are `turn:<turnKey>`
  (`turnFoldKey`, so the stored key is `turn:turn:<userItemId>` or
  `turn:turn:lead` — the turn's own key already starts with `turn:`),
  `thinking:<itemId>:<index>`, `custom:<itemId>`) — never inside
  `ConversationState`, so snapshots/reconcile cannot reset them and a fold
  click cannot invalidate item identity or the scroll logic.
- **Turn navigation**: `components/TurnNav.tsx` renders a narrow rail on the
  right of the transcript (in flow — it never covers messages): one chip per
  turn with the turn number and a red dot when a tool failed; `title`/
  `aria-label` carry `#n · <first user line, 60 chars> · N 步 · tools ·
  duration · error`. Each turn renders `<section data-turn-key="…">` as its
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
  `entryRef`). `src/entries.ts` carries that marker onto the item it renders as —
  the tool card (`ToolItem.truncated`, capped `toolResult`) and the shell / custom
  card (`CustomItem.truncated`, capped `bashExecution.output`); a capped entry
  renders a collapsed hint —
  `output truncated — 1.7 MB total, 32 KB kept` plus a **Click to load full
  output** button (`Loading full output…` while in flight, `Retry loading full
  output` + the error text on failure). Clicking calls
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
  structural snapshot refresh — compaction/branch switch/spawn/offline — happened
  at or after that watermark).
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
  (offline clears streaming + pending prompts); `ping` is a no-op.
  `message_delta` accumulates text/thinking per `contentIndex`/`messageTs`
  (seeded from `snapshot.streaming` if present); `message_end` replaces the
  streaming draft (matching/newer assistant timestamp) and reconciles with
  entries by message id (role + timestamp + content hash), attaches
  `toolResult`s to tool cards and appends new live messages; `tool_start` /
  `tool_update` / `tool_end` drive the in-flight tool card; `state` updates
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
  (paperclip) on the left, and on the right the shortcuts gear, the model picker
  (`snapshot.models`, filled via `GET /api/sessions/:id/models` when the snapshot
  list is empty; `set_model`), the thinking picker (shows the level only —
  `high` / `low` / … — with the full name in its title; `set_thinking`), and the
  **Send** (`prompt` without `deliverAs`) or **Stop** (`abort`) button. Send/Stop
  are icon-only buttons (spinner while sending; `aria-label` + `title` carry the
  text and the bound chord). Selectors stay enabled for wakeable history
  sessions. Optional image attachments (paperclip, up to 4 images ≤5MB each,
  base64 + mimeType in `images`).
  Command errors surface as toasts. Sending is disabled while the request is
  in flight (`aria-label`/`title` read `Waking…` for a history session or
  `Sending…`), and the draft is only cleared once the command succeeded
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
  interrupt. The gear button opens a small **Keyboard shortcuts** panel showing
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
  not have acknowledged in time (pi still in prompt preflight, or the session
  still spawning) answers `{ok:true, data:{disposition:"pending"}}` instead of
  an error. `api.promptDisposition()` detects it: the UI shows an info toast
  (`Sent — the agent is still starting or busy…`), keeps the local echo, clears
  the draft and never offers a retry (which would deliver the message twice).
- **History sessions / auto-resume (P1)**: no Resume click. For
  `source === "history"` the composer stays enabled, the source badge shows
  `history` and the hint under the composer reads `History session · sending a
  message wakes it automatically`. The first composer focus or keystroke calls
  `POST /api/sessions/:id/prewarm` once per selection (fire-and-forget, errors
  swallowed; selecting a session alone never spawns a child). Sending calls
  `promptSession` directly — the daemon transparently resumes the session
  before executing (`set_model` / `set_thinking` work the same way). When the
  daemon emits a snapshot/`session` summary with `source: "daemon"`, the badge,
  `Close session` button, model list and slash commands update on the same SSE
  stream. When `prewarm` answers `disposition: "live"` (the session is already
  live — e.g. open in a terminal pi) nothing is spawned and the session list is
  refreshed so the live session is shown. The prominent Resume banners/notes in
  header/chat/composer are gone.
- **Session live elsewhere**: when a send/command fails with `live_elsewhere`
  (auto-resume refused because the session is live in a terminal pi process) or
  `already_live`, the UI toasts `This session is already running in terminal pi
  process <pid>. Use Close session to quit it there.`, refreshes the session
  list and re-attaches, so the session appears as `live` as soon as its
  extension reconnects.
- **Slash commands (P1)**: on selection (and again whenever the session's
  source changes, e.g. history → daemon after auto-resume, so freshly loaded
  extension commands appear) the UI fetches
  `GET /api/sessions/:id/commands` (history → `[]`). When the composer text
  starts with `/` and the first token has no whitespace yet, a suggestion menu
  opens above the input (`matchSlashCommands` in `commands.ts`): prefix match
  on command names (case-insensitive, includes `skill:` names), each row shows
  `/name`, the description and the source. `ArrowUp` / `ArrowDown` navigate,
  `Tab` / `Enter` complete the highlighted item to `/<name> ` (arguments
  preserved; Enter completes instead of sending), `Esc` closes the menu (then
  Enter sends), mouse hover/click selects. A space after the command or no
  match hides the menu. Prompts whose trimmed text starts with `/` are sent
  with `expandPromptTemplates: true`; other prompts are unchanged.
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
  `host.toast(text, kind?)`. Only declared slots are accepted; registration
  into an undeclared slot (or with a duplicate id) is ignored with a console
  warning.
- **Slots** (`src/plugins/registry.ts` + `src/plugins/Slot.tsx`): declared
  slots in v1 = `sidebar.actions`, `sidebar.left`, `sidebar.right` and
  `composer.status`. Contributions sort by ascending `order` (default 100)
  then `id`; snapshots are cached and exposed via `useSyncExternalStore`.
  `<PluginSlot name="..." host={...} only?={...} />` wraps each contribution in
  a React error boundary and passes `{ plugin: { name, version, title, rpc,
  events, host }, host }`; `only` narrows the slot to one contribution id
  (`selectContributions` in the registry) and is what the right-hand dock
  panel uses to show a single panel. A slot with no (matching) contributions
  renders nothing at all, so an unused slot takes no space.
  `host` is `{ selectedSession: { id, pid? } | null, openSession(agentId),
  toast(text, kind?), panel }`; `openSession` resolves `agentId` against sessions by
  `id === agentId` or `String(pid) === agentId` / `Number(agentId) === pid`.
  A miss on the cached list forces one refresh of `GET /api/sessions` and
  retries (the browser list lags behind the plugin's own view: 6 s poll,
  paused while the tab is hidden); only if the retry misses too does it toast
  `No session for agent … in this pi-web instance — the session may have no
  messages yet, or belongs to another pi-web daemon.` (error level, so it
  stays long enough to read). Sidebar card clicks go through the same path.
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
  (the composer uses Esc to interrupt) and never while a `.menu-pop` or an
  `aria-modal` dialog is open. Width is `clamp(320px, --right-panel-w, 60vw)`
  (default `--right-panel-w: 420px`); at ≤900px the panel becomes a fixed
  full-screen sheet instead of squeezing the chat column.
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
| `GET /api/sessions` (poll 6s while visible), `POST /api/sessions/new`, `POST .../stop`, `POST .../resume` (kept in `api.ts`, unused by the UI) | `src/api.ts`, `src/App.tsx`, `src/components/Header.tsx`, `NewSessionDialog.tsx` |
| `POST /api/sessions/:id/prewarm` (composer focus/keystroke) | `src/api.ts` (`prewarmSession`), `src/App.tsx` (`handleWake`), `src/components/Composer.tsx` |
| `GET /api/sessions/:id/commands` + slash menu / `expandPromptTemplates` | `src/api.ts` (`getSessionCommands`), `src/commands.ts`, `src/App.tsx`, `src/components/Composer.tsx` |
| `GET /api/sessions/:id/stream` (snapshot → events → session → ping) | `src/api.ts` (`openSessionStream`), `src/App.tsx` effect |
| `POST /api/sessions/:id/command` (`prompt`/`abort`/`set_model`/`set_thinking`/`compact`/`set_session_name`/`get_models`) | `src/api.ts`, `src/App.tsx`, `Header.tsx`, `Composer.tsx` |
| `GET /api/sessions/:id/models` (`get_models` shorthand) | `src/api.ts` (`getSessionModels`) |
| `GET /api/plugins`, `POST /api/plugins/:name/rpc/:method`, `GET /api/plugins/:name/events/:stream`, web facet dynamic import | `src/api.ts` (`listPlugins`, `callPluginRpc`), `src/plugins/runtime.tsx`, `src/plugins/Slot.tsx` |
| shared React import map (`/sdk/*.js`) + `__PI_WEB_PLATFORM__` | `index.html`, `src/main.tsx`, `src/global.d.ts`, `public/sdk/*.js`, `scripts/gen-sdk.mjs` |
| raw `entries` (docs/session-format.md, message-types.md) → render model | `src/entries.ts` |
| snapshot + events → conversation state reducer | `src/stream.ts` |
| truncation marker → full entry text on demand (cache + single flight) | `src/entries.ts` (`entryTruncation`), `src/api.ts` (`getEntryFull`), `src/fulloutput.ts`, `ToolCard.tsx`, `MessageItems.tsx` (`CustomMessage`) |
| tokens/cost/time/args/cwd/bytes formatting | `src/format.ts` |

Event flow in the reducer: `conversationFromSnapshot(snapshot)` builds initial
state → `applyEvent(state, {seq, event})` per SSE `event` frame →
`applySessionSummary(state, summary)` per SSE `session` frame. All pure and
unit-tested without React or a bundler.

## Structure

```
web/
  index.html               Vite entry + shared React import map (/sdk/*.js)
  package.json             scripts: dev / gen-sdk / build / preview / typecheck / test
  tsconfig.json            strict TS, react-jsx, bundler resolution, noEmit
  vite.config.ts           React plugin, dev proxy /api -> VITE_PI_WEB_TARGET, outDir dist
  scripts/gen-sdk.mjs      generates public/sdk/*.js from installed React exports
  public/sdk/*.js          shared React shims (react, jsx-runtime, react-dom, react-dom/client)
  src/
    global.d.ts            global __PI_WEB_PLATFORM__ type
    main.tsx               React root; installs globalThis.__PI_WEB_PLATFORM__
    App.tsx                auth, sessions polling, SSE lifecycle, actions, plugin host actions
    api.ts                 fetch wrappers, ApiError/describeError, plugin API + SSE helpers
    types.ts               WEB_PROTOCOL.md + PROTOCOL.md + render-model types
    entries.ts             pure: raw entries / messages -> ConversationItem[], usage, titles
    stream.ts              pure: snapshot + events reducer, reconcileSnapshot, models
    cache.ts               module-level LRU of per-session ConversationState
    fulloutput.ts          on-demand full tool output: bounded LRU + single-flight loader
    commands.ts            pure: slash-command matching / completion / isSlashPrompt
    layout.ts              pure: sidebar / chat column widths — bounds, clamp, drag + keyboard
                           math, `pi-web.layout` persistence, `--sidebar-w` / `--chat-w` CSS vars
    format.ts              pure: tokens/cost/bytes/duration/relative-time/args/cwd/hash/stripAnsi helpers
    styles.css             dark theme (CSS variables), command menu, responsive
    entries.test.ts        node:test — entry parsing, tool pairing, dedupe, usage, titles, truncation marker
    stream.test.ts         node:test — deltas, message_end, tools, seq filter, state, reconcileSnapshot
    api.test.ts            node:test — stream URL params (`since`/`tail`) + SSE frame wiring, `getEntryFull`
    fulloutput.test.ts     node:test — full-output cache, request de-duplication, entry text extraction
    cache.test.ts          node:test — per-session conversation LRU
    commands.test.ts       node:test — slash-command matching, completion, prompt detection
    layout.test.ts         node:test — width clamps, `pi-web.layout` parse/persist, drag + keyboard math
    format.test.ts         node:test — formatting + stripAnsi helpers
    plugins.test.ts        node:test — slot registry: declared slots, register/order/dispose/
                           unknown/duplicate, title, selectContributions (`only`),
                           resolveAgentSession (cached hit / refresh-then-retry / still missing)
    plugins/
      registry.ts          pure slot registry (declared slots, `only` filter, stable snapshots, subscribe)
      types.ts             web-facet contract types (PluginWebContext, slots, panel, events, rpc)
      runtime.tsx          plugin loading, ctx APIs, host actions, errors, slot plugin lookup
      Slot.tsx             <PluginSlot> (+ `only`) + per-contribution error boundary
      session.ts           pure agentId/pid -> session resolution
    components/
      Login.tsx            password card
      Sidebar.tsx          sidebar.actions slot (button row) + sidebar.left slot (workspace), plugin errors
      RightPanel.tsx       right-hand dock panel shell (header + close) for the sidebar.right slot
      LayoutResizer.tsx    draggable column divider (`role="separator"`): pointer + keyboard, reset on double-click
      Header.tsx           state indicator, title/source badges, Close session / Disconnect
      ChatView.tsx         conversation scroll area, auto-follow, empty/loading/offline states
      MessageItems.tsx     user/assistant/custom/compaction items, streaming message
      ToolCard.tsx         collapsible tool call card
      Markdown.tsx         marked + DOMPurify (+ link hardening)
      ImageGrid.tsx        base64 image thumbnails
      Composer.tsx         textarea, slash-command menu, vertical toolbar (attach, model, thinking, Send/Stop), image attachments
      Selectors.tsx        ModelMenu and ThinkingMenu used by the composer toolbar
      NewSessionDialog.tsx cwd dialog for POST /api/sessions/new
      Menu.tsx             minimal dropdown used by the model/thinking selectors
      Toasts.tsx           error/info toasts
      Icons.tsx            small inline SVG icons
  dist/                    build output (npm run build) — served by the daemon
```

Dependencies: `react`, `react-dom` (UI), `marked` (Markdown), `dompurify`
(sanitizing rendered Markdown). Dev: `vite`, `@vitejs/plugin-react`,
`typescript`, `@types/react`, `@types/react-dom`, `@types/node`.
`package-lock.json` is checked in.

## Tests

```bash
npm test                                    # node --test src/*.test.ts
node --test src/entries.test.ts src/stream.test.ts src/fulloutput.test.ts src/cache.test.ts src/api.test.ts src/format.test.ts src/commands.test.ts src/plugins.test.ts src/keymap.test.ts src/drafts.test.ts src/layout.test.ts
npm run typecheck
npm run build
```

The `*.test.ts` files import only pure `.ts` modules (no JSX, no React,
no DOM) and run directly under Node 26's native TypeScript type stripping and
under `tsc --noEmit` (`allowImportingTsExtensions`, `erasableSyntaxOnly`).
Coverage includes deltas, `message_end` reconciliation, `reconcileSnapshot`,
tool lifecycle, seq filtering, state + compaction updates, the conversation
cache LRU, `stripAnsi`, slash-command
matching/completion, the truncation marker + on-demand full output
(cache, request de-duplication, text extraction, tool and
`bashExecution`/custom items), local-echo ordering on a busy session
(steer: assistant before the user message), composer keybinding parsing /
TUI-config mapping / override persistence, the per-session draft store
(isolation, reload rehydration, capacity + length caps, storage failures),
the layout width bounds / `pi-web.layout` round-trip / drag + keyboard math and
the plugin slot registry
(declared slots/register/order/dispose/undeclared slot/duplicate id/stable
snapshots/title/`selectContributions` for the `only` filter).

## Known limitations / notes

- **Image attachments** are supported in the composer (up to 4 images, ≤5MB
  each, base64) and rendered in messages/tool results; there is no paste-into-
  composer handler or drag-and-drop yet.
- **No session deletion / tree / fork** actions in the UI (the protocol's
  `DELETE /api/sessions/:id` is optional v1; `/tree` and `/fork` are
  non-goals in PROTOCOL.md). `/compact [instructions]` works via the composer
  slash command; there is no dedicated compact button.
- **History model picker**: `get_models` on a history session returns `[]`
  (read-only, no resume), so the composer's model menu is empty until the
  session has been woken (prompt / set_thinking / prewarm). Thinking level
  still changes directly (auto-resume).
- **No `ctx.ui` bridging**: extension dialogs and TUI surfaces (widgets,
  notices, header/footer, window title, editor text injection) are not shown in
  the web UI; they remain terminal-only. The one mirrored surface is the
  statusline: the pi-statusline plugin renders the footer as the
  `composer.status` slot from its own published snapshot (see
  `../../pi-statusline/pi-web/README.md`), falling back to the composer hint.
- **Theme**: dark only (`color-scheme: dark`), system fonts, CSS variables.
- **Plugins**: `sidebar.actions`, `sidebar.left`, `sidebar.right` and
  `composer.status` are rendered in v1 (the other slot names are reserved:
  `statusbar`, `composer.actions`, `main`, `message.renderer`, `tool.renderer`,
  `settings.section`). The right-hand dock panel has a fixed default width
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
  kept prefix and loads its full text through the same path, and a live
  `message_end` frame is not capped (the next snapshot/page carries the capped
  entry, whose marker survives the merge).
- **Session `title`** in the snapshot is used as-is; `deriveTitle(entries,
  fallback)` in `entries.ts` is available if the daemon ever sends an empty
  title and the UI needs a client-side fallback.
- **Usage totals** in the conversation state are computed from assistant messages (plus
  `usage`/`compaction`/`branch_summary` entries and tool-result usage in
  snapshots); live updates add each new assistant `message_end` once.
- **Reconnect**: EventSource auto-reconnect relies on the daemon sending a
  fresh `snapshot` first on every connect (per WEB_PROTOCOL.md). If the
  selected session disappears, selection is cleared after two consecutive
  polls (a 15s grace period protects freshly created sessions).

### Notes for the daemon implementer

- SSE frames expected: `event: snapshot` (SessionSnapshot JSON), `event: event`
  (`{seq, event}` with PROTOCOL.md event shapes; `seq > snapshot.seq`),
  `event: session` (SessionSummary) and `event: ping` (`{}`).
- `snapshot.id` must equal the session id; `snapshot.models` may be `[]` (the
  UI then calls `GET /api/sessions/:id/models` when `source !== "history"`).
- Command responses: HTTP 200 `{ok:true, data?}` / `{ok:false, error}`, or any
  4xx/5xx JSON `{ok:false, error, message?}` — both are surfaced as toasts with
  friendly hints for `not_live`, `already_live`, `busy`, `timeout`,
  `not_found`, `no_auth`, etc.
- The composer sends `images: [{mimeType, data}]` (base64, no data-URL prefix)
  and `deliverAs: "steer"` only for Enter while busy, and
  `expandPromptTemplates: true` only when the trimmed prompt starts with `/`.
- `GET /api/sessions/:id/commands` must return `{ commands: [{ name,
  description?, source }] }` (names without leading `/`; `[]` for history).
  The UI re-fetches it when the session source changes, so it relies on an
  `event: session` summary (or fresh snapshot) when a history session becomes
  `daemon`/`live` (and when it auto-stops back to `history`).
- `POST /api/sessions/:id/prewarm` is called on first composer focus/keystroke
  for history sessions (bodyless; 202/200 both fine, errors ignored).
- Prompt / `set_model` / `set_thinking` on a `history` session are expected to
  auto-resume server-side; the UI now sends them directly with no prior
  `/resume` call and keeps the SSE stream on the same session id (the daemon
  should push the new snapshot/events on the open stream).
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
