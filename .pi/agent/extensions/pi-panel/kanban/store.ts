/**
 * kanban/store — the board kernel: one item per file under
 * `boards/<projectId>/items/<number>.json`, appended comments/events, a board
 * lock around every write and structured results instead of exceptions.
 *
 * Write path (all mutations):
 *   withBoardLock(boardDir) → read items + meta → validate → apply →
 *   atomic write (tmp + rename) → bump rev + 1 → append event → unlock.
 * Readers take no lock and never throw: a broken item file is reported in
 * `broken` and skipped, an item without labels keeps its item (it simply shows
 * up in the Open list only), and meta.json is rebuilt from the registry when
 * missing.
 *
 * Concurrency contract for update/move/claim/release/comment/link/parent/archive/delete:
 *   `expectedRev` — the item's `rev` must still equal it;
 *   `base`        — field-wise 3-way check: every field that is both patched
 *                   and present in `base` must still hold its old value.
 * A failure is `{ ok: false, error: { code: "conflict", current, fields } }`
 * with the current on-disk item, so the caller can re-apply the change.
 *
 * `delete` removes the item file plus its comment segments and records a
 * `delete` event; it refuses an item that is not archived unless `force: true`
 * (`not-archived`), clears references from other items (parent/link) and bumps
 * `nextNumber` so the removed number is never handed out again.
 *
 * Item `order` is a float inside its board: a new tail entry gets
 * `max(order) + ORDER_STEP`; when two neighbours end up closer than
 * ORDER_MIN_GAP the whole board is re-spaced to ORDER_STEP multiples. That
 * re-spacing repairs the storage layout and does NOT bump the siblings' `rev`.
 *
 * State and close (`archived`/`closedAt`) are two separate things, and there is
 * NO `status` field:
 *   · the state of an item is just its labels — `state::todo` / `state::doing` /
 *     `state::idea` / `state::done` are ordinary scoped labels (`withScopedLabel`
 *     keeps one label per scope, so a `state::*` label replaces the previous
 *     one); an item without any label is label-less and only shows in Open;
 *   · closing (archiving) is the Closed list: `archived` + `closedAt` are only
 *     touched by close/reopen (archiveItem, moveItemToList({archived}),
 *     updateItem({archived})); a `state::done` label never closes an item and a
 *     label change never moves `closedAt`.
 * `moveItemToList` is the one and only move primitive (label list, Open or
 * Closed).
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import {
	KanbanLockError,
	appendJsonl,
	boardPaths,
	commentFilePath,
	commentRotatedFilePath,
	itemFilePath,
	readJsonFile,
	readJsonl,
	resolveKanbanDir,
	withBoardLock,
	withProjectsLock,
	writeJsonAtomic,
	type BoardPaths,
} from "./io.ts";
import {
	ASSIGNEE_MAX_CHARS,
	ASSIGNEE_MAX_ITEMS,
	COMMENT_MAX_CHARS,
	DESCRIPTION_MAX_CHARS,
	KANBAN_VERSION,
	LABEL_MAX_CHARS,
	LABEL_MAX_ITEMS,
	LINK_TYPE_PATTERN,
	PROJECT_ID_PATTERN,
	TITLE_MAX_CHARS,
	canonicalScopedLabel,
	compareItems,
	dateValue,
	errorMessage,
	fail,
	finiteNumber,
	isStateLabel,
	itemKey,
	jsonEqual,
	labelScope,
	needsReindex,
	normalizeBoardMeta,
	normalizeComment,
	normalizeEvent,
	normalizeItem,
	normalizeItemLink,
	normalizeStringList,
	nonEmptyString,
	ok,
	positiveInt,
	reindexedOrders,
	resolveActor,
	tailOrder,
	touchParticipant,
	withScopedLabel,
	type ActorInput,
	type BoardMeta,
	type ColumnDef,
	type EventOp,
	type Fail,
	type ItemLink,
	type KanbanActor,
	type KanbanComment,
	type KanbanEvent,
	type KanbanItem,
	type KanbanProject,
	type Participant,
	type StoreResult,
} from "./model.ts";
import { findProject, listProjects, resolveColumns } from "./projects.ts";
import { migrateAllBoards } from "./migrate.ts";

/** How a mutation identifies itself; the actor falls back to env resolution. */
export interface MutationOptions {
	actor?: string | ActorInput | KanbanActor | null;
	base?: Record<string, unknown>;
	expectedRev?: number;
}

export interface CreateItemInput {
	title: string;
	description?: string;
	order?: number;
	assignees?: readonly string[];
	labels?: readonly string[];
	weight?: number | null;
	startDate?: string | null;
	dueDate?: string | null;
	parent?: number | null;
	links?: readonly ItemLink[];
}

export interface ItemPatch {
	title?: string;
	description?: string;
	order?: number;
	assignees?: readonly string[];
	labels?: readonly string[];
	weight?: number | null;
	startDate?: string | null;
	dueDate?: string | null;
	archived?: boolean;
}

export interface MoveOptions extends MutationOptions {
	/** explicit position in the board's order space */
	order?: number;
}

export interface ArchiveOptions extends MutationOptions {
	archived?: boolean;
}

export interface DeleteItemOptions extends MutationOptions {
	/** delete an item that is not archived (closed) yet */
	force?: boolean;
}

/** One other item whose reference to the deleted item was cleared. */
export interface CleanedReference {
	number: number;
	/** the deleted item's number, when it was this item's `parent` */
	parent?: number;
	/** links pointing at the deleted item that were removed */
	links?: ItemLink[];
}

export interface UnlinkInput {
	/** omit to drop every link to `item` */
	type?: string;
	item: number;
}

export interface BrokenItemRecord {
	file: string;
	number?: number;
	reason: string;
}

export interface BoardItemsRead {
	items: KanbanItem[];
	broken: BrokenItemRecord[];
}

const PATCHABLE_FIELDS = [
	"title",
	"description",
	"order",
	"assignees",
	"labels",
	"weight",
	"startDate",
	"dueDate",
	"archived",
] as const;
const MOVE_TO_LIST_FIELDS = ["labels", "archived", "order", "closedAt"] as const;

// ---------------------------------------------------------------------------
// Locked read-path helpers
// ---------------------------------------------------------------------------

function readItemFiles(paths: BoardPaths): Array<{ number: number; file: string }> {
	let names: string[];
	try {
		names = readdirSync(paths.itemsDir);
	} catch {
		return [];
	}
	const out: Array<{ number: number; file: string }> = [];
	for (const name of names) {
		const match = /^(\d+)\.json$/.exec(name);
		if (!match) continue;
		const number = Number.parseInt(match[1], 10);
		if (!Number.isSafeInteger(number) || number <= 0) continue;
		out.push({ number, file: itemFilePath(paths, number) });
	}
	out.sort((a, b) => a.number - b.number);
	return out;
}

