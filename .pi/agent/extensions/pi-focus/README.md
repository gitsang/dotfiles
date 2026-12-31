# pi-focus

Single focus-reporting owner for pi extensions.

- Broadcasts `pi-focus:change` with `{ focused: boolean }`.
- Focus is evidence-driven, from two independent sources that are composed with OR (`focused = terminal || web`):
  - **terminal evidence** — strong evidence that a human is attending this pane:
    - keyboard / paste / mouse input delivered to this pane's stdin (terminal-generated replies — device attributes, cursor position reports, color reports — are filtered out)
    - an interactive prompt submission (`input` with source `interactive`) or a `!` command (`user_bash`)
    - DEC 1004 `ESC[I` (focus-in), enabling `ESC[?1004h` in TUI mode
  - **web evidence** — the user is looking at this session in the pi-web browser UI. The pi-web extension consumes daemon `web_focus` notifications and forwards them on the `pi-focus:web` channel:
    ```
    channel: "pi-focus:web"
    payload: { focused: boolean, sessionId?: string }
    ```
    Web evidence is ignored unless this extension is active (TUI `session_start`), when `focused` is not a boolean, or when both the payload and this session have an id and they differ. It never touches the terminal TUI focus state.
- Every piece of focus-in evidence is rebroadcast, even when already focused, so listeners can react to each sign of attention (e.g. clearing a `done` state). This holds for both sources: re-clicking the same session in the browser is another sign of attention.
- Blur only clears its own source: DEC 1004's `ESC[O` clears terminal evidence and web `{ focused: false }` clears web evidence. When the other source still reports focus the composite state stays focused and nothing is broadcast. tmux pane/window state is deliberately ignored (it changes for reasons unrelated to this process).
- Other extensions (e.g. pi-statusline, pi-status) subscribe to `pi-focus:change`; do not enable or consume DEC 1004 yourself.

## Web evidence: who reports it

Only real browser gestures count (clicking a session in the sidebar, a plugin's
`ctx.host.openSession`, the import dialog's **Open** button on a live session, sending a
message). Restoring the selected session on page load, the session poll, SSE reconnects and
programmatic selections (handoff follow, Start CLI, import, resume-into, `/new`) do **not**.
The route, the daemon-side dedupe window and the full trigger table are specified in
[`../pi-web/WEB_PROTOCOL.md`](../pi-web/WEB_PROTOCOL.md) (`### Web focus`), the notification
itself in [`../pi-web/PROTOCOL.md`](../pi-web/PROTOCOL.md) (`### Notifications`).

## Known limits

- **No blur on tab close / hide / page refresh**: the browser never reports "I left". A
  leftover `webFocused: true` is harmless — it only keeps that session composed as focused
  (no dimming, a `done` marker is still set normally by the next `agent_settled`; nothing is
  blocked). The state clears as soon as the user focuses a different session or the pi session
  restarts.
- **One pointer for all browser tabs/clients**: the pi-web daemon keeps a single
  "web-focused session" (there is one human), so the last interaction wins; two tabs looking
  at two sessions do not each get their own focus state.
- **500 ms dedupe window** (daemon side, `WEB_FOCUS_DEDUPE_MS`): a repeated report for the
  same session inside the window is dropped, so a double click counts once. Edge case: a pi that
  reloads/reconnects within 500 ms of the last web focus of its session can have the next click
  deduped and never see it — harmless (the session stays focused; the next click past the
  window clears `done` again).
- Web focus must come from the same pi process: a session running without the pi-web extension
  simply never receives web evidence (terminal evidence is unaffected).

## Usage

- `/pi-focus` — show listener state (`active`, composite `focused`, the `terminal` and `web` evidence lines, the broadcast channel, and the tmux hint).

Inside tmux, add `set -g focus-events on` so pane/window focus changes are forwarded.

No configuration.
