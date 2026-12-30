import assert from "node:assert/strict";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	closeSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import {
	canonicalDir,
	ensureProject,
	findCheckout,
	isWithin,
	matchProjectForCwd,
	normalizeRemoteUrl,
	readProjects,
	readProjectsFile,
	readRepoRemote,
	resolveColumns,
	resolveProjectForCwd,
	unregisterProject,
	writeProjectsFile,
} from "./projects.ts";
import { defaultColumns, type KanbanProject } from "./model.ts";
import { projectsLockPath, projectsFilePath, resolveKanbanDir } from "./io.ts";

const tempDirs: string[] = [];

function makeDir(prefix = "pi-kanban-projects-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

after(() => {
	for (const dir of tempDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort
		}
	}
});

function fakeGitRepo(dir: string, remote?: string): void {
	mkdirSync(join(dir, ".git"), { recursive: true });
	if (remote !== undefined) {
		writeFileSync(
			join(dir, ".git", "config"),
			[
				"[core]",
				"\trepositoryformatversion = 0",
				'[remote "origin"]',
				`\turl = ${remote}`,
				"\tfetch = +refs/heads/*:refs/remotes/origin/*",
				"",
			].join("\n"),
		);
	}
}

function fakeWorktree(worktreeDir: string, mainRepo: string, name = "wt"): void {
	const gitDir = join(mainRepo, ".git", "worktrees", name);
	mkdirSync(gitDir, { recursive: true });
	writeFileSync(join(gitDir, "commondir"), "../..\n");
	mkdirSync(worktreeDir, { recursive: true });
	writeFileSync(join(worktreeDir, ".git"), `gitdir: ${gitDir}\n`);
}

function project(id: string, overrides: Partial<KanbanProject> = {}): KanbanProject {
	return {
		id,
		name: id,
		repos: [],
		paths: [],
		columns: defaultColumns(),
		labels: [],
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

test("normalizeRemoteUrl folds every spelling of one repository together", () => {
	const cases: Array<[string, string]> = [
		["git@github.com:Owner/Repo.git", "github.com/owner/repo"],
		["git@github.com:Owner/Repo", "github.com/owner/repo"],
		["https://github.com/owner/repo.git", "github.com/owner/repo"],
		["https://user:token@github.com/owner/repo.git", "github.com/owner/repo"],
		["http://github.com/owner/repo/", "github.com/owner/repo"],
		["ssh://git@github.com:22/owner/repo.git", "github.com/owner/repo"],
		["ssh://git@github.com/owner/repo", "github.com/owner/repo"],
		["git://github.com/owner/repo.git", "github.com/owner/repo"],
		["  HTTPS://GitHub.com/Owner/Repo.GIT  ", "github.com/owner/repo"],
		["/srv/git/repo.git", "srv/git/repo"],
	];
	for (const [input, expected] of cases) {
		assert.equal(normalizeRemoteUrl(input), expected, input);
	}
	assert.equal(normalizeRemoteUrl("   "), "");
});

test("isWithin and canonicalDir compare real paths, not spellings", () => {
	const root = makeDir();
	const nested = join(root, "a", "b");
	mkdirSync(nested, { recursive: true });
	assert.equal(isWithin(nested, root), true);
	assert.equal(isWithin(root, root), true);
	assert.equal(isWithin(root, nested), false);
	assert.equal(isWithin(`${root}bc`, root), false);
	assert.equal(isWithin("/a/bc", "/a/b"), false);
	assert.equal(canonicalDir(join(root, "a", "..", "a", "b")), canonicalDir(nested));
	// a path that does not exist yet keeps its normalised form
	assert.equal(canonicalDir(join(root, "missing", "file")), join(canonicalDir(root), "missing", "file"));
});

test("findCheckout walks up to the git root and resolves the repository of a worktree", () => {
	const root = makeDir();
	const repo = join(root, "repo");
	const deep = join(repo, "src", "lib");
	mkdirSync(deep, { recursive: true });
	fakeGitRepo(repo);
	assert.deepEqual(findCheckout(deep), {
		checkout: canonicalDir(repo),
		repo: canonicalDir(join(repo, ".git")),
	});
	assert.equal(findCheckout(root), null, "outside git there is no checkout");

	const worktree = join(root, "repo-wt");
	fakeWorktree(worktree, repo, "feature");
	const checkout = findCheckout(join(worktree));
	assert.ok(checkout);
	assert.equal(checkout?.checkout, canonicalDir(worktree));
	assert.equal(checkout?.repo, canonicalDir(join(repo, ".git")), "a worktree shares its repo's common dir");
});

test("readRepoRemote parses origin, falls back to the first remote and reads worktrees", () => {
	const root = makeDir();
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });
	writeFileSync(
		join(repo, ".gitconfig.tmp"),
		"",
	);
	rmSync(join(repo, ".gitconfig.tmp"), { force: true });
	fakeGitRepo(repo, "git@github.com:Owner/Repo.git");
	assert.equal(readRepoRemote(repo), "git@github.com:Owner/Repo.git");

	const noOrigin = join(root, "no-origin");
	mkdirSync(join(noOrigin, ".git"), { recursive: true });
	writeFileSync(
		join(noOrigin, ".git", "config"),
		['[remote "upstream"]', "\turl = https://example.com/team/app.git", ""].join("\n"),
	);
	assert.equal(readRepoRemote(noOrigin), "https://example.com/team/app.git");

	const worktree = join(root, "repo-wt");
	fakeWorktree(worktree, repo, "wt2");
	assert.equal(readRepoRemote(worktree), "git@github.com:Owner/Repo.git", "worktree reads the common config");
	assert.equal(readRepoRemote(root), undefined, "no .git, no remote");
});

