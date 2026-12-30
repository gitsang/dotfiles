/**
 * kanban/projects — the global project registry (`projects.json`) and the rules
 * that decide which project a working directory belongs to.
 *
 * The registry lives in the kanban root and is the ONLY place a project is
 * declared; a project's own `<cwd>/.pi/pi-panel.json` merely HINTS an id/name
 * (see config.ts). Every write takes `projects.lock`, re-reads the file, merges
 * and swaps it atomically, so concurrent `ensureProject` calls can not lose a
 * registration.
 *
 * Ownership (`resolveProjectForCwd`), first match wins:
 *   1. a registered `paths[]` entry that is the cwd or an ancestor of it —
 *      the LONGEST matching prefix wins;
 *   2. a registered `repos[].path` that is the cwd's git checkout, or another
 *      checkout of the same repository (a linked worktree shares its git
 *      common dir, the way pi-telecom's `findRepo`/`sameRepo` decide it);
 *   3. a registered `repos[].remote` equal to the cwd repository's remote
 *      after normalisation (`git@host:a/b.git`, `https://user@host/a/b` and
 *      `ssh://host:22/a/b` all read `host/a/b`).
 * Nothing matches → `undefined`; the caller decides whether to auto-register.
 */
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from "node:path";
import {
	KanbanLockError,
	projectsFilePath,
	readJsonFile,
	withProjectsLock,
	writeJsonAtomic,
	resolveKanbanDir,
} from "./io.ts";
import {
	defaultColumns,
	emptyProjectsFile,
	errorMessage,
	fail,
	normalizeColumns,
	normalizeProjectsFile,
	normalizeRepoRefs,
	nonEmptyString,
	ok,
	slugifyProjectId,
	type ColumnDef,
	type KanbanProject,
	type ProjectsFile,
	type RepoRef,
	type StoreResult,
} from "./model.ts";

// ---------------------------------------------------------------------------
// Paths and repositories
// ---------------------------------------------------------------------------

function realExisting(path: string): string {
	return process.platform === "win32" || process.platform === "darwin"
		? realpathSync.native(path)
		: realpathSync(path);
}

/** Absolute + symlink-resolved path; a missing path keeps its normalised form. */
export function canonicalDir(input: string): string {
	const absolute = resolve(input);
	try {
		return realExisting(absolute);
	} catch {
		return normalize(absolute);
	}
}

