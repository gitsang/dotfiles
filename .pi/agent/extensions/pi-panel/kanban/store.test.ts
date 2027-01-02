import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	closeSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import {
	ORDER_STEP,
	defaultColumns,
	itemKey,
	type KanbanItem,
} from "./model.ts";
import {
	KanbanLockError,
	boardPaths,
	commentFilePath,
	commentRotatedFilePath,
	withBoardLock,
} from "./io.ts";
import { createProject } from "./projects.ts";
import {
	addComment,
	archiveItem,
	boardColumns,
	claimItem,
	createItem,
	deleteItem,
	getItem,
	initStore,
	linkItems,
	listComments,
	listEvents,
	listItems,
	openBoard,
	readBoardItems,
	readBoardMeta,
	rebuildDerived,
	releaseItem,
	setParent,
	unlinkItems,
	updateItem,
} from "./store.ts";

const tempDirs: string[] = [];
const STORE_URL = new URL("./store.ts", import.meta.url).href;

function makeRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-kanban-store-"));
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

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => T): T {
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(overrides)) {
		saved.set(key, process.env[key]);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		return fn();
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

const ACTOR = "agent:tester";
const OTHER = "agent:other";

function create(root: string, project: string, title: string, extra: Record<string, unknown> = {}) {
	const result = createItem(root, project, { title, ...extra }, { actor: ACTOR });
	assert.equal(result.ok, true, `create ${title} failed: ${JSON.stringify(result)}`);
	return (result as { ok: true; item: KanbanItem }).item;
}

test("initStore/openBoard: layout, defaults, meta and the first item", () => {
	const root = makeRoot();
	const store = initStore(root);
	const board = store.openBoard("demo");
	const item = create(root, "demo", "First item", { description: "body", labels: ["bug", "bug"] });
	assert.equal(item.number, 1);
	assert.equal(item.project, "demo");
	assert.equal(item.order, ORDER_STEP);
	assert.equal(item.rev, 1);
	assert.equal(item.closedAt, null);
	assert.equal(item.comments, 0);
	assert.deepEqual(item.labels, ["bug"], "no state is forced: an item keeps exactly the labels it was given");
	assert.equal("status" in item, false, "there is no status field");
	assert.equal(item.createdBy.id, ACTOR);
	assert.equal(item.updatedBy.id, ACTOR);
	assert.deepEqual(
		item.participants.map((participant) => participant.id),
		[ACTOR],
	);
	assert.deepEqual(item.links, []);
	assert.equal("children" in item, false, "children are derived, never stored");

	const paths = boardPaths(root, "demo");
	assert.equal(existsSync(join(paths.itemsDir, "1.json")), true);
	const meta = JSON.parse(readFileSync(paths.metaFile, "utf8"));
	assert.equal(meta.nextNumber, 2);
	assert.deepEqual(
		meta.columns.map((column: { id: string }) => column.id),
		defaultColumns().map((column) => column.id),
	);
	assert.equal(existsSync(join(root, "projects.json")), false, "a board never writes the registry");

	// the handle and the free functions see the same board
	assert.deepEqual(board.get(1), getItem(root, "demo", 1));
	assert.equal(board.list().length, 1);
	assert.equal(board.meta().nextNumber, 2);
	assert.deepEqual(
		board.columns().map((column) => column.id),
		["doing", "todo", "planning", "idea", "done"],
	);
	assert.equal(itemKey("demo", 1), "demo#1");
});

test("createItem validates the title and allocates numbers contiguously", () => {
	const root = makeRoot();
	for (const bad of ["", "   ", undefined, 42]) {
		const result = createItem(root, "demo", { title: bad as string }, { actor: ACTOR });
		assert.equal(result.ok, false);
		assert.equal(result.ok === false && result.error.code, "invalid");
	}
	assert.equal(listItems(root, "demo").length, 0);
	assert.equal(existsSync(boardPaths(root, "demo").metaFile), false, "a rejected create writes nothing");

	const first = create(root, "demo", "one");
	const second = create(root, "demo", "two");
	const third = create(root, "demo", "three");
	assert.deepEqual([first.number, second.number, third.number], [1, 2, 3]);
	assert.deepEqual([first.order, second.order, third.order], [ORDER_STEP, 2 * ORDER_STEP, 3 * ORDER_STEP]);
	assert.equal(readBoardMeta(root, "demo").nextNumber, 4);

	// an explicit order is honoured (the tail of the board keeps growing)
	const doing = create(root, "demo", "doing item", { labels: ["state::doing"] });
	assert.deepEqual(doing.labels, ["state::doing"]);
	assert.equal(doing.order, 4 * ORDER_STEP, "the order space is the whole board, not one column");
	const explicit = create(root, "demo", "placed", { labels: ["state::doing"], order: 42 });
	assert.equal(explicit.order, 42);
	const after = create(root, "demo", "tail again", { labels: ["state::doing"] });
	assert.equal(after.order, 5 * ORDER_STEP);

	// `state::*` is an ordinary scoped label: any state name is accepted, no whitelist
	const weird = create(root, "demo", "weird", { labels: ["state::blocked"] });
	assert.deepEqual(weird.labels, ["state::blocked"]);
	// a `status` argument is refused loudly instead of being silently ignored
	const unknown = createItem(root, "demo", { title: "old caller", status: "todo" } as never, { actor: ACTOR });
	assert.equal(unknown.ok, false);
	assert.equal(unknown.ok === false && unknown.error.code, "invalid");
	assert.match(unknown.ok === false ? unknown.error.message : "", /status was removed/);
	// scoped labels given together collapse onto the last one of the scope
	const labelWins = createItem(
		root,
		"demo",
		{ title: "by label", labels: ["state::todo", "state::doing", "bug"] },
		{ actor: ACTOR },
	);
	assert.equal(labelWins.ok, true);
	assert.ok(labelWins.ok);
	assert.deepEqual(labelWins.item.labels, ["state::doing", "bug"]);
	assert.match(labelWins.note ?? "", /scoped labels are exclusive/);

	// garbage optional fields fail loudly instead of being written
	const badDate = createItem(root, "demo", { title: "x", startDate: "2025-13-99" }, { actor: ACTOR });
	assert.equal(badDate.ok, false);
	const badWeight = createItem(root, "demo", { title: "x", weight: "heavy" as never }, { actor: ACTOR });
	assert.equal(badWeight.ok, false);
});

test("scoped labels are stored in their canonical lowercase form and replace each other", () => {
	const root = makeRoot();
	createProject({ id: "demo", name: "Demo" }, root);

	const created = createItem(root, "demo", { title: "Mixed case", labels: ["state::Doing", "bug"] }, { actor: ACTOR });
	assert.equal(created.ok, true);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["state::doing", "bug"], "canonical on write");

	// update: the labels branch canonicalises too
	const updated = updateItem(root, "demo", 1, { labels: ["state::Done"] }, { actor: ACTOR });
	assert.equal(updated.ok, true);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["state::done"]);
	// a mixed-case label in a patch is canonicalised as well
	const moved = updateItem(root, "demo", 1, { labels: ["state::Doing"] }, { actor: ACTOR });
	assert.equal(moved.ok, true);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["state::doing"]);
	// two mixed-case state labels collapse onto the last one
	const both = updateItem(root, "demo", 1, { labels: ["state::Todo", "state::Idea"] }, { actor: ACTOR });
	assert.equal(both.ok, true);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["state::idea"]);
	// `state::planning` is an ordinary state label now: no aliasing
	const planned = updateItem(root, "demo", 1, { labels: ["state::planning"] }, { actor: ACTOR });
	assert.equal(planned.ok, true, planned.ok ? "" : planned.error.message);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["state::planning"]);
	// another scope is canonicalised the same way
	const prio = updateItem(root, "demo", 1, { labels: ["state::planning", "Priority::High"] }, { actor: ACTOR });
	assert.equal(prio.ok, true);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["state::planning", "priority::high"]);
});

test("createItem skips a leftover item file instead of overwriting it", () => {
	const root = makeRoot();
	const paths = boardPaths(root, "demo");
	mkdirSync(paths.itemsDir, { recursive: true });
	// a leftover file with no meta.json: nextNumber is derived from the highest number on disk
	writeFileSync(join(paths.itemsDir, "5.json"), JSON.stringify({ title: "leftover", labels: ["state::todo"] }));
	assert.equal(readBoardMeta(root, "demo").nextNumber, 6);
	const item = create(root, "demo", "fresh");
	assert.equal(item.number, 6);
	assert.equal(JSON.parse(readFileSync(join(paths.itemsDir, "5.json"), "utf8")).title, "leftover");
});

