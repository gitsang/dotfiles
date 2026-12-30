import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
	DEFAULT_BUSY_POLL_MS,
	SubagentBusyMonitor,
	isRunningAsyncRun,
	isRunningAsyncStatus,
	summarizeAsyncRun,
} from "./subagent-busy.ts";

const SESSION_FILE = "/sessions/mine.jsonl";
const OTHER_SESSION_FILE = "/sessions/theirs.jsonl";

function runStatus(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		runId: "run-1",
		toolCallId: "call-1",
		sessionId: SESSION_FILE,
		mode: "single",
		state: "running",
		startedAt: 1_000,
		lastUpdate: 2_000,
		lastActivityAt: 2_000,
		steps: [{ agent: "worker", description: "do the thing" }],
		...overrides,
	};
}

// ─── pure classification ─────────────────────────────────────────────────────

test("summarizeAsyncRun whitelists only the fields the busy decision needs", () => {
	const summary = summarizeAsyncRun(runStatus({ pid: 4321 }));
	assert.deepEqual(summary, {
		runId: "run-1",
		state: "running",
		sessionFile: SESSION_FILE,
		at: 2_000,
		pid: 4321,
	});

	// toolCallId is the fallback id; lastActivityAt/startedAt are the fallback clocks.
	assert.equal(summarizeAsyncRun({ toolCallId: "call-9", sessionId: SESSION_FILE, state: "queued", lastActivityAt: 7 })?.runId, "call-9");
	assert.equal(summarizeAsyncRun({ runId: "r", sessionId: SESSION_FILE, state: "running", lastActivityAt: 7 })?.at, 7);
	assert.equal(summarizeAsyncRun({ runId: "r", sessionId: SESSION_FILE, state: "running", startedAt: 5 })?.at, 5);

	// no id or no clock → nothing to judge
	assert.equal(summarizeAsyncRun({ sessionId: SESSION_FILE, state: "running", startedAt: 5 }), null);
	assert.equal(summarizeAsyncRun({ runId: "r", sessionId: SESSION_FILE, state: "running" }), null);
	// junk shapes
	for (const junk of [null, undefined, "running", 42, [], [{ runId: "r" }]]) {
		assert.equal(summarizeAsyncRun(junk), null);
	}
	// pid must be a positive safe integer to be recorded
	assert.equal("pid" in (summarizeAsyncRun(runStatus({ pid: 0 })) ?? {}), false);
	assert.equal("pid" in (summarizeAsyncRun(runStatus({ pid: -3 })) ?? {}), false);
	assert.equal("pid" in (summarizeAsyncRun(runStatus({ pid: "4321" })) ?? {}), false);
	// a non-string state cannot match the running set
	assert.equal(summarizeAsyncRun(runStatus({ state: 7 }))?.state, "");
});

test("only queued and running count as busy; every terminal/paused state does not", () => {
	const ctx = { sessionFile: SESSION_FILE, now: 3_000 };
	assert.equal(isRunningAsyncStatus(runStatus({ state: "running" }), ctx), true);
	assert.equal(isRunningAsyncStatus(runStatus({ state: "queued" }), ctx), true);
	for (const state of ["complete", "failed", "partial", "paused", "stopped", "rejected", "", "RUNNING", 7]) {
		assert.equal(
			isRunningAsyncStatus(runStatus({ state }), ctx),
			false,
			`state ${String(state)} must not be busy`,
		);
	}
});

test("runs of other sessions and unidentifiable sessions never count (fail-closed)", () => {
	const now = 3_000;
	assert.equal(
		isRunningAsyncStatus(runStatus({ sessionId: OTHER_SESSION_FILE }), { sessionFile: SESSION_FILE, now }),
		false,
	);
	assert.equal(isRunningAsyncStatus(runStatus({ sessionId: undefined }), { sessionFile: SESSION_FILE, now }), false);
	assert.equal(isRunningAsyncStatus(runStatus(), { sessionFile: "", now }), false);
	assert.equal(isRunningAsyncStatus(runStatus(), { sessionFile: "   ", now }), false);
	assert.equal(isRunningAsyncStatus(runStatus(), { now }), false, "no session file → nothing counts");
	// whitespace in the session file field is normalized on both sides
	assert.equal(isRunningAsyncStatus(runStatus({ sessionId: ` ${SESSION_FILE} ` }), { sessionFile: SESSION_FILE, now }), true);
});

