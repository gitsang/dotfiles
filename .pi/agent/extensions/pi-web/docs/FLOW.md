# pi-web client lifecycle & mobile flow

How a browser (phone or desktop) boots the pi-web frontend, stays in sync with
the daemon, and behaves on a flaky mobile link. **Everything here is derived
from the current code** — file/function names, routes, SSE event names and every
time constant match the implementation:

- frontend: `web/src/{App.tsx,stream.ts,api.ts,lifecycle.ts,viewport.ts,summaryCache.ts,cache.ts,entries.ts,sessionTree.ts,theme.ts,settings.ts}`
  and the render layer `web/src/components/{kit,ui}/*` + `web/src/styles.css`
  (Tailwind v4 + shadcn/ui, see §13)
- daemon: `server/src/{http.ts,sessions.ts,entries.ts,wire.ts,compress.ts}`
- wire contract: [`../WEB_PROTOCOL.md`](../WEB_PROTOCOL.md)

Superseded/short notes also live in [`../web/README.md`](../web/README.md)
("Mobile & client lifecycle" section).

---

## 1. Cold start → first message on screen

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser (App.tsx)
    participant L as localStorage / sessionStorage
    participant D as pi-web daemon (http.ts)
    participant R as SessionRegistry (sessions.ts)
    participant E as pi CLI + extension

    B->>D: GET / (static web/dist/index.html, SPA fallback)
    Note over B: main.tsx sets globalThis.__PI_WEB_PLATFORM__<br/>createRoot(rootEl).render(App)
    B->>L: read pi-web.selectedSession, pi-web.layout, pi-web.keymap
    B->>B: readSummaryCache(sessionStorage 'pi-web.lastSummary')
    Note over B: layout effect writes --sidebar-w / --chat-w on :root
    B->>B: viewport effect (--app-h, html.keyboard-open)
    B->>D: GET /api/auth/status (auth:false)
    alt authenticated
        D-->>B: { authenticated:true, passwordRequired }
        Note over B: phase = "ready"
    else not authenticated
        D-->>B: { authenticated:false }
        Note over B: phase = "login" → Login card → POST /api/auth
    end
    par sessions poll effect (phase="ready")
        B->>D: GET /api/sessions  (forced, force=true)
        D->>R: listSessions() — in-memory live + starting summaries, no disk I/O
        R-->>D: SessionSummary[]
        D-->>B: { sessions:[…] }
        B->>B: setSessions, setSessionsLoaded(true)
    and keybindings
        B->>D: GET /api/keybindings
        D-->>B: { exists, actions }  (keybindings.json)
        B->>B: resolveKeymap(tui, overrides)
    and plugins
        B->>D: GET /api/plugins
        D-->>B: PluginInfo[]  → import(web) → activate(ctx)
    end
    B->>B: selectedId from localStorage → selectedSummary = sessions.find(id) ?? cachedSummary(until sessionsLoaded)
    B->>L: conversationCache.get(selectedId)  (in-memory LRU, 6 entries)
    B->>D: GET /api/sessions/:id/stream?since=cachedSeq
    D->>R: streamBootstrap(id, { tail, since })
    alt since covered by the resume ring (no barrier)
        R-->>D: { mode:"resume", session, seq, events[] }
        D-->>B: event:session → event:resume → event:event × count
    else snapshot path (first visit, ring overflow, barrier, no since)
        R-->>D: { mode:"snapshot", session, snapshot }
        D-->>B: event:snapshot → event:session
    end
    Note over D,B: then ping heartbeats every 15 s (DEFAULT_HEARTBEAT_MS)
    B->>B: onSnapshot → reconcileSnapshot(prev, snapshot) → setConn("open")
    B->>D: GET /api/sessions/:id/commands  (on selection, live only)
    B->>D: GET /api/sessions/:id/models    (ensureModels: snapshot.models empty → 5 s grace dedupe)
    D->>E: get_models command (cached in the record once known)
    Note over B: render: Header + ChatView (turns) + Composer + plugin slots
```

Notes:

- `GET /api/sessions` returns **in-memory** data only (`listSessions()` maps
  live records + `starting` launch placeholders and sorts them); no files are
  read or stat'ed per poll.
- `readSummaryCache` (`pi-web.lastSummary`, `sessionStorage`) only supplies the
  header title/cwd **until** the first session list answers (`sessionsLoaded`);
  it never overrides live state.
- The stream URL always carries `?since=<cached seq>` when a cached conversation
  exists (see `openSessionStream`), so a reload resumes instead of re-downloading
  history.
- Non-streaming responses are gzip-compressed when negotiated
  (`server/src/compress.ts`, `GZIP_MIN_BYTES = 1024`, `GZIP_MAX_BYTES = 8 MiB`);
  SSE is never compressed.

---

## 2. Live stream: which frame does what

```mermaid
flowchart TD
    A["EventSource /api/sessions/:id/stream"] --> B{"frame"}
    B -->|snapshot| C["onSnapshot: invalidateOlderPage,<br/>reconcileSnapshot(prev, snapshot),<br/>setConn open, models empty → ensureModels"]
    B -->|resume| D["onResume: setConn open"]
    B -->|session| E["onSession: applySessionSummary(conv)<br/>+ patch sessions list entry"]
    B -->|handoff| F["onHandoff: refreshSessions + selectSession(newId)"]
    B -->|event| G["applyEvent(conv, envelope)"]
    B -->|ping| H["heartbeat only, ignored"]
    B -->|onerror| I["setConn reconnecting;<br/>EventSource auto-retries the same URL"]
    G --> J{"event.type"}
    J -->|message_delta| K["applyDelta: append to streaming.segments<br/>by contentIndex, kind text/thinking"]
    J -->|message_end| L["applyMessageEndEvent: messageToItems(message, entryTruncation(event)),<br/>pending echo replaced in place / upsert,<br/>capped text → ToolItem/CustomItem.truncated,<br/>assistant → clear streaming"]
    J -->|tool_start| M["applyToolStart: ToolItem running,<br/>inserted before pending echoes"]
    J -->|tool_update| N["applyToolUpdate: partial truncated to 4000 chars"]
    J -->|tool_end| O["applyToolEnd: status ok/error + durationMs"]
    J -->|state| P["applyStateEvent: state, compaction, model, thinkingLevel,<br/>contextUsage, title, sessionFile; idle clears streaming"]
    J -->|queue| R["applyQueueEvent: queue = normalizeQueue(event)<br/>(WHOLE queue) → Composer queue strip"]
    J -->|any unknown type| Q["ignored, seq advances"]
