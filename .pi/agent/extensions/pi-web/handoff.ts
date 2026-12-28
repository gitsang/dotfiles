/**
 * Session handoff across pi session replacement (/new, /resume, /fork, /reload).
 *
 * Session replacement tears down the extension runtime and loads a fresh
 * instance in the same process, so closure state cannot carry over. The old
 * instance leaves a single record on a process-wide symbol and the new instance
 * consumes it in its first `hello`.
 */

import { HANDOFF_REASONS, isHandoffReason, type HandoffReason } from "./protocol.ts";

export const HANDOFF_SYMBOL = Symbol.for("pi-web.handoff");
export const HANDOFF_TTL_MS = 10_000;

export interface StoredHandoff {
	previousSessionId: string;
	reason: HandoffReason;
	/** Epoch ms when the handoff was stored. */
	at: number;
}

export interface StoreHandoffInput {
	previousSessionId: string;
	reason: HandoffReason;
	at?: number;
}

/** Stores/replaces the single handoff slot on `store` (normally `globalThis`). */
export function storeHandoff(store: object, data: StoreHandoffInput, now: number = Date.now()): void {
	const record = store as Record<PropertyKey, unknown>;
	record[HANDOFF_SYMBOL] = {
		previousSessionId: data.previousSessionId,
		reason: data.reason,
		at: typeof data.at === "number" && Number.isFinite(data.at) ? data.at : now,
	} satisfies StoredHandoff;
}

/**
 * Removes and returns the pending handoff, or undefined when absent, expired or
 * malformed. Expired/malformed records are still consumed (removed).
 */
export function takeHandoff(store: object, now: number = Date.now(), ttlMs: number = HANDOFF_TTL_MS): StoredHandoff | undefined {
	const record = store as Record<PropertyKey, unknown>;
	if (!(HANDOFF_SYMBOL in record)) return undefined;
	const value = record[HANDOFF_SYMBOL];
	delete record[HANDOFF_SYMBOL];
	if (typeof value !== "object" || value === null) return undefined;
	const candidate = value as Partial<StoredHandoff>;
	const { previousSessionId, reason, at } = candidate;
	if (typeof previousSessionId !== "string" || previousSessionId.length === 0) return undefined;
	if (!isHandoffReason(reason)) return undefined;
	if (typeof at !== "number" || !Number.isFinite(at)) return undefined;
	if (now - at > ttlMs) return undefined;
	return { previousSessionId, reason, at };
}

export { HANDOFF_REASONS, isHandoffReason };
export type { HandoffReason };
