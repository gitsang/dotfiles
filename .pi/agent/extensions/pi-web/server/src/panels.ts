/**
 * Panel manager: watches `<runtimeDir>/panels/*.json` descriptors and speaks the
 * `pi-panel/sidebar@1` NDJSON protocol over each panel's UDS.
 *
 * - descriptor validation: proto 1, panelProto `pi-panel/sidebar@1`, live pid,
 *   fresh `updatedAt` (≤60s), socket path exists
 * - one UDS client per valid descriptor: `hello {proto:1, client:"webui",
 *   allSessions:true, width, color:false}` → `hello_ok` → `frame`s
 * - reconnect with backoff, cached last frame, fan-out to SSE subscribers
 * - actions: `resize`, `toggle`, `ping` forwarded verbatim
 */

import { mkdirSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { connect, type Socket } from "node:net";
import { join } from "node:path";
import { formatError, type LoggerLike } from "./log.ts";
import { LineDecoder } from "./extension-server.ts";
import { isRecord } from "./wire.ts";

export const PANEL_PROTO_VERSION = 1;
export const SUPPORTED_PANEL_PROTO = "pi-panel/sidebar@1";
export const PANEL_DESCRIPTOR_TTL_MS = 60_000;
export const DEFAULT_PANEL_WIDTH = 34;
export const DEFAULT_PANEL_RESCAN_MS = 2000;
export const DEFAULT_PANEL_PING_MS = 20_000;
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 5000;

export interface PanelTransport {
	kind: string;
	path: string;
}

export interface PanelDescriptor {
	proto: number;
	id: string;
	title: string;
	provider: string;
	panelProto: string;
	transport: PanelTransport;
	pid: number;
	updatedAt: number;
	storeDir?: string;
	tmuxServerId?: string;
	defaultWidth?: number;
}

export interface PanelRow {
	text: string;
	focused?: string;
	agentId?: string;
	animating?: boolean;
}

export interface PanelHit {
	row: number;
	kind: "jump" | "toggle";
	agentId: string;
	paneId?: string;
	windowId?: string;
	serverId?: string;
}

export interface PanelAgentRef {
	agentId: string;
	paneId?: string;
	windowId?: string;
	serverId?: string;
}

export interface PanelFrame {
	rows: PanelRow[];
	hits: PanelHit[];
	totalRows: number;
	animating: boolean;
	agents: PanelAgentRef[];
	collapsed?: string[];
	storeRecordCount?: number;
	width?: number;
	seq?: number;
}

export interface PanelStatus {
	descriptor: PanelDescriptor;
	available: boolean;
	error?: string;
}

export interface PanelSubscriber {
	send(event: string, data: unknown): void;
	close(): void;
	readonly closed: boolean;
}

export type PanelActionResult = { ok: true } | { ok: false; status: 400 | 404 | 502; error: string };

export interface PanelManagerOptions {
	panelsDir: string;
	log: LoggerLike;
	now?: () => number;
	rescanIntervalMs?: number;
	descriptorTtlMs?: number;
	reconnectBaseMs?: number;
	reconnectMaxMs?: number;
	pingIntervalMs?: number;
	/** Test hook: pid liveness check. */
	isPidAlive?: (pid: number) => boolean;
}

export function isPidAlive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Validates a raw descriptor object. Returns the normalized descriptor or null. */
export function validatePanelDescriptor(
	raw: unknown,
	nowMs: number,
	options: { ttlMs?: number; isPidAlive?: (pid: number) => boolean; socketExists?: (path: string) => boolean } = {},
): PanelDescriptor | null {
	if (!isRecord(raw)) return null;
	if (raw.proto !== PANEL_PROTO_VERSION) return null;
	if (raw.panelProto !== SUPPORTED_PANEL_PROTO) return null;
	const id = raw.id;
	const title = raw.title;
	const provider = raw.provider;
	if (typeof id !== "string" || !/^[A-Za-z0-9._-]+$/.test(id) || id.length > 128) return null;
	if (typeof provider !== "string" || provider.length === 0) return null;
	const transport = raw.transport;
	if (!isRecord(transport) || transport.kind !== "uds-ndjson") return null;
	const socketPath = transport.path;
	if (typeof socketPath !== "string" || socketPath.length === 0) return null;
	const pid = raw.pid;
	if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return null;
	const updatedAt = raw.updatedAt;
	if (typeof updatedAt !== "number" || !Number.isFinite(updatedAt)) return null;
	const ttl = options.ttlMs ?? PANEL_DESCRIPTOR_TTL_MS;
	const age = nowMs - updatedAt;
	if (age > ttl || age < -ttl) return null;
	const alive = options.isPidAlive ?? isPidAlive;
	if (!alive(pid)) return null;
	const exists = options.socketExists ?? ((path: string) => socketExists(path));
	if (!exists(socketPath)) return null;

	const descriptor: PanelDescriptor = {
		proto: PANEL_PROTO_VERSION,
		id,
		title: typeof title === "string" && title.trim().length > 0 ? title.trim() : id,
		provider,
		panelProto: SUPPORTED_PANEL_PROTO,
		transport: { kind: "uds-ndjson", path: socketPath },
		pid,
		updatedAt,
	};
	if (typeof raw.storeDir === "string") descriptor.storeDir = raw.storeDir;
	if (typeof raw.tmuxServerId === "string") descriptor.tmuxServerId = raw.tmuxServerId;
	if (typeof raw.defaultWidth === "number" && Number.isFinite(raw.defaultWidth) && raw.defaultWidth > 0) {
		descriptor.defaultWidth = Math.trunc(raw.defaultWidth);
	}
	return descriptor;
}

function socketExists(path: string): boolean {
	try {
		return statSync(path).isSocket();
	} catch {
		return false;
	}
}

function sanitizeRow(raw: unknown): PanelRow | null {
	if (!isRecord(raw) || typeof raw.text !== "string") return null;
	const row: PanelRow = { text: raw.text };
	if (typeof raw.focused === "string") row.focused = raw.focused;
	if (typeof raw.agentId === "string") row.agentId = raw.agentId;
	if (raw.animating === true) row.animating = true;
	return row;
}

function sanitizeHit(raw: unknown): PanelHit | null {
	if (!isRecord(raw)) return null;
	if (raw.kind !== "jump" && raw.kind !== "toggle") return null;
	if (typeof raw.agentId !== "string" || raw.agentId.length === 0) return null;
	const row = typeof raw.row === "number" && Number.isFinite(raw.row) ? Math.trunc(raw.row) : 0;
	const hit: PanelHit = { row, kind: raw.kind, agentId: raw.agentId };
	if (typeof raw.paneId === "string") hit.paneId = raw.paneId;
	if (typeof raw.windowId === "string") hit.windowId = raw.windowId;
	if (typeof raw.serverId === "string") hit.serverId = raw.serverId;
	return hit;
}

function sanitizeAgentRef(raw: unknown): PanelAgentRef | null {
	if (!isRecord(raw) || typeof raw.agentId !== "string" || raw.agentId.length === 0) return null;
	const ref: PanelAgentRef = { agentId: raw.agentId };
	if (typeof raw.paneId === "string") ref.paneId = raw.paneId;
	if (typeof raw.windowId === "string") ref.windowId = raw.windowId;
	if (typeof raw.serverId === "string") ref.serverId = raw.serverId;
	return ref;
}

/** Converts a pi-panel `frame` message into the browser-facing PanelFrame. */
export function parsePanelFrame(raw: Record<string, unknown>): PanelFrame | null {
	const rows: PanelRow[] = [];
	if (Array.isArray(raw.rows)) {
		for (const item of raw.rows) {
			const row = sanitizeRow(item);
			if (row) rows.push(row);
		}
	}
	const hits: PanelHit[] = [];
	if (Array.isArray(raw.hits)) {
		for (const item of raw.hits) {
			const hit = sanitizeHit(item);
			if (hit) hits.push(hit);
		}
	}
	const agents: PanelAgentRef[] = [];
	if (Array.isArray(raw.agents)) {
		for (const item of raw.agents) {
			const ref = sanitizeAgentRef(item);
			if (ref) agents.push(ref);
		}
	}
	const frame: PanelFrame = {
		rows,
		hits,
		totalRows: typeof raw.totalRows === "number" && Number.isFinite(raw.totalRows) ? Math.max(0, Math.trunc(raw.totalRows)) : rows.length,
		animating: raw.animating === true,
		agents,
	};
	if (Array.isArray(raw.collapsed)) frame.collapsed = raw.collapsed.filter((v): v is string => typeof v === "string");
	if (typeof raw.storeRecordCount === "number" && Number.isFinite(raw.storeRecordCount)) frame.storeRecordCount = Math.trunc(raw.storeRecordCount);
	if (typeof raw.width === "number" && Number.isFinite(raw.width)) frame.width = Math.trunc(raw.width);
	if (typeof raw.seq === "number" && Number.isFinite(raw.seq)) frame.seq = Math.trunc(raw.seq);
	return frame;
}

export function descriptorWidth(descriptor: PanelDescriptor): number {
	const raw = descriptor.defaultWidth ?? DEFAULT_PANEL_WIDTH;
	return Math.min(500, Math.max(4, Math.trunc(raw)));
}

interface PanelFeedEvents {
	onAvailabilityChange?: (feed: PanelFeed) => void;
	onFrame?: (feed: PanelFeed, frame: PanelFrame) => void;
}

class PanelFeed {
	descriptor: PanelDescriptor;
	available = false;
	error: string | null = null;
	frame: PanelFrame | null = null;
	private readonly options: PanelManagerOptions;
	private readonly log: LoggerLike;
	private readonly events: PanelFeedEvents;
	private readonly now: () => number;
	private socket: Socket | null = null;
	private decoder: LineDecoder | null = null;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private pingTimer: ReturnType<typeof setInterval> | null = null;
	private failures = 0;
	private stopped = false;
	private width: number;

	constructor(descriptor: PanelDescriptor, options: PanelManagerOptions, events: PanelFeedEvents) {
		this.descriptor = descriptor;
		this.options = options;
		this.log = options.log;
		this.events = events;
		this.now = options.now ?? Date.now;
		this.width = descriptorWidth(descriptor);
	}

	get id(): string {
		return this.descriptor.id;
	}

	start(): void {
		this.stopped = false;
		this.connect();
	}

	stop(): void {
		this.stopped = true;
		this.clearTimers();
		this.teardownSocket();
		this.setAvailable(false, "stopped");
	}

	private clearTimers(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
		if (this.pingTimer) {
			clearInterval(this.pingTimer);
			this.pingTimer = null;
		}
	}

	private teardownSocket(): void {
		const socket = this.socket;
		this.socket = null;
		this.decoder = null;
		if (socket) {
			try {
				socket.removeAllListeners();
				socket.on("error", () => {});
				socket.destroy();
			} catch {
				// ignore
			}
		}
	}

	updateDescriptor(next: PanelDescriptor): void {
		const oldPath = this.descriptor.transport.path;
		const oldWidth = this.width;
		this.descriptor = next;
		this.width = descriptorWidth(next);
		if (next.transport.path !== oldPath) {
			this.failures = 0;
			this.teardownSocket();
			this.clearTimers();
			this.setAvailable(false, "reconnecting");
			if (!this.stopped) this.connect();
		} else if (this.width !== oldWidth && this.available) {
			this.send({ t: "resize", width: this.width });
		}
	}

	private setAvailable(available: boolean, error: string | null = null): void {
		const changed = this.available !== available || this.error !== error;
		this.available = available;
		this.error = error;
		if (changed) {
			try {
				this.events.onAvailabilityChange?.(this);
			} catch (err) {
				this.log.error("panel availability handler failed", formatError(err));
			}
		}
	}

	private connect(): void {
		if (this.stopped) return;
		this.clearReconnect();
		this.teardownSocket();
		const socketPath = this.descriptor.transport.path;
		let socket: Socket;
		try {
			socket = connect({ path: socketPath });
		} catch (error) {
			this.scheduleReconnect(formatError(error));
			return;
		}
		this.socket = socket;
		const decoder = new LineDecoder({ maxFrameBytes: 8 * 1024 * 1024 });
		this.decoder = decoder;
		try {
			socket.setEncoding("utf8");
		} catch {
			// ignore
		}
		let connected = false;
		socket.on("connect", () => {
			if (this.socket !== socket || this.stopped) {
				try {
					socket.destroy();
				} catch {
					// ignore
				}
				return;
			}
			connected = true;
			this.send({
				t: "hello",
				proto: PANEL_PROTO_VERSION,
				client: "webui",
				allSessions: true,
				width: this.width,
				color: false,
			});
		});
		socket.on("data", (chunk: string | Buffer) => {
			if (this.socket !== socket) return;
			const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
			for (const line of decoder.push(text)) this.handleLine(line);
		});
		socket.on("error", (error) => {
			if (this.socket !== socket) return;
			this.log.debug("panel socket error", `${this.id}: ${formatError(error)}`);
		});
		socket.on("close", () => {
			if (this.socket !== socket) return;
			this.socket = null;
			this.decoder = null;
			this.setAvailable(false, connected ? "panel_disconnected" : "panel_unavailable");
			this.scheduleReconnect("connection closed");
		});
		this.startPingTimer();
	}

	private clearReconnect(): void {
		if (this.reconnectTimer) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
	}

	private scheduleReconnect(detail: string): void {
		if (this.stopped || this.reconnectTimer) return;
		this.failures += 1;
		const base = this.options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
		const max = this.options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
		const delay = Math.min(max, base * 2 ** Math.min(this.failures - 1, 20));
		this.log.debug("panel reconnect scheduled", `${this.id}: attempt ${this.failures} in ${delay}ms (${detail})`);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, delay);
		this.reconnectTimer.unref?.();
	}

	private startPingTimer(): void {
		if (this.pingTimer) clearInterval(this.pingTimer);
		const interval = this.options.pingIntervalMs ?? DEFAULT_PANEL_PING_MS;
		this.pingTimer = setInterval(() => {
			if (this.available) this.send({ t: "ping" });
		}, interval);
		this.pingTimer.unref?.();
	}

	private handleLine(line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch {
			this.log.debug("ignoring malformed panel frame", this.id);
			return;
		}
		if (!isRecord(parsed)) return;
		const t = parsed.t;
		if (t === "hello_ok") {
			this.failures = 0;
			this.setAvailable(true, null);
			return;
		}
		if (t === "frame") {
			const frame = parsePanelFrame(parsed);
			if (!frame) return;
			this.frame = frame;
			if (!this.available) this.setAvailable(true, null);
			try {
				this.events.onFrame?.(this, frame);
			} catch (error) {
				this.log.error("panel frame handler failed", formatError(error));
			}
			return;
		}
		if (t === "pong") return;
		if (t === "error") {
			this.log.warn("panel reported error", `${this.id}: ${typeof parsed.message === "string" ? parsed.message : "unknown"}`);
			return;
		}
		if (t === "bye") {
			this.log.debug("panel said bye", this.id);
			this.teardownSocket();
			this.setAvailable(false, "panel_said_bye");
			this.scheduleReconnect("panel said bye");
			return;
		}
	}

	send(record: Record<string, unknown>): boolean {
		const socket = this.socket;
		if (!socket || socket.destroyed || this.stopped) return false;
		try {
			socket.write(`${JSON.stringify(record)}\n`);
			return true;
		} catch (error) {
			this.log.debug("panel write failed", `${this.id}: ${formatError(error)}`);
			return false;
		}
	}

	status(): PanelStatus {
		const status: PanelStatus = { descriptor: this.descriptor, available: this.available };
		if (!this.available && this.error) status.error = this.error;
		return status;
	}
}

