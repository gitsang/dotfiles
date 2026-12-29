/**
 * pi-bot — per-bot identities under ~/.pi/bots/<name>/, adopted by pi sessions.
 *
 * A "bot" is a directory ~/.pi/bots/<name>/ with:
 *   BOT.md     frontmatter (name, description, scope, repos) + body = instructions
 *   MEMORY.md  the bot's own memory (edited by the bot; re-read fresh every turn)
 *   state.json claim state (see claim.ts)
 *
 * What this extension does:
 *   1. `/pi-bot <name>` adopts that bot in the current session: load BOT.md +
 *      MEMORY.md, acquire the claim in state.json (refused while a LIVE other
 *      session holds it), set the session name to `pi-bot:<name>` (e.g.
 *      `pi-bot:admin`),
 *      append a session entry, and — best effort — ask pi-telecom to rename this
 *      session's callsign to the bot name (`/telecom name <name>`). `/pi-bot`
 *      lists bots + adoption, `/pi-bot status` shows claim detail, `/pi-bot off`
 *      releases.
 *   2. Auto-adopt on session_start when cwd is inside ~/.pi/bots/<name>/ (this is
 *      how tmux-launched bot sessions claim themselves). On resume/reload the
 *      adoption is restored when this session's id still holds a claim.
 *   3. Persona injection: while adopted, every `before_agent_start` re-reads
 *      BOT.md + MEMORY.md fresh from disk and writes the `pi-bot` system prompt
 *      section (pi diffs sections → one small patch per change).
 *   4. `session_shutdown` releases the claim (as does switching bots).
 *   5. LLM tool `pi-bot` (list/launch/status): find a bot by scope, launch it as
 *      a window named `<name>` in the ONE shared detached tmux session `pi-bot`
 *      (running the managed pi launcher with `PI_TELECOM_CALLSIGN=<name> pi
 *      --name pi-bot:<name>`), inspect
 *      status. Transport is NOT
 *      implemented here — dispatch is done with the pi-telecom tool
 *      (`telecom({ action: "send", to: "pi-bot:<name>", message: "…" })`), the
 *      bot's pi session name (its telecom callsign is the bare `<name>`).
 */

