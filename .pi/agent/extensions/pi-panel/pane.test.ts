import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import test, { after, afterEach, before } from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { TmuxSidebar } from "./pane.ts";
import { sidebarGuardValue, sidebarLayoutHookArgs, sidebarResizeHookArgs } from "./sidebar-resize.ts";
import type { TmuxSidebarConfig, TmuxSidebarOptions } from "./pane.ts";

const environment: NodeJS.ProcessEnv = {
	TMUX: "/tmp/tmux-1000/default,42,0",
	TMUX_PANE: "%1",
};

const baseConfig: TmuxSidebarConfig = {
	enabled: true,
	width: 34,
	allSessions: true,
	exitWhenEmptySeconds: 600,
	// Legacy per-pane watch: keeps every exact-argv expectation below byte-identical.
	// Daemon forwarding is covered by the dedicated --renderer tests.
	renderer: "local",
};

// Test isolation: no test in this file outside the opt-in e2e block may reach the real tmux
// binary or the live tmux server. (1) process.env loses TMUX/TMUX_PANE and gets a private
// TMUX_TMPDIR for the whole file, (2) in-process callers must inject a runner — `refuseTmux`
// records the argv and throws so a missing injection fails the test, (3) child CLI processes
// get a PATH holding only a recording `tmux` shim that exits 127.
const tmuxAttempts: string[][] = [];

const refuseTmux = (args: string[]): string => {
	tmuxAttempts.push(args.slice());
	throw new Error(`refusing to run tmux: ${args.join(" ")}`);
};

let guardRoot = "";

const savedTmuxEnv: {
	TMUX: string | undefined;
	TMUX_PANE: string | undefined;
	TMUX_TMPDIR: string | undefined;
} = {
	TMUX: process.env.TMUX,
	TMUX_PANE: process.env.TMUX_PANE,
	TMUX_TMPDIR: process.env.TMUX_TMPDIR,
};

function restoreEnvVar(
	name: "TMUX" | "TMUX_PANE" | "TMUX_TMPDIR",
	value: string | undefined,
): void {
	if (value === undefined) delete process.env[name];
	else process.env[name] = value;
}

before(() => {
	guardRoot = mkdtempSync(join(tmpdir(), "pi-status-guard-"));
	mkdirSync(join(guardRoot, "tmux-tmp"), { recursive: true });
	delete process.env.TMUX;
	delete process.env.TMUX_PANE;
	process.env.TMUX_TMPDIR = join(guardRoot, "tmux-tmp");
});

after(() => {
	restoreEnvVar("TMUX", savedTmuxEnv.TMUX);
	restoreEnvVar("TMUX_PANE", savedTmuxEnv.TMUX_PANE);
	restoreEnvVar("TMUX_TMPDIR", savedTmuxEnv.TMUX_TMPDIR);
	rmSync(guardRoot, { recursive: true, force: true });
});

afterEach(() => {
	assert.deepEqual(tmuxAttempts.splice(0), [], "a test reached the default tmux runner");
});

interface TmuxGuard {
	socketDir: string;
	env: (extra?: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
	attempts: () => string[];
	logPath: string;
}

// Child-process guard: a private bin dir holding the only `tmux` a guarded child can
// resolve (a shim logging its argv and exiting 127) plus a private empty TMUX_TMPDIR.
// PATH is the shim dir alone, so a child cannot resolve the real tmux even if it shells
// out to it; anything else it tries to exec fails loudly with ENOENT instead.
function tmuxGuard(t: TestContext, base: NodeJS.ProcessEnv = process.env): TmuxGuard {
	const root = mkdtempSync(join(tmpdir(), "pi-status-childguard-"));
	const binDir = join(root, "bin");
	const socketDir = join(root, "tmux-tmp");
	const logPath = join(root, "tmux-attempts.log");
	mkdirSync(binDir, { recursive: true });
	mkdirSync(socketDir, { recursive: true });
	writeFileSync(logPath, "", "utf8");
	const script = [
		"#!/bin/sh",
		"if [ -n \"$PI_STATUS_TMUX_LOG\" ]; then printf '%s\\n' \"$*\" >> \"$PI_STATUS_TMUX_LOG\"; fi",
		"exit 127",
		"",
	].join("\n");
	writeFileSync(join(binDir, "tmux"), script, { mode: 0o755 });
	t.after(() => {
		rmSync(root, { recursive: true, force: true });
	});
	const env = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => {
		const result: NodeJS.ProcessEnv = {
			...base,
			PATH: binDir,
			TMUX_TMPDIR: socketDir,
			PI_STATUS_TMUX_LOG: logPath,
		};
		delete result.TMUX;
		delete result.TMUX_PANE;
		return { ...result, ...extra };
	};
	const attempts = (): string[] => {
		const raw = existsSync(logPath) ? readFileSync(logPath, "utf8") : "";
		return raw.split("\n").filter((line) => line.length > 0);
	};
	return { socketDir, env, attempts, logPath };
}

const listFormat = "#{pane_id}\t#{@pi_sidebar}";

type Responder = (args: string[]) => string;

interface FakeRunner {
	calls: string[][];
	run: (args: string[]) => string;
}

function fakeRun(responder: Responder): FakeRunner {
	const calls: string[][] = [];
	return {
		calls,
		run: (args: string[]) => {
			calls.push(args.slice());
			return responder(args);
		},
	};
}

function subcommand(args: string[]): string {
	return args[0] ?? "";
}

function defaultResponder(overrides: Record<string, string> = {}): Responder {
	return (args) => {
		const command = subcommand(args);
		if (command in overrides) return overrides[command];
		if (command === "display-message") return "@3\n";
		if (command === "list-panes") return "";
		if (command === "split-window") return "%9\n";
		return "";
	};
}

function makeSidebar(
	runner: FakeRunner,
	options: TmuxSidebarOptions & { config?: Partial<TmuxSidebarConfig>; env?: NodeJS.ProcessEnv } = {},
): TmuxSidebar | null {
	const { config, env, run: callerRun, ...rest } = options;
	assert.equal(callerRun, undefined, "pass the runner as the FakeRunner argument, never in options");
	return TmuxSidebar.create(
		{ ...baseConfig, ...config },
		{
			storeDir: "/tmp/store",
			entryScript: "/tmp/sidebar-cli.ts",
			...rest,
			environment: env ?? environment,
			run: runner.run,
		},
	);
}

function ensureSidebar(
	runner: FakeRunner,
	options: TmuxSidebarOptions & { config?: Partial<TmuxSidebarConfig>; env?: NodeJS.ProcessEnv } = {},
): TmuxSidebar {
	const sidebar = makeSidebar(runner, options);
	assert.ok(sidebar, "expected a sidebar");
	return sidebar;
}

function splitCommand(calls: string[][]): string {
	const split = calls.find((args) => args[0] === "split-window");
	assert.ok(split, "expected a split-window call");
	return split[split.length - 1];
}

function splitCalls(calls: string[][]): string[][] {
	return calls.filter((args) => args[0] === "split-window");
}

function assertSplitTargets(calls: string[][], windowId: string): void {
	const splits = splitCalls(calls);
	for (const split of splits) {
		assert.equal(split[1], "-t");
		assert.equal(split[2], windowId);
	}
}

function runShellCalls(calls: string[][]): string[][] {
	return calls.filter((args) => args[0] === "run-shell");
}

function runShellCommand(calls: string[][]): string {
	const shells = runShellCalls(calls);
	assert.equal(shells.length, 1, "expected exactly one run-shell call");
	const shell = shells[0];
	assert.ok(shell);
	assert.equal(shell.length, 3, "run-shell must be run-shell -b <command>");
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false, "run-shell must never pass -t");
	return shell[2] ?? "";
}

test("create returns null when disabled without touching tmux", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = TmuxSidebar.create(
		{ ...baseConfig, enabled: false },
		{ environment, run: runner.run, entryScript: "/tmp/sidebar-cli.ts" },
	);
	assert.equal(sidebar, null);
	assert.deepEqual(runner.calls, []);
});

test("create returns null when TMUX is missing", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = TmuxSidebar.create(baseConfig, {
		environment: { TMUX_PANE: "%1" },
		run: runner.run,
	});
	assert.equal(sidebar, null);
	assert.deepEqual(runner.calls, []);
});

test("create returns null when TMUX_PANE is missing", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = TmuxSidebar.create(baseConfig, {
		environment: { TMUX: "/tmp/tmux-1000/default,42,0" },
		run: runner.run,
	});
	assert.equal(sidebar, null);
	assert.deepEqual(runner.calls, []);
});

test("create returns null when display-message yields no window", () => {
	const runner = fakeRun(defaultResponder({ "display-message": "" }));
	const sidebar = TmuxSidebar.create(baseConfig, {
		environment,
		run: runner.run,
	});
	assert.equal(sidebar, null);
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
	]);
});

