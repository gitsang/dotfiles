/**
 * pi-bot/bots.ts — scan and parse bot declarations under ~/.pi/bots/<name>/ (global)
 * and <repo>/.pi-bot/<name>/ (project-scoped), and decide the telecom callsign a
 * session started in a bot's own directory takes.
 *
 * Conventions:
 *   ~/.pi/bots/<name>/BOT.md     global bot: visible from every cwd
 *   <repo>/.pi-bot/<name>/BOT.md project bot: visible only to sessions whose cwd
 *                                is inside that repo; a project bot shadows a
 *                                same-named global one there
 *   <bot dir>/MEMORY.md          the bot's own memory (re-read fresh every turn)
 *   <bot dir>/state.json         claim state (see claim.ts)
 *
 * The directory name is the bot's canonical identity (pi session name
 * `pi-bot:<dir>`, tmux window `<dir>` in the shared `pi-bot` session, telecom
 * callsign `<dir>` when it is a valid callsign); the frontmatter `name` is
 * informational.
 *
 * Pure node builtins — no pi imports — so tests can load this file directly.
 */

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

/** Bot dir names flow into tmux session names and shell command strings: keep them safe. */
export const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
/** Prefix of a bot's pi session name (`pi-bot:<name>`). */
export const BOT_SESSION_PREFIX = "pi-bot:";

/**
 * pi-telecom callsigns: `/^[a-z0-9][a-z0-9_-]{0,31}$/` (pi-telecom src/callsign.ts).
 * Telecom lowercases every name it reads (`PI_TELECOM_CALLSIGN` in config.ts, the
 * `/telecom name` argument in command.ts), so a bot name is usable as its callsign
 * when the lowercased name matches. Undefined when it can not (bot dir names pass
 * NAME_RE, which only leaves too-long names — NAME_RE has no length cap).
 */
export function telecomCallsign(botName: string): string | undefined {
	const callsign = botName.toLowerCase();
	return /^[a-z0-9][a-z0-9_-]{0,31}$/.test(callsign) ? callsign : undefined;
}

export const BOTS_ROOT = join(homedir(), ".pi", "bots");

/**
 * Directory at a repo's root that holds its PROJECT-scoped bots:
 * `<repo>/.pi-bot/<name>/BOT.md`. Same format as a global bot, but visible only
 * to pi sessions whose cwd is inside that repo, and auto-adopted only when the
 * session is started in the bot's own directory.
 */
export const PROJECT_BOTS_DIR = ".pi-bot";

/** Where a bot lives: the global `~/.pi/bots` or one repo's `.pi-bot`. */
export type BotScope = "global" | "project";

/** A bots root with its visibility scope (`repo` is set for a project root). */
export interface BotRoot {
	root: string;
	scope: BotScope;
	repo?: string;
}

/** Where a bot a session cwd names would live (its BOT.md may still be missing). */
export interface BotLocation {
	name: string;
	dir: string;
	root: string;
	scope: BotScope;
	repo?: string;
}

/** The bot a session belongs to, with the root/scope it was resolved in. */
export interface BotIdentity {
	name: string;
	dir: string;
	root: string;
	scope: BotScope;
	repo?: string;
}

export interface BotMeta {
	name: string;
	description: string;
	scope: string[];
	repos: string[];
	dir: string;
	/** BOT.md body — the bot's instructions */
	body: string;
}

export interface BotEntry {
	name: string;
	dir: string;
	bot?: BotMeta;
	/** set when BOT.md exists but could not be read */
	error?: string;
	/** visibility scope this entry was loaded with (default "global") */
	scope?: BotScope;
	/** bots root this entry was loaded from (`~/.pi/bots` or `<repo>/.pi-bot`) */
	root?: string;
	/** repo root, for scope "project" */
	repo?: string;
}

/* ─── frontmatter ───────────────────────────────────────────────────────────── */

export interface Frontmatter {
	data: Record<string, string | string[]>;
	body: string;
	hasFrontmatter: boolean;
}

