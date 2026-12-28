import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { startDaemon, AlreadyRunningError, type DaemonOptions, type RunningDaemon } from "../src/daemon.ts";
import { connectExtensionClient, extractCookie, httpJson, makeTempDir, messageEntry, rawRequest, removeDir, SseClient, startFakePanelServer, waitFor, writeFakePi, writeSessionFile, type ExtensionClient, type TestEnv } from "./helpers.ts";
import { makeTestEnv } from "./helpers.ts";
import { isProcessAlive as isAlive } from "../src/lock.ts";

const PASSWORD = "test-password";

interface DaemonFix {
	env: TestEnv;
	daemon: RunningDaemon;
	piBin: string;
	piLog: string;
	cookie: string;
	url: string;
	api(path: string, options?: Parameters<typeof httpJson>[1]): Promise<Awaited<ReturnType<typeof httpJson>>>;
	connect(): Promise<ExtensionClient>;
	cleanup(): Promise<void>;
}

async function startFix(
	options: Partial<DaemonOptions> & { withWeb?: boolean; password?: string | null } = {},
): Promise<DaemonFix> {
	const env = makeTestEnv({ withWeb: options.withWeb !== false });
	const piBin = writeFakePi(env.root);
	const piLog = join(env.root, "pi-commands.log");
	const daemonEnv: Record<string, string> = {
		...env.env,
		FAKE_PI_SESSION_DIR: env.sessionsDir,
		FAKE_PI_LOG: piLog,
	};
	const password = options.password === undefined ? PASSWORD : options.password;
	const daemon = await startDaemon({
		env: daemonEnv,
		dataDir: env.dataDir,
		socketPath: env.socketPath,
		port: 0,
		host: "127.0.0.1",
		webDir: env.webDir,
		password,
		silent: true,
		piBin,
		heartbeatMs: 120,
		commandTimeouts: { defaultMs: 250, compactMs: 600, modelsMs: 200 },
		rescanIntervalMs: 80,
		descriptorTtlMs: 4000,
		...options,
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
		piBin,
		piLog,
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
			["GET", "/api/panels"],
			["GET", "/api/sessions/abc"],
			["POST", "/api/sessions/new"],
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
		const badOrigin = await rawRequest(`${fix.url}/api/sessions/new`, {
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
		const badJsonBody = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: "" } });
		assert.equal(badJsonBody.status, 400);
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
		// history file for the session id that will also be live (dedup) + an unrelated one
		writeSessionFile(fix.env.sessionsDir, {
			id: "live-1",
			cwd: "/work/live-1",
			createdAt: "2025-01-01T00:00:00.000Z",
			entries: [messageEntry("old", null, "user", "old on disk", "2025-01-01T00:00:05.000Z")],
		});
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-only",
			cwd: "/work/hist",
			createdAt: "2025-01-01T00:00:00.000Z",
			entries: [messageEntry("h1", null, "user", "history only", "2025-01-01T00:00:05.000Z")],
		});

		// live-1 history only before the extension connects
		let list = await fix.api("/api/sessions");
		assert.equal(list.status, 200);
		const before = list.json.sessions.find((s: any) => s.id === "live-1");
		assert.equal(before.source, "history");

		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }, { provider: "openai", id: "gpt-4o" }] });
		ext.send(extensionHello("live-1", { title: "Live session" }));
		ext.send(extensionSnapshot("live-1", { title: "Live session" }));

		await ext.waitForFrame((f) => f.type === "get_models");
		list = await fix.api("/api/sessions");
		const summaries = list.json.sessions as any[];
		assert.deepEqual(summaries.map((s) => s.id), ["live-1", "hist-only"]);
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
		const histSummary = summaries[1];
		assert.equal(histSummary.source, "history");
		assert.equal(histSummary.live, false);
		assert.equal(histSummary.state, "offline");
		assert.equal(histSummary.owner, null);
		assert.equal(histSummary.title, "history only");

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
		assert.deepEqual(snapshot.pendingUiPrompts, []);
		assert.deepEqual(snapshot.models, [{ provider: "anthropic", id: "claude-x" }, { provider: "openai", id: "gpt-4o" }]);

		// models shorthand
		const modelsRes = await fix.api("/api/sessions/live-1/models");
		assert.deepEqual(modelsRes.json, { models: [{ provider: "anthropic", id: "claude-x" }, { provider: "openai", id: "gpt-4o" }] });

		// history detail
		const histDetail = await fix.api("/api/sessions/hist-only");
		assert.equal(histDetail.json.session.source, "history");
		assert.equal(histDetail.json.snapshot.seq, 1);
		assert.equal(histDetail.json.snapshot.entries.length, 1);
		assert.equal(histDetail.json.snapshot.models.length, 0);
		const missingDetail = await fix.api("/api/sessions/does-not-exist");
		assert.equal(missingDetail.status, 404);
		assert.deepEqual(missingDetail.json, { ok: false, error: "not_found" });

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

			// ui_prompt lands in the snapshot; ui_prompt_result is forwarded to the extension
			ext.send({ type: "ui_prompt", sessionId: "live-1", requestId: "req-1", kind: "select", title: "Pick", options: ["A", "B"], timeoutMs: 60000 });
			const uiEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "ui_prompt");
			assert.equal(uiEv.json.event.requestId, "req-1");
			assert.deepEqual(uiEv.json.event.options, ["A", "B"]);
			const pendingSnap = (await fix.api("/api/sessions/live-1")).json.snapshot;
			assert.equal(pendingSnap.pendingUiPrompts.length, 1);
			assert.deepEqual(pendingSnap.pendingUiPrompts[0], { requestId: "req-1", kind: "select", title: "Pick", options: ["A", "B"], timeoutMs: 60000 });

			const uiResult = await fix.api("/api/sessions/live-1/command", { method: "POST", body: { command: "ui_prompt_result", requestId: "req-1", outcome: { answered: true, value: "B" } } });
			assert.deepEqual(uiResult.json, { ok: true });
			const uiCmd = ext.commands.find((c) => c.type === "ui_prompt_result") as any;
			assert.equal(uiCmd.requestId, "req-1");
			assert.deepEqual(uiCmd.outcome, { answered: true, value: "B" });
			ext.send({ type: "ui_prompt_settled", sessionId: "live-1", requestId: "req-1", outcome: { answered: true, value: "B" }, source: "web" });
			await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "ui_prompt_settled");

			// commands: prompt round-trip
			const promptRes = await fix.api("/api/sessions/live-1/command", { method: "POST", body: { command: "prompt", text: "do it", deliverAs: "followUp" } });
			assert.deepEqual(promptRes.json, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
			const promptCmd = ext.commands.find((c) => c.type === "prompt") as any;
			assert.equal(promptCmd.text, "do it");
			assert.equal(promptCmd.deliverAs, "followUp");
			assert.equal(promptCmd.sessionId, "live-1");

			// history session: abort/ping/ui_prompt_result → 409 not_live; read-only commands work
			const notLive = await fix.api("/api/sessions/hist-only/command", { method: "POST", body: { command: "abort" } });
			assert.equal(notLive.status, 409);
			assert.deepEqual(notLive.json, { ok: false, error: "not_live" });
			const notLiveUi = await fix.api("/api/sessions/hist-only/command", { method: "POST", body: { command: "ui_prompt_result", requestId: "r1", outcome: { answered: true } } });
			assert.equal(notLiveUi.status, 409);
			assert.deepEqual(notLiveUi.json, { ok: false, error: "not_live" });
			const historySnap = await fix.api("/api/sessions/hist-only/command", { method: "POST", body: { command: "get_snapshot" } });
			assert.deepEqual(historySnap.json, { ok: true });
			const historyModels = await fix.api("/api/sessions/hist-only/command", { method: "POST", body: { command: "get_models" } });
			assert.deepEqual(historyModels.json, { ok: true, data: { models: [] } });
			const historyCommands = await fix.api("/api/sessions/hist-only/command", { method: "POST", body: { command: "get_commands" } });
			assert.deepEqual(historyCommands.json, { ok: true, data: { commands: [] } });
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

		// handoff: new session replaces old → old subscribers get session offline + handoff, stream closes
		const oldSse = await SseClient.open(`${fix.url}/api/sessions/live-1/stream`, { headers: { Cookie: fix.cookie } });
		const oldSnap = await oldSse.waitForEvent("snapshot");
		assert.equal(oldSnap.json.id, "live-1");
		const ext3 = await openExtension(fix);
		ext3.send({ ...extensionHello("live-2"), handoff: { previousSessionId: "live-1", reason: "new" } });
		ext3.send(extensionSnapshot("live-2"));
		const handoffEv = await oldSse.waitForEvent("handoff");
		assert.deepEqual(handoffEv.json, { previousSessionId: "live-1", sessionId: "live-2", reason: "new" });
		const offlineEv = await oldSse.waitForEvent("session", (e) => e.json.state === "offline");
		assert.equal(offlineEv.json.source, "history");
		await waitFor(() => oldSse.ended, 2000);
		oldSse.close();
		// old session is now history (file exists on disk) and new session is live
		const afterHandoff = await fix.api("/api/sessions");
		const oldSummary = afterHandoff.json.sessions.find((s: any) => s.id === "live-1");
		assert.equal(oldSummary.source, "history");
		const newSummary = afterHandoff.json.sessions.find((s: any) => s.id === "live-2");
		assert.equal(newSummary.source, "live");
		// extension disconnect → history/offline
		ext2.close();
		ext3.close();
		await waitFor(() => ext3.closed);
		const finalList = await fix.api("/api/sessions");
		// live-2 never wrote a session file, so it disappears; live-1 stays as history
		assert.equal(finalList.json.sessions.some((s: any) => s.id === "live-2"), false);
		assert.equal(finalList.json.sessions.find((s: any) => s.id === "live-1").source, "history");
		const goneDetail = await fix.api("/api/sessions/live-2");
		assert.equal(goneDetail.status, 404);
	} finally {
		await fix.cleanup();
	}
});