test("create returns null when the runner throws during window lookup", () => {
	const sidebar = TmuxSidebar.create(baseConfig, {
		environment,
		run: () => {
			throw new Error("tmux exploded");
		},
	});
	assert.equal(sidebar, null);
});

test("create resolves the window containing TMUX_PANE", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.windowId, "@3");
	assert.equal(sidebar.paneId, undefined);
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
	]);
});

test("ensure runs list-panes, split-window, and set-option with the exact argv", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(sidebar.paneId, "%9");
	const expectedCommand =
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --all-sessions --exit-when-empty 600 --color";
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		["list-panes", "-t", "@3", "-F", listFormat],
		[
			"split-window",
			"-t",
			"@3",
			"-hbf",
			"-l",
			"34",
			"-d",
			"-P",
			"-F",
			"#{pane_id}",
			"-c",
			process.cwd(),
			expectedCommand,
		],
		["set-option", "-p", "-t", "%9", "@pi_sidebar", "1"],
		["set-option", "-p", "-t", "%9", "synchronize-panes", "off"],
		sidebarResizeHookArgs("@3", "%9", 34),
		sidebarLayoutHookArgs("@3", "%9", 34),
		["set-option", "-p", "-t", "%9", "@pi_sidebar_guard", sidebarGuardValue(34)],
	]);
});

function scopeFlags(command: string): { allSessions: number; session: number; total: number } {
	const tokens = command.split(" ");
	const allSessions = tokens.filter((token) => token === "--all-sessions").length;
	const session = tokens.filter((token) => token === "--session").length;
	return { allSessions, session, total: allSessions + session };
}

test("watch command passes --session when allSessions is false and omits --exit-when-empty at 0", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, {
		config: { allSessions: false, exitWhenEmptySeconds: 0 },
	});
	sidebar.ensure();
	assert.equal(
		splitCommand(runner.calls),
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --session --color",
	);
});

test("watch command passes --session in place of --all-sessions when allSessions is false", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config: { allSessions: false } });
	sidebar.ensure();
	const command = splitCommand(runner.calls);
	assert.equal(
		command,
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --session --exit-when-empty 600 --color",
	);
	assert.equal(command.includes("--all-sessions"), false);
	assert.deepEqual(scopeFlags(command), { allSessions: 0, session: 1, total: 1 });
	// --session is a bare flag: the next token is another flag, never its value.
	const tokens = command.split(" ");
	const nextToken = tokens[tokens.indexOf("--session") + 1];
	assert.equal(nextToken, "--exit-when-empty");
});

test("watch command passes --all-sessions and never --session when allSessions is true", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.ensure();
	const command = splitCommand(runner.calls);
	assert.equal(
		command,
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --all-sessions --exit-when-empty 600 --color",
	);
	assert.equal(command.split(" ").includes("--session"), false);
	assert.deepEqual(scopeFlags(command), { allSessions: 1, session: 0, total: 1 });
});

test("watch command passes --session when storeDir is undefined", () => {
	const noExitRunner = fakeRun(defaultResponder());
	const noExit = ensureSidebar(noExitRunner, {
		storeDir: undefined,
		config: { allSessions: false, exitWhenEmptySeconds: 0 },
	});
	noExit.ensure();
	assert.equal(
		splitCommand(noExitRunner.calls),
		"node /tmp/sidebar-cli.ts watch --session --color",
	);

	const defaultExitRunner = fakeRun(defaultResponder());
	const defaultExit = ensureSidebar(defaultExitRunner, {
		storeDir: undefined,
		config: { allSessions: false },
	});
	defaultExit.ensure();
	assert.equal(
		splitCommand(defaultExitRunner.calls),
		"node /tmp/sidebar-cli.ts watch --session --exit-when-empty 600 --color",
	);
});

test("watch command omits --store when storeDir is undefined and --color is always present", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, {
		storeDir: undefined,
		config: { exitWhenEmptySeconds: -5 },
	});
	sidebar.ensure();
	assert.equal(
		splitCommand(runner.calls),
		"node /tmp/sidebar-cli.ts watch --all-sessions --color",
	);
});

test("watch command passes width verbatim to split-window", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config: { width: 42 } });
	sidebar.ensure();
	const split = runner.calls.find((args) => args[0] === "split-window");
	assert.ok(split);
	assert.equal(split[1], "-t");
	assert.equal(split[2], "@3");
	assert.equal(split[4], "-l");
	assert.equal(split[5], "42");
});

test("watch command quotes paths with spaces and apostrophes", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, {
		entryScript: "/tmp/my dir/sidebar-cli.ts",
		storeDir: "/tmp/store dir",
	});
	sidebar.ensure();
	assert.equal(
		splitCommand(runner.calls),
		"node '/tmp/my dir/sidebar-cli.ts' watch --store '/tmp/store dir' --all-sessions --exit-when-empty 600 --color",
	);

	const apostropheRunner = fakeRun(defaultResponder());
	const apostrophe = ensureSidebar(apostropheRunner, {
		entryScript: "/tmp/it's/sidebar-cli.ts",
		storeDir: "/tmp/it's dir",
	});
	apostrophe.ensure();
	assert.equal(
		splitCommand(apostropheRunner.calls),
		"node '/tmp/it'\\''s/sidebar-cli.ts' watch --store '/tmp/it'\\''s dir' --all-sessions --exit-when-empty 600 --color",
	);

	const sessionRunner = fakeRun(defaultResponder());
	const session = ensureSidebar(sessionRunner, {
		entryScript: "/tmp/my dir/sidebar-cli.ts",
		storeDir: "/tmp/store dir",
		config: { allSessions: false },
	});
	session.ensure();
	// --session matches SAFE_TOKEN and must never be quoted.
	assert.equal(
		splitCommand(sessionRunner.calls),
		"node '/tmp/my dir/sidebar-cli.ts' watch --store '/tmp/store dir' --session --exit-when-empty 600 --color",
	);
});

test("default entryScript resolves sidebar-cli.ts next to pane.ts", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = TmuxSidebar.create(baseConfig, {
		environment,
		storeDir: "/tmp/store",
		run: runner.run,
	});
	assert.ok(sidebar);
	sidebar.ensure();
	const expectedScript = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
	assert.equal(
		splitCommand(runner.calls),
		`node ${expectedScript} watch --store /tmp/store --all-sessions --exit-when-empty 600 --color`,
	);
});

test("ensure reuses an existing @pi_sidebar pane without splitting", () => {
	const runner = fakeRun(defaultResponder({ "list-panes": "%2\t0\n%7\t1\n" }));
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%7");
	assert.equal(sidebar.paneId, "%7");
	const guardCalls = [
		["set-option", "-p", "-t", "%7", "synchronize-panes", "off"],
		sidebarResizeHookArgs("@3", "%7", 34),
		sidebarLayoutHookArgs("@3", "%7", 34),
		["set-option", "-p", "-t", "%7", "@pi_sidebar_guard", sidebarGuardValue(34)],
	];
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		["list-panes", "-t", "@3", "-F", listFormat],
		...guardCalls,
	]);
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 2);

	// A second ensure() re-lists instead of trusting the cached pane id.
	assert.equal(sidebar.ensure(), "%7");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 4);
	assert.equal(runner.calls.filter((args) => args[0] === "set-hook").length, 4);
	assert.equal(runner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(runner.calls.length, 11);
	assert.deepEqual(runner.calls.slice(-5), [
		["list-panes", "-t", "@3", "-F", listFormat],
		...guardCalls,
	]);
});

test("ensure treats the current pane as the sidebar when it is flagged", () => {
	const runner = fakeRun(
		defaultResponder({ "list-panes": "%1\t1\n%2\t0\n" }),
	);
	const sidebar = ensureSidebar(runner, { env: { ...environment, TMUX_PANE: "%1" } });
	assert.equal(sidebar.ensure(), "%1");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 2);
});

test("ensure splits when only unflagged panes exist", () => {
	const runner = fakeRun(defaultResponder({ "list-panes": "%2\t0\n%3\t0\n" }));
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 1);
	assertSplitTargets(runner.calls, "@3");
});

test("ensure parses list-panes variants (literal backslash-t, spaces, CRLF, junk lines)", () => {
	for (const listing of ["%7\\t1\n", "%7 1\r\n", "\n%7\t1\n\n", "garbage\n%7\t1\textra\n"]) {
		const runner = fakeRun(defaultResponder({ "list-panes": listing }));
		const sidebar = ensureSidebar(runner);
		assert.equal(sidebar.ensure(), "%7", `listing: ${JSON.stringify(listing)}`);
		assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	}
});

test("ensure dedupes a second call after splitting", () => {
	let panePresent = false;
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") return panePresent ? "%9\t1\n" : "";
		if (args[0] === "split-window") {
			panePresent = true;
			return "%9\n";
		}
		return "";
	});
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	// Second ensure() re-lists and reuses the live pane, never splitting again.
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(sidebar.paneId, "%9");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 1);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 5);
	assert.equal(runner.calls.filter((args) => args[0] === "set-hook").length, 4);
	assert.equal(runner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(runner.calls.length, 13);
	assertSplitTargets(runner.calls, "@3");
});

