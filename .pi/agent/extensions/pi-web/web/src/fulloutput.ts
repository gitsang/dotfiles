/**
 * On-demand FULL tool output loading (WEB_PROTOCOL.md "Entry text cap").
 *
 * The server caps one entry's text at 32 KiB and marks it
 * (`truncated: true`, `originalBytes`, `keptBytes`, `entryRef`); the UI only
 * fetches the untruncated entry when the user expands it. This module keeps the
 * fetched text in a small bounded LRU and de-duplicates repeated/concurrent
 * loads, so the same entry is requested at most once.
 *
 * No DOM / React imports so `node --test` can run this file directly.
 */

import { entriesToItems } from "./entries.ts";
import type { SessionEntryFull } from "./types.ts";

/** Full tool outputs kept per browser tab (each may be several MB). */
export const FULL_OUTPUT_CACHE_MAX_ENTRIES = 16;

export function fullOutputKey(sessionId: string, entryRef: string): string {
  return `${sessionId}\u0000${entryRef}`;
}

/** Bounded LRU of full tool-output text plus single-flight request de-duplication. */
export class FullOutputCache {
  private readonly entries = new Map<string, string>();
  private readonly pending = new Map<string, Promise<string>>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = FULL_OUTPUT_CACHE_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, Math.trunc(maxEntries));
  }

  get size(): number {
    return this.entries.size;
  }

  /** Cached text for `key`, or null (does not touch the LRU order). */
  get(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  set(key: string, text: string): void {
    if (!key) return;
    this.entries.delete(key);
    this.entries.set(key, text);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): void {
    this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
    this.pending.clear();
  }

  /**
   * Cached text when present, otherwise ONE shared `fetchText()` per key: a
   * concurrent or repeated call for the same entry reuses the in-flight promise
   * (or the cached result) instead of hitting the server again.
   */
  load(key: string, fetchText: () => Promise<string>): Promise<string> {
    const cached = this.entries.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    const pending = this.pending.get(key);
    if (pending) return pending;
    if (!key) return fetchText();
    let promise: Promise<string>;
    promise = fetchText()
      .then((text) => {
        this.set(key, text);
        return text;
      })
      .finally(() => {
        if (this.pending.get(key) === promise) this.pending.delete(key);
      });
    this.pending.set(key, promise);
    return promise;
  }
}

/** Shared cache used by the tool cards (one per browser tab). */
export const fullOutputCache = new FullOutputCache();

/**
 * Displayable result text of one FULL (untruncated) entry: the tool result text
 * for `toolResult` entries, the shell text for `bashExecution` entries. `null`
 * when the entry carries no renderable text.
 */
export function fullEntryResultText(entry: unknown): string | null {
  const items = entriesToItems([entry], 0);
  for (const item of items) {
    if (item.kind === "tool") return item.resultText ?? "";
    if (item.kind === "custom") return item.text;
  }
  return null;
}

export interface FullOutputRequest {
  sessionId: string;
  /** Opaque `entryRef` from the truncation marker. */
  entryRef: string;
  /** Fetches the untruncated entry (`api.getEntryFull`). */
  fetchEntry: (sessionId: string, entryRef: string) => Promise<SessionEntryFull>;
  cache?: FullOutputCache;
}

/**
 * Loads the full output text for a truncated entry: cache hit → no request,
 * in-flight → shared request, otherwise one fetch. Rejects with a readable
 * error when the entry has no text (the UI shows retry).
 */
export function loadFullToolOutput(request: FullOutputRequest): Promise<string> {
  const cache = request.cache ?? fullOutputCache;
  const key = fullOutputKey(request.sessionId, request.entryRef);
  return cache.load(key, async () => {
    const result = await request.fetchEntry(request.sessionId, request.entryRef);
    const text = fullEntryResultText(result?.entry);
    if (text === null) throw new Error("full output unavailable for this entry");
    return text;
  });
}
