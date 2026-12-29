/**
 * pi-bot/tmux.ts — tmux for bots: ONE shared session `pi-bot`, one window per bot.
 *
 *   tmux session:       pi-bot        (shared by all bots, created on demand)
 *   tmux window:        <bot name>    (one per bot, e.g. `admin`)
 *   tmux target:        pi-bot:<bot>  (session:window — the value recorded
 *                                      in the claim's tmux field)
 *   window command:     PI_TELECOM_CALLSIGN=<bot> <piBin> --name pi-bot:<bot>
 *                                      (cwd = the bot dir; the pi session name
 *                                      is `pi-bot:<bot>` and telecom gets the
 *                                      bare `<bot>` as a fixed callsign)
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

/** True when a bot is running: session `pi-bot` exists AND has a window named `<bot>`. */
export function hasWindow(botName: string): boolean {
	if (!NAME_RE.test(botName)) return false;
	return hasTmuxSession() && listWindows().includes(botName);
}

export interface LaunchResult {
	ok: boolean;
	/** tmux target of the bot's window: `pi-bot:<bot>` (also recorded in claims) */
	tmuxSession: string;
	/** true when a new window was spawned (vs already running / failed) */
	created: boolean;
	error?: string;
}

/**
 * tmux argv that creates the bot's window (or the whole shared session with the
 * window as its first one), running `PI_TELECOM_CALLSIGN=<bot> <piBin> --name
 * pi-bot:<bot>` with cwd = the bot dir. Pure — exported for tests.
 *
 * The pi session name is `pi-bot:<bot>` (the same string as the bot's tmux
 * target); the telecom callsign stays the bare `<bot>` so peers see the bot by
 * its own name on the board.
 *
 * tmux joins the command argv with spaces and hands the string to the window's
 * shell, so the callsign rides as an env-assignment prefix (tmux sees
 * `PI_TELECOM_CALLSIGN=admin pi ...`). It is pattern-checked by telecomCallsign
 * (lowercase letters, digits, `-`, `_` — no shell metacharacters), so the join
 * stays safe; when the name can not be a callsign the env is skipped (telecom
 * then picks a free NATO word).
 */
export function launchArgs(botName: string, dir: string, piBin: string, sessionUp: boolean): string[] {
	const callsign = telecomCallsign(botName);
	const cmd = [
		...(callsign ? [`PI_TELECOM_CALLSIGN=${callsign}`] : []),
		piBin,
		"--name",
		tmuxTarget(botName),
	];
	return sessionUp
		? // session up: add one window for this bot
			["new-window", "-t", TMUX_SESSION, "-n", botName, "-c", dir, ...cmd]
		: // no shared session yet: create it with this bot as its first window
			["new-session", "-d", "-s", TMUX_SESSION, "-n", botName, "-c", dir, ...cmd];
}

/**
 * Start (or report) the bot's window in the shared tmux session `pi-bot`,
 * running `PI_TELECOM_CALLSIGN=<bot> <piBin> --name pi-bot:<bot>` with cwd = the
 * bot dir. Creates the session on demand (the bot's window is its first window);
 * `botDir` defaults to ~/.pi/bots/<name>.
 */
export function launchBot(botName: string, botDir?: string, piBin: string = PI_BIN): LaunchResult {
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
	return r.ok ? { ok: true, tmuxSession: target, created: true } : { ok: false, tmuxSession: target, created: false, error: r.error };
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
