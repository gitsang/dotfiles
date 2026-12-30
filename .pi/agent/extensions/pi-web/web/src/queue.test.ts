import { test } from "node:test";
import assert from "node:assert/strict";

import { normalizeQueue, queueRows, queueSize } from "./queue.ts";

test("normalizeQueue: keeps string lists, drops junk, never throws", () => {
  assert.deepEqual(normalizeQueue({ steering: ["a", "b"], followUp: ["c"] }), { steering: ["a", "b"], followUp: ["c"] });
  assert.deepEqual(normalizeQueue({ steering: ["a", 7], followUp: "nope" }), { steering: ["a"], followUp: [] });
  assert.deepEqual(normalizeQueue({}), { steering: [], followUp: [] });
  assert.deepEqual(normalizeQueue(null), { steering: [], followUp: [] });
  assert.deepEqual(normalizeQueue("nope"), { steering: [], followUp: [] });
});

test("queueSize counts steering and follow-up entries", () => {
  assert.equal(queueSize({ steering: [], followUp: [] }), 0);
  assert.equal(queueSize(null), 0);
  assert.equal(queueSize({ steering: ["a", "b"], followUp: ["c"] }), 3);
});

test("queueRows: steering rows come first, each list numbered from 1", () => {
  assert.deepEqual(queueRows({ steering: ["steer one", "steer two"], followUp: ["after the turn"] }), [
    { mode: "steer", position: 1, text: "steer one" },
    { mode: "steer", position: 2, text: "steer two" },
    { mode: "follow-up", position: 1, text: "after the turn" },
  ]);
  assert.deepEqual(queueRows({ steering: [], followUp: ["only follow-up"] }), [
    { mode: "follow-up", position: 1, text: "only follow-up" },
  ]);
  assert.deepEqual(queueRows(null), []);
  assert.deepEqual(queueRows({ steering: [], followUp: [] }), []);
});
