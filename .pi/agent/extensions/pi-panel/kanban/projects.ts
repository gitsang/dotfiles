/**
 * kanban/projects — the explicit project registry (`projects.json`).
 *
 * A kanban project is a LOGICAL project a human maintains by hand: a name, an
 * optional description, the columns of its board, and the repositories /
 * directories that belong to it. `repos` and `paths` are INFORMATIONAL — they
 * are shown in the UI and handed to agents as context; they never decide which
 * project an item belongs to (`item.project` is always passed explicitly).
 *
 * Nothing is registered automatically: a project exists because `createProject`
 * (the `kanban` tool, `/pi-panel:kanban project new`, the web panel) created
 * it. There is no cwd → project matching and no git checkout/remote detection.
 *
 * Every write takes `projects.lock`, re-reads the file, applies the change and
 * swaps the file atomically, so two concurrent writers can not lose an entry.
 * Deleting a project removes its registry entry AND its board: a board with no
 * items is deleted, a board that still holds items is moved to
 * `boards/.trash/<id>-<timestamp>` (with a `-2`, `-3`, … suffix when that name
 * is already taken) and only when the caller passed `force: true`. The move
 * never degrades into a recursive delete: when the board can not be moved —
 * the board lock is held, the trash name is not free, or the rename fails —
 * the call fails with a structured error and the board stays where it is, so
 * no item is ever dropped silently.
 */
import { existsSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import {
	KanbanLockError,
	boardPaths,
	projectsFilePath,
	readJsonFile,
	resolveKanbanDir,
	withBoardLock,
	withProjectsLock,
	writeJsonAtomic,
} from "./io.ts";
import {
	boardConfigFromColumns,
	defaultBoardConfig,
	defaultColumns,
	emptyProjectsFile,
	errorMessage,
	fail,
	normalizeBoardConfig,
	normalizeColumns,
	normalizeProjectsFile,
	normalizeRepoRefs,
	nonEmptyString,
	ok,
	serializeBoardConfig,
	serializeGlobalBoard,
	slugifyProjectId,
	type BoardConfig,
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

/**
 * Canonical spelling of a remote url: scheme/credentials/default port/scp form
 * and a trailing `.git` are all folded away, so every spelling of one repository
 * compares equal. Only used to de-duplicate the informational `repos[]` list.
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

function repoKey(repo: RepoRef): string | null {
	if (repo.remote) {
		const normalized = normalizeRemoteUrl(repo.remote);
		if (normalized.length > 0) return `remote:${normalized}`;
	}
	if (repo.path) return `path:${canonicalDir(repo.path)}`;
	return null;
}

/**
 * One printable value: a path / remote that is shown (and edited) one per line
 * must not carry newlines, CRs or tabs — an entry that does is dropped instead
 * of breaking the one-line-per-project / one-line-per-entry layout.
 */
function singleLine(value: unknown): string | undefined {
	const text = nonEmptyString(value);
	if (!text) return undefined;
	return /[\r\n\t]/.test(text) ? undefined : text;
}

/** Canonical paths, de-duplicated, in insertion order. */
function canonicalPaths(paths: readonly string[] | undefined): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of paths ?? []) {
		const value = singleLine(raw);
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
			const remote = singleLine(raw.remote);
			if (remote) repo.remote = remote;
			const path = singleLine(raw.path);
			if (path) repo.path = canonicalDir(path);
			const branch = singleLine(raw.branch);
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
 * One line of display text: `projects` prints one line per project, so a
 * newline (or a tab) in a name/description would break that format. Runs of
 * whitespace fold to a single space.
 */
function oneLine(value: unknown): string {
	return (typeof value === "string" ? value : "").replace(/\s+/g, " ").trim();
}

function cleanLabels(labels: readonly string[] | undefined): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of labels ?? []) {
		const value = nonEmptyString(raw);
		if (!value || seen.has(value)) continue;
		seen.add(value);
		out.push(value);
	}
	return out;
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

/** Every registered project, in registration order. */
export function listProjects(root?: string): KanbanProject[] {
	return readProjectsFile(root).projects;
}

/**
 * The global (all-projects) board config. A store that never configured one
 * gets the empty default board (Open only, no label lists), which is what the
 * overview renders until someone adds a list to it.
 */
export function readGlobalBoard(root?: string): BoardConfig {
	return readProjectsFile(root).globalBoard ?? defaultBoardConfig();
}

/**
 * Write the registry (normalised); callers hold `withProjectsLock(root, …)`.
 *
 * `globalBoard` is NOT part of the `{v, projects}` payload every writer passes
 * (create/update/delete/migrate all rewrite the registry from the project list
 * alone), so the stored global board is read back from disk and carried over —
 * otherwise any project write would silently wipe the global board config. A
 * caller that wants to change it passes `file.globalBoard` explicitly
 * (`updateGlobalBoard`).
 */
export function writeProjectsFile(root: string, file: ProjectsFile): void {
	const dir = resolveKanbanDir(root);
	const globalBoard = file.globalBoard ?? readProjectsFile(dir).globalBoard;
	const normalized = normalizeProjectsFile({
		v: file.v,
		projects: file.projects,
		...(globalBoard !== undefined ? { globalBoard } : {}),
	});
	const payload: Record<string, unknown> = {
		v: normalized.v,
		projects: normalized.projects.map(serializeProject),
	};
	if (normalized.globalBoard !== undefined) payload.globalBoard = serializeGlobalBoard(normalized.globalBoard);
	writeJsonAtomic(projectsFilePath(dir), payload);
}

/**
 * The persisted shape of one project: the normalised record with the derived
 * list `name`s of its board stripped, so `projects.json` only stores
 * `{id, kind, label?}` per list. `writeProjectsFile` and the migration compare
 * through this function, which keeps a re-write a no-op.
 */
export function serializeProject(project: KanbanProject): Record<string, unknown> {
	const out: Record<string, unknown> = { id: project.id, name: project.name };
	if (project.description !== undefined) out.description = project.description;
	out.repos = project.repos;
	out.paths = project.paths;
	out.columns = project.columns;
	out.board = serializeBoardConfig(project.board ?? defaultBoardConfig());
	out.labels = project.labels;
	out.createdAt = project.createdAt;
	out.updatedAt = project.updatedAt;
	return out;
}

export function findProject(root: string | undefined, projectId: string): KanbanProject | undefined {
	return listProjects(root).find((project) => project.id === projectId);
}

/** Declared columns of a project, falling back to the five defaults. */
export function resolveColumns(project?: KanbanProject | null): ColumnDef[] {
	const columns = normalizeColumns(project?.columns);
	return columns.length > 0 ? columns : defaultColumns();
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

function clockOf(now: unknown): number {
	return typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
}

export interface CreateProjectInput {
	/** display name (required) */
	name: string;
	/** explicit id (slug); omitted = derived from the name, de-duplicated */
	id?: string;
	description?: string;
	/** informational: repositories of this project (remote urls or local paths) */
	repos?: readonly (RepoRef | string)[];
	/** informational: local directories of this project */
	paths?: readonly string[];
	columns?: readonly ColumnDef[];
	/** board lists + Open/Closed toggles; omit to derive it from `columns` (or the empty default board) */
	board?: unknown;
	labels?: readonly string[];
	/** clock override for tests */
	now?: number;
}

/**
 * Register a new project. The name is required; an explicit id must be free
 * (`conflict`), a name-derived id is made unique with a `-2` suffix.
 */
export function createProject(
	input: CreateProjectInput,
	dir?: string,
): StoreResult<{ project: KanbanProject }> {
	const root = resolveKanbanDir(dir);
	const now = clockOf(input?.now);
	const name = oneLine(input?.name);
	if (!name) return fail("invalid", "name is required");
	const description = oneLine(input.description) || undefined;
	const explicitRaw = nonEmptyString(input.id);
	const explicitId = explicitRaw ? slugifyProjectId(explicitRaw) : undefined;
	const paths = canonicalPaths(input.paths);
	const repos = mergeRepos(normalizeRepoRefs(input.repos));
	const columns = normalizeColumns(input.columns);
	const labels = cleanLabels(input.labels);

	try {
		return withProjectsLock(root, () => {
			const file = readProjectsFile(root);
			if (explicitId && file.projects.some((project) => project.id === explicitId)) {
				return fail("conflict", `project id "${explicitId}" already exists`);
			}
			const id = explicitId ?? uniqueProjectId(slugifyProjectId(name), file.projects);
			const project: KanbanProject = {
				id,
				name,
				...(description ? { description } : {}),
				repos,
				paths,
				columns: columns.length > 0 ? columns : defaultColumns(),
				board:
					input.board !== undefined
						? normalizeBoardConfig(input.board)
						: columns.length > 0
							? boardConfigFromColumns(columns)
							: defaultBoardConfig(),
				// the pool is the caller's labels only: no label name is seeded into a
				// new project (the historical v3 seed belongs to the migration alone)
				labels,
				createdAt: now,
				updatedAt: now,
			};
			writeProjectsFile(root, { v: file.v, projects: [...file.projects, project] });
			return ok({ project });
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}

export interface UpdateProjectPatch {
	/** new display name (must not be empty) */
	name?: string;
	/** `null` or `""` clears the description */
	description?: string | null;
	/** replaces the informational repo list */
	repos?: readonly (RepoRef | string)[];
	/** replaces the informational directory list */
	paths?: readonly string[];
	/** replaces the board's columns (empty = the five defaults) */
	columns?: readonly ColumnDef[];
	/** patches the board config (`lists` / `showOpenList` / `showClosedList`); absent fields keep their value */
	board?: unknown;
	/** replaces the label pool */
	labels?: readonly string[];
	/** clock override for tests */
	now?: number;
}

/**
 * Patch one registered project. Only the fields present in `patch` change;
 * `repos`/`paths`/`columns`/`labels` replace their list wholesale.
 */
export function updateProject(
	projectId: string,
	patch: UpdateProjectPatch,
	dir?: string,
): StoreResult<{ project: KanbanProject }> {
	const root = resolveKanbanDir(dir);
	const id = nonEmptyString(projectId);
	if (!id) return fail("invalid", "project id is required");
	const raw = (patch ?? {}) as UpdateProjectPatch;
	const now = clockOf(raw.now);

	try {
		return withProjectsLock(root, () => {
			const file = readProjectsFile(root);
			const existing = file.projects.find((project) => project.id === id);
			if (!existing) return fail("not-found", `no kanban project "${id}"`);

			const next: KanbanProject = { ...existing };
			if (raw.name !== undefined) {
				const name = oneLine(raw.name);
				if (!name) return fail("invalid", "name must not be empty");
				next.name = name;
			}
			if (raw.description !== undefined) {
				const description = oneLine(raw.description);
				if (description.length > 0) next.description = description;
				else delete next.description;
			}
			if (raw.paths !== undefined) next.paths = canonicalPaths(raw.paths);
			if (raw.repos !== undefined) next.repos = mergeRepos(normalizeRepoRefs(raw.repos));
			if (raw.columns !== undefined) {
				const columns = normalizeColumns(raw.columns);
				next.columns = columns.length > 0 ? columns : defaultColumns();
			}
			// `board` is the authoritative column config: a partial patch (e.g. just
			// `{showClosedList: true}`) merges onto the stored board instead of resetting it.
			if (raw.board !== undefined) next.board = normalizeBoardConfig(raw.board, existing.board);
			if (raw.labels !== undefined) next.labels = cleanLabels(raw.labels);

			const changed =
				JSON.stringify({ ...next, updatedAt: 0 }) !== JSON.stringify({ ...existing, updatedAt: 0 });
			if (!changed) return ok({ project: existing });
			next.updatedAt = now;
			writeProjectsFile(root, {
				v: file.v,
				projects: file.projects.map((project) => (project.id === id ? next : project)),
			});
			return ok({ project: next });
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}

/** The fields a global board patch may carry; absent ones keep their stored value. */
export interface GlobalBoardPatch {
	/** replaces the global board's label lists (`[]` removes the last one) */
	lists?: unknown;
	/** render the Open list (leftmost) */
	showOpenList?: boolean;
	/** render the Closed list (rightmost) */
	showClosedList?: boolean;
}

/**
 * Patch the global (all-projects) board config. Every field of `patch` is
 * optional and merges onto the stored config (`normalizeBoardConfig(raw,
 * existing)`), exactly like a project's `board` patch — a bare
 * `{showClosedList: true}` must not reset the label lists. The project entries
 * are rewritten untouched; only `globalBoard` changes.
 */
export function updateGlobalBoard(
	root: string | undefined,
	patch: GlobalBoardPatch,
): StoreResult<{ globalBoard: BoardConfig }> {
	const dir = resolveKanbanDir(root);
	const raw = (patch ?? {}) as GlobalBoardPatch;
	try {
		return withProjectsLock(dir, () => {
			const file = readProjectsFile(dir);
			const existing = file.globalBoard ?? defaultBoardConfig();
			const next = normalizeBoardConfig(raw, existing);
			// the global board is never migrated: keep no stamp on disk
			delete next.migratedAt;
			if (JSON.stringify(next) === JSON.stringify(existing)) return ok({ globalBoard: existing });
			writeProjectsFile(dir, { v: file.v, projects: file.projects, globalBoard: next });
			return ok({ globalBoard: next });
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}

export interface DeleteProjectOptions {
	/** delete a board that still holds items (it is moved to `boards/.trash/`) */
	force?: boolean;
	/** clock override for tests */
	now?: number;
}

export interface DeletedProject {
	project: KanbanProject;
	/** item files that were in the deleted board (0 = none) */
	items: number;
	/** where the board directory was moved (relative to the kanban root), or null */
	trashed: string | null;
}

/** Item files in a board (`<n>.json`; a broken file is data too, so it counts). */
function countItemFiles(root: string, projectId: string): number {
	let names: string[];
	try {
		names = readdirSync(boardPaths(root, projectId).itemsDir);
	} catch {
		return 0;
	}
	let count = 0;
	for (const name of names) if (/^\d+\.json$/.test(name)) count += 1;
	return count;
}

/** Item files of a project's board (broken files count too). */
export function countProjectItems(root: string | undefined, projectId: string): number {
	return countItemFiles(resolveKanbanDir(root), projectId);
}

/** Trash names tried before a delete gives up (`<base>`, `<base>-2`, `<base>-3`, …). */
const TRASH_NAME_ATTEMPTS = 64;

type MovedToTrash = { ok: true; trashed: string } | { ok: false; message: string };

/**
 * Move a board directory to `boards/.trash/<id>-<timestamp>`. When that name is
 * already taken (two deletes inside one millisecond, or a project re-created and
 * deleted with the same clock value) the next `-2`, `-3`, … suffix is used. A
 * rename that fails for any other reason (permissions, EXDEV, a concurrent
 * delete that grabbed the name) leaves the board where it is and reports why —
 * this never falls back to `rmSync`, which would drop the board's items.
 */
function moveBoardToTrash(root: string, projectId: string, now: number): MovedToTrash {
	const paths = boardPaths(root, projectId);
	const trashDir = join(root, "boards", ".trash");
	const base = `${projectId}-${now}`;
	const stillThere = `the board and its items are still at boards/${projectId}`;
	try {
		mkdirSync(trashDir, { recursive: true });
	} catch (error) {
		return { ok: false, message: `could not create boards/.trash: ${errorMessage(error)} — ${stillThere}` };
	}
	for (let attempt = 0; attempt < TRASH_NAME_ATTEMPTS; attempt += 1) {
		const name = attempt === 0 ? base : `${base}-${attempt + 1}`;
		const relative = `boards/.trash/${name}`;
		const target = join(trashDir, name);
		if (existsSync(target)) continue;
		try {
			renameSync(paths.boardDir, target);
			return { ok: true, trashed: relative };
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "EEXIST" || code === "ENOTEMPTY" || code === "EISDIR" || code === "ENOTDIR") continue;
			return {
				ok: false,
				message: `could not move boards/${projectId} to ${relative}: ${errorMessage(error)} — ${stillThere}`,
			};
		}
	}
	return {
		ok: false,
		message: `no free trash name for boards/${projectId} after ${TRASH_NAME_ATTEMPTS} attempts — ${stillThere}`,
	};
}

interface RetiredBoard {
	items: number;
	trashed: string | null;
}

/**
 * Count a board's items and retire its directory. The caller holds the board
 * lock (when the board directory exists), so the count and the decision can not
 * be invalidated by a concurrent write: an empty board is deleted outright, and
 * a board with items is moved to `boards/.trash/` (or refused without `force`).
 */
function retireBoard(root: string, projectId: string, now: number, force: boolean): StoreResult<RetiredBoard> {
	const paths = boardPaths(root, projectId);
	const items = countItemFiles(root, projectId);
	if (items > 0 && !force) {
		return fail(
			"conflict",
			`project "${projectId}" still has ${items} item${items === 1 ? "" : "s"} — pass force to move its board to boards/.trash/`,
		);
	}
	if (!existsSync(paths.boardDir)) return ok({ items: 0, trashed: null });
	if (items === 0) {
		try {
			rmSync(paths.boardDir, { recursive: true, force: true });
		} catch (error) {
			return fail("io", `could not delete the empty board boards/${projectId}: ${errorMessage(error)}`);
		}
		return ok({ items: 0, trashed: null });
	}
	const moved = moveBoardToTrash(root, projectId, now);
	if (!moved.ok) return fail("io", moved.message);
	return ok({ items, trashed: moved.trashed });
}

/**
 * Delete a project: its board directory is removed (no items) or moved to
 * `boards/.trash/<id>-<timestamp>` (items present, only with `force: true` —
 * otherwise the call fails with `conflict` and the item count), and only then
 * does the registry entry go. A lock that can not be taken or a board that can
 * not be moved fails the call with the board left untouched and still
 * registered, so a failed delete is never a silent data loss.
 */
export function deleteProject(
	projectId: string,
	opts: DeleteProjectOptions = {},
	dir?: string,
): StoreResult<DeletedProject> {
	const root = resolveKanbanDir(dir);
	const id = nonEmptyString(projectId);
	if (!id) return fail("invalid", "project id is required");
	const now = clockOf(opts?.now);
	const force = opts?.force === true;
	const paths = boardPaths(root, id);

	try {
		return withProjectsLock(root, () => {
			const file = readProjectsFile(root);
			const existing = file.projects.find((project) => project.id === id);
			if (!existing) return fail("not-found", `no kanban project "${id}"`);
			// `projects.lock` → board lock: no writer takes them the other way round
			// (`store.ts` mutations take only the board lock and read the registry
			// unlocked), so this nesting can not deadlock. The count and the decision
			// happen INSIDE the board lock, so a concurrent item write can neither
			// add an item to a board that is about to be `rmSync`ed as empty nor be
			// miscounted.
			// A board directory that does not exist has nothing to protect (and
			// taking its lock would create it just to delete it).
			const retired = existsSync(paths.boardDir)
				? withBoardLock(paths.boardDir, () => retireBoard(root, id, now, force))
				: retireBoard(root, id, now, force);
			if (!retired.ok) return retired;
			// The registry entry is removed only after the board is gone/trashed,
			// so a failed delete leaves the project registered.
			try {
				writeProjectsFile(root, {
					v: file.v,
					projects: file.projects.filter((project) => project.id !== id),
				});
			} catch (error) {
				const where = retired.trashed !== null ? ` — the board is at ${retired.trashed}` : "";
				return fail("io", `project "${id}" was not unregistered: ${errorMessage(error)}${where}`);
			}
			return ok({ project: existing, items: retired.items, trashed: retired.trashed });
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}