/** Split "a, b" / "[a, b]" into a trimmed, quote-stripped list. */
function splitList(raw: string): string[] {
	return raw
		.split(",")
		.map((x) => x.trim().replace(/^["']+|["']+$/g, ""))
		.filter((x) => x !== "");
}

function parseValue(value: string): string | string[] {
	if (value.startsWith("[") && value.endsWith("]")) return splitList(value.slice(1, -1));
	// a fully-quoted value is one scalar even when it contains commas
	if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
		return value.slice(1, -1);
	}
	if (value.includes(",")) return splitList(value);
	// plain scalar (strip surrounding quotes)
	return value.replace(/^["']+|["']+$/g, "");
}

/**
 * Tolerant frontmatter parser (no external deps): `---` delimited block of
 * `key: value` lines. Values may be `a, b` (list), `[a, b]` (list) or a plain
 * scalar. Blank lines and `#` comments inside the block are skipped; unknown
 * lines are ignored. No frontmatter (or unterminated) → whole text is the body.
 */
export function parseFrontmatter(raw: string): Frontmatter {
	const text = raw.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
	const lines = text.split("\n");
	let start = 0;
	while (start < lines.length && lines[start].trim() === "") start++;
	if (lines[start]?.trim() !== "---") return { data: {}, body: text, hasFrontmatter: false };
	const end = lines.findIndex((line, i) => i > start && line.trim() === "---");
	if (end === -1) return { data: {}, body: text, hasFrontmatter: false };

	const data: Record<string, string | string[]> = {};
	for (let i = start + 1; i < end; i++) {
		const line = lines[i];
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const m = /^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
		if (!m) continue;
		data[m[1]] = parseValue(m[2].trim());
	}
	return { data, body: lines.slice(end + 1).join("\n").trim(), hasFrontmatter: true };
}

function asScalar(v: string | string[] | undefined): string {
	return typeof v === "string" ? v : Array.isArray(v) ? v.join(", ") : "";
}

function asList(v: string | string[] | undefined): string[] {
	if (Array.isArray(v)) return v;
	if (typeof v === "string" && v.trim() !== "") return [v.trim()];
	return [];
}

/* ─── scan / find ───────────────────────────────────────────────────────────── */

export function botDirFor(name: string, root: string = BOTS_ROOT): string {
	return join(root, name);
}

/** Read one file from a bot dir; undefined when missing/unreadable. */
export function readBotFile(name: string, file: string, root: string = BOTS_ROOT): string | undefined {
	try {
		const path = join(root, name, file);
		return existsSync(path) ? readFileSync(path, "utf8") : undefined;
	} catch {
		return undefined;
	}
}

/** Load one bot declaration. `error` is set when BOT.md exists but is unreadable. */
export function loadBot(
	name: string,
	root: string = BOTS_ROOT,
	scope: BotScope = "global",
	repo?: string,
): BotEntry | undefined {
	if (!NAME_RE.test(name)) return undefined;
	const dir = botDirFor(name, root);
	const file = join(dir, "BOT.md");
	if (!existsSync(file)) return undefined;
	const where = { scope, root, ...(repo === undefined ? {} : { repo }) };
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		return { name, dir, ...where, error: `BOT.md unreadable: ${(err as Error).message}` };
	}
	const fm = parseFrontmatter(raw);
	return {
		name, // canonical identity = directory name
		dir,
		...where,
		bot: {
			name,
			description: asScalar(fm.data.description),
			scope: asList(fm.data.scope),
			repos: asList(fm.data.repos),
			dir,
			body: fm.body,
		},
	};
}

/** Find a bot by name; undefined when there is no such bot dir/BOT.md. */
export function findBot(name: string, root: string = BOTS_ROOT): BotEntry | undefined {
	return loadBot(name, root);
}

/** All bot declarations under `root`, sorted by name. Invalid dir names are skipped. */
export function listBots(root: string = BOTS_ROOT, scope: BotScope = "global", repo?: string): BotEntry[] {
	let entries: Array<{ name: string; isDirectory: boolean }>;
	try {
		entries = readdirSync(root, { withFileTypes: true }).map((d) => ({ name: d.name, isDirectory: d.isDirectory() }));
	} catch {
		return [];
	}
	return entries
		.filter((d) => d.isDirectory && NAME_RE.test(d.name))
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((d) => loadBot(d.name, root, scope, repo))
		.filter((e): e is BotEntry => e !== undefined);
}

/* ─── project-scoped bots (<repo>/.pi-bot/<name>) ───────────────────────────── */

/** `<repo>/.pi-bot` — the root of a repo's project-scoped bots. */
export function projectBotsRoot(repo: string): string {
	return join(resolve(repo), PROJECT_BOTS_DIR);
}

/**
 * The repository root containing `cwd`, or undefined when `cwd` is outside any
 * repo. Two rules, first match wins:
 *
 *   1. a path inside `<repo>/.pi-bot[/...]` belongs to `<repo>` — the directory
 *      holding that `.pi-bot` segment (a bot's own dir names its repo even when
 *      the checkout carries no `.git`, e.g. an exported tree);
 *   2. otherwise the innermost ancestor holding a `.git` entry — a directory for a
 *      normal clone, a FILE for a worktree or submodule (both exist on disk).
 *
 * A path with no `.git` above it and no `.pi-bot` segment is in no repo: its
 * project bots, if any existed, would be invisible.
 */
export function repoRootFor(cwd: string | null | undefined): string | undefined {
	if (typeof cwd !== "string" || cwd.trim() === "") return undefined;
	const abs = resolve(cwd);
	const parts = abs.split(sep);
	const marker = parts.lastIndexOf(PROJECT_BOTS_DIR);
	if (marker > 0) {
		const repo = parts.slice(0, marker).join(sep);
		return repo === "" ? sep : repo;
	}
	let dir = abs;
	for (;;) {
		if (existsSync(join(dir, ".git"))) return dir;
		const parent = dirname(dir);
		if (parent === dir) return undefined;
		dir = parent;
	}
}

/** The project bots root of the repo holding `cwd`: `{ repo, root }`, or undefined. */
export function projectBotsForCwd(cwd: string | null | undefined): { repo: string; root: string } | undefined {
	const repo = repoRootFor(cwd);
	return repo === undefined ? undefined : { repo, root: projectBotsRoot(repo) };
}

/**
 * The bots roots visible from `cwd`, in precedence order: the project bots root
 * of the repo holding `cwd` FIRST (a project bot shadows a same-named global one),
 * then the global root. Outside a repo only the global root is visible.
 */
export function botRootsForCwd(cwd: string | null | undefined, globalRoot: string = defaultBotsRoot()): BotRoot[] {
	const project = projectBotsForCwd(cwd);
	const roots: BotRoot[] = [];
	if (project) roots.push({ root: project.root, scope: "project", repo: project.repo });
	roots.push({ root: globalRoot, scope: "global" });
	return roots;
}

/**
 * Every bot visible from `cwd`: the repo's project bots (scope "project",
 * annotated with their repo) first, then the global ones. A bot of another
 * repo, and any project bot when `cwd` is outside a repo, is not in this list.
 */
export function listVisibleBots(cwd: string | null | undefined, globalRoot: string = defaultBotsRoot()): BotEntry[] {
	return botRootsForCwd(cwd, globalRoot).flatMap((r) => listBots(r.root, r.scope, r.repo));
}

/** The bot `name` visible from `cwd`: the project bot first, then the global one. */
export function findVisibleBot(
	name: string,
	cwd: string | null | undefined,
	globalRoot: string = defaultBotsRoot(),
): BotEntry | undefined {
	for (const r of botRootsForCwd(cwd, globalRoot)) {
		const entry = loadBot(name, r.root, r.scope, r.repo);
		if (entry) return entry;
	}
	return undefined;
}

/**
 * Where the bot named by a session's cwd lives: `<repo>/.pi-bot/<name>` for a cwd
 * inside a project bot's own directory, else `~/.pi/bots/<name>` for a cwd inside
 * a global bot dir. Only a bot's OWN directory names a bot — a repo root, a
 * subdirectory or `<repo>/.pi-bot` itself names none (those need `/pi-bot <name>`).
 * The BOT.md is NOT checked here; the caller loads it and reports it missing.
 */
export function botLocationForCwd(
	cwd: string | null | undefined,
	globalRoot: string = defaultBotsRoot(),
): BotLocation | undefined {
	if (typeof cwd !== "string" || cwd.trim() === "") return undefined;
	const project = projectBotsForCwd(cwd);
	if (project) {
		const name = botForCwd(cwd, project.root);
		if (name) return { name, dir: botDirFor(name, project.root), root: project.root, scope: "project", repo: project.repo };
	}
	const name = botForCwd(cwd, globalRoot);
	if (name) return { name, dir: botDirFor(name, globalRoot), root: globalRoot, scope: "global" };
	return undefined;
}

/** A repo directory's base name reduced to what a bot dir / tmux window name may hold. */
export function repoSlug(repo: string): string {
	const slug = basename(resolve(repo))
		.replace(/[^a-zA-Z0-9_-]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return /^[a-zA-Z0-9]/.test(slug) ? slug : "repo";
}

/**
 * The tmux window name (and pi session name suffix, `pi-bot:<label>`) of a bot:
 * the bare `<name>` for a global bot, `<repo>-<name>` for a project bot. A project
 * bot lives in one repo's `.pi-bot`, so two same-named bots (another repo's, or the
 * global one) must not fight over one window. `NAME_RE`-safe, no `:` or `.` (both
 * are tmux target syntax).
 */
export function tmuxLabel(name: string, repo?: string): string {
	return repo === undefined ? name : `${repoSlug(repo)}-${name}`;
}

/** Case-insensitive keyword match against name + description + scope. */
export function botMatches(bot: BotMeta, keyword: string): boolean {
	const k = keyword.trim().toLowerCase();
	if (!k) return false;
	const hay = [bot.name, bot.description, ...bot.scope].join(" ").toLowerCase();
	return hay.includes(k);
}

/** Bots whose name/description/scope contain `keyword`. */
export function findBotsByKeyword(keyword: string, root: string = BOTS_ROOT): BotMeta[] {
	return listBots(root)
		.filter((e) => e.bot && botMatches(e.bot, keyword))
		.map((e) => e.bot as BotMeta);
}

/**
 * The bot directory that contains `cwd`, or undefined.
 * `<root>/<name>[/<more>]` → `<name>`; `<root>` itself or unrelated paths → undefined.
 */
export function botForCwd(cwd: string, root: string = BOTS_ROOT): string | undefined {
	const base = resolve(root);
	const abs = resolve(cwd);
	if (abs === base || !abs.startsWith(base + "/")) return undefined;
	const first = abs.slice(base.length + 1).split("/")[0];
	return NAME_RE.test(first) ? first : undefined;
}

/** `<root>/<name>` as a DIRECT child of `root` → `<name>`; nested / root / elsewhere → undefined. */
function botDirChild(cwd: string | null | undefined, root: string): string | undefined {
	// `resolve` reads an empty path as this process's own directory: no path, no bot.
	if (typeof cwd !== "string" || cwd.trim() === "") return undefined;
	const base = resolve(root);
	const abs = resolve(cwd);
	if (abs === base || !abs.startsWith(base + "/")) return undefined;
	const name = abs.slice(base.length + 1);
	if (name.includes("/")) return undefined; // nested inside the bot dir: not the bot's own directory
	return name;
}

/**
 * The telecom callsign a session started in a bot's own directory takes: a `pi`
 * started by hand in `<root>/<name>` is that bot, the same one the tmux launcher
 * names through `PI_TELECOM_CALLSIGN` (the launcher exports it; a human typing
 * `pi` there does not).
 *
 * Only the bot's OWN directory counts — `<root>/<name>`, a DIRECT child of the
 * bots root (or of a repo's `<repo>/.pi-bot`) — and only when the directory name
 * is a callsign exactly as pi-telecom spells one (`CALLSIGN_PATTERN`, lowercase,
 * at most 32 chars): a directory nested deeper, the root itself, a repo root,
 * `/tmp`, and a name like `Admin` or `a b` name no bot. A repo root is NOT a bot
 * dir: only an explicit `/pi-bot <name>` adopt names a callsign there.
 */
export function callsignForBotDir(cwd: string, root: string = BOTS_ROOT): string | undefined {
	// A project bot's own dir `<repo>/.pi-bot/<name>` names its bot the same way the
	// global `~/.pi/bots/<name>` does; the project root is tried first, like every
	// other lookup (a project bot shadows a same-named global one).
	const project = projectBotsForCwd(cwd);
	if (project) {
		const projectName = botDirChild(cwd, project.root);
		if (projectName) return telecomCallsign(projectName) === projectName ? projectName : undefined;
	}
	const name = botDirChild(cwd, root);
	return name !== undefined && telecomCallsign(name) === name ? name : undefined;
}

/** What pi-bot may do about the telecom callsign of the session it just adopted. */
export type CallsignNudge =
	| { action: "set"; callsign: string }
	| { action: "skip"; why: "child" | "no-bot-dir" | "env" | "chosen" | "already" };

export interface CallsignNudgeInput {
	/** the session's cwd */
	cwd?: string | null;
	/** bots root (tests pass a temp dir) */
	root?: string;
	/** `PI_TELECOM_CALLSIGN`: the launcher's knob, which stays the highest word */
	env?: string | null;
	/** the callsign pi-telecom remembers for THIS session (its `telecom-callsign` entry) */
	remembered?: { callsign: string; chosen: boolean } | null;
	/** this session is a subagent child (its pi header names a parent session) */
	child?: boolean;
}

/**
 * Should this session rename its telecom callsign to the bot's name?
 *
 * Everything that can only be answered at run time is left to pi-telecom: whether
 * the word is free is its own answer to `/telecom name <bot>` ("… is taken in
 * this project"), which refuses instead of stealing. Precedence, highest first:
 *
 *   - a subagent child is named after its parent (pi-telecom family), never after a bot;
 *   - only a bot's own directory names a bot (`callsignForBotDir`);
 *   - `PI_TELECOM_CALLSIGN` (the tmux launcher, a human, CI) wins, never overridden;
 *   - a word its human gave this session (`/telecom name` → `chosen`) is kept;
 *   - a session whose callsign already is the bot's name has nothing to do.
 */
export function planCallsignNudge(input: CallsignNudgeInput): CallsignNudge {
	if (input.child) return { action: "skip", why: "child" };
	const callsign = callsignForBotDir(input.cwd ?? "", input.root);
	if (!callsign) return { action: "skip", why: "no-bot-dir" };
	if ((input.env ?? "").trim() !== "") return { action: "skip", why: "env" };
	const remembered = input.remembered;
	if (remembered?.chosen) return { action: "skip", why: "chosen" };
	if (remembered?.callsign === callsign) return { action: "skip", why: "already" };
	return { action: "set", callsign };
}

/* ─── which bot does this session belong to ─────────────────────────────────── */

export interface BotIdentityProbe {
	/** session cwd (pi-bot auto-adopts on it, pi-telecom derives the callsign from it) */
	cwd?: string | null;
	/** this session's id, matched against the claims in `state.json` */
	sessionId?: string | null;
	/** this session's pi session name */
	sessionName?: string | null;
	/** env to read `PI_TELECOM_CALLSIGN` from (defaults to `process.env`) */
	env?: Record<string, string | undefined>;
	/** bots root (defaults to `<home>/.pi/bots`) — test seam */
	root?: string;
}

/**
 * Absolute path used when no home directory can be resolved: it can never
 * exist, so every probe fails closed instead of reading `.pi/bots` relative to
 * this process's cwd (which would match an unrelated `./.pi/bots` tree).
 */
const NO_HOME_BOTS_ROOT = join(sep, "nonexistent-pi-bots-home", ".pi", "bots");

function homeDirectory(): string {
	// process.env first: os.homedir() caches the passwd entry under some runtimes.
	const fromEnv = (process.env.HOME ?? "").trim() || (process.env.USERPROFILE ?? "").trim();
	if (fromEnv !== "") return fromEnv;
	try {
		return homedir().trim();
	} catch {
		return "";
	}
}

/** `~/.pi/bots`, resolved at call time so a changed HOME (tests) is honored. */
export function defaultBotsRoot(): string {
	const home = homeDirectory();
	// An empty or relative HOME would make the root relative to process.cwd().
	return home !== "" && isAbsolute(home) ? join(home, ".pi", "bots") : NO_HOME_BOTS_ROOT;
}

/** True when `<root>/<name>` is a declared bot: a safe name with a BOT.md. */
export function isBotDir(root: string, name: string): boolean {
	return NAME_RE.test(name) && existsSync(join(root, name, "BOT.md"));
}

function readClaimSessionId(root: string, name: string): string | undefined {
	try {
		const parsed = JSON.parse(readFileSync(join(root, name, "state.json"), "utf8"));
		const id = (parsed as { claim?: { sessionId?: unknown } } | null)?.claim?.sessionId;
		return typeof id === "string" && id.length > 0 ? id : undefined;
	} catch {
		return undefined;
	}
}

/**
 * The bot dir matching `name`: exact first, then case-insensitively — telecom
 * lowercases callsigns while a bot dir may keep its case (`Pi-Extension`).
 */
function matchBotDir(root: string, name: string): string | undefined {
	if (isBotDir(root, name)) return name;
	let names: string[];
	try {
		names = readdirSync(root).sort();
	} catch {
		return undefined;
	}
	const lower = name.toLowerCase();
	for (const candidate of names) {
		if (candidate.toLowerCase() === lower && isBotDir(root, candidate)) return candidate;
	}
	return undefined;
}

/** The bot named by `PI_TELECOM_CALLSIGN`, when that name is a declared bot. */
export function botNameFromEnv(
	env: Record<string, string | undefined> | undefined,
	root: string,
): string | undefined {
	const raw = env?.PI_TELECOM_CALLSIGN;
	if (typeof raw !== "string") return undefined;
	const value = raw.trim();
	if (value === "") return undefined;
	return matchBotDir(root, value);
}

/** The bot whose state.json claim names this session (the adoption record). */
export function botNameFromClaim(
	sessionId: string | null | undefined,
	root: string,
): string | undefined {
	const id = typeof sessionId === "string" ? sessionId.trim() : "";
	if (id === "") return undefined;
	let names: string[];
	try {
		// isBotDir (BOT.md present) like the other probes: a directory without a
		// BOT.md (e.g. a half-removed bot dir keeping only its state.json) is not a
		// bot and must not label the session with that name.
		names = readdirSync(root).filter((name) => isBotDir(root, name)).sort();
	} catch {
		return undefined;
	}
	for (const name of names) {
		if (readClaimSessionId(root, name) === id) return name;
	}
	return undefined;
}

/**
 * The bot whose directory contains `cwd` (`<root>/<name>[/...]`), else undefined.
 * Unlike `botForCwd` (which only spells the path) a BOT.md must be there.
 */
export function botNameFromCwd(cwd: string | null | undefined, root: string): string | undefined {
	if (typeof cwd !== "string" || cwd.trim() === "") return undefined;
	const base = resolve(root);
	const dir = resolve(cwd);
	if (dir === base || !dir.startsWith(base + sep)) return undefined;
	const name = dir.slice(base.length + 1).split(sep)[0] ?? "";
	return isBotDir(base, name) ? name : undefined;
}

/** The bot named by a `pi-bot:<name>` session name, when it is a declared bot. */
export function botNameFromSessionName(
	sessionName: string | null | undefined,
	root: string,
	repo?: string,
): string | undefined {
	if (typeof sessionName !== "string") return undefined;
	const value = sessionName.trim();
	if (!value.startsWith(BOT_SESSION_PREFIX)) return undefined;
	const rest = value.slice(BOT_SESSION_PREFIX.length);
	const direct = matchBotDir(root, rest);
	if (direct) return direct;
	if (repo === undefined) return undefined;
	// a project bot's session name is `pi-bot:<repo>-<name>` (see tmuxLabel)
	let names: string[];
	try {
		names = readdirSync(root).filter((name) => isBotDir(root, name)).sort();
	} catch {
		return undefined;
	}
	for (const name of names) {
		if (tmuxLabel(name, repo) === rest) return name;
	}
	return undefined;
}

/**
 * The bot this session belongs to, or undefined for a non-bot session.
 *
 * Nothing here asks pi: the identity is read from the same signals the rest of
 * pi-bot uses, strongest first:
 *
 *   1. `PI_TELECOM_CALLSIGN` env — the tmux launcher exports the bot name. Only
 *      counts when `<root>/<name>` is a declared bot: a bare callsign (an
 *      auto-picked NATO word, or an env leaked into a shell started from a bot
 *      window) is not a bot identity.
 *   2. the claim record — `<root>/<name>/state.json` with `claim.sessionId`
 *      equal to this session's id: written by `/pi-bot <name>` adoption in any
 *      cwd, and by the auto-adopt of a tmux-launched bot.
 *   3. cwd inside `<root>/<name>` (direct child or nested) — a `pi` started by
 *      hand in the bot dir is that bot; it auto-adopts and names the session's
 *      telecom callsign after the bot (`callsignForBotDir`).
 *   4. session name `pi-bot:<name>` — set by adopt and by the launcher's
 *      `--name pi-bot:<name>`. Only a fallback: pi-title overwrites the session
 *      name when it auto-titles.
 *
 * No signal -> undefined: a plain `pi` in a repo belongs to no bot and its
 * status segment is dropped from the line entirely.
 *
 * Both bots roots visible from the session's cwd take part: the repo's project
 * bots (`<repo>/.pi-bot`) FIRST, then the global `~/.pi/bots` — the same order
 * every other lookup uses, so a project bot shadows a same-named global one.
 */
export function resolveBotIdentity(probe: BotIdentityProbe = {}): BotIdentity | undefined {
	const globalRoot = probe.root ?? defaultBotsRoot();
	const roots = botRootsForCwd(probe.cwd, globalRoot);
	const env = probe.env ?? process.env;
	const here = (r: BotRoot, name: string): BotIdentity => ({
		name,
		dir: botDirFor(name, r.root),
		root: r.root,
		scope: r.scope,
		...(r.repo === undefined ? {} : { repo: r.repo }),
	});
	for (const r of roots) {
		const name = botNameFromEnv(env, r.root);
		if (name) return here(r, name);
	}
	for (const r of roots) {
		const name = botNameFromClaim(probe.sessionId, r.root);
		if (name) return here(r, name);
	}
	for (const r of roots) {
		const name = botNameFromCwd(probe.cwd, r.root);
		if (name) return here(r, name);
	}
	for (const r of roots) {
		const name = botNameFromSessionName(probe.sessionName, r.root, r.repo);
		if (name) return here(r, name);
	}
	return undefined;
}

/** The bot this session belongs to, or undefined for a non-bot session. */
export function resolveBotName(probe: BotIdentityProbe = {}): string | undefined {
	return resolveBotIdentity(probe)?.name;
}
