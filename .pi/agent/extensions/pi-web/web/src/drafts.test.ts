import { test } from "node:test";
import assert from "node:assert/strict";

import {
  DRAFTS_STORAGE_KEY,
  DraftStore,
  MAX_DRAFT_LENGTH,
  MAX_DRAFTS,
  draftStore,
  sendCompletion,
  setDraftStore,
  type StorageLike,
} from "./drafts.ts";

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

test("draft store: set / get / remove, empty text clears the entry", () => {
  const storage = new MemoryStorage();
  const store = new DraftStore({ storage });
  assert.equal(store.get("s1"), "");
  assert.equal(store.get(null), "");

  store.set("s1", "hello world");
  assert.equal(store.get("s1"), "hello world");
  assert.equal(store.size, 1);
  assert.equal(storage.getItem(DRAFTS_STORAGE_KEY), JSON.stringify({ s1: "hello world" }));

  // Empty / whitespace-only clearing: empty string removes, whitespace is kept.
  store.set("s1", "");
  assert.equal(store.get("s1"), "");
  assert.equal(store.size, 0);
  assert.equal(storage.getItem(DRAFTS_STORAGE_KEY), null, "storage key removed when no drafts");

  store.set("s2", "two");
  store.set("s1", "   ");
  assert.equal(store.get("s1"), "   ");
  assert.equal(store.get("s2"), "two");
  store.remove("s2");
  assert.equal(store.get("s2"), "");
  assert.equal(store.size, 1);
  store.remove("missing");
  assert.equal(store.size, 1);
  store.set(null, "ignored");
  store.set(undefined, "ignored");
  assert.equal(store.size, 1);
});

test("draft store: per-session isolation (A's draft never shows up for B)", () => {
  const storage = new MemoryStorage();
  const store = new DraftStore({ storage });
  store.set("session-a", "draft A");
  store.set("session-b", "draft B");
  assert.equal(store.get("session-a"), "draft A");
  assert.equal(store.get("session-b"), "draft B");
  assert.equal(store.get("session-c"), "");
  store.remove("session-a");
  assert.equal(store.get("session-a"), "");
  assert.equal(store.get("session-b"), "draft B");
});

test("draft store: survives a reload (new instance rehydrates from storage)", () => {
  const storage = new MemoryStorage();
  const first = new DraftStore({ storage });
  first.set("s1", "line one\nline two");
  first.set("s2", "日本語の下書き 🚀");

  const second = new DraftStore({ storage });
  assert.equal(second.get("s1"), "line one\nline two");
  assert.equal(second.get("s2"), "日本語の下書き 🚀");
  assert.deepEqual(second.ids().sort(), ["s1", "s2"]);
});

test("draft store: capacity cap evicts the least recently updated drafts", () => {
  const storage = new MemoryStorage();
  const store = new DraftStore({ storage, max: 3 });
  store.set("a", "1");
  store.set("b", "2");
  store.set("c", "3");
  assert.deepEqual(store.ids(), ["a", "b", "c"]);
  // Touching "a" makes "b" the oldest.
  store.set("a", "1!");
  store.set("d", "4");
  assert.deepEqual(store.ids(), ["c", "a", "d"]);
  assert.equal(store.get("b"), "");
  assert.equal(store.get("a"), "1!");
  // Persisted state matches the in-memory map.
  assert.deepEqual(JSON.parse(storage.getItem(DRAFTS_STORAGE_KEY)!), { c: "3", a: "1!", d: "4" });
});

test("draft store: default cap and per-draft length cap", () => {
  const storage = new MemoryStorage();
  const store = new DraftStore({ storage });
  for (let i = 0; i < MAX_DRAFTS + 5; i++) store.set(`s${i}`, `draft ${i}`);
  assert.equal(store.size, MAX_DRAFTS);
  assert.equal(store.get("s0"), "");
  assert.equal(store.get(`s${MAX_DRAFTS + 4}`), `draft ${MAX_DRAFTS + 4}`);

  const long = "x".repeat(MAX_DRAFT_LENGTH + 1000);
  store.set("long", long);
  assert.equal(store.get("long").length, MAX_DRAFT_LENGTH);
});

test("draft store: tolerates storage failures and corrupt persisted data", () => {
  const storage = new MemoryStorage();
  storage.data.set(DRAFTS_STORAGE_KEY, "{not json");
  const store = new DraftStore({ storage });
  assert.equal(store.size, 0);
  storage.data.set(DRAFTS_STORAGE_KEY, JSON.stringify({ good: "draft", bad: 5, empty: "", alsoBad: null }));
  const rehydrated = new DraftStore({ storage });
  assert.deepEqual(rehydrated.ids(), ["good"]);
  assert.equal(rehydrated.get("good"), "draft");

  // Write failures keep the in-memory draft (quota / private mode).
  const failing = new MemoryStorage();
  failing.failWrites = true;
  const fallback = new DraftStore({ storage: failing });
  fallback.set("s1", "kept in memory");
  assert.equal(fallback.get("s1"), "kept in memory");
  fallback.remove("s1");
  assert.equal(fallback.get("s1"), "");

  // No storage at all still works in memory (no crash).
  const memoryOnly = new DraftStore({});
  memoryOnly.set("s1", "m");
  assert.equal(memoryOnly.get("s1"), "m");
});

test("shared draftStore() is a singleton and can be reset for tests", () => {
  const before = draftStore();
  assert.equal(draftStore(), before);
  const custom = new DraftStore({ storage: new MemoryStorage() });
  setDraftStore(custom);
  assert.equal(draftStore(), custom);
  setDraftStore(null);
  assert.notEqual(draftStore(), custom);
});

test("sendCompletion: a send that resolves after a session switch clears nothing", () => {
  // Success while the same session is still selected: clear input + its draft.
  assert.deepEqual(sendCompletion("s1", "s1", true), { clearInput: true, clearDraftFor: "s1" });
  // The user switched to s2 while s1's send was in flight: the s2 input box and
  // every session's draft (including s1's) are left untouched.
  assert.deepEqual(sendCompletion("s1", "s2", true), { clearInput: false, clearDraftFor: null });
  // Switched away and back: the send's session is selected again -> clear it.
  assert.deepEqual(sendCompletion("s1", "s1", true), { clearInput: true, clearDraftFor: "s1" });
  // A failed send never clears the input or the draft (rollback keeps them).
  assert.deepEqual(sendCompletion("s1", "s1", false), { clearInput: false, clearDraftFor: null });
  assert.deepEqual(sendCompletion("s1", "s2", false), { clearInput: false, clearDraftFor: null });
  // No session at all (composer without a selected session) clears the input
  // but has no draft to drop.
  assert.deepEqual(sendCompletion(null, null, true), { clearInput: true, clearDraftFor: null });
  assert.deepEqual(sendCompletion(null, "s2", true), { clearInput: false, clearDraftFor: null });
});
