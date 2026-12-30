import test from "node:test";
import assert from "node:assert/strict";
import {
  SUMMARY_CACHE_KEY,
  SUMMARY_CWD_MAX,
  SUMMARY_TITLE_MAX,
  cachedSummaryToSummary,
  parseSummaryCache,
  readSummaryCache,
  serializeSummaryCache,
  summarizeForCache,
  writeSummaryCache,
} from "./summaryCache.ts";
import type { StorageLike } from "./drafts.ts";

function fakeStorage(initial: Record<string, string> = {}): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

test("summarizeForCache: keeps display fields only, rejects id-less summaries", () => {
  assert.deepEqual(
    summarizeForCache({ id: "s1", title: "Fix the build", cwd: "/home/me/proj", source: "live" }),
    { id: "s1", title: "Fix the build", cwd: "/home/me/proj", source: "live" },
  );
  assert.equal(summarizeForCache(null), null);
  assert.equal(summarizeForCache(undefined), null);
  assert.equal(summarizeForCache({ id: "", title: "x", cwd: "/", source: "live" }), null);
});

test("summarizeForCache: caps oversized fields and normalizes the source", () => {
  const cached = summarizeForCache({
    id: "s1",
    title: "t".repeat(SUMMARY_TITLE_MAX + 50),
    cwd: "/".repeat(SUMMARY_CWD_MAX + 50),
    source: "weird" as never,
  });
  assert.equal(cached?.title.length, SUMMARY_TITLE_MAX);
  assert.equal(cached?.cwd.length, SUMMARY_CWD_MAX);
  assert.equal(cached?.source, "live");
  assert.equal(summarizeForCache({ id: "s2", title: "", cwd: "", source: "starting" })?.source, "starting");
});

test("parseSummaryCache: round-trips and rejects junk", () => {
  const serialized = serializeSummaryCache({ id: "s1", title: "Hi", cwd: "/w", source: "live" });
  assert.deepEqual(parseSummaryCache(serialized), { id: "s1", title: "Hi", cwd: "/w", source: "live" });
  assert.equal(parseSummaryCache(null), null);
  assert.equal(parseSummaryCache(""), null);
  assert.equal(parseSummaryCache("   "), null);
  assert.equal(parseSummaryCache("not json"), null);
  assert.equal(parseSummaryCache("[]"), null);
  assert.equal(parseSummaryCache('{"title":"no id"}'), null);
  assert.equal(parseSummaryCache('{"id":"","title":"empty id"}'), null);
  // Missing/odd fields degrade to empty strings instead of throwing.
  assert.deepEqual(parseSummaryCache('{"id":"s9","title":42,"source":"starting"}'), {
    id: "s9",
    title: "",
    cwd: "",
    source: "starting",
  });
});

test("readSummaryCache/writeSummaryCache: persist, clear and skip unchanged writes", () => {
  const storage = fakeStorage();
  assert.equal(readSummaryCache(storage), null);
  writeSummaryCache(storage, { id: "s1", title: "Hi", cwd: "/w", source: "live" });
  assert.deepEqual(readSummaryCache(storage), { id: "s1", title: "Hi", cwd: "/w", source: "live" });
  assert.ok(storage.data.has(SUMMARY_CACHE_KEY));

  // Writing the same summary again is a no-op (no storage write).
  let writes = 0;
  const counting: StorageLike = {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => {
      writes += 1;
      storage.setItem(key, value);
    },
    removeItem: (key) => storage.removeItem(key),
  };
  writeSummaryCache(counting, { id: "s1", title: "Hi", cwd: "/w", source: "live" });
  assert.equal(writes, 0);

  // A changed title is written.
  writeSummaryCache(counting, { id: "s1", title: "Renamed", cwd: "/w", source: "live" });
  assert.equal(writes, 1);
  assert.equal(readSummaryCache(storage)?.title, "Renamed");

  // null clears the entry; clearing twice does not touch storage twice.
  writeSummaryCache(storage, null);
  assert.equal(readSummaryCache(storage), null);
  writeSummaryCache(storage, null);
  assert.equal(storage.data.has(SUMMARY_CACHE_KEY), false);
});

test("readSummaryCache/writeSummaryCache: unavailable or throwing storage is survivable", () => {
  assert.equal(readSummaryCache(null), null);
  writeSummaryCache(null, { id: "s1", title: "Hi", cwd: "/w", source: "live" });
  const broken: StorageLike = {
    getItem: () => {
      throw new Error("denied");
    },
    setItem: () => {
      throw new Error("quota");
    },
    removeItem: () => {
      throw new Error("denied");
    },
  };
  assert.equal(readSummaryCache(broken), null);
  assert.doesNotThrow(() => writeSummaryCache(broken, { id: "s1", title: "Hi", cwd: "/w", source: "live" }));
  assert.doesNotThrow(() => writeSummaryCache(broken, null));
});

test("cachedSummaryToSummary: neutral placeholder with the cached display fields", () => {
  const summary = cachedSummaryToSummary({ id: "s1", title: "Hi", cwd: "/w", source: "live" });
  assert.equal(summary.id, "s1");
  assert.equal(summary.title, "Hi");
  assert.equal(summary.cwd, "/w");
  assert.equal(summary.source, "live");
  assert.equal(summary.state, "idle");
  assert.equal(summary.live, false);
  assert.equal(summary.sessionFile, null);
  assert.equal(summary.compaction, null);
  assert.equal(summary.model, null);
  assert.equal(summary.thinkingLevel, null);
  assert.equal(summary.contextUsage, null);
  assert.equal(summary.messageCount, 0);
  assert.equal(summary.pid, undefined);
  assert.equal(cachedSummaryToSummary({ id: "s2", title: "", cwd: "", source: "starting" }).source, "starting");
});
