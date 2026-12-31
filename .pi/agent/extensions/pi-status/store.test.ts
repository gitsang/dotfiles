import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { StatusStore, parseStatusRecord } from "./store.ts";

const tmux = {
	serverId: "/tmp/tmux-1000/default,42",
	windowId: "@7",
	paneId: "%3",
};

const worktree = {
	root: "/work/repo__worktrees/feature-auth",
	name: "feature-auth",
	branch: "feature/auth",
	linked: true,
};

const subagents = [
	{
		id: "agent-1",
		type: "worker",
		description: "Implement sidebar store",
		status: "running",
		depth: 0,
		workflowId: "flow-1",
		startedAt: 1000,
		durationMs: 250,
		tokens: 0,
	},
	{
		id: "agent-2",
		type: "reviewer",
		description: "",
		status: "error",
		depth: 1,
		parentAgentId: "agent-1",
		startedAt: 1200,
		completedAt: 0,
		durationMs: 0,
		error: "",
	},
];

const usage = {
	input: 1000,
	output: 200,
	cacheRead: 4000,
	cacheWrite: 300,
	cost: 0.0123,
	total: 5500,
};

const contextUsage = {
	tokens: 42000,
	window: 200000,
	percent: 21,
};

function temporaryStore(): string {
	return mkdtempSync(join(tmpdir(), "pi-status-test-"));
}

test("validates shared status records", () => {
	const record = {
		version: 1,
		pid: 123,
		sessionId: "session-1",
		state: "gen",
		updatedAt: 1000,
		tmux,
	} as const;
	assert.deepEqual(parseStatusRecord(record), record);
	assert.equal(parseStatusRecord({ ...record, state: "unknown" }), null);
	assert.equal(parseStatusRecord({ ...record, pid: 0 }), null);
	assert.equal(parseStatusRecord({ ...record, tmux: { ...tmux, windowId: "" } }), null);
});

