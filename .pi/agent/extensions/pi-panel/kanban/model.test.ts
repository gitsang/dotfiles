import assert from "node:assert/strict";
import test from "node:test";
import {
	BOARD_SCHEMA_VERSION,
	CALLSIGN_ENV,
	ORDER_STEP,
	USER_ENV,
	agentActor,
	boardConfigFromColumns,
	boardListsFor,
	canonicalScopedLabel,
	compareItems,
	defaultBoardConfig,
	defaultColumns,
	humanActor,
	isScopedLabel,
	itemInList,
	itemKey,
	jsonEqual,
	labelMatches,
	labelName,
	labelScope,
	listForId,
	listIdForLabel,
	listMoveLabels,
	listName,
	needsReindex,
	normalizeActor,
	normalizeBoardConfig,
	normalizeBoardMeta,
	normalizeColumn,
	normalizeColumns,
	normalizeComment,
	normalizeEvent,
	normalizeItem,
	normalizeItemLink,
	normalizeProject,
	normalizeProjectsFile,
	parseItemKey,
	reindexedOrders,
	resolveActor,
	serializeBoardConfig,
	serializeGlobalBoard,
	slugifyProjectId,
	tailOrder,
	touchParticipant,
	visibleLists,
	withScopedLabel,
	withoutScopedLabel,
	type BoardConfig,
	type BoardList,
	type KanbanItem,
} from "./model.ts";

const CTX = { project: "demo", number: 7 };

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

test("defaultColumns are the five documented columns with canonical ids and one done column", () => {
	const columns = defaultColumns();
	assert.deepEqual(
		columns.map((column) => column.id),
		["doing", "todo", "planning", "idea", "done"],
	);
	for (const column of columns) {
		assert.equal(column.canonical, column.id);
		assert.equal(typeof column.name, "string");
		assert.ok(column.name.length > 0);
	}
	assert.deepEqual(
		columns.filter((column) => column.done).map((column) => column.id),
		["done"],
	);
	// a fresh copy every call: one board can not mutate another's defaults
	assert.notEqual(defaultColumns()[0], columns[0]);
});

test("normalizeColumns drops garbage and duplicate ids", () => {
	assert.deepEqual(normalizeColumns(null), []);
	assert.deepEqual(normalizeColumns("doing"), []);
	assert.deepEqual(normalizeColumns([1, null, "x", {}, { id: "  " }]), []);
	const columns = normalizeColumns([
		{ id: "doing", name: "Doing" },
		{ id: "doing", name: "Duplicate" },
		{ name: "Shipped", canonical: "done", done: true },
		{ id: "Blocked", name: "Blocked" },
	]);
	assert.deepEqual(
		columns.map((column) => [column.id, column.name, column.canonical, column.done]),
		[
			["doing", "Doing", "doing", false],
			["shipped", "Shipped", "done", true],
			["blocked", "Blocked", "blocked", false],
		],
	);
});

test("normalizeColumn defaults canonical to the id and done to canonical === done", () => {
	assert.deepEqual(normalizeColumn({ id: "done" }), {
		id: "done",
		name: "done",
		canonical: "done",
		done: true,
	});
	assert.deepEqual(normalizeColumn({ id: "shipping", canonical: "done" }), {
		id: "shipping",
		name: "shipping",
		canonical: "done",
		done: true,
	});
	assert.deepEqual(normalizeColumn({ id: "shipping", canonical: "done", done: false }), {
		id: "shipping",
		name: "shipping",
		canonical: "done",
		done: false,
	});
	assert.equal(normalizeColumn({ id: "" }), null);
});

test("normalizeItem keeps garbage items readable: unknown fields dropped, bad fields repaired", () => {
	assert.equal(normalizeItem(null, CTX), null);
	assert.equal(normalizeItem("nope", CTX), null);
	assert.equal(normalizeItem([], CTX), null);

	const item = normalizeItem(
		{
			v: 99,
			number: 42,
			title: "  Fix the thing  ",
			description: "body",
			status: "doing",
			order: "nope",
			assignees: ["agent:a", 42, "", "agent:a", "  agent:b  "],
			labels: ["bug", null, "bug"],
			links: [{ type: "blocks", item: 3 }, { type: "BLOCKS", item: "x" }, { type: "relates", item: 3 }],
			comments: -3,
			rev: 2.5,
			closedAt: "soon",
			parent: 7,
			weight: Number.NaN,
			startDate: "2025-13-99",
			dueDate: "2026-01-31",
			archived: "yes",
			extra: { nested: true },
		},
		CTX,
	);
	assert.ok(item);
	// the file name is authoritative for the number, and the board for the project
	assert.equal(item.number, 7);
	assert.equal(item.project, "demo");
	assert.equal(item.title, "Fix the thing");
	assert.equal("status" in item, false, "the removed status field is dropped");
	assert.equal(item.order, 0);
	assert.deepEqual(item.assignees, ["agent:a", "agent:b"]);
	assert.deepEqual(item.labels, ["bug"]);
	assert.deepEqual(item.links, [
		{ type: "blocks", item: 3 },
		{ type: "relates", item: 3 },
	]);
	assert.equal(item.comments, 0);
	assert.equal(item.rev, 1);
	assert.equal(item.closedAt, null);
	// a self-parent is dropped
	assert.equal(item.parent, undefined);
	assert.equal(item.weight, undefined);
	assert.equal(item.startDate, undefined);
	assert.equal(item.dueDate, "2026-01-31");
	assert.equal(item.archived, undefined);
	assert.equal("extra" in item, false);
	assert.equal(item.v, 1);
	// createdBy/updatedBy fall back to a placeholder instead of failing
	assert.equal(item.createdBy.kind, "agent");
	assert.equal(item.updatedBy.id, item.createdBy.id);
});

