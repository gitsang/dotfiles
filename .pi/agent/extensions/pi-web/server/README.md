# pi-web daemon + CLI (`server/`)

Local daemon and CLI for the pi-web system: the Unix-domain-socket server the
`pi-web` pi extension connects to (`../PROTOCOL.md`), the HTTP + SSE API the
React frontend and plugins speak (`../WEB_PROTOCOL.md`), and the plugin host
(`../PIWEB_PLUGIN_SPEC.md`).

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
pi CLI/TUI process ──(pi-web extension, UDS NDJSON: PROTOCOL.md)──┐
                                                                  ▼
browser ──(HTTP + SSE, cookie auth: WEB_PROTOCOL.md)──▶  pi-web daemon  ──(pi --mode rpc, JSONL)──▶ pi child processes
local plugins ──(plugin.json + server facet in-process / web facet)──▶    └─(reads) pi session JSONL files (history)
```

| file | role |
|---|---|
| `bin/pi-web.js` | `#!/usr/bin/env node` wrapper → `src/cli.ts` |
| `src/cli.ts` | CLI: `start/status/stop/logs/set-password/service/doctor/version/open` |
| `src/daemon.ts` | orchestration: config/password bootstrap, single-instance lock, servers, graceful shutdown |
| `src/extension-server.ts` | UDS NDJSON **server** for extension connections (PROTOCOL.md v1) |
| `src/sessions.ts` | session registry: live extension + daemon-owned rpc + history merge, `seq` counter, SSE fan-out, command routing |
| `src/history.ts` | pi session JSONL scanning/indexing (stat-cached), branch reconstruction |
| `src/rpc-session.ts` | daemon-owned `pi --mode rpc` child: init, event normalization, command translation (`extension_ui_request` ignored) |
| `src/plugins.ts` | plugin host: manifest discovery/validation, server facet loader, RPC/SSE/web asset routing |
| `src/http.ts` | HTTP API, SSE streams, static frontend, auth middleware, Host/Origin checks |
| `src/auth.ts` | password verify, HMAC cookie tokens, Bearer auth, login rate limiting |
| `src/config.ts` | `server.json` load/save (0600), scrypt password hashing, cookie secret derivation, pid file |
| `src/paths.ts` | runtime/socket/data/sessions/web dir resolution, pi-status/pi-telecom record dirs, Host/Origin helpers |
| `src/session-presence.ts` | foreign-live detection: reads the pi-status store (`<pid>.json`) and pi-telecom presence (`<sessionId>.json`) records, alive-pid check, own/rpc pids excluded |
| `src/lock.ts` | single-instance lock + stale socket detection/cleanup |
| `src/service.ts` | systemd user unit + launchd plist text builders (pure) |
| `src/wire.ts` | shared wire types/constants/sanitizers |
| `src/entries.ts` | pure entry paging: tail windows, opaque cursors, byte budget, per-entry text cap + `entryRef` |
| `src/log.ts` | timestamped logger (stdout/stderr + optional file) |
| `fixtures/fake-pi.mjs` | scripted fake `pi --mode rpc` used by the tests |
| `test/*.test.ts` | `node:test` suites (hermetic: temp dirs, ephemeral ports, fake extension/plugin/pi) |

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
| `PI_WEB_SESSION_DIR` | pi sessions root for history (else `PI_CODING_AGENT_SESSION_DIR`, else `<agent dir>/sessions`) |
| `PI_WEB_WEB_DIR` | static frontend dir (else `--web-dir`, else `<repo>/web/dist`) |
| `PI_WEB_PI_BIN` | **test/dev override** for the `pi` binary used for daemon-owned `pi --mode rpc` children (default `pi`). |
| `PI_WEB_PLUGINS_DIRS` | colon-separated extra plugin roots; each entry is a directory whose immediate subdirectories contain `plugin.json`. |
| `PI_WEB_IDLE_TIMEOUT_MS` | idle auto-stop timeout for daemon-owned sessions (default `600000` ms = 10 min; `0` disables). |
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

Errors: `{ok:false, error:"code", message?}`. Status codes: 400/401/403/404/
405/409/413/429/500/502/503.

