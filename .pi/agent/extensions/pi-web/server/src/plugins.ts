/**
 * pi-web plugin host (PIWEB_PLUGIN_SPEC.md v1).
 *
 * Discovers local plugin directories, validates `plugin.json` manifests,
 * dynamically loads each server facet, and exposes RPC / SSE stream / web
 * asset primitives to the HTTP server.
 *
 * Discovery roots (scanned at start):
 * 1. `<agentDir>/extensions/<name>/pi-web/plugin.json`, plus one plugin per
 *    immediate subdirectory of that `pi-web` dir that has its own
 *    `plugin.json` (`<ext>/<name>/pi-web/<sub>/plugin.json`, e.g.
 *    `pi-panel/pi-web/kanban/`) so one extension can ship several web plugins
 * 2. `<dataDir>/plugins/<name>/plugin.json`
 * 3. each colon-separated root in `PI_WEB_PLUGINS_DIRS` (`<root>/<name>/plugin.json`)
 *
 * Plugins run in-process with full local user privileges (trusted, no sandbox).
 */

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { formatError, type LoggerLike } from "./log.ts";
import { resolveAgentDir, resolveDataDir, resolveInstalledPluginsDir } from "./paths.ts";
import { isRecord } from "./wire.ts";

export const PLUGIN_API_MAJOR = 1;
export const MAX_MANIFEST_BYTES = 16 * 1024;
export const PLUGIN_NAME_MAX = 128;
export const PLUGIN_TITLE_MAX = 200;
export const PLUGIN_NAME_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/;
export const PLUGIN_REGISTRATION_RE = /^[A-Za-z0-9_.-]{1,64}$/;

// ---------------------------------------------------------------------------
// Spec types (PluginServerContext / PluginRequest / PluginStreamClient)
// ---------------------------------------------------------------------------

export interface PluginRequest {
	method: string;
	path: string;
	query: Record<string, string>;
}

export interface PluginStreamClient {
	readonly closed: boolean;
	readonly query: Record<string, string>;
	/** Send a named SSE event with JSON data. */
	send(event: string, data: unknown): void;
	onClose(callback: () => void): void;
}

export type PluginRpcHandler = (params: unknown, req: PluginRequest) => unknown | Promise<unknown>;
export type PluginStreamHandler = (
	client: PluginStreamClient,
	req: PluginRequest,
) => void | (() => void) | Promise<void | (() => void) | { dispose?: () => unknown } | Array<unknown>>;

export interface PluginServerContext {
	readonly name: string;
	readonly version: string;
	log: {
		debug(message: string, detail?: unknown): void;
		info(message: string, detail?: unknown): void;
		warn(message: string, detail?: unknown): void;
		error(message: string, detail?: unknown): void;
	};
	rpc: {
		register(method: string, handler: PluginRpcHandler): () => void;
	};
	events: {
		stream(name: string, handler: PluginStreamHandler): () => void;
	};
}

// ---------------------------------------------------------------------------
// Manifest
// ---------------------------------------------------------------------------

export interface PluginManifest {
	name: string;
	version: string;
	title: string;
	description?: string;
	icon?: string;
	defaultOn: boolean;
	requires: string[];
	api: unknown;
	server?: string;
	web?: string;
}

export type ManifestValidation = { ok: true; manifest: PluginManifest } | { ok: false; error: string; raw?: Record<string, unknown> };

function normFacetPath(value: unknown, field: string): { ok: true; path?: string } | { ok: false; error: string } {
	if (value === undefined) return { ok: true };
	if (typeof value !== "string" || value.trim().length === 0) return { ok: false, error: `${field} must be a non-empty relative path string` };
	const raw = value.trim();
	if (raw.includes("\0")) return { ok: false, error: `${field} contains a null byte` };
	if (raw.includes("\\")) return { ok: false, error: `${field} must use forward slashes` };
	if (raw.startsWith("/") || /^[A-Za-z]:/.test(raw)) return { ok: false, error: `${field} must be relative to the plugin directory` };
	const parts = raw.split("/").filter((part) => part.length > 0);
	if (parts.length === 0 || parts.some((part) => part === "." || part === "..")) {
		return { ok: false, error: `${field} must stay inside the plugin directory` };
	}
	const normalized = parts.join("/");
	if (normalized.toLowerCase() === "plugin.json") return { ok: false, error: `${field} cannot point at plugin.json` };
	return { ok: true, path: normalized };
}

