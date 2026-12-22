import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { TestContext } from "node:test";
import {
	SIDEBAR_GUARD_OPTION,
	SIDEBAR_GUARD_VERSION,
	SIDEBAR_LAYOUT_HOOK,
	SIDEBAR_RESIZE_HOOK,
	sidebarGuardCommands,
	sidebarGuardOptionArgs,
	sidebarGuardValue,
	sidebarLayoutHookArgs,
	sidebarResizeHookArgs,
	sidebarSyncOffArgs,
} from "./sidebar-resize.ts";

test("guard value is version:width with the width clamped to a positive integer", () => {
	assert.equal(SIDEBAR_GUARD_VERSION, 3);
	assert.equal(sidebarGuardValue(34), `3:34`);
	assert.equal(sidebarGuardValue(34.9), "3:34");
	assert.equal(sidebarGuardValue(0), "3:1");
	assert.equal(sidebarGuardValue(-5), "3:1");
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
		"if-shell -F \"#{==:#{window_zoomed_flag},0}\" \"resize-pane -t %9 -x 34 ; if-shell -F -t %9 '#{||:#{!=:#{pane_height},#{window_height}},#{!=:#{pane_left},0}}' 'break-pane -d -s %9 -n pi-sidebar ; join-pane -hbfd -l 34 -s %9 -t @3'\"",
	]);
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
		"3:34",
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
	for (const args of sidebarGuardCommands(window, sidebar, 20)) {
		assert.equal(tmux(args).status, 0, `tmux ${args.join(" ")}`);
	}
	return { tmux, window, sidebar };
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