/** Every parseable item of a board, plus the files that could not be parsed. */
export function readBoardItems(root: string, projectId: string): BoardItemsRead {
	const dir = resolveKanbanDir(root);
	const paths = boardPaths(dir, projectId);
	const items: KanbanItem[] = [];
	const broken: BrokenItemRecord[] = [];
	for (const entry of readItemFiles(paths)) {
		const read = readJsonFile<unknown>(entry.file);
		if (!read.ok) {
			broken.push({
				file: entry.file,
				number: entry.number,
				reason: read.reason === "missing" ? "missing" : read.message,
			});
			continue;
		}
		const item = normalizeItem(read.value, { project: projectId, number: entry.number });
		if (!item) {
			broken.push({ file: entry.file, number: entry.number, reason: "not a JSON object" });
			continue;
		}
		items.push(item);
	}
	items.sort(compareItems);
	return { items, broken };
}

/** All items of a board, archived ones included unless `includeArchived: false`. */
export function listItems(
	root: string,
	projectId: string,
	opts: { includeArchived?: boolean } = {},
): KanbanItem[] {
	const { items } = readBoardItems(root, projectId);
	if (opts.includeArchived === false) return items.filter((item) => item.archived !== true);
	return items;
}

export function getItem(root: string, projectId: string, number: number): KanbanItem | null {
	const target = positiveInt(number);
	if (target === undefined) return null;
	const dir = resolveKanbanDir(root);
	const paths = boardPaths(dir, projectId);
	const read = readJsonFile<unknown>(itemFilePath(paths, target));
	if (!read.ok) return null;
	return normalizeItem(read.value, { project: projectId, number: target });
}

interface BoardContext {
	root: string;
	projectId: string;
	paths: BoardPaths;
	project: KanbanProject | null;
	meta: BoardMeta;
	columns: ColumnDef[];
}

function loadBoardContext(root: string, projectId: string, paths: BoardPaths): BoardContext {
	const project = findProject(root, projectId) ?? null;
	const columns = resolveColumns(project);
	const labels = project?.labels ?? [];
	const read = readJsonFile<unknown>(paths.metaFile);
	const meta = normalizeBoardMeta(read.ok ? read.value : null, {
		columns,
		labels,
		nextNumber: read.ok ? 1 : maxItemNumber(paths) + 1,
	});
	// A registered project declares its columns in the registry (the project
	// settings own them); meta.json only caches labels/nextNumber for it. An
	// unregistered board keeps whatever columns its meta.json has.
	if (project) meta.columns = columns;
	return {
		root,
		projectId,
		paths,
		project,
		meta,
		columns: meta.columns,
	};
}

function maxItemNumber(paths: BoardPaths): number {
	let max = 0;
	for (const entry of readItemFiles(paths)) if (entry.number > max) max = entry.number;
	return max;
}

/** The board's own meta.json view, falling back to the registry / defaults. */
export function readBoardMeta(root: string, projectId: string): BoardMeta {
	const dir = resolveKanbanDir(root);
	const paths = boardPaths(dir, projectId);
	return loadBoardContext(dir, projectId, paths).meta;
}

/**
 * The columns a board resolves to right now: the registry owns a registered
 * project's columns (`meta.json` only caches labels/nextNumber), and an
 * unregistered board falls back to whatever its `meta.json` has.
 */
export function boardColumns(root: string, projectId: string): ColumnDef[] {
	return readBoardMeta(root, projectId).columns;
}

function writeMeta(paths: BoardPaths, meta: BoardMeta): void {
	writeJsonAtomic(paths.metaFile, meta);
}

function writeItem(paths: BoardPaths, item: KanbanItem): void {
	writeJsonAtomic(itemFilePath(paths, item.number), item);
}

function appendEvent(paths: BoardPaths, event: KanbanEvent): void {
	appendJsonl(paths.eventsFile, event, { rotatedPath: paths.eventsRotatedFile });
}

function mutationActor(actor: MutationOptions["actor"]): KanbanActor {
	return resolveActor({ explicit: actor ?? null }, "agent");
}

/** Wrap one board mutation: take the board lock, make the directories, run, structure errors. */
function mutate<T extends object>(
	root: string,
	projectId: string,
	fn: (paths: BoardPaths, ctx: BoardContext) => StoreResult<T>,
): StoreResult<T> {
	if (!PROJECT_ID_PATTERN.test(projectId)) return fail("invalid", `invalid project id: ${projectId}`);
	const dir = resolveKanbanDir(root);
	const paths = boardPaths(dir, projectId);
	try {
		return withBoardLock(paths.boardDir, () => {
			mkdirSync(paths.itemsDir, { recursive: true });
			mkdirSync(paths.commentsDir, { recursive: true });
			return fn(paths, loadBoardContext(dir, projectId, paths));
		});
	} catch (error) {
		return fail(error instanceof KanbanLockError ? "lock" : "io", errorMessage(error));
	}
}

// ---------------------------------------------------------------------------
// Conflict checks and patching
// ---------------------------------------------------------------------------

/**
 * Run the optimistic-concurrency guards before a write: `expectedRev` must match
 * the item's rev, and every field that is both patched and present in `base`
 * must still hold its old value. Returns the conflict (with the current item)
 * or null when the write may proceed.
 */
function checkConcurrency(
	current: KanbanItem,
	fields: readonly string[],
	opts: { base?: Record<string, unknown>; expectedRev?: number },
): Fail | null {
	const key = itemKey(current.project, current.number);
	if (opts.expectedRev !== undefined) {
		if (!Number.isFinite(opts.expectedRev)) return fail("invalid", "expectedRev must be a number");
		if (current.rev !== opts.expectedRev) {
			return fail("conflict", `item ${key} is at rev ${current.rev}, not ${opts.expectedRev}`, {
				current,
				fields: ["rev"],
			});
		}
	}
	const base = opts.base;
	if (!base || typeof base !== "object" || Array.isArray(base)) return null;
	const record = current as unknown as Record<string, unknown>;
	const conflicts: string[] = [];
	for (const field of fields) {
		if (!Object.hasOwn(base, field)) continue;
		if (!jsonEqual(record[field], base[field])) conflicts.push(field);
	}
	if (conflicts.length === 0) return null;
	return fail("conflict", `item ${key} changed since base`, { current, fields: conflicts });
}

function closedAtFor(
	current: KanbanItem,
	archived: boolean,
	now: number,
): number | null {
	// `closedAt` is the close (archive) stamp: set when an item is closed, cleared
	// when it is reopened. Status / label / order changes never touch it.
	void current;
	return archived ? now : null;
}

