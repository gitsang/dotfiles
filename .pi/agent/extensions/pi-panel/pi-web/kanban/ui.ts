/**
 * pi-panel.kanban — browser-safe pure model for the web facet.
 *
 * Everything here is imported by `web.tsx` (bundled into `web.js` and run in
 * the browser) AND by `node --test`, so it must stay free of Node and DOM
 * imports. It carries:
 *   - the wire types the server facet returns (`board` / `item` payloads);
 *   - the column/order math used for drag-and-drop drops (the store owns the
 *     real re-spacing, this only picks a float `order` for the drop point);
 *   - due-date state, relative time formatting, the item form <-> patch diff
 *     and the event-line summary shown in the detail drawer.
 *
 * `ORDER_STEP` / `DEFAULT_COLUMNS` mirror `kanban/model.ts` (that module
 * imports `node:os`, so the browser bundle can not import it); `ui.test.ts`
 * keeps the two in sync.
 */

/** Contribution id of the `sidebar.right` dock panel; `sidebar.actions` toggles it. */
export const KANBAN_PANEL_ID = "pi-panel.kanban";
/** Must match `ORDER_STEP` in `kanban/model.ts`. */
export const ORDER_STEP = 1048576;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Wire types (server facet payloads)
// ---------------------------------------------------------------------------

export interface KanbanActor {
	id: string;
	kind: "agent" | "human";
	name: string;
}

export interface ColumnDef {
	id: string;
	name: string;
	canonical: string;
	done: boolean;
}

/** Must match `defaultColumns()` in `kanban/model.ts`. */
export const DEFAULT_COLUMNS: readonly ColumnDef[] = [
	{ id: "doing", name: "Doing", canonical: "doing", done: false },
	{ id: "todo", name: "Todo", canonical: "todo", done: false },
	{ id: "planning", name: "Planning", canonical: "planning", done: false },
	{ id: "idea", name: "Idea", canonical: "idea", done: false },
	{ id: "done", name: "Done", canonical: "done", done: true },
];

export interface KanbanProject {
	id: string;
	name: string;
	description?: string;
	repos: Array<{ remote?: string; path?: string; branch?: string }>;
	paths: string[];
	columns: ColumnDef[];
	labels: string[];
	createdAt: number;
	updatedAt: number;
}

export interface ItemLinkSummary {
	type: string;
	item: number;
	key: string;
	title?: string;
	status?: string;
}

export interface KanbanItemView {
	id: string;
	number: number;
	project: string;
	title: string;
	description: string;
	status: string;
	order: number;
	assignees: string[];
	participants?: Array<{ id: string; kind: string; name: string; lastAt: number }>;
	labels: string[];
	weight?: number;
	startDate?: string;
	dueDate?: string;
	parent?: number;
	links: ItemLinkSummary[];
	comments: number;
	children: number[];
	createdBy: KanbanActor;
	createdAt: number;
	updatedBy: KanbanActor;
	updatedAt: number;
	closedAt: number | null;
	rev: number;
	archived?: boolean;
}

export interface BoardColumnView {
	id: string;
	name: string;
	canonical: string;
	done: boolean;
	items: KanbanItemView[];
}

export interface BrokenItemRecord {
	file: string;
	number?: number;
	reason: string;
}

export interface BoardView {
	all: boolean;
	project?: string;
	columns: BoardColumnView[];
	broken: BrokenItemRecord[];
}

export interface BoardPayload {
	seq?: number;
	scope: "project" | "all";
	/** the board being shown (null for the global view or when none exists) */
	project: string | null;
	board: BoardView;
	projects: KanbanProject[];
	/** label pool offered by the UI (registered project labels + labels in use) */
	labels: string[];
	/** assignee pool offered by the UI (assignees in use on the shown board(s)) */
	assignees: string[];
	/** the actor web mutations are recorded as (`human:$USER`) */
	actor: KanbanActor;
	current: { cwd: string | null; projectId: string | null };
}

export interface KanbanComment {
	ts: number;
	actor: KanbanActor;
	body: string;
}

export interface KanbanEvent {
	ts: number;
	actor: KanbanActor;
	item: number;
	op: string;
	patch: Record<string, [unknown, unknown]>;
	rev: number;
}

export interface ItemRefSummary {
	number: number;
	title: string;
	status: string;
}

export interface ItemPayload {
	view: {
		item: KanbanItemView;
		children: number[];
		comments: KanbanComment[];
		events: KanbanEvent[];
	};
	childItems: ItemRefSummary[];
	parentItem: ItemRefSummary | null;
	columns: ColumnDef[];
	actor: KanbanActor;
}

export interface RpcFailure {
	ok: false;
	code: string;
	error: string;
	current?: KanbanItemView;
	fields?: string[];
}

// ---------------------------------------------------------------------------
// Column / order math
// ---------------------------------------------------------------------------

