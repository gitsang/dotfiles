/**
 * Daemon configuration: `<dataDir>/server.json`, password hashing and the
 * HMAC cookie secret derivation.
 */

import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, openSync, closeSync, readFileSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { formatError, type LoggerLike } from "./log.ts";
import { DEFAULT_HOSTNAME, DEFAULT_PORT, isRecord } from "./wire.ts";

export const SERVER_CONFIG_FILE = "server.json";
export const PID_FILE = "pi-web.pid";
export const LOG_FILE = "pi-web.log";

const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const HASH_PREFIX = "scrypt";

export interface ServerConfig {
	port: number;
	hostname: string;
	passwordHash: string | null;
	createdAt: string;
}

export function defaultServerConfig(now: Date = new Date()): ServerConfig {
	return { port: DEFAULT_PORT, hostname: DEFAULT_HOSTNAME, passwordHash: null, createdAt: now.toISOString() };
}

export function serverConfigPath(dataDir: string): string {
	return join(dataDir, SERVER_CONFIG_FILE);
}

export function pidFilePath(dataDir: string): string {
	return join(dataDir, PID_FILE);
}

export function logFilePath(dataDir: string): string {
	return join(dataDir, LOG_FILE);
}

export interface LoadServerConfigResult {
	config: ServerConfig;
	path: string;
	exists: boolean;
	warnings: string[];
}

export function loadServerConfig(dataDir: string): LoadServerConfigResult {
	const path = serverConfigPath(dataDir);
	const defaults = defaultServerConfig();
	const warnings: string[] = [];
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT") warnings.push(`cannot read ${path}: ${formatError(error)}`);
		return { config: defaults, path, exists: false, warnings };
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		warnings.push(`invalid JSON in ${path}: ${formatError(error)}; using defaults`);
		return { config: defaults, path, exists: true, warnings };
	}
	if (!isRecord(parsed)) {
		warnings.push(`expected a JSON object in ${path}; using defaults`);
		return { config: defaults, path, exists: true, warnings };
	}
	const config: ServerConfig = { ...defaults };
	if (typeof parsed.port === "number" && Number.isInteger(parsed.port) && parsed.port >= 0 && parsed.port <= 65535) {
		config.port = parsed.port;
	} else if (parsed.port !== undefined) {
		warnings.push(`invalid "port" in ${path}; using default ${DEFAULT_PORT}`);
	}
	if (typeof parsed.hostname === "string" && parsed.hostname.trim().length > 0) {
		config.hostname = parsed.hostname.trim();
	} else if (parsed.hostname !== undefined) {
		warnings.push(`invalid "hostname" in ${path}; using default ${DEFAULT_HOSTNAME}`);
	}
	if (typeof parsed.passwordHash === "string" && isPasswordHash(parsed.passwordHash)) {
		config.passwordHash = parsed.passwordHash;
	} else if (typeof parsed.passwordHash === "string" && parsed.passwordHash.length > 0) {
		warnings.push(`unrecognized "passwordHash" format in ${path}; treating as unset`);
	}
	if (typeof parsed.createdAt === "string" && !Number.isNaN(Date.parse(parsed.createdAt))) {
		config.createdAt = parsed.createdAt;
	}
	return { config, path, exists: true, warnings };
}

/** Atomic write with 0600 permissions (tmp + rename in the same directory). */
export function saveServerConfig(dataDir: string, config: ServerConfig): string {
	mkdirSync(dataDir, { recursive: true, mode: 0o700 });
	const path = serverConfigPath(dataDir);
	const tmp = join(dataDir, `.${SERVER_CONFIG_FILE}.${process.pid}.${Date.now()}.tmp`);
	const payload = `${JSON.stringify(config, null, 2)}\n`;
	const fd = openSync(tmp, "w", 0o600);
	try {
		writeSync(fd, payload);
	} finally {
		closeSync(fd);
	}
	try {
		chmodSync(tmp, 0o600);
	} catch {
		// best effort
	}
	renameSync(tmp, path);
	try {
		chmodSync(path, 0o600);
	} catch {
		// best effort
	}
	return path;
}

// ---------------------------------------------------------------------------
// Passwords
// ---------------------------------------------------------------------------

