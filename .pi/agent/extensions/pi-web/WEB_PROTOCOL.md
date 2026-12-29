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
  shown twice.
- `GET /api/sessions` → `{ sessions: SessionSummary[] }` (sorted: busy first, then updatedAt desc).
- `POST /api/sessions/new` `{ cwd?: string }` → spawns a daemon-owned `pi --mode rpc` session in
  `cwd` (default: `$HOME`); `201 { id }`.
- `POST /api/sessions/:id/resume` → for a `history` session: daemon spawns
  `pi --mode rpc --session <abs sessionFile>` with env `PI_WEB_DISABLE=1` and cwd = session cwd;
  becomes `source: "daemon"`; `200 { ok: true }`. If already live (any owner) → `409 { ok:false, error:"already_live" }`.
  If session file missing → `404 { error:"not_found" }`.
- `POST /api/sessions/:id/stop` → stop a `daemon`-owned rpc child gracefully (close stdin, SIGTERM
  after 3s, SIGKILL after 5s); becomes `history`. For `live`/`history` → `409 { ok:false, error:"not_daemon_owned" }`.
- `GET /api/sessions/:id` → `{ session: SessionSummary, snapshot: SessionSnapshot }`; `404` unknown.
  The snapshot's `entries` is the tail window of the active branch (see Entry pagination below);
  older entries come from `GET /api/sessions/:id/entries`.
- `GET /api/sessions/:id/entries?before=<cursor>&limit=<n>` → `SessionEntriesPage`; see Entry pagination below.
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
  entries: unknown[],                // TAIL window of the active branch (raw pi branch entries, docs/session-format.md)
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

Snapshot trimming: `entries` is the last `DEFAULT_ENTRY_PAGE_SIZE = 80` entries of the active
branch (root → leaf order), or the full branch when it has `<= 80` entries. The server retains
the full active branch for live/daemon sessions in memory and for history sessions via the
history branch reader, so older entries can always be paged in.

#### Entry pagination (`GET /api/sessions/:id/entries`)

Fetches older pages of the active branch for `history`, `live` and `daemon` sessions uniformly
(authenticated like the other session routes).

- Query: `before=<cursor>` (optional), `limit=<n>` (optional).
  - Omit `before` → tail page (same window as the snapshot).
  - `before` is the opaque cursor from a snapshot's `entriesBefore` or a previous page's `before`.
  - `limit` default **80** when absent, invalid or `<= 0`; clamped to `1..200`
    (`MAX_ENTRY_PAGE_SIZE = 200`).
- Response `200`: `SessionEntriesPage`

```ts
interface SessionEntriesPage {
  sessionId: string,
  entries: unknown[],    // ascending root → leaf, immediately older than `before` (or the tail page)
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

### Session stream (SSE)

- `GET /api/sessions/:id/stream` → `Content-Type: text/event-stream`, `Cache-Control: no-cache`,
  connection kept open. Cookie auth.
- On every connect (and reconnect) the daemon first sends:
  - `event: snapshot` + `data: <SessionSnapshot JSON>` (fresh snapshot, current `seq`;
    `entries` is tail-trimmed to `DEFAULT_ENTRY_PAGE_SIZE = 80` with `entriesTruncated`/
    `entriesBefore`/`entriesStart`/`entryCount`/`usage`; older entries via `/entries`).
- `snapshot` control events broadcast when a session changes (state/entries refresh, spawn,
  exit) are tail-trimmed the same way.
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
  - Live (`owner:"cli"`) sessions: daemon forwards as an extension command (own id) and maps the
    extension `result` to the HTTP response (timeout: prompt/abort/ping 30s, set_model/set_thinking/
    get_models/get_snapshot 30s, compact 10 min; timeout → `{ok:false, error:"timeout"}`).
  - Daemon-owned rpc sessions: daemon translates to pi `--mode rpc` commands / events; same result shape.
  - **Auto-resume on interaction (P1)**: for a `history` session, commands
    `prompt`, `set_model`, `set_thinking`, `compact`, `new_session`, `reload`, `set_session_name` first
    transparently resume the session (spawn `pi --mode rpc --session <file>` with
    `PI_WEB_DISABLE=1`, wait up to 15s until ready; concurrent commands share one
    in-flight resume) and then execute on the new daemon-owned session; the HTTP
    response is the command result (`spawn_failed`/`timeout` on failure). The client
    does not call `/resume` explicitly.
    `get_snapshot` / `get_models` on history still serve read-only without resuming
    (`models: []`); `get_commands` on history → `{ commands: [] }`; `abort` / `ping`
    on history → `{ ok:false, error:"not_live" }` (ping may return ok with pong).
    Other endpoints unchanged.
  - Live (`owner:"cli"`) sessions: daemon forwards as an extension command (own id) and maps the
    extension `result` to the HTTP response (timeout: prompt/abort/ping 30s, set_model/set_thinking/
    get_models/get_commands/get_snapshot 30s, compact 10 min; timeout → `{ok:false, error:"timeout"}`).
  - Daemon-owned rpc sessions: daemon translates to pi `--mode rpc` commands / events; same result shape.
- `POST /api/sessions/:id/prewarm` (P1): for a `history` session, start the same
  auto-resume in the background (single-flight, idempotent) and return immediately:
  `202 { ok:true, starting:true }`. Live/daemon session → `200 { ok:true, starting:false }`.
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
The full manifest schema, server/web `ctx` APIs, slots (`sidebar.left` in v1),
shared React rules, lifecycle, versioning and trust model are specified in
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
    re-reading the whole JSONL for successive page requests. Full `record.entries` stays in
    memory for live/daemon sessions (snapshots slice a tail window at emission time only).
  - Per-session `seq` counter (starts at 1; snapshot.seq = current; every emitted event ++),
    per-session ring buffer optional (since every SSE connect/reconnect gets a fresh snapshot).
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
left sidebar (sessions grouped by project + plugin slot `sidebar.left`) and main chat area.
Plugin web facets are dynamically imported from `/api/plugins/:name/web/...` and register
React components into host slots; bare `react` / `react/jsx-runtime` / `react-dom` /
`react-dom/client` resolve through the document import map to the host's shared React
platform (`/sdk/*.js`). Use only the HTTP/SSE API above (cookie auth, EventSource).
Details are in `PIWEB_PLUGIN_SPEC.md` and `web/README.md`.