```

`applyEvent` drops frames with `seq <= state.seq` (already in the snapshot).
Snapshot vs replay are therefore idempotent and safe to re-apply after a
reconnect.

---

## 3. SSE disconnect & reconnect (resume barrier + ring)

```mermaid
flowchart TD
    A["EventSource error"] --> B["conn = reconnecting<br/>Header badge: reconnecting… or offline"]
    B --> C{"browser auto-retry<br/>same URL, same since= / Last-Event-ID"}
    C --> D["daemon: handleSessionStream"]
    D --> E["since = ?since= or Last-Event-ID header"]
    E --> F{"registry.resumeEvents(id, since)"}
    F -->|"live AND since ≤ currentSeq<br/>AND ring head == since+1<br/>AND ring tail == currentSeq<br/>AND no barrier ≥ since"| G["mode resume:<br/>session + resume + event × count"]
    F -->|"otherwise: not live, ring overflow,<br/>gap, structural barrier, since ahead"| H["mode snapshot:<br/>snapshot tail=10, ≤ 1 MiB, 32 KiB text cap<br/>+ session"]
    G --> I["onResume: conn = open, replay applied<br/>frames with seq ≤ state.seq ignored"]
    H --> J["onSnapshot: reconcileSnapshot<br/>keeps older loaded pages when the tail overlaps"]
    K["structural refresh:<br/>hello / tree / compact / request snapshot"] --> L["noteStructureRefresh:<br/>drop ring + barrier = currentSeq"]
    L --> F
    M["extension disconnect"] --> N["dropResumeBuffer"]
    N --> F
```

Ring bounds: `STREAM_RESUME_MAX_EVENTS = 200`, `STREAM_RESUME_MAX_BYTES = 4 MiB`
(`wire.ts`). Barrier: a structural snapshot that does not advance `seq`
(compaction / tree switch / hello) drops the ring and records
`resumeBarriers[id] = currentSeq`, so a client whose watermark is at or below it
must take a fresh snapshot instead of replaying.

Client-side forced reconnects (`App.tsx`, `streamEpoch`):

| trigger | action |
|---|---|
| `visibilitychange` → visible after ≥ `VISIBILITY_RECONNECT_MS` (20 s) hidden | forced `GET /api/sessions` + reopen stream (`since` = cached seq) |
| `online` | `setOnline(true)` + forced list refresh + reopen stream |
| `offline` | `setOnline(false)` → Header shows `offline` (no toast) |
| `pageshow` with `event.persisted` (bfcache restore) | forced list refresh + reopen stream |
| `focus` / `visibilitychange` → visible (short trip) | forced list refresh only |

Reopening uses `conversationCache.get(selectedId).seq` as `since`, so a healthy
daemon answers `resume` and only the missed frames are sent; a session whose
ring no longer covers it gets a snapshot, which `reconcileSnapshot` merges.

---

## 4. Session list polling & visibility

```mermaid
flowchart TD
    A["interval tick: SESSION_POLL_MS = 6000 ms"] --> B{"force?"}
    B -->|no| C{"visibilityState === visible"}
    C -->|hidden| Z["skip — no request"]
    C -->|visible| D["intervalMs = sessionPollIntervalMs({ streamOpen: conn === 'open' })<br/>→ 20000 while open, else 6000"]
    D --> E{"shouldSkipPoll(now - lastPollAt &lt; intervalMs)"}
    E -->|yes| Z
    E -->|no| F["lastPollAt = now → GET /api/sessions"]
    B -->|"yes: mount, focus, visibilitychange, online, pageshow.persisted"| F
    F --> G{"list contains selectedId"}
    G -->|yes| H["missing = 0"]
    G -->|no| I{"recent selection &lt; RECENT_SELECTION_GRACE_MS (15000)"}
    I -->|yes| H
    I -->|no| J["missing += 1; at missing ≥ 2:<br/>conversationCache.delete, draftStore.remove,<br/>clear selection + conv + conn idle"]
```

- While the selected session's stream is open, the poll runs at most every
  20 s (`STREAM_OPEN_POLL_MS`); the SSE `session` frames already keep the list,
  title and state current.
- `starting` placeholders make `conn = "connecting"`, so the faster 6 s cadence
  stays in effect until the launched CLI connects.

---

## 5. Session switch

```mermaid
flowchart TD
    A["user picks a session id in the sidebar slot"] --> B["selectSession(id)"]
    B --> C["setSidebarOpen(false) — drawer closes on mobile"]
    C --> D{"selectedRef.current === id"}
    D -->|yes| Z["no-op"]
    D -->|no| E["setConv(conversationCache.get(id))<br/>setConn('connecting')<br/>setSelectedId(id)"]
    E --> F["cleanup old stream effect: source.close()"]
    F --> G["invalidateOlderPage: token++, clear loading/error"]
    G --> H["new stream effect: dropPendingLocalMessages(cached)<br/>openSessionStream(since = cached.seq)"]
    H --> I["commands: GET /api/sessions/:id/commands<br/>models: ensureModels when live and empty"]
    I --> J["ChatView: sessionChanged → stick to bottom,<br/>recompute turns + turn nav"]
