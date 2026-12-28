/**
 * Bridges pi's shared `ctx.ui` dialogs (confirm/select/input/editor) to the
 * pi-web daemon and back.
 *
 * pi hands every extension the same `ctx.ui` object, so wrapping its dialog
 * methods lets other extensions' dialogs be answered from the web without
 * changing their code. The originals are restored on session shutdown; the
 * restore map lives on a process-wide symbol so reloads never stack wrappers.
 *
 * Modes (config `uiPrompt`):
 *   off  - do not wrap at all
 *   web  - only the web prompt (daemon answers via `ui_prompt_result`)
 *   both - original terminal dialog races the web prompt, first answer wins
 *          (terminal dialog races only in TUI mode; other modes are web-only)
 *
 * `ctx.ui.custom` full-screen components are intentionally NOT bridged in v1.
 */

import { randomUUID } from "node:crypto";
import { formatError, type LoggerLike } from "./log.ts";
import {
	DEFAULT_UI_PROMPT_TIMEOUT_MS,
	isRecord,
	type UiPromptKind,
	type UiPromptMessage,
	type UiPromptMode,
	type UiPromptOutcome,
	type UiPromptSettledMessage,
	type UiPromptSource,
} from "./protocol.ts";

export const UI_BRIDGE_RESTORES_SYMBOL = Symbol.for("pi-web.uiBridgeRestores");

/** Outcome the wrapper hands back to the pi caller. */
export type UiDialogCancelValue = false | undefined;

export function cancelledOutcome(): UiPromptOutcome {
	return { answered: false, cancelled: true };
}

export function normalizeUiPromptOutcome(value: unknown): UiPromptOutcome {
	const record = isRecord(value) ? value : {};
	const outcome: UiPromptOutcome = { answered: record.answered === true };
	if (record.cancelled === true) outcome.cancelled = true;
	if (typeof record.confirmed === "boolean") outcome.confirmed = record.confirmed;
	if (typeof record.value === "string") outcome.value = record.value;
	return outcome;
}

/** confirm → `answered && !cancelled && confirmed === true`. */
export function mapConfirmOutcome(outcome: UiPromptOutcome): boolean {
	return outcome.answered === true && outcome.cancelled !== true && outcome.confirmed === true;
}

/** select/input/editor → `answered && !cancelled ? value : undefined`. */
export function mapValueOutcome(outcome: UiPromptOutcome): string | undefined {
	return outcome.answered === true && outcome.cancelled !== true ? outcome.value : undefined;
}

export interface UiPromptDetails {
	message?: string;
	options?: readonly string[];
	placeholder?: string;
	prefill?: string;
}

export interface UiPromptRequestOptions {
	details?: UiPromptDetails;
	/** pi dialog's own `opts.timeout`; capped by `maxTimeoutMs`. */
	timeoutMs?: number;
	/** pi dialog's AbortSignal; aborting settles the prompt as cancelled/aborted. */
	signal?: AbortSignal;
	/** Local terminal dialog competing with the web prompt (`both` mode). */
	terminal?: (signal: AbortSignal) => Promise<UiPromptOutcome>;
}

export interface UiPromptManagerOptions {
	sessionId: string;
	send: (message: unknown) => boolean;
	/** Default/local cap for a bridged prompt; 300000 ms by default. */
	maxTimeoutMs?: number;
	logger?: LoggerLike;
	createRequestId?: () => string;
}

interface PendingPrompt {
	resolve: (outcome: UiPromptOutcome) => void;
	timer: ReturnType<typeof setTimeout>;
	signal?: AbortSignal;
	onAbort?: () => void;
	terminal?: AbortController;
	hasTerminal: boolean;
}

/**
 * Owns pending web UI prompts: request ids, local timeout, abort handling and
 * the race between a terminal dialog and the web answer.
 */
export class UiPromptManager {
	readonly sessionId: string;
	readonly maxTimeoutMs: number;
	private readonly send: (message: unknown) => boolean;
	private readonly logger?: LoggerLike;
	private readonly createRequestId: () => string;
	private readonly pending = new Map<string, PendingPrompt>();

