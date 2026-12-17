import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildWatchCommand, main, parseArgs, shellQuote } from "./sidebar-cli.ts";
import type { CliIO } from "./sidebar-cli.ts";

const cliPath = join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
const DEAD_PID = 2147483647;
const TMUX_ENV = "/tmp/tmux-1000/default,42,0";
const TMUX_SERVER = "/tmp/tmux-1000/default,42";

interface CaptureStream {
	write(chunk: string): boolean;
}

function capture(): { stream: CaptureStream; text: () => string } {
	let buffer = "";
	return {
		stream: {
			write(chunk: string): boolean {
				buffer += chunk;
				return true;
			},
		},
		text: () => buffer,
	};
}

async function withTempStore(run: (dir: string) => Promise<void> | void): Promise<void> {
	const dir = mkdtempSync(join(tmpdir(), "pi-status-test-"));
	try {
		await run(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function writeRecord(storeDir: string, record: Record<string, unknown>): void {
	mkdirSync(storeDir, { recursive: true });
	writeFileSync(join(storeDir, `${String(record.pid)}.json`), `${JSON.stringify(record)}\n`, "utf8");
}

function liveRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		version: 1,
		pid: process.pid,
		sessionId: "s-live",
		state: "gen",
		updatedAt: Date.now(),
		title: "live session",
		...overrides,
	};
}

interface FakeRunner {
	calls: string[][];
	run: (args: string[]) => string;
}

function scriptedRun(responder: (args: string[]) => string): FakeRunner {
	const calls: string[][] = [];
	return {
		calls,
		run: (args: string[]) => {
			calls.push(args.slice());
			return responder(args);
		},
	};
}

function defaultResponder(overrides: Record<string, string> = {}): (args: string[]) => string {
	return (args) => {
		const command = args[0] ?? "";
		if (command in overrides) return overrides[command] ?? "";
		switch (command) {
			case "display-message":
				return "@3\n";
			case "list-panes":
				return "";
			case "split-window":
				return "%9\n";
			default:
				return "";
		}
	};
}

async function runMain(
	argv: string[],
	io: CliIO = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
	const out = capture();
	const err = capture();
	const code = await main(argv, { ...io, stdout: out.stream, stderr: err.stream });
	return { code, stdout: out.text(), stderr: err.text() };
}

test("watch --once renders an empty store, creating a missing store dir", async () => {
	await withTempStore(async (root) => {
		const store = join(root, "does", "not", "exist", "yet");
		const result = await runMain(["watch", "--once", "--store", store], { env: {} });
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 0/);
		assert.match(result.stdout, /no active agents/);
		assert.equal(result.stderr, "");
	});
});

test("watch --once renders live records and prunes dead pids", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		writeRecord(store, {
			version: 1,
			pid: DEAD_PID,
			sessionId: "s-dead",
			state: "idle",
			updatedAt: Date.now(),
			title: "dead session",
		});
		const result = await runMain(["watch", "--once", "--store", store], { env: {} });
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 1/);
		assert.match(result.stdout, /live session/);
		assert.doesNotMatch(result.stdout, /dead session/);
		assert.equal(existsSync(join(store, `${DEAD_PID}.json`)), false);
	});
});

test("watch --once toggles ANSI color only with --color on a non-TTY stream", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		const plain = await runMain(["watch", "--once", "--store", store], { env: {} });
		assert.equal(plain.code, 0);
		assert.equal(plain.stdout.includes("\x1b["), false);
		const colored = await runMain(["watch", "--once", "--store", store, "--color"], { env: {} });
		assert.equal(colored.code, 0);
		assert.equal(colored.stdout.includes("\x1b["), true);
	});
});

test("watch --once filters records to the current tmux server without touching tmux", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const otherPid = process.ppid;
		writeRecord(store, liveRecord({
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%1" },
			title: "matching server",
		}));
		writeRecord(store, {
			version: 1,
			pid: otherPid,
			sessionId: "s-other",
			state: "idle",
			updatedAt: Date.now(),
			title: "other server",
			tmux: { serverId: "other,9", windowId: "@1", paneId: "%4" },
		});
		const fake = scriptedRun(defaultResponder());
		const result = await runMain(["watch", "--once", "--store", store], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /Pi agents · 1/);
		assert.match(result.stdout, /matching server/);
		assert.doesNotMatch(result.stdout, /other server/);
		assert.equal(fake.calls.length, 0);
	});
});

