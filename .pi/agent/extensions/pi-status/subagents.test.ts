import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { SubagentTracker, toSubagentSnapshot } from "./subagents.ts";
import type { SubagentEventBus } from "./subagents.ts";

const LIFECYCLE_CHANNELS = [
	"subagents:created",
	"subagents:started",
	"subagents:completed",
	"subagents:failed",
	"subagents:steered",
	"subagents:compacted",
];
const READY_CHANNEL = "subagents:ready";
const LIST_REQUEST_CHANNEL = "subagents:rpc:list";

type Handler = (data: unknown) => void;

class FakeEventBus implements SubagentEventBus {
	private readonly handlers = new Map<string, Set<Handler>>();
	readonly emitted: Array<{ event: string; data: unknown }> = [];

	on(event: string, handler: Handler): () => void {
		let set = this.handlers.get(event);
		if (!set) {
			set = new Set();
			this.handlers.set(event, set);
		}
		set.add(handler);
		const target = set;
		return () => {
			target.delete(handler);
		};
	}

	emit(event: string, data: unknown): void {
		this.emitted.push({ event, data });
		const set = this.handlers.get(event);
		if (!set) return;
		for (const handler of [...set]) handler(data);
	}

	listenerCount(event: string): number {
		return this.handlers.get(event)?.size ?? 0;
	}

	totalListeners(): number {
		let total = 0;
		for (const set of this.handlers.values()) total += set.size;
		return total;
	}
}

/** Build a valid flat `SubagentInfo` payload. */
function agentInfo(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		id: "agent-1",
		type: "worker",
		description: "do the thing",
		status: "running",
		depth: 1,
		startedAt: 1000,
		durationMs: 250,
		toolUses: 0,
		...overrides,
	};
}

function requestIds(bus: FakeEventBus): string[] {
	return bus.emitted
		.filter((entry) => entry.event === LIST_REQUEST_CHANNEL)
		.map((entry) => (entry.data as { requestId: string }).requestId);
}

function replyChannels(bus: FakeEventBus): string[] {
	return requestIds(bus).map((requestId) => `${LIST_REQUEST_CHANNEL}:reply:${requestId}`);
}

/** Reply to every list request with whatever `agents` currently holds. */
function installResponder(bus: FakeEventBus, agents: () => unknown[]): void {
	bus.on(LIST_REQUEST_CHANNEL, (payload) => {
		const { requestId } = payload as { requestId: string };
		bus.emit(`${LIST_REQUEST_CHANNEL}:reply:${requestId}`, {
			success: true,
			data: { agents: agents() },
		});
	});
}

function createTracker(
	t: TestContext,
	options: ConstructorParameters<typeof SubagentTracker>[1] = {},
): { bus: FakeEventBus; tracker: SubagentTracker } {
	const bus = new FakeEventBus();
	const tracker = new SubagentTracker(bus, options);
	t.after(() => tracker.dispose());
	return { bus, tracker };
}

test("toSubagentSnapshot maps a full SubagentInfo", () => {
	const info = {
		id: "agent-1",
		type: "worker",
		description: "do the thing",
		status: "completed",
		depth: 2,
		parentAgentId: "parent-1",
		workflowId: "flow-1",
		startedAt: 1000,
		completedAt: 1500,
		durationMs: 500,
		toolUses: 3,
		result: "done",
		error: "boom",
		structuredJson: "{}",
		sessionFile: "/tmp/session.jsonl",
		stopReason: "session_end",
		saved: true,
		tokens: { input: 10, output: 20, total: 30 },
		usage: { input: 10, output: 20, cost: { total: 0.01 } },
		ownUsage: { input: 1, output: 2, cost: { total: 0.001 } },
	};
	const snapshot = toSubagentSnapshot(info);
	assert.ok(snapshot);
	assert.deepEqual(snapshot, {
		id: "agent-1",
		type: "worker",
		description: "do the thing",
		status: "completed",
		depth: 2,
		parentAgentId: "parent-1",
		workflowId: "flow-1",
		startedAt: 1000,
		completedAt: 1500,
		durationMs: 500,
		tokens: 30,
		error: "boom",
		sessionFile: "/tmp/session.jsonl",
	});
	assert.deepEqual(Object.keys(snapshot).sort(), [
		"completedAt",
		"depth",
		"description",
		"durationMs",
		"error",
		"id",
		"parentAgentId",
		"sessionFile",
		"startedAt",
		"status",
		"tokens",
		"type",
		"workflowId",
	]);
});

