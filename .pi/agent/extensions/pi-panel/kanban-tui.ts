/**
 * kanban-tui — the pure half of the kanban tmux-popup TUI (P6): layout maths,
 * card/column/overlay rendering, key decoding, the focus/selection/mode state
 * machine, and the mapping from a key press to the store effect it asks for.
 *
 * Nothing here touches the filesystem, the terminal or the store: `kanban-cli.ts`
 * owns raw mode, the watcher, the store calls and the diff painter (`paintDiff`),
 * while every decision that can be tested without a terminal lives here so
 * `kanban-tui.test.ts` can exercise it directly (widths 60/80/100/120, heights
 * 24/40, empty boards, column overflow, filtering, label/claim/comment effects,
 * conflict handling, detail and help text).
 *
 * Layout rules (the researched open-source TUI kanban conventions):
 *   W ≥ 100   2-line cards (title, then `● 2 ◐ me ▸ label`)
 *   80–99     1-line cards
 *   W < 80    1-line cards, only focus±1 (3 columns) visible
 *   `z`       zooms the focused column to the full width
 * Columns are equal width with a one-cell gap: `colW = floor((W - (v - 1)) / v)`
 * (v = 5 → `floor((W - 4) / 5)`, the researched formula); the tail column eats
 * the remainder. Each column scrolls independently (selection-driven) and a
 * column that overflows ends in a `⋮ +N` row.
 *
 * Glyphs are single-cell only (✓ ● ◐ ○ ▶ ▸ · ✎ ⧉ ⋮ …) — no emoji — and the
 * focus column is marked with `▶` in addition to inverse video, so the
 * highlight never relies on colour alone.
 */
import {
	UNKNOWN_COLUMN_ID,
	labelScope,
	withScopedLabel,
	withoutScopedLabel,
	type BoardListKind,
} from "./kanban/model.ts";
import type { BoardView, ItemView, KanbanItemView } from "./kanban/query.ts";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** At or above this width a card takes two rows (title + meta). */
export const TUI_TWO_LINE_MIN_WIDTH = 100;
/** Below this width only the focused column and its neighbours are shown. */
export const TUI_COMPACT_WIDTH = 80;
/** Rows reserved for the chrome: title bar, column header row, hint row. */
export const TUI_CHROME_ROWS = 3;
/** Blank cells between two columns. */
export const TUI_COL_GAP = 1;
/** Columns visible at once in the wide layout. */
export const TUI_MAX_COLUMNS = 5;
/** Columns visible at once in the compact layout (`focus ± 1`). */
export const TUI_COMPACT_COLUMNS = 3;
/** Redraw / reload throttle used by the runtime, documented here for tests. */
export const TUI_RELOAD_MIN_GAP_MS = 100;
/** How long a lone ESC byte waits for the rest of a sequence before it is Esc. */
export const TUI_ESC_FLUSH_MS = 30;

export const TUI_GLYPHS = {
	focus: "▶",
	selected: "▸",
	more: "⋮",
	sep: "·",
	comments: "●",
	assignee: "◐",
	child: "⧉",
	done: "✓",
	open: "○",
	edit: "✎",
} as const;

// ---------------------------------------------------------------------------
// Cell width helpers (single-width glyphs, CJK-aware)
// ---------------------------------------------------------------------------

