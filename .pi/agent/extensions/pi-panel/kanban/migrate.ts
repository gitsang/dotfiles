/**
 * kanban/migrate — the upgrade of a kanban store to the scoped-state-label +
 * board-list model (design: "kanban 大改", phase 1).
 *
 * What it does (fixed order, idempotent, re-runnable after an interruption):
 *
 *   Step 1 — registry (`projects.json`, under `projects.lock`)
 *     · every project's label pool gains the four built-in state labels
 *       (`state::todo`, `state::doing`, `state::idea`, `state::done`);
 *     · a project that has no `board` yet gets `boardConfigFromColumns(columns)`
 *       (`planning` folds into `state::idea`) plus `board.migratedAt = now`;
 *     · `columns` is kept verbatim (deprecated, old readers still use it);
 *     · nothing is written when nothing changed.
 *
 *   Step 2 — every board (`boards/<id>/`, under its board lock)
 *     · every item without a `state::*` label gets
 *       `stateLabel(normalizeStateName(status) ?? DEFAULT_STATE)` appended
 *       (`status` mirrors the state); an item that already carries a state
 *       label is label-authoritative, only its `status` mirror is refreshed;
 *     · a changed item is written with `rev + 1` — `updatedAt` and `updatedBy`
 *       are left exactly as they were — and gets one `op: "update"` event with
 *       the `{labels: [old, new], status: [old, new]}` patch;
 *     · `meta.json` becomes `{v: 2, columns (untouched), labels (seeded),
 *       nextNumber (untouched), migratedAt}`;
 *     · an item file that does not parse is skipped (counted in `skipped`), it
 *       never aborts the run;
 *     · nothing is written when no item changed and `meta.v >= 2`.
 *
 *   Step 3 — backup: the FIRST real run (not `dryRun`, not `backup: false`)
 *     copies `projects.json` + `boards/` into `backups/pre-migrate-<ts>/`
 *     before its first write. Rollback = copy that directory back.
 *
 * Lock order is always `projects.lock → board lock` (the order `deleteProject`
 * uses), never the reverse. Every board the run is going to touch is probed
 * for its lock BEFORE anything is written, so a held lock fails the whole run
 * with a structured `lock` error and no partial write.
 *
 * `closedAt` / `archived` are NOT touched here: they mean "closed" (the Closed
 * list), not "done" — a `state::done` label never closes an item.
 */
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
	KanbanLockError,
	appendJsonl,
	boardPaths,
	itemFilePath,
	projectsFilePath,
	readJsonFile,
	resolveKanbanDir,
	withBoardLock,
	withProjectsLock,
	writeJsonAtomic,
} from "./io.ts";
import {
	DEFAULT_STATE,
	KANBAN_VERSION,
	PROJECT_ID_PATTERN,
	STATE_LABELS,
	STATE_SCOPE,
	boardConfigFromColumns,
	errorMessage,
	fail,
	isPlainObject,
	jsonEqual,
	labelScope,
	normalizeBoardConfig,
	normalizeBoardMeta,
	normalizeProjectsFile,
	normalizeStateName,
	nonEmptyString,
	ok,
	serializeBoardConfig,
	slugifyProjectId,
	stateLabel,
	statusOfLabels,
	withScopedLabel,
	type BoardConfig,
	type KanbanActor,
	type KanbanEvent,
	type KanbanItem,
	type KanbanProject,
	type ProjectsFile,
	type StoreResult,
} from "./model.ts";
import { resolveColumns, serializeProject, writeProjectsFile } from "./projects.ts";
import { readBoardItems } from "./store.ts";

/** Schema/report version of the board-list migration. */
export const BOARD_MIGRATION_VERSION = 2;

/** The actor every migration event and rewritten item is attributed to. */
const MIGRATION_ACTOR: KanbanActor = { id: "agent:kanban-migrate", kind: "agent", name: "kanban-migrate" };
const MIGRATION_ACTOR_STR = "agent:kanban-migrate";

export interface ProjectMigration {
	project: string;
	/** state labels added to the project's label pool */
	labelsAdded: string[];
	/** items rewritten (state label added and/or `status` mirror refreshed) */
	itemsChanged: number;
	/** item files that could not be parsed and were left alone */
	skipped: number;
	/** true when the project had no `board` config before this run */
	boardAdded: boolean;
	/** backup directory created for this run (null when nothing was backed up) */
	backup: string | null;
}

export interface MigrationReport {
	version: number;
	root: string;
	projects: ProjectMigration[];
	itemsChanged: number;
	skipped: number;
	dryRun: boolean;
	/** backup directory created by this run, or null */
	backup: string | null;
}

export interface MigrateOptions {
	/** clock override for tests */
	now?: number;
	/** read + report only: no locks, no backup, no writes */
	dryRun?: boolean;
	/** `false` skips the pre-migration backup (CLI init calls it that way) */
	backup?: boolean;
}

