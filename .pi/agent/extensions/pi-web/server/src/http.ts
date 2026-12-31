/**
 * HTTP API + SSE + static frontend server (WEB_PROTOCOL.md v1).
 *
 * - cookie (`pi_web`) or Bearer auth for `/api/*` except `/api/health` and
 *   `/api/auth*` (+ `/api/logout`)
 * - Host/Origin checks (loopback / configured hostname only)
 * - SSE streams: `snapshot` first (or `session` + `resume` + replayed events when
 *   `?since=`/`Last-Event-ID` is covered by the session's ring buffer), live events
 *   with `id: <seq>` and `data: {seq, event}`, `session`/`snapshot`/`handoff`/`resume`/`ping`
 *   control events
 * - static files from `web/dist` with SPA fallback and a friendly 503 page
 */

import { createReadStream, statSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { gzip, gzipSync } from "node:zlib";
import { formatError, type LoggerLike } from "./log.ts";
import type { AuthManager } from "./auth.ts";
import { isAllowedHostHeader, isAllowedOrigin, resolveAgentDir } from "./paths.ts";
import { loadKeybindingsFile } from "./config.ts";
import { isCompressibleContentType, shouldGzip } from "./compress.ts";
import { RegistryError, parseSince, type SessionRegistry } from "./sessions.ts";
import type { PluginManager, PluginRequest, PluginStreamClient } from "./plugins.ts";
import {
	DEFAULT_HEARTBEAT_MS,
	MAX_HTTP_BODY_BYTES,
	SERVER_NAME,
	isRecord,
	type StreamSubscriber,
} from "./wire.ts";

export interface HttpServerOptions {
	host: string;
	port: number;
	auth: AuthManager;
	registry: SessionRegistry;
	plugins: PluginManager;
	webDir: string;
	version: string;
	log: LoggerLike;
	/** Agent config dir (`PI_CODING_AGENT_DIR` / `~/.pi/agent`); read for `/api/keybindings`. */
	agentDir?: string;
	heartbeatMs?: number;
	startedAt?: number;
	now?: () => number;
}

export interface HttpServerHandle {
	server: HttpServer;
	host: string;
	port: number;
	url: string;
	close(): Promise<void>;
}

export class HttpError extends Error {
	readonly status: number;
	readonly code: string;
	constructor(status: number, code: string, message?: string) {
		super(message ?? code);
		this.name = "HttpError";
		this.status = status;
		this.code = code;
	}
}

const MIME_TYPES: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".htm": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".map": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".gif": "image/gif",
	".webp": "image/webp",
	".ico": "image/x-icon",
	".woff": "font/woff",
	".woff2": "font/woff2",
	".ttf": "font/ttf",
	".otf": "font/otf",
	".txt": "text/plain; charset=utf-8",
	".wasm": "application/wasm",
	".xml": "application/xml; charset=utf-8",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	if (res.headersSent) {
		try {
			res.end();
		} catch {
			// ignore
		}
		return;
	}
	const payload = `${JSON.stringify(body)}\n`;
	const raw = Buffer.from(payload, "utf8");
	const contentType = "application/json; charset=utf-8";
	// Snapshots / entries pages reach ~1 MiB of JSON; gzip them when the client
	// negotiates it (never for SSE — `beginSse` writes its own headers).
	const compress = shouldGzip({ acceptEncoding: requestAcceptEncoding(res), contentType, size: raw.length });
	const encoded = compress ? gzipSync(raw) : raw;
	res.writeHead(status, {
		"Content-Type": contentType,
		"Content-Length": encoded.length,
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
		// Both branches (gzip and identity) carry `Vary`, so a shared cache never
		// serves an identity body to a client that negotiated gzip (or vice versa).
		Vary: "Accept-Encoding",
		...(compress ? { "Content-Encoding": "gzip" } : {}),
	});
	res.end(encoded);
}

/** `Accept-Encoding` of the request behind `res` (`ServerResponse.req` since Node 15). */
function requestAcceptEncoding(res: ServerResponse): string | string[] | undefined {
	try {
		return res.req?.headers?.["accept-encoding"];
	} catch {
		return undefined;
	}
}