| method + path | notes |
|---|---|
| `GET /api/health` | no auth: `{ok,name:"pi-web",version,pid,uptimeSec,port}` |
| `GET /api/keybindings` | `{exists, actions:{actionId:[chord]}}` from `<agentDir>/keybindings.json` (the pi TUI keybinding file, read-only; string values become one-element lists, `$schema` dropped); missing → `exists:false`, invalid JSON → `exists:true, actions:{}` |
| `POST /api/auth` | login |
| `GET /api/auth/status` | no auth |
| `POST /api/logout` | clear cookie |
| `GET /api/sessions` | `{sessions: SessionSummary[]}` (busy first, then `updatedAt` desc; live/daemon wins over history, dedup also by sessionFile) |
| `POST /api/sessions/new {cwd?}` | spawns daemon-owned `pi --mode rpc` in `cwd` (default `$HOME`); `201 {ok:true,id}`; invalid cwd → `400 invalid_cwd`; spawn failure → `500 spawn_failed` |
| `GET /api/sessions/:id` | `{session, snapshot}`; 404 unknown; `?tail=<n>` sets the snapshot tail window (default 10, clamp 80); single-entry text capped at 32 KiB (`MAX_ENTRY_TEXT_BYTES`, marked `truncated`+`originalBytes`/`keptBytes`/`entryRef`), then the 1 MiB response byte budget |
| `POST /api/sessions/:id/resume` | history → daemon (`pi --mode rpc --session <abs>` with `PI_WEB_DISABLE=1`); `200 {ok:true,id}`; `409 already_live` (`pid` + `message:"live in pi process <pid>"` when the session is live in a terminal pi — nothing is spawned); `404 not_found` |
| `POST /api/sessions/:id/prewarm` | history → starts the same auto-resume in the background (single-flight, idempotent), returns immediately `202 {ok:true,disposition:"starting",starting:true}`; live/daemon/foreign-live → `200 {ok:true,disposition:"live"}` (no spawn); unknown → `404` |
| `POST /api/sessions/:id/stop` | closes the session: `200 {ok:true,closed:"live"}` — the terminal pi is asked to quit (internal `quit` command → `ctx.shutdown()`) and its socket must close within 5s, else `500 quit_failed`; `200 {ok:true,closed:"daemon"}` — graceful stop of a daemon-owned child (stdin EOF → SIGTERM 3s → SIGKILL 5s); `409 not_daemon_owned` for history |
| `POST /api/sessions/:id/command` | `{command, ...fields}` → `200 {ok:true,data?}` or `200 {ok:false,error}`; history sessions auto-resume for `prompt`/`set_model`/`set_thinking`/`compact`/`new_session`/`reload`/`set_session_name`; `409 not_live` on history for `abort`/`ping`; 404 unknown session |
| `GET /api/sessions/:id/entries?before=<cursor>&limit=<n>` | `SessionEntriesPage` (backward paging over the active branch; default limit 80, clamp 200; same 32 KiB text cap + 1 MiB byte budget as snapshots); 404 unknown; 409 `cursor_stale` for an unresolvable cursor |
| `GET /api/sessions/:id/entries/:entryRef/full` | `SessionEntryFull` (`{sessionId, entryRef, entry, entryBytes}`): the FULL untruncated entry for a truncation marker's `entryRef` (raw `entry.id` accepted); live/daemon/history alike, read-only; 404 `not_found` (unknown session) / `entry_not_found` (unknown ref); 413 `entry_too_large` above `MAX_ENTRY_FULL_BYTES` (16 MiB) |
| `GET /api/sessions/:id/commands` | `{commands:[{name,description?,source}]}`: live extension → `get_commands`, daemon rpc → RPC `get_commands`, history → `[]`; 404 unknown |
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
`quit` used by `/stop` on a `live` session (dispatch `/pi-web-internal-quit` →
`ctx.shutdown()`). Command-level failures (`busy`,
`timeout`, `not_found`, `session_mismatch`, `invalid_request`,
`unknown_command`, ...) are returned with HTTP 200 and `{ok:false,error}`.
`compact` acks immediately (`{disposition:"dispatched_unconfirmed"}`) and completion
arrives as a `snapshot`; timeouts: `prompt` 120s (pi only acks it after its prompt
preflight — auto-compaction check + `before_agent_start` — and a prompt timeout is
reported as `{ok:true, data:{disposition:"pending"}}` instead of an error, because pi
already has the message queued), everything else 30s (models fetch 10s).