test("concurrent creates from separate processes never collide on a number", async () => {
	const root = makeRoot();
	const children = ["a", "b", "c"].map(
		(tag) =>
			new Promise<number>((resolveP, rejectP) => {
				const script = `
const store = await import(${JSON.stringify(STORE_URL)});
const dir = ${JSON.stringify(root)};
for (let index = 0; index < 5; index += 1) {
	const result = store.createItem(dir, "race", { title: "${tag}-" + index }, { actor: "agent:${tag}" });
	if (!result.ok) {
		console.error(JSON.stringify(result.error));
		process.exit(1);
	}
}
`;
				const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
					stdio: ["ignore", "ignore", "pipe"],
				});
				let stderr = "";
				child.stderr.on("data", (chunk) => {
					stderr += String(chunk);
				});
				child.on("error", rejectP);
				child.on("exit", (code) => {
					if (code === 0) resolveP(0);
					else rejectP(new Error(`child ${tag} exited ${code}: ${stderr}`));
				});
			}),
	);
	await Promise.all(children);

	const { items, broken } = readBoardItems(root, "race");
	assert.deepEqual(broken, []);
	assert.equal(items.length, 15);
	assert.deepEqual(
		items.map((item) => item.number),
		[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
	);
	assert.equal(new Set(items.map((item) => item.title)).size, 15);
	assert.equal(readBoardMeta(root, "race").nextNumber, 16);
	assert.equal(listEvents(root, "race").filter((event) => event.op === "create").length, 15);
});

test("a held board lock fails with a structured lock error, a stale one is cleared", () => {
	const root = makeRoot();
	const paths = boardPaths(root, "demo");
	create(root, "demo", "one");
	mkdirSync(paths.boardDir, { recursive: true });
	const fd = openSync(paths.lockFile, "wx", 0o600);
	writeSync(fd, "999999\n");
	closeSync(fd);
	const blocked = createItem(root, "demo", { title: "blocked" }, { actor: ACTOR });
	assert.equal(blocked.ok, false);
	assert.equal(blocked.ok === false && blocked.error.code, "lock");
	assert.throws(() => withBoardLock(paths.boardDir, () => 1), KanbanLockError);
	rmSync(paths.lockFile, { force: true });
	assert.equal(createItem(root, "demo", { title: "unblocked" }, { actor: ACTOR }).ok, true);
});

test("updateItem: 3-way base check and expectedRev both return the current item on conflict", () => {
	const root = makeRoot();
	const item = create(root, "demo", "original");
	const updated = updateItem(root, "demo", item.number, { title: "renamed" }, {
		actor: ACTOR,
		base: { title: "original" },
	});
	assert.equal(updated.ok, true);
	assert.equal(updated.ok === true && updated.item.rev, 2);

	// stale base: the title on disk is "renamed", the caller still thinks "original"
	const stale = updateItem(root, "demo", 1, { title: "third" }, {
		actor: OTHER,
		base: { title: "original" },
	});
	assert.equal(stale.ok, false);
	assert.equal(stale.ok === false && stale.error.code, "conflict");
	assert.deepEqual(stale.ok === false && stale.error.fields, ["title"]);
	assert.equal(stale.ok === false && stale.error.current?.title, "renamed");
	assert.equal(getItem(root, "demo", 1)?.title, "renamed", "the conflict wrote nothing");

	// a base field that is not being patched does not block the write
	const partial = updateItem(root, "demo", 1, { description: "notes" }, {
		actor: ACTOR,
		base: { title: "stale value nobody patches" },
	});
	assert.equal(partial.ok, true);

	// expectedRev is checked independently
	const wrongRev = updateItem(root, "demo", 1, { description: "again" }, {
		actor: ACTOR,
		expectedRev: 1,
	});
	assert.equal(wrongRev.ok, false);
	assert.equal(wrongRev.ok === false && wrongRev.error.code, "conflict");
	assert.deepEqual(wrongRev.ok === false && wrongRev.error.fields, ["rev"]);
	const rightRev = updateItem(root, "demo", 1, { description: "again" }, {
		actor: ACTOR,
		expectedRev: 3,
	});
	assert.equal(rightRev.ok, true);
	assert.equal(rightRev.ok === true && rightRev.item.rev, 4);

	// missing item
	const missing = updateItem(root, "demo", 99, { title: "x" }, { actor: ACTOR });
	assert.equal(missing.ok, false);
	assert.equal(missing.ok === false && missing.error.code, "not-found");
});

test("updateItem: field validation, no-op patches and event ops", () => {
	const root = makeRoot();
	const item = create(root, "demo", "seed");
	const before = listEvents(root, "demo").length;

	const empty = updateItem(root, "demo", item.number, {}, { actor: ACTOR });
	assert.equal(empty.ok, false);
	assert.equal(empty.ok === false && empty.error.code, "invalid");

	const noop = updateItem(root, "demo", item.number, { title: "seed" }, { actor: ACTOR });
	assert.equal(noop.ok, true);
	assert.equal(noop.ok === true && noop.item.rev, 1, "an unchanged patch does not bump rev");
	assert.equal(listEvents(root, "demo").length, before, "and writes no event");

	for (const patch of [
		{ startDate: "2025-02-30" },
		{ dueDate: "tomorrow" },
		{ weight: "x" },
		{ labels: "bug" },
		{ assignees: "agent:x" },
		{ order: Number.NaN },
		{ archived: "yes" },
		{ title: "   " },
	]) {
		const result = updateItem(root, "demo", item.number, patch as never, { actor: ACTOR });
		assert.equal(result.ok, false, `patch ${JSON.stringify(patch)} should be rejected`);
		assert.equal(result.ok === false && result.error.code, "invalid");
	}

	const patched = updateItem(
		root,
		"demo",
		item.number,
		{
			title: "  new title  ",
			description: "markdown",
			labels: ["bug", "bug", " ", "ui"],
			assignees: ["agent:other", "agent:other"],
			weight: 3,
			startDate: "2026-01-02",
			dueDate: "2026-01-31",
		},
		{ actor: OTHER },
	);
	assert.equal(patched.ok, true);
	assert.ok(patched.ok);
	assert.equal(patched.item.title, "new title");
	assert.deepEqual(patched.item.labels, ["bug", "ui"]);
	assert.deepEqual(patched.item.assignees, ["agent:other"]);
	assert.equal(patched.item.weight, 3);
	assert.equal(patched.item.startDate, "2026-01-02");
	assert.equal(patched.item.updatedBy.id, OTHER);
	assert.deepEqual(
		patched.item.participants.map((participant) => participant.id).sort(),
		[ACTOR, OTHER].sort(),
	);
	const last = listEvents(root, "demo").at(-1);
	assert.equal(last?.op, "update");
	assert.deepEqual(last?.patch.title, ["seed", "new title"]);
	assert.deepEqual(last?.patch.weight, [null, 3]);
	assert.equal(last?.rev, 2);

	// null clears an optional field
	const cleared = updateItem(root, "demo", item.number, { weight: null, dueDate: null }, { actor: ACTOR });
	assert.equal(cleared.ok, true);
	assert.ok(cleared.ok);
	assert.equal(cleared.item.weight, undefined);
	assert.equal(cleared.item.dueDate, undefined);

	// a label-only patch is logged as a move
	const moved = updateItem(root, "demo", item.number, { labels: ["state::doing"] }, { actor: ACTOR });
	assert.equal(moved.ok, true);
	assert.equal(listEvents(root, "demo").at(-1)?.op, "move");
	// a `status` patch is refused, not silently ignored
	const stale = updateItem(root, "demo", item.number, { status: "doing" } as never, { actor: ACTOR });
	assert.equal(stale.ok, false);
	assert.equal(stale.ok === false && stale.error.code, "invalid");
	assert.match(stale.ok === false ? stale.error.message : "", /status was removed/);
});

test("the store exposes no move primitive: labels, order and close are update patches", async () => {
	const store = await import("./store.ts");
	for (const name of ["moveItemToList", "MOVE_TO_LIST_FIELDS", "MoveToListInput", "MoveOptions"]) {
		assert.equal(name in store, false, `${name} must not exist any more`);
	}
	assert.equal("updateItem" in store, true);
	assert.equal("archiveItem" in store, true, "close/reopen stays its own axis");
});

