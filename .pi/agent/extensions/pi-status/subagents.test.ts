import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SubagentTracker, toSubagentSnapshot } from "./subagents.ts";
import type { SubagentEventBus } from "./subagents.ts";
import {
	FLEET_RPC_READY_EVENT,
	FLEET_RPC_REPLY_PREFIX,
	FLEET_RPC_REQUEST_EVENT,
	mapAsyncStatus,
} from "./subagent-sources.ts";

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

test("the default retention is 10 s, matching pi-subagents' widget retention", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let now = 0;
	const { bus, tracker } = createTracker(t, { now: () => now });
	tracker.subscribe();
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "done-1", status: "completed", startedAt: 0, completedAt: 0, durationMs: 0 }),
	);

	// Elapsed exactly keepCompletedMs (10_000) → kept, the boundary stays strict `>`.
	now = 10_000;
	t.mock.timers.tick(10_000);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["done-1"]);

	// One ms later the expiry timer prunes it, with no event in between.
	now = 10_001;
	t.mock.timers.tick(1);
	assert.deepEqual(tracker.snapshot(), []);
});

test("the expiry timer prunes a terminal record and notifies once, with no event", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let now = 1_000_000;
	const { bus, tracker } = createTracker(t, { now: () => now, keepCompletedMs: 1000 });
	let changes = 0;
	tracker.onChange(() => {
		changes += 1;
	});
	tracker.subscribe();
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "done-1", status: "completed", startedAt: now - 5000, completedAt: now, durationMs: 100 }),
	);
	assert.equal(changes, 1);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["done-1"]);

	// Move both clocks to the first expired ms (`isExpired` is a strict `>`).
	now += 1001;
	t.mock.timers.tick(1001);
	assert.deepEqual(tracker.snapshot(), [], "expired on its own, no event needed");
	assert.equal(changes, 2, "expiry notifies once");

	// Nothing left to expire: further ticks neither loop nor notify again.
	t.mock.timers.tick(60_000);
	assert.equal(changes, 2);
});

test("the expiry timer is armed for the earliest terminal expiry, once per record", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let now = 1_000_000;
	const { bus, tracker } = createTracker(t, { now: () => now, keepCompletedMs: 1000 });
	let changes = 0;
	tracker.onChange(() => {
		changes += 1;
	});
	tracker.subscribe();
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "early", status: "completed", startedAt: now - 5000, completedAt: now, durationMs: 10 }),
	);
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "late", status: "completed", startedAt: now - 5000, completedAt: now + 500, durationMs: 10 }),
	);
	assert.equal(changes, 2);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["early", "late"]);

	now += 1001;
	t.mock.timers.tick(1001);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["late"], "only the earliest record expired");
	assert.equal(changes, 3);

	now += 501;
	t.mock.timers.tick(501);
	assert.deepEqual(tracker.snapshot(), []);
	assert.equal(changes, 4);
});

test("dispose clears the expiry timer", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let now = 0;
	const { bus, tracker } = createTracker(t, { now: () => now, keepCompletedMs: 1000 });
	let changes = 0;
	tracker.onChange(() => {
		changes += 1;
	});
	tracker.subscribe();
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "done-1", status: "completed", startedAt: 0, completedAt: 0, durationMs: 0 }),
	);
	assert.equal(changes, 1);
	tracker.dispose();
	now += 10_000;
	t.mock.timers.tick(10_000);
	assert.equal(changes, 1, "a disposed tracker never notifies from the expiry timer");
});

test("the expiry timer is not re-armed forever when the injected clock is frozen", (t) => {
	// `now` stays 0 while the fake timer clock advances (the pattern most file
	// source tests use). The prune must follow the armed deadline, otherwise it
	// prunes nothing, notifies again and re-arms the same deadline forever.
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { bus, tracker } = createTracker(t, { now: () => 0, keepCompletedMs: 1000 });
	let changes = 0;
	tracker.onChange(() => {
		changes += 1;
	});
	tracker.subscribe();
	bus.emit(
		"subagents:completed",
		agentInfo({ id: "done-1", status: "completed", startedAt: 0, completedAt: 0, durationMs: 0 }),
	);
	assert.equal(changes, 1);

	t.mock.timers.tick(1001);
	assert.equal(changes, 2, "one expiry notification");
	assert.equal(tracker.snapshot().length, 0, "the expired record is gone from the map, not only filtered");

	// Further ticks change nothing: nothing is left to expire.
	t.mock.timers.tick(60_000);
	assert.equal(changes, 2, "no notify loop on a frozen clock");
});

