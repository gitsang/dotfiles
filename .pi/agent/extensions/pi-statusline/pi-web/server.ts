/**
 * pi-statusline.footer — pi-web plugin server facet.
 *
 * Streams the structured `WebCard` snapshot published by the pi-statusline
 * extension for the selected pi-web session. The extension writes its
 * snapshots into a dedicated runtime sub-store (see ../web-snapshot.ts), so
 * this facet never sees tmux sidebar / pi-panel agent records.
 *
 * Registers:
 *   Stream `statusline` ?sessionId=<id>&pid=<pid> -> event: statusline
 *     { sessionId, pid, state, renderState, updatedAt, web: WebCard | null }
 */
import { StatusStore, type ProcessStatusRecord } from "../../pi-status/store.ts";
import type { WebCard } from "../../pi-status/web-card.ts";
import {
	selectStatuslineWebRecord,
	statuslineWebStoreDirectory,
} from "../web-snapshot.ts";

interface PluginLogger {
	debug(message: string, detail?: unknown): void;
	info(message: string, detail?: unknown): void;
	warn(message: string, detail?: unknown): void;
	error(message: string, detail?: unknown): void;
}

interface PluginRequest {
	method: string;
	path: string;
	query: Record<string, string>;
}

interface PluginStreamClient {
	readonly closed: boolean;
	readonly query: Record<string, string>;
	send(event: string, data: unknown): void;
	onClose(callback: () => void): void;
}

type PluginStreamHandler = (
	client: PluginStreamClient,
	req: PluginRequest,
) => void | (() => void) | Promise<void | (() => void)>;

interface PluginServerContext {
	readonly name: string;
	readonly version: string;
	log: PluginLogger;
	rpc: {
		register(
			method: string,
			handler: (params: unknown, req: PluginRequest) => unknown | Promise<unknown>,
		): () => void;
	};
	events: {
		stream(name: string, handler: PluginStreamHandler): () => void;
	};
}

export interface StatuslinePayload {
	sessionId: string | null;
	pid: number | null;
	state: ProcessStatusRecord["state"] | null;
	/**
	 * Derived display state (`idle|gen|waiting|done`). Records written by an
	 * older pi-statusline have no `renderState`; they fall back to `state`, so a
	 * client can always read this field.
	 */
	renderState: ProcessStatusRecord["renderState"] | null;
	updatedAt: number | null;
	web: WebCard | null;
}

const DEBOUNCE_MS = 10;

function parsePid(raw: unknown): number | null {
	if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.trunc(raw);
	if (typeof raw === "string" && raw.trim().length > 0) {
		const parsed = Number(raw.trim());
		if (Number.isFinite(parsed) && parsed > 0) return Math.trunc(parsed);
	}
	return null;
}

function parseSessionId(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const trimmed = raw.trim();
	return trimmed.length > 0 ? trimmed : null;
}

function buildPayload(
	records: readonly ProcessStatusRecord[],
	sessionId: string | null,
	pid: number | null,
): StatuslinePayload {
	const selection = selectStatuslineWebRecord(records, { sessionId, pid });
	if (!selection) {
		return { sessionId, pid, state: null, renderState: null, updatedAt: null, web: null };
	}
	return {
		sessionId: selection.record.sessionId,
		pid: selection.record.pid,
		state: selection.record.state,
		renderState: selection.record.renderState ?? selection.record.state,
		updatedAt: selection.record.updatedAt,
		web: selection.web,
	};
}

interface ClientEntry {
	client: PluginStreamClient;
	sessionId: string | null;
	pid: number | null;
	lastKey: string;
}

export async function activate(ctx: PluginServerContext): Promise<() => void> {
	const store = new StatusStore(statuslineWebStoreDirectory());
	const clients = new Set<ClientEntry>();
	let timer: ReturnType<typeof setTimeout> | undefined;

	const sendTo = (entry: ClientEntry): void => {
		if (entry.client.closed) return;
		let records: ProcessStatusRecord[];
		try {
			records = store.list();
		} catch {
			records = [];
		}
		const payload = buildPayload(records, entry.sessionId, entry.pid);
		const key = JSON.stringify(payload);
		if (key === entry.lastKey) return;
		entry.lastKey = key;
		try {
			entry.client.send("statusline", payload);
		} catch {
			// one client must not break the others
		}
	};

	const flush = (): void => {
		timer = undefined;
		for (const entry of [...clients]) sendTo(entry);
	};

	let disposeStream: (() => void) | null = null;
	let unsubscribe: (() => void) | null = null;
	const teardown = (): void => {
		if (timer !== undefined) {
			clearTimeout(timer);
			timer = undefined;
		}
		clients.clear();
		try {
			disposeStream?.();
		} catch {
			// ignore
		}
		disposeStream = null;
		try {
			unsubscribe?.();
		} catch {
			// ignore
		}
		unsubscribe = null;
		try {
			store.close();
		} catch {
			// ignore
		}
	};

	try {
		disposeStream = ctx.events.stream("statusline", (client, req) => {
			const sessionId = parseSessionId(client.query?.sessionId ?? req.query?.sessionId);
			const pid = parsePid(client.query?.pid ?? req.query?.pid);
			const entry: ClientEntry = { client, sessionId, pid, lastKey: "" };
			clients.add(entry);
			sendTo(entry);
			const cleanup = (): void => {
				clients.delete(entry);
			};
			try {
				client.onClose(cleanup);
			} catch {
				// ignore
			}
			return cleanup;
		});
		unsubscribe = store.subscribe(() => {
			if (clients.size === 0 || timer !== undefined) return;
			timer = setTimeout(flush, DEBOUNCE_MS);
			timer.unref?.();
		});
	} catch (error) {
		// Registration failed: never leak the stream watcher or the store.
		teardown();
		throw error;
	}

	return teardown;
}