test("updateItem {labels}: a label replaces its scope, no-op patches and the patch API surface", () => {
	const root = makeRoot();
	const a = create(root, "demo", "a");
	const b = create(root, "demo", "b");
	assert.deepEqual(a.labels, [], "a new item is label-less (Open list only)");

	const labelled = updateItem(root, "demo", a.number, { labels: ["state::done"] }, { actor: ACTOR });
	assert.equal(labelled.ok, true);
	assert.ok(labelled.ok);
	assert.equal(labelled.item.rev, 2);
	assert.deepEqual(labelled.item.labels, ["state::done"], "the label is just a scoped label");
	// a label change never closes the item: `closedAt` / `archived` are close semantics
	assert.equal(labelled.item.closedAt, null);
	assert.equal(labelled.item.archived, undefined);

	// patching the labels the item already has is a no-op
	const within = updateItem(root, "demo", a.number, { labels: ["state::done"] }, { actor: ACTOR });
	assert.equal(within.ok, true);
	assert.equal(within.ok === true && within.item.rev, 2, "same labels + no order is a no-op");

	// `planning` is no alias of `idea`: it is a label of its own
	const planned = updateItem(root, "demo", a.number, { labels: ["state::planning"] }, { actor: ACTOR });
	assert.equal(planned.ok, true);
	assert.ok(planned.ok);
	assert.deepEqual(planned.item.labels, ["state::planning"]);
	assert.equal(planned.item.order, a.order, "a label patch keeps the item's order");

	// a mixed-case label lands canonical
	const mixed = updateItem(root, "demo", a.number, { labels: ["state::Doing"] }, { actor: ACTOR });
	assert.ok(mixed.ok);
	assert.deepEqual(mixed.item.labels, ["state::doing"]);

	// labels + order in one patch: one rev bump, one event carrying both
	const second = updateItem(
		root,
		"demo",
		b.number,
		{ labels: ["state::doing"], order: 3 * ORDER_STEP },
		{ actor: ACTOR },
	);
	assert.ok(second.ok);
	assert.equal(second.item.order, 3 * ORDER_STEP);
	assert.equal(second.item.closedAt, null);

	const lastEvent = listEvents(root, "demo").at(-1);
	assert.equal(lastEvent?.op, "move");
	assert.equal(lastEvent?.patch.status, undefined, "no event records a status any more");
	assert.deepEqual(lastEvent?.patch.labels, [[], ["state::doing"]]);
	assert.deepEqual(lastEvent?.patch.order, [2 * ORDER_STEP, 3 * ORDER_STEP]);

	// invalid input
	assert.equal(updateItem(root, "demo", b.number, { labels: "state::done" as never }, { actor: ACTOR }).ok, false);
	assert.equal(updateItem(root, "demo", 99, { labels: ["state::done"] }, { actor: ACTOR }).ok, false);
	// any label is valid: no whitelist rejects it
	const blocked = updateItem(root, "demo", b.number, { labels: ["state::blocked"] }, { actor: ACTOR });
	assert.equal(blocked.ok, true);
	// a stale `base` on labels conflicts
	const baseConflict = updateItem(root, "demo", b.number, { labels: ["state::done"] }, {
		actor: ACTOR,
		base: { labels: ["state::doing"] },
	});
	assert.equal(baseConflict.ok, false);
	assert.equal(baseConflict.ok === false && baseConflict.error.code, "conflict");

	// there is no move primitive: labels, order and close are all `update` patches
	const board = openBoard(root, "demo");
	assert.equal(typeof (board as { move?: unknown }).move, "undefined", "Board.move is gone");
	assert.equal(typeof (board as { moveToList?: unknown }).moveToList, "undefined", "Board.moveToList is gone");
});

test("updateItem: one write per label, close or reopen patch, every label column is equal", () => {
	const root = makeRoot();
	const a = create(root, "demo", "a", { labels: ["bug", "priority::low"] });
	const b = create(root, "demo", "b");
	const eventsBefore = listEvents(root, "demo").length;

	// a label list's label is added with same-scope exclusivity — any scope, one write
	const doing = updateItem(root, "demo", a.number, { labels: ["bug", "priority::low", "state::doing"] }, { actor: ACTOR });
	assert.equal(doing.ok, true, JSON.stringify(doing));
	assert.ok(doing.ok);
	assert.deepEqual(doing.item.labels, ["bug", "priority::low", "state::doing"]);
	assert.equal(doing.item.rev, 2, "one rev bump");
	assert.equal(listEvents(root, "demo").length, eventsBefore + 1, "one event");
	const moveEvent = listEvents(root, "demo").at(-1);
	assert.equal(moveEvent?.op, "move");
	assert.deepEqual(moveEvent?.patch.labels, [
		["bug", "priority::low"],
		["bug", "priority::low", "state::doing"],
	]);
	assert.equal(moveEvent?.patch.status, undefined, "the event patch carries labels only");

	// a non-state scope replaces its own scope and leaves `state::doing` alone
	const high = updateItem(root, "demo", a.number, { labels: ["bug", "priority::high", "state::doing"] }, { actor: ACTOR });
	assert.equal(high.ok, true);
	assert.ok(high.ok);
	assert.deepEqual(high.item.labels, ["bug", "priority::high", "state::doing"]);
	assert.equal(high.item.order, doing.item.order, "a label patch does not reshuffle the order");

	// an unscoped label (the `yauth` case) is added next to the scoped ones
	const yauth = updateItem(
		root,
		"demo",
		a.number,
		{ labels: ["bug", "priority::high", "state::doing", "yauth"] },
		{ actor: ACTOR },
	);
	assert.ok(yauth.ok);
	assert.deepEqual(yauth.item.labels, ["bug", "priority::high", "state::doing", "yauth"]);

	// dropping a label column's label is the same write with the label left out
	const dropped = updateItem(
		root,
		"demo",
		a.number,
		{ labels: ["bug", "priority::high", "yauth"] },
		{ actor: ACTOR },
	);
	assert.ok(dropped.ok);
	assert.deepEqual(dropped.item.labels, ["bug", "priority::high", "yauth"]);

	// the Closed list: archived true, labels untouched, closedAt stamped
	const closed = updateItem(root, "demo", a.number, { archived: true }, { actor: ACTOR });
	assert.equal(closed.ok, true);
	assert.ok(closed.ok);
	assert.equal(closed.item.archived, true);
	assert.deepEqual(closed.item.labels, ["bug", "priority::high", "yauth"], "closing keeps the labels");
	assert.equal(typeof closed.item.closedAt, "number");
	assert.equal(listEvents(root, "demo").at(-1)?.op, "archive");

	// dragging the card onto ANY label column reopens it: the caller sends the new
	// labels plus `archived: false` (one rev bump, one event)
	const reopened = updateItem(
		root,
		"demo",
		a.number,
		{ labels: ["bug", "priority::high", "yauth", "state::done"], archived: false },
		{ actor: ACTOR },
	);
	assert.equal(reopened.ok, true);
	assert.ok(reopened.ok);
	assert.equal(reopened.item.archived, undefined);
	assert.equal(reopened.item.closedAt, null);
	assert.deepEqual(reopened.item.labels, ["bug", "priority::high", "yauth", "state::done"]);
	assert.equal(reopened.item.rev, (closed.ok === true ? closed.item.rev : 0) + 1, "one rev bump for the reopen");
	// a patch that touches labels AND the archive logs an update (two kinds of change)
	const reopenEvent = listEvents(root, "demo").at(-1);
	assert.equal(reopenEvent?.op, "update");
	assert.deepEqual(reopenEvent?.patch.archived, [true, false]);
	assert.equal(reopenEvent?.patch.closedAt?.[1], null);
	assert.equal(typeof reopenEvent?.patch.closedAt?.[0], "number");

	// the Open list: reopen only, labels untouched
	updateItem(root, "demo", a.number, { archived: true }, { actor: ACTOR });
	const opened = updateItem(root, "demo", a.number, { archived: false }, { actor: ACTOR });
	assert.equal(opened.ok, true);
	assert.ok(opened.ok);
	assert.equal(opened.item.archived, undefined);
	assert.equal(opened.item.closedAt, null);
	assert.deepEqual(opened.item.labels, ["bug", "priority::high", "yauth", "state::done"]);

	// a patch that re-adds the labels the item already has changes nothing
	const revBefore = opened.item.rev;
	const noop = updateItem(
		root,
		"demo",
		a.number,
		{ labels: ["bug", "priority::high", "yauth", "state::done"], archived: false },
		{ actor: ACTOR },
	);
	assert.equal(noop.ok, true);
	assert.equal(noop.ok === true && noop.item.rev, revBefore);

	// invalid input: bad labels, bad archived, missing item — and nothing written
	assert.equal(updateItem(root, "demo", b.number, { labels: "bug" as never }, { actor: ACTOR }).ok, false);
	assert.equal(
		updateItem(root, "demo", b.number, { archived: "yes" as never }, { actor: ACTOR }).ok,
		false,
	);
	assert.equal(updateItem(root, "demo", 99, { archived: false }, { actor: ACTOR }).ok, false);
	assert.equal(listItems(root, "demo").find((item) => item.number === b.number)?.rev, 1);

	// the handle forwards `update` to the same files
	const board = openBoard(root, "demo");
	const viaHandle = board.update(b.number, { labels: ["state::idea"] }, { actor: ACTOR });
	assert.equal(viaHandle.ok, true);
	assert.deepEqual(getItem(root, "demo", b.number)?.labels, ["state::idea"]);
});

