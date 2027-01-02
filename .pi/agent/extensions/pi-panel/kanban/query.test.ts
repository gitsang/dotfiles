import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { boardPaths } from "./io.ts";
import { createProject, readGlobalBoard, updateGlobalBoard, updateProject } from "./projects.ts";
import {
	addComment,
	archiveItem,
	claimItem,
	createItem,
	linkItems,
	listEvents,
	setParent,
	updateItem,
} from "./store.ts";
import { boardStats, boardView, itemView } from "./query.ts";
import type { KanbanItem } from "./model.ts";

const tempDirs: string[] = [];
const ACTOR = "agent:tester";

/**
 * The four label lists the v3 seed used to ship. A new project's board starts
 * with Open/Closed only, so every test that renders label lists declares them.
 */
const STATE_LISTS = ["state::doing", "state::todo", "state::idea", "state::done"];

function makeRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-kanban-query-"));
	tempDirs.push(dir);
	return dir;
}

after(() => {
	for (const dir of tempDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort
		}
	}
});

function create(
	root: string,
	project: string,
	title: string,
	extra: Record<string, unknown> = {},
): KanbanItem {
	const result = createItem(root, project, { title, ...extra }, { actor: ACTOR });
	assert.equal(result.ok, true, `create failed: ${JSON.stringify(result)}`);
	return (result as { ok: true; item: KanbanItem }).item;
}

function columnIds(columns: Array<{ id: string }>): string[] {
	return columns.map((column) => column.id);
}

function itemNumbers(column: { items: Array<{ number: number }> } | undefined): number[] {
	return (column?.items ?? []).map((item) => item.number);
}

type View = ReturnType<typeof boardView>;

/** Every item number a view shows, de-duplicated (Open + label list repeat items). */
function shownNumbers(view: View): number[] {
	return [...new Set(view.columns.flatMap((column) => column.items.map((item) => item.id)))].sort();
}

function numbers(view: View): number[] {
	return view.columns.flatMap((column) => column.items.map((item) => item.number)).sort((a, b) => a - b);
}

test("boardView renders [Open] + the seed label lists (Doing, Todo, Idea, Done) and sorts each list by order", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	const a = create(root, "demo", "first", { labels: ["state::todo"] });
	const b = create(root, "demo", "second", { labels: ["state::todo"] });
	const doing = create(root, "demo", "in progress", { labels: ["state::doing"] });
	// squeeze b in front of a
	const moved = updateItem(root, "demo", b.number, { order: 1000 }, { actor: ACTOR });
	assert.equal(moved.ok, true);

	const view = boardView({ dir: root, project: "demo" });
	assert.equal(view.all, false);
	assert.equal(view.project, "demo");
	assert.deepEqual(columnIds(view.columns), [
		"open",
		"state-doing",
		"state-todo",
		"state-idea",
		"state-done",
	]);
	assert.deepEqual(view.listOptions, { showOpenList: true, showClosedList: false });
	const byId = new Map(view.columns.map((column) => [column.id, column]));

	// the Open list holds every non-archived item; the label lists hold their label
	assert.deepEqual(itemNumbers(byId.get("open")), [b.number, a.number, doing.number]);
	assert.deepEqual(itemNumbers(byId.get("state-todo")), [b.number, a.number]);
	assert.deepEqual(itemNumbers(byId.get("state-doing")), [doing.number]);
	assert.deepEqual(itemNumbers(byId.get("state-done")), []);
	assert.deepEqual(itemNumbers(byId.get("state-idea")), []);

	// one item is in the Open list AND its label list (GitLab behaviour)
	assert.equal(itemNumbers(byId.get("open")).includes(a.number), true);
	assert.equal(itemNumbers(byId.get("state-todo")).includes(a.number), true);

	// the column shape
	const todo = byId.get("state-todo");
	assert.equal(todo?.kind, "label");
	assert.equal(todo?.name, "Todo");
	assert.equal(todo?.label, "state::todo");
	assert.equal(todo?.canonical, "todo");
	assert.equal(todo?.done, false);
	const open = byId.get("open");
	assert.equal(open?.kind, "open");
	assert.equal(open?.name, "Open");
	assert.equal(open?.canonical, "open");
	assert.equal(open?.done, false);
	assert.equal("label" in (open ?? {}), false);
	assert.equal(
		byId.get("state-done")?.done,
		false,
		"no label list is a done column: only the Closed list is",
	);

	// items carry the external id and derived children/links summaries
	const viewItem = byId.get("state-todo")?.items[0] as { id: string; children: number[]; links: unknown[] };
	assert.equal(viewItem.id, `demo#${b.number}`);
	assert.deepEqual(viewItem.children, []);
	assert.deepEqual(viewItem.links, []);
	assert.deepEqual(view.broken, []);

	// no project and no `all`: an empty shell, never a throw
	assert.deepEqual(boardView({ dir: root }).columns, []);
	assert.deepEqual(boardView({ dir: root }).listOptions, { showOpenList: true, showClosedList: false });
});