test("normalizeItem keeps one label per scope: a hand-edited double label collapses", () => {
	const ctx = { project: "demo", number: 1 };
	// two labels of one scope in the file (a hand edit, or an old writer): the last
	// one wins and the scoped label is canonicalised — one card, one list
	const one = normalizeItem(
		{ title: "x", labels: ["state::todo", "state::doing", "bug", "state::Doing"] },
		ctx,
	);
	assert.ok(one);
	assert.deepEqual(one.labels, ["bug", "state::doing"], "the last label of the scope wins, canonicalised");
	// several scopes are de-duplicated independently and unscoped labels are kept
	const two = normalizeItem(
		{ title: "y", labels: ["priority::low", "bug", "priority::high", "state::todo", "area::ui", "Area::API"] },
		ctx,
	);
	assert.ok(two);
	assert.deepEqual(two.labels, ["bug", "priority::high", "state::todo", "area::api"]);
	// an item without scoped labels is untouched
	const plain = normalizeItem({ title: "z", labels: ["bug", "feat"] }, ctx);
	assert.ok(plain);
	assert.deepEqual(plain.labels, ["bug", "feat"]);
});

test("normalizeItem drops a legacy status field and accepts a foreign parent", () => {
	const item = normalizeItem({ title: "x", status: "blocked-on-review", parent: 3, closedAt: 1234.9 }, CTX);
	assert.ok(item);
	assert.equal("status" in item, false, "a legacy status is never parsed into the item");
	assert.equal(item.parent, 3);
	assert.equal(item.closedAt, 1234);
});

test("normalizeBoardMeta falls back to registry columns/labels and a sane nextNumber", () => {
	const fallback = {
		columns: defaultColumns(),
		labels: ["bug", "feat"],
		nextNumber: 12,
	};
	const fromNull = normalizeBoardMeta(null, fallback);
	assert.deepEqual(fromNull.columns, fallback.columns);
	assert.deepEqual(fromNull.labels, ["bug", "feat"]);
	assert.equal(fromNull.nextNumber, 12);

	const repaired = normalizeBoardMeta(
		{ columns: "nope", labels: [1, " "], nextNumber: 0 },
		fallback,
	);
	assert.deepEqual(repaired.columns, fallback.columns);
	assert.deepEqual(repaired.labels, ["bug", "feat"]);
	assert.equal(repaired.nextNumber, 12);

	const kept = normalizeBoardMeta(
		{
			columns: [{ id: "shipping", canonical: "done" }],
			labels: ["ops"],
			nextNumber: 4,
		},
		fallback,
	);
	assert.deepEqual(
		kept.columns.map((column) => column.id),
		["shipping"],
	);
	assert.deepEqual(kept.labels, ["ops"]);
	assert.equal(kept.nextNumber, 4);
});

test("normalizeProject and normalizeProjectsFile are lenient and de-duplicate ids", () => {
	assert.equal(normalizeProject(null), null);
	assert.equal(normalizeProject({ name: "no id" }), null);
	const project = normalizeProject({
		id: "My Board",
		description: "  what it is  ",
		repos: [{ remote: "git@github.com:a/b.git" }, "not a repo", { branch: "main" }],
		paths: ["/a", 4, "/a", " "],
		columns: [{ id: "doing" }, { id: "doing" }],
		labels: ["bug", "bug"],
		createdAt: 10,
		updatedAt: "x",
		extra: 1,
	});
	assert.ok(project);
	assert.equal(project.id, "my-board");
	assert.equal(project.name, "my-board");
	assert.equal(project.description, "what it is");
	assert.deepEqual(project.repos, [{ remote: "git@github.com:a/b.git" }, { path: "not a repo" }]);
	assert.deepEqual(project.paths, ["/a"]);
	assert.deepEqual(
		project.columns.map((column) => column.id),
		["doing"],
	);
	assert.deepEqual(project.labels, ["bug"]);
	assert.equal(project.createdAt, 10);
	assert.equal(project.updatedAt, 10);

	const file = normalizeProjectsFile({
		v: 1,
		projects: [project, { id: "my-board", name: "dup" }, { name: "bad" }, "x"],
	});
	assert.equal(file.v, 1);
	assert.deepEqual(
		file.projects.map((entry) => entry.id),
		["my-board"],
	);
	assert.deepEqual(normalizeProjectsFile("garbage"), { v: 1, projects: [] });
});

