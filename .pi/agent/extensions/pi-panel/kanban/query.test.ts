import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { boardPaths } from "./io.ts";
import { createProject } from "./projects.ts";
import {
	addComment,
	archiveItem,
	claimItem,
	createItem,
	linkItems,
	listEvents,
	moveItem,
	setParent,
	updateItem,
} from "./store.ts";
import { boardStats, boardView, itemView } from "./query.ts";
import type { KanbanItem } from "./model.ts";

const tempDirs: string[] = [];
const ACTOR = "agent:tester";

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

test("boardView groups by the board's columns and sorts each column by order", () => {
	const root = makeRoot();
	const a = create(root, "demo", "first");
	const b = create(root, "demo", "second");
	const doing = create(root, "demo", "in progress", { status: "doing" });
	// squeeze b in front of a
	const moved = moveItem(root, "demo", b.number, "todo", { actor: ACTOR, order: 1000 });
	assert.equal(moved.ok, true);

	const view = boardView({ dir: root, project: "demo" });
	assert.equal(view.all, false);
	assert.equal(view.project, "demo");
	assert.deepEqual(columnIds(view.columns), ["doing", "todo", "planning", "idea", "done"]);
	assert.deepEqual(itemNumbers(view.columns.find((column) => column.id === "todo")), [b.number, a.number]);
	assert.deepEqual(itemNumbers(view.columns.find((column) => column.id === "doing")), [doing.number]);
	assert.deepEqual(itemNumbers(view.columns.find((column) => column.id === "done")), []);
	assert.deepEqual(view.broken, []);
	// items carry the external id and derived children/links summaries
	const viewItem = view.columns[1].items[0];
	assert.equal(viewItem.id, `demo#${b.number}`);
	assert.deepEqual(viewItem.children, []);
	assert.deepEqual(viewItem.links, []);

	// no project and no `all`: an empty shell, never a throw
	assert.deepEqual(boardView({ dir: root }).columns, []);
});

test("boardView puts items whose status names no column in a trailing unknown bucket", () => {
	const root = makeRoot();
	const known = create(root, "demo", "known");
	const unknownA = create(root, "demo", "blocked one", { status: "blocked" });
	const unknownB = create(root, "demo", "blocked two", { status: "waiting" });

	const view = boardView({ dir: root, project: "demo" });
	assert.deepEqual(columnIds(view.columns), ["doing", "todo", "planning", "idea", "done", "unknown"]);
	const bucket = view.columns.at(-1);
	assert.equal(bucket?.id, "unknown");
	assert.equal(bucket?.done, false);
	assert.deepEqual(itemNumbers(bucket as { items: Array<{ number: number }> }), [
		unknownA.number,
		unknownB.number,
	]);
	// the original status survives; nothing is dropped or rewritten
	assert.equal(bucket?.items[0].status, "blocked");
	assert.equal(bucket?.items[1].status, "waiting");
	assert.deepEqual(itemNumbers(view.columns.find((column) => column.id === "todo")), [known.number]);

	// with every status declared the bucket does not appear at all
	moveItem(root, "demo", unknownA.number, "todo", { actor: ACTOR });
	moveItem(root, "demo", unknownB.number, "todo", { actor: ACTOR });
	assert.deepEqual(columnIds(boardView({ dir: root, project: "demo" }).columns), [
		"doing",
		"todo",
		"planning",
		"idea",
		"done",
	]);
});

test("boardView reports broken item files but still renders the rest", () => {
	const root = makeRoot();
	const good = create(root, "demo", "good");
	writeFileSync(join(boardPaths(root, "demo").itemsDir, "9.json"), "{oops");
	const view = boardView({ dir: root, project: "demo" });
	assert.equal(view.broken.length, 1);
	assert.equal(view.broken[0].number, 9);
	assert.deepEqual(itemNumbers(view.columns.find((column) => column.id === "todo")), [good.number]);
});

