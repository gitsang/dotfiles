/**
 * HTTP API + SSE + static frontend server (WEB_PROTOCOL.md v1).
 *
 * - cookie (`pi_web`) or Bearer auth for `/api/*` except `/api/health` and
 *   `/api/auth*` (+ `/api/logout`)
 * - Host/Origin checks (loopback / configured hostname only)
 * - SSE streams: `snapshot` first, live events with `id: <seq>` and
 *   `data: {seq, event}`, `session`/`snapshot`/`handoff`/`ping` control events
 * - static files from `web/dist` with SPA fallback and a friendly 503 page
 */

import { createReadStream, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { formatError, type LoggerLike } from "./log.ts";
import type { AuthManager } from "./auth.ts";
import { isAllowedHostHeader, isAllowedOrigin } from "./paths.ts";
import { RegistryError, type SessionRegistry } from "./sessions.ts";
import type { PanelManager, PanelSubscriber } from "./panels.ts";
import {
	DEFAULT_HEARTBEAT_MS,
	MAX_HTTP_BODY_BYTES,
	SERVER_NAME,
	isRecord,
	type SessionSummary,
	type StreamSubscriber,
} from "./wire.ts";

export interface HttpServerOptions {
	host: string;
	port: number;
	auth: AuthManager;
	registry: SessionRegistry;
	panels: PanelManager;
	webDir: string;
	version: string;
	log: LoggerLike;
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
	res.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(payload),
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
	});
	res.end(payload);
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

/** SSE writer implementing both session and panel subscriber contracts. */
export class SseConnection implements StreamSubscriber, PanelSubscriber {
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
				sendJson(res, mapped.status, { ok: false, error: mapped.code, ...(mapped.message ? { message: mapped.message } : {}) });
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
			await handleApi(req, res, method, pathname);
			return;
		}
		await handleStatic(req, res, method, pathname);
	}

	// ---------------------------------------------------------------------
	// API
	// ---------------------------------------------------------------------

	async function handleApi(req: IncomingMessage, res: ServerResponse, method: string, pathname: string): Promise<void> {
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

		// /api/sessions ...
		if (segments[0] === "sessions") {
			if (segments.length === 1) {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				const sessions = await options.registry.listSessions();
				sendJson(res, 200, { sessions });
				return;
			}
			if (segments.length === 2 && segments[1] === "new") {
				if (method !== "POST") throw new HttpError(405, "method_not_allowed");
				const body = await readJsonBody(req);
				if (body.cwd !== undefined && (typeof body.cwd !== "string" || body.cwd.trim().length === 0)) {
					throw new HttpError(400, "invalid_request", "cwd must be a non-empty string");
				}
				const cwd = typeof body.cwd === "string" ? body.cwd : null;
				const created = await options.registry.newSession(cwd);
				sendJson(res, 201, { ok: true, id: created.id });
				return;
			}
			const id = segments[1];
			if (segments.length === 2) {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				const detail = await options.registry.getSession(id);
				if (!detail) throw new HttpError(404, "not_found");
				sendJson(res, 200, detail);
				return;
			}
			if (segments.length === 3) {
				const action = segments[2];
				if (action === "resume") {
					if (method !== "POST") throw new HttpError(405, "method_not_allowed");
					await readJsonBody(req);
					const resumed = await options.registry.resumeSession(id);
					sendJson(res, 200, { ok: true, id: resumed.id });
					return;
				}
				if (action === "prewarm") {
					if (method !== "POST") throw new HttpError(405, "method_not_allowed");
					await readJsonBody(req);
					const state = await options.registry.prewarm(id);
					if (!state) throw new HttpError(404, "not_found");
					if (state === "starting") {
						sendJson(res, 202, { ok: true, starting: true });
						return;
					}
					sendJson(res, 200, { ok: true, starting: false });
					return;
				}
				if (action === "stop") {
					if (method !== "POST") throw new HttpError(405, "method_not_allowed");
					await readJsonBody(req);
					await options.registry.stopSession(id);
					sendJson(res, 200, { ok: true });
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
					await handleSessionStream(req, res, id);
					return;
				}
				throw new HttpError(404, "not_found");
			}
			throw new HttpError(404, "not_found");
		}

		// /api/panels ...
		if (segments[0] === "panels") {
			if (segments.length === 1) {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				sendJson(res, 200, { panels: options.panels.list() });
				return;
			}
			const panelId = segments[1];
			if (segments.length === 3 && segments[2] === "stream") {
				if (method !== "GET") throw new HttpError(405, "method_not_allowed");
				await handlePanelStream(req, res, panelId);
				return;
			}
			if (segments.length === 3 && segments[2] === "action") {
				if (method !== "POST") throw new HttpError(405, "method_not_allowed");
				const body = await readJsonBody(req);
				const result = options.panels.action(panelId, body);
				if (!result.ok) throw new HttpError(result.status, result.error);
				sendJson(res, 200, { ok: true });
				return;
			}
			throw new HttpError(404, "not_found");
		}

		throw new HttpError(404, "not_found");
	}

	// ---------------------------------------------------------------------
	// SSE streams
	// ---------------------------------------------------------------------

	async function handleSessionStream(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
		const subscriber = new SseConnection(res);
		const unsubscribe = options.registry.addSubscriber(id, subscriber);
		let detail: { session: SessionSummary; snapshot: unknown } | null = null;
		try {
			detail = await options.registry.getSession(id);
		} catch (error) {
			unsubscribe();
			throw error;
		}
		if (!detail) {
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
		subscriber.send("snapshot", detail.snapshot);
		subscriber.send("session", detail.session);
		subscriber.resume();
	}

	async function handlePanelStream(req: IncomingMessage, res: ServerResponse, id: string): Promise<void> {
		const status = options.panels.get(id);
		if (!status) throw new HttpError(404, "panel_not_found");
		const subscriber = new SseConnection(res);
		beginSse(res);
		const unsubscribe = options.panels.subscribe(id, subscriber);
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
		const panelInfo: Record<string, unknown> = {
			id: status.descriptor.id,
			title: status.descriptor.title,
			available: status.available,
		};
		if (!status.available && status.error) panelInfo.error = status.error;
		subscriber.send("panel", panelInfo);
		const frame = options.panels.latestFrame(id);
		if (frame) subscriber.send("frame", frame);
		subscriber.resume();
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
		res.writeHead(200, {
			"Content-Type": contentType,
			"Content-Length": size,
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

function mapError(error: unknown): { status: number; code: string; message?: string } {
	if (error instanceof HttpError) {
		return { status: error.status, code: error.code, ...(error.message && error.message !== error.code ? { message: error.message } : {}) };
	}
	if (error instanceof RegistryError) {
		switch (error.code) {
			case "not_found":
				return { status: 404, code: "not_found" };
			case "not_live":
			case "already_live":
			case "not_daemon_owned":
				return { status: 409, code: error.code };
			case "invalid_cwd":
				return { status: 400, code: "invalid_cwd", message: error.message };
			case "spawn_failed":
				return { status: 500, code: "spawn_failed", message: error.message };
			default:
				return { status: 500, code: error.code };
		}
	}
	return { status: 500, code: "internal_error", message: formatError(error) };
}
