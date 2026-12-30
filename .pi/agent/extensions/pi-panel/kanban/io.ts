/**
 * kanban/io — where the kanban store lives on disk and the primitives every
 * other kanban module builds on: path layout, the cross-process lock, atomic
 * JSON writes and the rotating JSONL appenders.
 *
 * Layout (root = `~/.pi/agent/kanban`, overridden by `PI_KANBAN_DIR`):
 *   projects.json                                global project registry, own lock
 *   boards/<projectId>/meta.json                 {v, columns, labels, nextNumber}
 *   boards/<projectId>/items/<number>.json       one item per file, tmp + rename
 *   boards/<projectId>/comments/<number>.jsonl   one comment per line, appended
 *   boards/<projectId>/events.jsonl              board history, rotated at 1 MiB
 *   boards/<projectId>/events.1.jsonl            previous events segment
 *   boards/<projectId>/.lock                     O_EXCL lock, 50 × 4 ms, 2 s stale
 *
 * Every writer takes the board lock (or the projects lock), re-reads, applies
 * its change and swaps files with a rename, so a reader never sees a torn file
 * and two processes never lose an edit. Readers take no lock: JSON files arrive
 * whole via rename, JSONL lines are appended in one write.
 */
import {
	appendFileSync,
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Storage root override; read at call time so tests can point it at a tmpdir. */
export const KANBAN_DIR_ENV = "PI_KANBAN_DIR";
/** pi's own agent directory override (`~/.pi/agent`), mirrored without a host import. */
export const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";
/** JSONL rotation threshold override, in bytes (tests use a tiny value). */
export const JSONL_MAX_BYTES_ENV = "PI_KANBAN_JSONL_MAX_BYTES";

export const PROJECTS_FILE = "projects.json";
export const PROJECTS_LOCK_FILE = "projects.lock";
export const BOARDS_DIR = "boards";
export const BOARD_META_FILE = "meta.json";
export const ITEMS_DIR = "items";
export const COMMENTS_DIR = "comments";
export const EVENTS_FILE = "events.jsonl";
export const EVENTS_ROTATED_FILE = "events.1.jsonl";
export const BOARD_LOCK_FILE = ".lock";
export const DEFAULT_JSONL_MAX_BYTES = 1024 * 1024;

const LOCK_RETRY_ATTEMPTS = 50;
const LOCK_RETRY_MS = 4;
const STALE_LOCK_MS = 2000;

/** Synchronous sleep; Atomics.wait on a throwaway buffer blocks this thread only. */
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));
export function sleepSync(ms: number): void {
	Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

function reasonText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// Directory resolution
// ---------------------------------------------------------------------------

function agentDir(): string {
	const env = process.env[AGENT_DIR_ENV];
	if (typeof env === "string" && env.trim().length > 0) return resolve(env.trim());
	return join(homedir(), ".pi", "agent");
}

/**
 * The kanban storage root: an explicit argument, else `PI_KANBAN_DIR`, else
 * `<agent dir>/kanban` (`~/.pi/agent/kanban`). Never throws; an unusable
 * override falls through to the next source.
 */
export function resolveKanbanDir(explicit?: string): string {
	if (typeof explicit === "string" && explicit.trim().length > 0) return resolve(explicit.trim());
	const env = process.env[KANBAN_DIR_ENV];
	if (typeof env === "string" && env.trim().length > 0) return resolve(env.trim());
	return join(agentDir(), "kanban");
}

export interface BoardPaths {
	root: string;
	projectId: string;
	boardDir: string;
	metaFile: string;
	itemsDir: string;
	commentsDir: string;
	eventsFile: string;
	eventsRotatedFile: string;
	lockFile: string;
}

export function boardPaths(root: string, projectId: string): BoardPaths {
	const boardDir = join(resolve(root), BOARDS_DIR, projectId);
	return {
		root: resolve(root),
		projectId,
		boardDir,
		metaFile: join(boardDir, BOARD_META_FILE),
		itemsDir: join(boardDir, ITEMS_DIR),
		commentsDir: join(boardDir, COMMENTS_DIR),
		eventsFile: join(boardDir, EVENTS_FILE),
		eventsRotatedFile: join(boardDir, EVENTS_ROTATED_FILE),
		lockFile: join(boardDir, BOARD_LOCK_FILE),
	};
}

export function itemFilePath(paths: BoardPaths, number: number): string {
	return join(paths.itemsDir, `${number}.json`);
}

export function commentFilePath(paths: BoardPaths, number: number): string {
	return join(paths.commentsDir, `${number}.jsonl`);
}

export function commentRotatedFilePath(paths: BoardPaths, number: number): string {
	return join(paths.commentsDir, `${number}.1.jsonl`);
}

export function projectsFilePath(root: string): string {
	return join(resolve(root), PROJECTS_FILE);
}

export function projectsLockPath(root: string): string {
	return join(resolve(root), PROJECTS_LOCK_FILE);
}

// ---------------------------------------------------------------------------
// Locking
// ---------------------------------------------------------------------------

/** Thrown when a lock could not be taken within the retry budget. */
export class KanbanLockError extends Error {
	readonly lockPath: string;
	constructor(lockPath: string) {
		super(`kanban lock unavailable: ${lockPath}`);
		this.name = "KanbanLockError";
		this.lockPath = lockPath;
	}
}

/**
 * Create the lock file with O_EXCL. Retries `LOCK_RETRY_ATTEMPTS × LOCK_RETRY_MS`;
 * a lock file older than `STALE_LOCK_MS` is treated as left behind by a dead
 * writer and removed (the sidebar-state.ts protocol).
 */
function acquireLock(lockPath: string): boolean {
	for (let attempt = 0; attempt < LOCK_RETRY_ATTEMPTS; attempt += 1) {
		try {
			const fd = openSync(lockPath, "wx", 0o600);
			try {
				writeSync(fd, `${process.pid}\n`);
			} finally {
				closeSync(fd);
			}
			return true;
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code === "ENOENT") {
				try {
					mkdirSync(dirname(lockPath), { recursive: true });
				} catch {
					// retry; openSync reports a persistent error
				}
				continue;
			}
			if (code !== "EEXIST") return false;
			let stale = false;
			try {
				stale = Date.now() - statSync(lockPath).mtimeMs > STALE_LOCK_MS;
			} catch {
				// the lock vanished between open and stat — retry immediately
				continue;
			}
			if (stale) {
				try {
					rmSync(lockPath, { force: true });
				} catch {
					// someone else removed it first
				}
				continue;
			}
			sleepSync(LOCK_RETRY_MS);
		}
	}
	return false;
}

