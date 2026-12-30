/**
 * Module-level LRU cache of `ConversationState` keyed by session id: switching
 * back to a session renders its cached conversation immediately (and the SSE
 * stream then resumes from the cached `seq`) instead of showing a blank pane
 * and re-downloading the whole history.
 *
 * No DOM / React imports so `node --test` can run this file directly.
 */

import type { ConversationState } from "./types.ts";

/** Sessions kept in memory per browser tab. */
export const CONVERSATION_CACHE_MAX_ENTRIES = 6;

export class ConversationCache {
  private readonly entries = new Map<string, ConversationState>();
  private readonly maxEntries: number;

  constructor(maxEntries: number = CONVERSATION_CACHE_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, Math.trunc(maxEntries));
  }

  get size(): number {
    return this.entries.size;
  }

  /** Cached conversation for `id` (refreshes its recency); null when absent. */
  get(id: string | null | undefined): ConversationState | null {
    if (!id) return null;
    const found = this.entries.get(id);
    if (!found) return null;
    this.entries.delete(id);
    this.entries.set(id, found);
    return found;
  }

  /** Stores the latest state for `id`, evicting the least recently used entry. */
  set(id: string, state: ConversationState): void {
    if (!id) return;
    this.entries.delete(id);
    this.entries.set(id, state);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(id: string | null | undefined): void {
    if (!id) return;
    this.entries.delete(id);
  }

  clear(): void {
    this.entries.clear();
  }
}

/** Shared cache used by App (one per browser tab). */
export const conversationCache = new ConversationCache();
