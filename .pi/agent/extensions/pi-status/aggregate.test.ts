import assert from "node:assert/strict";
import test from "node:test";
import {
	RENDER_STATE_PRIORITY,
	deriveRenderState,
	effectiveRecordState,
	formatAggregateMarker,
	superscriptCount,
	type MarkerGlyphs,
	type State,
} from "./aggregate.ts";

const glyphs: MarkerGlyphs = { idle: "I", busy: "B", done: "D" };

test("shows one idle glyph when every Pi process is idle", () => {
	assert.equal(formatAggregateMarker(["idle"], glyphs), "I");
	assert.equal(formatAggregateMarker(["idle", "idle", "idle"], glyphs), "I");
});

test("shows only non-zero active state counts", () => {
	assert.equal(formatAggregateMarker(["idle", "gen"], glyphs), "B ¹");
	assert.equal(formatAggregateMarker(["done", "idle", "done"], glyphs), "D ²");
	assert.equal(
		formatAggregateMarker(["idle", "gen", "done", "gen", "done"], glyphs),
		"B ²D ²",
	);
});

test("supports multi-digit superscript counts and no registered processes", () => {
	assert.equal(superscriptCount(10), "¹⁰");
	assert.equal(formatAggregateMarker([], glyphs), null);
});

test("effectiveRecordState derives waiting only from a non-gen main state", () => {
	assert.equal(effectiveRecordState({ state: "done", renderState: "waiting" }), "waiting");
	assert.equal(effectiveRecordState({ state: "idle", renderState: "waiting" }), "waiting");
	// A real turn always wins: a stale waiting can never hide gen.
	assert.equal(effectiveRecordState({ state: "gen", renderState: "waiting" }), "gen");
	assert.equal(effectiveRecordState({ state: "gen" }), "gen");
	// Records from an older writer (no renderState) render exactly as `state`.
	assert.equal(effectiveRecordState({ state: "done" }), "done");
	assert.equal(effectiveRecordState({ state: "idle" }), "idle");
	assert.equal(effectiveRecordState({ state: "done", renderState: "done" }), "done");
	assert.equal(effectiveRecordState({ state: "idle", renderState: "idle" }), "idle");
});

test("RENDER_STATE_PRIORITY ranks gen < waiting < done < idle", () => {
	assert.ok(RENDER_STATE_PRIORITY.gen < RENDER_STATE_PRIORITY.waiting);
	assert.ok(RENDER_STATE_PRIORITY.waiting < RENDER_STATE_PRIORITY.done);
	assert.ok(RENDER_STATE_PRIORITY.done < RENDER_STATE_PRIORITY.idle);
	assert.deepEqual(Object.keys(RENDER_STATE_PRIORITY).sort(), ["done", "gen", "idle", "waiting"]);
});

test("deriveRenderState is the writer side of the same rule", () => {
	// a real turn always wins, busy or not
	assert.equal(deriveRenderState("gen", false), "gen");
	assert.equal(deriveRenderState("gen", true), "gen");
	// in-flight subagent work shows waiting on an otherwise settled session
	assert.equal(deriveRenderState("idle", true), "waiting");
	assert.equal(deriveRenderState("done", true), "waiting");
	// no subagent work: the main state is drawn as-is
	assert.equal(deriveRenderState("idle", false), "idle");
	assert.equal(deriveRenderState("done", false), "done");
});

test("deriveRenderState and effectiveRecordState agree for every (state, busy) pair", () => {
	const states: State[] = ["idle", "gen", "done"];
	for (const state of states) {
		for (const busy of [false, true]) {
			const written = deriveRenderState(state, busy);
			// What the publisher writes into the record is exactly what every reader
			// draws from it: the two sides are inverse on the whole input space.
			assert.equal(
				effectiveRecordState({ state, renderState: written }),
				written,
				`state=${state} busy=${String(busy)}`,
			);
		}
	}
});