test("a stale run stops counting; a fresh lastUpdate beats an old startedAt", () => {
	// default bound is 15 minutes
	const now = 10_000_000;
	const fresh = now - 1000;
	const stale = now - 15 * 60 * 1000 - 1;
	assert.equal(isRunningAsyncStatus(runStatus({ lastUpdate: fresh }), { sessionFile: SESSION_FILE, now }), true);
	assert.equal(isRunningAsyncStatus(runStatus({ lastUpdate: stale }), { sessionFile: SESSION_FILE, now }), false);
	// startedAt alone (no lastUpdate/lastActivityAt) is the last known sign of life
	assert.equal(
		isRunningAsyncStatus(runStatus({ lastUpdate: undefined, lastActivityAt: undefined, startedAt: stale }), {
			sessionFile: SESSION_FILE,
			now,
		}),
		false,
	);
	// a long-running run whose status was just updated stays busy
	assert.equal(
		isRunningAsyncStatus(runStatus({ startedAt: stale, lastUpdate: fresh, lastActivityAt: fresh }), {
			sessionFile: SESSION_FILE,
			now,
		}),
		true,
	);
	// exactly at the bound is still fresh; one ms past it is not
	assert.equal(isRunningAsyncStatus(runStatus({ lastUpdate: now - 5000 }), { sessionFile: SESSION_FILE, now, staleMs: 5000 }), true);
	assert.equal(isRunningAsyncStatus(runStatus({ lastUpdate: now - 5001 }), { sessionFile: SESSION_FILE, now, staleMs: 5000 }), false);
	// a clock that runs backwards (future timestamp) is not treated as stale
	assert.equal(isRunningAsyncStatus(runStatus({ lastUpdate: now + 60_000 }), { sessionFile: SESSION_FILE, now }), true);
	// unusable staleMs falls back to the default
	assert.equal(isRunningAsyncStatus(runStatus({ lastUpdate: now - 1000 }), { sessionFile: SESSION_FILE, now, staleMs: 0 }), true);
});

test("a dead runner pid ends the run; a missing pid falls back to the freshness bound", () => {
	const base = { sessionFile: SESSION_FILE, now: 3_000 };
	const dead = { ...base, isProcessAlive: () => false };
	const alive = { ...base, isProcessAlive: () => true };
	assert.equal(isRunningAsyncStatus(runStatus({ pid: 111 }), dead), false);
	assert.equal(isRunningAsyncStatus(runStatus({ pid: 111 }), alive), true);
	assert.equal(isRunningAsyncStatus(runStatus({ pid: undefined }), dead), true, "no pid → trust state + freshness");
	// the probe is never consulted for a run that is already ruled out
	let probes = 0;
	const counting = { ...base, isProcessAlive: () => (probes += 1, true) };
	assert.equal(isRunningAsyncStatus(runStatus({ pid: 111, state: "complete" }), counting), false);
	assert.equal(isRunningAsyncStatus(runStatus({ pid: 111, sessionId: OTHER_SESSION_FILE }), counting), false);
	assert.equal(probes, 0);
});

test("isRunningAsyncRun accepts an already summarized payload", () => {
	const summary = summarizeAsyncRun(runStatus());
	assert.equal(isRunningAsyncRun(summary, { sessionFile: SESSION_FILE, now: 3_000 }), true);
	assert.equal(isRunningAsyncRun(null, { sessionFile: SESSION_FILE, now: 3_000 }), false);
});

// ─── monitor ─────────────────────────────────────────────────────────────────

interface Scope {
	root: string;
	write(runId: string, status: Record<string, unknown> | string, scope?: string): string;
}

function writeRun(
	root: string,
	runId: string,
	status: Record<string, unknown> | string,
	scope = "pi-subagents-uid-1",
): string {
	const runDir = join(root, scope, "async-subagent-runs", runId);
	mkdirSync(runDir, { recursive: true });
	const path = join(runDir, "status.json");
	writeFileSync(path, typeof status === "string" ? status : JSON.stringify(status), "utf8");
	return path;
}

