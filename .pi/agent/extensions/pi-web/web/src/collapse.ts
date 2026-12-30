/**
 * Fold / collapse state for the chat transcript (a turn's process group,
 * thinking blocks, custom/telecom bodies), remembered per session + fold key.
 *
 * Kept entirely in the render layer: `ConversationState` / `reconcileSnapshot`
 * never see fold state, so a live snapshot/reconcile cannot reset it and a fold
 * click cannot invalidate item identity or the scroll logic. Stored as
 * `{ [sessionId]: { [key]: boolean } }` under `pi-web.folds` (in-memory when
 * storage is unavailable) and capped like the draft store so it cannot grow
 * without bound.
 *
 * A stored value is always "open" semantics: `true` = expanded, `false` =
 * collapsed. When a key is unset each call site picks its own default, and a
 * default is never persisted — only an explicit user click writes to storage.
 * That also means changing a default never needs a migration: every stored
 * value already is the user's own choice (a legacy `true` = "the user opened
 * this once" stays open, a legacy `false` = "the user closed this" matches the
 * new collapsed default). Key prefixes are stable for the same reason
 * (`turn:turn:<userItemId>` keeps its doubled prefix).
 *
 * Pure module (no DOM / React imports) so `node --test` can run this file.
 */

import type { StorageLike } from "./drafts.ts";

export const FOLD_STORAGE_KEY = "pi-web.folds";
/** Max sessions remembered (least recently changed are evicted first). */
export const MAX_FOLD_SESSIONS = 12;
/** Max fold keys remembered per session (least recently changed are evicted first). */
export const MAX_FOLDS_PER_SESSION = 400;

/** Fold key of a whole turn's process group. */
export function turnFoldKey(turnKey: string): string {
  return `turn:${turnKey}`;
}

/** Fold key of one thinking block (index within its assistant item). */
export function thinkingFoldKey(itemId: string, index: number): string {
  return `thinking:${itemId}:${index}`;
}

/** Fold key of a custom / shell message body. */
export function customFoldKey(itemId: string): string {
  return `custom:${itemId}`;
}

/** Fold key of one tool card (its args + output body). */
export function toolFoldKey(itemId: string): string {
  return `tool:${itemId}`;
}

export class FoldStore {
  private readonly storage: StorageLike | null;
  private readonly sessions = new Map<string, Map<string, boolean>>();
  private readonly listeners = new Set<() => void>();
  private readonly maxSessions: number;
  private readonly maxFolds: number;
  private revision = 0;

  constructor(options: { storage?: StorageLike | null; maxSessions?: number; maxFolds?: number } = {}) {
    this.storage = options.storage ?? null;
    this.maxSessions = options.maxSessions && options.maxSessions > 0 ? Math.floor(options.maxSessions) : MAX_FOLD_SESSIONS;
    this.maxFolds = options.maxFolds && options.maxFolds > 0 ? Math.floor(options.maxFolds) : MAX_FOLDS_PER_SESSION;
    this.load();
  }

  /** Monotonic counter bumped on every change (snapshot for `useSyncExternalStore`). */
  get version(): number {
    return this.revision;
  }

  /** Stored value (`true` = open, `false` = collapsed), or undefined when unset. */
  get(sessionId: string | null | undefined, key: string): boolean | undefined {
    if (!sessionId || !key) return undefined;
    return this.sessions.get(sessionId)?.get(key);
  }

  /** Store one fold value. Unchanged values are a no-op (no persist, no notify). */
  set(sessionId: string | null | undefined, key: string, open: boolean): void {
    if (!sessionId || !key) return;
    let folds = this.sessions.get(sessionId);
    if (folds && folds.get(key) === open) return;
    // Re-insert both levels so Map order tracks recency (oldest first for eviction).
    if (folds) this.sessions.delete(sessionId);
    if (!folds) folds = new Map<string, boolean>();
    folds.delete(key);
    folds.set(key, open);
    this.sessions.set(sessionId, folds);
    while (folds.size > this.maxFolds) {
      const oldest = folds.keys().next().value;
      if (oldest === undefined) break;
      folds.delete(oldest);
    }
    while (this.sessions.size > this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
    this.revision += 1;
    this.persist();
    this.notify();
  }

  /** Flip a fold value; `fallback` is the default used when the key is unset. */
  toggle(sessionId: string | null | undefined, key: string, fallback: boolean): boolean {
    const next = !(this.get(sessionId, key) ?? fallback);
    this.set(sessionId, key, next);
    return next;
  }

  /** Drop every fold value of a session (the session disappeared). */
  clear(sessionId: string | null | undefined): void {
    if (!sessionId) return;
    if (!this.sessions.delete(sessionId)) return;
    this.revision += 1;
    this.persist();
    this.notify();
  }

  /** Stored fold keys of a session, oldest-changed first (tests / diagnostics). */
  keys(sessionId: string | null | undefined): string[] {
    if (!sessionId) return [];
    const folds = this.sessions.get(sessionId);
    return folds ? [...folds.keys()] : [];
  }

  /** Session ids currently held, oldest-changed first. */
  sessionIds(): string[] {
    return [...this.sessions.keys()];
  }

  /** Subscribe to changes; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void {
    if (typeof listener !== "function") return () => {};
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // A broken subscriber must not stop the rest.
      }
    }
  }

  private load(): void {
    if (!this.storage) return;
    let raw: string | null;
    try {
      raw = this.storage.getItem(FOLD_STORAGE_KEY);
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
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const folds = new Map<string, boolean>();
      for (const [key, fold] of Object.entries(value as Record<string, unknown>)) {
        if (typeof key !== "string" || !key || typeof fold !== "boolean") continue;
        folds.set(key, fold);
      }
      if (folds.size > 0) this.sessions.set(sessionId, folds);
    }
  }

  private persist(): void {
    if (!this.storage) return;
    const record: Record<string, Record<string, boolean>> = {};
    for (const [sessionId, folds] of this.sessions) {
      const entry: Record<string, boolean> = {};
      for (const [key, open] of folds) entry[key] = open;
      record[sessionId] = entry;
    }
    try {
      if (this.sessions.size === 0) this.storage.removeItem(FOLD_STORAGE_KEY);
      else this.storage.setItem(FOLD_STORAGE_KEY, JSON.stringify(record));
    } catch {
      // Quota / disabled storage: the in-memory map still works for this tab.
    }
  }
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

let shared: FoldStore | null = null;

/** Shared store for the app (lazily bound to `localStorage` when available). */
export function foldStore(): FoldStore {
  if (!shared) shared = new FoldStore({ storage: defaultStorage() });
  return shared;
}

/** Tests: replace/reset the shared store. */
export function setFoldStore(store: FoldStore | null): void {
  shared = store;
}