test("toSubagentSnapshot rejects payloads without identifying fields", () => {
	const invalid: unknown[] = [
		null,
		undefined,
		42,
		"x",
		[],
		{},
		{ id: "a" },
		{ id: "a", status: "running" },
		{ id: "", status: "running", startedAt: 1 },
		{ id: "a", status: "", startedAt: 1 },
		{ id: 5, status: "running", startedAt: 1 },
		{ id: "a", status: "running", startedAt: Number.NaN },
		{ id: "a", status: "running", startedAt: Number.POSITIVE_INFINITY },
		{ id: "a", status: "running", startedAt: "1" },
	];
	for (const payload of invalid) {
		assert.equal(toSubagentSnapshot(payload), null, `expected null for ${JSON.stringify(payload)}`);
	}
});

test("toSubagentSnapshot applies lenient defaults", () => {
	assert.deepEqual(toSubagentSnapshot({ id: "a", status: "running", startedAt: 1 }), {
		id: "a",
		type: "",
		description: "",
		status: "running",
		depth: 1,
		startedAt: 1,
		durationMs: 0,
	});
	assert.deepEqual(
		toSubagentSnapshot({
			id: "a",
			status: "running",
			startedAt: 1,
			type: 5,
			description: null,
			depth: 0,
			durationMs: -50,
			sessionFile: 7,
		}),
		{
			id: "a",
			type: "",
			description: "",
			status: "running",
			depth: 1,
			startedAt: 1,
			durationMs: 0,
		},
	);
	assert.equal(toSubagentSnapshot({ id: "a", status: "running", startedAt: 1, depth: 3 })?.depth, 3);
	// durationMs missing or unusable falls back to completedAt - startedAt
	const derived = toSubagentSnapshot({
		id: "a",
		status: "completed",
		startedAt: 100,
		completedAt: 300,
		durationMs: "slow",
	});
	assert.equal(derived?.durationMs, 200);
	// completedAt earlier than startedAt clamps to 0
	const clamped = toSubagentSnapshot({
		id: "a",
		status: "completed",
		startedAt: 300,
		completedAt: 100,
		durationMs: Number.NaN,
	});
	assert.equal(clamped?.durationMs, 0);
});

test("toSubagentSnapshot drops malformed optional fields", () => {
	const snapshot = toSubagentSnapshot({
		id: "a",
		status: "error",
		startedAt: 1,
		parentAgentId: "",
		workflowId: 5,
		completedAt: "x",
		error: 3,
		tokens: { total: "5" },
	});
	assert.deepEqual(snapshot, {
		id: "a",
		type: "",
		description: "",
		status: "error",
		depth: 1,
		startedAt: 1,
		durationMs: 0,
	});
	const extra: Record<string, unknown>[] = [
		{ parentAgentId: 5 },
		{ workflowId: "" },
		{ completedAt: Number.NaN },
		{ error: 3 },
		{ tokens: "x" },
		{ tokens: { total: Number.NaN } },
		{ tokens: { total: 0 } },
		{ tokens: { input: 4, output: 5, total: 0 } },
		{ tokens: null },
	];
	for (const overrides of extra) {
		const result = toSubagentSnapshot({ id: "a", status: "running", startedAt: 1, ...overrides });
		assert.ok(result, `expected snapshot for ${JSON.stringify(overrides)}`);
		assert.equal(result.parentAgentId, undefined);
		assert.equal(result.workflowId, undefined);
		assert.equal(result.completedAt, undefined);
		assert.equal(result.error, undefined);
		assert.equal(result.tokens, undefined);
	}
	assert.equal(
		toSubagentSnapshot({ id: "a", status: "running", startedAt: 1, tokens: { input: 2, output: 3, total: 5 } })
			?.tokens,
		5,
	);
});

