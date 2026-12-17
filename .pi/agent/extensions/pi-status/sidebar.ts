import type { State } from "./aggregate.ts";
import type { ProcessStatusRecord, SubagentSnapshot } from "./store.ts";
import { parseProjectName } from "./worktree.ts";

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
}

export interface SidebarRenderOptions {
	now?: number;
	allSessions?: boolean;
	serverId?: string;
	/** v2 session-scope filter target; the card layout draws no `*` marker */
	currentWindowId?: string;
	/** sidebar pane's own tmux window → gray background on that agent's card */
	hostWindowId?: string;
	color?: boolean;
	maxSubagents?: number;
	width?: number;
	/** agent ids whose subagent section is collapsed */
	collapsed?: ReadonlySet<string> | readonly string[];
}

const DEFAULT_WIDTH = 80;
const MIN_WIDTH = 12;
/** `│ ` + ` │` around the card content */
const CARD_CHROME = 4;
const DEFAULT_MAX_SUBAGENTS = 8;
const MAX_SUBAGENT_DEPTH = 3;

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const PROJECT_COLOR = "\x1b[1;38;2;122;162;247m";
const BG_FOCUS = "\x1b[48;2;54;58;79m";

function fg(red: number, green: number, blue: number): string {
	return `\x1b[38;2;${red};${green};${blue}m`;
}

const COLOR_GEN = fg(125, 207, 255);
const COLOR_DONE = fg(158, 206, 106);
const COLOR_COMMENT = fg(86, 95, 137);
/** Tokyo Night blue (non-bold): frame lines of the focused card */
const COLOR_FRAME_FOCUS = fg(122, 162, 247);
const COLOR_LABEL = fg(187, 154, 247);
const COLOR_TITLE = fg(194, 202, 245);
const COLOR_TOKENS = fg(158, 206, 106);
const COLOR_PCT = fg(224, 175, 104);
const COLOR_PCT_HIGH = fg(247, 118, 142);
const COLOR_MARKER = fg(224, 175, 104);
const COLOR_SUBAGENT_TYPE = fg(224, 175, 104);

const STATE_GLYPH: Record<State, string> = { gen: "●", idle: "○", done: "✓" };
const STATE_PRIORITY: Record<State, number> = { gen: 0, done: 1, idle: 2 };
const STATE_COLOR: Record<State, string> = { gen: COLOR_GEN, done: COLOR_DONE, idle: DIM };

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

function groupKey(record: ProcessStatusRecord): string {
	return record.worktree?.root ?? record.cwd ?? "";
}

function projectName(key: string): string {
	const name = parseProjectName(key);
	return name.length > 0 ? name : "?";
}

function projectGroupName(record: ProcessStatusRecord): string {
	return projectName(groupKey(record));
}

function agentLabel(record: ProcessStatusRecord): string {
	const branch = record.worktree?.branch;
	if (branch !== undefined && branch.length > 0) return branch;
	const name = record.worktree?.name;
	if (name !== undefined && name.length > 0) return name;
	const project = parseProjectName(record.cwd ?? "");
	if (project.length > 0) return project;
	return "-";
}

function agentTitle(record: ProcessStatusRecord): string {
	const title = record.title;
	if (title !== undefined && title.length > 0) return title;
	const short = record.sessionId.slice(0, 8);
	return short.length > 0 ? short : "-";
}

function compareProjectAgents(a: ProcessStatusRecord, b: ProcessStatusRecord): number {
	const byLabel = compareStrings(agentLabel(a), agentLabel(b));
	if (byLabel !== 0) return byLabel;
	return compareAgents(a, b);
}

