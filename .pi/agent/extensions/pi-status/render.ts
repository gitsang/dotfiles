/**
 * pi-status render kernel — the pi-statusline footer renderer as an importable
 * library (used by pi-statusline's footer shell, pi-panel's card publisher and
 * pi-status itself).
 *
 * `renderLines(ctx, width, opts?)` renders the resolved render
 * config (see config-render.ts: defaults → ~/.pi/agent/pi-status.json `.render`
 * → pi-status/config.json `.render` → trusted <cwd>/.pi/pi-status.json
 * `.render`). `opts.lines` overrides the line list for one call (component
 * override, e.g. the footer shell's `lines`), `opts.focus` overrides the
 * pi-focus state ("focused" | "unfocused"; default = focus event state, gated
 * by cfg.focus.enabled). Output is identical to the old pi-statusline footer.
 *
 * Data sources are a fixed registry (cwd, model, usage, ctx.*, ttft, ttft.avg,
 * prefill, decode, tps, tps.avg, task.elapsed, task.elapsedTotal, task.breakdown, thinking,
 * branch, title, ext-status, state, focus, literal). `state` is the built-in
 * pi-status per-process state (setRenderState); `ext-status` reads the statuses
 * extensions publish with `setExternalStatus(key, text)` — an extension can also
 * register the glyph / color / priority of its own key with
 * `registerExtStatusSource`, so its segment needs nothing but `source` + `key` in
 * the render config; `footer.branch` reads the git branch straight from the repo's
 * HEAD (cached, watched for changes). No FooterDataProvider is involved.
 *
 * Timing/task state lives here as module state. Lifecycle hooks (mirroring the
 * old pi-statusline pi.on handlers 1:1):
 *   beginTurn() finishTurn() noteRequestStart() noteMessageStart()
 *   noteMessageUpdate(event) noteMessageEnd(event) noteThinkingLevel()
 *   resetTiming() currentTaskTiming()
 * State/focus/timing changes notify `subscribeRenderInvalidation` listeners
 * (the shell / panel use them to schedule a re-render).
 */

import { buildSessionContext, estimateTokens, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { readFileSync, statSync, watch, type FSWatcher } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
	loadRenderConfig,
	type ColorSpec,
	type LineConfig,
	type ModuleConfig,
	type RenderConfig,
} from "./config-render.ts";
// The valueMap frame clock lives in the host-free pi-state-frames.ts so that
// consumers without the pi host module loader (pi-panel's sidebar CLI) can use
// the same cadence; render.ts re-exports it unchanged.
import { VALUE_MAP_FRAME_MS, valueMapDisplay } from "./pi-state-frames.ts";
import type { RenderState } from "./aggregate.ts";
import { WEB_CARD_VERSION, type WebCard, type WebCardItem, type WebCardLine } from "./web-card.ts";

export type {
	WebCard,
	WebCardBar,
	WebCardItem,
	WebCardLine,
} from "./web-card.ts";
export { isWebCard, WEB_CARD_VERSION } from "./web-card.ts";

export type {
	ColorSpec,
	FocusConfig,
	LineConfig,
	ModuleConfig,
	RawRenderConfig,
	RenderConfig,
	ValueMapEntry,
} from "./config-render.ts";
export { loadRenderConfig, resetRenderConfigCache } from "./config-render.ts";
export { VALUE_MAP_FRAME_MS, piStateAnimationFrames, valueMapDisplay } from "./pi-state-frames.ts";
// The render-state vocabulary lives in the host-free aggregate.ts (a single
// source shared with the pi-panel sidebar / pi-web facets); re-exported here so
// render.ts keeps exporting what its callers import.
export type { RenderState } from "./aggregate.ts";

// ─── Tokyo Night palette (truecolor R;G;B) ───────────────────────────────────
const P = {
	fg: "194;202;245",
	fgDark: "169;177;214",
	comment: "86;95;137",
	dark5: "115;122;162",
	blue: "122;162;247",
	cyan: "125;207;255",
	blue5: "137;221;255",
	magenta: "187;154;247",
	purple: "157;124;216",
	orange: "255;158;100",
	yellow: "224;175;104",
	green: "158;206;106",
	green1: "115;218;202",
	red: "247;118;142",
} as const;

const RGB_RE = /^\d{1,3};\d{1,3};\d{1,3}$/;
function palette(name: string): string {
	if ((P as Record<string, string>)[name] !== undefined) return (P as Record<string, string>)[name];
	if (RGB_RE.test(name)) return name;
	return P.fg;
}
let forceColor: string | null = null;
const c = (rgb: string, s: string): string => (s === "" ? "" : `\x1b[38;2;${forceColor ?? rgb}m${s}\x1b[0m`);

// ─── shared kernel state ─────────────────────────────────────────────────────
// Every extension importing this module must observe the same state, but Pi
// loads each extension with its own jiti module cache (`moduleCache: false`),
// so plain module-level variables would fork per extension (pi-status's
// setRenderState would be invisible to pi-panel's renderLines). The mutable
// kernel state therefore lives in one process-global slot.
const KERNEL_KEY = Symbol.for("pi-status.render.kernel.v1");
/** Bump when KernelState gains fields so a `/reload`ed newer module backfills them. */
const KERNEL_VERSION = 3;

interface KernelState {
	/** Shape version of the process-global kernel; see kernel(). */
	kernelVersion: number;
	// valueMap animation
	valueMapAnimationPending: boolean;
	frameTicker: ReturnType<typeof setInterval> | null;
	// per-message timing
	requestStart: number | null;
	msgStart: number | null;
	firstToken: number | null;
	lastTiming: { ttft: number | null; tps: number | null };
	prefillTotalMs: number;
	decodeTotalMs: number;
	timingMeasured: boolean;
	tpsOutSum: number;
	tpsMsSum: number;
	ttftHistory: number[];
	// task elapsed timing
	taskStartedAt: number | null;
	lastTaskElapsedMs: number | null;
	sessionTaskTotalMs: number;
	elapsedTicker: ReturnType<typeof setInterval> | null;
	// render state / focus / clock / invalidation
	renderState: RenderState;
	renderFocused: boolean;
	renderClock: () => number;
	renderListeners: Set<() => void>;
	// extension statuses published through setExternalStatus (ext-status modules)
	externalStatuses: Map<string, string>;
	// presentation defaults external extensions registered for their own keys
	extStatusSources: Map<string, ExtStatusSource>;
	// git branch cache + watchers, keyed by the cwd the caller asked about
	branchCache: Map<string, { branch: string | null; at: number; dir: string | null }>;
	branchWatchers: Map<string, FSWatcher>;
}

