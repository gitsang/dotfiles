import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { sidebarGuardCommands } from "./sidebar-resize.ts";

export interface TmuxSidebarConfig {
	enabled: boolean;
	width: number;
	allSessions: boolean;
	exitWhenEmptySeconds: number;
	renderer: "daemon" | "local";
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
		run: TmuxRunner,
	) {
		this.config = config;
		this.windowId = windowId;
		this.entryScript = entryScript;
		this.storeDir = storeDir;
		this.nodePath = nodePath;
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
			for (const args of sidebarGuardCommands(this.windowId, existing, this.config.width)) {
				invoke(this.run, args);
			}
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
		for (const args of sidebarGuardCommands(this.windowId, created, this.config.width)) {
			invoke(this.run, args);
		}
		this.currentPaneId = created;
		return created;
	}

	// Spawn the per-server ensure-all daemon detached in the tmux server. The CLI's
	// own lock file provides idempotency, so repeated calls are safe.
	// Window scope is always `--all-windows`: every window on the tmux server gets
	// a sidebar, so no pane target (and no `TMUX_PANE=` prefix) is needed.
	// `--all-sessions` / `--session` only carry the display scope that the daemon
	// forwards to each watch pane it spawns.
	ensureAll(): void {
		invoke(this.run, ["run-shell", "-b", this.ensureAllCommand()]);
	}

	// Close every sidebar pane on the tmux server and stop the ensure-all daemon.
	closeAll(): void {
		invoke(this.run, ["run-shell", "-b", this.closeAllCommand()]);
	}

	// Like ensureAll(), after closing every existing sidebar pane and the daemon.
	reloadAll(): void {
		invoke(this.run, ["run-shell", "-b", this.reloadAllCommand()]);
	}

	// Server-wide check: is any pane on this tmux server marked as a sidebar?
	hasAnyPane(): boolean {
		return findSidebarPane(
			invoke(this.run, ["list-panes", "-a", "-F", "#{pane_id}\t#{@pi_sidebar}"]),
		) !== null;
	}

	stop(): void {
		this.currentPaneId = undefined;
	}

	private storeTokens(): string[] {
		return this.storeDir === undefined ? [] : ["--store", this.storeDir];
	}

	private displayScopeTokens(): string[] {
		return [this.config.allSessions ? "--all-sessions" : "--session"];
	}

	private exitAfterTokens(): string[] {
		const exitAfter = this.config.exitWhenEmptySeconds > 0
			? Math.trunc(this.config.exitWhenEmptySeconds)
			: 0;
		return ["--exit-when-empty", String(exitAfter)];
	}

	private widthTokens(): string[] {
		return ["--width", String(this.config.width)];
	}

	// The CLI's --renderer defaults to local, so only the daemon mode is spelled
	// out; `--renderer local` would be redundant (and breaks legacy argv).
	private rendererTokens(): string[] {
		return this.config.renderer === "daemon" ? ["--renderer", "daemon"] : [];
	}

	private cliCommand(subcommand: string, extra: string[]): string {
		return [
			this.nodePath,
			this.entryScript,
			subcommand,
			...this.storeTokens(),
			...extra,
		].map(shellQuote).join(" ");
	}

	private ensureAllCommand(): string {
		return this.cliCommand("ensure-all", [
			...this.widthTokens(),
			"--all-windows",
			...this.displayScopeTokens(),
			...this.exitAfterTokens(),
			...this.rendererTokens(),
		]);
	}

	private closeAllCommand(): string {
		return this.cliCommand("close-all", []);
	}

	private reloadAllCommand(): string {
		return this.cliCommand("reload-all", [
			...this.widthTokens(),
			"--all-windows",
			...this.displayScopeTokens(),
			...this.exitAfterTokens(),
			...this.rendererTokens(),
		]);
	}

	private watchCommand(): string {
		const tokens = ["node", this.entryScript, "watch"];
		if (this.storeDir !== undefined) tokens.push("--store", this.storeDir);
		tokens.push(this.config.allSessions ? "--all-sessions" : "--session");
		if (this.config.exitWhenEmptySeconds > 0) {
			tokens.push("--exit-when-empty", String(this.config.exitWhenEmptySeconds));
		}
		tokens.push("--color");
		tokens.push(...this.rendererTokens());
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
