import { randomUUID } from "node:crypto";
import type { SubagentSnapshot } from "./store.ts";

export type { SubagentSnapshot };

export interface SubagentEventBus {
	on(event: string, handler: (data: unknown) => void): () => void;
	emit(event: string, data: unknown): void;
}

export interface SubagentTrackerOptions {
	/** retention window for terminal records; default 10 minutes */
	keepCompletedMs?: number;
	/** maximum number of records a snapshot returns; default 50 */
	maxRecords?: number;
	/** clock, injectable for tests; default Date.now */
	now?: () => number;
}

const LIFECYCLE_CHANNELS = [
	"subagents:created",
	"subagents:started",
	"subagents:completed",
	"subagents:failed",
	"subagents:steered",
	"subagents:compacted",
];
const READY_CHANNEL = "subagents:ready";
const LIST_REQUEST_CHANNEL = "subagents:rpc:list";
const TERMINAL_STATUSES = new Set(["completed", "failed", "error", "aborted", "stopped"]);
const DEFAULT_KEEP_COMPLETED_MS = 10 * 60 * 1000;
const DEFAULT_MAX_RECORDS = 50;
const BACKFILL_TIMEOUT_MS = 2000;
const HARD_CAP_FACTOR = 2;

interface PendingReply {
	off: () => void;
	timer: ReturnType<typeof setTimeout> | undefined;
	finish: () => void;
}

function replyChannel(requestId: string): string {
	return `${LIST_REQUEST_CHANNEL}:reply:${requestId}`;
}