function createScope(t: { after(fn: () => void): void }): Scope {
	const root = mkdtempSync(join(tmpdir(), "pi-status-busy-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return {
		root,
		write: (runId, status, scope) => writeRun(root, runId, status, scope),
	};
}

test("monitor: no roots, missing directories and missing session file are all idle", (t) => {
	const scope = createScope(t);
	const now = Date.now();
	assert.equal(new SubagentBusyMonitor({ roots: [], sessionFile: SESSION_FILE }).refresh(), false);
	assert.equal(
		new SubagentBusyMonitor({ roots: [join(scope.root, "nope")], sessionFile: SESSION_FILE }).refresh(),
		false,
	);
	assert.equal(new SubagentBusyMonitor({ roots: [scope.root] }).refresh(), false, "no session file → fail-closed");
	assert.equal(new SubagentBusyMonitor({ roots: [scope.root], sessionFile: "" }).refresh(), false);
	// a run directory without a status file, and a scope without a runs dir
	mkdirSync(join(scope.root, "pi-subagents-empty", "async-subagent-runs"), { recursive: true });
	mkdirSync(join(scope.root, "pi-subagents-uid-1", "async-subagent-runs", "run-x"), { recursive: true });
	assert.equal(
		new SubagentBusyMonitor({ roots: [scope.root], sessionFile: SESSION_FILE, now: () => now }).refresh(),
		false,
	);
});

test("monitor: corrupt or half-written status.json is never busy", (t) => {
	const scope = createScope(t);
	const now = Date.now();
	scope.write("run-1", "{not json");
	const monitor = new SubagentBusyMonitor({ roots: [scope.root], sessionFile: SESSION_FILE, now: () => now });
	assert.equal(monitor.refresh(), false);
	// half-written JSON: still nothing to report
	scope.write("run-1", JSON.stringify(runStatus({ startedAt: now - 10, lastUpdate: now })).slice(0, 40));
	assert.equal(monitor.refresh(), false);
	// once the file is valid, the same monitor picks the run up
	scope.write("run-1", runStatus({ startedAt: now - 10, lastUpdate: now, lastActivityAt: now }));
	assert.equal(monitor.refresh(), true);
});

test("monitor: only this session's running runs count", (t) => {
	const scope = createScope(t);
	const now = Date.now();
	// other session + paused + partial + complete in this session's scope
	scope.write("other", runStatus({ runId: "other", sessionId: OTHER_SESSION_FILE, lastUpdate: now }));
	scope.write("paused", runStatus({ runId: "paused", state: "paused", lastUpdate: now }));
	scope.write("partial", runStatus({ runId: "partial", state: "partial", lastUpdate: now }));
	scope.write("done", runStatus({ runId: "done", state: "complete", lastUpdate: now }));
	const monitor = new SubagentBusyMonitor({ roots: [scope.root], sessionFile: SESSION_FILE });
	assert.equal(monitor.isBusy(), false);
	assert.equal(monitor.refresh(), false);
	assert.equal(monitor.isBusy(), false);

	scope.write("mine", runStatus({ runId: "mine", lastUpdate: now }));
	assert.equal(monitor.refresh(), true);
	assert.equal(monitor.isBusy(), true);
});

test("monitor: several runs → stays busy until the last one ends, then notifies once", async (t) => {
	const scope = createScope(t);
	const events: boolean[] = [];
	const monitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		pollMs: 0,
	});
	monitor.onChange((busy) => events.push(busy));
	const now = Date.now();
	scope.write("a", runStatus({ runId: "a", lastUpdate: now }));
	scope.write("b", runStatus({ runId: "b", state: "queued", lastUpdate: now }));

	assert.equal(monitor.refresh(), true);
	assert.deepEqual(events, [true], "busy flip is emitted once");

	// one of two finishes: still busy, no new notification
	scope.write("a", runStatus({ runId: "a", state: "complete", endedAt: now, lastUpdate: now }));
	assert.equal(monitor.refresh(), true);
	assert.deepEqual(events, [true]);

	// both finished (and the second run dir removed, as tmp cleanup would): idle again
	scope.write("b", runStatus({ runId: "b", state: "stopped", lastUpdate: now }));
	rmSync(join(scope.root, "pi-subagents-uid-1", "async-subagent-runs", "b"), { recursive: true, force: true });
	assert.equal(monitor.refresh(), false);
	assert.equal(monitor.isBusy(), false);
	assert.deepEqual(events, [true, false]);

	// a repeated refresh with nothing changed does not re-notify
	assert.equal(monitor.refresh(), false);
	assert.deepEqual(events, [true, false]);
	monitor.dispose();
	assert.equal(monitor.isBusy(), false);
});

test("monitor: a killed runner (dead pid) and a stale status file both stop counting", (t) => {
	const scope = createScope(t);
	const now = Date.now();
	scope.write("dead", runStatus({ runId: "dead", lastUpdate: now, pid: 4242 }));
	const deadMonitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		isProcessAlive: () => false,
	});
	assert.equal(deadMonitor.refresh(), false, "the runner pid is gone");

	const aliveMonitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		isProcessAlive: () => true,
	});
	assert.equal(aliveMonitor.refresh(), true);

	// same pid, but the status file has not been updated for longer than the bound
	rmSync(join(scope.root, "pi-subagents-uid-1", "async-subagent-runs", "dead"), { recursive: true, force: true });
	scope.write("stale", runStatus({ runId: "stale", lastUpdate: now - 60_000, lastActivityAt: now - 60_000 }));
	assert.equal(aliveMonitor.refresh(), true, "mirror session: dead run gone, stale run still within 15 min");
	const tightMonitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		staleMs: 1000,
		isProcessAlive: () => true,
	});
	assert.equal(tightMonitor.refresh(), false, "lastUpdate older than staleMs");
});

