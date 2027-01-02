/**
 * kanban/query — read models over the store: the per-board column view, the
 * global overview across boards, one item with its comments/events/children,
 * and a small stats summary. Everything here is read-only and lock-free (a read
 * path NEVER writes, so no migration can be triggered from here).
 *
 * Grouping rules (GitLab-style board lists):
 *   board view  — the lists the board renders, in order: `[Open] + label lists +
 *                 [Closed]` (`visibleLists`: Open = every non-archived item,
 *                 Closed = every archived item, a label list = the items whose
 *                 `labels` contain that label). ONE ITEM MAY APPEAR IN SEVERAL
 *                 LISTS (Open + each label list it matches) — that is the
 *                 intended GitLab behaviour, so consumers counting items must
 *                 de-duplicate by `project#number`. Archived items are only in
 *                 the Closed list, unless `filter.includeArchived` asks for them
 *                 (then they also land in the label lists they match).
 *   global view — items of every registered project grouped by LIST ID (`open`
 *                 first, then the label lists in the order the projects declare
 *                 them, then `closed`). Empty groups are dropped.
 * Inside one list items sort by `order` (global view ties break by project
 * registration order, then item number).
 *
 * No list is special: a `state::done` list is an ordinary label list, and only
 * the Closed list is "done".
 *
 * `children` is never stored on an item — it is the reverse lookup of `parent`
 * over the board's items, computed here so all writers agree on it.
 */
import { findProject, listProjects } from "./projects.ts";
import { resolveKanbanDir } from "./io.ts";
import {
	CLOSED_LIST_ID,
	UNKNOWN_COLUMN_ID,
	boardConfigFromColumns,
	compareItems,
	defaultBoardConfig,
	itemInList,
	itemKey,
	labelMatches,
	labelName,
	normalizeBoardConfig,
	visibleLists,
	type BoardConfig,
	type BoardList,
	type BoardListKind,
	type KanbanComment,
	type KanbanEvent,
	type KanbanItem,
	type KanbanProject,
} from "./model.ts";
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
	/** full label (`state::doing`, `bug`) or one of its short names (`doing`, `high`) */
	label?: string;
	/** case-insensitive substring of the title or the description */
	q?: string;
	/** archived items are shown (in the label lists too) unless this stays false */
	includeArchived?: boolean;
}

export interface ItemLinkSummary {
	type: string;
	item: number;
	/** `<project>#<number>` of the linked item */
	key: string;
	title?: string;
	/** true when the linked item is closed (archived); omitted otherwise */
	archived?: boolean;
}

export interface KanbanItemView extends Omit<KanbanItem, "links"> {
	/** external id: `<project>#<number>` */
	id: string;
	links: ItemLinkSummary[];
	/** items whose `parent` is this item */
	children: number[];
}

export interface BoardColumnView {
	/** list id (`open`, `closed`, `state-doing`, `priority-high`) */
	id: string;
	/** label list vs the implicit Open / Closed lists */
	kind: BoardListKind;
	/** short display name (`Open`, `Closed`, `Doing`, `Todo`, …) */
	name: string;
	/** label full name (`state::doing`); only on a label list */
	label?: string;
	/** short canonical name (`todo`, `doing`, `open`, `closed`, `high`) */
	canonical: string;
	/** true for the Closed list only — no label list is ever a done column */
	done: boolean;
	items: KanbanItemView[];
	/**
	 * archived items that belong to this label list but are hidden because the
	 * Closed list is not shown, counted among the items matching every OTHER
	 * filter; omitted when zero
	 */
	closed?: number;
}

export interface BoardListOptions {
	showOpenList: boolean;
	showClosedList: boolean;
}

