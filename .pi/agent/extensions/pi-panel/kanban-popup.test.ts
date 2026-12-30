/**
 * kanban-popup.test.ts — the tmux popup launcher: the pure argv builder and
 * `openKanbanPopup`'s tmux / fallback / retry paths.
 *
 * The argv shape was measured against tmux 3.8a `display-popup`:
 *   display-popup … -- <node> <cli> tui --store <dir> [--project <id>]
 * runs the program directly (no shell); a single shell-quoted string is the
 * `sh -c` form used as the fallback for a tmux that does not know `--`.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import { openKanbanPopup, popupArgs, popupCommand } from "./kanban-popup.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

const tempDirs: string[] = [];

after(() => {
	for (const dir of tempDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort
		}
	}
});

function makeDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

interface FakeCtx {
	cwd: string;
	hasUI: boolean;
	mode: string;
	isProjectTrusted(): boolean;
	ui: { notify(message: string, level?: string): void };
	sessionManager: { getSessionName(): string | undefined; getSessionId(): string | undefined };
}

function makeCtx(
	cwd: string,
	notifications: Array<{ message: string; level: string }>,
	opts: { hasUI?: boolean; mode?: string } = {},
): FakeCtx {
	return {
		cwd,
		hasUI: opts.hasUI ?? true,
		mode: opts.mode ?? "tui",
		isProjectTrusted: () => false,
		ui: {
			notify(message, level) {
				notifications.push({ message, level: level ?? "info" });
			},
		},
		sessionManager: { getSessionName: () => undefined, getSessionId: () => "session-1" },
	};
}

const BASE = {
	host: "/usr/bin/node",
	cliPath: join(EXT_DIR, "kanban-cli.ts"),
	storeDir: "/home/u/.pi/agent/kanban",
	cwd: "/home/u/src/project",
	pane: "%7",
};

// ---------------------------------------------------------------------------
// Pure argv builder
// ---------------------------------------------------------------------------

test("popupCommand builds <node> <cli> tui --store <dir> with an optional --project", () => {
	assert.deepEqual(popupCommand(BASE), [
		"/usr/bin/node",
		join(EXT_DIR, "kanban-cli.ts"),
		"tui",
		"--store",
		"/home/u/.pi/agent/kanban",
	]);
	assert.deepEqual(popupCommand({ ...BASE, project: "pi-panel" }), [
		"/usr/bin/node",
		join(EXT_DIR, "kanban-cli.ts"),
		"tui",
		"--store",
		"/home/u/.pi/agent/kanban",
		"--project",
		"pi-panel",
	]);
	// an empty / blank project is dropped instead of passed as `--project ""`
	assert.deepEqual(popupCommand({ ...BASE, project: "  " }), popupCommand(BASE));
});

test("popupArgs returns the measured display-popup argv with `--` and the program as split words", () => {
	const built = popupArgs({ ...BASE, project: "pi-panel" });
	assert.deepEqual(built.argv, [
		"display-popup",
		"-E",
		"-B",
		"-w",
		"90%",
		"-h",
		"90%",
		"-d",
		"/home/u/src/project",
		"-T",
		" kanban ",
		"-t",
		"%7",
		"--",
		"/usr/bin/node",
		join(EXT_DIR, "kanban-cli.ts"),
		"tui",
		"--store",
		"/home/u/.pi/agent/kanban",
		"--project",
		"pi-panel",
	]);
	assert.equal(built.argv[built.argv.indexOf("--") + 1], "/usr/bin/node");

	// no project: the argv stops after the store, the title keeps its spaces
	const bare = popupArgs(BASE);
	assert.equal(bare.argv.includes("--project"), false);
	assert.equal(bare.argv[bare.argv.indexOf("-T") + 1], " kanban ");
	assert.deepEqual(bare.argv.slice(bare.argv.indexOf("--")), [
		"--",
		"/usr/bin/node",
		join(EXT_DIR, "kanban-cli.ts"),
		"tui",
		"--store",
		"/home/u/.pi/agent/kanban",
	]);
});

test("the fallback form is one shell-quoted command string and quotes paths with spaces", () => {
	const built = popupArgs({
		...BASE,
		host: "/opt/my node/bin/node",
		storeDir: "/home/u/My Kanban/it's here",
		project: "pi-panel",
	});
	// safe tokens stay bare, anything with spaces/quotes is single-quoted
	assert.equal(built.command.includes("'/opt/my node/bin/node'"), true, built.command);
	assert.equal(built.command.includes(`'${join(EXT_DIR, "kanban-cli.ts")}'`), false, "a safe path is bare");
	assert.equal(built.command.includes("tui --store"), true, built.command);
	assert.equal(built.command.includes(`'/home/u/My Kanban/it'\\''s here'`), true, built.command);
	assert.equal(built.command.includes("--project pi-panel"), true, built.command);
	// the fallback argv keeps the options and hands that string as ONE argument
	assert.deepEqual(
		built.fallbackArgv.slice(0, -1),
		built.argv.slice(0, built.argv.indexOf("--")),
	);
	assert.equal(built.fallbackArgv[built.fallbackArgv.length - 1], built.command);
	assert.equal(built.fallbackArgv.includes("--"), false);
	assert.equal(built.fallbackArgv.length, built.argv.indexOf("--") + 1);
});

// ---------------------------------------------------------------------------
// openKanbanPopup
// ---------------------------------------------------------------------------

test("openKanbanPopup falls back to the board text without tmux or TMUX_PANE", () => {
	const dir = makeDir("pi-kanban-popup-");
	const notifications: Array<{ message: string; level: string }> = [];
	const ctx = makeCtx(dir, notifications);
	for (const env of [
		{},
		{ TMUX: "/tmp/tmux-1000/default,1,0" },
		{ TMUX_PANE: "%3" },
		{ TMUX: "/tmp/tmux-1000/default,1,0", TMUX_PANE: "" },
	]) {
		notifications.length = 0;
		let called = 0;
		const result = openKanbanPopup(ctx as never, {
			env,
			storeDir: join(dir, "kanban"),
			run: () => {
				called += 1;
				return { status: 0 };
			},
			fallbackText: () => "kanban project: 1 item (todo 1)",
		});
		assert.equal(called, 0, "tmux must not be called");
		assert.equal(result.opened, false);
		assert.equal(result.kind, "fallback");
		assert.match(result.message, /tmux popup unavailable/);
		assert.match(result.message, /web UI/);
		assert.match(result.message, /kanban project: 1 item/);
		assert.equal(notifications.length, 1);
		assert.equal(notifications[0].level, "info");
	}

	// without a UI there is nothing to notify — and it still must not throw
	const silent: Array<{ message: string; level: string }> = [];
	const headless = makeCtx(dir, silent, { hasUI: false, mode: "print" });
	const result = openKanbanPopup(headless as never, { env: {}, storeDir: join(dir, "kanban") });
	assert.equal(result.opened, false);
	assert.equal(silent.length, 0);
});

test("openKanbanPopup runs tmux with the argv form and reports the project", () => {
	const dir = makeDir("pi-kanban-popup-");
	const notifications: Array<{ message: string; level: string }> = [];
	const ctx = makeCtx(dir, notifications);
	const calls: string[][] = [];
	const result = openKanbanPopup(ctx as never, {
		env: { TMUX: "/tmp/tmux-1000/default,1,0", TMUX_PANE: "%7" },
		storeDir: join(dir, "kanban"),
		project: "pi-panel",
		host: "/usr/bin/node",
		cliPath: join(EXT_DIR, "kanban-cli.ts"),
		run: (args) => {
			calls.push(args);
			return { status: 0 };
		},
	});
	assert.equal(result.opened, true);
	assert.equal(result.kind, "popup");
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0], popupArgs({
		host: "/usr/bin/node",
		cliPath: join(EXT_DIR, "kanban-cli.ts"),
		storeDir: join(dir, "kanban"),
		project: "pi-panel",
		cwd: dir,
		pane: "%7",
	}).argv);
	assert.deepEqual(result.argv, calls[0]);
	assert.deepEqual(notifications, [{ message: "kanban: popup opened (pi-panel)", level: "info" }]);
});

test("openKanbanPopup retries with the single-string command when tmux rejects the argv form", () => {
	const dir = makeDir("pi-kanban-popup-");
	const notifications: Array<{ message: string; level: string }> = [];
	const ctx = makeCtx(dir, notifications);
	const calls: string[][] = [];
	const result = openKanbanPopup(ctx as never, {
		env: { TMUX: "/tmp/tmux-1000/default,1,0", TMUX_PANE: "%7" },
		storeDir: join(dir, "kanban"),
		host: "/usr/bin/node",
		cliPath: join(EXT_DIR, "kanban-cli.ts"),
		run: (args) => {
			calls.push(args);
			return calls.length === 1
				? { status: 1, stderr: "usage: display-popup ..." }
				: { status: 0 };
		},
	});
	assert.equal(result.opened, true);
	assert.equal(calls.length, 2);
	assert.equal(calls[0].includes("--"), true, "first attempt uses the argv form");
	assert.equal(calls[1].includes("--"), false, "retry uses one command string");
	const built = popupArgs({
		host: "/usr/bin/node",
		cliPath: join(EXT_DIR, "kanban-cli.ts"),
		storeDir: join(dir, "kanban"),
		cwd: dir,
		pane: "%7",
	});
	assert.deepEqual(calls[0], built.argv);
	assert.deepEqual(calls[1], built.fallbackArgv);
});

test("openKanbanPopup notifies the fallback when tmux fails both forms", () => {
	const dir = makeDir("pi-kanban-popup-");
	const notifications: Array<{ message: string; level: string }> = [];
	const ctx = makeCtx(dir, notifications);
	let attempts = 0;
	const result = openKanbanPopup(ctx as never, {
		env: { TMUX: "/tmp/tmux-1000/default,1,0", TMUX_PANE: "%7" },
		storeDir: join(dir, "kanban"),
		run: () => {
			attempts += 1;
			return { status: 1, stderr: "no current client" };
		},
	});
	assert.equal(attempts, 2);
	assert.equal(result.opened, false);
	assert.equal(result.kind, "fallback");
	assert.match(result.message, /tmux display-popup failed \(no current client\)/);
	assert.equal(notifications.length, 1);
	assert.equal(notifications[0].level, "warning");
});

test("openKanbanPopup spawns the real tmux binary with that argv", (t) => {
	const dir = makeDir("pi-kanban-popup-");
	const binDir = join(dir, "bin");
	mkdirSync(binDir, { recursive: true });
	const logPath = join(dir, "tmux.log");
	writeFileSync(logPath, "", "utf8");
	writeFileSync(
		join(binDir, "tmux"),
		[
			"#!/bin/sh",
			"{ printf 'CALL'; for arg in \"$@\"; do printf '\\t%s' \"$arg\"; done; printf '\\n'; } >> \"$FAKE_TMUX_LOG\"",
			"exit 0",
			"",
		].join("\n"),
		{ mode: 0o755 },
	);
	const savedPath = process.env.PATH;
	process.env.PATH = `${binDir}:${process.env.PATH ?? ""}`;
	process.env.FAKE_TMUX_LOG = logPath;
	t.after(() => {
		process.env.PATH = savedPath;
		delete process.env.FAKE_TMUX_LOG;
	});

	const notifications: Array<{ message: string; level: string }> = [];
	const ctx = makeCtx(dir, notifications);
	const result = openKanbanPopup(ctx as never, {
		env: { TMUX: "/tmp/tmux-1000/default,1,0", TMUX_PANE: "%9" },
		storeDir: join(dir, "kanban"),
		project: "pi-panel",
		host: "/usr/bin/node",
		cliPath: join(EXT_DIR, "kanban-cli.ts"),
	});
	assert.equal(result.opened, true, result.message);
	const logged = readFileSync(logPath, "utf8").trim().split("\n").map((line) => line.split("\t").slice(1));
	assert.equal(logged.length, 1);
	assert.deepEqual(logged[0], result.argv);
	assert.equal(logged[0][0], "display-popup");
	assert.equal(logged[0].includes("%9"), true);
});
