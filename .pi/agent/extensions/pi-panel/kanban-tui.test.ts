/**
 * kanban-tui.test.ts — the pure TUI logic: layout tiers (60/80/100/120 × 24/40),
 * column overflow scrolling, the key decoder, the reducer state machine, the
 * label/claim/comment effects it asks for, detail/help/project overlays, and the
 * `paintTuiFrame` row diff (no ED2, no out-of-range clear on a full frame).
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { ItemView, KanbanItemView } from "./kanban/query.ts";
import {
	TUI_DRAFT_MAX_CHARS,
	cardFromItemView,
	cardMetaParts,
	cardTextLines,
	clampTuiState,
	clipToWidth,
	columnLabelPlan,
	computeLayout,
	decodeKeys,
	detailBodyLines,
	detailFromItemView,
	displayWidth,
	effectiveFilter,
	filteredColumns,
	formatTimestamp,
	helpLines,
	hintFor,
	initialTuiState,
	labelColumnPlan,
	labelListFor,
	layoutFor,
	paintTuiFrame,
	padToWidth,
	projectBodyLines,
	reduceKey,
	renderBoardText,
	renderFrame,
	selectedCard,
	shortActor,
	titleBarText,
	tuiBoardFromView,
	withDetail,
	wrapText,
	type TuiBoard,
	type TuiCard,
	type TuiColumn,
	type TuiContext,
	type TuiDetail,
	type TuiKey,
	type TuiProjectRef,
	type TuiReduction,
	type TuiState,
} from "./kanban-tui.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function plain(line: string): string {
	return line.replace(ANSI_RE, "");
}

function card(number: number, title: string, extra: Partial<TuiCard> = {}): TuiCard {
	return {
		number,
		project: "demo",
		title,
		description: "",
		assignees: [],
		labels: [],
		comments: 0,
		children: [],
		links: [],
		createdAt: 0,
		updatedAt: 0,
		rev: 1,
		...extra,
	};
}

/**
 * A label-list column. `id`/`name` stay the short state names so the layout and
 * render tests keep their five-column fixture; the label is the real scoped one
 * (`state::doing`), which is what labelling onto the column writes.
 */
function column(
	id: string,
	items: TuiCard[],
	done = false,
	opts: { kind?: TuiColumn["kind"]; label?: string; name?: string } = {},
): TuiColumn {
	const kind = opts.kind ?? "label";
	const label = opts.label ?? (kind === "label" ? `state::${id}` : undefined);
	return {
		id,
		kind,
		...(label !== undefined ? { label } : {}),
		name: opts.name ?? `${id.slice(0, 1).toUpperCase()}${id.slice(1)}`,
		canonical: id,
		done,
		items,
	};
}

function fiveColumnBoard(): TuiBoard {
	return {
		all: false,
		project: "demo",
		broken: 0,
		columns: [
			column("doing", [
				card(1, "Alpha task", { comments: 2, assignees: ["agent:me"], labels: ["ui", "state::doing"] }),
			]),
			column("todo", [
				card(2, "Beta task", { labels: ["state::todo"], assignees: ["agent:other"] }),
				card(3, "Gamma task", { labels: ["state::todo"] }),
			]),
			column("planning", []),
			column("idea", [card(4, "Delta task", { labels: ["state::idea"] })]),
			column("done", [card(5, "Epsilon task", { labels: ["state::done"] })]),
		],
	};
}

const PROJECTS: TuiProjectRef[] = [
	{ id: "demo", name: "Demo" },
	{ id: "other", name: "Other" },
];

function ctxFor(board: TuiBoard, opts: Partial<TuiContext> = {}): TuiContext {
	return {
		board,
		projects: PROJECTS,
		actorId: "agent:me",
		width: 120,
		height: 40,
		...opts,
	};
}

function keyOf(input: string): TuiKey {
	const decoded = decodeKeys("", input, { flush: true });
	assert.ok(decoded.keys.length > 0, `no key decoded from ${JSON.stringify(input)}`);
	return decoded.keys[0] as TuiKey;
}

function press(state: TuiState, input: string | TuiKey, ctx: TuiContext): TuiReduction {
	const key = typeof input === "string" ? keyOf(input) : input;
	return reduceKey(clampTuiState(state, ctx), key, ctx);
}

function pressAll(state: TuiState, inputs: Array<string | TuiKey>, ctx: TuiContext): TuiReduction {
	let current: TuiReduction = { state, effects: [] };
	for (const input of inputs) {
		const next = press(current.state, input, ctx);
		current = { state: next.state, effects: [...current.effects, ...next.effects] };
	}
	return current;
}

function expectFrame(state: TuiState, ctx: TuiContext, color = false): string[] {
	const lines = renderFrame(state, { ...ctx, color });
	assert.equal(lines.length, ctx.height, "frame must be exactly height lines");
	for (const line of lines) {
		assert.ok(
			displayWidth(plain(line)) <= ctx.width,
			`line wider than ${ctx.width}: ${JSON.stringify(plain(line))}`,
		);
	}
	return lines;
}

function itemViewFixture(): ItemView {
	const view: KanbanItemView = {
		id: "demo#7",
		v: 1,
		number: 7,
		project: "demo",
		title: "Deep work",
		description: "line one\nline two",
		order: 1024,
		assignees: ["agent:me"],
		participants: [],
		labels: ["ui", "state::todo"],
		links: [{ type: "blocks", item: 4, key: "demo#4", title: "Other" }],
		children: [8, 9],
		comments: 1,
		createdBy: { id: "agent:me", kind: "agent", name: "me" },
		createdAt: 1767348000000,
		updatedBy: { id: "agent:me", kind: "agent", name: "me" },
		updatedAt: 1767348000000,
		closedAt: null,
		rev: 3,
		parent: 3,
		weight: 3,
	};
	return {
		item: view,
		children: [8, 9],
		comments: [{ v: 1, ts: 1767348000000, actor: { id: "agent:alice", kind: "agent", name: "alice" }, body: "looks good" }],
		events: [{ v: 1, ts: 1767348000000, actor: { id: "agent:bob", kind: "agent", name: "bob" }, item: 7, op: "move", patch: {}, rev: 3 }],
	};
}

// ---------------------------------------------------------------------------
// Cell width helpers
// ---------------------------------------------------------------------------

test("displayWidth counts CJK as two cells and emoji as two", () => {
	assert.equal(displayWidth("abc"), 3);
	assert.equal(displayWidth("看板"), 4);
	assert.equal(displayWidth("a看b"), 4);
	assert.equal(displayWidth("● 2 ◐ me"), 8);
});

test("clipToWidth cuts and appends an ellipsis, leaving short text alone", () => {
	assert.equal(clipToWidth("hello", 10), "hello");
	const clipped = clipToWidth("hello world", 8);
	assert.equal(displayWidth(clipped), 8);
	assert.ok(clipped.endsWith("…"));
	assert.equal(clipToWidth("hello", 0), "");
	assert.equal(displayWidth(clipToWidth("看板任务", 5)), 5, "wide chars never overflow a clip");
	assert.equal(clipToWidth("看板任务", 5), "看板…");
});

test("padToWidth pads to exact cell width", () => {
	assert.equal(padToWidth("ab", 5), "ab   ");
	assert.equal(displayWidth(padToWidth("看板", 6)), 6);
	assert.equal(displayWidth(padToWidth("abcdefgh", 4)), 4);
});

test("wrapText wraps on spaces and hard-cuts long tokens", () => {
	const lines = wrapText("one two three four", 9);
	assert.deepEqual(lines, ["one two", "three", "four"]);
	const long = wrapText("supercalifragilistic", 6);
	assert.deepEqual(long, ["superc", "alifra", "gilist", "ic"]);
	assert.deepEqual(wrapText("", 10), [""]);
});

test("shortActor strips the agent/human prefix", () => {
	assert.equal(shortActor("agent:pi-extension-1"), "pi-extension-1");
	assert.equal(shortActor("human:sang"), "sang");
	assert.equal(shortActor("plain"), "plain");
});

// ---------------------------------------------------------------------------
// Layout tiers
// ---------------------------------------------------------------------------

test("computeLayout: W≥100 uses 2-line cards and the researched 5-column formula", () => {
	const layout = computeLayout({ width: 120, height: 40, columnCount: 5, focusCol: 0 });
	assert.equal(layout.cardLines, 2);
	assert.equal(layout.compact, false);
	assert.deepEqual(layout.visible, [0, 1, 2, 3, 4]);
	assert.equal(layout.colWidths[0], Math.floor((120 - 4) / 5));
	assert.deepEqual(layout.colWidths, [23, 23, 23, 23, 24], "tail column eats the remainder");
	const total = layout.colWidths.reduce((sum, w) => sum + w, 0) + layout.gap * 4;
	assert.equal(total, 120);
	assert.equal(layout.cardRows, 37);
	assert.equal(layout.cardsPerCol, 18);
});

test("computeLayout: exactly 100 is 2-line, 99 drops to 1-line", () => {
	const at100 = computeLayout({ width: 100, height: 30, columnCount: 5, focusCol: 0 });
	assert.equal(at100.cardLines, 2);
	assert.deepEqual(at100.colWidths, [19, 19, 19, 19, 20]);
	const at99 = computeLayout({ width: 99, height: 30, columnCount: 5, focusCol: 0 });
	assert.equal(at99.cardLines, 1);
	assert.deepEqual(at99.colWidths, [19, 19, 19, 19, 19]);
	for (const layout of [at100, at99]) {
		assert.equal(layout.colWidths.reduce((a, b) => a + b, 0) + 4, layout.width);
	}
});