test("ensure dedupes a second call after splitting with allSessions false", () => {
	let panePresent = false;
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") return panePresent ? "%9\t1\n" : "";
		if (args[0] === "split-window") {
			panePresent = true;
			return "%9\n";
		}
		return "";
	});
	const sidebar = ensureSidebar(runner, { config: { allSessions: false } });
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(sidebar.paneId, "%9");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 1);
	const command = splitCommand(runner.calls);
	assert.equal(command.includes("--all-sessions"), false);
	assert.deepEqual(scopeFlags(command), { allSessions: 0, session: 1, total: 1 });
});

test("ensure splits again when a previously created pane disappeared", () => {
	let panePresent = false;
	let nextPane = 9;
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") return panePresent ? `%${nextPane - 1}\t1\n` : "";
		if (args[0] === "split-window") {
			panePresent = true;
			const created = `%${nextPane}\n`;
			nextPane += 1;
			return created;
		}
		return "";
	});
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(sidebar.paneId, "%9");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 1);

	// Sidebar self-exited (--exit-when-empty) or was killed by the user/CLI.
	panePresent = false;

	assert.equal(sidebar.ensure(), "%10");
	assert.equal(sidebar.paneId, "%10");
	assert.equal(runner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 2);
	assertSplitTargets(runner.calls, "@3");
	const setOptions = runner.calls.filter((args) => args[0] === "set-option");
	assert.equal(setOptions.length, 6);
	assert.deepEqual(setOptions[3], [
		"set-option",
		"-p",
		"-t",
		"%10",
		"@pi_sidebar",
		"1",
	]);
});

test("ensure clears a stale pane id when the pane vanished and splitting fails", () => {
	let splitAttempts = 0;
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") return "";
		if (args[0] === "split-window") {
			splitAttempts += 1;
			return splitAttempts === 1 ? "%9\n" : "";
		}
		return "";
	});
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(sidebar.paneId, "%9");

	// Pane is gone and the replacement split fails: no dead id may be reported.
	assert.equal(sidebar.ensure(), null);
	assert.equal(sidebar.paneId, undefined);
	assert.equal(runner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 2);
	assertSplitTargets(runner.calls, "@3");
});

test("ensure returns null and does not set-option when split-window fails", () => {
	const runner = fakeRun(defaultResponder({ "split-window": "" }));
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), null);
	assert.equal(sidebar.paneId, undefined);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 0);

	// A retry re-lists and splits again.
	assert.equal(sidebar.ensure(), null);
	assert.equal(runner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 2);
	assertSplitTargets(runner.calls, "@3");
});

test("stop forgets state, never calls tmux, and ensure re-queries afterwards", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	const callsBeforeStop = runner.calls.length;

	sidebar.stop();
	assert.equal(sidebar.paneId, undefined);
	assert.equal(runner.calls.length, callsBeforeStop);

	const reuseRunner = fakeRun(defaultResponder({ "list-panes": "%9\t1\n" }));
	const sidebar2 = ensureSidebar(reuseRunner);
	assert.equal(sidebar2.ensure(), "%9");
	const beforeStop = reuseRunner.calls.length;
	sidebar2.stop();
	assert.equal(sidebar2.paneId, undefined);
	assert.equal(reuseRunner.calls.length, beforeStop);
	assert.equal(sidebar2.ensure(), "%9");
	assert.equal(reuseRunner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(reuseRunner.calls.filter((args) => args[0] === "split-window").length, 0);
});

test("ensure splitting again after a vanished pane keeps exactly one scope flag", () => {
	let panePresent = false;
	let nextPane = 9;
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") return panePresent ? `%${nextPane - 1}\t1\n` : "";
		if (args[0] === "split-window") {
			panePresent = true;
			const created = `%${nextPane}\n`;
			nextPane += 1;
			return created;
		}
		return "";
	});
	const sidebar = ensureSidebar(runner, { config: { allSessions: false } });
	assert.equal(sidebar.ensure(), "%9");
	panePresent = false;
	assert.equal(sidebar.ensure(), "%10");
	const splits = runner.calls.filter((args) => args[0] === "split-window");
	assert.equal(splits.length, 2);
	for (const split of splits) {
		const command = split[split.length - 1];
		assert.equal(command.includes("--all-sessions"), false);
		assert.deepEqual(scopeFlags(command), { allSessions: 0, session: 1, total: 1 });
	}
});

test("stop after split lets ensure split again when no pane exists", () => {
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") return "";
		if (args[0] === "split-window") return "%9\n";
		return "";
	});
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	sidebar.stop();
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 2);
	assertSplitTargets(runner.calls, "@3");
});

test("ensure splits into the window resolved from TMUX_PANE when no client is attached", () => {
	const runner = fakeRun(
		defaultResponder({ "display-message": "@0\n", "list-panes": "", "split-window": "%9\n" }),
	);
	const sidebar = ensureSidebar(runner, { env: { ...environment, TMUX_PANE: "%2" } });
	assert.equal(sidebar.windowId, "@0");
	assert.equal(sidebar.ensure(), "%9");
	const splits = splitCalls(runner.calls);
	assert.equal(splits.length, 1);
	const split = splits[0] ?? [];
	assert.equal(split[0], "split-window");
	assert.equal(split[1], "-t");
	assert.equal(split[2], "@0");
	assert.deepEqual(
		split.slice(3, split.length - 1),
		["-hbf", "-l", "34", "-d", "-P", "-F", "#{pane_id}", "-c", process.cwd()],
	);
	assert.deepEqual(runner.calls[0], ["display-message", "-p", "-t", "%2", "#{window_id}"]);
	assert.deepEqual(runner.calls[1], ["list-panes", "-t", "@0", "-F", listFormat]);
	assert.deepEqual(runner.calls[3], ["set-option", "-p", "-t", "%9", "@pi_sidebar", "1"]);
	assert.equal(runner.calls.filter((args) => args[0] === "display-message").length, 1);
});

test("ensure reuses an existing sidebar pane in the TMUX_PANE window without splitting", () => {
	const runner = fakeRun(
		defaultResponder({ "display-message": "@0\n", "list-panes": "%7\t1\n" }),
	);
	const sidebar = ensureSidebar(runner, { env: { ...environment, TMUX_PANE: "%2" } });
	assert.equal(sidebar.ensure(), "%7");
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%2", "#{window_id}"],
		["list-panes", "-t", "@0", "-F", listFormat],
		["set-option", "-p", "-t", "%7", "synchronize-panes", "off"],
		sidebarResizeHookArgs("@0", "%7", 34),
		sidebarLayoutHookArgs("@0", "%7", 34),
		["set-option", "-p", "-t", "%7", "@pi_sidebar_guard", sidebarGuardValue(34)],
	]);
	assert.equal(splitCalls(runner.calls).length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 2);
});

function flagCount(tokens: string[], flag: string): number {
	return tokens.filter((token) => token === flag).length;
}

const exec = process.execPath;

function ensureAllPayload(
	config: Partial<TmuxSidebarConfig> = {},
	options: { storeDir?: string } = {},
): string {
	const storeDir = "storeDir" in options ? options.storeDir : "/tmp/store";
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config, storeDir });
	sidebar.ensureAll();
	return runShellCommand(runner.calls);
}

test("ensureAll spawns the daemon with run-shell -b and the exact ensured command", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.ensureAll();
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		[
			"run-shell",
			"-b",
			`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600`,
		],
	]);
});

test("ensureAll always passes --all-windows and forwards --session for display scope when allSessions is false", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config: { allSessions: false } });
	sidebar.ensureAll();
	const expected =
		`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --session --exit-when-empty 600`;
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		["run-shell", "-b", expected],
	]);
	const command = runShellCommand(runner.calls);
	assert.equal(command, expected);
	assert.equal(command.includes("TMUX_PANE"), false, command);
	const tokens = command.split(" ");
	// Window scope is always --all-windows; --session only carries display scope.
	assert.equal(flagCount(tokens, "--all-windows"), 1, command);
	assert.equal(flagCount(tokens, "--session"), 1, command);
	assert.equal(tokens.includes("--all-sessions"), false, command);
	assert.deepEqual(
		{ allSessions: flagCount(tokens, "--all-sessions"), session: flagCount(tokens, "--session") },
		{ allSessions: 0, session: 1 },
	);
	// Bare flags are SAFE_TOKENs and must never be shell-quoted.
	assert.equal(
		tokens.filter((token) => token.includes("session") || token.includes("windows")).length,
		2,
		command,
	);
	// --session is a bare flag: the next token is another flag, never its value.
	assert.equal(tokens[tokens.indexOf("--session") + 1], "--exit-when-empty");
});

