import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	closeSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import {
	canonicalDir,
	countProjectItems,
	createProject,
	deleteProject,
	findProject,
	listProjects,
	normalizeRemoteUrl,
	readGlobalBoard,
	readProjectsFile,
	resolveColumns,
	updateGlobalBoard,
	updateProject,
	writeProjectsFile,
} from "./projects.ts";
import { defaultBoardConfig, defaultColumns, type KanbanProject } from "./model.ts";
import { boardPaths, projectsFilePath, projectsLockPath, resolveKanbanDir, sleepSync } from "./io.ts";
import { readBoardItems } from "./store.ts";

const tempDirs: string[] = [];

function makeDir(prefix = "pi-kanban-projects-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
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

function project(id: string, overrides: Partial<KanbanProject> = {}): KanbanProject {
	return {
		id,
		name: id,
		repos: [],
		paths: [],
		columns: defaultColumns(),
		board: defaultBoardConfig(),
		labels: [],
		createdAt: 1,
		updatedAt: 1,
		...overrides,
	};
}

/** A board with one item file, so delete has something to protect. */
function seedBoard(root: string, id: string, items = 1): void {
	const paths = boardPaths(root, id);
	mkdirSync(paths.itemsDir, { recursive: true });
	for (let number = 1; number <= items; number += 1) {
		writeFileSync(
			join(paths.itemsDir, `${number}.json`),
			JSON.stringify({ title: `item ${number}`, status: "todo", order: number * 1048576 }),
		);
	}
}

test("normalizeRemoteUrl folds every spelling of one repository together", () => {
	const cases: Array<[string, string]> = [
		["git@github.com:Owner/Repo.git", "github.com/owner/repo"],
		["git@github.com:Owner/Repo", "github.com/owner/repo"],
		["https://github.com/owner/repo.git", "github.com/owner/repo"],
		["https://user:token@github.com/owner/repo.git", "github.com/owner/repo"],
		["http://github.com/owner/repo/", "github.com/owner/repo"],
		["ssh://git@github.com:22/owner/repo.git", "github.com/owner/repo"],
		["ssh://git@github.com/owner/repo", "github.com/owner/repo"],
		["git://github.com/owner/repo.git", "github.com/owner/repo"],
		["  HTTPS://GitHub.com/Owner/Repo.GIT  ", "github.com/owner/repo"],
		["/srv/git/repo.git", "srv/git/repo"],
	];
	for (const [input, expected] of cases) {
		assert.equal(normalizeRemoteUrl(input), expected, input);
	}
	assert.equal(normalizeRemoteUrl("   "), "");
});

test("canonicalDir resolves symlinks and keeps a missing path normalised", () => {
	const root = makeDir();
	const real = join(root, "real");
	const link = join(root, "link");
	mkdirSync(join(real, "sub"), { recursive: true });
	symlinkSync(real, link);
	assert.equal(canonicalDir(join(link, "sub")), canonicalDir(join(real, "sub")));
	assert.equal(canonicalDir(join(root, "a", "..", "a")), canonicalDir(join(root, "a")));
	assert.equal(canonicalDir(join(root, "missing", "file")), join(canonicalDir(root), "missing", "file"));
});

test("resolveColumns: declared columns, else the five defaults", () => {
	assert.deepEqual(resolveColumns(undefined), defaultColumns());
	assert.deepEqual(resolveColumns(project("x", { columns: [] })), defaultColumns());
	assert.deepEqual(resolveColumns(project("x", { columns: [{ id: "" } as never] })), defaultColumns());
	const custom = resolveColumns(
		project("x", {
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipped", name: "Shipped", canonical: "done", done: true },
				{ id: "blocked", name: "Blocked", canonical: "blocked", done: false },
			],
		}),
	);
	assert.deepEqual(
		custom.map((column) => [column.id, column.canonical, column.done]),
		[
			["backlog", "todo", false],
			["shipped", "done", true],
			["blocked", "blocked", false],
		],
	);
});