function createKernelState(): KernelState {
	return {
		kernelVersion: KERNEL_VERSION,
		valueMapAnimationPending: false,
		frameTicker: null,
		requestStart: null,
		msgStart: null,
		firstToken: null,
		lastTiming: { ttft: null, tps: null },
		prefillTotalMs: 0,
		decodeTotalMs: 0,
		timingMeasured: false,
		tpsOutSum: 0,
		tpsMsSum: 0,
		ttftHistory: [],
		taskStartedAt: null,
		lastTaskElapsedMs: null,
		sessionTaskTotalMs: 0,
		elapsedTicker: null,
		renderState: "idle",
		renderFocused: true,
		renderClock: () => Date.now(),
		renderListeners: new Set(),
		externalStatuses: new Map(),
		extStatusSources: new Map(),
		branchCache: new Map(),
		branchWatchers: new Map(),
	};
}

function kernel(): KernelState {
	const host = globalThis as unknown as Record<symbol, KernelState | undefined>;
	const existing = host[KERNEL_KEY];
	if (!existing) {
		const fresh = createKernelState();
		host[KERNEL_KEY] = fresh;
		return fresh;
	}
	if (existing.kernelVersion !== KERNEL_VERSION) {
		// pi loads extensions with separate jiti caches, so the kernel outlives
		// `/reload` on globalThis. A process that started on an older build can
		// hold a kernel object missing newer fields (e.g. externalStatuses);
		// backfill those fields from a fresh state instead of handing callers an
		// incomplete kernel (`undefined.get(...)`).
		const fresh = createKernelState();
		const target = existing as unknown as Record<string, unknown>;
		for (const key of Object.keys(fresh) as Array<keyof KernelState>) {
			if (target[key] === undefined) target[key] = fresh[key];
		}
		target.kernelVersion = KERNEL_VERSION;
	}
	return existing;
}

function startFrameTicker(): void {
	if (kernel().frameTicker) return;
	const timer = setInterval(() => notifyRenderInvalidation(), VALUE_MAP_FRAME_MS);
	if (typeof timer.unref === "function") timer.unref();
	kernel().frameTicker = timer;
}

function stopFrameTicker(): void {
	const timer = kernel().frameTicker;
	if (!timer) return;
	clearInterval(timer);
	kernel().frameTicker = null;
}

/** True while an animated valueMap entry is on screen and the frame ticker runs. */
export function isValueMapAnimationActive(): boolean {
	return kernel().frameTicker !== null;
}

// ─── formatters ──────────────────────────────────────────────────────────────
function fmtTok(n: number): string {
	if (n < 1000) return String(n);
	if (n < 10000) return `${(n / 1000).toFixed(1)}k`;
	if (n < 1000000) return `${Math.round(n / 1000)}k`;
	if (n < 10000000) return `${(n / 1000000).toFixed(1)}M`;
	return `${Math.round(n / 1000000)}M`;
}
function fmtHms(ms: number): string {
	const totalSec = Math.max(0, Math.round(ms / 1000));
	const h = Math.floor(totalSec / 3600);
	const m = Math.floor((totalSec % 3600) / 60);
	const s = totalSec % 60;
	if (h > 0) return `${h}h${m}m${s}s`;
	if (m > 0) return `${m}m${s}s`;
	return `${s}s`;
}
function fmtCwd(cwd: string, home: string | undefined): string {
	if (!home) return cwd;
	const resolvedCwd = resolve(cwd);
	const resolvedHome = resolve(home);
	const rel = relative(resolvedHome, resolvedCwd);
	const inside = rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
	if (!inside) return cwd;
	return rel === "" ? "~" : `~${sep}${rel}`;
}
const THINK_SHORT: Record<string, string> = {
	off: "off", minimal: "min", low: "low", medium: "med", high: "high", xhigh: "xh", max: "max",
};

function currentThinking(ctx: any): string {
	try {
		const branch: any[] = ctx.sessionManager.getBranch();
		for (let i = branch.length - 1; i >= 0; i--) {
			if (branch[i]!.type === "thinking_level_change") {
				return THINK_SHORT[branch[i]!.thinkingLevel] ?? branch[i]!.thinkingLevel;
			}
		}
	} catch { /* ignore */ }
	return "med";
}

function progressBar(pct: number | null, cells: number, color: string): string {
	const filled = pct == null ? 0 : Math.round((pct / 100) * cells);
	return `[${c(color, "█".repeat(filled))}${c(P.comment, "░".repeat(cells - filled))}]`;
}

// Shared grapheme segmenter for from-start truncation (paths are short; few calls).
const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// ─── public render surface ───────────────────────────────────────────────────
export type RenderFocus = "focused" | "unfocused";
export interface RenderOptions { lines?: LineConfig[]; focus?: RenderFocus; }

export interface TaskTiming {
	elapsed: number | null;
	elapsedTotal: number;
	ttft: number | null;
	tps: number | null;
	ttftAvg: number | null;
	tpsAvg: number | null;
	prefill: number | null;
	decode: number | null;
	measured: boolean;
}

// ─── source registry ────────────────────────────────────────────────────────
interface SourceContext {
	ctx: any;
	model: any;
	focus: RenderFocus;
	usage: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; ch: number | null };
	ctxUsage: any;
	ctxEstimated: boolean;  // true when ctxUsage was estimated (post-compaction), not from a real response
	timing: {
		ttft: number | null;
		tps: number | null;
		prefill: number | null;  // session total prefill (TTFT) ms, null until first measurement
		decode: number | null;   // session total decode ms, null until first measurement
		measured: boolean;
	};
	timingAvg: { ttft: number | null; tps: number | null };
	task: { elapsed: number | null; elapsedTotal: number };
}

