/**
 * pi-status - publish each Pi process state to a shared store, then project it
 * onto environment-specific surfaces.
 *
 * Flow:
 *   Pi lifecycle -> shared per-process status store -> pi-status:update
 *     -> tmux sink: aggregate records for this tmux window and update @pi_t
 *     -> statusline sink: read this process record and update ext-status
 *     -> sidebar: tmux pane running sidebar-cli.ts watch (all sessions on the server)
 *
 * Focus is supplied by the standalone pi-focus extension. When a turn settles
 * while unfocused it enters done; the next focus-in event returns it to idle.
 *
 * Only interactive TUI sessions activate. In-process subagent child sessions
 * (hasUI=false, mode="print") are ignored so they cannot clobber the parent's
 * published record.
 *
 * Config precedence (later layers override earlier ones):
 *   ~/.pi/agent/pi-tmux-status.json (legacy)
 *   ~/.pi/agent/pi-status.json
 *   ./config.json
 *   <cwd>/.pi/pi-tmux-status.json (legacy, trusted projects only)
 *   <cwd>/.pi/pi-status.json (trusted projects only)
 *
 * Commands:
 *   /pi-status [reload|on|off|state idle|gen|done|status]
 *   /pi-status:sidebar [enable|disable|reload|toggle]
 */

import {
	CONFIG_DIR_NAME,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countStates, type State } from "./aggregate.ts";
import { TmuxSidebar, type TmuxSidebarConfig } from "./pane.ts";
import {
	STATUS_UPDATE_CHANNEL,
	StatusStore,
	defaultStatusStoreDirectory,
	type AgentUsage,
	type ContextUsage,
	type StatusUpdateEvent,
	type StatuslineSnapshot,
	type WorktreeInfo,
} from "./store.ts";
import { StatuslineStatusSink } from "./statusline.ts";
import { SubagentTracker } from "./subagents.ts";
import { TmuxStatusSink, type TmuxSinkConfig } from "./tmux.ts";
import { detectWorktree } from "./worktree.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));
const FOCUS_CHANNEL = "pi-focus:change";

export const SB_PUBLISH_DEBOUNCE_MS = 200;
export const SIDEBAR_WIDTH_MIN = 4;
export const SIDEBAR_WIDTH_MAX = 500;

export const SIDEBAR_SUBCOMMANDS = ["enable", "disable", "reload", "toggle"] as const;
export type SidebarSubcommand = (typeof SIDEBAR_SUBCOMMANDS)[number];

export function sidebarCompletions(
	prefix: string,
): Array<{ value: string; label: string }> | null {
	const needle = prefix.trim().toLowerCase();
	const matches = SIDEBAR_SUBCOMMANDS
		.filter((word) => word.startsWith(needle))
		.map((word) => ({ value: word, label: word }));
	return matches.length > 0 ? matches : null;
}

export const STATUSLINE_RENDER_CHANNEL = "pi-statusline:render";
export const STATUSLINE_REPLY_CHANNEL_PREFIX = "pi-statusline:render:reply:";
export const STATUSLINE_RENDER_TIMEOUT_MS = 500;
export const STATUSLINE_RENDER_INTERVAL_MS = 1000;

/** Card inner width: `Math.max(8, trunc(sidebarWidth) - 4)` for `| ` and ` |`. */
export function computeStatuslineWidth(sidebarWidth: number): number {
	return Math.max(8, Math.trunc(sidebarWidth) - 4);
}

export interface RawStoreConfig {
	directory?: string;
}

export interface RawStatuslineConfig {
	enabled?: boolean;
	key?: string;
}

export interface RawSidebarConfig {
	enabled?: boolean;
	width?: number;
	allSessions?: boolean;
	exitWhenEmptySeconds?: number;
}

export interface RawTmuxConfig {
	enabled?: boolean;
	idle?: string;
	busy?: string;
	done?: string;
	activeGlyph?: string;
	inactiveGlyph?: string;
	sidebar?: RawSidebarConfig;
}

export interface LegacyTmuxGlyphConfig {
	activeGlyph?: string;
	inactiveGlyph?: string;
}