/** True when `path` is `root` or sits underneath it (segment-wise, `/a/bc` is not in `/a/b`). */
export function isWithin(path: string, root: string): boolean {
	const rel = relative(root, path);
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export interface Checkout {
	/** nearest ancestor holding a `.git` entry (dir or worktree pointer file) */
	checkout: string;
	/** git common dir: the repository the checkout belongs to */
	repo: string;
}

/** The git directory of a checkout, or null outside git. */
function gitDirOf(root: string): string | null {
	const dotGit = join(root, ".git");
	try {
		if (!statSync(dotGit).isFile()) return dotGit;
		const pointer = readFileSync(dotGit, "utf8").match(/^gitdir:\s*(.+)\s*$/m)?.[1]?.trim();
		return pointer ? resolve(root, pointer) : null;
	} catch {
		return null;
	}
}

/** The repository directory: the common dir a worktree shares with its main checkout. */
function gitCommonDir(checkout: string): string | null {
	const gitDir = gitDirOf(checkout);
	if (!gitDir) return null;
	try {
		const common = readFileSync(join(gitDir, "commondir"), "utf8").trim();
		if (common.length > 0) return canonicalDir(resolve(gitDir, common));
	} catch {
		// a main checkout has no commondir file
	}
	return canonicalDir(gitDir);
}

/** The checkout a working directory is in, or null outside git. */
export function findCheckout(cwd: string): Checkout | null {
	const start = canonicalDir(cwd);
	let dir = start;
	for (;;) {
		if (existsSync(join(dir, ".git"))) {
			const repo = gitCommonDir(dir) ?? dir;
			return { checkout: dir, repo };
		}
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

/**
 * Canonical spelling of a remote url: scheme/credentials/default port/scp form
 * and a trailing `.git` are all folded away, so every spelling of one repository
 * compares equal.
 */
export function normalizeRemoteUrl(input: string): string {
	const trimmed = input.trim();
	if (trimmed.length === 0) return "";
	let value = trimmed.replace(/\\/g, "/");
	const scheme = /^([a-z][a-z0-9+.-]*):\/\/(.*)$/i.exec(value);
	if (scheme) {
		const rest = scheme[2];
		const slash = rest.indexOf("/");
		let authority = slash === -1 ? rest : rest.slice(0, slash);
		const path = slash === -1 ? "" : rest.slice(slash);
		authority = authority.replace(/^[^@]*@/, "");
		authority = authority.replace(/:(22|80|443|9418)$/, "");
		value = `${authority}${path}`;
	} else {
		const scp = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(value);
		if (scp) value = `${scp[1]}/${scp[2]}`;
	}
	value = value.toLowerCase().replace(/\/+$/, "");
	value = value.replace(/\.git$/, "");
	value = value.replace(/\/+$/, "");
	return value.replace(/^\/+/, "");
}

/** The url of `origin` (else the first remote) read out of a checkout's git config. */
export function readRepoRemote(repoRoot: string): string | undefined {
	const checkout = findCheckout(repoRoot)?.checkout ?? canonicalDir(repoRoot);
	const repoDir = gitCommonDir(checkout);
	if (!repoDir) return undefined;
	let config: string;
	try {
		config = readFileSync(join(repoDir, "config"), "utf8");
	} catch {
		return undefined;
	}
	let remote: string | null = null;
	let origin: string | undefined;
	let first: string | undefined;
	for (const rawLine of config.split("\n")) {
		const line = rawLine.trim();
		const section = /^\[(.+)\]$/.exec(line);
		if (section) {
			const match = /^remote\s+"(.+)"$/.exec(section[1].trim());
			remote = match ? match[1] : null;
			continue;
		}
		if (remote === null) continue;
		const url = /^url\s*=\s*(.+)$/.exec(line);
		if (!url) continue;
		const value = url[1].trim();
		if (value.length === 0) continue;
		if (remote === "origin") origin ??= value;
		else first ??= value;
	}
	return origin ?? first;
}

// ---------------------------------------------------------------------------
// The registry file
// ---------------------------------------------------------------------------

export function readProjectsFile(root?: string): ProjectsFile {
	const dir = resolveKanbanDir(root);
	const file = readJsonFile<unknown>(projectsFilePath(dir));
	if (!file.ok) return emptyProjectsFile();
	return normalizeProjectsFile(file.value);
}

export function readProjects(root?: string): KanbanProject[] {
	return readProjectsFile(root).projects;
}

/** Write the registry (normalised); callers hold `withProjectsLock(root, …)`. */
export function writeProjectsFile(root: string, file: ProjectsFile): void {
	const normalized = normalizeProjectsFile({ v: file.v, projects: file.projects });
	writeJsonAtomic(projectsFilePath(resolveKanbanDir(root)), {
		v: normalized.v,
		projects: normalized.projects,
	});
}

export function findProject(root: string | undefined, projectId: string): KanbanProject | undefined {
	return readProjects(root).find((project) => project.id === projectId);
}

/** Declared columns of a project, falling back to the five defaults. */
export function resolveColumns(project?: KanbanProject | null): ColumnDef[] {
	const columns = normalizeColumns(project?.columns);
	return columns.length > 0 ? columns : defaultColumns();
}

// ---------------------------------------------------------------------------
// cwd → project
// ---------------------------------------------------------------------------

export interface ProjectMatch {
	project: KanbanProject;
	/** how the project was matched */
	via: "path" | "repo-path" | "remote";
	/** the registered value that matched (canonical path or normalised remote) */
	matched: string;
	/** comparison depth: the length of the matched path / remote */
	depth: number;
}

export interface ProjectMatchOptions {
	/** override how a checkout's remote is read (tests inject a fixed url) */
	readRemote?: (repoRoot: string) => string | undefined;
	/** override path canonicalisation (tests use a plain resolve) */
	canonicalize?: (path: string) => string;
}

/** Which registered project a cwd belongs to, and why — `undefined` when none does. */
export function matchProjectForCwd(
	cwd: string,
	projects: readonly KanbanProject[],
	opts: ProjectMatchOptions = {},
): ProjectMatch | undefined {
	const canon = opts.canonicalize ?? canonicalDir;
	const cwdPath = canon(cwd);

	// 1. registered directory, longest prefix wins
	let pathMatch: ProjectMatch | undefined;
	for (const project of projects) {
		for (const raw of project.paths) {
			const registered = canon(raw);
			if (registered.length === 0 || !isWithin(cwdPath, registered)) continue;
			if (!pathMatch || registered.length > pathMatch.depth) {
				pathMatch = { project, via: "path", matched: registered, depth: registered.length };
			}
		}
	}
	if (pathMatch) return pathMatch;

	const checkout = findCheckout(cwdPath);
	if (!checkout) return undefined;

	// 2. registered repo path: this checkout, or another checkout of the same repo
	for (const project of projects) {
		for (const repo of project.repos) {
			if (!repo.path) continue;
			const registered = canon(repo.path);
			if (registered.length === 0) continue;
			if (registered === checkout.checkout) {
				return { project, via: "repo-path", matched: registered, depth: registered.length };
			}
			const registeredCheckout = findCheckout(registered);
			if (registeredCheckout && registeredCheckout.repo === checkout.repo) {
				return { project, via: "repo-path", matched: registered, depth: registered.length };
			}
		}
	}

	// 3. remote url, normalised
	const readRemote = opts.readRemote ?? readRepoRemote;
	const rawRemote = readRemote(checkout.checkout);
	const remote = rawRemote ? normalizeRemoteUrl(rawRemote) : "";
	if (remote.length === 0) return undefined;
	for (const project of projects) {
		for (const repo of project.repos) {
			if (!repo.remote) continue;
			if (normalizeRemoteUrl(repo.remote) === remote) {
				return { project, via: "remote", matched: remote, depth: remote.length };
			}
		}
	}
	return undefined;
}

export interface ResolveProjectOptions extends ProjectMatchOptions {
	/** kanban root to read the registry from (default `resolveKanbanDir()`) */
	dir?: string;
	/** use this registry instead of reading `projects.json` */
	projects?: readonly KanbanProject[];
}

/** The project a working directory belongs to, or `undefined` when none matches. */
export function resolveProjectForCwd(
	cwd: string,
	opts: ResolveProjectOptions = {},
): KanbanProject | undefined {
	const projects = opts.projects ?? readProjects(opts.dir);
	return matchProjectForCwd(cwd, projects, opts)?.project;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export interface EnsureProjectInput {
	/** explicit id (slugged if needed); otherwise derived from the name/path */
	id?: string;
	name?: string;
	description?: string;
	/** absolute directories the project owns (canonicalised on write) */
	paths?: readonly string[];
	repos?: readonly (RepoRef | string)[];
	columns?: readonly ColumnDef[];
	labels?: readonly string[];
	/** clock override for tests */
	now?: number;
}

function repoKey(repo: RepoRef): string | null {
	if (repo.remote) {
		const normalized = normalizeRemoteUrl(repo.remote);
		if (normalized.length > 0) return `remote:${normalized}`;
	}
	if (repo.path) return `path:${canonicalDir(repo.path)}`;
	return null;
}

/** Canonical paths, de-duplicated, in insertion order. */
function canonicalPaths(paths: readonly string[] | undefined): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of paths ?? []) {
		const value = nonEmptyString(raw);
		if (!value) continue;
		const canonical = canonicalDir(value);
		if (seen.has(canonical)) continue;
		seen.add(canonical);
		out.push(canonical);
	}
	return out;
}

/** Repo refs with canonical paths, merged and de-duplicated by remote/path. */
function mergeRepos(...lists: readonly RepoRef[][]): RepoRef[] {
	const out: RepoRef[] = [];
	const index = new Map<string, number>();
	for (const list of lists) {
		for (const raw of list) {
			const repo: RepoRef = {};
			const remote = nonEmptyString(raw.remote);
			if (remote) repo.remote = remote;
			const path = nonEmptyString(raw.path);
			if (path) repo.path = canonicalDir(path);
			const branch = nonEmptyString(raw.branch);
			if (branch) repo.branch = branch;
			if (!repo.remote && !repo.path) continue;
			const key = repoKey(repo);
			if (key === null) continue;
			const at = index.get(key);
			if (at === undefined) {
				index.set(key, out.length);
				out.push(repo);
				continue;
			}
			out[at] = { ...out[at], ...repo };
		}
	}
	return out;
}

function unionStrings(...lists: readonly (readonly string[])[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const list of lists) {
		for (const value of list) {
			if (seen.has(value)) continue;
			seen.add(value);
			out.push(value);
		}
	}
	return out;
}

function uniqueProjectId(base: string, projects: readonly KanbanProject[]): string {
	const taken = new Set(projects.map((project) => project.id));
	if (!taken.has(base)) return base;
	for (let suffix = 2; suffix < 1000; suffix += 1) {
		const trimmed = base.slice(0, Math.max(1, 48 - String(suffix).length - 1)).replace(/-+$/g, "");
		const candidate = `${trimmed}-${suffix}`;
		if (!taken.has(candidate)) return candidate;
	}
	return `${base.slice(0, 40)}-${Date.now().toString(36)}`;
}

/**
 * Idempotently register a project: an existing entry (matched by id, then by
 * path/repo) is merged and written only when something actually changed;
 * otherwise a new entry is created with a unique slug id. Runs under the
 * projects lock.
 */
export function ensureProject(
	input: EnsureProjectInput,
	dir?: string,
): StoreResult<{ project: KanbanProject; created: boolean }> {
	const root = resolveKanbanDir(dir);
	const now =
		typeof input.now === "number" && Number.isFinite(input.now) ? Math.trunc(input.now) : Date.now();
	const name = nonEmptyString(input.name);
	const description = typeof input.description === "string" ? input.description.trim() : undefined;
	const rawId = nonEmptyString(input.id);
	// only an EXPLICIT id claims an existing project; a name-derived slug is just a proposal
	const explicitId = rawId ? slugifyProjectId(rawId) : undefined;
	const hintId = explicitId ?? (name ? slugifyProjectId(name) : undefined);
	const paths = canonicalPaths(input.paths);
	const repos = mergeRepos(normalizeRepoRefs(input.repos));
	const columns = normalizeColumns(input.columns);
	const labels = unionStrings(input.labels ?? []);

	try {
		return withProjectsLock(root, () => {
			const file = readProjectsFile(root);
			let existing = explicitId
				? file.projects.find((project) => project.id === explicitId)
				: undefined;

			if (!existing) {
				for (const path of paths) {
					const match = matchProjectForCwd(path, file.projects);
					if (match) {
						existing = match.project;
						break;
					}
				}
			}
			if (!existing && repos.length > 0) {
				const keys = new Set(repos.map(repoKey).filter((key): key is string => key !== null));
				existing = file.projects.find((project) =>
					project.repos.some((repo) => {
						const key = repoKey(repo);
						return key !== null && keys.has(key);
					}),
				);
			}

			if (existing) {
				const next: KanbanProject = { ...existing };
				if (name && name !== existing.name) next.name = name;
				if (description !== undefined) {
					if (description.length > 0) next.description = description;
					else delete next.description;
				}
				next.paths = unionStrings(existing.paths, paths);
				next.repos = mergeRepos(existing.repos, repos);
				if (columns.length > 0) next.columns = columns;
				next.labels = unionStrings(existing.labels, labels);
				const changed = JSON.stringify({ ...next, updatedAt: 0 }) !== JSON.stringify({ ...existing, updatedAt: 0 });
				if (!changed) return ok({ project: existing, created: false });
				next.updatedAt = now;
				file.projects = file.projects.map((project) => (project.id === existing.id ? next : project));
				writeProjectsFile(root, { v: file.v, projects: file.projects });
				return ok({ project: next, created: false });
			}

			const id = uniqueProjectId(
				hintId ?? (paths[0] ? slugifyProjectId(basename(paths[0])) : undefined) ?? "project",
				file.projects,
			);
			const project: KanbanProject = {
				id,
				name: name ?? id,
				...(description ? { description } : {}),
				repos,
				paths,
				columns: columns.length > 0 ? columns : resolveColumns(null),
				labels,
				createdAt: now,
				updatedAt: now,
			};
			file.projects = [...file.projects, project];
			writeProjectsFile(root, { v: file.v, projects: file.projects });
			return ok({ project, created: true });
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}

/** Remove a project's registry entry (the board files on disk are left alone). */
export function unregisterProject(
	projectId: string,
	dir?: string,
): StoreResult<{ removed: boolean }> {
	const root = resolveKanbanDir(dir);
	try {
		return withProjectsLock(root, () => {
			const file = readProjectsFile(root);
			const projects = file.projects.filter((project) => project.id !== projectId);
			if (projects.length === file.projects.length) return ok({ removed: false });
			writeProjectsFile(root, { v: file.v, projects });
			return ok({ removed: true });
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}
