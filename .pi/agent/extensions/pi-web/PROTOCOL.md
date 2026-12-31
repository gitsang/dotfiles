# pi-web protocol v1 (extension ↔ daemon)

Status: draft, v1. Contract between:

- **pi-web extension** (`~/.pi/agent/extensions/pi-web/`, loaded into every pi process), and
- **pi-web daemon** (`server/`), and through it the React web UI (`web/`).

Design rules:

1. **The pi process is the only writer of its session.** The extension never creates,
   appends to, or rewrites a session file.
2. The daemon may hold multiple extension connections (one per live pi session).
   A session id has at most one live extension connection.
3. Forward compatibility: both sides ignore unknown message `type` values and unknown
   fields. `proto` is `1`; a mismatch is reported and the connection closed.
4. Local-only transport in v1 (same user).
5. **`ctx.ui` is not bridged**: no dialog or surface mirroring in v1. All
   `ctx.ui` calls made by extensions remain terminal-only.

## Transport

- Unix domain socket, **newline-delimited JSON** (one JSON object per line, UTF-8, `\n`).
- Socket path resolution (extension side):
  1. `PI_WEB_SOCKET` env var if set and non-empty
  2. `config.socket`
  3. `$XDG_RUNTIME_DIR/pi-web/agent.sock` if `XDG_RUNTIME_DIR` is set and absolute
  4. else `/tmp/pi-web-<uid>/agent.sock`
  The daemon's tmux CLI launcher (`WEB_PROTOCOL.md`, "CLI Live only") always exports
  `PI_WEB_SOCKET=<its own socket>` and `PI_WEB_LAUNCH_TOKEN=<random token>` into the pi it
  starts, so a launched pi connects back to exactly that daemon. Both are ordinary
  environment variables; nothing else is needed.
- The **daemon** creates the directory (0700) and socket (0600). The extension only
  connects.
- Retry backoff: 500 ms initial, ×2, cap 5000 ms; reset on successful connect.
- Max inbound frame accepted by the extension: 64 MiB. Oversized/malformed lines:
  log, skip, keep connection.

## Config (extension)

Optional file `~/.pi/agent/pi-web.json`:

```json
{
  "enabled": true,
  "socket": null
}
```

- `enabled` (default `true`): when false the extension does nothing.
- `socket` (default `null`): explicit socket path override.
- Unknown fields (including legacy `uiPrompt`) are ignored.
- Invalid/missing file = defaults; warnings are logged, never fatal.
- `PI_WEB_DISABLE=1` forces `enabled: false` for every pi process started with it. pi-web is
  **CLI Live only**: every session is a pi CLI/TUI that loads this extension and connects to
  the daemon's UDS (started by the user in a terminal, or by the daemon's tmux CLI launcher).

## Handshake

Immediately after connecting the extension sends `hello`, then a `snapshot`.

### `hello` (extension → daemon)

```json
{
  "type": "hello",
  "proto": 1,
  "client": { "name": "pi-web-extension", "version": "0.1.0" },
  "session": {
    "sessionId": "uuid",
    "sessionFile": "/abs/path or null",
    "cwd": "/abs/path",
    "title": "name or null",
    "pid": 1234,
    "mode": "tui | rpc | json | print | unknown",
    "host": "hostname",
    "tmux": null,
    "model": { "provider": "...", "id": "..." },
    "thinkingLevel": "high",
    "state": "idle | busy",
    "compaction": { "reason": "manual | threshold | overflow" } | null,
    "contextUsage": { "tokens": 0, "window": 0, "percent": 0 }
  },
  "handoff": { "previousSessionId": "uuid", "reason": "new | resume | fork | reload" },
  "launchToken": "32-hex-chars"
}
```

`handoff` is optional and only present in the first `hello` of a session that
replaced another session in the same process. If `proto` is unsupported the daemon
replies with `result { ok:false, error:"unsupported_proto" }` and closes.