function fetchSource(source: string, sc: SourceContext, mc: ModuleConfig): any {
	switch (source) {
		case "session.cwd": return fmtCwd(sc.ctx.sessionManager.getCwd(), process.env.HOME || process.env.USERPROFILE);
		case "session.name": return sc.ctx.sessionManager.getSessionName();
		case "footer.branch": return readGitBranch(sc.ctx?.sessionManager?.getCwd?.() ?? sc.ctx?.cwd);
		case "model.id": return sc.model?.id ?? null;
		case "thinking": return currentThinking(sc.ctx);
		case "usage.input": return sc.usage.input;
		case "usage.output": return sc.usage.output;
		case "usage.cacheRead": return sc.usage.cacheRead;
		case "usage.cacheWrite": return sc.usage.cacheWrite;
		case "usage.ch": return sc.usage.ch;
		case "usage.cost": return sc.usage.cost;
		case "ctx.percent": return sc.ctxUsage?.percent ?? null;
		case "ctx.tokens": return sc.ctxUsage?.tokens ?? null;
		case "ctx.window": return sc.ctxUsage?.contextWindow ?? sc.model?.contextWindow ?? 0;
		case "ctx.nums": {
			const t = sc.ctxUsage?.tokens ?? null;
			const w = sc.ctxUsage?.contextWindow ?? sc.model?.contextWindow ?? 0;
			return `${t == null ? "?" : fmtTok(t)}/${fmtTok(w)}`;
		}
		case "ttft": return sc.timing.ttft;
		case "ttft.avg": return sc.timingAvg.ttft;
		case "prefill": return sc.timing.prefill;
		case "decode": return sc.timing.decode;
		case "tps": return sc.timing.tps;
		case "tps.avg": return sc.timingAvg.tps;
		case "task.elapsed": return sc.task.elapsed;
		case "task.elapsedTotal": return sc.task.elapsedTotal;
		case "task.breakdown": return taskBreakdownText(sc.timing);
		case "ext-status": return getExternalStatuses().get(mc.key ?? "") ?? null;
		case "state": return kernel().renderState;
		case "literal": return mc.text ?? "";
		case "focus": return sc.focus;
		default: return null;
	}
}

// Session prefill/decode totals as the "(prefill/decode)" parens, or null
// until the first real measurement. Same text the `breakdown` flag appends
// inline to task.elapsedTotal, exposed as its own source so it can live in a
// separate module with its own (lower) drop priority.
function taskBreakdownText(timing: SourceContext["timing"]): string | null {
	if (!timing.measured) return null;
	const pre = fmtHms(Math.max(0, timing.prefill ?? 0));
	const dec = fmtHms(Math.max(0, timing.decode ?? 0));
	return `(${pre}/${dec})`;
}

function resolveColor(spec: ColorSpec | undefined, value: any): string {
	if (spec == null) return P.fg;
	if (typeof spec === "string") return palette(spec);
	if ("map" in spec) {
		const v = spec.map[value == null ? "" : String(value)];
		return palette(v ?? spec.default);
	}
	if ("thresholds" in spec) {
		const n = typeof value === "number" ? value : null;
		for (const t of spec.thresholds) {
			if (n == null) continue;
			if (t.op === "gte" && n >= t.n) return palette(t.color);
			if (t.op === "gt" && n > t.n) return palette(t.color);
			if (t.op === "lte" && n <= t.n) return palette(t.color);
			if (t.op === "lt" && n < t.n) return palette(t.color);
		}
		return palette(spec.default);
	}
	return P.fg;
}

function formatValue(format: string | undefined, raw: any, nullText: string | undefined): string {
	if (raw === null || raw === undefined || raw === "") return nullText ?? "";
	if (!format || format === "raw") return String(raw);
	const n = typeof raw === "number" ? raw : Number(raw);
	const num = Number.isFinite(n) ? n : 0;
	switch (format) {
		case "tok": return fmtTok(num);
		case "pct": return `${Math.round(num)}%`;
		case "sec0": return `${Math.round(num / 1000)}s`;
		case "sec1": return `${(num / 1000).toFixed(1)}s`;
		case "hms": return fmtHms(num);
		case "tps1": return `${num.toFixed(1)}tok/s`;
		case "dollars3": return `$${num.toFixed(3)}`;
		case "int": return `${Math.round(num)}`;
		default: return String(raw);
	}
}

// Sources whose value can be an estimate (vs. exact window / real usage).
const ESTIMATED_CTX_SOURCES = new Set(["ctx.percent", "ctx.tokens", "ctx.nums", "ctx.bar"]);
function estimatePrefix(mc: ModuleConfig, sc: SourceContext): string {
	if (!sc.ctxEstimated || !ESTIMATED_CTX_SOURCES.has(mc.source)) return "";
	return mc.estimateMarker ?? "≈";
}
// When a value is estimated, swap in estimateColor so estimates read differently
// from real usage even without a text marker.
function moduleColor(mc: ModuleConfig, sc: SourceContext, raw: any): string {
	return resolveColor(sc.ctxEstimated && mc.estimateColor ? mc.estimateColor : mc.color, raw);
}

function renderModule(mc: ModuleConfig, sc: SourceContext): { text: string; parts?: { glyphPart: string; plainBody: string; color: string } } {
	try {
		if (mc.source === "ctx.bar") {
			const pct = sc.ctxUsage?.percent ?? null;
			const color = moduleColor(mc, sc, pct);
			return { text: `${c(color, estimatePrefix(mc, sc))}${progressBar(pct, mc.cells ?? 8, color)}` };
		}
		if (mc.source === "focus" && mc.glyph) {
			return { text: c(resolveColor(mc.color, sc.focus), mc.glyph) };
		}
		const raw = fetchSource(mc.source, sc, mc);
		const mapped = raw === null || raw === undefined ? undefined : mc.valueMap?.[String(raw)];
		if (Array.isArray(mapped)) kernel().valueMapAnimationPending = true;
		const displayValue = mapped === undefined ? raw : valueMapDisplay(mapped, renderClock());
		const formatted = formatValue(mc.format, displayValue, mc.nullText);
		if (formatted === "") return { text: "" };
		let body = `${estimatePrefix(mc, sc)}${mc.prefix ?? ""}${formatted}${mc.suffix ?? ""}`;
		// Elapsed total can carry a "(prefill/decode)" breakdown: the two windows
		// run from request start → first token and first token → message end, so
		// tool execution time is excluded. Colored separately (default: dim) by
		// emitting an inner color that resets at the end of the body.
		if (mc.breakdown && mc.source === "task.elapsedTotal" && sc.timing.measured) {
			const breakdown = taskBreakdownText(sc.timing);
			if (breakdown) body += c(resolveColor(mc.breakdownColor ?? "comment", raw), breakdown);
		}
		const color = moduleColor(mc, sc, raw);
		const glyphPart = mc.glyph ? `${c(color, mc.glyph)} ` : "";
		const text = glyphPart + (body ? c(color, body) : "");
		// Expose plain parts so the layout can ellipsis the *front* (keep the tail)
		// when truncate === "start" — e.g. a long cwd shows "…/pi-statusline".
		const parts = mc.truncate === "start" ? { glyphPart, plainBody: body, color } : undefined;
		return { text, parts };
	} catch {
		return { text: "" };
	}
}