function releaseLock(lockPath: string): void {
	try {
		if (readFileSync(lockPath, "utf8").trim() !== `${process.pid}`) return;
	} catch {
		return;
	}
	try {
		rmSync(lockPath, { force: true });
	} catch {
		// best effort
	}
}

/**
 * Run `fn` holding the lock file at `lockPath`. Throws `KanbanLockError` when
 * the lock can not be taken — callers turn that into a structured failure.
 */
export function withLock<T>(lockPath: string, fn: () => T): T {
	if (!acquireLock(lockPath)) throw new KanbanLockError(lockPath);
	try {
		return fn();
	} finally {
		releaseLock(lockPath);
	}
}

/** Lock one board (`boards/<projectId>/.lock`); `boardDir` is that directory. */
export function withBoardLock<T>(boardDir: string, fn: () => T): T {
	return withLock(join(boardDir, BOARD_LOCK_FILE), fn);
}

/** Lock the global project registry (`projects.lock`); `root` is the kanban dir. */
export function withProjectsLock<T>(root: string, fn: () => T): T {
	return withLock(projectsLockPath(root), fn);
}

// ---------------------------------------------------------------------------
// JSON / JSONL writes and reads
// ---------------------------------------------------------------------------

let atomicSeq = 0;

/** Write `contents` to a sibling tmp file and rename it over `path`. */
export function writeFileAtomic(path: string, contents: string, mode = 0o600): void {
	mkdirSync(dirname(path), { recursive: true });
	atomicSeq += 1;
	const tmp = `${path}.${process.pid}.${atomicSeq}.tmp`;
	try {
		const fd = openSync(tmp, "w", mode);
		try {
			writeSync(fd, contents);
		} finally {
			closeSync(fd);
		}
		renameSync(tmp, path);
	} catch (error) {
		try {
			rmSync(tmp, { force: true });
		} catch {
			// best effort
		}
		throw error;
	}
}

export function writeJsonAtomic(path: string, value: unknown): void {
	writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

export type JsonRead<T = unknown> =
	| { ok: true; value: T }
	| { ok: false; reason: "missing" | "unreadable" | "invalid"; message: string };

/** Read + parse JSON without throwing; the reason tells a missing file from a bad one. */
export function readJsonFile<T = unknown>(path: string): JsonRead<T> {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "ENOENT"
			? { ok: false, reason: "missing", message: "file does not exist" }
			: { ok: false, reason: "unreadable", message: reasonText(error) };
	}
	try {
		return { ok: true, value: JSON.parse(raw) as T };
	} catch (error) {
		return { ok: false, reason: "invalid", message: reasonText(error) };
	}
}

/** Rotation threshold for JSONL appends (env override keeps tests small and fast). */
export function jsonlMaxBytes(): number {
	const raw = process.env[JSONL_MAX_BYTES_ENV];
	if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
		const value = Number.parseInt(raw.trim(), 10);
		if (value > 0) return value;
	}
	return DEFAULT_JSONL_MAX_BYTES;
}

export interface JsonlAppendResult {
	rotated: boolean;
	bytes: number;
}

/**
 * Append one line. When a `rotatedPath` is given and the file would grow past
 * `maxBytes`, the current segment is renamed onto `rotatedPath` first and the
 * line starts a fresh segment — so the tail is always the small, hot file.
 */
export function appendJsonl(
	path: string,
	value: unknown,
	opts: { rotatedPath?: string; maxBytes?: number } = {},
): JsonlAppendResult {
	const line = `${JSON.stringify(value)}\n`;
	mkdirSync(dirname(path), { recursive: true });
	const maxBytes = opts.maxBytes ?? jsonlMaxBytes();
	const bytes = Buffer.byteLength(line);
	let rotated = false;
	if (opts.rotatedPath) {
		try {
			const size = statSync(path).size;
			if (size > 0 && size + bytes > maxBytes) {
				rmSync(opts.rotatedPath, { force: true });
				renameSync(path, opts.rotatedPath);
				rotated = true;
			}
		} catch {
			// nothing to rotate (no file yet)
		}
	}
	appendFileSync(path, line, { mode: 0o600 });
	return { rotated, bytes };
}

/** Every parseable JSON line of a file, oldest first; torn lines are skipped. */
export function readJsonl(path: string): unknown[] {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return [];
	}
	const entries: unknown[] = [];
	for (const line of raw.split("\n")) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		try {
			entries.push(JSON.parse(trimmed));
		} catch {
			// a torn or foreign line must never take the whole file down
		}
	}
	return entries;
}