function isTerminalStatus(status: string): boolean {
	return TERMINAL_STATUSES.has(status);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function finiteOr(value: unknown, fallback: number): number {
	return isFiniteNumber(value) ? value : fallback;
}

function compareSnapshots(a: SubagentSnapshot, b: SubagentSnapshot): number {
	if (a.startedAt !== b.startedAt) return a.startedAt - b.startedAt;
	if (a.id === b.id) return 0;
	return a.id < b.id ? -1 : 1;
}

/**
 * Whitelist builder: turns a flat `SubagentInfo` payload into the stored
 * snapshot shape, or `null` when the payload cannot identify an agent.
 */
export function toSubagentSnapshot(info: unknown): SubagentSnapshot | null {
	if (!info || typeof info !== "object" || Array.isArray(info)) return null;
	const raw = info as Record<string, unknown>;
	if (!isNonEmptyString(raw.id)) return null;
	if (!isNonEmptyString(raw.status)) return null;
	if (!isFiniteNumber(raw.startedAt)) return null;

	const completedAt = isFiniteNumber(raw.completedAt) ? raw.completedAt : undefined;
	const durationMs =
		isFiniteNumber(raw.durationMs) && raw.durationMs >= 0
			? raw.durationMs
			: completedAt !== undefined
				? Math.max(0, completedAt - raw.startedAt)
				: 0;

	const tokens = isTokenTotal(raw.tokens) ? raw.tokens.total : undefined;

	return {
		id: raw.id,
		type: typeof raw.type === "string" ? raw.type : "",
		description: typeof raw.description === "string" ? raw.description : "",
		status: raw.status,
		depth: isFiniteNumber(raw.depth) && raw.depth > 0 ? raw.depth : 1,
		...(isNonEmptyString(raw.parentAgentId) ? { parentAgentId: raw.parentAgentId } : {}),
		...(isNonEmptyString(raw.workflowId) ? { workflowId: raw.workflowId } : {}),
		startedAt: raw.startedAt,
		...(completedAt !== undefined ? { completedAt } : {}),
		durationMs,
		...(tokens !== undefined ? { tokens } : {}),
		...(isNonEmptyString(raw.error) ? { error: raw.error } : {}),
		...(isNonEmptyString(raw.sessionFile) ? { sessionFile: raw.sessionFile } : {}),
	};
}

/**
 * `total > 0` mirrors `toSubagentInfo`, which omits `tokens` when nothing was
 * produced, so a zero-token payload never yields `tokens: 0`.
 */
function isTokenTotal(value: unknown): value is { total: number } {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const total = (value as { total?: unknown }).total;
	return isFiniteNumber(total) && total > 0;
}

export class SubagentTracker {
	private readonly events: SubagentEventBus;
	private readonly records = new Map<string, SubagentSnapshot>();
	private readonly unsubscribers: Array<() => void> = [];
	private readonly pending = new Set<PendingReply>();
	private readonly changeListeners = new Set<() => void>();
	private readonly now: () => number;
	private readonly keepCompletedMs: number;
	private readonly maxRecords: number;
	private subscribed = false;
	private disposed = false;

	constructor(events: SubagentEventBus, options?: SubagentTrackerOptions) {
		this.events = events;
		this.keepCompletedMs = Math.max(0, finiteOr(options?.keepCompletedMs, DEFAULT_KEEP_COMPLETED_MS));
		this.maxRecords = Math.max(1, Math.trunc(finiteOr(options?.maxRecords, DEFAULT_MAX_RECORDS)));
		this.now = typeof options?.now === "function" ? options.now : Date.now;
	}

	/** Listen for lifecycle events and backfill; idempotent. */
	subscribe(): void {
		if (this.subscribed) return;
		this.subscribed = true;
		this.disposed = false;
		for (const channel of LIFECYCLE_CHANNELS) {
			this.addListener(channel, (data) => this.handleLifecycleEvent(data));
		}
		this.addListener(READY_CHANNEL, () => this.backfill());
		this.backfill();
	}

	/** Ask pi-subagents for its current records and adopt the reply once. */
	backfill(): void {
		if (this.disposed) return;
		const requestId = randomUUID();
		const channel = replyChannel(requestId);
		const pending: PendingReply = { off: () => {}, timer: undefined, finish: () => {} };
		let done = false;
		const finish = (): void => {
			if (done) return;
			done = true;
			if (pending.timer !== undefined) {
				clearTimeout(pending.timer);
				pending.timer = undefined;
			}
			this.pending.delete(pending);
			try {
				pending.off();
			} catch {
				// Unsubscribing must not break the reply path.
			}
		};
		pending.finish = finish;

		const off = this.events.on(channel, (data: unknown) => {
			const snapshots = extractListReply(data);
			finish();
			if (!snapshots) return;
			let changed = false;
			for (const snapshot of snapshots) {
				if (this.apply(snapshot)) changed = true;
			}
			if (changed) this.notify();
		});
		pending.off = typeof off === "function" ? off : () => {};
		pending.timer = setTimeout(finish, BACKFILL_TIMEOUT_MS);
		pending.timer.unref?.();
		this.pending.add(pending);
		try {
			this.events.emit(LIST_REQUEST_CHANNEL, { requestId });
		} catch {
			finish();
		}
	}

	/** Pure view: pruned, sorted by startedAt asc (tie: id asc), newest maxRecords. */
	snapshot(): SubagentSnapshot[] {
		const now = this.now();
		const kept: SubagentSnapshot[] = [];
		for (const record of this.records.values()) {
			if (this.isExpired(record, now)) continue;
			kept.push(record);
		}
		kept.sort(compareSnapshots);
		const capped =
			kept.length > this.maxRecords ? kept.slice(kept.length - this.maxRecords) : kept;
		return capped.map((record) => ({ ...record }));
	}

	/** Count of records currently queued or running (exact: live records are never evicted). */
	activeCount(): number {
		let count = 0;
		for (const record of this.records.values()) {
			if (record.status === "queued" || record.status === "running") count++;
		}
		return count;
	}

	/** Register a change callback; returns its unsubscribe. */
	onChange(callback: () => void): () => void {
		this.changeListeners.add(callback);
		return () => {
			this.changeListeners.delete(callback);
		};
	}

	/** Unsubscribe every bus listener and drop pending replies and callbacks. */
	dispose(): void {
		this.disposed = true;
		this.subscribed = false;
		for (const off of this.unsubscribers) {
			try {
				off();
			} catch {
				// One failing unsubscribe must not leak the rest.
			}
		}
		this.unsubscribers.length = 0;
		for (const pending of [...this.pending]) {
			pending.finish();
		}
		this.pending.clear();
		this.changeListeners.clear();
	}

	private addListener(channel: string, handler: (data: unknown) => void): void {
		const off = this.events.on(channel, handler);
		this.unsubscribers.push(typeof off === "function" ? off : () => {});
	}

	private handleLifecycleEvent(data: unknown): void {
		try {
			const snapshot = toSubagentSnapshot(data);
			if (!snapshot) return;
			if (this.apply(snapshot)) this.notify();
		} catch {
			// One malformed payload must not break other bus listeners.
		}
	}

	private apply(incoming: SubagentSnapshot): boolean {
		const existing = this.records.get(incoming.id);
		if (!this.shouldApply(existing, incoming)) return false;
		this.records.set(incoming.id, incoming);
		this.pruneOverflow();
		return true;
	}

	/**
	 * Merge gate shared by events and backfill. A newer `startedAt` is a new run
	 * of the same id and always wins; within a run a terminal status is never
	 * downgraded back to a non-terminal one.
	 */
	private shouldApply(existing: SubagentSnapshot | undefined, incoming: SubagentSnapshot): boolean {
		if (!existing) return true;
		if (incoming.startedAt < existing.startedAt) return false;
		if (incoming.startedAt > existing.startedAt) return true;
		if (isTerminalStatus(existing.status) && !isTerminalStatus(incoming.status)) return false;
		return true;
	}

	/**
	 * Single retention predicate shared by `snapshot()` and eviction so the two
	 * cannot drift. Only terminal records can expire; the boundary is strict `>`
	 * so a record at exactly `keepCompletedMs` is kept.
	 */
	private isExpired(record: SubagentSnapshot, now: number): boolean {
		return (
			isTerminalStatus(record.status) &&
			now - (record.completedAt ?? record.startedAt) > this.keepCompletedMs
		);
	}

	/**
	 * Bound the internal map without ever dropping a live record. Expired
	 * terminal records go first, then the oldest terminal records; queued,
	 * running and steered records are never evicted, so the map can exceed
	 * the cap while more than cap agents are live (snapshot() still caps its
	 * output at maxRecords).
	 */
	private pruneOverflow(): void {
		const cap = this.maxRecords * HARD_CAP_FACTOR;
		if (this.records.size <= cap) return;
		const now = this.now();
		const evictable: SubagentSnapshot[] = [];
		for (const record of this.records.values()) {
			if (isTerminalStatus(record.status)) evictable.push(record);
		}
		evictable.sort((a, b) => {
			const aExpired = this.isExpired(a, now) ? 0 : 1;
			const bExpired = this.isExpired(b, now) ? 0 : 1;
			if (aExpired !== bExpired) return aExpired - bExpired;
			const aAt = a.completedAt ?? a.startedAt;
			const bAt = b.completedAt ?? b.startedAt;
			if (aAt !== bAt) return aAt - bAt;
			if (a.id === b.id) return 0;
			return a.id < b.id ? -1 : 1;
		});
		for (const record of evictable) {
			if (this.records.size <= cap) return;
			this.records.delete(record.id);
		}
	}

	private notify(): void {
		for (const listener of [...this.changeListeners]) {
			try {
				listener();
			} catch {
				// One projection must not prevent other projections from updating.
			}
		}
	}
}

function extractListReply(data: unknown): SubagentSnapshot[] | null {
	if (!data || typeof data !== "object" || Array.isArray(data)) return null;
	const reply = data as { success?: unknown; data?: unknown };
	if (reply.success !== true) return null;
	const payload = reply.data;
	if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
	const agents = (payload as { agents?: unknown }).agents;
	if (!Array.isArray(agents)) return null;
	const snapshots: SubagentSnapshot[] = [];
	for (const agent of agents) {
		const snapshot = toSubagentSnapshot(agent);
		if (snapshot) snapshots.push(snapshot);
	}
	return snapshots;
}