export class PanelManager {
	private readonly options: PanelManagerOptions;
	private readonly log: LoggerLike;
	private readonly now: () => number;
	private readonly feeds = new Map<string, PanelFeed>();
	private readonly subscribers = new Map<string, Set<PanelSubscriber>>();
	private watcher: ReturnType<typeof import("node:fs").watch> | null = null;
	private rescanTimer: ReturnType<typeof setInterval> | null = null;
	private debounceTimer: ReturnType<typeof setTimeout> | null = null;
	private rescanning = false;
	private rescanAgain = false;
	private started = false;

	constructor(options: PanelManagerOptions) {
		this.options = options;
		this.log = options.log;
		this.now = options.now ?? Date.now;
	}

	get panelsDir(): string {
		return this.options.panelsDir;
	}

	start(): void {
		if (this.started) return;
		this.started = true;
		try {
			mkdirSync(this.options.panelsDir, { recursive: true, mode: 0o700 });
		} catch (error) {
			this.log.warn("cannot create panels dir", formatError(error));
		}
		this.ensureWatcher();
		const interval = this.options.rescanIntervalMs ?? DEFAULT_PANEL_RESCAN_MS;
		this.rescanTimer = setInterval(() => void this.rescan(), interval);
		this.rescanTimer.unref?.();
		void this.rescan();
	}

