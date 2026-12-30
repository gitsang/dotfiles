/**
 * Path and environment resolution for the pi-web daemon/CLI.
 *
 * Mirrors the extension's socket path resolution (`../protocol.ts`) and the
 * rules in WEB_PROTOCOL.md ("Paths and configuration").
 */

import { homedir, tmpdir } from "node:os";
import { lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_HOSTNAME, DEFAULT_PORT } from "./wire.ts";

export const SOCKET_PATH_ENV_VAR = "PI_WEB_SOCKET";
export const XDG_RUNTIME_DIR_ENV_VAR = "XDG_RUNTIME_DIR";

export function currentUid(): number {
	return typeof process.getuid === "function" ? process.getuid() : 0;
}

function isAbsoluteDir(path: string | undefined): path is string {
	return typeof path === "string" && path.trim().startsWith("/");
}

/** Runtime dir: `$XDG_RUNTIME_DIR/pi-web` when XDG_RUNTIME_DIR is absolute, else `/tmp/pi-web-<uid>`. */
export function resolveRuntimeDir(env: NodeJS.ProcessEnv = process.env, uid: number = currentUid()): string {
	const xdg = env[XDG_RUNTIME_DIR_ENV_VAR]?.trim();
	if (isAbsoluteDir(xdg)) return join(xdg, "pi-web");
	return join("/tmp", `pi-web-${uid}`);
}

/** Extension bridge socket path: `PI_WEB_SOCKET` if set, else `<runtimeDir>/agent.sock`. */
export function resolveSocketPath(env: NodeJS.ProcessEnv = process.env, uid: number = currentUid()): string {
	const explicit = env[SOCKET_PATH_ENV_VAR]?.trim();
	if (explicit) return explicit;
	return join(resolveRuntimeDir(env, uid), "agent.sock");
}

/**
 * pi-status store dir (`<pid>.json` records): `$XDG_RUNTIME_DIR/pi-status` when
 * XDG_RUNTIME_DIR is absolute, else `<tmpdir>/pi-status-<uid>` — the same rule the
 * pi-status extension uses to write them (they are only ever read here).
 */
export function resolveStatusStoreDir(env: NodeJS.ProcessEnv = process.env, uid: number = currentUid()): string {
	const xdg = env[XDG_RUNTIME_DIR_ENV_VAR]?.trim();
	if (isAbsoluteDir(xdg)) return join(xdg, "pi-status");
	return join(tmpdir(), `pi-status-${uid}`);
}

/** True when `path` is a real directory (not a symlink) owned by `uid`. */
function isOwnedRuntimeDir(path: string, uid: number): boolean {
	try {
		const stat = lstatSync(path);
		return stat.isDirectory() && stat.uid === uid;
	} catch {
		return false;
	}
}

/**
 * pi-telecom presence dir (`<sessionId>.json` records): `PI_TELECOM_DIR/presence`
 * when pinned, else `$XDG_RUNTIME_DIR/pi-telecom/presence` when that runtime dir is
 * a directory owned by this uid, else `<tmpdir>/pi-telecom-<uid>/presence` — the
 * same rule pi-telecom uses to pick its transport root (a foreign or missing XDG
 * runtime dir is not where it writes). Read-only and fail-open: a failed check
 * just takes the tmpdir fallback, and an absent presence dir reads as "not live".
 */
export function resolveTelecomPresenceDir(env: NodeJS.ProcessEnv = process.env, uid: number = currentUid()): string {
	const pinned = env.PI_TELECOM_DIR?.trim();
	if (pinned) return join(pinned, "presence");
	const xdg = env[XDG_RUNTIME_DIR_ENV_VAR]?.trim();
	if (isAbsoluteDir(xdg) && isOwnedRuntimeDir(xdg, uid)) return join(xdg, "pi-telecom", "presence");
	return join(tmpdir(), `pi-telecom-${uid}`, "presence");
}

/**
 * Standalone installed plugins dir: `<dataDir>/plugins` (each subdirectory holds
 * a `plugin.json`). Runtime-installed plugin roots also include the agent
 * extensions dir and `PI_WEB_PLUGINS_DIRS`; see `plugins.ts`.
 */
export function resolveInstalledPluginsDir(env: NodeJS.ProcessEnv = process.env): string {
	return join(resolveDataDir(env), "plugins");
}

/**
 * Single-instance lock path. Normally `<runtimeDir>/server.lock`; when
 * `PI_WEB_SOCKET` points somewhere else we keep the lock next to that socket so
 * isolated instances (tests, multiple data dirs) do not fight over the shared
 * runtime dir.
 */
export function resolveLockPath(options: { env?: NodeJS.ProcessEnv; socketPath?: string } = {}): string {
	const env = options.env ?? process.env;
	const socketPath = options.socketPath ?? resolveSocketPath(env);
	if (env[SOCKET_PATH_ENV_VAR]?.trim()) return join(dirname(socketPath), "server.lock");
	return join(resolveRuntimeDir(env), "server.lock");
}

export function homeDirectory(env: NodeJS.ProcessEnv = process.env): string {
	const home = env.HOME?.trim();
	if (home) return home;
	return homedir();
}

/** Agent config dir: `PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
export function resolveAgentDir(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.PI_CODING_AGENT_DIR?.trim();
	if (explicit) return resolve(explicit);
	return join(homeDirectory(env), ".pi", "agent");
}

/** Data dir: `PI_WEB_DATA_DIR` or `~/.pi/agent/pi-web`. */
export function resolveDataDir(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.PI_WEB_DATA_DIR?.trim();
	if (explicit) return resolve(explicit);
	return join(homeDirectory(env), ".pi", "agent", "pi-web");
}

