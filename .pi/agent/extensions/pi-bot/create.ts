/**
 * pi-bot/create.ts — create a new bot declaration: a global bot in
 * `~/.pi/bots/<name>/BOT.md` or a project bot in `<repo>/.pi-bot/<name>/BOT.md`.
 *
 * Only BOT.md is written. `MEMORY.md` is the bot's own (it creates it when it has
 * something to remember) and `state.json` is runtime claim state written by
 * claim.ts on the first adopt, so a fresh bot dir holds BOT.md and nothing else.
 * The repo's `.gitignore` is never touched: the created message and the README
 * only suggest ignoring `.pi-bot/<name>/state.json`.
 *
 * Pure node builtins — no pi imports — so tests can load this file directly.
 */

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BOTS_ROOT, NAME_RE, projectBotsForCwd, type BotScope } from "./bots.ts";

export interface CreateBotOptions {
	name: string;
	/**
	 * "project" → `<repo>/.pi-bot/<name>`, "global" → `~/.pi/bots/<name>`.
	 * Default: "project" when `cwd` is inside a repo, else "global".
	 */
	scope?: BotScope;
	/** the session cwd — decides the repo of a project bot and the default scope */
	cwd?: string | null;
	description?: string;
	instructions?: string;
	/** global bots root (test seam) */
	globalRoot?: string;
}

export interface CreateBotResult {
	ok: boolean;
	name: string;
	scope: BotScope;
	root?: string;
	dir?: string;
	/** the BOT.md that was written */
	file?: string;
	/** repo root, for scope "project" */
	repo?: string;
	/** a same-named bot exists in the other scope — this one is what applies here */
	note?: string;
	error?: string;
}

/** The scope a new bot gets when none is given: project inside a repo, global outside. */
export function defaultCreateScope(cwd: string | null | undefined): BotScope {
	return projectBotsForCwd(cwd) ? "project" : "global";
}

/** BOT.md content of a freshly created bot: frontmatter + a short skeleton body. */
export function botTemplate(opts: {
	name: string;
	scope: BotScope;
	repo?: string;
	description?: string;
	instructions?: string;
}): string {
	const { name, scope, repo } = opts;
	const description = (opts.description ?? "").trim().replace(/\s*\n\s*/g, " ");
	const instructions = (opts.instructions ?? "").trim();

	const lines: string[] = ["---", `name: ${name}`];
	if (description !== "") lines.push(`description: ${description}`);
	lines.push("---", "");
	lines.push(scope === "project" ? `# ${name} — project bot` : `# ${name}`, "");
	if (scope === "project") {
		lines.push(`Project-scoped pi-bot: this file lives in \`.pi-bot/${name}/\` of the repo`);
		lines.push(`\`${repo ?? ""}\` and is visible only to pi sessions whose cwd is inside that repo.`);
		lines.push(`Start \`pi\` in \`.pi-bot/${name}/\` to adopt it, or run \`/pi-bot ${name}\` from the repo`);
		lines.push("root (or any directory of the repo) to adopt it in a session.");
		lines.push("");
	}
	lines.push(instructions || "Describe what this bot is for, what it owns and how it works here.", "");
	lines.push("<!--");
	lines.push(
		scope === "project"
			? `Project bot: <repo>/.pi-bot/${name}/BOT.md. state.json next to this file is runtime`
			: `Global bot: ~/.pi/bots/${name}/BOT.md. state.json next to this file is runtime`,
	);
	lines.push("claim state (do not commit it; add `.pi-bot/*/state.json` to the repo's .gitignore).");
	lines.push("MEMORY.md next to this file is the bot's own memory (re-read every turn).");
	lines.push("-->", "");
	return lines.join("\n");
}

/**
 * Create a bot. Refuses an invalid name, a name that already exists in the target
 * root, and scope "project" outside a repo (there is no repo to scope it to).
 * Never overwrites an existing BOT.md.
 */
export function createBot(opts: CreateBotOptions): CreateBotResult {
	const name = (opts.name ?? "").trim();
	const scope = opts.scope ?? defaultCreateScope(opts.cwd);
	if (!NAME_RE.test(name)) {
		return { ok: false, name, scope, error: `invalid bot name "${name}" (must match [a-zA-Z0-9][a-zA-Z0-9_-]*)` };
	}
	const project = projectBotsForCwd(opts.cwd);
	if (scope === "project" && !project) {
		return {
			ok: false,
			name,
			scope,
			error: `not inside a git repo — a project bot lives in <repo>/.pi-bot/<name> (cwd: ${opts.cwd ?? "unset"}); use scope "global" for a bot visible everywhere`,
		};
	}
	const globalRoot = resolve(opts.globalRoot ?? BOTS_ROOT);
	const root = scope === "project" ? project!.root : globalRoot;
	const repo = scope === "project" ? project!.repo : undefined;
	const dir = join(root, name);
	const file = join(dir, "BOT.md");
	const where = { root, dir, ...(repo === undefined ? {} : { repo }) };
	if (existsSync(file)) {
		return { ok: false, name, scope, ...where, error: `bot "${name}" already exists at ${dir}` };
	}
	try {
		mkdirSync(dir, { recursive: true });
		// `wx`: never overwrite a BOT.md that appeared between the check and here.
		writeFileSync(file, botTemplate({ name, scope, repo, description: opts.description, instructions: opts.instructions }), {
			encoding: "utf8",
			flag: "wx",
		});
	} catch (err) {
		return { ok: false, name, scope, ...where, error: `could not create ${file}: ${(err as Error).message}` };
	}
	const other = scope === "project" ? join(globalRoot, name, "BOT.md") : project ? join(project.root, name, "BOT.md") : undefined;
	const note =
		other !== undefined && existsSync(other)
			? scope === "project"
				? `a global bot "${name}" also exists — inside this repo the project bot wins`
				: `a project bot "${name}" also exists in ${project!.repo} — it wins inside that repo`
			: undefined;
	return { ok: true, name, scope, ...where, file, ...(note === undefined ? {} : { note }) };
}
