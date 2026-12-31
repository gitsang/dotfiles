import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import { request as httpRequest } from "node:http";
import { gunzipSync } from "node:zlib";
import { CliLaunchError, LAUNCH_TOKEN_ENV_VAR, type CliLaunchHandle, type CliLaunchRequest, type CliLauncher } from "../src/cli-launcher.ts";
import { startDaemon, AlreadyRunningError, type DaemonOptions, type RunningDaemon } from "../src/daemon.ts";
import { connectExtensionClient, extractCookie, httpJson, makeTempDir, messageEntry, rawRequest, removeDir, SseClient, waitFor, writeSessionFile, type ExtensionClient, type TestEnv } from "./helpers.ts";
import { makeTestEnv } from "./helpers.ts";

const PASSWORD = "test-password";

interface DaemonFix {
	env: TestEnv;
	daemon: RunningDaemon;
	cookie: string;
	url: string;
	api(path: string, options?: Parameters<typeof httpJson>[1]): Promise<Awaited<ReturnType<typeof httpJson>>>;
	connect(): Promise<ExtensionClient>;
	cleanup(): Promise<void>;
}

async function startFix(
	options: Partial<DaemonOptions> & { withWeb?: boolean; password?: string | null; prepare?: (env: TestEnv) => void } = {},
): Promise<DaemonFix> {
	const { withWeb, password: passwordOption, prepare, ...daemonOptions } = options;
	const env = makeTestEnv({ withWeb: withWeb !== false });
	prepare?.(env);
	const password = passwordOption === undefined ? PASSWORD : passwordOption;
	const daemon = await startDaemon({
		env: env.env,
		dataDir: env.dataDir,
		socketPath: env.socketPath,
		port: 0,
		host: "127.0.0.1",
		webDir: env.webDir,
		password,
		silent: true,
		heartbeatMs: 120,
		commandTimeouts: { defaultMs: 250, compactMs: 600, modelsMs: 200 },
		...daemonOptions,
	});
	const url = daemon.url;
	let cookie = "";
	if (password !== null) {
		const login = await httpJson(`${url}/api/auth`, { method: "POST", body: { password } });
		assert.equal(login.status, 200);
		cookie = extractCookie(login.headers["set-cookie"]);
		assert.ok(cookie.startsWith("pi_web="));
	}
	return {
		env,
		daemon,
		cookie,
		url,
		api(path, reqOptions = {}) {
			return httpJson(`${url}${path}`, { ...reqOptions, cookie: reqOptions.cookie ?? cookie });
		},
		connect() {
			return connectExtensionClient(env.socketPath);
		},
		async cleanup() {
			await daemon.close().catch(() => {});
			env.cleanup();
		},
	};
}

function extensionHello(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: "hello",
		proto: 1,
		client: { name: "pi-web-extension", version: "0.1.0" },
		session: {
			sessionId: id,
			sessionFile: null,
			cwd: `/work/${id}`,
			title: null,
			pid: process.pid,
			mode: "tui",
			host: "test-host",
			tmux: null,
			model: { provider: "anthropic", id: "claude-x" },
			thinkingLevel: "high",
			state: "idle",
			contextUsage: { tokens: 10, window: 100, percent: 10 },
			...overrides,
		},
	};
}

function extensionSnapshot(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		type: "snapshot",
		sessionId: id,
		reason: "hello",
		entries: [
			{ type: "message", id: "sys", parentId: null, timestamp: "2025-01-01T00:00:00.000Z", message: { role: "system", content: "prompt" } },
			messageEntry("u1", "sys", "user", "Fix the bug"),
			messageEntry("a1", "u1", "assistant", "Sure thing"),
		],
		leafId: "a1",
		state: "idle",
		model: { provider: "anthropic", id: "claude-x" },
		thinkingLevel: "high",
		contextUsage: { tokens: 10, window: 100, percent: 10 },
		title: null,
		sessionFile: null,
		...overrides,
	};
}

interface ExtensionWithCommands extends ExtensionClient {
	commands: Record<string, unknown>[];
}

/**
 * Fake extension session with an automatic command responder.
 * `handler` returns a CommandResult to override the default `{ok:true}` reply,
 * or `null` to deliberately not answer (timeout tests).
 */
async function openExtension(
	fix: DaemonFix,
	options: {
		models?: Array<{ provider: string; id: string }>;
		handler?: (command: Record<string, unknown>) => Promise<Record<string, unknown> | null | undefined> | Record<string, unknown> | null | undefined;
	} = {},
): Promise<ExtensionWithCommands> {
	const commands: Record<string, unknown>[] = [];
	const client = await connectExtensionClient(fix.env.socketPath, {
		onFrame: (frame) => {
			if (frame.type === "result") return;
			if (typeof frame.id !== "string" || typeof frame.type !== "string") return;
			commands.push(frame);
			const respond = (result: Record<string, unknown> | null | undefined) => {
				if (result === null) return; // deliberately silent
				const payload: Record<string, unknown> =
					result ??
					(frame.type === "get_models"
						? { ok: true, data: { models: options.models ?? [] } }
						: frame.type === "ping"
							? { ok: true, data: { pong: true } }
							: frame.type === "prompt"
								? { ok: true, data: { disposition: "dispatched_unconfirmed" } }
								: { ok: true });
				client.socket.write(`${JSON.stringify({ type: "result", id: frame.id, command: frame.type, ...payload })}\n`);
			};
			try {
				const outcome = options.handler?.(frame);
				if (outcome && typeof (outcome as Promise<unknown>).then === "function") {
					void (outcome as Promise<Record<string, unknown> | null | undefined>).then(respond, () => respond({ ok: false, error: "internal_error" }));
				} else {
					respond(outcome as Record<string, unknown> | null | undefined);
				}
			} catch {
				respond({ ok: false, error: "internal_error" });
			}
		},
	});
	return Object.assign(client, { commands });
}

// ---------------------------------------------------------------------------
// Health, auth, host/origin
// ---------------------------------------------------------------------------

test("health, auth flow, bearer tokens, cookie flags, host/origin checks", async () => {
	const fix = await startFix();
	try {
		// health: no auth
		const health = await httpJson(`${fix.url}/api/health`);
		assert.equal(health.status, 200);
		assert.equal(health.json.ok, true);
		assert.equal(health.json.name, "pi-web");
		assert.equal(health.json.version, "0.1.0");
		assert.equal(health.json.pid, process.pid);
		assert.equal(health.json.port, fix.daemon.port);
		assert.equal(typeof health.json.uptimeSec, "number");
		assert.ok(fix.daemon.port > 0);

		// auth status without/with cookie
		const status0 = await httpJson(`${fix.url}/api/auth/status`);
		assert.deepEqual(status0.json, { authenticated: false, passwordRequired: true });
		const status1 = await httpJson(`${fix.url}/api/auth/status`, { cookie: fix.cookie });
		assert.deepEqual(status1.json, { authenticated: true, passwordRequired: true });

		// protected endpoints reject unauthenticated requests
		for (const [method, path] of [
			["GET", "/api/sessions"],
			["GET", "/api/plugins"],
			["GET", "/api/sessions/abc"],
			["GET", "/api/keybindings"],
			["POST", "/api/sessions/abc/command"],
		] as const) {
			const res = await httpJson(`${fix.url}${path}`, { method, ...(method === "POST" ? { body: {} } : {}) });
			assert.equal(res.status, 401, `${method} ${path}`);
			assert.deepEqual(res.json, { ok: false, error: "unauthorized" });
		}

		// login: wrong password
		const wrong = await httpJson(`${fix.url}/api/auth`, { method: "POST", body: { password: "nope" } });
		assert.equal(wrong.status, 401);
		assert.deepEqual(wrong.json, { ok: false, error: "invalid_password" });
		const missing = await httpJson(`${fix.url}/api/auth`, { method: "POST", body: { password: 5 } });
		assert.equal(missing.status, 400);
		assert.equal(missing.json.error, "invalid_request");
		const badJson = await httpJson(`${fix.url}/api/auth`, { method: "POST", body: "{oops", headers: { "Content-Type": "application/json" } });
		assert.equal(badJson.status, 400);
		assert.equal(badJson.json.error, "invalid_json");

		// login: success sets HttpOnly SameSite=Lax cookie
		const login = await httpJson(`${fix.url}/api/auth`, { method: "POST", body: { password: PASSWORD } });
		assert.equal(login.status, 200);
		assert.deepEqual(login.json, { ok: true });
		const setCookie = String(login.headers["set-cookie"]);
		assert.match(setCookie, /^pi_web=v1\.\d+\.[0-9a-f]+\.[0-9a-f]+;/);
		assert.match(setCookie, /HttpOnly/);
		assert.match(setCookie, /SameSite=Lax/);
		assert.match(setCookie, /Path=\//);
		assert.match(setCookie, /Max-Age=2592000/);
		const cookie = extractCookie(login.headers["set-cookie"]);
		const token = cookie.slice("pi_web=".length);

		// cookie works
		const sessionsCookie = await httpJson(`${fix.url}/api/sessions`, { cookie });
		assert.equal(sessionsCookie.status, 200);
		assert.deepEqual(sessionsCookie.json, { sessions: [] });

		// Bearer: password and cookie token both work
		assert.equal((await httpJson(`${fix.url}/api/sessions`, { bearer: PASSWORD })).status, 200);
		assert.equal((await httpJson(`${fix.url}/api/sessions`, { bearer: token })).status, 200);
		assert.equal((await httpJson(`${fix.url}/api/sessions`, { bearer: "wrong" })).status, 401);

		// logout clears the cookie (no auth required)
		const logout = await httpJson(`${fix.url}/api/logout`, { method: "POST" });
		assert.equal(logout.status, 200);
		assert.match(String(logout.headers["set-cookie"]), /^pi_web=;.*Max-Age=0/);

		// Host / Origin checks (raw requests to control headers)
		const badHost = await rawRequest(`${fix.url}/api/health`, { headers: { Host: "evil.example:7799" } });
		assert.equal(badHost.status, 400);
		assert.equal(badHost.json.error, "bad_host");
		const badOrigin = await rawRequest(`${fix.url}/api/sessions/abc/command`, {
			method: "POST",
			headers: { Cookie: cookie, Origin: "http://evil.example", "Content-Type": "application/json" },
			body: "{}",
		});
		// origin is checked before auth/routing → 403 bad_origin
		assert.equal(badOrigin.status, 403);
		assert.equal(badOrigin.json.error, "bad_origin");
		const okOrigin = await rawRequest(`${fix.url}/api/sessions`, {
			headers: { Cookie: cookie, Origin: fix.url },
		});
		assert.equal(okOrigin.status, 200);
		const okLocalhostOrigin = await rawRequest(`${fix.url}/api/sessions`, {
			headers: { Cookie: cookie, Origin: `http://localhost:${fix.daemon.port}` },
		});
		assert.equal(okLocalhostOrigin.status, 200);

		// unknown API routes and wrong methods
		const notFound = await fix.api("/api/unknown");
		assert.equal(notFound.status, 404);
		assert.deepEqual(notFound.json, { ok: false, error: "not_found" });
		const wrongMethod = await fix.api("/api/sessions", { method: "POST", body: {} });
		assert.equal(wrongMethod.status, 405);
		// the deleted daemon-side session routes are gone: unknown method on a session id
		const newRoute = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: "" } });
		assert.equal(newRoute.status, 405);
		const resumeRoute = await fix.api("/api/sessions/abc/resume", { method: "POST", body: {} });
		assert.equal(resumeRoute.status, 404);
		const stopRoute = await fix.api("/api/sessions/abc/stop", { method: "POST", body: {} });
		assert.equal(stopRoute.status, 404);
		const prewarmRoute = await fix.api("/api/sessions/abc/prewarm", { method: "POST", body: {} });
		assert.equal(prewarmRoute.status, 404);
	} finally {
		await fix.cleanup();
	}
});

test("failed logins are rate limited per IP (after 10 failures → 429)", async () => {
	const fix = await startFix();
	try {
		for (let i = 0; i < 10; i += 1) {
			const res = await httpJson(`${fix.url}/api/auth`, { method: "POST", body: { password: `wrong-${i}` } });
			assert.equal(res.status, 401);
		}
		const limited = await httpJson(`${fix.url}/api/auth`, { method: "POST", body: { password: PASSWORD } });
		assert.equal(limited.status, 429);
		assert.deepEqual(limited.json, { ok: false, error: "rate_limited" });
	} finally {
		await fix.cleanup();
	}
});

test("password generation on first start: printed once in banner, only hash stored", async () => {
	const env = makeTestEnv({ withWeb: false });
	const daemon = await startDaemon({
		env: env.env,
		dataDir: env.dataDir,
		socketPath: env.socketPath,
		port: 0,
		webDir: env.webDir,
		password: null,
		silent: true,
	});
	try {
		const password = daemon.generatedPassword;
		assert.ok(password && password.length >= 16);
		assert.equal(daemon.passwordSource, "generated");
		const serverJson = JSON.parse(await import("node:fs").then((m) => m.readFileSync(join(env.dataDir, "server.json"), "utf8")));
		assert.match(serverJson.passwordHash, /^scrypt\$/);
		assert.ok(!JSON.stringify(serverJson).includes(password));
		const login = await httpJson(`${daemon.url}/api/auth`, { method: "POST", body: { password } });
		assert.equal(login.status, 200);
	} finally {
		await daemon.close();
		env.cleanup();
	}
});

// ---------------------------------------------------------------------------
// Sessions API + SSE + live extension commands
// ---------------------------------------------------------------------------

