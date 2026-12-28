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
- **Sidebar**: sessions from `GET /api/sessions` (polled every 2s + refreshed
  after actions), grouped by `project` (collapsible group headers), client-side
  filter, and per-row status dot (`busy` pulsing / `idle` green / `offline`
  grey), source badge (`CLI live` / `daemon` / `history`) and relative
  `updatedAt`. **New session** opens a small dialog (optional cwd) →
  `POST /api/sessions/new`.
- **Panels** (below sessions): `GET /api/panels`; one
  `EventSource("/api/panels/:id/stream")` per panel. `frame.rows[].text` is
  rendered verbatim in monospace (`white-space: pre`, no HTML injection);
  `row.animating` pulses; rows whose `agentId` matches the selected session
  (by `id` or `String(pid)`) are highlighted. Clicks use `frame.hits`:
  `toggle` → `POST /api/panels/:id/action {t:"toggle",agentId}`; `jump` →
  select the session with `id === agentId` or `pid === Number(agentId)`
  (toast if no session matches). Width changes are debounced
  (250ms, `ResizeObserver`) and reported as
  `POST /api/panels/:id/action {t:"resize",width}` with
  `width ≈ container px / 8` columns. Shows a `No panels` placeholder.
- **Header**: title, short cwd, source badge (`CLI live` / `daemon` /
  `history`), state badge, connection state (`connecting…` / `reconnecting…`),
  model picker (`snapshot.models`, filled via
  `GET /api/sessions/:id/models` when the snapshot list is empty; `set_model`),
  thinking picker (`off`…`max`; `set_thinking`), context usage
  (`tokens/window (%)`), session usage (`tokens · cost`), **Stop** while busy
  (`abort`), **Stop daemon** when `source === "daemon"`
  (`POST /api/sessions/:id/stop`). There is **no Resume button**: history
  sessions are woken transparently by the first command (see below), and the
  model/thinking selectors stay enabled for them.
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
- **Live streaming**: `EventSource("/api/sessions/:id/stream")` per selected
  session; the stream is closed when switching sessions. `snapshot` resets
  state from scratch (also on auto-reconnect); `event` envelopes with
  `seq <= snapshot.seq` are ignored; `session` updates the summary/state
  (offline clears streaming + pending prompts); `ping` is a no-op.
  `message_delta` accumulates text/thinking per `contentIndex`/`messageTs`
  (seeded from `snapshot.streaming` if present); `message_end` replaces the
  streaming draft (matching/newer assistant timestamp) and reconciles with
  entries by message id (role + timestamp + content hash), attaches
  `toolResult`s to tool cards and appends new live messages; `tool_start` /
  `tool_update` / `tool_end` drive the in-flight tool card; `state` updates
  header fields and clears streaming on idle; `ui_prompt` /
  `ui_prompt_settled` manage the dialog queue; `status` / `widget` / `header`
  / `footer` / `window_title` update `conv.ui`; `notice` / `editor_text`
  advance the watermark in the reducer (their UI side effects are applied by
  `App.tsx` from the same envelope, with the same `seq > snapshot.seq` guard).
- **Composer**: auto-resizing textarea; Enter sends, Shift+Enter newline
  (Enter while busy steers). Idle: **Send** (`prompt` without `deliverAs`).
  Busy: explicit **Steer** (`deliverAs:"steer"`), **Follow up**
  (`deliverAs:"followUp"`) and **Stop** (`abort`). Optional image attachments
  (paperclip, up to 4 images ≤5MB each, base64 + mimeType in `images`).
  Command errors surface as toasts. Sending is disabled while the request is
  in flight; messages are echoed from events/snapshot (no optimistic bubble).
  While the request is in flight the button shows a spinner with
  `Waking…` (history session) or `Sending…`; the draft is only cleared once
  the command succeeded (failures keep it and show a toast).