test("SSE on a history session streams snapshot, session and pings; unknown session 404 before headers", async () => {
	const fix = await startFix();
	try {
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-stream",
			cwd: "/work/hist",
			entries: [
				messageEntry("a1", null, "user", "one"),
				messageEntry("a2", "a1", "assistant", "two"),
				messageEntry("b1", "a2", "user", "active branch"),
			],
		});
		const notFound = await rawRequest(`${fix.url}/api/sessions/nope/stream`, { headers: { Cookie: fix.cookie } });
		assert.equal(notFound.status, 404);
		assert.deepEqual(notFound.json, { ok: false, error: "not_found" });

		const sse = await SseClient.open(`${fix.url}/api/sessions/hist-stream/stream`, { headers: { Cookie: fix.cookie } });
		try {
			assert.equal(sse.status, 200);
			const snap = await sse.waitForEvent("snapshot");
			assert.equal(snap.json.source, "history");
			assert.equal(snap.json.state, "offline");
			assert.equal(snap.json.live, false);
			assert.equal(snap.json.seq, 1);
			assert.deepEqual(snap.json.entries.map((e: any) => e.id), ["a1", "a2", "b1"]);
			const sess = await sse.waitForEvent("session");
			assert.equal(sess.json.id, "hist-stream");
			await sse.waitForEvent("ping", () => true, 2000);
		} finally {
			sse.close();
		}
	} finally {
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// Daemon-owned rpc sessions via fake pi
// ---------------------------------------------------------------------------

test("daemon-owned rpc session: new, SSE events, commands, ui_prompt, new_session, stop, resume", async () => {
	const fix = await startFix();
	try {
		// new session
		const created = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: fix.env.root } });
		assert.equal(created.status, 201);
		assert.equal(created.json.ok, true);
		const id = created.json.id as string;
		assert.ok(id.startsWith("fake-"), `id=${id}`);

		const list = await fix.api("/api/sessions");
		const summary = list.json.sessions.find((s: any) => s.id === id);
		assert.equal(summary.source, "daemon");
		assert.equal(summary.owner, "daemon");
		assert.equal(summary.live, true);
		assert.equal(summary.state, "idle");
		assert.deepEqual(summary.model, { provider: "fake", id: "fake-model" });
		assert.equal(summary.thinkingLevel, "medium");
		assert.equal(typeof summary.pid, "number");
		assert.equal(isAlive(summary.pid), true);

		const detail = await fix.api(`/api/sessions/${id}`);
		assert.equal(detail.json.snapshot.source, "daemon");
		assert.equal(detail.json.snapshot.seq, 1);
		assert.deepEqual(detail.json.snapshot.entries, []);
		assert.deepEqual(detail.json.snapshot.models, [{ provider: "fake", id: "fake-model" }, { provider: "fake", id: "fake-other" }]);
		const modelsRes = await fix.api(`/api/sessions/${id}/models`);
		assert.deepEqual(modelsRes.json.models, [{ provider: "fake", id: "fake-model" }, { provider: "fake", id: "fake-other" }]);

		// SSE stream for the daemon session
		let newId = "";
		const sse = await SseClient.open(`${fix.url}/api/sessions/${id}/stream`, { headers: { Cookie: fix.cookie } });
		try {
			const snap = await sse.waitForEvent("snapshot");
			assert.equal(snap.json.id, id);
			assert.equal(snap.json.seq, 1);

			// prompt with tool events
			const promptRes = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "prompt", text: "/fake-tools" } });
			assert.deepEqual(promptRes.json, { ok: true, data: { disposition: "dispatched_unconfirmed" } });

			const liveEvents = () =>
				sse.events.filter((e) => e.event === "event").map((e) => ({ id: e.id, seq: e.json.seq, event: e.json.event }));
			await waitFor(() => liveEvents().some((e) => e.event.type === "state" && e.event.state === "idle" && e.seq > 1), 4000);
			const events = liveEvents();
			const types = events.map((e) => e.event.type);
			assert.equal(types[0], "state");
			assert.equal(events[0].event.state, "busy");
			assert.ok(types.includes("tool_start"));
			assert.ok(types.includes("tool_update"));
			assert.ok(types.includes("tool_end"));
			assert.ok(types.includes("message_delta"));
			assert.equal(types.filter((t) => t === "message_end").length, 2);
			assert.equal(types[types.length - 1], "state");
			assert.equal(events[events.length - 1].event.state, "idle");
			// ids/seq monotonically increasing and > initial snapshot seq
			for (let i = 0; i < events.length; i += 1) {
				assert.equal(events[i].id, String(events[i].seq));
				assert.ok(events[i].seq > 1);
				if (i > 0) assert.ok(events[i].seq > events[i - 1].seq);
			}
			const eventTypes = events.filter((e) => e.event.type === "tool_end")[0];
			assert.equal(eventTypes.event.durationMs, 42);
			const deltas = events.filter((e) => e.event.type === "message_delta");
			assert.ok(deltas.some((d) => d.event.kind === "thinking" && d.event.delta === "hmm"));
			assert.ok(deltas.some((d) => d.event.kind === "text" && d.event.delta === "hello "));

			// snapshot now includes the messages (authoritative get_entries refresh)
			let afterDetail: Awaited<ReturnType<typeof fix.api>> | null = null;
			await waitForAsync(async () => {
				afterDetail = await fix.api(`/api/sessions/${id}`);
				return (afterDetail.json.snapshot.entries as unknown[]).length >= 2;
			}, 3000);
			assert.ok(afterDetail!.json.snapshot.entries.length >= 2);
			assert.equal(afterDetail!.json.session.messageCount, 2);

			// set_model ok/not_found, set_thinking
			const badModel = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "set_model", provider: "fake", modelId: "nope" } });
			assert.deepEqual(badModel.json, { ok: false, error: "not_found" });
			const goodModel = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "set_model", provider: "fake", modelId: "fake-other" } });
			assert.deepEqual(goodModel.json, { ok: true });
			const think = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "set_thinking", level: "high" } });
			assert.deepEqual(think.json, { ok: true });
			await waitFor(() => sse.events.some((e) => e.event === "event" && e.json.event.type === "state" && e.json.event.thinkingLevel === "high"), 2000);

			// ui prompt round trip
			const uiPromptRes = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "prompt", text: "/fake-ui" } });
			assert.equal(uiPromptRes.json.ok, true);
			const uiEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "ui_prompt", 3000);
			assert.equal(uiEv.json.event.requestId, "ui-1");
			assert.equal(uiEv.json.event.kind, "confirm");
			assert.equal(uiEv.json.event.title, "Proceed?");
			const pendingDetail = await fix.api(`/api/sessions/${id}`);
			assert.equal(pendingDetail.json.snapshot.pendingUiPrompts.length, 1);
			const uiForward = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "ui_prompt_result", requestId: "ui-1", outcome: { answered: true, confirmed: true } } });
			assert.deepEqual(uiForward.json, { ok: true });
			await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "ui_prompt_settled", 3000);
			await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "message_end" && e.json.event.message?.role === "assistant", 3000);
			const echoed = sse.events
				.filter((e) => e.event === "event" && e.json?.event?.type === "message_end" && e.json.event.message?.role === "assistant")
				.at(-1)!.json.event.message;
			assert.equal(echoed.content[0].text, 'ui-response:{"type":"extension_ui_response","id":"ui-1","confirmed":true}');
			await waitFor(() => {
				const list = sse.events.filter((e) => e.event === "event" && e.json?.event?.type === "state");
				return list.at(-1)?.json.event.state === "idle";
			}, 3000);

			// compact + get_snapshot command
			const compact = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "compact", customInstructions: "keep it short" } });
			assert.deepEqual(compact.json, { ok: true });
			const snapshotCmd = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "get_snapshot" } });
			assert.deepEqual(snapshotCmd.json, { ok: true });

			// new_session: result reports the new id, old stream closes with offline summary
			const newRes = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "new_session" } });
			assert.equal(newRes.json.ok, true);
			assert.equal(newRes.json.data.cancelled, false);
			newId = newRes.json.data.id as string;
			assert.notEqual(newId, id);
			const closedSession = await sse.waitForEvent("session", (e) => e.json.state === "offline", 3000);
			assert.equal(closedSession.json.id, id);
			await waitFor(() => sse.ended, 2000);
			const newDetail = await fix.api(`/api/sessions/${newId}`);
			assert.equal(newDetail.status, 200);
			assert.equal(newDetail.json.session.source, "daemon");
			assert.equal(newDetail.json.session.id, newId);
			assert.deepEqual(newDetail.json.snapshot.entries, []);
		} finally {
			sse.close();
		}

		// stop the new session → becomes history (fake pi wrote a session file)
		const stopped = await fix.api(`/api/sessions/${newId}/stop`, { method: "POST", body: {} });
		assert.deepEqual(stopped.json, { ok: true });
		await new Promise((r) => setTimeout(r, 100));
		const afterStop = await fix.api(`/api/sessions/${newId}`);
		assert.equal(afterStop.status, 200);
		assert.equal(afterStop.json.session.source, "history");
		assert.equal(afterStop.json.session.live, false);
		assert.equal(afterStop.json.session.state, "offline");
		// second stop → not_daemon_owned (now history)
		const stopAgain = await fix.api(`/api/sessions/${newId}/stop`, { method: "POST", body: {} });
		assert.equal(stopAgain.status, 409);
		assert.deepEqual(stopAgain.json, { ok: false, error: "not_daemon_owned" });
		// stop unknown → 404
		const stopUnknown = await fix.api(`/api/sessions/ghost/stop`, { method: "POST", body: {} });
		assert.equal(stopUnknown.status, 404);

		// resume a history session
		const histFile = writeSessionFile(fix.env.sessionsDir, {
			id: "hist-resume-1",
			cwd: fix.env.root,
			entries: [
				messageEntry("h1", null, "user", "resume me", "2025-01-02T03:05:00.000Z"),
				messageEntry("h2", "h1", "assistant", "resumed reply", "2025-01-02T03:05:10.000Z"),
			],
		});
		assert.ok(histFile.length > 0);
		const resume = await fix.api("/api/sessions/hist-resume-1/resume", { method: "POST", body: {} });
		assert.equal(resume.status, 200);
		assert.deepEqual(resume.json, { ok: true, id: "hist-resume-1" });
		const resumedDetail = await fix.api("/api/sessions/hist-resume-1");
		assert.equal(resumedDetail.json.session.source, "daemon");
		assert.equal(resumedDetail.json.session.owner, "daemon");
		assert.equal(resumedDetail.json.snapshot.entries.length, 2);
		// resume while live → 409 already_live
		const resumeAgain = await fix.api("/api/sessions/hist-resume-1/resume", { method: "POST", body: {} });
		assert.equal(resumeAgain.status, 409);
		assert.deepEqual(resumeAgain.json, { ok: false, error: "already_live" });
		// resume unknown → 404
		const resumeMissing = await fix.api("/api/sessions/never-seen/resume", { method: "POST", body: {} });
		assert.equal(resumeMissing.status, 404);
		// prompt the resumed session works
		const resumedSse = await SseClient.open(`${fix.url}/api/sessions/hist-resume-1/stream`, { headers: { Cookie: fix.cookie } });
		try {
			await resumedSse.waitForEvent("snapshot");
			const promptResumed = await fix.api("/api/sessions/hist-resume-1/command", { method: "POST", body: { command: "prompt", text: "after resume" } });
			assert.equal(promptResumed.json.ok, true);
			await resumedSse.waitFor((e) => e.event === "event" && e.json?.event?.type === "message_end" && String(e.json.event.message?.content?.[0]?.text ?? e.json.event.message?.content).includes("echo: after resume"), 4000);
		} finally {
			resumedSse.close();
		}
		// stop resumed session
		const stopResumed = await fix.api("/api/sessions/hist-resume-1/stop", { method: "POST", body: {} });
		assert.deepEqual(stopResumed.json, { ok: true });
		await new Promise((r) => setTimeout(r, 100));
		const finalState = await fix.api("/api/sessions/hist-resume-1");
		assert.equal(finalState.json.session.source, "history");

		// new session with invalid cwd → 400
		const badCwd = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: "/definitely/not/a/dir" } });
		assert.equal(badCwd.status, 400);
		assert.equal(badCwd.json.error, "invalid_cwd");

		// spawn failure (bad pi binary) → 500 spawn_failed
		const fixBad = await startFix({ piBin: join(fix.env.root, "no-such-pi") });
		try {
			const failed = await fixBad.api("/api/sessions/new", { method: "POST", body: { cwd: fix.env.root } });
			assert.equal(failed.status, 500);
			assert.equal(failed.json.error, "spawn_failed");
		} finally {
			await fixBad.cleanup();
		}
	} finally {
		await fix.cleanup();
	}
});