```

A cached conversation renders in the same frame (no blank pane, no spinner);
only an uncached session shows "Loading session…" until its `snapshot` frame.

---

## 6. Older pages, 方案 A truncation, full entry

```mermaid
flowchart TD
    A["snapshot: entriesTruncated=true, entriesBefore=cursor"] --> B["hasMoreOlder / olderCursor in ConversationState"]
    B --> C{"trigger"}
    C -->|scrollTop ≤ 100| D["handleLoadOlder()"]
    C -->|"scrollHeight ≤ clientHeight + 100<br/>and hasMoreOlder"| D
    C -->|"click 'Load older messages'"| D
    D --> E["GET /api/sessions/:id/entries?before=cursor<br/>page size 80 (max 200), 1 MiB budget"]
    E --> F{"response"}
    F -->|ok| G["applyOlderPage: prependOlderItems merges by id,<br/>advance olderCursor / hasMoreOlder,<br/>ChatView restores the scroll anchor"]
    F -->|409 cursor_stale| H["olderStale = true → error banner + Retry"]
    H --> I["retry: GET /api/sessions/:id → conversationFromSnapshot<br/>only when snapshot.seq ≥ prev.seq"]
    F -->|401| J["unauthorized handler → login"]
    F -->|other| K["olderError banner + Retry"]
```

方案 A (server, `entries.ts`): any text field above `MAX_ENTRY_TEXT_BYTES`
(32 KiB) is cut and the entry gets
`truncated:true, originalBytes, keptBytes, entryRef`. The client renders a
"output truncated — N total, M kept" hint with **Click to load full output**,
which calls `GET /api/sessions/:id/entries/:entryRef/full`
(`MAX_ENTRY_FULL_BYTES = 16 MiB`, else `413 entry_too_large`;
`404 entry_not_found` when the ref left the active branch) through
`loadFullToolOutput` (single flight + `FULL_OUTPUT_CACHE_MAX_ENTRIES = 16`).
Snapshots and entries pages share the same 1 MiB budget
(`DEFAULT_ENTRY_RESPONSE_MAX_BYTES`), dropping from the **old** end and keeping
`entriesBefore`/`entriesTruncated` so the client can page further back.

A **live `message_end`** goes through the same cut: the daemon keeps the full
entry in its record (that is what `/entries` and `/full` read) and forwards the
capped message, with `truncated`/`originalBytes`/`keptBytes`/`entryRef` as
sibling fields of `message` on the event. Untruncated frames carry no marker
fields at all; assistant text is never cut. The synthetic live entry `w<N>` has
an id, so its `entryRef` is IDENTICAL to the one the following snapshot/page
uses for the same entry, and `applyMessageEndEvent` passes the marker into
`messageToItems` — the live card expands through `/full` without waiting for a
snapshot. A capped live frame is ≤ ~32 KiB, so huge tool results no longer fill
the resume ring (`STREAM_RESUME_MAX_BYTES`). The daemon also keeps a bounded
(32 entries / 8 MiB) copy of every capped live entry, so `/full` still resolves
if a structural snapshot replaces the live entries before the user expands it.

---

## 6b. Pending queue (steer / follow-up mirror)

```mermaid
sequenceDiagram
    participant U as User (terminal or web)
    participant P as pi (AgentSession)
    participant E as pi-web extension
    participant D as daemon
    participant W as Browser

    U->>P: prompt while a turn is running
    P->>E: input { text, images?, streamingBehavior: steer | followUp }
    E->>E: pendingQueue.push (idle sends have no streamingBehavior → not queued)
    E-->>P: { action: 'continue' } (input is never modified)
    E->>D: queue { steering, followUp } (whole queue, changed only)
    D->>W: SSE event { seq, event: queue }
    W->>W: applyQueueEvent → Composer queue strip (steer 1, follow-up 1, ...)
    P->>E: message_start { role: user } (the queued message is delivered)
    E->>E: removeDelivered(text) — steering first, then follow-up
    E->>D: queue { steering, followUp } (drained entry gone)
    P->>E: message_update / message_end / tool_* / turn_start / turn_end / agent_end …
    E->>E: sync: mirror non-empty AND ≥ QUEUE_GRACE_MS since newest enqueue
    alt ctx.hasPendingMessages() === false
        E->>E: clear() — covers Esc / clearQueue, abort, expanded template text
        E->>D: queue { steering: [], followUp: [] }
    end