	stop(): void {
		if (!this.started) return;
		this.started = false;
		if (this.rescanTimer) {
			clearInterval(this.rescanTimer);
			this.rescanTimer = null;
		}
		if (this.debounceTimer) {
			clearTimeout(this.debounceTimer);
			this.debounceTimer = null;
		}
		try {
			this.watcher?.close();
		} catch {
			// ignore
		}
		this.watcher = null;
		for (const feed of this.feeds.values()) feed.stop();
		this.feeds.clear();
		for (const set of this.subscribers.values()) {
			for (const sub of set) sub.close();
		}
		this.subscribers.clear();
	}

	private ensureWatcher(): void {
		if (this.watcher) return;
		try {
			mkdirSync(this.options.panelsDir, { recursive: true, mode: 0o700 });
		} catch {
			// retry on next rescan
		}
		try {
			const watcher = watch(this.options.panelsDir, () => this.scheduleRescan());
			watcher.on("error", () => {
				try {
					watcher.close();
				} catch {
					// ignore
				}
				if (this.watcher === watcher) this.watcher = null;
			});
			this.watcher = watcher;
		} catch {
			// Panels dir may not exist yet; periodic rescan will retry.
		}
	}

	private scheduleRescan(): void {
		if (this.debounceTimer) return;
		this.debounceTimer = setTimeout(() => {
			this.debounceTimer = null;
			void this.rescan();
		}, 100);
		this.debounceTimer.unref?.();
	}

