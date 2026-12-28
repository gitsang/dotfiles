import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { NOOP_LOGGER } from "../src/log.ts";
import { RpcSession, type EntriesReason, type RpcExitInfo, type RpcSessionOptions } from "../src/rpc-session.ts";
import type { WireEvent } from "../src/wire.ts";
import { makeTempDir, removeDir, writeFakePi, writeSessionFile, messageEntry, waitFor } from "./helpers.ts";

interface RpcHarness {
	root: string;
	piBin: string;
	commandLog: string;
	session: RpcSession;
	events: WireEvent[];
	entriesUpdates: Array<{ entries: unknown[]; leafId: string | null; reason: EntriesReason }>;
	idChanges: Array<[string, string]>;
	exits: RpcExitInfo[];
	commands(): Record<string, unknown>[];
	cleanup(): Promise<void>;
}

async function startRpc(options: {
	sessionFile?: string | null;
	env?: Record<string, string>;
	overrides?: Partial<RpcSessionOptions>;
	sessionDir?: string;
} = {}): Promise<RpcHarness> {
	const root = makeTempDir("pi-web-rpc-");
	const piBin = writeFakePi(root);
	const commandLog = join(root, "commands.log");
	const sessionDir = options.sessionDir ?? join(root, "sessions");
	mkdirSync(sessionDir, { recursive: true });
	const harness: RpcHarness = {
		root,
		piBin,
		commandLog,
		session: null as unknown as RpcSession,
		events: [],
		entriesUpdates: [],
		idChanges: [],
		exits: [],
		commands() {
			try {
				return readFileSync(commandLog, "utf8")
					.split("\n")
					.filter((line) => line.trim().length > 0)
					.map((line) => JSON.parse(line) as Record<string, unknown>);
			} catch {
				return [];
			}
		},
		async cleanup() {
			try {
				await harness.session.stop();
			} catch {
				// ignore
			}
			removeDir(root);
		},
	};
	const session = new RpcSession({
		cwd: root,
		sessionFile: options.sessionFile ?? null,
		piBin,
		env: {
			FAKE_PI_LOG: commandLog,
			FAKE_PI_SESSION_DIR: sessionDir,
			...(options.env ?? {}),
		},
		log: NOOP_LOGGER,
		initTimeoutMs: 5000,
		stopGraceMs: 120,
		stopKillMs: 240,
		stopForceMs: 500,
		...(options.overrides ?? {}),
	});
	session.onEvent = (event) => harness.events.push(event);
	session.onEntries = (entries, leafId, reason) => harness.entriesUpdates.push({ entries, leafId, reason });
	session.onSessionIdChange = (oldId, newId) => harness.idChanges.push([oldId, newId]);
	session.onExit = (info) => harness.exits.push(info);
	harness.session = session;
	await session.start();
	return harness;
}

test("start initializes state, entries, models and context usage", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		assert.equal(s.running, true);
		assert.ok(s.id.startsWith("fake-"));
		assert.ok(s.sessionFile && s.sessionFile.endsWith(".jsonl"));
		assert.deepEqual(s.model, { provider: "fake", id: "fake-model" });
		assert.equal(s.thinkingLevel, "medium");
		assert.equal(s.state, "idle");
		assert.deepEqual(s.contextUsage, { tokens: 100, window: 1000, percent: 10 });
		assert.deepEqual(s.models, [
			{ provider: "fake", id: "fake-model" },
			{ provider: "fake", id: "fake-other" },
		]);
		assert.deepEqual(s.branchEntries, []);
		const names = h.commands().map((c) => c.type);
		assert.ok(names.includes("get_state"));
		assert.ok(names.includes("get_entries"));
		assert.ok(names.includes("get_available_models"));
		assert.ok(names.includes("get_session_stats"));
		assert.equal(typeof s.pid, "number");
		// spawned as `pi --mode rpc` with PI_WEB_DISABLE=1
		const startup = h.commands().find((c) => c.type === "__startup")!;
		assert.deepEqual(startup.argv, ["--mode", "rpc"]);
		assert.equal(startup.disable, "1");
		assert.equal(startup.cwd, h.root);
	} finally {
		await h.cleanup();
	}
});

