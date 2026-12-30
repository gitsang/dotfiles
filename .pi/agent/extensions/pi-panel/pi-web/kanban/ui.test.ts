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
	DEFAULT_COLUMNS,
	ORDER_STEP,
	KANBAN_PANEL_ID,
	PROJECT_ID_PATTERN,
	columnDropStatus,
	columnsFromText,
	columnsToText,
	compareOrder,
	dueState,
	eventSummary,
	findItemInBoard,
	formatAgo,
	formDirty,
	formFromItem,
	insertionOrder,
	isoDay,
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
	sortByOrder,
	validateForm,
	validateProjectForm,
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
