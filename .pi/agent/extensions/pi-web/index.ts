/**
 * pi-web extension - remote-control bridge that runs inside every pi process.
 *
 * The extension is a telemetry + control client of the pi-web daemon over a
 * local Unix domain socket (NDJSON, protocol v1, see PROTOCOL.md):
 *
 *   session_start -> load ~/.pi/agent/pi-web.json, connect (hello + snapshot,
 *                    hello echoes PI_WEB_LAUNCH_TOKEN as launchToken),
 *                    footer status `web ●/○`
 *   live events   -> message_delta / message_end / tool_* / state
 *   commands      -> prompt, abort, set_model, set_thinking, compact,
 *                    get_snapshot, get_models, get_commands, new_session, reload,
 *                    quit, switch_session, set_session_name, ping
 *   notifications -> web_focus (no `id`, no reply) → pi-focus evidence on the
 *                    `pi-focus:web` event channel
 *   shutdown      -> record session handoff, close socket, clear footer status
 *
 * It never writes session files, never creates the socket directory, and never
 * throws into the pi process when the daemon is absent or misbehaving.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hostname } from "node:os";
import { SessionBridge, type BridgeHost, type SessionMeta, type SetModelOutcome, type SwitchSessionOutcome } from "./bridge.ts";
import { registerPiWebCommands } from "./commands.ts";
import { loadConfig } from "./config.ts";
import { Connection, type ConnectionStatus } from "./connection.ts";
import { storeHandoff, takeHandoff } from "./handoff.ts";
import { emitWebFocusEvidence } from "./focus.ts";
import { formatError, RingLogger } from "./log.ts";
import { PendingQueueTracker, QUEUE_GRACE_MS, queuedMessageText } from "./queue.ts";
import {
	LAUNCH_TOKEN_ENV_VAR,
	SWITCH_SESSION_INTERNAL_COMMAND,
	isHandoffReason,
	isRecord,
	isSlashCommandSource,
	isCompactionReason,
	resolveSocketPath,
	type CommandInfo,
	type CompactionInfo,
	type ContextUsageInfo,
	type ModelRef,
	type SessionState,
	type UserContentBlock,
	type SendUserMessageOptions,
} from "./protocol.ts";

const FOOTER_KEY = "pi-web";
const FOOTER_CONNECTED = "web ●";
const FOOTER_RETRYING = "web ○";
const LOG_CAPACITY = 200;
/** How long a daemon-issued `switch_session` waits for its command handler's outcome. */
const SWITCH_SESSION_TIMEOUT_MS = 10_000;

type RuntimeConnectionState = ConnectionStatus | "disabled" | "not-started";

interface RuntimeState {
	ctx: ExtensionContext | null;
	configPath: string | null;
	enabled: boolean;
	socketPath: string | null;
	sessionId: string | null;
	connection: Connection | null;
	bridge: SessionBridge | null;
	compaction: CompactionInfo | null;
	forceIdle: boolean;
	status: RuntimeConnectionState;
	lastError: string | null;
	footer: string | undefined;
}

function normalizeContextUsage(usage: unknown): ContextUsageInfo | null {
	if (!isRecord(usage)) return null;
	const windowValue =
		typeof usage.contextWindow === "number"
			? usage.contextWindow
			: typeof usage.window === "number"
				? usage.window
				: null;
	if (windowValue === null) return null;
	return {
		tokens: typeof usage.tokens === "number" ? usage.tokens : null,
		window: windowValue,
		percent: typeof usage.percent === "number" ? usage.percent : null,
	};
}

function readSessionMeta(
	pi: ExtensionAPI,
	ctx: ExtensionContext | null,
	logger: RingLogger,
	compaction: CompactionInfo | null,
	forceIdle: boolean,
): SessionMeta {
	if (!ctx) {
		return { sessionFile: null, title: null, model: null, thinkingLevel: null, state: "idle", compaction, contextUsage: null };
	}
	const sessionManager = ctx.sessionManager;

	let sessionFile: string | null = null;
	try {
		sessionFile = sessionManager.getSessionFile() ?? null;
	} catch (error) {
		logger.warn("failed to read session file", formatError(error));
	}

	let title: string | null = null;
	try {
		title = sessionManager.getSessionName() ?? null;
	} catch (error) {
		logger.warn("failed to read session name", formatError(error));
	}
	if (title === null) {
		try {
			title = pi.getSessionName?.() ?? null;
		} catch {
			// pi.getSessionName is optional in older hosts.
		}
	}

	let model: ModelRef | null = null;
	try {
		model = ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : null;
	} catch (error) {
		logger.warn("failed to read current model", formatError(error));
	}

	let thinkingLevel: string | null = null;
	try {
		const level = pi.getThinkingLevel?.();
		thinkingLevel = typeof level === "string" ? level : (ctx.thinkingLevel ?? null);
	} catch {
		try {
			thinkingLevel = ctx.thinkingLevel ?? null;
		} catch {
			thinkingLevel = null;
		}
	}

	let state: SessionState = "idle";
	try {
		state = forceIdle ? "idle" : compaction ? "busy" : ctx.isIdle() ? "idle" : "busy";
	} catch (error) {
		logger.warn("failed to read idle state", formatError(error));
	}

	let contextUsage: ContextUsageInfo | null = null;
	try {
		contextUsage = normalizeContextUsage(ctx.getContextUsage?.());
	} catch (error) {
		logger.warn("failed to read context usage", formatError(error));
	}

	return { sessionFile, title, model, thinkingLevel, state, compaction, contextUsage };
}

