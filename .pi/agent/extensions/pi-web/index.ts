/**
 * pi-web extension - remote-control bridge that runs inside every pi process.
 *
 * The extension is a telemetry + control client of the pi-web daemon over a
 * local Unix domain socket (NDJSON, protocol v1, see PROTOCOL.md):
 *
 *   session_start -> load ~/.pi/agent/pi-web.json, install the ctx.ui dialog
 *                    bridge and UI surface mirroring (TUI + uiPrompt != "off"),
 *                    connect (hello + snapshot + snapshot.ui), footer status
 *                    `web ●/○`
 *   live events   -> message_delta / message_end / tool_* / state / ui_prompt* /
 *                    notice / status / widget / header / footer / window_title /
 *                    editor_text
 *   commands      -> prompt, abort, set_model, set_thinking, compact,
 *                    get_snapshot, get_models, get_commands, new_session, reload,
 *                    ui_prompt_result, ping
 *   shutdown      -> record session handoff, restore ctx.ui (dialogs + surfaces),
 *                    settle prompts, close socket, clear footer status
 *
 * It never writes session files, never creates the socket directory, and never
 * throws into the pi process when the daemon is absent or misbehaving.
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { hostname } from "node:os";
import { SessionBridge, type BridgeHost, type SessionMeta, type SetModelOutcome } from "./bridge.ts";
import { registerPiWebCommands } from "./commands.ts";
import { loadConfig } from "./config.ts";
import { Connection, type ConnectionStatus } from "./connection.ts";
import { storeHandoff, takeHandoff } from "./handoff.ts";
import { formatError, RingLogger } from "./log.ts";
import {
	isHandoffReason,
	isRecord,
	isSlashCommandSource,
	resolveSocketPath,
	type CommandInfo,
	type ContextUsageInfo,
	type ModelRef,
	type SessionState,
	type UiPromptOutcome,
	type UserContentBlock,
	type SendUserMessageOptions,
} from "./protocol.ts";
import { installUiBridge, UiPromptManager, type UiDialogTarget } from "./ui-bridge.ts";
import { installUiSurfaceBridge, takeEarlySurfaces, UiSurfaceTracker, type UiSurfaceTarget } from "./ui-surfaces.ts";

const FOOTER_KEY = "pi-web";
const FOOTER_CONNECTED = "web ●";
const FOOTER_RETRYING = "web ○";
const LOG_CAPACITY = 200;

type RuntimeConnectionState = ConnectionStatus | "disabled" | "not-started";

interface RuntimeState {
	ctx: ExtensionContext | null;
	configPath: string | null;
	enabled: boolean;
	uiPrompt: "off" | "web" | "both";
	socketPath: string | null;
	sessionId: string | null;
	connection: Connection | null;
	bridge: SessionBridge | null;
	prompts: UiPromptManager | null;
	restoreUi: (() => void) | null;
	/** Mirrored `ctx.ui` surfaces; null when not installed (non-TUI / `uiPrompt: "off"`). */
	surfaces: UiSurfaceTracker | null;
	restoreSurfaces: (() => void) | null;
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