test("daemon session becomes offline when the rpc child dies unexpectedly", async () => {
	const fix = await startFix();
	try {
		const created = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: fix.env.root } });
		const id = created.json.id as string;
		const sse = await SseClient.open(`${fix.url}/api/sessions/${id}/stream`, { headers: { Cookie: fix.cookie } });
		try {
			await sse.waitForEvent("snapshot");
			const summary = (await fix.api(`/api/sessions/${id}`)).json.session;
			process.kill(summary.pid, "SIGKILL");
			const offlineEv = await sse.waitForEvent("session", (e) => e.json.state === "offline", 3000);
			assert.equal(offlineEv.json.id, id);
			assert.equal(offlineEv.json.live, false);
			await waitFor(() => sse.ended, 2000);
		} finally {
			sse.close();
		}
		// session file exists (fake pi wrote header) → history
		const after = await fix.api(`/api/sessions/${id}`);
		assert.equal(after.status, 200);
		assert.equal(after.json.session.source, "history");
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
// Panels over HTTP
// ---------------------------------------------------------------------------

test("panels HTTP API: list, SSE stream (panel + cached/live frames), actions, errors", async () => {
	const fix = await startFix();
	const panel = await startFakePanelServer(fix.env.panelsDir, { defaultWidth: 36 });
	try {
		// wait for discovery + hello_ok
		let panels: any = null;
		await waitForAsync(async () => {
			const res = await fix.api("/api/panels");
			panels = res.json;
			return res.status === 200 && panels.panels.length === 1 && panels.panels[0].available === true;
		}, 4000);
		assert.equal(panels.panels[0].descriptor.id, "pi-panel.sidebar");
		assert.equal(panels.panels[0].descriptor.title, "Agents");
		assert.equal(panels.panels[0].descriptor.defaultWidth, 36);
		assert.equal(panels.panels[0].error, undefined);
		await waitFor(() => panel.hellos.length >= 1, 2000);
		assert.equal(panel.hellos[0].width, 36);
		assert.equal(panel.hellos[0].color, false);

		// unknown panel stream → 404 JSON before SSE headers
		const missingStream = await rawRequest(`${fix.url}/api/panels/nope/stream`, { headers: { Cookie: fix.cookie } });
		assert.equal(missingStream.status, 404);
		assert.deepEqual(missingStream.json, { ok: false, error: "panel_not_found" });

		const sse = await SseClient.open(`${fix.url}/api/panels/pi-panel.sidebar/stream`, { headers: { Cookie: fix.cookie } });
		try {
			assert.equal(sse.status, 200);
			const panelEv = await sse.waitForEvent("panel");
			assert.deepEqual(panelEv.json, { id: "pi-panel.sidebar", title: "Agents", available: true });
			const frameEv = await sse.waitForEvent("frame");
			assert.equal(frameEv.json.rows.length, 2);
			assert.equal(frameEv.json.hits[0].kind, "toggle");
			assert.equal(frameEv.json.agents[0].agentId, "sess-1");

			panel.sendFrame({ seq: 2, totalRows: 1, rows: [{ text: "New row" }], hits: [], agents: [] });
			const frame2 = await sse.waitForEvent("frame", (e) => e.json?.seq === 2, 2000);
			assert.equal(frame2.json.rows[0].text, "New row");
			await sse.waitForEvent("ping", () => true, 2000);
		} finally {
			sse.close();
		}

		// actions forward to the panel UDS
		const resize = await fix.api("/api/panels/pi-panel.sidebar/action", { method: "POST", body: { t: "resize", width: 50 } });
		assert.deepEqual(resize.json, { ok: true });
		const toggle = await fix.api("/api/panels/pi-panel.sidebar/action", { method: "POST", body: { t: "toggle", agentId: "sess-1" } });
		assert.deepEqual(toggle.json, { ok: true });
		const ping = await fix.api("/api/panels/pi-panel.sidebar/action", { method: "POST", body: { t: "ping" } });
		assert.deepEqual(ping.json, { ok: true });
		await waitFor(() => panel.messages.some((m) => m.t === "resize" && m.width === 50), 2000);
		assert.ok(panel.messages.some((m) => m.t === "toggle" && m.agentId === "sess-1"));
		assert.ok(panel.messages.some((m) => m.t === "ping"));

		const unknownAction = await fix.api("/api/panels/nope/action", { method: "POST", body: { t: "ping" } });
		assert.equal(unknownAction.status, 404);
		assert.equal(unknownAction.json.error, "panel_not_found");
		const badAction = await fix.api("/api/panels/pi-panel.sidebar/action", { method: "POST", body: { t: "resize", width: 1 } });
		assert.equal(badAction.status, 400);
		assert.equal(badAction.json.error, "invalid_action");
		const badBody = await fix.api("/api/panels/pi-panel.sidebar/action", { method: "POST", body: { t: "explode" } });
		assert.equal(badBody.status, 400);

		// remove descriptor → panel list empty; stream receives unavailable panel event
		const sse2 = await SseClient.open(`${fix.url}/api/panels/pi-panel.sidebar/stream`, { headers: { Cookie: fix.cookie } });
		try {
			await sse2.waitForEvent("panel");
			panel.cleanup();
			const gone = await sse2.waitForEvent("panel", (e) => e.json.available === false, 3000);
			assert.equal(gone.json.id, "pi-panel.sidebar");
			await waitForAsync(async () => (await fix.api("/api/panels")).json.panels.length === 0, 3000);
		} finally {
			sse2.close();
		}
	} finally {
		await panel.close().catch(() => {});
		await fix.cleanup();
	}
});

