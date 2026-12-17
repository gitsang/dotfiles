# pi-status sidebar v4.3 — stop cards falling back to the old v2 style

Observed live: agents whose record carries no `statusline` render with the old v2
fallback (`- ● branch title` + `tokens (pct) · duration`), while others show the
statusline card. Two causes:

1. `sidebar.ts` still contains the v2 fallback layout (`fallbackContentLines`,
   `agentDetailContent`), so any record without `statusline.lines` shows the old style.
2. `store.ts` `StatusStore.publish()` rebuilds the whole record without `statusline`,
   and `index.ts` `publishState()` calls `publish()` then re-requests a render. Every
   state change / debounce publish therefore wipes `statusline` from disk (flicker, and
   permanently old-style whenever the render reply is late/missing).

Scope of this round (files owned here — `index.ts` is owned by another in-flight
change; do NOT edit it):

## F1 — `store` (owns `store.ts`, `store.test.ts`)

- `PublishedStatus` gains `statusline?: StatuslineSnapshot`. `StatusStore.publish()`
  copies it into the record when defined (same pattern as usage/context).
- `StatusStore.publish()` must preserve an existing valid `statusline` from the current
  on-disk record when the caller does not pass one (`PublishedStatus.statusline`
  undefined → keep the previous `record.statusline` if the on-disk record for this pid
  parses). Passing `statusline` explicitly replaces it. Deleting the key is only done by
  `publishStatusline(undefined)` as today.
- Keep `publishStatusline()` behavior (patch-only, `undefined` removes key, no-op when
  record missing/invalid).
- Tests: `publish()` after `publishStatusline()` keeps `statusline`; `publish({...,
  statusline})` writes it in one go; explicit statusline wins over the old one; record
  without on-disk file publishes normally; malformed on-disk record does not break
  publish (statusline dropped); updatedAt still advances on publish while
  `publishStatusline` leaves updatedAt/state untouched.

## F2 — `renderer` (owns `sidebar.ts`, `sidebar.test.ts`)

- Remove the v2 fallback layout completely: delete `fallbackContentLines`,
  `agentDetailContent` and any state-glyph/label/tokens/percent rendering that only served
  it (keep `agentLabel`/`agentTitle`/sorting helpers that the card layout still uses for
  ordering). No v2-style content may be emitted for any record.
- Card content when `statusline.lines` is absent/empty: one placeholder line,
  `"statusline pending…"`, rendered like the statusline lines (plain text; comment color
  when `color:true`), padded/clipped as usual. Card frame, subagent section, hits, focus
  gray background, width clipping unchanged.
- Tests: replace every v2-fallback golden with the placeholder assertion; add one test
  that a record with usage/context but no statusline renders only the placeholder (no
  `token (..%)` / `- ●` / `· duration` patterns anywhere in the output); keep all other
  invariants (CJK/VS16 width, clipping, toggle, hits, focus bg, color:false → no ANSI).

## F3 — `test-isolation` (owns `sidebar-cli.test.ts`, `pane.test.ts`)

Bug found in this round: the test suites spawned real `tmux` calls against the user's
live tmux server (test-store `sidebar-cli.ts watch` panes and `ensure-all` daemons in
every live window) because some test paths fall back to the default tmux runner.

- Audit `sidebar-cli.test.ts` and `pane.test.ts` for any code path that can reach the
  real `tmux` binary (default `run`/`io.run`, `spawnSync("tmux", ...)`, `run-shell -b`
  through a default runner, tests calling `main(argv)` without an injected `io.run`).
  Make every such test pass an injected fake runner, and add a guard helper used by the
  test files that makes the real tmux unreachable (e.g. set `process.env.TMUX` /
  `TMUX_PANE` to unset and PATH-independent: inject `run` returning `""` or throw if
  called). Tests must never execute the real tmux binary.
- Verify: temporarily `TMUX=""` and `TMUX_PANE=""` in the environment and run the full
  suite `node --test` — it must still pass, and no new tmux panes/processes must appear
  (`tmux list-panes -a` count unchanged across the run; do NOT create panes for this
  check).
- Do not weaken assertions; keep coverage of the same behaviors.
