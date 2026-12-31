/**
 * pi-status - publish each Pi process state to a shared store, then project it
 * onto environment-specific surfaces.
 *
 * Flow:
 *   Pi lifecycle -> shared per-process status store -> pi-status:update
 *     -> tmux sink: aggregate records for this tmux window and update @pi_t
 *
 * Focus is supplied by the standalone pi-focus extension. A running turn is
 * busy (gen); a settled turn enters done; only strong focus evidence from
 * pi-focus (see pi-focus) returns done to idle.
 *
 * Only interactive TUI sessions activate. In-process subagent child sessions
 * (hasUI=false, mode="print") are ignored so they cannot clobber the parent's
 * published record or the shared render kernel state; RPC sessions
 * (mode="rpc", no TUI footer) mirror their kernel render state for the
 * pi-web statusline publisher.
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
 */

import {
	CONFIG_DIR_NAME,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { countStates, deriveRenderState, type RenderState, type State } from "./aggregate.ts";
import {
	STATUS_UPDATE_CHANNEL,
	StatusStore,
	defaultStatusStoreDirectory,
	type AgentUsage,
	type ContextUsage,
	type StatusUpdateEvent,
	type WorktreeInfo,
} from "./store.ts";
import {
	beginTurn,
	finishTurn,
	noteMessageEnd,
	noteMessageStart,
	noteMessageUpdate,
	noteRequestStart,
	noteThinkingLevel,
	resetTiming,
	setRenderFocus,
	setRenderState,
} from "./render.ts";
import { SubagentBusyMonitor, DEFAULT_BUSY_POLL_MS, DEFAULT_BUSY_STALE_MS } from "./subagent-busy.ts";
import { DEFAULT_KEEP_COMPLETED_MS, SubagentTracker } from "./subagents.ts";
import { TmuxStatusSink, type TmuxSinkConfig } from "./tmux.ts";
import { detectWorktree } from "./worktree.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));
const FOCUS_CHANNEL = "pi-focus:change";

export const SB_PUBLISH_DEBOUNCE_MS = 200;

/**
 * Default exit linger for the subagent-busy flag (~1 poll + 200 ms): a
 * sequential workflow's next run starts within a few hundred ms of the
 * previous one finishing, and flipping back to the settled state in between
 * reads as a flicker.
 */
export const DEFAULT_BUSY_EXIT_DELAY_MS = 1200;

export interface RawStoreConfig {
	directory?: string;
}

export interface RawTmuxConfig {
	enabled?: boolean;
	idle?: string;
	busy?: string;
	done?: string;
	activeGlyph?: string;
	inactiveGlyph?: string;
}

export interface LegacyTmuxGlyphConfig {
	activeGlyph?: string;
	inactiveGlyph?: string;
}

interface RawSubagentsConfig {
	/** temp roots scanned for pi-subagents async run status files; empty disables the file source */
	asyncRoots?: string[];
	/** derive the `waiting` render state while this session has a running subagent; default true */
	busyOnRunning?: boolean;
	/** poll interval ms for the subagent busy scan; default 1000 */
	busyPollMs?: number;
	/** once busy, linger this long (ms) before dropping back; 0 disables; default 1200 */
	busyExitDelayMs?: number;
	/** a run whose status has not been updated for this long stops counting as busy; default 15 min */
	busyStaleMs?: number;
	/** how long a finished subagent row stays in the sidebar record (ms); 0 = drop it at once; default 10000 (pi-subagents' widget retention) */
	keepCompletedMs?: number;
}

export interface PiStatusConfig {
	enabled?: boolean;
	store?: RawStoreConfig;
	tmux?: RawTmuxConfig;
	subagents?: RawSubagentsConfig;

	// Legacy flat pi-status/pi-tmux-status fields.
	idle?: string;
	busy?: string;
	done?: string;
	tmuxGlyph?: LegacyTmuxGlyphConfig;
}

export interface ResolvedConfig {
	enabled: boolean;
	store: { directory: string };
	tmux: TmuxSinkConfig;
	subagents: {
		asyncRoots: string[];
		busyOnRunning: boolean;
		busyPollMs: number;
		busyExitDelayMs: number;
		busyStaleMs: number;
		keepCompletedMs: number;
	};
}

export const DEFAULTS: ResolvedConfig = {
	enabled: true,
	store: { directory: defaultStatusStoreDirectory() },
	tmux: {
		enabled: true,
		idle: "\ue22c",
		busy: "\uf110",
		done: "\uf00c",
		activeGlyph: "\ue795",
		inactiveGlyph: "\uf489",
	},
	subagents: {
		asyncRoots: [tmpdir()],
		busyOnRunning: true,
		busyPollMs: DEFAULT_BUSY_POLL_MS,
		busyExitDelayMs: DEFAULT_BUSY_EXIT_DELAY_MS,
		busyStaleMs: DEFAULT_BUSY_STALE_MS,
		keepCompletedMs: DEFAULT_KEEP_COMPLETED_MS,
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function positiveNumberOr(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
}

function nonNegativeNumberOr(value: unknown, fallback: number): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function normalizeConfigLayer(raw: PiStatusConfig): PiStatusConfig {
	const legacy = isPlainObject(raw.tmux) ? raw.tmux : {};
	const glyphs = isPlainObject(raw.tmuxGlyph) ? raw.tmuxGlyph : {};
	const tmux: RawTmuxConfig = {};
	if (typeof legacy.enabled === "boolean") tmux.enabled = legacy.enabled;
	const idle = legacy.idle ?? raw.idle;
	const busy = legacy.busy ?? raw.busy;
	const done = legacy.done ?? raw.done;
	const activeGlyph = legacy.activeGlyph ?? glyphs.activeGlyph;
	const inactiveGlyph = legacy.inactiveGlyph ?? glyphs.inactiveGlyph;
	if (typeof idle === "string") tmux.idle = idle;
	if (typeof busy === "string") tmux.busy = busy;
	if (typeof done === "string") tmux.done = done;
	if (typeof activeGlyph === "string") tmux.activeGlyph = activeGlyph;
	if (typeof inactiveGlyph === "string") tmux.inactiveGlyph = inactiveGlyph;
	return { ...raw, tmux };
}

export function mergeConfig(base: PiStatusConfig, override: PiStatusConfig | null): PiStatusConfig {
	if (!override) return base;
	const normalized = normalizeConfigLayer(override);
	return {
		...base,
		...normalized,
		store: { ...base.store, ...normalized.store },
		tmux: { ...base.tmux, ...normalized.tmux },
		subagents: { ...base.subagents, ...normalized.subagents },
	};
}

export function resolveConfig(raw: PiStatusConfig): ResolvedConfig {
	const rawAsyncRoots = raw.subagents?.asyncRoots;
	const asyncRoots = Array.isArray(rawAsyncRoots)
		? rawAsyncRoots.filter((root): root is string => typeof root === "string" && root.length > 0)
		: DEFAULTS.subagents.asyncRoots;
	const busyPollMs = raw.subagents?.busyPollMs;
	const busyExitDelayMs = raw.subagents?.busyExitDelayMs;
	const busyStaleMs = raw.subagents?.busyStaleMs;
	const keepCompletedMs = raw.subagents?.keepCompletedMs;
	return {
		enabled: raw.enabled ?? DEFAULTS.enabled,
		store: {
			directory: raw.store?.directory || DEFAULTS.store.directory,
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
		},
		subagents: {
			asyncRoots,
			busyOnRunning:
				typeof raw.subagents?.busyOnRunning === "boolean"
					? raw.subagents.busyOnRunning
					: DEFAULTS.subagents.busyOnRunning,
			busyPollMs: positiveNumberOr(busyPollMs, DEFAULTS.subagents.busyPollMs),
			busyExitDelayMs: nonNegativeNumberOr(busyExitDelayMs, DEFAULTS.subagents.busyExitDelayMs),
			busyStaleMs: positiveNumberOr(busyStaleMs, DEFAULTS.subagents.busyStaleMs),
			keepCompletedMs: nonNegativeNumberOr(keepCompletedMs, DEFAULTS.subagents.keepCompletedMs),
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
	let unsubscribeStore: (() => void) | null = null;
	let exitCleanupRegistered = false;
	let tracker: SubagentTracker | null = null;
	let unsubscribeTracker: (() => void) | null = null;
	let busyMonitor: SubagentBusyMonitor | null = null;
	let subagentBusy = false;
	let publishTimer: ReturnType<typeof setTimeout> | undefined;
	let cwd: string | undefined;
	let title: string | undefined;
	let worktree: WorktreeInfo | undefined;
	let usage: AgentUsage | undefined;
	let context: ContextUsage | undefined;

	function publishState(renderState: RenderState = effectiveRenderState()): void {
		if (!active || !store || !sessionId) return;
		store.publish({
			sessionId,
			state,
			renderState,
			tmux: tmuxSink?.location,
			...(cwd !== undefined ? { cwd } : {}),
			...(title !== undefined ? { title } : {}),
			...(worktree !== undefined ? { worktree } : {}),
			...(tracker ? { subagents: tracker.snapshot() } : {}),
			...(usage !== undefined ? { usage } : {}),
			...(context !== undefined ? { context } : {}),
		});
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

	/**
	 * The state every surface draws — the single rule lives in
	 * `aggregate.ts:deriveRenderState`. `state` itself never becomes `waiting`:
	 * the store record keeps the idle|gen|done vocabulary and carries the drawn
	 * value in its optional `renderState` field.
	 */
	function effectiveRenderState(): RenderState {
		return deriveRenderState(state, subagentBusy);
	}

	/**
	 * Push the ONE derived state to both consumers of it: the render kernel (the
	 * footer and the sidebar card's piState module) and the published record
	 * (`renderState`). Computing it once and writing both from that value is what
	 * keeps the card body and its state dot from ever showing different things.
	 */
	function applyRenderState(renderState: RenderState): void {
		setRenderState(renderState);
		publishState(renderState);
	}

	function setState(next: State): void {
		state = next;
		// Mirror into the render kernel's built-in `state` source so the footer
		// and the sidebar card see idle/gen/done (and any valueMap animation).
		applyRenderState(effectiveRenderState());
	}

	function setSubagentBusy(next: boolean): void {
		if (next === subagentBusy) return;
		subagentBusy = next;
		// Mirror the derived state into the published record too, so every
		// surface that reads the store (pi-panel sidebar/pi-web, tmux marker
		// consumers, /pi-status status) flips with the icon. Flips are rare.
		applyRenderState(effectiveRenderState());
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
	}

	function handleFocusEvent(data: unknown): void {
		if (!data || typeof data !== "object") return;
		const next = (data as { focused?: unknown }).focused;
		if (typeof next !== "boolean") return;
		focusSeen = true;
		focused = next;
		setRenderFocus(focused);
		if (focused && state === "done") setState("idle");
	}

	function activate(api: ExtensionAPI, ctx: ExtensionContext): void {
		if (!isTuiContext(ctx)) return;
		if (!cfg.enabled) return;
		setState("idle");
		sessionId = ctx.sessionManager.getSessionId();
		store = new StatusStore(cfg.store.directory);
		tmuxSink = cfg.tmux.enabled ? TmuxStatusSink.create(store, cfg.tmux) : null;
		tracker = new SubagentTracker(api.events, {
			// Tool-call fallback source via pi core events; async run files from
			// the configured temp roots (machine-wide pi-subagents scopes by default).
			coreEvents: {
				on: (event, handler) => api.on(event as never, handler as never),
			},
			...(cfg.subagents.asyncRoots.length > 0 ? { asyncRoots: cfg.subagents.asyncRoots } : {}),
			sessionId: ctx.sessionManager.getSessionFile?.() ?? undefined,
			// Same retention window as the pi-subagents TUI widget's job list, so
			// the sidebar's subagent section shows the set the TUI shows.
			keepCompletedMs: cfg.subagents.keepCompletedMs,
		});
		// Tracker changes are the earliest signal a subagent started or ended, so
		// refresh the busy scan right away instead of waiting out the poll.
		unsubscribeTracker = tracker.onChange(() => {
			busyMonitor?.refresh();
			schedulePublish();
		});
		tracker.subscribe();
		// Busy icon source: same async run files (and the same fail-closed session
		// filter), evaluated with liveness so a dead or abandoned run cannot stick.
		if (cfg.subagents.busyOnRunning && cfg.subagents.asyncRoots.length > 0) {
			busyMonitor = new SubagentBusyMonitor({
				roots: cfg.subagents.asyncRoots,
				sessionFile: ctx.sessionManager.getSessionFile?.() ?? undefined,
				pollMs: cfg.subagents.busyPollMs,
				staleMs: cfg.subagents.busyStaleMs,
				exitDelayMs: cfg.subagents.busyExitDelayMs,
			});
			busyMonitor.onChange((busy) => setSubagentBusy(busy));
			busyMonitor.start();
		}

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
	}

	function deactivate(): void {
		if (!active && !store) return;
		active = false;
		clearPublishTimer();
		unsubscribeTracker?.();
		unsubscribeTracker = null;
		tracker?.dispose();
		tracker = null;
		busyMonitor?.dispose();
		busyMonitor = null;
		subagentBusy = false;
		store?.remove();
		// remove() emits synchronously, but active is already false. Pull once more so
		// the surfaces observe the deletion before their resources are torn down.
		tmuxSink?.sync();
		tmuxSink?.stop();
		unsubscribeStore?.();
		store?.close();
		unsubscribeStore = null;
		tmuxSink = null;
		store = null;
		sessionId = "";
		setRenderState("idle");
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
		resetTiming();
		if (!isTuiContext(ctx)) {
			// RPC sessions (pi-web) have no TUI footer, so mirror their kernel
			// state for the web statusline publisher. Print/headless child
			// sessions must not touch the shared kernel state.
			if (ctx.mode === "rpc") setRenderState("idle");
			return;
		}
		if (active) deactivate();
		cfg = loadConfig(ctx);
		activate(pi, ctx);
		captureSessionContext(ctx);
	});

	// Every rename path (/name, pi.setSessionName, pi-title auto-name, pi-bot,
	// pi-telecom, the pi-web rename) lands here. `title` is only captured on
	// session_start and on /pi-status on|state|reload, so without this handler
	// `record.title` froze at the startup name while the card body (re-rendered
	// from the live session every second) followed the rename.
	pi.on("session_info_changed", (event, ctx) => {
		if (!active) return;
		// The host normalizes the name and sends `undefined` when it is cleared;
		// an event that omits the field falls back to the live session manager.
		const raw =
			typeof event === "object" && event !== null && "name" in event
				? event.name
				: ctx?.sessionManager?.getSessionName?.();
		title = raw && raw.length > 0 ? raw : undefined;
		publishState();
	});

	// Session lifecycle -> pi-status render kernel. The kernel's timing (ttft / tps /
	// elapsed) and state source are fed here, from the extension that owns the status
	// data, so the footer shell and the sidebar card only render.
	pi.on("agent_start", (_event, ctx) => {
		beginTurn();
		if (active) setState("gen");
		else if (ctx.mode === "rpc") setRenderState("gen");
	});

	pi.on("before_provider_request", () => {
		noteRequestStart();
		if (active) setState("gen");
	});

	pi.on("message_start", () => {
		noteMessageStart();
	});

	pi.on("message_update", (event) => {
		noteMessageUpdate(event);
	});

	pi.on("message_end", (event, ctx) => {
		noteMessageEnd(event);
		if (!active) return;
		captureUsage(ctx);
		schedulePublish();
	});

	pi.on("thinking_level_select", () => {
		noteThinkingLevel();
	});

	pi.on("agent_settled", (_event, ctx) => {
		finishTurn();
		if (!active) {
			if (ctx.mode === "rpc") setRenderState("done");
			return;
		}
		// Re-scan before publishing `done`: when the subagent already finished
		// this settles straight to done instead of writing one waiting frame in
		// between (exit linger keeps reading busy when it only just ended).
		busyMonitor?.refresh();
		// A settled turn is done until the user shows attention (pi-focus
		// rebroadcasts every attention signal; handleFocusEvent clears done).
		setState("done");
	});

	pi.on("session_shutdown", (_event, ctx) => {
		const wasActive = active;
		resetTiming();
		deactivate();
		// deactivate() already resets the kernel state for an active TUI session;
		// RPC sessions have no store activation, so reset their mirrored state here.
		if (wasActive || ctx.mode === "rpc") setRenderState("idle");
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
				notifyTui(
					ctx,
					[
						`active: ${active}`,
						`mode: ${ctx.mode}`,
						`process: ${process.pid}`,
						`session: ${sessionId || "(none)"}`,
						`state: ${state}`,
						`renderState: ${effectiveRenderState()}`,
						`cwd: ${cwd ?? "(none)"}`,
						`title: ${title ?? "(none)"}`,
						`worktree: ${worktreeLabel}`,
						`subagents: ${subagentLabel}`,
						`subagent busy: ${subagentBusy}`,
						`store: ${store?.directory ?? cfg.store.directory}`,
						`store records: ${records.length}`,
						`tmux: ${tmuxSink?.description() ?? "inactive"}`,
						`window states: idle=${counts.idle}, gen=${counts.gen}, done=${counts.done}`,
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
}