test("computeLayout: 80x24 stays a 5-column, single-line board and is usable", () => {
	const layout = computeLayout({ width: 80, height: 24, columnCount: 5, focusCol: 0 });
	assert.equal(layout.compact, false, "80 is the documented single-line 5-column tier");
	assert.equal(layout.cardLines, 1);
	assert.deepEqual(layout.visible, [0, 1, 2, 3, 4]);
	assert.deepEqual(layout.colWidths, [15, 15, 15, 15, 16]);
	assert.equal(layout.cardRows, 21, "24 rows - title - header - hint");
	assert.equal(layout.cardsPerCol, 21);
	assert.ok(layout.colWidths[0] >= 15, "a column fits `▸#12 title…`");
});

test("computeLayout: W<80 shows focus±1 columns, clamped at the edges", () => {
	const focus = (focusCol: number) =>
		computeLayout({ width: 60, height: 24, columnCount: 5, focusCol }).visible;
	assert.equal(computeLayout({ width: 60, height: 24, columnCount: 5, focusCol: 0 }).compact, true);
	assert.deepEqual(focus(0), [0, 1, 2]);
	assert.deepEqual(focus(1), [0, 1, 2]);
	assert.deepEqual(focus(2), [1, 2, 3]);
	assert.deepEqual(focus(3), [2, 3, 4]);
	assert.deepEqual(focus(4), [2, 3, 4]);
	const compact = computeLayout({ width: 60, height: 24, columnCount: 5, focusCol: 2 });
	assert.deepEqual(compact.colWidths, [19, 19, 20]);
	assert.equal(compact.colWidths.reduce((a, b) => a + b, 0) + 2, 60);
});

test("computeLayout: zoom shows only the focused column at full width", () => {
	const layout = computeLayout({ width: 100, height: 24, columnCount: 5, focusCol: 2, zoom: true });
	assert.deepEqual(layout.visible, [2]);
	assert.deepEqual(layout.colWidths, [100]);
});

test("computeLayout: degenerate sizes never produce negative widths", () => {
	const tiny = computeLayout({ width: 8, height: 4, columnCount: 5, focusCol: 0 });
	assert.equal(tiny.width, 8);
	assert.equal(tiny.cardRows, 1);
	for (const width of tiny.colWidths) assert.ok(width >= 1, `colWidth ${width}`);
	const three = computeLayout({ width: 20, height: 10, columnCount: 3, focusCol: 0 });
	for (const width of three.colWidths) assert.ok(width >= 1);
	const none = computeLayout({ width: 80, height: 24, columnCount: 0, focusCol: 0 });
	assert.deepEqual(none.visible, []);
	assert.deepEqual(none.colWidths, []);
	assert.equal(none.cardsPerCol, 21);
});

test("computeLayout: a 2-line board with only one card row has no card slots", () => {
	const layout = computeLayout({ width: 120, height: 4, columnCount: 5, focusCol: 0 });
	assert.equal(layout.cardRows, 1);
	assert.equal(layout.cardsPerCol, 0);
});

// ---------------------------------------------------------------------------
// Card / title rendering
// ---------------------------------------------------------------------------

test("cardMetaParts: comments, assignees (me), labels, children", () => {
	const rich = card(1, "Alpha", {
		comments: 2,
		assignees: ["agent:me", "agent:other"],
		labels: ["ui", "api"],
		children: [4, 5],
	});
	assert.deepEqual(cardMetaParts(rich, "agent:me"), ["● 2", "◐ me+1", "#ui+1", "⧉ 2"]);
	assert.deepEqual(cardMetaParts(card(2, "Plain"), "agent:me"), []);
	assert.deepEqual(cardMetaParts(card(3, "B", { assignees: ["human:sang"] }), "agent:me"), ["◐ sang"]);
});

test("cardTextLines: 2-line cards render title and meta, selected marker only when selected", () => {
	const c = card(7, "Deep  work\nhere", { comments: 1, assignees: ["agent:me"] });
	const lines = cardTextLines(c, { width: 30, cardLines: 2, selected: true, actorId: "agent:me" });
	assert.equal(lines.length, 2);
	assert.equal(lines[0], "▸#7 Deep work here");
	assert.equal(lines[1], "  ● 1 ◐ me");
	const single = cardTextLines(c, { width: 30, cardLines: 1, selected: false, actorId: "agent:me" });
	assert.equal(single.length, 1);
	assert.equal(single[0], " #7 Deep work here");
});

test("cardTextLines clips to the column width", () => {
	const lines = cardTextLines(card(12, "A very long title that can not fit"), {
		width: 12,
		cardLines: 1,
		selected: false,
		actorId: "agent:me",
	});
	assert.equal(displayWidth(lines[0] ?? ""), 12);
	assert.ok((lines[0] ?? "").endsWith("…"));
});

test("titleBarText carries project name, view, filter chip, message and status", () => {
	const board = fiveColumnBoard();
	const ctx = ctxFor(board);
	const state: TuiState = { ...initialTuiState(), filter: "web", message: "updated #1", status: "live" };
	const title = titleBarText(state, ctx);
	assert.ok(title.includes("Demo"));
	assert.ok(title.includes("project"));
	assert.ok(title.includes("/web"));
	assert.ok(title.includes("updated #1"));
	assert.ok(title.includes("live"));
	const global = titleBarText(initialTuiState(), ctxFor({ ...board, all: true, project: undefined }));
	assert.ok(global.includes("all projects"));
	assert.ok(global.includes("global"));
});

// ---------------------------------------------------------------------------
// Frame rendering: 120×40, 80×24, 60×24, empty board, overflow
// ---------------------------------------------------------------------------

test("renderFrame 120x40: 2-line cards, focus marker, hints, exact height", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 120, height: 40 });
	const state = clampTuiState(initialTuiState(), ctx);
	const lines = expectFrame(state, ctx);
	const text = lines.map(plain);
	assert.ok(text[0]?.includes("Demo"), "title bar");
	assert.ok(text[1]?.includes("▶○ Doing · 1"), "focus header carries ▶ and ▶ is not colour-only");
	assert.ok(
		text[1]?.includes("○ Done · 1"),
		"a label column is an ordinary list: ✓ belongs to the Closed list only",
	);
	assert.ok(text[2]?.includes("▸#1 Alpha task"), "selected card marker");
	assert.ok(text[3]?.includes("● 2 ◐ me #ui"), "2-line meta row");
	assert.ok(text.some((line) => line.includes("#2 Beta task")), "other columns render their cards");
	assert.ok(text[39]?.includes("q quit"), "bottom hint row");
	assert.ok(text[39]?.includes("m label"));
});

test("renderFrame 80x24: single-line cards, all five columns, hint row present", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 80, height: 24 });
	const state = clampTuiState(initialTuiState(), ctx);
	const lines = expectFrame(state, ctx);
	const text = lines.map(plain);
	assert.equal(lines.length, 24);
	for (const name of ["Doing", "Todo", "Planning", "Idea", "Done"]) {
		assert.ok(text[1]?.includes(name), `header has ${name}`);
	}
	assert.ok(text[2]?.includes("▸#1 Alpha"), "card rows start right after the header");
	assert.ok(text[23]?.includes("q quit"), "hint row is the last row");
	assert.equal(text.some((line) => line.includes("● 2 ◐ me")), false, "no meta row in 1-line mode");
});

test("renderFrame 60x24: compact layout shows only focus±1 columns", () => {
	const board = fiveColumnBoard();
	const ctx = ctxFor(board, { width: 60, height: 24 });
	let state = clampTuiState(initialTuiState(), ctx);
	state = { ...state, focusCol: 4 };
	const text = expectFrame(state, ctx).map(plain);
	assert.ok(text[1]?.includes("Planning"), "left neighbour shown");
	assert.ok(text[1]?.includes("Idea"));
	assert.ok(text[1]?.includes("Done"));
	assert.equal(text[1]?.includes("Doing"), false, "far columns are hidden");
	assert.equal(text[1]?.includes("Todo"), false);
});

test("renderFrame: compact window follows the label target while in label mode", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 60, height: 24 });
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "m", ctx).state;
	state = press(state, "4", ctx).state;
	const text = expectFrame(state, ctx).map(plain);
	assert.ok(text[1]?.includes("Planning"));
	assert.ok(text[1]?.includes("Done"));
	const headerLine = text[1] ?? "";
	assert.ok(headerLine.includes("▸"), "label target marker");
});

test("renderFrame: empty board (no columns) explains what to do", () => {
	const ctx = ctxFor({ all: true, project: undefined, columns: [], broken: 0 }, { width: 80, height: 24 });
	const state = clampTuiState(initialTuiState(), ctx);
	const text = expectFrame(state, ctx).map(plain);
	assert.ok(text[0]?.includes("all projects"));
	assert.ok(text.some((line) => line.includes("no kanban board here")));
	assert.ok(text[23]?.includes("q quit"));
});

test("renderFrame: an empty column keeps its header count and shows no cards", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 120, height: 40 });
	const state = clampTuiState({ ...initialTuiState(), focusCol: 2 }, ctx);
	const text = expectFrame(state, ctx).map(plain);
	assert.ok(text[1]?.includes("▶○ Planning · 0"));
});