test("boardView shows the Closed list on request and hides Open when asked", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	const open = create(root, "demo", "open one", { labels: ["state::todo"] });
	const closed = create(root, "demo", "closed one", { labels: ["state::done"] });
	archiveItem(root, "demo", closed.number, { actor: ACTOR });

	const withClosed = boardView({ dir: root, project: "demo", showClosedList: true });
	assert.deepEqual(columnIds(withClosed.columns), [
		"open",
		"state-doing",
		"state-todo",
		"state-idea",
		"state-done",
		"closed",
	]);
	assert.deepEqual(withClosed.listOptions, { showOpenList: true, showClosedList: true });
	const closedColumn = withClosed.columns.at(-1);
	assert.equal(closedColumn?.kind, "closed");
	assert.equal(closedColumn?.name, "Closed");
	assert.equal(closedColumn?.canonical, "closed");
	assert.equal(closedColumn?.done, true);
	assert.deepEqual(itemNumbers(closedColumn), [closed.number], "the Closed list holds archived items");
	// the label list keeps only the open item, the archived one is in Closed
	assert.deepEqual(itemNumbers(withClosed.columns.find((column) => column.id === "state-done")), []);
	assert.deepEqual(itemNumbers(withClosed.columns.find((column) => column.id === "state-todo")), [open.number]);

	// with Closed shown nothing is counted as hidden
	assert.equal(
		withClosed.columns.some((column) => "closed" in column),
		false,
		"no hidden-closed counts while the Closed list is visible",
	);

	const noOpen = boardView({ dir: root, project: "demo", showOpenList: false });
	assert.deepEqual(columnIds(noOpen.columns), ["state-doing", "state-todo", "state-idea", "state-done"]);
	assert.deepEqual(noOpen.listOptions, { showOpenList: false, showClosedList: false });
});

test("boardView counts label-less items hidden by a hidden Open list (hiddenUnlabeled)", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	// a label-less item lives in the Open list only
	const bare = create(root, "demo", "no labels");
	const todo = create(root, "demo", "labelled", { labels: ["state::todo"] });
	const archived = create(root, "demo", "closed bare");
	archiveItem(root, "demo", archived.number, { actor: ACTOR });

	// with Open shown nothing is hidden
	const withOpen = boardView({ dir: root, project: "demo", showClosedList: true });
	assert.equal("hiddenUnlabeled" in withOpen, false, "no hidden count while the Open list renders");
	assert.deepEqual(numbers(withOpen).includes(bare.number), true);

	// Open hidden: the label-less open item is in no list at all → counted; the
	// archived bare item is in the Closed list, which is shown → not counted
	const noOpen = boardView({ dir: root, project: "demo", showOpenList: false, showClosedList: true });
	assert.equal(noOpen.hiddenUnlabeled, 1);
	assert.deepEqual(shownNumbers(noOpen).includes("demo#1"), false, "it really is invisible in the columns");

	// the Closed list hidden too: the archived bare item stays in Closed's hidden
	// count, only the open label-less one is reported here
	const minimal = boardView({ dir: root, project: "demo", showOpenList: false, showClosedList: false });
	assert.equal(minimal.hiddenUnlabeled, 1);
	assert.deepEqual(itemNumbers(minimal.columns.find((column) => column.id === "state-todo")), [todo.number]);

	// the item filter applies to the count (a `q` that matches nothing hides it)
	const filtered = boardView({ dir: root, project: "demo", showOpenList: false, filter: { q: "zzz" } });
	assert.equal("hiddenUnlabeled" in filtered, false);

	// the global overview counts the same way, from its OWN board config: Open
	// hidden there makes every project's label-less item invisible
	createProject({ id: "other", name: "Other" }, root);
	create(root, "other", "bare too");
	updateProject("demo", { board: { showOpenList: false, showClosedList: false } }, root);
	const patchedGlobal = updateGlobalBoard(root, { lists: ["state::todo"], showOpenList: false });
	assert.equal(patchedGlobal.ok, true);
	const global = boardView({ dir: root, all: true });
	assert.equal(global.listOptions.showOpenList, false);
	assert.equal(global.hiddenUnlabeled, 2, "one label-less item per board, both invisible");
	assert.deepEqual(itemNumbers(global.columns.find((column) => column.id === "state-todo")), [todo.number]);
	const globalWithOpen = boardView({ dir: root, all: true, showOpenList: true });
	assert.equal("hiddenUnlabeled" in globalWithOpen, false);
});

test("boardView overlays the project's List Options and an explicit override wins", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	create(root, "demo", "one");
	// persisted: Closed list on, Open list off
	const patched = updateProject("demo", { board: { showOpenList: false, showClosedList: true } }, root);
	assert.equal(patched.ok, true);

	const fromConfig = boardView({ dir: root, project: "demo" });
	assert.deepEqual(columnIds(fromConfig.columns), [
		"state-doing",
		"state-todo",
		"state-idea",
		"state-done",
		"closed",
	]);
	assert.deepEqual(fromConfig.listOptions, { showOpenList: false, showClosedList: true });

	// the per-render override wins over the stored config
	const overridden = boardView({ dir: root, project: "demo", showOpenList: true, showClosedList: false });
	assert.deepEqual(columnIds(overridden.columns), [
		"open",
		"state-doing",
		"state-todo",
		"state-idea",
		"state-done",
	]);
	assert.deepEqual(overridden.listOptions, { showOpenList: true, showClosedList: false });
});

test("boardView counts the hidden closed items per label list, filtered by the other filters", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	const open = create(root, "demo", "open one", { labels: ["ui", "state::todo"] });
	const closedA = create(root, "demo", "closed one", { labels: ["ui", "state::todo"] });
	const closedB = create(root, "demo", "closed two", { labels: ["docs", "state::todo"] });
	claimItem(root, "demo", closedA.number, { actor: "agent:alice" });
	archiveItem(root, "demo", closedA.number, { actor: ACTOR });
	archiveItem(root, "demo", closedB.number, { actor: ACTOR });

	const byId = (view: View, id: string) => view.columns.find((column) => column.id === id);
	const view = boardView({ dir: root, project: "demo" });
	assert.deepEqual(itemNumbers(byId(view, "state-todo")), [open.number], "closed items stay hidden");
	assert.equal(byId(view, "state-todo")?.closed, 2);
	assert.equal("closed" in (byId(view, "state-doing") ?? {}), false, "an empty count is omitted");
	assert.equal("closed" in (byId(view, "open") ?? {}), false, "the Open list never counts hidden items");

	// includeArchived shows them in the label lists too and stops counting them as hidden
	const shown = boardView({ dir: root, project: "demo", filter: { includeArchived: true } });
	assert.deepEqual(shown.columns.find((column) => column.id === "state-todo")?.items.map((i) => i.number), [
		open.number,
		closedA.number,
		closedB.number,
	]);
	assert.equal("closed" in (byId(shown, "state-todo") ?? {}), false);
	// an archived item is never in the Open list, even with includeArchived
	assert.deepEqual(itemNumbers(byId(shown, "open")), [open.number]);

	// the count honours every other filter
	assert.equal(byId(boardView({ dir: root, project: "demo", filter: { label: "ui" } }), "state-todo")?.closed, 1);
	assert.equal(
		byId(boardView({ dir: root, project: "demo", filter: { assignee: "agent:alice" } }), "state-todo")?.closed,
		1,
	);
	const doingFilter = boardView({ dir: root, project: "demo", filter: { label: "state::doing" } });
	assert.equal(
		"closed" in (byId(doingFilter, "state-todo") ?? {}),
		false,
		"a label filter excludes the hidden todo items from the count too",
	);
	assert.equal(
		byId(boardView({ dir: root, project: "demo", filter: { q: "closed two" } }), "state-todo")?.closed,
		1,
	);
	assert.equal(
		"closed" in (byId(boardView({ dir: root, project: "demo", filter: { q: "nothing" } }), "state-todo") ?? {}),
		false,
	);
});

