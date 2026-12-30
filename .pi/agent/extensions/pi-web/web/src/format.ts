/**
 * Pure formatting helpers shared by the UI and the pure reducers.
 * No DOM / React imports so `node --test` can run this file directly.
 */

import type { ContextUsage, ModelRef, SessionSource } from "./types.ts";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * ANSI escape sequences emitted by TUI components: OSC (`ESC ] ... BEL|ST`),
 * CSI (`ESC [ ... final`, plus the 8-bit `0x9b` form) and two-byte escapes
 * (`ESC` intermediates + final). Plain text, tabs and newlines are untouched.
 */
const ANSI_ESCAPE_PATTERN =
  /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b[ -/]*[@-~]/g;

/** Strip ANSI escape sequences from TUI-rendered text (surfaces: header/widgets/footer). */
export function stripAnsi(text: string): string {
  if (!text) return "";
  return text.replace(ANSI_ESCAPE_PATTERN, "");
}

/** FNV-1a 32-bit hash rendered as fixed-width hex. Deterministic, non-crypto. */
export function hashString(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function trimZero(value: string): string {
  return value.replace(/\.0+$/, "");
}

/** 950 -> "950", 1234 -> "1.2k", 250000 -> "250k", 1500000 -> "1.5M". */
export function formatTokens(tokens: number | null | undefined): string {
  if (typeof tokens !== "number" || !Number.isFinite(tokens)) return "–";
  const sign = tokens < 0 ? "-" : "";
  const abs = Math.abs(tokens);
  if (abs < 1000) return `${sign}${Math.round(abs)}`;
  if (abs < 1_000_000) return `${sign}${trimZero((abs / 1000).toFixed(1))}k`;
  return `${sign}${trimZero((abs / 1_000_000).toFixed(1))}M`;
}

/** 950 -> "950 B", 1536 -> "1.5 KB", 1782579 -> "1.7 MB", 3221225472 -> "3 GB". */
export function formatBytes(bytes: number | null | undefined): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) return "–";
  const sign = bytes < 0 ? "-" : "";
  const abs = Math.abs(bytes);
  if (abs < 1024) return `${sign}${Math.round(abs)} B`;
  if (abs < 1024 * 1024) return `${sign}${trimZero((abs / 1024).toFixed(1))} KB`;
  if (abs < 1024 * 1024 * 1024) return `${sign}${trimZero((abs / (1024 * 1024)).toFixed(1))} MB`;
  return `${sign}${trimZero((abs / (1024 * 1024 * 1024)).toFixed(1))} GB`;
}

/** Context usage chip: "12.3k/200k (6%)" or "?/200k (12%)" when tokens are unknown. */
export function formatContextUsage(usage: ContextUsage | null | undefined): string {
  if (!usage) return "–";
  const windowLabel = formatTokens(usage.window);
  const tokensLabel = usage.tokens === null || usage.tokens === undefined ? "?" : formatTokens(usage.tokens);
  let percent = usage.percent;
  if ((percent === null || percent === undefined) && typeof usage.tokens === "number" && usage.window > 0) {
    percent = (usage.tokens / usage.window) * 100;
  }
  if (percent === null || percent === undefined || !Number.isFinite(percent)) return `${tokensLabel}/${windowLabel}`;
  const rounded = percent >= 10 ? Math.round(percent) : Math.round(percent * 10) / 10;
  return `${tokensLabel}/${windowLabel} (${rounded}%)`;
}

/** "$0.00", "$0.0042", "$0.012", "$1.23". */
export function formatCost(usd: number | null | undefined): string {
  if (typeof usd !== "number" || !Number.isFinite(usd)) return "–";
  const abs = Math.abs(usd);
  const sign = usd < 0 ? "-" : "";
  if (abs === 0) return "$0.00";
  if (abs < 0.01) return `${sign}$${abs.toFixed(4)}`;
  if (abs < 1) return `${sign}$${abs.toFixed(3)}`;
  return `${sign}$${abs.toFixed(2)}`;
}