test("renderFrame: overflow column shows `⋮ +N` and scrolls with the selection", () => {
	const cards = Array.from({ length: 30 }, (_v, index) =>
		card(index + 1, `Card ${index + 1}`, { labels: ["state::todo"] }),
	);
	const board: TuiBoard = {
		all: false,
		project: "demo",
		broken: 0,
		columns: [column("doing", []), column("todo", cards)],
	};
	const ctx = ctxFor(board, { width: 80, height: 24 });
	let state = clampTuiState({ ...initialTuiState(), focusCol: 1 }, ctx);
	// 21 card rows; 30 items → 20 cards + one `⋮ +10` row
	let text = expectFrame(state, ctx).map(plain);
	assert.ok(text[2]?.includes("Card 1"));
	assert.ok(text[21]?.includes("Card 20"), "20 cards fit next to the marker row");
	assert.ok(text[22]?.includes("⋮ +10"), `expected overflow marker, got ${JSON.stringify(text[22])}`);
	assert.equal(text[23]?.includes("q quit"), true, "the marker is the last card row, above the hint");
	state = press(state, "G", ctx).state;
	text = expectFrame(state, ctx).map(plain);
	assert.ok(text[21]?.includes("Card 30"), "last card visible after G (selection-driven scroll)");
	assert.equal(text.some((line) => line.includes("⋮ +")), false, "no marker while at the bottom");
	state = pressAll(state, ["g", "j"], ctx).state;
	text = expectFrame(state, ctx).map(plain);
	assert.ok(text[2]?.includes("Card 1"));
});

test("renderFrame: colour adds inverse video but keeps the glyph markers", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 100, height: 30 });
	const state = clampTuiState(initialTuiState(), ctx);
	const lines = renderFrame(state, { ...ctx, color: true });
	assert.ok((lines[1] ?? "").includes("\x1b[7m"), "focus header is inverse");
	assert.ok(plain(lines[1] ?? "").includes("▶"), "and still carries the marker");
	assert.ok((lines[2] ?? "").includes("\x1b[7m"), "selected card is inverse");
	assert.equal(renderFrame(state, { ...ctx, color: false }).some((line) => line.includes("\x1b[7m")), false);
});

test("renderFrame: colour draws column gutters, bold column names and dim card meta, text unchanged", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 100, height: 30 });
	const state = clampTuiState(initialTuiState(), ctx);
	const colored = renderFrame(state, { ...ctx, color: true });
	const plainFrame = renderFrame(state, { ...ctx, color: false });
	// the whole point: styling is ANSI only, the visible board is unchanged cell for cell
	assert.deepEqual(colored.map((line) => plain(line).replaceAll("│", " ")), plainFrame);
	for (const [index, line] of colored.entries()) {
		assert.equal(displayWidth(plain(line)), displayWidth(plainFrame[index] ?? ""));
	}
	assert.equal(plainFrame.some((line) => line.includes("│")), false, "no gutter glyph without colour");
	// one-cell dim gutter between two columns
	const headerRow = colored[1] ?? "";
	assert.equal(headerRow.split("\x1b[2m│\x1b[0m").length - 1, 4, "a gutter between each of the five columns");
	// non-focus column header: bold name, dim count
	assert.ok(headerRow.includes("\x1b[1m ○ Todo\x1b[0m"), "non-focus column name is bold");
	assert.ok(headerRow.includes("\x1b[1m ○ Done\x1b[0m\x1b[2m · 1"), "a label column is bold name + dim count");
	// the focus column keeps its reverse video and is not also bolded
	assert.ok(headerRow.startsWith("\x1b[7m▶○ Doing · 1"), "focus header stays inverse");
	// an unselected card's meta line is dim, its title line is not
	assert.ok((colored[3] ?? "").includes("\x1b[2m  ◐ other"), "meta line of an unselected card is dim");
	assert.ok((colored[2] ?? "").includes("\x1b[0m #2 Beta task"), "title line of an unselected card stays normal");
	assert.equal((colored[2] ?? "").includes("\x1b[2m #2 Beta task"), false, "and is not dimmed");
});

test("renderFrame: colour never widens a row — long column names still clip to the terminal width", () => {
	const nameSets = [
		["Doing", "Todo", "Planning", "Idea", "Done"],
		["Todo", "Waiting for review from the team", "Planning"],
		["Backlog", "Doing", "Review", "Shipped"],
	];
	const modes = ["normal", "label", "filter", "help", "project"] as const;
	let checked = 0;
	for (const names of nameSets) {
		const board: TuiBoard = {
			all: false,
			project: "demo",
			broken: 0,
			columns: names.map((name, index) => ({
				id: `c${index}`,
				name,
				canonical: `c${index}`,
				done: index === names.length - 1,
				items: [card(index + 1, "a title long enough to be clipped somewhere")],
			})),
		};
		for (const width of [40, 50, 60, 80, 100, 120, 160]) {
			for (const mode of modes) {
				const ctx = ctxFor(board, { width, height: 30 });
				const state = clampTuiState({ ...initialTuiState(), mode }, ctx);
				const colored = renderFrame(state, { ...ctx, color: true });
				const plainFrame = renderFrame(state, { ...ctx, color: false });
				for (const [index, line] of colored.entries()) {
					const visible = plain(line).replaceAll("│", " ");
					assert.equal(
						visible,
						plainFrame[index] ?? "",
						`colour must not change the visible text (${names.length} cols, w=${width}, ${mode}, row ${index})`,
					);
					assert.equal(
						displayWidth(plain(line)),
						displayWidth(plainFrame[index] ?? ""),
						`colour must not change the row width (${names.length} cols, w=${width}, ${mode}, row ${index})`,
					);
				}
				assert.ok(
					colored.every((line) => displayWidth(plain(line)) <= width),
					`no row exceeds the terminal width (${names.length} cols, w=${width}, ${mode})`,
				);
				checked += 1;
			}
		}
	}
	assert.equal(checked, nameSets.length * 7 * modes.length);
});

test("renderFrame: colour keeps a clipped non-focus column header inside its cell", () => {
	const board: TuiBoard = {
		all: false,
		project: "demo",
		broken: 0,
		columns: [
			{ id: "a", name: "Doing", canonical: "todo", done: false, items: [card(1, "one")] },
			{ id: "b", name: "Waiting for review from the team", canonical: "review", done: false, items: [] },
		],
	};
	const ctx = ctxFor(board, { width: 40, height: 24 });
	const state = clampTuiState(initialTuiState(), ctx);
	const colored = renderFrame(state, { ...ctx, color: true });
	const plainFrame = renderFrame(state, { ...ctx, color: false });
	const headerRow = colored[1] ?? "";
	// the long name is clipped with an ellipsis and still fits the 20-cell tail column
	const secondCell = headerRow.split("\x1b[2m│\x1b[0m")[1] ?? "";
	assert.equal(displayWidth(plain(secondCell)), 20, "second header cell stays 20 cells wide");
	assert.ok(plain(secondCell).includes("…"), "the long name is clipped with an ellipsis");
	assert.ok(headerRow.includes("\x1b[1m"), "the clipped name is still bold");
	assert.deepEqual(colored.map((line) => plain(line).replaceAll("│", " ")), plainFrame);
});

test("filteredColumns filters across columns and the frame shows the filter chip", () => {
	const board = fiveColumnBoard();
	const ctx = ctxFor(board, { width: 100, height: 30 });
	const filtered = filteredColumns(board, "beta");
	assert.equal(filtered[0]?.items.length, 0);
	assert.equal(filtered[1]?.items.length, 1);
	assert.equal(filtered[1]?.items[0]?.title, "Beta task");
	assert.equal(filteredColumns(board, "  ")[1]?.items.length, 2, "blank filter keeps everything");
	let state = clampTuiState(initialTuiState(), ctx);
	state = { ...state, filter: "beta" };
	const text = expectFrame(state, ctx).map(plain);
	assert.ok(text[0]?.includes("/beta"));
	assert.ok(text[1]?.includes("Todo · 1"));
	assert.ok(text[1]?.includes("Doing · 0"));
});

test("renderBoardText: plain text board for scripts", () => {
	const text = renderBoardText(fiveColumnBoard());
	assert.ok(text.startsWith("kanban demo: 5 items (doing 1, todo 2, planning 0, idea 1, done 1)"));
	assert.ok(text.includes("demo#1  Alpha task  @agent:me  #ui"));
	assert.ok(text.includes("Doing (1):"), "column headers use the list short name");
	const limited = renderBoardText(fiveColumnBoard(), { limit: 1 });
	assert.ok(limited.includes("… 1 more"));
	assert.ok(renderBoardText({ all: true, project: undefined, columns: [], broken: 2 }).includes("broken: 2"));
});

// ---------------------------------------------------------------------------
// Overlays
// ---------------------------------------------------------------------------

test("detailBodyLines renders every documented field", () => {
	const detail = detailFromItemView(itemViewFixture());
	detail.parentTitle = "Parent task";
	const lines = detailBodyLines(detail, 100);
	const text = lines.join("\n");
	assert.ok(text.includes("#7 Deep work"));
	assert.ok(text.includes("rev: 3"));
	assert.ok(text.includes("weight: 3"));
	assert.ok(text.includes("assignees: me"));
	assert.ok(text.includes("labels: ui, state::todo"));
	assert.ok(text.includes("parent: #3 Parent task"));
	assert.ok(text.includes("children: #8, #9"));
	assert.ok(text.includes("links: blocks #4 Other"));
	assert.ok(text.includes("description:"));
	assert.ok(text.includes("line one"));
	assert.ok(text.includes("comments (1):"));
	assert.ok(text.includes("alice: looks good"));
	assert.ok(text.includes("events (1):"));
	assert.ok(text.includes("move bob"));
});