/** Host API compatibility gate: `1`, `"1"`, `"^1"`, `"^1.x"`, `"1.x"`, `"^1.0"` … match v1. */
export function isPluginApiCompatible(api: unknown): boolean {
	if (typeof api === "number") return Number.isInteger(api) && api === PLUGIN_API_MAJOR;
	if (typeof api !== "string") return false;
	const value = api.trim();
	return /^\^?1(\.[0-9x]+)*$/.test(value);
}

export function validatePluginManifest(raw: unknown): ManifestValidation {
	if (!isRecord(raw)) return { ok: false, error: "manifest must be a JSON object" };

	const name = raw.name;
	if (typeof name !== "string" || name.length === 0) return { ok: false, error: "name is required", raw };
	if (name.length > PLUGIN_NAME_MAX) return { ok: false, error: `name exceeds ${PLUGIN_NAME_MAX} characters`, raw };
	if (!PLUGIN_NAME_RE.test(name)) return { ok: false, error: `invalid plugin name ${JSON.stringify(name)}`, raw };
	if (name === "pi" || name === "piweb" || name.startsWith("pi.") || name.startsWith("piweb.")) {
		return { ok: false, error: `plugin name ${JSON.stringify(name)} uses a reserved namespace`, raw };
	}

	const version = raw.version;
	if (typeof version !== "string" || version.trim().length === 0) return { ok: false, error: "version is required", raw };

	const title = raw.title;
	if (typeof title !== "string" || title.trim().length === 0) return { ok: false, error: "title is required", raw };
	if (title.length > PLUGIN_TITLE_MAX) return { ok: false, error: `title exceeds ${PLUGIN_TITLE_MAX} characters`, raw };

	let description: string | undefined;
	if (raw.description !== undefined) {
		if (typeof raw.description !== "string") return { ok: false, error: "description must be a string", raw };
		description = raw.description;
	}
	let icon: string | undefined;
	if (raw.icon !== undefined) {
		if (typeof raw.icon !== "string") return { ok: false, error: "icon must be a string", raw };
		icon = raw.icon;
	}

	let defaultOn = true;
	if (raw.default !== undefined) {
		if (raw.default !== "on" && raw.default !== "off") return { ok: false, error: 'default must be "on" or "off"', raw };
		defaultOn = raw.default === "on";
	}

	let requires: string[] = [];
	if (raw.requires !== undefined) {
		if (!Array.isArray(raw.requires) || raw.requires.some((item) => typeof item !== "string")) {
			return { ok: false, error: "requires must be an array of plugin names", raw };
		}
		requires = raw.requires.slice();
	}

	const piWeb = raw.piWeb;
	if (!isRecord(piWeb)) return { ok: false, error: "piWeb is required", raw };
	if (piWeb.api === undefined) return { ok: false, error: "piWeb.api is required", raw };

	const server = normFacetPath(piWeb.server, "piWeb.server");
	if (!server.ok) return { ok: false, error: server.error, raw };
	const web = normFacetPath(piWeb.web, "piWeb.web");
	if (!web.ok) return { ok: false, error: web.error, raw };

	const manifest: PluginManifest = {
		name,
		version,
		title,
		defaultOn,
		requires,
		api: piWeb.api,
	};
	if (description !== undefined) manifest.description = description;
	if (icon !== undefined) manifest.icon = icon;
	if (server.path !== undefined) manifest.server = server.path;
	if (web.path !== undefined) manifest.web = web.path;
	return { ok: true, manifest };
}

// ---------------------------------------------------------------------------
// Manager result / list types
// ---------------------------------------------------------------------------

export interface PluginListEntry {
	name: string;
	version: string;
	title: string;
	description?: string;
	icon?: string;
	enabled: boolean;
	loaded: boolean;
	error: string | null;
	hasServer: boolean;
	hasWeb: boolean;
	web?: string;
}

export type PluginRpcResult =
	| { ok: true; data: unknown }
	| { ok: false; status: 404 | 500; error: "not_found" | "plugin_error"; message?: string };