test("an order patch re-spaces the board when neighbours are closer than ORDER_MIN_GAP", () => {
	const root = makeRoot();
	const a = create(root, "demo", "a");
	const b = create(root, "demo", "b");
	const c = create(root, "demo", "c");
	assert.deepEqual([a.order, b.order, c.order], [ORDER_STEP, 2 * ORDER_STEP, 3 * ORDER_STEP]);

	// squeeze c in just before b: the gap is below ORDER_MIN_GAP, so the board is re-spaced
	const squeezed = updateItem(root, "demo", c.number, {
		labels: ["state::todo"],
		order: 2 * ORDER_STEP - 5e-7,
	}, { actor: ACTOR });
	assert.equal(squeezed.ok, true);
	assert.ok(squeezed.ok);
	const after = listItems(root, "demo");
	assert.deepEqual(
		after.map((item) => [item.number, item.order]),
		[
			[a.number, ORDER_STEP],
			[c.number, 2 * ORDER_STEP],
			[b.number, 3 * ORDER_STEP],
		],
	);
	assert.equal(after.find((item) => item.number === a.number)?.rev, 1, "siblings keep their rev");
	assert.equal(after.find((item) => item.number === b.number)?.rev, 1, "siblings keep their rev");
	assert.equal(squeezed.item.rev, 2);
	assert.deepEqual(listEvents(root, "demo").at(-1)?.patch.order, [3 * ORDER_STEP, 2 * ORDER_STEP]);

	// a comfortable gap is left alone
	const roomy = updateItem(root, "demo", b.number, {
		labels: ["state::todo"],
		order: ORDER_STEP / 2,
	}, { actor: ACTOR });
	assert.equal(roomy.ok, true);
	assert.equal(roomy.ok === true && roomy.item.order, ORDER_STEP / 2);
	assert.equal(listItems(root, "demo").find((item) => item.number === a.number)?.order, ORDER_STEP);
});

test("claimItem/releaseItem move assignees and record participants", () => {
	const root = makeRoot();
	const item = create(root, "demo", "claimable");

	const claimed = claimItem(root, "demo", item.number, { actor: OTHER });
	assert.equal(claimed.ok, true);
	assert.ok(claimed.ok);
	assert.deepEqual(claimed.item.assignees, [OTHER]);
	assert.equal(claimed.item.rev, 2);
	assert.deepEqual(
		claimed.item.participants.map((participant) => participant.id),
		[ACTOR, OTHER],
	);
	assert.deepEqual(listEvents(root, "demo").at(-1)?.patch.assignees, [[], [OTHER]]);

	const again = claimItem(root, "demo", item.number, { actor: OTHER });
	assert.equal(again.ok, true);
	assert.equal(again.ok === true && again.item.rev, 2, "claiming twice is a no-op");

	const baseConflict = claimItem(root, "demo", item.number, {
		actor: ACTOR,
		base: { assignees: [] },
	});
	assert.equal(baseConflict.ok, false);
	assert.equal(baseConflict.ok === false && baseConflict.error.code, "conflict");
	assert.deepEqual(baseConflict.ok === false && baseConflict.error.fields, ["assignees"]);

	const second = claimItem(root, "demo", item.number, { actor: ACTOR });
	assert.ok(second.ok);
	assert.deepEqual(second.item.assignees, [OTHER, ACTOR]);

	const released = releaseItem(root, "demo", item.number, { actor: OTHER });
	assert.equal(released.ok, true);
	assert.ok(released.ok);
	assert.deepEqual(released.item.assignees, [ACTOR]);
	assert.equal(released.item.rev, 4);
	assert.equal(listEvents(root, "demo").at(-1)?.op, "release");
	assert.deepEqual(
		released.item.participants.map((participant) => participant.id),
		[ACTOR, OTHER],
		"releasing keeps the actor as a participant",
	);

	const noop = releaseItem(root, "demo", item.number, { actor: OTHER });
	assert.equal(noop.ok, true);
	assert.equal(noop.ok === true && noop.item.rev, 4);
});

test("addComment appends jsonl, counts on the item and lists chronologically", () => {
	const root = makeRoot();
	const item = create(root, "demo", "discussed");

	const first = addComment(root, "demo", item.number, "first thought", { actor: OTHER });
	assert.equal(first.ok, true);
	assert.ok(first.ok);
	assert.equal(first.item.comments, 1);
	assert.equal(first.item.rev, 2);
	assert.equal(first.comment.body, "first thought");
	assert.equal(first.comment.actor.id, OTHER);
	const second = addComment(root, "demo", item.number, "second thought", { actor: ACTOR });
	assert.ok(second.ok);
	assert.equal(second.item.comments, 2);

	const comments = listComments(root, "demo", item.number);
	assert.deepEqual(
		comments.map((comment) => comment.body),
		["first thought", "second thought"],
	);
	assert.deepEqual(
		comments.map((comment) => comment.actor.id),
		[OTHER, ACTOR],
	);
	assert.equal(existsSync(join(boardPaths(root, "demo").commentsDir, "1.jsonl")), true);
	assert.deepEqual(listEvents(root, "demo").at(-1)?.patch, { comments: [1, 2] });
	assert.equal(listEvents(root, "demo").at(-1)?.op, "comment");

	assert.equal(addComment(root, "demo", item.number, "   ", { actor: ACTOR }).ok, false);
	assert.equal(addComment(root, "demo", item.number, "x".repeat(8001), { actor: ACTOR }).ok, false);
	const missing = addComment(root, "demo", 99, "hi", { actor: ACTOR });
	assert.equal(missing.ok, false);
	assert.equal(missing.ok === false && missing.error.code, "not-found");

	const baseConflict = addComment(root, "demo", item.number, "stale", {
		actor: ACTOR,
		base: { comments: 1 },
	});
	assert.equal(baseConflict.ok, false);
	assert.equal(baseConflict.ok === false && baseConflict.error.code, "conflict");
});

test("comments jsonl rotates past the byte budget and stays readable in order", () => {
	const root = makeRoot();
	const item = create(root, "demo", "chatty");
	withEnv({ PI_KANBAN_JSONL_MAX_BYTES: "1000" }, () => {
		for (let index = 1; index <= 12; index += 1) {
			const result = addComment(root, "demo", item.number, `comment ${index}`, { actor: ACTOR });
			assert.equal(result.ok, true);
		}
	});
	const paths = boardPaths(root, "demo");
	assert.equal(existsSync(join(paths.commentsDir, "1.jsonl")), true);
	assert.equal(existsSync(join(paths.commentsDir, "1.1.jsonl")), true);
	const comments = listComments(root, "demo", item.number);
	assert.deepEqual(
		comments.map((comment) => comment.body),
		Array.from({ length: 12 }, (_value, index) => `comment ${index + 1}`),
	);
	assert.equal(getItem(root, "demo", item.number)?.comments, 12);
});