test("boardView filters by assignee, label (full/short), text and archive state", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	const one = create(root, "demo", "Fix login bug", {
		description: "session expires too early",
		labels: ["bug", "state::doing"],
	});
	const two = create(root, "demo", "Write docs", { labels: ["docs", "state::todo"] });
	const three = create(root, "demo", "Ship it", { labels: ["bug", "state::done"] });
	claimItem(root, "demo", one.number, { actor: "agent:alice" });
	claimItem(root, "demo", two.number, { actor: "agent:bob" });
	archiveItem(root, "demo", two.number, { actor: ACTOR });

	// archived items are hidden by default
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo" })), [
		`demo#${one.number}`,
		`demo#${three.number}`,
	]);
	assert.deepEqual(
		shownNumbers(boardView({ dir: root, project: "demo", filter: { includeArchived: true } })),
		[`demo#${one.number}`, `demo#${two.number}`, `demo#${three.number}`],
	);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { assignee: "agent:alice" } })), [
		`demo#${one.number}`,
	]);
	assert.deepEqual(
		shownNumbers(
			boardView({ dir: root, project: "demo", filter: { assignee: "agent:bob", includeArchived: true } }),
		),
		[`demo#${two.number}`],
	);
	// label filter: the full label
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "bug" } })), [
		`demo#${one.number}`,
		`demo#${three.number}`,
	]);
	// label filter: a scoped label full name and its short name
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "state::doing" } })), [
		`demo#${one.number}`,
	]);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "doing" } })), [
		`demo#${one.number}`,
	]);
	// no state aliases and no status filter any more
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "planning" } })), []);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "state::done" } })), [
		`demo#${three.number}`,
	]);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "done" } })), [
		`demo#${three.number}`,
	]);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "blocked" } })), []);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { q: "LOGIN" } })), [
		`demo#${one.number}`,
	]);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { q: "expires" } })), [
		`demo#${one.number}`,
	]);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "demo", filter: { q: "nothing here" } })), []);
	// combined filters intersect
	assert.deepEqual(
		shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "bug", q: "bug" } })),
		[`demo#${one.number}`],
	);
	assert.deepEqual(
		shownNumbers(boardView({ dir: root, project: "demo", filter: { label: "bug", q: "docs" } })),
		[],
	);
});

test("boardView renders a custom board's lists and drops items that match no visible list", () => {
	const root = makeRoot();
	createProject(
		{
			id: "custom",
			name: "Custom",
			board: {
				lists: ["state::doing", "state::done", "priority::high", "yauth"],
				showOpenList: false,
				showClosedList: false,
			},
		},
		root,
	);
	const doing = create(root, "custom", "doing item", { labels: ["state::doing"] });
	const high = create(root, "custom", "high priority", { labels: ["state::done", "priority::high", "yauth"] });
	const todo = create(root, "custom", "todo item");

	const view = boardView({ dir: root, project: "custom" });
	assert.deepEqual(columnIds(view.columns), ["state-doing", "state-done", "priority-high", "yauth"]);
	const byId = new Map(view.columns.map((column) => [column.id, column]));
	assert.deepEqual(itemNumbers(byId.get("state-doing")), [doing.number]);
	assert.deepEqual(itemNumbers(byId.get("state-done")), [high.number]);
	assert.deepEqual(itemNumbers(byId.get("priority-high")), [high.number], "a non-state label list");
	assert.deepEqual(itemNumbers(byId.get("yauth")), [high.number], "an unscoped label list is just a list");
	assert.equal(byId.get("priority-high")?.kind, "label");
	assert.equal(byId.get("priority-high")?.label, "priority::high");
	assert.equal(byId.get("priority-high")?.name, "High");
	assert.equal(byId.get("priority-high")?.canonical, "high");
	assert.equal(byId.get("priority-high")?.done, false);
	assert.equal(byId.get("yauth")?.label, "yauth");
	assert.equal(byId.get("yauth")?.done, false, "no label list is a done column");
	// the item may show in several label lists at once, exactly like GitLab
	assert.deepEqual(
		view.columns.filter((column) => column.items.some((item) => item.number === high.number)).map((c) => c.id),
		["state-done", "priority-high", "yauth"],
	);
	// the todo item matches no visible list (Open is off) — it is simply not rendered
	assert.equal(shownNumbers(view).includes(`custom#${todo.number}`), false);
});

