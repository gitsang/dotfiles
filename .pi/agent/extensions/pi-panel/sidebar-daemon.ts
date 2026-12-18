/**
 * Central sidebar renderer daemon.
 *
 * One daemon runs per (storeDir, tmuxServerId). It owns the store watch, the
 * shared collapsed state file (sole writer in daemon mode), and every render
 * pass; clients (the node watch viewer and the Go painter) connect over a Unix
 * domain socket and receive viewport-independent logical frames (NDJSON). All
 * presentation concerns (scroll, focus, clipping) are resolved client-side.
 *
 * Frame caching: one cache entry per frame key `(scopeKey, width, color)`. The
 * rendered content (excluding `seq`) is compared against the cached entry; when
 * it is byte-identical the cached JSON and `seq` are reused and nothing is
 * sent, otherwise `seq` is bumped (globally monotonic) and every client for that
 * key gets the new frame (per-client backpressure keeps at most one pending
 * frame).
 *
 * Scope: records are filtered to `record.tmux?.serverId === serverId`; clients
 * with `allSessions: false` get only records whose pane is in
 * `tmux list-panes -s -t <sessionId> -F '#{pane_id}'` (re-queried once per
 * refresh). If that query fails or returns nothing, the session's pane set is
 * empty for that refresh, so the client sees the empty-state rows until tmux
 * answers again. An unresolved session (no `sessionId` in hello and the
 * `display-message` probe failed) keeps the distinct scope key `session:?`
 * with an empty pane set.
 *
 * Never writes to stdout/stderr; socket/client errors just drop the client.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";
import { StatusStore } from "../pi-status/store.ts";
import type { ProcessStatusRecord } from "../pi-status/store.ts";
import { renderSidebarLogicalFrame } from "./sidebar.ts";
import type { SidebarHit } from "./sidebar.ts";
import { invokeTmux } from "./sidebar-input.ts";
import type { TmuxRunner } from "./sidebar-input.ts";
import {
	SIDEBAR_PROTO,
	acquireDaemonLock,
	decodeMessages,
	encodeMessage,
	ensureSidebarRuntimeDir,
	sidebarDaemonSocketPath,
	tmuxServerIdFromEnv,
} from "./sidebar-protocol.ts";
import type {
	SidebarClientHello,
	SidebarClientMessage,
	SidebarDaemonFrame,
} from "./sidebar-protocol.ts";
import { collapsedSetFromState, createSidebarUiState } from "./sidebar-state.ts";
import type { SidebarUiState, SidebarUiStateHandle } from "./sidebar-state.ts";

const DEFAULT_TICK_MS = 1000;
const DEFAULT_FRAME_GAP_MS = 100;
const DEFAULT_HOST_PROBE_MS = 500;
const DEFAULT_IDLE_MS = 60_000;
const MIN_WIDTH = 4;
const MAX_WIDTH = 500;
const DEFAULT_WIDTH = 80;
/** Incomplete-line buffer cap; an unterminated line beyond this drops the client. */
const MAX_CLIENT_BUFFER = 256 * 1024;
/** Coalesce bursts of store/state watch events into one refresh. */
const WAKE_DEBOUNCE_MS = 10;
/** Scope-key suffix when a session-scoped client's session cannot be resolved. */
const UNRESOLVED_SESSION = "?";

export interface DaemonRunOptions {
	store: string;
	env: NodeJS.ProcessEnv;
	/** tmux runner; defaults to spawnSync("tmux", ...) returning "" on failure */
	run?: TmuxRunner;
	now?: () => number;
	tickMs?: number;
	frameGapMs?: number;
	hostProbeMs?: number;
	/** exit when no clients are connected for this long; 0 = never */
	idleMs?: number;
	/** test override for the socket path */
	socketPath?: string;
}

type FrameContent = Omit<SidebarDaemonFrame, "t" | "seq">;

interface KeyInfo {
	/** "*" for all-sessions clients, otherwise `session:<id>` */
	scopeKey: string;
	allSessions: boolean;
	sessionId?: string;
	/** client window id (client-side focus hint; never affects the frame) */
	windowId?: string;
	width: number;
	color: boolean;
}