test("createProject registers a project with name, id, repos, paths, columns and labels", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const workspace = join(root, "workspace");
	mkdirSync(workspace, { recursive: true });

	const created = createProject(
		{
			name: "Yvault",
			description: "the yvault family",
			repos: ["https://github.com/owner/repo.git", { remote: "https://github.com/owner/repo" }, workspace],
			paths: [workspace, workspace],
			labels: ["bug", "bug", "feat"],
			now: 1000,
		},
		store,
	);
	assert.equal(created.ok, true);
	assert.ok(created.ok);
	assert.equal(created.project.id, "yvault");
	assert.equal(created.project.name, "Yvault");
	assert.equal(created.project.description, "the yvault family");
	// both spellings of one remote collapse; a plain path becomes a repo path
	assert.deepEqual(created.project.repos, [
		{ remote: "https://github.com/owner/repo" },
		{ path: canonicalDir(workspace) },
	]);
	assert.deepEqual(created.project.paths, [canonicalDir(workspace)]);
	// the pool is the caller's labels only — no label name is seeded into a project
	assert.deepEqual(created.project.labels, ["bug", "feat"]);
	assert.deepEqual(created.project.columns, defaultColumns());
	// a project created without columns gets the empty default board: Open/Closed only
	assert.deepEqual(created.project.board.lists, [], "a new project seeds no label list");
	assert.deepEqual(created.project.board, defaultBoardConfig(), "the default board is plain data");
	assert.equal(created.project.board.showOpenList, true);
	assert.equal(created.project.board.showClosedList, false);
	assert.equal(created.project.createdAt, 1000);
	assert.equal(created.project.updatedAt, 1000);

	// the registry file is a v1 projects.json with the project inside
	assert.equal(existsSync(projectsFilePath(store)), true);
	const raw = JSON.parse(readFileSync(projectsFilePath(store), "utf8"));
	assert.equal(raw.v, 1);
	assert.equal(raw.projects.length, 1);
	assert.equal(raw.projects[0].id, "yvault");

	assert.deepEqual(
		listProjects(store).map((entry) => entry.id),
		["yvault"],
	);
	assert.equal(findProject(store, "yvault")?.name, "Yvault");
	assert.equal(findProject(store, "nope"), undefined);
});

test("createProject requires a name and keeps an explicit id unique", () => {
	const root = makeDir();
	const store = join(root, "kanban");

	const nameless = createProject({ name: "   " }, store);
	assert.equal(nameless.ok, false);
	assert.equal(nameless.ok === false && nameless.error.code, "invalid");
	assert.deepEqual(listProjects(store), []);

	const explicit = createProject({ name: "Yvault", id: "YV", now: 10 }, store);
	assert.equal(explicit.ok === true && explicit.project.id, "yv");

	const duplicate = createProject({ name: "Other", id: "yv" }, store);
	assert.equal(duplicate.ok, false);
	assert.equal(duplicate.ok === false && duplicate.error.code, "conflict");
	assert.match(duplicate.ok === false ? duplicate.error.message : "", /already exists/);
	assert.equal(listProjects(store).length, 1);

	// a name-derived id never collides: it gets a -2 suffix instead
	const second = createProject({ name: "Yvault" }, store);
	assert.equal(second.ok === true && second.project.id, "yvault");
	const third = createProject({ name: "Yvault" }, store);
	assert.equal(third.ok === true && third.project.id, "yvault-2");
	assert.equal(listProjects(store).length, 3);
});

test("createProject stores custom columns and falls back to the defaults", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const custom = createProject(
		{
			name: "Custom",
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipped", name: "Shipped", canonical: "done", done: true },
			],
		},
		store,
	);
	assert.equal(custom.ok, true);
	assert.deepEqual(
		listProjects(store)[0].columns.map((column) => column.id),
		["backlog", "shipped"],
	);
	assert.deepEqual(resolveColumns(listProjects(store)[0]).map((column) => column.canonical), [
		"todo",
		"done",
	]);

	const defaults = createProject({ name: "Defaults", columns: [{ id: "" } as never] }, store);
	assert.equal(defaults.ok, true);
	assert.deepEqual(findProject(store, "defaults")?.columns, defaultColumns());
});

test("updateProject patches only the fields it is given, without churn", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const other = join(root, "other");
	mkdirSync(other, { recursive: true });
	createProject(
		{ name: "Yvault", id: "yvault", description: "old", paths: [root], labels: ["a"], now: 1000 },
		store,
	);

	const renamed = updateProject("yvault", { name: "Yvault family", now: 2000 }, store);
	assert.equal(renamed.ok, true);
	assert.ok(renamed.ok);
	assert.equal(renamed.project.name, "Yvault family");
	assert.equal(renamed.project.description, "old", "an absent field is left alone");
	assert.equal(renamed.project.updatedAt, 2000);

	// repos/paths/labels/columns replace their list wholesale
	const replaced = updateProject(
		"yvault",
		{
			repos: ["git@github.com:owner/app.git"],
			paths: [other],
			labels: ["x", "x", "y"],
			columns: [
				{ id: "todo", name: "Todo", canonical: "todo", done: false },
				{ id: "shipped", name: "Shipped", canonical: "done", done: true },
			],
			now: 3000,
		},
		store,
	);
	assert.equal(replaced.ok, true);
	assert.ok(replaced.ok);
	assert.deepEqual(replaced.project.repos, [{ remote: "git@github.com:owner/app.git" }]);
	assert.deepEqual(replaced.project.paths, [canonicalDir(other)]);
	assert.deepEqual(replaced.project.labels, ["x", "y"]);
	assert.deepEqual(resolveColumns(replaced.project).map((column) => column.id), ["todo", "shipped"]);
	assert.equal(replaced.project.description, "old");

	// clearing the description with null or ""
	const cleared = updateProject("yvault", { description: null, now: 4000 }, store);
	assert.equal(cleared.ok === true && cleared.project.description, undefined);
	updateProject("yvault", { description: "back" }, store);
	const clearedAgain = updateProject("yvault", { description: "" }, store);
	assert.equal(clearedAgain.ok === true && clearedAgain.project.description, undefined);

	// an empty column list resets to the five defaults
	const reset = updateProject("yvault", { columns: [], now: 5000 }, store);
	assert.deepEqual(reset.ok === true && reset.project.columns, defaultColumns());

	// a no-op patch neither bumps updatedAt nor rewrites the file
	const before = readFileSync(projectsFilePath(store), "utf8");
	const noop = updateProject("yvault", { name: "Yvault family", now: 9999 }, store);
	assert.equal(noop.ok === true && noop.project.updatedAt, 5000);
	assert.equal(readFileSync(projectsFilePath(store), "utf8"), before);
});

