/**
 * Extension bridge server: Unix domain socket NDJSON server implementing the
 * daemon side of PROTOCOL.md v1.
 *
 * - socket directory 0700, socket file 0600
 * - hello (proto check → `result{ok:false,error:"unsupported_proto"}` + close),
 *   snapshot, live events, `result` frames routed to pending command promises
 * - commands carry a daemon-chosen `id` and the sessionId; timeouts resolve
 *   with `{ok:false, error:"timeout"}`
 * - multiple concurrent connections; unknown message types/fields are ignored
 * - malformed lines / oversized frames are skipped without dropping the socket
 */

import { chmodSync, mkdirSync, unlinkSync } from "node:fs";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { dirname } from "node:path";
import { formatError, type LoggerLike } from "./log.ts";
import {
	MAX_EXTENSION_FRAME_BYTES,
	PROTO_VERSION,
	isRecord,
	sanitizeCompaction,
	sanitizeContextUsage,
	sanitizeModel,
	sanitizeQueue,
	type CommandResult,
	type SessionQueue,
} from "./wire.ts";

export interface ExtensionHello {
	proto: number;
	client: { name: string; version: string };
	session: {
		sessionId: string;
		sessionFile: string | null;
		cwd: string;
		title: string | null;
		pid: number;
		mode: string;
		host: string;
		tmux: null;
		model: { provider: string; id: string } | null;
		thinkingLevel: string | null;
		state: "idle" | "busy";
		compaction: { reason: "manual" | "threshold" | "overflow" } | null;
		contextUsage: { tokens: number | null; window: number; percent: number | null } | null;
	};
	handoff?: { previousSessionId: string; reason: string };
	/**
	 * Echo of `PI_WEB_LAUNCH_TOKEN` when this pi was started by the daemon's CLI
	 * launcher: lets the registry correlate the `hello` with the launch it is
	 * waiting for.
	 */
	launchToken?: string;
}

export interface ExtensionSnapshot {
	sessionId: string;
	reason: string;
	entries: unknown[];
	leafId: string | null;
	state: "idle" | "busy";
	compaction: { reason: "manual" | "threshold" | "overflow" } | null;
	model: { provider: string; id: string } | null;
	thinkingLevel: string | null;
	contextUsage: { tokens: number | null; window: number; percent: number | null } | null;
	title: string | null;
	sessionFile: string | null;
	/** Pending steer/follow-up mirror (absent on older extensions → treated as empty). */
	queue?: SessionQueue;
}

export type ExtensionEvent = Record<string, unknown> & { type: string; sessionId: string };

export interface ExtensionConnection {
	readonly id: number;
	readonly socket: Socket;
	sessionId: string | null;
	hello: ExtensionHello | null;
	readonly connectedAt: number;
	readonly closed: boolean;
	/** Serializes one frame to the socket (NDJSON). */
	send(frame: unknown): boolean;
	/** Sends a command and resolves with the extension's matching `result`. */
	request(command: Record<string, unknown> & { type: string }, timeoutMs: number): Promise<CommandResult>;
	/** Forcefully closes the connection (used when superseding). */
	destroy(): void;
	/** Gracefully ends the connection (flushes pending writes). */
	end(): void;
}

export interface ExtensionServerOptions {
	socketPath: string;
	log: LoggerLike;
	maxFrameBytes?: number;
	onHello?: (conn: ExtensionConnection, hello: ExtensionHello) => void;
	onSnapshot?: (conn: ExtensionConnection, snapshot: ExtensionSnapshot) => void;
	onEvent?: (conn: ExtensionConnection, event: ExtensionEvent) => void;
	onClose?: (conn: ExtensionConnection) => void;
	onProtocolError?: (conn: ExtensionConnection, error: string) => void;
}

interface PendingCommand {
	resolve: (result: CommandResult) => void;
	timer: ReturnType<typeof setTimeout>;
	command: string;
}

/** LF-only NDJSON line splitter with a frame size cap. */
export class LineDecoder {
	private buffer = "";
	private discarding = false;
	private readonly maxFrameBytes: number;
	private readonly onOversize?: (bytes: number) => void;

	constructor(options: { maxFrameBytes?: number; onOversize?: (bytes: number) => void } = {}) {
		const max = options.maxFrameBytes ?? MAX_EXTENSION_FRAME_BYTES;
		this.maxFrameBytes = Number.isFinite(max) && max > 0 ? Math.floor(max) : MAX_EXTENSION_FRAME_BYTES;
		this.onOversize = options.onOversize;
	}

