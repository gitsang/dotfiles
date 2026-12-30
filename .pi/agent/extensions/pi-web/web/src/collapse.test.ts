import { test } from "node:test";
import assert from "node:assert/strict";

import {
  FOLD_STORAGE_KEY,
  FoldStore,
  MAX_FOLD_SESSIONS,
  MAX_FOLDS_PER_SESSION,
  customFoldKey,
  foldStore,
  setFoldStore,
  thinkingFoldKey,
  toolFoldKey,
  turnFoldKey,
} from "./collapse.ts";
import type { StorageLike } from "./drafts.ts";

class MemoryStorage implements StorageLike {
  readonly data = new Map<string, string>();
  failWrites = false;
  getItem(key: string): string | null {
    return this.data.has(key) ? this.data.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.set(key, value);
  }
  removeItem(key: string): void {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.data.delete(key);
  }
}

test("fold store: unset keys are undefined, set/toggle/clear round-trip", () => {
  const store = new FoldStore();
  assert.equal(store.get("s1", "turn:u1"), undefined);
  assert.equal(store.get(null, "turn:u1"), undefined);
  assert.equal(store.get("s1", ""), undefined);

  const version = store.version;
  store.set("s1", "turn:u1", false);
  assert.equal(store.get("s1", "turn:u1"), false);
  assert.notEqual(store.version, version, "a change bumps the version");
  assert.deepEqual(store.keys("s1"), ["turn:u1"]);

  // Re-setting the same value is a no-op (no version bump, no write).
  const afterSet = store.version;
  store.set("s1", "turn:u1", false);
  assert.equal(store.version, afterSet);

  // toggle uses the caller's default when the key is still unset.
  assert.equal(store.toggle("s1", "thinking:a:0", false), true);
  assert.equal(store.get("s1", "thinking:a:0"), true);
  assert.equal(store.toggle("s1", "thinking:a:0", false), false);
  assert.equal(store.get("s1", "thinking:a:0"), false);
  // ... and flips the stored value when one exists (fallback ignored).
  assert.equal(store.toggle("s1", "turn:u1", true), true);

  store.clear("s1");
  assert.equal(store.get("s1", "turn:u1"), undefined);
  assert.deepEqual(store.keys("s1"), []);
  store.clear("missing");
  store.clear(null);
});

test("fold store: per-session isolation", () => {
  const store = new FoldStore();
  store.set("session-a", turnFoldKey("turn:u1"), false);
  store.set("session-b", turnFoldKey("turn:u1"), true);
  assert.equal(store.get("session-a", "turn:turn:u1"), false);
  assert.equal(store.get("session-b", "turn:turn:u1"), true);
  assert.equal(store.get("session-c", "turn:turn:u1"), undefined);
  assert.deepEqual(store.sessionIds(), ["session-a", "session-b"]);
  store.clear("session-a");
  assert.equal(store.get("session-b", "turn:turn:u1"), true);
});

test("fold store: survives a reload (new instance rehydrates from storage)", () => {
  const storage = new MemoryStorage();
  const first = new FoldStore({ storage });
  first.set("s1", turnFoldKey("turn:u1"), false);
  first.set("s1", thinkingFoldKey("assistant:1:abc", 0), true);
  first.set("s2", customFoldKey("custom-entry:e7"), false);

  assert.deepEqual(JSON.parse(storage.getItem(FOLD_STORAGE_KEY)!), {
    s1: { "turn:turn:u1": false, "thinking:assistant:1:abc:0": true },
    s2: { "custom:custom-entry:e7": false },
  });

  const second = new FoldStore({ storage });
  assert.equal(second.get("s1", "turn:turn:u1"), false);
  assert.equal(second.get("s1", "thinking:assistant:1:abc:0"), true);
  assert.equal(second.get("s2", "custom:custom-entry:e7"), false);

  // Clearing everything removes the storage key again.
  second.clear("s1");
  second.clear("s2");
  assert.equal(storage.getItem(FOLD_STORAGE_KEY), null);
});

test("fold store: caps folds per session and sessions overall (oldest changed evicted)", () => {
  const store = new FoldStore({ maxFolds: 3, maxSessions: 2 });
  store.set("s1", "k1", true);
  store.set("s1", "k2", true);
  store.set("s1", "k3", true);
  store.set("s1", "k1", false); // k1 becomes the most recently changed
  store.set("s1", "k4", true); // evicts k2 (oldest changed)
  assert.deepEqual(store.keys("s1"), ["k3", "k1", "k4"]);

  store.set("s2", "k1", true);
  store.set("s3", "k1", true); // evicts s1 (oldest changed session)
  assert.deepEqual(store.sessionIds(), ["s2", "s3"]);
  assert.equal(store.get("s1", "k1"), undefined);

  // Defaults are bounded too.
  const defaults = new FoldStore();
  for (let index = 0; index < MAX_FOLDS_PER_SESSION + 5; index += 1) defaults.set("s", `k${index}`, true);
  assert.equal(defaults.keys("s").length, MAX_FOLDS_PER_SESSION);
  for (let index = 0; index < MAX_FOLD_SESSIONS + 3; index += 1) defaults.set(`s${index}`, "k", true);
  assert.equal(defaults.sessionIds().length, MAX_FOLD_SESSIONS);
});

