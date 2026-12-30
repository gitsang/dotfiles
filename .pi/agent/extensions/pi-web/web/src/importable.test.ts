import { test } from "node:test";
import assert from "node:assert/strict";

import {
  IMPORTABLE_DIALOG_LIMIT,
  INITIAL_IMPORT_FLOW,
  filterImportable,
  groupImportableByCwd,
  importFlowReducer,
  importableRowStatus,
  sortImportable,
} from "./importable.ts";
import type { ImportableSession } from "./types.ts";

function row(overrides: Partial<ImportableSession> & { id: string }): ImportableSession {
  return {
    sessionFile: `/sessions/${overrides.id}.jsonl`,
    cwd: "/repo",
    title: overrides.id,
    messageCount: 2,
    createdAt: "2024-12-03T14:00:00.000Z",
    updatedAt: "2024-12-03T14:01:00.000Z",
    size: 1024,
    live: false,
    ...overrides,
  };
}

test("IMPORTABLE_DIALOG_LIMIT is the server's cap (200)", () => {
  assert.equal(IMPORTABLE_DIALOG_LIMIT, 200);
});

test("filterImportable matches id/title/cwd/path/pid case-insensitively and keeps order", () => {
  const rows = [
    row({ id: "a1", title: "Refactor parser", cwd: "/repo/web" }),
    row({ id: "b2", title: "Deploy", cwd: "/srv/app", live: true, pid: 4242 }),
    row({ id: "c3", title: "Misc", cwd: "/repo", sessionFile: "/sessions/interesting.jsonl" }),
  ];
  assert.deepEqual(filterImportable(rows, "").map((r) => r.id), ["a1", "b2", "c3"]);
  assert.deepEqual(filterImportable(rows, "  REFACTOR ").map((r) => r.id), ["a1"]);
  assert.deepEqual(filterImportable(rows, "/srv").map((r) => r.id), ["b2"]);
  assert.deepEqual(filterImportable(rows, "4242").map((r) => r.id), ["b2"]);
  assert.deepEqual(filterImportable(rows, "interesting").map((r) => r.id), ["c3"]);
  assert.deepEqual(filterImportable(rows, "nomatch"), []);
  // returns a copy for an empty query (callers may mutate)
  const copy = filterImportable(rows, "");
  assert.notEqual(copy, rows);
});

test("sortImportable sorts newest first and breaks ties by id without mutating input", () => {
  const rows = [
    row({ id: "b", updatedAt: "2024-12-03T14:02:00.000Z" }),
    row({ id: "a", updatedAt: "2024-12-03T14:02:00.000Z" }),
    row({ id: "c", updatedAt: "2024-12-03T14:05:00.000Z" }),
    row({ id: "bad", updatedAt: "not-a-date" }),
  ];
  const before = rows.map((r) => r.id);
  assert.deepEqual(sortImportable(rows).map((r) => r.id), ["c", "a", "b", "bad"]);
  assert.deepEqual(rows.map((r) => r.id), before);
});

test("groupImportableByCwd groups by cwd with newest group first and basename labels", () => {
  const rows = [
    row({ id: "old-repo", cwd: "/work/repo", updatedAt: "2024-12-03T14:00:00.000Z" }),
    row({ id: "app", cwd: "/srv/app", updatedAt: "2024-12-03T14:05:00.000Z" }),
    row({ id: "new-repo", cwd: "/work/repo/", updatedAt: "2024-12-03T14:03:00.000Z" }),
  ];
  const groups = groupImportableByCwd(rows);
  // "/work/repo" and "/work/repo/" are distinct raw keys, ordered by newest row
  assert.equal(groups[0].cwd, "/srv/app");
  assert.equal(groups[0].project, "app");
  assert.deepEqual(groups[0].rows.map((r) => r.id), ["app"]);
  assert.equal(groups[1].project, "repo");

  const same = groupImportableByCwd([
    row({ id: "a", cwd: "/srv/app", updatedAt: "2024-12-03T14:00:00.000Z" }),
    row({ id: "b", cwd: "/srv/app", updatedAt: "2024-12-03T14:09:00.000Z" }),
  ]);
  assert.equal(same.length, 1);
  assert.deepEqual(same[0].rows.map((r) => r.id), ["b", "a"]);

  // empty cwd rows still group somewhere and keep a readable label
  const unknown = groupImportableByCwd([row({ id: "x", cwd: "" })]);
  assert.equal(unknown.length, 1);
  assert.equal(unknown[0].project, "(unknown directory)");
});