test("panels HTTP: unavailable panel action returns 502; stale descriptors are not listed", async () => {
	const fix = await startFix();
	const silent = await startFakePanelServer(fix.env.panelsDir, { id: "pi-panel.silent", title: "Silent", silent: true });
	try {
		await waitForAsync(async () => {
			const res = await fix.api("/api/panels");
			return res.json.panels.length === 1;
		}, 4000);
		const list = await fix.api("/api/panels");
		assert.equal(list.json.panels[0].available, false);
		const action = await fix.api("/api/panels/pi-panel.silent/action", { method: "POST", body: { t: "ping" } });
		assert.equal(action.status, 502);
		assert.deepEqual(action.json, { ok: false, error: "panel_unavailable" });
		// stale descriptor written later is ignored by the rescan
		writeFileSync(
			join(fix.env.panelsDir, "pi-panel.stale.json"),
			JSON.stringify({
				proto: 1,
				id: "pi-panel.stale",
				title: "Stale",
				provider: "pi-panel",
				panelProto: "pi-panel/sidebar@1",
				transport: { kind: "uds-ndjson", path: silent.socketPath },
				pid: process.pid,
				updatedAt: Date.now() - 300_000,
			}),
		);
		await new Promise((r) => setTimeout(r, 250));
		const list2 = await fix.api("/api/panels");
		assert.equal(list2.json.panels.some((p: any) => p.descriptor.id === "pi-panel.stale"), false);
	} finally {
		await silent.close().catch(() => {});
		await fix.cleanup();
	}
});

