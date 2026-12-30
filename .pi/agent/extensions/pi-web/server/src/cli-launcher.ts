/**
 * tmux CLI launcher: starts pi CLI/TUI sessions inside the shared tmux session
 * `pi-web` (WEB_PROTOCOL.md, "CLI Live only").
 *
 * - No tmux → no CLI session: every failure is reported with a structured code
 *   (`tmux_unavailable` when the tmux binary cannot be run, `launch_failed` when
 *   tmux refuses the command). There is no rpc/Windows fallback.
 * - Pure argv, never a shell: the tmux command line is an argument vector built
 *   from validated parts (`-e K=V` env pairs always come BEFORE the pi command
 *   argv, and window targets use the trailing-colon form `-t pi-web:`).
 * - Every side effect goes through an injectable `TmuxRunner`, so `node --test`
 *   can exercise the launcher without a real tmux server.
 */

import { spawnSync } from "node:child_process";
import { formatError, type LoggerLike } from "./log.ts";
import { SOCKET_PATH_ENV_VAR } from "./paths.ts";

/** Shared tmux session every pi-web CLI window lives in. */
export const TMUX_SESSION_NAME = "pi-web";
/** Env var carrying the launch token the extension echoes in `hello.launchToken`. */
export const LAUNCH_TOKEN_ENV_VAR = "PI_WEB_LAUNCH_TOKEN";
/** `PI_WEB_PI_BIN` override is resolved by `paths.resolvePiBin`; this is the fallback. */
export const DEFAULT_TMUX_BIN = "tmux";
/**
 * Window labels (`-n <label>`): short, shell-free, safe as a tmux target.
 * No `.` — tmux reads `pi-web:cli.a` as window `cli` + pane `a`, so a dot in a
 * label would make every `-t <session>:<label>` target address the wrong pane.
 */
export const WINDOW_LABEL_RE = /^[A-Za-z0-9_-]{1,40}$/;
/** tmux session names may not contain `:` or `.`; keep it stricter still. */
export const TMUX_SESSION_NAME_RE = /^[A-Za-z0-9_-]{1,60}$/;
/** tmux user options tagged on a launched window (best effort, never fatal). */
export const WINDOW_LAUNCH_OPTION = "@pi_web_launch";
export const WINDOW_SESSION_OPTION = "@pi_web_session";
/** `list-windows -F` format: tab-separated `window_id`, `window_name`, `window_active`. */
export const TMUX_WINDOW_FORMAT = "#{window_id}\t#{window_name}\t#{window_active}";
/** How long a freshly created window must survive before the launch counts as spawned. */
export const DEFAULT_WINDOW_ALIVE_TIMEOUT_MS = 1_000;
export const DEFAULT_WINDOW_ALIVE_POLL_MS = 100;
/** How long the registry waits for the launched pi's extension `hello`. */
export const DEFAULT_LAUNCH_TIMEOUT_MS = 15_000;
/** Timeout for one tmux command invocation. */
export const DEFAULT_TMUX_COMMAND_TIMEOUT_MS = 5_000;

export type CliLaunchErrorCode = "tmux_unavailable" | "launch_failed" | "invalid_request";

export class CliLaunchError extends Error {
	readonly code: CliLaunchErrorCode;
	constructor(code: CliLaunchErrorCode, message?: string) {
		super(message ?? code);
		this.name = "CliLaunchError";
		this.code = code;
	}
}

export interface TmuxWindow {
	id: string;
	name: string;
	active: boolean;
}

export interface TmuxRunResult {
	ok: boolean;
	status: number | null;
	stdout: string;
	stderr: string;
	/** Spawn-level error text (e.g. `spawnSync tmux ENOENT`). */
	error?: string;
}

/** Runs one tmux argv (`argv[0]` is the tmux binary). Never throws for a non-zero exit. */
export interface TmuxRunner {
	run(argv: string[], options?: { timeoutMs?: number }): TmuxRunResult;
}

export function createSpawnSyncRunner(): TmuxRunner {
	return {
		run(argv, options = {}) {
			const [bin, ...args] = argv;
			if (!bin) return { ok: false, status: null, stdout: "", stderr: "", error: "empty argv" };
			try {
				const result = spawnSync(bin, args, {
					encoding: "utf8",
					stdio: ["ignore", "pipe", "pipe"],
					timeout: options.timeoutMs ?? DEFAULT_TMUX_COMMAND_TIMEOUT_MS,
				});
				const error = result.error ? formatError(result.error) : undefined;
				return {
					ok: !result.error && result.status === 0,
					status: result.status ?? null,
					stdout: typeof result.stdout === "string" ? result.stdout : "",
					stderr: typeof result.stderr === "string" ? result.stderr : "",
					...(error ? { error } : {}),
				};
			} catch (error) {
				return { ok: false, status: null, stdout: "", stderr: "", error: formatError(error) };
			}
		},
	};
}

