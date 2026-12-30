import { RENDER_STATE_PRIORITY, effectiveRecordState } from "../pi-status/aggregate.ts";
import { piStateAnimationFrames, valueMapDisplay } from "../pi-status/pi-state-frames.ts";
import type { ProcessStatusRecord, SubagentSnapshot } from "../pi-status/store.ts";
import { LEAD_GROUP_LABEL, recordHasLeadCard } from "./lead.ts";
// Type-only: sidebar-protocol imports SidebarLogicalRow/SidebarHit from here, so
// this direction stays erasable at runtime (no import cycle).
import type { SidebarAgentRef } from "./sidebar-protocol.ts";

export interface SidebarHit {
	/** 0-based row index into the returned `lines` (post-clipping; clipping never changes row count) */
	row: number;
	kind: "jump" | "toggle";
	/** agent identity: sessionId, else String(pid) */
	agentId: string;
	/** tmux location; absent for tmux-less records */
	paneId?: string;
	windowId?: string;
	serverId?: string;
}

export interface SidebarRenderResult {
	lines: string[];
	hits: SidebarHit[];
	/** total row count before viewport clipping */
	totalRows: number;
	/** first visible row (clamped into 0..maxScrollOffset) */
	scrollOffset: number;
	/** largest allowed scrollOffset; 0 when everything fits */
	maxScrollOffset: number;
	/**
	 * True when a visible row is driven by the valueMap frame clock (a running
	 * subagent row drawn with an array `piState` entry of ≥ 2 frames), so a
	 * repaint at a later `now` can change the frame without the records changing.
	 */
	animating: boolean;
}

/** One logical row of a viewport-independent frame (see renderSidebarLogicalFrame). */
export interface SidebarLogicalRow {
	text: string;
	/** focus-styled variant of `text`; present only for agent card rows when color is true */
	focused?: string;
	/** owning card's agent id (sessionId, else String(pid)); absent on non-card rows */
	agentId?: string;
	/** redrawn every frame by the valueMap frame clock */
	animating?: boolean;
}

export interface SidebarLogicalFrame {
	rows: SidebarLogicalRow[];
	/** hits carry logical row indices (index into `rows`) */
	hits: SidebarHit[];
	totalRows: number;
	/** any logical row animates */
	animating: boolean;
	/** one ref per rendered agent card, in render order */
	agents: SidebarAgentRef[];
}

export interface SidebarRenderOptions {
	now?: number;
	allSessions?: boolean;
	serverId?: string;
	/** v2 session-scope filter target; the card layout draws no `*` marker */
	currentWindowId?: string;
	/** active pane of the sidebar's own tmux window → gray background on that agent's card */
	hostPaneId?: string;
	/** the sidebar pane's own tmux pane id; equal to hostPaneId when the sidebar is focused */
	selfPaneId?: string;
	color?: boolean;
	maxSubagents?: number;
	width?: number;
	/** agent ids whose subagent section is collapsed */
	collapsed?: ReadonlySet<string> | readonly string[];
	/** viewport height in rows; 0 / undefined = no clipping (render every row) */
	rows?: number;
	/** first visible row of the full render, clamped to 0..maxScrollOffset */
	scrollOffset?: number;
}

const DEFAULT_WIDTH = 80;
const MIN_WIDTH = 12;
/** `│ ` + ` │` around the card content */
const CARD_CHROME = 4;
const DEFAULT_MAX_SUBAGENTS = 8;
const MAX_SUBAGENT_DEPTH = 3;
/** card content shown when a record carries no usable statusline lines */
const PLACEHOLDER_LINE = "statusline pending…";

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const BG_FOCUS = "\x1b[48;2;54;58;79m";

function fg(red: number, green: number, blue: number): string {
	return `\x1b[38;2;${red};${green};${blue}m`;
}

const COLOR_GEN = fg(125, 207, 255);
const COLOR_DONE = fg(158, 206, 106);
const COLOR_COMMENT = fg(86, 95, 137);
/** Tokyo Night blue (non-bold): frame lines of the focused card */
const COLOR_FRAME_FOCUS = fg(122, 162, 247);
const COLOR_TITLE = fg(194, 202, 245);
const COLOR_TOKENS = fg(158, 206, 106);
const COLOR_MARKER = fg(224, 175, 104);
const COLOR_SUBAGENT_TYPE = fg(224, 175, 104);