export type PluginStreamOpenResult =
	| { ok: true; cleanup: () => void }
	| { ok: false; status: 404 | 500; error: "not_found" | "plugin_error"; message?: string };

export type PluginWebEntryResult =
	| { ok: true; filePath: string; size: number }
	| { ok: false; status: 403 | 404; error: "forbidden" | "not_found" };

export interface PluginRoot {
	kind: "extension" | "plugins";
	path: string;
}

export interface PluginManagerOptions {
	log: LoggerLike;
	env?: NodeJS.ProcessEnv;
	agentDir?: string;
	dataDir?: string;
	/** Explicit roots (each immediate subdirectory may contain `plugin.json`); overrides normal discovery. */
	pluginRoots?: string[];
}

interface StreamClientHandle extends PluginStreamClient {
	close?: () => void;
}

interface PluginRecord {
	entry: PluginListEntry;
	dir: string;
	manifestPath: string;
	serverRel: string | null;
	serverPath: string | null;
	webRel: string | null;
	webPath: string | null;
	active: boolean;
	rpc: Map<string, PluginRpcHandler>;
	streams: Map<string, PluginStreamHandler>;
	activeClients: Map<string, Set<StreamClientHandle>>;
	disposers: Array<() => unknown>;
}

/** Resolves the default discovery roots in spec order. */
export function resolvePluginRoots(options: { env?: NodeJS.ProcessEnv; agentDir?: string; dataDir?: string } = {}): PluginRoot[] {
	const env = options.env ?? process.env;
	const agentDir = options.agentDir ?? resolveAgentDir(env);
	const dataDir = options.dataDir ?? resolveDataDir(env);
	const roots: PluginRoot[] = [
		{ kind: "extension", path: join(resolve(agentDir), "extensions") },
		{ kind: "plugins", path: join(resolve(dataDir), "plugins") },
	];
	const extra = env.PI_WEB_PLUGINS_DIRS ?? "";
	for (const rawEntry of extra.split(":")) {
		const entry = rawEntry.trim();
		if (entry.length > 0) roots.push({ kind: "plugins", path: resolve(entry) });
	}
	return roots;
}

function safeStat(path: string): ReturnType<typeof statSync> | null {
	try {
		return statSync(path);
	} catch {
		return null;
	}
}

function safeIsFile(path: string): boolean {
	const st = safeStat(path);
	return !!st && st.isFile();
}

function safeIsDir(path: string): boolean {
	const st = safeStat(path);
	return !!st && st.isDirectory();
}

function isInsideDir(dir: string, candidate: string): boolean {
	const rel = relative(dir, candidate);
	if (rel.length === 0) return false;
	if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
	return true;
}

function normalizeDisposers(value: unknown): Array<() => unknown> {
	if (value === undefined || value === null) return [];
	if (typeof value === "function") return [value as () => unknown];
	if (Array.isArray(value)) {
		const out: Array<() => unknown> = [];
		for (const item of value) out.push(...normalizeDisposers(item));
		return out;
	}
	if (typeof value === "object" && typeof (value as { dispose?: unknown }).dispose === "function") {
		const obj = value as { dispose: () => unknown };
		return [() => obj.dispose()];
	}
	return [];
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
	return !!value && (typeof value === "object" || typeof value === "function") && typeof (value as PromiseLike<unknown>).then === "function";
}

function describeDetail(detail: unknown): string | undefined {
	if (detail === undefined) return undefined;
	if (typeof detail === "string") return detail;
	if (detail instanceof Error) return detail.message;
	try {
		return JSON.stringify(detail);
	} catch {
		return String(detail);
	}
}

let managerSeq = 0;

/**
 * Immediate subdirectories of an extension's `pi-web` dir that carry their own
 * `plugin.json`: each becomes a separate plugin, e.g.
 * `pi-panel/pi-web/kanban/plugin.json` → plugin `pi-panel.kanban`. The `pi-web`
 * directory itself is added separately, so a main plugin (`pi-panel.sidebar`)
 * keeps its id and routes whether or not it has its own manifest.
 */
function subPluginDirs(base: string): string[] {
	let names: string[];
	try {
		names = readdirSync(base).sort();
	} catch {
		return [];
	}
	return names.filter((name) => safeIsDir(join(base, name)) && safeIsFile(join(base, name, "plugin.json")));
}

