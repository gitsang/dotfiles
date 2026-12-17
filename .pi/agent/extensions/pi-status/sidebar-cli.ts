import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderSidebar } from "./sidebar.ts";
import { StatusStore, defaultStatusStoreDirectory } from "./store.ts";
import type { ProcessStatusRecord } from "./store.ts";
import { tmuxServerId } from "./tmux.ts";

export interface CliStream {
	write(chunk: string): unknown;
}

export interface CliIO {
	stdout?: CliStream;
	stderr?: CliStream;
	env?: NodeJS.ProcessEnv;
	run?: (args: string[]) => string;
	now?: () => number;
	cwd?: string;
}

export interface CliOptions {
	command: "watch" | "ensure" | "toggle";
	store: string;
	intervalMs: number;
	exitWhenEmptySeconds: number;
	allSessions: boolean;
	color: boolean | undefined;
	once: boolean;
	width: number;
}

type TmuxRunner = (args: string[]) => string;

const COMMANDS = new Set(["watch", "ensure", "toggle"]);
const DEFAULT_INTERVAL_MS = 1000;
const DEFAULT_WIDTH = 34;
const MIN_INTERVAL_MS = 50;
const MIN_WIDTH = 4;
const MAX_WIDTH = 500;
const MIN_DRAW_GAP_MS = 200;
const SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/;
const NUMBER_RE = /^-?\d+(\.\d+)?$/;

const NOT_IN_TMUX_MESSAGE = "sidebar: not inside a tmux session (TMUX/TMUX_PANE unset)\n";
const NO_WINDOW_MESSAGE = "sidebar: failed to resolve tmux window\n";
const SPLIT_FAILED_MESSAGE = "sidebar: failed to create sidebar pane\n";

const USAGE = `Usage:
  sidebar-cli.ts watch [--store DIR] [--interval-ms MS] [--exit-when-empty SECONDS]
                       [--all-sessions] [--color|--no-color] [--once]
  sidebar-cli.ts ensure [--store DIR] [--width N] [--all-sessions]
                        [--exit-when-empty SECONDS]
  sidebar-cli.ts toggle [--store DIR] [--width N] [--all-sessions]
                        [--exit-when-empty SECONDS]`;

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
		...(input.allSessions ? ["--all-sessions"] : []),
		"--exit-when-empty",
		String(input.exitWhenEmptySeconds),
		input.color ? "--color" : "--no-color",
	];
	return tokens.map(shellQuote).join(" ");
}

export function parseArgs(argv: string[]): { options: CliOptions } | { error: string } {
	let command: CliOptions["command"] | undefined;
	let store: string | undefined;
	let intervalMs = DEFAULT_INTERVAL_MS;
	let exitWhenEmptySeconds = 0;
	let allSessions = true;
	let color: boolean | undefined;
	let once = false;
	let width = DEFAULT_WIDTH;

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
			case "--all-sessions": {
				if (inlineValue !== undefined) return { error: `${flag} does not take a value` };
				allSessions = true;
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
		color,
		once,
		width,
	};
	return { options };
}

function defaultTmuxRun(args: string[]): string {
	try {
		const result = spawnSync("tmux", args, {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "ignore"],
			timeout: 1500,
		});
		return result.status === 0 ? (result.stdout ?? "").trim() : "";
	} catch {
		return "";
	}
}

function invokeTmux(run: TmuxRunner, args: string[]): string {
	try {
		return run(args).trim();
	} catch {
		return "";
	}
}

function writeStream(stream: CliStream, text: string): void {
	try {
		stream.write(text);
	} catch {
		// Output stream closed (e.g. the pane was killed); nothing else to do.
	}
}