test("normalizeProjectsFile carries a globalBoard, keeps an explicit lists: [] and leaves it absent otherwise", () => {
	// a store that never configured a global board stays WITHOUT one (no key is
	// invented), so `readGlobalBoard` can fall back to the empty default board
	const plain = normalizeProjectsFile({ v: 1, projects: [] });
	assert.equal("globalBoard" in plain, false);
	assert.equal(normalizeProjectsFile("garbage").globalBoard, undefined);

	// the stored shape round-trips: `serializeGlobalBoard` drops `migratedAt`
	const stored = normalizeProjectsFile({
		v: 1,
		projects: [],
		globalBoard: { lists: [{ id: "state-todo", kind: "label", label: "state::todo" }], showClosedList: true },
	});
	assert.ok(stored.globalBoard);
	assert.deepEqual(stored.globalBoard.lists, [
		{ id: "state-todo", kind: "label", label: "state::todo", name: "Todo" },
	]);
	assert.equal(stored.globalBoard.showOpenList, true, "an absent showOpenList falls back to the default");
	assert.equal(stored.globalBoard.showClosedList, true);
	assert.deepEqual(serializeGlobalBoard(stored.globalBoard), {
		lists: [{ id: "state-todo", kind: "label", label: "state::todo" }],
		showOpenList: true,
		showClosedList: true,
	});
	assert.deepEqual(normalizeProjectsFile(stored).globalBoard, stored.globalBoard, "a second pass is a no-op");

	// `lists: []` is a real value (a board with Open/Closed only) and must stick
	const emptied = normalizeProjectsFile({ v: 1, projects: [], globalBoard: { lists: [], showOpenList: false } });
	assert.deepEqual(emptied.globalBoard, { lists: [], showOpenList: false, showClosedList: false });

	// a global board is never migrated: no `migratedAt` survives serialization
	const stamped = normalizeProjectsFile({
		v: 1,
		projects: [],
		globalBoard: { lists: [], migratedAt: 123 },
	});
	assert.equal(stamped.globalBoard?.migratedAt, 123, "readers keep the field");
	assert.equal("migratedAt" in serializeGlobalBoard(stamped.globalBoard as BoardConfig), false);

	// a non-object globalBoard is ignored, not invented
	assert.equal("globalBoard" in normalizeProjectsFile({ v: 1, projects: [], globalBoard: "nope" }), false);
});

test("normalizeItemLink validates type and item number", () => {
	assert.deepEqual(normalizeItemLink({ type: "Blocks", item: 2 }), { type: "blocks", item: 2 });
	assert.equal(normalizeItemLink({ type: "blocks", item: 0 }), null);
	assert.equal(normalizeItemLink({ type: "not a type", item: 2 }), null);
	assert.equal(normalizeItemLink({ item: 2 }), null);
});

test("normalizeEvent keeps only known ops and 2-tuples in patch", () => {
	assert.equal(normalizeEvent(null), null);
	assert.equal(normalizeEvent({ ts: 1, item: 2, op: "explode" }), null);
	assert.equal(normalizeEvent({ ts: 1, item: 0, op: "create" }), null);
	const event = normalizeEvent({
		ts: 5.9,
		item: 3,
		op: "move",
		actor: { id: "agent:a", kind: "agent", name: "a" },
		patch: { status: ["todo", "doing"], order: "bad", extra: [1, 2, 3] },
		rev: 4,
	});
	assert.ok(event);
	assert.equal(event.ts, 5);
	assert.equal(event.op, "move");
	assert.deepEqual(event.patch, { status: ["todo", "doing"] });
	assert.equal(event.rev, 4);
});

test("normalizeEvent accepts the delete op and still drops unknown ops", () => {
	const deleted = normalizeEvent({
		ts: 6,
		item: 3,
		op: "delete",
		actor: { id: "agent:a", kind: "agent", name: "a" },
		patch: { title: ["gone", null] },
		rev: 5,
	});
	assert.ok(deleted);
	assert.equal(deleted.op, "delete");
	assert.deepEqual(deleted.patch, { title: ["gone", null] });
	assert.equal(deleted.rev, 5);
	// a near-miss spelling is still not an op
	assert.equal(normalizeEvent({ ts: 1, item: 2, op: "deleted" }), null);
	assert.equal(normalizeEvent({ ts: 1, item: 2, op: "remove" }), null);
});

test("normalizeComment rejects an empty body and clips to the comment cap", () => {
	assert.equal(normalizeComment({ ts: 1, body: "   " }), null);
	assert.equal(normalizeComment("x"), null);
	const comment = normalizeComment({ ts: 2, body: "hi", actor: "agent:a" });
	assert.ok(comment);
	assert.equal(comment.body, "hi");
	assert.equal(comment.actor.id, "agent:a");
	const long = normalizeComment({ ts: 2, body: "x".repeat(9000) });
	assert.equal(long?.body.length, 8000);
});

