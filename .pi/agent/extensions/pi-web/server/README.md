# pi-web daemon + CLI (`server/`)

Local daemon and CLI for the pi-web system: the Unix-domain-socket server the
`pi-web` pi extension connects to (`../PROTOCOL.md`), the HTTP + SSE API the
React frontend and plugins speak (`../WEB_PROTOCOL.md`), and the plugin host
(`../PIWEB_PLUGIN_SPEC.md`).

> **CLI Live only.** The daemon is a *web host + live-session registry + tmux CLI launcher*:
> every session is a `pi` CLI/TUI process that loads the pi-web extension and connects to the
> UDS. There is no compatibility layer: the daemon-owned `pi --mode rpc` children
> (`src/rpc-session.ts`, `POST /api/sessions/new`, `/resume`, `/prewarm`, `/stop`, idle
> auto-stop, auto-resume on interaction) and on-disk history browsing (`source:"history"`
> rows, offline summaries) are deleted. Starting, importing, switching and closing CLI
> sessions goes through the tmux launcher routes (`POST /api/cli`,
> `GET /api/sessions/importable`, `POST /api/sessions/import`,
> `POST /api/sessions/:id/close`, `POST /api/sessions/:id/resume-into`); the React frontend
> (`web/`, see `../web/README.md`) is synced to those routes and no longer calls the removed
> ones.

- Zero runtime npm dependencies (Node built-ins only).
- Runs directly on Node ≥ 22.18 / Node 26 native TypeScript stripping: erasable
  TS syntax only (no enums, no namespaces, no constructor parameter
  properties), relative imports with explicit `.ts` extensions.
- No WebSocket: browser transport is HTTP + SSE (`EventSource`).

## Quick start

```bash
cd ~/.pi/agent/extensions/pi-web/server

node bin/pi-web.js start --no-open            # foreground; prints URL + generated password once
node bin/pi-web.js start -d                   # detached; logs to <dataDir>/pi-web.log
node bin/pi-web.js status                     # exit 0 running / 1 not running
node bin/pi-web.js stop
node bin/pi-web.js logs -n 50 [-f]
node bin/pi-web.js set-password [password]    # generates + prints one when omitted
node bin/pi-web.js doctor                     # PASS/WARN/FAIL checks
node bin/pi-web.js service install|uninstall|status
node bin/pi-web.js version | open | help
```

`node src/cli.ts ...` works too; every command works from any cwd.

Global flags (accepted where sensible): `--port N`, `--host H`, `--web-dir PATH`,
`--data-dir PATH`; `start` also takes `--no-open`, `-d|--daemon`,
`--password PW`, and the internal `--log-file` (mirrors logs to
`<dataDir>/pi-web.log`, used by `-d`).

## Architecture

```
tmux session `pi-web`  (one window per CLI session the daemon started)
  └─ window ─▶ pi CLI/TUI (pi-web extension) ──(UDS NDJSON: PROTOCOL.md)──┐
                                                                          ▼
user's terminal pi CLI/TUI (pi-web extension) ─────────────────▶  pi-web daemon  ──(reads) pi session JSONL files (live metadata / import list)
                                                                    ▲
browser ──(HTTP + SSE, cookie auth: WEB_PROTOCOL.md)───────────────┘
local plugins ──(plugin.json + server facet in-process / web facet)──▶
```

The daemon **launches** CLI sessions only through tmux (`src/cli-launcher.ts`): `tmux` is
required, there is no rpc/Windows fallback, and every argv is a validated argument vector (never
a shell).

| file | role |
|---|---|
| `bin/pi-web.js` | `#!/usr/bin/env node` wrapper → `src/cli.ts` |
| `src/cli.ts` | CLI: `start/status/stop/logs/set-password/service/doctor/version/open` |
| `src/daemon.ts` | orchestration: config/password bootstrap, single-instance lock, servers, graceful shutdown |
| `src/extension-server.ts` | UDS NDJSON **server** for extension connections (PROTOCOL.md v1) |
| `src/sessions.ts` | live-only session registry: live extension records, `seq` counter, SSE fan-out, command routing, entry paging, CLI launch/import/switch/close (`starting` placeholders, `hello.launchToken` matching, handoff waiters) |
| `src/cli-launcher.ts` | tmux CLI launcher: pure argv builders (`cliWindowArgv` → `new-session`/`new-window`, `-e` before the command, `-t pi-web:`), `TmuxCliLauncher` (has-session/list-windows/tag/kill/launch) with an injectable runner, `pollLaunch` (window liveness) |
| `src/history.ts` | pi session JSONL scanning/indexing (stat-cached), branch reconstruction (live-session metadata, `importable` list) |
| `src/plugins.ts` | plugin host: manifest discovery/validation, server facet loader, RPC/SSE/web asset routing |
| `src/http.ts` | HTTP API, SSE streams, static frontend, auth middleware, Host/Origin checks, gzip for non-streaming responses |
| `src/compress.ts` | pure gzip negotiation (`acceptsGzip`, `isCompressibleContentType`, `shouldGzip`; 1 KiB–8 MiB window, never `text/event-stream`) |
| `src/auth.ts` | password verify, HMAC cookie tokens, Bearer auth, login rate limiting |
| `src/config.ts` | `server.json` load/save (0600), scrypt password hashing, cookie secret derivation, pid file |
| `src/paths.ts` | runtime/socket/data/sessions/web dir resolution, pi-status/pi-telecom record dirs, Host/Origin helpers, CLI cwd policy (`resolveCliCwdRoots`, `checkCliCwd`, `isPathInside`) |
| `src/session-presence.ts` | foreign-live detection: reads the pi-status store (`<pid>.json`) and pi-telecom presence (`<sessionId>.json`) records, alive-pid check, own/excluded pids excluded (backs `already_live` and the `foreign` flags of the importable list) |
| `src/lock.ts` | single-instance lock + stale socket detection/cleanup |
| `src/service.ts` | systemd user unit + launchd plist text builders (pure) |
| `src/wire.ts` | shared wire types/constants/sanitizers |
| `src/entries.ts` | pure entry paging: tail windows, opaque cursors, byte budget, per-entry text cap + `entryRef` |
| `src/log.ts` | timestamped logger (stdout/stderr + optional file) |
| `fixtures/fake-pi.mjs` | scripted fake `pi` binary used by the CLI/doctor tests |
| `test/*.test.ts` | `node:test` suites (hermetic: temp dirs, ephemeral ports, fake extension/plugin) |

