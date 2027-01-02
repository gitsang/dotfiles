import assert from "node:assert/strict";
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { humanActor } from "../../kanban/model.ts";
import { createProject, listProjects, readGlobalBoard } from "../../kanban/projects.ts";
import { handleKanbanRpc, KANBAN_RPC_METHODS, parseFilter, type KanbanRpcDeps } from "./rpc.ts";

const tempDirs: string[] = [];
const ACTOR = humanActor({ user: "tester" });

function makeRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-kanban-web-rpc-"));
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

function deps(root: string, extra: Partial<KanbanRpcDeps> = {}): KanbanRpcDeps {
	return { root, actor: ACTOR, ...extra };
}

function call(root: string, method: string, params: unknown, extra: Partial<KanbanRpcDeps> = {}): any {
	return handleKanbanRpc(method, params, deps(root, extra));
}

/**
 * The four label lists the v3 seed used to ship. A new project's board is
 * Open/Closed only now, so a test that renders label lists declares them.
 */
const STATE_LISTS = ["state::doing", "state::todo", "state::idea", "state::done"];

function register(
	root: string,
	id: string,
	paths: string[] = [],
	board: unknown = { lists: STATE_LISTS },
): void {
	const result = createProject({ id, name: id, paths, board }, root);
	assert.equal(result.ok, true, `createProject failed: ${JSON.stringify(result)}`);
}

function createItem(root: string, project: string, title: string, extra: Record<string, unknown> = {}): any {
	const result = call(root, "create", { project, title, ...extra });
	assert.equal(result.ok, true, `create failed: ${JSON.stringify(result)}`);
	return result.item;
}

test("every advertised method is dispatched (nothing falls through to unknown-method)", () => {
	const root = makeRoot();
	for (const method of KANBAN_RPC_METHODS) {
		const result = handleKanbanRpc(method, {}, deps(root));
		assert.notEqual(result.code, "unknown-method", `${method} is not dispatched`);
	}
	const unknown = handleKanbanRpc("nope", {}, deps(root));
	assert.deepEqual(unknown, { ok: false, code: "unknown-method", error: "unknown method: nope" });
});

test("board: project scope returns the board's lists, pools, projects and actor", () => {
	const root = makeRoot();
	register(root, "alpha", []);
	const first = createItem(root, "alpha", "First task", {
		labels: ["web", "state::todo"],
		assignees: ["agent:bob"],
	});
	createItem(root, "alpha", "Second task", { labels: ["state::doing"] });

	const payload = call(root, "board", { scope: "project", project: "alpha" });
	assert.equal(payload.ok, true);
	assert.equal(payload.scope, "project");
	assert.equal(payload.project, "alpha");
	assert.equal(payload.actor.id, "human:tester");
	assert.equal(payload.actor.kind, "human");
	// the board renders LISTS: Open + the state label lists (`state-todo`, …), Closed hidden
	assert.deepEqual(
		payload.board.columns.map((column: any) => [column.id, column.kind]),
		[
			["open", "open"],
			["state-doing", "label"],
			["state-todo", "label"],
			["state-idea", "label"],
			["state-done", "label"],
		],
	);
	assert.deepEqual(payload.board.listOptions, { showOpenList: true, showClosedList: false });
	assert.deepEqual(payload.listOptions, payload.board.listOptions);
	const todo = payload.board.columns.find((column: any) => column.id === "state-todo");
	assert.equal(todo.name, "Todo");
	assert.equal(todo.label, "state::todo");
	assert.equal(todo.canonical, "todo");
	assert.deepEqual(
		todo.items.map((item: any) => item.number),
		[first.number],
		"only the todo item is in the Todo list",
	);
	assert.equal(todo.items[0].id, `alpha#${first.number}`);
	// the Open list holds every open item: one item can sit in two lists at once
	const open = payload.board.columns.find((column: any) => column.id === "open");
	assert.deepEqual(
		open.items.map((item: any) => item.title).sort(),
		["First task", "Second task"],
	);
	// `columns` is still the (deprecated) state/custom column list
	assert.deepEqual(
		payload.board.columns.filter((column: any) => column.kind === "label").map((column: any) => column.canonical),
		["doing", "todo", "idea", "done"],
	);
	assert.deepEqual(
		payload.labels,
		["state::doing", "state::todo", "web"],
		"the pool is the labels in use: a new project's pool is empty (no seeded label)",
	);
	assert.deepEqual(payload.assignees, ["agent:bob"]);
	assert.equal(payload.projects.length, 1);
	assert.equal("current" in payload, false, "no cwd-derived current project any more");
});

test("board: no project registered yet yields an empty global board, not a failure", () => {
	const root = makeRoot();
	const payload = call(root, "board", {});
	assert.equal(payload.ok, true);
	assert.equal(payload.scope, "all");
	assert.equal(payload.project, null);
	// the global board renders its own config: the empty default board is the Open
	// column alone, with no item in it
	assert.deepEqual(
		payload.board.columns.map((column: any) => [column.id, column.items.length]),
		[["open", 0]],
	);
	assert.equal(payload.board.closedCount, 0);
	assert.deepEqual(payload.projects, []);

	// an explicit `scope: "project"` without a project is still empty, not invented
	const asked = call(root, "board", { scope: "project" });
	assert.equal(asked.ok, true);
	assert.equal(asked.project, null);
	assert.deepEqual(asked.board.columns, []);
});

test("board: global scope renders the global board config's lists across every project", () => {
	const root = makeRoot();
	register(root, "alpha");
	register(root, "beta");
	createItem(root, "alpha", "Alpha todo", { labels: ["state::todo"] });
	const betaDoing = createItem(root, "beta", "Beta doing", { labels: ["state::doing"] });

	// the overview has its OWN board: with no `globalBoard` stored it is the empty
	// default board (Open only) — the projects' label lists are not inherited
	const empty = call(root, "board", { scope: "all" });
	assert.deepEqual(empty.board.columns.map((column: any) => column.id), ["open"]);
	assert.deepEqual(empty.board.listOptions, { showOpenList: true, showClosedList: false });

	// a global list buckets the items of every project that carry the label,
	// whether or not that project's own board declares it
	assert.equal(call(root, "global_board_update", { patch: { lists: ["state::doing"] } }).ok, true);

	const payload = call(root, "board", { scope: "all" });
	assert.equal(payload.ok, true);
	assert.equal(payload.scope, "all");
	assert.equal(payload.project, null);
	assert.equal(payload.board.all, true);
	assert.deepEqual(payload.board.columns.map((column: any) => column.id), ["open", "state-doing"]);
	const doing = payload.board.columns.find((column: any) => column.id === "state-doing");
	assert.equal(doing.kind, "label");
	assert.equal(doing.name, "Doing");
	assert.equal(doing.items.length, 1);
	assert.equal(doing.items[0].number, betaDoing.number);
	assert.equal(doing.items[0].project, "beta");
	assert.deepEqual(payload.board.listOptions, { showOpenList: true, showClosedList: false });

	// the projects' own boards keep their own lists
	const alphaBoard = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		alphaBoard.board.columns.map((column: any) => column.id),
		["open", "state-doing", "state-todo", "state-idea", "state-done"],
	);
});