type PatchOutcome =
	| { ok: true; item: KanbanItem; changes: Record<string, [unknown, unknown]>; note?: string }
	| Fail;

/**
 * Keep exactly the LAST label of every scope (`state::todo`, `state::doing` →
 * `state::doing`; `priority::low`, `priority::high` → `priority::high`); unscoped
 * labels are kept as they are. Every scoped label is written in its canonical
 * lowercase form (`state::Doing` → `state::doing`, `Priority::High` →
 * `priority::high`).
 */
function dedupeScopedLabels(labels: readonly string[]): string[] {
	const lastByScope = new Map<string, string>();
	for (const label of labels) {
		const scope = labelScope(label);
		if (scope !== undefined) lastByScope.set(scope.toLowerCase(), label);
	}
	const out: string[] = [];
	const emitted = new Set<string>();
	for (const label of labels) {
		const scope = labelScope(label);
		if (scope === undefined) {
			out.push(label);
			continue;
		}
		const key = scope.toLowerCase();
		if (emitted.has(key)) continue;
		if (lastByScope.get(key) !== label) continue;
		emitted.add(key);
		out.push(canonicalScopedLabel(label));
	}
	return out;
}

/**
 * Apply a loose field patch to an item; illegal values fail, unchanged values are skipped.
 *
 * Labels: scoped labels are mutually exclusive, so the last label of a scope
 * wins (`state::todo`, `state::doing` → `state::doing`) and is written in its
 * canonical lowercase form. There is no state whitelist and no `status` field:
 * `state::*` is an ordinary scoped label.
 */
function applyItemPatch(current: KanbanItem, patch: Record<string, unknown>, now: number): PatchOutcome {
	const next: KanbanItem = {
		...current,
		assignees: [...current.assignees],
		participants: current.participants.map((participant) => ({ ...participant })),
		labels: [...current.labels],
		links: current.links.map((link) => ({ ...link })),
	};
	const changes: Record<string, [unknown, unknown]> = {};
	const notes: string[] = [];
	const record = (field: string, before: unknown, after: unknown): void => {
		changes[field] = [before, after];
	};

	if (patch.title !== undefined) {
		if (typeof patch.title !== "string") return fail("invalid", "title must be a string");
		const title = patch.title.trim();
		if (title.length === 0) return fail("invalid", "title can not be empty");
		if (title.length > TITLE_MAX_CHARS) {
			return fail("invalid", `title must be at most ${TITLE_MAX_CHARS} characters`);
		}
		if (title !== next.title) {
			record("title", next.title, title);
			next.title = title;
		}
	}
	if (patch.description !== undefined) {
		if (typeof patch.description !== "string") return fail("invalid", "description must be a string");
		if (patch.description.length > DESCRIPTION_MAX_CHARS) {
			return fail("invalid", `description must be at most ${DESCRIPTION_MAX_CHARS} characters`);
		}
		if (patch.description !== next.description) {
			record("description", next.description, patch.description);
			next.description = patch.description;
		}
	}
	if (patch.order !== undefined) {
		const order = finiteNumber(patch.order);
		if (order === undefined) return fail("invalid", "order must be a finite number");
		if (order !== next.order) {
			record("order", next.order, order);
			next.order = order;
		}
	}
	if (patch.assignees !== undefined) {
		if (!Array.isArray(patch.assignees)) return fail("invalid", "assignees must be an array of strings");
		const assignees = normalizeStringList(patch.assignees, {
			maxItems: ASSIGNEE_MAX_ITEMS,
			maxChars: ASSIGNEE_MAX_CHARS,
		});
		if (!jsonEqual(assignees, next.assignees)) {
			record("assignees", [...next.assignees], assignees);
			next.assignees = assignees;
		}
	}
	if (patch.labels !== undefined) {
		if (!Array.isArray(patch.labels)) return fail("invalid", "labels must be an array of strings");
		const incoming = normalizeStringList(patch.labels, {
			maxItems: LABEL_MAX_ITEMS,
			maxChars: LABEL_MAX_CHARS,
		});
		// scoped labels are mutually exclusive: the last label of a scope wins (lenient)
		const labels = dedupeScopedLabels(incoming);
		if (labels.length < incoming.length) {
			notes.push("scoped labels are exclusive: kept the last label of each scope");
		}
		if (!jsonEqual(labels, next.labels)) {
			record("labels", [...next.labels], labels);
			next.labels = labels;
		}
	}
	if (Object.hasOwn(patch, "weight") && patch.weight !== undefined) {
		if (patch.weight === null) {
			if (next.weight !== undefined) {
				record("weight", next.weight, null);
				delete next.weight;
			}
		} else {
			const weight = finiteNumber(patch.weight);
			if (weight === undefined) return fail("invalid", "weight must be a finite number or null");
			if (weight !== next.weight) {
				record("weight", next.weight ?? null, weight);
				next.weight = weight;
			}
		}
	}
	for (const field of ["startDate", "dueDate"] as const) {
		if (!Object.hasOwn(patch, field) || patch[field] === undefined) continue;
		const raw = patch[field];
		if (raw === null) {
			if (next[field] !== undefined) {
				record(field, next[field], null);
				delete next[field];
			}
			continue;
		}
		const value = dateValue(raw);
		if (value === undefined) {
			return fail("invalid", `${field} must be a real YYYY-MM-DD date or null`);
		}
		if (value !== next[field]) {
			record(field, next[field] ?? null, value);
			next[field] = value;
		}
	}
	if (patch.archived !== undefined) {
		if (typeof patch.archived !== "boolean") return fail("invalid", "archived must be a boolean");
		const before = next.archived === true;
		if (patch.archived !== before) {
			record("archived", before, patch.archived);
			if (patch.archived) next.archived = true;
			else delete next.archived;
			const closedAt = closedAtFor(next, patch.archived, now);
			if (closedAt !== next.closedAt) {
				record("closedAt", next.closedAt, closedAt);
				next.closedAt = closedAt;
			}
		}
	}
	const outcome: PatchOutcome = { ok: true, item: next, changes };
	if (notes.length > 0) outcome.note = notes.join("; ");
	return outcome;
}

// ---------------------------------------------------------------------------
// Order re-spacing and the shared write tail
// ---------------------------------------------------------------------------

/**
 * New orders for a board that needs re-spacing, keyed by item number; null when
 * it does not. Exported so the v3 migration re-spaces with the very same rule
 * (a migrated board is already order-clean and the next edit does not re-space
 * it again).
 */
