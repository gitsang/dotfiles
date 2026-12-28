/**
 * Node viewer (daemon client) for the pi-panel sidebar daemon.
 *
 * A thin terminal painter: it connects to the sidebar daemon's Unix domain
 * socket, sends a `hello`, and paints the frames the daemon pushes (absolute
 * positioning + row diffs via `paintDiff`). All rendering, store reads and
 * collapsed-state ownership live in the daemon; the viewer only does local
 * focus selection, local scrolling, mouse hit dispatch and stale/freeze
 * handling.
 *
 * Wire behaviour mirrors `sidebar-painter.go` (the Go painter). If the daemon
 * cannot be reached within `connectTimeoutMs` and `fallbackOnTimeout` is set,
 * the viewer returns `VIEWER_FALLBACK_EXIT` after restoring the terminal so
 * the caller can fall back to the legacy local watch loop.
 *
 * No runtime import of `sidebar-cli.ts` here (it imports this viewer's
 * callers): `CliOptions`/`CliStream`/`CliStdin` are type-only imports.
 */
import { connect } from "node:net";
import type { Socket } from "node:net";
import type { CliOptions, CliStdin, CliStream } from "./sidebar-cli.ts";
import { feedMouseInput, findHit, invokeTmux, jumpToHit } from "./sidebar-input.ts";
import type { MouseInputState, TmuxRunner } from "./sidebar-input.ts";
import { ROW_TAIL, paintDiff } from "./sidebar-paint.ts";
import { SIDEBAR_PROTO, decodeMessages, encodeMessage } from "./sidebar-protocol.ts";
import type {
	SidebarClientHello,
	SidebarClientMessage,
	SidebarDaemonFrame,
	SidebarDaemonMessage,
} from "./sidebar-protocol.ts";

/** Exit code signalling "could not reach the daemon in time; fall back to legacy watch". */
export const VIEWER_FALLBACK_EXIT = 3;

export const SIDEBAR_CONNECTING_LINE = "\x1b[2m… connecting\x1b[0m";
export const SIDEBAR_STALE_LINE = "\x1b[2m… stale\x1b[0m";

/** Cap on the unterminated NDJSON line remainder kept between socket chunks. */
export const SIDEBAR_MAX_LINE_BUFFER = 8 * 1024 * 1024;
export const DEFAULT_RECONNECT_BASE_MS = 500;
export const DEFAULT_RECONNECT_MAX_MS = 5000;
export const DEFAULT_CONNECT_TIMEOUT_MS = 2000;

/** Lines moved per mouse-wheel notch. */
const SCROLL_STEP = 3;
/** Cadence of the --exit-when-empty check while frames are idle. */
const EMPTY_CHECK_MS = 500;

export interface DaemonViewerContext {
	options: CliOptions;
	env: NodeJS.ProcessEnv;
	run: TmuxRunner;
	stdout: CliStream;
	stdin: CliStdin;
	now: () => number;
	serverId: string | undefined;
	selfPaneId: string | undefined;
	hostWindowId: string | undefined;
	color: boolean;
	mouse: boolean;
	resolveRows: () => number;
	resolveWidth: () => number;
	socketPath: string;
	/**
	 * When true: if no `hello_ok`/frame arrives within `connectTimeoutMs` of
	 * start, stop and return `VIEWER_FALLBACK_EXIT` (terminal restored) so the
	 * caller can fall back to the legacy watch loop. When false/omitted the
	 * viewer keeps retrying forever.
	 */
	fallbackOnTimeout?: boolean;
	/** Default 2000 ms. */
	connectTimeoutMs?: number;
	/** Default 500 ms. */
	reconnectBaseMs?: number;
	/** Default 5000 ms. */
	reconnectMaxMs?: number;
}

function writeStream(stream: CliStream, text: string): void {
	try {
		stream.write(text);
	} catch {
		// Output stream closed (e.g. the pane was killed); nothing else to do.
	}
}

function decodeChunk(chunk: Buffer | string): string {
	if (typeof chunk === "string") return chunk;
	if (Buffer.isBuffer(chunk)) return chunk.toString("utf8");
	return String(chunk);
}