/**
 * Source and test files are never web assets: only built browser modules and
 * data files are served from `/api/plugins/<name>/web/*`. Keeps `server.ts`,
 * `tree.ts`, `*.test.ts` and friends out of reach even though they live next to
 * `web.js` in the plugin directory.
 */
export function isWebAssetPath(relPath: string): boolean {
	const lower = relPath.toLowerCase();
	const file = lower.slice(lower.lastIndexOf("/") + 1);
	if (file.length === 0) return false;
	if (/\.(ts|tsx|mts|cts)$/.test(file)) return false;
	// `x.test.ts` / `x.spec.js` / `x.test.mjs`
	if (/\.(test|spec)\.[a-z0-9]+$/.test(file)) return false;
	return true;
}

/**
 * If `relPath` points into a nested plugin directory of `dir` (a subdirectory
 * that has its own `plugin.json`), return that prefix, else `null`.
 */
function nestedPluginPrefix(dir: string, relPath: string): string | null {
	const segments = relPath.split("/").filter((segment) => segment.length > 0);
	for (let depth = 1; depth < segments.length; depth++) {
		const prefix = segments.slice(0, depth).join("/");
		if (safeIsFile(join(dir, ...segments.slice(0, depth), "plugin.json"))) return prefix;
	}
	return null;
}

export class PluginManager {
	private readonly options: PluginManagerOptions;
	private readonly log: LoggerLike;
	private readonly instanceId: number;
	private records: PluginRecord[] = [];
	private started = false;
	private loadSeq = 0;

	constructor(options: PluginManagerOptions) {
		this.options = options;
		this.log = options.log;
		this.instanceId = ++managerSeq;
	}

	private discoveryRoots(): PluginRoot[] {
		if (this.options.pluginRoots) {
			return this.options.pluginRoots.map((path) => ({ kind: "plugins" as const, path: resolve(path) }));
		}
		return resolvePluginRoots({
			...(this.options.env ? { env: this.options.env } : {}),
			...(this.options.agentDir ? { agentDir: this.options.agentDir } : {}),
			...(this.options.dataDir ? { dataDir: this.options.dataDir } : {}),
		});
	}

	private discoverDirs(): string[] {
		const dirs: string[] = [];
		const seen = new Set<string>();
		const add = (dir: string) => {
			if (!safeIsDir(dir)) return;
			let key = dir;
			try {
				key = realpathSync(dir);
			} catch {
				// keep resolved path
			}
			if (seen.has(key)) return;
			seen.add(key);
			dirs.push(dir);
		};
		for (const root of this.discoveryRoots()) {
			let names: string[];
			try {
				names = readdirSync(root.path).sort();
			} catch (error) {
				this.log.debug("plugin root not readable", `${root.path}: ${formatError(error)}`);
				continue;
			}
			for (const name of names) {
				if (root.kind === "extension") {
					const base = join(root.path, name, "pi-web");
					add(base);
					for (const sub of subPluginDirs(base)) add(join(base, sub));
				} else {
					add(join(root.path, name));
				}
			}
		}
		return dirs;
	}

	/** Scans all roots and loads enabled, compatible plugins. Per-plugin failures are isolated. */
	async start(): Promise<void> {
		if (this.started) return;
		this.started = true;
		this.records = [];
		const seenNames = new Set<string>();
		for (const dir of this.discoverDirs()) {
			const record = this.inspectPluginDir(dir);
			if (!record) continue;
			const key = record.entry.name;
			if (seenNames.has(key)) {
				this.log.warn("duplicate plugin name ignored", `${key} at ${dir}`);
				continue;
			}
			seenNames.add(key);
			this.records.push(record);
			if (!record.entry.enabled) continue;
			await this.activateRecord(record);
		}
	}

	/** Disposes all registrations in reverse order and closes active streams. */
	async stop(): Promise<void> {
		if (!this.started && this.records.length === 0) return;
		this.started = false;
		const records = this.records;
		this.records = [];
		for (let i = records.length - 1; i >= 0; i--) {
			const record = records[i];
			await this.disposeRecord(record);
			record.entry.loaded = false;
			delete record.entry.web;
		}
	}

