/**
 * pi-orchestrate — make the main agent a dispatcher.
 *
 *   /orchestrate            show the current mode
 *   /orchestrate on         delegate by default (prompt injection only)
 *   /orchestrate off        back to normal
 *   /orchestrate swarm      same rules, much wider fan-out (see config.json → swarm)
 *
 * What it does
 *  1. Mode state lives in memory only: EVERY session starts in `off` and has to be turned on
 *     by hand (no persistence, on purpose).
 *  2. `before_agent_start` writes the directive into `event.systemPromptOptions.sections.orchestrate`
 *     (and deletes it when off). Pi diffs sections and patches only the changed one, so switching
 *     costs one small system-message patch instead of a full prompt-cache miss. Sections render
 *     after `<cwd>`, which is where @tintinweb/pi-subagents truncates the inherited prompt — so a
 *     subagent never inherits these rules. Nothing is injected into a subagent session.
 *  3. It also absorbs pi-worktree-restrain's job: the `.worktrees/` path rule as a
 *     `promptGuidelines` bullet (always on, mode-independent) plus the `tool_call` hook that
 *     relocates a `git worktree add <path>` escaping the repo into `<root>/.worktrees/<name>` and
 *     makes sure `.worktrees/` is gitignored. Set `"worktreeRestrain": false` to turn it off, or
 *     delete this block if you keep the separate pi-worktree-restrain extension (the guideline is
 *     deduped by `.worktrees`, the hook is idempotent).
 *  4. Footer status: `⚙ orchestrate:on` / `:swarm` while a mode is active.
 *
 * Config: <ext-dir>/config.json (see config.example.json). Everything has a default, so a missing
 * or partial config file is fine.
 */

import {
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	buildOrchestrateSection,
	describeMode,
	WORKTREES_DIR,
	WORKTREE_RESTRAIN_RULE,
	type OrchestrateMode,
	type PromptOptions,
} from "./prompts.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));
const STATUS_KEY = "orchestrate";

interface Config extends PromptOptions {
	/** absorb pi-worktree-restrain: `.worktrees/` guideline + `git worktree add` relocation */
	worktreeRestrain: boolean;
	/** footer status line (`⚙ orchestrate:on|swarm`) */
	statusBar: boolean;
}

const DEFAULT_CONFIG: Config = {
	worktreeRestrain: true,
	statusBar: true,
	allowTrivialSelfWork: true,
	swarm: { inFlight: 6, inFlightMax: 8, totalMax: 24 },
};

interface LoadResult {
	config: Config;
	warnings: string[];
}

const isPosInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/** Read + validate `<ext-dir>/config.json`, collecting warnings for malformed fields. */
function loadConfig(): LoadResult {
	const warnings: string[] = [];
	const config: Config = {
		...DEFAULT_CONFIG,
		swarm: { ...DEFAULT_CONFIG.swarm },
	};
	const warn = (msg: string) => warnings.push(msg);

	let raw: Record<string, unknown> = {};
	const path = join(EXT_DIR, "config.json");
	if (existsSync(path)) {
		try {
			const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				raw = parsed as Record<string, unknown>;
			} else {
				warn("config.json is not a JSON object — using defaults");
			}
		} catch (err) {
			warn(`config.json could not be parsed (${(err as Error).message}) — using defaults`);
		}
	}

	if (raw.worktreeRestrain !== undefined) {
		if (typeof raw.worktreeRestrain === "boolean") config.worktreeRestrain = raw.worktreeRestrain;
		else warn("worktreeRestrain must be a boolean — keeping default");
	}
	if (raw.statusBar !== undefined) {
		if (typeof raw.statusBar === "boolean") config.statusBar = raw.statusBar;
		else warn("statusBar must be a boolean — keeping default");
	}
	if (raw.allowTrivialSelfWork !== undefined) {
		if (typeof raw.allowTrivialSelfWork === "boolean") config.allowTrivialSelfWork = raw.allowTrivialSelfWork;
		else warn("allowTrivialSelfWork must be a boolean — keeping default");
	}
	if (raw.swarm !== undefined) {
		if (raw.swarm && typeof raw.swarm === "object" && !Array.isArray(raw.swarm)) {
			const s = raw.swarm as Record<string, unknown>;
			for (const key of ["inFlight", "inFlightMax", "totalMax"] as const) {
				if (s[key] === undefined) continue;
				if (isPosInt(s[key])) config.swarm[key] = s[key] as number;
				else warn(`swarm.${key} must be a positive integer — keeping default`);
			}
			if (config.swarm.inFlightMax < config.swarm.inFlight) {
				warn("swarm.inFlightMax < swarm.inFlight — clamping inFlightMax up");
				config.swarm.inFlightMax = config.swarm.inFlight;
			}
			if (config.swarm.totalMax < config.swarm.inFlightMax) {
				warn("swarm.totalMax < swarm.inFlightMax — clamping totalMax up");
				config.swarm.totalMax = config.swarm.inFlightMax;
			}
		} else {
			warn("swarm must be an object — keeping default");
		}
	}

	return { config, warnings };
}