function sendText(res: ServerResponse, status: number, text: string, contentType = "text/plain; charset=utf-8"): void {
	if (res.headersSent) {
		res.end();
		return;
	}
	res.writeHead(status, {
		"Content-Type": contentType,
		"Content-Length": Buffer.byteLength(text),
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
	});
	res.end(text);
}

function beginSse(res: ServerResponse): void {
	res.writeHead(200, {
		"Content-Type": "text/event-stream; charset=utf-8",
		"Cache-Control": "no-cache, no-transform",
		Connection: "keep-alive",
		"X-Accel-Buffering": "no",
		"X-Content-Type-Options": "nosniff",
	});
	res.flushHeaders?.();
	try {
		res.socket?.setNoDelay?.(true);
	} catch {
		// ignore
	}
}

/** SSE writer implementing the session stream subscriber contract. */
export class SseConnection implements StreamSubscriber {
	private readonly res: ServerResponse;
	private paused = true;
	private queue: Array<{ event: string | null; data: unknown; id?: number }> = [];
	closed = false;

	constructor(res: ServerResponse) {
		this.res = res;
		const markClosed = () => {
			this.closed = true;
			this.queue = [];
		};
		res.on("close", markClosed);
		res.on("error", markClosed);
	}

	send(event: string | null, data: unknown, id?: number): void {
		if (this.closed) return;
		if (this.paused) {
			this.queue.push({ event, data, id });
			return;
		}
		this.writeFrame(event, data, id);
	}

	resume(): void {
		this.paused = false;
		const queued = this.queue;
		this.queue = [];
		for (const frame of queued) this.writeFrame(frame.event, frame.data, frame.id);
	}

	private writeFrame(event: string | null, data: unknown, id?: number): void {
		if (this.closed || this.res.writableEnded || this.res.destroyed) {
			this.closed = true;
			return;
		}
		let chunk = "";
		if (id !== undefined) chunk += `id: ${id}\n`;
		if (event !== null) chunk += `event: ${event}\n`;
		let payload: string;
		try {
			payload = JSON.stringify(data);
		} catch {
			payload = "null";
		}
		chunk += `data: ${payload}\n\n`;
		try {
			this.res.write(chunk);
		} catch {
			this.closed = true;
		}
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		this.queue = [];
		try {
			if (!this.res.writableEnded) this.res.end();
		} catch {
			// ignore
		}
	}
}

export async function readRequestBody(req: IncomingMessage, maxBytes: number = MAX_HTTP_BODY_BYTES): Promise<string> {
	return new Promise<string>((resolvePromise, reject) => {
		const chunks: Buffer[] = [];
		let total = 0;
		let settled = false;
		const finish = (fn: () => void) => {
			if (settled) return;
			settled = true;
			fn();
		};
		req.on("data", (chunk: Buffer | string) => {
			const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
			total += buf.length;
			if (total > maxBytes) {
				finish(() => reject(new HttpError(413, "payload_too_large")));
				req.resume();
				return;
			}
			chunks.push(buf);
		});
		req.on("end", () => finish(() => resolvePromise(Buffer.concat(chunks).toString("utf8"))));
		req.on("error", (error) => finish(() => reject(new HttpError(400, "invalid_request", formatError(error)))));
	});
}

async function readJsonBodyValue(req: IncomingMessage): Promise<unknown> {
	const raw = await readRequestBody(req);
	if (raw.trim().length === 0) return undefined;
	try {
		return JSON.parse(raw);
	} catch {
		throw new HttpError(400, "invalid_json");
	}
}

function searchParamsRecord(params: URLSearchParams): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, value] of params) {
		Object.defineProperty(out, key, { value, enumerable: true, configurable: true, writable: true });
	}
	return out;
}

/** First non-empty string value of a request header (Node allows string[]). */
function headerValue(value: string | string[] | undefined): string | null {
	if (typeof value === "string" && value.trim().length > 0) return value.trim();
	if (Array.isArray(value)) {
		for (const item of value) {
			if (typeof item === "string" && item.trim().length > 0) return item.trim();
		}
	}
	return null;
}