```

Reconnect: the `hello` snapshot carries `queue`, so a browser that reloads (or
a daemon that restarts) rebuilds the strip from the snapshot; replay of a
missed `queue` frame comes from the resume ring, and a structural snapshot
refresh overwrites the mirror with the extension's current value. pi 1.12.0
exposes no extension-level `queue_update`, so the queue is a display-only
mirror (WEB_PROTOCOL.md "Pending queue", PROTOCOL.md "Pending queue").

---

## 7. Sending a prompt (optimistic echo, pending disposition)

```mermaid
sequenceDiagram
    autonumber
    participant U as User (Composer.tsx)
    participant A as App.handleSend
    participant D as daemon /api/sessions/:id/command
    participant E as pi CLI extension
    U->>U: onKeyDown → actionForEvent(keymap, event)
    alt action = submit
        U->>A: onSend(text, busy ? 'steer' : undefined, images)
    else action = interrupt and session busy
        U->>D: POST command {command:'abort'}
    end
    A->>A: parseSlashCommand + resolveBuiltinAction
    alt builtin (/new, /model, /compact, …)
        A->>D: POST command {command, …}
        D->>E: forward command → result
    else prompt / slash prompt
        A->>A: echoId = localUserMessageId(text, now)<br/>appendLocalUserMessage(pending:true)
        A->>D: POST command {command:'prompt', text, deliverAs?, images?, expandPromptTemplates?}
        D->>E: prompt (PROMPT_COMMAND_TIMEOUT_MS 120 s)
        alt acked
            E-->>D: result ok data.disposition=dispatched_unconfirmed
            D-->>A: { ok:true, data:{ disposition } }
            Note over A: draft cleared by Composer.sendCompletion
        else timeout while pi is busy in preflight
            D-->>A: { ok:true, data:{ disposition:'pending' } }
            A->>A: info toast "Sent — … will be delivered" (no failure, no retry)
        else error
            D-->>A: error (busy / not_live / invalid_request …)
            A->>A: removeLocalUserMessage(echoId) + error toast
        end
    end
    D-->>A: SSE event: message_end (role user)
    A->>A: applyMessageEndEvent: pending echo replaced IN PLACE by the real item
```

Ordering invariant: server items are always inserted **before** pending echoes
(`serverItemInsertIndex`), so a steered message stays behind the in-flight
assistant message in pi's branch order.

---

## 8. Import / Start CLI / Close / Resume-into

```mermaid
flowchart TD
    subgraph SG1["Start CLI"]
        S1["Header / chat empty state 'Start CLI'"] --> S2["handleOpenStartCli:<br/>suggestions from selected cwd + live cwds + home guess<br/>+ listImportable(limit 50)"]
        S2 --> S3["StartCliDialog (kit AppDialog): validateCwdInput()"]
        S3 --> S4["POST /api/cli { cwd }"]
        S4 --> S5["daemon: tmux window in session 'pi-web'<br/>launch placeholder source = starting"]
        S5 --> S6["wait for extension hello with launchToken<br/>DEFAULT_LAUNCH_TIMEOUT_MS 15 s"]
        S6 --> S7["selectSession(new id), refreshSessions, toast"]
    end
    subgraph SG2["Import"]
        I1["'Import' button"] --> I2["ImportDialog (AppDialog):<br/>GET /api/sessions/importable?q&amp;limit<br/>(250 ms debounce, limit 200;<br/>List / Tree view toggle — not persisted)"]
        I2 --> I2b["List: groupImportableByCwd<br/>Tree: buildSessionTree (sessionTree.ts)<br/>collapsed chains, ~ first, (no cwd) last,<br/>roving tabindex + arrow keys, search forces expansion"]
        I2 --> I3{"row action"}
        I3 -->|"live row: Open"| I4["selectSession(row.id)"]
        I3 -->|"Import"| I5["POST /api/sessions/import { id }<br/>→ new tmux CLI window running<br/>`pi --session &lt;file&gt;` (a fresh pi process;<br/>no handoff — that belongs to resume-into)"]
        I3 -->|"Switch session"| I6["POST /api/sessions/:id/resume-into { target }<br/>→ hidden /pi-web-internal-switch-session"]
        I5 --> I7["refreshSessions + selectSession(result.session.id) + toast"]
        I6 --> I7
    end
    subgraph SG3["Close session (the only session action)"]
        C1["Header 'Close session'<br/>(live sessions only; hidden for 'starting')"] --> C2["POST /api/sessions/:id/close<br/>→ quit command → ctx.shutdown()"]
        C2 --> C3["toast 'Asked the terminal pi to quit' + refreshSessions"]
        C4["There is no Disconnect / 'stop watching' action:<br/>a session is live or starting, and switching<br/>sessions is plain navigation (pick another one in<br/>the sidebar; the selection clears itself after two<br/>polls once a session is gone)"]
    end
```

---

## 9. Plugin main view (`main` slot) replaces the session window

```mermaid
flowchart TD
    P1["plugin web facet activate(ctx)"] --> P2["ctx.slots.register('main', {id, title}, Component)<br/>+ a launcher in 'sidebar.actions'"]
    L1["launcher button: host.view.toggle(id)"] --> D1{"activeMainViewId?"}
    D1 -->|"null"| W1["session window:<br/>Header + ChatView + Composer"]
    D1 -->|"contribution id"| W2["<div class='main-view' data-main-view=id><br/>.main-view-header (menu / title / Back to session)<br/>.main-view-body > PluginSlot main only=id"]
    W2 --> B1["Back to session → setMainViewId(null)"]
    W2 --> B2["Escape (not from a text field / dropdown / modal)"]
    W2 --> B3["selectSession() → setMainViewId(null)"]
    W2 --> B4["launcher toggle(id) again"]
    B1 --> W1
    B2 --> W1
    B3 --> W1
    B4 --> W1
    R1["resolveActiveMainView(requested, contributions)<br/>requested id with NO live contribution → null<br/>(plugin unloaded / typo) → session window stays"] --> W1