	get active(): boolean {
		return this.started;
	}

	list(): PluginListEntry[] {
		return this.records.map((record) => this.cloneEntry(record));
	}

	get(name: string): PluginListEntry | null {
		const record = this.findRecord(name);
		return record ? this.cloneEntry(record) : null;
	}

	private cloneEntry(record: PluginRecord): PluginListEntry {
		const entry = record.entry;
		const copy: PluginListEntry = {
			name: entry.name,
			version: entry.version,
			title: entry.title,
			enabled: entry.enabled,
			loaded: entry.loaded,
			error: entry.error,
			hasServer: entry.hasServer,
			hasWeb: entry.hasWeb,
		};
		if (entry.description !== undefined) copy.description = entry.description;
		if (entry.icon !== undefined) copy.icon = entry.icon;
		if (entry.web !== undefined) copy.web = entry.web;
		return copy;
	}

	private findRecord(name: string): PluginRecord | null {
		for (const record of this.records) {
			if (record.entry.name === name) return record;
		}
		return null;
	}

	private inspectPluginDir(dir: string): PluginRecord | null {
		const manifestPath = join(dir, "plugin.json");
		const fallbackName = basename(dir);
		if (!safeIsFile(manifestPath)) return null;
		const invalid = (error: string, raw?: Record<string, unknown>): PluginRecord => {
			const rawName = raw && typeof raw.name === "string" && raw.name.length > 0 ? raw.name : fallbackName;
			return {
				entry: {
					name: rawName,
					version: raw && typeof raw.version === "string" ? raw.version : "",
					title: raw && typeof raw.title === "string" && raw.title.length > 0 ? raw.title : rawName,
					enabled: false,
					loaded: false,
					error,
					hasServer: false,
					hasWeb: false,
				},
				dir,
				manifestPath,
				serverRel: null,
				serverPath: null,
				webRel: null,
				webPath: null,
				active: false,
				rpc: new Map(),
				streams: new Map(),
				activeClients: new Map(),
				disposers: [],
			};
		};

		let size = 0;
		try {
			size = statSync(manifestPath).size;
		} catch (error) {
			return invalid(`cannot read plugin.json: ${formatError(error)}`);
		}
		if (size > MAX_MANIFEST_BYTES) return invalid(`plugin.json exceeds ${MAX_MANIFEST_BYTES} bytes`);

		let text: string;
		try {
			// The size check above already rejected larger files.
			text = readFileSync(manifestPath, "utf8");
		} catch (error) {
			return invalid(`cannot read plugin.json: ${formatError(error)}`);
		}
		if (Buffer.byteLength(text, "utf8") > MAX_MANIFEST_BYTES) return invalid(`plugin.json exceeds ${MAX_MANIFEST_BYTES} bytes`);

		let raw: unknown;
		try {
			raw = JSON.parse(text);
		} catch (error) {
			return invalid(`invalid JSON: ${formatError(error)}`);
		}
		const rawRecord = isRecord(raw) ? raw : undefined;
		const validation = validatePluginManifest(raw);
		if (!validation.ok) return invalid(validation.error, validation.raw ?? rawRecord);
		const manifest = validation.manifest;
		const serverPath = manifest.server ? join(dir, ...manifest.server.split("/")) : null;
		const webPath = manifest.web ? join(dir, ...manifest.web.split("/")) : null;
		if (serverPath && !isInsideDir(dir, serverPath)) return invalid("piWeb.server escapes the plugin directory", rawRecord);
		if (webPath && !isInsideDir(dir, webPath)) return invalid("piWeb.web escapes the plugin directory", rawRecord);

		const record: PluginRecord = {
			entry: {
				name: manifest.name,
				version: manifest.version,
				title: manifest.title,
				enabled: manifest.defaultOn,
				loaded: false,
				error: null,
				hasServer: !!manifest.server,
				hasWeb: !!manifest.web,
			},
			dir,
			manifestPath,
			serverRel: manifest.server ?? null,
			serverPath,
			webRel: manifest.web ?? null,
			webPath,
			active: false,
			rpc: new Map(),
			streams: new Map(),
			activeClients: new Map(),
			disposers: [],
		};
		if (manifest.description !== undefined) record.entry.description = manifest.description;
		if (manifest.icon !== undefined) record.entry.icon = manifest.icon;

		if (!isPluginApiCompatible(manifest.api)) {
			record.entry.enabled = false;
			record.entry.error = `incompatible piWeb.api ${JSON.stringify(manifest.api)} (host API v${PLUGIN_API_MAJOR})`;
			return record;
		}
		return record;
	}