/** True when the tmux binary could not be executed at all (ENOENT etc.). */
export function isTmuxMissingResult(result: TmuxRunResult): boolean {
	const text = `${result.error ?? ""} ${result.stderr}`.toLowerCase();
	return text.includes("enoent") || text.includes("not found") || text.includes("no such file");
}

// ---------------------------------------------------------------------------
// Pure argv builders / validators
// ---------------------------------------------------------------------------

const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function assertNoControlChars(name: string, value: string): void {
	if (/[\0\r\n]/.test(value)) throw new CliLaunchError("invalid_request", `${name} must not contain NUL or newline characters`);
}

export function isValidWindowLabel(label: unknown): label is string {
	return typeof label === "string" && WINDOW_LABEL_RE.test(label);
}

export function isValidTmuxSessionName(session: unknown): session is string {
	return typeof session === "string" && TMUX_SESSION_NAME_RE.test(session);
}

/** `-e K=V` pairs for the validated env map (always placed before the command argv). */
export function envArgs(env: Record<string, string> | undefined): string[] {
	const out: string[] = [];
	if (!env) return out;
	for (const [key, value] of Object.entries(env)) {
		if (!ENV_KEY_RE.test(key)) throw new CliLaunchError("invalid_request", `invalid env var name: ${key}`);
		if (typeof value !== "string") throw new CliLaunchError("invalid_request", `env var ${key} must be a string`);
		assertNoControlChars(`env var ${key}`, value);
		out.push("-e", `${key}=${value}`);
	}
	return out;
}

export interface CliWindowArgvOptions {
	tmuxBin?: string;
	/** Shared tmux session name (default `pi-web`). */
	session?: string;
	/** Whether the shared tmux session already exists (`has-session -t <session>`). */
	sessionExists: boolean;
	label: string;
	cwd: string;
	piBin: string;
	env?: Record<string, string>;
	/** Resume this session file (`--session <file>`). */
	sessionFile?: string | null;
	/** Session display name (`--name <name>`). */
	name?: string | null;
}

/**
 * The tmux argv (`argv[0]` = tmux binary) that creates the CLI window:
 *
 * - no shared session yet → `new-session -d -s pi-web -n <label> -c <cwd> ... <pi>`
 * - shared session exists → `new-window -t pi-web: -n <label> -c <cwd> ... <pi>`
 *
 * `-e K=V` pairs come BEFORE the pi command argv (tmux treats the first
 * non-option argument as the command), and the window target is the
 * trailing-colon form `-t pi-web:` so tmux picks a free index.
 */
export function cliWindowArgv(options: CliWindowArgvOptions): string[] {
	const tmuxBin = (options.tmuxBin ?? DEFAULT_TMUX_BIN).trim() || DEFAULT_TMUX_BIN;
	const session = options.session ?? TMUX_SESSION_NAME;
	if (!isValidTmuxSessionName(session)) throw new CliLaunchError("invalid_request", `invalid tmux session name: ${session}`);
	if (!isValidWindowLabel(options.label)) throw new CliLaunchError("invalid_request", `invalid window label: ${options.label}`);
	const cwd = typeof options.cwd === "string" ? options.cwd.trim() : "";
	if (cwd.length === 0 || !cwd.startsWith("/")) throw new CliLaunchError("invalid_request", `cwd must be an absolute path: ${cwd}`);
	assertNoControlChars("cwd", cwd);
	const piBin = typeof options.piBin === "string" ? options.piBin.trim() : "";
	if (piBin.length === 0) throw new CliLaunchError("invalid_request", "pi binary must not be empty");
	assertNoControlChars("pi binary", piBin);

	const piArgv = [piBin];
	if (options.sessionFile) {
		assertNoControlChars("session file", options.sessionFile);
		piArgv.push("--session", options.sessionFile);
	}
	if (options.name) {
		assertNoControlChars("session name", options.name);
		piArgv.push("--name", options.name);
	}
	const common = ["-n", options.label, "-c", cwd, "-P", "-F", "#{window_id}", ...envArgs(options.env), ...piArgv];
	if (options.sessionExists) return [tmuxBin, "new-window", "-t", `${session}:`, ...common];
	return [tmuxBin, "new-session", "-d", "-s", session, ...common];
}

export function tmuxHasSessionArgv(session: string = TMUX_SESSION_NAME, tmuxBin: string = DEFAULT_TMUX_BIN): string[] {
	return [tmuxBin, "has-session", "-t", session];
}

export function tmuxListWindowsArgv(session: string = TMUX_SESSION_NAME, tmuxBin: string = DEFAULT_TMUX_BIN): string[] {
	return [tmuxBin, "list-windows", "-t", session, "-F", TMUX_WINDOW_FORMAT];
}