export function planBoardReindex(boardItems: readonly KanbanItem[]): Map<number, number> | null {
	if (boardItems.length < 2) return null;
	const sorted = [...boardItems].sort(compareItems);
	if (!needsReindex(sorted)) return null;
	const orders = reindexedOrders(sorted);
	const plan = new Map<number, number>();
	sorted.forEach((item, index) => plan.set(item.number, orders[index]));
	return plan;
}

interface FinalizeInput {
	paths: BoardPaths;
	/** on-disk items before this change (the mutated item may appear updated inside) */
	allItems: readonly KanbanItem[];
	next: KanbanItem;
	op: EventOp;
	patch: Record<string, [unknown, unknown]>;
	actor: KanbanActor;
	now: number;
	/** meta written before the item (create bumps nextNumber first) */
	metaFirst?: BoardMeta;
}

/** Write the item (+ re-spaced board siblings), append the event, return the final item. */
function finalize(input: FinalizeInput): KanbanItem {
	let next = input.next;
	// one order space per board: every list of the board shares it (Open holds
	// every non-archived item), so a collision anywhere in the board is re-spaced
	const boardItems = input.allItems.filter((item) => item.number !== next.number).concat([next]);
	const plan = planBoardReindex(boardItems);
	const siblings: KanbanItem[] = [];
	if (plan) {
		for (const item of boardItems) {
			const target = plan.get(item.number);
			if (target === undefined || item.order === target) continue;
			if (item.number === next.number) {
				const before = input.patch.order ? input.patch.order[0] : item.order;
				next = { ...next, order: target };
				input.patch.order = [before, target];
				continue;
			}
			siblings.push({ ...item, order: target });
		}
	}
	if (input.metaFirst) writeMeta(input.paths, input.metaFirst);
	writeItem(input.paths, next);
	for (const sibling of siblings) writeItem(input.paths, sibling);
	appendEvent(input.paths, {
		v: KANBAN_VERSION,
		ts: input.now,
		actor: input.actor,
		item: next.number,
		op: input.op,
		patch: input.patch,
		rev: next.rev,
	});
	return next;
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------

/** Create an item: number from `meta.nextNumber` (bumped under the lock), tail order. */
export function createItem(
	root: string,
	projectId: string,
	input: CreateItemInput,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem; note?: string }> {
	return mutate(root, projectId, (paths, ctx) => {
		const raw = (input ?? {}) as CreateItemInput & { status?: unknown };
		const title = typeof raw.title === "string" ? raw.title.trim() : "";
		if (title.length === 0) return fail("invalid", "title is required");
		if (title.length > TITLE_MAX_CHARS) {
			return fail("invalid", `title must be at most ${TITLE_MAX_CHARS} characters`);
		}
		const description = raw.description ?? "";
		if (typeof description !== "string") return fail("invalid", "description must be a string");
		if (description.length > DESCRIPTION_MAX_CHARS) {
			return fail("invalid", `description must be at most ${DESCRIPTION_MAX_CHARS} characters`);
		}
		let orderInput: number | undefined;
		if (raw.order !== undefined) {
			orderInput = finiteNumber(raw.order);
			if (orderInput === undefined) return fail("invalid", "order must be a finite number");
		}
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const { items } = readBoardItems(ctx.root, projectId);
		if (raw.status !== undefined) {
			return fail(
				"invalid",
				"status was removed: an item's state is its `state::*` label — pass `labels` instead",
			);
		}
		const incomingLabels = normalizeStringList(raw.labels, {
			maxItems: LABEL_MAX_ITEMS,
			maxChars: LABEL_MAX_CHARS,
		});
		const notes: string[] = [];
		// scoped labels are exclusive here too: the last label of a scope wins
		const labels = dedupeScopedLabels(incomingLabels);
		if (labels.length < incomingLabels.length) {
			notes.push("scoped labels are exclusive: kept the last label of each scope");
		}
		// no state is forced: an item without a `state::*` label stays label-less
		// (it shows up in the Open list only) until somebody adds one
		const order = orderInput ?? tailOrder(items);

		// the number is allocated inside the lock; a leftover file is skipped, never overwritten
		let number = ctx.meta.nextNumber;
		while (existsSync(itemFilePath(paths, number))) number += 1;

		const blank: KanbanItem = {
			v: KANBAN_VERSION,
			number,
			project: projectId,
			title: "",
			description: "",
			order,
			assignees: [],
			participants: [],
			labels: [],
			links: [],
			comments: 0,
			createdBy: actor,
			createdAt: now,
			updatedBy: actor,
			updatedAt: now,
			closedAt: null,
			rev: 0,
		};
		const outcome = applyItemPatch(
			blank,
			{
				title,
				description,
				labels,
				assignees: raw.assignees,
				weight: raw.weight === undefined || raw.weight === null ? undefined : raw.weight,
				startDate: raw.startDate === undefined || raw.startDate === null ? undefined : raw.startDate,
				dueDate: raw.dueDate === undefined || raw.dueDate === null ? undefined : raw.dueDate,
			},
			now,
		);
		if (!outcome.ok) return outcome;
		const next: KanbanItem = {
			...outcome.item,
			order,
			participants: touchParticipant([], actor, now),
			rev: 1,
			createdBy: actor,
			updatedBy: actor,
			createdAt: now,
			updatedAt: now,
			closedAt: null,
		};
		if (raw.links !== undefined) {
			next.links = normalizeItemLinkList(raw.links, number);
		}
		if (raw.parent !== undefined && raw.parent !== null) {
			const parent = positiveInt(raw.parent);
			if (parent === undefined) return fail("invalid", "parent must be a positive item number");
			if (parent === number) return fail("cycle", "an item can not be its own parent");
			if (!items.some((item) => item.number === parent) && !existsSync(itemFilePath(paths, parent))) {
				return fail("not-found", `parent item ${itemKey(projectId, parent)} not found`);
			}
			next.parent = parent;
		} else if (raw.parent === null) {
			delete next.parent;
		}

		const patch: Record<string, [unknown, unknown]> = {
			title: [null, next.title],
			order: [null, next.order],
		};
		if (next.description.length > 0) patch.description = [null, next.description];
		if (next.assignees.length > 0) patch.assignees = [null, [...next.assignees]];
		if (next.labels.length > 0) patch.labels = [null, [...next.labels]];
		if (next.weight !== undefined) patch.weight = [null, next.weight];
		if (next.startDate !== undefined) patch.startDate = [null, next.startDate];
		if (next.dueDate !== undefined) patch.dueDate = [null, next.dueDate];
		if (next.parent !== undefined) patch.parent = [null, next.parent];
		if (next.links.length > 0) patch.links = [null, next.links.map((link) => ({ ...link }))];

		const final = finalize({
			paths,
			allItems: items,
			next,
			op: "create",
			patch,
			actor,
			now,
			metaFirst: { ...ctx.meta, nextNumber: number + 1 },
		});
		const note = [...notes, outcome.note].filter((entry): entry is string => entry !== undefined).join("; ");
		return note.length > 0 ? ok({ item: final, note }) : ok({ item: final });
	});
}

function normalizeItemLinkList(value: unknown, self: number): ItemLink[] {
	if (!Array.isArray(value)) return [];
	const links: ItemLink[] = [];
	const seen = new Set<string>();
	for (const entry of value) {
		const link = normalizeItemLink(entry);
		if (!link || link.item === self) continue;
		const key = `${link.type}:${link.item}`;
		if (seen.has(key)) continue;
		seen.add(key);
		links.push(link);
	}
	return links;
}

/** Patch item fields; `base`/`expectedRev` guard against a stale read. */
export function updateItem(
	root: string,
	projectId: string,
	number: number,
	patch: ItemPatch,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem; note?: string }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const rawPatch = (patch ?? {}) as Record<string, unknown>;
		if (rawPatch.status !== undefined) {
			return fail(
				"invalid",
				"status was removed: an item's state is its `state::*` label — patch `labels` instead",
			);
		}
		const patchedFields = PATCHABLE_FIELDS.filter(
			(field) => Object.hasOwn(rawPatch, field) && rawPatch[field] !== undefined,
		);
		if (patchedFields.length === 0) return fail("invalid", "no patchable fields supplied");
		const conflict = checkConcurrency(current, patchedFields, opts);
		if (conflict) return conflict;
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const outcome = applyItemPatch(current, rawPatch, now);
		if (!outcome.ok) return outcome;
		const changedFields = Object.keys(outcome.changes);
		if (changedFields.length === 0) return ok({ item: current });
		const next: KanbanItem = {
			...outcome.item,
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		const final = finalize({
			paths,
			allItems: items,
			next,
			op: eventOpFor(outcome.changes),
			patch: outcome.changes,
			actor,
			now,
		});
		return outcome.note !== undefined ? ok({ item: final, note: outcome.note }) : ok({ item: final });
	});
}

