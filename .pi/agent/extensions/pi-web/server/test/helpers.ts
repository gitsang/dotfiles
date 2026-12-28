/**
 * Shared hermetic test helpers (not a test suite by itself).
 */

import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import { connect, createServer, type Server as NetServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const SERVER_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
export const FIXTURES_DIR = join(SERVER_ROOT, "fixtures");

export function makeTempDir(prefix = "pi-web-test-"): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

export function removeDir(dir: string): void {
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		// ignore
	}
}

export async function waitFor(condition: () => boolean, timeoutMs = 4000, intervalMs = 10): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) throw new Error("waitFor timed out");
		await delay(intervalMs);
	}
}

export async function waitForAsync(condition: () => Promise<boolean>, timeoutMs = 4000, intervalMs = 15): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("waitForAsync timed out");
		await delay(intervalMs);
	}
}

export function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

export interface TestEnv {
	root: string;
	home: string;
	dataDir: string;
	runtimeDir: string;
	socketPath: string;
	panelsDir: string;
	sessionsDir: string;
	webDir: string;
	agentDir: string;
	env: Record<string, string>;
	cleanup(): void;
}

export function makeTestEnv(options: { withWeb?: boolean } = {}): TestEnv {
	const root = makeTempDir();
	const home = join(root, "home");
	const dataDir = join(root, "data");
	const runtimeDir = join(root, "run", "pi-web");
	const socketPath = join(root, "run", "agent.sock");
	const panelsDir = join(runtimeDir, "panels");
	const sessionsDir = join(root, "sessions");
	const webDir = join(root, "web");
	const agentDir = join(root, "agent");
	for (const dir of [home, dataDir, join(root, "run"), runtimeDir, panelsDir, sessionsDir, webDir, agentDir]) {
		mkdirSync(dir, { recursive: true });
	}
	if (options.withWeb) {
		writeFileSync(join(webDir, "index.html"), "<!doctype html><html><body><div id=root>pi-web test</div></body></html>");
		mkdirSync(join(webDir, "assets"), { recursive: true });
		writeFileSync(join(webDir, "assets", "app-abc123.js"), "console.log('hi');\n");
	}
	const env: Record<string, string> = {
		HOME: home,
		XDG_RUNTIME_DIR: join(root, "run"),
		PI_WEB_DATA_DIR: dataDir,
		PI_WEB_SOCKET: socketPath,
		PI_WEB_SESSION_DIR: sessionsDir,
		PI_CODING_AGENT_DIR: agentDir,
		PATH: process.env.PATH ?? "",
	};
	return {
		root,
		home,
		dataDir,
		runtimeDir,
		socketPath,
		panelsDir,
		sessionsDir,
		webDir,
		agentDir,
		env,
		cleanup() {
			removeDir(root);
		},
	};
}

export function writeFakePi(root: string): string {
	const target = join(root, "fake-pi.mjs");
	copyFileSync(join(FIXTURES_DIR, "fake-pi.mjs"), target);
	chmodSync(target, 0o755);
	return target;
}

// ---------------------------------------------------------------------------
// HTTP / SSE helpers
// ---------------------------------------------------------------------------

export interface JsonResponse {
	status: number;
	body: string;
	json: any;
	headers: Record<string, string | string[] | undefined>;
}

export async function httpJson(
	url: string,
	options: { method?: string; headers?: Record<string, string>; body?: unknown; cookie?: string; bearer?: string } = {},
): Promise<JsonResponse> {
	const headers: Record<string, string> = { ...(options.headers ?? {}) };
	if (options.cookie) headers.Cookie = options.cookie;
	if (options.bearer) headers.Authorization = `Bearer ${options.bearer}`;
	let body: string | undefined;
	if (options.body !== undefined) {
		headers["Content-Type"] = headers["Content-Type"] ?? "application/json";
		body = typeof options.body === "string" ? options.body : JSON.stringify(options.body);
	}
	const res = await fetch(url, { method: options.method ?? "GET", headers, ...(body !== undefined ? { body } : {}) });
	const text = await res.text();
	let json: any = null;
	try {
		json = text.length > 0 ? JSON.parse(text) : null;
	} catch {
		json = null;
	}
	const headerRecord: Record<string, string | string[] | undefined> = {};
	res.headers.forEach((value, key) => {
		headerRecord[key] = value;
	});
	return { status: res.status, body: text, json, headers: headerRecord };
}