## Paths and environment

Runtime dir (mirrors the extension's `protocol.ts`):

1. `$XDG_RUNTIME_DIR/pi-web` when `XDG_RUNTIME_DIR` is set and absolute
2. else `/tmp/pi-web-<uid>`

Inside it (0700): `agent.sock` (0600; extension bridge) and `server.lock`
(single-instance lock). When `PI_WEB_SOCKET` points elsewhere, the socket is
created there and the lock lives next to it (`<dirname>/server.lock`) so
isolated instances do not fight over the shared runtime dir.

Data dir: `$PI_WEB_DATA_DIR` else `~/.pi/agent/pi-web` (0700) with:
`server.json` (0600: `{ port, hostname, passwordHash, createdAt }`),
`pi-web.pid`, `pi-web.log`, and optional `plugins/` (installed plugin
directories, each with `plugin.json`).

Env vars:

| variable | effect |
|---|---|
| `PI_WEB_PORT` | HTTP port (over `server.json`, over default **7717**). `0` = ephemeral (foreground only). |
| `PI_WEB_HOST` / `PI_WEB_HOSTNAME` | bind hostname (default `0.0.0.0`; pass `127.0.0.1` for loopback-only) |
| `PI_WEB_PASSWORD` | password override for this run (takes precedence over `server.json`; never printed) |
| `PI_WEB_DATA_DIR` | data dir override |
| `PI_WEB_SOCKET` | extension socket path override (must match the extension) |
| `PI_WEB_SESSION_DIR` | pi sessions root (live-session metadata + the importable list; else `PI_CODING_AGENT_SESSION_DIR`, else `<agent dir>/sessions`) |
| `PI_WEB_WEB_DIR` | static frontend dir (else `--web-dir`, else `<repo>/web/dist`) |
| `PI_WEB_PI_BIN` | the `pi` binary the tmux CLI launcher starts (`pi-web doctor` checks it too). Default `pi`; test/dev override. |
| `PI_WEB_CLI_CWD_ROOTS` | directories `POST /api/cli` / import cwd may point at: `path.delimiter`-separated absolute paths, or `any` to lift the restriction. Default `[$HOME]`. |
| `PI_WEB_PLUGINS_DIRS` | colon-separated extra plugin roots; each entry is a directory whose immediate subdirectories contain `plugin.json`. |
| ~~`PI_WEB_IDLE_TIMEOUT_MS`~~ | **removed** with idle auto-stop (CLI Live only) |
| `PI_CODING_AGENT_DIR` / `PI_CODING_AGENT_SESSION_DIR` | pi agent/session dir fallbacks |
| `XDG_RUNTIME_DIR` | runtime dir base |

Precedence: CLI flags > env > `server.json` > defaults. `--port`/`--host` given
to `start` are persisted into `server.json` (so `status`/`stop` work without
flags); env overrides are per-run and never persisted.

## Authentication and security

- Password auth. `POST /api/auth {password}` → `200 {ok:true}` +
  `Set-Cookie: pi_web=<token>; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`.
  Wrong password → `401 {ok:false,error:"invalid_password"}`; 10 failed
  attempts per IP per minute → `429 {ok:false,error:"rate_limited"}`.
- Token format `v1.<exp>.<nonce>.<hmac-sha256>` signed with a secret derived
  from the effective password material (env/CLI override password, else the
  stored `scrypt$salt$hash`), so changing the password invalidates cookies.
- `GET /api/auth/status` (no auth) → `{authenticated, passwordRequired}`.
- `POST /api/logout` (no auth needed) clears the cookie.
- All other `/api/*` require the cookie **or** `Authorization: Bearer
  <password-or-token>` (CLI/tests). `GET /api/health` is unauthenticated.
- First start with no `passwordHash` and no `PI_WEB_PASSWORD`/`--password`:
  generates a random password, prints it **once** in the startup banner
  (stdout + log file), stores only the scrypt hash. Passwords/cookies/tokens
  are never logged afterwards.
- Host header must be loopback (`localhost`, `127.*`, `::1`) or the configured
  hostname (wildcard binds like `0.0.0.0` allow any Host); cross-origin `Origin`
  on `POST`/mutating requests is rejected (also waived for wildcard binds)
  (`403 bad_origin`). Binding `0.0.0.0`/`::` allows any Host (remote exposure is
  the operator's choice — there is no TLS).
- `pi-web stop` verifies the target via `/api/health` (or `/proc/<pid>/cmdline`)
  before sending SIGTERM, then SIGKILL after 5s.

## HTTP API summary

Errors: `{ok:false, error:"code", message?, ...data}`. Status codes: 400/401/403/404/
405/409/413/429/500/502/503/504 (`already_live` adds `pid`; `invalid_cwd`,
`cwd_not_allowed`, `tmux_unavailable`, `launch_timeout`, `window_died`, `launch_failed`,
`switch_failed` are the launcher errors — see `../WEB_PROTOCOL.md`).

| method + path | notes |
|---|---|
| `GET /api/health` | no auth: `{ok,name:"pi-web",version,pid,uptimeSec,port}` |
| `GET /api/keybindings` | `{exists, actions:{actionId:[chord]}}` from `<agentDir>/keybindings.json` (the pi TUI keybinding file, read-only; string values become one-element lists, `$schema` dropped); missing → `exists:false`, invalid JSON → `exists:true, actions:{}` |
| `POST /api/auth` | login |
| `GET /api/auth/status` | no auth |
| `POST /api/logout` | clear cookie |
| `GET /api/sessions` | `{sessions: SessionSummary[]}` (busy first, then `updatedAt` desc) — **live + `source:"starting"` placeholders only** (a session file on disk is not listed; use `/api/sessions/importable`) |
| `GET /api/sessions/importable?q=&limit=` | `{ok:true, sessions: ImportableSession[]}`: on-disk session metadata (`id, sessionFile, cwd, title, messageCount, createdAt, updatedAt, size, live, pid?, foreign?`), `updatedAt` desc, `q` substring filter, `limit` default 50 / clamp 200; never message content |
| `POST /api/sessions/import` | `{id}` → `200 {ok:true, already, session}`: resumes the session file in a new tmux CLI window (`pi --session <file>`, cwd = header cwd); already live here → `already:true` (no spawn); another pi holds it → `409 already_live` + `pid`; `404 not_found`, `403 cwd_not_allowed`, `503 tmux_unavailable`, `504 launch_timeout`, `500 window_died`/`launch_failed` |
| `POST /api/cli` | `{cwd}` → `200 {ok:true, session}`: starts a **new** pi CLI window in `cwd` inside tmux session `pi-web`; `cwd` must be an existing absolute directory inside `PI_WEB_CLI_CWD_ROOTS` (default `[$HOME]`, `any` lifts it) → `400 invalid_cwd` / `403 cwd_not_allowed`; `503 tmux_unavailable`, `504 launch_timeout`, `500 window_died`/`launch_failed` |
| ~~`POST /api/sessions/new`~~ | **removed** (CLI Live only); the path is now treated as a session id → POST `405`, GET `404` |
| `GET /api/sessions/:id` | `{session, snapshot}`; 404 unknown; `?tail=<n>` sets the snapshot tail window (default 10, clamp 80); single-entry text capped at 32 KiB (`MAX_ENTRY_TEXT_BYTES`, marked `truncated`+`originalBytes`/`keptBytes`/`entryRef`), then the 1 MiB response byte budget |
| ~~`POST /api/sessions/:id/resume`~~, ~~`.../prewarm`~~, ~~`.../stop`~~ | **removed** (CLI Live only) → `404 not_found` |
| `POST /api/sessions/:id/close` | `200 {ok:true, closed:"live"}`: asks the live terminal pi to quit through the internal `quit` command (`ctx.shutdown()`; never SIGTERM/kill, no second confirmation, no `kill-window` fallback); `404 not_found` when not live; `500 quit_failed` when the pi does not ack or does not disconnect within 5s (the session stays live) |
| `POST /api/sessions/:id/resume-into` | `{target}` → `200 {ok:true, already, session}`: switches the live CLI `target` to session `id` (`switch_session` → `ctx.switchSession(file)`), confirmed by `hello.handoff`; `id === target` → `already:true`; `409 not_live` (target not live) / `409 already_live` (`id` live elsewhere), `404 not_found` (no session file), `500 switch_failed` (refused/failed/no handoff) |
| `POST /api/sessions/:id/command` | `{command, ...fields}` → `200 {ok:true,data?}` or `200 {ok:false,error}`; forwarded to the live extension only; `404 not_found` for an unknown/non-live session |
| `GET /api/sessions/:id/entries?before=<cursor>&limit=<n>` | `SessionEntriesPage` (backward paging over the active branch; default limit 80, clamp 200; same 32 KiB text cap + 1 MiB byte budget as snapshots); 404 unknown; 409 `cursor_stale` for an unresolvable cursor |
| `GET /api/sessions/:id/entries/:entryRef/full` | `SessionEntryFull` (`{sessionId, entryRef, entry, entryBytes}`): the FULL untruncated entry for a truncation marker's `entryRef` (raw `entry.id` accepted); live sessions only, read-only; 404 `not_found` (unknown session) / `entry_not_found` (unknown ref); 413 `entry_too_large` above `MAX_ENTRY_FULL_BYTES` (16 MiB) |
| `GET /api/sessions/:id/commands` | `{commands:[{name,description?,source}]}`: live extension → `get_commands`; 404 unknown |
| `GET /api/sessions/:id/models` | `{models:[{provider,id}]}` |
| `GET /api/sessions/:id/stream` | SSE (see below); `?tail=<n>` snapshot tail window, `?since=<seq>` / `Last-Event-ID` resumes from the session's ring buffer (`session` + `resume` + missed events, no snapshot) |
| `GET /api/plugins` | `{plugins:[{name,version,title,description?,icon?,enabled,loaded,error,hasServer,hasWeb,web?}]}`; `web` is the entry URL for loaded plugins with a web facet |
| `POST /api/plugins/:name/rpc/:method` | JSON body params → `200 {ok:true,data}`; unknown plugin/method `404 not_found`; handler failure `500 {ok:false,error:"plugin_error",message}`; invalid JSON `400 invalid_json` |
| `GET /api/plugins/:name/events/:stream?…` | SSE: named events from the plugin server facet + `ping` heartbeats; `404 not_found` before headers if the stream is not registered |
| `GET\|HEAD /api/plugins/:name/web/*` | static file from the plugin directory (`Cache-Control: no-cache`); traversal, `plugin.json`, server facet files, TypeScript sources (`*.ts`/`*.tsx`), test files (`*.test.*`/`*.spec.*`) and nested plugin directories (`<sub>/plugin.json` belongs to its own plugin id) rejected (`403 forbidden`); unknown `404` |
| non-`/api` GET | static `web/dist` (SPA fallback to `index.html`, `no-cache` for HTML, `immutable` for `/assets/*`, friendly 503 page if the dist is missing) |

Commands (same field names as `PROTOCOL.md`): `prompt`, `abort`, `set_model`,
`set_thinking`, `compact`, `new_session`, `reload`, `get_snapshot`,
`get_models`, `get_commands`, `set_session_name`, `ping`, plus the internal
`quit` (dispatched `/pi-web-internal-quit` → `ctx.shutdown()`, sent by the registry's
`stopSession()`/`closeSession()`) and `switch_session { file }` (dispatched
`/pi-web-internal-switch-session <file>` → `ctx.switchSession(file)`, sent by `resumeInto()`).
Command-level failures (`busy`,
`timeout`, `not_found`, `session_mismatch`, `invalid_request`,
`unknown_command`, ...) are returned with HTTP 200 and `{ok:false,error}`.
`compact` acks immediately (`{disposition:"dispatched_unconfirmed"}`) and completion
arrives as a `snapshot`; timeouts: `prompt` 120s (pi only acks it after its prompt
preflight — auto-compaction check + `before_agent_start` — and a prompt timeout is
reported as `{ok:true, data:{disposition:"pending"}}` instead of an error, because pi
already has the message queued), everything else 30s (models fetch 10s).

**~~Auto-resume on interaction / prewarm / idle auto-stop~~ (P1) — removed** (CLI Live only).
A command is forwarded to a session only when its extension connection is live; the daemon
never spawns a pi process on demand, never stops one on an idle timer
(`PI_WEB_IDLE_TIMEOUT_MS` / `DEFAULT_IDLE_TIMEOUT_MS` are gone) and never answers
`live_elsewhere` / `spawn_failed`. A pi is started only by the explicit launcher routes
(`POST /api/cli`, `POST /api/sessions/import`), and the `pi-status` / `pi-telecom` presence
probe (`src/session-presence.ts`, `SessionRegistry.findForeignLive`) makes them refuse a
second pi on a session file that is already open elsewhere (`409 already_live` + `pid`).

### Entry pagination and the per-entry text cap (方案 A)

Snapshots carry only the newest `tail` (default 10) entries of the active branch and
`GET /api/sessions/:id/entries` pages backwards with an opaque cursor (see
`WEB_PROTOCOL.md` for the full contract).

- **Byte budget (方案 B)**: `DEFAULT_ENTRY_RESPONSE_MAX_BYTES = 1 MiB` per snapshot window /
  page; entries are added from the newest end and dropped from the old end, keeping
  `entriesBefore`/`before` cursors accurate. At least one entry is always returned.
- **Text cap (方案 A)**: before the budget is applied, ONE entry's oversized text is cut to
  `MAX_ENTRY_TEXT_BYTES = 32 KiB` (UTF-8 character-safe) and the entry is marked
  `{ truncated: true, originalBytes, keptBytes, entryRef }`. Capped fields: `toolResult`
  `content` text (string or text blocks; images kept), oversized strings inside `toolResult`
  `details`, and `bashExecution` `output`. Ids, timestamps, tool names/arguments and every other
  structural field stay untouched, and entries below the cap are returned unchanged (no extra
  fields). Only the response is capped: the registry keeps the full entry for every live session.
  **Live `message_end` frames get the same cut**: the record keeps the full entry (that is what
  `/entries` and `/full` read), the SSE frame carries the capped `message` plus `truncated`,
  `originalBytes`, `keptBytes`, `entryRef` as sibling fields (absent when nothing was capped).
  The synthetic entry `w<n>` has an id, so its `entryRef` equals the one the following
  snapshot/page uses for the same entry. A capped live frame is ≤ ~32 KiB of text, which also
  keeps huge tool results out of the resume ring.
- **Full entry on demand**: `GET /api/sessions/:id/entries/:entryRef/full` returns
  `{sessionId, entryRef, entry, entryBytes}` with the untruncated entry (live sessions only,
  read-only, no byte budget). Unknown ref → `404 entry_not_found`; an entry above
  `MAX_ENTRY_FULL_BYTES = 16 MiB` → `413 entry_too_large`. The registry keeps a bounded fallback
  (32 entries / 8 MiB) of those capped live entries whose full size fits `MAX_ENTRY_FULL_BYTES`
  (a bigger entry could not be served by `/full` anyway), so `/full` still resolves when a
  structural snapshot replaced `record.entries` before the browser expanded the entry.

### Pending queue mirror (`queue`, `snapshot.queue`)

While a turn runs, pi queues `steer` / `followUp` messages. pi 1.12.0 does not expose its
queue to extensions (`queue_update` is an `AgentSession` session event, not an extension event;
`ctx.hasPendingMessages()` is a boolean), so the extension mirrors it and the daemon forwards
that mirror in pi's own `{ steering, followUp }` shape:

- `queue` live event: `{ type: "queue", sessionId, steering: string[], followUp: string[] }` —
  the WHOLE queue; validated (`sanitizeQueue`: string items only, max 20 items, 512 chars each),
  cached in `record.queue`, assigned `seq` and broadcast like any other live event. A payload
  with neither list is ignored (no `seq` bump).
- `snapshot.queue`: every server-built snapshot carries the current mirror
  (`{ steering: [], followUp: [] }` when idle). An extension snapshot replaces it
  (`snapshot.queue ?? empty`), so an older extension that sends no queue degrades to empty —
  never a phantom queue.
- Disconnect drops the record (and the queue with it); reconnect rebuilds it from the `hello`
  snapshot. The mirror is display only: there is no `clear_queue` command.

### SSE wire shape (session stream)

On every connect: `event: snapshot` with the full `SessionSnapshot` (fresh,
`seq` = current watermark), then `event: session` with the `SessionSummary`.

Live events are named SSE `event` frames (`addEventListener("event", ...)`) with `id: <seq>`:

```
id: 2
event: event
data: {"seq":2,"event":{"type":"message_delta","sessionId":"...","messageTs":42,"contentIndex":0,"kind":"text","delta":"Hel"}}
```

Control events: `event: session` (summary changes: state, message_end),
`event: snapshot` (entries changed: extension snapshot after hello/tree/compact),
`event: handoff` `{previousSessionId, sessionId, reason}` (sent on the old
session's stream when a new `hello` carries `handoff`, followed by stream close),
`event: ping` `{}` every 15s.

`seq` starts at 1 per session id and only increases; every live event gets
`seq = ++counter`, so events always carry `seq > snapshot.seq`. Clients ignore
events with `seq <= snapshot.seq`.

**`ctx.ui` is not bridged**: extension dialog/surface events (`ui_prompt`,
`ui_prompt_settled`, `notice`, `status`, `widget`, `header`, `footer`,
`window_title`, `editor_text`) are removed and ignored; snapshots carry no `ui`
or `pendingUiPrompts` fields.

Notes for the frontend:

- `event: snapshot` can arrive after the initial one (entries were replaced) —
  replace local entries/messages with it.
- Streams are kept open after an extension disconnects: no offline `session`
  event is emitted (the live record is dropped and the session disappears from
  the lists); a pi that reloads reconnects with the same session id and keeps
  streaming (its resume ring was dropped, so `?since=` degrades to a snapshot).
- `POST /api/sessions/:id/command {command:"new_session"}` returns the
  extension result (`{disposition:"dispatched_unconfirmed"}`); the new session
  appears via `handoff` / the sessions list.

## Extension bridge (daemon side of PROTOCOL.md)

- Socket dir 0700 / socket 0600; accepts multiple concurrent connections.
- `hello` with `proto !== 1` → `result{ok:false,error:"unsupported_proto"}` then close.
- A new `hello` for a known `sessionId` supersedes the old connection (old
  socket destroyed; its pending commands resolve `{ok:false,error:"disconnected"}`).
- `hello.handoff.previousSessionId` drops the old live record, emits `handoff` on
  its stream and closes that stream (there is no offline/history row any more).
- `snapshot` replaces entries/leaf/metadata and emits `event: snapshot`.
- Live events are validated/normalized, cached into the session record
  (`streaming` draft accumulation on `message_delta`, cleared on assistant
  `message_end` or idle `state`), assigned `seq`, and fanned out.
- `message_end` also appends a synthetic entry (`id: "w<n>"`, `parentId` =
  current leaf) to the cached snapshot so new/reconnecting clients see the
  latest messages before the next extension snapshot; the next authoritative
  `snapshot` replaces it (the bounded full-entry fallback still serves `/full`
  for a capped entry's `entryRef`).
- `queue` events update the pending-queue mirror (`snapshot.queue`), and the
  `q`-whitelist (`KNOWN_EVENT_TYPES`) accepts `queue` alongside `state`,
  `message_delta`, `message_end` and `tool_*`.
- On disconnect the live record is dropped (the stream stays open so a pi that reloads
  reconnects with the same session id; the resume ring is dropped so the next bootstrap is a
  snapshot).
- Commands carry a daemon-chosen `id` and `sessionId`; extension `result`
  frames resolve the pending HTTP request; unknown command types are rejected
  locally with `unknown_command`; malformed/oversized frames are skipped
  without dropping the connection (max inbound frame 256 MiB).
- On `hello` the daemon asks the extension for `get_models` (5s/10s timeout) to
  populate the model picker; failures are ignored (`models: []`).

## CLI Live only: no daemon-owned `pi --mode rpc` sessions

**Removed** (CLI Live only; `src/rpc-session.ts` and `test/rpc-session.test.ts` are deleted,
together with the `POST /api/sessions/new`, `/resume`, `/prewarm` and `/stop` routes):

- the daemon no longer spawns `pi --mode rpc` children (`new`/`resume`/`prewarm`), no
  longer translates RPC JSONL into wire events, and no longer stops anything on an idle
  timer (`PI_WEB_IDLE_TIMEOUT_MS`, `DEFAULT_IDLE_TIMEOUT_MS`, `idleTimeoutMs`;
  `resumeTimeoutMs`, `AUTO_RESUME_TIMEOUT_MS`, `AUTO_RESUME_COMMANDS` are gone too);
- nothing is auto-resumed: a command is forwarded only to a session whose extension
  connection is live, and an unknown/non-live session answers `404 not_found`
  (no `live_elsewhere` / `already_live` / `not_daemon_owned` / `spawn_failed` /
  `invalid_cwd` any more);
- `SessionSummary.source` is `"live"` (or `"starting"` for a launch in flight; `owner: "cli"`),
  and the registry no longer produces offline summaries — a disconnected session simply
  disappears from the lists;
- `DaemonOptions` lost `idleTimeoutMs`, `resumeTimeoutMs`, `piBin` and `historyPrewarm`
  (the daemon warms no index at startup). `historyListCacheMs` stays for `HistoryIndex`.

Kept: the extension UDS hub, live registry, `seq`/resume ring/structure barrier, entry
paging + 方案 A cap, `stopSession()`/`closeSession()` (asks a live terminal pi to `quit`,
`quit_failed` on timeout — exposed as `POST /api/sessions/:id/close`), plugins, auth, static
files, the single-instance lock.

### CLI launcher (tmux)

`src/cli-launcher.ts` starts pi CLI/TUI sessions in the **shared tmux session `pi-web`**:

- `cliWindowArgv({ sessionExists, label, cwd, piBin, env, sessionFile?, name? })` → the tmux
  argv: `new-session -d -s pi-web -n <label> -c <cwd> -P -F '#{window_id}' -e K=V … <pi> …`
  when the shared session does not exist yet, else
  `new-window -t pi-web: -n <label> -c <cwd> … <pi> …`. Notes: `-e K=V` pairs always come
  **before** the pi command argv (tmux treats the first non-option argument as the command),
  the window target is the trailing-colon form `-t pi-web:`, and the argv is never passed
  through a shell (`cwd` with spaces/quotes stays one argv element).
- Labels are `cli-<8 hex>` and validated (`[A-Za-z0-9._-]{1,40}`); the shared session name is
  `[A-Za-z0-9_-]{1,60}`; env names must be shell identifiers and no value may contain NUL/CR/LF.
- Env exported into the window: `PI_WEB_SOCKET=<daemon socket>` and
  `PI_WEB_LAUNCH_TOKEN=<token>` (random 24-hex). The extension echoes the token in
  `hello.launchToken`, which is how the registry matches the `hello` to the launch (session file
  is a fallback). `@pi_web_launch` / `@pi_web_session` window tags are set best effort and are
  never required.
- `TmuxCliLauncher` wraps tmux through an injectable `TmuxRunner` (default `spawnSync`):
  `hasSession`, `listWindows` (`#{window_id}\t#{window_name}\t#{window_active}`), `windowAlive`
  (`display-message -p -t <target> '#{window_id}'`), `killWindow`, `tagWindow`, `launch`.
  Failures are structured: a tmux binary that cannot be executed → `tmux_unavailable`, a refused
  command → `launch_failed`. **There is no rpc/Windows fallback.**
- `pollLaunch(handle, { launcher, timeoutMs })` polls `windowAlive` for up to 1s after the spawn
  so a window that exits immediately is reported as `window_died`; the registry then waits for
  the extension `hello` (default 15s → `launch_timeout`, and the window is killed).

Registry side (`SessionRegistry`, options `cliLauncher`, `socketPath`, `launchTimeoutMs`,
`windowAliveTimeoutMs`, `switchTimeoutMs`, `cwdRoots`):

- `startCli({ cwd })` / `importSession({ id })` insert a `starting` placeholder (listed in
  `GET /api/sessions` with `source:"starting"`, `launchToken`, `cwd`) keyed by the launch token,
  call the launcher, wait for the window to stay alive and for the matching `hello`, then drop
  the placeholder (the live record took its place). Any failure removes it again.
- `importSession` resolves the session file from `HistoryIndex.getById(id)`, requires its
  realpath to be inside the sessions root, and passes `--session <file>`.
- `resumeInto({ id, target })` sends `switch_session { file }` to the live CLI `target` and waits
  for the `hello.handoff` that moves the live record to `id` (the old socket closes first, so a
  lost ack still counts as "switching"; a missing handoff after `switchTimeoutMs` →
  `switch_failed`). The in-flight switch is tracked twice — per target (same-target duplicates
  join, a different id on that target is refused) and per **session id** (a second target
  asking for the same `id` waits for the switch, then answers `already_live`), so
  `switch_session` for one session file is sent once.
- `closeSession(id)` is `stopSession(id)` (the internal `quit` → `ctx.shutdown()` path).
- `listImportable({ q, limit })` shapes `HistoryIndex.list()` rows into metadata only
  (`live`, `pid`, `foreign:{pid}`), sorted `updatedAt` desc, `limit` default 50 / clamp 200.

**cwd policy** (`src/paths.ts`): `resolveCliCwdRoots(env)` reads `PI_WEB_CLI_CWD_ROOTS`
(`path.delimiter`-separated absolute paths; `any` lifts the restriction; default `[$HOME]`;
relative entries ignored; empty/invalid list → `[$HOME]`). `checkCliCwd(cwd, { env, roots })`
requires an existing absolute directory whose `realpath` is inside one of the (realpath'd) roots
and answers `invalid_cwd` (empty/relative/missing/not a directory) or `cwd_not_allowed`
(outside the roots, symlinks judged by their realpath). `POST /api/cli` validates its `cwd`
with it; `POST /api/sessions/import` uses the header `cwd` when it exists and is allowed,
`$HOME` when it is empty or vanished, and refuses with `cwd_not_allowed` when it exists outside
the roots.

### Session liveness across processes (never two pi on one session)

A session must never be run by two pi processes at once (the terminal pi and a
second pi started from the web UI would fight over the same session file and the
telecom line). Because a terminal pi's pi-web extension can be disconnected for a
few seconds, "in `live`" is not a reliable liveness signal, so
`src/session-presence.ts` also reads the two records every local pi process
already publishes:

- pi-status store — `$XDG_RUNTIME_DIR/pi-status/<pid>.json` (`{pid, sessionId, …}`),
  else `<tmpdir>/pi-status-<uid>` (`resolveStatusStoreDir`).
- pi-telecom presence — `$XDG_RUNTIME_DIR/pi-telecom/presence/<sessionId>.json`
  (`{id, pid, ticks, …}`), `PI_TELECOM_DIR` first, else `<tmpdir>/pi-telecom-<uid>/presence`
  (`resolveTelecomPresenceDir`).

A record only counts while its pid is alive; the daemon's own pid and any pid passed in
`excludePids` are excluded. It is exposed as `SessionRegistry.findForeignLive(id, extraPids?)`
(injectable via the `findForeignLive` registry option) and used by `importSession`,
`resumeInto` and `listImportable` (`already_live` + `pid`, `foreign: { pid }`), so the launcher
never starts a second pi on a session that is already open in another pi process.


## Plugin host

`src/plugins.ts` implements the v1 plugin host described in
`../PIWEB_PLUGIN_SPEC.md`.

- Discovery at start: `<agentDir>/extensions/*/pi-web/plugin.json`,
  plus every immediate subdirectory of that `pi-web` dir that has its own
  `plugin.json` (`<ext>/*/pi-web/<sub>/plugin.json`, e.g.
  `pi-panel/pi-web/kanban/plugin.json` → plugin `pi-panel.kanban`) so one
  extension can ship several web plugins; the main `pi-web` plugin keeps its id
  and routes (`pi-panel.sidebar` → `/api/plugins/pi-panel.sidebar/web/web.js`)
  whether or not that directory has a manifest of its own. Then
  `<dataDir>/plugins/*/plugin.json`, and every colon-separated root in
  `PI_WEB_PLUGINS_DIRS` (`<root>/*/plugin.json`), in that order. A base
  `pi-web` plugin is listed before its sub-plugins; duplicate plugin names keep
  the first discovered manifest.
- `plugin.json` validation: `name` (`^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$`,
  max 128, `pi.`/`piweb.` reserved), `version`, `title` (max 200), optional
  `description`/`icon`/`default` (`"on"`/`"off"`)/`requires`, required `piWeb`
  with `api` (`1`, `"1"`, `"^1"`, `"^1.x"`, `"1.x"`, … match host API v1),
  optional relative `piWeb.server` and `piWeb.web` paths that must stay inside
  the plugin directory; manifests are limited to 16 KiB.
- Invalid manifests, incompatible API versions and `default: "off"` plugins are
  listed by `GET /api/plugins` (`loaded: false`, `error` set for the first two)
  but not loaded.
- Loaded server facets are imported with `pathToFileURL` and called with
  `activate(ctx)` (or a default-exported function). `ctx` exposes `name`,
  `version`, `log`, `rpc.register(method, handler)` and
  `events.stream(name, handler)`; method/stream names match
  `^[A-Za-z0-9_.-]{1,64}$` and duplicates throw. Registrations are per-plugin.
- Failures are isolated per plugin: import/activation throws mark the plugin
  `loaded: false` with the error message, dispose any partial registrations,
  and the daemon plus other plugins keep running.
- Disposal on failure/shutdown runs returned disposers (function, `{dispose}`
  or array), registration disposers and active stream clients in reverse order.
- Web facet files are served only from inside the plugin directory (realpath
  checked); `plugin.json`, the server facet file, path traversal and symlink
  escapes are rejected, and so are TypeScript/TSX sources, `*.test.*` /
  `*.spec.*` files and nested plugin directories (`isWebAssetPath` +
  `nestedPluginPrefix`; both are re-checked after `realpath`, so a symlink
  cannot smuggle `server.ts` out as `notes.txt`). A sub-plugin's assets are
  served only under its own id (`/api/plugins/pi-panel.kanban/web/web.js`), not
  through the parent plugin. RPC/SSE calls require auth and are namespaced
  under `/api/plugins/<name>`.
- Reloading plugin code requires a daemon restart (and browser refresh for the
  web facet); live enable/disable is planned for a later iteration.

## History index

Sessions root resolution as in WEB_PROTOCOL.md (`PI_WEB_SESSION_DIR` →
`PI_CODING_AGENT_SESSION_DIR` → `<agent dir>/sessions`). Recursively scans
`**/*.jsonl`; cache keyed by absolute path + `size` + `mtimeMs` so unchanged
files are not re-read. Streaming parse (tolerates malformed/truncated lines):

- header (`type:"session"`): `id`, `cwd`, `timestamp`; id falls back to the
  filename segment after the first `_`.
- title: latest `session_info.name` (empty clears it) → first user message
  preview (whitespace collapsed, ~80 chars with `…`) → basename of `cwd` →
  folder basename.
- `messageCount`: `type:"message"` entries with role ≠ `system`.
- `model` from the last `model_change` entry (else the first assistant
  message's `provider`/`model`); `thinkingLevel` from the last
  `thinking_level_change`.
- `createdAt` = header timestamp (else mtime); `updatedAt` = last entry
  timestamp (else mtime).
- Active branch = walk `parentId` from the last entry (or an explicit leaf id)
  backwards; legacy v1 files without ids are returned as-is; missing parents
  and cycles end the walk safely. Full snapshot reads are capped at 200k
  entries / 256 MiB per file.
- The index no longer serves session *rows*: on-disk sessions are not listed, not
  snapshotted and not streamed (`source:"history"` was removed). It is used to enrich a
  live record (title preview, message count, `createdAt`) from its session file until the
  extension's first snapshot, and backs `GET /api/sessions/importable`
  (`HistoryIndex.list()` + `q`/`limit` filtering/sorting in the registry).

## Single instance, shutdown, service

- Lock `<lockPath>` (pid inside, 0600): live pid → `AlreadyRunningError`
  (`start` exits 1; `-d` reports the running URL and exits 0); stale locks and
  stale socket files are replaced/removed atomically. `<dataDir>/pi-web.pid` is
  written on start.
- SIGINT/SIGTERM (and SIGHUP for foreground `start`) → stop accepting, close
  SSE, close the extension server, stop the plugin host (dispose registrations),
  remove pid/lock/socket. A second signal force-exits. The daemon no longer stops any
  pi process on shutdown (it starts none).
- `pi-web service install` writes `~/.config/systemd/user/pi-web.service`
  (`ExecStart=<node> <cli> start --no-open`, `WorkingDirectory=<home>`,
  `Environment=XDG_RUNTIME_DIR=/run/user/%U`, `Restart=on-failure`,
  `WantedBy=default.target`) and runs `systemctl --user daemon-reload` +
  `enable --now` best-effort; macOS writes `~/Library/LaunchAgents/com.pi-web.plist`
  and calls `launchctl load -w`; other platforms print "unsupported". Unit and
  plist text come from pure builders in `src/service.ts`.
- `pi-web doctor` checks node/TS, data/runtime dir perms, `server.json`
  password, socket/lock state, the installed plugins dir (`<dataDir>/plugins`),
  web dist, sessions root, the `pi` binary, and port/daemon health.

## Tests

Hermetic `node:test` suites (`test/*.test.ts`), run from `server/`:

```bash
cd ~/.pi/agent/extensions/pi-web/server
node --test
```

- Temp dirs for `PI_WEB_DATA_DIR` / `PI_WEB_SOCKET` / `PI_WEB_SESSION_DIR` /
  `XDG_RUNTIME_DIR`; ephemeral HTTP ports (`--port 0`); a fake UDS extension
  client; temp plugin roots with fixture plugins; a scripted fake `pi`
  (`fixtures/fake-pi.mjs`) injected via `PI_WEB_PI_BIN` (only `doctor`/`cli` tests
  launch it now). No real model APIs, no network, no global installs.
- Coverage: paths/env precedence + socket-path parity with the extension,
  `server.json`/scrypt/auth tokens/rate limiting, extension UDS server
  (proto reject, hello/snapshot/events, command correlation, timeouts,
  supersede, oversized frames, close), history index/branch/title/cache,
  live-only registry (list/sort/dedup, seq/streaming/handoff, unknown-id 404s),
  foreign-live detection (`session-presence.test.ts`: pi-status/pi-telecom
  records, dead pids, own/excluded pids, corrupt/missing files) plus the
  registry's `findForeignLive` probe hook, live `stopSession()`/`closeSession()` (`quit` +
  disconnect timeout), the tmux CLI launcher (`cli-launcher.test.ts`: `new-session` vs
  `new-window` argv, `-e` placement, `-t pi-web:`, label/env validation, no-shell cwd with
  spaces/quotes, `tmux_unavailable`/`launch_failed`, `pollLaunch`), the registry's
  launch/import/switch/close flow (`startCli` starting placeholder → live, `window_died`,
  `launch_timeout`, `importSession` idempotency + `already_live`, `resumeInto` via
  `switch_session` + handoff, cwd policy, `listImportable`), CLI cwd policy
  (`resolveCliCwdRoots`/`checkCliCwd`), HTTP API + SSE (snapshot first, seq/id,
  state/session/handoff/ping, entries paging/`?tail=`, 方案 A text cap + full
  entry, `?since=`/`Last-Event-ID` resume, `commands` endpoint, errors, static
  files, gzip negotiation for JSON/static vs identity for SSE, plugin list/web/RPC/SSE), plugin host unit tests (manifest validation,
  API compatibility, discovery order, duplicates, failure isolation, disposal
  order, multi-plugin extensions (`pi-web/<sub>/plugin.json`), web path safety
  incl. source/test rejection), CLI subprocess tests (`version`, foreground `start` +
  `status` + `stop`, `-d` daemon mode, `set-password`, `doctor`, `open`,
  refusal to kill unrelated pids), lock/single-instance/graceful shutdown.

Typecheck (optional; uses the frontend's installed TypeScript, no global
install): create a temp tsconfig with `strict`, `erasableSyntaxOnly`,
`verbatimModuleSyntax`, `allowImportingTsExtensions`, `module: ESNext`,
`moduleResolution: bundler`, `types: ["node"]` (+ typeRoots pointing at
`web/node_modules/@types`) including `server/src/**/*.ts` and
`server/test/**/*.ts`, then run `web/node_modules/.bin/tsc -p <tmp tsconfig>`.
Do not commit a machine-specific tsconfig.

## Limitations / deviations

- `PI_WEB_PI_BIN` is the `pi` binary the tmux CLI launcher starts (also listed in
  WEB_PROTOCOL.md; default `pi`); `pi-web doctor` checks it too.
- **CLI Live only**: the daemon-owned `pi --mode rpc` sessions
  (`new`/`resume`/`prewarm`/`stop`, auto-resume, idle auto-stop) and the on-disk history
  browsing are gone (see *CLI Live only* above). The React frontend (`web/`) is synced to the
  new routes and no longer calls the removed ones (`../web/README.md`).
- **tmux is required** for starting/importing CLI sessions: `tmux` missing or failing answers
  `503 tmux_unavailable`; there is no rpc or Windows fallback. Every launched session lives in
  the shared tmux session `pi-web` (one window per session, labels `cli-<8 hex>`); tags
  `@pi_web_launch` / `@pi_web_session` on the window are best effort and never required for
  correlation (the `hello.launchToken` match is).
- `POST /api/sessions/:id/close` closes a session only through the extension's internal `quit`
  command (`ctx.shutdown()`): no SIGTERM, no `kill-window` fallback, no second confirmation. A
  pi that never acknowledges → `500 quit_failed` and the session stays live; a window that is
  already gone has no live session to close (`404 not_found`).
- `ping` / `abort` / any command on an unknown or non-live session → `404 not_found`
  (there is no `not_live` / `live_elsewhere` answer on that route; `not_live` is used by
  `stopSession()` when the extension socket is already gone and by
  `POST /api/sessions/:id/resume-into` when `target` is not live).
- `SessionState` still carries `"offline"` and `SessionOwner` still carries `"daemon"` in
  the wire types even though the server produces neither — the frontend is converged
  together with its duplicated types (`web/src/types.ts`).
- `pi-web logout` intentionally works without authentication (it only clears
  the cookie).
- `GET /api/sessions/:id/stream` also emits `event: session` once after the
  initial snapshot and `event: snapshot` when entries are replaced; these are
  additive to WEB_PROTOCOL.md.
- History-index titles use the first user message in file order (not branch order) to avoid
  a full tree walk during indexing; the index enriches live records and backs the importable
  list.
- Multi-machine/remote exposure and TLS are out of scope for v1.
- Plugin reload, live enable/disable and the `default: "off"` toggle are not
  implemented in v1 (`default: "off"` plugins are listed but never loaded).
- `PluginRequest.method` carries the HTTP method (`POST` for RPC, `GET` for
  SSE); `path` is the request pathname and `query` the parsed query string.
