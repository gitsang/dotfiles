/**
 * Unix domain socket NDJSON client for the pi-web extension.
 *
 * - newline-delimited JSON, one object per line, UTF-8
 * - inbound frames larger than `maxFrameBytes` (64 MiB) are logged and dropped
 * - malformed lines are logged and skipped; the connection stays open
 * - reconnect backoff: 500 ms initial, ×2, cap 5000 ms, reset on successful connect
 * - the extension never creates the socket or its directory
 */

import { createConnection as netCreateConnection, type Socket } from "node:net";
import { formatError, type LoggerLike } from "./log.ts";
import {
	DEFAULT_RECONNECT_BASE_MS,
	DEFAULT_RECONNECT_MAX_MS,
	MAX_FRAME_BYTES,
} from "./protocol.ts";

export type ConnectionStatus = "connecting" | "connected" | "retrying" | "stopped";

/** Exponential backoff delay for the Nth consecutive failure (1-based). */
export function backoffDelay(
	failedAttempts: number,
	baseMs: number = DEFAULT_RECONNECT_BASE_MS,
	maxMs: number = DEFAULT_RECONNECT_MAX_MS,
): number {
	const base = Number.isFinite(baseMs) && baseMs > 0 ? baseMs : DEFAULT_RECONNECT_BASE_MS;
	const cap = Number.isFinite(maxMs) && maxMs > 0 ? maxMs : DEFAULT_RECONNECT_MAX_MS;
	const attempts = Math.max(1, Math.floor(Number.isFinite(failedAttempts) ? failedAttempts : 1));
	const exponent = Math.min(attempts - 1, 30);
	return Math.min(cap, base * 2 ** exponent);
}

/** Encodes one wire frame (JSON + trailing newline). */
export function encodeFrame(message: unknown): string {
	return `${JSON.stringify(message)}\n`;
}

export interface NdjsonDecoderOptions {
	maxFrameBytes?: number;
	onOversize?: (bytes: number) => void;
}

/**
 * Incremental NDJSON line splitter with a frame size cap.
 *
 * Handles fragmented chunks (one line split across many chunks), coalesced
 * chunks (many lines in one chunk), CRLF, empty lines, and oversized lines
 * (discarded up to the next newline so following frames stay intact).
 */
export class NdjsonDecoder {
	private buffer = "";
	private discarding = false;
	private readonly maxFrameBytes: number;
	private readonly onOversize?: (bytes: number) => void;

	constructor(options: NdjsonDecoderOptions = {}) {
		const max = options.maxFrameBytes ?? MAX_FRAME_BYTES;
		this.maxFrameBytes = Number.isFinite(max) && max > 0 ? Math.floor(max) : MAX_FRAME_BYTES;
		this.onOversize = options.onOversize;
	}

	/** Feeds a chunk and returns every complete line it finished (newline stripped). */
	push(chunk: string): string[] {
		const lines: string[] = [];
		let data = chunk;
		while (data.length > 0) {
			if (this.discarding) {
				const newline = data.indexOf("\n");
				if (newline === -1) return lines;
				this.discarding = false;
				data = data.slice(newline + 1);
				continue;
			}
			const newline = data.indexOf("\n");
			if (newline === -1) {
				this.buffer += data;
				const bytes = Buffer.byteLength(this.buffer, "utf8");
				if (bytes > this.maxFrameBytes) {
					this.onOversize?.(bytes);
					this.buffer = "";
					this.discarding = true;
				}
				return lines;
			}
			const piece = data.slice(0, newline);
			data = data.slice(newline + 1);
			const line = stripCarriageReturn(this.buffer + piece);
			this.buffer = "";
			if (Buffer.byteLength(line, "utf8") > this.maxFrameBytes) {
				this.onOversize?.(Buffer.byteLength(line, "utf8"));
				continue;
			}
			if (line.length === 0) continue;
			lines.push(line);
		}
		return lines;
	}

	reset(): void {
		this.buffer = "";
		this.discarding = false;
	}
}

function stripCarriageReturn(line: string): string {
	return line.endsWith("\r") ? line.slice(0, -1) : line;
}

