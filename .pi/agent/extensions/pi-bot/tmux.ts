/**
 * pi-bot/tmux.ts — tmux for bots: ONE shared session `pi-bot`, one window per bot.
 *
 *   tmux session:       pi-bot        (shared by all bots, created on demand)
 *   tmux window:        <bot name>    (one per bot, e.g. `admin`)
 *   tmux target:        pi-bot:<bot>  (session:window — the value recorded
 *                                      in the claim's tmux field)
 *   window command:     <piBin> --name pi-bot:<bot>, env -e
 *                       PI_TELECOM_CALLSIGN=<bot>
 *                                      (cwd = the bot dir; the pi session name
 *                                      is `pi-bot:<bot>` and telecom gets the
 *                                      bare `<bot>` as a fixed callsign)
 *
 * tmux does NOT run the command argv through a shell: it execs argv directly, so
 * the callsign can not ride as a `VAR=value` argv prefix (that would look for a
 * program literally named `PI_TELECOM_CALLSIGN=admin` and the pane would die at
 * once). It goes through tmux's own `-e NAME=value` option, which must appear
 * before the command argv.
 *
 * The launched window's cwd is ~/.pi/bots/<name>, so pi-bot's session_start
 * auto-adopt claims the bot itself — no coordination needed here.
 *
 * Only argv-array spawns (no shell string): the bot name and pi binary path
 * never pass through a shell. Uses the managed pi launcher ~/.pi/agent/bin/pi
 * (NOT ~/.pi/scheduler/env, whose PI_CLI pins an old pi 1.10.0).
 *
 * Pure node builtins — no pi imports — so tests can load this file directly.
 */

import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { NAME_RE, telecomCallsign } from "./bots.ts";

/** The managed pi launcher. */
export const PI_BIN = join(homedir(), ".pi", "agent", "bin", "pi");

/** The ONE shared tmux session all bots live in (one window per bot). */
export const TMUX_SESSION = "pi-bot";

/**
 * tmux target of a bot's window (`pi-bot:<bot>` — valid `session:window`
 * syntax). The consistent value recorded in claims (state.json `tmuxSession`).
 */
export function tmuxTarget(botName: string): string {
	return `${TMUX_SESSION}:${botName}`;
}

function runTmux(args: string[], timeoutMs: number): { ok: boolean; stdout?: string; error?: string } {
	const r = spawnSync("tmux", args, { encoding: "utf8", timeout: timeoutMs });
	if (r.error) return { ok: false, error: String((r.error as Error).message ?? r.error) };
	if (r.status !== 0) {
		return { ok: false, error: (r.stderr || r.stdout || `tmux exited with status ${r.status}`).trim() };
	}
	return { ok: true, stdout: r.stdout ?? "" };
}

/** True when the shared tmux session `pi-bot` exists. */
export function hasTmuxSession(): boolean {
	return runTmux(["has-session", "-t", TMUX_SESSION], 5_000).ok;
}

/** Names of the windows in the shared session (empty when tmux/session is unavailable). */
export function listWindows(): string[] {
	const r = runTmux(["list-windows", "-t", TMUX_SESSION, "-F", "#{window_name}"], 5_000);
	if (!r.ok) return [];
	return (r.stdout ?? "")
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line !== "");
}

/** One pane row of `tmux list-panes -s -F '#{window_name}\t#{pane_dead}'`. */
export interface PaneRow {
	window: string;
	/** true when the pane's command exited and only its corpse is shown (remain-on-exit) */
	dead: boolean;
}

/**
 * Parse the `#{window_name}\t#{pane_dead}` rows of a `tmux list-panes -s` dump.
 * Blank lines and rows without a tab are skipped. Pure — exported for tests.
 */
export function parsePanes(output: string): PaneRow[] {
	return output
		.split("\n")
		.map((line) => line.split("\t"))
		.filter((cols) => cols.length >= 2)
		.map(([window, dead]) => ({ window: window.trim(), dead: dead.trim() !== "0" }));
}

/**
 * True when a `list-panes -s` dump holds at least one LIVE pane in a window
 * named `<bot>`. Any window of the session counts, not just the active one:
 * `list-panes -t <session>` without `-s` lists the panes of the session's
 * CURRENT window only, which made every other bot look dead. Pure — exported
 * for tests.
 */
