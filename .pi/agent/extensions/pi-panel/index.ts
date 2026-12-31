/**
 * pi-panel - panel surfaces for Pi: the tmux sidebar (pane lifecycle, CLI
 * daemon, click/collapse) and the agent-side card publisher.
 *
 * Flow:
 *   Pi lifecycle / pi-status:update / 1 s timer
 *     -> renderLines(ctx, computeCardWidth(width), {}) from pi-status
 *     -> store card patch (`card: { width, lines, web }`); `web` is the
 *        ANSI-free structured model from renderWebCard() for browser UIs
 *   sidebar-cli watches the same store and draws the card in a tmux pane.
 *   session_start (TUI only): if sidebar.enabled, ensure-all daemon via
 *   `tmux run-shell -b` (all windows, --all-sessions per config).
 *
 * Config precedence (later layers override earlier ones):
 *   built-in defaults
 *   ~/.pi/agent/pi-panel.json
 *   ./config.json
 *   <cwd>/.pi/pi-panel.json (trusted projects only)
 *
 * Commands (one entry per panel, registered under the `pi-panel:` namespace):
 *   /pi-panel:sidebar [enable|disable|reload|toggle]
 *   /pi-panel:kanban  [open|board|new|claim|release|done|close|reopen|delete|move|comment|projects|sync|lists|option|migrate]
 *   /kanban           the same kanban command as a top-level alias
 *
 * LLM tool: `kanban` (kanban-tool.ts). The tool and the commands are registered
 * when the extension loads — never inside the TUI-only `session_start` guard —
 * so web/rpc/subagent sessions keep them; each surface checks the context itself.
 */

import {
	CONFIG_DIR_NAME,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderLines, renderWebCard, resetRenderConfigCache, subscribeRenderInvalidation } from "../pi-status/render.ts";
import {
	STATUS_UPDATE_CHANNEL,
	StatusStore,
	defaultStatusStoreDirectory,
	type CardSnapshot,
	type StatusUpdateEvent,
} from "../pi-status/store.ts";
import { TmuxSidebar, type TmuxSidebarConfig } from "./pane.ts";
import { KANBAN_SUBCOMMANDS, runKanbanCommand } from "./kanban-command.ts";
import { registerKanbanTool } from "./kanban-tool.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

export const CARD_RENDER_INTERVAL_MS = 1000;
export const PANEL_SIDEBAR_WIDTH_MIN = 4;
export const PANEL_SIDEBAR_WIDTH_MAX = 500;

export const PANEL_SUBCOMMANDS = ["enable", "disable", "reload", "toggle"] as const;
export type PanelSubcommand = (typeof PANEL_SUBCOMMANDS)[number];

export const PANEL_COMMAND_NAMESPACE = "pi-panel";
export const SIDEBAR_PANEL_ID = "sidebar";
export { KANBAN_SUBCOMMANDS } from "./kanban-command.ts";
export const KANBAN_PANEL_ID = "kanban";
/** The short top-level alias of `/pi-panel:kanban` (`/kanban`). */
export const KANBAN_COMMAND_ALIAS = "kanban";

export interface PanelCompletionItem {
	value: string;
	label: string;
}

export interface PanelState {
	enabled: boolean;
	panes: boolean;
	width: number;
}

/**
 * Result of enable/disable/toggle/reload: `word` is the notice body after
 * "pi-panel:<id>: "; `ok === false` appends " (tmux unavailable)" and warns.
 */
export interface PanelResult {
	word: string;
	ok: boolean;
}

export interface PanelCommandHandlers {
	enable(): PanelResult;
	disable(): PanelResult;
	toggle(): PanelResult;
	reload(): PanelResult;
	state(): PanelState;
}

export interface PanelDefinition {
	id: string;
	description: string;
	completions(prefix: string): PanelCompletionItem[] | null;
	/** the enable|disable|reload|toggle table (the sidebar panel) */
	commands?: PanelCommandHandlers;
	/** the subcommand words handed to `run` (default `PANEL_SUBCOMMANDS`) */
	subcommands?: readonly string[];
	/**
	 * Subcommand handler: a panel that declares `run` is dispatched here instead
	 * of the toggle table, and decides itself what a non-TUI context gets.
	 */
	run?: (sub: string, rest: string, ctx: ExtensionContext) => void | Promise<void>;
}

export interface PanelCommandDef {
	description: string;
	getArgumentCompletions: (prefix: string) => PanelCompletionItem[] | null;
	handler: (args: string, ctx: ExtensionContext) => Promise<void>;
}

