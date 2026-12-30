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

/** Contribution id of the `main` view (replaces the session window); `sidebar.actions` toggles it. */
export const KANBAN_PANEL_ID = "pi-panel.kanban";
/** Must match `ORDER_STEP` in `kanban/model.ts`. */
export const ORDER_STEP = 1048576;
/** Cap on the `q` search text that goes into the board query / SSE stream. */
export const POLL_QUERY_MAX_CHARS = 200;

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
	/**
	 * items of this column hidden because they are closed (archived), counted
	 * among those that match every other filter; omitted (or 0) when none are
	 */
	closed?: number;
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
	/** the board being shown (null for the global overview or when none exists) */
	project: string | null;
	board: BoardView;
	projects: KanbanProject[];
	/** label pool offered by the UI (registered project labels + labels in use) */
	labels: string[];
	/** assignee pool offered by the UI (assignees in use on the shown board(s)) */
	assignees: string[];
	/** the actor web mutations are recorded as (`human:$USER`) */
	actor: KanbanActor;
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
	/** project_delete refused by a non-empty board: how many items it holds */
	items?: number;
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

/**
 * Where the drag insertion line goes inside a column's rendered cards: the
 * index of the card the line is drawn *before*, or `keys.length` to append at
 * the tail. `null` when the column is not the drop target.
 *
 * `dropIndex` counts the cards WITHOUT the dragged one (that is what
 * `resolveDropTarget` measures), while the line is rendered into the list that
 * still contains the dragged card — hence the skip.
 */
export function dropLineIndex(input: {
	/** rendered card keys of the column, in order (dragged card included) */
	keys: readonly string[];
	/** key of the card being dragged, or null */
	draggedKey: string | null;
	/** is this column the current drop target? */
	isTarget: boolean;
	dropIndex: number;
}): number | null {
	if (!input.isTarget) return null;
	const target = Math.max(0, Math.trunc(Number.isFinite(input.dropIndex) ? input.dropIndex : 0));
	let seen = 0;
	for (let index = 0; index < input.keys.length; index += 1) {
		if (input.keys[index] === input.draggedKey) continue;
		if (seen === target) return index;
		seen += 1;
	}
	return input.keys.length;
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

/**
 * Project id format: a lowercase slug — mirrors `PROJECT_ID_PATTERN` in
 * `kanban/model.ts`.
 */
export const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * Must match `slugifyProjectId` in `kanban/model.ts` (that module imports
 * `node:os`, so the browser bundle can not import it): the store slugifies an
 * explicit project id, so the dialog can show what will actually be saved.
 */
export function slugifyProjectId(value: string): string {
	const slug = value
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/g, "");
	return slug.length > 0 ? slug : "project";
}

/** The columns a project's board resolves to (falls back to the five defaults). */
export function projectColumns(project: KanbanProject | undefined | null): ColumnDef[] {
	const columns = project?.columns ?? [];
	return columns.length > 0 ? columns : [...DEFAULT_COLUMNS];
}

// ---------------------------------------------------------------------------
// Project form <-> RPC patch
// ---------------------------------------------------------------------------

/** Editable fields of the project dialog (strings so the inputs stay controlled). */
export interface ProjectFormValues {
	/** the explicit id of a NEW project (ignored when editing) */
	id: string;
	name: string;
	description: string;
	/** one repository (remote url or local path) per line */
	repos: string;
	/** one local directory per line */
	paths: string;
	/** one column per line: `id | Name | canonical | done` */
	columns: string;
}

export const PROJECTS_TEXT_HINT = "one per line";
export const PROJECTS_COLUMNS_HINT = "id | Name | canonical | done — one column per line";

function textLines(text: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.length === 0 || seen.has(line)) continue;
		seen.add(line);
		out.push(line);
	}
	return out;
}

export function reposToText(repos: readonly { remote?: string; path?: string; branch?: string }[]): string {
	return repos
		.map((repo) => repo.remote ?? repo.path ?? "")
		.filter((value) => value.length > 0)
		.join("\n");
}

/**
 * One repo per line. The textarea only shows `remote ?? path`, so when the
 * original list is given, a line that still matches it keeps its whole
 * `{ remote, path, branch }` object: editing one entry never drops the fields
 * the dialog does not display. A new or edited line stays plain text (the store
 * normalises it).
 */
export function reposFromText(
	text: string,
	base?: readonly { remote?: string; path?: string; branch?: string }[],
): (string | { remote?: string; path?: string; branch?: string })[] {
	const byLine = new Map<string, { remote?: string; path?: string; branch?: string }>();
	for (const repo of base ?? []) {
		const line = (repo.remote ?? repo.path ?? "").trim();
		if (line.length > 0 && !byLine.has(line)) byLine.set(line, repo);
	}
	return textLines(text).map((line) => byLine.get(line) ?? line);
}