test("createProject keeps the caller's label pool and derives the board from the columns (or the empty one)", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const legacy = createProject(
		{
			name: "Custom",
			labels: ["bug", "state::bug"],
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipping", name: "Shipping", canonical: "done", done: true },
			],
		},
		store,
	);
	assert.equal(legacy.ok, true);
	assert.ok(legacy.ok);
	assert.deepEqual(legacy.project.labels, ["bug", "state::bug"]);
	// the board lists follow the declared columns: each column text is its own
	// plain label column (no `state::` scope is forced onto a legacy column)
	assert.deepEqual(
		legacy.project.board.lists.map((list) => [list.id, list.label, list.name]),
		[
			["todo", "todo", "Todo"],
			["done", "done", "Done"],
		],
	);
	assert.equal(legacy.project.board.showOpenList, true);
	assert.equal(legacy.project.board.showClosedList, false);

	// a project created with neither a board nor columns gets the empty default board
	const seeded = createProject({ name: "Seeded", labels: ["yauth"] }, store);
	assert.equal(seeded.ok, true);
	assert.ok(seeded.ok);
	assert.deepEqual(seeded.project.board, defaultBoardConfig());
	assert.deepEqual(seeded.project.board.lists, [], "no label list is seeded");
	assert.deepEqual(seeded.project.labels, ["yauth"], "the pool is exactly what the caller passed");

	// an explicit board wins over the derived one
	const explicit = createProject(
		{
			name: "Explicit",
			board: {
				lists: ["state::done", "priority::high"],
				showOpenList: false,
				showClosedList: true,
			},
		},
		store,
	);
	assert.equal(explicit.ok, true);
	assert.ok(explicit.ok);
	assert.deepEqual(
		explicit.project.board.lists.map((list) => [list.id, list.label, list.name]),
		[
			["state-done", "state::done", "Done"],
			["priority-high", "priority::high", "High"],
		],
	);
	assert.equal(explicit.project.board.showOpenList, false);
	assert.equal(explicit.project.board.showClosedList, true);
});

test("updateProject patches `board` without resetting the rest, and keeps `columns`", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject(
		{
			name: "Boardy",
			id: "boardy",
			board: { lists: ["state::doing", "state::done", "priority::high"], showOpenList: true },
			now: 1000,
		},
		store,
	);

	// a partial board patch keeps the lists it does not mention
	const closed = updateProject("boardy", { board: { showClosedList: true }, now: 2000 }, store);
	assert.equal(closed.ok, true);
	assert.ok(closed.ok);
	assert.equal(closed.project.board.showClosedList, true);
	assert.equal(closed.project.board.showOpenList, true);
	assert.deepEqual(
		closed.project.board.lists.map((list) => list.label),
		["state::doing", "state::done", "priority::high"],
	);
	assert.deepEqual(closed.project.columns, defaultColumns(), "columns stay untouched");

	// a `board` patch may replace the lists; ids are stable, names are derived in memory
	const relisted = updateProject(
		"boardy",
		{ board: { lists: ["state::idea", "state::todo"] }, now: 3000 },
		store,
	);
	assert.equal(relisted.ok, true);
	assert.ok(relisted.ok);
	assert.deepEqual(
		relisted.project.board.lists.map((list) => [list.id, list.name]),
		[
			["state-idea", "Idea"],
			["state-todo", "Todo"],
		],
	);
	assert.equal(relisted.project.board.showClosedList, true, "an untouched flag keeps its value");

	// the persisted board only stores {id, kind, label?} plus the flags
	const onDisk = JSON.parse(readFileSync(projectsFilePath(store), "utf8")).projects[0].board;
	assert.deepEqual(onDisk, {
		lists: [
			{ id: "state-idea", kind: "label", label: "state::idea" },
			{ id: "state-todo", kind: "label", label: "state::todo" },
		],
		showOpenList: true,
		showClosedList: true,
	});
	assert.deepEqual(onDisk.lists.some((list: Record<string, unknown>) => "name" in list), false);

	// a board patch that changes nothing does not rewrite the file
	const before = readFileSync(projectsFilePath(store), "utf8");
	const noop = updateProject("boardy", { board: { showClosedList: true, showOpenList: true }, now: 9999 }, store);
	assert.equal(noop.ok, true);
	assert.equal(noop.ok === true && noop.project.updatedAt, 3000);
	assert.equal(readFileSync(projectsFilePath(store), "utf8"), before);
});

