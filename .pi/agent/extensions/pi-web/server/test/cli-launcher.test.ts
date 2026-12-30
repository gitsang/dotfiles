import test from "node:test";
import assert from "node:assert/strict";
import {
	CliLaunchError,
	TmuxCliLauncher,
	TMUX_SESSION_NAME,
	WINDOW_LAUNCH_OPTION,
	WINDOW_SESSION_OPTION,
	cliLaunchEnv,
	cliWindowArgv,
	envArgs,
	isValidWindowLabel,
	parseListWindows,
	pollLaunch,
	tmuxHasSessionArgv,
	tmuxKillWindowArgv,
	tmuxListWindowsArgv,
	tmuxSetWindowOptionArgv,
	tmuxWindowAliveArgv,
	windowTarget,
	type TmuxRunner,
	type TmuxRunResult,
} from "../src/cli-launcher.ts";
import { LAUNCH_TOKEN_ENV_VAR } from "../src/cli-launcher.ts";
import { SOCKET_PATH_ENV_VAR } from "../src/paths.ts";

/** Records every argv; answers with a scripted result. */
function fakeRunner(handler?: (argv: string[]) => Partial<TmuxRunResult> | undefined): TmuxRunner & { calls: string[][] } {
	const calls: string[][] = [];
	const runner = {
		calls,
		run(argv: string[]): TmuxRunResult {
			calls.push([...argv]);
			const scripted = handler?.(argv) ?? {};
			return { ok: true, status: 0, stdout: "", stderr: "", ...scripted };
		},
	};
	return runner;
}

const OK = { ok: true, status: 0, stdout: "", stderr: "" };

// ---------------------------------------------------------------------------
// argv shape
// ---------------------------------------------------------------------------

test("cliWindowArgv: new-session -d when the shared tmux session does not exist yet", () => {
	const argv = cliWindowArgv({
		sessionExists: false,
		label: "cli-ab12cd34",
		cwd: "/home/sang/proj",
		piBin: "pi",
		env: { [SOCKET_PATH_ENV_VAR]: "/run/pi-web/agent.sock", [LAUNCH_TOKEN_ENV_VAR]: "tok-1" },
	});
	assert.deepEqual(argv, [
		"tmux",
		"new-session",
		"-d",
		"-s",
		"pi-web",
		"-n",
		"cli-ab12cd34",
		"-c",
		"/home/sang/proj",
		"-P",
		"-F",
		"#{window_id}",
		"-e",
		"PI_WEB_SOCKET=/run/pi-web/agent.sock",
		"-e",
		"PI_WEB_LAUNCH_TOKEN=tok-1",
		"pi",
	]);
});

test("cliWindowArgv: new-window -t pi-web: when the shared tmux session exists", () => {
	const argv = cliWindowArgv({
		sessionExists: true,
		label: "cli-ab12cd34",
		cwd: "/home/sang/proj",
		piBin: "/usr/local/bin/pi",
		env: { [LAUNCH_TOKEN_ENV_VAR]: "tok-2" },
		sessionFile: "/home/sang/.pi/agent/sessions/proj/2025-01-01_x.jsonl",
		name: "imported",
	});
	assert.deepEqual(argv, [
		"tmux",
		"new-window",
		"-t",
		"pi-web:",
		"-n",
		"cli-ab12cd34",
		"-c",
		"/home/sang/proj",
		"-P",
		"-F",
		"#{window_id}",
		"-e",
		"PI_WEB_LAUNCH_TOKEN=tok-2",
		"/usr/local/bin/pi",
		"--session",
		"/home/sang/.pi/agent/sessions/proj/2025-01-01_x.jsonl",
		"--name",
		"imported",
	]);
});

test("cliWindowArgv: -e pairs always precede the pi command argv", () => {
	const argv = cliWindowArgv({
		sessionExists: true,
		label: "cli-1",
		cwd: "/tmp",
		piBin: "pi",
		env: { A: "1", B: "2" },
	});
	const piIndex = argv.indexOf("pi");
	const lastEnvIndex = argv.lastIndexOf("-e");
	assert.ok(piIndex > 0);
	assert.ok(lastEnvIndex > 0 && lastEnvIndex < piIndex, "-e must come before the pi command");
	// the env pair itself is one argv element (`K=V`), never split
	assert.equal(argv[lastEnvIndex + 1], "B=2");
	assert.equal(argv.filter((part) => part === "-e").length, 2);
});

test("cliWindowArgv: a window target always uses the trailing-colon form", () => {
	const argv = cliWindowArgv({ sessionExists: true, label: "cli-1", cwd: "/tmp", piBin: "pi" });
	const t = argv.indexOf("-t");
	assert.equal(argv[t + 1], "pi-web:");
	assert.equal(argv.includes("pi-web"), false, "no bare session target (that would hit the active window)");
});