/**
 * True inside a subagent session (which must do the work, not dispatch).
 *  - `PI_SUBAGENT_CHILD=1` is set by subprocess-based runtimes (nicobailon/pi-subagents, pi-telecom).
 *  - @tintinweb/pi-subagents children are IN-PROCESS: they bind extensions with an empty UI context
 *    and a session whose header carries `parentSession`. Interactive `/fork` is `tui`, so it is not
 *    mistaken for a child.
 */
function isSubagentSession(ctx: ExtensionContext): boolean {
	if (process.env.PI_SUBAGENT_CHILD === "1") return true;
	try {
		if (ctx.mode === "print" && !ctx.hasUI) {
			const header = ctx.sessionManager.getHeader?.() as { parentSession?: string } | undefined;
			if (header?.parentSession) return true;
		}
	} catch {
		// fall through: treat as top-level
	}
	return false;
}

/* ------------------------------------------------------------------ *
 * worktree restrain (absorbed from pi-worktree-restrain)
 * ------------------------------------------------------------------ */

/** Tokenize a command line, honoring single/double quotes. Returns null if unbalanced. */
function tokenize(cmd: string): string[] | null {
	const tokens: string[] = [];
	let cur = "";
	let quote: '"' | "'" | null = null;
	let has = false;
	for (let i = 0; i < cmd.length; i++) {
		const c = cmd[i];
		if (quote) {
			if (c === quote) quote = null;
			else if (quote === '"' && c === "\\" && i + 1 < cmd.length) cur += cmd[++i];
			else cur += c;
			continue;
		}
		if (c === '"' || c === "'") {
			quote = c;
			has = true;
		} else if (c === "\\" && i + 1 < cmd.length) {
			cur += cmd[++i];
			has = true;
		} else if (/\s/.test(c) || c === ";" || c === "|" || c === "&") {
			if (has || cur) tokens.push(cur);
			if (c !== " " && c !== "\t" && c !== "\n") {
				if ((c === "&" || c === "|") && cmd[i + 1] === c) {
					tokens.push(c + c);
					i++;
				} else tokens.push(c);
			}
			cur = "";
			has = false;
		} else {
			cur += c;
			has = true;
		}
	}
	if (quote) return null;
	if (has || cur) tokens.push(cur);
	return tokens;
}

const SEPARATORS = new Set([";", "|", "||", "&", "&&"]);
const ADD_FLAGS_WITH_VALUE = new Set(["-b", "-B", "--orphan", "--reason", "--lock", "-d"]);

