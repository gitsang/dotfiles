/**
 * kanban-popup — the tmux popup launcher for the kanban TUI.
 *
 * `popupArgs()` is a pure function: it turns "open the board for this session"
 * into the tmux argv that shows a centred 90% popup running the kanban CLI
 * (`kanban-cli.ts tui --store <dir> [--project <id>]`). `openKanbanPopup()`
 * runs that argv with `spawnSync("tmux", …)` (the pane.ts wrapping style) and
 * falls back to a notification when there is no tmux (or no TMUX_PANE).
 *
 * ⚠️ `display-popup`'s shell-command form. Measured on tmux 3.8a:
 *   - `display-popup … -- /bin/sh script 'a b' c` runs `script` DIRECTLY with
 *     argv `["/bin/sh", "script", "a b", "c"]` — tmux ends its own option
 *     parsing at `--` and execs the remaining words, no shell involved;
 *   - `display-popup … "/bin/sh script 'a b' c"` (one string) is handed to
 *     `sh -c`, so a path with a space must be quoted by us.
 * The argv form therefore needs no quoting at all and is what `popupArgs`
 * returns. `fallbackArgv` carries the single-string form for a tmux that does
 * not know `--` (the popup then just refuses to start and we retry).
 */
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { loadKanbanConfig } from "./kanban/config.ts";
import { resolveKanbanDir } from "./kanban/io.ts";

/** The kanban CLI (written by the CLI worker); only the path is referenced here. */
export const KANBAN_CLI_FILE = join(dirname(fileURLToPath(import.meta.url)), "kanban-cli.ts");

export const KANBAN_POPUP_TITLE = " kanban ";
export const KANBAN_POPUP_WIDTH = "90%";
export const KANBAN_POPUP_HEIGHT = "90%";

/** Safe shell token, same rule as pane.ts's sidebar commands. */
const SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/;

function shellQuote(value: string): string {
	if (value.length === 0) return "''";
	if (SAFE_TOKEN.test(value)) return value;
	return `'${value.replace(/'/g, "'\\''")}'`;
}

export interface PopupArgsInput {
	/** node binary the popup runs */
	host: string;
	/** absolute path of kanban-cli.ts */
	cliPath: string;
	/** kanban root (`--store`) */
	storeDir: string;
	/** board to open (`--project`); omitted = the CLI's own default */
	project?: string;
	/** popup working directory (`-d`) */
	cwd: string;
	/** target pane (`-t`), i.e. `$TMUX_PANE` */
	pane: string;
}

export interface PopupArgs {
	/** `tmux display-popup … -- <node> <cli> tui --store <dir> [--project <id>]` */
	argv: string[];
	/** the same popup with the program as ONE shell string (pre-3.2 tmux fallback) */
	fallbackArgv: string[];
	/** that shell string, quoted for `sh -c` */
	command: string;
}

/** The kanban TUI program words: `<node> <cli> tui --store <dir> [--project <id>]`. */
export function popupCommand(input: PopupArgsInput): string[] {
	const words = [input.host, input.cliPath, "tui", "--store", input.storeDir];
	const project = input.project?.trim();
	if (project !== undefined && project.length > 0) words.push("--project", project);
	return words;
}

/** tmux argv for the kanban popup (pure: no env, no fs, no spawn). */
export function popupArgs(input: PopupArgsInput): PopupArgs {
	const program = popupCommand(input);
	const prefix = [
		"display-popup",
		"-E",
		"-B",
		"-w",
		KANBAN_POPUP_WIDTH,
		"-h",
		KANBAN_POPUP_HEIGHT,
		"-d",
		input.cwd,
		"-T",
		KANBAN_POPUP_TITLE,
		"-t",
		input.pane,
	];
	const command = program.map(shellQuote).join(" ");
	return {
		argv: [...prefix, "--", ...program],
		fallbackArgv: [...prefix, command],
		command,
	};
}

export interface PopupSpawnResult {
	status: number | null;
	/** stderr of the tmux call (shown when the popup could not open) */
	stderr?: string;
	error?: string;
}

