import assert from "node:assert/strict";
import test from "node:test";
import { HANDOFF_SYMBOL, HANDOFF_TTL_MS, storeHandoff, takeHandoff } from "./handoff.ts";

test("handoff store/consume round trip and single-slot latest-wins", () => {
	const store: Record<PropertyKey, unknown> = {};
	storeHandoff(store, { previousSessionId: "sess-1", reason: "new" }, 1000);
	storeHandoff(store, { previousSessionId: "sess-2", reason: "reload" }, 2000);

	const handoff = takeHandoff(store, 2500);
	assert.deepEqual(handoff, { previousSessionId: "sess-2", reason: "reload", at: 2000 });
	// consumed
	assert.equal(takeHandoff(store, 2500), undefined);
	assert.equal(HANDOFF_SYMBOL in store, false);
});

test("handoff expires after the TTL and is dropped on consume", () => {
	const store: Record<PropertyKey, unknown> = {};
	storeHandoff(store, { previousSessionId: "sess-old", reason: "fork" }, 1000);

	assert.equal(takeHandoff(store, 1000 + HANDOFF_TTL_MS + 1)?.previousSessionId, undefined);
	assert.equal(store[HANDOFF_SYMBOL], undefined);

	storeHandoff(store, { previousSessionId: "sess-edge", reason: "resume" }, 1000);
	assert.equal(takeHandoff(store, 1000 + HANDOFF_TTL_MS)?.reason, "resume");

	// custom ttl
	storeHandoff(store, { previousSessionId: "sess-short", reason: "new" }, 1000);
	assert.equal(takeHandoff(store, 1500, 100), undefined);
});

test("handoff drops malformed stored values", () => {
	const cases: unknown[] = [
		null,
		"string",
		42,
		{},
		{ previousSessionId: "", reason: "new", at: 1000 },
		{ previousSessionId: 7, reason: "new", at: 1000 },
		{ previousSessionId: "sess", reason: "quit", at: 1000 },
		{ previousSessionId: "sess", reason: "new", at: "1000" },
		{ previousSessionId: "sess", reason: "new" },
	];
	for (const value of cases) {
		const store: Record<PropertyKey, unknown> = { [HANDOFF_SYMBOL]: value };
		assert.equal(takeHandoff(store, 1000), undefined);
		assert.equal(store[HANDOFF_SYMBOL], undefined, "malformed handoff is consumed");
	}
});

test("handoff ignores unrelated global state", () => {
	const store: Record<PropertyKey, unknown> = { [Symbol.for("other.handoff")]: { previousSessionId: "x" } };
	storeHandoff(store, { previousSessionId: "sess-own", reason: "reload" }, 100);
	const handoff = takeHandoff(store, 200);
	assert.equal(handoff?.previousSessionId, "sess-own");
	assert.ok(Symbol.for("other.handoff") in store);
});