test("ensureAll never exports TMUX_PANE, even when allSessions is false", () => {
	const runner = fakeRun(defaultResponder({ "display-message": "@0\n", "list-panes": "" }));
	const sidebar = ensureSidebar(runner, {
		env: { ...environment, TMUX_PANE: "%2" },
		config: { allSessions: false },
	});
	sidebar.ensureAll();
	const payload = runShellCommand(runner.calls);
	assert.equal(
		payload,
		`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --session --exit-when-empty 600`,
	);
	// Neither the resolved window id nor a pane target reaches the daemon command.
	assert.equal(payload.includes("@0"), false, payload);
	assert.equal(payload.includes("%2"), false, payload);
	assert.equal(payload.includes("TMUX_PANE="), false, payload);

	const defaultPayload = ensureAllPayload();
	assert.equal(defaultPayload.includes("TMUX_PANE="), false, defaultPayload);

	// A hostile or odd TMUX_PANE never leaks into the payload either.
	const weirdRunner = fakeRun(defaultResponder());
	const weird = ensureSidebar(weirdRunner, {
		env: { ...environment, TMUX_PANE: "%1 x" },
		config: { allSessions: false },
	});
	weird.ensureAll();
	const weirdPayload = runShellCommand(weirdRunner.calls);
	assert.equal(weirdPayload.includes("TMUX_PANE"), false, weirdPayload);
	assert.equal(weirdPayload.includes("%1 x"), false, weirdPayload);
	assert.equal(weirdPayload, payload);
});

test("ensureAll passes --all-windows and --all-sessions when allSessions is true", () => {
	const command = ensureAllPayload();
	const tokens = command.split(" ");
	assert.equal(flagCount(tokens, "--all-windows"), 1, command);
	assert.equal(flagCount(tokens, "--all-sessions"), 1, command);
	assert.equal(tokens.includes("--session"), false, command);
	assert.equal(command.includes("TMUX_PANE"), false, command);
});

test("ensureAll passes width verbatim", () => {
	const command = ensureAllPayload({ width: 42 });
	assert.equal(command.includes("--width 42"), true);
	assert.equal(
		command,
		`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 42 --all-windows --all-sessions --exit-when-empty 600`,
	);
});

test("ensureAll clamps a non-positive exitWhenEmptySeconds to 0 and never omits the flag", () => {
	for (const exitWhenEmptySeconds of [0, -5]) {
		const command = ensureAllPayload({ exitWhenEmptySeconds });
		assert.equal(
			command.endsWith(" --exit-when-empty 0"),
			true,
			`exitWhenEmptySeconds=${exitWhenEmptySeconds}: ${command}`,
		);
		const tokens = command.split(" ");
		assert.equal(tokens.includes("-5"), false);
		assert.equal(
			tokens[tokens.indexOf("--exit-when-empty") + 1],
			"0",
			`exitWhenEmptySeconds=${exitWhenEmptySeconds}`,
		);
	}
});

test("ensureAll omits --store when storeDir is undefined", () => {
	const command = ensureAllPayload({}, { storeDir: undefined });
	assert.equal(
		command,
		`${exec} /tmp/sidebar-cli.ts ensure-all --width 34 --all-windows --all-sessions --exit-when-empty 600`,
	);
	assert.equal(command.includes("--store"), false);
});

test("ensureAll shell-quotes node, script and store paths", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, {
		entryScript: "/tmp/my dir/sidebar-cli.ts",
		storeDir: "/tmp/store dir",
		nodePath: "/opt/my node/bin/node",
	});
	sidebar.ensureAll();
	assert.equal(
		runShellCommand(runner.calls),
		"'/opt/my node/bin/node' '/tmp/my dir/sidebar-cli.ts' ensure-all --store '/tmp/store dir' --width 34 --all-windows --all-sessions --exit-when-empty 600",
	);

	const apostropheRunner = fakeRun(defaultResponder());
	const apostrophe = ensureSidebar(apostropheRunner, {
		entryScript: "/tmp/it's dir/sidebar-cli.ts",
		storeDir: "/tmp/it's dir",
	});
	apostrophe.ensureAll();
	assert.equal(
		runShellCommand(apostropheRunner.calls),
		`${exec} '/tmp/it'\\''s dir/sidebar-cli.ts' ensure-all --store '/tmp/it'\\''s dir' --width 34 --all-windows --all-sessions --exit-when-empty 600`,
	);

	const sessionRunner = fakeRun(defaultResponder());
	const session = ensureSidebar(sessionRunner, {
		entryScript: "/tmp/my dir/sidebar-cli.ts",
		storeDir: "/tmp/store dir",
		config: { allSessions: false },
	});
	session.ensureAll();
	const sessionPayload = runShellCommand(sessionRunner.calls);
	// --all-windows and --session are bare flags and must never be shell-quoted.
	assert.equal(
		sessionPayload,
		`${exec} '/tmp/my dir/sidebar-cli.ts' ensure-all --store '/tmp/store dir' --width 34 --all-windows --session --exit-when-empty 600`,
	);

	// A hostile or odd TMUX_PANE never reaches the payload, so the command is identical.
	const weirdPaneRunner = fakeRun(defaultResponder());
	const weirdPane = ensureSidebar(weirdPaneRunner, {
		env: { ...environment, TMUX_PANE: "%1 x" },
		config: { allSessions: false },
	});
	weirdPane.ensureAll();
	assert.equal(
		runShellCommand(weirdPaneRunner.calls),
		`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --session --exit-when-empty 600`,
	);
});

test("ensureAll defaults to the absolute process.execPath and the sidebar-cli.ts next to pane.ts", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = TmuxSidebar.create(baseConfig, {
		environment,
		storeDir: "/tmp/store",
		run: runner.run,
	});
	assert.ok(sidebar);
	sidebar.ensureAll();
	const command = runShellCommand(runner.calls);
	const expectedScript = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
	assert.equal(isAbsolute(exec), true);
	assert.equal(command.startsWith(`${exec} `), true);
	assert.equal(
		command,
		`${exec} ${expectedScript} ensure-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600`,
	);
	// Never falls back to the bare `node` name that tmux's PATH may not resolve.
	assert.equal(command.startsWith("node "), false);
});

test("ensureAll never lists panes, splits a window, or sets an option", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.ensureAll();
	for (const args of runner.calls) {
		assert.equal(args[0] === "list-panes", false);
		assert.equal(args[0] === "split-window", false);
		assert.equal(args[0] === "set-option", false);
	}
	assert.equal(runner.calls.length, 2);
	assert.equal(runner.calls[0]?.[0], "display-message");
	assert.equal(runner.calls[1]?.[0], "run-shell");
	assert.equal(sidebar.paneId, undefined);
});

test("ensureAll is safe to call twice and re-spawns identically", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.ensureAll();
	sidebar.ensureAll();
	const shells = runShellCalls(runner.calls);
	assert.equal(shells.length, 2);
	assert.deepEqual(shells[0], shells[1]);
	assert.deepEqual(shells[0], [
		"run-shell",
		"-b",
		`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600`,
	]);
	// The daemon singleton lock lives in the CLI, not in this instance.
	assert.equal(runner.calls.filter((args) => args[0] === "display-message").length, 1);
	assert.equal(runner.calls.length, 3);
});

test("ensureAll swallows a throwing runner without throwing", () => {
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "run-shell") throw new Error("tmux exploded");
		return "";
	});
	const sidebar = ensureSidebar(runner);
	assert.doesNotThrow(() => sidebar.ensureAll());
	assert.equal(runShellCalls(runner.calls).length, 1);
});

test("ensureAll cannot run when create returns null (disabled or outside tmux)", () => {
	const disabledRunner = fakeRun(defaultResponder());
	assert.equal(
		TmuxSidebar.create(
			{ ...baseConfig, enabled: false },
			{ environment, run: disabledRunner.run, entryScript: "/tmp/sidebar-cli.ts" },
		),
		null,
	);
	assert.deepEqual(disabledRunner.calls, []);

	const noTmuxRunner = fakeRun(defaultResponder());
	assert.equal(
		TmuxSidebar.create(baseConfig, {
			environment: { TMUX_PANE: "%1" },
			run: noTmuxRunner.run,
			entryScript: "/tmp/sidebar-cli.ts",
		}),
		null,
	);
	assert.deepEqual(noTmuxRunner.calls, []);
	assert.equal(runShellCalls(disabledRunner.calls).length, 0);
	assert.equal(runShellCalls(noTmuxRunner.calls).length, 0);
});

function assertNoPaneMutation(calls: string[][]): void {
	for (const args of calls) {
		assert.equal(args[0] === "split-window", false, `unexpected split-window: ${args.join(" ")}`);
		assert.equal(args[0] === "set-option", false, `unexpected set-option: ${args.join(" ")}`);
		assert.equal(args[0] === "kill-pane", false, `unexpected kill-pane: ${args.join(" ")}`);
	}
}