test("detailBodyLines truncates a long description and points at the web panel", () => {
	const long = Array.from({ length: 20 }, (_v, index) => `line ${index + 1}`).join("\n");
	const detail: TuiDetail = { item: card(1, "Long", { description: long }), comments: [], events: [] };
	const text = detailBodyLines(detail, 80).join("\n");
	assert.ok(text.includes("line 8"));
	assert.equal(text.includes("line 9\n"), false, "only the first 8 lines are shown");
	assert.ok(text.includes("edit in web"), "truncation mentions editing in web");
});

test("detail overlay fills the frame and its footer closes with Esc/q", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 100, height: 30 });
	const detail = detailFromItemView(itemViewFixture());
	let state = clampTuiState(initialTuiState(), ctx);
	state = withDetail({ ...state, mode: "detail" }, detail);
	const text = expectFrame(state, ctx).map(plain);
	assert.ok(text[0]?.includes("detail (read-only)"));
	assert.ok(text.some((line) => line.includes("#7 Deep work")));
	assert.ok(text[29]?.includes("Esc/q close"));
	assert.ok(text[29]?.includes("edit long text in web"));
});

test("help overlay lists the keymap and is exactly screen height", () => {
	const ctx = ctxFor(fiveColumnBoard(), { width: 90, height: 24 });
	const state: TuiState = { ...clampTuiState(initialTuiState(), ctx), mode: "help" };
	const text = expectFrame(state, ctx).map(plain);
	assert.ok(text[0]?.includes("? help"));
	for (const key of ["h l", "j k", "PgUp PgDn", "m", "a", "u", "c", "p", "/", "r", "q / Ctrl-C"]) {
		assert.ok(text.some((line) => line.includes(key)), `help mentions ${key}`);
	}
	assert.ok(text.some((line) => line.includes("Esc never quits")));
	assert.ok(text[23]?.includes("close"));
	assert.ok(helpLines().length > 10);
});

test("project overlay lists global first, marks the cursor and the current view", () => {
	const board = fiveColumnBoard();
	const lines = projectBodyLines(PROJECTS, board, 1, 60).map(plain);
	assert.ok(lines[0]?.includes("all projects (global)"));
	assert.ok(lines[1]?.includes("▸ Demo") && lines[1]?.includes("✓ current"));
	assert.ok(lines[2]?.includes("Other") && !lines[2]?.includes("▸"));
	const globalLines = projectBodyLines(PROJECTS, { ...board, all: true }, 0, 60).map(plain);
	assert.ok(globalLines[0]?.includes("▸ all projects") || globalLines[0]?.includes("✓ current"));
	assert.ok(globalLines[0]?.includes("current"));
});

test("hintFor switches per mode and stays short when narrow", () => {
	const state = initialTuiState();
	assert.ok(hintFor(state, 120).includes("q quit"));
	assert.ok(hintFor(state, 60).length <= 60);
	assert.ok(hintFor({ ...state, mode: "comment", draft: "hi" }, 120).includes("comment: hi"));
	assert.ok(hintFor({ ...state, mode: "filter", draft: "x" }, 120).includes("/x"));
	assert.ok(hintFor({ ...state, mode: "label", labelTarget: 2 }, 120).includes("list 3"));
	// the label hint names the whole 1..9 range (Open + 4 state lists + Closed = 6 lists)
	assert.ok(hintFor({ ...state, mode: "label", labelTarget: 2 }, 120).includes("1..9"));
	assert.ok(hintFor({ ...state, mode: "label", labelTarget: 2 }, 60).includes("1..9"));
	assert.ok(hintFor({ ...state, mode: "label", labelTarget: 2 }, 60).length <= 60);
	assert.ok(hintFor({ ...state, mode: "project" }, 120).includes("project"));
});

// ---------------------------------------------------------------------------
// Key decoding
// ---------------------------------------------------------------------------

test("decodeKeys: single chars, control keys and enter/backspace", () => {
	const decoded = decodeKeys("", "jq?\r\x7f\x03\t");
	assert.deepEqual(
		decoded.keys.map((k) => k.name),
		["char", "char", "char", "enter", "backspace", "ctrl-c", "tab"],
	);
	assert.equal(decoded.keys[0]?.char, "j");
	assert.equal(decoded.keys[1]?.char, "q");
	assert.equal(decoded.rest, "");
});

test("decodeKeys: CSI and SS3 arrows, page keys and home/end", () => {
	const csi = decodeKeys("", "\x1b[A\x1b[B\x1b[C\x1b[D\x1b[H\x1b[F\x1b[5~\x1b[6~");
	assert.deepEqual(
		csi.keys.map((k) => k.name),
		["up", "down", "right", "left", "home", "end", "pgup", "pgdn"],
	);
	const ss3 = decodeKeys("", "\x1bOA\x1bOB\x1bOC\x1bOD\x1bOH\x1bOF");
	assert.deepEqual(
		ss3.keys.map((k) => k.name),
		["up", "down", "right", "left", "home", "end"],
	);
});

test("decodeKeys: split escape sequences are buffered across chunks", () => {
	const first = decodeKeys("", "ab\x1b");
	assert.deepEqual(first.keys.map((k) => k.name), ["char", "char"]);
	assert.equal(first.rest, "\x1b");
	const second = decodeKeys(first.rest, "[");
	assert.equal(second.keys.length, 0);
	assert.equal(second.rest, "\x1b[");
	const third = decodeKeys(second.rest, "A");
	assert.deepEqual(third.keys.map((k) => k.name), ["up"]);
	assert.equal(third.rest, "");
});

test("decodeKeys: a lone ESC is held until flush, so Esc never races the next key", () => {
	const held = decodeKeys("", "\x1b", { flush: false });
	assert.equal(held.keys.length, 0);
	assert.equal(held.rest, "\x1b");
	const flushed = decodeKeys(held.rest, "", { flush: true });
	assert.deepEqual(flushed.keys.map((k) => k.name), ["esc"]);
	assert.equal(flushed.rest, "");
});

test("decodeKeys: unknown CSI (mouse) is dropped, not typed into a draft", () => {
	const decoded = decodeKeys("", "\x1b[<0;10;5Mabc");
	assert.deepEqual(decoded.keys.map((k) => k.name), ["char", "char", "char"]);
	assert.equal(decoded.rest, "");
});

test("decodeKeys: a chunk may carry several keys at once", () => {
	const decoded = decodeKeys("", "jj\x1b[Bk");
	assert.deepEqual(decoded.keys.map((k) => k.name), ["char", "char", "down", "char"]);
});

// ---------------------------------------------------------------------------
// Reducer: navigation
// ---------------------------------------------------------------------------

test("normal mode: h/l and arrows move focus, clamped, 1..5 jump directly", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	assert.equal(state.focusCol, 0);
	state = press(state, "h", ctx).state;
	assert.equal(state.focusCol, 0, "clamped at the first column");
	state = press(state, keyOf("\x1b[C"), ctx).state;
	assert.equal(state.focusCol, 1);
	state = press(state, keyOf("\x1b[D"), ctx).state;
	assert.equal(state.focusCol, 0);
	state = press(state, "5", ctx).state;
	assert.equal(state.focusCol, 4);
	state = press(state, "1", ctx).state;
	assert.equal(state.focusCol, 0);
	state = press(state, "9", ctx).state;
	assert.equal(state.focusCol, 0, "out-of-range digits are ignored");
});

test("normal mode: j/k, g/G and PgUp/PgDn move the selection inside the column", () => {
	const cards = Array.from({ length: 30 }, (_v, index) => card(index + 1, `Card ${index + 1}`, { labels: ["state::todo"] }));
	const board: TuiBoard = { all: false, project: "demo", broken: 0, columns: [column("todo", cards)] };
	const ctx = ctxFor(board, { width: 80, height: 24 });
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "j", ctx).state;
	assert.equal(state.selected[0], 1);
	state = press(state, "k", ctx).state;
	assert.equal(state.selected[0], 0);
	state = press(state, "k", ctx).state;
	assert.equal(state.selected[0], 0, "clamped at the top");
	state = press(state, "G", ctx).state;
	assert.equal(state.selected[0], 29);
	state = press(state, "g", ctx).state;
	assert.equal(state.selected[0], 0);
	state = press(state, keyOf("\x1b[6~"), ctx).state;
	assert.equal(state.selected[0], 21, "PgDn pages by the visible card count");
	state = press(state, keyOf("\x1b[5~"), ctx).state;
	assert.equal(state.selected[0], 0);
});

test("normal mode: q and Ctrl-C quit, Esc does not", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const state = clampTuiState(initialTuiState(), ctx);
	assert.deepEqual(press(state, "q", ctx).effects, [{ type: "quit" }]);
	assert.deepEqual(press(state, keyOf("\x03"), ctx).effects, [{ type: "quit" }]);
	assert.deepEqual(press(state, keyOf("\x1b"), ctx).effects, []);
});

test("normal mode: ? opens help and ?/q/Esc close it", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "?", ctx).state;
	assert.equal(state.mode, "help");
	state = press(state, "?", ctx).state;
	assert.equal(state.mode, "normal");
	state = press({ ...state, mode: "help" }, keyOf("\x1b"), ctx).state;
	assert.equal(state.mode, "normal");
	state = press({ ...state, mode: "help" }, "q", ctx).state;
	assert.equal(state.mode, "normal", "q closes the layer instead of quitting");
});