import {
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import {
	BOTS_ROOT,
	botForCwd,
	findBot,
	listBots,
	parseFrontmatter,
	readBotFile,
	type BotEntry,
	telecomCallsign,
} from "./bots.ts";
import { acquireClaim, inspectClaim, releaseClaim } from "./claim.ts";
import { botArgumentCompletions } from "./completions.ts";
import { botLines, claimInfo } from "./listing.ts";
import { launchBot, tmuxTarget } from "./tmux.ts";

const SECTION_KEY = "pi-bot";
const ENTRY_TYPE = "pi-bot";
/**
 * Prefix of a bot's pi session name: the session name is `pi-bot:<name>`.
 * Distinct from the telecom callsign, which is the bare `<name>`.
 */
const NAME_PREFIX = "pi-bot:";
/** keep the injected section small */
const CLIP_CAP = 6000;

/** The bot adopted by THIS session (extension instances are rebound per session). */
let adopted: { name: string; dir: string } | null = null;

/* ─── ctx helpers ───────────────────────────────────────────────────────────── */

function sessionIdOf(ctx: ExtensionContext): string {
	try {
		const id = (ctx.sessionManager as { getSessionId?: () => unknown } | undefined)?.getSessionId?.();
		if (typeof id === "string" && id.length > 0) return id;
	} catch {
		/* fall through */
	}
	return `pid-${process.pid}`;
}

function notify(ctx: ExtensionContext, text: string, level: "info" | "warning" | "error" = "info"): void {
	try {
		ctx.ui?.notify?.(text, level);
	} catch {
		/* UI-less mode */
	}
}

/* ─── adopt / release ────────────────────────────────────────────────────────── */

/** Adopt a bot in the current session. Returns false (with a notice) when refused. */
function adoptBot(pi: ExtensionAPI, ctx: ExtensionContext, name: string): boolean {
	const entry: BotEntry | undefined = findBot(name);
	if (!entry?.bot) {
		notify(
			ctx,
			`pi-bot: no bot "${name}" under ${BOTS_ROOT}${entry?.error ? ` (${entry.error})` : ""} — try /pi-bot`,
			"error",
		);
		return false;
	}
	const meta = entry.bot;
	const sessionId = sessionIdOf(ctx);

	// Acquire first: if refused we keep any previous adoption intact.
	// tmuxSession records the consistent per-bot tmux target `pi-bot:<name>`
	// (window `<name>` in the shared session `pi-bot`).
	const result = acquireClaim(meta.name, { sessionId, tmuxSession: tmuxTarget(meta.name) });
	if (!result.ok) {
		notify(
			ctx,
			`pi-bot: "${meta.name}" is not free — ${result.error}. Not adopting.`,
			"warning",
		);
		return false;
	}

	if (adopted && adopted.name !== meta.name) releaseClaim(adopted.name, sessionId);
	adopted = { name: meta.name, dir: meta.dir };

	try {
		pi.setSessionName(`${NAME_PREFIX}${meta.name}`);
	} catch {
		/* session naming is best-effort */
	}
	try {
		pi.appendEntry(ENTRY_TYPE, {
			action: "adopt",
			name: meta.name,
			sessionId,
			tmuxSession: tmuxTarget(meta.name),
			since: result.state?.claim?.since,
		});
	} catch {
		/* best-effort */
	}
	notify(ctx, `pi-bot: adopted "${meta.name}"${meta.description ? ` — ${meta.description}` : ""}`, "info");
	return true;
}

/**
 * Best effort: make pi-telecom address this session by the bot name instead of
 * an auto NATO callsign (`/telecom name <bot>` — runs after the claim is in,
 * so the team board and peers use the bot's name). Dispatched via
 * `sendUserMessage` with `expandPromptTemplates`, which makes pi run the
 * extension command in place without starting an LLM turn; when telecom is not
 * loaded the text would go to the model as a prompt, so only dispatch when a
 * `telecom` command exists — otherwise warn (via ctx.ui.notify) that the
 * callsign was left unchanged. Never fails the adopt; skipped when the name can
 * not be a callsign.
 *
 * Only for the human `/pi-bot <name>` path, not `session_start` auto-adopt:
 * extensions load before pi-telecom, so at `session_start` telecom has not
 * connected yet and the command would just warn. Tmux-launched sessions get
 * their callsign from `PI_TELECOM_CALLSIGN` instead (see tmux.ts).
 */
function renameTelecomCallsign(pi: ExtensionAPI, ctx: ExtensionContext, name: string): void {
	const callsign = telecomCallsign(name);
	if (!callsign) return;
	try {
		if (!pi.getCommands().some((command) => command.name === "telecom")) {
			notify(
				ctx,
				`pi-bot: pi-telecom is not loaded — callsign not changed to "${callsign}". Install/load the pi-telecom extension to get it.`,
				"warning",
			);
			return;
		}
		pi.sendUserMessage(`/telecom name ${callsign}`, { expandPromptTemplates: true });
	} catch {
		/* best-effort: the adopt succeeded; the callsign is cosmetic */
	}
}

/** Release the adopted bot's claim (never steals a live other session's claim). */
function releaseBot(pi: ExtensionAPI, ctx: ExtensionContext, reason?: string): boolean {
	if (!adopted) return false;
	const name = adopted.name;
	const sessionId = sessionIdOf(ctx);
	const released = releaseClaim(name, sessionId);
	adopted = null;
	try {
		pi.appendEntry(ENTRY_TYPE, { action: "release", name, sessionId, ...(reason ? { reason } : {}) });
	} catch {
		/* best-effort */
	}
	try {
		pi.setSessionName("");
	} catch {
		/* best-effort */
	}
	notify(ctx, released ? `pi-bot: released "${name}"` : `pi-bot: released "${name}" (claim was already gone)`, "info");
	return true;
}

/* ─── persona injection ─────────────────────────────────────────────────────── */

function clip(text: string, cap = CLIP_CAP): string {
	const t = text.trim();
	return t.length <= cap ? t : `${t.slice(0, cap)}\n… (truncated, ${t.length - cap} more chars)`;
}

function asList(v: string | string[] | undefined): string[] {
	if (Array.isArray(v)) return v;
	if (typeof v === "string" && v.trim() !== "") return [v.trim()];
	return [];
}

/**
 * Build the system prompt section from FRESH disk state (MEMORY.md is edited by
 * the bot itself, so never cache). Falls back to the adopted-time metadata for
 * fields missing from the frontmatter.
 */
function buildSection(name: string, fallback?: { description?: string; scope?: string[]; repos?: string[] }): string {
	const raw = readBotFile(name, "BOT.md") ?? "";
	const fm = parseFrontmatter(raw);
	const description = typeof fm.data.description === "string" ? fm.data.description : (fallback?.description ?? "");
	const scope = asList(fm.data.scope).length ? asList(fm.data.scope) : (fallback?.scope ?? []);
	const repos = asList(fm.data.repos).length ? asList(fm.data.repos) : (fallback?.repos ?? []);
	const memory = readBotFile(name, "MEMORY.md");

	const lines: string[] = [];
	lines.push(`You are pi-bot "${name}"${description ? ` — ${description}` : ""}.`);
	if (scope.length) lines.push(`Scope: ${scope.join(", ")}.`);
	if (repos.length) lines.push(`Repos: ${repos.join(", ")}.`);
	lines.push(`Session name: ${NAME_PREFIX}${name}. Bot dir: ${BOTS_ROOT}/${name} (BOT.md = identity + instructions, MEMORY.md = your memory, state.json = claim state).`);
	lines.push(
		"Rules: your identity and job come from the instructions below — follow them. MEMORY.md is yours to edit; it is re-read fresh every turn, so persist important context there. Do not contradict BOT.md.",
	);
	lines.push(`<bot-instructions>\n${clip(fm.body || "(empty)")}\n</bot-instructions>`);
	lines.push(
		memory !== undefined
			? `<bot-memory>\n${clip(memory)}\n</bot-memory>`
			: `<bot-memory>(MEMORY.md does not exist yet — create it when there is something worth remembering)</bot-memory>`,
	);
	return lines.join("\n");
}

/* ─── listing ───────────────────────────────────────────────────────────────── */

function listLines(sessionId: string): string[] {
	const entries = listBots();
	if (entries.length === 0) return [`pi-bot: no bots under ${BOTS_ROOT} yet`];
	const lines = [`pi-bot bots (root: ${BOTS_ROOT}):`];
	for (const entry of entries) {
		if (entry.bot) lines.push(...botLines(entry.bot, sessionId));
		else lines.push(`• ${entry.name} — unreadable: ${entry.error}`);
	}
	return lines;
}

/* ─── extension entrypoint ──────────────────────────────────────────────────── */

export default function (pi: ExtensionAPI): void {
	adopted = null;

	// Persona injection for the adopted bot + cleanup when released.
	pi.on("before_agent_start", (event) => {
		const sections = (event.systemPromptOptions as { sections?: Record<string, string> } | undefined)?.sections;
		if (!adopted) {
			if (sections && SECTION_KEY in sections) delete sections[SECTION_KEY];
			return;
		}
		let section: string;
		try {
			section = buildSection(adopted.name);
		} catch {
			return; // never break a run over injection
		}
		if (sections) {
			sections[SECTION_KEY] = section;
			return;
		}
		// Fallback when structured sections are unavailable: chain the system prompt for this run.
		return { systemPrompt: `${event.systemPrompt}\n\n<${SECTION_KEY}>\n${section}\n</${SECTION_KEY}>` };
	});

	// Auto-adopt by cwd, and restore the adoption of this session after resume/reload.
	pi.on("session_start", (_event, ctx) => {
		const cwdBot = ctx.cwd ? botForCwd(ctx.cwd) : undefined;
		if (cwdBot) {
			adoptBot(pi, ctx, cwdBot);
			return;
		}
		const sessionId = sessionIdOf(ctx);
		for (const entry of listBots()) {
			if (!entry.bot) continue;
			if (inspectClaim(entry.bot.name, sessionId).kind === "mine") {
				adopted = { name: entry.bot.name, dir: entry.bot.dir };
				notify(ctx, `pi-bot: re-adopted "${entry.bot.name}" (claim still ours)`, "info");
				break;
			}
		}
	});

	// Release the claim when the session goes away (extension instances rebind per session).
	pi.on("session_shutdown", (event, ctx) => {
		if (!adopted) return;
		releaseBot(pi, ctx, typeof event?.reason === "string" ? event.reason : undefined);
	});

	/* ─── /pi-bot ─────────────────────────────────────────────────────────────── */

	pi.registerCommand("pi-bot", {
		description: "Adopt a bot identity from ~/.pi/bots (| list | status | off)",
		getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => botArgumentCompletions(prefix, listBots()),
		handler: (args, ctx) => {
			const raw = args.trim();
			const sub = raw.toLowerCase();
			const sessionId = sessionIdOf(ctx);
			if (!raw || sub === "list") {
				const lines = listLines(sessionId);
				lines.push(adopted ? `adopted: ${adopted.name} (this session — /pi-bot off to release)` : "adopted: none (use /pi-bot <name>)");
				notify(ctx, lines.join("\n"));
				return;
			}
			if (sub === "off") {
				if (!adopted) {
					notify(ctx, "pi-bot: nothing adopted in this session", "warning");
					return;
				}
				releaseBot(pi, ctx, "command");
				return;
			}
			if (sub === "status") {
				const lines = adopted
					? botLines(findBot(adopted.name)?.bot ?? { name: adopted.name, description: "", scope: [], repos: [], dir: adopted.dir, body: "" }, sessionId)
					: listLines(sessionId);
				notify(ctx, lines.join("\n"));
				return;
			}
			// tolerate `/pi-bot pi-bot:<name>` and extra words
			const name = raw.split(/\s+/)[0].replace(/^pi-bot:/, "");
			if (adoptBot(pi, ctx, name)) renameTelecomCallsign(pi, ctx, name);
		},
	});

	/* ─── LLM tool: pi-bot ────────────────────────────────────────────────────── */

	const ok = (text: string) => ({ content: [{ type: "text" as const, text }] });
	const fail = (text: string) => ({ content: [{ type: "text" as const, text: `error: ${text}` }] });

	pi.registerTool({
		name: "pi-bot",
		label: "Pi Bot",
		description: [
			"Manage pi bots: identities in ~/.pi/bots/<name>/ (BOT.md = scope/description + instructions, MEMORY.md = memory).",
			"list: all bots with name/description/scope/repos + claim state. status: the same for one bot.",
			"launch: start a bot as a window named <name> in the ONE shared detached tmux session `pi-bot` (running pi --name pi-bot:<name> in the bot dir; it adopts itself and is reachable via its pi session name `pi-bot:<name>`).",
			"Dispatch is NOT done by this tool — send work with the telecom tool to the bot's pi session name `pi-bot:<name>` (its telecom callsign on the board is the bare bot name `<name>`).",
		].join("\n"),
		promptSnippet: "Find/launch/check pi bots (~/.pi/bots) for dispatching work to them",
		promptGuidelines: [
			'Use pi-bot list to find a bot whose BOT.md scope/description matches the task, pi-bot launch to start it in tmux if it is not running, then dispatch work with the telecom tool to the bot\'s pi session name: telecom({ action: "send", to: "pi-bot:<name>", message: "..." }) — the reply arrives later as a telecom message.',
		],
		parameters: Type.Object({
			action: Type.Union([Type.Literal("list"), Type.Literal("launch"), Type.Literal("status")], {
				description: "list all bots, launch one in tmux, or show one bot's status",
			}),
			name: Type.Optional(Type.String({ description: "bot name (required for launch and status)" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const sessionId = sessionIdOf(ctx);
			const name = params.name?.trim() ?? "";

			if (params.action === "launch") {
				if (!name) return fail("launch requires `name` (use pi-bot list to see bots)");
				const entry = findBot(name);
				if (!entry?.bot) return fail(`no bot "${name}" under ${BOTS_ROOT} (use pi-bot list)`);
				const launched = launchBot(name, entry.bot.dir);
				const claim = claimInfo(name, sessionId);
				if (!launched.ok) return fail(`tmux launch of "${launched.tmuxSession}" failed: ${launched.error}`);
				const verb = launched.created ? "launched" : "already running";
				return ok(
					`${verb}: bot "${name}" in tmux ${launched.tmuxSession} (cwd ${entry.bot.dir}). ${claim.text}. ` +
						`Dispatch work with the telecom tool: telecom({ action: "send", to: "${NAME_PREFIX}${name}", message: "..." }) — the reply arrives as a telecom message.`,
				);
			}

			if (params.action === "status") {
				if (!name) return fail("status requires `name` (use pi-bot list to see bots)");
				const entry = findBot(name);
				if (!entry?.bot) return fail(`no bot "${name}" under ${BOTS_ROOT} (use pi-bot list)`);
				return ok(botLines(entry.bot, sessionId).join("\n"));
			}

			// list
			const entries = listBots();
			if (entries.length === 0) return ok(`no bots under ${BOTS_ROOT} yet`);
			return ok(
				entries
					.map((e) => (e.bot ? botLines(e.bot, sessionId).join("\n") : `• ${e.name} — unreadable: ${e.error}`))
					.join("\n"),
			);
		},
	});
}