**Auto-resume on interaction (P1)**: on a `history` session the commands
`prompt`, `set_model`, `set_thinking`, `compact`, `new_session`, `reload`,
`set_session_name` transparently resume the session first (spawn `pi --mode rpc --session <abs>`
with `PI_WEB_DISABLE=1`, wait up to 15s until ready) and then run on the new
daemon-owned session, returning the command's normal result. Concurrent
commands share one in-flight spawn. Resume failure → `200 {ok:false,
error:"spawn_failed"}`; a resume that outlives the 15s wait → `200 {ok:true,
data:{disposition:"pending"}}` (the spawn keeps going in the background and the
command is forwarded to it once it is ready). A session **live in another pi
process** is never resumed: `200 {ok:false, error:"live_elsewhere", pid,
message:"live in pi process <pid>"}` (see "Session liveness across processes"). SSE subscribers attached to the history
id get an `event: snapshot` (source `daemon`) + `event: session` as soon as the
session becomes live and keep receiving its events. `get_snapshot` /
`get_models` / `get_commands` on history stay read-only without resuming
(`get_commands` → `[]`); `abort` / `ping` on history →
`409 not_live`. `reload` resumes and then runs the hidden extension reload on
the rpc child.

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
  fields). Only the response is capped: the registry keeps the full entry, and history sessions
  re-read the file.
- **Full entry on demand**: `GET /api/sessions/:id/entries/:entryRef/full` returns
  `{sessionId, entryRef, entry, entryBytes}` with the untruncated entry (same live/daemon/history
  lookup, read-only, no byte budget). Unknown ref → `404 entry_not_found`; an entry above
  `MAX_ENTRY_FULL_BYTES = 16 MiB` → `413 entry_too_large`. Live `message_end` SSE frames are
  forwarded as-is; the next snapshot/page carries the capped, marked entry.

### SSE wire shape (session stream)

On every connect: `event: snapshot` with the full `SessionSnapshot` (fresh,
`seq` = current watermark), then `event: session` with the `SessionSummary`.

Live events are named SSE `event` frames (`addEventListener("event", ...)`) with `id: <seq>`:

```
id: 2
event: event
data: {"seq":2,"event":{"type":"message_delta","sessionId":"...","messageTs":42,"contentIndex":0,"kind":"text","delta":"Hel"}}
```

Control events: `event: session` (summary changes: state, message_end,
disconnect, stop), `event: snapshot` (entries changed: extension snapshot after
hello/tree/compact, daemon `get_snapshot`/`new_session` refresh),
`event: handoff` `{previousSessionId, sessionId, reason}` (sent on the old
session's stream when a new `hello` carries `handoff`, followed by an offline
`session` event and stream close), `event: ping` `{}` every 15s.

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
- Streams are kept open after extension disconnects (`event: session` reports
  history/offline); daemon-owned child exits send `event: session` (offline) +
  `event: snapshot` and then end the stream; a `new_session`
  command on a daemon session rekeys the session:
  the old stream receives an offline `session` event and closes.
- An SSE stream keeps a daemon-owned session from idle auto-stop; closing the
  last stream re-arms the idle timer.
- `POST /api/sessions/:id/command {command:"new_session"}` on a **daemon**
  session returns `{ok:true, data:{cancelled:false, id:"<new session id>"}}` so
  the UI can navigate to the new id (extension-backed sessions return
  `{disposition:"dispatched_unconfirmed"}`; the new session appears via
  `handoff`/sessions list).

## Extension bridge (daemon side of PROTOCOL.md)

- Socket dir 0700 / socket 0600; accepts multiple concurrent connections.
- `hello` with `proto !== 1` → `result{ok:false,error:"unsupported_proto"}` then close.
- A new `hello` for a known `sessionId` supersedes the old connection (old
  socket destroyed; its pending commands resolve `{ok:false,error:"disconnected"}`).
- `hello.handoff.previousSessionId` moves the old session to history/offline,
  emits `session` + `handoff` on its stream and closes that stream.