test("publishes, reads, sorts, and removes per-process snapshots", () => {
	const directory = temporaryStore();
	const alive = new Set([101, 202]);
	const probe = (pid: number) => alive.has(pid);
	const first = new StatusStore(directory, 202, probe);
	const second = new StatusStore(directory, 101, probe);
	try {
		first.publish({ sessionId: "s-202", state: "idle", tmux });
		second.publish({ sessionId: "s-101", state: "done" });

		assert.deepEqual(first.list().map((record) => record.pid), [101, 202]);
		assert.equal(first.get(202, "s-202")?.state, "idle");
		assert.equal(first.get(202, "wrong-session"), null);

		first.remove();
		assert.deepEqual(second.list().map((record) => record.pid), [101]);
	} finally {
		first.close();
		second.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("prunes malformed and dead-process records", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 303, (pid) => pid === 303);
	try {
		store.publish({ sessionId: "live", state: "idle" });
		writeFileSync(join(directory, "404.json"), JSON.stringify({
			version: 1,
			pid: 404,
			sessionId: "dead",
			state: "gen",
			updatedAt: Date.now(),
		}));
		writeFileSync(join(directory, "505.json"), "not json");

		assert.deepEqual(store.list().map((record) => record.pid), [303]);
		assert.equal(store.get(404), null);
		assert.equal(store.get(505), null);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("notifies another store instance when a process snapshot changes", async () => {
	const directory = temporaryStore();
	const probe = () => true;
	const publisher = new StatusStore(directory, 606, probe);
	const subscriber = new StatusStore(directory, 707, probe);
	let unsubscribe = () => {};
	try {
		const event = new Promise<number | undefined>((resolve, reject) => {
			const timeout = setTimeout(() => reject(new Error("status update was not observed")), 1500);
			unsubscribe = subscriber.subscribe((update) => {
				if (update.pid !== 606) return;
				clearTimeout(timeout);
				resolve(update.pid);
			});
		});
		publisher.publish({ sessionId: "cross-process", state: "gen", tmux });
		assert.equal(await event, 606);
		assert.equal(subscriber.get(606)?.state, "gen");
	} finally {
		unsubscribe();
		publisher.close();
		subscriber.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("round-trips optional fields through publish and get", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 808, (pid) => pid === 808);
	try {
		store.publish({
			sessionId: "s-808",
			state: "gen",
			tmux,
			cwd: "/work/repo__worktrees/feature-auth",
			title: "feature-auth",
			worktree,
			subagents,
		});

		const record = store.get(808);
		assert.ok(record);
		assert.equal(record.version, 1);
		assert.equal(record.cwd, "/work/repo__worktrees/feature-auth");
		assert.equal(record.title, "feature-auth");
		assert.deepEqual(record.worktree, worktree);
		assert.deepEqual(record.subagents, subagents);

		const raw = JSON.parse(readFileSync(join(directory, "808.json"), "utf8")) as Record<string, unknown>;
		assert.equal(raw.cwd, "/work/repo__worktrees/feature-auth");
		assert.equal(raw.title, "feature-auth");
		assert.deepEqual(raw.worktree, worktree);
		assert.deepEqual(raw.subagents, subagents);
		assert.equal(raw.version, 1);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("omits optional fields that are undefined", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 811, (pid) => pid === 811);
	try {
		store.publish({ sessionId: "s-min", state: "idle" });
		const raw = JSON.parse(readFileSync(join(directory, "811.json"), "utf8")) as Record<string, unknown>;
		assert.deepEqual(
			Object.keys(raw).sort(),
			["lastDoneAt", "pid", "sessionId", "state", "updatedAt", "version"],
		);
		for (const key of ["cwd", "title", "worktree", "subagents", "tmux", "card"]) {
			assert.equal(Object.hasOwn(raw, key), false, `unexpected key ${key}`);
		}
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}

	const emptyDirectory = temporaryStore();
	const emptyStore = new StatusStore(emptyDirectory, 812, (pid) => pid === 812);
	try {
		emptyStore.publish({ sessionId: "s-empty", state: "idle", cwd: "", title: "", subagents: [] });
		const raw = JSON.parse(readFileSync(join(emptyDirectory, "812.json"), "utf8")) as Record<string, unknown>;
		assert.equal(raw.cwd, "");
		assert.equal(raw.title, "");
		assert.deepEqual(raw.subagents, []);
		assert.equal(Object.hasOwn(raw, "subagents"), true);
		assert.equal(Object.hasOwn(raw, "worktree"), false);
	} finally {
		emptyStore.close();
		rmSync(emptyDirectory, { recursive: true, force: true });
	}
});

test("rejects malformed optional fields", () => {
	const base = {
		version: 1,
		pid: 123,
		sessionId: "session-1",
		state: "gen",
		updatedAt: 1000,
	};
	const patches: Array<Record<string, unknown>> = [
		{ cwd: 42 },
		{ cwd: null },
		{ title: false },
		{ title: null },
		{ worktree: { ...worktree, root: "" } },
		{ worktree: { ...worktree, name: "" } },
		{ worktree: { ...worktree, linked: "yes" } },
		{ worktree: { ...worktree, branch: "" } },
		{ worktree: { ...worktree, branch: 5 } },
		{ worktree: "nope" },
		{ worktree: [] },
		{ worktree: null },
		{ subagents: {} },
		{ subagents: "list" },
		{ subagents: null },
		{ subagents: [null] },
		{ subagents: [{ id: "a", startedAt: 1 }] },
		{ subagents: [{ id: "", status: "running", startedAt: 1 }] },
		{ subagents: [{ id: "a", status: "", startedAt: 1 }] },
		{ subagents: [{ id: "a", status: "running", startedAt: "1" }] },
		{ subagents: [{ id: "a", status: "running", startedAt: Number.NaN }] },
		{ subagents: [{ id: "a", status: "running", startedAt: Number.POSITIVE_INFINITY }] },
		{ subagents: [{ id: "a", status: "running" }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, tokens: "10" }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, tokens: Number.NaN }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, parentAgentId: 5 }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, workflowId: 5 }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, error: null }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, sessionFile: 5 }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, completedAt: "x" }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, depth: -1 }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, durationMs: -1 }] },
		{ subagents: [{ id: "a", status: "running", startedAt: 1, type: 3 }] },
	];
	for (const patch of patches) {
		assert.equal(parseStatusRecord({ ...base, ...patch }), null, JSON.stringify(patch));
	}

	const withoutBranch = { root: "/work/repo", name: "repo", linked: false };
	assert.deepEqual(parseStatusRecord({ ...base, worktree: withoutBranch }), {
		...base,
		worktree: withoutBranch,
	});
	const minimalSubagent = { id: "a", status: "running", startedAt: 0 };
	assert.deepEqual(
		parseStatusRecord({ ...base, cwd: "/", title: "", subagents: [minimalSubagent], extra: "kept" }),
		{ ...base, cwd: "/", title: "", subagents: [minimalSubagent], extra: "kept" },
	);
	assert.notEqual(parseStatusRecord({ ...base, subagents: [] }), null);
});

