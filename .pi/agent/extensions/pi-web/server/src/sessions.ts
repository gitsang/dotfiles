/**
 * Session registry: merges live extension sessions (`source:"live"`),
 * daemon-owned rpc children (`source:"daemon"`) and on-disk history
 * (`source:"history"`) into the WEB_PROTOCOL.md `SessionSummary` /
 * `SessionSnapshot` shapes, assigns monotonic per-session `seq` numbers and
 * fans events out to SSE subscribers.
 */

import { stat } from "node:fs/promises";
import { formatError, type LoggerLike } from "./log.ts";
import { HistoryIndex, type SessionIndexEntry } from "./history.ts";
import { buildEntriesPage, findEntryByRef, jsonByteSize, normalizeSnapshotTail, sliceTailWindow, summarizeUsage } from "./entries.ts";
import { RpcSession, type EntriesReason, type RpcExitInfo, type RpcSessionOptions } from "./rpc-session.ts";
import type { ExtensionConnection, ExtensionEvent, ExtensionHello, ExtensionSnapshot } from "./extension-server.ts";
import { homeDirectory } from "./paths.ts";
import { findForeignLiveSession, type ForeignLiveSession } from "./session-presence.ts";
import {
	AUTO_RESUME_TIMEOUT_MS,
	COMPACT_COMMAND_TIMEOUT_MS,
	DEFAULT_COMMAND_TIMEOUT_MS,
	DEFAULT_IDLE_TIMEOUT_MS,
	MAX_ENTRY_FULL_BYTES,
	MODELS_COMMAND_TIMEOUT_MS,
	PROMPT_COMMAND_TIMEOUT_MS,
	STREAM_RESUME_MAX_BYTES,
	STREAM_RESUME_MAX_EVENTS,
	boundToolPartial,
	countMessages,
	extractMessageText,
	firstUserPreview,
	isDeliverAs,
	isRecord,
	previewText,
	projectName,
	sanitizeCommands,
	sanitizeCompaction,
	sanitizeContextUsage,
	sanitizeModel,
	sanitizeModels,
	type CommandInfo,
	type CommandResult,
	type CompactionInfo,
	type ContextUsage,
	type ModelRef,
	type SequencedWireEvent,
	type SessionEntriesPage,
	type SessionEntryFull,
	type SessionSnapshot,
	type SessionSummary,
	type StreamingDraft,
	type StreamSubscriber,
	type WireEvent,
} from "./wire.ts";

export type RegistryErrorCode =
	| "not_found"
	| "entry_not_found"
	| "entry_too_large"
	| "not_live"
	| "already_live"
	| "not_daemon_owned"
	| "quit_failed"
	| "invalid_cwd"
	| "spawn_failed"
	| "cursor_stale";

export class RegistryError extends Error {
	readonly code: RegistryErrorCode;
	/** Set with `already_live` when another pi process holds the session. */
	readonly pid?: number;
	constructor(code: RegistryErrorCode, message?: string, pid?: number) {
		super(message ?? code);
		this.name = "RegistryError";
		this.code = code;
		if (pid !== undefined) this.pid = pid;
	}
}

/** Structural interface for daemon-owned sessions (RpcSession in production, stubs in tests). */
export interface DaemonSessionLike {
	id: string;
	readonly cwd: string;
	sessionFile: string | null;
	pid: number | null;
	createdAt: string;
	updatedAt: string;
	state: "idle" | "busy";
	compaction?: CompactionInfo | null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsage | null;
	sessionName: string | null;
	entries: unknown[];
	leafId: string | null;
	branchEntries: unknown[];
	models: ModelRef[];
	messageCount: number;
	onEvent: ((event: WireEvent) => void) | null;
	onEntries: ((entries: unknown[], leafId: string | null, reason: EntriesReason) => void) | null;
	onSessionIdChange: ((oldId: string, newId: string) => void) | null;
	onExit: ((info: RpcExitInfo) => void) | null;
	sendCommand(command: string, fields: Record<string, unknown>): Promise<CommandResult>;
	stop(): Promise<void>;
	start(): Promise<void>;
}

export interface CommandTimeouts {
	defaultMs?: number;
	compactMs?: number;
	modelsMs?: number;
	promptMs?: number;
}

export interface SessionRegistryOptions {
	history: HistoryIndex;
	log: LoggerLike;
	now?: () => number;
	env?: NodeJS.ProcessEnv;
	piBin?: string;
	defaultCwd?: string;
	commandTimeouts?: CommandTimeouts;
	/**
	 * Max wait for an auto-resume spawn before the command gives up waiting and
	 * reports `{ok:true, data:{disposition:"pending"}}` (default 15s). The spawn
	 * keeps running in the background and the command is forwarded when it lands.
	 */
	resumeTimeoutMs?: number;
	/** Idle auto-stop timeout for daemon-owned sessions (default env PI_WEB_IDLE_TIMEOUT_MS or 600000; 0 disables). */
	idleTimeoutMs?: number;
	/** Max wait for a live extension to disconnect after `quit` (default 5000ms). */
	liveQuitTimeoutMs?: number;
	/** Test hook: replace the RPC session implementation. */
	createRpc?: (options: RpcSessionOptions) => DaemonSessionLike;
	/**
	 * Test hook: replace the "session is live in another pi process" probe. The
	 * second argument holds pids owned by this daemon (rpc children) to ignore.
	 */
	findForeignLive?: (id: string, excludePids: ReadonlySet<number>) => ForeignLiveSession | null;
}

/** Options shared by the snapshot-producing HTTP entry points (`?tail=`). */
export interface SnapshotOptions {
	/** Raw `tail` query value; defaults to DEFAULT_SNAPSHOT_TAIL_ENTRIES, clamps to MAX_SNAPSHOT_TAIL_ENTRIES. */
	tail?: string | number | null;
}

/**
 * `GET /api/sessions/:id/stream` bootstrap: either a `resume` payload (ring
 * buffer still covers `since`) or a full snapshot with the requested tail window.
 */
export type StreamBootstrap =
	| {
			mode: "resume";
			session: SessionSummary;
			/** Current per-session seq (the replayed events end here). */
			seq: number;
			events: SequencedWireEvent[];
	  }
	| { mode: "snapshot"; session: SessionSummary; snapshot: SessionSnapshot };

/** One bounded per-session resume buffer (`{seq, event}` ring). */
interface ResumeBuffer {
	events: SequencedWireEvent[];
	bytes: number;
}

interface SessionRecord {
	kind: "extension" | "daemon";
	id: string;
	cwd: string;
	sessionFile: string | null;
	pid: number | null;
	titleName: string | null;
	titlePreview: string | null;
	state: "idle" | "busy";
	compaction: CompactionInfo | null;
	model: ModelRef | null;
	thinkingLevel: string | null;
	contextUsage: ContextUsage | null;
	entries: unknown[];
	leafId: string | null;
	messageCount: number;
	createdAt: string;
	updatedAt: string;
	models: ModelRef[];
	streaming: StreamingDraft | null;
	error: string | null;
	/** Commands currently in flight on this record (idle auto-stop guard). */
	inFlight: number;
	conn?: ExtensionConnection;
	rpc?: DaemonSessionLike;
	syntheticSeq: number;
}

/** Commands on a history session that transparently resume it first (WEB_PROTOCOL.md P1). */
const AUTO_RESUME_COMMANDS = new Set(["prompt", "set_model", "set_thinking", "compact", "new_session", "reload", "set_session_name"]);

/** How long a live terminal pi gets to disconnect after being asked to `quit`. */
const DEFAULT_LIVE_QUIT_TIMEOUT_MS = 5_000;

/** Result of an auto-resume command whose session is live in a terminal pi. */
function liveElsewhereResult(pid: number): CommandResult {
	return { ok: false, error: "live_elsewhere", pid, message: `live in pi process ${pid}` };
}

class ResumeTimeoutError extends Error {
	constructor() {
		super("resume timeout");
		this.name = "ResumeTimeoutError";
	}
}

function resolveIdleTimeoutMs(options: SessionRegistryOptions): number {
	const given = options.idleTimeoutMs;
	if (typeof given === "number" && Number.isFinite(given)) return Math.max(0, Math.trunc(given));
	const raw = (options.env ?? process.env).PI_WEB_IDLE_TIMEOUT_MS;
	if (typeof raw === "string" && raw.trim().length > 0) {
		const parsed = Number(raw);
		if (Number.isFinite(parsed) && parsed >= 0) return Math.trunc(parsed);
	}
	return DEFAULT_IDLE_TIMEOUT_MS;
}

