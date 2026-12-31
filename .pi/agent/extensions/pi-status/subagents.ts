import { randomUUID } from "node:crypto";
import type { SubagentSnapshot } from "./store.ts";
import {
	SOURCE_RANK,
	startAsyncFileSource,
	startFleetRpcSource,
	startToolEventSource,
	type CoreEventAdapter,
} from "./subagent-sources.ts";

export type { SubagentSnapshot };
export type { CoreEventAdapter, SOURCE_RANK };

export interface SubagentEventBus {
	on(event: string, handler: (data: unknown) => void): () => void;
	emit(event: string, data: unknown): void;
}

export interface SubagentTrackerOptions {
	/** retention window for terminal records; default 10 s (pi-subagents' widget retention) */
	keepCompletedMs?: number;
	/** maximum number of records a snapshot returns; default 50 */
	maxRecords?: number;
	/** clock, injectable for tests; default Date.now */
	now?: () => number;
	/** pi core-event adapter enabling the tool-call fallback source */
	coreEvents?: CoreEventAdapter;
	/** temp roots scanned for async run status files; file source off unless provided */
	asyncRoots?: readonly string[];
	/** fleet RPC poll interval ms; default 5000 */
	rpcPollMs?: number;
	/** async file poll interval ms; default 3000 */
	filePollMs?: number;
	/** per-source kill switches (legacy lifecycle channels always stay on) */
	sources?: { rpc?: boolean; file?: boolean; tools?: boolean };
	/** Current session file path, used to filter the async-file source (other sources are plugin/session-scoped). Empty/missing values disable the file source (fail-closed). */
	sessionId?: string;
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
/**
 * Retention window for terminal records, in ms. It mirrors the finished-job
 * retention of the pi-subagents TUI widget (`completionRetentionMs = 10 s` in
 * its `src/runs/background/async-job-tracker.js`), because the sidebar's
 * subagent section is a projection of that widget's job list: with a 10-minute
 * window the sidebar listed every run that had finished in the last ten minutes
 * (`Subagents · 8 · 2 running`) while the pi TUI showed only the two rows still
 * in the widget. Override with pi-status's `subagents.keepCompletedMs`
 * (0 = drop a row as soon as it finishes).
 */
export const DEFAULT_KEEP_COMPLETED_MS = 10 * 1000;
const DEFAULT_MAX_RECORDS = 50;
const BACKFILL_TIMEOUT_MS = 2000;
const HARD_CAP_FACTOR = 2;
const DEFAULT_RPC_POLL_MS = 5000;
const DEFAULT_FILE_POLL_MS = 3000;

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
	/** per-record source rank (min across contributing sources) */
	private readonly ranks = new Map<string, number>();
	/** True once the async-file source has produced a record for this session. */
	private sawFileRecord = false;
	private readonly unsubscribers: Array<() => void> = [];
	private readonly pending = new Set<PendingReply>();
	private readonly changeListeners = new Set<() => void>();
	private readonly coreEvents: CoreEventAdapter | undefined;
	private readonly asyncRoots: readonly string[] | undefined;
	private readonly rpcPollMs: number;
	private readonly filePollMs: number;
	private readonly sourceSwitches: { rpc?: boolean; file?: boolean; tools?: boolean } | undefined;
	private readonly sessionId: string | undefined;
	private readonly now: () => number;
	private readonly keepCompletedMs: number;
	private readonly maxRecords: number;
	private subscribed = false;
	private disposed = false;
	/** single timer armed for the earliest terminal-record expiry */
	private expiryTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(events: SubagentEventBus, options?: SubagentTrackerOptions) {
		this.events = events;
		this.coreEvents = options?.coreEvents;
		this.asyncRoots = options?.asyncRoots;
		this.rpcPollMs = Math.max(0, finiteOr(options?.rpcPollMs, DEFAULT_RPC_POLL_MS));
		this.filePollMs = Math.max(0, finiteOr(options?.filePollMs, DEFAULT_FILE_POLL_MS));
		this.sourceSwitches = options?.sources;
		this.sessionId = options?.sessionId;
		this.keepCompletedMs = Math.max(0, finiteOr(options?.keepCompletedMs, DEFAULT_KEEP_COMPLETED_MS));
		this.maxRecords = Math.max(1, Math.trunc(finiteOr(options?.maxRecords, DEFAULT_MAX_RECORDS)));
		this.now = typeof options?.now === "function" ? options.now : Date.now;
	}