export interface Orderable {
	order: number;
	number: number;
}

/** Ascending `order`, item number breaking ties — mirrors `compareItems` in model.ts. */
export function compareOrder(a: Orderable, b: Orderable): number {
	if (a.order !== b.order) return a.order < b.order ? -1 : 1;
	return a.number - b.number;
}

export function sortByOrder<T extends Orderable>(items: readonly T[]): T[] {
	return [...items].sort(compareOrder);
}

/**
 * The float `order` for dropping a card at `index` between `items` (already
 * sorted, WITHOUT the dragged card). Same convention as the store's
 * `tailOrder`: one ORDER_STEP past the last entry; before the first entry one
 * step below it; between two neighbours their midpoint. The store re-spaces a
 * column when two neighbours end up closer than its minimum gap.
 */
export function insertionOrder(items: readonly { order: number }[], index: number): number {
	if (items.length === 0) return ORDER_STEP;
	const requested = Number.isFinite(index) ? Math.floor(index) : items.length;
	const at = Math.max(0, Math.min(items.length, requested));
	if (at <= 0) return items[0].order - ORDER_STEP;
	if (at >= items.length) return items[items.length - 1].order + ORDER_STEP;
	return (items[at - 1].order + items[at].order) / 2;
}

/**
 * The column id an item must be moved to so it lands in `targetColumnId`.
 * A board column is addressed by its own id, the global view by its canonical
 * group id (`done` in every board); `unknown` (items whose status names no
 * column) is never a valid target.
 */
export function columnDropStatus(columns: readonly ColumnDef[], targetColumnId: string): string | null {
	if (targetColumnId.length === 0 || targetColumnId === "unknown") return null;
	if (columns.some((column) => column.id === targetColumnId)) return targetColumnId;
	const byCanonical = columns.find((column) => column.canonical === targetColumnId);
	return byCanonical ? byCanonical.id : null;
}

export interface MoveItemLike {
	project: string;
	number: number;
	status: string;
	order: number;
}

export interface MovePlan {
	status: string;
	/** omitted: the store appends to the column tail */
	order?: number;
	/** the drop point is where the item already is: nothing to send */
	noop: boolean;
}

export type MovePlanResult = ({ ok: true } & MovePlan) | { ok: false; error: string };

/**
 * Turn a drop point (`targetColumn` + `index` inside that column's rendered
 * cards) into the `move` call to send.
 *
 * Project view: a real insertion — the order is computed from the target
 * column's cards without the dragged one, so intra-column drops work.
 * Global view: cards of several boards share one column, so their `order`
 * values are unrelated; a drop only changes the column and the item goes to
 * the tail of its own project's column (`order` omitted).
 */
export function planMove(args: {
	scope: "project" | "all";
	item: MoveItemLike;
	targetColumn: string;
	index: number;
	/** cards currently rendered in the target column (any project, dragged one included) */
	columnItems: readonly MoveItemLike[];
	/** columns of the dragged item's own project */
	projectColumns: readonly ColumnDef[];
}): MovePlanResult {
	const status = columnDropStatus(args.projectColumns, args.targetColumn);
	if (status === null) {
		return { ok: false, error: `no column "${args.targetColumn}" on this board` };
	}
	if (args.scope === "all") {
		if (status === args.item.status) return { ok: true, status, noop: true };
		return { ok: true, status, noop: false };
	}
	const others = sortByOrder(
		args.columnItems.filter(
			(entry) => !(entry.project === args.item.project && entry.number === args.item.number),
		),
	);
	const order = insertionOrder(others, args.index);
	if (status === args.item.status && order === args.item.order) {
		return { ok: true, status, order, noop: true };
	}
	return { ok: true, status, order, noop: false };
}

/** Find one item in a board view (any column), or null. */
export function findItemInBoard(
	board: BoardView | null | undefined,
	project: string,
	number: number,
): KanbanItemView | null {
	if (!board) return null;
	for (const column of board.columns) {
		for (const item of column.items) {
			if (item.number === number && item.project === project) return item;
		}
	}
	return null;
}

export function itemKeyOf(project: string, number: number): string {
	return `${project}#${number}`;
}

/** The columns a project's board resolves to (falls back to the five defaults). */
export function projectColumns(project: KanbanProject | undefined | null): ColumnDef[] {
	const columns = project?.columns ?? [];
	return columns.length > 0 ? columns : [...DEFAULT_COLUMNS];
}

// ---------------------------------------------------------------------------
// Dates and times
// ---------------------------------------------------------------------------

