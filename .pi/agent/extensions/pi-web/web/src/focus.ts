/**
 * Web focus reporting: the browser tells the daemon that the user is looking at
 * a session (`POST /api/sessions/:id/focus`), which notifies that session's
 * extension and, through it, pi-focus.
 *
 * Only real user gestures report focus: clicking a session in the sidebar, a
 * plugin's `ctx.host.openSession`, or sending a message. Programmatic
 * selections (handoff follow, Start CLI, import, resume-into, `/new`) and
 * passive traffic (restoring the stored selection on page load, SSE reconnects,
 * the 6 s session poll) never report, so a `done` marker is only cleared by an
 * actual sign of attention.
 */

/** Why a session became selected: a user gesture, or the app itself. */
export type SessionSelectionOrigin = "user" | "programmatic";

/**
 * Reports web focus for `id` — only for `origin === "user"` and a non-empty id.
 * Best effort: `send` may fail (older daemon without the route, network), and
 * that never surfaces to the user. Resolves with whether the report was sent.
 */
export async function reportWebFocus(
  id: string | null | undefined,
  origin: SessionSelectionOrigin,
  send: (sessionId: string) => unknown,
): Promise<boolean> {
  if (origin !== "user") return false;
  if (typeof id !== "string" || id.length === 0) return false;
  try {
    await send(id);
    return true;
  } catch {
    return false;
  }
}