	/** Listen for lifecycle events, backfill, and start the plugin sources; idempotent. */
	subscribe(): void {
		if (this.subscribed) return;
		this.subscribed = true;
		this.disposed = false;
		for (const channel of LIFECYCLE_CHANNELS) {
			this.addListener(channel, (data) => this.handleLifecycleEvent(data));
		}
		this.addListener(READY_CHANNEL, () => this.backfill());
		this.backfill();
		this.startSources();
	}

	/** Start the optional plugin sources; legacy channels stay wired in subscribe(). */
	private startSources(): void {
		const ingest = (candidate: unknown, rank: number): void => {
			const snapshot = toSubagentSnapshot(candidate);
			if (snapshot && this.apply(snapshot, rank)) this.notify();
		};
		// The file source runs before the fleet RPC so its synchronous initial
		// scan wins: fleet rows are a fallback for installs without async run
		// files, and would otherwise duplicate every live run (fleet keys are
		// opaque counters uncorrelated with run ids).
		if (this.asyncRoots !== undefined && this.sourceSwitches?.file !== false) {
			this.trackSource(
				startAsyncFileSource(ingest, {
					roots: this.asyncRoots,
					pollMs: this.filePollMs,
					now: this.now,
					sessionId: this.sessionId,
				}),
			);
		}
		if (this.sourceSwitches?.rpc !== false) {
			const fleetIngest = (candidate: unknown, rank: number): void => {
				if (this.sawFileRecord) return;
				ingest(candidate, rank);
			};
			this.trackSource(
				startFleetRpcSource(this.events, fleetIngest, {
					pollMs: this.rpcPollMs,
					now: this.now,
				}),
			);
		}
		if (this.coreEvents !== undefined && this.sourceSwitches?.tools !== false) {
			this.trackSource(
				startToolEventSource(this.coreEvents, ingest, {
					now: this.now,
				}),
			);
		}
	}

