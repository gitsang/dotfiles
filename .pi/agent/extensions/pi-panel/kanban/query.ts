/**
 * kanban/query — read models over the store: the per-board column view, the
 * global overview across boards, one item with its comments/events/children,
 * and a small stats summary. Everything here is read-only and lock-free.
 *
 * Grouping rules:
 *   board view  — the board's own columns in declared order (meta.json), then an
 *                 `unknown` bucket when some item's status names no column; the
 *                 item keeps its original status, nothing is dropped.
 *   global view — items of every registered project grouped by the CANONICAL
 *                 column id, canonical columns first (doing, todo, planning,
 *                 idea, done), project-specific canonicals appended after them,
 *                 the `unknown` bucket last. A project-specific column that maps
 *                 to a canonical one (`shipping` → `done`) lands in that group.
 * Inside one column items sort by `order` (global view ties break by project
 * registration order, then item number). Archived items are hidden unless
 * `filter.includeArchived` asks for them.
 *
 * `children` is never stored on an item — it is the reverse lookup of `parent`
 * over the board's items, computed here so all writers agree on it.
 */
import { resolveKanbanDir } from "./io.ts";
import {
	CANONICAL_COLUMN_ORDER,
	UNKNOWN_COLUMN_ID,
	canonicalForStatus,
	compareItems,
	itemKey,
	type ColumnDef,
	type KanbanComment,
	type KanbanEvent,
	type KanbanItem,
	type KanbanProject,
} from "./model.ts";
import { listProjects } from "./projects.ts";
import {
	boardColumns,
	getItem,
	listComments,
	listEvents,
	readBoardItems,
	type BrokenItemRecord,
} from "./store.ts";

export interface BoardFilter {
	/** actor id in `assignees` (e.g. `agent:pi-extension-2`) */
	assignee?: string;
	/** exact label */
	label?: string;
	/** item status, or the canonical column it maps to */
	status?: string;
	/** case-insensitive substring of the title or the description */
	q?: string;
	/** archived items are hidden unless this is true */
	includeArchived?: boolean;
}

export interface ItemLinkSummary {
	type: string;
	item: number;
	/** `<project>#<number>` of the linked item */
	key: string;
	title?: string;
	status?: string;
}

export interface KanbanItemView extends Omit<KanbanItem, "links"> {
	/** external id: `<project>#<number>` */
	id: string;
	links: ItemLinkSummary[];
	/** items whose `parent` is this item */
	children: number[];
}

export interface BoardColumnView {
	id: string;
	name: string;
	canonical: string;
	done: boolean;
	items: KanbanItemView[];
	/**
	 * items of this column hidden because they are archived (closed), counted
	 * among those that match every OTHER filter; omitted when zero
	 */
	closed?: number;
}

export interface BoardView {
	/** true for the global overview across every registered project */
	all: boolean;
	/** set for a single-board view */
	project?: string;
	columns: BoardColumnView[];
	/** item files that could not be parsed (they are skipped, never fatal) */
	broken: BrokenItemRecord[];
}

export interface BoardViewOptions {
	/** kanban root (default `resolveKanbanDir()`) */
	dir?: string;
	/** one board by project id */
	project?: string;
	/** global overview across all registered projects */
	all?: boolean;
	filter?: BoardFilter;
	/** use this registry instead of reading `projects.json` */
	projects?: readonly KanbanProject[];
}

export interface ItemView {
	item: KanbanItemView;
	children: number[];
	comments: KanbanComment[];
	/** newest events of this item, oldest first within the tail */
	events: KanbanEvent[];
}

export interface ItemViewOptions {
	dir?: string;
	/** newest N comments (default 200, 0 = all) */
	comments?: number;
	/** newest N events (default 20, 0 = all) */
	events?: number;
}

export const ITEM_VIEW_COMMENTS_MAX = 200;
export const ITEM_VIEW_EVENTS_TAIL = 20;

// ---------------------------------------------------------------------------
// Item views
// ---------------------------------------------------------------------------

interface Indexes {
	childrenByParent: Map<number, number[]>;
	linksByNumber: Map<number, ItemLinkSummary[]>;
}