test("prompt streams normalized events (state, message_end, tool deltas/tools)", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		const result = await s.sendCommand("prompt", { text: "/fake-tools" });
		assert.deepEqual(result, { ok: true, data: { disposition: "dispatched_unconfirmed" } });
		await waitFor(() => h.events.filter((e) => e.type === "state" && e.state === "idle").length >= 1);
		await waitFor(() => s.state === "idle");
		// entries are refreshed from the child's get_entries after the run
		await waitFor(() => h.entriesUpdates.some((u) => u.reason === "refresh" && u.entries.length >= 2));

		const types = h.events.map((e) => e.type);
		assert.equal(types[0], "state");
		assert.equal(h.events[0].state, "busy");
		assert.equal(h.events[0].sessionId, s.id);
		assert.ok(types.includes("tool_start"));
		assert.ok(types.includes("tool_update"));
		assert.ok(types.includes("tool_end"));
		assert.ok(types.includes("message_end"));
		assert.equal(types[types.length - 1], "state");
		assert.equal(h.events[h.events.length - 1].state, "idle");

		const deltas = h.events.filter((e) => e.type === "message_delta");
		assert.equal(deltas.length, 3);
		assert.equal(deltas[0].kind, "thinking");
		assert.equal(deltas[0].delta, "hmm");
		assert.equal(deltas[1].kind, "text");
		assert.equal(deltas[1].delta, "hello ");
		assert.equal(deltas[2].delta, "world");
		// messageTs comes from the assistant message_start
		assert.equal(typeof deltas[1].messageTs, "number");

		const toolStart = h.events.find((e) => e.type === "tool_start")!;
		assert.equal(toolStart.toolCallId, "call_1");
		assert.equal(toolStart.toolName, "bash");
		assert.deepEqual(toolStart.args, { command: "echo hi" });
		const toolUpdate = h.events.find((e) => e.type === "tool_update")!;
		assert.deepEqual(toolUpdate.partial, { content: [{ type: "text", text: "partial output" }], details: {} });
		const toolEnd = h.events.find((e) => e.type === "tool_end")!;
		assert.equal(toolEnd.isError, false);
		assert.equal(toolEnd.durationMs, 42);

		const endings = h.events.filter((e) => e.type === "message_end");
		assert.equal(endings.length, 2);
		assert.equal((endings[0].message as any).role, "user");
		assert.equal((endings[1].message as any).role, "assistant");

		// entries were refreshed from the child (authoritative branch)
		const last = h.entriesUpdates.filter((u) => u.reason === "refresh").at(-1)!;
		assert.ok(last.entries.length >= 2);
		assert.equal(last.reason, "refresh");
		assert.equal(typeof last.leafId, "string");
	} finally {
		await h.cleanup();
	}
});

test("busy handling: prompt → busy, steer/followUp map to steer/follow_up, abort clears", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		const first = await s.sendCommand("prompt", { text: "/fake-slow" });
		assert.equal(first.ok, true);
		await waitFor(() => s.state === "busy");
		await waitFor(() => h.events.some((e) => e.type === "message_delta" && e.delta === "slow "));

		const rejected = await s.sendCommand("prompt", { text: "second" });
		assert.deepEqual(rejected, { ok: false, error: "busy" });

		const steer = await s.sendCommand("prompt", { text: "steer me", deliverAs: "steer" });
		assert.equal(steer.ok, true);
		const follow = await s.sendCommand("prompt", { text: "follow me", deliverAs: "followUp" });
		assert.equal(follow.ok, true);
		const sentTypes = h.commands().map((c) => c.type);
		assert.ok(sentTypes.includes("steer"));
		assert.ok(sentTypes.includes("follow_up"));
		const steerCmd = h.commands().find((c) => c.type === "steer")!;
		assert.equal(steerCmd.message, "steer me");
		const followCmd = h.commands().find((c) => c.type === "follow_up")!;
		assert.equal(followCmd.message, "follow me");

		const aborted = await s.sendCommand("abort", {});
		assert.equal(aborted.ok, true);
		await waitFor(() => h.events.some((e) => e.type === "message_end" && (e.message as any).stopReason === "aborted" || (e.message as any)?.stopReason === "aborted"), 3000).catch(() => {});
		// queued steer/follow_up messages are flushed by the fake pi after abort; wait for idle
		await waitFor(() => s.state === "idle", 4000).catch(() => {});
		assert.equal(h.commands().some((c) => c.type === "abort"), true);
	} finally {
		await h.cleanup();
	}
});

