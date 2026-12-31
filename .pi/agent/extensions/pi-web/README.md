# pi-web extension

Remote-control bridge that runs inside every pi process for the pi-web system.
The extension is the **client**; the pi-web daemon (`server/`) is the
Unix-socket server, and the React web UI (`web/`) talks to the daemon.

The binding contract is [`PROTOCOL.md`](./PROTOCOL.md) (v1).

## What it does

- On `session_start`: loads config, connects to the daemon over a local Unix
  domain socket, and sends `hello` followed by a full `snapshot` (the active
  session branch from `ctx.sessionManager.getBranch()`).
- Streams live session events: assistant text/thinking deltas, `message_end`,
  tool start/update/end, state changes and the pending `queue` mirror
  (steer / follow-up messages pi has queued but not delivered yet).
- Executes daemon commands against the pi session: `prompt`, `abort`,
  `set_model`, `set_thinking`, `compact`, `get_snapshot`, `get_models`,
  `get_commands`, `set_session_name`, `new_session`, `reload`, `quit`,
  `switch_session`, `ping`.
- Consumes daemon **notifications** (no `id`, never answered): `web_focus` —
  the browser UI is (un)focused on this session — and forwards it as focus
  evidence to the pi-focus extension over the `pi-focus:web` event channel
  (`focus.ts`). Other extensions ignore the frame, and the terminal DEC 1004
  focus state is untouched.
- On `session_shutdown`: records a handoff for session replacement
  (`new|resume|fork|reload`), closes the socket and clears the footer status.
- When the daemon launched this pi (tmux CLI launcher), `hello` echoes the
  `PI_WEB_LAUNCH_TOKEN` env value so the daemon can correlate the connection with
  the launch it is waiting for.
- **Does not wrap or bridge `ctx.ui`** (no dialogs, no surface mirroring).
  Other extensions' TUI dialogs/widgets/statusline stay terminal-only.
- Never writes session files, never creates the socket directory, and never
  throws into the pi process when the daemon is absent or misbehaving.

## Files

| file | role |
|---|---|
| `index.ts` | pi extension entry: lifecycle wiring, host adapter, footer status |
| `protocol.ts` | protocol v1 message types, constants, guards, socket path resolution |
| `config.ts` | `pi-web.json` loading + defaults/warnings |
| `connection.ts` | UDS NDJSON client: framing, 64 MiB cap, backoff/reconnect |
| `bridge.ts` | session bridge: hello/snapshot/events, command execution |
| `handoff.ts` | process-wide session handoff store (`Symbol.for("pi-web.handoff")`) |
| `focus.ts` | forwards daemon `web_focus` notifications to pi-focus (`pi-focus:web`) |
| `commands.ts` | `/pi-web [status|reconnect|logs [n]]` + hidden internal commands |
| `log.ts` | bounded in-memory ring logger (`RingLogger`, ~200 lines) |
| `testing.ts` | shared test helpers (fake UDS daemon, `waitFor`) |
| `*.test.ts` | `node:test` suites (no build step, no package.json) |

Daemon, web UI, plugin host: see [`server/README.md`](./server/README.md),
[`web/README.md`](./web/README.md), [`WEB_PROTOCOL.md`](./WEB_PROTOCOL.md) and
[`PIWEB_PLUGIN_SPEC.md`](./PIWEB_PLUGIN_SPEC.md) (plugin manifest/facets, slots
and shared React; `pi-panel.sidebar` in `../pi-panel/pi-web/` is the first plugin,
`pi-panel.kanban` its `main`-slot main view).
The web UI is **Vite + React 19 + TypeScript** with **Tailwind CSS v4 + shadcn/ui**
(preset `b1D0dv72` / style `radix-mira`, `web/components.json`; the kit layer
is `web/src/components/kit/*`, the vendored primitives `web/src/components/ui/*`).
The pi-web `--*` palette stays the single source of truth: the Tailwind bridge
in `web/src/styles.css` maps the shadcn names onto it, so the theme contract
and the plugin contract are unchanged.
The web UI ships a **dark + light theme** (Auto / Dark / Light, stored per
browser in `pi-web.theme`, applied as `data-theme` + `color-scheme` on `<html>`
with CSS-variable token palettes; plugins share the same variables): see
`web/README.md` → Theme and `PIWEB_PLUGIN_SPEC.md` → Theming & CSS variables.
Every web UI preference lives in one **settings page** (`SettingsDialog`,
opened from the sidebar footer gear or `Ctrl+,`): Appearance (theme),
Shortcuts (composer keybindings, TUI baseline + per-browser overrides) and
Other (column widths, local storage keys, connection state) — all browser-local
(`localStorage`), nothing on the daemon. See `web/README.md` → Settings page.
Browser lifecycle flowcharts (boot → snapshot → SSE events → resume → polling →
plugin main view → mobile viewport): [`docs/FLOW.md`](./docs/FLOW.md).

