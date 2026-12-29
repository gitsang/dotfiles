/**
 * pi-panel.sidebar — pi-web plugin server facet.
 *
 * Runs trusted inside the pi-web daemon. Reads the pi-status store (all
 * records, no tmux probing/filtering) and renders the pi-panel logical sidebar
 * frame for each connected SSE client at that client's requested width. The
 * collapsed-agent set is shared with the tmux sidebar through the same
 * `<storeDir>/sidebar-ui.json` file via `createSidebarUiState` (lock-protected
 * read-modify-write), so toggles made in the browser and in tmux agree.
 *
 * Registers:
 *   RPC    `toggle`  { agentId } -> { collapsed: string[] }
 *   Stream `frames`  ?width=N    -> `event: frame`, payload:
 *     { seq, width, totalRows, animating, collapsed, rows, hits, agents,
 *       storeRecordCount }
 *
 * No tmux calls and no child processes are ever spawned here.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	StatusStore,
	defaultStatusStoreDirectory,
	type ProcessStatusRecord,
} from "../../pi-status/store.ts";
import { renderSidebarLogicalFrame } from "../sidebar.ts";
import type { SidebarAgentRef, SidebarHit, SidebarLogicalRow } from "../sidebar.ts";
import { collapsedSetFromState, createSidebarUiState } from "../sidebar-state.ts";
import type { SidebarUiState, SidebarUiStateHandle } from "../sidebar-state.ts";

// ---------------------------------------------------------------------------
// Host contract types (structural; no host package imports)
// ---------------------------------------------------------------------------

interface PluginLogger {
	debug(message: string, detail?: unknown): void;
	info(message: string, detail?: unknown): void;
	warn(message: string, detail?: unknown): void;
	error(message: string, detail?: unknown): void;
}

interface PluginRequest {
	method: string;
	path: string;
	query: Record<string, string>;
}

interface PluginStreamClient {
	readonly closed: boolean;
	readonly query: Record<string, string>;
	send(event: string, data: unknown): void;
	onClose(callback: () => void): void;
}

type PluginStreamHandler = (
	client: PluginStreamClient,
	req: PluginRequest,
) => void | (() => void) | Promise<void | (() => void)>;

interface PluginServerContext {
	readonly name: string;
	readonly version: string;
	log: PluginLogger;
	rpc: {
		register(
			method: string,
			handler: (params: unknown, req: PluginRequest) => unknown | Promise<unknown>,
		): () => void;
	};
	events: {
		stream(name: string, handler: PluginStreamHandler): () => void;
	};
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MIN_WIDTH = 4;
const MAX_WIDTH = 500;
const DEFAULT_WIDTH = 34;
const TICK_MS = 1000;
const ANIMATION_MS = 100;
/** Coalesce bursts of store/state watch events into one render pass. */
const WAKE_DEBOUNCE_MS = 10;

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
/** Extension directory: `<agentDir>/extensions/pi-panel` (parent of `pi-web/`). */
const PANEL_DIR = resolve(PLUGIN_DIR, "..");

// ---------------------------------------------------------------------------
// Config resolution (store.directory)
// ---------------------------------------------------------------------------

/** Same rule as pi's getAgentDir(): $PI_CODING_AGENT_DIR, else ~/.pi/agent. */
function agentDirPath(): string {
	const env = process.env.PI_CODING_AGENT_DIR;
	if (typeof env === "string" && env.length > 0) {
		return env.startsWith("~/") ? join(homedir(), env.slice(2)) : env;
	}
	return join(homedir(), ".pi", "agent");
}

function readJsonObject(path: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// missing or invalid JSON: ignored
	}
	return null;
}

/**
 * Store directory from the same config layers pi-panel uses, minus the
 * project layer (the daemon has no project cwd): global
 * `~/.pi/agent/pi-panel.json` then the extension's own `../config.json`.
 * `store.directory` empty/unset falls back to `defaultStatusStoreDirectory()`.
 */
export function resolveStoreDirectory(): string {
	let directory = "";
	for (const path of [
		join(agentDirPath(), "pi-panel.json"),
		join(PANEL_DIR, "config.json"),
	]) {
		const config = readJsonObject(path);
		const store = config?.store;
		if (typeof store !== "object" || store === null || Array.isArray(store)) continue;
		const candidate = (store as Record<string, unknown>).directory;
		if (typeof candidate === "string" && candidate.length > 0) directory = candidate;
	}
	return directory.length > 0 ? directory : defaultStatusStoreDirectory();
}

// ---------------------------------------------------------------------------
// Frame helpers
// ---------------------------------------------------------------------------

interface FrameContent {
	width: number;
	totalRows: number;
	animating: boolean;
	collapsed: string[];
	rows: SidebarLogicalRow[];
	hits: SidebarHit[];
	agents: SidebarAgentRef[];
	storeRecordCount: number;
}

function parseWidth(raw: unknown): number {
	const text = typeof raw === "string" ? raw.trim() : "";
	const numeric = text.length > 0 ? Number(text) : Number.NaN;
	if (!Number.isFinite(numeric)) return DEFAULT_WIDTH;
	return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.trunc(numeric)));
}