test("watch --once resolves the current window when TMUX_PANE is set", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord({
			tmux: { serverId: TMUX_SERVER, windowId: "@3", paneId: "%1" },
			title: "window session",
		}));
		const fake = scriptedRun(defaultResponder());
		const result = await runMain(["watch", "--once", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.match(result.stdout, /@3\/%1\*/);
		assert.deepEqual(fake.calls, [["display-message", "-p", "-t", "%2", "#{window_id}"]]);
	});
});

test("ensure splits a sidebar pane and marks it", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%1\t\n" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			cwd: "/work/project",
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%9\n");
		assert.equal(result.stderr, "");
		assert.equal(fake.calls.length, 4);
		assert.deepEqual(fake.calls[0], ["display-message", "-p", "-t", "%2", "#{window_id}"]);
		assert.deepEqual(fake.calls[1], [
			"list-panes",
			"-t",
			"@3",
			"-F",
			"#{pane_id}\t#{@pi_sidebar}",
		]);
		const split = fake.calls[2] ?? [];
		assert.deepEqual(split.slice(0, 10), [
			"split-window",
			"-hbf",
			"-l",
			"34",
			"-d",
			"-P",
			"-F",
			"#{pane_id}",
			"-c",
			"/work/project",
		]);
		assert.equal(split.length, 11);
		assert.deepEqual(fake.calls[3], ["set-option", "-p", "-t", "%9", "@pi_sidebar", "1"]);
	});
});

test("ensure quotes the watch command and forwards width/exit-when-empty/all-sessions", async () => {
	await withTempStore(async (root) => {
		const store = resolve(join(root, "store dir", "it's"));
		const fake = scriptedRun(defaultResponder({ "list-panes": "" }));
		const result = await runMain([
			"ensure",
			"--store",
			store,
			"--width",
			"40",
			"--exit-when-empty",
			"600",
			"--all-sessions",
		], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			cwd: "/work",
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%9\n");
		const split = fake.calls.find((call) => call[0] === "split-window") ?? [];
		assert.equal(split[3], "40");
		const command = split[10] ?? "";
		const expected = buildWatchCommand({
			entryScript: cliPath,
			store,
			allSessions: true,
			exitWhenEmptySeconds: 600,
			color: true,
		});
		assert.equal(command, expected);
		assert.equal(
			command,
			[
				process.execPath,
				cliPath,
				"watch",
				"--store",
				store,
				"--all-sessions",
				"--exit-when-empty",
				"600",
				"--color",
			].map(shellQuote).join(" "),
		);
		assert.ok(command.includes(shellQuote(store)));
		assert.ok(command.endsWith(" --color"));
	});
});

test("shellQuote leaves safe tokens alone and single-quotes the rest", () => {
	assert.equal(shellQuote(""), "''");
	assert.equal(shellQuote("safe/path-1.ts"), "safe/path-1.ts");
	assert.equal(shellQuote("--store"), "--store");
	assert.equal(shellQuote("@3"), "@3");
	assert.equal(shellQuote("a b"), "'a b'");
	assert.equal(shellQuote("it's"), "'it'\\''s'");
	assert.equal(shellQuote(""), "''");
});

test("ensure reuses an existing @pi_sidebar pane without splitting", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%4\t1\n" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%4\n");
		assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
	});
});

test("ensure never splits when the current pane itself is the sidebar", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%1\t\n%2\t1\n" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%2\n");
		assert.equal(fake.calls.some((call) => call[0] === "split-window"), false);
	});
});

test("ensure outside tmux exits 0 with a stderr message and makes no tmux calls", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder());
		const noEnv = await runMain(["ensure", "--store", store], { env: {}, run: fake.run });
		assert.equal(noEnv.code, 0);
		assert.ok(noEnv.stderr.length > 0);
		assert.equal(fake.calls.length, 0);

		const noPane = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV },
			run: fake.run,
		});
		assert.equal(noPane.code, 0);
		assert.ok(noPane.stderr.length > 0);
		assert.equal(fake.calls.length, 0);
	});
});

test("ensure fails with exit 1 when split-window fails", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "", "split-window": "" }));
		const result = await runMain(["ensure", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 1);
		assert.ok(result.stderr.length > 0);
		assert.equal(result.stdout, "");
		assert.equal(fake.calls.some((call) => call[0] === "set-option"), false);
	});
});

