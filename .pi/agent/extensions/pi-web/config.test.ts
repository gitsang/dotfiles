import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DEFAULT_PI_WEB_CONFIG, defaultConfigPath, loadConfig } from "./config.ts";
import {
	isDeliverAs,
	isHandoffReason,
	isRecord,
	isThinkingLevel,
	isUiPromptMode,
	resolveSocketPath,
} from "./protocol.ts";

function tempDir(t: test.TestContext): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-web-config-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

test("loadConfig returns defaults when the file is missing", (t) => {
	const dir = tempDir(t);
	const result = loadConfig({ configPath: join(dir, "pi-web.json") });
	assert.equal(result.found, false);
	assert.deepEqual(result.config, { enabled: true, socket: null, uiPrompt: "both" });
	assert.deepEqual(result.config, DEFAULT_PI_WEB_CONFIG);
	assert.deepEqual(result.warnings, []);
});

test("PI_WEB_DISABLE=1 disables the extension regardless of config", (t) => {
	const dir = tempDir(t);
	const path = join(dir, "pi-web.json");
	writeFileSync(path, JSON.stringify({ enabled: true }));
	const result = loadConfig({ configPath: path, env: { PI_WEB_DISABLE: "1" } });
	assert.equal(result.config.enabled, false);
	assert.equal(result.found, false);
	// anything other than "1" leaves config untouched
	const other = loadConfig({ configPath: path, env: { PI_WEB_DISABLE: "0" } });
	assert.equal(other.config.enabled, true);
});

test("loadConfig reads a valid config and ignores unknown fields", (t) => {
	const dir = tempDir(t);
	const path = join(dir, "pi-web.json");
	writeFileSync(
		path,
		JSON.stringify({ enabled: false, socket: "/run/pi-web/custom.sock", uiPrompt: "web", futureField: { x: 1 } }),
	);
	const result = loadConfig({ configPath: path });
	assert.equal(result.found, true);
	assert.deepEqual(result.config, { enabled: false, socket: "/run/pi-web/custom.sock", uiPrompt: "web" });
	assert.deepEqual(result.warnings, []);
});

test("loadConfig fills partial configs with defaults", (t) => {
	const dir = tempDir(t);
	const path = join(dir, "pi-web.json");
	writeFileSync(path, JSON.stringify({ uiPrompt: "off" }));
	const result = loadConfig({ configPath: path });
	assert.deepEqual(result.config, { enabled: true, socket: null, uiPrompt: "off" });
	assert.deepEqual(result.warnings, []);
});

test("loadConfig treats empty/null socket as unset", (t) => {
	const dir = tempDir(t);
	for (const socket of [null, "", "   "]) {
		const path = join(dir, `pi-web-${String(socket)}.json`);
		writeFileSync(path, JSON.stringify({ socket }));
		const result = loadConfig({ configPath: path });
		assert.equal(result.config.socket, null);
		assert.deepEqual(result.warnings, []);
	}
});

test("loadConfig falls back to defaults with warnings on invalid JSON or non-object", (t) => {
	const dir = tempDir(t);
	const badJson = join(dir, "bad.json");
	writeFileSync(badJson, "{ not json");
	const badResult = loadConfig({ configPath: badJson });
	assert.equal(badResult.found, true);
	assert.deepEqual(badResult.config, DEFAULT_PI_WEB_CONFIG);
	assert.equal(badResult.warnings.length, 1);
	assert.match(badResult.warnings[0] ?? "", /invalid JSON/);

	const arrayPath = join(dir, "array.json");
	writeFileSync(arrayPath, "[1,2,3]");
	const arrayResult = loadConfig({ configPath: arrayPath });
	assert.deepEqual(arrayResult.config, DEFAULT_PI_WEB_CONFIG);
	assert.equal(arrayResult.warnings.length, 1);
});

test("loadConfig warns and keeps defaults for wrong field types", (t) => {
	const dir = tempDir(t);
	const path = join(dir, "pi-web.json");
	writeFileSync(path, JSON.stringify({ enabled: "yes", socket: 42, uiPrompt: "sometimes" }));
	const result = loadConfig({ configPath: path });
	assert.deepEqual(result.config, DEFAULT_PI_WEB_CONFIG);
	assert.equal(result.warnings.length, 3);
});