test("cliWindowArgv: cwd with spaces and quotes stays one argv element (no shell, no injection)", () => {
	const cwd = "/tmp/we ird \"dir\" $(touch /tmp/pwned) `id`";
	const argv = cliWindowArgv({ sessionExists: true, label: "cli-1", cwd, piBin: "pi" });
	const c = argv.indexOf("-c");
	assert.equal(argv[c + 1], cwd);
	assert.equal(argv.filter((part) => part === cwd).length, 1);
	for (const part of argv) {
		assert.equal(/[;|&>`$]/.test(part) && part !== cwd, false, `unexpected shell metacharacters in ${part}`);
	}
	// nothing is wrapped in `sh -c`
	assert.equal(argv.includes("-c", argv.indexOf("-c") + 1), false);
	assert.equal(argv.some((part) => part === "sh" || part === "/bin/sh"), false);
});

test("cliWindowArgv: session file / name are passed as separate argv entries", () => {
	const argv = cliWindowArgv({
		sessionExists: true,
		label: "cli-1",
		cwd: "/tmp",
		piBin: "pi",
		sessionFile: "/sessions/a b.jsonl",
		name: "my session",
	});
	assert.deepEqual(argv.slice(argv.indexOf("pi")), ["pi", "--session", "/sessions/a b.jsonl", "--name", "my session"]);
});

test("cliWindowArgv: rejects unsafe labels, session names, env and control characters", () => {
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "cli:0", cwd: "/tmp", piBin: "pi" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	// `.` would make tmux read `pi-web:cli.a` as window `cli` + pane `a`.
	assert.equal(isValidWindowLabel("cli.a"), false);
	assert.equal(isValidWindowLabel("cli-a"), true);
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "cli.a", cwd: "/tmp", piBin: "pi" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "bad label", cwd: "/tmp", piBin: "pi" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "", cwd: "/tmp", piBin: "pi" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "cli-1", cwd: "/tmp", piBin: "pi", session: "bad:session" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "cli-1", cwd: "relative/dir", piBin: "pi" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "cli-1", cwd: "/tmp", piBin: "" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => envArgs({ "BAD KEY": "v" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => envArgs({ GOOD: "line1\nline2" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
	assert.throws(
		() => cliWindowArgv({ sessionExists: false, label: "cli-1", cwd: "/tmp", piBin: "pi", sessionFile: "/a\nb" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "invalid_request",
	);
});

test("helper argv builders and list-windows parsing", () => {
	assert.deepEqual(tmuxHasSessionArgv("pi-web", "tmux"), ["tmux", "has-session", "-t", "pi-web"]);
	assert.deepEqual(tmuxListWindowsArgv("pi-web", "tmux"), ["tmux", "list-windows", "-t", "pi-web", "-F", "#{window_id}\t#{window_name}\t#{window_active}"]);
	assert.deepEqual(tmuxKillWindowArgv("pi-web:cli-1", "tmux"), ["tmux", "kill-window", "-t", "pi-web:cli-1"]);
	assert.deepEqual(tmuxSetWindowOptionArgv("pi-web:cli-1", "@pi_web_launch", "tok", "tmux"), [
		"tmux",
		"set-option",
		"-w",
		"-t",
		"pi-web:cli-1",
		"@pi_web_launch",
		"tok",
	]);
	assert.deepEqual(tmuxWindowAliveArgv("pi-web:cli-1", "tmux"), ["tmux", "display-message", "-p", "-t", "pi-web:cli-1", "#{window_id}"]);
	assert.equal(windowTarget("cli-1"), `${TMUX_SESSION_NAME}:cli-1`);
	assert.deepEqual(parseListWindows("@0\tcli-a\t0\n@1\tcli b\t1\n\nnonsense\n"), [
		{ id: "@0", name: "cli-a", active: false },
		{ id: "@1", name: "cli b", active: true },
	]);
	assert.deepEqual(cliLaunchEnv({ socketPath: "/run/agent.sock", launchToken: "tok" }), {
		PI_WEB_SOCKET: "/run/agent.sock",
		PI_WEB_LAUNCH_TOKEN: "tok",
	});
});

// ---------------------------------------------------------------------------
// TmuxCliLauncher
// ---------------------------------------------------------------------------

test("TmuxCliLauncher: creates the shared session first, then adds windows; env carries socket + token", () => {
	let sessionExists = false;
	const runner = fakeRunner((argv) => {
		if (argv[1] === "has-session") return sessionExists ? OK : { ok: false, status: 1, stderr: "can't find session" };
		if (argv[1] === "new-session") {
			sessionExists = true;
			return { ...OK, stdout: "@0\n" };
		}
		if (argv[1] === "new-window") return { ...OK, stdout: "@1\n" };
		return OK;
	});
	const launcher = new TmuxCliLauncher({ runner, piBin: "pi", socketPath: "/run/agent.sock" });
	const first = launcher.launch({ label: "cli-11111111", cwd: "/tmp", env: { [LAUNCH_TOKEN_ENV_VAR]: "tok-a" } });
	assert.deepEqual(first, { target: "pi-web:cli-11111111", label: "cli-11111111", windowId: "@0", mode: "new-session" });
	const second = launcher.launch({ label: "cli-22222222", cwd: "/tmp", env: { [LAUNCH_TOKEN_ENV_VAR]: "tok-b" } });
	assert.equal(second.mode, "new-window");
	assert.equal(second.target, "pi-web:cli-22222222");
	const newWindowCall = runner.calls.find((call) => call[1] === "new-window");
	assert.ok(newWindowCall);
	assert.equal(newWindowCall[newWindowCall.indexOf("-t") + 1], "pi-web:");
	// the daemon socket is always exported, the caller's token comes with it
	const envPairs = runner.calls
		.filter((call) => call[1] === "new-session" || call[1] === "new-window")
		.flatMap((call) => call.flatMap((part, index) => (call[index - 1] === "-e" ? [part] : [])));
	assert.ok(envPairs.includes("PI_WEB_SOCKET=/run/agent.sock"));
	assert.ok(envPairs.includes("PI_WEB_LAUNCH_TOKEN=tok-a"));
});

test("TmuxCliLauncher: a missing tmux binary is tmux_unavailable, a refused command is launch_failed", () => {
	const missing = fakeRunner((argv) => {
		if (argv[1] === "has-session") return { ok: false, status: null, error: "spawnSync tmux ENOENT" };
		return { ok: false, status: null, error: "spawnSync tmux ENOENT" };
	});
	const launcher = new TmuxCliLauncher({ runner: missing, piBin: "pi", socketPath: "/run/agent.sock" });
	assert.equal(launcher.hasSession(), false);
	assert.throws(
		() => launcher.launch({ label: "cli-1", cwd: "/tmp" }),
		(error: unknown) => error instanceof CliLaunchError && error.code === "tmux_unavailable",
	);

	const refused = fakeRunner((argv) => {
		if (argv[1] === "has-session") return OK;
		return { ok: false, status: 1, stderr: "duplicate window name" };
	});
	const launcher2 = new TmuxCliLauncher({ runner: refused, piBin: "pi", socketPath: "/run/agent.sock" });
	assert.throws(
		() => launcher2.launch({ label: "cli-1", cwd: "/tmp" }),
		(error: unknown) =>
			error instanceof CliLaunchError && error.code === "launch_failed" && /duplicate window name/.test(error.message),
	);

	// a runner that THROWS (not just fails) is still a structured CliLaunchError:
	// `hasSession()` runs before the launch command and must not leak raw errors.
	const throwing = new TmuxCliLauncher({
		runner: {
			run(): TmuxRunResult {
				throw new Error("tmux runner exploded");
			},
		},
		piBin: "pi",
		socketPath: "/run/agent.sock",
	});
	assert.throws(
		() => throwing.launch({ label: "cli-1", cwd: "/tmp" }),
		(error: unknown) =>
			error instanceof CliLaunchError &&
			error.code === "launch_failed" &&
			/tmux runner exploded/.test(error.message),
	);
});

test("TmuxCliLauncher: window liveness, kill and best-effort tags", () => {
	const runner = fakeRunner((argv) => {
		if (argv[1] === "display-message") return { ...OK, stdout: argv[argv.length - 2] === "pi-web:gone" ? "" : "@3\n" };
		if (argv[1] === "list-windows") return { ...OK, stdout: "@3\tcli-3\t1\n" };
		if (argv[1] === "set-option") return { ok: false, status: 1, stderr: "no such window" };
		if (argv[1] === "kill-window") return OK;
		return OK;
	});
	const launcher = new TmuxCliLauncher({ runner, piBin: "pi", socketPath: "/run/agent.sock" });
	assert.equal(launcher.windowAlive("pi-web:cli-3"), true);
	assert.equal(launcher.windowAlive("pi-web:gone"), false);
	assert.deepEqual(launcher.listWindows(), [{ id: "@3", name: "cli-3", active: true }]);
	// tags failing is never fatal (no throw)
	launcher.tagWindow("pi-web:cli-3", { launchToken: "tok", sessionId: "sess-1" });
	const tagCalls = runner.calls.filter((call) => call[1] === "set-option");
	assert.equal(tagCalls.length, 2);
	assert.deepEqual(tagCalls[0], ["tmux", "set-option", "-w", "-t", "pi-web:cli-3", WINDOW_LAUNCH_OPTION, "tok"]);
	assert.deepEqual(tagCalls[1], ["tmux", "set-option", "-w", "-t", "pi-web:cli-3", WINDOW_SESSION_OPTION, "sess-1"]);
	assert.equal(launcher.killWindow("pi-web:cli-3"), true);
});

// ---------------------------------------------------------------------------
// pollLaunch
// ---------------------------------------------------------------------------

test("pollLaunch: true when the window survives the whole window, false as soon as it is gone", async () => {
	const handle = { target: "pi-web:cli-1", label: "cli-1", windowId: "@1", mode: "new-window" as const };
	let alive = true;
	const okAlive = await pollLaunch(handle, {
		launcher: { windowAlive: () => alive },
		timeoutMs: 30,
		intervalMs: 5,
	});
	assert.equal(okAlive, true);

	let polls = 0;
	const died = await pollLaunch(handle, {
		launcher: {
			windowAlive: () => {
				polls += 1;
				return polls < 3;
			},
		},
		timeoutMs: 200,
		intervalMs: 5,
	});
	assert.equal(died, false);
	assert.equal(polls, 3, "stops polling as soon as the window is gone");
});