/**
 * The event op a change set is logged under: a label/order/close-stamp change is
 * a `move`, a close/reopen is an `archive`, anything else is an `update`. No new
 * op is ever invented, so old readers keep every event.
 */
function eventOpFor(changes: Record<string, [unknown, unknown]>): EventOp {
	const fields = Object.keys(changes);
	if (fields.length === 0) return "update";
	const moveLike = (field: string): boolean =>
		field === "labels" || field === "order" || field === "closedAt";
	if (fields.every(moveLike)) return "move";
	if (fields.every((field) => field === "archived" || field === "closedAt")) return "archive";
	return "update";
}

/** What `moveItemToList` changes: a label (list), the archive (close/open) state, a position. */
export interface MoveToListInput {
	/** target label full name (`state::doing`, `priority::high`); a `state::` label reopens the item */
	label?: string;
	/** true = close (archived), false = reopen, undefined = leave as is */
	archived?: boolean;
	/** explicit position; default: the item keeps its current order */
	order?: number;
}

const DELETE_GUARD_FIELDS = [...PATCHABLE_FIELDS, "parent", "comments", "links"];

/**
 * Move an item onto one board list in a single write: one rev bump, one event.
 * This is the ONE move primitive: an item's state is a label, so moving it onto
 * a state list IS applying that `state::*` label.
 *
 *   any label              applied with `withScopedLabel` (same-scope exclusivity
 *                          and canonical spelling: `state::doing` replaces
 *                          `state::todo`). A `state::*` label additionally
 *                          reopens the item (`archived: false`) unless `archived`
 *                          says otherwise — dragging a card out of the Closed
 *                          list back onto a state list reopens it.
 *   `archived: true/false` close (stamps `closedAt`) / reopen (clears it), labels
 *                          untouched.
 *   both given             combined exactly as given.
 *
 * There is no state whitelist: `state::anything` is a valid label.
 */
export function moveItemToList(
	root: string,
	projectId: string,
	number: number,
	input: MoveToListInput,
	opts: MoveOptions = {},
): StoreResult<{ item: KanbanItem; note?: string }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	const raw = (input ?? {}) as MoveToListInput;
	const labelInput = raw.label === undefined ? undefined : nonEmptyString(raw.label);
	if (raw.label !== undefined && !labelInput) return fail("invalid", "label must be a non-empty string");
	if (labelInput && labelInput.length > LABEL_MAX_CHARS) {
		return fail("invalid", `label must be at most ${LABEL_MAX_CHARS} characters`);
	}
	if (raw.archived !== undefined && typeof raw.archived !== "boolean") {
		return fail("invalid", "archived must be a boolean");
	}
	const orderInput = raw.order ?? opts.order;
	let givenOrder: number | undefined;
	if (orderInput !== undefined) {
		givenOrder = finiteNumber(orderInput);
		if (givenOrder === undefined) return fail("invalid", "order must be a finite number");
	}
	if (labelInput === undefined && raw.archived === undefined && givenOrder === undefined) {
		return fail("invalid", "nothing to move: pass a label, archived or an order");
	}
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, MOVE_TO_LIST_FIELDS, opts);
		if (conflict) return conflict;
		let labels = [...current.labels];
		let wantArchived = raw.archived;
		if (labelInput !== undefined) {
			labels = withScopedLabel(labels, labelInput);
			// landing on a state list takes the card out of the Closed list
			if (wantArchived === undefined && isStateLabel(labelInput)) wantArchived = false;
		}
		const wasArchived = current.archived === true;
		const nextArchived = wantArchived === undefined ? wasArchived : wantArchived;
		const now = Date.now();
		const closedAt = nextArchived === wasArchived ? current.closedAt : closedAtFor(current, nextArchived, now);
		// one order space per board: a move keeps the item's order unless one is given
		const order = givenOrder ?? current.order;
		if (
			jsonEqual(labels, current.labels) &&
			order === current.order &&
			nextArchived === wasArchived &&
			closedAt === current.closedAt
		) {
			return ok({ item: current });
		}
		const actor = mutationActor(opts.actor);
		const next: KanbanItem = {
			...current,
			labels,
			order,
			closedAt,
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		if (nextArchived) next.archived = true;
		else delete next.archived;
		const patch: Record<string, [unknown, unknown]> = {};
		if (!jsonEqual(current.labels, labels)) patch.labels = [[...current.labels], [...labels]];
		if (order !== current.order) patch.order = [current.order, order];
		if (nextArchived !== wasArchived) patch.archived = [wasArchived, nextArchived];
		if (closedAt !== current.closedAt) patch.closedAt = [current.closedAt, closedAt];
		const final = finalize({
			paths,
			allItems: items,
			next,
			op: eventOpFor(patch),
			patch,
			actor,
			now,
		});
		if (wasArchived && !nextArchived) {
			const why = labelInput !== undefined && isStateLabel(labelInput)
				? "moved out of the Closed list onto a state list"
				: "reopened";
			return ok({ item: final, note: `${why} (reopened)` });
		}
		return ok({ item: final });
	});
}