`launchToken` is optional: it is the value of the `PI_WEB_LAUNCH_TOKEN` env var, present
when the daemon launched this pi (tmux CLI launcher, `POST /api/cli` /
`POST /api/sessions/import`). The daemon matches it against the launch it is waiting for
(its `starting` placeholder) and tags the tmux window with the resolved session id. A
session switch inside the same process keeps echoing the same process env value; the
daemon has already consumed the token by then, so later `hello`s simply carry it
unmatched. Unknown `launchToken` values are ignored (the hello registers normally).

### `snapshot` (extension → daemon)

```json
{
  "type": "snapshot",
  "sessionId": "uuid",
  "reason": "hello | tree | compact | request",
  "entries": [ /* SessionEntry[] — ctx.sessionManager.getBranch() */ ],
  "leafId": "entry-id or null",
  "state": "idle | busy",
  "compaction": { "reason": "manual | threshold | overflow" } | null,
  "model": { "provider": "...", "id": "..." },
  "thinkingLevel": "high",
  "contextUsage": { "tokens": 0, "window": 0, "percent": 0 },
  "title": "name or null",
  "sessionFile": "/abs/path or null",
  "queue": { "steering": ["steer text"], "followUp": ["follow-up text"] }
}
```

- `entries` is the raw active branch from `ctx.sessionManager.getBranch()`.
- Sent right after `hello`, and again after `session_tree` / compaction
  (`session_compact`, `session_compact_failed`) with the matching `reason`.
- `queue` (optional) is the pending steer/follow-up mirror at snapshot time — the WHOLE queue,
  oldest first (see *Pending queue* below). An extension that does not mirror the queue omits the
  field; the daemon then treats the queue as empty.
- `compaction` is non-null while a compaction is in progress (state is `busy`);
  `session_before_compact` sets it, `session_compact`/`session_compact_failed`
  clear it. Manual compaction ends `idle`; auto-compaction inside an agent run
  keeps the agent state.
- Also sent in response to `get_snapshot`.

## Live events (extension → daemon)

All events carry `sessionId`.

| type | payload | when |
|---|---|---|
| `message_delta` | `messageTs: number\|null`, `contentIndex: number`, `kind: "text"\|"thinking"`, `delta: string` | `message_update` text/thinking delta |
| `message_end` | `message: AgentMessage` | `message_end` for every message role |
| `tool_start` | `toolCallId`, `toolName`, `args: unknown` | `tool_execution_start` |
| `tool_update` | `toolCallId`, `toolName`, `partial: unknown` | `tool_execution_update` (bounded to 8 KiB) |
| `tool_end` | `toolCallId`, `toolName`, `isError: boolean`, `durationMs?: number` | `tool_execution_end` |
| `state` | `state`, `compaction`, `model`, `thinkingLevel`, `contextUsage`, `title`, `sessionFile` | agent/model/thinking/title/compaction changes and initial sync |
| `queue` | `steering: string[]`, `followUp: string[]` | pending queue changed (WHOLE queue, oldest first) |
| `result` | `id`, `command`, `ok: boolean`, `error?: string`, `data?: unknown` | reply to every daemon command |

### Pending queue

pi 1.12.0 does **not** expose its queue to extensions: `queue_update` is an `AgentSession`
session event (`{ steering, followUp }`, forwarded in RPC mode) and is not in the extension event
union; `ExtensionContext` only offers `hasPendingMessages(): boolean`. The extension therefore
mirrors the queue itself and emits `queue` in the same `{ steering, followUp }` shape:

- **enqueue** — `pi.on("input")`: recorded only when `event.streamingBehavior` is `steer` or
  `followUp` (an idle send goes straight through and is never queued). Image-only input shows as
  `[N images]`. The handler always returns `{ action: "continue" }`; it never transforms or
  swallows input.