test("events rotate past the byte budget and listEvents reads both segments", () => {
	const root = makeRoot();
	withEnv({ PI_KANBAN_JSONL_MAX_BYTES: "1500" }, () => {
		for (let index = 1; index <= 10; index += 1) create(root, "demo", `item ${index}`);
	});
	const paths = boardPaths(root, "demo");
	assert.equal(existsSync(paths.eventsRotatedFile), true);
	const events = listEvents(root, "demo");
	assert.ok(events.length >= 5 && events.length <= 10);
	assert.equal(events.at(-1)?.item, 10);
	assert.equal(events.at(-1)?.op, "create");
	assert.deepEqual(
		events.map((event) => event.item),
		[...events.map((event) => event.item)].sort((a, b) => a - b),
		"events stay in write order",
	);
	assert.deepEqual(
		listEvents(root, "demo", { limit: 3 }).map((event) => event.item),
		[8, 9, 10],
	);
});

test("linkItems/unlinkItems: idempotent adds, self links refused, unlink by item or type", () => {
	const root = makeRoot();
	const a = create(root, "demo", "a");
	const b = create(root, "demo", "b");
	const c = create(root, "demo", "c");

	const linked = linkItems(root, "demo", a.number, { type: "blocks", item: b.number }, { actor: ACTOR });
	assert.equal(linked.ok, true);
	assert.ok(linked.ok);
	assert.deepEqual(linked.item.links, [{ type: "blocks", item: b.number }]);
	assert.equal(linked.item.rev, 2);

	const again = linkItems(root, "demo", a.number, { type: "blocks", item: b.number }, { actor: ACTOR });
	assert.equal(again.ok, true);
	assert.equal(again.ok === true && again.item.rev, 2, "a duplicate link is a no-op");

	assert.equal(linkItems(root, "demo", a.number, { type: "relates", item: c.number }, { actor: ACTOR }).ok, true);
	assert.equal(linkItems(root, "demo", a.number, { type: "blocks", item: a.number }, { actor: ACTOR }).ok, false);
	assert.equal(linkItems(root, "demo", a.number, { type: "nope nope", item: b.number }, { actor: ACTOR }).ok, false);
	assert.equal(linkItems(root, "demo", a.number, { type: "blocks", item: 0 }, { actor: ACTOR }).ok, false);

	const oneType = unlinkItems(root, "demo", a.number, { type: "blocks", item: b.number }, { actor: ACTOR });
	assert.equal(oneType.ok, true);
	assert.ok(oneType.ok);
	assert.deepEqual(oneType.item.links, [{ type: "relates", item: c.number }]);
	assert.equal(listEvents(root, "demo").at(-1)?.op, "unlink");

	// without a type every link to the item goes
	const relink = linkItems(root, "demo", a.number, { type: "blocks", item: c.number }, { actor: ACTOR });
	assert.ok(relink.ok);
	const all = unlinkItems(root, "demo", a.number, { item: c.number }, { actor: ACTOR });
	assert.equal(all.ok, true);
	assert.equal(all.ok === true && all.item.links.length, 0);

	const nothing = unlinkItems(root, "demo", a.number, { type: "blocks", item: c.number }, { actor: ACTOR });
	assert.equal(nothing.ok, true);
	assert.equal(nothing.ok === true && nothing.item.rev, (all.ok === true ? all.item.rev : 0));
});

test("setParent refuses cycles and self-parenting, and clears with null", () => {
	const root = makeRoot();
	const a = create(root, "demo", "a");
	const b = create(root, "demo", "b");
	const c = create(root, "demo", "c");

	assert.equal(setParent(root, "demo", b.number, a.number, { actor: ACTOR }).ok, true);
	assert.equal(setParent(root, "demo", c.number, b.number, { actor: ACTOR }).ok, true);
	assert.equal(getItem(root, "demo", c.number)?.parent, b.number);

	const cycle = setParent(root, "demo", a.number, c.number, { actor: ACTOR });
	assert.equal(cycle.ok, false);
	assert.equal(cycle.ok === false && cycle.error.code, "cycle");
	const self = setParent(root, "demo", a.number, a.number, { actor: ACTOR });
	assert.equal(self.ok, false);
	assert.equal(self.ok === false && self.error.code, "cycle");
	const missing = setParent(root, "demo", a.number, 99, { actor: ACTOR });
	assert.equal(missing.ok, false);
	assert.equal(missing.ok === false && missing.error.code, "not-found");
	assert.equal(getItem(root, "demo", a.number)?.parent, undefined, "failed writes change nothing");

	const cleared = setParent(root, "demo", c.number, null, { actor: ACTOR });
	assert.equal(cleared.ok, true);
	assert.ok(cleared.ok);
	assert.equal(cleared.item.parent, undefined);
	assert.equal("parent" in cleared.item, false);
	assert.deepEqual(listEvents(root, "demo").at(-1)?.patch, { parent: [b.number, null] });
});

test("updateItem keeps the scoped labels exclusive and never touches the close stamp", () => {
	const root = makeRoot();
	const item = create(root, "demo", "synced");
	assert.deepEqual(item.labels, [], "a new item is label-less: no state is forced");

	// a labels patch is a plain label write (and logs a move)
	const doing = updateItem(root, "demo", item.number, { labels: ["bug", "state::doing"] }, { actor: ACTOR });
	assert.equal(doing.ok, true);
	assert.ok(doing.ok);
	assert.deepEqual(doing.item.labels, ["bug", "state::doing"]);
	assert.equal(listEvents(root, "demo").at(-1)?.op, "move", "a label change is logged as a move");

	// two state labels in one patch: the scope is exclusive, the LAST one wins
	const deduped = updateItem(
		root,
		"demo",
		item.number,
		{ labels: ["state::todo", "bug", "state::done"] },
		{ actor: ACTOR },
	);
	assert.equal(deduped.ok, true);
	assert.ok(deduped.ok);
	assert.deepEqual(deduped.item.labels, ["bug", "state::done"]);
	assert.match(deduped.ok === true ? (deduped.note ?? "") : "", /scoped labels are exclusive/);
	assert.equal(deduped.item.closedAt, null, "state::done never closes the item");
	assert.equal(deduped.item.archived, undefined);

	// every label can be removed again: the item is label-less, not a lie
	const stateless = updateItem(root, "demo", item.number, { labels: ["bug"] }, { actor: ACTOR });
	assert.equal(stateless.ok, true);
	assert.ok(stateless.ok);
	assert.deepEqual(stateless.item.labels, ["bug"]);

	// the same holds for another scope (nothing is state-specific)
	const scoped = updateItem(
		root,
		"demo",
		item.number,
		{ labels: ["priority::low", "priority::high", "bug"] },
		{ actor: ACTOR },
	);
	assert.equal(scoped.ok, true);
	assert.ok(scoped.ok);
	assert.deepEqual(scoped.item.labels, ["priority::high", "bug"]);

	// any state label is accepted (no whitelist), and nothing is written on a refusal
	const revBefore = scoped.item.rev;
	const anyState = updateItem(root, "demo", item.number, { labels: ["state::blocked"] }, { actor: ACTOR });
	assert.equal(anyState.ok, true);
	assert.deepEqual(anyState.ok === true && anyState.item.labels, ["state::blocked"]);
	// a `status` patch is refused instead of silently ignored
	const badStatus = updateItem(root, "demo", item.number, { status: "blocked" } as never, { actor: ACTOR });
	assert.equal(badStatus.ok, false);
	assert.equal(badStatus.ok === false && badStatus.error.code, "invalid");
	assert.match(badStatus.ok === false ? badStatus.error.message : "", /status was removed/);
	assert.equal(getItem(root, "demo", item.number)?.rev, revBefore + 1, "the refused patch wrote nothing");

	// archive/unarchive stamps and clears closedAt, the state label is kept
	const closed = updateItem(root, "demo", item.number, { archived: true }, { actor: ACTOR });
	assert.equal(closed.ok, true);
	assert.ok(closed.ok);
	assert.equal(typeof closed.item.closedAt, "number");
	assert.deepEqual(closed.item.labels, ["state::blocked"]);
	assert.equal(listEvents(root, "demo").at(-1)?.op, "archive");
	const reopened = updateItem(root, "demo", item.number, { archived: false }, { actor: ACTOR });
	assert.equal(reopened.ok === true && reopened.item.closedAt, null);
	assert.equal(reopened.ok === true && reopened.item.archived, undefined);
});

