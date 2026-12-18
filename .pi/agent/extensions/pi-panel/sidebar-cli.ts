import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderSidebarLines } from "./sidebar.ts";
import type { SidebarHit } from "./sidebar.ts";
import { StatusStore, defaultStatusStoreDirectory, isProcessAlive } from "../pi-status/store.ts";
import type { ProcessStatusRecord } from "../pi-status/store.ts";

// Module-local copy of pi-status/tmux.ts's tmuxServerId so sidebar-cli stays
// self-contained (its only pi-status dependency is store.ts).
function tmuxServerId(tmuxEnvironment: string): string {
	const match = /^(.*,[1-9]\d*),\d+$/.exec(tmuxEnvironment);
	return match?.[1] ?? tmuxEnvironment;
}

export interface CliStream {
	write(chunk: string): unknown;
	isTTY?: boolean;
}

export interface CliStdin {
	on(event: string, listener: (chunk: Buffer | string) => void): unknown;
	off?(event: string, listener: (chunk: Buffer | string) => void): unknown;
	setRawMode?(mode: boolean): unknown;
	isTTY?: boolean;
}

export interface CliIO {
	stdout?: CliStream;
	stderr?: CliStream;
	stdin?: CliStdin;
	env?: NodeJS.ProcessEnv;
	run?: (args: string[]) => string;
	now?: () => number;
	cwd?: string;
}

export type EnsureAllWindowScope = "all" | "current";

export interface CliOptions {
	command: "watch" | "ensure" | "toggle" | "ensure-all" | "close-all" | "reload-all";
	store: string;
	intervalMs: number;
	exitWhenEmptySeconds: number;
	allSessions: boolean;
	windowScope: EnsureAllWindowScope;
	color: boolean | undefined;
	once: boolean;
	width: number;
	cols: number;
	rows: number;
	mouse: boolean;
}

export type TmuxRunner = (args: string[]) => string;

const COMMANDS = new Set([
	"watch",
	"ensure",
	"toggle",
	"ensure-all",
	"close-all",
	"reload-all",
]);
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_WIDTH = 34;
const DEFAULT_RENDER_WIDTH = 80;
const MIN_INTERVAL_MS = 50;
const MIN_WIDTH = 4;
const MAX_WIDTH = 500;
const MAX_ROWS = 500;
const MIN_DRAW_GAP_MS = 100;
/** Minimum interval between tmux active-pane probes per sidebar pane. */
const HOST_PANE_PROBE_MS = 500;
/** Lines moved per mouse-wheel notch. */
const SCROLL_STEP = 3;
// close-all stops the ensure-all daemon by sending SIGTERM and polling for its exit.
export const CLOSE_ALL_WAIT_MS = 500;
export const CLOSE_ALL_POLL_MS = 20;
const MAX_MOUSE_BUFFER = 4096;
const MAX_PARTIAL_MOUSE_LENGTH = 32;
const SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/;
const NUMBER_RE = /^-?\d+(\.\d+)?$/;

const NOT_IN_TMUX_MESSAGE = "sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)\n";
const NO_WINDOW_MESSAGE = "sidebar: failed to resolve tmux window\n";
const SPLIT_FAILED_MESSAGE = "sidebar: failed to create sidebar pane\n";

const USAGE = `Usage:
  sidebar-cli.ts watch [--store DIR] [--interval-ms MS] [--exit-when-empty SECONDS]
                       [--all-sessions|--session] [--cols N] [--rows N] [--no-mouse]
                       [--color|--no-color] [--once]
  sidebar-cli.ts ensure [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS]
  sidebar-cli.ts toggle [--store DIR] [--width N] [--all-sessions|--session]
                        [--exit-when-empty SECONDS]
  sidebar-cli.ts ensure-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session]
                            [--interval-ms MS] [--exit-when-empty SECONDS]
  sidebar-cli.ts close-all [--store DIR]
  sidebar-cli.ts reload-all [--store DIR] [--width N]
                            [--all-windows|--current-session]
                            [--all-sessions|--session] [--exit-when-empty SECONDS]`;

export function shellQuote(value: string): string {
	if (value.length === 0) return "''";
	if (SAFE_TOKEN.test(value)) return value;
	return "'" + value.replaceAll("'", "'\\''") + "'";
}

export function buildWatchCommand(input: {
	node?: string;
	entryScript: string;
	store: string;
	allSessions: boolean;
	exitWhenEmptySeconds: number;
	color: boolean;
}): string {
	const node = input.node ?? process.execPath;
	const tokens = [
		node,
		input.entryScript,
		"watch",
		"--store",
		input.store,
		input.allSessions ? "--all-sessions" : "--session",
		"--exit-when-empty",
		String(input.exitWhenEmptySeconds),
		input.color ? "--color" : "--no-color",
	];
	return tokens.map(shellQuote).join(" ");
}

export interface BuildEnsureAllCommandInput {
	node?: string;
	entryScript: string;
	store: string;
	width: number;
	allSessions: boolean;
	windowScope?: EnsureAllWindowScope;
	exitWhenEmptySeconds: number;
}

// Builds the argv a fresh ensure-all daemon accepts (used by reload-all via tmux
// run-shell -b). `--store` is always emitted here, unlike the daemon-entry argv where it
// may be omitted; the window-scope flag is passed literally as given so a requested
// `--current-session` survives the round trip through parseArgs. `--interval-ms` is
// deliberately not forwarded: the daemon runs at its default tick interval.
export function buildEnsureAllCommand(input: BuildEnsureAllCommandInput): string {
	const node = input.node ?? process.execPath;
	const windowScope = input.windowScope ?? "all";
	const exitAfter =
		input.exitWhenEmptySeconds > 0 ? Math.trunc(input.exitWhenEmptySeconds) : 0;
	const tokens = [
		node,
		input.entryScript,
		"ensure-all",
		"--store",
		input.store,
		"--width",
		String(input.width),
		windowScope === "current" ? "--current-session" : "--all-windows",
		input.allSessions ? "--all-sessions" : "--session",
		"--exit-when-empty",
		String(exitAfter),
	];
	return tokens.map(shellQuote).join(" ");
}

