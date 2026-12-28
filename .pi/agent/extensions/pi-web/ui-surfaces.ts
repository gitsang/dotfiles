/**
 * Mirrors pi's read-only `ctx.ui` surfaces (notify / status / widget / header /
 * footer / title / editor text) to the pi-web daemon.
 *
 * This is the P1 "UI surfaces" companion of `ui-bridge.ts` (which bridges the
 * dialogs). pi hands every extension the same `ctx.ui` object, so wrapping its
 * surface methods lets plugins keep their visible TUI chrome on the web without
 * changing their code. The **original method is always called first** so the
 * terminal TUI is unaffected; the bridge only observes and forwards.
 *
 * Lifecycle: installed only in TUI sessions with `uiPrompt !== "off"`, restored
 * on `session_shutdown`; the restore map lives on a process-wide symbol so
 * `/reload` never stacks wrappers (same discipline as `ui-bridge.ts`).
 *
 * Component factories (widget/header/footer) are rendered headlessly for the
 * web with a stub `tui` (`{ requestRender(){}, terminal: { columns: 100, rows:
 * 40 } }`), the real `ctx.ui.theme`, and (for footers) a minimal `footerData`
 * shim, at width 100 columns. Ansi is stripped, trailing blank lines trimmed,
 * and every surface update is capped at 200 lines / 64 KiB. Failures are logged
 * and skip the surface update; they never break the plugin or the TUI.
 *
 * Caveat: a stateful factory is invoked a second time (pi's TUI calls it for
 * its own component, the bridge calls it for the headless render). Factories
 * must be pure; throws/errors are caught and the update is skipped.
 */

import { formatError, type LoggerLike } from "./log.ts";
import {
	MAX_SURFACE_BYTES,
	MAX_SURFACE_LINES,
	isRecord,
	isWidgetPlacement,
	normalizeNoticeLevel,
	truncateUtf8,
	type EditorTextMode,
	type NoticeLevel,
	type UiSurfaces,
	type UiWidgetSurface,
	type WidgetPlacement,
} from "./protocol.ts";

/** Width (columns) used for the headless render of component factories. */
export const SURFACE_RENDER_WIDTH = 100;
export const SURFACE_STUB_COLUMNS = 100;
export const SURFACE_STUB_ROWS = 40;

export const UI_SURFACES_RESTORES_SYMBOL = Symbol.for("pi-web.uiSurfaceRestores");
/** Process-wide handoff from the early preload extension to the main pi-web extension. */
export const EARLY_SURFACES_SYMBOL = Symbol.for("pi-web.earlySurfaces.v1");

/** True when a pi-web surface bridge (preload or main) is already wrapping this ui object. */
export function hasInstalledSurfaceBridge(ui: unknown): boolean {
	if (typeof ui !== "object" || ui === null) return false;
	const holder = globalThis as unknown as Record<symbol, WeakMap<object, () => void> | undefined>;
	const map = holder[UI_SURFACES_RESTORES_SYMBOL];
	return Boolean(map && typeof map.has === "function" && map.has(ui));
}

/**
 * Consumes the surface state recorded by the early preload extension for this
 * `ctx.ui` object (if any) and removes the handoff. The preload wrapper is
 * restored by the next `installUiSurfaceBridge()` call.
 */