export interface ConnectionOptions {
	socketPath: string;
	/** Called after the socket connects (before any inbound frame), typically sends hello + snapshot. */
	onOpen?: () => void;
	/** Called for every parsed JSON object frame from the daemon. */
	onMessage?: (message: unknown) => void;
	onStatusChange?: (status: ConnectionStatus, detail?: string) => void;
	logger?: LoggerLike;
	reconnectBaseMs?: number;
	reconnectMaxMs?: number;
	maxFrameBytes?: number;
	/** Test hook: record scheduled reconnect delays. */
	onRetryScheduled?: (delayMs: number, failedAttempts: number) => void;
	/** Test hook: socket factory (defaults to net.createConnection). */
	createSocket?: (path: string) => Socket;
}

export class Connection {
	private readonly options: ConnectionOptions;
	private readonly logger?: LoggerLike;
	private readonly reconnectBaseMs: number;
	private readonly reconnectMaxMs: number;
	private socket: Socket | null = null;
	private timer: ReturnType<typeof setTimeout> | null = null;
	private decoder: NdjsonDecoder | null = null;
	private statusValue: ConnectionStatus = "stopped";
	private statusDetail: string | undefined;
	private stopped = true;
	private failures = 0;
	private lastErrorText: string | undefined;

	constructor(options: ConnectionOptions) {
		this.options = options;
		this.logger = options.logger;
		const base = options.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
		const max = options.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
		this.reconnectBaseMs = Number.isFinite(base) && base > 0 ? base : DEFAULT_RECONNECT_BASE_MS;
		this.reconnectMaxMs =
			Number.isFinite(max) && max > 0 ? Math.max(max, this.reconnectBaseMs) : Math.max(DEFAULT_RECONNECT_MAX_MS, this.reconnectBaseMs);
	}

	get socketPath(): string {
		return this.options.socketPath;
	}

	get status(): ConnectionStatus {
		return this.statusValue;
	}

	get connected(): boolean {
		return this.statusValue === "connected" && this.socket !== null && !this.socket.destroyed;
	}

	/** Last connection error text (cleared on a successful connect). */
	get lastError(): string | undefined {
		return this.lastErrorText;
	}

	/** Starts connecting. Retries with backoff until `stop()` or a successful connect. */
	start(): void {
		this.stopped = false;
		this.failures = 0;
		this.lastErrorText = undefined;
		this.setStatus("connecting");
		this.openSocket();
	}

	/** Closes the socket and stops retrying (used on shutdown or fatal protocol errors). */
	stop(): void {
		this.stopped = true;
		this.clearTimer();
		const socket = this.socket;
		this.socket = null;
		this.decoder = null;
		if (socket) this.destroySocket(socket);
		this.setStatus("stopped");
	}

	/** Manual reconnect (`/pi-web reconnect`): abandons the current socket, resets backoff, connects now. */
	reconnectNow(): void {
		this.clearTimer();
		const socket = this.socket;
		this.socket = null;
		this.decoder = null;
		if (socket) this.destroySocket(socket);
		this.stopped = false;
		this.failures = 0;
		this.lastErrorText = undefined;
		this.statusValue = "stopped";
		this.statusDetail = undefined;
		this.setStatus("connecting");
		this.openSocket();
	}

	/** Writes one NDJSON frame. Returns false when not connected or on serialization/write failure. */
	send(message: unknown): boolean {
		const socket = this.socket;
		if (!socket || this.statusValue !== "connected" || socket.destroyed) return false;
		let payload: string;
		try {
			payload = JSON.stringify(message);
		} catch (error) {
			this.logger?.warn?.("failed to serialize outbound frame", formatError(error));
			return false;
		}
		if (typeof payload !== "string") return false;
		try {
			socket.write(`${payload}\n`);
			return true;
		} catch (error) {
			this.logger?.warn?.("failed to write to daemon socket", formatError(error));
			return false;
		}
	}

