/**
 * pi-statusline — thin footer shell over the pi-status render library.
 *
 * This extension owns no rendering logic anymore: the render kernel, module
 * catalogue, palette, formatters and timing state live in
 * `../pi-status/render.ts` (`renderLines`). What remains here is the surface:
 *
 *   - install `ctx.ui.setFooter` (TUI only) whose `render(width)` calls
 *     `renderLines(ctx, width, { lines })`
 *   - forward the pi session lifecycle events + `pi-focus:change` to the
 *     pi-status render kernel (timing/tps/task-elapsed + focus state)
 *   - a lines-only shell config (optional): `{ "lines": [...] }`
 *   - web-only plugin config (optional): `pi-web/config.json` (`{ "lines": [...] }`)
 *   - `/pi-statusline [reload|focus]` (+ toggle) and `/pi-statusline:reset`
 *
 * CONFIG (precedence: later overrides earlier)
 *   global     ~/.pi/agent/pi-statusline.json
 *   extension  <ext-dir>/config.json        (next to this file; ships {})
 *   project    <cwd>/.pi/pi-statusline.json  (trusted projects only)
 * Only `lines` is recognized. `modules` and `focus` live in pi-status
 * (`~/.pi/agent/pi-status.json` → `render.{lines,modules,focus}`). When no
 * layer supplies `lines`, pi-status's own `render.lines` / defaults apply.
 *
 * The pi-web plugin has its own config file (`pi-web/config.json`, overridable
 * via PI_STATUSLINE_WEB_CONFIG) that only tunes the web statusline. It uses the
 * same lines-only shell config shape (`{ "lines": LineConfig[] }`), resolved by
 * `resolveShellLines`: effective web rows = plugin config `lines` ?? shell
 * `lines` ?? pi-status render.lines. The TUI footer never reads this file.
 *
 * See config.example.json for the shell config template.
 */

import {
	CONFIG_DIR_NAME,
	getAgentDir,
	type ExtensionAPI,
	type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
	beginTurn,
	finishTurn,
	getRenderState,
	loadRenderConfig,
	noteMessageEnd,
	noteMessageStart,
	noteMessageUpdate,
	noteRequestStart,
	noteThinkingLevel,
	renderLines,
	renderWebCard,
	resetRenderConfigCache,
	resetTiming,
	setRenderFocus,
	subscribeRenderInvalidation,
	type LineConfig,
	type RenderOptions,
} from "../pi-status/render.ts";
import { StatusStore } from "../pi-status/store.ts";
import type { WebCard } from "../pi-status/web-card.ts";
import {
	sanitizeStatuslineWebCard,
	statuslineWebStoreDirectory,
} from "./web-snapshot.ts";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export type { LineConfig, RenderOptions } from "../pi-status/render.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

/** Shell config file name, read from ~/.pi/agent/ and <cwd>/.pi/ (trusted only). */
export const SHELL_CONFIG_NAME = "pi-statusline.json";