test("lifecycle events upsert one record and fire onChange per applying payload", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});
	tracker.subscribe();
	// The subscribe backfill request is not a state change.
	assert.equal(changes, 0);

	bus.emit("subagents:created", agentInfo({ status: "queued", startedAt: 1000, durationMs: 0 }));
	bus.emit("subagents:started", agentInfo({ status: "running", startedAt: 1000, durationMs: 50 }));
	bus.emit(
		"subagents:steered",
		agentInfo({ status: "steered", startedAt: 1000, durationMs: 100, message: "focus" }),
	);
	bus.emit(
		"subagents:completed",
		agentInfo({
			status: "completed",
			startedAt: 1000,
			completedAt: 1200,
			durationMs: 200,
			tokens: { input: 5, output: 7, total: 12 },
			result: "all done",
		}),
	);

	const snapshot = tracker.snapshot();
	assert.equal(snapshot.length, 1);
	assert.deepEqual(snapshot[0], {
		id: "agent-1",
		type: "worker",
		description: "do the thing",
		status: "completed",
		depth: 1,
		startedAt: 1000,
		completedAt: 1200,
		durationMs: 200,
		tokens: 12,
	});
	assert.equal(changes, 4);
	assert.equal(tracker.activeCount(), 0);
});

test("failed events record the error and compacted events upsert", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.subscribe();

	bus.emit(
		"subagents:failed",
		agentInfo({ id: "bad", status: "error", startedAt: 100, completedAt: 150, durationMs: 50, error: "kaboom" }),
	);
	bus.emit(
		"subagents:compacted",
		agentInfo({ id: "live", status: "running", startedAt: 10, durationMs: 5, description: "before" }),
	);
	bus.emit(
		"subagents:compacted",
		agentInfo({ id: "live", status: "running", startedAt: 10, durationMs: 9, description: "after" }),
	);

	const snapshot = tracker.snapshot();
	assert.deepEqual(snapshot.map((r) => r.id), ["live", "bad"]);
	assert.equal(snapshot[1].error, "kaboom");
	assert.equal(snapshot[0].description, "after");
	assert.equal(snapshot[0].durationMs, 9);
});

test("unknown payloads on every lifecycle channel are ignored", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});
	tracker.subscribe();

	const junk: unknown[] = [null, undefined, 7, "x", [], {}, { id: "a" }];
	for (const channel of LIFECYCLE_CHANNELS) {
		for (const payload of junk) {
			bus.emit(channel, payload);
		}
	}
	assert.deepEqual(tracker.snapshot(), []);
	assert.equal(tracker.activeCount(), 0);
	assert.equal(changes, 0);
});

test("a late duplicate started event never downgrades a terminal record", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.subscribe();
	bus.emit(
		"subagents:completed",
		agentInfo({ status: "completed", startedAt: 1000, completedAt: 1100, durationMs: 100 }),
	);
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});

	bus.emit("subagents:started", agentInfo({ status: "running", startedAt: 1000, durationMs: 200 }));
	bus.emit("subagents:created", agentInfo({ status: "queued", startedAt: 1000, durationMs: 0 }));

	const snapshot = tracker.snapshot();
	assert.equal(snapshot.length, 1);
	assert.equal(snapshot[0].status, "completed");
	assert.equal(snapshot[0].completedAt, 1100);
	assert.equal(changes, 0);
});

test("a resume with a greater startedAt replaces the terminal record", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.subscribe();
	bus.emit(
		"subagents:completed",
		agentInfo({ status: "completed", startedAt: 1000, completedAt: 1100, durationMs: 100 }),
	);
	bus.emit(
		"subagents:started",
		agentInfo({ status: "running", startedAt: 2000, durationMs: 0, description: "second pass" }),
	);

	const snapshot = tracker.snapshot();
	assert.equal(snapshot.length, 1);
	assert.deepEqual(snapshot[0], {
		id: "agent-1",
		type: "worker",
		description: "second pass",
		status: "running",
		depth: 1,
		startedAt: 2000,
		durationMs: 0,
	});
	assert.equal(tracker.activeCount(), 1);
});