```

Rules (`web/src/App.tsx`, `web/src/plugins/mainView.ts`,
`web/src/components/MainView.tsx`):

- The main view **replaces the whole session window**: the shell `Header`, the
  `ChatView` and the composer dock are not rendered, so the plugin's panel owns
  the whole `<main>` column at full width (no dock column math, no chat resizer).
- `host.view = { id, open(id), close(), toggle(id) }` is passed to every slot
  contribution (like `host.panel`); `host.view.id` is the **resolved** id, so a
  launcher can show an open state it can actually leave.
- While a main view is active the host renders its chrome: `.main-view-header`
  (mobile `.menu-btn`, `h1.main-view-title` = the `title` registered with the
  contribution or its id, `Back to session`) and `.main-view-body` with
  `<PluginSlot name="main" only={id} />`.
- Opening a main view closes the narrow-layout sidebar drawer (the launcher
  lives in it); `selectSession()` (sidebar click / `host.openSession`) closes
  the main view; the state is not persisted.
- A main view whose plugin goes away (unloaded, activation error) falls back to
  the session window on the next render; a contribution that throws stays
  inside its own error boundary.
- CSS: the host chrome of a main view is Tailwind (`MainView.tsx`); the
  `.main-view` / `.main-view-header` / `.main-view-title` / `.main-view-body`
  class names stay as plugin-facing hooks and carry the ≤820px paddings and
  safe-area insets in `styles.css`. The view fills the `<main>` flex column
  (`flex: 1 1 auto; width: 100%`); nothing about the dock
  (`--right-panel-w`) applies.

---

## 10. Mobile & soft keyboard

```mermaid
flowchart TD
    A["visualViewport resize/scroll, window resize,<br/>orientationchange, matchMedia 820px change"] --> B["computeViewportAdjustment:<br/>layoutHeight = window.innerHeight<br/>visualHeight = visualViewport.height<br/>mobileLayout = max-width 820px"]
    B --> C{"mobile AND layout - visual ≥ 120 px<br/>(KEYBOARD_MIN_INSET_PX)"}
    C -->|no| D["remove --app-h, remove html.keyboard-open<br/>shell keeps 100dvh"]
    C -->|yes| E["root.style --app-h = round(visualHeight)<br/>html.keyboard-open"]
    E --> F[".app-shell height: var(--app-h)<br/>composer stays above the keyboard<br/>.composer-hint hidden"]