/** Take the item: the actor joins `assignees` and is recorded as a participant. */
export function claimItem(
	root: string,
	projectId: string,
	number: number,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, ["assignees"], opts);
		if (conflict) return conflict;
		const actor = mutationActor(opts.actor);
		if (current.assignees.includes(actor.id)) return ok({ item: current });
		const now = Date.now();
		const next: KanbanItem = {
			...current,
			assignees: [...current.assignees, actor.id],
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		const patch: Record<string, [unknown, unknown]> = {
			assignees: [[...current.assignees], [...next.assignees]],
		};
		const final = finalize({ paths, allItems: items, next, op: "claim", patch, actor, now });
		return ok({ item: final });
	});
}

/** Give the item up: the actor leaves `assignees` (still a participant). */
export function releaseItem(
	root: string,
	projectId: string,
	number: number,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, ["assignees"], opts);
		if (conflict) return conflict;
		const actor = mutationActor(opts.actor);
		if (!current.assignees.includes(actor.id)) return ok({ item: current });
		const now = Date.now();
		const next: KanbanItem = {
			...current,
			assignees: current.assignees.filter((id) => id !== actor.id),
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		const patch: Record<string, [unknown, unknown]> = {
			assignees: [[...current.assignees], [...next.assignees]],
		};
		const final = finalize({ paths, allItems: items, next, op: "release", patch, actor, now });
		return ok({ item: final });
	});
}

/** Append one comment to `comments/<number>.jsonl` and bump the item's counter. */
export function addComment(
	root: string,
	projectId: string,
	number: number,
	body: string,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem; comment: KanbanComment }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	const text = typeof body === "string" ? body : "";
	if (text.trim().length === 0) return fail("invalid", "comment body can not be empty");
	if (text.length > COMMENT_MAX_CHARS) {
		return fail("invalid", `comment body must be at most ${COMMENT_MAX_CHARS} characters`);
	}
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, ["comments"], opts);
		if (conflict) return conflict;
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const comment: KanbanComment = { v: KANBAN_VERSION, ts: now, actor, body: text };
		appendJsonl(commentFilePath(paths, target), comment, {
			rotatedPath: commentRotatedFilePath(paths, target),
		});
		const next: KanbanItem = {
			...current,
			comments: current.comments + 1,
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		const patch: Record<string, [unknown, unknown]> = { comments: [current.comments, next.comments] };
		const final = finalize({ paths, allItems: items, next, op: "comment", patch, actor, now });
		return ok({ item: final, comment });
	});
}

/** Comments of one item, oldest first (rotated segment first, then the live file). */
export function listComments(root: string, projectId: string, number: number): KanbanComment[] {
	const target = positiveInt(number);
	if (target === undefined) return [];
	const dir = resolveKanbanDir(root);
	const paths = boardPaths(dir, projectId);
	const comments: KanbanComment[] = [];
	for (const file of [commentRotatedFilePath(paths, target), commentFilePath(paths, target)]) {
		for (const entry of readJsonl(file)) {
			const comment = normalizeComment(entry);
			if (comment) comments.push(comment);
		}
	}
	return comments;
}

export function linkItems(
	root: string,
	projectId: string,
	number: number,
	link: ItemLink,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	const parsed = normalizeItemLink(link);
	if (!parsed) {
		return fail("invalid", "link must be {type, item} with a lowercase type and a positive item number");
	}
	if (parsed.item === target) return fail("invalid", "an item can not link to itself");
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, ["links"], opts);
		if (conflict) return conflict;
		if (current.links.some((existing) => existing.type === parsed.type && existing.item === parsed.item)) {
			return ok({ item: current });
		}
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const next: KanbanItem = {
			...current,
			links: [...current.links.map((existing) => ({ ...existing })), parsed],
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		const patch: Record<string, [unknown, unknown]> = {
			links: [current.links.map((existing) => ({ ...existing })), next.links.map((existing) => ({ ...existing }))],
		};
		const final = finalize({ paths, allItems: items, next, op: "link", patch, actor, now });
		return ok({ item: final });
	});
}

export function unlinkItems(
	root: string,
	projectId: string,
	number: number,
	link: UnlinkInput,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	const other = positiveInt(link?.item);
	if (other === undefined) return fail("invalid", "link.item must be a positive item number");
	const type = link?.type === undefined ? undefined : nonEmptyString(link.type)?.toLowerCase();
	if (link?.type !== undefined && (!type || !LINK_TYPE_PATTERN.test(type))) {
		return fail("invalid", "link.type must be a short lowercase word");
	}
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, ["links"], opts);
		if (conflict) return conflict;
		const kept = current.links.filter((existing) =>
			type === undefined ? existing.item !== other : !(existing.type === type && existing.item === other),
		);
		if (kept.length === current.links.length) return ok({ item: current });
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const next: KanbanItem = {
			...current,
			links: kept.map((existing) => ({ ...existing })),
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		const patch: Record<string, [unknown, unknown]> = {
			links: [current.links.map((existing) => ({ ...existing })), next.links.map((existing) => ({ ...existing }))],
		};
		const final = finalize({ paths, allItems: items, next, op: "unlink", patch, actor, now });
		return ok({ item: final });
	});
}

/** Walk the parent chain from `parent`; true when it reaches `number`. */
function wouldCycle(items: readonly KanbanItem[], number: number, parent: number): boolean {
	const byNumber = new Map(items.map((item) => [item.number, item] as const));
	let cursor: number | undefined = parent;
	const seen = new Set<number>();
	while (cursor !== undefined && !seen.has(cursor)) {
		if (cursor === number) return true;
		seen.add(cursor);
		cursor = byNumber.get(cursor)?.parent;
	}
	return false;
}