test("updateProject removes the last label list: an empty `lists` sticks on disk and on read", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject(
		{
			name: "Last one",
			id: "last-one",
			board: { lists: ["state::doing"], showOpenList: true, showClosedList: true },
			now: 1000,
		},
		store,
	);

	// removing the last list sends the whole (now empty) array
	const emptied = updateProject("last-one", { board: { lists: [], now: 2000 } }, store);
	assert.equal(emptied.ok, true, JSON.stringify(emptied));
	assert.ok(emptied.ok);
	assert.deepEqual(emptied.project.board.lists, [], "0 label lists is a valid board config");
	assert.equal(emptied.project.board.showOpenList, true, "the List Options keep their value");
	assert.equal(emptied.project.board.showClosedList, true);

	// the empty list array really lands in projects.json…
	const onDisk = JSON.parse(readFileSync(projectsFilePath(store), "utf8")).projects.find(
		(project: { id: string }) => project.id === "last-one",
	);
	assert.deepEqual(onDisk.board, { lists: [], showOpenList: true, showClosedList: true });
	// …and survives the next read instead of snapping back to the default board
	const read = listProjects(store).find((project) => project.id === "last-one");
	assert.deepEqual(read?.board.lists, []);
	// a patch that does not mention `lists` keeps the empty list config too
	const toggled = updateProject("last-one", { board: { showClosedList: false }, now: 3000 }, store);
	assert.equal(toggled.ok, true);
	assert.ok(toggled.ok);
	assert.deepEqual(toggled.project.board.lists, []);
	assert.equal(toggled.project.board.showClosedList, false);

	// adding a list back works from the empty config
	const back = updateProject("last-one", { board: { lists: ["state::todo"], now: 4000 } }, store);
	assert.equal(back.ok, true);
	assert.ok(back.ok);
	assert.deepEqual(
		back.project.board.lists.map((list) => [list.id, list.label]),
		[["state-todo", "state::todo"]],
	);
});

test("updateProject refuses an unknown project and an empty name", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject({ name: "Yvault", id: "yvault" }, store);

	const missing = updateProject("nope", { name: "x" }, store);
	assert.equal(missing.ok, false);
	assert.equal(missing.ok === false && missing.error.code, "not-found");

	const blank = updateProject("yvault", { name: "  " }, store);
	assert.equal(blank.ok, false);
	assert.equal(blank.ok === false && blank.error.code, "invalid");

	const noId = updateProject("", { name: "x" }, store);
	assert.equal(noId.ok === false && noId.error.code, "invalid");
});

test("deleteProject: not found, empty board deleted, non-empty board needs force and goes to the trash", () => {
	const root = makeDir();
	const store = join(root, "kanban");

	const missing = deleteProject("nope", {}, store);
	assert.equal(missing.ok, false);
	assert.equal(missing.ok === false && missing.error.code, "not-found");

	// a project with no board directory at all: just the entry goes
	createProject({ name: "Empty", id: "empty" }, store);
	const removed = deleteProject("empty", {}, store);
	assert.equal(removed.ok, true);
	assert.ok(removed.ok);
	assert.equal(removed.items, 0);
	assert.equal(removed.trashed, null);
	assert.deepEqual(listProjects(store), []);
	assert.equal(existsSync(boardPaths(store, "empty").boardDir), false);

	// a board without items is deleted outright
	createProject({ name: "DirOnly", id: "dironly" }, store);
	mkdirSync(boardPaths(store, "dironly").commentsDir, { recursive: true });
	const dirOnly = deleteProject("dironly", {}, store);
	assert.equal(dirOnly.ok, true);
	assert.equal(dirOnly.ok === true && dirOnly.trashed, null);
	assert.equal(existsSync(boardPaths(store, "dironly").boardDir), false);

	// a board with items is refused without force — nothing is touched
	createProject({ name: "Busy", id: "busy" }, store);
	seedBoard(store, "busy", 2);
	assert.equal(countProjectItems(store, "busy"), 2);
	const refused = deleteProject("busy", {}, store);
	assert.equal(refused.ok, false);
	assert.equal(refused.ok === false && refused.error.code, "conflict");
	assert.match(refused.ok === false ? refused.error.message : "", /2 items.*force/);
	assert.equal(findProject(store, "busy")?.id, "busy", "the registry entry survives a refused delete");
	assert.equal(existsSync(join(boardPaths(store, "busy").itemsDir, "1.json")), true);

	// with force the board moves to boards/.trash/<id>-<ts>
	const forced = deleteProject("busy", { force: true, now: 7777 }, store);
	assert.equal(forced.ok, true);
	assert.ok(forced.ok);
	assert.equal(forced.items, 2);
	assert.equal(forced.trashed, "boards/.trash/busy-7777");
	assert.equal(findProject(store, "busy"), undefined);
	assert.equal(existsSync(boardPaths(store, "busy").boardDir), false);
	assert.equal(existsSync(join(store, "boards", ".trash", "busy-7777", "items", "1.json")), true);
	assert.equal(existsSync(join(store, "boards", ".trash", "busy-7777", "items", "2.json")), true);
});

