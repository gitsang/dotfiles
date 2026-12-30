/**
 * "Is this session live in another pi process?" detection.
 *
 * A pi process writes its own liveness records on disk, both readable by anyone:
 *
 * - pi-status store:  `<statusDir>/<pid>.json`         `{ pid, sessionId, cwd, title, state, updatedAt }`
 * - pi-telecom:       `<presenceDir>/<sessionId>.json` `{ id, pid, ticks, cwd, role, ... }`
 *
 * A record only counts while its pid is alive. This lets the daemon answer
 * "that session is already running in a terminal pi" even while the pi-web
 * extension is between reconnects (the window where the session is absent from
 * the live registry), so the CLI launcher / import routes never start a second
 * pi process on the same session file.
 *
 * The reading process's own pid (and any pid the caller passes in `excludePids`,
 * e.g. a pi process the daemon just started) must be excluded by the caller.
 */

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveStatusStoreDir, resolveTelecomPresenceDir } from "./paths.ts";
import { isRecord } from "./wire.ts";

export type ForeignLiveSource = "status" | "telecom";

export interface ForeignLiveSession {
	/** pi process holding the session. */
	pid: number;
	/** Which liveness record proved it. */
	source: ForeignLiveSource;
}

export interface ForeignLiveOptions {
	env?: NodeJS.ProcessEnv;
	/** pid of the reading process; excluded (default: `process.pid`). */
	selfPid?: number;
	/** Further pids to ignore (e.g. a pi process the daemon just started); excluded. */
	excludePids?: Iterable<number | null | undefined>;
	statusDir?: string;
	telecomDir?: string;
	/** Liveness probe for a recorded pid (default: `process.kill(pid, 0)`). */
	pidAlive?: (pid: number) => boolean;
	/** Test hook: replace the file reader (`null` = unreadable/absent). */
	readFile?: (path: string) => string | null;
	/** Test hook: replace the directory reader (`[]` = absent/unreadable). */
	readDir?: (dir: string) => string[];
}

export function isProcessAlive(pid: number): boolean {
	if (!Number.isSafeInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function defaultReadFile(path: string): string | null {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return null;
	}
}

function defaultReadDir(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

function parseJson(text: string | null): unknown {
	if (text === null) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

const STATUS_FILE_RE = /^(\d+)\.json$/;

function validPid(value: unknown): number | null {
	return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * pi-status records matching `sessionId` (one `<pid>.json` per pi process, so
 * several may exist). Records of dead pids are skipped without being read.
 */
function statusPids(
	id: string,
	dir: string,
	readDir: (dir: string) => string[],
	readFile: (path: string) => string | null,
	pidAlive: (pid: number) => boolean,
): number[] {
	const pids: number[] = [];
	for (const name of readDir(dir)) {
		const match = STATUS_FILE_RE.exec(name);
		if (!match) continue;
		const filePid = Number(match[1]);
		if (!Number.isSafeInteger(filePid) || filePid <= 0 || !pidAlive(filePid)) continue;
		const record = parseJson(readFile(join(dir, name)));
		if (!isRecord(record) || record.sessionId !== id) continue;
		// Same check the pi-status store applies: the record must belong to its file's pid.
		if (validPid(record.pid) === filePid) pids.push(filePid);
	}
	return pids;
}

/**
 * Session ids are file names under the presence dir: a path separator, NUL or a
 * leading dot (`.`, `..`) must never be joined into a directory path.
 */
function isPresenceFileName(id: string): boolean {
	if (id.length === 0 || id.startsWith(".")) return false;
	return !id.includes("/") && !id.includes("\\") && !id.includes("\0");
}

/** pi-telecom presence record pid for `id` (`presence/<sessionId>.json`). */
function telecomPid(id: string, dir: string, readFile: (path: string) => string | null): number | null {
	if (!isPresenceFileName(id)) return null;
	const record = parseJson(readFile(join(dir, `${id}.json`)));
	if (!isRecord(record)) return null;
	if (typeof record.id === "string" && record.id.length > 0 && record.id !== id) return null;
	return validPid(record.pid);
}

/**
 * Finds the pi process that has `id` live outside this daemon, preferring the
 * pi-status store and falling back to pi-telecom presence. `null` = no live
 * foreign owner (absent records, dead pids, our own pids, unreadable/corrupt
 * files are all "not live").
 */
export function findForeignLiveSession(id: string, options: ForeignLiveOptions = {}): ForeignLiveSession | null {
	if (typeof id !== "string" || id.length === 0) return null;
	const env = options.env ?? process.env;
	const pidAlive = options.pidAlive ?? isProcessAlive;
	const readFile = options.readFile ?? defaultReadFile;
	const readDir = options.readDir ?? defaultReadDir;

	const excluded = new Set<number>();
	const selfPid = options.selfPid ?? process.pid;
	if (Number.isSafeInteger(selfPid) && selfPid > 0) excluded.add(selfPid);
	for (const pid of options.excludePids ?? []) {
		if (typeof pid === "number" && Number.isSafeInteger(pid) && pid > 0) excluded.add(pid);
	}
	const foreign = (pid: number | null): pid is number => pid !== null && !excluded.has(pid) && pidAlive(pid);

	const statusDir = options.statusDir ?? resolveStatusStoreDir(env);
	const status = statusPids(id, statusDir, readDir, readFile, (pid) => pidAlive(pid)).find(foreign);
	if (status !== undefined) return { pid: status, source: "status" };

	const telecomDir = options.telecomDir ?? resolveTelecomPresenceDir(env);
	const presence = telecomPid(id, telecomDir, readFile);
	if (foreign(presence)) return { pid: presence, source: "telecom" };

	return null;
}