export function extractCookie(setCookie: string | string[] | undefined): string {
	const raw = Array.isArray(setCookie) ? setCookie[0] : setCookie;
	if (!raw) return "";
	return raw.split(";")[0];
}

export interface SseEvent {
	id?: string;
	event: string;
	data: string;
	json?: any;
}

export class SseClient {
	status = 0;
	headers: Record<string, string | string[] | undefined> = {};
	events: SseEvent[] = [];
	body = "";
	ended = false;
	private res: IncomingMessage | null = null;
	private req: ClientRequest | null = null;
	private buffer = "";

	static open(url: string, options: { headers?: Record<string, string> } = {}): Promise<SseClient> {
		const client = new SseClient();
		return new Promise<SseClient>((resolvePromise, reject) => {
			const req = httpRequest(url, { method: "GET", headers: options.headers ?? {} }, (res) => {
				client.res = res;
				client.status = res.statusCode ?? 0;
				const headers: Record<string, string | string[] | undefined> = {};
				for (const [key, value] of Object.entries(res.headers)) headers[key] = value;
				client.headers = headers;
				const isSse = typeof res.headers["content-type"] === "string" && res.headers["content-type"].includes("text/event-stream");
				res.setEncoding("utf8");
				res.on("data", (chunk: string) => {
					if (!isSse) {
						client.body += chunk;
						return;
					}
					client.buffer += chunk;
					let idx = client.buffer.indexOf("\n\n");
					while (idx !== -1) {
						const block = client.buffer.slice(0, idx);
						client.buffer = client.buffer.slice(idx + 2);
						client.parseBlock(block);
						idx = client.buffer.indexOf("\n\n");
					}
				});
				res.on("end", () => {
					client.ended = true;
				});
				res.on("error", () => {
					client.ended = true;
				});
				resolvePromise(client);
			});
			client.req = req;
			req.on("error", (error) => {
				if (client.status === 0) reject(error);
				client.ended = true;
			});
			req.end();
		});
	}

	private parseBlock(block: string): void {
		const lines = block.split("\n");
		let id: string | undefined;
		let event = "message";
		const dataLines: string[] = [];
		for (const line of lines) {
			if (line.startsWith(":")) continue;
			const colon = line.indexOf(":");
			if (colon === -1) continue;
			const field = line.slice(0, colon);
			let value = line.slice(colon + 1);
			if (value.startsWith(" ")) value = value.slice(1);
			if (field === "id") id = value;
			else if (field === "event") event = value;
			else if (field === "data") dataLines.push(value);
		}
		if (dataLines.length === 0) return;
		const data = dataLines.join("\n");
		let json: any;
		try {
			json = JSON.parse(data);
		} catch {
			json = undefined;
		}
		this.events.push({ ...(id !== undefined ? { id } : {}), event, data, json });
	}

	async waitFor(predicate: (event: SseEvent) => boolean, timeoutMs = 4000): Promise<SseEvent> {
		const deadline = Date.now() + timeoutMs;
		for (;;) {
			const hit = this.events.find(predicate);
			if (hit) return hit;
			if (Date.now() > deadline) {
				throw new Error(`SseClient.waitFor timed out; events: ${JSON.stringify(this.events.map((e) => ({ event: e.event, data: e.data.slice(0, 120) })))}`);
			}
			await delay(10);
		}
	}

	async waitForEvent(eventName: string, predicate: (event: SseEvent) => boolean = () => true, timeoutMs = 4000): Promise<SseEvent> {
		return this.waitFor((event) => event.event === eventName && predicate(event), timeoutMs);
	}

	close(): void {
		try {
			this.req?.destroy();
		} catch {
			// ignore
		}
		try {
			this.res?.destroy();
		} catch {
			// ignore
		}
	}
}

// ---------------------------------------------------------------------------
// Fake extension client (connects to the daemon's extension UDS server)
// ---------------------------------------------------------------------------

export interface ExtensionClient {
	socket: Socket;
	path: string;
	frames: Record<string, unknown>[];
	send(frame: unknown): void;
	waitForFrame(predicate: (frame: Record<string, unknown>) => boolean, timeoutMs?: number): Promise<Record<string, unknown>>;
	framesOfType(type: string): Record<string, unknown>[];
	close(): void;
	readonly closed: boolean;
	waitClosed(timeoutMs?: number): Promise<void>;
}

