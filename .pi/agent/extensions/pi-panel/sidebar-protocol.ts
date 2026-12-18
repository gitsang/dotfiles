/**
 * Wire protocol + shared on-disk paths for the pi-panel sidebar daemon.
 *
 * One sidebar renderer daemon runs per (storeDir, tmuxServerId). Every sidebar
 * pane talks to it over a Unix domain socket in $XDG_RUNTIME_DIR/pi-panel/
 * (NDJSON: one JSON object per line). The daemon holds the only store watch and
 * the only render pass; panes only paint frames and report input.
 *
 * This module is intentionally dependency-free (node builtins only) so the
 * daemon, the node viewer, the CLI (ensure-all / close-all / status) and tests
 * can all import it without cycles.
 */
import { createHash } from "node:crypto";
import { mkdirSync, openSync, closeSync, readFileSync, renameSync, rmSync, writeSync, chmodSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { SidebarHit, SidebarLogicalRow } from "./sidebar.ts";

export const SIDEBAR_PROTO = 1;

export const SIDEBAR_SOCKET_DIRNAME = "pi-panel";

/** Sidebar UI state file (shared collapsed set); lives in the status store dir. */
export const SIDEBAR_UI_STATE_FILE = "sidebar-ui.json";
export const SIDEBAR_UI_LOCK_FILE = "sidebar-ui.lock";

const SOCKET_PATH_MAX = 100;
const LOCK_PID_RE = /^[1-9]\d*$/;
const HASH_LENGTH = 12;

/** Module-local copy of pi-status/tmux.ts's tmuxServerId (stable across the server's lifetime). */
export function tmuxServerIdFromEnv(tmuxEnvironment: string | undefined): string | undefined {
	if (tmuxEnvironment === undefined || tmuxEnvironment.length === 0) return undefined;
	const match = /^(.*,[1-9]\d*),\d+$/.exec(tmuxEnvironment);
	return match?.[1] ?? tmuxEnvironment;
}

export function sidebarHash(value: string): string {
	return createHash("sha256").update(value).digest("hex").slice(0, HASH_LENGTH);
}

/** Runtime dir holding sidecar sockets; never derived from the store directory. */
export function sidebarRuntimeDir(env: NodeJS.ProcessEnv = process.env): string {
	const xdg = env.XDG_RUNTIME_DIR;
	const base = xdg !== undefined && xdg.length > 0 ? xdg : tmpdir();
	const uid = typeof process.getuid === "function" ? process.getuid() : 0;
	const dir = xdg !== undefined && xdg.length > 0 ? join(base, SIDEBAR_SOCKET_DIRNAME) : join(base, `${SIDEBAR_SOCKET_DIRNAME}-${uid}`);
	return dir;
}

/** Deterministic UDS path for the daemon serving (storeDir, serverId). */
export function sidebarDaemonSocketPath(
	storeDir: string,
	serverId: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	const dir = sidebarRuntimeDir(env);
	const name = `d-${sidebarHash(`${storeDir}\u0000${serverId}`)}.sock`;
	const path = join(dir, name);
	if (Buffer.byteLength(path) > SOCKET_PATH_MAX) {
		// Extremely long XDG_RUNTIME_DIR: fall back to /tmp under a per-uid dir.
		const uid = typeof process.getuid === "function" ? process.getuid() : 0;
		return join(tmpdir(), `${SIDEBAR_SOCKET_DIRNAME}-${uid}`, name);
	}
	return path;
}

export function sidebarDaemonLockPath(storeDir: string, serverId: string): string {
	return join(storeDir, `sidebar-daemon-${sidebarHash(serverId)}.lock`);
}

export function ensureSidebarRuntimeDir(env: NodeJS.ProcessEnv = process.env): string {
	const dir = sidebarRuntimeDir(env);
	try {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		try {
			chmodSync(dir, 0o700);
		} catch {
			// Best effort: existing dir might be owned by a previous uid setup.
		}
	} catch {
		// Let the caller's bind fail with a useful error.
	}
	return dir;
}

export interface SidebarDaemonLock {
	readonly path: string;
	readonly pid: number;
	release(): void;
}

function readLockPid(path: string): number | null {
	try {
		const raw = readFileSync(path, "utf8").trim();
		if (!LOCK_PID_RE.test(raw)) return null;
		return Number.parseInt(raw, 10);
	} catch {
		return null;
	}
}

export function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		return code === "EPERM";
	}
}

/** Pid recorded in the daemon lock file, or null when missing/malformed/dead. */
export function readLiveDaemonLockPid(storeDir: string, serverId: string): number | null {
	const path = sidebarDaemonLockPath(storeDir, serverId);
	const pid = readLockPid(path);
	if (pid === null || !isPidAlive(pid)) return null;
	return pid;
}

/**
 * Acquire the per-(store, server) daemon singleton lock. Returns null when a
 * live daemon already owns it. A stale lock (dead pid / malformed) is replaced
 * atomically via a tmp file + rename.
 */