export function parseArgs(argv: string[]): { options: CliOptions } | { error: string } {
	let command: CliOptions["command"] | undefined;
	let store: string | undefined;
	let intervalMs = DEFAULT_INTERVAL_MS;
	let exitWhenEmptySeconds = 0;
	let allSessions = true;
	let windowScope: EnsureAllWindowScope = "all";
	let color: boolean | undefined;
	let once = false;
	let width = DEFAULT_WIDTH;
	let cols = 0;
	let rows = 0;
	let mouse = true;

	const numberFlag = (
		name: string,
		raw: string,
		min: number,
		max: number,
		integer: boolean,
	): { value: number } | { error: string } => {
		const trimmed = raw.trim();
		if (!NUMBER_RE.test(trimmed)) return { error: `invalid value for ${name}: ${raw}` };
		const parsed = Number(trimmed);
		if (!Number.isFinite(parsed)) return { error: `invalid value for ${name}: ${raw}` };
		let value = integer ? Math.trunc(parsed) : parsed;
		value = Math.min(max, Math.max(min, value));
		return { value };
	};

	const takeValue = (
		index: number,
		inlineValue: string | undefined,
		name: string,
	): { value: string; index: number } | { error: string } => {
		if (inlineValue !== undefined) {
			if (inlineValue.length === 0) return { error: `missing value for ${name}` };
			return { value: inlineValue, index };
		}
		const nextIndex = index + 1;
		if (nextIndex >= argv.length) return { error: `missing value for ${name}` };
		return { value: argv[nextIndex] ?? "", index: nextIndex };
	};

	for (let i = 0; i < argv.length; i += 1) {
		const token = argv[i] ?? "";
		if (!token.startsWith("-") || token === "-") {
			if (!COMMANDS.has(token)) return { error: `unknown command: ${token}` };
			if (command !== undefined) return { error: `unexpected argument: ${token}` };
			command = token as CliOptions["command"];
			continue;
		}
		const equalsIndex = token.indexOf("=");
		const flag = equalsIndex >= 0 ? token.slice(0, equalsIndex) : token;
		const inlineValue = equalsIndex >= 0 ? token.slice(equalsIndex + 1) : undefined;
		switch (flag) {
			case "--store": {
				const taken = takeValue(i, inlineValue, flag);
				if ("error" in taken) return taken;
				store = taken.value;
				i = taken.index;
				break;
			}
			case "--interval-ms": {
				const taken = takeValue(i, inlineValue, flag);
				if ("error" in taken) return taken;
				i = taken.index;
				const parsed = numberFlag(flag, taken.value, MIN_INTERVAL_MS, Number.MAX_SAFE_INTEGER, true);
				if ("error" in parsed) return parsed;
				intervalMs = parsed.value;
				break;
			}
			case "--exit-when-empty": {
				const taken = takeValue(i, inlineValue, flag);
				if ("error" in taken) return taken;
				i = taken.index;
				const parsed = numberFlag(flag, taken.value, 0, Number.MAX_SAFE_INTEGER, false);
				if ("error" in parsed) return parsed;
				exitWhenEmptySeconds = parsed.value;
				break;
			}
			case "--width": {
				const taken = takeValue(i, inlineValue, flag);
				if ("error" in taken) return taken;
				i = taken.index;
				const parsed = numberFlag(flag, taken.value, MIN_WIDTH, MAX_WIDTH, true);
				if ("error" in parsed) return parsed;
				width = parsed.value;
				break;
			}
			case "--cols": {
				const taken = takeValue(i, inlineValue, flag);
				if ("error" in taken) return taken;
				i = taken.index;
				const parsed = numberFlag(flag, taken.value, 0, MAX_WIDTH, true);
				if ("error" in parsed) return parsed;
				cols = parsed.value;
				break;
			}
			case "--rows": {
				const taken = takeValue(i, inlineValue, flag);
				if ("error" in taken) return taken;
				i = taken.index;
				const parsed = numberFlag(flag, taken.value, 0, MAX_ROWS, true);
				if ("error" in parsed) return parsed;
				rows = parsed.value;
				break;
			}
			case "--session": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				allSessions = false;
				break;
			}
			case "--all-sessions": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				allSessions = true;
				break;
			}
			case "--all-windows": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				windowScope = "all";
				break;
			}
			case "--current-session": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				windowScope = "current";
				break;
			}
			case "--no-mouse": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				mouse = false;
				break;
			}
			case "--color": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				color = true;
				break;
			}
			case "--no-color": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				color = false;
				break;
			}
			case "--once": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				once = true;
				break;
			}
			case "-h":
			case "--help": {
				return { error: "help requested" };
			}
			default:
				return { error: `unknown option: ${token}` };
		}
	}

	const options: CliOptions = {
		command: command ?? "watch",
		store: resolve(store ?? defaultStatusStoreDirectory()),
		intervalMs,
		exitWhenEmptySeconds,
		allSessions,
		windowScope,
		color,
		once,
		width,
		cols,
		rows,
		mouse,
	};
	return { options };
}

function defaultTmuxRun(args: string[]): string {
	// Throws on tmux failure so callers that need to know whether the command succeeded
	// (reload-all's `started`) can tell. Stdout readers go through invokeTmux, which
	// swallows the throw and returns "".
	const result = spawnSync("tmux", args, {
		encoding: "utf8",
		stdio: ["ignore", "pipe", "ignore"],
		timeout: 1500,
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`tmux ${args[0] ?? ""} exited with ${String(result.status)}`);
	}
	return (result.stdout ?? "").trim();
}

function invokeTmux(run: TmuxRunner, args: string[]): string {
	try {
		return run(args).trim();
	} catch {
		return "";
	}
}

// Runs a fire-and-forget tmux command; returns whether the runner did not throw.
function tryTmux(run: TmuxRunner, args: string[]): boolean {
	try {
		run(args);
		return true;
	} catch {
		return false;
	}
}

const LOCK_HASH_LENGTH = 12;
const LOCK_PID_RE = /^[1-9]\d*$/;

export function ensureAllServerId(env: NodeJS.ProcessEnv = process.env): string {
	return env.TMUX ? tmuxServerId(env.TMUX) : "default";
}

export function ensureAllLockPath(storeDir: string, serverId: string): string {
	const hash = createHash("sha256").update(serverId).digest("hex").slice(0, LOCK_HASH_LENGTH);
	return join(storeDir, `sidebar-ensure-all-${hash}.lock`);
}

export interface EnsureAllLock {
	path: string;
	release(): void;
}

function readEnsureAllLockPid(path: string): number | null {
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return null;
	}
	const trimmed = raw.trim();
	if (!LOCK_PID_RE.test(trimmed)) return null;
	const pid = Number(trimmed);
	if (!Number.isSafeInteger(pid) || pid <= 0) return null;
	return pid;
}