/** SSE writer for a plugin stream (`PluginStreamClient`), buffering until headers are sent. */
class PluginSseClient implements PluginStreamClient {
	readonly query: Record<string, string>;
	private readonly res: ServerResponse;
	private isClosed = false;
	private started = false;
	private buffer: string[] = [];
	private closeCallbacks: Array<() => void> = [];

	constructor(res: ServerResponse, query: Record<string, string>) {
		this.res = res;
		this.query = query;
	}

	get closed(): boolean {
		return this.isClosed;
	}

	start(): void {
		if (this.started) return;
		this.started = true;
		const queued = this.buffer;
		this.buffer = [];
		for (const chunk of queued) this.write(chunk);
	}

	send(event: string, data: unknown): void {
		if (this.isClosed) return;
		const safeEvent = String(event).replace(/[\r\n]/g, "");
		let payload: string;
		try {
			payload = JSON.stringify(data);
		} catch {
			payload = "null";
		}
		if (payload === undefined) payload = "null";
		const chunk = `event: ${safeEvent}\ndata: ${payload}\n\n`;
		if (!this.started) {
			this.buffer.push(chunk);
			return;
		}
		this.write(chunk);
	}

	onClose(callback: () => void): void {
		if (this.isClosed) {
			try {
				callback();
			} catch {
				// ignore callback errors
			}
			return;
		}
		this.closeCallbacks.push(callback);
	}

	markClosed(): void {
		if (this.isClosed) return;
		this.isClosed = true;
		this.buffer = [];
		const callbacks = this.closeCallbacks.splice(0);
		for (const callback of callbacks) {
			try {
				callback();
			} catch {
				// ignore callback errors
			}
		}
	}

	close(): void {
		if (this.isClosed) return;
		this.markClosed();
		try {
			if (!this.res.writableEnded) this.res.end();
		} catch {
			// ignore
		}
	}

	private write(chunk: string): void {
		if (this.isClosed || this.res.writableEnded || this.res.destroyed) {
			this.markClosed();
			return;
		}
		try {
			this.res.write(chunk);
		} catch {
			this.markClosed();
		}
	}
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
	const raw = await readRequestBody(req);
	if (raw.trim().length === 0) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		throw new HttpError(400, "invalid_json");
	}
	if (!isRecord(parsed)) throw new HttpError(400, "invalid_request", "expected a JSON object");
	return parsed;
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