test("sessions list/detail, live extension SSE stream, commands and handoff", async () => {
	const fix = await startFix({ commandTimeouts: { defaultMs: 250, compactMs: 600, modelsMs: 200 } });
	try {
		// a session file on disk is NOT listed: the registry serves live sessions only
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-only",
			cwd: "/work/hist",
			createdAt: "2025-01-01T00:00:00.000Z",
			entries: [messageEntry("h1", null, "user", "history only", "2025-01-01T00:00:05.000Z")],
		});
		let list = await fix.api("/api/sessions");
		assert.equal(list.status, 200);
		assert.deepEqual(list.json, { sessions: [] });

		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }, { provider: "openai", id: "gpt-4o" }] });
		ext.send(extensionHello("live-1", { title: "Live session" }));
		ext.send(extensionSnapshot("live-1", { title: "Live session" }));

		await ext.waitForFrame((f) => f.type === "get_models");
		list = await fix.api("/api/sessions");
		const summaries = list.json.sessions as any[];
		assert.deepEqual(summaries.map((s) => s.id), ["live-1"]);
		const liveSummary = summaries[0];
		assert.equal(liveSummary.source, "live");
		assert.equal(liveSummary.owner, "cli");
		assert.equal(liveSummary.live, true);
		assert.equal(liveSummary.state, "idle");
		assert.equal(liveSummary.title, "Live session");
		assert.equal(liveSummary.project, "live-1");
		assert.equal(liveSummary.messageCount, 2);
		assert.equal(liveSummary.pid, process.pid);
		assert.deepEqual(liveSummary.model, { provider: "anthropic", id: "claude-x" });
		assert.equal(liveSummary.thinkingLevel, "high");
		assert.deepEqual(liveSummary.contextUsage, { tokens: 10, window: 100, percent: 10 });

		// session detail
		const detail = await fix.api("/api/sessions/live-1");
		assert.equal(detail.status, 200);
		assert.equal(detail.json.session.id, "live-1");
		const snapshot = detail.json.snapshot;
		assert.equal(snapshot.id, "live-1");
		assert.equal(snapshot.source, "live");
		assert.equal(snapshot.owner, "cli");
		assert.equal(snapshot.live, true);
		assert.equal(snapshot.seq, 1);
		assert.equal(snapshot.entries.length, 3);
		assert.equal(snapshot.streaming, null);
		assert.deepEqual(snapshot.models, [{ provider: "anthropic", id: "claude-x" }, { provider: "openai", id: "gpt-4o" }]);

		// models shorthand
		const modelsRes = await fix.api("/api/sessions/live-1/models");
		assert.deepEqual(modelsRes.json, { models: [{ provider: "anthropic", id: "claude-x" }, { provider: "openai", id: "gpt-4o" }] });

		// unknown and non-live sessions are 404 on every session route
		for (const path of [
			"/api/sessions/does-not-exist",
			"/api/sessions/hist-only",
			"/api/sessions/hist-only/entries",
			"/api/sessions/hist-only/models",
			"/api/sessions/hist-only/commands",
		]) {
			const missing = await fix.api(path);
			assert.equal(missing.status, 404, path);
			assert.deepEqual(missing.json, { ok: false, error: "not_found" }, path);
		}

		// --- SSE stream ---
		const sse = await SseClient.open(`${fix.url}/api/sessions/live-1/stream`, { headers: { Cookie: fix.cookie } });
		try {
			assert.equal(sse.status, 200);
			assert.match(String(sse.headers["content-type"]), /text\/event-stream/);
			const first = await sse.waitFor(() => sse.events.length >= 1);
			assert.equal(first.event, "snapshot");
			const snapEvent = first.json;
			assert.equal(snapEvent.id, "live-1");
			assert.equal(snapEvent.seq, 1);
			assert.equal(snapEvent.entries.length, 3);
			// session summary follows the snapshot
			const sessionEvent = await sse.waitForEvent("session");
			assert.equal(sessionEvent.json.id, "live-1");
			assert.equal(sessionEvent.json.source, "live");

			// live events: named `event` SSE frames with id: <seq> and {seq, event}
			ext.send({ type: "message_delta", sessionId: "live-1", messageTs: 42, contentIndex: 0, kind: "text", delta: "Hel" });
			ext.send({ type: "message_delta", sessionId: "live-1", messageTs: 42, contentIndex: 0, kind: "text", delta: "lo" });
			const delta = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "message_delta");
			assert.equal(delta.id, "2");
			assert.equal(delta.json.seq, 2);
			assert.equal(delta.json.event.sessionId, "live-1");
			assert.equal(delta.json.event.delta, "Hel");
			const delta2 = await sse.waitFor((e) => e.event === "event" && e.json?.seq === 3);
			assert.equal(delta2.id, "3");

			// snapshot reflects streaming draft
			const midSnap = (await fix.api("/api/sessions/live-1")).json.snapshot;
			assert.equal(midSnap.seq, 3);
			assert.deepEqual(midSnap.streaming, { messageTs: 42, text: "Hello", thinking: "" });

			// message_end + tool events + state
			ext.send({ type: "message_end", sessionId: "live-1", message: { role: "assistant", content: [{ type: "text", text: "Hello" }], timestamp: 42 } });
			ext.send({ type: "tool_start", sessionId: "live-1", toolCallId: "c1", toolName: "bash", args: { command: "ls" } });
			ext.send({ type: "tool_end", sessionId: "live-1", toolCallId: "c1", toolName: "bash", isError: true, durationMs: 9 });
			ext.send({
				type: "state",
				sessionId: "live-1",
				state: "busy",
				model: { provider: "openai", id: "gpt-4o" },
				thinkingLevel: "low",
				contextUsage: { tokens: 20, window: 100, percent: 20 },
				title: "Live session",
				sessionFile: "/tmp/live-1.jsonl",
			});
			const stateEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "state");
			assert.equal(stateEv.json.event.state, "busy");
			assert.equal(stateEv.json.event.model.id, "gpt-4o");
			assert.equal(typeof stateEv.json.seq, "number");
			assert.ok(stateEv.json.seq > 3);
			const sessionEv2 = await sse.waitForEvent("session", (e) => e.json.state === "busy");
			assert.equal(sessionEv2.json.title, "Live session");

			// commands: prompt round-trip
			const promptRes = await fix.api("/api/sessions/live-1/command", { method: "POST", body: { command: "prompt", text: "do it", deliverAs: "followUp" } });
			assert.deepEqual(promptRes.json, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
			const promptCmd = ext.commands.find((c) => c.type === "prompt") as any;
			assert.equal(promptCmd.text, "do it");
			assert.equal(promptCmd.deliverAs, "followUp");
			assert.equal(promptCmd.sessionId, "live-1");

			// commands on a non-live / unknown session → 404 not_found; bad command → 400
			const notLive = await fix.api("/api/sessions/hist-only/command", { method: "POST", body: { command: "abort" } });
			assert.equal(notLive.status, 404);
			assert.deepEqual(notLive.json, { ok: false, error: "not_found" });
			const unknownSessionCmd = await fix.api("/api/sessions/nope/command", { method: "POST", body: { command: "ping" } });
			assert.equal(unknownSessionCmd.status, 404);
			const badCommand = await fix.api("/api/sessions/live-1/command", { method: "POST", body: { command: "" } });
			assert.equal(badCommand.status, 400);

			// heartbeat pings arrive (heartbeatMs=120 in test)
			const ping = await sse.waitForEvent("ping", () => true, 2000);
			assert.deepEqual(ping.json, {});
		} finally {
			sse.close();
		}

		// error propagation: extension replies session_mismatch; timeout when no reply
		ext.close();
		await waitFor(() => ext.closed);
		// reconnect with a handler that returns errors / silence
		const ext2 = await openExtension(fix, {
			handler: (cmd) => {
				if (cmd.type === "set_model") return { ok: false, error: "not_found" };
				if (cmd.type === "abort") return null; // silent → timeout
				return undefined;
			},
		});
		ext2.send(extensionHello("live-1", { title: "Live session" }));
		ext2.send(extensionSnapshot("live-1", { title: "Live session" }));
		await ext2.waitForFrame((f) => f.type === "get_models");
		const errResult = await fix.api("/api/sessions/live-1/command", { method: "POST", body: { command: "set_model", provider: "x", modelId: "y" } });
		assert.deepEqual(errResult.json, { ok: false, error: "not_found" });
		const startedTimeout = Date.now();
		const timeoutResult = await fix.api("/api/sessions/live-1/command", { method: "POST", body: { command: "abort" } });
		assert.deepEqual(timeoutResult.json, { ok: false, error: "timeout" });
		assert.ok(Date.now() - startedTimeout >= 200);

		// handoff: the new session replaces the old one → old subscribers get `handoff`, stream closes
		const oldSse = await SseClient.open(`${fix.url}/api/sessions/live-1/stream`, { headers: { Cookie: fix.cookie } });
		const oldSnap = await oldSse.waitForEvent("snapshot");
		assert.equal(oldSnap.json.id, "live-1");
		const ext3 = await openExtension(fix);
		ext3.send({ ...extensionHello("live-2"), handoff: { previousSessionId: "live-1", reason: "new" } });
		ext3.send(extensionSnapshot("live-2"));
		const handoffEv = await oldSse.waitForEvent("handoff");
		assert.deepEqual(handoffEv.json, { previousSessionId: "live-1", sessionId: "live-2", reason: "new" });
		await waitFor(() => oldSse.ended, 2000);
		oldSse.close();
		// only the new session is listed; the old one is unknown
		const afterHandoff = await fix.api("/api/sessions");
		assert.deepEqual(afterHandoff.json.sessions.map((s: any) => s.id), ["live-2"]);
		const oldGone = await fix.api("/api/sessions/live-1");
		assert.equal(oldGone.status, 404);
		// extension disconnect → the session leaves the registry
		ext2.close();
		ext3.close();
		await waitFor(() => ext3.closed);
		const finalList = await fix.api("/api/sessions");
		assert.deepEqual(finalList.json.sessions, []);
		const goneDetail = await fix.api("/api/sessions/live-2");
		assert.equal(goneDetail.status, 404);
	} finally {
		await fix.cleanup();
	}
});

test("SSE and session routes 404 for unknown or non-live sessions before SSE headers", async () => {
	const fix = await startFix();
	try {
		const notFound = await rawRequest(`${fix.url}/api/sessions/nope/stream`, { headers: { Cookie: fix.cookie } });
		assert.equal(notFound.status, 404);
		assert.deepEqual(notFound.json, { ok: false, error: "not_found" });

		// a session file on disk is not streamable or listed any more (live only)
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-stream",
			cwd: "/work/hist",
			entries: [
				messageEntry("a1", null, "user", "one"),
				messageEntry("a2", "a1", "assistant", "two"),
				messageEntry("b1", "a2", "user", "active branch"),
			],
		});
		for (const path of ["/api/sessions/hist-stream/stream", "/api/sessions/hist-stream", "/api/sessions/hist-stream/entries"]) {
			const res = await rawRequest(`${fix.url}${path}`, { headers: { Cookie: fix.cookie } });
			assert.equal(res.status, 404, path);
			assert.deepEqual(res.json, { ok: false, error: "not_found" }, path);
		}
	} finally {
		await fix.cleanup();
	}
});
// ---------------------------------------------------------------------------
// Static frontend
// ---------------------------------------------------------------------------

test("static frontend: index, hashed assets, SPA fallback, traversal blocked, missing dist 503", async () => {
	const fix = await startFix();
	try {
		const index = await rawRequest(`${fix.url}/`);
		assert.equal(index.status, 200);
		assert.match(String(index.headers["content-type"]), /text\/html/);
		assert.equal(index.headers["cache-control"], "no-cache");
		assert.ok(index.body.includes("pi-web test"));

		const asset = await rawRequest(`${fix.url}/assets/app-abc123.js`);
		assert.equal(asset.status, 200);
		assert.match(String(asset.headers["content-type"]), /javascript/);
		assert.match(String(asset.headers["cache-control"]), /immutable/);
		assert.ok(asset.body.includes("console.log"));

		const spa = await rawRequest(`${fix.url}/sessions/some-id?tab=chat`);
		assert.equal(spa.status, 200);
		assert.ok(spa.body.includes("pi-web test"));
		assert.equal(spa.headers["cache-control"], "no-cache");

		const head = await rawRequest(`${fix.url}/assets/app-abc123.js`, { method: "HEAD" });
		assert.equal(head.status, 200);
		assert.equal(head.body, "");

		// traversal outside webDir is rejected
		writeFileSync(join(fix.env.root, "secret.txt"), "top secret");
		const traversal = await rawRequest(`${fix.url}/..%2fsecret.txt`);
		assert.equal(traversal.status, 403);
		assert.ok(!traversal.body.includes("top secret"));

		const postStatic = await rawRequest(`${fix.url}/index.html`, { method: "POST" });
		assert.equal(postStatic.status, 405);
	} finally {
		await fix.cleanup();
	}

	// missing web dist → friendly 503
	const nowebDir = makeTempDir("pi-web-noweb-");
	const fix2 = await startFix({ webDir: join(nowebDir, "dist") });
	try {
		const res = await rawRequest(`${fix2.url}/`);
		assert.equal(res.status, 503);
		assert.match(String(res.headers["content-type"]), /text\/html/);
		assert.ok(res.body.includes("frontend is not built"));
		assert.ok(res.body.includes("npm run build"));
		// API still works
		assert.equal((await httpJson(`${fix2.url}/api/health`)).status, 200);
	} finally {
		await fix2.cleanup();
		removeDir(nowebDir);
	}
});

// ---------------------------------------------------------------------------
// Plugins over HTTP
// ---------------------------------------------------------------------------

const GOOD_PLUGIN_SERVER = `
let activeStreams = 0;
let disposed = 0;
let closedCallbacks = 0;

export async function activate(ctx) {
	ctx.rpc.register("echo", (params, req) => ({
		params,
		method: req.method,
		path: req.path,
		query: req.query,
	}));
	ctx.rpc.register("fail", () => {
		throw new Error("boom");
	});
	ctx.rpc.register("stats", () => ({ activeStreams, disposed, closedCallbacks }));
	ctx.events.stream("ticks", (client, req) => {
		activeStreams += 1;
		client.send("hello", { query: client.query, reqQuery: req.query });
		let n = 0;
		const timer = setInterval(() => {
			n += 1;
			client.send("tick", { n });
		}, 25);
		client.onClose(() => {
			closedCallbacks += 1;
		});
		return () => {
			activeStreams -= 1;
			disposed += 1;
			clearInterval(timer);
		};
	});
	ctx.events.stream("broken", async () => {
		throw new Error("stream exploded");
	});
	ctx.log.info("good plugin activated");
}
`;