export class SessionRegistry {
	private readonly options: SessionRegistryOptions;
	private readonly log: LoggerLike;
	private readonly now: () => number;
	private readonly history: HistoryIndex;
	private readonly env: NodeJS.ProcessEnv;
	private readonly piBin: string;
	private readonly timeouts: Required<CommandTimeouts>;
	private readonly resumeTimeoutMs: number;
	private readonly idleTimeoutMs: number;
	private readonly liveQuitTimeoutMs: number;
	private readonly createRpc: (options: RpcSessionOptions) => DaemonSessionLike;
	private readonly foreignLiveProbe: (id: string, excludePids: ReadonlySet<number>) => ForeignLiveSession | null;
	private readonly live = new Map<string, SessionRecord>();
	private readonly daemon = new Map<string, SessionRecord>();
	private readonly daemonByRpc = new Map<DaemonSessionLike, SessionRecord>();
	private readonly subscribers = new Map<string, Set<StreamSubscriber>>();
	private readonly seqById = new Map<string, number>();
	/** Per-session ring of recent `{seq, event}` frames for `?since=` SSE resume. */
	private readonly resumeBuffers = new Map<string, ResumeBuffer>();
	/**
	 * Seq of the last structural snapshot refresh per session: `since` values at or
	 * below it cannot resume (see `noteStructureRefresh`). Kept for the lifetime of
	 * the session id like `seqById`, so a session restart cannot re-open the gap.
	 */
	private readonly resumeBarriers = new Map<string, number>();
	private readonly resumeInFlight = new Map<string, Promise<{ id: string }>>();
	private readonly idleTimers = new Map<SessionRecord, ReturnType<typeof setTimeout>>();
	private readonly idleStopping = new Set<SessionRecord>();
	private cmdSeq = 0;

	constructor(options: SessionRegistryOptions) {
		this.options = options;
		this.log = options.log;
		this.now = options.now ?? Date.now;
		this.history = options.history;
		this.env = options.env ?? process.env;
		this.piBin = options.piBin ?? "pi";
		this.timeouts = {
			defaultMs: options.commandTimeouts?.defaultMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
			compactMs: options.commandTimeouts?.compactMs ?? COMPACT_COMMAND_TIMEOUT_MS,
			modelsMs: options.commandTimeouts?.modelsMs ?? MODELS_COMMAND_TIMEOUT_MS,
			promptMs: options.commandTimeouts?.promptMs ?? PROMPT_COMMAND_TIMEOUT_MS,
		};
		this.resumeTimeoutMs = options.resumeTimeoutMs ?? AUTO_RESUME_TIMEOUT_MS;
		this.idleTimeoutMs = resolveIdleTimeoutMs(options);
		this.liveQuitTimeoutMs = options.liveQuitTimeoutMs ?? DEFAULT_LIVE_QUIT_TIMEOUT_MS;
		this.createRpc = options.createRpc ?? ((rpcOptions) => new RpcSession(rpcOptions));
		this.foreignLiveProbe =
			options.findForeignLive ?? ((id, excludePids) => findForeignLiveSession(id, { env: this.env, excludePids }));
	}

	/**
	 * Is this session live in another pi process (a terminal pi whose extension is
	 * momentarily disconnected)? Daemon-owned rpc children publish the same
	 * liveness records, so their pids are excluded (pass an in-flight child's pid
	 * via `extraPids`).
	 */
	private findForeignLive(id: string, extraPids: Array<number | null> = []): ForeignLiveSession | null {
		const excludePids = new Set<number>();
		for (const record of this.daemon.values()) {
			const pid = record.rpc?.pid;
			if (typeof pid === "number" && pid > 0) excludePids.add(pid);
		}
		for (const pid of extraPids) {
			if (typeof pid === "number" && pid > 0) excludePids.add(pid);
		}
		return this.foreignLiveProbe(id, excludePids);
	}

	// -----------------------------------------------------------------------
	// Sequence numbers / subscribers / broadcast
	// -----------------------------------------------------------------------

	currentSeq(id: string): number {
		return this.seqById.get(id) ?? 1;
	}

	private nextSeq(id: string): number {
		const seq = this.currentSeq(id) + 1;
		this.seqById.set(id, seq);
		return seq;
	}

	addSubscriber(id: string, subscriber: StreamSubscriber): () => void {
		let set = this.subscribers.get(id);
		if (!set) {
			set = new Set();
			this.subscribers.set(id, set);
		}
		set.add(subscriber);
		this.touchIdleById(id);
		return () => {
			const current = this.subscribers.get(id);
			if (!current) return;
			current.delete(subscriber);
			if (current.size === 0) this.subscribers.delete(id);
			this.touchIdleById(id);
		};
	}

	subscriberCount(id: string): number {
		return this.subscribers.get(id)?.size ?? 0;
	}

	// -----------------------------------------------------------------------
	// Idle auto-stop (daemon-owned sessions only)
	// -----------------------------------------------------------------------

	private clearIdleTimer(record: SessionRecord): void {
		const timer = this.idleTimers.get(record);
		if (timer) {
			clearTimeout(timer);
			this.idleTimers.delete(record);
		}
	}

	private touchIdleById(id: string): void {
		const record = this.daemon.get(id);
		if (record) this.touchIdle(record);
	}

	/**
	 * (Re)arms the idle auto-stop timer for a daemon-owned record. Ineligible
	 * records (busy, command in flight, SSE subscribers, stopping) keep no timer.
	 */
	private touchIdle(record: SessionRecord): void {
		this.clearIdleTimer(record);
		if (record.kind !== "daemon" || !record.rpc) return;
		if (this.idleTimeoutMs <= 0) return;
		if (this.idleStopping.has(record)) return;
		if (this.daemonByRpc.get(record.rpc) === undefined) return;
		if (record.state !== "idle") return;
		if (record.inFlight > 0) return;
		if (this.subscriberCount(record.id) > 0) return;
		const timer = setTimeout(() => {
			this.idleTimers.delete(record);
			this.handleIdleTimeout(record);
		}, this.idleTimeoutMs);
		timer.unref?.();
		this.idleTimers.set(record, timer);
	}

	private idleEligible(record: SessionRecord): boolean {
		if (record.kind !== "daemon" || !record.rpc) return false;
		if (this.idleStopping.has(record)) return false;
		if (this.daemonByRpc.get(record.rpc) === undefined) return false;
		if (record.state !== "idle") return false;
		if (record.inFlight > 0) return false;
		if (this.subscriberCount(record.id) > 0) return false;
		return true;
	}

	private handleIdleTimeout(record: SessionRecord): void {
		if (!this.idleEligible(record)) return;
		const rpc = record.rpc;
		if (!rpc) return;
		this.idleStopping.add(record);
		this.log.info("auto-stopping idle daemon session", record.id);
		void rpc
			.stop()
			.then(() => {
				this.idleStopping.delete(record);
				if (this.daemonByRpc.get(rpc) !== undefined) {
					this.handleDaemonExit(rpc, { code: null, signal: null, expected: true });
				}
			})
			.catch((error) => {
				this.idleStopping.delete(record);
				this.log.warn("idle auto-stop failed", `${record.id}: ${formatError(error)}`);
				this.touchIdle(record);
			});
	}

	private broadcast(id: string, event: string | null, data: unknown, sseId?: number): void {
		const set = this.subscribers.get(id);
		if (!set || set.size === 0) return;
		for (const sub of [...set]) {
			if (sub.closed) continue;
			try {
				sub.send(event, data, sseId);
			} catch (error) {
				this.log.debug("sse subscriber send failed", formatError(error));
			}
		}
	}

	private emitSessionUpdate(id: string, summary: SessionSummary | null): void {
		if (!summary) return;
		this.broadcast(id, "session", summary);
	}

	private emitSnapshotUpdate(id: string, snapshot: SessionSnapshot): void {
		this.noteStructureRefresh(id);
		this.broadcast(id, "snapshot", snapshot);
	}

	/**
	 * Records that the authoritative branch was (re)established without advancing
	 * `seq`: structural snapshots (extension hello/tree/compact/request, daemon
	 * entries refresh, spawn, offline) all broadcast a fresh snapshot at the
	 * current seq. A reconnecting client whose watermark is at or below that seq
	 * cannot prove its cached structure is current (compaction shrinks the branch,
	 * a tree switch rewrites it), so the resume ring is dropped and a barrier is
	 * recorded: `resumeEvents()` then falls back to a full snapshot.
	 */
	private noteStructureRefresh(id: string): void {
		this.resumeBuffers.delete(id);
		this.resumeBarriers.set(id, this.currentSeq(id));
	}

	private closeSubscribers(id: string): void {
		const set = this.subscribers.get(id);
		if (!set) return;
		this.subscribers.delete(id);
		for (const sub of [...set]) {
			try {
				sub.close();
			} catch {
				// ignore
			}
		}
	}

	private broadcastWireEvent(record: SessionRecord, event: WireEvent): void {
		const seq = this.nextSeq(record.id);
		this.bufferResumeEvent(record.id, { seq, event });
		// Named SSE event `event` with data {seq, event}: matches the browser
		// client's addEventListener("event") and the other named control events.
		this.broadcast(record.id, "event", { seq, event }, seq);
	}

	/** Appends one emitted event to the session's bounded resume ring. */
	private bufferResumeEvent(id: string, entry: SequencedWireEvent): void {
		let buffer = this.resumeBuffers.get(id);
		if (!buffer) {
			buffer = { events: [], bytes: 0 };
			this.resumeBuffers.set(id, buffer);
		}
		const size = jsonByteSize(entry.event);
		buffer.events.push(entry);
		buffer.bytes += size;
		while (buffer.events.length > STREAM_RESUME_MAX_EVENTS || buffer.bytes > STREAM_RESUME_MAX_BYTES) {
			if (buffer.events.length <= 1) break;
			const dropped = buffer.events.shift();
			if (dropped) buffer.bytes -= jsonByteSize(dropped.event);
		}
	}