	constructor(options: UiPromptManagerOptions) {
		this.sessionId = options.sessionId;
		this.send = options.send;
		this.logger = options.logger;
		const max = options.maxTimeoutMs ?? DEFAULT_UI_PROMPT_TIMEOUT_MS;
		this.maxTimeoutMs = Number.isFinite(max) && max > 0 ? Math.trunc(max) : DEFAULT_UI_PROMPT_TIMEOUT_MS;
		this.createRequestId = options.createRequestId ?? (() => randomUUID());
	}

	pendingCount(): number {
		return this.pending.size;
	}

	pendingRequestIds(): string[] {
		return [...this.pending.keys()];
	}

	request(kind: UiPromptKind, title: string, request: UiPromptRequestOptions = {}): Promise<UiPromptOutcome> {
		const requested =
			typeof request.timeoutMs === "number" && Number.isFinite(request.timeoutMs) && request.timeoutMs > 0
				? request.timeoutMs
				: this.maxTimeoutMs;
		const timeoutMs = Math.max(1, Math.min(Math.trunc(requested), this.maxTimeoutMs));

		if (request.signal?.aborted) return Promise.resolve(cancelledOutcome());

		const requestId = this.createRequestId();
		const details = request.details ?? {};
		const frame: UiPromptMessage = {
			type: "ui_prompt",
			requestId,
			sessionId: this.sessionId,
			kind,
			title: typeof title === "string" ? title : String(title ?? ""),
			timeoutMs,
		};
		if (kind === "confirm") frame.message = typeof details.message === "string" ? details.message : "";
		if (kind === "select") {
			frame.options = Array.isArray(details.options)
				? details.options.filter((option): option is string => typeof option === "string")
				: [];
		}
		if (kind === "input" && typeof details.placeholder === "string") frame.placeholder = details.placeholder;
		if (kind === "editor" && typeof details.prefill === "string") frame.prefill = details.prefill;

		return new Promise<UiPromptOutcome>((resolve) => {
			const terminalController = request.terminal ? new AbortController() : undefined;
			const timer = setTimeout(() => {
				this.settle(requestId, cancelledOutcome(), "timeout");
			}, timeoutMs);

			const entry: PendingPrompt = {
				resolve,
				timer,
				...(terminalController ? { terminal: terminalController, hasTerminal: true } : { hasTerminal: false }),
			};
			if (request.signal) {
				entry.signal = request.signal;
				entry.onAbort = () => this.settle(requestId, cancelledOutcome(), "aborted");
				request.signal.addEventListener("abort", entry.onAbort, { once: true });
			}
			this.pending.set(requestId, entry);

			const terminal = request.terminal;
			if (terminal && terminalController) {
				void Promise.resolve()
					.then(() => terminal(terminalController.signal))
					.then((outcome) => {
						this.settle(requestId, normalizeUiPromptOutcome(outcome), "terminal");
					})
					.catch((error: unknown) => {
						this.logger?.warn?.("terminal dialog bridge failed", formatError(error));
						this.settle(requestId, cancelledOutcome(), "aborted");
					});
			}

			let sent = false;
			try {
				sent = this.send(frame);
			} catch (error) {
				this.logger?.warn?.("failed to send ui_prompt", formatError(error));
				sent = false;
			}
			if (!sent && !terminal) {
				// Nobody can answer a web-only prompt while the daemon is unreachable.
				this.settle(requestId, cancelledOutcome(), "aborted");
			}
		});
	}

	/** Resolves a pending prompt from the web (`ui_prompt_result`). Returns false when unknown. */
	resolve(requestId: string, outcome: UiPromptOutcome): boolean {
		if (typeof requestId !== "string" || !this.pending.has(requestId)) return false;
		this.settle(requestId, normalizeUiPromptOutcome(outcome), "web");
		return true;
	}

	/** Settles every pending prompt as cancelled (agent abort, session shutdown). */
	cancelAll(source: UiPromptSource = "aborted"): void {
		for (const requestId of [...this.pending.keys()]) {
			this.settle(requestId, cancelledOutcome(), source);
		}
	}

