/**
 * pi-bot — per-bot identities under ~/.pi/bots/<name>/ (global) and
 * <repo>/.pi-bot/<name>/ (project-scoped), adopted by pi sessions.
 *
 * A "bot" is a directory with:
 *   BOT.md     frontmatter (name, description, scope, repos) + body = instructions
 *   MEMORY.md  the bot's own memory (edited by the bot; re-read fresh every turn)
 *   state.json claim state (see claim.ts)
 *
 * A GLOBAL bot lives in ~/.pi/bots/<name> and is visible from every cwd. A
 * PROJECT bot lives in <repo>/.pi-bot/<name> (repo root = innermost `.git`, or the
 * dir holding a `.pi-bot` segment) and is visible ONLY to sessions whose cwd is
 * inside that repo — elsewhere it is not listed, not found, not adoptable and not
 * launchable. Inside the repo a project bot shadows a same-named global one
 * (see `listVisibleBots` / `findVisibleBot` in bots.ts).
 *
 * What this extension does:
 *   1. `/pi-bot <name>` adopts that bot in the current session: load BOT.md +
 *      MEMORY.md from the bot's own root, acquire the claim in its state.json
 *      (refused while a LIVE other session holds it), set the session name to
 *      `pi-bot:<label>` (`<name>` globally, `<repo>-<name>` for a project bot),
 *      append a session entry, and — best effort — ask pi-telecom to rename this
 *      session's callsign to the bot name (`/telecom name <name>`). `/pi-bot`
 *      lists the bots visible from this cwd + adoption, `/pi-bot status` shows
 *      claim detail, `/pi-bot create <name> [--project|--global]` creates one,
 *      `/pi-bot off` releases.
 *   2. Auto-adopt on session_start when cwd is inside a bot's OWN directory
 *      (`~/.pi/bots/<name>/` or `<repo>/.pi-bot/<name>/`) — this is how
 *      tmux-launched bot sessions claim themselves, and how a `pi` started by
 *      hand in `.pi-bot/<name>` becomes that bot. A repo root names no bot: there
 *      the explicit `/pi-bot <name>` adopt is what binds a session. On
 *      resume/reload the adoption is restored when this session's id still holds
 *      a claim. A `pi` started by hand in a bot's own directory also takes that
 *      bot's name as its telecom callsign — see `renameTelecomCallsign` and the
 *      `resources_discover` handler.
 *   3. Persona injection: while adopted, every `before_agent_start` re-reads
 *      BOT.md + MEMORY.md fresh from disk and writes the `pi-bot` system prompt
 *      section (pi diffs sections → one small patch per change).
 *   4. `session_shutdown` releases the claim (as does switching bots).
 *   5. LLM tool `pi-bot` (list/launch/status/create): find a bot visible from this
 *      cwd, launch it as a window in the ONE shared detached tmux session `pi-bot`
 *      (running the managed pi launcher with `PI_TELECOM_CALLSIGN=<name> pi
 *      --name pi-bot:<label>`), inspect status, create a new bot. Transport is NOT
 *      implemented here — dispatch is done with the pi-telecom tool
 *      (`telecom({ action: "send", to: "pi-bot:<label>", message: "…" })`), the
 *      bot's pi session name (its telecom callsign is the bare `<name>`).
 *   6. Statusline segment: the bot this session belongs to is published to
 *      pi-status as an ext-status (see status.ts) — `󰚩 <name>` before the title
 *      on line 0, omitted entirely for a session that belongs to no bot.
 *      pi-status knows nothing about bots; it renders the generic lead slot.
 */