export interface BoardView {
	/** true for the global overview across every registered project */
	all: boolean;
	/** set for a single-board view */
	project?: string;
	columns: BoardColumnView[];
	/**
	 * archived items matching the filters, independent of the label-column counts
	 * (the Closed list's own size). A board with no label list rendered still
	 * reports them so the UI can point at the Closed list instead of looking empty
	 */
	closedCount: number;
	/** item files that could not be parsed (they are skipped, never fatal) */
	broken: BrokenItemRecord[];
	/** the List Options the view was rendered with (project config or override) */
	listOptions: BoardListOptions;
	/**
	 * label-less items the view can not render because the Open list is hidden
	 * (they sit in no label list and in no Open list); omitted when zero — only
	 * ever set while `listOptions.showOpenList` is false
	 */
	hiddenUnlabeled?: number;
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
	/** override the project's `showOpenList` for this render (TUI toggle) */
	showOpenList?: boolean;
	/** override the project's `showClosedList` for this render (TUI toggle) */
	showClosedList?: boolean;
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

const DEFAULT_LIST_OPTIONS: BoardListOptions = { showOpenList: true, showClosedList: false };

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
		if (target.archived === true) summary.archived = true;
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
 * Every filter except the archive gate (the board views apply that gate
 * themselves so they can still count the items they hide): `label` matches a
 * full label or the short name of one (`doing` → `state::doing`).
 */
function matchesFilterFields(item: KanbanItem, filter: BoardFilter | undefined): boolean {
	if (!filter) return true;
	if (filter.assignee !== undefined && !item.assignees.includes(filter.assignee)) return false;
	if (filter.label !== undefined && !labelMatches(item.labels, filter.label)) return false;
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
// Board lists
// ---------------------------------------------------------------------------

function canonicalForList(list: BoardList): string {
	if (list.kind !== "label") return list.id;
	const name = labelName(list.label ?? "");
	return name.length > 0 ? name : list.id;
}

/** `done` marks the Closed list only: a label list is never a done column. */
function isDoneList(list: BoardList): boolean {
	return list.kind === "closed";
}

/** One board's resolved list config (registered project → its board, else derived from columns). */
function boardConfigFor(root: string, projectId: string, project: KanbanProject | null): BoardConfig {
	if (project) return normalizeBoardConfig(project.board, defaultBoardConfig());
	return boardConfigFromColumns(boardColumns(root, projectId));
}

// ---------------------------------------------------------------------------
// Board view
// ---------------------------------------------------------------------------

/** One board (or, with `all: true`, the global overview) as a list-grouped view. */
export function boardView(opts: BoardViewOptions = {}): BoardView {
	const root = resolveKanbanDir(opts.dir);
	if (opts.all === true && !opts.project) return globalBoardView(root, opts);
	if (!opts.project) {
		return { all: false, columns: [], closedCount: 0, broken: [], listOptions: { ...DEFAULT_LIST_OPTIONS } };
	}
	return singleBoardView(root, opts.project, opts);
}

function singleBoardView(root: string, projectId: string, opts: BoardViewOptions): BoardView {
	const project = findProject(root, projectId) ?? null;
	const config = boardConfigFor(root, projectId, project);
	const override = { showOpenList: opts.showOpenList, showClosedList: opts.showClosedList };
	const lists = visibleLists(config, override);
	const showClosedList = opts.showClosedList ?? config.showClosedList;
	const listOptions: BoardListOptions = {
		showOpenList: opts.showOpenList ?? config.showOpenList,
		showClosedList,
	};
	const { items, broken } = readBoardItems(root, projectId);
	const indexes = buildIndexes(projectId, items);
	const viewColumns: BoardColumnView[] = lists.map((list) => {
		const column: BoardColumnView = {
			id: list.id,
			kind: list.kind,
			name: list.name,
			canonical: canonicalForList(list),
			done: isDoneList(list),
			items: [],
		};
		if (list.label !== undefined) column.label = list.label;
		return column;
	});
	const buckets = new Map<string, KanbanItemView[]>();
	for (const column of viewColumns) buckets.set(column.id, []);
	const hiddenClosed = new Map<string, number>();
	// a label-less item lives in the Open list only, so hiding Open makes it
	// invisible everywhere — count them so the UI can say so
	let hiddenUnlabeled = 0;
	// the archived items matching the filters: the Closed list's size, whether or
	// not a label column is there to carry a `+N closed` count
	let closedCount = 0;
	for (const item of items) {
		if (!matchesFilterFields(item, opts.filter)) continue;
		const archived = item.archived === true;
		if (archived) closedCount += 1;
		if (!listOptions.showOpenList && !archived && item.labels.length === 0) hiddenUnlabeled += 1;
		for (const list of lists) {
			if (!itemInList(item, list)) continue;
			if (archived && list.kind !== "closed" && opts.filter?.includeArchived !== true) {
				// an archived item belongs in the Closed list; a label list only counts it
				// (while the Closed list is hidden) so `+N closed` can offer the way in
				if (list.kind === "label" && !showClosedList) {
					hiddenClosed.set(list.id, (hiddenClosed.get(list.id) ?? 0) + 1);
				}
				continue;
			}
			buckets.get(list.id)?.push(toItemView(projectId, item, indexes));
		}
	}
	for (const column of viewColumns) {
		const bucket = buckets.get(column.id) ?? [];
		bucket.sort((a, b) => compareItems(a, b));
		column.items = bucket;
		const closed = hiddenClosed.get(column.id) ?? 0;
		if (closed > 0) column.closed = closed;
	}
	const view: BoardView = { all: false, project: projectId, columns: viewColumns, closedCount, broken, listOptions };
	if (hiddenUnlabeled > 0) view.hiddenUnlabeled = hiddenUnlabeled;
	return view;
}

interface GlobalEntry {
	item: KanbanItemView;
	projectIndex: number;
}

interface GlobalGroup {
	id: string;
	kind: BoardListKind;
	name: string;
	label?: string;
	canonical: string;
	done: boolean;
	entries: GlobalEntry[];
}

function globalBoardView(root: string, opts: BoardViewOptions): BoardView {
	const projects = opts.projects ?? listProjects(root);
	const configs = projects.map((project) => normalizeBoardConfig(project.board, defaultBoardConfig()));
	// The overview's List Options are the union over the projects (`showOpenList`
	// off only when every project hides it, `showClosedList` on as soon as one
	// shows it), and EVERY project is bucketed with that same union: with the
	// Closed group rendered, an archived item of a project whose own
	// `showClosedList` is false lands in that group instead of vanishing (the
	// single-board view of that project still hides it and counts `+N closed`).
	const showClosed = opts.showClosedList ?? configs.some((config) => config.showClosedList);
	const override = { showOpenList: opts.showOpenList, showClosedList: showClosed };
	const listsByProject = configs.map((config) => visibleLists(config, override));
	const listOptions: BoardListOptions = {
		showOpenList: listsByProject.some((lists) => lists.some((list) => list.kind === "open")),
		showClosedList: showClosed,
	};
	const groups = new Map<string, GlobalGroup>();
	const discovery: string[] = [];
	const register = (list: BoardList): GlobalGroup => {
		const existing = groups.get(list.id);
		if (existing) return existing;
		const group: GlobalGroup = {
			id: list.id,
			kind: list.kind,
			name: list.name,
			canonical: canonicalForList(list),
			done: isDoneList(list),
			entries: [],
		};
		if (list.label !== undefined) group.label = list.label;
		groups.set(list.id, group);
		discovery.push(list.id);
		return group;
	};
	// open first, then the label lists as the projects declare them, closed last
	for (const lists of listsByProject) {
		for (const list of lists) if (list.kind === "open") register(list);
	}
	for (const lists of listsByProject) {
		for (const list of lists) if (list.kind === "label") register(list);
	}
	if (showClosed) register({ id: CLOSED_LIST_ID, kind: "closed", name: "Closed" });

	const hiddenByGroup = new Map<string, number>();
	const broken: BrokenItemRecord[] = [];
	// the same counts as the single-board view: with no Open group rendered, a
	// label-less item belongs to no group at all; `closedCount` is the archived
	// items matching the filters, independent of the label groups
	let hiddenUnlabeled = 0;
	let closedCount = 0;
	for (let projectIndex = 0; projectIndex < projects.length; projectIndex += 1) {
		const project = projects[projectIndex];
		const lists = listsByProject[projectIndex];
		const { items, broken: projectBroken } = readBoardItems(root, project.id);
		broken.push(...projectBroken);
		const indexes = buildIndexes(project.id, items);
		for (const item of items) {
			if (!matchesFilterFields(item, opts.filter)) continue;
			const archived = item.archived === true;
			if (archived) closedCount += 1;
			if (!listOptions.showOpenList && !archived && item.labels.length === 0) hiddenUnlabeled += 1;
			for (const list of lists) {
				if (!itemInList(item, list)) continue;
				if (archived && list.kind !== "closed" && opts.filter?.includeArchived !== true) {
					if (list.kind === "label" && !showClosed) {
						hiddenByGroup.set(list.id, (hiddenByGroup.get(list.id) ?? 0) + 1);
					}
					continue;
				}
				const group = groups.get(list.id);
				if (!group) continue;
				group.entries.push({ item: toItemView(project.id, item, indexes), projectIndex });
			}
		}
	}

	const orderRank = (group: GlobalGroup): number => {
		if (group.kind === "open") return -1;
		if (group.kind === "closed") return Number.MAX_SAFE_INTEGER;
		// label groups keep the order in which the projects declare them
		return discovery.indexOf(group.id);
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
			kind: group.kind,
			name: group.name,
			canonical: group.canonical,
			done: group.done,
			items: entries.map((entry) => entry.item),
		};
		if (group.label !== undefined) column.label = group.label;
		const closed = hiddenByGroup.get(group.id) ?? 0;
		if (closed > 0) column.closed = closed;
		columns.push(column);
	}
	columns.sort((a, b) => {
		const left = orderRank(groups.get(a.id) as GlobalGroup);
		const right = orderRank(groups.get(b.id) as GlobalGroup);
		return left - right;
	});
	const view: BoardView = { all: true, columns, closedCount, broken, listOptions };
	if (hiddenUnlabeled > 0) view.hiddenUnlabeled = hiddenUnlabeled;
	return view;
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
		board: defaultBoardConfig(),
		labels: [],
		createdAt: 0,
		updatedAt: 0,
	};
}