export interface PiStatusConfig {
	enabled?: boolean;
	store?: RawStoreConfig;
	statusline?: RawStatuslineConfig;
	tmux?: RawTmuxConfig;

	// Legacy flat pi-status/pi-tmux-status fields.
	idle?: string;
	busy?: string;
	done?: string;
	statusKey?: string;
	tmuxGlyph?: LegacyTmuxGlyphConfig;
}

export interface ResolvedTmuxConfig extends TmuxSinkConfig {
	sidebar: TmuxSidebarConfig;
}

export interface ResolvedConfig {
	enabled: boolean;
	store: { directory: string };
	statusline: Required<RawStatuslineConfig>;
	tmux: ResolvedTmuxConfig;
}

export const DEFAULTS: ResolvedConfig = {
	enabled: true,
	store: { directory: defaultStatusStoreDirectory() },
	statusline: {
		enabled: true,
		key: "pi-status",
	},
	tmux: {
		enabled: true,
		idle: "\ue22c",
		busy: "\uf110",
		done: "\uf00c",
		activeGlyph: "\ue795",
		inactiveGlyph: "\uf489",
		sidebar: {
			enabled: true,
			width: 34,
			allSessions: true,
			exitWhenEmptySeconds: 600,
		},
	},
};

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

// The host package is stubbed at runtime and its ExtensionContext type does not
// declare every runtime probe we read; access them structurally.
interface UsageSource {
	sessionManager?: { getBranch?: () => unknown };
	getContextUsage?: unknown;
}

interface UsageSample {
	input?: unknown;
	output?: unknown;
	cacheRead?: unknown;
	cacheWrite?: unknown;
	cost?: { total?: unknown } | null;
}

interface UsageMessage {
	role?: unknown;
	usage?: UsageSample | null;
	cost?: { total?: unknown } | null;
}

interface UsageEntry {
	type?: unknown;
	message?: UsageMessage | null;
}

interface ContextSample {
	tokens?: unknown;
	contextWindow?: unknown;
	percent?: unknown;
}

// store.parseStatusRecord rejects non-finite/negative numbers and prunes the whole
// record, so upstream garbage is coerced to 0 instead of being forwarded.
function toNonNegative(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

export function computeUsage(ctx: ExtensionContext): AgentUsage | undefined {
	const source = ctx as unknown as UsageSource;
	let input = 0;
	let output = 0;
	let cacheRead = 0;
	let cacheWrite = 0;
	let cost = 0;
	try {
		const branch = source.sessionManager?.getBranch?.();
		if (Array.isArray(branch)) {
			for (const raw of branch) {
				if (!raw || typeof raw !== "object") continue;
				const entry = raw as UsageEntry;
				if (entry.type !== "message") continue;
				const message = entry.message;
				if (!message || typeof message !== "object") continue;
				if (message.role !== "assistant") continue;
				const usage = message.usage && typeof message.usage === "object"
					? message.usage
					: {};
				input += toNonNegative(usage.input);
				output += toNonNegative(usage.output);
				cacheRead += toNonNegative(usage.cacheRead);
				cacheWrite += toNonNegative(usage.cacheWrite);
				const messageCost = message.cost && typeof message.cost === "object"
					? message.cost.total
					: undefined;
				const usageCost = usage.cost && typeof usage.cost === "object"
					? usage.cost.total
					: undefined;
				cost += toNonNegative(messageCost ?? usageCost ?? 0);
			}
		}
	} catch {
		// A broken session manager must never break publishing.
	}
	const total = input + output + cacheRead + cacheWrite;
	if (!Number.isFinite(total) || !Number.isFinite(cost)) return undefined;
	if (total === 0 && cost === 0) return undefined;
	return { input, output, cacheRead, cacheWrite, cost, total };
}

export function computeContext(ctx: ExtensionContext): ContextUsage | undefined {
	const source = ctx as unknown as UsageSource;
	let raw: unknown;
	try {
		// Read inside the try so a throwing getter is swallowed too.
		const probe = source.getContextUsage;
		if (typeof probe !== "function") return undefined;
		raw = (probe as () => unknown).call(source);
	} catch {
		return undefined;
	}
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const sample = raw as ContextSample;
	const { tokens, contextWindow, percent } = sample;
	if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) return undefined;
	if (typeof contextWindow !== "number" || !Number.isFinite(contextWindow) || contextWindow <= 0) {
		return undefined;
	}
	if (typeof percent !== "number" || !Number.isFinite(percent) || percent < 0) return undefined;
	return { tokens, window: contextWindow, percent };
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

function tryRead(path: string): PiStatusConfig | null {
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		return parsed && typeof parsed === "object" && !Array.isArray(parsed)
			? (parsed as PiStatusConfig)
			: null;
	} catch {
		return null;
	}
}