test("archiveItem hides items from archived-filtered listings and can restore them", () => {
	const root = makeRoot();
	const a = create(root, "demo", "a", { labels: ["bug"] });
	const b = create(root, "demo", "b");
	const archived = archiveItem(root, "demo", a.number, { actor: ACTOR });
	assert.equal(archived.ok, true);
	assert.ok(archived.ok);
	assert.equal(archived.item.archived, true);
	assert.equal(archived.item.rev, 2);
	assert.equal(typeof archived.item.closedAt, "number", "closing stamps closedAt");
	assert.equal(listEvents(root, "demo").at(-1)?.op, "archive");
	assert.deepEqual(listEvents(root, "demo").at(-1)?.patch.archived, [false, true]);
	assert.deepEqual(listEvents(root, "demo").at(-1)?.patch.closedAt, [null, archived.item.closedAt]);
	assert.deepEqual(archived.item.labels, ["bug"], "closing keeps every label");

	assert.equal(listItems(root, "demo").length, 2, "the raw listing keeps archived items");
	assert.deepEqual(
		listItems(root, "demo", { includeArchived: false }).map((item) => item.number),
		[b.number],
	);

	const again = archiveItem(root, "demo", a.number, { actor: ACTOR });
	assert.equal(again.ok, true);
	assert.equal(again.ok === true && again.item.rev, 2, "archiving twice is a no-op");

	const restored = archiveItem(root, "demo", a.number, { actor: ACTOR, archived: false });
	assert.equal(restored.ok, true);
	assert.equal(restored.ok === true && restored.item.archived, undefined);
	assert.equal(restored.ok === true && restored.item.closedAt, null, "reopening clears closedAt");
	assert.equal(listItems(root, "demo", { includeArchived: false }).length, 2);
});

test("broken item files are reported and skipped, never fatal", () => {
	const root = makeRoot();
	const paths = boardPaths(root, "demo");
	const good = create(root, "demo", "good");
	writeFileSync(join(paths.itemsDir, "2.json"), "{ this is not json");
	writeFileSync(join(paths.itemsDir, "3.json"), JSON.stringify(["not", "an", "object"]));
	mkdirSync(join(paths.itemsDir, "subdir"), { recursive: true });

	const { items, broken } = readBoardItems(root, "demo");
	assert.deepEqual(
		items.map((item) => item.number),
		[good.number],
	);
	assert.deepEqual(
		broken.map((entry) => entry.number).sort(),
		[2, 3],
	);
	assert.equal(broken.every((entry) => typeof entry.reason === "string"), true);

	// the board keeps working: a new item is numbered after the highest file on disk
	const next = create(root, "demo", "after the damage");
	assert.equal(next.number, 4);
	assert.equal(readBoardItems(root, "demo").items.length, 2);
	assert.equal(getItem(root, "demo", 2), null);
});