test("live records are never expired by the expiry timer", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	let now = 0;
	const { bus, tracker } = createTracker(t, { now: () => now, keepCompletedMs: 10 });
	let changes = 0;
	tracker.onChange(() => {
		changes += 1;
	});
	tracker.subscribe();
	bus.emit("subagents:started", agentInfo({ id: "live", status: "running", startedAt: 0, durationMs: 0 }));
	bus.emit("subagents:started", agentInfo({ id: "queued", status: "queued", startedAt: 0, durationMs: 0 }));
	bus.emit("subagents:steered", agentInfo({ id: "steered", status: "steered", startedAt: 0, durationMs: 0 }));
	const changesAfterEmit = changes;
	now += 10_000;
	t.mock.timers.tick(10_000);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["live", "queued", "steered"]);
	assert.equal(tracker.activeCount(), 2);
	assert.equal(changes, changesAfterEmit, "live records arm no expiry timer");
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

// ---------------------------------------------------------------------------
// Fleet RPC source (npm:pi-subagents `subagents:rpc:v1`)
// ---------------------------------------------------------------------------

const FLEET_REQUEST_CHANNEL = FLEET_RPC_REQUEST_EVENT;

function fleetReply(entries: unknown[]): unknown {
	return {
		version: 1,
		success: true,
		data: { fleet: { version: 1, entries, totalActive: entries.length, omitted: 0 } },
	};
}

function respondWithFleet(bus: FakeEventBus, entries: () => unknown[]): void {
	bus.on(FLEET_REQUEST_CHANNEL, (payload) => {
		const { requestId } = payload as { requestId: string };
		bus.emit(`${FLEET_RPC_REPLY_PREFIX}${requestId}`, fleetReply(entries()));
	});
}

test("fleet rpc: subscribe queries status and maps fleet entries", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 5000 });
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});
	respondWithFleet(bus, () => [
		{
			key: "k1",
			agent: "scout",
			startedAt: 4000,
			tokens: { input: 5, output: 7, total: 12 },
			goal: "look around",
		},
	]);
	tracker.subscribe();

	const snapshot = tracker.snapshot();
	assert.equal(snapshot.length, 1);
	assert.deepEqual(snapshot[0], {
		id: "k1",
		type: "scout",
		description: "look around",
		status: "running",
		depth: 1,
		startedAt: 4000,
		durationMs: 1000,
		tokens: 12,
	});
	assert.equal(changes, 1);
	assert.equal(tracker.activeCount(), 1);
});

test("fleet rpc: malformed replies are ignored and reply listeners cleaned up", (t) => {
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	let envelope: unknown = { success: false };
	bus.on(FLEET_REQUEST_CHANNEL, (payload) => {
		const { requestId } = payload as { requestId: string };
		bus.emit(`${FLEET_RPC_REPLY_PREFIX}${requestId}`, envelope);
	});
	tracker.subscribe();
	assert.deepEqual(tracker.snapshot(), []);

	const rejected: unknown[] = [
		{ success: false },
		{ success: true },
		{ success: true, data: {} },
		{ success: true, data: { fleet: { entries: "nope" } } },
		{ success: true, data: { fleet: { entries: [null, 3, { key: "k" }] } } },
		null,
	];
	for (const candidate of rejected) {
		envelope = candidate;
		bus.emit(FLEET_RPC_READY_EVENT, {});
	}
	assert.deepEqual(tracker.snapshot(), []);
	for (const entry of bus.emitted.filter((e) => e.event === FLEET_REQUEST_CHANNEL)) {
		const channel = `${FLEET_RPC_REPLY_PREFIX}${(entry.data as { requestId: string }).requestId}`;
		assert.equal(bus.listenerCount(channel), 0, `listener leaked on ${channel}`);
	}
});

test("fleet rpc: poll interval picks up new entries; dispose stops polling", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const { bus, tracker } = createTracker(t, { now: () => 0, rpcPollMs: 1000 });
	let entries: unknown[] = [];
	respondWithFleet(bus, () => entries);
	tracker.subscribe();
	assert.deepEqual(tracker.snapshot(), []);

	entries = [{ key: "k2", agent: "worker", startedAt: 10 }];
	t.mock.timers.tick(1000);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["k2"]);

	tracker.dispose();
	const requestsBefore = bus.emitted.filter((e) => e.event === FLEET_REQUEST_CHANNEL).length;
	t.mock.timers.tick(10_000);
	const requestsAfter = bus.emitted.filter((e) => e.event === FLEET_REQUEST_CHANNEL).length;
	assert.equal(requestsAfter, requestsBefore);
});

// ---------------------------------------------------------------------------
// Async run file source (pi-subagents-*/async-subagent-runs/*/status.json)
// ---------------------------------------------------------------------------