test("an unregistered board derives plain label lists from its columns and ignores a legacy `status` field", () => {
	const root = makeRoot();
	const paths = boardPaths(root, "legacy");
	mkdirSync(paths.itemsDir, { recursive: true });
	// hand-written legacy files: only `status` (the v3 migration backfills a label
	// — the read path never derives one from a status)
	writeFileSync(
		join(paths.itemsDir, "1.json"),
		JSON.stringify({ title: "legacy todo", status: "todo", labels: ["state::todo"], order: 1048576 }),
	);
	writeFileSync(
		join(paths.itemsDir, "2.json"),
		JSON.stringify({ title: "legacy status only", status: "planning", order: 2097152 }),
	);
	writeFileSync(
		join(paths.itemsDir, "3.json"),
		JSON.stringify({ title: "legacy weird", status: "nowhere", order: 3145728 }),
	);
	writeFileSync(
		join(paths.itemsDir, "4.json"),
		JSON.stringify({ title: "labelled", labels: ["planning", "yauth"], order: 4194304 }),
	);

	const view = boardView({ dir: root, project: "legacy" });
	assert.deepEqual(columnIds(view.columns), ["open", "doing", "todo", "planning", "idea", "done"]);
	const byId = new Map(view.columns.map((column) => [column.id, column]));
	// every item is in the Open list
	assert.deepEqual(itemNumbers(byId.get("open")), [1, 2, 3, 4]);
	// a label list holds exactly the items carrying its label: `state::todo` is an
	// ordinary label, so it matches no `todo` list and gets no list of its own
	assert.deepEqual(itemNumbers(byId.get("todo")), []);
	assert.deepEqual(itemNumbers(byId.get("planning")), [4]);
	// a leftover `status` neither files the item nor is aliased into a label
	assert.deepEqual(itemNumbers(byId.get("idea")), []);
	assert.deepEqual(itemNumbers(byId.get("doing")), []);
	// filters are label-only too: `planning` selects only the item that carries it
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "legacy", filter: { label: "planning" } })), [
		"legacy#4",
	]);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "legacy", filter: { label: "state::todo" } })), [
		"legacy#1",
	]);
	// the parsed item carries no `status` field at all
	assert.equal("status" in (byId.get("open")?.items[0] ?? {}), false);
});

test("boardView reads a hand-written uppercase state label as its list (case-insensitive)", () => {
	const root = makeRoot();
	createProject({ id: "caps", name: "Caps", board: { lists: STATE_LISTS } }, root);
	const paths = boardPaths(root, "caps");
	mkdirSync(paths.itemsDir, { recursive: true });
	writeFileSync(
		join(paths.itemsDir, "1.json"),
		JSON.stringify({ title: "upper done", labels: ["state::Done"], order: 1048576 }),
	);
	const view = boardView({ dir: root, project: "caps" });
	const byId = new Map(view.columns.map((column) => [column.id, column]));
	assert.deepEqual(itemNumbers(byId.get("state-done")), [1], "state::Done files under the done list");
	assert.equal(byId.get("state-done")?.done, false, "a label list is never a done column");
	assert.deepEqual(itemNumbers(byId.get("open")), [1]);
	// the label filter matches case-insensitively
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "caps", filter: { label: "state::done" } })), [
		"caps#1",
	]);
	assert.deepEqual(shownNumbers(boardView({ dir: root, project: "caps", filter: { label: "done" } })), [
		"caps#1",
	]);
	// the read path canonicalises scoped labels (`normalizeItem`), exactly like a
	// write does: a hand-written `state::Done` reads back as `state::done`
	assert.deepEqual(byId.get("state-done")?.items[0]?.labels, ["state::done"]);
	assert.equal(boardStats({ dir: root, project: "caps" }).byColumn["state-done"], 1);
});

test("boardView reports broken item files but still renders the rest", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	const good = create(root, "demo", "good", { labels: ["state::todo"] });
	writeFileSync(join(boardPaths(root, "demo").itemsDir, "9.json"), "{oops");
	const view = boardView({ dir: root, project: "demo" });
	assert.equal(view.broken.length, 1);
	assert.equal(view.broken[0].number, 9);
	assert.deepEqual(itemNumbers(view.columns.find((column) => column.id === "state-todo")), [good.number]);
});