test("meta.json missing: columns and nextNumber are rebuilt from the registry and the files", () => {
	const root = makeRoot();
	const result = createProject(
		{
			id: "custom",
			name: "Custom Board",
			paths: [root],
			columns: [
				{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
				{ id: "shipping", name: "Shipping", canonical: "done", done: true },
			],
			labels: ["bug", "feat"],
		},
		root,
	);
	assert.equal(result.ok, true);
	const paths = boardPaths(root, "custom");
	mkdirSync(paths.itemsDir, { recursive: true });
	writeFileSync(
		join(paths.itemsDir, "4.json"),
		JSON.stringify({ title: "old", status: "backlog", order: 1048576 }),
	);
	const meta = readBoardMeta(root, "custom");
	assert.deepEqual(
		meta.columns.map((column) => column.id),
		["backlog", "shipping"],
	);
	assert.deepEqual(meta.labels, ["state::doing", "state::todo", "state::idea", "state::done", "bug", "feat"]);
	assert.equal(meta.nextNumber, 5);
	assert.deepEqual(
		boardColumns(root, "custom").map((column) => column.canonical),
		["todo", "done"],
	);

	const item = create(root, "custom", "new one");
	assert.equal(item.number, 5);
	assert.deepEqual(item.labels, [], "a new item carries no state label of its own");
	assert.deepEqual(readBoardMeta(root, "custom").columns.map((column) => column.id), ["backlog", "shipping"]);
	// a legacy column id is just a label name; a label change never closes
	const shipped = updateItem(root, "custom", item.number, { labels: ["state::shipping"] }, { actor: ACTOR });
	assert.equal(shipped.ok, true);
	assert.deepEqual(shipped.ok === true && shipped.item.labels, ["state::shipping"]);
	assert.equal(shipped.ok === true && shipped.item.closedAt, null);
	assert.equal(existsSync(paths.metaFile), true, "the first mutation materialises meta.json");
});

test("rebuildDerived repairs participants and the comment count from events and comments", () => {
	const root = makeRoot();
	const item = create(root, "demo", "tampered");
	claimItem(root, "demo", item.number, { actor: OTHER });
	addComment(root, "demo", item.number, "hello", { actor: OTHER });

	const paths = boardPaths(root, "demo");
	const file = join(paths.itemsDir, `${item.number}.json`);
	const onDisk = JSON.parse(readFileSync(file, "utf8"));
	onDisk.participants = [];
	onDisk.comments = 99;
	writeFileSync(file, JSON.stringify(onDisk));

	const rebuilt = rebuildDerived(root, "demo");
	assert.equal(rebuilt.ok, true);
	assert.ok(rebuilt.ok);
	assert.deepEqual(rebuilt.repaired, [item.number]);
	const repaired = getItem(root, "demo", item.number);
	assert.deepEqual(
		repaired?.participants.map((participant) => participant.id),
		[ACTOR, OTHER],
	);
	assert.equal(repaired?.comments, 99, "the count never decreases on rebuild");
	assert.equal(repaired?.rev, onDisk.rev, "a derived repair does not bump rev");

	// a second rebuild finds nothing left to do
	const again = rebuildDerived(root, "demo");
	assert.equal(again.ok, true);
	assert.deepEqual(again.ok === true && again.repaired, []);
});

test("listItems tolerates a completely empty board directory", () => {
	const root = makeRoot();
	assert.deepEqual(listItems(root, "ghost"), []);
	assert.equal(getItem(root, "ghost", 1), null);
	assert.deepEqual(listEvents(root, "ghost"), []);
	assert.deepEqual(listComments(root, "ghost", 1), []);
	assert.equal(createItem(root, "ghost", { title: "  " }, {}).ok, false);
	// an invalid project id is refused before any board path is built
	const bad = createItem(root, "../escape", { title: "x" }, {});
	assert.equal(bad.ok, false);
	assert.equal(bad.ok === false && bad.error.code, "invalid");
	assert.deepEqual(readdirSync(join(root, "boards")), ["ghost"], "no path traversal");
});

test("the Board handle forwards every mutation to the same files", () => {
	const root = makeRoot();
	const board = openBoard(root, "handle");
	const created = board.create({ title: "via handle" }, { actor: ACTOR });
	assert.equal(created.ok, true);
	assert.ok(created.ok);
	const number = created.item.number;
	assert.equal(board.claim(number, { actor: OTHER }).ok, true);
	assert.equal(board.comment(number, "note", { actor: OTHER }).ok, true);
	assert.equal(board.comments(number).length, 1);
	assert.equal(board.link(number, { type: "relates", item: 99 }, { actor: ACTOR }).ok, true);
	assert.equal(board.unlink(number, { type: "relates", item: 99 }, { actor: ACTOR }).ok, true);
	assert.equal(board.update(number, { title: "renamed" }, { actor: ACTOR }).ok, true);
	assert.equal(board.update(number, { labels: ["state::done"] }, { actor: ACTOR }).ok, true);
	assert.equal(board.archive(number, { actor: ACTOR }).ok, true);
	assert.equal(board.release(number, { actor: OTHER }).ok, true);
	assert.equal(board.events().length >= 6, true);
	assert.equal(board.rebuildDerived().ok, true);
	assert.equal(board.read({ includeArchived: false }).items.length, 0);
	assert.equal(board.list().length, 1);
	assert.equal(readdirSync(board.paths.itemsDir).includes(`${number}.json`), true);
});

// ---------------------------------------------------------------------------
// deleteItem: close-then-delete, guards, reference cleanup, numbers never reused
// ---------------------------------------------------------------------------

test("deleteItem removes the item and both comment segments and records a delete event", () => {
	const root = makeRoot();
	const item = create(root, "demo", "to be deleted", { labels: ["state::done"] });
	addComment(root, "demo", item.number, "first", { actor: ACTOR });
	addComment(root, "demo", item.number, "second", { actor: OTHER });
	const paths = boardPaths(root, "demo");
	const rotated = commentRotatedFilePath(paths, item.number);
	writeFileSync(rotated, `${JSON.stringify({ v: 1, ts: 1, actor: { id: ACTOR, name: "tester", kind: "agent" }, body: "old" })}\n`);
	assert.equal(listComments(root, "demo", item.number).length, 3);
	assert.equal(archiveItem(root, "demo", item.number, { actor: ACTOR }).ok, true);

	const deleted = deleteItem(root, "demo", item.number, { actor: ACTOR });
	assert.equal(deleted.ok, true, JSON.stringify(deleted));
	assert.ok(deleted.ok);
	assert.equal(deleted.item.number, item.number);
	assert.equal(deleted.comments, 3, "the removed comment count is reported");
	assert.deepEqual(deleted.cleaned, []);

	assert.equal(getItem(root, "demo", item.number), null);
	assert.equal(existsSync(join(paths.itemsDir, `${item.number}.json`)), false);
	assert.equal(existsSync(commentFilePath(paths, item.number)), false);
	assert.equal(existsSync(rotated), false);
	assert.deepEqual(listComments(root, "demo", item.number), []);
	const lastEvent = listEvents(root, "demo").at(-1);
	assert.equal(lastEvent?.item, item.number);
	assert.equal(lastEvent?.op, "delete");
	assert.deepEqual(lastEvent?.patch, { title: [item.title, null] }, "the delete patch no longer carries a status");
	assert.equal(lastEvent?.actor.id, ACTOR);
	assert.equal(lastEvent?.rev, deleted.item.rev, "the delete event carries the rev the item died at");
	// the earlier history of the item stays in events.jsonl
	assert.ok(listEvents(root, "demo").some((event) => event.item === item.number && event.op === "create"));
});

test("deleteItem refuses a non-closed item unless force is true, and the refusal writes nothing", () => {
	const root = makeRoot();
	const item = create(root, "demo", "open item");
	const paths = boardPaths(root, "demo");
	const before = readFileSync(join(paths.itemsDir, `${item.number}.json`), "utf8");
	const eventsBefore = listEvents(root, "demo").length;
	const itemFile = join(paths.itemsDir, `${item.number}.json`);

	const refused = deleteItem(root, "demo", item.number, { actor: ACTOR });
	assert.equal(refused.ok, false);
	assert.ok(refused.ok === false);
	assert.equal(refused.error.code, "not-archived");
	assert.deepEqual(refused.error.fields, ["archived"]);
	assert.equal(refused.error.current?.number, item.number);
	assert.match(refused.error.message, /not closed/);
	assert.equal(readFileSync(itemFile, "utf8"), before, "no write on refusal");
	assert.equal(listEvents(root, "demo").length, eventsBefore, "no event on refusal");
	// an explicit force:false is not force
	const explicitFalse = deleteItem(root, "demo", item.number, { actor: ACTOR, force: false });
	assert.equal(explicitFalse.ok, false);
	assert.equal(explicitFalse.ok === false && explicitFalse.error.code, "not-archived");
	assert.equal(existsSync(itemFile), true);

	// force deletes an open item straight away
	const forced = deleteItem(root, "demo", item.number, { actor: ACTOR, force: true });
	assert.equal(forced.ok, true);
	assert.equal(forced.ok === true && forced.item.archived, undefined);
	assert.equal(existsSync(itemFile), false);

	// a closed item needs no force
	const closed = create(root, "demo", "closed item");
	assert.equal(archiveItem(root, "demo", closed.number, { actor: ACTOR }).ok, true);
	const deleted = deleteItem(root, "demo", closed.number, { actor: ACTOR });
	assert.equal(deleted.ok, true);
	assert.equal(deleted.ok === true && deleted.item.archived, true);
	assert.equal(listEvents(root, "demo").at(-1)?.op, "delete");
});

test("deleteItem clears references: a child's parent and incoming links get their own events", () => {
	const root = makeRoot();
	const target = create(root, "demo", "target");
	const child = create(root, "demo", "child", { parent: target.number });
	const linker = create(root, "demo", "linker");
	const keeper = create(root, "demo", "keeper");
	assert.equal(setParent(root, "demo", child.number, target.number, { actor: ACTOR }).ok, true);
	assert.equal(linkItems(root, "demo", linker.number, { type: "blocks", item: target.number }, { actor: ACTOR }).ok, true);
	assert.equal(linkItems(root, "demo", linker.number, { type: "relates", item: keeper.number }, { actor: ACTOR }).ok, true);
	// an item that is both a child and a linker: one write, two events
	const both = create(root, "demo", "both", { parent: target.number });
	assert.equal(linkItems(root, "demo", both.number, { type: "blocks", item: target.number }, { actor: ACTOR }).ok, true);
	assert.equal(archiveItem(root, "demo", target.number, { actor: ACTOR }).ok, true);

	const childRev = getItem(root, "demo", child.number)?.rev as number;
	const linkerRev = getItem(root, "demo", linker.number)?.rev as number;
	const bothRev = getItem(root, "demo", both.number)?.rev as number;
	const keeperRev = getItem(root, "demo", keeper.number)?.rev as number;

	const deleted = deleteItem(root, "demo", target.number, { actor: ACTOR });
	assert.equal(deleted.ok, true, JSON.stringify(deleted));
	assert.ok(deleted.ok);
	assert.deepEqual(
		deleted.cleaned.map((entry) => entry.number),
		[child.number, linker.number, both.number],
	);
	assert.deepEqual(deleted.cleaned, [
		{ number: child.number, parent: target.number },
		{ number: linker.number, links: [{ type: "blocks", item: target.number }] },
		{ number: both.number, parent: target.number, links: [{ type: "blocks", item: target.number }] },
	]);

	const childAfter = getItem(root, "demo", child.number);
	assert.equal(childAfter?.parent, undefined, "the child is now top-level");
	assert.equal("parent" in (childAfter as object), false);
	assert.equal(childAfter?.rev, childRev + 1, "a cleaned item bumps its rev");
	assert.equal(childAfter?.updatedBy.id, ACTOR);
	const childEvent = listEvents(root, "demo").find((event) => event.item === child.number && event.op === "parent");
	assert.deepEqual(childEvent?.patch, { parent: [target.number, null] });
	assert.equal(childEvent?.rev, childRev + 1);
	assert.equal(childEvent?.actor.id, ACTOR);

	const linkerAfter = getItem(root, "demo", linker.number);
	assert.deepEqual(linkerAfter?.links, [{ type: "relates", item: keeper.number }], "only the link to the deleted item goes");
	assert.equal(linkerAfter?.rev, linkerRev + 1);
	const linkerEvent = listEvents(root, "demo").find((event) => event.item === linker.number && event.op === "unlink");
	assert.deepEqual(linkerEvent?.patch, {
		links: [
			[{ type: "blocks", item: target.number }, { type: "relates", item: keeper.number }],
			[{ type: "relates", item: keeper.number }],
		],
	});
	assert.equal(linkerEvent?.rev, linkerRev + 1);

	const bothAfter = getItem(root, "demo", both.number);
	assert.equal(bothAfter?.parent, undefined);
	assert.deepEqual(bothAfter?.links, []);
	assert.equal(bothAfter?.rev, bothRev + 1, "parent + link on one item is a single write");
	const bothEvents = listEvents(root, "demo").filter((event) => event.item === both.number && event.actor.id === ACTOR);
	assert.deepEqual(
		bothEvents.slice(-2).map((event) => event.op),
		["parent", "unlink"],
		"one event per reference kind",
	);

	// an untouched item keeps its rev
	assert.equal(getItem(root, "demo", keeper.number)?.rev, keeperRev);
});

test("deleteItem guards expectedRev/base, refuses missing or unreadable items and never reuses a number", () => {
	const root = makeRoot();
	const one = create(root, "demo", "one");
	const two = create(root, "demo", "two");
	archiveItem(root, "demo", one.number, { actor: ACTOR });
	archiveItem(root, "demo", two.number, { actor: ACTOR });
	const paths = boardPaths(root, "demo");

	// expectedRev and base both fail with the current item
	const stale = deleteItem(root, "demo", one.number, { actor: ACTOR, expectedRev: 1 });
	assert.equal(stale.ok, false);
	assert.equal(stale.ok === false && stale.error.code, "conflict");
	assert.equal(stale.ok === false && stale.error.current?.rev, 2);
	assert.deepEqual(stale.ok === false && stale.error.fields, ["rev"]);
	const baseConflict = deleteItem(root, "demo", one.number, { actor: ACTOR, base: { title: "renamed" } });
	assert.equal(baseConflict.ok, false);
	assert.equal(baseConflict.ok === false && baseConflict.error.code, "conflict");
	assert.deepEqual(baseConflict.ok === false && baseConflict.error.fields, ["title"]);
	assert.equal(existsSync(join(paths.itemsDir, `${one.number}.json`)), true, "a conflict deletes nothing");

	const ok = deleteItem(root, "demo", one.number, { actor: ACTOR, expectedRev: 2, base: { title: "one" } });
	assert.equal(ok.ok, true);

	// deleting again (or an item that never existed) is not-found, never idempotent ok
	const again = deleteItem(root, "demo", one.number, { actor: ACTOR, force: true });
	assert.equal(again.ok, false);
	assert.equal(again.ok === false && again.error.code, "not-found");
	const ghost = deleteItem(root, "demo", 99, { actor: ACTOR, force: true });
	assert.equal(ghost.ok, false);
	assert.equal(ghost.ok === false && ghost.error.code, "not-found");
	assert.equal(deleteItem(root, "demo", 0, { actor: ACTOR }).ok, false);

	// an item file that exists but does not parse is reported, never removed
	const brokenFile = join(paths.itemsDir, "7.json");
	writeFileSync(brokenFile, "{not json");
	const broken = deleteItem(root, "demo", 7, { actor: ACTOR, force: true });
	assert.equal(broken.ok, false);
	assert.equal(broken.ok === false && broken.error.code, "not-found");
	assert.match(broken.ok === false ? broken.error.message : "", /could not be read/);
	assert.equal(readFileSync(brokenFile, "utf8"), "{not json", "unreadable data is left for a human");

	// numbers are never reused: the next create takes meta.nextNumber, not the freed one
	const three = create(root, "demo", "three");
	assert.equal(three.number, 3, "the deleted #1 is not handed out again");
	// even when meta.json lost its counter, deleting writes nextNumber = target + 1
	const meta = JSON.parse(readFileSync(paths.metaFile, "utf8"));
	meta.nextNumber = 1;
	writeFileSync(paths.metaFile, JSON.stringify(meta));
	const removed = deleteItem(root, "demo", two.number, { actor: ACTOR });
	assert.equal(removed.ok, true);
	assert.equal(JSON.parse(readFileSync(paths.metaFile, "utf8")).nextNumber, two.number + 1);
	const four = create(root, "demo", "four");
	assert.equal(four.number, 4);
});

test("deleteItem writes nextNumber back even when meta.json is missing or unreadable, so a deleted number is never reused", () => {
	// A. meta.json missing: the context falls back to maxItemNumber + 1, which would
	//    land back on the deleted number once its file is gone
	const missingRoot = makeRoot();
	create(missingRoot, "demo", "one");
	const second = create(missingRoot, "demo", "two");
	const missingPaths = boardPaths(missingRoot, "demo");
	rmSync(missingPaths.metaFile, { force: true });
	assert.equal(existsSync(missingPaths.metaFile), false);
	const removedWithNoMeta = deleteItem(missingRoot, "demo", second.number, { actor: ACTOR, force: true });
	assert.equal(removedWithNoMeta.ok, true, JSON.stringify(removedWithNoMeta));
	assert.equal(existsSync(missingPaths.metaFile), true, "the delete materialises meta.json with the bumped counter");
	assert.equal(JSON.parse(readFileSync(missingPaths.metaFile, "utf8")).nextNumber, second.number + 1);
	const nextMissing = create(missingRoot, "demo", "three");
	assert.equal(nextMissing.number, second.number + 1, "the deleted max number is not handed out again");

	// B. meta.json corrupt (`{broken json`): same fallback, same protection
	const brokenRoot = makeRoot();
	create(brokenRoot, "demo", "one");
	const secondBroken = create(brokenRoot, "demo", "two");
	const brokenPaths = boardPaths(brokenRoot, "demo");
	writeFileSync(brokenPaths.metaFile, "{broken json");
	const removedWithBrokenMeta = deleteItem(brokenRoot, "demo", secondBroken.number, { actor: ACTOR, force: true });
	assert.equal(removedWithBrokenMeta.ok, true, JSON.stringify(removedWithBrokenMeta));
	assert.equal(JSON.parse(readFileSync(brokenPaths.metaFile, "utf8")).nextNumber, secondBroken.number + 1);
	const nextBroken = create(brokenRoot, "demo", "three");
	assert.equal(nextBroken.number, secondBroken.number + 1, "a corrupt meta.json does not resurrect the deleted number");
	// deleting a number below nextNumber keeps the higher counter (max, never lower)
	const below = create(brokenRoot, "demo", "four");
	assert.equal(below.number, 4);
	assert.equal(archiveItem(brokenRoot, "demo", 1, { actor: ACTOR }).ok, true);
	assert.equal(deleteItem(brokenRoot, "demo", 1, { actor: ACTOR }).ok, true);
	assert.equal(JSON.parse(readFileSync(brokenPaths.metaFile, "utf8")).nextNumber, 5);
});

test("deleteItem guards base on links too: a stale links snapshot is a conflict", () => {
	const root = makeRoot();
	const target = create(root, "demo", "target");
	const other = create(root, "demo", "other");
	assert.equal(archiveItem(root, "demo", target.number, { actor: ACTOR }).ok, true);
	// the target gained a link after the caller read it
	assert.equal(linkItems(root, "demo", target.number, { type: "blocks", item: other.number }, { actor: OTHER }).ok, true);
	const staleLinks: unknown[] = [];
	const conflicted = deleteItem(root, "demo", target.number, {
		actor: ACTOR,
		base: { links: staleLinks },
	});
	assert.equal(conflicted.ok, false);
	assert.ok(conflicted.ok === false);
	assert.equal(conflicted.error.code, "conflict");
	assert.deepEqual(conflicted.error.fields, ["links"]);
	assert.equal(conflicted.error.current?.number, target.number);
	assert.equal(
		existsSync(join(boardPaths(root, "demo").itemsDir, `${target.number}.json`)),
		true,
		"a links conflict deletes nothing",
	);

	// with the links the caller actually saw, the delete goes through
	const fresh = getItem(root, "demo", target.number);
	const removed = deleteItem(root, "demo", target.number, {
		actor: ACTOR,
		base: { links: fresh?.links ?? [] },
	});
	assert.equal(removed.ok, true, JSON.stringify(removed));
});

test("deleteItem reports a held board lock, and Board.delete forwards to the same files", () => {
	const root = makeRoot();
	const item = create(root, "demo", "locked");
	archiveItem(root, "demo", item.number, { actor: ACTOR });
	const paths = boardPaths(root, "demo");
	const fd = openSync(paths.lockFile, "wx", 0o600);
	try {
		const blocked = deleteItem(root, "demo", item.number, { actor: ACTOR });
		assert.equal(blocked.ok, false);
		assert.equal(blocked.ok === false && blocked.error.code, "lock");
		assert.equal(existsSync(join(paths.itemsDir, `${item.number}.json`)), true, "a lock failure deletes nothing");
	} finally {
		closeSync(fd);
		rmSync(paths.lockFile, { force: true });
	}

	const board = openBoard(root, "handle");
	const created = board.create({ title: "via handle" }, { actor: ACTOR });
	assert.ok(created.ok);
	const number = created.item.number;
	assert.equal(board.delete(number, { actor: ACTOR }).ok, false, "an open item is refused through the handle");
	assert.equal(board.archive(number, { actor: ACTOR }).ok, true);
	const deleted = board.delete(number, { actor: ACTOR });
	assert.equal(deleted.ok, true);
	assert.equal(deleted.ok === true && deleted.item.number, number);
	assert.equal(board.events().at(-1)?.op, "delete");
	assert.equal(existsSync(join(board.paths.itemsDir, `${number}.json`)), false);
	assert.equal(board.list().some((entry) => entry.number === number), false);
});
