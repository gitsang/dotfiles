/**
 * "Does THIS session still have a subagent running?" — the condition that makes
 * pi-status derive the `waiting` render state while the main session itself is
 * idle or already settled.
 *
 * Source: pi-subagents' on-disk AsyncStatus files
 * (`<tmp>/pi-subagents-<scope>/async-subagent-runs/<runId>/status.json`), the same
 * files `subagent-sources.ts` reads for the sidebar tracker. The busy decision
 * is computed here instead of from the tracker's records on purpose: the
 * tracker maps run states into a display vocabulary (an unmapped state such as
 * `partial` falls back to "running"), while the icon must only count runs that
 * are really in flight *for this session* and must never stick on a run that
 * died, was abandoned or left a corrupt status file behind.
 *
 * Rules (mirrors pi-subagents' own liveness semantics, tightened for a UI):
 *   - `AsyncStatus.state` must be `queued` or `running`; every other state
 *     (complete, failed, partial, paused, stopped, rejected) is not busy.
 *   - `AsyncStatus.sessionId` is the PARENT session file, so a run counts only
 *     when it equals this session's file. No session file → nothing counts
 *     (fail-closed).
 *   - Freshness: `lastUpdate` (else `lastActivityAt`, else `startedAt`) must be
 *     within `staleMs`, and the status file itself must have been touched
 *     within `staleMs` — pi-subagents rewrites it on every run event, so an
 *     abandoned file can never pin the icon to busy.
 *   - Liveness: a recorded `pid` that no longer exists ends the run (workflow
 *     runs record the host pi pid, which outlives the workflow, so the
 *     freshness bound is what retires those).
 *
 * Every path is read defensively — a missing temp root, an unreadable or
 * half-written status file is simply "no run" — so with no subagents around
 * this module changes nothing.
 */

import { readdirSync, readFileSync, statSync, type Stats } from "node:fs";
import { join } from "node:path";
import { isProcessAlive as defaultIsProcessAlive } from "./store.ts";

/** `AsyncStatus.state` values that mean the run is still in flight. */
export const RUNNING_ASYNC_STATES: ReadonlySet<string> = new Set(["queued", "running"]);

/**
 * Poll interval for the status scan. One second: the icon is a live indicator,
 * and a poll is only a readdir + stat per scope (status files are cached by
 * mtime + size), so the old 3 s cadence made "still shows done" visible.
 */
export const DEFAULT_BUSY_POLL_MS = 1000;

/**
 * A run whose status has not been updated for this long is stale and stops
 * counting. Live runs rewrite status.json on every event, so this only retires
 * runs whose runner vanished without writing a terminal state.
 */
export const DEFAULT_BUSY_STALE_MS = 15 * 60 * 1000;

/** The session-scoped slice of one `status.json` the busy decision needs. */
export interface AsyncRunSummary {
	runId: string;
	state: string;
	/** parent session file the run belongs to (`AsyncStatus.sessionId`) */
	sessionFile: string;
	/** `lastUpdate`, else `lastActivityAt`, else `startedAt` */
	at: number;
	pid?: number;
}

export interface RunningRunContext {
	/** this session's `.jsonl` file; required — runs of other sessions never count */
	sessionFile?: string;
	now?: number;
	staleMs?: number;
	/** pid probe, injectable for tests; default `process.kill(pid, 0)` */
	isProcessAlive?: (pid: number) => boolean;
}

function nonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function positiveOr(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Whitelist one `AsyncStatus` payload; `null` when it cannot be judged. */
export function summarizeAsyncRun(raw: unknown): AsyncRunSummary | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const record = raw as Record<string, unknown>;
	const runId = nonEmptyString(record.runId) ?? nonEmptyString(record.toolCallId);
	if (runId === undefined) return null;
	const at =
		finiteNumber(record.lastUpdate) ??
		finiteNumber(record.lastActivityAt) ??
		finiteNumber(record.startedAt);
	if (at === undefined) return null;
	const pid = finiteNumber(record.pid);
	return {
		runId,
		state: typeof record.state === "string" ? record.state : "",
		sessionFile: nonEmptyString(record.sessionId) ?? "",
		at,
		...(pid !== undefined && pid > 0 && Number.isSafeInteger(pid) ? { pid } : {}),
	};
}