test("closeAll runs close-all through run-shell -b with the exact argv", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.closeAll();
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		["run-shell", "-b", `${exec} /tmp/sidebar-cli.ts close-all --store /tmp/store`],
	]);
	assert.equal(runner.calls.length, 2);
	assert.equal(
		runner.calls.filter((args) => args[0] === "list-panes" || args[0] === "kill-pane").length,
		0,
	);
	assertNoPaneMutation(runner.calls);
	assert.equal(sidebar.paneId, undefined);
});

test("closeAll omits --store when storeDir is undefined", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { storeDir: undefined });
	sidebar.closeAll();
	assert.equal(
		runShellCommand(runner.calls),
		`${exec} /tmp/sidebar-cli.ts close-all`,
	);
	assert.equal(runShellCommand(runner.calls).includes("--store"), false);
});

test("closeAll shell-quotes node, script and store paths", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, {
		entryScript: "/tmp/my dir/sidebar-cli.ts",
		storeDir: "/tmp/store dir",
		nodePath: "/opt/my node/bin/node",
	});
	sidebar.closeAll();
	assert.equal(
		runShellCommand(runner.calls),
		"'/opt/my node/bin/node' '/tmp/my dir/sidebar-cli.ts' close-all --store '/tmp/store dir'",
	);

	const apostropheRunner = fakeRun(defaultResponder());
	const apostrophe = ensureSidebar(apostropheRunner, {
		entryScript: "/tmp/it's dir/sidebar-cli.ts",
		storeDir: "/tmp/it's dir",
	});
	apostrophe.closeAll();
	assert.equal(
		runShellCommand(apostropheRunner.calls),
		`${exec} '/tmp/it'\\''s dir/sidebar-cli.ts' close-all --store '/tmp/it'\\''s dir'`,
	);
});

test("closeAll leaves paneId untouched", () => {
	const liveRunner = fakeRun(defaultResponder({ "list-panes": "%9\t1\n" }));
	const live = ensureSidebar(liveRunner);
	assert.equal(live.ensure(), "%9");
	live.closeAll();
	assert.equal(live.paneId, "%9");

	const freshRunner = fakeRun(defaultResponder());
	const fresh = ensureSidebar(freshRunner);
	assert.equal(fresh.paneId, undefined);
	fresh.closeAll();
	assert.equal(fresh.paneId, undefined);
});

test("closeAll swallows a throwing runner without throwing", () => {
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "run-shell") throw new Error("tmux exploded");
		return "";
	});
	const sidebar = ensureSidebar(runner);
	assert.doesNotThrow(() => sidebar.closeAll());
	assert.equal(runShellCalls(runner.calls).length, 1);
});

test("closeAll is safe to call twice and re-sends the identical payload", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.closeAll();
	sidebar.closeAll();
	const shells = runShellCalls(runner.calls);
	assert.equal(shells.length, 2);
	assert.deepEqual(shells[0], shells[1]);
	assert.deepEqual(shells[0], [
		"run-shell",
		"-b",
		`${exec} /tmp/sidebar-cli.ts close-all --store /tmp/store`,
	]);
	assert.equal(runner.calls.filter((args) => args[0] === "display-message").length, 1);
	assert.equal(runner.calls.length, 3);
});

function reloadAllPayload(
	config: Partial<TmuxSidebarConfig> = {},
	options: { storeDir?: string; nodePath?: string; entryScript?: string } = {},
): string {
	const storeDir = "storeDir" in options ? options.storeDir : "/tmp/store";
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { storeDir, config, ...options });
	sidebar.reloadAll();
	return runShellCommand(runner.calls);
}

test("reloadAll runs reload-all through run-shell -b with the exact argv", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.reloadAll();
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		[
			"run-shell",
			"-b",
			`${exec} /tmp/sidebar-cli.ts reload-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600`,
		],
	]);
	assert.equal(runner.calls.length, 2);
	// No list-panes/kill-pane here: the CLI performs the close step itself.
	assert.equal(
		runner.calls.filter((args) => args[0] === "list-panes" || args[0] === "kill-pane").length,
		0,
	);
	assertNoPaneMutation(runner.calls);
	assert.equal(sidebar.paneId, undefined);
});

test("reloadAll forwards --session for display scope while keeping --all-windows", () => {
	const command = reloadAllPayload({ allSessions: false });
	assert.equal(
		command,
		`${exec} /tmp/sidebar-cli.ts reload-all --store /tmp/store --width 34 --all-windows --session --exit-when-empty 600`,
	);
	const tokens = command.split(" ");
	assert.equal(flagCount(tokens, "--all-windows"), 1, command);
	assert.equal(flagCount(tokens, "--session"), 1, command);
	assert.equal(tokens.includes("--all-sessions"), false, command);
	assert.equal(command.includes("TMUX_PANE"), false, command);
	assert.equal(tokens[tokens.indexOf("--session") + 1], "--exit-when-empty");
});

test("reloadAll passes width verbatim", () => {
	const command = reloadAllPayload({ width: 42 });
	assert.equal(command.includes("--width 42"), true);
	assert.equal(
		command,
		`${exec} /tmp/sidebar-cli.ts reload-all --store /tmp/store --width 42 --all-windows --all-sessions --exit-when-empty 600`,
	);
});

test("reloadAll clamps a non-positive exitWhenEmptySeconds to 0 and never omits the flag", () => {
	for (const exitWhenEmptySeconds of [0, -5]) {
		const command = reloadAllPayload({ exitWhenEmptySeconds });
		assert.equal(
			command.endsWith(" --exit-when-empty 0"),
			true,
			`exitWhenEmptySeconds=${exitWhenEmptySeconds}: ${command}`,
		);
		const tokens = command.split(" ");
		assert.equal(tokens.includes("-5"), false);
		assert.equal(
			tokens[tokens.indexOf("--exit-when-empty") + 1],
			"0",
			`exitWhenEmptySeconds=${exitWhenEmptySeconds}`,
		);
	}
});

test("reloadAll omits --store when storeDir is undefined", () => {
	const command = reloadAllPayload({}, { storeDir: undefined });
	assert.equal(
		command,
		`${exec} /tmp/sidebar-cli.ts reload-all --width 34 --all-windows --all-sessions --exit-when-empty 600`,
	);
	assert.equal(command.includes("--store"), false);
});

test("reloadAll shell-quotes node, script and store paths", () => {
	assert.equal(
		reloadAllPayload({}, {
			entryScript: "/tmp/my dir/sidebar-cli.ts",
			storeDir: "/tmp/store dir",
			nodePath: "/opt/my node/bin/node",
		}),
		"'/opt/my node/bin/node' '/tmp/my dir/sidebar-cli.ts' reload-all --store '/tmp/store dir' --width 34 --all-windows --all-sessions --exit-when-empty 600",
	);
	assert.equal(
		reloadAllPayload({ allSessions: false }, {
			entryScript: "/tmp/it's dir/sidebar-cli.ts",
			storeDir: "/tmp/it's dir",
		}),
		`${exec} '/tmp/it'\\''s dir/sidebar-cli.ts' reload-all --store '/tmp/it'\\''s dir' --width 34 --all-windows --session --exit-when-empty 600`,
	);
});

test("reloadAll leaves paneId untouched and swallows a throwing runner", () => {
	const liveRunner = fakeRun(defaultResponder({ "list-panes": "%9\t1\n" }));
	const live = ensureSidebar(liveRunner);
	assert.equal(live.ensure(), "%9");
	live.reloadAll();
	assert.equal(live.paneId, "%9");

	const throwingRunner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "run-shell") throw new Error("tmux exploded");
		return "";
	});
	const throwing = ensureSidebar(throwingRunner);
	assert.doesNotThrow(() => throwing.reloadAll());
	assert.equal(runShellCalls(throwingRunner.calls).length, 1);
});

const anyPaneFormat = "#{pane_id}\t#{@pi_sidebar}";

function hasAnyPaneWith(listing: string): boolean {
	const runner = fakeRun(defaultResponder({ "list-panes": listing }));
	const sidebar = ensureSidebar(runner);
	const result = sidebar.hasAnyPane();
	assertNoPaneMutation(runner.calls);
	return result;
}

test("hasAnyPane lists every pane on the server with the exact argv", () => {
	const runner = fakeRun(defaultResponder({ "list-panes": "%2\t0\n%7\t1\n" }));
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.hasAnyPane(), true);
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		["list-panes", "-a", "-F", anyPaneFormat],
	]);
	assert.equal(runner.calls.length, 2);
	// Server-wide query: never targeted at the current window.
	assert.equal(runner.calls[1]?.includes("-t"), false);
});

test("hasAnyPane is true only when some pane carries @pi_sidebar=1", () => {
	assert.equal(hasAnyPaneWith("%2\t0\n%7\t1\n"), true);
	assert.equal(hasAnyPaneWith("%2\t0\n%3\t0\n"), false);
	assert.equal(hasAnyPaneWith("%7\t1\n"), true);
	assert.equal(hasAnyPaneWith(""), false);
});

