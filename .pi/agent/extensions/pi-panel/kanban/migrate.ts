/**
 * kanban/migrate — the upgrade of a kanban store to the labels-only + board-list
 * model (design: "kanban 大改", phase 1).
 *
 * This is a HISTORICAL migration: the `state` scope it seeds and backfills is
 * nothing but data now — the runtime kernel knows no `state` at all (every
 * label is an ordinary label), so the state names the migration writes live
 * here, privately, as a frozen copy of what shipped with v3. Nothing else in
 * the kernel can see them.
 *
 * VINTAGE GATE — the migration only seeds labels and backfills `state::*` for a
 * board that predates v3, i.e. one of
 *   · a registry entry with no `board` config at all (a pre-v3 `projects.json`),
 *   · a board whose `meta.v < 3`,
 *   · a board whose registry entry was already migrated (`board.migratedAt`) but
 *     whose `meta.json` never landed — an interrupted run to finish.
 * A board already on v3 (`meta.v >= 3`, which is what the store writes into every
 * `meta.json` it creates, and what the real store is on) is NEVER touched in its
 * labels: a pure-label item stays exactly as it is, a label-less item stays
 * label-less, and the project's label pool is not seeded again. The only thing
 * that still happens to it is stripping a leftover `status` field (old session
 * write-backs) and the (idempotent) order re-spacing.
 *
 * ITEM-SHAPE GATE — a board can be vintage-legacy but already labels-only: the
 * boards written between 073bc5a/e93ab84 (pure labels, old `store.writeMeta`
 * without the v3 stamp) carry `meta.v = 1` with items that have **no `status`
 * field at all**. Vintage alone would backfill a label-less item with
 * `state::todo` and re-seed the pool, so the seed/backfill is ALSO gated on the
 * item shape: only a project with no `board` config yet, or a board whose raw
 * item files still carry a `status` field, is seeded (`boardAdded || (legacy &&
 * items.some(hasStatusField))`) and backfilled (per item: `legacy && no state
 * label && raw item has a `status` field`). `migratedAt` is stamped and `meta.v`
 * bumped only when that actual migration happens; a mid-window board writes
 * nothing at all (its items, meta and registry stay byte-identical). Stripping a
 * leftover `status` field is still unconditional (any board, v3 included).
 *
 * What it does (fixed order, idempotent, re-runnable after an interruption):
 *
 *   Step 1 — registry (`projects.json`, under `projects.lock`)
 *     · a PRE-v3 project's label pool gains the seed labels
 *       (`SEED_BOARD_LABELS`, private to this file);
 *     · a project that has no `board` yet gets `boardConfigFromColumns(columns)`
 *       plus `board.migratedAt = now`;
 *     · `columns` is kept verbatim (deprecated, old readers still use it);
 *     · nothing is written when nothing changed (a v3 store writes nothing).
 *
 *   Step 2 — every board (`boards/<id>/`, under its board lock)
 *     · v3 (labels only — there is no `status` field any more): every item
 *       that still carries a `status` field gets it DROPPED from its JSON, and
 *       on a PRE-v3 board an item without any `state::*` label gets
 *       `legacyStateLabel(legacyStatusStateName(raw.status) ?? LEGACY_DEFAULT_STATE)`
 *       appended (`legacyStatusStateName` folds the old `planning` spelling into
 *       `idea`); an item that already carries a state label is
 *       label-authoritative and only loses its `status` field;
 *     · a changed item is written with `rev + 1` — `updatedAt` and `updatedBy`
 *       are left exactly as they were — and gets one `op: "update"` event whose
 *       patch is `{labels: [old, new]}` (empty when only `status` was dropped or
 *       only the order was re-spaced);
 *     · the board's `order` values are re-spaced to a board-wide unique sequence
 *       (`ORDER_STEP` multiples, sorted by `compareItems`) when they collide —
 *       the very rule `store.planBoardReindex` applies before a write — so a
 *       migrated board is order-clean and the first later edit does not rewrite
 *       every item on it; already-clean orders are left alone (idempotent);
 *     · `meta.json` becomes `{v: 3, columns (untouched), labels (seeded on a
 *       pre-v3 board), nextNumber (untouched), migratedAt (pre-v3 boards)}`;
 *     · an item file that does not parse is skipped (counted in `skipped`), it
 *       never aborts the run;
 *     · nothing is written when no item changed and `meta.v >= 3`.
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
	KANBAN_VERSION,
	PROJECT_ID_PATTERN,
	boardConfigFromColumns,
	errorMessage,
	fail,
	isPlainObject,
	jsonEqual,
	normalizeBoardConfig,
	normalizeBoardMeta,
	normalizeProjectsFile,
	nonEmptyString,
	ok,
	slugifyProjectId,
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
import { readBoardItems, planBoardReindex } from "./store.ts";

/** Schema/report version of the board-list + labels-only migration. */
export const BOARD_MIGRATION_VERSION = 3;

