/**
 * pi-bot/bots.ts — scan and parse bot declarations under ~/.pi/bots/<name>/BOT.md.
 *
 * Conventions:
 *   ~/.pi/bots/<name>/BOT.md     YAML-ish frontmatter (--- delimited) + body = instructions
 *   ~/.pi/bots/<name>/MEMORY.md  the bot's own memory (re-read fresh every turn)
 *   ~/.pi/bots/<name>/state.json claim state (see claim.ts)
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
import { join, resolve } from "node:path";

/** Bot dir names flow into tmux session names and shell command strings: keep them safe. */
export const NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;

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
export function loadBot(name: string, root: string = BOTS_ROOT): BotEntry | undefined {
	if (!NAME_RE.test(name)) return undefined;
	const dir = botDirFor(name, root);
	const file = join(dir, "BOT.md");
	if (!existsSync(file)) return undefined;
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch (err) {
		return { name, dir, error: `BOT.md unreadable: ${(err as Error).message}` };
	}
	const fm = parseFrontmatter(raw);
	return {
		name, // canonical identity = directory name
		dir,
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
export function listBots(root: string = BOTS_ROOT): BotEntry[] {
	let entries: Array<{ name: string; isDirectory: boolean }>;
	try {
		entries = readdirSync(root, { withFileTypes: true }).map((d) => ({ name: d.name, isDirectory: d.isDirectory() }));
	} catch {
		return [];
	}
	return entries
		.filter((d) => d.isDirectory && NAME_RE.test(d.name))
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((d) => loadBot(d.name, root))
		.filter((e): e is BotEntry => e !== undefined);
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
