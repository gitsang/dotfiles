import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { startDaemon, AlreadyRunningError, type DaemonOptions, type RunningDaemon } from "../src/daemon.ts";
import { connectExtensionClient, extractCookie, httpJson, makeTempDir, messageEntry, rawRequest, removeDir, SseClient, waitFor, writeFakePi, writeSessionFile, type ExtensionClient, type TestEnv } from "./helpers.ts";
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
	options: Partial<DaemonOptions> & { withWeb?: boolean; password?: string | null; prepare?: (env: TestEnv) => void } = {},
): Promise<DaemonFix> {
	const { withWeb, password: passwordOption, prepare, ...daemonOptions } = options;
	const env = makeTestEnv({ withWeb: withWeb !== false });
	prepare?.(env);
	const piBin = writeFakePi(env.root);
	const piLog = join(env.root, "pi-commands.log");
	const daemonEnv: Record<string, string> = {
		...env.env,
		FAKE_PI_SESSION_DIR: env.sessionsDir,
		FAKE_PI_LOG: piLog,
	};
	const password = passwordOption === undefined ? PASSWORD : passwordOption;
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
		// The history list throttle + startup prewarm are covered by history.test.ts;
		// fixtures write session files right after start, so keep listings current.
		historyListCacheMs: 0,
		historyPrewarm: false,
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
			["GET", "/api/plugins"],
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

test("daemon-owned rpc session: new, SSE events, commands, new_session, stop, resume", async () => {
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

			// compact acks immediately (async compaction); get_snapshot still works
			const compact = await fix.api(`/api/sessions/${id}/command`, { method: "POST", body: { command: "compact", customInstructions: "keep it short" } });
			assert.deepEqual(compact.json, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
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
		assert.deepEqual(stopped.json, { ok: true, closed: "daemon" });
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
		assert.deepEqual(stopResumed.json, { ok: true, closed: "daemon" });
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

test("P1: session commands endpoint and removed ctx.ui surface events", async () => {
	const fix = await startFix();
	try {
		const file = writeSessionFile(fix.env.sessionsDir, {
			id: "ui-http",
			cwd: "/work/ui-http",
			entries: [messageEntry("u1", null, "user", "commands test")],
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
		ext.send(extensionSnapshot("ui-http", { sessionFile: file }));
		await ext.waitForFrame((f) => f.type === "get_models");

		// snapshots carry no ctx.ui surfaces / pending prompts
		let detail = await fix.api("/api/sessions/ui-http");
		assert.equal("ui" in detail.json.snapshot, false);
		assert.equal("pendingUiPrompts" in detail.json.snapshot, false);

		writeSessionFile(fix.env.sessionsDir, {
			id: "hist-ui",
			cwd: "/work/hist-ui",
			entries: [messageEntry("h1", null, "user", "h")],
		});
		const histDetail = await fix.api("/api/sessions/hist-ui");
		assert.equal("ui" in histDetail.json.snapshot, false);
		const histCommands = await fix.api("/api/sessions/hist-ui/commands");
		assert.equal(histCommands.status, 200);
		assert.deepEqual(histCommands.json, { commands: [] });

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

		// extension disconnect → history snapshot still has no ui field
		ext.close();
		await waitFor(() => ext.closed);
		await waitForAsync(async () => {
			detail = await fix.api("/api/sessions/ui-http");
			return detail.json.session.source === "history";
		}, 4000);
		assert.equal("ui" in detail.json.snapshot, false);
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
			assert.equal("ui" in first.json, false);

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
			assert.equal("ui" in liveSnap.json, false);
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

test("R2: prompt timeouts answer 200 with disposition pending (slow prompt preflight and slow auto-resume)", async () => {
	// (a) live extension whose prompt ack never arrives (pi still in prompt preflight)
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

	// (b) history session whose auto-resume outlives resumeTimeoutMs
	const slowFix = await startFix({ resumeTimeoutMs: 5 });
	try {
		writeSessionFile(slowFix.env.sessionsDir, {
			id: "hist-slow-resume",
			cwd: slowFix.env.root,
			entries: [messageEntry("h1", null, "user", "old message")],
		});
		const res = await slowFix.api("/api/sessions/hist-slow-resume/command", { method: "POST", body: { command: "prompt", text: "after slow resume" } });
		assert.equal(res.status, 200);
		assert.deepEqual(res.json, { ok: true, data: { disposition: "pending" } });
		// the background spawn still lands and the pending prompt is forwarded to pi
		await waitForAsync(async () => {
			const detail = await slowFix.api("/api/sessions/hist-slow-resume");
			return detail.json?.session?.source === "daemon";
		}, 8000);
		await waitForAsync(async () => {
			try {
				return readFileSync(slowFix.piLog, "utf8").includes("after slow resume");
			} catch {
				return false;
			}
		}, 8000);
	} finally {
		await slowFix.cleanup();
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
		assert.deepEqual(r1.json, { ok: true, disposition: "starting", starting: true });
		assert.equal(r2.status, 202);
		assert.deepEqual(r2.json, { ok: true, disposition: "starting", starting: true });

		await waitForAsync(async () => (await fix.api("/api/sessions/hist-prewarm-http")).json.session.source === "daemon", 4000);
		assert.equal(startups(fix).filter((record) => record.argv.includes(file)).length, 1);
		// already live → 200 disposition:"live"
		const again = await fix.api("/api/sessions/hist-prewarm-http/prewarm", { method: "POST", body: {} });
		assert.equal(again.status, 200);
		assert.deepEqual(again.json, { ok: true, disposition: "live" });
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

		// live extension session → 200 disposition:"live"
		const ext = await openExtension(fix);
		ext.send(extensionHello("prewarm-live"));
		ext.send(extensionSnapshot("prewarm-live"));
		await ext.waitForFrame((f) => f.type === "get_models");
		const liveRes = await fix.api("/api/sessions/prewarm-live/prewarm", { method: "POST", body: {} });
		assert.equal(liveRes.status, 200);
		assert.deepEqual(liveRes.json, { ok: true, disposition: "live" });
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
		assert.equal("ui" in after.json.snapshot, false);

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
		writeSessionFile(fix.env.sessionsDir, { id: "hist-entries", cwd: "/work/entries", entries });

		// detail snapshot carries only the default tail window (last 10 entries) + full-branch usage
		const detail = await fix.api("/api/sessions/hist-entries");
		assert.equal(detail.status, 200);
		const snap = detail.json.snapshot;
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
		const wideDetail = await fix.api("/api/sessions/hist-entries?tail=80");
		assert.equal(wideDetail.status, 200);
		const wideSnap = wideDetail.json.snapshot;
		assert.equal(wideSnap.entries.length, 80);
		assert.equal(wideSnap.entriesStart, 150);
		assert.equal(wideSnap.entries[0].id, "e150");
		assert.equal(wideSnap.entries[79].id, "e229");
		assert.equal((await fix.api("/api/sessions/hist-entries?tail=999")).json.snapshot.entries.length, 80);
		assert.equal((await fix.api("/api/sessions/hist-entries?tail=abc")).json.snapshot.entries.length, 10);
		assert.equal((await fix.api("/api/sessions/hist-entries?tail=0")).json.snapshot.entries.length, 10);

		// tail page (no before) keeps the page default of 80 entries
		const tail = await fix.api("/api/sessions/hist-entries/entries");
		assert.equal(tail.status, 200);
		assert.equal(tail.json.sessionId, "hist-entries");
		assert.equal(tail.json.entryCount, count);
		assert.equal(tail.json.startIndex, 150);
		assert.equal(tail.json.hasMore, true);
		assert.equal(tail.json.before, wideSnap.entriesBefore);
		assert.deepEqual(tail.json.entries.map((e: any) => e.id), wideSnap.entries.map((e: any) => e.id));

		// the snapshot's own cursor pages back from its (shorter) window
		const near = await fix.api(`/api/sessions/hist-entries/entries?before=${encodeURIComponent(snap.entriesBefore)}&limit=10`);
		assert.equal(near.status, 200);
		assert.equal(near.json.startIndex, 210);
		assert.equal(near.json.entries[0].id, "e210");
		assert.equal(near.json.entries[9].id, "e219");
		assert.equal(near.json.hasMore, true);

		// follow cursors backwards with limit=100 → 50..149, then 0..49 with hasMore:false
		const page1 = await fix.api(`/api/sessions/hist-entries/entries?before=${encodeURIComponent(tail.json.before)}&limit=100`);
		assert.equal(page1.status, 200);
		assert.equal(page1.json.startIndex, 50);
		assert.equal(page1.json.entryCount, count);
		assert.equal(page1.json.hasMore, true);
		assert.equal(page1.json.entries.length, 100);
		assert.equal(page1.json.entries[0].id, "e50");
		assert.equal(page1.json.entries[99].id, "e149");
		const page2 = await fix.api(`/api/sessions/hist-entries/entries?before=${encodeURIComponent(page1.json.before)}&limit=100`);
		assert.equal(page2.status, 200);
		assert.equal(page2.json.startIndex, 0);
		assert.equal(page2.json.hasMore, false);
		assert.equal(page2.json.before, null);
		assert.equal(page2.json.entries.length, 50);
		assert.equal(page2.json.entries[0].id, "e0");
		assert.equal(page2.json.entries[49].id, "e49");

		// limit clamp 1..200; invalid/<=0 → default 80
		const clamped = await fix.api("/api/sessions/hist-entries/entries?limit=999");
		assert.equal(clamped.json.entries.length, 200);
		assert.equal(clamped.json.startIndex, 30);
		assert.equal(clamped.json.hasMore, true);
		const zeroLimit = await fix.api("/api/sessions/hist-entries/entries?limit=0");
		assert.equal(zeroLimit.json.entries.length, 80);
		assert.equal(zeroLimit.json.startIndex, 150);
		const badLimit = await fix.api("/api/sessions/hist-entries/entries?limit=abc");
		assert.equal(badLimit.json.entries.length, 80);
		const tiny = await fix.api("/api/sessions/hist-entries/entries?limit=2");
		assert.equal(tiny.json.entries.length, 2);
		assert.equal(tiny.json.startIndex, 228);
		assert.deepEqual(tiny.json.entries.map((e: any) => e.id), ["e228", "e229"]);

		// unknown session → 404; stale/unresolvable cursor → 409
		const missing = await fix.api("/api/sessions/does-not-exist/entries");
		assert.equal(missing.status, 404);
		assert.deepEqual(missing.json, { ok: false, error: "not_found" });
		const garbage = await fix.api("/api/sessions/hist-entries/entries?before=garbage");
		assert.equal(garbage.status, 409);
		assert.deepEqual(garbage.json, { ok: false, error: "cursor_stale" });
		const missingId = Buffer.from(JSON.stringify({ id: "not-on-branch" }), "utf8").toString("base64url");
		const stale = await fix.api(`/api/sessions/hist-entries/entries?before=${missingId}`);
		assert.equal(stale.status, 409);
		assert.deepEqual(stale.json, { ok: false, error: "cursor_stale" });

		// route auth/method checks
		const unauth = await httpJson(`${fix.url}/api/sessions/hist-entries/entries`);
		assert.equal(unauth.status, 401);
		const badMethod = await fix.api("/api/sessions/hist-entries/entries", { method: "POST", body: {} });
		assert.equal(badMethod.status, 405);

		// page reads did not bump seq, change the source, or spawn/resume anything
		const after = await fix.api("/api/sessions/hist-entries");
		assert.equal(after.json.snapshot.seq, 1);
		assert.equal(after.json.session.source, "history");
		assert.equal(existsSync(fix.piLog), false);

		// SSE snapshot is trimmed too, and page GETs emit no SSE frames
		const sse = await SseClient.open(`${fix.url}/api/sessions/hist-entries/stream`, { headers: { Cookie: fix.cookie } });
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
			const page = await fix.api(`/api/sessions/hist-entries/entries?before=${encodeURIComponent(snap.entriesBefore)}&limit=10`);
			assert.equal(page.status, 200);
			await new Promise((resolveDelay) => setTimeout(resolveDelay, 50));
			assert.equal(sse.events.length, eventsBefore);
		} finally {
			sse.close();
		}

		// `?tail=80` is honored on the stream as well
		const wideSse = await SseClient.open(`${fix.url}/api/sessions/hist-entries/stream?tail=80`, {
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

		// live extension session works through the same endpoint with the same trimming
		const liveEntries = numberedSessionEntries(90, "l");
		const ext = await openExtension(fix, { models: [{ provider: "anthropic", id: "claude-x" }] });
		try {
			ext.send(extensionHello("live-entries"));
			ext.send(extensionSnapshot("live-entries", { entries: liveEntries, leafId: "l89" }));
			await ext.waitForFrame((f) => f.type === "get_models");
			const liveDetail = await fix.api("/api/sessions/live-entries");
			assert.equal(liveDetail.status, 200);
			const liveSnap = liveDetail.json.snapshot;
			assert.equal(liveSnap.source, "live");
			assert.equal(liveSnap.entryCount, 90);
			assert.equal(liveSnap.entries.length, 10);
			assert.equal(liveSnap.entriesStart, 80);
			assert.equal(liveSnap.entriesTruncated, true);
			const older = await fix.api(`/api/sessions/live-entries/entries?before=${encodeURIComponent(liveSnap.entriesBefore)}&limit=80`);
			assert.equal(older.status, 200);
			assert.equal(older.json.startIndex, 0);
			assert.equal(older.json.hasMore, false);
			assert.equal(older.json.before, null);
			assert.deepEqual(older.json.entries.map((e: any) => e.id), liveEntries.slice(0, 80).map((e) => e.id));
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
		writeSessionFile(fix.env.sessionsDir, { id: "hist-bytes", cwd: "/work/bytes", entries });

		const detail = await fix.api("/api/sessions/hist-bytes");
		assert.equal(detail.status, 200);
		const snap = detail.json.snapshot;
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
		const page = await fix.api(`/api/sessions/hist-bytes/entries?before=${encodeURIComponent(snap.entriesBefore)}`);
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
		const full = await fix.api(`/api/sessions/hist-bytes/entries/${encodeURIComponent(newest.entryRef)}/full`);
		assert.equal(full.status, 200);
		assert.equal(full.json.sessionId, "hist-bytes");
		assert.equal(full.json.entryRef, newest.entryRef);
		assert.equal(full.json.entry.id, newest.id);
		assert.equal(full.json.entry.message.content, originalContent[11]);
		assert.equal(full.json.entry.truncated, undefined);
		assert.ok(full.json.entryBytes > Buffer.byteLength(originalContent[11], "utf8"));

		// a raw entry id works as a ref too, and reads stay read-only
		const byId = await fix.api(`/api/sessions/hist-bytes/entries/big0/full`);
		assert.equal(byId.status, 200);
		assert.equal(byId.json.entry.message.content, originalContent[0]);
		const after = await fix.api("/api/sessions/hist-bytes");
		assert.equal(after.json.snapshot.seq, 1);

		// unknown ref / unknown session / bad method
		const missingRef = await fix.api(`/api/sessions/hist-bytes/entries/${encodeURIComponent("nope")}/full`);
		assert.equal(missingRef.status, 404);
		assert.equal(missingRef.json.error, "entry_not_found");
		const missingSession = await fix.api(`/api/sessions/no-such-session/entries/big0/full`);
		assert.equal(missingSession.status, 404);
		assert.equal(missingSession.json.error, "not_found");
		const badMethod = await fix.api("/api/sessions/hist-bytes/entries/big0/full", { method: "POST", body: {} });
		assert.equal(badMethod.status, 405);
		const unauth = await httpJson(`${fix.url}/api/sessions/hist-bytes/entries/big0/full`);
		assert.equal(unauth.status, 401);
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
		writeSessionFile(fix.env.sessionsDir, { id: "hist-budget", cwd: "/work/budget", entries });

		const detail = await fix.api("/api/sessions/hist-budget?tail=80");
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
			const page = await fix.api(`/api/sessions/hist-budget/entries?before=${encodeURIComponent(before)}`);
			assert.equal(page.status, 200);
			assert.ok(page.json.entries.length > 0);
			collected.unshift(...page.json.entries.map((e: any) => e.id));
			before = page.json.before;
		}
		assert.deepEqual(collected, entries.slice(0, count - snap.entries.length).map((e) => e.id));
	} finally {
		await fix.cleanup();
	}
});

test("entry text cap applies to live extension snapshots and history-backed full entries", async () => {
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
// Closing sessions: /stop on a live session + a session live in a terminal pi
// ---------------------------------------------------------------------------

test("/stop on a live session asks the terminal pi to quit and reports closed:live", async () => {
	const fix = await startFix({ liveQuitTimeoutMs: 150 });
	try {
		const ext = await openExtension(fix);
		ext.send(extensionHello("live-stop-1"));
		ext.send(extensionSnapshot("live-stop-1"));
		await ext.waitForFrame((f) => f.type === "get_models");
		assert.equal((await fix.api("/api/sessions/live-stop-1")).json.session.source, "live");

		// the stop request completes only once the pi process actually disconnects
		const stopPromise = fix.api("/api/sessions/live-stop-1/stop", { method: "POST", body: {} });
		const quit = await ext.waitForFrame((f) => f.type === "quit");
		assert.equal(quit.sessionId, "live-stop-1");
		ext.close();
		const stopped = await stopPromise;
		assert.equal(stopped.status, 200);
		assert.deepEqual(stopped.json, { ok: true, closed: "live" });

		const after = await fix.api("/api/sessions/live-stop-1");
		if (after.status === 200) assert.notEqual(after.json.session.source, "live");
		else assert.equal(after.status, 404);
	} finally {
		await fix.cleanup();
	}
});

test("/stop on a live session whose socket closes before the quit ack is read is still closed:live", async () => {
	const fix = await startFix({ liveQuitTimeoutMs: 150 });
	try {
		const ext = await openExtension(fix, { handler: (command) => (command.type === "quit" ? null : undefined) });
		ext.send(extensionHello("live-stop-silent"));
		ext.send(extensionSnapshot("live-stop-silent"));
		await ext.waitForFrame((f) => f.type === "get_models");

		// the pi quits without acking: the socket closes while `quit` is pending
		const stopPromise = fix.api("/api/sessions/live-stop-silent/stop", { method: "POST", body: {} });
		await ext.waitForFrame((f) => f.type === "quit");
		ext.close();
		const stopped = await stopPromise;
		assert.equal(stopped.status, 200);
		assert.deepEqual(stopped.json, { ok: true, closed: "live" });

		const after = await fix.api("/api/sessions/live-stop-silent");
		if (after.status === 200) assert.notEqual(after.json.session.source, "live");
		else assert.equal(after.status, 404);
	} finally {
		await fix.cleanup();
	}
});

test("/stop on a live session: a pi that never disconnects is an error, not a fake success", async () => {
	const fix = await startFix({ liveQuitTimeoutMs: 120 });
	try {
		const ext = await openExtension(fix, {
			handler: (command) => (command.type === "quit" ? { ok: true, data: { disposition: "dispatched_unconfirmed" } } : undefined),
		});
		ext.send(extensionHello("live-stop-2"));
		ext.send(extensionSnapshot("live-stop-2"));
		await ext.waitForFrame((f) => f.type === "get_models");

		const stopped = await fix.api("/api/sessions/live-stop-2/stop", { method: "POST", body: {} });
		assert.equal(stopped.status, 500);
		assert.equal(stopped.json.ok, false);
		assert.equal(stopped.json.error, "quit_failed");
		assert.match(stopped.json.message, /did not quit within 120ms/);
		// the session is still live (the stop did not happen)
		assert.equal((await fix.api("/api/sessions/live-stop-2")).json.session.source, "live");
		ext.close();
	} finally {
		await fix.cleanup();
	}
});

test("a session live in a terminal pi (pi-status record) blocks resume, prewarm and auto-resume", async () => {
	const fix = await startFix();
	const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
	try {
		const file = writeSessionFile(fix.env.sessionsDir, {
			id: "hist-foreign",
			cwd: fix.env.root,
			entries: [messageEntry("h1", null, "user", "foreign", "2025-01-02T03:05:00.000Z")],
		});
		// the pi-status record a terminal pi publishes for its session: <pid>.json
		const statusDir = join(fix.env.root, "run", "pi-status");
		mkdirSync(statusDir, { recursive: true });
		writeFileSync(
			join(statusDir, `${sleeper.pid}.json`),
			JSON.stringify({ version: 1, pid: sleeper.pid, sessionId: "hist-foreign", state: "idle", updatedAt: Date.now() }),
		);

		const resume = await fix.api("/api/sessions/hist-foreign/resume", { method: "POST", body: {} });
		assert.equal(resume.status, 409);
		assert.deepEqual(resume.json, {
			ok: false,
			error: "already_live",
			pid: sleeper.pid,
			message: `live in pi process ${sleeper.pid}`,
		});

		const prewarm = await fix.api("/api/sessions/hist-foreign/prewarm", { method: "POST", body: {} });
		assert.equal(prewarm.status, 200);
		assert.deepEqual(prewarm.json, { ok: true, disposition: "live" });

		const command = await fix.api("/api/sessions/hist-foreign/command", {
			method: "POST",
			body: { command: "prompt", text: "hi" },
		});
		assert.equal(command.status, 200);
		assert.deepEqual(command.json, { ok: false, error: "live_elsewhere", pid: sleeper.pid, message: `live in pi process ${sleeper.pid}` });

		await new Promise((resolve) => setTimeout(resolve, 150));
		let startups: Array<{ argv: string[] }> = [];
		try {
			startups = readFileSync(fix.piLog, "utf8")
				.split("\n")
				.filter((line) => line.trim().length > 0)
				.map((line) => JSON.parse(line))
				.filter((record) => record.type === "__startup");
		} catch {
			startups = [];
		}
		assert.equal(startups.filter((record) => record.argv.includes(file)).length, 0, "no pi child may be spawned for a foreign-live session");
		// still served read-only from history
		assert.equal((await fix.api("/api/sessions/hist-foreign")).json.session.source, "history");
	} finally {
		sleeper.kill("SIGKILL");
		await fix.cleanup();
	}
});