	push(chunk: string): string[] {
		const lines: string[] = [];
		let data = chunk;
		while (data.length > 0) {
			if (this.discarding) {
				const nl = data.indexOf("\n");
				if (nl === -1) return lines;
				this.discarding = false;
				data = data.slice(nl + 1);
				continue;
			}
			const nl = data.indexOf("\n");
			if (nl === -1) {
				this.buffer += data;
				const bytes = Buffer.byteLength(this.buffer, "utf8");
				if (bytes > this.maxFrameBytes) {
					this.onOversize?.(bytes);
					this.buffer = "";
					this.discarding = true;
				}
				return lines;
			}
			const piece = data.slice(0, nl);
			data = data.slice(nl + 1);
			let line = this.buffer + piece;
			this.buffer = "";
			if (line.endsWith("\r")) line = line.slice(0, -1);
			if (line.length === 0) continue;
			const bytes = Buffer.byteLength(line, "utf8");
			if (bytes > this.maxFrameBytes) {
				this.onOversize?.(bytes);
				continue;
			}
			lines.push(line);
		}
		return lines;
	}

	reset(): void {
		this.buffer = "";
		this.discarding = false;
	}
}

class ConnectionImpl implements ExtensionConnection {
	readonly id: number;
	readonly socket: Socket;
	sessionId: string | null = null;
	hello: ExtensionHello | null = null;
	readonly connectedAt: number;
	closed = false;
	private readonly pending = new Map<string, PendingCommand>();
	private readonly log: LoggerLike;
	private decoder: LineDecoder;

	constructor(id: number, socket: Socket, maxFrameBytes: number, log: LoggerLike) {
		this.id = id;
		this.socket = socket;
		this.log = log;
		this.connectedAt = Date.now();
		this.decoder = new LineDecoder({
			maxFrameBytes,
			onOversize: (bytes) => this.log.warn("dropped oversized extension frame", `${bytes} bytes`),
		});
	}

	get decoderRef(): LineDecoder {
		return this.decoder;
	}

	send(frame: unknown): boolean {
		if (this.closed || this.socket.destroyed) return false;
		let payload: string;
		try {
			payload = JSON.stringify(frame);
		} catch (error) {
			this.log.warn("failed to serialize frame to extension", formatError(error));
			return false;
		}
		if (typeof payload !== "string") return false;
		try {
			this.socket.write(`${payload}\n`);
			return true;
		} catch (error) {
			this.log.warn("failed to write to extension socket", formatError(error));
			return false;
		}
	}

