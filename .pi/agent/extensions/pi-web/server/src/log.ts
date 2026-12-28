/**
 * Timestamped logger for the pi-web daemon/CLI.
 *
 * Writes to stdout/stderr and optionally appends to a log file. Callers must
 * never pass passwords/cookies/tokens; the daemon only logs the generated
 * first-start password once in the startup banner (as required by
 * WEB_PROTOCOL.md).
 */

import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";
import type { Writable } from "node:stream";

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_RANK: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export interface LoggerLike {
	debug(message: string, detail?: string): void;
	info(message: string, detail?: string): void;
	warn(message: string, detail?: string): void;
	error(message: string, detail?: string): void;
}

export interface LoggerOptions {
	level?: LogLevel;
	stdout?: Writable | null;
	stderr?: Writable | null;
	filePath?: string | null;
	now?: () => Date;
	/** Silent logger for tests that do not care about logs. */
	silent?: boolean;
}

export interface Logger extends LoggerLike {
	debug(message: string, detail?: string): void;
	info(message: string, detail?: string): void;
	warn(message: string, detail?: string): void;
	error(message: string, detail?: string): void;
	/** Writes unconditionally (used for the startup banner). */
	line(text: string): void;
	close(): void;
	readonly filePath: string | null;
}

export function formatError(error: unknown): string {
	if (error instanceof Error) return error.message;
	if (typeof error === "string") return error;
	try {
		return JSON.stringify(error);
	} catch {
		return String(error);
	}
}

function createNoopLogger(): Logger {
	const noop = () => {};
	return {
		debug: noop,
		info: noop,
		warn: noop,
		error: noop,
		line: noop,
		close: noop,
		filePath: null,
	};
}

export const NOOP_LOGGER: Logger = createNoopLogger();

export function createLogger(options: LoggerOptions = {}): Logger {
	if (options.silent) return createNoopLogger();
	const level: LogLevel = options.level ?? "info";
	const minRank = LEVEL_RANK[level];
	const now = options.now ?? (() => new Date());
	const stdout = options.stdout === undefined ? process.stdout : options.stdout;
	const stderr = options.stderr === undefined ? process.stderr : options.stderr;
	let fd: number | null = null;
	const filePath = options.filePath ?? null;
	if (filePath) {
		try {
			mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
			fd = openSync(filePath, "a", 0o600);
		} catch {
			fd = null;
		}
	}

	const writeToFile = (line: string) => {
		if (fd === null) return;
		try {
			writeSync(fd, line);
		} catch {
			// ignore disk errors
		}
	};

	const emit = (lvl: LogLevel, message: string, detail?: string) => {
		if (LEVEL_RANK[lvl] < minRank) return;
		const suffix = detail !== undefined && detail.length > 0 ? ` ${detail}` : "";
		const line = `${now().toISOString()} ${lvl.toUpperCase()} ${message}${suffix}\n`;
		const stream = lvl === "warn" || lvl === "error" ? stderr : stdout;
		try {
			stream?.write(line);
		} catch {
			// ignore stream errors
		}
		writeToFile(line);
	};

	return {
		debug: (message, detail) => emit("debug", message, detail),
		info: (message, detail) => emit("info", message, detail),
		warn: (message, detail) => emit("warn", message, detail),
		error: (message, detail) => emit("error", message, detail),
		line(text: string) {
			const line = text.endsWith("\n") ? text : `${text}\n`;
			try {
				stdout?.write(line);
			} catch {
				// ignore
			}
			writeToFile(line);
		},
		close() {
			if (fd !== null) {
				try {
					closeSync(fd);
				} catch {
					// ignore
				}
				fd = null;
			}
		},
		filePath,
	};
}
