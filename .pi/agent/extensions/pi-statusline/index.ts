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
	loadRenderConfig,
	noteMessageEnd,
	noteMessageStart,
	noteMessageUpdate,
	noteRequestStart,
	noteThinkingLevel,
	renderLines,
	resetRenderConfigCache,
	resetTiming,
	setRenderFocus,
	subscribeRenderInvalidation,
	type LineConfig,
	type RenderOptions,
} from "../pi-status/render.ts";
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

// ─── shell state ─────────────────────────────────────────────────────────────
let enabled = true;
let requestRender: (() => void) | undefined;
let shellLines: LineConfig[] | undefined;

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
	});

	pi.on("session_start", (_e, ctx: ExtensionContext) => {
		shellLines = loadShellLines(ctx);
		if (enabled && ctx.mode === "tui") setupFooter(ctx);
	});

	pi.on("session_shutdown", () => {
		requestRender = undefined;
	});

	pi.registerCommand("pi-statusline", {
		description: "Toggle pi-statusline footer (| reload | focus)",
		handler: async (args, ctx) => {
			const sub = args.trim().toLowerCase();
			if (sub === "reload") {
				resetRenderConfigCache();
				shellLines = loadShellLines(ctx);
				if (enabled && ctx.mode === "tui") setupFooter(ctx);
				ctx.ui.notify("pi-statusline config reloaded", "info");
				requestRender?.();
				return;
			}
			if (sub === "focus") {
				ctx.ui.notify(focusStateMessage(ctx), "info");
				return;
			}
			enabled = !enabled;
			if (enabled && ctx.mode === "tui") {
				shellLines = loadShellLines(ctx);
				setupFooter(ctx);
				ctx.ui.notify("statusline enabled", "info");
			} else {
				ctx.ui.setFooter(undefined);
				requestRender = undefined;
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
		},
	});
}
