/**
 * Client lifecycle decisions on a phone / weak network: how often to poll
 * `GET /api/sessions`, when to force a fresh SSE connection after the tab was
 * hidden (iOS/Android kill idle sockets without telling the page) and when to
 * drop a duplicate toast.
 *
 * Pure module (no DOM / React imports) so `node --test` can run it directly;
 * `App.tsx` owns the timers and listeners.
 */

/** Base `GET /api/sessions` tick while the tab is visible (and no stream is open). */
export const SESSION_POLL_MS = 6000;

/**
 * Minimum spacing of `GET /api/sessions` requests while the selected session's
 * SSE stream is open. The stream pushes `session`/`snapshot`/`event` frames, so
 * the list poll is only a safety net and can be much lazier (4G/battery).
 */
export const STREAM_OPEN_POLL_MS = 20000;

/**
 * Hidden for at least this long → the SSE connection is presumed dead on
 * resume: reopen it (the daemon answers with `resume` from the cached `seq`, or
 * a fresh snapshot when the ring no longer covers it). The daemon's heartbeat
 * is 15s, so a shorter trip to the background cannot be detected from frames.
 */
export const VISIBILITY_RECONNECT_MS = 20_000;

/** Identical toast text within this window is treated as one notification. */
export const TOAST_DEDUPE_MS = 4000;

/** Minimum spacing of `GET /api/sessions` requests for the current stream state. */
export function sessionPollIntervalMs(state: { streamOpen: boolean }): number {
  return state.streamOpen ? STREAM_OPEN_POLL_MS : SESSION_POLL_MS;
}

/**
 * Whether a non-forced poll tick is still inside the current interval. Forced
 * loads (mount, `focus`, `visibilitychange`, `online`) skip this check.
 */
export function shouldSkipPoll(options: { now: number; lastPollAt: number; intervalMs: number }): boolean {
  const { now, lastPollAt, intervalMs } = options;
  if (!Number.isFinite(now) || !Number.isFinite(lastPollAt) || !Number.isFinite(intervalMs)) return false;
  if (lastPollAt <= 0) return false;
  return now - lastPollAt < intervalMs;
}

/** Whether a stream that was hidden for `hiddenMs` should be reopened on resume. */
export function shouldReconnectAfterHidden(hiddenMs: number): boolean {
  return Number.isFinite(hiddenMs) && hiddenMs >= VISIBILITY_RECONNECT_MS;
}

/** Whether an identical toast (same kind + text) is already on screen. */
export function isDuplicateToast(
  lastSeenAt: number | null | undefined,
  now: number,
  windowMs: number = TOAST_DEDUPE_MS,
): boolean {
  if (typeof lastSeenAt !== "number" || !Number.isFinite(lastSeenAt)) return false;
  if (!Number.isFinite(now) || now < lastSeenAt) return false;
  return now - lastSeenAt < windowMs;
}
