/**
 * pi-worktree-restrain — keep `git worktree add` inside the repo, under <root>/.worktrees/.
 *
 * Two layers:
 *  1. Soft: a promptGuidelines bullet telling the agent the convention.
 *  2. Hard: a tool_call hook that rewrites bash commands containing
 *     `git worktree add <path>` when <path> escapes the repo root, moving the
 *     worktree to <root>/.worktrees/<name> and ensuring `.worktrees/` is
 *     gitignored. Non-rewritable forms are blocked with an instructive reason
 *     so the model retries with a proper path.
 *
 * Notes:
 *  - Only `add` is intercepted; remove/list/prune pass through untouched.
 *  - Commands with `cd`/`pushd`/`git -C` are blocked instead of rewritten
 *    (we cannot reliably know their effective cwd).
 *  - `--detach` worktrees under .worktrees/ stay visible to `git status`
 *    unless ignored — hence the automatic .gitignore step.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

const WORKTREES_DIR = ".worktrees";
const IGNORE_LINE = `${WORKTREES_DIR}/`;

const RULE =
	`Git worktrees: never create worktrees outside the repository (no sibling dirs, no /tmp). ` +
	`Always create them under <repo-root>/${WORKTREES_DIR}/<name> and make sure "${IGNORE_LINE}" ` +
	`is listed in the repo's .gitignore before creating one.`;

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
				// keep separators as their own tokens (&&, ||, ;, |, &)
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
	// Ask git first — this covers global excludes and .git/info/exclude too.
	// check-ignore exits 0 when ignored: gitOut returns "" on success, null on exit 1.
	const ignored = await gitOut(pi, root, ["check-ignore", "-q", `${WORKTREES_DIR}/probe`]);
	if (ignored !== null) return;
	const gi = join(root, ".gitignore");
	const local = existsSync(gi) ? readFileSync(gi, "utf8") : "";
	const lines = local.split("\n").map((l) => l.trim());
	if (lines.some((l) => l === IGNORE_LINE || l === WORKTREES_DIR || l === `/${IGNORE_LINE}` || l === `/${WORKTREES_DIR}`)) {
		return;
	}
	const suffix = local.length === 0 || local.endsWith("\n") ? "" : "\n";
	appendFileSync(gi, `${suffix}${IGNORE_LINE}\n`);
}

export default function worktreeDir(pi: ExtensionAPI) {
	// Soft layer: persistent guideline in the system prompt.
	pi.on("before_agent_start", (event) => {
		const g = event.systemPromptOptions?.promptGuidelines;
		if (g && !g.some((x) => x.includes(WORKTREES_DIR))) g.push(RULE);
	});

	// Hard layer: rewrite/block bash commands before execution.
	pi.on("tool_call", async (event, ctx) => {
		if (event.toolName !== "bash") return;
		const input = event.input as { command?: string };
		const cmd = input.command;
		if (!cmd || !/git[\s\S]*worktree[\s\S]*add/.test(cmd)) return;

		const tokens = tokenize(cmd);
		if (!tokens) return; // unbalanced quotes — let bash report the error

		// Refuse to guess cwd when the command changes directory itself.
		if (tokens.some((t) => t === "cd" || t === "pushd") || /git\s+(-C|--git-dir|--work-tree)\b/.test(cmd)) {
			return {
				block: true,
				reason:
					`pi-worktree-restrain: cannot verify worktree location in a command that changes directory. ` +
					`Run \`git worktree add ${WORKTREES_DIR}/<name> ...\` directly from the repo root instead.`,
			};
		}

		// Locate every `git ... worktree add` segment.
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
			if (abs === root || abs.startsWith(root + "/")) continue; // already inside repo
			const name = basename(abs).replace(/[^\w.-]+/g, "-") || "wt";
			const target = join(root, WORKTREES_DIR, name);
			tokens[h.pathIdx] = target;
			changed = true;
			notes.push(`${raw} -> ${target}`);
		}
		if (!changed) return;

		await ensureIgnored(pi, root);
		input.command = tokens.map((t) => (SEPARATORS.has(t) ? t : quoteArg(t))).join(" ");
		ctx.ui.notify(`pi-worktree-restrain: relocated worktree (${notes.join("; ")}); ensured ${IGNORE_LINE} in .gitignore`, "info");
	});
}