test("hasAnyPane parses list-panes variants (literal backslash-t, spaces, CRLF, junk lines)", () => {
	for (const listing of ["%7\\t1\n", "%7 1\r\n", "\n%7\t1\n\n", "garbage\n%7\t1\textra\n"]) {
		assert.equal(hasAnyPaneWith(listing), true, `listing: ${JSON.stringify(listing)}`);
	}
	for (const listing of ["garbage\n%7\n%8\t0\n", "garbage only\n", "   \n\t\n"]) {
		assert.equal(hasAnyPaneWith(listing), false, `listing: ${JSON.stringify(listing)}`);
	}
});

test("hasAnyPane returns false and never throws when list-panes fails or the runner throws", () => {
	const failingRunner = fakeRun(defaultResponder({ "list-panes": "" }));
	const failing = ensureSidebar(failingRunner);
	assert.equal(failing.hasAnyPane(), false);

	const throwingRunner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") throw new Error("tmux exploded");
		return "";
	});
	const throwing = ensureSidebar(throwingRunner);
	assert.equal(throwing.hasAnyPane(), false);
	assert.equal(throwingRunner.calls.filter((args) => args[0] === "list-panes").length, 1);
});

test("hasAnyPane never splits a window and never mutates paneId", () => {
	const runner = fakeRun((args) => {
		if (args[0] === "display-message") return "@3\n";
		if (args[0] === "list-panes") return args[1] === "-a" ? "" : "%9\t1\n";
		return "";
	});
	const sidebar = ensureSidebar(runner);
	assert.equal(sidebar.ensure(), "%9");
	assert.equal(sidebar.paneId, "%9");
	const before = runner.calls.length;
	assert.equal(sidebar.hasAnyPane(), false);
	assert.equal(sidebar.paneId, "%9");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	assert.deepEqual(runner.calls.slice(before), [
		["list-panes", "-a", "-F", anyPaneFormat],
	]);
});

function shellWords(command: string): string[] {
	const words: string[] = [];
	let current = "";
	let inSingle = false;
	let hasToken = false;
	for (let i = 0; i < command.length; i += 1) {
		const char = command[i] ?? "";
		if (inSingle) {
			if (char === "'") inSingle = false;
			else current += char;
			continue;
		}
		if (char === "'") {
			inSingle = true;
			hasToken = true;
			continue;
		}
		if (char === "\\" && i + 1 < command.length) {
			current += command[i + 1] ?? "";
			hasToken = true;
			i += 1;
			continue;
		}
		if (/\s/.test(char)) {
			if (hasToken) {
				words.push(current);
				current = "";
				hasToken = false;
			}
			continue;
		}
		current += char;
		hasToken = true;
	}
	if (hasToken) words.push(current);
	return words;
}

interface CliWorkspace {
	scriptPath: string;
	storeDir: string;
	guard: TmuxGuard;
	runCli: (words: string[]) => { status: number | null; stdout: string; stderr: string };
}

function cliWorkspace(t: TestContext): CliWorkspace | null {
	const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
	if (!existsSync(scriptPath)) {
		t.skip("sidebar-cli.ts is not present next to pane.ts");
		return null;
	}
	const workDir = mkdtempSync(join(tmpdir(), "pi-status-argv-"));
	const storeDir = join(workDir, "store");
	mkdirSync(storeDir, { recursive: true });
	t.after(() => {
		rmSync(workDir, { recursive: true, force: true });
	});
	// PATH holds only the 127-exit tmux shim and TMUX_TMPDIR is a private empty dir, so the
	// child CLI can probe tmux without ever reaching the real binary or a tmux server.
	const guard = tmuxGuard(t);
	const runCli = (words: string[]) => {
		const result = spawnSync(process.execPath, words, {
			encoding: "utf8",
			timeout: 10000,
			env: guard.env(),
		});
		return {
			status: result.status,
			stdout: result.stdout ?? "",
			stderr: result.stderr ?? "",
		};
	};
	return { scriptPath, storeDir, guard, runCli };
}

test("ensureAll emits argv that sidebar-cli.ts ensure-all accepts", (t) => {
	const workspace = cliWorkspace(t);
	if (!workspace) return;
	const { scriptPath, storeDir, runCli, guard } = workspace;

	const sessionRunner = fakeRun(defaultResponder());
	const session = ensureSidebar(sessionRunner, {
		config: { allSessions: false },
		entryScript: scriptPath,
		storeDir,
	});
	session.ensureAll();
	const sessionPayload = runShellCommand(sessionRunner.calls);
	assert.equal(sessionPayload.includes("TMUX_PANE="), false, sessionPayload);
	const sessionWords = shellWords(sessionPayload);
	assert.equal(sessionWords[0], process.execPath);
	assert.equal(sessionWords[1], scriptPath);
	assert.equal(sessionWords[2], "ensure-all");
	// Window scope and display scope are independent flags and must be accepted together.
	assert.equal(sessionWords.includes("--all-windows"), true);
	assert.equal(sessionWords.includes("--session"), true);
	// No tmux server is reachable, so the daemon exits 0 silently after the first scan.
	const sessionBefore = guard.attempts().length;
	const sessionResult = runCli(sessionWords.slice(1));
	assert.equal(sessionResult.status, 0, sessionResult.stderr);
	assert.equal(sessionResult.stderr, "");
	assert.equal(/usage:/i.test(sessionResult.stderr), false, sessionResult.stderr);
	assert.equal(
		sessionResult.stderr.includes("does not take a value"),
		false,
		sessionResult.stderr,
	);
	assert.deepEqual(listLockFiles(storeDir), []);
	// The child may only probe tmux; every attempt died on the 127-exit shim.
	assert.deepEqual(guard.attempts().slice(sessionBefore), [
		"list-windows -a -F #{window_id}",
	]);
	assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");

	const allRunner = fakeRun(defaultResponder());
	const all = ensureSidebar(allRunner, {
		config: { allSessions: true },
		entryScript: scriptPath,
		storeDir,
	});
	all.ensureAll();
	const allPayload = runShellCommand(allRunner.calls);
	assert.equal(allPayload.includes("TMUX_PANE="), false, allPayload);
	const allWords = shellWords(allPayload);
	assert.equal(allWords[0], process.execPath);
	assert.equal(allWords[1], scriptPath);
	assert.equal(allWords[2], "ensure-all");
	assert.equal(allWords.includes("--all-windows"), true);
	assert.equal(allWords.includes("--all-sessions"), true);
	// No tmux server is reachable, so the daemon exits 0 silently after the first scan.
	const allBefore = guard.attempts().length;
	const allResult = runCli(allWords.slice(1));
	assert.equal(allResult.status, 0, allResult.stderr);
	assert.equal(allResult.stderr, "");
	assert.deepEqual(listLockFiles(storeDir), []);
	assert.deepEqual(guard.attempts().slice(allBefore), [
		"list-windows -a -F #{window_id}",
	]);
	assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");
});

test("closeAll emits argv that sidebar-cli.ts close-all accepts", (t) => {
	const workspace = cliWorkspace(t);
	if (!workspace) return;
	const { scriptPath, storeDir, runCli, guard } = workspace;

	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { entryScript: scriptPath, storeDir });
	sidebar.closeAll();
	const payload = runShellCommand(runner.calls);
	assert.equal(payload.includes("TMUX_PANE="), false, payload);
	const words = shellWords(payload);
	assert.equal(words[0], process.execPath);
	assert.equal(words[1], scriptPath);
	assert.equal(words[2], "close-all");
	assert.equal(words.includes("--store"), true);

	const result = runCli(words.slice(1));
	assert.equal(result.status, 0, result.stderr);
	assert.equal(/usage:/i.test(result.stderr), false, result.stderr);
	assert.equal(result.stderr.includes("unknown command"), false, result.stderr);
	assert.deepEqual(listLockFiles(storeDir), []);
	// The child's single tmux probe died on the 127-exit shim; nothing was killed.
	assert.deepEqual(guard.attempts(), ["list-panes -a -F #{pane_id}\t#{@pi_sidebar}"]);
	assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");
});

