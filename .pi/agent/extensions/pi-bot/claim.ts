/**
 * pi-bot/claim.ts — who currently runs a bot: ~/.pi/bots/<name>/state.json.
 *
 *   state.json = { claim: { sessionId, pid, tmuxSession?, since } | null,
 *                  status: "idle" | "busy", updatedAt }
 *
 * Rules:
 *   - writes are atomic (tmp file + rename)
 *   - a claim held by a LIVE other session (pid probed with signal 0) is refused;
 *   - a claim whose holder pid is gone is stale and may be taken over / cleaned up.
 *
 * Pure node builtins — no pi imports — so tests can load this file directly.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BOTS_ROOT } from "./bots.ts";

export interface BotClaim {
	sessionId: string;
	pid: number;
	tmuxSession?: string;
	/** ISO timestamp of when the claim was taken */
	since: string;
}

export interface BotState {
	claim: BotClaim | null;
	status: "idle" | "busy";
	updatedAt: string;
}

export function statePath(name: string, root: string = BOTS_ROOT): string {
	return join(root, name, "state.json");
}

/** Read + tolerate a missing or corrupt state.json. */
export function readState(name: string, root: string = BOTS_ROOT): BotState {
	try {
		const parsed = JSON.parse(readFileSync(statePath(name, root), "utf8")) as Partial<BotState>;
		const claim =
			parsed.claim && typeof parsed.claim === "object" && typeof (parsed.claim as BotClaim).sessionId === "string"
				? (parsed.claim as BotClaim)
				: null;
		return {
			claim,
			status: parsed.status === "busy" ? "busy" : "idle",
			updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
		};
	} catch {
		return { claim: null, status: "idle", updatedAt: "" };
	}
}

/** Atomic write: tmp file + rename, always stamping updatedAt. */
export function writeState(name: string, state: BotState, root: string = BOTS_ROOT): void {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	const file = statePath(name, root);
	const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
	writeFileSync(tmp, `${JSON.stringify({ ...state, updatedAt: new Date().toISOString() }, null, 2)}\n`, "utf8");
	renameSync(tmp, file);
}

/** True when a process with this pid exists (signal-0 probe; EPERM also counts as alive). */
export function pidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (err) {
		return (err as NodeJS.ErrnoException).code === "EPERM";
	}
}

export type ClaimRead =
	| { kind: "free" }
	| { kind: "mine"; claim: BotClaim }
	| { kind: "live-other"; claim: BotClaim }
	| { kind: "stale"; claim: BotClaim };

/** Classify the current claim for `sessionId` (the caller's session id). */
export function inspectClaim(name: string, sessionId: string, root: string = BOTS_ROOT): ClaimRead {
	const { claim } = readState(name, root);
	if (!claim) return { kind: "free" };
	if (claim.sessionId === sessionId) return { kind: "mine", claim };
	return pidAlive(claim.pid) ? { kind: "live-other", claim } : { kind: "stale", claim };
}

export interface AcquireResult {
	ok: boolean;
	/** human-readable refusal when !ok */
	error?: string;
	/** the live holder's claim when refused */
	holder?: BotClaim;
	state?: BotState;
}

/**
 * Acquire the claim for a session. Refuses while another LIVE session holds it
 * (reports its sessionId/pid); silently takes over stale claims; re-acquiring
 * with the same sessionId just refreshes the claim.
 */
export function acquireClaim(
	name: string,
	opts: { sessionId: string; pid?: number; tmuxSession?: string; status?: "idle" | "busy" },
	root: string = BOTS_ROOT,
): AcquireResult {
	const current = inspectClaim(name, opts.sessionId, root);
	if (current.kind === "live-other") {
		return {
			ok: false,
			holder: current.claim,
			error: `claim held by live session ${current.claim.sessionId} (pid ${current.claim.pid}, since ${current.claim.since})`,
		};
	}
	const state = readState(name, root);
	const claim: BotClaim = {
		sessionId: opts.sessionId,
		pid: opts.pid ?? process.pid,
		...(opts.tmuxSession ? { tmuxSession: opts.tmuxSession } : {}),
		since: new Date().toISOString(),
	};
	state.claim = claim;
	state.status = opts.status ?? "busy";
	writeState(name, state, root);
	return { ok: true, state };
}

/**
 * Release the claim for `sessionId`. Never steals a live other session's claim.
 * Returns true when a claim was actually cleared.
 */
export function releaseClaim(name: string, sessionId: string, root: string = BOTS_ROOT): boolean {
	const current = inspectClaim(name, sessionId, root);
	if (current.kind === "free" || current.kind === "live-other") return false;
	const state = readState(name, root);
	state.claim = null;
	state.status = "idle";
	writeState(name, state, root);
	return true;
}