const GOOD_WEB_JS = `export async function activate() { return undefined; }\n`;
const GOOD_DATA_JSON = `{"hello":"plugin"}\n`;

function writePluginDir(dir: string, files: Record<string, string>): void {
	mkdirSync(dir, { recursive: true });
	for (const [name, content] of Object.entries(files)) {
		const full = join(dir, name);
		mkdirSync(dirname(full), { recursive: true });
		writeFileSync(full, content);
	}
}

function writeTestPlugins(env: TestEnv): void {
	const root = join(env.dataDir, "plugins");
	writePluginDir(join(root, "good"), {
		"plugin.json": JSON.stringify({
			name: "good.plugin",
			version: "0.1.0",
			title: "Good Plugin",
			description: "HTTP fixture",
			icon: "star",
			piWeb: { api: "^1", server: "server.js", web: "web.js" },
		}),
		"server.js": GOOD_PLUGIN_SERVER,
		"web.js": GOOD_WEB_JS,
		"data.json": GOOD_DATA_JSON,
	});
	writePluginDir(join(root, "bad"), {
		"plugin.json": JSON.stringify({ name: "bad.plugin", version: "0.0.1", title: "Bad Plugin", piWeb: { api: "1", server: "server.js" } }),
		"server.js": `export function activate() { throw new Error("activation exploded"); }\n`,
	});
	writePluginDir(join(root, "off"), {
		"plugin.json": JSON.stringify({
			name: "off.plugin",
			version: "0.1.0",
			title: "Off Plugin",
			default: "off",
			piWeb: { api: "1", server: "server.js" },
		}),
		"server.js": `export function activate() { throw new Error("must not load"); }\n`,
	});
	writePluginDir(join(root, "future"), {
		"plugin.json": JSON.stringify({ name: "future.plugin", version: "2.0.0", title: "Future Plugin", piWeb: { api: "2" } }),
	});
}

test("plugins HTTP API: list shape, auth, web assets, path safety, RPC statuses", async () => {
	const fix = await startFix({ prepare: writeTestPlugins });
	try {
		// auth required for plugin routes
		for (const [method, path] of [
			["GET", "/api/plugins"],
			["GET", "/api/plugins/good.plugin/web/web.js"],
			["GET", "/api/plugins/good.plugin/events/ticks"],
			["POST", "/api/plugins/good.plugin/rpc/echo"],
		] as const) {
			const res = await httpJson(`${fix.url}${path}`, { method, ...(method === "POST" ? { body: {} } : {}) });
			assert.equal(res.status, 401, `${method} ${path}`);
			assert.deepEqual(res.json, { ok: false, error: "unauthorized" });
		}

		const list = await fix.api("/api/plugins");
		assert.equal(list.status, 200);
		const plugins: any[] = list.json.plugins;
		assert.equal(plugins.length, 4);
		const good = plugins.find((p) => p.name === "good.plugin");
		assert.deepEqual(good, {
			name: "good.plugin",
			version: "0.1.0",
			title: "Good Plugin",
			description: "HTTP fixture",
			icon: "star",
			enabled: true,
			loaded: true,
			error: null,
			hasServer: true,
			hasWeb: true,
			web: "/api/plugins/good.plugin/web/web.js",
		});
		const bad = plugins.find((p) => p.name === "bad.plugin");
		assert.equal(bad.enabled, true);
		assert.equal(bad.loaded, false);
		assert.match(bad.error, /activation exploded/);
		assert.equal(bad.hasServer, true);
		assert.equal(bad.hasWeb, false);
		assert.equal(bad.web, undefined);
		const off = plugins.find((p) => p.name === "off.plugin");
		assert.deepEqual(off, {
			name: "off.plugin",
			version: "0.1.0",
			title: "Off Plugin",
			enabled: false,
			loaded: false,
			error: null,
			hasServer: true,
			hasWeb: false,
		});
		const future = plugins.find((p) => p.name === "future.plugin");
		assert.equal(future.enabled, false);
		assert.equal(future.loaded, false);
		assert.match(future.error, /incompatible piWeb\.api/);

		// web facet: files served from the plugin directory with no-cache
		const webJs = await fix.api("/api/plugins/good.plugin/web/web.js");
		assert.equal(webJs.status, 200);
		assert.match(String(webJs.headers["content-type"]), /text\/javascript/);
		assert.equal(webJs.headers["cache-control"], "no-cache");
		assert.equal(webJs.body, GOOD_WEB_JS);
		const data = await fix.api("/api/plugins/good.plugin/web/data.json");
		assert.equal(data.status, 200);
		assert.match(String(data.headers["content-type"]), /application\/json/);
		assert.deepEqual(data.json, { hello: "plugin" });
		const head = await rawRequest(`${fix.url}/api/plugins/good.plugin/web/web.js`, { method: "HEAD", headers: { Cookie: fix.cookie } });
		assert.equal(head.status, 200);
		assert.equal(head.body, "");
		assert.equal(Number(head.headers["content-length"]), Buffer.byteLength(GOOD_WEB_JS));

		// manifests, server facet files, traversal and unknowns are not exposed
		for (const path of [
			"/api/plugins/good.plugin/web/plugin.json",
			"/api/plugins/good.plugin/web/server.js",
			"/api/plugins/good.plugin/web/..%2fplugin.json",
			"/api/plugins/good.plugin/web/..%2f..%2fsecret.txt",
		] as const) {
			const res = await rawRequest(`${fix.url}${path}`, { headers: { Cookie: fix.cookie } });
			assert.equal(res.status, 403, path);
			assert.deepEqual(res.json, { ok: false, error: "forbidden" });
			assert.ok(!res.body.includes("good.plugin") && !res.body.includes("activeStreams"));
		}
		const missingAsset = await fix.api("/api/plugins/good.plugin/web/nope.js");
		assert.equal(missingAsset.status, 404);
		assert.deepEqual(missingAsset.json, { ok: false, error: "not_found" });
		const missingPluginWeb = await fix.api("/api/plugins/nope/web/web.js");
		assert.equal(missingPluginWeb.status, 404);
		const offWeb = await fix.api("/api/plugins/off.plugin/web/web.js");
		assert.equal(offWeb.status, 404);
		const postWeb = await rawRequest(`${fix.url}/api/plugins/good.plugin/web/web.js`, { method: "POST", headers: { Cookie: fix.cookie } });
		assert.equal(postWeb.status, 405);

		// RPC
		const echo = await fix.api("/api/plugins/good.plugin/rpc/echo?foo=bar", { method: "POST", body: { x: 1 } });
		assert.equal(echo.status, 200);
		assert.deepEqual(echo.json, {
			ok: true,
			data: { params: { x: 1 }, method: "POST", path: "/api/plugins/good.plugin/rpc/echo", query: { foo: "bar" } },
		});
		const emptyBody = await fix.api("/api/plugins/good.plugin/rpc/echo", { method: "POST", body: "" });
		assert.equal(emptyBody.status, 200);
		assert.deepEqual(emptyBody.json.data.params, {});
		const invalidJson = await rawRequest(`${fix.url}/api/plugins/good.plugin/rpc/echo`, {
			method: "POST",
			headers: { Cookie: fix.cookie, "Content-Type": "application/json" },
			body: "{oops",
		});
		assert.equal(invalidJson.status, 400);
		assert.deepEqual(invalidJson.json, { ok: false, error: "invalid_json" });
		const failed = await fix.api("/api/plugins/good.plugin/rpc/fail", { method: "POST", body: {} });
		assert.equal(failed.status, 500);
		assert.deepEqual(failed.json, { ok: false, error: "plugin_error", message: "boom" });
		const unknownMethod = await fix.api("/api/plugins/good.plugin/rpc/nope", { method: "POST", body: {} });
		assert.equal(unknownMethod.status, 404);
		assert.deepEqual(unknownMethod.json, { ok: false, error: "not_found" });
		const unknownPlugin = await fix.api("/api/plugins/nope/rpc/echo", { method: "POST", body: {} });
		assert.equal(unknownPlugin.status, 404);
		const badPluginRpc = await fix.api("/api/plugins/bad.plugin/rpc/echo", { method: "POST", body: {} });
		assert.equal(badPluginRpc.status, 404);
		const offPluginRpc = await fix.api("/api/plugins/off.plugin/rpc/echo", { method: "POST", body: {} });
		assert.equal(offPluginRpc.status, 404);
		const methodNotAllowed = await fix.api("/api/plugins/good.plugin/rpc/echo", { method: "GET" });
		assert.equal(methodNotAllowed.status, 405);
	} finally {
		await fix.cleanup();
	}
});

test("plugins HTTP: one extension shipping two web plugins (pi-web + pi-web/<sub>)", async () => {
	const fix = await startFix({
		prepare: (env) => {
			const base = join(env.agentDir, "extensions", "pi-panel", "pi-web");
			writePluginDir(base, {
				"plugin.json": JSON.stringify({
					name: "pi-panel.sidebar",
					version: "0.2.0",
					title: "Agents",
					piWeb: { api: "^1", server: "server.ts", web: "web.js" },
				}),
				"server.ts": `export function activate(ctx) { ctx.rpc.register("ping", () => "sidebar"); }\n`,
				"server.test.ts": `export const secret = "sidebar-test-source";\n`,
				"tree.ts": `export const tree = 1;\n`,
				"web.js": GOOD_WEB_JS,
			});
			writePluginDir(join(base, "kanban"), {
				"plugin.json": JSON.stringify({
					name: "pi-panel.kanban",
					version: "0.1.0",
					title: "Kanban",
					piWeb: { api: "^1", server: "server.ts", web: "web.js" },
				}),
				"server.ts": `export function activate(ctx) { ctx.rpc.register("ping", () => "kanban"); }\n`,
				"web.js": GOOD_WEB_JS,
				"assets/board.json": `{"columns":[]}\n`,
			});
		},
	});
	try {
		const list = await fix.api("/api/plugins");
		assert.equal(list.status, 200);
		const byName = new Map<string, any>((list.json.plugins as any[]).map((p) => [p.name, p]));
		assert.deepEqual([...byName.keys()], ["pi-panel.sidebar", "pi-panel.kanban"]);
		assert.equal(byName.get("pi-panel.sidebar")?.web, "/api/plugins/pi-panel.sidebar/web/web.js");
		assert.equal(byName.get("pi-panel.kanban")?.web, "/api/plugins/pi-panel.kanban/web/web.js");
		assert.equal(byName.get("pi-panel.kanban")?.loaded, true);

		// RPC is namespaced per plugin id, so both server facets are reachable.
		const sidebarPing = await fix.api("/api/plugins/pi-panel.sidebar/rpc/ping", { method: "POST", body: {} });
		assert.equal(sidebarPing.status, 200);
		assert.deepEqual(sidebarPing.json, { ok: true, data: "sidebar" });
		const kanbanPing = await fix.api("/api/plugins/pi-panel.kanban/rpc/ping", { method: "POST", body: {} });
		assert.equal(kanbanPing.status, 200);
		assert.deepEqual(kanbanPing.json, { ok: true, data: "kanban" });

		// Both web entries are served from their own directories.
		for (const path of ["/api/plugins/pi-panel.sidebar/web/web.js", "/api/plugins/pi-panel.kanban/web/web.js"]) {
			const res = await rawRequest(`${fix.url}${path}`, { headers: { Cookie: fix.cookie } });
			assert.equal(res.status, 200, path);
			assert.equal(res.body, GOOD_WEB_JS, path);
		}
		const board = await fix.api("/api/plugins/pi-panel.kanban/web/assets/board.json");
		assert.equal(board.status, 200);
		assert.deepEqual(board.json, { columns: [] });

		// Sources/tests and the sub-plugin's tree are never served: the parent
		// plugin cannot reach `kanban/*`, and no plugin exposes `.ts` sources.
		for (const path of [
			"/api/plugins/pi-panel.sidebar/web/kanban/web.js",
			"/api/plugins/pi-panel.sidebar/web/kanban/server.ts",
			"/api/plugins/pi-panel.sidebar/web/kanban/plugin.json",
			"/api/plugins/pi-panel.sidebar/web/server.ts",
			"/api/plugins/pi-panel.sidebar/web/server.test.ts",
			"/api/plugins/pi-panel.sidebar/web/tree.ts",
			"/api/plugins/pi-panel.kanban/web/server.ts",
			"/api/plugins/pi-panel.kanban/web/..%2fweb.js",
		] as const) {
			const res = await rawRequest(`${fix.url}${path}`, { headers: { Cookie: fix.cookie } });
			assert.equal(res.status, 403, path);
			assert.deepEqual(res.json, { ok: false, error: "forbidden" });
			assert.ok(!res.body.includes("secret") && !res.body.includes("export const tree"), path);
		}
	} finally {
		await fix.cleanup();
	}
});