export function acquireEnsureAllLock(
	storeDir: string,
	serverId: string,
	options: { pid?: number; alive?: (pid: number) => boolean } = {},
): EnsureAllLock | null {
	const pid = options.pid ?? process.pid;
	const alive = options.alive ?? isProcessAlive;
	const path = ensureAllLockPath(storeDir, serverId);
	try {
		mkdirSync(storeDir, { recursive: true, mode: 0o700 });
	} catch {
		return null;
	}
	const makeLock = (): EnsureAllLock => ({
		path,
		release(): void {
			try {
				if (readEnsureAllLockPid(path) !== pid) return;
				rmSync(path, { force: true });
			} catch {
				// Ignore cleanup errors.
			}
		},
	});
	try {
		writeFileSync(path, `${pid}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
		return makeLock();
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
	}
	const holder = readEnsureAllLockPid(path);
	if (holder !== null && alive(holder)) return null;
	const temporary = join(
		storeDir,
		`.sidebar-ensure-all-${pid}.${process.hrtime.bigint()}.tmp`,
	);
	try {
		writeFileSync(temporary, `${pid}\n`, {
			encoding: "utf8",
			flag: "wx",
			mode: 0o600,
		});
		renameSync(temporary, path);
	} catch {
		try {
			rmSync(temporary, { force: true });
		} catch {
			// Ignore temporary cleanup errors.
		}
		return null;
	}
	if (readEnsureAllLockPid(path) !== pid) return null;
	return makeLock();
}

function writeStream(stream: CliStream, text: string): void {
	try {
		stream.write(text);
	} catch {
		// Output stream closed (e.g. the pane was killed); nothing else to do.
	}
}

function stdoutIsTTY(stream: CliStream): boolean {
	return stream.isTTY !== false;
}

function decodeChunk(chunk: Buffer | string): string {
	if (typeof chunk === "string") return chunk;
	if (Buffer.isBuffer(chunk)) return chunk.toString("utf8");
	return String(chunk);
}

interface PaneEntry {
	id: string;
	marker: string;
}

function parseTsv(output: string): PaneEntry[] {
	const panes: PaneEntry[] = [];
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const fields = line.split("\t");
		const id = (fields[0] ?? "").trim();
		if (!id) continue;
		panes.push({ id, marker: (fields[1] ?? "").trim() });
	}
	return panes;
}

function listPaneMarkers(run: TmuxRunner, windowId: string): PaneEntry[] {
	const output = invokeTmux(run, [
		"list-panes",
		"-t",
		windowId,
		"-F",
		"#{pane_id}\t#{@pi_sidebar}",
	]);
	return parseTsv(output);
}

interface WindowContext {
	windowId: string;
	panes: PaneEntry[];
}

interface CommandOutcome {
	exitCode: number;
	stdout: string;
	stderr: string;
}

function isWindowContext(value: WindowContext | CommandOutcome): value is WindowContext {
	return "panes" in value;
}

function resolveWindowContext(
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
): WindowContext | CommandOutcome {
	const paneId = env.TMUX_PANE;
	if (!env.TMUX || !paneId) {
		return { exitCode: 0, stdout: "", stderr: NOT_IN_TMUX_MESSAGE };
	}
	const windowId = invokeTmux(run, [
		"display-message",
		"-p",
		"-t",
		paneId,
		"#{window_id}",
	]);
	if (!windowId) {
		return { exitCode: 0, stdout: "", stderr: NO_WINDOW_MESSAGE };
	}
	return { windowId, panes: listPaneMarkers(run, windowId) };
}

type SplitSidebarOptions = Pick<
	CliOptions,
	"store" | "width" | "allSessions" | "exitWhenEmptySeconds"
>;

function splitSidebarPane(
	options: SplitSidebarOptions,
	windowId: string,
	run: TmuxRunner,
	cwd: string,
	command?: string,
): string | null {
	const watchCommand = command ?? buildWatchCommand({
		entryScript: fileURLToPath(import.meta.url),
		store: options.store,
		allSessions: options.allSessions,
		exitWhenEmptySeconds: options.exitWhenEmptySeconds,
		color: true,
	});
	const created = invokeTmux(run, [
		"split-window",
		"-t",
		windowId,
		"-hbf",
		"-l",
		String(options.width),
		"-d",
		"-P",
		"-F",
		"#{pane_id}",
		"-c",
		cwd,
		watchCommand,
	]);
	if (!created) return null;
	// The runner returns only stdout, so a failing set-option (non-zero exit, empty
	// stdout) is indistinguishable from its empty success output; the pane id is
	// still reported and the pane keeps working, it is only not deduplicated later.
	invokeTmux(run, ["set-option", "-p", "-t", created, "@pi_sidebar", "1"]);
	return created;
}

function ensurePane(
	options: CliOptions,
	context: WindowContext,
	run: TmuxRunner,
	cwd: string,
): CommandOutcome {
	const existing = context.panes.find((pane) => pane.marker === "1");
	if (existing) {
		return { exitCode: 0, stdout: `${existing.id}\n`, stderr: "" };
	}
	const created = splitSidebarPane(options, context.windowId, run, cwd);
	if (created === null) {
		return { exitCode: 1, stdout: "", stderr: SPLIT_FAILED_MESSAGE };
	}
	return { exitCode: 0, stdout: `${created}\n`, stderr: "" };
}

function writeOutcome(outcome: CommandOutcome, stdout: CliStream, stderr: CliStream): number {
	if (outcome.stdout.length > 0) writeStream(stdout, outcome.stdout);
	if (outcome.stderr.length > 0) writeStream(stderr, outcome.stderr);
	return outcome.exitCode;
}

function runEnsure(
	options: CliOptions,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
	cwd: string,
	stdout: CliStream,
	stderr: CliStream,
): number {
	const context = resolveWindowContext(env, run);
	if (!isWindowContext(context)) return writeOutcome(context, stdout, stderr);
	return writeOutcome(ensurePane(options, context, run, cwd), stdout, stderr);
}

function runToggle(
	options: CliOptions,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
	cwd: string,
	stdout: CliStream,
	stderr: CliStream,
): number {
	const context = resolveWindowContext(env, run);
	if (!isWindowContext(context)) return writeOutcome(context, stdout, stderr);
	const existing = context.panes.find((pane) => pane.marker === "1");
	if (existing) {
		invokeTmux(run, ["kill-pane", "-t", existing.id]);
		return 0;
	}
	return writeOutcome(ensurePane(options, context, run, cwd), stdout, stderr);
}

export interface CloseAllOptions {
	alive?: (pid: number) => boolean;
	kill?: (pid: number) => void;
	pollMs?: number;
	waitMs?: number;
	sleep?: (ms: number) => Promise<void>;
}

export interface CloseAllResult {
	killed: string[];
	daemonStopped: boolean;
}

export interface ReloadAllOptions {
	store: string;
	width: number;
	allSessions: boolean;
	exitWhenEmptySeconds: number;
	windowScope?: EnsureAllWindowScope;
	entryScript?: string;
	node?: string;
	alive?: (pid: number) => boolean;
	kill?: (pid: number) => void;
	pollMs?: number;
	waitMs?: number;
	sleep?: (ms: number) => Promise<void>;
}

export interface ReloadAllResult extends CloseAllResult {
	started: boolean;
	command: string;
}

function defaultSleep(ms: number): Promise<void> {
	return new Promise((resolveSleep) => {
		setTimeout(resolveSleep, Math.max(0, ms));
	});
}

// Stops the ensure-all daemon for this tmux server (SIGTERM + bounded wait + lock removal),
// then kills every pane marked @pi_sidebar=1 on the server. Never throws and never writes
// to stdout/stderr; a failing tmux call is simply skipped.
export async function closeAll(
	run: TmuxRunner,
	storeDir: string,
	env: NodeJS.ProcessEnv = process.env,
	options: CloseAllOptions = {},
): Promise<CloseAllResult> {
	const alive = options.alive ?? isProcessAlive;
	const killProcess =
		options.kill ??
		((pid: number): void => {
			process.kill(pid, "SIGTERM");
		});
	const pollMs = Math.max(1, Math.trunc(options.pollMs ?? CLOSE_ALL_POLL_MS));
	const waitMs = Math.max(0, Math.trunc(options.waitMs ?? CLOSE_ALL_WAIT_MS));
	const sleep = options.sleep ?? defaultSleep;

	const lockPath = ensureAllLockPath(storeDir, ensureAllServerId(env));
	const pid = readEnsureAllLockPid(lockPath);
	let daemonStopped = false;
	if (pid !== null && alive(pid)) {
		try {
			killProcess(pid);
		} catch {
			// The daemon may already be gone; the poll below decides the outcome.
		}
		// Bounded wait for the daemon to exit (iteration based, so an injected sleep keeps
		// this deterministic in tests).
		for (let waited = 0; waited < waitMs && alive(pid); waited += pollMs) {
			await sleep(pollMs);
		}
		daemonStopped = !alive(pid);
	}
	try {
		rmSync(lockPath, { force: true });
	} catch {
		// Ignore lock cleanup errors.
	}

	const killed: string[] = [];
	const listing = invokeTmux(run, [
		"list-panes",
		"-a",
		"-F",
		"#{pane_id}\t#{@pi_sidebar}",
	]);
	for (const pane of parseTsv(listing)) {
		if (pane.marker !== "1") continue;
		// killed records a kill attempt that did not throw; the runner returns stdout only,
		// so a non-zero kill-pane exit is indistinguishable from its empty success output.
		if (tryTmux(run, ["kill-pane", "-t", pane.id])) killed.push(pane.id);
	}
	return { killed, daemonStopped };
}

// close-all followed by spawning a fresh ensure-all daemon in the background. `cwd` is kept
// for symmetry with ensureAllTick: `run-shell -b` runs with the tmux server's working
// directory, so the pane splits it creates already carry their own -c.
export async function reloadAll(
	options: ReloadAllOptions,
	run: TmuxRunner,
	cwd: string,
	env: NodeJS.ProcessEnv = process.env,
): Promise<ReloadAllResult> {
	void cwd;
	const closed = await closeAll(run, options.store, env, {
		...(options.alive !== undefined ? { alive: options.alive } : {}),
		...(options.kill !== undefined ? { kill: options.kill } : {}),
		...(options.pollMs !== undefined ? { pollMs: options.pollMs } : {}),
		...(options.waitMs !== undefined ? { waitMs: options.waitMs } : {}),
		...(options.sleep !== undefined ? { sleep: options.sleep } : {}),
	});
	const command = buildEnsureAllCommand({
		...(options.node !== undefined ? { node: options.node } : {}),
		entryScript: options.entryScript ?? fileURLToPath(import.meta.url),
		store: options.store,
		width: options.width,
		allSessions: options.allSessions,
		...(options.windowScope !== undefined ? { windowScope: options.windowScope } : {}),
		exitWhenEmptySeconds: options.exitWhenEmptySeconds,
	});
	const started = tryTmux(run, ["run-shell", "-b", command]);
	return { ...closed, started, command };
}

export interface EnsureAllTickOptions {
	env?: NodeJS.ProcessEnv;
	store: string;
	width: number;
	allSessions: boolean;
	exitWhenEmptySeconds: number;
	windowScope?: EnsureAllWindowScope;
}

export interface EnsureAllTickResult {
	created: string[];
	// null = tmux could not list target windows (server gone or no TMUX_PANE).
	targets: string[] | null;
}

function listTargetWindows(
	scope: EnsureAllWindowScope,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
): string[] | null {
	let output: string;
	if (scope === "current") {
		const paneId = env.TMUX_PANE;
		if (!paneId) return null;
		output = invokeTmux(run, ["list-windows", "-t", paneId, "-F", "#{window_id}"]);
	} else {
		output = invokeTmux(run, ["list-windows", "-a", "-F", "#{window_id}"]);
	}
	const windows: string[] = [];
	const seen = new Set<string>();
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line || seen.has(line)) continue;
		seen.add(line);
		windows.push(line);
	}
	return windows.length > 0 ? windows : null;
}

export function ensureAllTick(
	options: EnsureAllTickOptions,
	run: (args: string[]) => string,
	cwd: string,
): EnsureAllTickResult {
	const env = options.env ?? {};
	const scope = options.windowScope ?? "all";
	const targets = listTargetWindows(scope, env, run);
	if (targets === null) return { created: [], targets: null };
	const command = buildWatchCommand({
		entryScript: fileURLToPath(import.meta.url),
		store: options.store,
		allSessions: options.allSessions,
		exitWhenEmptySeconds: options.exitWhenEmptySeconds,
		color: true,
	});
	const created: string[] = [];
	for (const windowId of targets) {
		const panes = listPaneMarkers(run, windowId);
		// Unlike ensure/toggle, an empty pane list is never treated as an empty window:
		// a failed read must not cause a duplicate split.
		if (panes.length === 0) continue;
		if (panes.some((pane) => pane.marker === "1")) continue;
		const paneId = splitSidebarPane(options, windowId, run, cwd, command);
		if (paneId !== null) created.push(paneId);
	}
	return { created, targets };
}

interface RecordReader {
	read(): ProcessStatusRecord[];
	store(): StatusStore;
	close(): void;
}

function createRecordReader(storeDir: string): RecordReader {
	let instance: StatusStore | null = null;
	const store = (): StatusStore => {
		if (!instance) instance = new StatusStore(storeDir);
		return instance;
	};
	return {
		read(): ProcessStatusRecord[] {
			try {
				return store().list();
			} catch {
				// Directory removed underneath us or unreadable: treat as empty.
				return [];
			}
		},
		store,
		close(): void {
			try {
				instance?.close();
			} catch {
				// Ignore cleanup errors.
			}
			instance = null;
		},
	};
}

interface RenderedFrame {
	lines: string[];
	hits: SidebarHit[];
	scrollOffset: number;
	maxScrollOffset: number;
	/** a visible row is driven by the frame clock (see SidebarRenderResult.animating) */
	animating: boolean;
}

/** Row-clearing tail for a painted row: reset attributes, erase to end of line. */
const ROW_TAIL = "\x1b[0m\x1b[K";

/**
 * Diff-paint `lines` over the previous frame `prev` (empty array = nothing
 * painted yet). Returns the bytes to write, or "" when nothing changed.
 *
 * Why not clear+redraw: tmux turns ED(2) (`\x1b[2J`) into a scroll-up of the
 * visible screen, so the old `\x1b[H\x1b[2J` + frame pushed one full frame per
 * repaint into the pane's scrollback (1M-line history limit × 17 sidebars =
 * tmux server memory/CPU blowup). And repainting every row on every frame (even
 * with absolute positioning) makes tmux re-send the whole pane to the client and
 * bounce the terminal cursor between panes, which reads as flicker — so only
 * the rows whose text actually changed are written. At 10 Hz a spinner therefore
 * rewrites exactly one row.
 */
export function paintDiff(prev: readonly string[], lines: readonly string[]): string {
	const first = prev.length === 0 && lines.length > 0;
	let out = "";
	for (let index = 0; index < lines.length; index += 1) {
		const line = lines[index] ?? "";
		if (!first && index < prev.length && prev[index] === line) continue;
		out += `\x1b[${index + 1};1H${line}${ROW_TAIL}`;
	}
	// Rows that disappeared (frame shrank) are cleared; the very first paint also
	// clears everything below the frame once.
	if (first) {
		if (lines.length > 0) out += `\x1b[${lines.length + 1};1H\x1b[J`;
	} else if (lines.length < prev.length) {
		for (let index = lines.length; index < prev.length; index += 1) {
			out += `\x1b[${index + 1};1H${ROW_TAIL}`;
		}
	}
	// `\x1b[H` (cursor home) only — never `\x1b[2J` (ED 2), which tmux turns into a
	// screen scroll-up that fills the pane scrollback on every repaint. It also
	// sits at the end of the chunk so a stream of frames can be split on it.
	return out.length > 0 ? `\x1b[H${out}` : "";
}

interface MouseInputState {
	buffer: string;
}

const MOUSE_PREFIX = "\x1b[<";
const MOUSE_SEQUENCE_RE = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/;
const MOUSE_PARTIAL_RE = /^\x1b\[<\d{0,4}(;\d{0,4}){0,2}$/;

function resolveRenderWidth(
	options: CliOptions,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
): number {
	if (options.cols > 0) return options.cols;
	const paneId = env.TMUX_PANE;
	if (!env.TMUX || !paneId) return DEFAULT_RENDER_WIDTH;
	const output = invokeTmux(run, [
		"display-message",
		"-p",
		"-t",
		paneId,
		"#{pane_width}",
	]);
	const parsed = Number.parseInt(output, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_RENDER_WIDTH;
	return Math.min(MAX_WIDTH, parsed);
}

/** Pane height in rows; 0 = unknown → no viewport clipping. */
export function resolveRenderHeight(
	options: Pick<CliOptions, "rows">,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
): number {
	if (options.rows > 0) return options.rows;
	const paneId = env.TMUX_PANE;
	if (!env.TMUX || !paneId) return 0;
	const output = invokeTmux(run, [
		"display-message",
		"-p",
		"-t",
		paneId,
		"#{pane_height}",
	]);
	const parsed = Number.parseInt(output, 10);
	if (!Number.isFinite(parsed) || parsed <= 0) return 0;
	return Math.min(MAX_ROWS, parsed);
}

export function resolveHostWindowId(
	env: NodeJS.ProcessEnv,
	run: (args: string[]) => string,
): string | undefined {
	const paneId = env.TMUX_PANE;
	if (!env.TMUX || !paneId) return undefined;
	const windowId = invokeTmux(run, [
		"display-message",
		"-p",
		"-t",
		paneId,
		"#{window_id}",
	]);
	return windowId.length > 0 ? windowId : undefined;
}

/**
 * Active pane of `hostWindowId` (the sidebar's own tmux window). Resolved per frame
 * so the highlighted card follows pane focus inside that window.
 */
export function resolveHostPaneId(
	hostWindowId: string | undefined,
	run: TmuxRunner,
): string | undefined {
	if (hostWindowId === undefined || hostWindowId.length === 0) return undefined;
	const paneId = invokeTmux(run, [
		"display-message",
		"-p",
		"-t",
		hostWindowId,
		"#{pane_id}",
	]);
	return paneId.length > 0 ? paneId : undefined;
}

function resolveSessionPanes(
	run: TmuxRunner,
	env: NodeJS.ProcessEnv,
): Set<string> | undefined {
	const paneId = env.TMUX_PANE;
	if (!env.TMUX || !paneId) return undefined;
	const output = invokeTmux(run, ["list-panes", "-s", "-t", paneId, "-F", "#{pane_id}"]);
	const panes = new Set<string>();
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line.length > 0) panes.add(line);
	}
	return panes.size > 0 ? panes : undefined;
}

function filterRecordsByScope(
	records: ProcessStatusRecord[],
	sessionPanes: Set<string> | undefined,
): ProcessStatusRecord[] {
	if (sessionPanes === undefined) return records;
	return records.filter(
		(record) => record.tmux !== undefined && sessionPanes.has(record.tmux.paneId),
	);
}

function findHit(hits: SidebarHit[], row: number): SidebarHit | undefined {
	for (let i = hits.length - 1; i >= 0; i -= 1) {
		const hit = hits[i];
		if (hit !== undefined && hit.row === row) return hit;
	}
	return undefined;
}

function feedMouseInput(
	state: MouseInputState,
	chunk: string,
	onClick: (row: number) => void,
	onScroll: (direction: number) => void,
): void {
	let buffer = state.buffer + chunk;
	if (buffer.length > MAX_MOUSE_BUFFER) {
		buffer = buffer.slice(buffer.length - MAX_MOUSE_BUFFER);
	}
	let index = 0;
	for (;;) {
		const start = buffer.indexOf(MOUSE_PREFIX, index);
		if (start < 0) {
			const tail = buffer.slice(index);
			if (tail.endsWith(MOUSE_PREFIX)) {
				state.buffer = MOUSE_PREFIX;
			} else if (tail.endsWith("\x1b[")) {
				state.buffer = "\x1b[";
			} else if (tail.endsWith("\x1b")) {
				state.buffer = "\x1b";
			} else {
				state.buffer = "";
			}
			return;
		}
		const rest = buffer.slice(start);
		const match = MOUSE_SEQUENCE_RE.exec(rest);
		if (match !== null) {
			const button = Number.parseInt(match[1] ?? "", 10);
			const row = Number.parseInt(match[3] ?? "", 10);
			const final = match[4] ?? "";
			if (final === "M") {
				if (button === 0 && row >= 1) onClick(row - 1);
				else if (button === 64) onScroll(-1);
				else if (button === 65) onScroll(1);
			}
			index = start + match[0].length;
			continue;
		}
		if (rest.length < MAX_PARTIAL_MOUSE_LENGTH && MOUSE_PARTIAL_RE.test(rest)) {
			state.buffer = rest;
			return;
		}
		index = start + MOUSE_PREFIX.length;
	}
}

function runWatch(
	options: CliOptions,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
	stdout: CliStream,
	stdin: CliStdin,
	now: () => number,
): Promise<number> | number {
	const color = options.color ?? (options.once ? false : stdoutIsTTY(stdout));
	const serverId = env.TMUX ? tmuxServerId(env.TMUX) : undefined;
	// Width and session scope are resolved once at watch start; no tmux call unless needed.
	const width = resolveRenderWidth(options, env, run);
	const hostWindowId = resolveHostWindowId(env, run);
	const sessionPanes = options.allSessions ? undefined : resolveSessionPanes(run, env);
	const reader = createRecordReader(options.store);
	const collapsed = new Set<string>();
	const renderFrame = (
		records: ProcessStatusRecord[],
		hostPaneId: string | undefined,
		viewportRows: number,
		scrollOffset: number,
		at: number,
	): RenderedFrame => {
		const scoped = filterRecordsByScope(records, sessionPanes);
		const result = renderSidebarLines(scoped, {
			now: at,
			color,
			width,
			...(viewportRows > 0 ? { rows: viewportRows } : {}),
			...(scrollOffset > 0 ? { scrollOffset } : {}),
			...(serverId !== undefined ? { serverId } : {}),
			...(hostPaneId !== undefined ? { hostPaneId } : {}),
			collapsed,
		});
		return {
			lines: result.lines,
			hits: result.hits,
			scrollOffset: result.scrollOffset ?? 0,
			maxScrollOffset: result.maxScrollOffset ?? 0,
			animating: result.animating === true,
		};
	};
	if (options.once) {
		// --once never queries the pane height: only an explicit --rows clips it.
		const hostPaneId = color ? resolveHostPaneId(hostWindowId, run) : undefined;
		const frame = renderFrame(reader.read(), hostPaneId, options.rows, 0, now());
		writeStream(stdout, `${frame.lines.join("\n")}\n`);
		reader.close();
		return 0;
	}
	return watchLoop({
		options,
		stdout,
		stdin,
		run,
		serverId,
		selfPaneId: env.TMUX_PANE,
		color,
		hostWindowId,
		resolveRows: () => resolveRenderHeight(options, env, run),
		now,
		reader,
		renderFrame,
		collapsed,
		mouse: options.mouse && stdoutIsTTY(stdout),
	});
}

interface WatchLoopContext {
	options: CliOptions;
	stdout: CliStream;
	stdin: CliStdin;
	run: TmuxRunner;
	serverId: string | undefined;
	/** tmux pane the sidebar itself runs in (for resolving its own session) */
	selfPaneId: string | undefined;
	color: boolean;
	hostWindowId: string | undefined;
	/** viewport height in rows (0 = unlimited), re-resolved on SIGWINCH */
	resolveRows: () => number;
	now: () => number;
	reader: RecordReader;
	renderFrame: (
		records: ProcessStatusRecord[],
		hostPaneId: string | undefined,
		viewportRows: number,
		scrollOffset: number,
		at: number,
	) => RenderedFrame;
	collapsed: Set<string>;
	mouse: boolean;
}

/** Client names (ttys) attached to `sessionId`, empty when the session is detached. */
function listSessionClients(run: TmuxRunner, sessionId: string): string[] {
	const output = invokeTmux(run, [
		"list-clients",
		"-t",
		sessionId,
		"-F",
		"#{client_name}",
	]);
	const clients: string[] = [];
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (line.length > 0) clients.push(line);
	}
	return clients;
}

async function watchLoop(ctx: WatchLoopContext): Promise<number> {
	const {
		options,
		stdout,
		stdin,
		run,
		serverId,
		selfPaneId,
		color,
		hostWindowId,
		resolveRows,
		now,
		reader,
		renderFrame,
		collapsed,
		mouse,
	} = ctx;
	const intervalMs = options.intervalMs;
	const exitWhenEmptyMs = options.exitWhenEmptySeconds * 1000;
	let stop = false;
	let needsDraw = true;
	let rowsStale = false;
	let rows = resolveRows();
	let lastDrawAt: number | null = null;
	let emptySince: number | null = null;
	let unsubscribe: (() => void) | null = null;
	let wake: (() => void) | null = null;
	let lastHits: SidebarHit[] = [];
	let cachedRecords: ProcessStatusRecord[] = [];
	let hostPaneId: string | undefined;
	let lastHostProbeAt = Number.NEGATIVE_INFINITY;
	let scrollOffset = 0;
	let maxScrollOffset = 0;
	let lastPaintedLines: string[] = [];
	// True while the last rendered frame holds a frame-clock row (an animated
	// running subagent glyph): the loop then requests draws at the 100 ms frame
	// cadence from cached records instead of waiting for the next 1 s data tick.
	let animating = false;
	const mouseState: MouseInputState = { buffer: "" };

	const sleep = (ms: number): Promise<void> =>
		new Promise((resolveSleep) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const done = () => {
				if (timer !== undefined) clearTimeout(timer);
				if (wake === done) wake = null;
				resolveSleep();
			};
			timer = setTimeout(done, Math.max(0, ms));
			wake = done;
		});

	const wakeUp = () => {
		const pending = wake;
		wake = null;
		pending?.();
	};

	const onStop = () => {
		stop = true;
		wakeUp();
	};
	const onResize = () => {
		rowsStale = true;
		needsDraw = true;
		wakeUp();
	};

	// `refresh` re-reads the store and re-resolves the focused pane (data tick,
	// store change, resize); scroll / toggle frames reuse the cached records.
	// The active-pane probe spawns a tmux client, so it is throttled: with the
	// animated card rewrites arriving at 10 Hz a per-refresh probe meant ten
	// tmux spawns per second per sidebar pane.
	const drawFrame = (t: number, refresh: boolean): ProcessStatusRecord[] => {
		if (refresh) {
			cachedRecords = reader.read();
			// Only a window that actually hosts an agent can show a focused card, and
			// the probe costs a tmux client per call: skip it for sidebar-only windows.
			const hasCandidate = hostWindowId !== undefined && cachedRecords.some(
				(record) =>
					record.tmux !== undefined &&
					record.tmux.windowId === hostWindowId &&
					(serverId === undefined || record.tmux.serverId === serverId),
			);
			if (color && hasCandidate) {
				if (hostPaneId === undefined || t - lastHostProbeAt >= HOST_PANE_PROBE_MS) {
					hostPaneId = resolveHostPaneId(hostWindowId, run);
					lastHostProbeAt = t;
				}
			} else {
				hostPaneId = undefined;
			}
		}
		const frame = renderFrame(cachedRecords, hostPaneId, rows, scrollOffset, t);
		scrollOffset = frame.scrollOffset;
		maxScrollOffset = frame.maxScrollOffset;
		lastHits = frame.hits;
		lastDrawAt = t;
		animating = frame.animating;
		if (refresh) needsDraw = false;
		// Only rows whose text changed are written (see paintDiff): identical tick
		// refreshes produce no bytes at all and a spinner touches one row.
		const bytes = paintDiff(lastPaintedLines, frame.lines);
		if (bytes.length > 0) {
			lastPaintedLines = frame.lines.slice();
			writeStream(stdout, bytes);
		}
		return cachedRecords;
	};

	const onScroll = (direction: number): void => {
		if (maxScrollOffset <= 0) return;
		const next = Math.min(maxScrollOffset, Math.max(0, scrollOffset + direction * SCROLL_STEP));
		if (next === scrollOffset) return;
		scrollOffset = next;
		// Immediate repaint from cached records: no store read, no tmux call.
		drawFrame(now(), false);
	};

	const onClick = (row: number): void => {
		const hit = findHit(lastHits, row);
		if (hit === undefined) return;
		// Backward compat: hits without kind (older renderer / mocks) jump.
		if (hit.kind === "toggle") {
			if (collapsed.has(hit.agentId)) {
				collapsed.delete(hit.agentId);
			} else {
				collapsed.add(hit.agentId);
			}
			// Immediate redraw, bypassing the MIN_DRAW_GAP_MS throttle; no tmux calls.
			drawFrame(now(), false);
			return;
		}
		if (hit.serverId !== undefined && hit.serverId !== serverId) return;
		if (hit.paneId === undefined || hit.paneId.length === 0) return;
		// With --all-sessions the card may belong to an agent in another tmux
		// session. select-window/select-pane only act inside the target window's
		// own session, so they never move the client attached to this sidebar;
		// a cross-session click must switch the attached client(s) instead.
		if (selfPaneId !== undefined && selfPaneId.length > 0) {
			const selfSessionId = invokeTmux(run, [
				"display-message",
				"-p",
				"-t",
				selfPaneId,
				"#{session_id}",
			]);
			const targetSessionId = invokeTmux(run, [
				"display-message",
				"-p",
				"-t",
				hit.paneId,
				"#{session_id}",
			]);
			if (selfSessionId.length > 0 && targetSessionId.length > 0 && targetSessionId !== selfSessionId) {
				const clients = listSessionClients(run, selfSessionId);
				if (clients.length > 0) {
					for (const client of clients) {
						// `-t <pane>` switches session, current window, and active pane.
						invokeTmux(run, ["switch-client", "-c", client, "-t", hit.paneId]);
					}
					return;
				}
			}
		}
		if (hit.windowId !== undefined && hit.windowId.length > 0) {
			invokeTmux(run, ["select-window", "-t", hit.windowId]);
		}
		invokeTmux(run, ["select-pane", "-t", hit.paneId]);
	};
	const onData = (chunk: Buffer | string): void => {
		const text = decodeChunk(chunk);
		feedMouseInput(mouseState, text, onClick, onScroll);
		// Raw mode disables ISIG, so Ctrl-C arrives as a byte instead of SIGINT.
		if (text.includes("\x03")) onStop();
	};

	process.on("SIGINT", onStop);
	process.on("SIGTERM", onStop);
	process.on("SIGWINCH", onResize);
	writeStream(stdout, "\x1b[?25l");
	let rawEnabled = false;
	let listenerAttached = false;
	if (mouse) {
		writeStream(stdout, "\x1b[?1000h\x1b[?1006h");
		try {
			if (stdin.setRawMode !== undefined) {
				stdin.setRawMode(true);
				rawEnabled = true;
			}
		} catch {
			rawEnabled = false;
		}
		try {
			stdin.on("data", onData);
			listenerAttached = true;
		} catch {
			listenerAttached = false;
		}
	}

	let nextTick = now() + intervalMs;
	try {
		while (!stop) {
			if (unsubscribe === null) {
				try {
					unsubscribe = reader.store().subscribe(() => {
						needsDraw = true;
						wakeUp();
					});
				} catch {
					// fs.watch may fail (missing directory/limits); interval ticks keep
					// the sidebar live, so just retry on the next iteration.
				}
			}
			if (rowsStale) {
				rows = resolveRows();
				rowsStale = false;
				needsDraw = true;
			}
			const t = now();
			if (t >= nextTick) {
				needsDraw = true;
				nextTick = t + intervalMs;
			}
			if ((needsDraw || animating) && (lastDrawAt === null || t - lastDrawAt >= MIN_DRAW_GAP_MS)) {
				const refresh = needsDraw;
				const records = drawFrame(t, refresh);
				if (refresh) {
					// Emptiness is based on the post-list() record count passed to the renderer
					// (the renderer itself may filter further by server/window/session scope).
					if (records.length === 0) {
						if (emptySince === null) {
							emptySince = t;
						} else if (exitWhenEmptyMs > 0 && t - emptySince >= exitWhenEmptyMs) {
							break;
						}
					} else {
						emptySince = null;
					}
				}
			}
			if (stop) break;
			const current = now();
			let waitMs = Math.max(0, nextTick - current);
			if (needsDraw || animating) {
				// `animating` keeps the frame cadence (MIN_DRAW_GAP_MS = 100 ms, the
				// pi-status valueMap frame length) without raising the data tick.
				const throttleRemaining =
					lastDrawAt === null
						? 0
						: Math.max(0, lastDrawAt + MIN_DRAW_GAP_MS - current);
				waitMs = Math.min(waitMs, throttleRemaining);
			}
			await sleep(waitMs);
		}
		return 0;
	} finally {
		process.off("SIGINT", onStop);
		process.off("SIGTERM", onStop);
		process.off("SIGWINCH", onResize);
		if (listenerAttached) {
			try {
				stdin.off?.("data", onData);
			} catch {
				// Ignore stdin detach failures during shutdown.
			}
		}
		if (rawEnabled) {
			try {
				stdin.setRawMode?.(false);
			} catch {
				// Ignore raw mode restore failures during shutdown.
			}
		}
		if (mouse) writeStream(stdout, "\x1b[?1000l\x1b[?1006l");
		try {
			unsubscribe?.();
		} catch {
			// Ignore unsubscribe failures during shutdown.
		}
		reader.close();
		writeStream(stdout, "\x1b[?25h");
	}
}

function runEnsureAll(
	options: CliOptions,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
	cwd: string,
	stderr: CliStream,
	now: () => number,
): Promise<number> {
	if (options.windowScope === "current" && !env.TMUX_PANE) {
		writeStream(stderr, NOT_IN_TMUX_MESSAGE);
		return Promise.resolve(0);
	}
	const lock = acquireEnsureAllLock(options.store, ensureAllServerId(env));
	if (lock === null) return Promise.resolve(0);
	const exitWhenEmptyMs = options.exitWhenEmptySeconds * 1000;
	const reader = exitWhenEmptyMs > 0 ? createRecordReader(options.store) : null;
	let stop = false;
	let emptySince: number | null = null;
	let wake: (() => void) | null = null;

	const sleep = (ms: number): Promise<void> =>
		new Promise((resolveSleep) => {
			let timer: ReturnType<typeof setTimeout> | undefined;
			const done = () => {
				if (timer !== undefined) clearTimeout(timer);
				if (wake === done) wake = null;
				resolveSleep();
			};
			timer = setTimeout(done, Math.max(0, ms));
			wake = done;
		});

	const wakeUp = () => {
		const pending = wake;
		wake = null;
		pending?.();
	};

	const onStop = () => {
		stop = true;
		wakeUp();
	};

	process.on("SIGINT", onStop);
	process.on("SIGTERM", onStop);
	return (async () => {
		try {
			while (!stop) {
				const started = now();
				const result = ensureAllTick({
					env,
					store: options.store,
					width: options.width,
					allSessions: options.allSessions,
					exitWhenEmptySeconds: options.exitWhenEmptySeconds,
					windowScope: options.windowScope,
				}, run, cwd);
				if (result.targets === null) break;
				if (reader !== null) {
					const records = reader.read();
					const t = now();
					if (records.length === 0) {
						if (emptySince === null) {
							emptySince = t;
						} else if (t - emptySince >= exitWhenEmptyMs) {
							break;
						}
					} else {
						emptySince = null;
					}
				}
				if (stop) break;
				await sleep(Math.max(0, options.intervalMs - (now() - started)));
			}
			return 0;
		} finally {
			process.off("SIGINT", onStop);
			process.off("SIGTERM", onStop);
			reader?.close();
			lock.release();
		}
	})();
}

export async function main(argv: string[], io: CliIO = {}): Promise<number> {
	const env = io.env ?? process.env;
	const stdout = io.stdout ?? process.stdout;
	const stderr = io.stderr ?? process.stderr;
	const stdin = io.stdin ?? (process.stdin as unknown as CliStdin);
	const now = io.now ?? Date.now;
	const cwd = io.cwd ?? process.cwd();
	const run = io.run ?? defaultTmuxRun;

	if (argv.some((arg) => arg === "-h" || arg === "--help")) {
		writeStream(stderr, `${USAGE}\n`);
		return 0;
	}
	const parsed = parseArgs(argv);
	if ("error" in parsed) {
		writeStream(stderr, `sidebar: ${parsed.error}\n${USAGE}\n`);
		return 2;
	}
	const options = parsed.options;
	switch (options.command) {
		case "ensure":
			return runEnsure(options, env, run, cwd, stdout, stderr);
		case "toggle":
			return runToggle(options, env, run, cwd, stdout, stderr);
		case "ensure-all":
			return await runEnsureAll(options, env, run, cwd, stderr, now);
		case "close-all":
			await closeAll(run, options.store, env);
			return 0;
		case "reload-all":
			await reloadAll(
				{
					store: options.store,
					width: options.width,
					allSessions: options.allSessions,
					exitWhenEmptySeconds: options.exitWhenEmptySeconds,
					windowScope: options.windowScope,
				},
				run,
				cwd,
				env,
			);
			return 0;
		default:
			return await runWatch(options, env, run, stdout, stdin, now);
	}
}

const invokedPath = process.argv[1];
if (invokedPath && import.meta.url === pathToFileURL(invokedPath).href) {
	main(process.argv.slice(2)).then(
		(code) => {
			process.exitCode = code;
		},
		(error: unknown) => {
			const message = error instanceof Error ? error.stack ?? error.message : String(error);
			process.stderr.write(`sidebar: ${message}\n`);
			process.exitCode = 1;
		},
	);
}