/** Set or clear an item's parent, refusing a cycle or a parent that does not exist. */
export function setParent(
	root: string,
	projectId: string,
	number: number,
	parent: number | null,
	opts: MutationOptions = {},
): StoreResult<{ item: KanbanItem }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	if (parent !== null && positiveInt(parent) === undefined) {
		return fail("invalid", "parent must be a positive item number or null");
	}
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, ["parent"], opts);
		if (conflict) return conflict;
		if (parent !== null) {
			if (parent === target) return fail("cycle", "an item can not be its own parent");
			if (!items.some((item) => item.number === parent)) {
				return fail("not-found", `parent item ${itemKey(projectId, parent)} not found`);
			}
			if (wouldCycle(items, target, parent)) {
				return fail(
					"cycle",
					`setting ${itemKey(projectId, parent)} as parent of ${itemKey(projectId, target)} would create a cycle`,
				);
			}
		}
		const before = current.parent ?? null;
		if (before === parent) return ok({ item: current });
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const next: KanbanItem = {
			...current,
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		if (parent === null) delete next.parent;
		else next.parent = parent;
		const patch: Record<string, [unknown, unknown]> = { parent: [before, parent] };
		const final = finalize({ paths, allItems: items, next, op: "parent", patch, actor, now });
		return ok({ item: final });
	});
}

/** Archive (default) or restore an item; archived items drop out of board views. */
export function archiveItem(
	root: string,
	projectId: string,
	number: number,
	opts: ArchiveOptions = {},
): StoreResult<{ item: KanbanItem }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	const wantArchived = opts.archived ?? true;
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		const conflict = checkConcurrency(current, ["archived"], opts);
		if (conflict) return conflict;
		const before = current.archived === true;
		if (before === wantArchived) return ok({ item: current });
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const closedAt = closedAtFor(current, wantArchived, now);
		const next: KanbanItem = {
			...current,
			closedAt,
			participants: touchParticipant(current.participants, actor, now),
			rev: current.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		if (wantArchived) next.archived = true;
		else delete next.archived;
		const patch: Record<string, [unknown, unknown]> = { archived: [before, wantArchived] };
		if (closedAt !== current.closedAt) patch.closedAt = [current.closedAt, closedAt];
		const final = finalize({ paths, allItems: items, next, op: "archive", patch, actor, now });
		return ok({ item: final });
	});
}

/**
 * Drop every reference to `target` from the board's other items: a `parent`
 * pointing at it and links naming it. Each cleaned item is written back with a
 * bumped rev and gets its own `parent`/`unlink` event, attributed to the
 * deleting actor.
 */
function cleanReferences(
	paths: BoardPaths,
	items: readonly KanbanItem[],
	target: number,
	actor: KanbanActor,
	now: number,
): CleanedReference[] {
	const cleaned: CleanedReference[] = [];
	for (const item of items) {
		if (item.number === target) continue;
		const hadParent = item.parent === target;
		const removedLinks = item.links.filter((link) => link.item === target);
		if (!hadParent && removedLinks.length === 0) continue;
		const rest = item.links.filter((link) => link.item !== target).map((link) => ({ ...link }));
		const next: KanbanItem = {
			...item,
			links: rest,
			participants: touchParticipant(item.participants, actor, now),
			rev: item.rev + 1,
			updatedAt: now,
			updatedBy: actor,
		};
		if (hadParent) delete next.parent;
		writeItem(paths, next);
		if (hadParent) {
			appendEvent(paths, {
				v: KANBAN_VERSION,
				ts: now,
				actor,
				item: item.number,
				op: "parent",
				patch: { parent: [target, null] },
				rev: next.rev,
			});
		}
		if (removedLinks.length > 0) {
			appendEvent(paths, {
				v: KANBAN_VERSION,
				ts: now,
				actor,
				item: item.number,
				op: "unlink",
				patch: {
					links: [item.links.map((link) => ({ ...link })), next.links.map((link) => ({ ...link }))],
				},
				rev: next.rev,
			});
		}
		const entry: CleanedReference = { number: item.number };
		if (hadParent) entry.parent = target;
		if (removedLinks.length > 0) entry.links = removedLinks.map((link) => ({ ...link }));
		cleaned.push(entry);
	}
	return cleaned;
}

/**
 * Delete an item for good: drop the item file and its comment segments, clear
 * references to it from other items, keep `nextNumber` past the removed number
 * and record a `delete` event (the item's history stays in `events.jsonl`).
 * An item that is not archived (closed) is refused with `not-archived` unless
 * `force: true` is passed; once deleted the number is gone for good (`not-found`).
 */
export function deleteItem(
	root: string,
	projectId: string,
	number: number,
	opts: DeleteItemOptions = {},
): StoreResult<{ item: KanbanItem; cleaned: CleanedReference[]; comments: number }> {
	const target = positiveInt(number);
	if (target === undefined) return fail("invalid", "item number must be a positive integer");
	return mutate(root, projectId, (paths, ctx) => {
		const { items, broken } = readBoardItems(ctx.root, projectId);
		const current = items.find((item) => item.number === target);
		if (!current) {
			const unreadable = broken.find((entry) => entry.number === target);
			if (unreadable) {
				return fail(
					"not-found",
					`item ${itemKey(projectId, target)} could not be read (${unreadable.reason}); fix or remove ${unreadable.file} by hand`,
				);
			}
			return fail("not-found", `item ${itemKey(projectId, target)} not found`);
		}
		const conflict = checkConcurrency(current, DELETE_GUARD_FIELDS, opts);
		if (conflict) return conflict;
		if (current.archived !== true && opts.force !== true) {
			return fail(
				"not-archived",
				`item ${itemKey(projectId, target)} is not closed — close it first, or pass force to delete it anyway`,
				{ current, fields: ["archived"] },
			);
		}
		const actor = mutationActor(opts.actor);
		const now = Date.now();
		const comments = listComments(ctx.root, projectId, target).length;
		const cleaned = cleanReferences(paths, items, target, actor, now);
		rmSync(itemFilePath(paths, target), { force: true });
		rmSync(commentFilePath(paths, target), { force: true });
		rmSync(commentRotatedFilePath(paths, target), { force: true });
		// always write nextNumber back: when meta.json was missing or unreadable the
		// context value came from `maxItemNumber + 1`, which drops back onto the
		// deleted number once its file is gone — the number must never be reused.
		writeMeta(paths, { ...ctx.meta, nextNumber: Math.max(ctx.meta.nextNumber, target + 1) });
		appendEvent(paths, {
			v: KANBAN_VERSION,
			ts: now,
			actor,
			item: target,
			op: "delete",
			patch: { title: [current.title, null] },
			rev: current.rev,
		});
		return ok({ item: current, cleaned, comments });
	});
}

// ---------------------------------------------------------------------------
// Events and derived-state repair
// ---------------------------------------------------------------------------

