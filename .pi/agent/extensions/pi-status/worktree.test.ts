import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import {
	buildWorktreeInfo,
	clearWorktreeCache,
	detectWorktree,
	parseProjectName,
	parseWorktreeName,
} from "./worktree.ts";

const hasGit = spawnSync("git", ["--version"], { encoding: "utf8" }).status === 0;

function git(args: string[], cwd: string): { status: number | null; stdout: string } {
	const result = spawnSync("git", args, {
		cwd,
		encoding: "utf8",
		stdio: ["ignore", "pipe", "pipe"],
		timeout: 10_000,
		env: {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_SYSTEM: "/dev/null",
			GIT_TERMINAL_PROMPT: "0",
		},
	});
	return { status: result.status, stdout: result.stdout ?? "" };
}

function runGit(args: string[], cwd: string): string {
	const result = git(args, cwd);
	if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}`);
	return result.stdout.trim();
}

function commitAll(repo: string, message: string): void {
	runGit(
		[
			"-c",
			"user.email=test@example.com",
			"-c",
			"user.name=Test",
			"-c",
			"commit.gpgsign=false",
			"commit",
			"-q",
			"--allow-empty",
			"-m",
			message,
		],
		repo,
	);
}

function currentBranch(repo: string): string {
	return runGit(["rev-parse", "--abbrev-ref", "HEAD"], repo);
}

function withTmp(prefix: string, fn: (dir: string) => void): void {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	try {
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
		clearWorktreeCache();
	}
}

test("parseWorktreeName derives the workmux handle or basename", () => {
	const cases: Array<[string, string]> = [
		["/repo/foo__worktrees/feature-auth", "feature-auth"],
		["/repo/foo__worktrees/feature-auth/", "feature-auth"],
		["/Users/dev/pi__worktrees/fix-bug-123", "fix-bug-123"],
		["/repo/foo__worktrees/my feature", "my feature"],
		["/repo", "repo"],
		["/repo/", "repo"],
		["/repo/src/main", "main"],
		["/repo/__worktrees/handle", "handle"],
		["/repo/foo__worktrees", "foo__worktrees"],
		["/repo/not__worktrees-x/h", "h"],
		["/a/foo__worktrees/h1/foo__worktrees/h2", "h1"],
		["repo/foo__worktrees/h", "h"],
		["/", ""],
		["", ""],
	];
	for (const [input, expected] of cases) {
		assert.equal(parseWorktreeName(input), expected, `parseWorktreeName(${JSON.stringify(input)})`);
	}
});

test("parseProjectName derives workmux project or basename", () => {
	const cases: Array<[string, string]> = [
		// Empty / separator-only
		["", ""],
		["/", "/"],
		["///", "/"],
		["//repo//", "repo"],
		// Workmux layout
		["/repo/foo__worktrees/feature-auth", "foo"],
		["/repo/foo__worktrees/feature-auth/", "foo"],
		["/repo/foo__worktrees", "foo"],
		["/repo/foo__worktrees/", "foo"],
		["/Users/dev/pi__worktrees/fix-bug-123", "pi"],
		["/repo/foo__worktrees/my feature", "foo"],
		["/repo/foo__worktrees/feature-auth/src/main", "foo"],
		["/a/foo__worktrees/h1/foo__worktrees/h2", "foo"],
		["repo/foo__worktrees/h", "foo"],
		["/repo/foo__worktrees-x/h", "h"],
		["/repo/__worktrees/handle", "handle"],
		["/repo/__worktrees", "__worktrees"],
		["/repo/foo__worktrees__worktrees/h", "foo__worktrees"],
		// Plain roots
		["/repo", "repo"],
		["/repo/", "repo"],
		["repo", "repo"],
		["/repo/my project", "my project"],
		["/home/sang/.pi/agent/extensions/pi-status", "pi-status"],
		["/repo/src/main", "main"],
		["/repo/src/main/", "main"],
		["/does/not/exist", "exist"],
	];
	for (const [input, expected] of cases) {
		assert.equal(parseProjectName(input), expected, `parseProjectName(${JSON.stringify(input)})`);
	}
});

test("parseProjectName is pure and deterministic for nonexistent paths", () => {
	const input = "/does/not/exist/foo__worktrees/h";
	const first = parseProjectName(input);
	assert.equal(first, "foo");
	assert.equal(parseProjectName(input), first);
	// does not depend on or populate the worktree cache
	clearWorktreeCache();
	assert.equal(parseProjectName(input), first);
	assert.equal(detectWorktree("/does/not/exist"), undefined);
	clearWorktreeCache();
});

test("buildWorktreeInfo is pure and normalizes dirs and branch", () => {
	const plain = buildWorktreeInfo({ root: "/repo" });
	assert.deepEqual(plain, { root: "/repo", name: "repo", linked: false });
	assert.equal("branch" in plain, false);

	const named = buildWorktreeInfo({ root: "/repo/foo__worktrees/feature-auth" });
	assert.deepEqual(named, {
		root: "/repo/foo__worktrees/feature-auth",
		name: "feature-auth",
		linked: false,
	});

	const withBranch = buildWorktreeInfo({
		root: "/repo/foo__worktrees/feature-auth",
		branch: "feature-auth",
	});
	assert.equal(withBranch.branch, "feature-auth");
	assert.equal(withBranch.linked, false);

	// identical dirs → not linked
	assert.equal(
		buildWorktreeInfo({ root: "/repo", gitDir: "/repo/.git", commonDir: "/repo/.git" }).linked,
		false,
	);
	// trailing slash normalizes
	assert.equal(
		buildWorktreeInfo({ root: "/repo", gitDir: "/repo/.git/", commonDir: "/repo/.git" }).linked,
		false,
	);
	// differing dirs → linked
	assert.equal(
		buildWorktreeInfo({
			root: "/repo/.git/worktrees/h",
			gitDir: "/repo/.git/worktrees/h",
			commonDir: "/repo/.git",
		}).linked,
		true,
	);
	// relative dirs resolved against root
	assert.equal(
		buildWorktreeInfo({ root: "/repo", gitDir: ".git", commonDir: "/repo/.git" }).linked,
		false,
	);
	assert.equal(buildWorktreeInfo({ root: "/repo", gitDir: ".git", commonDir: "./.git" }).linked, false);
	assert.equal(
		buildWorktreeInfo({
			root: "/repo",
			gitDir: ".git",
			commonDir: "/repo/.git/worktrees/h",
		}).linked,
		true,
	);
	// only one dir → not linked
	assert.equal(buildWorktreeInfo({ root: "/repo", gitDir: "/repo/.git" }).linked, false);
	assert.equal(buildWorktreeInfo({ root: "/repo", commonDir: "/repo/.git" }).linked, false);
	// blank dirs treated as absent
	assert.equal(
		buildWorktreeInfo({ root: "/repo", gitDir: "", commonDir: "/repo/.git" }).linked,
		false,
	);
	assert.equal(
		buildWorktreeInfo({ root: "/repo", gitDir: "   ", commonDir: "/repo/.git" }).linked,
		false,
	);
	assert.equal(
		buildWorktreeInfo({ root: "/repo", gitDir: "/repo/.git", commonDir: "" }).linked,
		false,
	);

	// branch normalization and absence
	assert.equal(buildWorktreeInfo({ root: "/repo", branch: "main" }).branch, "main");
	assert.equal(buildWorktreeInfo({ root: "/repo", branch: " feature " }).branch, "feature");
	for (const branch of [undefined, "", "   "]) {
		const info = buildWorktreeInfo({ root: "/repo", branch });
		assert.equal("branch" in info, false);
		assert.equal(JSON.parse(JSON.stringify(info)).branch, undefined);
	}

	// root passed through verbatim
	const verbatim = buildWorktreeInfo({ root: "/repo/foo__worktrees/feature-auth/" });
	assert.equal(verbatim.root, "/repo/foo__worktrees/feature-auth/");
	assert.equal(verbatim.name, "feature-auth");
});

test("detectWorktree returns undefined for non-repo and missing directories", { skip: hasGit ? false : "git not available" }, () => {
	withTmp("pi-status-wt-nonrepo-", (dir) => {
		clearWorktreeCache();
		assert.equal(detectWorktree(dir), undefined);
		assert.equal(detectWorktree(join(dir, "missing")), undefined);
	});
});

test("detectWorktree detects repo root, branch, and subdirectories", { skip: hasGit ? false : "git not available" }, () => {
	withTmp("pi-status-wt-repo-", (dir) => {
		clearWorktreeCache();
		const repo = join(dir, "repo");
		mkdirSync(repo, { recursive: true });
		runGit(["init", "-q"], repo);
		commitAll(repo, "init");

		const info = detectWorktree(repo);
		assert.deepEqual(info, {
			root: realpathSync(repo),
			name: basename(repo),
			branch: currentBranch(repo),
			linked: false,
		});

		const sub = join(repo, "a", "b");
		mkdirSync(sub, { recursive: true });
		assert.deepEqual(detectWorktree(sub), info);
	});
});

test("detectWorktree detects empty repos without a branch", { skip: hasGit ? false : "git not available" }, () => {
	withTmp("pi-status-wt-empty-", (dir) => {
		clearWorktreeCache();
		const repo = join(dir, "empty");
		mkdirSync(repo, { recursive: true });
		runGit(["init", "-q"], repo);

		const info = detectWorktree(repo);
		assert.ok(info);
		assert.equal(info.root, realpathSync(repo));
		assert.equal(info.name, basename(repo));
		assert.equal(info.linked, false);
		assert.equal("branch" in info, false);
	});
});

test("detectWorktree detects linked worktrees and nested subdirectories", { skip: hasGit ? false : "git not available" }, () => {
	withTmp("pi-status-wt-linked-", (dir) => {
		clearWorktreeCache();
		const repo = join(dir, "repo");
		mkdirSync(repo, { recursive: true });
		runGit(["init", "-q"], repo);
		commitAll(repo, "init");

		const parents = join(dir, "foo__worktrees");
		mkdirSync(parents, { recursive: true });
		const wt = join(parents, "feature-auth");
		runGit(["worktree", "add", "-q", "-b", "feature-auth", wt], repo);

		const info = detectWorktree(wt);
		assert.ok(info);
		assert.equal(info.root, realpathSync(wt));
		assert.equal(info.name, "feature-auth");
		assert.equal(info.branch, "feature-auth");
		assert.equal(info.linked, true);

		const sub = join(wt, "src");
		mkdirSync(sub, { recursive: true });
		assert.deepEqual(detectWorktree(sub), info);
	});
});

test("detectWorktree reports short sha on detached HEAD", { skip: hasGit ? false : "git not available" }, () => {
	withTmp("pi-status-wt-detached-", (dir) => {
		clearWorktreeCache();
		const repo = join(dir, "repo");
		mkdirSync(repo, { recursive: true });
		runGit(["init", "-q"], repo);
		commitAll(repo, "init");

		runGit(["checkout", "-q", "--detach", "HEAD"], repo);
		const sha = runGit(["rev-parse", "--short", "HEAD"], repo);
		const info = detectWorktree(repo);
		assert.ok(info);
		assert.match(info.branch ?? "", /^[0-9a-f]{4,}$/);
		assert.equal(info.branch, sha);
	});
});

test("detectWorktree caches per cwd and clearWorktreeCache resets it", { skip: hasGit ? false : "git not available" }, () => {
	withTmp("pi-status-wt-cache-", (dir) => {
		clearWorktreeCache();
		const repo = join(dir, "repo");
		mkdirSync(repo, { recursive: true });
		runGit(["init", "-q"], repo);
		commitAll(repo, "init");

		const repoWithSlash = `${repo}/`;
		const first = detectWorktree(repo);
		assert.equal(first?.branch, currentBranch(repo));
		assert.equal(detectWorktree(repoWithSlash), first);

		runGit(["checkout", "-q", "-b", "second"], repo);
		assert.equal(detectWorktree(repo)?.branch, first?.branch);

		clearWorktreeCache();
		assert.equal(detectWorktree(repo)?.branch, "second");
		clearWorktreeCache();
		assert.equal(detectWorktree(repo)?.branch, "second");
	});
});