test("resolveColumns: declared columns, else the five defaults", () => {
	assert.deepEqual(resolveColumns(undefined), defaultColumns());
	assert.deepEqual(resolveColumns(project("x", { columns: [] })), defaultColumns());
	assert.deepEqual(resolveColumns(project("x", { columns: [{ id: "" } as never] })), defaultColumns());
	const custom = resolveColumns(
		project("x", {
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipped", name: "Shipped", canonical: "done", done: true },
				{ id: "blocked", name: "Blocked", canonical: "blocked", done: false },
			],
		}),
	);
	assert.deepEqual(
		custom.map((column) => [column.id, column.canonical, column.done]),
		[
			["backlog", "todo", false],
			["shipped", "done", true],
			["blocked", "blocked", false],
		],
	);
});

test("matchProjectForCwd: longest registered path prefix wins", () => {
	const root = makeDir();
	const broad = join(root, "work");
	const narrow = join(root, "work", "pi");
	const deep = join(narrow, "extensions", "pi-panel");
	mkdirSync(deep, { recursive: true });
	const projects = [
		project("broad", { paths: [canonicalDir(broad)] }),
		project("narrow", { paths: [canonicalDir(narrow)] }),
	];
	const match = matchProjectForCwd(deep, projects);
	assert.equal(match?.project.id, "narrow");
	assert.equal(match?.via, "path");
	assert.equal(match?.matched, canonicalDir(narrow));

	// order in the registry does not matter: the longer prefix wins either way
	assert.equal(matchProjectForCwd(deep, [...projects].reverse())?.project.id, "narrow");

	// a sibling whose name merely starts with the same prefix is not inside it
	const sibling = join(root, "work", "pi-other");
	mkdirSync(sibling, { recursive: true });
	assert.equal(matchProjectForCwd(sibling, [projects[1]])?.project.id, undefined);
	assert.equal(matchProjectForCwd(sibling, projects)?.project.id, "broad");

	// no registry entry at all
	assert.equal(matchProjectForCwd(deep, []), undefined);
	assert.equal(matchProjectForCwd(root, projects), undefined);
});

test("matchProjectForCwd resolves a symlinked cwd to the registered real path", () => {
	const root = makeDir();
	const real = join(root, "real");
	const link = join(root, "link");
	mkdirSync(join(real, "sub"), { recursive: true });
	symlinkSync(real, link);
	const projects = [project("real", { paths: [canonicalDir(real)] })];
	const match = matchProjectForCwd(join(link, "sub"), projects);
	assert.equal(match?.project.id, "real");
	assert.equal(match?.via, "path");
});

test("matchProjectForCwd falls back to repos[].path, including linked worktrees", () => {
	const root = makeDir();
	const repo = join(root, "repo");
	const worktree = join(root, "repo-feature");
	mkdirSync(join(repo, "src"), { recursive: true });
	fakeGitRepo(repo);
	fakeWorktree(worktree, repo, "feature");
	const projects = [project("repo-proj", { repos: [{ path: canonicalDir(repo) }] })];

	const inMain = matchProjectForCwd(join(repo, "src"), projects);
	assert.equal(inMain?.project.id, "repo-proj");
	assert.equal(inMain?.via, "repo-path");

	const inWorktree = matchProjectForCwd(join(worktree), projects);
	assert.equal(inWorktree?.project.id, "repo-proj", "a worktree belongs to its repository");
	assert.equal(inWorktree?.via, "repo-path");

	const outside = join(root, "elsewhere");
	mkdirSync(outside, { recursive: true });
	assert.equal(matchProjectForCwd(outside, projects), undefined);
});

