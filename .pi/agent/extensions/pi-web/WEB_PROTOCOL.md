# pi-web web protocol v1 (daemon ↔ browser / CLI / plugins)

Status: draft, v1 — **CLI Live only** (daemon + tmux CLI launcher + React frontend synced).
Companion to `PROTOCOL.md` (extension ↔ daemon).

- **Extension ↔ daemon**: `PROTOCOL.md` (NDJSON over `$RUNTIME/pi-web/agent.sock`).
- **Daemon ↔ browser**: HTTP + SSE on the configured hostname (default `0.0.0.0`) and port (this file).
- **Plugins (extensions)**: local plugin manifests + server/web facets (see `PIWEB_PLUGIN_SPEC.md`).

All names are `pi-web` (no `pi-webui` / `pi-web-control` / `pi-web-ui`).

## CLI Live only

pi-web is a **web host + live-session registry**: every session is a `pi` CLI/TUI process that
loads the pi-web extension and connects to the daemon's UDS (`$RUNTIME/pi-web/agent.sock`).
Nothing is kept for compatibility — the daemon-side rpc mode and on-disk history browsing were
**deleted**:

- **daemon-owned `pi --mode rpc` sessions**: `POST /api/sessions/new`,
  `POST /api/sessions/:id/resume`, `POST /api/sessions/:id/prewarm`,
  `POST /api/sessions/:id/stop`, idle auto-stop (`PI_WEB_IDLE_TIMEOUT_MS`), auto-resume on
  interaction, `source: "daemon"`, `owner: "daemon"`, `live_elsewhere`,
  `not_daemon_owned`, `spawn_failed`. `server/src/rpc-session.ts` and
  `server/test/rpc-session.test.ts` are deleted.
- **on-disk history browsing**: `source: "history"` rows, offline summaries
  (`state: "offline"` entries produced by the registry) and history snapshots/entries.
  `HistoryIndex` stays: a live record is enriched from its session file until the extension's
  first snapshot, and the import routes below list on-disk sessions with `HistoryIndex.list()`.

What the daemon does:

- HTTP + SSE, the extension UDS hub, the plugin host, `/api/health`, auth, the single-instance
  lock, entry pagination/truncation and the SSE resume ring;
- **starts pi CLI sessions in tmux** (`POST /api/cli`, `POST /api/sessions/import`),
  **switches a live CLI to another session** (`POST /api/sessions/:id/resume-into`) and
  **closes a live session through the extension** (`POST /api/sessions/:id/close`);
- **lists on-disk sessions** for the import dialog (`GET /api/sessions/importable`).

`tmux` is **required** for the launcher: there is no rpc fallback and no Windows fallback. When
the `tmux` binary cannot be run the routes answer `503 { ok:false, error:"tmux_unavailable" }`.

The React frontend (`web/`) uses the routes below and no longer calls the removed routes
(`/api/sessions/new`, `/resume`, `/prewarm`, `/stop`): **Start CLI** → `POST /api/cli`,
**Import** → `GET /api/sessions/importable` + `POST /api/sessions/import`, **Switch
session** (resume into a live CLI) → `POST /api/sessions/:id/resume-into`, **Close
session** → `POST /api/sessions/:id/close`. Those four removed routes are not implemented at
all: `/api/sessions/new` falls through to the `/api/sessions/:id` routes (so `POST` → `405
{ ok:false, error:"method_not_allowed" }`), and `…/:id/resume|prewarm|stop` hit the unknown
action fallback → `404 { ok:false, error:"not_found" }` (see `http.test.ts`).

`GET /api/sessions` lists the live + starting sessions only. The web client polls it on a
6s timer (`SESSION_POLL_MS`), but a tick is skipped while fewer than `STREAM_OPEN_POLL_MS`
(20s) have passed since the last poll **and** the selected session's SSE stream is open —
the stream already pushes `session`/`snapshot`/`event` frames, so the list poll is only a
safety net there. In practice that means one poll per 6s tick without a stream (or with no
session selected), and roughly every 24s while a stream is open (the first 6s tick that
falls outside the 20s window). `source:"starting"` placeholders are shown as
`starting`/“Starting pi CLI…” and are never auto-selected or streamed.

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
- `PI_WEB_DATA_DIR`, `PI_WEB_SOCKET` (socket path, must match extension), `PI_WEB_SESSION_DIR` (explicit pi sessions root), `PI_WEB_WEB_DIR` (static frontend dir), `PI_WEB_PI_BIN` (the `pi` binary the CLI launcher starts; default `pi`; tests/dev override), `PI_WEB_DISABLE` (consumed by the extension, not the daemon), `PI_WEB_PLUGINS_DIRS` (colon-separated extra plugin roots)
- `PI_WEB_CLI_CWD_ROOTS` — directories `POST /api/cli` (and the implicit cwd of an import) may
  point at: `path.delimiter`-separated absolute paths, or the special value `any` to lift the
  restriction. Default `[$HOME]`. Relative entries are ignored; an empty/invalid list falls back
  to `$HOME`. See *CLI launcher (`tmux`)*.