	private dropResumeBuffer(id: string): void {
		this.resumeBuffers.delete(id);
	}

	/**
	 * Events buffered after `since` when the session's resume ring still covers
	 * it; null → the caller must send a full snapshot instead.
	 */
	resumeEvents(id: string, since: number): SequencedWireEvent[] | null {
		if (!Number.isFinite(since) || since < 0) return null;
		const from = Math.trunc(since);
		const current = this.currentSeq(id);
		if (from > current) return null;
		// Only live/daemon sessions keep an authoritative event ring: a history
		// session's snapshot is (re)read from disk, so it is always re-sent.
		if (!this.live.has(id) && !this.daemon.has(id)) return null;
		// A structural snapshot refresh at or after this watermark means the cached
		// branch may be stale (compaction/branch switch) even though no event advanced
		// `seq` → the client must take a fresh snapshot.
		const barrier = this.resumeBarriers.get(id);
		if (barrier !== undefined && from <= barrier) return null;
		if (from === current) return [];
		const buffer = this.resumeBuffers.get(id);
		if (!buffer || buffer.events.length === 0) return null;
		const head = buffer.events[0].seq;
		const tail = buffer.events[buffer.events.length - 1].seq;
		if (head > from + 1 || tail !== current) return null;
		return buffer.events.filter((entry) => entry.seq > from).map((entry) => ({ seq: entry.seq, event: entry.event }));
	}

	// -----------------------------------------------------------------------
	// Summaries / snapshots
	// -----------------------------------------------------------------------

	private displayTitle(record: SessionRecord): string {
		if (record.titleName) return record.titleName;
		if (record.titlePreview) return record.titlePreview;
		return projectName(record.cwd) || "session";
	}

	private recordSummary(record: SessionRecord): SessionSummary {
		const summary: SessionSummary = {
			id: record.id,
			sessionFile: record.sessionFile,
			cwd: record.cwd,
			title: this.displayTitle(record),
			project: projectName(record.cwd) || "session",
			createdAt: record.createdAt,
			updatedAt: record.updatedAt,
			messageCount: record.messageCount,
			source: record.kind === "extension" ? "live" : "daemon",
			live: true,
			state: record.state,
			compaction: record.compaction,
			owner: record.kind === "extension" ? "cli" : "daemon",
			model: record.model,
			thinkingLevel: record.thinkingLevel,
			contextUsage: record.contextUsage,
			error: record.error ?? null,
		};
		if (record.pid !== null) summary.pid = record.pid;
		return summary;
	}

	private recordSnapshot(record: SessionRecord, options: SnapshotOptions = {}): SessionSnapshot {
		return {
			id: record.id,
			source: record.kind === "extension" ? "live" : "daemon",
			state: record.state,
			compaction: record.compaction,
			model: record.model,
			thinkingLevel: record.thinkingLevel,
			contextUsage: record.contextUsage,
			title: this.displayTitle(record),
			cwd: record.cwd,
			sessionFile: record.sessionFile,
			live: true,
			owner: record.kind === "extension" ? "cli" : "daemon",
			seq: this.currentSeq(record.id),
			...snapshotEntryFields(record.entries, options.tail),
			streaming: record.streaming ? { ...record.streaming } : null,
			models: [...record.models],
		};
	}

	private historySummary(entry: SessionIndexEntry): SessionSummary {
		return {
			id: entry.id,
			sessionFile: entry.sessionFile,
			cwd: entry.cwd,
			title: entry.title,
			project: projectName(entry.cwd) || "session",
			createdAt: entry.createdAt,
			updatedAt: entry.updatedAt,
			messageCount: entry.messageCount,
			source: "history",
			live: false,
			state: "offline",
			compaction: null,
			owner: null,
			model: entry.model,
			thinkingLevel: entry.thinkingLevel,
			contextUsage: null,
			error: null,
		};
	}

	private historySnapshot(entry: SessionIndexEntry, entries: unknown[], options: SnapshotOptions = {}): SessionSnapshot {
		return {
			id: entry.id,
			source: "history",
			state: "offline",
			compaction: null,
			model: entry.model,
			thinkingLevel: entry.thinkingLevel,
			contextUsage: null,
			title: entry.title,
			cwd: entry.cwd,
			sessionFile: entry.sessionFile,
			live: false,
			owner: null,
			seq: this.currentSeq(entry.id),
			...snapshotEntryFields(entries, options.tail),
			streaming: null,
			models: [],
		};
	}

	/** Offline snapshot built synchronously from a closing record. */
	private offlineSnapshotSync(id: string, record: SessionRecord | null): SessionSnapshot {
		const nowIso = new Date(this.now()).toISOString();
		if (!record) {
			return {
				id,
				source: "history",
				state: "offline",
				compaction: null,
				model: null,
				thinkingLevel: null,
				contextUsage: null,
				title: "session",
				cwd: "",
				sessionFile: null,
				live: false,
				owner: null,
				seq: this.currentSeq(id),
				...snapshotEntryFields([]),
				streaming: null,
				models: [],
			};
		}
		return {
			id,
			source: "history",
			state: "offline",
			compaction: null,
			model: record.model,
			thinkingLevel: record.thinkingLevel,
			contextUsage: null,
			title: this.displayTitle(record),
			cwd: record.cwd,
			sessionFile: record.sessionFile,
			live: false,
			owner: null,
			seq: this.currentSeq(id),
			...snapshotEntryFields(record.entries),
			streaming: null,
			models: [],
		};
	}

	/** Builds an offline summary synchronously from a closed record or cached history. */
	private offlineSummarySync(id: string, record: SessionRecord | null): SessionSummary | null {
		const idx = this.history.peek(id) ?? (record?.sessionFile ? this.history.peekByFile(record.sessionFile) : null);
		if (idx) {
			const summary = this.historySummary(idx);
			if (record?.error) summary.error = record.error;
			return summary;
		}
		if (!record) return null;
		const base = this.recordSummary(record);
		return {
			...base,
			source: "history",
			live: false,
			state: "offline",
			compaction: null,
			owner: null,
			contextUsage: null,
			error: record.error ?? null,
		};
	}

	private refreshHistorySummaryAsync(id: string): void {
		void (async () => {
			try {
				const idx = await this.history.getById(id);
				if (!idx) return;
				if (this.live.has(id) || this.daemon.has(id)) return;
				this.emitSessionUpdate(id, this.historySummary(idx));
			} catch (error) {
				this.log.debug("history summary refresh failed", formatError(error));
			}
		})();
	}

	// -----------------------------------------------------------------------
	// Extension connection handlers
	// -----------------------------------------------------------------------

	handleHello(conn: ExtensionConnection, hello: ExtensionHello): void {
		const id = hello.session.sessionId;
		const nowIso = new Date(this.now()).toISOString();
		if (hello.handoff && hello.handoff.previousSessionId && hello.handoff.previousSessionId !== id) {
			this.handleHandoff(hello.handoff.previousSessionId, id, hello.handoff.reason);
		}
		// A terminal pi reconnected for a session the daemon was running (e.g. it
		// reconnected while an auto-resume was spawning): the human process wins,
		// the daemon child is stopped so the id is never live + daemon at once.
		const daemonRecord = this.daemon.get(id);
		if (daemonRecord) this.stopDaemonForLiveSession(daemonRecord);
		const existing = this.live.get(id);
		if (existing && existing.conn && existing.conn !== conn) {
			try {
				existing.conn.destroy();
			} catch {
				// ignore
			}
		}
		const hist = this.history.peek(id) ?? (hello.session.sessionFile ? this.history.peekByFile(hello.session.sessionFile) : null);
		const record: SessionRecord = {
			kind: "extension",
			id,
			cwd: hello.session.cwd,
			sessionFile: hello.session.sessionFile,
			pid: hello.session.pid > 0 ? hello.session.pid : null,
			titleName: hello.session.title,
			titlePreview: existing?.titlePreview ?? hist?.preview ?? null,
			state: hello.session.state,
			compaction: sanitizeCompaction(hello.session.compaction),
			model: hello.session.model,
			thinkingLevel: hello.session.thinkingLevel,
			contextUsage: hello.session.contextUsage,
			entries: existing?.entries ?? [],
			leafId: existing?.leafId ?? null,
			messageCount: existing?.messageCount ?? hist?.messageCount ?? 0,
			createdAt: existing?.createdAt ?? hist?.createdAt ?? nowIso,
			updatedAt: nowIso,
			models: existing?.models ?? [],
			streaming: null,
			error: null,
			inFlight: 0,
			conn,
			syntheticSeq: existing?.syntheticSeq ?? 0,
		};
		this.live.set(id, record);
		this.log.info("extension session connected", `${id} (${hello.client.name} ${hello.client.version}, pid ${hello.session.pid || "?"})`);
		this.emitSessionUpdate(id, this.recordSummary(record));
		void this.fetchModelsForExtension(record);
		if (!hist) void this.hydrateFromHistory(record);
	}