/** Resolve the viewer's tmux session id once, before the first hello. */
function resolveSessionId(ctx: DaemonViewerContext): string | undefined {
	const paneId = ctx.selfPaneId ?? ctx.env.TMUX_PANE;
	if (paneId === undefined || paneId.length === 0) return undefined;
	const sessionId = invokeTmux(ctx.run, [
		"display-message",
		"-p",
		"-t",
		paneId,
		"#{session_id}",
	]);
	return sessionId.length > 0 ? sessionId : undefined;
}

export async function runDaemonViewer(ctx: DaemonViewerContext): Promise<number> {
	const { options, stdout, stdin, now } = ctx;
	const mouse = ctx.mouse;
	const reconnectBaseMs = ctx.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
	const reconnectMaxMs = Math.max(reconnectBaseMs, ctx.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS);
	const connectTimeoutMs = ctx.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
	const exitWhenEmptyMs =
		options.exitWhenEmptySeconds > 0 ? options.exitWhenEmptySeconds * 1000 : 0;
	const sessionId = options.allSessions ? undefined : resolveSessionId(ctx);

	let stop = false;
	let resolveDone: (code: number) => void = () => {};
	const done = new Promise<number>((resolve) => {
		resolveDone = resolve;
	});
	const finish = (code: number): void => {
		if (stop) return;
		stop = true;
		resolveDone(code);
	};

	let rows = ctx.resolveRows();
	let currentWidth = ctx.resolveWidth();
	let frame: SidebarDaemonFrame | null = null;
	let scrollOffset = 0;
	let lastPaintedLines: string[] = [];
	let stale = false;
	let helloDone = false;
	let emptySince: number | null = null;

	let socket: Socket | null = null;
	let buffer = "";
	let backoffMs = reconnectBaseMs;
	let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	let connectTimeoutTimer: ReturnType<typeof setTimeout> | null = null;
	let emptyTimer: ReturnType<typeof setInterval> | null = null;
	let redrawScheduled = false;
	const mouseState: MouseInputState = { buffer: "" };

	const visibleCount = (): number => {
		if (frame === null) return 0;
		const total = frame.rows.length;
		return rows > 0 ? Math.min(rows, total) : total;
	};
	const maxScrollOffset = (): number => {
		if (frame === null) return 0;
		return Math.max(0, frame.rows.length - visibleCount());
	};
	const clampScroll = (): void => {
		const max = maxScrollOffset();
		if (scrollOffset > max) scrollOffset = max;
		if (scrollOffset < 0) scrollOffset = 0;
	};

	/**
	 * Paint the current visible slice over the previous frame. Focus selection
	 * and scrolling are local; row text/width come from the daemon frame as-is.
	 * When stale, the last visible line is replaced by the dim stale marker.
	 */
	const redraw = (): void => {
		if (stop || frame === null) return;
		const total = frame.rows.length;
		const count = rows > 0 ? Math.min(rows, total) : total;
		const max = Math.max(0, total - count);
		if (scrollOffset > max) scrollOffset = max;
		if (scrollOffset < 0) scrollOffset = 0;
		const activePane =
			ctx.hostWindowId !== undefined ? frame.activePaneByWindow[ctx.hostWindowId] : undefined;
		const selfPaneId = ctx.selfPaneId ?? ctx.env.TMUX_PANE;
		const sidebarFocused =
			activePane !== undefined && selfPaneId !== undefined && activePane === selfPaneId;
		// Several agents can share one tmux pane (e.g. two pi processes that
		// lived in the same pane), so focus every agent whose pane matches.
		const focusAgentIds = new Set<string>();
		if (activePane !== undefined && !sidebarFocused) {
			for (const agent of frame.agents) {
				if (agent.paneId !== undefined && agent.paneId === activePane) {
					focusAgentIds.add(agent.agentId);
				}
			}
		}
		const lines: string[] = [];
		const end = Math.min(total, scrollOffset + count);
		for (let index = scrollOffset; index < end; index += 1) {
			const row = frame.rows[index];
			if (row === undefined) continue;
			const upperRowFocused = row.agentId === undefined && sidebarFocused;
			const line =
				ctx.color &&
				row.focused !== undefined &&
				((row.agentId !== undefined && focusAgentIds.has(row.agentId)) || upperRowFocused)
					? row.focused
					: row.text;
			lines.push(line);
		}
		if (stale) {
			if (lines.length > 0) lines[lines.length - 1] = SIDEBAR_STALE_LINE;
			else lines.push(SIDEBAR_STALE_LINE);
		}
		const bytes = paintDiff(lastPaintedLines, lines);
		if (bytes.length > 0) {
			lastPaintedLines = lines;
			writeStream(stdout, bytes);
		}
	};

	// Frame bursts (a single chunk often carries several NDJSON lines) coalesce
	// into one paint on the next microtask.
	const scheduleRedraw = (): void => {
		if (redrawScheduled || stop) return;
		redrawScheduled = true;
		queueMicrotask(() => {
			redrawScheduled = false;
			if (!stop) redraw();
		});
	};

	const sendMessage = (message: SidebarClientMessage): boolean => {
		const sock = socket;
		if (sock === null || sock.destroyed || !sock.writable) return false;
		try {
			sock.write(encodeMessage(message));
			return true;
		} catch {
			return false;
		}
	};

	const evaluateEmpty = (): void => {
		if (stop || exitWhenEmptyMs <= 0 || frame === null) return;
		const t = now();
		if (frame.storeRecordCount === 0) {
			if (emptySince === null) {
				emptySince = t;
			} else if (t - emptySince >= exitWhenEmptyMs) {
				finish(0);
			}
		} else {
			emptySince = null;
		}
	};

	const handleMessage = (message: SidebarDaemonMessage): void => {
		if (message === null || typeof message !== "object") return;
		switch (message.t) {
			case "hello_ok": {
				helloDone = true;
				backoffMs = reconnectBaseMs;
				stale = false;
				// Force the next frame to be a full repaint (clears any stale marker).
				lastPaintedLines = [];
				if (connectTimeoutTimer !== null) {
					clearTimeout(connectTimeoutTimer);
					connectTimeoutTimer = null;
				}
				break;
			}
			case "frame": {
				if (!helloDone) {
					helloDone = true;
					backoffMs = reconnectBaseMs;
					lastPaintedLines = [];
					if (connectTimeoutTimer !== null) {
						clearTimeout(connectTimeoutTimer);
						connectTimeoutTimer = null;
					}
				}
				frame = message;
				stale = false;
				clampScroll();
				evaluateEmpty();
				if (!stop) scheduleRedraw();
				break;
			}
			case "bye":
			case "error": {
				// Drop the connection; the close handler marks stale and reconnects.
				socket?.destroy();
				break;
			}
			default:
				break;
		}
	};

	const handleData = (text: string): void => {
		const { messages, rest } = decodeMessages<SidebarDaemonMessage>(buffer + text);
		buffer = rest.length > SIDEBAR_MAX_LINE_BUFFER ? "" : rest;
		for (const message of messages) handleMessage(message);
	};

	const scheduleReconnect = (): void => {
		if (stop || reconnectTimer !== null) return;
		const delayMs = backoffMs;
		backoffMs = Math.min(reconnectMaxMs, backoffMs * 2);
		reconnectTimer = setTimeout(() => {
			reconnectTimer = null;
			openConnection();
		}, delayMs);
	};

	const buildHello = (): SidebarClientHello => {
		const hello: SidebarClientHello = {
			t: "hello",
			proto: SIDEBAR_PROTO,
			client: "node",
			allSessions: options.allSessions,
			width: currentWidth,
			color: ctx.color,
		};
		if (ctx.selfPaneId !== undefined) hello.paneId = ctx.selfPaneId;
		if (ctx.hostWindowId !== undefined) hello.windowId = ctx.hostWindowId;
		if (sessionId !== undefined) hello.sessionId = sessionId;
		return hello;
	};

	const openConnection = (): void => {
		if (stop) return;
		buffer = "";
		const sock = connect({ path: ctx.socketPath });
		socket = sock;
		sock.on("connect", () => {
			if (stop || socket !== sock) {
				sock.destroy();
				return;
			}
			try {
				sock.write(encodeMessage(buildHello()));
			} catch {
				sock.destroy();
			}
		});
		sock.on("data", (chunk: Buffer | string) => {
			if (stop || socket !== sock) return;
			handleData(decodeChunk(chunk));
		});
		// Errors always lead to 'close'; listening here keeps them from becoming
		// uncaught exceptions on a dropped daemon.
		sock.on("error", () => {});
		sock.on("close", () => {
			if (socket !== sock) return;
			socket = null;
			helloDone = false;
			buffer = "";
			if (stop) return;
			if (frame !== null) {
				stale = true;
				scheduleRedraw();
			}
			scheduleReconnect();
		});
	};

	const onStop = (): void => {
		finish(0);
	};
	const onResize = (): void => {
		if (stop) return;
		rows = ctx.resolveRows();
		const newWidth = ctx.resolveWidth();
		if (newWidth !== currentWidth) {
			currentWidth = newWidth;
			// Before hello_ok the updated width rides along in the next hello.
			if (helloDone) {
				const resize: SidebarClientMessage = { t: "resize", width: newWidth };
				sendMessage(resize);
			}
		}
		redraw();
	};
	const onScroll = (direction: number): void => {
		if (frame === null) return;
		const next = Math.min(
			maxScrollOffset(),
			Math.max(0, scrollOffset + direction * SCROLL_STEP),
		);
		if (next === scrollOffset) return;
		scrollOffset = next;
		// Immediate repaint from the cached frame: no daemon roundtrip.
		redraw();
	};
	const onClick = (row: number): void => {
		if (frame === null) return;
		// Hit rows are logical (index into frame.rows); mouse rows are viewport rows.
		const hit = findHit(frame.hits, scrollOffset + row);
		if (hit === undefined) return;
		// Backward compat: hits without kind (older renderer / mocks) jump.
		if (hit.kind === "toggle") {
			sendMessage({ t: "toggle", agentId: hit.agentId });
			return;
		}
		jumpToHit(ctx.run, ctx.env, ctx.serverId, hit);
	};
	const onData = (chunk: Buffer | string): void => {
		const text = decodeChunk(chunk);
		if (mouse) feedMouseInput(mouseState, text, onClick, onScroll);
		// Raw mode disables ISIG, so Ctrl-C arrives as a byte instead of SIGINT.
		if (text.includes("\x03")) finish(0);
	};

	process.on("SIGINT", onStop);
	process.on("SIGTERM", onStop);
	process.on("SIGWINCH", onResize);
	writeStream(stdout, "\x1b[?25l");
	let rawEnabled = false;
	let listenerAttached = false;
	if (mouse) {
		writeStream(stdout, "\x1b[?1000h\x1b[?1006h");
		try {
			if (stdin.setRawMode !== undefined) {
				stdin.setRawMode(true);
				rawEnabled = true;
			}
		} catch {
			rawEnabled = false;
		}
		try {
			stdin.on("data", onData);
			listenerAttached = true;
		} catch {
			listenerAttached = false;
		}
	}
	// Placeholder until the daemon's first frame arrives; that frame's initial
	// paintDiff starts with an absolute home + clears below, overwriting it.
	writeStream(stdout, `\x1b[1;1H${SIDEBAR_CONNECTING_LINE}${ROW_TAIL}`);

	if (exitWhenEmptyMs > 0) {
		emptyTimer = setInterval(() => {
			evaluateEmpty();
		}, EMPTY_CHECK_MS);
		emptyTimer.unref?.();
	}
	if (ctx.fallbackOnTimeout === true) {
		connectTimeoutTimer = setTimeout(() => {
			connectTimeoutTimer = null;
			if (stop || helloDone || frame !== null) return;
			finish(VIEWER_FALLBACK_EXIT);
		}, connectTimeoutMs);
		connectTimeoutTimer.unref?.();
	}

	try {
		openConnection();
		return await done;
	} finally {
		stop = true;
		if (reconnectTimer !== null) {
			clearTimeout(reconnectTimer);
			reconnectTimer = null;
		}
		if (connectTimeoutTimer !== null) {
			clearTimeout(connectTimeoutTimer);
			connectTimeoutTimer = null;
		}
		if (emptyTimer !== null) {
			clearInterval(emptyTimer);
			emptyTimer = null;
		}
		process.off("SIGINT", onStop);
		process.off("SIGTERM", onStop);
		process.off("SIGWINCH", onResize);
		const sock = socket;
		socket = null;
		if (sock !== null) {
			sock.removeAllListeners();
			sock.on("error", () => {});
			sock.destroy();
		}
		if (listenerAttached) {
			try {
				stdin.off?.("data", onData);
			} catch {
				// Ignore stdin detach failures during shutdown.
			}
		}
		if (rawEnabled) {
			try {
				stdin.setRawMode?.(false);
			} catch {
				// Ignore raw mode restore failures during shutdown.
			}
		}
		if (mouse) writeStream(stdout, "\x1b[?1000l\x1b[?1006l");
		writeStream(stdout, "\x1b[?25h");
	}
}