function buildIndexes(projectId: string, items: readonly KanbanItem[]): Indexes {
	const byNumber = new Map(items.map((item) => [item.number, item] as const));
	const childrenByParent = new Map<number, number[]>();
	for (const item of items) {
		if (item.parent === undefined) continue;
		const list = childrenByParent.get(item.parent) ?? [];
		list.push(item.number);
		childrenByParent.set(item.parent, list);
	}
	for (const list of childrenByParent.values()) list.sort((a, b) => a - b);
	const linksByNumber = new Map<number, ItemLinkSummary[]>();
	for (const item of items) {
		linksByNumber.set(
			item.number,
			item.links.map((link) => summarizeLink(projectId, link, byNumber.get(link.item))),
		);
	}
	return { childrenByParent, linksByNumber };
}

function summarizeLink(projectId: string, link: { type: string; item: number }, target?: KanbanItem): ItemLinkSummary {
	const summary: ItemLinkSummary = { type: link.type, item: link.item, key: itemKey(projectId, link.item) };
	if (target) {
		summary.title = target.title;
		summary.status = target.status;
	}
	return summary;
}

function toItemView(projectId: string, item: KanbanItem, indexes: Indexes): KanbanItemView {
	const { links, ...rest } = item;
	return {
		...rest,
		id: itemKey(projectId, item.number),
		links: indexes.linksByNumber.get(item.number) ?? links.map((link) => summarizeLink(projectId, link)),
		children: indexes.childrenByParent.get(item.number) ?? [],
	};
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

/**
 * Every filter except the archive gate: archived (closed) items are hidden
 * unless `filter.includeArchived` is true, and the board views apply that gate
 * themselves so they can still count the items they hide.
 */
function matchesFilterFields(
	item: KanbanItem,
	columns: readonly ColumnDef[],
	filter: BoardFilter | undefined,
): boolean {
	if (!filter) return true;
	if (filter.assignee !== undefined && !item.assignees.includes(filter.assignee)) return false;
	if (filter.label !== undefined && !item.labels.includes(filter.label)) return false;
	if (filter.status !== undefined) {
		const wanted = filter.status;
		if (item.status !== wanted && canonicalForStatus(columns, item.status) !== wanted) return false;
	}
	if (filter.q !== undefined) {
		const needle = filter.q.trim().toLowerCase();
		if (needle.length > 0) {
			const haystack = `${item.title}\n${item.description}`.toLowerCase();
			if (!haystack.includes(needle)) return false;
		}
	}
	return true;
}

// ---------------------------------------------------------------------------
// Board view
// ---------------------------------------------------------------------------

/** One board (or, with `all: true`, the global overview) as a column-grouped view. */
export function boardView(opts: BoardViewOptions = {}): BoardView {
	const root = resolveKanbanDir(opts.dir);
	if (opts.all === true && !opts.project) return globalBoardView(root, opts);
	if (!opts.project) return { all: false, columns: [], broken: [] };
	return singleBoardView(root, opts.project, opts.filter);
}

function singleBoardView(root: string, projectId: string, filter?: BoardFilter): BoardView {
	const columns = boardColumns(root, projectId);
	const { items, broken } = readBoardItems(root, projectId);
	const indexes = buildIndexes(projectId, items);
	const viewColumns: BoardColumnView[] = columns.map((column) => ({
		id: column.id,
		name: column.name,
		canonical: column.canonical,
		done: column.done,
		items: [],
	}));
	const buckets = new Map<string, KanbanItemView[]>();
	for (const column of columns) buckets.set(column.id, []);
	const unknown: KanbanItemView[] = [];
	const closedByStatus = new Map<string, number>();
	for (const item of items) {
		if (!matchesFilterFields(item, columns, filter)) continue;
		// archived items are hidden by default, with or without a filter
		if (filter?.includeArchived !== true && item.archived === true) {
			closedByStatus.set(item.status, (closedByStatus.get(item.status) ?? 0) + 1);
			continue;
		}
		const view = toItemView(projectId, item, indexes);
		const bucket = buckets.get(item.status);
		if (bucket) bucket.push(view);
		else unknown.push(view);
	}
	for (const column of viewColumns) {
		const bucket = buckets.get(column.id) ?? [];
		bucket.sort((a, b) => compareItems(a, b));
		column.items = bucket;
		const closed = closedByStatus.get(column.id) ?? 0;
		if (closed > 0) column.closed = closed;
	}
	if (unknown.length > 0) {
		unknown.sort((a, b) => {
			if (a.status !== b.status) return a.status < b.status ? -1 : 1;
			return compareItems(a, b);
		});
		const unknownColumn: BoardColumnView = {
			id: UNKNOWN_COLUMN_ID,
			name: "Unknown",
			canonical: UNKNOWN_COLUMN_ID,
			done: false,
			items: unknown,
		};
		let unknownClosed = 0;
		for (const [status, count] of closedByStatus) {
			if (!columns.some((column) => column.id === status)) unknownClosed += count;
		}
		if (unknownClosed > 0) unknownColumn.closed = unknownClosed;
		viewColumns.push(unknownColumn);
	}
	return { all: false, project: projectId, columns: viewColumns, broken };
}

interface GlobalEntry {
	item: KanbanItemView;
	projectIndex: number;
}

interface GlobalGroup {
	id: string;
	name: string;
	canonical: string;
	done: boolean;
	entries: GlobalEntry[];
}

function globalBoardView(root: string, opts: BoardViewOptions): BoardView {
	const projects = opts.projects ?? listProjects(root);
	const groups = new Map<string, GlobalGroup>();
	const discovery: string[] = [];
	const register = (id: string, name: string, canonical: string, done: boolean): GlobalGroup => {
		const existing = groups.get(id);
		if (existing) {
			if (done) existing.done = true;
			return existing;
		}
		const group: GlobalGroup = { id, name, canonical, done, entries: [] };
		groups.set(id, group);
		discovery.push(id);
		return group;
	};

	const unknown = register(UNKNOWN_COLUMN_ID, "Unknown", UNKNOWN_COLUMN_ID, false);
	const closedByGroup = new Map<string, number>();
	const broken: BrokenItemRecord[] = [];
	// canonical columns first, in board order, named after the first board that has them
	for (const canonical of CANONICAL_COLUMN_ORDER) {
		for (const project of projects) {
			const column = boardColumns(root, project.id).find((entry) => entry.canonical === canonical);
			if (!column) continue;
			register(canonical, column.name, canonical, column.done);
		}
	}
	for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
		const project = projects[projectIndex];
		const columns = boardColumns(root, project.id);
		const { items, broken: projectBroken } = readBoardItems(root, project.id);
		broken.push(...projectBroken);
		// project-specific canonical columns are appended after the canonical ones
		for (const column of columns) {
			if (CANONICAL_COLUMN_ORDER.includes(column.canonical)) continue;
			register(column.canonical, column.name, column.canonical, column.done);
		}
		const indexes = buildIndexes(project.id, items);
		for (const item of items) {
			if (!matchesFilterFields(item, columns, opts.filter)) continue;
			const declared = columns.some((column) => column.id === item.status);
			const group = declared ? groups.get(canonicalForStatus(columns, item.status)) ?? unknown : unknown;
			if (opts.filter?.includeArchived !== true && item.archived === true) {
				closedByGroup.set(group.id, (closedByGroup.get(group.id) ?? 0) + 1);
				continue;
			}
			const view = toItemView(project.id, item, indexes);
			group.entries.push({ item: view, projectIndex });
		}
	}

	const orderRank = (group: GlobalGroup): number => {
		if (group.id === UNKNOWN_COLUMN_ID) return Number.MAX_SAFE_INTEGER;
		const canonicalIndex = CANONICAL_COLUMN_ORDER.indexOf(group.id);
		if (canonicalIndex >= 0) return canonicalIndex;
		return CANONICAL_COLUMN_ORDER.length + discovery.indexOf(group.id);
	};
	const columns: BoardColumnView[] = [];
	for (const id of discovery) {
		const group = groups.get(id);
		if (!group || group.entries.length === 0) continue;
		const entries = [...group.entries].sort((a, b) => {
			if (a.item.order !== b.item.order) return a.item.order < b.item.order ? -1 : 1;
			if (a.projectIndex !== b.projectIndex) return a.projectIndex - b.projectIndex;
			if (a.item.project !== b.item.project) return a.item.project < b.item.project ? -1 : 1;
			return a.item.number - b.item.number;
		});
		const column: BoardColumnView = {
			id: group.id,
			name: group.name,
			canonical: group.canonical,
			done: group.done,
			items: entries.map((entry) => entry.item),
		};
		const closed = closedByGroup.get(group.id) ?? 0;
		if (closed > 0) column.closed = closed;
		columns.push(column);
	}
	columns.sort((a, b) => {
		const left = orderRank(groups.get(a.id) as GlobalGroup);
		const right = orderRank(groups.get(b.id) as GlobalGroup);
		return left - right;
	});
	return { all: true, columns, broken };
}