function clockOf(now: unknown): number {
	return typeof now === "number" && Number.isFinite(now) ? Math.trunc(now) : Date.now();
}

function emptyReport(root: string, dryRun: boolean): MigrationReport {
	return {
		version: BOARD_MIGRATION_VERSION,
		root,
		projects: [],
		itemsChanged: 0,
		skipped: 0,
		dryRun,
		backup: null,
	};
}

// ---------------------------------------------------------------------------
// Backup
// ---------------------------------------------------------------------------

/**
 * Copy `projects.json` and the whole `boards/` tree into
 * `<root>/backups/pre-migrate-<now>/` (a `-2`, `-3`, … suffix when that
 * directory is already taken) and return the backup directory. The backup
 * directory itself is never part of a backup.
 */
export function backupKanban(root: string, now?: number): string {
	const dir = resolveKanbanDir(root);
	const stamp = clockOf(now);
	const base = join(dir, "backups");
	mkdirSync(base, { recursive: true });
	let target = join(base, `pre-migrate-${stamp}`);
	for (let suffix = 2; existsSync(target) && suffix < 1000; suffix += 1) {
		target = join(base, `pre-migrate-${stamp}-${suffix}`);
	}
	mkdirSync(target, { recursive: true });
	const registry = projectsFilePath(dir);
	if (existsSync(registry)) cpSync(registry, join(target, "projects.json"));
	const boards = join(dir, "boards");
	if (existsSync(boards)) cpSync(boards, join(target, "boards"), { recursive: true });
	return target;
}

// ---------------------------------------------------------------------------
// Step 1 — registry
// ---------------------------------------------------------------------------

interface ProjectPlanInfo {
	labelsAdded: string[];
	boardAdded: boolean;
	/** this project's registry entry changes in this run */
	changed: boolean;
}

interface RegistryPlan {
	file: ProjectsFile;
	info: Map<string, ProjectPlanInfo>;
	changed: boolean;
}

/**
 * Work out the registry changes for `only` (every project when omitted) without
 * writing anything. An untouched project keeps its record; whether it is
 * written back is decided by comparing the serialized records.
 */
function planRegistry(rawValue: unknown, now: number, only?: ReadonlySet<string>): RegistryPlan {
	const file = normalizeProjectsFile(rawValue, now);
	const rawById = new Map<string, Record<string, unknown>>();
	if (isPlainObject(rawValue) && Array.isArray(rawValue.projects)) {
		for (const entry of rawValue.projects) {
			if (!isPlainObject(entry)) continue;
			const rawId = nonEmptyString(entry.id);
			if (!rawId) continue;
			const id = slugifyProjectId(rawId);
			if (!rawById.has(id)) rawById.set(id, entry);
		}
	}
	const info = new Map<string, ProjectPlanInfo>();
	let changed = false;
	const projects = file.projects.map((project) => {
		if (only && !only.has(project.id)) {
			info.set(project.id, { labelsAdded: [], boardAdded: false, changed: false });
			return project;
		}
		const rawEntry = rawById.get(project.id);
		const rawBoard = rawEntry?.board;
		const boardAdded = !isPlainObject(rawBoard);
		const labelsAdded = STATE_LABELS.filter((label) => !project.labels.includes(label));
		const labels = labelsAdded.length > 0 ? [...labelsAdded, ...project.labels] : project.labels;
		const board: BoardConfig = normalizeBoardConfig(
			boardAdded ? boardConfigFromColumns(project.columns) : rawBoard,
			project.board,
		);
		if (board.migratedAt === undefined) board.migratedAt = now;
		const next: KanbanProject = { ...project, labels, board };
		const entryChanged = boardAdded || !jsonEqual(serializeProject(project), serializeProject(next));
		if (entryChanged) changed = true;
		info.set(project.id, { labelsAdded, boardAdded, changed: entryChanged });
		return next;
	});
	return { file: { v: file.v, projects }, info, changed };
}

// ---------------------------------------------------------------------------
// Step 2 — one board
// ---------------------------------------------------------------------------

interface BoardStepResult {
	itemsChanged: number;
	skipped: number;
	metaChanged: boolean;
	wrote: boolean;
}

/**
 * Migrate one board's items + meta. The caller holds the board lock (or passes
 * `dryRun`). `beforeWrite` runs once, right before the first write of the run
 * (it creates the backup), so a run that writes nothing creates no backup.
 */
