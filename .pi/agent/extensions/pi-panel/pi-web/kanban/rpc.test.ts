import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { humanActor } from "../../kanban/model.ts";
import { createProject, listProjects } from "../../kanban/projects.ts";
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

function register(root: string, id: string, paths: string[] = []): void {
	const result = createProject({ id, name: id, paths }, root);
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

test("board: project scope returns the board's columns, pools, projects and actor", () => {
	const root = makeRoot();
	register(root, "alpha", []);
	const first = createItem(root, "alpha", "First task", { labels: ["web"], assignees: ["agent:bob"] });
	createItem(root, "alpha", "Second task", { status: "doing" });

	const payload = call(root, "board", { scope: "project", project: "alpha" });
	assert.equal(payload.ok, true);
	assert.equal(payload.scope, "project");
	assert.equal(payload.project, "alpha");
	assert.equal(payload.actor.id, "human:tester");
	assert.equal(payload.actor.kind, "human");
	assert.deepEqual(
		payload.board.columns.map((column: any) => column.id),
		["doing", "todo", "planning", "idea", "done"],
	);
	const todo = payload.board.columns.find((column: any) => column.id === "todo");
	assert.deepEqual(
		todo.items.map((item: any) => item.number),
		[first.number],
		"only the todo item is in the todo column",
	);
	assert.equal(todo.items[0].id, `alpha#${first.number}`);
	assert.deepEqual(payload.labels, ["web"]);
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
	assert.deepEqual(payload.board.columns, []);
	assert.deepEqual(payload.projects, []);

	// an explicit `scope: "project"` without a project is still empty, not invented
	const asked = call(root, "board", { scope: "project" });
	assert.equal(asked.ok, true);
	assert.equal(asked.project, null);
	assert.deepEqual(asked.board.columns, []);
});

test("board: global scope groups every registered project by canonical column", () => {
	const root = makeRoot();
	register(root, "alpha");
	register(root, "beta");
	createItem(root, "alpha", "Alpha todo");
	const betaDoing = createItem(root, "beta", "Beta doing", { status: "doing" });

	const payload = call(root, "board", { scope: "all" });
	assert.equal(payload.ok, true);
	assert.equal(payload.scope, "all");
	assert.equal(payload.project, null);
	assert.equal(payload.board.all, true);
	const doing = payload.board.columns.find((column: any) => column.id === "doing");
	assert.equal(doing.items.length, 1);
	assert.equal(doing.items[0].number, betaDoing.number);
	assert.equal(doing.items[0].project, "beta");
});

test("board: filters narrow items but keep the full label/assignee pools", () => {
	const root = makeRoot();
	register(root, "alpha");
	createItem(root, "alpha", "Fix the frobnicator", { labels: ["bug"], assignees: ["agent:bob"] });
	createItem(root, "alpha", "Write docs", { labels: ["docs"], assignees: ["agent:alice"] });

	const search = call(root, "board", { project: "alpha", filter: { q: "frob" } });
	const titles = search.board.columns.flatMap((column: any) => column.items.map((item: any) => item.title));
	assert.deepEqual(titles, ["Fix the frobnicator"]);
	assert.deepEqual(search.labels, ["bug", "docs"]);
	assert.deepEqual(search.assignees, ["agent:alice", "agent:bob"]);

	const byAssignee = call(root, "board", { project: "alpha", filter: { assignee: "agent:alice" } });
	const aliceTitles = byAssignee.board.columns.flatMap((column: any) =>
		column.items.map((item: any) => item.title),
	);
	assert.deepEqual(aliceTitles, ["Write docs"]);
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

	// the project's columns are the board's columns
	const item = createItem(root, "yvault", "On the custom board");
	const moved = call(root, "move", { project: "yvault", number: item.number, status: "doing" });
	assert.equal(moved.ok, true);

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
	createItem(root, "repo", "In the repo project");

	const payload = call(root, "board", { project: "repo" });
	assert.equal(payload.scope, "project");
	assert.equal(payload.project, "repo");
	const items = payload.board.columns.flatMap((column: any) => column.items);
	assert.deepEqual(
		items.map((item: any) => item.title),
		["In the repo project"],
	);

	const global = call(root, "board", {});
	assert.equal(global.scope, "all");
	assert.equal(global.project, null);
	assert.equal(global.board.all, true);
	assert.equal(global.board.columns.flatMap((column: any) => column.items).length, 1);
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
	assert.deepEqual(payload.childItems, [{ number: child.number, title: "Child", status: "todo" }]);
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
		status: "todo",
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
		status: "doing",
		weight: 3,
		dueDate: "2030-01-02",
		assignees: ["human:tester"],
		labels: ["web"],
	});
	assert.equal(created.ok, true);
	assert.equal(created.item.createdBy.id, "human:tester");
	assert.equal(created.item.status, "doing");
	assert.equal(created.item.weight, 3);
	assert.equal(created.item.dueDate, "2030-01-02");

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

test("move: status + order, and a stale rev conflicts", () => {
	const root = makeRoot();
	register(root, "alpha");
	const first = createItem(root, "alpha", "First", { status: "todo" });
	const second = createItem(root, "alpha", "Second", { status: "todo" });

	const moved = call(root, "move", {
		project: "alpha",
		number: second.number,
		status: "todo",
		order: first.order - 1024,
		expectedRev: second.rev,
	});
	assert.equal(moved.ok, true);
	assert.equal(moved.item.status, "todo");
	assert.equal(moved.item.order < first.order, true);

	const toDone = call(root, "move", { project: "alpha", number: first.number, status: "done" });
	assert.equal(toDone.ok, true);
	assert.equal(toDone.item.status, "done");
	assert.equal(typeof toDone.item.closedAt, "number");

	const stale = call(root, "move", {
		project: "alpha",
		number: first.number,
		status: "todo",
		expectedRev: first.rev,
	});
	assert.equal(stale.ok, false);
	assert.equal(stale.code, "conflict");
	assert.equal(stale.current.status, "done");

	assert.equal(call(root, "move", { project: "alpha", number: first.number }).code, "invalid");
});

test("move: an item dropped before the first entry lands first, before the tail lands last", () => {
	const root = makeRoot();
	register(root, "alpha");
	const a = createItem(root, "alpha", "A", { status: "todo" });
	const b = createItem(root, "alpha", "B", { status: "todo" });
	const c = createItem(root, "alpha", "C", { status: "todo" });

	call(root, "move", { project: "alpha", number: c.number, status: "todo", order: a.order - 1048576 });
	call(root, "move", { project: "alpha", number: a.number, status: "todo", order: b.order + 1048576 });
	const payload = call(root, "board", { project: "alpha" });
	const todo = payload.board.columns.find((column: any) => column.id === "todo");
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
	const item = createItem(root, "alpha", "Old");

	const archived = call(root, "archive", { project: "alpha", number: item.number });
	assert.equal(archived.ok, true);
	assert.equal(archived.item.archived, true);
	const hidden = call(root, "board", { project: "alpha" });
	assert.deepEqual(
		hidden.board.columns.flatMap((column: any) => column.items),
		[],
	);
	const withArchived = call(root, "board", { project: "alpha", filter: { includeArchived: true } });
	assert.equal(withArchived.board.columns.flatMap((column: any) => column.items).length, 1);

	const restored = call(root, "archive", { project: "alpha", number: item.number, archived: false });
	assert.equal(restored.ok, true);
	assert.equal(restored.item.archived, undefined);
	const visible = call(root, "board", { project: "alpha" });
	assert.equal(visible.board.columns.flatMap((column: any) => column.items).length, 1);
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
	const item = createItem(root, "alpha", "Done and closed");
	const commented = call(root, "comment", { project: "alpha", number: item.number, body: "one" });
	assert.equal(commented.ok, true);
	call(root, "comment", { project: "alpha", number: item.number, body: "two" });
	const closed = call(root, "archive", { project: "alpha", number: item.number });
	assert.equal(closed.ok, true);
	assert.equal(closed.item.archived, true);

	// hidden from the board but still listed with includeArchived
	assert.deepEqual(
		call(root, "board", { project: "alpha" }).board.columns.flatMap((column: any) => column.items),
		[],
	);
	const withArchived = call(root, "board", { project: "alpha", filter: { includeArchived: true } });
	assert.equal(withArchived.board.columns.flatMap((column: any) => column.items).length, 1);
	assert.equal(withArchived.board.columns[1].closed, undefined, "no closed count when they are shown");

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
	assert.equal(board.project, "other");

	const registered = handleKanbanRpc(
		"create",
		{ project: "other", title: "registered by hand", autoRegister: true },
		deps(root),
	);
	assert.equal(registered.ok, false, "autoRegister is not an escape hatch any more");
	assert.equal(listProjects(root).some((project) => project.id === "other"), false);
});

test("move: the target status must be a column of the project's board", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Move me");

	const refused = call(root, "move", { project: "alpha", number: item.number, status: "nope" });
	assert.equal(refused.ok, false);
	assert.equal(refused.code, "invalid");
	assert.match(refused.error, /unknown status "nope" for alpha; columns: doing, todo, planning, idea, done/);
	const unchanged = call(root, "item", { project: "alpha", number: item.number });
	assert.equal(unchanged.view.item.status, "todo");
	assert.equal(unchanged.view.item.rev, item.rev);

	// a project's own columns are what counts, not the five defaults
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
	const badDefault = call(root, "move", { project: "beta", number: betaItem.number, status: "todo" });
	assert.equal(badDefault.ok, false);
	assert.equal(badDefault.code, "invalid");
	assert.match(badDefault.error, /unknown status "todo" for beta; columns: backlog/);
	const good = call(root, "move", { project: "beta", number: betaItem.number, status: "backlog" });
	assert.equal(good.ok, true);
});

test("expectedRev: an explicit non-integer is invalid instead of being ignored", () => {
	const root = makeRoot();
	register(root, "alpha");
	const item = createItem(root, "alpha", "Guarded");

	const requests: Array<[string, Record<string, unknown>]> = [
		["update", { project: "alpha", number: item.number, patch: { title: "Renamed" } }],
		["move", { project: "alpha", number: item.number, status: "doing" }],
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
	assert.equal(unchanged.view.item.status, "todo");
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
