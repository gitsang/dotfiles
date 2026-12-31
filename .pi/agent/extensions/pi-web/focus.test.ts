import assert from "node:assert/strict";
import test from "node:test";
import { emitWebFocusEvidence, WEB_FOCUS_EVIDENCE_CHANNEL } from "./focus.ts";

function createEvents(throwOnEmit?: Error): {
	emitted: { channel: string; data: unknown }[];
	events: { emit(channel: string, data: unknown): void };
} {
	const emitted: { channel: string; data: unknown }[] = [];
	return {
		emitted,
		events: {
			emit(channel, data) {
				if (throwOnEmit) throw throwOnEmit;
				emitted.push({ channel, data });
			},
		},
	};
}

test("emitWebFocusEvidence emits {focused, sessionId} on the pi-focus:web channel", () => {
	const { events, emitted } = createEvents();
	assert.equal(emitWebFocusEvidence({ events }, "sess-1", true), true);
	assert.equal(emitWebFocusEvidence({ events }, "sess-1", false), true);
	assert.equal(WEB_FOCUS_EVIDENCE_CHANNEL, "pi-focus:web");
	assert.deepEqual(emitted, [
		{ channel: "pi-focus:web", data: { focused: true, sessionId: "sess-1" } },
		{ channel: "pi-focus:web", data: { focused: false, sessionId: "sess-1" } },
	]);
});

test("emitWebFocusEvidence omits an empty/absent sessionId", () => {
	const { events, emitted } = createEvents();
	assert.equal(emitWebFocusEvidence({ events }, "", true), true);
	assert.equal(emitWebFocusEvidence({ events }, null, false), true);
	assert.deepEqual(emitted, [
		{ channel: "pi-focus:web", data: { focused: true } },
		{ channel: "pi-focus:web", data: { focused: false } },
	]);
});

test("emitWebFocusEvidence rejects a non-boolean focused flag", () => {
	const { events, emitted } = createEvents();
	assert.equal(emitWebFocusEvidence({ events }, "sess-1", "true" as unknown as boolean), false);
	assert.deepEqual(emitted, []);
});

test("emitWebFocusEvidence never throws (stale runtime, missing events)", () => {
	const throwing = createEvents(new Error("stale extension runtime"));
	assert.equal(emitWebFocusEvidence({ events: throwing.events }, "sess-1", true), false);
	assert.deepEqual(throwing.emitted, []);
	assert.equal(emitWebFocusEvidence(undefined, "sess-1", true), false);
	assert.equal(emitWebFocusEvidence({}, "sess-1", true), false);
	assert.equal(emitWebFocusEvidence({ events: {} as { emit(c: string, d: unknown): void } }, "sess-1", true), false);
});
