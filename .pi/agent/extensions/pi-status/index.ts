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
 * Command: /pi-status [reload|on|off|state idle|gen|done|status|sidebar [on|off|ensure|all|toggle]]
 */

import {
	CONFIG_DIR_NAME,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { spawnSync } from "node:child_process";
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
const SIDEBAR_CLI_TIMEOUT_MS = 5000;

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
	allWindows?: boolean;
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
			allWindows: true,
			exitWhenEmptySeconds: 600,
		},
	},
};

export function isTuiContext(ctx: ExtensionContext): boolean {
	return ctx.hasUI && ctx.mode === "tui";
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
				allWindows: toBoolean(sidebar?.allWindows, DEFAULTS.tmux.sidebar.allWindows),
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
		});
		// publish() overwrites the record without `statusline`, so the next reply must
		// be able to republish even when the lines did not change.
		lastStatusline = undefined;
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

	function ensureSidebar(): string | null {
		if (!sidebar) {
			sidebar = TmuxSidebar.create(cfg.tmux.sidebar, { storeDir: cfg.store.directory });
		}
		if (!sidebar) return null;
		try {
			return sidebar.ensure();
		} catch {
			return null;
		}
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

	function runSidebarCli(): { status: number | null; stdout: string; stderr: string } {
		const args = [
			join(EXT_DIR, "sidebar-cli.ts"),
			"toggle",
			"--store",
			cfg.store.directory,
			"--width",
			String(cfg.tmux.sidebar.width),
		];
		if (cfg.tmux.sidebar.allSessions) args.push("--all-sessions");
		if (cfg.tmux.sidebar.exitWhenEmptySeconds > 0) {
			args.push("--exit-when-empty", String(cfg.tmux.sidebar.exitWhenEmptySeconds));
		}
		try {
			const result = spawnSync(process.execPath, args, {
				encoding: "utf8",
				timeout: SIDEBAR_CLI_TIMEOUT_MS,
				stdio: ["ignore", "pipe", "pipe"],
			});
			return {
				status: result.status,
				stdout: (result.stdout ?? "").trim(),
				stderr: (result.stderr ?? "").trim(),
			};
		} catch (error) {
			return {
				status: 1,
				stdout: "",
				stderr: error instanceof Error ? error.message : String(error),
			};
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
		if (cfg.tmux.sidebar.enabled) {
			if (cfg.tmux.sidebar.allWindows) ensureSidebarAll();
			else ensureSidebar();
		}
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
		description:
			"Pi process status: [reload|on|off|state <s>|status|sidebar [on|off|ensure|all|toggle]]",
		handler: async (args, ctx) => {
			const notify = (message: string, level: "info" | "warning" = "info"): void => {
				if (ctx.hasUI) ctx.ui.notify(message, level);
			};
			const parts = args.trim().split(/\s+/);
			const sub = (parts[0] ?? "").toLowerCase();
			const tui = isTuiContext(ctx);

			if (sub === "sidebar") {
				if (!tui) {
					notify("pi-status: sidebar unavailable outside the TUI", "warning");
					return;
				}
				const action = (parts[1] ?? "").toLowerCase();
				if (action === "" || action === "ensure") {
					const paneId = ensureSidebar();
					if (paneId) notify(`pi-status: sidebar pane ${paneId}`);
					else notify("pi-status: sidebar unavailable (not in tmux or disabled)", "warning");
					return;
				}
				if (action === "on") {
					cfg = {
						...cfg,
						tmux: { ...cfg.tmux, sidebar: { ...cfg.tmux.sidebar, enabled: true } },
					};
					const paneId = ensureSidebar();
					if (paneId) notify(`pi-status: sidebar enabled (pane ${paneId})`);
					else notify("pi-status: sidebar enabled, pane unavailable (not in tmux)", "warning");
					return;
				}
				if (action === "all") {
					if (ensureSidebarAll()) notify("pi-status: sidebar ensure-all started");
					else notify("pi-status: sidebar unavailable (not in tmux or disabled)", "warning");
					return;
				}
				if (action === "off") {
					sidebar?.stop();
					sidebar = null;
					cfg = {
						...cfg,
						tmux: { ...cfg.tmux, sidebar: { ...cfg.tmux.sidebar, enabled: false } },
					};
					notify("pi-status: sidebar disabled (pane left running)");
					return;
				}
				if (action === "toggle") {
					const result = runSidebarCli();
					if (result.status === 0) {
						if (result.stdout) notify(`pi-status: sidebar pane ${result.stdout}`);
						else if (result.stderr) notify(`pi-status: ${result.stderr}`, "warning");
						else notify("pi-status: sidebar hidden");
					} else {
						notify(
							`pi-status: sidebar toggle failed: ${
								result.stderr || `exit ${result.status}`
							}`,
							"warning",
						);
					}
					return;
				}
				notify("usage: /pi-status sidebar [on|off|ensure|all|toggle]", "warning");
				return;
			}

			if (sub === "off") {
				if (!tui) {
					notify("pi-status: command requires the TUI", "warning");
					return;
				}
				deactivate();
				unregisterExitCleanup();
				cfg = { ...cfg, enabled: false };
				notify("pi-status: disabled");
				return;
			}
			if (sub === "on") {
				if (!tui) {
					notify("pi-status: command requires the TUI", "warning");
					return;
				}
				deactivate();
				cfg = { ...cfg, enabled: true };
				activate(pi, ctx);
				captureSessionContext(ctx);
				notify("pi-status: enabled");
				return;
			}
			if (sub === "state") {
				if (!tui) {
					notify("pi-status: command requires the TUI", "warning");
					return;
				}
				const next = (parts[1] ?? "").toLowerCase();
				if (next !== "idle" && next !== "gen" && next !== "done") {
					notify("usage: /pi-status state idle|gen|done", "warning");
					return;
				}
				if (!active) {
					cfg = { ...cfg, enabled: true };
					activate(pi, ctx);
					captureSessionContext(ctx);
				}
				setState(next);
				notify(`pi-status: state -> ${next}`);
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
				notify(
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

			if (!tui) {
				notify("pi-status: reload requires the TUI", "warning");
				return;
			}
			deactivate();
			unregisterExitCleanup();
			cfg = loadConfig(ctx);
			activate(pi, ctx);
			captureSessionContext(ctx);
			notify("pi-status: config reloaded");
		},
	});
}