// ─── web card model ──────────────────────────────────────────────────────────
// Same resolved render config and data sources as renderLines(), but emits a
// structured, ANSI-free model for browser clients (native chips / bars instead
// of terminal text). `glyph` is intentionally dropped: Nerd Font codepoints do
// not render in the browser and the web surface supplies its own visuals.
function renderModuleWeb(
	mc: ModuleConfig,
	sc: SourceContext,
	key: string,
): WebCardItem | null {
	try {
		if (mc.source === "focus" && mc.glyph) return null;
		const base = {
			key,
			source: mc.source,
			group: mc.group ?? 0,
			priority: mc.priority ?? 50,
		};
		if (mc.source === "ctx.bar") {
			const pct = sc.ctxUsage?.percent ?? null;
			const color = moduleColor(mc, sc, pct);
			const cells = Math.max(0, Math.min(40, Math.trunc(mc.cells ?? 8)));
			const clamped = pct == null ? 0 : Math.max(0, Math.min(100, pct));
			const filled = pct == null ? 0 : Math.round((clamped / 100) * cells);
			const item: WebCardItem = {
				...base,
				text: `${estimatePrefix(mc, sc)}[${"█".repeat(filled)}${"░".repeat(cells - filled)}]`,
				color,
				bar: {
					percent: pct,
					cells,
					...(sc.ctxEstimated ? { estimated: true } : {}),
				},
			};
			if (sc.ctxEstimated) item.estimated = true;
			return item;
		}
		const raw = fetchSource(mc.source, sc, mc);
		const mapped = raw === null || raw === undefined ? undefined : mc.valueMap?.[String(raw)];
		const displayValue = mapped === undefined ? raw : valueMapDisplay(mapped, renderClock());
		const formatted = formatValue(mc.format, displayValue, mc.nullText);
		if (formatted === "") return null;
		let text = `${estimatePrefix(mc, sc)}${mc.prefix ?? ""}${formatted}${mc.suffix ?? ""}`;
		if (mc.breakdown && mc.source === "task.elapsedTotal" && sc.timing.measured) {
			const breakdown = taskBreakdownText(sc.timing);
			if (breakdown) text += breakdown;
		}
		const color = moduleColor(mc, sc, raw);
		const item: WebCardItem = { ...base, text, color };
		if (mc.source === "ext-status") item.extKey = mc.key ?? "";
		if (mc.source === "state") item.state = raw as RenderState;
		if (mc.lead === true) item.lead = true;
		if (sc.ctxEstimated && ESTIMATED_CTX_SOURCES.has(mc.source)) item.estimated = true;
		if (mc.truncate === "start" || mc.truncate === "end") item.truncate = mc.truncate;
		// Deliberately no raw `value`: daemon-side dedupe (sameCard) compares
		// JSON, so a clock-derived raw field (e.g. elapsedTotal ms) would change
		// every call even when the formatted text is identical and spin the
		// card-publisher/store-watch feedback loop.
		return item;
	} catch {
		return null;
	}
}

/**
 * Structured counterpart of renderLines() for web UIs: same config/source
 * resolution, no ANSI, no Nerd Font glyphs, and `ctx.bar` carries its numeric
 * percentage so browsers can draw a real progress bar.
 */
export function renderWebCard(
	ctx: ExtensionContext,
	opts?: RenderOptions,
): WebCard {
	const cfg = withRegisteredSources(loadRenderConfig(ctx));
	const lines = opts?.lines ?? cfg.lines;
	const resolved: RenderFocus = opts?.focus
		?? (!cfg.focus.enabled || kernel().renderFocused ? "focused" : "unfocused");
	const sc = buildSourceContext(ctx, resolved);
	const itemsFor = (names: string[] | undefined): WebCardItem[] => {
		const out: WebCardItem[] = [];
		for (const name of names ?? []) {
			const mc = cfg.modules[name];
			if (!mc) continue;
			const item = renderModuleWeb(mc, sc, name);
			if (item !== null && item.text !== "") out.push(item);
		}
		return out;
	};
	const webLines: WebCardLine[] = [];
	for (const line of lines) {
		if (line.full !== undefined) {
			const full = itemsFor(line.full);
			if (full.length > 0) webLines.push({ full });
			continue;
		}
		const left = itemsFor(line.left);
		const right = itemsFor(line.right);
		if (left.length === 0 && right.length === 0) continue;
		const webLine: WebCardLine = {};
		if (left.length > 0) webLine.left = left;
		if (right.length > 0) webLine.right = right;
		webLines.push(webLine);
	}
	return { version: WEB_CARD_VERSION, lines: webLines };
}

// ─── layout items ───────────────────────────────────────────────────────────
interface Item {
	key: string;
	pri: number;
	group: number;
	text: string;
	// present when the module opts into truncate: "start"
	truncateFromStart?: boolean;
	// present when the module explicitly opts into truncate: "end"
	truncateFromEnd?: boolean;
	plainBody?: string;
	color?: string;
	glyphPart?: string;
}

function buildItems(names: string[] | undefined, sc: SourceContext, cfg: RenderConfig): Item[] {
	return (names ?? []).map((name) => {
		const mc = cfg.modules[name];
		const r = mc ? renderModule(mc, sc) : { text: "" };
		const item: Item = {
			key: name,
			pri: mc?.priority ?? 50,
			group: mc?.group ?? 0,
			text: r.text,
		};
		if (r.parts) {
			item.truncateFromStart = true;
			item.plainBody = r.parts.plainBody;
			item.color = r.parts.color;
			item.glyphPart = r.parts.glyphPart;
		}
		if (mc?.truncate === "end") item.truncateFromEnd = true;
		return item;
	});
}