test("a throwing onChange callback does not stop later callbacks", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.subscribe();
	const seen: string[] = [];
	tracker.onChange(() => {
		seen.push("first");
		throw new Error("boom");
	});
	const unsubscribe = tracker.onChange(() => {
		seen.push("second");
	});
	tracker.onChange(() => {
		seen.push("third");
	});

	bus.emit("subagents:started", agentInfo({ status: "running" }));
	assert.deepEqual(seen, ["first", "second", "third"]);

	unsubscribe();
	seen.length = 0;
	bus.emit("subagents:completed", agentInfo({ status: "completed", completedAt: 2000 }));
	assert.deepEqual(seen, ["first", "third"]);
});

test("subscribe requests a backfill once and adopts the reply", (t) => {
	const bus = new FakeEventBus();
	const tracker = new SubagentTracker(bus);
	t.after(() => tracker.dispose());
	const agents = [
		agentInfo({ id: "a", startedAt: 10 }),
		agentInfo({ id: "b", status: "queued", startedAt: 20, durationMs: 0 }),
	];
	// A responder replies synchronously inside emit: the reply listener must
	// already be registered when the request goes out.
	installResponder(bus, () => agents);
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});

	tracker.subscribe();
	const requests = requestIds(bus);
	assert.equal(requests.length, 1);
	assert.equal(typeof requests[0], "string");
	assert.ok(requests[0].length > 0);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["a", "b"]);
	assert.equal(changes, 1);
	assert.equal(bus.listenerCount(`${LIST_REQUEST_CHANNEL}:reply:${requests[0]}`), 0);

	// subscribe() is idempotent.
	tracker.subscribe();
	assert.equal(requestIds(bus).length, 1);
	assert.equal(tracker.snapshot().length, 2);
});

test("backfill ignores malformed reply envelopes and cleans up its reply listener", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	let envelope: unknown = { success: false, error: "x" };
	bus.on(LIST_REQUEST_CHANNEL, (payload) => {
		const { requestId } = payload as { requestId: string };
		bus.emit(`${LIST_REQUEST_CHANNEL}:reply:${requestId}`, envelope);
	});
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});
	tracker.subscribe();

	const rejected: unknown[] = [
		{ success: false, error: "x" },
		{ success: true },
		{ success: true, data: {} },
		{ success: true, data: { agents: "nope" } },
		{ success: true, data: [] },
		null,
		[],
	];
	for (const candidate of rejected) {
		envelope = candidate;
		bus.emit(READY_CHANNEL, {});
	}
	assert.deepEqual(tracker.snapshot(), []);
	assert.equal(changes, 0);
	for (const channel of replyChannels(bus)) {
		assert.equal(bus.listenerCount(channel), 0, `listener leaked on ${channel}`);
	}

	// A mixed array still adopts its valid entries.
	envelope = {
		success: true,
		data: { agents: [null, 3, { bad: "shape" }, agentInfo({ id: "ok", status: "running", startedAt: 5, durationMs: 0 })] },
	};
	bus.emit(READY_CHANNEL, {});
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["ok"]);
	assert.equal(changes, 1);
});

