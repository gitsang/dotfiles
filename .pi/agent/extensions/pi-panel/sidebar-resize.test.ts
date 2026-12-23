import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import { ensureAllTick } from "./sidebar-cli.ts";
import {
	SIDEBAR_GUARD_OPTION,
	SIDEBAR_GUARD_VERSION,
	SIDEBAR_LAYOUT_HOOK,
	SIDEBAR_MOVING_OPTION,
	SIDEBAR_REBUILD_OPTION,
	SIDEBAR_RESIZE_HOOK,
	sidebarGuardCommands,
	sidebarGuardOptionArgs,
	sidebarGuardValue,
	sidebarLayoutHookArgs,
	sidebarResizeHookArgs,
	sidebarSyncOffArgs,
} from "./sidebar-resize.ts";

test("guard value is version:width with the width clamped to a positive integer", () => {
	assert.equal(SIDEBAR_GUARD_VERSION, 5);
	assert.equal(sidebarGuardValue(34), `5:34`);
	assert.equal(sidebarGuardValue(34.9), "5:34");
	assert.equal(sidebarGuardValue(0), "5:1");
	assert.equal(sidebarGuardValue(-5), "5:1");
});

test("resize hook keeps the sidebar width and skips while a pane is zoomed", () => {
	assert.deepEqual(sidebarResizeHookArgs("@3", "%9", 34), [
		"set-hook",
		"-w",
		"-t",
		"@3",
		SIDEBAR_RESIZE_HOOK,
		'if-shell -F "#{==:#{window_zoomed_flag},0}" "resize-pane -t %9 -x 34"',
	]);
});

test("layout hook resizes, then re-opens a stacked sidebar as the full-height left column", () => {
	assert.deepEqual(sidebarLayoutHookArgs("@3", "%9", 34), [
		"set-hook",
		"-w",
		"-t",
		"@3",
		SIDEBAR_LAYOUT_HOOK,
		"if-shell -F \"#{==:#{window_zoomed_flag},0}\" \"resize-pane -t %9 -x 34 ; if-shell -F -t %9 '#{&&:#{==:#{window_id},@3},#{&&:#{==:#{pane_height},#{window_height}},#{==:#{pane_left},0}}}' 'set-option -wu -t @3 @pi_sidebar_rebuild' ; if-shell -F -t %9 '#{&&:#{==:#{window_id},@3},#{&&:#{||:#{!=:#{pane_height},#{window_height}},#{!=:#{pane_left},0}},#{!=:#{@pi_sidebar_rebuild},1}}}' 'set-option -w -t @3 @pi_sidebar_rebuild 1 ; set-option -w -t @3 @pi_sidebar_moving 1 ; break-pane -d -s %9 -n pi-sidebar ; join-pane -hbfd -l 34 -s %9 -t @3 ; set-option -wu -t @3 @pi_sidebar_moving'\" ; if-shell -F '#{&&:#{==:#{window_panes},1},#{&&:#{==:#{@pi_sidebar},1},#{!=:#{@pi_sidebar_moving},1}}}' 'kill-pane -t %9'",
	]);
	assert.equal(SIDEBAR_MOVING_OPTION, "@pi_sidebar_moving");
	assert.equal(SIDEBAR_REBUILD_OPTION, "@pi_sidebar_rebuild");
});

test("sync opt-out, guard marker and the combined guard command list", () => {
	assert.deepEqual(sidebarSyncOffArgs("%9"), [
		"set-option",
		"-p",
		"-t",
		"%9",
		"synchronize-panes",
		"off",
	]);
	assert.deepEqual(sidebarGuardOptionArgs("%9", 34), [
		"set-option",
		"-p",
		"-t",
		"%9",
		SIDEBAR_GUARD_OPTION,
		"5:34",
	]);
	assert.deepEqual(sidebarGuardCommands("@3", "%9", 34), [
		sidebarSyncOffArgs("%9"),
		sidebarResizeHookArgs("@3", "%9", 34),
		sidebarLayoutHookArgs("@3", "%9", 34),
		sidebarGuardOptionArgs("%9", 34),
	]);
});

const e2eEnabled = process.env.PI_STATUS_E2E_TMUX === "1";

function tmuxBinaryAvailable(): boolean {
	return spawnSync("tmux", ["-V"], { encoding: "utf8" }).status === 0;
}

interface TmuxResult {
	status: number | null;
	stdout: string;
	stderr: string;
}

interface TempTmux {
	tmux: (args: string[]) => TmuxResult;
	window: string;
	sidebar: string;
}