test("loadConfig preserves valid fields when another field is invalid", (t) => {
	const dir = tempDir(t);
	const path = join(dir, "pi-web.json");
	writeFileSync(path, JSON.stringify({ enabled: false, uiPrompt: "sometimes" }));
	const result = loadConfig({ configPath: path });
	assert.deepEqual(result.config, { enabled: false, socket: null, uiPrompt: "both" });
	assert.equal(result.warnings.length, 1);
});

test("defaultConfigPath honours PI_CODING_AGENT_DIR, then homeDir", () => {
	assert.equal(
		defaultConfigPath({ env: { PI_CODING_AGENT_DIR: "/custom/agent" }, homeDir: "/home/x" }),
		join("/custom/agent", "pi-web.json"),
	);
	assert.equal(defaultConfigPath({ env: {}, homeDir: "/home/x" }), join("/home/x", ".pi", "agent", "pi-web.json"));
	assert.equal(
		defaultConfigPath({ env: { PI_CODING_AGENT_DIR: "   " }, homeDir: "/home/x" }),
		join("/home/x", ".pi", "agent", "pi-web.json"),
	);
});

test("loadConfig resolves PI_CODING_AGENT_DIR from env when no explicit path", (t) => {
	const dir = tempDir(t);
	writeFileSync(join(dir, "pi-web.json"), JSON.stringify({ uiPrompt: "web" }));
	const result = loadConfig({ env: { PI_CODING_AGENT_DIR: dir }, homeDir: "/nonexistent-home" });
	assert.equal(result.path, join(dir, "pi-web.json"));
	assert.equal(result.config.uiPrompt, "web");
	assert.equal(result.found, true);
});

test("resolveSocketPath precedence: env > config > XDG > /tmp fallback", () => {
	const base = { uid: 1000 };
	// env wins over everything
	assert.equal(
		resolveSocketPath({
			...base,
			env: { PI_WEB_SOCKET: "/env.sock", XDG_RUNTIME_DIR: "/run/user/1000" },
			configSocket: "/config.sock",
		}),
		"/env.sock",
	);
	// empty/whitespace env is ignored
	assert.equal(
		resolveSocketPath({
			...base,
			env: { PI_WEB_SOCKET: "  ", XDG_RUNTIME_DIR: "/run/user/1000" },
			configSocket: "/config.sock",
		}),
		"/config.sock",
	);
	// config wins over XDG and fallback
	assert.equal(
		resolveSocketPath({ ...base, env: { XDG_RUNTIME_DIR: "/run/user/1000" }, configSocket: "/config.sock" }),
		"/config.sock",
	);
	// empty/null config falls through to XDG
	assert.equal(
		resolveSocketPath({ ...base, env: { XDG_RUNTIME_DIR: "/run/user/1000" }, configSocket: "  " }),
		"/run/user/1000/pi-web/agent.sock",
	);
	// relative XDG is ignored
	assert.equal(resolveSocketPath({ ...base, env: { XDG_RUNTIME_DIR: "relative/run" } }), "/tmp/pi-web-1000/agent.sock");
	// fallback
	assert.equal(resolveSocketPath({ uid: 42, env: {} }), "/tmp/pi-web-42/agent.sock");
});

test("protocol runtime guards", () => {
	assert.equal(isRecord({}), true);
	assert.equal(isRecord([]), false);
	assert.equal(isRecord(null), false);
	assert.equal(isThinkingLevel("high"), true);
	assert.equal(isThinkingLevel("max"), true);
	assert.equal(isThinkingLevel("turbo"), false);
	assert.equal(isThinkingLevel(3), false);
	assert.equal(isUiPromptMode("off"), true);
	assert.equal(isUiPromptMode("web"), true);
	assert.equal(isUiPromptMode("both"), true);
	assert.equal(isUiPromptMode("terminal"), false);
	assert.equal(isHandoffReason("new"), true);
	assert.equal(isHandoffReason("reload"), true);
	assert.equal(isHandoffReason("quit"), false);
	assert.equal(isHandoffReason("startup"), false);
	assert.equal(isDeliverAs("steer"), true);
	assert.equal(isDeliverAs("followUp"), true);
	assert.equal(isDeliverAs("nextTurn"), false);
});