export function takeEarlySurfaces(ui: unknown): UiSurfaces | null {
	if (typeof ui !== "object" || ui === null) return null;
	const holder = globalThis as unknown as Record<symbol, { ui?: unknown; tracker?: { snapshot?: () => UiSurfaces } } | undefined>;
	const hub = holder[EARLY_SURFACES_SYMBOL];
	if (!hub || hub.ui !== ui) return null;
	let surfaces: UiSurfaces | null = null;
	try {
		const snapshot = hub.tracker?.snapshot?.();
		if (snapshot) surfaces = snapshot;
	} catch {
		surfaces = null;
	}
	delete holder[EARLY_SURFACES_SYMBOL];
	return surfaces;
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/**
 * Strips ANSI escape sequences (CSI, OSC including hyperlink ST/BEL forms and
 * two-character escapes) from a rendered line.
 */
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN =
	/\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)|[\u001B\u009B][[\]()#;?]*(?:(?:(?:[a-zA-Z\d]*(?:;[-a-zA-Z\d/#&.:=?%@~_]+)*)?\u0007)|(?:(?:\d{1,4}(?:[;:]\d{0,4})*)?[\dA-PR-TZcf-nq-uy=><~]))/g;

export function stripAnsi(text: string): string {
	if (typeof text !== "string" || text.length === 0) return "";
	return text.replace(ANSI_PATTERN, "");
}

/**
 * Normalizes rendered surface lines: strips ANSI, trims trailing blank lines,
 * caps to `maxLines` lines and `maxBytes` UTF-8 bytes (lines are dropped from
 * the end; if the very first line alone exceeds the byte cap it is truncated).
 */
export function capSurfaceLines(
	lines: readonly unknown[],
	maxLines: number = MAX_SURFACE_LINES,
	maxBytes: number = MAX_SURFACE_BYTES,
): string[] {
	const cleaned: string[] = [];
	for (const line of lines) {
		const text = typeof line === "string" ? line : String(line ?? "");
		cleaned.push(stripAnsi(text));
	}
	while (cleaned.length > 0 && cleaned[cleaned.length - 1].trim() === "") cleaned.pop();
	const lineCap = Number.isFinite(maxLines) && maxLines > 0 ? Math.floor(maxLines) : MAX_SURFACE_LINES;
	const byteCap = Number.isFinite(maxBytes) && maxBytes > 0 ? Math.floor(maxBytes) : MAX_SURFACE_BYTES;
	const clamped = cleaned.slice(0, lineCap);

	const out: string[] = [];
	let bytes = 0;
	for (const line of clamped) {
		const size = Buffer.byteLength(line, "utf8") + 1;
		if (bytes + size > byteCap) {
			if (out.length === 0) out.push(truncateUtf8(line, byteCap));
			break;
		}
		out.push(line);
		bytes += size;
	}
	return out;
}

function linesEqual(left: readonly string[], right: readonly string[]): boolean {
	if (left.length !== right.length) return false;
	for (let index = 0; index < left.length; index += 1) {
		if (left[index] !== right[index]) return false;
	}
	return true;
}

// ---------------------------------------------------------------------------
// Headless component rendering
// ---------------------------------------------------------------------------

/** Minimal `Theme` stand-in used only when the real `ctx.ui.theme` is unreadable. */
const FALLBACK_THEME = {
	fg: (_role: string, text: string) => String(text ?? ""),
	bg: (_role: string, text: string) => String(text ?? ""),
	bold: (text: string) => String(text ?? ""),
	dim: (text: string) => String(text ?? ""),
	italic: (text: string) => String(text ?? ""),
	underline: (text: string) => String(text ?? ""),
	inverse: (text: string) => String(text ?? ""),
	strikethrough: (text: string) => String(text ?? ""),
};

export interface StubTui {
	requestRender(): void;
	renderNow(): void;
	terminal: { columns: number; rows: number; write(data: string): void; start(): void; stop(): void };
	mode: string;
	children: unknown[];
	addChild(component: unknown): void;
	removeChild(component: unknown): void;
	clear(): void;
	setFocus(component: unknown): void;
	hasOverlay(): boolean;
	hideOverlay(): void;
	start(): void;
	stop(): void;
	getShowHardwareCursor(): boolean;
	setShowHardwareCursor(enabled: boolean): void;
	getClearOnShrink(): boolean;
	setClearOnShrink(enabled: boolean): void;
	addInputListener(listener: unknown): () => void;
	removeInputListener(listener: unknown): void;
	onTerminalColorSchemeChange(listener: unknown): () => void;
	setTerminalColorSchemeNotifications(enabled: boolean): void;
	setSuspendSignalHandler(handler: unknown): void;
}

/** Harmless `tui` stand-in for components rendered without a terminal. */
export function createStubTui(): StubTui {
	const noop = (): void => {};
	return {
		requestRender: noop,
		renderNow: noop,
		terminal: { columns: SURFACE_STUB_COLUMNS, rows: SURFACE_STUB_ROWS, write: noop, start: noop, stop: noop },
		mode: "regular",
		children: [],
		addChild: noop,
		removeChild: noop,
		clear: noop,
		setFocus: noop,
		hasOverlay: () => false,
		hideOverlay: noop,
		start: noop,
		stop: noop,
		getShowHardwareCursor: () => false,
		setShowHardwareCursor: noop,
		getClearOnShrink: () => false,
		setClearOnShrink: noop,
		addInputListener: () => noop,
		removeInputListener: noop,
		onTerminalColorSchemeChange: () => noop,
		setTerminalColorSchemeNotifications: noop,
		setSuspendSignalHandler: noop,
	};
}

/**
 * Minimal `ReadonlyFooterDataProvider` shim for footer factories: no git data
 * (branch is `null`), extension statuses reflect what the bridge currently
 * tracks, zero available providers, and a no-op branch subscription.
 */
export function createStubFooterData(statuses: ReadonlyMap<string, string> = new Map()): {
	getGitBranch(): string | null;
	getExtensionStatuses(): ReadonlyMap<string, string>;
	getAvailableProviderCount(): number;
	onBranchChange(callback: () => void): () => void;
} {
	return {
		getGitBranch: () => null,
		getExtensionStatuses: () => new Map(statuses),
		getAvailableProviderCount: () => 0,
		onBranchChange: () => () => {},
	};
}

export interface SurfaceRenderContext {
	/** Real `ctx.ui.theme` when readable. */
	theme?: unknown;
	/** Render width in columns (default 100). */
	width?: number;
	/** Set for `setFooter` factories, which receive a third `footerData` argument. */
	footerStatuses?: ReadonlyMap<string, string>;
}

export type SurfaceRenderOutcome =
	| { ok: true; lines: string[]; disposeError?: string }
	| { ok: false; reason: string };

function resolveTheme(theme: unknown): unknown {
	return typeof theme === "object" && theme !== null ? theme : FALLBACK_THEME;
}

/**
 * Renders a widget/header/footer component factory into plain-text lines.
 * Never throws: failures come back as `{ ok: false, reason }` so the caller can
 * log and skip the surface update.
 */
export function renderSurfaceFactory(factory: unknown, context: SurfaceRenderContext = {}): SurfaceRenderOutcome {
	if (typeof factory !== "function") return { ok: false, reason: "not a component factory" };
	const width =
		typeof context.width === "number" && Number.isFinite(context.width) && context.width > 0
			? Math.trunc(context.width)
			: SURFACE_RENDER_WIDTH;
	const tui = createStubTui();
	const theme = resolveTheme(context.theme);

	let component: unknown;
	try {
		component =
			context.footerStatuses !== undefined
				? (factory as (...args: unknown[]) => unknown)(tui, theme, createStubFooterData(context.footerStatuses))
				: (factory as (...args: unknown[]) => unknown)(tui, theme);
	} catch (error) {
		return { ok: false, reason: `factory threw: ${formatError(error)}` };
	}
	if (typeof component !== "object" || component === null || typeof (component as { render?: unknown }).render !== "function") {
		return { ok: false, reason: "factory returned no component" };
	}

	const renderable = component as { render(width: number): unknown; dispose?: () => void };
	let raw: unknown;
	try {
		raw = renderable.render(width);
	} catch (error) {
		disposeQuietly(renderable);
		return { ok: false, reason: `render threw: ${formatError(error)}` };
	}
	let disposeError: string | undefined;
	try {
		renderable.dispose?.();
	} catch (error) {
		disposeError = formatError(error);
	}
	if (!Array.isArray(raw)) return { ok: false, reason: "render returned no lines" };
	const lines = raw.map((line) => (typeof line === "string" ? line : String(line ?? "")));
	return disposeError === undefined ? { ok: true, lines } : { ok: true, lines, disposeError };
}

function disposeQuietly(component: { dispose?: () => void }): void {
	try {
		component.dispose?.();
	} catch {
		// Best-effort cleanup of a broken component.
	}
}

// ---------------------------------------------------------------------------
// Surface state tracking
// ---------------------------------------------------------------------------

/** Wire event sink; `index.ts` wires this to the session bridge emitters. */
export interface UiSurfaceEmitter {
	notice(level: NoticeLevel, message: string): void;
	status(key: string, text: string | null): void;
	widget(key: string, placement: WidgetPlacement, lines: string[] | null): void;
	header(lines: string[] | null): void;
	footer(lines: string[] | null): void;
	windowTitle(title: string | null): void;
	editorText(text: string, mode: EditorTextMode): void;
}

export interface UiSurfaceTrackerOptions {
	sessionId: string;
	emit: UiSurfaceEmitter;
	/** Reads the current `ctx.ui.theme` at render time. */
	getTheme?: () => unknown;
	logger?: LoggerLike;
}

/**
 * Per-session `UiSurfaces` state plus the observation handlers the `ctx.ui`
 * wrappers call after the original method ran.
 *
 * Events are only emitted while "live" (after `hello` + `snapshot` have been
 * sent on the current connection); before that, changes are tracked silently so
 * the next snapshot carries the full state and no event can precede `hello`.
 * No-op updates (same tracked value) are not re-emitted.
 */
export class UiSurfaceTracker {
	readonly sessionId: string;
	private readonly emit: UiSurfaceEmitter;
	private readonly getTheme?: () => unknown;
	private readonly logger?: LoggerLike;
	private live = false;
	private readonly statuses = new Map<string, string>();
	private readonly widgets = new Map<string, { placement: WidgetPlacement; lines: string[] }>();
	private header: string[] | null = null;
	private footer: string[] | null = null;
	private windowTitle: string | null = null;

	constructor(options: UiSurfaceTrackerOptions) {
		this.sessionId = options.sessionId;
		this.emit = options.emit;
		this.getTheme = options.getTheme;
		this.logger = options.logger;
	}

	get isLive(): boolean {
		return this.live;
	}

	/** While false, state is tracked but no events are emitted. */
	setLive(live: boolean): void {
		this.live = live === true;
	}

	/** Current surfaces, replaced wholesale in every `snapshot.ui`. */
	snapshot(): UiSurfaces {
		const statuses: Record<string, string> = {};
		for (const [key, text] of this.statuses) statuses[key] = text;
		const widgets: UiWidgetSurface[] = [];
		for (const [key, widget] of this.widgets) {
			widgets.push({ key, placement: widget.placement, lines: [...widget.lines] });
		}
		return {
			statuses,
			widgets,
			header: this.header === null ? null : [...this.header],
			footer: this.footer === null ? null : [...this.footer],
			windowTitle: this.windowTitle,
		};
	}

	/**
	 * Seeds the tracker with surfaces recorded before this bridge was installed
	 * (e.g. by the early preload extension). Does not emit events; the next
	 * snapshot carries the seeded state.
	 */
	seed(surfaces: UiSurfaces | null | undefined): void {
		if (!surfaces || typeof surfaces !== "object") return;
		if (surfaces.statuses && typeof surfaces.statuses === "object") {
			for (const [key, text] of Object.entries(surfaces.statuses)) {
				if (typeof key === "string" && key.length > 0 && typeof text === "string" && text.length > 0) {
					this.statuses.set(key, text);
				}
			}
		}
		if (Array.isArray(surfaces.widgets)) {
			for (const widget of surfaces.widgets) {
				if (!widget || typeof widget.key !== "string" || widget.key.length === 0 || !Array.isArray(widget.lines)) continue;
				const placement: WidgetPlacement = widget.placement === "belowEditor" ? "belowEditor" : "aboveEditor";
				this.widgets.set(widget.key, { placement, lines: widget.lines.map((line) => String(line ?? "")) });
			}
		}
		this.header = Array.isArray(surfaces.header) ? surfaces.header.map((line) => String(line ?? "")) : null;
		this.footer = Array.isArray(surfaces.footer) ? surfaces.footer.map((line) => String(line ?? "")) : null;
		this.windowTitle = typeof surfaces.windowTitle === "string" && surfaces.windowTitle.length > 0 ? surfaces.windowTitle : null;
	}

	handleNotify(message: unknown, level: unknown): void {
		const text = truncateUtf8(typeof message === "string" ? message : String(message ?? ""), MAX_SURFACE_BYTES);
		const normalized = normalizeNoticeLevel(level);
		this.dispatch(() => this.emit.notice(normalized, text));
	}

	handleSetStatus(key: unknown, text: unknown): void {
		if (typeof key !== "string" || key.length === 0) return;
		const normalized = typeof text === "string" && text.length > 0 ? truncateUtf8(text, MAX_SURFACE_BYTES) : null;
		const previous = this.statuses.get(key);
		if (normalized === null) {
			if (previous === undefined) return;
			this.statuses.delete(key);
		} else {
			if (previous === normalized) return;
			this.statuses.set(key, normalized);
		}
		this.dispatch(() => this.emit.status(key, normalized));
	}

	handleSetWidget(key: unknown, content: unknown, options?: unknown): void {
		if (typeof key !== "string" || key.length === 0) return;
		const previous = this.widgets.get(key);
		const clearing = content === undefined || content === null;
		const placement = resolvePlacement(options, clearing ? previous?.placement : undefined);
		if (clearing) {
			if (!previous) return;
			this.widgets.delete(key);
			this.dispatch(() => this.emit.widget(key, placement, null));
			return;
		}

		let rawLines: string[];
		if (Array.isArray(content)) {
			rawLines = content.map((line) => (typeof line === "string" ? line : String(line ?? "")));
		} else if (typeof content === "function") {
			const outcome = renderSurfaceFactory(content, { theme: this.readTheme(), width: SURFACE_RENDER_WIDTH });
			if (!outcome.ok) {
				this.logger?.warn?.("failed to render widget component", `${key}: ${outcome.reason}`);
				return;
			}
			if (outcome.disposeError !== undefined) {
				this.logger?.warn?.("widget component dispose failed", `${key}: ${outcome.disposeError}`);
			}
			rawLines = outcome.lines;
		} else {
			this.logger?.warn?.("ignoring unsupported setWidget content", `${key}: ${typeof content}`);
			return;
		}

		const lines = capSurfaceLines(rawLines);
		if (previous && previous.placement === placement && linesEqual(previous.lines, lines)) return;
		this.widgets.set(key, { placement, lines });
		this.dispatch(() => this.emit.widget(key, placement, [...lines]));
	}

	handleSetHeader(factory: unknown): void {
		if (factory === undefined || factory === null) {
			if (this.header === null) return;
			this.header = null;
			this.dispatch(() => this.emit.header(null));
			return;
		}
		const outcome = renderSurfaceFactory(factory, { theme: this.readTheme(), width: SURFACE_RENDER_WIDTH });
		if (!outcome.ok) {
			this.logger?.warn?.("failed to render header component", outcome.reason);
			return;
		}
		if (outcome.disposeError !== undefined) {
			this.logger?.warn?.("header component dispose failed", outcome.disposeError);
		}
		const lines = capSurfaceLines(outcome.lines);
		if (this.header !== null && linesEqual(this.header, lines)) return;
		this.header = lines;
		this.dispatch(() => this.emit.header([...lines]));
	}

	handleSetFooter(factory: unknown): void {
		if (factory === undefined || factory === null) {
			if (this.footer === null) return;
			this.footer = null;
			this.dispatch(() => this.emit.footer(null));
			return;
		}
		const outcome = renderSurfaceFactory(factory, {
			theme: this.readTheme(),
			width: SURFACE_RENDER_WIDTH,
			footerStatuses: new Map(this.statuses),
		});
		if (!outcome.ok) {
			this.logger?.warn?.("failed to render footer component", outcome.reason);
			return;
		}
		if (outcome.disposeError !== undefined) {
			this.logger?.warn?.("footer component dispose failed", outcome.disposeError);
		}
		const lines = capSurfaceLines(outcome.lines);
		if (this.footer !== null && linesEqual(this.footer, lines)) return;
		this.footer = lines;
		this.dispatch(() => this.emit.footer([...lines]));
	}

	handleSetTitle(title: unknown): void {
		const value = typeof title === "string" ? truncateUtf8(title, MAX_SURFACE_BYTES) : null;
		if (this.windowTitle === value) return;
		this.windowTitle = value;
		this.dispatch(() => this.emit.windowTitle(value));
	}

	/** `setEditorText` (`mode: "set"`) and `pasteToEditor` (`mode: "append"`). */
	handleEditorText(text: unknown, mode: EditorTextMode): void {
		const value = truncateUtf8(typeof text === "string" ? text : String(text ?? ""), MAX_SURFACE_BYTES);
		this.dispatch(() => this.emit.editorText(value, mode));
	}

	private readTheme(): unknown {
		if (!this.getTheme) return undefined;
		try {
			return this.getTheme();
		} catch {
			return undefined;
		}
	}

	private dispatch(action: () => void): void {
		if (!this.live) return;
		try {
			action();
		} catch (error) {
			this.logger?.warn?.("ui surface emit failed", formatError(error));
		}
	}
}

function resolvePlacement(options: unknown, fallback: unknown): WidgetPlacement {
	const requested = isRecord(options) ? options.placement : undefined;
	if (isWidgetPlacement(requested)) return requested;
	if (isWidgetPlacement(fallback)) return fallback;
	return "aboveEditor";
}

// ---------------------------------------------------------------------------
// ctx.ui wrapping
// ---------------------------------------------------------------------------

/** The subset of pi's `ExtensionUIContext` the surface bridge observes. */
export interface UiSurfaceTarget {
	notify?: (message: string, type?: string) => void;
	setStatus?: (key: string, text: string | undefined) => void;
	setWidget?: (key: string, content: unknown, options?: unknown) => void;
	setHeader?: (factory: unknown) => void;
	setFooter?: (factory: unknown) => void;
	setTitle?: (title: string) => void;
	setEditorText?: (text: string) => void;
	pasteToEditor?: (text: string) => void;
	readonly theme?: unknown;
}

export interface InstallUiSurfaceBridgeOptions {
	tracker: UiSurfaceTracker;
	warn?: (message: string, detail?: string) => void;
}

const SURFACE_METHODS = [
	"notify",
	"setStatus",
	"setWidget",
	"setHeader",
	"setFooter",
	"setTitle",
	"setEditorText",
	"pasteToEditor",
] as const;
type SurfaceMethod = (typeof SURFACE_METHODS)[number];

const METHOD_HANDLERS: Record<SurfaceMethod, (tracker: UiSurfaceTracker, args: unknown[]) => void> = {
	notify: (tracker, [message, level]) => tracker.handleNotify(message, level),
	setStatus: (tracker, [key, text]) => tracker.handleSetStatus(key, text),
	setWidget: (tracker, [key, content, options]) => tracker.handleSetWidget(key, content, options),
	setHeader: (tracker, [factory]) => tracker.handleSetHeader(factory),
	setFooter: (tracker, [factory]) => tracker.handleSetFooter(factory),
	setTitle: (tracker, [title]) => tracker.handleSetTitle(title),
	setEditorText: (tracker, [text]) => tracker.handleEditorText(text, "set"),
	pasteToEditor: (tracker, [text]) => tracker.handleEditorText(text, "append"),
};

type RestoreMap = WeakMap<object, () => void>;

function restoreMap(): RestoreMap {
	const holder = globalThis as unknown as Record<symbol, RestoreMap | undefined>;
	if (!holder[UI_SURFACES_RESTORES_SYMBOL]) holder[UI_SURFACES_RESTORES_SYMBOL] = new WeakMap();
	return holder[UI_SURFACES_RESTORES_SYMBOL] as RestoreMap;
}

/**
 * Wraps the observation-only surface methods on the shared `ctx.ui` object.
 * Missing methods are skipped (wrappers are tolerant of older hosts); returns a
 * restore function, or null when no surface method could be wrapped.
 * Installing twice restores the previous wrappers first so reloads never stack.
 */
export function installUiSurfaceBridge(ui: UiSurfaceTarget, options: InstallUiSurfaceBridgeOptions): (() => void) | null {
	if (typeof ui !== "object" || ui === null) return null;
	const target = ui as unknown as Record<string, unknown>;
	const restores = restoreMap();
	restores.get(ui)?.();

	const warn = options.warn ?? (() => {});
	const tracker = options.tracker;
	const originals = new Map<SurfaceMethod, (...args: unknown[]) => unknown>();
	const wrappers = new Map<SurfaceMethod, (...args: unknown[]) => unknown>();

	for (const method of SURFACE_METHODS) {
		const original = target[method];
		if (typeof original !== "function") continue;
		const callOriginal = original as (...args: unknown[]) => unknown;
		const wrapped = (...args: unknown[]): void => {
			try {
				callOriginal.apply(ui, args);
			} catch (error) {
				// Never throw into the plugin; a failed original call also means the
				// TUI did not show the surface, so nothing is tracked.
				warn(`ctx.ui.${method} failed`, formatError(error));
				return;
			}
			try {
				METHOD_HANDLERS[method](tracker, args);
			} catch (error) {
				warn(`ui surface bridge (${method}) failed`, formatError(error));
			}
		};
		originals.set(method, callOriginal);
		wrappers.set(method, wrapped);
		target[method] = wrapped;
	}

	if (wrappers.size === 0) return null;

	const restore = (): void => {
		for (const [method, wrapped] of wrappers) {
			// Only put our own wrapper back; if someone wrapped after us, leave it.
			if (target[method] === wrapped) target[method] = originals.get(method);
		}
		if (restores.get(ui) === restore) restores.delete(ui);
	};
	restores.set(ui, restore);
	return restore;
}