/** Local calendar day of a timestamp as `YYYY-MM-DD`. */
export function isoDay(ts: number): string {
	const date = new Date(ts);
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export type DueState = "none" | "overdue" | "today" | "soon" | "open";

/** How a `dueDate` reads today: overdue, due today, due within two days, open. */
export function dueState(dueDate: string | undefined | null, now: number = Date.now()): DueState {
	if (typeof dueDate !== "string" || !ISO_DATE.test(dueDate)) return "none";
	const today = isoDay(now);
	if (dueDate < today) return "overdue";
	if (dueDate === today) return "today";
	if (dueDate <= isoDay(now + 2 * 86_400_000)) return "soon";
	return "open";
}

/** Compact "how long ago": `just now`, `5m ago`, `3h ago`, `2d ago`, else the day. */
export function formatAgo(ts: number, now: number = Date.now()): string {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const diff = now - ts;
	if (diff < 45_000) return "just now";
	const minutes = Math.max(1, Math.round(diff / 60_000));
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.round(hours / 24);
	if (days < 30) return `${days}d ago`;
	return isoDay(ts);
}

// ---------------------------------------------------------------------------
// Item form <-> patch
// ---------------------------------------------------------------------------

/** The editable fields of the detail drawer (strings so inputs stay controlled). */
export interface ItemFormValues {
	title: string;
	description: string;
	weight: string;
	startDate: string;
	dueDate: string;
	assignees: string[];
	labels: string[];
	status: string;
	parent: string;
}

export function formFromItem(item: KanbanItemView): ItemFormValues {
	return {
		title: item.title,
		description: item.description ?? "",
		weight: item.weight === undefined ? "" : String(item.weight),
		startDate: item.startDate ?? "",
		dueDate: item.dueDate ?? "",
		assignees: [...item.assignees],
		labels: [...item.labels],
		status: item.status,
		parent: item.parent === undefined ? "" : String(item.parent),
	};
}

/** The `update` patch fields the form owns (status/parent go through their own RPCs). */
export interface FormPatch {
	title?: string;
	description?: string;
	weight?: number | null;
	startDate?: string | null;
	dueDate?: string | null;
}

/** Only the fields that actually differ — an edit never stomps a concurrent one. */
export function patchFromForm(base: ItemFormValues, values: ItemFormValues): FormPatch {
	const patch: FormPatch = {};
	if (values.title.trim() !== base.title.trim()) patch.title = values.title.trim();
	if (values.description !== base.description) patch.description = values.description;
	if (values.weight.trim() !== base.weight.trim()) {
		const raw = values.weight.trim();
		patch.weight = raw.length === 0 ? null : Number(raw);
	}
	if (values.startDate !== base.startDate) patch.startDate = values.startDate.length === 0 ? null : values.startDate;
	if (values.dueDate !== base.dueDate) patch.dueDate = values.dueDate.length === 0 ? null : values.dueDate;
	return patch;
}

export function formDirty(base: ItemFormValues, values: ItemFormValues): boolean {
	return Object.keys(patchFromForm(base, values)).length > 0;
}

/** Inline validation before the form is sent (null = valid). */
export function validateForm(values: ItemFormValues): string | null {
	if (values.title.trim().length === 0) return "title is required";
	const weight = values.weight.trim();
	if (weight.length > 0 && !Number.isFinite(Number(weight))) return "weight must be a number";
	if (values.startDate.length > 0 && !ISO_DATE.test(values.startDate)) return "start date must be YYYY-MM-DD";
	if (values.dueDate.length > 0 && !ISO_DATE.test(values.dueDate)) return "due date must be YYYY-MM-DD";
	return null;
}

// ---------------------------------------------------------------------------
// Event lines
// ---------------------------------------------------------------------------

const VALUE_MAX_CHARS = 28;

function describeValue(value: unknown): string {
	if (value === null || value === undefined) return "—";
	if (typeof value === "string") {
		const text = value.replace(/\s+/g, " ").trim();
		if (text.length === 0) return "empty";
		return text.length > VALUE_MAX_CHARS ? `${text.slice(0, VALUE_MAX_CHARS - 1)}…` : text;
	}
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (Array.isArray(value)) {
		const parts = value.map((entry) =>
			typeof entry === "string" || typeof entry === "number" ? String(entry) : JSON.stringify(entry),
		);
		const text = parts.join(", ");
		if (text.length === 0) return "—";
		return text.length > VALUE_MAX_CHARS ? `${text.slice(0, VALUE_MAX_CHARS - 1)}…` : text;
	}
	return "{…}";
}

/** One history line: `move · status: todo → doing`. */
export function eventSummary(event: Pick<KanbanEvent, "op" | "patch">): string {
	const entries = Object.entries(event.patch ?? {});
	if (entries.length === 0) return event.op;
	const parts = entries.map(([field, change]) => {
		const before = Array.isArray(change) ? change[0] : undefined;
		const after = Array.isArray(change) ? change[1] : undefined;
		return `${field}: ${describeValue(before)} → ${describeValue(after)}`;
	});
	return `${event.op} · ${parts.join(", ")}`;
}