// ---------------------------------------------------------------------------
// Single instance + graceful shutdown
// ---------------------------------------------------------------------------

test("single-instance lock rejects a second daemon; shutdown cleans files and stops children", async () => {
	const fix = await startFix();
	let childPid: number | null = null;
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
					env: { ...fix.env.env, FAKE_PI_SESSION_DIR: fix.env.sessionsDir, FAKE_PI_LOG: fix.piLog },
					dataDir: fix.env.dataDir,
					socketPath: fix.env.socketPath,
					port: 0,
					webDir: fix.env.webDir,
					password: PASSWORD,
					silent: true,
				}),
			(error: unknown) => error instanceof AlreadyRunningError,
		);

		// start a daemon-owned rpc child, then shut the daemon down
		const created = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: fix.env.root } });
		const id = created.json.id;
		const summary = (await fix.api(`/api/sessions/${id}`)).json.session;
		childPid = summary.pid;
		assert.ok(childPid && isAlive(childPid));

		await fix.daemon.close();
		await waitFor(() => !isAlive(childPid as number), 4000);
		assert.equal(existsSync(fix.env.socketPath), false);
		assert.equal(existsSync(join(fix.env.dataDir, "pi-web.pid")), false);
		assert.equal(existsSync(join(fix.env.root, "run", "server.lock")), false);
		// idempotent close
		await fix.daemon.close();
	} finally {
		if (childPid && isAlive(childPid)) {
			try {
				process.kill(childPid, "SIGKILL");
			} catch {
				// ignore
			}
		}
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
// P1: UI surfaces, commands endpoint, auto-resume, prewarm, idle auto-stop
// ---------------------------------------------------------------------------

const EMPTY_UI = { statuses: {}, widgets: [], header: null, footer: null, windowTitle: null };

test("P1: extension UI surface events broadcast as named SSE frames, snapshot.ui, commands endpoint", async () => {
	const fix = await startFix();
	try {
		const file = writeSessionFile(fix.env.sessionsDir, {
			id: "ui-http",
			cwd: "/work/ui-http",
			entries: [messageEntry("u1", null, "user", "surface test")],
		});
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
		ext.send(extensionHello("ui-http", { sessionFile: file }));
		ext.send(
			extensionSnapshot("ui-http", {
				sessionFile: file,
				ui: {
					statuses: { build: "ok" },
					widgets: [{ key: "w1", placement: "aboveEditor", lines: ["l1"] }],
					header: ["HTop"],
					footer: ["FBottom"],
					windowTitle: "Win 1",
				},
			}),
		);
		await ext.waitForFrame((f) => f.type === "get_models");

		// REST snapshot includes ui
		let detail = await fix.api("/api/sessions/ui-http");
		assert.deepEqual(detail.json.snapshot.ui, {
			statuses: { build: "ok" },
			widgets: [{ key: "w1", placement: "aboveEditor", lines: ["l1"] }],
			header: ["HTop"],
			footer: ["FBottom"],
			windowTitle: "Win 1",
		});

		// history sessions have empty surfaces + empty command list
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-ui",
			cwd: "/work/hist-ui",
			entries: [messageEntry("h1", null, "user", "h")],
		});
		const histDetail = await fix.api("/api/sessions/hist-ui");
		assert.deepEqual(histDetail.json.snapshot.ui, EMPTY_UI);
		const histCommands = await fix.api("/api/sessions/hist-ui/commands");
		assert.equal(histCommands.status, 200);
		assert.deepEqual(histCommands.json, { commands: [] });

		// SSE: initial snapshot carries ui; live events arrive as named `event` frames with seq
		const sse = await SseClient.open(`${fix.url}/api/sessions/ui-http/stream`, { headers: { Cookie: fix.cookie } });
		try {
			const snap = await sse.waitForEvent("snapshot");
			assert.equal(snap.json.ui.windowTitle, "Win 1");
			ext.send({ type: "notice", sessionId: "ui-http", level: "warning", message: "watch out" });
			ext.send({ type: "status", sessionId: "ui-http", key: "build", text: "running" });
			ext.send({ type: "status", sessionId: "ui-http", key: "build", text: null });
			ext.send({ type: "widget", sessionId: "ui-http", key: "w2", placement: "belowEditor", lines: ["x", "y"] });
			ext.send({ type: "widget", sessionId: "ui-http", key: "w1", placement: "aboveEditor", lines: null });
			ext.send({ type: "header", sessionId: "ui-http", lines: null });
			ext.send({ type: "footer", sessionId: "ui-http", lines: ["F2"] });
			ext.send({ type: "window_title", sessionId: "ui-http", title: "Win 2" });
			ext.send({ type: "editor_text", sessionId: "ui-http", text: "abc", mode: "set" });
			const noticeEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "notice");
			assert.deepEqual(noticeEv.json.event, { type: "notice", sessionId: "ui-http", level: "warning", message: "watch out" });
			assert.equal(noticeEv.id, String(noticeEv.json.seq));
			const statusEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "status" && e.json.event.text === null);
			assert.equal(statusEv.json.event.key, "build");
			const widgetEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "widget" && e.json.event.key === "w2");
			assert.equal(widgetEv.json.event.placement, "belowEditor");
			const titleEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "window_title");
			assert.equal(titleEv.json.event.title, "Win 2");
			const editorEv = await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "editor_text");
			assert.deepEqual(editorEv.json.event, { type: "editor_text", sessionId: "ui-http", text: "abc", mode: "set" });
			await sse.waitFor((e) => e.event === "event" && e.json?.event?.type === "footer" && Array.isArray(e.json.event.lines));

			// tracked state after live events (notice/editor_text not persisted)
			detail = await fix.api("/api/sessions/ui-http");
			assert.deepEqual(detail.json.snapshot.ui, {
				statuses: {},
				widgets: [{ key: "w2", placement: "belowEditor", lines: ["x", "y"] }],
				header: null,
				footer: ["F2"],
				windowTitle: "Win 2",
			});

			// snapshot.ui replaces tracked state wholesale and emits event: snapshot
			ext.send(extensionSnapshot("ui-http", { sessionFile: file, ui: { statuses: { only: "1" } } }));
			await sse.waitFor((e) => e.event === "snapshot" && e.json?.ui?.statuses?.only === "1");
			detail = await fix.api("/api/sessions/ui-http");
			assert.deepEqual(detail.json.snapshot.ui, {
				statuses: { only: "1" },
				widgets: [],
				header: null,
				footer: null,
				windowTitle: null,
			});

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

		// extension disconnect → history snapshot uses empty surfaces
		ext.close();
		await waitFor(() => ext.closed);
		await waitForAsync(async () => {
			detail = await fix.api("/api/sessions/ui-http");
			return detail.json.session.source === "history";
		}, 4000);
		assert.deepEqual(detail.json.snapshot.ui, EMPTY_UI);
	} finally {
		await fix.cleanup();
	}
});