test("boardView filters by assignee, label, status (raw or canonical), text and archive state", () => {
	const root = makeRoot();
	createProject(
		{
			id: "demo",
			name: "Demo",
			columns: [
				{ id: "doing", name: "Doing", canonical: "doing", done: false },
				{ id: "shipping", name: "Shipping", canonical: "done", done: true },
			],
		},
		root,
	);
	const one = create(root, "demo", "Fix login bug", {
		description: "session expires too early",
		labels: ["bug"],
		status: "doing",
	});
	const two = create(root, "demo", "Write docs", { labels: ["docs"] });
	const three = create(root, "demo", "Ship it", { labels: ["bug"], status: "shipping" });
	claimItem(root, "demo", one.number, { actor: "agent:alice" });
	claimItem(root, "demo", two.number, { actor: "agent:bob" });
	archiveItem(root, "demo", two.number, { actor: ACTOR });

	const numbers = (view: ReturnType<typeof boardView>): number[] =>
		view.columns.flatMap((column) => column.items.map((item) => item.number)).sort((a, b) => a - b);

	// archived items are hidden by default
	assert.deepEqual(numbers(boardView({ dir: root, project: "demo" })), [one.number, three.number]);
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { includeArchived: true } })),
		[one.number, two.number, three.number],
	);
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { assignee: "agent:alice" } })),
		[one.number],
	);
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { assignee: "agent:bob", includeArchived: true } })),
		[two.number],
	);
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { label: "bug" } })),
		[one.number, three.number],
	);
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { status: "shipping" } })),
		[three.number],
	);
	// the canonical column id finds the project-specific column too
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { status: "done" } })),
		[three.number],
	);
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { status: "doing" } })),
		[one.number],
	);
	assert.deepEqual(numbers(boardView({ dir: root, project: "demo", filter: { q: "LOGIN" } })), [one.number]);
	assert.deepEqual(numbers(boardView({ dir: root, project: "demo", filter: { q: "expires" } })), [one.number]);
	assert.deepEqual(numbers(boardView({ dir: root, project: "demo", filter: { q: "nothing here" } })), []);
	// combined filters intersect
	assert.deepEqual(
		numbers(boardView({ dir: root, project: "demo", filter: { label: "bug", status: "doing", q: "bug" } })),
		[one.number],
	);
});

test("global overview groups by canonical column, appends project columns, and orders ties", () => {
	const root = makeRoot();
	createProject({ id: "alpha", name: "Alpha", columns: undefined }, root);
	createProject(
		{
			id: "beta",
			name: "Beta",
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipping", name: "Shipping", canonical: "done", done: true },
				{ id: "blocked", name: "Blocked", canonical: "blocked", done: false },
			],
		},
		root,
	);

	const alphaTodo = create(root, "alpha", "alpha todo"); // order 1×STEP
	const alphaDoing = create(root, "alpha", "alpha doing", { status: "doing" });
	const betaBacklog = create(root, "beta", "beta backlog");
	const betaShip = create(root, "beta", "beta shipped", { status: "shipping" });
	const betaBlocked = create(root, "beta", "beta blocked", { status: "blocked" });
	const betaUnknown = create(root, "beta", "beta weird", { status: "nowhere" });

	const view = boardView({ dir: root, all: true });
	assert.equal(view.all, true);
	// canonical columns first (in board order), then the project-specific one, then unknown
	assert.deepEqual(columnIds(view.columns), ["doing", "todo", "done", "blocked", "unknown"]);
	const byId = new Map(view.columns.map((column) => [column.id, column]));
	assert.deepEqual(
		byId.get("todo")?.items.map((item) => item.id),
		[`alpha#${alphaTodo.number}`, `beta#${betaBacklog.number}`],
		"a canonical column merges boards, ordered by project registration",
	);
	assert.deepEqual(
		byId.get("done")?.items.map((item) => item.id),
		[`beta#${betaShip.number}`],
		"beta's `shipping` column is grouped under canonical `done`",
	);
	assert.equal(byId.get("done")?.done, true);
	assert.deepEqual(
		byId.get("doing")?.items.map((item) => item.id),
		[`alpha#${alphaDoing.number}`],
	);
	assert.deepEqual(
		byId.get("blocked")?.items.map((item) => item.id),
		[`beta#${betaBlocked.number}`],
	);
	assert.equal(byId.get("blocked")?.canonical, "blocked");
	assert.deepEqual(
		byId.get("unknown")?.items.map((item) => item.id),
		[`beta#${betaUnknown.number}`],
	);
	assert.equal(byId.get("unknown")?.items[0].status, "nowhere");
	// ordering inside a global column: order, then project registration order, then number
	const globalTodo = byId.get("todo")?.items ?? [];
	assert.ok((globalTodo[0].order ?? 0) <= (globalTodo[1].order ?? 0));
	assert.deepEqual(view.broken, []);

	// an archived item disappears from the overview too
	archiveItem(root, "alpha", alphaDoing.number, { actor: ACTOR });
	assert.deepEqual(columnIds(boardView({ dir: root, all: true }).columns), ["todo", "done", "blocked", "unknown"]);
	// and filters apply per board
	assert.deepEqual(
		boardView({ dir: root, all: true, filter: { status: "done" } }).columns.map((column) => [
			column.id,
			column.items.map((item) => item.id),
		]),
		[["done", [`beta#${betaShip.number}`]]],
	);
});

test("itemView carries children, link summaries, comments and the events tail", () => {
	const root = makeRoot();
	const parent = create(root, "demo", "parent");
	const childA = create(root, "demo", "child a");
	const childB = create(root, "demo", "child b");
	const target = create(root, "demo", "target", { status: "done" });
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
			status: "done",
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
});

