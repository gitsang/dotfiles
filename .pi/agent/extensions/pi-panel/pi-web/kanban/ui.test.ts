import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
	ORDER_STEP as MODEL_ORDER_STEP,
	defaultColumns,
	slugifyProjectId as modelSlugifyProjectId,
} from "../../kanban/model.ts";
import {
	BOARD_BREAKPOINTS,
	COLUMN_TONES,
	COLUMN_WIDTH_PX,
	DEFAULT_COLUMNS,
	EMPTY_FILTERS,
	LABEL_TONES,
	ORDER_STEP,
	KANBAN_PANEL_ID,
	POLL_QUERY_MAX_CHARS,
	PROJECT_ID_PATTERN,
	activeFilterCount,
	avatarInitial,
	boardItemCount,
	childProgress,
	columnDropStatus,
	dropLineIndex,
	columnTone,
	columnWidthCss,
	columnWidthPx,
	columnsFromText,
	columnsToText,
	compareOrder,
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
	isoDay,
	labelTone,
	normalizeQuery,
	patchFromForm,
	pathsFromText,
	pathsToText,
	planMove,
	projectColumns,
	projectFormDirty,
	projectFormFromProject,
	projectIdPreview,
	projectPatchFromForm,
	reposFromText,
	reposToText,
	shortActor,
	sortByOrder,
	validateForm,
	validateProjectForm,
	type BoardFilters,
	type BoardPayload,
	type BoardView,
	type ItemFormValues,
	type KanbanItemView,
	type KanbanProject,
	type ProjectFormValues,
} from "./ui.ts";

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
		status: "todo",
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
		status: "todo",
		parent: "",
		...overrides,
	};
}

// ---------------------------------------------------------------------------
// Shared constants stay in sync with kanban/model.ts
// ---------------------------------------------------------------------------