export async function connectExtensionClient(
	socketPath: string,
	options: { onFrame?: (frame: Record<string, unknown>) => void } = {},
): Promise<ExtensionClient> {
	const socket = connect({ path: socketPath });
	await new Promise<void>((resolvePromise, reject) => {
		socket.once("connect", () => resolvePromise());
		socket.once("error", reject);
	});
	const frames: Record<string, unknown>[] = [];
	let buffer = "";
	let closed = false;
	socket.setEncoding("utf8");
	socket.on("data", (chunk: string) => {
		buffer += chunk;
		let nl = buffer.indexOf("\n");
		while (nl !== -1) {
			const line = buffer.slice(0, nl);
			buffer = buffer.slice(nl + 1);
			if (line.trim().length > 0) {
				try {
					const parsed = JSON.parse(line);
					if (parsed && typeof parsed === "object") {
						const frame = parsed as Record<string, unknown>;
						frames.push(frame);
						options.onFrame?.(frame);
					}
				} catch {
					// ignore
				}
			}
			nl = buffer.indexOf("\n");
		}
	});
	socket.on("close", () => {
		closed = true;
	});
	socket.on("error", () => {});
	const client: ExtensionClient = {
		socket,
		path: socketPath,
		frames,
		send(frame: unknown) {
			socket.write(`${JSON.stringify(frame)}\n`);
		},
		waitForFrame(predicate, timeoutMs = 4000) {
			return waitForValue(() => frames.find(predicate), timeoutMs, "extension frame");
		},
		framesOfType(type: string) {
			return frames.filter((frame) => frame.type === type);
		},
		close() {
			try {
				socket.destroy();
			} catch {
				// ignore
			}
		},
		get closed() {
			return closed;
		},
		waitClosed(timeoutMs = 4000) {
			return waitFor(() => closed, timeoutMs);
		},
	};
	return client;
}

/** Low-level HTTP request using node:http (lets tests control Host/Origin headers). */
export function rawRequest(
	url: string,
	options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<JsonResponse> {
	return new Promise<JsonResponse>((resolvePromise, reject) => {
		const req = httpRequest(url, { method: options.method ?? "GET", headers: options.headers ?? {} }, (res) => {
			let text = "";
			res.setEncoding("utf8");
			res.on("data", (chunk: string) => {
				text += chunk;
			});
			res.on("end", () => {
				let json: any = null;
				try {
					json = text.length > 0 ? JSON.parse(text) : null;
				} catch {
					json = null;
				}
				const headers: Record<string, string | string[] | undefined> = {};
				for (const [key, value] of Object.entries(res.headers)) headers[key] = value;
				resolvePromise({ status: res.statusCode ?? 0, body: text, json, headers });
			});
		});
		req.on("error", reject);
		if (options.body !== undefined) req.write(options.body);
		req.end();
	});
}

export async function waitForValue<T>(getter: () => T | undefined, timeoutMs = 4000, label = "value"): Promise<T> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const value = getter();
		if (value !== undefined) return value;
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
		await delay(10);
	}
}

// ---------------------------------------------------------------------------
// Fake panel UDS server (speaks pi-panel/sidebar@1)
// ---------------------------------------------------------------------------

export interface FakePanelServer {
	socketPath: string;
	descriptorPath: string;
	descriptor: Record<string, unknown>;
	hellos: Record<string, unknown>[];
	messages: Record<string, unknown>[];
	connectionCount: number;
	sendFrame(frameOverrides?: Record<string, unknown>): void;
	sendRaw(record: Record<string, unknown>): void;
	close(): Promise<void>;
	cleanup(): void;
}

export function makePanelFrame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		t: "frame",
		seq: 1,
		width: 34,
		totalRows: 2,
		animating: false,
		collapsed: [],
		rows: [{ text: "Agent one" }, { text: "Agent two", agentId: "sess-1" }],
		hits: [{ row: 1, kind: "toggle", agentId: "sess-1" }],
		agents: [{ agentId: "sess-1" }],
		activePaneByWindow: {},
		storeRecordCount: 2,
		...overrides,
	};
}