test("global_board_update: validated patch writes the global board that board scope=all renders", () => {
	const root = makeRoot();
	register(root, "alpha");
	register(root, "beta");
	const alphaTodo = createItem(root, "alpha", "Alpha todo", { labels: ["state::todo"] });
	const betaTodo = createItem(root, "beta", "Beta todo", { labels: ["state::todo"] });
	const betaClosed = createItem(root, "beta", "Beta closed", { labels: ["state::todo"] });
	call(root, "archive", { project: "beta", number: betaClosed.number });
	const untouched = () =>
		assert.deepEqual(readGlobalBoard(root), { lists: [], showOpenList: true, showClosedList: false });

	// an invalid patch is an invalid request and writes nothing
	assert.equal(call(root, "global_board_update", {}).code, "invalid");
	assert.equal(call(root, "global_board_update", { patch: "nope" }).code, "invalid");
	assert.equal(call(root, "global_board_update", { patch: {} }).code, "invalid");
	assert.equal(call(root, "global_board_update", { patch: { nope: 1 } }).code, "invalid");
	assert.equal(call(root, "global_board_update", { patch: { lists: "state::todo" } }).code, "invalid");
	assert.equal(call(root, "global_board_update", { patch: { showOpenList: "yes" } }).code, "invalid");
	assert.equal(call(root, "global_board_update", { patch: { showClosedList: 1 } }).code, "invalid");
	assert.equal(
		call(root, "global_board_update", { patch: { showOpenList: true, showClosedList: "no" } }).code,
		"invalid",
		"one bad field rejects the whole patch",
	);
	untouched();

	// a lists patch returns the serialized global board and shows up on board scope=all
	const patched = call(root, "global_board_update", { patch: { lists: ["state::todo", "priority::high"] } });
	assert.equal(patched.ok, true);
	assert.deepEqual(patched.globalBoard, {
		lists: [
			{ id: "state-todo", kind: "label", label: "state::todo" },
			{ id: "priority-high", kind: "label", label: "priority::high" },
		],
		showOpenList: true,
		showClosedList: false,
	});
	const board = call(root, "board", { scope: "all" });
	assert.deepEqual(board.board.columns.map((column: any) => column.id), [
		"open",
		"state-todo",
		"priority-high",
	]);
	assert.deepEqual(board.board.listOptions, { showOpenList: true, showClosedList: false });
	assert.deepEqual(board.listOptions, board.board.listOptions);
	assert.deepEqual(
		board.board.columns.find((column: any) => column.id === "state-todo").items.map((item: any) => item.id),
		[`alpha#${alphaTodo.number}`, `beta#${betaTodo.number}`],
	);
	// an added list with no item is kept, so the UI sees the column right away
	assert.deepEqual(board.board.columns.find((column: any) => column.id === "priority-high").items, []);
	// the projects' own boards are untouched (the global config is its own board)
	assert.equal(listProjects(root).length, 2);
	const alphaBoard = call(root, "board", { project: "alpha" });
	assert.deepEqual(alphaBoard.board.listOptions, { showOpenList: true, showClosedList: false });
	assert.equal(alphaBoard.board.columns.some((column: any) => column.id === "priority-high"), false);

	// a show* patch merges onto the stored config (the label lists stay)
	const shown = call(root, "global_board_update", { patch: { showClosedList: true, showOpenList: false } });
	assert.equal(shown.ok, true);
	assert.equal(shown.globalBoard.showOpenList, false);
	assert.equal(shown.globalBoard.showClosedList, true);
	assert.deepEqual(
		shown.globalBoard.lists.map((list: any) => list.id),
		["state-todo", "priority-high"],
	);
	const withClosed = call(root, "board", { scope: "all" });
	assert.deepEqual(withClosed.board.listOptions, { showOpenList: false, showClosedList: true });
	assert.deepEqual(withClosed.board.columns.map((column: any) => column.id), [
		"state-todo",
		"priority-high",
		"closed",
	]);
	assert.equal(withClosed.board.closedCount, 1);

	// `lists: []` is a valid patch: it removes the last list and keeps the rest
	const emptied = call(root, "global_board_update", { patch: { lists: [] } });
	assert.equal(emptied.ok, true);
	assert.deepEqual(emptied.globalBoard, { lists: [], showOpenList: false, showClosedList: true });
	assert.deepEqual(readGlobalBoard(root).lists, []);
	// the projects are still registered and unchanged
	assert.deepEqual(listProjects(root).map((project) => project.id), ["alpha", "beta"]);
});

test("global_board_update: a held projects lock reports the structured failure, not an exception", () => {
	const root = makeRoot();
	register(root, "alpha");
	const locked = openSync(join(root, "projects.lock"), "wx", 0o600);
	writeSync(locked, "999999\n");
	closeSync(locked);
	const blocked = call(root, "global_board_update", { patch: { lists: ["state::todo"] } });
	assert.equal(blocked.ok, false);
	assert.equal(blocked.code, "lock");
	rmSync(join(root, "projects.lock"), { force: true });
	assert.deepEqual(readGlobalBoard(root).lists, []);
});

test("board: filters narrow items but keep the full label/assignee pools", () => {
	const root = makeRoot();
	register(root, "alpha");
	createItem(root, "alpha", "Fix the frobnicator", {
		labels: ["bug", "state::todo"],
		assignees: ["agent:bob"],
	});
	createItem(root, "alpha", "Write docs", {
		labels: ["docs", "state::todo"],
		assignees: ["agent:alice"],
	});

	const unique = (board: any) => [
		...new Set(board.columns.flatMap((column: any) => column.items.map((item: any) => item.title))),
	];
	const search = call(root, "board", { project: "alpha", filter: { q: "frob" } });
	assert.deepEqual(unique(search.board), ["Fix the frobnicator"]);
	assert.deepEqual(search.labels, ["bug", "docs", "state::todo"]);
	assert.deepEqual(search.assignees, ["agent:alice", "agent:bob"]);

	const byAssignee = call(root, "board", { project: "alpha", filter: { assignee: "agent:alice" } });
	assert.deepEqual(unique(byAssignee.board), ["Write docs"]);

	// the label filter matches a state short name as well as a label
	const byState = call(root, "board", { project: "alpha", filter: { label: "todo" } });
	assert.deepEqual(unique(byState.board), ["Fix the frobnicator", "Write docs"].sort());
});

test("parseFilter drops junk and caps the search text", () => {
	assert.deepEqual(parseFilter(null), {});
	assert.deepEqual(parseFilter({ assignee: "  ", label: 5, q: "   " }), {});
	assert.deepEqual(parseFilter({ assignee: "human:sang", label: "bug", q: "  fix ", includeArchived: true }), {
		assignee: "human:sang",
		label: "bug",
		q: "fix",
		includeArchived: true,
	});
	const long = parseFilter({ q: "x".repeat(500) });
	assert.equal((long.q as string).length, 200);
});

test("projects: lists the registry; there is no cwd lookup and no auto-registration", () => {
	const root = makeRoot();
	const repo = join(root, "repo");
	const inner = join(repo, "packages", "app");
	mkdirSync(inner, { recursive: true });
	register(root, "repo", [repo]);

	const listed = call(root, "projects", {});
	assert.equal(listed.ok, true);
	assert.deepEqual(listed.projects.map((project: any) => project.id), ["repo"]);
	assert.equal("current" in listed, false);
	assert.equal("created" in listed, false);

	// a cwd in the request is ignored — nothing is matched, nothing is registered
	const withCwd = call(root, "projects", { cwd: inner });
	assert.deepEqual(withCwd.projects.map((project: any) => project.id), ["repo"]);
	const other = join(root, "other");
	mkdirSync(other, { recursive: true });
	call(root, "board", { cwd: other });
	assert.deepEqual(
		listProjects(root).map((project) => project.id),
		["repo"],
	);
});