	private async hydrateFromHistory(record: SessionRecord): Promise<void> {
		try {
			const idx = await this.history.getById(record.id);
			if (!idx) return;
			if (this.live.get(record.id) !== record) return;
			let changed = false;
			if (record.titlePreview === null && idx.preview !== null) {
				record.titlePreview = idx.preview;
				changed = true;
			}
			if (record.entries.length === 0) {
				if (record.messageCount === 0 && idx.messageCount > 0) {
					record.messageCount = idx.messageCount;
					changed = true;
				}
				if (record.createdAt !== idx.createdAt) {
					record.createdAt = idx.createdAt;
					changed = true;
				}
			}
			if (changed) this.emitSessionUpdate(record.id, this.recordSummary(record));
		} catch (error) {
			this.log.debug("extension session history hydrate failed", formatError(error));
		}
	}

	/**
	 * Stops a daemon-owned rpc child because the same session just became `live`
	 * in a terminal pi: `expected` exit, record dropped, child process stopped.
	 */
	private stopDaemonForLiveSession(record: SessionRecord): void {
		const rpc = record.rpc;
		this.log.warn(
			"session is live in a terminal pi; stopping the daemon-owned child",
			`${record.id}${rpc?.pid ? ` (pid ${rpc.pid})` : ""}`,
		);
		if (!rpc) {
			if (this.daemon.get(record.id) === record) this.daemon.delete(record.id);
			return;
		}
		// Detach + drop the record first (handleDaemonExit) so the child's own exit
		// event cannot re-enter this cleanup, then stop it.
		this.handleDaemonExit(rpc, { code: null, signal: null, expected: true });
		void rpc.stop().catch((error) => {
			this.log.debug("daemon rpc stop failed after live hello", formatError(error));
		});
	}

	private handleHandoff(previousId: string, newId: string, reason: string): void {
		const prev = this.live.get(previousId);
		let offline: SessionSummary | null = null;
		if (prev) {
			this.live.delete(previousId);
			const prevConn = prev.conn;
			prev.conn = undefined;
			try {
				prevConn?.destroy();
			} catch {
				// ignore
			}
			offline = this.offlineSummarySync(previousId, prev);
		} else {
			offline = this.offlineSummarySync(previousId, null);
		}
		this.log.info("session handoff", `${previousId} → ${newId} (${reason})`);
		if (offline) this.emitSessionUpdate(previousId, offline);
		this.broadcast(previousId, "handoff", { previousSessionId: previousId, sessionId: newId, reason });
		this.closeSubscribers(previousId);
		this.dropResumeBuffer(previousId);
		if (!offline) this.refreshHistorySummaryAsync(previousId);
	}

	handleSnapshot(conn: ExtensionConnection, snapshot: ExtensionSnapshot): void {
		const record = this.live.get(snapshot.sessionId);
		if (!record || record.conn !== conn) return;
		const nowIso = new Date(this.now()).toISOString();
		record.entries = Array.isArray(snapshot.entries) ? snapshot.entries : [];
		const lastId = lastEntryId(record.entries);
		record.leafId = snapshot.leafId ?? lastId;
		record.messageCount = countMessages(record.entries);
		record.titlePreview = firstUserPreview(record.entries);
		record.state = snapshot.state;
		record.compaction = sanitizeCompaction(snapshot.compaction);
		record.model = snapshot.model;
		record.thinkingLevel = snapshot.thinkingLevel;
		record.contextUsage = snapshot.contextUsage;
		record.titleName = snapshot.title;
		if (snapshot.sessionFile) record.sessionFile = snapshot.sessionFile;
		record.streaming = null;
		record.updatedAt = nowIso;
		this.emitSnapshotUpdate(record.id, this.recordSnapshot(record));
		this.emitSessionUpdate(record.id, this.recordSummary(record));
	}

	handleExtensionEvent(conn: ExtensionConnection, event: ExtensionEvent): void {
		const record = this.live.get(event.sessionId);
		if (!record || record.conn !== conn) return;
		this.processWireEvent(record, event);
	}

	handleExtensionClose(conn: ExtensionConnection): void {
		const id = conn.sessionId;
		if (!id) return;
		const record = this.live.get(id);
		if (!record || record.conn !== conn) return;
		this.live.delete(id);
		record.conn = undefined;
		this.log.info("extension session disconnected", id);
		const offline = this.offlineSummarySync(id, record);
		this.emitSessionUpdate(id, offline);
		this.dropResumeBuffer(id);
		this.refreshHistorySummaryAsync(id);
	}

	private processWireEvent(record: SessionRecord, raw: Record<string, unknown>): void {
		const normalized = this.applyWireEvent(record, raw);
		if (!normalized) return;
		this.broadcastWireEvent(record, normalized);
		if (normalized.type === "state" || normalized.type === "message_end") {
			this.emitSessionUpdate(record.id, this.recordSummary(record));
		}
		if (record.kind === "daemon") this.touchIdle(record);
	}

	/** Validates/normalizes one wire event and updates the record's cached state. */
	private applyWireEvent(record: SessionRecord, raw: Record<string, unknown>): WireEvent | null {
		const type = raw.type;
		if (typeof type !== "string") return null;
		const nowIso = new Date(this.now()).toISOString();
		const sessionId = record.id;
		switch (type) {
			case "state": {
				const nextState = raw.state === "busy" ? "busy" : raw.state === "idle" ? "idle" : null;
				if (nextState === null) return null;
				record.state = nextState;
				record.compaction = sanitizeCompaction(raw.compaction);
				record.model = sanitizeModel(raw.model);
				record.thinkingLevel = typeof raw.thinkingLevel === "string" && raw.thinkingLevel.length > 0 ? raw.thinkingLevel : null;
				record.contextUsage = sanitizeContextUsage(raw.contextUsage);
				record.titleName = typeof raw.title === "string" && raw.title.trim().length > 0 ? raw.title.trim() : null;
				if (typeof raw.sessionFile === "string" && raw.sessionFile.length > 0) record.sessionFile = raw.sessionFile;
				if (nextState === "idle") record.streaming = null;
				record.updatedAt = nowIso;
				return {
					type: "state",
					sessionId,
					state: record.state,
					compaction: record.compaction,
					model: record.model,
					thinkingLevel: record.thinkingLevel,
					contextUsage: record.contextUsage,
					title: record.titleName,
					sessionFile: record.sessionFile,
				};
			}
			case "message_delta": {
				const delta = raw.delta;
				if (typeof delta !== "string") return null;
				const kind = raw.kind === "thinking" ? "thinking" : "text";
				const messageTs = typeof raw.messageTs === "number" && Number.isFinite(raw.messageTs) ? raw.messageTs : null;
				const contentIndex =
					typeof raw.contentIndex === "number" && Number.isFinite(raw.contentIndex) ? Math.max(0, Math.trunc(raw.contentIndex)) : 0;
				let draft = record.streaming;
				if (!draft) draft = { messageTs, text: "", thinking: "" };
				if (messageTs !== null) {
					if (draft.messageTs !== null && draft.messageTs !== messageTs) draft = { messageTs, text: "", thinking: "" };
					draft.messageTs = messageTs;
				}
				if (kind === "text") draft.text += delta;
				else draft.thinking += delta;
				record.streaming = draft;
				record.updatedAt = nowIso;
				return { type: "message_delta", sessionId, messageTs, contentIndex, kind, delta };
			}
			case "message_end": {
				const message = raw.message;
				if (isRecord(message) && message.role === "assistant") record.streaming = null;
				const entryId = `w${++record.syntheticSeq}`;
				const entry = { type: "message", id: entryId, parentId: record.leafId, timestamp: nowIso, message };
				record.entries = [...record.entries, entry];
				record.leafId = entryId;
				record.messageCount = countMessages(record.entries);
				if (isRecord(message) && message.role === "user" && record.titlePreview === null) {
					const preview = previewText(extractMessageText(message), 80);
					if (preview.length > 0) record.titlePreview = preview;
				}
				record.updatedAt = nowIso;
				return { type: "message_end", sessionId, message };
			}
			case "tool_start": {
				record.updatedAt = nowIso;
				return {
					type: "tool_start",
					sessionId,
					toolCallId: typeof raw.toolCallId === "string" ? raw.toolCallId : "",
					toolName: typeof raw.toolName === "string" ? raw.toolName : "",
					args: raw.args,
				};
			}
			case "tool_update": {
				const partial = boundToolPartial(raw.partial);
				if (partial === undefined) return null;
				record.updatedAt = nowIso;
				return {
					type: "tool_update",
					sessionId,
					toolCallId: typeof raw.toolCallId === "string" ? raw.toolCallId : "",
					toolName: typeof raw.toolName === "string" ? raw.toolName : "",
					partial,
				};
			}
			case "tool_end": {
				record.updatedAt = nowIso;
				const event: WireEvent = {
					type: "tool_end",
					sessionId,
					toolCallId: typeof raw.toolCallId === "string" ? raw.toolCallId : "",
					toolName: typeof raw.toolName === "string" ? raw.toolName : "",
					isError: raw.isError === true,
				};
				if (typeof raw.durationMs === "number" && Number.isFinite(raw.durationMs)) event.durationMs = raw.durationMs;
				return event;
			}
			default:
				return null;
		}
	}