test("plugins HTTP: SSE named events + ping, cleanup on close, handler errors isolated, stop disposes", async () => {
	const fix = await startFix({ prepare: writeTestPlugins });
	try {
		// unknown stream → 404 JSON before SSE headers
		const missingStream = await rawRequest(`${fix.url}/api/plugins/good.plugin/events/nope`, { headers: { Cookie: fix.cookie } });
		assert.equal(missingStream.status, 404);
		assert.deepEqual(missingStream.json, { ok: false, error: "not_found" });
		const missingPluginStream = await rawRequest(`${fix.url}/api/plugins/nope/events/ticks`, { headers: { Cookie: fix.cookie } });
		assert.equal(missingPluginStream.status, 404);

		const sse = await SseClient.open(`${fix.url}/api/plugins/good.plugin/events/ticks?alpha=1&beta=two`, {
			headers: { Cookie: fix.cookie },
		});
		try {
			assert.equal(sse.status, 200);
			assert.match(String(sse.headers["content-type"]), /text\/event-stream/);
			const hello = await sse.waitForEvent("hello");
			assert.deepEqual(hello.json, {
				query: { alpha: "1", beta: "two" },
				reqQuery: { alpha: "1", beta: "two" },
			});
			const tick = await sse.waitForEvent("tick");
			assert.equal(typeof tick.json.n, "number");
			await sse.waitForEvent("ping", () => true, 2000);

			const stats1 = await fix.api("/api/plugins/good.plugin/rpc/stats", { method: "POST", body: {} });
			assert.equal(stats1.json.data.activeStreams, 1);
		} finally {
			sse.close();
		}
		await waitForAsync(async () => {
			const res = await fix.api("/api/plugins/good.plugin/rpc/stats", { method: "POST", body: {} });
			return res.json.data.activeStreams === 0 && res.json.data.disposed === 1 && res.json.data.closedCallbacks === 1;
		}, 3000);

		// async handler rejection does not crash the daemon; client sees an error event / close
		const broken = await SseClient.open(`${fix.url}/api/plugins/good.plugin/events/broken`, { headers: { Cookie: fix.cookie } });
		try {
			const errEv = await broken.waitForEvent("error", () => true, 2000);
			assert.equal(errEv.json.error, "plugin_error");
			assert.match(errEv.json.message, /stream exploded/);
		} finally {
			broken.close();
		}
		assert.equal((await fix.api("/api/plugins")).status, 200);

		// opening an SSE stream, then stopping the plugin host closes it and removes handlers
		const sse2 = await SseClient.open(`${fix.url}/api/plugins/good.plugin/events/ticks`, { headers: { Cookie: fix.cookie } });
		try {
			await sse2.waitForEvent("hello");
			await fix.daemon.plugins.stop();
			await waitFor(() => sse2.ended, 2000);
			assert.equal((await fix.api("/api/plugins")).json.plugins.length, 0);
			const afterStop = await fix.api("/api/plugins/good.plugin/rpc/echo", { method: "POST", body: {} });
			assert.equal(afterStop.status, 404);
			const afterStopStream = await rawRequest(`${fix.url}/api/plugins/good.plugin/events/ticks`, { headers: { Cookie: fix.cookie } });
			assert.equal(afterStopStream.status, 404);
			const afterStopWeb = await fix.api("/api/plugins/good.plugin/web/web.js");
			assert.equal(afterStopWeb.status, 404);
		} finally {
			sse2.close();
		}
	} finally {
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// Single instance + graceful shutdown
// ---------------------------------------------------------------------------

test("single-instance lock rejects a second daemon; shutdown closes the extension socket and cleans files", async () => {
	const fix = await startFix();
	try {
		assert.equal(existsSync(fix.env.socketPath), true);
		assert.equal(existsSync(join(fix.env.dataDir, "pi-web.pid")), true);
		assert.equal(existsSync(join(fix.env.dataDir, "server.json")), true);
		const pidContent = (await import("node:fs")).readFileSync(join(fix.env.dataDir, "pi-web.pid"), "utf8").trim();
		assert.equal(pidContent, String(process.pid));

		// second daemon on the same data dir/socket → AlreadyRunningError
		await assert.rejects(
			() =>
				startDaemon({
					env: fix.env.env,
					dataDir: fix.env.dataDir,
					socketPath: fix.env.socketPath,
					port: 0,
					webDir: fix.env.webDir,
					password: PASSWORD,
					silent: true,
				}),
			(error: unknown) => error instanceof AlreadyRunningError,
		);

		// a live extension session is connected while the daemon shuts down
		const ext = await openExtension(fix);
		ext.send(extensionHello("shutdown-live"));
		ext.send(extensionSnapshot("shutdown-live"));
		await ext.waitForFrame((f) => f.type === "get_models");

		await fix.daemon.close();
		await waitFor(() => ext.closed, 4000);
		assert.equal(existsSync(fix.env.socketPath), false);
		assert.equal(existsSync(join(fix.env.dataDir, "pi-web.pid")), false);
		assert.equal(existsSync(join(fix.env.root, "run", "server.lock")), false);
		// idempotent close
		await fix.daemon.close();
	} finally {
		await fix.cleanup();
	}
});

test("stale socket/lock from a crashed daemon are replaced on start", async () => {
	const env = makeTestEnv({ withWeb: false });
	try {
		mkdirSync(join(env.root, "run"), { recursive: true });
		writeFileSync(env.socketPath, "stale socket placeholder");
		writeFileSync(join(env.root, "run", "server.lock"), `${process.pid}\n`); // live pid holds lock → refuses
		await assert.rejects(
			() => startDaemon({ env: env.env, dataDir: env.dataDir, socketPath: env.socketPath, port: 0, webDir: env.webDir, password: "pw", silent: true }),
			(error: unknown) => error instanceof AlreadyRunningError,
		);
		// dead pid lock + stale socket file are replaced
		writeFileSync(join(env.root, "run", "server.lock"), "999999\n");
		const daemon = await startDaemon({ env: env.env, dataDir: env.dataDir, socketPath: env.socketPath, port: 0, webDir: env.webDir, password: "pw", silent: true });
		try {
			const health = await httpJson(`${daemon.url}/api/health`);
			assert.equal(health.status, 200);
			const lockPid = Number.parseInt((await import("node:fs")).readFileSync(join(env.root, "run", "server.lock"), "utf8").trim(), 10);
			assert.equal(lockPid, process.pid);
		} finally {
			await daemon.close();
		}
	} finally {
		env.cleanup();
	}
});

async function waitForAsync(condition: () => Promise<boolean>, timeoutMs = 4000, intervalMs = 15): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!(await condition())) {
		if (Date.now() > deadline) throw new Error("waitForAsync timed out");
		await new Promise((r) => setTimeout(r, intervalMs));
	}
}

void removeDir;
void makeTempDir;

// ---------------------------------------------------------------------------
// UI surfaces + commands endpoint (auto-resume / prewarm / idle auto-stop removed)
// ---------------------------------------------------------------------------

test("P1: session commands endpoint and removed ctx.ui surface events", async () => {
	const fix = await startFix();
	try {
		const ext = await openExtension(fix, {
			handler: (cmd) =>
				cmd.type === "get_commands"
					? {
							ok: true,
							data: {
								commands: [
									{ name: "deploy", description: "Deploy", source: "extension", sourceInfo: { path: "/x" } },
									{ name: "skill:t", source: "skill" },
								],
							},
						}
					: undefined,
		});
		ext.send(extensionHello("ui-http"));
		ext.send(extensionSnapshot("ui-http"));
		await ext.waitForFrame((f) => f.type === "get_models");

		// snapshots carry no ctx.ui surfaces / pending prompts
		let detail = await fix.api("/api/sessions/ui-http");
		assert.equal("ui" in detail.json.snapshot, false);
		assert.equal("pendingUiPrompts" in detail.json.snapshot, false);

		// no history surface: a session file alone is not served
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-ui",
			cwd: "/work/hist-ui",
			entries: [messageEntry("h1", null, "user", "h")],
		});
		const histDetail = await fix.api("/api/sessions/hist-ui");
		assert.equal(histDetail.status, 404);
		const histCommands = await fix.api("/api/sessions/hist-ui/commands");
		assert.equal(histCommands.status, 404);

		// SSE: removed surface events are dropped; core events still stream as named `event` frames
		const sse = await SseClient.open(`${fix.url}/api/sessions/ui-http/stream`, { headers: { Cookie: fix.cookie } });
		try {
			const snap = await sse.waitForEvent("snapshot");
			assert.equal("ui" in snap.json, false);
			ext.send({ type: "notice", sessionId: "ui-http", level: "warning", message: "watch out" });
			ext.send({ type: "status", sessionId: "ui-http", key: "build", text: "running" });
			ext.send({ type: "widget", sessionId: "ui-http", key: "w1", placement: "aboveEditor", lines: ["x"] });
			ext.send({ type: "footer", sessionId: "ui-http", lines: ["F"] });
			ext.send({ type: "editor_text", sessionId: "ui-http", text: "abc", mode: "set" });
			ext.send({ type: "message_delta", sessionId: "ui-http", messageTs: 7, contentIndex: 0, kind: "text", delta: "kept" });
			const ev = await sse.waitFor((e) => e.event === "event");
			assert.equal(ev.json.event.type, "message_delta");
			assert.equal(ev.json.event.delta, "kept");
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 30));
			const liveTypes = sse.events.filter((e) => e.event === "event").map((e) => e.json.event.type);
			assert.deepEqual(liveTypes, ["message_delta"]);

			// commands endpoint (live extension → get_commands)
			const commandsRes = await fix.api("/api/sessions/ui-http/commands");
			assert.equal(commandsRes.status, 200);
			assert.deepEqual(commandsRes.json, {
				commands: [
					{ name: "deploy", description: "Deploy", source: "extension" },
					{ name: "skill:t", source: "skill" },
				],
			});
			const cmdFrame = ext.commands.at(-1) as any;
			assert.equal(cmdFrame.type, "get_commands");
			assert.equal(cmdFrame.sessionId, "ui-http");
			// auth + unknown session + wrong method
			const unauth = await rawRequest(`${fix.url}/api/sessions/ui-http/commands`);
			assert.equal(unauth.status, 401);
			const unknown = await fix.api("/api/sessions/nope/commands");
			assert.equal(unknown.status, 404);
			const wrongMethod = await fix.api("/api/sessions/ui-http/commands", { method: "POST", body: {} });
			assert.equal(wrongMethod.status, 405);
		} finally {
			sse.close();
		}

		// extension disconnect → the live record is gone (unknown, not an offline row)
		ext.close();
		await waitFor(() => ext.closed);
		await waitForAsync(async () => {
			detail = await fix.api("/api/sessions/ui-http");
			return detail.status === 404;
		}, 4000);
	} finally {
		await fix.cleanup();
	}
});