function writeRunStatus(root: string, run: string, status: unknown): void {
	const runsDir = join(root, "pi-subagents-test", "async-subagent-runs", run);
	mkdirSync(runsDir, { recursive: true });
	writeFileSync(join(runsDir, "status.json"), JSON.stringify(status));
}

test("async file source maps status.json and marks vanished runs stopped", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-test-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	// A real child session file on disk: only existing paths are surfaced.
	const childFile = join(root, "child-session.jsonl");
	writeFileSync(childFile, '{"type":"session","id":"01a2b655-7a6d-7408-8edb-3309574ad5d2"}');
	writeRunStatus(root, "run-1", {
		runId: "run-1",
		state: "running",
		mode: "single",
		startedAt: 100,
		sessionId: "/my/session.jsonl",
		steps: [{ agent: "worker", description: "build it", sessionFile: childFile }],
		totalTokens: { input: 1, output: 2, total: 3 },
	});
	const statusPath = join(root, "pi-subagents-test", "async-subagent-runs", "run-1", "status.json");
	const { tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 1000,
		sessionId: "/my/session.jsonl",
	});
	tracker.subscribe();

	// The initial scan is synchronous, so no tick is needed for the first read.
	// Single-mode runs have no toolCallId; the id is the run id.
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["run-1"]);
	let row = tracker.snapshot()[0];
	assert.equal(row.status, "running");
	assert.equal(row.type, "worker");
	assert.equal(row.description, "build it");
	assert.equal(row.tokens, 3);
	assert.equal(row.sessionFile, childFile);

	// A status.json that disappears while non-terminal becomes "stopped",
	// keeping the run's display metadata instead of turning into a blank row.
	rmSync(statusPath);
	t.mock.timers.tick(1000);
	row = tracker.snapshot()[0];
	assert.equal(row.status, "stopped");
	assert.equal(row.completedAt, 0);
	assert.equal(row.type, "worker");
	assert.equal(row.description, "build it");

	// A re-appearing status.json completes the run again. The sessionFile is
	// gone from the re-written file (no steps, no layout), but the stored
	// child path survives the merge — empty never overwrites non-empty.
	writeFileSync(
		statusPath,
		JSON.stringify({
			runId: "run-1",
			state: "complete",
			startedAt: 100,
			endedAt: 400,
			sessionId: "/my/session.jsonl",
			totalTokens: { input: 1, output: 2, total: 3 },
		}),
	);
	t.mock.timers.tick(1000);
	row = tracker.snapshot()[0];
	assert.equal(row.status, "completed");
	assert.equal(row.completedAt, 400);
	assert.equal(row.durationMs, 300);
	assert.equal(row.sessionFile, childFile);

	// A vanished terminal record keeps its terminal status instead.
	rmSync(statusPath);
	t.mock.timers.tick(1000);
	assert.equal(tracker.snapshot()[0].status, "completed");

	// dispose stops the poll timer: new files no longer surface.
	tracker.dispose();
	writeRunStatus(root, "run-2", { runId: "run-2", state: "running", startedAt: 5 });
	t.mock.timers.tick(10_000);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["run-1"]);
});

test("async file source swallows missing roots and malformed files", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-bad-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	mkdirSync(join(root, "pi-subagents-x", "async-subagent-runs", "bad"), { recursive: true });
	writeFileSync(join(root, "pi-subagents-x", "async-subagent-runs", "bad", "status.json"), "not json{");
	const { tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root, join(root, "does-not-exist")],
		filePollMs: 0,
		sessionId: "/my/session.jsonl",
	});
	tracker.subscribe();
	assert.deepEqual(tracker.snapshot(), []);
});

test("async file source filters by sessionId", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-session-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeRunStatus(root, "run-a", {
		runId: "run-a",
		state: "running",
		startedAt: 1,
		sessionId: "/my/session.jsonl",
	});
	writeRunStatus(root, "run-b", {
		runId: "run-b",
		state: "running",
		startedAt: 2,
		sessionId: "/other/session.jsonl",
	});
	const { tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 0,
		sessionId: "/my/session.jsonl",
	});
	tracker.subscribe();
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["run-a"]);
});

// ---------------------------------------------------------------------------
// Tool-event fallback source (pi core tool_execution_*)
// ---------------------------------------------------------------------------

function fakeCore(): {
	core: { on(event: string, handler: (data: unknown) => void): unknown };
	handlers: Map<string, (data: unknown) => void>;
} {
	const handlers = new Map<string, (data: unknown) => void>();
	return {
		core: {
			on: (event, handler) => {
				handlers.set(event, handler);
				return () => handlers.delete(event);
			},
		},
		handlers,
	};
}