test("accepts legacy v1 records without new fields", () => {
	const legacy = {
		version: 1,
		pid: 123,
		sessionId: "old",
		state: "idle",
		updatedAt: 1000,
	} as const;
	assert.deepEqual(parseStatusRecord(legacy), legacy);

	const directory = temporaryStore();
	const store = new StatusStore(directory, 909, (pid) => pid === 909);
	try {
		const onDisk = { ...legacy, pid: 909 };
		writeFileSync(join(directory, "909.json"), JSON.stringify(onDisk));
		assert.deepEqual(store.get(909), onDisk);
		assert.deepEqual(store.list(), [onDisk]);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("prunes persisted records with malformed optional fields", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 910, (pid) => pid === 910 || pid === 913);
	try {
		writeFileSync(join(directory, "910.json"), JSON.stringify({
			version: 1,
			pid: 910,
			sessionId: "bad-worktree",
			state: "idle",
			updatedAt: 1000,
			worktree: { ...worktree, root: "" },
		}));
		writeFileSync(join(directory, "913.json"), JSON.stringify({
			version: 1,
			pid: 913,
			sessionId: "bad-subagent",
			state: "idle",
			updatedAt: 1000,
			subagents: [{ id: "a", status: "running" }],
		}));

		assert.equal(store.get(910), null);
		assert.equal(existsSync(join(directory, "910.json")), false);
		assert.equal(store.get(913), null);
		assert.equal(existsSync(join(directory, "913.json")), false);
		assert.deepEqual(store.list(), []);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("round-trips usage and context through publish and get", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 820, (pid) => pid === 820);
	try {
		store.publish({
			sessionId: "s-820",
			state: "gen",
			tmux,
			usage,
			context: contextUsage,
		});

		const record = store.get(820);
		assert.ok(record);
		assert.equal(record.version, 1);
		assert.deepEqual(record.usage, usage);
		assert.deepEqual(record.context, contextUsage);

		const raw = JSON.parse(readFileSync(join(directory, "820.json"), "utf8")) as Record<string, unknown>;
		assert.deepEqual(raw.usage, usage);
		assert.deepEqual(raw.context, contextUsage);
		assert.equal(raw.version, 1);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("omits usage and context when undefined and writes each only when defined", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 821, (pid) => pid >= 821 && pid <= 823);
	try {
		store.publish({ sessionId: "s-none", state: "idle" });
		const none = JSON.parse(readFileSync(join(directory, "821.json"), "utf8")) as Record<string, unknown>;
		assert.equal(Object.hasOwn(none, "usage"), false);
		assert.equal(Object.hasOwn(none, "context"), false);

		const usageStore = new StatusStore(directory, 822, (pid) => pid === 822);
		try {
			usageStore.publish({ sessionId: "s-usage", state: "idle", usage });
			const onlyUsage = JSON.parse(readFileSync(join(directory, "822.json"), "utf8")) as Record<string, unknown>;
			assert.deepEqual(onlyUsage.usage, usage);
			assert.equal(Object.hasOwn(onlyUsage, "context"), false);
		} finally {
			usageStore.close();
		}

		const contextStore = new StatusStore(directory, 823, (pid) => pid === 823);
		try {
			contextStore.publish({ sessionId: "s-context", state: "idle", context: contextUsage });
			const onlyContext = JSON.parse(readFileSync(join(directory, "823.json"), "utf8")) as Record<string, unknown>;
			assert.deepEqual(onlyContext.context, contextUsage);
			assert.equal(Object.hasOwn(onlyContext, "usage"), false);
		} finally {
			contextStore.close();
		}
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("rejects malformed usage and context fields", () => {
	const base = {
		version: 1,
		pid: 123,
		sessionId: "session-1",
		state: "gen",
		updatedAt: 1000,
	};
	const patches: Array<Record<string, unknown>> = [
		{ usage: { ...usage, input: -1 } },
		{ usage: { ...usage, output: -1 } },
		{ usage: { ...usage, cacheRead: -0.5 } },
		{ usage: { ...usage, cacheWrite: -1 } },
		{ usage: { ...usage, cost: -1 } },
		{ usage: { ...usage, total: -1 } },
		{ usage: { ...usage, total: Number.NaN } },
		{ usage: { ...usage, input: Number.NaN } },
		{ usage: { ...usage, cost: Number.POSITIVE_INFINITY } },
		{ usage: { ...usage, total: Number.NEGATIVE_INFINITY } },
		{ usage: { ...usage, input: "1000" } },
		{ usage: { ...usage, cost: null } },
		{ usage: { ...usage, total: undefined } },
		{ usage: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost: 0 } },
		{ usage: { input: 1 } },
		{ usage: null },
		{ usage: [] },
		{ usage: "x" },
		{ usage: 5 },
		{ usage: true },
		{ context: { ...contextUsage, window: 0 } },
		{ context: { ...contextUsage, window: -1 } },
		{ context: { ...contextUsage, window: Number.POSITIVE_INFINITY } },
		{ context: { ...contextUsage, tokens: -1 } },
		{ context: { ...contextUsage, tokens: Number.NaN } },
		{ context: { ...contextUsage, tokens: "42000" } },
		{ context: { ...contextUsage, percent: "50" } },
		{ context: { ...contextUsage, percent: null } },
		{ context: { ...contextUsage, percent: Number.NaN } },
		{ context: { ...contextUsage, percent: -1 } },
		{ context: { ...contextUsage, percent: Number.POSITIVE_INFINITY } },
		{ context: { tokens: 0, window: 200000 } },
		{ context: { tokens: 0, window: 0, percent: 0 } },
		{ context: null },
		{ context: [] },
		{ context: "x" },
		{ context: 5 },
	];
	for (const patch of patches) {
		assert.equal(parseStatusRecord({ ...base, ...patch }), null, JSON.stringify(patch));
	}
});

test("accepts valid usage and context boundary values", () => {
	const base = {
		version: 1,
		pid: 123,
		sessionId: "session-1",
		state: "gen",
		updatedAt: 1000,
	};
	const zeroUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, total: 0 };
	const zeroContext = { tokens: 0, window: 1, percent: 0 };
	assert.deepEqual(parseStatusRecord({ ...base, usage: zeroUsage, context: zeroContext }), {
		...base,
		usage: zeroUsage,
		context: zeroContext,
	});

	const fractional = { ...usage, cost: 0.0123, total: 5500.5 };
	const over100 = { tokens: 137400, window: 100000, percent: 137.5 };
	const parsed = parseStatusRecord({ ...base, usage: fractional, context: over100 });
	assert.ok(parsed);
	assert.equal(parsed.usage?.cost, 0.0123);
	assert.equal(parsed.usage?.total, 5500.5);
	assert.equal(parsed.context?.percent, 137.5);
	assert.deepEqual(parsed.context, over100);

	const withExtras = parseStatusRecord({
		...base,
		usage: { ...usage, extra: 1 },
		context: { ...contextUsage, extra: "kept" },
	});
	assert.ok(withExtras);
	assert.deepEqual(withExtras.usage, { ...usage, extra: 1 });
	assert.deepEqual(withExtras.context, { ...contextUsage, extra: "kept" });

	const mismatchedTotal = { ...usage, total: 999999 };
	const mismatched = parseStatusRecord({ ...base, usage: mismatchedTotal });
	assert.ok(mismatched);
	assert.deepEqual(mismatched.usage, mismatchedTotal);

	const onlyUsage = parseStatusRecord({ ...base, usage });
	assert.ok(onlyUsage);
	assert.equal(onlyUsage.context, undefined);
	const onlyContext = parseStatusRecord({ ...base, context: contextUsage });
	assert.ok(onlyContext);
	assert.equal(onlyContext.usage, undefined);
});

test("keeps legacy v1 records readable alongside new fields", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 918, (pid) => pid === 918);
	try {
		const legacy = {
			version: 1,
			pid: 918,
			sessionId: "old",
			state: "idle",
			updatedAt: 1000,
		};
		writeFileSync(join(directory, "918.json"), JSON.stringify(legacy));
		const record = store.get(918);
		assert.deepEqual(record, legacy);
		assert.equal(Object.hasOwn(record as object, "usage"), false);
		assert.equal(Object.hasOwn(record as object, "context"), false);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("prunes persisted records with malformed usage or context", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 920, (pid) => pid === 920 || pid === 921);
	try {
		writeFileSync(join(directory, "920.json"), JSON.stringify({
			version: 1,
			pid: 920,
			sessionId: "bad-usage",
			state: "idle",
			updatedAt: 1000,
			usage: { ...usage, total: -1 },
		}));
		writeFileSync(join(directory, "921.json"), JSON.stringify({
			version: 1,
			pid: 921,
			sessionId: "bad-context",
			state: "idle",
			updatedAt: 1000,
			context: { ...contextUsage, window: 0 },
		}));

		assert.equal(store.get(920), null);
		assert.equal(existsSync(join(directory, "920.json")), false);
		assert.equal(store.get(921), null);
		assert.equal(existsSync(join(directory, "921.json")), false);
		assert.deepEqual(store.list(), []);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

const card = {
	width: 30,
	lines: ["\x1b[38;2;122;162;247m~/repo\x1b[0m main", "42M 135k $0.000"],
};

test("publishCard patches only card and preserves every other field", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 830, (pid) => pid === 830);
	try {
		const published = store.publish({
			sessionId: "s-830",
			state: "gen",
			tmux,
			cwd: "/work/repo",
			title: "title",
			worktree,
			subagents,
			usage,
			context: contextUsage,
		});
		const path = join(directory, "830.json");
		// Unknown extra keys must survive a card patch verbatim.
		const onDisk = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		writeFileSync(path, JSON.stringify({ ...onDisk, extra: { kept: true } }));

		store.publishCard(card);

		const record = store.get(830);
		assert.ok(record);
		assert.deepEqual(record.card, card);
		assert.equal(record.updatedAt, published.updatedAt);
		assert.equal(record.state, "gen");
		assert.equal(record.sessionId, "s-830");
		assert.equal(record.version, 1);
		assert.deepEqual(record.tmux, tmux);
		assert.equal(record.cwd, "/work/repo");
		assert.equal(record.title, "title");
		assert.deepEqual(record.worktree, worktree);
		assert.deepEqual(record.subagents, subagents);
		assert.deepEqual(record.usage, usage);
		assert.deepEqual(record.context, contextUsage);

		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		assert.equal(raw.updatedAt, published.updatedAt);
		assert.equal(raw.state, "gen");
		assert.deepEqual(raw.card, card);
		assert.deepEqual(raw.extra, { kept: true });
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("card snapshots round-trip the optional structured web model", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 838, (pid) => pid === 838);
	const webCard = {
		version: 1 as const,
		lines: [
			{
				left: [
					{ key: "title", source: "session.name", text: "session", color: "224;175;104", group: 0, priority: 30 },
					{
						key: "ctxBar",
						source: "ctx.bar",
						text: "[██░░]",
						color: "158;206;106",
						group: 0,
						priority: 60,
						bar: { percent: 50, cells: 4 },
					},
				],
				right: [
					{ key: "model", source: "model.id", text: "auto", color: "122;162;247", group: 0, priority: 95 },
				],
			},
		],
	};
	try {
		store.publish({ sessionId: "s-838", state: "gen", tmux, cwd: "/work/repo" });
		store.publishCard({ ...card, web: webCard });
		const record = store.get(838);
		assert.deepEqual(record?.card, { ...card, web: webCard });

		// publish() preserves the patched card including its structured model.
		const published = store.publish({ sessionId: "s-838", state: "idle" });
		assert.deepEqual(published.card, { ...card, web: webCard });

		// Invalid web models fail the card snapshot validation (record is dropped).
		const rawPath = join(directory, "838.json");
		const raw = JSON.parse(readFileSync(rawPath, "utf8")) as Record<string, unknown>;
		raw.card = { ...card, web: { version: 1, lines: [{ left: [{ key: "x" }] }] } };
		writeFileSync(rawPath, JSON.stringify(raw));
		assert.equal(store.get(838), null);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publishCard(undefined) removes the key and leaves the rest intact", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 831, (pid) => pid === 831);
	try {
		const published = store.publish({ sessionId: "s-831", state: "done", tmux, cwd: "/work/repo" });
		store.publishCard(card);
		assert.deepEqual(store.get(831)?.card, card);

		store.publishCard(undefined);

		const raw = JSON.parse(readFileSync(join(directory, "831.json"), "utf8")) as Record<string, unknown>;
		assert.equal(Object.hasOwn(raw, "card"), false);
		assert.equal(raw.updatedAt, published.updatedAt);
		assert.equal(raw.state, "done");
		assert.equal(raw.sessionId, "s-831");
		assert.deepEqual(raw.tmux, tmux);
		assert.equal(raw.cwd, "/work/repo");

		// Removing an absent key is still a harmless rewrite of the same record.
		store.publishCard(undefined);
		assert.equal(Object.hasOwn(store.get(831) as object, "card"), false);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish preserves a card patched by publishCard", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 832, (pid) => pid === 832);
	try {
		store.publish({ sessionId: "s-832", state: "gen", tmux, cwd: "/work/repo" });
		store.publishCard(card);
		assert.deepEqual(store.get(832)?.card, card);

		const published = store.publish({ sessionId: "s-832", state: "idle" });

		assert.equal(published.state, "idle");
		assert.deepEqual(published.card, card);
		// Only card is carried over; other omitted keys are dropped as before.
		assert.equal(Object.hasOwn(published, "cwd"), false);
		assert.equal(Object.hasOwn(published, "tmux"), false);

		const record = store.get(832);
		assert.ok(record);
		assert.equal(record.state, "idle");
		assert.deepEqual(record.card, card);

		const raw = JSON.parse(readFileSync(join(directory, "832.json"), "utf8")) as Record<string, unknown>;
		assert.equal(raw.state, "idle");
		assert.deepEqual(raw.card, card);
		assert.equal(Object.hasOwn(raw, "cwd"), false);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish accepts card inline and writes it in one go", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 833, (pid) => pid === 833);
	try {
		const path = join(directory, "833.json");
		assert.equal(existsSync(path), false);

		const published = store.publish({ sessionId: "s-833", state: "gen", card });
		assert.deepEqual(published.card, card);

		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		assert.deepEqual(raw.card, card);
		assert.equal(raw.state, "gen");
		assert.deepEqual(store.get(833)?.card, card);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("explicit card in publish replaces the previous on-disk card", () => {
	const replacement = { width: 40, lines: ["new"] };
	const directory = temporaryStore();
	const store = new StatusStore(directory, 834, (pid) => pid === 834);
	try {
		const path = join(directory, "834.json");
		// (i) explicit after explicit
		store.publish({ sessionId: "s-834", state: "gen", card });
		store.publish({ sessionId: "s-834", state: "gen", card: replacement });
		assert.deepEqual(JSON.parse(readFileSync(path, "utf8")).card, replacement);

		// (ii) explicit after a publishCard patch
		store.publish({ sessionId: "s-834", state: "gen" });
		store.publishCard(card);
		assert.deepEqual(store.get(834)?.card, card);
		store.publish({ sessionId: "s-834", state: "idle", card: replacement });
		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		assert.deepEqual(raw.card, replacement);
		assert.equal(raw.state, "idle");
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish works without an on-disk record and omits card", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 835, (pid) => pid === 835);
	try {
		const path = join(directory, "835.json");
		assert.equal(existsSync(path), false);

		const published = store.publish({ sessionId: "s-835", state: "idle" });

		assert.equal(Object.hasOwn(published, "card"), false);
		assert.equal(store.get(835)?.card, undefined);
		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		assert.equal(Object.hasOwn(raw, "card"), false);
		assert.equal(raw.state, "idle");
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish drops card when the on-disk record is malformed", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 836, (pid) => pid === 836);
	try {
		const path = join(directory, "836.json");
		const malformed: Array<{ label: string; text: string }> = [
			{ label: "corrupt-json", text: "{not json" },
			{
				label: "invalid-record",
				text: JSON.stringify({ version: 1, pid: 836, sessionId: "", state: "idle", updatedAt: 1000 }),
			},
			{
				label: "malformed-card",
				text: JSON.stringify({
					version: 1,
					pid: 836,
					sessionId: "s-836",
					state: "idle",
					updatedAt: 1000,
					card: { width: 30, lines: [1] },
				}),
			},
			{
				label: "foreign-pid",
				text: JSON.stringify({
					version: 1,
					pid: 999,
					sessionId: "other",
					state: "idle",
					updatedAt: 1000,
					card,
				}),
			},
		];
		for (const { label, text } of malformed) {
			writeFileSync(path, text);

			const published = store.publish({ sessionId: "s-836", state: "idle" });
			assert.equal(Object.hasOwn(published, "card"), false, label);

			const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
			assert.equal(raw.pid, 836, label);
			assert.equal(raw.sessionId, "s-836", label);
			assert.equal(Object.hasOwn(raw, "card"), false, label);
			assert.ok(parseStatusRecord(raw), label);
		}
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish preserves card when updatedAt advances", async () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 837, (pid) => pid === 837);
	try {
		store.publish({ sessionId: "s-837", state: "gen" });
		store.publishCard(card);
		const first = store.get(837);
		assert.ok(first);

		await new Promise((resolve) => setTimeout(resolve, 5));

		const second = store.publish({ sessionId: "s-837", state: "done" });
		assert.ok(second.updatedAt > first.updatedAt);
		assert.equal(second.state, "done");
		assert.deepEqual(second.card, card);

		const record = store.get(837);
		assert.ok(record);
		assert.equal(record.updatedAt, second.updatedAt);
		assert.deepEqual(record.card, card);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("lastDoneAt is stamped on done and preserved across gen/idle publishes", async () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 839, (pid) => pid === 839);
	try {
		const first = store.publish({ sessionId: "s-839", state: "gen" });
		assert.ok(typeof first.lastDoneAt === "number" && Number.isFinite(first.lastDoneAt));
		const seeded = first.lastDoneAt;

		await new Promise((resolve) => setTimeout(resolve, 5));
		const running = store.publish({ sessionId: "s-839", state: "gen" });
		assert.ok(running.updatedAt > first.updatedAt);
		assert.equal(running.lastDoneAt, seeded, "gen heartbeat must not move lastDoneAt");

		await new Promise((resolve) => setTimeout(resolve, 5));
		const done = store.publish({ sessionId: "s-839", state: "done" });
		assert.ok(done.updatedAt > running.updatedAt);
		assert.ok((done.lastDoneAt ?? 0) >= done.updatedAt, "done stamps lastDoneAt");
		const doneAt = done.lastDoneAt;

		await new Promise((resolve) => setTimeout(resolve, 5));
		const idle = store.publish({ sessionId: "s-839", state: "idle" });
		assert.equal(idle.lastDoneAt, doneAt, "idle after done keeps lastDoneAt");
		const record = store.get(839);
		assert.equal(record?.lastDoneAt, doneAt);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("lastDoneAt is not re-stamped while waiting on subagents", async () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 843, (pid) => pid === 843);
	// Wait until the `Date.now()` millisecond actually advances, so every publish
	// below is guaranteed to carry a strictly newer `updatedAt` (no flakiness on a
	// coarse clock, and no arbitrary sleep).
	const tick = async (): Promise<void> => {
		const before = Date.now();
		while (Date.now() === before) await new Promise((resolve) => setTimeout(resolve, 1));
	};
	try {
		const first = store.publish({ sessionId: "s-843", state: "gen", renderState: "gen" });
		const seeded = first.lastDoneAt;
		assert.ok(typeof seeded === "number" && Number.isFinite(seeded));

		// The main turn settled while its subagents are still running: `state` stays
		// `done`, the drawn state is `waiting` — that is still busy work, not a
		// completion, so the ordering stamp must not move.
		await tick();
		const waiting = store.publish({ sessionId: "s-843", state: "done", renderState: "waiting" });
		assert.ok(waiting.updatedAt > first.updatedAt);
		assert.equal(waiting.lastDoneAt, seeded, "entering waiting must not stamp lastDoneAt");

		await tick();
		const waitingAgain = store.publish({ sessionId: "s-843", state: "done", renderState: "waiting" });
		assert.ok(waitingAgain.updatedAt > waiting.updatedAt);
		assert.equal(waitingAgain.lastDoneAt, seeded, "a waiting heartbeat must not move lastDoneAt");

		// Subagents finished: the drawn state is finally `done` -> stamp once.
		await tick();
		const done = store.publish({ sessionId: "s-843", state: "done", renderState: "done" });
		assert.ok(done.updatedAt > waitingAgain.updatedAt);
		assert.ok((done.lastDoneAt ?? 0) >= done.updatedAt, "entering effective done stamps lastDoneAt");
		const stamp = done.lastDoneAt;
		assert.ok((stamp ?? 0) > (seeded ?? 0), "the waiting period must not have advanced the stamp");

		// A repeat publish of an unchanged `done` (rename / usage capture) keeps the stamp.
		await tick();
		const repeated = store.publish({ sessionId: "s-843", state: "done", renderState: "done" });
		assert.ok(repeated.updatedAt > done.updatedAt);
		assert.equal(repeated.lastDoneAt, stamp, "a repeat done publish must not re-stamp");

		await tick();
		const idle = store.publish({ sessionId: "s-843", state: "idle", renderState: "idle" });
		assert.equal(idle.lastDoneAt, stamp, "idle after done keeps lastDoneAt");
		assert.equal(store.get(843)?.lastDoneAt, stamp);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish emits exactly one update event when preserving card", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 838, (pid) => pid === 838);
	try {
		store.publish({ sessionId: "s-838", state: "gen" });
		store.publishCard(card);
		const events: Array<{ directory: string; pid?: number }> = [];
		const unsubscribe = store.subscribe((event) => events.push(event));
		try {
			store.publish({ sessionId: "s-838", state: "idle" });
			assert.deepEqual(events, [{ directory: store.directory, pid: 838 }]);
			assert.deepEqual(store.get(838)?.card, card);
		} finally {
			unsubscribe();
		}
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish preserves card across a sessionId change on the same pid", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 839, (pid) => pid === 839);
	try {
		store.publish({ sessionId: "s-1", state: "idle" });
		store.publishCard(card);

		const published = store.publish({ sessionId: "s-2", state: "gen" });

		assert.equal(published.sessionId, "s-2");
		assert.deepEqual(published.card, card);
		const record = store.get(839);
		assert.ok(record);
		assert.equal(record.sessionId, "s-2");
		assert.deepEqual(record.card, card);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish normalizes an inherited card to width and lines", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 841, (pid) => pid === 841);
	try {
		const path = join(directory, "841.json");
		writeFileSync(path, JSON.stringify({
			version: 1,
			pid: 841,
			sessionId: "s-841",
			state: "idle",
			updatedAt: 1000,
			card: { ...card, extra: "dropped" },
		}));

		const published = store.publish({ sessionId: "s-841", state: "gen" });

		assert.deepEqual(published.card, card);
		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		assert.deepEqual(raw.card, card);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publishCard is a strict no-op without a usable own record", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 840, (pid) => pid === 840);
	try {
		const path = join(directory, "840.json");
		assert.equal(existsSync(path), false);
		store.publishCard(card);
		assert.equal(existsSync(path), false);
		assert.deepEqual(store.list(), []);

		const corrupt = "{not json";
		writeFileSync(path, corrupt);
		store.publishCard(card);
		assert.equal(readFileSync(path, "utf8"), corrupt);
		assert.equal(existsSync(path), true);

		const foreign = JSON.stringify({
			version: 1,
			pid: 999,
			sessionId: "other",
			state: "idle",
			updatedAt: 1000,
		});
		writeFileSync(path, foreign);
		store.publishCard(card);
		assert.equal(readFileSync(path, "utf8"), foreign);

		const invalid = JSON.stringify({
			version: 1,
			pid: 840,
			sessionId: "",
			state: "idle",
			updatedAt: 1000,
		});
		writeFileSync(path, invalid);
		store.publishCard(card);
		assert.equal(readFileSync(path, "utf8"), invalid);
		assert.equal(existsSync(path), true);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publishCard emits the normal store update event", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 850, (pid) => pid === 850);
	try {
		store.publish({ sessionId: "s-850", state: "gen" });
		const events: Array<{ directory: string; pid?: number }> = [];
		const unsubscribe = store.subscribe((event) => events.push(event));
		try {
			store.publishCard(card);
			assert.deepEqual(events, [{ directory: store.directory, pid: 850 }]);
			assert.deepEqual(store.get(850)?.card, card);
		} finally {
			unsubscribe();
		}
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("validates the card field", () => {
	const base = {
		version: 1,
		pid: 123,
		sessionId: "session-1",
		state: "gen",
		updatedAt: 1000,
	};
	const patches: Array<Record<string, unknown>> = [
		{ card: null },
		{ card: [] },
		{ card: {} },
		{ card: "x" },
		{ card: 5 },
		{ card: true },
		{ card: { width: 0, lines: [] } },
		{ card: { width: -1, lines: [] } },
		{ card: { width: Number.NaN, lines: [] } },
		{ card: { width: Number.POSITIVE_INFINITY, lines: [] } },
		{ card: { width: Number.NEGATIVE_INFINITY, lines: [] } },
		{ card: { width: "30", lines: [] } },
		{ card: { width: 30 } },
		{ card: { width: 30, lines: "x" } },
		{ card: { width: 30, lines: null } },
		{ card: { width: 30, lines: {} } },
		{ card: { width: 30, lines: [1] } },
		{ card: { width: 30, lines: ["a", null] } },
		{ card: { lines: ["a"] } },
	];
	for (const patch of patches) {
		assert.equal(parseStatusRecord({ ...base, ...patch }), null, JSON.stringify(patch));
	}

	const emptyLines = { width: 1, lines: [] };
	assert.deepEqual(parseStatusRecord({ ...base, card: emptyLines }), {
		...base,
		card: emptyLines,
	});
	const multi = { width: 30.5, lines: ["a", "b"] };
	assert.deepEqual(parseStatusRecord({ ...base, card: multi }), {
		...base,
		card: multi,
	});
	const withExtras = parseStatusRecord({ ...base, card: { ...multi, extra: "kept" } });
	assert.ok(withExtras);
	assert.deepEqual(withExtras.card, { ...multi, extra: "kept" });
});

test("prunes persisted records with a malformed card", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 930, (pid) => pid === 930);
	try {
		writeFileSync(join(directory, "930.json"), JSON.stringify({
			version: 1,
			pid: 930,
			sessionId: "bad-card",
			state: "idle",
			updatedAt: 1000,
			card: { width: 30, lines: [1] },
		}));

		assert.equal(store.get(930), null);
		assert.equal(existsSync(join(directory, "930.json")), false);
		assert.deepEqual(store.list(), []);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("legacy statusline-only records are not surfaced as card", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 931, (pid) => pid === 931);
	try {
		const path = join(directory, "931.json");
		writeFileSync(path, JSON.stringify({
			version: 1,
			pid: 931,
			sessionId: "legacy",
			state: "idle",
			updatedAt: 1000,
			statusline: { width: 30, lines: ["legacy"] },
		}));

		const record = store.get(931);
		assert.ok(record);
		assert.equal(record.card, undefined);
		assert.deepEqual(parseStatusRecord(record)?.card, undefined);

		// publish neither inherits the legacy key nor writes it back as card.
		const published = store.publish({ sessionId: "legacy", state: "gen" });
		assert.equal(published.card, undefined);
		const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
		assert.equal(raw.card, undefined);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publish carries the derived renderState without changing `state`", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 940, (pid) => pid === 940);
	try {
		const waiting = store.publish({ sessionId: "sess-render", state: "done", renderState: "waiting" });
		assert.equal(waiting.state, "done", "the primary state keeps the idle|gen|done vocabulary");
		assert.equal(waiting.renderState, "waiting");
		const onDisk = JSON.parse(readFileSync(join(directory, "940.json"), "utf8")) as Record<string, unknown>;
		assert.equal(onDisk.state, "done");
		assert.equal(onDisk.renderState, "waiting");

		// No renderState → no key at all (older readers see an unchanged record).
		const plain = store.publish({ sessionId: "sess-render", state: "gen" });
		assert.equal("renderState" in plain, false);
		const plainRaw = JSON.parse(readFileSync(join(directory, "940.json"), "utf8")) as Record<string, unknown>;
		assert.equal("renderState" in plainRaw, false);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("publishCard preserves the record's renderState", () => {
	const directory = temporaryStore();
	const store = new StatusStore(directory, 941, (pid) => pid === 941);
	try {
		store.publish({ sessionId: "sess-card", state: "done", renderState: "waiting" });
		store.publishCard({ width: 20, lines: ["⠁ card"] });
		const record = store.get(941);
		assert.ok(record);
		assert.equal(record.state, "done");
		assert.equal(record.renderState, "waiting");
		assert.deepEqual(record.card?.lines, ["⠁ card"]);
	} finally {
		store.close();
		rmSync(directory, { recursive: true, force: true });
	}
});

test("parseStatusRecord accepts waiting, drops an invalid renderState but keeps the record", () => {
	const base = {
		version: 1,
		pid: 942,
		sessionId: "sess-parse",
		state: "done",
		updatedAt: 1000,
	};
	assert.equal(parseStatusRecord({ ...base, renderState: "waiting" })?.renderState, "waiting");
	assert.equal(parseStatusRecord({ ...base, renderState: "gen" })?.renderState, "gen");
	assert.equal(parseStatusRecord(base)?.renderState, undefined, "legacy records have no field");

	// A bogus value drops the field only: `state` is authoritative, and a record
	// is never nulled (which would prune the file) over a derived field.
	const bogus = parseStatusRecord({ ...base, renderState: "napping" });
	assert.ok(bogus, "the record survives");
	assert.equal(bogus.state, "done");
	assert.equal("renderState" in bogus, false, "the invalid value is never forwarded");
	const nonString = parseStatusRecord({ ...base, renderState: 3 });
	assert.ok(nonString);
	assert.equal("renderState" in nonString, false);
	// The input object is not mutated by the sanitizing parse.
	const input = { ...base, renderState: "napping" };
	parseStatusRecord(input);
	assert.equal(input.renderState, "napping");

	// An unknown `state` is still rejected: the primary vocabulary did not grow.
	assert.equal(parseStatusRecord({ ...base, state: "waiting" }), null);
});