export function tmuxKillWindowArgv(target: string, tmuxBin: string = DEFAULT_TMUX_BIN): string[] {
	return [tmuxBin, "kill-window", "-t", target];
}

export function tmuxSetWindowOptionArgv(
	target: string,
	option: string,
	value: string,
	tmuxBin: string = DEFAULT_TMUX_BIN,
): string[] {
	return [tmuxBin, "set-option", "-w", "-t", target, option, value];
}

export function tmuxWindowAliveArgv(target: string, tmuxBin: string = DEFAULT_TMUX_BIN): string[] {
	return [tmuxBin, "display-message", "-p", "-t", target, "#{window_id}"];
}

/** `<session>:<label>` window target. */
export function windowTarget(label: string, session: string = TMUX_SESSION_NAME): string {
	return `${session}:${label}`;
}

/** Parses `list-windows -F "#{window_id}\t#{window_name}\t#{window_active}"` output. */
export function parseListWindows(stdout: string): TmuxWindow[] {
	const windows: TmuxWindow[] = [];
	for (const line of stdout.split("\n")) {
		if (line.trim().length === 0) continue;
		const [id, name, active] = line.split("\t");
		if (!id || !name) continue;
		windows.push({ id: id.trim(), name, active: active?.trim() === "1" });
	}
	return windows;
}

/** Env exported into a launched CLI so its extension reaches THIS daemon and echoes the launch token. */
export function cliLaunchEnv(options: { socketPath: string; launchToken: string }): Record<string, string> {
	return {
		[SOCKET_PATH_ENV_VAR]: options.socketPath,
		[LAUNCH_TOKEN_ENV_VAR]: options.launchToken,
	};
}

// ---------------------------------------------------------------------------
// Launcher
// ---------------------------------------------------------------------------

export interface CliLaunchRequest {
	/** Window label (`-n`), e.g. `cli-ab12cd34`. */
	label: string;
	cwd: string;
	env?: Record<string, string>;
	sessionFile?: string | null;
	name?: string | null;
}

export interface CliLaunchHandle {
	/** tmux window target `<session>:<label>`. */
	target: string;
	label: string;
	/** tmux window id (`@N`) reported by `-P -F #{window_id}`; null when unavailable. */
	windowId: string | null;
	/** `new-session` = this launch created the shared tmux session. */
	mode: "new-session" | "new-window";
}

/** What the registry needs from a launcher (injectable for tests). */
export interface CliLauncher {
	launch(request: CliLaunchRequest): CliLaunchHandle;
	windowAlive(target: string): boolean;
	killWindow(target: string): boolean;
	/** Best-effort `@pi_web_launch` / `@pi_web_session` window tags. */
	tagWindow(target: string, tags: { launchToken: string; sessionId?: string | null }): void;
	listWindows(): TmuxWindow[];
}

export interface TmuxCliLauncherOptions {
	runner?: TmuxRunner;
	tmuxBin?: string;
	/** pi binary to launch (see `paths.resolvePiBin`). */
	piBin: string;
	/** Daemon socket path exported as `PI_WEB_SOCKET` into every launched CLI. */
	socketPath: string;
	session?: string;
	log?: LoggerLike;
	commandTimeoutMs?: number;
}

export class TmuxCliLauncher implements CliLauncher {
	readonly session: string;
	private readonly runner: TmuxRunner;
	private readonly tmuxBin: string;
	private readonly piBin: string;
	private readonly socketPath: string;
	private readonly log?: LoggerLike;
	private readonly timeoutMs: number;

	constructor(options: TmuxCliLauncherOptions) {
		this.runner = options.runner ?? createSpawnSyncRunner();
		this.tmuxBin = (options.tmuxBin ?? DEFAULT_TMUX_BIN).trim() || DEFAULT_TMUX_BIN;
		this.piBin = options.piBin;
		this.socketPath = options.socketPath;
		const session = options.session ?? TMUX_SESSION_NAME;
		if (!isValidTmuxSessionName(session)) throw new CliLaunchError("invalid_request", `invalid tmux session name: ${session}`);
		this.session = session;
		this.log = options.log;
		this.timeoutMs = options.commandTimeoutMs ?? DEFAULT_TMUX_COMMAND_TIMEOUT_MS;
	}

	/** True when the shared tmux session exists (a missing tmux binary is `false`). */
	hasSession(): boolean {
		return this.runner.run(tmuxHasSessionArgv(this.session, this.tmuxBin), { timeoutMs: this.timeoutMs }).ok;
	}

	listWindows(): TmuxWindow[] {
		const res = this.runner.run(tmuxListWindowsArgv(this.session, this.tmuxBin), { timeoutMs: this.timeoutMs });
		if (!res.ok) return [];
		return parseListWindows(res.stdout);
	}