function readBranch(ctx: ExtensionContext | null, logger: RingLogger): unknown[] {
	if (!ctx) return [];
	try {
		const branch = ctx.sessionManager.getBranch();
		return Array.isArray(branch) ? branch : [];
	} catch (error) {
		logger.warn("failed to read session branch", formatError(error));
		return [];
	}
}

function readLeafId(ctx: ExtensionContext | null, logger: RingLogger): string | null {
	if (!ctx) return null;
	try {
		return ctx.sessionManager.getLeafId() ?? null;
	} catch (error) {
		logger.warn("failed to read leaf id", formatError(error));
		return null;
	}
}

export default function piWebExtension(pi: ExtensionAPI): void {
	const logger = new RingLogger({ capacity: LOG_CAPACITY });
	const state: RuntimeState = {
		ctx: null,
		configPath: null,
		enabled: true,
		socketPath: null,
		sessionId: null,
		connection: null,
		bridge: null,
		compaction: null,
		forceIdle: false,
		status: "not-started",
		lastError: null,
		footer: undefined,
	};

	/** In-flight daemon-dispatched session switch; resolved by the switch command handler. */
	let pendingSwitch: { resolve: (outcome: SwitchSessionOutcome) => void; timer: ReturnType<typeof setTimeout> } | null = null;

	/**
	 * Pending steer/follow-up mirror (pi does not expose `queue_update` to
	 * extensions; see `queue.ts`). Reset on `session_start`.
	 */
	const pendingQueue = new PendingQueueTracker();

	/** Publishes the queue mirror when it changed (the bridge dedupes the frame). */
	function publishQueue(): void {
		if (!state.bridge) return;
		const snapshot = pendingQueue.snapshot();
		state.bridge.setQueue(snapshot.steering, snapshot.followUp);
	}

	/**
	 * Negative correction of the mirror: pi only tells extensions whether anything
	 * is pending (`ctx.hasPendingMessages()`, a boolean), never what. After the
	 * grace window since the newest enqueue, an empty pi queue clears the mirror:
	 * that covers `clearQueue()` (Esc / dequeue, which emits no extension event),
	 * an aborted turn, a template/skill text that expanded differently, and input
	 * swallowed by another extension. Old hosts without the probe fail open.
	 */
	function syncQueue(ctx: ExtensionContext | null): void {
		try {
			if (!state.bridge || pendingQueue.size === 0) return;
			if (Date.now() - pendingQueue.newestAt < QUEUE_GRACE_MS) return;
			const hasPending = typeof ctx?.hasPendingMessages === "function" ? ctx.hasPendingMessages() : null;
			if (hasPending === false) pendingQueue.clear();
			publishQueue();
		} catch (error) {
			logger.warn("queue sync failed", formatError(error));
		}
	}

	function reportSwitchOutcome(outcome: SwitchSessionOutcome): void {
		const waiter = pendingSwitch;
		pendingSwitch = null;
		if (!waiter) return;
		clearTimeout(waiter.timer);
		waiter.resolve(outcome);
	}

	function setFooter(text: string | undefined): void {
		if (state.footer === text) return;
		const target = state.ctx;
		if (!target) {
			state.footer = text;
			return;
		}
		try {
			if (typeof target.ui?.setStatus === "function") target.ui.setStatus(FOOTER_KEY, text);
			state.footer = text;
		} catch (error) {
			logger.warn("failed to update footer status", formatError(error));
		}
	}

	function handleConnectionStatus(status: ConnectionStatus, detail?: string): void {
		state.status = status;
		if (status === "connected") {
			state.lastError = null;
			setFooter(FOOTER_CONNECTED);
			logger.info("connected", state.socketPath ?? undefined);
			return;
		}
		if (status === "stopped") {
			setFooter(undefined);
			logger.info("connection stopped");
			return;
		}
		if (detail && detail !== state.lastError) {
			logger.warn("connection retrying", detail);
		}
		if (detail) state.lastError = detail;
		setFooter(FOOTER_RETRYING);
	}

	registerPiWebCommands(pi, {
		logger,
		getStatus: () => ({
			enabled: state.enabled,
			socketPath: state.socketPath,
			state: state.status === "not-started" ? "not started" : state.status,
			sessionId: state.sessionId,
			lastError: state.lastError,
		}),
		reconnect: () => {
			if (!state.enabled) return { ok: false, message: "pi-web: disabled" };
			const connection = state.connection;
			if (!connection) return { ok: false, message: "pi-web: not connected (no active bridge)" };
			try {
				connection.reconnectNow();
				return { ok: true, message: `pi-web: reconnecting to ${state.socketPath ?? "socket"}` };
			} catch (error) {
				logger.warn("manual reconnect failed", formatError(error));
				return { ok: false, message: `pi-web: reconnect failed: ${formatError(error)}` };
			}
		},
		reportSwitchOutcome,
	});

	pi.on("session_start", async (event, ctx) => {
		state.ctx = ctx;
		state.connection = null;
		state.bridge = null;
		state.compaction = null;
		state.forceIdle = false;
		state.sessionId = null;
		state.socketPath = null;
		state.lastError = null;
		pendingQueue.clear();

		const loaded = loadConfig({ env: process.env });
		state.configPath = loaded.path;
		state.enabled = loaded.config.enabled;
		for (const warning of loaded.warnings) logger.warn("config warning", warning);
		logger.info(`session start (${event.reason})`, loaded.path);

		if (!loaded.config.enabled) {
			state.status = "disabled";
			logger.info("disabled by config");
			return;
		}

		let sessionId: string;
		try {
			sessionId = ctx.sessionManager.getSessionId();
		} catch (error) {
			logger.warn("failed to read session id", formatError(error));
			sessionId = `ephemeral-${process.pid}`;
		}
		state.sessionId = sessionId;

		const socketPath = resolveSocketPath({ env: process.env, configSocket: loaded.config.socket });
		state.socketPath = socketPath;

		const handoff = isHandoffReason(event.reason) ? takeHandoff(globalThis) : undefined;
		if (handoff) logger.info(`handoff from ${handoff.previousSessionId} (${handoff.reason})`);

		let connection: Connection | null = null;
		const launchToken = process.env[LAUNCH_TOKEN_ENV_VAR]?.trim() || null;

		const host: BridgeHost = {
			sessionId,
			cwd: typeof ctx.cwd === "string" ? ctx.cwd : "",
			host: hostname(),
			pid: process.pid,
			mode: typeof ctx.mode === "string" ? ctx.mode : "unknown",
			launchToken,
			getMeta: () => readSessionMeta(pi, state.ctx, logger, state.compaction, state.forceIdle),
			getBranch: () => readBranch(state.ctx, logger),
			getLeafId: () => readLeafId(state.ctx, logger),
			sendUserMessage: (content: string | UserContentBlock[], options: SendUserMessageOptions) => {
				pi.sendUserMessage(content, options);
			},
			abort: () => {
				state.ctx?.abort();
			},
			setModel: async (provider: string, modelId: string): Promise<SetModelOutcome> => {
				const current = state.ctx;
				if (!current) return "error";
				let available: ReturnType<typeof current.modelRegistry.getAvailable>;
				try {
					available = current.modelRegistry.getAvailable() ?? [];
				} catch (error) {
					logger.warn("failed to list available models", formatError(error));
					return "error";
				}
				const model = available.find((candidate) => candidate.provider === provider && candidate.id === modelId);
				if (!model) return "not_found";
				try {
					const changed = await pi.setModel(model);
					return changed ? "ok" : "no_auth";
				} catch (error) {
					logger.warn("set model failed", formatError(error));
					return "error";
				}
			},
			setThinkingLevel: (level) => {
				pi.setThinkingLevel(level);
			},
			listModels: () => {
				const current = state.ctx;
				if (!current) return [];
				try {
					const available = current.modelRegistry.getAvailable() ?? [];
					return available.map((candidate) => ({ provider: candidate.provider, id: candidate.id }));
				} catch (error) {
					logger.warn("failed to list available models", formatError(error));
					return [];
				}
			},
			setSessionName: (name: string) => {
				pi.setSessionName(name);
			},
			listCommands: (): CommandInfo[] => {
				// Slash commands usable via `prompt` in this session; names keep pi's
				// format (no leading slash) and undefined fields are omitted.
				const getter = (pi as unknown as { getCommands?: () => unknown }).getCommands;
				if (typeof getter !== "function") return [];
				let raw: unknown;
				try {
					raw = getter.call(pi);
				} catch (error) {
					logger.warn("failed to list slash commands", formatError(error));
					throw error instanceof Error ? error : new Error(formatError(error));
				}
				if (!Array.isArray(raw)) return [];
				const commands: CommandInfo[] = [];
				for (const item of raw) {
					if (!isRecord(item) || typeof item.name !== "string" || item.name.length === 0) continue;
					const command: CommandInfo = {
						name: item.name,
						source: isSlashCommandSource(item.source) ? item.source : "extension",
					};
					if (typeof item.description === "string") command.description = item.description;
					commands.push(command);
				}
				return commands;
			},
			compact: (customInstructions?: string) => {
				const current = state.ctx;
				if (!current) return false;
				try {
					current.compact({
						...(customInstructions !== undefined ? { customInstructions } : {}),
						onError: (error: unknown) => logger.warn("compaction failed", formatError(error)),
					});
					return true;
				} catch (error) {
					logger.warn("failed to start compaction", formatError(error));
					return false;
				}
			},
			switchSession: (file: string) =>
				new Promise<SwitchSessionOutcome>((resolve) => {
					if (pendingSwitch) {
						reportSwitchOutcome({ ok: false, error: "switch_failed", message: "another session switch is already in progress" });
					}
					const timer = setTimeout(() => {
						if (pendingSwitch?.timer === timer) pendingSwitch = null;
						resolve({ ok: false, error: "timeout", message: "the internal switch command was not handled in time" });
					}, SWITCH_SESSION_TIMEOUT_MS);
					timer.unref?.();
					pendingSwitch = { resolve, timer };
					try {
						pi.sendUserMessage(`/${SWITCH_SESSION_INTERNAL_COMMAND} ${file}`, { expandPromptTemplates: true });
					} catch (error) {
						reportSwitchOutcome({ ok: false, error: "send_failed", message: formatError(error) });
					}
				}),
			// Daemon `web_focus` notification → pi-focus evidence on `pi-focus:web`.
			noteWebFocus: (focused: boolean) => {
				emitWebFocusEvidence(pi, sessionId, focused);
			},
		};

		state.bridge = new SessionBridge({
			host,
			transport: {
				send: (message) => connection?.send(message) ?? false,
				get connected() {
					return connection?.connected ?? false;
				},
			},
			logger,
			...(handoff
				? { handoff: { previousSessionId: handoff.previousSessionId, reason: handoff.reason } }
				: {}),
			onFatal: (error) => {
				state.lastError = error;
				logger.warn("daemon rejected protocol; stopping reconnects until next session", error);
				try {
					connection?.stop();
				} catch (stopError) {
					logger.warn("failed to stop connection", formatError(stopError));
				}
			},
		});

		connection = new Connection({
			socketPath,
			logger,
			onOpen: () => {
				state.bridge?.handleConnect();
				publishQueue();
			},
			onMessage: (message) => {
				const bridge = state.bridge;
				if (!bridge) return;
				void bridge.handleMessage(message).catch((error: unknown) => {
					logger.error("unhandled command error", formatError(error));
				});
			},
			onStatusChange: (status, detail) => handleConnectionStatus(status, detail),
		});
		state.connection = connection;
		connection.start();
	});

	pi.on("session_shutdown", async (event, ctx) => {
		const activeCtx = ctx ?? state.ctx;
		logger.info(`session shutdown (${event.reason})`);

		if (state.enabled && state.sessionId && isHandoffReason(event.reason)) {
			try {
				storeHandoff(globalThis, { previousSessionId: state.sessionId, reason: event.reason });
				logger.info(`stored handoff (${event.reason})`);
			} catch (error) {
				logger.warn("failed to store handoff", formatError(error));
			}
		}

		const bridge = state.bridge;
		state.bridge = null;
		if (bridge) {
			try {
				bridge.stop();
			} catch (error) {
				logger.warn("failed to stop session bridge", formatError(error));
			}
		}

		const connection = state.connection;
		state.connection = null;
		if (connection) {
			try {
				connection.stop();
			} catch (error) {
				logger.warn("failed to stop connection", formatError(error));
			}
		}

		if (state.footer !== undefined) {
			try {
				if (typeof activeCtx?.ui?.setStatus === "function") activeCtx.ui.setStatus(FOOTER_KEY, undefined);
			} catch (error) {
				logger.warn("failed to clear footer status", formatError(error));
			}
			state.footer = undefined;
		}
		state.ctx = null;
		state.status = state.enabled ? "stopped" : "disabled";
	});

	pi.on("session_info_changed", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitState();
	});

	pi.on("model_select", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitState();
	});

	pi.on("thinking_level_select", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitState();
	});

	pi.on("input", (event, ctx) => {
		state.ctx = ctx;
		try {
			// Only input that pi queues carries a `streamingBehavior`; an idle send
			// goes straight through and never enters the queue.
			const behavior = event.streamingBehavior;
			if (behavior === "steer" || behavior === "followUp") {
				const images = Array.isArray(event.images) ? event.images.length : 0;
				if (pendingQueue.push(behavior, event.text, images, Date.now())) publishQueue();
			}
		} catch (error) {
			logger.warn("failed to record queued input", formatError(error));
		}
		return { action: "continue" };
	});

	pi.on("message_start", (event, ctx) => {
		state.ctx = ctx;
		try {
			const message = event.message as unknown;
			if (isRecord(message) && message.role === "user") {
				if (pendingQueue.removeDelivered(queuedMessageText(message))) publishQueue();
			}
		} catch (error) {
			logger.warn("failed to dequeue delivered message", formatError(error));
		}
		syncQueue(ctx);
	});

	pi.on("turn_start", async (_event, ctx) => {
		state.ctx = ctx;
		syncQueue(ctx);
	});

	pi.on("turn_end", async (_event, ctx) => {
		state.ctx = ctx;
		syncQueue(ctx);
	});

	pi.on("agent_end", async (_event, ctx) => {
		state.ctx = ctx;
		syncQueue(ctx);
	});

	pi.on("agent_start", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitState();
		syncQueue(ctx);
	});

	pi.on("agent_settled", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitState();
		syncQueue(ctx);
	});

	pi.on("message_update", async (event, ctx) => {
		state.ctx = ctx;
		syncQueue(ctx);
		const streamEvent = event.assistantMessageEvent;
		if (!streamEvent) return;
		if (streamEvent.type !== "text_delta" && streamEvent.type !== "thinking_delta") return;
		const kind = streamEvent.type === "text_delta" ? "text" : "thinking";
		const contentIndex = typeof streamEvent.contentIndex === "number" ? streamEvent.contentIndex : 0;
		const delta = typeof streamEvent.delta === "string" ? streamEvent.delta : "";
		const messageRecord = event.message as unknown as { timestamp?: unknown } | undefined;
		const messageTs = typeof messageRecord?.timestamp === "number" ? messageRecord.timestamp : null;
		state.bridge?.emitMessageDelta(kind, contentIndex, delta, messageTs);
	});

	pi.on("message_end", async (event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitMessageEnd(event.message);
		syncQueue(ctx);
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitToolStart(event.toolCallId, event.toolName, event.args);
		syncQueue(ctx);
	});

	pi.on("tool_execution_update", async (event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitToolUpdate(event.toolCallId, event.toolName, event.partialResult);
		syncQueue(ctx);
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitToolEnd(
			event.toolCallId,
			event.toolName,
			event.isError === true,
			typeof event.durationMs === "number" ? event.durationMs : undefined,
		);
		syncQueue(ctx);
	});

	pi.on("session_tree", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitSnapshot("tree");
	});

	pi.on("session_before_compact", async (event, ctx) => {
		state.ctx = ctx;
		const reason = isCompactionReason(event.reason) ? event.reason : "manual";
		state.compaction = { reason };
		state.forceIdle = false;
		state.bridge?.emitState();
	});

	pi.on("session_compact", async (event, ctx) => {
		state.ctx = ctx;
		const reason = isCompactionReason(event.reason) ? event.reason : "manual";
		state.compaction = null;
		// `session_compact` fires before pi clears isCompacting; manual compaction
		// leaves the session idle right after this hook.
		state.forceIdle = reason === "manual";
		state.bridge?.emitSnapshot("compact");
		state.bridge?.emitState();
		state.forceIdle = false;
		syncQueue(ctx);
	});

	pi.on("session_compact_failed", async (event, ctx) => {
		state.ctx = ctx;
		const reason = isCompactionReason(event.reason) ? event.reason : "manual";
		if (typeof event.errorMessage === "string" && event.errorMessage.length > 0) {
			logger.warn("compaction failed", event.errorMessage);
		} else if (typeof event.error === "string" && event.error.length > 0) {
			logger.warn("compaction failed", event.error);
		}
		state.compaction = null;
		state.forceIdle = reason === "manual";
		state.bridge?.emitSnapshot("compact");
		state.bridge?.emitState();
		state.forceIdle = false;
	});
}
