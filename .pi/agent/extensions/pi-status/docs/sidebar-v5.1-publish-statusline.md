# pi-status sidebar v5.1 — wire statusline into publish() (index.ts)

`store.publish(status)` now accepts `statusline?: StatuslineSnapshot` and, when omitted,
preserves the valid on-disk statusline for this pid (v4.3 F1). `index.ts` was written
before that and still:

- does not pass `statusline` to `store.publish(...)` in `publishState()`,
- resets `lastStatusline = undefined` after each `publishState()` (with a comment saying
  publish overwrites the record without statusline, which is no longer true).

Owns ONLY `index.ts` and `index.test.ts`.

Required:

- `publishState()` passes `statusline: lastStatusline` whenever `lastStatusline` is
  defined (`...(lastStatusline !== undefined ? { statusline: lastStatusline } : {})`), and
  no longer clears `lastStatusline`.
- Keep `requestStatuslineRender()` called after `publishState()` (the periodic 1 s timer in
  `activate()` still refreshes), but the dedupe in `publishStatuslineSnapshot` now works as
  intended: an unchanged reply is a no-op (no extra write) because `lastStatusline` is not
  reset.
- Update the stale comments.
- Tests in `index.test.ts`: adjust the existing test at ~line 2377/2404 ("a statusline reply
  writes the snapshot and survives a state change") to assert the new behavior: after a
  reply with lines, a subsequent state change keeps `statusline` in the record **without**
  any new reply (record written by publish() still has it), and an unchanged periodic reply
  does not change the record's statusline (still 30/lines). Add a test that a second
  publishState with no reply ever received leaves the record without `statusline`.
- Gate: `env -u TMUX -u TMUX_PANE bash -c 'cd /home/sang/.pi/agent/extensions/pi-status && node --test'`
  (full suite must pass; never invoke the real tmux binary in tests).
