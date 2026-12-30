/**
 * Path and environment resolution for the pi-web daemon/CLI.
 *
 * Mirrors the extension's socket path resolution (`../protocol.ts`) and the
 * rules in WEB_PROTOCOL.md ("Paths and configuration").
 */

import { homedir, tmpdir } from "node:os";
import { lstatSync, realpathSync, statSync } from "node:fs";
import { delimiter, dirname, join, resolve, sep } from "node:path";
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

/**
 * pi binary the daemon launches pi CLI sessions with (`pi-web` CLI Live only) and
 * that `pi-web doctor` verifies. `PI_WEB_PI_BIN` overrides `pi`.
 */
export function resolvePiBin(env: NodeJS.ProcessEnv = process.env): string {
	const explicit = env.PI_WEB_PI_BIN?.trim();
	return explicit || "pi";
}

// ---------------------------------------------------------------------------
// CLI launcher cwd policy (`POST /api/cli`, `POST /api/sessions/import`)
// ---------------------------------------------------------------------------

export const CLI_CWD_ROOTS_ENV_VAR = "PI_WEB_CLI_CWD_ROOTS";
/** Special root value that lifts the restriction (any existing directory). */
export const CLI_CWD_ROOTS_ANY = "any";

/** `"any"` = unrestricted, else the list of absolute directories a CLI may start in. */
export type CliCwdRoots = string[] | "any";

/**
 * Directories `POST /api/cli` (and the implicit cwd of an import) may point at:
 * `PI_WEB_CLI_CWD_ROOTS` (`path.delimiter`-separated absolute paths; the special
 * value `any` lifts the restriction), else `[homedir()]`. Relative entries are
 * ignored; an empty/invalid list falls back to the home directory.
 */
export function resolveCliCwdRoots(env: NodeJS.ProcessEnv = process.env): CliCwdRoots {
	const raw = env[CLI_CWD_ROOTS_ENV_VAR]?.trim();
	if (!raw) return [resolve(homeDirectory(env))];
	const parts = raw
		.split(delimiter)
		.map((part) => part.trim())
		.filter((part) => part.length > 0);
	if (parts.some((part) => part.toLowerCase() === CLI_CWD_ROOTS_ANY)) return CLI_CWD_ROOTS_ANY;
	const roots = parts.filter((part) => part.startsWith("/")).map((part) => resolve(part));
	if (roots.length === 0) return [resolve(homeDirectory(env))];
	return roots;
}

export type CwdCheck =
	| { ok: true; cwd: string }
	| { ok: false; code: "invalid_cwd" | "cwd_not_allowed"; message: string };

/** True when `path` is `root` itself or inside it (both resolved, no symlink expansion). */
export function isPathInside(root: string, path: string): boolean {
	const r = resolve(root);
	const p = resolve(path);
	if (p === r) return true;
	const prefix = r.endsWith(sep) ? r : `${r}${sep}`;
	return p.startsWith(prefix);
}

/** `realpath` when the path exists, else the resolved path as given. */
export function realPathOrResolved(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return resolve(path);
	}
}

/**
 * cwd policy for a launched CLI session: an existing, absolute directory whose
 * realpath is inside one of the allowed roots (`resolveCliCwdRoots`). Errors carry
 * a structured code: `invalid_cwd` (empty/relative/missing/not a directory) or
 * `cwd_not_allowed` (outside every allowed root).
 */
export function checkCliCwd(cwd: unknown, options: { env?: NodeJS.ProcessEnv; roots?: CliCwdRoots } = {}): CwdCheck {
	const env = options.env ?? process.env;
	const roots = options.roots ?? resolveCliCwdRoots(env);
	if (typeof cwd !== "string" || cwd.trim().length === 0) {
		return { ok: false, code: "invalid_cwd", message: "cwd must be a non-empty absolute directory path" };
	}
	const raw = cwd.trim();
	// NUL, CR and LF never reach the launcher: tmux argv / window labels reject
	// them, so a directory name carrying a newline is refused here as
	// `invalid_cwd` (400) instead of turning into a `launch_failed` (500).
	if (!raw.startsWith("/") || /[\0\r\n]/.test(raw)) {
		return { ok: false, code: "invalid_cwd", message: `cwd must be an absolute path: ${raw}` };
	}
	let resolved: string;
	try {
		if (!statSync(raw).isDirectory()) {
			return { ok: false, code: "invalid_cwd", message: `cwd is not a directory: ${raw}` };
		}
		resolved = realpathSync(raw);
	} catch {
		return { ok: false, code: "invalid_cwd", message: `cwd does not exist: ${raw}` };
	}
	if (roots === CLI_CWD_ROOTS_ANY) return { ok: true, cwd: resolved };
	const allowed = roots.map((root) => realPathOrResolved(root));
	if (!allowed.some((root) => isPathInside(root, resolved))) {
		return {
			ok: false,
			code: "cwd_not_allowed",
			message: `cwd is outside the allowed roots (${allowed.join(", ")}): ${resolved}`,
		};
	}
	return { ok: true, cwd: resolved };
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