export function runningInPanes(output: string, botName: string): boolean {
	return parsePanes(output).some((pane) => pane.window === botName && !pane.dead);
}

/**
 * tmux argv that dumps every pane of the shared session, one
 * `<window name>\t<pane dead>` row each. Pure — exported for tests.
 *
 * `-s` is mandatory: `list-panes -t <session>` without it lists the panes of the
 * session's CURRENT window only, so a bot in any other window looks dead (and
 * `launchBot` would spawn a second window for it). Window names are matched in
 * `runningInPanes`, never with a `-t pi-bot:<bot>` target, which would read a
 * bot named `2` as a window index.
 */
export function listPanesArgs(): string[] {
	return ["list-panes", "-s", "-t", TMUX_SESSION, "-F", "#{window_name}\t#{pane_dead}"];
}

/** Raw pane dump of the whole shared session ("" when tmux/session is unavailable). */
function sessionPanes(): string {
	const r = runTmux(listPanesArgs(), 5_000);
	return r.ok ? (r.stdout ?? "") : "";
}

/**
 * True when a bot is running: the shared session `pi-bot` exists AND its window
 * `<bot>` still has at least one LIVE pane. A dead pane is not a running bot:
 * with `remain-on-exit` the pane (and its window) stays after the command
 * exited, and the window can also carry a second, still alive pane (the
 * pi-panel sidebar) — so the window counts as running when ANY pane is alive.
 */
export function hasWindow(botName: string): boolean {
	if (!NAME_RE.test(botName)) return false;
	return runningInPanes(sessionPanes(), botName);
}

/** How long `launchBot` watches a freshly created window before trusting it. */
export const LIVENESS_TIMEOUT_MS = 1_000;
/** How often it re-checks the window during that time. */
export const LIVENESS_INTERVAL_MS = 200;