export interface PanelRegistrar {
	registerCommand(name: string, def: PanelCommandDef): void;
}

export function panelCommandName(id: string): string {
	return `${PANEL_COMMAND_NAMESPACE}:${id}`;
}

export function panelUsage(id: string, subcommands: readonly string[] = PANEL_SUBCOMMANDS): string {
	return `usage: /${panelCommandName(id)} [${subcommands.join("|")}]`;
}

export function panelCompletions(
	prefix: string,
	subcommands: readonly string[] = PANEL_SUBCOMMANDS,
): Array<{ value: string; label: string }> | null {
	const needle = prefix.trim().toLowerCase();
	const matches = subcommands
		.filter((word) => word.startsWith(needle))
		.map((word) => ({ value: word, label: word }));
	return matches.length > 0 ? matches : null;
}

/** Card inner width: `Math.max(8, trunc(sidebarWidth) - 4)` for `| ` and ` |`. */
export function computeCardWidth(sidebarWidth: number): number {
	if (typeof sidebarWidth !== "number" || !Number.isFinite(sidebarWidth)) return 30;
	return Math.max(8, Math.trunc(sidebarWidth) - 4);
}

export function isTuiContext(ctx: ExtensionContext): boolean {
	return ctx.hasUI && ctx.mode === "tui";
}

function notifyTui(
	ctx: ExtensionContext,
	message: string,
	level: "info" | "warning" = "info",
): void {
	if (ctx.hasUI) ctx.ui.notify(message, level);
}

/** Shared dispatcher for every `pi-panel:<id>` panel command. */
export function dispatchPanelCommand(
	panel: PanelDefinition,
	args: string,
	ctx: ExtensionContext,
): void | Promise<void> {
	if (panel.run) return dispatchPanelRun(panel, args, ctx);
	dispatchTogglePanel(panel, args, ctx);
}

/**
 * enable|disable|reload|toggle panels (the sidebar): TUI-only, and every notice
 * word here is byte-stable (index.test.ts asserts them).
 */
function dispatchTogglePanel(panel: PanelDefinition, args: string, ctx: ExtensionContext): void {
	const prefix = panelCommandName(panel.id);
	const commands = panel.commands;
	if (!commands) {
		notifyTui(ctx, `${prefix}: ${panelUsage(panel.id)}`, "warning");
		return;
	}
	if (!isTuiContext(ctx)) {
		notifyTui(ctx, `${prefix}: unavailable outside the TUI`, "warning");
		return;
	}
	const parts = args.trim().split(/\s+/);
	const sub = (parts[0] ?? "").toLowerCase();
	if (
		sub === "enable" || sub === "disable" || sub === "reload" || sub === "toggle"
	) {
		const result = commands[sub]();
		notifyTui(
			ctx,
			`${prefix}: ${result.word}${result.ok ? "" : " (tmux unavailable)"}`,
			result.ok ? "info" : "warning",
		);
		return;
	}
	const state = commands.state();
	const notice = [
		`${prefix}: enabled=${state.enabled} panes=${state.panes ? "yes" : "no"} width=${state.width}`,
		panelUsage(panel.id),
	].join("\n");
	notifyTui(ctx, notice, sub === "" ? "info" : "warning");
}

/**
 * Subcommand panels (`run`): the first word picks the subcommand and the raw
 * remainder is handed over untouched, so a title or comment keeps its spaces.
 * Unlike the toggle panels this works in every context the panel accepts; the
 * panel's own handler decides what to do with a non-TUI context.
 */
async function dispatchPanelRun(
	panel: PanelDefinition,
	args: string,
	ctx: ExtensionContext,
): Promise<void> {
	const prefix = panelCommandName(panel.id);
	const words = panel.subcommands ?? PANEL_SUBCOMMANDS;
	const trimmed = args.trim();
	const first = trimmed.length === 0 ? "" : trimmed.split(/\s+/)[0];
	const sub = first.toLowerCase();
	if (sub.length === 0 || !words.includes(sub)) {
		notifyTui(ctx, `${prefix}: ${panelUsage(panel.id, words)}`, sub.length === 0 ? "info" : "warning");
		return;
	}
	const rest = trimmed.slice(first.length).trim();
	try {
		await panel.run?.(sub, rest, ctx);
	} catch (error) {
		notifyTui(ctx, `${prefix}: ${error instanceof Error ? error.message : String(error)}`, "warning");
	}
}