```

Layout rules (`web/src/styles.css`):

- `@media (max-width: 900px)`: the layout resizer is hidden and
  `--sidebar-w`/`--chat-w`/`--turn-nav-w` fall back to their defaults
  (`!important`, so a wide stored layout can never squeeze the chat on a phone);
  the turn rail is compressed into ticks and the right dock (`sidebar.right`)
  becomes a full-screen sheet instead of squeezing the chat column.
- `@media (max-width: 820px)`: sidebar becomes a fixed drawer
  (`transform: translateX(-102%)`, opened by the header menu button, closed by
  the backdrop tap, a selection or `Escape`).
- `@media (max-width: 560px)`: the turn rail is hidden entirely
  (`--turn-nav-w: 0`).
- `@media (max-width: 640px)`: every dialog (Settings / Start CLI / Import) is a
  bottom sheet through Tailwind `max-sm:` classes (`bottom-0`, full width,
  `height: calc(var(--app-h, 100dvh) - 12px)`), the import list/tree fills the
  remaining height and scrolls, and the import tree tightens its indent
  (`--import-tree-indent: 10px`).
- Touch targets: `[data-kit="icon-btn"]` 40×40 and `[data-kit="btn"]`
  min-height 40 (the kit's 30px desktop boxes, see the desktop rules above),
  `.composer-attach` 44×44, `.composer-send` min-width 48 / min-height 44,
  `.composer-stop` 44×44, `.chat-jump-latest` 44×44, `.tool-head` min-height 40,
  `.kit-menu-item` min-height 40. The plugins keep their own ≥40/44px targets
  in their `@media (max-width: 820px)` blocks.
- `font-size: 16px` for `.composer-input` and every shadcn `Input`
  (`[data-slot="input"]`: login, model filter, dialog fields) on the narrow
  layout — iOS zooms the page in when a smaller field is focused.
- Safe areas: `env(safe-area-inset-*)` on the header, drawer, dock panel,
  composer, toasts and modal sheets (`viewport-fit=cover` in `index.html`).
- `touch-action: manipulation` on controls (no 300 ms double-tap zoom), `html {
  -webkit-text-size-adjust: 100% }`, `body { overscroll-behavior: none }`,
  `.chat-scroll { overscroll-behavior: contain }`.
- The settings page is the one host surface that does **not** hide on
  `pointer: coarse`: its gear in the sidebar footer (bottom of the drawer) and
  its tab / theme-option / select controls are ≥40 px, and at ≤640 px the dialog
  becomes a full-height bottom sheet with a horizontal tab row (see §11).

Composer behaviour on touch (`Composer.tsx`):

- The TUI keybindings in `~/.pi/agent/keybindings.json` bind `enter` to
  `tui.input.newLine` and `ctrl+enter`/`ctrl+s` to `tui.input.submit`, so the
  soft keyboard's return key inserts a newline. The **Send** button is the
  primary action: it is ≥48×44 px on the narrow layout.
- `onMouseDown={event => event.preventDefault()}` keeps focus in the textarea, so
  tapping Send does not dismiss the keyboard.
- While a send is in flight the textarea is `readOnly` (not `disabled`): a
  disabled field loses focus and dismisses the keyboard on every send.

Scroll & reading:

- `chat-jump-latest` ("↓ Latest", 40 px desktop / 44 px touch) appears when the
  transcript is scrolled more than `STICK_THRESHOLD_PX = 80` px away from the
  tail, and returns to the tail (`stickRef` back to true).
- Code blocks and tables scroll inside their own box
  (`.markdown pre`/`table { overflow-x: auto; max-width: 100% }`), so the page
  never scrolls horizontally.
- Everything a turn produces is folded by default: the turn's process group
  (`已折叠 N 步，点击展开 · 3 工具 · 1 命令 · 12.4s`), its tool cards (an error
  card still opens by default) and long custom/shell bodies; the user message,
  the final answer and the streaming draft always stay visible. The exception is
  a turn that is still running (`isTurnRunning`: any `pending`/`running` tool
  card of the turn, else the newest turn of a `busy` session) — it falls back to
  expanded and folds itself when the turn finishes, and a manual click pins the
  choice (`pi-web.folds`, absolute "open" values, no migration needed).
- A turn opens on the user message or on an injected telecom message of a
  `TURN_OPENER_CUSTOM_TYPES` type (`telecom-message`/`telecom-ask`/
  `telecom-reply`) — pi stores those injections as `custom_message`, not
  `role:"user"` — but only once the current turn has settled (`turnSettled`:
  its last working item is an answer and not an assistant with
  `stopReason:"toolUse"`, whose commentary text is still mid-run), so a mid-run
  injection and consecutive
  injections merge into the running turn; other custom types (`telecom-brief`,
  `telecom-change`, `telecom-reminder`, `telecom-claim`, `bash`, …) never open a
  round. The opener is rendered on its own outside `turn.items` (`Turn.opener`,
  `Turn.user === null` for injected openers): never folded, never a step, and
  an opener custom message keeps its full body visible instead of the 200-char /
  multi-line body fold. Every `telecom-*` custom item shows the role chip
  `Telecom` (opener and in-process injections alike). Turn keys stay
  `turn:turn:<openerItemId>` / `turn:turn:lead`, so `pi-web.folds` needs no
  migration — only a live injected round renames once
  (`turn:turn:custom:<ts>:<hash>` → `turn:turn:custom-entry:<id>`) when the
  first snapshot arrives, dropping one manual expand. A non-wake
  `telecom-message`/`telecom-reply` landing on an already settled idle turn can
  open a round that has the message but no answer yet (renders normally).
- Long output is capped by 方案 A (32 KiB) and loaded in full on demand; folding
  never fetches, and a capped entry shows a `truncated` marker on its folded
  head. A fold click re-measures the follow state (`ChatView` subscribes to
  `useFoldVersion()`; it never writes `scrollTop`), so expanding an old turn
  above the tail drops `stickRef` before the next streaming delta yanks the view
  down (`overflow-anchor` stays `none` for the manual prepend compensation).

Feeds & toasts:

- `pushToast` collapses identical `kind + text` toasts within
  `TOAST_DEDUPE_MS = 4000` ms (a burst of failed requests on a weak link shows
  one notification, at most 5 stacked).
- The Header shows `offline` while `navigator.onLine === false` (no toast
  spam); `online` triggers the refresh + stream reopen described in §3.

---

## 11. Settings page (the single settings entry)

```mermaid
flowchart TD
    S1["sidebar footer gear<br/>(.sidebar-footer, bottom-left; bottom of the drawer ≤820 px)"] --> D0["App: setSettingsOpen(true)"]
    S2["Ctrl+, / Cmd+, (isSettingsShortcut)"] --> G1{"phase ready?<br/>another modal, [role=menu]<br/>or [data-slot=popover-content] open?"}
    G1 -->|no| X0["ignored"]
    G1 -->|yes| D0
    D0 --> D1["kit AppDialog (Radix Dialog)<br/>role=dialog aria-modal=true<br/>aria-labelledby=settings-dialog-title"]
    D1 --> F1["focus → dialog container<br/>opener remembered"]
    D1 --> T1["tablist: Appearance / Shortcuts / Other<br/>(role=tab, arrow keys move, roving tabIndex)"]
    T1 -->|Appearance| A1["SettingsAppearance: Theme radiogroup<br/>Auto / Dark / Light → onThemeChange<br/>data-theme + pi-web.theme immediately"]
    T1 -->|Shortcuts| A2["SettingsShortcuts: TUI baseline +<br/>per-action shadcn Select (Follow TUI / preset / Unbound)<br/>+ Reset to TUI → pi-web.keymap"]
    T1 -->|Other| A3["SettingsOther: column widths + Reset layout<br/>(pi-web.layout), localStorage key list,<br/>read-only connection state"]
    D1 --> E1["Escape (not from input/textarea/select;<br/>a Select listbox closes first)<br/>→ onClose()"]
    E1 --> E2["focus back to the opener<br/>(gear / composer)"]
    D1 --> E3["shell escapeIsFree() sees [aria-modal=true]<br/>→ drawer / dock / main view stay open"]