test("global overview renders the GLOBAL board config's lists, bucketing every project by label", () => {
	const root = makeRoot();
	createProject({ id: "alpha", name: "Alpha", board: { lists: STATE_LISTS } }, root);
	createProject(
		{
			id: "beta",
			name: "Beta",
			board: { lists: ["state::todo", "state::done", "priority::high", "state::blocked"] },
		},
		root,
	);

	const alphaTodo = create(root, "alpha", "alpha todo", { labels: ["state::todo"] });
	const alphaDoing = create(root, "alpha", "alpha doing", { labels: ["state::doing"] });
	const betaTodo = create(root, "beta", "beta todo", { labels: ["state::todo"] });
	const betaDone = create(root, "beta", "beta done", { labels: ["state::done"] });
	const betaHigh = create(root, "beta", "beta high", { labels: ["state::todo", "priority::high"] });

	// the overview has its OWN board: a global label list is just a label and
	// groups the items of every project that carry it, no project has to declare it
	const patched = updateGlobalBoard(root, { lists: ["state::todo", "priority::high", "state::blocked"] });
	assert.equal(patched.ok, true);

	const view = boardView({ dir: root, all: true });
	assert.equal(view.all, true);
	assert.deepEqual(view.listOptions, { showOpenList: true, showClosedList: false });
	// [Open] + the global config's lists in their order — never the union of the
	// projects' boards (`state::doing`, `state::done`, `state::idea` are dropped)
	assert.deepEqual(columnIds(view.columns), ["open", "state-todo", "priority-high", "state-blocked"]);
	const byId = new Map(view.columns.map((column) => [column.id, column]));
	assert.deepEqual(
		byId.get("open")?.items.map((item) => item.id),
		[
			`alpha#${alphaTodo.number}`,
			`beta#${betaTodo.number}`,
			`alpha#${alphaDoing.number}`,
			`beta#${betaDone.number}`,
			`beta#${betaHigh.number}`,
		],
		"the Open column merges every board; equal orders break by project then number",
	);
	assert.deepEqual(
		byId.get("state-todo")?.items.map((item) => item.id),
		[`alpha#${alphaTodo.number}`, `beta#${betaTodo.number}`, `beta#${betaHigh.number}`],
		"a global list merges boards, ordered by project registration",
	);
	assert.equal(byId.get("state-todo")?.label, "state::todo");
	assert.deepEqual(byId.get("priority-high")?.items.map((item) => item.id), [`beta#${betaHigh.number}`]);
	assert.equal(byId.get("priority-high")?.label, "priority::high");
	assert.equal(byId.get("priority-high")?.done, false, "a label column is never a done column");
	// an EMPTY global column is kept: adding a list shows it before it holds a card
	assert.deepEqual(byId.get("state-blocked")?.items, []);
	assert.equal(byId.has("state-doing"), false, "a list the global board does not declare is not invented");
	assert.equal(byId.has("state-done"), false);
	assert.equal(byId.has("closed"), false, "the Closed column only exists when the global board shows it");
	assert.deepEqual(view.broken, []);

	// an archived item disappears from the overview while Closed is hidden
	archiveItem(root, "alpha", alphaDoing.number, { actor: ACTOR });
	const afterArchive = boardView({ dir: root, all: true });
	assert.equal(afterArchive.columns.some((column) => column.kind === "closed"), false);
	assert.equal(
		afterArchive.columns
			.flatMap((column) => column.items.map((item) => item.id))
			.includes(`alpha#${alphaDoing.number}`),
		false,
	);
	// and filters apply per board, keeping every column of the global board
	assert.deepEqual(
		boardView({ dir: root, all: true, filter: { label: "state::done" } }).columns.map((column) => [
			column.id,
			column.items.map((item) => item.id),
		]),
		[
			["open", [`beta#${betaDone.number}`]],
			["state-todo", []],
			["priority-high", []],
			["state-blocked", []],
		],
	);
});

test("the global overview reports hidden closed counts and shows the Closed column on request", () => {
	const root = makeRoot();
	createProject({ id: "alpha", name: "Alpha", board: { lists: STATE_LISTS } }, root);
	createProject({ id: "beta", name: "Beta", board: { lists: ["state::todo", "state::done"] } }, root);
	const alphaOpen = create(root, "alpha", "alpha open", { labels: ["state::todo"] });
	const alphaClosed = create(root, "alpha", "alpha closed", { labels: ["state::todo"] });
	const betaClosed = create(root, "beta", "beta closed", { labels: ["state::done"] });
	archiveItem(root, "alpha", alphaClosed.number, { actor: ACTOR });
	archiveItem(root, "beta", betaClosed.number, { actor: ACTOR });

	const patched = updateGlobalBoard(root, { lists: ["state::todo", "state::done"] });
	assert.equal(patched.ok, true);
	const view = boardView({ dir: root, all: true });
	const todo = view.columns.find((column) => column.id === "state-todo");
	assert.deepEqual(todo?.items.map((item) => item.number), [alphaOpen.number]);
	assert.equal(todo?.closed, 1, "alpha's hidden todo item is counted on the todo column");
	assert.equal(view.columns.some((column) => column.id === "closed"), false);
	// the label column of a hidden item is kept (empty) and counts it as `+N closed`
	const done = view.columns.find((column) => column.id === "state-done");
	assert.deepEqual(done?.items, []);
	assert.equal(done?.closed, 1, "beta's hidden done item is counted on its column");
	assert.equal(view.closedCount, 2, "both archived items are reported, whether or not a column shows them");

	const withClosed = boardView({ dir: root, all: true, showClosedList: true });
	assert.deepEqual(withClosed.listOptions, { showOpenList: true, showClosedList: true });
	const closed = withClosed.columns.find((column) => column.id === "closed");
	assert.equal(closed?.kind, "closed");
	assert.deepEqual(
		closed?.items.map((item) => item.id),
		[`beta#${betaClosed.number}`, `alpha#${alphaClosed.number}`],
		"the Closed column holds every archived item, ordered by order then project then number",
	);
	assert.equal(
		"closed" in (withClosed.columns.find((column) => column.id === "state-done") ?? {}),
		false,
		"no hidden count while the Closed column is rendered",
	);

	const withArchived = boardView({ dir: root, all: true, filter: { includeArchived: true } });
	const doneWithArchived = withArchived.columns.find((column) => column.id === "state-done");
	assert.deepEqual(doneWithArchived?.items.map((item) => item.number), [betaClosed.number]);
	assert.equal("closed" in (doneWithArchived ?? {}), false);
});