test("tool events map in-process subagent end events as fallback records", (t) => {
	const { core, handlers } = fakeCore();
	const { tracker } = createTracker(t, { now: () => 1000, coreEvents: core, sources: { rpc: false } });
	tracker.subscribe();

	// The source caches args from the start event and keys the end record by
	// details.asyncId/runId so it correlates with the file source.
	handlers.get("tool_execution_start")?.({
		toolCallId: "t1",
		toolName: "subagent",
		args: { agent: "scout", task: "look around" },
	});
	handlers.get("tool_execution_end")?.({
		toolCallId: "t1",
		toolName: "subagent",
		isError: false,
		durationMs: 120,
		result: { details: { asyncId: "run-1", mode: "single" } },
	});
	let row = tracker.snapshot().find((r) => r.id === "run-1");
	assert.deepEqual(row, {
		id: "run-1",
		type: "scout",
		description: "look around",
		status: "completed",
		depth: 1,
		startedAt: 880,
		completedAt: 1000,
		durationMs: 120,
	});
	assert.equal(tracker.activeCount(), 0);

	// Falls back to toolCallId when details has no run id and there was no start.
	handlers.get("tool_execution_end")?.({
		toolCallId: "t2",
		toolName: "subagent",
		isError: true,
		result: { text: "boom happened" },
	});
	row = tracker.snapshot().find((r) => r.id === "t2");
	assert.equal(row?.status, "error");
	assert.equal(row?.error, "boom happened");

	// Start/update events and non-subagent tools are ignored.
	handlers.get("tool_execution_start")?.({ toolCallId: "t3", toolName: "read", args: {} });
	handlers.get("tool_execution_update")?.({ toolCallId: "run-1", toolName: "subagent", partialResult: "x" });
	handlers.get("tool_execution_end")?.({ toolCallId: "t4", toolName: "read", args: {}, result: {} });
	assert.deepEqual(tracker.snapshot().map((r) => r.id).sort(), ["run-1", "t2"]);

	// dispose unsubscribes the core handlers and drops the start-args cache.
	tracker.dispose();
	assert.equal(handlers.size, 0);
});

// ---------------------------------------------------------------------------
// Cross-source merging
// ---------------------------------------------------------------------------

test("cross-source records for the same id merge without losing fields", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-merge-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const childFile = join(root, "child-session.jsonl");
	writeFileSync(childFile, "{}");
	writeRunStatus(root, "run-1", {
		runId: "run-1",
		state: "running",
		startedAt: 100,
		sessionId: "/my/session.jsonl",
		steps: [{ agent: "worker", description: "build it", sessionFile: childFile }],
		totalTokens: { input: 1, output: 2, total: 42 },
	});
	const { core, handlers } = fakeCore();
	const { tracker } = createTracker(t, {
		now: () => 10_000,
		asyncRoots: [root],
		filePollMs: 0,
		coreEvents: core,
		sources: { rpc: false },
		sessionId: "/my/session.jsonl",
	});
	tracker.subscribe();
	assert.equal(tracker.snapshot().length, 1);

	// Tool end keys by run id and governs the status timeline; the file source
	// keeps its richer metadata (tokens, agent type, description, sessionFile).
	handlers.get("tool_execution_start")?.({
		toolCallId: "call_1",
		toolName: "subagent",
		args: { agent: "scout", task: "look around" },
	});
	handlers.get("tool_execution_end")?.({
		toolCallId: "call_1",
		toolName: "subagent",
		isError: false,
		durationMs: 120,
		result: { details: { asyncId: "run-1", mode: "single" } },
	});
	const row = tracker.snapshot().find((r) => r.id === "run-1");
	assert.equal(row?.status, "completed");
	assert.equal(row?.completedAt, 10_000);
	assert.equal(row?.durationMs, 120);
	assert.equal(row?.startedAt, 100);
	assert.equal(row?.tokens, 42);
	assert.equal(row?.type, "worker");
	assert.equal(row?.description, "build it");
	// The tool end has no sessionFile; the file source's child path survives
	// the merge (empty never overwrites non-empty).
	assert.equal(row?.sessionFile, childFile);
	assert.equal(tracker.snapshot().length, 1);
});