test("actor resolution: explicit → callsign → session name → agent:<sessionId8>", () => {
	withEnv({ [CALLSIGN_ENV]: undefined }, () => {
		assert.deepEqual(resolveActor({ explicit: "alice" }), { id: "alice", kind: "agent", name: "alice" });
		assert.deepEqual(resolveActor({ explicit: "human:sang" }), {
			id: "human:sang",
			kind: "human",
			name: "sang",
		});
		assert.deepEqual(resolveActor({ explicit: { id: "agent:x", kind: "agent", name: "X" } }), {
			id: "agent:x",
			kind: "agent",
			name: "X",
		});
		assert.deepEqual(resolveActor({ explicit: { name: "bob" } }), {
			id: "agent:bob",
			kind: "agent",
			name: "bob",
		});

		// the environment only fills in what the caller did not pass
		assert.deepEqual(
			resolveActor({ callsign: "pi-extension-2", sessionName: "main", sessionId: "12345678-abcd" }),
			{ id: "agent:pi-extension-2", kind: "agent", name: "pi-extension-2" },
		);
		assert.deepEqual(resolveActor({ sessionName: "main", sessionId: "12345678-abcd" }), {
			id: "agent:main",
			kind: "agent",
			name: "main",
		});
		assert.deepEqual(resolveActor({ sessionId: "12345678-abcd" }), {
			id: "agent:12345678",
			kind: "agent",
			name: "12345678",
		});
		// explicit beats the environment
		assert.deepEqual(resolveActor({ explicit: "carol", callsign: "env-callsign" }), {
			id: "carol",
			kind: "agent",
			name: "carol",
		});

		withEnv({ [CALLSIGN_ENV]: "env-bot", [USER_ENV]: "sang" }, () => {
			assert.deepEqual(agentActor(), { id: "agent:env-bot", kind: "agent", name: "env-bot" });
			assert.deepEqual(humanActor(), { id: "human:sang", kind: "human", name: "sang" });
			assert.deepEqual(agentActor({ explicit: "dave" }), { id: "dave", kind: "agent", name: "dave" });
		});
		withEnv({ [CALLSIGN_ENV]: undefined, [USER_ENV]: "sang" }, () => {
			assert.deepEqual(agentActor({ sessionId: "abcdef0123456789" }), {
				id: "agent:abcdef01",
				kind: "agent",
				name: "abcdef01",
			});
		});
		assert.equal(normalizeActor("  "), null);
	});
});

test("itemKey and parseItemKey round-trip the external id", () => {
	assert.equal(itemKey("demo", 7), "demo#7");
	assert.deepEqual(parseItemKey("demo#7"), { project: "demo", number: 7 });
	assert.equal(parseItemKey("Demo#7"), null);
	assert.equal(parseItemKey("demo#0"), null);
	assert.equal(parseItemKey("demo"), null);
});

test("slugifyProjectId produces a valid id from any name", () => {
	assert.equal(slugifyProjectId("My Cool Project"), "my-cool-project");
	assert.equal(slugifyProjectId("  pi_panel!  "), "pi-panel");
	assert.equal(slugifyProjectId("---"), "project");
	assert.equal(slugifyProjectId("a".repeat(80)).length, 48);
	assert.match(slugifyProjectId("Über Projekt"), /^[a-z0-9][a-z0-9-]*$/);
});

test("order helpers: tail append, gap detection and re-spacing", () => {
	assert.equal(tailOrder([]), ORDER_STEP);
	assert.equal(tailOrder([{ order: ORDER_STEP }, { order: 3 * ORDER_STEP }]), 4 * ORDER_STEP);

	assert.equal(needsReindex([]), false);
	assert.equal(needsReindex([{ order: 1 }, { order: 2 }]), false);
	// a gap below ORDER_MIN_GAP can not be split any further
	assert.equal(needsReindex([{ order: 1 }, { order: 1 + 1e-9 }]), true);
	assert.equal(needsReindex([{ order: 1 }, { order: 1 }]), true);
	assert.equal(needsReindex([{ order: Number.NaN }]), true);
	assert.deepEqual(reindexedOrders([{ order: 0 }, { order: 0 }, { order: 0 }]), [
		ORDER_STEP,
		2 * ORDER_STEP,
		3 * ORDER_STEP,
	]);

	const a = { order: 1, number: 2 } as KanbanItem;
	const b = { order: 1, number: 1 } as KanbanItem;
	assert.equal(compareItems(a, b) > 0, true);
	assert.equal(compareItems({ order: 0, number: 9 } as KanbanItem, b) < 0, true);
});

test("jsonEqual treats null and undefined as equal and compares deeply", () => {
	assert.equal(jsonEqual(undefined, null), true);
	assert.equal(jsonEqual(null, null), true);
	assert.equal(jsonEqual({ a: 1 }, { a: 1 }), true);
	assert.equal(jsonEqual({ a: 1 }, { a: 2 }), false);
	assert.equal(jsonEqual([1, 2], [1, 2]), true);
	assert.equal(jsonEqual(["a"], ["a", "b"]), false);
	assert.equal(jsonEqual({ a: undefined, b: 1 }, { b: 1 }), true);
});

test("touchParticipant upserts by actor id and keeps the newest timestamp", () => {
	const first = touchParticipant([], { id: "agent:a", kind: "agent", name: "a" }, 100);
	assert.deepEqual(first, [{ id: "agent:a", kind: "agent", name: "a", lastAt: 100 }]);
	const second = touchParticipant(first, { id: "agent:a", kind: "agent", name: "a2" }, 200);
	assert.deepEqual(second, [{ id: "agent:a", kind: "agent", name: "a2", lastAt: 200 }]);
	const older = touchParticipant(second, { id: "agent:a", kind: "agent", name: "a3" }, 50);
	assert.deepEqual(older, [{ id: "agent:a", kind: "agent", name: "a3", lastAt: 200 }]);
});