/**
 * The v3 seed, frozen inside the migration (it used to be `SEED_BOARD_LABELS` in
 * `kanban/model.ts`): the labels the historical migration added to every label
 * pool and every board `meta.labels` it touched. Migration-only data — a fresh
 * project or board seeded by current code gets none of these names.
 */
const SEED_BOARD_LABELS: readonly string[] = [
	"state::doing",
	"state::todo",
	"state::idea",
	"state::done",
];

/**
 * The historical v3 state names, frozen inside the migration: the `state` scope
 * and the `state::*` label minted here are plain labels to the rest of the
 * kernel. Private so no runtime code can branch on them.
 */
const LEGACY_STATE_SCOPE = "state";
/** The `state::*` label an item with no state label at all was backfilled with. */
const LEGACY_DEFAULT_STATE = "todo";

/**
 * The `status` spellings old stores used that did not match a state label
 * one-to-one (`planning` was the name of a legacy column, `idea` its state
 * label). Migration-internal only: nothing else aliases states any more.
 */
const LEGACY_STATUS_ALIASES: Record<string, string> = { planning: "idea" };

/** `"doing"` → `"state::doing"`; a label that already carries a scope is canonicalised. */
function legacyStateLabel(name: string): string {
	const value = (typeof name === "string" ? name : "").trim();
	if (value.length === 0) return "";
	const at = value.indexOf("::");
	if (at >= 0) {
		const scope = value.slice(0, at).trim().toLowerCase();
		const label = value.slice(at + 2).trim().toLowerCase();
		if (scope.length > 0 && label.length > 0) return `${scope}::${label}`;
	}
	return `${LEGACY_STATE_SCOPE}::${value.toLowerCase()}`;
}

/**
 * A state name from loose input: trimmed, lowercased and `state::` stripped. A
 * scoped label of ANOTHER scope is not a state name (`priority::high` →
 * undefined).
 */
function legacyStateName(value: string): string | undefined {
	const raw = (typeof value === "string" ? value : "").trim().toLowerCase();
	if (raw.length === 0) return undefined;
	let name = raw;
	const at = raw.indexOf("::");
	if (at >= 0) {
		const scope = raw.slice(0, at).trim();
		if (scope !== LEGACY_STATE_SCOPE) return undefined;
		name = raw.slice(at + 2).trim();
	}
	if (name.length === 0) return undefined;
	return name;
}

/** True for a label in the historical `state` scope. */
function legacyIsStateLabel(label: string): boolean {
	const value = (typeof label === "string" ? label : "").trim();
	const at = value.indexOf("::");
	if (at < 0) return false;
	const scope = value.slice(0, at).trim().toLowerCase();
	return scope === LEGACY_STATE_SCOPE && value.slice(at + 2).trim().length > 0;
}

/** The state a legacy `status` value names, aliases applied; undefined when it names none. */
function legacyStatusStateName(status: unknown): string | undefined {
	const name = legacyStateName(typeof status === "string" ? status : "");
	if (name === undefined) return undefined;
	return LEGACY_STATUS_ALIASES[name] ?? name;
}

/** The actor every migration event and rewritten item is attributed to. */
const MIGRATION_ACTOR: KanbanActor = { id: "agent:kanban-migrate", kind: "agent", name: "kanban-migrate" };