test("project_create / project_update / project_delete manage the registry", () => {
	const root = makeRoot();
	const path = join(root, "checkout");
	mkdirSync(path, { recursive: true });

	const nameless = call(root, "project_create", { name: "  " });
	assert.equal(nameless.ok, false);
	assert.equal(nameless.code, "invalid");

	const created = call(root, "project_create", {
		name: "Yvault",
		id: "yvault",
		description: "the yvault family",
		repos: ["git@github.com:org/yvault-factory.git", "https://github.com/org/yvault-cd"],
		paths: [path],
		columns: [
			{ id: "todo", name: "Todo", canonical: "todo", done: false },
			{ id: "shipped", name: "Shipped", canonical: "done", done: true },
		],
	});
	assert.equal(created.ok, true);
	assert.equal(created.project.id, "yvault");
	assert.equal(created.project.repos.length, 2);
	assert.deepEqual(created.project.paths, [path]);
	assert.deepEqual(created.project.columns.map((column: any) => column.id), ["todo", "shipped"]);

	const duplicate = call(root, "project_create", { name: "Other", id: "yvault" });
	assert.equal(duplicate.ok, false);
	assert.equal(duplicate.code, "conflict");

	const badId = call(root, "project_update", { project: "Not A Project", patch: { name: "x" } });
	assert.equal(badId.ok, false);
	assert.equal(badId.code, "invalid");
	const emptyPatch = call(root, "project_update", { project: "yvault", patch: {} });
	assert.equal(emptyPatch.ok, false);
	assert.equal(emptyPatch.code, "invalid");

	const updated = call(root, "project_update", {
		project: "yvault",
		patch: { name: "Yvault family", description: null, repos: [], paths: [], columns: [] },
	});
	assert.equal(updated.ok, true);
	assert.equal(updated.project.name, "Yvault family");
	assert.equal(updated.project.description, undefined);
	assert.deepEqual(updated.project.repos, []);
	assert.deepEqual(updated.project.paths, []);
	assert.deepEqual(
		updated.project.columns.map((column: any) => column.id),
		["doing", "todo", "planning", "idea", "done"],
		"an empty column list resets to the five defaults",
	);

	// the board's lists are still the ones the project was created with: a
	// `columns` patch never re-derives them (only `board` does)
	const item = createItem(root, "yvault", "On the custom board");
	const boardAfter = call(root, "board", { project: "yvault" });
	assert.deepEqual(
		boardAfter.board.columns.map((column: any) => column.id),
		["open", "todo", "done"],
		"the board lists are the plain labels the project's columns name",
	);
	const labelled = call(root, "update", {
		project: "yvault",
		number: item.number,
		patch: { labels: ["todo"] },
	});
	assert.equal(labelled.ok, true);
	assert.deepEqual(labelled.item.labels, ["todo"]);

	const missing = call(root, "project_update", { project: "nope", patch: { name: "x" } });
	assert.equal(missing.ok, false);
	assert.equal(missing.code, "not-found");

	// a non-empty board needs force; the board is moved to boards/.trash/
	const refused = call(root, "project_delete", { project: "yvault" });
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "conflict");
	assert.equal(refused.items, 1);
	assert.match(refused.error, /1 item — pass force/);
	assert.equal(listProjects(root).some((project) => project.id === "yvault"), true);
	assert.equal(call(root, "item", { project: "yvault", number: item.number }).ok, true);

	const deleted = call(root, "project_delete", { project: "yvault", force: true });
	assert.equal(deleted.ok, true);
	assert.equal(deleted.items, 1);
	assert.match(deleted.trashed, /^boards\/\.trash\/yvault-/);
	assert.deepEqual(listProjects(root), []);
	const gone = call(root, "board", { project: "yvault" });
	assert.equal(gone.ok, true);
	assert.deepEqual(gone.board.columns, [], "a deleted project gets no invented columns");
	assert.equal(call(root, "item", { project: "yvault", number: item.number }).ok, false);
});

test("board: an explicit project selects that board, no project means the global overview", () => {
	const root = makeRoot();
	register(root, "first");
	register(root, "repo");
	createItem(root, "repo", "In the repo project", { labels: ["state::todo"] });

	const payload = call(root, "board", { project: "repo" });
	assert.equal(payload.scope, "project");
	assert.equal(payload.project, "repo");
	const items = new Set(
		payload.board.columns.flatMap((column: any) => column.items.map((item: any) => item.title)),
	);
	assert.deepEqual([...items], ["In the repo project"]);
	// the item sits in the Open list AND in its state list
	assert.deepEqual(
		payload.board.columns.filter((column: any) => column.items.length > 0).map((column: any) => column.id),
		["open", "state-todo"],
	);

	const global = call(root, "board", {});
	assert.equal(global.scope, "all");
	assert.equal(global.project, null);
	assert.equal(global.board.all, true);
	assert.equal(
		new Set(global.board.columns.flatMap((column: any) => column.items.map((item: any) => item.id))).size,
		1,
	);
});

test("item: returns the view with children, parent summary, columns and events", () => {
	const root = makeRoot();
	register(root, "alpha");
	const parent = createItem(root, "alpha", "Parent");
	const child = createItem(root, "alpha", "Child", { parent: parent.number });
	const linked = createItem(root, "alpha", "Linked");

	const linked_ = call(root, "link", { project: "alpha", number: parent.number, item: linked.number, type: "blocks" });
	assert.equal(linked_.ok, true);
	const commented = call(root, "comment", { project: "alpha", number: parent.number, body: "hello there" });
	assert.equal(commented.ok, true);

	const payload = call(root, "item", { project: "alpha", number: parent.number });
	assert.equal(payload.ok, true);
	assert.equal(payload.view.item.number, parent.number);
	assert.deepEqual(payload.view.children, [child.number]);
	assert.deepEqual(payload.childItems, [
		{ number: child.number, title: "Child", labels: [], archived: false },
	]);
	assert.equal(payload.parentItem, null);
	assert.deepEqual(
		payload.view.comments.map((comment: any) => comment.body),
		["hello there"],
	);
	assert.deepEqual(
		payload.view.item.links.map((link: any) => `${link.type}:${link.item}`),
		[`blocks:${linked.number}`],
	);
	assert.equal(payload.view.events.length >= 2, true);
	assert.deepEqual(
		payload.columns.map((column: any) => column.id),
		["doing", "todo", "planning", "idea", "done"],
	);

	const childView = call(root, "item", { project: "alpha", number: child.number });
	assert.deepEqual(childView.parentItem, {
		number: parent.number,
		title: "Parent",
		labels: [],
		archived: false,
	});

	const missing = call(root, "item", { project: "alpha", number: 999 });
	assert.equal(missing.ok, false);
	assert.equal(missing.code, "not-found");
	assert.equal(call(root, "item", { project: "alpha", number: 0 }).code, "invalid");
});

test("create: validates the project and title, and records the human actor", () => {
	const root = makeRoot();
	register(root, "alpha");
	const invalidProject = call(root, "create", { project: "Not A Project", title: "x" });
	assert.equal(invalidProject.ok, false);
	assert.equal(invalidProject.code, "invalid");
	assert.equal(call(root, "create", { project: "alpha", title: "   " }).code, "invalid");

	const created = call(root, "create", {
		project: "alpha",
		title: "With fields",
		description: "body",
		weight: 3,
		dueDate: "2030-01-02",
		assignees: ["human:tester"],
		labels: ["state::doing", "web"],
	});
	assert.equal(created.ok, true);
	assert.equal(created.item.createdBy.id, "human:tester");
	assert.deepEqual(created.item.labels, ["state::doing", "web"]);
	assert.equal("status" in created.item, false, "an item has no status any more");
	assert.equal(created.item.weight, 3);
	assert.equal(created.item.dueDate, "2030-01-02");

	// `status` is gone: naming it is an invalid request, not a silent no-op
	const removed = call(root, "create", { project: "alpha", title: "Old client", status: "doing" });
	assert.equal(removed.ok, false);
	assert.equal(removed.code, "invalid");
	assert.match(removed.error, /status was removed/);

	const badDate = call(root, "create", { project: "alpha", title: "x", dueDate: "tomorrow" });
	assert.equal(badDate.ok, false);
	assert.equal(badDate.code, "invalid");
});

