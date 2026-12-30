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

// Hermeticity: this suite may itself execute inside a subagent child process whose environment
// carries PI_SUBAGENT_CHILD=1 (e.g. when run from a pi-subagents worker). Strip ambient
// PI_*SUBAGENT*(CHILD|DEPTH) vars — including cap-style config such as PI_SUBAGENT_MAX_DEPTH,
// i.e. broader than the runtime pattern on purpose — once up front so the ambient environment
// cannot decide whether the directive is injected; the tests that exercise the env branch set
// their own vars explicitly (and restore them).
const SUBAGENT_CHILD_ENV_RE = /^PI_[A-Z0-9_]*SUBAGENT[A-Z0-9_]*(CHILD|DEPTH)$/;
for (const name of Object.keys(process.env)) {
	if (SUBAGENT_CHILD_ENV_RE.test(name)) delete process.env[name];
}

async function harness({ config = { mode: "off" }, ctx: ctxOverrides = {} } = {}) {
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
		...ctxOverrides,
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
	// capability first — no plugin, tool, or parameter name is baked into the prompt
	assert.match(section, /subagent-dispatch tools this install provides/);
	assert.match(section, /task\/todo-list tool/);
	// plugin-agnostic blacklist: no known plugin tool/parameter name may render, so the prompt
	// stays valid whichever subagent plugin (or none) the install loads
	assert.doesNotMatch(
		section,
		/`Agent`|`resume`|steer_subagent|get_subagent_result|SubagentWorkflow|TaskCreate|isolation:\s*"worktree"|worktreeIsolation|run_in_background|workflowScript|gate:/,
	);
	// never claim a specific plugin tool is the only way to dispatch or track
	assert.doesNotMatch(section, /Launch a wave as several `Agent` calls/);
	assert.doesNotMatch(section, /`TaskCreate` one task per work item/);
});

test("the injected section forbids blocking wait / sleep polling after a launch", async () => {
	// The prompt is the only place that states the wake contract; it has to answer the pull of a
	// blocking "wait" call and of sleep / status-file polling in both modes.
	for (const mode of ["on", "swarm"]) {
		const h = await harness({ config: { mode } });
		const section = h.beforeAgentStart().sections.orchestrate;
		assert.match(section, /Launch a wave as several subagent calls in ONE message, then end your turn/);
		assert.match(section, /the delivery mechanism, not a stall/);
		assert.match(section, /wakes you with a new turn carrying its report/);
		assert.match(section, /outstanding subagent work is drained when your turn ends/);
		assert.match(section, /dispatched, waiting on N/);
		assert.match(section, /the last action of a turn is the launch itself/);
		assert.match(section, /no blocking wait call/);
		assert.match(section, /no\s+`sleep` in a shell command/);
		assert.match(section, /status\.json or report files off disk/);
		assert.match(section, /no turn needs a result/);
		assert.match(section, /Reading a report means reading what a finished subagent returned, not/);
		// the rule stays plugin-agnostic: the wait tool is named by its behaviour, never by name
		assert.doesNotMatch(section, /subagent_wait|subagent_status|subagent_reply/);
	}
});

test("swarm mode states that the budget is refilled on wakes, not inside a waiting turn", async () => {
	const swarm = (await harness({ config: { mode: "swarm" } })).beforeAgentStart().sections.orchestrate;
	const on = (await harness({ config: { mode: "on" } })).beforeAgentStart().sections.orchestrate;
	assert.match(swarm, /Refilling happens on wakes/);
	assert.match(swarm, /never inside one turn spent waiting/);
	assert.doesNotMatch(on, /Refilling happens on wakes/);
});

test("no directive is injected into a subprocess subagent session (PI_*SUBAGENT* env convention)", async () => {
	process.env.PI_SUBAGENT_CHILD = "1";
	try {
		const h = await harness({ config: { mode: "swarm" } });
		assert.equal("orchestrate" in h.beforeAgentStart().sections, false);
	} finally {
		delete process.env.PI_SUBAGENT_CHILD;
	}
});

test("the env check matches the PI_*SUBAGENT*(CHILD|DEPTH) naming convention, not one plugin's exact name", async () => {
	process.env.PI_EXAMPLE_SUBAGENT_DEPTH = "2";
	try {
		const h = await harness({ config: { mode: "swarm" } });
		assert.equal("orchestrate" in h.beforeAgentStart().sections, false);
	} finally {
		delete process.env.PI_EXAMPLE_SUBAGENT_DEPTH;
	}
});

