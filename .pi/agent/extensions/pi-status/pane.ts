import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export interface TmuxSidebarConfig {
	enabled: boolean;
	width: number;
	allSessions: boolean;
	allWindows: boolean;
	exitWhenEmptySeconds: number;
}

type TmuxRunner = (args: string[]) => string;

export interface TmuxSidebarOptions {
	environment?: NodeJS.ProcessEnv;
	storeDir?: string;
	entryScript?: string;
	nodePath?: string;
	run?: TmuxRunner;
}

const SAFE_TOKEN = /^[A-Za-z0-9_@%+=:,./-]+$/;

function shellQuote(value: string): string {
	if (value.length === 0) return "''";
	if (SAFE_TOKEN.test(value)) return value;
	return "'" + value.replace(/'/g, "'\\''") + "'";
}

function defaultRun(args: string[]): string {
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

function findSidebarPane(output: string): string | null {
	for (const rawLine of output.split(/\r?\n/)) {
		const line = rawLine.trim();
		if (!line) continue;
		const tokens = line.split(/\s+|\\t/).filter((token) => token.length > 0);
		if (tokens.length < 2) continue;
		const [paneId, flag] = tokens;
		if (flag === "1") return paneId;
	}
	return null;
}

export class TmuxSidebar {
	readonly windowId: string;
	private readonly config: TmuxSidebarConfig;
	private readonly entryScript: string;
	private readonly storeDir: string | undefined;
	private readonly nodePath: string;
	private readonly paneTarget: string;
	private readonly run: TmuxRunner;
	// Last pane id confirmed or created by ensure(). Reporting only: never used
	// as a cache, because the pane may disappear between calls.
	private currentPaneId: string | undefined;

	private constructor(
		config: TmuxSidebarConfig,
		windowId: string,
		entryScript: string,
		storeDir: string | undefined,
		nodePath: string,
		paneTarget: string,
		run: TmuxRunner,
	) {
		this.config = config;
		this.windowId = windowId;
		this.entryScript = entryScript;
		this.storeDir = storeDir;
		this.nodePath = nodePath;
		this.paneTarget = paneTarget;
		this.run = run;
		this.currentPaneId = undefined;
	}

	static create(
		config: TmuxSidebarConfig,
		options: TmuxSidebarOptions = {},
	): TmuxSidebar | null {
		if (!config.enabled) return null;
		const environment = options.environment ?? process.env;
		const paneId = environment.TMUX_PANE;
		if (!environment.TMUX || !paneId) return null;
		const run = options.run ?? defaultRun;
		const windowId = invoke(run, [
			"display-message",
			"-p",
			"-t",
			paneId,
			"#{window_id}",
		]);
		if (!windowId) return null;
		const entryScript = options.entryScript
			?? join(dirname(fileURLToPath(import.meta.url)), "sidebar-cli.ts");
		return new TmuxSidebar(
			config,
			windowId,
			entryScript,
			options.storeDir,
			options.nodePath ?? process.execPath,
			paneId,
			run,
		);
	}

	get paneId(): string | undefined {
		return this.currentPaneId;
	}

	ensure(): string | null {
		const listing = invoke(this.run, [
			"list-panes",
			"-t",
			this.windowId,
			"-F",
			"#{pane_id}\t#{@pi_sidebar}",
		]);
		const existing = findSidebarPane(listing);
		if (existing) {
			this.currentPaneId = existing;
			return existing;
		}
		this.currentPaneId = undefined;
		const created = invoke(this.run, [
			"split-window",
			"-t",
			this.windowId,
			"-hbf",
			"-l",
			String(this.config.width),
			"-d",
			"-P",
			"-F",
			"#{pane_id}",
			"-c",
			process.cwd(),
			this.watchCommand(),
		]);
		if (!created) return null;
		invoke(this.run, ["set-option", "-p", "-t", created, "@pi_sidebar", "1"]);
		this.currentPaneId = created;
		return created;
	}

	// Spawn the per-server ensure-all daemon detached in the tmux server. The CLI's
	// own lock file provides idempotency, so repeated calls are safe.
	// `run-shell -b` runs the command through `/bin/sh -c` without exporting
	// TMUX_PANE (`-t` only selects the view-mode output pane; verified on tmux
	// 3.5a), so session mode prefixes TMUX_PANE=<pane> for `ensure-all --session`.
	// `--all-windows` does not need a pane target.
	ensureAll(): void {
		const command = this.ensureAllCommand();
		const payload = this.config.allSessions
			? command
			: `TMUX_PANE=${shellQuote(this.paneTarget)} ${command}`;
		invoke(this.run, ["run-shell", "-b", payload]);
	}

	stop(): void {
		this.currentPaneId = undefined;
	}

	private ensureAllCommand(): string {
		const tokens = [this.nodePath, this.entryScript, "ensure-all"];
		if (this.storeDir !== undefined) tokens.push("--store", this.storeDir);
		tokens.push("--width", String(this.config.width));
		tokens.push(this.config.allSessions ? "--all-windows" : "--session");
		const exitAfter = this.config.exitWhenEmptySeconds > 0
			? Math.trunc(this.config.exitWhenEmptySeconds)
			: 0;
		tokens.push("--exit-when-empty", String(exitAfter));
		return tokens.map(shellQuote).join(" ");
	}

	private watchCommand(): string {
		const tokens = ["node", this.entryScript, "watch"];
		if (this.storeDir !== undefined) tokens.push("--store", this.storeDir);
		tokens.push(this.config.allSessions ? "--all-sessions" : "--session");
		if (this.config.exitWhenEmptySeconds > 0) {
			tokens.push("--exit-when-empty", String(this.config.exitWhenEmptySeconds));
		}
		tokens.push("--color");
		return tokens.map(shellQuote).join(" ");
	}
}

function invoke(run: TmuxRunner, args: string[]): string {
	try {
		return run(args).trim();
	} catch {
		return "";
	}
}