```

Rules (`web/src/App.tsx`, `web/src/settings.ts`,
`web/src/components/SettingsDialog.tsx`, `SettingsAppearance.tsx`,
`SettingsShortcuts.tsx`, `SettingsOther.tsx`, `SettingsRow.tsx`):

- **One entry**: the host-owned sidebar footer gear (`.sidebar-footer`,
  `margin-top: auto` so it stays at the bottom of the column even when the
  plugin slots render nothing). The header, the main-view chrome bar and the
  composer carry no theme/shortcut menus anymore. The sidebar column stays
  mounted while a plugin main view replaces the session window, and on narrow
  layouts it opens as a drawer from the main-view `.menu-btn`, so the gear is
  reachable from the main view too. `Ctrl+,` (`Cmd+,`, `isSettingsShortcut`)
  opens the same dialog once `phase === "ready"`, unless another modal, a menu
  (`[role="menu"]`, the kit/Radix dropdown panels) or the filtered model picker
  (`[data-slot="popover-content"]`, the portaled `Popover` + cmdk panel — the old
  `.menu-pop` probe is gone) owns the screen.
- **Sections** (`SETTINGS_GROUPS` in `src/settings.ts`): `appearance` →
  `SettingsAppearance` (theme `radiogroup`, applies immediately through the
  existing `theme.ts` path), `shortcuts` → `SettingsShortcuts` (TUI baseline +
  per-browser overrides as shadcn `Select`s — the “Follow TUI” item carries the
  `SHORTCUT_TUI_SELECT_VALUE` sentinel because Radix rejects an empty item value —
  through `parseShortcutSelectValue` / `shortcutSelectValue`, Reset to TUI),
  `other` → `SettingsOther` (column widths + `Reset layout`, the
  `LOCAL_STORAGE_KEYS` list as shadcn `Badge`s, read-only connection state).
  Every row uses `SettingsRow` (title + current value + description + control).
- **Storage**: all browser-local — `pi-web.theme`, `pi-web.keymap`,
  `pi-web.layout`, `pi-web.drafts`, `pi-web.folds`; no `/api/settings` route.
- **Modal**: the kit `AppDialog` over shadcn/Radix `Dialog` — `role="dialog"`,
  explicit `aria-modal="true"` (Radix does not set it, and the shell's
  `escapeIsFree()` probe needs it), `aria-labelledby` → `SettingsDialog`'s
  `titleId="settings-dialog-title"`; focus is trapped inside (Radix
  `FocusScope`) and returned to the opener on close; `Tab` / `Shift+Tab` cycle
  inside; `Escape` closes only the dialog and is swallowed while a text field
  owns the key (or while an action is busy); a shadcn `Select` opened in the
  dialog is a higher layer, so its listbox takes the first `Escape`. `escapeIsFree()`
  in `App.tsx` already refuses while `[aria-modal="true"]` is in the DOM, so
  the drawer / dock / main-view Escape handlers never fire underneath it. The
  overlay + content take the modal z-layer (70) — the old `.modal-backdrop`
  scrim is gone.
- **Layout**: Tailwind in `SettingsDialog.tsx`. The dialog box is
  `w-[min(720px,100%)]`, `h-[min(600px,calc(var(--app-h,100dvh)-32px))]`,
  `overflow-hidden p-0`; the `kit/Tabs` list is a 152px left rail
  (`border-r`) beside the internally scrolling panel, and the tab triggers read
  the accent tokens (`data-active:bg-primary-soft text-primary`). At ≤640px the
  same classes flip to a full-height bottom sheet (`max-sm:top-auto
  max-sm:bottom-0`, full width) with the tab list as a horizontal row
  (`max-sm:flex-row max-sm:overflow-x-auto`) and ≥40px touch controls.

---

## 12. Constant reference

| constant | value | where | meaning |
|---|---|---|---|
| `SESSION_POLL_MS` | 6000 | `web/src/lifecycle.ts` | `/api/sessions` tick (and min interval when no stream is open) |
| `STREAM_OPEN_POLL_MS` | 20000 | `web/src/lifecycle.ts` | min poll interval while the session stream is open |
| `VISIBILITY_RECONNECT_MS` | 20000 | `web/src/lifecycle.ts` | hidden this long → reopen the stream on resume |
| `TOAST_DEDUPE_MS` | 4000 | `web/src/lifecycle.ts` | identical-toast suppression window |
| `RECENT_SELECTION_GRACE_MS` | 15000 | `web/src/App.tsx` | grace for a just-launched session to appear in the list |
| `MODELS_FETCH_GRACE_MS` | 5000 | `web/src/App.tsx` | `get_models` de-dupe window |
| `CONVERSATION_CACHE_MAX_ENTRIES` | 6 | `web/src/cache.ts` | per-tab LRU of `ConversationState` |
| `STICK_THRESHOLD_PX` | 80 | `web/src/components/ChatView.tsx` | "following the tail" distance |
| `CUSTOM_FOLD_MIN_CHARS` | 200 | `web/src/turns.ts` | long (or multi-line) custom/shell body gets a fold toggle |
| `MAX_FOLD_SESSIONS` / `MAX_FOLDS_PER_SESSION` | 12 / 400 | `web/src/collapse.ts` | `pi-web.folds` caps (turn + thinking + custom + tool keys, LRU by last change) |
| `KEYBOARD_MIN_INSET_PX` | 120 | `web/src/viewport.ts` | min inset treated as a soft keyboard |
| `MOBILE_LAYOUT_QUERY` | `(max-width: 820px)` | `web/src/viewport.ts` + `styles.css` | mobile shell breakpoint |
| `DEFAULT_HEARTBEAT_MS` | 15000 | `server/src/wire.ts` | SSE `ping` interval |
| `DEFAULT_SNAPSHOT_TAIL_ENTRIES` / `MAX_` | 10 / 80 | `server/src/wire.ts` | `snapshot` tail window |
| `DEFAULT_ENTRY_PAGE_SIZE` / `MAX_` | 80 / 200 | `server/src/wire.ts` | `entries` page size |
| `DEFAULT_ENTRY_RESPONSE_MAX_BYTES` | 1 MiB | `server/src/wire.ts` | snapshot/page byte budget |
| `MAX_ENTRY_TEXT_BYTES` | 32 KiB | `server/src/wire.ts` | 方案 A per-entry text cap (snapshots, pages and live `message_end`) |
| `MAX_ENTRY_FULL_BYTES` | 16 MiB | `server/src/wire.ts` | `/entries/:ref/full` cap |
| `MAX_QUEUE_ITEMS` / `MAX_QUEUE_ITEM_CHARS` | 20 / 512 | `server/src/wire.ts` (extension: `MAX_QUEUE_ITEM_CHARS`) | pending-queue mirror bounds |
| `QUEUE_GRACE_MS` | 2000 | `queue.ts` | grace window before `hasPendingMessages()` may clear the queue mirror |
| `STREAM_RESUME_MAX_EVENTS` / `_BYTES` | 200 / 4 MiB | `server/src/wire.ts` | resume ring bounds |
| `GZIP_MIN_BYTES` / `GZIP_MAX_BYTES` | 1 KiB / 8 MiB | `server/src/compress.ts` | gzip window for JSON + static assets |

Storage keys: `localStorage` → `pi-web.selectedSession`, `pi-web.theme`,
`pi-web.layout`, `pi-web.folds`, `pi-web.drafts`, `pi-web.keymap`;
`sessionStorage` → `pi-web.lastSummary`. The preference keys (theme, keymap,
layout, drafts, folds) are listed in the settings page (§11); there is no
`/api/settings`.

---

## 13. Render layer: Tailwind v4 + shadcn/ui + the kit

The whole page is **Tailwind CSS v4 + shadcn/ui** (preset `b1D0dv72`, style
`radix-mira`, `web/components.json`) on top of the pi-web tokens; no
hand-written chrome is left. Details: [`../web/README.md`](../web/README.md) →
**Styling** and **Stack**.

```mermaid
flowchart TD
    A["web/src/main.tsx"] --> B["TooltipProvider (delay 300ms)<br/>+ sonner Toaster (bottom-right)"]
    B --> C["&lt;App /&gt;"]
    C --> D["shell: Sidebar / Header / ChatView + Composer / TurnNav<br/>RightPanel / MainView / LayoutResizer"]
    D --> E["kit layer src/components/kit:<br/>Btn · IconButton · AppDialog · KitMenu · Field · Tabs"]
    E --> F["shadcn primitives in src/components/ui<br/>(Radix underneath, portaled to body)"]
    F --> G["Tailwind utilities on the @theme inline bridge"]
    G --> H["pi-web --* tokens<br/>:root data-theme=light / dark"]
    H --> I["plugins read the SAME tokens<br/>pi-panel.sidebar + pi-panel.kanban<br/>(own CSS, no Tailwind)"]
