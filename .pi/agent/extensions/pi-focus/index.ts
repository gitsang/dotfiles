/**
 * pi-focus — the single focus-reporting owner for pi extensions.
 *
 * Focus is evidence-driven: the user is considered present when *strong*
 * evidence arrives, i.e. something only a human operating this pane produces:
 *
 *   - ordinary keyboard / paste input delivered to this pane (terminal-
 *     generated replies such as device attributes, cursor position reports and
 *     color reports are not user actions and are filtered out)
 *   - mouse events delivered to this pane (wheel / clicks, when a mode reports
 *     them here)
 *   - an interactive prompt submission (`input` with source "interactive") or a
 *     `!` command (`user_bash`) - covers sequences that never reach the raw
 *     input listener
 *   - DEC 1004 ESC[I (focused), when the terminal reports it
 *
 * Explicit blur is only DEC 1004's ESC[O (unfocused), and it only clears the
 * *terminal* evidence. tmux pane/window state is deliberately not used: it
 * changes for reasons unrelated to this process (other clients, scripts, other
 * agents).
 *
 * A second evidence source is the pi-web browser UI: the pi-web extension
 * forwards daemon `web_focus` notifications on channel "pi-focus:web" (payload
 * `{ focused: boolean, sessionId?: string }`). Terminal and web evidence are
 * tracked independently and composed with OR, so a blur only clears its own
 * source; when the other source still reports focus the composite state stays
 * focused and nothing is broadcast. Web evidence is ignored unless this
 * extension is active (TUI) and, when both ids are known, the payload carries
 * this session's id.
 *
 * Focus-in evidence is rebroadcast on every occurrence (not only on state
 * changes) so listeners can react to each sign of attention, e.g. clearing a
 * "done" marker.
 *
 * Broadcast channel:
 *
 *   channel: "pi-focus:change"
 *   payload: { focused: boolean }
 *
 * Web evidence input channel (from the pi-web extension):
 *
 *   channel: "pi-focus:web"
 *   payload: { focused: boolean, sessionId?: string }
 *
 * Other extensions subscribe through pi.events and must not enable or consume
 * DEC 1004 themselves. Inside tmux, `set -g focus-events on` is required for
 * pane/window focus changes to be forwarded to the active application.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import * as piTui from "@earendil-works/pi-tui";

const FOCUS_CHANNEL = "pi-focus:change";
const WEB_EVIDENCE_CHANNEL = "pi-focus:web";

const FOCUS_IN = "\x1b[I";
const FOCUS_OUT = "\x1b[O";

// Terminal-generated replies share stdin with user input but are not actions.
// OSC/DCS/APC/PM strings, CSI private-mode replies (device attributes, kitty
// flags, DECRPM reports), and cursor position reports (CSI row;col R).
function isTerminalReply(data: string): boolean {
	if (!data.startsWith("\x1b")) return false;
	if (/^\x1b(?:\]|P|_|\^)/.test(data)) return true;
	if (/^\x1b\[[?>][\x20-\x3f]*[\x40-\x7e]/.test(data)) return true;
	if (/^\x1b\[\d+;\d+R$/.test(data)) return true;
	return false;
}

let active = false;
// Terminal evidence (DEC 1004 + stdin) and web evidence (pi-web) are tracked
// separately; a blur only clears its own source.
let termFocused = true;
let webFocused = false;
/** This session's id, used to reject web evidence addressed to another session. */
let sessionId: string | null = null;
let inputUnsub: (() => void) | null = null;
let piUnsubs: Array<() => void> = [];

const isFocused = (): boolean => termFocused || webFocused;

function write1004(enable: boolean): void {
	try { process.stdout.write(enable ? "\x1b[?1004h" : "\x1b[?1004l"); } catch { /* ignore */ }
}

function syncTerminalFocused(next: boolean): void {
	try {
		// pi-tui exports this in current builds; guard for older cached modules
		// so an outdated running process can still reload without crashing.
		const set = (piTui as unknown as { setTerminalFocused?: (focused: boolean) => void }).setTerminalFocused;
		set?.(next);
	} catch { /* ignore */ }
}

function stop(): void {
	if (inputUnsub) {
		inputUnsub();
		inputUnsub = null;
	}
	for (const unsubscribe of piUnsubs) {
		try { unsubscribe(); } catch { /* ignore */ }
	}
	piUnsubs = [];
	if (active) write1004(false);
	active = false;
	webFocused = false;
	sessionId = null;
	// Reset the TUI cursor to the focused state when the session/listener stops.
	syncTerminalFocused(true);
}