/** Synchronous sleep (the tmux helpers are all sync). */
function sleepSync(ms: number): void {
	if (ms <= 0) return;
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Watch a freshly launched window for `timeoutMs`, re-checking `probe` every
 * `intervalMs`: false as soon as the window is gone (it died right after tmux
 * created it — e.g. the command could not be exec'd), true only when it is
 * still there at the end of the observation window. Pure apart from the clock,
 * so a test can hand it any probe/interval.
 */
export function pollWindowLiveness(
	probe: () => boolean,
	timeoutMs: number = LIVENESS_TIMEOUT_MS,
	intervalMs: number = LIVENESS_INTERVAL_MS,
): boolean {
	const deadline = Date.now() + Math.max(0, timeoutMs);
	for (;;) {
		sleepSync(Math.min(intervalMs, Math.max(0, deadline - Date.now())));
		if (!probe()) return false;
		if (Date.now() >= deadline) return true;
	}
}

export interface LaunchResult {
	ok: boolean;
	/** tmux target of the bot's window: `pi-bot:<bot>` (also recorded in claims) */
	tmuxSession: string;
	/**
	 * true when a new window was spawned AND is still running. False when the bot
	 * was already running, when anything failed, and when tmux did create a window
	 * that then exited at once (that window is gone again).
	 */
	created: boolean;
	error?: string;
}

/**
 * tmux argv that creates the bot's window (or the whole shared session with the
 * window as its first one), running `<piBin> --name pi-bot:<bot>` with cwd = the
 * bot dir and `PI_TELECOM_CALLSIGN=<bot>` in its env (`-e`). Pure — exported for
 * tests.
 *
 * The pi session name is `pi-bot:<bot>` (the same string as the bot's tmux
 * target); the telecom callsign stays the bare `<bot>` so peers see the bot by
 * its own name on the board.
 *
 * tmux execs the command argv directly (no shell in between), so an env var can
 * NOT be an argv prefix: `PI_TELECOM_CALLSIGN=admin` as an argv element makes tmux
 * look for a program of that name, which fails and the pane dies at once. The
 * env goes through tmux's `-e NAME=value` option instead, and `-e` must come
 * before the command argv. The callsign is pattern-checked by telecomCallsign
 * (lowercase letters, digits, `-`, `_`); when the name can not be a callsign the
 * env is skipped (telecom then picks a free NATO word).
 */
export function launchArgs(botName: string, dir: string, piBin: string, sessionUp: boolean): string[] {
	const callsign = telecomCallsign(botName);
	const envArgs = callsign ? ["-e", `PI_TELECOM_CALLSIGN=${callsign}`] : [];
	const cmd = [piBin, "--name", tmuxTarget(botName)];
	return sessionUp
		? // session up: add one window for this bot. `-t pi-bot:` (trailing colon = the
			// session's next free index): a plain `-t pi-bot` would be read as a window
			// target when a bot is called `pi-bot` ("index 0 in use").
			["new-window", "-t", `${TMUX_SESSION}:`, "-n", botName, "-c", dir, ...envArgs, ...cmd]
		: // no shared session yet: create it with this bot as its first window
			["new-session", "-d", "-s", TMUX_SESSION, "-n", botName, "-c", dir, ...envArgs, ...cmd];
}

/** Options for `launchBot` (all optional — tests shrink the liveness watch). */
export interface LaunchOptions {
	/** ms to keep watching that the new window stayed alive (default LIVENESS_TIMEOUT_MS) */
	livenessTimeoutMs?: number;
	/** ms between liveness checks (default LIVENESS_INTERVAL_MS) */
	livenessIntervalMs?: number;
	/** window probe (defaults to `hasWindow`) — injectable for tests */
	probe?: (botName: string) => boolean;
}

/**
 * Start (or report) the bot's window in the shared tmux session `pi-bot`,
 * running `<piBin> --name pi-bot:<bot>` with `PI_TELECOM_CALLSIGN=<bot>` in the
 * env (tmux `-e`) and cwd = the bot dir. Creates the session on demand (the
 * bot's window is its first window); `botDir` defaults to ~/.pi/bots/<name>.
 *
 * tmux's exit status only says the window was created, so the window is then
 * watched for a moment: a command that could not run makes the pane exit at
 * once, the window disappears with it (remain-on-exit is off), and tmux still
 * exits 0 — that is reported as a failure here instead of a `launched`.
 */
export function launchBot(botName: string, botDir?: string, piBin: string = PI_BIN, opts: LaunchOptions = {}): LaunchResult {
	const target = tmuxTarget(botName);
	if (!NAME_RE.test(botName)) {
		return { ok: false, tmuxSession: target, created: false, error: `invalid bot name "${botName}"` };
	}
	const dir = botDir ?? join(homedir(), ".pi", "bots", botName);
	// tmux does NOT validate the -c directory (the window would start elsewhere), so check it here.
	if (!existsSync(dir)) {
		return { ok: false, tmuxSession: target, created: false, error: `bot dir does not exist: ${dir}` };
	}
	if (hasWindow(botName)) {
		return { ok: true, tmuxSession: target, created: false };
	}
	if (!telecomCallsign(botName)) {
		// PI_TELECOM_CALLSIGN must be a valid telecom callsign: skip it rather than pass
		// something telecom would ignore, and leave a trace of why the bot shows a NATO word.
		console.warn(`pi-bot: "${botName}" can not be a telecom callsign — not setting PI_TELECOM_CALLSIGN`);
	}
	const r = runTmux(launchArgs(botName, dir, piBin, hasTmuxSession()), 10_000);
	if (!r.ok) return { ok: false, tmuxSession: target, created: false, error: r.error };
	// tmux returned 0: make sure the window is really still there (the pane exits at
	// once when the command can not be exec'd, and the window goes with it).
	const probe = opts.probe ?? hasWindow;
	const alive = pollWindowLiveness(() => probe(botName), opts.livenessTimeoutMs, opts.livenessIntervalMs);
	if (!alive) {
		// `created: false`: the window tmux just made is gone again, so nothing was
		// left running (index.ts only reads `created` on the ok path).
		return {
			ok: false,
			tmuxSession: target,
			created: false,
			error:
				`tmux created window ${target} but it exited immediately ` +
				`(the command \`${piBin} --name ${target}\` did not stay running — check that the pi launcher exists ` +
				`and that tmux accepted its -e/-c options)`,
		};
	}
	return { ok: true, tmuxSession: target, created: true };
}

/**
 * Kill a bot's window (`tmux kill-window -t pi-bot:<bot>`); when it was the
 * session's only window, tmux ends the `pi-bot` session with it. Returns
 * false for invalid names or when the window/session does not exist.
 */
export function stopBot(botName: string): boolean {
	if (!NAME_RE.test(botName)) return false;
	return runTmux(["kill-window", "-t", tmuxTarget(botName)], 5_000).ok;
}