	windowAlive(target: string): boolean {
		const res = this.runner.run(tmuxWindowAliveArgv(target, this.tmuxBin), { timeoutMs: this.timeoutMs });
		return res.ok && res.stdout.trim().length > 0;
	}

	killWindow(target: string): boolean {
		const res = this.runner.run(tmuxKillWindowArgv(target, this.tmuxBin), { timeoutMs: this.timeoutMs });
		if (!res.ok) this.log?.debug?.("tmux kill-window failed", `${target}: ${res.stderr.trim() || res.error || res.status}`);
		return res.ok;
	}

	tagWindow(target: string, tags: { launchToken: string; sessionId?: string | null }): void {
		// Tags are best effort: the launch/hello token match is what actually
		// correlates a window with a session.
		const set = (option: string, value: string) => {
			try {
				const res = this.runner.run(tmuxSetWindowOptionArgv(target, option, value, this.tmuxBin), { timeoutMs: this.timeoutMs });
				if (!res.ok) this.log?.debug?.("tmux window tag failed", `${target} ${option}: ${res.stderr.trim() || res.status}`);
			} catch (error) {
				this.log?.debug?.("tmux window tag failed", formatError(error));
			}
		};
		set(WINDOW_LAUNCH_OPTION, tags.launchToken);
		if (tags.sessionId) set(WINDOW_SESSION_OPTION, tags.sessionId);
	}

	/** Runs the tmux command that creates the CLI window. Throws `CliLaunchError`. */
	launch(request: CliLaunchRequest): CliLaunchHandle {
		// `PI_WEB_SOCKET` always points at this daemon so the launched pi's extension
		// connects here; the caller's env carries `PI_WEB_LAUNCH_TOKEN` (and wins on
		// conflicts).
		const env: Record<string, string> = { [SOCKET_PATH_ENV_VAR]: this.socketPath, ...(request.env ?? {}) };
		// `hasSession()` runs a tmux command: a throwing runner must surface as a
		// structured `CliLaunchError`, never as a raw runner error.
		let sessionExists: boolean;
		try {
			sessionExists = this.hasSession();
		} catch (error) {
			throw new CliLaunchError("launch_failed", formatError(error));
		}
		const argv = cliWindowArgv({
			tmuxBin: this.tmuxBin,
			session: this.session,
			sessionExists,
			label: request.label,
			cwd: request.cwd,
			piBin: this.piBin,
			env,
			sessionFile: request.sessionFile ?? null,
			name: request.name ?? null,
		});
		return this.runLaunch(argv, request.label);
	}

	private runLaunch(argv: string[], label: string): CliLaunchHandle {
		let res: TmuxRunResult;
		try {
			res = this.runner.run(argv, { timeoutMs: this.timeoutMs });
		} catch (error) {
			throw new CliLaunchError("launch_failed", formatError(error));
		}
		if (!res.ok) {
			const text = (res.stderr || res.error || `tmux exited with ${res.status}`).trim();
			if (isTmuxMissingResult(res)) throw new CliLaunchError("tmux_unavailable", text);
			throw new CliLaunchError("launch_failed", text);
		}
		const windowId = res.stdout.trim().split("\n")[0]?.trim() || null;
		const mode = argv[1] === "new-session" ? "new-session" : "new-window";
		this.log?.info?.("cli window launched", `${this.session}:${label}${windowId ? ` (${windowId})` : ""}`);
		return { target: windowTarget(label, this.session), label, windowId, mode };
	}
}

export interface PollLaunchOptions {
	launcher: Pick<CliLauncher, "windowAlive">;
	/** Total time the window must stay alive (default `DEFAULT_WINDOW_ALIVE_TIMEOUT_MS`). */
	timeoutMs?: number;
	intervalMs?: number;
}

/**
 * Confirms a freshly launched window did not exit immediately: polls
 * `windowAlive(target)` for up to `timeoutMs` (default 1s); `false` as soon as the
 * window is gone (`window_died`), `true` when it survived the whole window.
 * Waiting for the extension `hello` happens afterwards in the registry.
 */
export async function pollLaunch(handle: CliLaunchHandle, options: PollLaunchOptions): Promise<boolean> {
	const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_WINDOW_ALIVE_TIMEOUT_MS);
	const intervalMs = Math.max(1, options.intervalMs ?? DEFAULT_WINDOW_ALIVE_POLL_MS);
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		if (!options.launcher.windowAlive(handle.target)) return false;
		const remaining = deadline - Date.now();
		if (remaining <= 0) return true;
		await new Promise<void>((resolve) => {
			const timer = setTimeout(resolve, Math.min(intervalMs, remaining));
			timer.unref?.();
		});
	}
}
