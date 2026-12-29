import assert from "node:assert/strict";
import test from "node:test";
import type { ProcessStatusRecord } from "../pi-status/store.ts";
import type { WebCard } from "../pi-status/web-card.ts";
import { selectStatuslineWebRecord } from "./web-snapshot.ts";

const card: WebCard = {
	version: 1,
	lines: [
		{ left: [{ key: "model", source: "model.id", text: "m", color: "122;162;247", group: 0, priority: 95 }] },
	],
};

function record(overrides: Partial<ProcessStatusRecord> & { pid: number; sessionId: string }): ProcessStatusRecord {
	return {
		version: 1,
		state: "idle",
		updatedAt: 1,
		card: { width: 1, lines: [], web: card },
		...overrides,
	};
}

const alive = (): boolean => true;
const dead = (): boolean => false;

test("selectStatuslineWebRecord: both sessionId and pid supplied requires both to match", () => {
	const records = [
		record({ pid: 4242, sessionId: "new-session", updatedAt: 2 }),
		record({ pid: 1000, sessionId: "old-session", updatedAt: 1 }),
	];
	// old session whose stale summary pid points at a re-used pid -> no match, not
	// the new session's card.
	assert.equal(selectStatuslineWebRecord(records, { sessionId: "old-session", pid: 4242 }, alive), null);
	// both match -> returns the record
	const hit = selectStatuslineWebRecord(records, { sessionId: "new-session", pid: 4242 }, alive);
	assert.equal(hit?.record.pid, 4242);
	assert.equal(hit?.record.sessionId, "new-session");
});

test("selectStatuslineWebRecord: single-key queries match on that key only", () => {
	const records = [
		record({ pid: 10, sessionId: "a", updatedAt: 1 }),
		record({ pid: 20, sessionId: "b", updatedAt: 2 }),
	];
	const byPid = selectStatuslineWebRecord(records, { pid: 20 }, alive);
	assert.equal(byPid?.record.sessionId, "b");
	const bySession = selectStatuslineWebRecord(records, { sessionId: "a" }, alive);
	assert.equal(bySession?.record.pid, 10);
	assert.equal(selectStatuslineWebRecord(records, {}, alive), null);
});

test("selectStatuslineWebRecord: sessionId-only picks the latest updatedAt", () => {
	const records = [
		record({ pid: 10, sessionId: "same", updatedAt: 5 }),
		record({ pid: 20, sessionId: "same", updatedAt: 9 }),
	];
	const hit = selectStatuslineWebRecord(records, { sessionId: "same" }, alive);
	assert.equal(hit?.record.pid, 20);
});

test("selectStatuslineWebRecord: dead pids and records without a valid web card are ignored", () => {
	const records = [
		record({ pid: 10, sessionId: "dead", updatedAt: 2 }),
		record({ pid: 20, sessionId: "no-card", updatedAt: 2, card: { width: 1, lines: [] } }),
		record({ pid: 30, sessionId: "live", updatedAt: 1 }),
	];
	const probe = (pid: number): boolean => pid !== 10;
	assert.equal(selectStatuslineWebRecord(records, { sessionId: "dead", pid: 10 }, probe), null);
	assert.equal(selectStatuslineWebRecord(records, { sessionId: "no-card" }, alive), null);
	const hit = selectStatuslineWebRecord(records, { sessionId: "live", pid: 30 }, probe);
	assert.equal(hit?.record.pid, 30);
	assert.equal(selectStatuslineWebRecord(records, { pid: 10 }, dead), null);
});
