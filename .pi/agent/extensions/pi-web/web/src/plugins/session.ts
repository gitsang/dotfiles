/**
 * Pure helpers shared by the host actions and the sidebar: resolve a plugin's
 * `agentId` to a session by session id or pid (`String(pid)` / `Number(agentId)`).
 */
import type { SessionSummary } from "../types.ts";
import { isSelectableSession } from "../launch.ts";

export function findSessionByAgentId(
  sessions: readonly SessionSummary[],
  agentId: string,
): SessionSummary | null {
  const wanted = typeof agentId === "string" ? agentId : String(agentId);
  const numeric = wanted.trim().length > 0 ? Number(wanted) : Number.NaN;
  for (const session of sessions) {
    // `starting` launch placeholders are not attachable yet (no stream yet).
    if (!isSelectableSession(session)) continue;
    if (session.id === wanted) return session;
    const pid = session.pid;
    if (pid !== undefined && pid !== null) {
      if (String(pid) === wanted) return session;
      if (Number.isFinite(numeric) && pid === numeric) return session;
    }
  }
  return null;
}

/**
 * Force-refreshes the session list. `null` means the refresh itself failed
 * (network/daemon error) and callers should treat the lookup as still missing.
 */
export type SessionListRefresh = () => Promise<readonly SessionSummary[] | null>;

/**
 * Resolve `agentId` against the locally cached `sessions`; on a miss, refresh
 * the list once (`refresh`) and retry, because the browser's list lags behind
 * (poll interval / hidden tab) and a brand-new session may only just have
 * appeared. Returns `null` when the second lookup misses too, when `refresh`
 * throws, or when it yields no list.
 */
export async function resolveAgentSession(
  sessions: readonly SessionSummary[],
  agentId: string,
  refresh?: SessionListRefresh,
): Promise<SessionSummary | null> {
  const hit = findSessionByAgentId(sessions, agentId);
  if (hit) return hit;
  if (!refresh) return null;
  let fresh: readonly SessionSummary[] | null;
  try {
    fresh = await refresh();
  } catch {
    return null;
  }
  if (!fresh) return null;
  return findSessionByAgentId(fresh, agentId);
}

/** Actionable toast copy for an `agentId` that still resolves to no live session. */
export function sessionNotFoundMessage(agentId: string): string {
  return `No session for agent ${agentId} in this pi-web instance — it may still be starting, or belongs to another pi-web daemon.`;
}