// A private tmux server whose socket lives inside a temp dir (never the live one).
function startTempTmux(t: TestContext): TempTmux {
	const dir = mkdtempSync(join(tmpdir(), "pi-sidebar-resize-"));
	const env: NodeJS.ProcessEnv = { ...process.env, TMUX_TMPDIR: dir };
	delete env.TMUX;
	delete env.TMUX_PANE;
	const tmux = (args: string[]): TmuxResult => {
		const result = spawnSync("tmux", ["-f", "/dev/null", ...args], {
			encoding: "utf8",
			env,
			timeout: 5000,
		});
		return {
			status: result.status,
			stdout: result.stdout ?? "",
			stderr: result.stderr ?? "",
		};
	};
	t.after(() => {
		tmux(["kill-server"]);
		rmSync(dir, { recursive: true, force: true });
	});
	assert.equal(tmux(["new-session", "-d", "-s", "s", "-x", "100", "-y", "20", "sleep 60"]).status, 0);
	const window = tmux(["display-message", "-p", "-t", "s", "#{window_id}"]).stdout.trim();
	const sidebar = tmux([
		"split-window",
		"-hbf",
		"-t",
		window,
		"-l",
		"20",
		"-d",
		"-P",
		"-F",
		"#{pane_id}",
		"sleep 60",
	]).stdout.trim();
	assert.notEqual(window, "");
	assert.notEqual(sidebar, "");
	// A second main pane so tiled/even-vertical actually stack panes.
	assert.equal(tmux(["split-window", "-t", window, "sleep 60"]).status, 0);
	assert.equal(tmux(["select-pane", "-t", window]).status, 0);
	assert.equal(tmux(["set-option", "-p", "-t", sidebar, "@pi_sidebar", "1"]).status, 0);
	for (const args of sidebarGuardCommands(window, sidebar, 20)) {
		assert.equal(tmux(args).status, 0, `tmux ${args.join(" ")}`);
	}
	return { tmux, window, sidebar };
}

// ensureAllTick runner bound to the private temp tmux server (throws on failure
// like pane.ts defaultRun; ensureAllTick swallows and treats it as empty output).
function tempRunner(tmux: (args: string[]) => TmuxResult): (args: string[]) => string {
	return (args) => {
		const result = tmux(args);
		if (result.status !== 0) throw new Error(`tmux ${args[0] ?? ""} failed`);
		return result.stdout.trim();
	};
}

function sidebarPanes(tmux: (args: string[]) => TmuxResult, window: string): string[] {
	return tmux([
		"list-panes",
		"-t",
		window,
		"-F",
		"#{pane_id}\t#{@pi_sidebar}",
	])
		.stdout.split(/\r?\n/)
		.map((line) => line.split("\t"))
		.filter((fields) => fields[0] !== "" && fields[1] === "1")
		.map((fields) => fields[0] ?? "");
}

function paneGeometry(tmux: (args: string[]) => TmuxResult, pane: string): string {
	return tmux([
		"display-message",
		"-p",
		"-t",
		pane,
		"#{pane_left}:#{pane_top}:#{pane_width}:#{pane_height}:#{window_height}",
	]).stdout.trim();
}

async function waitForGeometry(
	tmux: (args: string[]) => TmuxResult,
	pane: string,
	expected: (geometry: string) => boolean,
	timeoutMs = 3000,
): Promise<string> {
	const deadline = Date.now() + timeoutMs;
	let last = "";
	while (Date.now() < deadline) {
		last = paneGeometry(tmux, pane);
		if (expected(last)) return last;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return last;
}

test(
	"real tmux: guard hooks keep the sidebar a full-height left column across tiled / even-vertical / zoom and out of synchronize-panes",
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
		// Full-height left column: left=0, top=0, width=20, height=window_height.
		const isSidebarColumn = (geometry: string): boolean => {
			const [left, top, width, height, windowHeight] = geometry.split(":").map(Number);
			return left === 0 && top === 0 && width === 20 && height === windowHeight;
		};

		for (const layout of ["tiled", "even-vertical", "main-horizontal", "even-horizontal"]) {
			assert.equal(server.tmux(["select-layout", "-t", server.window, layout]).status, 0);
			const geometry = await waitForGeometry(
				server.tmux,
				server.sidebar,
				isSidebarColumn,
			);
			assert.equal(
				isSidebarColumn(geometry),
				true,
				`${layout} left the sidebar at ${geometry}`,
			);
		}

		// The rebuild must not steal focus from the main pane.
		const active = server.tmux([
			"list-panes",
			"-t",
			server.window,
			"-F",
			"#{pane_id}\t#{pane_active}",
		]).stdout;
		const activeSidebar = active
			.split(/\r?\n/)
			.some((line) => line.startsWith(`${server.sidebar}\t`) && line.endsWith("\t1"));
		assert.equal(activeSidebar, false, `sidebar became active:\n${active}`);

		// Zooming a main pane is preserved (hooks skip while the window is zoomed).
		assert.equal(server.tmux(["resize-pane", "-Z", "-t", server.window]).status, 0);
		await new Promise((resolve) => setTimeout(resolve, 200));
		assert.equal(
			server.tmux(["display-message", "-p", "-t", server.window, "#{window_zoomed_flag}"])
				.stdout.trim(),
			"1",
		);
		assert.equal(server.tmux(["resize-pane", "-Z", "-t", server.window]).status, 0);
		const unzoomed = await waitForGeometry(
			server.tmux,
			server.sidebar,
			isSidebarColumn,
		);
		assert.equal(isSidebarColumn(unzoomed), true, `unzoom left the sidebar at ${unzoomed}`);

		// synchronize-panes on must not reach the sidebar pane.
		assert.equal(server.tmux(["set-option", "-w", "-t", server.window, "synchronize-panes", "on"]).status, 0);
		const sync = server.tmux([
			"list-panes",
			"-t",
			server.window,
			"-F",
			"#{pane_id}\t#{synchronize-panes}",
		]).stdout;
		assert.ok(
			sync.split(/\r?\n/).some((line) => line === `${server.sidebar}\t0`),
			`sidebar pane is synchronized:\n${sync}`,
		);
	},
);

