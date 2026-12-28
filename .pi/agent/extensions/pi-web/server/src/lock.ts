/**
 * Single-instance lock and socket-conflict helpers for the pi-web daemon.
 */

import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import { connect } from "node:net";
import { dirname } from "node:path";

const PID_RE = /^[1-9]\d*$/;

export interface LockHandle {
	readonly path: string;
	readonly pid: number;
	release(): void;
}

export function isProcessAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

function readLockPidValue(path: string): number | null {
	try {
		const raw = readFileSync(path, "utf8").trim();
		if (!PID_RE.test(raw)) return null;
		const pid = Number.parseInt(raw, 10);
		return Number.isSafeInteger(pid) ? pid : null;
	} catch {
		return null;
	}
}

/** Pid from a lock file if it is alive, else null. */
export function readLockPid(path: string): number | null {
	const pid = readLockPidValue(path);
	if (pid === null || !isProcessAlive(pid)) return null;
	return pid;
}

export type AcquireLockResult = { ok: true; lock: LockHandle } | { ok: false; pid: number | null };

/**
 * Acquires the single-instance lock (pid inside, 0600). Stale locks (dead pid
 * or malformed) are replaced atomically via tmp + rename.
 */
export function acquireLock(path: string): AcquireLockResult {
	try {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	} catch {
		// let openSync report the error
	}
	const pid = process.pid;
	const makeHandle = (): LockHandle => ({
		path,
		pid,
		release(): void {
			if (readLockPidValue(path) !== pid) return;
			try {
				rmSync(path, { force: true });
			} catch {
				// ignore
			}
		},
	});
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			const fd = openSync(path, "wx", 0o600);
			try {
				writeSync(fd, `${pid}\n`);
			} finally {
				closeSync(fd);
			}
			return { ok: true, lock: makeHandle() };
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") return { ok: false, pid: null };
			const existing = readLockPidValue(path);
			if (existing !== null && isProcessAlive(existing)) return { ok: false, pid: existing };
			// Stale/malformed: replace atomically.
			try {
				const tmp = `${path}.${pid}.tmp`;
				const fd = openSync(tmp, "wx", 0o600);
				try {
					writeSync(fd, `${pid}\n`);
				} finally {
					closeSync(fd);
				}
				try {
					const again = readLockPidValue(path);
					if (again !== null && again !== existing && isProcessAlive(again)) {
						rmSync(tmp, { force: true });
						return { ok: false, pid: again };
					}
				} catch {
					// proceed with replace
				}
				renameSync(tmp, path);
				if (readLockPidValue(path) !== pid) return { ok: false, pid: readLockPidValue(path) };
				return { ok: true, lock: makeHandle() };
			} catch {
				return { ok: false, pid: readLockPid(path) };
			}
		}
	}
	return { ok: false, pid: readLockPid(path) };
}

/** True when a Unix socket at `path` accepts connections (another listener exists). */
export function isSocketAccepting(socketPath: string, timeoutMs = 250): Promise<boolean> {
	return new Promise<boolean>((resolvePromise) => {
		let settled = false;
		const finish = (value: boolean) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			try {
				socket.destroy();
			} catch {
				// ignore
			}
			resolvePromise(value);
		};
		const socket = connect({ path: socketPath });
		const timer = setTimeout(() => finish(false), timeoutMs);
		timer.unref?.();
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
	});
}

export function fileExists(path: string): boolean {
	try {
		statSync(path);
		return true;
	} catch {
		return false;
	}
}

/** Removes a stale socket file (only when nothing is accepting on it). */
export async function removeStaleSocket(socketPath: string): Promise<boolean> {
	if (!fileExists(socketPath)) return false;
	if (await isSocketAccepting(socketPath)) return false;
	try {
		rmSync(socketPath, { force: true });
		return true;
	} catch {
		return false;
	}
}
