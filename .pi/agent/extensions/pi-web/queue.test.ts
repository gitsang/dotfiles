import assert from "node:assert/strict";
import test from "node:test";
import { MAX_QUEUE_ITEM_CHARS } from "./protocol.ts";
import { PendingQueueTracker, QUEUE_GRACE_MS, queueDisplayText, queuedMessageText } from "./queue.ts";

test("queueDisplayText: raw text wins, empty text with images becomes a placeholder", () => {
	assert.equal(queueDisplayText("fix the test"), "fix the test");
	assert.equal(queueDisplayText("  keep as-is  ", 2), "  keep as-is  ");
	assert.equal(queueDisplayText("", 0), "");
	assert.equal(queueDisplayText("   ", 0), "");
	assert.equal(queueDisplayText("", 1), "[1 image]");
	assert.equal(queueDisplayText("  ", 2), "[2 images]");
});

test("queuedMessageText: extracts the queue identity of a delivered user message", () => {
	assert.equal(queuedMessageText({ role: "user", content: "steer one" }), "steer one");
	assert.equal(
		queuedMessageText({
			role: "user",
			content: [
				{ type: "text", text: "look at this" },
				{ type: "image", data: "AA", mimeType: "image/png" },
			],
		}),
		"look at this",
	);
	assert.equal(queuedMessageText({ role: "user", content: [{ type: "image", data: "AA", mimeType: "image/png" }] }), "[1 image]");
	assert.equal(queuedMessageText(null), "");
	assert.equal(queuedMessageText({ role: "user" }), "");
});

test("PendingQueueTracker: push keeps steering and follow-up apart and stamps newestAt", () => {
	const tracker = new PendingQueueTracker();
	assert.equal(tracker.size, 0);
	assert.equal(tracker.newestAt, 0);

	assert.equal(tracker.push("steer", "first", 0, 1000), true);
	assert.equal(tracker.push("followUp", "later", 0, 1500), true);
	assert.equal(tracker.push("steer", "second", 0, 1200), true);
	assert.equal(tracker.push("steer", "   ", 0, 2000), false, "an empty, image-less input is not queueable");
	assert.equal(tracker.size, 3);
	assert.equal(tracker.newestAt, 1500, "newestAt is the newest recorded enqueue");
	assert.deepEqual(tracker.snapshot(), {
		steering: ["first", "second"],
		followUp: ["later"],
	});
});

test("PendingQueueTracker: removeDelivered matches steering first, then follow-up, earliest first", () => {
	const tracker = new PendingQueueTracker();
	tracker.push("steer", "same text", 0, 10);
	tracker.push("steer", "same text", 0, 20);
	tracker.push("followUp", "other", 0, 30);

	assert.equal(tracker.removeDelivered("same text"), true);
	assert.deepEqual(tracker.snapshot(), { steering: ["same text"], followUp: ["other"] });
	assert.equal(tracker.removeDelivered("same text"), true);
	assert.deepEqual(tracker.snapshot(), { steering: [], followUp: ["other"] });
	assert.equal(tracker.removeDelivered("other"), true);
	assert.equal(tracker.size, 0);

	// A queued follow-up is matched after steering, and only one entry is removed.
	tracker.push("steer", "shared", 0, 40);
	tracker.push("followUp", "shared", 0, 50);
	assert.equal(tracker.removeDelivered("shared"), true);
	assert.deepEqual(tracker.snapshot(), { steering: [], followUp: ["shared"] });
	assert.equal(tracker.removeDelivered("shared"), true);
	assert.equal(tracker.size, 0);
});

test("PendingQueueTracker: removeDelivered tolerates surrounding whitespace and keeps unmatched entries", () => {
	const tracker = new PendingQueueTracker();
	tracker.push("steer", "expanded prompt text", 0, 10);
	tracker.push("steer", "  padded  ", 0, 20);

	assert.equal(tracker.removeDelivered("padded"), true, "whitespace differences still match");
	assert.equal(tracker.removeDelivered("never queued"), false);
	assert.equal(tracker.removeDelivered(""), false);
	assert.equal(tracker.removeDelivered("   "), false);
	assert.deepEqual(tracker.snapshot(), { steering: ["expanded prompt text"], followUp: [] });
});

test("PendingQueueTracker: clear empties everything and resets newestAt", () => {
	const tracker = new PendingQueueTracker();
	tracker.push("steer", "a", 0, 100);
	assert.equal(tracker.clear(), true);
	assert.equal(tracker.size, 0);
	assert.equal(tracker.newestAt, 0);
	assert.equal(tracker.clear(), false, "clearing an empty tracker reports no change");
	assert.deepEqual(tracker.snapshot(), { steering: [], followUp: [] });
});

test("PendingQueueTracker: snapshot caps each item at MAX_QUEUE_ITEM_CHARS", () => {
	const tracker = new PendingQueueTracker();
	const long = "x".repeat(MAX_QUEUE_ITEM_CHARS + 100);
	tracker.push("steer", long, 0, 10);
	tracker.push("followUp", "short", 0, 20);
	const snapshot = tracker.snapshot();
	assert.equal(snapshot.steering[0].length, MAX_QUEUE_ITEM_CHARS);
	assert.equal(snapshot.steering[0].endsWith("\u2026"), true);
	assert.equal(snapshot.followUp[0], "short");
	// The stored text is untouched: a later snapshot with a bigger cap is full length again.
	assert.equal(tracker.snapshot(MAX_QUEUE_ITEM_CHARS + 100).steering[0], long);
});

test("QUEUE_GRACE_MS is a positive grace window", () => {
	assert.equal(Number.isFinite(QUEUE_GRACE_MS), true);
	assert.ok(QUEUE_GRACE_MS >= 500, "the grace window must outlive the input → enqueue gap in pi");
});
