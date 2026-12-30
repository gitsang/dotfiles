# pi-bot

Per-bot identities for pi, living in `~/.pi/bots/<name>/`. Adopt a bot in a pi
session and it *becomes* that bot; dispatch work to bots over pi-telecom.

## 依赖 (Dependencies)

- **pi-telecom** (`npm:@justar_96/pi-telecom`) — bot-to-bot transport and the
  callsigns. Dispatch with
  `telecom({ action: "send", to: "pi-bot:<name>", message: "…" })`; after
  adopting, the callsign is renamed to the bot name via `/telecom name <name>`.
  Without pi-telecom loaded, pi-bot still adopts identities, but there is no
  transport and the callsign is not renamed (you get a warning).
- **tmux** — background bot sessions. All bots share ONE tmux session `pi-bot`,
  one window per bot (window name = bot name), launched as
  `pi --name pi-bot:<name>` with `PI_TELECOM_CALLSIGN=<name>` in the env.
- **pi-status** (sibling extension, `../pi-status/render.ts`) — the render
  kernel the statusline segment is published through (`setExternalStatus` /
  `registerExtStatusSource`, the same imports pi-metrics, pi-service-tier,
  pi-orchestrate and pi-title use). Without that sibling extension the import
  fails; everything else pi-bot does needs nothing from pi-status.

## Conventions

```
~/.pi/bots/<name>/BOT.md      frontmatter (--- delimited) + body = the bot's instructions
~/.pi/bots/<name>/MEMORY.md   the bot's own memory (it edits this; re-read every turn)
~/.pi/bots/<name>/state.json  { claim: { sessionId, pid, tmuxSession?, since }, status: "idle"|"busy", updatedAt }
```

BOT.md frontmatter keys (tolerant parser, no deps): `name`, `description`,
`scope` (comma list or `[a, b]`), `repos` (comma list or `[a, b]`). Values may
be quoted; fully-quoted scalars keep their commas. The **directory name is the
bot's identity** (frontmatter `name` is informational).

Names must match `[a-zA-Z0-9][a-zA-Z0-9_-]*` — they flow into tmux window
names and command lines (argv-array spawns only, no shell strings).

Tmux: all bots share ONE detached session `pi-bot` — one window per bot, the
window named after the bot. `pi-bot:<name>` is the bot's tmux target
(`session:window`) and the consistent value recorded in the claim's
`tmuxSession` field. The bot's **pi session name is `pi-bot:<name>`** (the same
string as its tmux target). Separately, its **telecom callsign is the bare
`<name>`**: tmux-launched sessions get it via `PI_TELECOM_CALLSIGN` and `/pi-bot
<name>` renames the callsign with `/telecom name <name>`, so the team board
calls the bot by its own name instead of an auto callsign (alpha, bravo, …).

## Flows

- **Adopt** — `/pi-bot <name>`: loads BOT.md + MEMORY.md, acquires the claim in
  `state.json`, sets the pi session name to `pi-bot:<name>`, appends a `pi-bot`
  session entry, and best-effort renames this session's telecom callsign to the
  bare bot name (`/telecom name <name>` — skipped with a warning when
  pi-telecom is not loaded, and when the name can not be a callsign). Refused
  while another **live** session holds the claim (its sessionId/pid is
  reported); stale claims (dead holder pid) are taken over.
- **Auto-adopt** — a session whose cwd is inside `~/.pi/bots/<name>/` adopts
  that bot on `session_start`. This is how tmux-launched bots claim themselves.
  On resume/reload, adoption is restored when this session's id still holds a
  claim.
- **Callsign from the bot's own directory** — a `pi` started by hand in
  `~/.pi/bots/<name>` (a DIRECT child of the bots root, `<name>` spelled as a
  pi-telecom callsign: lowercase, ≤32 chars) also takes `<name>` as its telecom
  callsign, through pi-telecom's own `/telecom name <name>` command — the same
  route `/pi-bot <name>` takes, dispatched with `pi.sendUserMessage(…,
  { expandPromptTemplates: true })`. Nothing of pi-telecom's is patched or
  written here. Precedence (see `planCallsignNudge` in `bots.ts`): a subagent
  child keeps its parent's name; `PI_TELECOM_CALLSIGN` (the tmux launcher, CI)
  is never overridden; a word the human gave the session with `/telecom name`
  (`chosen`) is kept; a callsign that already is `<name>` is left alone. The
  rename is decided on `session_start` and dispatched on the next
  `resources_discover`: pi-bot in `~/.pi/agent/extensions/` loads before the npm
  packages, so pi-telecom has not connected yet during this extension's
  `session_start` and `/telecom` would only answer "not connected". A name a
  live peer in the project holds, or telecom turned off in this session, is
  pi-telecom's answer to the command (a warning, no rename): pi-bot never
  steals a callsign, never retries and never fails a startup over it.