function migrateBoardFiles(
	dir: string,
	projectId: string,
	project: KanbanProject | null,
	now: number,
	dryRun: boolean,
	beforeWrite: () => void,
): BoardStepResult {
	const paths = boardPaths(dir, projectId);
	const result: BoardStepResult = { itemsChanged: 0, skipped: 0, metaChanged: false, wrote: false };
	if (!existsSync(paths.boardDir)) return result;
	const rawMeta = readJsonFile<unknown>(paths.metaFile);
	const rawMetaValue = rawMeta.ok ? rawMeta.value : undefined;
	const columns = project ? resolveColumns(project) : normalizeBoardMeta(rawMetaValue, {}).columns;
	const { items, broken } = readBoardItems(dir, projectId);
	result.skipped = broken.length;
	const fallbackNext = items.reduce((max, item) => Math.max(max, item.number), 0) + 1;
	const meta = normalizeBoardMeta(rawMetaValue, {
		columns,
		labels: project?.labels ?? [],
		nextNumber: fallbackNext,
	});
	const labelsAdded = STATE_LABELS.filter((label) => !meta.labels.includes(label));
	const metaLabels = labelsAdded.length > 0 ? [...labelsAdded, ...meta.labels] : meta.labels;
	const rawColumns =
		isPlainObject(rawMetaValue) && Array.isArray(rawMetaValue.columns) ? rawMetaValue.columns : meta.columns;
	const nextMeta = {
		v: Math.max(BOARD_MIGRATION_VERSION, meta.v),
		columns: rawColumns,
		labels: metaLabels,
		nextNumber: meta.nextNumber,
		migratedAt: meta.migratedAt ?? now,
	};
	result.metaChanged = !jsonEqual(nextMeta, rawMetaValue);

	const writes: Array<{ item: KanbanItem; event: KanbanEvent }> = [];
	for (const item of items) {
		const hasState = item.labels.some((label) => labelScope(label)?.toLowerCase() === STATE_SCOPE);
		let labels = item.labels;
		let status = item.status;
		if (hasState) {
			// label authority: the mirror follows the label
			status = statusOfLabels(item.labels, item.status);
		} else {
			const wanted = normalizeStateName(item.status) ?? DEFAULT_STATE;
			labels = withScopedLabel(item.labels, stateLabel(wanted));
			status = wanted;
		}
		if (jsonEqual(labels, item.labels) && status === item.status) continue;
		const next: KanbanItem = { ...item, labels, status, rev: item.rev + 1 };
		const patch: Record<string, [unknown, unknown]> = {};
		if (!jsonEqual(labels, item.labels)) patch.labels = [[...item.labels], [...labels]];
		if (status !== item.status) patch.status = [item.status, status];
		writes.push({
			item: next,
			event: {
				v: KANBAN_VERSION,
				ts: now,
				actor: { ...MIGRATION_ACTOR },
				item: item.number,
				op: "update",
				patch,
				rev: next.rev,
			},
		});
	}
	result.itemsChanged = writes.length;
	if (dryRun) return result;
	if (writes.length === 0 && !result.metaChanged) return result;
	beforeWrite();
	for (const entry of writes) {
		const file = itemFilePath(paths, entry.item.number);
		// keep every field we do not own exactly as it is on disk, extra fields included
		const raw = readJsonFile<unknown>(file);
		const original = raw.ok && isPlainObject(raw.value) ? raw.value : undefined;
		const out = original
			? { ...original, labels: entry.item.labels, status: entry.item.status, rev: entry.item.rev }
			: entry.item;
		writeJsonAtomic(file, out);
		appendJsonl(paths.eventsFile, entry.event, { rotatedPath: paths.eventsRotatedFile });
	}
	if (result.metaChanged) writeJsonAtomic(paths.metaFile, nextMeta);
	result.wrote = true;
	return result;
}

// ---------------------------------------------------------------------------
// Lock probing
// ---------------------------------------------------------------------------

/**
 * Take (and immediately release) the lock of every board the run will touch.
 * `projects.lock` is already held by the caller; taking each board lock here
 * (in registry order, released right away) is what turns "one board is busy"
 * into a clean `lock` failure BEFORE the first write.
 */
function probeBoardLocks(dir: string, projects: readonly KanbanProject[]): ReturnType<typeof fail> | null {
	for (const project of projects) {
		const paths = boardPaths(dir, project.id);
		if (!existsSync(paths.boardDir)) continue;
		try {
			withBoardLock(paths.boardDir, () => 1);
		} catch (error) {
			if (error instanceof KanbanLockError) {
				return fail("lock", `board ${project.id} is locked: ${errorMessage(error)}`);
			}
			return fail("io", errorMessage(error));
		}
	}
	return null;
}

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * Migrate every registered project (registry + every board). Idempotent: a
 * second run reports `itemsChanged: 0` and writes nothing (and creates no
 * backup). `dryRun` reports what would happen without touching a file.
 */