function toggleAgentId(params: unknown): string {
	if (typeof params !== "object" || params === null || Array.isArray(params)) {
		throw new Error("toggle requires a non-empty agentId");
	}
	const agentId = (params as { agentId?: unknown }).agentId;
	if (typeof agentId !== "string" || agentId.trim().length === 0) {
		throw new Error("toggle requires a non-empty agentId");
	}
	return agentId;
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

export async function activate(ctx: PluginServerContext): Promise<() => void> {
	const storeDir = resolveStoreDirectory();
	const store = new StatusStore(storeDir);
	const stateHandle: SidebarUiStateHandle = createSidebarUiState(storeDir);

	/** Immediate state notifications for connected clients (from `toggle`). */
	const stateBroadcasts = new Set<(state: SidebarUiState) => void>();
	/** Active per-client cleanups so activation disposal tears down every client. */
	const activeClients = new Set<() => void>();

	const readRecords = (): ProcessStatusRecord[] => {
		try {
			return store.list();
		} catch {
			return [];
		}
	};

	const disposeRpc = ctx.rpc.register("toggle", (params) => {
		const agentId = toggleAgentId(params);
		const next = stateHandle.toggle(agentId);
		// Apply immediately for connected clients; the file watcher would also
		// deliver this state ~20ms later (content equality prevents a resend).
		for (const broadcast of [...stateBroadcasts]) {
			try {
				broadcast(next);
			} catch {
				// One client must not break the others.
			}
		}
		return { collapsed: next.collapsed };
	});

	const disposeStream = ctx.events.stream("frames", (client, _req) => {
		const width = parseWidth(client.query?.width);
		let collapsed: Set<string> = collapsedSetFromState(stateHandle.read());
		let lastContentJson = "";
		let seq = 0;
		let closed = false;

		let tickTimer: ReturnType<typeof setInterval> | null = null;
		let animTimer: ReturnType<typeof setTimeout> | null = null;
		let wakeTimer: ReturnType<typeof setTimeout> | null = null;
		let unsubscribeStore: () => void = () => {};
		let unsubscribeState: () => void = () => {};

		function clearAnimTimer(): void {
			if (animTimer !== null) {
				clearTimeout(animTimer);
				animTimer = null;
			}
		}

		function updateAnimationTimer(animating: boolean): void {
			if (closed) return;
			if (animating) {
				if (animTimer === null) {
					animTimer = setTimeout(() => {
						animTimer = null;
						renderAndSend();
					}, ANIMATION_MS);
				}
				return;
			}
			clearAnimTimer();
		}

		function renderAndSend(): void {
			if (closed) return;
			const records = readRecords();
			const frame = renderSidebarLogicalFrame(records, {
				now: Date.now(),
				color: false,
				width,
				collapsed,
			});
			const content: FrameContent = {
				width,
				totalRows: frame.totalRows,
				animating: frame.animating,
				collapsed: [...collapsed].sort(),
				rows: frame.rows,
				hits: frame.hits,
				agents: frame.agents,
				storeRecordCount: records.length,
			};
			const contentJson = JSON.stringify(content);
			if (contentJson !== lastContentJson) {
				lastContentJson = contentJson;
				seq += 1;
				try {
					client.send("frame", { seq, ...content });
				} catch {
					cleanup();
					return;
				}
			}
			updateAnimationTimer(frame.animating);
		}

		function wake(): void {
			if (closed || wakeTimer !== null) return;
			wakeTimer = setTimeout(() => {
				wakeTimer = null;
				renderAndSend();
			}, WAKE_DEBOUNCE_MS);
		}

		function applyState(state: SidebarUiState): void {
			if (closed) return;
			collapsed = collapsedSetFromState(state);
			wake();
		}

		function cleanup(): void {
			if (closed) return;
			closed = true;
			if (tickTimer !== null) {
				clearInterval(tickTimer);
				tickTimer = null;
			}
			clearAnimTimer();
			if (wakeTimer !== null) {
				clearTimeout(wakeTimer);
				wakeTimer = null;
			}
			try {
				unsubscribeStore();
			} catch {
				// ignore
			}
			unsubscribeStore = () => {};
			try {
				unsubscribeState();
			} catch {
				// ignore
			}
			unsubscribeState = () => {};
			stateBroadcasts.delete(applyState);
			activeClients.delete(cleanup);
		}

		if (client.closed) {
			cleanup();
			return cleanup;
		}

		// Subscribe before the initial frame so no change can slip between.
		unsubscribeStore = store.subscribe(() => {
			wake();
		});
		unsubscribeState = stateHandle.subscribe((state) => {
			applyState(state);
		});
		stateBroadcasts.add(applyState);
		activeClients.add(cleanup);
		client.onClose(() => {
			cleanup();
		});
		tickTimer = setInterval(() => {
			renderAndSend();
		}, TICK_MS);

		// Initial frame is sent immediately after registration.
		renderAndSend();

		return cleanup;
	});

	ctx.log.info(`pi-panel.sidebar activated (store: ${storeDir})`);

	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		for (const stop of [...activeClients]) {
			try {
				stop();
			} catch {
				// ignore
			}
		}
		activeClients.clear();
		stateBroadcasts.clear();
		try {
			disposeStream();
		} catch {
			// ignore
		}
		try {
			disposeRpc();
		} catch {
			// ignore
		}
		try {
			stateHandle.close();
		} catch {
			// ignore
		}
		try {
			store.close();
		} catch {
			// ignore
		}
		ctx.log.info("pi-panel.sidebar disposed");
	};
}