export function normalizeConfigLayer(raw: PiStatusConfig): PiStatusConfig {
	return {
		...raw,
		statusline: {
			...(raw.statusKey !== undefined ? { key: raw.statusKey } : {}),
			...raw.statusline,
		},
		tmux: {
			...(raw.idle !== undefined ? { idle: raw.idle } : {}),
			...(raw.busy !== undefined ? { busy: raw.busy } : {}),
			...(raw.done !== undefined ? { done: raw.done } : {}),
			...raw.tmuxGlyph,
			...raw.tmux,
		},
	};
}

export function mergeConfig(base: PiStatusConfig, override: PiStatusConfig | null): PiStatusConfig {
	if (!override) return base;
	const normalized = normalizeConfigLayer(override);
	const baseSidebar = base.tmux?.sidebar;
	const overrideSidebar = normalized.tmux?.sidebar;
	const sidebar = baseSidebar || overrideSidebar
		? { ...(baseSidebar ?? {}), ...(overrideSidebar ?? {}) }
		: undefined;
	return {
		...base,
		...normalized,
		store: { ...base.store, ...normalized.store },
		statusline: { ...base.statusline, ...normalized.statusline },
		tmux: { ...base.tmux, ...normalized.tmux, ...(sidebar ? { sidebar } : {}) },
	};
}

export function resolveConfig(raw: PiStatusConfig): ResolvedConfig {
	const sidebar = raw.tmux?.sidebar;
	return {
		enabled: raw.enabled ?? DEFAULTS.enabled,
		store: {
			directory: raw.store?.directory || DEFAULTS.store.directory,
		},
		statusline: {
			enabled: raw.statusline?.enabled ?? DEFAULTS.statusline.enabled,
			key: raw.statusline?.key ?? raw.statusKey ?? DEFAULTS.statusline.key,
		},
		tmux: {
			enabled: raw.tmux?.enabled ?? DEFAULTS.tmux.enabled,
			idle: raw.tmux?.idle ?? raw.idle ?? DEFAULTS.tmux.idle,
			busy: raw.tmux?.busy ?? raw.busy ?? DEFAULTS.tmux.busy,
			done: raw.tmux?.done ?? raw.done ?? DEFAULTS.tmux.done,
			activeGlyph:
				raw.tmux?.activeGlyph ?? raw.tmuxGlyph?.activeGlyph ?? DEFAULTS.tmux.activeGlyph,
			inactiveGlyph:
				raw.tmux?.inactiveGlyph ?? raw.tmuxGlyph?.inactiveGlyph ?? DEFAULTS.tmux.inactiveGlyph,
			sidebar: {
				enabled: toBoolean(sidebar?.enabled, DEFAULTS.tmux.sidebar.enabled),
				width: toClampedNumber(
					sidebar?.width,
					DEFAULTS.tmux.sidebar.width,
					SIDEBAR_WIDTH_MIN,
					SIDEBAR_WIDTH_MAX,
				),
				allSessions: toBoolean(sidebar?.allSessions, DEFAULTS.tmux.sidebar.allSessions),
				exitWhenEmptySeconds: toClampedNumber(
					sidebar?.exitWhenEmptySeconds,
					DEFAULTS.tmux.sidebar.exitWhenEmptySeconds,
					0,
					Number.MAX_SAFE_INTEGER,
				),
			},
		},
	};
}