- **History sessions / auto-resume (P1)**: no Resume click. For
  `source === "history"` the composer stays enabled, the source badge shows
  `history` and the hint under the composer reads `History session · sending a
  message wakes it automatically`. The first composer focus or keystroke calls
  `POST /api/sessions/:id/prewarm` once per selection (fire-and-forget, errors
  swallowed; selecting a session alone never spawns a child). Sending calls
  `promptSession` directly — the daemon transparently resumes the session
  before executing (`set_model` / `set_thinking` work the same way). When the
  daemon emits a snapshot/`session` summary with `source: "daemon"`, the badge,
  `Stop daemon` button, model list and slash commands update on the same SSE
  stream. The prominent Resume banners/notes in header/chat/composer are gone.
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
- **Plugin UI surfaces (P1)** (`components/PluginSurfaces.tsx`):
  - `ui.header` lines: plain-text `<pre>` strip above the chat, hidden when
    null/empty; `ui.footer`: below the composer, above the status bar.
  - `ui.widgets`: `aboveEditor` widgets above the composer, `belowEditor`
    widgets below it; each a bordered `<pre>` block, key hidden, empty lines
    skipped; ANSI stripped.
  - `ui.statuses`: bottom status bar (`key: text` entries in object insertion
    order, spacing between them, ellipsis/wrap on narrow screens), hidden
    when empty.
  - `notice` events: transient stack floating above the composer (max 5).
    `info` auto-dismisses after 10 s; `warning` / `error` stay until the X
    button is clicked. Identical consecutive `(level, message)` within 4 s are
    deduped. `aria-live="polite"`, errors get `role="alert"`; separate from
    error toasts.
  - `window_title` (`ui.windowTitle`): when the selected session has a
    non-null title → `document.title = windowTitle`; otherwise
    `"<session title> · pi-web"`, else `pi-web`. Reset on session switch /
    logout.
  - `editor_text` events: injected into the composer draft through
    `App` state `editorInject {seq, text, mode}`; the Composer applies new seqs
    only (`set` replaces, `append` appends at the end, caret moved to the end)
    and never touches the draft while no event arrives.
  - All surface lines pass through `stripAnsi` (CSI/OSC/two-byte escapes) and
    are rendered as plain text (no HTML).
- **UI dialogs**: `pendingUiPrompts` from the snapshot or `ui_prompt` events
  open a modal one at a time (`+N waiting` for queued prompts):
  - `confirm`: **Confirm** → `{answered:true, confirmed:true}`; **Cancel** →
    `{answered:true, confirmed:false}`.
  - `select`: clicking an option → `{answered:true, value}`.
  - `input` / `editor`: submit → `{answered:true, value}` (editor also
    Ctrl/Cmd+Enter).
  - Close button / `Esc` → `{answered:false, cancelled:true}`.
  All go through `POST /api/sessions/:id/command {command:"ui_prompt_result",
  requestId, outcome}`; the dialog closes on success (optimistically) and on
  `ui_prompt_settled`. `not_found` (already settled by terminal/timeout) is
  treated as closed.

## Mapping to `WEB_PROTOCOL.md`