test("backfill never downgrades a terminal record and ignores stale runs", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 1000 });
	let replyAgents: unknown[] = [];
	installResponder(bus, () => replyAgents);
	tracker.subscribe();
	assert.equal(requestIds(bus).length, 1);

	bus.emit(
		"subagents:completed",
		agentInfo({
			id: "done-1",
			status: "completed",
			startedAt: 100,
			completedAt: 200,
			durationMs: 100,
			tokens: { input: 3, output: 4, total: 7 },
		}),
	);
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "done-2", status: "completed", startedAt: 120, completedAt: 180, durationMs: 60 }),
	);
	bus.emit("subagents:started", agentInfo({ id: "run-1", status: "running", startedAt: 200, durationMs: 0 }));

	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});

	// Same run, terminal → running: ignored. Earlier startedAt: ignored.
	replyAgents = [
		agentInfo({ id: "done-1", status: "running", startedAt: 100, durationMs: 900 }),
		agentInfo({ id: "done-1", status: "queued", startedAt: 100, durationMs: 0 }),
		agentInfo({ id: "done-1", status: "aborted", startedAt: 50, completedAt: 60, durationMs: 10 }),
	];
	bus.emit(READY_CHANNEL, {});
	assert.equal(requestIds(bus).length, 2);
	assert.notEqual(requestIds(bus)[0], requestIds(bus)[1]);
	assert.equal(changes, 0);
	const unchanged = tracker.snapshot().find((r) => r.id === "done-1");
	assert.equal(unchanged?.status, "completed");
	assert.equal(unchanged?.completedAt, 200);
	assert.equal(unchanged?.tokens, 7);

	// Terminal → terminal with richer data is applied; unknown ids are added;
	// non-terminal ids are updated.
	replyAgents = [
		agentInfo({
			id: "done-2",
			status: "completed",
			startedAt: 120,
			completedAt: 180,
			durationMs: 60,
			tokens: { input: 5, output: 6, total: 11 },
		}),
		agentInfo({
			id: "run-1",
			status: "completed",
			startedAt: 200,
			completedAt: 300,
			durationMs: 100,
			tokens: { input: 1, output: 2, total: 3 },
		}),
		agentInfo({ id: "new-1", status: "queued", startedAt: 150, durationMs: 0 }),
	];
	bus.emit(READY_CHANNEL, {});
	assert.equal(changes, 1);
	const snapshot = tracker.snapshot();
	assert.deepEqual(snapshot.map((r) => r.id), ["done-1", "done-2", "new-1", "run-1"]);
	const done1 = snapshot.find((r) => r.id === "done-1");
	assert.equal(done1?.status, "completed");
	assert.equal(done1?.completedAt, 200);
	assert.equal(done1?.tokens, 7);
	assert.equal(snapshot.find((r) => r.id === "done-2")?.tokens, 11);
	const run1 = snapshot.find((r) => r.id === "run-1");
	assert.equal(run1?.status, "completed");
	assert.equal(run1?.tokens, 3);
	assert.equal(run1?.completedAt, 300);
	assert.equal(tracker.activeCount(), 1);
	for (const channel of replyChannels(bus)) {
		assert.equal(bus.listenerCount(channel), 0);
	}
});

test("backfill can be called directly without subscribing", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.backfill();
	const requests = requestIds(bus);
	assert.equal(requests.length, 1);
	const channel = `${LIST_REQUEST_CHANNEL}:reply:${requests[0]}`;
	assert.equal(bus.listenerCount(channel), 1);

	bus.emit(channel, {
		success: true,
		data: { agents: [agentInfo({ id: "direct", status: "running", startedAt: 1, durationMs: 0 })] },
	});
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["direct"]);
	assert.equal(bus.listenerCount(channel), 0);
	// No lifecycle listeners were attached by a bare backfill.
	for (const lifecycle of LIFECYCLE_CHANNELS) {
		assert.equal(bus.listenerCount(lifecycle), 0);
	}
});

test("pending backfill reply listeners expire after the timeout", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.subscribe();
	const channel = `${LIST_REQUEST_CHANNEL}:reply:${requestIds(bus)[0]}`;
	assert.equal(bus.listenerCount(channel), 1);
	assert.equal(tracker.snapshot().length, 0);
	t.mock.timers.tick(1999);
	assert.equal(bus.listenerCount(channel), 1);
	t.mock.timers.tick(1);
	assert.equal(bus.listenerCount(channel), 0);
});