/**
 * Counts per board list: an item counts in every list it matches — Open for
 * every non-archived item, Closed for every archived one, plus each label list
 * whose label the item carries — so `byColumn` can sum to more than `items`.
 *
 * Every item matches at least Open or Closed (both are always rendered here),
 * so the `unknown` fallback bucket below is currently UNREACHABLE — it is only
 * kept as a guard for a future board shape that renders neither list.
 */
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
		const { items, broken } = readBoardItems(root, project.id);
		const entry: ProjectStats = { items: items.length, archived: 0, broken: broken.length, byColumn: {} };
		const lists = visibleLists(normalizeBoardConfig(project.board, defaultBoardConfig()), {
			showOpenList: true,
			showClosedList: true,
		});
		for (const item of items) {
			let matched = false;
			for (const list of lists) {
				if (!itemInList(item, list)) continue;
				entry.byColumn[list.id] = (entry.byColumn[list.id] ?? 0) + 1;
				stats.byColumn[list.id] = (stats.byColumn[list.id] ?? 0) + 1;
				matched = true;
			}
			if (!matched) {
				// unreachable today: Open (or Closed) always matches, kept as a guard
				entry.byColumn[UNKNOWN_COLUMN_ID] = (entry.byColumn[UNKNOWN_COLUMN_ID] ?? 0) + 1;
				stats.byColumn[UNKNOWN_COLUMN_ID] = (stats.byColumn[UNKNOWN_COLUMN_ID] ?? 0) + 1;
			}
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
