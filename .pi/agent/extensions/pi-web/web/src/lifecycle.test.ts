import test from "node:test";
import assert from "node:assert/strict";
import {
  SESSION_POLL_MS,
  STREAM_OPEN_POLL_MS,
  TOAST_DEDUPE_MS,
  VISIBILITY_RECONNECT_MS,
  isDuplicateToast,
  sessionPollIntervalMs,
  shouldReconnectAfterHidden,
  shouldSkipPoll,
} from "./lifecycle.ts";

test("lifecycle constants", () => {
  assert.equal(SESSION_POLL_MS, 6000);
  assert.equal(STREAM_OPEN_POLL_MS, 20000);
  assert.equal(VISIBILITY_RECONNECT_MS, 20000);
  assert.equal(TOAST_DEDUPE_MS, 4000);
});

test("sessionPollIntervalMs: lazier polling while the SSE stream is open", () => {
  assert.equal(sessionPollIntervalMs({ streamOpen: false }), SESSION_POLL_MS);
  assert.equal(sessionPollIntervalMs({ streamOpen: true }), STREAM_OPEN_POLL_MS);
});

test("shouldSkipPoll: interval gates non-forced ticks, the first poll always runs", () => {
  // No poll yet → run.
  assert.equal(shouldSkipPoll({ now: 1000, lastPollAt: 0, intervalMs: 6000 }), false);
  // Inside the interval → skip.
  assert.equal(shouldSkipPoll({ now: 1000 + 5999, lastPollAt: 1000, intervalMs: 6000 }), true);
  // At/after the interval → run.
  assert.equal(shouldSkipPoll({ now: 1000 + 6000, lastPollAt: 1000, intervalMs: 6000 }), false);
  assert.equal(shouldSkipPoll({ now: 1000 + 24000, lastPollAt: 1000, intervalMs: 20000 }), false);
  // The first tick always runs (lastPollAt = 0).
  assert.equal(shouldSkipPoll({ now: 6000, lastPollAt: 0, intervalMs: 20000 }), false);
  // A 6s ticker with the 20s stream-open interval only fires every 4th tick:
  let lastPollAt = 0;
  const fired: number[] = [];
  for (let seconds = 6; seconds <= 48; seconds += 6) {
    const now = seconds * 1000;
    if (shouldSkipPoll({ now, lastPollAt, intervalMs: STREAM_OPEN_POLL_MS })) continue;
    lastPollAt = now;
    fired.push(seconds);
  }
  assert.deepEqual(fired, [6, 30]);
});

test("shouldSkipPoll: non-finite inputs never skip", () => {
  assert.equal(shouldSkipPoll({ now: Number.NaN, lastPollAt: 1000, intervalMs: 6000 }), false);
  assert.equal(shouldSkipPoll({ now: 1000, lastPollAt: 1000, intervalMs: Number.NaN }), false);
});

test("shouldReconnectAfterHidden: only a long trip to the background forces a reconnect", () => {
  assert.equal(shouldReconnectAfterHidden(0), false);
  assert.equal(shouldReconnectAfterHidden(1500), false);
  assert.equal(shouldReconnectAfterHidden(VISIBILITY_RECONNECT_MS - 1), false);
  assert.equal(shouldReconnectAfterHidden(VISIBILITY_RECONNECT_MS), true);
  assert.equal(shouldReconnectAfterHidden(5 * 60_000), true);
  assert.equal(shouldReconnectAfterHidden(Number.NaN), false);
});

test("isDuplicateToast: identical toasts collapse inside the window only", () => {
  assert.equal(isDuplicateToast(undefined, 1000), false);
  assert.equal(isDuplicateToast(null, 1000), false);
  assert.equal(isDuplicateToast(1000, 1000), true);
  assert.equal(isDuplicateToast(1000, 1000 + TOAST_DEDUPE_MS - 1), true);
  assert.equal(isDuplicateToast(1000, 1000 + TOAST_DEDUPE_MS), false);
  // A clock that went backwards must not swallow the toast.
  assert.equal(isDuplicateToast(2000, 1000), false);
  assert.equal(isDuplicateToast(Number.POSITIVE_INFINITY, 1000), false);
});