test("normal mode: Enter opens the detail overlay and asks for the item view", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	const reduction = press(state, keyOf("\r"), ctx);
	assert.equal(reduction.state.mode, "detail");
	assert.deepEqual(reduction.effects, [{ type: "open-detail", project: "demo", number: 1 }]);
	state = { ...reduction.state, detail: detailFromItemView(itemViewFixture()) };
	const scrolled = press(state, "j", ctx).state;
	assert.equal(scrolled.detailScroll, 1);
	const closed = press(scrolled, keyOf("\x1b"), ctx).state;
	assert.equal(closed.mode, "normal");
	assert.equal(closed.detail, undefined);
	assert.equal(closed.detailScroll, 0);
	assert.equal(press({ ...state }, "q", ctx).state.mode, "normal", "q closes detail, no quit effect");
});

test("normal mode: Enter on an empty column does nothing", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const state = clampTuiState({ ...initialTuiState(), focusCol: 2 }, ctx);
	const reduction = press(state, keyOf("\r"), ctx);
	assert.equal(reduction.state.mode, "normal");
	assert.deepEqual(reduction.effects, []);
});

test("normal mode: z toggles zoom, r asks for a reload", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "z", ctx).state;
	assert.equal(state.zoom, true);
	assert.deepEqual(layoutFor(state, ctx).visible, [0]);
	state = press(state, "z", ctx).state;
	assert.equal(state.zoom, false);
	assert.deepEqual(press(state, "r", ctx).effects, [{ type: "reload" }]);
});

// ---------------------------------------------------------------------------
// Reducer: writes (label / claim / release / comment)
// ---------------------------------------------------------------------------

test("label mode: m then a column key and Enter emits one label update with the expected rev", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "m", ctx).state;
	assert.equal(state.mode, "label");
	assert.equal(state.labelTarget, 0);
	state = press(state, "2", ctx).state;
	assert.equal(state.labelTarget, 1);
	const reduction = press(state, keyOf("\r"), ctx);
	assert.equal(reduction.state.mode, "normal");
	// focus is Doing (the source column): its label is taken off, Todo's added
	assert.deepEqual(reduction.effects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "state::todo"],
			expectedRev: 1,
		},
	]);
});

test("label mode: h/l cycle the target, Esc cancels, same column is a no-op message", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "m", ctx).state;
	state = press(state, "l", ctx).state;
	assert.equal(state.labelTarget, 1);
	state = press(state, "h", ctx).state;
	assert.equal(state.labelTarget, 0);
	const cancelled = press(state, keyOf("\x1b"), ctx);
	assert.equal(cancelled.state.mode, "normal");
	assert.deepEqual(cancelled.effects, []);
	const same = press({ ...state, labelTarget: 0 }, keyOf("\r"), ctx);
	assert.deepEqual(same.effects, []);
	assert.ok(same.state.message.includes("already in"));
});

test("H/L label the card for the adjacent column and stop at the edges", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	const right = press(state, "L", ctx);
	assert.deepEqual(right.effects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "state::todo"],
			expectedRev: 1,
		},
	]);
	const left = press(state, "H", ctx);
	assert.deepEqual(left.effects, []);
	assert.ok(left.state.message.includes("no column"));
	state = { ...state, focusCol: 4 };
	const edge = press(state, "L", ctx);
	assert.deepEqual(edge.effects, []);
	assert.ok(edge.state.message.includes("no column"));
});

test("a label list of another scope adds its label and takes the source column's off", () => {
	const board: TuiBoard = {
		all: false,
		project: "demo",
		broken: 0,
		columns: [
			column("doing", [card(1, "Alpha", { labels: ["ui", "state::doing"] })]),
			column("high", [], false, { label: "priority::high", name: "High" }),
		],
	};
	const ctx = ctxFor(board);
	const reduction = press(clampTuiState(initialTuiState(), ctx), "L", ctx);
	assert.deepEqual(reduction.effects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "priority::high"],
			expectedRev: 1,
		},
	]);
});

test("a global label column is a plain label: the default plan labels the card", () => {
	// the overview renders its OWN board config, so its label lists are just
	// labels — the card's project does not have to declare them
	const board: TuiBoard = {
		all: true,
		project: undefined,
		broken: 0,
		columns: [
			{ id: "open", kind: "open", name: "Open", canonical: "open", done: false, items: [card(1, "Alpha", { labels: ["ui"] })] },
			column("high", [], false, { label: "priority::high", name: "High" }),
		],
	};
	const ctx = ctxFor(board);
	const state = clampTuiState(initialTuiState(), ctx);
	const reduction = press(state, "L", ctx);
	assert.deepEqual(reduction.effects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "priority::high"],
			expectedRev: 1,
		},
	]);
});

test("label targets go through ctx.targetEffect when the surface provides one", () => {
	// the cli's global view passes a targetEffect (`globalTargetEffect`): a label
	// column labels the card, Open/Closed close and reopen
	const board: TuiBoard = {
		all: true,
		project: undefined,
		broken: 0,
		columns: [
			column("doing", [card(1, "Alpha", { project: "demo", labels: ["state::in-progress"] })]),
			column("done", [], true),
		],
	};
	let seen = 0;
	const ctx = ctxFor(board, {
		targetEffect: (card, target, from) => {
			seen += 1;
			return target.kind === "closed"
				? { archived: true }
				: labelColumnPlan(card, target.label ?? "", from);
		},
	});
	const state = clampTuiState(initialTuiState(), ctx);
	const reduction = press(state, "L", ctx);
	assert.equal(seen, 1, "the surface's targetEffect decided the plan");
	assert.deepEqual(reduction.effects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["state::done"],
			expectedRev: 1,
		},
	]);
});

test("a targetEffect that refuses a target (undefined) reports a message and writes nothing", () => {
	const board: TuiBoard = {
		all: true,
		project: undefined,
		broken: 0,
		columns: [
			column("doing", [card(1, "Alpha", { project: "demo", labels: ["state::doing"] })]),
			column("todo", []),
		],
	};
	const ctx = ctxFor(board, { targetEffect: () => undefined });
	const state = clampTuiState(initialTuiState(), ctx);
	const reduction = press(state, "L", ctx);
	assert.deepEqual(reduction.effects, []);
	assert.ok(reduction.state.message.includes("demo has no todo column"));
	let moving = press(state, "m", ctx).state;
	moving = press(moving, "l", ctx).state;
	const committed = press(moving, "\r", ctx);
	assert.equal(committed.state.mode, "normal");
	assert.deepEqual(committed.effects, []);
	assert.ok(committed.state.message.includes("demo has no todo column"));
});

test("the unknown bucket is never a label target", () => {
	const board: TuiBoard = {
		all: true,
		project: undefined,
		broken: 0,
		columns: [
			column("doing", [card(1, "Alpha", { project: "demo", labels: ["state::weird"] })]),
			{ id: "unknown", kind: "label", name: "Unknown", canonical: "unknown", done: false, items: [] },
		],
	};
	const ctx = ctxFor(board);
	const state = clampTuiState(initialTuiState(), ctx);
	const reduction = press(state, "L", ctx);
	assert.deepEqual(reduction.effects, []);
	assert.ok(reduction.state.message.includes("unknown"));
});

test("a claims and u releases the actor, with messages when there is nothing to do", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	// #1 is already assigned to agent:me
	const already = press(state, "a", ctx);
	assert.deepEqual(already.effects, []);
	assert.ok(already.state.message.includes("already assigned"));
	assert.deepEqual(press(state, "u", ctx).effects, [
		{ type: "release", project: "demo", number: 1, expectedRev: 1 },
	]);
	state = press(state, "l", ctx).state; // Todo
	state = press(state, "k", ctx).state; // #2 assigned to agent:other
	assert.deepEqual(press(state, "a", ctx).effects, [
		{ type: "claim", project: "demo", number: 2, expectedRev: 1 },
	]);
	const noop = press(state, "u", ctx); // #2 is not mine
	assert.deepEqual(noop.effects, []);
	assert.ok(noop.state.message.includes("not assigned"));
	state = press(state, "j", ctx).state; // #3 unassigned
	assert.deepEqual(press(state, "a", ctx).effects, [
		{ type: "claim", project: "demo", number: 3, expectedRev: 1 },
	]);
	const none = press(clampTuiState({ ...initialTuiState(), focusCol: 2 }, ctx), "a", ctx);
	assert.deepEqual(none.effects, []);
});

test("c opens the comment input: typing, backspace, Enter submits, Esc cancels", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "c", ctx).state;
	assert.equal(state.mode, "comment");
	state = pressAll(state, ["h", "i", "x", keyOf("\x7f"), "!"], ctx).state;
	assert.equal(state.draft, "hi!");
	const submitted = press(state, keyOf("\r"), ctx);
	assert.equal(submitted.state.mode, "normal");
	assert.equal(submitted.state.draft, "");
	assert.deepEqual(submitted.effects, [
		{ type: "comment", project: "demo", number: 1, body: "hi!", expectedRev: 1 },
	]);
	const cancelled = press({ ...state }, keyOf("\x1b"), ctx);
	assert.equal(cancelled.state.mode, "normal");
	assert.deepEqual(cancelled.effects, []);
	const empty = press({ ...state, draft: "   " }, keyOf("\r"), ctx);
	assert.deepEqual(empty.effects, []);
	assert.ok(empty.state.message.includes("empty"));
	// drafts are bounded
	let huge = press({ ...state, draft: "x".repeat(TUI_DRAFT_MAX_CHARS) }, "y", ctx).state;
	assert.equal(huge.draft.length, TUI_DRAFT_MAX_CHARS);
	huge = { ...huge };
});