/**
 * Pure verdict: is this run currently running for this session? Terminal
 * states, other sessions' runs, stale status and dead pids all answer false.
 */
export function isRunningAsyncRun(
	summary: AsyncRunSummary | null,
	ctx: RunningRunContext = {},
): boolean {
	if (summary === null) return false;
	const sessionFile = ctx.sessionFile?.trim();
	if (!sessionFile || summary.sessionFile !== sessionFile) return false;
	if (!RUNNING_ASYNC_STATES.has(summary.state)) return false;
	const now = finiteNumber(ctx.now) ?? Date.now();
	const staleMs = positiveOr(ctx.staleMs, DEFAULT_BUSY_STALE_MS);
	if (!(now - summary.at <= staleMs)) return false;
	if (summary.pid !== undefined) {
		const alive = (ctx.isProcessAlive ?? defaultIsProcessAlive)(summary.pid);
		if (!alive) return false;
	}
	return true;
}

/** `summarizeAsyncRun` + `isRunningAsyncRun` in one step. */
export function isRunningAsyncStatus(raw: unknown, ctx: RunningRunContext = {}): boolean {
	return isRunningAsyncRun(summarizeAsyncRun(raw), ctx);
}

export interface SubagentBusyMonitorOptions {
	/** temp roots scanned for `pi-subagents-*` scopes (`subagents.asyncRoots`) */
	roots: readonly string[];
	/** this session's `.jsonl` file; empty/missing disables the scan (fail-closed) */
	sessionFile?: string;
	/** poll interval ms; `0` disables the interval (`refresh()` only); default 1000 */
	pollMs?: number;
	/** staleness bound ms; default 15 minutes */
	staleMs?: number;
	/**
	 * Exit linger ms: once busy, stay busy for this long after the last observed
	 * in-flight run before flipping back (hysteresis against sequential runs and
	 * a half-written status file). Entering is never delayed. `0` (the default)
	 * disables the linger.
	 */
	exitDelayMs?: number;
	/** clock, injectable for tests; default `Date.now` */
	now?: () => number;
	/** pid probe, injectable for tests; default `process.kill(pid, 0)` */
	isProcessAlive?: (pid: number) => boolean;
}

interface CachedStatus {
	mtimeMs: number;
	size: number;
	summary: AsyncRunSummary | null;
}

/**
 * Polls the pi-subagents async run scopes and reports whether this session has
 * a running subagent. Status files are cached by mtime + size, so a poll only
 * parses the files that actually changed; a file untouched for longer than
 * `staleMs` is skipped without being read at all.
 */
export class SubagentBusyMonitor {
	private readonly roots: readonly string[];
	private readonly sessionFile: string | undefined;
	private readonly pollMs: number;
	private readonly staleMs: number;
	private readonly exitDelayMs: number;
	private readonly now: () => number;
	private readonly isProcessAlive: (pid: number) => boolean;
	private readonly cache = new Map<string, CachedStatus>();
	private readonly listeners = new Set<(busy: boolean) => void>();
	private timer: ReturnType<typeof setInterval> | undefined;
	private busy = false;
	/** last `now` at which a run was observed (drives the exit linger) */
	private lastBusyAt = 0;

	constructor(options: SubagentBusyMonitorOptions) {
		this.roots = Array.isArray(options.roots) ? options.roots : [];
		this.sessionFile = options.sessionFile;
		this.pollMs = Math.max(0, finiteNumber(options.pollMs) ?? DEFAULT_BUSY_POLL_MS);
		this.staleMs = positiveOr(options.staleMs, DEFAULT_BUSY_STALE_MS);
		const exitDelayMs = finiteNumber(options.exitDelayMs);
		this.exitDelayMs = exitDelayMs !== undefined && exitDelayMs > 0 ? exitDelayMs : 0;
		this.now = typeof options.now === "function" ? options.now : Date.now;
		this.isProcessAlive =
			typeof options.isProcessAlive === "function" ? options.isProcessAlive : defaultIsProcessAlive;
	}

	/** True while this session has a running subagent. */
	isBusy(): boolean {
		return this.busy;
	}

