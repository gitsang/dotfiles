import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import * as path from "node:path";
import test from "node:test";
import * as url from "node:url";
import { SourceTextModule, SyntheticModule } from "node:vm";

// Run with: node --experimental-vm-modules --test index.test.ts
const indexSource = stripTypeScriptTypes(readFileSync(new URL("./index.ts", import.meta.url), "utf8"));
const promptsSource = stripTypeScriptTypes(readFileSync(new URL("./prompts.ts", import.meta.url), "utf8"));

async function harness({ config = { mode: "off" } } = {}) {
	const files = new Map([["/extension/config.json", JSON.stringify(config)]]);
	const statuses = new Map();

	const promptsModule = new SourceTextModule(promptsSource, {
		initializeImportMeta: (meta) => { meta.url = "file:///extension/prompts.ts"; },
	});
	await promptsModule.link((specifier) => {
		throw new Error(`Unexpected prompts dependency: ${specifier}`);
	});
	await promptsModule.evaluate();

	const dependencies = {
		"@earendil-works/pi-coding-agent": {},
		"@earendil-works/pi-tui": {},
		"../pi-status/render.ts": { setExternalStatus: (key, value) => statuses.set(key, value) },
		"node:fs": {
			existsSync: (filename) => files.has(filename),
			readFileSync: (filename) => {
				if (!files.has(filename)) throw new Error("ENOENT");
				return files.get(filename);
			},
			appendFileSync: (filename, data) => files.set(filename, (files.get(filename) ?? "") + data),
		},
		"node:path": path,
		"node:url": url,
	};
	const module = new SourceTextModule(indexSource, {
		initializeImportMeta: (meta) => { meta.url = "file:///extension/index.ts"; },
	});
	await module.link((specifier) => {
		if (specifier === "./prompts.ts") return promptsModule;
		const exports = dependencies[specifier];
		assert.ok(exports, `Unexpected dependency: ${specifier}`);
		return new SyntheticModule(Object.keys(exports), function () {
			for (const [key, value] of Object.entries(exports)) this.setExport(key, value);
		});
	});
	await module.evaluate();

	const events = new Map();
	const commands = new Map();
	const notices = [];
	const ctx = {
		cwd: "/project",
		hasUI: true,
		ui: { notify: (text, level) => notices.push({ text, level }) },
	};
	module.namespace.default({
		on: (name, handler) => events.set(name, handler),
		registerCommand: (name, command) => commands.set(name, command),
	});

	const start = () => events.get("session_start")({}, ctx);
	start();

	return {
		ctx,
		statuses,
		notices,
		start,
		command: (args) => commands.get("pi-orchestrate").handler(args, ctx),
		status: async () => {
			await commands.get("pi-orchestrate").handler("status", ctx);
			return notices.at(-1).text;
		},
		beforeAgentStart: () => {
			const spo = { sections: {}, promptGuidelines: [] };
			events.get("before_agent_start")({ systemPromptOptions: spo }, ctx);
			return spo;
		},
	};
}

test("config mode: swarm starts in swarm and injects the swarm section", async () => {
	const h = await harness({ config: { mode: "swarm" } });
	assert.equal(h.statuses.get("orchestrate"), "orchestrate:swarm");
	const status = await h.status();
	assert.match(status, /^orchestrate: swarm \(from config\)/);
	assert.match(status, /each session starts in mode "swarm"/);
	const spo = h.beforeAgentStart();
	assert.match(spo.sections.orchestrate, /<orchestrate mode="swarm">/);
});

test("invalid mode warns and falls back to off", async () => {
	const h = await harness({ config: { mode: "bogus" } });
	assert.equal(h.notices[0].level, "warning");
	assert.match(h.notices[0].text, /1 config warning/);
	assert.equal(h.statuses.get("orchestrate"), undefined);
	const status = await h.status();
	assert.match(status, /^orchestrate: off \(from config\)/);
	assert.match(status, /mode must be "off", "on" or "swarm"/);
	const spo = h.beforeAgentStart();
	assert.equal("orchestrate" in spo.sections, false);
});

test("slash command overrides for the session only; session_start reverts to config", async () => {
	const h = await harness({ config: { mode: "off" } });
	assert.equal(h.statuses.get("orchestrate"), undefined);
	assert.equal("orchestrate" in h.beforeAgentStart().sections, false);

	await h.command("on");
	assert.equal(h.statuses.get("orchestrate"), "orchestrate:on");
	assert.match(h.beforeAgentStart().sections.orchestrate, /<orchestrate mode="on">/);
	assert.match(await h.status(), /^orchestrate: on \(from session override\)/);

	h.start();
	assert.equal(h.statuses.get("orchestrate"), undefined);
	assert.equal("orchestrate" in h.beforeAgentStart().sections, false);
	assert.match(await h.status(), /^orchestrate: off \(from config\)/);
});

test("config mode: off is the default and injects nothing", async () => {
	const h = await harness();
	assert.equal(h.statuses.get("orchestrate"), undefined);
	const spo = h.beforeAgentStart();
	assert.equal("orchestrate" in spo.sections, false);
	assert.match(await h.status(), /^orchestrate: off \(from config\)/);
});

test("the injected section requires the dispatcher to track progress with tasks", async () => {
	// Pin the requirement itself (capability + imperative phrasing), not the example tool names in
	// parentheses: dropping those examples must not fail this test.
	for (const mode of ["on", "swarm"]) {
		const h = await harness({ config: { mode } });
		const section = h.beforeAgentStart().sections.orchestrate;
		assert.match(section, /## What is yours/);
		assert.match(section, /if the install gives you a task\/todo-list tool/);
		assert.match(section, /make one task per work item/);
		assert.match(section, /update its status/);
		assert.match(section, /read the list back before each wave/);
		assert.match(section, /keep the task list showing that same state/);
	}
});

test("the injected section phrases tool needs as soft, capability-level dependencies", async () => {
	const h = await harness({ config: { mode: "on" } });
	const section = h.beforeAgentStart().sections.orchestrate;
	// capability first, plugin example names only in parentheses
	assert.match(section, /subagent-dispatch tools this install provides/);
	assert.match(section, /task\/todo-list tool/);
	assert.match(section, /here: `Agent`, `resume`, `steer_subagent`/);
	assert.match(section, /here: `TaskCreate`/);
	// never claim a specific plugin tool is the only way to dispatch or track
	assert.doesNotMatch(section, /Launch a wave as several `Agent` calls/);
	assert.doesNotMatch(section, /`TaskCreate` one task per work item/);
});

test("shipped config.example.json keeps mode off", () => {
	// config.json is user configuration — never assert on it here.
	const raw = JSON.parse(readFileSync(new URL("./config.example.json", import.meta.url), "utf8"));
	assert.equal(raw.mode, "off");
});