async function waitFor(
	predicate: () => boolean,
	timeoutMs = 3000,
): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return true;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return predicate();
}

test(
	"real tmux: the sidebar exits when it is the last pane left in its window",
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
		const panes = (): string[] =>
			server.tmux(["list-panes", "-t", server.window, "-F", "#{pane_id}"])
				.stdout.split(/\r?\n/)
				.map((line) => line.trim())
				.filter((line) => line.length > 0);
		const mains = panes().filter((pane) => pane !== server.sidebar);
		assert.equal(mains.length, 2, `unexpected panes: ${panes().join(",")}`);

		// Closing one of two main panes leaves two panes: the sidebar stays.
		assert.equal(server.tmux(["kill-pane", "-t", mains[0] ?? ""]).status, 0);
		await new Promise((resolve) => setTimeout(resolve, 300));
		assert.deepEqual(panes().sort(), [server.sidebar, mains[1] ?? ""].sort());

		// Closing the last main pane leaves the sidebar alone: it exits and the
		// window closes (the private server goes away with its last window).
		assert.equal(server.tmux(["kill-pane", "-t", mains[1] ?? ""]).status, 0);
		const exited = await waitFor(() => panes().length === 0);
		assert.equal(exited, true, `sidebar pane survived as the last pane: ${panes().join(",")}`);
	},
);

test(
	"real tmux: ensure-all never adds a second sidebar during the layout hook's break-pane gap and cleans up duplicates",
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
		const run = tempRunner(server.tmux);
		const tick = () =>
			ensureAllTick(
				{
					env: {},
					store: "/tmp/pi-sidebar-resize-e2e-store",
					width: 20,
					allSessions: true,
					exitWhenEmptySeconds: 0,
				},
				run,
				"/tmp",
			);
		const moveMarker = (): string =>
			server.tmux([
				"display-message",
				"-p",
				"-t",
				server.window,
				`#{${SIDEBAR_MOVING_OPTION}}`,
			]).stdout.trim();

		// Deterministic race: the layout hook has set the moving marker and broken
		// the sidebar out to its temp window; ensure-all ticks inside that gap.
		assert.equal(
			server.tmux(["set-option", "-w", "-t", server.window, SIDEBAR_MOVING_OPTION, "1"]).status,
			0,
		);
		assert.equal(
			server.tmux(["break-pane", "-d", "-s", server.sidebar, "-n", "pi-sidebar"]).status,
			0,
		);
		const during = tick();
		assert.deepEqual(during.created, []);
		assert.equal(sidebarPanes(server.tmux, server.window).length, 0);
		assert.equal(moveMarker(), "");
		assert.equal(
			server.tmux(["join-pane", "-hbfd", "-l", "20", "-s", server.sidebar, "-t", server.window]).status,
			0,
		);
		assert.deepEqual(sidebarPanes(server.tmux, server.window), [server.sidebar]);

		// Duplicate cleanup: a second marked pane in the window is killed, the
		// canonical full-height left column is kept and stays hooked.
		const duplicate = server.tmux([
			"split-window",
			"-h",
			"-t",
			server.window,
			"-d",
			"-P",
			"-F",
			"#{pane_id}",
			"sleep 60",
		]).stdout.trim();
		assert.notEqual(duplicate, "");
		assert.equal(
			server.tmux(["set-option", "-p", "-t", duplicate, "@pi_sidebar", "1"]).status,
			0,
		);
		assert.equal(sidebarPanes(server.tmux, server.window).length, 2);
		const cleaned = tick();
		assert.deepEqual(cleaned.created, []);
		assert.deepEqual(sidebarPanes(server.tmux, server.window), [server.sidebar]);
		const hook = server.tmux([
			"show-hooks",
			"-w",
			"-t",
			server.window,
		]).stdout;
		assert.ok(
			hook.includes(`-t ${server.sidebar} -x 20`),
			`window hook does not point at the kept sidebar:\n${hook}`,
		);
	},
);