test("deleteProject counts broken item files too (they are data as well)", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject({ name: "Broken", id: "broken" }, store);
	const paths = boardPaths(store, "broken");
	mkdirSync(paths.itemsDir, { recursive: true });
	writeFileSync(join(paths.itemsDir, "1.json"), "{ not json");
	writeFileSync(join(paths.itemsDir, "notes.txt"), "not an item");

	assert.equal(countProjectItems(store, "broken"), 1);
	const refused = deleteProject("broken", {}, store);
	assert.equal(refused.ok === false && refused.error.code, "conflict");
	assert.equal(refused.ok === false && refused.error.message.includes("1 item —"), true);
});

/** A lock file owned by nobody: fresh mtime, so it is never treated as stale. */
function holdLock(lockFile: string): string {
	const fd = openSync(lockFile, "wx", 0o600);
	try {
		writeSync(fd, "999999\n");
	} finally {
		closeSync(fd);
	}
	return lockFile;
}

test("deleteProject force twice with the same clock puts both boards in the trash under unique names", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const trash = join(store, "boards", ".trash");

	createProject({ name: "P", id: "p" }, store);
	seedBoard(store, "p", 1);
	const first = deleteProject("p", { force: true, now: 5000 }, store);
	assert.equal(first.ok === true && first.trashed, "boards/.trash/p-5000");

	// the id is free again — a re-created project may be deleted in the same millisecond
	createProject({ name: "P again", id: "p" }, store);
	seedBoard(store, "p", 1);
	const second = deleteProject("p", { force: true, now: 5000 }, store);
	assert.equal(second.ok, true);
	assert.equal(second.ok === true && second.trashed, "boards/.trash/p-5000-2");

	// neither board (nor its item) was dropped
	assert.equal(existsSync(join(trash, "p-5000", "items", "1.json")), true);
	assert.equal(existsSync(join(trash, "p-5000-2", "items", "1.json")), true);
	assert.equal(existsSync(boardPaths(store, "p").boardDir), false);
	assert.equal(findProject(store, "p"), undefined);
});

test("deleteProject fails with lock — board, items and registry entry intact — while the board lock is held", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject({ name: "Busy", id: "busy" }, store);
	seedBoard(store, "busy", 1);
	const paths = boardPaths(store, "busy");
	const held = holdLock(paths.lockFile);

	const started = Date.now();
	const blocked = deleteProject("busy", { force: true, now: 1234 }, store);
	assert.equal(blocked.ok, false);
	assert.equal(blocked.ok === false && blocked.error.code, "lock");
	assert.ok(Date.now() - started >= 50, "the board lock is retried before giving up");
	// nothing was moved, dropped or unregistered
	assert.equal(findProject(store, "busy")?.id, "busy");
	assert.equal(countProjectItems(store, "busy"), 1);
	assert.equal(existsSync(join(paths.itemsDir, "1.json")), true);
	assert.equal(existsSync(join(store, "boards", ".trash")), false);

	rmSync(held, { force: true });
	const forced = deleteProject("busy", { force: true, now: 1234 }, store);
	assert.equal(forced.ok === true && forced.trashed, "boards/.trash/busy-1234");
});