test("monitor: a status file untouched for longer than the staleness bound is skipped unread", (t) => {
	const scope = createScope(t);
	const now = Date.now();
	const path = scope.write("old", runStatus({ runId: "old", lastUpdate: now }));
	// Fresh content, ancient file: pi-subagents rewrites status.json on every run
	// event, so an untouched file is treated as an abandoned run without parsing.
	const ancient = (now - 60 * 60 * 1000) / 1000;
	utimesSync(path, ancient, ancient);
	const monitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		staleMs: 1000,
		isProcessAlive: () => true,
	});
	assert.equal(monitor.refresh(), false);
	// touching the file (as a live runner would) brings the run back
	const touch = now / 1000;
	utimesSync(path, touch, touch);
	assert.equal(monitor.refresh(), true);
});

test("monitor: unchanged status files are served from cache (no re-parse), changed ones are re-read", (t) => {
	const scope = createScope(t);
	const at = Math.floor(Date.now() / 1000);
	const base = { runId: "cached", sessionId: SESSION_FILE, mode: "single", startedAt: 1000, lastUpdate: Date.now() };
	const running = JSON.stringify({ ...base, state: "running", pad: "x" });
	const complete = JSON.stringify({ ...base, state: "complete", pad: "" });
	assert.equal(running.length, complete.length, "test fixture sizes must match to keep the stat signature");
	const path = scope.write("cached", running);
	utimesSync(path, at, at);

	const monitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		isProcessAlive: () => true,
	});
	assert.equal(monitor.refresh(), true);

	// Same size + same mtime: the cached verdict stands even though the bytes changed.
	writeFileSync(path, complete, "utf8");
	utimesSync(path, at, at);
	assert.equal(monitor.refresh(), true);

	// A write that also moves mtime invalidates the cache and re-reads the verdict.
	utimesSync(path, at + 1, at + 1);
	assert.equal(monitor.refresh(), false);
});

test("monitor: polling follows pollMs and reports flips through onChange", async (t) => {
	const scope = createScope(t);
	const now = Date.now();
	const events: boolean[] = [];
	const monitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		pollMs: 60,
	});
	monitor.onChange((busy) => events.push(busy));
	monitor.start();
	assert.equal(monitor.isBusy(), false);
	assert.deepEqual(events, [], "no flip → no notification");

	// Written right after start(): the throttled scan has not run yet.
	scope.write("late", runStatus({ runId: "late", lastUpdate: now }));
	assert.equal(monitor.isBusy(), false, "no scan before the poll interval elapses");
	assert.deepEqual(events, []);

	await delay(200);
	assert.equal(monitor.isBusy(), true, "the poll picked the run up");
	assert.deepEqual(events, [true]);

	// Polling stops on dispose.
	scope.write("late", runStatus({ runId: "late", state: "complete", lastUpdate: now }));
	monitor.dispose();
	await delay(150);
	assert.equal(monitor.isBusy(), false);
	assert.deepEqual(events, [true], "disposed monitors stop notifying");
});

test("monitor: pollMs 0 disables the interval and only refresh() scans", async (t) => {
	const scope = createScope(t);
	const now = Date.now();
	const monitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		pollMs: 0,
	});
	monitor.start();
	scope.write("manual", runStatus({ runId: "manual", lastUpdate: now }));
	await delay(120);
	assert.equal(monitor.isBusy(), false);
	assert.equal(monitor.refresh(), true);
	monitor.dispose();
});

