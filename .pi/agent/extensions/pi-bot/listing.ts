/**
 * pi-bot/listing.ts — the bot listing shown by `/pi-bot` (list/status) and
 * the LLM tool `pi-bot` (list/status).
 *
 * One name line per bot, then one indented line per field. The description
 * follows the name in parentheses (no em dash); empty fields (description,
 * scope, repos) are omitted cleanly:
 *
 *   • admin (总控/派活)
 *     bot-scope: global
 *     dir: /home/sang/.pi/bots/admin
 *     scope: 全局管理
 *     repos: /home/sang/workspaces
 *     claim: free
 *
 * `bot-scope` is the VISIBILITY scope (global `~/.pi/bots` vs a repo's
 * `.pi-bot`, which prints its repo) — not to be confused with the `scope` field
 * of BOT.md, which is the bot's own mission statement.
 *
 * Pure node builtins — no pi imports — so tests can load this file directly.
 */

import { BOTS_ROOT, type BotMeta, type BotScope } from "./bots.ts";
import { inspectClaim, type BotClaim } from "./claim.ts";

/** How the visibility scope of a listed bot is printed. */
export interface BotScopeField {
	scope: BotScope;
	repo?: string;
}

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
 * bot-scope/dir/scope/repos/claim field, indented two spaces. scope/repos are
 * omitted when empty (bot-scope, dir and claim are always present).
 *
 * `root` is the bots root the bot lives in (`~/.pi/bots` or `<repo>/.pi-bot`) and
 * is where its claim is read from; `scopeField` is how that root is labelled.
 */
export function botLines(
	meta: BotMeta,
	sessionId: string,
	root: string = BOTS_ROOT,
	scopeField: BotScopeField = { scope: "global" },
): string[] {
	const claim = claimInfo(meta.name, sessionId, root);
	const head = meta.description ? `${meta.name} (${meta.description})` : meta.name;
	const fields = [
		scopeField.scope === "project" ? `bot-scope: project (${scopeField.repo ?? "?"})` : "bot-scope: global",
		`dir: ${meta.dir}`,
		meta.scope.length ? `scope: ${meta.scope.join(", ")}` : "",
		meta.repos.length ? `repos: ${meta.repos.join(", ")}` : "",
		claim.text,
	].filter(Boolean);
	return [`• ${head}`, ...fields.map((field) => `  ${field}`)];
}