test("update: optimistic concurrency returns the current item on conflict", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Title");

	const first = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { title: "Renamed" },
		expectedRev: item.rev,
	});
	assert.equal(first.ok, true);
	assert.equal(first.item.title, "Renamed");
	assert.equal(first.item.rev, item.rev + 1);

	const stale = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { description: "late write" },
		expectedRev: item.rev,
	});
	assert.equal(stale.ok, false);
	assert.equal(stale.code, "conflict");
	assert.equal(stale.current.title, "Renamed");
	assert.deepEqual(stale.fields, ["rev"]);
	assert.equal(typeof stale.error, "string");

	const baseConflict = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { title: "Based" },
		base: { title: "Title" },
	});
	assert.equal(baseConflict.ok, false);
	assert.equal(baseConflict.code, "conflict");
	assert.deepEqual(baseConflict.fields, ["title"]);

	assert.equal(call(root, "update", { project: "alpha", number: item.number, patch: {} }).code, "invalid");
	assert.equal(
		call(root, "update", { project: "alpha", number: item.number, patch: { nope: 1 } }).code,
		"invalid",
	);
	// unknown patch keys are dropped, known ones pass through to the store's validation
	const loose = call(root, "update", { project: "alpha", number: item.number, patch: { weight: "heavy" } });
	assert.equal(loose.ok, false);
	assert.equal(loose.code, "invalid");
});

test("update: clearing an optional field sends null", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Title", { weight: 2, dueDate: "2030-05-06" });
	const cleared = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { weight: null, dueDate: null },
	});
	assert.equal(cleared.ok, true);
	assert.equal(cleared.item.weight, undefined);
	assert.equal(cleared.item.dueDate, undefined);
});

test("update: labels + order, and a stale rev conflicts", () => {
	const root = makeRoot();
	register(root, "alpha");
	const first = createItem(root, "alpha", "First", { labels: ["state::todo"] });
	const second = createItem(root, "alpha", "Second", { labels: ["state::todo"] });

	const moved = call(root, "update", {
		project: "alpha",
		number: second.number,
		patch: { labels: ["state::todo"], order: first.order - 1024 },
		expectedRev: second.rev,
	});
	assert.equal(moved.ok, true);
	assert.deepEqual(moved.item.labels, ["state::todo"], "reordering inside a list keeps the labels");
	assert.equal(moved.item.order < first.order, true);

	// a label list's label is a plain label patch: same-scope exclusivity applies
	const toDone = call(root, "update", {
		project: "alpha",
		number: first.number,
		patch: { labels: ["state::done"] },
	});
	assert.equal(toDone.ok, true);
	assert.deepEqual(toDone.item.labels, ["state::done"]);
	// `closedAt` / `archived` are close semantics: a label patch never closes
	assert.equal(toDone.item.closedAt, null);
	assert.equal(toDone.item.archived, undefined);

	const stale = call(root, "update", {
		project: "alpha",
		number: first.number,
		patch: { labels: ["state::todo"] },
		expectedRev: first.rev,
	});
	assert.equal(stale.ok, false);
	assert.equal(stale.code, "conflict");
	assert.deepEqual(stale.current.labels, ["state::done"]);

	// `status` is gone (an old client gets told so)
	const byStatus = call(root, "update", { project: "alpha", number: first.number, patch: { status: "todo" } });
	assert.equal(byStatus.ok, false);
	assert.equal(byStatus.code, "invalid");
	assert.match(byStatus.error, /status was removed/);
	assert.equal(
		call(root, "update", { project: "alpha", number: first.number, patch: { list: "state-todo" } }).code,
		"invalid",
		"a `list` target is not an item field either",
	);
});

test("update: an item dropped before the first entry lands first, before the tail lands last", () => {
	const root = makeRoot();
	register(root, "alpha");
	const a = createItem(root, "alpha", "A", { labels: ["state::todo"] });
	const b = createItem(root, "alpha", "B", { labels: ["state::todo"] });
	const c = createItem(root, "alpha", "C", { labels: ["state::todo"] });

	call(root, "update", { project: "alpha", number: c.number, patch: { order: a.order - 1048576 } });
	call(root, "update", { project: "alpha", number: a.number, patch: { order: b.order + 1048576 } });
	const payload = call(root, "board", { project: "alpha" });
	const todo = payload.board.columns.find((column: any) => column.id === "state-todo");
	assert.deepEqual(
		todo.items.map((item: any) => item.title),
		["C", "B", "A"],
	);
});

test("claim / release use the configured human actor", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Mine");

	const claimed = call(root, "claim", { project: "alpha", number: item.number, expectedRev: item.rev });
	assert.equal(claimed.ok, true);
	assert.deepEqual(claimed.item.assignees, ["human:tester"]);

	const claimedAgain = call(root, "claim", { project: "alpha", number: item.number });
	assert.equal(claimedAgain.ok, true);
	assert.deepEqual(claimedAgain.item.assignees, ["human:tester"]);

	const stale = call(root, "claim", { project: "alpha", number: item.number, expectedRev: item.rev });
	assert.equal(stale.ok, false);
	assert.equal(stale.code, "conflict");

	const released = call(root, "release", { project: "alpha", number: item.number });
	assert.equal(released.ok, true);
	assert.deepEqual(released.item.assignees, []);
});

test("comment: appends the body and bumps the counter", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Discuss me");

	const ok = call(root, "comment", { project: "alpha", number: item.number, body: "first!" });
	assert.equal(ok.ok, true);
	assert.equal(ok.item.comments, 1);
	assert.equal(ok.comment.body, "first!");
	assert.equal(ok.comment.actor.id, "human:tester");

	assert.equal(call(root, "comment", { project: "alpha", number: item.number, body: "  " }).code, "invalid");
	assert.equal(call(root, "comment", { project: "alpha", number: 42, body: "x" }).code, "not-found");
});

test("link / unlink: default type, explicit type, and dropping every link to an item", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Source");
	const other = createItem(root, "alpha", "Target");

	const linked = call(root, "link", { project: "alpha", number: item.number, item: other.number });
	assert.equal(linked.ok, true);
	assert.deepEqual(
		linked.item.links.map((link: any) => `${link.type}:${link.item}`),
		[`related:${other.number}`],
	);

	const typed = call(root, "link", {
		project: "alpha",
		number: item.number,
		item: other.number,
		type: "blocks",
	});
	assert.equal(typed.ok, true);
	assert.equal(typed.item.links.length, 2);

	const unlinkedOne = call(root, "unlink", {
		project: "alpha",
		number: item.number,
		item: other.number,
		type: "blocks",
	});
	assert.equal(unlinkedOne.ok, true);
	assert.deepEqual(
		unlinkedOne.item.links.map((link: any) => link.type),
		["related"],
	);

	const unlinkedAll = call(root, "unlink", { project: "alpha", number: item.number, item: other.number });
	assert.equal(unlinkedAll.ok, true);
	assert.deepEqual(unlinkedAll.item.links, []);

	assert.equal(call(root, "link", { project: "alpha", number: item.number, item: item.number }).code, "invalid");
	assert.equal(call(root, "link", { project: "alpha", number: item.number }).code, "invalid");
	assert.equal(
		call(root, "link", { project: "alpha", number: item.number, item: other.number, type: "BAD TYPE" }).code,
		"invalid",
	);
});