test("R2: prompt timeouts answer 200 with disposition pending (slow prompt preflight)", async () => {
	// live extension whose prompt ack never arrives (pi still in prompt preflight)
	const fix = await startFix({ commandTimeouts: { defaultMs: 200, compactMs: 600, modelsMs: 200, promptMs: 120 } });
	try {
		const ext = await openExtension(fix, {
			handler: (cmd) => (cmd.type === "prompt" || cmd.type === "abort" ? null : undefined),
		});
		ext.send(extensionHello("live-slow-prompt"));
		ext.send(extensionSnapshot("live-slow-prompt"));
		await ext.waitForFrame((f) => f.type === "get_models");
		const started = Date.now();
		const promptRes = await fix.api("/api/sessions/live-slow-prompt/command", { method: "POST", body: { command: "prompt", text: "hi" } });
		assert.equal(promptRes.status, 200);
		assert.deepEqual(promptRes.json, { ok: true, data: { disposition: "pending" } });
		assert.ok(Date.now() - started >= 100, "expected the injected prompt timeout to elapse");
		// other commands still report their timeout as an error (only prompt is `pending`)
		const abortRes = await fix.api("/api/sessions/live-slow-prompt/command", { method: "POST", body: { command: "abort" } });
		assert.deepEqual(abortRes.json, { ok: false, error: "timeout" });
		ext.close();
		await waitFor(() => ext.closed);
	} finally {
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// On-demand session entry pagination
// ---------------------------------------------------------------------------

function numberedSessionEntries(count: number, prefix = "e"): Record<string, unknown>[] {
	const entries: Record<string, unknown>[] = [];
	for (let index = 0; index < count; index += 1) {
		const id = `${prefix}${index}`;
		const parentId = index === 0 ? null : `${prefix}${index - 1}`;
		entries.push(index % 2 === 0 ? messageEntry(id, parentId, "user", `msg ${index}`) : messageEntry(id, parentId, "assistant", `reply ${index}`));
	}
	return entries;
}

test("on-demand entries: trimmed snapshots, backward paging, cursor errors, limit clamp", async () => {
	const fix = await startFix();
	try {
		const count = 230;
		const entries = numberedSessionEntries(count);
		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }] });
		try {
			ext.send(extensionHello("live-entries"));
			ext.send(extensionSnapshot("live-entries", { entries, leafId: "e229" }));
			await ext.waitForFrame((f) => f.type === "get_models");
			await waitForAsync(async () => (await fix.api("/api/sessions/live-entries")).json?.snapshot?.entryCount === 230, 6000);

			// detail snapshot carries only the default tail window (last 10 entries) + full-branch usage
			const detail = await fix.api("/api/sessions/live-entries");
			assert.equal(detail.status, 200);
			const snap = detail.json.snapshot;
			assert.equal(snap.source, "live");
			assert.equal(snap.entryCount, count);
			assert.equal(snap.entries.length, 10);
			assert.equal(snap.entriesStart, 220);
			assert.equal(snap.entriesTruncated, true);
			assert.equal(snap.entries[0].id, "e220");
			assert.equal(snap.entries[9].id, "e229");
			assert.equal(typeof snap.entriesBefore, "string");
			// 115 assistant entries on the full branch (snapshot tail only contains 5)
			assert.deepEqual(snap.usage, { input: 115, output: 115, cacheRead: 0, cacheWrite: 0, totalTokens: 230, costTotal: 0 });
			assert.equal(snap.seq, 1);

			// `?tail=` widens the window (clamped to 80); invalid or <= 0 falls back to 10
			const wideDetail = await fix.api("/api/sessions/live-entries?tail=80");
			assert.equal(wideDetail.status, 200);
			const wideSnap = wideDetail.json.snapshot;
			assert.equal(wideSnap.entries.length, 80);
			assert.equal(wideSnap.entriesStart, 150);
			assert.equal(wideSnap.entries[0].id, "e150");
			assert.equal(wideSnap.entries[79].id, "e229");
			assert.equal((await fix.api("/api/sessions/live-entries?tail=999")).json.snapshot.entries.length, 80);
			assert.equal((await fix.api("/api/sessions/live-entries?tail=abc")).json.snapshot.entries.length, 10);
			assert.equal((await fix.api("/api/sessions/live-entries?tail=0")).json.snapshot.entries.length, 10);

			// tail page (no before) keeps the page default of 80 entries
			const tail = await fix.api("/api/sessions/live-entries/entries");
			assert.equal(tail.status, 200);
			assert.equal(tail.json.sessionId, "live-entries");
			assert.equal(tail.json.entryCount, count);
			assert.equal(tail.json.startIndex, 150);
			assert.equal(tail.json.hasMore, true);
			assert.equal(tail.json.before, wideSnap.entriesBefore);
			assert.deepEqual(tail.json.entries.map((e: any) => e.id), wideSnap.entries.map((e: any) => e.id));

			// the snapshot's own cursor pages back from its (shorter) window
			const near = await fix.api(`/api/sessions/live-entries/entries?before=${encodeURIComponent(snap.entriesBefore)}&limit=10`);
			assert.equal(near.status, 200);
			assert.equal(near.json.startIndex, 210);
			assert.equal(near.json.entries[0].id, "e210");
			assert.equal(near.json.entries[9].id, "e219");
			assert.equal(near.json.hasMore, true);

			// follow cursors backwards with limit=100 → 50..149, then 0..49 with hasMore:false
			const page1 = await fix.api(`/api/sessions/live-entries/entries?before=${encodeURIComponent(tail.json.before)}&limit=100`);
			assert.equal(page1.status, 200);
			assert.equal(page1.json.startIndex, 50);
			assert.equal(page1.json.entryCount, count);
			assert.equal(page1.json.hasMore, true);
			assert.equal(page1.json.entries.length, 100);
			assert.equal(page1.json.entries[0].id, "e50");
			assert.equal(page1.json.entries[99].id, "e149");
			const page2 = await fix.api(`/api/sessions/live-entries/entries?before=${encodeURIComponent(page1.json.before)}&limit=100`);
			assert.equal(page2.status, 200);
			assert.equal(page2.json.startIndex, 0);
			assert.equal(page2.json.hasMore, false);
			assert.equal(page2.json.before, null);
			assert.equal(page2.json.entries.length, 50);
			assert.equal(page2.json.entries[0].id, "e0");
			assert.equal(page2.json.entries[49].id, "e49");

			// limit clamp 1..200; invalid/<=0 → default 80
			const clamped = await fix.api("/api/sessions/live-entries/entries?limit=999");
			assert.equal(clamped.json.entries.length, 200);
			assert.equal(clamped.json.startIndex, 30);
			assert.equal(clamped.json.hasMore, true);
			const zeroLimit = await fix.api("/api/sessions/live-entries/entries?limit=0");
			assert.equal(zeroLimit.json.entries.length, 80);
			assert.equal(zeroLimit.json.startIndex, 150);
			const badLimit = await fix.api("/api/sessions/live-entries/entries?limit=abc");
			assert.equal(badLimit.json.entries.length, 80);
			const tiny = await fix.api("/api/sessions/live-entries/entries?limit=2");
			assert.equal(tiny.json.entries.length, 2);
			assert.equal(tiny.json.startIndex, 228);
			assert.deepEqual(tiny.json.entries.map((e: any) => e.id), ["e228", "e229"]);

			// unknown session → 404; stale/unresolvable cursor → 409
			const missing = await fix.api("/api/sessions/does-not-exist/entries");
			assert.equal(missing.status, 404);
			assert.deepEqual(missing.json, { ok: false, error: "not_found" });
			const garbage = await fix.api("/api/sessions/live-entries/entries?before=garbage");
			assert.equal(garbage.status, 409);
			assert.deepEqual(garbage.json, { ok: false, error: "cursor_stale" });
			const missingId = Buffer.from(JSON.stringify({ id: "not-on-branch" }), "utf8").toString("base64url");
			const stale = await fix.api(`/api/sessions/live-entries/entries?before=${missingId}`);
			assert.equal(stale.status, 409);
			assert.deepEqual(stale.json, { ok: false, error: "cursor_stale" });

			// route auth/method checks
			const unauth = await httpJson(`${fix.url}/api/sessions/live-entries/entries`);
			assert.equal(unauth.status, 401);
			const badMethod = await fix.api("/api/sessions/live-entries/entries", { method: "POST", body: {} });
			assert.equal(badMethod.status, 405);

			// page reads did not bump seq or change the source
			const after = await fix.api("/api/sessions/live-entries");
			assert.equal(after.json.snapshot.seq, 1);
			assert.equal(after.json.session.source, "live");

			// SSE snapshot is trimmed too, and page GETs emit no SSE frames
			const sse = await SseClient.open(`${fix.url}/api/sessions/live-entries/stream`, { headers: { Cookie: fix.cookie } });
			try {
				assert.equal(sse.status, 200);
				const snapEvent = await sse.waitForEvent("snapshot");
				assert.equal(snapEvent.json.entries.length, 10);
				assert.equal(snapEvent.json.entriesStart, 220);
				assert.equal(snapEvent.json.entriesTruncated, true);
				assert.equal(snapEvent.json.entryCount, count);
				assert.equal(snapEvent.json.entriesBefore, snap.entriesBefore);
				assert.deepEqual(snapEvent.json.usage, snap.usage);
				await sse.waitForEvent("session");
				const eventsBefore = sse.events.length;
				const page = await fix.api(`/api/sessions/live-entries/entries?before=${encodeURIComponent(snap.entriesBefore)}&limit=10`);
				assert.equal(page.status, 200);
				await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
				assert.equal(sse.events.length, eventsBefore);
			} finally {
				sse.close();
			}

			// `?tail=80` is honored on the stream as well
			const wideSse = await SseClient.open(`${fix.url}/api/sessions/live-entries/stream?tail=80`, {
				headers: { Cookie: fix.cookie },
			});
			try {
				const snapEvent = await wideSse.waitForEvent("snapshot");
				assert.equal(snapEvent.json.entries.length, 80);
				assert.equal(snapEvent.json.entriesStart, 150);
				assert.equal(snapEvent.json.entries[0].id, "e150");
			} finally {
				wideSse.close();
			}
		} finally {
			ext.close();
		}
	} finally {
		await fix.cleanup();
	}
});

test("SSE resume: ?since= and Last-Event-ID replay missed events instead of a snapshot", async () => {
	const fix = await startFix();
	try {
		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }] });
		try {
			ext.send(extensionHello("live-resume"));
			ext.send(extensionSnapshot("live-resume"));
			await ext.waitForFrame((f) => f.type === "get_models");

			// a first subscriber receives the snapshot (seq 1) and a live event (seq 2);
			// its watermark is therefore past the session's structural barrier
			const first = await SseClient.open(`${fix.url}/api/sessions/live-resume/stream`, { headers: { Cookie: fix.cookie } });
			let watermark = 1;
			try {
				const snap = await first.waitForEvent("snapshot");
				watermark = snap.json.seq;
				assert.equal(watermark, 1);
				assert.equal(snap.json.entries.length, 3);
				ext.send({ type: "message_end", sessionId: "live-resume", message: { role: "assistant", content: [{ type: "text", text: "seen live" }], timestamp: 50 } });
				await first.waitFor((e) => e.event === "event" && e.json?.seq === 2);
				watermark = 2;
			} finally {
				first.close();
			}

			// two events happen while the browser is disconnected
			ext.send({ type: "message_end", sessionId: "live-resume", message: { role: "assistant", content: [{ type: "text", text: "while away" }], timestamp: 100 } });
			ext.send({ type: "tool_end", sessionId: "live-resume", toolCallId: "t1", toolName: "read", isError: false, durationMs: 5 });

			// reconnect with ?since=<watermark>: session + resume + both events, no snapshot
			const resumed = await SseClient.open(
				`${fix.url}/api/sessions/live-resume/stream?since=${watermark}`,
				{ headers: { Cookie: fix.cookie } },
			);
			try {
				assert.equal(resumed.status, 200);
				const frame = await resumed.waitForEvent("resume");
				assert.equal(frame.json.sessionId, "live-resume");
				assert.equal(frame.json.from, watermark);
				assert.equal(frame.json.count, 2);
				assert.equal(frame.json.seq, watermark + 2);
				await resumed.waitFor((e) => e.event === "event" && e.json?.seq === watermark + 2);
				assert.equal(resumed.events.filter((e) => e.event === "snapshot").length, 0);
				const replayed = resumed.events.filter((e) => e.event === "event");
				assert.deepEqual(replayed.map((e) => e.json.seq), [watermark + 1, watermark + 2]);
				assert.equal(replayed[0].json.event.type, "message_end");
				assert.equal(replayed[1].json.event.type, "tool_end");
				assert.deepEqual(replayed.map((e) => e.id), [String(watermark + 1), String(watermark + 2)]);
				// a `session` summary precedes the replay so the client can refresh metadata
				assert.equal(resumed.events[0].event, "session");
			} finally {
				resumed.close();
			}

			// the browser's own reconnect header (`Last-Event-ID`) is honored the same way
			const viaHeader = await SseClient.open(`${fix.url}/api/sessions/live-resume/stream`, {
				headers: { Cookie: fix.cookie, "Last-Event-ID": String(watermark) },
			});
			try {
				const frame = await viaHeader.waitForEvent("resume");
				assert.equal(frame.json.from, watermark);
				assert.equal(frame.json.count, 2);
				assert.equal(viaHeader.events.filter((e) => e.event === "snapshot").length, 0);
			} finally {
				viaHeader.close();
			}

			// a watermark at or below the last structural snapshot refresh (seq 1 here)
			// cannot prove the cached branch is current → full snapshot instead
			const atBarrier = await SseClient.open(`${fix.url}/api/sessions/live-resume/stream?since=1`, {
				headers: { Cookie: fix.cookie },
			});
			try {
				const snap = await atBarrier.waitForEvent("snapshot");
				assert.equal(snap.json.seq, watermark + 2);
				assert.equal(atBarrier.events.filter((e) => e.event === "resume").length, 0);
			} finally {
				atBarrier.close();
			}

			// an uncoverable / malformed `since` falls back to the trimmed snapshot
			for (const since of [watermark + 99, "abc"]) {
				const fallback = await SseClient.open(`${fix.url}/api/sessions/live-resume/stream?since=${encodeURIComponent(String(since))}`, {
					headers: { Cookie: fix.cookie },
				});
				try {
					const snap = await fallback.waitForEvent("snapshot");
					assert.equal(snap.json.id, "live-resume");
					assert.equal(fallback.events.filter((e) => e.event === "resume").length, 0);
				} finally {
					fallback.close();
				}
			}

			// compaction while disconnected: the refresh does not advance `seq`, so a
			// client reconnecting with its old watermark must get the fresh branch
			const currentWatermark = watermark + 2;
			ext.send(extensionSnapshot("live-resume", { entries: [messageEntry("k1", null, "user", "compacted summary")], leafId: "k1", reason: "compact" }));
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
			const afterCompact = await SseClient.open(`${fix.url}/api/sessions/live-resume/stream?since=${currentWatermark}`, {
				headers: { Cookie: fix.cookie },
			});
			try {
				const snap = await afterCompact.waitForEvent("snapshot");
				assert.equal(snap.json.entryCount, 1);
				assert.equal(snap.json.entries.length, 1);
				assert.equal(snap.json.entries[0].id, "k1");
				assert.equal(afterCompact.events.filter((e) => e.event === "resume").length, 0);
			} finally {
				afterCompact.close();
			}

			// unknown session still 404s for resume attempts
			const missing = await httpJson(`${fix.url}/api/sessions/nope/stream?since=1`, { headers: { Cookie: fix.cookie } });
			assert.equal(missing.status, 404);
		} finally {
			ext.close();
		}
	} finally {
		await fix.cleanup();
	}
});