test("global overview: the Closed column follows the GLOBAL board config, not the projects' boards", () => {
	const root = makeRoot();
	createProject({ id: "alpha", name: "Alpha", board: { lists: STATE_LISTS } }, root);
	// beta's own board shows its Closed list; the overview's does not (yet)
	createProject(
		{ id: "beta", name: "Beta", board: { lists: ["state::todo", "state::done"], showClosedList: true } },
		root,
	);
	const patched = updateGlobalBoard(root, { lists: ["state::todo"] });
	assert.equal(patched.ok, true);
	const alphaOpen = create(root, "alpha", "alpha open", { labels: ["state::todo"] });
	const alphaClosed = create(root, "alpha", "alpha closed", { labels: ["state::todo"] });
	const betaOpen = create(root, "beta", "beta open", { labels: ["state::todo"] });
	archiveItem(root, "alpha", alphaClosed.number, { actor: ACTOR });

	const view = boardView({ dir: root, all: true });
	// a project board showing its Closed list does not leak into the overview
	assert.deepEqual(view.listOptions, { showOpenList: true, showClosedList: false });
	assert.deepEqual(columnIds(view.columns), ["open", "state-todo"]);
	assert.equal(view.columns.some((column) => column.kind === "closed"), false);
	assert.equal(
		view.columns.find((column) => column.id === "state-todo")?.closed,
		1,
		"the archived item is counted as +N closed on its label column",
	);
	assert.equal(view.closedCount, 1);
	// the archived item is out of Open and out of its label column, as everywhere else
	assert.deepEqual(
		view.columns.find((column) => column.id === "open")?.items.map((item) => item.id),
		[`alpha#${alphaOpen.number}`, `beta#${betaOpen.number}`],
	);
	assert.deepEqual(
		view.columns.find((column) => column.id === "state-todo")?.items.map((item) => item.id),
		[`alpha#${alphaOpen.number}`, `beta#${betaOpen.number}`],
	);

	// turning the GLOBAL Closed list on pulls every project's archived items in
	assert.equal(updateGlobalBoard(root, { showClosedList: true }).ok, true);
	const withClosed = boardView({ dir: root, all: true });
	assert.deepEqual(withClosed.listOptions, { showOpenList: true, showClosedList: true });
	assert.deepEqual(columnIds(withClosed.columns), ["open", "state-todo", "closed"]);
	const closed = withClosed.columns.find((column) => column.id === "closed");
	assert.equal(closed?.kind, "closed");
	assert.deepEqual(
		closed?.items.map((item) => item.id),
		[`alpha#${alphaClosed.number}`],
		"alpha's archived item is NOT lost: it lands in the overview's Closed column",
	);
	assert.equal(closed?.closed, undefined, "no hidden count while the Closed column is rendered");
	assert.deepEqual(
		withClosed.columns.find((column) => column.id === "open")?.items.map((item) => item.id),
		[`alpha#${alphaOpen.number}`, `beta#${betaOpen.number}`],
	);

	// the global config never touches a project's own board
	const alphaBoard = boardView({ dir: root, project: "alpha" });
	assert.deepEqual(alphaBoard.listOptions, { showOpenList: true, showClosedList: false });
	assert.equal(alphaBoard.columns.some((column) => column.kind === "closed"), false);
	assert.equal(alphaBoard.columns.find((column) => column.id === "state-todo")?.closed, 1);
	const betaBoard = boardView({ dir: root, project: "beta" });
	assert.deepEqual(betaBoard.listOptions, { showOpenList: true, showClosedList: true });
	assert.equal(betaBoard.columns.some((column) => column.kind === "closed"), true);
});

test("global overview defaults to an empty board (Open only) and takes its List Options from the global config", () => {
	const root = makeRoot();
	createProject({ id: "alpha", name: "Alpha", board: { lists: STATE_LISTS } }, root);
	createProject({ id: "beta", name: "Beta", board: { lists: ["state::todo", "state::done"] } }, root);
	const alphaTodo = create(root, "alpha", "alpha todo", { labels: ["state::todo"] });
	const betaTodo = create(root, "beta", "beta todo", { labels: ["state::todo"] });
	const bare = create(root, "alpha", "bare");

	// no `globalBoard` on disk: the overview renders the empty default board, so
	// the projects' label lists are NOT inherited any more
	const view = boardView({ dir: root, all: true });
	assert.deepEqual(view.listOptions, { showOpenList: true, showClosedList: false });
	assert.deepEqual(columnIds(view.columns), ["open"]);
	assert.deepEqual(view.columns[0].items.map((item) => item.number), [alphaTodo.number, betaTodo.number, bare.number]);
	assert.deepEqual(readGlobalBoard(root), { lists: [], showOpenList: true, showClosedList: false });

	// adding a global list is what puts a label column on the overview
	assert.equal(updateGlobalBoard(root, { lists: ["state::todo"] }).ok, true);
	const withList = boardView({ dir: root, all: true });
	assert.deepEqual(columnIds(withList.columns), ["open", "state-todo"]);
	assert.deepEqual(
		withList.columns.find((column) => column.id === "state-todo")?.items.map((item) => item.id),
		[`alpha#${alphaTodo.number}`, `beta#${betaTodo.number}`],
		"the label matches in every project, whether or not that project declares the list",
	);

	// the List Options come from the global config, and the per-render override wins
	assert.equal(updateGlobalBoard(root, { showOpenList: false, showClosedList: true }).ok, true);
	const patchedView = boardView({ dir: root, all: true });
	assert.deepEqual(patchedView.listOptions, { showOpenList: false, showClosedList: true });
	assert.deepEqual(columnIds(patchedView.columns), ["state-todo", "closed"]);
	const override = boardView({ dir: root, all: true, showOpenList: true, showClosedList: false });
	assert.deepEqual(override.listOptions, { showOpenList: true, showClosedList: false });
	assert.deepEqual(columnIds(override.columns), ["open", "state-todo"]);
	// the override is for that render only: the stored config is unchanged
	assert.equal(readGlobalBoard(root).showOpenList, false);
	assert.equal(readGlobalBoard(root).showClosedList, true);
	// and an injected config is used instead of the store (test/embedding hook)
	const injected = boardView({
		dir: root,
		all: true,
		globalBoard: { lists: [], showOpenList: true, showClosedList: false },
	});
	assert.deepEqual(columnIds(injected.columns), ["open"]);
});