- `snapshot` replaces entries/leaf/metadata and emits `event: snapshot`.
- Live events are validated/normalized, cached into the session record
  (`streaming` draft accumulation on `message_delta`, cleared on assistant
  `message_end` or idle `state`), assigned `seq`, and fanned out.
- `message_end` also appends a synthetic entry (`id: "w<n>"`, `parentId` =
  current leaf) to the cached snapshot so new/reconnecting clients see the
  latest messages before the next extension snapshot; the next authoritative
  `snapshot` replaces it.
- Commands carry a daemon-chosen `id` and `sessionId`; extension `result`
  frames resolve the pending HTTP request; unknown command types are rejected
  locally with `unknown_command`; malformed/oversized frames are skipped
  without dropping the connection (max inbound frame 256 MiB).
- On `hello` the daemon asks the extension for `get_models` (5s/10s timeout) to
  populate the model picker; failures are ignored (`models: []`).

## Daemon-owned `pi --mode rpc` sessions

Spawned as `pi --mode rpc` (resume adds `--session <abs file>`) with
`PI_WEB_DISABLE=1` and cwd = session cwd (or `$HOME` / requested cwd), stdin
kept open, stdout split on LF only (never `readline`), non-JSON lines ignored,
stderr tail kept for exit diagnostics.

Init: `get_state`, `get_entries`, `get_available_models`, `get_session_stats`.
`entries` for snapshots = active branch reconstructed by walking `parentId`
from `leafId`; refreshed via coalesced `get_entries` after `message_end`,
`compaction_end`, `entry_appended`, `get_snapshot`, and `new_session`.

Event normalization (RPC docs/json.md → wire events):

| RPC record | wire event |
|---|---|
| `agent_start` / `agent_settled` | `state` (`busy` / `idle`) |
| `message_update` with `assistantMessageEvent.text_delta` / `thinking_delta` | `message_delta` (`kind: "text" \| "thinking"`, `messageTs` from assistant `message_start`, `contentIndex`) |
| `message_end` | `message_end` |
| `tool_execution_start` / `_update` / `_end` | `tool_start` / `tool_update` (partial bounded to 8 KiB preview) / `tool_end` (`durationMs`) |
| `thinking_level_changed`, `session_info_changed` | `state` |
| `compaction_start` | `state` with `state:"busy"` and `compaction:{reason}` (reason normalized to `manual`/`threshold`/`overflow`) |
| `compaction_end` | `state` clearing `compaction` (state stays `busy` if the agent is still running), then entries refresh + stats |

RPC `extension_ui_request` records (dialogs and fire-and-forget surfaces) are
ignored — `ctx.ui` is not bridged.

Commands:

- `prompt`: busy (streaming) + no `deliverAs` → `busy`; busy + `deliverAs:"steer"` → RPC `steer`; busy + `"followUp"` → RPC `follow_up`; idle → RPC `prompt` (images mapped to `{type:"image",data,mimeType}`). Result `{ok:true, data:{disposition:"dispatched_unconfirmed"}}` (same shape as the extension); when the ack does not arrive within the prompt timeout the result is `{ok:true, data:{disposition:"pending"}}` (pi only acks after its preflight; the message still runs, so it must not be retried). RPC `streaming` errors map to `busy`. RPC `prompt` expands skill commands / prompt templates on pi's side.
- `abort` → RPC `abort`; `set_model` → RPC `set_model` (errors map to `not_found`/`no_auth`/`set_model_failed`); `set_thinking` → RPC `set_thinking_level` (`invalid_level` for bad values); `compact` → sends RPC `compact` without waiting for the response (acks immediately; `compaction_start`/`compaction_end` normalize to `state` events carrying `compaction {reason}` then `null`, and `compaction_end` refreshes entries/stats); `get_snapshot` → refresh state/entries/stats; `get_models` → cached/refreshed model list; `get_commands` → RPC `get_commands`, mapped to `{name, description?, source}` (extra fields such as `sourceInfo` stripped; `list_commands_failed` on error); `new_session` → RPC `new_session` then re-init (new session id rekeys the registry entry, old id falls back to history); `set_session_name` → RPC `set_session_name` then refresh state; `ping` → `{pong:true}`.
- `reload` on a daemon-owned rpc session confirms the pi-web extension registered `/pi-web-internal-reload`, then sends that hidden extension command through RPC `prompt` (pi's RPC mode has no native reload command); it returns `{ok:false,error:"unsupported"}` when the extension is not installed. `set_session_name` → RPC `set_session_name`; `new_session` rekeys the session id.
- `expandPromptTemplates:false` cannot disable pi's built-in expansion in RPC mode (pi expands skill commands/prompt templates automatically).
- Child exit: session leaves the registry, SSE subscribers get `event: session` with an offline summary (prefers the history index) plus `event: snapshot`, and the stream ends; `error` carries the exit code/stderr tail for unexpected exits.
- Stop: close stdin → SIGTERM after 3s → SIGKILL after 5s (6s give-up).
- **Idle auto-stop (P1)**: a daemon-owned session that is `idle`, has no command
  in flight and no SSE subscribers is stopped automatically after
  `PI_WEB_IDLE_TIMEOUT_MS` (default 600000 ms; `0` disables) using the same stop
  sequence, then becomes `history` (subscribers, if any raced in, get the
  offline `session` + `snapshot` events). The timer is (re)armed by
  commands, rpc events, `busy`→`idle` state changes and SSE subscribe/unsubscribe;
  timers are unref'd and cleared on shutdown. Tests can override it with the
  `idleTimeoutMs` registry/daemon option or the env var.

### Session liveness across processes (never two pi on one session)

A session must never be run by two pi processes at once (the terminal pi and a
daemon-owned `pi --mode rpc --session <file>` would fight over the same session
file and the telecom line). Because a terminal pi's pi-web extension can be
disconnected for a few seconds, "in `live`" is not a reliable liveness signal, so
`src/session-presence.ts` also reads the two records every local pi process
already publishes:

- pi-status store — `$XDG_RUNTIME_DIR/pi-status/<pid>.json` (`{pid, sessionId, …}`),
  else `<tmpdir>/pi-status-<uid>` (`resolveStatusStoreDir`).
- pi-telecom presence — `$XDG_RUNTIME_DIR/pi-telecom/presence/<sessionId>.json`
  (`{id, pid, ticks, …}`), `PI_TELECOM_DIR` first, else `<tmpdir>/pi-telecom-<uid>/presence`
  (`resolveTelecomPresenceDir`).

A record only counts while its pid is alive; the daemon's own pid and its rpc
children are excluded (they publish the same records for the sessions they read).
Guards in `sessions.ts`:

- `resumeSession`, `ensureDaemon` (auto-resume command branch) and `prewarm` check
  before spawning: a foreign-live session is refused (`already_live` /
  `live_elsewhere` + `pid` / prewarm `disposition:"live"`) and nothing is spawned.
- `spawnDaemon` re-checks after `rpc.start()` and before registering the record: if
  the session became `live` (or foreign-live) while the child was starting, the
  child is stopped again and `already_live` is thrown — no `daemon` record, no
  duplicate notifications.
- `handleHello`: if a terminal pi reconnects for a session the daemon owns, the
  daemon logs a warning, stops the rpc child (`expected` exit) and drops the
  daemon record — the human process wins.

## P1 summary (auto-resume, prewarm, commands, idle stop)

- `GET /api/sessions/:id/commands` + `POST .../command {command:"get_commands"}`:
  live extension → extension `get_commands`; daemon rpc → RPC `get_commands`;
  history → `{commands: []}`. Sanitized to `{name, description?, source}`.
- `POST /api/sessions/:id/prewarm`: background single-flight resume for a
  history session (`202 {ok:true,disposition:"starting",starting:true}`), no-op
  for live/daemon/foreign-live (`200 {ok:true,disposition:"live"}`), `404` unknown. Failures are logged and the
  in-flight entry is cleared so the next command retries.
- Auto-resume on interaction for history sessions: `prompt`, `set_model`,
  `set_thinking`, `compact`, `new_session`, `reload`, `set_session_name`; single-flight spawn shared
  by concurrent commands; waits up to 15s (`spawn_failed` / `timeout` results);
  existing SSE subscribers on the history id receive the live `snapshot` +
  `session` update and the session's events; the session id stays the same.
- `ctx.ui` bridging was removed (no `snapshot.ui`, no `pendingUiPrompts`, no
  surface/dialog wire events).
- Compaction status: `compaction {reason}` on state/snapshot/summary while
  compacting; extension hooks `session_before_compact` / `session_compact` /
  `session_compact_failed` and RPC `compaction_start` / `compaction_end` feed
  it (cleared on end/offline/history).
- `set_session_name` command forwards to the extension/RPC and updates the title.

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
- History sessions: `source:"history", live:false, state:"offline", compaction:null,
  owner:null`, snapshot `seq` = current watermark, `models: []`,
  `contextUsage: null`.

## Single instance, shutdown, service

- Lock `<lockPath>` (pid inside, 0600): live pid → `AlreadyRunningError`
  (`start` exits 1; `-d` reports the running URL and exits 0); stale locks and
  stale socket files are replaced/removed atomically. `<dataDir>/pi-web.pid` is
  written on start.
- SIGINT/SIGTERM (and SIGHUP for foreground `start`) → stop accepting, close
  SSE, stop daemon-owned rpc children (stdin EOF + SIGTERM/SIGKILL), close the
  extension server, stop the plugin host (dispose registrations), remove
  pid/lock/socket. A second signal
  force-exits.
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
  server; temp plugin roots with fixture plugins; a scripted fake
  `pi --mode rpc` (`fixtures/fake-pi.mjs`) injected via `PI_WEB_PI_BIN`. No
  real model APIs, no network, no global installs.
- Coverage: paths/env precedence + socket-path parity with the extension,
  `server.json`/scrypt/auth tokens/rate limiting, extension UDS server
  (proto reject, hello/snapshot/events, command correlation, timeouts,
  supersede, oversized frames, close), history
  index/branch/title/cache, registry merge/dedup/sort/seq/streaming/handoff/
  daemon lifecycle, auto-resume/single-flight/prewarm, foreign-live detection
  (`session-presence.test.ts`: pi-status/pi-telecom records, dead pids, own
  pid/rpc pids, corrupt/missing files), spawn-race and live-hello takeover,
  live `/stop` (`quit` + disconnect timeout), idle auto-stop
  (activity/subscribers/`0`), RPC session normalization/commands/
  `get_commands`/`new_session`/stop escalation/exit, HTTP API +
  SSE (snapshot first, seq/id, state/session/handoff/ping, `commands`
  endpoint, prewarm 202/200/404, auto-resume over SSE, idle stop, errors, static
  files, plugin list/web/RPC/SSE), plugin host unit tests (manifest validation,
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

- `PI_WEB_PI_BIN` is a test/dev env override (also listed in WEB_PROTOCOL.md)
  (default `pi`).
- `reload` on a daemon-owned rpc session sends the hidden `/pi-web-internal-reload` extension command; it returns `{ok:false,error:"unsupported"}` when the pi-web extension is not installed.
- `ping` on a history session returns `409 not_live` (not `{pong:true}`);
  `get_snapshot` / `get_models` / `get_commands` are the read-only history
  commands that never spawn a child.
- History auto-resume keeps the session id from the session file header; if a
  child ever reported a different id, subscribers on the original history id
  would not be rekeyed (pi keeps the header id in practice).
- Idle auto-stop fires on real timers (unref'd) with a 15s default resume wait;
  both are overridable in tests (`idleTimeoutMs` / `resumeTimeoutMs` options,
  `PI_WEB_IDLE_TIMEOUT_MS` env).
- `pi-web logout` intentionally works without authentication (it only clears
  the cookie).
- `GET /api/sessions/:id/stream` also emits `event: session` once after the
  initial snapshot and `event: snapshot` when entries are replaced; these are
  additive to WEB_PROTOCOL.md.
- History titles use the first user message in file order (not branch order)
  to avoid a full tree walk during indexing; `GET /api/sessions/:id` returns
  the active branch entries.
- Multi-machine/remote exposure and TLS are out of scope for v1.
- Plugin reload, live enable/disable and the `default: "off"` toggle are not
  implemented in v1 (`default: "off"` plugins are listed but never loaded).
- `PluginRequest.method` carries the HTTP method (`POST` for RPC, `GET` for
  SSE); `path` is the request pathname and `query` the parsed query string.