/** scrypt hash in the format `scrypt$<saltHex>$<hashHex>`. */
export function hashPassword(password: string): string {
	const salt = randomBytes(SCRYPT_SALT_BYTES);
	const hash = scryptSync(password, salt, SCRYPT_KEYLEN);
	return `${HASH_PREFIX}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function isPasswordHash(value: unknown): value is string {
	if (typeof value !== "string") return false;
	const parts = value.split("$");
	if (parts.length !== 3) return false;
	if (parts[0] !== HASH_PREFIX) return false;
	return /^[0-9a-f]{16,128}$/.test(parts[1]) && /^[0-9a-f]{64,256}$/.test(parts[2]);
}

export function verifyPasswordHash(password: string, stored: string): boolean {
	const parts = stored.split("$");
	if (parts.length !== 3 || parts[0] !== HASH_PREFIX) return false;
	let salt: Buffer;
	let expected: Buffer;
	try {
		salt = Buffer.from(parts[1], "hex");
		expected = Buffer.from(parts[2], "hex");
	} catch {
		return false;
	}
	if (salt.length === 0 || expected.length === 0) return false;
	let actual: Buffer;
	try {
		actual = scryptSync(password, salt, expected.length);
	} catch {
		return false;
	}
	if (actual.length !== expected.length) return false;
	try {
		return timingSafeEqual(actual, expected);
	} catch {
		return false;
	}
}

/** Constant-time string comparison for passwords/tokens. */
export function safeEqual(a: string, b: string): boolean {
	const ah = createHmac("sha256", "pi-web.compare.v1").update(a).digest();
	const bh = createHmac("sha256", "pi-web.compare.v1").update(b).digest();
	try {
		return timingSafeEqual(ah, bh) && a.length === b.length;
	} catch {
		return false;
	}
}

export function generatePassword(): string {
	return randomBytes(15).toString("base64url");
}

/**
 * Cookie signing secret. Derived deterministically from the effective password
 * material (an env/CLI override password, else the stored password hash), so a
 * password change invalidates outstanding cookies.
 */
export function deriveAuthSecret(material: { password?: string | null; passwordHash?: string | null }): string | null {
	if (material.password) {
		return createHmac("sha256", "pi-web.secret.v1").update(`password:${material.password}`).digest("hex");
	}
	if (material.passwordHash) {
		return createHmac("sha256", "pi-web.secret.v1").update(`hash:${material.passwordHash}`).digest("hex");
	}
	return null;
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

export function ensurePrivateDir(dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	try {
		const stat = statSync(dir);
		if ((stat.mode & 0o777) !== 0o700) chmodSync(dir, 0o700);
	} catch {
		// best effort
	}
}

export function writePidFile(dataDir: string, pid: number): string {
	ensurePrivateDir(dataDir);
	const path = pidFilePath(dataDir);
	const tmp = join(dataDir, `.${PID_FILE}.${process.pid}.tmp`);
	const fd = openSync(tmp, "w", 0o600);
	try {
		writeSync(fd, `${pid}\n`);
	} finally {
		closeSync(fd);
	}
	renameSync(tmp, path);
	return path;
}

export function readPidFile(dataDir: string): number | null {
	try {
		const raw = readFileSync(pidFilePath(dataDir), "utf8").trim();
		if (!/^[1-9]\d*$/.test(raw)) return null;
		const pid = Number.parseInt(raw, 10);
		return Number.isSafeInteger(pid) ? pid : null;
	} catch {
		return null;
	}
}

export function removePidFile(dataDir: string, pid: number): void {
	const current = readPidFile(dataDir);
	if (current !== pid) return;
	try {
		unlinkSync(pidFilePath(dataDir));
	} catch {
		// ignore
	}
}

export function warnConfig(warnings: string[], log?: LoggerLike): void {
	for (const warning of warnings) log?.warn?.(warning);
}

// ---------------------------------------------------------------------------
// TUI keybindings (`<agentDir>/keybindings.json`, docs/keybindings.md)
// ---------------------------------------------------------------------------

export const KEYBINDINGS_FILE = "keybindings.json";

export interface KeybindingsFile {
	path: string;
	exists: boolean;
	/** `action id -> normalized chord list` (an empty list disables the action). */
	actions: Record<string, string[]>;
}

export function keybindingsFilePath(agentDir: string): string {
	return join(agentDir, KEYBINDINGS_FILE);
}

/**
 * Read the user's pi TUI keybinding file for the web client (read-only pass-through):
 * `{ "<action id>": "chord" }` or `{ "<action id>": ["chord", ...] }`. Missing or
 * invalid files answer with `exists: false` / no actions — the frontend then uses
 * the documented TUI defaults.
 */
export function loadKeybindingsFile(agentDir: string): KeybindingsFile {
	const path = keybindingsFilePath(agentDir);
	let raw: string;
	try {
		raw = readFileSync(path, "utf8");
	} catch {
		return { path, exists: false, actions: {} };
	}
	const actions: Record<string, string[]> = {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return { path, exists: true, actions };
	}
	if (!isRecord(parsed)) return { path, exists: true, actions };
	for (const [key, value] of Object.entries(parsed)) {
		if (key.startsWith("$")) continue;
		if (typeof value === "string") {
			const chord = value.trim();
			if (chord) actions[key] = [chord];
		} else if (Array.isArray(value)) {
			actions[key] = value.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean);
		}
	}
	return { path, exists: true, actions };
}