test("itemView carries children, link summaries, comments and the events tail", () => {
	const root = makeRoot();
	const parent = create(root, "demo", "parent");
	const childA = create(root, "demo", "child a");
	const childB = create(root, "demo", "child b");
	const target = create(root, "demo", "target", { labels: ["state::done"] });
	assert.equal(setParent(root, "demo", childA.number, parent.number, { actor: ACTOR }).ok, true);
	assert.equal(setParent(root, "demo", childB.number, parent.number, { actor: ACTOR }).ok, true);
	assert.equal(linkItems(root, "demo", parent.number, { type: "blocks", item: target.number }, { actor: ACTOR }).ok, true);
	assert.equal(addComment(root, "demo", parent.number, "first", { actor: ACTOR }).ok, true);
	assert.equal(addComment(root, "demo", parent.number, "second", { actor: "agent:other" }).ok, true);
	assert.equal(updateItem(root, "demo", parent.number, { title: "parent renamed" }, { actor: ACTOR }).ok, true);

	const view = itemView("demo", parent.number, { dir: root });
	assert.ok(view);
	assert.equal(view.item.id, `demo#${parent.number}`);
	assert.deepEqual(view.children, [childA.number, childB.number]);
	assert.deepEqual(view.item.children, view.children);
	assert.deepEqual(view.item.links, [
		{
			type: "blocks",
			item: target.number,
			key: `demo#${target.number}`,
			title: "target",
		},
	]);
	assert.deepEqual(
		view.comments.map((comment) => comment.body),
		["first", "second"],
	);
	assert.deepEqual(
		view.comments.map((comment) => comment.actor.id),
		[ACTOR, "agent:other"],
	);
	assert.equal(view.events.at(-1)?.op, "update");
	assert.equal(view.events.every((event) => event.item === parent.number), true);

	const total = listEvents(root, "demo").filter((event) => event.item === parent.number).length;
	const tail = itemView("demo", parent.number, { dir: root, events: 2 });
	assert.equal(tail?.events.length, 2);
	assert.deepEqual(tail?.events, view.events.slice(-2));
	assert.ok(total >= 4);

	const limitedComments = itemView("demo", parent.number, { dir: root, comments: 1 });
	assert.deepEqual(
		limitedComments?.comments.map((comment) => comment.body),
		["second"],
	);

	// a missing item is null, not an exception
	assert.equal(itemView("demo", 999, { dir: root }), null);
	assert.equal(itemView("demo", 0, { dir: root }), null);

	// a link summary carries `archived` (so a consumer can count closed children
	// without a second read); an open target has no `archived` key at all
	archiveItem(root, "demo", target.number, { actor: ACTOR });
	const closedLink = itemView("demo", parent.number, { dir: root })?.item.links[0];
	assert.equal(closedLink?.archived, true, "a closed target is reported as archived");
	assert.equal(closedLink?.title, "target", "its title is still carried");
	assert.equal("archived" in (view.item.links[0] ?? {}), false, "an open target omits the flag");
});

test("boardStats counts items per board list and reports archives and broken files", () => {
	const root = makeRoot();
	createProject(
		{
			id: "one",
			name: "One",
			board: { lists: ["state::doing", "state::done"] },
		},
		root,
	);
	createProject({ id: "two", name: "Two" }, root);
	create(root, "one", "a", { labels: ["state::doing"] });
	create(root, "one", "b", { labels: ["state::done"] });
	create(root, "two", "d");
	const archived = create(root, "two", "e");
	archiveItem(root, "two", archived.number, { actor: ACTOR });
	// an item without any label counts in Open only (it matches no label list)
	const legacyPaths = boardPaths(root, "two");
	writeFileSync(
		join(legacyPaths.itemsDir, "9.json"),
		JSON.stringify({ title: "legacy without state", status: "", order: 1048576 }),
	);
	writeFileSync(join(boardPaths(root, "one").itemsDir, "77.json"), "not json");

	const all = boardStats({ dir: root });
	assert.equal(all.projects, 2);
	assert.equal(all.items, 5, "readable items only; the broken file is reported separately");
	assert.equal(all.archived, 1);
	assert.equal(all.broken, 1);
	// an item counts in every list it matches (Open + its label lists), so the
	// buckets can sum to more than `items`
	assert.deepEqual(all.byColumn, {
		open: 4,
		closed: 1,
		"state-doing": 1,
		"state-done": 1,
	});
	assert.deepEqual(all.byProject.one, {
		items: 2,
		archived: 0,
		broken: 1,
		byColumn: { open: 2, "state-doing": 1, "state-done": 1 },
	});
	assert.deepEqual(all.byProject.two, {
		items: 3,
		archived: 1,
		broken: 0,
		// the default board has no label lists at all: only Open and Closed count
		byColumn: { open: 2, closed: 1 },
	});

	const single = boardStats({ dir: root, project: "one" });
	assert.equal(single.projects, 1);
	assert.deepEqual(Object.keys(single.byProject), ["one"]);
	// an unregistered board still reports its items through the stub project
	const ghost = boardStats({ dir: root, project: "ghost" });
	assert.equal(ghost.projects, 1);
	assert.equal(ghost.items, 0);
});

test("any label column reopens a closed card: the surface sends the full labels plus archived false", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: ["state::todo", "yauth"] } }, root);
	const item = create(root, "demo", "card", { labels: ["state::todo"] });
	assert.equal(updateItem(root, "demo", item.number, { archived: true }, { actor: ACTOR }).ok, true);
	const closedView = boardView({ dir: root, project: "demo", showClosedList: true });
	assert.deepEqual(itemNumbers(closedView.columns.find((column) => column.id === "open")), []);
	assert.deepEqual(itemNumbers(closedView.columns.find((column) => column.id === "state-todo")), []);
	assert.deepEqual(itemNumbers(closedView.columns.find((column) => column.id === "closed")), [item.number]);

	// dropped out of Closed onto the `yauth` label column: add `yauth`, drop
	// `state::todo` (the source column's label) and reopen — one write
	const moved = updateItem(
		root,
		"demo",
		item.number,
		{ labels: ["yauth"], archived: false },
		{ actor: ACTOR },
	);
	assert.equal(moved.ok, true);
	const openView = boardView({ dir: root, project: "demo" });
	const byId = new Map(openView.columns.map((column) => [column.id, column]));
	assert.deepEqual(itemNumbers(byId.get("open")), [item.number], "reopened: back in the Open list");
	assert.deepEqual(itemNumbers(byId.get("yauth")), [item.number], "and in the target label column");
	assert.deepEqual(itemNumbers(byId.get("state-todo")), [], "the source column's label is gone");
	assert.equal(openView.columns.find((column) => column.id === "closed"), undefined);
	assert.equal(boardStats({ dir: root, project: "demo" }).archived, 0);
});