- **dequeue** — `pi.on("message_start")` of a `user` message removes the earliest matching entry
  (steering first, then follow-up, matched by text — pi's own order).
- **negative correction** — every other handler (`message_update`, `message_end`, `tool_*`,
  `message_start`, `turn_start`, `turn_end`, `agent_start`, `agent_end`, `agent_settled`,
  `session_compact`) calls a cheap `sync`: when the mirror is non-empty, at least
  `QUEUE_GRACE_MS = 2000 ms` has passed since the newest enqueue, and
  `ctx.hasPendingMessages()` is `false`, the mirror is cleared. This covers `clearQueue()` (Esc /
  dequeue emits no extension event), an aborted turn, expanded template text that no longer
  matches, and input swallowed by another extension. Old hosts without the probe fail open
  (nothing is cleared).
- **publish** — `bridge.setQueue(steering, followUp)` sends a `queue` frame only when the value
  changed, and `snapshot` always carries the current mirror; a reconnected daemon therefore gets
  the queue from the `hello` snapshot. `stop()` drops the mirror.
- Each item is cut to `MAX_QUEUE_ITEM_CHARS = 512` characters; the wire is display-only.

Limits (by construction, not bugs to fix in the daemon): the probe is a boolean, so item counts
are inferred; template/skill expansion makes dequeue matching miss and only the probe clears it;
interactive pi buffers input during compaction before it reaches a prompt; no source tag; with no
pi event at all a stale entry can survive until the next event.

## Commands (daemon → extension)

Every command has `"type"`, `"id"` (unique string chosen by the daemon) and SHOULD
carry `"sessionId"`. The extension replies with exactly one `result` for that `id`.

Unknown command type → `result ok:false, error:"unknown_command"`.
`sessionId` mismatch → `ok:false, error:"session_mismatch"`.

| command | fields | behavior / result data |
|---|---|---|
| `prompt` | `text`, `images?`, `deliverAs?`, `expandPromptTemplates?` | Busy without `deliverAs` → `error:"busy"`. Otherwise `pi.sendUserMessage(...)`. Result `ok:true, data:{ disposition:"dispatched_unconfirmed" }`. |
| `abort` | — | `ctx.abort()` when active; `ok:true`. |
| `set_model` | `provider`, `modelId` | Resolve from available models, `await pi.setModel(model)`; errors `"not_found"` / `"no_auth"`. |
| `set_thinking` | `level` | `pi.setThinkingLevel(level)`; `ok:true`; errors `"invalid_level"` / `"set_thinking_failed"`. |
| `compact` | `customInstructions?` | Starts `ctx.compact(...)` and acks immediately: `ok:true, data:{ disposition:"dispatched_unconfirmed" }`; errors `"invalid_request"` / `"compact_failed"`. Completion arrives via `session_compact` / `session_compact_failed` → `snapshot` (`reason:"compact"`). |
| `get_snapshot` | — | Sends a fresh `snapshot` (`reason:"request"`), then `result ok`. |
| `get_models` | — | `data:{ models: [{ provider, id }] }`; error `"list_models_failed"`. |
| `get_commands` | — | `data:{ commands: [{ name, description?, source }] }` from `pi.getCommands()`; error `"list_commands_failed"`. |
| `set_session_name` | `name` | Trims, `pi.setSessionName(name)`, reply `ok:true` then emit `state`; errors `"invalid_request"` / `"set_name_failed"`. |
| `new_session` | — | Dispatches hidden `/pi-web-internal-new`; result `ok:true, data:{ disposition:"dispatched_unconfirmed" }`. |
| `reload` | — | Dispatches hidden `/pi-web-internal-reload`; result `ok:true, data:{ disposition:"dispatched_unconfirmed" }`. |
| `quit` | — | Dispatches hidden `/pi-web-internal-quit`, whose handler calls `ctx.shutdown()` (pi exits normally and its socket closes). Result `ok:true, data:{ disposition:"dispatched_unconfirmed" }`. Sent by the daemon's `stopSession()` / `closeSession()` (`POST /api/sessions/:id/close`). |
| `switch_session` | `file` | Switches the terminal pi to another session file: the hidden `/pi-web-internal-switch-session <file>` command runs `await ctx.switchSession(file)` in a command context. Result `ok:true, data:{ disposition:"switching" }` — the switch itself arrives as `hello.handoff` (`previousSessionId` = the old session, `reason:"resume"`) from the replacement session, because `ctx.switchSession` tears the current connection down first (so a lost ack also means "switching"). Errors: `invalid_request` (empty/invalid `file`), `not_found` (file missing, checked before the switch), `cancelled` (an extension vetoed the switch), `switch_failed` (`ctx.switchSession` threw / unsupported host) — error results carry `data: { message }` with the terminal pi's detail. |
| `ping` | — | `data:{ pong: true }`. |

Command replies:

```json
{ "type": "result", "id": "...", "command": "prompt", "ok": true, "data": { } }
{ "type": "result", "id": "...", "command": "prompt", "ok": false, "error": "busy" }
{ "type": "result", "id": "...", "command": "switch_session", "ok": false, "error": "switch_failed", "data": { "message": "ctx is busy" } }
```

`data` may be present on an error result (`{ message }` is the only field v1 defines); both
sides ignore unknown fields.

## Notifications (daemon → extension)

A notification has a `type` but **no `id`**, is never answered with a `result`, and is safe
to ignore: an extension that does not know the type drops the frame (a frame without an
`id` is ignored by `bridge.ts`). `proto` stays `1`.

| notification | fields | behavior |
|---|---|---|
| `web_focus` | `sessionId?`, `focused` (boolean) | The browser UI is (un)focused on this session (`POST /api/sessions/:id/focus`, `WEB_PROTOCOL.md`). The extension forwards it as focus evidence to the pi-focus extension over the `pi-focus:web` event channel (`{ focused, sessionId? }`, see `focus.ts`). A non-boolean `focused`, a `sessionId` that is not this session, or a stopped session bridge → ignored. It never touches the terminal DEC 1004 state and never triggers a `result`. |

```json
{ "type": "web_focus", "sessionId": "<uuid>", "focused": true }
{ "type": "web_focus", "sessionId": "<uuid>", "focused": false }
```

Only an explicit browser gesture produces it — the daemon never infers focus from `prompt`,
`get_snapshot` or a stream request, so automated prompts cannot clear a `done` marker.

## Handoff across session replacement (`/new`, `/resume`, `/fork`, `/reload`)

1. Old instance's `session_shutdown` sees `event.reason` in
   `new|resume|fork|reload`. It stores `{ previousSessionId, reason, at }` on
   `globalThis[Symbol.for("pi-web.handoff")]`, then closes its socket.
2. New instance's `session_start` consumes the stored handoff (expires ~10 s) and
   includes `hello.handoff`.
3. The daemon moves browsers from the old session to the new one.
4. `reload` may reuse the same session id; a new `hello` for a known sessionId
   supersedes the old connection.

## Extension lifecycle

- `session_start`: load config, resolve socket, start connection.
- `session_shutdown`: record handoff if applicable, close socket, clear footer status.
- `web_focus` notification: forwarded to pi-focus on the `pi-focus:web` event channel
  (no `result`, no session state change).
- `session_info_changed`, `model_select`, `thinking_level_select`, `agent_start`,
  `agent_settled`: emit `state`.
- `session_before_compact`: set `compaction { reason }` (state becomes `busy`)
  and emit `state`.
- `session_compact`, `session_compact_failed`: clear `compaction`, re-emit
  `snapshot` (`reason:"compact"`) and `state` (manual compaction ends `idle`).
- `session_tree`: re-emit `snapshot` (`reason:"tree"`).
- Commands `/pi-web [status|reconnect|logs [n]]` and hidden
  `/pi-web-internal-new`, `/pi-web-internal-reload`, `/pi-web-internal-quit`,
  `/pi-web-internal-switch-session <file>`.
- Footer status via `ctx.ui.setStatus("pi-web", ...)`: `web ●` connected,
  `web ○` retrying, cleared when disabled/stopped.

## Non-goals for v1 (extension)

- No `ctx.ui` dialog/surface bridging (terminal-only).
- No tool-approval policy for remote-origin turns.
- No `/tree`, `/fork` or session deletion from the extension protocol (switching to another
  existing session file is supported via `switch_session` → `ctx.switchSession(file)`).
- No remote TCP/WS/TLS transport.
- The extension never writes/imports session files: `switch_session` only asks pi to open a
  file the daemon already validated, and pi itself remains the only writer.