test("fold store: invalid storage payloads are ignored, failed writes keep the in-memory state", () => {
  const storage = new MemoryStorage();
  storage.setItem(FOLD_STORAGE_KEY, "not json");
  assert.deepEqual(new FoldStore({ storage }).sessionIds(), []);

  storage.setItem(FOLD_STORAGE_KEY, JSON.stringify({ s1: { good: true, bad: "yes" }, s2: "nope", s3: { alsoGood: false } }));
  const store = new FoldStore({ storage });
  assert.equal(store.get("s1", "good"), true);
  assert.equal(store.get("s1", "bad"), undefined);
  assert.equal(store.get("s2", "good"), undefined);
  assert.equal(store.get("s3", "alsoGood"), false);

  const failing = new MemoryStorage();
  failing.failWrites = true;
  const memoryOnly = new FoldStore({ storage: failing });
  assert.doesNotThrow(() => memoryOnly.set("s1", "k", true));
  assert.equal(memoryOnly.get("s1", "k"), true);
});

test("fold store: subscribers are notified on changes only", () => {
  const store = new FoldStore();
  let calls = 0;
  const unsubscribe = store.subscribe(() => {
    calls += 1;
  });
  store.set("s1", "k", true);
  assert.equal(calls, 1);
  store.set("s1", "k", true); // unchanged: no notify
  assert.equal(calls, 1);
  store.toggle("s1", "k", true);
  assert.equal(calls, 2);
  store.clear("s1");
  assert.equal(calls, 3);
  store.clear("s1"); // already gone: no notify
  assert.equal(calls, 3);
  unsubscribe();
  store.set("s1", "k", false);
  assert.equal(calls, 3);

  // A throwing subscriber must not block the others.
  let second = 0;
  store.subscribe(() => {
    throw new Error("boom");
  });
  store.subscribe(() => {
    second += 1;
  });
  assert.doesNotThrow(() => store.set("s1", "other", true));
  assert.equal(second, 1);
});

test("fold store: shared instance + key builders", () => {
  setFoldStore(null);
  const shared = foldStore();
  assert.equal(foldStore(), shared, "singleton until replaced");
  shared.set("s1", "k", true);
  assert.equal(foldStore().get("s1", "k"), true);

  const replacement = new FoldStore();
  setFoldStore(replacement);
  assert.equal(foldStore(), replacement);
  assert.equal(foldStore().get("s1", "k"), undefined);
  setFoldStore(null);

  assert.equal(turnFoldKey("turn:user:1:abc"), "turn:turn:user:1:abc");
  assert.equal(thinkingFoldKey("assistant:1:abc", 2), "thinking:assistant:1:abc:2");
  assert.equal(customFoldKey("custom-entry:e7"), "custom:custom-entry:e7");
  assert.equal(toolFoldKey("tool:tc1"), "tool:tool:tc1");

  // The fold store shares the storage shape of the draft store's interface.
  const storage: StorageLike = new MemoryStorage();
  assert.doesNotThrow(() => new FoldStore({ storage }).set("s", "k", true));
});

test("fold store: legacy values keep their absolute open meaning and defaults are never persisted", () => {
  // A pre-existing record written when turns defaulted to expanded: `true` was
  // an explicit user expand, `false` an explicit collapse. Both stay correct
  // once the default flips, so no migration/version bump is needed.
  const storage = new MemoryStorage();
  storage.setItem(
    FOLD_STORAGE_KEY,
    JSON.stringify({
      s1: {
        "turn:turn:user:1:abc": true,
        "turn:turn:user:2:def": false,
        "custom:custom-entry:e7": true,
      },
    }),
  );
  const store = new FoldStore({ storage });
  assert.equal(store.get("s1", turnFoldKey("turn:user:1:abc")), true);
  assert.equal(store.get("s1", turnFoldKey("turn:user:2:def")), false);
  assert.equal(store.get("s1", customFoldKey("custom-entry:e7")), true);
  // Keys that were never clicked (thinking, tool) stay unset: the caller's
  // default applies and nothing is written until the user toggles.
  assert.equal(store.get("s1", toolFoldKey("tool:tc1")), undefined);
  assert.equal(store.get("s1", thinkingFoldKey("assistant:1:abc", 0)), undefined);
  assert.deepEqual(JSON.parse(storage.getItem(FOLD_STORAGE_KEY) ?? "{}"), {
    s1: {
      "turn:turn:user:1:abc": true,
      "turn:turn:user:2:def": false,
      "custom:custom-entry:e7": true,
    },
  });

  // Writing one tool fold only adds that key (four key kinds fit the raised cap).
  store.set("s1", toolFoldKey("tool:tc1"), true);
  const persisted = JSON.parse(storage.getItem(FOLD_STORAGE_KEY) ?? "{}");
  assert.deepEqual(persisted.s1["tool:tool:tc1"], true);
  assert.equal(Object.keys(persisted.s1).length, 4);
  assert.ok(MAX_FOLDS_PER_SESSION >= 400, "turn + thinking + custom + tool keys share the per-session budget");
});
