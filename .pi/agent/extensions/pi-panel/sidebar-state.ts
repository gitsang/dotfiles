/**
 * Shared sidebar UI state: the collapsed agent set, persisted in
 * `<storeDir>/sidebar-ui.json` and consumed by the sidebar daemon (sole writer
 * in daemon mode) and local-mode watchers.
 *
 * The file is guarded by a small lock file (`sidebar-ui.lock`, created with
 * O_EXCL) so concurrent processes never lose a toggle. Every write re-reads the
 * current state under the lock, applies the change, bumps `rev` only when the
 * collapsed set actually changes, and replaces the file atomically via a tmp
 * file + rename.
 */
import {
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	watch,
	writeSync,
} from "node:fs";
import type { FSWatcher } from "node:fs";
import { basename, dirname, join } from "node:path";
import { SIDEBAR_UI_LOCK_FILE, SIDEBAR_UI_STATE_FILE } from "./sidebar-protocol.ts";

export interface SidebarUiState {
	rev: number;
	collapsed: string[];
}

export interface SidebarUiStateHandle {
	read(): SidebarUiState;
	toggle(agentId: string): SidebarUiState;
	setCollapsed(agentId: string, collapsed: boolean): SidebarUiState;
	subscribe(onChange: (state: SidebarUiState) => void): () => void;
	close(): void;
}

const LOCK_RETRY_ATTEMPTS = 50;
const LOCK_RETRY_MS = 4;
const STALE_LOCK_MS = 2000;
const SUBSCRIBE_DEBOUNCE_MS = 20;

/** Synchronous sleep; Atomics.wait on a throwaway buffer blocks this thread only. */
const SLEEP_BUFFER = new Int32Array(new SharedArrayBuffer(4));
function sleepSync(ms: number): void {
	Atomics.wait(SLEEP_BUFFER, 0, 0, ms);
}

export function sidebarUiStatePath(storeDir: string): string {
	return join(storeDir, SIDEBAR_UI_STATE_FILE);
}

export function collapsedSetFromState(state: SidebarUiState): Set<string> {
	return new Set(state.collapsed);
}

function emptyState(): SidebarUiState {
	return { rev: 0, collapsed: [] };
}

/** Normalize an arbitrary parsed JSON value: strings only, deduped, sorted. */
function normalizeState(raw: unknown): SidebarUiState {
	if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return emptyState();
	const candidate = raw as { rev?: unknown; collapsed?: unknown };
	if (!Array.isArray(candidate.collapsed)) return emptyState();
	const collapsed: string[] = [];
	const seen = new Set<string>();
	for (const entry of candidate.collapsed) {
		if (typeof entry !== "string") continue;
		if (seen.has(entry)) continue;
		seen.add(entry);
		collapsed.push(entry);
	}
	collapsed.sort();
	const rev =
		typeof candidate.rev === "number" && Number.isInteger(candidate.rev) && candidate.rev >= 0
			? candidate.rev
			: 0;
	return { rev, collapsed };
}

function readStateFile(path: string): SidebarUiState {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return emptyState();
	}
	try {
		return normalizeState(JSON.parse(raw));
	} catch {
		return emptyState();
	}
}

function writeStateFile(path: string, state: SidebarUiState): void {
	const dir = dirname(path);
	mkdirSync(dir, { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	try {
		const fd = openSync(tmp, "w", 0o600);
		try {
			writeSync(fd, `${JSON.stringify(state)}\n`);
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

/**
 * Acquire the store lock. Retries ~50 × 4ms; a lock file whose mtime is older
 * than 2000ms is treated as stale and removed. Returns false only when the
 * lock could not be created for a reason other than contention or after all
 * retries were exhausted.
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
					// retry; openSync will report a persistent error
				}
				continue;
			}
			if (code !== "EEXIST") return false;
			let stale = false;
			try {
				const stat = statSync(lockPath);
				stale = Date.now() - stat.mtimeMs > STALE_LOCK_MS;
			} catch {
				// lock vanished between open and stat — retry immediately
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
		const raw = readFileSync(lockPath, "utf8").trim();
		if (raw !== `${process.pid}`) return;
	} catch {
		return;
	}
	try {
		rmSync(lockPath, { force: true });
	} catch {
		// best effort
	}
}

export function createSidebarUiState(storeDir: string): SidebarUiStateHandle {
	const path = sidebarUiStatePath(storeDir);
	const lockPath = join(storeDir, SIDEBAR_UI_LOCK_FILE);
	const subscribers = new Set<() => void>();
	let closed = false;

	const read = (): SidebarUiState => {
		const state = readStateFile(path);
		return { rev: state.rev, collapsed: [...state.collapsed] };
	};

	/**
	 * Lock-protected read-modify-write. `mutate` returns the desired collapsed
	 * set (or null to express "no change"); `rev` bumps only when the resulting
	 * set differs from the current one.
	 */
	const update = (mutate: (current: Set<string>) => Set<string> | null): SidebarUiState => {
		const locked = acquireLock(lockPath);
		try {
			const current = readStateFile(path);
			const desired = mutate(new Set(current.collapsed));
			if (desired === null) return { rev: current.rev, collapsed: [...current.collapsed] };
			const nextCollapsed = [...new Set(desired)].sort();
			if (
				nextCollapsed.length === current.collapsed.length &&
				nextCollapsed.every((id, index) => id === current.collapsed[index])
			) {
				return { rev: current.rev, collapsed: [...current.collapsed] };
			}
			const next: SidebarUiState = { rev: current.rev + 1, collapsed: nextCollapsed };
			writeStateFile(path, next);
			return { rev: next.rev, collapsed: [...next.collapsed] };
		} finally {
			if (locked) releaseLock(lockPath);
		}
	};

	const toggle = (agentId: string): SidebarUiState =>
		update((current) => {
			if (current.has(agentId)) current.delete(agentId);
			else current.add(agentId);
			return current;
		});

	const setCollapsed = (agentId: string, collapsed: boolean): SidebarUiState =>
		update((current) => {
			const has = current.has(agentId);
			if (collapsed === has) return null;
			if (collapsed) current.add(agentId);
			else current.delete(agentId);
			return current;
		});

	const subscribe = (onChange: (state: SidebarUiState) => void): (() => void) => {
		if (closed) return () => {};
		const name = basename(path);
		let watcher: FSWatcher | null = null;
		let timer: NodeJS.Timeout | null = null;
		let stopped = false;
		const stop = (): void => {
			if (stopped) return;
			stopped = true;
			if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
			if (watcher !== null) {
				try {
					watcher.close();
				} catch {
					// best effort
				}
				watcher = null;
			}
			subscribers.delete(stop);
		};
		try {
			watcher = watch(storeDir, { persistent: false }, (_event, filename) => {
				if (stopped) return;
				if (typeof filename === "string" && basename(filename) !== name) return;
				if (timer !== null) clearTimeout(timer);
				timer = setTimeout(() => {
					timer = null;
					if (stopped) return;
					try {
						onChange(read());
					} catch {
						// listener failures must not break the watcher
					}
				}, SUBSCRIBE_DEBOUNCE_MS);
			});
			watcher.on("error", () => {
				stop();
			});
		} catch {
			// storeDir missing or watch unsupported: no-op subscription
			return () => {};
		}
		subscribers.add(stop);
		return stop;
	};

	const close = (): void => {
		if (closed) return;
		closed = true;
		for (const stop of [...subscribers]) stop();
		subscribers.clear();
	};

	return { read, toggle, setCollapsed, subscribe, close };
}