test("P1: auto-resume via command on a history session: spawns fake pi --session, SSE updates, single-flight, failures", async () => {
	const fix = await startFix();
	const startups = (): any[] => {
		try {
			return readFileSync(fix.piLog, "utf8")
				.split("\n")
				.filter((line) => line.trim().length > 0)
				.map((line) => JSON.parse(line))
				.filter((record) => record.type === "__startup");
		} catch {
			return [];
		}
	};
	try {
		const file = writeSessionFile(fix.env.sessionsDir, {
			id: "hist-auto-http",
			cwd: fix.env.root,
			entries: [messageEntry("h1", null, "user", "old message", "2025-01-02T03:05:00.000Z")],
		});
		const sse = await SseClient.open(`${fix.url}/api/sessions/hist-auto-http/stream`, { headers: { Cookie: fix.cookie } });
		try {
			const first = await sse.waitForEvent("snapshot");
			assert.equal(first.json.source, "history");
			assert.deepEqual(first.json.ui, EMPTY_UI);

			// read-only commands never resume
			const readSnap = await fix.api("/api/sessions/hist-auto-http/command", { method: "POST", body: { command: "get_snapshot" } });
			assert.deepEqual(readSnap.json, { ok: true });
			const readModels = await fix.api("/api/sessions/hist-auto-http/command", { method: "POST", body: { command: "get_models" } });
			assert.deepEqual(readModels.json, { ok: true, data: { models: [] } });
			const readCommands = await fix.api("/api/sessions/hist-auto-http/command", { method: "POST", body: { command: "get_commands" } });
			assert.deepEqual(readCommands.json, { ok: true, data: { commands: [] } });
			assert.equal(startups().length, 0);

			// prompt auto-resumes transparently and returns the command result
			const promptRes = await fix.api("/api/sessions/hist-auto-http/command", { method: "POST", body: { command: "prompt", text: "after auto resume" } });
			assert.equal(promptRes.status, 200);
			assert.deepEqual(promptRes.json, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
			const started = startups();
			assert.equal(started.length, 1);
			assert.deepEqual(started[0].argv, ["--mode", "rpc", "--session", file]);
			assert.equal(started[0].disable, "1");

			// SSE subscribers on the history id get the live snapshot/session + streamed events
			const liveSnap = await sse.waitFor((e) => e.event === "snapshot" && e.json?.source === "daemon");
			assert.equal(liveSnap.json.id, "hist-auto-http");
			assert.deepEqual(liveSnap.json.ui, EMPTY_UI);
			await sse.waitFor((e) => e.event === "session" && e.json?.source === "daemon" && e.json?.live === true);
			await sse.waitFor(
				(e) =>
					e.event === "event" &&
					e.json?.event?.type === "message_end" &&
					JSON.stringify(e.json.event.message ?? "").includes("echo: after auto resume"),
				5000,
			);
			const detail = await fix.api("/api/sessions/hist-auto-http");
			assert.equal(detail.json.session.source, "daemon");
		} finally {
			sse.close();
		}

		// concurrent commands on a history session share a single spawn
		const file2 = writeSessionFile(fix.env.sessionsDir, {
			id: "hist-auto-http-2",
			cwd: fix.env.root,
			entries: [messageEntry("h1", null, "user", "two", "2025-01-02T03:05:00.000Z")],
		});
		const [p1, p2] = await Promise.all([
			fix.api("/api/sessions/hist-auto-http-2/command", { method: "POST", body: { command: "prompt", text: "concurrent prompt" } }),
			fix.api("/api/sessions/hist-auto-http-2/command", { method: "POST", body: { command: "set_thinking", level: "high" } }),
		]);
		assert.deepEqual(p1.json, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
		assert.deepEqual(p2.json, { ok: true });
		const spawns2 = startups().filter((record) => Array.isArray(record.argv) && record.argv.includes(file2));
		assert.equal(spawns2.length, 1);

		// abort/ui_prompt_result on history stay not_live without resuming; unknown → 404
		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-cmd-idle",
			cwd: fix.env.root,
			entries: [messageEntry("h1", null, "user", "x")],
		});
		const before = startups().length;
		const abortRes = await fix.api("/api/sessions/hist-cmd-idle/command", { method: "POST", body: { command: "abort" } });
		assert.equal(abortRes.status, 409);
		assert.deepEqual(abortRes.json, { ok: false, error: "not_live" });
		const uiRes = await fix.api("/api/sessions/hist-cmd-idle/command", {
			method: "POST",
			body: { command: "ui_prompt_result", requestId: "r1", outcome: { answered: true } },
		});
		assert.equal(uiRes.status, 409);
		assert.deepEqual(uiRes.json, { ok: false, error: "not_live" });
		assert.equal(startups().length, before);
		const unknownRes = await fix.api("/api/sessions/never-here/command", { method: "POST", body: { command: "prompt", text: "x" } });
		assert.equal(unknownRes.status, 404);
		assert.deepEqual(unknownRes.json, { ok: false, error: "not_found" });

		// resume failure → command result {ok:false, error:"spawn_failed"} (200), daemon stays healthy
		const badFix = await startFix({ piBin: join(fix.env.root, "no-such-pi") });
		try {
			const badFile = writeSessionFile(badFix.env.sessionsDir, {
				id: "hist-fail-http",
				cwd: badFix.env.root,
				entries: [messageEntry("h1", null, "user", "x")],
			});
			assert.ok(badFile.length > 0);
			const failed = await badFix.api("/api/sessions/hist-fail-http/command", { method: "POST", body: { command: "prompt", text: "hi" } });
			assert.equal(failed.status, 200);
			assert.deepEqual(failed.json, { ok: false, error: "spawn_failed" });
			const health = await badFix.api("/api/health");
			assert.equal(health.status, 200);
		} finally {
			await badFix.cleanup();
		}
	} finally {
		await fix.cleanup();
	}
});