	private nextCommandId(): string {
		return `cmd-${++this.cmdSeq}-${Math.random().toString(36).slice(2, 8)}`;
	}

	private async fetchModelsForExtension(record: SessionRecord): Promise<void> {
		const conn = record.conn;
		if (!conn || conn.closed || record.models.length > 0) return;
		try {
			const res = await conn.request(
				{ type: "get_models", id: this.nextCommandId(), sessionId: record.id },
				this.timeouts.modelsMs,
			);
			if (res.ok && isRecord(res.data) && this.live.get(record.id) === record) {
				record.models = sanitizeModels(res.data.models);
			}
		} catch (error) {
			this.log.debug("extension get_models failed", formatError(error));
		}
	}

	// -----------------------------------------------------------------------
	// Daemon-owned rpc sessions
	// -----------------------------------------------------------------------

	private defaultCwd(): string {
		return this.options.defaultCwd ?? homeDirectory(this.env);
	}

	private attachDaemon(rpc: DaemonSessionLike): SessionRecord {
		const nowIso = new Date(this.now()).toISOString();
		const record: SessionRecord = {
			kind: "daemon",
			id: rpc.id || "pending",
			cwd: rpc.cwd,
			sessionFile: rpc.sessionFile,
			pid: rpc.pid,
			titleName: rpc.sessionName,
			titlePreview: null,
			state: rpc.state,
			compaction: rpc.compaction ?? null,
			model: rpc.model,
			thinkingLevel: rpc.thinkingLevel,
			contextUsage: rpc.contextUsage,
			entries: rpc.branchEntries.slice(),
			leafId: rpc.leafId,
			messageCount: rpc.messageCount,
			createdAt: rpc.createdAt || nowIso,
			updatedAt: rpc.updatedAt || nowIso,
			models: rpc.models.slice(),
			streaming: null,
			error: null,
			inFlight: 0,
			rpc,
			syntheticSeq: 0,
		};
		record.titlePreview = firstUserPreview(record.entries);
		record.messageCount = record.entries.length > 0 ? countMessages(record.entries) : rpc.messageCount;
		rpc.onEvent = (event) => this.handleDaemonEvent(rpc, event);
		rpc.onEntries = (entries, leafId, reason) => this.handleDaemonEntries(rpc, entries, leafId, reason);
		rpc.onSessionIdChange = (oldId, newId) => this.rekeyDaemon(rpc, oldId, newId);
		rpc.onExit = (info) => this.handleDaemonExit(rpc, info);
		this.daemonByRpc.set(rpc, record);
		return record;
	}

	private detachDaemonHooks(rpc: DaemonSessionLike): void {
		rpc.onEvent = null;
		rpc.onEntries = null;
		rpc.onSessionIdChange = null;
		rpc.onExit = null;
		this.daemonByRpc.delete(rpc);
	}

	private syncDaemon(record: SessionRecord): void {
		const rpc = record.rpc;
		if (!rpc) return;
		record.cwd = rpc.cwd;
		record.sessionFile = rpc.sessionFile;
		record.pid = rpc.pid;
		if (rpc.createdAt) record.createdAt = rpc.createdAt;
		if (rpc.updatedAt) record.updatedAt = rpc.updatedAt;
		record.titleName = rpc.sessionName;
		record.state = rpc.state;
		record.compaction = rpc.compaction ?? null;
		record.model = rpc.model;
		record.thinkingLevel = rpc.thinkingLevel;
		record.contextUsage = rpc.contextUsage;
		record.models = rpc.models.slice();
		record.messageCount = record.entries.length > 0 ? countMessages(record.entries) : rpc.messageCount;
	}

	private handleDaemonEvent(rpc: DaemonSessionLike, event: WireEvent): void {
		const record = this.daemonByRpc.get(rpc);
		if (!record) return;
		this.processWireEvent(record, event);
	}

	private handleDaemonEntries(rpc: DaemonSessionLike, entries: unknown[], leafId: string | null, reason: EntriesReason): void {
		const record = this.daemonByRpc.get(rpc);
		if (!record) return;
		record.entries = entries.slice();
		record.leafId = leafId;
		record.messageCount = countMessages(record.entries);
		record.titlePreview = firstUserPreview(record.entries);
		record.updatedAt = new Date(this.now()).toISOString();
		if (reason === "snapshot") {
			this.emitSnapshotUpdate(record.id, this.recordSnapshot(record));
			this.emitSessionUpdate(record.id, this.recordSummary(record));
		} else if (reason === "init") {
			// Initial entries are part of the first snapshot fetched by clients.
		}
		this.touchIdle(record);
	}

	private rekeyDaemon(rpc: DaemonSessionLike, oldId: string, newId: string): void {
		const record = this.daemonByRpc.get(rpc);
		if (!record) return;
		const oldOffline = this.offlineSummarySync(oldId, record);
		if (this.daemon.get(oldId) === record) this.daemon.delete(oldId);
		const nowIso = new Date(this.now()).toISOString();
		record.id = newId;
		record.entries = [];
		record.leafId = null;
		record.messageCount = 0;
		record.titlePreview = null;
		record.streaming = null;
		record.syntheticSeq = 0;
		record.createdAt = nowIso;
		record.updatedAt = nowIso;
		// Mirror metadata from the rpc child without pulling its stale entries back in
		// (a fresh `get_entries` snapshot follows via onEntries).
		record.cwd = rpc.cwd;
		record.sessionFile = rpc.sessionFile;
		record.pid = rpc.pid;
		record.titleName = rpc.sessionName;
		record.state = rpc.state;
		record.compaction = rpc.compaction ?? null;
		record.model = rpc.model;
		record.thinkingLevel = rpc.thinkingLevel;
		record.contextUsage = rpc.contextUsage;
		record.models = rpc.models.slice();
		record.messageCount = 0;
		this.daemon.set(newId, record);
		this.log.info("daemon session replaced", `${oldId} → ${newId}`);
		this.emitSessionUpdate(oldId, oldOffline);
		this.closeSubscribers(oldId);
		this.dropResumeBuffer(oldId);
		// A new session id is a new history candidate; the old one keeps its file.
		if (!oldOffline) this.refreshHistorySummaryAsync(oldId);
		this.emitSessionUpdate(newId, this.recordSummary(record));
		this.touchIdle(record);
	}

	private handleDaemonExit(rpc: DaemonSessionLike, info: RpcExitInfo): void {
		const record = this.daemonByRpc.get(rpc);
		if (!record) return;
		this.clearIdleTimer(record);
		this.idleStopping.delete(record);
		this.detachDaemonHooks(rpc);
		const id = record.id;
		if (this.daemon.get(id) === record) this.daemon.delete(id);
		// Capture final state from the rpc before building the offline summary.
		if (rpc.sessionFile) record.sessionFile = rpc.sessionFile;
		if (rpc.pid !== null) record.pid = rpc.pid;
		record.error = info.error ?? (info.expected ? null : `pi rpc exited (code ${info.code ?? "null"})`);
		this.log.info("daemon session exited", `${id} (code ${info.code ?? "null"}, signal ${info.signal ?? "none"}${info.expected ? ", expected" : ""})`);
		const offline = this.offlineSummarySync(id, record);
		this.emitSessionUpdate(id, offline);
		// Tell attached subscribers about the offline snapshot before closing.
		if (this.subscriberCount(id) > 0) this.emitSnapshotUpdate(id, this.offlineSnapshotSync(id, record));
		this.closeSubscribers(id);
		this.dropResumeBuffer(id);
		this.refreshHistorySummaryAsync(id);
	}

	private async spawnDaemon(options: { cwd: string; sessionFile: string | null }): Promise<{ id: string }> {
		const rpcFactory = this.createRpc;
		const rpc = rpcFactory({
			cwd: options.cwd,
			sessionFile: options.sessionFile,
			piBin: this.piBin,
			env: this.env,
			log: this.log,
			now: this.now,
		});
		const record = this.attachDaemon(rpc);
		try {
			await rpc.start();
		} catch (error) {
			this.detachDaemonHooks(rpc);
			try {
				await rpc.stop();
			} catch {
				// ignore
			}
			throw new RegistryError("spawn_failed", formatError(error));
		}
		if (!rpc.id) {
			this.detachDaemonHooks(rpc);
			try {
				await rpc.stop();
			} catch {
				// ignore
			}
			throw new RegistryError("spawn_failed", "pi did not report a session id");
		}
		// The session may have become live while the rpc child was starting (a
		// terminal pi resumed it, or its extension reconnected): registering the
		// child now would put the same id in `live` and `daemon` at once, leaving a
		// second pi on the session file that the user can never stop from the web UI.
		const liveRecord = this.live.get(rpc.id);
		const foreign = liveRecord ? null : this.findForeignLive(rpc.id, [rpc.pid]);
		if (liveRecord || foreign) {
			const conflictPid = liveRecord?.pid ?? foreign?.pid ?? null;
			this.log.warn(
				"session became live elsewhere while spawning; stopping the rpc child",
				`${rpc.id} (${liveRecord ? `live pid ${conflictPid ?? "?"}` : `pid ${conflictPid} via ${foreign?.source}`})`,
			);
			this.detachDaemonHooks(rpc);
			try {
				await rpc.stop();
			} catch (error) {
				this.log.debug("failed to stop conflicting rpc child", formatError(error));
			}
			throw new RegistryError("already_live", conflictPid !== null ? `live in pi process ${conflictPid}` : undefined, conflictPid ?? undefined);
		}
		const previous = this.daemon.get(rpc.id);
		if (previous && previous !== record && previous.rpc) {
			// Same session id already owned: stop the old child first.
			this.log.warn("replacing existing daemon session", rpc.id);
			this.handleDaemonExit(previous.rpc, { code: null, signal: null, expected: true });
		}
		record.id = rpc.id;
		this.syncDaemon(record);
		this.daemon.set(record.id, record);
		// Subscribers attached to the pre-spawn id (e.g. SSE on a history session that
		// was auto-resumed) get the live snapshot + summary immediately.
		this.emitSnapshotUpdate(record.id, this.recordSnapshot(record));
		this.emitSessionUpdate(record.id, this.recordSummary(record));
		this.touchIdle(record);
		return { id: record.id };
	}

