/**
 * Live session registry: one record per pi CLI process whose pi-web extension is
 * connected to the daemon's UDS (`source:"live"`), shaped into the
 * WEB_PROTOCOL.md `SessionSummary` / `SessionSnapshot` shapes, with monotonic
 * per-session `seq` numbers and SSE fan-out.
 *
 * A session that is not connected to this daemon is simply absent from the
 * registry: there is no daemon-owned rpc child and no on-disk history browsing
 * (see WEB_PROTOCOL.md, "CLI Live only").
 *
 * The registry also owns the tmux CLI launcher flow: `startCli` / `importSession`
 * open a window in the shared tmux session `pi-web`, show a `source:"starting"`
 * placeholder while waiting for that pi's extension `hello` (matched by
 * `hello.launchToken`), and `resumeInto` switches a live CLI to another session
 * file through the `switch_session` command + `hello.handoff`.
 */

import { randomBytes } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { formatError, type LoggerLike } from "./log.ts";
import { HistoryIndex, type SessionIndexEntry } from "./history.ts";
import {
	buildEntriesPage,
	encodeEntryCursor,
	findEntryByRef,
	jsonByteSize,
	normalizeSnapshotTail,
	sliceTailWindow,
	summarizeUsage,
	truncateEntryText,
} from "./entries.ts";
import type { ExtensionConnection, ExtensionEvent, ExtensionHello, ExtensionSnapshot } from "./extension-server.ts";
import { findForeignLiveSession, type ForeignLiveSession } from "./session-presence.ts";
import {
	DEFAULT_LAUNCH_TIMEOUT_MS,
	DEFAULT_WINDOW_ALIVE_TIMEOUT_MS,
	CliLaunchError,
	TmuxCliLauncher,
	cliLaunchEnv,
	pollLaunch,
	type CliLaunchHandle,
	type CliLauncher,
} from "./cli-launcher.ts";
import {
	checkCliCwd,
	homeDirectory,
	isPathInside,
	realPathOrResolved,
	resolveCliCwdRoots,
	resolvePiBin,
	resolveSocketPath,
	type CliCwdRoots,
} from "./paths.ts";
import {
	COMPACT_COMMAND_TIMEOUT_MS,
	DEFAULT_COMMAND_TIMEOUT_MS,
	MAX_ENTRY_FULL_BYTES,
	MODELS_COMMAND_TIMEOUT_MS,
	PROMPT_COMMAND_TIMEOUT_MS,
	STREAM_RESUME_MAX_BYTES,
	STREAM_RESUME_MAX_EVENTS,
	boundToolPartial,
	countMessages,
	emptyQueue,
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
	sanitizeQueue,
	type CommandInfo,
	type CommandResult,
	type CompactionInfo,
	type ContextUsage,
	type ModelRef,
	type SequencedWireEvent,
	type SessionEntriesPage,
	type SessionEntryFull,
	type SessionQueue,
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
	| "quit_failed"
	| "cursor_stale"
	| "invalid_cwd"
	| "cwd_not_allowed"
	| "tmux_unavailable"
	| "launch_failed"
	| "launch_timeout"
	| "window_died"
	| "already_live"
	| "switch_failed";

export class RegistryError extends Error {
	readonly code: RegistryErrorCode;
	/** Structured extras merged into the HTTP error body (e.g. `{ pid }` for `already_live`). */
	readonly data: Record<string, unknown>;
	constructor(code: RegistryErrorCode, message?: string, data: Record<string, unknown> = {}) {
		super(message ?? code);
		this.name = "RegistryError";
		this.code = code;
		this.data = data;
	}
}

export interface CommandTimeouts {
	defaultMs?: number;
	compactMs?: number;
	modelsMs?: number;
	promptMs?: number;
}

export interface SessionRegistryOptions {
	/**
	 * On-disk session index. Only used to enrich a live record (title preview,
	 * message count, createdAt) from its session file until the extension's first
	 * snapshot arrives.
	 */
	history: HistoryIndex;
	log: LoggerLike;
	now?: () => number;
	env?: NodeJS.ProcessEnv;
	commandTimeouts?: CommandTimeouts;
	/** Max wait for a live extension to disconnect after `quit` (default 5000ms). */
	liveQuitTimeoutMs?: number;
	/**
	 * Test hook: replace the "session is live in another pi process" probe. The
	 * second argument holds pids to ignore (e.g. a freshly started CLI process).
	 */
	findForeignLive?: (id: string, excludePids: ReadonlySet<number>) => ForeignLiveSession | null;
	/** tmux CLI launcher; default = a `TmuxCliLauncher` for this daemon's socket and `resolvePiBin(env)`. */
	cliLauncher?: CliLauncher;
	/** Daemon socket path exported as `PI_WEB_SOCKET` into launched CLIs (default `resolveSocketPath(env)`). */
	socketPath?: string;
	/** Max wait for a freshly launched pi's extension `hello` (default 15000ms). */
	launchTimeoutMs?: number;
	/** How long a new tmux window must survive before waiting for `hello` (default 1000ms). */
	windowAliveTimeoutMs?: number;
	/** Max wait for the `switch_session` handoff (default 15000ms). */
	switchTimeoutMs?: number;
	/** Directories a launched CLI may start in (default `resolveCliCwdRoots(env)`). */
	cwdRoots?: CliCwdRoots;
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
	/** Pending steer/follow-up mirror from the extension (display only). */
	queue: SessionQueue;
	conn?: ExtensionConnection;
	syntheticSeq: number;
}

/** How long a live terminal pi gets to disconnect after being asked to `quit`. */
const DEFAULT_LIVE_QUIT_TIMEOUT_MS = 5_000;
/** How long the `switch_session` handoff may take before `switch_failed`. */
const DEFAULT_SWITCH_TIMEOUT_MS = 15_000;
/**
 * Same-session `POST /api/sessions/:id/focus` calls within this window are
 * deduplicated into one `web_focus` notification (double clicks, duplicate
 * calls); a later click is another sign of attention and is sent again.
 */
export const WEB_FOCUS_DEDUPE_MS = 500;
/** Default page size for `GET /api/sessions/importable?limit=`. */
export const DEFAULT_IMPORTABLE_LIMIT = 50;
/** Hard cap for `GET /api/sessions/importable?limit=`. */
export const MAX_IMPORTABLE_LIMIT = 200;

/** Bounds of the live-truncated full-entry fallback used by `entryFull`. */
const MAX_FULL_FALLBACK_ENTRIES = 32;
const MAX_FULL_FALLBACK_BYTES = 8 * 1024 * 1024;

/** One row of `GET /api/sessions/importable` (metadata only, never message content). */
export interface ImportableSession {
	id: string;
	sessionFile: string;
	cwd: string;
	title: string;
	messageCount: number;
	createdAt: string;
	updatedAt: string;
	size: number;
	/** Live in this daemon right now. */
	live: boolean;
	/** pid of the live session when it is connected to this daemon. */
	pid?: number;
	/** Another pi process holds this session (pi-status / pi-telecom presence). */
	foreign?: { pid: number };
}

/** Result of `importSession` / `resumeInto`: `already` = nothing had to be started/switched. */
export interface LaunchSessionResult {
	already: boolean;
	session: SessionSummary;
}

/**
 * A launch the registry is waiting for: the `starting` placeholder shown in
 * `GET /api/sessions` until the launched pi's extension `hello` (matched by
 * `hello.launchToken`, else by session file) arrives.
 */
interface StartingLaunch {
	launchToken: string;
	label: string;
	cwd: string;
	startedAt: string;
	/** tmux window target, known once the launcher returned. */
	target: string | null;
	sessionFile: string | null;
	/** Session id this launch is expected to resume (import only). */
	expectedId: string | null;
	title: string | null;
	helloId: string | null;
	settle: ((outcome: { ok: true; id: string } | { ok: false; error: "launch_timeout" }) => void) | null;
	/**
	 * The whole launch (spawn → window alive → hello). A second import for the
	 * same session awaits this instead of spawning a second pi on the same file.
	 */
	done: Promise<string> | null;
}

export class SessionRegistry {
	private readonly log: LoggerLike;
	private readonly now: () => number;
	private readonly history: HistoryIndex;
	private readonly env: NodeJS.ProcessEnv;
	private readonly timeouts: Required<CommandTimeouts>;
	private readonly liveQuitTimeoutMs: number;
	private readonly foreignLiveProbe: (id: string, excludePids: ReadonlySet<number>) => ForeignLiveSession | null;
	private readonly cliLauncher: CliLauncher;
	private readonly socketPath: string;
	private readonly launchTimeoutMs: number;
	private readonly windowAliveTimeoutMs: number;
	private readonly switchTimeoutMs: number;
	private readonly cwdRoots: CliCwdRoots;
	private readonly live = new Map<string, SessionRecord>();
	/** In-flight CLI launches, keyed by launch token (shown as `source: "starting"`). */
	private readonly starting = new Map<string, StartingLaunch>();
	/** Waiters for `hello.handoff.previousSessionId` → new session id (`resumeInto`). */
	private readonly handoffWaiters = new Map<string, Set<(newId: string) => void>>();
	/** In-flight `resumeInto` switches, keyed by the target session id (one waiter per target). */
	private readonly resumeInflight = new Map<string, { id: string; promise: Promise<SessionSummary> }>();
	/**
	 * The same in-flight switches, keyed by the **session id** being switched to: two
	 * live targets must never run `switch_session` on the same session file at once
	 * (both pi processes would open it; the registry can only keep one of them).
	 */
	private readonly resumeByIdInflight = new Map<string, { target: string; promise: Promise<SessionSummary> }>();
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
	/**
	 * Bounded (32 entries / 8 MiB) copies of entries that were capped on a LIVE
	 * `message_end`. `entryFull` falls back to these when a structural snapshot
	 * replaced `record.entries` before the browser expanded the entry (the
	 * synthetic `w<N>` entry is gone by then, but its `entryRef` is still live in
	 * the browser's tool card).
	 */
	private readonly fullFallbacks = new Map<string, { entry: unknown; bytes: number }>();
	private fullFallbackBytes = 0;
	private cmdSeq = 0;
	/**
	 * The session the browser UI is looking at (`POST /api/sessions/:id/focus`),
	 * or null. Process-wide: last interaction wins, there is one human. Kept
	 * across `handleExtensionClose` so a pi that reloads and reconnects can still
	 * be blurred when the browser moves away.
	 */
	private webFocusSessionId: string | null = null;
	private webFocusAt = 0;

	constructor(options: SessionRegistryOptions) {
		this.log = options.log;
		this.now = options.now ?? Date.now;
		this.history = options.history;
		this.env = options.env ?? process.env;
		this.timeouts = {
			defaultMs: options.commandTimeouts?.defaultMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
			compactMs: options.commandTimeouts?.compactMs ?? COMPACT_COMMAND_TIMEOUT_MS,
			modelsMs: options.commandTimeouts?.modelsMs ?? MODELS_COMMAND_TIMEOUT_MS,
			promptMs: options.commandTimeouts?.promptMs ?? PROMPT_COMMAND_TIMEOUT_MS,
		};
		this.liveQuitTimeoutMs = options.liveQuitTimeoutMs ?? DEFAULT_LIVE_QUIT_TIMEOUT_MS;
		this.foreignLiveProbe =
			options.findForeignLive ?? ((id, excludePids) => findForeignLiveSession(id, { env: this.env, excludePids }));
		this.socketPath = options.socketPath ?? resolveSocketPath(this.env);
		this.launchTimeoutMs = options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
		this.windowAliveTimeoutMs = options.windowAliveTimeoutMs ?? DEFAULT_WINDOW_ALIVE_TIMEOUT_MS;
		this.switchTimeoutMs = options.switchTimeoutMs ?? DEFAULT_SWITCH_TIMEOUT_MS;
		this.cwdRoots = options.cwdRoots ?? resolveCliCwdRoots(this.env);
		this.cliLauncher =
			options.cliLauncher ??
			new TmuxCliLauncher({
				socketPath: this.socketPath,
				piBin: resolvePiBin(this.env),
				log: this.log,
			});
	}

	/**
	 * Is this session live in another pi process (a terminal pi whose extension is
	 * momentarily disconnected)? The registry itself is live-only, so the CLI
	 * launcher / import routes use this to refuse starting a second pi on a
	 * session file that is already open elsewhere.
	 */
	findForeignLive(id: string, extraPids: Array<number | null> = []): ForeignLiveSession | null {
		const excludePids = new Set<number>();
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
		return () => {
			const current = this.subscribers.get(id);
			if (!current) return;
			current.delete(subscriber);
			if (current.size === 0) this.subscribers.delete(id);
		};
	}

	subscriberCount(id: string): number {
		return this.subscribers.get(id)?.size ?? 0;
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
	 * `seq`: structural snapshots (extension hello/tree/compact/request) all
	 * broadcast a fresh snapshot at the current seq. A reconnecting client whose
	 * watermark is at or below that seq cannot prove its cached structure is
	 * current (compaction shrinks the branch, a tree switch rewrites it), so the
	 * resume ring is dropped and a barrier is recorded: `resumeEvents()` then falls
	 * back to a full snapshot.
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
		// Only a connected session keeps an authoritative event ring.
		if (!this.live.has(id)) return null;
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
			source: "live",
			live: true,
			state: record.state,
			compaction: record.compaction,
			owner: "cli",
			model: record.model,
			thinkingLevel: record.thinkingLevel,
			contextUsage: record.contextUsage,
			// a live record carries no error: an unexpected exit cannot be observed any more
			error: null,
		};
		if (record.pid !== null) summary.pid = record.pid;
		return summary;
	}

	private recordSnapshot(record: SessionRecord, options: SnapshotOptions = {}): SessionSnapshot {
		return {
			id: record.id,
			source: "live",
			state: record.state,
			compaction: record.compaction,
			model: record.model,
			thinkingLevel: record.thinkingLevel,
			contextUsage: record.contextUsage,
			title: this.displayTitle(record),
			cwd: record.cwd,
			sessionFile: record.sessionFile,
			live: true,
			owner: "cli",
			seq: this.currentSeq(record.id),
			...snapshotEntryFields(record.entries, options.tail),
			streaming: record.streaming ? { ...record.streaming } : null,
			queue: { steering: [...record.queue.steering], followUp: [...record.queue.followUp] },
			models: [...record.models],
		};
	}

	// -----------------------------------------------------------------------
	// Extension connection handlers
	// -----------------------------------------------------------------------

	handleHello(conn: ExtensionConnection, hello: ExtensionHello): void {
		const id = hello.session.sessionId;
		const nowIso = new Date(this.now()).toISOString();
		const previousId =
			hello.handoff && hello.handoff.previousSessionId && hello.handoff.previousSessionId !== id
				? hello.handoff.previousSessionId
				: null;
		if (previousId) this.handleHandoff(previousId, id, hello.handoff?.reason ?? "new");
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
			queue: existing?.queue ?? emptyQueue(),
			conn,
			syntheticSeq: existing?.syntheticSeq ?? 0,
		};
		this.live.set(id, record);
		this.log.info("extension session connected", `${id} (${hello.client.name} ${hello.client.version}, pid ${hello.session.pid || "?"})`);
		this.emitSessionUpdate(id, this.recordSummary(record));
		void this.fetchModelsForExtension(record);
		if (!hist) void this.hydrateFromHistory(record);
		if (previousId) this.resolveHandoffs(previousId, id);
		this.settleStarting(hello, id);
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

	private handleHandoff(previousId: string, newId: string, reason: string): void {
		const prev = this.live.get(previousId);
		if (prev) {
			this.live.delete(previousId);
			const prevConn = prev.conn;
			prev.conn = undefined;
			try {
				prevConn?.destroy();
			} catch {
				// ignore
			}
		}
		this.log.info("session handoff", `${previousId} → ${newId} (${reason})`);
		this.dropFullFallbacks(previousId);
		this.broadcast(previousId, "handoff", { previousSessionId: previousId, sessionId: newId, reason });
		this.closeSubscribers(previousId);
		this.dropResumeBuffer(previousId);
		if (this.webFocusSessionId === previousId) {
			this.webFocusSessionId = null;
			this.webFocusAt = 0;
		}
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
		record.queue = sanitizeQueue(snapshot.queue);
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
		this.dropFullFallbacks(id);
		this.log.info("extension session disconnected", id);
		// Subscribers stay attached (a pi that reloads reconnects with the same
		// session id); the ring is dropped so the next bootstrap is a snapshot.
		this.dropResumeBuffer(id);
	}

	private processWireEvent(record: SessionRecord, raw: Record<string, unknown>): void {
		const normalized = this.applyWireEvent(record, raw);
		if (!normalized) return;
		this.broadcastWireEvent(record, normalized);
		if (normalized.type === "state" || normalized.type === "message_end") {
			this.emitSessionUpdate(record.id, this.recordSummary(record));
		}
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
				// 方案 A on the wire only: `record.entries` keeps the full text (that is what
				// `/entries` and `/entries/:entryRef/full` read), while the live SSE frame is
				// capped exactly like a snapshot/page entry and carries the same marker.
				const shaped = truncateEntryText(entry, encodeEntryCursor(entry, record.entries.length - 1));
				const event: WireEvent = { type: "message_end", sessionId, message };
				if (isRecord(shaped) && shaped.truncated === true) {
					event.message = shaped.message;
					event.truncated = true;
					event.originalBytes = shaped.originalBytes;
					event.keptBytes = shaped.keptBytes;
					event.entryRef = shaped.entryRef;
					if (typeof shaped.entryRef === "string") this.rememberFullFallback(sessionId, shaped.entryRef, entry);
				}
				return event;
			}
			case "queue": {
				if (!Array.isArray(raw.steering) && !Array.isArray(raw.followUp)) return null;
				record.queue = sanitizeQueue(raw);
				record.updatedAt = nowIso;
				return { type: "queue", sessionId, steering: [...record.queue.steering], followUp: [...record.queue.followUp] };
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
	// Closing a live session
	// -----------------------------------------------------------------------

	/**
	 * Closes a live session by asking its terminal pi to quit (`quit` internal
	 * command → `ctx.shutdown()`). The record is removed by `handleExtensionClose`
	 * when the socket actually closes; a pi that does not disconnect within
	 * `liveQuitTimeoutMs` is reported as `quit_failed`.
	 */
	async stopSession(id: string): Promise<{ closed: "live" }> {
		const live = this.live.get(id);
		if (!live) throw new RegistryError("not_found");
		return this.closeLiveSession(live);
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
	// CLI launcher (tmux) + import (CLI Live only)
	// -----------------------------------------------------------------------

	/** `POST /api/sessions/:id/close`: asks a live terminal pi to quit (`ctx.shutdown()`). */
	async closeSession(id: string): Promise<{ closed: "live" }> {
		return this.stopSession(id);
	}

	/** `POST /api/cli { cwd }`: starts a new pi CLI/TUI window in `cwd` inside tmux session `pi-web`. */
	async startCli(fields: { cwd?: unknown } = {}): Promise<SessionSummary> {
		const cwd = this.resolveLaunchCwd(typeof fields.cwd === "string" ? fields.cwd : "");
		const id = await this.launchCliWindow({ cwd, sessionFile: null, expectedId: null, title: null });
		const summary = await this.getSummary(id);
		if (!summary) throw new RegistryError("launch_failed", "the launched pi connected but is already gone");
		return summary;
	}

	/**
	 * `POST /api/sessions/import { id }`: resumes an on-disk session file in a new
	 * tmux CLI window (`pi --session <file>`). A session already connected to this
	 * daemon is returned as-is (`already: true`); a session held by another pi
	 * process is refused with `already_live` (+ its pid). A second import arriving
	 * while the first one is still launching (concurrent double-click) coalesces
	 * onto that launch: exactly one pi is spawned and the later caller gets
	 * `already: true` with the same session.
	 */
	async importSession(fields: { id?: unknown } = {}): Promise<LaunchSessionResult> {
		const id = typeof fields.id === "string" ? fields.id.trim() : "";
		if (!isSafeSessionId(id)) throw new RegistryError("not_found", "unknown session id");
		const live = this.live.get(id);
		if (live) return { already: true, session: this.recordSummary(live) };
		const foreign = this.findForeignLive(id);
		if (foreign) {
			throw new RegistryError("already_live", `session ${id} is already live in pi pid ${foreign.pid}`, { pid: foreign.pid });
		}
		const entry = await this.history.getById(id);
		if (!entry) throw new RegistryError("not_found", `no session file for ${id}`);
		const sessionFile = this.checkSessionFile(entry.sessionFile);
		// Re-check after the async history lookup: another request may have made
		// this session live (or started launching it) while we awaited the index.
		const liveNow = this.live.get(id);
		if (liveNow) return { already: true, session: this.recordSummary(liveNow) };
		const inflight = this.findStartingForTarget({ id, sessionFile });
		if (inflight?.done) {
			const sessionId = await inflight.done;
			const summary = await this.getSummary(sessionId);
			if (!summary) throw new RegistryError("launch_failed", "the imported pi connected but is already gone");
			return { already: true, session: summary };
		}
		const cwd = this.resolveImportCwd(entry.cwd);
		const sessionId = await this.launchCliWindow({ cwd, sessionFile, expectedId: id, title: entry.title });
		const summary = await this.getSummary(sessionId);
		if (!summary) throw new RegistryError("launch_failed", "the imported pi connected but is already gone");
		return { already: false, session: summary };
	}

	/**
	 * `POST /api/sessions/:id/resume-into { target }`: switches the live CLI
	 * `target` to session `id` through the `switch_session` extension command
	 * (`ctx.switchSession(file)` in the terminal pi). The switch ends in a
	 * `hello.handoff` that moves the live record to the new session id.
	 * Exactly one handoff waiter is registered per target: a second call for the
	 * same target while a switch is in flight joins that switch instead of
	 * registering another waiter (a call asking for a different session is
	 * refused with `switch_failed`).
	 * The same holds for the session id: while another live target is switching to
	 * `id`, the call waits for that switch and then takes the normal path — by
	 * then `id` is live, so the caller gets `already_live` (exactly like a request
	 * that arrived after the switch finished). One session file is never opened by
	 * two pi processes.
	 */
	async resumeInto(fields: { id?: unknown; target?: unknown } = {}): Promise<LaunchSessionResult> {
		const id = typeof fields.id === "string" ? fields.id.trim() : "";
		const target = typeof fields.target === "string" ? fields.target.trim() : "";
		if (!isSafeSessionId(id)) throw new RegistryError("not_found", "unknown session id");
		// Another live target is already switching to this session file: wait for it
		// to settle before looking at our own target, so only one `switch_session`
		// is ever sent for `id` (a same-target duplicate skips the wait and joins
		// through `resumeInflight` below).
		const switching = this.resumeByIdInflight.get(id);
		if (switching && switching.target !== target) {
			// A failed switch leaves the id free: fall through and try our own.
			await switching.promise.then(
				() => undefined,
				() => undefined,
			);
		}
		const targetRecord = target.length > 0 ? this.live.get(target) : undefined;
		if (!targetRecord) throw new RegistryError("not_live", `session ${target || "(none)"} is not live`);
		if (!targetRecord.conn || targetRecord.conn.closed) throw new RegistryError("not_live", `session ${target} is not connected`);
		if (target === id) return { already: true, session: this.recordSummary(targetRecord) };
		const otherLive = this.live.get(id);
		if (otherLive) {
			const pid = otherLive.pid ?? null;
			throw new RegistryError("already_live", `session ${id} is already live${pid ? ` in pi pid ${pid}` : ""}`, pid ? { pid } : {});
		}
		const foreign = this.findForeignLive(id);
		if (foreign) {
			throw new RegistryError("already_live", `session ${id} is already live in pi pid ${foreign.pid}`, { pid: foreign.pid });
		}
		const entry = await this.history.getById(id);
		if (!entry) throw new RegistryError("not_found", `no session file for ${id}`);
		const file = this.checkSessionFile(entry.sessionFile);

		const inflight = this.resumeInflight.get(target);
		if (inflight) {
			if (inflight.id !== id) {
				throw new RegistryError("switch_failed", `session ${target} is already switching to ${inflight.id}`);
			}
			return { already: true, session: await inflight.promise };
		}
		const promise = this.switchInto(target, targetRecord, file);
		this.resumeInflight.set(target, { id, promise });
		this.resumeByIdInflight.set(id, { target, promise });
		try {
			return { already: false, session: await promise };
		} finally {
			if (this.resumeInflight.get(target)?.promise === promise) this.resumeInflight.delete(target);
			if (this.resumeByIdInflight.get(id)?.promise === promise) this.resumeByIdInflight.delete(id);
		}
	}

	/**
	 * The `switch_session` command + handoff wait for one live target. Callers go
	 * through `resumeInto`, which guarantees this runs once per target at a time.
	 */
	private async switchInto(target: string, targetRecord: SessionRecord, file: string): Promise<SessionSummary> {
		// Start waiting BEFORE sending: a fast switch must not be missed.
		const handoff = this.waitForHandoff(target, this.switchTimeoutMs);
		let result: CommandResult;
		try {
			result = await this.extensionCommand(targetRecord, "switch_session", { file });
		} catch (error) {
			handoff.cancel();
			throw error;
		}
		if (!result.ok) {
			handoff.cancel();
			const message = commandResultMessage(result);
			if (result.error === "not_live" || result.error === "not_connected") {
				throw new RegistryError("not_live", `session ${target} is not connected`);
			}
			if (result.error === "not_found") {
				throw new RegistryError("not_found", message ?? `session file is not available in the terminal pi: ${file}`);
			}
			throw new RegistryError("switch_failed", message ?? `switch failed: ${result.error ?? "error"}`);
		}
		const newId = await handoff.promise;
		if (!newId) {
			throw new RegistryError("switch_failed", `the pi process did not switch sessions within ${this.switchTimeoutMs}ms`);
		}
		const summary = await this.getSummary(newId);
		if (!summary) throw new RegistryError("switch_failed", "the switched session is already gone");
		return summary;
	}

	/** `GET /api/sessions/importable?q=&limit=`: on-disk session metadata, `updatedAt` desc. */
	async listImportable(options: { q?: string | null; limit?: string | number | null } = {}): Promise<ImportableSession[]> {
		const all = await this.history.list();
		const q = typeof options.q === "string" ? options.q.trim().toLowerCase() : "";
		const limit = parseImportableLimit(options.limit);
		const filtered = q.length === 0 ? all.slice() : all.filter((entry) => importableMatches(entry, q));
		filtered.sort(compareImportable);
		const out: ImportableSession[] = [];
		for (const entry of filtered) {
			if (out.length >= limit) break;
			out.push(this.importableRow(entry));
		}
		return out;
	}

	private importableRow(entry: SessionIndexEntry): ImportableSession {
		const live = this.live.get(entry.id);
		const row: ImportableSession = {
			id: entry.id,
			sessionFile: entry.sessionFile,
			cwd: entry.cwd,
			title: entry.title,
			messageCount: entry.messageCount,
			createdAt: entry.createdAt,
			updatedAt: entry.updatedAt,
			size: entry.size,
			live: live !== undefined,
		};
		if (live) {
			if (typeof live.pid === "number") row.pid = live.pid;
		} else {
			const foreign = this.findForeignLive(entry.id);
			if (foreign) row.foreign = { pid: foreign.pid };
		}
		return row;
	}

	/** cwd policy for `POST /api/cli` (structured `invalid_cwd` / `cwd_not_allowed`). */
	private resolveLaunchCwd(raw: unknown): string {
		const check = checkCliCwd(raw, { roots: this.cwdRoots, env: this.env });
		if (!check.ok) throw new RegistryError(check.code, check.message);
		return check.cwd;
	}

	/**
	 * Implicit cwd of an import: the session header's cwd when it exists and is
	 * allowed, `$HOME` when it is empty/gone, and `cwd_not_allowed` when it exists
	 * outside the allowed roots (never a silent fallback for a policy refusal).
	 */
	private resolveImportCwd(recordedCwd: string): string {
		const home = homeDirectory(this.env);
		const candidate = typeof recordedCwd === "string" ? recordedCwd.trim() : "";
		if (candidate.length === 0) return this.resolveLaunchCwd(home);
		const check = checkCliCwd(candidate, { roots: this.cwdRoots, env: this.env });
		if (check.ok) return check.cwd;
		if (check.code === "cwd_not_allowed") throw new RegistryError("cwd_not_allowed", check.message);
		return this.resolveLaunchCwd(home);
	}

	/** The session file must be a readable file inside the sessions root (realpath). */
	private checkSessionFile(file: string): string {
		let real: string;
		try {
			if (!statSync(file).isFile()) throw new Error("not a file");
			real = realpathSync(file);
		} catch {
			throw new RegistryError("not_found", `session file is not readable: ${file}`);
		}
		const root = realPathOrResolved(this.history.sessionRoot);
		if (!isPathInside(root, real)) throw new RegistryError("not_found", `session file is outside the sessions root: ${file}`);
		return real;
	}

	/**
	 * Launches one tmux CLI window and waits for its extension `hello`: first the
	 * window has to survive `windowAliveTimeoutMs` (`window_died`), then the hello
	 * has to arrive within `launchTimeoutMs` (`launch_timeout`, window killed).
	 * The `starting` placeholder lives for the whole wait, and its `done` promise
	 * lets a duplicate import join this launch instead of spawning a second pi.
	 */
	private launchCliWindow(plan: {
		cwd: string;
		sessionFile: string | null;
		expectedId: string | null;
		title: string | null;
	}): Promise<string> {
		const launchToken = randomBytes(12).toString("hex");
		const label = `cli-${launchToken.slice(0, 8)}`;
		const starting: StartingLaunch = {
			launchToken,
			label,
			cwd: plan.cwd,
			startedAt: new Date(this.now()).toISOString(),
			target: null,
			sessionFile: plan.sessionFile,
			expectedId: plan.expectedId,
			title: plan.title,
			helloId: null,
			settle: null,
			done: null,
		};
		this.starting.set(launchToken, starting);
		const done = this.runLaunchWindow(starting, label);
		starting.done = done;
		return done;
	}

	private async runLaunchWindow(starting: StartingLaunch, label: string): Promise<string> {
		const launchToken = starting.launchToken;
		try {
			let handle: CliLaunchHandle;
			try {
				handle = this.cliLauncher.launch({
					label,
					cwd: starting.cwd,
					env: cliLaunchEnv({ socketPath: this.socketPath, launchToken }),
					sessionFile: starting.sessionFile,
					name: null,
				});
			} catch (error) {
				if (error instanceof CliLaunchError) {
					throw new RegistryError(
						error.code === "tmux_unavailable" ? "tmux_unavailable" : "launch_failed",
						error.message,
					);
				}
				throw new RegistryError("launch_failed", formatError(error));
			}
			starting.target = handle.target;
			const alive = await pollLaunch(handle, { launcher: this.cliLauncher, timeoutMs: this.windowAliveTimeoutMs });
			if (!alive) {
				throw new RegistryError("window_died", `${label}: the tmux window exited before the pi CLI connected`);
			}
			const outcome = await this.waitForLaunchHello(starting);
			if (!outcome.ok) {
				try {
					this.cliLauncher.killWindow(handle.target);
				} catch (error) {
					this.log.debug("failed to kill timed-out CLI window", formatError(error));
				}
				throw new RegistryError(
					"launch_timeout",
					`the pi CLI in ${handle.target} did not connect within ${this.launchTimeoutMs}ms`,
				);
			}
			return outcome.id;
		} finally {
			this.starting.delete(launchToken);
		}
	}

	private waitForLaunchHello(
		starting: StartingLaunch,
	): Promise<{ ok: true; id: string } | { ok: false; error: "launch_timeout" }> {
		if (starting.helloId) return Promise.resolve({ ok: true, id: starting.helloId });
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				starting.settle = null;
				resolve({ ok: false, error: "launch_timeout" });
			}, this.launchTimeoutMs);
			timer.unref?.();
			starting.settle = (outcome) => {
				clearTimeout(timer);
				starting.settle = null;
				resolve(outcome);
			};
		});
	}

	/**
	 * Resolves the pending launch placeholder a `hello` belongs to (token first,
	 * then session file).
	 *
	 * The session-file fallback matches another pi (typically an older extension
	 * that sends no `launchToken`) opening the very file we are launching: our own
	 * tmux window is then a duplicate, so it is killed (best effort) and the
	 * fallback is logged. The launch still settles, because the session the caller
	 * asked for IS live — just in that other process.
	 */
	private settleStarting(hello: ExtensionHello, sessionId: string): void {
		const match = this.findStartingForHello(hello);
		if (!match) return;
		const starting = match.starting;
		starting.helloId = sessionId;
		if (match.matchedBy === "session-file") {
			this.log.warn(
				"launch settled by session file (no launch token)",
				`${starting.label}: killing the duplicate window${starting.target ? ` ${starting.target}` : ""}`,
			);
			if (starting.target) {
				try {
					this.cliLauncher.killWindow(starting.target);
				} catch (error) {
					this.log.debug("failed to kill duplicate launch window", formatError(error));
				}
			}
		} else if (starting.target) {
			try {
				this.cliLauncher.tagWindow(starting.target, { launchToken: starting.launchToken, sessionId });
			} catch (error) {
				this.log.debug("failed to tag launched window", formatError(error));
			}
		}
		try {
			starting.settle?.({ ok: true, id: sessionId });
		} catch (error) {
			this.log.debug("failed to settle launch wait", formatError(error));
		}
	}

	private findStartingForHello(hello: ExtensionHello): { starting: StartingLaunch; matchedBy: "token" | "session-file" } | null {
		const token = typeof hello.launchToken === "string" ? hello.launchToken.trim() : "";
		if (token.length > 0) {
			const byToken = this.starting.get(token);
			if (byToken) return { starting: byToken, matchedBy: "token" };
		}
		const file = hello.session.sessionFile;
		if (file) {
			const wanted = resolvePath(file);
			for (const starting of this.starting.values()) {
				if (starting.sessionFile && resolvePath(starting.sessionFile) === wanted) {
					return { starting, matchedBy: "session-file" };
				}
			}
		}
		return null;
	}

	/**
	 * An in-flight launch already importing this session (`importSession`
	 * coalescing): matched by expected session id or by resolved session file.
	 */
	private findStartingForTarget(target: { id: string; sessionFile: string }): StartingLaunch | null {
		const wantedFile = resolvePath(target.sessionFile);
		for (const starting of this.starting.values()) {
			if (starting.expectedId === target.id) return starting;
			if (starting.sessionFile && resolvePath(starting.sessionFile) === wantedFile) return starting;
		}
		return null;
	}

	private waitForHandoff(previousId: string, timeoutMs: number): { promise: Promise<string | null>; cancel(): void } {
		let settle: ((newId: string | null) => void) | null = null;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const resolver = (newId: string) => settle?.(newId);
		let set = this.handoffWaiters.get(previousId);
		if (!set) {
			set = new Set();
			this.handoffWaiters.set(previousId, set);
		}
		set.add(resolver);
		const cleanup = () => {
			const current = this.handoffWaiters.get(previousId);
			if (current) {
				current.delete(resolver);
				if (current.size === 0) this.handoffWaiters.delete(previousId);
			}
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			settle = null;
		};
		const promise = new Promise<string | null>((resolve) => {
			settle = (newId) => {
				cleanup();
				resolve(newId);
			};
			timer = setTimeout(() => {
				cleanup();
				resolve(null);
			}, timeoutMs);
			timer.unref?.();
		});
		return {
			promise,
			cancel: () => {
				const pending = settle;
				cleanup();
				pending?.(null);
			},
		};
	}

	private resolveHandoffs(previousId: string, newId: string): void {
		const waiters = this.handoffWaiters.get(previousId);
		if (!waiters) return;
		this.handoffWaiters.delete(previousId);
		for (const notify of [...waiters]) {
			try {
				notify(newId);
			} catch (error) {
				this.log.debug("handoff waiter failed", formatError(error));
			}
		}
	}

	// -----------------------------------------------------------------------
	// HTTP-facing queries (live sessions only; unknown → null)
	// -----------------------------------------------------------------------

	private startingSummary(starting: StartingLaunch): SessionSummary {
		return {
			id: starting.expectedId ?? starting.label,
			sessionFile: starting.sessionFile,
			cwd: starting.cwd,
			title: starting.title ?? (projectName(starting.cwd) || "session"),
			project: projectName(starting.cwd) || "session",
			createdAt: starting.startedAt,
			updatedAt: starting.startedAt,
			messageCount: 0,
			source: "starting",
			live: false,
			state: "idle",
			compaction: null,
			owner: "cli",
			model: null,
			thinkingLevel: null,
			contextUsage: null,
			launchToken: starting.launchToken,
			error: null,
		};
	}

	async listSessions(): Promise<SessionSummary[]> {
		const live = [...this.live.values()].map((record) => this.recordSummary(record));
		const starting = [...this.starting.values()].map((entry) => this.startingSummary(entry));
		return [...live, ...starting].sort(compareSummaries);
	}

	async getSession(id: string, options: SnapshotOptions = {}): Promise<{ session: SessionSummary; snapshot: SessionSnapshot } | null> {
		const live = this.live.get(id);
		if (!live) return null;
		return { session: this.recordSummary(live), snapshot: this.recordSnapshot(live, options) };
	}

	/** Summary only (no snapshot): used by the SSE resume path. `null` = unknown session. */
	async getSummary(id: string): Promise<SessionSummary | null> {
		const live = this.live.get(id);
		return live ? this.recordSummary(live) : null;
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
		if (!live) return null;
		return this.recordSnapshot(live, options);
	}

	/**
	 * `GET /api/sessions/:id/entries`: one page of the active branch of a live
	 * session. Read-only: does not bump `seq` or emit SSE. Unknown session → null;
	 * unresolvable cursor → RegistryError("cursor_stale").
	 */
	async entriesPage(
		id: string,
		options: { before?: string | null; limit?: string | number | null } = {},
	): Promise<SessionEntriesPage | null> {
		const entries = this.branchEntries(id);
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
		const entries = this.branchEntries(id);
		if (!entries) return null;
		const found = findEntryByRef(entries, entryRef);
		let entry: unknown;
		if (found) {
			entry = found.entry;
		} else {
			// A live-truncated synthetic entry disappears when a structural snapshot
			// replaces `record.entries`; the bounded fallback keeps `/full` working.
			const fallback = this.fullFallbacks.get(`${id}\u0000${entryRef}`);
			if (!fallback) throw new RegistryError("entry_not_found");
			entry = fallback.entry;
		}
		const entryBytes = jsonByteSize(entry);
		if (entryBytes > MAX_ENTRY_FULL_BYTES) {
			throw new RegistryError("entry_too_large", `entry is ${entryBytes} bytes (limit ${MAX_ENTRY_FULL_BYTES})`);
		}
		return { sessionId: id, entryRef, entry, entryBytes };
	}

	/** Stores one live-truncated full entry (bounded LRU: 32 entries / 8 MiB). */
	private rememberFullFallback(sessionId: string, entryRef: string, entry: unknown): void {
		const bytes = jsonByteSize(entry);
		if (bytes > MAX_ENTRY_FULL_BYTES) return;
		const key = `${sessionId}\u0000${entryRef}`;
		const previous = this.fullFallbacks.get(key);
		if (previous) {
			this.fullFallbacks.delete(key);
			this.fullFallbackBytes -= previous.bytes;
		}
		this.fullFallbacks.set(key, { entry, bytes });
		this.fullFallbackBytes += bytes;
		while (this.fullFallbacks.size > MAX_FULL_FALLBACK_ENTRIES || this.fullFallbackBytes > MAX_FULL_FALLBACK_BYTES) {
			const oldest = this.fullFallbacks.keys().next().value;
			if (oldest === undefined) break;
			const dropped = this.fullFallbacks.get(oldest);
			this.fullFallbacks.delete(oldest);
			if (dropped) this.fullFallbackBytes -= dropped.bytes;
		}
	}

	/** Drops the full-entry fallbacks of one session (disconnect / handoff). */
	private dropFullFallbacks(sessionId: string): void {
		const prefix = `${sessionId}\u0000`;
		for (const [key, value] of [...this.fullFallbacks]) {
			if (!key.startsWith(prefix)) continue;
			this.fullFallbacks.delete(key);
			this.fullFallbackBytes -= value.bytes;
		}
	}

	/** Active-branch entries of a live session. `null` = unknown session. Read-only. */
	private branchEntries(id: string): unknown[] | null {
		const live = this.live.get(id);
		return live ? live.entries : null;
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
		if (!live) return null;
		if (live.models.length === 0) await this.extensionCommand(live, "get_models", {});
		return { models: [...live.models] };
	}

	/** `GET /api/sessions/:id/commands`: `null` = unknown session. */
	async commandsFor(id: string): Promise<{ commands: CommandInfo[] } | null> {
		const live = this.live.get(id);
		if (!live) return null;
		const result = await this.extensionCommand(live, "get_commands", {});
		return { commands: result.ok && isRecord(result.data) ? sanitizeCommands(result.data.commands) : [] };
	}

	// -----------------------------------------------------------------------
	// Web focus
	// -----------------------------------------------------------------------

	/**
	 * `POST /api/sessions/:id/focus`: the browser UI is now looking at session
	 * `id`. Blurs the previously focused live session (if any) and notifies the
	 * new target with a `web_focus` frame — a notification without `id`, so the
	 * extension never answers it. `webFocusSessionId` only changes here, on a
	 * handoff of that session, on `shutdown()` and on daemon restart.
	 */
	focusSession(id: string): { live: boolean; notified: boolean } {
		const old = this.webFocusSessionId;
		const target = this.live.get(id);
		const conn = target?.conn;
		if (target && conn && !conn.closed) {
			// Blur first, then focus: two connections, two independent frames.
			if (old && old !== id) this.sendWebFocus(this.live.get(old), false);
			this.webFocusSessionId = id;
			const now = this.now();
			if (old === id && now - this.webFocusAt < WEB_FOCUS_DEDUPE_MS) return { live: true, notified: false };
			this.webFocusAt = now;
			const notified = this.sendWebFocus(target, true);
			return { live: true, notified };
		}
		// Not connected (or unknown): the old session is blurred either way.
		if (old && old !== id) {
			this.sendWebFocus(this.live.get(old), false);
			this.webFocusSessionId = null;
			this.webFocusAt = 0;
		}
		if (target || this.isStartingPlaceholder(id)) return { live: false, notified: false };
		throw new RegistryError("not_found");
	}

	/** True when `id` is listed as a `source: "starting"` placeholder (`startingSummary`). */
	private isStartingPlaceholder(id: string): boolean {
		for (const entry of this.starting.values()) {
			if ((entry.expectedId ?? entry.label) === id) return true;
		}
		return false;
	}

	/** Sends one `web_focus` notification; false when the session cannot be reached. */
	private sendWebFocus(record: SessionRecord | undefined, focused: boolean): boolean {
		const conn = record?.conn;
		if (!record || !conn || conn.closed) return false;
		return conn.send({ type: "web_focus", sessionId: record.id, focused });
	}

	// -----------------------------------------------------------------------
	// Commands
	// -----------------------------------------------------------------------

	async command(id: string, command: string, fields: Record<string, unknown>): Promise<CommandResult> {
		if (typeof command !== "string" || command.length === 0) return { ok: false, error: "invalid_request" };
		const live = this.live.get(id);
		if (!live) throw new RegistryError("not_found");
		return this.extensionCommand(live, command, fields);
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
			case "switch_session": {
				if (typeof fields.file !== "string" || fields.file.trim().length === 0) return { ok: false, error: "invalid_request" };
				payload.file = fields.file.trim();
				break;
			}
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
		// A successful switch tears the terminal pi's connection down before it can
		// be acked (`session_shutdown` closes the socket, then the new session
		// reconnects with `hello.handoff`), so a lost ack means "dispatched, wait for
		// the handoff" — not a failure.
		if (command === "switch_session") {
			if (result.ok) return { ok: true, data: isRecord(result.data) ? result.data : { disposition: "switching" } };
			if (result.error === "disconnected" || result.error === "timeout") {
				return { ok: true, data: { disposition: "switching" } };
			}
			if (result.error === "not_connected") return { ok: false, error: "not_live" };
		}
		return result;
	}

	// -----------------------------------------------------------------------
	// Shutdown
	// -----------------------------------------------------------------------

	async shutdown(): Promise<void> {
		for (const id of [...this.subscribers.keys()]) this.closeSubscribers(id);
		this.resumeBuffers.clear();
		this.resumeBarriers.clear();
		this.starting.clear();
		this.handoffWaiters.clear();
		this.resumeInflight.clear();
		this.fullFallbacks.clear();
		this.fullFallbackBytes = 0;
		this.webFocusSessionId = null;
		this.webFocusAt = 0;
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

/** Session ids are UUID-ish file identifiers: never a path. */
function isSafeSessionId(id: string): boolean {
	if (id.length === 0 || id.length > 200) return false;
	if (id === "." || id === "..") return false;
	return !id.includes("/") && !id.includes("\\") && !id.includes("\0");
}

/** `data.message` of an error `CommandResult` (the extension's human-readable detail). */
function commandResultMessage(result: CommandResult): string | null {
	if (isRecord(result.data) && typeof result.data.message === "string" && result.data.message.length > 0) {
		return result.data.message;
	}
	return null;
}

function parseImportableLimit(raw: string | number | null | undefined): number {
	let value: number;
	if (typeof raw === "number") value = raw;
	else if (typeof raw === "string" && raw.trim().length > 0) value = Number(raw.trim());
	else return DEFAULT_IMPORTABLE_LIMIT;
	if (!Number.isFinite(value) || value <= 0) return DEFAULT_IMPORTABLE_LIMIT;
	return Math.min(MAX_IMPORTABLE_LIMIT, Math.trunc(value));
}

function importableMatches(entry: SessionIndexEntry, q: string): boolean {
	const haystack = [entry.id, entry.title, entry.name ?? "", entry.preview ?? "", entry.cwd, entry.sessionFile];
	return haystack.some((value) => value.toLowerCase().includes(q));
}

function compareImportable(a: SessionIndexEntry, b: SessionIndexEntry): number {
	const at = Date.parse(a.updatedAt);
	const bt = Date.parse(b.updatedAt);
	const aTime = Number.isNaN(at) ? 0 : at;
	const bTime = Number.isNaN(bt) ? 0 : bt;
	if (aTime !== bTime) return bTime - aTime;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