	private openSocket(): void {
		if (this.stopped) return;
		this.clearTimer();
		const decoder = new NdjsonDecoder({
			...(this.options.maxFrameBytes !== undefined ? { maxFrameBytes: this.options.maxFrameBytes } : {}),
			onOversize: (bytes) => this.logger?.warn?.("dropped oversized frame from daemon", `${bytes} bytes`),
		});
		this.decoder = decoder;
		this.lastErrorText = undefined;

		let socket: Socket;
		try {
			const factory = this.options.createSocket ?? ((path: string) => netCreateConnection({ path }));
			socket = factory(this.options.socketPath);
		} catch (error) {
			this.handleSocketLoss(false, `connect failed: ${formatError(error)}`);
			return;
		}

		this.socket = socket;
		let opened = false;
		try {
			socket.setEncoding("utf8");
		} catch {
			// Fake socket without setEncoding; data chunks still handled below.
		}

		socket.on("connect", () => {
			if (this.socket !== socket || this.stopped) {
				this.destroySocket(socket);
				return;
			}
			opened = true;
			this.failures = 0;
			this.lastErrorText = undefined;
			this.setStatus("connected");
			try {
				this.options.onOpen?.();
			} catch (error) {
				this.logger?.error?.("onOpen handler failed", formatError(error));
			}
		});

		socket.on("data", (chunk: string | Buffer) => {
			if (this.socket !== socket || this.stopped) return;
			const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
			let lines: string[];
			try {
				lines = decoder.push(text);
			} catch (error) {
				this.logger?.warn?.("failed to decode inbound chunk", formatError(error));
				return;
			}
			for (const line of lines) this.dispatchLine(line);
		});

		socket.on("error", (error: Error) => {
			if (this.socket !== socket) return;
			this.lastErrorText = formatError(error);
			this.logger?.debug?.("socket error", this.lastErrorText);
		});

		socket.on("close", () => {
			if (this.socket !== socket) return;
			this.socket = null;
			this.decoder = null;
			if (this.stopped) return;
			this.handleSocketLoss(opened, this.lastErrorText ?? (opened ? "connection closed" : "connect failed"));
		});
	}

	private handleSocketLoss(wasOpen: boolean, detail: string): void {
		if (this.stopped) return;
		this.socket = null;
		this.decoder = null;
		this.lastErrorText = detail;
		this.failures = wasOpen ? 1 : this.failures + 1;
		const delay = backoffDelay(this.failures, this.reconnectBaseMs, this.reconnectMaxMs);
		this.logger?.debug?.("scheduling reconnect", `attempt ${this.failures} in ${delay}ms (${detail})`);
		this.setStatus("retrying", detail);
		this.options.onRetryScheduled?.(delay, this.failures);
		this.timer = setTimeout(() => {
			this.timer = null;
			if (this.stopped) return;
			this.openSocket();
		}, delay);
		if (typeof this.timer === "object" && typeof this.timer.unref === "function") this.timer.unref();
	}

	private dispatchLine(line: string): void {
		let parsed: unknown;
		try {
			parsed = JSON.parse(line);
		} catch (error) {
			this.logger?.warn?.("skipping malformed inbound frame", `${formatError(error)}: ${truncate(line, 120)}`);
			return;
		}
		if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
			this.logger?.warn?.("skipping non-object inbound frame", truncate(line, 120));
			return;
		}
		try {
			this.options.onMessage?.(parsed);
		} catch (error) {
			this.logger?.error?.("onMessage handler failed", formatError(error));
		}
	}

	private setStatus(status: ConnectionStatus, detail?: string): void {
		if (this.statusValue === status && this.statusDetail === detail) return;
		this.statusValue = status;
		this.statusDetail = detail;
		try {
			this.options.onStatusChange?.(status, detail);
		} catch (error) {
			this.logger?.error?.("onStatusChange handler failed", formatError(error));
		}
	}

	private clearTimer(): void {
		if (this.timer !== null) {
			clearTimeout(this.timer);
			this.timer = null;
		}
	}

	private destroySocket(socket: Socket): void {
		try {
			socket.removeAllListeners();
			socket.on("error", () => {});
			socket.destroy();
		} catch {
			// Already closed.
		}
	}
}

function truncate(text: string, max: number): string {
	return text.length <= max ? text : `${text.slice(0, max)}…`;
}