test("deleteProject does not rmSync an empty board while the board lock is held", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject({ name: "Quiet", id: "quiet" }, store);
	mkdirSync(boardPaths(store, "quiet").commentsDir, { recursive: true });
	const held = holdLock(boardPaths(store, "quiet").lockFile);

	const blocked = deleteProject("quiet", {}, store);
	assert.equal(blocked.ok === false && blocked.error.code, "lock");
	assert.equal(findProject(store, "quiet")?.id, "quiet");
	assert.equal(existsSync(boardPaths(store, "quiet").boardDir), true);

	rmSync(held, { force: true });
	const removed = deleteProject("quiet", {}, store);
	assert.equal(removed.ok === true && removed.trashed, null);
	assert.equal(existsSync(boardPaths(store, "quiet").boardDir), false);
});

test("a board that can not be moved to the trash fails the delete instead of being rmSync'ed", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject({ name: "P", id: "p" }, store);
	seedBoard(store, "p", 1);
	// `boards/.trash` is a regular file, so the move can not happen at all
	const blocker = join(store, "boards", ".trash");
	writeFileSync(blocker, "in the way");

	const failed = deleteProject("p", { force: true, now: 9000 }, store);
	assert.equal(failed.ok, false);
	assert.equal(failed.ok === false && failed.error.code, "io");
	assert.match(failed.ok === false ? failed.error.message : "", /still at boards\/p/);
	assert.equal(existsSync(join(boardPaths(store, "p").itemsDir, "1.json")), true);
	assert.equal(findProject(store, "p")?.id, "p");

	rmSync(blocker, { force: true });
	const moved = deleteProject("p", { force: true, now: 9000 }, store);
	assert.equal(moved.ok === true && moved.trashed, "boards/.trash/p-9000");
});

test("deleteProject counts inside the board lock: an item written under the lock is never dropped", async () => {
	const root = makeDir();
	const store = join(root, "kanban");
	createProject({ name: "Race", id: "race" }, store);
	const paths = boardPaths(store, "race");
	mkdirSync(paths.boardDir, { recursive: true });

	// A concurrent writer takes the board lock FIRST and only then creates its
	// item: the count/decision has to happen on the other side of that lock, or
	// the delete would `rmSync` the board (and the new item) as "empty".
	const script = `
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
const boardDir = ${JSON.stringify(paths.boardDir)};
const lock = join(boardDir, ".lock");
const tick = new Int32Array(new SharedArrayBuffer(4));
const fd = openSync(lock, "wx", 0o600);
writeSync(fd, String(process.pid) + "\\n");
closeSync(fd);
Atomics.wait(tick, 0, 0, 40);
mkdirSync(join(boardDir, "items"), { recursive: true });
writeFileSync(join(boardDir, "items", "1.json"), JSON.stringify({ title: "in flight", status: "todo", order: 1048576 }));
Atomics.wait(tick, 0, 0, 60);
if (readFileSync(lock, "utf8").trim() === String(process.pid)) rmSync(lock, { force: true });
`;
	let spawnError: Error | null = null;
	const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
		stdio: ["ignore", "pipe", "pipe"],
	});
	let stderr = "";
	child.stderr.on("data", (chunk) => {
		stderr += String(chunk);
	});
	const exited = new Promise<void>((resolveP, rejectP) => {
		child.on("error", (error) => {
			spawnError = error;
			rejectP(error);
		});
		child.on("exit", (code) => (code === 0 ? resolveP() : rejectP(new Error(`child exited ${code}: ${stderr}`))));
	});
	// wait (synchronously) until the writer owns the board lock
	const deadline = Date.now() + 5000;
	while (!existsSync(paths.lockFile)) {
		if (Date.now() > deadline) throw new Error(`writer never took the board lock: ${stderr}`);
		sleepSync(2);
	}

	const refused = deleteProject("race", {}, store);
	await exited;
	assert.equal(spawnError, null);
	assert.equal(refused.ok, false, JSON.stringify(refused));
	assert.equal(refused.ok === false && refused.error.code, "conflict");
	assert.match(refused.ok === false ? refused.error.message : "", /1 item/);
	// the item the writer created is still there and the project is still registered
	assert.equal(existsSync(join(paths.itemsDir, "1.json")), true);
	assert.equal(findProject(store, "race")?.id, "race");
});

test("project name and description fold onto one line (the projects listing is one line per project)", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const created = createProject(
		{ name: "  Multi\nline\t name  ", id: "multi", description: " first line\n\nsecond\tline " },
		store,
	);
	assert.equal(created.ok, true);
	assert.equal(created.ok === true && created.project.name, "Multi line name");
	assert.equal(created.ok === true && created.project.description, "first line second line");

	const updated = updateProject(
		"multi",
		{ name: "Still\r\none line", description: "a\nb" },
		store,
	);
	assert.equal(updated.ok === true && updated.project.name, "Still one line");
	assert.equal(updated.ok === true && updated.project.description, "a b");
});