test("parent: set, clear, missing parent and cycle refusal", () => {
	const root = makeRoot();
	register(root, "alpha");
	const a = createItem(root, "alpha", "A");
	const b = createItem(root, "alpha", "B");

	const set = call(root, "parent", { project: "alpha", number: b.number, parent: a.number });
	assert.equal(set.ok, true);
	assert.equal(set.item.parent, a.number);

	const cycle = call(root, "parent", { project: "alpha", number: a.number, parent: b.number });
	assert.equal(cycle.ok, false);
	assert.equal(cycle.code, "cycle");

	const missing = call(root, "parent", { project: "alpha", number: a.number, parent: 77 });
	assert.equal(missing.code, "not-found");

	const cleared = call(root, "parent", { project: "alpha", number: b.number, parent: null });
	assert.equal(cleared.ok, true);
	assert.equal(cleared.item.parent, undefined);

	assert.equal(call(root, "parent", { project: "alpha", number: b.number }).code, "invalid");
	assert.equal(call(root, "parent", { project: "alpha", number: b.number, parent: 0 }).code, "invalid");
});

test("archive: hides the item from the board and can be undone", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Old", { labels: ["state::todo"] });

	const archived = call(root, "archive", { project: "alpha", number: item.number });
	assert.equal(archived.ok, true);
	assert.equal(archived.item.archived, true);
	const hidden = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		hidden.board.columns.flatMap((column: any) => column.items),
		[],
		"a closed item lives in the Closed list, which the board hides by default",
	);
	// the Closed list is the way in: `showClosedList` adds it as the last column
	const withClosedList = call(root, "board", {
		project: "alpha",
		filter: { includeArchived: false },
	});
	assert.deepEqual(withClosedList.board.listOptions, { showOpenList: true, showClosedList: false });
	const withArchived = call(root, "board", { project: "alpha", filter: { includeArchived: true } });
	assert.equal(
		withArchived.board.columns.flatMap((column: any) => column.items).length,
		1,
		"includeArchived folds the closed items back into the label list",
	);

	const restored = call(root, "archive", { project: "alpha", number: item.number, archived: false });
	assert.equal(restored.ok, true);
	assert.equal(restored.item.archived, undefined);
	const visible = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		visible.board.columns.filter((column: any) => column.items.length > 0).map((column: any) => column.id),
		["open", "state-todo"],
	);
});

test("delete: refuses an item that is not closed, force deletes it anyway", () => {
	const root = makeRoot();
	register(root, "alpha");
	const open = createItem(root, "alpha", "Still open");

	const refused = call(root, "delete", { project: "alpha", number: open.number });
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "not-archived");
	assert.equal(refused.current.number, open.number);
	assert.deepEqual(refused.fields, ["archived"]);
	assert.match(refused.error, /not closed — close it first, or pass force/);
	// nothing was written: the item is still on the board
	const still = call(root, "item", { project: "alpha", number: open.number });
	assert.equal(still.ok, true);
	assert.equal(still.view.item.rev, open.rev);

	// only an explicit `force: true` bypasses the guard
	for (const force of [false, 1, "true", null]) {
		const stillRefused = call(root, "delete", { project: "alpha", number: open.number, force });
		assert.equal(stillRefused.code, "not-archived", `force=${String(force)}`);
	}

	const forced = call(root, "delete", { project: "alpha", number: open.number, force: true });
	assert.equal(forced.ok, true);
	assert.equal(forced.item.number, open.number);
	assert.equal(forced.item.title, "Still open");
	assert.deepEqual(forced.cleaned, []);
	assert.equal(forced.comments, 0);
	assert.equal(call(root, "item", { project: "alpha", number: open.number }).code, "not-found");
});

test("delete: a closed (archived) item goes without force and leaves the board", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Done and closed", { labels: ["state::todo"] });
	const commented = call(root, "comment", { project: "alpha", number: item.number, body: "one" });
	assert.equal(commented.ok, true);
	call(root, "comment", { project: "alpha", number: item.number, body: "two" });
	const closed = call(root, "archive", { project: "alpha", number: item.number });
	assert.equal(closed.ok, true);
	assert.equal(closed.item.archived, true);

	// hidden from the board but still listed with includeArchived
	const hiddenBoard = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		hiddenBoard.board.columns.flatMap((column: any) => column.items),
		[],
	);
	assert.equal(hiddenBoard.board.closedCount, 1, "the archived item reaches the payload as closedCount");
	const withArchived = call(root, "board", { project: "alpha", filter: { includeArchived: true } });
	assert.equal(withArchived.board.columns.flatMap((column: any) => column.items).length, 1);
	assert.equal(withArchived.board.columns[1].closed, undefined, "no closed count when they are shown");
	assert.equal(withArchived.board.closedCount, 1, "closedCount still counts the archived match");

	const deleted = call(root, "delete", { project: "alpha", number: item.number });
	assert.equal(deleted.ok, true);
	assert.equal(deleted.item.archived, true);
	assert.equal(deleted.comments, 2, "the comment count is reported");
	assert.equal(call(root, "item", { project: "alpha", number: item.number }).code, "not-found");
	assert.deepEqual(
		call(root, "board", { project: "alpha", filter: { includeArchived: true } }).board.columns.flatMap(
			(column: any) => column.items,
		),
		[],
	);
	// the number is not reused: the next item gets a fresh one
	const next = createItem(root, "alpha", "Next");
	assert.equal(next.number > item.number, true, `next=${next.number} deleted=${item.number}`);

	const missing = call(root, "delete", { project: "alpha", number: item.number });
	assert.equal(missing.ok, false);
	assert.equal(missing.code, "not-found");
});

test("delete: cleans child parent links and incoming links, reporting what changed", () => {
	const root = makeRoot();
	register(root, "alpha");
	const target = createItem(root, "alpha", "Doomed");
	const child = createItem(root, "alpha", "Child of doomed", { parent: target.number });
	const linked = createItem(root, "alpha", "Links to doomed");
	const linkedAgain = call(root, "link", {
		project: "alpha",
		number: linked.number,
		item: target.number,
		type: "blocks",
	});
	assert.equal(linkedAgain.ok, true);
	const untouched = createItem(root, "alpha", "Unrelated");
	// the child also links back to its parent: one cleaned entry carries both
	const childLink = call(root, "link", {
		project: "alpha",
		number: child.number,
		item: target.number,
		type: "related",
	});
	assert.equal(childLink.ok, true);

	const deleted = call(root, "delete", { project: "alpha", number: target.number, force: true });
	assert.equal(deleted.ok, true);
	assert.deepEqual(
		deleted.cleaned.map((entry: any) => entry.number),
		[child.number, linked.number],
	);
	const childEntry = deleted.cleaned.find((entry: any) => entry.number === child.number);
	assert.equal(childEntry.parent, target.number);
	assert.deepEqual(
		childEntry.links.map((link: any) => `${link.type}:${link.item}`),
		[`related:${target.number}`],
	);
	const linkedEntry = deleted.cleaned.find((entry: any) => entry.number === linked.number);
	assert.equal(linkedEntry.parent, undefined);
	assert.deepEqual(
		linkedEntry.links.map((link: any) => `${link.type}:${link.item}`),
		[`blocks:${target.number}`],
	);

	// the surviving items are readable and no longer point at the deleted number
	const childView = call(root, "item", { project: "alpha", number: child.number });
	assert.equal(childView.ok, true);
	assert.equal(childView.parentItem, null);
	assert.deepEqual(childView.view.item.links, []);
	assert.equal(childView.view.item.rev > child.rev, true, "the cleaned item's rev was bumped");
	assert.equal(childView.view.events.some((event: any) => event.op === "parent"), true);
	const linkedView = call(root, "item", { project: "alpha", number: linked.number });
	assert.deepEqual(linkedView.view.item.links, []);
	assert.equal(linkedView.view.events.some((event: any) => event.op === "unlink"), true);
	const untouchedView = call(root, "item", { project: "alpha", number: untouched.number });
	assert.equal(untouchedView.view.item.rev, untouched.rev, "an unrelated item was not rewritten");
	// the board still renders (nothing points into the void)
	const board = call(root, "board", { project: "alpha" });
	assert.equal(board.ok, true);
	assert.equal(
		board.board.columns.flatMap((column: any) => column.items).filter((item: any) => item.number === target.number)
			.length,
		0,
	);
});