## Configuration

Optional file `~/.pi/agent/pi-web.json` (also honours `PI_CODING_AGENT_DIR`):

```json
{
  "enabled": true,
  "socket": null
}
```

- `enabled` (default `true`): when `false` the extension does nothing — no
  socket connection, no footer status, no handoff.
- `socket` (default `null`): explicit socket path override.

Unknown fields (for example a legacy `uiPrompt`) are ignored. Missing or
invalid files fall back to defaults; problems are logged as config warnings in
the ring log, never fatal.

### Socket path precedence

1. `PI_WEB_SOCKET` env var (set and non-empty)
2. `config.socket`
3. `$XDG_RUNTIME_DIR/pi-web/agent.sock` when `XDG_RUNTIME_DIR` is absolute
4. `/tmp/pi-web-<uid>/agent.sock`

The **daemon** creates the directory (0700) and socket (0600). The extension
only connects.

### Environment

| variable | effect |
|---|---|
| `PI_WEB_SOCKET` | highest-priority socket path override (the daemon's tmux CLI launcher always exports it, so a launched pi connects to that daemon) |
| `PI_WEB_LAUNCH_TOKEN` | set by the daemon's tmux CLI launcher; echoed in `hello.launchToken` (never set by hand) |
| `PI_CODING_AGENT_DIR` | relocates the agent dir used for `pi-web.json` |
| `PI_WEB_DISABLE` | `1` forces the extension disabled |
| `XDG_RUNTIME_DIR` | used for the default socket path when absolute |

## Footer status

`ctx.ui.setStatus("pi-web", ...)` (the extension's own terminal status only):

- `web ●` — connected to the daemon
- `web ○` — connecting / retrying with backoff
- cleared — disabled, stopped, or after shutdown

## Snapshot

Every `snapshot` (`reason: "hello" | "tree" | "compact" | "request"`) carries
entries, leaf id, state, compaction (`{reason}` while compacting, else `null`),
model, thinking level, context usage, title and session file.

## Commands

- `/pi-web` or `/pi-web status` — enabled/disabled, socket path, connection
  state, session id, last connection error.
- `/pi-web reconnect` — manual reconnect: abandons the current socket, resets
  backoff and connects immediately. Can also escape a fatal
  `unsupported_proto` stop.
- `/pi-web logs [n]` — last `n` ring-log lines (default 50, capped at 200).
- Hidden internal commands (dispatched by the daemon's `new_session` / `reload` /
  `quit` / `switch_session` commands through
  `pi.sendUserMessage("/pi-web-internal-…", { expandPromptTemplates: true })`):
  - `/pi-web-internal-new` → `await ctx.newSession()`
  - `/pi-web-internal-reload` → `await ctx.reload()`
  - `/pi-web-internal-quit` → `ctx.shutdown()` (used by `POST /api/sessions/:id/close`)
  - `/pi-web-internal-switch-session <file>` → `await ctx.switchSession(file)` (used by
    `POST /api/sessions/:id/resume-into`; the file is checked to exist first and the
    command handler's outcome is reported back so `switch_session` can answer with a
    structured error, e.g. `not_found`, `cancelled`, `switch_failed`)

## Command semantics

- Every command with a string `id` gets exactly one `result` with matching `id`
  and `command`. `sessionId` (when present) must equal the current session or
  the result is `ok:false, error:"session_mismatch"`. Unknown command types →
  `"unknown_command"`.
- `prompt`, `new_session`, `reload`, `quit`, `compact` ack immediately with
  `{ disposition: "dispatched_unconfirmed" }`. `switch_session` acks
  `{ disposition: "switching" }` and the switch itself arrives as
  `hello.handoff` from the replacement session; a refused/failed switch answers
  `ok:false` with `error` (`invalid_request`, `not_found`, `cancelled`,
  `switch_failed`) and `data: { message }`. `compact` starts
  `ctx.compact(...)` and does not wait for completion. `session_before_compact`
  emits a `state` with `state:"busy"` and `compaction:{reason}`;
  `session_compact` / `session_compact_failed` clear it and emit a `snapshot`
  (`reason:"compact"`) plus `state` (manual compaction returns to `idle`).
- `set_session_name` trims and applies `pi.setSessionName(name)` then emits a
  fresh `state`.
- `get_commands` returns `pi.getCommands()` mapped to `{ name, description?,
  source }` (names without leading slash; invalid entries dropped).
- `message_delta` carries `messageTs` and `contentIndex`; `message_end` is sent
  for every message role and is authoritative. `tool_update.partial` is bounded
  to 8 KiB (`{ truncated: true, preview }`).
- `queue` carries `{ steering, followUp }` — the WHOLE pending queue in pi's own
  `queue_update` shape. pi 1.12.0 does not expose `queue_update` to extensions
  (session event only) and `ctx.hasPendingMessages()` is just a boolean, so the
  extension mirrors the queue itself: `input` with a `streamingBehavior`
  enqueues, a delivered user `message_start` dequeues (by text, steering first),
  and an empty `hasPendingMessages()` after `QUEUE_GRACE_MS = 2000 ms` clears it.
  `snapshot` carries the same value as `queue`. The mirror is display only
  (no `clear_queue`) and best effort — see PROTOCOL.md “Pending queue”.
- Live `message_end` frames are capped by the same 方案 A rule as snapshots
  (this extension sends the full message; the daemon caps it on the wire and
  keeps the full entry for `/full`).
- Error codes beyond those in PROTOCOL.md: `invalid_request`, `invalid_level`,
  `send_failed`, `set_model_failed`, `set_thinking_failed`, `set_name_failed`,
  `compact_failed`, `cancelled`, `switch_failed`, `unsupported`, `internal_error`.

### Daemon implementer checklist

1. Create `<socket dir>` (0700) and the socket (0600); never expect the
   extension to do it.
2. On connect expect `hello` (check `proto === 1`; on mismatch reply
   `unsupported_proto` and close) then `snapshot`.
3. Treat a new `hello` for a known `sessionId` as a replacement connection.
4. Use `hello.handoff.previousSessionId` (present only on the first hello after
   `/new`, `/resume`, `/fork`, `/reload`) to move browsers to the new session.
5. Send commands with unique `id` and `sessionId`; wait for the matching
   `result`.
6. Remember `session_shutdown` closes the socket immediately; the replacement
   session's extension instance reconnects with `handoff`.

## Limitations (v1 non-goals)

- `ctx.ui` is not bridged: extension dialogs, notices, widgets, footers/headers,
  window titles and editor text stay terminal-only.
- No tool-approval policy for remote-origin turns.
- No `/tree`, `/fork`, or session deletion from the extension protocol (switching to
  another session file is supported through `switch_session`, which calls
  `ctx.switchSession(file)`).
- No remote TCP/WS/TLS transport (daemon handles auth/exposure).
- No writing/importing session files.
- Only one daemon connection per extension instance; one session id per live
  connection.

## Tests

Plain TypeScript with `node:test`, runnable directly on Node ≥ 23/26 with native
type stripping (erasable TS syntax only; `@earendil-works/pi-coding-agent` is
imported with `import type` only):

```bash
cd ~/.pi/agent/extensions/pi-web
node --test
```

Suites cover config/socket resolution, NDJSON framing and oversized frames,
UDS reconnect/backoff against a fake server in a temp dir, hello/snapshot and
event mapping, all command paths and error codes, handoff store/expiry, and
full extension lifecycle with fake pi/ctx + fake UDS daemon.
