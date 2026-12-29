import assert from "node:assert/strict";
import test from "node:test";
import { piTitleArgumentCompletions as complete } from "./completions.ts";

test("completes top-level pi-title subcommands by prefix", () => {
	assert.deepEqual(complete(""), [
		{ value: "auto", label: "auto" },
		{ value: "gen", label: "gen" },
		{ value: "set", label: "set" },
	]);
	assert.deepEqual(complete("a"), [{ value: "auto", label: "auto" }]);
	assert.deepEqual(complete("G"), [{ value: "gen", label: "gen" }]);
	assert.deepEqual(complete("se"), [{ value: "set", label: "set" }]);
	assert.equal(complete("nope"), null);
});

test("completes auto flags with full argument values", () => {
	assert.deepEqual(complete("auto "), [
		{ value: "auto on", label: "auto on" },
		{ value: "auto off", label: "auto off" },
	]);
	assert.deepEqual(complete("auto o"), [
		{ value: "auto on", label: "auto on" },
		{ value: "auto off", label: "auto off" },
	]);
	assert.deepEqual(complete("AUTO OF"), [{ value: "auto off", label: "auto off" }]);
	assert.equal(complete("auto x"), null);
	assert.equal(complete("auto on "), null);
});

test("does not try to complete gen args or free-form set titles", () => {
	assert.equal(complete("gen "), null);
	assert.equal(complete("set "), null);
	assert.equal(complete("set my title"), null);
});
