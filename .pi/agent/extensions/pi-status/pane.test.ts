import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { TmuxSidebar } from "./pane.ts";
import type { TmuxSidebarConfig, TmuxSidebarOptions } from "./pane.ts";

const environment: NodeJS.ProcessEnv = {
	TMUX: "/tmp/tmux-1000/default,42,0",
	TMUX_PANE: "%1",
};

const baseConfig: TmuxSidebarConfig = {
	enabled: true,
	width: 34,
	allSessions: true,
	allWindows: true,
	exitWhenEmptySeconds: 600,
};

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
	const { config, env, ...rest } = options;
	return TmuxSidebar.create(
		{ ...baseConfig, ...config },
		{
			environment: env ?? environment,
			storeDir: "/tmp/store",
			entryScript: "/tmp/sidebar-cli.ts",
			run: runner.run,
			...rest,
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
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		["list-panes", "-t", "@3", "-F", listFormat],
	]);
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 0);

	// A second ensure() re-lists instead of trusting the cached pane id.
	assert.equal(sidebar.ensure(), "%7");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(runner.calls.length, 3);
	assert.deepEqual(runner.calls[runner.calls.length - 1], [
		"list-panes",
		"-t",
		"@3",
		"-F",
		listFormat,
	]);
});

test("ensure treats the current pane as the sidebar when it is flagged", () => {
	const runner = fakeRun(
		defaultResponder({ "list-panes": "%1\t1\n%2\t0\n" }),
	);
	const sidebar = ensureSidebar(runner, { env: { ...environment, TMUX_PANE: "%1" } });
	assert.equal(sidebar.ensure(), "%1");
	assert.equal(runner.calls.filter((args) => args[0] === "split-window").length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 0);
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
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 1);
	assert.equal(runner.calls.filter((args) => args[0] === "list-panes").length, 2);
	assert.equal(runner.calls.length, 5);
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
	assert.equal(setOptions.length, 2);
	assert.deepEqual(setOptions[setOptions.length - 1], [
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
	]);
	assert.equal(splitCalls(runner.calls).length, 0);
	assert.equal(runner.calls.filter((args) => args[0] === "set-option").length, 0);
});

test("ensureAll spawns the daemon with run-shell -b and the exact ensured command", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.ensureAll();
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		[
			"run-shell",
			"-b",
			`${process.execPath} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --exit-when-empty 600`,
		],
	]);
});

test("ensureAll passes --session instead of --all-windows when allSessions is false", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config: { allSessions: false } });
	sidebar.ensureAll();
	const expected =
		`${process.execPath} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --session --exit-when-empty 600`;
	const payload = `TMUX_PANE=%1 ${expected}`;
	assert.deepEqual(runner.calls, [
		["display-message", "-p", "-t", "%1", "#{window_id}"],
		["run-shell", "-b", payload],
	]);
	const command = runShellCommand(runner.calls);
	assert.equal(command, payload);
	const tokens = command.split(" ");
	assert.equal(tokens[0], "TMUX_PANE=%1");
	const flagTokens = tokens.slice(1);
	assert.equal(flagTokens.includes("--all-windows"), false);
	assert.equal(flagTokens.includes("--all-sessions"), false);
	assert.equal(flagTokens.includes("--session"), true);
	// Bare flags are SAFE_TOKENs and must never be shell-quoted.
	assert.equal(flagTokens.filter((token) => token.includes("session") || token.includes("windows")).length, 1);
	// --session is a bare flag: the next token is another flag, never its value.
	assert.equal(flagTokens[flagTokens.indexOf("--session") + 1], "--exit-when-empty");
});

