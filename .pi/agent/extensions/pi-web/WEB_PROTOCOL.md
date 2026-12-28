# pi-web web protocol v1 (daemon ↔ browser / CLI / panels)

Status: draft, v1. Companion to `PROTOCOL.md` (extension ↔ daemon).

- **Extension ↔ daemon**: `PROTOCOL.md` (NDJSON over `$RUNTIME/pi-web/agent.sock`).
- **Daemon ↔ browser**: HTTP + SSE on the configured hostname (default `0.0.0.0`) and port (this file).
- **Panel provider ↔ daemon**: panel descriptor file + UDS NDJSON (this file, "Panels").

All names are `pi-web` (no `pi-webui` / `pi-web-control` / `pi-web-ui`).

## Paths and configuration

Runtime dir (same resolution as the extension's `protocol.ts`):

1. `$XDG_RUNTIME_DIR/pi-web` when `XDG_RUNTIME_DIR` is set and absolute
2. else `/tmp/pi-web-<uid>`

Inside the runtime dir (0700):

- `agent.sock` (0600) — extension bridge UDS server (daemon listens; see `PROTOCOL.md`).
- `panels/` (0700) — panel descriptor files written by panel providers (e.g. pi-panel).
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
- `PI_WEB_DATA_DIR`, `PI_WEB_SOCKET` (socket path, must match extension), `PI_WEB_SESSION_DIR` (explicit pi sessions root), `PI_WEB_WEB_DIR` (static frontend dir), `PI_WEB_PI_BIN` (override the `pi` binary path; tests/dev), `PI_WEB_DISABLE` (consumed by the extension, not the daemon)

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
- `DELETE /api/sessions/:id` — optional v1 (delete file via trash/rm only for non-live); may be omitted.

SessionSnapshot (same shape for live, daemon and history):

```ts
{
  id: string,
  source: "live" | "daemon" | "history",
  state: "busy" | "idle" | "offline",
  model: { provider: string, id: string } | null,
  thinkingLevel: string | null,
  contextUsage: { tokens: number | null, window: number, percent: number | null } | null,
  title: string,
  cwd: string,
  sessionFile: string | null,
  live: boolean,
  owner: "cli" | "daemon" | null,
  seq: number,                       // event watermark; subsequent events carry seq > snapshot.seq
  entries: unknown[],                // raw pi branch entries (docs/session-format.md)
  streaming: { messageTs: number | null, text: string, thinking: string } | null,
  pendingUiPrompts: UiPromptRequest[],   // open bridged dialogs
  models: { provider: string, id: string }[],   // available models for the picker (may be empty)
  ui: UiSurfaces                     // current plugin UI surfaces (empty object fields for history)
}
```

UiSurfaces (P1; same shape as `PROTOCOL.md`):

```ts
{
  statuses: Record<string, string>,                            // setStatus map (insertion order)
  widgets: { key: string, placement: "aboveEditor" | "belowEditor", lines: string[] }[],
  header: string[] | null,                                     // setHeader lines
  footer: string[] | null,                                     // setFooter lines
  windowTitle: string | null                                   // setTitle
}
```

- Live extension sessions: `snapshot.ui` comes from the extension's snapshot; the
  daemon tracks and forwards `notice`, `status`, `widget`, `header`, `footer`,
  `window_title`, `editor_text` wire events (see `PROTOCOL.md` §UI surfaces).
- Daemon-owned rpc sessions: the daemon tracks the same `UiSurfaces` from pi RPC
  `extension_ui_request` records (`notify` → `notice`, `setStatus` → `status`,
  `setWidget` (`widgetLines`, `widgetPlacement`) → `widget`, `setTitle` →
  `window_title`, `set_editor_text` → `editor_text` set; dialogs as before) and
  includes the current state in snapshots. Surfaces reset when a new child starts
  (`resume` / `new_session`).
- History/offline snapshots use empty surfaces: `statuses:{}`, `widgets:[]`,
  `header:null`, `footer:null`, `windowTitle:null`.

UiPromptRequest: `{ requestId, kind: "confirm"|"select"|"input"|"editor", title, message?, options?, placeholder?, prefill?, timeoutMs }`.

### Session stream (SSE)

- `GET /api/sessions/:id/stream` → `Content-Type: text/event-stream`, `Cache-Control: no-cache`,
  connection kept open. Cookie auth.
- On every connect (and reconnect) the daemon first sends:
  - `event: snapshot` + `data: <SessionSnapshot JSON>` (fresh snapshot, current `seq`).
- Then live events, each as a **named SSE event `event`** with `id: <seq>` and
  `data: { "seq": number, "event": <ExtensionEvent> }`:
  - `<ExtensionEvent>` uses the **exact extension protocol event shapes** from `PROTOCOL.md`
    (`message_delta`, `message_end`, `tool_start`, `tool_update`, `tool_end`, `state`,
    `ui_prompt`, `ui_prompt_settled`, `notice`, `status`, `widget`, `header`, `footer`,
    `window_title`, `editor_text`) — both for live extension sessions and for daemon-owned
    rpc sessions (daemon normalizes RPC events/records into the same shapes; `sessionId` is the session id).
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
    `set_session_name { name }`, `ui_prompt_result { requestId, outcome }`, `ping`.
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
    / `ui_prompt_result` on history → `{ ok:false, error:"not_live" }` (ping may
    return ok with pong). Other endpoints unchanged.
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
- `state`: `{ sessionId, state, model, thinkingLevel, contextUsage, title, sessionFile }`
- `message_delta`: `{ sessionId, messageTs, contentIndex, kind: "text"|"thinking", delta }`
- `message_end`: `{ sessionId, message }` (AgentMessage)
- `tool_start`: `{ sessionId, toolCallId, toolName, args }`
- `tool_update`: `{ sessionId, toolCallId, toolName, partial }`
- `tool_end`: `{ sessionId, toolCallId, toolName, isError, durationMs? }`
- `ui_prompt` / `ui_prompt_settled` as in `PROTOCOL.md`.
- `result` is consumed by the daemon (not forwarded).

Daemon-owned rpc sessions: translate pi `--mode rpc` stdout JSONL per
`docs/rpc.md`, `docs/json.md`, `docs/rpc-commands.md`, `docs/rpc-extension-ui.md` into the
above shapes (assistant stream deltas → `message_delta`, `message_end` → `message_end`,
tool events → `tool_*`, `agent_start`/`agent_settled` + model/thinking changes → `state`,
RPC `extension_ui_request` → `ui_prompt` + reply `extension_ui_response` on `ui_prompt_result`).

## Panels

Panel providers (first: `pi-panel`) register a web panel by writing a descriptor and serving a
UDS NDJSON protocol the daemon consumes.

### Descriptor file

Path: `<runtimeDir>/panels/<id>.json` (e.g. `pi-panel.sidebar.json`), 0600, atomic tmp+rename.
Stale descriptors (pid dead, socket unreachable, or `updatedAt` older than 60s without heartbeat)
are ignored/cleaned up.

```json
{
  "proto": 1,
  "id": "pi-panel.sidebar",
  "title": "Agents",
  "provider": "pi-panel",
  "panelProto": "pi-panel/sidebar@1",
  "transport": { "kind": "uds-ndjson", "path": "/run/user/1000/pi-panel/webui-<hash>.sock" },
  "pid": 12345,
  "storeDir": "/run/user/1000/pi-status",
  "tmuxServerId": "default",
  "defaultWidth": 34,
  "updatedAt": 1700000000000
}
```

- `id`: `<provider>.<panel>`; `title`: display name; `pid`: owning daemon pid (liveness);
  `updatedAt`: epoch ms, refreshed at least every 30s (or heartbeat on socket);
  `transport.path`: UDS NDJSON socket path; `panelProto`: protocol name + version.
- v1 supports exactly `panelProto: "pi-panel/sidebar@1"`.

### Panel HTTP API (browser ↔ daemon)

- `GET /api/panels` → `{ panels: [{ descriptor: PanelDescriptor, available: boolean, error?: string }] }`
- `GET /api/panels/:id/stream` → SSE: cookie auth.
  - `event: panel` `data: { id, title, available }` (on open/changes)
  - `event: frame` `data: PanelFrame` (forwarded frames; latest frame also sent immediately on connect if cached)
  - `event: ping` every 15s
- `POST /api/panels/:id/action` `{ "t": "resize", "width": number }` or `{ "t": "toggle", "agentId": string }` or `{ "t": "ping" }` → forwards the same record to the panel UDS; `{ ok: true }` (404 unknown panel, 502 panel unavailable).

PanelFrame (from the pi-panel sidebar renderer, viewport-independent):

```ts
{
  rows: { text: string, focused?: string, agentId?: string, animating?: boolean }[],
  hits: { row: number, kind: "jump" | "toggle", agentId: string, paneId?: string, windowId?: string, serverId?: string }[],
  totalRows: number,
  animating: boolean,
  agents: { agentId: string, paneId?: string, windowId?: string, serverId?: string }[],
  collapsed?: string[],
  storeRecordCount?: number,
  width?: number,
  seq?: number
}
```

- Browser renders `rows[].text` (the daemon requests `color: false`, so rows are plain text; `focused` is absent). `hits` map clicks: `toggle` → `POST action {t:"toggle", agentId}`; `jump` → frontend navigates to the session whose `id === agentId` or whose `pid === Number(agentId)` (agentId is `sessionId` else `String(pid)` per pi-panel).
- `animating: true`: browser may re-render at ~100ms (frames keep coming from the panel daemon) — no special action needed.

### `pi-panel/sidebar@1` wire protocol (daemon ↔ panel feed daemon)

NDJSON over the descriptor's UDS, identical to pi-panel's existing sidebar daemon protocol
(`~/.pi/agent/extensions/pi-panel/sidebar-protocol.ts`, `SidebarClientHello` etc.), with the web
client as an additional viewer:

- daemon → panel: `{ "t": "hello", "proto": 1, "client": "webui", "allSessions": true, "width": 34, "color": false }`
- panel → daemon: `{ "t": "hello_ok", "proto": 1, "pid": 1234, "seq": 1 }`, then
  `{ "t": "frame", "seq": n, "width": 34, "totalRows": n, "animating": false, "collapsed": [...],
     "rows": [...], "hits": [...], "agents": [...], "activePaneByWindow": {}, "storeRecordCount": n }`
- daemon → panel: `{ "t": "resize", "width": N }`, `{ "t": "toggle", "agentId": "..." }`, `{ "t": "ping" }`
- panel → daemon: `{ "t": "pong" }`, `{ "t": "error", "message": "..." }`, `{ "t": "bye" }`

The pi-panel side must serve this **without requiring tmux panes** (plain `pi-status` store watch +
`renderSidebarLogicalFrame`, same collapsed state via `sidebar-ui.json`), keep one feed daemon per
`(storeDir)` with a lock, write/remove the descriptor itself, and refresh `updatedAt` (heartbeat
message or periodic rewrite). Details for the pi-panel change are in "pi-panel integration" below.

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
    state/events updates, pending ui prompts).
  - `daemon` sessions: spawn `pi --mode rpc` children with env `PI_WEB_DISABLE=1` (extension off
    in those children; daemon speaks RPC JSONL itself). Resume uses `--session <abs file>`, new
    uses cwd. Capture stdout JSONL events and normalize to wire events; stdin commands for
    prompt/steer/follow_up/abort/set_model/set_thinking/compact/get_state/get_messages/
    get_available_models; handle `extension_ui_request` → `ui_prompt` and answer via
    `extension_ui_response`. On exit mark offline/history.
  - `history` index: scan pi sessions root with stat-based cache (size+mtime), parse session
    header (id/cwd/timestamp), count messages, title from session name entry (see
    `session-format.md` — `SessionInfoEntry`/info entries) or first user message preview;
    lazily parse full entries/branch on `GET /api/sessions/:id`.
  - Per-session `seq` counter (starts at 1; snapshot.seq = current; every emitted event ++),
    per-session ring buffer optional (since every SSE connect/reconnect gets a fresh snapshot).
  - Coalesce/throttle `tool_update` frames only if needed; do not drop `message_delta`.
