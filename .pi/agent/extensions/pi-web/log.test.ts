import assert from "node:assert/strict";
import test from "node:test";
import { formatError, RingLogger } from "./log.ts";

test("RingLogger keeps the last `capacity` entries and formats details", () => {
	let now = 1000;
	const logger = new RingLogger({ capacity: 3, now: () => now });
	logger.info("one");
	now += 1000;
	logger.warn("two", "detail");
	now += 1000;
	logger.error("three");
	now += 1000;
	logger.debug("four");

	assert.equal(logger.size, 3);
	const entries = logger.entriesSnapshot();
	assert.deepEqual(
		entries.map((entry) => [entry.level, entry.message]),
		[
			["warn", "two: detail"],
			["error", "three"],
			["debug", "four"],
		],
	);

	const tail = logger.tail(2);
	assert.equal(tail.length, 2);
	assert.match(tail[0] ?? "", /ERROR three$/);
	assert.match(tail[1] ?? "", /DEBUG four$/);

	// tail clamps to capacity and count >= 1
	assert.equal(logger.tail(999).length, 3);
	assert.equal(logger.tail(0).length, 1);

	logger.clear();
	assert.equal(logger.size, 0);
	assert.deepEqual(logger.tail(5), []);
});

test("RingLogger truncates very long lines", () => {
	const logger = new RingLogger({ capacity: 5, maxLineChars: 10 });
	logger.info("a very long message indeed");
	const line = logger.tail(1)[0] ?? "";
	assert.ok(line.endsWith("a very lon…"));
});

test("formatError formats Error and non-Error values", () => {
	assert.equal(formatError(new Error("boom")), "boom");
	assert.equal(formatError(new TypeError("")), "TypeError");
	assert.equal(formatError("plain"), "plain");
	assert.equal(formatError(42), "42");
	assert.equal(formatError(null), "null");
});
