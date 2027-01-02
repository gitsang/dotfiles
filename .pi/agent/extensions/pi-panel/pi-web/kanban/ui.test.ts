import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
	type KanbanEvent,
	ORDER_STEP as MODEL_ORDER_STEP,
	canonicalScopedLabel as modelCanonicalScopedLabel,
	defaultBoardConfig,
	defaultColumns,
	itemInList as modelItemInList,
	labelMatches as modelLabelMatches,
	labelName as modelLabelName,
	labelScope as modelLabelScope,
	listForId as modelListForId,
	listIdForLabel as modelListIdForLabel,
	listMoveLabels as modelListMoveLabels,
	listName as modelListName,
	normalizeBoardConfig as modelNormalizeBoardConfig,
	slugifyProjectId as modelSlugifyProjectId,
	withScopedLabel as modelWithScopedLabel,
	withoutScopedLabel as modelWithoutScopedLabel,
} from "../../kanban/model.ts";
import {
	BOARD_BREAKPOINTS,
	CLOSED_LIST,
	COLUMN_TONES,
	COLUMN_WIDTH_PX,
	COLLAPSED_STORAGE_PREFIX,
	DEFAULT_BOARD_LISTS,
	DEFAULT_COLUMNS,
	DEFAULT_LIST_OPTIONS,
	EMPTY_FILTERS,
	LABEL_TONES,
	MOBILE_LAYOUT_BREAKPOINT_PX,
	OPEN_LIST,
	ORDER_STEP,
	KANBAN_PANEL_ID,
	POLL_QUERY_MAX_CHARS,
	PROJECT_ID_PATTERN,
	activeFilterCount,
	addLabelList,
	boardListPatch,
	canonicalScopedLabel,
	avatarInitial,
	boardGapPx,
	boardItemCount,
	childProgress,
	closedCountOf,
	closedNoticeOf,
	collapsedKey,
	columnDropIndex,
	columnIndexFromScroll,
	columnPositionLabel,
	columnScrollLeft,
	dropLineIndex,
	columnTone,
	columnWidthCss,
	columnWidthPx,
	compareOrder,
	currentListId,
	drawerRailOpen,
	dropLabels,
	drawerWidthCss,
	dueLabel,
	dueState,
	emptyStateOf,
	eventSummary,
	findItemInBoard,
	formatAgo,
	formDirty,
	formFromItem,
	hasActiveFilters,
	hash32,
	insertionOrder,
	isMobileLayout,
	isScopedLabel,
	isoDateTime,
	isoDay,
	itemInList,
	labelListsOf,
	labelMatches,
	labelName,
	labelScope,
	labelTargets,
	labelTone,
	listForId,
	listIdForLabel,
	listMoveLabels,
	listName,
	listOptionsOf,
	listTone,
	mergeActivity,
	moveLabelList,
	normalizeQuery,
	parseMarkdown,
	parseMarkdownInline,
	patchFromForm,
	planDrop,
	projectBoardLists,
	projectColumns,
	projectFormDirty,
	projectFormFromProject,
	projectIdPreview,
	projectPatchFromForm,
	removeLabelList,
	safeUrl,
	shortActor,
	sortByOrder,
	toggleScopedValue,
	toggleValue,
	validateForm,
	validateProjectForm,
	visibleLists,
	withScopedLabel,
	withoutScopedLabel,
	type BoardFilters,
	type BoardList,
	type BoardPayload,
	type BoardView,
	type ItemFormValues,
	type KanbanItemView,
	type LabelTarget,
	type KanbanProject,
	type MdBlock,
	type ProjectFormValues,
} from "./ui.ts";
import * as uiModule from "./ui.ts";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function item(overrides: Partial<KanbanItemView> = {}): KanbanItemView {
	return {
		id: "alpha#1",
		number: 1,
		project: "alpha",
		title: "Title",
		description: "",
		order: ORDER_STEP,
		assignees: [],
		labels: [],
		links: [],
		comments: 0,
		children: [],
		createdBy: { id: "human:tester", kind: "human", name: "tester" },
		createdAt: 1,
		updatedBy: { id: "human:tester", kind: "human", name: "tester" },
		updatedAt: 1,
		closedAt: null,
		rev: 1,
		...overrides,
	};
}