- **Panel manager**: watch (`fs.watch` + periodic rescan) `runtimeDir/panels/*.json`, maintain one
  UDS client per valid descriptor speaking `pi-panel/sidebar@1` (hello with width from
  descriptor.defaultWidth ?? 34, color false; reconnect with backoff; send heartbeat/ping),
  cache last frame, fan out frames to SSE subscribers, expose actions. Remove stale descriptors
  or mark unavailable.
- **Static frontend**: serve `web/dist` (CLI `--web-dir` / `PI_WEB_WEB_DIR` override; default
  `path.resolve(import.meta.dirname, "../../web/dist")` relative to `server/src`). SPA fallback
  to `index.html` for non-`/api` GETs; `Cache-Control: no-cache` for index.html, immutable for
  hashed assets. If dist is missing, return a friendly 503 page/message telling how to build.
- **Shutdown**: SIGINT/SIGTERM → stop accepting, close SSE/UDS/panel sockets, stop daemon-owned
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

## pi-panel integration (changes in `~/.pi/agent/extensions/pi-panel/`)

Goal: pi-panel registers a web panel so the daemon (and React UI) can display the same sidebar
content as the tmux sidebar, without depending on tmux panes.

- Add a small webui registration module (e.g. `webui.ts` / `webui-feed.ts`) implementing a generic
  `registerWebuiPanel(descriptorInfo)` helper for `PanelDefinition`s (first user: `sidebar`).