test("matchProjectForCwd falls back to a normalised remote url", () => {
	const root = makeDir();
	const repo = join(root, "checkout");
	mkdirSync(repo, { recursive: true });
	fakeGitRepo(repo, "git@github.com:Owner/Repo.git");
	const projects = [
		project("scp", { repos: [{ remote: "https://github.com/owner/repo" }] }),
		project("ssh", { repos: [{ remote: "ssh://git@github.com:22/owner/repo.git" }] }),
	];
	// the real config gives the same answer as an injected runner
	const real = matchProjectForCwd(repo, [projects[0]]);
	assert.equal(real?.project.id, "scp");
	assert.equal(real?.via, "remote");
	assert.equal(real?.matched, "github.com/owner/repo");

	const injected = matchProjectForCwd(repo, [projects[1]], {
		readRemote: () => "git@github.com:owner/repo",
	});
	assert.equal(injected?.project.id, "ssh");
	assert.equal(injected?.via, "remote");

	// a different repository does not match
	const other = matchProjectForCwd(repo, [project("nope", { repos: [{ remote: "github.com/other/thing" }] })], {
		readRemote: () => "git@github.com:owner/repo",
	});
	assert.equal(other, undefined);

	// no remote at all → no match
	assert.equal(
		matchProjectForCwd(repo, [projects[0]], { readRemote: () => undefined }),
		undefined,
	);
});

test("resolveProjectForCwd reads the registry by default and accepts an injected one", () => {
	const root = makeDir();
	const workspace = join(root, "workspace");
	const nested = join(workspace, "app");
	mkdirSync(nested, { recursive: true });
	const store = join(root, "kanban");
	const registered = ensureProject({ name: "Workspace", paths: [workspace] }, store);
	assert.equal(registered.ok, true);

	const fromDisk = resolveProjectForCwd(nested, { dir: store });
	assert.equal(fromDisk?.id, "workspace");
	assert.equal(resolveProjectForCwd(root, { dir: store }), undefined);

	const injected = [project("injected", { paths: [canonicalDir(nested)] })];
	assert.equal(resolveProjectForCwd(nested, { projects: injected })?.id, "injected");
});

test("ensureProject registers once, then merges without churn", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const workspace = join(root, "workspace");
	mkdirSync(workspace, { recursive: true });

	const first = ensureProject(
		{
			name: "Pi Panel",
			paths: [workspace],
			repos: ["https://github.com/owner/repo.git", { remote: "https://github.com/owner/repo" }],
			labels: ["bug", "bug", "feat"],
			now: 1000,
		},
		store,
	);
	assert.equal(first.ok, true);
	assert.ok(first.ok);
	assert.equal(first.created, true);
	assert.equal(first.project.id, "pi-panel");
	assert.equal(first.project.name, "Pi Panel");
	assert.deepEqual(first.project.paths, [canonicalDir(workspace)]);
	// both spellings normalise to one remote, so the two entries collapse into one
	assert.deepEqual(first.project.repos, [{ remote: "https://github.com/owner/repo" }]);
	assert.deepEqual(first.project.labels, ["bug", "feat"]);
	assert.deepEqual(first.project.columns, defaultColumns());
	assert.equal(first.project.createdAt, 1000);

	// the registry file is a v1 projects.json with the project inside
	assert.equal(existsSync(projectsFilePath(store)), true);
	const raw = JSON.parse(readFileSync(projectsFilePath(store), "utf8"));
	assert.equal(raw.v, 1);
	assert.equal(raw.projects.length, 1);
	assert.equal(raw.projects[0].id, "pi-panel");

	// same call again: no write, no timestamp churn, created false
	const before = readFileSync(projectsFilePath(store), "utf8");
	const again = ensureProject({ name: "Pi Panel", paths: [workspace], now: 2000 }, store);
	assert.equal(again.ok, true);
	assert.ok(again.ok);
	assert.equal(again.created, false);
	assert.equal(again.project.updatedAt, 1000);
	assert.equal(readFileSync(projectsFilePath(store), "utf8"), before);

	// a new path/label/column merges in and bumps updatedAt
	const extra = join(root, "workspace-2");
	mkdirSync(extra, { recursive: true });
	const merged = ensureProject(
		{
			name: "Pi Panel",
			paths: [workspace, extra],
			labels: ["ui"],
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipped", name: "Shipped", canonical: "done", done: true },
			],
			now: 3000,
		},
		store,
	);
	assert.equal(merged.ok, true);
	assert.ok(merged.ok);
	assert.equal(merged.created, false);
	assert.deepEqual(merged.project.paths, [canonicalDir(workspace), canonicalDir(extra)]);
	assert.deepEqual(merged.project.labels, ["bug", "feat", "ui"]);
	assert.deepEqual(
		merged.project.columns.map((column) => column.id),
		["backlog", "shipped"],
	);
	assert.equal(merged.project.updatedAt, 3000);
	assert.equal(readProjects(store).length, 1);

	// an id hint picks the existing project by id, and a known path still finds it
	const byHint = ensureProject({ id: "pi-panel", description: "the panel", now: 4000 }, store);
	assert.ok(byHint.ok);
	assert.equal(byHint.ok === true && byHint.project.id, "pi-panel");
	const byPath = ensureProject({ id: "other-name", paths: [extra], now: 5000 }, store);
	assert.ok(byPath.ok);
	assert.equal(byPath.ok === true && byPath.project.id, "pi-panel", "the path matched the registered project");
});

