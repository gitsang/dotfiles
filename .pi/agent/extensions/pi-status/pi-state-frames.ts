/**
 * Host-free `piState` animation frames for consumers that run outside the pi
 * host module loader.
 *
 * pi-panel's sidebar is rendered by `sidebar-cli.ts`, which pi-panel spawns
 * with a plain `node` binary (tmux `run-shell` / `split-window`): there is no
 * virtual-module resolution for `@earendil-works/*` there, so anything the
 * sidebar imports must never value-import the host packages. render.ts and
 * config-render.ts do (`getAgentDir`, `truncateToWidth`, ...), so the two
 * things an animated sidebar row needs live here instead, with no host
 * dependency:
 *   - the valueMap frame clock (`VALUE_MAP_FRAME_MS` / `valueMapDisplay`,
 *     which render.ts re-exports — one source of truth for the cadence), and
 *   - a reader for the `piState` module's `gen` valueMap frames, layered like
 *     config-render.ts minus the project layer (the sidebar does not know the
 *     agent session's cwd):
 *       global      ~/.pi/agent/pi-status.json   → .render
 *       extension   <pi-status>/config.json      → .render (PI_STATUS_TEST_EXT_CONFIG overrides)
 */
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ValueMapEntry } from "./config-render.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

// ─── valueMap animation ──────────────────────────────────────────────────────
/** Milliseconds each frame of an array `valueMap` entry stays on screen. */
export const VALUE_MAP_FRAME_MS = 100;

/**
 * Resolve a `valueMap` entry at time `now`: a string is returned verbatim, an
 * array picks one frame by `Math.floor(now / VALUE_MAP_FRAME_MS) % length`
 * (deterministic, so a re-render at a later clock advances the animation).
 */
export function valueMapDisplay(entry: ValueMapEntry | undefined, now: number): string | undefined {
	if (entry === undefined) return undefined;
	if (!Array.isArray(entry)) return entry;
	if (entry.length === 0) return "";
	const step = Number.isFinite(now) ? Math.floor(now / VALUE_MAP_FRAME_MS) : 0;
	const index = ((step % entry.length) + entry.length) % entry.length;
	return entry[index] ?? "";
}

// ─── piState valueMap frames ─────────────────────────────────────────────────
function isObj(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === "object" && !Array.isArray(v);
}

/** `{ render: { modules: {...} } }` section of one config file, or null. */
function readRenderSection(path: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		return isObj(parsed) && isObj(parsed.render) ? parsed.render : null;
	} catch {
		return null;
	}
}

/** Same rule as pi's getAgentDir(): $PI_CODING_AGENT_DIR, else ~/.pi/agent. */
function agentDir(): string {
	const env = process.env.PI_CODING_AGENT_DIR;
	if (env !== undefined && env.length > 0) {
		return env.startsWith("~/") ? join(homedir(), env.slice(2)) : env;
	}
	return join(homedir(), ".pi", "agent");
}

function extensionConfigPath(): string {
	const override = process.env.PI_STATUS_TEST_EXT_CONFIG;
	return override !== undefined && override.length > 0 ? override : join(EXT_DIR, "config.json");
}

function statSignature(path: string): string {
	try {
		const st = statSync(path);
		return `${st.mtimeMs}:${st.size}`;
	} catch {
		return "-";
	}
}

let cache: { key: string; frames: readonly string[] | undefined } | null = null;

/**
 * Animation frames of the `piState` module's `gen` valueMap entry, or
 * `undefined` when no layer configures a non-empty array of strings (callers
 * fall back to a static glyph). Cached per config path + file signature, so
 * calling it on every rendered frame costs two stat calls, not two reads.
 */
export function piStateAnimationFrames(): readonly string[] | undefined {
	const globalPath = join(agentDir(), "pi-status.json");
	const extensionPath = extensionConfigPath();
	const key = `${globalPath}|${statSignature(globalPath)}|${extensionPath}|${statSignature(extensionPath)}`;
	if (cache !== null && cache.key === key) return cache.frames;
	let module: unknown;
	// Later layers override earlier ones per module (shallow per-module replace).
	for (const path of [globalPath, extensionPath]) {
		const modules = readRenderSection(path)?.modules;
		if (isObj(modules) && modules.piState !== undefined) module = modules.piState;
	}
	const valueMap = isObj(module) ? module.valueMap : undefined;
	const gen = isObj(valueMap) ? valueMap.gen : undefined;
	const frames =
		Array.isArray(gen) && gen.length > 0 && gen.every((frame) => typeof frame === "string")
			? (gen as readonly string[])
			: undefined;
	cache = { key, frames };
	return frames;
}