test("set_model, set_thinking, get_models, compact, get_snapshot", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		const setOk = await s.sendCommand("set_model", { provider: "fake", modelId: "fake-other" });
		assert.equal(setOk.ok, true);
		assert.deepEqual(s.model, { provider: "fake", id: "fake-other" });
		const stateEvent = h.events.filter((e) => e.type === "state").at(-1)!;
		assert.deepEqual(stateEvent.model, { provider: "fake", id: "fake-other" });

		const setMissing = await s.sendCommand("set_model", { provider: "fake", modelId: "nope" });
		assert.deepEqual(setMissing, { ok: false, error: "not_found" });
		assert.deepEqual(await s.sendCommand("set_model", { provider: "fake" }), { ok: false, error: "invalid_request" });

		const think = await s.sendCommand("set_thinking", { level: "high" });
		assert.equal(think.ok, true);
		await waitFor(() => s.thinkingLevel === "high");
		const thinkEvent = h.events.filter((e) => e.type === "state").at(-1)!;
		assert.equal(thinkEvent.thinkingLevel, "high");
		assert.deepEqual(await s.sendCommand("set_thinking", { level: "bogus" }), { ok: false, error: "invalid_level" });

		const models = await s.sendCommand("get_models", {});
		assert.deepEqual(models, { ok: true, data: { models: [{ provider: "fake", id: "fake-model" }, { provider: "fake", id: "fake-other" }] } });

		await s.sendCommand("prompt", { text: "hello there" });
		await waitFor(() => s.state === "idle" && s.branchEntries.length >= 2);

		const beforeSnapshot = h.events.length;
		const snap = await s.sendCommand("get_snapshot", {});
		assert.deepEqual(snap, { ok: true });
		assert.ok(h.entriesUpdates.some((u) => u.reason === "snapshot"));
		assert.equal(h.events.length, beforeSnapshot); // get_snapshot refreshes state, emits no wire events

		const compact = await s.sendCommand("compact", { customInstructions: "focus on auth" });
		assert.equal(compact.ok, true);
		const compactCmd = h.commands().find((c) => c.type === "compact")!;
		assert.equal(compactCmd.customInstructions, "focus on auth");
		assert.equal((await s.sendCommand("compact", { customInstructions: 5 })).ok, false);

		assert.deepEqual(await s.sendCommand("ping", {}), { ok: true, data: { pong: true } });
		assert.deepEqual(await s.sendCommand("frobnicate", {}), { ok: false, error: "unknown_command" });
		// reload runs the hidden extension command when the extension provides it
		assert.deepEqual(await s.sendCommand("reload", {}), { ok: true, data: { disposition: "handled" } });
		assert.ok(h.commands().some((c) => c.type === "get_commands"));
		assert.ok(h.commands().some((c) => c.type === "prompt" && c.message === "/pi-web-internal-reload"));

		// set_session_name maps to the RPC command and refreshes state
		assert.deepEqual(await s.sendCommand("set_session_name", { name: "  Renamed  " }), { ok: true });
		assert.deepEqual(h.commands().at(-2)?.type, "set_session_name");
		assert.equal((h.commands().filter((c) => c.type === "set_session_name").at(-1) as any).name, "Renamed");
		assert.deepEqual(await s.sendCommand("set_session_name", { name: "   " }), { ok: false, error: "invalid_request" });
	} finally {
		await h.cleanup();
	}
});