/** 120 -> "120ms", 1400 -> "1.4s", 125000 -> "2m 5s", 3_780_000 -> "1h 3m". */
export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "–";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) return `${trimZero(totalSeconds.toFixed(1))}s`;
  const wholeSeconds = Math.round(totalSeconds);
  if (wholeSeconds < 3600) {
    const minutes = Math.floor(wholeSeconds / 60);
    const seconds = wholeSeconds % 60;
    return seconds === 0 ? `${minutes}m` : `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(wholeSeconds / 3600);
  const minutes = Math.floor((wholeSeconds % 3600) / 60);
  return minutes === 0 ? `${hours}h` : `${hours}h ${minutes}m`;
}

function toEpochMs(input: string | number | null | undefined): number | null {
  if (typeof input === "number") return Number.isFinite(input) ? input : null;
  if (typeof input !== "string" || !input.trim()) return null;
  const parsed = Date.parse(input);
  return Number.isFinite(parsed) ? parsed : null;
}

/** "just now", "12s ago", "3m ago", "2h ago", "4d ago", then "YYYY-MM-DD". */
export function formatRelativeTime(input: string | number | null | undefined, nowMs: number = Date.now()): string {
  const ms = toEpochMs(input);
  if (ms === null) return "–";
  const diff = nowMs - ms;
  if (diff < 5000) return "just now";
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s ago`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d ago`;
  return new Date(ms).toISOString().slice(0, 10);
}

/** Local wall-clock "HH:MM" for message timestamps (epoch ms or ISO string). */
export function formatClock(input: string | number | null | undefined): string {
  const ms = toEpochMs(input);
  if (ms === null) return "";
  const date = new Date(ms);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

/** Truncate to at most `max` characters (including the ellipsis). */
export function truncate(text: string, max: number): string {
  if (!Number.isFinite(max) || max <= 0) return "";
  if (text.length <= max) return text;
  if (max === 1) return "…";
  return `${text.slice(0, max - 1)}…`;
}

function compactValue(value: unknown, max: number): string {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  if (typeof value === "string") {
    const singleLine = value.replace(/\s+/g, " ").trim();
    if (singleLine.length === 0) return '""';
    return /[\s"']/.test(singleLine) ? JSON.stringify(truncate(singleLine, max)) : truncate(singleLine, max);
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const json = JSON.stringify(value);
    return truncate(json ?? String(value), max);
  } catch {
    return truncate(String(value), max);
  }
}

/**
 * Compact one-line argument preview for tool cards:
 * `{ path: "src/a.ts", limit: 50 }` -> `path=src/a.ts limit=50`.
 */
export function formatArgsSummary(args: unknown, max: number = 120): string {
  if (args === null || args === undefined) return "";
  if (typeof args === "string") return truncate(args.replace(/\s+/g, " ").trim(), max);
  if (Array.isArray(args)) return truncate(`[${args.length}]`, max);
  if (!isRecord(args)) return truncate(String(args), max);
  const parts: string[] = [];
  for (const [key, value] of Object.entries(args)) {
    if (value === undefined) continue;
    const remaining = Math.max(8, max - parts.join(" ").length);
    parts.push(`${key}=${compactValue(value, Math.max(8, Math.min(remaining, 60)))}`);
    if (parts.join(" ").length >= max) break;
  }
  return truncate(parts.join(" "), max);
}

/** Collapse `/home/<user>` and `/Users/<user>` to `~`. */
export function shortCwd(cwd: string, home?: string): string {
  if (!cwd) return "";
  let result = cwd;
  if (home && (cwd === home || cwd.startsWith(`${home}/`))) {
    result = `~${cwd.slice(home.length)}`;
  } else {
    result = cwd.replace(/^(?:\/home\/[^/]+|\/Users\/[^/]+)(?=\/|$)/, "~");
  }
  return result.length > 1 ? result.replace(/\/+$/, "") : result;
}

export function basename(path: string): string {
  if (!path) return "";
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : path;
}

export function formatModelRef(model: Pick<ModelRef, "provider" | "id"> | null | undefined): string {
  if (!model) return "–";
  if (!model.provider) return model.id || "–";
  if (!model.id) return model.provider || "–";
  return `${model.provider}/${model.id}`;
}

export function sourceLabel(source: SessionSource | null | undefined): string {
  if (source === "live") return "live";
  if (source === "daemon") return "daemon";
  if (source === "history") return "history";
  return "unknown";
}