function form(overrides: Partial<ItemFormValues> = {}): ItemFormValues {
	return {
		title: "Title",
		description: "",
		weight: "",
		startDate: "",
		dueDate: "",
		assignees: [],
		labels: [],
		parent: "",
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Shared constants stay in sync with kanban/model.ts
// ---------------------------------------------------------------------------

/**
 * The four label lists the v3 seed used to ship. A new board carries none of
 * them (`DEFAULT_BOARD_LISTS` is empty), so every test that renders label lists
 * declares them here — and mirrors them against the kernel's own config.
 */
const STATE_LABELS = ["state::doing", "state::todo", "state::idea", "state::done"];
const STATE_BOARD_LISTS: readonly BoardList[] = STATE_LABELS.map((label) => ({
	id: listIdForLabel(label),
	kind: "label" as const,
	label,
	name: listName({ kind: "label", label }),
}));
/** The kernel's board config for `STATE_BOARD_LISTS`, the mirror target. */
function stateBoardConfig() {
	return modelNormalizeBoardConfig({ lists: STATE_LABELS });
}

test("ORDER_STEP and DEFAULT_COLUMNS mirror kanban/model.ts", () => {
	assert.equal(ORDER_STEP, MODEL_ORDER_STEP);
	assert.deepEqual(DEFAULT_COLUMNS, defaultColumns());
});

test("the default board lists are empty, like kanban/model.ts (no seeded label list)", () => {
	// a new board starts with Open/Closed only: `defaultBoardConfig()` carries no list
	assert.deepEqual(DEFAULT_BOARD_LISTS, []);
	assert.deepEqual(DEFAULT_BOARD_LISTS, defaultBoardConfig().lists);
	assert.deepEqual(stateBoardConfig().lists.map((list) => list.label), [...STATE_LABELS]);
	assert.deepEqual(DEFAULT_LIST_OPTIONS, { showOpenList: true, showClosedList: false });
	assert.deepEqual(OPEN_LIST, { id: "open", kind: "open", name: "Open" });
	assert.deepEqual(CLOSED_LIST, { id: "closed", kind: "closed", name: "Closed" });
});

test("scoped label helpers mirror kanban/model.ts", () => {
	// lowercase, mixed case and the odd spellings a hand-edited store can hold
	const samples = [
		"state::doing",
		"state::todo",
		"state::planning",
		"state::Doing",
		"State::Doing",
		"STATE::DONE",
		"STATE::TODO",
		"state::TODO",
		"priority::high",
		"priority::High",
		"Priority::HIGH",
		"BUG",
		"web",
		"",
		"::",
		"state::",
	];
	for (const label of samples) {
		assert.equal(labelScope(label), modelLabelScope(label), `scope of ${label}`);
		assert.equal(labelName(label), modelLabelName(label), `name of ${label}`);
		assert.equal(isScopedLabel(label), modelLabelScope(label) !== undefined, `scoped of ${label}`);
	}
	for (const raw of [
		"doing",
		"DOING",
		"state::doing",
		"state::Doing",
		"State::Doing",
		"STATE::DONE",
		"STATE::TODO",
		"PLANNING",
		"  state::idea  ",
		"priority::high",
		"priority::High",
		"",
		"  ",
	]) {
		assert.equal(canonicalScopedLabel(raw), modelCanonicalScopedLabel(raw), `canonical ${raw}`);
	}
	// a `state::*` label is canonicalised to lowercase, another scope too
	assert.equal(canonicalScopedLabel("state::Doing"), "state::doing");
	assert.equal(canonicalScopedLabel("State::Doing"), "state::doing");
	assert.equal(canonicalScopedLabel("STATE::TODO"), "state::todo");
	assert.equal(canonicalScopedLabel("priority::High"), "priority::high");
	assert.equal(canonicalScopedLabel("  Priority::HIGH  "), "priority::high");
	assert.equal(canonicalScopedLabel("web"), "web");
	// there is no state-forcing helper any more: `state::*` is a scope like any other
	for (const gone of ["stateLabel", "isStateLabel", "STATE_SCOPE", "DEFAULT_STATE", "DEFAULT_STATE_LABELS"]) {
		assert.equal(gone in uiModule, false, `ui.ts must not export ${gone}`);
	}
	// same-scope exclusivity (case-insensitive scope) and idempotence
	const bases = [
		[],
		["web"],
		["state::todo", "web"],
		["State::Doing", "web"],
		["STATE::TODO", "priority::low"],
		["state::todo", "priority::Low"],
		["priority::low", "priority::HIGH"],
		["state::done"],
		["state::planning", "web"],
		["bug", "State::IDEA"],
	];
	const nexts = [
		"state::doing",
		"state::Doing",
		"STATE::TODO",
		"STATE::DONE",
		"state::planning",
		"priority::high",
		"priority::High",
		"bug",
		"",
		"State::Idea",
	];
	for (const base of bases) {
		for (const next of nexts) {
			assert.deepEqual(
				withScopedLabel(base, next),
				modelWithScopedLabel(base, next),
				`${JSON.stringify(base)} + ${next}`,
			);
		}
	}
	assert.deepEqual(withScopedLabel(["state::todo", "web"], "state::doing"), ["state::doing", "web"]);
	// a mixed-case scope in the list is the SAME scope, and every scoped label is
	// stored in its canonical lowercase form (`Priority::HIGH` → `priority::high`)
	assert.deepEqual(withScopedLabel(["State::Doing", "web"], "state::doing"), ["state::doing", "web"]);
	assert.deepEqual(withScopedLabel(["state::todo"], "STATE::TODO"), ["state::todo"]);
	assert.deepEqual(withScopedLabel(["state::todo", "web"], "State::Idea"), ["state::idea", "web"]);
	assert.deepEqual(withScopedLabel(["priority::Low", "web"], "priority::HIGH"), ["priority::high", "web"]);
	// removing a scope is case-insensitive too
	assert.deepEqual(
		withoutScopedLabel(["State::Doing", "web", "priority::low"], "STATE"),
		modelWithoutScopedLabel(["State::Doing", "web", "priority::low"], "STATE"),
	);
	assert.deepEqual(withoutScopedLabel(["state::todo", "web", "priority::low"], "state"), ["web", "priority::low"]);
	assert.deepEqual(withoutScopedLabel(["web"], ""), ["web"]);
	// `labelMatches` is the ONE label matcher: full name or short name, any case
	const matchSamples: Array<[string[], string]> = [
		[["state::doing", "web"], "state::doing"],
		[["state::doing", "web"], "doing"],
		[["state::Doing"], "doing"],
		[["priority::High"], "HIGH"],
		[["priority::High"], "priority::high"],
		[["web"], "bug"],
		[["web"], ""],
		[[], "web"],
	];
	for (const [labels, wanted] of matchSamples) {
		assert.equal(
			labelMatches(labels, wanted),
			modelLabelMatches(labels, wanted),
			`labelMatches(${JSON.stringify(labels)}, ${wanted})`,
		);
	}
	assert.equal(labelMatches(["state::doing"], "doing"), true);
	assert.equal(labelMatches(["state::doing"], "todo"), false);

	// the list id of a label is a slug (`state::doing` → `state-doing`), de-duped
	for (const label of ["state::doing", "priority::high", "BUG", "", "  ", "open", "closed", "a".repeat(60)]) {
		assert.equal(listIdForLabel(label), modelListIdForLabel(label), `listIdForLabel(${label})`);
	}
	assert.equal(listIdForLabel("priority::high"), "priority-high");
	assert.equal(listIdForLabel("state::idea"), "state-idea");
	assert.equal(listIdForLabel("open"), "open-2", "open/closed are reserved list ids");
	assert.equal(listIdForLabel("priority::high", ["priority-high"]), "priority-high-2");
});

test("listName / visibleLists / listForId mirror the kernel list model", () => {
	for (const list of [...STATE_BOARD_LISTS, OPEN_LIST, CLOSED_LIST, { id: "priority-high", kind: "label" as const, label: "priority::high", name: "High" }]) {
		assert.equal(listName(list), modelListName(list as any), `name of ${list.id}`);
	}
	assert.equal(listName({ kind: "open" }), "Open");
	assert.equal(listName({ kind: "closed" }), "Closed");
	assert.equal(listName({ kind: "label", label: "priority::high" }), "High");

	const config = { lists: [...STATE_BOARD_LISTS], showOpenList: true, showClosedList: false };
	assert.deepEqual(
		visibleLists(config).map((list) => list.id),
		["open", "state-doing", "state-todo", "state-idea", "state-done"],
	);
	assert.deepEqual(
		visibleLists(config, { showClosedList: true }).map((list) => list.id),
		["open", "state-doing", "state-todo", "state-idea", "state-done", "closed"],
	);
	assert.deepEqual(
		visibleLists({ ...config, showOpenList: false }).map((list) => list.id),
		["state-doing", "state-todo", "state-idea", "state-done"],
	);

	for (const wanted of ["state-doing", "state::doing", "doing", "planning", "open", "closed", "state-done", "nope", ""]) {
		const mine = listForId(STATE_BOARD_LISTS, wanted);
		const theirs = modelListForId(stateBoardConfig(), wanted);
		assert.equal(mine?.id, theirs?.id, `listForId(${wanted})`);
	}
	assert.equal(listForId(STATE_BOARD_LISTS, "open")?.kind, "open");
	assert.equal(listForId(STATE_BOARD_LISTS, "closed")?.kind, "closed");
	// there is no state alias any more: `planning` names no list
	assert.equal(listForId(STATE_BOARD_LISTS, "planning"), undefined);
	assert.equal(listForId(STATE_BOARD_LISTS, "nope"), undefined);
	assert.equal(listForId([], "state-todo"), undefined);
	// a label list resolves by id, full label and short name (any case)
	assert.equal(listForId(STATE_BOARD_LISTS, "state-todo")?.id, "state-todo");
	assert.equal(listForId(STATE_BOARD_LISTS, "todo")?.id, "state-todo");
	assert.equal(listForId(STATE_BOARD_LISTS, "Todo")?.id, "state-todo");
});

test("itemInList / listMoveLabels mirror the kernel and follow GitLab list semantics", () => {
	const samples = [
		{ labels: ["state::todo"], archived: false },
		{ labels: ["state::done", "web"], archived: true },
		{ labels: [], archived: false },
		{ labels: ["priority::high"], archived: false },
		{ labels: ["State::Todo"], archived: false },
	];
	const lists = [
		...STATE_BOARD_LISTS,
		{ id: "priority-high", kind: "label" as const, label: "priority::high", name: "High" },
		OPEN_LIST,
		CLOSED_LIST,
	];
	for (const sample of samples) {
		for (const list of lists) {
			assert.equal(
				itemInList(sample, list),
				modelItemInList(sample as any, list as any),
				`${JSON.stringify(sample)} in ${list.id}`,
			);
		}
	}
	// Open = not archived, Closed = archived, a label list = carries it (no derived
	// state any more: a label-less item sits in Open only)
	const open = { labels: ["state::todo"] };
	assert.equal(itemInList(open, OPEN_LIST), true);
	assert.equal(itemInList(open, CLOSED_LIST), false);
	assert.equal(itemInList(open, { kind: "label", label: "state::todo" }), true);
	assert.equal(itemInList(open, { kind: "label", label: "state::doing" }), false);
	assert.equal(itemInList({ labels: [] }, { kind: "label", label: "state::idea" }), false);
	// labels compare case-insensitively, so a hand-written `State::Todo` still counts
	assert.equal(itemInList({ labels: ["State::Todo"] }, { kind: "label", label: "state::todo" }), true);
	assert.equal(itemInList({ labels: ["web"] }, { kind: "label", label: "" }), false);
	assert.equal(itemInList({ ...open, archived: true }, OPEN_LIST), false);
	assert.equal(itemInList({ ...open, archived: true }, CLOSED_LIST), true);

	// the labels a label list applies (add only, same-scope exclusivity)
	assert.deepEqual(listMoveLabels(["state::todo", "web"], { kind: "label", label: "state::doing" }), ["state::doing", "web"]);
	assert.deepEqual(listMoveLabels(["state::todo"], { kind: "label", label: "priority::high" }), ["state::todo", "priority::high"]);
	assert.deepEqual(listMoveLabels(["state::todo"], OPEN_LIST), ["state::todo"]);
	assert.deepEqual(listMoveLabels(["state::todo"], CLOSED_LIST), ["state::todo"]);
	for (const base of [[], ["state::todo"], ["state::todo", "web"]]) {
		for (const list of lists) {
			assert.deepEqual(
				listMoveLabels(base, list),
				modelListMoveLabels(base, list as any),
				`${JSON.stringify(base)} → ${list.id}`,
			);
		}
	}
});

test("dropLabels: a drop onto a label list adds its label and drops the one the card came from", () => {
	const todo = { kind: "label" as const, label: "state::todo" };
	const doing = { kind: "label" as const, label: "state::doing" };
	const yauth = { kind: "label" as const, label: "yauth" };
	const ui = { kind: "label" as const, label: "ui" };
	// same scope: the source label is dropped and the target's scope value replaces it
	assert.deepEqual(dropLabels(["state::todo", "web"], doing, todo), ["web", "state::doing"]);
	// a plain label column is the same kind of list: `yauth` → `ui` drops `yauth`, adds `ui`
	assert.deepEqual(dropLabels(["yauth", "web"], ui, yauth), ["web", "ui"]);
	// cross-scope / cross-kind drops drop the source label too (`state::todo` → `yauth`)
	assert.deepEqual(dropLabels(["state::todo", "web"], yauth, todo), ["web", "yauth"]);
	assert.deepEqual(dropLabels(["yauth"], doing, yauth), ["state::doing"]);
	// Open/Closed name no label: nothing is dropped, nothing is added
	assert.deepEqual(dropLabels(["state::todo", "web"], OPEN_LIST, todo), ["state::todo", "web"]);
	assert.deepEqual(dropLabels(["state::todo", "web"], CLOSED_LIST, todo), ["state::todo", "web"]);
	// dragging out of Open/Closed has no source label either (only the target adds)
	assert.deepEqual(dropLabels(["state::todo"], doing, OPEN_LIST), ["state::doing"]);
	assert.deepEqual(dropLabels(["web"], doing, null), ["web", "state::doing"]);
	// the same list: the label stays (a reorder inside one column changes no label)
	assert.deepEqual(dropLabels(["state::todo", "web"], todo, todo), ["state::todo", "web"]);
	assert.deepEqual(dropLabels(["yauth"], yauth, yauth), ["yauth"]);
	// a hand-written source spelling still drops (`State::Todo` is `state::todo`)
	assert.deepEqual(dropLabels(["State::Todo", "web"], doing, todo), ["web", "state::doing"]);
	// a label list that names no label adds and drops nothing
	assert.deepEqual(dropLabels(["state::todo"], { kind: "label", label: "" }, todo), ["state::todo"]);
});

test("listTone gives every list its board dot: open blue, closed dim, every label list hashes like a label", () => {
	assert.equal(listTone(OPEN_LIST), "blue");
	assert.equal(listTone(CLOSED_LIST), "dim");
	// a label list has no state colour any more: `state::todo` hashes like `yauth`
	for (const label of [...STATE_LABELS, "yauth", "ui", "priority::high"]) {
		assert.equal(listTone({ kind: "label", label }), labelTone(label), `list tone of ${label}`);
		assert.ok(LABEL_TONES.includes(listTone({ kind: "label", label })));
	}
	// …so a state list and a plain label list are coloured by the very same rule
	assert.equal(listTone({ kind: "label", label: "state::todo" }), labelTone("state::todo"));
	assert.equal(listTone({ kind: "label", label: "yauth" }), labelTone("yauth"));
	// a legacy column shape still resolves through columnTone
	assert.equal(listTone({ id: "doing", canonical: "doing" }), "amber");
	assert.equal(listTone({ id: "unknown" }), "red");
});

test("projectBoardLists reads the board lists of a project payload", () => {
	const withBoard = project({ id: "alpha", name: "Alpha" });
	assert.deepEqual(projectBoardLists(withBoard).map((list) => list.id), [
		"state-doing",
		"state-todo",
		"state-idea",
		"state-done",
	]);
	assert.deepEqual(projectBoardLists(null), []);
	assert.deepEqual(projectBoardLists({ ...withBoard, board: undefined }), []);
	assert.deepEqual(projectBoardLists({ ...withBoard, board: { lists: [], showOpenList: true, showClosedList: false } }), []);
});

test("listOptionsOf reads the payload mirror and falls back to the defaults", () => {
	assert.deepEqual(listOptionsOf(null), DEFAULT_LIST_OPTIONS);
	assert.deepEqual(listOptionsOf({}), DEFAULT_LIST_OPTIONS);
	assert.deepEqual(listOptionsOf({ listOptions: { showOpenList: false, showClosedList: true } }), {
		showOpenList: false,
		showClosedList: true,
	});
	// board.listOptions wins over the top-level mirror
	assert.deepEqual(
		listOptionsOf({
			board: { listOptions: { showOpenList: true, showClosedList: true } },
			listOptions: { showOpenList: false, showClosedList: false },
		}),
		{ showOpenList: true, showClosedList: true },
	);
});

test("panel id is the plugin name (the main view and its launcher must agree)", () => {
	assert.equal(KANBAN_PANEL_ID, "pi-panel.kanban");
});

// ---------------------------------------------------------------------------
// Order math
// ---------------------------------------------------------------------------

test("compareOrder sorts by order, item number breaking ties", () => {
	const items = [
		{ number: 3, order: 2 },
		{ number: 1, order: 2 },
		{ number: 2, order: 1 },
	];
	assert.deepEqual(sortByOrder(items).map((entry) => entry.number), [2, 1, 3]);
	assert.equal(compareOrder({ number: 1, order: 1 }, { number: 9, order: 2 }), -1);
});

test("insertionOrder: empty column, head, middle, tail", () => {
	assert.equal(insertionOrder([], 0), ORDER_STEP);
	assert.equal(insertionOrder([], 5), ORDER_STEP);
	const column = [{ order: 2 * ORDER_STEP }, { order: 3 * ORDER_STEP }];
	assert.equal(insertionOrder(column, 0), ORDER_STEP);
	assert.equal(insertionOrder(column, 1), 2.5 * ORDER_STEP);
	assert.equal(insertionOrder(column, 2), 4 * ORDER_STEP);
	// out-of-range / non-finite indexes clamp instead of producing NaN
	assert.equal(insertionOrder(column, -3), ORDER_STEP);
	assert.equal(insertionOrder(column, 99), 4 * ORDER_STEP);
	assert.equal(insertionOrder(column, Number.NaN), 4 * ORDER_STEP);
});

test("board list edits: Add list, Remove list, reorder — label lists only", () => {
	const lists = [...STATE_BOARD_LISTS, OPEN_LIST, CLOSED_LIST];
	// the patch is the LABEL lists, patch-ready (Open/Closed are List Options)
	assert.deepEqual(boardListPatch(lists), [
		{ id: "state-doing", kind: "label", label: "state::doing" },
		{ id: "state-todo", kind: "label", label: "state::todo" },
		{ id: "state-idea", kind: "label", label: "state::idea" },
		{ id: "state-done", kind: "label", label: "state::done" },
	]);
	assert.deepEqual(labelListsOf(lists).map((list) => list.id), [
		"state-doing",
		"state-todo",
		"state-idea",
		"state-done",
	]);
	assert.deepEqual(labelListsOf(null), []);

	// Add list: the new list is appended with a slug id
	const added = addLabelList(lists, "priority::high");
	assert.ok(added);
	assert.deepEqual(
		added!.map((list) => list.id),
		["state-doing", "state-todo", "state-idea", "state-done", "priority-high"],
	);
	assert.deepEqual(added![4], {
		id: "priority-high",
		kind: "label",
		label: "priority::high",
		name: "High",
	});
	assert.equal(addLabelList(lists, "priority::high") !== null, true);
	// a label that already has a list is refused, whatever its case
	assert.equal(addLabelList(added, "priority::high"), null);
	assert.equal(addLabelList(added, "PRIORITY::HIGH"), null);
	assert.equal(addLabelList(lists, "state::todo"), null);
	assert.equal(addLabelList(lists, "   "), null);
	// two labels that slug to the same id get a suffix
	const twice = addLabelList(addLabelList(lists, "bug")!, "Bug!");
	assert.ok(twice);
	assert.deepEqual(
		twice!.slice(-2).map((list) => list.id),
		["bug", "bug-2"],
	);

	// Remove list: only a label list can go (Open/Closed are not the board's lists)
	const removed = removeLabelList(lists, "state-doing");
	assert.deepEqual(removed?.map((list) => list.id), ["state-todo", "state-idea", "state-done"]);
	assert.equal(removeLabelList(lists, "open"), null);
	assert.equal(removeLabelList(lists, "closed"), null);
	assert.equal(removeLabelList(lists, "nope"), null);
	// the LAST list can go too: the empty array is a real edit, not a refusal
	const lastOne = [{ id: "state-doing", kind: "label" as const, label: "state::doing", name: "Doing" }];
	assert.deepEqual(removeLabelList(lastOne, "state-doing"), [], "0 label lists is a valid board");
	assert.deepEqual(boardListPatch([]), [], "and its patch is an empty lists array");

	// Reorder: move a label list to an index (clamped, Open/Closed untouched)
	assert.deepEqual(
		moveLabelList(lists, "state-done", 0)?.map((list) => list.id),
		["state-done", "state-doing", "state-todo", "state-idea"],
	);
	assert.deepEqual(
		moveLabelList(lists, "state-doing", 99)?.map((list) => list.id),
		["state-todo", "state-idea", "state-done", "state-doing"],
	);
	assert.deepEqual(
		moveLabelList(lists, "state-done", -4)?.map((list) => list.id),
		["state-done", "state-doing", "state-todo", "state-idea"],
		"a negative index clamps to the front",
	);
	assert.equal(moveLabelList(lists, "state-doing", 0), null, "no move → nothing to write");
	assert.equal(moveLabelList(lists, "open", 0), null);
	assert.equal(moveLabelList(lists, "nope", 1), null);
	// the round trip through the patch keeps the new order
	const reordered = moveLabelList(lists, "state-idea", 0)!;
	assert.deepEqual(
		boardListPatch(reordered).map((entry) => entry.id),
		["state-idea", "state-doing", "state-todo", "state-done"],
	);
});

test("columnDropIndex: the drop index counts the label columns left of the pointer", () => {
	// [Open 0..100] [Doing 100..200] [Todo 200..300] [Closed 300..400]
	const columns = [
		{ id: "open", kind: "open" as const, mid: 50 },
		{ id: "state-doing", kind: "label" as const, mid: 150 },
		{ id: "state-todo", kind: "label" as const, mid: 250 },
		{ id: "closed", kind: "closed" as const, mid: 350 },
	];
	// dragging Doing: over Open nothing is left of the pointer → first slot
	assert.equal(columnDropIndex(columns, "state-doing", 20), 0);
	// …over Closed, Todo is left of the pointer and Doing (dragged) counts for nothing
	assert.equal(columnDropIndex(columns, "state-doing", 380), 1);
	// dragging Closed: only label columns count (Doing + Todo) — Open/Closed take no slot
	assert.equal(columnDropIndex(columns, "closed", 400), 2);
	assert.equal(columnDropIndex(columns, "closed", 10), 0);
	// the dragged column is never counted
	assert.equal(columnDropIndex(columns, "state-todo", 300), 1);
	assert.equal(columnDropIndex([], "state-todo", 100), 0);
});

test("projectColumns falls back to the five defaults when a project declares none", () => {
	assert.deepEqual(projectColumns(undefined), [...DEFAULT_COLUMNS]);
	assert.deepEqual(projectColumns({ id: "a", name: "a", repos: [], paths: [], columns: [], labels: [], createdAt: 0, updatedAt: 0 }), [
		...DEFAULT_COLUMNS,
	]);
	const declared = [{ id: "doing", name: "Now", canonical: "doing", done: false }];
	assert.deepEqual(
		projectColumns({ id: "a", name: "a", repos: [], paths: [], columns: declared, labels: [], createdAt: 0, updatedAt: 0 }),
		declared,
	);
});

// ---------------------------------------------------------------------------
// Drop plans
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Drop plans
// ---------------------------------------------------------------------------

test("currentListId: a card sits in Open and every label list it carries — the first label list wins", () => {
	const lists = [...STATE_BOARD_LISTS, OPEN_LIST, CLOSED_LIST];
	const columnsWithOpen = [OPEN_LIST, ...STATE_BOARD_LISTS, CLOSED_LIST];
	// no state priority: the first label list it carries in board order wins, even
	// though Open holds the item too
	assert.equal(currentListId(columnsWithOpen, { labels: ["state::todo", "state::doing"] }), "state-doing");
	assert.equal(currentListId(columnsWithOpen, { labels: ["web", "state::todo"] }), "state-todo");
	// several label lists: the first one in board order — a plain label has no priority either
	const withBug = [
		OPEN_LIST,
		{ id: "bug", kind: "label" as const, label: "bug", name: "Bug" },
		{ id: "web", kind: "label" as const, label: "web", name: "Web" },
	];
	assert.equal(currentListId(withBug, { labels: ["web", "bug"] }), "bug");
	assert.equal(currentListId(withBug, { labels: ["web"] }), "web");
	// `state::done` is a label list like `yauth`: neither is preferred over the other
	const mixed = [
		OPEN_LIST,
		{ id: "yauth", kind: "label" as const, label: "yauth", name: "Yauth" },
		{ id: "state-done", kind: "label" as const, label: "state::done", name: "Done" },
	];
	assert.equal(currentListId(mixed, { labels: ["state::done", "yauth"] }), "yauth");
	// no label list holds it: Open is the fallback (the item is label-less)
	assert.equal(currentListId(columnsWithOpen, { labels: [] }), "open");
	// a closed item without labels sits in Closed
	assert.equal(currentListId(columnsWithOpen, { labels: [], archived: true }), "closed");
	// an unknown bucket is never the current list
	assert.equal(currentListId([{ id: "unknown", kind: "label" as const, label: "x" }], { labels: ["x"] }), undefined);
	assert.deepEqual(lists.map((list) => list.id), [
		"state-doing",
		"state-todo",
		"state-idea",
		"state-done",
		"open",
		"closed",
	]);
});

test("dropLineIndex puts the insertion line in front of the card it lands on", () => {
	const keys = ["alpha#1", "alpha#2", "alpha#3"];
	// every drop index of a three-card column, dragged card excluded from the count
	// (an external drag: nothing is dimmed in place)
	for (const [dropIndex, expected] of [
		[0, 0],
		[1, 1],
		[2, 2],
		[3, 3], // tail append: no card to sit in front of
	] as const) {
		assert.equal(
			dropLineIndex({ keys, draggedKey: null, isTarget: true, dropIndex }),
			expected,
			`index ${dropIndex}`,
		);
	}
	// intra-column drag: the dragged card still occupies its slot in the list, but
	// `dropIndex` counts the OTHER cards — the line skips over the dragged one
	assert.equal(dropLineIndex({ keys, draggedKey: "alpha#1", isTarget: true, dropIndex: 0 }), 1);
	assert.equal(dropLineIndex({ keys, draggedKey: "alpha#1", isTarget: true, dropIndex: 1 }), 2);
	assert.equal(dropLineIndex({ keys, draggedKey: "alpha#1", isTarget: true, dropIndex: 2 }), 3);
	assert.equal(dropLineIndex({ keys, draggedKey: "alpha#2", isTarget: true, dropIndex: 0 }), 0);
	assert.equal(dropLineIndex({ keys, draggedKey: "alpha#2", isTarget: true, dropIndex: 1 }), 2);
	// an empty (or fully filtered) column appends
	assert.equal(dropLineIndex({ keys: [], draggedKey: null, isTarget: true, dropIndex: 0 }), 0);
	// a column that is not the drop target never gets a line
	assert.equal(dropLineIndex({ keys, draggedKey: null, isTarget: false, dropIndex: 0 }), null);
	assert.equal(dropLineIndex({ keys, draggedKey: null, isTarget: false, dropIndex: -1 }), null);
	// an out-of-range index clamps to the tail instead of dropping the line
	assert.equal(dropLineIndex({ keys, draggedKey: null, isTarget: true, dropIndex: 9 }), 3);
});

test("findItemInBoard locates an item by project + number", () => {
	const board: BoardView = {
		all: false,
		project: "alpha",
		closedCount: 0,
		broken: [],
		columns: [
			{ id: "todo", name: "Todo", canonical: "todo", done: false, items: [item({ number: 1 })] },
			{ id: "doing", name: "Doing", canonical: "doing", done: false, items: [item({ number: 2, labels: ["state::doing"] })] },
		],
	};
	assert.deepEqual(findItemInBoard(board, "alpha", 2)?.labels, ["state::doing"]);
	assert.equal(findItemInBoard(board, "beta", 2), null);
	assert.equal(findItemInBoard(board, "alpha", 7), null);
	assert.equal(findItemInBoard(null, "alpha", 1), null);
});

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

test("dueState: overdue, today, soon, open, none", () => {
	const now = new Date(2025, 2, 10, 12, 0, 0).getTime();
	assert.equal(isoDay(now), "2025-03-10");
	assert.equal(dueState("2025-03-09", now), "overdue");
	assert.equal(dueState("2025-03-10", now), "today");
	assert.equal(dueState("2025-03-12", now), "soon");
	assert.equal(dueState("2025-03-13", now), "open");
	assert.equal(dueState(undefined, now), "none");
	assert.equal(dueState("not a date", now), "none");
});

test("formatAgo reads like a short relative clock", () => {
	const now = new Date(2025, 2, 10, 12, 0, 0).getTime();
	assert.equal(formatAgo(now - 5_000, now), "just now");
	assert.equal(formatAgo(now - 5 * 60_000, now), "5m ago");
	assert.equal(formatAgo(now - 3 * 3_600_000, now), "3h ago");
	assert.equal(formatAgo(now - 2 * 86_400_000, now), "2d ago");
	assert.equal(formatAgo(now - 90 * 86_400_000, now), "2024-12-10");
	assert.equal(formatAgo(0, now), "");
});

// ---------------------------------------------------------------------------
// Detail form
// ---------------------------------------------------------------------------

test("formFromItem round-trips through patchFromForm without a spurious diff", () => {
	const view = item({
		title: "Ship it",
		description: "line one\nline two",
		weight: 5,
		startDate: "2025-03-01",
		dueDate: "2025-03-20",
		assignees: ["human:tester"],
		labels: ["web", "state::doing"],
		parent: 4,
	});
	const base = formFromItem(view);
	assert.deepEqual(patchFromForm(base, base), {});
	assert.equal(formDirty(base, base), false);
	assert.equal(base.parent, "4");
	assert.equal(base.weight, "5");
});

test("patchFromForm only carries the fields that changed", () => {
	const base = formFromItem(item({ title: "Old", description: "keep", dueDate: "2025-03-20" }));
	const values: ItemFormValues = { ...base, title: "  New  ", weight: "2.5" };
	assert.deepEqual(patchFromForm(base, values), { title: "New", weight: 2.5 });
	assert.equal(formDirty(base, values), true);

	const cleared = { ...base, weight: "9", dueDate: "" };
	assert.deepEqual(patchFromForm({ ...base, weight: "9" }, cleared), { dueDate: null });
	const weightCleared = { ...base, weight: "9" };
	assert.deepEqual(patchFromForm(weightCleared, { ...weightCleared, weight: " " }), { weight: null });

	// labels and parent are committed by their own RPCs, never by the form patch
	const otherOnly = { ...base, labels: ["state::done"], parent: "9" };
	assert.deepEqual(patchFromForm(base, otherOnly), {});
});

test("validateForm catches an empty title, a non-numeric weight and bad dates", () => {
	assert.equal(validateForm(form()), null);
	assert.equal(validateForm(form({ title: "   " })), "title is required");
	assert.equal(validateForm(form({ weight: "heavy" })), "weight must be a number");
	assert.equal(validateForm(form({ weight: "-2.5" })), null);
	assert.equal(validateForm(form({ dueDate: "tomorrow" })), "due date must be YYYY-MM-DD");
	assert.equal(validateForm(form({ startDate: "2025-13-40" })), null);
	assert.equal(validateForm(form({ startDate: "2025-13-4" })), "start date must be YYYY-MM-DD");
});

// ---------------------------------------------------------------------------
// History lines
// ---------------------------------------------------------------------------

test("eventSummary renders one compact line per change", () => {
	// a move is a LABEL change: `labels` carries the before/after arrays
	assert.equal(
		eventSummary({ op: "move", patch: { labels: [["state::todo"], ["state::doing"]] } }),
		"move · labels: state::todo → state::doing",
	);
	// a `status` row of an old event is dropped: the item has no status any more
	assert.equal(eventSummary({ op: "move", patch: { status: ["todo", "doing"] } }), "move");
	assert.equal(
		eventSummary({ op: "move", patch: { status: ["todo", "doing"], labels: [["state::todo"], ["state::doing"]] } }),
		"move · labels: state::todo → state::doing",
	);
	assert.equal(
		eventSummary({ op: "update", patch: { description: [null, "a long description that keeps going on and on"] } }),
		"update · description: — → a long description that kee…",
	);
	assert.equal(
		eventSummary({ op: "claim", patch: { assignees: [[], ["human:tester"]] } }),
		"claim · assignees: — → human:tester",
	);
	assert.equal(
		eventSummary({ op: "link", patch: { links: [[], [{ type: "related", item: 2 }]] } }),
		"link · links: — → {\"type\":\"related\",\"item\":2}",
	);
	assert.equal(eventSummary({ op: "update", patch: {} }), "update");
	assert.equal(eventSummary({ op: "update", patch: { title: ["a", "b"], order: [1, 2] } }), "update · title: a → b, order: 1 → 2");
});

// ---------------------------------------------------------------------------
// Project form <-> patch
// ---------------------------------------------------------------------------

function project(overrides: Partial<KanbanProject> = {}): KanbanProject {
	return {
		id: "yvault",
		name: "Yvault",
		description: "the yvault family",
		repos: [
			{ remote: "git@github.com:org/yvault-factory.git" },
			{ path: "/home/me/src/yvault-cd" },
		],
		paths: ["/home/me/src/yvault-apps"],
		columns: [
			{ id: "doing", name: "Doing", canonical: "doing", done: false },
			{ id: "shipped", name: "Shipped", canonical: "done", done: true },
		],
		board: { lists: [...STATE_BOARD_LISTS], showOpenList: true, showClosedList: false },
		labels: [],
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

test("PROJECT_ID_PATTERN accepts lowercase slugs only", () => {
	assert.equal(PROJECT_ID_PATTERN.test("yvault"), true);
	assert.equal(PROJECT_ID_PATTERN.test("yvault-factory-2"), true);
	assert.equal(PROJECT_ID_PATTERN.test("Yvault"), false);
	assert.equal(PROJECT_ID_PATTERN.test("-yvault"), false);
	assert.equal(PROJECT_ID_PATTERN.test("a".repeat(49)), false);
});

test("projectFormFromProject fills every field and projectPatchFromForm only sends what changed", () => {
	const base = projectFormFromProject(project());
	assert.equal(base.id, "yvault");
	assert.equal(base.name, "Yvault");
	assert.equal(base.description, "the yvault family");
	// the dialog edits name + description only: repos/paths/columns are not form
	// fields any more (the project record keeps them, no patch is sent for them)
	assert.deepEqual(Object.keys(base).sort(), ["description", "id", "name"]);
	assert.equal(projectFormDirty(base, { ...base }), false);
	assert.deepEqual(projectPatchFromForm(base, { ...base }), {});

	// whitespace-only edits are not changes
	assert.deepEqual(projectPatchFromForm(base, { ...base, name: "  Yvault " }), {});

	const renamed = projectPatchFromForm(base, { ...base, name: "Yvault family" });
	assert.deepEqual(renamed, { name: "Yvault family" });

	const cleared = projectPatchFromForm(base, { ...base, description: "   " });
	assert.deepEqual(cleared, { description: null });

	// a save never carries repos/paths/columns: the stored values stay untouched
	const both = projectPatchFromForm(base, {
		...base,
		name: "Renamed",
		description: "new copy",
	});
	assert.deepEqual(both, { name: "Renamed", description: "new copy" });
	assert.deepEqual(Object.keys(both).sort(), ["description", "name"]);

	// a new project starts from an empty form
	const fresh = projectFormFromProject(null);
	assert.deepEqual(fresh, { id: "", name: "", description: "" });
	assert.equal(projectFormDirty(fresh, { ...fresh, name: "Fresh" }), true);
});

test("validateProjectForm requires a name and accepts any id (the store slugifies it)", () => {
	const values: ProjectFormValues = {
		id: "",
		name: "Yvault",
		description: "",
	};
	assert.equal(validateProjectForm(values, { isNew: true }), null);
	assert.equal(validateProjectForm({ ...values, name: "  " }, { isNew: true }), "name is required");
	// an explicit id is slugified by the store (same as the tool, the CLI and the
	// RPC) — the dialog only shows what it will be saved as
	assert.equal(validateProjectForm({ ...values, id: "Not A Slug" }, { isNew: true }), null);
	assert.equal(validateProjectForm({ ...values, id: "Not A Slug" }, { isNew: false }), null);
	assert.equal(projectIdPreview("  My Project  "), "my-project");
	assert.equal(projectIdPreview("yvault"), "yvault");
	assert.equal(projectIdPreview("   "), "");
});

test("projectIdPreview mirrors slugifyProjectId in kanban/model.ts", () => {
	const cross: Array<[string, string]> = [
		["My Project", "my-project"],
		["  Some ID  ", "some-id"],
		["../evil/../path", "evil-path"],
		["我的项目", "project"],
		["x".repeat(200), "x".repeat(48)],
		["a".repeat(47) + "-b", "a".repeat(47)],
	];
	for (const [input, expected] of cross) {
		assert.equal(projectIdPreview(input), expected, input);
		assert.equal(projectIdPreview(input), modelSlugifyProjectId(input), input);
		assert.equal(PROJECT_ID_PATTERN.test(projectIdPreview(input)), true, input);
	}
});

test("projectPatchFromForm never touches the stored repos, paths or columns", () => {
	const repos = [
		{ remote: "git@github.com:org/a.git", path: "/home/me/src/a", branch: "main" },
		{ path: "/home/me/src/b" },
	];
	const base = projectFormFromProject(project({ repos } as Partial<KanbanProject>));
	assert.deepEqual(Object.keys(base).sort(), ["description", "id", "name"]);

	// opening and cancelling (or saving an unrelated field) sends nothing for them
	assert.deepEqual(projectPatchFromForm(base, { ...base }), {});
	assert.deepEqual(projectPatchFromForm(base, { ...base, name: "Renamed" }), { name: "Renamed" });
	// the dialog has no field for them at all: a patch can never carry one
	for (const key of ["repos", "paths", "columns", "board", "labels"]) {
		assert.equal(key in projectPatchFromForm(base, { ...base, name: "X", description: "Y" }), false, key);
	}
});

test("mergeActivity merges comments + events into one feed (no doubled comments)", () => {
	const me = { id: "human:sang", kind: "human" as const, name: "sang" };
	const bot = { id: "agent:bot", kind: "agent" as const, name: "bot" };
	const comments = [
		{ ts: 100, actor: me, body: "first" },
		{ ts: 300, actor: bot, body: "third" },
	];
	const events: KanbanEvent[] = [
		{ ts: 50, actor: me, item: 1, op: "create", patch: {}, rev: 1 },
		{ ts: 100, actor: me, item: 1, op: "comment", patch: { comments: [0, 1] }, rev: 2 },
		{ ts: 200, actor: bot, item: 1, op: "update", patch: { title: ["a", "b"] }, rev: 3 },
		{ ts: 300, actor: bot, item: 1, op: "comment", patch: { comments: [1, 2] }, rev: 4 },
	];

	// newest first is the default order: ts descending
	const newest = mergeActivity(comments, events, { showComments: true, showHistory: true, order: "newest" });
	assert.deepEqual(
		newest.map((entry) => `${entry.kind}:${entry.ts}`),
		["comment:300", "event:200", "comment:100", "event:50"],
	);
	// the `op:"comment"` events are dropped: a comment prints exactly once
	assert.equal(newest.some((entry) => entry.kind === "event" && entry.op === "comment"), false);
	assert.equal(newest.filter((entry) => entry.kind === "comment").length, comments.length);

	// oldest first is chronological; ties keep the comment first in both orders
	const oldest = mergeActivity(comments, events, { showComments: true, showHistory: true, order: "oldest" });
	assert.deepEqual(
		oldest.map((entry) => `${entry.kind}:${entry.ts}`),
		["event:50", "comment:100", "event:200", "comment:300"],
	);
	const tied: Array<{ kind: string; ts: number }> = [
		...mergeActivity(
			[{ ts: 200, actor: me, body: "same" }],
			[{ ts: 200, actor: me, item: 1, op: "update", patch: {}, rev: 9 }] as KanbanEvent[],
			{ showComments: true, showHistory: true, order: "newest" },
		).map((entry) => ({ kind: entry.kind, ts: entry.ts })),
		...mergeActivity(
			[{ ts: 200, actor: me, body: "same" }],
			[{ ts: 200, actor: me, item: 1, op: "update", patch: {}, rev: 9 }] as KanbanEvent[],
			{ showComments: true, showHistory: true, order: "oldest" },
		).map((entry) => ({ kind: entry.kind, ts: entry.ts })),
	];
	assert.deepEqual(
		tied,
		[
			{ kind: "comment", ts: 200 },
			{ kind: "event", ts: 200 },
			{ kind: "comment", ts: 200 },
			{ kind: "event", ts: 200 },
		],
	);

	// the two checkboxes drop one half each
	const commentsOnly = mergeActivity(comments, events, { showComments: true, showHistory: false, order: "newest" });
	assert.deepEqual(commentsOnly.map((entry) => entry.kind), ["comment", "comment"]);
	const historyOnly = mergeActivity(comments, events, { showComments: false, showHistory: true, order: "oldest" });
	assert.deepEqual(historyOnly.map((entry) => `${entry.kind}:${entry.ts}`), ["event:50", "event:200"]);
	assert.deepEqual(mergeActivity(comments, events, { showComments: false, showHistory: false, order: "newest" }), []);

	// the entry carries what the two renderers need
	const [commentEntry] = mergeActivity(comments, [], { showComments: true, showHistory: false, order: "newest" });
	assert.equal(commentEntry.kind, "comment");
	// newest first: the ts 300 comment (the bot's) leads
	assert.equal(commentEntry.kind === "comment" && commentEntry.actor.id, bot.id);
	assert.equal(commentEntry.kind === "comment" && commentEntry.body, "third");
	const eventEntry = newest.find((entry) => entry.kind === "event");
	assert.equal(eventEntry !== undefined && eventEntry.kind === "event" && eventEntry.op, "update");
	assert.equal(eventEntry !== undefined && eventEntry.kind === "event" && eventEntry.rev, 3);
	// an event with no patch is still an entry (`eventSummary` prints the op)
	const bare = mergeActivity([], [{ ts: 5, actor: me, item: 1, op: "claim", patch: {}, rev: 1 }] as KanbanEvent[], {
		showComments: false,
		showHistory: true,
		order: "newest",
	});
	assert.equal(bare.length, 1);
	assert.equal(bare[0] !== undefined && bare[0].kind === "event" && eventSummary(bare[0]), "claim");

	// the input arrays are never mutated
	assert.equal(comments.length, 2);
	assert.equal(events.length, 4);
});

test("the project dialog edits name (+ id when new) and the description only", () => {
	const tsx = readSource("web.tsx");
	const dialog = tsx.slice(tsx.indexOf("function ProjectDialog("), tsx.indexOf("// Delete confirmation"));
	// the repos / paths / columns textareas are gone: the project record keeps the
	// fields (kernel + RPC + tool), the dialog simply never sends them
	for (const gone of [
		"pi-kanban-project-repos",
		"pi-kanban-project-paths",
		"pi-kanban-project-columns",
		"Repositories",
		"Local paths",
		"Columns",
		"PROJECTS_TEXT_HINT",
		"PROJECTS_COLUMNS_HINT",
	]) {
		assert.equal(dialog.includes(gone), false, `the project dialog still renders ${gone}`);
	}
	assert.ok(dialog.includes('id="pi-kanban-project-name"'), "Name stays");
	assert.ok(dialog.includes('id="pi-kanban-project-id"'), "Id stays (mode === \"new\" only)");
	assert.ok(dialog.includes('mode === "new" && ('), "the Id field is the new-project branch");
	assert.ok(dialog.includes('id="pi-kanban-project-description"'), "Description stays");
	assert.equal((dialog.match(/<Field\b/g) ?? []).length, 3, "exactly three fields: Name, Id (new), Description");
	// the form's state only has those three keys (no repos/paths/columns anywhere)
	for (const gone of ["values.repos", "values.paths", "values.columns", "base.repos", "base.columns"]) {
		assert.equal(dialog.includes(gone), false, `the project dialog still reads ${gone}`);
	}
	// the create branch sends name/id/description only
	const create = tsx.slice(tsx.indexOf('mode="new"'), tsx.indexOf('mode="edit"'));
	assert.ok(create.includes('run("project_create", params)'), "the create branch");
	for (const gone of ["params.repos", "params.paths", "params.columns", "columnsFromText"]) {
		assert.equal(create.includes(gone), false, `project_create still sends ${gone}`);
	}
	// the edit branch patches name/description only
	const edit = tsx.slice(tsx.indexOf('mode="edit"'), tsx.indexOf('detail.kind === "item"'));
	assert.ok(edit.includes("projectPatchFromForm(baseValues, values)"), "the edit branch sends the 2-field patch");
	assert.equal(edit.includes("currentRepos"), false, "no repos snapshot is passed any more");
	for (const gone of ["patch.repos", "patch.paths", "patch.columns", "columnsFromText"]) {
		assert.equal(edit.includes(gone), false, `project_update still sends ${gone}`);
	}
	// the kernel/RPC/tool surface still knows the fields (only the UI dropped them)
	const rpc = readSource("rpc.ts");
	assert.match(rpc, /PROJECT_PATCH_FIELDS = \[[^\]]*"repos"[^\]]*"paths"[^\]]*"columns"/s, "the RPC keeps its project patch whitelist");
});

test("every kanban surface is a modal dialog (so the host Escape closes only it)", () => {
	// the host's `escapeIsFree` only yields to `[aria-modal="true"]`, `.menu-pop`
	// and text fields: without it Escape would leave the whole kanban main view
	const source = readSource("web.tsx");
	// the two in-tree drawers (the detail drawer and its loading skeleton) are modals:
	// each ROOT tag carries `role="dialog"` + `aria-modal="true"` itself (a tag is
	// read across its newlines, so this is a real per-root assertion and not a count)
	const roots = [...source.matchAll(/<div\b(?:(?!>).)*className="pi-kanban-drawer [^"]*"(?:(?!>).)*>/gs)].map((m) => m[0]);
	assert.equal(roots.length, 2, `expected the detail drawer + its skeleton root, saw ${roots.length}`);
	for (const tag of roots) {
		const head = tag.replace(/\s+/g, " ").slice(0, 90);
		assert.match(tag, /\brole="dialog"/, `a drawer root is missing role="dialog": ${head}`);
		assert.match(tag, /\baria-modal="true"/, `a drawer root is missing aria-modal="true": ${head}`);
	}
	// …and the two mobile sheets are shadcn primitives now: the labels sheet is a
	// Radix `Sheet` (`SheetContent` renders `role="dialog"`) and still carries the
	// explicit `aria-modal="true"` the host's Escape shield looks for; the
	// Assignees / Labels popover is a Radix `Popover` whose content is given
	// `role="dialog"` + a name
	assert.ok(source.includes('from "@/components/ui/sheet"'), "the labels sheet is the shadcn Sheet");
	assert.match(
		source,
		/<SheetContent\b(?:(?!>).)*data-kanban-sheet="labels"(?:(?!>).)*aria-modal="true"/s,
		"the labels sheet keeps aria-modal + its data hook",
	);
	assert.ok(source.includes('from "@/components/ui/popover"'), "the rail popovers are the shadcn Popover");
	assert.match(
		source,
		/<PopoverContent\b(?:(?!>).)*role="dialog"(?:(?!>).)*aria-label=\{`Edit \$\{field\}`\}/s,
		"the popover content is a named dialog",
	);
	// count REAL attributes only: `role="dialog"` / `aria-modal="true"` also appear in
	// the prose comments further down this file (`// … role="dialog" aria-modal="true" …`)
	// and a comment must never satisfy this threshold. Whole-line `//` comments are
	// stripped first (a trailing comment could only over-count, never hide a missing
	// attribute); what remains are the three real sites asserted above — the detail
	// drawer + its loading skeleton roots, plus the rail popovers' `PopoverContent`
	// (`role="dialog"`) and the `SheetContent` labels sheet (`aria-modal="true"`).
	const attrSource = source.replace(/^\s*\/\/.*$/gm, "");
	for (const marker of ['role="dialog"', 'aria-modal="true"']) {
		assert.ok(attrSource.split(marker).length - 1 >= 3, `the drawer / sheet roots lost ${marker}`);
	}
	// the three forms + the delete confirmation are the kit `AppDialog`, which sets
	// `role="dialog"` + an explicit `aria-modal="true"` on its content (Radix does
	// not set aria-modal by itself — the host's Escape shield depends on it)
	assert.equal(
		source.split("<AppDialog").length - 1,
		4,
		"expected AppDialog for new-item, Add list, project and the delete confirm",
	);
	for (const marker of [
		"pi-kanban-dialog-new",
		"pi-kanban-dialog-addlist",
		"pi-kanban-dialog-project",
		"pi-kanban-dialog-confirm",
	]) {
		assert.ok(source.includes(marker), `web.tsx lost ${marker}`);
	}
	assert.match(source, /titleId=\{CONFIRM_TITLE_ID\}/, "the confirm dialog keeps its labelled title");
	assert.match(source, /descriptionId=\{CONFIRM_TEXT_ID\}/, "and its described text");
	// the inline drawer confirmation is still announced
	assert.ok(source.includes('role="alert"'), "the inline drawer confirmation is announced");
	// the bundle built from web.tsx carries the same markers
	const bundle = readSource("web.js");
	assert.match(bundle, /aria-modal/);
	assert.match(bundle, /pi-kanban-dialog-confirm/);
});

// ---------------------------------------------------------------------------
// Colour tones (column dot, label dot)
// ---------------------------------------------------------------------------

test("hash32 is a stable FNV-1a hash (same string -> same number, always)", () => {
	assert.equal(hash32(""), 0x811c9dc5);
	assert.equal(hash32("ux"), 1262688184);
	assert.equal(hash32("ux"), hash32("ux"));
	assert.notEqual(hash32("ux"), hash32("UX"));
	assert.equal(Number.isInteger(hash32("alpha#1")), true);
	assert.ok(hash32("alpha#1") >= 0 && hash32("alpha#1") <= 0xffffffff);
});

test("labelTone picks a stable tone from the label string, ignoring case and padding", () => {
	assert.equal(labelTone(""), "dim");
	assert.equal(labelTone("   "), "dim");
	assert.equal(labelTone("ux"), labelTone("  UX "));
	assert.equal(labelTone("ux"), "red");
	assert.ok(LABEL_TONES.includes(labelTone("ux")));
	assert.ok(LABEL_TONES.includes(labelTone("a very long label with spaces and symbols !#/")));
	// every tone is reachable with ordinary labels (no colour is dead weight)
	const labels = [
		"ux", "bug", "perf", "board", "store", "web", "mobile", "api", "docs", "design",
		"infra", "ci", "test", "refactor", "ui", "theme", "a11y", "cleanup", "release", "feature",
		"chore", "spike", "question", "blocked", "todo", "idea", "planning", "done", "high", "low",
		"p0", "p1", "p2", "kanban", "plugin", "sidebar", "server", "client", "css", "tsx",
		"build", "deploy", "review", "verify", "smoke", "triage", "backlog", "epic", "story",
	];
	const seen = new Set(labels.map(labelTone));
	for (const tone of LABEL_TONES) assert.ok(seen.has(tone), `no label lands on ${tone}`);
});

test("columnTone follows the canonical column, hashes custom columns and marks unknown red", () => {
	assert.equal(columnTone({ id: "doing", canonical: "doing" }), "amber");
	assert.equal(columnTone({ id: "todo", canonical: "todo" }), "blue");
	assert.equal(columnTone({ id: "planning", canonical: "planning" }), "purple");
	assert.equal(columnTone({ id: "idea", canonical: "idea" }), "dim");
	assert.equal(columnTone({ id: "done", canonical: "done" }), "accent");
	assert.equal(columnTone({ id: "blocked", canonical: "blocked" }), "red");
	// a renamed column keeps its canonical colour, an id-only column resolves by id
	assert.equal(columnTone({ id: "shipping", canonical: "done" }), "accent");
	assert.equal(columnTone({ id: "todo" }), "blue");
	// the unknown bucket (items naming no column) is always red
	assert.equal(columnTone({ id: "unknown" }), "red");
	assert.equal(columnTone({ id: "unknown", canonical: "unknown" }), "red");
	// custom columns: stable and inside the ring
	const custom = { id: "review", canonical: "review" };
	assert.equal(columnTone(custom), columnTone(custom));
	assert.ok(COLUMN_TONES.includes(columnTone(custom)));
	// the five default columns get five different dots
	assert.deepEqual(DEFAULT_COLUMNS.map((column) => columnTone(column)), [
		"amber",
		"blue",
		"purple",
		"dim",
		"accent",
	]);
});

// ---------------------------------------------------------------------------
// Board layout metrics
// ---------------------------------------------------------------------------

test("columnWidthPx / columnWidthCss follow the board breakpoints", () => {
	assert.equal(columnWidthPx(1440), 288);
	assert.equal(columnWidthPx(BOARD_BREAKPOINTS.wide), 288);
	assert.equal(columnWidthPx(1199), 264);
	assert.equal(columnWidthPx(BOARD_BREAKPOINTS.mid), 264);
	assert.equal(columnWidthPx(899), 240);
	assert.equal(columnWidthPx(BOARD_BREAKPOINTS.narrow), 240);
	assert.equal(columnWidthPx(639), 320);
	assert.equal(columnWidthPx(390), 320);
	assert.equal(columnWidthPx(300), 246);
	assert.equal(columnWidthPx(Number.NaN), COLUMN_WIDTH_PX.wide);
	assert.equal(columnWidthCss(1440), "288px");
	assert.equal(columnWidthCss(1000), "264px");
	assert.equal(columnWidthCss(700), "240px");
	assert.equal(columnWidthCss(640), "240px");
	assert.equal(columnWidthCss(639), "min(82vw, 320px)");
	assert.equal(columnWidthCss(390), "min(82vw, 320px)");
});

// ---------------------------------------------------------------------------
// Toolbar filter state + empty states
// ---------------------------------------------------------------------------

test("normalizeQuery trims and caps the search text", () => {
	assert.equal(normalizeQuery("  hello  "), "hello");
	assert.equal(normalizeQuery(""), "");
	assert.equal(normalizeQuery("x".repeat(500)).length, POLL_QUERY_MAX_CHARS);
	assert.equal(POLL_QUERY_MAX_CHARS, 200);
	assert.equal(normalizeQuery("abc", 2), "ab");
	assert.equal(normalizeQuery("  hello  ", Number.NaN), "hello");
});

test("activeFilterCount / hasActiveFilters count the three toolbar filters", () => {
	assert.deepEqual(EMPTY_FILTERS, { q: "", assignee: "", label: "" });
	assert.equal(activeFilterCount(EMPTY_FILTERS), 0);
	assert.equal(hasActiveFilters(EMPTY_FILTERS), false);
	assert.equal(activeFilterCount({ ...EMPTY_FILTERS, q: "   " }), 0);
	assert.equal(activeFilterCount({ q: "x", assignee: "", label: "" }), 1);
	assert.equal(activeFilterCount({ q: "x", assignee: "human:me", label: "" }), 2);
	assert.equal(activeFilterCount({ q: "x", assignee: "human:me", label: "ux" }), 3);
	assert.equal(hasActiveFilters({ q: "", assignee: "human:me", label: "ux" }), true);
});

function boardColumn(id: string, canonical: string, done: boolean, items: KanbanItemView[] = [], closed?: number) {
	return { id, name: id, canonical, done, items, ...(closed === undefined ? {} : { closed }) };
}

function boardPayload(options: {
	scope?: "project" | "all";
	project?: string | null;
	projects?: string[];
	columns?: BoardView["columns"];
	closedCount?: number;
} = {}): BoardPayload {
	const scope = options.scope ?? "all";
	const ids = options.projects ?? [];
	return {
		scope,
		project: options.project === undefined ? null : options.project,
		board: {
			all: scope === "all",
			project: options.project ?? undefined,
			columns: options.columns ?? [],
			closedCount: options.closedCount ?? 0,
			broken: [],
		},
		projects: ids.map((id) => project({ id, name: id })),
		labels: [],
		assignees: [],
		actor: { id: "human:tester", kind: "human", name: "tester" },
	};
}

test("boardItemCount de-duplicates the cards of every list", () => {
	assert.equal(boardItemCount({ columns: [] }), 0);
	// a plain board: every card counts once
	assert.equal(
		boardItemCount({
			columns: [
				boardColumn("state-todo", "todo", false, [item({ number: 1 }), item({ number: 2 })]),
				boardColumn("state-doing", "doing", false, []),
				boardColumn("state-done", "done", true, [item({ number: 3, labels: ["state::done"] })]),
			],
		}),
		3,
	);
	// an item sits in the Open list AND in its state list: it is ONE item
	const shared = item({ number: 1, id: "alpha#1" });
	assert.equal(
		boardItemCount({
			columns: [
				boardColumn("open", "open", false, [shared, item({ number: 2, id: "alpha#2" })]),
				boardColumn("state-todo", "todo", false, [shared]),
			],
		}),
		2,
	);
	// two projects may hold the same number: the key is project#number
	assert.equal(
		boardItemCount({
			columns: [
				boardColumn("open", "open", false, [
					item({ number: 1, project: "alpha", id: "alpha#1" }),
					item({ number: 1, project: "beta", id: "beta#1" }),
				]),
			],
		}),
		2,
	);
});

test("closedCountOf adds up the closed items every column hides", () => {
	assert.equal(closedCountOf({ columns: [] }), 0);
	assert.equal(
		closedCountOf({
			columns: [
				boardColumn("todo", "todo", false, [], 2),
				boardColumn("done", "done", true, [], 1),
				boardColumn("idea", "idea", false),
			],
		}),
		3,
	);
});

test("closedNoticeOf: an empty default board with closed items says so; zero closed or a label list stays quiet", () => {
	// no label list rendered (the GitLab default board: Open only) + Closed hidden + closedCount > 0
	const openOnly = [boardColumn("open", "open", false, [])];
	assert.equal(closedNoticeOf({ columns: openOnly, closedCount: 2 }, false), true, "the notice renders");
	// zero archived matches: no notice
	assert.equal(closedNoticeOf({ columns: openOnly, closedCount: 0 }, false), false, "closedCount 0 renders nothing");
	// the Closed list is showing: the items are visible, no notice
	assert.equal(closedNoticeOf({ columns: openOnly, closedCount: 2 }, true), false, "closedShown silences it");
	// a label list exists: the per-list `+N closed` chip is the discoverability path
	const withLabel = [
		boardColumn("open", "open", false, []),
		{ ...boardColumn("todo", "todo", false, [], 2), kind: "label" as const, label: "state::todo" },
	];
	assert.equal(closedNoticeOf({ columns: withLabel, closedCount: 2 }, false), false, "a label column keeps the chip");
	// an entirely empty payload (global overview with no columns) still notices
	assert.equal(closedNoticeOf({ columns: [], closedCount: 1 }, false), true);
});

test("emptyStateOf: a board whose items are all closed says so instead of 'No items yet'", () => {
	// the project view keeps its declared columns, so the closed counts are there
	const closedProject = boardPayload({
		scope: "project",
		project: "alpha",
		projects: ["alpha"],
		columns: [
			boardColumn("doing", "doing", false, [], 0),
			boardColumn("done", "done", true, [], 2),
		],
	});
	assert.equal(emptyStateOf(closedProject), "all-closed");
	// …and it wins over "no matches": the count is already filtered
	assert.equal(emptyStateOf(closedProject, { q: "zzz", assignee: "", label: "" }), "all-closed");
	// a column with visible cards is never an empty state
	const withCard = boardPayload({
		scope: "project",
		project: "alpha",
		projects: ["alpha"],
		columns: [
			boardColumn("doing", "doing", false, [item({ number: 1 })], 0),
			boardColumn("done", "done", true, [], 2),
		],
	});
	assert.equal(emptyStateOf(withCard), null);
	// no closed items anywhere keeps the old answers intact
	const plain = boardPayload({
		scope: "project",
		project: "alpha",
		projects: ["alpha"],
		columns: [boardColumn("doing", "doing", false, [], 0)],
	});
	assert.equal(emptyStateOf(plain), null);
	// the global overview keeps its columns too now (its own board config always
	// carries Open), so its closed counts are there and it reads "all-closed"
	const closedGlobal = boardPayload({
		projects: ["alpha"],
		columns: [boardColumn("open", "open", false, [], 3)],
	});
	assert.equal(emptyStateOf(closedGlobal), "all-closed");
	// …and a global payload with no column at all (Open off, no label list, Closed
	// hidden) has nothing to render: that is still "no-items"
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"] })), "no-items");
});

test("emptyStateOf: both payload shapes keep empty columns; only a payload with no column is empty", () => {
	const filter: BoardFilters = { q: "zzz", assignee: "", label: "" };
	const item1 = item({ number: 1 });
	const columns = [boardColumn("todo", "todo", false, [item1]), boardColumn("doing", "doing", false)];

	// a board with cards is never empty — either scope
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"], columns })), null);
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"], columns }), filter), null);
	assert.equal(emptyStateOf(boardPayload({ scope: "project", project: "alpha", projects: ["alpha"], columns })), null);

	// a global board whose columns are all empty renders them (an added list is
	// visible before it holds a card, and the column + stays reachable) — exactly
	// like a project board
	const emptyColumns = [boardColumn("open", "open", false, []), boardColumn("todo", "todo", false, [])];
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"], columns: emptyColumns })), null);
	// an active filter is what turns it into "no matches"
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"], columns: emptyColumns }), filter), "no-matches");

	// a payload with NO column at all is the only "no items yet"
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"] })), "no-items");
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"] }), filter), "no-matches");

	// project view keeps its declared columns: only an active filter turns it empty
	const projectColumns = [boardColumn("doing", "doing", false), boardColumn("done", "done", true)];
	assert.equal(
		emptyStateOf(boardPayload({ scope: "project", project: "alpha", projects: ["alpha"], columns: projectColumns })),
		null,
	);
	assert.equal(
		emptyStateOf(
			boardPayload({ scope: "project", project: "alpha", projects: ["alpha"], columns: projectColumns }),
			filter,
		),
		"no-matches",
	);

	// no projects at all wins over the filter and over the rendered Open column (the
	// global overview has one even on a fresh store): it offers "create your first"
	assert.equal(emptyStateOf(boardPayload({ projects: [] })), "no-projects");
	assert.equal(emptyStateOf(boardPayload({ projects: [] }), filter), "no-projects");
	assert.equal(
		emptyStateOf(boardPayload({ projects: [], columns: [boardColumn("open", "open", false, [])] })),
		"no-projects",
	);

	// a selected project that is gone is named, not reported as filtered out
	assert.equal(
		emptyStateOf(boardPayload({ scope: "project", project: "ghost", projects: ["alpha"] }), filter),
		"unknown-project",
	);
	assert.equal(emptyStateOf(boardPayload({ scope: "project", project: "ghost", projects: ["alpha"] })), "unknown-project");
});

// ---------------------------------------------------------------------------
// Drawer helpers
// ---------------------------------------------------------------------------

test("shortActor / avatarInitial make a one-letter avatar from an actor id", () => {
	assert.equal(shortActor("agent:worker"), "worker");
	assert.equal(shortActor("human:sang"), "sang");
	assert.equal(shortActor("worker"), "worker");
	assert.equal(shortActor("  agent: worker  "), " worker");
	assert.equal(avatarInitial("human:worker"), "W");
	assert.equal(avatarInitial("agent:ada"), "A");
	assert.equal(avatarInitial("worker"), "W");
	assert.equal(avatarInitial(""), "?");
	assert.equal(avatarInitial("   "), "?");
});

test("childProgress counts the children that are closed (archived is the only done)", () => {
	assert.deepEqual(childProgress([]), { done: 0, total: 0 });
	assert.deepEqual(
		childProgress([{ archived: false }, { archived: true }, { archived: true }]),
		{ done: 2, total: 3 },
	);
	// no label decides: a `state::done` label on an OPEN child is not done…
	const kid = (archived?: boolean, labels: string[] = []) => ({ archived, labels });
	assert.deepEqual(childProgress([kid(false, ["state::done"])]), { done: 0, total: 1 });
	// …and a closed child with any labels (or none) is
	assert.deepEqual(
		childProgress([kid(true, ["yauth"]), kid(true, []), kid(false)]),
		{ done: 2, total: 3 },
	);
	// an omitted `archived` is an open child
	assert.deepEqual(childProgress([{}, { archived: true }]), { done: 1, total: 2 });
	// only `archived === true` counts (no truthy coercion)
	assert.deepEqual(childProgress([{ archived: "yes" as never }]), { done: 0, total: 1 });
});

// ---------------------------------------------------------------------------
// Markdown subset (the detail drawer's article body and comments)
// ---------------------------------------------------------------------------

test("parseMarkdown returns [] for empty input and never throws", () => {
	assert.deepEqual(parseMarkdown(""), []);
	assert.deepEqual(parseMarkdown("   \n\n  "), []);
	assert.doesNotThrow(() => parseMarkdown("```\nunclosed"));
	assert.doesNotThrow(() => parseMarkdown("> \n- \n[]()![x]()"));
});

test("parseMarkdown covers the block subset: headings, paragraphs, fences, lists, quotes, rules, images", () => {
	const blocks = parseMarkdown(
		[
			"# Heading one",
			"",
			"first line",
			"second line",
			"",
			"- one",
			"- [x] done",
			"  - nested",
			"",
			"1. first",
			"2. second",
			"",
			"> quoted",
			"> again",
			"",
			"---",
			"",
			"```ts",
			"const a = 1;",
			"```",
			"",
			"![alt text](/kb-sample.png)",
		].join("\n"),
	);
	assert.deepEqual(
		blocks.map((block) => block.kind),
		["h", "p", "list", "list", "quote", "hr", "code", "image"],
	);
	const heading = blocks[0] as Extract<MdBlock, { kind: "h" }>;
	assert.equal(heading.level, 1);
	assert.deepEqual(heading.spans, [{ kind: "text", text: "Heading one" }]);
	// a single newline inside a paragraph stays visible as a line break
	const paragraph = blocks[1] as Extract<MdBlock, { kind: "p" }>;
	assert.deepEqual(paragraph.spans, [
		{ kind: "text", text: "first line" },
		{ kind: "br" },
		{ kind: "text", text: "second line" },
	]);
	const bullets = blocks[2] as Extract<MdBlock, { kind: "list" }>;
	assert.equal(bullets.ordered, false);
	assert.deepEqual(
		bullets.items.map((entry) => ({ depth: entry.depth, task: entry.task })),
		[
			{ depth: 0, task: null },
			{ depth: 0, task: true },
			{ depth: 1, task: null },
		],
	);
	const ordered = blocks[3] as Extract<MdBlock, { kind: "list" }>;
	assert.equal(ordered.ordered, true);
	assert.equal(ordered.start, 1);
	const quote = blocks[4] as Extract<MdBlock, { kind: "quote" }>;
	assert.deepEqual(quote.spans, [
		{ kind: "text", text: "quoted" },
		{ kind: "br" },
		{ kind: "text", text: "again" },
	]);
	const code = blocks[6] as Extract<MdBlock, { kind: "code" }>;
	assert.equal(code.lang, "ts");
	assert.equal(code.text, "const a = 1;");
	const image = blocks[7] as Extract<MdBlock, { kind: "image" }>;
	assert.deepEqual(image, { kind: "image", alt: "alt text", src: "/kb-sample.png" });
});

test("parseMarkdown keeps an unclosed fence running to the end of the text", () => {
	const blocks = parseMarkdown("```\nalpha\nbeta");
	assert.equal(blocks.length, 1);
	assert.deepEqual(blocks[0], { kind: "code", lang: "", text: "alpha\nbeta" });
});

test("parseMarkdownInline covers the inline subset and leaves unknown syntax as text", () => {
	assert.deepEqual(parseMarkdownInline("a **b** *i* ~~d~~ `c`"), [
		{ kind: "text", text: "a " },
		{ kind: "strong", text: "b" },
		{ kind: "text", text: " " },
		{ kind: "em", text: "i" },
		{ kind: "text", text: " " },
		{ kind: "del", text: "d" },
		{ kind: "text", text: " " },
		{ kind: "code", text: "c" },
	]);
	// links carry the raw href: the renderer runs it through safeUrl
	assert.deepEqual(parseMarkdownInline("see [the spec](https://x.test/a) now"), [
		{ kind: "text", text: "see " },
		{ kind: "link", text: "the spec", href: "https://x.test/a" },
		{ kind: "text", text: " now" },
	]);
	// snake_case names are not emphasis, and a bare URL becomes a link
	assert.deepEqual(parseMarkdownInline("snake_case_name"), [{ kind: "text", text: "snake_case_name" }]);
	assert.deepEqual(parseMarkdownInline("open https://x.test/b."), [
		{ kind: "text", text: "open " },
		{ kind: "link", text: "https://x.test/b", href: "https://x.test/b" },
		{ kind: "text", text: "." },
	]);
	// unmatched markers stay literal text (no mangling, no throw)
	assert.deepEqual(parseMarkdownInline("**open"), [{ kind: "text", text: "**open" }]);
	assert.deepEqual(parseMarkdownInline("a *half( and [no link"), [{ kind: "text", text: "a *half( and [no link" }]);
	assert.deepEqual(parseMarkdownInline("``"), [{ kind: "text", text: "``" }]);
});

test("the inline link probe is bounded: normal links parse, absurd ones degrade to text", () => {
	assert.deepEqual(parseMarkdownInline('[t](https://x.test "title")'), [
		{ kind: "link", text: "t", href: "https://x.test" },
	]);
	assert.deepEqual(parseMarkdownInline("[t](  https://x.test  )"), [
		{ kind: "link", text: "t", href: "https://x.test" },
	]);
	assert.deepEqual(parseMarkdownInline("[](https://x.test)"), [
		{ kind: "link", text: "", href: "https://x.test" },
	]);
	// a label longer than the probe window is not an inline link any more: the
	// `[xxx…](` prefix stays text (the bare URL inside it still links)
	const longLabel = parseMarkdownInline(`[${"x".repeat(600)}](https://x.test)`);
	assert.equal(longLabel.length, 3);
	assert.equal(longLabel[0].kind, "text");
	assert.match(longLabel[0].kind === "text" ? longLabel[0].text : "", /^\[x{600}\]\($/);
	assert.deepEqual(longLabel[1], { kind: "link", text: "https://x.test", href: "https://x.test" });
	assert.deepEqual(longLabel[2], { kind: "text", text: ")" });
	// a 3k href is not an inline link either
	const longHref = parseMarkdownInline(`[t](https://x.test/${"y".repeat(3000)})`);
	assert.deepEqual(longHref[0], { kind: "text", text: "[t](" });
	assert.equal(longHref[longHref.length - 1].kind, "text");
	// `](` without a `)` never becomes an inline link: the `[a](` prefix stays text
	// and only the bare URL is linked (same as before the bounded probe)
	assert.deepEqual(parseMarkdownInline("[a](https://x.test"), [
		{ kind: "text", text: "[a](" },
		{ kind: "link", text: "https://x.test", href: "https://x.test" },
	]);
	// a `[` with no `]` anywhere stays text
	assert.deepEqual(parseMarkdownInline("[a (https://x.test)"), [
		{ kind: "text", text: "[a (" },
		{ kind: "link", text: "https://x.test", href: "https://x.test" },
		{ kind: "text", text: ")" },
	]);
});

test("parseMarkdownInline stays linear on pathological brackets (no O(n²) rescan)", () => {
	// A 200k-char description of `[` is reachable (DESCRIPTION_MAX_CHARS), and the
	// old probe rescanned the rest of the line for every `[` (52 s). The budget is
	// deliberately loose so the test cannot flake, while an O(n²) regression blows
	// straight through it.
	const budget = 1500;
	const width = (spans: ReturnType<typeof parseMarkdownInline>): number =>
		spans.reduce((total, span) => total + (span.kind === "br" ? 1 : span.text.length), 0);
	const cases: Array<[string, string]> = [
		["200k '['", "[".repeat(200_000)],
		["28k '[text]('", "[text](".repeat(28_000)],
		["40k '[a](b'", "[a](b".repeat(40_000)],
		["100k '[a' + a single ']' at the end", `${"[a".repeat(100_000)}]`],
	];
	for (const [label, source] of cases) {
		const started = performance.now();
		const spans = parseMarkdownInline(source);
		const elapsed = performance.now() - started;
		assert.ok(elapsed < budget, `${label}: inline parse took ${elapsed.toFixed(0)}ms (budget ${budget}ms)`);
		assert.equal(width(spans), source.length, `${label}: no character is lost`);
		assert.equal(spans.some((span) => span.kind === "link"), false, `${label}: no links`);
	}
	// the block parser runs the same inline pass, so it has to stay linear too
	const started = performance.now();
	const blocks = parseMarkdown("[".repeat(200_000));
	const elapsed = performance.now() - started;
	assert.ok(elapsed < budget, `200k '[' blocks: ${elapsed.toFixed(0)}ms (budget ${budget}ms)`);
	assert.equal(blocks.length, 1);
	assert.equal(blocks[0].kind, "p");
});

test("a real link still parses after a huge run of stray brackets", () => {
	// 600 non-bracket characters keep every stray `[` outside the probe window
	const tail = parseMarkdownInline(`${"[".repeat(199_400)}${"x".repeat(600)}[ok](https://x.test/a "t")`);
	assert.deepEqual(tail[tail.length - 1], { kind: "link", text: "ok", href: "https://x.test/a" });
	const head = tail[0];
	assert.equal(head.kind, "text");
	assert.equal(head.kind === "text" ? head.text.length : 0, 199_400 + 600);
	// many brackets, one link: the scan does not lose it and does not throw
	const mixed = parseMarkdownInline(`${"[ ".repeat(50_000)}[a](https://x.test)`);
	assert.equal(mixed[mixed.length - 1].kind, "link");
	assert.doesNotThrow(() => parseMarkdown(`${"[text](".repeat(2000)}\n\n${"[a](b".repeat(2000)}`));
});

test("parseMarkdown drops lines past the defensive 2000-line cap", () => {
	const long = Array.from({ length: 2600 }, (_, index) => `line ${index}`).join("\n");
	const blocks = parseMarkdown(long);
	const last = blocks[blocks.length - 1] as Extract<MdBlock, { kind: "p" }>;
	assert.ok(last.spans.length > 0);
	const text = blocks
		.flatMap((block) => (block.kind === "p" ? block.spans : []))
		.map((span) => (span.kind === "text" ? span.text : ""))
		.join("");
	assert.equal(text.includes("line 2599"), false);
	assert.equal(text.includes("line 0"), true);
});

test("safeUrl allows http/https/mailto and relative targets, refuses every other scheme", () => {
	assert.equal(safeUrl("https://x.test/a?b=1#c"), "https://x.test/a?b=1#c");
	assert.equal(safeUrl("http://x.test"), "http://x.test");
	assert.equal(safeUrl("mailto:a@b.test"), "mailto:a@b.test");
	assert.equal(safeUrl("/relative/path"), "/relative/path");
	assert.equal(safeUrl("#frag"), "#frag");
	assert.equal(safeUrl("docs/x.md"), "docs/x.md");
	// control characters and whitespace are stripped before the scheme is read
	assert.equal(safeUrl("java\nscript:alert(1)"), null);
	assert.equal(safeUrl(" javascript:alert(1)"), null);
	assert.equal(safeUrl("javascript:alert(1)"), null);
	assert.equal(safeUrl("JavaScript:alert(1)"), null);
	assert.equal(safeUrl("data:text/html;base64,AA"), null);
	assert.equal(safeUrl("vbscript:msgbox(1)"), null);
	assert.equal(safeUrl("file:///etc/passwd"), null);
	assert.equal(safeUrl(""), null);
	assert.equal(safeUrl("   "), null);
});

// ---------------------------------------------------------------------------
// Detail drawer helpers
// ---------------------------------------------------------------------------

test("dueLabel reads like the rail: overdue, today, soon, the plain day, an em dash", () => {
	const now = new Date(2025, 2, 10, 12, 0, 0).getTime();
	assert.equal(dueLabel("2025-03-09", now), "1d overdue");
	assert.equal(dueLabel("2025-03-06", now), "4d overdue");
	assert.equal(dueLabel("2025-03-10", now), "today");
	assert.equal(dueLabel("2025-03-11", now), "in 1d");
	assert.equal(dueLabel("2025-03-12", now), "in 2d");
	assert.equal(dueLabel("2025-03-20", now), "2025-03-20");
	assert.equal(dueLabel(undefined, now), "—");
	assert.equal(dueLabel(null, now), "—");
	assert.equal(dueLabel("", now), "—");
	assert.equal(dueLabel("not a date", now), "—");
});

test("isoDateTime is the local `YYYY-MM-DD HH:mm` used in tooltips and the rail footer", () => {
	const ts = new Date(2025, 2, 10, 9, 5, 30).getTime();
	assert.equal(isoDateTime(ts), "2025-03-10 09:05");
	assert.equal(isoDateTime(0), "");
	assert.equal(isoDateTime(Number.NaN), "");
});

test("toggleValue flips one multi-select entry without mutating the input", () => {
	const base = ["a", "b"];
	assert.deepEqual(toggleValue(base, "b"), ["a"]);
	assert.deepEqual(toggleValue(base, "c"), ["a", "b", "c"]);
	assert.deepEqual(base, ["a", "b"]);
	assert.deepEqual(toggleValue([], "x"), ["x"]);
});

test("toggleScopedValue keeps scoped labels mutually exclusive", () => {
	// an unscoped label toggles like any other
	assert.deepEqual(toggleScopedValue(["web"], "bug"), ["web", "bug"]);
	assert.deepEqual(toggleScopedValue(["web", "bug"], "bug"), ["web"]);
	// picking state::doing drops state::todo (same scope), other scopes survive
	assert.deepEqual(toggleScopedValue(["state::todo", "web", "priority::low"], "state::doing"), [
		"state::doing",
		"web",
		"priority::low",
	]);
	// picking the label that is already there removes it
	assert.deepEqual(toggleScopedValue(["state::todo", "web"], "state::todo"), ["web"]);
	// a second scope behaves the same way
	assert.deepEqual(toggleScopedValue(["priority::low", "state::todo"], "priority::high"), [
		"priority::high",
		"state::todo",
	]);
	// scope comparison and `state::*` spelling are case-insensitive (kernel rule):
	// a hand-written `State::Doing` in the list is the same label as `state::doing`
	assert.deepEqual(toggleScopedValue(["State::Doing", "web"], "state::todo"), ["state::todo", "web"]);
	assert.deepEqual(toggleScopedValue(["State::Doing", "web"], "state::doing"), ["web"]);
	assert.deepEqual(toggleScopedValue(["state::todo"], "STATE::TODO"), []);
	assert.deepEqual(toggleScopedValue(["state::todo"], "State::Done"), ["state::done"]);
	assert.deepEqual(toggleScopedValue(["priority::Low", "web"], "priority::high"), ["priority::high", "web"]);
	assert.deepEqual(toggleScopedValue(["priority::High", "web"], "priority::high"), ["web"]);
});

test("the detail drawer width and the rail collapse follow the media queries", () => {
	assert.equal(drawerWidthCss(1440), "880px");
	assert.equal(drawerWidthCss(1101), "880px");
	assert.equal(drawerWidthCss(1100), "780px");
	assert.equal(drawerWidthCss(900), "780px");
	assert.equal(drawerWidthCss(821), "780px");
	assert.equal(drawerWidthCss(820), "100%");
	assert.equal(drawerWidthCss(390), "100%");
	assert.equal(drawerWidthCss(Number.NaN), "880px");
	assert.equal(drawerRailOpen(1440), true);
	assert.equal(drawerRailOpen(821), true);
	assert.equal(drawerRailOpen(820), false);
	assert.equal(drawerRailOpen(390), false);
});

// ---------------------------------------------------------------------------
// Style + bundle contract
// ---------------------------------------------------------------------------

function readSource(name: string): string {
	return readFileSync(join(import.meta.dirname, name), "utf8");
}

function extractCss(): string {
	const css = readSource("web.tsx").match(/const CSS = `([\s\S]*?)`;/)?.[1] ?? "";
	assert.ok(css.length > 1000, "the CSS constant was not found in web.tsx");
	return css;
}

/** WCAG relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
	const value = hex.replace("#", "");
	const channels = [0, 2, 4].map((offset) => {
		const raw = Number.parseInt(value.slice(offset, offset + 2), 16) / 255;
		return raw <= 0.03928 ? raw / 12.92 : ((raw + 0.055) / 1.055) ** 2.4;
	});
	const [r, g, b] = channels as [number, number, number];
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two `#rrggbb` colours (order does not matter). */
function contrastRatio(a: string, b: string): number {
	const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
	return (high + 0.05) / (low + 0.05);
}

/** host tokens from `pi-web/web/src/styles.css` that the board is allowed to use */
const HOST_TOKENS = new Set([
	"--accent", "--accent-border", "--accent-contrast", "--accent-soft", "--accent-strong",
	"--amber", "--amber-border", "--amber-soft",
	/* the host sets this one only while a mobile keyboard is open (it and
	   `html.keyboard-open` come and go together), so the plugin reads it with
	   no fallback in two rules that only exist under that class */
	"--app-h",
	"--bg", "--bg-active", "--bg-elev", "--bg-elev-2", "--bg-hover", "--bg-popover",
	"--blue", "--border", "--border-strong",
	"--mono", "--purple", "--radius-sm",
	"--red", "--red-border", "--red-border-strong", "--red-soft", "--red-text", "--red-text-strong",
	"--sans", "--scrollbar-thumb", "--shadow-pop", "--shadow-sheet",
	"--text", "--text-dim", "--text-faint",
]);

/** the only plugin-local custom properties (layout + the couple of colours the host palette can not express) */
const LOCAL_TOKENS = new Set([
	"--kb-col-w", "--kb-radius-card", "--kb-radius-col", "--kb-drawer-w",
	"--kb-col-bg", "--kb-card-bg", "--kb-dot-dim",
	"--kb-card-shadow", "--kb-card-shadow-hover", "--kb-scrim",
]);

test("plugin CSS is theme-safe: host variables only, no hard-coded colours", () => {
	const css = extractCss();
	// every var() is a host token or a plugin-local one — a typo would silently
	// fall back to the browser default instead of following the theme
	for (const match of css.matchAll(/var\((--[a-z0-9-]+)\)/g)) {
		const name = match[1];
		assert.ok(HOST_TOKENS.has(name) || LOCAL_TOKENS.has(name), `unknown CSS variable ${name}`);
	}
	// no `var(--x, <dark fallback>)`: a fallback would win over the light theme
	assert.equal(/var\(\s*--[a-z0-9-]+\s*,/.test(css), false, "var() fallbacks shadow the host theme");
	// strip the plugin-local declarations, then no colour literal may be left
	const bare = css.replace(/^\s*--kb-[a-z0-9-]+\s*:[^;]*;/gm, "");
	assert.equal(/rgba?\(/.test(bare), false, "hard-coded rgb()/rgba() colour in the plugin CSS");
	assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(bare), false, "hard-coded hex colour in the plugin CSS");
	// and the plugin-local block stays small: only the tokens above exist
	for (const match of css.matchAll(/^\s*(--kb-[a-z0-9-]+)\s*:/gm)) {
		assert.ok(LOCAL_TOKENS.has(match[1]), `unexpected plugin-local token ${match[1]}`);
	}
	// the light theme overrides only the layer flip, the shadows, the scrim and the neutral dot
	const light = css.slice(css.indexOf(':root[data-theme="light"] .pi-kanban'));
	assert.ok(light.length > 0, "the light-theme override block is missing");
	for (const match of light.matchAll(/^\s*(--kb-[a-z0-9-]+)\s*:/gm)) {
		assert.ok(
			["--kb-col-bg", "--kb-card-bg", "--kb-dot-dim", "--kb-card-shadow", "--kb-card-shadow-hover", "--kb-scrim"].includes(
				match[1],
			),
			`light theme overrides ${match[1]}`,
		);
	}
});

test("the board layer flip (canvas < column < card) reads the host palette in both themes", () => {
	const css = extractCss();
	const tsx = readSource("web.tsx");
	// the canvas is the host canvas; the columns and the cards flip their elev layer
	// between themes (`bg-card` is `--bg-elev`, `bg-secondary` is `--bg-elev-2`), so
	// the light theme needs no plugin token: it is one Tailwind variant
	assert.match(css, /\.pi-kanban\s*\{[^}]*background: var\(--bg\);/);
	assert.match(tsx, /pi-kanban-col [^"`]*border bg-secondary[^"`]*dark:bg-card/, "the column surface flips");
	assert.match(tsx, /pi-kanban-card [^"`]*border bg-card[^"`]*dark:bg-secondary/, "the card surface flips");
	// the old per-theme layer tokens are gone (the flip is no longer CSS)
	for (const gone of ["--kb-col-bg", "--kb-card-bg", "--kb-dot-dim"]) {
		assert.equal(css.includes(gone), false, `${gone} is no longer a plugin token`);
	}
	// what the light theme still overrides is the shadows + the scrim (the host
	// palette can not express those)
	const light = css.slice(css.indexOf(':root[data-theme="light"] .pi-kanban'));
	assert.ok(light.length > 0, "the light-theme override block is missing");
	for (const match of light.matchAll(/^\s*(--kb-[a-z0-9-]+)\s*:/gm)) {
		assert.ok(
			["--kb-card-shadow", "--kb-card-shadow-hover", "--kb-scrim"].includes(match[1]),
			`the light theme overrides ${match[1]}`,
		);
	}
});

test("the neutral dot clears 3:1 against the surfaces it sits on in both themes", () => {
	const tsx = readSource("web.tsx");
	const css = extractCss();
	// the dot is a non-text 6–8px indicator, so it follows the host `--text-faint`
	// (`bg-faint`, bridged to `--color-faint`) in both themes instead of a lighter
	// grey the palette can not guarantee; there is no plugin dot token left
	assert.match(tsx, /dim: "bg-faint"/);
	assert.equal(css.includes("--kb-dot-dim"), false, "the dot is a host token now");
	// host token values from pi-web/web/src/styles.css (`--text-faint`, `--bg-elev`,
	// `--bg-elev-2`, `--bg-active` in both theme blocks)
	const themes = {
		light: { dot: "#5a6574", column: "#eef1f5", card: "#ffffff", chip: "#e1e6ed" },
		dark: { dot: "#788494", column: "#10151b", card: "#161c24", chip: "#202a37" },
	} as const;
	for (const [theme, values] of Object.entries(themes)) {
		for (const surface of ["column", "card", "chip"] as const) {
			const ratio = contrastRatio(values.dot, values[surface]);
			assert.ok(ratio >= 3, `${theme} dot on ${surface} is ${ratio.toFixed(2)}:1, under the 3:1 minimum`);
		}
	}
});

test("the new-item dialog is a kit AppDialog with Project / Title / Labels / Description only", () => {
	const tsx = readSource("web.tsx");
	// the form is a centred shadcn dialog (AppDialog) with kit Field/Input/Textarea
	assert.ok(tsx.includes("<AppDialog"), "the new-item form is the kit dialog");
	assert.ok(tsx.includes('title="New item"'), "with its title");
	assert.ok(tsx.includes("pi-kanban-dialog-new"), "and its marker class");
	for (const marker of [
		'<Field label="Project"',
		'<Field label="Title"',
		'<Field label="Labels"',
		'<Field label="Description"',
	]) {
		assert.ok(tsx.includes(marker), `the new-item dialog lost ${marker}`);
	}
	// an item has no status: the State select (and its `state::*` picker) is gone
	assert.equal(tsx.includes('pi-kanban-status-select'), false, "the State select is gone");
	assert.equal(tsx.includes('<Field label="State"'), false, "the State field is gone");
	assert.equal(tsx.includes("BUILT_IN_STATES"), false, "the four built-in states are gone");
	assert.equal(tsx.includes("defaultState"), false, "the state preset is gone");
	assert.equal(tsx.includes("pi-kanban-field"), false, "the hand-written field row is gone");
	// the list `+` presets labels instead: `labels = [column.label]`
	assert.ok(tsx.includes("labels = [label];"), "a list's + presets its own label");
	assert.ok(tsx.includes("labels: labelsFromText(labelsText)"), "the form sends labels only");
	assert.equal(tsx.includes("status: chosenState"), false, "the form no longer sends a status");
});

test("the stream indicator keeps its state readable when the label is hidden", () => {
	const tsx = readSource("web.tsx");
	// below 640px the visible label is dropped, so the state word lives on the container
	assert.ok(tsx.includes('aria-label={`Board stream: ${liveLabel}`}'), "the live dot carries an aria-label");
	assert.ok(tsx.includes('role="status"'), "and announces state changes");
	assert.ok(tsx.includes("title={`Board stream (SSE): ${liveLabel}`}"), "the tooltip names the state too");
	assert.match(tsx, /<span className="max-\[640px\]:hidden">\{liveLabel\}<\/span>/, "the label hides below 640px");
	// the dot itself is a Tailwind utility per connection state
	for (const state of ['liveState === "live"', 'liveState === "stale"']) {
		assert.ok(tsx.includes(state), `the live dot lost its ${state} tone`);
	}
});

test("a dirty draft survives the scrim click and the × — Escape is only swallowed inside a field", () => {
	const tsx = readSource("web.tsx");
	// the board drawer guards its own scrim
	assert.match(tsx, /className="pi-kanban-scrim[\s\S]{0,220}if \(!draftDirty\) setDetail\(null\)/);
	// both kit form dialogs refuse the dialog's OWN dismiss paths while the form is
	// dirty: the outside click, the × button and the tooltip Escape all arrive as
	// `onOpenChange(false)`
	assert.equal(tsx.split("if (dirty) return;").length - 1, 2, "both form dialogs guard a dirty close");
	// …but that guard does NOT cover Escape with focus outside a field: the panel's
	// window-Escape handler (unchanged since before the shadcn migration) closes the
	// open dialog unless the key came from a field, so a dirty draft can still be
	// closed by Escape there. Both facts are asserted so neither drifts silently.
	const panelEscape = tsx.slice(tsx.indexOf("// --- escape closes the drawer"), tsx.indexOf("// --- render ---"));
	assert.ok(panelEscape.length > 0, "the panel's window Escape handler was not found");
	assert.ok(panelEscape.includes("if (inField(event.target) || inField(document.activeElement)) return;"), "the panel Escape handler must still skip text fields");
	assert.ok(panelEscape.includes("setDetail(null);"), "the panel Escape handler still closes the open dialog itself");
	// the form dialogs rely on AppDialog's `ownsEscape` for the in-field rule
	assert.ok(tsx.includes("if (dirty) return;"), "the dirty guard is the dialog's own dismiss path");
	// every editable surface reports its draft state and clears it on unmount
	assert.equal(tsx.split("onDirtyChange={setDraftDirty}").length - 1, 4, "every editable surface passes onDirtyChange");
	assert.equal(tsx.split("useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])").length - 1, 3);
});

test("every tone the model can return has a dot utility and a text utility", () => {
	const tsx = readSource("web.tsx");
	const dotMap = /const TONE_DOT: Record<string, string> = \{([\s\S]*?)\n\};/.exec(tsx)?.[1] ?? "";
	const textMap = /const TONE_TEXT: Record<string, string> = \{([\s\S]*?)\n\};/.exec(tsx)?.[1] ?? "";
	for (const tone of new Set([...COLUMN_TONES, ...LABEL_TONES])) {
		const dot = new RegExp(`\\b${tone}:\\s*"(bg-[^"]+)"`).exec(dotMap);
		const text = new RegExp(`\\b${tone}:\\s*"(text-[^"]+)"`).exec(textMap);
		assert.ok(dot !== null, `no dot utility for the ${tone} tone`);
		assert.ok(text !== null, `no text utility for the ${tone} tone`);
		// every tone colour is a host token: bridged (`bg-primary`) or a single
		// `var(--x)` reference (`bg-[var(--blue)]`), never a literal
		for (const value of [dot[1], text[1]]) {
			assert.match(value, /^(bg|text)-(primary|warning|destructive|faint|muted-foreground|foreground)\b|^(bg|text)-\[var\(--[a-z-]+\)\]$/, `${tone}: ${value}`);
		}
	}
	// the scoped label chip colours its NAME segment from the same map
	assert.ok(tsx.includes("TONE_TEXT[tone]"), "the scoped chip name segment takes the tone text utility");
	assert.ok(tsx.includes("TONE_DOT[tone]"), "the plain chip dot takes the tone dot utility");
});

test("a scoped label is a two-colour pill: soft scope segment + solid name segment, no `::`", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	// the three tone maps the pill needs (the dot maps carry neither a fill nor an
	// on-solid text colour) — one host token per value, no literal, no color-mix
	const softMap = /const TONE_SOFT_BG: Record<string, string> = \{([\s\S]*?)\n\};/.exec(tsx)?.[1] ?? "";
	const solidMap = /const TONE_SOLID_BG: Record<string, string> = \{([\s\S]*?)\n\};/.exec(tsx)?.[1] ?? "";
	const onMap = /const TONE_ON_SOLID: Record<string, string> = \{([\s\S]*?)\n\};/.exec(tsx)?.[1] ?? "";
	assert.ok(softMap.length > 0, "TONE_SOFT_BG is missing from web.tsx");
	assert.ok(solidMap.length > 0, "TONE_SOLID_BG is missing from web.tsx");
	assert.ok(onMap.length > 0, "TONE_ON_SOLID is missing from web.tsx");
	const token = /^(bg|text)-(primary|warning|destructive|faint|muted-foreground|foreground|background)\b|^(bg|text)-\[var\(--[a-z-]+\)\]$/;
	for (const tone of new Set([...COLUMN_TONES, ...LABEL_TONES])) {
		const soft = new RegExp(`\\b${tone}:\\s*"(bg-[^"]+)"`).exec(softMap);
		const solid = new RegExp(`\\b${tone}:\\s*"(bg-[^"]+)"`).exec(solidMap);
		const on = new RegExp(`\\b${tone}:\\s*"(text-[^"]+)"`).exec(onMap);
		assert.ok(soft !== null, `no soft fill for the ${tone} tone`);
		assert.ok(solid !== null, `no solid fill for the ${tone} tone`);
		assert.ok(on !== null, `no on-solid text colour for the ${tone} tone`);
		for (const value of [soft[1], solid[1], on[1]]) {
			assert.match(value, token, `${tone}: ${value}`);
		}
	}
	// the pill itself: one container constant (no gap, no padding and no fill of its
	// own — the two segments own all three) + two flush spans
	assert.ok(tsx.includes("const LABEL_CHIP_SCOPED ="), "the scoped pill container is one constant");
	assert.ok(
		tsx.includes("pi-kanban-label pi-kanban-scoped inline-flex h-[18px] max-w-[130px] items-stretch gap-0 overflow-hidden rounded-full border-0 bg-transparent p-0"),
		"the pill keeps its marker classes and the chip geometry (items-stretch, no padding)",
	);
	assert.ok(tsx.includes("const CHIP_BTN_SCOPED ="), "the drawer chip has the same scoped container");
	for (const map of ["TONE_SOFT_BG[tone]", "TONE_SOLID_BG[tone]", "TONE_ON_SOLID[tone]", "TONE_TEXT[tone]", "TONE_DOT[tone]"]) {
		assert.ok(tsx.includes(map), `web.tsx lost the tone lookup ${map}`);
	}
	const chip = tsx.slice(tsx.indexOf("function LabelChipBody"), tsx.indexOf("function sortLabels"));
	assert.ok(chip.length > 100, "LabelChipBody was not found");
	const chipCode = chip.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	assert.equal(chipCode.includes("::"), false, "the scoped chip renders no `::` glyph any more");
	assert.equal((chipCode.match(/<span/g) ?? []).length, 2, "a scoped pill is exactly two segments");
	// the scope segment: soft tint + the tone's own text colour, no shrink
	assert.match(chipCode, /<span\s*\n?\s*className=\{`inline-flex flex-none items-center[^`]*\$\{TONE_SOFT_BG\[tone\][^`]*\$\{TONE_TEXT\[tone\]/, "the scope segment is the soft tint with tone text");
	// the value segment: solid fill + the on-solid text colour, allowed to shrink
	assert.match(chipCode, /<span\s*\n?\s*className=\{`inline-flex min-w-0 items-center[^`]*\$\{TONE_SOLID_BG\[tone\][^`]*\$\{TONE_ON_SOLID\[tone\]/, "the name segment is the solid tone");
	// a plain label is unchanged: dot + the whole label string
	assert.ok(chipCode.includes("TONE_DOT[tone] ?? TONE_DOT.dim"), "the plain chip keeps its tone dot");
	assert.ok(chipCode.includes("{label}"), "the plain chip still prints the whole label");
	assert.ok(chipCode.includes("{labelScope(label)}") && chipCode.includes("{labelName(label)}"), "the scoped pill prints both halves");
	// the tone names live in TSX only: no CSS rule came back for the pill
	assert.equal(extractCss().includes(".pi-kanban-scoped"), false, "the scoped pill is utilities only");
	for (const marker of ["LABEL_CHIP_SCOPED", "CHIP_BTN_SCOPED", "TONE_SOLID_BG", "pi-kanban-scoped"]) {
		assert.ok(bundle.includes(marker), `web.js is stale (missing ${marker})`);
	}
});

test("the leftover CSS is layout only: breakpoints, the mobile sheet, reduced motion — no component styling", () => {
	const css = extractCss();
	const tsx = readSource("web.tsx");
	const lines = css.trim().split("\n").length;
	assert.ok(lines <= 200, `the hand-written CSS grew back: ${lines} lines (budget 200)`);
	// the CSS breakpoints are exactly the ones the pure layout helpers compute
	for (const width of [BOARD_BREAKPOINTS.wide, BOARD_BREAKPOINTS.mid, BOARD_BREAKPOINTS.narrow]) {
		assert.match(css, new RegExp(`@media \\(max-width: ${width}px\\)`));
	}
	assert.match(css, new RegExp(`--kb-col-w: ${COLUMN_WIDTH_PX.wide}px`));
	assert.match(css, new RegExp(`--kb-col-w: ${COLUMN_WIDTH_PX.mid}px`));
	assert.match(css, new RegExp(`--kb-col-w: ${COLUMN_WIDTH_PX.narrow}px`));
	assert.match(css, /--kb-col-w: min\(82vw, 320px\)/);
	// the host's keyboard-open height and the phone bottom sheet are layout, so they
	// stay CSS; the sheet keeps its animation
	assert.match(css, /html\.keyboard-open \.pi-kanban-drawer \{ height: var\(--app-h\); \}/);
	assert.match(css, /\.pi-kanban\[data-kanban-filters="open"\] \.pi-kanban-filters \{/);
	assert.match(css, /@keyframes pi-kanban-sheet-in/);
	assert.match(css, /@keyframes pi-kanban-pulse/);
	// 641–820px parks one column per swipe gently; a phone snaps hard (one column per
	// flick) and a column may never be skipped — Tailwind utilities on the board now
	assert.ok(tsx.includes("max-[820px]:[scroll-snap-type:x_proximity]"), "the 641–820px snap is missing");
	assert.ok(tsx.includes("max-[640px]:[scroll-snap-type:x_mandatory]"), "the phone snap is missing");
	assert.ok(tsx.includes("max-[820px]:[scroll-snap-stop:always]"), "a column may be skipped");
	// ≥40px touch targets on the phone: 44px controls and the 40px card furniture
	assert.ok(tsx.includes("max-[820px]:h-11"), "no 44px touch target");
	assert.ok(tsx.includes("max-[820px]:h-10"), "no 40px touch target");
	assert.ok(tsx.includes('data-kit="icon-btn"') || css.includes('[data-kit="icon-btn"]'));
	// reduced motion covers the board + the sheets
	assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
	const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
	assert.match(reduced, /\.pi-kanban-skel \{ animation: none; \}/);
	assert.match(reduced, /\.pi-kanban-card\.dragging \{ transform: none; \}/);
	// …and the migration really removed the component styling: none of the old
	// component rules may come back (a regression here means a component fell back
	// to hand-written CSS). The reduced-motion list is the one place that still
	// names markers (it only turns transitions off).
	const cssNoMotion = css.slice(0, css.indexOf("@media (prefers-reduced-motion"));
	for (const gone of [
		".pi-kanban-card {",
		".pi-kanban-col {",
		".pi-kanban-col-head",
		".pi-kanban-drawer-head",
		".pi-kanban-drawer-body",
		".pi-kanban-article",
		".pi-kanban-rail {",
		".pi-kanban-rail-edit",
		".pi-kanban-detail-title",
		".pi-kanban-md ",
		".pi-kanban-md-",
		".pi-kanban-btn",
		".pi-kanban-label",
		".pi-kanban-chip-btn",
		".pi-kanban-state-chip",
		".pi-kanban-modal",
		".pi-kanban-sheet ",
		".pi-kanban-sheet-row",
		".pi-kanban-pop ",
		".pi-kanban-pop-opt",
		".pi-kanban-bar ",
		".pi-kanban-live",
		".pi-kanban-empty",
		".pi-kanban-notice",
		".pi-kanban-composer",
		".pi-kanban-comment",
		".pi-kanban-filters >",
		"scroll-snap-type",
	]) {
		if (gone === ".pi-kanban-filters >") continue; // the mobile sheet children keep layout rules
		assert.equal(cssNoMotion.includes(gone), false, `the hand-written CSS still styles ${gone}`);
	}
});

test("the detail drawer is an article + property rail built from Tailwind utilities (v2 contract)", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	// markdown is rendered as React elements: there is no innerHTML surface at all.
	// (The bundle's one `dangerouslySetInnerHTML` is Radix's `Select` injecting its
	// own constant hidden-scrollbar `<style>` — no interpolation, no app markup.)
	assert.equal(tsx.includes("dangerouslySetInnerHTML"), false, "web.tsx must not inject HTML");
	const innerHtml = [...bundle.matchAll(/dangerouslySetInnerHTML/g)].length;
	assert.equal(innerHtml, 1, "the only innerHTML surface left in the bundle is Radix Select's style tag");
	assert.match(
		bundle,
		/dangerouslySetInnerHTML: \{ __html: `\[data-radix-select-viewport\]\{[^`$]*\}` \}/,
		"the bundle's innerHTML use is the vendored Radix Select scrollbar style (a constant)",
	);
	assert.ok(tsx.includes('target="_blank"'), "markdown links open in a new tab");
	assert.ok(tsx.includes('rel="noopener noreferrer"'), "and never leak the opener");
	assert.ok(tsx.includes("safeUrl("), "markdown URLs go through safeUrl");
	// the rail column is 232px in both the grid and the hairline gradient
	const body = /pi-kanban-detail-body ([^"`]+)"/.exec(tsx)?.[1] ?? "";
	assert.ok(body.includes("grid-cols-[minmax(0,1fr)_232px]"), `the article/rail grid is missing: ${body}`);
	assert.ok(
		body.includes("bg-[linear-gradient(to_left,var(--bg)_232px,var(--border)_232px,var(--border)_233px,transparent_233px)]"),
		"the rail column keeps its surface + hairline",
	);
	assert.ok(body.includes("max-[820px]:grid-cols-1"), "the rail stacks below 820px");
	// the detail drawer (and its loading skeleton) widen to 880px; the form dialogs are
	// the kit AppDialog (560px), the delete confirm 420px
	assert.equal(tsx.split("[--kb-drawer-w:880px]").length - 1, 2, "the detail drawer + its skeleton share the 880px width");
	assert.match(tsx, /pi-kanban-dialog-new [^"]*max-w-\[min\(560px/, "the new-item dialog is 560px");
	assert.match(tsx, /pi-kanban-dialog-confirm [^"]*max-w-\[min\(420px/, "the delete confirm is 420px");
	// the layout CSS keeps the 560px default and the 780px breakpoint of the drawer
	const css = extractCss();
	assert.match(css, /--kb-drawer-w: 560px;/);
	const wide = css.slice(css.indexOf("@media (max-width: 1100px)"));
	assert.match(wide, /\{ --kb-drawer-w: 780px; \}/);
	// the rail never scrolls on its own (a scroll container would clip the popovers)
	const rail = /const RAIL =\s*\n?\s*"([^"]+)"/.exec(tsx)?.[1] ?? "";
	assert.ok(rail.includes("sticky top-0"), "the rail is sticky on a wide board");
	assert.equal(/overflow-y|overflow-auto/.test(rail), false, "the rail must not be a scroll container");
	// the drawer's vocabulary survives the migration (markers the e2e checks address)
	for (const marker of [
		"pi-kanban-detail-title",
		"pi-kanban-title-input",
		"pi-kanban-detail-meta",
		"pi-kanban-detail-key",
		"pi-kanban-detail-edit",
		"pi-kanban-detail-menu-btn",
		"pi-kanban-edit-save",
		"pi-kanban-activity-controls",
		"pi-kanban-activity-order",
		"pi-kanban-composer",
		"pi-kanban-desc-actions",
		"pi-kanban-desc-empty",
		"pi-kanban-desc-textarea",
		"pi-kanban-md",
		"pi-kanban-md-p",
		"pi-kanban-md-h",
		"pi-kanban-md-code",
		"pi-kanban-md-inline-code",
		"pi-kanban-md-quote",
		"pi-kanban-md-hr",
		"pi-kanban-md-img",
		"pi-kanban-md-brokenimg",
		"pi-kanban-rail",
		"pi-kanban-rail-summary",
		"pi-kanban-rail-edit",
		"pi-kanban-rail-related",
		"pi-kanban-chip-btn",
		"pi-kanban-editable",
		"pi-kanban-inline-input",
		"pi-kanban-pop",
		"pi-kanban-pop-filter",
		"pi-kanban-pop-opt",
		"pi-kanban-pop-foot",
		"pi-kanban-dc-section",
		"pi-kanban-comment",
		"data-kb-field",
		"data-kb-pop-toggle",
		"aria-controls",
		"pi-kanban-pop-${field}",
	]) {
		assert.ok(tsx.includes(marker), `web.tsx lost ${marker}`);
		assert.ok(bundle.includes(marker), `web.js is stale (missing ${marker})`);
	}
	// the detail drawer's permanent textareas are the description editor + the
	// comment composer; every other value is a display element until it is clicked.
	// Both are the shadcn `Textarea` now — no bare `<textarea>`/`<input>` is left in
	// the drawer: the inline editors (title, weight, parent) and the child / link
	// add-rows are the shadcn `Input`, and the popover's filter field is the
	// `CommandInput` of the shadcn `Command`.
	const drawer = tsx.slice(tsx.indexOf("function ItemDrawer("), tsx.indexOf("// Drag helpers"));
	assert.equal(drawer.includes("Save changes"), false, "the detail drawer has no always-visible save bar");
	assert.equal((drawer.match(/<textarea/g) ?? []).length, 0, "no bare <textarea> left in the drawer");
	assert.equal((drawer.match(/<Textarea/g) ?? []).length, 2, "the description editor + the comment composer (shadcn Textarea)");
	assert.equal((drawer.match(/<input/g) ?? []).length, 0, "no bare <input> left in the drawer");
	assert.equal((drawer.match(/<Input/g) ?? []).length, 6, "title, weight, parent + the child/link add-rows (shadcn Input)");
	assert.equal((drawer.match(/<CommandInput/g) ?? []).length, 1, "the popover filter is the shadcn Command input");
	for (const marker of ["<Input", "<Textarea", "<Command", "<Popover", "<Collapsible", "<Progress", "<Avatar"]) {
		assert.ok(drawer.includes(marker), `the drawer lost the shadcn primitive ${marker}`);
	}
	// the drawer has no State rail group any more: the console / chips are gone
	assert.equal(drawer.includes("<Toggle"), false, "the State chips (Toggle) are gone");
	assert.equal(drawer.includes("pi-kanban-state-chips"), false, "the State chip group is gone");
	// the header is `<project>#<number>` + Edit + `…` + reload + close; the article
	// body is the title, the description, Children, Linked Items and Activity
	assert.ok(drawer.includes("{item.project}#{item.number}"), "the header shows project#number");
	assert.ok(drawer.includes('data-kb-field="edit"'), "the header's Edit toggle");
	assert.ok(drawer.includes("aria-pressed={editing}"), "and announces its pressed state");
	assert.ok(drawer.includes('<DropdownMenuItem variant="destructive" disabled={busy} onSelect={openDeleteConfirm}>'), "Delete… lives in the `…` menu and asks through the kit confirm");
	assert.equal(drawer.includes("pi-kanban-confirm flex"), false, "the drawer's inline delete confirmation is gone");
	const railBlock = drawer.slice(drawer.indexOf("className={RAIL}"));
	const article = drawer.slice(0, drawer.indexOf("className={RAIL}"));
	// Linked Items moved off the rail into the article (the marker classes stay)
	assert.equal(railBlock.includes("pi-kanban-rail-related"), false, "Related is no longer a rail group");
	assert.ok(article.includes("pi-kanban-rail-related"), "the article carries the Linked Items section");
	assert.ok(article.includes("actions.unlink(link.type, link.item)"), "Linked Items can unlink");
	assert.ok(article.includes("onClick={addLink}"), "Linked Items can link (the composer commits through addLink)");
	assert.ok(article.includes("Linked Items"), "the section is titled Linked Items");
	assert.equal(drawer.includes(">Links<"), false, "no second Links section");
	// the article's sections in order: title, description, Children, Linked Items, Activity
	for (const [before, after] of [
		["pi-kanban-detail-title", "pi-kanban-desc"],
		["pi-kanban-dc-section", "pi-kanban-rail-related"],
		["pi-kanban-rail-related", "pi-kanban-activity-controls"],
		["pi-kanban-activity-controls", "pi-kanban-composer flex"],
	]) {
		const head = article.indexOf(before);
		const tail = article.indexOf(after);
		assert.ok(head >= 0 && tail > head, `${before} must come before ${after} in the article`);
	}
	assert.ok(article.includes("Children"), "Children stay in the article body");
	assert.ok(article.includes("Activity"), "the merged Activity section is in the article body");
	// the head of the drawer has no Claim / Close / Delete buttons any more
	assert.ok(drawer.includes('onSelect={() => (mine ? actions.release() : actions.claim())}'), "Claim/Release is a menu item");
	assert.ok(drawer.includes('onSelect={() => actions.setArchived(item.archived !== true)}'), "Close/Reopen is a menu item");
	assert.equal(article.includes("onClick={() => actions.claim()}"), false, "no bare Claim button in the article");
	assert.equal(article.includes("onClick={() => actions.setArchived"), false, "no bare Close button in the article");
});

test("K3: the last hand-written controls are the shadcn primitives, not self-drawn ARIA", () => {
	const tsx = readSource("web.tsx");
	const css = extractCss();
	// every primitive the K3 pass reached is imported by path from the host (the
	// bundle inlines them; `web-shadcn.test.ts` checks the @source list covers them)
	for (const specifier of [
		"@/components/ui/avatar",
		"@/components/ui/badge",
		"@/components/ui/card",
		"@/components/ui/checkbox",
		"@/components/ui/collapsible",
		"@/components/ui/command",
		"@/components/ui/empty",
		"@/components/ui/popover",
		"@/components/ui/progress",
		"@/components/ui/select",
		"@/components/ui/sheet",
		"@/components/ui/skeleton",
	]) {
		assert.ok(tsx.includes(`from "${specifier}"`), `web.tsx must import ${specifier}`);
	}
	// no hand-written form control / hand-written ARIA is left in the facet
	// (comments are stripped: the prose explains what was replaced)
	const code = tsx.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
	for (const legacy of ["<select", "<details", "<summary", 'role="checkbox"', 'role="button"']) {
		assert.equal(code.includes(legacy), false, `web.tsx still hand-writes ${legacy}`);
	}
	assert.equal(tsx.includes("<svg"), false, "web.tsx must not hand-write an <svg> icon");
	// 1. Collapsible: the ≤820px Properties fold is the only Collapsible left (the
	// drawer's History fold became the merged Activity section)
	assert.equal((tsx.match(/<Collapsible\b/g) ?? []).length, 1, "the rail fold is the only Collapsible");
	assert.equal((tsx.match(/<CollapsibleTrigger asChild>/g) ?? []).length, 1, "its trigger is an asChild Button");
	assert.equal((tsx.match(/<CollapsibleContent/g) ?? []).length, 1, "and its body a CollapsibleContent");
	assert.equal(tsx.includes("pi-kanban-details"), false, "the History fold is gone");
	assert.match(
		tsx,
		/const RAIL_SUMMARY =\s*\n?\s*"pi-kanban-rail-summary hidden min-h-11 w-full/,
		"the rail fold trigger keeps its marker + 44px target",
	);
	assert.ok(tsx.includes("group-data-[state=open]/railprops:rotate-90"), "the rail chevron rotates on data-state");
	// 2. chips: the label chips are Badges (the drawer's State chips — and their
	// `Toggle` — went with the status model: labels only now)
	assert.ok(tsx.includes("function ColumnCount"), "the count pill helper stays");
	assert.match(tsx, /<Badge\s+variant="secondary"\s+className=\{LABEL_CHIP_PLAIN\}/s, "the plain chips are Badges");
	assert.equal(tsx.includes('from "@/components/ui/toggle"'), false, "the State chip Toggle is gone");
	assert.equal(tsx.includes("pi-kanban-state-chip"), false, "the State chip markers are gone");
	// 3. the selects are the shadcn Select (sentinel for the empty option)
	assert.equal((tsx.match(/<SelectTrigger/g) ?? []).length, 5, "five SelectTriggers (new-item project, board view, assignee, label, Activity order)");
	assert.equal((tsx.match(/<SelectContent/g) ?? []).length, 5, "each select has its content");
	assert.equal((tsx.match(/<SelectGroup>/g) ?? []).length, 6, "new-item project / board view / assignee + the label filter's Any / Labels groups + the Activity order");
	assert.equal((tsx.match(/<SelectLabel>/g) ?? []).length, 1, "the label filter keeps its single Labels group heading");
	// 4. the drawer's inputs / textareas are the shadcn Input / Textarea
	assert.ok(tsx.includes("import { Input } from \"@/components/ui/input\""), "the drawer fields are shadcn Input");
	assert.equal((tsx.match(/<input/g) ?? []).length, 0, "no bare <input> anywhere in the facet");
	assert.equal((tsx.match(/<textarea/g) ?? []).length, 0, "no bare <textarea> anywhere in the facet");
	// 5. the rail popovers are Popover + Command (cmdk) with the marker set
	assert.equal((tsx.match(/<Popover\b/g) ?? []).length, 1, "one Popover component is rendered per rail group");
	assert.ok(tsx.includes('import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command"'), "the option list is shadcn Command");
	assert.ok(tsx.includes("shouldFilter={false}"), "the popover filters itself (the query drives the options)");
	assert.match(tsx, /<CommandInput\b(?:(?!>).)*className="pi-kanban-pop-filter /s, "the filter field keeps its marker");
	assert.equal((tsx.match(/className="pi-kanban-pop-opt /g) ?? []).length, 2, "both the option rows and the Add row are CommandItems");
	// …and the Add list picker is a Command inside the kit AppDialog (label list)
	assert.equal((tsx.match(/className="pi-kanban-addlist-opt /g) ?? []).length, 2, "the Add list options + the new-label row");
	assert.match(tsx, /<CommandInput\b(?:(?!>).)*className="pi-kanban-addlist-filter /s, "the Add list search field keeps its marker");
	assert.ok(tsx.includes("data-checked={popSel.includes(option)"), "selection rides cmdk's data-checked (the shadcn CheckIcon)");
	assert.ok(tsx.includes("onSelect={() => setPopSel(toggle(popSel, option))}"), "clicking a CommandItem toggles the selection");
	assert.ok(tsx.includes("onInteractOutside"), "a click on the popover's own trigger is let through");
	// 6. the card is a Card whose own control is a real Button (no nested buttons)
	assert.match(tsx, /<Card\s+className=\{`pi-kanban-card /s, "the card surface is the shadcn Card");
	assert.match(tsx, /<Button\s+type="button"\s+variant="ghost"\s+className="pi-kanban-card-open /s, "the card's title row is a Button");
	assert.ok(tsx.includes("aria-label={`${key} ${item.title}`}"), "the card control keeps its accessible name");
	assert.ok(tsx.includes("onKeyDown={(event) => onKeyDown(event, item)}"), "the card control owns the keyboard");
	assert.equal((tsx.match(/<Card\b/g) ?? []).length, 1, "only the board card is a Card");
	// 7. skeleton / progress / avatar / empty
	assert.equal((tsx.match(/<Skeleton className=\{SKEL\}/g) ?? []).length, 13, "every skeleton bar is the shadcn Skeleton");
	assert.ok(tsx.includes('animate-[pi-kanban-pulse_1.4s_ease-in-out_infinite]'), "the skeleton keeps its own pulse keyframes");
	assert.ok(tsx.includes("<Progress"), "the child progress is the shadcn Progress");
	assert.ok(tsx.includes("value={progressPct}"), "the progress is driven by the done/total ratio");
	assert.ok(tsx.includes("title={`${progress.done}/${progress.total} done`}"), "the progress keeps its done/total tooltip");
	assert.ok(tsx.includes("aria-label={`${progress.done} of ${progress.total} children done`}"), "and names its value (the vendored Progress drops Radix's aria-valuenow)");
	assert.ok(tsx.includes(`className={\`\${PROGRESS} [&>[data-slot=progress-indicator]]:bg-primary\`}`), "the progress keeps its 3px track + primary fill");
	assert.match(tsx, /<Empty className="pi-kanban-empty /, "the empty screens are the shadcn Empty");
	assert.equal((tsx.match(/<EmptyTitle /g) ?? []).length, 1, "one EmptyTitle inside the shared EmptyState");
	assert.equal((tsx.match(/EmptyState\b/g) ?? []).length >= 6, true, "all empty screens still render through EmptyState");
	for (const text of ["Create your first project", "Unknown project", "No items match your filters", "No items yet"]) {
		assert.ok(tsx.includes(text), `the empty screen copy is gone: ${text}`);
	}
	// 8. the move sheet is the shadcn Sheet (side=bottom); the filters sheet rows use Checkbox
	assert.match(tsx, /<Sheet\s+open\s+onOpenChange=/s, "the move sheet is a controlled Radix Sheet");
	assert.match(tsx, /<SheetContent\s+side="bottom"\s+showCloseButton={false}\s+className="pi-kanban-sheet /s, "the sheet is bottom-anchored with its own close button");
	assert.ok(tsx.includes("max-h-[82dvh]"), "the sheet keeps its 82dvh cap");
	assert.ok(tsx.includes("pb-[env(safe-area-inset-bottom,0px)]"), "and clears the safe area");
	assert.ok(tsx.includes("onCloseAutoFocus={(event) => event.preventDefault()}"), "the plugin owns the focus hand-back");
	// 9. the `⋮` is the kit IconButton and the `+N closed` chip a Badge
	assert.match(tsx, /<Badge\s+asChild\s+variant="secondary"\s+className="pi-kanban-closed-chip /s, "the closed chip is a Badge");
	// the hand-written CSS did not grow back: layout only, under the 120-line budget
	const lines = css.trim().split("\n").length;
	assert.ok(lines <= 120, `the hand-written CSS grew back: ${lines} lines (budget 120)`);
	assert.equal(css.includes("pi-kanban-details"), false, "the History fold needs no hand-written rule");
	assert.equal(css.includes("pi-kanban-pop"), false, "the popover needs no hand-written rule");
});
test("List Options: a Radix DropdownMenu of menuitemcheckbox rows that writes the project's board config", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const css = extractCss();
	// the List Options are NOT a BoardFilter: not in the query text, not counted by
	// activeFilterCount and `Clear` leaves them alone
	assert.deepEqual(Object.keys(EMPTY_FILTERS), ["q", "assignee", "label"]);
	assert.equal(tsx.includes("pi-kanban-toggle"), false, "the toolbar Show closed toggle is gone");
	assert.equal(tsx.includes("Hide closed items"), false, "and so is its pressed/hover copy");
	assert.equal(tsx.includes("aria-pressed={showClosed}"), false, "no pressed-state closed toggle");
	assert.deepEqual(DEFAULT_LIST_OPTIONS, { showOpenList: true, showClosedList: false });
	// the menu is shadcn/Radix: `role=menu` + `role=menuitemcheckbox` + aria-checked,
	// aria-expanded on the trigger, Escape / outside click closing and focus return
	// all come from the primitive (no hand-written menu, no hand-written ARIA)
	for (const marker of [
		"<DropdownMenu ",
		"<DropdownMenuTrigger asChild>",
		"<DropdownMenuContent",
		"<DropdownMenuCheckboxItem",
	]) {
		assert.ok(tsx.includes(marker), `the List Options menu lost ${marker}`);
	}
	assert.equal(
		tsx.split("<DropdownMenuCheckboxItem").length - 1,
		2,
		"Show Open list and Show Closed list are the two menuitemcheckboxes",
	);
	assert.ok(tsx.includes("checked={listOptions.showOpenList}"), "Open is driven by board.listOptions");
	assert.ok(tsx.includes("checked={listOptions.showClosedList}"), "Closed is driven by board.listOptions");
	assert.ok(tsx.includes("const listOptions: BoardListOptions = listOptionsOf(payload);"));
	assert.ok(tsx.includes("Show Open list") && tsx.includes("Show Closed list"));
	// a click persists the project's board config through project_update
	assert.ok(
		tsx.includes('void run("project_update", { project: selected, patch: { board: { showClosedList: next } } });'),
		"Show Closed list writes patch.board.showClosedList",
	);
	assert.ok(
		tsx.includes('void run("project_update", { project: selected, patch: { board: { showOpenList: next } } });'),
		"Show Open list writes patch.board.showOpenList",
	);
	// the global overview has its own board config (projects.json.globalBoard): the
	// same two switches write it through `global_board_update`, nothing is disabled
	assert.ok(
		tsx.includes('void run("global_board_update", { patch: { showClosedList: next } });'),
		"Show Closed list writes the global board config in the global overview",
	);
	assert.ok(
		tsx.includes('void run("global_board_update", { patch: { showOpenList: next } });'),
		"Show Open list writes the global board config in the global overview",
	);
	assert.equal(tsx.includes("disabled={globalView}"), false, "nothing in the menu is gated on the global view");
	assert.equal(tsx.includes("select a project to change them"), false, "and there is no 'select a project' hint");
	assert.ok(tsx.includes("const closedShown = listOptions.showClosedList;"));
	// the global overview no longer fakes a Closed list with a local includeArchived
	// toggle: its Closed column comes from its board config like a project's
	assert.equal(tsx.includes("showClosedLocal"), false, "the local closed fallback is gone");
	assert.equal(tsx.includes("filter.includeArchived"), false, "no local includeArchived fallback on the board query");
	assert.equal(tsx.includes("query.includeArchived"), false, "no local includeArchived fallback on the stream");
	assert.equal(tsx.includes("includeArchived"), false, "the closed toggle is a board config, not a filter");
	// the hand-written menu (outside-click listener, Escape handler, focus return) is
	// gone: Radix DropdownMenu owns dismissal, focus and the aria wiring
	for (const legacy of ["listMenuRef", "listMenuBtnRef", "pi-kanban-menuitem", "pi-kanban-menu-check"]) {
		assert.equal(tsx.includes(legacy), false, `the hand-written menu is still in web.tsx (${legacy})`);
	}
	// the data hooks the component and the browser checks address stay (the bundle
	// spells JSX props as `"data-kanban-listoption": "show-open-list"`)
	for (const hook of [
		'data-kanban-listoption="show-open-list"',
		'data-kanban-listoption="show-closed-list"',
		"pi-kanban-listmenu-btn",
	]) {
		assert.ok(tsx.includes(hook), `web.tsx lost ${hook}`);
		assert.ok(bundle.includes(hook.replace("=", '": ')), `web.js is stale (missing ${hook})`);
	}
	// the mobile filters sheet carries the same two switches
	assert.ok(tsx.includes('data-kanban-sheet-row="show-open-list"'));
	assert.ok(tsx.includes('data-kanban-sheet-row="show-closed-list"'));
	assert.equal(tsx.includes('data-kanban-sheet-row="show-closed"'), false, "the old sheet row is gone");
	// the drawer rail is labels only now: the State chip group (and its pressed
	// tone) is gone, the scoped label chips stay Tailwind utilities
	assert.equal(tsx.includes("STATE_CHIP"), false, "the State chip constant is gone");
	assert.equal(tsx.includes("pi-kanban-state-chips"), false, "the State chip group is gone");
	assert.ok(tsx.includes("max-[820px]:h-11"), "the phone controls grow to 44px");
	assert.ok(tsx.includes("pi-kanban-chip-btn"), "web.tsx lost the drawer chip marker");
	assert.ok(tsx.includes("isScopedLabel(label) ? LABEL_CHIP_SCOPED : LABEL_CHIP"), "the scoped chip keeps its dual-segment layout");
	// the tone colours come from the maps, not from CSS rules
	assert.equal(css.includes(".pi-kanban-scoped"), false, "the scoped chip CSS is gone");
	// the sheet rows are 52px high on a phone (SHEET_ROW), the state chips 44px
	assert.ok(tsx.includes("min-h-[52px]"), "the sheet rows keep their 52px touch height");
	// reduced motion covers the migrated kit controls too
	const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
	for (const selector of [".pi-kanban-col-handle", "[data-kit=\"icon-btn\"]"]) {
		assert.ok(reduced.includes(selector), `reduced motion ignores ${selector}`);
	}
	assert.equal(reduced.includes("pi-kanban-state-chip"), false, "the State chip selector is gone");
});

test("close/delete: the closed chip/confirm surfaces stay, the card buttons are gone", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const css = extractCss();
	// the reduced-motion list is the only place a marker may still be named
	const cssNoMotion = css.slice(0, css.indexOf("@media (prefers-reduced-motion"));
	// the closed chip, the card's quick actions and the confirm surfaces are Tailwind
	// utilities now; the CSS keeps no rule for any of them
	for (const selector of [
		".pi-kanban-closed-chip",
		".pi-kanban-card-actions",
		".pi-kanban-card-btn",
		".pi-kanban-modal",
		".pi-kanban-confirm",
	]) {
		assert.equal(cssNoMotion.includes(selector), false, `the hand-written CSS still styles ${selector}`);
	}
	// …but reduced motion still turns their transitions off
	const motion = css.slice(css.indexOf("@media (prefers-reduced-motion"));
	for (const selector of [".pi-kanban-closed-chip", ".pi-kanban-card-more"]) {
		assert.ok(motion.includes(selector), `reduced motion ignores ${selector}`);
	}
	// the card carries NO Close / Reopen / Delete buttons any more: the hover/touch
	// quick-action row and the `⋮` sheet rows that mirrored them are gone — Close and
	// Delete are drawer actions now (the card keeps its chips, meta, drag and `⋮`)
	assert.equal(tsx.includes("pi-kanban-card-actions"), false, "the card's quick-action row is gone");
	assert.equal(tsx.includes("pi-kanban-card-btn"), false, "the card's quick-action buttons are gone");
	assert.equal(tsx.includes("stopPress"), false, "no card quick action swallows pointerdown");
	assert.equal(tsx.includes("Close — hide it from the board"), false, "no card Close tooltip");
	assert.equal(tsx.includes("Reopen — show it on the board again"), false, "no card Reopen tooltip");
	assert.equal(tsx.includes('data-kanban-sheet-row="archive"'), false, "the `⋮` sheet has no Close/Reopen row");
	assert.equal(tsx.includes('data-kanban-sheet-row="delete"'), false, "the `⋮` sheet has no Delete row");
	assert.equal(bundle.includes("pi-kanban-card-actions"), false, "web.js has no card quick actions");
	assert.equal(bundle.includes("Close — hide it from the board"), false, "web.js has no card Close button");
	// the card's own control, its `⋮` and the label chips survive
	assert.ok(tsx.includes("pi-kanban-card-open"), "the card keeps its open Button");
	assert.ok(tsx.includes("pi-kanban-card-more"), "the card keeps its `⋮` trigger");
	// the closed chip is a 40px target on a phone
	assert.match(tsx, /pi-kanban-closed-chip [^"]*max-\[820px\]:h-10/, "the closed chip grows on a phone");
	assert.ok(tsx.includes("max-[820px]:h-10"), "a 40px touch target is still in use");
	// the delete confirmation is the kit dialog with the warning colours
	assert.ok(tsx.includes("pi-kanban-dialog-confirm"), "the confirm dialog marker is gone");
	assert.ok(tsx.includes("border-warning-border bg-warning-soft"), "the confirm warning keeps the amber surface");
	// The drawer's `Delete…` asks through the same kit dialog as the card's: the
	// inline `pi-kanban-confirm` block is gone, so removing an item has ONE question
	assert.equal(tsx.includes("pi-kanban-confirm flex"), false, "the inline drawer confirmation is gone");
	assert.ok(tsx.includes("requestDelete: () => {"), "the drawer routes its delete through the panel's confirm");
	assert.ok(tsx.includes("setCardDelete(item);"), "the drawer's Delete… snapshots the item for the kit confirm");
	assert.equal(tsx.includes("onConfirmChange"), false, "no drawer-owned Escape guard is left");
	// a closed item reads "closed" in the UI (the store/wire still says archived)
	assert.equal(tsx.includes('title="closed (archived)"'), true);
	// the card keydown belongs to the card itself, never to a nested button
	assert.ok(tsx.includes("if (event.target !== event.currentTarget) return;"), "the card keydown ignores its buttons");
	// loadItem closes the drawer when the item is gone
	assert.ok(tsx.includes('reply.code === "not-found"'), "a deleted item closes the drawer");
	// a `conflict` on the card's delete does not loop on a stale rev: the RPC
	// failure keeps the store's `current` item and the modal takes it over (or
	// closes when there is nothing left to confirm)
	assert.ok(tsx.includes("...(current === undefined ? {} : { current })"), "the RPC failure forwards `current`");
	assert.ok(
		tsx.includes("const current = isRecord(raw.current) ? (raw.current as unknown as KanbanItemView) : undefined;"),
		"call() reads the on-disk item a conflict reports",
	);
	assert.match(tsx, /if \(failure\.code === "conflict"\) \{\s*\n\s*setCardDelete\(failure\.current \?\? null\);/, "the delete modal refreshes its snapshot on conflict");
	assert.match(tsx, /\} else if \(failure\.code === "not-found"\) \{\s*\n\s*setCardDelete\(null\);/, "and closes when the item is gone");
	assert.ok(bundle.includes("failure.code === \"conflict\""), "the bundle carries the conflict refresh");
});

test("the redesign keeps every interaction and the bundle is rebuilt from web.tsx", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const markers = [
		// interactions the board had before the redesign — none may disappear
		"aria-modal", "pi-kanban-action", "pi-kanban-ghost",
		"data-kanban-column", "data-kanban-card", "data-kanban-detail", "data-kanban-detail-loading",
		"All projects", "New project", "Anyone", "Any label", "Retry",
		"Claim", "Release", "Close this item", "Reopen this item",
		"Assignees", "Labels", "Description", "Children", "Comments", "History", "Activity", "Linked Items",
		"pi-kanban-label-pool", "expectedRev", "project_delete", "project_create", "project_update",
		"global_board_update",
		"onPointerDown", "resolveDropTarget", "planDrop", "dropLineIndex", "pointermove",
		// the redesign itself (marker hooks the browser checks address)
		"pi-kanban-live", "pi-kanban-filter-chip", "pi-kanban-resultcount", "pi-kanban-scrim",
		"pi-kanban-skel", "pi-kanban-col-actions",
		"data-kanban-loading", "pi-kanban-empty",
		// close / delete: the +N closed chip and the one kit delete confirmation (the
		// card's buttons and the drawer's inline question are both gone)
		"Delete…", "pi-kanban-closed-chip",
		"pi-kanban-dialog-confirm", "pi-kanban-dialog-new", "pi-kanban-dialog-project",
		"closed (archived)", "Delete anyway",
		// the GitLab board lists: List Options menu, scoped label chips, label lists
		"data-kanban-list", "data-kanban-listoption", "pi-kanban-listmenu-btn", "pi-kanban-listmenu-content",
		"List options", "Show Open list", "Show Closed list",
		"labelScope", "labelName", "currentListId",
		"show-open-list", "show-closed-list",
		// GitLab's Add list / reorder / Remove list and the drawer's Linked Items
		"data-kanban-addlist", "pi-kanban-addlist", "Add list",
		"data-kanban-column-handle", "data-kanban-column-menu", "data-kanban-column-remove",
		"data-kanban-column-move", "Move list left", "Move list right", "Remove list",
		// the fold chevron + the two-tone scoped pill
		"data-kanban-column-collapse", "Collapse list", "Expand list", "pi-kanban-col-fold",
		"pi-kanban-scoped", "TONE_SOFT_BG", "TONE_SOLID_BG", "TONE_ON_SOLID",
		"pi-kanban-col-menu-btn", "pi-kanban-rail-related", "Related",
		// the drawer's header (Edit + `…` menu) and the merged Activity feed
		"pi-kanban-detail-key", "pi-kanban-detail-edit", "pi-kanban-detail-menu-btn",
		"pi-kanban-detail-menu-content", "Item actions",
		"pi-kanban-activity-controls", "pi-kanban-activity-order", "Newest First", "Oldest First",
		"mergeActivity", "pi-kanban-composer", "pi-kanban-event",
		// the mobile board: one-row toolbar, column strip, bottom sheets, card `⋮`
		"pi-kanban-bar-break", "pi-kanban-filters",
		"pi-kanban-cols-nav", "pi-kanban-cols-tab", "pi-kanban-filterbtn",
		"pi-kanban-card-row", "pi-kanban-card-more",
		"pi-kanban-sheet", "pi-kanban-sheet-scrim", "pi-kanban-sheet-row",
		"data-kanban-sheet", "data-kanban-layout", "data-kanban-filters",
		"data-kb-wide-only", "data-kanban-sheet-row", "data-kanban-sheet-label",
		"pi-kanban-labels-sheet", "Filters", "Filters and board tools", "Refresh board",
	];
	for (const marker of markers) {
		assert.ok(tsx.includes(marker), `web.tsx lost ${marker}`);
		assert.ok(bundle.includes(marker), `web.js is stale (missing ${marker})`);
	}
	// the redesign replaced the old flat chip row and the 208px column
	assert.equal(tsx.includes("pi-kanban-card-meta"), false);
	assert.equal(tsx.includes("flex: 0 0 208px"), false);
	assert.equal(bundle.includes("pi-kanban-card-meta"), false);
	// K2 (shadcn rewrite): the launcher, the toolbar actions, the notices and the
	// List Options menu are the host kit / shadcn `ui/*` components, and the plugin
	// injects its compiled Tailwind sheet next to the remaining hand-written CSS
	for (const marker of [
		"data-plugin-css",
		"pi-kanban-new-item",
		"pi-kanban-refresh",
		"pi-kanban-notice-dismiss",
		"pi-kanban-notice-retry",
		"pi-kanban-listmenu-content",
	]) {
		assert.ok(tsx.includes(marker), `web.tsx lost the K2 marker ${marker}`);
		assert.ok(bundle.includes(marker), `web.js is stale (missing the K2 marker ${marker})`);
	}
	assert.ok(bundle.includes("@layer utilities"), "the compiled Tailwind sheet is not embedded in the bundle");
	assert.ok(bundle.includes("data-radix") || bundle.includes("Primitive"), "the bundled Radix primitives are missing");
	// the hand-written CSS of the migrated controls is gone (Tailwind + kit own it now)
	const css = extractCss();
	for (const selector of [".pi-kanban-action {", ".pi-kanban-listmenu-btn {", ".pi-kanban-menu {"]) {
		assert.equal(css.includes(selector), false, `the hand-written CSS still styles a migrated control (${selector})`);
	}
	// K2-B: the board, the cards, the drawer, the sheets and the dialogs are on
	// Tailwind + the kit as well — the kit pieces are imported by name and the
	// hand-written CSS is down to the layout rules (asserted above)
	for (const marker of [
		"@/components/kit/Dialog",
		"@/components/kit/Field",
		"@/components/ui/input",
		"@/components/ui/textarea",
		"@/components/ui/button",
	]) {
		assert.ok(tsx.includes(marker), `web.tsx lost the host import ${marker}`);
	}
	assert.ok(tsx.includes("<AppDialog"), "the forms are the kit dialog");
	assert.ok(css.includes("html.keyboard-open .pi-kanban-drawer"), "the layout CSS is gone (keyboard-open)");
});

// ---------------------------------------------------------------------------
// Mobile board (≤820px): pure layout helpers + source contracts
// ---------------------------------------------------------------------------

test("isMobileLayout / boardGapPx follow the 820 breakpoint", () => {
	assert.equal(MOBILE_LAYOUT_BREAKPOINT_PX, 820);
	// the same breakpoint the drawer rail collapses at (`drawerRailOpen`)
	assert.equal(drawerRailOpen(MOBILE_LAYOUT_BREAKPOINT_PX), false);
	assert.equal(drawerRailOpen(MOBILE_LAYOUT_BREAKPOINT_PX + 1), true);
	assert.equal(isMobileLayout(1440), false);
	assert.equal(isMobileLayout(821), false);
	assert.equal(isMobileLayout(820), true);
	assert.equal(isMobileLayout(390), true);
	assert.equal(isMobileLayout(Number.NaN), false);
	assert.equal(isMobileLayout(0), false);
	assert.equal(boardGapPx(820), 10);
	assert.equal(boardGapPx(641), 10);
	assert.equal(boardGapPx(640), 8);
	assert.equal(boardGapPx(390), 8);
	assert.equal(boardGapPx(Number.NaN), 10);
});

test("columnIndexFromScroll / columnScrollLeft round-trip one column per swipe", () => {
	const w = 390; // column 320 + gap 8 → one step is 328px
	assert.equal(columnIndexFromScroll({ scrollLeft: 8, viewportWidth: w, columnCount: 6 }), 0);
	assert.equal(columnIndexFromScroll({ scrollLeft: 336, viewportWidth: w, columnCount: 6 }), 1);
	assert.equal(columnIndexFromScroll({ scrollLeft: 664, viewportWidth: w, columnCount: 6 }), 2);
	assert.equal(columnIndexFromScroll({ scrollLeft: 991, viewportWidth: w, columnCount: 6 }), 3);
	assert.equal(columnIndexFromScroll({ scrollLeft: 99999, viewportWidth: w, columnCount: 6 }), 5);
	assert.equal(columnIndexFromScroll({ scrollLeft: -40, viewportWidth: w, columnCount: 6 }), 0);
	assert.equal(columnIndexFromScroll({ scrollLeft: 100, viewportWidth: 390, columnCount: 0 }), 0);
	assert.equal(columnScrollLeft({ index: 2, viewportWidth: w, columnCount: 6 }), 656);
	assert.equal(columnScrollLeft({ index: 9, viewportWidth: w, columnCount: 6 }), 1640);
	assert.equal(columnScrollLeft({ index: -3, viewportWidth: w, columnCount: 6 }), 0);
	assert.equal(columnScrollLeft({ index: 1, viewportWidth: w, columnCount: 0 }), 0);
	// 800px: columns are 240px + a 10px gap, so one step is 250px
	assert.equal(columnScrollLeft({ index: 1, viewportWidth: 800, columnCount: 6 }), 250);
	// the two helpers agree: scrolling to a column reads back as that column
	for (let index = 0; index < 6; index += 1) {
		const scrollLeft = columnScrollLeft({ index, viewportWidth: w, columnCount: 6 });
		assert.equal(columnIndexFromScroll({ scrollLeft, viewportWidth: w, columnCount: 6 }), index);
	}
});

test("columnPositionLabel names the column and its position", () => {
	assert.equal(columnPositionLabel(0, 6, "Doing"), "Doing — column 1 of 6");
	assert.equal(columnPositionLabel(5, 6), "column 6 of 6");
	assert.equal(columnPositionLabel(2, 3, "  Review  "), "Review — column 3 of 3");
	assert.equal(columnPositionLabel(0, 0), "");
	assert.equal(columnPositionLabel(9, 2), "column 2 of 2");
});

test("collapsedKey: one localStorage key per board view, and the fold state never leaves the browser", () => {
	// the scope is the selected project id; `""` (All projects) is `"all"`
	assert.equal(collapsedKey(""), "pi-kanban:collapsed:all");
	assert.equal(collapsedKey("   "), "pi-kanban:collapsed:all");
	assert.equal(collapsedKey("alpha"), "pi-kanban:collapsed:alpha");
	assert.equal(collapsedKey("  alpha  "), "pi-kanban:collapsed:alpha");
	assert.ok(collapsedKey("alpha").startsWith(COLLAPSED_STORAGE_PREFIX), "the key carries the plugin's prefix");
	assert.equal(COLLAPSED_STORAGE_PREFIX, "pi-kanban:collapsed:");
	// stable per view, and two views never share a key
	assert.equal(collapsedKey("alpha"), collapsedKey("alpha"));
	assert.notEqual(collapsedKey("alpha"), collapsedKey("beta"));
	assert.notEqual(collapsedKey("alpha"), collapsedKey(""));
	// a payload that lost its scope still yields the global key instead of throwing
	assert.equal(collapsedKey(undefined as unknown as string), "pi-kanban:collapsed:all");
});

test("planDrop: what a drop onto a board list changes (any label list, Open, Closed)", () => {
	const moving = { project: "alpha", number: 1, order: 2 * ORDER_STEP, labels: ["state::todo", "web"] };
	const neighbour = { project: "alpha", number: 2, order: 5 * ORDER_STEP };
	const todoList = { kind: "label" as const, label: "state::todo" };
	const doingList = { kind: "label" as const, label: "state::doing" };
	const yauthList = { kind: "label" as const, label: "yauth" };
	const uiList = { kind: "label" as const, label: "ui" };

	// a label list: the target label is added, the source list's label dropped, and
	// the order follows the drop point (`state::todo` → `state::doing` here)
	const toDoing = planDrop({
		scope: "project",
		item: moving,
		fromList: todoList,
		targetList: doingList,
		index: 0,
		columnItems: [neighbour],
	});
	assert.deepEqual(toDoing, {
		ok: true,
		labels: ["web", "state::doing"],
		order: 4 * ORDER_STEP,
		noop: false,
	});

	// a plain label column is the very same kind of list: `yauth` → `ui`
	const toUi = planDrop({
		scope: "project",
		item: { ...moving, labels: ["yauth", "web"] },
		fromList: yauthList,
		targetList: uiList,
		index: 0,
		columnItems: [neighbour],
	});
	assert.deepEqual(toUi, {
		ok: true,
		labels: ["web", "ui"],
		order: 4 * ORDER_STEP,
		noop: false,
	});

	// …and a cross-scope drop drops the source label too (`state::todo` → `yauth`)
	const toYauth = planDrop({
		scope: "project",
		item: moving,
		fromList: todoList,
		targetList: yauthList,
		index: 0,
		columnItems: [],
	});
	assert.deepEqual(toYauth, { ok: true, labels: ["web", "yauth"], order: ORDER_STEP, noop: false });

	// a drop out of Open/Closed has no source label to drop: only the target adds
	const fromOpen = planDrop({
		scope: "all",
		item: { ...moving, labels: ["state::todo", "web"] },
		fromList: OPEN_LIST,
		targetList: doingList,
	});
	assert.deepEqual(fromOpen, { ok: true, labels: ["state::doing", "web"], noop: false });

	// the same list is a reorder: the labels stay exactly as they are
	const reorder = planDrop({
		scope: "project",
		item: moving,
		fromList: todoList,
		targetList: todoList,
		index: 0,
		columnItems: [moving, neighbour],
	});
	assert.equal(reorder.ok && reorder.labels, undefined, "an intra-list drop never touches the labels");
	assert.equal(reorder.ok && reorder.noop, false);
	assert.equal(reorder.ok && reorder.order, 4 * ORDER_STEP, "the drop index picks the float order");

	// Open = reopen: only an archived item changes (labels untouched)
	const closedItem = { ...moving, archived: true };
	const reopen = planDrop({
		scope: "project",
		item: closedItem,
		fromList: CLOSED_LIST,
		targetList: OPEN_LIST,
		index: 0,
		columnItems: [closedItem],
	});
	assert.equal(reopen.ok, true);
	assert.equal(reopen.ok && reopen.archived, false);
	assert.equal(reopen.ok && reopen.labels, undefined);
	// …an open item dropped on Open where it already is is a noop
	const settled = { ...moving, order: 4 * ORDER_STEP };
	const openNoop = planDrop({
		scope: "project",
		item: settled,
		fromList: OPEN_LIST,
		targetList: OPEN_LIST,
		index: 0,
		columnItems: [settled, neighbour],
	});
	assert.equal(openNoop.ok && openNoop.noop, true);

	// Closed = close: archived true, labels untouched
	const close = planDrop({
		scope: "project",
		item: moving,
		fromList: OPEN_LIST,
		targetList: CLOSED_LIST,
		index: 0,
		columnItems: [neighbour],
	});
	assert.equal(close.ok, true);
	assert.equal(close.ok && close.archived, true);
	assert.equal(close.ok && close.labels, undefined);

	// dragging a closed card onto ANY label list reopens it (any label, not just state)
	for (const targetList of [doingList, yauthList]) {
		const outOfClosed = planDrop({
			scope: "all",
			item: { ...closedItem, labels: ["state::idea"] },
			fromList: CLOSED_LIST,
			targetList,
		});
		assert.equal(outOfClosed.ok, true);
		assert.equal(outOfClosed.ok && outOfClosed.archived, false, `reopened onto ${targetList.label}`);
		assert.equal(outOfClosed.ok && outOfClosed.labels !== undefined, true);
	}

	// the global view drops the order: cards of several boards share a column
	const globalMove = planDrop({
		scope: "all",
		item: moving,
		fromList: todoList,
		targetList: { kind: "label", label: "state::done" },
		index: 0,
		columnItems: [neighbour],
	});
	assert.deepEqual(globalMove, {
		ok: true,
		labels: ["web", "state::done"],
		noop: false,
	});
	const globalNoop = planDrop({
		scope: "all",
		item: moving,
		fromList: todoList,
		targetList: todoList,
		index: 3,
		columnItems: [neighbour],
	});
	assert.equal(globalNoop.ok && globalNoop.noop, true);

	// a keyboard step (no column / no index) leaves the order alone
	const step = planDrop({
		item: moving,
		fromList: todoList,
		targetList: { kind: "label", label: "state::idea" },
	});
	assert.deepEqual(step, { ok: true, labels: ["web", "state::idea"], noop: false });

	// a label list that names no label is refused
	const broken = planDrop({
		scope: "project",
		item: moving,
		fromList: todoList,
		targetList: { kind: "label", label: "" },
		index: 0,
		columnItems: [],
	});
	assert.equal(broken.ok, false);
});

test("labelTargets offers the board's label lists plus the card's own labels, with what it carries", () => {
	const lists = [
		...STATE_BOARD_LISTS,
		{ id: "priority-high", kind: "label" as const, label: "priority::high", name: "High" },
		{ id: "yauth", kind: "label" as const, label: "yauth", name: "Yauth" },
	];
	const todo = item({ number: 1, labels: ["state::todo", "web"] });
	const board = {
		columns: [
			boardColumn("open", "open", false, [todo, item({ number: 2, id: "alpha#2" })]),
			boardColumn("state-todo", "todo", false, [todo]),
		],
	} as unknown as BoardView;
	const targets = labelTargets({ item: todo, lists, board });
	assert.deepEqual(
		targets.map((target: LabelTarget) => [target.label, target.checked, target.count, target.listId ?? null]),
		[
			// the board's label lists, in board order (state::* and yauth alike)
			["state::doing", false, undefined, "state-doing"],
			["state::todo", true, 1, "state-todo"],
			["state::idea", false, undefined, "state-idea"],
			["state::done", false, undefined, "state-done"],
			["priority::high", false, undefined, "priority-high"],
			["yauth", false, undefined, "yauth"],
			// …then the labels the card carries that have no list of their own
			["web", true, undefined, null],
		],
	);
	assert.equal(targets[1].name, "Todo");

	// Open/Closed are not labels: the sheet's own Close / Reopen row owns them
	assert.equal(targets.some((target) => target.listId === "open" || target.listId === "closed"), false);
	// an archived card can still be given any label (a label list reopens it)
	const closed = item({ number: 3, labels: ["state::todo"], archived: true });
	const closedTargets = labelTargets({ item: closed, lists });
	assert.deepEqual(
		closedTargets.filter((target) => target.checked).map((target) => target.label),
		["state::todo"],
	);
	// without a board there are no counts, but every row is still there
	assert.equal(closedTargets.every((target) => target.count === undefined), true);
	assert.equal(closedTargets.length, 6);
});

test("the mobile board contract: one row toolbar, snap, tab strip, full-screen drawer, bottom bar", () => {
	const css = extractCss();
	const tsx = readSource("web.tsx");
	const mobile = css.slice(css.indexOf("@media (max-width: 820px)"));
	// 1. a single toolbar row: wide-only buttons (New project / settings / refresh)
	// drop out, the rest are ordered by utilities on the bar's children
	assert.ok(tsx.includes("max-[820px]:flex-nowrap"), "the bar becomes one row on a phone");
	assert.ok(tsx.includes("max-[820px]:hidden"), "the wide-only controls hide on a phone");
	assert.match(tsx, /pi-kanban-bar-break [^"]*max-\[820px\]:hidden/, "the bar break is dropped");
	assert.ok(tsx.includes("max-[820px]:order-1"), "the project select leads the phone row");
	assert.ok(tsx.includes("max-[820px]:order-2"), "then the search");
	assert.ok(tsx.includes("max-[820px]:order-3"), "then + New");
	assert.ok(tsx.includes("max-[820px]:order-4"), "then the filters trigger");
	assert.ok(tsx.includes("max-[820px]:order-5"), "and the live dot");
	// 2. the column strip + the board's one-column-per-swipe snap
	assert.match(tsx, /pi-kanban-cols-nav flex h-\[45px\]/, "the tab strip keeps its 45px height");
	assert.match(tsx, /pi-kanban-cols-tab inline-flex min-h-\[44px\]/, "the tabs stay 44px tall");
	assert.ok(tsx.includes("max-[820px]:[scroll-snap-stop:always]"), "a column may never be skipped");
	assert.ok(tsx.includes("max-[640px]:[scroll-snap-type:x_mandatory]"), "a phone snaps hard");
	assert.ok(tsx.includes("max-[820px]:[scroll-snap-type:x_proximity]"), "a tablet snaps gently");
	// 3. thumb-sized cards + the `⋮` that opens the move sheet
	assert.ok(tsx.includes("max-[820px]:min-h-12"), "the column head keeps its 48px touch height");
	assert.match(tsx, /pi-kanban-card-more [^"]*hidden[^"]*max-\[820px\]:inline-flex/, "the ⋮ shows only on a phone");
	assert.ok(tsx.includes("min-h-[64px]"), "the card keeps its thumb height on a phone");
	// 4. the detail drawer is a full-screen sheet over the host header
	assert.match(tsx, /pi-kanban-drawer [^"]*max-\[820px\]:fixed max-\[820px\]:inset-0 max-\[820px\]:h-\[100dvh\] max-\[820px\]:w-full/);
	assert.match(tsx, /pi-kanban-detail-meta [^"]*max-\[820px\]:fixed max-\[820px\]:inset-x-0 max-\[820px\]:bottom-0/);
	assert.ok(tsx.includes("max-[820px]:pb-[calc(96px+env(safe-area-inset-bottom,0px))]"), "the drawer body clears the bottom bar");
	// 5. the iOS zoom guard: the inputs are 16px on a phone
	assert.ok(tsx.includes("max-[820px]:text-base"), "no 16px iOS zoom guard");
	assert.ok(tsx.includes("max-[820px]:h-11"), "no 44px phone control");
	// 6. reading comfort: the markdown + comments grow on a phone
	assert.ok(tsx.includes('const MD_PARA = "text-[13.5px] leading-[1.6] text-foreground max-[820px]:text-[15.5px] max-[820px]:leading-[1.65]"'));
	// the rail group pencil is a real touch target as well (20px on a pointer device)
	// the rail pencils ASK for 44 px. The host's unlayered
	// `@media (max-width: 820px) { [data-kit="icon-btn"] { width/height: 40px } }`
	// rule wins over a `@layer utilities` class, so the kit IconButton renders 40 px
	// on a phone — still on the 40 px floor, and 44 px before K2-B.
	assert.match(
		tsx,
		/const RAIL_EDIT =\s*\n?\s*"pi-kanban-rail-edit [^"]*max-\[820px\]:size-11/,
		"the rail pencils request the 44px utility (they render 40px: the host kit rule wins)",
	);
	// the kit class the host sizes: `IconButton` sets `data-kit="icon-btn"` (asserted
	// on the kit source, not on the host stylesheet, which the shell owns)
	assert.ok(tsx.includes("IconButton"), "the rail pencils are kit IconButtons");
	// 7. the keyboard (`--app-h`) shrinks the sheet and lifts the bottom bar
	assert.match(css, /html\.keyboard-open \.pi-kanban-drawer \{ height: var\(--app-h\); \}/);
	assert.match(css, /html\.keyboard-open \.pi-kanban-detail-meta \{ bottom: calc\(100dvh - var\(--app-h\)\); \}/);
	// 8. the sheets animate in, and reduced motion turns that off
	assert.match(css, /@keyframes pi-kanban-sheet-in/);
	const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
	assert.match(reduced, /\.pi-kanban-sheet \{ animation: none; \}/);
	for (const selector of [".pi-kanban-cols-tab", ".pi-kanban-sheet-row", ".pi-kanban-card-more"]) {
		assert.ok(reduced.includes(selector), `reduced motion ignores ${selector}`);
	}
	// 9. the wide board keeps its second row and gains no snap
	assert.match(tsx, /pi-kanban-bar-break h-\[3px\] flex-\[0_0_100%\]/, "the wide board keeps its two rows");
	assert.equal(/scroll-snap-type/.test(mobile), false, "the snap lives in utilities, not in the layout CSS");
	// 10. no new plugin-local token
	assert.equal(css.includes("--kb-sheet"), false);
});

test("the mobile board markup keeps one source of truth for the filters", () => {
	const tsx = readSource("web.tsx");
	// the two filter selects are rendered once — the sheet is the same DOM
	assert.equal(tsx.split('aria-label="Filter by assignee"').length - 1, 1);
	assert.equal(tsx.split('aria-label="Filter by label"').length - 1, 1);
	// `⋮` is a sibling of the card (never nested in the card's own control) and is the
	// kit `IconButton` (lucide `EllipsisVertical`)
	const card = tsx.slice(tsx.indexOf("function BoardCard("), tsx.indexOf("// New item form"));
	assert.equal(card.includes("pi-kanban-card-more"), false);
	assert.ok(tsx.includes('className="pi-kanban-card-row relative min-w-0"'), "the card sits in a row wrapper");
	assert.ok(tsx.includes('className="pi-kanban-card-more absolute top-1 right-1'), "with the `⋮` beside it");
	assert.match(
		tsx,
		/<IconButton\s+label=\{`Actions for \$\{key\}`\}[\s\S]{0,300}?icon=\{<EllipsisVertical \/>\}[\s\S]{0,200}?className="pi-kanban-card-more /,
		"the ⋮ is the kit IconButton with a lucide icon",
	);
	// a touch pointer never starts the pointer drag; a long press opens the sheet
	assert.ok(tsx.includes('if (event.pointerType === "touch")'), "touch is split off before the drag");
	assert.ok(tsx.includes("LONG_PRESS_MS"), "a 450ms press opens the move sheet");
	assert.ok(tsx.includes("longPressAtRef"), "and the click it still emits is swallowed");
	assert.match(tsx, /if \(Date\.now\(\) - longPressAtRef\.current < 600\) return;/);
	// the sheets are modal dialogs, the column strip is a labelled group
	assert.ok(tsx.includes('role={filtersOpen ? "dialog" : undefined}'), "the filters sheet is a dialog");
	assert.match(
		tsx,
		/className="pi-kanban-cols-nav flex h-\[45px\][\s\S]{0,300}role="group"[\s\S]{0,80}aria-label="Board columns"/,
		"the column strip is a labelled group",
	);
	assert.ok(tsx.includes('aria-haspopup="dialog"'), "the ⋮ announces the move sheet");
	assert.ok(tsx.includes("aria-live=\"polite\""), "the column position is announced");
	// Escape belongs to the sheet, not to the drawer underneath: capture phase
	assert.ok(tsx.includes("window.addEventListener(\"keydown\", onKeyDown, true)"), "a capturing Escape handler");
	// the drawer never grew a third copy and no sheet borrows the drawer class
	assert.equal((tsx.match(/<div[^>]*className="pi-kanban-drawer /g) ?? []).length, 2, "the detail drawer + its skeleton");
	assert.equal(tsx.includes("pi-kanban-drawer pi-kanban-sheet"), false);
	// no new text field snuck into the sheets (the drawer keeps its own fields)
	const drawer = tsx.slice(tsx.indexOf("function ItemDrawer("), tsx.indexOf("// Drag helpers"));
	assert.equal((drawer.match(/<textarea/g) ?? []).length, 0, "no bare <textarea> in the drawer");
	assert.equal((drawer.match(/<Textarea/g) ?? []).length, 2, "the description editor + the comment composer");
	assert.equal((drawer.match(/<input/g) ?? []).length, 0, "no bare <input> in the drawer");
	assert.equal((drawer.match(/<Input/g) ?? []).length, 6, "the drawer's inline editors are shadcn Inputs");
});

test("a touch long press opens the labels sheet on RELEASE, never under the resting finger", () => {
	const tsx = readSource("web.tsx");
	const longPress = tsx.slice(tsx.indexOf("const startLongPress"), tsx.indexOf("const beginDrag"));
	assert.ok(longPress.length > 0, "startLongPress was not found");
	// the 450ms timer only ARMS the press. Mounting the sheet while the finger is
	// still down is exactly how the lift's synthesized click landed on a sheet row
	// and silently moved the item two columns over.
	const timerBlock = longPress.slice(longPress.indexOf("window.setTimeout("), longPress.indexOf("LONG_PRESS_MS);"));
	assert.ok(timerBlock.includes("armed = true"), "the timer arms the long press");
	assert.equal(timerBlock.includes("setSheet("), false, "the press timer must not open the sheet while the finger is down");
	// …the RELEASE opens it, and the lift's own click is eaten
	assert.match(longPress, /function onUp\(\): void \{\s*\n\s*if \(armed\) open\(\);/, "pointerup opens the sheet");
	assert.match(longPress, /const open = \(\): void => \{[\s\S]*?swallowLiftClick\(\);[\s\S]*?setSheet\(/, "opening arms the click guard");
	// wandering past the slop, or a pointercancel, still cancels the press
	assert.match(longPress, /LONG_PRESS_SLOP_PX/);
	assert.match(longPress, /window\.addEventListener\("pointercancel", onCancel\)/);
	// the guard listens in the CAPTURE phase (before React's root handler), and a
	// NEW touch disarms it so a real tap right after the sheet opens is never lost
	assert.match(tsx, /function swallowLiftClick\(\): void \{/);
	assert.match(tsx, /window\.addEventListener\("click", swallow, true\)/);
	assert.match(tsx, /window\.addEventListener\("pointerdown", disarm, true\)/);
	assert.match(tsx, /window\.addEventListener\("touchstart", disarm, true\)/);
	assert.match(tsx, /window\.setTimeout\(disarm, 600\)/);
	const guard = tsx.slice(tsx.indexOf("function swallowLiftClick()"), tsx.indexOf("function useMediaQuery("));
	assert.match(guard, /event\.preventDefault\(\);/, "the swallowed click does nothing");
	assert.match(guard, /event\.stopPropagation\(\);/, "and never reaches the sheet row");
	// the sheet's rows toggle labels through the one `update { labels }` write: the
	// sheet stays open, so a ticked row must not hand focus back to a `⋮` that may
	// be gone (a label can move the card out of the column entirely)
	const toggleLabel = tsx.slice(tsx.indexOf("const toggleLabelFromSheet"), tsx.indexOf("// the labels sheet takes focus"));
	assert.ok(toggleLabel.length > 0, "toggleLabelFromSheet was not found");
	assert.match(toggleLabel, /toggleScopedValue\(item\.labels, target\.label\)/, "a tick adds, an untick removes");
	assert.match(toggleLabel, /patch: \{ labels: next \}/, "the write is an `update { labels }` patch");
	assert.match(toggleLabel, /run\(\s*"update"/, "…through the update RPC (no `move`)");
});

// ---------------------------------------------------------------------------
// GitLab-style board lists: columns, List Options, scoped chips, State chips
// ---------------------------------------------------------------------------

test("the board renders lists: data-kanban-list, list names and the closed chip", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	// every column carries its list id AND its kind; the head shows the short name
	// and the full label name in its tooltip
	assert.ok(tsx.includes("data-kanban-column={column.id}"), "the column keeps its list id");
	assert.ok(tsx.includes("data-kanban-list={column.kind}"), "and names the list kind");
	assert.match(tsx, /<span\s*\n?\s*className=\{`[^`]*truncate text-xs font-bold[^`]*\$\{\s*column\.done \? "text-muted-foreground" : "text-foreground"\s*\}`?\}?\s*\n?\s*title=\{column\.label \?\? column\.name\}/, "the column head keeps the short name + full-label tooltip + done tone");
	assert.ok(tsx.includes("<ToneDot tone={listTone(column)} />"), "the dot follows the list tone");
	assert.ok(tsx.includes('column.done ? "text-muted-foreground" : "text-foreground"'), "a done list reads dimmer");
	assert.ok(tsx.includes("column.kind === \"label\" && column.closed !== undefined && column.closed > 0 && !closedShown"));
	assert.ok(tsx.includes("onClick={() => setClosedList(true)}"), "the +N closed chip opens the Closed list");
	// the Closed list has no `+` (a new item is never born closed); a folded column
	// drops it too (the strip is 168 px wide)
	assert.ok(tsx.includes("{column.kind !== \"closed\" && !isCollapsed && ("), "no + on the Closed list");
	// mobile column tabs use the list name + tone too
	assert.ok(tsx.includes("pi-kanban-cols-tab inline-flex min-h-[44px]"));
	assert.ok(tsx.includes("<ToneDot tone={listTone(column)} />"));
	assert.ok(bundle.includes("data-kanban-list"));
	assert.ok(bundle.includes("listTone"));
	// the list moved count reads "lists", not "columns"
	assert.ok(tsx.includes("list{payload.board.columns.length === 1 ? \"\" : \"s\"}"));
	// the empty state offers the Closed list by name
	assert.ok(tsx.includes("Show Closed list"), "the all-closed / no-items actions name the Closed list");
	assert.equal(tsx.includes(">Show closed<"), false, "no stale toolbar wording");
	assert.ok(tsx.includes("setClosedList(true)"));
	// one Closed-list wording for both views: the global overview has a real Closed
	// COLUMN now (its own board config), it does not just show closed items inline
	assert.ok(tsx.includes('const closedActionLabel = "Show Closed list";'));
	assert.ok(tsx.includes('const closedActionTitle = "Show the Closed list";'));
	assert.equal(tsx.includes("Show closed items"), false, "no 'Show closed items' wording");
	assert.equal(tsx.includes("Global view:"), false, "no global-view special-case tooltip");
	assert.equal(tsx.includes("(global view)`"), false, "the +N closed chip names no global view");
	assert.equal(tsx.includes("a global view shows them inline"), false, "the chip does not promise inline closed items");
	assert.equal(tsx.includes("globalView"), false, "no render path is gated on the global view any more");
});

test("Add list: a label-list picker at the end of the board and in List Options", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	// the entry points: the board-end button + the List Options menu item
	assert.ok(tsx.includes('data-kanban-addlist=""'), "the board-end entry keeps its hook");
	assert.ok(tsx.includes("pi-kanban-addlist-btn"));
	assert.ok(tsx.includes('data-kanban-listoption="add-list"'), "the List Options menu offers Add list");
	assert.ok(tsx.includes("Add list…"), "…with its menu copy");
	assert.ok(bundle.includes("data-kanban-addlist"), "web.js is stale (missing the Add list hook)");
	// the picker: the project's label pool (search + a new-label row) inside the kit dialog
	assert.ok(tsx.includes("function AddListDialog("), "the picker component");
	assert.ok(tsx.includes("pi-kanban-dialog-addlist"), "the dialog keeps its marker class");
	assert.ok(tsx.includes('className="pi-kanban-addlist-filter'), "the search field");
	assert.ok(tsx.includes('className="pi-kanban-addlist-opt '), "the option rows");
	assert.ok(tsx.includes("already a list"), "a label that already has a list says so");
	assert.ok(tsx.includes("＋ Add list for “{fresh}”"), "a new label can be created from the picker");
	assert.ok(tsx.includes('aria-label="Filter or add a label"'));
	// a label without a list is appended and the WHOLE list array is patched
	assert.ok(tsx.includes("const next = addLabelList(currentLists(), label);"), "addLabelList appends the label");
	assert.ok(tsx.includes("patch: { board: { lists: boardListPatch(lists) } }"), "the write is patch.board.lists");
	assert.ok(bundle.includes("boardListPatch"), "web.js is stale (missing the list patch)");
	// the global overview has its own board config, so Add list works there too:
	// nothing is hidden or disabled behind the global view
	assert.equal(tsx.includes("{!globalView && ("), false, "the board-end Add list is not hidden in the global view");
	assert.equal(tsx.includes("disabled={globalView}"), false, "and no menu item is disabled there");
	const writeBlock = tsx.slice(
		tsx.indexOf("const writeLists = useCallback("),
		tsx.indexOf("const addList = useCallback("),
	);
	assert.ok(
		writeBlock.includes('await run("global_board_update", { patch: { lists: boardListPatch(lists) } })'),
		"the global overview writes projects.json.globalBoard",
	);
	assert.equal(writeBlock.includes("selected.length === 0) return false"), false, "the global view is no longer refused");
});

test("Remove list + reorder: a per-column menu (label lists) and a header drag handle", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	// the `…` menu sits in the column actions, for every label list — the global
	// overview included (its board config is projects.json.globalBoard)
	assert.ok(tsx.includes('data-kanban-column-menu={column.id}'), "the column menu trigger keeps its hook");
	assert.ok(tsx.includes("pi-kanban-col-menu-btn"));
	assert.ok(tsx.includes("column.kind === \"label\" && ("), "only a label list has list options");
	assert.equal(tsx.includes("column.kind === \"label\" && !globalView"), false, "the column menu is not gated on a project view");
	assert.ok(tsx.includes("Remove list"), "the menu removes the list");
	assert.ok(tsx.includes("Move list left") && tsx.includes("Move list right"), "and moves it (keyboard / touch a11y)");
	assert.ok(tsx.includes('data-kanban-column-remove=""'));
	assert.ok(tsx.includes('data-kanban-column-move="left"') && tsx.includes('data-kanban-column-move="right"'));
	// removing a list only drops the config: the items keep their labels
	assert.ok(tsx.includes("const next = removeLabelList(currentLists(), id);"));
	assert.ok(tsx.includes("its items keep their labels"), "the toast says the items keep their labels");
	// the reorder drag: a header handle + a second drag kind (the card drag is untouched)
	assert.ok(tsx.includes("data-kanban-column-handle={column.id}"), "the handle keeps its hook");
	assert.ok(tsx.includes("onPointerDown={(event) => beginColumnDrag(event, column)}"));
	assert.ok(tsx.includes("pi-kanban-col-handle"), "the handle class");
	assert.ok(extractCss().includes(".pi-kanban-col-handle"), "reduced motion covers the handle");
	assert.ok(tsx.includes('kind: "column"'), "a second drag kind");
	assert.ok(tsx.includes('kind: "card"'), "…next to the card drag kind");
	assert.ok(tsx.includes('if (event.pointerType === "touch") return;'), "a finger has no drag: the menu moves the list");
	assert.ok(tsx.includes("columnDropIndex(columnMidpoints(board), current.id, event.clientX)"));
	assert.ok(tsx.includes("reorderList(current.id, current.index)"), "the drop rewrites the list order");
	assert.ok(tsx.includes("moveLabelList(currentLists(), id, index)"));
	assert.ok(tsx.includes('data-kanban-column-dragging={isColumnDragged ? "true" : undefined}'), "the dragged column is marked");
	for (const marker of ["data-kanban-column-handle", "data-kanban-column-menu", "Move list right", "Remove list"]) {
		assert.ok(bundle.includes(marker), `web.js is stale (missing ${marker})`);
	}
});

test("a column folds: a header chevron, a narrow strip and no cards — the column stays on the board", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const css = extractCss();
	// --- the state: a per-view Set of folded column ids ---------------------
	assert.ok(
		tsx.includes("const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsed(collapsedKey(selected)));"),
		"the folded ids are read lazily from localStorage for the current view",
	);
	assert.ok(tsx.includes("const collapseKey = collapsedKey(selected);"), "the fold key follows the selected view");
	assert.ok(tsx.includes("writeCollapsed(collapseKey, next);"), "toggling persists the view's folded ids");
	assert.ok(tsx.includes("setCollapsed(readCollapsed(collapseKey));"), "switching the view reloads its fold state");
	// storage is probed AND every access is guarded: private mode keeps the Set in memory
	const storage = tsx.slice(tsx.indexOf("function foldStorage()"), tsx.indexOf("/** A CSS media query as a boolean"));
	assert.ok(storage.length > 200, "the guarded storage helpers were not found");
	assert.ok(storage.includes("(globalThis as { localStorage?: Storage }).localStorage"), "the probe is the documented globalThis one");
	assert.equal((storage.match(/\} catch \{/g) ?? []).length, 3, "probe + read + write each catch");
	assert.equal(storage.includes("throw"), false, "a refused store never throws at the board");
	// --- the toggle -------------------------------------------------------
	assert.ok(tsx.includes("data-kanban-column-collapse={column.id}"), "the chevron keeps its hook");
	assert.ok(tsx.includes("aria-expanded={!isCollapsed}"), "the chevron reports the fold state");
	assert.ok(
		tsx.includes('label={`${isCollapsed ? "Expand" : "Collapse"} ${column.name}`}'),
		"the chevron names the list it folds",
	);
	assert.ok(tsx.includes("onClick={() => toggleColumnCollapsed(column.id)}"), "the chevron folds the column");
	// the `…` menu offers the same handler: a finger has no hover to reveal the chevron
	assert.ok(tsx.includes('data-kanban-column-collapse-menu={column.id}'), "the list menu carries the toggle too");
	assert.ok(tsx.includes("onSelect={() => toggleColumnCollapsed(column.id)}"));
	assert.ok(tsx.includes('{isCollapsed ? "Expand list" : "Collapse list"}'), "the menu copy follows the state");
	// the chevron is visible on a folded strip without hovering it
	assert.ok(tsx.includes('${isCollapsed ? "opacity-100" : "opacity-0"}'), "the actions are revealed while folded");
	assert.ok(
		tsx.includes('className={`transition-transform duration-100 ${isCollapsed ? "rotate-90" : ""}`}'),
		"the chevron turns when the column is folded",
	);
	// --- the folded strip -------------------------------------------------
	assert.ok(tsx.includes("const isCollapsed = collapsed.has(column.id);"));
	assert.match(
		tsx,
		/"w-\[168px\] max-w-\[var\(--kb-col-w\)\] min-w-0 flex-\[0_0_auto\] self-start"/,
		"a folded column shrinks to a narrow strip instead of the full column width",
	);
	assert.ok(tsx.includes('data-kanban-column-collapsed={isCollapsed ? "true" : undefined}'), "the folded column is marked");
	// the head (name, tone dot, ColumnCount, `+N closed`) stays; the cards go
	assert.match(tsx, /\{!isCollapsed && \(\s*\n\s*<div className="pi-kanban-col-items/, "a folded column renders no items");
	assert.ok(tsx.includes("<ColumnCount count={column.items.length}"), "the count stays on the folded head");
	assert.ok(tsx.includes("+{column.closed} closed"), "the closed chip stays on the folded head");
	// --- the geometry contract -------------------------------------------
	// the column is NEVER filtered out of `cols`: `resolveDropTarget` picks the
	// column by its [data-kanban-column] rect and `columnMidpoints` reorders the
	// same elements, so a folded column is still a drop target and a reorder slot
	assert.equal(tsx.includes("cols.filter"), false, "a folded column is never filtered out of the board");
	assert.equal(tsx.includes("collapsed.has(column.id) &&"), false, "nor skipped by any other loop");
	assert.ok(
		tsx.includes('const columns = Array.from(board.querySelectorAll<HTMLElement>("[data-kanban-column]"));'),
		"resolveDropTarget still reads every column element",
	);
	assert.ok(
		tsx.includes('for (const element of Array.from(board.querySelectorAll<HTMLElement>("[data-kanban-column]"))) {'),
		"columnMidpoints still walks every column element",
	);
	// --- utilities only ---------------------------------------------------
	const cssNoMotion = css.slice(0, css.indexOf("@media (prefers-reduced-motion"));
	assert.equal(cssNoMotion.includes(".pi-kanban-col-fold"), false, "the fold chevron is a utility-styled marker, not a CSS rule");
	assert.ok(css.includes(".pi-kanban-col-fold,"), "reduced motion still covers the chevron");
	for (const marker of ["data-kanban-column-collapse", "collapseKey", "pi-kanban:collapsed:", "Collapse list", "Expand list", "pi-kanban-col-fold"]) {
		assert.ok(bundle.includes(marker), `web.js is stale (missing ${marker})`);
	}
});

test("the sidebar launcher is a full-width row button, not a pill", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const launcher = tsx.slice(tsx.indexOf("function KanbanActionButton"), tsx.indexOf("// Card + column"));
	assert.ok(launcher.length > 100, "KanbanActionButton was not found");
	assert.ok(
		launcher.includes('className="pi-kanban-action w-full justify-start rounded-md px-2 text-[11px]'),
		"the launcher takes the whole sidebar row",
	);
	assert.equal(launcher.includes("rounded-full"), false, "the launcher is no longer a pill");
	assert.ok(launcher.includes("aria-pressed:bg-primary-soft"), "the active state survives");
	assert.ok(bundle.includes("pi-kanban-action w-full justify-start rounded-md"), "web.js is stale (missing the row launcher)");
});

test("list writes toast only after the RPC answers, and a hidden Open list says what it hides", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const section = tsx.slice(
		tsx.indexOf("const writeLists = useCallback("),
		tsx.indexOf("const performDelete = useCallback("),
	);
	assert.ok(section.length > 500, "the list-write block was not found");
	// the write awaits its reply: a refused `project_update` / `global_board_update`
	// never shows a success toast
	assert.ok(section.includes('await run("project_update", {'), "the project write awaits the RPC");
	assert.ok(section.includes('await run("global_board_update", {'), "the global write awaits the RPC");
	assert.ok(section.includes("return reply !== null;"), "success is the reply, not the intent");
	// the three list entry points no longer refuse the global overview with a notice
	assert.equal(section.includes("Lists belong to a project"), false, "no 'lists belong to a project' notice");
	assert.equal(section.includes("List order belongs to a project"), false, "no 'list order belongs to a project' notice");
	assert.equal(section.includes("select a project"), false, "the global overview is not asked to select a project");
	// both user-facing list toasts are gated on that reply
	assert.equal(
		section.includes("if (saved) hostRef.current.toast(`Added the ${label} list`, \"success\");"),
		true,
		"Add list toasts only on a saved write",
	);
	assert.ok(section.includes("void writeLists(next).then((saved) => {"), "the toast waits for the write");
	assert.ok(section.includes("Removed the ${removed?.name ?? id} list — its items keep their labels"), "the copy survives");
	// a failed write reports through `run` (notice + error toast), so no fake success
	assert.ok(bundle.includes("boardListPatch"));
	// the unlabeled-hidden notice: shown only while Open is hidden and items are label-less
	assert.ok(tsx.includes("(payload.board.hiddenUnlabeled ?? 0) > 0"), "the notice keys on the count");
	assert.ok(tsx.includes("unlabeled item(s) are hidden because the Open list is off"), "the copy names the cause");
	assert.ok(
		tsx.includes("on Show Open list (List Options) or give them a label"),
		"…and the way out (Show Open list / add a label)",
	);
	assert.ok(tsx.includes("pi-kanban-unlabeled-notice"), "the notice keeps its marker");
	assert.ok(bundle.includes("pi-kanban-unlabeled-notice"), "web.js is stale (missing the unlabeled notice)");
	assert.ok(bundle.includes("hiddenUnlabeled"), "web.js is stale (missing the hiddenUnlabeled count)");
});

test("the empty default board points at its hidden closed items (closed notice)", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const mirror = readSource("ui.ts");
	// the kernel's closedCount is mirrored on the web BoardView
	assert.ok(mirror.includes("closedCount: number;"), "ui.ts mirrors closedCount");
	assert.ok(mirror.includes("export function closedNoticeOf("), "ui.ts carries the notice predicate");
	// the notice renders only for a board with no label column, Closed hidden and closedCount > 0
	assert.ok(tsx.includes("closedNoticeOf(payload.board, closedShown)"), "the notice keys on the helper + closedShown");
	assert.ok(tsx.includes("closedNoticeOf,"), "web.tsx imports the predicate");
	assert.ok(tsx.includes("pi-kanban-closed-notice"), "the notice keeps its marker");
	assert.ok(
		tsx.includes("closed item{payload.board.closedCount === 1 ? \"\" : \"s\"}"),
		"the copy counts the closed items",
	);
	assert.ok(tsx.includes("enable"), "the copy tells the user how to enable the Closed list");
	assert.ok(
		tsx.includes("the Closed list (List Options) or add a label list to see them"),
		"…and names both ways in",
	);
	const noticeStart = tsx.indexOf("closedNoticeOf(payload.board, closedShown)");
	const notice = tsx.slice(noticeStart, noticeStart + 1200);
	assert.ok(notice.includes("onClick={() => setClosedList(true)}"), "the notice action opens the Closed list");
	assert.ok(bundle.includes("pi-kanban-closed-notice"), "web.js is stale (missing the closed notice)");
	assert.ok(bundle.includes("closedNoticeOf"), "web.js is stale (missing closedNoticeOf)");
	// a board with a label column keeps its existing per-list `+N closed` chip
	assert.ok(tsx.includes("+{column.closed} closed"), "the per-list chip is unchanged");
});

test("the drawer rail is Assignees + Labels + Parent + Weight, with no State group and no status", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const drawer = tsx.slice(tsx.indexOf("function ItemDrawer("), tsx.indexOf("// Drag helpers"));
	// an item has no status: the derived state and its chips are gone
	assert.equal(drawer.includes("statusOfItem"), false, "the derived state is gone");
	assert.equal(drawer.includes("pi-kanban-status-select"), false, "no status select");
	assert.equal(drawer.includes("Move to column"), false, "no move-to-column select");
	assert.equal(drawer.includes(">State<"), false, "the State rail group is gone");
	assert.equal(drawer.includes("pi-kanban-state-chips"), false, "the State chip group is gone");
	assert.equal(drawer.includes("DEFAULT_STATE_LABELS"), false, "the four built-in states are gone");
	assert.equal(bundle.includes("statusOfItem"), false, "web.js is stale (still derives a state)");
	assert.equal(bundle.includes("pi-kanban-state-chip"), false, "web.js is stale (State chip marker)");
	// the rail's groups, in order: Assignees, Labels, Parent, Weight — and nothing
	// else (Related moved into the article, the Fields group / Start / Due and the
	// rev footer are gone)
	const rail = drawer.slice(drawer.indexOf("className={RAIL}"));
	assert.ok(rail.includes('"assignees"'), "Assignees");
	assert.ok(rail.includes('"labels"'), "Labels");
	const groups = ["Assignees", "Labels", "Parent", "Weight"].map((title) => ({
		title,
		at: rail.indexOf(title),
	}));
	for (const group of groups) {
		assert.ok(group.at >= 0, `the rail lost the ${group.title} group`);
	}
	const order = [...groups].sort((a, b) => a.at - b.at).map((group) => group.title);
	assert.deepEqual(order, ["Assignees", "Labels", "Parent", "Weight"], "the rail's four groups, in order");
	for (const gone of [">Fields<", "pi-kanban-rail-related", "RAIL_ROWS", "Start", "Due", "rev {item.rev}"]) {
		assert.equal(rail.includes(gone), false, `the rail still carries ${gone}`);
	}
	assert.equal(rail.includes("item.updatedBy.name"), false, "the rail footer is gone");
	assert.equal(tsx.includes("updated "), false, "no rev/timestamps footer anywhere in web.tsx");
	// the two rail fields keep their own inline editors (click the value)
	assert.ok(rail.includes('"weight"'), "Weight edits inline");
	assert.ok(rail.includes('data-kb-field="parent"'), "Parent keeps its field hook");
	assert.ok(rail.includes('actions.setParent(null)'), "Parent can be cleared");
	// labels stay editable in the Labels group (scoped chips, mutually exclusive)
	assert.ok(drawer.includes("isScopedLabel(label) ? CHIP_BTN_SCOPED : CHIP_BTN"), "scoped labels read as dual segments");
	assert.ok(drawer.includes("CHIP_BTN"), "the drawer chips share one class constant");
	assert.ok(drawer.includes("toggleScopedValue(list, value)"), "picking state::doing drops state::todo");
	assert.ok(drawer.includes("toggleScopedValue"), "toggleScopedValue drives the label popover");
	assert.ok(drawer.includes("sortLabels("), "the label pool is sorted alphabetically");
	// Linked Items = the item's links, in the article body: link types, unlink, add
	const article = drawer.slice(0, drawer.indexOf("className={RAIL}"));
	assert.ok(article.includes("actions.unlink(link.type, link.item)"), "Linked Items unlinks");
	assert.ok(article.includes("onClick={addLink}"), "Linked Items adds a link");
	assert.ok(article.includes("value={linkType}") && article.includes("value={linkDraft}"), "the link composer is the article's");
	// the card chips are scoped too
	const card = tsx.slice(tsx.indexOf("function BoardCard("), tsx.indexOf("// New item form"));
	assert.ok(card.includes("isScopedLabel(label) ? LABEL_CHIP_SCOPED : LABEL_CHIP"), "the card chips use the same dual-segment layout");
	assert.ok(card.includes("<LabelChipBody label={label} tone={labelTone(label)} />"));
	// …and every label chip is the shadcn `Badge` (the scoped dual segment + the
	// tone dot stay inside it)
	assert.match(
		card,
		/<Badge\b(?:(?!>).)*className=\{isScopedLabel\(label\) \? LABEL_CHIP_SCOPED : LABEL_CHIP\}/s,
		"the card label chips are Badges",
	);
	assert.ok(drawer.includes("<Badge"), "the drawer chips are Badges");
});

test("the new-item drawer takes labels only, preset from the list's +", () => {
	const tsx = readSource("web.tsx");
	const form = tsx.slice(tsx.indexOf("function NewItemForm("), tsx.indexOf("// Add list (inside a kit dialog)"));
	assert.equal(form.includes('label="State"'), false, "there is no State field any more");
	assert.equal(form.includes("BUILT_IN_STATES"), false, "the four built-in states are gone");
	assert.equal(form.includes("DEFAULT_STATE"), false, "no default state label is applied");
	assert.equal(form.includes("isStateLabel"), false, "the form never splits state labels out of `labels`");
	assert.ok(form.includes('aria-label=\"Labels\"'), "the labels field");
	assert.ok(form.includes("labelsFromText(labelsText)"), "create sends the parsed labels");
	assert.equal(form.includes("status:"), false, "and no status");
	// `+` on a list presets the drawer with that list's label (a label list only)
	assert.ok(tsx.includes("const openNewItem = (column?: BoardColumnView | null): void => {"));
	assert.ok(tsx.includes("if (label.length > 0) labels = [label];"), "the list's own label is the preset");
	assert.ok(tsx.includes("defaultLabels={newItemPreset.labels}"));
	assert.equal(tsx.includes("defaultState"), false, "no state preset is passed");
	assert.ok(tsx.includes("onClick={() => openNewItem(column)}"), "the list header + passes the list");
	// the project picker is the shadcn `Select`: an empty value is not a legal Radix
	// item, so the board view / filters carry a sentinel that maps back to the state
	const css = extractCss();
	assert.equal(css.includes("pi-kanban-status-select"), false, "no hand-written status select rules");
	for (const marker of ["<SelectTrigger", "<SelectValue", "<SelectContent", "<SelectItem"]) {
		assert.ok(form.includes(marker), `the new-item form lost the shadcn Select piece ${marker}`);
	}
	assert.ok(tsx.includes('from "@/components/ui/select"'), "the board imports the shadcn Select");
	assert.equal(tsx.includes("<select"), false, "no native <select> is left in the board");
	assert.equal(tsx.includes("<option value=\"\">"), false, "an empty Select value would throw in Radix");
	for (const sentinel of ["SELECT_ALL_PROJECTS", "SELECT_ANY"]) {
		assert.ok(tsx.includes(sentinel), `the sentinel ${sentinel} for the empty option is missing`);
	}
});

test("the filters sheet carries the two List Options rows instead of a Show closed toggle", () => {
	const tsx = readSource("web.tsx");
	const sheet = tsx.slice(tsx.indexOf("data-kanban-sheet-row=\"show-open-list\""), tsx.indexOf("data-kanban-sheet-row=\"new-project\""));
	// the rows are `<label>`s around the shadcn `Checkbox` (the hand-written
	// `role="checkbox"` button with its `✓` glyph is gone; Radix owns the ARIA)
	assert.equal(tsx.includes('role="checkbox"'), false, "no hand-written checkbox role");
	assert.ok(tsx.includes('import { Checkbox } from "@/components/ui/checkbox"'), "the sheet rows are shadcn Checkboxes");
	assert.equal((sheet.match(/<Checkbox/g) ?? []).length, 2, "both List Options rows carry a Checkbox");
	assert.ok(sheet.includes("checked={listOptions.showOpenList}"), "Open row reflects the board config");
	assert.ok(sheet.includes("checked={closedShown}"), "Closed row reflects the Closed list state");
	assert.equal((sheet.match(/disabled=\{globalView\}/g) ?? []).length, 0, "both switches stay live in the global overview");
	assert.equal(sheet.includes("globalView"), false, "the sheet's List Options rows are not gated at all");
	assert.ok(sheet.includes("onCheckedChange={() => setOpenList(!listOptions.showOpenList)}"));
	assert.ok(sheet.includes("onCheckedChange={() => setClosedList(!listOptions.showClosedList)}"));
	// the label filter is ONE flat group: an item has no status, every label
	// (`state::*` included) is a label
	assert.equal(tsx.includes("<SelectLabel>State</SelectLabel>"), false, "the State group heading is gone");
	assert.equal(tsx.includes("stateLabelOptions"), false, "no state/plain split");
	assert.ok(tsx.includes("<SelectLabel>Labels</SelectLabel>"), "one Labels group heading");
	assert.ok(tsx.includes("const labelOptions = useMemo(() => sortLabels(payload?.labels ?? []), [payload]);"));
});

test("a keyboard move (h/l) steps through the rendered lists, adding / dropping labels like a drag", () => {
	const tsx = readSource("web.tsx");
	const labelByColumn = tsx.slice(tsx.indexOf("const labelByColumn"), tsx.indexOf("const openItem"));
	// the current list is explicit: a card sits in Open + every label list it
	// carries, so `currentListId` picks the first label list (no state priority)
	assert.ok(labelByColumn.includes("const currentId = currentListId(columns, item);"));
	// the step is the very same drop plan as a drag (`fromList` = the list it is in,
	// `targetList` = the adjacent one) and writes an `update`, not a `move`
	assert.ok(labelByColumn.includes("const plan = planDrop({"), "the keyboard step uses planDrop");
	assert.ok(labelByColumn.includes("fromList: from"), "the list the card leaves drops its label");
	assert.ok(labelByColumn.includes("targetList: target"));
	assert.ok(labelByColumn.includes("void performDrop(item, {"), "the write is the shared drop write");
	assert.equal(labelByColumn.includes("performMove"), false, "no move RPC is left");
	assert.equal(labelByColumn.includes("columnDropStatus"), false, "the column math is gone from the board");
	assert.equal(labelByColumn.includes("itemInList"), false, "the move no longer guesses the list itself");
});

test("the labels sheet is a flat checklist: tick to add a label, untick to remove it", () => {
	const tsx = readSource("web.tsx");
	const sheet = tsx.slice(tsx.indexOf('data-kanban-sheet="labels"'), tsx.indexOf("data-kanban-sheet-row=\"open\""));
	assert.ok(tsx.includes("lists: projectBoardLists(project)"), "the item's own board lists are the source");
	assert.ok(tsx.includes("board: payload.board"), "the rendered board feeds the counts");
	assert.ok(tsx.includes("const targets = labelTargets({"), "the rows are the label targets");
	assert.ok(sheet.includes("<span className={SHEET_LABEL}>Labels</span>"), "the panel is titled Labels");
	assert.equal(tsx.includes("Move to"), false, "there is no `Move to` copy any more");
	assert.equal(tsx.includes("moveTargets"), false, "the move targets are gone");
	assert.ok(sheet.includes("data-kanban-sheet-row=\"label\""), "the rows keep their marker");
	assert.ok(sheet.includes("data-kanban-sheet-label={target.label}"), "each row names its label");
	assert.ok(sheet.includes('aria-pressed={target.checked ? "true" : "false"}'), "the row says whether the card carries it");
	assert.ok(sheet.includes("<ToneDot tone={labelTone(target.label)} />"), "each row carries its label tone");
	assert.ok(sheet.includes("{target.label}"), "the row shows the full label (`state::todo`, `yauth`)");
	assert.ok(tsx.includes("void toggleLabelFromSheet(item, target)"));
	assert.ok(tsx.includes("patch: { labels: next }"));
	// the sheet carries labels only: Open / Closed / Delete are NOT rows (they would
	// have to be the card's buttons again — Close and Delete are drawer actions now)
	assert.ok(tsx.includes('data-kanban-sheet-row="open"'), "the sheet still opens the drawer");
	assert.equal(tsx.includes('data-kanban-sheet-row="archive"'), false, "no Close / Reopen row in the sheet");
	assert.equal(tsx.includes('data-kanban-sheet-row="delete"'), false, "no Delete row in the sheet");
});

test("the header Edit mode seeds its drafts from the live form, not the stale server view", () => {
	const tsx = readSource("web.tsx");
	const start = tsx.slice(tsx.indexOf("const startEditing = "), tsx.indexOf("const cancelEditing = "));
	assert.ok(start.length > 200, "startEditing was not found");
	// a single-field edit commits on the Edit button's mousedown, and the item view
	// only refreshes when that save's reply lands: reading `item` here would seed the
	// form with the value that is being replaced, and Save would write it back
	assert.equal(start.includes("item.title"), false, "startEditing reads the stale server title");
	assert.equal(start.includes("item.description"), false, "startEditing reads the stale server description");
	assert.ok(start.includes('editRef.current === "title" ? editDraft : form.title'), "the title draft");
	assert.ok(start.includes('editRef.current === "description" ? editDraft : form.description'), "the description draft");
	// an editor that is still open hands its field over to the Edit mode
	assert.ok(start.includes("editRef.current = null;"), "the open editor is not handed over");
	assert.ok(start.includes("setEdit(null);"), "the single-field editor stays open next to the Edit mode");
	assert.ok(start.includes("setEditing(true);"));
	// the stale-read window is real: the one-field commit saves asynchronously
	assert.ok(tsx.includes("values[field] = draft;"), "the single-field commit patches one field");
	assert.ok(tsx.includes('const dirty = formDirty(base, form) || edit !== null || editing'), "the draft flag");
});

test("a single-field description edit renders its own validation error", () => {
	const tsx = readSource("web.tsx");
	const desc = tsx.slice(tsx.indexOf("pi-kanban-desc group/desc"), tsx.indexOf("pi-kanban-desc-actions absolute"));
	assert.ok(desc.length > 200, "the description field was not found");
	assert.ok(desc.includes("!editing && formError !== null"), "the description editor renders no error");
	assert.ok(desc.includes('className="text-[11px] text-warning"'), "the error keeps the panel's error style");
	// the Edit mode keeps its one error slot under the title (both fields save there)
	assert.ok(tsx.includes('formError !== null && (edit === "title" || editing)'), "the title / Edit mode error slot");
});

test("the list header's icon group cannot be squeezed in the collapsed strip", () => {
	const tsx = readSource("web.tsx");
	const span = /<span className=\{`pi-kanban-col-actions[^`]*`\}>/.exec(tsx)?.[0] ?? "";
	assert.ok(span.length > 0, "the column action group was not found");
	assert.ok(/\bflex flex-none items-center\b/.test(span), "the icon group can shrink inside the 168px strip");
	// the folded list keeps its narrow width
	assert.ok(tsx.includes('"w-[168px] max-w-[var(--kb-col-w)] min-w-0 flex-[0_0_auto] self-start"'), "the collapsed width");
});