function renderItems(items: Item[], kept: Set<string>, itemSp: string, groupSp: string): string {
	let out = "";
	let prev: Item | undefined;
	for (const it of items) {
		if (!kept.has(it.key)) continue;
		if (prev) out += prev.group !== it.group ? groupSp : itemSp;
		out += it.text;
		prev = it;
	}
	return out;
}
function itemsWidth(items: Item[], kept: Set<string>, itemSp: string, groupSp: string): number {
	return visibleWidth(renderItems(items, kept, itemSp, groupSp));
}
// Keep the visible tail of `plain` (≤ keepWidth columns), dropping leading graphemes.
function takeTrailingByWidth(plain: string, keepWidth: number): string {
	if (keepWidth <= 0 || !plain) return "";
	let w = 0;
	let out = "";
	const graphs = [...graphemeSegmenter.segment(plain)].map((s) => s.segment);
	for (let i = graphs.length - 1; i >= 0; i--) {
		const g = graphs[i]!;
		const gw = visibleWidth(g);
		if (w + gw > keepWidth) break;
		out = g + out;
		w += gw;
	}
	return out;
}

// Truncate a single rendered item from the front: keep the glyph (if any) and a
// tail of the body, prefixed by an ellipsis. A space follows the ellipsis so
// the wide "…" glyph doesn't crowd the kept tail ("… /pi-statusline").
// Preserves the module color (incl. focus-dim forceColor).
function renderTruncatedFromStart(it: Item, maxWidth: number, ellipsis: string): string {
	if (maxWidth <= 0) return "";
	const glyphPart = it.glyphPart ?? "";
	const glyphW = visibleWidth(glyphPart);
	const avail = maxWidth - glyphW;
	if (avail <= 0) return truncateToWidth(glyphPart, maxWidth, ellipsis);
	const body = it.plainBody ?? "";
	const color = it.color ?? P.fg;
	if (visibleWidth(body) <= avail) return glyphPart + (body ? c(color, body) : "");
	const prefix = `${ellipsis} `;
	const pW = visibleWidth(prefix);
	// Not enough room for the spaced ellipsis plus at least one tail char:
	// fall back to a bare (clipped) ellipsis, matching the end-truncation path.
	if (avail < pW + 1) return truncateToWidth(c(color, ellipsis), maxWidth, "");
	return glyphPart + c(color, prefix + takeTrailingByWidth(body, avail - pW));
}

// Truncate a single item's text, honoring per-module truncate direction.
function truncItemText(it: Item, maxWidth: number, ellipsis: string): string {
	if (it.truncateFromStart && maxWidth > 0) return renderTruncatedFromStart(it, maxWidth, ellipsis);
	return truncateToWidth(it.text, maxWidth, ellipsis);
}

function fitLine(items: Item[], width: number, itemSp: string, groupSp: string): string {
	const live = items.filter((it) => visibleWidth(it.text) > 0);
	const liveSet = new Set(live.map((it) => it.key));
	if (itemsWidth(live, liveSet, itemSp, groupSp) <= width) return renderItems(live, liveSet, itemSp, groupSp);
	// Items that opt into end-truncation are kept and ellipsized instead of
	// being dropped when the line overflows.
	const droppable = live.filter((it) => it.pri < 90 && !it.truncateFromEnd).sort((a, b) => a.pri - b.pri);
	const kept = new Set(liveSet);
	for (const it of droppable) {
		kept.delete(it.key);
		if (itemsWidth(live, kept, itemSp, groupSp) <= width) return renderItems(live, kept, itemSp, groupSp);
	}
	if (live.length === 1 && kept.has(live[0]!.key) && live[0]!.truncateFromStart) {
		return renderTruncatedFromStart(live[0]!, width, "…");
	}
	return truncateToWidth(renderItems(live, kept, itemSp, groupSp), width);
}
function splitLine(
	leftItems: Item[], rightItems: Item[], width: number,
	leftSp: string, rightSp: string, groupSp: string,
): string {
	const lLive = leftItems.filter((it) => visibleWidth(it.text) > 0);
	const rLive = rightItems.filter((it) => visibleWidth(it.text) > 0);
	const lAll = new Set(lLive.map((it) => it.key));
	const rAll = new Set(rLive.map((it) => it.key));
	const build = (lKept: Set<string>, rKept: Set<string>): { ok: boolean; line: string } => {
		const left = renderItems(lLive, lKept, leftSp, groupSp);
		const right = renderItems(rLive, rKept, rightSp, groupSp);
		const lw = visibleWidth(left);
		const rw = visibleWidth(right);
		const gap = lw > 0 && rw > 0 ? 1 : 0;
		if (lw + gap + rw <= width) return { ok: true, line: left + " ".repeat(width - lw - rw) + right };
		return { ok: false, line: "" };
	};
	const full = build(lAll, rAll);
	if (full.ok) return full.line;
	if (lLive.length === 1 && rLive.length > 0) {
		const right = renderItems(rLive, rAll, rightSp, groupSp);
		const rw = visibleWidth(right);
		const maxLeft = width - rw - 1;
		if (maxLeft >= 4) {
			const leftTrunc = truncItemText(lLive[0]!, maxLeft, "…");
			if (visibleWidth(leftTrunc) + 1 + rw <= width) {
				return leftTrunc + " ".repeat(width - visibleWidth(leftTrunc) - rw) + right;
			}
		}
	}
	// Items that opt into end-truncation are kept and ellipsized instead of
	// being dropped when the line overflows.
	const droppable = [
		...lLive.filter((it) => it.pri < 90 && !it.truncateFromEnd),
		...rLive.filter((it) => it.pri < 90 && !it.truncateFromEnd),
	].sort((a, b) => a.pri - b.pri);
	const lKept = new Set(lAll);
	const rKept = new Set(rAll);
	for (const it of droppable) {
		if (lKept.has(it.key)) lKept.delete(it.key);
		else rKept.delete(it.key);
		const res = build(lKept, rKept);
		if (res.ok) return res.line;
	}
	const right = renderItems(rLive, rKept, rightSp, groupSp);
	const rw = visibleWidth(right);
	const gap = rw > 0 ? 1 : 0;
	const maxLeft = Math.max(0, width - rw - gap);
	const leftSingle = lLive.length === 1 && lKept.has(lLive[0]!.key) ? lLive[0]! : null;
	const leftTrunc = leftSingle
		? truncItemText(leftSingle, maxLeft, "…")
		: truncateToWidth(renderItems(lLive, lKept, leftSp, groupSp), maxLeft, "…");
	const line = leftTrunc + " ".repeat(Math.max(0, width - visibleWidth(leftTrunc) - rw)) + right;
	// Final clip: when the right block alone is wider than `width` (tiny
	// widths), never return an over-wide line. No-op whenever the line fits.
	return visibleWidth(line) <= width ? line : truncateToWidth(line, width);
}