	/** Re-reads descriptor files and reconciles panel feeds. */
	async rescan(): Promise<void> {
		if (!this.started) return;
		if (this.rescanning) {
			this.rescanAgain = true;
			return;
		}
		this.rescanning = true;
		try {
			do {
				this.rescanAgain = false;
				await this.doRescan();
			} while (this.rescanAgain && this.started);
		} finally {
			this.rescanning = false;
		}
	}

	private async doRescan(): Promise<void> {
		this.ensureWatcher();
		let files: string[];
		try {
			files = readdirSync(this.options.panelsDir).filter((name) => name.endsWith(".json"));
		} catch {
			files = [];
		}
		const nowMs = this.now();
		const ttl = this.options.descriptorTtlMs ?? PANEL_DESCRIPTOR_TTL_MS;
		const valid = new Map<string, PanelDescriptor>();
		for (const file of files.sort()) {
			const full = join(this.options.panelsDir, file);
			let raw: unknown;
			try {
				raw = JSON.parse(readFileSync(full, "utf8"));
			} catch {
				continue;
			}
			const descriptor = validatePanelDescriptor(raw, nowMs, {
				ttlMs: ttl,
				...(this.options.isPidAlive ? { isPidAlive: this.options.isPidAlive } : {}),
			});
			if (!descriptor) continue;
			valid.set(descriptor.id, descriptor);
		}
		for (const [id, feed] of [...this.feeds]) {
			const next = valid.get(id);
			if (!next) {
				this.feeds.delete(id);
				this.log.info("panel descriptor removed", id);
				feed.stop();
				this.notifyPanel(id, feed.descriptor.title, false, "panel_not_found");
			} else if (next.transport.path !== feed.descriptor.transport.path || next.title !== feed.descriptor.title || next.defaultWidth !== feed.descriptor.defaultWidth || next.pid !== feed.descriptor.pid) {
				feed.updateDescriptor(next);
			}
		}
		for (const [id, descriptor] of valid) {
			const existing = this.feeds.get(id);
			if (existing) continue;
			const feed = new PanelFeed(descriptor, this.options, {
				onAvailabilityChange: (changed) => this.notifyPanel(changed.id, changed.descriptor.title, changed.available, changed.error ?? undefined),
				onFrame: (from, frame) => this.fanOutFrame(from.id, frame),
			});
			this.feeds.set(id, feed);
			this.log.info("panel descriptor discovered", `${id} (${descriptor.title})`);
			feed.start();
		}
	}