test("extension_ui_request becomes ui_prompt and ui_prompt_result answers with extension_ui_response", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		const promptResult = await s.sendCommand("prompt", { text: "/fake-ui" });
		assert.equal(promptResult.ok, true);
		await waitFor(() => h.events.some((e) => e.type === "ui_prompt"));
		const uiPrompt = h.events.find((e) => e.type === "ui_prompt")!;
		assert.equal(uiPrompt.requestId, "ui-1");
		assert.equal(uiPrompt.kind, "confirm");
		assert.equal(uiPrompt.title, "Proceed?");
		assert.equal(uiPrompt.message, "Are you sure?");
		assert.equal(uiPrompt.timeoutMs, 5000);
		assert.equal(s.pendingUiPrompts.size, 1);
		assert.equal(s.pendingUiPrompts.get("ui-1")?.kind, "confirm");

		// unknown prompt id
		assert.deepEqual(await s.sendCommand("ui_prompt_result", { requestId: "nope", outcome: { answered: true } }), { ok: false, error: "not_found" });
		assert.deepEqual(await s.sendCommand("ui_prompt_result", { requestId: "ui-1" }), { ok: false, error: "invalid_request" });

		const answered = await s.sendCommand("ui_prompt_result", { requestId: "ui-1", outcome: { answered: true, confirmed: true } });
		assert.deepEqual(answered, { ok: true });
		assert.equal(s.pendingUiPrompts.size, 0);
		const settled = h.events.find((e) => e.type === "ui_prompt_settled")!;
		assert.equal(settled.requestId, "ui-1");
		assert.equal(settled.source, "web");
		assert.deepEqual(settled.outcome, { answered: true, confirmed: true });

		// the fake pi received the response and echoed it back in the assistant message
		await waitFor(() => h.events.some((e) => e.type === "message_end" && (e.message as any)?.role === "assistant"));
		const assistantEnd = h.events.find((e) => e.type === "message_end" && (e.message as any)?.role === "assistant")!;
		const text = (assistantEnd.message as any).content[0].text as string;
		assert.ok(text.startsWith("ui-response:"));
		const echoed = JSON.parse(text.slice("ui-response:".length));
		assert.deepEqual(echoed, { type: "extension_ui_response", id: "ui-1", confirmed: true });

		// cancellation path → cancelled:true
		await waitFor(() => s.state === "idle");
		await s.sendCommand("prompt", { text: "/fake-ui again" });
		await waitFor(() => h.events.filter((e) => e.type === "ui_prompt").length === 2);
		const cancelled = await s.sendCommand("ui_prompt_result", { requestId: "ui-1", outcome: { answered: false, cancelled: true } });
		assert.equal(cancelled.ok, true);
		await waitFor(() => h.events.filter((e) => e.type === "message_end" && (e.message as any)?.role === "assistant").length === 2);
		const secondAssistant = h.events.filter((e) => e.type === "message_end" && (e.message as any)?.role === "assistant")[1];
		const echoed2 = JSON.parse(((secondAssistant.message as any).content[0].text as string).slice("ui-response:".length));
		assert.deepEqual(echoed2, { type: "extension_ui_response", id: "ui-1", cancelled: true });
	} finally {
		await h.cleanup();
	}
});

test("new_session rekeys the session id and refreshes entries", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		await s.sendCommand("prompt", { text: "first" });
		await waitFor(() => s.state === "idle" && s.branchEntries.length >= 2);
		const oldId = s.id;
		const oldFile = s.sessionFile;
		const result = await s.sendCommand("new_session", {});
		assert.equal(result.ok, true);
		assert.equal((result.data as any).cancelled, false);
		assert.notEqual(s.id, oldId);
		assert.equal((result.data as any).id, s.id);
		assert.deepEqual(h.idChanges, [[oldId, s.id]]);
		assert.notEqual(s.sessionFile, oldFile);
		assert.deepEqual(s.branchEntries, []);
		const lastEntries = h.entriesUpdates.at(-1)!;
		assert.equal(lastEntries.reason, "snapshot");
		assert.deepEqual(lastEntries.entries, []);
		assert.equal(s.messageCount, 0);
	} finally {
		await h.cleanup();
	}
});