test("reloadAll emits argv that sidebar-cli.ts reload-all accepts", (t) => {
	const workspace = cliWorkspace(t);
	if (!workspace) return;
	const { scriptPath, storeDir, runCli, guard } = workspace;

	for (const allSessions of [true, false]) {
		const runner = fakeRun(defaultResponder());
		const sidebar = ensureSidebar(runner, {
			config: { allSessions },
			entryScript: scriptPath,
			storeDir,
		});
		sidebar.reloadAll();
		const payload = runShellCommand(runner.calls);
		assert.equal(payload.includes("TMUX_PANE="), false, payload);
		const words = shellWords(payload);
		assert.equal(words[0], process.execPath);
		assert.equal(words[1], scriptPath);
		assert.equal(words[2], "reload-all");
		assert.equal(words.includes("--all-windows"), true);
		assert.equal(words.includes(allSessions ? "--all-sessions" : "--session"), true);

		const startedAt = Date.now();
		const beforeAttempts = guard.attempts().length;
		const result = runCli(words.slice(1));
		const elapsed = Date.now() - startedAt;
		assert.equal(result.status, 0, result.stderr);
		assert.equal(/usage:/i.test(result.stderr), false, result.stderr);
		assert.equal(result.stderr.includes("unknown command"), false, result.stderr);
		assert.equal(result.stderr.includes("unknown option"), false, result.stderr);
		// No daemon loop: reload-all returns promptly even with no tmux server.
		assert.equal(elapsed < 5000, true, `reload-all took ${elapsed}ms`);
		assert.deepEqual(listLockFiles(storeDir), []);
		// The child probed panes and tried to spawn a daemon; both died on the 127-exit shim.
		const attempts = guard.attempts().slice(beforeAttempts);
		assert.equal(attempts.length, 2, attempts.join(" | "));
		assert.equal(attempts[0], "list-panes -a -F #{pane_id}\t#{@pi_sidebar}");
		assert.equal(attempts[1]?.startsWith("run-shell -b "), true, attempts[1]);
	}
	assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");
});

// --- renderer forwarding ---------------------------------------------------

function watchCommandFor(config: Partial<TmuxSidebarConfig>): string {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config });
	sidebar.ensure();
	return splitCommand(runner.calls);
}

test("renderer defaults to legacy watch argv with no --renderer token", () => {
	assert.equal(
		watchCommandFor({}),
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --all-sessions --exit-when-empty 600 --color",
	);
	assert.equal(
		watchCommandFor({ renderer: "local" }),
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --all-sessions --exit-when-empty 600 --color",
	);
	assert.equal(
		ensureAllPayload({ renderer: "local" }),
		`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600`,
	);
	assert.equal(
		reloadAllPayload({ renderer: "local" }),
		`${exec} /tmp/sidebar-cli.ts reload-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600`,
	);
});

test("renderer daemon forwards --renderer daemon to the per-window watch pane", () => {
	const command = watchCommandFor({ renderer: "daemon" });
	assert.equal(
		command,
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --all-sessions --exit-when-empty 600 --color --renderer daemon",
	);
	const tokens = command.split(" ");
	assert.equal(flagCount(tokens, "--renderer"), 1, command);
	assert.equal(tokens[tokens.indexOf("--renderer") + 1], "daemon");
	assert.equal(flagCount(tokens, "--color"), 1, command);
	// Bare flags stay unquoted.
	assert.equal(command.includes("'--renderer'"), false, command);

	// Session scope and a missing store keep their own forwarding intact.
	assert.equal(
		watchCommandFor({ renderer: "daemon", allSessions: false, exitWhenEmptySeconds: 0 }),
		"node /tmp/sidebar-cli.ts watch --store /tmp/store --session --color --renderer daemon",
	);
});

test("renderer daemon forwards --renderer daemon to ensure-all", () => {
	assert.equal(
		ensureAllPayload({ renderer: "daemon" }),
		`${exec} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600 --renderer daemon`,
	);
	assert.equal(
		ensureAllPayload({ renderer: "daemon", allSessions: false, width: 42 }, { storeDir: undefined }),
		`${exec} /tmp/sidebar-cli.ts ensure-all --width 42 --all-windows --session --exit-when-empty 600 --renderer daemon`,
	);
	const tokens = ensureAllPayload({ renderer: "daemon" }).split(" ");
	assert.equal(flagCount(tokens, "--renderer"), 1);
	assert.equal(tokens[tokens.indexOf("--renderer") + 1], "daemon");
});

test("renderer daemon forwards --renderer daemon to reload-all", () => {
	assert.equal(
		reloadAllPayload({ renderer: "daemon" }),
		`${exec} /tmp/sidebar-cli.ts reload-all --store /tmp/store --width 34 --all-windows --all-sessions --exit-when-empty 600 --renderer daemon`,
	);
	assert.equal(
		reloadAllPayload({ renderer: "daemon", allSessions: false }),
		`${exec} /tmp/sidebar-cli.ts reload-all --store /tmp/store --width 34 --all-windows --session --exit-when-empty 600 --renderer daemon`,
	);
});

test("close-all never passes --renderer", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config: { renderer: "daemon" } });
	sidebar.closeAll();
	assert.equal(
		runShellCommand(runner.calls),
		`${exec} /tmp/sidebar-cli.ts close-all --store /tmp/store`,
	);
});

// The two e2e tests below spawn a private tmux server with the real tmux binary, so they are
// opt-in: a plain `node --test` run never executes tmux at all (not even `tmux -V`).
const e2eEnabled = process.env.PI_STATUS_E2E_TMUX === "1";

function tmuxBinaryAvailable(): boolean {
	return spawnSync("tmux", ["-V"], { encoding: "utf8" }).status === 0;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => {
		setTimeout(resolve, ms);
	});
}

async function waitFor(
	predicate: () => boolean,
	timeoutMs = 15000,
	intervalMs = 100,
): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await sleep(intervalMs);
	}
	return predicate();
}

function listLockFiles(storeDir: string): string[] {
	try {
		return readdirSync(storeDir).filter((name) =>
			/^sidebar-ensure-all-[0-9a-f]{12}\.lock$/.test(name)
		);
	} catch {
		return [];
	}
}

function readLockPid(path: string): number | null {
	try {
		const raw = readFileSync(path, "utf8").trim();
		if (!/^[1-9]\d*$/.test(raw)) return null;
		const pid = Number(raw);
		return Number.isSafeInteger(pid) && pid > 0 ? pid : null;
	} catch {
		return null;
	}
}

interface TmuxResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

interface TempTmux {
	dir: string;
	storeDir: string;
	tmux: (args: string[]) => TmuxResult;
	run: (args: string[]) => string;
	tmuxEnv: string;
	s1Pane: string;
	windows: { s1: string[]; s2: string[] };
}

function sidebarPaneCounts(tmux: (args: string[]) => TmuxResult): Map<string, number> {
	const output = tmux(["list-panes", "-a", "-F", "#{window_id}\t#{@pi_sidebar}"]).stdout;
	const counts = new Map<string, number>();
	for (const line of output.split(/\r?\n/)) {
		const [windowId, flag] = line.split("\t");
		if (!windowId) continue;
		const current = counts.get(windowId) ?? 0;
		counts.set(windowId, flag === "1" ? current + 1 : current);
	}
	return counts;
}

function startTempTmux(t: TestContext): TempTmux {
	const dir = mkdtempSync(join(tmpdir(), "pi-status-e2e-"));
	const storeDir = join(dir, "store");
	mkdirSync(storeDir, { recursive: true });
	// The whole server lives inside `dir`: the default socket name under a private
	// TMUX_TMPDIR. process.env is never touched, and the plain `tmux` that the ensure-all
	// daemon spawns inherits TMUX_TMPDIR from the tmux server environment, so it can only
	// ever reach this temp server — never the developer's live one.
	// The server must start without TMUX/TMUX_PANE: tmux run-shell children inherit
	// the server environment and would otherwise mask a missing TMUX_PANE export.
	const serverEnv: NodeJS.ProcessEnv = { ...process.env, TMUX_TMPDIR: dir };
	delete serverEnv.TMUX;
	delete serverEnv.TMUX_PANE;
	const tmux = (args: string[]): TmuxResult => {
		const result = spawnSync("tmux", args, {
			encoding: "utf8",
			env: serverEnv,
			timeout: 5000,
		});
		return {
			status: result.status,
			stdout: result.stdout ?? "",
			stderr: result.stderr ?? "",
		};
	};
	// Same contract as pane.ts defaultRun: throw on failure, return trimmed stdout. Injected
	// into TmuxSidebar.create so no code path falls back to defaultRun/process.env.
	const run = (args: string[]): string => {
		const result = tmux(args);
		if (result.status !== 0) {
			throw new Error(`tmux ${args[0] ?? ""} exited with ${String(result.status)}`);
		}
		return result.stdout.trim();
	};
	const stopDaemons = async (): Promise<void> => {
		for (let attempt = 0; attempt < 50; attempt += 1) {
			const locks = listLockFiles(storeDir);
			if (locks.length === 0) return;
			for (const lock of locks) {
				const pid = readLockPid(join(storeDir, lock));
				if (pid === null) continue;
				try {
					process.kill(pid, "SIGTERM");
				} catch {
					// Already gone.
				}
			}
			await sleep(100);
		}
	};
	t.after(async () => {
		await stopDaemons();
		tmux(["kill-server"]);
		rmSync(dir, { recursive: true, force: true });
	});

	const created = tmux([
		"-f",
		"/dev/null",
		"new-session",
		"-d",
		"-s",
		"s1",
		"-x",
		"200",
		"-y",
		"50",
		"sleep 60",
	]);
	assert.equal(created.status, 0, created.stderr);
	const s1Pane = tmux(["list-panes", "-t", "s1", "-F", "#{pane_id}"]).stdout.trim()
		.split(/\r?\n/)[0] ?? "";
	assert.notEqual(s1Pane, "", "expected s1 to have a pane");
	assert.equal(tmux(["new-window", "-t", "s1", "sleep 60"]).status, 0);
	assert.equal(
		tmux(["new-session", "-d", "-s", "s2", "-x", "200", "-y", "50", "sleep 60"]).status,
		0,
	);
	const info = tmux(["display-message", "-p", "#{socket_path},#{pid}"]);
	assert.equal(info.status, 0, info.stderr);
	const tmuxEnv = `${info.stdout.trim()},0`;
	assert.equal(tmuxEnv.startsWith("/"), true, tmuxEnv);
	const [socketPath] = tmuxEnv.split(",");
	assert.equal(
		(socketPath ?? "").startsWith(dir),
		true,
		`temp server socket must live inside ${dir}: ${tmuxEnv}`,
	);

	const windowsOutput = tmux(["list-windows", "-a", "-F", "#{session_name}\t#{window_id}"])
		.stdout;
	const windows = { s1: [] as string[], s2: [] as string[] };
	for (const line of windowsOutput.split(/\r?\n/)) {
		const [sessionName, windowId] = line.split("\t");
		if (!windowId) continue;
		if (sessionName === "s1") windows.s1.push(windowId);
		if (sessionName === "s2") windows.s2.push(windowId);
	}
	assert.equal(windows.s1.length, 2);
	assert.equal(windows.s2.length, 1);

	return { dir, storeDir, tmux, run, tmuxEnv, s1Pane, windows };
}