function isWideCodePoint(codePoint: number): boolean {
	return (
		(codePoint >= 0x1100 && codePoint <= 0x115f) ||
		(codePoint >= 0x2e80 && codePoint <= 0x303e) ||
		(codePoint >= 0x3041 && codePoint <= 0x33ff) ||
		(codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
		(codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
		(codePoint >= 0xa000 && codePoint <= 0xa4cf) ||
		(codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
		(codePoint >= 0xf900 && codePoint <= 0xfaff) ||
		(codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
		(codePoint >= 0xff00 && codePoint <= 0xff60) ||
		(codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
		(codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
		(codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
		(codePoint >= 0x20000 && codePoint <= 0x3fffd)
	);
}

/** Terminal cells one code point occupies (0 for control/combining, 2 for CJK/emoji). */
export function charCellWidth(codePoint: number): number {
	if (codePoint <= 0) return 0;
	if (codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) return 0;
	if (codePoint >= 0x300 && codePoint <= 0x36f) return 0;
	if (codePoint >= 0x200b && codePoint <= 0x200f) return 0;
	return isWideCodePoint(codePoint) ? 2 : 1;
}

/** Terminal cells a plain (ANSI-free) string occupies. */
export function displayWidth(text: string): number {
	let width = 0;
	for (const ch of text) width += charCellWidth(ch.codePointAt(0) ?? 0);
	return width;
}

/** Clip a plain string to `width` cells, ending in `…` when something was cut. */
export function clipToWidth(text: string, width: number): string {
	if (width <= 0) return "";
	if (displayWidth(text) <= width) return text;
	const budget = Math.max(0, width - 1);
	let out = "";
	let used = 0;
	for (const ch of text) {
		const w = charCellWidth(ch.codePointAt(0) ?? 0);
		if (used + w > budget) break;
		out += ch;
		used += w;
	}
	return `${out}…`;
}

/** Clip then pad a plain string to exactly `width` cells. */
export function padToWidth(text: string, width: number): string {
	if (width <= 0) return "";
	const clipped = displayWidth(text) > width ? clipToWidth(text, width) : text;
	const pad = width - displayWidth(clipped);
	return pad > 0 ? `${clipped}${" ".repeat(pad)}` : clipped;
}

/** Greedy word wrap (whitespace break, hard cut for long tokens); "" → []. */
export function wrapText(text: string, width: number): string[] {
	const maxWidth = Math.max(1, Math.floor(width));
	const lines: string[] = [];
	for (const paragraph of text.replace(/\r\n?/g, "\n").split("\n")) {
		if (paragraph.length === 0) {
			lines.push("");
			continue;
		}
		let line = "";
		let lineWidth = 0;
		let breakAt = -1;
		for (const ch of paragraph) {
			const cw = charCellWidth(ch.codePointAt(0) ?? 0);
			if (lineWidth + cw > maxWidth && line.length > 0) {
				if (ch === " ") {
					lines.push(line.replace(/\s+$/, ""));
					line = "";
					lineWidth = 0;
					breakAt = -1;
					continue;
				}
				if (breakAt > 0) {
					lines.push(line.slice(0, breakAt).replace(/\s+$/, ""));
					const rest = line.slice(breakAt).replace(/^\s+/, "");
					line = rest;
					lineWidth = displayWidth(rest);
					breakAt = -1;
				} else {
					lines.push(line);
					line = "";
					lineWidth = 0;
				}
			}
			line += ch;
			lineWidth += cw;
			if (ch === " ") breakAt = line.length;
		}
		lines.push(line.replace(/\s+$/, ""));
	}
	return lines;
}

export function formatTimestamp(ts: number): string {
	if (!Number.isFinite(ts) || ts <= 0) return "-";
	const date = new Date(ts);
	const pad = (value: number): string => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** `agent:pi-extension-1` → `pi-extension-1`; other spellings are kept. */
export function shortActor(id: string): string {
	const trimmed = id.trim();
	const match = /^(?:agent|human):(.*)$/.exec(trimmed);
	return match && match[1].trim().length > 0 ? match[1].trim() : trimmed;
}

// ---------------------------------------------------------------------------
// Board / card model
// ---------------------------------------------------------------------------

export interface TuiCard {
	number: number;
	project: string;
	title: string;
	description: string;
	assignees: string[];
	labels: string[];
	comments: number;
	children: number[];
	links: { type: string; item: number; title?: string }[];
	parent?: number;
	weight?: number;
	startDate?: string;
	dueDate?: string;
	createdAt: number;
	updatedAt: number;
	rev: number;
	/** closed (= archived): hidden from the default board, shown with `C` */
	archived?: boolean;
}

export interface TuiColumn {
	/** list id: `open`, `closed`, `state-doing`, `priority-high` */
	id: string;
	/** a label list, or one of the implicit Open / Closed lists */
	kind: BoardListKind;
	/** label full name (`state::doing`); only on a label list */
	label?: string;
	/** short display name (`Open`, `Closed`, `Doing`, …) */
	name: string;
	/** short canonical name (`open`, `closed`, `todo`, `doing`, …) */
	canonical: string;
	/** true for the Closed list only (the list of every closed/archived card) */
	done: boolean;
	items: TuiCard[];
	/** closed (archived) items belonging to this label list, hidden while the Closed list is off */
	closed?: number;
}

export interface TuiBoard {
	all: boolean;
	project?: string;
	columns: TuiColumn[];
	broken: number;
}

export interface TuiProjectRef {
	id: string;
	name: string;
}

export function cardFromItemView(view: KanbanItemView): TuiCard {
	const card: TuiCard = {
		number: view.number,
		project: view.project,
		title: view.title,
		description: view.description,
		assignees: [...view.assignees],
		labels: [...view.labels],
		comments: view.comments,
		children: [...view.children],
		links: view.links.map((link) => ({
			type: link.type,
			item: link.item,
			...(link.title !== undefined ? { title: link.title } : {}),
		})),
		createdAt: view.createdAt,
		updatedAt: view.updatedAt,
		rev: view.rev,
	};
	if (view.parent !== undefined) card.parent = view.parent;
	if (view.weight !== undefined) card.weight = view.weight;
	if (view.startDate !== undefined) card.startDate = view.startDate;
	if (view.dueDate !== undefined) card.dueDate = view.dueDate;
	if (view.archived === true) card.archived = true;
	return card;
}

export function tuiBoardFromView(view: BoardView): TuiBoard {
	const board: TuiBoard = {
		all: view.all,
		columns: view.columns.map((column) => ({
			id: column.id,
			kind: column.kind,
			...(column.label !== undefined ? { label: column.label } : {}),
			name: column.name,
			canonical: column.canonical,
			done: column.done,
			...(column.closed !== undefined ? { closed: column.closed } : {}),
			items: column.items.map(cardFromItemView),
		})),
		broken: view.broken.length,
	};
	if (view.project !== undefined) board.project = view.project;
	return board;
}

export interface TuiDetailComment {
	ts: number;
	actor: string;
	body: string;
}

export interface TuiDetailEvent {
	ts: number;
	op: string;
	actor: string;
}

export interface TuiDetail {
	item: TuiCard;
	parentTitle?: string;
	comments: TuiDetailComment[];
	events: TuiDetailEvent[];
}

export function detailFromItemView(view: ItemView): TuiDetail {
	return {
		item: cardFromItemView(view.item),
		comments: view.comments.map((comment) => ({
			ts: comment.ts,
			actor: comment.actor.name,
			body: comment.body,
		})),
		events: view.events.map((event) => ({ ts: event.ts, op: event.op, actor: event.actor.name })),
	};
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

export interface TuiLayoutInput {
	width: number;
	height: number;
	columnCount: number;
	focusCol: number;
	zoom?: boolean;
}

export interface TuiLayout {
	width: number;
	height: number;
	/** 2 at W ≥ 100, else 1 */
	cardLines: 1 | 2;
	compact: boolean;
	/** column indices shown, in order */
	visible: number[];
	/** cell width per visible column (tail column eats the remainder) */
	colWidths: number[];
	gap: number;
	/** rows available for cards (height - 3 chrome rows) */
	cardRows: number;
	/** cards that fit in a column at all (before reserving the overflow row) */
	cardsPerCol: number;
}

function clampInt(value: number, min: number, max: number): number {
	const n = Number.isFinite(value) ? Math.trunc(value) : min;
	if (max < min) return min;
	return Math.max(min, Math.min(max, n));
}

export function computeLayout(input: TuiLayoutInput): TuiLayout {
	const width = Math.max(8, Math.floor(Number.isFinite(input.width) ? input.width : 80));
	const height = Math.max(4, Math.floor(Number.isFinite(input.height) ? input.height : 24));
	const compact = width < TUI_COMPACT_WIDTH;
	const cardLines: 1 | 2 = width >= TUI_TWO_LINE_MIN_WIDTH ? 2 : 1;
	const columnCount = Math.max(0, Math.trunc(input.columnCount));
	const focusCol = columnCount > 0 ? clampInt(input.focusCol, 0, columnCount - 1) : 0;
	const maxCols = input.zoom === true ? 1 : compact ? TUI_COMPACT_COLUMNS : TUI_MAX_COLUMNS;
	const v = Math.min(maxCols, columnCount);
	const visible: number[] = [];
	if (v > 0) {
		const start =
			input.zoom === true
				? focusCol
				: clampInt(focusCol - Math.floor(v / 2), 0, columnCount - v);
		for (let index = 0; index < v; index += 1) visible.push(start + index);
	}
	const gap = TUI_COL_GAP;
	const avail = v > 0 ? Math.max(v, width - gap * (v - 1)) : 0;
	const base = v > 0 ? Math.floor(avail / v) : 0;
	const remainder = v > 0 ? avail - base * v : 0;
	const colWidths = visible.map((_col, index) => base + (index === v - 1 ? remainder : 0));
	const cardRows = Math.max(0, height - TUI_CHROME_ROWS);
	const cardsPerCol = Math.max(0, Math.floor(cardRows / cardLines));
	return { width, height, cardLines, compact, visible, colWidths, gap, cardRows, cardsPerCol };
}

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

/** Case-insensitive substring match across every column (title + description). */
export function filteredColumns(board: TuiBoard, query: string): TuiColumn[] {
	const needle = query.trim().toLowerCase();
	if (needle.length === 0) return board.columns;
	return board.columns.map((column) => ({
		...column,
		items: column.items.filter((card) =>
			`${card.title}\n${card.description}`.toLowerCase().includes(needle),
		),
	}));
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export type TuiMode = "normal" | "detail" | "help" | "label" | "comment" | "project" | "filter" | "confirm";

/** The pending `X` delete confirmation (the human presses `y` to go through). */
export interface TuiConfirm {
	kind: "delete";
	project: string;
	number: number;
	title: string;
	/** true when the card is already closed (archived) */
	archived: boolean;
	rev: number;
}

export interface TuiState {
	mode: TuiMode;
	/** index into `board.columns` */
	focusCol: number;
	/** per column: index into that column's (filtered) items */
	selected: number[];
	zoom: boolean;
	/** committed `/` filter (empty = off) */
	filter: string;
	/** the in-progress filter or comment text (only one input mode is open at a time) */
	draft: string;
	/** target column index while `mode === "label"` */
	labelTarget: number;
	/** index into `[all, ...projects]` while `mode === "project"` */
	projectCursor: number;
	/** one-line feedback (write results, conflicts, hints) */
	message: string;
	/** title-bar status chip (`live`, `reloaded`, `global view`, …) */
	status: string;
	/**
	 * `C`: render the Closed list (every closed/archived item) for this session.
	 * A local toggle — it never writes the project's `showClosedList` List Option
	 * (that one is `/kanban option show-closed on` or the web board's menu).
	 */
	showClosedList: boolean;
	/** pending delete confirmation while `mode === "confirm"` */
	confirm?: TuiConfirm;
	detail?: TuiDetail;
	detailScroll: number;
}

export function initialTuiState(opts: { filter?: string; status?: string } = {}): TuiState {
	return {
		mode: "normal",
		focusCol: 0,
		selected: [],
		zoom: false,
		filter: opts.filter ?? "",
		draft: "",
		labelTarget: 0,
		projectCursor: 0,
		message: "",
		status: opts.status ?? "live",
		showClosedList: false,
		detailScroll: 0,
	};
}

/**
 * What putting a card on a list writes: the item's label list (a label column
 * adds its label and takes the source column's label off) and/or a close/reopen.
 * `undefined` (from `targetEffect`) means the target list cannot receive the
 * card and the write is refused.
 */
export interface TuiLabelPlan {
	/** the item's whole label list after the write (a label column only) */
	labels?: string[];
	/** true = close, false = reopen */
	archived?: boolean;
}

export interface TuiContext {
	board: TuiBoard;
	projects: TuiProjectRef[];
	/** `agent:<callsign>` / `human:<user>` — decides `◐ me` and the claim target */
	actorId: string;
	width: number;
	height: number;
	/**
	 * What labelling `card` out of `from` for `column` writes. Omitted (the
	 * single-board TUI) it is the columns themselves (`columnLabelPlan`). The global
	 * view renders the overview's OWN board config, so a label column there is just
	 * a label: the card's project need not declare it (the cli passes a
	 * `targetEffect` that labels the card and still closes/reopens for the
	 * Open/Closed columns). `from` is the column the card leaves, so its label can
	 * be taken off.
	 */
	targetEffect?: (card: TuiCard, column: TuiColumn, from?: TuiColumn) => TuiLabelPlan | undefined;
}

/**
 * The label list after putting a card on the label list `label` from the label
 * list `from`: the source label is taken off (a scoped label takes its whole
 * scope with it) and the target label is added (a scoped label replaces the
 * item's label of the same scope). Every board list is a plain label, so this is
 * the whole of the drag-between-lists gesture.
 */
export function labelListFor(labels: readonly string[], label: string, from?: string): string[] {
	let out = [...labels];
	const drop = (from ?? "").trim().toLowerCase();
	if (drop.length > 0 && drop !== label.trim().toLowerCase()) {
		const scope = labelScope(from ?? "");
		out =
			scope !== undefined
				? withoutScopedLabel(out, scope)
				: out.filter((entry) => entry.trim().toLowerCase() !== drop);
	}
	return withScopedLabel(out, label);
}

/**
 * What putting `card` on a label column `label` writes: its label list (the
 * label added, the source column's label taken off) and `archived: false` when
 * the card is closed and therefore reopens by joining the list.
 */
export function labelColumnPlan(card: TuiCard, label: string, from?: TuiColumn): TuiLabelPlan | undefined {
	const wanted = (label ?? "").trim();
	if (wanted.length === 0) return undefined;
	const source = from !== undefined && from.kind === "label" ? from.label : undefined;
	const plan: TuiLabelPlan = { labels: labelListFor(card.labels, wanted, source) };
	if (card.archived === true) plan.archived = false;
	return plan;
}

/**
 * The label plan of the rendered column `to` for a card coming out of `from`: a
 * label list adds its label and takes the source column's off, the Closed/Open
 * lists close/reopen the card. The `unknown` bucket is not a list at all.
 */
export function columnLabelPlan(
	card: TuiCard,
	from: TuiColumn | undefined,
	to: TuiColumn | undefined,
): TuiLabelPlan | undefined {
	if (!to || to.id === UNKNOWN_COLUMN_ID) return undefined;
	if (to.kind === "closed") return { archived: true };
	if (to.kind === "open") return { archived: false };
	if (to.kind === "label") return labelColumnPlan(card, to.label ?? "", from);
	return undefined;
}

export interface TuiRenderContext extends TuiContext {
	color?: boolean;
}

export function effectiveFilter(state: TuiState): string {
	return state.mode === "filter" ? state.draft : state.filter;
}

export function layoutFocus(state: Pick<TuiState, "mode" | "labelTarget" | "focusCol">): number {
	return state.mode === "label" ? state.labelTarget : state.focusCol;
}

export function layoutFor(
	state: Pick<TuiState, "mode" | "focusCol" | "labelTarget" | "zoom">,
	ctx: Pick<TuiContext, "board" | "width" | "height">,
): TuiLayout {
	return computeLayout({
		width: ctx.width,
		height: ctx.height,
		columnCount: ctx.board.columns.length,
		focusCol: layoutFocus(state),
		zoom: state.zoom,
	});
}

/** Clamp focus/selection/label target/cursor against the current board and filter. */
export function clampTuiState(state: TuiState, ctx: TuiContext): TuiState {
	const columnCount = ctx.board.columns.length;
	const filtered = filteredColumns(ctx.board, effectiveFilter(state));
	const focusCol = columnCount > 0 ? clampInt(state.focusCol, 0, columnCount - 1) : 0;
	const labelTarget = columnCount > 0 ? clampInt(state.labelTarget, 0, columnCount - 1) : 0;
	const selected: number[] = [];
	for (let index = 0; index < columnCount; index += 1) {
		const length = filtered[index]?.items.length ?? 0;
		selected.push(length > 0 ? clampInt(state.selected[index] ?? 0, 0, length - 1) : 0);
	}
	const projectCursor = clampInt(state.projectCursor, 0, ctx.projects.length);
	const detailScroll = Math.max(0, Math.trunc(state.detailScroll) || 0);
	return { ...state, focusCol, labelTarget, selected, projectCursor, detailScroll };
}

export interface TuiSelection {
	column: TuiColumn;
	columnIndex: number;
	card: TuiCard;
	index: number;
}

/** The card Enter/a/u/c/m act on: the selection of the focused, filtered column. */
export function selectedCard(state: TuiState, ctx: TuiContext): TuiSelection | null {
	const filtered = filteredColumns(ctx.board, effectiveFilter(state));
	if (filtered.length === 0) return null;
	const columnIndex = clampInt(state.focusCol, 0, filtered.length - 1);
	const column = filtered[columnIndex];
	if (!column || column.items.length === 0) return null;
	const index = clampInt(state.selected[columnIndex] ?? 0, 0, column.items.length - 1);
	const card = column.items[index];
	if (!card) return null;
	return { column, columnIndex, card, index };
}

/** Attach (or clear) the detail overlay payload fetched by the runtime. */
export function withDetail(state: TuiState, detail: TuiDetail | null): TuiState {
	if (detail === null) return { ...state, detail: undefined, detailScroll: 0 };
	return { ...state, detail, detailScroll: 0 };
}

// ---------------------------------------------------------------------------
// Keys
// ---------------------------------------------------------------------------

export interface TuiKey {
	/** up/down/left/right/home/end/pgup/pgdn/enter/esc/backspace/tab/ctrl-c/char */
	name: string;
	char?: string;
}

export interface DecodeResult {
	keys: TuiKey[];
	/** an incomplete escape sequence to prepend to the next chunk */
	rest: string;
}

const CSI_RE = /^\x1b\[([0-9;<=>?]*)([@-~])/;
const CSI_PREFIX_RE = /^\x1b\[[0-9;<=>?]*$/;
const MAX_PENDING = 32;

function csiName(params: string, final: string): string | null {
	if (final === "A") return "up";
	if (final === "B") return "down";
	if (final === "C") return "right";
	if (final === "D") return "left";
	if (final === "H") return "home";
	if (final === "F") return "end";
	if (final === "Z") return "tab";
	if (final === "~") {
		if (params === "1" || params === "7") return "home";
		if (params === "4" || params === "8") return "end";
		if (params === "5") return "pgup";
		if (params === "6") return "pgdn";
		return null;
	}
	return null;
}

function ss3Name(final: string): string | null {
	if (final === "A") return "up";
	if (final === "B") return "down";
	if (final === "C") return "right";
	if (final === "D") return "left";
	if (final === "H") return "home";
	if (final === "F") return "end";
	return null;
}

/**
 * Split a stdin chunk into keys. Escape sequences may be split across chunks
 * (tmux/slow links do that), so an incomplete tail is returned as `rest`; a
 * lone trailing ESC is held back unless `flush` is set (the runtime flushes
 * after `TUI_ESC_FLUSH_MS` so Esc works even when `escape-time` is not 0).
 */
export function decodeKeys(
	buffer: string,
	chunk: string,
	opts: { flush?: boolean } = {},
): DecodeResult {
	const buf = buffer + chunk;
	const keys: TuiKey[] = [];
	let index = 0;
	while (index < buf.length) {
		const code = buf.codePointAt(index) ?? 0;
		const ch = String.fromCodePoint(code);
		if (ch === "\x1b") {
			const rest = buf.slice(index);
			if (rest.length === 1) {
				if (opts.flush === true) {
					keys.push({ name: "esc" });
					index += 1;
					continue;
				}
				break;
			}
			const second = rest[1];
			if (second === "[") {
				const match = CSI_RE.exec(rest);
				if (match !== null) {
					index += match[0].length;
					const name = csiName(match[1] ?? "", match[2] ?? "");
					if (name !== null) keys.push({ name });
					continue;
				}
				if (rest.length <= MAX_PENDING && CSI_PREFIX_RE.test(rest)) break;
				index += 2;
				continue;
			}
			if (second === "O") {
				if (rest.length < 3) {
					if (opts.flush !== true && rest.length <= MAX_PENDING) break;
					index += 1;
					continue;
				}
				const name = ss3Name(rest[2]);
				index += 3;
				if (name !== null) keys.push({ name });
				continue;
			}
			// a lone ESC (or Alt-<char>): report Esc and let the next char be itself
			keys.push({ name: "esc" });
			index += 1;
			continue;
		}
		if (ch === "\r" || ch === "\n") {
			keys.push({ name: "enter" });
			index += 1;
			continue;
		}
		if (ch === "\x7f" || ch === "\b") {
			keys.push({ name: "backspace" });
			index += 1;
			continue;
		}
		if (ch === "\t") {
			keys.push({ name: "tab" });
			index += 1;
			continue;
		}
		if (code === 3) {
			keys.push({ name: "ctrl-c" });
			index += 1;
			continue;
		}
		if (code < 32) {
			// other control bytes (background colour replies, ctrl-l, …) are dropped
			index += 1;
			continue;
		}
		keys.push({ name: "char", char: ch });
		index += ch.length;
	}
	return { keys, rest: buf.slice(index) };
}

// ---------------------------------------------------------------------------
// Reducer: key + state → next state + store effects
// ---------------------------------------------------------------------------

export type TuiEffect =
	| { type: "quit" }
	| { type: "reload" }
	| { type: "view"; all: boolean; project?: string }
	| { type: "open-detail"; project: string; number: number }
	| {
			type: "update";
			project: string;
			number: number;
			/** the item's whole label list (a label column adds its label, drops the source's) */
			labels?: string[];
			/** a position in the board's order space */
			order?: number;
			/** true = close, false = reopen (a closed card put on a label list reopens) */
			archived?: boolean;
			expectedRev: number;
		}
	| { type: "claim"; project: string; number: number; expectedRev: number }
	| { type: "release"; project: string; number: number; expectedRev: number }
	| { type: "comment"; project: string; number: number; body: string; expectedRev: number }
	| { type: "archive"; project: string; number: number; archived: boolean; expectedRev: number }
	| { type: "delete"; project: string; number: number; force?: boolean; expectedRev: number };

export interface TuiReduction {
	state: TuiState;
	effects: TuiEffect[];
}

const NO_EFFECTS: TuiEffect[] = [];

/** Same label set, ignoring order and case (`state::doing` === `STATE::Doing`). */
function sameLabels(a: readonly string[], b: readonly string[]): boolean {
	if (a.length !== b.length) return false;
	const left = a.map((label) => label.trim().toLowerCase()).sort();
	const right = b.map((label) => label.trim().toLowerCase()).sort();
	return left.every((label, index) => label === right[index]);
}

/**
 * What labelling `card` out of `from` for `target` writes: an `update` carrying
 * the whole label list (a label column adds its label, drops `from`'s and
 * reopens a closed card) or an `archive` for the Closed/Open lists, which only
 * ever close/reopen.
 */
function labelCardEffect(
	card: TuiCard,
	from: TuiColumn | undefined,
	target: TuiColumn | undefined,
	ctx: TuiContext,
): { effect?: TuiEffect; message?: string } {
	if (!target) return { message: "no column there" };
	if (target.id === UNKNOWN_COLUMN_ID) return { message: "can not label onto the unknown bucket" };
	const plan = ctx.targetEffect ? ctx.targetEffect(card, target, from) : columnLabelPlan(card, from, target);
	if (plan === undefined) return { message: `${card.project} has no ${target.canonical} column` };
	if (plan.labels !== undefined) {
		const closed = card.archived === true;
		const reopens = plan.archived !== undefined && plan.archived !== closed;
		if (sameLabels(card.labels, plan.labels) && !reopens) return { message: `already in ${target.name}` };
		return {
			effect: {
				type: "update",
				project: card.project,
				number: card.number,
				labels: plan.labels,
				...(plan.archived !== undefined ? { archived: plan.archived } : {}),
				expectedRev: card.rev,
			},
		};
	}
	if (plan.archived !== undefined) {
		if ((card.archived === true) === plan.archived) return { message: `already in ${target.name}` };
		return {
			effect: {
				type: "archive",
				project: card.project,
				number: card.number,
				archived: plan.archived,
				expectedRev: card.rev,
			},
		};
	}
	return { message: `${card.project} has no ${target.canonical} column` };
}

function selectDelta(state: TuiState, ctx: TuiContext, delta: number): TuiState {
	const filtered = filteredColumns(ctx.board, effectiveFilter(state));
	const columnIndex = clampInt(state.focusCol, 0, Math.max(0, filtered.length - 1));
	const length = filtered[columnIndex]?.items.length ?? 0;
	if (length === 0) return state;
	const current = clampInt(state.selected[columnIndex] ?? 0, 0, length - 1);
	const next = clampInt(current + delta, 0, length - 1);
	const selected = [...state.selected];
	selected[columnIndex] = next;
	return { ...state, selected };
}

function selectAbsolute(state: TuiState, ctx: TuiContext, index: number): TuiState {
	const filtered = filteredColumns(ctx.board, effectiveFilter(state));
	const columnIndex = clampInt(state.focusCol, 0, Math.max(0, filtered.length - 1));
	const length = filtered[columnIndex]?.items.length ?? 0;
	if (length === 0) return state;
	const selected = [...state.selected];
	selected[columnIndex] = clampInt(index, 0, length - 1);
	return { ...state, selected };
}

function focusDelta(state: TuiState, ctx: TuiContext, delta: number): TuiState {
	const columnCount = ctx.board.columns.length;
	if (columnCount === 0) return state;
	return { ...state, focusCol: clampInt(state.focusCol + delta, 0, columnCount - 1) };
}

function inputChar(state: TuiState, ch: string, maxLength: number): TuiState {
	if (ch.length === 0) return state;
	if (state.draft.length >= maxLength) return state;
	return { ...state, draft: state.draft + ch };
}

/** Longest comment/filter draft the single-line input keeps. */
export const TUI_DRAFT_MAX_CHARS = 4000;

export function reduceKey(state: TuiState, key: TuiKey, ctx: TuiContext): TuiReduction {
	const ch = key.name === "char" ? (key.char ?? "") : "";
	if (key.name === "ctrl-c") return { state, effects: [{ type: "quit" }] };

	switch (state.mode) {
		case "detail":
			return reduceDetail(state, key, ch);
		case "help":
			return reduceHelp(state, key, ch);
		case "label":
			return reduceLabel(state, key, ch, ctx);
		case "comment":
			return reduceComment(state, key, ch, ctx);
		case "filter":
			return reduceFilter(state, key, ch);
		case "project":
			return reduceProject(state, key, ch, ctx);
		case "confirm":
			return reduceConfirm(state, key, ch);
		default:
			return reduceNormal(state, key, ch, ctx);
	}
}

function reduceNormal(state: TuiState, key: TuiKey, ch: string, ctx: TuiContext): TuiReduction {
	const columnCount = ctx.board.columns.length;
	if (ch === "q") return { state, effects: [{ type: "quit" }] };
	if (ch === "?") return { state: { ...state, mode: "help", message: "" }, effects: NO_EFFECTS };
	if (ch === "h" || key.name === "left") return { state: focusDelta(state, ctx, -1), effects: NO_EFFECTS };
	if (ch === "l" || key.name === "right") return { state: focusDelta(state, ctx, 1), effects: NO_EFFECTS };
	if (ch === "j" || key.name === "down") return { state: selectDelta(state, ctx, 1), effects: NO_EFFECTS };
	if (ch === "k" || key.name === "up") return { state: selectDelta(state, ctx, -1), effects: NO_EFFECTS };
	if (ch === "g" || key.name === "home") return { state: selectAbsolute(state, ctx, 0), effects: NO_EFFECTS };
	if (ch === "G" || key.name === "end") return { state: selectAbsolute(state, ctx, Number.MAX_SAFE_INTEGER), effects: NO_EFFECTS };
	if (key.name === "pgdn" || key.name === "pgup") {
		const layout = layoutFor(state, ctx);
		const step = Math.max(1, layout.cardsPerCol);
		return {
			state: selectDelta(state, ctx, key.name === "pgdn" ? step : -step),
			effects: NO_EFFECTS,
		};
	}
	if (/^[0-9]$/.test(ch)) {
		const target = Number.parseInt(ch, 10) - 1;
		if (target >= 0 && target < columnCount) {
			return { state: { ...state, focusCol: target }, effects: NO_EFFECTS };
		}
		return { state, effects: NO_EFFECTS };
	}
	if (key.name === "enter") {
		const selection = selectedCard(state, ctx);
		if (!selection) return { state, effects: NO_EFFECTS };
		return {
			state: { ...state, mode: "detail", detailScroll: 0, message: "" },
			effects: [
				{ type: "open-detail", project: selection.card.project, number: selection.card.number },
			],
		};
	}
	if (ch === "m") {
		if (columnCount === 0) return { state, effects: NO_EFFECTS };
		return {
			state: { ...state, mode: "label", labelTarget: state.focusCol, message: "" },
			effects: NO_EFFECTS,
		};
	}
	if (ch === "H" || ch === "L") {
		const selection = selectedCard(state, ctx);
		if (!selection) return { state, effects: NO_EFFECTS };
		const targetIndex = state.focusCol + (ch === "H" ? -1 : 1);
		const target = ctx.board.columns[targetIndex];
		const outcome = labelCardEffect(selection.card, ctx.board.columns[state.focusCol], target, ctx);
		if (outcome.effect === undefined) {
			return { state: { ...state, message: outcome.message ?? "" }, effects: NO_EFFECTS };
		}
		return { state: { ...state, message: "" }, effects: [outcome.effect] };
	}
	if (ch === "a" || ch === "u") {
		const selection = selectedCard(state, ctx);
		if (!selection) return { state, effects: NO_EFFECTS };
		if (ch === "a") {
			if (selection.card.assignees.includes(ctx.actorId)) {
				return {
					state: { ...state, message: `already assigned to ${shortActor(ctx.actorId)}` },
					effects: NO_EFFECTS,
				};
			}
			return {
				state: { ...state, message: "" },
				effects: [
					{
						type: "claim",
						project: selection.card.project,
						number: selection.card.number,
						expectedRev: selection.card.rev,
					},
				],
			};
		}
		if (!selection.card.assignees.includes(ctx.actorId)) {
			return {
				state: { ...state, message: `not assigned to ${shortActor(ctx.actorId)}` },
				effects: NO_EFFECTS,
			};
		}
		return {
			state: { ...state, message: "" },
			effects: [
				{
					type: "release",
					project: selection.card.project,
					number: selection.card.number,
					expectedRev: selection.card.rev,
				},
			],
		};
	}
	if (ch === "c") {
		const selection = selectedCard(state, ctx);
		if (!selection) return { state, effects: NO_EFFECTS };
		return { state: { ...state, mode: "comment", draft: "", message: "" }, effects: NO_EFFECTS };
	}
	if (ch === "x") {
		const selection = selectedCard(state, ctx);
		if (!selection) return { state, effects: NO_EFFECTS };
		const card = selection.card;
		const archived = card.archived !== true;
		return {
			state: { ...state, message: "" },
			effects: [
				{
					type: "archive",
					project: card.project,
					number: card.number,
					archived,
					expectedRev: card.rev,
				},
			],
		};
	}
	if (ch === "C") {
		return {
			state: { ...state, showClosedList: !state.showClosedList, message: "" },
			effects: [{ type: "reload" }],
		};
	}
	if (ch === "X") {
		const selection = selectedCard(state, ctx);
		if (!selection) return { state, effects: NO_EFFECTS };
		const card = selection.card;
		return {
			state: {
				...state,
				mode: "confirm",
				message: "",
				confirm: {
					kind: "delete",
					project: card.project,
					number: card.number,
					title: card.title,
					archived: card.archived === true,
					rev: card.rev,
				},
			},
			effects: NO_EFFECTS,
		};
	}
	if (ch === "p") {
		const current = ctx.board.all
			? 0
			: ctx.projects.findIndex((project) => project.id === ctx.board.project) + 1;
		return {
			state: { ...state, mode: "project", projectCursor: current, message: "" },
			effects: NO_EFFECTS,
		};
	}
	if (ch === "/") {
		return { state: { ...state, mode: "filter", draft: state.filter, message: "" }, effects: NO_EFFECTS };
	}
	if (ch === "r") return { state: { ...state, message: "" }, effects: [{ type: "reload" }] };
	if (ch === "z") return { state: { ...state, zoom: !state.zoom }, effects: NO_EFFECTS };
	if (key.name === "esc") {
		if (state.filter.length > 0) return { state: { ...state, filter: "", message: "filter cleared" }, effects: NO_EFFECTS };
		return { state, effects: NO_EFFECTS };
	}
	return { state, effects: NO_EFFECTS };
}

function reduceDetail(state: TuiState, key: TuiKey, ch: string): TuiReduction {
	if (key.name === "esc" || ch === "q") {
		return { state: { ...state, mode: "normal", detail: undefined, detailScroll: 0, message: "" }, effects: NO_EFFECTS };
	}
	if (ch === "j" || key.name === "down") {
		return { state: { ...state, detailScroll: state.detailScroll + 1 }, effects: NO_EFFECTS };
	}
	if (ch === "k" || key.name === "up") {
		return { state: { ...state, detailScroll: Math.max(0, state.detailScroll - 1) }, effects: NO_EFFECTS };
	}
	if (key.name === "pgdn") return { state: { ...state, detailScroll: state.detailScroll + 10 }, effects: NO_EFFECTS };
	if (key.name === "pgup") {
		return { state: { ...state, detailScroll: Math.max(0, state.detailScroll - 10) }, effects: NO_EFFECTS };
	}
	if (ch === "g") return { state: { ...state, detailScroll: 0 }, effects: NO_EFFECTS };
	if (ch === "G") return { state: { ...state, detailScroll: Number.MAX_SAFE_INTEGER }, effects: NO_EFFECTS };
	return { state, effects: NO_EFFECTS };
}

function reduceHelp(state: TuiState, key: TuiKey, ch: string): TuiReduction {
	if (key.name === "esc" || ch === "q" || ch === "?") {
		return { state: { ...state, mode: "normal", message: "" }, effects: NO_EFFECTS };
	}
	return { state, effects: NO_EFFECTS };
}

function reduceLabel(state: TuiState, key: TuiKey, ch: string, ctx: TuiContext): TuiReduction {
	const columnCount = ctx.board.columns.length;
	if (key.name === "esc") return { state: { ...state, mode: "normal", message: "" }, effects: NO_EFFECTS };
	if (ch === "h" || key.name === "left") {
		return { state: { ...state, labelTarget: clampInt(state.labelTarget - 1, 0, Math.max(0, columnCount - 1)) }, effects: NO_EFFECTS };
	}
	if (ch === "l" || key.name === "right") {
		return { state: { ...state, labelTarget: clampInt(state.labelTarget + 1, 0, Math.max(0, columnCount - 1)) }, effects: NO_EFFECTS };
	}
	if (/^[0-9]$/.test(ch)) {
		const target = Number.parseInt(ch, 10) - 1;
		if (target >= 0 && target < columnCount) {
			return { state: { ...state, labelTarget: target }, effects: NO_EFFECTS };
		}
		return { state, effects: NO_EFFECTS };
	}
	if (key.name === "enter") {
		const selection = selectedCard(state, ctx);
		const target = ctx.board.columns[state.labelTarget];
		if (!selection) return { state: { ...state, mode: "normal", message: "" }, effects: NO_EFFECTS };
		const outcome = labelCardEffect(selection.card, ctx.board.columns[state.focusCol], target, ctx);
		if (outcome.effect === undefined) {
			return { state: { ...state, mode: "normal", message: outcome.message ?? "" }, effects: NO_EFFECTS };
		}
		return { state: { ...state, mode: "normal", message: "" }, effects: [outcome.effect] };
	}
	return { state, effects: NO_EFFECTS };
}

function reduceComment(state: TuiState, key: TuiKey, ch: string, ctx: TuiContext): TuiReduction {
	if (key.name === "esc") return { state: { ...state, mode: "normal", draft: "", message: "" }, effects: NO_EFFECTS };
	if (key.name === "backspace") {
		return { state: { ...state, draft: state.draft.slice(0, -1) }, effects: NO_EFFECTS };
	}
	if (key.name === "enter") {
		const body = state.draft.trim();
		if (body.length === 0) {
			return { state: { ...state, mode: "normal", draft: "", message: "comment cancelled (empty)" }, effects: NO_EFFECTS };
		}
		const selection = selectedCard(state, ctx);
		if (!selection) {
			return { state: { ...state, mode: "normal", draft: "", message: "no card selected" }, effects: NO_EFFECTS };
		}
		return {
			state: { ...state, mode: "normal", draft: "", message: "" },
			effects: [
				{
					type: "comment",
					project: selection.card.project,
					number: selection.card.number,
					body,
					expectedRev: selection.card.rev,
				},
			],
		};
	}
	if (key.name === "char") {
		return { state: inputChar(state, ch, TUI_DRAFT_MAX_CHARS), effects: NO_EFFECTS };
	}
	return { state, effects: NO_EFFECTS };
}

function reduceFilter(state: TuiState, key: TuiKey, ch: string): TuiReduction {
	if (key.name === "esc") {
		return { state: { ...state, mode: "normal", draft: "", filter: "", message: "" }, effects: NO_EFFECTS };
	}
	if (key.name === "backspace") {
		return { state: { ...state, draft: state.draft.slice(0, -1) }, effects: NO_EFFECTS };
	}
	if (key.name === "enter") {
		const committed = state.draft.trim();
		return {
			state: {
				...state,
				mode: "normal",
				draft: "",
				filter: committed,
				message: committed.length > 0 ? `filter: ${committed}` : "filter cleared",
			},
			effects: NO_EFFECTS,
		};
	}
	if (key.name === "char") {
		return { state: inputChar(state, ch, 200), effects: NO_EFFECTS };
	}
	return { state, effects: NO_EFFECTS };
}

/**
 * The `X` delete confirmation: `y` performs the delete (the human pressed two
 * keys, so the write carries `force: true` — a non-closed card is deleted too),
 * anything else (Esc, n, another key) cancels without touching the store.
 */
function reduceConfirm(state: TuiState, key: TuiKey, ch: string): TuiReduction {
	const confirm = state.confirm;
	if (confirm === undefined) return { state: { ...state, mode: "normal" }, effects: NO_EFFECTS };
	if (ch === "y" || ch === "Y") {
		return {
			state: { ...state, mode: "normal", confirm: undefined, message: "" },
			effects: [
				{
					type: "delete",
					project: confirm.project,
					number: confirm.number,
					force: true,
					expectedRev: confirm.rev,
				},
			],
		};
	}
	if (key.name === "esc" || ch === "n" || ch === "N" || key.name === "enter") {
		return {
			state: { ...state, mode: "normal", confirm: undefined, message: "delete cancelled" },
			effects: NO_EFFECTS,
		};
	}
	return { state: { ...state, mode: "normal", confirm: undefined, message: "delete cancelled" }, effects: NO_EFFECTS };
}

function reduceProject(state: TuiState, key: TuiKey, ch: string, ctx: TuiContext): TuiReduction {
	const entries = ctx.projects.length + 1;
	if (key.name === "esc" || ch === "q") return { state: { ...state, mode: "normal", message: "" }, effects: NO_EFFECTS };
	if (ch === "j" || key.name === "down") {
		return { state: { ...state, projectCursor: clampInt(state.projectCursor + 1, 0, entries - 1) }, effects: NO_EFFECTS };
	}
	if (ch === "k" || key.name === "up") {
		return { state: { ...state, projectCursor: clampInt(state.projectCursor - 1, 0, entries - 1) }, effects: NO_EFFECTS };
	}
	if (key.name === "enter") {
		if (state.projectCursor <= 0) {
			return { state: { ...state, mode: "normal" }, effects: [{ type: "view", all: true }] };
		}
		const project = ctx.projects[state.projectCursor - 1];
		if (!project) return { state: { ...state, mode: "normal" }, effects: NO_EFFECTS };
		return {
			state: { ...state, mode: "normal" },
			effects: [{ type: "view", all: false, project: project.id }],
		};
	}
	return { state, effects: NO_EFFECTS };
}

// ---------------------------------------------------------------------------
// Card / board text rendering (plain lines)
// ---------------------------------------------------------------------------

export interface CardRenderOptions {
	width: number;
	cardLines: 1 | 2;
	selected: boolean;
	actorId: string;
	/** the label the card's column already names (`state::doing` in the Doing column) */
	hideLabel?: string;
}

/** The meta parts of a 2-line card: `● 2 ◐ me #bug ⧉ 1`. */
export function cardMetaParts(card: TuiCard, actorId: string, opts: { hideLabel?: string } = {}): string[] {
	const parts: string[] = [];
	if (card.archived === true) parts.push("closed");
	if (card.comments > 0) parts.push(`${TUI_GLYPHS.comments} ${card.comments}`);
	if (card.assignees.length > 0) {
		const mine = actorId.length > 0 && card.assignees.includes(actorId);
		const label = mine ? "me" : shortActor(card.assignees[0] ?? "");
		const extra = card.assignees.length - 1;
		parts.push(`${TUI_GLYPHS.assignee} ${label}${extra > 0 ? `+${extra}` : ""}`);
	}
	// a label list is just a label: the one the column is grouped by is already
	// named in the header, so the meta chip shows the other labels (the detail
	// overlay lists them all)
	const hide = (opts.hideLabel ?? "").trim().toLowerCase();
	const labels =
		hide.length === 0 ? card.labels : card.labels.filter((label) => label.trim().toLowerCase() !== hide);
	if (labels.length > 0) {
		const extra = labels.length - 1;
		parts.push(`#${labels[0]}${extra > 0 ? `+${extra}` : ""}`);
	}
	if (card.children.length > 0) parts.push(`${TUI_GLYPHS.child} ${card.children.length}`);
	return parts;
}

/** Plain text lines of one card (1 or 2 lines), each clipped to `width`. */
export function cardTextLines(card: TuiCard, opts: CardRenderOptions): string[] {
	const marker = opts.selected ? TUI_GLYPHS.selected : " ";
	const title = card.title.replace(/\s+/g, " ").trim();
	const head = `${marker}#${card.number} ${title}`;
	const lines = [clipToWidth(head, opts.width)];
	if (opts.cardLines === 2) {
		const meta = cardMetaParts(card, opts.actorId, {
			...(opts.hideLabel !== undefined ? { hideLabel: opts.hideLabel } : {}),
		}).join(" ");
		lines.push(clipToWidth(`  ${meta}`.replace(/\s+$/, ""), opts.width));
	}
	return lines;
}

interface ColumnCellsInput {
	items: TuiCard[];
	selected: number;
	isFocus: boolean;
	width: number;
	cardRows: number;
	cardLines: 1 | 2;
	actorId: string;
	color: boolean;
	/** the column's own label, hidden from the card meta chips */
	hideLabel?: string;
}

/** The rows of one column: cards, padding and the trailing `⋮ +N` overflow row. */
function columnCells(input: ColumnCellsInput): string[] {
	const { items, width, cardRows, cardLines } = input;
	const fullCapacity = Math.max(0, Math.floor(cardRows / cardLines));
	let capacity = fullCapacity;
	let marker = false;
	if (items.length > fullCapacity) {
		marker = true;
		const reduced = Math.max(0, Math.floor((cardRows - 1) / cardLines));
		if (reduced >= 1) capacity = reduced;
		else marker = false;
	}
	const selected = clampInt(input.selected, 0, Math.max(0, items.length - 1));
	const top = capacity > 0 ? Math.max(0, Math.min(Math.max(0, items.length - capacity), selected - capacity + 1)) : 0;
	const rows: string[] = [];
	for (let index = 0; index < capacity; index += 1) {
		const card = items[top + index];
		if (!card) {
			for (let pad = 0; pad < cardLines; pad += 1) rows.push(" ".repeat(width));
			continue;
		}
		const isSelected = input.isFocus && top + index === selected;
		const plain = cardTextLines(card, {
			width,
			cardLines,
			selected: isSelected,
			actorId: input.actorId,
			...(input.hideLabel !== undefined ? { hideLabel: input.hideLabel } : {}),
		});
		for (let line = 0; line < cardLines; line += 1) {
			const text = padToWidth(plain[line] ?? "", width);
			if (input.color && isSelected) rows.push(`\x1b[7m${text}\x1b[0m`);
			// the meta line of an unselected card is secondary information
			else if (input.color && line > 0) rows.push(`\x1b[2m${text}\x1b[0m`);
			else rows.push(text);
		}
	}
	while (rows.length < cardRows) rows.push(" ".repeat(width));
	if (marker) {
		const remaining = Math.max(0, items.length - (top + capacity));
		if (remaining > 0) {
			const text = padToWidth(`${TUI_GLYPHS.more} +${remaining}`, width);
			rows[cardRows - 1] = input.color ? `\x1b[2m${text}\x1b[0m` : text;
		}
	}
	return rows;
}

function headerCell(input: {
	column: TuiColumn;
	focus: boolean;
	labelTarget: boolean;
	width: number;
	color: boolean;
}): string {
	const marker = input.labelTarget
		? TUI_GLYPHS.selected
		: input.focus
			? TUI_GLYPHS.focus
			: " ";
	const doneGlyph = input.column.done ? TUI_GLYPHS.done : TUI_GLYPHS.open;
	const closed = input.column.closed ?? 0;
	const closedChip = closed > 0 ? ` +${closed} closed` : "";
	const label = `${marker}${doneGlyph} ${input.column.name} ${TUI_GLYPHS.sep} ${input.column.items.length}${closedChip}`;
	const text = padToWidth(label, input.width);
	if (input.color && (input.labelTarget || input.focus)) return `\x1b[7m${text}\x1b[0m`;
	if (!input.color) return text;
	// colour only: the reverse-video focus header keeps its weight, the others get
	// a bold name + dim count (and the Closed list, the one `done` list, is dimmed
	// as a whole). The coloured string wraps the already clipped/padded cell text,
	// so the visible text and the cell math stay exactly the same as the plain frame.
	const cellWidth = displayWidth(text);
	if (input.column.done) return `\x1b[2m${text}\x1b[0m`;
	const head = `${marker}${doneGlyph} ${input.column.name}`;
	if (displayWidth(head) >= cellWidth) return `\x1b[1m${text}\x1b[0m`;
	// the name fits inside the cell, so `head` is a char prefix of the cell text
	return `\x1b[1m${head}\x1b[0m\x1b[2m${text.slice(head.length)}\x1b[0m`;
}

export function boardLabel(board: TuiBoard, projects: readonly TuiProjectRef[]): string {
	if (board.all) return "all projects";
	const id = board.project ?? "";
	return projects.find((project) => project.id === id)?.name ?? (id.length > 0 ? id : "board");
}

export function titleBarText(state: TuiState, ctx: TuiContext): string {
	const chips: string[] = [" kanban", boardLabel(ctx.board, ctx.projects)];
	const view = ctx.board.all ? "global" : "project";
	chips.push(view);
	const closedTotal = ctx.board.columns.reduce((sum, column) => sum + (column.closed ?? 0), 0);
	if (closedTotal > 0) chips.push(`${closedTotal} closed`);
	if (state.showClosedList) chips.push("showing closed list");
	const filter = effectiveFilter(state).trim();
	if (filter.length > 0) chips.push(`/${filter}`);
	if (state.message.length > 0) chips.push(state.message);
	if (ctx.board.broken > 0) chips.push(`!${ctx.board.broken} broken`);
	if (state.status.length > 0) chips.push(state.status);
	return chips.join(` ${TUI_GLYPHS.sep} `);
}

/** The context hint for the bottom row; the narrow variant keeps the essentials. */
export function hintFor(state: TuiState, width: number): string {
	switch (state.mode) {
		case "label": {
			const target = state.labelTarget;
			const short = width < 80;
			return short
				? ` label → col ${target + 1}  (1..9/hl ⏎ Esc)`
				: ` label list ${target + 1}  ·  1..9 / h l select  ·  ⏎ confirm  ·  Esc cancel`;
		}
		case "comment":
			return ` comment: ${state.draft}▏  ·  ⏎ submit  ·  Esc cancel`;
		case "filter":
			return ` /${state.draft}▏  ·  ⏎ apply  ·  Esc clear`;
		case "project":
			return " project: j/k select · ⏎ open · Esc cancel";
		case "confirm": {
			const confirm = state.confirm;
			const target = confirm === undefined ? "this card" : `#${confirm.number}`;
			const open = confirm !== undefined && !confirm.archived ? " (not closed — delete anyway)" : "";
			return ` delete ${target}${open}?  ·  y confirm  ·  Esc cancel`;
		}
		default:
			return width < 80
				? " hjkl m a c x X C ⏎ ? q quit"
				: " hjkl m label a claim c cmt x close X delete C closed ⏎ detail ? help q quit";
	}
}

/** Plain-text board for `kanban-cli.ts board` (non-interactive boards/scripts). */
export function renderBoardText(board: TuiBoard, opts: { label?: string; limit?: number } = {}): string {
	const limit = opts.limit !== undefined && Number.isFinite(opts.limit) ? Math.trunc(opts.limit) : 20;
	// a card sits in Open AND in every label list it carries a label for: count it once per project#number
	const seen = new Set<string>();
	for (const column of board.columns) {
		for (const card of column.items) seen.add(`${card.project}#${card.number}`);
	}
	const total = seen.size;
	const label = opts.label ?? (board.all ? "all projects" : (board.project ?? "board"));
	const counts = board.columns.map((column) => `${column.id} ${column.items.length}`);
	const lines: string[] = [
		`kanban ${label}: ${total} item${total === 1 ? "" : "s"}${counts.length > 0 ? ` (${counts.join(", ")})` : ""}`,
	];
	if (board.columns.length === 0) lines.push("  (no columns — create or pick a project?)");
	for (const column of board.columns) {
		lines.push(`${column.name} (${column.items.length}):`);
		const shown = limit > 0 ? column.items.slice(0, limit) : column.items;
		for (const card of shown) {
			const parts: string[] = [`${card.project}#${card.number}`, clipToWidth(card.title.replace(/\s+/g, " "), 96)];
			if (card.assignees.length > 0) parts.push(`@${card.assignees.join(" @")}`);
			if (card.labels.length > 0) parts.push(card.labels.map((item) => `#${item}`).join(" "));
			if (card.archived === true) parts.push("(closed)");
			lines.push(`  ${parts.join("  ")}`);
		}
		if (shown.length < column.items.length) lines.push(`  … ${column.items.length - shown.length} more`);
		if ((column.closed ?? 0) > 0) lines.push(`  … ${column.closed} closed (press C in the TUI, or --closed)`);
	}
	if (board.broken > 0) {
		lines.push(`broken: ${board.broken} item file${board.broken === 1 ? "" : "s"} could not be read`);
	}
	return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Overlays: detail, help, project picker
// ---------------------------------------------------------------------------

const DETAIL_BODY_MAX_LINES = 8;
const DETAIL_COMMENTS_MAX = 10;

/** All content lines of the detail overlay (scrollable; read-only by design). */
export function detailBodyLines(detail: TuiDetail, width: number): string[] {
	const card = detail.item;
	const wrapWidth = Math.max(20, width - 2);
	const lines: string[] = [];
	lines.push(` #${card.number} ${card.title}`);
	const facts: string[] = [];
	if (card.weight !== undefined) facts.push(`weight: ${card.weight}`);
	facts.push(`rev: ${card.rev}`);
	lines.push(clipToWidth(` ${facts.join(` ${TUI_GLYPHS.sep} `)}`, width));
	if (card.archived === true) lines.push(clipToWidth(" closed: yes (x reopens it)", width));
	lines.push(
		clipToWidth(
			` assignees: ${card.assignees.length > 0 ? card.assignees.map(shortActor).join(", ") : "-"}`,
			width,
		),
	);
	lines.push(clipToWidth(` labels: ${card.labels.length > 0 ? card.labels.join(", ") : "-"}`, width));
	const dates: string[] = [];
	if (card.startDate !== undefined) dates.push(`start ${card.startDate}`);
	if (card.dueDate !== undefined) dates.push(`due ${card.dueDate}`);
	dates.push(`created ${formatTimestamp(card.createdAt)}`);
	dates.push(`updated ${formatTimestamp(card.updatedAt)}`);
	lines.push(clipToWidth(` dates: ${dates.join(` ${TUI_GLYPHS.sep} `)}`, width));
	if (card.parent !== undefined) {
		const parent = detail.parentTitle !== undefined ? `#${card.parent} ${detail.parentTitle}` : `#${card.parent}`;
		lines.push(clipToWidth(` parent: ${parent}`, width));
	}
	if (card.children.length > 0) {
		lines.push(clipToWidth(` children: ${card.children.map((n) => `#${n}`).join(", ")}`, width));
	}
	if (card.links.length > 0) {
		const links = card.links
			.slice(0, 8)
			.map((link) => `${link.type} #${link.item}${link.title !== undefined ? ` ${link.title}` : ""}`);
		const more = card.links.length > 8 ? ` +${card.links.length - 8}` : "";
		lines.push(clipToWidth(` links: ${links.join(` ${TUI_GLYPHS.sep} `)}${more}`, width));
	}
	const description = card.description.replace(/\r\n?/g, "\n").trim();
	if (description.length === 0) {
		lines.push(" description: (empty)");
	} else {
		lines.push(" description:");
		const wrapped = wrapText(description, wrapWidth);
		for (const line of wrapped.slice(0, DETAIL_BODY_MAX_LINES)) lines.push(`   ${line}`);
		if (wrapped.length > DETAIL_BODY_MAX_LINES) {
			lines.push(`   … ${wrapped.length - DETAIL_BODY_MAX_LINES} more line(s) — ${TUI_GLYPHS.edit} edit in web`);
		}
	}
	lines.push(` comments (${detail.comments.length}):`);
	if (detail.comments.length === 0) lines.push("   (none)");
	const comments = detail.comments.slice(-DETAIL_COMMENTS_MAX);
	for (const comment of comments) {
		const bodyLines = wrapText(comment.body.replace(/\s+/g, " ").trim(), Math.max(12, wrapWidth - 22));
		const first = bodyLines[0] ?? "";
		const suffix = bodyLines.length > 1 ? " …" : "";
		lines.push(clipToWidth(`   ${formatTimestamp(comment.ts)} ${shortActor(comment.actor)}: ${first}${suffix}`, width));
	}
	if (detail.comments.length > comments.length) {
		lines.push(`   … ${detail.comments.length - comments.length} earlier comment(s)`);
	}
	lines.push(` events (${detail.events.length}):`);
	if (detail.events.length === 0) lines.push("   (none)");
	for (const event of detail.events.slice(-6)) {
		lines.push(clipToWidth(`   ${formatTimestamp(event.ts)} ${event.op} ${shortActor(event.actor)}`, width));
	}
	return lines;
}

/**
 * Static help text (also the `?` overlay body). Kept to 22 lines so the whole
 * keymap fits an 80x24 screen (the overlay reserves one header and one footer
 * row, so 24 - 2 body rows are readable without scrolling).
 */
export function helpLines(): string[] {
	return [
		" kanban TUI — label / claim / comment / close / delete",
		"",
		" navigation",
		"   h l ← →      focus column            1..9     jump to list",
		"   j k ↓ ↑      select card              g / G    first / last card",
		"   PgUp PgDn    page inside column       z        zoom focused column",
		"   ⏎            detail overlay           ?        this help",
		"",
		" actions",
		"   m            label mode: 1..9 / h l pick a list, ⏎ confirm, Esc cancels",
		"   H / L        label the card for the list left / right",
		"   a / u        claim / release (assignees)",
		"   c            comment  (single line: ⏎ submit, Esc cancel, backspace edits)",
		"   x / X / C    close or reopen / delete it (y confirms) / show the closed list",
		"",
		" board",
		"   p            switch project           /        filter (Esc clears)",
		"   r            reload from disk         q / Ctrl-C   quit",
		"   Lists: Open + the board's label lists + Closed (C toggles it locally;",
		"     press 6). A list is one plain label: H/L or m adds it and drops the",
		"     source's; x closes/reopens it, separate from the labels. Esc never quits.",
		"   Writes use rev checks; a conflict shows one line and reloads the item.",
	];
}

/** Content lines of the project picker: `all projects` first, then the registry. */
export function projectBodyLines(
	projects: readonly TuiProjectRef[],
	board: TuiBoard,
	cursor: number,
	width: number,
): string[] {
	const entries: { id?: string; label: string; current: boolean }[] = [
		{ label: "all projects (global)", current: board.all },
		...projects.map((project) => ({
			id: project.id,
			label: `${project.name}${project.name === project.id ? "" : ` (${project.id})`}`,
			current: !board.all && board.project === project.id,
		})),
	];
	return entries.map((entry, index) => {
		const marker = index === cursor ? TUI_GLYPHS.selected : " ";
		const current = entry.current ? ` ${TUI_GLYPHS.done} current` : "";
		return clipToWidth(` ${marker} ${entry.label}${current}`, width);
	});
}

// ---------------------------------------------------------------------------
// Frame painting (row diffing, no \x1b[2J)
// ---------------------------------------------------------------------------

const ROW_TAIL = "\x1b[0m\x1b[K";

/**
 * Diff two frames into the bytes to write (`paintDiff`'s strategy: one absolute
 * CUP per changed row, never `\x1b[2J`, which tmux turns into a scroll-up).
 *
 * Unlike `paintDiff` this knows `screenRows`: a TUI frame fills the whole
 * alternate screen, so the first paint must NOT emit `\x1b[rows+1;1H\x1b[J`
 * when the frame already reaches the last row — terminals clamp that row back
 * onto the last row and the ED then wipes it.
 */
export function paintTuiFrame(prev: readonly string[], lines: readonly string[], screenRows: number): string {
	const first = prev.length === 0 && lines.length > 0;
	let out = "";
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? "";
		if (!first && index < prev.length && prev[index] === line) continue;
		out += `\x1b[${index + 1};1H${line}${ROW_TAIL}`;
	}
	if (first) {
		if (lines.length > 0 && lines.length < screenRows) out += `\x1b[${lines.length + 1};1H\x1b[J`;
	} else if (lines.length < prev.length) {
		for (let index = lines.length; index < prev.length; index += 1) {
			out += `\x1b[${index + 1};1H${ROW_TAIL}`;
		}
	}
	return out.length > 0 ? `\x1b[H${out}` : "";
}

// ---------------------------------------------------------------------------
// Frame rendering
// ---------------------------------------------------------------------------

function styleHeader(text: string, width: number, color: boolean): string {
	const clipped = clipToWidth(text, width);
	return color ? `\x1b[1m${clipped}\x1b[0m` : clipped;
}

function renderLinesFrame(
	body: readonly string[],
	header: string,
	footer: string,
	width: number,
	height: number,
	scroll: number,
	color: boolean,
): string[] {
	const rows = Math.max(0, height - 2);
	const maxScroll = Math.max(0, body.length - rows);
	const top = clampInt(scroll, 0, maxScroll);
	const lines: string[] = [styleHeader(header, width, color)];
	for (let index = 0; index < rows; index += 1) {
		lines.push(padToWidth(body[top + index] ?? "", width));
	}
	lines.push(clipToWidth(footer, width));
	return lines.slice(0, height);
}

function renderBoardFrame(state: TuiState, ctx: TuiRenderContext, color: boolean): string[] {
	const width = Math.max(8, Math.floor(ctx.width));
	const height = Math.max(4, Math.floor(ctx.height));
	const board = ctx.board;
	const filtered = filteredColumns(board, effectiveFilter(state));
	const layout = layoutFor(state, ctx);
	const lines: string[] = [styleHeader(titleBarText(state, ctx), width, color)];

	// an empty store still gets the "No projects yet" hint even though the global
	// board now renders its own columns (an empty Open list included)
	if (
		board.columns.length === 0 ||
		(ctx.projects.length === 0 && board.columns.every((column) => column.items.length === 0))
	) {
		const empty = ctx.projects.length === 0
			? [
					"",
					" No projects yet — create one with:",
					"   /kanban project new <name>   (the web panel works too)",
				]
			: [
					"",
					" no kanban board here — press p to pick a project,",
					" or create an item: /kanban new --project <id> <title>",
				];
		while (lines.length < height - 1) lines.push(padToWidth(empty[lines.length - 1] ?? "", width));
		lines.push(clipToWidth(hintFor(state, width), width));
		return lines.slice(0, height);
	}

	const cells = layout.visible.map((columnIndex, position) => {
		const column = filtered[columnIndex] ?? { id: "", name: "", canonical: "", done: false, items: [] };
		const columnWidth = layout.colWidths[position] ?? 1;
		const focus = columnIndex === state.focusCol;
		const labelTarget = state.mode === "label" && columnIndex === state.labelTarget;
		const header = headerCell({
			column,
			focus,
			labelTarget,
			width: columnWidth,
			color,
		});
		const rows = columnCells({
			items: column.items,
			selected: state.selected[columnIndex] ?? 0,
			isFocus: focus,
			width: columnWidth,
			cardRows: layout.cardRows,
			cardLines: layout.cardLines,
			actorId: ctx.actorId,
			color,
			...(column.label !== undefined ? { hideLabel: column.label } : {}),
		});
		return { header, rows };
	});

	// colour only: the single gap cell between two columns becomes a dim gutter
	// glyph instead of a blank (same width, so the layout math is untouched)
	const gutter =
		color && layout.gap > 0
			? `\x1b[2m│${layout.gap > 1 ? " ".repeat(layout.gap - 1) : ""}\x1b[0m`
			: " ".repeat(layout.gap);
	lines.push(cells.map((cell) => cell.header).join(gutter));
	for (let row = 0; row < layout.cardRows; row += 1) {
		lines.push(cells.map((cell) => cell.rows[row] ?? "").join(gutter));
	}
	lines.push(clipToWidth(hintFor(state, width), width));
	while (lines.length < height) lines.push("");
	return lines.slice(0, height);
}

/**
 * Render one full frame as exactly `ctx.height` lines of at most `ctx.width`
 * cells (ANSI styling only when `ctx.color` is true). `paintDiff` turns
 * consecutive frames into the bytes to write.
 */
export function renderFrame(state: TuiState, ctx: TuiRenderContext): string[] {
	const width = Math.max(8, Math.floor(ctx.width));
	const height = Math.max(4, Math.floor(ctx.height));
	const color = ctx.color === true;

	if (state.mode === "detail" && state.detail !== undefined) {
		const body = detailBodyLines(state.detail, width);
		return renderLinesFrame(
			body,
			" detail (read-only)",
			` Esc/q close ${TUI_GLYPHS.sep} j/k scroll ${TUI_GLYPHS.sep} ${TUI_GLYPHS.edit} edit long text in web`,
			width,
			height,
			state.detailScroll,
			color,
		);
	}
	if (state.mode === "help") {
		return renderLinesFrame(helpLines(), " ? help", " Esc/q close help", width, height, 0, color);
	}
	if (state.mode === "project") {
		const body = projectBodyLines(
			ctx.projects,
			ctx.board,
			clampInt(state.projectCursor, 0, ctx.projects.length),
			width,
		);
		return renderLinesFrame(
			body,
			" p switch project",
			" j/k select · ⏎ open · Esc cancel",
			width,
			height,
			0,
			color,
		);
	}
	return renderBoardFrame(state, ctx, color);
}