// ─── per-message timing state (stored in the shared kernel) ──────────────────
// Session totals for the elapsed breakdown. Prefill = request start → first
// token (prompt processing + queueing); decode = first token → message end
// (generation). Tool execution happens between messages, so neither window
// covers it. Only real measurements are accumulated (see noteMessageEnd); when a
// buffering gateway flushes the response in one burst, the first-token → end
// window is unusable, so decode falls back to (request time - ttft) and the pair
// still adds up to the measured response time.
// Aggregate (weighted) TPS: Σ output tokens / Σ generation ms — robust against
// burst-delivered responses, unlike a mean of per-message rates.
// No real model sustains this; above it the "first token → end" window must be
// an artifact of a buffering gateway that flushes the whole response at once.
export const MAX_PLAUSIBLE_TPS = 1000;

// ─── render state / focus / clock / invalidation ─────────────────────────────
const RENDER_STATES: readonly RenderState[] = ["idle", "gen", "waiting", "done"];

export function setRenderState(state: RenderState): void {
	if (!RENDER_STATES.includes(state)) return;
	const k = kernel();
	if (state === k.renderState) return;
	k.renderState = state;
	notifyRenderInvalidation();
}

export function getRenderState(): RenderState {
	return kernel().renderState;
}

export function setRenderFocus(focused: boolean): void {
	if (typeof focused !== "boolean") return;
	const k = kernel();
	if (focused === k.renderFocused) return;
	k.renderFocused = focused;
	notifyRenderInvalidation();
}

export function isRenderFocused(): boolean {
	return kernel().renderFocused;
}