	async newSession(cwdInput?: string | null): Promise<{ id: string }> {
		let cwd: string;
		if (typeof cwdInput === "string" && cwdInput.length > 0) {
			cwd = cwdInput;
			try {
				const st = await stat(cwd);
				if (!st.isDirectory()) throw new RegistryError("invalid_cwd", `not a directory: ${cwd}`);
			} catch (error) {
				if (error instanceof RegistryError) throw error;
				throw new RegistryError("invalid_cwd", `cwd does not exist: ${cwd}`);
			}
		} else {
			cwd = this.defaultCwd();
		}
		return this.spawnDaemon({ cwd, sessionFile: null });
	}

	async resumeSession(id: string): Promise<{ id: string }> {
		if (this.live.has(id) || this.daemon.has(id)) throw new RegistryError("already_live");
		// Live in a terminal pi (its extension may be between reconnects): never spawn a
		// second `pi --mode rpc --session <file>` on the same session.
		const foreign = this.findForeignLive(id);
		if (foreign) {
			this.log.info("refusing to resume a session live in another pi process", `${id} (pid ${foreign.pid}, ${foreign.source})`);
			throw new RegistryError("already_live", `live in pi process ${foreign.pid}`, foreign.pid);
		}
		const idx = await this.history.getById(id);
		if (!idx) throw new RegistryError("not_found");
		try {
			const st = await stat(idx.sessionFile);
			if (!st.isFile()) throw new RegistryError("not_found");
		} catch (error) {
			if (error instanceof RegistryError) throw error;
			throw new RegistryError("not_found");
		}
		let cwd = idx.cwd || this.defaultCwd();
		try {
			const st = await stat(cwd);
			if (!st.isDirectory()) cwd = this.defaultCwd();
		} catch {
			cwd = this.defaultCwd();
		}
		return this.spawnDaemon({ cwd, sessionFile: idx.sessionFile });
	}

	/**
	 * `POST /api/sessions/:id/stop` — closes a session on either side:
	 *
	 * - `live`: asks the terminal pi to quit (`quit` internal command →
	 *   `ctx.shutdown()`) and waits for its extension connection to close.
	 * - `daemon`: stops the rpc child gracefully (stdin EOF → SIGTERM → SIGKILL).
	 */
	async stopSession(id: string): Promise<{ closed: "live" | "daemon" }> {
		const live = this.live.get(id);
		if (live) return this.closeLiveSession(live);
		const record = this.daemon.get(id);
		if (!record) {
			const idx = await this.history.getById(id);
			if (idx) throw new RegistryError("not_daemon_owned");
			throw new RegistryError("not_found");
		}
		const rpc = record.rpc;
		if (!rpc) throw new RegistryError("not_daemon_owned");
		this.clearIdleTimer(record);
		this.idleStopping.add(record);
		await rpc.stop();
		this.idleStopping.delete(record);
		if (this.daemonByRpc.get(rpc) !== undefined) {
			this.handleDaemonExit(rpc, { code: null, signal: null, expected: true });
		}
		return { closed: "daemon" };
	}

	/**
	 * Closes a `live` session by asking its terminal pi to shut down through the
	 * internal `quit` command (`ctx.shutdown()` on the pi side). The record is
	 * removed by `handleExtensionClose` when the socket actually closes; a pi that
	 * does not disconnect within `liveQuitTimeoutMs` is reported as `quit_failed`.
	 *
	 * A socket that closes before its `quit` ack is read (the pending request is
	 * failed with `disconnected` by `ConnectionImpl.failAll`) means the pi did shut
	 * down: an observed disconnect counts as success, so the user is not shown a
	 * failure for a session that is already closed.
	 */
	private async closeLiveSession(record: SessionRecord): Promise<{ closed: "live" }> {
		const conn = record.conn;
		if (!conn || conn.closed) throw new RegistryError("not_live", "session is not connected");
		const result = await this.extensionCommand(record, "quit", {});
		if (!result.ok) {
			if (result.error === "not_connected") throw new RegistryError("not_live", "session is not connected");
			// The socket may close while the ack is in flight: the pi quit, the live
			// record is gone (or the connection is closed) → the close did happen.
			if (this.liveConnectionGone(record, conn)) return { closed: "live" };
			throw new RegistryError(
				"quit_failed",
				result.error === "timeout" ? "the pi process did not acknowledge quit" : `quit failed: ${result.error ?? "error"}`,
			);
		}
		if (!(await this.waitForExtensionClose(record, conn))) {
			throw new RegistryError("quit_failed", `the pi process did not quit within ${this.liveQuitTimeoutMs}ms`);
		}
		return { closed: "live" };
	}

	/** True once a live record's connection is gone / it left `live` / the socket closed. */
	private liveConnectionGone(record: SessionRecord, conn: ExtensionConnection): boolean {
		return this.live.get(record.id) !== record || record.conn !== conn || conn.closed;
	}