function compareAgents(a: ProcessStatusRecord, b: ProcessStatusRecord): number {
	const priority = STATE_PRIORITY[a.state] - STATE_PRIORITY[b.state];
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

function subagentGlyph(status: string): string {
	return SUBAGENT_GLYPH.get(status) ?? UNKNOWN_SUBAGENT_GLYPH;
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

function cardContentLine(content: string, width: number): string {
	const contentWidth = width - CARD_CHROME;
	return `│ ${fitToWidth(content, contentWidth, true)} │`;
}

function statuslineContentLines(record: ProcessStatusRecord, color: boolean): string[] | undefined {
	const lines = record.statusline?.lines;
	if (!Array.isArray(lines) || lines.length === 0) return undefined;
	return lines.map((line) => (color ? line : stripSgr(line)));
}

function agentDetailContent(record: ProcessStatusRecord, now: number, color: boolean): string {
	const duration = formatDuration(Math.max(0, now - record.updatedAt));
	const usage = record.usage;
	const tokensPart =
		usage !== undefined && Number.isFinite(usage.total) ? `${formatTokens(usage.total)} token` : "";
	if (tokensPart.length === 0) return colorize(color, COLOR_COMMENT, duration);
	let out = colorize(color, COLOR_TOKENS, tokensPart);
	const context = record.context;
	if (context !== undefined && Number.isFinite(context.percent)) {
		const rounded = Math.round(context.percent);
		const pctColor = rounded >= 80 ? COLOR_PCT_HIGH : COLOR_PCT;
		out += ` ${colorize(color, pctColor, `(${rounded}%)`)}`;
	}
	out += colorize(color, COLOR_COMMENT, ` · ${duration}`);
	return out;
}

function fallbackContentLines(record: ProcessStatusRecord, now: number, color: boolean): string[] {
	const glyph = STATE_GLYPH[record.state];
	const label = agentLabel(record);
	const title = agentTitle(record);
	const header =
		colorize(color, COLOR_COMMENT, "- ") +
		colorize(color, STATE_COLOR[record.state], glyph) +
		" " +
		colorize(color, COLOR_LABEL, label) +
		" " +
		colorize(color, COLOR_TITLE, title);
	return [header, `  ${agentDetailContent(record, now, color)}`];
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

function subagentRowContent(subagent: SubagentSnapshot, now: number, color: boolean): string {
	const depth = subagentDepth(subagent);
	const indent = "  ".repeat(depth - 1);
	const type = subagent.type ?? "";
	const collapsedDescription = oneLine(subagent.description ?? "");
	const description = collapsedDescription.length > 0 ? collapsedDescription : type;
	const glyph = subagentGlyph(subagent.status);
	const duration = subagentDuration(subagent, now);
	const tokens =
		typeof subagent.tokens === "number" && Number.isFinite(subagent.tokens)
			? formatTokens(subagent.tokens)
			: undefined;
	let out = indent;
	out += colorize(color, COLOR_COMMENT, "- ");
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
): EmittedRow[] {
	const rows: EmittedRow[] = [];
	const pushRow = (text: string, hit?: EmittedRow["hit"]): void => {
		const wrapped = focused ? focusWrap(text) : text;
		if (hit === undefined) rows.push({ text: wrapped });
		else rows.push({ text: wrapped, hit });
	};
	const jumpHit: EmittedRow["hit"] = { kind: "jump", record };
	pushRow(frameLine(width, "top", color, focused), jumpHit);
	const content =
		statuslineContentLines(record, color) ?? fallbackContentLines(record, now, color);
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
				pushRow(cardContentLine(subagentRowContent(subagent, now, color), width), jumpHit);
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

export function renderSidebarLines(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): SidebarRenderResult {
	const now = options?.now ?? Date.now();
	const allSessions = options?.allSessions ?? true;
	const color = options?.color ?? false;
	const maxSubagents = normalizeCount(options?.maxSubagents, DEFAULT_MAX_SUBAGENTS);
	const width = normalizeWidth(options?.width);
	const serverId = options?.serverId;
	const currentWindowId = options?.currentWindowId;
	const hostWindowId = options?.hostWindowId;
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

	const rows: EmittedRow[] = [];
	if (kept.length === 0) {
		rows.push({ text: "Pi agents · 0" });
		rows.push({ text: "" });
		rows.push({ text: "no active agents" });
	} else {
		let genCount = 0;
		const groups = new Map<string, ProcessStatusRecord[]>();
		for (const record of kept) {
			if (record.state === "gen") genCount += 1;
			const key = projectGroupName(record);
			const existing = groups.get(key);
			if (existing !== undefined) {
				existing.push(record);
			} else {
				groups.set(key, [record]);
			}
		}

		const header =
			genCount > 0
				? `Pi agents · ${kept.length} · ${genCount} running`
				: `Pi agents · ${kept.length}`;
		rows.push({ text: header });
		rows.push({ text: "" });

		const blocks = [...groups.entries()]
			.map(([project, blockRecords]) => ({
				project,
				records: blockRecords.slice().sort(compareProjectAgents),
			}))
			.sort((a, b) => compareStrings(a.project, b.project));

		for (const block of blocks) {
			const first = block.records[0];
			const projectRow: EmittedRow = {
				text: colorize(color, PROJECT_COLOR, `▌ ${block.project}`),
			};
			if (first.tmux !== undefined) projectRow.hit = { kind: "jump", record: first };
			rows.push(projectRow);
			for (const record of block.records) {
				const focused =
					color &&
					hostWindowId !== undefined &&
					record.tmux !== undefined &&
					record.tmux.windowId === hostWindowId;
				const collapsed = collapsedSet.has(agentId(record));
				const card = cardRows(record, now, color, width, maxSubagents, collapsed, focused);
				for (const row of card) rows.push(row);
				rows.push({ text: "" });
			}
		}
		// A card is followed by one blank line except at the very end of the output.
		if (rows.length > 0 && rows[rows.length - 1].text === "" && rows[rows.length - 1].hit === undefined) {
			rows.pop();
		}
	}

	const lines: string[] = [];
	const hits: SidebarHit[] = [];
	for (let row = 0; row < rows.length; row += 1) {
		const entry = rows[row];
		lines.push(fitToWidth(entry.text, width, false));
		const target = entry.hit;
		if (target === undefined) continue;
		const hit: SidebarHit = {
			row,
			kind: target.kind,
			agentId: agentId(target.record),
		};
		const tmux = target.record.tmux;
		if (tmux !== undefined) {
			hit.paneId = tmux.paneId;
			hit.windowId = tmux.windowId;
			hit.serverId = tmux.serverId;
		}
		hits.push(hit);
	}
	hits.sort((a, b) => a.row - b.row);
	return { lines, hits };
}

export function renderSidebar(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): string[] {
	return renderSidebarLines(records, options).lines;
}