function readSessionId(ctx: ExtensionContext): string | null {
	try {
		const manager = (ctx as unknown as { sessionManager?: { getSessionId?: () => unknown } }).sessionManager;
		const id = manager?.getSessionId?.();
		return typeof id === "string" && id.length > 0 ? id : null;
	} catch {
		return null;
	}
}

export default function (pi: ExtensionAPI): void {
	const emitFocus = (): void => {
		pi.events.emit(FOCUS_CHANNEL, { focused: isFocused() });
	};

	// Strong evidence that the user is attending this pane: always broadcast,
	// even when `focused` was already true, so listeners see every sign of
	// attention.
	const attend = (): void => {
		if (!active) return;
		termFocused = true;
		syncTerminalFocused(true);
		emitFocus();
	};

	// DEC 1004 focus-out: clears only the terminal evidence. Silent when web
	// evidence keeps the composite state focused.
	const blurTerminal = (): void => {
		if (!active) return;
		if (!termFocused) return;
		termFocused = false;
		syncTerminalFocused(false);
		if (!webFocused) emitFocus();
	};

	// Web evidence (pi-web): attention on this session in the browser. Always
	// rebroadcast, so re-clicking the same session clears a `done` marker again.
	// The terminal TUI focus state is deliberately left untouched.
	const focusFromWeb = (): void => {
		if (!active) return;
		webFocused = true;
		emitFocus();
	};

	// The browser moved away from this session: clears only the web evidence;
	// silent while terminal evidence keeps the composite state focused.
	const blurFromWeb = (): void => {
		if (!active) return;
		if (!webFocused) return;
		webFocused = false;
		if (!termFocused) emitFocus();
	};

	const handleWebEvidence = (data: unknown): void => {
		if (!active) return;
		if (typeof data !== "object" || data === null) return;
		const focus = (data as { focused?: unknown }).focused;
		if (typeof focus !== "boolean") return;
		const id = (data as { sessionId?: unknown }).sessionId;
		if (typeof id === "string" && id.length > 0 && sessionId && id !== sessionId) return;
		if (focus) focusFromWeb();
		else blurFromWeb();
	};

	try {
		// Auto-unsubscribed by the loader when this extension is invalidated.
		pi.events?.on?.(WEB_EVIDENCE_CHANNEL, handleWebEvidence);
	} catch { /* ignore */ }

	const start = (ctx: ExtensionContext): void => {
		stop();
		termFocused = true; // no evidence yet; DEC 1004 only reports changes.
		webFocused = false;
		sessionId = readSessionId(ctx);
		syncTerminalFocused(true);
		active = ctx.mode === "tui";
		if (!active) return;

		inputUnsub = ctx.ui.onTerminalInput((data: string) => {
			if (data === FOCUS_IN) {
				attend();
				return { consume: true };
			}
			if (data === FOCUS_OUT) {
				blurTerminal();
				return { consume: true };
			}
			// Any other input reaching this pane's stdin (keys, paste, mouse)
			// is a human action; terminal replies are not. Never consume it.
			if (data.length > 0 && !isTerminalReply(data)) attend();
			return undefined;
		});

		// Prompts submitted from the interactive editor and `!` commands prove
		// the user is here even if the raw bytes were consumed upstream.
		piUnsubs.push(pi.on("input", (event) => {
			if (event?.source === "interactive") attend();
		}));
		piUnsubs.push(pi.on("user_bash", () => {
			attend();
		}));

		write1004(true);
		emitFocus();
	};

	pi.on("session_start", (_event, ctx) => start(ctx));
	pi.on("session_shutdown", () => stop());

	pi.registerCommand("pi-focus", {
		description: "Show the shared focus-listener state",
		handler: async (_args, ctx) => {
			const tmux = process.env.TMUX ? "tmux focus-events must be on" : "not in tmux";
			ctx.ui.notify(
				[
					`active: ${active}`,
					`focused: ${isFocused()}`,
					`terminal: ${termFocused} (DEC 1004 + stdin)`,
					`web: ${webFocused} (${WEB_EVIDENCE_CHANNEL})`,
					`channel: ${FOCUS_CHANNEL}`,
					`${tmux}`,
				].join("\n"),
				"info",
			);
		},
	});
}