test("delete: expectedRev and base guard the item, its links and its comment count", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Guarded");
	call(root, "archive", { project: "alpha", number: item.number });
	const current = call(root, "item", { project: "alpha", number: item.number }).view.item;

	const staleRev = call(root, "delete", { project: "alpha", number: item.number, expectedRev: item.rev });
	assert.equal(staleRev.ok, false);
	assert.equal(staleRev.code, "conflict");
	assert.equal(typeof staleRev.current?.rev, "number");
	assert.deepEqual(staleRev.fields, ["rev"]);

	const staleBase = call(root, "delete", {
		project: "alpha",
		number: item.number,
		base: { archived: false, comments: 0, links: [] },
	});
	assert.equal(staleBase.ok, false);
	assert.equal(staleBase.code, "conflict");
	assert.deepEqual(staleBase.fields, ["archived"]);

	// a comment moves the guarded field too, and nothing was deleted
	const commented = call(root, "comment", {
		project: "alpha",
		number: item.number,
		body: "late note",
		expectedRev: current.rev,
	});
	assert.equal(commented.ok, true);
	const staleComments = call(root, "delete", {
		project: "alpha",
		number: item.number,
		base: { comments: 0 },
	});
	assert.equal(staleComments.code, "conflict");
	assert.deepEqual(staleComments.fields, ["comments"]);
	assert.equal(call(root, "item", { project: "alpha", number: item.number }).ok, true, "still there");

	// the fresh rev goes through
	const fresh = call(root, "item", { project: "alpha", number: item.number }).view.item;
	const deleted = call(root, "delete", {
		project: "alpha",
		number: item.number,
		expectedRev: fresh.rev,
	});
	assert.equal(deleted.ok, true);
});

test("delete: param validation and a missing item", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Exists");

	for (const [params, why] of [
		[{}, "no project"],
		[{ project: "Not A Project", number: 1 }, "bad project"],
		[{ project: "alpha" }, "no number"],
		[{ project: "alpha", number: "x" }, "bad number"],
		[{ project: "alpha", number: 0 }, "zero number"],
		[{ project: "alpha", number: 1, expectedRev: "abc" }, "bad expectedRev"],
	] as const) {
		const result = call(root, "delete", params);
		assert.equal(result.ok, false, why);
		assert.equal(result.code, "invalid", why);
		assert.equal(typeof result.error, "string", why);
	}
	assert.match(
		call(root, "delete", { project: "alpha", number: 1, expectedRev: "abc" }).error,
		/expectedRev must be a non-negative integer/,
	);

	const missing = call(root, "delete", { project: "alpha", number: 99, force: true });
	assert.equal(missing.ok, false);
	assert.equal(missing.code, "not-found");
	assert.match(missing.error, /alpha#99 not found/);
	// an unregistered project has no items either
	assert.equal(call(root, "delete", { project: "ghost", number: 1, force: true }).code, "not-found");
	assert.equal(call(root, "item", { project: "alpha", number: item.number }).ok, true);
});

test("malformed params never throw (they fail as invalid or are treated as empty)", () => {
	const root = makeRoot();
	register(root, "alpha");
	for (const params of [null, undefined, 42, "text", [], { project: 7 }, { project: "alpha", number: "x" }]) {
		const board = handleKanbanRpc("board", params, deps(root));
		assert.equal(board.ok, true);
		const item = handleKanbanRpc("item", params, deps(root));
		assert.equal(item.ok, false);
		assert.equal(typeof item.error, "string");
	}
	// the store allows an unregistered board (a CLI may have written it first);
	// the RPC never invents a registry entry: board answers with empty columns and
	// create refuses the project (no autoRegister escape hatch any more)
	const unregistered = handleKanbanRpc("create", { project: "other", title: "x" }, deps(root));
	assert.equal(unregistered.ok, false);
	assert.equal(unregistered.code, "not-found");
	assert.match(unregistered.error, /no kanban project "other"/);
	assert.equal(listProjects(root).some((project) => project.id === "other"), false);
	const board = handleKanbanRpc("board", { project: "other" }, deps(root));
	assert.equal(board.ok, true);
	assert.deepEqual(board.board.columns, [], "an unknown project gets no invented default columns");
	assert.equal(board.board.closedCount, 0, "the unknown-project fallback still carries closedCount");
	assert.equal(board.project, "other");

	const registered = handleKanbanRpc(
		"create",
		{ project: "other", title: "registered by hand", autoRegister: true },
		deps(root),
	);
	assert.equal(registered.ok, false, "autoRegister is not an escape hatch any more");
	assert.equal(listProjects(root).some((project) => project.id === "other"), false);
});

test("move: the method is gone — a drop is an `update` (any label column is the same kind of list)", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Move me");

	// there is no `move` method any more: the board adds / drops labels itself
	const gone = call(root, "move", { project: "alpha", number: item.number, list: "state-todo" });
	assert.equal(gone.ok, false);
	assert.equal(gone.code, "unknown-method");
	assert.equal(KANBAN_RPC_METHODS.includes("move" as never), false);

	// a project's own label lists are ordinary labels: adding one is a labels patch
	const custom = createProject(
		{
			id: "beta",
			name: "Beta",
			columns: [{ id: "backlog", name: "Backlog", canonical: "todo", done: false }],
		},
		root,
	);
	assert.equal(custom.ok, true);
	const betaItem = createItem(root, "beta", "Custom board item");
	const betaBoard = call(root, "board", { project: "beta" });
	assert.deepEqual(
		betaBoard.board.columns.map((column: any) => column.id),
		["open", "todo"],
		"the board config is derived from the project's columns (a plain label, no scope forced)",
	);
	const good = call(root, "update", {
		project: "beta",
		number: betaItem.number,
		patch: { labels: ["todo"] },
	});
	assert.equal(good.ok, true, JSON.stringify(good));
	assert.deepEqual(good.item.labels, ["todo"]);
	// any label is a list: `yauth` and `todo` are added exactly the same way
	const yauth = call(root, "update", {
		project: "beta",
		number: betaItem.number,
		patch: { labels: ["todo", "yauth"] },
	});
	assert.equal(yauth.ok, true);
	assert.deepEqual(yauth.item.labels, ["todo", "yauth"]);
	// …and taking one off is the same patch with the label left out
	const untagged = call(root, "update", {
		project: "beta",
		number: betaItem.number,
		patch: { labels: ["yauth"] },
	});
	assert.equal(untagged.ok, true);
	assert.deepEqual(untagged.item.labels, ["yauth"]);
});

