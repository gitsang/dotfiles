/**
 * pi-bot/listing.ts — the bot listing shown by `/pi-bot` (list/status) and
 * the LLM tool `pi-bot` (list/status).
 *
 * One name line per bot, then one indented line per field. The description
 * follows the name in parentheses (no em dash); empty fields (description,
 * scope, repos) are omitted cleanly:
 *
 *   • admin (总控/派活)
 *     scope: 全局管理
 *     repos: /home/sang/workspaces
 *     claim: free
 *
 * Pure node builtins — no pi imports — so tests can load this file directly.
 */

import { BOTS_ROOT, type BotMeta } from "./bots.ts";
import { inspectClaim, type BotClaim } from "./claim.ts";

export interface ClaimInfo {
	live: boolean;
	claim?: BotClaim;
	text: string;
}

/** Human-readable claim state of `name` from `sessionId`'s point of view. */
export function claimInfo(name: string, sessionId: string, root: string = BOTS_ROOT): ClaimInfo {
	const read = inspectClaim(name, sessionId, root);
	switch (read.kind) {
		case "free":
			return { live: false, text: "claim: free" };
		case "mine":
			return { live: true, claim: read.claim, text: `claim: held by THIS session (pid ${read.claim.pid}, since ${read.claim.since})` };
		case "live-other":
			return {
				live: true,
				claim: read.claim,
				text: `claim: held by live session ${read.claim.sessionId} (pid ${read.claim.pid}, since ${read.claim.since})`,
			};
		case "stale":
			return { live: false, claim: read.claim, text: `claim: stale (holder pid ${read.claim.pid} is gone)` };
	}
}

/**
 * One name line per bot (`• name (description)`), then one line per
 * scope/repos/claim field, indented two spaces. scope/repos are omitted
 * when empty (claim is always present).
 */
export function botLines(meta: BotMeta, sessionId: string, root: string = BOTS_ROOT): string[] {
	const claim = claimInfo(meta.name, sessionId, root);
	const head = meta.description ? `${meta.name} (${meta.description})` : meta.name;
	const fields = [
		meta.scope.length ? `scope: ${meta.scope.join(", ")}` : "",
		meta.repos.length ? `repos: ${meta.repos.join(", ")}` : "",
		claim.text,
	].filter(Boolean);
	return [`• ${head}`, ...fields.map((field) => `  ${field}`)];
}
