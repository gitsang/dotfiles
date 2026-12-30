/**
 * The generic "lead" mark of a pi-status card, shared by both pi-panel sidebars
 * (the tmux sidebar in `sidebar.ts` and the pi-web tree in `pi-web/tree.ts`).
 *
 * pi-status's render config marks the module(s) carrying a session's leading
 * identity with `lead: true` (its shipped `config.json` marks the `ext-lead`
 * ext-status slot placed before `title`; an extension that owns a session's
 * leading identity publishes its display text there). The structured render
 * model (`renderWebCard()`, stored as `card.web`) keeps that flag on the item,
 * so pi-panel recognizes "this session carries a lead mark" without knowing
 * which extension publishes it — no bot names, no glyphs and no ext-status keys
 * are hardcoded here, and records without `card.web` simply carry no mark.
 *
 * Pure module (no imports) so the browser facet can inline it and
 * `node --test` can run it.
 */

/** One item of a structured card line (`WebCardItem`-shaped, fields optional). */
export interface LeadCardItemLike {
	/** the render config marks this item `lead`: it leads the session's identity */
	lead?: boolean;
	/** display text; an empty item carries no mark (nothing would be drawn) */
	text?: string;
}

/** One structured card line (`WebCardLine`-shaped). */
export interface LeadCardLineLike {
	left?: readonly LeadCardItemLike[];
	right?: readonly LeadCardItemLike[];
	full?: readonly LeadCardItemLike[];
}

/** A structured card model (`card.web` / a server-facet agent's `card`). */
export interface LeadCardModelLike {
	lines?: readonly LeadCardLineLike[];
}

/** A pi-status store record (the tmux sidebar's input). */
export interface LeadRecordLike {
	card?: { web?: LeadCardModelLike };
}

/**
 * Copy of the top group holding the entries whose card carries a `lead` mark,
 * shared by both sidebars so the tmux pane and the web panel read alike. The
 * group is derived from the generic flag only — never from a bot name.
 */
export const LEAD_GROUP_LABEL = "Bots";

/** True when `item` is marked `lead` and actually shows text. */
export function itemHasLeadMark(item: LeadCardItemLike | undefined | null): boolean {
	if (item === undefined || item === null || typeof item !== "object") return false;
	return item.lead === true && typeof item.text === "string" && item.text.length > 0;
}

/**
 * True when any line of the structured card carries a `lead` item. Every line
 * is scanned (not just the first): the flag is the render config's decision and
 * a user may place the lead module on any configured line.
 */
export function cardHasLeadItem(card: LeadCardModelLike | undefined | null): boolean {
	const lines = card?.lines;
	if (!Array.isArray(lines)) return false;
	for (const line of lines) {
		if (line === undefined || line === null || typeof line !== "object") continue;
		for (const side of [line.left, line.right, line.full]) {
			if (!Array.isArray(side)) continue;
			for (const item of side) {
				if (itemHasLeadMark(item)) return true;
			}
		}
	}
	return false;
}

/** True when a store record's published card model carries a `lead` item. */
export function recordHasLeadCard(record: LeadRecordLike | undefined | null): boolean {
	return cardHasLeadItem(record?.card?.web);
}
