/**
 * Structured card model for web surfaces.
 *
 * `renderWebCard()` in render.ts produces this host-free, JSON-serialisable
 * model from the same render config (lines + modules) as the terminal
 * `renderLines()` output. The card snapshot in the status store carries it
 * alongside the ANSI `lines`, so browser clients can render native DOM
 * (chips, progress bars, labels) without parsing terminal escape sequences or
 * depending on Nerd Font glyphs.
 */

export const WEB_CARD_VERSION = 1;

export interface WebCardBar {
	/** 0..100 (null when context usage is unknown) */
	percent: number | null;
	/** terminal cell count from the module config; web uses it as a hint */
	cells: number;
	/** true when the number is a post-compaction estimate */
	estimated?: boolean;
}

export interface WebCardItem {
	/** module name from the render config (e.g. "model", "ctxBar") */
	key: string;
	/** fixed data source (e.g. "model.id", "usage.input", "ctx.bar") */
	source: string;
	/** formatted display text without ANSI or Nerd Font glyphs */
	text: string;
	/** resolved Tokyo Night palette colour as "r;g;b" */
	color: string;
	group: number;
	priority: number;
	/** ext-status key for `source === "ext-status"` modules */
	extKey?: string;
	estimated?: boolean;
	/** structured progress bar for `source === "ctx.bar"` */
	bar?: WebCardBar;
	/** truncation hint from the module config, when set */
	truncate?: "start" | "end";
	/** primitive raw source value (useful for semantic web styling) */
	value?: string | number | boolean | null;
}

export interface WebCardLine {
	left?: WebCardItem[];
	right?: WebCardItem[];
	full?: WebCardItem[];
}

export interface WebCard {
	version: typeof WEB_CARD_VERSION;
	lines: WebCardLine[];
}

function isObj(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function isBar(value: unknown): value is WebCardBar {
	if (!isObj(value)) return false;
	return (value.percent === null || (isFiniteNumber(value.percent) && value.percent >= 0))
		&& isFiniteNumber(value.cells) && value.cells >= 0
		&& (value.estimated === undefined || typeof value.estimated === "boolean");
}

function isItem(value: unknown): value is WebCardItem {
	if (!isObj(value)) return false;
	if (!isNonEmptyString(value.key) || typeof value.source !== "string") return false;
	if (typeof value.text !== "string") return false;
	if (typeof value.color !== "string") return false;
	if (!isFiniteNumber(value.group) || !isFiniteNumber(value.priority)) return false;
	if (value.extKey !== undefined && typeof value.extKey !== "string") return false;
	if (value.estimated !== undefined && typeof value.estimated !== "boolean") return false;
	if (value.bar !== undefined && !isBar(value.bar)) return false;
	if (value.truncate !== undefined && value.truncate !== "start" && value.truncate !== "end") return false;
	if (value.value !== undefined
		&& value.value !== null
		&& typeof value.value !== "string"
		&& typeof value.value !== "number"
		&& typeof value.value !== "boolean") {
		return false;
	}
	return true;
}

function isItemList(value: unknown): value is WebCardItem[] {
	return Array.isArray(value) && value.every(isItem);
}

function isLine(value: unknown): value is WebCardLine {
	if (!isObj(value)) return false;
	if (value.left !== undefined && !isItemList(value.left)) return false;
	if (value.right !== undefined && !isItemList(value.right)) return false;
	if (value.full !== undefined && !isItemList(value.full)) return false;
	return true;
}

export function isWebCard(value: unknown): value is WebCard {
	if (!isObj(value)) return false;
	return value.version === WEB_CARD_VERSION
		&& Array.isArray(value.lines)
		&& value.lines.every(isLine);
}

function cloneItem(item: WebCardItem): WebCardItem {
	return {
		...item,
		...(item.bar !== undefined ? { bar: { ...item.bar } } : {}),
	};
}

function cloneLine(line: WebCardLine): WebCardLine {
	return {
		...(line.left !== undefined ? { left: line.left.map(cloneItem) } : {}),
		...(line.right !== undefined ? { right: line.right.map(cloneItem) } : {}),
		...(line.full !== undefined ? { full: line.full.map(cloneItem) } : {}),
	};
}

export function cloneWebCard(card: WebCard): WebCard {
	return { version: WEB_CARD_VERSION, lines: card.lines.map(cloneLine) };
}