test("a terminal legacy record is never downgraded by a live fleet entry", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0, sources: { file: false } });
	let fleetHasShared = false;
	respondWithFleet(bus, () =>
		fleetHasShared ? [{ key: "shared", agent: "worker", startedAt: 100, goal: "again" }] : [],
	);
	tracker.subscribe();
	// The initial fleet query sees nothing; a legacy completion lands first.
	assert.deepEqual(tracker.snapshot(), []);
	bus.emit(
		"subagents:completed",
		agentInfo({
			id: "shared",
			status: "completed",
			startedAt: 100,
			completedAt: 200,
			durationMs: 100,
			tokens: { input: 2, output: 3, total: 5 },
		}),
	);
	assert.equal(tracker.snapshot()[0]?.status, "completed");

	// A live fleet entry for the same id must not regress the terminal record,
	// but its richer view (goal text) still fills the record.
	fleetHasShared = true;
	bus.emit(FLEET_RPC_READY_EVENT, {});
	const row = tracker.snapshot()[0];
	assert.equal(row.status, "completed");
	assert.equal(row.completedAt, 200);
	assert.equal(row.durationMs, 100);
	assert.equal(row.tokens, 5);
	assert.equal(row.type, "worker");
	assert.equal(row.description, "again");
	assert.equal(tracker.snapshot().length, 1);
});

test("fleet rpc synthesizes stopped records for keys that disappear", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0, rpcPollMs: 1000 });
	let fleet = [{ key: "k1", agent: "worker", startedAt: 10, goal: "build it" }];
	respondWithFleet(bus, () => fleet);
	tracker.subscribe();
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["k1"]);
	assert.equal(tracker.snapshot()[0].status, "running");

	// Empty fleet: the previously seen key is synthetic-stopped, keeping the
	// key's display metadata instead of turning into a blank row.
	fleet = [];
	bus.emit(FLEET_RPC_READY_EVENT, {});
	const row = tracker.snapshot()[0];
	assert.equal(row.id, "k1");
	assert.equal(row.status, "stopped");
	assert.equal(row.type, "worker");
	assert.equal(row.description, "build it");
	assert.equal(tracker.activeCount(), 0);
});

test("fleet key reuse after synthetic stop starts a fresh run", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	let fleet = [{ key: "k1", agent: "worker", startedAt: 10 }];
	respondWithFleet(bus, () => fleet);
	tracker.subscribe();
	fleet = [];
	bus.emit(FLEET_RPC_READY_EVENT, {});
	assert.equal(tracker.snapshot()[0].status, "stopped");

	// Same opaque key, new child (newer startedAt): must not stay terminal.
	fleet = [{ key: "k1", agent: "scout", startedAt: 500, goal: "second child" }];
	bus.emit(FLEET_RPC_READY_EVENT, {});
	const rows = tracker.snapshot();
	assert.equal(rows.length, 1);
	assert.equal(rows[0].status, "running");
	assert.equal(rows[0].type, "scout");
	assert.equal(rows[0].startedAt, 500);
	assert.equal(tracker.activeCount(), 1);
});

test("file source does not re-emit unchanged candidates on every poll", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-dedup-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const statusPath = join(root, "pi-subagents-s", "async-subagent-runs", "r", "status.json");
	mkdirSync(join(root, "pi-subagents-s", "async-subagent-runs", "r"), { recursive: true });
	writeFileSync(statusPath, JSON.stringify({
		runId: "r",
		state: "running",
		startedAt: 1,
		sessionId: "/my/session.jsonl",
	}));
	const { tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 1000,
		sessionId: "/my/session.jsonl",
	});
	let changes = 0;
	tracker.onChange(() => {
		changes++;
	});
	tracker.subscribe();
	assert.equal(changes, 1);
	t.mock.timers.tick(3000);
	assert.equal(changes, 1, "unchanged polls must not notify");

	writeFileSync(
		statusPath,
		JSON.stringify({ runId: "r", state: "complete", startedAt: 1, endedAt: 9, sessionId: "/my/session.jsonl" }),
	);
	t.mock.timers.tick(1000);
	assert.equal(changes, 2, "changed status must notify");
	assert.equal(tracker.snapshot()[0].status, "completed");
});

test("file source never surfaces the parent session file as sessionFile", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-parent-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	// Real status.json files carry the PARENT session file path in both
	// `sessionId` and (sometimes) the top-level `sessionFile`.
	const parentFile = "/home/u/.pi/agent/sessions/x/2026-01-01T00-00-00-000Z_p-01a2b655-7a6d-7408-8edb-3309574ad5d2.jsonl";
	writeRunStatus(root, "r", {
		runId: "r",
		state: "running",
		startedAt: 1,
		sessionId: parentFile,
		sessionFile: parentFile,
	});
	const { tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 0,
		sessionId: parentFile,
	});
	tracker.subscribe();
	const row = tracker.snapshot()[0];
	assert.equal(Object.hasOwn(row, "sessionFile"), false);
});

