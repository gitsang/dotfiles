import assert from "node:assert/strict";
import test from "node:test";
import {
	CALLSIGN_ENV,
	ORDER_STEP,
	USER_ENV,
	agentActor,
	canonicalForStatus,
	compareItems,
	defaultColumns,
	defaultStatusFor,
	humanActor,
	isDoneStatus,
	itemKey,
	jsonEqual,
	needsReindex,
	normalizeActor,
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
	slugifyProjectId,
	tailOrder,
	touchParticipant,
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
	assert.equal(item.status, "doing");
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

test("normalizeItem keeps an unknown status verbatim and accepts a foreign parent", () => {
	const item = normalizeItem({ title: "x", status: "blocked-on-review", parent: 3, closedAt: 1234.9 }, CTX);
	assert.ok(item);
	assert.equal(item.status, "blocked-on-review");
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

test("column helpers: default status, done detection and canonical mapping", () => {
	const columns = defaultColumns();
	assert.equal(defaultStatusFor(columns), "todo");
	assert.equal(defaultStatusFor([{ id: "doing", name: "Doing", canonical: "doing", done: false }]), "doing");
	assert.equal(
		defaultStatusFor([{ id: "done", name: "Done", canonical: "done", done: true }]),
		"done",
	);
	assert.equal(isDoneStatus(columns, "done"), true);
	assert.equal(isDoneStatus(columns, "doing"), false);
	assert.equal(isDoneStatus(columns, "blocked"), false);
	assert.equal(canonicalForStatus(columns, "doing"), "doing");
	assert.equal(canonicalForStatus(columns, "blocked"), "blocked");
	const custom = [{ id: "shipping", name: "Shipping", canonical: "done", done: true }];
	assert.equal(isDoneStatus(custom, "shipping"), true);
	assert.equal(canonicalForStatus(custom, "shipping"), "done");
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
