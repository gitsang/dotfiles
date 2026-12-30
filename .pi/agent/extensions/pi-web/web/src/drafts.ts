/**
 * Per-session composer drafts.
 *
 * Switching sessions (or reloading the page) must not lose what the user was
 * typing: drafts live in a small in-memory map mirrored to localStorage under
 * `pi-web.drafts` (a `{ [sessionId]: string }` JSON object). Only non-empty
 * drafts are stored; the map is capped (oldest-updated entries are evicted
 * first) so it can never grow without bound.
 *
 * Pure module (no DOM / React imports) so `node --test` can run this file.
 */

export const DRAFTS_STORAGE_KEY = "pi-web.drafts";

/** Max number of stored session drafts (least recently updated are dropped). */
export const MAX_DRAFTS = 50;
/** Max characters kept per draft (longer text is truncated — localStorage is small). */
export const MAX_DRAFT_LENGTH = 100_000;

/** Minimal Storage surface (localStorage satisfies it; tests pass a fake). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class DraftStore {
  private readonly storage: StorageLike | null;
  private readonly entries = new Map<string, string>();
  private readonly max: number;

  constructor(options: { storage?: StorageLike | null; max?: number } = {}) {
    this.storage = options.storage ?? null;
    this.max = options.max && options.max > 0 ? options.max : MAX_DRAFTS;
    this.load();
  }

  private load(): void {
    if (!this.storage) return;
    let raw: string | null;
    try {
      raw = this.storage.getItem(DRAFTS_STORAGE_KEY);
    } catch {
      return;
    }
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    for (const [sessionId, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof sessionId !== "string" || !sessionId) continue;
      if (typeof value !== "string" || value.length === 0) continue;
      this.entries.set(sessionId, value.slice(0, MAX_DRAFT_LENGTH));
    }
  }

  private persist(): void {
    if (!this.storage) return;
    const record: Record<string, string> = {};
    for (const [sessionId, text] of this.entries) record[sessionId] = text;
    try {
      if (this.entries.size === 0) this.storage.removeItem(DRAFTS_STORAGE_KEY);
      else this.storage.setItem(DRAFTS_STORAGE_KEY, JSON.stringify(record));
    } catch {
      // Quota / disabled storage: the in-memory map still works for this tab.
    }
  }

  /** Saved draft for a session ("" when none). */
  get(sessionId: string | null | undefined): string {
    if (!sessionId) return "";
    return this.entries.get(sessionId) ?? "";
  }

  /** Remember a draft. Empty text clears it; the session becomes most recent. */
  set(sessionId: string | null | undefined, text: string): void {
    if (!sessionId) return;
    const value = typeof text === "string" ? text.slice(0, MAX_DRAFT_LENGTH) : "";
    if (value.length === 0) {
      this.remove(sessionId);
      return;
    }
    // Re-insert so Map order tracks recency (oldest first for eviction).
    this.entries.delete(sessionId);
    this.entries.set(sessionId, value);
    while (this.entries.size > this.max) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.persist();
  }

  /** Drop a session's draft (sent, or the session disappeared). */
  remove(sessionId: string | null | undefined): void {
    if (!sessionId) return;
    if (!this.entries.delete(sessionId)) return;
    this.persist();
  }

  /** Number of stored drafts. */
  get size(): number {
    return this.entries.size;
  }

  /** Stored session ids, oldest-updated first. */
  ids(): string[] {
    return [...this.entries.keys()];
  }
}

/** Where a resolved send is still allowed to write. */
export interface SendCompletion {
  /** Clear the visible composer text/images. */
  clearInput: boolean;
  /** Session whose stored draft is dropped after a successful send. */
  clearDraftFor: string | null;
}

/**
 * A send can take seconds (history sessions spawn/wake pi first), and the user
 * may switch sessions in the meantime. Only a send that succeeded *and* whose
 * session is still selected may clear the visible input and that session's
 * draft; once the user switched away, the current input box and every other
 * session's draft stay untouched.
 */
export function sendCompletion(
  startedSessionId: string | null,
  currentSessionId: string | null,
  ok: boolean,
): SendCompletion {
  if (!ok || startedSessionId !== currentSessionId) return { clearInput: false, clearDraftFor: null };
  return { clearInput: true, clearDraftFor: currentSessionId };
}

function defaultStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (candidate && typeof candidate.getItem === "function") return candidate;
  } catch {
    // Storage access can throw in private modes; the store still works in memory.
  }
  return null;
}

let shared: DraftStore | null = null;

/** Shared store for the app (lazily bound to `localStorage` when available). */
export function draftStore(): DraftStore {
  if (!shared) shared = new DraftStore({ storage: defaultStorage() });
  return shared;
}

/** Tests: replace/reset the shared store. */
export function setDraftStore(store: DraftStore | null): void {
  shared = store;
}