test("entry text cap (方案 A): oversized tool results are truncated and fetchable in full", async () => {
	const fix = await startFix();
	try {
		// 12 entries of ~120KB content each: 方案 A cuts every one to 32 KiB, so the
		// whole 10-entry tail window now fits the 1 MiB budget (方案 B) again.
		const entries = Array.from({ length: 12 }, (_, index) => ({
			type: "message",
			id: `big${index}`,
			parentId: index === 0 ? null : `big${index - 1}`,
			timestamp: `2025-01-01T00:00:${String(index).padStart(2, "0")}.000Z`,
			message: {
				role: "toolResult",
				toolCallId: `call${index}`,
				toolName: "read",
				content: `result ${index} ${"y".repeat(120 * 1024)}`,
				timestamp: index,
			},
		}));
		const originalContent = entries.map((entry) => entry.message.content as string);
		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }] });
		try {
			ext.send(extensionHello("live-bytes"));
			ext.send(extensionSnapshot("live-bytes", { entries, leafId: "big11" }));
			await ext.waitForFrame((f) => f.type === "get_models");
			// the 1.4 MB snapshot frame may land after the get_models round-trip
			await waitForAsync(async () => (await fix.api("/api/sessions/live-bytes")).json?.snapshot?.entryCount === 12, 6000);

			const detail = await fix.api("/api/sessions/live-bytes");
			assert.equal(detail.status, 200);
			const snap = detail.json.snapshot;
			assert.equal(snap.source, "live");
			assert.equal(snap.entryCount, 12);
			assert.equal(snap.entriesTruncated, true);
			assert.equal(snap.entries.length, 10, "truncated entries fit the 1 MiB budget again");
			const keptIds = snap.entries.map((e: any) => e.id);
			assert.deepEqual(keptIds, entries.slice(2).map((e) => e.id));
			assert.equal(snap.entriesStart, 2);
			assert.equal(typeof snap.entriesBefore, "string");
			// every returned entry is capped at 32 KiB and carries the marker
			for (const [offset, entry] of snap.entries.entries()) {
				const original = originalContent[2 + offset];
				assert.equal(entry.truncated, true);
				assert.equal(entry.originalBytes, Buffer.byteLength(original, "utf8"));
				assert.ok(entry.keptBytes <= 32 * 1024);
				assert.equal(entry.keptBytes, Buffer.byteLength(entry.message.content, "utf8"));
				assert.ok(Buffer.byteLength(entry.message.content, "utf8") <= 32 * 1024);
				assert.ok(original.startsWith(entry.message.content));
				assert.equal(typeof entry.entryRef, "string");
				// structural fields stay untouched
				assert.equal(entry.id, `big${2 + offset}`);
				assert.equal(entry.message.toolName, "read");
				assert.equal(entry.message.toolCallId, `call${2 + offset}`);
			}

			// the cursor pages the remaining entries back, truncated the same way
			const page = await fix.api(`/api/sessions/live-bytes/entries?before=${encodeURIComponent(snap.entriesBefore)}`);
			assert.equal(page.status, 200);
			assert.deepEqual(page.json.entries.map((e: any) => e.id), ["big0", "big1"]);
			assert.equal(page.json.hasMore, false);
			assert.equal(page.json.before, null);
			for (const entry of page.json.entries) {
				assert.equal(entry.truncated, true);
				assert.ok(entry.keptBytes <= 32 * 1024);
				assert.equal(typeof entry.entryRef, "string");
			}

			// the on-demand full endpoint returns the original, untruncated entry
			const newest = snap.entries[9];
			const full = await fix.api(`/api/sessions/live-bytes/entries/${encodeURIComponent(newest.entryRef)}/full`);
			assert.equal(full.status, 200);
			assert.equal(full.json.sessionId, "live-bytes");
			assert.equal(full.json.entryRef, newest.entryRef);
			assert.equal(full.json.entry.id, newest.id);
			assert.equal(full.json.entry.message.content, originalContent[11]);
			assert.equal(full.json.entry.truncated, undefined);
			assert.ok(full.json.entryBytes > Buffer.byteLength(originalContent[11], "utf8"));

			// a raw entry id works as a ref too, and reads stay read-only
			const byId = await fix.api(`/api/sessions/live-bytes/entries/big0/full`);
			assert.equal(byId.status, 200);
			assert.equal(byId.json.entry.message.content, originalContent[0]);
			const after = await fix.api("/api/sessions/live-bytes");
			assert.equal(after.json.snapshot.seq, 1);

			// unknown ref / unknown session / bad method
			const missingRef = await fix.api(`/api/sessions/live-bytes/entries/${encodeURIComponent("nope")}/full`);
			assert.equal(missingRef.status, 404);
			assert.equal(missingRef.json.error, "entry_not_found");
			const missingSession = await fix.api(`/api/sessions/no-such-session/entries/big0/full`);
			assert.equal(missingSession.status, 404);
			assert.equal(missingSession.json.error, "not_found");
			const badMethod = await fix.api("/api/sessions/live-bytes/entries/big0/full", { method: "POST", body: {} });
			assert.equal(badMethod.status, 405);
			const unauth = await httpJson(`${fix.url}/api/sessions/live-bytes/entries/big0/full`);
			assert.equal(unauth.status, 401);
		} finally {
			ext.close();
		}
	} finally {
		await fix.cleanup();
	}
});

test("byte budget (方案 B) still drops entries from the old end using the truncated sizes", async () => {
	const fix = await startFix();
	try {
		// 60 entries of ~40KB: after 方案 A truncation each is ~32 KiB, so even the
		// widest tail window (80 entries) cannot fit the 1 MiB budget.
		const count = 60;
		const entries = Array.from({ length: count }, (_, index) => ({
			type: "message",
			id: `bulk${index}`,
			parentId: index === 0 ? null : `bulk${index - 1}`,
			timestamp: `2025-01-01T00:00:00.000Z`,
			message: {
				role: "toolResult",
				toolCallId: `call${index}`,
				toolName: "bash",
				content: `chunk ${index} ${"z".repeat(40 * 1024)}`,
				timestamp: index,
			},
		}));
		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }] });
		try {
			ext.send(extensionHello("live-budget"));
			ext.send(extensionSnapshot("live-budget", { entries, leafId: "bulk59" }));
			await ext.waitForFrame((f) => f.type === "get_models");
			// the 2.4 MB snapshot frame may land after the get_models round-trip
			await waitForAsync(async () => (await fix.api("/api/sessions/live-budget")).json?.snapshot?.entryCount === 60, 6000);

			const detail = await fix.api("/api/sessions/live-budget?tail=80");
			assert.equal(detail.status, 200);
			const snap = detail.json.snapshot;
			assert.equal(snap.entryCount, count);
			assert.equal(snap.entriesTruncated, true);
			// fewer than the 60 requested entries fit in 1 MiB
			assert.ok(snap.entries.length > 0 && snap.entries.length < count, `expected a byte-trimmed tail, got ${snap.entries.length}`);
			const keptIds = snap.entries.map((e: any) => e.id);
			assert.deepEqual(keptIds, entries.slice(count - snap.entries.length).map((e) => e.id));
			assert.equal(snap.entriesStart, count - snap.entries.length);
			assert.equal(typeof snap.entriesBefore, "string");
			// the budget is computed on the TRUNCATED entries
			const windowBytes = snap.entries.reduce((total: number, entry: unknown) => total + Buffer.byteLength(JSON.stringify(entry), "utf8"), 0);
			assert.ok(windowBytes <= 1024 * 1024, `window is ${windowBytes} bytes`);
			for (const entry of snap.entries) {
				assert.equal(entry.truncated, true);
				assert.ok(entry.keptBytes <= 32 * 1024);
			}

			// paging back with the same budget reaches the root without gaps
			const collected: string[] = [];
			let before: string | null = snap.entriesBefore;
			while (before) {
				const page = await fix.api(`/api/sessions/live-budget/entries?before=${encodeURIComponent(before)}`);
				assert.equal(page.status, 200);
				assert.ok(page.json.entries.length > 0);
				collected.unshift(...page.json.entries.map((e: any) => e.id));
				before = page.json.before;
			}
			assert.deepEqual(collected, entries.slice(0, count - snap.entries.length).map((e) => e.id));
		} finally {
			ext.close();
		}
	} finally {
		await fix.cleanup();
	}
});

