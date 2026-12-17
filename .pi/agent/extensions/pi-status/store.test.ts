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
			["pid", "sessionId", "state", "updatedAt", "version"],
		);
		for (const key of ["cwd", "title", "worktree", "subagents", "tmux"]) {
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