export interface ProjectMigration {
	project: string;
	/** state labels added to the project's label pool */
	labelsAdded: string[];
	/** items rewritten (state label backfilled and/or `status` field stripped) */
	itemsChanged: number;
	/** items whose legacy `status` field was removed from the JSON */
	statusesStripped: number;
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
	/** items whose legacy `status` field was removed from the JSON */
	statusesStripped: number;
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

/** The raw `meta.v` of a board as it sits on disk, or undefined when there is no (readable) meta.json. */
function readRawMetaVersion(dir: string, projectId: string): number | undefined {
	const read = readJsonFile<unknown>(boardPaths(dir, projectId).metaFile);
	if (!read.ok || !isPlainObject(read.value)) return undefined;
	const v = read.value.v;
	return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.trunc(v) : undefined;
}

function emptyReport(root: string, dryRun: boolean): MigrationReport {
	return {
		version: BOARD_MIGRATION_VERSION,
		root,
		projects: [],
		itemsChanged: 0,
		statusesStripped: 0,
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
	/**
	 * true when the board predates the v3 labels-only layout — the only case in
	 * which the historical migration still backfills state labels
	 */
	legacy: boolean;
	/**
	 * true when this project's label pools are seeded: a project with no `board`
	 * config yet, or a legacy board whose raw items still carry a `status` field
	 * (`boardAdded || (legacy && items.some(hasStatusField))`). A mid-window board
	 * (`meta.v = 1`, pure-label items, no `status`) is legacy but not seeded, and
	 * stamps no `migratedAt`
	 */
	seed: boolean;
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
 *
 * Two vintages are kept apart here:
 *
 *   · a PRE-v3 project (no `board` config in the registry, or a board whose
 *     `meta.v` is still < 3, or one whose registry was already migrated while
 *     its `meta.json` is gone) gets the historical seed labels + a board config
 *     derived from its `columns` + `board.migratedAt` — but only when the item
 *     shape says there is something to migrate: a `board` is added, or a raw
 *     item still carries a `status` field;
 *   · a mid-window board (`meta.v = 1` but every item is already pure-label, no
 *     `status`) and a project already on v3 are left exactly as they are — no
 *     seed label, no `migratedAt`, nothing written.
 */
function planRegistry(dir: string, rawValue: unknown, now: number, only?: ReadonlySet<string>): RegistryPlan {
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
			info.set(project.id, { labelsAdded: [], boardAdded: false, changed: false, legacy: false, seed: false });
			return project;
		}
		const rawEntry = rawById.get(project.id);
		const rawBoard = rawEntry?.board;
		const boardAdded = !isPlainObject(rawBoard);
		const metaV = readRawMetaVersion(dir, project.id);
		// an interrupted run already stamped `board.migratedAt` but never wrote the
		// board's meta.json: the board itself is still legacy and must be finished
		const registryMigrated = isPlainObject(rawBoard) && rawBoard.migratedAt !== undefined;
		const legacy =
			boardAdded || (metaV !== undefined ? metaV < BOARD_MIGRATION_VERSION : registryMigrated);
		// the item shape gate: a legacy board with no raw `status` field anywhere
		// (a mid-window board with pure-label items) has nothing to migrate and is
		// never seeded; an absent `board` config is still a pre-v3 project
		const anyItemHasStatus = legacy ? boardHasStatusItem(dir, project.id) : false;
		const seed = boardAdded || (legacy && anyItemHasStatus);
		const labelsAdded = seed
			? SEED_BOARD_LABELS.filter((label) => !project.labels.includes(label))
			: [];
		const labels = labelsAdded.length > 0 ? [...labelsAdded, ...project.labels] : project.labels;
		const board: BoardConfig = normalizeBoardConfig(
			boardAdded ? boardConfigFromColumns(project.columns) : rawBoard,
			project.board,
		);
		// `migratedAt` marks an actual migration: nothing is stamped when the item
		// shape gate decided there is nothing to migrate
		if (seed && board.migratedAt === undefined) board.migratedAt = now;
		const next: KanbanProject = { ...project, labels, board };
		const entryChanged = boardAdded || !jsonEqual(serializeProject(project), serializeProject(next));
		if (entryChanged) changed = true;
		info.set(project.id, { labelsAdded, boardAdded, changed: entryChanged, legacy, seed });
		return next;
	});
	// the global (all-projects) board config is carried through untouched: the
	// migration only ever rewrites project records, and a registry that holds a
	// `globalBoard` must not lose it to the re-serialisation
	const planned: ProjectsFile = { v: file.v, projects };
	if (file.globalBoard !== undefined) planned.globalBoard = file.globalBoard;
	return { file: planned, info, changed };
}

