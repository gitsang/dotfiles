import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import test from "node:test";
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