test("ensureAll exports TMUX_PANE for the spawned shell in session mode only", () => {
	const runner = fakeRun(
		defaultResponder({ "display-message": "@0\n", "list-panes": "" }),
	);
	const sidebar = ensureSidebar(runner, {
		env: { ...environment, TMUX_PANE: "%2" },
		config: { allSessions: false },
	});
	sidebar.ensureAll();
	const shells = runShellCalls(runner.calls);
	assert.equal(shells.length, 1);
	const shell = shells[0] ?? [];
	assert.equal(shell.length, 3);
	assert.equal(shell[1], "-b");
	assert.equal(shell.includes("-t"), false);
	const payload = shell[2] ?? "";
	// The exported pane target is TMUX_PANE, never the resolved window id.
	assert.equal(
		payload,
		`TMUX_PANE=%2 ${process.execPath} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --session --exit-when-empty 600`,
	);
	assert.equal(payload.includes("@0"), false, payload);

	const defaultRunner = fakeRun(defaultResponder());
	const defaultSidebar = ensureSidebar(defaultRunner);
	defaultSidebar.ensureAll();
	const defaultShell = runShellCalls(defaultRunner.calls)[0] ?? [];
	assert.equal(defaultShell.length, 3);
	assert.equal(
		defaultShell[2],
		`${process.execPath} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --exit-when-empty 600`,
	);
	assert.equal((defaultShell[2] ?? "").includes("TMUX_PANE="), false);
});

test("ensureAll passes --all-windows and never --session when allSessions is true", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner);
	sidebar.ensureAll();
	const tokens = runShellCommand(runner.calls).split(" ");
	assert.equal(tokens.includes("--all-windows"), true);
	assert.equal(tokens.includes("--session"), false);
	assert.equal(tokens.includes("--all-sessions"), false);
});

test("ensureAll passes width verbatim", () => {
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { config: { width: 42 } });
	sidebar.ensureAll();
	const command = runShellCommand(runner.calls);
	assert.equal(command.includes("--width 42"), true);
	assert.equal(
		command,
		`${process.execPath} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 42 --all-windows --exit-when-empty 600`,
	);
});