// ---------------------------------------------------------------------------
// Scoped labels
// ---------------------------------------------------------------------------

test("labelScope/labelName/isScopedLabel split scoped labels (any scope, none special)", () => {
	assert.equal(labelScope("state::doing"), "state");
	assert.equal(labelScope("priority::high"), "priority");
	assert.equal(labelScope("bug"), undefined);
	assert.equal(labelScope("::leading"), undefined);
	assert.equal(labelScope("trailing::"), undefined);
	assert.equal(labelScope(""), undefined);

	assert.equal(labelName("state::doing"), "doing");
	assert.equal(labelName("priority::high"), "high");
	assert.equal(labelName("bug"), "bug");
	assert.equal(labelName("state::doing::extra"), "doing::extra");

	assert.equal(isScopedLabel("state::doing"), true);
	assert.equal(isScopedLabel("bug"), false);
	assert.equal(isScopedLabel("state::"), false);

	assert.equal(canonicalScopedLabel(" Priority::High "), "priority::high");
	assert.equal(canonicalScopedLabel("STATE::Done"), "state::done");
	assert.equal(canonicalScopedLabel("bug"), "bug");
});

test("withScopedLabel canonicalises every scope: state is an ordinary scoped label", () => {
	assert.deepEqual(withScopedLabel(["state::todo", "bug"], "state::Doing"), ["state::doing", "bug"]);
	assert.deepEqual(withScopedLabel([], "priority::High"), ["priority::high"]);
	assert.deepEqual(withScopedLabel([], "Doing"), ["Doing"], "an unscoped word is just appended");
	assert.deepEqual(withScopedLabel(["state::Doing"], "state::Doing"), ["state::doing"], "idempotent");
	assert.deepEqual(withScopedLabel(["priority::low"], "priority::High"), ["priority::high"]);
	// `state::*` is no whitelist: any state name can be written
	assert.deepEqual(withScopedLabel(["state::todo"], "state::blocked"), ["state::blocked"]);
	// an unscoped label is added next to the scoped ones and never replaces one
	assert.deepEqual(withScopedLabel(["state::todo"], "yauth"), ["state::todo", "yauth"]);
});

test("withScopedLabel keeps one label per scope and is idempotent", () => {
	assert.deepEqual(withScopedLabel([], "state::todo"), ["state::todo"]);
	assert.deepEqual(withScopedLabel(["state::todo", "bug"], "state::doing"), ["state::doing", "bug"]);
	// calling it twice yields the same list
	const once = withScopedLabel(["state::todo", "bug"], "state::doing");
	assert.deepEqual(withScopedLabel(once, "state::doing"), once);
	// duplicates of one scope collapse onto the new label
	assert.deepEqual(withScopedLabel(["state::todo", "state::doing", "bug"], "state::done"), [
		"state::done",
		"bug",
	]);
	// another scope is untouched
	assert.deepEqual(withScopedLabel(["state::todo", "priority::low"], "priority::high"), [
		"state::todo",
		"priority::high",
	]);
	// an unscoped label is appended once
	assert.deepEqual(withScopedLabel(["bug"], "ui"), ["bug", "ui"]);
	assert.deepEqual(withScopedLabel(["bug", "ui"], "ui"), ["bug", "ui"]);
	// an empty label changes nothing
	assert.deepEqual(withScopedLabel(["bug"], "  "), ["bug"]);
	// the input list is never mutated
	const original = ["state::todo"];
	withScopedLabel(original, "state::doing");
	assert.deepEqual(original, ["state::todo"]);
});

test("withoutScopedLabel drops one scope and leaves the rest", () => {
	assert.deepEqual(withoutScopedLabel(["state::todo", "bug", "priority::low"], "state"), [
		"bug",
		"priority::low",
	]);
	assert.deepEqual(withoutScopedLabel(["state::todo"], "state"), []);
	assert.deepEqual(withoutScopedLabel(["bug"], "  "), ["bug"]);
});

test("labelMatches: the full label or the short name of any scope", () => {
	assert.equal(labelMatches(["state::doing", "bug"], "bug"), true);
	assert.equal(labelMatches(["state::doing", "bug"], "state::doing"), true);
	assert.equal(labelMatches(["state::doing", "bug"], "doing"), true, "short name of a scoped label");
	// case-insensitive on both spellings
	assert.equal(labelMatches(["state::Doing"], "state::doing"), true);
	assert.equal(labelMatches(["state::Doing"], "doing"), true);
	assert.equal(labelMatches(["state::Doing"], "state::Doing"), true);
	// any scope, not just `state`
	assert.equal(labelMatches(["priority::high"], "priority::high"), true);
	assert.equal(labelMatches(["priority::high"], "high"), true);
	assert.equal(labelMatches(["yauth"], "yauth"), true, "an unscoped label is matched by name");
	// no aliases, no status fallback
	assert.equal(labelMatches(["state::idea"], "planning"), false);
	assert.equal(labelMatches(["state::doing"], "state::todo"), false);
	assert.equal(labelMatches(["state::doing"], "priority::high"), false);
	assert.equal(labelMatches(["state::doing"], ""), false);
	assert.equal(labelMatches([], "doing"), false);
	assert.equal(labelMatches([], "state::doing"), false);
});

