/**
 * Render-config loader for the pi-status render kernel (render.ts).
 *
 * Layers (later overrides earlier):
 *   1. built-in defaults        DEFAULT_RENDER_RAW (the default 4-line footer + module set)
 *   2. global                   ~/.pi/agent/pi-status.json        → .render
 *   3. extension                <pi-status>/config.json           → .render (optional)
 *   4. project                  <cwd>/.pi/pi-status.json          → .render (trusted projects only)
 *
 * Each file is a plain object that MAY carry a `render` section:
 *   { "render": { "lines": [...], "modules": {...}, "focus": {...} } }
 * pi-status's own config keys (enabled/store/tmux/... — still read by
 * pi-status/index.ts) live in the same file and are ignored here. A missing,
 * unreadable or malformed layer is skipped. Merge semantics: `lines` replaces
 * wholesale, `modules` merges per key (shallow per-module replace, earlier-only
 * keys kept), `focus` merges per field. Component overrides (`opts.lines`) are
 * not config layers — callers pass them to renderLines().
 */

import { CONFIG_DIR_NAME, getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

// ─── config types ────────────────────────────────────────────────────────────
export type ColorSpec =
	| string
	| { map: Record<string, string>; default: string }
	| { thresholds: Array<{ op: "gte" | "gt" | "lte" | "lt"; n: number; color: string }>; default: string };

/** A valueMap value: a fixed display string, or an array of animation frames. */
export type ValueMapEntry = string | string[];

export interface ModuleConfig {
	source: string;
	key?: string;        // ext-status key
	text?: string;       // literal
	glyph?: string;
	format?: string;     // tok|pct|sec0|sec1|hms|tps1|dollars3|int|raw
	/** raw value -> display text/icon, or an array of frames animated at VALUE_MAP_FRAME_MS */
	valueMap?: Record<string, ValueMapEntry>;
	color?: ColorSpec;
	estimateColor?: ColorSpec;  // color used instead of color when the value is an estimate (post-compaction)
	prefix?: string;
	suffix?: string;
	breakdown?: boolean; // task.elapsedTotal: append "(prefill/decode)" totals
	breakdownColor?: ColorSpec; // color of the breakdown parens (default "comment")
	cells?: number;      // ctx.bar
	nullText?: string;   // shown when value is null/empty ("" => drop)
	estimateMarker?: string;  // prefix shown when value is an estimate (default "≈", "" disables)
	group?: number;
	priority?: number;   // drop priority when the line overflows (lower drops first; <90 can be dropped)
	truncate?: "start" | "end";  // which side to ellipsis when truncated (default "end")
	/** web cards: hoist this module's chip into the card header, before the title */
	lead?: boolean;
}

export interface LineConfig {
	left?: string[];
	right?: string[];
	full?: string[];
	sep?: string;        // item spacer for this line (both sides / full)
	sepLeft?: string;
	sepRight?: string;
	groupSep?: string;   // spacer between module groups on this line (default " │ ")
}

export interface FocusConfig {
	enabled: boolean;
	dimUnfocused: boolean;
	unfocusedColor: string;
}

export interface RawRenderConfig {
	lines?: LineConfig[];
	modules?: Record<string, ModuleConfig>;
	focus?: Partial<FocusConfig>;
}

export interface RenderConfig {
	lines: LineConfig[];
	modules: Record<string, ModuleConfig>;
	focus: FocusConfig;
}

export interface RenderConfigSources {
	globalPath: string;
	extensionPath: string;
	projectPath: string | null;
}

function isObj(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

// ─── DEFAULT config = the 4-line footer + default module set ─────────────────
export const DEFAULT_RENDER_RAW: RawRenderConfig = {
	lines: [
		{ left: ["cwd"], right: ["branch"], sepLeft: " ", sepRight: " " },
		{ left: ["title"], right: ["model", "thinking", "stier"], sepLeft: " ", sepRight: "  " },
		{
			left: ["tokIn", "tokOut", "cacheR", "cacheW", "cacheHit", "cost"],
			right: ["ctxLabel", "ctxBar", "ctxPct", "ctxNums"],
			sepLeft: "  ", sepRight: " ", groupSep: " │ ",
		},
		{ full: ["elapsed", "ttft", "ttftAvg", "tps", "tpsAvg"], sep: "  " },
	],
	modules: {
		cwd: { source: "session.cwd", color: "fg", truncate: "start", priority: 100 },
		title: { source: "session.name", color: "comment", priority: 30 },
		branch: { source: "footer.branch", color: "green", priority: 60 },
		model: { source: "model.id", color: "blue", priority: 95 },
		thinking: { source: "thinking", color: "magenta", priority: 40 },
		stier: {
			source: "ext-status", key: "service-tier", glyph: "\uf0e7",
			color: { map: { priority: "orange", flex: "blue", scale: "green", off: "comment" }, default: "fgDark" },
			priority: 35,
		},
		tokIn: { source: "usage.input", glyph: "\uf01b", format: "tok", color: "cyan", priority: 100 },
		tokOut: { source: "usage.output", glyph: "\uf01a", format: "tok", color: "green1", priority: 95 },
		cacheR: { source: "usage.cacheRead", glyph: "\udb84\ude5b", format: "tok", color: "blue5", priority: 50 },
		cacheW: { source: "usage.cacheWrite", glyph: "\udb84\ude59", format: "tok", color: "purple", priority: 40 },
		cacheHit: { source: "usage.ch", glyph: "\uf49b", format: "pct", nullText: "0%", color: "yellow", priority: 45 },
		cost: { source: "usage.cost", glyph: "\uef8d", format: "dollars3", color: "orange", priority: 70 },
		elapsed: {
			source: "task.elapsedTotal",
			glyph: "\uf2f2",
			format: "hms",
			nullText: "0s",
			color: "yellow",
			priority: 95,
		},
		ctxLabel: { source: "literal", text: "ctx", color: "comment", priority: 100 },
		ctxBar: {
			source: "ctx.bar", cells: 8,
			color: { thresholds: [{ op: "gte", n: 80, color: "red" }, { op: "gte", n: 50, color: "yellow" }], default: "green" },
			priority: 60,
		},
		ctxPct: {
			source: "ctx.percent", format: "pct", nullText: "?",
			color: { thresholds: [{ op: "gte", n: 80, color: "red" }, { op: "gte", n: 50, color: "yellow" }], default: "green" },
			priority: 95,
		},
		ctxNums: { source: "ctx.nums", color: "fgDark", priority: 40 },
		ttft: {
			source: "ttft", glyph: "\uf252", format: "sec1", nullText: "0.0s",
			color: { thresholds: [{ op: "gte", n: 3000, color: "red" }, { op: "gte", n: 1000, color: "yellow" }], default: "green" },
			priority: 100,
		},
		ttftAvg: { source: "ttft.avg", format: "sec1", prefix: "(avg ", suffix: ")", color: "comment", priority: 40 },
		tps: { source: "tps", glyph: "\uf0e4", format: "tps1", nullText: "0.0tok/s", color: "cyan", priority: 95 },
		tpsAvg: { source: "tps.avg", format: "tps1", prefix: "(avg ", suffix: ")", color: "comment", priority: 30 },
	},
};

// Merge one raw layer over another. Never mutates either input; non-object
// `lines`/`modules`/`focus` fields in the override leave the base untouched.
export function mergeRenderRaw(base: RawRenderConfig, override: RawRenderConfig | null | undefined): RawRenderConfig {
	const baseObj: Record<string, unknown> = isObj(base) ? base : {};
	const overObj: Record<string, unknown> = isObj(override) ? override : {};
	const baseModules = isObj(baseObj.modules) ? (baseObj.modules as Record<string, ModuleConfig>) : {};
	const overModules = isObj(overObj.modules) ? (overObj.modules as Record<string, ModuleConfig>) : {};
	const baseFocus = isObj(baseObj.focus) ? (baseObj.focus as Partial<FocusConfig>) : {};
	const overFocus = isObj(overObj.focus) ? (overObj.focus as Partial<FocusConfig>) : {};
	return {
		lines: Array.isArray(overObj.lines)
			? (overObj.lines as LineConfig[])
			: (baseObj.lines as LineConfig[] | undefined),
		modules: { ...baseModules, ...overModules },
		focus: { ...baseFocus, ...overFocus },
	};
}

// Resolve + light-validate a merged raw config into a fresh RenderConfig.
function validateRenderRaw(raw: RawRenderConfig): RenderConfig {
	const obj: Record<string, unknown> = isObj(raw) ? raw : {};
	const lines: LineConfig[] = Array.isArray(obj.lines)
		? [...(obj.lines as LineConfig[])]
		: [...DEFAULT_RENDER_RAW.lines!];
	const modules: Record<string, ModuleConfig> = isObj(obj.modules)
		? { ...(obj.modules as Record<string, ModuleConfig>) }
		: {};
	const fr: Partial<FocusConfig> = isObj(obj.focus) ? (obj.focus as Partial<FocusConfig>) : {};
	const focus: FocusConfig = {
		enabled: fr.enabled === true,
		dimUnfocused: !!fr.dimUnfocused,
		unfocusedColor: typeof fr.unfocusedColor === "string" ? fr.unfocusedColor : "comment",
	};
	return { lines, modules, focus };
}

export function resolveRenderConfigFromLayers(
	base: RawRenderConfig,
	layers: Array<RawRenderConfig | null | undefined>,
): RenderConfig {
	let raw: RawRenderConfig = isObj(base) ? base : {};
	for (const layer of layers) if (isObj(layer)) raw = mergeRenderRaw(raw, layer);
	return validateRenderRaw(raw);
}

export const DEFAULT_RENDER_CONFIG: RenderConfig = resolveRenderConfigFromLayers(DEFAULT_RENDER_RAW, []);

// Pull the `render` section out of a parsed pi-status config object. Anything
// else (missing render, non-object render, top-level array/string/null) -> null.
export function extractRenderSection(parsed: unknown): RawRenderConfig | null {
	if (!isObj(parsed)) return null;
	const section = parsed.render;
	return isObj(section) ? (section as RawRenderConfig) : null;
}

// Read one config file and return its `render` section. Missing file, malformed
// JSON, or no `render` section -> null (the layer is skipped).
export function readRenderSection(path: string): RawRenderConfig | null {
	try {
		const text = readFileSync(path, "utf8");
		return extractRenderSection(JSON.parse(text));
	} catch {
		return null;
	}
}

function isTrusted(ctx: ExtensionContext): boolean {
	try {
		return ctx.isProjectTrusted() === true;
	} catch {
		return false;
	}
}

export function extensionConfigPath(): string {
	const override = process.env.PI_STATUS_TEST_EXT_CONFIG;
	return override !== undefined && override.length > 0 ? override : join(EXT_DIR, "config.json");
}

export function renderConfigSources(ctx: ExtensionContext): RenderConfigSources {
	return {
		globalPath: join(getAgentDir(), "pi-status.json"),
		extensionPath: extensionConfigPath(),
		projectPath: isTrusted(ctx) ? join(ctx.cwd, CONFIG_DIR_NAME, "pi-status.json") : null,
	};
}

export function loadRenderConfigFromSources(sources: RenderConfigSources): RenderConfig {
	return resolveRenderConfigFromLayers(DEFAULT_RENDER_RAW, [
		readRenderSection(sources.globalPath),
		readRenderSection(sources.extensionPath),
		sources.projectPath ? readRenderSection(sources.projectPath) : null,
	]);
}

function statSignature(path: string): string {
	try {
		const st = statSync(path);
		return `${st.mtimeMs}:${st.size}`;
	} catch {
		return "-";
	}
}

function sourcesKey(sources: RenderConfigSources): string {
	return [
		`${sources.globalPath}|${statSignature(sources.globalPath)}`,
		`${sources.extensionPath}|${statSignature(sources.extensionPath)}`,
		sources.projectPath ? `${sources.projectPath}|${statSignature(sources.projectPath)}` : "-",
	].join("|");
}

let cache: { key: string; config: RenderConfig } | null = null;

/**
 * Cached resolve keyed by the config paths + their (mtimeMs:size) signatures.
 * Untouched files return the same RenderConfig reference. Edits that keep the
 * same byte size inside one mtime tick are not detected — call
 * resetRenderConfigCache() after such an edit (or after a /reload).
 */
export function loadRenderConfig(ctx: ExtensionContext): RenderConfig {
	const sources = renderConfigSources(ctx);
	const key = sourcesKey(sources);
	if (cache && cache.key === key) return cache.config;
	const config = loadRenderConfigFromSources(sources);
	cache = { key, config };
	return config;
}

export function resetRenderConfigCache(): void {
	cache = null;
}