test("P1: prewarm endpoint: 202/200/404, idempotent background spawn, command reuses it", async () => {
	const fix = await startFix();
	const startups = (daemonFix: DaemonFix): any[] => {
		try {
			return readFileSync(daemonFix.piLog, "utf8")
				.split("\n")
				.filter((line) => line.trim().length > 0)
				.map((line) => JSON.parse(line))
				.filter((record) => record.type === "__startup");
		} catch {
			return [];
		}
	};
	try {
		const file = writeSessionFile(fix.env.sessionsDir, {
			id: "hist-prewarm-http",
			cwd: fix.env.root,
			entries: [messageEntry("h1", null, "user", "warm me", "2025-01-02T03:05:00.000Z")],
		});
		const [r1, r2] = await Promise.all([
			fix.api("/api/sessions/hist-prewarm-http/prewarm", { method: "POST", body: {} }),
			fix.api("/api/sessions/hist-prewarm-http/prewarm", { method: "POST", body: {} }),
		]);
		assert.equal(r1.status, 202);
		assert.deepEqual(r1.json, { ok: true, starting: true });
		assert.equal(r2.status, 202);
		assert.deepEqual(r2.json, { ok: true, starting: true });

		await waitForAsync(async () => (await fix.api("/api/sessions/hist-prewarm-http")).json.session.source === "daemon", 4000);
		assert.equal(startups(fix).filter((record) => record.argv.includes(file)).length, 1);
		// already live → 200 starting:false
		const again = await fix.api("/api/sessions/hist-prewarm-http/prewarm", { method: "POST", body: {} });
		assert.equal(again.status, 200);
		assert.deepEqual(again.json, { ok: true, starting: false });
		// the next command uses the prewarmed child (no second spawn)
		const promptRes = await fix.api("/api/sessions/hist-prewarm-http/command", { method: "POST", body: { command: "prompt", text: "post prewarm" } });
		assert.equal(promptRes.json.ok, true);
		assert.equal(startups(fix).filter((record) => record.argv.includes(file)).length, 1);

		// unknown → 404, wrong method → 405
		const missing = await fix.api("/api/sessions/nope/prewarm", { method: "POST", body: {} });
		assert.equal(missing.status, 404);
		assert.deepEqual(missing.json, { ok: false, error: "not_found" });
		const wrongMethod = await fix.api("/api/sessions/hist-prewarm-http/prewarm");
		assert.equal(wrongMethod.status, 405);

		// live extension session → 200 starting:false
		const ext = await openExtension(fix);
		ext.send(extensionHello("prewarm-live"));
		ext.send(extensionSnapshot("prewarm-live"));
		await ext.waitForFrame((f) => f.type === "get_models");
		const liveRes = await fix.api("/api/sessions/prewarm-live/prewarm", { method: "POST", body: {} });
		assert.equal(liveRes.status, 200);
		assert.deepEqual(liveRes.json, { ok: true, starting: false });
		ext.close();

		// background resume failure is logged, does not crash; the next command retries
		const badFix = await startFix({ piBin: join(fix.env.root, "no-such-pi") });
		try {
			const badFile = writeSessionFile(badFix.env.sessionsDir, {
				id: "hist-prewarm-fail",
				cwd: badFix.env.root,
				entries: [messageEntry("h1", null, "user", "x")],
			});
			assert.ok(badFile.length > 0);
			const warm = await badFix.api("/api/sessions/hist-prewarm-fail/prewarm", { method: "POST", body: {} });
			assert.equal(warm.status, 202);
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 150));
			const healthy = await badFix.api("/api/health");
			assert.equal(healthy.status, 200);
			const detail = await badFix.api("/api/sessions/hist-prewarm-fail");
			assert.equal(detail.json.session.source, "history");
			const cmd = await badFix.api("/api/sessions/hist-prewarm-fail/command", { method: "POST", body: { command: "prompt", text: "retry" } });
			assert.deepEqual(cmd.json, { ok: false, error: "spawn_failed" });
		} finally {
			await badFix.cleanup();
		}
	} finally {
		await fix.cleanup();
	}
});