interface KeyCache {
	seq: number;
	contentJson: string;
	json: string;
	animating: boolean;
}

interface ClientState {
	socket: Socket;
	keyInfo: KeyInfo | null;
	key: string;
	ready: boolean;
	rejected: boolean;
	closed: boolean;
	buffer: string;
	inFlight: boolean;
	pendingJson: string | null;
	pendingSeq: number;
	lastSentKey: string;
	lastSentSeq: number;
}

interface Snapshot {
	t: number;
	records: ProcessStatusRecord[];
	serverRecords: ProcessStatusRecord[];
	activePaneByWindow: Record<string, string>;
	sessionPanes: Map<string, Set<string>>;
}

function defaultTmuxRun(args: string[]): string {
	const result = spawnSync("tmux", args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		timeout: 1500,
	});
	if (result.error) return "";
	if (result.status !== 0) return "";
	return (result.stdout ?? "").trim();
}

function clampWidth(value: unknown): number {
	const numeric = typeof value === "number" && Number.isFinite(value) ? value : DEFAULT_WIDTH;
	return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.trunc(numeric)));
}

/** Frame cache key: (scopeKey, width, color). */
function frameKey(scopeKey: string, width: number, color: boolean): string {
	return `${scopeKey}\u0000${width}\u0000${color ? "1" : "0"}`;
}