	/** Waits (bounded) until a live record's connection is gone / it left `live`. */
	private async waitForExtensionClose(record: SessionRecord, conn: ExtensionConnection): Promise<boolean> {
		const closed = (): boolean => this.liveConnectionGone(record, conn);
		const deadline = Date.now() + this.liveQuitTimeoutMs;
		while (!closed() && Date.now() < deadline) {
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, 20);
				timer.unref?.();
			});
		}
		return closed();
	}

	// -----------------------------------------------------------------------
	// Auto-resume (history → daemon) / prewarm
	// -----------------------------------------------------------------------

	/** Single-flight resume: concurrent callers share one spawn. */
	private resumeOnce(id: string): Promise<{ id: string }> {
		const existing = this.resumeInFlight.get(id);
		if (existing) return existing;
		if (this.live.has(id) || this.daemon.has(id)) return Promise.resolve({ id });
		let promise: Promise<{ id: string }>;
		promise = this.resumeSession(id).finally(() => {
			if (this.resumeInFlight.get(id) === promise) this.resumeInFlight.delete(id);
		});
		this.resumeInFlight.set(id, promise);
		return promise;
	}

	/**
	 * Waits (bounded by resumeTimeoutMs) for a history session to become
	 * daemon-owned. Shared single-flight spawn; never throws for spawn failures.
	 * `pending: true` means the spawn outlived the wait but is still running in
	 * the background (the caller must not treat it as a failure).
	 */
	private async ensureDaemon(id: string): Promise<{ ok: true; id: string; pending?: boolean } | { ok: false; result: CommandResult }> {
		if (this.daemon.has(id)) return { ok: true, id };
		if (this.live.has(id)) return { ok: true, id };
		// Live in a terminal pi whose extension is momentarily disconnected: do not
		// spawn a second pi on the same session file.
		const foreign = this.findForeignLive(id);
		if (foreign) {
			this.log.info("not auto-resuming a session live in another pi process", `${id} (pid ${foreign.pid}, ${foreign.source})`);
			return { ok: false, result: liveElsewhereResult(foreign.pid) };
		}
		let timer: ReturnType<typeof setTimeout> | null = null;
		try {
			const timeout = new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new ResumeTimeoutError()), this.resumeTimeoutMs);
				timer.unref?.();
			});
			const resumed = await Promise.race([this.resumeOnce(id), timeout]);
			if (this.daemon.has(resumed.id)) return { ok: true, id: resumed.id };
			if (this.live.has(resumed.id)) return { ok: true, id: resumed.id };
			return { ok: false, result: { ok: false, error: "spawn_failed" } };
		} catch (error) {
			// The spawn itself is still running (`resumeOnce` is single-flight): report
			// the session as accepted-but-pending instead of a failure the user would
			// retry (which would deliver the message twice).
			if (error instanceof ResumeTimeoutError) return { ok: true, id, pending: true };
			if (error instanceof RegistryError) {
				if (error.code === "not_found") throw error;
				if (error.code === "already_live") {
					if (this.daemon.has(id)) return { ok: true, id };
					if (this.live.has(id)) return { ok: true, id };
					const raced = this.findForeignLive(id);
					if (raced) return { ok: false, result: liveElsewhereResult(raced.pid) };
					return { ok: false, result: { ok: false, error: "spawn_failed" } };
				}
				return { ok: false, result: { ok: false, error: "spawn_failed" } };
			}
			this.log.warn("auto-resume failed", `${id}: ${formatError(error)}`);
			return { ok: false, result: { ok: false, error: "spawn_failed" } };
		} finally {
			if (timer) clearTimeout(timer);
		}
	}

	/**
	 * `POST /api/sessions/:id/prewarm`: starts the auto-resume in the background
	 * (single-flight, idempotent) and returns immediately. `null` = unknown session.
	 * A session already live — including one live in a terminal pi whose extension is
	 * between reconnects — answers `"live"` and never spawns.
	 */
	async prewarm(id: string): Promise<"starting" | "live" | null> {
		if (this.live.has(id) || this.daemon.has(id)) return "live";
		const idx = await this.history.getById(id);
		if (!idx) return null;
		const foreign = this.findForeignLive(id);
		if (foreign) {
			this.log.info("prewarm skipped: session live in another pi process", `${id} (pid ${foreign.pid}, ${foreign.source})`);
			return "live";
		}
		if (!this.resumeInFlight.has(id)) {
			void this.resumeOnce(id).catch((error) => {
				this.log.warn("prewarm resume failed", `${id}: ${formatError(error)}`);
			});
		}
		return "starting";
	}

	// -----------------------------------------------------------------------
	// HTTP-facing queries
	// -----------------------------------------------------------------------

	async listSessions(): Promise<SessionSummary[]> {
		const historyList = await this.history.list();
		const result = new Map<string, SessionSummary>();
		for (const entry of historyList) result.set(entry.id, this.historySummary(entry));
		const liveFiles = new Set<string>();
		for (const record of this.daemon.values()) {
			this.syncDaemon(record);
			result.set(record.id, this.recordSummary(record));
			if (record.sessionFile) liveFiles.add(record.sessionFile);
		}
		for (const record of this.live.values()) {
			result.set(record.id, this.recordSummary(record));
			if (record.sessionFile) liveFiles.add(record.sessionFile);
		}
		if (liveFiles.size > 0) {
			for (const [id, summary] of [...result]) {
				if (summary.source === "history" && summary.sessionFile && liveFiles.has(summary.sessionFile)) {
					result.delete(id);
				}
			}
		}
		return [...result.values()].sort(compareSummaries);
	}

	async getSession(id: string, options: SnapshotOptions = {}): Promise<{ session: SessionSummary; snapshot: SessionSnapshot } | null> {
		const live = this.live.get(id);
		if (live) return { session: this.recordSummary(live), snapshot: this.recordSnapshot(live, options) };
		const daemon = this.daemon.get(id);
		if (daemon) {
			this.syncDaemon(daemon);
			return { session: this.recordSummary(daemon), snapshot: this.recordSnapshot(daemon, options) };
		}
		const idx = await this.history.getById(id);
		if (!idx) return null;
		const entries = await this.readHistoryBranch(idx);
		return { session: this.historySummary(idx), snapshot: this.historySnapshot(idx, entries, options) };
	}

	/** Summary only (no snapshot): used by the SSE resume path. `null` = unknown session. */
	async getSummary(id: string): Promise<SessionSummary | null> {
		const live = this.live.get(id);
		if (live) return this.recordSummary(live);
		const daemon = this.daemon.get(id);
		if (daemon) {
			this.syncDaemon(daemon);
			return this.recordSummary(daemon);
		}
		const idx = await this.history.getById(id);
		if (!idx) return null;
		return this.historySummary(idx);
	}

	/**
	 * `GET /api/sessions/:id/stream` bootstrap. With `since` (query or
	 * `Last-Event-ID`) covering the session's resume ring → `resume` (no snapshot,
	 * only the summary + the missed events). Otherwise → a fresh snapshot trimmed
	 * to `tail`. `null` = unknown session.
	 */
	async streamBootstrap(
		id: string,
		options: SnapshotOptions & { since?: string | number | null } = {},
	): Promise<StreamBootstrap | null> {
		const since = parseSince(options.since);
		if (since !== null) {
			const events = this.resumeEvents(id, since);
			if (events !== null) {
				const session = await this.getSummary(id);
				if (!session) return null;
				return { mode: "resume", session, seq: this.currentSeq(id), events };
			}
		}
		const detail = await this.getSession(id, options);
		if (!detail) return null;
		return { mode: "snapshot", session: detail.session, snapshot: detail.snapshot };
	}

	async getSnapshotForStream(id: string, options: SnapshotOptions = {}): Promise<SessionSnapshot | null> {
		const live = this.live.get(id);
		if (live) return this.recordSnapshot(live, options);
		const daemon = this.daemon.get(id);
		if (daemon) {
			this.syncDaemon(daemon);
			return this.recordSnapshot(daemon, options);
		}
		const idx = await this.history.getById(id);
		if (!idx) return null;
		const entries = await this.readHistoryBranch(idx);
		return this.historySnapshot(idx, entries, options);
	}

	private async readHistoryBranch(idx: SessionIndexEntry): Promise<unknown[]> {
		try {
			const detail = await this.history.readBranch(idx.sessionFile);
			return detail.entries;
		} catch (error) {
			this.log.warn("failed to read session branch", `${idx.sessionFile}: ${formatError(error)}`);
			return [];
		}
	}

	/**
	 * `GET /api/sessions/:id/entries`: one page of the active branch for live,
	 * daemon or history sessions. Read-only: does not bump `seq`, emit SSE,
	 * wake history/auto-resume or touch idle timers. Unknown session → null;
	 * unresolvable cursor → RegistryError("cursor_stale").
	 */
	async entriesPage(
		id: string,
		options: { before?: string | null; limit?: string | number | null } = {},
	): Promise<SessionEntriesPage | null> {
		const entries = await this.branchEntries(id);
		if (!entries) return null;
		return this.buildEntriesPageFor(id, entries, options);
	}

	/**
	 * `GET /api/sessions/:id/entries/:entryRef/full`: ONE full, untruncated entry
	 * (方案 A follow-up to the truncation marker in snapshots/pages). Read-only
	 * like `entriesPage`; no byte budget is applied because only this entry is
	 * returned. Unknown session → null; unknown ref → RegistryError("entry_not_found");
	 * serialized size above MAX_ENTRY_FULL_BYTES → RegistryError("entry_too_large").
	 */
	async entryFull(id: string, entryRef: string): Promise<SessionEntryFull | null> {
		const entries = await this.branchEntries(id);
		if (!entries) return null;
		const found = findEntryByRef(entries, entryRef);
		if (!found) throw new RegistryError("entry_not_found");
		const entryBytes = jsonByteSize(found.entry);
		if (entryBytes > MAX_ENTRY_FULL_BYTES) {
			throw new RegistryError("entry_too_large", `entry is ${entryBytes} bytes (limit ${MAX_ENTRY_FULL_BYTES})`);
		}
		return { sessionId: id, entryRef, entry: found.entry, entryBytes };
	}

	/**
	 * Active-branch entries of the session in its current source (live extension,
	 * daemon-owned child, or history file). `null` = unknown session. Read-only.
	 */
	private async branchEntries(id: string): Promise<unknown[] | null> {
		const live = this.live.get(id);
		if (live) return live.entries;
		const daemon = this.daemon.get(id);
		if (daemon) {
			this.syncDaemon(daemon);
			return daemon.entries;
		}
		const idx = await this.history.getById(id);
		if (!idx) return null;
		return this.readHistoryBranch(idx);
	}

	private buildEntriesPageFor(
		id: string,
		entries: unknown[],
		options: { before?: string | null; limit?: string | number | null },
	): SessionEntriesPage {
		const result = buildEntriesPage(entries, { sessionId: id, before: options.before, limit: options.limit });
		if (!result.ok) throw new RegistryError("cursor_stale");
		return result.page;
	}

	async modelsFor(id: string): Promise<{ models: ModelRef[] } | null> {
		const live = this.live.get(id);
		if (live) {
			if (live.models.length === 0) await this.extensionCommand(live, "get_models", {});
			return { models: [...live.models] };
		}
		const daemon = this.daemon.get(id);
		if (daemon && daemon.rpc) {
			if (daemon.rpc.models.length === 0) await this.daemonCommand(daemon, "get_models", {});
			this.syncDaemon(daemon);
			return { models: [...daemon.models] };
		}
		const idx = await this.history.getById(id);
		if (!idx) return null;
		return { models: [] };
	}

	/** `GET /api/sessions/:id/commands`: `null` = unknown session. */
	async commandsFor(id: string): Promise<{ commands: CommandInfo[] } | null> {
		const live = this.live.get(id);
		if (live) {
			const result = await this.extensionCommand(live, "get_commands", {});
			return { commands: result.ok && isRecord(result.data) ? sanitizeCommands(result.data.commands) : [] };
		}
		const daemon = this.daemon.get(id);
		if (daemon && daemon.rpc) {
			const result = await this.daemonCommand(daemon, "get_commands", {});
			return { commands: result.ok && isRecord(result.data) ? sanitizeCommands(result.data.commands) : [] };
		}
		const idx = await this.history.getById(id);
		if (!idx) return null;
		return { commands: [] };
	}

	// -----------------------------------------------------------------------
	// Commands
	// -----------------------------------------------------------------------

	/** Routes one command to a daemon-owned rpc child, guarding idle auto-stop. */
	private async daemonCommand(record: SessionRecord, command: string, fields: Record<string, unknown>): Promise<CommandResult> {
		const rpc = record.rpc;
		if (!rpc) return { ok: false, error: "not_connected" };
		record.inFlight += 1;
		this.touchIdle(record);
		try {
			this.syncDaemon(record);
			const result = await rpc.sendCommand(command, fields);
			if (this.daemon.get(record.id) === record) this.syncDaemon(record);
			return result;
		} finally {
			record.inFlight = Math.max(0, record.inFlight - 1);
			if (this.daemon.get(record.id) === record) this.touchIdle(record);
		}
	}

	async command(id: string, command: string, fields: Record<string, unknown>): Promise<CommandResult> {
		if (typeof command !== "string" || command.length === 0) return { ok: false, error: "invalid_request" };
		const live = this.live.get(id);
		if (live) return this.extensionCommand(live, command, fields);
		const daemon = this.daemon.get(id);
		if (daemon && daemon.rpc) return this.daemonCommand(daemon, command, fields);
		const idx = await this.history.getById(id);
		if (!idx) throw new RegistryError("not_found");
		if (command === "get_models") return { ok: true, data: { models: [] } };
		if (command === "get_commands") return { ok: true, data: { commands: [] } };
		if (command === "get_snapshot") return { ok: true };
		if (AUTO_RESUME_COMMANDS.has(command)) {
			const resumed = await this.ensureDaemon(id);
			if (!resumed.ok) return resumed.result;
			if (resumed.pending) {
				// The resumed pi has not answered yet: forward the command as soon as it
				// does (single-flight resume, one spawn) so the message is not lost.
				void this.forwardAfterResume(id, command, fields);
				return { ok: true, data: { disposition: "pending" } };
			}
			const target = this.daemon.get(resumed.id);
			if (target && target.rpc) return this.daemonCommand(target, command, fields);
			const extension = this.live.get(resumed.id);
			if (extension) return this.extensionCommand(extension, command, fields);
			return { ok: false, error: "spawn_failed" };
		}
		throw new RegistryError("not_live");
	}

	/**
	 * Forwards a command whose auto-resume outlived `resumeTimeoutMs`. The caller
	 * already answered `disposition:"pending"`; this is best effort and only logs.
	 */
	private async forwardAfterResume(id: string, command: string, fields: Record<string, unknown>): Promise<void> {
		try {
			const resumed = await this.resumeOnce(id);
			const target = this.daemon.get(resumed.id);
			if (target && target.rpc) {
				await this.daemonCommand(target, command, fields);
				return;
			}
			const extension = this.live.get(resumed.id);
			if (extension) {
				await this.extensionCommand(extension, command, fields);
				return;
			}
			this.log.warn("pending command dropped", `${id}: session not available after resume`);
		} catch (error) {
			this.log.warn("pending command failed", `${id}: ${formatError(error)}`);
		}
	}

	private async extensionCommand(record: SessionRecord, command: string, fields: Record<string, unknown>): Promise<CommandResult> {
		const conn = record.conn;
		if (!conn || conn.closed) return { ok: false, error: "not_connected" };
		const payload: Record<string, unknown> & { type: string; id: string; sessionId: string } = {
			type: command,
			id: this.nextCommandId(),
			sessionId: record.id,
		};
		switch (command) {
			case "prompt": {
				if (typeof fields.text !== "string") return { ok: false, error: "invalid_request" };
				payload.text = fields.text;
				if (fields.images !== undefined) {
					if (!Array.isArray(fields.images)) return { ok: false, error: "invalid_request" };
					payload.images = fields.images;
				}
				if (fields.deliverAs !== undefined) {
					if (!isDeliverAs(fields.deliverAs)) return { ok: false, error: "invalid_request" };
					payload.deliverAs = fields.deliverAs;
				}
				if (fields.expandPromptTemplates === true) payload.expandPromptTemplates = true;
				break;
			}
			case "abort":
			case "get_snapshot":
			case "get_models":
			case "get_commands":
			case "new_session":
			case "reload":
			case "quit":
			case "ping":
				break;
			case "set_model": {
				if (typeof fields.provider !== "string" || fields.provider.length === 0 || typeof fields.modelId !== "string" || fields.modelId.length === 0) {
					return { ok: false, error: "invalid_request" };
				}
				payload.provider = fields.provider;
				payload.modelId = fields.modelId;
				break;
			}
			case "set_thinking": {
				if (typeof fields.level !== "string" || fields.level.length === 0) return { ok: false, error: "invalid_request" };
				payload.level = fields.level;
				break;
			}
			case "set_session_name": {
				if (typeof fields.name !== "string" || fields.name.trim().length === 0) return { ok: false, error: "invalid_request" };
				payload.name = fields.name.trim();
				break;
			}
			case "compact": {
				if (fields.customInstructions !== undefined && typeof fields.customInstructions !== "string") {
					return { ok: false, error: "invalid_request" };
				}
				if (typeof fields.customInstructions === "string") payload.customInstructions = fields.customInstructions;
				break;
			}
			default:
				return { ok: false, error: "unknown_command" };
		}
		const timeoutMs =
			command === "compact" ? this.timeouts.compactMs : command === "prompt" ? this.timeouts.promptMs : this.timeouts.defaultMs;
		const result = await conn.request(payload, timeoutMs);
		// pi answers `prompt` only after its preflight succeeds; a missing
		// acknowledgement means the request timed out, not that the message was
		// lost — the extension already handed it to pi. Report it as accepted but
		// pending so the browser does not show "Send failed" and retry.
		if (command === "prompt" && !result.ok && result.error === "timeout") {
			this.log.warn("prompt command timed out; reporting pending", record.id);
			return { ok: true, data: { disposition: "pending" } };
		}
		if (command === "get_models" && result.ok && isRecord(result.data) && this.live.get(record.id) === record) {
			record.models = sanitizeModels(result.data.models);
		}
		if (command === "get_commands" && result.ok && isRecord(result.data)) {
			return { ok: true, data: { commands: sanitizeCommands(result.data.commands) } };
		}
		return result;
	}

	// -----------------------------------------------------------------------
	// Shutdown
	// -----------------------------------------------------------------------

	async shutdown(): Promise<void> {
		for (const record of [...this.idleTimers.keys()]) this.clearIdleTimer(record);
		const rpcs = [...this.daemon.values()].map((record) => record.rpc).filter((rpc): rpc is DaemonSessionLike => rpc !== undefined);
		await Promise.all(
			rpcs.map(async (rpc) => {
				try {
					await rpc.stop();
				} catch (error) {
					this.log.debug("rpc stop failed during shutdown", formatError(error));
				}
			}),
		);
		for (const id of [...this.subscribers.keys()]) this.closeSubscribers(id);
		this.resumeBuffers.clear();
		this.resumeBarriers.clear();
	}
}