function streamIsTTY(stream: CliStream): boolean {
	return Boolean((stream as CliStream & { isTTY?: boolean }).isTTY);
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
	const command = buildWatchCommand({
		entryScript: fileURLToPath(import.meta.url),
		store: options.store,
		allSessions: options.allSessions,
		exitWhenEmptySeconds: options.exitWhenEmptySeconds,
		color: true,
	});
	const created = invokeTmux(run, [
		"split-window",
		"-hbf",
		"-l",
		String(options.width),
		"-d",
		"-P",
		"-F",
		"#{pane_id}",
		"-c",
		cwd,
		command,
	]);
	if (!created) {
		return { exitCode: 1, stdout: "", stderr: SPLIT_FAILED_MESSAGE };
	}
	// The runner returns only stdout, so a failing set-option (non-zero exit, empty
	// stdout) is indistinguishable from its empty success output; the pane id is
	// still reported and the pane keeps working, it is only not deduplicated later.
	invokeTmux(run, ["set-option", "-p", "-t", created, "@pi_sidebar", "1"]);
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

function runWatch(
	options: CliOptions,
	env: NodeJS.ProcessEnv,
	run: TmuxRunner,
	stdout: CliStream,
	now: () => number,
): Promise<number> | number {
	const color = options.color ?? streamIsTTY(stdout);
	const serverId = env.TMUX ? tmuxServerId(env.TMUX) : undefined;
	// Resolve the current window once at watch start; no tmux call when TMUX_PANE is unset.
	const paneId = env.TMUX_PANE;
	const currentWindowId = paneId
		? invokeTmux(run, ["display-message", "-p", "-t", paneId, "#{window_id}"]) || undefined
		: undefined;
	const reader = createRecordReader(options.store);
	const render = (records: ProcessStatusRecord[]): string => {
		const lines = renderSidebar(records, {
			now: now(),
			allSessions: options.allSessions,
			color,
			...(serverId !== undefined ? { serverId } : {}),
			...(currentWindowId !== undefined ? { currentWindowId } : {}),
		});
		return `${lines.join("\n")}\n`;
	};
	if (options.once) {
		writeStream(stdout, render(reader.read()));
		reader.close();
		return 0;
	}
	return watchLoop(options, stdout, now, reader, render);
}

async function watchLoop(
	options: CliOptions,
	stdout: CliStream,
	now: () => number,
	reader: RecordReader,
	render: (records: ProcessStatusRecord[]) => string,
): Promise<number> {
	const intervalMs = options.intervalMs;
	const exitWhenEmptyMs = options.exitWhenEmptySeconds * 1000;
	let stop = false;
	let needsDraw = true;
	let lastDrawAt: number | null = null;
	let emptySince: number | null = null;
	let unsubscribe: (() => void) | null = null;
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
	const onResize = () => {
		needsDraw = true;
		wakeUp();
	};

	process.on("SIGINT", onStop);
	process.on("SIGTERM", onStop);
	process.on("SIGWINCH", onResize);
	writeStream(stdout, "\x1b[?25l");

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
			const t = now();
			if (t >= nextTick) {
				needsDraw = true;
				nextTick = t + intervalMs;
			}
			if (needsDraw && (lastDrawAt === null || t - lastDrawAt >= MIN_DRAW_GAP_MS)) {
				const records = reader.read();
				writeStream(stdout, `\x1b[H\x1b[2J${render(records)}`);
				lastDrawAt = t;
				needsDraw = false;
				// Emptiness is based on the post-list() record count passed to the renderer
				// (the renderer itself may filter further by server/window).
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
			if (stop) break;
			const current = now();
			let waitMs = Math.max(0, nextTick - current);
			if (needsDraw) {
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
		try {
			unsubscribe?.();
		} catch {
			// Ignore unsubscribe failures during shutdown.
		}
		reader.close();
		writeStream(stdout, "\x1b[?25h");
	}
}

export async function main(argv: string[], io: CliIO = {}): Promise<number> {
	const env = io.env ?? process.env;
	const stdout = io.stdout ?? process.stdout;
	const stderr = io.stderr ?? process.stderr;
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
		default:
			return await runWatch(options, env, run, stdout, now);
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
