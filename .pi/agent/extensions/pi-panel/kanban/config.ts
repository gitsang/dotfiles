/**
 * kanban/config — the `kanban` block of pi-panel's config, read from the same
 * four layers as the rest of pi-panel (pi-panel/index.ts loadConfig):
 *
 *   built-in defaults
 *   ~/.pi/agent/pi-panel.json
 *   <extension dir>/config.json
 *   <cwd>/.pi/pi-panel.json        (trusted projects only)
 *
 * The block is `kanban: { enabled?, directory?, autoRegisterProjects? }`; a
 * project-level file may additionally carry `kanban.id` / `kanban.name`, which
 * is a HINT for auto-registration only — the project registry itself is always
 * the global `projects.json` under the kanban root, never a project file.
 *
 * This module is standalone so pi-panel/index.ts does not have to change (and
 * so nothing here imports the pi host): P3 wires it in with
 * `loadKanbanConfig({ cwd: ctx.cwd, isProjectTrusted: ctx.isProjectTrusted() })`.
 * Invalid values fall back to the defaults, like every other pi-panel config.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { AGENT_DIR_ENV, resolveKanbanDir } from "./io.ts";
import { isPlainObject, nonEmptyString, slugifyProjectId } from "./model.ts";

/** The pi-panel extension directory (one level above `kanban/`). */
export const EXTENSION_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Where a project's own pi-panel config lives, relative to its directory. */
export const PROJECT_CONFIG_RELATIVE = join(".pi", "pi-panel.json");

export interface RawKanbanConfig {
	enabled?: boolean;
	/** kanban root; empty/absent = `resolveKanbanDir()` (`~/.pi/agent/kanban`) */
	directory?: string;
	/** register a project on first use when no registry entry owns the cwd */
	autoRegisterProjects?: boolean;
	/** project-level HINT only: the id this directory wants to register under */
	id?: string;
	/** project-level HINT only: the display name to register under */
	name?: string;
}

export interface ResolvedKanbanConfig {
	enabled: boolean;
	/** absolute storage root (never empty) */
	directory: string;
	autoRegisterProjects: boolean;
}

export const KANBAN_CONFIG_DEFAULTS: ResolvedKanbanConfig = {
	enabled: true,
	directory: "",
	autoRegisterProjects: true,
};

function isStringRecord(value: unknown): value is Record<string, unknown> {
	return isPlainObject(value);
}

/** Keep only the recognised `kanban` keys of one layer; unknown ones are ignored. */
export function normalizeRawKanbanConfig(value: unknown): RawKanbanConfig | undefined {
	if (!isStringRecord(value)) return undefined;
	const out: RawKanbanConfig = {};
	if (typeof value.enabled === "boolean") out.enabled = value.enabled;
	if (typeof value.directory === "string") out.directory = value.directory;
	if (typeof value.autoRegisterProjects === "boolean") out.autoRegisterProjects = value.autoRegisterProjects;
	if (typeof value.id === "string" && value.id.trim().length > 0) out.id = value.id.trim();
	if (typeof value.name === "string" && value.name.trim().length > 0) out.name = value.name.trim();
	return Object.keys(out).length > 0 ? out : undefined;
}

/** Merge two `kanban` blocks field by field (the layer that comes later wins). */
export function mergeKanbanConfig(
	base: RawKanbanConfig | undefined,
	override: RawKanbanConfig | undefined,
): RawKanbanConfig | undefined {
	if (!override) return base;
	if (!base) return override;
	return { ...base, ...override };
}

/**
 * Resolve the `kanban` block of a merged raw pi-panel config. `directory` is
 * always absolute: an explicit value, else `resolveKanbanDir()` (which honours
 * `PI_KANBAN_DIR` and `PI_CODING_AGENT_DIR`).
 */
export function resolveKanbanConfig(
	raw: { kanban?: unknown } | null | undefined,
	opts: { dir?: string } = {},
): ResolvedKanbanConfig {
	const block = normalizeRawKanbanConfig(isPlainObject(raw) ? raw.kanban : undefined);
	const directory = typeof block?.directory === "string" && block.directory.trim().length > 0
		? resolve(block.directory.trim())
		: resolveKanbanDir(opts.dir);
	return {
		enabled: block?.enabled ?? KANBAN_CONFIG_DEFAULTS.enabled,
		directory,
		autoRegisterProjects: block?.autoRegisterProjects ?? KANBAN_CONFIG_DEFAULTS.autoRegisterProjects,
	};
}

function tryReadJson(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

export interface LoadKanbanConfigOptions {
	cwd?: string;
	/** include `<cwd>/.pi/pi-panel.json` (default false — pass ctx.isProjectTrusted()) */
	isProjectTrusted?: boolean;
	/** override `~/.pi/agent` (tests) */
	agentDir?: string;
	/** override the extension directory holding config.json (tests) */
	extensionDir?: string;
}

/** The config file layers, lowest priority first — mirrors pi-panel/index.ts. */
export function kanbanConfigFiles(opts: LoadKanbanConfigOptions = {}): string[] {
	const agentDir =
		nonEmptyString(opts.agentDir) ??
		nonEmptyString(process.env[AGENT_DIR_ENV]) ??
		join(homedir(), ".pi", "agent");
	const extensionDir = nonEmptyString(opts.extensionDir) ?? EXTENSION_DIR;
	const files = [join(agentDir, "pi-panel.json"), join(extensionDir, "config.json")];
	if (opts.isProjectTrusted === true && nonEmptyString(opts.cwd)) {
		files.push(join(opts.cwd as string, PROJECT_CONFIG_RELATIVE));
	}
	return files;
}

/** Read and merge the four layers, then resolve them. */
export function loadKanbanConfig(opts: LoadKanbanConfigOptions = {}): ResolvedKanbanConfig {
	let raw: RawKanbanConfig | undefined;
	for (const file of kanbanConfigFiles(opts)) {
		const parsed = tryReadJson(file);
		if (!isPlainObject(parsed)) continue;
		raw = mergeKanbanConfig(raw, normalizeRawKanbanConfig(parsed.kanban));
	}
	return resolveKanbanConfig({ kanban: raw });
}

export interface ProjectKanbanHint {
	/** project id this directory wants to register under (a slug) */
	id?: string;
	/** display name to register under */
	name?: string;
}

/**
 * The kanban HINT a project's own `.pi/pi-panel.json` declares, if any. Purely
 * advisory: it is passed to `ensureProject`, never read as a registry entry.
 */
export function readProjectKanbanHint(cwd: string): ProjectKanbanHint | undefined {
	const parsed = tryReadJson(join(cwd, PROJECT_CONFIG_RELATIVE));
	if (!isPlainObject(parsed)) return undefined;
	const block = normalizeRawKanbanConfig(parsed.kanban);
	if (!block) return undefined;
	const hint: ProjectKanbanHint = {};
	if (block.id) hint.id = slugifyProjectId(block.id);
	if (block.name) hint.name = block.name;
	return Object.keys(hint).length > 0 ? hint : undefined;
}