test("comment input does not swallow ctrl-c (still quits)", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const state = { ...clampTuiState(initialTuiState(), ctx), mode: "comment" as const };
	assert.deepEqual(press(state, keyOf("\x03"), ctx).effects, [{ type: "quit" }]);
});

// ---------------------------------------------------------------------------
// Reducer: filter and project picker
// ---------------------------------------------------------------------------

test("/ filters live across columns and Enter/Esc commit or clear", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "/", ctx).state;
	assert.equal(state.mode, "filter");
	state = pressAll(state, ["b", "e", "t", "a"], ctx).state;
	assert.equal(effectiveFilter(state), "beta", "the draft filters live");
	assert.equal(filteredColumns(ctx.board, effectiveFilter(state))[1]?.items.length, 1);
	const committed = press(state, keyOf("\r"), ctx);
	assert.equal(committed.state.mode, "normal");
	assert.equal(committed.state.filter, "beta");
	assert.ok(committed.state.message.includes("filter: beta"));
	const cancelled = press(state, keyOf("\x1b"), ctx);
	assert.equal(cancelled.state.filter, "");
	assert.equal(cancelled.state.draft, "");
	assert.equal(cancelled.state.mode, "normal");
	const cleared = press({ ...state, draft: "" }, keyOf("\r"), ctx);
	assert.equal(cleared.state.filter, "");
	assert.ok(cleared.state.message.includes("cleared"));
});

test("Esc in normal mode clears an active filter before doing nothing", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const state = clampTuiState({ ...initialTuiState(), filter: "beta" }, ctx);
	const cleared = press(state, keyOf("\x1b"), ctx);
	assert.equal(cleared.state.filter, "");
	assert.deepEqual(cleared.effects, []);
});

test("p picks a project (or the global view) and emits a view effect", () => {
	const ctx = ctxFor(fiveColumnBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "p", ctx).state;
	assert.equal(state.mode, "project");
	assert.equal(state.projectCursor, 1, "cursor starts on the current project");
	state = press(state, "k", ctx).state;
	assert.equal(state.projectCursor, 0);
	const global = press(state, keyOf("\r"), ctx);
	assert.equal(global.state.mode, "normal");
	assert.deepEqual(global.effects, [{ type: "view", all: true }]);
	state = press({ ...state, projectCursor: 2 }, keyOf("\r"), ctx).state;
	assert.deepEqual(press({ ...state, mode: "project", projectCursor: 2 }, keyOf("\r"), ctx).effects, [
		{ type: "view", all: false, project: "other" },
	]);
	const cancelled = press({ ...state, mode: "project", projectCursor: 2 }, keyOf("\x1b"), ctx);
	assert.equal(cancelled.state.mode, "normal");
	assert.deepEqual(cancelled.effects, []);
});

test("the project picker clamps its cursor and starts on global in the global view", () => {
	const ctx = ctxFor({ ...fiveColumnBoard(), all: true, project: undefined });
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "p", ctx).state;
	assert.equal(state.projectCursor, 0);
	state = pressAll(state, ["k", "k"], ctx).state;
	assert.equal(state.projectCursor, 0);
	state = pressAll(state, ["j", "j", "j", "j"], ctx).state;
	assert.equal(state.projectCursor, 2, "clamped to the last entry");
});

// ---------------------------------------------------------------------------
// State clamping
// ---------------------------------------------------------------------------

test("clampTuiState keeps selection, focus and cursors inside the board", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const wild: TuiState = {
		...initialTuiState(),
		focusCol: 99,
		selected: [99, 9, 5],
		labelTarget: 42,
		projectCursor: 42,
		detailScroll: -5,
	};
	const clamped = clampTuiState(wild, ctx);
	assert.equal(clamped.focusCol, 4);
	assert.equal(clamped.selected[0], 0, "Alpha is the only card in Doing");
	assert.equal(clamped.selected[1], 1, "Todo has two cards");
	assert.equal(clamped.selected[2], 0, "empty column keeps 0");
	assert.equal(clampTuiState({ ...initialTuiState(), selected: [-3] }, ctx).selected[0], 0);
	assert.equal(clamped.labelTarget, 4);
	assert.equal(clamped.projectCursor, 2);
	assert.equal(clamped.detailScroll, 0);
});

test("clampTuiState re-clamps the selection when a filter shrinks the column", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const state: TuiState = { ...initialTuiState(), focusCol: 1, selected: [0, 1], filter: "gamma" };
	const clamped = clampTuiState(state, ctx);
	assert.equal(clamped.selected[1], 0, "only one card matches gamma");
});

test("selectedCard resolves the card Enter/a/u/c act on, null when the column is empty", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const state = clampTuiState({ ...initialTuiState(), focusCol: 1, selected: [0, 1] }, ctx);
	const selection = selectedCard(state, ctx);
	assert.equal(selection?.card.number, 3);
	assert.equal(selection?.column.id, "todo");
	assert.equal(selectedCard(clampTuiState({ ...initialTuiState(), focusCol: 2 }, ctx), ctx), null);
});

test("withDetail attaches and clears the detail payload", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const state = clampTuiState(initialTuiState(), ctx);
	const detail = detailFromItemView(itemViewFixture());
	const opened = withDetail(state, detail);
	assert.equal(opened.detail?.item.number, 7);
	assert.equal(withDetail({ ...opened, detailScroll: 4 }, null).detail, undefined);
	assert.equal(withDetail({ ...opened, detailScroll: 4 }, null).detailScroll, 0);
});

test("cardFromItemView / tuiBoardFromView map the query layer faithfully", () => {
	const view = boardViewLike();
	const board = tuiBoardFromView(view);
	assert.equal(board.project, "demo");
	assert.equal(board.broken, 1);
	const mapped = board.columns[0]?.items[0];
	assert.equal(mapped?.number, 7);
	assert.equal(mapped?.weight, 3);
	assert.equal(mapped?.links[0]?.type, "blocks");
	assert.deepEqual(mapped?.children, [8, 9]);
	assert.equal(cardFromItemView(itemViewFixture().item).rev, 3);
});

function boardViewLike() {
	const item = itemViewFixture().item;
	return {
		all: false,
		project: "demo",
		closedCount: 0,
		columns: [
			{
				id: "todo",
				name: "Todo",
				canonical: "todo",
				done: false,
				items: [item],
			},
		],
		broken: [{ file: "items/9.json", reason: "invalid" }],
	};
}

test("formatTimestamp renders a stable local timestamp", () => {
	const ts = new Date(2026, 0, 2, 9, 5).getTime();
	assert.equal(formatTimestamp(ts), "2026-01-02 09:05");
	assert.equal(formatTimestamp(0), "-");
	assert.equal(formatTimestamp(Number.NaN), "-");
});

// ---------------------------------------------------------------------------
// Painting
// ---------------------------------------------------------------------------

test("paintTuiFrame diffs rows and never uses ED2", () => {
	const frame = ["one", "two", "three"];
	const first = paintTuiFrame([], frame, 10);
	assert.ok(first.includes("\x1b[1;1Hone"));
	assert.ok(first.includes("\x1b[3;1Hthree"));
	assert.equal(first.includes("\x1b[2J"), false);
	assert.ok(first.includes("\x1b[4;1H\x1b[J"), "clears below the frame when the screen is taller");
	const same = paintTuiFrame(frame, frame, 10);
	assert.equal(same, "");
	const changed = paintTuiFrame(frame, ["one", "TWO", "three"], 10);
	assert.equal(changed.includes("one"), false);
	assert.ok(changed.includes("\x1b[2;1HTWO"));
});

test("paintTuiFrame does not clear below a frame that fills the screen", () => {
	const full = Array.from({ length: 24 }, (_v, index) => `row ${index + 1}`);
	const bytes = paintTuiFrame([], full, 24);
	assert.equal(bytes.includes("\x1b[25;1H"), false, "an out-of-range CUP would be clamped and wipe the last row");
	assert.equal(bytes.includes("\x1b[J"), false);
	assert.ok(bytes.includes("\x1b[24;1Hrow 24"));
});

// Helpers kept referenced so the test file typechecks under noUnusedLocals.
void ((state: TuiState) => state)(initialTuiState());

// ---------------------------------------------------------------------------
// close (x) / delete (X, confirm) / show closed (C)
// ---------------------------------------------------------------------------

test("x closes an open card and reopens a closed one, always with the card's rev", () => {
	const board = fiveColumnBoard();
	const ctx = ctxFor(board);
	const open = press(initialTuiState(), "x", ctx);
	assert.equal(open.state.mode, "normal");
	assert.deepEqual(open.effects, [
		{ type: "archive", project: "demo", number: 1, archived: true, expectedRev: 1 },
	]);
	assert.equal(open.state.message, "");

	// a closed card (shown via C) reopens instead
	const closedBoard: TuiBoard = {
		...board,
		columns: [
			column("doing", [card(1, "Closed task", { archived: true, rev: 4 })]),
			...board.columns.slice(1),
		],
	};
	const closed = press(initialTuiState(), "x", ctxFor(closedBoard));
	assert.deepEqual(closed.effects, [
		{ type: "archive", project: "demo", number: 1, archived: false, expectedRev: 4 },
	]);

	// no card selected → no effect
	const empty = press(initialTuiState(), "x", ctxFor({ ...board, columns: [column("doing", [])] }));
	assert.deepEqual(empty.effects, []);
});