| Protocol piece | Where |
|---|---|
| cookie auth: `GET /api/auth/status`, `POST /api/auth`, `POST /api/logout`, 401 handling | `src/api.ts`, `src/components/Login.tsx`, `src/App.tsx` |
| `SessionSummary` / `SessionSnapshot` / `UiSurfaces` / `UiPromptRequest` / `UiCommand` / events / `PanelFrame` types | `src/types.ts` |
| `GET /api/sessions` (poll 2s), `POST /api/sessions/new`, `POST .../stop`, `POST .../resume` (kept in `api.ts`, unused by the UI) | `src/api.ts`, `src/App.tsx`, `src/components/Header.tsx`, `NewSessionDialog.tsx` |
| `POST /api/sessions/:id/prewarm` (composer focus/keystroke) | `src/api.ts` (`prewarmSession`), `src/App.tsx` (`handleWake`), `src/components/Composer.tsx` |
| `GET /api/sessions/:id/commands` + slash menu / `expandPromptTemplates` | `src/api.ts` (`getSessionCommands`), `src/commands.ts`, `src/App.tsx`, `src/components/Composer.tsx` |
| `UiSurfaces` (`header` / `footer` / `widgets` / `statuses`) + `notice` + `window_title` + `editor_text` | `src/stream.ts`, `src/format.ts` (`stripAnsi`), `src/components/PluginSurfaces.tsx`, `src/App.tsx`, `src/components/Composer.tsx` |
| `GET /api/sessions/:id/stream` (snapshot → events → session → ping) | `src/api.ts` (`openSessionStream`), `src/App.tsx` effect |
| `POST /api/sessions/:id/command` (`prompt`/`abort`/`set_model`/`set_thinking`/`ui_prompt_result`/`get_models`) | `src/api.ts`, `src/App.tsx`, `Header.tsx`, `Composer.tsx`, `PromptDialog.tsx` |
| `GET /api/sessions/:id/models` (`get_models` shorthand) | `src/api.ts` (`getSessionModels`) |
| `GET /api/panels`, `GET /api/panels/:id/stream`, `POST /api/panels/:id/action` | `src/api.ts` (`listPanels`, `openPanelStream`, `sendPanelAction`), `src/components/PanelHost.tsx` |
| raw `entries` (docs/session-format.md, message-types.md) → render model | `src/entries.ts` |
| snapshot + events → conversation state reducer | `src/stream.ts` |
| tokens/cost/time/args/cwd formatting | `src/format.ts` |

Event flow in the reducer: `conversationFromSnapshot(snapshot)` builds initial
state → `applyEvent(state, {seq, event})` per SSE `event` frame →
`applySessionSummary(state, summary)` per SSE `session` frame. All pure and
unit-tested without React or a bundler.

## Structure

```
web/
  index.html               Vite entry
  package.json             scripts: dev / build / preview / typecheck / test
  tsconfig.json            strict TS, react-jsx, bundler resolution, noEmit
  vite.config.ts           React plugin, dev proxy /api -> VITE_PI_WEB_TARGET, outDir dist
  src/
    main.tsx               React root
    App.tsx                auth, sessions polling, SSE lifecycle, actions, shell
    api.ts                 fetch wrappers, ApiError/describeError, SSE helpers
    types.ts               WEB_PROTOCOL.md + PROTOCOL.md + render-model types
    entries.ts             pure: raw entries / messages -> ConversationItem[], usage, titles
    stream.ts              pure: snapshot + events reducer, prompt queue, models, UiSurfaces, applyEditorText
    commands.ts            pure: slash-command matching / completion / isSlashPrompt
    format.ts              pure: tokens/cost/duration/relative-time/args/cwd/hash/stripAnsi helpers
    styles.css             dark theme (CSS variables), surfaces/notices/command menu, responsive
    entries.test.ts        node:test — entry parsing, tool pairing, dedupe, usage, titles
    stream.test.ts         node:test — deltas, message_end, tools, seq filter, state, prompts, surfaces
    commands.test.ts       node:test — slash-command matching, completion, prompt detection
    format.test.ts         node:test — formatting + stripAnsi helpers
    components/
      Login.tsx            password card
      Sidebar.tsx          brand, new session, filter, grouped session list, PanelHost
      PanelHost.tsx        pi-panel section: SSE frames, hit mapping, resize reporting
      Header.tsx           title/badges/model + thinking menus/usage/Stop/Stop daemon
      ChatView.tsx         conversation scroll area, auto-follow, empty/loading/offline states
      MessageItems.tsx     user/assistant/custom/compaction items, streaming message
      ToolCard.tsx         collapsible tool call card
      Markdown.tsx         marked + DOMPurify (+ link hardening)
      ImageGrid.tsx        base64 image thumbnails
      Composer.tsx         textarea, slash-command menu, Steer/Follow up/Send/Stop, image attachments
      PluginSurfaces.tsx   ui.header/widgets/footer/statuses + transient notice stack
      PromptDialog.tsx     confirm/select/input/editor modal
      NewSessionDialog.tsx cwd dialog for POST /api/sessions/new
      Menu.tsx             minimal dropdown used by header chips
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
node --test src/entries.test.ts src/stream.test.ts src/format.test.ts src/commands.test.ts
npm run typecheck
npm run build
```