export function migrateAllBoards(
	root: string,
	opts: MigrateOptions = {},
): StoreResult<{ report: MigrationReport }> {
	const dir = resolveKanbanDir(root);
	const now = clockOf(opts?.now);
	const dryRun = opts?.dryRun === true;
	const backupEnabled = opts?.backup !== false;
	try {
		return withProjectsLock(dir, () => {
			const raw = readJsonFile<unknown>(projectsFilePath(dir));
			if (!raw.ok) {
				if (raw.reason === "missing") return ok({ report: emptyReport(dir, dryRun) });
				return fail("io", `projects.json could not be read: ${raw.message}`);
			}
			const plan = planRegistry(raw.value, now);
			if (plan.file.projects.length === 0) return ok({ report: emptyReport(dir, dryRun) });
			if (!dryRun) {
				const blocked = probeBoardLocks(dir, plan.file.projects);
				if (blocked) return blocked;
			}
			let backupPath: string | null = null;
			const ensureBackup = (): void => {
				if (dryRun || !backupEnabled || backupPath !== null) return;
				backupPath = backupKanban(dir, now);
			};
			if (plan.changed) {
				ensureBackup();
				if (!dryRun) writeProjectsFile(dir, plan.file);
			}
			const reports: ProjectMigration[] = [];
			let itemsChanged = 0;
			let skipped = 0;
			for (const project of plan.file.projects) {
				const entry = plan.info.get(project.id);
				const paths = boardPaths(dir, project.id);
				let board: BoardStepResult;
				if (dryRun || !existsSync(paths.boardDir)) {
					board = migrateBoardFiles(dir, project.id, project, now, dryRun, () => {});
				} else {
					try {
						board = withBoardLock(paths.boardDir, () =>
							migrateBoardFiles(dir, project.id, project, now, false, ensureBackup),
						);
					} catch (error) {
						return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
					}
				}
				itemsChanged += board.itemsChanged;
				skipped += board.skipped;
				const touched = board.wrote || (entry?.changed === true);
				reports.push({
					project: project.id,
					labelsAdded: entry?.labelsAdded ?? [],
					itemsChanged: board.itemsChanged,
					skipped: board.skipped,
					boardAdded: entry?.boardAdded ?? false,
					backup: touched ? backupPath : null,
				});
			}
			return ok({
				report: {
					version: BOARD_MIGRATION_VERSION,
					root: dir,
					projects: reports,
					itemsChanged,
					skipped,
					dryRun,
					backup: backupPath,
				},
			});
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}

/** Migrate one project: its registry entry and its board. */
export function migrateBoard(
	root: string,
	projectId: string,
	opts: MigrateOptions = {},
): StoreResult<{ report: ProjectMigration }> {
	if (!PROJECT_ID_PATTERN.test(projectId)) return fail("invalid", `invalid project id: ${projectId}`);
	const dir = resolveKanbanDir(root);
	const now = clockOf(opts?.now);
	const dryRun = opts?.dryRun === true;
	const backupEnabled = opts?.backup !== false;
	try {
		return withProjectsLock(dir, () => {
			const raw = readJsonFile<unknown>(projectsFilePath(dir));
			if (!raw.ok) {
				if (raw.reason === "missing") return fail("not-found", `no kanban project "${projectId}"`);
				return fail("io", `projects.json could not be read: ${raw.message}`);
			}
			const all = normalizeProjectsFile(raw.value, now).projects;
			if (!all.some((project) => project.id === projectId)) {
				return fail("not-found", `no kanban project "${projectId}"`);
			}
			const plan = planRegistry(raw.value, now, new Set([projectId]));
			const project = plan.file.projects.find((entry) => entry.id === projectId) as KanbanProject;
			const paths = boardPaths(dir, projectId);
			const hasBoard = existsSync(paths.boardDir);
			if (!dryRun && hasBoard) {
				const blocked = probeBoardLocks(dir, [project]);
				if (blocked) return blocked;
			}
			let backupPath: string | null = null;
			const ensureBackup = (): void => {
				if (dryRun || !backupEnabled || backupPath !== null) return;
				backupPath = backupKanban(dir, now);
			};
			const entry = plan.info.get(projectId);
			if (entry?.changed === true) {
				ensureBackup();
				if (!dryRun) writeProjectsFile(dir, plan.file);
			}
			let board: BoardStepResult;
			if (dryRun || !hasBoard) {
				board = migrateBoardFiles(dir, projectId, project, now, dryRun, () => {});
			} else {
				try {
					board = withBoardLock(paths.boardDir, () =>
						migrateBoardFiles(dir, projectId, project, now, false, ensureBackup),
					);
				} catch (error) {
					return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
				}
			}
			const touched = board.wrote || entry?.changed === true;
			return ok({
				report: {
					project: projectId,
					labelsAdded: entry?.labelsAdded ?? [],
					itemsChanged: board.itemsChanged,
					skipped: board.skipped,
					boardAdded: entry?.boardAdded ?? false,
					backup: touched ? backupPath : null,
				},
			});
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}