// ---------------------------------------------------------------------------
// Item view and stats
// ---------------------------------------------------------------------------

/** One item with everything a detail pane needs; null when the item does not exist. */
export function itemView(
	projectId: string,
	number: number,
	opts: ItemViewOptions = {},
): ItemView | null {
	const root = resolveKanbanDir(opts.dir);
	const item = getItem(root, projectId, number);
	if (!item) return null;
	const { items } = readBoardItems(root, projectId);
	const indexes = buildIndexes(projectId, items);
	const view = toItemView(projectId, item, indexes);
	const eventsLimit = opts.events ?? ITEM_VIEW_EVENTS_TAIL;
	const commentsLimit = opts.comments ?? ITEM_VIEW_COMMENTS_MAX;
	let comments = listComments(root, projectId, number);
	if (commentsLimit > 0 && comments.length > commentsLimit) {
		comments = comments.slice(comments.length - commentsLimit);
	}
	const events = listEvents(root, projectId).filter((event) => event.item === number);
	const tail =
		eventsLimit > 0 && events.length > eventsLimit ? events.slice(events.length - eventsLimit) : events;
	return { item: view, children: view.children, comments, events: tail };
}

export interface ProjectStats {
	items: number;
	archived: number;
	broken: number;
	byColumn: Record<string, number>;
}