Env vars the daemon **exports into every CLI it launches** (not read by the daemon):
`PI_WEB_SOCKET=<its own socket path>` (so the launched pi's extension connects to this daemon)
and `PI_WEB_LAUNCH_TOKEN=<random token>` (echoed by the extension in `hello.launchToken` so the
launch can be correlated).

Pi sessions root (session files are read for live-session metadata and for the import list):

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

Compression: non-streaming responses (JSON API payloads and static / plugin asset files) are sent
with `Content-Encoding: gzip` when the request's `Accept-Encoding`
allows gzip and the uncompressed body is between 1 KiB and 8 MiB (`server/src/compress.ts`;
text-ish content types only). SSE streams (`text/event-stream`) are never compressed — a gzip
stream buffers and would delay or break the incremental frames. Clients that send no
`Accept-Encoding` (or `gzip;q=0`) get identity encoding, so this is transparent to existing
clients. **Both** branches carry `Vary: Accept-Encoding` for any response that was negotiable
(every JSON payload; static/plugin files with a compressible content type) — also when the
outcome is identity because the body was below 1 KiB, above 8 MiB or `gzip` was refused — so a
shared cache never serves an identity body to a gzip-capable client (or the reverse).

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
  source: "live" | "starting",     // "starting" = a launch in flight (placeholder)
  live: boolean,                   // extension attached right now (false for starting)
  state: "busy" | "idle" | "offline",
  compaction: { reason: "manual" | "threshold" | "overflow" } | null,
  owner: "cli" | "daemon" | null,  // always "cli" for a live session
  model: { provider: string, id: string } | null,
  thinkingLevel: string | null,
  contextUsage: { tokens: number | null, window: number, percent: number | null } | null,
  pid?: number,                    // the pi CLI process behind the extension
  launchToken?: string,            // only on `source:"starting"` placeholders
  error?: string | null
}
```

- `source`:
  - `"live"` — a pi CLI/TUI process bridged through the `pi-web` extension (`owner: "cli"`).
  - `"starting"` — a **launch placeholder**: a tmux CLI window was just created by
    `POST /api/cli` / `POST /api/sessions/import` and the daemon is waiting for that pi's
    extension `hello` (matched by `hello.launchToken`, else by session file). While it lasts it
    is listed with `live:false`, `state:"idle"`, `launchToken` (and `cwd`, `project`, `title`,
    `id` = the imported session id, or the window label `cli-<token8>` for a fresh CLI). It is
    **replaced** by the live summary when the hello arrives, and removed on `launch_timeout`,
    `window_died` or any launch failure. `GET /api/sessions/:id` never serves a placeholder
    (`404`), so a client must not treat it as a session id.
  - the daemon-owned rpc child (`"daemon"`) and disk-only (`"history"`) sources were removed (see
    *CLI Live only*). `state: "offline"` is no longer produced by the server: a session that
    disconnects is simply gone (unknown id → 404).
- `GET /api/sessions` → `{ sessions: SessionSummary[] }` (sorted: busy first, then updatedAt desc).
  **Live + starting only** — a session file on disk is not listed (use
  `GET /api/sessions/importable`).
- ~~`POST /api/sessions/new`~~, ~~`POST /api/sessions/:id/resume`~~,
  ~~`POST /api/sessions/:id/prewarm`~~, ~~`POST /api/sessions/:id/stop`~~ — **removed** (CLI Live
  only). No handler exists for them any more: `/api/sessions/new` is parsed as a session id, so
  `POST` answers `405 { ok:false, error:"method_not_allowed" }` and `GET` answers
  `404 { ok:false, error:"not_found" }`; the other three are unknown actions under
  `/api/sessions/:id/*` → `404 { ok:false, error:"not_found" }` (same for `GET`).
  Starting/importing/closing a CLI session is done by the routes in *CLI launcher (`tmux`)*
  below.
- `GET /api/sessions/:id?tail=<n>` → `{ session: SessionSummary, snapshot: SessionSnapshot }`; `404` unknown.
  The snapshot's `entries` is the tail window of the active branch (see Entry pagination below);
  `?tail=<n>` selects that window (default **10**, clamped to `1..80`). Older entries come from
  `GET /api/sessions/:id/entries`.
- `GET /api/sessions/:id/entries?before=<cursor>&limit=<n>` → `SessionEntriesPage`; see Entry pagination below.
- `GET /api/sessions/:id/entries/:entryRef/full` → `SessionEntryFull`
  (`{ sessionId, entryRef, entry, entryBytes }`): the FULL, untruncated entry behind a truncation
  marker's `entryRef` (the raw entry `id` is accepted too), for live sessions and read-only
  (no byte budget, no `seq` bump, no SSE frame).
  Unknown session → `404 { ok:false, error:"not_found" }`; unknown ref →
  `404 { ok:false, error:"entry_not_found" }`; an entry above `MAX_ENTRY_FULL_BYTES = 16 MiB` →
  `413 { ok:false, error:"entry_too_large" }`. See Entry text cap below.
- `DELETE /api/sessions/:id` — optional v1 (delete file via trash/rm only for non-live); may be omitted.
- `POST /api/sessions/:id/focus` → `200 { ok:true, live:boolean, notified:boolean }`;
  the browser UI is looking at this session (see *Web focus* below).

SessionSnapshot (live sessions only):

```ts
{
  id: string,
  source: "live",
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
  queue?: { steering: string[], followUp: string[] }, // pending steer/follow-up mirror (display only; see Pending queue); always emitted by this daemon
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
and all snapshots broadcast on state/compaction/branch changes) emits `entriesTruncated`,
`entriesBefore`, `entriesStart`, `entryCount` and `usage`.

Snapshot trimming: `entries` is the tail window of the active branch (root → leaf order):

- **`tail`** (query `?tail=<n>`) selects how many of the newest entries the window may carry.
  Default `DEFAULT_SNAPSHOT_TAIL_ENTRIES = 10` when absent, invalid or `<= 0`; clamped to
  `1..MAX_SNAPSHOT_TAIL_ENTRIES = 80`. The full branch is returned when it is shorter than the
  window. Snapshots **broadcast** over SSE (state/compaction/branch changes) always use the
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

The server retains the full active branch of every live session in memory, so older entries can
always be paged in. (There is no history branch reader any more: an unknown or disconnected
session answers `404`.)

> **Default change (backward compatibility note).** The snapshot tail default was
> `DEFAULT_ENTRY_PAGE_SIZE = 80` in earlier revisions and is now `10`, and the byte budget was
> added. Clients that do not pass `?tail=` receive a much smaller tail; older daemons ignore
> `?tail=` and keep sending up to 80 entries. Clients that already consume
> `entriesTruncated`/`entriesBefore`/`entriesStart` (and have a “load older” path) need no change —
> they simply start from a smaller window. `DEFAULT_ENTRY_PAGE_SIZE = 80` still applies to
> `GET /api/sessions/:id/entries` (tail page and older pages).

#### Entry pagination (`GET /api/sessions/:id/entries`)

Fetches older pages of the active branch of a live session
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
- Page requests are read-only: they do NOT increment `seq` or emit SSE frames.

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

Only the responses are capped: the daemon's registry keeps the full entries of every live
session in memory, so nothing is lost server-side.

**Live `message_end` frames use the same cap.** The cap is not limited to snapshot/page
windows: when the extension reports a live `message_end` whose message would be capped
(`toolResult` `content`/`details`, `bashExecution` `output`), the daemon stores the FULL entry
in its record (that is what `/entries` and `/entries/:entryRef/full` serve) and forwards the
**capped** message on the SSE frame, with the same marker as sibling fields of `message`:

```ts
{
  type: "message_end", sessionId, message,
  truncated: true, originalBytes, keptBytes,
  entryRef // same construction as a snapshot entry → identical ref for the same entry
}
```

The marker fields are **absent** (the frame keeps its exact previous shape) whenever nothing was
capped — which is always the case for `assistant`/`user`/`custom` messages: 方案 A only cuts
tool-result and bash-execution text, never assistant text (assistant text is accumulated
client-side from `message_delta` and would otherwise lose its tail). The capped entry gets the
next synthetic entry id `w<N>`, so its `entryRef` is computed from that id and matches the ref
the following snapshot/page uses for the same entry. One side effect: a capped live frame is
bounded to ~32 KiB of text, so huge tool results no longer flood the SSE stream or the resume
ring (`STREAM_RESUME_MAX_BYTES`). The daemon keeps a bounded (32 entries / 8 MiB) fallback copy
of the capped live entries whose full size fits `MAX_ENTRY_FULL_BYTES` (a bigger entry could
not be served by `/full` anyway — it would be a `413`), so `/full` still resolves if a
structural snapshot replaces the live entries before the browser expands them.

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

- Same live-session lookup as the other session routes, cookie auth, `GET` only.
- Read-only: no `seq` increment, no SSE frame, and **no** byte budget (the whole entry is
  returned).
- Errors: unknown session → `404 { ok:false, error:"not_found" }`; unknown `entryRef` →
  `404 { ok:false, error:"entry_not_found" }`; an entry larger than
  `MAX_ENTRY_FULL_BYTES = 16 MiB` → `413 { ok:false, error:"entry_too_large" }` (the daemon
  refuses instead of buffering an unbounded response).

Live `message_end` SSE frames carry the capped text plus the 方案 A marker (see *Entry text
cap* above): a huge tool result arrives as a ~32 KiB prefix with `truncated`/`originalBytes`/
`keptBytes`/`entryRef` next to `message`, so the UI shows the same collapsed hint and loads the
rest through `GET /api/sessions/:id/entries/:entryRef/full`. Frames that were not capped carry
no marker fields at all.

#### Pending queue (steer / follow-up mirror)

While a turn is running, pi queues messages the user sends: `steer` (delivered into the current
turn) and `followUp` (delivered once the turn ends). pi-web shows that queue above the composer,
as a **mirror** of pi's queue in pi's own `queue_update` shape:

```ts
{ steering: string[], followUp: string[] }   // the WHOLE queue, oldest first
```

How it reaches the browser:

- `snapshot.queue` — present on every server-built snapshot (`GET /api/sessions/:id`, SSE
  `snapshot` frames); `{ steering: [], followUp: [] }` when nothing is queued. A snapshot from an
  older extension carries no queue → the daemon treats it as empty (never a phantom).
- `event: event` with `{ seq, event: { type: "queue", sessionId, steering, followUp } }` — sent
  whenever the queue changes (idempotent: unchanged queues emit nothing). It goes through the
  ordinary `seq` / resume ring, so reconnect replay and the structure barrier apply unchanged; a
  dropped ring frame falls back to the snapshot's `queue`.
- Each list is bounded (max 20 items, each cut to 512 characters). Queue text is **display
  only**: never send it back, never treat it as the authoritative message.

**pi 1.12.0 does not expose its queue to extensions.** `queue_update` is an `AgentSession`
session event (it reaches `session.subscribe` listeners and RPC mode), it is not in the extension
event union, and `ExtensionContext` only offers `hasPendingMessages(): boolean`. pi-web
therefore mirrors the queue extension-side and emits it in the same `{ steering, followUp }`
shape (PROTOCOL.md "Pending queue"): it records an `input` event that carries a
`streamingBehavior`, dequeues on the delivered user `message_start`, and clears the mirror when
`hasPendingMessages()` reports an empty queue after a short grace window.

Known limits of the mirror (do not read it as an exact count):

- pi tells extensions only *whether* something is pending, never what or how many, so items can
  only be inferred; a template/skill text that expands differently cannot be dequeued by text and
  lingers until the `hasPendingMessages()` correction clears it.
- Interactive pi collects input during compaction in its own buffer before it reaches a session
  prompt, so such messages appear in the mirror only once pi actually accepts them.
- Another extension that swallows an input (`action: "handled"`) still gets recorded first; the
  negative correction clears it on the next event.
- There is no source tag (terminal / web / image): the mirror keeps pi's shape.
- The 20-item display cap: the extension mirror does not limit how many messages it tracks,
  while the daemon keeps only the oldest 20 items per list (`MAX_QUEUE_ITEMS`), so a longer
  queue is silently cut in the strip. The strip is one `role="status"` region, so it is
  announced as a polite whole-strip update rather than per item.
- With no pi event at all for a long time, a stale entry can survive until the next event.
- `Esc` / dequeue in the terminal (`clearQueue()`) emits no extension event; the mirror drains on
  the next event that follows the grace window.

Read-only: pi-web never sends `clear_queue` (the daemon has no such command) and offers no
"cancel queued message" action.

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
  - the session is currently live (connected to this daemon), and
  - `since` is a non-negative integer `<= current seq`, and
  - `since` is **above the session's structure barrier**: every broadcast `snapshot` that
    (re)establishes the branch (extension `hello`/`tree`/`compact`/`request`) is recorded as a
    barrier at the `seq` current at that moment, even though it does not advance `seq`. A
    watermark at or below it cannot prove the cached branch is still current (compaction
    shrinks the branch, a tree switch rewrites it), so such a
    reconnect gets a fresh snapshot. Event watermarks after the barrier resume normally; and
  - either `since === current seq` (nothing missed) or the ring still holds `since + 1`.

  On success it sends, in order:
  1. `event: session` + `data: SessionSummary` (current summary; no snapshot is sent),
  2. `event: resume` + `data: { sessionId, seq, from, count }` (`seq` = current seq, `from` = the
     requested `since`, `count` = number of replayed frames),
  3. the missed frames, in `seq` order, as normal named events: `id: <seq>` +
     `event: event` + `data: { seq, event }`.

  Live `message_end` frames carry the 方案 A marker when their text was capped (see *Entry text
  cap*); the replayed frames are byte-identical to the ones the ring dropped them into.

  Otherwise (malformed/absent `since`, `since` ahead of the server, `since` at or below the last
  structure barrier, ring overflow, unknown session) the daemon falls back to the fresh
  snapshot described above (unknown session → `404`) — resume is an optimization, never a
  correctness requirement.
- `snapshot` control events broadcast when a session changes (state/compaction/branch changes)
  use the default tail (10) and the byte budget; they are also what records the structure
  barrier described above.
- Then live events, each as a **named SSE event `event`** with `id: <seq>` and
  `data: { "seq": number, "event": <ExtensionEvent> }`:
  - `<ExtensionEvent>` uses the **exact extension protocol event shapes** from `PROTOCOL.md`
    (`message_delta`, `message_end`, `tool_start`, `tool_update`, `tool_end`, `state`, `queue`)
    (`sessionId` is the session id).
    `ctx.ui` events are not bridged: removed surface/dialog event types are ignored.
  - Clients ignore events whose `seq <= snapshot.seq` (already reflected in the snapshot).
  - `event: session` + `data: SessionSummary` on state/message_end updates.
  - `event: ping` + `data: {}` heartbeat every 15s (also acceptable: SSE comment `: ping`).
- Server keeps SSE connections per session; closing one client never affects the session.
  When a pi's extension disconnects, its live record is dropped (no offline summary is emitted)
  and the stream is left open: a pi that reloads reconnects with the same session id and keeps
  streaming (`resume` degrades to a fresh snapshot because the ring is dropped).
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
  - `quit` (internal, sent by the registry's `stopSession()` / `closeSession()`, i.e.
    `POST /api/sessions/:id/close`): dispatches
    the hidden `/pi-web-internal-quit` command, whose handler calls `ctx.shutdown()` in the
    terminal pi; the extension acks `{ disposition: "dispatched_unconfirmed" }` and its socket
    closes. A pi that does not acknowledge or does not disconnect within 5s fails with
    `quit_failed` (`500`) and the session stays live; a socket that closes while the ack is in
    flight counts as closed.
  - `prompt` waits longer than the other commands: 120s, because pi only acks it
    after its prompt preflight succeeds (auto-compaction check + `before_agent_start`
    extensions). A prompt timeout is **not** a failure — the message is already
    queued in pi — so it answers `{ ok:true, data:{ disposition:"pending" } }`
    (clients must not retry; the message arrives later as session events).
  - Live (`owner:"cli"`) sessions: daemon forwards as an extension command (own id) and maps the
    extension `result` to the HTTP response (timeout: prompt 120s, abort/ping 30s, set_model/set_thinking/
    get_models/get_commands/get_snapshot 30s, compact 10 min; timeout → `{ok:false, error:"timeout"}`,
    except `prompt` → `{ok:true, data:{disposition:"pending"}}`).
  - Unknown or non-live session → `404 { ok:false, error:"not_found" }`.
  - ~~Daemon-owned rpc sessions~~ and **auto-resume on interaction (P1)** were **removed** (CLI
    Live only): a command is never forwarded to a session the daemon does not have a live
    extension connection for, and nothing is spawned on demand by the command route. The
    `live_elsewhere` / `spawn_failed` answers no longer exist; the `pi-status` / `pi-telecom`
    presence probe (`session-presence.ts`, `SessionRegistry.findForeignLive`) is used by the CLI
    launcher / import / resume-into routes, which refuse to start a second pi on a session file
    that is already open elsewhere (`409 already_live` + the other pi's `pid`).
  - `switch_session { file }` is accepted on this route too (same semantics as the internal
    command below; `POST /api/sessions/:id/resume-into` is the validated entry point).
- ~~`POST /api/sessions/:id/prewarm`~~ — **removed** (CLI Live only).
- `GET /api/sessions/:id/commands` → `{ commands: [{ name, description?, source }] }`:
  live extension → `get_commands`; unknown / non-live session → `404`.
- `GET /api/sessions/:id/models` → `{ models: [{provider, id}] }` (shorthand: `get_models`).
- ~~**Idle auto-stop (P1)**~~ — **removed** (CLI Live only): pi processes are never stopped by
  the daemon on a timer, and `PI_WEB_IDLE_TIMEOUT_MS` / `DEFAULT_IDLE_TIMEOUT_MS` are gone.

### Web focus (`POST /api/sessions/:id/focus`)

The browser's **only** way to say "a human is looking at this session". The daemon keeps one
process-wide `webFocusSessionId` (there is one human; the last interaction wins), moves it, and
notifies the affected extensions with the `web_focus` notification of `PROTOCOL.md`
(no `id`, never answered):

- the previously focused live session (if any, and if it differs) gets
  `{ type:"web_focus", sessionId, focused:false }` **first** —
- then the target, when it is a connected live session, gets
  `{ type:"web_focus", sessionId, focused:true }`.

```
POST /api/sessions/:id/focus      (no body; ignored if present)
200 { ok:true, live:true,  notified:true }   target notified (frame written to its socket)
200 { ok:true, live:true,  notified:false }  same session again within 500 ms (deduped), or the
                                            frame could not be written (connection gone mid-call)
200 { ok:true, live:false, notified:false }  target is a `source:"starting"` placeholder, or a live
                                            record whose extension connection is closed/missing
404 { ok:false, error:"not_found" }          unknown id
405 { ok:false, error:"method_not_allowed" } non-POST
```

- **Dedupe**: repeating the call for the same session within
  `WEB_FOCUS_DEDUPE_MS = 500` sends no frame (double clicks); past the window, or after moving
  away and back, it is sent again — re-focusing an already focused session is another sign of
  attention (it clears a `done` marker in `pi-status`).
- Focusing an unknown/starting id still blurs the previously focused session and then clears the
  pointer (nothing is web-focused afterwards); the unknown id itself still answers `404`.
- The pointer is also cleared by a handoff of that session (`hello.handoff.previousSessionId`),
  by `shutdown()` and by a daemon restart. A plain extension disconnect
  (`handleExtensionClose`) **keeps** it, so a pi that reloads and reconnects is still blurred
  when the browser moves away.
- Nothing is broadcast to browsers: no SSE frame, no state change, no store write.
- **Never inferred**: the daemon does not derive focus from `prompt`, `get_snapshot`, the
  session stream or the 6 s poll, so plugin/automation prompts cannot clear a `done` marker.
- **Known limits** (accepted for v1): the dedupe window is daemon-side and keyed on the session
  id, so a pi that `/reload`s (reconnect inside 500 ms of the last focus of that session) can
  have the next click deduped and never learn about it — harmless, the session simply stays
  focused and the following click (>500 ms) still clears `done`; one process-wide pointer means
  multiple browser tabs/clients follow the last interaction; the browser never sends a blur on
  tab close/hide or page refresh (a stale `webFocused` only keeps that session composed as
  focused — it never blocks a state transition or marks a session `done`).

**Frontend trigger rules** (`web/src/focus.ts` `reportWebFocus(id, origin, send)` — it only
reports when `origin === "user"` and the id is non-empty; failures are swallowed):

| gesture | reported? | where |
|---|---|---|
| clicking a session in the sidebar (also the already-selected one, mobile drawer) | ✅ | `Sidebar` `onSelect` → `handleUserSelect` → `selectSession(id, "user")` |
| a plugin's `ctx.host.openSession(id)` | ✅ | `openSessionForAgent` → `selectSession(id, "user")` |
| the **Open** button of a `live` row in the import dialog | ✅ | `handleOpenImportableSession` → `selectSession(id, "user")` |
| sending from the composer (Enter / send button, slash commands and `!` included) | ✅ | `handleSend` |
| restoring `pi-web.selectedSession` on page load | ❌ | never calls `selectSession` |
| handoff follow, Start CLI, import, resume-into, `/new`, live-elsewhere re-attach | ❌ | programmatic `selectSession(id)` |
| SSE reconnect, `streamEpoch`, `/api/sessions` poll, snapshot/event frames | ❌ | no focus call |
| tab hidden/visible, page refresh, closing the tab | ❌ | no blur is ever sent from the browser |

The report is fire-and-forget (`void reportWebFocus(...)`) and happens **before** the
`selectedRef.current === id` early return in `selectSession`, so clicking the current session
counts again. `web/src/focus.test.ts` asserts this wiring against `App.tsx` (which call sites
pass `"user"`) next to the pure `reportWebFocus` cases.

### CLI launcher (`tmux`)

Every CLI session the daemon starts lives in the **shared tmux session `pi-web`**: one window per
session, `new-session -d -s pi-web -n <label> …` when that tmux session does not exist yet and
`new-window -t pi-web: -n <label> …` otherwise. The argv is built as a plain argument vector
(never a shell): `-e K=V` env pairs always come **before** the pi command argv and the window
target uses the trailing-colon form `-t pi-web:`; the window label (`cli-<8 hex>`) is restricted
to `[A-Za-z0-9._-]{1,40}`. The daemon exports `PI_WEB_SOCKET=<its socket>` and
`PI_WEB_LAUNCH_TOKEN=<token>` so the launched pi connects back to this daemon and its `hello`
carries `launchToken` (see `PROTOCOL.md`). `pi <…> [--session <file>] [--name <name>]` is
`PI_WEB_PI_BIN` (default `pi`).

All five routes are authenticated like the rest of `/api/sessions`, are **JSON POST** (except the
importable list) and answer `{ ok:false, error:"code", message?, … }` on failure.

| method + path | body | success |
|---|---|---|
| `GET /api/sessions/importable?q=&limit=` | — | `200 { ok:true, sessions: ImportableSession[] }` |
| `POST /api/sessions/import` | `{ id }` | `200 { ok:true, already:boolean, session: SessionSummary }` |
| `POST /api/cli` | `{ cwd }` | `200 { ok:true, session: SessionSummary }` |
| `POST /api/sessions/:id/close` | — | `200 { ok:true, closed:"live" }` |
| `POST /api/sessions/:id/resume-into` | `{ target }` | `200 { ok:true, already:boolean, session: SessionSummary }` |

**`GET /api/sessions/importable`** — metadata of on-disk sessions for the import dialog (never
message content: no `entries`/`preview`). Sorted by `updatedAt` desc; `q` is a case-insensitive
substring filter over id/title/name/preview/cwd/session file; `limit` defaults to **50** and
clamps to `1..200`.

```ts
interface ImportableSession {
  id: string,
  sessionFile: string,     // abs path inside the sessions root
  cwd: string,
  title: string,           // name / first user message preview / basename
  messageCount: number,
  createdAt: string,
  updatedAt: string,
  size: number,            // session file bytes
  live: boolean,           // connected to THIS daemon right now
  pid?: number,            // the live pi process (when live)
  foreign?: { pid: number } // another pi process holds it (pi-status / pi-telecom presence)
}
```

**`POST /api/sessions/import { id }`** — resumes that session file in a new tmux CLI window
(`pi --session <file>` — a fresh pi process, **not** a `switch_session` handoff), cwd = the
session header's `cwd`. Returns the live `SessionSummary`
after the launched pi's `hello` arrives (matched by `launchToken`, else by session file). While
the launch is in flight the session appears in `GET /api/sessions` as `source:"starting"`.
Idempotent: a session already live in this daemon answers `200 { ok:true, already:true, session }`
without spawning anything. A **concurrent** duplicate import (the same session requested again
while its launch is still in flight) coalesces onto that launch: exactly one tmux window/pi is
spawned, the first caller gets `already:false` and the later one `already:true` with the same
session. A session held by another pi process → `409 already_live` with the
other `pid`. The coalesced waiters share that one launch, so they get the **same** error code
when it fails (`window_died`, `launch_timeout`, `launch_failed`, …) — no waiter starts a second
launch.

`hello` correlation is by `launchToken` first. The session-file fallback only matches a pi that
sends **no** token (an older extension), i.e. a different pi process opening the file we were
launching: the launch still settles (that session is live), but our duplicate tmux window is
killed (`kill-window`, best effort) and the fallback is logged as a warning.

**`POST /api/cli { cwd }`** — starts a **new** pi CLI window in `cwd` (in `pi-web` tmux). Returns
the live summary after its hello. Waits up to ~15s (`launch_timeout`, then the window is killed);
a window that exits within the first second → `window_died`.

**`POST /api/sessions/:id/close`** — asks the live terminal pi to quit through the internal
`quit` command (`ctx.shutdown()`); **never** SIGTERM/kill. The pi exits normally and its tmux
window closes with it. Success answers `200 { ok:true, closed:"live" }`. A pi that does not
acknowledge or does not disconnect within 5s → `500 quit_failed` (the session stays live). No
second confirmation and no fallback `kill-window`: closing a CLI whose window is already dead
simply finds no live session (`404 not_found`).

**`POST /api/sessions/:id/resume-into { target }`** — switches the live CLI `target` to session
`id`: the daemon sends the internal `switch_session { file }` command (`ctx.switchSession(file)`
in the terminal pi) and waits for the resulting `hello.handoff`, which moves the live record to
`id` (`{ ok:true, already:false, session }` = the new live summary). `id === target` answers
`already:true`. Refused when `id` is already live somewhere else (`409 already_live`).
`switch_session` teardown closes the old socket before it acks, so a lost ack still counts as
"switching"; the switch is confirmed by the handoff, and a missing handoff →
`500 switch_failed`. One switch per target at a time: a second call for the same `id` while the
first is in flight joins it (`already:true`, no second command, no second handoff waiter); a
call asking for a **different** session on that target → `500 switch_failed`
(`session <target> is already switching to <id>`). One switch per **session file** at a time as
well: while a live target is switching to `id`, a call asking for the same `id` on a
**different** target waits for that switch to settle and then takes the normal path — `id` is
live by then, so it answers `409 already_live` with the winner's `pid`. `switch_session` is
sent once and two pi processes never open the same session file; if the in-flight switch
fails, the waiting caller makes its own attempt.

**cwd policy.** `POST /api/cli` (and the implicit cwd of an import) must be an existing,
absolute directory whose `realpath` is inside one of the **allowed roots**:
`PI_WEB_CLI_CWD_ROOTS` (`path.delimiter`-separated absolute paths, or the literal `any` to lift
the restriction), default `[$HOME]`. An import uses the header `cwd` when it exists and is
allowed, `$HOME` when it is empty/vanished, and fails with `cwd_not_allowed` when it exists
outside the roots (never a silent fallback for a policy refusal).

**Error codes** (HTTP status in parentheses):

| code | status | when |
|---|---|---|
| `invalid_request` | 400 | body missing/wrong type (`cwd`, `id`, `target` not a non-empty string) |
| `invalid_cwd` | 400 | `cwd` empty, relative, missing, not a directory (or contains NUL/CR/LF) |
| `cwd_not_allowed` | 403 | `cwd` (or the import's recorded cwd) is outside every allowed root |
| `not_found` | 404 | unknown session id / no session file / file outside the sessions root |
| `not_live` | 409 | `resume-into` target is not a live session (or has no connection) |
| `already_live` | 409 | the session is live in this daemon or in another pi process; body carries `pid` when known |
| `quit_failed` | 500 | the terminal pi did not ack `quit` or did not disconnect in 5s |
| `window_died` | 500 | the new tmux window exited before the pi CLI connected |
| `launch_failed` | 500 | tmux refused the command |
| `switch_failed` | 500 | `switch_session` was refused/failed (the extension's `message` is passed through) or no handoff arrived in time |
| `tmux_unavailable` | 503 | `tmux` cannot be executed (missing binary / ENOENT) — no rpc fallback |
| `launch_timeout` | 504 | the launched pi's extension `hello` did not arrive within ~15s |

### Events on the wire (daemon → browser) — same as extension events

- `hello`/`snapshot` from the extension are consumed by the daemon, not forwarded.
- `state`: `{ sessionId, state, compaction, model, thinkingLevel, contextUsage, title, sessionFile }`
  (`compaction` non-null while compacting; `state` is `busy`, reason is
  `manual | threshold | overflow`). `snapshot`/`session` summaries carry the
  same `compaction` field.
  Live extension: `session_before_compact` → state with compaction;
  `session_compact`/`session_compact_failed` → snapshot (compaction entry) +
  state clearing compaction.
- `message_delta`: `{ sessionId, messageTs, contentIndex, kind: "text"|"thinking", delta }`
- `message_end`: `{ sessionId, message }` (AgentMessage) — when the daemon capped the message
  text (方案 A), the frame also carries `truncated: true`, `originalBytes`, `keptBytes` and
  `entryRef` next to `message` (see *Entry text cap*). `message` is then the capped copy: its
  `role`/`timestamp`/`usage`/`content` shape is unchanged, text fields are just prefixes.
- `queue`: `{ sessionId, steering: string[], followUp: string[] }` — the WHOLE pending queue
  (oldest first), same shape as pi's own `queue_update`. See *Pending queue*.
- `tool_start`: `{ sessionId, toolCallId, toolName, args }`
- `tool_update`: `{ sessionId, toolCallId, toolName, partial }`
- `tool_end`: `{ sessionId, toolCallId, toolName, isError, durationMs? }`
- `result` is consumed by the daemon (not forwarded).
- `ctx.ui` dialogs/surfaces are not bridged (no `ui_prompt`, `notice`, `status`,
  `widget`, `header`, `footer`, `window_title`, `editor_text` events).

~~Daemon-owned rpc sessions~~ (`pi --mode rpc` stdout JSONL translation): **removed** (CLI Live
only). Every event on the wire now comes from a live extension connection.

## Plugins

pi-web is a plugin host: the web page is composed from fixed slots and local
plugins. Plugins are discovered from:

1. `<agentDir>/extensions/*/pi-web/plugin.json`
2. `<dataDir>/plugins/*/plugin.json`
3. each colon-separated root in `PI_WEB_PLUGINS_DIRS` (`<root>/*/plugin.json`)

Each plugin is a directory with a plain JSON `plugin.json` manifest and optional
`server.ts|js` (trusted Node facet loaded by the daemon) and `web.tsx` → built
`web.js` (browser ES module using the host's shared React via an import map).
The full manifest schema, server/web `ctx` APIs, slots (`main` — a plugin main
view that replaces the session window — plus `sidebar.actions`,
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
  replaces old; on close drop the live record).
- **Session registry** (`server/src/sessions.ts`, live only):
  - `live` map from extension connections (metadata from hello, snapshot from snapshot message,
    state/events updates). A session that is not connected is simply absent.
  - ~~`daemon` sessions~~ (spawned `pi --mode rpc` children, idle auto-stop, auto-resume,
    prewarm, `new`/`resume`/`stop` routes) and `server/src/rpc-session.ts` — **removed** (CLI
    Live only). `DaemonOptions` no longer has `idleTimeoutMs`, `resumeTimeoutMs`, `piBin` or
    `historyPrewarm`.
  - `history` index (`HistoryIndex`, `server/src/history.ts`) stays: a live record is enriched
    from its session file (title preview, message count, `createdAt`) until the extension's
    first snapshot, and the import list uses `HistoryIndex.list()`. The index scans the
    pi sessions root with a stat-based cache (size+mtime), parses the session header
    (id/cwd/timestamp), counts messages and derives the title from the session name entry (see
    `session-format.md`) or the first user message preview; `HistoryIndex.list()` shares one
    in-flight scan between concurrent callers and reuses its result for ~1s
    (`DEFAULT_LIST_CACHE_MS`, `listCacheMs: 0` disables). The daemon no longer warms the index at
    startup and no longer lists history sessions. Full `record.entries` stays in memory for
    every live session (snapshots slice a tail window at emission time only).
  - Per-session `seq` counter (starts at 1; snapshot.seq = current; every emitted event ++), plus a
    bounded per-session ring buffer of recent `{seq, event}` frames (`STREAM_RESUME_MAX_EVENTS =
    200`, `STREAM_RESUME_MAX_BYTES = 4 MiB`) backing `?since=` / `Last-Event-ID` resume, and a
    per-session structure barrier (`seq` of the last broadcast snapshot) that forces reconnects
    with an older watermark to take a fresh snapshot. The ring is dropped on every structural
    refresh, on handoff and when the extension disconnects.
  - `findForeignLive(id, excludePids?)` probes the `pi-status` / `pi-telecom` presence records
    (`server/src/session-presence.ts`); it backs `already_live` on the launcher/import/resume
    routes and the `foreign` flags of `GET /api/sessions/importable`.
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
- **Shutdown**: SIGINT/SIGTERM → stop accepting, close SSE/UDS sockets and dispose plugins,
  remove socket/lock/pid files.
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
`sidebar.right`, opened by a plugin through `host.panel`). The main area shows either
the session window (header + chat view + composer) or — while a plugin's **main
view** is active (slot `main`, opened through `host.view.toggle(id)`) — that
plugin's panel in place of the whole session window; see `PIWEB_PLUGIN_SPEC.md`.
The header owns
**Start CLI** (`POST /api/cli`), **Import** (`GET /api/sessions/importable` →
`POST /api/sessions/import` / `POST /api/sessions/:id/resume-into`) and **Close
session** (`POST /api/sessions/:id/close`, live sessions only). User gestures on a
session (sidebar click, plugin `host.openSession`, sending a message) report web focus
(`POST /api/sessions/:id/focus`, see *Web focus* above) so pi-focus can treat the
browser as a second evidence source; programmatic selections and passive traffic do not.
Plugin web facets are dynamically imported from `/api/plugins/:name/web/...` and register
React components into host slots; bare `react` / `react/jsx-runtime` / `react-dom` /
`react-dom/client` resolve through the document import map to the host's shared React
platform (`/sdk/*.js`). Use only the HTTP/SSE API above (cookie auth, EventSource).
Slots (including `main`) are registered by the web facet at activation time —
`plugin.json` has no slot field, so `GET /api/plugins` carries no slot
information. Details are in `PIWEB_PLUGIN_SPEC.md` and `web/README.md`; the
end-to-end client
lifecycle (boot → snapshot → SSE events → resume → polling → plugin main view →
mobile viewport) is charted in `docs/FLOW.md`.