test("entry text cap applies to live extension snapshots and full-entry reads", async () => {
	const fix = await startFix();
	try {
		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }] });
		try {
			const huge = `live output ${"q".repeat(50 * 1024)}`;
			const entries = [
				messageEntry("live-0", null, "assistant", "calling a tool"),
				{
					type: "message",
					id: "live-1",
					parentId: "live-0",
					timestamp: "2025-01-02T03:05:00.000Z",
					message: { role: "toolResult", toolCallId: "c1", toolName: "bash", content: huge, timestamp: 1 },
				},
			];
			ext.send(extensionHello("live-trunc"));
			ext.send(extensionSnapshot("live-trunc", { entries, leafId: "live-1" }));
			await ext.waitForFrame((f) => f.type === "get_models");

			const detail = await fix.api("/api/sessions/live-trunc");
			assert.equal(detail.status, 200);
			const snap = detail.json.snapshot;
			assert.equal(snap.source, "live");
			assert.equal(snap.entries.length, 2);
			const truncated = snap.entries[1];
			assert.equal(truncated.truncated, true);
			assert.equal(truncated.originalBytes, Buffer.byteLength(huge, "utf8"));
			assert.ok(truncated.keptBytes <= 32 * 1024);
			assert.equal(snap.entries[0].truncated, undefined, "entries below the cap keep the old shape");

			// the live session retains the original entry for the full endpoint
			const full = await fix.api(`/api/sessions/live-trunc/entries/${encodeURIComponent(truncated.entryRef)}/full`);
			assert.equal(full.status, 200);
			assert.equal(full.json.entry.message.content, huge);
			assert.ok(full.json.entryBytes > Buffer.byteLength(huge, "utf8"));

			// an SSE snapshot frame uses the same construction (truncated + marked)
			const sse = await SseClient.open(`${fix.url}/api/sessions/live-trunc/stream`, { headers: { Cookie: fix.cookie } });
			try {
				const frame = await sse.waitForEvent("snapshot");
				assert.equal(frame.json.entries[1].truncated, true);
				assert.ok(frame.json.entries[1].keptBytes <= 32 * 1024);
			} finally {
				sse.close();
			}
		} finally {
			ext.close();
		}
	} finally {
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// TUI keybindings (`GET /api/keybindings`)
// ---------------------------------------------------------------------------

test("GET /api/keybindings: serves the user's TUI keybindings.json read-only", async () => {
	const fix = await startFix();
	try {
		// Missing file: exists:false, no actions (the web falls back to TUI defaults).
		const none = await fix.api("/api/keybindings");
		assert.equal(none.status, 200);
		assert.deepEqual(none.json, { exists: false, actions: {} });

		// Auth + method guards.
		const unauth = await httpJson(`${fix.url}/api/keybindings`);
		assert.equal(unauth.status, 401);
		const post = await fix.api("/api/keybindings", { method: "POST", body: {} });
		assert.equal(post.status, 405);
		assert.equal(post.json.error, "method_not_allowed");

		// The real file shape: `$schema`, single-string chords, lists, empty list (= disabled).
		writeFileSync(
			join(fix.env.agentDir, "keybindings.json"),
			JSON.stringify({
				$schema: "https://pi.dev/schemas/keybindings.schema.json",
				"tui.input.newLine": ["enter", "shift+enter", "ctrl+j"],
				"tui.input.submit": ["ctrl+enter", "ctrl+s"],
				"app.model.cycleForward": "alt+m",
				"tui.altScreen.pageUp": [],
				"app.interrupt": "escape",
			}),
		);
		const loaded = await fix.api("/api/keybindings");
		assert.equal(loaded.status, 200);
		assert.equal(loaded.json.exists, true);
		assert.deepEqual(loaded.json.actions, {
			"tui.input.newLine": ["enter", "shift+enter", "ctrl+j"],
			"tui.input.submit": ["ctrl+enter", "ctrl+s"],
			"app.model.cycleForward": ["alt+m"],
			"tui.altScreen.pageUp": [],
			"app.interrupt": ["escape"],
		});

		// Broken JSON: exists:true but no actions (never a 500).
		writeFileSync(join(fix.env.agentDir, "keybindings.json"), "{oops");
		const broken = await fix.api("/api/keybindings");
		assert.equal(broken.status, 200);
		assert.deepEqual(broken.json, { exists: true, actions: {} });

		// Non-object JSON: same graceful answer.
		writeFileSync(join(fix.env.agentDir, "keybindings.json"), '["ctrl+enter"]');
		const weird = await fix.api("/api/keybindings");
		assert.deepEqual(weird.json, { exists: true, actions: {} });
	} finally {
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// CLI launcher routes: POST /api/cli, importable/import, close, resume-into
// ---------------------------------------------------------------------------

interface TestCliLauncher extends CliLauncher {
	launches: CliLaunchRequest[];
	killed: string[];
	tags: Array<{ target: string; launchToken: string; sessionId?: string | null }>;
	launchError: CliLaunchError | null;
	staysAlive: boolean;
}

function makeCliLauncher(): TestCliLauncher {
	const launcher: TestCliLauncher = {
		launches: [],
		killed: [],
		tags: [],
		launchError: null,
		staysAlive: true,
		launch(request: CliLaunchRequest): CliLaunchHandle {
			launcher.launches.push(request);
			if (launcher.launchError) throw launcher.launchError;
			return {
				target: `pi-web:${request.label}`,
				label: request.label,
				windowId: `@${launcher.launches.length}`,
				mode: launcher.launches.length === 1 ? "new-session" : "new-window",
			};
		},
		windowAlive(): boolean {
			return launcher.staysAlive;
		},
		killWindow(target: string): boolean {
			launcher.killed.push(target);
			return true;
		},
		tagWindow(target: string, tags: { launchToken: string; sessionId?: string | null }): void {
			launcher.tags.push({ target, ...tags });
		},
		listWindows() {
			return [];
		},
	};
	return launcher;
}

/** Waits until a session is live in the daemon (GET /api/sessions/:id → 200). */
async function waitForSession(fix: DaemonFix, id: string, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const res = await fix.api(`/api/sessions/${encodeURIComponent(id)}`);
		if (res.status === 200) return;
		await new Promise<void>((resolve) => {
			setTimeout(resolve, 10);
		});
	}
	throw new Error(`session ${id} never became live`);
}

function launchTokenOf(request: CliLaunchRequest): string {
	return request.env?.[LAUNCH_TOKEN_ENV_VAR] ?? "";
}

test("POST /api/cli: auth, validation, cwd policy, tmux/timeouts errors and the happy path", async () => {
	const launcher = makeCliLauncher();
	const fix = await startFix({ cliLauncher: launcher, launchTimeoutMs: 700, windowAliveTimeoutMs: 20 });
	try {
		const project = join(fix.env.home, "proj");
		mkdirSync(project, { recursive: true });

		// auth + input validation
		const unauth = await httpJson(`${fix.url}/api/cli`, { method: "POST", body: { cwd: project } });
		assert.equal(unauth.status, 401);
		const noBody = await rawRequest(`${fix.url}/api/cli`, { method: "POST", headers: { Cookie: fix.cookie } });
		assert.equal(noBody.status, 400);
		assert.equal(noBody.json.error, "invalid_request");
		const badMethod = await fix.api("/api/cli");
		assert.equal(badMethod.status, 405);

		// cwd policy: relative/missing → 400 invalid_cwd, outside $HOME → 403 cwd_not_allowed
		const relative = await fix.api("/api/cli", { method: "POST", body: { cwd: "proj" } });
		assert.equal(relative.status, 400);
		assert.equal(relative.json.ok, false);
		assert.equal(relative.json.error, "invalid_cwd");
		const missing = await fix.api("/api/cli", { method: "POST", body: { cwd: join(fix.env.home, "nope") } });
		assert.equal(missing.status, 400);
		assert.equal(missing.json.error, "invalid_cwd");
		const outside = await fix.api("/api/cli", { method: "POST", body: { cwd: fix.env.root } });
		assert.equal(outside.status, 403);
		assert.equal(outside.json.ok, false);
		assert.equal(outside.json.error, "cwd_not_allowed");
		assert.match(outside.json.message, /outside the allowed roots/);
		assert.equal(launcher.launches.length, 0, "a refused cwd never reaches the launcher");

		// tmux unavailable → 503
		launcher.launchError = new CliLaunchError("tmux_unavailable", "spawnSync tmux ENOENT");
		const noTmux = await fix.api("/api/cli", { method: "POST", body: { cwd: project } });
		assert.equal(noTmux.status, 503);
		assert.equal(noTmux.json.ok, false);
		assert.equal(noTmux.json.error, "tmux_unavailable");
		launcher.launchError = null;
		launcher.launches.length = 0;

		// a window that dies immediately → 500 window_died
		launcher.staysAlive = false;
		const died = await fix.api("/api/cli", { method: "POST", body: { cwd: project } });
		assert.equal(died.status, 500);
		assert.equal(died.json.error, "window_died");
		launcher.staysAlive = true;
		launcher.launches.length = 0;

		// nothing connects → 504 launch_timeout (+ the window is killed)
		const timedOut = await fix.api("/api/cli", { method: "POST", body: { cwd: project } });
		assert.equal(timedOut.status, 504);
		assert.equal(timedOut.json.error, "launch_timeout");
		assert.equal(launcher.killed.length, 1);
		launcher.launches.length = 0;
		assert.deepEqual((await fix.api("/api/sessions")).json.sessions, [], "no starting placeholder survives a failed launch");

		// happy path: the request waits for the launched pi's hello; the placeholder is listed meanwhile
		const pending = fix.api("/api/cli", { method: "POST", body: { cwd: project } });
		await waitFor(() => launcher.launches.length === 1);
		const launching = await fix.api("/api/sessions");
		assert.equal(launching.status, 200);
		assert.deepEqual(
			launching.json.sessions.map((s: any) => [s.source, s.live, s.cwd, typeof s.launchToken]),
			[["starting", false, realpathSync(project), "string"]],
		);
		const ext = await fix.connect();
		ext.send({ ...extensionHello("cli-1", { cwd: realpathSync(project), sessionFile: null }), launchToken: launchTokenOf(launcher.launches[0]) });
		ext.send(extensionSnapshot("cli-1", { sessionFile: null }));
		const created = await pending;
		assert.equal(created.status, 200);
		assert.equal(created.json.ok, true);
		assert.equal(created.json.session.id, "cli-1");
		assert.equal(created.json.session.source, "live");
		assert.equal(created.json.session.live, true);

		// the placeholder became the live session; the window is tagged
		const listed = await fix.api("/api/sessions");
		assert.deepEqual(listed.json.sessions.map((s: any) => [s.id, s.source]), [["cli-1", "live"]]);
		assert.equal(launcher.tags.length, 1);
		assert.equal(launcher.tags[0].sessionId, "cli-1");
		ext.close();
	} finally {
		await fix.cleanup();
	}
});

test("GET /api/sessions/importable + POST /api/sessions/import: metadata list, import, idempotency, foreign live", async () => {
	const launcher = makeCliLauncher();
	const fix = await startFix({ cliLauncher: launcher, launchTimeoutMs: 700, windowAliveTimeoutMs: 20 });
	let child: ReturnType<typeof spawn> | null = null;
	try {
		const project = join(fix.env.home, "proj");
		mkdirSync(project, { recursive: true });
		const file = writeSessionFile(fix.env.sessionsDir, {
			id: "hist-1",
			cwd: project,
			createdAt: "2025-01-02T03:04:05.000Z",
			entries: [messageEntry("u1", null, "user", "import me", "2025-01-02T03:05:00.000Z")],
		});
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-2",
			cwd: project,
			createdAt: "2025-03-02T03:04:05.000Z",
			entries: [messageEntry("u1", null, "user", "newer one", "2025-03-02T03:05:00.000Z")],
		});

		// auth + method
		assert.equal((await httpJson(`${fix.url}/api/sessions/importable`)).status, 401);
		assert.equal((await fix.api("/api/sessions/importable", { method: "POST", body: {} })).status, 405);
		assert.equal((await fix.api("/api/sessions/import")).status, 405);

		const list = await fix.api("/api/sessions/importable");
		assert.equal(list.status, 200);
		assert.equal(list.json.ok, true);
		assert.deepEqual(
			list.json.sessions.map((s: any) => s.id),
			["hist-2", "hist-1"],
		);
		const row = list.json.sessions.find((s: any) => s.id === "hist-1");
		assert.equal(row.sessionFile, file);
		assert.equal(row.cwd, project);
		assert.equal(row.title, "import me");
		assert.equal(row.messageCount, 1);
		assert.equal(row.live, false);
		assert.equal(typeof row.size, "number");
		assert.equal(typeof row.createdAt, "string");
		assert.equal(typeof row.updatedAt, "string");
		const filtered = await fix.api("/api/sessions/importable?q=hist-1&limit=1");
		assert.deepEqual(filtered.json.sessions.map((s: any) => s.id), ["hist-1"]);

		// import validation + unknown id
		assert.equal((await fix.api("/api/sessions/import", { method: "POST", body: {} })).status, 400);
		const unknown = await fix.api("/api/sessions/import", { method: "POST", body: { id: "nope" } });
		assert.equal(unknown.status, 404);
		assert.equal(unknown.json.error, "not_found");

		// happy path: waits for the launched pi's hello (token match), resumes with --session
		const pending = fix.api("/api/sessions/import", { method: "POST", body: { id: "hist-1" } });
		await waitFor(() => launcher.launches.length === 1);
		assert.equal(launcher.launches[0].sessionFile, realpathSync(file));
		const ext = await fix.connect();
		ext.send({
			...extensionHello("hist-1", { cwd: realpathSync(project), sessionFile: realpathSync(file) }),
			launchToken: launchTokenOf(launcher.launches[0]),
		});
		ext.send(extensionSnapshot("hist-1", { sessionFile: realpathSync(file) }));
		const imported = await pending;
		assert.equal(imported.status, 200);
		assert.equal(imported.json.ok, true);
		assert.equal(imported.json.already, false);
		assert.equal(imported.json.session.id, "hist-1");
		assert.equal(imported.json.session.source, "live");

		// importing it again while it is live in this daemon → 200 already, no second window
		const again = await fix.api("/api/sessions/import", { method: "POST", body: { id: "hist-1" } });
		assert.equal(again.status, 200);
		assert.equal(again.json.already, true);
		assert.equal(again.json.session.id, "hist-1");
		assert.equal(launcher.launches.length, 1);
		// the importable list marks it live
		const listAfter = await fix.api("/api/sessions/importable");
		assert.equal(listAfter.json.sessions.find((s: any) => s.id === "hist-1").live, true);
		ext.close();
		await waitFor(() => ext.closed);

		// a session held by another pi process → 409 already_live + pid (never spawned)
		child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "ignore" });
		const childPid = child.pid;
		assert.ok(typeof childPid === "number" && childPid > 0);
		const statusDir = join(fix.env.env.XDG_RUNTIME_DIR ?? "", "pi-status");
		mkdirSync(statusDir, { recursive: true });
		writeFileSync(join(statusDir, `${childPid}.json`), JSON.stringify({ pid: childPid, sessionId: "hist-2", cwd: project }));
		const foreignList = await fix.api("/api/sessions/importable");
		assert.deepEqual(foreignList.json.sessions.find((s: any) => s.id === "hist-2").foreign, { pid: childPid });
		const busy = await fix.api("/api/sessions/import", { method: "POST", body: { id: "hist-2" } });
		assert.equal(busy.status, 409);
		assert.equal(busy.json.ok, false);
		assert.equal(busy.json.error, "already_live");
		assert.equal(busy.json.pid, childPid);
		assert.equal(launcher.launches.length, 1, "a foreign-live session is never spawned");
	} finally {
		child?.kill("SIGKILL");
		await fix.cleanup();
	}
});

test("POST /api/sessions/:id/close: quit through the extension, 404/409/500 semantics", async () => {
	const fix = await startFix({ cliLauncher: makeCliLauncher(), liveQuitTimeoutMs: 400 });
	try {
		assert.equal((await fix.api("/api/sessions/nope/close", { method: "POST", body: {} })).status, 404);
		assert.equal((await fix.api("/api/sessions/nope/close")).status, 405);

		// an extension that quits (its socket closes) → 200 closed
		let quitter: ExtensionWithCommands;
		quitter = await openExtension(fix, {
			handler: (command) => {
				if (command.type !== "quit") return undefined;
				setTimeout(() => quitter.close(), 5);
				return { ok: true, data: { disposition: "dispatched_unconfirmed" } };
			},
		});
		quitter.send(extensionHello("live-close"));
		quitter.send(extensionSnapshot("live-close"));
		await waitForSession(fix, "live-close");
		const closed = await fix.api("/api/sessions/live-close/close", { method: "POST", body: {} });
		assert.equal(closed.status, 200);
		assert.deepEqual(closed.json, { ok: true, closed: "live" });
		const quitFrame = quitter.commands.find((command) => command.type === "quit");
		assert.ok(quitFrame, "the extension received the internal quit command");
		assert.equal((await fix.api("/api/sessions/live-close")).status, 404);

		// an extension that refuses to quit → 500 quit_failed, session stays live
		const stubborn = await openExtension(fix, {
			handler: (command) => (command.type === "quit" ? { ok: false, error: "unknown_command" } : undefined),
		});
		stubborn.send(extensionHello("live-stubborn"));
		stubborn.send(extensionSnapshot("live-stubborn"));
		await waitForSession(fix, "live-stubborn");
		const failed = await fix.api("/api/sessions/live-stubborn/close", { method: "POST", body: {} });
		assert.equal(failed.status, 500);
		assert.equal(failed.json.error, "quit_failed");
		assert.equal((await fix.api("/api/sessions/live-stubborn")).status, 200);
		stubborn.close();
	} finally {
		await fix.cleanup();
	}
});

test("POST /api/sessions/:id/resume-into: switches a live CLI to an on-disk session (handoff) and maps errors", async () => {
	const fix = await startFix({ cliLauncher: makeCliLauncher(), switchTimeoutMs: 500, commandTimeouts: { defaultMs: 250 } });
	try {
		const project = join(fix.env.home, "proj");
		mkdirSync(project, { recursive: true });
		const file = writeSessionFile(fix.env.sessionsDir, {
			id: "hist-target",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "switch to me")],
		});

		// validation + non-live target
		assert.equal((await fix.api("/api/sessions/hist-target/resume-into", { method: "POST", body: {} })).status, 400);
		const notLive = await fix.api("/api/sessions/hist-target/resume-into", { method: "POST", body: { target: "nope" } });
		assert.equal(notLive.status, 409);
		assert.equal(notLive.json.error, "not_live");

		// a live CLI that switches: the old socket closes, the new session says hello with handoff
		let swapper: ExtensionWithCommands;
		swapper = await openExtension(fix, {
			handler: (command) => {
				if (command.type !== "switch_session") return undefined;
				void (async () => {
					swapper.close();
					const next = await openExtension(fix);
					next.send({ ...extensionHello("hist-target", { cwd: realpathSync(project), sessionFile: file }), handoff: { previousSessionId: "cli-live", reason: "resume" } });
					next.send(extensionSnapshot("hist-target", { sessionFile: file }));
				})();
				return { ok: false, error: "disconnected" };
			},
		});
		swapper.send(extensionHello("cli-live", { cwd: realpathSync(project), sessionFile: null }));
		swapper.send(extensionSnapshot("cli-live", { sessionFile: null }));
		await waitForSession(fix, "cli-live");

		const switched = await fix.api("/api/sessions/hist-target/resume-into", { method: "POST", body: { target: "cli-live" } });
		assert.equal(switched.status, 200);
		assert.equal(switched.json.ok, true);
		assert.equal(switched.json.already, false);
		assert.equal(switched.json.session.id, "hist-target");
		const switchFrame = swapper.commands.find((command) => command.type === "switch_session");
		assert.ok(switchFrame);
		assert.equal(switchFrame.file, realpathSync(file));
		const after = await fix.api("/api/sessions");
		assert.deepEqual(after.json.sessions.map((s: any) => s.id), ["hist-target"]);

		// a live CLI that refuses the switch → 500 switch_failed with the extension's message
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-refuse",
			cwd: project,
			entries: [messageEntry("u1", null, "user", "refuse me")],
		});
		const refusing = await openExtension(fix, {
			handler: (command) =>
				command.type === "switch_session"
					? { ok: false, error: "switch_failed", data: { message: "ctx.switchSession threw: boom" } }
					: undefined,
		});
		refusing.send(extensionHello("cli-refuse", { cwd: realpathSync(project), sessionFile: null }));
		refusing.send(extensionSnapshot("cli-refuse", { sessionFile: null }));
		await waitForSession(fix, "cli-refuse");
		const refused = await fix.api("/api/sessions/hist-refuse/resume-into", { method: "POST", body: { target: "cli-refuse" } });
		assert.equal(refused.status, 500);
		assert.equal(refused.json.ok, false);
		assert.equal(refused.json.error, "switch_failed");
		assert.match(refused.json.message, /ctx\.switchSession threw: boom/);
		refusing.close();
	} finally {
		await fix.cleanup();
	}
});