export interface BoardStats {
	projects: number;
	items: number;
	archived: number;
	broken: number;
	byColumn: Record<string, number>;
	byProject: Record<string, ProjectStats>;
}

function stubProject(id: string): KanbanProject {
	return {
		id,
		name: id,
		repos: [],
		paths: [],
		columns: [],
		labels: [],
		createdAt: 0,
		updatedAt: 0,
	};
}

/** Counts per board / canonical column for one project or the whole store. */
export function boardStats(opts: { dir?: string; project?: string } = {}): BoardStats {
	const root = resolveKanbanDir(opts.dir);
	const registered = listProjects(root);
	const projects = opts.project
		? [registered.find((project) => project.id === opts.project) ?? stubProject(opts.project)]
		: registered;
	const stats: BoardStats = {
		projects: projects.length,
		items: 0,
		archived: 0,
		broken: 0,
		byColumn: {},
		byProject: {},
	};
	for (const project of projects) {
		const columns = boardColumns(root, project.id);
		const { items, broken } = readBoardItems(root, project.id);
		const entry: ProjectStats = { items: items.length, archived: 0, broken: broken.length, byColumn: {} };
		for (const item of items) {
			const declared = columns.some((column) => column.id === item.status);
			const bucket = declared ? canonicalForStatus(columns, item.status) : UNKNOWN_COLUMN_ID;
			entry.byColumn[bucket] = (entry.byColumn[bucket] ?? 0) + 1;
			stats.byColumn[bucket] = (stats.byColumn[bucket] ?? 0) + 1;
			if (item.archived === true) {
				entry.archived += 1;
				stats.archived += 1;
			}
		}
		stats.items += items.length;
		stats.broken += broken.length;
		stats.byProject[project.id] = entry;
	}
	return stats;
}
