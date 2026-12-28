# pi-web extension

Remote-control bridge that runs inside every pi process for the pi-web system.
The extension is the **client**; the pi-web daemon (to be built in
`packages/server`) is the Unix-socket server, and the React web UI talks to the
daemon through it.

The binding contract is [`PROTOCOL.md`](./PROTOCOL.md) (v1). This README
describes how the extension implements it and what operators/daemon authors
need to know.

## What it does

- On `session_start`: loads config, wraps the shared `ctx.ui` dialog methods
  (when enabled), connects to the daemon over a local Unix domain socket, and
  sends `hello` followed by a full `snapshot` (the active session branch from
  `ctx.sessionManager.getBranch()`).
- Streams live session events to the daemon: assistant text/thinking deltas,
  `message_end` for every message, tool start/update/end, state changes,
  bridged UI dialogs, and mirrored `ctx.ui` surfaces (`notice`, `status`,
  `widget`, `header`, `footer`, `window_title`, `editor_text`).
- Executes daemon commands against the pi session: `prompt`, `abort`,
  `set_model`, `set_thinking`, `compact`, `get_snapshot`, `get_models`,
  `get_commands`, `new_session`, `reload`, `ui_prompt_result`, `ping`.
- On `session_shutdown`: records a handoff for session replacement
  (`new|resume|fork|reload`), settles pending UI prompts as aborted, restores
  `ctx.ui`, closes the socket and clears the footer status.
- Never writes session files, never creates the socket directory, and never
  throws into the pi process when the daemon is absent or misbehaving. All
  connection retries are quiet (footer status + in-memory ring log only).

## Files

| file | role |
|---|---|
| `index.ts` | pi extension entry: lifecycle wiring, host adapter, footer status |
| `protocol.ts` | protocol v1 message types, constants, guards, socket path resolution |
| `config.ts` | `pi-web.json` loading + defaults/warnings |
| `connection.ts` | UDS NDJSON client: framing, 64 MiB cap, backoff/reconnect |
| `bridge.ts` | session bridge: hello/snapshot/events, command execution |
| `ui-bridge.ts` | `ctx.ui` confirm/select/input/editor bridge + pending prompt manager |
| `ui-surfaces.ts` | `ctx.ui` surface mirroring (notify/status/widget/header/footer/title/editor text) + headless component rendering + `UiSurfaces` state |
| `handoff.ts` | process-wide session handoff store (`Symbol.for("pi-web.handoff")`) |
| `commands.ts` | `/pi-web [status|reconnect|logs [n]]` + hidden internal commands |
| `log.ts` | bounded in-memory ring logger (`RingLogger`, ~200 lines) |
| `testing.ts` | shared test helpers (fake UDS daemon, `waitFor`) |
| `*.test.ts` | `node:test` suites (no build step, no package.json) |

## Configuration