test("ensureAll clamps a non-positive exitWhenEmptySeconds to 0 and never omits the flag", () => {
	for (const exitWhenEmptySeconds of [0, -5]) {
		const runner = fakeRun(defaultResponder());
		const sidebar = ensureSidebar(runner, { config: { exitWhenEmptySeconds } });
		sidebar.ensureAll();
		const command = runShellCommand(runner.calls);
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
	const runner = fakeRun(defaultResponder());
	const sidebar = ensureSidebar(runner, { storeDir: undefined });
	sidebar.ensureAll();
	const command = runShellCommand(runner.calls);
	assert.equal(
		command,
		`${process.execPath} /tmp/sidebar-cli.ts ensure-all --width 34 --all-windows --exit-when-empty 600`,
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
		"'/opt/my node/bin/node' '/tmp/my dir/sidebar-cli.ts' ensure-all --store '/tmp/store dir' --width 34 --all-windows --exit-when-empty 600",
	);

	const apostropheRunner = fakeRun(defaultResponder());
	const apostrophe = ensureSidebar(apostropheRunner, {
		entryScript: "/tmp/it's dir/sidebar-cli.ts",
		storeDir: "/tmp/it's dir",
	});
	apostrophe.ensureAll();
	assert.equal(
		runShellCommand(apostropheRunner.calls),
		`${process.execPath} '/tmp/it'\\''s dir/sidebar-cli.ts' ensure-all --store '/tmp/it'\\''s dir' --width 34 --all-windows --exit-when-empty 600`,
	);

	const sessionRunner = fakeRun(defaultResponder());
	const session = ensureSidebar(sessionRunner, {
		entryScript: "/tmp/my dir/sidebar-cli.ts",
		storeDir: "/tmp/store dir",
		config: { allSessions: false },
	});
	session.ensureAll();
	assert.equal(
		runShellCommand(sessionRunner.calls),
		`TMUX_PANE=%1 ${process.execPath} '/tmp/my dir/sidebar-cli.ts' ensure-all --store '/tmp/store dir' --width 34 --session --exit-when-empty 600`,
	);

	// A hostile or odd TMUX_PANE is shell-quoted too.
	const weirdPaneRunner = fakeRun(defaultResponder());
	const weirdPane = ensureSidebar(weirdPaneRunner, {
		env: { ...environment, TMUX_PANE: "%1 x" },
		config: { allSessions: false },
	});
	weirdPane.ensureAll();
	const weirdPayload = runShellCommand(weirdPaneRunner.calls);
	assert.equal(weirdPayload.startsWith("TMUX_PANE='%1 x' "), true, weirdPayload);
	assert.equal(
		weirdPayload.slice("TMUX_PANE='%1 x' ".length),
		`${process.execPath} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --session --exit-when-empty 600`,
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
	assert.equal(isAbsolute(process.execPath), true);
	assert.equal(command.startsWith(`${process.execPath} `), true);
	assert.equal(
		command,
		`${process.execPath} ${expectedScript} ensure-all --store /tmp/store --width 34 --all-windows --exit-when-empty 600`,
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
		`${process.execPath} /tmp/sidebar-cli.ts ensure-all --store /tmp/store --width 34 --all-windows --exit-when-empty 600`,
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

test("ensureAll emits argv that sidebar-cli.ts ensure-all accepts", (t) => {
	const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
	if (!existsSync(scriptPath)) {
		t.skip("sidebar-cli.ts is not present next to pane.ts");
		return;
	}
	const workDir = mkdtempSync(join(tmpdir(), "pi-status-argv-"));
	const storeDir = join(workDir, "store");
	const emptyTmuxTmp = join(workDir, "tmux-tmp");
	mkdirSync(storeDir, { recursive: true });
	mkdirSync(emptyTmuxTmp, { recursive: true });
	t.after(() => {
		rmSync(workDir, { recursive: true, force: true });
	});
	// An empty TMUX_TMPDIR with no TMUX guarantees the CLI can never reach a real server.
	const cliEnv: NodeJS.ProcessEnv = { ...process.env, TMUX_TMPDIR: emptyTmuxTmp };
	delete cliEnv.TMUX;
	delete cliEnv.TMUX_PANE;
	const runCli = (words: string[]) => {
		const result = spawnSync(process.execPath, words, {
			encoding: "utf8",
			timeout: 10000,
			env: cliEnv,
		});
		return {
			status: result.status,
			stdout: result.stdout ?? "",
			stderr: result.stderr ?? "",
		};
	};

	const sessionRunner = fakeRun(defaultResponder());
	const session = ensureSidebar(sessionRunner, {
		config: { allSessions: false },
		entryScript: scriptPath,
		storeDir,
	});
	session.ensureAll();
	const sessionPayload = runShellCommand(sessionRunner.calls);
	assert.equal(sessionPayload.startsWith("TMUX_PANE=%1 "), true, sessionPayload);
	const sessionWords = shellWords(sessionPayload.slice("TMUX_PANE=%1 ".length));
	assert.equal(sessionWords[0], process.execPath);
	assert.equal(sessionWords[1], scriptPath);
	assert.equal(sessionWords[2], "ensure-all");
	assert.equal(sessionWords.includes("--session"), true);
	// Without TMUX_PANE the --session daemon exits 0 at the documented guard.
	const sessionResult = runCli(sessionWords.slice(1));
	assert.equal(sessionResult.status, 0, sessionResult.stderr);
	assert.match(sessionResult.stderr, /tmux/i);
	assert.equal(/usage:/i.test(sessionResult.stderr), false, sessionResult.stderr);
	assert.equal(
		sessionResult.stderr.includes("does not take a value"),
		false,
		sessionResult.stderr,
	);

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
	// No tmux server is reachable, so the daemon exits 0 silently after the first scan.
	const allResult = runCli(allWords.slice(1));
	assert.equal(allResult.status, 0, allResult.stderr);
	assert.equal(allResult.stderr, "");
	assert.deepEqual(listLockFiles(storeDir), []);
});

const hasTmux = spawnSync("tmux", ["-V"], { encoding: "utf8" }).status === 0;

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
	tmuxEnv: string;
	s1Pane: string;
	windows: { s1: string[]; s2: string[] };
}

let tempServerCounter = 0;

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
	tempServerCounter += 1;
	const sock = `pi-status-e2e-${process.pid}-${tempServerCounter}`;
	const saved = {
		TMUX: process.env.TMUX,
		TMUX_PANE: process.env.TMUX_PANE,
		TMUX_TMPDIR: process.env.TMUX_TMPDIR,
	};
	// The server must start without TMUX/TMUX_PANE: tmux run-shell children inherit
	// the server environment and would otherwise mask a missing TMUX_PANE export.
	const serverEnv: NodeJS.ProcessEnv = { ...process.env, TMUX_TMPDIR: dir };
	delete serverEnv.TMUX;
	delete serverEnv.TMUX_PANE;
	const tmux = (args: string[]): TmuxResult => {
		const result = spawnSync("tmux", ["-L", sock, ...args], {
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
	const restoreEnv = (): void => {
		if (saved.TMUX === undefined) delete process.env.TMUX;
		else process.env.TMUX = saved.TMUX;
		if (saved.TMUX_PANE === undefined) delete process.env.TMUX_PANE;
		else process.env.TMUX_PANE = saved.TMUX_PANE;
		if (saved.TMUX_TMPDIR === undefined) delete process.env.TMUX_TMPDIR;
		else process.env.TMUX_TMPDIR = saved.TMUX_TMPDIR;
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
		restoreEnv();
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

	// defaultRun spawns a plain tmux client reading TMUX from process.env.
	process.env.TMUX = tmuxEnv;
	delete process.env.TMUX_PANE;
	return { dir, storeDir, tmux, tmuxEnv, s1Pane, windows };
}

test(
	"ensureAll + real tmux: session mode daemon stays alive and covers only the current session",
	{ skip: !hasTmux, timeout: 30000 },
	async (t) => {
		const server = startTempTmux(t);
		const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
		const sidebar = TmuxSidebar.create(
			{
				enabled: true,
				width: 34,
				allSessions: false,
				allWindows: true,
				exitWhenEmptySeconds: 600,
			},
			{
				environment: { TMUX: server.tmuxEnv, TMUX_PANE: server.s1Pane },
				storeDir: server.storeDir,
				entryScript: scriptPath,
			},
		);
		assert.ok(sidebar, "expected create() to resolve the window");
		sidebar.ensureAll();

		const covered = (): boolean => {
			const counts = sidebarPaneCounts(server.tmux);
			return server.windows.s1.every((windowId) => (counts.get(windowId) ?? 0) === 1);
		};
		const ok = await waitFor(covered);
		assert.equal(
			ok,
			true,
			`session windows were not covered; panes:\n${
				server.tmux([
					"list-panes",
					"-a",
					"-F",
					"#{session_name} #{window_id} #{pane_id} #{@pi_sidebar}",
				]).stdout
			}`,
		);

		const counts = sidebarPaneCounts(server.tmux);
		for (const windowId of server.windows.s2) {
			assert.equal(counts.get(windowId) ?? 0, 0, "session mode must not touch other sessions");
		}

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
		for (const windowId of server.windows.s1) {
			assert.equal(after.get(windowId) ?? 0, 1, "exactly one sidebar pane per session window");
		}
		for (const windowId of server.windows.s2) {
			assert.equal(after.get(windowId) ?? 0, 0, "other sessions stay untouched");
		}
		assert.doesNotThrow(
			() => process.kill(pid as number, 0),
			"ensure-all daemon must stay alive",
		);
	},
);

test(
	"ensureAll + real tmux: default all-windows daemon covers every window and never duplicates a pane",
	{ skip: !hasTmux, timeout: 30000 },
	async (t) => {
		const server = startTempTmux(t);
		const scriptPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
		const sidebar = TmuxSidebar.create(
			{
				enabled: true,
				width: 34,
				allSessions: true,
				allWindows: true,
				exitWhenEmptySeconds: 600,
			},
			{
				environment: { TMUX: server.tmuxEnv, TMUX_PANE: server.s1Pane },
				storeDir: server.storeDir,
				entryScript: scriptPath,
			},
		);
		assert.ok(sidebar, "expected create() to resolve the window");
		sidebar.ensureAll();

		const allWindows = [...server.windows.s1, ...server.windows.s2];
		const covered = (): boolean => {
			const counts = sidebarPaneCounts(server.tmux);
			return allWindows.every((windowId) => (counts.get(windowId) ?? 0) === 1);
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
		for (const windowId of allWindows) {
			assert.equal(after.get(windowId) ?? 0, 1, `window ${windowId} must keep exactly one sidebar`);
		}
		assert.doesNotThrow(
			() => process.kill(pid as number, 0),
			"ensure-all daemon must stay alive",
		);
	},
);
