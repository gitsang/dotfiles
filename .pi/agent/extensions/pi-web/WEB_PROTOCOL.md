# pi-web web protocol v1 (daemon ↔ browser / CLI / plugins)

Status: draft, v1. Companion to `PROTOCOL.md` (extension ↔ daemon).

- **Extension ↔ daemon**: `PROTOCOL.md` (NDJSON over `$RUNTIME/pi-web/agent.sock`).
- **Daemon ↔ browser**: HTTP + SSE on the configured hostname (default `0.0.0.0`) and port (this file).
- **Plugins (extensions)**: local plugin manifests + server/web facets (see `PIWEB_PLUGIN_SPEC.md`).

All names are `pi-web` (no `pi-webui` / `pi-web-control` / `pi-web-ui`).

## Paths and configuration

Runtime dir (same resolution as the extension's `protocol.ts`):

1. `$XDG_RUNTIME_DIR/pi-web` when `XDG_RUNTIME_DIR` is set and absolute
2. else `/tmp/pi-web-<uid>`

Inside the runtime dir (0700):

- `agent.sock` (0600) — extension bridge UDS server (daemon listens; see `PROTOCOL.md`).
- `server.lock` — single-instance lock (pid inside; stale lock replaced if pid dead).

Data dir: `$PI_WEB_DATA_DIR` if set, else `~/.pi/agent/pi-web` (0700). Contains:

- `server.json` — daemon config: `{ "port": number, "hostname": string, "passwordHash": string | null, "createdAt": string }`
  - `passwordHash` is `scrypt` (Node `crypto.scryptSync`) with salt, format owned by the daemon.
  - Default port **7717**, default hostname **0.0.0.0** (`--host 127.0.0.1` for loopback-only).
  - Written/updated by `pi-web start` and `pi-web set-password`. Perms 0600.
- `pi-web.pid` — pid of the running daemon.
- `pi-web.log` — log file (used when started with `-d` / service).

Env overrides (highest precedence for the CLI/daemon):

- `PI_WEB_PORT` — HTTP port (over `server.json`, over default 7717)
- `PI_WEB_HOST` / `PI_WEB_HOSTNAME` — bind hostname (default `0.0.0.0`)
- `PI_WEB_PASSWORD` — password override for this run (no hash needed; takes precedence over `server.json`; intended for tests/dev)
- `PI_WEB_DATA_DIR`, `PI_WEB_SOCKET` (socket path, must match extension), `PI_WEB_SESSION_DIR` (explicit pi sessions root), `PI_WEB_WEB_DIR` (static frontend dir), `PI_WEB_PI_BIN` (override the `pi` binary path; tests/dev), `PI_WEB_DISABLE` (consumed by the extension, not the daemon), `PI_WEB_PLUGINS_DIRS` (colon-separated extra plugin roots)

Pi sessions root for history scanning:

1. `PI_WEB_SESSION_DIR`
2. else `PI_CODING_AGENT_SESSION_DIR`
3. else `<agent dir>/sessions` where agent dir is `PI_CODING_AGENT_DIR` or `~/.pi/agent`.

Session files are `**/<timestamp>_<uuid>.jsonl` (`docs/session-format.md`, v3 tree with
`id`/`parentId`); active branch = walk `parentId` from the last entry backwards.

## Authentication

- Password auth with an HttpOnly cookie `pi_web` (`SameSite=Lax`, `Path=/`, `Max-Age` 30 days).
  Token inside the cookie is signed (HMAC) by a per-daemon secret derived from `passwordHash`
  (or from a random secret saved in `server.json`).
- `POST /api/auth` `{ "password": string }` → `200 { ok: true }` + `Set-Cookie`; wrong → `401 { ok:false, error:"invalid_password" }`.
  Rate limit failed attempts (e.g. 10/min per IP).
- `GET /api/auth/status` (no auth) → `{ authenticated: boolean, passwordRequired: boolean }`.
- `POST /api/logout` → clears cookie.
- All `/api/*` endpoints except `/api/health` and `/api/auth*` require a valid cookie **or**
  `Authorization: Bearer <password-or-token>` (CLI/tests).
- Host/Origin checks: reject requests whose `Host` is not loopback / configured hostname
  (`allowedHosts` may be added later) and cross-origin `Origin` on state-changing methods.
- If no password hash exists on first `pi-web start`: use `PI_WEB_PASSWORD` if set, else generate
  a random password, print it once in the startup banner (stdout + log), store only its hash.
  `pi-web set-password [password]` sets/generates a new one (daemon restart required).

## HTTP API (JSON unless noted)

Base URL: `http://<hostname>:<port>`. Errors: `{ "ok": false, "error": "code", "message"?: "..." }` with 4xx/5xx.

### Health

- `GET /api/health` (no auth) → `{ ok: true, name: "pi-web", version: "0.1.0", pid, uptimeSec, port }`
- `GET /api/keybindings` → `{ exists: boolean, actions: { [actionId]: string[] } }`: the user's pi TUI
  keybinding file (`<agent dir>/keybindings.json`, `docs/keybindings.md`) read-only, so the web
  composer can follow the same chords (`tui.input.submit`, `tui.input.newLine`, `app.interrupt`, …).
  String values are normalized to a one-element list, `$schema` and non-string/non-array values are
  dropped; a missing file answers `{ exists: false, actions: {} }`, invalid JSON
  `{ exists: true, actions: {} }` (never a 500). Normal auth applies.

### Sessions

SessionSummary:

```ts
{
  id: string,                      // session uuid
  sessionFile: string | null,      // abs path (null if live-but-never-saved)
  cwd: string,
  title: string,                   // name / first user message preview / basename
  project: string,                 // display group (basename of cwd)
  createdAt: string,               // ISO
  updatedAt: string,               // ISO
  messageCount: number,
  source: "live" | "daemon" | "history",
  live: boolean,                   // process/extension attached right now
  state: "busy" | "idle" | "offline",
  compaction: { reason: "manual" | "threshold" | "overflow" } | null,
  owner: "cli" | "daemon" | null,  // live extension in a CLI session vs daemon-owned rpc child
  model: { provider: string, id: string } | null,
  thinkingLevel: string | null,
  contextUsage: { tokens: number | null, window: number, percent: number | null } | null,
  pid?: number,                    // extension pi process or daemon rpc child
  error?: string | null
}
```

- `source`:
  - `"live"` — currently bridged from a pi CLI/TUI process via the `pi-web` extension (`owner: "cli"`).
  - `"daemon"` — owned by the daemon (`pi --mode rpc` child, `owner: "daemon"`).
  - `"history"` — only on disk (`live: false`, `state: "offline"`, `owner: null`).
- Dedup by session id: live/daemon wins over history; a session with a live connection is never
  shown twice. A session is never `live` and `daemon` at the same time: when a terminal pi
  (re)connects for a session the daemon was running, the daemon logs a warning, stops its rpc
  child (the human process wins) and keeps only the `live` record.
- `GET /api/sessions` → `{ sessions: SessionSummary[] }` (sorted: busy first, then updatedAt desc).
- `POST /api/sessions/new` `{ cwd?: string }` → spawns a daemon-owned `pi --mode rpc` session in
  `cwd` (default: `$HOME`); `201 { id }`.
- `POST /api/sessions/:id/resume` → for a `history` session: daemon spawns
  `pi --mode rpc --session <abs sessionFile>` with env `PI_WEB_DISABLE=1` and cwd = session cwd;
  becomes `source: "daemon"`; `200 { ok: true }`. If already live (any owner) → `409 { ok:false, error:"already_live" }`.
  A session **live in another pi process** (a terminal pi whose pi-web extension is between
  reconnects) is also refused: `409 { ok:false, error:"already_live", pid, message:"live in pi process <pid>" }`
  and **no** `pi --mode rpc` child is spawned. If session file missing → `404 { error:"not_found" }`.
- `POST /api/sessions/:id/stop` → closes the session and answers
  `200 { ok:true, closed:"live" | "daemon" }`:
  - `live`: asks the terminal pi to quit through the internal `quit` command
    (`ctx.shutdown()` on the pi side) and waits for its extension socket to close
    (default 5s). The daemon does not fake success: a pi that does not acknowledge
    or does not disconnect in time → `500 { ok:false, error:"quit_failed", message }`
    and the session stays `live`.
  - `daemon`: stops the rpc child gracefully (close stdin, SIGTERM after 3s, SIGKILL
    after 5s); the session becomes `history`.
  - `history` → `409 { ok:false, error:"not_daemon_owned" }`; unknown → `404 { error:"not_found" }`.
- `GET /api/sessions/:id?tail=<n>` → `{ session: SessionSummary, snapshot: SessionSnapshot }`; `404` unknown.
  The snapshot's `entries` is the tail window of the active branch (see Entry pagination below);
  `?tail=<n>` selects that window (default **10**, clamped to `1..80`). Older entries come from
  `GET /api/sessions/:id/entries`.
- `GET /api/sessions/:id/entries?before=<cursor>&limit=<n>` → `SessionEntriesPage`; see Entry pagination below.
- `GET /api/sessions/:id/entries/:entryRef/full` → `SessionEntryFull`
  (`{ sessionId, entryRef, entry, entryBytes }`): the FULL, untruncated entry behind a truncation
  marker's `entryRef` (the raw entry `id` is accepted too), for live/daemon/history sessions
  alike and read-only (no byte budget, no `seq` bump, no SSE frame, no auto-resume).
  Unknown session → `404 { ok:false, error:"not_found" }`; unknown ref →
  `404 { ok:false, error:"entry_not_found" }`; an entry above `MAX_ENTRY_FULL_BYTES = 16 MiB` →
  `413 { ok:false, error:"entry_too_large" }`. See Entry text cap below.
- `DELETE /api/sessions/:id` — optional v1 (delete file via trash/rm only for non-live); may be omitted.

SessionSnapshot (same shape for live, daemon and history):

```ts
{
  id: string,
  source: "live" | "daemon" | "history",
  state: "busy" | "idle" | "offline",
  compaction: { reason: "manual" | "threshold" | "overflow" } | null,
  model: { provider: string, id: string } | null,
  thinkingLevel: string | null,
  contextUsage: { tokens: number | null, window: number, percent: number | null } | null,
  title: string,
  cwd: string,
  sessionFile: string | null,
  live: boolean,
  owner: "cli" | "daemon" | null,
  seq: number,                       // event watermark; subsequent events carry seq > snapshot.seq
  entries: unknown[],                // TAIL window of the active branch (raw pi branch entries, docs/session-format.md); a capped entry also carries truncated/originalBytes/keptBytes/entryRef (see Entry text cap)
  entriesTruncated?: boolean,        // true when older entries exist before entries[0]; server always emits this
  entriesBefore?: string | null,     // opaque cursor for the next older page (points at entries[0]); null when none
  entriesStart?: number,             // absolute active-branch index of entries[0]
  entryCount?: number,               // total active-branch entry count
  usage?: UsageSummary | null,       // authoritative usage totals over the FULL active branch (not just the tail)
  streaming: { messageTs: number | null, text: string, thinking: string } | null,
  models: { provider: string, id: string }[]    // available models for the picker (may be empty)
}
```

UsageSummary (same shape as the web `UsageSummary` / `summarizeUsage`; server always emits it
on new snapshots, computed over the FULL active branch so header totals stay accurate):

```ts
interface UsageSummary {
  input: number,
  output: number,
  cacheRead: number,
  cacheWrite: number,
  totalTokens: number,
  costTotal: number
}
```

The additive snapshot fields above are optional in TypeScript for backward compatibility with
older daemons, but every server-built snapshot (`GET /api/sessions/:id`, SSE `snapshot` frames,
and all snapshots broadcast on state/entries changes, spawn or exit) emits `entriesTruncated`,
`entriesBefore`, `entriesStart`, `entryCount` and `usage`.

Snapshot trimming: `entries` is the tail window of the active branch (root → leaf order):

- **`tail`** (query `?tail=<n>`) selects how many of the newest entries the window may carry.
  Default `DEFAULT_SNAPSHOT_TAIL_ENTRIES = 10` when absent, invalid or `<= 0`; clamped to
  `1..MAX_SNAPSHOT_TAIL_ENTRIES = 80`. The full branch is returned when it is shorter than the
  window. Snapshots **broadcast** over SSE (state/entries changes, spawn, exit) always use the
  default tail of 10 — clients keep older loaded items locally (see the web client's
  `reconcileSnapshot`).
- **Byte budget** (`DEFAULT_ENTRY_RESPONSE_MAX_BYTES = 1 MiB`): applied AFTER the per-entry text
  cap below, entries are added from the newest end while their (already capped) serialized size
  fits the budget; entries that would overflow it are dropped as WHOLE entries from the **old** end.
  At least one entry is always returned (so paging always progresses), and
  `entriesBefore`/`entriesTruncated`/`entriesStart` still describe the returned window, so the
  client can page further back with `GET /api/sessions/:id/entries?before=<cursor>`.
  Entry text is never rewritten silently: the only per-entry cut is the 32 KiB cap of
  [Entry text cap (方案 A)](#entry-text-cap-方案-a), which always marks the entry.

The server retains the full active branch for live/daemon sessions in memory and for history
sessions via the history branch reader, so older entries can always be paged in.

> **Default change (backward compatibility note).** The snapshot tail default was
> `DEFAULT_ENTRY_PAGE_SIZE = 80` in earlier revisions and is now `10`, and the byte budget was
> added. Clients that do not pass `?tail=` receive a much smaller tail; older daemons ignore
> `?tail=` and keep sending up to 80 entries. Clients that already consume
> `entriesTruncated`/`entriesBefore`/`entriesStart` (and have a “load older” path) need no change —
> they simply start from a smaller window. `DEFAULT_ENTRY_PAGE_SIZE = 80` still applies to
> `GET /api/sessions/:id/entries` (tail page and older pages).

#### Entry pagination (`GET /api/sessions/:id/entries`)

Fetches older pages of the active branch for `history`, `live` and `daemon` sessions uniformly
(authenticated like the other session routes).

- Query: `before=<cursor>` (optional), `limit=<n>` (optional).
  - Omit `before` → tail page.
  - `before` is the opaque cursor from a snapshot's `entriesBefore` or a previous page's `before`.
  - `limit` default **80** when absent, invalid or `<= 0`; clamped to `1..200`
    (`MAX_ENTRY_PAGE_SIZE = 200`).
  - Pages obey the same byte budget as snapshots (`DEFAULT_ENTRY_RESPONSE_MAX_BYTES = 1 MiB`):
    entries are taken from the newest end of the requested window and extra entries are dropped
    from its old end, keeping `before`/`hasMore`/`startIndex` accurate for the entries actually
    returned. At least one entry is always returned; a single entry's text is capped first (and
    always marked) by [Entry text cap (方案 A)](#entry-text-cap-方案-a).
- Response `200`: `SessionEntriesPage`

```ts
interface SessionEntriesPage {
  sessionId: string,
  entries: unknown[],    // ascending root → leaf, immediately older than `before` (or the tail page); capped entries carry the truncation marker (see Entry text cap)
  before: string | null, // cursor for the next older page; null when hasMore is false
  hasMore: boolean,
  startIndex: number,    // absolute active-branch index of entries[0]
  entryCount: number     // total active-branch entries
}
```

- Cursors are opaque server-generated strings (base64url JSON: `{ "id": entryId }` when the
  entry has a non-empty string `id`, else `{ "i": absoluteIndex }` for legacy no-`id` sessions).
  Clients must never parse or construct them.
- Cursors resolve against the current active branch (tree/compaction/branch changes included).
  If a cursor cannot be resolved on the current branch → `409 { ok: false, error: "cursor_stale" }`.
  Cursors are not `seq` values and are not invalidated by new messages appended at the leaf.
- Unknown session → `404 { ok: false, error: "not_found" }`.
- Page requests are read-only: they do NOT increment `seq`, emit SSE frames, wake/resume a
  history session, or touch/reset daemon idle timers.

#### Entry text cap (方案 A)

Every snapshot and every entry page is shaped in two steps, in this order:

1. **Per-entry text cap (方案 A)** — before any size budgeting, ONE entry whose text is oversized
   is copied with that text cut to `MAX_ENTRY_TEXT_BYTES = 32 KiB` (UTF-8 character-safe, never
   splitting a character) and the copy is marked:

```ts
{
  // ... the entry's own fields (ids, timestamps, role, ...), unmodified ...
  truncated: true,
  originalBytes: number, // UTF-8 bytes of the capped text fields BEFORE truncation
  keptBytes: number,     // UTF-8 bytes KEPT in this copy (the prefix actually sent)
  entryRef: string       // opaque ref for GET /api/sessions/:id/entries/:entryRef/full
}
```

   - Capped fields: `toolResult` `content` text (string or text blocks; images are kept),
     oversized strings inside `toolResult` `details`, and `bashExecution` `output`.
   - Ids, timestamps, roles, `toolName`/`toolCallId`, tool call arguments, usage and every other
     structural field are never touched.
   - Entries that fit are returned unchanged — same object, **no** marker and no extra fields —
     so `truncated`/`originalBytes`/`keptBytes`/`entryRef` appear only on entries the server
     actually capped. A `truncated` marker without a non-empty `entryRef` is meaningless; clients
     ignore it.
   - Clients render a collapsed hint from the marker (`originalBytes` vs `keptBytes`) and fetch
     the full text only when the user expands it.
2. **Byte budget (方案 B)** — the (already capped) entries are then added from the newest end
   while their serialized size fits `DEFAULT_ENTRY_RESPONSE_MAX_BYTES = 1 MiB`; entries that would
   overflow the budget are dropped as WHOLE entries from the **old** end, and
   `entriesBefore`/`entriesStart`/`entriesTruncated` (snapshots) respectively
   `before`/`hasMore`/`startIndex` (pages) keep describing the window actually returned. At least
   one entry is always returned.

Only the responses are capped: the daemon's registry keeps the full entries in memory and
history sessions re-read them from disk, so nothing is lost server-side.

**Full entry on demand.** `GET /api/sessions/:id/entries/:entryRef/full` returns
`SessionEntryFull` for a marker's `entryRef` (the raw entry `id` is accepted too):

```ts
interface SessionEntryFull {
  sessionId: string,
  entryRef: string,   // the ref (or raw entry id) that was requested
  entry: unknown,     // full entry exactly as stored, NEVER truncated
  entryBytes: number  // serialized UTF-8 size of `entry`
}
```

- Same live/daemon/history lookup as the other session routes, cookie auth, `GET` only.
- Read-only: no `seq` increment, no SSE frame, no history auto-resume, no idle-timer change,
  and **no** byte budget (the whole entry is returned).
- Errors: unknown session → `404 { ok:false, error:"not_found" }`; unknown `entryRef` →
  `404 { ok:false, error:"entry_not_found" }`; an entry larger than
  `MAX_ENTRY_FULL_BYTES = 16 MiB` → `413 { ok:false, error:"entry_too_large" }` (the daemon
  refuses instead of buffering an unbounded response).

Live `message_end` SSE frames are forwarded as-is (they are incremental events, not entry
windows), so a huge tool result still arrives once in full on the stream; the following
snapshot/page read carries the capped, marked entry, which is where the UI picks up the marker.

### Session stream (SSE)

- `GET /api/sessions/:id/stream?tail=<n>&since=<seq>` → `Content-Type: text/event-stream`,
  `Cache-Control: no-cache`, connection kept open. Cookie auth.
- **Fresh snapshot (default)**: when `since` is absent, or cannot be served from the session's
  resume ring (below), the daemon first sends
  - `event: snapshot` + `data: <SessionSnapshot JSON>` (fresh snapshot, current `seq`;
    `entries` trimmed to `?tail=` — default 10, clamp 80 — and to the 1 MiB byte budget, with
    `entriesTruncated`/`entriesBefore`/`entriesStart`/`entryCount`/`usage`; older entries via
    `/entries`), then `event: session` + `data: SessionSummary`.
- **Resume (`since`)**: `?since=<seq>` (query param) or the SSE `Last-Event-ID` header (sent
  automatically by a browser `EventSource` on reconnect) asks for incremental catch-up. The
  daemon keeps a bounded per-session ring of the last `STREAM_RESUME_MAX_EVENTS = 200`
  `{seq, event}` frames (also capped at `STREAM_RESUME_MAX_BYTES = 4 MiB`; oldest frames are
  dropped first) and serves resume **only** when
  - the session is currently live or daemon-owned (a `history` session's snapshot is re-read from
    disk, so it is always re-sent), and
  - `since` is a non-negative integer `<= current seq`, and
  - `since` is **above the session's structure barrier**: every broadcast `snapshot` that
    (re)establishes the branch (extension `hello`/`tree`/`compact`/`request`, daemon entries
    refresh, spawn, offline) is recorded as a barrier at the `seq` current at that moment, even
    though it does not advance `seq`. A watermark at or below it cannot prove the cached branch
    is still current (compaction shrinks the branch, a tree switch rewrites it), so such a
    reconnect gets a fresh snapshot. Event watermarks after the barrier resume normally; and
  - either `since === current seq` (nothing missed) or the ring still holds `since + 1`.

  On success it sends, in order:
  1. `event: session` + `data: SessionSummary` (current summary; no snapshot is sent),
  2. `event: resume` + `data: { sessionId, seq, from, count }` (`seq` = current seq, `from` = the
     requested `since`, `count` = number of replayed frames),
  3. the missed frames, in `seq` order, as normal named events: `id: <seq>` +
     `event: event` + `data: { seq, event }`.

  Live `message_end` frames are forwarded as-is (they are incremental events, not entry windows),
  so a huge tool result still arrives once on the stream; the following snapshot/entries read
  carries the capped, marked entry (see Entry text cap).

  Otherwise (malformed/absent `since`, `since` ahead of the server, `since` at or below the last
  structure barrier, ring overflow, session went offline) the daemon falls back to the fresh
  snapshot described above — resume is an optimization, never a correctness requirement.
- `snapshot` control events broadcast when a session changes (state/entries refresh, spawn,
  exit) use the default tail (10) and the byte budget; they are also what records the structure
  barrier described above.
- Then live events, each as a **named SSE event `event`** with `id: <seq>` and
  `data: { "seq": number, "event": <ExtensionEvent> }`:
  - `<ExtensionEvent>` uses the **exact extension protocol event shapes** from `PROTOCOL.md`
    (`message_delta`, `message_end`, `tool_start`, `tool_update`, `tool_end`, `state`) — both
    for live extension sessions and for daemon-owned rpc sessions (`sessionId` is the session id).
    `ctx.ui` events are not bridged: removed surface/dialog event types are ignored.
  - Clients ignore events whose `seq <= snapshot.seq` (already reflected in the snapshot).
  - `event: session` + `data: SessionSummary` when the session closes/errors/stops (state offline).
  - `event: ping` + `data: {}` heartbeat every 15s (also acceptable: SSE comment `: ping`).
- Server keeps SSE connections per session; closing one client never affects the session.
  If the daemon-owned rpc child exits, send `event: session` with the updated summary (`source:"history"`,
  `state:"offline"`, `live:false`) and keep the stream open (or close; client reconnects and gets history snapshot).
- Missing session → 404 JSON before opening the stream.

### Session commands

- `POST /api/sessions/:id/command` body `{ "command": string, ...fields }` →
  `{ "ok": true, "data"?: unknown }` or `{ "ok": false, "error": string }`.
  Fields/commands mirror the extension protocol (`PROTOCOL.md`):
  - `prompt`: `{ text, images?: [{mimeType, data}], deliverAs?: "steer"|"followUp", expandPromptTemplates?: boolean }`
  - `abort`, `set_model { provider, modelId }`, `set_thinking { level }`, `compact { customInstructions? }`,
    `new_session`, `reload`, `get_snapshot`, `get_models`, `get_commands`,
    `set_session_name { name }`, `ping`. `compact` acks immediately with
    `{ disposition: "dispatched_unconfirmed" }`; completion arrives as a `snapshot` event.
  - `quit` (internal, sent by `POST /api/sessions/:id/stop` on a `live` session): dispatches
    the hidden `/pi-web-internal-quit` command, whose handler calls `ctx.shutdown()` in the
    terminal pi; the extension acks `{ disposition: "dispatched_unconfirmed" }` and its socket
    closes.
  - `prompt` waits longer than the other commands: 120s, because pi only acks it
    after its prompt preflight succeeds (auto-compaction check + `before_agent_start`
    extensions). A prompt timeout is **not** a failure — the message is already
    queued in pi — so it answers `{ ok:true, data:{ disposition:"pending" } }`
    (clients must not retry; the message arrives later as session events).
  - Live (`owner:"cli"`) sessions: daemon forwards as an extension command (own id) and maps the
    extension `result` to the HTTP response (timeout: prompt 120s, abort/ping 30s, set_model/set_thinking/
    get_models/get_snapshot 30s, compact 10 min; timeout → `{ok:false, error:"timeout"}`, except
    `prompt` → `{ok:true, data:{disposition:"pending"}}`).
  - Daemon-owned rpc sessions: daemon translates to pi `--mode rpc` commands / events; same result shape.
  - **Auto-resume on interaction (P1)**: for a `history` session, commands
    `prompt`, `set_model`, `set_thinking`, `compact`, `new_session`, `reload`, `set_session_name` first
    transparently resume the session (spawn `pi --mode rpc --session <file>` with
    `PI_WEB_DISABLE=1`, wait up to 15s until ready; concurrent commands share one
    in-flight resume) and then execute on the new daemon-owned session; the HTTP
    response is the command result (`spawn_failed` on failure). A resume that outlives
    the 15s wait is not a failure either: the spawn keeps running in the background,
    the command answers `{ ok:true, data:{ disposition:"pending" } }` and is forwarded to
    the session as soon as it is ready (a second attempt would run the prompt twice).
    The client does not call `/resume` explicitly.
    A session that is **live in another pi process** is never resumed: the daemon reads the local
    `pi-status` store (`$XDG_RUNTIME_DIR/pi-status/<pid>.json`) and `pi-telecom` presence records
    (`$XDG_RUNTIME_DIR/pi-telecom/presence/<sessionId>.json`), counting only records whose pid is
    alive (its own pid and its rpc children excluded). Such a session answers
    `{ ok:false, error:"live_elsewhere", pid, message:"live in pi process <pid>" }` instead of
    spawning a second `pi --mode rpc --session <file>` on the same session file; the same check
    makes `POST /api/sessions/:id/resume` answer `409 { ok:false, error:"already_live", pid,
    message:"live in pi process <pid>" }` and makes `prewarm` a no-op. If the session becomes live
    while the resume child is still starting, the child is stopped again and the attempt fails
    with `already_live` (no `daemon` record is registered).
    `get_snapshot` / `get_models` on history still serve read-only without resuming
    (`models: []`); `get_commands` on history → `{ commands: [] }`; `abort` / `ping`
    on history → `{ ok:false, error:"not_live" }` (ping may return ok with pong).
    Other endpoints unchanged.
  - Live (`owner:"cli"`) sessions: daemon forwards as an extension command (own id) and maps the
    extension `result` to the HTTP response (timeout: prompt 120s, abort/ping 30s, set_model/set_thinking/
    get_models/get_commands/get_snapshot 30s, compact 10 min; timeout → `{ok:false, error:"timeout"}`,
    except `prompt` → `{ok:true, data:{disposition:"pending"}}`).
  - Daemon-owned rpc sessions: daemon translates to pi `--mode rpc` commands / events; same result shape.
- `POST /api/sessions/:id/prewarm` (P1): for a `history` session, start the same
  auto-resume in the background (single-flight, idempotent) and return immediately:
  `202 { ok:true, disposition:"starting", starting:true }`. A session that is already live —
  `live`, `daemon`, or live in a terminal pi process (`pi-status` / `pi-telecom` records with an
  alive pid) — answers `200 { ok:true, disposition:"live" }` and spawns nothing.
  Unknown session → 404. Failures are logged; the next command retries/resumes.
  Used by the UI when the composer gets focus/input so a later send is instant.
- `GET /api/sessions/:id/commands` → `{ commands: [{ name, description?, source }] }`:
  live extension → `get_commands`; daemon rpc → RPC `get_commands`; history → `[]`.
- `GET /api/sessions/:id/models` → `{ models: [{provider, id}] }` (shorthand: `get_models`).
- **Idle auto-stop (P1)**: a daemon-owned session that is `idle`, has no command in
  flight and no SSE subscribers for `PI_WEB_IDLE_TIMEOUT_MS` (default 600000 ms,
  `0` disables) is stopped automatically (child stdin EOF → SIGTERM → SIGKILL) and
  returns to `history`. Timers are reset by commands, events and SSE subscribe/unsubscribe.

### Events on the wire (daemon → browser) — same as extension events

- `hello`/`snapshot` from the extension are consumed by the daemon, not forwarded.
- `state`: `{ sessionId, state, compaction, model, thinkingLevel, contextUsage, title, sessionFile }`
  (`compaction` non-null while compacting; `state` is `busy`, reason is
  `manual | threshold | overflow`). `snapshot`/`session` summaries carry the
  same `compaction` field; history/offline sessions have `compaction: null`.
  Live extension: `session_before_compact` → state with compaction;
  `session_compact`/`session_compact_failed` → snapshot (compaction entry) +
  state clearing compaction. RPC: `compaction_start`/`compaction_end` records
  are normalized into the same state events (and `compaction_end` triggers an
  entries snapshot).
- `message_delta`: `{ sessionId, messageTs, contentIndex, kind: "text"|"thinking", delta }`
- `message_end`: `{ sessionId, message }` (AgentMessage)
- `tool_start`: `{ sessionId, toolCallId, toolName, args }`
- `tool_update`: `{ sessionId, toolCallId, toolName, partial }`
- `tool_end`: `{ sessionId, toolCallId, toolName, isError, durationMs? }`
- `result` is consumed by the daemon (not forwarded).
- `ctx.ui` dialogs/surfaces are not bridged (no `ui_prompt`, `notice`, `status`,
  `widget`, `header`, `footer`, `window_title`, `editor_text` events).

Daemon-owned rpc sessions: translate pi `--mode rpc` stdout JSONL per
`docs/rpc.md`, `docs/json.md`, `docs/rpc-commands.md`, `docs/rpc-extension-ui.md` into the
above shapes (assistant stream deltas → `message_delta`, `message_end` → `message_end`,
tool events → `tool_*`, `agent_start`/`agent_settled` + model/thinking changes +
`compaction_start`/`compaction_end` → `state`; RPC `extension_ui_request`
records are ignored — `ctx.ui` is not bridged).

## Plugins

pi-web is a plugin host: the web page is composed from fixed slots and local
plugins. Plugins are discovered from:

1. `<agentDir>/extensions/*/pi-web/plugin.json`
2. `<dataDir>/plugins/*/plugin.json`
3. each colon-separated root in `PI_WEB_PLUGINS_DIRS` (`<root>/*/plugin.json`)

Each plugin is a directory with a plain JSON `plugin.json` manifest and optional
`server.ts|js` (trusted Node facet loaded by the daemon) and `web.tsx` → built
`web.js` (browser ES module using the host's shared React via an import map).
The full manifest schema, server/web `ctx` APIs, slots (`sidebar.actions`,
`sidebar.left`, `sidebar.right`, `composer.status` in v1), shared React rules,
lifecycle, versioning and trust model are specified in
[`PIWEB_PLUGIN_SPEC.md`](PIWEB_PLUGIN_SPEC.md).

Plugin HTTP API (all cookie/Bearer authenticated):

- `GET /api/plugins` → `{ plugins: [{ name, version, title, description?, icon?, enabled, loaded, error, hasServer, hasWeb, web? }] }`
- `GET /api/plugins/:name/web/*` → plugin static assets (web facet bundle; traversal and manifest/server files rejected)
- `POST /api/plugins/:name/rpc/:method` → `{ ok: true, data }` or `{ ok: false, error, message? }`
- `GET /api/plugins/:name/events/:stream?…` → SSE named events from the plugin server facet + `ping` heartbeats

The old `panels/` descriptor + `pi-panel/sidebar@1` NDJSON frame protocol and its
`/api/panels*` routes were removed in v1; pi-panel now ships a normal plugin in
`~/.pi/agent/extensions/pi-panel/pi-web/`.

## Daemon internals (implementation guidance, not wire contract)

- **Single process** Node 22+/TS (Node 26 native TS is fine; erasable TS syntax only, no build
  step), zero runtime npm dependencies (Node built-ins only; HTTP + SSE instead of WebSocket).
  `server/package.json` with `"type": "module"`, `"bin": { "pi-web": "./bin/pi-web.js" }` (bin
  wrapper imports `../src/cli.ts`), no `dependencies`.
- **Extension UDS server**: listen on the shared runtime socket (0700 dir / 0600 socket); create
  and remove on start/stop; handle NDJSON per `PROTOCOL.md` (hello proto check → optional
  `result{ok:false,error:"unsupported_proto"}` and close; snapshot/events/results; commands carry
  ids; `session_mismatch` from extension handled; superseding connection for same sessionId
  replaces old; on close mark offline/history).
- **Session registry**:
  - `live` map from extension connections (metadata from hello, snapshot from snapshot message,
    state/events updates).
  - `daemon` sessions: spawn `pi --mode rpc` children with env `PI_WEB_DISABLE=1` (extension off
    in those children; daemon speaks RPC JSONL itself). Resume uses `--session <abs file>`, new
    uses cwd. Capture stdout JSONL events and normalize to wire events; stdin commands for
    prompt/steer/follow_up/abort/set_model/set_thinking/compact/get_state/get_messages/
    get_available_models; ignore `extension_ui_request` (no ctx.ui bridge). On exit mark
    offline/history.
  - `history` index: scan pi sessions root with stat-based cache (size+mtime), parse session
    header (id/cwd/timestamp), count messages, title from session name entry (see
    `session-format.md` — `SessionInfoEntry`/info entries) or first user message preview;
    lazily parse full entries/branch on `GET /api/sessions/:id` or `/entries`; a small LRU
    branch cache keyed by `(sessionFile, size, mtimeMs)` (max 8, invalidated by stat) avoids
    re-reading the whole JSONL for successive page requests. `HistoryIndex.list()` shares one
    in-flight scan between concurrent callers and reuses its result for ~1s
    (`DEFAULT_LIST_CACHE_MS`, `listCacheMs: 0` disables), so polling browsers do not each trigger
    a full rescan; the daemon also warms the index once in the background at startup
    (`historyPrewarm: false` skips it). Full `record.entries` stays in memory for live/daemon
    sessions (snapshots slice a tail window at emission time only).
  - Per-session `seq` counter (starts at 1; snapshot.seq = current; every emitted event ++), plus a
    bounded per-session ring buffer of recent `{seq, event}` frames (`STREAM_RESUME_MAX_EVENTS =
    200`, `STREAM_RESUME_MAX_BYTES = 4 MiB`) backing `?since=` / `Last-Event-ID` resume, and a
    per-session structure barrier (`seq` of the last broadcast snapshot) that forces reconnects
    with an older watermark to take a fresh snapshot. The ring is dropped on every structural
    refresh and when the session goes offline/handoff/rekey.
  - Coalesce/throttle `tool_update` frames only if needed; do not drop `message_delta`.
- **Plugin host**: discover plugin manifests (see `PIWEB_PLUGIN_SPEC.md`), validate `piWeb.api`
  compatibility, dynamically import each server facet (`activate(ctx)`), isolate failures, keep
  RPC handlers and SSE stream handlers per plugin, dispose registrations in reverse order on
  shutdown; serve plugin web assets/RPC/SSE under authenticated `/api/plugins/*` routes (see
  `server/src/plugins.ts`).
- **Static frontend**: serve `web/dist` (CLI `--web-dir` / `PI_WEB_WEB_DIR` override; default
  `path.resolve(import.meta.dirname, "../../web/dist")` relative to `server/src`). SPA fallback
  to `index.html` for non-`/api` GETs; `Cache-Control: no-cache` for index.html, immutable for
  hashed assets. If dist is missing, return a friendly 503 page/message telling how to build.
- **Shutdown**: SIGINT/SIGTERM → stop accepting, close SSE/UDS sockets and dispose plugins, stop daemon-owned
  rpc children (stdin EOF + SIGTERM), remove socket/lock/pid files.
- **Logging**: timestamped lines to stdout/stderr + dataDir `pi-web.log` when daemonized; ring of
  recent logs for `pi-web logs`; never log passwords/cookies/tokens. Redact secrets? optional v1.

## CLI `pi-web`

Installed via npm (`bin: pi-web`) or run as `node ~/.pi/agent/extensions/pi-web/server/src/cli.ts`.
Also expose `server/bin/pi-web.js` (`#!/usr/bin/env node`, `import "../src/cli.ts"`) so the
subagent tests can invoke `node bin/pi-web.js ...`.

Commands:

- `pi-web start [--port N] [--host H] [--web-dir PATH] [--no-open] [-d|--daemon] [--password PW]`
  - default: foreground; prints URL + auth hint; opens browser only if not `--no-open`/CI and
    `xdg-open`/`open` exists (best-effort, failures ignored).
  - `-d/--daemon`: spawn detached child (`start --no-open`), logs to `<dataDir>/pi-web.log`, wait
    for `/api/health` up to ~10s, print URL/pid; exit 0. If already running print URL.
  - `--password` (or env `PI_WEB_PASSWORD`): set/override password for this run; if no stored hash
    and none given: generate random password, print once.
- `pi-web status` → prints running/stopped, pid, URL, port, version; exit 0 running / 1 not running.
- `pi-web stop` → SIGTERM pid from pid file (verify it's a pi-web process by health endpoint
  first, if reachable), wait up to 5s then SIGKILL; removes stale pid/socket files; exit 0 if stopped/already stopped.
- `pi-web logs [-n N] [-f]` → tail `<dataDir>/pi-web.log` (default 100 lines; follow optional).
- `pi-web set-password [password]` → generate or set password (scrypt hash into `server.json`,
  0600); prints the password when generated; notes daemon restart needed if running.
- `pi-web service install|uninstall|status` → Linux systemd user unit
  `~/.config/systemd/user/pi-web.service` (ExecStart=`<node> <abs cli> start --no-open`,
  `Environment=XDG_RUNTIME_DIR=/run/user/%U` when not present, `Restart=on-failure`,
  `WorkingDirectory=<home>`, `[Install] WantedBy=default.target`), then `systemctl --user
  daemon-reload` and `enable --now` best-effort with clear messages; macOS launchd plist
  `~/Library/LaunchAgents/com.pi-web.plist`; other platforms: clear "unsupported" message.
  Unit/plist content generated by pure functions testable without touching the system.
- `pi-web doctor` → checks: node version, data/runtime dir perms, socket not conflicting,
  web dist present, `pi` binary on PATH, port free/healthy if running; prints PASS/WARN/FAIL lines.
- `pi-web version` / `--version` → `pi-web <version>`.
- `pi-web open` → print URL (and open best-effort).

Global flags: `--port`, `--host`, `--web-dir`, `--data-dir` accepted where sensible; env as above.
Testability: CLI must honour `PI_WEB_DATA_DIR`, `PI_WEB_SOCKET`, `PI_WEB_PORT` and support
`--no-open`, and must not require a real TTY.

## Frontend (`~/.pi/agent/extensions/pi-web/web/`)

React + TypeScript + Vite, no pi-web-ui library. Layout: login → app shell with
left sidebar (plugin slots `sidebar.actions` button row + `sidebar.left` workspace),
main chat area, and an optional right-hand dock panel (plugin slot
`sidebar.right`, opened by a plugin through `host.panel`).
Plugin web facets are dynamically imported from `/api/plugins/:name/web/...` and register
React components into host slots; bare `react` / `react/jsx-runtime` / `react-dom` /
`react-dom/client` resolve through the document import map to the host's shared React
platform (`/sdk/*.js`). Use only the HTTP/SSE API above (cookie auth, EventSource).
Details are in `PIWEB_PLUGIN_SPEC.md` and `web/README.md`.
