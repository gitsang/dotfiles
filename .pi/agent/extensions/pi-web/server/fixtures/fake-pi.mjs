#!/usr/bin/env node
// Minimal fake `pi --mode rpc` used by pi-web tests. Never calls model APIs.
// Behaviour is scripted by prompt text:
//   contains "/fake-tools" -> emits tool_start/tool_update/tool_end + thinking/text deltas
//   contains "/fake-slow"  -> stays streaming until abort (or 5s safety timeout)
//   contains "/fake-ui"    -> emits extension_ui_request confirm, waits for response,
//                             then replies with the response echoed in message text
//   contains "/fake-surface" -> emits fire-and-forget extension_ui_request records
//                             (notify/setStatus/setWidget/setTitle/set_editor_text)
//   contains "/fake-surface-clear" -> clears status/widget/title surfaces
//   contains "/fake-preflight" -> delays the `prompt` response by
//                             FAKE_PI_PREFLIGHT_MS (default 250) before acking and
//                             running the message (slow prompt preflight)
// Env:
//   FAKE_PI_LOG          append every received command record (JSONL)
//   FAKE_PI_SESSION_DIR  write session JSONL files here
//   FAKE_PI_ID           fixed session id for new sessions (default fake-<n>)
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const logFile = process.env.FAKE_PI_LOG || "";
const sessionsDir = process.env.FAKE_PI_SESSION_DIR || process.env.PI_CODING_AGENT_SESSION_DIR || "";
const cwd = process.cwd();
const ignoreSigterm = process.env.FAKE_PI_IGNORE_SIGTERM === "1";

let sessionFile = null;
const sIdx = argv.indexOf("--session");
if (sIdx >= 0) sessionFile = argv[sIdx + 1] ?? null;

let entries = [];
let leafId = null;
let entrySeq = 0;
let sessionName = null;
let messageCount = 0;
let streaming = false;
let stopped = false;
const queued = [];
let uiWaiters = new Map();
let pendingAssistantTs = null;

function logCommand(record) {
	if (!logFile) return;
	try {
		appendFileSync(logFile, `${JSON.stringify(record)}\n`);
	} catch {
		// ignore
	}
}

logCommand({ type: "__startup", argv, disable: process.env.PI_WEB_DISABLE ?? null, cwd });

function send(record) {
	process.stdout.write(`${JSON.stringify(record)}\n`);
}

function respond(id, command, success, data, error) {
	const out = { id, type: "response", command, success };
	if (data !== undefined) out.data = data;
	if (error !== undefined) out.error = error;
	send(out);
}

function projectDirName(path) {
	return `--${path.replace(/^\/+/, "").replace(/[/\\:]/g, "-")}--`;
}

function makeSessionFile(id) {
	if (!sessionsDir) return null;
	const dir = join(sessionsDir, projectDirName(cwd));
	mkdirSync(dir, { recursive: true });
	const ts = new Date().toISOString().replace(/[:.]/g, "-");
	return join(dir, `${ts}_${id}.jsonl`);
}

let sessionId = process.env.FAKE_PI_ID || `fake-${process.pid}-${Math.floor(Math.random() * 1e6)}`;
const createdAt = new Date().toISOString();

function loadExisting(file) {
	if (!file || !existsSync(file)) return;
	const lines = readFileSync(file, "utf8").split("\n").filter((l) => l.trim().length > 0);
	for (const line of lines) {
		let parsed;
		try {
			parsed = JSON.parse(line);
		} catch {
			continue;
		}
		if (parsed && parsed.type === "session" && !parsed.id) continue;
		if (parsed && parsed.type === "session") {
			if (typeof parsed.id === "string" && parsed.id) sessionId = parsed.id;
			if (typeof parsed.cwd === "string" && parsed.cwd) {
				// keep process cwd
			}
			continue;
		}
		entries.push(parsed);
		if (parsed && typeof parsed.id === "string" && parsed.id) leafId = parsed.id;
		if (parsed && parsed.type === "message" && parsed.message && parsed.message.role !== "system") messageCount += 1;
	}
}

if (sessionFile) {
	loadExisting(sessionFile);
} else {
	sessionFile = makeSessionFile(sessionId);
}
if (sessionFile && !existsSync(sessionFile)) {
	mkdirSync(join(sessionFile, ".."), { recursive: true });
	writeFileSync(
		sessionFile,
		`${JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: createdAt, cwd })}\n`,
	);
}

