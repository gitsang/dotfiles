/**
 * Last-selected session summary, cached in `sessionStorage` (per tab).
 *
 * Cold start on a phone (4G): the shell renders before the first
 * `GET /api/sessions` answers, and without a cached summary the header shows
 * "Untitled session" / no working directory until the list arrives. The cache
 * only carries display fields (`id`, `title`, `cwd`, `source`) and is used
 * ONLY until the first session list arrives (`sessionsLoaded` in App), so it
 * can never override or outlive live state.
 *
 * Pure module (no DOM / React imports) so `node --test` can run this file.
 */

import type { SessionSource, SessionSummary } from "./types.ts";
import type { StorageLike } from "./drafts.ts";

export const SUMMARY_CACHE_KEY = "pi-web.lastSummary";

/** Title / cwd length caps (sessionStorage is small; titles are one-liners anyway). */
export const SUMMARY_TITLE_MAX = 200;
export const SUMMARY_CWD_MAX = 1024;

export interface CachedSummary {
  id: string;
  title: string;
  cwd: string;
  source: SessionSource;
}

function clampText(value: unknown, max: number): string {
  return typeof value === "string" ? value.slice(0, max) : "";
}

function normalizeSource(value: unknown): SessionSource {
  return value === "starting" ? "starting" : "live";
}

/** Reduce a session summary to the cached display fields; `null` when it has no id. */
export function summarizeForCache(
  summary: Pick<SessionSummary, "id" | "title" | "cwd" | "source"> | null | undefined,
): CachedSummary | null {
  if (!summary || typeof summary.id !== "string" || summary.id.length === 0) return null;
  return {
    id: summary.id,
    title: clampText(summary.title, SUMMARY_TITLE_MAX),
    cwd: clampText(summary.cwd, SUMMARY_CWD_MAX),
    source: normalizeSource(summary.source),
  };
}

export function serializeSummaryCache(summary: Pick<SessionSummary, "id" | "title" | "cwd" | "source">): string {
  return JSON.stringify(summarizeForCache(summary) ?? null);
}

/** Parse a stored value; anything unusable (or id-less) reads as `null`. */
export function parseSummaryCache(raw: string | null | undefined): CachedSummary | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.id !== "string" || record.id.length === 0) return null;
  return {
    id: record.id,
    title: clampText(record.title, SUMMARY_TITLE_MAX),
    cwd: clampText(record.cwd, SUMMARY_CWD_MAX),
    source: normalizeSource(record.source),
  };
}

export function readSummaryCache(storage: StorageLike | null | undefined): CachedSummary | null {
  if (!storage) return null;
  try {
    return parseSummaryCache(storage.getItem(SUMMARY_CACHE_KEY));
  } catch {
    return null;
  }
}

/** Persist (or clear, with `null`) the cached summary; no write when it is unchanged. */
export function writeSummaryCache(
  storage: StorageLike | null | undefined,
  summary: Pick<SessionSummary, "id" | "title" | "cwd" | "source"> | null | undefined,
): void {
  if (!storage) return;
  const next = summarizeForCache(summary);
  try {
    if (!next) {
      if (storage.getItem(SUMMARY_CACHE_KEY) !== null) storage.removeItem(SUMMARY_CACHE_KEY);
      return;
    }
    const serialized = JSON.stringify(next);
    if (storage.getItem(SUMMARY_CACHE_KEY) === serialized) return;
    storage.setItem(SUMMARY_CACHE_KEY, serialized);
  } catch {
    // Quota / disabled storage: the header just falls back to the live list.
  }
}

/**
 * Placeholder `SessionSummary` for the cached display fields, used only before
 * the first `GET /api/sessions` answers. Everything that is not cached is
 * neutral (idle, no compaction, no model, no pid).
 */
export function cachedSummaryToSummary(cached: CachedSummary): SessionSummary {
  return {
    id: cached.id,
    sessionFile: null,
    cwd: cached.cwd,
    title: cached.title,
    project: "",
    createdAt: "",
    updatedAt: "",
    messageCount: 0,
    source: normalizeSource(cached.source),
    live: false,
    state: "idle",
    compaction: null,
    owner: "cli",
    model: null,
    thinkingLevel: null,
    contextUsage: null,
    error: null,
  };
}

/** Guarded `sessionStorage` accessor (`null` when storage is unavailable). */
export function summaryCacheStorage(): StorageLike | null {
  try {
    const candidate = (globalThis as { sessionStorage?: StorageLike }).sessionStorage;
    if (candidate && typeof candidate.getItem === "function") return candidate;
  } catch {
    // Private mode / disabled storage: the cache is simply skipped.
  }
  return null;
}