test("ensureProject gives colliding names distinct slugs", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const a = join(root, "a");
	const b = join(root, "b");
	mkdirSync(a, { recursive: true });
	mkdirSync(b, { recursive: true });
	const first = ensureProject({ name: "Demo", paths: [a] }, store);
	const second = ensureProject({ name: "Demo", paths: [b] }, store);
	assert.ok(first.ok && second.ok);
	assert.equal(first.ok === true && first.project.id, "demo");
	assert.equal(second.ok === true && second.project.id, "demo-2");
	assert.equal(second.ok === true && second.created, true);
	assert.equal(readProjects(store).length, 2);
});

test("ensureProject derives an id from the hint, the name, or the first path", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const dir = join(root, "My Cool App");
	mkdirSync(dir, { recursive: true });

	const fromHint = ensureProject({ id: "Custom ID", name: "Whatever", paths: [] }, store);
	assert.equal(fromHint.ok === true && fromHint.project.id, "custom-id");
	const fromPath = ensureProject({ paths: [dir] }, store);
	assert.equal(fromPath.ok === true && fromPath.project.id, "my-cool-app");
	const fromNothing = ensureProject({}, store);
	assert.equal(fromNothing.ok === true && fromNothing.project.id, "project");
});

test("readProjects tolerates a corrupt registry and unregisterProject removes an entry", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	mkdirSync(store, { recursive: true });
	writeFileSync(projectsFilePath(store), "{ definitely not json");
	assert.deepEqual(readProjects(store), []);
	assert.deepEqual(readProjectsFile(store), { v: 1, projects: [] });

	const ensured = ensureProject({ name: "Recovered", paths: [root] }, store);
	assert.equal(ensured.ok, true);
	assert.equal(readProjects(store).length, 1);

	const removed = unregisterProject("recovered", store);
	assert.equal(removed.ok, true);
	assert.deepEqual(removed.ok === true && removed.removed, true);
	assert.deepEqual(readProjects(store), []);
	const again = unregisterProject("recovered", store);
	assert.deepEqual(again.ok === true && again.removed, false);
});

test("writeProjectsFile normalises whatever it is given", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	writeProjectsFile(store, {
		v: 1,
		projects: [
			project("demo", { paths: ["/x"], extra: "dropped" } as Partial<KanbanProject>),
		],
	});
	const onDisk = JSON.parse(readFileSync(projectsFilePath(store), "utf8"));
	assert.equal(onDisk.v, 1);
	assert.deepEqual(onDisk.projects[0].paths, ["/x"]);
	assert.equal("extra" in onDisk.projects[0], false);
	assert.deepEqual(readProjects(store).map((entry) => entry.id), ["demo"]);
});

test("ensureProject reports a structured lock failure instead of throwing", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	mkdirSync(store, { recursive: true });
	const fd = openSync(projectsLockPath(store), "wx", 0o600);
	writeSync(fd, "999999\n");
	closeSync(fd);
	const blocked = ensureProject({ name: "Blocked", paths: [root] }, store);
	assert.equal(blocked.ok, false);
	assert.equal(blocked.ok === false && blocked.error.code, "lock");
	assert.equal(existsSync(projectsFilePath(store)), false);
	rmSync(projectsLockPath(store), { force: true });
	assert.equal(ensureProject({ name: "Blocked", paths: [root] }, store).ok, true);
});

test("resolveKanbanDir is the registry default when no dir is passed", () => {
	const root = makeDir();
	const saved = process.env.PI_KANBAN_DIR;
	process.env.PI_KANBAN_DIR = root;
	try {
		assert.equal(resolveKanbanDir(), root);
		const ensured = ensureProject({ name: "Env Root", paths: [root] });
		assert.equal(ensured.ok, true);
		assert.equal(existsSync(join(root, "projects.json")), true);
	} finally {
		if (saved === undefined) delete process.env.PI_KANBAN_DIR;
		else process.env.PI_KANBAN_DIR = saved;
	}
});
