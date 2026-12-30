import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { humanActor } from "../../kanban/model.ts";
import { ensureProject, readProjects } from "../../kanban/projects.ts";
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
	return { root, actor: ACTOR, autoRegisterProjects: false, ...extra };
}

function call(root: string, method: string, params: unknown, extra: Partial<KanbanRpcDeps> = {}): any {
	return handleKanbanRpc(method, params, deps(root, extra));
}

function register(root: string, id: string, paths: string[] = []): void {
	const result = ensureProject({ id, name: id, paths }, root);
	assert.equal(result.ok, true, `ensureProject failed: ${JSON.stringify(result)}`);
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
	assert.deepEqual(payload.current, { cwd: null, projectId: null });
});

test("board: no project registered yet yields an empty board, not a failure", () => {
	const root = makeRoot();
	const payload = call(root, "board", { scope: "project" });
	assert.equal(payload.ok, true);
	assert.equal(payload.project, null);
	assert.deepEqual(payload.board.columns, []);
	assert.deepEqual(payload.projects, []);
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

test("projects: cwd resolves to its registered project; unknown cwd auto-registers only when allowed", () => {
	const root = makeRoot();
	const repo = join(root, "repo");
	const inner = join(repo, "packages", "app");
	mkdirSync(inner, { recursive: true });
	register(root, "repo", [repo]);

	const matched = call(root, "projects", { cwd: inner });
	assert.equal(matched.ok, true);
	assert.equal(matched.current.projectId, "repo");
	assert.equal(matched.current.cwd, inner);
	assert.equal(matched.created, false);

	const other = join(root, "other");
	mkdirSync(other, { recursive: true });
	const noAuto = call(root, "projects", { cwd: other });
	assert.equal(noAuto.current.projectId, null);
	assert.equal(readProjects(root).some((project) => project.id === "other"), false);

	const withAuto = call(root, "projects", { cwd: other }, { autoRegisterProjects: true });
	assert.equal(withAuto.current.projectId, "other");
	assert.equal(withAuto.created, true);
	assert.equal(readProjects(root).some((project) => project.id === "other"), true);

	// a relative cwd is ignored, never resolved against the daemon's own cwd
	const relative = call(root, "projects", { cwd: "repo/packages" });
	assert.equal(relative.current.cwd, null);
	assert.equal(relative.current.projectId, null);
});

test("projects: auto-registration records the git repository, so another checkout of it matches", () => {
	const root = makeRoot();
	const repo = join(root, "main-repo");
	mkdirSync(join(repo, ".git"), { recursive: true });
	const worktree = join(root, "linked-worktree");
	const gitDir = join(repo, ".git", "worktrees", "wt");
	mkdirSync(gitDir, { recursive: true });
	writeFileSync(join(gitDir, "commondir"), "../..\n");
	mkdirSync(worktree, { recursive: true });
	writeFileSync(join(worktree, ".git"), `gitdir: ${gitDir}\n`);

	const registered = call(root, "projects", { cwd: repo }, { autoRegisterProjects: true });
	assert.equal(registered.ok, true);
	assert.equal(registered.created, true);
	const project = readProjects(root).find((entry) => entry.id === registered.current.projectId);
	assert.equal(project?.repos.length, 1);
	assert.equal(project?.repos[0].path, repo);

	// a linked worktree of the same repository resolves without registering again
	const matched = call(root, "projects", { cwd: worktree }, { autoRegisterProjects: true });
	assert.equal(matched.current.projectId, registered.current.projectId);
	assert.equal(matched.created, false);
	assert.equal(readProjects(root).length, 1);
});

test("projects: a project-level .pi/pi-panel.json hints the registered id and name", () => {
	const root = makeRoot();
	const projectDir = join(root, "hinted");
	mkdirSync(join(projectDir, ".pi"), { recursive: true });
	writeFileSync(
		join(projectDir, ".pi", "pi-panel.json"),
		JSON.stringify({ kanban: { id: "Custom Id", name: "Custom Name" } }),
	);
	const registered = call(root, "projects", { cwd: projectDir }, { autoRegisterProjects: true });
	assert.equal(registered.current.projectId, "custom-id");
	assert.equal(registered.projects[0].name, "Custom Name");
});

test("board: cwd selects the cwd's project when no project is named", () => {
	const root = makeRoot();
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });
	register(root, "first");
	register(root, "repo", [repo]);
	createItem(root, "repo", "In the repo project");

	const payload = call(root, "board", { cwd: repo });
	assert.equal(payload.project, "repo");
	assert.equal(payload.current.projectId, "repo");
	const items = payload.board.columns.flatMap((column: any) => column.items);
	assert.deepEqual(
		items.map((item: any) => item.title),
		["In the repo project"],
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
	// create refuses the project unless the caller explicitly asks to auto-register
	const unregistered = handleKanbanRpc("create", { project: "other", title: "x" }, deps(root));
	assert.equal(unregistered.ok, false);
	assert.equal(unregistered.code, "not-found");
	assert.match(unregistered.error, /no kanban project "other"/);
	assert.equal(readProjects(root).some((project) => project.id === "other"), false);
	const board = handleKanbanRpc("board", { project: "other" }, deps(root));
	assert.equal(board.ok, true);
	assert.deepEqual(board.board.columns, [], "an unknown project gets no invented default columns");
	assert.equal(board.project, "other");

	const registered = handleKanbanRpc(
		"create",
		{ project: "other", title: "registered by hand", autoRegister: true },
		deps(root),
	);
	assert.equal(registered.ok, true);
	assert.equal(readProjects(root).some((project) => project.id === "other"), true);
	const boardAfter = handleKanbanRpc("board", { project: "other" }, deps(root));
	assert.equal(boardAfter.ok, true);
	assert.equal(boardAfter.board.columns.flatMap((column: any) => column.items).length, 1);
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
	const custom = ensureProject(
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
