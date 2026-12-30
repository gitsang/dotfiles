/**
 * pi-bot/status.ts — the statusline segment of a bot session.
 *
 * pi-bot owns the segment, pi-status owns the line: the status goes out through
 * pi-status's generic ext-status mechanism, into the module its shipped
 * `config.json` marks as the lead slot (`LEAD_STATUS_KEY = "ext-lead"`, the
 * module placed before `title` on line 0 and flagged `lead: true` for web
 * cards). Nothing about bots lives in pi-status — it renders whatever text is
 * published under that key with whatever presentation the publisher registered.
 *
 * Presentation: the Nerd Font `nf-md-robot` glyph (U+F06A9, one grapheme, one
 * terminal cell — a Private Use codepoint, East Asian Width Ambiguous, which
 * pi-tui's `visibleWidth` counts as 1) + orange + priority 105 (>= 90, so the
 * segment is never dropped when the line overflows: the title yields first).
 * The glyph is registered as presentation, never sent in the text, so it stays
 * out of web cards.
 *
 * A session that belongs to no bot publishes nothing: the slot then renders
 * nothing at all (no text, no spacer) and the line is byte-identical to a line
 * without it.
 *
 * Pure (no pi imports) so `bots.test.ts` can drive it with a recording sink.
 */

import { resolveBotName, type BotIdentityProbe } from "./bots.ts";

/** Text published under `BOT_STATUS_KEY` is the bot name; this segment is its. */
// Must stay in sync with pi-status: `LEAD_STATUS_KEY` in render.ts and the
// `extLead` module key in its config.json — bots.test.ts pins both.
export const BOT_STATUS_KEY = "ext-lead";
/** Nerd Font `nf-md-robot` (U+F06A9): one grapheme, one cell, not an emoji. */
export const BOT_STATUS_GLYPH = "\u{F06A9}";
export const BOT_STATUS_COLOR = "orange";
/** >= 90: pi-status never drops such a segment (the title goes first). */
export const BOT_STATUS_PRIORITY = 105;

/** The presentation pi-bot registers for its status key. */
export const BOT_STATUS_SOURCE = {
	glyph: BOT_STATUS_GLYPH,
	color: BOT_STATUS_COLOR,
	priority: BOT_STATUS_PRIORITY,
} as const;

/**
 * The two pi-status kernel calls the status needs; `index.ts` wires them to
 * `registerExtStatusSource` / `setExternalStatus`.
 */
export interface BotStatusSink {
	registerSource(key: string, source: { glyph?: string; color?: string; priority?: number }): void;
	setStatus(key: string, text: string | undefined): void;
}

/** Tell pi-status how the lead segment looks (once, at extension load). */
export function registerBotStatus(sink: BotStatusSink): void {
	sink.registerSource(BOT_STATUS_KEY, { ...BOT_STATUS_SOURCE });
}

/**
 * Publish this session's bot identity — the bot name, or `undefined` to clear
 * the segment for a session that belongs to no bot. Returns what it published.
 */
export function publishBotStatus(sink: BotStatusSink, probe: BotIdentityProbe = {}): string | undefined {
	let name: string | undefined;
	try {
		name = resolveBotName(probe);
	} catch {
		/* status probing must never break a session */
	}
	sink.setStatus(BOT_STATUS_KEY, name);
	return name;
}
