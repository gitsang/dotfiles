import { test } from "node:test";
import assert from "node:assert/strict";

import { CONVERSATION_CACHE_MAX_ENTRIES, ConversationCache, conversationCache } from "./cache.ts";
import { conversationFromSnapshot } from "./stream.ts";
import type { ConversationState, SessionSnapshot } from "./types.ts";

function stateFor(sessionId: string, seq = 1): ConversationState {
  const snapshot: SessionSnapshot = {
    id: sessionId,
    source: "daemon",
    state: "idle",
    model: null,
    thinkingLevel: null,
    contextUsage: null,
    title: sessionId,
    cwd: "/repo",
    sessionFile: null,
    live: true,
    owner: "daemon",
    seq,
    entries: [],
    streaming: null,
    models: [],
  };
  return conversationFromSnapshot(snapshot);
}

test("ConversationCache keeps the most recent sessions and refreshes recency on get", () => {
  const cache = new ConversationCache(3);
  const a = stateFor("a");
  const b = stateFor("b");
  const c = stateFor("c");
  cache.set("a", a);
  cache.set("b", b);
  cache.set("c", c);
  assert.equal(cache.size, 3);

  // touching "a" makes "b" the least recently used entry
  assert.equal(cache.get("a"), a);
  cache.set("d", stateFor("d"));
  assert.equal(cache.size, 3);
  assert.equal(cache.get("b"), null);
  assert.equal(cache.get("a"), a);
  assert.equal(cache.get("c"), c);

  // re-setting an existing id replaces the state without growing the cache
  const a2 = stateFor("a", 7);
  cache.set("a", a2);
  assert.equal(cache.size, 3);
  assert.equal(cache.get("a"), a2);

  // deleting and clearing
  cache.delete("a");
  assert.equal(cache.get("a"), null);
  cache.clear();
  assert.equal(cache.size, 0);
});

test("ConversationCache ignores empty ids and defaults to the shared size bound", () => {
  const cache = new ConversationCache();
  cache.set("", stateFor("ignored"));
  assert.equal(cache.size, 0);
  assert.equal(cache.get(null), null);
  assert.equal(cache.get(undefined), null);
  for (let index = 0; index < CONVERSATION_CACHE_MAX_ENTRIES + 3; index += 1) {
    cache.set(`s${index}`, stateFor(`s${index}`));
  }
  assert.equal(cache.size, CONVERSATION_CACHE_MAX_ENTRIES);
  assert.equal(cache.get("s0"), null);
  assert.ok(cache.get(`s${CONVERSATION_CACHE_MAX_ENTRIES + 2}`));

  // the shared instance starts empty and can be cleared (logout)
  conversationCache.set("x", stateFor("x"));
  assert.ok(conversationCache.get("x"));
  conversationCache.clear();
  assert.equal(conversationCache.size, 0);
});
