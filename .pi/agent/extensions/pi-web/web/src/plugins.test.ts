import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

import {
  DECLARED_SLOTS,
  EMPTY_SNAPSHOT,
  DEFAULT_SLOT_ORDER,
  getSnapshot,
  isDeclaredSlot,
  register,
  reset,
  subscribe,
} from "./plugins/registry.ts";

function withWarnings<T>(run: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  };
  try {
    return { result: run(), warnings };
  } finally {
    console.warn = original;
  }
}

const A = () => null;
const B = () => null;
const C = () => null;

beforeEach(() => {
  reset();
});

test("declared slots v1 contains sidebar.left and composer.status", () => {
  assert.deepEqual([...DECLARED_SLOTS], ["sidebar.left", "composer.status"]);
  assert.equal(isDeclaredSlot("sidebar.left"), true);
  assert.equal(isDeclaredSlot("composer.status"), true);
  assert.equal(isDeclaredSlot("sidebar.right"), false);
});

test("register adds a contribution with default order and stable snapshot", () => {
  const dispose = register("sidebar.left", { id: "b" }, B);
  const snapshot = getSnapshot("sidebar.left");
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].id, "b");
  assert.equal(snapshot[0].order, DEFAULT_SLOT_ORDER);
  assert.equal(snapshot[0].component, B);
  assert.equal(getSnapshot("sidebar.left"), snapshot);
  dispose();
  assert.deepEqual(getSnapshot("sidebar.left"), []);
});

test("contributions sort by ascending order then id", () => {
  register("sidebar.left", { id: "late" }, C);
  register("sidebar.left", { id: "z-early", order: 10 }, B);
  register("sidebar.left", { id: "a-early", order: 10 }, A);
  const ids = getSnapshot("sidebar.left").map((entry) => entry.id);
  assert.deepEqual(ids, ["a-early", "z-early", "late"]);
});

test("dispose removes only its contribution and is idempotent", () => {
  const disposeA = register("sidebar.left", { id: "a", order: 1 }, A);
  register("sidebar.left", { id: "b", order: 2 }, B);
  disposeA();
  disposeA();
  assert.deepEqual(
    getSnapshot("sidebar.left").map((entry) => entry.id),
    ["b"],
  );
});

test("undeclared slot registrations are ignored with a warning", () => {
  const { result: dispose, warnings } = withWarnings(() => register("sidebar.right", { id: "x" }, A));
  assert.equal(typeof dispose, "function");
  assert.equal(getSnapshot("sidebar.right"), EMPTY_SNAPSHOT);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /undeclared slot "sidebar\.right"/);
  // No-op disposer must not throw.
  dispose();
});

test("duplicate ids in the same slot are ignored with a warning", () => {
  register("sidebar.left", { id: "dup", order: 1 }, A);
  const { result: disposeDup, warnings } = withWarnings(() => register("sidebar.left", { id: "dup", order: 2 }, B));
  const snapshot = getSnapshot("sidebar.left");
  assert.equal(snapshot.length, 1);
  assert.equal(snapshot[0].component, A);
  assert.equal(snapshot[0].order, 1);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /duplicate slot registration "dup"/);
  disposeDup();
  // The original registration stays intact.
  assert.equal(getSnapshot("sidebar.left").length, 1);
});

test("empty id is ignored with a warning", () => {
  const { result: dispose, warnings } = withWarnings(() => register("sidebar.left", { id: "  " }, A));
  assert.equal(getSnapshot("sidebar.left").length, 0);
  assert.equal(warnings.length, 1);
  dispose();
});

test("snapshot changes reference on mutation and stays stable otherwise", () => {
  const empty = getSnapshot("sidebar.left");
  assert.equal(empty, EMPTY_SNAPSHOT);
  const dispose = register("sidebar.left", { id: "a" }, A);
  const first = getSnapshot("sidebar.left");
  assert.notEqual(first, empty);
  assert.equal(getSnapshot("sidebar.left"), first);
  dispose();
  assert.equal(getSnapshot("sidebar.left"), EMPTY_SNAPSHOT);
});

test("subscribe notifies on register/dispose and unsubscribes cleanly", () => {
  let calls = 0;
  const unsubscribe = subscribe(() => {
    calls += 1;
  });
  const dispose = register("sidebar.left", { id: "a" }, A);
  assert.equal(calls, 1);
  dispose();
  assert.equal(calls, 2);
  unsubscribe();
  register("sidebar.left", { id: "b" }, B);
  assert.equal(calls, 2);
});

test("reset clears contributions", () => {
  register("sidebar.left", { id: "a" }, A);
  register("sidebar.left", { id: "b" }, B);
  reset();
  assert.equal(getSnapshot("sidebar.left"), EMPTY_SNAPSHOT);
  // Slot is usable again after reset.
  register("sidebar.left", { id: "a" }, C);
  assert.equal(getSnapshot("sidebar.left").length, 1);
});