test("C toggles the local Closed list and asks for a reload", () => {
	const ctx = ctxFor(fiveColumnBoard());
	const on = press(initialTuiState(), "C", ctx);
	assert.equal(on.state.showClosedList, true);
	assert.deepEqual(on.effects, [{ type: "reload" }]);
	const off = press(on.state, "C", ctx);
	assert.equal(off.state.showClosedList, false);
	assert.deepEqual(off.effects, [{ type: "reload" }]);
	// `c` stays the comment key
	const comment = press(initialTuiState(), "c", ctx);
	assert.equal(comment.state.mode, "comment");
	assert.equal(comment.state.showClosedList, false);
});

test("X asks for a delete confirmation; y deletes with force + rev, Esc/n cancels", () => {
	const board = fiveColumnBoard();
	const ctx = ctxFor(board);
	const asked = press(initialTuiState(), "X", ctx);
	assert.equal(asked.state.mode, "confirm");
	assert.deepEqual(asked.effects, []);
	assert.deepEqual(asked.state.confirm, {
		kind: "delete",
		project: "demo",
		number: 1,
		title: "Alpha task",
		archived: false,
		rev: 1,
	});

	const confirmed = press(asked.state, "y", ctx);
	assert.equal(confirmed.state.mode, "normal");
	assert.equal(confirmed.state.confirm, undefined);
	assert.deepEqual(confirmed.effects, [
		{ type: "delete", project: "demo", number: 1, force: true, expectedRev: 1 },
	]);
	// Y confirms too
	assert.equal(press(asked.state, "Y", ctx).effects[0]?.type, "delete");

	for (const cancel of ["\x1b", "n"]) {
		const cancelled = press(asked.state, cancel, ctx);
		assert.equal(cancelled.state.mode, "normal");
		assert.equal(cancelled.state.confirm, undefined);
		assert.equal(cancelled.state.message, "delete cancelled");
		assert.deepEqual(cancelled.effects, [], "a cancel writes nothing");
	}
	// any other key also cancels instead of deleting
	const other = press(asked.state, "j", ctx);
	assert.equal(other.state.mode, "normal");
	assert.deepEqual(other.effects, []);

	// a closed card is flagged as closed in the confirmation
	const closedBoard: TuiBoard = {
		...board,
		columns: [
			column("doing", [card(1, "Closed task", { archived: true, rev: 4 })]),
			...board.columns.slice(1),
		],
	};
	assert.equal(press(initialTuiState(), "X", ctxFor(closedBoard)).state.confirm?.archived, true);
});

test("hintFor names the confirm prompt, the closed hint and the new keys", () => {
	const state: TuiState = {
		...initialTuiState(),
		mode: "confirm",
		confirm: { kind: "delete", project: "demo", number: 3, title: "T", archived: false, rev: 2 },
	};
	const hint = hintFor(state, 120);
	assert.ok(hint.includes("delete #3"));
	assert.ok(hint.includes("not closed — delete anyway"));
	assert.ok(hint.includes("y confirm"));
	assert.ok(hint.includes("Esc cancel"));
	assert.equal(hintFor({ ...state, confirm: { ...state.confirm!, archived: true } }, 120).includes("not closed"), false);
	const normal = hintFor(initialTuiState(), 120);
	for (const token of ["x close", "X delete", "C closed", "q quit"]) {
		assert.ok(normal.includes(token), `hint mentions ${token}`);
	}
	const narrow = hintFor(initialTuiState(), 60);
	assert.ok(narrow.includes("x X C"));
	assert.ok(narrow.length <= 60);
});

test("closed cards are marked in the card meta, the detail overlay, the columns and the title bar", () => {
	const closed = card(1, "Closed task", { archived: true, comments: 1 });
	assert.deepEqual(cardMetaParts(closed, "agent:me"), ["closed", "● 1"]);
	assert.deepEqual(cardMetaParts(card(2, "Open task"), "agent:me"), []);
	assert.ok(cardTextLines(closed, { width: 40, cardLines: 2, selected: false, actorId: "agent:me" })[1]?.includes("closed"));

	const detail: TuiDetail = { item: closed, comments: [], events: [] };
	assert.ok(detailBodyLines(detail, 90).join("\n").includes("closed: yes (x reopens it)"));
	assert.equal(
		detailBodyLines({ item: card(2, "Open task"), comments: [], events: [] }, 90).join("\n").includes("closed:"),
		false,
	);

	// the board view carries closed counts, card archived and the filter preserves them
	const view: BoardView = {
		all: false,
		project: "demo",
		closedCount: 0,
		broken: [],
		columns: [
			{ id: "done", name: "Done", canonical: "done", done: false, items: [], closed: 2 },
			{ id: "todo", name: "Todo", canonical: "todo", done: false, items: [] },
		],
	};
	const board = tuiBoardFromView(view);
	assert.equal(board.columns[0]?.closed, 2);
	assert.equal("closed" in (board.columns[1] ?? {}), false);
	assert.equal(cardFromItemView({ ...itemViewFixture().item, archived: true }).archived, true);
	assert.equal(cardFromItemView(itemViewFixture().item).archived, undefined);
	assert.equal(filteredColumns(board, "anything")[0]?.closed, 2, "filtering keeps the closed count");

	const ctx = ctxFor(board, { width: 120, height: 30 });
	const title = titleBarText(initialTuiState(), ctx);
	assert.ok(title.includes("2 closed"), "title bar counts the hidden closed cards");
	assert.ok(titleBarText({ ...initialTuiState(), showClosedList: true }, ctx).includes("showing closed list"));
	assert.equal(titleBarText(initialTuiState(), ctxFor(fiveColumnBoard())).includes("closed"), false);

	const frame = renderFrame(clampTuiState(initialTuiState(), ctx), ctx).map(plain);
	assert.ok(frame[1]?.includes("○ Done · 0 +2 closed"), `header carries the closed chip: ${frame[1]}`);
	assert.equal(renderFrame(clampTuiState(initialTuiState(), ctxFor(fiveColumnBoard())), ctxFor(fiveColumnBoard()))[1]?.includes("closed"), false);

	// the plain-text board marks closed cards and counts the hidden ones
	const textBoard = renderBoardText({
		all: false,
		project: "demo",
		broken: 0,
		columns: [
			{ ...column("done", [card(1, "Kept", { archived: true })], true) },
			{ ...column("todo", []), closed: 3 },
		],
	});
	assert.ok(textBoard.includes("demo#1  Kept  (closed)"));
	assert.ok(textBoard.includes("… 3 closed"));
});

test("helpLines document x, X and C, fit 80x24 and name the lists", () => {
	const help = helpLines().join("\n");
	assert.ok(help.includes("close or reopen"));
	assert.ok(help.includes("y confirms"));
	assert.ok(help.includes("show the closed list"));
	assert.ok(help.includes("plain label"), "a board list is a plain label");
	assert.ok(help.includes("separate from the labels"), "closing is separate from the labels");
	// the Closed list is the 6th, so the jump keys go past 5
	assert.ok(help.includes("1..9"), "help names the 1..9 jump keys");
	assert.ok(help.includes("press 6"), "help says how to reach the Closed list");
	for (const line of helpLines()) {
		assert.ok(displayWidth(line) <= 80, `help line fits 80 cells: ${JSON.stringify(line)}`);
	}
	// the `?` overlay reserves a header and a footer row: 24 - 2 body rows
	assert.ok(helpLines().length <= 22, `help is ${helpLines().length} lines, 22 fit 80x24`);
});

// ---------------------------------------------------------------------------
// Board lists (Open / label lists / Closed) — phase 2
// ---------------------------------------------------------------------------

/** A realistic board view: Open + the four state lists, optionally Closed. */
function listBoard(opts: { closed?: boolean } = {}): TuiBoard {
	const doing = card(1, "Alpha task", { labels: ["ui", "state::doing"] });
	const todo = card(2, "Beta task", { labels: ["state::todo"] });
	const closed = card(3, "Gamma task", { labels: ["state::done"], archived: true });
	return {
		all: false,
		project: "demo",
		broken: 0,
		columns: [
			column("open", opts.closed ? [doing, todo] : [doing, todo], false, { kind: "open", label: undefined, name: "Open" }),
			column("state-doing", [doing], false, { label: "state::doing", name: "Doing" }),
			column("state-todo", [todo], false, { label: "state::todo", name: "Todo" }),
			...(opts.closed
				? [column("closed", [closed], true, { kind: "closed", label: undefined, name: "Closed" })]
				: []),
		],
	};
}

test("labelListFor computes the whole label list: add the target, drop the source's (scoped labels swap their scope)", () => {
	// same scope: the target label replaces the source one
	assert.deepEqual(labelListFor(["ui", "state::doing"], "state::todo", "state::doing"), ["ui", "state::todo"]);
	// another scope: the source label is taken off, the target added
	assert.deepEqual(labelListFor(["ui", "state::doing"], "priority::high", "state::doing"), ["ui", "priority::high"]);
	// a plain (unscoped) label is dropped by name, and a plain target is just added
	assert.deepEqual(labelListFor(["yauth", "ui"], "state::todo", "yauth"), ["ui", "state::todo"]);
	assert.deepEqual(labelListFor(["ui"], "yauth", "ui"), ["yauth"]);
	// no source column (Open / Closed), or the same label twice: nothing to drop
	assert.deepEqual(labelListFor(["ui"], "state::todo", undefined), ["ui", "state::todo"]);
	assert.deepEqual(labelListFor(["ui", "state::todo"], "state::todo", "state::todo"), ["ui", "state::todo"]);
	// capitalised input is stored canonical (scoped labels)
	assert.deepEqual(labelListFor([], "state::Doing", undefined), ["state::doing"]);
});