	private notifyPanel(id: string, title: string, available: boolean, error?: string): void {
		const subscribers = this.subscribers.get(id);
		if (!subscribers || subscribers.size === 0) return;
		const payload: Record<string, unknown> = { id, title, available };
		if (!available && error) payload.error = error;
		for (const sub of [...subscribers]) {
			if (sub.closed) continue;
			try {
				sub.send("panel", payload);
			} catch {
				// ignore broken subscriber
			}
		}
	}

	private fanOutFrame(id: string, frame: PanelFrame): void {
		const subscribers = this.subscribers.get(id);
		if (!subscribers || subscribers.size === 0) return;
		for (const sub of [...subscribers]) {
			if (sub.closed) continue;
			try {
				sub.send("frame", frame);
			} catch {
				// ignore broken subscriber
			}
		}
	}

	list(): PanelStatus[] {
		return [...this.feeds.values()].map((feed) => feed.status()).sort((a, b) => (a.descriptor.id < b.descriptor.id ? -1 : a.descriptor.id > b.descriptor.id ? 1 : 0));
	}

	get(id: string): PanelStatus | null {
		const feed = this.feeds.get(id);
		return feed ? feed.status() : null;
	}

	latestFrame(id: string): PanelFrame | null {
		return this.feeds.get(id)?.frame ?? null;
	}