export function acquireDaemonLock(storeDir: string, serverId: string): SidebarDaemonLock | null {
	const path = sidebarDaemonLockPath(storeDir, serverId);
	try {
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	} catch {
		// ignore
	}
	const pid = process.pid;
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			const fd = openSync(path, "wx", 0o600);
			try {
				writeSync(fd, `${pid}\n`);
			} finally {
				closeSync(fd);
			}
			return {
				path,
				pid,
				release(): void {
					const current = readLockPid(path);
					if (current !== pid) return;
					try {
						rmSync(path, { force: true });
					} catch {
						// ignore
					}
				},
			};
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== "EEXIST") return null;
			const existing = readLockPid(path);
			if (existing !== null && isPidAlive(existing)) return null;
			// Stale or malformed: replace atomically.
			try {
				const tmp = `${path}.${pid}.tmp`;
				const fd = openSync(tmp, "wx", 0o600);
				try {
					writeSync(fd, `${pid}\n`);
				} finally {
					closeSync(fd);
				}
				try {
					const stat = statSync(path, { throwIfNoEntry: false });
					if (stat !== undefined && stat !== null) {
						const again = readLockPid(path);
						if (again !== null && again !== existing && isPidAlive(again)) {
							rmSync(tmp, { force: true });
							return null;
						}
					}
				} catch {
					// proceed with replace
				}
				renameSync(tmp, path);
				const now = readLockPid(path);
				if (now !== pid) return null;
				return {
					path,
					pid,
					release(): void {
						if (readLockPid(path) !== pid) return;
						try {
							rmSync(path, { force: true });
						} catch {
							// ignore
						}
					},
				};
			} catch {
				return null;
			}
		}
	}
	return null;
}

// ---------------------------------------------------------------------------
// Wire messages (NDJSON)
// ---------------------------------------------------------------------------

export interface SidebarAgentRef {
	agentId: string;
	paneId?: string;
	windowId?: string;
	serverId?: string;
}

export interface SidebarClientHello {
	t: "hello";
	proto: number;
	/** "node" | "painter" — diagnostics only. */
	client?: string;
	paneId?: string;
	windowId?: string;
	sessionId?: string;
	/** true: list every agent on the tmux server; false: only this client's tmux session. */
	allSessions: boolean;
	/** render width in terminal cells (clamped 4..500 by the daemon) */
	width: number;
	color: boolean;
}

export interface SidebarClientResize {
	t: "resize";
	width: number;
}

export interface SidebarClientToggle {
	t: "toggle";
	agentId: string;
}

export interface SidebarClientPing {
	t: "ping";
}

export type SidebarClientMessage =
	| SidebarClientHello
	| SidebarClientResize
	| SidebarClientToggle
	| SidebarClientPing;

export interface SidebarDaemonHelloOk {
	t: "hello_ok";
	proto: number;
	pid: number;
	seq: number;
}

export interface SidebarDaemonBye {
	t: "bye";
	reason: string;
}

export interface SidebarDaemonError {
	t: "error";
	message: string;
}

export interface SidebarDaemonPong {
	t: "pong";
	seq: number;
}

export interface SidebarDaemonFrame {
	t: "frame";
	/** monotonic per-daemon frame counter (informational) */
	seq: number;
	/** render width of this frame */
	width: number;
	totalRows: number;
	animating: boolean;
	/** collapsed agent ids currently applied to this frame */
	collapsed: string[];
	/** logical rows (viewport-independent); clipping/scroll/focus are client-side */
	rows: SidebarLogicalRow[];
	/** logical-row hits (row = index into `rows`) */
	hits: SidebarHit[];
	/** every agent card present in this frame (for focus resolution) */
	agents: SidebarAgentRef[];
	/** active pane id per tmux window id (single tmux query for all clients) */
	activePaneByWindow: Record<string, string>;
	/** total live records in the store (for --exit-when-empty) */
	storeRecordCount: number;
}

export type SidebarDaemonMessage =
	| SidebarDaemonHelloOk
	| SidebarDaemonFrame
	| SidebarDaemonPong
	| SidebarDaemonBye
	| SidebarDaemonError;

export function encodeMessage(message: SidebarClientMessage | SidebarDaemonMessage): string {
	return `${JSON.stringify(message)}\n`;
}

/**
 * Split an accumulated NDJSON buffer into complete messages. Malformed lines are
 * skipped (returned in `bad`) so one corrupt line cannot wedge a connection.
 */
export function decodeMessages<T = SidebarClientMessage | SidebarDaemonMessage>(
	buffer: string,
): { messages: T[]; bad: number; rest: string } {
	const messages: T[] = [];
	let bad = 0;
	let start = 0;
	let newline = buffer.indexOf("\n", start);
	while (newline >= 0) {
		const line = buffer.slice(start, newline).trim();
		start = newline + 1;
		if (line.length > 0) {
			try {
				const parsed = JSON.parse(line) as unknown;
				if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
					messages.push(parsed as T);
				} else {
					bad += 1;
				}
			} catch {
				bad += 1;
			}
		}
		newline = buffer.indexOf("\n", start);
	}
	return { messages, bad, rest: buffer.slice(start) };
}