export function compareSummaries(a: SessionSummary, b: SessionSummary): number {
	const aBusy = a.state === "busy" ? 0 : 1;
	const bBusy = b.state === "busy" ? 0 : 1;
	if (aBusy !== bBusy) return aBusy - bBusy;
	const at = Date.parse(a.updatedAt);
	const bt = Date.parse(b.updatedAt);
	const aTime = Number.isNaN(at) ? 0 : at;
	const bTime = Number.isNaN(bt) ? 0 : bt;
	if (aTime !== bTime) return bTime - aTime;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Tail-window + full-branch usage fields shared by every server-built snapshot. */
function snapshotEntryFields(
	entries: unknown[],
	tail?: string | number | null,
): Required<Pick<SessionSnapshot, "entries" | "entriesTruncated" | "entriesBefore" | "entriesStart" | "entryCount" | "usage">> {
	const window = sliceTailWindow(entries, normalizeSnapshotTail(tail));
	return {
		entries: window.entries,
		entriesTruncated: window.entriesTruncated,
		entriesBefore: window.entriesBefore,
		entriesStart: window.entriesStart,
		entryCount: window.entryCount,
		usage: summarizeUsage(entries),
	};
}

/** Raw `since` query value / `Last-Event-ID` header → non-negative integer seq, else null. */
export function parseSince(raw: unknown): number | null {
	let value: number;
	if (typeof raw === "number") value = raw;
	else if (typeof raw === "string" && raw.trim().length > 0) value = Number(raw.trim());
	else return null;
	if (!Number.isFinite(value)) return null;
	const int = Math.trunc(value);
	return int >= 0 ? int : null;
}

function lastEntryId(entries: unknown[]): string | null {
	for (let i = entries.length - 1; i >= 0; i -= 1) {
		const entry = entries[i];
		if (isRecord(entry) && typeof entry.id === "string" && entry.id.length > 0) return entry.id;
	}
	return null;
}