	private trackSource(stop: () => void): void {
		this.unsubscribers.push(() => {
			try {
				stop();
			} catch {
				// One failing source must not block the rest of disposal.
			}
		});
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
		this.ranks.clear();
		if (this.expiryTimer !== undefined) {
			clearTimeout(this.expiryTimer);
			this.expiryTimer = undefined;
		}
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

	private apply(incoming: SubagentSnapshot, rank: number = SOURCE_RANK.legacy): boolean {
		// A subagent record must never point at the parent session itself: the
		// web click-through would resolve to the already-selected parent and
		// look dead. Dropping the field entirely lets the pi-panel server fall
		// back to the parent's `subagents:record` child file.
		if (this.sessionId !== undefined && incoming.sessionFile === this.sessionId) {
			const { sessionFile: _pointsAtParent, ...rest } = incoming;
			incoming = rest as SubagentSnapshot;
		}
		if (rank === SOURCE_RANK.file && !this.sawFileRecord) {
			// The richer file source owns this session's view: drop rows that
			// only the fallback fleet source provided (opaque keys, no run
			// correlation), so one live run stays one record.
			this.sawFileRecord = true;
			this.purgeFleetOnlyRecords();
		}
		const existing = this.records.get(incoming.id);
		if (!existing) {
			this.records.set(incoming.id, incoming);
			this.ranks.set(incoming.id, rank);
			this.pruneOverflow();
			return true;
		}
		const existingRank = this.ranks.get(incoming.id) ?? SOURCE_RANK.legacy;
		if (existingRank === rank && rank === SOURCE_RANK.legacy) {
			// Same-source legacy update: historical gate + replace semantics.
			if (!this.shouldApply(existing, incoming)) return false;
			this.records.set(incoming.id, incoming);
			this.pruneOverflow();
			return true;
		}
		// Cross-source updates (and plugin-source updates within one source)
		// merge field-wise so no source drops another's information. The
		// terminal-most side governs the status timeline; the richer (lower-rank)
		// side wins field conflicts, while a fresher same-source update beats
		// its own stale predecessor.
		this.records.set(incoming.id, mergeCrossRank(existing, incoming, existingRank, rank));
		this.ranks.set(incoming.id, Math.min(existingRank, rank));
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
	 * Arm one timer for the earliest terminal-record expiry. `snapshot()` already
	 * filters expired rows on read, but nothing would ever publish that filtered
	 * view: pi-status republishes only on tracker/state events, so the last
	 * finished row of an idle session stayed in the store record — and in every
	 * sidebar — until some later event. One timer for the earliest expiry is
	 * enough: the callback prunes what expired and notifies, which republishes.
	 */
	private scheduleExpiry(): void {
		if (this.expiryTimer !== undefined) {
			clearTimeout(this.expiryTimer);
			this.expiryTimer = undefined;
		}
		if (this.disposed) return;
		const now = this.now();
		let next: number | undefined;
		for (const record of this.records.values()) {
			if (!isTerminalStatus(record.status)) continue;
			if (this.isExpired(record, now)) continue;
			// `isExpired` uses a strict `>`, so this is the first expired ms.
			const at = (record.completedAt ?? record.startedAt) + this.keepCompletedMs + 1;
			if (next === undefined || at < next) next = at;
		}
		if (next === undefined) return;
		this.expiryTimer = setTimeout(() => {
			this.expiryTimer = undefined;
			// Prune against the armed deadline, not a fresh clock reading: the timer
			// fires at or after `next`, so everything due at `next` is expired even
			// when an injected test clock has not moved (that would otherwise prune
			// nothing and re-arm the same deadline forever).
			this.pruneExpired(Math.max(this.now(), next));
			// notify() re-arms the timer for the next expiry and tells the
			// publisher that the record changed; with nothing expired and nothing
			// left to expire it neither loops nor notifies again.
			this.notify();
		}, Math.max(1, next - now));
		this.expiryTimer.unref?.();
	}

	/** Delete the terminal records whose retention window has passed at `now`. */
	private pruneExpired(now: number = this.now()): void {
		for (const record of [...this.records.values()]) {
			if (!this.isExpired(record, now)) continue;
			this.records.delete(record.id);
			this.ranks.delete(record.id);
		}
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
			this.ranks.delete(record.id);
		}
	}

	/**
	 * Fleet rows are fallback-only (see startSources): once the file source has
	 * data, records that only the fleet provided are dropped. A fleet key that
	 * merged with a legacy record keeps its higher-priority rank and survives.
	 */
	private purgeFleetOnlyRecords(): void {
		for (const [id, rank] of [...this.ranks]) {
			if (rank !== SOURCE_RANK.rpc) continue;
			this.records.delete(id);
			this.ranks.delete(id);
		}
	}

	private notify(): void {
		// Every record change funnels through here (lifecycle events, source
		// ingest, backfill), and each one can move the earliest expiry, so the
		// expiry timer is armed from this single point.
		this.scheduleExpiry();
		for (const listener of [...this.changeListeners]) {
			try {
				listener();
			} catch {
				// One projection must not prevent other projections from updating.
			}
		}
	}
}

/**
 * Cross-source merge for the same id. The richer (lower-rank) snapshot wins
 * field conflicts; the thinner side only fills gaps. A fresher same-source
 * update instead beats its own stale predecessor. The terminal-most side
 * governs the status timeline (a terminal record is never downgraded), and
 * startedAt keeps the authoritative first observation.
 *
 * sessionFile invariant: empty never overwrites non-empty, and parent-pointing
 * paths are stripped at the single ingestion point (SubagentTracker.apply),
 * so a richer source can only ever fill or replace with a child-session path.
 */
function mergeCrossRank(
	existing: SubagentSnapshot,
	incoming: SubagentSnapshot,
	existingRank: number,
	incomingRank: number,
): SubagentSnapshot {
	// A strictly newer startedAt on a *live* incoming record is a new run of
	// the same id (resume, or an opaque fleet key reused after a session
	// reset): replace wholesale. Terminal incomings never restart a record —
	// their startedAt may be derived (endedAt - durationMs) and imprecise.
	if (incoming.startedAt > existing.startedAt && !isTerminalStatus(incoming.status)) {
		return { ...incoming };
	}
	const sameRank = existingRank === incomingRank;
	const hi = sameRank ? incoming : existingRank <= incomingRank ? existing : incoming;
	const lo = sameRank ? existing : hi === existing ? incoming : existing;
	const gov =
		isTerminalStatus(existing.status) && !isTerminalStatus(incoming.status)
			? existing
			: isTerminalStatus(incoming.status) && !isTerminalStatus(existing.status)
				? incoming
				: hi;
	const merged: SubagentSnapshot = { ...lo };
	for (const [key, value] of Object.entries(hi)) {
		if (value === undefined) continue;
		if ((key === "type" || key === "description") && value === "") continue;
		// The existing record observed the true start for same-source updates.
		if (sameRank && key === "startedAt") continue;
		(merged as Record<string, unknown>)[key] = value;
	}
	merged.status = gov.status;
	if (gov.completedAt !== undefined) merged.completedAt = gov.completedAt;
	else if (!isTerminalStatus(gov.status)) delete merged.completedAt;
	if (isFiniteNumber(gov.durationMs)) merged.durationMs = gov.durationMs;
	if (gov.error !== undefined) merged.error = gov.error;
	return merged;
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