test("an existing parent session file named by steps/top-level is never the child sessionFile", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-parent-guard-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	// A real parent session file on disk (not just an unresolvable path string),
	// so the parent-equality guard is what rejects it, not the existsSync check.
	const parentStem = "2026-01-01T00-00-00-000Z_p-01a2b655-7a6d-7408-8edb-3309574ad5d2";
	const parentFile = join(root, "sessions", "proj", `${parentStem}.jsonl`);
	mkdirSync(dirname(parentFile), { recursive: true });
	writeFileSync(parentFile, '{"type":"session","id":"01a2b655-7a6d-7408-8edb-3309574ad5d2"}');
	const parentPointing = {
		runId: "abc12345",
		state: "running",
		mode: "workflow",
		startedAt: 1,
		sessionId: parentFile,
	};

	// steps[].sessionFile AND the top-level sessionFile both name the parent, and
	// no run-layout child exists yet → the record carries no sessionFile at all.
	const bare = mapAsyncStatus({
		...parentPointing,
		sessionFile: parentFile,
		steps: [{ agent: "worker", description: "build it", sessionFile: parentFile }],
	});
	assert.ok(bare);
	assert.equal(Object.hasOwn(bare, "sessionFile"), false);

	// Once the run-layout child exists it is derived instead of the parent.
	const childFile = join(root, "sessions", "proj", parentStem, "abc12345", "run-0", "session.jsonl");
	mkdirSync(dirname(childFile), { recursive: true });
	writeFileSync(childFile, '{"type":"session","id":"01a2b888-7a6d-7408-8edb-3309574ad5d3"}');
	const derived = mapAsyncStatus({
		...parentPointing,
		steps: [{ agent: "worker", sessionFile: parentFile }],
	});
	assert.ok(derived);
	assert.equal(derived.sessionFile, childFile);
});

test("file source derives the run-layout child file when steps lack a sessionFile", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-layout-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const parentFile = join(
		root,
		"sessions",
		"proj",
		"2026-01-01T00-00-00-000Z_p-01a2b655-7a6d-7408-8edb-3309574ad5d2.jsonl",
	);
	mkdirSync(dirname(parentFile), { recursive: true });
	writeFileSync(parentFile, "{}");
	const childFile = join(
		root,
		"sessions",
		"proj",
		"2026-01-01T00-00-00-000Z_p-01a2b655-7a6d-7408-8edb-3309574ad5d2",
		"abc12345",
		"run-0",
		"session.jsonl",
	);
	mkdirSync(dirname(childFile), { recursive: true });
	writeFileSync(childFile, '{"type":"session","id":"01a2b888-7a6d-7408-8edb-3309574ad5d3"}');
	writeRunStatus(root, "abc12345", {
		runId: "abc12345",
		state: "running",
		startedAt: 1,
		sessionId: parentFile,
	});
	const { tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 0,
		sessionId: parentFile,
	});
	tracker.subscribe();
	assert.equal(tracker.snapshot()[0].sessionFile, childFile);
});

test("a legacy record pointing at the parent session drops its sessionFile", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0, sessionId: "/my/parent.jsonl" });
	tracker.subscribe();
	bus.emit("subagents:created", agentInfo({ sessionFile: "/my/parent.jsonl" }));
	assert.equal(Object.hasOwn(tracker.snapshot()[0], "sessionFile"), false);
	// A real child path is kept.
	bus.emit("subagents:started", agentInfo({ status: "running", sessionFile: "/my/child.jsonl" }));
	assert.equal(tracker.snapshot()[0].sessionFile, "/my/child.jsonl");
});

test("fleet rows yield once the async-file source has data for the session", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-fleetyield-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeRunStatus(root, "run-1", {
		runId: "run-1",
		state: "running",
		startedAt: 1,
		sessionId: "/my/session.jsonl",
		steps: [{ agent: "worker", description: "real run" }],
	});
	const { bus, tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 0,
		sessionId: "/my/session.jsonl",
	});
	respondWithFleet(bus, () => [{ key: "fleet-1", agent: "worker", startedAt: 10, goal: "ghost row" }]);
	tracker.subscribe();
	// One live run = one record: the opaque fleet row never joins the view.
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["run-1"]);
	assert.equal(tracker.activeCount(), 1);
});

test("file data arriving later purges fleet-only rows", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-fleetpurge-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const { bus, tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 1000,
		sessionId: "/my/session.jsonl",
	});
	respondWithFleet(bus, () => [{ key: "fleet-1", agent: "worker", startedAt: 10, goal: "ghost row" }]);
	tracker.subscribe();
	// No run files yet: the fleet fallback is the only view.
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["fleet-1"]);

	// The run lands on disk: the file record replaces the opaque fleet row.
	writeRunStatus(root, "run-9", {
		runId: "run-9",
		state: "running",
		startedAt: 20,
		sessionId: "/my/session.jsonl",
		steps: [{ agent: "worker", description: "real run" }],
	});
	t.mock.timers.tick(1000);
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["run-9"]);
	assert.equal(tracker.activeCount(), 1);
});