test("ORDER_STEP and DEFAULT_COLUMNS mirror kanban/model.ts", () => {
	assert.equal(ORDER_STEP, MODEL_ORDER_STEP);
	assert.deepEqual(DEFAULT_COLUMNS, defaultColumns());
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

test("columnDropStatus addresses a board column by id and the global view by canonical", () => {
	const columns = [
		{ id: "doing", name: "Doing", canonical: "doing", done: false },
		{ id: "shipping", name: "Shipping", canonical: "done", done: true },
	];
	assert.equal(columnDropStatus(columns, "doing"), "doing");
	assert.equal(columnDropStatus(columns, "done"), "shipping");
	assert.equal(columnDropStatus(columns, "unknown"), null);
	assert.equal(columnDropStatus(columns, ""), null);
	assert.equal(columnDropStatus(columns, "archived"), null);
	assert.equal(columnDropStatus([], "todo"), null);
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

const columns = [
	{ id: "todo", name: "Todo", canonical: "todo", done: false },
	{ id: "doing", name: "Doing", canonical: "doing", done: false },
	{ id: "shipping", name: "Shipping", canonical: "done", done: true },
];

test("planMove: reorder inside a column picks the midpoint of the new neighbours", () => {
	const a = { project: "alpha", number: 1, status: "todo", order: 1 * ORDER_STEP };
	const b = { project: "alpha", number: 2, status: "todo", order: 2 * ORDER_STEP };
	const c = { project: "alpha", number: 3, status: "todo", order: 3 * ORDER_STEP };
	const result = planMove({
		scope: "project",
		item: c,
		targetColumn: "todo",
		index: 1,
		columnItems: [a, b, c],
		projectColumns: columns,
	});
	assert.deepEqual(result, { ok: true, status: "todo", order: 1.5 * ORDER_STEP, noop: false });
});

test("planMove: dropping a card where it already is reports a noop", () => {
	const a = { project: "alpha", number: 1, status: "todo", order: 1 * ORDER_STEP };
	const b = { project: "alpha", number: 2, status: "todo", order: 1 * ORDER_STEP + ORDER_STEP };
	const result = planMove({
		scope: "project",
		item: a,
		targetColumn: "todo",
		index: 0,
		columnItems: [a, b],
		projectColumns: columns,
	});
	assert.equal(result.ok, true);
	assert.equal(result.ok && result.noop, true);
});

test("planMove: moving to another column lands at the dropped index there", () => {
	const a = { project: "alpha", number: 1, status: "todo", order: ORDER_STEP };
	const target = { project: "alpha", number: 2, status: "doing", order: 5 * ORDER_STEP };
	const result = planMove({
		scope: "project",
		item: a,
		targetColumn: "doing",
		index: 0,
		columnItems: [target],
		projectColumns: columns,
	});
	assert.deepEqual(result, { ok: true, status: "doing", order: 4 * ORDER_STEP, noop: false });

	const tail = planMove({
		scope: "project",
		item: a,
		targetColumn: "doing",
		index: 1,
		columnItems: [target],
		projectColumns: columns,
	});
	assert.deepEqual(tail, { ok: true, status: "doing", order: 6 * ORDER_STEP, noop: false });
});

test("planMove: global view only changes the column (tail of the item's own board)", () => {
	const own = { project: "beta", number: 4, status: "todo", order: ORDER_STEP };
	const foreign = { project: "alpha", number: 9, status: "doing", order: 7 * ORDER_STEP };
	const toDone = planMove({
		scope: "all",
		item: own,
		targetColumn: "done",
		index: 0,
		columnItems: [foreign],
		projectColumns: columns,
	});
	assert.deepEqual(toDone, { ok: true, status: "shipping", noop: false });

	const sameColumn = planMove({
		scope: "all",
		item: own,
		targetColumn: "todo",
		index: 0,
		columnItems: [own, foreign],
		projectColumns: columns,
	});
	assert.deepEqual(sameColumn, { ok: true, status: "todo", noop: true });
});

test("planMove: unknown buckets and missing columns are refused", () => {
	const own = { project: "alpha", number: 1, status: "todo", order: ORDER_STEP };
	for (const target of ["unknown", "archived", ""]) {
		const result = planMove({
			scope: "project",
			item: own,
			targetColumn: target,
			index: 0,
			columnItems: [own],
			projectColumns: columns,
		});
		assert.equal(result.ok, false);
		assert.match((result as { error: string }).error, /no column/);
	}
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
		broken: [],
		columns: [
			{ id: "todo", name: "Todo", canonical: "todo", done: false, items: [item({ number: 1 })] },
			{ id: "doing", name: "Doing", canonical: "doing", done: false, items: [item({ number: 2, status: "doing" })] },
		],
	};
	assert.equal(findItemInBoard(board, "alpha", 2)?.status, "doing");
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
		labels: ["web"],
		parent: 4,
		status: "doing",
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

	// status and parent are committed by their own RPCs, never by the form patch
	const statusOnly = { ...base, status: "done", parent: "9" };
	assert.deepEqual(patchFromForm(base, statusOnly), {});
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
	assert.equal(
		eventSummary({ op: "move", patch: { status: ["todo", "doing"] } }),
		"move · status: todo → doing",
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

test("project form text fields round-trip repos, paths and columns", () => {
	assert.equal(
		reposToText([{ remote: "git@github.com:org/a.git" }, { path: "/src/b" }, { branch: "x" }]),
		"git@github.com:org/a.git\n/src/b",
	);
	assert.deepEqual(reposFromText("  git@github.com:org/a.git \n\n/src/b\n/src/b "), [
		"git@github.com:org/a.git",
		"/src/b",
	]);
	assert.equal(pathsToText(["/a", "/b"]), "/a\n/b");
	assert.deepEqual(pathsFromText("/a\n\n /b "), ["/a", "/b"]);

	const text = columnsToText(project().columns);
	assert.equal(text, "doing | Doing | doing | open\nshipped | Shipped | done | done");
	assert.deepEqual(columnsFromText(text), project().columns);
	// short forms: name/canonical default to the id, `done` defaults to canonical === "done"
	assert.deepEqual(columnsFromText("backlog\nshipped | Shipped\nblocked | Blocked | done | yes"), [
		{ id: "backlog", name: "backlog", canonical: "backlog", done: false },
		{ id: "shipped", name: "Shipped", canonical: "shipped", done: false },
		{ id: "blocked", name: "Blocked", canonical: "done", done: true },
	]);
	// blank lines and duplicate ids are dropped
	assert.deepEqual(columnsFromText("  \ntodo | Todo\ntodo | Again"), [
		{ id: "todo", name: "Todo", canonical: "todo", done: false },
	]);
	assert.deepEqual(columnsFromText("   "), []);
});

test("projectFormFromProject fills every field and projectPatchFromForm only sends what changed", () => {
	const base = projectFormFromProject(project());
	assert.equal(base.id, "yvault");
	assert.equal(base.name, "Yvault");
	assert.equal(base.description, "the yvault family");
	assert.equal(base.repos, "git@github.com:org/yvault-factory.git\n/home/me/src/yvault-cd");
	assert.equal(base.paths, "/home/me/src/yvault-apps");
	assert.equal(base.columns, "doing | Doing | doing | open\nshipped | Shipped | done | done");
	assert.equal(projectFormDirty(base, { ...base }), false);
	assert.deepEqual(projectPatchFromForm(base, { ...base }), {});

	// whitespace-only edits are not changes
	assert.deepEqual(projectPatchFromForm(base, { ...base, name: "  Yvault ", repos: `${base.repos}\n` }), {});

	const renamed = projectPatchFromForm(base, { ...base, name: "Yvault family" });
	assert.deepEqual(renamed, { name: "Yvault family" });

	const cleared = projectPatchFromForm(base, { ...base, description: "   " });
	assert.deepEqual(cleared, { description: null });

	const lists = projectPatchFromForm(base, {
		...base,
		repos: "https://github.com/org/yvault-apps",
		paths: "",
		columns: "backlog | Backlog",
	});
	assert.deepEqual(lists, {
		repos: ["https://github.com/org/yvault-apps"],
		paths: [],
		columns: [{ id: "backlog", name: "Backlog", canonical: "backlog", done: false }],
	});

	// a new project starts from an empty form
	const fresh = projectFormFromProject(null);
	assert.deepEqual(fresh, { id: "", name: "", description: "", repos: "", paths: "", columns: "" });
	assert.equal(projectFormDirty(fresh, { ...fresh, name: "Fresh" }), true);
});

test("validateProjectForm requires a name and accepts any id (the store slugifies it)", () => {
	const values: ProjectFormValues = {
		id: "",
		name: "Yvault",
		description: "",
		repos: "",
		paths: "",
		columns: "",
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

test("projectPatchFromForm keeps the repos fields the textarea does not show", () => {
	const repos = [
		{ remote: "git@github.com:org/a.git", path: "/home/me/src/a", branch: "main" },
		{ path: "/home/me/src/b" },
	];
	const base = projectFormFromProject(
		project({ repos } as Partial<KanbanProject>),
	) as ProjectFormValues;
	assert.equal(base.repos, "git@github.com:org/a.git\n/home/me/src/b");

	// opening and cancelling (or saving an unrelated field) never touches repos
	assert.deepEqual(projectPatchFromForm(base, { ...base }, repos), {});
	assert.deepEqual(
		projectPatchFromForm(base, { ...base, name: "Renamed" }, repos),
		{ name: "Renamed" },
	);

	// adding a line keeps the untouched line's path/branch
	const added = projectPatchFromForm(base, { ...base, repos: `${base.repos}\n/tmp/c` }, repos);
	assert.deepEqual(added.repos, [
		{ remote: "git@github.com:org/a.git", path: "/home/me/src/a", branch: "main" },
		{ path: "/home/me/src/b" },
		"/tmp/c",
	]);

	// an edited line is sent as plain text (the store normalises it)
	const edited = projectPatchFromForm(
		base,
		{ ...base, repos: "https://github.com/org/other\n/home/me/src/b" },
		repos,
	);
	assert.deepEqual(edited.repos, ["https://github.com/org/other", { path: "/home/me/src/b" }]);
});

test("every kanban drawer is a modal dialog (so the host Escape closes only the drawer)", () => {
	// the host's `escapeIsFree` only yields to `[aria-modal="true"]`, `.menu-pop`
	// and text fields: without it Escape would leave the whole kanban main view
	const source = readFileSync(join(import.meta.dirname, "web.tsx"), "utf8");
	const drawers = source.match(/<div[^>]*className="pi-kanban-drawer"[^>]*>/g) ?? [];
	assert.equal(drawers.length, 4, `expected 4 drawers, saw ${drawers.length}`);
	for (const tag of drawers) {
		assert.match(tag, /role="dialog"/, tag);
		assert.match(tag, /aria-modal="true"/, tag);
	}
	// the bundle built from web.tsx carries the same markers
	const bundle = readFileSync(join(import.meta.dirname, "web.js"), "utf8");
	assert.match(bundle, /aria-modal/);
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

function boardColumn(id: string, canonical: string, done: boolean, items: KanbanItemView[] = []) {
	return { id, name: id, canonical, done, items };
}

function boardPayload(options: {
	scope?: "project" | "all";
	project?: string | null;
	projects?: string[];
	columns?: BoardView["columns"];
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
			broken: [],
		},
		projects: ids.map((id) => project({ id, name: id })),
		labels: [],
		assignees: [],
		actor: { id: "human:tester", kind: "human", name: "tester" },
	};
}

test("boardItemCount adds up the cards of every column", () => {
	assert.equal(boardItemCount({ columns: [] }), 0);
	assert.equal(
		boardItemCount({
			columns: [
				boardColumn("todo", "todo", false, [item({ number: 1 }), item({ number: 2 })]),
				boardColumn("doing", "doing", false, []),
				boardColumn("done", "done", true, [item({ number: 3, status: "done" })]),
			],
		}),
		3,
	);
});

test("emptyStateOf: both payload shapes (project keeps empty columns, global drops them)", () => {
	const filter: BoardFilters = { q: "zzz", assignee: "", label: "" };
	const item1 = item({ number: 1 });
	const columns = [
		boardColumn("todo", "todo", false, [item1]),
		boardColumn("doing", "doing", false),
	];

	// a board with cards is never empty
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"], columns })), null);
	assert.equal(emptyStateOf(boardPayload({ projects: ["alpha"], columns }), filter), null);

	// global overview with nothing on it (it drops empty columns)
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

	// no projects at all wins over the filter (there is nothing to filter)
	assert.equal(emptyStateOf(boardPayload({ projects: [] })), "no-projects");
	assert.equal(emptyStateOf(boardPayload({ projects: [] }), filter), "no-projects");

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

test("childProgress counts the children that reached a done column", () => {
	const cols = [
		{ id: "todo", name: "Todo", canonical: "todo", done: false },
		{ id: "shipped", name: "Shipped", canonical: "done", done: true },
	];
	assert.deepEqual(childProgress([], cols), { done: 0, total: 0 });
	assert.deepEqual(childProgress([{ status: "todo" }, { status: "shipped" }], cols), { done: 1, total: 2 });
	// a global-view child names the canonical group instead of the project column
	assert.deepEqual(childProgress([{ status: "done" }, { status: "done" }], cols), { done: 2, total: 2 });
	assert.deepEqual(childProgress([{ status: "unknown" }], cols), { done: 0, total: 1 });
	assert.deepEqual(childProgress([{ status: "todo" }], []), { done: 0, total: 1 });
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

test("the board layer flip (canvas < column < card) is defined for both themes", () => {
	const css = extractCss();
	const light = css.slice(css.indexOf(':root[data-theme="light"] .pi-kanban'));
	assert.match(css, /--kb-col-bg: var\(--bg-elev\);/);
	assert.match(css, /--kb-card-bg: var\(--bg-elev-2\);/);
	// the light canvas is light and its elev layers go the other way, so they swap
	assert.match(light, /--kb-col-bg: var\(--bg-elev-2\);/);
	assert.match(light, /--kb-card-bg: var\(--bg-elev\);/);
	// the columns sit on the canvas, the cards on the columns
	assert.match(css, /\.pi-kanban\s*\{[^}]*background: var\(--bg\);/);
	assert.match(css, /\.pi-kanban-col\s*\{[^}]*background: var\(--kb-col-bg\);/);
	assert.match(css, /\.pi-kanban-card\s*\{[^}]*background: var\(--kb-card-bg\);/);
});

test("the neutral dot clears 3:1 against the surfaces it sits on in both themes", () => {
	const css = extractCss();
	// the dot is a 6px non-text indicator, so it follows the host `--text-faint` in
	// both themes instead of a lighter grey the palette can not guarantee
	assert.match(css, /--kb-dot-dim: var\(--text-faint\);/);
	const light = css.slice(css.indexOf(':root[data-theme="light"] .pi-kanban'));
	assert.equal(/--kb-dot-dim\s*:/.test(light), false, "the light theme must not lighten the dot back");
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

test("the new-item drawer's column picker fills the field row (not the 72px label column)", () => {
	const css = extractCss();
	// `.pi-kanban-field > span` (0,1,1) outranks the generic `.pi-kanban-grow` (0,1,0),
	// so the wrapper of the dot + select needs its own rule to claim the row
	assert.match(css, /\.pi-kanban-field > span \{ flex: 0 0 72px;/);
	assert.match(css, /\.pi-kanban-field > \.pi-kanban-status \{ flex: 1 1 auto; min-width: 0; \}/);
	assert.match(
		css,
		/\.pi-kanban-field > \.pi-kanban-status > \.pi-kanban-status-select \{ flex: 1 1 auto; min-width: 0; \}/,
	);
	// the detail drawer's inline status picker is inside a `.pi-kanban-row`, never a
	// field row: no rule may stretch it to 100% of its parent
	assert.equal(/\.pi-kanban-status \{[^}]*[^a-z-]width:/.test(css), false, "the status wrapper keeps its intrinsic width");
	assert.equal(/\.pi-kanban-status-select \{[^}]*[^a-z-]width:/.test(css), false, "the select keeps its intrinsic width");
	const tsx = readSource("web.tsx");
	assert.ok(
		tsx.includes('<span className="pi-kanban-status pi-kanban-grow">'),
		"the new-item drawer wraps its column select in the field-row status span",
	);
});

test("the stream indicator keeps its state readable when the label is hidden", () => {
	const tsx = readSource("web.tsx");
	const css = extractCss();
	// below 640px the visible label is dropped, so the state word lives on the container
	assert.ok(tsx.includes('aria-label={`Board stream: ${liveLabel}`}'), "the live dot carries an aria-label");
	assert.ok(tsx.includes('role="status"'), "and announces state changes");
	assert.ok(tsx.includes("title={`Board stream (SSE): ${liveLabel}`}"), "the tooltip names the state too");
	const narrow = css.slice(css.indexOf("@media (max-width: 640px)"));
	assert.match(narrow, /\.pi-kanban-live > span \{ display: none; \}/);
});

test("the scrim click never discards an unsaved drawer draft", () => {
	const tsx = readSource("web.tsx");
	// the parent only closes on a scrim click when the open drawer is clean
	assert.match(tsx, /className="pi-kanban-scrim"[\s\S]{0,220}if \(!draftDirty\) setDetail\(null\)/);
	// all three editable drawers report their draft state and clear it on unmount
	assert.equal(tsx.split("onDirtyChange={setDraftDirty}").length - 1, 4, "every drawer passes onDirtyChange");
	assert.equal(tsx.split("useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])").length - 1, 3);
});

test("every tone the model can return has a dot rule", () => {
	const css = extractCss();
	for (const tone of new Set([...COLUMN_TONES, ...LABEL_TONES])) {
		assert.match(css, new RegExp(`\\.pi-kanban-col-dot\\[data-tone="${tone}"\\]`), `no column dot rule for ${tone}`);
		assert.match(css, new RegExp(`\\.pi-kanban-label\\[data-tone="${tone}"\\]`), `no label dot rule for ${tone}`);
		assert.match(css, new RegExp(`\\.pi-kanban-chip-btn\\[data-tone="${tone}"\\]`), `no drawer chip rule for ${tone}`);
	}
});

test("plugin CSS carries the breakpoints, the touch targets and reduced motion", () => {
	const css = extractCss();
	assert.match(css, /\.pi-kanban-col-head/);
	assert.match(css, /\.pi-kanban-col-dot\b/);
	assert.match(css, /\.pi-kanban-col-actions\s*\{[^}]*opacity: 0;/);
	assert.match(css, /\.pi-kanban-col:focus-within \.pi-kanban-col-actions\s*\{\s*opacity: 1;/);
	// the CSS breakpoints are exactly the ones the pure layout helpers compute
	for (const width of [BOARD_BREAKPOINTS.wide, BOARD_BREAKPOINTS.mid, BOARD_BREAKPOINTS.narrow]) {
		assert.match(css, new RegExp(`@media \\(max-width: ${width}px\\)`));
	}
	assert.match(css, new RegExp(`--kb-col-w: ${COLUMN_WIDTH_PX.wide}px`));
	assert.match(css, new RegExp(`--kb-col-w: ${COLUMN_WIDTH_PX.mid}px`));
	assert.match(css, new RegExp(`--kb-col-w: ${COLUMN_WIDTH_PX.narrow}px`));
	assert.match(css, /--kb-col-w: min\(82vw, 320px\)/);
	assert.match(css, /scroll-snap-type: x proximity/);
	// ≥40px touch targets below 820px (inputs/buttons/column `+`)
	const narrow = css.slice(css.indexOf("@media (max-width: 820px)"));
	assert.ok(narrow.length > 0, "the 820px media query is missing");
	assert.match(narrow, /height: 40px/);
	assert.match(narrow, /\.pi-kanban-col-btn \{ width: 34px; height: 34px; \}/);
	assert.match(narrow, /\.pi-kanban-col-actions \{ opacity: 1; \}/);
	assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
	const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
	assert.match(reduced, /\.pi-kanban-skel \{ animation: none; \}/);
});

test("the redesign keeps every interaction and the bundle is rebuilt from web.tsx", () => {
	const tsx = readSource("web.tsx");
	const bundle = readSource("web.js");
	const markers = [
		// interactions the board had before the redesign — none may disappear
		"aria-modal", "pi-kanban-action", "pi-kanban-ghost", "pi-kanban-drop",
		"data-kanban-column", "data-kanban-card", "data-kanban-detail", "data-kanban-new",
		"data-kanban-project", "data-kanban-detail-loading",
		"All projects", "New project", "Anyone", "Any label", "+ New", "Retry",
		"Claim", "Release", "Archive", "Restore",
		"Assignees", "Labels", "Fields", "Description", "Children", "Links", "Comments", "History",
		"pi-kanban-label-pool", "expectedRev", "project_delete", "project_create", "project_update",
		"onPointerDown", "resolveDropTarget", "planMove", "dropLineIndex", "pointermove",
		// the redesign itself
		"pi-kanban-chiprow", "pi-kanban-metarow", "pi-kanban-live", "pi-kanban-filter-chip",
		"pi-kanban-resultcount", "pi-kanban-scrim", "pi-kanban-skel", "pi-kanban-details",
		"pi-kanban-status-select", "pi-kanban-empty-icon", "pi-kanban-col-actions",
		"pi-kanban-avatars", "pi-kanban-avatar", "pi-kanban-progress", "data-kanban-loading",
	];
	for (const marker of markers) {
		assert.ok(tsx.includes(marker), `web.tsx lost ${marker}`);
		assert.ok(bundle.includes(marker), `web.js is stale (missing ${marker})`);
	}
	// the redesign replaced the old flat chip row and the 208px column
	assert.equal(tsx.includes("pi-kanban-card-meta"), false);
	assert.equal(tsx.includes("flex: 0 0 208px"), false);
	assert.equal(bundle.includes("pi-kanban-card-meta"), false);
});