test("importableRowStatus: live opens directly, foreign is running (pid), idle can import/switch", () => {
  const live = importableRowStatus(row({ id: "l", live: true, pid: 123 }));
  assert.deepEqual(live, {
    kind: "live",
    label: "live (pid 123)",
    pid: 123,
    openable: true,
    importable: false,
    switchable: false,
  });
  assert.equal(importableRowStatus(row({ id: "l2", live: true })).label, "live");

  const foreign = importableRowStatus(row({ id: "f", foreign: { pid: 456 } }));
  assert.deepEqual(foreign, {
    kind: "foreign",
    label: "running (pid 456)",
    pid: 456,
    openable: false,
    importable: false,
    switchable: false,
  });

  const idle = importableRowStatus(row({ id: "i" }));
  assert.deepEqual(idle, {
    kind: "idle",
    label: "",
    pid: null,
    openable: false,
    importable: true,
    switchable: true,
  });
});

test("importFlowReducer: load/import/switch transitions and in-flight protection", () => {
  assert.deepEqual(INITIAL_IMPORT_FLOW, { phase: "loading", pendingId: null, error: null });

  // load success ends the loading phase
  let state = importFlowReducer(INITIAL_IMPORT_FLOW, { type: "load_success" });
  assert.deepEqual(state, { phase: "idle", pendingId: null, error: null });

  // load error surfaces the message and leaves the phase idle; a refresh keeps
  // it visible until the next successful load clears it
  state = importFlowReducer(INITIAL_IMPORT_FLOW, { type: "load_error", error: "boom" });
  assert.deepEqual(state, { phase: "idle", pendingId: null, error: "boom" });

  // load_start from idle enters loading and keeps the error until success
  state = importFlowReducer(state, { type: "load_start" });
  assert.deepEqual(state, { phase: "loading", pendingId: null, error: "boom" });

  // import_start → importing; a concurrent search reload never clobbers it
  state = importFlowReducer(state, { type: "load_success" });
  assert.deepEqual(state, { phase: "idle", pendingId: null, error: null });
  state = importFlowReducer(state, { type: "import_start", id: "sess-1" });
  assert.deepEqual(state, { phase: "importing", pendingId: "sess-1", error: null });
  assert.equal(importFlowReducer(state, { type: "load_start" }), state);
  assert.equal(importFlowReducer(state, { type: "load_success" }), state);
  assert.equal(importFlowReducer(state, { type: "load_error", error: "late" }), state);

  // action_error clears the pending row and keeps the error
  state = importFlowReducer(state, { type: "action_error", error: "already_live" });
  assert.deepEqual(state, { phase: "idle", pendingId: null, error: "already_live" });

  // switch_start → switching; action_success resets cleanly
  state = importFlowReducer(state, { type: "switch_start", id: "sess-2" });
  assert.deepEqual(state, { phase: "switching", pendingId: "sess-2", error: null });
  state = importFlowReducer(state, { type: "action_success" });
  assert.deepEqual(state, { phase: "idle", pendingId: null, error: null });

  // a load_success while idle is a no-op (keeps an error banner until reload starts)
  const errored = { phase: "idle" as const, pendingId: null, error: "keep me" };
  assert.equal(importFlowReducer(errored, { type: "load_success" }), errored);
});