test("expectedRev: an explicit non-integer is invalid instead of being ignored", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Guarded");

	const requests: Array<[string, Record<string, unknown>]> = [
		["update", { project: "alpha", number: item.number, patch: { title: "Renamed" } }],
		["update", { project: "alpha", number: item.number, patch: { labels: ["state::doing"] } }],
		["archive", { project: "alpha", number: item.number }],
		["delete", { project: "alpha", number: item.number, force: true }],
	];
	for (const [method, params] of requests) {
		for (const expectedRev of ["abc", -1, 1.5, null, Number.NaN]) {
			const result = call(root, method, { ...params, expectedRev });
			assert.equal(result.ok, false, `${method} expectedRev=${String(expectedRev)}`);
			assert.equal(result.code, "invalid", `${method} expectedRev=${String(expectedRev)}`);
			assert.match(result.error, /expectedRev must be a non-negative integer/);
		}
	}
	const unchanged = call(root, "item", { project: "alpha", number: item.number });
	assert.equal(unchanged.view.item.title, "Guarded");
	assert.deepEqual(unchanged.view.item.labels, []);
	assert.equal(unchanged.view.item.archived, undefined);
	assert.equal(unchanged.view.item.rev, item.rev);

	// a valid expectedRev still works (positive control)
	const ok = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { title: "Renamed" },
		expectedRev: item.rev,
	});
	assert.equal(ok.ok, true);
	assert.equal(ok.item.rev, item.rev + 1);
});

// ---------------------------------------------------------------------------
// Board lists: List Options, `move { list }`, labels on create, `item` lists
// ---------------------------------------------------------------------------

test("item: returns the board's lists, boardColumns and List Options", () => {
	const root = makeRoot();
	register(root, "alpha");
	const created = createItem(root, "alpha", "With lists", { labels: ["state::doing"] });

	const payload = call(root, "item", { project: "alpha", number: created.number });
	assert.equal(payload.ok, true);
	assert.deepEqual(
		payload.lists.map((list: any) => [list.id, list.kind, list.label ?? null, list.name]),
		[
			["open", "open", null, "Open"],
			["state-doing", "label", "state::doing", "Doing"],
			["state-todo", "label", "state::todo", "Todo"],
			["state-idea", "label", "state::idea", "Idea"],
			["state-done", "label", "state::done", "Done"],
		],
		"Closed is hidden by default, so the item view lists no Closed column",
	);
	assert.deepEqual(
		payload.boardColumns.map((column: any) => [column.id, column.canonical, column.done]),
		[
			["open", "open", false],
			["state-doing", "doing", false],
			["state-todo", "todo", false],
			["state-idea", "idea", false],
			["state-done", "done", false],
		],
		"`done` marks the Closed list only: a label list is never a done column",
	);
	assert.deepEqual(payload.listOptions, { showOpenList: true, showClosedList: false });
	// the deprecated legacy columns of the same board are still there
	assert.deepEqual(
		payload.columns.map((column: any) => column.id),
		["doing", "todo", "planning", "idea", "done"],
	);
});

test("project_update: patch.board writes the List Options and the label lists", () => {
	const root = makeRoot();
	register(root, "alpha");
	const before = call(root, "board", { project: "alpha" });
	assert.deepEqual(before.board.listOptions, { showOpenList: true, showClosedList: false });

	const shown = call(root, "project_update", {
		project: "alpha",
		patch: { board: { showClosedList: true } },
	});
	assert.equal(shown.ok, true);
	// a partial board patch merges onto the stored board: the lists survive
	assert.equal(shown.project.board.showClosedList, true);
	assert.equal(shown.project.board.showOpenList, true);
	assert.deepEqual(
		shown.project.board.lists.map((list: any) => list.id),
		["state-doing", "state-todo", "state-idea", "state-done"],
	);
	// persisted on disk (projects.json is what the SSE watcher watches)
	const onDisk = listProjects(root).find((project) => project.id === "alpha");
	assert.equal(onDisk?.board.showClosedList, true);

	const after = call(root, "board", { project: "alpha" });
	assert.deepEqual(after.board.listOptions, { showOpenList: true, showClosedList: true });
	assert.deepEqual(
		after.board.columns.map((column: any) => column.id),
		["open", "state-doing", "state-todo", "state-idea", "state-done", "closed"],
	);

	// a closed item lands in the Closed list, labels untouched
	const item = createItem(root, "alpha", "Old", { labels: ["state::todo"] });
	call(root, "archive", { project: "alpha", number: item.number });
	const board = call(root, "board", { project: "alpha" });
	const closedColumn = board.board.columns.find((column: any) => column.id === "closed");
	assert.equal(closedColumn.kind, "closed");
	assert.equal(closedColumn.done, true);
	assert.deepEqual(
		closedColumn.items.map((entry: any) => entry.number),
		[item.number],
	);
	assert.deepEqual(closedColumn.items[0].labels, ["state::todo"]);

	// hiding both implicit lists leaves the label lists, counting the hidden closed
	const hidden = call(root, "project_update", {
		project: "alpha",
		patch: { board: { showOpenList: false, showClosedList: false } },
	});
	assert.equal(hidden.ok, true);
	const hiddenBoard = call(root, "board", { project: "alpha" });
	assert.deepEqual(hiddenBoard.board.listOptions, { showOpenList: false, showClosedList: false });
	assert.deepEqual(
		hiddenBoard.board.columns.map((column: any) => column.id),
		["state-doing", "state-todo", "state-idea", "state-done"],
	);
	assert.equal(hiddenBoard.board.columns.find((column: any) => column.id === "state-todo").closed, 1);

	// an unrelated patch field never resets the board config
	const renamed = call(root, "project_update", { project: "alpha", patch: { name: "Alpha 2" } });
	assert.equal(renamed.ok, true);
	assert.deepEqual(renamed.project.board, hidden.project.board);
});

test("project_update: patch.board.lists: [] is passed through — the last list can go", () => {
	const root = makeRoot();
	register(root, "alpha");
	createItem(root, "alpha", "Bare");

	const one = call(root, "project_update", { project: "alpha", patch: { board: { lists: ["state::doing"] } } });
	assert.equal(one.ok, true);
	assert.deepEqual(one.project.board.lists.map((list: any) => list.id), ["state-doing"]);

	// RPC `patch.board.lists: []` — the same write the web Remove list makes for
	// the last list: 0 label lists, Open/Closed stay
	const emptied = call(root, "project_update", { project: "alpha", patch: { board: { lists: [] } } });
	assert.equal(emptied.ok, true, JSON.stringify(emptied));
	assert.deepEqual(emptied.project.board.lists, []);
	assert.equal(emptied.project.board.showOpenList, true, "the List Options are untouched");
	assert.deepEqual(
		listProjects(root).find((project) => project.id === "alpha")?.board.lists,
		[],
		"the empty list config is persisted, not re-derived",
	);
	// the board renders Open alone and the empty config survives the read
	const board = call(root, "board", { project: "alpha" });
	assert.deepEqual(board.board.columns.map((column: any) => column.id), ["open"]);
	assert.equal(board.board.columns[0].items.length, 1);

	// adding a list back works from the empty config
	const added = call(root, "project_update", { project: "alpha", patch: { board: { lists: ["state::todo"] } } });
	assert.equal(added.ok, true);
	assert.deepEqual(added.project.board.lists.map((list: any) => list.id), ["state-todo"]);
	const boardAdded = call(root, "board", { project: "alpha" });
	assert.deepEqual(boardAdded.board.columns.map((column: any) => column.id), ["open", "state-todo"]);

	// with Open hidden the label-less item is counted so the web can say so
	call(root, "project_update", { project: "alpha", patch: { board: { showOpenList: false } } });
	const noOpen = call(root, "board", { project: "alpha" });
	assert.equal(noOpen.board.hiddenUnlabeled, 1, "the count reaches the web payload");
});