/** Board events, oldest first; `limit` returns only the newest N. */
export function listEvents(
	root: string,
	projectId: string,
	opts: { limit?: number } = {},
): KanbanEvent[] {
	const dir = resolveKanbanDir(root);
	const paths = boardPaths(dir, projectId);
	const events: KanbanEvent[] = [];
	for (const file of [paths.eventsRotatedFile, paths.eventsFile]) {
		for (const entry of readJsonl(file)) {
			const event = normalizeEvent(entry);
			if (event) events.push(event);
		}
	}
	const limit = opts.limit;
	if (typeof limit === "number" && Number.isFinite(limit) && limit >= 0 && events.length > limit) {
		return events.slice(events.length - limit);
	}
	return events;
}

/**
 * Rebuild the derived fields of every item (participants, comment count) from
 * the durable record: events, comments and the item itself. `participants` is
 * recomputed from the events/comments actors (plus createdBy); the count never
 * decreases (rotation bounds the files a rebuild can still read). Writes only
 * the items that actually differ, keeping `rev` and `updatedAt` untouched.
 */
export function rebuildDerived(root: string, projectId: string): StoreResult<{ repaired: number[] }> {
	return mutate(root, projectId, (paths, ctx) => {
		const { items } = readBoardItems(ctx.root, projectId);
		const events = listEvents(ctx.root, projectId);
		const repaired: number[] = [];
		for (const item of items) {
			const itemEvents = events
				.filter((event) => event.item === item.number)
				.sort((a, b) => a.ts - b.ts);
			let participants: Participant[] = touchParticipant([], item.createdBy, item.createdAt);
			for (const event of itemEvents) participants = touchParticipant(participants, event.actor, event.ts);
			const comments = listComments(ctx.root, projectId, item.number);
			for (const comment of comments) participants = touchParticipant(participants, comment.actor, comment.ts);
			const commentCount = Math.max(
				comments.length,
				itemEvents.filter((event) => event.op === "comment").length,
				item.comments,
			);
			if (jsonEqual(participants, item.participants) && commentCount === item.comments) continue;
			writeItem(paths, { ...item, participants, comments: commentCount });
			repaired.push(item.number);
		}
		return ok({ repaired });
	});
}

// ---------------------------------------------------------------------------
// Handles
// ---------------------------------------------------------------------------

/** One board, bound to the kanban root — every method forwards to the functions above. */
export interface Board {
	readonly root: string;
	readonly projectId: string;
	readonly paths: BoardPaths;
	meta(): BoardMeta;
	columns(): ColumnDef[];
	read(opts?: { includeArchived?: boolean }): BoardItemsRead;
	list(opts?: { includeArchived?: boolean }): KanbanItem[];
	get(number: number): KanbanItem | null;
	create(input: CreateItemInput, opts?: MutationOptions): StoreResult<{ item: KanbanItem; note?: string }>;
	update(
		number: number,
		patch: ItemPatch,
		opts?: MutationOptions,
	): StoreResult<{ item: KanbanItem; note?: string }>;
	moveToList(
		number: number,
		input: MoveToListInput,
		opts?: MoveOptions,
	): StoreResult<{ item: KanbanItem; note?: string }>;
	claim(number: number, opts?: MutationOptions): StoreResult<{ item: KanbanItem }>;
	release(number: number, opts?: MutationOptions): StoreResult<{ item: KanbanItem }>;
	comment(
		number: number,
		body: string,
		opts?: MutationOptions,
	): StoreResult<{ item: KanbanItem; comment: KanbanComment }>;
	comments(number: number): KanbanComment[];
	link(number: number, link: ItemLink, opts?: MutationOptions): StoreResult<{ item: KanbanItem }>;
	unlink(number: number, link: UnlinkInput, opts?: MutationOptions): StoreResult<{ item: KanbanItem }>;
	setParent(
		number: number,
		parent: number | null,
		opts?: MutationOptions,
	): StoreResult<{ item: KanbanItem }>;
	archive(number: number, opts?: ArchiveOptions): StoreResult<{ item: KanbanItem }>;
	delete(
		number: number,
		opts?: DeleteItemOptions,
	): StoreResult<{ item: KanbanItem; cleaned: CleanedReference[]; comments: number }>;
	events(opts?: { limit?: number }): KanbanEvent[];
	rebuildDerived(): StoreResult<{ repaired: number[] }>;
}

export function openBoard(root: string, projectId: string): Board {
	const dir = resolveKanbanDir(root);
	const paths = boardPaths(dir, projectId);
	return {
		root: dir,
		projectId,
		paths,
		meta: () => readBoardMeta(dir, projectId),
		columns: () => boardColumns(dir, projectId),
		read: (opts) => {
			const result = readBoardItems(dir, projectId);
			if (opts?.includeArchived === false) {
				return { items: result.items.filter((item) => item.archived !== true), broken: result.broken };
			}
			return result;
		},
		list: (opts) => listItems(dir, projectId, opts),
		get: (number) => getItem(dir, projectId, number),
		create: (input, opts) => createItem(dir, projectId, input, opts),
		update: (number, patch, opts) => updateItem(dir, projectId, number, patch, opts),
		moveToList: (number, input, opts) => moveItemToList(dir, projectId, number, input, opts),
		claim: (number, opts) => claimItem(dir, projectId, number, opts),
		release: (number, opts) => releaseItem(dir, projectId, number, opts),
		comment: (number, body, opts) => addComment(dir, projectId, number, body, opts),
		comments: (number) => listComments(dir, projectId, number),
		link: (number, link, opts) => linkItems(dir, projectId, number, link, opts),
		unlink: (number, link, opts) => unlinkItems(dir, projectId, number, link, opts),
		setParent: (number, parent, opts) => setParent(dir, projectId, number, parent, opts),
		archive: (number, opts) => archiveItem(dir, projectId, number, opts),
		delete: (number, opts) => deleteItem(dir, projectId, number, opts),
		events: (opts) => listEvents(dir, projectId, opts),
		rebuildDerived: () => rebuildDerived(dir, projectId),
	};
}

/** A kanban root plus its boards; `initStore(dir?)` creates the root if needed. */
export interface KanbanStore {
	readonly dir: string;
	openBoard(projectId: string): Board;
	projects(): KanbanProject[];
	close(): void;
}

export function initStore(dir?: string): KanbanStore {
	const root = resolveKanbanDir(dir);
	mkdirSync(root, { recursive: true });
	// Bring an old store up to the board-list shape (state labels + board config).
	// Idempotent: a migrated store writes nothing, an empty/missing registry is a
	// no-op; a failure (lock held, unreadable projects.json) never blocks init.
	try {
		migrateAllBoards(root, { backup: false });
	} catch {
		// best effort — reads never depend on the migration having run
	}
	return {
		dir: root,
		openBoard: (projectId) => openBoard(root, projectId),
		projects: () => listProjects(root),
		close: () => {},
	};
}

export { resolveKanbanDir, withBoardLock, withProjectsLock };