The four `*.test.ts` files import only pure `.ts` modules (no JSX, no React,
no DOM) and run directly under Node 26's native TypeScript type stripping and
under `tsc --noEmit` (`allowImportingTsExtensions`, `erasableSyntaxOnly`).
Coverage includes P1 surfaces: `snapshot.ui` defaults/normalization, status
order/clear, widget upsert/clear/placement, header/footer/windowTitle,
`notice`/`editor_text` seq handling, `applyEditorText`, `stripAnsi` and slash
matching/completion.

## Known limitations / notes

- **Image attachments** are supported in the composer (up to 4 images, ≤5MB
  each, base64) and rendered in messages/tool results; there is no paste-into-
  composer handler or drag-and-drop yet.
- **No session deletion / tree / fork / compact** actions in the UI (the
  protocol's `DELETE /api/sessions/:id` is optional v1; `/tree` and `/fork` are
  non-goals in PROTOCOL.md; `compact` has no button yet).
- **History model picker**: `get_models` on a history session returns `[]`
  (read-only, no resume), so the model menu is empty until the session has
  been woken (prompt / set_thinking / prewarm). Thinking level still changes
  directly (auto-resume).
- **Surfaces are plain text**: header/footer/widget lines and notice messages
  are shown as monospace `<pre>` text with ANSI stripped (component factories
  are rendered by the extension at 100 columns); there is no interactive
  widget support. `notice` state is transient (not part of snapshots), and
  `applySessionSummary` clears `conv.ui` when a session becomes `offline`.
- **Dialogs**: full-screen `ctx.ui.custom` components are not bridged by the
  extension (v1 non-goal). The expiry text in the dialog is static, not a live
  countdown; the actual timeout is enforced by the pi side.
- **Theme**: dark only (`color-scheme: dark`), system fonts, CSS variables.
- **Panels**: rendered as plain text (`color:false`) exactly as the daemon
  forwards `frame.rows[].text`; no HTML is injected. `animating: true` frames
  are re-rendered as they arrive (no local animation loop). Panel descriptors
  are re-polled every 5s to pick up new/removed panels.
- **Streaming Markdown** re-renders the whole partial message on each delta
  (memoized per text, fine for typical response sizes).
- **Session `title`** in the snapshot is used as-is; `deriveTitle(entries,
  fallback)` in `entries.ts` is available if the daemon ever sends an empty
  title and the UI needs a client-side fallback.
- **Usage totals** in the header are computed from assistant messages (plus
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
- `ui_prompt` events must include `requestId` (snapshot `pendingUiPrompts`
  are normalized too; missing `timeoutMs` defaults to 300000).
- The composer sends `images: [{mimeType, data}]` (base64, no data-URL prefix)
  and `deliverAs` only for Steer (`steer`) / Follow up (`followUp`), and
  `expandPromptTemplates: true` only when the trimmed prompt starts with `/`.
- P1 surfaces: `snapshot.ui` is optional — when absent/malformed the UI uses
  empty defaults (`{statuses:{},widgets:[],header:null,footer:null,windowTitle:null}`).
  Surface events `status` / `widget` / `header` / `footer` / `window_title` are
  applied by the reducer (with `seq > snapshot.seq`), `notice` (`level`,
  `message`) and `editor_text` (`text`, `mode: "set"|"append"`) are applied by
  `App.tsx` under the same seq guard. `notice`/`editor_text` are not in
  snapshots, so they must be emitted as events.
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
- Panel `resize` widths are computed as `round(container px / 8)` clamped to
  16–240 columns; the UI sends one on mount/expand/width change. `frame.hits`
  rows are matched by index into `frame.rows`.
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