// `gen < waiting < done < idle`, shared with the pi-web facet and the tree model;
// the state a record is judged on is `effectiveRecordState` (a record that is
// waiting still reports `state: done|idle` so older readers keep working).
const STATE_PRIORITY = RENDER_STATE_PRIORITY;


const UNKNOWN_SUBAGENT_GLYPH = "·";
const SUBAGENT_GLYPH = new Map<string, string>([
	["running", "●"],
	["queued", "○"],
	["completed", "✓"],
	["steered", "»"],
	["aborted", "■"],
	["stopped", "■"],
	["error", "✗"],
	["failed", "✗"],
]);

const SGR_PATTERN = /\x1b\[[0-9;]*m/y;
const SGR_GLOBAL_PATTERN = /\x1b\[[0-9;]*m/g;

const EMPTY_COLLAPSED: ReadonlySet<string> = new Set<string>();

interface ClipToken {
	sgr: boolean;
	value: string;
	/** terminal cell width of this token (SGR sequences are 0) */
	width: number;
}

interface EmittedRow {
	text: string;
	/** clickable target of this row, when any */
	hit?: { kind: "jump" | "toggle"; record: ProcessStatusRecord };
	/** row redrawn every frame by the valueMap frame clock */
	animating?: boolean;
}

/** Full-list row before viewport clipping (shared by both renderers). */
interface BuiltRow {
	text: string;
	/** focus-styled variant of `text`; set only on card rows when requested */
	focusedText?: string;
	/** record whose card emitted this row; absent on non-card rows */
	owner?: ProcessStatusRecord;
	hit?: EmittedRow["hit"];
	animating?: boolean;
}

interface RowBuildRequest {
	/** tmux pane whose card is drawn focused (renderSidebarLines only) */
	hostPaneId?: string;
	/** also compute the focus-styled text for every card row (logical frames) */
	focusAlternates: boolean;
}

function colorize(enabled: boolean, code: string, text: string): string {
	if (!enabled || text.length === 0) return text;
	return `${code}${text}${RESET}`;
}

function oneLine(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

function compareStrings(a: string, b: string): number {
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

function stripTrailingZero(value: string): string {
	return value.endsWith(".0") ? value.slice(0, -2) : value;
}

function normalizeWidth(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value)) return DEFAULT_WIDTH;
	return Math.max(MIN_WIDTH, Math.trunc(value));
}

function normalizeCount(value: number | undefined, fallback: number): number {
	if (value === undefined) return fallback;
	if (value === Number.POSITIVE_INFINITY || value === Number.NEGATIVE_INFINITY) return fallback;
	if (Number.isNaN(value)) return 0;
	return Math.max(0, Math.trunc(value));
}

function toCollapsedSet(input: ReadonlySet<string> | readonly string[] | undefined): ReadonlySet<string> {
	if (input === undefined) return EMPTY_COLLAPSED;
	if (Array.isArray(input)) return new Set(input as readonly string[]);
	return input as ReadonlySet<string>;
}

function agentId(record: ProcessStatusRecord): string {
	const sessionId = record.sessionId ?? "";
	return sessionId.length > 0 ? sessionId : String(record.pid);
}

function cardSortTime(record: ProcessStatusRecord): number {
	if (typeof record.lastDoneAt === "number" && Number.isFinite(record.lastDoneAt)) {
		return record.lastDoneAt;
	}
	// Legacy records written before `lastDoneAt` existed: a running card's
	// updatedAt moves on every publish, so never use it to order `gen` cards.
	return record.state === "gen" ? 0 : record.updatedAt;
}

function compareCardsByUpdatedAt(a: ProcessStatusRecord, b: ProcessStatusRecord): number {
	// `lastDoneAt` stays fixed while an agent is generating (its updatedAt keeps
	// moving), so ordering is by the last completed turn and cards do not churn.
	const byTime = cardSortTime(b) - cardSortTime(a);
	if (byTime !== 0) return byTime;
	// Stable tie-break: state priority, then pid (never updatedAt, which would
	// reintroduce running-order churn).
	const priority =
		STATE_PRIORITY[effectiveRecordState(a)] - STATE_PRIORITY[effectiveRecordState(b)];
	if (priority !== 0) return priority;
	return a.pid - b.pid;
}

function compareAgents(a: ProcessStatusRecord, b: ProcessStatusRecord): number {
	const priority =
		STATE_PRIORITY[effectiveRecordState(a)] - STATE_PRIORITY[effectiveRecordState(b)];
	if (priority !== 0) return priority;
	if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
	return a.pid - b.pid;
}

function compareSubagents(a: SubagentSnapshot, b: SubagentSnapshot): number {
	const startA = Number.isFinite(a.startedAt) ? a.startedAt : 0;
	const startB = Number.isFinite(b.startedAt) ? b.startedAt : 0;
	if (startA !== startB) return startA - startB;
	return compareStrings(a.id, b.id);
}

function subagentGlyph(status: string, now: number, frames: readonly string[] | undefined): string {
	// Only running rows animate; every other status keeps its static glyph.
	if (status === "running" && frames !== undefined) {
		const frame = valueMapDisplay(frames, now);
		if (frame !== undefined && frame.length > 0) return frame;
	}
	return SUBAGENT_GLYPH.get(status) ?? UNKNOWN_SUBAGENT_GLYPH;
}

/** True when `status`'s glyph advances with the frame clock (running + ≥2 frames). */
function subagentAnimating(status: string, frames: readonly string[] | undefined): boolean {
	return status === "running" && frames !== undefined && frames.length > 1;
}

function subagentColor(status: string): string {
	if (status === "running" || status === "steered") return COLOR_GEN;
	if (status === "completed") return COLOR_DONE;
	return DIM;
}

function subagentDepth(subagent: SubagentSnapshot): number {
	const raw = Number.isFinite(subagent.depth) ? Math.trunc(subagent.depth) : 1;
	return Math.max(1, Math.min(raw, MAX_SUBAGENT_DEPTH));
}

function subagentDuration(subagent: SubagentSnapshot, now: number): string {
	if (subagent.status === "running" || subagent.status === "queued") {
		const startedAt = Number.isFinite(subagent.startedAt) ? subagent.startedAt : 0;
		return formatDuration(Math.max(0, now - startedAt));
	}
	const durationMs = Number.isFinite(subagent.durationMs) ? subagent.durationMs : 0;
	return formatDuration(Math.max(0, durationMs));
}

// ---------------------------------------------------------------------------
// SGR-aware width utilities
// ---------------------------------------------------------------------------

const MARK_PATTERN = /\p{M}/u;
/** Whitespace and control characters can never carry an emoji presentation. */
const NON_EMOJI_BASE_PATTERN = /[\s\p{Cc}]/u;

/** Explicit zero-width controls/format characters (ZWSP..RLM, BOM, VS15, VS16). */
function isZeroWidthCodePoint(cp: number): boolean {
	return cp === 0xfeff || cp === 0xfe0e || cp === 0xfe0f || (cp >= 0x200b && cp <= 0x200f);
}

/** East Asian Wide / Fullwidth ranges and emoji presentation blocks. */
function isWideCodePoint(cp: number): boolean {
	return (
		(cp >= 0x1100 && cp <= 0x115f) ||
		(cp >= 0x2329 && cp <= 0x232a) ||
		(cp >= 0x2e80 && cp <= 0xa4cf) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe30 && cp <= 0xfe4f) ||
		(cp >= 0xff00 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	);
}

/** Cell width of one codepoint, ignoring the VS16 emoji-presentation pair. */
function baseCharWidth(cp: number): number {
	if (isZeroWidthCodePoint(cp)) return 0;
	// Combining marks must be classified before the wide ranges: U+302A–U+302F,
	// U+3099 and U+309A are category M yet lie inside the 0x2E80–0xA4CF wide range.
	if (MARK_PATTERN.test(String.fromCodePoint(cp))) return 0;
	if (isWideCodePoint(cp)) return 2;
	return 1;
}

/**
 * Terminal cell width contributed by codepoint `cp` when preceded by `prevCp`.
 * U+FE0F (VS16) widens its base to a 2-cell emoji presentation: it contributes the
 * delta (1) when the base is 1 cell wide, 0 when the base is already 2 cells or
 * zero-width, so base + VS16 totals exactly 2 cells. A bare U+FE0F is 0, and so is
 * a VS16 that follows whitespace or a control character (e.g. the `│ ` card chrome
 * space or a padding space): such a predecessor is never an emoji base, which keeps
 * width computation independent of what precedes the line being measured.
 * U+FE0E/U+FE0F are Unicode category Mn, so the zero-width branch runs before the
 * combining-mark test.
 */
export function charWidth(cp: number, prevCp?: number): number {
	if (cp === 0xfe0f) {
		if (prevCp === undefined) return 0;
		if (NON_EMOJI_BASE_PATTERN.test(String.fromCodePoint(prevCp))) return 0;
		return baseCharWidth(prevCp) === 1 ? 1 : 0;
	}
	return baseCharWidth(cp);
}

function stripSgr(line: string): string {
	return line.replace(SGR_GLOBAL_PATTERN, "");
}

/** Visible cell width of `line`, ignoring SGR sequences. */
export function visibleWidth(line: string): number {
	let total = 0;
	let prevCp: number | undefined;
	for (const ch of stripSgr(line)) {
		const cp = ch.codePointAt(0);
		if (cp === undefined) continue;
		total += charWidth(cp, prevCp);
		prevCp = cp;
	}
	return total;
}

function matchSgr(line: string, index: number): string | undefined {
	SGR_PATTERN.lastIndex = index;
	const match = SGR_PATTERN.exec(line);
	return match !== null ? match[0] : undefined;
}

function tokenize(line: string): { tokens: ClipToken[]; visible: number } {
	const tokens: ClipToken[] = [];
	let visible = 0;
	let prevCp: number | undefined;
	let index = 0;
	while (index < line.length) {
		const sgr = matchSgr(line, index);
		if (sgr !== undefined) {
			tokens.push({ sgr: true, value: sgr, width: 0 });
			index += sgr.length;
			continue;
		}
		const codepoint = line.codePointAt(index);
		const value = codepoint === undefined ? "" : String.fromCodePoint(codepoint);
		if (value.length === 0) break;
		const width = codepoint === undefined ? 0 : charWidth(codepoint, prevCp);
		tokens.push({ sgr: false, value, width });
		visible += width;
		if (codepoint !== undefined) prevCp = codepoint;
		index += value.length;
	}
	return { tokens, visible };
}

/**
 * Fit a line to `width` terminal cells (ANSI-aware). Overflow is truncated to a
 * budget of `width - 1` cells (trailing spaces dropped) plus a trailing `…`; a wide
 * (2-cell) glyph is never emitted when only one cell remains, and zero-width tokens
 * (combining marks, ZWJ, VS16) ride along with their base. Terminated with `\x1b[0m`
 * when any SGR was emitted. With `pad`, the result is right-padded with uncolored
 * spaces to exactly `width` cells.
 */
function fitToWidth(line: string, width: number, pad: boolean): string {
	if (width <= 0) return "";
	const { tokens, visible } = tokenize(line);
	if (visible <= width) {
		if (!pad || visible === width) return line;
		return `${line}${" ".repeat(width - visible)}`;
	}
	const keep = width - 1;
	let kept = 0;
	let head = "";
	let sawSgr = false;
	/** Index of the next non-SGR token at or after `from`, if any. */
	const nextVisibleIndex = (from: number): number | undefined => {
		for (let i = from; i < tokens.length; i += 1) {
			if (!tokens[i].sgr) return i;
		}
		return undefined;
	};
	for (let i = 0; i < tokens.length; i += 1) {
		const token = tokens[i];
		if (token.sgr) {
			if (kept < keep) {
				head += token.value;
				sawSgr = true;
			}
			continue;
		}
		// A 1-cell base followed by a width-1 VS16 is a single 2-cell glyph; clip the
		// pair as one unit so a bare base is never left dangling before the `…`.
		const nextIndex = token.width === 1 ? nextVisibleIndex(i + 1) : undefined;
		const partner = nextIndex !== undefined && tokens[nextIndex].value === "\uFE0F" && tokens[nextIndex].width === 1
			? nextIndex
			: undefined;
		const tokenWidth = partner === undefined ? token.width : token.width + tokens[partner].width;
		// never emit a glyph that overflows the budget (a 2-cell wide char in the
		// last 1 remaining cell is dropped; the trailing … fills that cell).
		// zero-width tokens (combining marks, ZWJ, bare VS16) always pass.
		if (kept + tokenWidth > keep) break;
		head += token.value;
		if (partner !== undefined) {
			head += tokens[partner].value;
			i = partner;
		}
		kept += tokenWidth;
	}
	head = head.replace(/ +$/, "");
	const clipped = sawSgr ? `${head}…${RESET}` : `${head}…`;
	if (!pad) return clipped;
	const clippedVisible = visibleWidth(clipped);
	return clippedVisible < width ? `${clipped}${" ".repeat(width - clippedVisible)}` : clipped;
}

// ---------------------------------------------------------------------------
// Card line builders (return full-width card lines unless noted)
// ---------------------------------------------------------------------------

type FrameKind = "top" | "separator" | "bottom";

const FRAME_GLYPHS: Record<FrameKind, readonly [string, string]> = {
	top: ["╭", "╮"],
	separator: ["├", "┤"],
	bottom: ["╰", "╯"],
};

function frameLine(width: number, kind: FrameKind, color: boolean, focused: boolean): string {
	const [left, right] = FRAME_GLYPHS[kind];
	return colorize(color, focused ? COLOR_FRAME_FOCUS : COLOR_COMMENT, `${left}${"─".repeat(width - 2)}${right}`);
}

/** Full-width rule in the frame gray, separating two card sections. */
function sectionRule(width: number, color: boolean): string {
	return colorize(color, COLOR_COMMENT, "─".repeat(width));
}

function cardContentLine(content: string, width: number): string {
	const contentWidth = width - CARD_CHROME;
	return `│ ${fitToWidth(content, contentWidth, true)} │`;
}

/**
 * Card content lines: the record's own statusline lines (ANSI preserved when
 * `color` is true), or the single placeholder line when `statusline.lines` is
 * absent/empty. The renderer never synthesizes v2-style content.
 */
function cardContentLines(record: ProcessStatusRecord, color: boolean): string[] {
	const lines = record.card?.lines;
	if (!Array.isArray(lines) || lines.length === 0) {
		return [colorize(color, COLOR_COMMENT, PLACEHOLDER_LINE)];
	}
	return lines.map((line) => (color ? line : stripSgr(line)));
}

function toggleHeaderContent(
	record: ProcessStatusRecord,
	collapsed: boolean,
	contentWidth: number,
	color: boolean,
): string {
	const subagents = Array.isArray(record.subagents) ? record.subagents : [];
	let running = 0;
	for (const subagent of subagents) {
		if (subagent.status === "queued" || subagent.status === "running") running += 1;
	}
	const raw =
		running > 0
			? `Subagents · ${subagents.length} · ${running} running`
			: `Subagents · ${subagents.length}`;
	const left = colorize(color, COLOR_COMMENT, raw);
	const marker = colorize(color, COLOR_MARKER, collapsed ? "▸" : "▾");
	const gap = Math.max(1, contentWidth - visibleWidth(left) - 1);
	return `${left}${" ".repeat(gap)}${marker}`;
}

function subagentRowContent(
	subagent: SubagentSnapshot,
	now: number,
	color: boolean,
	frames: readonly string[] | undefined,
): string {
	const depth = subagentDepth(subagent);
	const indent = "  ".repeat(depth - 1);
	const type = subagent.type ?? "";
	const collapsedDescription = oneLine(subagent.description ?? "");
	const description = collapsedDescription.length > 0 ? collapsedDescription : type;
	const glyph = subagentGlyph(subagent.status, now, frames);
	const duration = subagentDuration(subagent, now);
	const tokens =
		typeof subagent.tokens === "number" && Number.isFinite(subagent.tokens)
			? formatTokens(subagent.tokens)
			: undefined;
	let out = indent;
	out += colorize(color, subagentColor(subagent.status), glyph);
	out += ` ${colorize(color, COLOR_SUBAGENT_TYPE, type)} ${colorize(color, COLOR_TITLE, description)}`;
	if (tokens !== undefined) out += colorize(color, COLOR_TOKENS, ` · ${tokens} tok`);
	out += colorize(color, COLOR_COMMENT, ` · ${duration}`);
	return out;
}

function overflowContent(hidden: number, color: boolean): string {
	return `  ${colorize(color, COLOR_COMMENT, `… +${hidden} more`)}`;
}

/**
 * Gray background for the sidebar pane's own tmux window: prefix the background,
 * re-apply it right after every inner reset, and terminate with a reset.
 */
function focusWrap(line: string): string {
	return `${BG_FOCUS}${line.replaceAll(RESET, `${RESET}${BG_FOCUS}`)}${RESET}`;
}

function cardRows(
	record: ProcessStatusRecord,
	now: number,
	color: boolean,
	width: number,
	maxSubagents: number,
	collapsed: boolean,
	focused: boolean,
	frames: readonly string[] | undefined,
): EmittedRow[] {
	const rows: EmittedRow[] = [];
	const pushRow = (text: string, hit?: EmittedRow["hit"], animating = false): void => {
		const wrapped = focused ? focusWrap(text) : text;
		const row: EmittedRow = { text: wrapped };
		if (hit !== undefined) row.hit = hit;
		if (animating) row.animating = true;
		rows.push(row);
	};
	const jumpHit: EmittedRow["hit"] = { kind: "jump", record };
	pushRow(frameLine(width, "top", color, focused), jumpHit);
	const content = cardContentLines(record, color);
	for (const line of content) pushRow(cardContentLine(line, width), jumpHit);

	const subagents = Array.isArray(record.subagents)
		? record.subagents.slice().sort(compareSubagents)
		: [];
	if (subagents.length > 0) {
		pushRow(frameLine(width, "separator", color, focused), jumpHit);
		const toggle = toggleHeaderContent(record, collapsed, width - CARD_CHROME, color);
		pushRow(cardContentLine(toggle, width), { kind: "toggle", record });
		if (!collapsed) {
			const shown = subagents.slice(0, maxSubagents);
			for (const subagent of shown) {
				pushRow(
					cardContentLine(subagentRowContent(subagent, now, color, frames), width),
					jumpHit,
					subagentAnimating(subagent.status, frames),
				);
			}
			const hidden = subagents.length - shown.length;
			if (hidden > 0) pushRow(cardContentLine(overflowContent(hidden, color), width));
		}
	}
	pushRow(frameLine(width, "bottom", color, focused), jumpHit);
	return rows;
}

export function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0s";
	const totalSeconds = Math.floor(ms / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return minutes === 0 ? `${hours}h` : `${hours}h${minutes}m`;
}

export function formatTokens(n: number): string {
	if (!Number.isFinite(n) || n <= 0) return "0";
	if (n < 1000) return String(Math.round(n));
	if (n < 1_000_000) {
		const thousands = (n / 1000).toFixed(1);
		if (thousands !== "1000.0") return `${stripTrailingZero(thousands)}k`;
	}
	const millions = (n / 1_000_000).toFixed(1);
	return `${stripTrailingZero(millions)}M`;
}

function agentRef(record: ProcessStatusRecord): SidebarAgentRef {
	const ref: SidebarAgentRef = { agentId: agentId(record) };
	const tmux = record.tmux;
	if (tmux !== undefined) {
		ref.paneId = tmux.paneId;
		ref.windowId = tmux.windowId;
		ref.serverId = tmux.serverId;
	}
	return ref;
}

function makeHit(row: number, target: NonNullable<EmittedRow["hit"]>): SidebarHit {
	const hit: SidebarHit = { row, kind: target.kind, agentId: agentId(target.record) };
	const tmux = target.record.tmux;
	if (tmux !== undefined) {
		hit.paneId = tmux.paneId;
		hit.windowId = tmux.windowId;
		hit.serverId = tmux.serverId;
	}
	return hit;
}

/**
 * Build every row of the full list (no viewport clipping) in render order.
 * `request.hostPaneId` selects the single card drawn focused (viewport render);
 * `request.focusAlternates` attaches the focus-styled text of every card row
 * (logical frames, where focus is resolved client-side).
 */
function buildRows(
	records: ProcessStatusRecord[],
	options: SidebarRenderOptions | undefined,
	request: RowBuildRequest,
): { rows: BuiltRow[]; agents: SidebarAgentRef[] } {
	const now = options?.now ?? Date.now();
	const allSessions = options?.allSessions ?? true;
	const color = options?.color ?? false;
	const maxSubagents = normalizeCount(options?.maxSubagents, DEFAULT_MAX_SUBAGENTS);
	const width = normalizeWidth(options?.width);
	const serverId = options?.serverId;
	const currentWindowId = options?.currentWindowId;
	const hostPaneId = request.hostPaneId;
	const collapsedSet = toCollapsedSet(options?.collapsed);

	let kept = records.slice();
	if (serverId !== undefined) {
		kept = kept.filter((record) => record.tmux?.serverId === serverId);
	}
	if (!allSessions) {
		kept = kept.filter(
			(record) =>
				currentWindowId !== undefined &&
				record.tmux !== undefined &&
				record.tmux.windowId === currentWindowId,
		);
	}

	const rows: BuiltRow[] = [];
	const agents: SidebarAgentRef[] = [];
	const sidebarFocused =
		hostPaneId !== undefined &&
		options?.selfPaneId !== undefined &&
		hostPaneId === options.selfPaneId;
	if (kept.length === 0) {
		const emptyHeader: BuiltRow = { text: "Pi agents · 0" };
		if (color) {
			const focusHeader = focusWrap(fitToWidth("Pi agents · 0", width, true));
			if (request.focusAlternates) emptyHeader.focusedText = focusHeader;
			else if (sidebarFocused) emptyHeader.text = focusHeader;
		}
		rows.push(emptyHeader);
		rows.push({ text: "" });
		rows.push({ text: "no active agents" });
		return { rows, agents };
	}

	// Resolved once per render: the piStatus valueMap frames that drive a
	// running subagent's glyph (undefined = no array entry -> static `●`).
	const frames = piStateAnimationFrames();
	let genCount = 0;
	let waitingCount = 0;
	for (const record of kept) {
		const renderState = effectiveRecordState(record);
		// A real turn is the only thing that counts as running; a session that
		// is only waiting on subagents gets its own count.
		if (renderState === "gen") genCount += 1;
		else if (renderState === "waiting") waitingCount += 1;
	}

	// The waiting suffix is added only when non-zero, so the header is
	// byte-identical to before whenever no session is waiting.
	const header =
		`Pi agents · ${kept.length}` +
		(genCount > 0 ? ` · ${genCount} running` : "") +
		(waitingCount > 0 ? ` · ${waitingCount} waiting` : "");
	const headerRow: BuiltRow = { text: header };
	if (color) {
		const focusHeader = focusWrap(fitToWidth(header, width, true));
		if (request.focusAlternates) headerRow.focusedText = focusHeader;
		else if (sidebarFocused) headerRow.text = focusHeader;
	}
	rows.push(headerRow);
	rows.push({ text: "" });

	// Cards are ordered by most recent update first (newest on top). Cards whose
	// card model carries a `lead` item (the session's leading-identity segment —
	// e.g. a bot) are lifted into a group of their own above the ordinary
	// sessions, keeping that same order inside each group; a full-width rule
	// separates the two groups. Without a lead card no label row and no rule are
	// drawn; without an ordinary card the rule is skipped (nothing to separate).
	const ordered = kept.slice().sort(compareCardsByUpdatedAt);
	const leadCards: ProcessStatusRecord[] = [];
	const otherCards: ProcessStatusRecord[] = [];
	for (const record of ordered) {
		if (recordHasLeadCard(record)) leadCards.push(record);
		else otherCards.push(record);
	}
	const emitCard = (record: ProcessStatusRecord): void => {
		agents.push(agentRef(record));
		const focused =
			color &&
			hostPaneId !== undefined &&
			record.tmux !== undefined &&
			record.tmux.paneId === hostPaneId;
		const collapsed = collapsedSet.has(agentId(record));
		const card = cardRows(record, now, color, width, maxSubagents, collapsed, focused, frames);
		// Same row count as `card`: only the styling differs between variants.
		const focusCard =
			request.focusAlternates && color && !focused
				? cardRows(record, now, color, width, maxSubagents, collapsed, true, frames)
				: undefined;
		for (let index = 0; index < card.length; index += 1) {
			const cardRow = card[index];
			const built: BuiltRow = { text: cardRow.text, owner: record };
			if (cardRow.hit !== undefined) built.hit = cardRow.hit;
			if (cardRow.animating === true) built.animating = true;
			if (focusCard !== undefined) built.focusedText = focusCard[index].text;
			rows.push(built);
		}
	};
	if (leadCards.length > 0) {
		rows.push({ text: colorize(color, COLOR_COMMENT, LEAD_GROUP_LABEL) });
		for (const record of leadCards) emitCard(record);
		if (otherCards.length > 0) rows.push({ text: sectionRule(width, color) });
	}
	for (const record of otherCards) emitCard(record);
	return { rows, agents };
}

export function renderSidebarLines(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): SidebarRenderResult {
	const width = normalizeWidth(options?.width);
	const { rows } = buildRows(records, options, {
		hostPaneId: options?.hostPaneId,
		focusAlternates: false,
	});

	const totalRows = rows.length;
	const viewportHeight = normalizeCount(options?.rows, 0);
	const visibleCount = viewportHeight > 0 ? Math.min(viewportHeight, totalRows) : totalRows;
	const maxScrollOffset = Math.max(0, totalRows - visibleCount);
	const requestedOffset = options?.scrollOffset;
	const scrollOffset = requestedOffset !== undefined && Number.isFinite(requestedOffset)
		? Math.min(maxScrollOffset, Math.max(0, Math.trunc(requestedOffset)))
		: 0;

	const lines: string[] = [];
	const hits: SidebarHit[] = [];
	let animating = false;
	for (let visibleRow = 0; visibleRow < visibleCount; visibleRow += 1) {
		const entry = rows[scrollOffset + visibleRow];
		if (entry === undefined) break;
		lines.push(fitToWidth(entry.text, width, false));
		if (entry.animating === true) animating = true;
		const target = entry.hit;
		if (target === undefined) continue;
		hits.push(makeHit(visibleRow, target));
	}
	hits.sort((a, b) => a.row - b.row);
	return { lines, hits, totalRows, scrollOffset, maxScrollOffset, animating };
}

/**
 * Render the full, viewport-independent logical frame used by the sidebar
 * daemon: `rows`/`scrollOffset`/`hostPaneId` are ignored (scroll and focus are
 * resolved client-side), and every hit row index is a logical index into `rows`.
 * When `color` is true every card row also carries `focused`, the exact line the
 * card renders with focus styling (`hostPaneId` matching that card).
 */
export function renderSidebarLogicalFrame(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): SidebarLogicalFrame {
	const width = normalizeWidth(options?.width);
	const color = options?.color ?? false;
	const { rows: built, agents } = buildRows(records, options, { focusAlternates: color });

	const rows: SidebarLogicalRow[] = [];
	const hits: SidebarHit[] = [];
	let animating = false;
	for (let index = 0; index < built.length; index += 1) {
		const entry = built[index];
		const row: SidebarLogicalRow = { text: fitToWidth(entry.text, width, false) };
		if (entry.owner !== undefined) {
			row.agentId = agentId(entry.owner);
		}
		if (entry.focusedText !== undefined) {
			row.focused = fitToWidth(entry.focusedText, width, false);
		}
		if (entry.animating === true) {
			row.animating = true;
			animating = true;
		}
		rows.push(row);
		const target = entry.hit;
		if (target !== undefined) hits.push(makeHit(index, target));
	}
	return { rows, hits, totalRows: rows.length, animating, agents };
}

export function renderSidebar(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): string[] {
	return renderSidebarLines(records, options).lines;
}