test("snapshot prunes terminal records by keepCompletedMs", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 1_000_000, keepCompletedMs: 1000 });
	tracker.subscribe();

	// older than the window → pruned
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "old", status: "completed", startedAt: 0, completedAt: 0, durationMs: 0 }),
	);
	// terminal record without completedAt: retention uses startedAt
	bus.emit(
		"subagents:stopped",
		agentInfo({ id: "no-completed", status: "stopped", startedAt: 998_000, durationMs: 0 }),
	);
	// elapsed exactly keepCompletedMs → kept
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "edge", status: "completed", startedAt: 998_000, completedAt: 999_000, durationMs: 1000 }),
	);
	// running, queued and steered are never pruned by age
	bus.emit("subagents:started", agentInfo({ id: "queued", status: "queued", startedAt: 0, durationMs: 0 }));
	bus.emit("subagents:started", agentInfo({ id: "live", status: "running", startedAt: 0, durationMs: 0 }));
	bus.emit("subagents:steered", agentInfo({ id: "steered", status: "steered", startedAt: 0, durationMs: 0 }));

	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["live", "queued", "steered", "edge"]);
	assert.equal(tracker.activeCount(), 2);
});

test("snapshot caps at maxRecords keeping the newest, sorted ascending", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0, maxRecords: 2 });
	tracker.subscribe();
	for (const [id, startedAt] of [
		["a", 1],
		["b", 2],
		["c", 3],
	] as const) {
		bus.emit("subagents:started", agentInfo({ id, status: "running", startedAt, durationMs: 0 }));
	}
	const snapshot = tracker.snapshot();
	assert.deepEqual(snapshot.map((r) => r.id), ["b", "c"]);
	assert.deepEqual(snapshot.map((r) => r.startedAt), [2, 3]);
});

test("equal startedAt ties break by id ascending", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0, maxRecords: 5 });
	tracker.subscribe();
	for (const id of ["c", "a", "b"]) {
		bus.emit("subagents:started", agentInfo({ id, status: "running", startedAt: 10, durationMs: 0 }));
	}
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["a", "b", "c"]);
});

test("snapshot is a pure view that returns copies", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0, maxRecords: 2, keepCompletedMs: 0 });
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});
	tracker.subscribe();
	bus.emit("subagents:started", agentInfo({ id: "a", status: "running", startedAt: 1, durationMs: 0 }));
	const afterEmit = changes;

	const first = tracker.snapshot();
	assert.equal(changes, afterEmit);
	assert.equal(tracker.activeCount(), 1);
	const second = tracker.snapshot();
	assert.deepEqual(second, first);
	assert.deepEqual(tracker.snapshot(), first);

	first[0].status = "completed";
	first[0].id = "hacked";
	first[0].startedAt = 999;
	assert.deepEqual(tracker.snapshot(), second);
	assert.equal(tracker.activeCount(), 1);
	assert.equal(changes, afterEmit);
});

test("live records survive terminal-record churn past the internal cap", (t) => {
	let now = 0;
	const bus = new FakeEventBus();
	const tracker = new SubagentTracker(bus, { now: () => now, keepCompletedMs: 1000 });
	t.after(() => tracker.dispose());
	tracker.subscribe();

	bus.emit("subagents:started", agentInfo({ id: "run-old", status: "running", startedAt: 0, durationMs: 0 }));
	bus.emit("subagents:created", agentInfo({ id: "queued-old", status: "queued", startedAt: 0, durationMs: 0 }));
	bus.emit("subagents:steered", agentInfo({ id: "steered-old", status: "steered", startedAt: 0, durationMs: 0 }));

	// default maxRecords is 50, so the internal cap is 100: churn well past it
	for (let index = 1; index <= 150; index++) {
		const at = index * 10;
		bus.emit(
			"subagents:completed",
			agentInfo({ id: `done-${index}`, status: "completed", startedAt: at, completedAt: at + 1, durationMs: 1 }),
		);
	}
	assert.equal(tracker.activeCount(), 2, "live agents must survive terminal-record churn");

	// after the terminal records age out, only the live ones remain in the view
	now = 1_000_000;
	assert.deepEqual(
		tracker.snapshot().map((r) => r.id),
		["queued-old", "run-old", "steered-old"],
	);
	assert.equal(tracker.activeCount(), 2);
});