export async function startFakePanelServer(
	panelsDir: string,
	options: { id?: string; title?: string; defaultWidth?: number; silent?: boolean } = {},
): Promise<FakePanelServer> {
	const id = options.id ?? "pi-panel.sidebar";
	const title = options.title ?? "Agents";
	const socketPath = join(panelsDir, `panel-${id.replace(/[^a-zA-Z0-9]/g, "-")}.sock`);
	const server: NetServer = createServer((socket) => {
		fake.connectionCount += 1;
		let buffer = "";
		socket.setEncoding("utf8");
		socket.on("data", (chunk: string) => {
			buffer += chunk;
			let nl = buffer.indexOf("\n");
			while (nl !== -1) {
				const line = buffer.slice(0, nl);
				buffer = buffer.slice(nl + 1);
				if (line.trim().length > 0) {
					try {
						const parsed = JSON.parse(line) as Record<string, unknown>;
						fake.messages.push(parsed);
						if (parsed.t === "hello") {
							fake.hellos.push(parsed);
							if (!options.silent) {
								socket.write(`${JSON.stringify({ t: "hello_ok", proto: 1, pid: process.pid, seq: 1 })}\n`);
								socket.write(`${JSON.stringify(makePanelFrame())}\n`);
							}
						} else if (parsed.t === "ping") {
							if (!options.silent) socket.write(`${JSON.stringify({ t: "pong", seq: 1 })}\n`);
						}
					} catch {
						// ignore malformed
					}
				}
				nl = buffer.indexOf("\n");
			}
		});
		socket.on("error", () => {});
	});
	const fake: FakePanelServer = {
		socketPath,
		descriptorPath: join(panelsDir, `${id}.json`),
		descriptor: {},
		hellos: [],
		messages: [],
		connectionCount: 0,
		sendFrame(frameOverrides: Record<string, unknown> = {}) {
			fake.sendRaw(makePanelFrame(frameOverrides));
		},
		sendRaw(record: Record<string, unknown>) {
			for (const socket of sockets) socket.write(`${JSON.stringify(record)}\n`);
		},
		async close() {
			for (const socket of sockets) socket.destroy();
			await new Promise<void>((resolvePromise) => server.close(() => resolvePromise()));
		},
		cleanup() {
			try {
				rmSync(fake.descriptorPath, { force: true });
			} catch {
				// ignore
			}
		},
	};
	const sockets = new Set<Socket>();
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolvePromise, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () => {
			server.removeListener("error", reject);
			resolvePromise();
		});
	});
	const descriptor = {
		proto: 1,
		id,
		title,
		provider: "pi-panel",
		panelProto: "pi-panel/sidebar@1",
		transport: { kind: "uds-ndjson", path: socketPath },
		pid: process.pid,
		updatedAt: Date.now(),
		defaultWidth: options.defaultWidth ?? 34,
	};
	fake.descriptor = descriptor;
	writeFileSync(fake.descriptorPath, JSON.stringify(descriptor), { mode: 0o600 });
	return fake;
}

// ---------------------------------------------------------------------------
// Session file fixtures
// ---------------------------------------------------------------------------

export interface SessionFixtureOptions {
	id: string;
	cwd?: string;
	createdAt?: string;
	entries?: Record<string, unknown>[];
	name?: string | null;
}

export function writeSessionFile(sessionsDir: string, options: SessionFixtureOptions): string {
	const cwd = options.cwd ?? "/tmp/project";
	const projectDir = join(sessionsDir, `--${cwd.replace(/^\/+/, "").replace(/[/\\:]/g, "-")}--`);
	mkdirSync(projectDir, { recursive: true });
	const createdAt = options.createdAt ?? "2025-01-02T03:04:05.000Z";
	const stamp = createdAt.replace(/[:.]/g, "-");
	const file = join(projectDir, `${stamp}_${options.id}.jsonl`);
	const lines: string[] = [];
	lines.push(JSON.stringify({ type: "session", version: 3, id: options.id, timestamp: createdAt, cwd }));
	for (const entry of options.entries ?? []) lines.push(JSON.stringify(entry));
	writeFileSync(file, `${lines.join("\n")}\n`);
	return file;
}

export function messageEntry(id: string, parentId: string | null, role: string, text: string | Record<string, unknown>, timestamp = "2025-01-02T03:05:00.000Z"): Record<string, unknown> {
	const message: Record<string, unknown> =
		role === "assistant"
			? {
					role,
					content: [{ type: "text", text: typeof text === "string" ? text : "..." }],
					api: "anthropic-messages",
					provider: "anthropic",
					model: "claude-test",
					usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
					stopReason: "stop",
					timestamp: Date.parse(timestamp),
				}
			: typeof text === "string"
				? { role, content: text, timestamp: Date.parse(timestamp) }
				: { role, ...text, timestamp: Date.parse(timestamp) };
	return { type: "message", id, parentId, timestamp, message };
}

export function fileMode(path: string): number {
	return statSync(path).mode & 0o777;
}

export function writeFile(path: string, content: string, mode = 0o644): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, content, { mode });
}
