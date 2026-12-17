/**
 * pi-panel - panel surfaces for Pi: the tmux sidebar (pane lifecycle, CLI
 * daemon, click/collapse) and the agent-side card publisher.
 *
 * Flow:
 *   Pi lifecycle / pi-status:update / 1 s timer
 *     -> renderLines(ctx, undefined, computeCardWidth(width), {}) from pi-status
 *     -> store card patch (`card: { width, lines }`)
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
 * Commands:
 *   /pi-panel [enable|disable|reload|toggle]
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
import { renderLines, resetRenderConfigCache } from "../pi-status/render.ts";
import {
	STATUS_UPDATE_CHANNEL,
	StatusStore,
	defaultStatusStoreDirectory,
	type CardSnapshot,
	type StatusUpdateEvent,
} from "../pi-status/store.ts";
import { TmuxSidebar, type TmuxSidebarConfig } from "./pane.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

export const CARD_RENDER_INTERVAL_MS = 1000;
export const PANEL_SIDEBAR_WIDTH_MIN = 4;
export const PANEL_SIDEBAR_WIDTH_MAX = 500;

export const PANEL_SUBCOMMANDS = ["enable", "disable", "reload", "toggle"] as const;
export type PanelSubcommand = (typeof PANEL_SUBCOMMANDS)[number];

export function panelCompletions(
	prefix: string,
): Array<{ value: string; label: string }> | null {
	const needle = prefix.trim().toLowerCase();
	const matches = PANEL_SUBCOMMANDS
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

export interface RawStoreConfig {
	directory?: string;
}

export interface RawSidebarConfig {
	enabled?: boolean;
	width?: number;
	allSessions?: boolean;
	exitWhenEmptySeconds?: number;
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
	},
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function toBoolean(value: unknown, fallback: boolean): boolean {
	return typeof value === "boolean" ? value : fallback;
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
	return true;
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

	function publishCardNow(): void {
		if (!active || !store || !activeCtx) return;
		const width = computeCardWidth(cfg.sidebar.width);
		let lines: string[];
		try {
			lines = renderLines(activeCtx, undefined, width, {});
		} catch {
			return;
		}
		if (!Array.isArray(lines)) return;
		const snapshot: CardSnapshot = { width, lines: [...lines] };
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
		if (cfg.sidebar.enabled) ensureSidebarAll();
	}

	function deactivate(): void {
		active = false;
		if (cardTimer !== undefined) {
			clearInterval(cardTimer);
			cardTimer = undefined;
		}
		store?.close();
		store = null;
		// Stop() only forgets the local handle; the pane itself is left running.
		sidebar?.stop();
		sidebar = null;
		activeCtx = null;
	}

	pi.events.on(STATUS_UPDATE_CHANNEL, handleStatusUpdate);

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

	pi.registerCommand("pi-panel", {
		description: "pi-panel: [enable|disable|reload|toggle]",
		getArgumentCompletions: (prefix: string) => panelCompletions(prefix),
		handler: async (args, ctx) => {
			if (!isTuiContext(ctx)) {
				notifyTui(ctx, "pi-panel: unavailable outside the TUI", "warning");
				return;
			}
			const parts = args.trim().split(/\s+/);
			const sub = (parts[0] ?? "").toLowerCase();

			const enable = (label: string): void => {
				setSidebarEnabled(true);
				if (ensureSidebarAll()) notifyTui(ctx, label);
				else notifyTui(ctx, `${label} (tmux unavailable)`, "warning");
			};
			const disable = (label: string): void => {
				setSidebarEnabled(false);
				if (closeAllSidebar()) notifyTui(ctx, label);
				else notifyTui(ctx, `${label} (tmux unavailable)`, "warning");
			};

			if (sub === "enable") {
				enable("pi-panel: sidebar enabled");
				return;
			}
			if (sub === "disable") {
				disable("pi-panel: sidebar disabled");
				return;
			}
			if (sub === "toggle") {
				if (hasAnySidebarPane()) disable("pi-panel: sidebar off");
				else enable("pi-panel: sidebar on");
				return;
			}
			if (sub === "reload") {
				resetRenderConfigCache();
				const reloaded = reloadAllSidebar();
				sidebar?.stop();
				sidebar = null;
				if (reloaded) notifyTui(ctx, "pi-panel: sidebar reloaded");
				else notifyTui(ctx, "pi-panel: sidebar reloaded (tmux unavailable)", "warning");
				return;
			}
			const state = [
				`pi-panel: sidebar enabled=${cfg.sidebar.enabled} panes=${
					hasAnySidebarPane() ? "yes" : "no"
				} width=${cfg.sidebar.width}`,
				"usage: /pi-panel [enable|disable|reload|toggle]",
			].join("\n");
			notifyTui(ctx, state, sub === "" ? "info" : "warning");
		},
	});
}