	private async activateRecord(record: PluginRecord): Promise<void> {
		record.active = true;
		if (!record.serverPath) {
			this.markLoaded(record);
			return;
		}
		if (!safeIsFile(record.serverPath)) {
			await this.failRecord(record, `server facet not found: ${record.serverRel}`);
			return;
		}
		const url = `${pathToFileURL(record.serverPath).href}?piweb=${this.instanceId}-${++this.loadSeq}`;
		let mod: Record<string, unknown>;
		try {
			mod = (await import(url)) as Record<string, unknown>;
		} catch (error) {
			await this.failRecord(record, `failed to import server facet: ${formatError(error)}`);
			return;
		}
		const activate =
			typeof mod.activate === "function"
				? (mod.activate as (ctx: PluginServerContext) => unknown)
				: typeof mod.default === "function"
					? (mod.default as (ctx: PluginServerContext) => unknown)
					: null;
		if (!activate) {
			await this.failRecord(record, "server facet does not export activate(ctx)");
			return;
		}
		const ctx = this.createContext(record);
		let result: unknown;
		try {
			result = await activate(ctx);
		} catch (error) {
			await this.failRecord(record, formatError(error));
			return;
		}
		for (const disposer of normalizeDisposers(result)) record.disposers.push(disposer);
		this.markLoaded(record);
	}

	private markLoaded(record: PluginRecord): void {
		record.entry.loaded = true;
		record.entry.error = null;
		if (record.webRel) {
			const encodedPath = record.webRel
				.split("/")
				.map((segment) => encodeURIComponent(segment))
				.join("/");
			record.entry.web = `/api/plugins/${encodeURIComponent(record.entry.name)}/web/${encodedPath}`;
		} else {
			delete record.entry.web;
		}
	}

	private async failRecord(record: PluginRecord, error: string): Promise<void> {
		record.entry.loaded = false;
		delete record.entry.web;
		record.entry.error = error;
		this.log.warn("plugin activation failed", `${record.entry.name}: ${error}`);
		await this.disposeRecord(record);
	}

	private async disposeRecord(record: PluginRecord): Promise<void> {
		record.active = false;
		for (const set of record.activeClients.values()) {
			for (const client of [...set]) {
				try {
					client.close?.();
				} catch {
					// ignore broken client
				}
			}
		}
		record.activeClients.clear();
		const disposers = record.disposers.splice(0).reverse();
		for (const disposer of disposers) {
			try {
				const result = disposer();
				if (isPromiseLike(result)) await result;
			} catch (error) {
				this.log.warn("plugin disposer failed", `${record.entry.name}: ${formatError(error)}`);
			}
		}
		record.rpc.clear();
		record.streams.clear();
	}