```

- **styles.css layering**: the tokens + global layer stay hand-written
  (`@layer base` for the element reset so Tailwind *utilities* win; the layout
  hooks, the mobile block and `.markdown` stay unlayered on purpose), and the
  `@theme inline` bridge at the very bottom maps `--color-*` / `--font-*` /
  `--radius-*` onto those tokens. `dark:` is `@custom-variant`ed onto
  `[data-theme="dark"]`, so `data-theme` stays the only source of truth.
  `--color-accent` is `--bg-hover` (a hover fill), pi-web's brand `--accent` is
  `--color-primary` / `--color-ring`.
- **Kit layer** (`src/components/kit/*`): `Btn` (text `Button`), `IconButton`
  (icon-only `Button` + Radix tooltip; the accessible name always comes from
  `aria-label`, the tooltip is a hover affordance and is skipped on coarse
  pointers), `AppDialog`, `KitMenu` (Radix dropdown), `Field`, `Tabs`. Their
  geometry stays on the pre-shadcn shell sizes: `[data-kit="icon-btn"]` 30×30 /
  `[data-kit="btn"]` `min-height: 30px` desktop, 40px at ≤820px.
- **Dialogs** (`AppDialog` over Radix `Dialog`; Settings, Start CLI, Import):
  `role="dialog"` + an **explicit** `aria-modal="true"` (Radix sets only
  `role`; the shell's `escapeIsFree()` / `Ctrl+,` probes rely on the
  attribute), `aria-labelledby` → the dialog title, focus trapped by Radix
  `FocusScope`, `Escape` / outside click / the close button (an `IconButton`
  with a tooltip) all funnelling through `dialogDismissAllowed` so `busy`
  swallows every path. A tooltip inside a dialog forwards `Escape` to the
  dialog (`DialogEscapeProvider`) instead of swallowing it.
- **Focus return** (S1 → dialog → back): Radix only restores focus to a
  `DialogTrigger`, and the shell's dialogs are state-driven, so `AppDialog`
  captures the opener **during render** (`isDialogOpener(activeElement)`) and
  refocuses it from an effect cleanup when the dialog closes — an
  `<Input autoFocus />` inside the dialog cannot steal that capture. The main
  view (`MainView`) and plugin errors use the same idea: `MainView` moves focus
  to the host `Back to session` button on mount and `App.tsx` hands it back to
  the launcher when the session window returns.
- **Selector menus** (`Menu.tsx`, the filtered model picker → shadcn `Popover`
  + cmdk `Command`; the unfiltered `ThinkingMenu` → kit `KitMenu`, Radix
  `DropdownMenu`): the panel is portaled (`data-slot="popover-content"`, z-index
  100) and is a named `group` over cmdk's `listbox` (a `role="menu"` around a
  combobox violates `aria-required-children`), Popper flip/collision
  (`collisionPadding={10}`), focus back to the trigger on close; the shell's
  Escape shield yields to `[role="menu"]`, `[data-slot="popover-content"]`,
  `[aria-modal="true"]`.
- **Toasts**: `showToast` (`components/Toasts.tsx`) → sonner variants; the
  dedupe window (`TOAST_DEDUPE_MS`) and durations (`3500ms` / `6500ms`) stay in
  `lifecycle.ts` / `toast.ts`; `ui/sonner.tsx` follows `data-theme` through a
  `MutationObserver` and paints with `--bg-popover` / `--text` / `--border`.
- **Plugin surfaces**: plugins keep their own `const CSS` (no Tailwind, no
  Radix in the bundle) and paint with the host `--*` variables. The host lends
  them the slot hooks (`.plugin-slot*`) and the main-view chrome classes
  (`.main-view*`); `z-index` layers: drawer 60 (backdrop 55), dock sheet 65,
  dialogs 70, tooltip / menu / popover / select 100, sonner above all.