test("boardView shows an item in the Open list and its label list, and a label patch updates both", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	const item = create(root, "demo", "mover", { labels: ["state::todo"] });
	const before = boardView({ dir: root, project: "demo" });
	assert.deepEqual(itemNumbers(before.columns.find((column) => column.id === "state-todo")), [item.number]);
	assert.equal(itemNumbers(before.columns.find((column) => column.id === "state-doing")).length, 0);

	const moved = updateItem(root, "demo", item.number, { labels: ["state::doing"] }, { actor: ACTOR });
	assert.equal(moved.ok, true);
	const after = boardView({ dir: root, project: "demo" });
	assert.deepEqual(itemNumbers(after.columns.find((column) => column.id === "state-todo")), []);
	assert.deepEqual(itemNumbers(after.columns.find((column) => column.id === "state-doing")), [item.number]);
	assert.deepEqual(itemNumbers(after.columns.find((column) => column.id === "open")), [item.number]);

	// closing moves it out of the label list and the Open list into closed-count / Closed list
	const closed = updateItem(root, "demo", item.number, { archived: true }, { actor: ACTOR });
	assert.equal(closed.ok, true);
	const closedView = boardView({ dir: root, project: "demo" });
	assert.deepEqual(itemNumbers(closedView.columns.find((column) => column.id === "open")), []);
	assert.deepEqual(itemNumbers(closedView.columns.find((column) => column.id === "state-doing")), []);
	const withClosed = boardView({ dir: root, project: "demo", showClosedList: true });
	assert.deepEqual(itemNumbers(withClosed.columns.find((column) => column.id === "closed")), [item.number]);
});

test("a project with the default board renders Open (and Closed on request) and nothing else", () => {
	const root = makeRoot();
	// no `board`, no `columns`: the GitLab default — a new project has Open/Closed
	const created = createProject({ id: "fresh", name: "Fresh", labels: ["yauth"] }, root);
	assert.equal(created.ok, true, JSON.stringify(created));
	const item = create(root, "fresh", "card", { labels: ["yauth"] });
	const archived = create(root, "fresh", "closed card", { labels: ["yauth"] });
	archiveItem(root, "fresh", archived.number, { actor: ACTOR });

	const view = boardView({ dir: root, project: "fresh" });
	assert.deepEqual(columnIds(view.columns), ["open"], "no label list is seeded onto a fresh board");
	assert.deepEqual(itemNumbers(view.columns[0]), [item.number]);
	assert.deepEqual(view.listOptions, { showOpenList: true, showClosedList: false });
	// no label column can carry a `+N closed` chip: closedCount is the board's only
	// way to report the archived item so the UI can point at the Closed list
	assert.equal(view.closedCount, 1, "the archived item is counted without any label column");

	const withClosed = boardView({ dir: root, project: "fresh", showClosedList: true });
	assert.deepEqual(columnIds(withClosed.columns), ["open", "closed"]);
	assert.equal(withClosed.closedCount, 1, "closedCount is independent of the Closed list being rendered");

	// the label is still there — it simply has no list until the user adds one
	assert.deepEqual(itemView("fresh", item.number, { dir: root })?.item.labels, ["yauth"]);
});

test("boardView.closedCount counts the archived items matching the filters, independent of the label columns", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo", board: { lists: STATE_LISTS } }, root);
	const open = create(root, "demo", "open one", { labels: ["ui", "state::todo"] });
	const closedA = create(root, "demo", "closed one", { labels: ["ui", "state::todo"] });
	const closedB = create(root, "demo", "closed two", { labels: ["docs", "state::todo"] });
	claimItem(root, "demo", closedA.number, { actor: "agent:alice" });
	archiveItem(root, "demo", closedA.number, { actor: ACTOR });
	archiveItem(root, "demo", closedB.number, { actor: ACTOR });

	// both archived items are counted whether or not the Closed list / label lists render
	const view = boardView({ dir: root, project: "demo" });
	assert.equal(view.closedCount, 2);
	const withClosed = boardView({ dir: root, project: "demo", showClosedList: true });
	assert.equal(withClosed.closedCount, 2, "still 2 when the Closed list is shown");
	assert.equal(boardView({ dir: root, project: "demo", filter: { includeArchived: true } }).closedCount, 2);

	// every other filter applies (labelled, assigned, text), just like the per-list counts
	assert.equal(boardView({ dir: root, project: "demo", filter: { label: "ui" } }).closedCount, 1);
	assert.equal(boardView({ dir: root, project: "demo", filter: { label: "state::todo" } }).closedCount, 2);
	assert.equal(boardView({ dir: root, project: "demo", filter: { assignee: "agent:alice" } }).closedCount, 1);
	assert.equal(boardView({ dir: root, project: "demo", filter: { q: "closed two" } }).closedCount, 1);
	assert.equal(boardView({ dir: root, project: "demo", filter: { q: "nothing" } }).closedCount, 0);
	assert.equal(open.number > 0, true, "the open item never counts as closed");

	// the global overview sums every project's archived matches
	createProject({ id: "other", name: "Other", board: { lists: ["ui"] } }, root);
	const closedC = create(root, "other", "other closed", { labels: ["ui"] });
	archiveItem(root, "other", closedC.number, { actor: ACTOR });
	assert.equal(boardView({ dir: root, all: true }).closedCount, 3);
	assert.equal(boardView({ dir: root, all: true, filter: { label: "ui" } }).closedCount, 2);
	assert.equal(boardView({ dir: root, all: true, filter: { q: "nothing" } }).closedCount, 0);

	// the empty shell (no project, no `all`) reports 0
	const empty = makeRoot();
	assert.equal(boardView({ dir: empty }).closedCount, 0);
});