export function subscribeRenderInvalidation(listener: () => void): () => void {
	const listeners = kernel().renderListeners;
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function notifyRenderInvalidation(): void {
	for (const listener of [...kernel().renderListeners]) {
		try {
			listener();
		} catch { /* ignore */ }
	}
}

// Test hook: injected clock (Date.now by default).
export function setRenderClock(now: (() => number) | undefined): void {
	kernel().renderClock = now ?? (() => Date.now());
}

function renderClock(): number {
	return kernel().renderClock();
}

// ─── extension statuses (ext-status modules) ─────────────────────────────────
// The one place extensions publish footer statuses: pi-orchestrate, pi-service-tier,
// pi-title and pi-metrics call setExternalStatus(key, text) instead of
// ctx.ui.setStatus(), and every surface that renders lines (footer shell, sidebar
// cards) reads them from this kernel — one write, one read, no second copy to drift.

/** Publish an extension status under `key`; `undefined` (or "") clears it. */
export function setExternalStatus(key: string, text: string | undefined): void {
	if (typeof key !== "string" || key.length === 0) return;
	const k = kernel();
	const map = k.externalStatuses;
	const next = text === undefined || text === null || text === "" ? undefined : String(text);
	if (map.get(key) === next) return;
	if (next === undefined) map.delete(key);
	else map.set(key, next);
	notifyRenderInvalidation();
}

/** Live map of published extension statuses (`ext-status` modules read it by `key`). */
export function getExternalStatuses(): Map<string, string> {
	return kernel().externalStatuses;
}

/** Drop every published status (tests / session teardown). */
export function clearExternalStatuses(): void {
	const k = kernel();
	if (k.externalStatuses.size === 0) return;
	k.externalStatuses.clear();
	notifyRenderInvalidation();
}

/**
 * Presentation an extension can register for its own ext-status key: how its
 * segment looks when the render config's module for that key only names
 * `source: "ext-status"` + `key`. Whatever the module config spells out itself
 * wins over the registration, so a user can still restyle any key locally.
 */
export interface ExtStatusSource {
	/** Nerd Font glyph rendered before the value (never part of a web card) */
	glyph?: string;
	/** palette name / `"R;G;B"` / map / thresholds (default: the module's color) */
	color?: ColorSpec;
	/** drop priority when the line overflows (default: the module's priority) */
	priority?: number;
}

/**
 * ext-status key of the generic "lead" slot: the module pi-status's shipped
 * `config.json` puts right before the title on line 0 and marks `lead: true`, so
 * web cards hoist it into the card header. An extension that owns the leading
 * identity of a session publishes its display text under this key and registers
 * the segment's presentation with `registerExtStatusSource`. Nothing is
 * published under it -> the slot renders nothing at all (no empty cell, no
 * spacer).
 */
export const LEAD_STATUS_KEY = "ext-lead";

/** Register the presentation the publisher of `key` asked for (merged into `ext-status` modules). */
export function registerExtStatusSource(key: string, source: ExtStatusSource): void {
	if (typeof key !== "string" || key.length === 0) return;
	const next: ExtStatusSource = {};
	if (typeof source?.glyph === "string" && source.glyph !== "") next.glyph = source.glyph;
	if (source?.color !== undefined) next.color = source.color;
	if (typeof source?.priority === "number" && Number.isFinite(source.priority)) next.priority = source.priority;
	kernel().extStatusSources.set(key, next);
	notifyRenderInvalidation();
}

/** Registered presentations, keyed by ext-status key. */
export function getExtStatusSources(): Map<string, ExtStatusSource> {
	return kernel().extStatusSources;
}

/** Forget every registered presentation (tests / teardown). */
export function clearExtStatusSources(): void {
	const k = kernel();
	if (k.extStatusSources.size === 0) return;
	k.extStatusSources.clear();
	notifyRenderInvalidation();
}

// Effective modules: a registered ext-status source supplies the glyph / color /
// priority its publisher asked for unless the render config's module sets that
// field itself. Never mutates the cached config (a fresh object only when a
// module actually changes).
function withRegisteredSources(cfg: RenderConfig): RenderConfig {
	const sources = getExtStatusSources();
	if (sources.size === 0) return cfg;
	let patched = false;
	const modules: Record<string, ModuleConfig> = {};
	for (const [name, mc] of Object.entries(cfg.modules)) {
		const reg = mc.source === "ext-status" ? sources.get(mc.key ?? "") : undefined;
		if (reg === undefined) {
			modules[name] = mc;
			continue;
		}
		const merged: ModuleConfig = { ...mc };
		if (merged.glyph === undefined && reg.glyph !== undefined) merged.glyph = reg.glyph;
		if (merged.color === undefined && reg.color !== undefined) merged.color = reg.color;
		if (merged.priority === undefined && reg.priority !== undefined) merged.priority = reg.priority;
		if (merged.glyph !== mc.glyph || merged.color !== mc.color || merged.priority !== mc.priority) patched = true;
		modules[name] = merged;
	}
	return patched ? { ...cfg, modules } : cfg;
}

// ─── git branch (footer.branch source) ───────────────────────────────────────
// pi used to hand the branch over inside its FooterDataProvider; we read it
// ourselves instead: walk up to the git dir, parse HEAD, cache for a second and
// watch the git dir so a `git switch` outside pi repaints the surfaces.

const BRANCH_CACHE_TTL_MS = 1000;

function findGitDir(startDir: string): string | null {
	let dir = resolve(startDir);
	for (let depth = 0; depth < 40; depth++) {
		const dot = join(dir, ".git");
		try {
			const st = statSync(dot);
			if (st.isDirectory()) return dot;
			if (st.isFile()) {
				const m = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(dot, "utf8"));
				return m ? resolve(dir, m[1]!) : null;
			}
		} catch { /* keep walking up */ }
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
	return null;
}

function readHeadBranch(gitDir: string): string | null {
	try {
		const head = readFileSync(join(gitDir, "HEAD"), "utf8").trim();
		const m = /^ref:\s*refs\/heads\/(.+)$/.exec(head);
		if (m) return m[1]!;
		if (/^[0-9a-f]{40,}$/i.test(head)) return head.slice(0, 7); // detached HEAD
	} catch { /* unreadable HEAD */ }
	return null;
}

function watchGitDir(gitDir: string): void {
	const k = kernel();
	if (k.branchWatchers.has(gitDir)) return;
	try {
		const w = watch(gitDir, { persistent: false }, (_event, filename) => {
			if (filename && filename !== "HEAD" && filename !== "packed-refs") return;
			for (const [cwd, entry] of [...k.branchCache]) {
				if (entry.dir === gitDir) k.branchCache.delete(cwd);
			}
			notifyRenderInvalidation();
		});
		w.on("error", () => { /* watchers are best-effort */ });
		w.unref?.();
		k.branchWatchers.set(gitDir, w);
	} catch { /* no watcher: the 1 s cache still picks changes up */ }
}

/** Current branch of the repo containing `cwd` (short sha when detached), or null. */
export function readGitBranch(cwd: string | undefined | null): string | null {
	if (!cwd) return null;
	const k = kernel();
	const now = Date.now();
	const cached = k.branchCache.get(cwd);
	if (cached && now - cached.at < BRANCH_CACHE_TTL_MS) return cached.branch;
	const dir = findGitDir(cwd);
	const branch = dir ? readHeadBranch(dir) : null;
	k.branchCache.set(cwd, { branch, at: now, dir });
	if (dir) watchGitDir(dir);
	return branch;
}

/** Forget cached branches (tests / cwd changes). */
export function resetGitBranchCache(): void {
	kernel().branchCache.clear();
}

// ─── task/turn lifecycle ─────────────────────────────────────────────────────
function startElapsedTicker(): void {
	if (kernel().elapsedTicker) return;
	const timer = setInterval(() => notifyRenderInvalidation(), 1000);
	if (typeof timer.unref === "function") timer.unref();
	kernel().elapsedTicker = timer;
}

function stopElapsedTicker(): void {
	const timer = kernel().elapsedTicker;
	if (!timer) return;
	clearInterval(timer);
	kernel().elapsedTicker = null;
}

export function beginTurn(): void {
	const k = kernel();
	if (k.taskStartedAt === null) k.taskStartedAt = renderClock();
	startElapsedTicker();
	notifyRenderInvalidation();
}

export function finishTurn(): void {
	const k = kernel();
	if (k.taskStartedAt !== null) {
		k.lastTaskElapsedMs = renderClock() - k.taskStartedAt;
		k.sessionTaskTotalMs += k.lastTaskElapsedMs;
	}
	k.taskStartedAt = null;
	stopElapsedTicker();
	stopFrameTicker();
	k.valueMapAnimationPending = false;
	notifyRenderInvalidation();
}

export function noteRequestStart(): void {
	kernel().requestStart = renderClock();
}

export function noteMessageStart(): void {
	const k = kernel();
	k.msgStart = k.requestStart;
	k.firstToken = null;
}

export function noteMessageUpdate(event: unknown): void {
	const type = (event as any)?.assistantMessageEvent?.type;
	const k = kernel();
	if (typeof type === "string" && type && /_delta$/.test(type) && k.firstToken === null) k.firstToken = renderClock();
}

export function noteMessageEnd(event: unknown): void {
	const msg = (event as any)?.message;
	const k = kernel();
	if (msg?.role === "assistant") {
		const output: number = msg?.usage?.output ?? 0;
		if (k.firstToken !== null && k.msgStart !== null) {
			const now = renderClock();
			const ttft = k.firstToken - k.msgStart;
			const genMs = Math.max(0, now - k.firstToken);
			let tps = genMs > 0 ? output / (genMs / 1000) : null;
			let msCounted = genMs;
			// Buffering gateway: the entire response arrived in one burst, so
			// "first token → end" is ~0. Fall back to end-to-end request
			// throughput (output / time since request start) instead.
			if (tps !== null && tps > MAX_PLAUSIBLE_TPS && now > k.msgStart) {
				msCounted = now - k.msgStart;
				tps = msCounted > 0 ? output / (msCounted / 1000) : null;
			}
			k.lastTiming = { ttft: ttft >= 0 ? ttft : null, tps };
			if (ttft >= 0) k.ttftHistory.push(ttft);
			if (tps !== null && output > 0 && msCounted > 0) {
				k.tpsOutSum += output;
				k.tpsMsSum += msCounted;
			}
			// Session totals for the elapsed breakdown. When the buffering
			// fallback kicked in, genMs is not a usable decode window; split the
			// measured request time into ttft + remainder so the pair still adds up.
			const requestMs = now - k.msgStart;
			const buffered = msCounted !== genMs;
			const ttftMs = ttft >= 0 ? ttft : 0;
			const decodeMs = buffered ? Math.max(0, requestMs - ttftMs) : genMs;
			k.prefillTotalMs += ttftMs;
			k.decodeTotalMs += decodeMs;
			k.timingMeasured = true;
			k.firstToken = null;
		}
	}
	k.requestStart = null;
	notifyRenderInvalidation();
}

export function noteThinkingLevel(): void {
	notifyRenderInvalidation();
}

export function resetTiming(): void {
	const k = kernel();
	k.lastTiming = { ttft: null, tps: null };
	k.tpsOutSum = 0;
	k.tpsMsSum = 0;
	k.ttftHistory.length = 0;
	k.prefillTotalMs = 0;
	k.decodeTotalMs = 0;
	k.timingMeasured = false;
	k.lastTaskElapsedMs = null;
	k.sessionTaskTotalMs = 0;
	k.taskStartedAt = null;
	k.requestStart = null;
	k.msgStart = null;
	k.firstToken = null;
	stopElapsedTicker();
	stopFrameTicker();
	k.valueMapAnimationPending = false;
	notifyRenderInvalidation();
}

export function currentTaskTiming(): TaskTiming {
	const k = kernel();
	const now = renderClock();
	const ttftAvg = k.ttftHistory.length ? k.ttftHistory.reduce((a, b) => a + b, 0) / k.ttftHistory.length : null;
	const tpsAvg = k.tpsMsSum > 0 ? k.tpsOutSum / (k.tpsMsSum / 1000) : null;
	return {
		elapsed: k.taskStartedAt !== null ? now - k.taskStartedAt : k.lastTaskElapsedMs,
		elapsedTotal: k.sessionTaskTotalMs + (k.taskStartedAt !== null ? now - k.taskStartedAt : 0),
		ttft: k.lastTiming.ttft,
		tps: k.lastTiming.tps,
		ttftAvg,
		tpsAvg,
		prefill: k.timingMeasured ? k.prefillTotalMs : null,
		decode: k.timingMeasured ? k.decodeTotalMs : null,
		measured: k.timingMeasured,
	};
}

function computeUsage(ctx: any) {
	let input = 0, output = 0, cacheRead = 0, cacheWrite = 0, cost = 0;
	try {
		const branch: any[] = ctx.sessionManager.getBranch();
		for (const e of branch) {
			if (e.type === "message" && e.message?.role === "assistant") {
				const u = e.message.usage ?? {};
				input += u.input ?? 0; output += u.output ?? 0;
				cacheRead += u.cacheRead ?? 0; cacheWrite += u.cacheWrite ?? 0;
				cost += e.message.cost?.total ?? u.cost?.total ?? 0;
			}
		}
	} catch { /* ignore */ }
	const denom = input + cacheRead + cacheWrite;
	const ch = denom > 0 ? (cacheRead / denom) * 100 : null;
	return { input, output, cacheRead, cacheWrite, cost, ch };
}

function buildSourceContext(ctx: any, focus: RenderFocus): SourceContext {
	const usage = computeUsage(ctx);
	const coreUsage = ctx.getContextUsage();
	// After compaction, the core deliberately reports tokens: null ("unknown")
	// until the next real LLM response, because the last assistant usage is
	// pre-compaction and can't anchor an estimate. Fall back to a per-message
	// char/4 estimate (compaction summary + kept tail) so the renderer can
	// still show a number, flagged as an estimate.
	let ctxUsage = coreUsage;
	let ctxEstimated = false;
	if (coreUsage && coreUsage.tokens == null) {
		try {
			const messages = buildSessionContext(ctx.sessionManager.getBranch()).messages;
			let tokens = 0;
			for (const m of messages) tokens += estimateTokens(m);
			const window = coreUsage.contextWindow ?? ctx.model?.contextWindow ?? 0;
			if (tokens > 0 && window > 0) {
				ctxUsage = { tokens, contextWindow: window, percent: (tokens / window) * 100 };
				ctxEstimated = true;
			}
		} catch { /* ignore */ }
	}
	const tt = currentTaskTiming();
	return {
		ctx,
		model: ctx.model,
		focus,
		usage,
		ctxUsage,
		ctxEstimated,
		timing: { ttft: tt.ttft, tps: tt.tps, prefill: tt.prefill, decode: tt.decode, measured: tt.measured },
		timingAvg: { ttft: tt.ttftAvg, tps: tt.tpsAvg },
		task: { elapsed: tt.elapsed, elapsedTotal: tt.elapsedTotal },
	};
}

// ─── render ──────────────────────────────────────────────────────────────────
export function renderLines(
	ctx: ExtensionContext,
	width: number,
	opts?: RenderOptions,
): string[] {
	const prevForceColor = forceColor;
	try {
		const cfg = withRegisteredSources(loadRenderConfig(ctx));
		const lines = opts?.lines ?? cfg.lines;
		const resolved: RenderFocus = opts?.focus
			?? (!cfg.focus.enabled || kernel().renderFocused ? "focused" : "unfocused");
		const sc = buildSourceContext(ctx, resolved);
		forceColor = resolved === "unfocused" && cfg.focus.dimUnfocused
			? palette(cfg.focus.unfocusedColor)
			: null;
		kernel().valueMapAnimationPending = false;
		const out = lines.map((line) => {
			const groupSp = line.groupSep ?? " │ ";
			const itemSp = line.sep ?? " ";
			const leftSp = line.sepLeft ?? itemSp;
			const rightSp = line.sepRight ?? itemSp;
			if (line.full) {
				return fitLine(buildItems(line.full, sc, cfg), width, itemSp, groupSp);
			}
			return splitLine(buildItems(line.left, sc, cfg), buildItems(line.right, sc, cfg), width, leftSp, rightSp, groupSp);
		});
		// Animate only while an array valueMap entry is actually on screen.
		if (kernel().valueMapAnimationPending) startFrameTicker();
		else stopFrameTicker();
		return out;
	} catch {
		return ["".padEnd(width)];
	} finally {
		forceColor = prevForceColor;
	}
}
