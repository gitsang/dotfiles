# pi-web protocol v1 (extension ↔ daemon)

Status: draft, v1. This file is the contract between:

- **pi-web extension** (`~/.pi/agent/extensions/pi-web/`, loaded into every pi process), and
- **pi-web daemon** (to be written; `packages/server`), and through it the React web UI.

Design rules:

1. **The pi process is the only writer of its session.** The extension never creates,
   appends to, or rewrites a session file. It is a telemetry + control bridge.
2. The daemon may hold multiple extension connections (one per live pi session).
   A session id has at most one live extension connection.
3. Forward compatibility: both sides ignore unknown message `type` values and unknown
   fields. `proto` is `1`; a mismatch is reported and the connection closed.
4. Local-only transport in v1 (same user). Remote/multi-machine transport is a
   separate later decision.

## Transport

- Unix domain socket, **newline-delimited JSON** (one JSON object per line, UTF-8, `\n`).
- Socket path resolution (extension side):
  1. `PI_WEB_SOCKET` env var if set and non-empty
  2. else `$XDG_RUNTIME_DIR/pi-web/agent.sock` if `XDG_RUNTIME_DIR` is set and absolute
  3. else `/tmp/pi-web-<uid>/agent.sock`
- The **daemon** creates the directory (0700) and socket (0600). The extension only
  connects; it never creates the socket directory.
- The extension is the client. If connect fails (ENOENT/ECONNREFUSED/EIO/EOF), retry
  with backoff: 500 ms initial, ×2, cap 5000 ms; reset on successful connect.
  No notification spam while retrying.
- Max inbound frame accepted by the extension: 64 MiB. Oversized/malformed lines:
  log, skip, keep connection.

## Config (extension)

Optional file `~/.pi/agent/pi-web.json`:

```json
{
  "enabled": true,
  "socket": null,
  "uiPrompt": "both"
}
```

- `enabled` (default `true`): when false the extension does nothing (no connect, no status).
- `socket` (default `null`): overrides the default socket path (same precedence as env?
  `PI_WEB_SOCKET` env wins over config).
- `uiPrompt` (`"off" | "web" | "both"`, default `"both"`): whether other extensions'
  `ctx.ui.confirm/select/input/editor` dialogs are bridged to the web.
  `both` = terminal dialog and web prompt race, first answer wins, the other side is
  abandoned/cancelled best-effort.