- Config: `~/.pi/agent/pi-panel.json` / existing config layers accept `webui: { enabled?: boolean, width?: number }`
  (default enabled true, width = sidebar.width). Document in README + config.example.json.
- Feed daemon (new CLI subcommand in `sidebar-cli.ts` or a new entry file, e.g. `webui-daemon`):
  one per `(storeDir)` with lock in store dir (`webui-feed-<hash>.lock`, same pattern as
  sidebar-daemon), watches the pi-status store (`StatusStore.subscribe` + 1s tick), renders
  `renderSidebarLogicalFrame(records, { allSessions: true, width, color: false, collapsed, now })`
  with no tmux probing/activePaneByWindow (empty map) and serves the `pi-panel/sidebar@1` NDJSON
  protocol over a UDS in `$XDG_RUNTIME_DIR/pi-panel/` (path ≤100 bytes fallback like
  sidebar-protocol), sharing the collapsed set via existing `sidebar-ui.json` (reuse
  `sidebar-state.ts`). Handles hello(proto 1)/resize/toggle/ping, 100ms animation cadence while
  `animating`, 1s tick + debounced store refresh, multiple clients, per-client backpressure
  (≤1 pending frame), idle exit (e.g. exit after 60s with no clients AND no store records? — must
  keep running while any TUI session exists; simplest: exit after 60s with zero connected clients
  and zero store records, or write descriptor only while daemon lives and restart on next
  TUI `session_start`). Descriptor lives at `<runtimeDir>/pi-web/panels/pi-panel.sidebar.json`
  (fields in "Descriptor file" above), written by the feed daemon on start (atomic tmp+rename
  0600) and removed on clean exit; refresh `updatedAt` every ~10s and respond to pings.