function readSessionMeta(pi: ExtensionAPI, ctx: ExtensionContext | null, logger: RingLogger): SessionMeta {
	if (!ctx) return { sessionFile: null, title: null, model: null, thinkingLevel: null, state: "idle", contextUsage: null };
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
		state = ctx.isIdle() ? "idle" : "busy";
	} catch (error) {
		logger.warn("failed to read idle state", formatError(error));
	}

	let contextUsage: ContextUsageInfo | null = null;
	try {
		contextUsage = normalizeContextUsage(ctx.getContextUsage?.());
	} catch (error) {
		logger.warn("failed to read context usage", formatError(error));
	}

	return { sessionFile, title, model, thinkingLevel, state, contextUsage };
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
		uiPrompt: "both",
		socketPath: null,
		sessionId: null,
		connection: null,
		bridge: null,
		prompts: null,
		restoreUi: null,
		surfaces: null,
		restoreSurfaces: null,
		status: "not-started",
		lastError: null,
		footer: undefined,
	};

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
		// Surface events are emitted only once the current connection has sent
		// hello + snapshot; changes before/while offline are tracked for the next snapshot.
		if (status !== "connected") state.surfaces?.setLive(false);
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
		try {
			state.prompts?.cancelWebOnly("aborted");
		} catch (error) {
			logger.warn("failed to cancel pending ui prompts", formatError(error));
		}
	}

	registerPiWebCommands(pi, {
		logger,
		getStatus: () => ({
			enabled: state.enabled,
			socketPath: state.socketPath,
			state: state.status === "not-started" ? "not started" : state.status,
			sessionId: state.sessionId,
			lastError: state.lastError,
			uiPrompt: state.uiPrompt,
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
	});

	pi.on("session_start", async (event, ctx) => {
		state.ctx = ctx;
		state.connection = null;
		state.bridge = null;
		state.prompts = null;
		state.restoreUi = null;
		state.surfaces = null;
		state.restoreSurfaces = null;
		state.sessionId = null;
		state.socketPath = null;
		state.lastError = null;

		const loaded = loadConfig({ env: process.env });
		state.configPath = loaded.path;
		state.enabled = loaded.config.enabled;
		state.uiPrompt = loaded.config.uiPrompt;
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
		const prompts = new UiPromptManager({
			sessionId,
			send: (message) => connection?.send(message) ?? false,
			logger,
		});
		state.prompts = prompts;

		// Only wrap dialogs in TUI sessions. In rpc/json/print modes pi itself owns
		// ctx.ui (e.g. RPC extension_ui_request records for RPC clients), and a
		// web-only wrapper would answer dialogs locally when no daemon is attached.
		if (ctx.mode === "tui" && ctx.hasUI && loaded.config.uiPrompt !== "off") {
			try {
				const restore = installUiBridge(ctx.ui as unknown as UiDialogTarget, {
					mode: typeof ctx.mode === "string" ? ctx.mode : "unknown",
					uiPrompt: loaded.config.uiPrompt,
					prompts,
					warn: (message, detail) => logger.warn(message, detail),
				});
				if (restore) {
					state.restoreUi = restore;
					logger.info(`ui dialog bridge installed (${loaded.config.uiPrompt})`);
				} else {
					logger.info("ui dialog bridge unavailable (ui methods missing)");
				}
			} catch (error) {
				logger.warn("failed to install ui dialog bridge", formatError(error));
			}

			// Same lifecycle/condition as the dialog bridge: mirror the read-only UI
			// surfaces (notify / status / widget / header / footer / title / editor text).
			const uiTarget = ctx.ui as unknown as UiSurfaceTarget;
			try {
				// The early preload extension (loaded before plugins that set header/footer
				// during their own session_start) may have recorded startup surfaces.
				const earlySurfaces = takeEarlySurfaces(uiTarget);
				const tracker = new UiSurfaceTracker({
					sessionId,
					emit: {
						notice: (level, message) => state.bridge?.emitNotice(level, message),
						status: (key, text) => state.bridge?.emitStatus(key, text),
						widget: (key, placement, lines) => state.bridge?.emitWidget(key, placement, lines),
						header: (lines) => state.bridge?.emitHeader(lines),
						footer: (lines) => state.bridge?.emitFooter(lines),
						windowTitle: (title) => state.bridge?.emitWindowTitle(title),
						editorText: (text, mode) => state.bridge?.emitEditorText(text, mode),
					},
					getTheme: () => {
						try {
							return (ctx.ui as unknown as { theme?: unknown }).theme;
						} catch {
							return undefined;
						}
					},
					logger,
				});
				if (earlySurfaces) tracker.seed(earlySurfaces);
				const restore = installUiSurfaceBridge(uiTarget, {
					tracker,
					warn: (message, detail) => logger.warn(message, detail),
				});
				if (restore) {
					state.surfaces = tracker;
					state.restoreSurfaces = restore;
					logger.info(`ui surface bridge installed (${loaded.config.uiPrompt})`);
				} else {
					logger.info("ui surface bridge unavailable (ui methods missing)");
				}
			} catch (error) {
				logger.warn("failed to install ui surface bridge", formatError(error));
			}
		}

		const host: BridgeHost = {
			sessionId,
			cwd: typeof ctx.cwd === "string" ? ctx.cwd : "",
			host: hostname(),
			pid: process.pid,
			mode: typeof ctx.mode === "string" ? ctx.mode : "unknown",
			getMeta: () => readSessionMeta(pi, state.ctx, logger),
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
			getUiSurfaces: () => (state.surfaces ? state.surfaces.snapshot() : null),
			compact: (customInstructions?: string) =>
				new Promise<void>((resolve, reject) => {
					const current = state.ctx;
					if (!current) {
						reject(new Error("no active session context"));
						return;
					}
					try {
						current.compact({
							...(customInstructions !== undefined ? { customInstructions } : {}),
							onComplete: () => resolve(),
							onError: (error: unknown) => reject(error instanceof Error ? error : new Error(String(error))),
						});
					} catch (error) {
						reject(error instanceof Error ? error : new Error(String(error)));
					}
				}),
			resolveUiPrompt: (requestId: string, outcome: UiPromptOutcome) => {
				try {
					return state.prompts?.resolve(requestId, outcome) ?? false;
				} catch (error) {
					logger.warn("failed to resolve ui prompt", formatError(error));
					return false;
				}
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
				// hello + snapshot are out; surface changes are emitted from here on.
				state.surfaces?.setLive(true);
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

		try {
			state.prompts?.cancelAll("aborted");
		} catch (error) {
			logger.warn("failed to cancel pending ui prompts", formatError(error));
		}

		const restore = state.restoreUi;
		state.restoreUi = null;
		if (restore) {
			try {
				restore();
			} catch (error) {
				logger.warn("failed to restore ui dialog bridge", formatError(error));
			}
		}

		const restoreSurfaces = state.restoreSurfaces;
		state.restoreSurfaces = null;
		state.surfaces = null;
		if (restoreSurfaces) {
			try {
				restoreSurfaces();
			} catch (error) {
				logger.warn("failed to restore ui surface bridge", formatError(error));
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

		state.prompts = null;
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

	pi.on("agent_start", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitState();
	});

	pi.on("agent_settled", async (event, ctx) => {
		state.ctx = ctx;
		if (event.aborted) {
			try {
				state.prompts?.cancelAll("aborted");
			} catch (error) {
				logger.warn("failed to cancel pending ui prompts on abort", formatError(error));
			}
		}
		state.bridge?.emitState();
	});

	pi.on("message_update", async (event, ctx) => {
		state.ctx = ctx;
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
	});

	pi.on("tool_execution_start", async (event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitToolStart(event.toolCallId, event.toolName, event.args);
	});

	pi.on("tool_execution_update", async (event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitToolUpdate(event.toolCallId, event.toolName, event.partialResult);
	});

	pi.on("tool_execution_end", async (event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitToolEnd(
			event.toolCallId,
			event.toolName,
			event.isError === true,
			typeof event.durationMs === "number" ? event.durationMs : undefined,
		);
	});

	pi.on("session_tree", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitSnapshot("tree");
	});

	pi.on("session_compact", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitSnapshot("compact");
	});

	pi.on("session_compact_failed", async (_event, ctx) => {
		state.ctx = ctx;
		state.bridge?.emitSnapshot("compact");
	});
}