test("sessionFile merging: the richer source wins, and empty never overwrites", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-sfmerge-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const fileChild = join(root, "file-child.jsonl");
	writeFileSync(fileChild, "{}");
	const { bus, tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 1000,
		sessionId: "/my/session.jsonl",
		sources: { rpc: false },
	});
	tracker.subscribe();
	// Legacy row first, with its own child path.
	bus.emit("subagents:created", agentInfo({ id: "run-1", sessionFile: "/legacy/child.jsonl" }));
	assert.equal(tracker.snapshot()[0].sessionFile, "/legacy/child.jsonl");
	// The richer file source wins the conflict with a different child path.
	writeRunStatus(root, "run-1", {
		runId: "run-1",
		state: "running",
		startedAt: 100,
		sessionId: "/my/session.jsonl",
		steps: [{ agent: "worker", sessionFile: fileChild }],
	});
	t.mock.timers.tick(1000);
	assert.equal(tracker.snapshot()[0].sessionFile, fileChild);
	assert.equal(tracker.snapshot()[0].type, "worker");
	// A file row without a sessionFile must not erase the stored child path.
	writeRunStatus(root, "run-1", {
		runId: "run-1",
		state: "complete",
		startedAt: 100,
		endedAt: 200,
		sessionId: "/my/session.jsonl",
	});
	t.mock.timers.tick(1000);
	assert.equal(tracker.snapshot()[0].sessionFile, fileChild);
	assert.equal(tracker.snapshot()[0].status, "completed");
});

test("fleet entries are accepted even when the tracker has a sessionId (plugin pre-filters)", (t) => {
	const { bus, tracker } = createTracker(t, {
		now: () => 5000,
		sessionId: "/my/session.jsonl",
		sources: { file: false },
	});
	// Real fleet entries carry no sessionId field; the plugin already scopes
	// the fleet to the authoritative session, so the source must not filter.
	respondWithFleet(bus, () => [
		{ key: "fleet-1", agent: "worker", startedAt: 4000, tokens: { input: 1, output: 2, total: 3 } },
	]);
	tracker.subscribe();
	const rows = tracker.snapshot();
	assert.equal(rows.length, 1);
	assert.equal(rows[0].id, "fleet-1");
	assert.equal(rows[0].status, "running");
	assert.equal(tracker.activeCount(), 1);
});

test("file source is fail-closed when sessionId is missing or empty", (t) => {
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-failclosed-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	writeRunStatus(root, "r", {
		runId: "r",
		state: "running",
		startedAt: 1,
		sessionId: "/some/session.jsonl",
	});
	for (const sessionId of [undefined, "", "   "]) {
		const { tracker } = createTracker(t, {
			now: () => 0,
			asyncRoots: [root],
			filePollMs: 0,
			...(sessionId !== undefined ? { sessionId } : {}),
		});
		tracker.subscribe();
		assert.deepEqual(tracker.snapshot(), [], `sessionId=${JSON.stringify(sessionId)} must emit nothing`);
		tracker.dispose();
	}
});

test("fleet truncation suppresses synthetic stops for omitted keys", (t) => {
	const { bus, tracker } = createTracker(t, { now: () => 0 });
	let reply = {
		version: 1,
		success: true,
		data: {
			fleet: {
				version: 1,
				entries: [{ key: "fleet-1", agent: "worker", startedAt: 10 }],
				totalActive: 20,
				omitted: 19,
			},
		},
	};
	bus.on(FLEET_REQUEST_CHANNEL, (payload) => {
		const { requestId } = payload as { requestId: string };
		bus.emit(`${FLEET_RPC_REPLY_PREFIX}${requestId}`, reply);
	});
	tracker.subscribe();
	assert.deepEqual(tracker.snapshot().map((r) => r.id), ["fleet-1"]);

	// fleet-1 drops out of the bounded window while the fleet is truncated:
	// it may still be active, so no synthetic stopped is emitted.
	reply = {
		version: 1,
		success: true,
		data: {
			fleet: {
				version: 1,
				entries: [{ key: "fleet-2", agent: "scout", startedAt: 20 }],
				totalActive: 20,
				omitted: 19,
			},
		},
	};
	bus.emit(FLEET_RPC_READY_EVENT, {});
	const rows = tracker.snapshot();
	assert.deepEqual(rows.map((r) => r.id).sort(), ["fleet-1", "fleet-2"]);
	assert.equal(rows.find((r) => r.id === "fleet-1")?.status, "running");

	// Once the fleet is no longer truncated, missing keys are stopped.
	reply = {
		version: 1,
		success: true,
		data: { fleet: { version: 1, entries: [], totalActive: 0, omitted: 0 } },
	};
	bus.emit(FLEET_RPC_READY_EVENT, {});
	assert.equal(tracker.activeCount(), 0);
	assert.ok(tracker.snapshot().every((r) => r.status === "stopped"));
});