/** Registers one `pi-panel:<id>` command per panel with the shared handler. */
export function registerPanels(
	pi: PanelRegistrar,
	panels: readonly PanelDefinition[],
): void {
	for (const panel of panels) {
		pi.registerCommand(panelCommandName(panel.id), {
			description: panel.description,
			getArgumentCompletions: (prefix: string) => panel.completions(prefix),
			handler: async (args: string, ctx: ExtensionContext) => {
				await dispatchPanelCommand(panel, args, ctx);
			},
		});
	}
}

/** Does the host already own a command of that name? (a collision is skipped, never overridden) */
function commandNameTaken(pi: PanelRegistrar, name: string): boolean {
	const getCommands = (pi as { getCommands?: () => Array<{ name?: string }> }).getCommands;
	if (typeof getCommands !== "function") return false;
	try {
		const commands = getCommands.call(pi);
		if (!Array.isArray(commands)) return false;
		return commands.some((command) => command?.name === name || command?.name === `/${name}`);
	} catch {
		return false;
	}
}

/**
 * Register a panel under a second, top-level command name (`/kanban`). It runs
 * the very same dispatcher; an existing command of that name is left alone.
 */
export function registerPanelAlias(
	pi: PanelRegistrar,
	panel: PanelDefinition,
	alias: string,
): boolean {
	if (commandNameTaken(pi, alias)) return false;
	pi.registerCommand(alias, {
		description: panel.description,
		getArgumentCompletions: (prefix: string) => panel.completions(prefix),
		handler: async (args: string, ctx: ExtensionContext) => {
			await dispatchPanelCommand(panel, args, ctx);
		},
	});
	return true;
}

export interface RawStoreConfig {
	directory?: string;
}

export interface RawSidebarConfig {
	enabled?: boolean;
	width?: number;
	allSessions?: boolean;
	exitWhenEmptySeconds?: number;
	renderer?: string;
}

export interface PiPanelConfig {
	enabled?: boolean;
	store?: RawStoreConfig;
	sidebar?: RawSidebarConfig;
}

export interface ResolvedConfig {
	enabled: boolean;
	store: { directory: string };
	sidebar: TmuxSidebarConfig;
}

export const DEFAULTS: ResolvedConfig = {
	enabled: true,
	store: { directory: defaultStatusStoreDirectory() },
	sidebar: {
		enabled: true,
		width: 34,
		allSessions: true,
		exitWhenEmptySeconds: 600,
		renderer: "daemon",
	},
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
}

/** Sidebar rendering mode: only an explicit "local" opts out of the daemon. */
export function toRenderer(value: unknown): "daemon" | "local" {
	return value === "local" ? "local" : "daemon";
}

function toClampedNumber(
	value: unknown,
	fallback: number,
	min: number,
	max: number,
): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	return Math.min(max, Math.max(min, Math.trunc(value)));
}

export function mergeConfig(base: PiPanelConfig, override: PiPanelConfig | null): PiPanelConfig {
	if (!override) return base;
	const baseStore = isPlainObject(base.store) ? base.store : undefined;
	const overrideStore = isPlainObject(override.store) ? override.store : undefined;
	const baseSidebar = isPlainObject(base.sidebar) ? base.sidebar : undefined;
	const overrideSidebar = isPlainObject(override.sidebar) ? override.sidebar : undefined;
	const store = baseStore || overrideStore ? { ...baseStore, ...overrideStore } : undefined;
	const sidebar = baseSidebar || overrideSidebar
		? { ...baseSidebar, ...overrideSidebar }
		: undefined;
	return {
		...base,
		...override,
		...(store !== undefined ? { store } : {}),
		...(sidebar !== undefined ? { sidebar } : {}),
	};
}

export function resolveConfig(raw: PiPanelConfig): ResolvedConfig {
	const store = isPlainObject(raw.store) ? raw.store : undefined;
	const sidebar = isPlainObject(raw.sidebar) ? raw.sidebar : undefined;
	const directory = typeof store?.directory === "string" && store.directory.length > 0
		? store.directory
		: defaultStatusStoreDirectory();
	return {
		enabled: toBoolean(raw.enabled, DEFAULTS.enabled),
		store: { directory },
		sidebar: {
			enabled: toBoolean(sidebar?.enabled, DEFAULTS.sidebar.enabled),
			width: toClampedNumber(
				sidebar?.width,
				DEFAULTS.sidebar.width,
				PANEL_SIDEBAR_WIDTH_MIN,
				PANEL_SIDEBAR_WIDTH_MAX,
			),
			allSessions: toBoolean(sidebar?.allSessions, DEFAULTS.sidebar.allSessions),
			exitWhenEmptySeconds: toClampedNumber(
				sidebar?.exitWhenEmptySeconds,
				DEFAULTS.sidebar.exitWhenEmptySeconds,
				0,
				Number.MAX_SAFE_INTEGER,
			),
			renderer: toRenderer(sidebar?.renderer),
		},
	};
}