	private createContext(record: PluginRecord): PluginServerContext {
		const name = record.entry.name;
		const version = record.entry.version;
		const prefix = `[plugin ${name}]`;
		const log = {
			debug: (message: string, detail?: unknown) => this.log.debug(`${prefix} ${message}`, describeDetail(detail)),
			info: (message: string, detail?: unknown) => this.log.info(`${prefix} ${message}`, describeDetail(detail)),
			warn: (message: string, detail?: unknown) => this.log.warn(`${prefix} ${message}`, describeDetail(detail)),
			error: (message: string, detail?: unknown) => this.log.error(`${prefix} ${message}`, describeDetail(detail)),
		};
		const rpc = {
			register: (method: string, handler: PluginRpcHandler): (() => void) => {
				if (!record.active) throw new Error(`plugin ${name} is not active`);
				assertRegistrationName("rpc method", method);
				if (typeof handler !== "function") throw new Error("rpc handler must be a function");
				if (record.rpc.has(method)) throw new Error(`duplicate rpc method ${JSON.stringify(method)}`);
				record.rpc.set(method, handler);
				let disposed = false;
				const dispose = () => {
					if (disposed) return;
					disposed = true;
					if (record.rpc.get(method) === handler) record.rpc.delete(method);
				};
				record.disposers.push(dispose);
				return dispose;
			},
		};
		const events = {
			stream: (streamName: string, handler: PluginStreamHandler): (() => void) => {
				if (!record.active) throw new Error(`plugin ${name} is not active`);
				assertRegistrationName("stream name", streamName);
				if (typeof handler !== "function") throw new Error("stream handler must be a function");
				if (record.streams.has(streamName)) throw new Error(`duplicate stream name ${JSON.stringify(streamName)}`);
				record.streams.set(streamName, handler);
				let disposed = false;
				const dispose = () => {
					if (disposed) return;
					disposed = true;
					if (record.streams.get(streamName) === handler) record.streams.delete(streamName);
					const clients = record.activeClients.get(streamName);
					if (clients) {
						for (const client of [...clients]) {
							try {
								client.close?.();
							} catch {
								// ignore broken client
							}
						}
						record.activeClients.delete(streamName);
					}
				};
				record.disposers.push(dispose);
				return dispose;
			},
		};
		return { name, version, log, rpc, events };
	}

	// -----------------------------------------------------------------------
	// RPC
	// -----------------------------------------------------------------------

	async callRpc(name: string, method: string, params: unknown, req: PluginRequest): Promise<PluginRpcResult> {
		const record = this.findRecord(name);
		if (!record || !record.entry.loaded) return { ok: false, status: 404, error: "not_found" };
		if (!PLUGIN_REGISTRATION_RE.test(method)) return { ok: false, status: 404, error: "not_found" };
		const handler = record.rpc.get(method);
		if (!handler) return { ok: false, status: 404, error: "not_found" };
		try {
			const data = await handler(params, req);
			return { ok: true, data };
		} catch (error) {
			const message = formatError(error);
			this.log.error("plugin rpc failed", `${name}.${method}: ${message}`);
			return { ok: false, status: 500, error: "plugin_error", message };
		}
	}

	// -----------------------------------------------------------------------
	// SSE streams
	// -----------------------------------------------------------------------

	hasStream(name: string, stream: string): boolean {
		const record = this.findRecord(name);
		if (!record || !record.entry.loaded) return false;
		if (!PLUGIN_REGISTRATION_RE.test(stream)) return false;
		return record.streams.has(stream);
	}

	/**
	 * Invokes the registered stream handler for one client. The returned cleanup
	 * must be called when the client disconnects (it calls the handler's returned
	 * disposer exactly once and unregisters the client).
	 */
	async openStream(name: string, stream: string, client: PluginStreamClient, req: PluginRequest): Promise<PluginStreamOpenResult> {
		const record = this.findRecord(name);
		if (!record || !record.entry.loaded) return { ok: false, status: 404, error: "not_found" };
		if (!PLUGIN_REGISTRATION_RE.test(stream)) return { ok: false, status: 404, error: "not_found" };
		const handler = record.streams.get(stream);
		if (!handler) return { ok: false, status: 404, error: "not_found" };

		const handle = client as StreamClientHandle;
		let clients = record.activeClients.get(stream);
		if (!clients) {
			clients = new Set();
			record.activeClients.set(stream, clients);
		}
		clients.add(handle);

		let cleaned = false;
		let pluginCleanups: Array<() => unknown> = [];
		const cleanup = () => {
			if (cleaned) return;
			cleaned = true;
			const current = record.activeClients.get(stream);
			if (current) {
				current.delete(handle);
				if (current.size === 0) record.activeClients.delete(stream);
			}
			const list = pluginCleanups.splice(0).reverse();
			for (const dispose of list) {
				try {
					const result = dispose();
					if (isPromiseLike(result)) {
						Promise.resolve(result).catch((error) => this.log.warn("plugin stream cleanup failed", `${name}.${stream}: ${formatError(error)}`));
					}
				} catch (error) {
					this.log.warn("plugin stream cleanup failed", `${name}.${stream}: ${formatError(error)}`);
				}
			}
		};

		try {
			const result = await handler(client, req);
			pluginCleanups = normalizeDisposers(result);
			if (client.closed) cleanup();
			return { ok: true, cleanup };
		} catch (error) {
			const current = record.activeClients.get(stream);
			if (current) {
				current.delete(handle);
				if (current.size === 0) record.activeClients.delete(stream);
			}
			const message = formatError(error);
			this.log.error("plugin stream handler failed", `${name}.${stream}: ${message}`);
			return { ok: false, status: 500, error: "plugin_error", message };
		}
	}

