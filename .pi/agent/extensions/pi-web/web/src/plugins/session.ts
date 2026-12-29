/**
 * Pure helper shared by the host actions and the sidebar: resolve a plugin's
 * `agentId` to a session by session id or pid (`String(pid)` / `Number(agentId)`).
 */
import type { SessionSummary } from "../types.ts";

export function findSessionByAgentId(
  sessions: readonly SessionSummary[],
  agentId: string,
): SessionSummary | null {
  const wanted = typeof agentId === "string" ? agentId : String(agentId);
  const numeric = wanted.trim().length > 0 ? Number(wanted) : Number.NaN;
  for (const session of sessions) {
    if (session.id === wanted) return session;
    const pid = session.pid;
    if (pid !== undefined && pid !== null) {
      if (String(pid) === wanted) return session;
      if (Number.isFinite(numeric) && pid === numeric) return session;
    }
  }
  return null;
}