test("monitor: runs spread across several temp scopes and roots are all seen", (t) => {
	const scope = createScope(t);
	const otherRoot = mkdtempSync(join(tmpdir(), "pi-status-busy-root-"));
	t.after(() => rmSync(otherRoot, { recursive: true, force: true }));
	const now = Date.now();
	// unrelated temp dirs must be ignored
	mkdirSync(join(scope.root, "not-a-subagents-scope", "async-subagent-runs", "run-1"), { recursive: true });
	scope.write("run-1", runStatus({ runId: "run-1", lastUpdate: now }), "pi-subagents-uid-2");
	assert.equal(
		new SubagentBusyMonitor({ roots: [scope.root], sessionFile: SESSION_FILE }).refresh(),
		true,
		"any pi-subagents-* scope in a configured root counts",
	);
	writeRun(otherRoot, "run-2", runStatus({ runId: "run-2", state: "queued", lastUpdate: now }), "pi-subagents-uid-3");
	assert.equal(
		new SubagentBusyMonitor({ roots: [otherRoot], sessionFile: SESSION_FILE }).refresh(),
		true,
		"second root",
	);
});

// ─── exit linger ─────────────────────────────────────────────────────────────

test("monitor: exitDelayMs lingers on the busy→idle edge without extra events", (t) => {
	const scope = createScope(t);
	const clock = { now: 1_000_000 };
	const monitor = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		pollMs: 0,
		exitDelayMs: 200,
		now: () => clock.now,
	});
	const events: boolean[] = [];
	monitor.onChange((busy) => events.push(busy));
	t.after(() => monitor.dispose());

	// Entering is immediate: no delay on the idle→busy edge.
	scope.write("run-1", runStatus({ runId: "run-1", startedAt: 0, lastUpdate: clock.now }));
	assert.equal(monitor.refresh(), true);
	assert.equal(monitor.isBusy(), true);
	assert.deepEqual(events, [true]);

	// The run finishes, but the linger keeps reporting busy and does not notify.
	scope.write("run-1", runStatus({ runId: "run-1", state: "complete", startedAt: 0, lastUpdate: clock.now }));
	clock.now += 100;
	assert.equal(monitor.refresh(), true, "still inside the linger window");
	assert.equal(monitor.isBusy(), true);
	assert.deepEqual(events, [true], "the linger must not emit a flip");

	// A new run arriving inside the linger window resets the clock.
	scope.write("run-2", runStatus({ runId: "run-2", startedAt: 0, lastUpdate: clock.now }));
	clock.now += 50;
	assert.equal(monitor.refresh(), true);
	scope.write("run-2", runStatus({ runId: "run-2", state: "complete", startedAt: 0, lastUpdate: clock.now }));

	// The window is measured from the last observation (1_000_150 here).
	assert.equal(monitor.refresh(), true, "0 ms after the last observation");
	clock.now += 199;
	assert.equal(monitor.refresh(), true, "199 ms after the last observation is still inside the 200 ms window");
	assert.equal(monitor.isBusy(), true);
	assert.deepEqual(events, [true], "still no flip while lingering");

	// Once the linger has elapsed the flag flips exactly once.
	clock.now += 2;
	assert.equal(monitor.refresh(), false, "past the linger window → idle");
	assert.equal(monitor.isBusy(), false);
	assert.deepEqual(events, [true, false]);
});

test("monitor: exitDelayMs 0 (default) and dispose() drop busy immediately", (t) => {
	const scope = createScope(t);
	const clock = { now: 2_000_000 };
	const immediate = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		pollMs: 0,
		now: () => clock.now,
	});
	t.after(() => immediate.dispose());
	scope.write("run-1", runStatus({ runId: "run-1", startedAt: 0, lastUpdate: clock.now }));
	assert.equal(immediate.refresh(), true);
	scope.write("run-1", runStatus({ runId: "run-1", state: "complete", startedAt: 0, lastUpdate: clock.now }));
	assert.equal(immediate.refresh(), false, "no linger by default (pure logic)");

	// dispose() clears the linger clock: a fresh start could not inherit a stale
	// lastBusyAt and report a phantom busy.
	scope.write("run-1", runStatus({ runId: "run-1", startedAt: 0, lastUpdate: clock.now }));
	const lingering = new SubagentBusyMonitor({
		roots: [scope.root],
		sessionFile: SESSION_FILE,
		pollMs: 0,
		exitDelayMs: 10_000,
		now: () => clock.now,
	});
	assert.equal(lingering.refresh(), true);
	assert.equal(lingering.isBusy(), true);
	lingering.dispose();
	assert.equal(lingering.isBusy(), false);
	// The run is gone; a disposed monitor has no stale linger clock to revive.
	scope.write("run-1", runStatus({ runId: "run-1", state: "complete", startedAt: 0, lastUpdate: clock.now }));
	clock.now += 10;
	assert.equal(lingering.refresh(), false, "after dispose a re-scan starts from a clean clock");
});

test("DEFAULT_BUSY_POLL_MS is one second", () => {
	assert.equal(DEFAULT_BUSY_POLL_MS, 1000);
});