/** Pi sessions root for history scanning. */
export function resolveSessionsRoot(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.PI_WEB_SESSION_DIR?.trim() || env.PI_CODING_AGENT_SESSION_DIR?.trim();
	if (explicit) return resolve(explicit);
	return join(resolveAgentDir(env), "sessions");
}

/** Default static frontend dir: `<repo>/web/dist` relative to `server/src`. */
export function defaultWebDir(metaUrl: string = import.meta.url): string {
	const here = dirname(fileURLToPath(metaUrl));
	return resolve(here, "..", "..", "web", "dist");
}

export interface WebDirOptions {
	env?: NodeJS.ProcessEnv;
	webDir?: string | null;
	metaUrl?: string;
}

/** Static frontend dir: CLI `--web-dir` > `PI_WEB_WEB_DIR` > `<repo>/web/dist`. */
export function resolveWebDir(options: WebDirOptions = {}): string {
	const env = options.env ?? process.env;
	const cli = options.webDir?.trim();
	if (cli) return resolve(cli);
	const fromEnv = env.PI_WEB_WEB_DIR?.trim();
	if (fromEnv) return resolve(fromEnv);
	return defaultWebDir(options.metaUrl);
}

/** pi binary used for daemon-owned `pi --mode rpc` children. `PI_WEB_PI_BIN` overrides `pi`. */
export function resolvePiBin(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.PI_WEB_PI_BIN?.trim();
	return explicit || "pi";
}

export function parsePort(value: unknown): number | null {
	if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 65535) return value;
	if (typeof value === "string" && /^\d+$/.test(value.trim())) {
		const n = Number.parseInt(value.trim(), 10);
		if (n >= 0 && n <= 65535) return n;
	}
	return null;
}

export function parseHost(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed) return null;
	return trimmed;
}

/** Port precedence: CLI option > `PI_WEB_PORT` > server.json > 7717. */
export function resolveEffectivePort(options: {
	env?: NodeJS.ProcessEnv;
	cliPort?: number | null;
	configPort?: number | null;
} = {}): number {
	const env = options.env ?? process.env;
	if (typeof options.cliPort === "number") {
		const parsed = parsePort(options.cliPort);
		if (parsed !== null) return parsed;
	}
	const fromEnv = parsePort(env.PI_WEB_PORT);
	if (fromEnv !== null) return fromEnv;
	if (typeof options.configPort === "number") {
		const parsed = parsePort(options.configPort);
		if (parsed !== null) return parsed;
	}
	return DEFAULT_PORT;
}

/** Hostname precedence: CLI option > `PI_WEB_HOST`/`PI_WEB_HOSTNAME` > server.json > 0.0.0.0. */
export function resolveEffectiveHost(options: {
	env?: NodeJS.ProcessEnv;
	cliHost?: string | null;
	configHost?: string | null;
} = {}): string {
	const env = options.env ?? process.env;
	const cli = parseHost(options.cliHost);
	if (cli) return cli;
	const fromEnv = parseHost(env.PI_WEB_HOST) ?? parseHost(env.PI_WEB_HOSTNAME);
	if (fromEnv) return fromEnv;
	const fromConfig = parseHost(options.configHost);
	if (fromConfig) return fromConfig;
	return DEFAULT_HOSTNAME;
}

const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

export function isLoopbackHostname(hostname: string): boolean {
	const lower = hostname.toLowerCase();
	if (LOOPBACK_HOSTNAMES.has(lower)) return true;
	return /^127\.\d+\.\d+\.\d+$/.test(lower);
}

/** Hostname to connect to when the daemon binds a wildcard or loopback address. */
export function connectHostname(host: string): string {
	if (host === "0.0.0.0" || host === "") return "127.0.0.1";
	if (host === "::" || host === "[::]") return "::1";
	return host;
}

export function displayUrl(host: string, port: number): string {
	const h = connectHostname(host);
	const authority = h.includes(":") && !h.startsWith("[") ? `[${h}]` : h;
	return `http://${authority}:${port}`;
}

/** Allowed Host header hostnames: loopback + configured hostname (wildcard binds allow any). */
export function isAllowedHostHeader(hostHeader: string | undefined, configuredHost: string): boolean {
	if (typeof hostHeader !== "string" || hostHeader.trim().length === 0) return false;
	const hostname = hostnameFromAuthority(hostHeader.trim());
	if (!hostname) return false;
	const lower = hostname.toLowerCase();
	if (configuredHost === "0.0.0.0" || configuredHost === "::" || configuredHost === "[::]") return true;
	if (isLoopbackHostname(lower)) return true;
	return lower === configuredHost.toLowerCase();
}

export function hostnameFromAuthority(authority: string): string | null {
	if (authority.startsWith("[")) {
		const end = authority.indexOf("]");
		if (end === -1) return null;
		return authority.slice(0, end + 1);
	}
	const colon = authority.lastIndexOf(":");
	if (colon === -1) return authority;
	// Bare IPv6 without brackets has multiple colons.
	if (authority.indexOf(":") !== colon) return authority;
	return authority.slice(0, colon);
}

/** Checks an Origin header against the allowed hostnames (host part only). */
export function isAllowedOrigin(origin: string | undefined, configuredHost: string): boolean {
	if (origin === undefined) return true;
	const trimmed = origin.trim();
	if (!trimmed) return true;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return false;
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
	if (configuredHost === "0.0.0.0" || configuredHost === "::" || configuredHost === "[::]") return true;
	const hostname = parsed.hostname.toLowerCase();
	if (isLoopbackHostname(hostname)) return true;
	return hostname === configuredHost.toLowerCase();
}