export interface OpenKanbanPopupOptions {
	/** environment to read TMUX / TMUX_PANE from (tests) */
	env?: Record<string, string | undefined>;
	/** override the tmux runner (tests); default `spawnSync("tmux", argv)` */
	run?: (args: string[]) => PopupSpawnResult;
	storeDir?: string;
	project?: string;
	cliPath?: string;
	host?: string;
	/** board text shown when the popup can not open */
	fallbackText?: () => string;
}

export interface OpenKanbanPopupResult {
	opened: boolean;
	/** "popup" = tmux opened it; "fallback" = no tmux, text was shown instead */
	kind: "popup" | "fallback";
	message: string;
	/** the argv that was (or would have been) run */
	argv?: string[];
}

function defaultRun(args: string[]): PopupSpawnResult {
	try {
		const result = spawnSync("tmux", args, {
			encoding: "utf8",
			stdio: ["ignore", "ignore", "pipe"],
			timeout: 1500,
		});
		const stderr = (result.stderr ?? "").trim();
		return {
			status: result.status,
			...(stderr.length > 0 ? { stderr } : {}),
			...(result.error !== undefined ? { error: result.error.message } : {}),
		};
	} catch (error) {
		return { status: null, error: error instanceof Error ? error.message : String(error) };
	}
}

function notify(ctx: ExtensionContext, message: string, level: "info" | "warning"): void {
	if (ctx.hasUI) ctx.ui.notify(message, level);
}

/**
 * Open the kanban TUI in a tmux popup over the current pane. Without tmux (or
 * `TMUX_PANE`) the board text is shown instead; a tmux that rejects the argv
 * form is retried once with the single-string command. Never throws.
 */
export function openKanbanPopup(
	ctx: ExtensionContext,
	options: OpenKanbanPopupOptions = {},
): OpenKanbanPopupResult {
	const env = options.env ?? process.env;
	const pane = env.TMUX_PANE;
	const hasTmux = Boolean(env.TMUX) && typeof pane === "string" && pane.length > 0;
	const fallbackText = (): string => {
		try {
			return options.fallbackText?.() ?? "";
		} catch {
			return "";
		}
	};
	const fallbackMessage = (reason: string): string => {
		const text = fallbackText();
		const hint = "open the board in the web UI, or run /pi-panel:kanban board";
		return text.length > 0 ? `kanban: ${reason} — ${hint}\n${text}` : `kanban: ${reason} — ${hint}`;
	};
	if (!hasTmux) {
		const message = fallbackMessage("tmux popup unavailable (no TMUX_PANE)");
		notify(ctx, message, "info");
		return { opened: false, kind: "fallback", message };
	}

	let storeDir = options.storeDir;
	if (storeDir === undefined) {
		const trusted = typeof ctx.isProjectTrusted === "function" ? ctx.isProjectTrusted() === true : false;
		storeDir = loadKanbanConfig({ cwd: ctx.cwd, isProjectTrusted: trusted }).directory;
	}
	if (storeDir.trim().length === 0) storeDir = resolveKanbanDir();
	const args = popupArgs({
		host: options.host ?? process.execPath,
		cliPath: options.cliPath ?? KANBAN_CLI_FILE,
		storeDir,
		...(options.project !== undefined ? { project: options.project } : {}),
		cwd: ctx.cwd,
		pane: pane as string,
	});
	const run = options.run ?? defaultRun;
	let result = run(args.argv);
	if (result.status !== 0) {
		// An older tmux rejects the `--`/argv form outright; retry once with one string.
		const retry = run(args.fallbackArgv);
		if (retry.status === 0) result = retry;
		else if (retry.stderr !== undefined) result = retry;
	}
	if (result.status === 0) {
		const message = `kanban: popup opened${options.project !== undefined ? ` (${options.project})` : ""}`;
		notify(ctx, message, "info");
		return { opened: true, kind: "popup", message, argv: args.argv };
	}
	const reason = result.stderr ?? result.error ?? `tmux exited ${String(result.status)}`;
	const message = fallbackMessage(`tmux display-popup failed (${reason})`);
	notify(ctx, message, "warning");
	return { opened: false, kind: "fallback", message, argv: args.argv };
}