	/** Settles pending prompts that have no terminal fallback (connection lost). */
	cancelWebOnly(source: UiPromptSource = "aborted"): void {
		for (const [requestId, entry] of [...this.pending.entries()]) {
			if (!entry.hasTerminal) this.settle(requestId, cancelledOutcome(), source);
		}
	}

	private settle(requestId: string, outcome: UiPromptOutcome, source: UiPromptSource): void {
		const entry = this.pending.get(requestId);
		if (!entry) return;
		this.pending.delete(requestId);
		clearTimeout(entry.timer);
		if (entry.signal && entry.onAbort) entry.signal.removeEventListener("abort", entry.onAbort);
		try {
			entry.terminal?.abort();
		} catch {
			// Best-effort cancellation of the competing terminal dialog.
		}
		const normalized = normalizeUiPromptOutcome(outcome);
		const settled: UiPromptSettledMessage = {
			type: "ui_prompt_settled",
			requestId,
			sessionId: this.sessionId,
			outcome: normalized,
			source,
		};
		try {
			this.send(settled);
		} catch (error) {
			this.logger?.warn?.("failed to send ui_prompt_settled", formatError(error));
		}
		entry.resolve(normalized);
	}
}

// ---------------------------------------------------------------------------
// ctx.ui wrapping
// ---------------------------------------------------------------------------

export interface UiDialogOptions {
	signal?: AbortSignal;
	timeout?: number;
}

/** The subset of pi's ExtensionUIContext that the bridge intercepts. */
export interface UiDialogTarget {
	confirm(title: string, message: string, opts?: UiDialogOptions): Promise<boolean>;
	select(title: string, options: string[], opts?: UiDialogOptions): Promise<string | undefined>;
	input(title: string, placeholder?: string, opts?: UiDialogOptions): Promise<string | undefined>;
	editor(title: string, prefill?: string): Promise<string | undefined>;
}

export interface UiPromptRequester {
	request(kind: UiPromptKind, title: string, options?: UiPromptRequestOptions): Promise<UiPromptOutcome>;
}

export interface UiBridgeOptions {
	/** `ctx.mode`; the terminal dialog only races in `"tui"` mode. */
	mode: string;
	uiPrompt: UiPromptMode;
	prompts: UiPromptRequester;
	warn?: (message: string, detail?: string) => void;
}

type RestoreMap = WeakMap<object, () => void>;

function restoreMap(): RestoreMap {
	const holder = globalThis as unknown as Record<symbol, RestoreMap | undefined>;
	if (!holder[UI_BRIDGE_RESTORES_SYMBOL]) holder[UI_BRIDGE_RESTORES_SYMBOL] = new WeakMap();
	return holder[UI_BRIDGE_RESTORES_SYMBOL] as RestoreMap;
}

/**
 * Replaces `confirm/select/input/editor` on the shared `ctx.ui` object.
 * Returns a restore function, or null when bridging is disabled/unavailable.
 * Installing twice restores the previous wrapper first so reloads never stack.
 */