test(
	"ensureAll + real tmux: session display scope still covers every window",
	{
		skip: e2eEnabled
			? false
			: "set PI_STATUS_E2E_TMUX=1 to run the private tmux server e2e (spawns the real tmux binary)",
		timeout: 30000,
	},
	async (t) => {
		if (!tmuxBinaryAvailable()) {
			t.skip("tmux binary not available");
			return;
		}
		const server = startTempTmux(t);
		assert.equal(process.env.TMUX, undefined, "the e2e must never touch process.env.TMUX");
		const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
		const sidebar = TmuxSidebar.create(
			{
				enabled: true,
				width: 34,
				allSessions: false,
				exitWhenEmptySeconds: 600,
				renderer: "local",
			},
			{
				environment: { TMUX: server.tmuxEnv, TMUX_PANE: server.s1Pane },
				storeDir: server.storeDir,
				entryScript: scriptPath,
				run: server.run,
			},
		);
		assert.ok(sidebar, "expected create() to resolve the window");
		sidebar.ensureAll();

		const allWindowIds = [...server.windows.s1, ...server.windows.s2];
		const covered = (): boolean => {
			const counts = sidebarPaneCounts(server.tmux);
			return allWindowIds.every((windowId) => (counts.get(windowId) ?? 0) === 1);
		};
		const ok = await waitFor(covered);
		assert.equal(
			ok,
			true,
			`windows were not covered; panes:\n${
				server.tmux([
					"list-panes",
					"-a",
					"-F",
					"#{session_name} #{window_id} #{pane_id} #{@pi_sidebar}",
				]).stdout
			}`,
		);

		// Display scope is forwarded to the watch command of every spawned sidebar pane.
		const listing = server.tmux([
			"list-panes",
			"-a",
			"-F",
			"#{pane_id}\t#{pane_start_command}",
		]).stdout;
		const watchCommands = listing
			.split(/\r?\n/)
			.map((line) => line.slice(line.indexOf("\t") + 1))
			.filter((command) => command.includes("sidebar-cli.ts"));
		assert.equal(watchCommands.length, allWindowIds.length, listing);
		assert.equal(
			watchCommands.some((command) => command.includes("--session")),
			true,
			listing,
		);
		assert.equal(
			watchCommands.some((command) => command.includes("--all-sessions")),
			false,
			listing,
		);

		const locks = listLockFiles(server.storeDir);
		assert.equal(locks.length, 1, `locks: ${locks.join(", ")}`);
		const pid = readLockPid(join(server.storeDir, locks[0] ?? ""));
		assert.notEqual(pid, null, "lock file must contain the daemon pid");
		assert.doesNotThrow(
			() => process.kill(pid as number, 0),
			"ensure-all daemon must stay alive",
		);

		// Wait past one daemon tick: the daemon stays alive and never duplicates panes.
		await sleep(1500);
		const after = sidebarPaneCounts(server.tmux);
		for (const windowId of allWindowIds) {
			assert.equal(after.get(windowId) ?? 0, 1, "exactly one sidebar pane per window");
		}
		assert.doesNotThrow(
			() => process.kill(pid as number, 0),
			"ensure-all daemon must stay alive",
		);
	},
);

test(
	"ensureAll + real tmux: default all-windows daemon covers every window and never duplicates a pane",
	{
		skip: e2eEnabled
			? false
			: "set PI_STATUS_E2E_TMUX=1 to run the private tmux server e2e (spawns the real tmux binary)",
		timeout: 30000,
	},
	async (t) => {
		if (!tmuxBinaryAvailable()) {
			t.skip("tmux binary not available");
			return;
		}
		const server = startTempTmux(t);
		assert.equal(process.env.TMUX, undefined, "the e2e must never touch process.env.TMUX");
		const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
		const sidebar = TmuxSidebar.create(
			{
				enabled: true,
				width: 34,
				allSessions: true,
				exitWhenEmptySeconds: 600,
				renderer: "local",
			},
			{
				environment: { TMUX: server.tmuxEnv, TMUX_PANE: server.s1Pane },
				storeDir: server.storeDir,
				entryScript: scriptPath,
				run: server.run,
			},
		);
		assert.ok(sidebar, "expected create() to resolve the window");
		sidebar.ensureAll();

		const allWindowIds = [...server.windows.s1, ...server.windows.s2];
		const covered = (): boolean => {
			const counts = sidebarPaneCounts(server.tmux);
			return allWindowIds.every((windowId) => (counts.get(windowId) ?? 0) === 1);
		};
		const ok = await waitFor(covered);
		assert.equal(
			ok,
			true,
			`windows were not covered; panes:\n${
				server.tmux([
					"list-panes",
					"-a",
					"-F",
					"#{session_name} #{window_id} #{pane_id} #{@pi_sidebar}",
				]).stdout
			}`,
		);

		const locks = listLockFiles(server.storeDir);
		assert.equal(locks.length, 1, `locks: ${locks.join(", ")}`);
		const pid = readLockPid(join(server.storeDir, locks[0] ?? ""));
		assert.notEqual(pid, null, "lock file must contain the daemon pid");

		// Give the daemon more than one tick: it must not create duplicate panes.
		await sleep(2500);
		const after = sidebarPaneCounts(server.tmux);
		for (const windowId of allWindowIds) {
			assert.equal(after.get(windowId) ?? 0, 1, `window ${windowId} must keep exactly one sidebar`);
		}
		assert.doesNotThrow(
			() => process.kill(pid as number, 0),
			"ensure-all daemon must stay alive",
		);
	},
);

test("tmux guard: refuseTmux records and throws, and a guarded child can never run real tmux", (t) => {
	// Tripwire runner: records the argv then refuses. Splice so afterEach stays green.
	assert.throws(() => refuseTmux(["list-panes", "-a"]), /refusing to run tmux/);
	assert.deepEqual(tmuxAttempts.splice(0), [["list-panes", "-a"]]);

	const guard = tmuxGuard(t);
	const probe = spawnSync("tmux", ["list-panes", "-a"], { encoding: "utf8", env: guard.env() });
	assert.equal(probe.status, 127, "the only tmux on PATH must be the 127-exit shim");
	assert.deepEqual(guard.attempts(), ["list-panes -a"]);

	// Even an environment that looks like a developer shell inside tmux still hits the shim.
	const hostile = spawnSync("tmux", ["list-panes", "-a"], {
		encoding: "utf8",
		env: { ...guard.env(), TMUX: environment.TMUX, TMUX_PANE: environment.TMUX_PANE },
	});
	assert.equal(hostile.status, 127, "TMUX in the env must not bypass the shim");
	assert.deepEqual(guard.attempts(), ["list-panes -a", "list-panes -a"]);

	// The shim never starts a server: the private socket dir stays empty.
	assert.deepEqual(readdirSync(guard.socketDir), [], "no tmux server may be created");

	// The file-level guard removed the developer's live-server variables.
	assert.equal(process.env.TMUX, undefined);
	assert.equal(process.env.TMUX_PANE, undefined);
});