export function pathsToText(paths: readonly string[]): string {
	return paths.join("\n");
}

export function pathsFromText(text: string): string[] {
	return textLines(text);
}

export function columnsToText(columns: readonly ColumnDef[]): string {
	return columns
		.map((column) => [column.id, column.name, column.canonical, column.done ? "done" : "open"].join(" | "))
		.join("\n");
}

/**
 * Parse `id | Name | canonical | done` lines (name/canonical default to the id,
 * `done` defaults to `canonical === "done"`); blank lines and duplicate ids are
 * dropped, and an empty list means "the defaults".
 */
export function columnsFromText(text: string): ColumnDef[] {
	const out: ColumnDef[] = [];
	const seen = new Set<string>();
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		const parts = trimmed.split("|").map((part) => part.trim());
		const id = parts[0] ?? "";
		if (id.length === 0 || seen.has(id)) continue;
		seen.add(id);
		const name = parts[1] !== undefined && parts[1].length > 0 ? parts[1] : id;
		const canonical = parts[2] !== undefined && parts[2].length > 0 ? parts[2] : id;
		const flag = (parts[3] ?? "").toLowerCase();
		const done =
			flag.length === 0
				? canonical === "done"
				: flag === "done" || flag === "true" || flag === "yes" || flag === "1" || flag === "x";
		out.push({ id, name, canonical, done });
	}
	return out;
}

export function projectFormFromProject(project: KanbanProject | null | undefined): ProjectFormValues {
	return {
		id: project?.id ?? "",
		name: project?.name ?? "",
		description: project?.description ?? "",
		repos: reposToText(project?.repos ?? []),
		paths: pathsToText(project?.paths ?? []),
		columns: columnsToText(project?.columns ?? []),
	};
}

/** The `project_update` patch fields the dialog owns. */
export interface ProjectPatch {
	name?: string;
	description?: string | null;
	repos?: Array<string | { remote?: string; path?: string; branch?: string }>;
	paths?: string[];
	columns?: ColumnDef[];
}

/**
 * Only the fields that actually differ — a save never stomps a concurrent edit.
 * `baseRepos` is the project's current `repos` list: it lets an untouched repo
 * line keep the `path`/`branch` the textarea does not show.
 */
export function projectPatchFromForm(
	base: ProjectFormValues,
	values: ProjectFormValues,
	baseRepos?: readonly { remote?: string; path?: string; branch?: string }[],
): ProjectPatch {
	const patch: ProjectPatch = {};
	if (values.name.trim() !== base.name.trim()) patch.name = values.name.trim();
	if (values.description.trim() !== base.description.trim()) {
		const text = values.description.trim();
		patch.description = text.length > 0 ? text : null;
	}
	const repoLines = reposFromText(values.repos);
	if (JSON.stringify(repoLines) !== JSON.stringify(reposFromText(base.repos))) {
		patch.repos = reposFromText(values.repos, baseRepos);
	}
	const paths = pathsFromText(values.paths);
	if (JSON.stringify(paths) !== JSON.stringify(pathsFromText(base.paths))) patch.paths = paths;
	const columns = columnsFromText(values.columns);
	if (JSON.stringify(columns) !== JSON.stringify(columnsFromText(base.columns))) {
		patch.columns = columns;
	}
	return patch;
}

export function projectFormDirty(base: ProjectFormValues, values: ProjectFormValues): boolean {
	return Object.keys(projectPatchFromForm(base, values)).length > 0;
}

/**
 * Inline validation before the project form is sent (null = valid). The id is
 * NOT restricted to a slug: the store slugifies whatever it is given
 * (`"My Project"` → `my-project`), exactly like the tool, the CLI and the RPC —
 * the dialog shows the slug the id will be saved under (`projectslugPreview`).
 */
export function validateProjectForm(values: ProjectFormValues, opts: { isNew: boolean }): string | null {
	if (values.name.trim().length === 0) return "name is required";
	// No id check: the store slugifies every explicit id, and an existing project
	// keeps its own (`opts.isNew` only says whether the id field is shown).
	void opts.isNew;
	return null;
}