- Extension lifecycle (`index.ts`): on `session_start` when `isTuiContext(ctx)` and enabled:
  spawn the feed daemon detached (spawn(process.execPath, [sidebar-cli.ts, "webui-daemon",
  "--store <storeDir>", ...], { detached: true, stdio: "ignore" }).unref(); singleton lock makes
  duplicates a no-op; do NOT require tmux/$TMUX); on `/pi-panel:sidebar disable` stop it too
  (and remove descriptor) or document; `enable` restarts. When `webui.enabled` false: don't
  spawn/write anything. Keep sidebar pane behavior unchanged.
- Do not break existing pi-panel tests; add tests for: config merge/resolve, descriptor write/read/
  atomic/stale/lock, feed daemon frames with fake store records and a real UDS client (hello →
  hello_ok + frame; resize changes width; toggle updates collapsed state; malformed lines skipped;
  exit-when-empty), extension lifecycle spawn hook (mock/spy, no real spawn in unit test or use
  fake binary), and the existing pi-web protocol shape compatibility (rows/hits/agents).

## Frontend (`~/.pi/agent/extensions/pi-web/web/`)

React + TypeScript + Vite, no pi-web-ui library. Layout: login → app shell with
left sidebar (sessions grouped by project + pi-panel panel section) and main chat area.
Use only the HTTP/SSE API above (cookie auth, EventSource). Details are in the subagent brief.