test("resume: --session points at the existing file and entries/state come from it", async () => {
	const root = makeTempDir("pi-web-rpc-resume-");
	try {
		const sessionsDir = join(root, "sessions");
		const file = writeSessionFile(sessionsDir, {
			id: "resume-id-1",
			cwd: root,
			entries: [
				messageEntry("u1", null, "user", "hello from disk", "2025-01-02T03:05:00.000Z"),
				messageEntry("a1", "u1", "assistant", "reply from disk", "2025-01-02T03:05:10.000Z"),
			],
		});
		const piBin = writeFakePi(root);
		const events: WireEvent[] = [];
		const commandLog = join(root, "commands.log");
		const session = new RpcSession({
			cwd: root,
			sessionFile: file,
			piBin,
			env: { FAKE_PI_SESSION_DIR: sessionsDir, FAKE_PI_LOG: commandLog },
			log: NOOP_LOGGER,
		});
		session.onEvent = (event) => events.push(event);
		await session.start();
		try {
			assert.equal(session.id, "resume-id-1");
			assert.equal(session.sessionFile, file);
			assert.equal(session.branchEntries.length, 2);
			assert.equal(session.messageCount, 2);
			const startup = readFileSync(commandLog, "utf8")
				.split("\n")
				.filter(Boolean)
				.map((l) => JSON.parse(l) as Record<string, unknown>)
				.find((c) => c.type === "__startup")!;
			assert.deepEqual(startup.argv, ["--mode", "rpc", "--session", file]);
			assert.equal(startup.disable, "1");
			// continue the resumed session
			const res = await session.sendCommand("prompt", { text: "next" });
			assert.equal(res.ok, true);
			await waitFor(() => session.state === "idle" && session.branchEntries.length >= 4);
		} finally {
			await session.stop();
		}
	} finally {
		removeDir(root);
	}
});

test("stop escalates to SIGKILL for a stubborn child; unexpected exit reports error", async () => {
	// graceful stop (stdin EOF)
	const h1 = await startRpc();
	const info1 = await (async () => {
		await h1.session.stop();
		await waitFor(() => h1.exits.length === 1);
		return h1.exits[0];
	})();
	assert.equal(info1.expected, true);
	assert.equal(info1.code, 0);
	await h1.cleanup();

	// stubborn child ignores stdin EOF and SIGTERM → SIGKILL after stopKillMs
	const h2 = await startRpc({ env: { FAKE_PI_IGNORE_SIGTERM: "1" } });
	const started = Date.now();
	await h2.session.stop();
	await waitFor(() => h2.exits.length === 1, 3000);
	const elapsed = Date.now() - started;
	assert.equal(h2.exits[0].expected, true);
	assert.equal(h2.exits[0].signal, "SIGKILL");
	assert.ok(elapsed >= 200 && elapsed < 2500, `elapsed ${elapsed}ms`);
	await h2.cleanup();

	// unexpected exit via external SIGKILL
	const h3 = await startRpc();
	const pid = h3.session.pid!;
	process.kill(pid, "SIGKILL");
	await waitFor(() => h3.exits.length === 1, 3000);
	assert.equal(h3.exits[0].expected, false);
	assert.ok((h3.exits[0].error ?? "").includes("pi rpc exited"));
	// requests after exit resolve with exited/not_running
	const after = await h3.session.sendCommand("ping", {});
	assert.equal(after.ok, false);
	await h3.cleanup();
});

test("spawn failure rejects start()", async () => {
	const root = makeTempDir("pi-web-rpc-spawn-");
	try {
		const exits: RpcExitInfo[] = [];
		const session = new RpcSession({
			cwd: root,
			piBin: join(root, "does-not-exist-pi"),
			log: NOOP_LOGGER,
			initTimeoutMs: 2000,
			env: {},
		});
		session.onExit = (info) => exits.push(info);
		await assert.rejects(() => session.start(), /init failed/);
		assert.equal(session.running, false);
		await waitFor(() => exits.length === 1);
		assert.ok((exits[0].error ?? "").length > 0);
	} finally {
		removeDir(root);
	}
});