	/** Register a busy-flag change callback; returns its unsubscribe. */
	onChange(callback: (busy: boolean) => void): () => void {
		this.listeners.add(callback);
		return () => {
			this.listeners.delete(callback);
		};
	}

	/** Scan once now, then keep polling; idempotent. */
	start(): void {
		this.refresh();
		if (this.timer !== undefined || this.pollMs <= 0) return;
		this.timer = setInterval(() => {
			try {
				this.refresh();
			} catch {
				// A failing poll must not kill the timer.
			}
		}, this.pollMs);
		this.timer.unref?.();
	}

	/** Stop polling and drop listeners and cache. */
	dispose(): void {
		if (this.timer !== undefined) clearInterval(this.timer);
		this.timer = undefined;
		this.listeners.clear();
		this.cache.clear();
		this.busy = false;
		this.lastBusyAt = 0;
	}

	/**
	 * Recompute the flag from disk and notify `onChange` listeners when it
	 * flips. Returns the new flag. Entering is immediate; leaving waits out
	 * `exitDelayMs` (see the option) and then flips once.
	 */
	refresh(): boolean {
		const now = this.now();
		const sessionFile = this.sessionFile?.trim();
		let observed = false;
		if (sessionFile) {
			const seen = new Set<string>();
			observed = this.scan(now, sessionFile, seen);
			for (const path of [...this.cache.keys()]) {
				if (!seen.has(path)) this.cache.delete(path);
			}
		}
		if (observed) this.lastBusyAt = now;
		let busy = observed;
		if (!observed && this.busy && this.exitDelayMs > 0 && now - this.lastBusyAt < this.exitDelayMs) {
			// Linger: keep reporting busy without notifying, so a run that ends
			// just before the next one starts (or one unreadable poll) never
			// flickers the icon back to the settled state.
			busy = true;
		}
		if (busy !== this.busy) {
			this.busy = busy;
			for (const listener of [...this.listeners]) {
				try {
					listener(busy);
				} catch {
					// One projection must not prevent the others from updating.
				}
			}
		}
		return busy;
	}

	private scan(now: number, sessionFile: string, seen: Set<string>): boolean {
		const ctx: RunningRunContext = {
			sessionFile,
			now,
			staleMs: this.staleMs,
			isProcessAlive: this.isProcessAlive,
		};
		let busy = false;
		for (const root of this.roots) {
			let scopes: string[];
			try {
				scopes = readdirSync(root, { withFileTypes: true })
					.filter((entry) => entry.isDirectory() && entry.name.startsWith("pi-subagents-"))
					.map((entry) => entry.name);
			} catch {
				continue;
			}
			for (const scope of scopes) {
				const runsDir = join(root, scope, "async-subagent-runs");
				let runs: string[];
				try {
					runs = readdirSync(runsDir, { withFileTypes: true })
						.filter((entry) => entry.isDirectory())
						.map((entry) => entry.name);
				} catch {
					continue;
				}
				for (const run of runs) {
					const statusPath = join(runsDir, run, "status.json");
					let stat: Stats;
					try {
						stat = statSync(statusPath);
					} catch {
						this.cache.delete(statusPath);
						continue;
					}
					seen.add(statusPath);
					// pi-subagents rewrites status.json on every run event, so an
					// untouched file is at least as old as its lastUpdate: skip it
					// unread once it is past the staleness bound.
					if (!(now - stat.mtimeMs <= this.staleMs)) continue;
					if (isRunningAsyncRun(this.readSummary(statusPath, stat), ctx)) busy = true;
				}
			}
		}
		return busy;
	}

	private readSummary(path: string, stat: Stats): AsyncRunSummary | null {
		const cached = this.cache.get(path);
		if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
			return cached.summary;
		}
		let summary: AsyncRunSummary | null = null;
		try {
			summary = summarizeAsyncRun(JSON.parse(readFileSync(path, "utf8")));
		} catch {
			// A corrupt or half-written status file is "no run", never busy.
			summary = null;
		}
		this.cache.set(path, { mtimeMs: stat.mtimeMs, size: stat.size, summary });
		return summary;
	}
}
