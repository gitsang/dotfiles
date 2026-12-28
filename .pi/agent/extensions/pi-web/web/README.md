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
- **Header**: title, short cwd, source badge, state badge, connection state
  (`connecting…` / `reconnecting…`), model picker (`snapshot.models`, filled
  via `GET /api/sessions/:id/models` when the snapshot list is empty;
  `set_model`), thinking picker (`off`…`max`; `set_thinking`), context usage
  (`tokens/window (%)`), session usage (`tokens · cost`), **Stop** while busy
  (`abort`), **Resume in web** when `state === "offline"`
  (`POST /api/sessions/:id/resume` then a fresh stream), **Stop daemon** when
  `source === "daemon"` (`POST /api/sessions/:id/stop`).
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
  `ui_prompt_settled` manage the dialog queue.
- **Composer**: auto-resizing textarea; Enter sends, Shift+Enter newline
  (Enter while busy steers). Idle: **Send** (`prompt` without `deliverAs`).
  Busy: explicit **Steer** (`deliverAs:"steer"`), **Follow up**
  (`deliverAs:"followUp"`) and **Stop** (`abort`). Offline: disabled input
  with an inline **Resume in web** hint. Optional image attachments
  (paperclip, up to 4 images ≤5MB each, base64 + mimeType in `images`).
  Command errors surface as toasts. Sending is disabled while the request is
  in flight; messages are echoed from events/snapshot (no optimistic bubble).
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
| `SessionSummary` / `SessionSnapshot` / `UiPromptRequest` / events / `PanelFrame` types | `src/types.ts` |
| `GET /api/sessions` (poll 2s), `POST /api/sessions/new`, `POST .../resume`, `POST .../stop` | `src/api.ts`, `src/App.tsx`, `src/components/Header.tsx`, `NewSessionDialog.tsx` |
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
    stream.ts              pure: snapshot + events reducer, prompt queue, models
    format.ts              pure: tokens/cost/duration/relative-time/args/cwd/hash helpers
    styles.css             dark theme (CSS variables), responsive sidebar drawer
    entries.test.ts        node:test — entry parsing, tool pairing, dedupe, usage, titles
    stream.test.ts         node:test — deltas, message_end, tools, seq filter, state, prompts
    format.test.ts         node:test — formatting helpers
    components/
      Login.tsx            password card
      Sidebar.tsx          brand, new session, filter, grouped session list, PanelHost
      PanelHost.tsx        pi-panel section: SSE frames, hit mapping, resize reporting
      Header.tsx           title/badges/model + thinking menus/usage/Stop/Resume/Stop daemon
      ChatView.tsx         conversation scroll area, auto-follow, empty/loading/offline states
      MessageItems.tsx     user/assistant/custom/compaction items, streaming message
      ToolCard.tsx         collapsible tool call card
      Markdown.tsx         marked + DOMPurify (+ link hardening)
      ImageGrid.tsx        base64 image thumbnails
      Composer.tsx         textarea, Steer/Follow up/Send/Stop, image attachments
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
node --test src/entries.test.ts src/stream.test.ts src/format.test.ts
npm run typecheck
npm run build
```

The three `*.test.ts` files import only pure `.ts` modules (no JSX, no React,
no DOM) and run directly under Node 26's native TypeScript type stripping and
under `tsc --noEmit` (`allowImportingTsExtensions`, `erasableSyntaxOnly`).

## Known limitations / notes

- **Image attachments** are supported in the composer (up to 4 images, ≤5MB
  each, base64) and rendered in messages/tool results; there is no paste-into-
  composer handler or drag-and-drop yet.
- **No session deletion / tree / fork / compact** actions in the UI (the
  protocol's `DELETE /api/sessions/:id` is optional v1; `/tree` and `/fork` are
  non-goals in PROTOCOL.md; `compact` has no button yet).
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
  and `deliverAs` only for Steer (`steer`) / Follow up (`followUp`).
- Panel `resize` widths are computed as `round(container px / 8)` clamped to
  16–240 columns; the UI sends one on mount/expand/width change. `frame.hits`
  rows are matched by index into `frame.rows`.
- The UI renders `toolResult` cards from the assistant's `toolCall` blocks in
  entries and pairs results by `toolCallId`; live `tool_start` arriving before
  the assistant `message_end` is also handled (the card is moved after the
  assistant message when it lands).