- Invalid/missing file = defaults; warnings are logged, never fatal to the session.
- `PI_WEB_DISABLE=1` env var forces `enabled: false` (used by the daemon for
  pi processes it owns over RPC, whose traffic goes through the RPC channel).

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
    "sessionFile": "/abs/path/to/session.jsonl or null",
    "cwd": "/abs/cwd",
    "title": "session name or null",
    "pid": 12345,
    "mode": "tui | rpc | print | json | unknown",
    "host": "hostname",
    "tmux": null,
    "model": { "provider": "anthropic", "id": "claude-..." },
    "thinkingLevel": "high",
    "state": "idle | busy",
    "contextUsage": { "tokens": 0, "window": 0, "percent": 0 }
  },
  "handoff": { "previousSessionId": "uuid", "reason": "new | resume | fork | reload" }
}
```

- `model`, `thinkingLevel`, `title`, `contextUsage`, `sessionFile`, `handoff` are
  nullable/optional when unavailable. `tmux` is reserved (v1 sends `null`; the daemon
  can read tmux location from the pi-status store instead).
- `handoff` is present only on the first `hello` of a session that replaced another
  session in the same process (`/new`, `/resume`, `/fork`, `/reload`). See "Handoff".
- If `proto` is unsupported the daemon replies with a `result` (ok false,
  error `"unsupported_proto"`) and closes; the extension then stops retrying until
  the next session.

### `snapshot` (extension → daemon)

```json
{
  "type": "snapshot",
  "sessionId": "uuid",
  "reason": "hello | tree | compact | request",
  "entries": [ /* SessionEntry[] — ctx.sessionManager.getBranch() */ ],
  "leafId": "entry-id or null",
  "state": "idle | busy",
  "model": { "provider": "...", "id": "..." },
  "thinkingLevel": "high",
  "contextUsage": { "tokens": 0, "window": 0, "percent": 0 },
  "title": "name or null",
  "sessionFile": "/abs/path or null",
  "ui": { /* UiSurfaces — current plugin UI state, see "UI surfaces" */ }
}
```

- `entries` is the raw active branch from `ctx.sessionManager.getBranch()`
  (`docs/session-format.md`), so the UI has messages, model/thinking changes,
  compactions and custom entries. System message entries may be large; send as-is
  (daemon may strip/compress before forwarding to browsers).
- Sent right after `hello`, and again after `session_tree` / compaction
  (`session_compact`, `session_compact_failed`) with the matching `reason`.
- Also sent in response to `get_snapshot`.

## Live events (extension → daemon)

All events carry `sessionId`. Timestamps are epoch ms unless noted.

| type | payload | when |
|---|---|---|
| `message_delta` | `messageTs: number\|null`, `contentIndex: number`, `kind: "text"\|"thinking"`, `delta: string` | `message_update` → `assistantMessageEvent` is `text_delta` / `thinking_delta` |
| `message_end` | `message: AgentMessage` | `message_end` for every message (user, assistant, toolResult, custom) |
| `tool_start` | `toolCallId`, `toolName`, `args: unknown` | `tool_execution_start` |
| `tool_update` | `toolCallId`, `toolName`, `partial: unknown` | `tool_execution_update` (optional, may be omitted for noisy tools; bounded payload) |
| `tool_end` | `toolCallId`, `toolName`, `isError: boolean`, `durationMs?: number` | `tool_execution_end` |
| `state` | `state: "idle"\|"busy"`, `model`, `thinkingLevel`, `contextUsage`, `title`, `sessionFile` | `agent_start`, `agent_settled`, `model_select`, `thinking_level_select`, `session_info_changed`, `session_start` initial sync (in addition to snapshot) |
| `ui_prompt` | see below | an extension dialog (confirm/select/input/editor) was opened; sent only when `uiPrompt != "off"` |
| `ui_prompt_settled` | `requestId`, `outcome`, `source: "web"\|"terminal"\|"timeout"\|"aborted"` | the prompt was resolved/abandoned, by either side |
| `notice` | `level: "info"\|"warning"\|"error"`, `message: string` | `ctx.ui.notify` (surface bridge) |
| `status` | `key: string`, `text: string \| null` | `ctx.ui.setStatus`; `null` clears the key |
| `widget` | `key: string`, `placement: "aboveEditor"\|"belowEditor"`, `lines: string[] \| null` | `ctx.ui.setWidget`; `null` clears the key |
| `header` | `lines: string[] \| null` | `ctx.ui.setHeader`; `null` restores the built-in header (clear) |
| `footer` | `lines: string[] \| null` | `ctx.ui.setFooter`; `null` restores the built-in footer (clear) |
| `window_title` | `title: string \| null` | `ctx.ui.setTitle` |
| `editor_text` | `text: string`, `mode: "set"\|"append"` | `ctx.ui.setEditorText` (`set`), `ctx.ui.pasteToEditor` (`append`) |
| `result` | `id`, `command`, `ok: boolean`, `error?: string`, `data?: unknown` | reply to every daemon command |

Notes:

- Deltas are forwarded verbatim; the daemon/UI reassembles streaming text per message.
  `message_end` is authoritative and replaces the streaming draft.
- `state` is emitted whenever the state may have changed; it is idempotent.
- Extension should not emit `tool_results` separately — tool results arrive as
  `message_end` messages with `role: "toolResult"`.

## Commands (daemon → extension)

Every command has `"type"`, `"id"` (unique string chosen by the daemon) and SHOULD
carry `"sessionId"`. The extension replies with exactly one `result` for that `id`,
except for commands that only ack (see each).

Unknown command type → `result` ok `false`, error `"unknown_command"`.
`sessionId` present and not the current session → `result` ok `false`,
error `"session_mismatch"` (protects against stale commands after session switch).

| command | fields | behavior / result data |
|---|---|---|
| `prompt` | `text: string`, `images?: [{ mimeType: string, data: string /* base64 */ }]`, `deliverAs?: "steer"\|"followUp"`, `expandPromptTemplates?: boolean` | If the session is busy and no `deliverAs` is given → `ok:false, error:"busy"`. Otherwise call `pi.sendUserMessage(content, { deliverAs?, expandPromptTemplates? })` where content is the text or `[textBlock, ...imageBlocks]`. Success result: `ok:true, data:{ disposition: "dispatched_unconfirmed" }` (the pi API returns void; actual acceptance is observed via events). |
| `abort` | — | `ctx.abort()` (only when active); `ok:true`. Note: pi moves queued steer/follow-up messages back to the TUI editor on abort. |
| `set_model` | `provider: string`, `modelId: string` | Resolve the model from `ctx.modelRegistry.getAvailable()` by exact provider+id; call `await pi.setModel(model)`. Result ok; errors `"not_found"` or `"no_auth"`. |
| `set_thinking` | `level: "off"\|"minimal"\|"low"\|"medium"\|"high"\|"xhigh"\|"max"` | `pi.setThinkingLevel(level)`; `ok:true` (clamping is pi's job; echo final level in next `state`). |
| `compact` | `customInstructions?: string` | `ctx.compact({ customInstructions?, onComplete, onError })`; reply ok when `onComplete` fires, error `"compact_failed"` on error. |
| `get_snapshot` | — | Extension sends a fresh `snapshot` (`reason:"request"`), then `result` ok. |
| `get_models` | — | `result ok:true, data:{ models: [{ provider, id }] }` from `ctx.modelRegistry.getAvailable()` (may be empty); error `"list_models_failed"` on failure. |
| `get_commands` | — | `result ok:true, data:{ commands: [{ name, description?, source: "extension"\|"prompt"\|"skill" }] }` from `pi.getCommands()` (names without leading slash); error `"list_commands_failed"`. |
| `set_session_name` | `name: string` (non-empty after trim) | `pi.setSessionName(name.trim())`, reply ok then emit `state` (refreshed title); errors `"invalid_request"` / `"set_name_failed"`. |
| `new_session` | — | `pi.sendUserMessage("/pi-web-internal-new", { expandPromptTemplates: true })`; result `ok:true, data:{disposition:"dispatched_unconfirmed"}`. The extension registers the hidden command `/pi-web-internal-new` whose handler awaits `ctx.newSession()`. |
| `reload` | — | `pi.sendUserMessage("/pi-web-internal-reload", { expandPromptTemplates: true })`; hidden command handler awaits `ctx.reload()`. Result dispatched. |
| `ui_prompt_result` | `requestId: string`, `outcome: { answered: boolean, cancelled?: boolean, confirmed?: boolean, value?: string }` | Resolve the pending bridged dialog with that outcome; `ok:true` or error `"not_found"`. |
| `ping` | — | `result ok:true, data:{ pong: true }`. |

Command replies use:

```json
{ "type": "result", "id": "...", "command": "prompt", "ok": true, "data": { } }
{ "type": "result", "id": "...", "command": "prompt", "ok": false, "error": "busy" }
```

## Bridged extension dialogs (`uiPrompt`)

The pi extension API hands every extension the same wrapped `ctx.ui` object. When
`uiPrompt` is `web` or `both`, the pi-web extension wraps `ctx.ui.confirm`,
`ctx.ui.select`, `ctx.ui.input`, `ctx.ui.editor` on that shared object (restored on
`session_shutdown`; installing again restores the previous wrapper first). Its own
internal dialogs are not routed through the bridge (it captures the originals for
its own use if needed).

`ui_prompt` (extension → daemon):

```json
{
  "type": "ui_prompt",
  "requestId": "uuid",
  "sessionId": "uuid",
  "kind": "confirm | select | input | editor",
  "title": "string",
  "message": "string (confirm)",
  "options": ["... (select)"],
  "placeholder": "string (input)",
  "prefill": "string (editor)",
  "timeoutMs": 300000
}
```

Outcome semantics follow pi's `ctx.ui` return values:

- `confirm`: `{ answered: true, confirmed: true|false }`; cancel/abort/timeout →
  `{ answered: false, cancelled: true }` or `{ answered: true, confirmed: false }`?
  **Rule:** web `ui_prompt_result` sends `{ answered, cancelled?, confirmed?, value? }`
  exactly; the wrapper maps it to pi's return value:
  - confirm → `answered && !cancelled && confirmed === true`
  - select/input/editor → `answered && !cancelled ? value : undefined`
- Modes:
  - `web`: only the web prompt; wait for `ui_prompt_result` or local timeout/abort.
  - `both`: start the original terminal dialog (with an AbortSignal if the API
    supports it) and the web prompt concurrently; first to settle wins; the other is
    abandoned best-effort; emit `ui_prompt_settled` with `source`.
  - `off`: do not wrap at all.
- `timeoutMs` default 300000 (5 min) or the dialog's own `opts.timeout` if smaller;
  on timeout resolve with the cancel value (`false` / `undefined`).
- If the agent is aborted while a prompt is pending, settle it as cancelled.
- `custom` full-screen components are NOT bridged in v1.

## UI surfaces (P1, extension → daemon)

Beyond dialogs, the extension mirrors the rest of the TUI `ctx.ui` surfaces to the
web so TUI plugins keep their visible UI. Installed only in TUI sessions
(`ctx.mode === "tui"`) when `uiPrompt !== "off"`, from the same shared-`ctx.ui`
wrapper family as the dialogs (restored on `session_shutdown`, never stacked).
The **original method is still called** so the terminal TUI is unaffected; the
bridge only observes/forwards.

| `ctx.ui` call | wire event | notes |
|---|---|---|
| `notify(message, type?)` | `notice` | `level` defaults to `"info"` |
| `setStatus(key, text \| undefined)` | `status` | `text: null` clears |
| `setWidget(key, content \| undefined, {placement}?)` | `widget` | `content` may be `string[]` or a component factory `(tui, theme) => Component`; `undefined` clears. `placement` defaults `"aboveEditor"` |
| `setHeader(factory \| undefined)` | `header` | component factory rendered best-effort; `undefined` clears |
| `setFooter(factory \| undefined)` | `footer` | component factory rendered best-effort; `undefined` clears |
| `setTitle(title)` | `window_title` | title string |
| `setEditorText(text)` | `editor_text` (`mode:"set"`) | |
| `pasteToEditor(text)` | `editor_text` (`mode:"append"`) | |

Component factories (widget/header/footer) are rendered inside the extension with a
minimal stub `tui` (`{ requestRender(){}, terminal: { columns: 100, rows: 40 } }`)
and the real `ctx.ui.theme`, at width **100** columns, then ANSI is stripped and
trailing blank lines trimmed. Failures/throws are logged and the surface update is
skipped (never breaks the plugin or the TUI). Caps: ≤ 200 lines and ≤ 64 KiB per
surface update.

`UiSurfaces` (tracked by the extension while the bridge is active; included in
every `snapshot.ui`; replaced wholesale on each snapshot):

```json
{
  "statuses": { "<key>": "<text>" },
  "widgets": [ { "key": "...", "placement": "aboveEditor", "lines": ["..."] } ],
  "header": ["..."],
  "footer": ["..."],
  "windowTitle": "..."
}
```

- `statuses` preserves insertion order (JS object order); `header`/`footer` are
  `null` when no custom component is set; `windowTitle` is `null` when unset;
  `widgets` are in set order with `placement` and plain-text `lines`.
- When the wrapper is unavailable/disabled (`uiPrompt: "off"` or non-TUI), events
  are not sent and `snapshot.ui` may be omitted or empty.

## Handoff across session replacement (`/new`, `/resume`, `/fork`, `/reload`)

Session replacement tears down the current extension runtime and loads a fresh
extension instance in the same process:

1. Old instance's `session_shutdown` sees `event.reason` in
   `new|resume|fork|reload`. It stores
   `{ previousSessionId, reason, at: Date.now() }` on
   `globalThis[Symbol.for("pi-web.handoff")]` (single slot, latest wins), then closes
   its socket.
2. New instance's `session_start` sees `event.reason` in `new|resume|fork|reload` and
   consumes the stored handoff (if older than ~10 s, drop). Its `hello.handoff`
   carries `{ previousSessionId, reason }`.
3. The daemon uses this to move browsers from the old session to the new one.

`reload` may reuse the same session id: the daemon treats a new `hello` for a known
sessionId as a replacement connection (old one superseded).

## Extension lifecycle

- `session_start`: load config, install UI bridge (if enabled and UI available),
  resolve socket, start connection (hello + snapshot on connect).
- `session_shutdown`: record handoff if applicable, restore UI bridge, close socket,
  clear status.
- `session_info_changed`: emit `state`.
- `model_select`, `thinking_level_select`: emit `state`.
- `agent_start`, `agent_settled`: emit `state`, and ensure `session_shutdown` clears
  any pending ui prompts as cancelled/aborted.
- `session_tree`, `session_compact`, `session_compact_failed`: re-emit `snapshot`.
- Commands `/pi-web [status|reconnect|logs [n]]` (TUI notice only) and hidden
  `/pi-web-internal-new`, `/pi-web-internal-reload`.
- Footer status via `ctx.ui.setStatus("pi-web", ...)`: `web ●` when connected,
  `web ○` while retrying, cleared when disabled/stopped.

## Non-goals for v1 (extension)

- No tool-approval policy for remote-origin turns (unrestricted, like the local TUI).
- No `/tree`, `/fork`, session deletion, or switching sessions from the web.
- No `ctx.ui.custom` full-screen bridging.
- No remote TCP/WS/TLS transport (daemon handles auth/exposure).
- No writing/importing session files.