test("columnLabelPlan maps a list to the label list / close-reopen a label writes", () => {
	const doing = column("state-doing", [], false, { label: "state::doing", name: "Doing" });
	const todo = column("state-todo", [], false, { label: "state::todo", name: "Todo" });
	const priority = column("priority-high", [], false, { label: "priority::high", name: "High" });
	const open = column("open", [], false, { kind: "open", label: undefined, name: "Open" });
	const closed = column("closed", [], true, { kind: "closed", label: undefined, name: "Closed" });
	const unknown = { id: "unknown", kind: "label" as const, name: "Unknown", canonical: "unknown", done: false, items: [] };
	const openCard = card(1, "Alpha", { labels: ["ui", "state::doing"] });

	// a label column adds its label and takes the source column's label off
	assert.deepEqual(columnLabelPlan(openCard, doing, todo), { labels: ["ui", "state::todo"] });
	// another scope: the source label is dropped, the target one added
	assert.deepEqual(columnLabelPlan(openCard, doing, priority), { labels: ["ui", "priority::high"] });
	// no label source (Open / Closed): only the target label is added
	assert.deepEqual(columnLabelPlan(card(3, "Gamma", { labels: ["ui"] }), open, todo), {
		labels: ["ui", "state::todo"],
	});
	// Open / Closed only ever close or reopen
	assert.deepEqual(columnLabelPlan(openCard, doing, open), { archived: false });
	assert.deepEqual(columnLabelPlan(openCard, open, closed), { archived: true });
	assert.equal(columnLabelPlan(openCard, doing, unknown), undefined, "the unknown bucket is not a list");
	assert.equal(columnLabelPlan(openCard, doing, undefined), undefined, "there is no column there");
	// a closed card joining a label list reopens (one generic rule, no label name)
	const closedCard = card(2, "Beta", { labels: ["ui", "state::done"], archived: true });
	assert.deepEqual(columnLabelPlan(closedCard, closed, todo), {
		labels: ["ui", "state::todo"],
		archived: false,
	});
});

test("labelling onto a label list emits one label update; onto Closed/Open it emits an archive", () => {
	// focus Open: #1 is selected there
	const ctx = ctxFor(listBoard());
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "m", ctx).state;
	state = press(state, "3", ctx).state; // Todo
	const toState = press(state, "\r", ctx);
	assert.deepEqual(toState.effects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "state::todo"],
			expectedRev: 1,
		},
	]);
	// moving onto the column of a label the card already carries is a no-op message
	const already = press(press(state, "2", ctx).state, "\r", ctx);
	assert.deepEqual(already.effects, [], "a card already carrying the column's label is a no-op");
	assert.ok(already.state.message.includes("already in Doing"), already.state.message);

	// Closed is not on the board: the global/board toggle is what shows it, but a
	// board that renders it closes the card with an archive (labels untouched)
	const closedBoard = listBoard({ closed: true });
	const closedCtx = ctxFor(closedBoard);
	let closedState = clampTuiState(initialTuiState(), closedCtx);
	closedState = press(closedState, "4", closedCtx).state; // focus Closed (index 3)
	closedState = press(closedState, "g", closedCtx).state; // #3 (already closed)
	// H steps left onto Todo (index 2): the card joins the label list and reopens
	assert.deepEqual(press(closedState, "H", closedCtx).effects, [
		{
			type: "update",
			project: "demo",
			number: 3,
			labels: ["state::todo"],
			archived: false,
			expectedRev: 1,
		},
	], "a closed card joining a label list reopens (any label, no name check)");
	// and from the Open column: closing lands it in the Closed list
	let openState = clampTuiState(initialTuiState(), closedCtx);
	openState = press(openState, "m", closedCtx).state;
	openState = press(openState, "4", closedCtx).state; // Closed
	assert.deepEqual(press(openState, "\r", closedCtx).effects, [
		{ type: "archive", project: "demo", number: 1, archived: true, expectedRev: 1 },
	]);
	// a closed card put on Open reopens (archive archived:false)
	let reopen = clampTuiState(initialTuiState(), closedCtx);
	reopen = press(reopen, "4", closedCtx).state; // focus Closed
	reopen = press(reopen, "g", closedCtx).state; // #3, archived
	assert.deepEqual(press(reopen, "m", closedCtx).state.labelTarget, 3);
	const openTarget = press(press(reopen, "m", closedCtx).state, "1", closedCtx).state;
	assert.deepEqual(press(openTarget, "\r", closedCtx).effects, [
		{ type: "archive", project: "demo", number: 3, archived: false, expectedRev: 1 },
	]);
	// another scope's label list adds its label (the Open source has none to drop)
	const labelled = ctxFor({
		...listBoard(),
		columns: [
			...listBoard().columns,
			column("priority-high", [], false, { label: "priority::high", name: "High" }),
		],
	});
	let labelState = press(clampTuiState(initialTuiState(), labelled), "m", labelled).state;
	labelState = press(labelState, "4", labelled).state; // High
	assert.deepEqual(press(labelState, "\r", labelled).effects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "state::doing", "priority::high"],
			expectedRev: 1,
		},
	]);
});

test("already-in messages cover Open and Closed, not just states", () => {
	const ctx = ctxFor(listBoard({ closed: true }));
	// #1 is in Open already: moving it onto Open does nothing
	let state = clampTuiState(initialTuiState(), ctx);
	state = press(state, "m", ctx).state;
	const sameOpen = press(state, "\r", ctx);
	assert.deepEqual(sameOpen.effects, []);
	assert.ok(sameOpen.state.message.includes("already in Open"), sameOpen.state.message);
	// #3 is closed: Open is not where it is, Closed is
	let closedState = clampTuiState(initialTuiState(), ctx);
	closedState = press(closedState, "4", ctx).state;
	closedState = press(closedState, "g", ctx).state;
	const onClosed = press(closedState, "m", ctx).state;
	const sameClosed = press(press(onClosed, "4", ctx).state, "\r", ctx);
	assert.deepEqual(sameClosed.effects, []);
	assert.ok(sameClosed.state.message.includes("already in Closed"), sameClosed.state.message);
});

test("tuiBoardFromView keeps the list kind and label; C shows the Closed column", () => {
	const view: BoardView = {
		all: false,
		project: "demo",
		closedCount: 0,
		broken: [],
		listOptions: { showOpenList: true, showClosedList: true },
		columns: [
			{ id: "open", kind: "open", name: "Open", canonical: "open", done: false, items: [itemViewFixture().item] },
			{
				id: "state-todo",
				kind: "label",
				name: "Todo",
				label: "state::todo",
				canonical: "todo",
				done: false,
				items: [],
			},
			{ id: "closed", kind: "closed", name: "Closed", canonical: "closed", done: true, items: [] },
		],
	};
	const board = tuiBoardFromView(view);
	assert.deepEqual(
		board.columns.map((entry) => [entry.id, entry.kind, entry.label ?? null, entry.name, entry.done]),
		[
			["open", "open", null, "Open", false],
			["state-todo", "label", "state::todo", "Todo", false],
			["closed", "closed", null, "Closed", true],
		],
	);
	const ctx = ctxFor(board, { width: 120, height: 30 });
	const text = expectFrame(clampTuiState(initialTuiState(), ctx), ctx).map(plain);
	assert.ok(text[1]?.includes("Open · 1"), text[1]);
	assert.ok(text[1]?.includes("Todo · 0"), text[1]);
	assert.ok(text[1]?.includes("✓ Closed · 0"), text[1]);
	// the Closed list is the only `done` list: ✓ glyph and the dimmed header
	const colored = renderFrame(clampTuiState(initialTuiState(), ctx), { ...ctx, color: true });
	assert.ok((colored[1] ?? "").includes("\x1b[2m ✓ Closed"), "the Closed header is dimmed as a whole");
	// the column's label is not repeated as a card chip (hideLabel), the other labels are
	let openState = clampTuiState(initialTuiState(), ctx);
	const filtered = filteredColumns(ctx.board, "");
	const meta = cardMetaParts({ ...card(1, "x", { labels: ["ui", "state::doing"] }) }, "agent:me");
	assert.deepEqual(meta, ["#ui+1"], "with no column to hide, every label is shown");
	assert.deepEqual(
		cardMetaParts({ ...card(1, "x", { labels: ["ui", "state::doing"] }) }, "agent:me", {
			hideLabel: "state::doing",
		}),
		["#ui"],
		"the label the column is grouped by is hidden from the meta chip",
	);
	assert.equal(filtered[0]?.kind, "open");
	// the Closed column header is the done one, Open is not
	assert.equal(board.columns[0]?.done, false);
	assert.equal(board.columns[2]?.done, true);
	openState = { ...openState, showClosedList: true };
	assert.ok(titleBarText(openState, ctx).includes("showing closed list"));
});

test("renderBoardText counts a card once across Open and its label lists", () => {
	const text = renderBoardText(listBoard({ closed: true }));
	// 3 cards, not 6 rows: #1 is in Open and Doing, #3 in Closed
	assert.ok(text.startsWith("kanban demo: 3 items (open 2, state-doing 1, state-todo 1, closed 1)"), text);
	assert.ok(text.includes("Open (2):"));
	assert.ok(text.includes("Doing (1):"));
	assert.ok(text.includes("Closed (1):"));
	assert.ok(text.includes("demo#3  Gamma task  #state::done  (closed)"));
	// the state label stays visible in the plain text (labels are the source of truth)
	assert.ok(text.includes("demo#1  Alpha task  #ui #state::doing"));
});