	subscribe(id: string, subscriber: PanelSubscriber): () => void {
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

	action(id: string, body: Record<string, unknown>): PanelActionResult {
		const feed = this.feeds.get(id);
		if (!feed) return { ok: false, status: 404, error: "panel_not_found" };
		if (!feed.available) return { ok: false, status: 502, error: "panel_unavailable" };
		const t = body.t;
		if (t === "resize") {
			const width = body.width;
			if (typeof width !== "number" || !Number.isFinite(width) || width < 4 || width > 500) {
				return { ok: false, status: 400, error: "invalid_action" };
			}
			if (!feed.send({ t: "resize", width: Math.trunc(width) })) return { ok: false, status: 502, error: "panel_unavailable" };
			return { ok: true };
		}
		if (t === "toggle") {
			const agentId = body.agentId;
			if (typeof agentId !== "string" || agentId.length === 0) return { ok: false, status: 400, error: "invalid_action" };
			if (!feed.send({ t: "toggle", agentId })) return { ok: false, status: 502, error: "panel_unavailable" };
			return { ok: true };
		}
		if (t === "ping") {
			if (!feed.send({ t: "ping" })) return { ok: false, status: 502, error: "panel_unavailable" };
			return { ok: true };
		}
		return { ok: false, status: 400, error: "invalid_action" };
	}
}