test("toggle kills an existing @pi_sidebar pane", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "%4\t1\n" }));
		const result = await runMain(["toggle", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "");
		assert.equal(result.stderr, "");
		assert.deepEqual(fake.calls, [
			["display-message", "-p", "-t", "%2", "#{window_id}"],
			["list-panes", "-t", "@3", "-F", "#{pane_id}\t#{@pi_sidebar}"],
			["kill-pane", "-t", "%4"],
		]);
	});
});

test("toggle ensures a pane when none exists", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		const fake = scriptedRun(defaultResponder({ "list-panes": "" }));
		const result = await runMain(["toggle", "--store", store], {
			env: { TMUX: TMUX_ENV, TMUX_PANE: "%2" },
			run: fake.run,
			cwd: "/work",
		});
		assert.equal(result.code, 0);
		assert.equal(result.stdout, "%9\n");
		assert.equal(fake.calls.filter((call) => call[0] === "split-window").length, 1);
		assert.deepEqual(fake.calls[fake.calls.length - 1], [
			"set-option",
			"-p",
			"-t",
			"%9",
			"@pi_sidebar",
			"1",
		]);
	});
});

test("bad usage exits 2 and prints usage", async () => {
	const unknown = await runMain(["bogus"], { env: {} });
	assert.equal(unknown.code, 2);
	assert.match(unknown.stderr, /unknown command/);
	assert.match(unknown.stderr, /Usage:/);

	const badWidth = await runMain(["watch", "--width", "abc"], { env: {} });
	assert.equal(badWidth.code, 2);
	assert.match(badWidth.stderr, /invalid value/);
	assert.match(badWidth.stderr, /Usage:/);

	const missingStore = await runMain(["watch", "--store"], { env: {} });
	assert.equal(missingStore.code, 2);
	assert.match(missingStore.stderr, /missing value/);

	const unknownOption = await runMain(["watch", "--nope"], { env: {} });
	assert.equal(unknownOption.code, 2);
	assert.match(unknownOption.stderr, /unknown option/);
});

test("--help prints usage to stderr and exits 0", async () => {
	const result = await runMain(["--help"], { env: {} });
	assert.equal(result.code, 0);
	assert.match(result.stderr, /Usage:/);
	assert.equal(result.stdout, "");
});

test("parseArgs parses flags, defaults and clamps", () => {
	const defaults = parseArgs([]);
	assert.ok("options" in defaults);
	if (!("options" in defaults)) return;
	assert.equal(defaults.options.command, "watch");
	assert.equal(defaults.options.intervalMs, 1000);
	assert.equal(defaults.options.exitWhenEmptySeconds, 0);
	assert.equal(defaults.options.allSessions, true);
	assert.equal(defaults.options.color, undefined);
	assert.equal(defaults.options.once, false);
	assert.equal(defaults.options.width, 34);
	assert.equal(isAbsolute(defaults.options.store), true);

	const parsed = parseArgs([
		"--store=/tmp/x",
		"watch",
		"--interval-ms",
		"10",
		"--width=9999",
		"--no-color",
		"--once",
		"--exit-when-empty",
		"-5",
	]);
	assert.ok("options" in parsed);
	if (!("options" in parsed)) return;
	assert.equal(parsed.options.command, "watch");
	assert.equal(parsed.options.store, "/tmp/x");
	assert.equal(parsed.options.intervalMs, 50);
	assert.equal(parsed.options.width, 500);
	assert.equal(parsed.options.color, false);
	assert.equal(parsed.options.once, true);
	assert.equal(parsed.options.exitWhenEmptySeconds, 0);

	const bad = parseArgs(["watch", "--exit-when-empty", "soon"]);
	assert.ok("error" in bad);
});

test("direct invocation runs the CLI and exits 0 for watch --once", async () => {
	await withTempStore(async (dir) => {
		const store = join(dir, "store");
		writeRecord(store, liveRecord());
		const result = spawnSync(
			process.execPath,
			[cliPath, "watch", "--once", "--store", store],
			{
				encoding: "utf8",
				timeout: 15000,
				env: { ...process.env, TMUX: "", TMUX_PANE: "" },
			},
		);
		assert.equal(result.status, 0);
		assert.match(result.stdout, /Pi agents · 1/);
	});
});