// ---------------------------------------------------------------------------
// Step 2 — one board
// ---------------------------------------------------------------------------

interface BoardStepResult {
	itemsChanged: number;
	statusesStripped: number;
	skipped: number;
	metaChanged: boolean;
	wrote: boolean;
}

/** The raw JSON of one item file (keeps fields we do not own, eg. an old `status`). */
function rawItemValue(file: string): Record<string, unknown> | undefined {
	const raw = readJsonFile<unknown>(file);
	return raw.ok && isPlainObject(raw.value) ? raw.value : undefined;
}

/**
 * True when any parseable item on the board still carries a raw `status` field
 * on disk (the item-shape gate: `normalizeItem` no longer produces one, so the
 * field has to be read from the file). Broken files are skipped, just like the
 * migration skips them.
 */
function boardHasStatusItem(dir: string, projectId: string): boolean {
	const paths = boardPaths(dir, projectId);
	const { items } = readBoardItems(dir, projectId);
	for (const item of items) {
		const raw = rawItemValue(itemFilePath(paths, item.number));
		if (raw !== undefined && Object.hasOwn(raw, "status")) return true;
	}
	return false;
}

/**
 * Migrate one board's items + meta. The caller holds the board lock (or passes
 * `dryRun`). `beforeWrite` runs once, right before the first write of the run
 * (it creates the backup), so a run that writes nothing creates no backup.
 *
 * `legacy` is the board's vintage and `seed` the item-shape-gated decision to
 * run the historical migration (see `planRegistry`): only a PRE-v3 board that a
 * `board` config was just derived for, or that still has a raw `status` field on
 * an item, gets seed labels and a state-label backfill (`migratedAt` + `meta.v
 * = 3` included). A board already on v3 keeps whatever labels its items carry —
 * a pure-label item stays pure-label, a label-less item stays label-less — and
 * only loses a `status` field if one is still there. A mid-window board (`seed`
 * false) writes no item, meta or registry byte.
 */