Optional file `~/.pi/agent/pi-web.json` (also honours `PI_CODING_AGENT_DIR` when
set, like pi's `--agent-dir`):

```json
{
  "enabled": true,
  "socket": null,
  "uiPrompt": "both"
}
```

- `enabled` (default `true`): when `false` the extension does nothing — no
  socket connection, no footer status, no UI dialog bridge, no handoff.
- `socket` (default `null`): explicit socket path override.
- `uiPrompt` (default `"both"`): `"off" | "web" | "both"` — whether other
  extensions' `ctx.ui.confirm/select/input/editor` dialogs are bridged to the
  web. `custom` full-screen components are never bridged in v1.

Missing or invalid files fall back to defaults; problems are logged as config
warnings in the ring log (visible with `/pi-web logs`), never fatal.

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
| `PI_WEB_SOCKET` | highest-priority socket path override |
| `PI_CODING_AGENT_DIR` | relocates the agent dir used for `pi-web.json` |
| `PI_WEB_DISABLE` | `1` forces the extension disabled (used by the daemon for RPC-owned pi children) |
| `XDG_RUNTIME_DIR` | used for the default socket path when absolute |

## Footer status

`ctx.ui.setStatus("pi-web", ...)`:

- `web ●` — connected to the daemon
- `web ○` — connecting / retrying with backoff
- cleared — disabled, stopped, or after shutdown

## UI dialog bridging (`uiPrompt`)

pi hands every extension the same `ctx.ui` object, so wrapping its dialog
methods on that object bridges other extensions (guards, prompts, …) without
changing them.

- `web`: only the web prompt. The daemon answers with `ui_prompt_result`; local
  timeout or abort settles it with the cancel value (`false` / `undefined`).
- `both`: the original terminal dialog and the web prompt race; first answer
  wins; the other side is cancelled/abandoned best-effort. In TUI mode the
  original dialog is started with an `AbortSignal` (via `opts.signal`) and
  aborted when the web wins.
- **The bridge is only installed in TUI sessions** (`ctx.mode === "tui"`).
  In rpc/json/print modes `ctx.ui` is left untouched so pi's own RPC
  extension-UI records (and print/json behavior) keep working; daemon-owned
  `pi --mode rpc` sessions get their dialogs through pi's native RPC records.
  (The `ui-bridge` module itself still treats non-TUI as web-only if used
  directly, covered by its unit tests.)
- `off`: `ctx.ui` is not wrapped.

Details:

- `ui_prompt.timeoutMs` defaults to `300000` ms, or the dialog's own
  `opts.timeout` when smaller. (Larger dialog timeouts are clamped to 300000.)
- Outcome mapping to pi return values: `confirm` →
  `answered && !cancelled && confirmed === true`; `select`/`input`/`editor` →
  `answered && !cancelled ? value : undefined`.
- `ui_prompt_settled` is emitted for every resolved/abandoned prompt with
  `source: "web" | "terminal" | "timeout" | "aborted"`.
- On agent abort (`agent_settled` with `aborted: true`) or `session_shutdown`,
  pending prompts settle as cancelled/aborted.
- When the daemon connection drops, pending prompts **without** a terminal
  fallback settle immediately as aborted; `both`-mode prompts keep waiting for
  the terminal dialog.
- Restore map lives on `Symbol.for("pi-web.uiBridgeRestores")` (a `WeakMap`
  keyed by the shared `ui` object): reinstalling restores the previous wrapper
  first, so extension reloads never stack bridges. Originals are restored on
  `session_shutdown`.
- `editor(title, prefill)` has no options parameter in pi's host types, so
  cancelling the terminal editor is best-effort (a signal is passed as an extra
  argument; pi ignores it today and the dialog stays until dismissed, while the
  wrapper still resolves with the web answer).

## UI surface mirroring (P1)

Beyond dialogs, the extension mirrors the rest of the TUI `ctx.ui` surfaces so
TUI plugins keep their visible chrome on the web (PROTOCOL.md §UI surfaces).
Installed under the **same condition and lifecycle** as the dialog bridge (TUI
sessions only, `uiPrompt !== "off"`, restored on `session_shutdown`), on the
same shared `ctx.ui` object, with its own no-stacking `WeakMap` restore map
(`Symbol.for("pi-web.uiSurfaceRestores")`).

The **original method is always called first** (in the same argument form), so
the terminal TUI is unaffected; the bridge only observes and forwards:

| `ctx.ui` call | wire event | notes |
|---|---|---|
| `notify(message, type?)` | `notice` | level defaults to `"info"` |
| `setStatus(key, text)` | `status` | `undefined`/`""` clears the key (`text: null`) |
| `setWidget(key, content, opts?)` | `widget` | `string[]` or component factory; `undefined`/`null` clears |
| `setHeader(factory)` | `header` | `undefined`/`null` clears (built-in header) |
| `setFooter(factory)` | `footer` | `undefined`/`null` clears (built-in footer) |
| `setTitle(title)` | `window_title` | |
| `setEditorText(text)` | `editor_text` | `mode: "set"` (not persisted in `UiSurfaces`) |
| `pasteToEditor(text)` | `editor_text` | `mode: "append"` (not persisted) |

Component factories (widget/header/footer) are rendered **headlessly** for the
web:

- stub `tui`: `{ requestRender(){}, renderNow(){}, terminal: { columns: 100,
  rows: 40, write/start/stop no-ops }, mode: "regular", …no-op listeners }`;
- the **real** `ctx.ui.theme` (read at render time; a plain-text fallback theme
  is used only if `theme` is unreadable);
- `setFooter` factories additionally receive a `footerData` shim:
  `getGitBranch() → null`, `getExtensionStatuses() → Map` of the statuses the
  bridge currently tracks, `getAvailableProviderCount() → 0`,
  `onBranchChange() → unsub no-op` (so `dispose: unsub` works);
- render width is always **100** columns; output lines are ANSI-stripped,
  trailing blank lines trimmed, then capped at **200 lines / 64 KiB UTF-8** per
  surface update (lines are dropped from the end; a single oversized first line
  is truncated at a UTF-8 boundary). `notice.message` and `editor_text.text` are
  capped at 64 KiB the same way;
- the rendered component's `dispose?.()` is called afterwards (errors logged);
- any factory/render/component error is logged (ring log, `warn`) and the
  surface update is **skipped** — nothing is emitted, prior state is kept, and
  nothing throws into the plugin or the TUI;
- caveat: a stateful factory is invoked a second time (pi's TUI creates its own
  component from the factory; the headless render creates a throwaway one).
  Factories should be pure. They are never called when the TUI is not the one
  driving them (bridge disabled/non-TUI).

State tracking (`UiSurfaces`): `statuses` preserve key insertion order;
`widgets` keep set order (updating an existing key keeps its position) with
`placement` defaulting to `"aboveEditor"`; clearing a widget uses
`options.placement`, else the last known placement, else `"aboveEditor"`;
`header`/`footer`/`windowTitle` are `null` when unset. No-op updates (the
tracked value would not change) are **not** re-emitted, so repeated identical
`setStatus`/`setWidget`/`setHeader`/`setFooter`/`setTitle` calls do not spam the
wire. `editor_text` and `notice` are events only (never deduped, never part of
`snapshot.ui`).

Emission gating: surface events are only sent once the current connection has
sent `hello` + `snapshot`. Changes before that (including the extension's own
`web ○`/`web ●` footer status, which is itself mirrored under the `pi-web` key)
are still tracked and show up in the next `snapshot.ui`, so the daemon never
sees a surface event before the handshake.

The extension's own footer status `ctx.ui.setStatus("pi-web", …)` is a normal
`setStatus` call and therefore appears in `statuses["pi-web"]` and as `status`
events.

When the surface bridge is not installed (`uiPrompt: "off"`, or non-TUI modes
where pi's RPC/print/JSON UI owns `ctx.ui`), `ctx.ui` is not wrapped, no
surface events are sent, and `snapshot.ui` is **omitted** (the daemon treats a
missing `ui` as "no change / empty").

## Snapshot

Every `snapshot` (`reason: "hello" | "tree" | "compact" | "request"`) carries
`ui: UiSurfaces` when the surface bridge is active, replaced wholesale on each
snapshot. When it is not active the field is omitted.

## Commands

- `/pi-web` or `/pi-web status` — enabled/disabled, socket path, connection
  state (`connected|connecting|retrying|stopped|disabled|not started`), session
  id, `uiPrompt` mode, last connection error.
- `/pi-web reconnect` — manual reconnect: abandons the current socket, resets
  backoff and connects immediately. Can also escape a fatal
  `unsupported_proto` stop.
- `/pi-web logs [n]` — last `n` ring-log lines (default 50, clamped to the ring
  capacity of 200).
- Hidden internal commands (dispatched by the daemon's `new_session` / `reload`
  commands through `pi.sendUserMessage("/pi-web-internal-…", { expandPromptTemplates: true })`):
  - `/pi-web-internal-new` → `await ctx.newSession()`
  - `/pi-web-internal-reload` → `await ctx.reload()`

## Connection and protocol notes

- NDJSON over UDS: fragmented and coalesced chunks are handled; malformed lines
  and non-object frames are logged and skipped; inbound frames over 64 MiB are
  dropped (up to the next newline) while the connection stays open.
- Reconnect backoff: 500 ms → ×2 → 5000 ms cap, reset on successful connect.
  Stopped when disabled, on `session_shutdown`, and after a daemon `result` with
  `ok:false, error:"unsupported_proto"` (until the next session or a manual
  `/pi-web reconnect`).
- On every successful (re)connect the extension sends `hello` then `snapshot`
  (`reason:"hello"`), then a `state` sync. `handoff` is included only in the
  first successfully sent `hello` of a session that replaced another session in
  the same process (also for `reload`, which may reuse the same session id).
- `snapshot` is re-sent after `session_tree` (`reason:"tree"`), after
  `session_compact` / `session_compact_failed` (`reason:"compact"`), and on
  `get_snapshot` (`reason:"request"`, emitted before the `result`). Every
  snapshot carries `ui` (see "UI surface mirroring") when the surface bridge is
  active and omits it otherwise.
- `get_commands` returns `pi.getCommands()` mapped to `{ name, description?,
  source }` (undefined `description` omitted, names as pi returns them — no
  leading slash); invalid entries are dropped, unknown `source` values fall
  back to `"extension"`. A host without `pi.getCommands()` returns `[]`;
  failures reply `ok:false, error:"list_commands_failed"`.
- `message_delta` carries `messageTs` (the assistant message timestamp, or
  `null`) and `contentIndex` from the `text_delta` / `thinking_delta` stream
  event. `message_end` is sent for every message role and is authoritative.
- `tool_update.partial` is bounded: payloads whose JSON exceeds 8 KiB are
  replaced by `{ "truncated": true, "preview": "<first 8 KiB>" }`.
  `tool_update` is skipped if `partialResult` is `undefined`. `tool_end.durationMs`
  prefers pi's `event.durationMs` and falls back to time since `tool_start`.
- Every command with a string `id` gets exactly one `result` with matching `id`
  and `command`. `sessionId` (when present) must equal the current session or
  the result is `ok:false, error:"session_mismatch"`. Unknown command types →
  `"unknown_command"`. Messages without a string `id` are ignored (cannot be
  replied to). Late async command completions (e.g. `compact`, `set_model`) are
  dropped if the session was torn down (`generation` guard).
- Error codes used by this implementation beyond those named in PROTOCOL.md:
  `invalid_request` (bad/missing parameters), `invalid_level` (`set_thinking`
  with an unknown level), `send_failed` (`pi.sendUserMessage` threw),
  `set_model_failed`, `set_thinking_failed`, `internal_error` (unexpected
  handler exception — the result envelope is still sent). `list_commands_failed`
  is used for `get_commands` failures as specified in PROTOCOL.md.
- The extension ignores daemon `result` frames except
  `ok:false, error:"unsupported_proto"` (fatal: stops retrying). Unknown message
  types/fields from the daemon are ignored unless they look like a command (have
  a string `id`), in which case they get `"unknown_command"`.

### Daemon implementer checklist

1. Create `<socket dir>` (0700) and the socket (0600); never expect the
   extension to do it.
2. On connect expect `hello` (check `proto === 1`; on mismatch reply
   `{ "type":"result", "id":"<anything>", "command":"hello", "ok":false, "error":"unsupported_proto" }`
   and close) then `snapshot`.
3. Treat a new `hello` for a known `sessionId` as a replacement connection.
4. Use `hello.handoff.previousSessionId` (present only on the first hello after
   `/new`, `/resume`, `/fork`, `/reload`) to move browsers to the new session.
5. Send commands with unique `id` and `sessionId`; wait for the matching
   `result`. `prompt`/`new_session`/`reload` results are
   `dispatched_unconfirmed` — observe actual acceptance via events.
6. Reply to `ui_prompt` with `ui_prompt_result` carrying the same `requestId`
   and `{ answered, cancelled?, confirmed?, value? }`; `ui_prompt_settled`
   reports who resolved it.
7. Remember `session_shutdown` closes the socket immediately; the replacement
   session's extension instance reconnects (new connection) with `handoff`.

## Limitations (v1 non-goals)

Per PROTOCOL.md:

- No tool-approval policy for remote-origin turns (unrestricted, like the local
  TUI).
- No `/tree`, `/fork`, session deletion, or switching sessions from the web.
- No `ctx.ui.custom` full-screen bridging (and no dialog/surface bridging in
  rpc/print/json modes — pi's own RPC records cover those).
- No remote TCP/WS/TLS transport (daemon handles auth/exposure).
- No writing/importing session files.
- Only one daemon connection per extension instance; one session id per live
  connection.

## Tests

Plain TypeScript with `node:test`, runnable directly on Node ≥ 23/26 with native
type stripping (erasable TS syntax only; `@earendil-works/pi-coding-agent` is
imported with `import type` only, so no pi install is needed to test):

```bash
cd ~/.pi/agent/extensions/pi-web
node --test
```

Suites cover config/socket resolution, NDJSON framing and oversized frames,
UDS reconnect/backoff against a fake server in a temp dir, hello/snapshot and
event mapping, all command paths and error codes (including `get_commands`),
UI dialog bridging (web/both races, timeouts, aborts, restore, double-wrap
guard), UI surface mirroring (ANSI stripping, line/byte caps, headless factory
rendering with stub `tui`/`footerData`, dedupe, placement/order, live gating,
restore/no-stacking, `snapshot.ui`), handoff store/expiry, and full extension
lifecycle with fake pi/ctx + fake UDS daemon.