const state = {
	model: { provider: "fake", id: "fake-model", name: "Fake Model", contextWindow: 1000 },
	thinkingLevel: "medium",
};

const MODELS = [
	{ provider: "fake", id: "fake-model", name: "Fake Model", contextWindow: 1000 },
	{ provider: "fake", id: "fake-other", name: "Fake Other", contextWindow: 2000 },
];
const LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

function appendEntry(entry) {
	entry.id = entry.id || `e${++entrySeq}`;
	entry.parentId = leafId;
	entry.timestamp = new Date().toISOString();
	entries.push(entry);
	leafId = entry.id;
	if (entry.type === "message" && entry.message && entry.message.role !== "system") messageCount += 1;
	if (sessionFile) {
		try {
			appendFileSync(sessionFile, `${JSON.stringify(entry)}\n`);
		} catch {
			// ignore
		}
	}
}

function emitMessage(role, content) {
	const ts = Date.now();
	const message = { role, content, timestamp: ts };
	if (role === "assistant") {
		Object.assign(message, {
			api: "fake-api",
			provider: state.model.provider,
			model: state.model.id,
			usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "stop",
		});
	}
	send({ type: "message_start", message });
	send({ type: "message_end", message });
	appendEntry({ type: "message", message });
	return message;
}

function runPrompt(text) {
	const run = () => {
		streaming = true;
		send({ type: "agent_start" });
		emitMessage("user", text);
		if (text.includes("/fake-slow")) {
			pendingAssistantTs = Date.now();
			const partial = { role: "assistant", content: [{ type: "text", text: "slow " }], timestamp: pendingAssistantTs };
			send({ type: "message_start", message: partial });
			send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "slow " } });
			// Wait for abort (safety timer so tests cannot hang forever).
			const timer = setTimeout(() => {
				if (!streaming) return;
				finishRun(true, "slow safety");
			}, 8000);
			slowTimer = timer;
			return;
		}
		if (text.includes("/fake-tools")) {
			const ts = Date.now();
			send({ type: "message_start", message: { role: "assistant", content: [], timestamp: ts } });
			send({ type: "tool_execution_start", toolCallId: "call_1", toolName: "bash", args: { command: "echo hi" } });
			send({
				type: "tool_execution_update",
				toolCallId: "call_1",
				toolName: "bash",
				args: { command: "echo hi" },
				partialResult: { content: [{ type: "text", text: "partial output" }], details: {} },
			});
			send({
				type: "tool_execution_end",
				toolCallId: "call_1",
				toolName: "bash",
				result: { content: [{ type: "text", text: "hi" }] },
				isError: false,
				durationMs: 42,
			});
			send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "thinking_delta", contentIndex: 0, delta: "hmm" } });
			send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "hello " } });
			send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 1, delta: "world" } });
			emitMessage("assistant", [{ type: "text", text: "hello world" }]);
			send({ type: "agent_settled", aborted: false });
			finishRun(false);
			return;
		}
		if (text.includes("/fake-ui")) {
			const uiId = "ui-1";
			send({ type: "extension_ui_request", id: uiId, method: "confirm", title: "Proceed?", message: "Are you sure?", timeout: 5000 });
			uiWaiters.set(uiId, (response) => {
				const echoed = JSON.stringify(response);
				const message = { role: "assistant", content: [{ type: "text", text: `ui-response:${echoed}` }], api: "fake-api", provider: state.model.provider, model: state.model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "stop", timestamp: Date.now() };
				send({ type: "message_start", message });
				send({ type: "message_end", message });
				appendEntry({ type: "message", message });
				send({ type: "agent_settled", aborted: false });
				finishRun(false);
			});
			return;
		}
		if (text.includes("/fake-surface-clear")) {
			send({ type: "extension_ui_request", id: "ui-c1", method: "setStatus", statusKey: "ext" });
			send({ type: "extension_ui_request", id: "ui-c2", method: "setWidget", widgetKey: "w1" });
			send({ type: "extension_ui_request", id: "ui-c3", method: "setTitle", title: "" });
			emitMessage("assistant", [{ type: "text", text: "surfaces cleared" }]);
			finishRun(false);
			return;
		}
		if (text.includes("/fake-surface")) {
			send({ type: "extension_ui_request", id: "ui-n1", method: "notify", message: "Heads up", notifyType: "warning" });
			send({ type: "extension_ui_request", id: "ui-n2", method: "notify", message: "Plain notice" });
			send({ type: "extension_ui_request", id: "ui-s1", method: "setStatus", statusKey: "ext", statusText: "working" });
			send({ type: "extension_ui_request", id: "ui-s2", method: "setStatus", statusKey: "progress", statusText: "3/5" });
			send({ type: "extension_ui_request", id: "ui-s3", method: "setStatus", statusKey: "ext", statusText: "done" });
			send({ type: "extension_ui_request", id: "ui-w1", method: "setWidget", widgetKey: "w1", widgetLines: ["line a", "line b"], widgetPlacement: "aboveEditor" });
			send({ type: "extension_ui_request", id: "ui-w2", method: "setWidget", widgetKey: "w2", widgetLines: ["below 1"], widgetPlacement: "belowEditor" });
			send({ type: "extension_ui_request", id: "ui-t1", method: "setTitle", title: "Fake Title" });
			send({ type: "extension_ui_request", id: "ui-e1", method: "set_editor_text", text: "prefill" });
			// unsupported in RPC mode: must be ignored gracefully
			send({ type: "extension_ui_request", id: "ui-h1", method: "setHeader", title: "nope" });
			emitMessage("assistant", [{ type: "text", text: "surfaces set" }]);
			finishRun(false);
			return;
		}
		const ts = Date.now();
		send({ type: "message_start", message: { role: "assistant", content: [], timestamp: ts } });
		send({ type: "message_update", usage: {}, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: `echo: ${text}` } });
		emitMessage("assistant", [{ type: "text", text: `echo: ${text}` }]);
		send({ type: "agent_settled", aborted: false });
		finishRun(false);
	};
	run();
}