// ---------------------------------------------------------------------------
// Board lists
// ---------------------------------------------------------------------------

/**
 * A board with four label lists, spelled out wherever a test needs label lists
 * to render: the kernel has no seeded default board any more (a new board is
 * Open/Closed only), so nothing may lean on one.
 */
function labelBoard(): BoardConfig {
	return normalizeBoardConfig({ lists: ["state::doing", "state::todo", "state::idea", "state::done"] });
}
const LABEL_BOARD_IDS = ["state-doing", "state-todo", "state-idea", "state-done"];

test("the kernel exports no state-specific API: the seed moved into the migration", async () => {
	const model = await import("./model.ts");
	for (const name of ["STATE_SCOPE", "STATE_LABELS", "DEFAULT_STATE", "stateLabel", "normalizeStateName", "isStateLabel"]) {
		assert.equal(name in model, false, `${name} must not exist any more`);
	}
	// not even a seed: the historical seed labels are private to the migration now
	assert.equal("SEED_BOARD_LABELS" in model, false, "no seeded label names in the kernel");
	const migrate = await import("./migrate.ts");
	assert.equal("SEED_BOARD_LABELS" in migrate, false, "the seed is private to the migration module");
});

test("defaultBoardConfig: no label lists at all, Open shown and Closed hidden", () => {
	const config = defaultBoardConfig();
	assert.deepEqual(config.lists, [], "a new board starts with Open/Closed only, like a fresh GitLab project");
	assert.equal(config.showOpenList, true);
	assert.equal(config.showClosedList, false);
	assert.equal(config.migratedAt, undefined);
	// the board meta schema version the store stamps (and the migration gates on)
	assert.equal(BOARD_SCHEMA_VERSION, 3);
});