/** The id a new project's explicit id will be stored under (`""` = none typed). */
export function projectIdPreview(id: string): string {
	const trimmed = id.trim();
	return trimmed.length === 0 ? "" : slugifyProjectId(trimmed);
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

// ---------------------------------------------------------------------------
// Colour tones (column dots, label dots)
// ---------------------------------------------------------------------------
//
// The plugin CSS maps each tone to a host variable (`--accent`, `--amber`,
// `--blue`, `--purple`, `--red`, and the neutral `--kb-dot-dim`), so a tone is
// only a semantic bucket: it never carries a colour value and therefore reads
// the same in the dark and the light theme. The hash only depends on the
// label/column string, so the same label keeps its dot everywhere.

export type Tone = "accent" | "amber" | "blue" | "purple" | "red" | "dim";
export type ColumnTone = Tone;
export type LabelTone = Tone;

/** Hash ring for columns that name no canonical column. */
export const COLUMN_TONES: readonly ColumnTone[] = ["blue", "purple", "amber", "accent", "dim"];
/** Hash ring for labels (`dim` is reserved for a blank label). */
export const LABEL_TONES: readonly LabelTone[] = ["accent", "blue", "amber", "purple", "red"];

/** The five default columns (+ `blocked`) keyed by canonical group / id. */
const CANONICAL_TONE: Record<string, ColumnTone> = {
	doing: "amber",
	todo: "blue",
	planning: "purple",
	idea: "dim",
	done: "accent",
	blocked: "red",
};

/** FNV-1a 32-bit: stable across runs/platforms (no locale, no `Math.random`). */
export function hash32(value: string): number {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash >>> 0;
}

/**
 * The dot tone of a board column: `canonical` wins (so a renamed Todo keeps
 * the todo blue), an unknown bucket is always red, and any other custom column
 * gets a stable hash pick.
 */
export function columnTone(column: { id: string; canonical?: string }): ColumnTone {
	if (column.id === "unknown" || column.canonical === "unknown") return "red";
	const byCanonical = CANONICAL_TONE[column.canonical ?? ""] ?? CANONICAL_TONE[column.id];
	if (byCanonical !== undefined) return byCanonical;
	return COLUMN_TONES[hash32(column.id) % COLUMN_TONES.length];
}

/** The dot tone of a label chip; the string is trimmed and lowercased first. */
export function labelTone(label: string): LabelTone {
	const key = label.trim().toLowerCase();
	if (key.length === 0) return "dim";
	return LABEL_TONES[hash32(key) % LABEL_TONES.length];
}

// ---------------------------------------------------------------------------
// Board layout metrics (the CSS breakpoints, as pure functions)
// ---------------------------------------------------------------------------

/** Viewport breakpoints of the board media queries (px). */
export const BOARD_BREAKPOINTS = { wide: 1200, mid: 900, narrow: 640 } as const;
/** Column width per breakpoint (px); below `narrow` the CSS uses `min(82vw, 320px)`. */
export const COLUMN_WIDTH_PX = { wide: 288, mid: 264, narrow: 240, mobileMax: 320, mobileVw: 0.82 } as const;

/** Rendered column width at `viewportWidth` (mirrors the `.pi-kanban` media queries). */
export function columnWidthPx(viewportWidth: number): number {
	const width = Number.isFinite(viewportWidth) ? viewportWidth : BOARD_BREAKPOINTS.wide;
	if (width >= BOARD_BREAKPOINTS.wide) return COLUMN_WIDTH_PX.wide;
	if (width >= BOARD_BREAKPOINTS.mid) return COLUMN_WIDTH_PX.mid;
	if (width >= BOARD_BREAKPOINTS.narrow) return COLUMN_WIDTH_PX.narrow;
	return Math.min(Math.round(width * COLUMN_WIDTH_PX.mobileVw), COLUMN_WIDTH_PX.mobileMax);
}

/** The `--kb-col-w` value the CSS sets at `viewportWidth`. */
export function columnWidthCss(viewportWidth: number): string {
	const width = Number.isFinite(viewportWidth) ? viewportWidth : BOARD_BREAKPOINTS.wide;
	return width >= BOARD_BREAKPOINTS.narrow ? `${columnWidthPx(width)}px` : "min(82vw, 320px)";
}

// ---------------------------------------------------------------------------
// Toolbar filter state
// ---------------------------------------------------------------------------

/** The three board filters the toolbar owns (all empty = unfiltered). */
export interface BoardFilters {
	q: string;
	assignee: string;
	label: string;
}

export const EMPTY_FILTERS: BoardFilters = { q: "", assignee: "", label: "" };

/** The search box text as it goes into the query: trimmed and capped. */
export function normalizeQuery(search: string, max: number = POLL_QUERY_MAX_CHARS): string {
	const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : POLL_QUERY_MAX_CHARS;
	return search.trim().slice(0, limit);
}

/** How many of the three filters are active (0..3). */
export function activeFilterCount(filters: BoardFilters): number {
	let count = 0;
	if (filters.q.trim().length > 0) count += 1;
	if (filters.assignee.trim().length > 0) count += 1;
	if (filters.label.trim().length > 0) count += 1;
	return count;
}

export function hasActiveFilters(filters: BoardFilters): boolean {
	return activeFilterCount(filters) > 0;
}

/** Items rendered on a board view (the toolbar result count). */
export function boardItemCount(board: Pick<BoardView, "columns">): number {
	return board.columns.reduce((total, column) => total + column.items.length, 0);
}

/**
 * Items hidden because they are closed (archived), counted across the columns
 * the payload carries. The project view keeps every declared column, so this
 * is the real number there; the global overview drops empty columns, so a
 * board whose items are *all* closed reports 0 here.
 */
export function closedCountOf(board: Pick<BoardView, "columns">): number {
	return board.columns.reduce((total, column) => total + (column.closed ?? 0), 0);
}

/** What the board body must show instead of columns (null = render the columns). */
export type EmptyKind = "no-projects" | "unknown-project" | "no-matches" | "all-closed" | "no-items";

/**
 * Which empty state a board payload calls for.
 *
 * The two payload shapes behave differently: a project board keeps every
 * declared column even when all of them are empty, while the global overview
 * drops empty columns. So "nothing matched the filters" is
 * `columns.length === 0 || every column empty`, and it must be checked before
 * "no items yet" but after "no projects" / "unknown project". A project board
 * with declared columns and no items at all keeps rendering its (empty)
 * columns, so the column `+` buttons stay reachable.
 *
 * `all-closed` comes before "no items yet": when every item that would show is
 * just closed, "No items yet" would be a lie — the payload counts them
 * (`columns[].closed`, computed among the items matching the other filters), so
 * the board can say so and offer to show them.
 */
export function emptyStateOf(payload: BoardPayload, filters: BoardFilters = EMPTY_FILTERS): EmptyKind | null {
	const columns = payload.board.columns;
	if (columns.some((column) => column.items.length > 0)) return null;
	const unknownProject =
		payload.project !== null && !payload.projects.some((project) => project.id === payload.project);
	if (unknownProject) return "unknown-project";
	if (payload.projects.length === 0 && columns.length === 0) return "no-projects";
	if (closedCountOf(payload.board) > 0) return "all-closed";
	if (hasActiveFilters(filters)) return "no-matches";
	if (columns.length === 0) return "no-items";
	return null;
}

// ---------------------------------------------------------------------------
// Drawer helpers
// ---------------------------------------------------------------------------

/** `agent:worker` → `worker`: the kind prefix is noise in a chip or avatar. */
export function shortActor(id: string): string {
	const trimmed = id.trim();
	return trimmed.startsWith("agent:") || trimmed.startsWith("human:")
		? trimmed.slice(trimmed.indexOf(":") + 1)
		: trimmed;
}

/** One-character avatar initial for an actor id or a display name. */
export function avatarInitial(idOrName: string): string {
	const name = shortActor(idOrName);
	const first = [...name][0];
	return first === undefined ? "?" : first.toUpperCase();
}

/** How many child items sit in a `done` column (the drawer progress bar). */
export interface ChildProgress {
	done: number;
	total: number;
}

export function childProgress(
	childItems: readonly { status: string }[],
	columns: readonly ColumnDef[],
): ChildProgress {
	const done = new Set(columns.filter((column) => column.done).map((column) => column.id));
	const closedCanonical = new Set(columns.filter((column) => column.done).map((column) => column.canonical));
	let finished = 0;
	for (const child of childItems) {
		if (done.has(child.status) || closedCanonical.has(child.status)) finished += 1;
	}
	return { done: finished, total: childItems.length };
}

// ---------------------------------------------------------------------------
// Detail drawer geometry
// ---------------------------------------------------------------------------

/** viewports at or below this show the property rail as a collapsible block */
export const DRAWER_RAIL_BREAKPOINT_PX = 820;
export const DRAWER_WIDE_BREAKPOINT_PX = 1100;
/** the detail drawer's two desktop widths (below 820 it is full width) */
export const DRAWER_WIDTH_PX = { wide: 880, mid: 780 } as const;

/**
 * The detail drawer width for a viewport, mirroring the CSS media queries:
 * 880px at and above 1101px, 780px at and below 1100px, 100% at and below 820px.
 */
export function drawerWidthCss(viewportWidth: number): string {
	if (!Number.isFinite(viewportWidth)) return `${DRAWER_WIDTH_PX.wide}px`;
	if (viewportWidth <= DRAWER_RAIL_BREAKPOINT_PX) return "100%";
	if (viewportWidth <= DRAWER_WIDE_BREAKPOINT_PX) return `${DRAWER_WIDTH_PX.mid}px`;
	return `${DRAWER_WIDTH_PX.wide}px`;
}

/** The property rail is a permanent column on wide screens and collapsed on narrow ones. */
export function drawerRailOpen(viewportWidth: number): boolean {
	if (!Number.isFinite(viewportWidth)) return true;
	return viewportWidth > DRAWER_RAIL_BREAKPOINT_PX;
}

/** Absolute local time, `YYYY-MM-DD HH:mm` (tooltips and the drawer footer). */
export function isoDateTime(ts: number): string {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const date = new Date(ts);
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${isoDay(ts)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Local midnight of a `YYYY-MM-DD` day, or null when the string is not a day. */
function dayStart(day: string): number | null {
	if (!ISO_DATE.test(day)) return null;
	const [year, month, date] = day.split("-").map((part) => Number.parseInt(part, 10));
	if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(date)) return null;
	return new Date(year, month - 1, date).getTime();
}

/**
 * How a due date reads in the drawer's property rail: `2d overdue`, `today`,
 * `in 2d`, the plain day, or an em dash when nothing is set.
 */
export function dueLabel(dueDate: string | undefined | null, now: number = Date.now()): string {
	const state = dueState(dueDate, now);
	if (state === "none") return "—";
	const day = dueDate as string;
	if (state === "open") return day;
	const due = dayStart(day);
	const today = dayStart(isoDay(now));
	if (due === null || today === null) return day;
	const days = Math.round((due - today) / 86_400_000);
	if (state === "today") return "today";
	if (state === "overdue") return `${Math.max(1, -days)}d overdue`;
	return `in ${Math.max(1, days)}d`;
}

/** Toggle one value in a multi-select (the assignee / label popovers). */
export function toggleValue(list: readonly string[], value: string): string[] {
	return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}

// ---------------------------------------------------------------------------
// Markdown (a small GFM subset) — pure parser, rendered as React elements
// ---------------------------------------------------------------------------

export type MdInline =
	| { kind: "text"; text: string }
	| { kind: "br" }
	| { kind: "code"; text: string }
	| { kind: "strong"; text: string }
	| { kind: "em"; text: string }
	| { kind: "del"; text: string }
	| { kind: "link"; text: string; href: string };

export interface MdItem {
	depth: number;
	task: boolean | null;
	spans: MdInline[];
}

export type MdBlock =
	| { kind: "p"; spans: MdInline[] }
	| { kind: "h"; level: number; spans: MdInline[] }
	| { kind: "code"; lang: string; text: string }
	| { kind: "list"; ordered: boolean; start: number; items: MdItem[] }
	| { kind: "quote"; spans: MdInline[] }
	| { kind: "hr" }
	| { kind: "image"; alt: string; src: string };

/** Lines past this are dropped: a description is never a novel. */
const MD_MAX_LINES = 2000;
/**
 * A link's label and `](href "title")` tail are capped so probing a `[` is O(1):
 * a 200k description full of stray `[` (DESCRIPTION_MAX_CHARS) stays linear.
 */
const MD_LINK_TEXT_MAX = 512;
const MD_LINK_TAIL_MAX = 2048;
const MD_SPACE = /\s/;

const MD_FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)\s*$/;
const MD_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const MD_HR = /^\s{0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;
const MD_QUOTE = /^\s{0,3}>\s?(.*)$/;
const MD_IMAGE = /^\s{0,3}!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/;
const MD_LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const MD_TASK = /^\[([ xX])\]\s+(.*)$/;

function isMdBlockStart(line: string): boolean {
	return (
		MD_FENCE.test(line) ||
		MD_HEADING.test(line) ||
		MD_HR.test(line) ||
		MD_QUOTE.test(line) ||
		MD_IMAGE.test(line) ||
		MD_LIST.test(line)
	);
}

function pushText(spans: MdInline[], text: string): void {
	if (text.length === 0) return;
	const last = spans[spans.length - 1];
	if (last !== undefined && last.kind === "text") last.text += text;
	else spans.push({ kind: "text", text });
}

/** Index of the closing delimiter for an emphasis run, or -1. */
function findClose(text: string, marker: string, from: number): number {
	let at = text.indexOf(marker, from);
	while (at !== -1) {
		// `_` inside a word (snake_case) does not close an emphasis run
		if (marker[0] !== "_" || at + marker.length >= text.length || !/[A-Za-z0-9]/.test(text[at + marker.length])) return at;
		at = text.indexOf(marker, at + 1);
	}
	return -1;
}

/**
 * Validates the `](href "title")` tail of an inline link, given the `]` and the
 * `)` that closes it (both already located): `\s*([^)\s]+)(?:\s+"[^"]*")?\s*`.
 * Returns the href, or null when the tail is not a link (the `[` stays text).
 */
function mdLinkHref(source: string, labelEnd: number, parenEnd: number): string | null {
	let cursor = labelEnd + 2;
	while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	const urlStart = cursor;
	while (cursor < parenEnd && !MD_SPACE.test(source[cursor])) cursor += 1;
	if (cursor === urlStart) return null;
	const href = source.slice(urlStart, cursor);
	if (cursor === parenEnd) return href;
	while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	if (source.charCodeAt(cursor) === 34) {
		const quoteEnd = source.indexOf('"', cursor + 1);
		if (quoteEnd === -1 || quoteEnd >= parenEnd) return null;
		cursor = quoteEnd + 1;
		while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	}
	return cursor === parenEnd ? href : null;
}

/**
 * Inline markdown of one block: code spans, `**strong**`, `*em*`, `~~del~~`,
 * `[text](url)`, bare http(s) links and hard line breaks. Anything that does
 * not match stays literal text; unknown syntax degrades to text, never throws.
 *
 * Linear in the input: the scan never copies the remainder of the line and every
 * lookahead is bounded or memoised, so a description made of 200k `[` parses in
 * milliseconds instead of minutes.
 */
export function parseMarkdownInline(source: string): MdInline[] {
	const spans: MdInline[] = [];
	let text = "";
	const flush = (): void => {
		pushText(spans, text);
		text = "";
	};
	// `index` only ever moves forward, so the next `]` / `)` can be memoised: each
	// character is scanned at most once across the whole loop (a cached -1 means
	// the delimiter does not occur again at all).
	let nextLabel = -2;
	let nextParen = -2;
	const nextIndex = (target: string, from: number, cached: number): number => {
		if (cached === -1) return -1;
		if (cached >= from) return cached;
		return source.indexOf(target, from);
	};
	let index = 0;
	while (index < source.length) {
		const char = source[index];
		if (char === "\n") {
			flush();
			spans.push({ kind: "br" });
			index += 1;
			continue;
		}
		if (char === "`") {
			const close = source.indexOf("`", index + 1);
			if (close > index + 1) {
				flush();
				spans.push({ kind: "code", text: source.slice(index + 1, close) });
				index = close + 1;
				continue;
			}
		}
		const paired = ["**", "__", "~~", "*", "_"] as const;
		let matched = false;
		// every emphasis marker starts with one of these three characters
		if (char === "*" || char === "_" || char === "~") {
			for (const marker of paired) {
				if (!source.startsWith(marker, index)) continue;
				if (marker.length === 1 && source.startsWith(`${marker}${marker}`, index)) continue;
				// a single `_` only opens at a word boundary
				if (marker === "_" && index > 0 && /[A-Za-z0-9]/.test(source[index - 1])) continue;
				const close = findClose(source, marker, index + marker.length);
				if (close <= index + marker.length) continue;
				const inner = source.slice(index + marker.length, close);
				if (inner.trim().length === 0) continue;
				flush();
				const kind = marker.length === 2 ? (marker === "~~" ? "del" : "strong") : "em";
				spans.push({ kind, text: inner });
				index = close + marker.length;
				matched = true;
				break;
			}
		}
		if (matched) continue;
		if (char === "[") {
			nextLabel = nextIndex("]", index + 1, nextLabel);
			if (
				nextLabel !== -1 &&
				nextLabel - index <= MD_LINK_TEXT_MAX &&
				source.charCodeAt(nextLabel + 1) === 40 /* ( */
			) {
				nextParen = nextIndex(")", nextLabel + 2, nextParen);
				if (nextParen !== -1 && nextParen - nextLabel <= MD_LINK_TAIL_MAX) {
					const href = mdLinkHref(source, nextLabel, nextParen);
					if (href !== null) {
						flush();
						spans.push({ kind: "link", text: source.slice(index + 1, nextLabel), href });
						index = nextParen + 1;
						continue;
					}
				}
			}
		}
		const scheme = source.startsWith("https://", index) ? 8 : source.startsWith("http://", index) ? 7 : 0;
		if (scheme > 0 && (index === 0 || /[\s(]/.test(source[index - 1]))) {
			let end = index;
			while (end < source.length) {
				const next = source[end];
				if (MD_SPACE.test(next) || next === "<" || next === ">" || next === "(" || next === ")") break;
				end += 1;
			}
			if (end > index + scheme) {
				const url = source.slice(index, end).replace(/[.,;:]+$/, "");
				flush();
				spans.push({ kind: "link", text: url, href: url });
				index += url.length;
				continue;
			}
		}
		text += char;
		index += 1;
	}
	flush();
	return spans;
}

/**
 * Parse the supported markdown subset into block nodes. Blank-line separated
 * paragraphs, `#` headings, fenced code, lists (nested by indent, `[ ]` tasks),
 * block quotes, rules and standalone images. Never throws.
 */
export function parseMarkdown(source: string): MdBlock[] {
	if (typeof source !== "string" || source.length === 0) return [];
	const lines = source.replace(/\r\n?/g, "\n").split("\n").slice(0, MD_MAX_LINES);
	const blocks: MdBlock[] = [];
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (line.trim().length === 0) {
			index += 1;
			continue;
		}
		const fence = MD_FENCE.exec(line);
		if (fence !== null) {
			const marker = fence[1];
			const language = fence[2] ?? "";
			const body: string[] = [];
			index += 1;
			while (index < lines.length) {
				const closing = MD_FENCE.exec(lines[index]);
				if (closing !== null && closing[1][0] === marker[0] && closing[1].length >= marker.length) {
					index += 1;
					break;
				}
				body.push(lines[index]);
				index += 1;
			}
			blocks.push({ kind: "code", lang: language, text: body.join("\n") });
			continue;
		}
		const heading = MD_HEADING.exec(line);
		if (heading !== null) {
			blocks.push({
				kind: "h",
				level: heading[1].length,
				spans: parseMarkdownInline(heading[2]),
			});
			index += 1;
			continue;
		}
		if (MD_HR.test(line)) {
			blocks.push({ kind: "hr" });
			index += 1;
			continue;
		}
		const image = MD_IMAGE.exec(line);
		if (image !== null) {
			blocks.push({ kind: "image", alt: image[1], src: image[2] });
			index += 1;
			continue;
		}
		if (MD_QUOTE.test(line)) {
			const quoted: string[] = [];
			while (index < lines.length) {
				const quote = MD_QUOTE.exec(lines[index]);
				if (quote === null) break;
				quoted.push(quote[1]);
				index += 1;
			}
			blocks.push({ kind: "quote", spans: parseMarkdownInline(quoted.join("\n").trim()) });
			continue;
		}
		const listMatch = MD_LIST.exec(line);
		if (listMatch !== null) {
			const ordered = /\d/.test(listMatch[2]);
			const start = ordered ? Number.parseInt(listMatch[2], 10) : 1;
			const items: MdItem[] = [];
			while (index < lines.length) {
				const entry = MD_LIST.exec(lines[index]);
				if (entry === null) break;
				const depth = Math.min(2, Math.floor(entry[1].replace(/\t/g, "  ").length / 2));
				let body = entry[3];
				let task: boolean | null = null;
				const taskMatch = MD_TASK.exec(body);
				if (taskMatch !== null) {
					task = taskMatch[1].toLowerCase() === "x";
					body = taskMatch[2];
				}
				items.push({ depth, task, spans: parseMarkdownInline(body) });
				index += 1;
			}
			blocks.push({ kind: "list", ordered, start: Number.isFinite(start) ? start : 1, items });
			continue;
		}
		const paragraph: string[] = [line.trim()];
		index += 1;
		while (index < lines.length) {
			const next = lines[index];
			if (next.trim().length === 0 || isMdBlockStart(next)) break;
			paragraph.push(next.trim());
			index += 1;
		}
		blocks.push({ kind: "p", spans: parseMarkdownInline(paragraph.join("\n")) });
	}
	return blocks;
}

/**
 * Only `http`/`https`/`mailto` and relative targets survive. Control characters
 * and whitespace are stripped first, so `java\nscript:` is still a scheme and
 * gets refused; `data:`/`vbscript:` and friends are refused outright.
 */
export function safeUrl(raw: string): string | null {
	if (typeof raw !== "string") return null;
	const cleaned = raw.replace(/[\u0000-\u0020\u007f]/g, "");
	if (cleaned.length === 0) return null;
	const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(cleaned);
	if (scheme !== null) {
		const name = scheme[1].toLowerCase();
		return name === "http" || name === "https" || name === "mailto" ? cleaned : null;
	}
	return cleaned;
}

// ---------------------------------------------------------------------------
// Mobile board layout (≤820px): column strip, swipe snapping, move sheet
// ---------------------------------------------------------------------------

/**
 * Viewport breakpoint of the mobile board layout. The same 820px the host uses
 * for `MOBILE_LAYOUT_QUERY` and that `DRAWER_RAIL_BREAKPOINT_PX` collapses the
 * property rail at: one breakpoint, so the three surfaces never drift apart.
 */
export const MOBILE_LAYOUT_BREAKPOINT_PX = 820;

/** Is the mobile board layout in effect at `viewportWidth` (mirrors `@media (max-width: 820px)`)? NaN → false. */
export function isMobileLayout(viewportWidth: number): boolean {
	return Number.isFinite(viewportWidth) && viewportWidth > 0 && viewportWidth <= MOBILE_LAYOUT_BREAKPOINT_PX;
}

/** Column gap of the board (8px on a phone, 10px above 640px) — mirrors `.pi-kanban-board { gap }`. */
export function boardGapPx(viewportWidth: number): number {
	const width = Number.isFinite(viewportWidth) ? viewportWidth : BOARD_BREAKPOINTS.wide;
	return width <= BOARD_BREAKPOINTS.narrow ? 8 : 10;
}

/** How far one column step travels horizontally at `viewportWidth` (column + gap). */
function columnStepPx(viewportWidth: number): number {
	return columnWidthPx(viewportWidth) + boardGapPx(viewportWidth);
}

/** Clamp `value` into `[low, high]` (both inclusive); a non-finite value lands on `low`. */
function clampIndex(value: number, low: number, high: number): number {
	if (!Number.isFinite(value)) return low;
	return Math.min(high, Math.max(low, value));
}

/**
 * Which column the board is parked on for a given `scrollLeft` (rounded to the
 * nearest column, clamped to the board). Used by the column tab strip to follow
 * a swipe: 390px wide → a step is 320 + 8 = 328px, so scrollLeft 336 is column 1.
 */
export function columnIndexFromScroll(args: {
	scrollLeft: number;
	viewportWidth: number;
	columnCount: number;
}): number {
	const count = Math.floor(args.columnCount);
	if (!Number.isFinite(count) || count <= 0) return 0;
	const step = columnStepPx(args.viewportWidth);
	if (!(step > 0)) return 0;
	return Math.round(clampIndex(args.scrollLeft / step, 0, count - 1));
}

/** The `scrollLeft` that parks the board on column `index` (= index × one column step). */
export function columnScrollLeft(args: {
	index: number;
	viewportWidth: number;
	columnCount: number;
}): number {
	const count = Math.floor(args.columnCount);
	if (!Number.isFinite(count) || count <= 0) return 0;
	const step = columnStepPx(args.viewportWidth);
	if (!(step > 0)) return 0;
	return clampIndex(args.index, 0, count - 1) * step;
}

/** The aria-live text for the column strip: `Doing — column 1 of 6`. */
export function columnPositionLabel(index: number, columnCount: number, name?: string): string {
	const count = Math.floor(columnCount);
	if (!Number.isFinite(count) || count <= 0) return "";
	const position = Math.round(clampIndex(index, 0, count - 1)) + 1;
	const trimmed = (name ?? "").trim();
	return `${trimmed.length > 0 ? `${trimmed} — ` : ""}column ${position} of ${count}`;
}

/** One row of the move sheet: a board column the item can be moved into. */
export interface MoveTarget {
	/** board column id (the row's key, and what `jumpToColumn` scrolls to) */
	id: string;
	name: string;
	done: boolean;
	/** the item already sits in this column (row gets `aria-current` + disabled) */
	current: boolean;
	/** the status the `move` RPC takes for this column; null = not a valid target */
	status: string | null;
}

/**
 * The columns the move sheet lists: board column order, the `unknown` bucket
 * skipped, each resolved to the status the `move` RPC expects (the project view
 * addresses a column by its id, the global view by its canonical group — the
 * same resolution `columnDropStatus` does for a drag).
 */
export function moveTargets(args: {
	itemStatus: string;
	columns: readonly { id: string; name: string; done: boolean }[];
	projectColumns: readonly ColumnDef[];
}): MoveTarget[] {
	const targets: MoveTarget[] = [];
	for (const column of args.columns) {
		if (column.id === "unknown") continue;
		const status = columnDropStatus(args.projectColumns, column.id);
		targets.push({
			id: column.id,
			name: column.name,
			done: column.done,
			current: status !== null && status === args.itemStatus,
			status,
		});
	}
	return targets;
}