test("boardStats counts items per canonical column and reports archives and broken files", () => {
	const root = makeRoot();
	createProject(
		{
			id: "one",
			name: "One",
			columns: [
				{ id: "doing", name: "Doing", canonical: "doing", done: false },
				{ id: "shipping", name: "Shipping", canonical: "done", done: true },
			],
		},
		root,
	);
	createProject({ id: "two", name: "Two" }, root);
	const a = create(root, "one", "a", { status: "doing" });
	create(root, "one", "b", { status: "shipping" });
	create(root, "one", "c", { status: "nowhere" });
	create(root, "two", "d");
	const archived = create(root, "two", "e");
	archiveItem(root, "two", archived.number, { actor: ACTOR });
	writeFileSync(join(boardPaths(root, "one").itemsDir, "77.json"), "not json");
	void a;

	const all = boardStats({ dir: root });
	assert.equal(all.projects, 2);
	assert.equal(all.items, 5);
	assert.equal(all.archived, 1);
	assert.equal(all.broken, 1);
	assert.deepEqual(all.byColumn, { doing: 1, done: 1, unknown: 1, todo: 2 });
	assert.deepEqual(all.byProject.one, {
		items: 3,
		archived: 0,
		broken: 1,
		byColumn: { doing: 1, done: 1, unknown: 1 },
	});
	assert.deepEqual(all.byProject.two, {
		items: 2,
		archived: 1,
		broken: 0,
		byColumn: { todo: 2 },
	});

	const single = boardStats({ dir: root, project: "one" });
	assert.equal(single.projects, 1);
	assert.deepEqual(Object.keys(single.byProject), ["one"]);
	// an unregistered board still reports its items through the stub project
	const ghost = boardStats({ dir: root, project: "ghost" });
	assert.equal(ghost.projects, 1);
	assert.equal(ghost.items, 0);
});

test("boardView reports the hidden closed (archived) count per column, filtered by the other filters", () => {
	const root = makeRoot();
	const open = create(root, "demo", "open one", { labels: ["ui"] });
	const closedA = create(root, "demo", "closed one", { labels: ["ui"] });
	const closedB = create(root, "demo", "closed two", { labels: ["docs"] });
	claimItem(root, "demo", closedA.number, { actor: "agent:alice" });
	archiveItem(root, "demo", closedA.number, { actor: ACTOR });
	archiveItem(root, "demo", closedB.number, { actor: ACTOR });

	const byId = (view: ReturnType<typeof boardView>, id: string) =>
		view.columns.find((column) => column.id === id);
	const view = boardView({ dir: root, project: "demo" });
	assert.deepEqual(itemNumbers(byId(view, "todo")), [open.number], "closed items stay hidden");
	assert.equal(byId(view, "todo")?.closed, 2);
	assert.equal("closed" in (byId(view, "doing") ?? {}), false, "an empty count is omitted from the payload");

	// includeArchived shows them and stops counting them as hidden
	const shown = boardView({ dir: root, project: "demo", filter: { includeArchived: true } });
	assert.deepEqual(itemNumbers(byId(shown, "todo")), [open.number, closedA.number, closedB.number]);
	assert.equal("closed" in (byId(shown, "todo") ?? {}), false);

	// the count honours every other filter
	assert.equal(byId(boardView({ dir: root, project: "demo", filter: { label: "ui" } }), "todo")?.closed, 1);
	assert.equal(byId(boardView({ dir: root, project: "demo", filter: { assignee: "agent:alice" } }), "todo")?.closed, 1);
	const doingFilter = boardView({ dir: root, project: "demo", filter: { status: "doing" } });
	assert.equal(
		"closed" in (byId(doingFilter, "todo") ?? {}),
		false,
		"a status filter excludes the hidden todo items from the count too",
	);
	assert.equal(byId(boardView({ dir: root, project: "demo", filter: { q: "closed two" } }), "todo")?.closed, 1);
	assert.equal("closed" in (byId(boardView({ dir: root, project: "demo", filter: { q: "nothing" } }), "todo") ?? {}), false);
});

test("the global overview reports hidden closed counts per canonical column", () => {
	const root = makeRoot();
	createProject({ id: "alpha", name: "Alpha", columns: undefined }, root);
	createProject(
		{
			id: "beta",
			name: "Beta",
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipping", name: "Shipping", canonical: "done", done: true },
			],
		},
		root,
	);
	const alphaTodo = create(root, "alpha", "alpha todo");
	const alphaClosed = create(root, "alpha", "alpha closed");
	const betaClosed = create(root, "beta", "beta closed", { status: "shipping" });
	archiveItem(root, "alpha", alphaClosed.number, { actor: ACTOR });
	archiveItem(root, "beta", betaClosed.number, { actor: ACTOR });
	void alphaTodo;

	const view = boardView({ dir: root, all: true });
	const todo = view.columns.find((column) => column.id === "todo");
	assert.equal(todo?.closed, 1, "the canonical todo group counts alpha's hidden item");
	// the done group has no visible item at all, so the group (and its count) stays out
	assert.equal(view.columns.some((column) => column.id === "done"), false);

	const withArchived = boardView({ dir: root, all: true, filter: { includeArchived: true } });
	const done = withArchived.columns.find((column) => column.id === "done");
	assert.deepEqual(done?.items.map((item) => item.number), [betaClosed.number]);
	assert.equal("closed" in (done ?? {}), false);
});