test("removed daemon-side routes stay gone after the CLI launcher routes landed", async () => {
	const fix = await startFix({ cliLauncher: makeCliLauncher() });
	try {
		assert.equal((await fix.api("/api/sessions/new", { method: "POST", body: { cwd: "/tmp" } })).status, 405);
		assert.equal((await fix.api("/api/sessions/abc/resume", { method: "POST", body: {} })).status, 404);
		assert.equal((await fix.api("/api/sessions/abc/stop", { method: "POST", body: {} })).status, 404);
		assert.equal((await fix.api("/api/sessions/abc/prewarm", { method: "POST", body: {} })).status, 404);
		// unknown importable/import subroutes still 404
		assert.equal((await fix.api("/api/cli/extra", { method: "POST", body: {} })).status, 404);
		assert.equal((await fix.api("/api/nope")).status, 404);
	} finally {
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// Response compression (R3)
// ---------------------------------------------------------------------------

/** Like `rawRequest` but keeps the body as bytes (needed to verify gzip). */
function rawBinaryRequest(
	url: string,
	options: { method?: string; headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }> {
	return new Promise((resolvePromise, reject) => {
		const req = httpRequest(url, { method: options.method ?? "GET", headers: options.headers ?? {} }, (res) => {
			const chunks: Buffer[] = [];
			res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
			res.on("end", () => {
				const headers: Record<string, string | string[] | undefined> = {};
				for (const [key, value] of Object.entries(res.headers)) headers[key] = value;
				resolvePromise({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks) });
			});
		});
		req.on("error", reject);
		req.end();
	});
}

test("gzip: JSON + static assets are compressed when negotiated, SSE never is", async () => {
	const bigText = "x".repeat(4096);
	const fix = await startFix({
		prepare: (env) => {
			// A bundle-sized asset in the fake web dir (compressible, > GZIP_MIN_BYTES).
			writeFileSync(join(env.webDir, "assets", "big-bundle.js"), `console.log(${JSON.stringify(bigText)});\n`);
		},
	});
	try {
		// --- static asset -----------------------------------------------------
		const assetPath = `${fix.url}/assets/big-bundle.js`;
		const plain = await rawBinaryRequest(assetPath, { headers: { Cookie: fix.cookie } });
		assert.equal(plain.status, 200);
		assert.equal(plain.headers["content-encoding"], undefined);
		// the identity branch carries Vary too: the response was negotiable
		assert.equal(plain.headers["vary"], "Accept-Encoding");
		assert.equal(Number(plain.headers["content-length"]), plain.body.length);
		assert.match(plain.body.toString("utf8"), /console\.log\(/);

		const zipped = await rawBinaryRequest(assetPath, {
			headers: { Cookie: fix.cookie, "Accept-Encoding": "gzip, deflate" },
		});
		assert.equal(zipped.status, 200);
		assert.equal(zipped.headers["content-encoding"], "gzip");
		assert.equal(zipped.headers["vary"], "Accept-Encoding");
		assert.equal(Number(zipped.headers["content-length"]), zipped.body.length);
		assert.ok(zipped.body.length < plain.body.length, "gzip body must be smaller");
		assert.equal(gunzipSync(zipped.body).toString("utf8"), plain.body.toString("utf8"));

		// HEAD reports the same headers as GET (no body).
		const head = await rawBinaryRequest(assetPath, {
			method: "HEAD",
			headers: { Cookie: fix.cookie, "Accept-Encoding": "gzip" },
		});
		assert.equal(head.status, 200);
		assert.equal(head.headers["content-encoding"], "gzip");
		assert.equal(head.body.length, 0);

		// `gzip;q=0` → identity, still with Vary.
		const refused = await rawBinaryRequest(assetPath, {
			headers: { Cookie: fix.cookie, "Accept-Encoding": "gzip;q=0" },
		});
		assert.equal(refused.headers["content-encoding"], undefined);
		assert.equal(refused.headers["vary"], "Accept-Encoding");
		assert.equal(refused.body.toString("utf8"), plain.body.toString("utf8"));

		// A tiny asset stays uncompressed even when gzip is negotiated.
		const tiny = await rawBinaryRequest(`${fix.url}/assets/app-abc123.js`, {
			headers: { Cookie: fix.cookie, "Accept-Encoding": "gzip" },
		});
		assert.equal(tiny.status, 200);
		assert.equal(tiny.headers["content-encoding"], undefined);

		// --- JSON snapshot ----------------------------------------------------
		const ext = await openExtension(fix);
		ext.send(extensionHello("gz-1"));
		ext.send(
			extensionSnapshot("gz-1", {
				entries: [
					messageEntry("u1", null, "user", "hi"),
					messageEntry("a1", "u1", "assistant", bigText),
				],
				leafId: "a1",
			}),
		);
		await waitForSession(fix, "gz-1");
		const snapshotPath = `${fix.url}/api/sessions/gz-1`;
		const jsonPlain = await rawBinaryRequest(snapshotPath, { headers: { Cookie: fix.cookie } });
		assert.equal(jsonPlain.status, 200);
		assert.equal(jsonPlain.headers["content-encoding"], undefined);
		assert.equal(jsonPlain.headers["vary"], "Accept-Encoding");
		assert.ok(jsonPlain.body.length > 4096);
		const jsonZipped = await rawBinaryRequest(snapshotPath, {
			headers: { Cookie: fix.cookie, "Accept-Encoding": "gzip" },
		});
		assert.equal(jsonZipped.status, 200);
		assert.equal(jsonZipped.headers["content-encoding"], "gzip");
		assert.equal(jsonZipped.headers["vary"], "Accept-Encoding");
		assert.match(String(jsonZipped.headers["content-type"]), /application\/json/);
		assert.ok(jsonZipped.body.length < jsonPlain.body.length);
		assert.deepEqual(JSON.parse(gunzipSync(jsonZipped.body).toString("utf8")), JSON.parse(jsonPlain.body.toString("utf8")));

		// fetch() negotiates and transparently decodes — the normal client path.
		const viaFetch = await fix.api("/api/sessions/gz-1");
		assert.equal(viaFetch.status, 200);
		assert.equal(viaFetch.json.snapshot.entries.length, 2);

		// --- SSE is never compressed -----------------------------------------
		const stream = await SseClient.open(`${fix.url}/api/sessions/gz-1/stream`, {
			headers: { Cookie: fix.cookie, "Accept-Encoding": "gzip" },
		});
		try {
			assert.equal(stream.status, 200);
			assert.match(String(stream.headers["content-type"]), /text\/event-stream/);
			assert.equal(stream.headers["content-encoding"], undefined);
			await stream.waitForEvent("snapshot");
			ext.send({ type: "message_delta", sessionId: "gz-1", delta: "streamed", messageTs: 1, contentIndex: 0, kind: "text" });
			await stream.waitForEvent("event", (event) => event.json?.event?.delta === "streamed");
		} finally {
			stream.close();
			ext.close();
		}
	} finally {
		await fix.cleanup();
	}
});

test("live message_end is capped on the SSE wire and queue frames reach the browser", async () => {
	const fix = await startFix();
	try {
		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }] });
		try {
			ext.send(extensionHello("live-wire"));
			ext.send(extensionSnapshot("live-wire", { queue: { steering: ["already queued"], followUp: [] } }));
			await ext.waitForFrame((f) => f.type === "get_models");

			// the snapshot exposes the queue mirror
			const detail = await fix.api("/api/sessions/live-wire");
			assert.equal(detail.status, 200);
			assert.deepEqual(detail.json.snapshot.queue, { steering: ["already queued"], followUp: [] });

			const sse = await SseClient.open(`${fix.url}/api/sessions/live-wire/stream`, { headers: { Cookie: fix.cookie } });
			try {
				const snapshotFrame = await sse.waitForEvent("snapshot");
				assert.deepEqual(snapshotFrame.json.queue, { steering: ["already queued"], followUp: [] });

				// a huge live toolResult arrives capped + marked, exactly like a snapshot entry
				const huge = `live tool output ${"z".repeat(60 * 1024)}`;
				ext.send({
					type: "message_end",
					sessionId: "live-wire",
					message: { role: "toolResult", toolCallId: "c9", toolName: "bash", content: huge, timestamp: 3 },
				});
				const endFrame = await sse.waitFor(
					(entry) => entry.event === "event" && entry.json?.event?.type === "message_end",
				);
				const event = endFrame.json.event;
				assert.equal(event.truncated, true);
				assert.equal(event.originalBytes, Buffer.byteLength(huge, "utf8"));
				assert.equal(event.keptBytes, 32 * 1024);
				assert.equal(typeof event.entryRef, "string");
				assert.equal(typeof event.message.content, "string");
				assert.equal(event.message.content.length, 32 * 1024);
				assert.ok(huge.startsWith(event.message.content));

				// the browser expands it through the full-entry endpoint → the untruncated text
				const full = await fix.api(`/api/sessions/live-wire/entries/${encodeURIComponent(event.entryRef)}/full`);
				assert.equal(full.status, 200);
				assert.equal(full.json.entry.message.content, huge);
				assert.equal(full.json.entryRef, event.entryRef);

				// queue frames are broadcast to the browser
				ext.send({ type: "queue", sessionId: "live-wire", steering: ["steer one", "steer two"], followUp: ["later"] });
				const queueFrame = await sse.waitFor((entry) => entry.event === "event" && entry.json?.event?.type === "queue");
				assert.deepEqual(queueFrame.json.event, {
					type: "queue",
					sessionId: "live-wire",
					steering: ["steer one", "steer two"],
					followUp: ["later"],
				});
				assert.equal(queueFrame.json.seq, endFrame.json.seq + 1);
				// …and the snapshot endpoint reflects the same mirror
				const afterQueue = await fix.api("/api/sessions/live-wire");
				assert.deepEqual(afterQueue.json.snapshot.queue, {
					steering: ["steer one", "steer two"],
					followUp: ["later"],
				});

				// draining the queue is broadcast too (empty lists = nothing pending)
				ext.send({ type: "queue", sessionId: "live-wire", steering: [], followUp: [] });
				const drained = await sse.waitFor(
					(entry) =>
						entry.event === "event" &&
						entry.json?.event?.type === "queue" &&
						entry.json.event.steering.length === 0,
				);
				assert.deepEqual(drained.json.event.followUp, []);
			} finally {
				sse.close();
			}
		} finally {
			ext.close();
		}
	} finally {
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// Web focus: POST /api/sessions/:id/focus → `web_focus` notifications
// ---------------------------------------------------------------------------

/** Every `web_focus` notification frame this extension connection received. */
function webFocusFrames(client: ExtensionClient): Record<string, unknown>[] {
	return client.frames.filter((frame) => frame.type === "web_focus");
}

test("POST /api/sessions/:id/focus notifies the live extension and degrades safely", async () => {
	const fix = await startFix();
	try {
		const ext = await openExtension(fix);
		ext.send(extensionHello("focus-a"));
		ext.send(extensionSnapshot("focus-a"));
		await ext.waitForFrame((f) => f.type === "get_models");

		const res = await fix.api("/api/sessions/focus-a/focus", { method: "POST" });
		assert.equal(res.status, 200);
		assert.deepEqual(res.json, { ok: true, live: true, notified: true });
		await waitFor(() => webFocusFrames(ext).length === 1);
		// a notification: no `id` (so the extension never answers it) and a boolean
		assert.deepEqual(webFocusFrames(ext)[0], { type: "web_focus", sessionId: "focus-a", focused: true });
		assert.equal(String(webFocusFrames(ext)[0].id), "undefined");

		// only POST is allowed
		const get = await fix.api("/api/sessions/focus-a/focus");
		assert.equal(get.status, 405);
		assert.equal(get.json.error, "method_not_allowed");

		// unknown id → 404 (and the previously focused session is blurred)
		const missing = await fix.api("/api/sessions/nope/focus", { method: "POST" });
		assert.equal(missing.status, 404);
		assert.equal(missing.json.error, "not_found");
		await waitFor(() => webFocusFrames(ext).length === 2);
		assert.deepEqual(webFocusFrames(ext)[1], { type: "web_focus", sessionId: "focus-a", focused: false });

		// unauthenticated → 401 like every other /api/sessions route
		const anonymous = await httpJson(`${fix.url}/api/sessions/focus-a/focus`, { method: "POST" });
		assert.equal(anonymous.status, 401);
	} finally {
		await fix.cleanup();
	}
});

test("POST /api/sessions/:id/focus: A→B blur-then-focus order and same-session dedupe", async () => {
	const fix = await startFix();
	try {
		const extA = await openExtension(fix);
		extA.send(extensionHello("focus-a"));
		extA.send(extensionSnapshot("focus-a"));
		await extA.waitForFrame((f) => f.type === "get_models");
		const extB = await openExtension(fix);
		extB.send(extensionHello("focus-b"));
		extB.send(extensionSnapshot("focus-b"));
		await extB.waitForFrame((f) => f.type === "get_models");

		assert.equal((await fix.api("/api/sessions/focus-a/focus", { method: "POST" })).status, 200);
		await waitFor(() => webFocusFrames(extA).length === 1);

		const move = await fix.api("/api/sessions/focus-b/focus", { method: "POST" });
		assert.equal(move.status, 200);
		assert.deepEqual(move.json, { ok: true, live: true, notified: true });
		await waitFor(() => webFocusFrames(extB).length === 1);
		// order across the two connections: A was blurred before B was focused
		assert.deepEqual(webFocusFrames(extA), [
			{ type: "web_focus", sessionId: "focus-a", focused: true },
			{ type: "web_focus", sessionId: "focus-a", focused: false },
		]);
		assert.deepEqual(webFocusFrames(extB), [{ type: "web_focus", sessionId: "focus-b", focused: true }]);

		// same session within the dedupe window: ok, but no additional frame
		const again = await fix.api("/api/sessions/focus-b/focus", { method: "POST" });
		assert.equal(again.status, 200);
		assert.equal(again.json.ok, true);
		assert.equal(again.json.live, true);
		assert.equal(again.json.notified, false);
		await new Promise((resolvePromise) => setTimeout(resolvePromise, 120));
		assert.equal(webFocusFrames(extB).length, 1);
	} finally {
		await fix.cleanup();
	}
});