function migrateBoardFiles(
	dir: string,
	projectId: string,
	project: KanbanProject | null,
	now: number,
	dryRun: boolean,
	beforeWrite: () => void,
	legacy: boolean,
	seed: boolean,
): BoardStepResult {
	const paths = boardPaths(dir, projectId);
	const result: BoardStepResult = {
		itemsChanged: 0,
		statusesStripped: 0,
		skipped: 0,
		metaChanged: false,
		wrote: false,
	};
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
	const labelsAdded = seed ? SEED_BOARD_LABELS.filter((label) => !meta.labels.includes(label)) : [];
	const metaLabels = labelsAdded.length > 0 ? [...labelsAdded, ...meta.labels] : meta.labels;
	const rawColumns =
		isPlainObject(rawMetaValue) && Array.isArray(rawMetaValue.columns) ? rawMetaValue.columns : meta.columns;
	// `meta.v` is bumped to 3 and `migratedAt` is stamped only when this run
	// actually migrated the board (seed labels): a mid-window board with pure-label
	// items — or a board already on v3 that never needed it — keeps its meta
	// byte-identical and untouched
	const nextMeta: Record<string, unknown> = {
		v: seed ? Math.max(BOARD_MIGRATION_VERSION, meta.v) : meta.v,
		columns: rawColumns,
		labels: metaLabels,
		nextNumber: meta.nextNumber,
	};
	const migratedAt = meta.migratedAt ?? (seed ? now : undefined);
	if (migratedAt !== undefined) nextMeta.migratedAt = migratedAt;
	result.metaChanged = seed ? !jsonEqual(nextMeta, rawMetaValue) : false;

	// board-level order space: the legacy per-state order sequences collide once
	// every list shares one space (`Open` holds every item), which would make the
	// store's `finalize` re-space the whole board on the first later edit. Re-space
	// here with the same rule so the migrated board is already clean.
	const orderPlan = planBoardReindex(items);

	const writes: Array<{ item: KanbanItem; event: KanbanEvent; orderChanged: boolean }> = [];
	for (const item of items) {
		const file = itemFilePath(paths, item.number);
		const original = rawItemValue(file);
		// the legacy `status` lives in the RAW json only: `normalizeItem` no longer
		// produces it, so the backfill has to read it from disk
		const rawStatus = original !== undefined && Object.hasOwn(original, "status") ? original.status : undefined;
		const hasStatusField = original !== undefined && Object.hasOwn(original, "status");
		let labels = item.labels;
		// the state backfill is a HISTORICAL migration gated on the item shape: only
		// an item whose RAW json still carries a `status` field is backfilled — a
		// board already on v3 keeps the labels it has, and a label-less item with no
		// `status` (a mid-window board) is never minted a state label
		if (legacy && hasStatusField && !item.labels.some((label) => legacyIsStateLabel(label))) {
			const wanted = legacyStatusStateName(rawStatus) ?? LEGACY_DEFAULT_STATE;
			labels = withScopedLabel(item.labels, legacyStateLabel(wanted));
		}
		const labelsChanged = !jsonEqual(labels, item.labels);
		const order = orderPlan?.get(item.number) ?? item.order;
		const orderChanged = order !== item.order;
		if (!labelsChanged && !hasStatusField && !orderChanged) continue;
		if (hasStatusField) result.statusesStripped += 1;
		const next: KanbanItem = { ...item, labels, order, rev: item.rev + 1 };
		const patch: Record<string, [unknown, unknown]> = {};
		if (labelsChanged) patch.labels = [[...item.labels], [...labels]];
		writes.push({
			item: next,
			orderChanged,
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
		// keep every field we do not own exactly as it is on disk, extra fields
		// included — but the removed `status` field is dropped for good
		const original = rawItemValue(file);
		let out: unknown = entry.item;
		if (original) {
			const kept: Record<string, unknown> = { ...original };
			delete kept.status;
			kept.labels = entry.item.labels;
			if (entry.orderChanged) kept.order = entry.item.order;
			kept.rev = entry.item.rev;
			out = kept;
		}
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
			const plan = planRegistry(dir, raw.value, now);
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
			let statusesStripped = 0;
			let skipped = 0;
			for (const project of plan.file.projects) {
				const entry = plan.info.get(project.id);
				const paths = boardPaths(dir, project.id);
				let board: BoardStepResult;
				const legacy = entry?.legacy === true;
				const seed = entry?.seed === true;
				if (dryRun || !existsSync(paths.boardDir)) {
					board = migrateBoardFiles(dir, project.id, project, now, dryRun, () => {}, legacy, seed);
				} else {
					try {
						board = withBoardLock(paths.boardDir, () =>
							migrateBoardFiles(dir, project.id, project, now, false, ensureBackup, legacy, seed),
						);
					} catch (error) {
						return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
					}
				}
				itemsChanged += board.itemsChanged;
				statusesStripped += board.statusesStripped;
				skipped += board.skipped;
				const touched = board.wrote || (entry?.changed === true);
				reports.push({
					project: project.id,
					labelsAdded: entry?.labelsAdded ?? [],
					itemsChanged: board.itemsChanged,
					statusesStripped: board.statusesStripped,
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
					statusesStripped,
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
			const plan = planRegistry(dir, raw.value, now, new Set([projectId]));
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
			const legacy = entry?.legacy === true;
			const seed = entry?.seed === true;
			if (dryRun || !hasBoard) {
				board = migrateBoardFiles(dir, projectId, project, now, dryRun, () => {}, legacy, seed);
			} else {
				try {
					board = withBoardLock(paths.boardDir, () =>
						migrateBoardFiles(dir, projectId, project, now, false, ensureBackup, legacy, seed),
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
					statusesStripped: board.statusesStripped,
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