test("update: a drop onto any label list is a labels patch, and close/reopen is the archive flag", () => {
	const root = makeRoot();
	register(root, "alpha");
	const patched = call(root, "project_update", {
		project: "alpha",
		patch: {
			board: {
				lists: [
					{ id: "state-doing", kind: "label", label: "state::doing" },
					{ id: "state-todo", kind: "label", label: "state::todo" },
					{ id: "state-idea", kind: "label", label: "state::idea" },
					{ id: "state-done", kind: "label", label: "state::done" },
					{ id: "priority-high", kind: "label", label: "priority::high" },
					{ id: "yauth", kind: "label", label: "yauth" },
				],
			},
		},
	});
	assert.equal(patched.ok, true);
	const item = createItem(root, "alpha", "Card");

	// a state list replaces the state label (same scope, exclusive)
	const doing = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { labels: ["state::doing"] },
	});
	assert.equal(doing.ok, true);
	assert.deepEqual(doing.item.labels, ["state::doing"]);
	assert.equal("status" in doing.item, false, "no derived status on the item");
	assert.equal(doing.item.closedAt, null);

	// a label list of another scope adds its label and leaves the state alone
	const high = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { labels: ["state::doing", "priority::high"] },
	});
	assert.equal(high.ok, true);
	assert.deepEqual(high.item.labels, ["state::doing", "priority::high"]);

	// any plain label (`yauth`) is a list of its own: the same patch, no state involved
	const yauth = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { labels: ["yauth"] },
	});
	assert.equal(yauth.ok, true);
	assert.deepEqual(yauth.item.labels, ["yauth"], "dropping the state label leaves the plain one");
	// …and the board renders a column for it
	const board = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		board.board.columns.find((column: any) => column.id === "yauth").items.map((entry: any) => entry.number),
		[item.number],
	);

	// the same patch again changes nothing (no rev bump)
	const noop = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { labels: ["yauth"] },
	});
	assert.equal(noop.ok, true);
	assert.equal(noop.item.rev, yauth.item.rev);

	// close: archived + closedAt, labels kept
	const closed = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { archived: true },
	});
	assert.equal(closed.ok, true);
	assert.equal(closed.item.archived, true);
	assert.equal(typeof closed.item.closedAt, "number");
	assert.deepEqual(closed.item.labels, ["yauth"]);

	// reopen: archived gone, closedAt cleared, labels kept
	const reopened = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { archived: false },
	});
	assert.equal(reopened.ok, true);
	assert.equal(reopened.item.archived, undefined);
	assert.equal(reopened.item.closedAt, null);
	assert.deepEqual(reopened.item.labels, ["yauth"]);

	// a closed card dropped onto ANY label list is reopened by the same patch (the
	// UI sends `labels` + `archived: false`: a label patch alone never reopens)
	call(root, "update", { project: "alpha", number: item.number, patch: { archived: true } });
	const back = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { labels: ["state::idea"], archived: false },
	});
	assert.equal(back.ok, true);
	assert.equal(back.item.archived, undefined);
	assert.deepEqual(back.item.labels, ["state::idea"]);
	// …and the item shows up in the reopened list
	const idea = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		idea.board.columns.find((column: any) => column.id === "state-idea").items.map((entry: any) => entry.number),
		[item.number],
	);

	const withStatus = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { archived: true, status: "todo" },
	});
	assert.equal(withStatus.ok, false);
	assert.equal(withStatus.code, "invalid");
	assert.match(withStatus.error, /status was removed/);
	assert.equal(call(root, "update", { project: "alpha", number: item.number, patch: {} }).code, "invalid");

	// a stale rev conflicts
	const stale = call(root, "update", {
		project: "alpha",
		number: item.number,
		patch: { archived: true },
		expectedRev: item.rev,
	});
	assert.equal(stale.ok, false);
	assert.equal(stale.code, "conflict");
});

test("create: labels only — no state is forced and `status` is refused", () => {
	const root = makeRoot();
	register(root, "alpha");
	// a label-less item stays label-less: it shows up in the Open list only
	const plain = createItem(root, "alpha", "Plain");
	assert.deepEqual(plain.labels, []);
	assert.equal("status" in plain, false);

	const byLabel = createItem(root, "alpha", "By label", { labels: ["state::done", "web"] });
	assert.deepEqual(byLabel.labels, ["state::done", "web"]);
	assert.equal(byLabel.closedAt, null, "state::done never closes an item");

	// scoped labels stay exclusive on create (the last label of a scope wins)
	const both = call(root, "create", {
		project: "alpha",
		title: "Both",
		labels: ["state::todo", "state::doing", "web"],
	});
	assert.equal(both.ok, true);
	assert.deepEqual(both.item.labels, ["state::doing", "web"]);
	assert.equal(typeof both.note, "string");

	// `status` on create is an invalid request, and `update` refuses it as well
	const refused = call(root, "create", { project: "alpha", title: "Old", status: "todo" });
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "invalid");
	assert.match(refused.error, /status was removed/);
	const patched = call(root, "update", {
		project: "alpha",
		number: plain.number,
		patch: { status: "doing" },
	});
	assert.equal(patched.ok, false);
	assert.equal(patched.code, "invalid");
	assert.match(patched.error, /status was removed/);
	// …and the item is untouched
	const view = call(root, "item", { project: "alpha", number: plain.number });
	assert.deepEqual(view.view.item.labels, []);
});

test("item: `done` marks the Closed list only — a label list is never a done column", () => {
	const root = makeRoot();
	register(root, "alpha");
	const patched = call(root, "project_update", {
		project: "alpha",
		patch: {
			board: {
				lists: [
					{ id: "state-doing", kind: "label", label: "state::doing" },
					{ id: "state-todo", kind: "label", label: "state::todo" },
					{ id: "state-done", kind: "label", label: "state::done" },
				],
			},
		},
	});
	assert.equal(patched.ok, true, JSON.stringify(patched));
	const item = createItem(root, "alpha", "Done-ish", { labels: ["state::done"] });

	const payload = call(root, "item", { project: "alpha", number: item.number });
	assert.equal(payload.ok, true);
	const doneColumn = payload.boardColumns.find((column: any) => column.id === "state-done");
	assert.equal(doneColumn.label, "state::done");
	assert.equal(doneColumn.done, false, "a label list named `state::done` is an ordinary label list");
	// the board view agrees with the item payload
	const board = call(root, "board", { project: "alpha" });
	const viewColumn = board.board.columns.find((column: any) => column.id === "state-done");
	assert.equal(viewColumn.done, false);
	assert.equal(viewColumn.done, doneColumn.done);
	assert.equal(payload.boardColumns.find((column: any) => column.id === "state-todo").done, false);
	assert.equal(payload.boardColumns.find((column: any) => column.id === "open").done, false);
	// Closed is the one done column: shown when the List Options ask for it
	const closed = call(root, "project_update", { project: "alpha", patch: { board: { showClosedList: true } } });
	assert.equal(closed.ok, true);
	const withClosed = call(root, "item", { project: "alpha", number: item.number });
	assert.equal(withClosed.boardColumns.find((column: any) => column.id === "closed").done, true);
	const closedBoard = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		closedBoard.board.columns.filter((column: any) => column.done).map((column: any) => column.id),
		["closed"],
		"Closed is the only done column on the board",
	);
});