test("rpc request timeouts resolve without hanging", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		const slow = await s.request({ type: "test_no_response" }, 30);
		assert.equal(slow.success, false);
		assert.equal(slow.error, "timeout");
		// session still works afterwards
		await new Promise((r) => setTimeout(r, 30));
		const ping = await s.sendCommand("ping", {});
		assert.equal(ping.ok, true);
		const state = await s.request({ type: "get_state" }, 2000);
		assert.equal(state.success, true);
	} finally {
		await h.cleanup();
	}
});

test("P1: fire-and-forget extension_ui_request records map to wire surface events", async () => {
	const h = await startRpc();
	try {
		const s = h.session;
		const res = await s.sendCommand("prompt", { text: "/fake-surface" });
		assert.equal(res.ok, true);
		await waitFor(() => s.state === "idle" && h.events.some((e) => e.type === "state" && e.state === "idle"));

		assert.deepEqual(h.events.filter((e) => e.type === "notice"), [
			{ type: "notice", sessionId: s.id, level: "warning", message: "Heads up" },
			{ type: "notice", sessionId: s.id, level: "info", message: "Plain notice" },
		]);
		assert.deepEqual(h.events.filter((e) => e.type === "status"), [
			{ type: "status", sessionId: s.id, key: "ext", text: "working" },
			{ type: "status", sessionId: s.id, key: "progress", text: "3/5" },
			{ type: "status", sessionId: s.id, key: "ext", text: "done" },
		]);
		assert.deepEqual(h.events.filter((e) => e.type === "widget"), [
			{ type: "widget", sessionId: s.id, key: "w1", placement: "aboveEditor", lines: ["line a", "line b"] },
			{ type: "widget", sessionId: s.id, key: "w2", placement: "belowEditor", lines: ["below 1"] },
		]);
		assert.deepEqual(h.events.find((e) => e.type === "window_title"), { type: "window_title", sessionId: s.id, title: "Fake Title" });
		assert.deepEqual(h.events.find((e) => e.type === "editor_text"), { type: "editor_text", sessionId: s.id, text: "prefill", mode: "set" });
		// fire-and-forget methods never create a pending dialog
		assert.equal(s.pendingUiPrompts.size, 0);

		// dialogs still work alongside surface events
		await s.sendCommand("prompt", { text: "/fake-ui" });
		await waitFor(() => h.events.some((e) => e.type === "ui_prompt"));
		assert.equal(s.pendingUiPrompts.get("ui-1")?.kind, "confirm");
		await s.sendCommand("ui_prompt_result", { requestId: "ui-1", outcome: { answered: true, confirmed: true } });
		await waitFor(() => h.events.filter((e) => e.type === "state" && e.state === "idle").length >= 2);

		// clearing surfaces
		await s.sendCommand("prompt", { text: "/fake-surface-clear" });
		await waitFor(() => h.events.filter((e) => e.type === "status").length === 4);
		await waitFor(() => s.state === "idle");
		assert.deepEqual(h.events.filter((e) => e.type === "status").at(-1), {
			type: "status",
			sessionId: s.id,
			key: "ext",
			text: null,
		});
		assert.deepEqual(h.events.filter((e) => e.type === "widget").at(-1), {
			type: "widget",
			sessionId: s.id,
			key: "w1",
			placement: "aboveEditor",
			lines: null,
		});
		assert.deepEqual(h.events.filter((e) => e.type === "window_title").at(-1), {
			type: "window_title",
			sessionId: s.id,
			title: null,
		});
	} finally {
		await h.cleanup();
	}
});

test("P1: get_commands maps RPC commands to name/description/source", async () => {
	const h = await startRpc();
	try {
		const res = await h.session.sendCommand("get_commands", {});
		assert.deepEqual(res, {
			ok: true,
			data: {
				commands: [
					{ name: "fake-cmd", description: "Fake command", source: "extension" },
					{ name: "pi-web-internal-reload", description: "Internal reload", source: "extension" },
					{ name: "skill:demo", source: "skill" },
					{ name: "tpl", description: "Prompt template", source: "prompt" },
				],
			},
		});
		assert.ok(h.commands().some((c) => c.type === "get_commands"));
	} finally {
		await h.cleanup();
	}
});