test("a paths/repos entry that carries a newline is dropped instead of breaking the one-line listing", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	const created = createProject(
		{
			name: "Lines",
			id: "lines",
			paths: ["/tmp/a\n/tmp/b", "/tmp/ok"],
			repos: ["git@github.com:org/a.git\nbranch", { remote: "git@github.com:org/b.git", branch: "ma\nin" }, "/tmp/c\nrm -rf /"],
		},
		store,
	);
	assert.equal(created.ok, true);
	if (!created.ok) return;
	assert.deepEqual(created.project.paths, ["/tmp/ok"]);
	assert.deepEqual(created.project.repos, [{ remote: "git@github.com:org/b.git" }]);
	// the same rule holds for an update patch
	const updated = updateProject("lines", { paths: ["/tmp/x\r\n/tmp/y"], repos: ["/tmp/d\n/tmp/e"] }, store);
	assert.equal(updated.ok, true);
	assert.equal(updated.ok === true && updated.project.paths.length, 0);
	assert.equal(updated.ok === true && updated.project.repos.length, 0);
});

test("an orphan board directory is kept and re-attached when its id is registered again", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	// a board with items but no registry entry (e.g. an old registry removed by hand)
	seedBoard(store, "orphan", 2);
	assert.equal(findProject(store, "orphan"), undefined);

	const restored = createProject({ name: "Orphan", id: "orphan" }, store);
	assert.equal(restored.ok, true);
	assert.equal(restored.ok === true && restored.project.id, "orphan");
	assert.equal(countProjectItems(store, "orphan"), 2);
	const { items, broken } = readBoardItems(store, "orphan");
	assert.deepEqual(broken, []);
	assert.deepEqual(
		items.map((item) => item.title),
		["item 1", "item 2"],
	);
});

test("listProjects tolerates a corrupt registry and writeProjectsFile normalises", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	mkdirSync(store, { recursive: true });
	writeFileSync(projectsFilePath(store), "{ definitely not json");
	assert.deepEqual(listProjects(store), []);
	assert.deepEqual(readProjectsFile(store), { v: 1, projects: [] });

	createProject({ name: "Recovered", id: "recovered" }, store);
	assert.equal(listProjects(store).length, 1);

	writeProjectsFile(store, {
		v: 1,
		projects: [project("demo", { paths: ["/x"], extra: "dropped" } as Partial<KanbanProject>)],
	});
	const onDisk = JSON.parse(readFileSync(projectsFilePath(store), "utf8"));
	assert.equal(onDisk.v, 1);
	assert.deepEqual(onDisk.projects[0].paths, ["/x"]);
	assert.equal("extra" in onDisk.projects[0], false);
	assert.deepEqual(
		listProjects(store).map((entry) => entry.id),
		["demo"],
	);
});

test("the registry reports a structured lock failure instead of throwing", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	mkdirSync(store, { recursive: true });
	const fd = openSync(projectsLockPath(store), "wx", 0o600);
	writeSync(fd, "999999\n");
	closeSync(fd);
	const blocked = createProject({ name: "Blocked" }, store);
	assert.equal(blocked.ok, false);
	assert.equal(blocked.ok === false && blocked.error.code, "lock");
	assert.equal(existsSync(projectsFilePath(store)), false);
	rmSync(projectsLockPath(store), { force: true });
	assert.equal(createProject({ name: "Blocked" }, store).ok, true);
	// updates and deletes fail the same way while the lock is held
	createProject({ name: "Second", id: "second" }, store);
	const fd2 = openSync(projectsLockPath(store), "wx", 0o600);
	writeSync(fd2, "999999\n");
	closeSync(fd2);
	assert.equal(updateProject("second", { name: "x" }, store).ok, false);
	assert.equal(deleteProject("second", { force: true }, store).ok, false);
	rmSync(projectsLockPath(store), { force: true });
	assert.equal(findProject(store, "second")?.id, "second");
});