- **Persona injection** — while adopted, every `before_agent_start` re-reads
  BOT.md + MEMORY.md **fresh from disk** and writes the `pi-bot` system prompt
  section (pi diffs sections → one small patch per change; long files are
  clipped at 6000 chars).
- **Release** — `/pi-bot off` or `session_shutdown` clears our claim and sets
  `status: "idle"`; switching bots releases the old claim. Live claims of other
  sessions are never stolen.
- **Launch** — the LLM tool `pi-bot` (`launch`) spawns a window named `<name>`
  in the shared detached tmux session `pi-bot` (creating the session on
  demand) running the managed launcher `PI_TELECOM_CALLSIGN=<name> ~/.pi/agent/bin/pi --name
  pi-bot:<name>` with cwd = the bot dir (NOT the old `~/.pi/scheduler/env`
  PI_CLI). The new window auto-adopts via cwd.

## Dispatch (transport = pi-telecom, not this extension)

pi-telecom is installed in every session and addresses sessions by name, so
there is no message transport here. Dispatch is:

1. `pi-bot list` — find a bot whose scope/description matches the task
2. `pi-bot launch <name>` — start it in tmux if not running
3. `telecom({ action: "send", to: "pi-bot:<name>", message: "..." })` — the
   reply comes back later as a telecom message

Two names, do not mix them up: the **target is the bot's pi session name
`pi-bot:<name>`**, while the **telecom callsign on the team board is the bare
`<name>`**.

## Commands & tool

- `/pi-bot` — list bots + current adoption
- `/pi-bot <name>` — adopt (also accepts `pi-bot:<name>`)
- `/pi-bot status` — claim detail for the adopted bot (or all)
- `/pi-bot off` — release
- LLM tool `pi-bot` — `{ action: "list" | "launch" | "status", name? }`

## Claims & races

`state.json` writes are atomic (tmp + rename). Refusals are decided by pid
liveness (`process.kill(pid, 0)`), so crashed sessions leave stale claims that
the next adopter reclaims. Read-modify-write is not cross-process locked: two
sessions acquiring at the same instant can both think they won (last rename
wins); the loser's claim record is then wrong until its next refresh — in
practice adopt is human-triggered and rare, and the pid probe keeps recovery
cheap.

## Known trade-offs (callsign rename)

- **`isChildSession` is a heuristic** — ANY session whose pi session header names a
  parent session is treated as a subagent child and keeps its parent's callsign
  (no rename, even in a bot's own directory). Worst case: the rename is not
  attempted and the session keeps the word it already had.
- **`pendingCallsign` is module-level state** — the rename decided at
  `session_start` waits in one module variable until the next
  `resources_discover` dispatch consumes it (and clears it). `session_shutdown`
  releases the claim only; it does not clear `pendingCallsign`, so a session that
  shuts down before `resources_discover` simply loses that one pending rename
  (the word, and the session, are gone). One pi
  process hosts one session, so nothing collides in practice; a second
  `session_start` before `resources_discover` would replace the pending word.
- **`/telecom name <name>` records the word as human-chosen** — the rename goes
  through pi-telecom's own command, so this session's callsign entry reads
  `chosen: true`, and pi-bot never overrides a chosen word: after a rename, a
  later change of the session's bot directory will not rename it again. Change
  it with `/telecom name` by hand.

## Statusline segment

The bot this session belongs to is shown in the pi-status footer/card as
`` `󰚩 <name>` `` before the session title on line 0 (`status.ts`):

- it is published through pi-status's **generic ext-status mechanism** —
  `setExternalStatus("ext-lead", <bot name>)` plus
  `registerExtStatusSource("ext-lead", { glyph, color, priority })` — so
  pi-status itself knows nothing about bots: its shipped `config.json` just
  carries an `extLead` module (`source: "ext-status"`, `key: "ext-lead"`,
  `lead: true`) right before `title`, with no glyph/color/priority of its own.
  The `lead: true` marker is what makes a web card hoist the chip ahead of the
  title;
- presentation: Nerd Font `nf-md-robot` glyph (U+F06A9, one grapheme, one
  terminal cell) + `orange` + priority 105 (>= 90, so the segment is never
  dropped when the line overflows — the title yields first);
- the glyph is registered as presentation and never travels in the published
  text, so it cannot leak into a web card (browsers have no Nerd Font);
- a session that belongs to no bot publishes nothing: the slot then renders
  nothing at all (no text, no spacer) and the line is byte-identical to a line
  without it. The identity is decided by `resolveBotName` in `bots.ts` — the
  same `PI_TELECOM_CALLSIGN` > claim > cwd > session-name precedence the rest of
  pi-bot uses — and re-published on `session_start`, `session_info_changed`,
  adopt and release (`session_shutdown` clears it).

The publish is event-driven, so nothing probes the filesystem per render (the
old per-render 1 s TTL cache is gone with it).

## Tests

```
node --experimental-vm-modules --test bots.test.ts
bun test bots.test.ts
```
