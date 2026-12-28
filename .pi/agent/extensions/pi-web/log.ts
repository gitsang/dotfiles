/**
 * Small in-memory ring logger for pi-web diagnostics.
 *
 * All logs stay in-process (bounded) and are surfaced through `/pi-web logs [n]`.
 * Nothing here writes to disk or to the terminal.
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogEntry {
	ts: number;
	level: LogLevel;
	message: string;
}

export interface LoggerLike {
	debug?(message: string, detail?: string): void;
	info?(message: string, detail?: string): void;
	warn?(message: string, detail?: string): void;
	error?(message: string, detail?: string): void;
}

/** Human readable one-line error text; never throws on weird thrown values. */
export function formatError(error: unknown): string {
	if (error instanceof Error) {
		const message = error.message;
		if (message) return message;
		return error.name || "Error";
	}
	if (typeof error === "string") return error;
	try {
		return String(error);
	} catch {
		return "unknown error";
	}
}

export interface RingLoggerOptions {
	capacity?: number;
	now?: () => number;
	maxLineChars?: number;
}

const DEFAULT_CAPACITY = 200;
const DEFAULT_MAX_LINE_CHARS = 2000;
const LEVEL_LABELS: Record<LogLevel, string> = {
	debug: "DEBUG",
	info: "INFO",
	warn: "WARN",
	error: "ERROR",
};

export class RingLogger implements LoggerLike {
	readonly capacity: number;
	private readonly now: () => number;
	private readonly maxLineChars: number;
	private entries: LogEntry[] = [];

	constructor(options: RingLoggerOptions = {}) {
		const capacity = Math.trunc(options.capacity ?? DEFAULT_CAPACITY);
		this.capacity = Number.isFinite(capacity) && capacity > 0 ? capacity : DEFAULT_CAPACITY;
		this.now = options.now ?? Date.now;
		const maxLineChars = Math.trunc(options.maxLineChars ?? DEFAULT_MAX_LINE_CHARS);
		this.maxLineChars = Number.isFinite(maxLineChars) && maxLineChars > 0 ? maxLineChars : DEFAULT_MAX_LINE_CHARS;
	}

	debug(message: string, detail?: string): void {
		this.add("debug", message, detail);
	}

	info(message: string, detail?: string): void {
		this.add("info", message, detail);
	}

	warn(message: string, detail?: string): void {
		this.add("warn", message, detail);
	}

	error(message: string, detail?: string): void {
		this.add("error", message, detail);
	}

	/** Number of stored entries. */
	get size(): number {
		return this.entries.length;
	}

	/** Snapshot of stored entries (oldest first). */
	entriesSnapshot(): LogEntry[] {
		return this.entries.map((entry) => ({ ...entry }));
	}

	/** Last `count` stored entries, formatted as `HH:MM:SS.mmm LEVEL message` lines. */
	tail(count: number): string[] {
		const requested = Number.isFinite(count) ? Math.trunc(count) : 50;
		const take = Math.max(1, Math.min(this.capacity, requested));
		return this.entries.slice(-take).map(formatLogEntry);
	}

	clear(): void {
		this.entries = [];
	}

	private add(level: LogLevel, message: string, detail?: string): void {
		let text: string;
		try {
			text = typeof message === "string" ? message : String(message);
			if (detail !== undefined && detail !== "") text = `${text}: ${detail}`;
		} catch {
			text = "(unprintable log message)";
		}
		if (text.length > this.maxLineChars) text = `${text.slice(0, this.maxLineChars)}…`;
		this.entries.push({ ts: this.now(), level, message: text });
		if (this.entries.length > this.capacity) {
			this.entries.splice(0, this.entries.length - this.capacity);
		}
	}
}

export function formatLogEntry(entry: LogEntry): string {
	const stamp = new Date(entry.ts).toISOString().slice(11, 23);
	return `${stamp} ${LEVEL_LABELS[entry.level]} ${entry.message}`;
}