function loadConfig(ctx: ExtensionContext): ResolvedConfig {
	let raw: PiStatusConfig = {};
	for (const path of [
		join(getAgentDir(), "pi-tmux-status.json"),
		join(getAgentDir(), "pi-status.json"),
		join(EXT_DIR, "config.json"),
	]) {
		raw = mergeConfig(raw, tryRead(path));
	}
	if (ctx.isProjectTrusted()) {
		for (const path of [
			join(ctx.cwd, CONFIG_DIR_NAME, "pi-tmux-status.json"),
			join(ctx.cwd, CONFIG_DIR_NAME, "pi-status.json"),
		]) {
			raw = mergeConfig(raw, tryRead(path));
		}
	}
	return resolveConfig(raw);
}

// A reply line carrying a newline would corrupt the card rows, so it is rejected
// along with non-string elements and empty line lists.
function toStatuslineReply(data: unknown): string[] | null {
	if (!data || typeof data !== "object" || Array.isArray(data)) return null;
	const lines = (data as { lines?: unknown }).lines;
	if (!Array.isArray(lines) || lines.length === 0) return null;
	for (const line of lines) {
		if (typeof line !== "string") return null;
		if (line.includes("\n") || line.includes("\r")) return null;
	}
	return lines as string[];
}

export default function (pi: ExtensionAPI): void {
	// Every mutable field is per-instance: a second in-process session (e.g. a
	// pi-subagents child) gets its own closure and can never clobber this one.
	let cfg: ResolvedConfig = DEFAULTS;
	let state: State = "idle";
	let sessionId = "";
	let focused = true;
	let focusSeen = false;
	let active = false;
	let store: StatusStore | null = null;
	let tmuxSink: TmuxStatusSink | null = null;
	let statuslineSink: StatuslineStatusSink | null = null;
	let unsubscribeStore: (() => void) | null = null;
	let exitCleanupRegistered = false;
	let sidebar: TmuxSidebar | null = null;
	let tracker: SubagentTracker | null = null;
	let unsubscribeTracker: (() => void) | null = null;
	let publishTimer: ReturnType<typeof setTimeout> | undefined;
	let statuslineTimer: ReturnType<typeof setInterval> | undefined;
	let lastStatusline: StatuslineSnapshot | undefined;
	const pendingStatuslineReplies = new Set<{ finish: () => void }>();
	let cwd: string | undefined;
	let title: string | undefined;
	let worktree: WorktreeInfo | undefined;
	let usage: AgentUsage | undefined;
	let context: ContextUsage | undefined;

	function publishState(): void {
		if (!active || !store || !sessionId) return;
		store.publish({
			sessionId,
			state,
			tmux: tmuxSink?.location,
			...(cwd !== undefined ? { cwd } : {}),
			...(title !== undefined ? { title } : {}),
			...(worktree !== undefined ? { worktree } : {}),
			...(tracker ? { subagents: tracker.snapshot() } : {}),
			...(usage !== undefined ? { usage } : {}),
			...(context !== undefined ? { context } : {}),
			// Carry the last rendered snapshot so a state change never drops `statusline`
			// from the record (store.publish preserves the on-disk one when omitted) and
			// keeps the dedupe in publishStatuslineSnapshot working across publishes.
			...(lastStatusline !== undefined ? { statusline: lastStatusline } : {}),
		});
		requestStatuslineRender();
	}

	function publishStatuslineSnapshot(snapshot: StatuslineSnapshot): void {
		if (!store || !active) return;
		const previous = lastStatusline;
		if (
			previous
			&& previous.width === snapshot.width
			&& previous.lines.length === snapshot.lines.length
			&& previous.lines.every((line, index) => line === snapshot.lines[index])
		) {
			return;
		}
		lastStatusline = snapshot;
		try {
			store.publishStatusline(snapshot);
		} catch {
			// A failed statusline patch must never break state publishing.
		}
	}

	function requestStatuslineRender(): void {
		if (!active || !store) return;
		const width = computeStatuslineWidth(cfg.tmux.sidebar.width);
		const requestId = randomUUID();
		const channel = `${STATUSLINE_REPLY_CHANNEL_PREFIX}${requestId}`;
		const entry = { finish: () => {} };
		let done = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let off: () => void = () => {};
		const finish = (): void => {
			if (done) return;
			done = true;
			if (timer !== undefined) {
				clearTimeout(timer);
				timer = undefined;
			}
			pendingStatuslineReplies.delete(entry);
			try {
				off();
			} catch {
				// Unsubscribing must not break the reply path.
			}
		};
		entry.finish = finish;
		pendingStatuslineReplies.add(entry);
		const unsubscribe = pi.events.on(channel, (data: unknown) => {
			const lines = toStatuslineReply(data);
			finish();
			if (!lines) return;
			publishStatuslineSnapshot({ width, lines });
		});
		off = typeof unsubscribe === "function" ? unsubscribe : () => {};
		timer = setTimeout(finish, STATUSLINE_RENDER_TIMEOUT_MS);
		timer.unref?.();
		try {
			pi.events.emit(STATUSLINE_RENDER_CHANNEL, { requestId, width, variant: "sidebar" });
		} catch {
			finish();
		}
	}

	function schedulePublish(): void {
		if (!active || publishTimer !== undefined) return;
		publishTimer = setTimeout(() => {
			publishTimer = undefined;
			publishState();
		}, SB_PUBLISH_DEBOUNCE_MS);
		publishTimer.unref?.();
	}

	function clearPublishTimer(): void {
		if (publishTimer !== undefined) {
			clearTimeout(publishTimer);
			publishTimer = undefined;
		}
	}

	function setState(next: State): void {
		state = next;
		publishState();
	}

	function handleStatusUpdate(event: unknown): void {
		if (!active || !store) return;
		if (
			event &&
			typeof event === "object" &&
			"directory" in event &&
			(event as StatusUpdateEvent).directory !== store.directory
		) {
			return;
		}
		tmuxSink?.sync();
		statuslineSink?.sync();
	}

	function handleFocusEvent(data: unknown): void {
		if (!data || typeof data !== "object") return;
		const next = (data as { focused?: unknown }).focused;
		if (typeof next !== "boolean") return;
		focusSeen = true;
		focused = next;
		if (focused && state === "done") setState("idle");
	}

	function setSidebarEnabled(enabled: boolean): void {
		cfg = { ...cfg, tmux: { ...cfg.tmux, sidebar: { ...cfg.tmux.sidebar, enabled } } };
		sidebar?.stop();
		sidebar = null;
	}

	// close-all / reload-all / list-panes must work even while auto-open is off,
	// but TmuxSidebar.create() refuses a config with enabled=false.
	function sidebarCommandHandle(): TmuxSidebar | null {
		return TmuxSidebar.create(
			{ ...cfg.tmux.sidebar, enabled: true },
			{ storeDir: cfg.store.directory },
		);
	}

	function ensureSidebarAll(): boolean {
		if (!sidebar) {
			sidebar = TmuxSidebar.create(cfg.tmux.sidebar, { storeDir: cfg.store.directory });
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

	function activate(api: ExtensionAPI, ctx: ExtensionContext): void {
		if (!isTuiContext(ctx)) return;
		if (!cfg.enabled) return;
		state = "idle";
		sessionId = ctx.sessionManager.getSessionId();
		store = new StatusStore(cfg.store.directory);
		tmuxSink = cfg.tmux.enabled ? TmuxStatusSink.create(store, cfg.tmux) : null;
		statuslineSink = cfg.statusline.enabled
			? new StatuslineStatusSink(store, ctx.ui, cfg.statusline.key, sessionId)
			: null;
		tracker = new SubagentTracker(api.events);
		unsubscribeTracker = tracker.onChange(() => schedulePublish());
		tracker.subscribe();

		tmuxSink?.start();
		unsubscribeStore = store.subscribe((event) => {
			api.events.emit(STATUS_UPDATE_CHANNEL, event);
		});
		active = true;
		registerExitCleanup();
		// Never leak usage/context captured by a previous activation.
		usage = undefined;
		context = undefined;
		publishState();
		if (statuslineTimer !== undefined) clearInterval(statuslineTimer);
		statuslineTimer = setInterval(
			() => requestStatuslineRender(),
			STATUSLINE_RENDER_INTERVAL_MS,
		);
		statuslineTimer.unref?.();
		if (cfg.tmux.sidebar.enabled) ensureSidebarAll();
	}

	function deactivate(): void {
		if (!active && !store) return;
		active = false;
		clearPublishTimer();
		if (statuslineTimer !== undefined) {
			clearInterval(statuslineTimer);
			statuslineTimer = undefined;
		}
		// Finish pending statusline replies before the record is removed so no late
		// reply can patch a record that is being deleted.
		for (const entry of [...pendingStatuslineReplies]) entry.finish();
		pendingStatuslineReplies.clear();
		lastStatusline = undefined;
		unsubscribeTracker?.();
		unsubscribeTracker = null;
		tracker?.dispose();
		tracker = null;
		store?.remove();
		// remove() emits synchronously, but active is already false. Pull once more so
		// the surfaces observe the deletion before their resources are torn down.
		tmuxSink?.sync();
		statuslineSink?.sync();
		statuslineSink?.stop();
		tmuxSink?.stop();
		unsubscribeStore?.();
		store?.close();
		unsubscribeStore = null;
		statuslineSink = null;
		tmuxSink = null;
		store = null;
		// Stop() only forgets the local handle; the pane itself is left running.
		sidebar?.stop();
		sidebar = null;
		sessionId = "";
		cwd = undefined;
		title = undefined;
		worktree = undefined;
		usage = undefined;
		context = undefined;
	}

	function captureUsage(ctx: ExtensionContext): void {
		usage = computeUsage(ctx);
		context = computeContext(ctx);
	}

	function captureSessionContext(ctx: ExtensionContext): void {
		if (!active) return;
		cwd = ctx.cwd;
		const name = ctx.sessionManager.getSessionName();
		title = name && name.length > 0 ? name : undefined;
		captureUsage(ctx);
		publishState();
		// git probe can block up to 1.5 s; publish cwd/title first.
		worktree = detectWorktree(ctx.cwd);
		publishState();
	}

	function handleProcessExit(): void {
		exitCleanupRegistered = false;
		deactivate();
	}

	function registerExitCleanup(): void {
		if (exitCleanupRegistered) return;
		process.once("exit", handleProcessExit);
		exitCleanupRegistered = true;
	}

	function unregisterExitCleanup(): void {
		if (!exitCleanupRegistered) return;
		process.off("exit", handleProcessExit);
		exitCleanupRegistered = false;
	}

	pi.events.on(FOCUS_CHANNEL, handleFocusEvent);
	pi.events.on(STATUS_UPDATE_CHANNEL, handleStatusUpdate);

	pi.on("session_start", (_event, ctx) => {
		if (!isTuiContext(ctx)) return;
		if (active) deactivate();
		cfg = loadConfig(ctx);
		activate(pi, ctx);
		captureSessionContext(ctx);
	});

	pi.on("message_end", (_event, ctx) => {
		if (!active) return;
		captureUsage(ctx);
		schedulePublish();
	});

	pi.on("before_provider_request", () => {
		if (active) setState("gen");
	});

	pi.on("agent_settled", () => {
		if (active) setState(focused ? "idle" : "done");
	});

	pi.on("session_shutdown", () => {
		deactivate();
		unregisterExitCleanup();
	});

	pi.registerCommand("pi-status", {
		description: "Pi process status: [reload|on|off|state <s>|status]",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/);
			const sub = (parts[0] ?? "").toLowerCase();
			const tui = isTuiContext(ctx);

			if (sub === "off") {
				if (!tui) {
					notifyTui(ctx, "pi-status: command requires the TUI", "warning");
					return;
				}
				deactivate();
				unregisterExitCleanup();
				cfg = { ...cfg, enabled: false };
				notifyTui(ctx, "pi-status: disabled");
				return;
			}
			if (sub === "on") {
				if (!tui) {
					notifyTui(ctx, "pi-status: command requires the TUI", "warning");
					return;
				}
				deactivate();
				cfg = { ...cfg, enabled: true };
				activate(pi, ctx);
				captureSessionContext(ctx);
				notifyTui(ctx, "pi-status: enabled");
				return;
			}
			if (sub === "state") {
				if (!tui) {
					notifyTui(ctx, "pi-status: command requires the TUI", "warning");
					return;
				}
				const next = (parts[1] ?? "").toLowerCase();
				if (next !== "idle" && next !== "gen" && next !== "done") {
					notifyTui(ctx, "usage: /pi-status state idle|gen|done", "warning");
					return;
				}
				if (!active) {
					cfg = { ...cfg, enabled: true };
					activate(pi, ctx);
					captureSessionContext(ctx);
				}
				setState(next);
				notifyTui(ctx, `pi-status: state -> ${next}`);
				return;
			}
			if (sub === "status") {
				const records = store?.list() ?? [];
				const windowRecords = tmuxSink?.windowRecords() ?? [];
				const counts = countStates(windowRecords.map((record) => record.state));
				const worktreeLabel = worktree
					? `${worktree.name}${worktree.branch ? ` (${worktree.branch})` : ""}`
					: "none";
				const subagentLabel = tracker
					? `${tracker.activeCount()} active / ${tracker.snapshot().length} shown`
					: "inactive";
				const sidebarLabel = `${cfg.tmux.sidebar.enabled ? "enabled" : "disabled"}, pane=${
					sidebar?.paneId ?? "-"
				}, window=${sidebar?.windowId ?? "-"}`;
				notifyTui(
					ctx,
					[
						`active: ${active}`,
						`mode: ${ctx.mode}`,
						`process: ${process.pid}`,
						`session: ${sessionId || "(none)"}`,
						`state: ${state}`,
						`cwd: ${cwd ?? "(none)"}`,
						`title: ${title ?? "(none)"}`,
						`worktree: ${worktreeLabel}`,
						`subagents: ${subagentLabel}`,
						`store: ${store?.directory ?? cfg.store.directory}`,
						`store records: ${records.length}`,
						`tmux: ${tmuxSink?.description() ?? "inactive"}`,
						`window states: idle=${counts.idle}, gen=${counts.gen}, done=${counts.done}`,
						`statusline key: ${cfg.statusline.enabled ? cfg.statusline.key : "disabled"}`,
						`sidebar: ${sidebarLabel}`,
						`focused (via pi-focus): ${focused}`,
						`focus event seen: ${focusSeen}`,
					].join("\n"),
					"info",
				);
				return;
			}

			if (sub === "" || sub === "reload") {
				if (!tui) {
					notifyTui(ctx, "pi-status: reload requires the TUI", "warning");
					return;
				}
				deactivate();
				unregisterExitCleanup();
				cfg = loadConfig(ctx);
				activate(pi, ctx);
				captureSessionContext(ctx);
				notifyTui(ctx, "pi-status: config reloaded");
				return;
			}

			notifyTui(ctx, "usage: /pi-status [reload|on|off|state <s>|status]", "warning");
		},
	});

	pi.registerCommand("pi-status:sidebar", {
		description: "pi-status sidebar: [enable|disable|reload|toggle]",
		getArgumentCompletions: (prefix: string) => sidebarCompletions(prefix),
		handler: async (args, ctx) => {
			if (!isTuiContext(ctx)) {
				notifyTui(ctx, "pi-status: sidebar unavailable outside the TUI", "warning");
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
				enable("pi-status: sidebar enabled");
				return;
			}
			if (sub === "disable") {
				disable("pi-status: sidebar disabled");
				return;
			}
			if (sub === "toggle") {
				if (hasAnySidebarPane()) disable("pi-status: sidebar off");
				else enable("pi-status: sidebar on");
				return;
			}
			if (sub === "reload") {
				if (reloadAllSidebar()) notifyTui(ctx, "pi-status: sidebar reloaded");
				else notifyTui(ctx, "pi-status: sidebar reloaded (tmux unavailable)", "warning");
				return;
			}
			const state = [
				`pi-status: sidebar enabled=${cfg.tmux.sidebar.enabled} panes=${
					hasAnySidebarPane() ? "yes" : "no"
				} width=${cfg.tmux.sidebar.width}`,
				"usage: /pi-status:sidebar [enable|disable|reload|toggle]",
			].join("\n");
			notifyTui(ctx, state, sub === "" ? "info" : "warning");
		},
	});
}