function quoteArg(s: string): string {
	return /[\s"'\\$`;&|<>()]/.test(s) ? `'${s.replace(/'/g, `'\\''`)}'` : s;
}

async function gitOut(pi: ExtensionAPI, cwd: string, args: string[]): Promise<string | null> {
	try {
		const r = await pi.exec("git", args, { cwd, timeout: 5000 });
		return r.code === 0 && !r.killed ? r.stdout.trim() : null;
	} catch {
		return null;
	}
}

async function ensureIgnored(pi: ExtensionAPI, root: string): Promise<void> {
	const ignored = await gitOut(pi, root, ["check-ignore", "-q", `${WORKTREES_DIR}/probe`]);
	if (ignored !== null) return;
	const gi = join(root, ".gitignore");
	const local = existsSync(gi) ? readFileSync(gi, "utf8") : "";
	const lines = local.split("\n").map((l) => l.trim());
	const ignoreLine = `${WORKTREES_DIR}/`;
	if (
		lines.some(
			(l) => l === ignoreLine || l === WORKTREES_DIR || l === `/${ignoreLine}` || l === `/${WORKTREES_DIR}`,
		)
	) {
		return;
	}
	const suffix = local.length === 0 || local.endsWith("\n") ? "" : "\n";
	appendFileSync(gi, `${suffix}${ignoreLine}\n`);
}

/* ------------------------------------------------------------------ */

export default function orchestrate(pi: ExtensionAPI) {
	let mode: OrchestrateMode = "off";
	let loaded: LoadResult = { config: DEFAULT_CONFIG, warnings: [] };
	const cfg = () => loaded.config;

	const notify = (ctx: ExtensionContext, msg: string, level: "info" | "warning" | "error" = "info") => {
		if (ctx.hasUI) ctx.ui.notify(msg, level);
	};

	const publishStatus = (ctx: ExtensionContext) => {
		try {
			if (!cfg().statusBar || mode === "off") {
				ctx.ui.setStatus(STATUS_KEY, undefined);
				return;
			}
			const text = mode === "swarm" ? "⚙ orchestrate:swarm" : "⚙ orchestrate:on";
			const color = mode === "swarm" ? "accent" : "warning";
			let rendered = text;
			try {
				if (ctx.ui.theme?.fg) rendered = ctx.ui.theme.fg(color, text);
			} catch {
				// plain text is fine
			}
			ctx.ui.setStatus(STATUS_KEY, rendered);
		} catch {
			// status is best-effort (print/json modes have no footer)
		}
	};

	const refreshConfig = (ctx: ExtensionContext) => {
		loaded = loadConfig();
		if (loaded.warnings.length > 0) {
			notify(
				ctx,
				`pi-orchestrate: ${loaded.warnings.length} config warning(s) — /orchestrate status shows them`,
				"warning",
			);
		}
	};

	// Every session starts OFF — the mode is never persisted.
	pi.on("session_start", (_event, ctx) => {
		mode = "off";
		refreshConfig(ctx);
		publishStatus(ctx);
	});

	// Inject the directive (top-level sessions only) + the worktree path rule (always).
	pi.on("before_agent_start", (event, ctx) => {
		const spo = event.systemPromptOptions;
		if (!spo) return;

		if (cfg().worktreeRestrain) {
			const g = spo.promptGuidelines;
			if (Array.isArray(g) && !g.some((x) => x.includes(WORKTREES_DIR))) g.push(WORKTREE_RESTRAIN_RULE);
		}

		const sections = spo.sections;
		if (!sections) return;
		if (mode !== "off" && !isSubagentSession(ctx)) {
			sections.orchestrate = buildOrchestrateSection(mode, {
				allowTrivialSelfWork: cfg().allowTrivialSelfWork,
				swarm: cfg().swarm,
			});
		} else if ("orchestrate" in sections) {
			delete sections.orchestrate;
		}
	});

	// Relocate `git worktree add <path>` that would land outside the repo.
	pi.on("tool_call", async (event, ctx) => {
		if (!cfg().worktreeRestrain) return;
		if (event.toolName !== "bash") return;
		const input = event.input as { command?: string };
		const cmd = input.command;
		if (!cmd || !/git[\s\S]*worktree[\s\S]*add/.test(cmd)) return;

		const tokens = tokenize(cmd);
		if (!tokens) return; // unbalanced quotes — let bash report the error

		if (tokens.some((t) => t === "cd" || t === "pushd") || /git\s+(-C|--git-dir|--work-tree)\b/.test(cmd)) {
			return {
				block: true,
				reason:
					`pi-orchestrate: cannot verify worktree location in a command that changes directory. ` +
					`Run \`git worktree add ${WORKTREES_DIR}/<name> ...\` directly from the repo root instead.`,
			};
		}

		type Hit = { start: number; end: number; pathIdx: number };
		const hits: Hit[] = [];
		for (let i = 0; i < tokens.length - 2; i++) {
			if (basename(tokens[i]) !== "git") continue;
			let j = i + 1;
			while (j < tokens.length && tokens[j].startsWith("-")) j += tokens[j] === "-c" ? 2 : 1;
			if (tokens[j] !== "worktree") continue;
			let k = j + 1;
			while (k < tokens.length && tokens[k].startsWith("-")) k++;
			if (tokens[k] !== "add") continue;
			let p = k + 1;
			let seenPath = false;
			while (p < tokens.length && !SEPARATORS.has(tokens[p])) {
				const t = tokens[p];
				if (t.startsWith("-")) {
					p += ADD_FLAGS_WITH_VALUE.has(t) && !t.includes("=") ? 2 : 1;
					continue;
				}
				if (!seenPath) {
					seenPath = true;
					hits.push({ start: i, end: p, pathIdx: p });
					break;
				}
				p++;
			}
			i = k;
		}
		if (hits.length === 0) return;

		const root = await gitOut(pi, ctx.cwd, ["rev-parse", "--show-toplevel"]);
		if (!root) return; // not a git repo — git itself will complain

		let changed = false;
		const notes: string[] = [];
		for (const h of hits) {
			const raw = tokens[h.pathIdx];
			const abs = resolve(ctx.cwd, raw);
			if (abs === root || abs.startsWith(root + "/")) continue; // already inside the repo
			const name = basename(abs).replace(/[^\w.-]+/g, "-") || "wt";
			const target = join(root, WORKTREES_DIR, name);
			tokens[h.pathIdx] = target;
			changed = true;
			notes.push(`${raw} -> ${target}`);
		}
		if (!changed) return;

		// Best-effort: a read-only or missing .gitignore must never fail the tool call.
		try {
			await ensureIgnored(pi, root);
		} catch (err) {
			notify(ctx, `pi-orchestrate: could not update .gitignore (${(err as Error).message})`, "warning");
		}
		input.command = tokens.map((t) => (SEPARATORS.has(t) ? t : quoteArg(t))).join(" ");
		notify(
			ctx,
			`pi-orchestrate: relocated worktree (${notes.join("; ")}); ensured ${WORKTREES_DIR}/ in .gitignore`,
		);
	});

	const statusText = (): string => {
		const lines: string[] = [];
		lines.push(`orchestrate: ${mode}`);
		lines.push(`  ${describeMode(mode, { allowTrivialSelfWork: cfg().allowTrivialSelfWork, swarm: cfg().swarm })}`);
		lines.push("  (each session starts off; nothing is persisted)");
		lines.push(
			`  worktreeRestrain: ${cfg().worktreeRestrain ? "on" : "off"} · statusBar: ${cfg().statusBar ? "on" : "off"} · allowTrivialSelfWork: ${cfg().allowTrivialSelfWork ? "on" : "off"}`,
		);
		lines.push(`  swarm: inFlight ${cfg().swarm.inFlight} … ${cfg().swarm.inFlightMax}, totalMax ${cfg().swarm.totalMax}`);
		if (loaded.warnings.length > 0) {
			lines.push("", "config warnings:");
			for (const w of loaded.warnings) lines.push(`  - ${w}`);
		}
		return lines.join("\n");
	};

	const setMode = (ctx: ExtensionContext, next: OrchestrateMode) => {
		mode = next;
		publishStatus(ctx);
		if (next === "off") {
			notify(ctx, "orchestrate: off");
			return;
		}
		const swarm = cfg().swarm;
		const blurb =
			next === "swarm"
				? `orchestrate: swarm — in-flight ${swarm.inFlight}-${swarm.inFlightMax}, max ${swarm.totalMax} agents per task; parallel writers use isolation: "worktree"`
				: `orchestrate: on — delegate by default; parallel writers use isolation: "worktree"${
						cfg().allowTrivialSelfWork ? "; genuinely trivial steps may be done directly" : ""
					}`;
		notify(ctx, `${blurb}\nTakes effect from your next message.`);
	};

	pi.registerCommand("orchestrate", {
		description: 'Orchestrate mode (dispatcher prompt): /orchestrate [on|off|swarm] — no arg = status',
		getArgumentCompletions: (prefix: string): AutocompleteItem[] | null => {
			const items: AutocompleteItem[] = ["on", "off", "swarm", "status"].map((v) => ({ value: v, label: v }));
			const filtered = items.filter((i) => i.value.startsWith(prefix));
			return filtered.length > 0 ? filtered : null;
		},
		handler: async (args, ctx) => {
			const arg = args.trim().toLowerCase();

			if (arg === "" || arg === "status") {
				notify(ctx, statusText(), "info");
				return;
			}
			if (arg === "on" || arg === "swarm" || arg === "off") {
				setMode(ctx, arg);
				return;
			}
			notify(
				ctx,
				`orchestrate: unknown argument "${args.trim()}". Usage: /orchestrate [on|off|swarm] (no arg = status)`,
				"warning",
			);
		},
	});
}