test("readGlobalBoard defaults to the empty board and updateGlobalBoard merges partial patches", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	mkdirSync(store, { recursive: true });

	// nothing on disk yet: the empty default board (Open only, no label list)
	assert.deepEqual(readGlobalBoard(store), defaultBoardConfig());
	assert.deepEqual(readGlobalBoard(store), { lists: [], showOpenList: true, showClosedList: false });
	createProject({ name: "Demo", id: "demo" }, store);
	assert.equal("globalBoard" in readProjectsFile(store), false, "a project write invents no global board");
	assert.deepEqual(readGlobalBoard(store), defaultBoardConfig(), "…and the overview still reads the default");

	// a lists patch stores the label lists under their derived ids
	const withLists = updateGlobalBoard(store, { lists: ["state::todo", "priority::high"] });
	assert.equal(withLists.ok, true);
	assert.deepEqual(
		readGlobalBoard(store).lists.map((list) => [list.id, list.label]),
		[
			["state-todo", "state::todo"],
			["priority-high", "priority::high"],
		],
	);

	// a partial patch keeps what it does not mention (the label lists stay)
	assert.equal(updateGlobalBoard(store, { showClosedList: true }).ok, true);
	assert.deepEqual(readGlobalBoard(store), {
		lists: [
			{ id: "state-todo", kind: "label", label: "state::todo", name: "Todo" },
			{ id: "priority-high", kind: "label", label: "priority::high", name: "High" },
		],
		showOpenList: true,
		showClosedList: true,
	});

	// `lists: []` is a value, not an omission: it removes the last list
	assert.equal(updateGlobalBoard(store, { lists: [] }).ok, true);
	assert.deepEqual(readGlobalBoard(store).lists, []);
	assert.equal(readGlobalBoard(store).showClosedList, true, "the other fields keep their value");

	// the registry entries are never touched by a global board patch
	assert.deepEqual(
		listProjects(store).map((project) => project.id),
		["demo"],
	);
	// on disk: {v, projects, globalBoard} — and a global board is never migrated,
	// so no `migratedAt` is stamped
	const onDisk = JSON.parse(readFileSync(projectsFilePath(store), "utf8"));
	assert.deepEqual(Object.keys(onDisk), ["v", "projects", "globalBoard"]);
	assert.equal("migratedAt" in onDisk.globalBoard, false);
});

test("updateGlobalBoard is idempotent and reports a held lock instead of throwing", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	mkdirSync(store, { recursive: true });

	const first = updateGlobalBoard(store, { lists: ["state::todo"] });
	assert.equal(first.ok, true);
	const bytes = readFileSync(projectsFilePath(store), "utf8");
	const second = updateGlobalBoard(store, { lists: ["state::todo"] });
	assert.equal(second.ok, true);
	assert.deepEqual(second.ok && second.globalBoard, first.ok && first.globalBoard);
	assert.equal(readFileSync(projectsFilePath(store), "utf8"), bytes, "an unchanged patch writes nothing");

	const fd = openSync(projectsLockPath(store), "wx", 0o600);
	writeSync(fd, "999999\n");
	closeSync(fd);
	const blocked = updateGlobalBoard(store, { showClosedList: true });
	assert.equal(blocked.ok, false);
	assert.equal(blocked.ok === false && blocked.error.code, "lock");
	rmSync(projectsLockPath(store), { force: true });
	assert.equal(readGlobalBoard(store).showClosedList, false, "the blocked write changed nothing");
	assert.deepEqual(readGlobalBoard(store).lists.map((list) => list.id), ["state-todo"]);
});

test("project writes carry the global board over instead of wiping it", () => {
	const root = makeDir();
	const store = join(root, "kanban");
	mkdirSync(store, { recursive: true });
	createProject({ name: "Demo", id: "demo" }, store);
	assert.equal(updateGlobalBoard(store, { lists: ["state::todo"], showClosedList: true }).ok, true);
	const listsOf = () => readGlobalBoard(store).lists.map((list) => list.id);

	// every writer passes `{v, projects}` only, so the global board has to be read
	// back from disk and carried over — a project write must never wipe it
	createProject({ name: "Second", id: "second" }, store);
	assert.deepEqual(listsOf(), ["state-todo"]);
	assert.equal(updateProject("demo", { name: "Renamed" }, store).ok, true);
	assert.deepEqual(listsOf(), ["state-todo"]);
	assert.equal(readGlobalBoard(store).showClosedList, true);
	writeProjectsFile(store, { v: 1, projects: listProjects(store) });
	assert.deepEqual(listsOf(), ["state-todo"]);
	assert.equal(deleteProject("second", { force: true }, store).ok, true);
	assert.deepEqual(readGlobalBoard(store), {
		lists: [{ id: "state-todo", kind: "label", label: "state::todo", name: "Todo" }],
		showOpenList: true,
		showClosedList: true,
	});

	// and the round-trip is byte-idempotent (a second write changes nothing)
	const bytes = readFileSync(projectsFilePath(store), "utf8");
	writeProjectsFile(store, { v: 1, projects: listProjects(store) });
	assert.equal(readFileSync(projectsFilePath(store), "utf8"), bytes);
});

test("resolveKanbanDir is the registry default when no dir is passed", () => {
	const root = makeDir();
	const saved = process.env.PI_KANBAN_DIR;
	process.env.PI_KANBAN_DIR = root;
	try {
		assert.equal(resolveKanbanDir(), root);
		const created = createProject({ name: "Env Root" });
		assert.equal(created.ok, true);
		assert.equal(existsSync(join(root, "projects.json")), true);
		assert.equal(listProjects()[0]?.id, "env-root");
	} finally {
		if (saved === undefined) delete process.env.PI_KANBAN_DIR;
		else process.env.PI_KANBAN_DIR = saved;
	}
});