function tryRead(path: string): PiPanelConfig | null {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		return isPlainObject(parsed) ? (parsed as PiPanelConfig) : null;
	} catch {
		return null;
	}
}

export function loadConfig(ctx: ExtensionContext): ResolvedConfig {
	let raw: PiPanelConfig = {};
	for (const path of [
		join(getAgentDir(), "pi-panel.json"),
		join(EXT_DIR, "config.json"),
	]) {
		raw = mergeConfig(raw, tryRead(path));
	}
	if (ctx.isProjectTrusted()) {
		raw = mergeConfig(raw, tryRead(join(ctx.cwd, CONFIG_DIR_NAME, "pi-panel.json")));
	}
	return resolveConfig(raw);
}

export function sameCard(a: CardSnapshot | undefined, b: CardSnapshot | undefined): boolean {
	if (a === b) return true;
	if (!a || !b) return false;
	if (a.width !== b.width) return false;
	if (a.lines.length !== b.lines.length) return false;
	for (let index = 0; index < a.lines.length; index += 1) {
		if (a.lines[index] !== b.lines[index]) return false;
	}
	if (a.web === undefined || b.web === undefined) return a.web === b.web;
	return JSON.stringify(a.web) === JSON.stringify(b.web);
}

export default function (pi: ExtensionAPI): void {
	// Every mutable field is per-instance: a second in-process session gets its
	// own closure and can never clobber this one.
	let cfg: ResolvedConfig = DEFAULTS;
	let active = false;
	let activeCtx: ExtensionContext | null = null;
	let store: StatusStore | null = null;
	let sidebar: TmuxSidebar | null = null;
	let cardTimer: ReturnType<typeof setInterval> | undefined;
	let unsubRender: (() => void) | null = null;

	function publishCardNow(): void {
		if (!active || !store || !activeCtx) return;
		const width = computeCardWidth(cfg.sidebar.width);
		let lines: string[];
		try {
			// Branch and extension statuses come from the pi-status render kernel, so the card
			// resolves `footer.branch` + the `ext-status` modules exactly like the footer does.
			lines = renderLines(activeCtx, width, {});
		} catch {
			return;
		}
		if (!Array.isArray(lines)) return;
		let web: CardSnapshot["web"];
		try {
			web = renderWebCard(activeCtx, {});
		} catch {
			web = undefined;
		}
		const snapshot: CardSnapshot = {
			width,
			lines: [...lines],
			...(web !== undefined ? { web } : {}),
		};
		let record;
		try {
			record = store.get(process.pid);
		} catch {
			return;
		}
		// No record yet: pi-status has not published. The timer / next
		// pi-status:update retries.
		if (!record) return;
		if (sameCard(record.card, snapshot)) return;
		try {
			store.publishCard(snapshot);
		} catch {
			// A failed card patch must never break the panel.
		}
	}

	function handleStatusUpdate(event: unknown): void {
		if (!active || !store) return;
		if (!event || typeof event !== "object") return;
		const update = event as StatusUpdateEvent;
		if (update.directory !== store.directory) return;
		if (update.pid !== undefined && update.pid !== process.pid) return;
		publishCardNow();
	}

	function setSidebarEnabled(enabled: boolean): void {
		cfg = { ...cfg, sidebar: { ...cfg.sidebar, enabled } };
		sidebar?.stop();
		sidebar = null;
	}

	// close-all / reload-all / list-panes must work even while auto-open is off,
	// but TmuxSidebar.create() refuses a config with enabled=false.
	function sidebarCommandHandle(): TmuxSidebar | null {
		return TmuxSidebar.create(
			{ ...cfg.sidebar, enabled: true },
			{ storeDir: cfg.store.directory },
		);
	}

	function ensureSidebarAll(): boolean {
		if (!sidebar) {
			sidebar = TmuxSidebar.create(cfg.sidebar, { storeDir: cfg.store.directory });
		}
		if (!sidebar) return false;
		try {
			sidebar.ensureAll();
			return true;
		} catch {
			return false;
		}
	}

	function closeAllSidebar(): boolean {
		const handle = sidebarCommandHandle();
		if (!handle) return false;
		try {
			handle.closeAll();
			sidebar?.stop();
			return true;
		} catch {
			return false;
		}
	}

	function reloadAllSidebar(): boolean {
		const handle = sidebarCommandHandle();
		if (!handle) return false;
		try {
			handle.reloadAll();
			sidebar?.stop();
			return true;
		} catch {
			return false;
		}
	}

	function hasAnySidebarPane(): boolean {
		const handle = sidebarCommandHandle();
		if (!handle) return false;
		try {
			return handle.hasAnyPane();
		} catch {
			return false;
		}
	}

	function activate(ctx: ExtensionContext): void {
		active = true;
		activeCtx = ctx;
		store = new StatusStore(cfg.store.directory);
		publishCardNow();
		cardTimer = setInterval(() => publishCardNow(), CARD_RENDER_INTERVAL_MS);
		cardTimer.unref?.();
		// Animated valueMap frames (pi-status's frame ticker) and state/timing
		// invalidations repaint the card immediately instead of waiting for the
		// 1 s card timer; sameCard() keeps identical snapshots from being written.
		unsubRender = subscribeRenderInvalidation(() => publishCardNow());
		if (cfg.sidebar.enabled) ensureSidebarAll();
	}

	function deactivate(): void {
		active = false;
		if (cardTimer !== undefined) {
			clearInterval(cardTimer);
			cardTimer = undefined;
		}
		if (unsubRender !== null) {
			try {
				unsubRender();
			} catch { /* ignore */ }
			unsubRender = null;
		}
		store?.close();
		store = null;
		// Stop() only forgets the local handle; the pane itself is left running.
		sidebar?.stop();
		sidebar = null;
		activeCtx = null;
	}

	pi.events.on(STATUS_UPDATE_CHANNEL, handleStatusUpdate);

	// The kanban tool is registered when the extension loads, NOT inside the
	// TUI-only `session_start` guard below: web, rpc and subagent sessions get
	// the same tool (it resolves its own config/project per call).
	registerKanbanTool(pi);

	pi.on("session_start", (_event, ctx) => {
		if (!isTuiContext(ctx)) return;
		deactivate();
		cfg = loadConfig(ctx);
		if (!cfg.enabled) return;
		activate(ctx);
	});

	pi.on("session_shutdown", () => {
		deactivate();
	});

	const sidebarPanel: PanelDefinition = {
		id: SIDEBAR_PANEL_ID,
		description: `${panelCommandName(SIDEBAR_PANEL_ID)}: [${PANEL_SUBCOMMANDS.join("|")}]`,
		completions: (prefix: string) => panelCompletions(prefix),
		commands: {
			enable: () => {
				setSidebarEnabled(true);
				return { word: "enabled", ok: ensureSidebarAll() };
			},
			disable: () => {
				setSidebarEnabled(false);
				return { word: "disabled", ok: closeAllSidebar() };
			},
			toggle: () => {
				if (hasAnySidebarPane()) {
					setSidebarEnabled(false);
					return { word: "off", ok: closeAllSidebar() };
				}
				setSidebarEnabled(true);
				return { word: "on", ok: ensureSidebarAll() };
			},
			reload: () => {
				resetRenderConfigCache();
				const ok = reloadAllSidebar();
				sidebar?.stop();
				sidebar = null;
				return { word: "reloaded", ok };
			},
			state: () => ({
				enabled: cfg.sidebar.enabled,
				panes: hasAnySidebarPane(),
				width: cfg.sidebar.width,
			}),
		},
	};
	// The kanban panel takes subcommands instead of the toggle table: its own
	// handler runs in every context (it needs no tmux; `open` falls back to the
	// board text) and uses the human actor for its writes.
	const kanbanPanel: PanelDefinition = {
		id: KANBAN_PANEL_ID,
		description: `${panelCommandName(KANBAN_PANEL_ID)}: [${KANBAN_SUBCOMMANDS.join("|")}]`,
		completions: (prefix: string) => panelCompletions(prefix, KANBAN_SUBCOMMANDS),
		subcommands: KANBAN_SUBCOMMANDS,
		run: (sub: string, rest: string, ctx: ExtensionContext) => runKanbanCommand(sub, rest, ctx),
	};
	registerPanels(pi, [sidebarPanel, kanbanPanel]);
	registerPanelAlias(pi, kanbanPanel, KANBAN_COMMAND_ALIAS);
}