let slowTimer = null;

function finishRun(aborted, finalText) {
	if (slowTimer) {
		clearTimeout(slowTimer);
		slowTimer = null;
	}
	if (aborted) {
		const text = finalText || "slow aborted";
		const message = { role: "assistant", content: [{ type: "text", text }], api: "fake-api", provider: state.model.provider, model: state.model.id, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: "aborted", timestamp: Date.now() };
		send({ type: "message_end", message });
		appendEntry({ type: "message", message });
	}
	pendingAssistantTs = null;
	streaming = false;
	send({ type: "agent_settled", aborted: Boolean(aborted) });
	flushQueued();
}

function flushQueued() {
	if (streaming || queued.length === 0 || stopped) return;
	const next = queued.shift();
	runPrompt(next);
}

function handleCommand(record) {
	const id = record.id;
	const type = record.type;
	logCommand(record);
	if (type === "test_no_response") return; // deliberate silence for timeout tests
	switch (type) {
		case "get_state":
			respond(id, "get_state", true, {
				model: state.model,
				thinkingLevel: state.thinkingLevel,
				isStreaming: streaming,
				isCompacting: false,
				steeringMode: "all",
				followUpMode: "one-at-a-time",
				sessionFile,
				sessionId,
				...(sessionName ? { sessionName } : {}),
				autoCompactionEnabled: true,
				messageCount,
				pendingMessageCount: queued.length,
			});
			return;
		case "get_messages":
			respond(id, "get_messages", true, { messages: entries.filter((e) => e.type === "message").map((e) => e.message) });
			return;
		case "get_entries":
			respond(id, "get_entries", true, { entries, leafId });
			return;
		case "get_available_models":
			respond(id, "get_available_models", true, { models: MODELS });
			return;
		case "get_commands":
			respond(id, "get_commands", true, {
				commands: [
					{
						name: "fake-cmd",
						description: "Fake command",
						source: "extension",
						sourceInfo: { path: "/tmp/fake-cmd.js", source: "local", scope: "user", origin: "top-level" },
					},
					{ name: "pi-web-internal-reload", description: "Internal reload", source: "extension" },
					{ name: "skill:demo", source: "skill" },
					{ name: "tpl", description: "Prompt template", source: "prompt", sourceInfo: { path: "/tmp/tpl.md" } },
				],
			});
			return;
		case "get_session_stats":
			respond(id, "get_session_stats", true, {
				sessionFile,
				sessionId,
				totalMessages: messageCount,
				contextUsage: { tokens: 100, contextWindow: 1000, percent: 10 },
			});
			return;
		case "prompt": {
			const message = String(record.message ?? "");
			if (message === "/pi-web-internal-reload") {
				respond(id, "prompt", true, { disposition: "handled" });
				return;
			}
			if (streaming) {
				respond(id, "prompt", false, undefined, "Agent is streaming; specify streamingBehavior to queue the message");
				return;
			}
			if (message.includes("/fake-preflight")) {
				// pi answers `prompt` only once its preflight succeeded; simulate a preflight
				// that outlives the caller's prompt timeout while the message still runs.
				const delay = Number(process.env.FAKE_PI_PREFLIGHT_MS || 250);
				setTimeout(() => {
					respond(id, "prompt", true, { disposition: "started" });
					runPrompt(message);
				}, delay);
				return;
			}
			respond(id, "prompt", true, { disposition: "started" });
			runPrompt(message);
			return;
		}
		case "steer":
		case "follow_up": {
			if (!streaming) {
				respond(id, "prompt", true, { disposition: "started" });
				runPrompt(String(record.message ?? ""));
				return;
			}
			queued.push(String(record.message ?? ""));
			respond(id, type, true, { disposition: "queued" });
			return;
		}
		case "abort": {
			if (slowTimer) {
				clearTimeout(slowTimer);
				slowTimer = null;
			}
			if (streaming) finishRun(true);
			respond(id, "abort", true);
			return;
		}
		case "set_model": {
			const model = MODELS.find((m) => m.provider === record.provider && m.id === record.modelId);
			if (!model) {
				respond(id, "set_model", false, undefined, `Model not found: ${record.provider}/${record.modelId}`);
				return;
			}
			state.model = model;
			respond(id, "set_model", true, model);
			return;
		}
		case "set_thinking_level": {
			if (!LEVELS.includes(record.level)) {
				respond(id, "set_thinking_level", false, undefined, `Invalid thinking level: ${record.level}`);
				return;
			}
			state.thinkingLevel = record.level;
			respond(id, "set_thinking_level", true);
			send({ type: "thinking_level_changed", level: record.level });
			return;
		}
		case "compact": {
			send({ type: "compaction_start", reason: "manual" });
			respond(id, "compact", true, {
				summary: "compacted summary",
				firstKeptEntryId: entries.length > 0 ? entries[0].id : null,
				tokensBefore: 100,
				estimatedTokensAfter: 10,
			});
			send({ type: "compaction_end", reason: "manual", result: { summary: "compacted summary", firstKeptEntryId: entries.length > 0 ? entries[0].id : null, tokensBefore: 100 }, aborted: false, willRetry: false });
			return;
		}
		case "new_session": {
			sessionId = `fake-new-${Math.floor(Math.random() * 1e6)}`;
			sessionFile = makeSessionFile(sessionId);
			entries = [];
			leafId = null;
			entrySeq = 0;
			messageCount = 0;
			sessionName = null;
			queued.length = 0;
			if (sessionFile) {
				writeFileSync(sessionFile, `${JSON.stringify({ type: "session", version: 3, id: sessionId, timestamp: new Date().toISOString(), cwd })}\n`);
			}
			respond(id, "new_session", true, { cancelled: false });
			return;
		}
		case "set_session_name": {
			sessionName = String(record.name ?? "") || null;
			respond(id, "set_session_name", true);
			return;
		}
		case "extension_ui_response": {
			const waiter = uiWaiters.get(record.id);
			if (waiter) {
				uiWaiters.delete(record.id);
				waiter(record);
			}
			return;
		}
		default:
			respond(id, String(type), false, undefined, `Unknown command: ${type}`);
	}
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	let nl = buffer.indexOf("\n");
	while (nl !== -1) {
		let line = buffer.slice(0, nl);
		buffer = buffer.slice(nl + 1);
		if (line.endsWith("\r")) line = line.slice(0, -1);
		if (line.trim().length > 0) {
			try {
				const record = JSON.parse(line);
				if (record && typeof record === "object") handleCommand(record);
			} catch {
				send({ type: "response", command: "parse", success: false, error: "Failed to parse command" });
			}
		}
		nl = buffer.indexOf("\n");
	}
});
process.stdin.on("end", () => {
	stopped = true;
	if (ignoreSigterm) return; // stubborn child: lingers on stdin EOF + ignores SIGTERM
	process.exit(0);
});
// Keep the event loop alive even after stdin closes when being stubborn.
if (ignoreSigterm) setInterval(() => {}, 1000);
process.on("SIGTERM", () => {
	if (ignoreSigterm) return;
	process.exit(0);
});
// Write a stderr diagnostic line (must not be parsed as protocol).
process.stderr.write("fake-pi started\n");