// ─── shell config (lines only) ───────────────────────────────────────────────
function isObj(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

function readJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

/**
 * Pure resolver for the shell config layers (global, extension, project).
 * Only `lines` is recognized. A later layer with an array `lines` replaces the
 * earlier one wholesale; non-object layers and non-array `lines` are ignored.
 * Returns `undefined` when no layer supplies lines (→ renderLines falls back to
 * pi-status render.lines / defaults).
 */
export function resolveShellLines(layers: Array<unknown>): LineConfig[] | undefined {
	let lines: LineConfig[] | undefined;
	for (const layer of layers) {
		if (!isObj(layer)) continue;
		if (Array.isArray(layer.lines)) lines = layer.lines as LineConfig[];
	}
	return lines;
}

function loadShellLines(ctx: ExtensionContext): LineConfig[] | undefined {
	try {
		const trusted = ctx.isProjectTrusted() === true;
		return resolveShellLines([
			readJson(join(getAgentDir(), SHELL_CONFIG_NAME)),
			readJson(join(EXT_DIR, "config.json")),
			trusted ? readJson(join(ctx.cwd, CONFIG_DIR_NAME, SHELL_CONFIG_NAME)) : null,
		]);
	} catch {
		return undefined;
	}
}

// ─── pi-web plugin config (web-only) ─────────────────────────────────────────
/** Env override for the pi-web plugin config path (tests / custom layouts). */
export const WEB_CONFIG_ENV = "PI_STATUSLINE_WEB_CONFIG";

function webConfigPath(): string {
	const explicit = process.env[WEB_CONFIG_ENV]?.trim();
	if (explicit) return explicit;
	return join(EXT_DIR, "pi-web", "config.json");
}

/**
 * Web-only lines override from `pi-web/config.json`, using the existing
 * lines-only shell config shape (`resolveShellLines([config])`). Missing,
 * malformed, or lines-less files yield `undefined` (fall back to shell lines /
 * pi-status render.lines).
 */
export function loadWebConfigLines(path: string = webConfigPath()): LineConfig[] | undefined {
	try {
		return resolveShellLines([readJson(path)]);
	} catch {
		return undefined;
	}
}

// ─── shell state ─────────────────────────────────────────────────────────────
let enabled = true;
let requestRender: (() => void) | undefined;
let shellLines: LineConfig[] | undefined;
let webLines: LineConfig[] | undefined;

// ─── pi-web statusline publisher ──────────────────────────────────────────────
// Mirrors the TUI footer as a structured WebCard for the pi-web composer
// status slot. Separate runtime sub-store: tmux sidebar records stay untouched.
const WEB_PUBLISH_INTERVAL_MS = 1000;
let webStore: StatusStore | null = null;
let webContext: ExtensionContext | null = null;
let webTimer: ReturnType<typeof setInterval> | undefined;
let webUnsub: (() => void) | null = null;
let webLastKey = "";
let webExitRegistered = false;

function isWebMode(ctx: ExtensionContext): boolean {
	return ctx.mode === "tui" || ctx.mode === "rpc";
}

function webSessionId(ctx: ExtensionContext): string {
	try {
		const id = (ctx.sessionManager as { getSessionId?: () => unknown }).getSessionId?.();
		if (typeof id === "string" && id.length > 0) return id;
	} catch { /* ignore */ }
	return `pid-${process.pid}`;
}

function webSessionTitle(ctx: ExtensionContext): string | undefined {
	try {
		const name = (ctx.sessionManager as { getSessionName?: () => unknown }).getSessionName?.();
		if (typeof name === "string" && name.length > 0) return name;
	} catch { /* ignore */ }
	return undefined;
}

function resolveWebLines(ctx: ExtensionContext): LineConfig[] | undefined {
	if (webLines !== undefined) return webLines;
	if (shellLines !== undefined) return shellLines;
	try {
		return loadRenderConfig(ctx).lines;
	} catch {
		return undefined;
	}
}

function publishWebNow(): void {
	if (!enabled || !webStore || !webContext || !isWebMode(webContext)) return;
	let card: WebCard;
	try {
		const lines = resolveWebLines(webContext);
		card = sanitizeStatuslineWebCard(renderWebCard(webContext, lines !== undefined ? { lines } : undefined));
	} catch {
		return;
	}
	const sessionId = webSessionId(webContext);
	const title = webSessionTitle(webContext);
	// `getRenderState()` may report the derived `waiting` (main session idle with
	// an in-flight subagent). The record's `state` must stay a primary
	// idle|gen|done value (older readers reject anything else and drop the
	// record), so waiting is published in `renderState` and `state` carries the
	// closest primary value as a placeholder.
	const renderState = getRenderState();
	const state = renderState === "waiting" ? "idle" : renderState;
	const key = JSON.stringify({ sessionId, title, state, renderState, card });
	if (key === webLastKey) return;
	try {
		webStore.publish({
			sessionId,
			state,
			renderState,
			...(webContext.cwd ? { cwd: webContext.cwd } : {}),
			...(title !== undefined ? { title } : {}),
			card: { width: 1, lines: [], web: card },
		});
		webLastKey = key;
	} catch {
		// A failed web snapshot must never break the footer shell.
	}
}

function stopWebPublisher(removeRecord = true): void {
	if (webTimer !== undefined) {
		clearInterval(webTimer);
		webTimer = undefined;
	}
	if (webUnsub !== null) {
		try {
			webUnsub();
		} catch { /* ignore */ }
		webUnsub = null;
	}
	if (webStore !== null) {
		try {
			if (removeRecord) webStore.remove();
		} catch { /* ignore */ }
		try {
			webStore.close();
		} catch { /* ignore */ }
		webStore = null;
	}
	webContext = null;
	webLastKey = "";
}

function handleWebExit(): void {
	stopWebPublisher(true);
}

function startWebPublisher(ctx: ExtensionContext): void {
	stopWebPublisher(true);
	if (!enabled || !isWebMode(ctx)) return;
	let store: StatusStore;
	try {
		store = new StatusStore(statuslineWebStoreDirectory());
	} catch {
		// An unwritable runtime dir must never break the footer shell or the toggle.
		return;
	}
	webContext = ctx;
	webStore = store;
	webLastKey = "";
	try {
		if (!webExitRegistered) {
			webExitRegistered = true;
			process.once("exit", handleWebExit);
		}
		publishWebNow();
		webTimer = setInterval(() => publishWebNow(), WEB_PUBLISH_INTERVAL_MS);
		webTimer.unref?.();
		webUnsub = subscribeRenderInvalidation(() => publishWebNow());
	} catch {
		// Leave no partial publisher state behind (store is already open).
		stopWebPublisher(true);
	}
}

// Focus subscription: the standalone pi-focus extension is the sole DEC 1004
// owner; we only consume its event-bus channel and forward to render.ts.
const FOCUS_CHANNEL = "pi-focus:change";
let focused = true;
let focusSeen = false;

function focusStateMessage(ctx: ExtensionContext): string {
	let focusEnabled = false;
	try {
		focusEnabled = loadRenderConfig(ctx).focus.enabled === true;
	} catch {
		focusEnabled = false;
	}
	const tmux = process.env.TMUX ? " | tmux: needs 'set -g focus-events on'" : "";
	const tracking = focusEnabled ? (focusSeen ? "event seen" : "waiting for event") : "disabled";
	const state = !focusEnabled || focused ? "focused" : "unfocused";
	return `statusline focus: ${state} | via pi-focus (${tracking})${tmux}`;
}

function setupFooter(ctx: ExtensionContext): void {
	ctx.ui.setFooter((tui: any) => {
		const wantRender = (): void => {
			tui.requestRender?.();
		};
		requestRender = wantRender;
		// Branch changes and new extension statuses reach us through the pi-status render
		// kernel (its git watcher + setExternalStatus both call notifyRenderInvalidation).
		const unsubInvalid = subscribeRenderInvalidation(wantRender);
		const opts: RenderOptions | undefined = shellLines ? { lines: shellLines } : undefined;
		return {
			dispose() {
				try {
					unsubInvalid();
				} catch { /* ignore */ }
				if (requestRender === wantRender) requestRender = undefined;
			},
			invalidate() {},
			render(width: number): string[] {
				return renderLines(ctx, width, opts);
			},
		};
	});
}

// ─── extension entrypoint ────────────────────────────────────────────────────
export default function (pi: ExtensionAPI): void {
	enabled = true;
	focused = true;
	focusSeen = false;
	shellLines = undefined;
	webLines = undefined;
	requestRender = undefined;

	// Only tracks the state for the `/pi-statusline focus` message: the kernel focus
	// (setRenderFocus) is maintained by pi-status from the same event, and its
	// invalidation repaints the footer.
	pi.events.on(FOCUS_CHANNEL, (data: unknown) => {
		if (!data || typeof data !== "object") return;
		const next = (data as { focused?: unknown }).focused;
		if (typeof next !== "boolean") return;
		focusSeen = true;
		focused = next;
	});

	// Timing/state/focus events are consumed by pi-status itself (it calls the render
	// kernel's beginTurn/note*/setRender* functions); the shell only repaints when the
	// kernel says something changed (subscribeRenderInvalidation) or the model changes.
	pi.on("model_select", () => {
		requestRender?.();
		publishWebNow();
	});

	pi.on("session_start", (_e, ctx: ExtensionContext) => {
		shellLines = loadShellLines(ctx);
		webLines = loadWebConfigLines();
		if (enabled) {
			if (ctx.mode === "tui") setupFooter(ctx);
			startWebPublisher(ctx);
		} else {
			stopWebPublisher(true);
		}
	});

	pi.on("session_shutdown", () => {
		requestRender = undefined;
		stopWebPublisher(true);
	});

	pi.registerCommand("pi-statusline", {
		description: "Toggle pi-statusline footer (| reload | focus)",
		handler: async (args, ctx) => {
			const sub = args.trim().toLowerCase();
			if (sub === "reload") {
				resetRenderConfigCache();
				shellLines = loadShellLines(ctx);
				webLines = loadWebConfigLines();
				if (enabled) {
					if (ctx.mode === "tui") setupFooter(ctx);
					startWebPublisher(ctx);
				}
				ctx.ui.notify("pi-statusline config reloaded", "info");
				requestRender?.();
				return;
			}
			if (sub === "focus") {
				ctx.ui.notify(focusStateMessage(ctx), "info");
				return;
			}
			enabled = !enabled;
			if (enabled && isWebMode(ctx)) {
				shellLines = loadShellLines(ctx);
				webLines = loadWebConfigLines();
				if (ctx.mode === "tui") setupFooter(ctx);
				startWebPublisher(ctx);
				ctx.ui.notify("statusline enabled", "info");
			} else {
				ctx.ui.setFooter(undefined);
				requestRender = undefined;
				stopWebPublisher(true);
				ctx.ui.notify("statusline disabled (default footer restored)", "info");
			}
		},
	});

	pi.registerCommand("pi-statusline:reset", {
		description: "Reset TTFT/TPS/prefill/decode/task-elapsed history",
		handler: async (_args, ctx) => {
			resetTiming();
			ctx.ui.notify("statusline timing history reset", "info");
			requestRender?.();
			publishWebNow();
		},
	});
}