test("P1: idle auto-stop (HTTP): idle daemon child stops and returns to history; subscribers prevent it; 0 disables", async () => {
	const fix = await startFix({ idleTimeoutMs: 160 });
	try {
		// idle session stops on its own and falls back to history
		const created = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: fix.env.root } });
		assert.equal(created.status, 201);
		const id = created.json.id as string;
		const summary = (await fix.api(`/api/sessions/${id}`)).json.session;
		assert.equal(summary.source, "daemon");
		assert.equal(isAlive(summary.pid), true);
		await waitForAsync(async () => (await fix.api(`/api/sessions/${id}`)).json.session.source === "history", 4000);
		await waitFor(() => !isAlive(summary.pid), 2000);
		const after = await fix.api(`/api/sessions/${id}`);
		assert.equal(after.json.session.source, "history");
		assert.equal(after.json.session.state, "offline");
		assert.deepEqual(after.json.snapshot.ui, EMPTY_UI);

		// an SSE subscriber keeps the session alive; closing the stream arms the timer
		const created2 = await fix.api("/api/sessions/new", { method: "POST", body: { cwd: fix.env.root } });
		const id2 = created2.json.id as string;
		const sse = await SseClient.open(`${fix.url}/api/sessions/${id2}/stream`, { headers: { Cookie: fix.cookie } });
		try {
			await sse.waitForEvent("snapshot");
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 400)); // > 2x idle timeout
			const still = await fix.api(`/api/sessions/${id2}`);
			assert.equal(still.json.session.source, "daemon");
		} finally {
			sse.close();
		}
		await waitForAsync(async () => {
			const detail = await fix.api(`/api/sessions/${id2}`);
			return detail.status === 404 || detail.json.session.source === "history";
		}, 4000);
	} finally {
		await fix.cleanup();
	}

	// 0 disables idle auto-stop
	const fixOff = await startFix({ idleTimeoutMs: 0 });
	try {
		const created = await fixOff.api("/api/sessions/new", { method: "POST", body: { cwd: fixOff.env.root } });
		const id = created.json.id as string;
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 400));
		const detail = await fixOff.api(`/api/sessions/${id}`);
		assert.equal(detail.json.session.source, "daemon");
	} finally {
		await fixOff.cleanup();
	}
});
