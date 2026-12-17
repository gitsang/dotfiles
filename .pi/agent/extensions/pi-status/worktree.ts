// Read-only git probe that describes the git worktree containing a directory.
// All git invocations are short-lived, non-interactive, and cached per cwd so
// the sidebar can poll cheaply.

import { spawnSync } from "node:child_process";
import { basename, isAbsolute, join, resolve } from "node:path";
import type { WorktreeInfo } from "./store.ts";

const GIT_TIMEOUT_MS = 1500;
const WORKTREES_SEGMENT = "__worktrees";

const cache = new Map<string, WorktreeInfo | undefined>();

type GitResult = { status: number | null; stdout: string };

/**
 * Derive a display name from a worktree root path.
 * `<repo>__worktrees/<handle>` → `<handle>`; anything else → `basename(root)`.
 */
export function parseWorktreeName(root: string): string {
	if (!root) return "";
	const segments = root.split("/").filter((segment) => segment.length > 0);
	for (let i = 0; i < segments.length; i++) {
		if (segments[i].endsWith(WORKTREES_SEGMENT) && i + 1 < segments.length) {
			return segments[i + 1];
		}
	}
	return basename(root);
}

/**
 * Derive a project name from a worktree root or working directory.
 * `<name>__worktrees` segment → `<name>`; `/` → `/`; otherwise `basename(root)`.
 */
export function parseProjectName(root: string): string {
	if (!root) return "";
	const segments = root.split("/").filter((segment) => segment.length > 0);
	for (const segment of segments) {
		if (segment.endsWith(WORKTREES_SEGMENT) && segment.length > WORKTREES_SEGMENT.length) {
			return segment.slice(0, -WORKTREES_SEGMENT.length);
		}
	}
	const name = basename(root);
	return name.length > 0 ? name : "/";
}

function trimOrUndefined(value: string | undefined): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function resolveDir(dir: string | undefined, root: string): string | undefined {
	if (dir === undefined) return undefined;
	return resolve(isAbsolute(dir) ? dir : join(root, dir));
}

/**
 * Assemble a `WorktreeInfo` from raw git output. Pure: no fs, no spawning.
 * `root` is passed through verbatim (no normalization or trailing-slash
 * stripping); relative `gitDir`/`commonDir` are resolved against `root`.
 */
export function buildWorktreeInfo(input: {
	root: string;
	branch?: string;
	gitDir?: string;
	commonDir?: string;
}): WorktreeInfo {
	const root = input.root;
	const branch = trimOrUndefined(input.branch);
	const gitDirRaw = trimOrUndefined(input.gitDir);
	const commonDirRaw = trimOrUndefined(input.commonDir);
	const gitDir = resolveDir(gitDirRaw, root);
	const commonDir = resolveDir(commonDirRaw, root);
	const linked = gitDir !== undefined && commonDir !== undefined && gitDir !== commonDir;
	return {
		root,
		name: parseWorktreeName(root),
		...(branch === undefined ? {} : { branch }),
		linked,
	};
}

function git(args: string[], cwd: string): GitResult {
	const result = spawnSync("git", ["-C", cwd, ...args], {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		timeout: GIT_TIMEOUT_MS,
	});
	return { status: result.status, stdout: result.stdout ?? "" };
}

// Note: git's stdout is trimmed, so a path ending in whitespace would be
// truncated. Accepted limitation for a sidebar display probe.
function gitLine(args: string[], cwd: string): string | undefined {
	const result = git(args, cwd);
	if (result.status !== 0) return undefined;
	const trimmed = result.stdout.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function gitLines(args: string[], cwd: string): string[] {
	const result = git(args, cwd);
	if (result.status !== 0) return [];
	return result.stdout
		.trim()
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

function detectWorktreeUncached(cwd: string): WorktreeInfo | undefined {
	const root = gitLine(["rev-parse", "--show-toplevel"], cwd);
	if (root === undefined) return undefined;

	let branch: string | undefined;
	const abbrev = gitLine(["rev-parse", "--abbrev-ref", "HEAD"], root);
	if (abbrev !== undefined && abbrev !== "HEAD") {
		branch = abbrev;
	} else {
		branch = gitLine(["rev-parse", "--short", "HEAD"], root);
	}

	let lines = gitLines(
		["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
		root,
	);
	if (lines.length < 2) {
		lines = gitLines(["rev-parse", "--git-dir", "--git-common-dir"], root);
	}
	const gitDir = lines[0];
	const commonDir = lines[1];
	return buildWorktreeInfo({ root, branch, gitDir, commonDir });
}

/**
 * Detect the git worktree containing `cwd`. Results (including `undefined` for
 * non-repo directories) are cached per resolved `cwd`; callers must not mutate
 * the returned object.
 */
export function detectWorktree(cwd: string): WorktreeInfo | undefined {
	if (!cwd) return undefined;
	const key = resolve(cwd);
	if (cache.has(key)) return cache.get(key);
	const info = detectWorktreeUncached(key);
	cache.set(key, info);
	return info;
}

export function clearWorktreeCache(): void {
	cache.clear();
}