	request(command: Record<string, unknown> & { type: string }, timeoutMs: number): Promise<CommandResult> {
		if (this.closed || this.socket.destroyed) return Promise.resolve({ ok: false, error: "not_connected" });
		const id = typeof command.id === "string" && command.id.length > 0 ? command.id : `cmd-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		const frame = { ...command, id };
		return new Promise<CommandResult>((resolve) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				resolve({ ok: false, error: "timeout" });
			}, timeoutMs);
			if (typeof timer.unref === "function") timer.unref();
			this.pending.set(id, { resolve, timer, command: command.type });
			if (!this.send(frame)) {
				clearTimeout(timer);
				this.pending.delete(id);
				resolve({ ok: false, error: "send_failed" });
			}
		});
	}

	resolveResult(id: string, result: CommandResult): boolean {
		const pending = this.pending.get(id);
		if (!pending) return false;
		clearTimeout(pending.timer);
		this.pending.delete(id);
		pending.resolve(result);
		return true;
	}

	failAll(error: string): void {
		for (const [id, pending] of this.pending) {
			clearTimeout(pending.timer);
			this.pending.delete(id);
			pending.resolve({ ok: false, error });
		}
	}

	destroy(): void {
		this.closed = true;
		this.failAll("disconnected");
		try {
			this.socket.removeAllListeners();
			this.socket.on("error", () => {});
			this.socket.destroy();
		} catch {
			// already gone
		}
	}

	end(): void {
		try {
			this.socket.end();
		} catch {
			// ignore
		}
	}
}

function normalizeHello(raw: Record<string, unknown>): ExtensionHello | null {
	const session = raw.session;
	if (!isRecord(session)) return null;
	const sessionId = session.sessionId;
	if (typeof sessionId !== "string" || sessionId.length === 0) return null;
	const client = isRecord(raw.client) ? raw.client : {};
	const hello: ExtensionHello = {
		proto: typeof raw.proto === "number" ? raw.proto : 0,
		client: {
			name: typeof client.name === "string" ? client.name : "unknown",
			version: typeof client.version === "string" ? client.version : "0.0.0",
		},
		session: {
			sessionId,
			sessionFile: typeof session.sessionFile === "string" && session.sessionFile.length > 0 ? session.sessionFile : null,
			cwd: typeof session.cwd === "string" ? session.cwd : "",
			title: typeof session.title === "string" && session.title.trim().length > 0 ? session.title.trim() : null,
			pid: typeof session.pid === "number" && Number.isFinite(session.pid) ? Math.trunc(session.pid) : 0,
			mode: typeof session.mode === "string" ? session.mode : "unknown",
			host: typeof session.host === "string" ? session.host : "",
			tmux: null,
			model: sanitizeModel(session.model),
			thinkingLevel: typeof session.thinkingLevel === "string" && session.thinkingLevel.length > 0 ? session.thinkingLevel : null,
			state: session.state === "busy" ? "busy" : "idle",
			compaction: sanitizeCompaction(session.compaction),
			contextUsage: sanitizeContextUsage(session.contextUsage),
		},
	};
	if (isRecord(raw.handoff)) {
		const previousSessionId = raw.handoff.previousSessionId;
		const reason = raw.handoff.reason;
		if (typeof previousSessionId === "string" && previousSessionId.length > 0) {
			hello.handoff = {
				previousSessionId,
				reason: typeof reason === "string" ? reason : "new",
			};
		}
	}
	if (typeof raw.launchToken === "string" && raw.launchToken.length > 0) {
		hello.launchToken = raw.launchToken;
	}
	return hello;
}

function normalizeSnapshot(raw: Record<string, unknown>): ExtensionSnapshot | null {
	const sessionId = raw.sessionId;
	if (typeof sessionId !== "string" || sessionId.length === 0) return null;
	return {
		sessionId,
		reason: typeof raw.reason === "string" ? raw.reason : "request",
		entries: Array.isArray(raw.entries) ? raw.entries : [],
		leafId: typeof raw.leafId === "string" && raw.leafId.length > 0 ? raw.leafId : null,
		state: raw.state === "busy" ? "busy" : "idle",
		compaction: sanitizeCompaction(raw.compaction),
		model: sanitizeModel(raw.model),
		thinkingLevel: typeof raw.thinkingLevel === "string" && raw.thinkingLevel.length > 0 ? raw.thinkingLevel : null,
		contextUsage: sanitizeContextUsage(raw.contextUsage),
		title: typeof raw.title === "string" && raw.title.trim().length > 0 ? raw.title.trim() : null,
		sessionFile: typeof raw.sessionFile === "string" && raw.sessionFile.length > 0 ? raw.sessionFile : null,
		...(isRecord(raw.queue) ? { queue: sanitizeQueue(raw.queue) } : {}),
	};
}

const KNOWN_EVENT_TYPES = new Set([
	"state",
	"message_delta",
	"message_end",
	"tool_start",
	"tool_update",
	"tool_end",
	"queue",
]);

export class ExtensionServer {
	private readonly options: ExtensionServerOptions;
	private readonly log: LoggerLike;
	private server: NetServer | null = null;
	private readonly connections = new Map<number, ConnectionImpl>();
	private nextId = 1;
	private listening = false;

	constructor(options: ExtensionServerOptions) {
		this.options = options;
		this.log = options.log;
	}

	get socketPath(): string {
		return this.options.socketPath;
	}

	get connectionCount(): number {
		return this.connections.size;
	}

	async listen(): Promise<void> {
		if (this.listening) return;
		const socketPath = this.options.socketPath;
		const dir = dirname(socketPath);
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		try {
			chmodSync(dir, 0o700);
		} catch {
			// best effort
		}
		const server = createServer((socket) => this.handleConnection(socket));
		await new Promise<void>((resolvePromise, reject) => {
			const onError = (error: Error) => {
				server.removeListener("listening", onListening);
				reject(error);
			};
			const onListening = () => {
				server.removeListener("error", onError);
				resolvePromise();
			};
			server.once("error", onError);
			server.once("listening", onListening);
			server.listen(socketPath);
		});
		server.on("error", (error) => this.log.error("extension server error", formatError(error)));
		this.server = server;
		this.listening = true;
		try {
			chmodSync(socketPath, 0o600);
		} catch (error) {
			this.log.warn("failed to chmod extension socket", formatError(error));
		}
	}

	async close(): Promise<void> {
		if (!this.server) return;
		const server = this.server;
		this.server = null;
		this.listening = false;
		for (const conn of [...this.connections.values()]) {
			conn.destroy();
		}
		this.connections.clear();
		await new Promise<void>((resolvePromise) => {
			try {
				server.close(() => resolvePromise());
			} catch {
				resolvePromise();
			}
		});
		try {
			unlinkSync(this.options.socketPath);
		} catch {
			// already removed
		}
	}

	private handleConnection(socket: Socket): void {
		const id = this.nextId++;
		const conn = new ConnectionImpl(id, socket, this.options.maxFrameBytes ?? MAX_EXTENSION_FRAME_BYTES, this.log);
		this.connections.set(id, conn);
		try {
			socket.setEncoding("utf8");
		} catch {
			// ignore
		}
		socket.on("data", (chunk: string | Buffer) => {
			if (conn.closed) return;
			const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
			let lines: string[];
			try {
				lines = conn.decoderRef.push(text);
			} catch (error) {
				this.log.warn("failed to decode extension chunk", formatError(error));
				return;
			}
			for (const line of lines) this.handleLine(conn, line);
		});
		socket.on("error", (error) => {
			this.log.debug("extension socket error", formatError(error));
		});
		socket.on("close", () => {
			const wasOpen = !conn.closed;
			conn.closed = true;
			this.connections.delete(id);
			conn.failAll("disconnected");
			if (wasOpen) {
				try {
					this.options.onClose?.(conn);
				} catch (error) {
					this.log.error("extension onClose handler failed", formatError(error));
				}
			}
		});
	}

	private handleLine(conn: ConnectionImpl, line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch (error) {
			this.log.warn("skipping malformed extension frame", `${formatError(error)}: ${line.slice(0, 120)}`);
			return;
		}
		if (!isRecord(parsed)) {
			this.log.warn("skipping non-object extension frame", line.slice(0, 120));
			return;
		}
		const type = parsed.type;
		if (typeof type !== "string" || type.length === 0) return;
		try {
			if (type === "hello") {
				this.handleHello(conn, parsed);
				return;
			}
			if (type === "snapshot") {
				const snapshot = normalizeSnapshot(parsed);
				if (!snapshot) {
					this.log.warn("ignoring snapshot without sessionId");
					return;
				}
				this.options.onSnapshot?.(conn, snapshot);
				return;
			}
			if (type === "result") {
				const resultId = parsed.id;
				if (typeof resultId !== "string" || resultId.length === 0) return;
				const ok = parsed.ok === true;
				const result: CommandResult = { ok };
				if (!ok) result.error = typeof parsed.error === "string" && parsed.error.length > 0 ? parsed.error : "error";
				// `data` is kept on error results too (e.g. `{ message }` detail for
				// `switch_session` / `not_found` failures).
				if (parsed.data !== undefined) result.data = parsed.data;
				if (!conn.resolveResult(resultId, result)) {
					this.log.debug("ignoring result for unknown command id", resultId);
				}
				return;
			}
			if (KNOWN_EVENT_TYPES.has(type)) {
				const sessionId = typeof parsed.sessionId === "string" && parsed.sessionId.length > 0 ? parsed.sessionId : conn.sessionId;
				if (!sessionId) {
					this.log.debug("ignoring event without sessionId", type);
					return;
				}
				const event = { ...parsed, type, sessionId } as ExtensionEvent;
				this.options.onEvent?.(conn, event);
				return;
			}
			this.log.debug("ignoring unknown extension frame type", type);
		} catch (error) {
			this.log.error("extension frame handler failed", formatError(error));
		}
	}

	private handleHello(conn: ConnectionImpl, raw: Record<string, unknown>): void {
		const proto = typeof raw.proto === "number" ? raw.proto : 0;
		if (proto !== PROTO_VERSION) {
			conn.send({ type: "result", id: "hello", command: "hello", ok: false, error: "unsupported_proto" });
			this.log.warn("rejecting extension with unsupported proto", String(proto));
			try {
				this.options.onProtocolError?.(conn, "unsupported_proto");
			} catch (error) {
				this.log.error("onProtocolError handler failed", formatError(error));
			}
			// Give the frame a chance to flush before closing.
			conn.end();
			setTimeout(() => conn.destroy(), 100).unref?.();
			return;
		}
		const hello = normalizeHello(raw);
		if (!hello) {
			this.log.warn("ignoring malformed hello from extension");
			return;
		}
		conn.sessionId = hello.session.sessionId;
		conn.hello = hello;
		this.options.onHello?.(conn, hello);
	}

	/** Sends a raw frame on a connection (used for direct replies). */
	sendTo(conn: ExtensionConnection, frame: unknown): boolean {
		const impl = this.connections.get(conn.id);
		if (!impl) return false;
		return impl.send(frame);
	}

	/** Destroys a connection (supersede); pending commands resolve as disconnected. */
	supersede(conn: ExtensionConnection): void {
		conn.destroy();
	}

	/** Destroys every live connection (shutdown). */
	destroyAll(): void {
		for (const conn of [...this.connections.values()]) conn.destroy();
	}
}