test("terminal-record churn evicts expired records before fresh ones", (t) => {
	const now = 10_000;
	const bus = new FakeEventBus();
	const tracker = new SubagentTracker(bus, { now: () => now, maxRecords: 2, keepCompletedMs: 1000 });
	t.after(() => tracker.dispose());
	tracker.subscribe();

	// long-running agent that finished inside the retention window
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "fresh", status: "completed", startedAt: 100, completedAt: 9500, durationMs: 9400 }),
	);
	// expired terminal records with newer startedAt churn past the cap (maxRecords * 2 = 4)
	for (let index = 0; index < 20; index++) {
		const at = 200 + index;
		bus.emit(
			"subagents:completed",
			agentInfo({ id: `old-${index}`, status: "completed", startedAt: at, completedAt: at + 1, durationMs: 1 }),
		);
	}

	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["fresh"]);
	assert.equal(tracker.activeCount(), 0);
});

test("activeCount counts queued and running only", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.subscribe();
	const statuses = ["queued", "running", "completed", "steered", "aborted", "stopped", "error", "weird"];
	statuses.forEach((status, index) => {
		bus.emit(
			"subagents:started",
			agentInfo({
				id: `agent-${status}`,
				status,
				startedAt: index * 10,
				durationMs: 0,
				...(status === "completed" || status === "aborted" || status === "stopped" || status === "error"
					? { completedAt: index * 10 + 1 }
					: {}),
			}),
		);
	});
	assert.equal(tracker.activeCount(), 2);
});

test("dispose unsubscribes everything, drops pending replies and allows re-subscribe", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	const baseline = bus.totalListeners();
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});
	tracker.subscribe();
	for (const channel of LIFECYCLE_CHANNELS) assert.equal(bus.listenerCount(channel), 1);
	assert.equal(bus.listenerCount(READY_CHANNEL), 1);
	const replyChannel = `${LIST_REQUEST_CHANNEL}:reply:${requestIds(bus)[0]}`;
	assert.equal(bus.listenerCount(replyChannel), 1);

	bus.emit("subagents:started", agentInfo({ id: "a", status: "running", startedAt: 1, durationMs: 0 }));
	assert.equal(changes, 1);

	tracker.dispose();
	assert.equal(bus.totalListeners(), baseline);
	for (const channel of LIFECYCLE_CHANNELS) assert.equal(bus.listenerCount(channel), 0);
	assert.equal(bus.listenerCount(READY_CHANNEL), 0);
	assert.equal(bus.listenerCount(replyChannel), 0);

	// Events after dispose are inert and do not fire onChange.
	bus.emit("subagents:started", agentInfo({ id: "b", status: "running", startedAt: 2, durationMs: 0 }));
	bus.emit(READY_CHANNEL, {});
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["a"]);
	assert.equal(changes, 1);
	assert.equal(requestIds(bus).length, 1);

	// The tracker stays usable and can be re-subscribed.
	tracker.subscribe();
	assert.equal(requestIds(bus).length, 2);
	assert.equal(bus.listenerCount(READY_CHANNEL), 1);
	// dispose() cleared the old callbacks, so a fresh subscription is needed.
	let changesAfterResubscribe = 0;
	tracker.onChange(() => {
		changesAfterResubscribe++;
	});
	bus.emit("subagents:started", agentInfo({ id: "c", status: "running", startedAt: 3, durationMs: 0 }));
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["a", "c"]);
	assert.equal(changes, 1);
	assert.equal(changesAfterResubscribe, 1);

	tracker.dispose();
	assert.equal(bus.totalListeners(), baseline);
	assert.equal(tracker.snapshot().length, 2);
});

test("dispose clears pending backfill timers", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	tracker.subscribe();
	const channel = `${LIST_REQUEST_CHANNEL}:reply:${requestIds(bus)[0]}`;
	assert.equal(bus.listenerCount(channel), 1);
	tracker.dispose();
	assert.equal(bus.listenerCount(channel), 0);
	// Letting the timer's scheduled time pass must not call a stale cleanup.
	t.mock.timers.tick(5000);
	assert.equal(bus.listenerCount(channel), 0);
});