	// -----------------------------------------------------------------------
	// Web facet files
	// -----------------------------------------------------------------------

	async getWebEntry(name: string, requestedRelPath: string): Promise<PluginWebEntryResult> {
		const record = this.findRecord(name);
		if (!record || !record.entry.loaded || !record.webRel) return { ok: false, status: 404, error: "not_found" };

		let rel = requestedRelPath ?? "";
		if (rel.startsWith("/")) rel = rel.slice(1);
		if (rel.length === 0) rel = record.webRel;
		if (rel.includes("\0") || rel.includes("\\")) return { ok: false, status: 403, error: "forbidden" };
		const rawSegments = rel.split("/");
		if (rawSegments.some((segment) => segment === "..")) return { ok: false, status: 403, error: "forbidden" };
		const relPosix = rawSegments.filter((segment) => segment.length > 0).join("/");
		if (relPosix.length === 0) return { ok: false, status: 404, error: "not_found" };
		if (relPosix.toLowerCase() === "plugin.json" || relPosix.toLowerCase().endsWith("/plugin.json")) {
			return { ok: false, status: 403, error: "forbidden" };
		}
		if (!isWebAssetPath(relPosix)) return { ok: false, status: 403, error: "forbidden" };
		if (record.serverRel && relPosix === record.serverRel) return { ok: false, status: 403, error: "forbidden" };
		// A nested plugin directory (`<plugin>/<sub>/plugin.json`, e.g. the kanban
		// panel next to the main `pi-web` plugin) is served under its own plugin
		// id only, never as an asset of the parent plugin.
		if (nestedPluginPrefix(record.dir, relPosix) !== null) return { ok: false, status: 403, error: "forbidden" };
		const candidate = resolve(record.dir, ...relPosix.split("/"));
		if (candidate === record.manifestPath) return { ok: false, status: 403, error: "forbidden" };
		if (record.serverPath && candidate === record.serverPath) return { ok: false, status: 403, error: "forbidden" };
		if (!isInsideDir(record.dir, candidate)) return { ok: false, status: 403, error: "forbidden" };

		let realDir: string;
		let realCandidate: string;
		try {
			realDir = await realpath(record.dir);
			realCandidate = await realpath(candidate);
		} catch {
			return { ok: false, status: 404, error: "not_found" };
		}
		if (!isInsideDir(realDir, realCandidate)) return { ok: false, status: 403, error: "forbidden" };
		// The same rules applied to the resolved path, so a symlink named
		// `notes.txt` cannot smuggle out `server.ts` or a nested plugin tree.
		const realRel = relative(realDir, realCandidate).split(sep).join("/");
		if (realRel.length > 0) {
			if (!isWebAssetPath(realRel)) return { ok: false, status: 403, error: "forbidden" };
			if (nestedPluginPrefix(realDir, realRel) !== null) return { ok: false, status: 403, error: "forbidden" };
		}
		const realManifest = await realpath(record.manifestPath).catch(() => null);
		const realServer = record.serverPath ? await realpath(record.serverPath).catch(() => null) : null;
		if (realCandidate === realManifest || (realServer !== null && realCandidate === realServer)) {
			return { ok: false, status: 403, error: "forbidden" };
		}
		try {
			const st = await stat(realCandidate);
			if (!st.isFile()) return { ok: false, status: 404, error: "not_found" };
			return { ok: true, filePath: realCandidate, size: st.size };
		} catch {
			return { ok: false, status: 404, error: "not_found" };
		}
	}
}

function assertRegistrationName(kind: string, name: unknown): string {
	if (typeof name !== "string" || !PLUGIN_REGISTRATION_RE.test(name)) {
		throw new Error(`invalid ${kind} ${JSON.stringify(name)} (must match ${PLUGIN_REGISTRATION_RE.source})`);
	}
	return name;
}