test("boardConfigFromColumns: column text becomes its own label column (no scope forced, no alias)", () => {
	const config = boardConfigFromColumns(defaultColumns());
	assert.deepEqual(
		config.lists.map((list) => [list.id, list.label]),
		[
			["doing", "doing"],
			["todo", "todo"],
			["planning", "planning"],
			["idea", "idea"],
			["done", "done"],
		],
		"the legacy columns are plain labels: `planning` is not folded into `idea` and no `state::` scope is forced",
	);
	assert.equal(config.showOpenList, true);
	assert.equal(config.showClosedList, false);

	const custom = boardConfigFromColumns([
		{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
		{ id: "shipping", name: "Shipping", canonical: "done", done: true },
		{ id: "blocked", name: "Blocked", canonical: "blocked", done: false },
		{ id: "dup", name: "Dup", canonical: "todo", done: false },
	]);
	assert.deepEqual(
		custom.lists.map((list) => [list.id, list.label, list.name]),
		[
			["todo", "todo", "Todo"],
			["done", "done", "Done"],
			["blocked", "blocked", "Blocked"],
		],
		"order follows the columns, duplicates merge",
	);

	// a scoped column text keeps its scope and is canonicalised like any label
	const scoped = boardConfigFromColumns([
		{ id: "high", name: "High", canonical: "Priority::High", done: false },
		{ id: "yauth", name: "Yauth", canonical: "yauth", done: false },
		{ id: "up", name: "Up", canonical: "Area::UI", done: false },
	]);
	assert.deepEqual(
		scoped.lists.map((list) => [list.id, list.label, list.name]),
		[
			["priority-high", "priority::high", "High"],
			["yauth", "yauth", "Yauth"],
			["area-ui", "area::ui", "Ui"],
		],
		"every label column is equal: scoped and unscoped alike",
	);

	// empty or invalid columns fall back to the default board
	assert.deepEqual(boardConfigFromColumns([]), defaultBoardConfig());
	assert.deepEqual(boardConfigFromColumns([{ id: "", name: "", canonical: "", done: false }]), defaultBoardConfig());
	assert.deepEqual(boardConfigFromColumns(undefined as never), defaultBoardConfig());
});

test("normalizeBoardConfig is lenient and merges a partial patch onto a fallback", () => {
	// nothing usable: the default board
	assert.deepEqual(normalizeBoardConfig(undefined), defaultBoardConfig());
	assert.deepEqual(normalizeBoardConfig("nope"), defaultBoardConfig());
	assert.deepEqual(normalizeBoardConfig({}), defaultBoardConfig());

	// garbage entries are dropped one by one
	const lenient = normalizeBoardConfig({
		lists: [
			{ id: "state-doing", kind: "label", label: "state::doing" },
			"state::todo",
			{ kind: "open" },
			{ kind: "closed" },
			{ kind: "label" },
			{ kind: "label", label: "x".repeat(49) },
			42,
			{ id: "mine", kind: "label", label: "priority::high" },
			{ id: "dup", kind: "label", label: "state::doing" },
		],
		showOpenList: "yes",
		showClosedList: true,
		migratedAt: 1234.9,
	});
	assert.deepEqual(
		lenient.lists.map((list) => [list.id, list.label, list.name]),
		[
			["state-doing", "state::doing", "Doing"],
			["state-todo", "state::todo", "Todo"],
			["mine", "priority::high", "High"],
		],
	);
	assert.equal(lenient.showOpenList, true, "a non-boolean falls back to the fallback value");
	assert.equal(lenient.showClosedList, true);
	assert.equal(lenient.migratedAt, 1234);

	// a partial patch keeps the fallback's fields it does not mention
	const base = defaultBoardConfig();
	const merged = normalizeBoardConfig({ showClosedList: true }, base);
	assert.equal(merged.showClosedList, true);
	assert.equal(merged.showOpenList, true);
	assert.deepEqual(merged.lists, base.lists);
	// an all-garbage `lists` keeps the fallback lists instead of wiping them
	assert.deepEqual(normalizeBoardConfig({ lists: [{ kind: "open" }] }, base).lists, base.lists);
	// …but an EXPLICIT empty array means "no label lists": the last list can be
	// removed (GitLab allows a board that only has Open/Closed)
	assert.deepEqual(normalizeBoardConfig({ lists: [] }, base).lists, [], "lists: [] is legal, never a fallback");
	assert.deepEqual(normalizeBoardConfig({ lists: [] }).lists, []);
	assert.equal(normalizeBoardConfig({ lists: [] }, base).showOpenList, base.showOpenList, "the toggles still merge");
	// absent `lists` still keeps the fallback's
	assert.deepEqual(normalizeBoardConfig({ showClosedList: true }, base).lists, base.lists);
	// …and the empty config round-trips through the persisted shape
	const emptyBoard = normalizeBoardConfig({ lists: [], showOpenList: true, showClosedList: true }, base);
	assert.deepEqual(serializeBoardConfig(emptyBoard).lists, []);
	assert.deepEqual(normalizeBoardConfig(serializeBoardConfig(emptyBoard)).lists, [], "a stored empty board stays empty");

	// the persisted shape carries no derived names
	assert.deepEqual(serializeBoardConfig(lenient), {
		lists: [
			{ id: "state-doing", kind: "label", label: "state::doing" },
			{ id: "state-todo", kind: "label", label: "state::todo" },
			{ id: "mine", kind: "label", label: "priority::high" },
		],
		showOpenList: true,
		showClosedList: true,
		migratedAt: 1234,
	});
});

test("listIdForLabel slugs the label, reserves open/closed and suffixes collisions", () => {
	assert.equal(listIdForLabel("state::doing"), "state-doing");
	assert.equal(listIdForLabel("state::todo"), "state-todo");
	assert.equal(listIdForLabel("priority::high"), "priority-high");
	assert.equal(listIdForLabel("bug"), "bug");
	assert.equal(listIdForLabel("State::Doing"), "state-doing");
	assert.equal(listIdForLabel("open"), "open-2", "`open` is the Open list id");
	assert.equal(listIdForLabel("closed"), "closed-2", "`closed` is the Closed list id");
	assert.equal(listIdForLabel("state::doing", ["state-doing"]), "state-doing-2");
	assert.equal(listIdForLabel("state::doing", ["state-doing", "state-doing-2"]), "state-doing-3");
	assert.equal(listIdForLabel("   "), "list");
});

test("listName capitalises the label short name and names Open/Closed", () => {
	assert.equal(listName({ kind: "label", label: "state::doing" }), "Doing");
	assert.equal(listName({ kind: "label", label: "state::idea" }), "Idea");
	assert.equal(listName({ kind: "label", label: "priority::high" }), "High");
	assert.equal(listName({ kind: "label", label: "bug" }), "Bug");
	assert.equal(listName({ kind: "open" }), "Open");
	assert.equal(listName({ kind: "closed" }), "Closed");
	assert.equal(listName({ kind: "label", label: "" }), "List");
});

test("visibleLists renders [Open] + label lists + [Closed] and honours the flags", () => {
	// the empty default board renders Open alone (Closed on request)
	assert.deepEqual(visibleLists(defaultBoardConfig()).map((list) => list.id), ["open"]);
	assert.deepEqual(visibleLists(defaultBoardConfig(), { showClosedList: true }).map((list) => list.id), [
		"open",
		"closed",
	]);
	const config = labelBoard();
	assert.deepEqual(visibleLists(config).map((list) => list.id), ["open", ...LABEL_BOARD_IDS]);
	assert.deepEqual(visibleLists(config, { showClosedList: true }).map((list) => list.id), [
		"open",
		...LABEL_BOARD_IDS,
		"closed",
	]);
	assert.deepEqual(visibleLists(config, { showOpenList: false }).map((list) => list.id), LABEL_BOARD_IDS);
	assert.deepEqual(
		visibleLists({ ...config, showOpenList: false, showClosedList: true }).map((list) => list.id),
		[...LABEL_BOARD_IDS, "closed"],
	);
	// an override wins over the stored flag in both directions
	assert.deepEqual(
		visibleLists({ ...config, showClosedList: true }, { showClosedList: false }).map((list) => list.id),
		["open", ...LABEL_BOARD_IDS],
	);
});

test("listForId resolves ids, full labels and short names (any label, no alias)", () => {
	const config = labelBoard();
	assert.equal(listForId(config, "state-doing")?.label, "state::doing");
	assert.equal(listForId(config, "state::doing")?.name, "Doing");
	assert.equal(listForId(config, "doing")?.id, "state-doing");
	assert.equal(listForId(config, "Doing")?.id, "state-doing");
	assert.equal(listForId(config, "planning"), undefined, "no aliases of any kind");
	assert.equal(listForId(config, "open")?.kind, "open");
	assert.equal(listForId(config, "closed")?.kind, "closed");
	assert.equal(listForId(config, "Closed")?.kind, "closed");
	assert.equal(listForId(config, "nowhere"), undefined);
	assert.equal(listForId(config, ""), undefined);
	assert.equal(listForId(undefined, "open")?.kind, "open");
	// a bare list array works too
	assert.equal(listForId(config.lists, "state-todo")?.label, "state::todo");
	const withPriority = normalizeBoardConfig({ lists: ["state::doing", "priority::high"] });
	assert.equal(listForId(withPriority, "priority::high")?.id, "priority-high");
	assert.equal(listForId(withPriority, "high")?.id, "priority-high");
	assert.equal(listForId(withPriority, "state::high"), undefined);
});

test("boardListsFor returns the label lists of a project (empty for an unknown one)", () => {
	const project = normalizeProject({ id: "demo", name: "demo", board: { lists: ["state::done"] } });
	assert.deepEqual(boardListsFor(project)?.map((list) => list.label), ["state::done"]);
	assert.deepEqual(boardListsFor(null), []);
	assert.deepEqual(boardListsFor(undefined), []);
});

function list(id: string, label: string): BoardList {
	return { id, kind: "label", label, name: listName({ kind: "label", label }) };
}
const OPEN: BoardList = { id: "open", kind: "open", name: "Open" };
const CLOSED: BoardList = { id: "closed", kind: "closed", name: "Closed" };

test("itemInList: Open, Closed and label lists (labels only, no status fallback)", () => {
	const open = { labels: ["bug"], archived: undefined };
	const closedItem = { labels: ["bug"], archived: true };
	assert.equal(itemInList(open, OPEN), true);
	assert.equal(itemInList(closedItem, OPEN), false);
	assert.equal(itemInList(closedItem, CLOSED), true);
	assert.equal(itemInList(open, CLOSED), false);

	// label lists match on the label itself
	assert.equal(itemInList(open, list("bug", "bug")), true);
	assert.equal(itemInList(open, list("state-doing", "state::doing")), false);

	// any label list works the same: `state::*`, `priority::*` and a plain `yauth`
	const doing = { labels: ["state::doing"], archived: undefined };
	assert.equal(itemInList(doing, list("state-doing", "state::doing")), true);
	assert.equal(itemInList(doing, list("state-todo", "state::todo")), false);
	assert.equal(itemInList({ labels: ["priority::high"] }, list("priority-high", "priority::high")), true);
	assert.equal(itemInList({ labels: ["yauth"] }, list("yauth", "yauth")), true);
	assert.equal(itemInList({ labels: ["yauth"] }, list("priority-high", "priority::high")), false);
	// an item is in several lists at once (GitLab behaviour)
	assert.equal(itemInList(doing, OPEN), true);

	// an item with no state label is only in the Open list
	const stateless = { labels: ["bug"], archived: undefined };
	assert.equal(itemInList(stateless, OPEN), true);
	assert.equal(itemInList(stateless, list("state-todo", "state::todo")), false);
	// a hand-written uppercase label still files under its list (matched case-insensitively)
	const upper = { labels: ["state::Done"], archived: undefined };
	assert.equal(itemInList(upper, list("state-done", "state::done")), true);
	assert.equal(itemInList(upper, list("state-doing", "state::doing")), false);
	// there is no cross-label aliasing: `state::planning` is in no `state::idea` list
	const planning = { labels: ["state::planning"], archived: undefined };
	assert.equal(itemInList(planning, list("state-idea", "state::idea")), false);
	assert.equal(itemInList(planning, list("state-planning", "state::planning")), true);
	// an empty label list holds nothing
	assert.equal(itemInList(open, { id: "empty", kind: "label", label: "", name: "List" }), false);
});

test("listMoveLabels: a label list applies its label (scoped exclusivity), Open/Closed keep labels", () => {
	const labels = ["state::todo", "bug", "priority::low"];
	assert.deepEqual(listMoveLabels(labels, list("state-doing", "state::doing")), [
		"state::doing",
		"bug",
		"priority::low",
	]);
	assert.deepEqual(listMoveLabels(labels, list("priority-high", "priority::high")), [
		"state::todo",
		"bug",
		"priority::high",
	]);
	// an unscoped label list simply adds its label
	assert.deepEqual(listMoveLabels(labels, list("yauth", "yauth")), [
		"state::todo",
		"bug",
		"priority::low",
		"yauth",
	]);
	assert.deepEqual(listMoveLabels(labels, OPEN), labels, "reopening keeps the labels");
	assert.deepEqual(listMoveLabels(labels, CLOSED), labels, "closing keeps the labels");
	assert.deepEqual(listMoveLabels(["state::todo"], list("state-todo", "state::todo")), ["state::todo"]);
});