import {
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { registerExtStatusSource, setExternalStatus } from "../pi-status/render.ts";
import {
	BOTS_ROOT,
	BOT_SESSION_PREFIX,
	botLocationForCwd,
	defaultBotsRoot,
	findVisibleBot,
	listVisibleBots,
	loadBot,
	parseFrontmatter,
	planCallsignNudge,
	readBotFile,
	telecomCallsign,
	tmuxLabel,
	type BotEntry,
	type BotIdentityProbe,
	type BotLocation,
	type BotScope,
} from "./bots.ts";
import { acquireClaim, inspectClaim, releaseClaim } from "./claim.ts";
import { botArgumentCompletions } from "./completions.ts";
import { createBot } from "./create.ts";
import { botLines, claimInfo } from "./listing.ts";
import { BOT_STATUS_KEY, publishBotStatus, registerBotStatus } from "./status.ts";
import { launchBot, tmuxTarget } from "./tmux.ts";

const SECTION_KEY = "pi-bot";
const ENTRY_TYPE = "pi-bot";
/**
 * Prefix of a bot's pi session name: the session name is `pi-bot:<name>`.
 * Distinct from the telecom callsign, which is the bare `<name>`.
 */
const NAME_PREFIX = BOT_SESSION_PREFIX;
/** keep the injected section small */
const CLIP_CAP = 6000;
/**
 * pi-telecom's own session entry for the callsign this session last had
 * (`CALLSIGN_ENTRY` in its src/runtime.ts, written by `persistCallsign`). READ
 * ONLY: pi-bot never writes it — the callsign is changed through pi-telecom's
 * own `/telecom name`, the extension's command. Read so a word its human gave the
 * session (`chosen`) is kept, the way pi-telecom keeps it across a resume.
 */
const TELECOM_CALLSIGN_ENTRY = "telecom-callsign";

/** The bot adopted by THIS session (extension instances are rebound per session). */
interface Adoption {
	name: string;
	dir: string;
	/** bots root the bot lives in: `~/.pi/bots` or `<repo>/.pi-bot` */
	root: string;
	scope: BotScope;
	/** repo root for a project bot */
	repo?: string;
	/** tmux window name == pi session name suffix: `<name>` or `<repo>-<name>` */
	label: string;
}

let adopted: Adoption | null = null;
/**
 * cwd of the session this extension instance is bound to. `ctx` is available to
 * the command handler and the tool, but NOT to `getArgumentCompletions`, which
 * needs the cwd to offer only the bots visible here (project bots of this repo).
 */
let sessionCwd = "";
/** The callsign rename this startup owes, dispatched once pi-telecom has connected. */
let pendingCallsign: string | undefined;

/** The pi-status kernel calls the status segment needs (see status.ts). */
const statusSink = { registerSource: registerExtStatusSource, setStatus: setExternalStatus };

/** Everything `resolveBotName` needs about this session, read defensively. */
function botProbe(ctx: ExtensionContext, sessionName?: string | null): BotIdentityProbe {
	let cwd = typeof ctx?.cwd === "string" ? ctx.cwd : "";
	let sessionId: string | undefined;
	let name: string | null | undefined = sessionName;
	try {
		if (cwd === "") cwd = ctx?.sessionManager?.getCwd?.() ?? "";
		sessionId = ctx?.sessionManager?.getSessionId?.() ?? undefined;
		if (name === undefined) name = ctx?.sessionManager?.getSessionName?.() ?? undefined;
	} catch {
		/* a broken session manager names no bot */
	}
	return { cwd, sessionId, sessionName: name ?? undefined, env: process.env };
}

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

/**
 * The callsign pi-telecom remembers for this session, and whether its human gave
 * it that word (`chosen`): read from this session's own entries, as pi-telecom
 * reads them. Undefined when this session never had one.
 */
function rememberedTelecomCallsign(ctx: ExtensionContext, sessionId: string): { callsign: string; chosen: boolean } | undefined {
	try {
		const manager = ctx.sessionManager as unknown as { getBranch?: () => unknown };
		const branch = manager.getBranch?.();
		if (!Array.isArray(branch)) return undefined;
		let found: { callsign: string; chosen: boolean } | undefined;
		for (const raw of branch) {
			const entry = raw as { type?: unknown; customType?: unknown; data?: unknown } | undefined;
			if (entry?.type !== "custom" || entry.customType !== TELECOM_CALLSIGN_ENTRY) continue;
			const data = (entry.data ?? {}) as { callsign?: unknown; session?: unknown; chosen?: unknown };
			if (typeof data.callsign !== "string" || data.callsign === "") continue;
			found = { callsign: data.callsign, chosen: data.session === sessionId && data.chosen === true };
		}
		return found;
	} catch {
		return undefined;
	}
}

/** Is this session a subagent child? Its pi session header names the parent session. */
function isChildSession(ctx: ExtensionContext): boolean {
	try {
		const header = (ctx.sessionManager as { getHeader?: () => { parentSession?: unknown } | undefined } | undefined)?.getHeader?.();
		return typeof header?.parentSession === "string" && header.parentSession !== "";
	} catch {
		return false;
	}
}

/* ─── adopt / release ────────────────────────────────────────────────────────── */

/** Adopt one loaded bot entry in the current session. Returns false (with a notice) when refused. */
function adoptEntry(pi: ExtensionAPI, ctx: ExtensionContext, entry: BotEntry): boolean {
	const root = entry.root ?? BOTS_ROOT;
	const scope = entry.scope ?? "global";
	const repo = entry.repo;
	const meta = entry.bot;
	if (!meta) {
		notify(ctx, `pi-bot: no bot "${entry.name}" under ${root}${entry.error ? ` (${entry.error})` : ""} — try /pi-bot`, "error");
		return false;
	}
	const sessionId = sessionIdOf(ctx);
	const label = tmuxLabel(meta.name, repo);
	// Acquire first: if refused we keep any previous adoption intact.
	// tmuxSession records the consistent per-bot tmux target (`pi-bot:<label>`),
	// in the claim of the bot's OWN root (a project bot's claim stays in its repo).
	const result = acquireClaim(meta.name, { sessionId, tmuxSession: tmuxTarget(label) }, root);
	if (!result.ok) {
		notify(
			ctx,
			`pi-bot: "${meta.name}" is not free — ${result.error}. Not adopting.`,
			"warning",
		);
		return false;
	}

	if (adopted && (adopted.name !== meta.name || adopted.root !== root)) {
		releaseClaim(adopted.name, sessionId, adopted.root);
	}
	adopted = { name: meta.name, dir: meta.dir, root, scope, ...(repo === undefined ? {} : { repo }), label };

	try {
		pi.setSessionName(`${NAME_PREFIX}${label}`);
	} catch {
		/* session naming is best-effort */
	}
	try {
		pi.appendEntry(ENTRY_TYPE, {
			action: "adopt",
			name: meta.name,
			scope,
			...(repo === undefined ? {} : { repo }),
			sessionId,
			tmuxSession: tmuxTarget(label),
			since: result.state?.claim?.since,
		});
	} catch {
		/* best-effort */
	}
	notify(
		ctx,
		`pi-bot: adopted "${meta.name}"${scope === "project" && repo ? ` (project: ${repo})` : ""}${meta.description ? ` — ${meta.description}` : ""}`,
		"info",
	);
	publishBotStatus(statusSink, botProbe(ctx));
	return true;
}

/** Adopt a bot visible from this session's cwd (project bot of the repo first, then global). */
function adoptBot(pi: ExtensionAPI, ctx: ExtensionContext, name: string): boolean {
	const entry = findVisibleBot(name, ctx.cwd);
	if (!entry?.bot) {
		notify(
			ctx,
			`pi-bot: no bot "${name}" visible from ${ctx.cwd}${entry?.error ? ` (${entry.error})` : ""} — try /pi-bot`,
			"error",
		);
		return false;
	}
	return adoptEntry(pi, ctx, entry);
}

/** Load the bot `loc` points at (its BOT.md may be missing: `adoptEntry` reports that). */
function loadLocation(loc: BotLocation): BotEntry {
	return (
		loadBot(loc.name, loc.root, loc.scope, loc.repo) ?? {
			name: loc.name,
			dir: loc.dir,
			scope: loc.scope,
			root: loc.root,
			...(loc.repo === undefined ? {} : { repo: loc.repo }),
		}
	);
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
 * Two callers: the human `/pi-bot <name>` command, where pi-telecom is already
 * connected, and the startup nudge of a `pi` started in a bot's own directory,
 * whose dispatch waits for `resources_discover` (see the handler below) because
 * pi-telecom has not connected yet when this extension's `session_start` runs.
 * A word a live peer in this project holds, or telecom turned off in this
 * session, is pi-telecom's own answer to the command (a warning, no rename):
 * nothing here takes a callsign away from anyone, retries, or throws.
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

/**
 * The callsign rename this session's bot directory asks for, or undefined.
 * Decided from what is known at `session_start`: the cwd (own bot directory),
 * `PI_TELECOM_CALLSIGN` (the tmux launcher's word wins), the callsign this
 * session already had and whether its human chose it, and whether this session is
 * a subagent child. See `planCallsignNudge`.
 */
function plannedCallsignNudge(ctx: ExtensionContext): string | undefined {
	const plan = planCallsignNudge({
		cwd: ctx.cwd,
		env: process.env.PI_TELECOM_CALLSIGN,
		remembered: rememberedTelecomCallsign(ctx, sessionIdOf(ctx)),
		child: isChildSession(ctx),
	});
	return plan.action === "set" ? plan.callsign : undefined;
}

/** Release the adopted bot's claim (never steals a live other session's claim). */
function releaseBot(pi: ExtensionAPI, ctx: ExtensionContext, reason?: string): boolean {
	if (!adopted) return false;
	const { name, root } = adopted;
	const sessionId = sessionIdOf(ctx);
	const released = releaseClaim(name, sessionId, root);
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
	publishBotStatus(statusSink, botProbe(ctx));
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
function buildSection(
	name: string,
	root: string,
	scope: BotScope,
	repo?: string,
	fallback?: { description?: string; scope?: string[]; repos?: string[] },
): string {
	const raw = readBotFile(name, "BOT.md", root) ?? "";
	const fm = parseFrontmatter(raw);
	const description = typeof fm.data.description === "string" ? fm.data.description : (fallback?.description ?? "");
	const missionScope = asList(fm.data.scope).length ? asList(fm.data.scope) : (fallback?.scope ?? []);
	const repos = asList(fm.data.repos).length ? asList(fm.data.repos) : (fallback?.repos ?? []);
	const memory = readBotFile(name, "MEMORY.md", root);

	const lines: string[] = [];
	lines.push(`You are pi-bot "${name}"${description ? ` — ${description}` : ""}.`);
	if (scope === "project") {
		lines.push(
			`This is a PROJECT bot: it lives in .pi-bot/${name}/ of the repo ${repo ?? "?"} and is visible only to sessions inside that repo.`,
		);
	}
	if (missionScope.length) lines.push(`Scope: ${missionScope.join(", ")}.`);
	if (repos.length) lines.push(`Repos: ${repos.join(", ")}.`);
	lines.push(`Session name: ${NAME_PREFIX}${tmuxLabel(name, repo)}. Bot dir: ${root}/${name} (BOT.md = identity + instructions, MEMORY.md = your memory, state.json = claim state).`);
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

/* ─── launch (shared by /pi-bot launch and the pi-bot tool) ─────────────────── */

/**
 * Launch the bot visible from this session's cwd in the shared tmux session: the
 * window is labelled `<name>` for a global bot and `<repo>-<name>` for a project
 * one (`tmuxLabel`), cwd is the bot's own dir, and the telecom callsign stays the
 * bare `<name>`.
 */
function launchVisible(ctx: ExtensionContext, name: string, sessionId: string): { ok: boolean; text: string } {
	const cwd = ctx.cwd || sessionCwd;
	const entry = findVisibleBot(name, cwd);
	if (!entry?.bot) return { ok: false, text: `no bot "${name}" visible from ${cwd} (use pi-bot list / /pi-bot)` };
	const root = entry.root ?? BOTS_ROOT;
	const label = tmuxLabel(entry.name, entry.repo);
	const launched = launchBot(label, entry.bot.dir, undefined, { callsign: telecomCallsign(entry.name) });
	const claim = claimInfo(entry.bot.name, sessionId, root);
	if (!launched.ok) return { ok: false, text: `tmux launch of "${launched.tmuxSession}" failed: ${launched.error}` };
	const verb = launched.created ? "launched" : "already running";
	return {
		ok: true,
		text:
			`${verb}: bot "${entry.bot.name}"${entry.scope === "project" && entry.repo ? ` (project ${entry.repo})` : ""} in tmux ${launched.tmuxSession} (cwd ${entry.bot.dir}). ${claim.text}. ` +
			`Dispatch work with the telecom tool: telecom({ action: "send", to: "${NAME_PREFIX}${label}", message: "..." }) — the reply arrives as a telecom message.`,
	};
}

/* ─── listing ───────────────────────────────────────────────────────────────── */

/** List the bots visible from `cwd` (this repo's project bots first, then global) + adoption. */
function listLines(sessionId: string, cwd: string): string[] {
	const entries = listVisibleBots(cwd);
	if (entries.length === 0) return [`pi-bot: no bots visible from ${cwd} yet (try /pi-bot create <name>)`];
	const lines = [`pi-bot bots (visible from ${cwd}):`];
	for (const entry of entries) {
		if (entry.bot) {
			lines.push(...botLines(entry.bot, sessionId, entry.root ?? BOTS_ROOT, { scope: entry.scope ?? "global", repo: entry.repo }));
		} else {
			lines.push(`• ${entry.name} — unreadable: ${entry.error}`);
		}
	}
	return lines;
}

/* ─── extension entrypoint ──────────────────────────────────────────────────── */

export default function (pi: ExtensionAPI): void {
	adopted = null;
	pendingCallsign = undefined;

	// How the statusline segment looks; the text follows this session's identity.
	registerBotStatus(statusSink);

	// Persona injection for the adopted bot + cleanup when released.
	pi.on("before_agent_start", (event) => {
		const sections = (event.systemPromptOptions as { sections?: Record<string, string> } | undefined)?.sections;
		if (!adopted) {
			if (sections && SECTION_KEY in sections) delete sections[SECTION_KEY];
			return;
		}
		let section: string;
		try {
			section = buildSection(adopted.name, adopted.root, adopted.scope, adopted.repo);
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

	// Auto-adopt by cwd (a bot's OWN directory — global or project), and restore the
	// adoption of this session after resume/reload.
	pi.on("session_start", (_event, ctx) => {
		sessionCwd = ctx.cwd ?? "";
		const location = botLocationForCwd(ctx.cwd);
		if (location) {
			// Claim first, callsign second: only the bot's own session takes its name.
			pendingCallsign = adoptEntry(pi, ctx, loadLocation(location)) ? plannedCallsignNudge(ctx) : undefined;
		} else {
			pendingCallsign = undefined;
			const sessionId = sessionIdOf(ctx);
			for (const entry of listVisibleBots(ctx.cwd)) {
				if (!entry.bot) continue;
				const root = entry.root ?? BOTS_ROOT;
				if (inspectClaim(entry.bot.name, sessionId, root).kind === "mine") {
					const scope = entry.scope ?? "global";
					adopted = {
						name: entry.bot.name,
						dir: entry.bot.dir,
						root,
						scope,
						...(entry.repo === undefined ? {} : { repo: entry.repo }),
						label: tmuxLabel(entry.bot.name, entry.repo),
					};
					notify(ctx, `pi-bot: re-adopted "${entry.bot.name}" (claim still ours)`, "info");
					break;
				}
			}
		}
		// Statusline: re-read the identity once the adoption (if any) is in, so a
		// session that belongs to no bot clears the segment.
		publishBotStatus(statusSink, botProbe(ctx));
	});

	// The session name is the weakest identity signal (see resolveBotName), so a
	// rename can turn a bot segment into plain text or back — re-publish either way.
	pi.on("session_info_changed", (event, ctx) => {
		publishBotStatus(statusSink, botProbe(ctx, event.name ?? null));
	});

	/**
	 * The callsign rename this startup owes, dispatched once pi-telecom is up.
	 *
	 * `session_start` reaches extensions in load order, and pi-bot in
	 * `~/.pi/agent/extensions/` loads before the npm packages: pi-telecom has not
	 * connected when this extension's `session_start` runs (`/telecom name` would
	 * only answer "telecom is not connected"), and its handlers are awaited one by
	 * one, so waiting inside `session_start` cannot reach its connect either. Pi
	 * emits `resources_discover` right after the whole `session_start` round
	 * (`bindExtensions` in pi's core/agent-session.js), so by then every extension
	 * has connected. Same command dispatch as `/pi-bot <name>` — see
	 * `renameTelecomCallsign`.
	 */
	pi.on("resources_discover", (_event, ctx) => {
		const callsign = pendingCallsign;
		pendingCallsign = undefined;
		if (callsign) renameTelecomCallsign(pi, ctx, callsign);
	});

	// Release the claim when the session goes away (extension instances rebind per session).
	pi.on("session_shutdown", (event, ctx) => {
		if (adopted) releaseBot(pi, ctx, typeof event?.reason === "string" ? event.reason : undefined);
		// No session renders this process's segment any more: drop it so a stale
		// identity can never outlive the session it described.
		statusSink.setStatus(BOT_STATUS_KEY, undefined);
	});

	/* ─── /pi-bot ─────────────────────────────────────────────────────────────── */

	pi.registerCommand("pi-bot", {
		description:
			"Adopt a bot visible from this cwd (~/.pi/bots or <repo>/.pi-bot) (| list | status | create <name> [--project|--global] | off)",
		getArgumentCompletions: (prefix: string): AutocompleteItem[] | null =>
			botArgumentCompletions(prefix, listVisibleBots(sessionCwd || process.cwd())),
		handler: (args, ctx) => {
			if (typeof ctx?.cwd === "string" && ctx.cwd !== "") sessionCwd = ctx.cwd;
			const cwd = ctx.cwd || sessionCwd;
			const raw = args.trim();
			const sub = raw.toLowerCase();
			const sessionId = sessionIdOf(ctx);
			if (!raw || sub === "list") {
				const lines = listLines(sessionId, cwd);
				lines.push(adopted ? `adopted: ${adopted.name}${adopted.scope === "project" ? ` [project ${adopted.repo}]` : ""} (this session — /pi-bot off to release)` : "adopted: none (use /pi-bot <name>)");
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
				if (!adopted) {
					notify(ctx, listLines(sessionId, cwd).join("\n"));
					return;
				}
				const fresh = loadBot(adopted.name, adopted.root, adopted.scope, adopted.repo);
				const meta = fresh?.bot ?? { name: adopted.name, description: "", scope: [], repos: [], dir: adopted.dir, body: "" };
				const lines = botLines(meta, sessionId, adopted.root, { scope: adopted.scope, repo: adopted.repo });
				notify(ctx, lines.join("\n"));
				return;
			}
			if (sub === "launch" || sub.startsWith("launch ")) {
				const name = raw.split(/\s+/)[1]?.replace(/^pi-bot:/, "") ?? "";
				if (!name) {
					notify(ctx, "pi-bot: launch needs a bot name (/pi-bot launch <name>)", "warning");
					return;
				}
				const launched = launchVisible(ctx, name, sessionId);
				notify(ctx, launched.ok ? launched.text : `pi-bot: ${launched.text}`, launched.ok ? "info" : "error");
				return;
			}
			if (sub === "create" || sub.startsWith("create ")) {
				const rest: string[] = [];
				let scopeFlag: BotScope | undefined;
				for (const part of raw.split(/\s+/).slice(1)) {
					const lower = part.toLowerCase();
					if (lower === "--project" || lower === "-p") scopeFlag = "project";
					else if (lower === "--global" || lower === "-g") scopeFlag = "global";
					else rest.push(part);
				}
				const created = createBot({
					name: rest[0] ?? "",
					scope: scopeFlag,
					cwd,
					description: rest.slice(1).join(" ") || undefined,
				});
				if (!created.ok) {
					notify(ctx, `pi-bot: ${created.error}`, "error");
					return;
				}
				notify(
					ctx,
					`pi-bot: created ${created.scope} bot "${created.name}" at ${created.dir}${created.note ? ` — ${created.note}` : ""}. Adopt it with /pi-bot ${created.name}.`,
					"info",
				);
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
			"Manage pi bots: identities in ~/.pi/bots/<name>/ (global, visible everywhere) and <repo>/.pi-bot/<name>/ (project-scoped: visible only to sessions whose cwd is inside that repo; it shadows a same-named global bot there).",
			"BOT.md = scope/description + instructions, MEMORY.md = memory.",
			"list: bots visible from this cwd with name/description/scope/repos/bot-scope/dir + claim state. status: the same for one bot.",
			"create: make a new bot (name, scope \"project\"|\"global\" — default project inside a repo, else global; optional description/instructions).",
			"launch: start a bot as a window in the ONE shared detached tmux session `pi-bot` (running pi --name pi-bot:<label> in the bot dir with PI_TELECOM_CALLSIGN=<name>; <label> is <name> for a global bot and <repo>-<name> for a project one).",
			"Dispatch is NOT done by this tool — send work with the telecom tool to the bot's pi session name `pi-bot:<label>` (its telecom callsign on the board is the bare bot name `<name>`).",
		].join("\n"),
		promptSnippet: "Find/launch/create/check pi bots (~/.pi/bots + <repo>/.pi-bot) for dispatching work to them",
		promptGuidelines: [
			'Use pi-bot list to find a bot whose BOT.md scope/description matches the task, pi-bot launch to start it in tmux if it is not running, then dispatch work with the telecom tool to the bot\'s pi session name: telecom({ action: "send", to: "pi-bot:<label>", message: "..." }) — the reply arrives later as a telecom message. <label> is the bot name for a global bot and <repo>-<name> for a project bot (pi-bot list shows it).',
		],
		parameters: Type.Object({
			action: Type.Union(
				[Type.Literal("list"), Type.Literal("launch"), Type.Literal("status"), Type.Literal("create")],
				{ description: "list the bots visible here, launch one in tmux, show one bot's status, or create a new bot" },
			),
			name: Type.Optional(Type.String({ description: "bot name (required for launch, status and create)" })),
			scope: Type.Optional(
				Type.Union([Type.Literal("project"), Type.Literal("global")], {
					description: "create only: \"project\" (in the repo's .pi-bot/<name>) or \"global\" (in ~/.pi/bots/<name>); default is project inside a repo, else global",
				}),
			),
			description: Type.Optional(Type.String({ description: "create only: the new bot's description (BOT.md frontmatter)" })),
			instructions: Type.Optional(Type.String({ description: "create only: the new bot's instructions (BOT.md body)" })),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const sessionId = sessionIdOf(ctx);
			if (typeof ctx?.cwd === "string" && ctx.cwd !== "") sessionCwd = ctx.cwd;
			const cwd = ctx.cwd || sessionCwd;
			const name = params.name?.trim() ?? "";

			if (params.action === "create") {
				if (!name) return fail("create requires `name`");
				const created = createBot({
					name,
					scope: params.scope,
					cwd,
					description: params.description,
					instructions: params.instructions,
				});
				if (!created.ok) return fail(created.error ?? "could not create bot");
				return ok(
					`created ${created.scope} bot "${created.name}" at ${created.dir}${created.note ? ` — ${created.note}` : ""}. ` +
						`Adopt it with /pi-bot ${created.name} (from ${created.scope === "project" ? "inside that repo" : "any cwd"}), or launch it with pi-bot launch name="${created.name}".`,
				);
			}

			if (params.action === "launch") {
				if (!name) return fail("launch requires `name` (use pi-bot list to see bots)");
				const launched = launchVisible(ctx, name, sessionId);
				return launched.ok ? ok(launched.text) : fail(launched.text);
			}

			if (params.action === "status") {
				if (!name) return fail("status requires `name` (use pi-bot list to see bots)");
				const entry = findVisibleBot(name, cwd);
				if (!entry?.bot) return fail(`no bot "${name}" visible from ${cwd} (use pi-bot list)`);
				return ok(
					botLines(entry.bot, sessionId, entry.root ?? BOTS_ROOT, { scope: entry.scope ?? "global", repo: entry.repo }).join("\n"),
				);
			}

			// list
			const entries = listVisibleBots(cwd);
			if (entries.length === 0) return ok(`no bots visible from ${cwd} yet (global root: ${defaultBotsRoot()})`);
			return ok(
				entries
					.map((e) =>
						e.bot
							? botLines(e.bot, sessionId, e.root ?? BOTS_ROOT, { scope: e.scope ?? "global", repo: e.repo }).join("\n")
							: `• ${e.name} — unreadable: ${e.error}`,
					)
					.join("\n"),
			);
		},
	});
}