export function installUiBridge(ui: UiDialogTarget, options: UiBridgeOptions): (() => void) | null {
	if (options.uiPrompt === "off") return null;
	if (typeof ui !== "object" || ui === null) return null;
	if (
		typeof ui.confirm !== "function" ||
		typeof ui.select !== "function" ||
		typeof ui.input !== "function" ||
		typeof ui.editor !== "function"
	) {
		return null;
	}

	const restores = restoreMap();
	restores.get(ui)?.();

	const originalConfirm = ui.confirm;
	const originalSelect = ui.select;
	const originalInput = ui.input;
	const originalEditor = ui.editor;
	const showTerminal = options.uiPrompt === "both" && options.mode === "tui";
	const warn = options.warn ?? (() => {});
	const prompts = options.prompts;

	const wrappedConfirm = async (title: string, message: string, opts?: UiDialogOptions): Promise<boolean> => {
		try {
			if (opts?.signal?.aborted) return false;
			const outcome = await prompts.request("confirm", title, {
				details: { message },
				...(opts?.timeout !== undefined ? { timeoutMs: opts.timeout } : {}),
				...(opts?.signal ? { signal: opts.signal } : {}),
				...(showTerminal
					? {
							terminal: async (signal: AbortSignal): Promise<UiPromptOutcome> => {
								const confirmed = await originalConfirm.call(ui, title, message, { ...(opts ?? {}), signal });
								return { answered: true, confirmed: confirmed === true };
							},
						}
					: {}),
			});
			return mapConfirmOutcome(outcome);
		} catch (error) {
			warn("confirm bridge failed", formatError(error));
			return false;
		}
	};

	const wrappedSelect = async (
		title: string,
		optionsList: string[],
		opts?: UiDialogOptions,
	): Promise<string | undefined> => {
		try {
			if (opts?.signal?.aborted) return undefined;
			const outcome = await prompts.request("select", title, {
				details: { options: Array.isArray(optionsList) ? optionsList : [] },
				...(opts?.timeout !== undefined ? { timeoutMs: opts.timeout } : {}),
				...(opts?.signal ? { signal: opts.signal } : {}),
				...(showTerminal
					? {
							terminal: async (signal: AbortSignal): Promise<UiPromptOutcome> => {
								const value = await originalSelect.call(ui, title, optionsList, { ...(opts ?? {}), signal });
								return value === undefined
									? { answered: false, cancelled: true }
									: { answered: true, value };
							},
						}
					: {}),
			});
			return mapValueOutcome(outcome);
		} catch (error) {
			warn("select bridge failed", formatError(error));
			return undefined;
		}
	};

	const wrappedInput = async (
		title: string,
		placeholder?: string,
		opts?: UiDialogOptions,
	): Promise<string | undefined> => {
		try {
			if (opts?.signal?.aborted) return undefined;
			const outcome = await prompts.request("input", title, {
				details: { placeholder },
				...(opts?.timeout !== undefined ? { timeoutMs: opts.timeout } : {}),
				...(opts?.signal ? { signal: opts.signal } : {}),
				...(showTerminal
					? {
							terminal: async (signal: AbortSignal): Promise<UiPromptOutcome> => {
								const value = await originalInput.call(ui, title, placeholder, { ...(opts ?? {}), signal });
								return value === undefined
									? { answered: false, cancelled: true }
									: { answered: true, value };
							},
						}
					: {}),
			});
			return mapValueOutcome(outcome);
		} catch (error) {
			warn("input bridge failed", formatError(error));
			return undefined;
		}
	};

	// pi's editor(title, prefill) takes no options in the host types; the
	// terminal implementation ignores a third argument, so passing a signal is
	// best-effort cancellation only.
	const editorWithOptions = originalEditor as unknown as (
		title: string,
		prefill?: string,
		opts?: UiDialogOptions,
	) => Promise<string | undefined>;

	const wrappedEditor = async (title: string, prefill?: string): Promise<string | undefined> => {
		try {
			const outcome = await prompts.request("editor", title, {
				details: { prefill },
				...(showTerminal
					? {
							terminal: async (signal: AbortSignal): Promise<UiPromptOutcome> => {
								const value = await editorWithOptions.call(ui, title, prefill, { signal });
								return value === undefined
									? { answered: false, cancelled: true }
									: { answered: true, value };
							},
						}
					: {}),
			});
			return mapValueOutcome(outcome);
		} catch (error) {
			warn("editor bridge failed", formatError(error));
			return undefined;
		}
	};

	ui.confirm = wrappedConfirm;
	ui.select = wrappedSelect;
	ui.input = wrappedInput;
	ui.editor = wrappedEditor;

	const restore = (): void => {
		// Someone wrapped after us; leave their wrapper in place rather than clobbering it.
		if (ui.confirm !== wrappedConfirm) return;
		ui.confirm = originalConfirm;
		ui.select = originalSelect;
		ui.input = originalInput;
		ui.editor = originalEditor;
		if (restores.get(ui) === restore) restores.delete(ui);
	};
	restores.set(ui, restore);
	return restore;
}