test("cap-style config vars are not child markers: PI_SUBAGENT_MAX_DEPTH=2 keeps the directive", async () => {
	process.env.PI_SUBAGENT_MAX_DEPTH = "2";
	try {
		const h = await harness({ config: { mode: "swarm" } });
		assert.match(h.beforeAgentStart().sections.orchestrate, /<orchestrate mode="swarm">/);
	} finally {
		delete process.env.PI_SUBAGENT_MAX_DEPTH;
	}
});

// Locks the verifier-probed env-name semantics. MATCH: PI_SUBAGENT_CHILD, PI_SUBAGENT_DEPTH,
// PI_EXAMPLE_SUBAGENT_DEPTH. nomatch: cap config, suffix caps, plurals, bare/unprefixed names,
// trailing junk, other tools' vars.
test("env-name semantics: child/depth markers count, cap config and lookalikes do not", async () => {
	const childNames = ["PI_SUBAGENT_CHILD", "PI_SUBAGENT_DEPTH", "PI_EXAMPLE_SUBAGENT_DEPTH"];
	const nonChildNames = [
		"PI_SUBAGENT_MAX_DEPTH",
		"PI_SUBAGENT_DEPTH_MAX",
		"PI_SUBAGENT_CHILDREN",
		"PI_SUBAGENT",
		"SUBAGENT_CHILD",
		"PI_SUBAGENT_CHILD_X",
		"PI_TELEGRAM_CHILD",
		"PI_WEB_STATUS",
	];
	try {
		for (const name of childNames) {
			process.env[name] = "1";
			const h = await harness({ config: { mode: "swarm" } });
			assert.equal("orchestrate" in h.beforeAgentStart().sections, false, `${name}=1 must suppress injection`);
			delete process.env[name];
		}
		for (const name of nonChildNames) {
			process.env[name] = "2";
			const h = await harness({ config: { mode: "swarm" } });
			assert.match(
				h.beforeAgentStart().sections.orchestrate,
				/<orchestrate mode="swarm">/,
				`${name}=2 must keep injection`,
			);
			delete process.env[name];
		}
	} finally {
		for (const name of [...childNames, ...nonChildNames]) delete process.env[name];
	}
});

// Value verdicts per verifier probe: 1/2/10 are child markers; 0/01/true/""/-1/1.0/"1 " are not.
test("env-value semantics: only positive integers count as child markers", async () => {
	try {
		for (const value of ["1", "2", "10"]) {
			process.env.PI_SUBAGENT_DEPTH = value;
			const h = await harness({ config: { mode: "swarm" } });
			assert.equal("orchestrate" in h.beforeAgentStart().sections, false, `PI_SUBAGENT_DEPTH=${value} must suppress injection`);
		}
		delete process.env.PI_SUBAGENT_DEPTH;
		for (const value of ["0", "01", "true", "", "-1", "1.0", "1 "]) {
			process.env.PI_SUBAGENT_DEPTH = value;
			const h = await harness({ config: { mode: "swarm" } });
			assert.match(
				h.beforeAgentStart().sections.orchestrate,
				/<orchestrate mode="swarm">/,
				`PI_SUBAGENT_DEPTH=${JSON.stringify(value)} must keep injection`,
			);
		}
	} finally {
		delete process.env.PI_SUBAGENT_DEPTH;
	}
});

test("no directive is injected into an in-process subagent session (print + no UI + parentSession)", async () => {
	const h = await harness({
		config: { mode: "swarm" },
		ctx: {
			mode: "print",
			hasUI: false,
			sessionManager: { getHeader: () => ({ parentSession: "/tmp/parent/session.jsonl" }) },
		},
	});
	assert.equal("orchestrate" in h.beforeAgentStart().sections, false);
});

test("a top-level print run (no parentSession header) is still the dispatcher and gets the directive", async () => {
	const h = await harness({ config: { mode: "swarm" }, ctx: { mode: "print", hasUI: false } });
	assert.match(h.beforeAgentStart().sections.orchestrate, /<orchestrate mode="swarm">/);
});

test("shipped config.example.json keeps mode off", () => {
	// config.json is user configuration — never assert on it here.
	const raw = JSON.parse(readFileSync(new URL("./config.example.json", import.meta.url), "utf8"));
	assert.equal(raw.mode, "off");
});