export function runDaemon(options: DaemonRunOptions): Promise<number> {
	const env = options.env;
	const storeDir = options.store;
	const run = options.run ?? defaultTmuxRun;
	const now = options.now ?? Date.now;
	const tickMs = options.tickMs ?? DEFAULT_TICK_MS;
	const frameGapMs = options.frameGapMs ?? DEFAULT_FRAME_GAP_MS;
	const hostProbeMs = options.hostProbeMs ?? DEFAULT_HOST_PROBE_MS;
	const idleMs = options.idleMs ?? DEFAULT_IDLE_MS;
	const serverId = tmuxServerIdFromEnv(env.TMUX) ?? "default";
	const socketPath = options.socketPath ?? sidebarDaemonSocketPath(storeDir, serverId, env);

	const lock = acquireDaemonLock(storeDir, serverId);
	if (lock === null) return Promise.resolve(0);

	return new Promise<number>((resolve) => {
		let finished = false;
		let server: Server | null = null;
		let statusStore: StatusStore | null = null;
		let stateHandle: SidebarUiStateHandle | null = null;
		let unsubscribeStore: () => void = () => {};
		let unsubscribeState: () => void = () => {};
		let tickTimer: NodeJS.Timeout | null = null;
		let animTimer: NodeJS.Timeout | null = null;
		let wakeTimer: NodeJS.Timeout | null = null;
		let idleTimer: NodeJS.Timeout | null = null;

		const clients = new Map<Socket, ClientState>();
		const keyCaches = new Map<string, KeyCache>();
		let collapsed: Set<string> = new Set<string>();
		let cachedRecords: ProcessStatusRecord[] = [];
		let cachedActivePanes: Record<string, string> = {};
		let cachedSessionPanes = new Map<string, Set<string>>();
		let lastHostProbeAt: number | null = null;
		let seq = 0;

		function handleSignal(): void {
			finish();
		}

		function finish(): void {
			if (finished) return;
			finished = true;
			if (tickTimer !== null) {
				clearInterval(tickTimer);
				tickTimer = null;
			}
			if (animTimer !== null) {
				clearInterval(animTimer);
				animTimer = null;
			}
			if (wakeTimer !== null) {
				clearTimeout(wakeTimer);
				wakeTimer = null;
			}
			if (idleTimer !== null) {
				clearTimeout(idleTimer);
				idleTimer = null;
			}
			try {
				unsubscribeStore();
			} catch {
				// ignore
			}
			try {
				unsubscribeState();
			} catch {
				// ignore
			}
			try {
				stateHandle?.close();
			} catch {
				// ignore
			}
			stateHandle = null;
			for (const socket of [...clients.keys()]) {
				try {
					socket.destroy();
				} catch {
					// ignore
				}
			}
			clients.clear();
			keyCaches.clear();
			if (server !== null) {
				const closing = server;
				server = null;
				try {
					closing.close();
				} catch {
					// ignore
				}
			}
			try {
				statusStore?.close();
			} catch {
				// ignore
			}
			statusStore = null;
			try {
				rmSync(socketPath, { force: true });
			} catch {
				// ignore
			}
			try {
				lock.release();
			} catch {
				// ignore
			}
			process.removeListener("SIGINT", handleSignal);
			process.removeListener("SIGTERM", handleSignal);
			resolve(0);
		}

		// ------------------------------------------------------------------
		// Render inputs
		// ------------------------------------------------------------------

		function readRecords(): ProcessStatusRecord[] {
			if (statusStore === null) return [];
			try {
				return statusStore.list();
			} catch {
				return [];
			}
		}

		/** Active pane per tmux window id; one `list-panes -a` call, throttled to hostProbeMs. */
		function probeActivePanes(t: number): Record<string, string> {
			if (lastHostProbeAt !== null && hostProbeMs > 0 && t - lastHostProbeAt < hostProbeMs) {
				return cachedActivePanes;
			}
			lastHostProbeAt = t;
			const output = invokeTmux(run, [
				"list-panes",
				"-a",
				"-F",
				"#{window_id}\t#{pane_id}\t#{pane_active}",
			]);
			const map = new Map<string, string>();
			for (const rawLine of output.split(/\r?\n/)) {
				const line = rawLine.trim();
				if (line.length === 0) continue;
				const parts = line.split("\t");
				if (parts.length < 3) continue;
				const windowId = (parts[0] ?? "").trim();
				const paneId = (parts[1] ?? "").trim();
				const active = (parts[2] ?? "").trim();
				if (active !== "1" || windowId.length === 0 || paneId.length === 0) continue;
				map.set(windowId, paneId);
			}
			// Sorted keys keep the embedded JSON (and therefore frame equality) stable.
			const sorted: Record<string, string> = {};
			for (const windowId of [...map.keys()].sort()) {
				sorted[windowId] = map.get(windowId) as string;
			}
			cachedActivePanes = sorted;
			return sorted;
		}

		/** Pane ids of a tmux session; empty set when the session is unknown or tmux fails. */
		function querySessionPanes(sessionId: string): Set<string> {
			const panes = new Set<string>();
			if (sessionId.length === 0 || sessionId === UNRESOLVED_SESSION) return panes;
			const output = invokeTmux(run, [
				"list-panes",
				"-s",
				"-t",
				sessionId,
				"-F",
				"#{pane_id}",
			]);
			for (const rawLine of output.split(/\r?\n/)) {
				const line = rawLine.trim();
				if (line.length > 0) panes.add(line);
			}
			return panes;
		}

		function filterScopedRecords(
			serverRecords: ProcessStatusRecord[],
			info: KeyInfo,
			sessionPanes: Map<string, Set<string>>,
		): ProcessStatusRecord[] {
			if (info.allSessions) return serverRecords;
			const panes =
				info.sessionId !== undefined ? sessionPanes.get(info.sessionId) : undefined;
			if (panes === undefined || panes.size === 0) return [];
			return serverRecords.filter(
				(record) => record.tmux !== undefined && panes.has(record.tmux.paneId),
			);
		}

		/** Render one key; returns true when its frame content changed (new seq, broadcast). */
		function updateKeyFrame(key: string, info: KeyInfo, snapshot: Snapshot): boolean {
			const scoped = filterScopedRecords(
				snapshot.serverRecords,
				info,
				snapshot.sessionPanes,
			);
			const frame = renderSidebarLogicalFrame(scoped, {
				now: snapshot.t,
				color: info.color,
				width: info.width,
				serverId,
				collapsed,
			});
			const content: FrameContent = {
				width: info.width,
				totalRows: frame.totalRows,
				animating: frame.animating,
				collapsed: [...collapsed].sort(),
				rows: frame.rows,
				hits: frame.hits,
				agents: frame.agents,
				activePaneByWindow: snapshot.activePaneByWindow,
				storeRecordCount: snapshot.records.length,
			};
			const contentJson = JSON.stringify(content);
			const existing = keyCaches.get(key);
			if (existing !== undefined && existing.contentJson === contentJson) return false;
			seq += 1;
			const message: SidebarDaemonFrame = { t: "frame", seq, ...content };
			keyCaches.set(key, {
				seq,
				contentJson,
				json: encodeMessage(message),
				animating: frame.animating,
			});
			return true;
		}

		function updateAnimationTimer(): void {
			if (finished) return;
			let animating = false;
			for (const cache of keyCaches.values()) {
				if (cache.animating) {
					animating = true;
					break;
				}
			}
			if (!animating) {
				if (animTimer !== null) {
					clearInterval(animTimer);
					animTimer = null;
				}
				return;
			}
			if (animTimer !== null) return;
			animTimer = setInterval(() => {
				refresh("animation");
			}, Math.max(1, frameGapMs));
		}

		/**
		 * `full`: read the store once, probe tmux (active panes throttled by
		 * hostProbeMs, session panes once per needed session), render every
		 * connected client's key and broadcast changed frames.
		 * `animation`: redraw from the cached records/panes at the current `now`
		 * only (no store read, no tmux call).
		 */
		function refresh(mode: "full" | "animation"): void {
			if (finished) return;
			let hasReadyClient = false;
			for (const client of clients.values()) {
				if (client.ready && !client.closed) {
					hasReadyClient = true;
					break;
				}
			}
			if (!hasReadyClient) {
				keyCaches.clear();
				updateAnimationTimer();
				return;
			}
			const t = now();
			let records: ProcessStatusRecord[];
			let activePaneByWindow: Record<string, string>;
			let sessionPanes: Map<string, Set<string>>;
			if (mode === "full") {
				records = readRecords();
				cachedRecords = records;
				activePaneByWindow = probeActivePanes(t);
				sessionPanes = new Map<string, Set<string>>();
				for (const client of clients.values()) {
					if (!client.ready || client.closed || client.keyInfo === null) continue;
					const info = client.keyInfo;
					if (info.allSessions || info.sessionId === undefined) continue;
					if (sessionPanes.has(info.sessionId)) continue;
					sessionPanes.set(info.sessionId, querySessionPanes(info.sessionId));
				}
				cachedSessionPanes = sessionPanes;
			} else {
				records = cachedRecords;
				activePaneByWindow = cachedActivePanes;
				sessionPanes = cachedSessionPanes;
			}
			const serverRecords = records.filter(
				(record) => record.tmux !== undefined && record.tmux.serverId === serverId,
			);
			const keyInfos = new Map<string, KeyInfo>();
			for (const client of clients.values()) {
				if (!client.ready || client.closed || client.keyInfo === null) continue;
				if (!keyInfos.has(client.key)) keyInfos.set(client.key, client.keyInfo);
			}
			const snapshot: Snapshot = {
				t,
				records,
				serverRecords,
				activePaneByWindow,
				sessionPanes,
			};
			const changed = new Set<string>();
			for (const [key, info] of keyInfos) {
				if (updateKeyFrame(key, info, snapshot)) changed.add(key);
			}
			for (const key of [...keyCaches.keys()]) {
				if (!keyInfos.has(key)) keyCaches.delete(key);
			}
			if (changed.size > 0) {
				for (const client of [...clients.values()]) {
					if (!client.ready || client.closed) continue;
					if (!changed.has(client.key)) continue;
					const cache = keyCaches.get(client.key);
					if (cache !== undefined) queueFrame(client, cache);
				}
			}
			updateAnimationTimer();
		}

		function wake(): void {
			if (finished || wakeTimer !== null) return;
			wakeTimer = setTimeout(() => {
				wakeTimer = null;
				refresh("full");
			}, WAKE_DEBOUNCE_MS);
		}

		// ------------------------------------------------------------------
		// Per-client writes + backpressure
		// ------------------------------------------------------------------

		/**
		 * Write one frame (or control reply) directly. Returns false when the
		 * socket buffer is full; the caller then stops writing frames until
		 * 'drain'. Control replies are tiny and may bypass the frame backpressure.
		 */
		function writeDirect(client: ClientState, json: string): boolean {
			if (client.closed) return true;
			try {
				const ok = client.socket.write(json);
				if (!ok) client.inFlight = true;
				return true;
			} catch {
				dropClient(client.socket);
				return false;
			}
		}

		function flushClient(client: ClientState): void {
			if (client.closed || client.inFlight || client.pendingJson === null) return;
			const json = client.pendingJson;
			const queuedSeq = client.pendingSeq;
			client.pendingJson = null;
			if (client.lastSentKey === client.key && client.lastSentSeq === queuedSeq) return;
			client.lastSentKey = client.key;
			client.lastSentSeq = queuedSeq;
			writeDirect(client, json);
		}

		function queueFrame(client: ClientState, cache: KeyCache): void {
			if (client.closed || !client.ready) return;
			if (
				client.pendingJson === null &&
				client.lastSentKey === client.key &&
				client.lastSentSeq === cache.seq
			) {
				return;
			}
			// Only the latest pending frame is kept; older pending frames are superseded.
			client.pendingJson = cache.json;
			client.pendingSeq = cache.seq;
			flushClient(client);
		}

		function dropClient(socket: Socket): void {
			const client = clients.get(socket);
			if (client === undefined) return;
			clients.delete(socket);
			client.closed = true;
			client.pendingJson = null;
			try {
				socket.destroy();
			} catch {
				// ignore
			}
			const usedKeys = new Set<string>();
			for (const other of clients.values()) {
				if (other.ready && !other.closed) usedKeys.add(other.key);
			}
			for (const key of [...keyCaches.keys()]) {
				if (!usedKeys.has(key)) keyCaches.delete(key);
			}
			updateAnimationTimer();
			if (clients.size === 0) armIdleTimer();
		}

		// ------------------------------------------------------------------
		// Idle exit
		// ------------------------------------------------------------------

		function disarmIdleTimer(): void {
			if (idleTimer !== null) {
				clearTimeout(idleTimer);
				idleTimer = null;
			}
		}

		function armIdleTimer(): void {
			if (finished || idleMs <= 0 || clients.size > 0 || idleTimer !== null) return;
			idleTimer = setTimeout(() => {
				idleTimer = null;
				if (clients.size === 0) finish();
			}, idleMs);
		}

		// ------------------------------------------------------------------
		// Client protocol
		// ------------------------------------------------------------------

		function sendErrorAndReject(client: ClientState, message: string): void {
			client.rejected = true;
			try {
				client.socket.end(encodeMessage({ t: "error", message }));
			} catch {
				dropClient(client.socket);
			}
		}

		function handleHello(client: ClientState, hello: SidebarClientHello): void {
			if (client.ready || client.rejected) return;
			if (hello.proto !== SIDEBAR_PROTO) {
				sendErrorAndReject(client, `unsupported proto: expected ${SIDEBAR_PROTO}`);
				return;
			}
			const allSessions = hello.allSessions === true;
			const width = clampWidth(hello.width);
			const color = hello.color === true;
			const windowId =
				typeof hello.windowId === "string" && hello.windowId.length > 0
					? hello.windowId
					: undefined;
			let sessionId: string | undefined;
			if (!allSessions) {
				const given = typeof hello.sessionId === "string" ? hello.sessionId.trim() : "";
				if (given.length > 0) {
					sessionId = given;
				} else {
					const paneId =
						typeof hello.paneId === "string" && hello.paneId.length > 0
							? hello.paneId
							: env.TMUX_PANE;
					if (paneId !== undefined && paneId.length > 0) {
						const resolved = invokeTmux(run, [
							"display-message",
							"-p",
							"-t",
							paneId,
							"#{session_id}",
						]);
						if (resolved.length > 0) sessionId = resolved;
					}
				}
			}
			const scopeKey = allSessions ? "*" : `session:${sessionId ?? UNRESOLVED_SESSION}`;
			client.keyInfo = { scopeKey, allSessions, sessionId, windowId, width, color };
			client.key = frameKey(scopeKey, width, color);
			client.ready = true;
			writeDirect(
				client,
				encodeMessage({ t: "hello_ok", proto: SIDEBAR_PROTO, pid: process.pid, seq }),
			);
			refresh("full");
			const cache = keyCaches.get(client.key);
			if (cache !== undefined) queueFrame(client, cache);
		}

		function handleResize(client: ClientState, widthValue: unknown): void {
			const info = client.keyInfo;
			if (info === null) return;
			const width = clampWidth(widthValue);
			if (width === info.width) return;
			client.keyInfo = { ...info, width };
			client.key = frameKey(info.scopeKey, width, info.color);
			refresh("full");
			const cache = keyCaches.get(client.key);
			if (cache !== undefined) queueFrame(client, cache);
		}

		function handleToggle(agentIdValue: unknown): void {
			if (typeof agentIdValue !== "string" || agentIdValue.length === 0) return;
			if (stateHandle === null) return;
			let next: SidebarUiState;
			try {
				next = stateHandle.toggle(agentIdValue);
			} catch {
				return;
			}
			// The daemon is the state file's single writer: apply the returned state
			// immediately and broadcast without waiting for the file watcher.
			collapsed = collapsedSetFromState(next);
			refresh("full");
		}

		function handleMessage(client: ClientState, message: SidebarClientMessage): void {
			const type = (message as { t?: unknown }).t;
			if (!client.ready) {
				if (type === "hello") handleHello(client, message as SidebarClientHello);
				return;
			}
			switch (type) {
				case "resize":
					handleResize(client, (message as { width?: unknown }).width);
					break;
				case "toggle":
					handleToggle((message as { agentId?: unknown }).agentId);
					break;
				case "ping":
					writeDirect(client, encodeMessage({ t: "pong", seq }));
					break;
				default:
					break;
			}
		}

		function handleData(client: ClientState, chunk: string): void {
			if (client.closed || client.rejected) return;
			client.buffer += chunk;
			const { messages, rest } = decodeMessages<SidebarClientMessage>(client.buffer);
			client.buffer = rest;
			if (client.buffer.length > MAX_CLIENT_BUFFER) {
				// One unterminated line past the cap: drop the connection.
				client.buffer = "";
				dropClient(client.socket);
				return;
			}
			for (const message of messages) {
				if (client.closed || client.rejected) return;
				handleMessage(client, message);
			}
		}

		function handleConnection(socket: Socket): void {
			if (finished) {
				try {
					socket.destroy();
				} catch {
					// ignore
				}
				return;
			}
			disarmIdleTimer();
			const client: ClientState = {
				socket,
				keyInfo: null,
				key: "",
				ready: false,
				rejected: false,
				closed: false,
				buffer: "",
				inFlight: false,
				pendingJson: null,
				pendingSeq: 0,
				lastSentKey: "",
				lastSentSeq: 0,
			};
			clients.set(socket, client);
			try {
				socket.setEncoding("utf8");
			} catch {
				// ignore
			}
			socket.on("data", (chunk: string | Buffer) => {
				handleData(client, typeof chunk === "string" ? chunk : chunk.toString("utf8"));
			});
			socket.on("drain", () => {
				client.inFlight = false;
				flushClient(client);
			});
			socket.on("error", () => {
				dropClient(socket);
			});
			socket.on("close", () => {
				dropClient(socket);
			});
		}

		// ------------------------------------------------------------------
		// Setup
		// ------------------------------------------------------------------

		try {
			try {
				statusStore = new StatusStore(storeDir);
			} catch {
				statusStore = null;
			}
			if (statusStore !== null) {
				unsubscribeStore = statusStore.subscribe(() => {
					wake();
				});
			}
			stateHandle = createSidebarUiState(storeDir);
			collapsed = collapsedSetFromState(stateHandle.read());
			unsubscribeState = stateHandle.subscribe((state) => {
				collapsed = collapsedSetFromState(state);
				wake();
			});
			ensureSidebarRuntimeDir(env);
			try {
				rmSync(socketPath, { force: true });
			} catch {
				// best effort
			}
			const created = createServer(handleConnection);
			server = created;
			created.on("error", () => {
				finish();
			});
			created.listen(socketPath, () => {
				try {
					chmodSync(socketPath, 0o600);
				} catch {
					// best effort
				}
				armIdleTimer();
			});
			if (tickMs > 0) {
				tickTimer = setInterval(() => {
					refresh("full");
				}, tickMs);
			}
			process.on("SIGINT", handleSignal);
			process.on("SIGTERM", handleSignal);
		} catch {
			finish();
		}
	});
}
