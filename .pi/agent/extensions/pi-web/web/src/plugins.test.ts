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
  selectContributions,
  subscribe,
} from "./plugins/registry.ts";
import { resolveAgentSession, sessionNotFoundMessage } from "./plugins/session.ts";
import type { SessionSummary } from "./types.ts";

function summary(id: string, pid?: number): SessionSummary {
  return {
    id,
    sessionFile: null,
    cwd: "/tmp",
    title: id,
    project: "tmp",
    createdAt: "2024-01-01T00:00:00.000Z",
    updatedAt: "2024-01-01T00:00:00.000Z",
    messageCount: 1,
    source: "live",
    live: true,
    state: "idle",
    owner: null,
    model: null,
    thinkingLevel: null,
    contextUsage: null,
    ...(pid === undefined ? {} : { pid }),
  };
}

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

test("declared slots: sidebar.actions, sidebar.left, sidebar.right, composer.status", () => {
  assert.deepEqual([...DECLARED_SLOTS], ["sidebar.actions", "sidebar.left", "sidebar.right", "composer.status"]);
  for (const slot of ["sidebar.actions", "sidebar.left", "sidebar.right", "composer.status"]) {
    assert.equal(isDeclaredSlot(slot), true, slot);
  }
  assert.equal(isDeclaredSlot("unknown.slot"), false);
  assert.equal(isDeclaredSlot("statusbar"), false);
});

test("contributions can register into the new sidebar.actions and sidebar.right slots", () => {
  register("sidebar.actions", { id: "a", order: 10 }, A);
  register("sidebar.right", { id: "panel", order: 10, title: "  Kanban  " }, B);
  assert.deepEqual(
    getSnapshot("sidebar.actions").map((entry) => entry.id),
    ["a"],
  );
  const panel = getSnapshot("sidebar.right");
  assert.equal(panel.length, 1);
  assert.equal(panel[0].id, "panel");
  // `title` is trimmed and only kept when non-empty; it is the dock header text.
  assert.equal(panel[0].title, "Kanban");
  register("sidebar.right", { id: "untitled", title: "   " }, C);
  assert.equal(getSnapshot("sidebar.right").find((entry) => entry.id === "untitled")?.title, undefined);
});

test("selectContributions: no `only` keeps every contribution, `only` picks one id", () => {
  const disposeA = register("sidebar.right", { id: "board", order: 10 }, A);
  register("sidebar.right", { id: "other", order: 20 }, B);
  const snapshot = getSnapshot("sidebar.right");
  // Unfiltered (composer.status, sidebar.left, ...) is reference-identical.
  assert.equal(selectContributions(snapshot), snapshot);
  assert.deepEqual(
    selectContributions(snapshot, "other").map((entry) => entry.id),
    ["other"],
  );
  assert.equal(selectContributions(snapshot, "board")[0].component, A);
  // An id that is not registered renders nothing (the dock panel stays closed).
  assert.deepEqual(selectContributions(snapshot, "missing"), []);
  disposeA();
  assert.deepEqual(selectContributions(getSnapshot("sidebar.right"), "board"), []);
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
  const { result: dispose, warnings } = withWarnings(() => register("unknown.slot", { id: "x" }, A));
  assert.equal(typeof dispose, "function");
  assert.equal(getSnapshot("unknown.slot"), EMPTY_SNAPSHOT);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /undeclared slot "unknown\.slot"/);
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
  register("sidebar.left", { id: "b" }, C);
  assert.equal(getSnapshot("sidebar.left").length, 1);
});

test("resolveAgentSession returns a cached hit without refreshing", async () => {
  let refreshes = 0;
  const sessions = [summary("sess-1", 4242)];
  const byId = await resolveAgentSession(sessions, "sess-1", async () => {
    refreshes += 1;
    return sessions;
  });
  assert.equal(byId?.id, "sess-1");
  // pid lookups hit the same cached list (session.id / String(pid)).
  const byPid = await resolveAgentSession(sessions, "4242", async () => {
    refreshes += 1;
    return sessions;
  });
  assert.equal(byPid?.id, "sess-1");
  assert.equal(refreshes, 0);
});

test("resolveAgentSession refreshes and retries on a miss", async () => {
  let refreshes = 0;
  const stale = [summary("old")];
  const fresh = [summary("old"), summary("sess-2", 99)];
  const hit = await resolveAgentSession(stale, "sess-2", async () => {
    refreshes += 1;
    return fresh;
  });
  assert.equal(hit?.id, "sess-2");
  assert.equal(refreshes, 1);
  // The pid form resolves through the refreshed list too.
  const byPid = await resolveAgentSession(stale, "99", async () => fresh);
  assert.equal(byPid?.id, "sess-2");
});

test("resolveAgentSession returns null when still missing after a refresh", async () => {
  const stale = [summary("old")];
  let refreshes = 0;
  const missing = await resolveAgentSession(stale, "sess-3", async () => {
    refreshes += 1;
    return [summary("old"), summary("other")];
  });
  assert.equal(missing, null);
  assert.equal(refreshes, 1);
  // Without a refresh callback the miss is reported straight away.
  assert.equal(await resolveAgentSession(stale, "sess-3"), null);
  // A failed refresh (null list or thrown error) degrades to null, not a throw.
  assert.equal(await resolveAgentSession(stale, "sess-3", async () => null), null);
  assert.equal(
    await resolveAgentSession(stale, "sess-3", async () => {
      throw new Error("network_error");
    }),
    null,
  );
});

test("sessionNotFoundMessage names the agent and stays actionable", () => {
  const message = sessionNotFoundMessage("sess-9");
  assert.match(message, /sess-9/);
  assert.match(message, /pi-web/);
  assert.match(message, /no messages yet/i);
});
