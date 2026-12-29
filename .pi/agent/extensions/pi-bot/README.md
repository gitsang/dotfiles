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

## Tests

```
node --experimental-vm-modules --test bots.test.ts
```