test("transient status.json read failure does not mark a run stopped", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-transient-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const statusPath = join(root, "pi-subagents-s", "async-subagent-runs", "r", "status.json");
	mkdirSync(join(root, "pi-subagents-s", "async-subagent-runs", "r"), { recursive: true });
	writeFileSync(statusPath, JSON.stringify({
		runId: "r",
		state: "running",
		startedAt: 1,
		sessionId: "/my/session.jsonl",
	}));
	const { tracker } = createTracker(t, {
		now: () => 0,
		asyncRoots: [root],
		filePollMs: 1000,
		sessionId: "/my/session.jsonl",
	});
	tracker.subscribe();
	assert.equal(tracker.snapshot()[0].status, "running");

	// Torn write: file exists but is momentarily unparseable.
	writeFileSync(statusPath, "{torn");
	t.mock.timers.tick(1000);
	assert.equal(tracker.snapshot()[0].status, "running", "unreadable-but-present must not stop");

	// Recovery: the next poll reads the valid file again.
	writeFileSync(statusPath, JSON.stringify({
		runId: "r",
		state: "running",
		startedAt: 1,
		sessionId: "/my/session.jsonl",
	}));
	t.mock.timers.tick(1000);
	assert.equal(tracker.snapshot()[0].status, "running");
});

test("file source aux-map cap evicts oldest terminal runs, keeps live ones", (t) => {
	t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
	const root = mkdtempSync(join(tmpdir(), "pi-status-subagents-cap-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const runsDir = join(root, "pi-subagents-s", "async-subagent-runs");
	mkdirSync(runsDir, { recursive: true });
	const sessionId = "/my/session.jsonl";
	// 1002 terminal runs (oldest startedAt first) plus one live run.
	for (let i = 1; i <= 1002; i++) {
		const dir = join(runsDir, `done-${i}`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "status.json"), JSON.stringify({
			runId: `done-${i}`,
			state: "complete",
			startedAt: i,
			endedAt: i + 1,
			sessionId,
		}));
	}
	const liveDir = join(runsDir, "live");
	mkdirSync(liveDir, { recursive: true });
	writeFileSync(join(liveDir, "status.json"), JSON.stringify({
		runId: "live",
		state: "running",
		startedAt: 500,
		sessionId,
	}));
	const { tracker } = createTracker(t, {
		now: () => 10_000,
		asyncRoots: [root],
		filePollMs: 1000,
		sessionId,
		maxRecords: 2000,
	});
	tracker.subscribe();
	assert.equal(tracker.snapshot().length, 1003);

	// The live run vanishes: because non-terminal entries sort last in the
	// cap eviction, its seen entry survived and a synthetic stop is emitted.
	rmSync(join(liveDir, "status.json"));
	t.mock.timers.tick(1000);
	const live = tracker.snapshot().find((r) => r.id === "live");
	assert.equal(live?.status, "stopped");
});

test("tool source caps the unpaired start-args cache", (t) => {
	const { core, handlers } = fakeCore();
	const { tracker } = createTracker(t, { now: () => 1000, coreEvents: core, sources: { rpc: false } });
	tracker.subscribe();
	const start = handlers.get("tool_execution_start");
	const end = handlers.get("tool_execution_end");
	// 1005 unpaired starts: the oldest entries must be evicted (cap 1000).
	for (let i = 0; i < 1005; i++) {
		start?.({ toolCallId: `t-${i}`, toolName: "subagent", args: { agent: "scout", task: `task ${i}` } });
	}
	// A recent start still pairs with its end.
	end?.({ toolCallId: "t-1004", toolName: "subagent", isError: false, durationMs: 5, result: {} });
	const recent = tracker.snapshot().find((r) => r.id === "t-1004");
	assert.equal(recent?.type, "scout");
	assert.equal(recent?.description, "task 1004");
	// The evicted oldest start no longer has cached args: the type falls back
	// to the tool name so the row is never blank.
	end?.({ toolCallId: "t-0", toolName: "subagent", isError: false, durationMs: 5, result: {} });
	const old = tracker.snapshot().find((r) => r.id === "t-0");
	assert.equal(old?.type, "subagent");
	assert.equal(old?.description, "");
});
