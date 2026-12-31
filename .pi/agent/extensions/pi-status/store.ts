import {
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	watch,
	writeFileSync,
	type FSWatcher,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { effectiveRecordState, type RenderState, type State } from "./aggregate.ts";
import { cloneWebCard, isWebCard, type WebCard } from "./web-card.ts";

export const STATUS_UPDATE_CHANNEL = "pi-status:update";
const RECORD_VERSION = 1;
const RECORD_FILE_RE = /^(\d+)\.json$/;

export interface TmuxLocation {
	serverId: string;
	windowId: string;
	paneId: string;
}

export interface WorktreeInfo {
	/** absolute git worktree root (`git rev-parse --show-toplevel`) */
	root: string;
	/** display name: workmux handle (`<repo>__worktrees/<handle>` → `<handle>`) or basename(root) */
	name: string;
	/** current branch, or short commit sha when detached; absent when unknown */
	branch?: string;
	/** true when this is a linked worktree (not the repo's main worktree) */
	linked: boolean;
}

export interface SubagentSnapshot {
	id: string;
	type: string;
	description: string;
	/** pi-subagents AgentRecord status: queued|running|completed|steered|aborted|stopped|error */
	status: string;
	depth: number;
	parentAgentId?: string;
	workflowId?: string;
	startedAt: number;
	completedAt?: number;
	durationMs: number;
	/** total tokens (info.tokens.total), when reported */
	tokens?: number;
	error?: string;
	/** the agent's own pi session file (`<ts>_<childSessionUuid>.jsonl`), when it has one */
	sessionFile?: string;
}

export interface CardSnapshot {
	width: number;
	lines: string[];
	/** structured web render model (optional; legacy writers only publish lines) */
	web?: WebCard;
}

export interface AgentUsage {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
	/** input + output + cacheRead + cacheWrite */
	total: number;
}

export interface ContextUsage {
	tokens: number;
	window: number;
	/** 0..100 (may exceed 100 only if upstream reports it; do not clamp here) */
	percent: number;
}

export interface ProcessStatusRecord {
	version: typeof RECORD_VERSION;
	pid: number;
	sessionId: string;
	state: State;
	/**
	 * Derived display state (`idle|gen|waiting|done`), optional: an older writer
	 * omits it and readers fall back to `state`. `waiting` never enters `state`
	 * on purpose — older readers reject an unknown `state` and drop the record.
	 */
	renderState?: RenderState;
	updatedAt: number;
	/**
	 * Last time this process entered the DRAWN `done` state (`effectiveRecordState`):
	 * its turn finished AND no subagent is in flight any more. Stamped on that
	 * transition only, so it stays frozen while `gen`, `waiting` or `idle` updates
	 * arrive and repeats of an unchanged `done` (rename/usage) never move it. Both
	 * sidebars (tmux + pi-web) order their cards by this field.
	 */
	lastDoneAt?: number;
	tmux?: TmuxLocation;
	cwd?: string;
	title?: string;
	worktree?: WorktreeInfo;
	subagents?: SubagentSnapshot[];
	usage?: AgentUsage;
	context?: ContextUsage;
	card?: CardSnapshot;
}

export interface PublishedStatus {
	sessionId: string;
	state: State;
	/** derived display state; `undefined` leaves the key out of the record */
	renderState?: RenderState;
	tmux?: TmuxLocation;
	cwd?: string;
	title?: string;
	worktree?: WorktreeInfo;
	subagents?: SubagentSnapshot[];
	usage?: AgentUsage;
	context?: ContextUsage;
	/** initial/updated card snapshot; undefined in `publish()` preserves the on-disk one */
	card?: CardSnapshot;
}

export interface StatusUpdateEvent {
	directory: string;
	pid?: number;
}

type StatusListener = (event: StatusUpdateEvent) => void;
type ProcessProbe = (pid: number) => boolean;

export function defaultStatusStoreDirectory(): string {
	const runtimeDir = process.env.XDG_RUNTIME_DIR;
	if (runtimeDir && isAbsolute(runtimeDir)) return join(runtimeDir, "pi-status");
	const uid = typeof process.getuid === "function" ? process.getuid() : "user";
	return join(tmpdir(), `pi-status-${uid}`);
}

export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function isState(value: unknown): value is State {
	return value === "idle" || value === "gen" || value === "done";
}

function isRenderState(value: unknown): value is RenderState {
	return value === "idle" || value === "gen" || value === "waiting" || value === "done";
}

function isTmuxLocation(value: unknown): value is TmuxLocation {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const tmux = value as Partial<TmuxLocation>;
	return typeof tmux.serverId === "string" && tmux.serverId.length > 0
		&& typeof tmux.windowId === "string" && tmux.windowId.length > 0
		&& typeof tmux.paneId === "string";
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isWorktreeInfo(value: unknown): value is WorktreeInfo {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const worktree = value as Partial<WorktreeInfo>;
	return isNonEmptyString(worktree.root)
		&& isNonEmptyString(worktree.name)
		&& typeof worktree.linked === "boolean"
		&& (worktree.branch === undefined || isNonEmptyString(worktree.branch));
}

function isSubagentSnapshot(value: unknown): value is SubagentSnapshot {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const subagent = value as Partial<SubagentSnapshot>;
	if (!isNonEmptyString(subagent.id)) return false;
	if (!isNonEmptyString(subagent.status)) return false;
	if (!isFiniteNumber(subagent.startedAt)) return false;
	if (subagent.type !== undefined && typeof subagent.type !== "string") return false;
	if (subagent.description !== undefined && typeof subagent.description !== "string") return false;
	if (subagent.parentAgentId !== undefined && typeof subagent.parentAgentId !== "string") return false;
	if (subagent.workflowId !== undefined && typeof subagent.workflowId !== "string") return false;
	if (subagent.error !== undefined && typeof subagent.error !== "string") return false;
	if (subagent.sessionFile !== undefined && typeof subagent.sessionFile !== "string") return false;
	if (subagent.depth !== undefined && (!isFiniteNumber(subagent.depth) || subagent.depth < 0)) return false;
	if (subagent.durationMs !== undefined && (!isFiniteNumber(subagent.durationMs) || subagent.durationMs < 0)) return false;
	if (subagent.completedAt !== undefined && !isFiniteNumber(subagent.completedAt)) return false;
	if (subagent.tokens !== undefined && !isFiniteNumber(subagent.tokens)) return false;
	return true;
}

function isSubagentSnapshotList(value: unknown): value is SubagentSnapshot[] {
	return Array.isArray(value) && value.every(isSubagentSnapshot);
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
	return isFiniteNumber(value) && value >= 0;
}

function isAgentUsage(value: unknown): value is AgentUsage {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const usage = value as Partial<AgentUsage>;
	return isNonNegativeFiniteNumber(usage.input)
		&& isNonNegativeFiniteNumber(usage.output)
		&& isNonNegativeFiniteNumber(usage.cacheRead)
		&& isNonNegativeFiniteNumber(usage.cacheWrite)
		&& isNonNegativeFiniteNumber(usage.cost)
		&& isNonNegativeFiniteNumber(usage.total);
}

function isContextUsage(value: unknown): value is ContextUsage {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const context = value as Partial<ContextUsage>;
	return isNonNegativeFiniteNumber(context.tokens)
		&& isFiniteNumber(context.window) && context.window > 0
		&& isNonNegativeFiniteNumber(context.percent);
}

function isCardSnapshot(value: unknown): value is CardSnapshot {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const snapshot = value as Partial<CardSnapshot>;
	return isFiniteNumber(snapshot.width) && snapshot.width > 0
		&& Array.isArray(snapshot.lines)
		&& snapshot.lines.every((line) => typeof line === "string")
		&& (snapshot.web === undefined || isWebCard(snapshot.web));
}

function cloneCardSnapshot(snapshot: CardSnapshot): CardSnapshot {
	return {
		width: snapshot.width,
		lines: [...snapshot.lines],
		...(snapshot.web !== undefined ? { web: cloneWebCard(snapshot.web) } : {}),
	};
}

export function parseStatusRecord(value: unknown): ProcessStatusRecord | null {
	if (!value || typeof value !== "object" || Array.isArray(value)) return null;
	const record = value as Partial<ProcessStatusRecord>;
	if (
		record.version !== RECORD_VERSION ||
		typeof record.pid !== "number" ||
		!Number.isSafeInteger(record.pid) ||
		record.pid <= 0 ||
		typeof record.sessionId !== "string" ||
		record.sessionId.length === 0 ||
		!isState(record.state) ||
		typeof record.updatedAt !== "number" ||
		!Number.isFinite(record.updatedAt) ||
		(record.lastDoneAt !== undefined && !isFiniteNumber(record.lastDoneAt)) ||
		(record.tmux !== undefined && !isTmuxLocation(record.tmux)) ||
		(record.cwd !== undefined && typeof record.cwd !== "string") ||
		(record.title !== undefined && typeof record.title !== "string") ||
		(record.worktree !== undefined && !isWorktreeInfo(record.worktree)) ||
		(record.subagents !== undefined && !isSubagentSnapshotList(record.subagents)) ||
		(record.usage !== undefined && !isAgentUsage(record.usage)) ||
		(record.context !== undefined && !isContextUsage(record.context)) ||
		(record.card !== undefined && !isCardSnapshot(record.card))
	) {
		return null;
	}
	// `renderState` is a derived, optional field: `state` is authoritative, so a
	// bogus value drops only the field instead of nulling (and pruning) a record
	// that is otherwise fine — and a future state name cannot delete cards.
	if (record.renderState !== undefined && !isRenderState(record.renderState)) {
		const sanitized: ProcessStatusRecord = { ...(record as ProcessStatusRecord) };
		delete sanitized.renderState;
		return sanitized;
	}
	return record as ProcessStatusRecord;
}

export class StatusStore {
	readonly directory: string;
	private readonly pid: number;
	private readonly probe: ProcessProbe;
	private readonly listeners = new Set<StatusListener>();
	private watcher: FSWatcher | null = null;

	constructor(
		directory = defaultStatusStoreDirectory(),
		pid = process.pid,
		probe: ProcessProbe = isProcessAlive,
	) {
		this.directory = resolve(directory);
		this.pid = pid;
		this.probe = probe;
		this.ensureDirectory();
	}

	publish(status: PublishedStatus): ProcessStatusRecord {
		const previous = this.readOwnRecord(this.recordPath(this.pid));
		// An explicit card wins; otherwise preserve the valid one already on disk
		// for this pid (nullish `card` falls back the same way as undefined).
		const card = status.card ?? previous?.card;
		const updatedAt = Date.now();
		// Only ENTERING the effective `done` state stamps lastDoneAt. A session that
		// is `waiting` on its subagents keeps `state: "done"`, so judging the primary
		// state re-stamped on every waiting heartbeat and pinned the busy card to the
		// top of both sidebars; `gen`/`waiting`/`idle` updates and repeats of an
		// unchanged `done` keep the previous stamp (or seed it on first publish).
		const doneNow = effectiveRecordState(status) === "done";
		const wasDone = previous !== null && effectiveRecordState(previous) === "done";
		const lastDoneAt = doneNow && !wasDone ? updatedAt : previous?.lastDoneAt ?? updatedAt;
		const record: ProcessStatusRecord = {
			version: RECORD_VERSION,
			pid: this.pid,
			sessionId: status.sessionId,
			state: status.state,
			...(status.renderState !== undefined ? { renderState: status.renderState } : {}),
			updatedAt,
			lastDoneAt,
			...(status.tmux ? { tmux: status.tmux } : {}),
			...(status.cwd !== undefined ? { cwd: status.cwd } : {}),
			...(status.title !== undefined ? { title: status.title } : {}),
			...(status.worktree !== undefined ? { worktree: status.worktree } : {}),
			...(status.subagents !== undefined ? { subagents: status.subagents } : {}),
			...(status.usage !== undefined ? { usage: status.usage } : {}),
			...(status.context !== undefined ? { context: status.context } : {}),
			...(card !== undefined ? { card: cloneCardSnapshot(card) } : {}),
		};
		this.writeRecord(record);
		this.emit({ directory: this.directory, pid: this.pid });
		return record;
	}

	/**
	 * Patch only the `card` key of this process's record, preserving
	 * state/updatedAt/sessionId and every other field. `undefined` removes the key.
	 * Strict no-op (no write, no event, no pruning) when the record is missing,
	 * unreadable, invalid, or belongs to another pid.
	 */
	publishCard(card: CardSnapshot | undefined): void {
		const record = this.readOwnRecord(this.recordPath(this.pid));
		if (!record) return;
		const next: ProcessStatusRecord = { ...record };
		if (card === undefined) delete next.card;
		else next.card = cloneCardSnapshot(card);
		this.writeRecord(next);
		this.emit({ directory: this.directory, pid: this.pid });
	}

	remove(): void {
		rmSync(this.recordPath(this.pid), { force: true });
		this.emit({ directory: this.directory, pid: this.pid });
	}

	get(pid: number, sessionId?: string): ProcessStatusRecord | null {
		const record = this.readRecord(this.recordPath(pid), pid);
		if (!record || (sessionId !== undefined && record.sessionId !== sessionId)) return null;
		return record;
	}

	list(): ProcessStatusRecord[] {
		this.ensureDirectory();
		const records: ProcessStatusRecord[] = [];
		for (const entry of readdirSync(this.directory, { withFileTypes: true })) {
			if (!entry.isFile()) continue;
			const match = RECORD_FILE_RE.exec(entry.name);
			if (!match) continue;
			const pid = Number(match[1]);
			const record = this.readRecord(join(this.directory, entry.name), pid);
			if (record) records.push(record);
		}
		return records.sort((a, b) => a.pid - b.pid);
	}

	subscribe(listener: StatusListener): () => void {
		this.listeners.add(listener);
		this.startWatcher();
		return () => {
			this.listeners.delete(listener);
			if (this.listeners.size === 0) this.stopWatcher();
		};
	}

	close(): void {
		this.stopWatcher();
		this.listeners.clear();
	}

	private ensureDirectory(): void {
		mkdirSync(this.directory, { recursive: true, mode: 0o700 });
	}

	private recordPath(pid: number): string {
		return join(this.directory, `${pid}.json`);
	}

	private writeRecord(record: ProcessStatusRecord): void {
		this.ensureDirectory();
		const destination = this.recordPath(this.pid);
		const temporary = join(
			this.directory,
			`.${this.pid}.${process.hrtime.bigint()}.tmp`,
		);
		try {
			writeFileSync(temporary, `${JSON.stringify(record)}\n`, {
				encoding: "utf8",
				flag: "wx",
				mode: 0o600,
			});
			renameSync(temporary, destination);
		} catch (error) {
			rmSync(temporary, { force: true });
			throw error;
		}
	}

	// Non-pruning reader for this process's own record: a card patch must
	// never delete a record, unlike readRecord() which prunes invalid/dead files.
	private readOwnRecord(path: string): ProcessStatusRecord | null {
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(path, "utf8"));
		} catch {
			return null;
		}
		const record = parseStatusRecord(parsed);
		if (!record || record.pid !== this.pid) return null;
		return record;
	}

	private readRecord(path: string, expectedPid: number): ProcessStatusRecord | null {
		let parsed: unknown;
		try {
			parsed = JSON.parse(readFileSync(path, "utf8"));
		} catch {
			rmSync(path, { force: true });
			return null;
		}
		const record = parseStatusRecord(parsed);
		if (!record || record.pid !== expectedPid || !this.probe(record.pid)) {
			rmSync(path, { force: true });
			return null;
		}
		return record;
	}

	private startWatcher(): void {
		if (this.watcher) return;
		this.ensureDirectory();
		this.watcher = watch(
			this.directory,
			{ persistent: false },
			(_eventType, filename) => {
				const match = filename ? RECORD_FILE_RE.exec(String(filename)) : null;
				if (filename && !match) return;
				this.emit({
					directory: this.directory,
					...(match ? { pid: Number(match[1]) } : {}),
				});
			},
		);
		this.watcher.on("error", () => {
			this.stopWatcher();
		});
	}

	private stopWatcher(): void {
		this.watcher?.close();
		this.watcher = null;
	}

	private emit(event: StatusUpdateEvent): void {
		for (const listener of this.listeners) {
			try {
				listener(event);
			} catch {
				// One projection must not prevent other projections from updating.
			}
		}
	}
}