function missingWebPage(webDir: string): string {
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>pi-web — frontend not built</title>
<style>body{font:15px/1.5 system-ui,sans-serif;max-width:44rem;margin:10vh auto;padding:0 1.5rem;color:#1f2328;background:#fff}
code,pre{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;background:#f6f8fa;border-radius:6px}
pre{padding:.75rem 1rem;overflow:auto}code{padding:.1em .35em}</style></head>
<body><h1>pi-web frontend is not built</h1>
<p>The daemon is running, but no <code>index.html</code> was found in the static frontend directory:</p>
<pre>${escapeHtml(webDir)}</pre>
<p>Build the React frontend and reload:</p>
<pre>cd &lt;pi-web extension dir&gt;/web
npm install
npm run build</pre>
<p>Or point the daemon at a built directory with <code>--web-dir &lt;path&gt;</code> or <code>PI_WEB_WEB_DIR</code>.</p>
<p>The JSON API is available regardless: <code>GET /api/health</code>, <code>GET /api/sessions</code>, ...</p>
</body></html>
`;
}

export async function startHttpServer(options: HttpServerOptions): Promise<HttpServerHandle> {
	const log = options.log;
	const now = options.now ?? Date.now;
	const startedAt = options.startedAt ?? now();
	const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
	let boundPort = options.port;

	const server = createServer((req, res) => {
		void handleRequest(req, res).catch((error) => {
			const mapped = mapError(error);
			if (mapped.status >= 500) log.error("http handler failed", formatError(error));
			if (!res.headersSent) {
				sendJson(res, mapped.status, {
					ok: false,
					error: mapped.code,
					...(mapped.message ? { message: mapped.message } : {}),
					...(mapped.data ? mapped.data : {}),
				});
			} else {
				try {
					res.end();
				} catch {
					// ignore
				}
			}
		});
	});

	async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
		const method = (req.method ?? "GET").toUpperCase();
		let url: URL;
		try {
			url = new URL(req.url ?? "/", "http://localhost");
		} catch {
			throw new HttpError(400, "bad_request");
		}
		if (!isAllowedHostHeader(req.headers.host, options.host)) throw new HttpError(400, "bad_host");
		if (method !== "GET" && method !== "HEAD" && !isAllowedOrigin(req.headers.origin, options.host)) {
			throw new HttpError(403, "bad_origin");
		}
		const pathname = url.pathname;
		if (pathname === "/api" || pathname.startsWith("/api/")) {
			await handleApi(req, res, method, pathname, url);
			return;
		}
		await handleStatic(req, res, method, pathname);
	}

	// ---------------------------------------------------------------------
	// API
	// ---------------------------------------------------------------------

	async function handleApi(req: IncomingMessage, res: ServerResponse, method: string, pathname: string, url: URL): Promise<void> {
		// Unauthenticated endpoints
		if (pathname === "/api/health") {
			if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed");
			sendJson(res, 200, {
				ok: true,
				name: SERVER_NAME,
				version: options.version,
				pid: process.pid,
				uptimeSec: Math.max(0, Math.round((now() - startedAt) / 1000)),
				port: boundPort,
			});
			return;
		}
		if (pathname === "/api/auth/status") {
			if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed");
			sendJson(res, 200, {
				authenticated: options.auth.isAuthenticated({ cookie: req.headers.cookie, authorization: req.headers.authorization }),
				passwordRequired: options.auth.passwordRequired,
			});
			return;
		}
		if (pathname === "/api/auth") {
			if (method !== "POST") throw new HttpError(405, "method_not_allowed");
			const body = await readJsonBody(req);
			const password = body.password;
			if (typeof password !== "string") throw new HttpError(400, "invalid_request", "password must be a string");
			const ip = req.socket.remoteAddress ?? "unknown";
			const result = options.auth.attemptLogin(password, ip);
			if (!result.ok) {
				if (result.status === 429) log.warn("auth rate limit hit", ip);
				sendJson(res, result.status, { ok: false, error: result.error });
				return;
			}
			res.setHeader("Set-Cookie", result.cookie);
			sendJson(res, 200, { ok: true });
			return;
		}
		if (pathname === "/api/logout") {
			if (method !== "POST") throw new HttpError(405, "method_not_allowed");
			res.setHeader("Set-Cookie", options.auth.clearCookieHeader());
			sendJson(res, 200, { ok: true });
			return;
		}

		// Everything else requires auth.
		if (!options.auth.isAuthenticated({ cookie: req.headers.cookie, authorization: req.headers.authorization })) {
			throw new HttpError(401, "unauthorized");
		}

		// `GET /api/keybindings` → the user's TUI keybinding file (read-only), so the
		// browser can follow the same chords the terminal does.
		if (pathname === "/api/keybindings") {
			if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed");
			const loaded = loadKeybindingsFile(options.agentDir ?? resolveAgentDir());
			sendJson(res, 200, { exists: loaded.exists, actions: loaded.actions });
			return;
		}

		const segments = pathname
			.slice("/api/".length)
			.split("/")
			.filter((segment) => segment.length > 0)
			.map((segment) => {
				try {
					return decodeURIComponent(segment);
				} catch {
					return segment;
				}
			});

		// POST /api/cli → start a new pi CLI/TUI window in `cwd` (tmux session `pi-web`).
		if (segments[0] === "cli") {
			if (segments.length !== 1) throw new HttpError(404, "not_found");
			if (method !== "POST") throw new HttpError(405, "method_not_allowed");
			const body = await readJsonBody(req);
			if (typeof body.cwd !== "string") throw new HttpError(400, "invalid_request", "cwd must be a string");
			const session = await options.registry.startCli({ cwd: body.cwd });
			sendJson(res, 200, { ok: true, session });
			return;
		}

		// /api/sessions ...
		if (segments[0] === "sessions") {
			if (segments.length === 1) {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				const sessions = await options.registry.listSessions();
				sendJson(res, 200, { sessions });
				return;
			}
			const id = segments[1];
			// `GET /api/sessions/importable` — on-disk session metadata for the import dialog.
			if (segments.length === 2 && id === "importable") {
				if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed");
				const sessions = await options.registry.listImportable({
					q: url.searchParams.get("q"),
					limit: url.searchParams.get("limit"),
				});
				sendJson(res, 200, { ok: true, sessions });
				return;
			}
			// `POST /api/sessions/import { id }` — resume an on-disk session in a new CLI window.
			if (segments.length === 2 && id === "import") {
				if (method !== "POST") throw new HttpError(405, "method_not_allowed");
				const body = await readJsonBody(req);
				if (typeof body.id !== "string" || body.id.trim().length === 0) {
					throw new HttpError(400, "invalid_request", "id must be a non-empty string");
				}
				const result = await options.registry.importSession({ id: body.id });
				sendJson(res, 200, { ok: true, already: result.already, session: result.session });
				return;
			}
			if (segments.length === 2) {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				const detail = await options.registry.getSession(id, { tail: url.searchParams.get("tail") });
				if (!detail) throw new HttpError(404, "not_found");
				sendJson(res, 200, detail);
				return;
			}
			if (segments.length === 3) {
				const action = segments[2];
				if (action === "close") {
					if (method !== "POST") throw new HttpError(405, "method_not_allowed");
					const result = await options.registry.closeSession(id);
					sendJson(res, 200, { ok: true, closed: result.closed });
					return;
				}
				// `POST /api/sessions/:id/focus` — the browser UI is looking at this
				// session (the only user-gesture report; see WEB_PROTOCOL.md).
				if (action === "focus") {
					if (method !== "POST") throw new HttpError(405, "method_not_allowed");
					const result = options.registry.focusSession(id);
					sendJson(res, 200, { ok: true, live: result.live, notified: result.notified });
					return;
				}
				if (action === "resume-into") {
					if (method !== "POST") throw new HttpError(405, "method_not_allowed");
					const body = await readJsonBody(req);
					if (typeof body.target !== "string" || body.target.trim().length === 0) {
						throw new HttpError(400, "invalid_request", "target must be a non-empty string");
					}
					const result = await options.registry.resumeInto({ id, target: body.target });
					sendJson(res, 200, { ok: true, already: result.already, session: result.session });
					return;
				}
				if (action === "command") {
					if (method !== "POST") throw new HttpError(405, "method_not_allowed");
					const body = await readJsonBody(req);
					if (typeof body.command !== "string" || body.command.length === 0) {
						throw new HttpError(400, "invalid_request", "command must be a non-empty string");
					}
					const { command, ...fields } = body;
					const result = await options.registry.command(id, command, fields);
					sendJson(res, 200, result);
					return;
				}
				if (action === "entries") {
					if (method !== "GET") throw new HttpError(405, "method_not_allowed");
					const page = await options.registry.entriesPage(id, {
						before: url.searchParams.get("before"),
						limit: url.searchParams.get("limit"),
					});
					if (!page) throw new HttpError(404, "not_found");
					sendJson(res, 200, page);
					return;
				}
				if (action === "models") {
					if (method !== "GET") throw new HttpError(405, "method_not_allowed");
					const models = await options.registry.modelsFor(id);
					if (!models) throw new HttpError(404, "not_found");
					sendJson(res, 200, { models: models.models });
					return;
				}
				if (action === "commands") {
					if (method !== "GET") throw new HttpError(405, "method_not_allowed");
					const commands = await options.registry.commandsFor(id);
					if (!commands) throw new HttpError(404, "not_found");
					sendJson(res, 200, { commands: commands.commands });
					return;
				}
				if (action === "stream") {
					if (method !== "GET") throw new HttpError(405, "method_not_allowed");
					await handleSessionStream(req, res, id, url.searchParams);
					return;
				}
				throw new HttpError(404, "not_found");
			}
			// `GET /api/sessions/:id/entries/:entryRef/full` → one untruncated entry.
			if (segments.length === 5 && segments[2] === "entries" && segments[4] === "full") {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				const full = await options.registry.entryFull(id, segments[3]);
				if (!full) throw new HttpError(404, "not_found");
				sendJson(res, 200, full);
				return;
			}
			throw new HttpError(404, "not_found");
		}

		// /api/plugins ...
		if (segments[0] === "plugins") {
			if (segments.length === 1) {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				sendJson(res, 200, { plugins: options.plugins.list() });
				return;
			}
			const pluginName = segments[1];
			if (segments.length === 4 && segments[2] === "rpc") {
				if (method !== "POST") throw new HttpError(405, "method_not_allowed");
				const rpcMethod = segments[3];
				const raw = await readJsonBodyValue(req);
				const params = raw === undefined ? {} : raw;
				const query = searchParamsRecord(url.searchParams);
				const reqInfo: PluginRequest = { method, path: pathname, query };
				const result = await options.plugins.callRpc(pluginName, rpcMethod, params, reqInfo);
				if (!result.ok) throw new HttpError(result.status, result.error, result.message);
				sendJson(res, 200, { ok: true, data: result.data === undefined ? null : result.data });
				return;
			}
			if (segments.length === 4 && segments[2] === "events") {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				const streamName = segments[3];
				const query = searchParamsRecord(url.searchParams);
				if (!options.plugins.hasStream(pluginName, streamName)) throw new HttpError(404, "not_found");
				await handlePluginStream(req, res, pluginName, streamName, pathname, query);
				return;
			}
			if (segments.length >= 3 && segments[2] === "web") {
				if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed");
				const relPath = segments.slice(3).join("/");
				const entry = await options.plugins.getWebEntry(pluginName, relPath);
				if (!entry.ok) throw new HttpError(entry.status, entry.error);
				await streamFile(req, res, method, entry.filePath, entry.size, "no-cache");
				return;
			}
			throw new HttpError(404, "not_found");
		}

		throw new HttpError(404, "not_found");
	}

	// ---------------------------------------------------------------------
	// SSE streams
	// ---------------------------------------------------------------------

	async function handleSessionStream(
		req: IncomingMessage,
		res: ServerResponse,
		id: string,
		params: URLSearchParams,
	): Promise<void> {
		const subscriber = new SseConnection(res);
		const unsubscribe = options.registry.addSubscriber(id, subscriber);
		// `?since=` (explicit reconnect) wins over the browser's `Last-Event-ID`.
		const since = params.get("since") ?? headerValue(req.headers["last-event-id"]);
		let bootstrap: Awaited<ReturnType<SessionRegistry["streamBootstrap"]>> = null;
		try {
			bootstrap = await options.registry.streamBootstrap(id, { tail: params.get("tail"), since });
		} catch (error) {
			unsubscribe();
			throw error;
		}
		if (!bootstrap) {
			unsubscribe();
			subscriber.closed = true;
			throw new HttpError(404, "not_found");
		}
		if (subscriber.closed) {
			unsubscribe();
			return;
		}
		beginSse(res);
		const heartbeat = setInterval(() => {
			if (!subscriber.closed) subscriber.send("ping", {});
		}, heartbeatMs);
		heartbeat.unref?.();
		let cleaned = false;
		const cleanup = () => {
			if (cleaned) return;
			cleaned = true;
			clearInterval(heartbeat);
			unsubscribe();
		};
		req.on("close", cleanup);
		res.on("close", cleanup);
		res.on("error", cleanup);
		if (bootstrap.mode === "resume") {
			// Incremental resume: a minimal `session` summary + `resume` marker, then
			// the missed `{seq, event}` frames in order (no snapshot at all).
			subscriber.send("session", bootstrap.session);
			subscriber.send("resume", {
				sessionId: id,
				seq: bootstrap.seq,
				from: parseSince(since) ?? 0,
				count: bootstrap.events.length,
			});
			for (const entry of bootstrap.events) subscriber.send("event", entry, entry.seq);
		} else {
			subscriber.send("snapshot", bootstrap.snapshot);
			subscriber.send("session", bootstrap.session);
		}
		subscriber.resume();
	}

	async function handlePluginStream(
		req: IncomingMessage,
		res: ServerResponse,
		name: string,
		streamName: string,
		pathname: string,
		query: Record<string, string>,
	): Promise<void> {
		const client = new PluginSseClient(res, { ...query });
		beginSse(res);
		client.start();
		const heartbeat = setInterval(() => {
			if (!client.closed) client.send("ping", {});
		}, heartbeatMs);
		heartbeat.unref?.();
		let pluginCleanup: (() => void) | null = null;
		let cleaned = false;
		const cleanup = () => {
			if (cleaned) return;
			cleaned = true;
			clearInterval(heartbeat);
			const run = pluginCleanup;
			pluginCleanup = null;
			if (run) {
				try {
					run();
				} catch (error) {
					log.warn("plugin stream cleanup failed", `${name}.${streamName}: ${formatError(error)}`);
				}
			}
		};
		const onGone = () => {
			client.markClosed();
			cleanup();
		};
		req.on("close", onGone);
		res.on("close", onGone);
		res.on("error", onGone);
		try {
			const result = await options.plugins.openStream(name, streamName, client, {
				method: "GET",
				path: pathname,
				query: { ...query },
			});
			if (result.ok) {
				pluginCleanup = result.cleanup;
				if (client.closed) cleanup();
			} else {
				log.warn("plugin stream failed", `${name}.${streamName}: ${result.message ?? result.error}`);
				if (!client.closed) {
					client.send("error", { error: result.error, message: result.message ?? result.error });
					client.markClosed();
					try {
						if (!res.writableEnded) res.end();
					} catch {
						// ignore
					}
				}
				cleanup();
			}
		} catch (error) {
			log.error("plugin stream failed", `${name}.${streamName}: ${formatError(error)}`);
			client.markClosed();
			cleanup();
			try {
				if (!res.writableEnded) res.end();
			} catch {
				// ignore
			}
		}
	}

	// ---------------------------------------------------------------------
	// Static frontend
	// ---------------------------------------------------------------------

	async function handleStatic(req: IncomingMessage, res: ServerResponse, method: string, pathname: string): Promise<void> {
		if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "method_not_allowed");
		const webDir = resolve(options.webDir);
		let decoded: string;
		try {
			decoded = decodeURIComponent(pathname);
		} catch {
			throw new HttpError(400, "bad_request");
		}
		if (decoded.includes("\0")) throw new HttpError(400, "bad_request");
		const indexFile = join(webDir, "index.html");
		let indexStat: ReturnType<typeof statSync> | null = null;
		try {
			indexStat = statSync(indexFile);
		} catch {
			indexStat = null;
		}
		if (!indexStat || !indexStat.isFile()) {
			const html = missingWebPage(webDir);
			res.writeHead(503, {
				"Content-Type": "text/html; charset=utf-8",
				"Content-Length": Buffer.byteLength(html),
				"Cache-Control": "no-store",
				"Retry-After": "5",
				"X-Content-Type-Options": "nosniff",
			});
			res.end(method === "HEAD" ? undefined : html);
			return;
		}
		const relative = decoded.replace(/^\/+/, "");
		if (relative.length > 0) {
			const candidate = resolve(webDir, relative);
			if (candidate !== webDir && !candidate.startsWith(webDir + sep)) {
				sendText(res, 403, "forbidden\n");
				return;
			}
			let fileStat: Awaited<ReturnType<typeof stat>> | null = null;
			try {
				fileStat = await stat(candidate);
			} catch {
				fileStat = null;
			}
			if (fileStat && fileStat.isFile()) {
				const immutable = relative.startsWith("assets/");
				await streamFile(req, res, method, candidate, fileStat.size, immutable ? "public, max-age=31536000, immutable" : "no-cache");
				return;
			}
		}
		// SPA fallback → index.html
		await streamFile(req, res, method, indexFile, indexStat.size, "no-cache");
	}

	async function streamFile(
		req: IncomingMessage,
		res: ServerResponse,
		method: string,
		file: string,
		size: number,
		cacheControl: string,
	): Promise<void> {
		const contentType = MIME_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream";
		// Static + plugin assets: gzip when negotiated and the file is worth it
		// (the prebuilt bundle is ~438 KB raw / ~137 KB gzipped).
		const compress = shouldGzip({
			acceptEncoding: req.headers["accept-encoding"],
			contentType,
			size,
		});
		// `Vary: Accept-Encoding` belongs on the identity branch too (a compressible
		// type was negotiated, even when the outcome was "no gzip"): a shared cache
		// must not hand the uncompressed body to a gzip-capable client.
		const vary: Record<string, string> = isCompressibleContentType(contentType) ? { Vary: "Accept-Encoding" } : {};
		if (compress) {
			try {
				const raw = await readFile(file);
				const body = await new Promise<Buffer>((resolvePromise, rejectPromise) => {
					gzip(raw, (error, result) => (error ? rejectPromise(error) : resolvePromise(result)));
				});
				res.writeHead(200, {
					"Content-Type": contentType,
					"Content-Length": body.length,
					"Content-Encoding": "gzip",
					...vary,
					"Cache-Control": cacheControl,
					"X-Content-Type-Options": "nosniff",
				});
				res.end(method === "HEAD" ? undefined : body);
				return;
			} catch {
				// Fall through to the uncompressed stream below.
			}
		}
		res.writeHead(200, {
			"Content-Type": contentType,
			"Content-Length": size,
			...vary,
			"Cache-Control": cacheControl,
			"X-Content-Type-Options": "nosniff",
		});
		if (method === "HEAD") {
			res.end();
			return;
		}
		await new Promise<void>((resolvePromise) => {
			const stream = createReadStream(file);
			let done = false;
			const finish = () => {
				if (done) return;
				done = true;
				resolvePromise();
			};
			stream.on("error", () => {
				try {
					res.destroy();
				} catch {
					// ignore
				}
				finish();
			});
			res.on("close", () => {
				stream.destroy();
				finish();
			});
			res.on("finish", finish);
			stream.pipe(res);
		});
	}

	// ---------------------------------------------------------------------
	// Listen
	// ---------------------------------------------------------------------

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
		server.listen(options.port, options.host);
	});
	server.on("error", (error) => log.error("http server error", formatError(error)));
	const address = server.address();
	if (address && typeof address === "object") boundPort = address.port;

	const displayHost = options.host === "0.0.0.0" || options.host === "" ? "127.0.0.1" : options.host === "::" ? "[::1]" : options.host;
	const url = `http://${displayHost.includes(":") && !displayHost.startsWith("[") ? `[${displayHost}]` : displayHost}:${boundPort}`;

	return {
		server,
		host: options.host,
		port: boundPort,
		url,
		async close() {
			await new Promise<void>((resolvePromise) => {
				const timer = setTimeout(() => {
					try {
						server.closeAllConnections?.();
					} catch {
						// ignore
					}
					resolvePromise();
				}, 1500);
				timer.unref?.();
				try {
					server.close(() => {
						clearTimeout(timer);
						resolvePromise();
					});
					server.closeAllConnections?.();
				} catch {
					clearTimeout(timer);
					resolvePromise();
				}
			});
		},
	};
}

function mapError(error: unknown): { status: number; code: string; message?: string; data?: Record<string, unknown> } {
	if (error instanceof HttpError) {
		return { status: error.status, code: error.code, ...(error.message && error.message !== error.code ? { message: error.message } : {}) };
	}
	if (error instanceof RegistryError) {
		const message = error.message && error.message !== error.code ? error.message : undefined;
		const data = Object.keys(error.data).length > 0 ? error.data : undefined;
		switch (error.code) {
			case "not_found":
			case "entry_not_found":
				return { status: 404, code: error.code, ...(message ? { message } : {}) };
			case "entry_too_large":
				return { status: 413, code: error.code, message: error.message };
			case "not_live":
			case "cursor_stale":
			case "already_live":
				return {
					status: 409,
					code: error.code,
					...(message ? { message } : {}),
					...(data ? { data } : {}),
				};
			case "invalid_cwd":
				return { status: 400, code: error.code, ...(message ? { message } : {}) };
			case "cwd_not_allowed":
				return { status: 403, code: error.code, ...(message ? { message } : {}) };
			case "tmux_unavailable":
				return { status: 503, code: error.code, ...(message ? { message } : {}) };
			case "launch_timeout":
				return { status: 504, code: error.code, ...(message ? { message } : {}) };
			case "quit_failed":
			case "launch_failed":
			case "window_died":
			case "switch_failed":
				return { status: 500, code: error.code, message: error.message };
			default:
				return { status: 500, code: error.code };
		}
	}
	return { status: 500, code: "internal_error", message: formatError(error) };
}
