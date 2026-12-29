/**
 * Shared helpers for the pi-statusline web surface.
 *
 * The extension publishes a structured `WebCard` snapshot per live session into
 * a separate sub-store of the pi-status runtime directory; the pi-web plugin
 * server facet reads it back for the selected session. The sub-store keeps
 * statusline snapshots out of the tmux sidebar / pi-panel agent record list.
 *
 * No host imports here so both the extension (inside a pi process) and the
 * pi-web daemon plugin can use the same path/selection logic under plain Node.
 */
import { join } from "node:path";
import {
	defaultStatusStoreDirectory,
	isProcessAlive,
	type ProcessStatusRecord,
} from "../pi-status/store.ts";
import {
	WEB_CARD_VERSION,
	isWebCard,
	type WebCard,
	type WebCardItem,
	type WebCardLine,
} from "../pi-status/web-card.ts";

export const STATUSLINE_WEB_STORE_ENV = "PI_STATUSLINE_WEB_STORE_DIR";
export const STATUSLINE_WEB_SUBDIR = "statusline";

/** Runtime directory holding per-process statusline web snapshots. */
export function statuslineWebStoreDirectory(base?: string): string {
	const explicit = process.env[STATUSLINE_WEB_STORE_ENV]?.trim();
	if (explicit) return explicit;
	return join(base ?? defaultStatusStoreDirectory(), STATUSLINE_WEB_SUBDIR);
}

/**
 * Prepare a WebCard for the browser statusline: drop the animated `state`
 * frame item (the web surface renders live state separately and the frame
 * animation would otherwise rewrite the store every tick), then remove empty
 * lines. Returns a fresh card so callers cannot mutate the source.
 */
export function sanitizeStatuslineWebCard(card: WebCard): WebCard {
	const lines: WebCardLine[] = [];
	for (const line of card.lines) {
		const filter = (items: WebCardItem[] | undefined): WebCardItem[] | undefined => {
			if (!Array.isArray(items)) return undefined;
			const kept = items
				.filter((item) => item.source !== "state")
				.map((item) => ({
					...item,
					...(item.bar !== undefined ? { bar: { ...item.bar } } : {}),
				}));
			return kept.length > 0 ? kept : undefined;
		};
		if (Array.isArray(line.full)) {
			const full = filter(line.full);
			if (full !== undefined) lines.push({ full });
			continue;
		}
		const left = filter(line.left);
		const right = filter(line.right);
		const next: WebCardLine = {};
		if (left !== undefined) next.left = left;
		if (right !== undefined) next.right = right;
		if (left !== undefined || right !== undefined) lines.push(next);
	}
	return { version: WEB_CARD_VERSION, lines };
}

export interface StatuslineWebQuery {
	sessionId?: string | null;
	pid?: number | null;
}

export interface StatuslineWebSelection {
	record: ProcessStatusRecord;
	web: WebCard;
}

type ProcessProbe = (pid: number) => boolean;

/**
 * Pick the live statusline record for the selected pi-web session.
 *
 * - both `sessionId` and `pid` supplied: the record must match BOTH. pi-web's
 *   offline session summary keeps the previous pid, so a pid-only match could
 *   return a different (new) session's card for an old session.
 * - only `pid`: match by pid.
 * - only `sessionId`: match by sessionId (latest `updatedAt` wins).
 *
 * Dead processes and records without a valid `card.web` are ignored.
 */
export function selectStatuslineWebRecord(
	records: readonly ProcessStatusRecord[],
	query: StatuslineWebQuery,
	probe: ProcessProbe = isProcessAlive,
): StatuslineWebSelection | null {
	const pid = typeof query.pid === "number" && Number.isFinite(query.pid) && query.pid > 0
		? Math.trunc(query.pid)
		: null;
	const sessionId = typeof query.sessionId === "string" && query.sessionId.length > 0
		? query.sessionId
		: null;
	if (pid === null && sessionId === null) return null;
	const usable = records.filter((record) => {
		if (!probe(record.pid)) return false;
		const web = record.card?.web;
		return web !== undefined && isWebCard(web);
	});
	const matches = usable
		.filter((record) => {
			if (sessionId !== null && record.sessionId !== sessionId) return false;
			if (pid !== null && record.pid !== pid) return false;
			return true;
		})
		.sort((a, b) => b.updatedAt - a.updatedAt);
	const best = matches[0];
	return best ? { record: best, web: best.card!.web! } : null;
}
