import type { State } from "./aggregate.ts";
import type { ProcessStatusRecord, SubagentSnapshot } from "./store.ts";
import { parseProjectName } from "./worktree.ts";

export interface SidebarHit {
	/** 0-based line index in `lines` (post-clipping; clipping never changes row count) */
	row: number;
	paneId: string;
	windowId?: string;
	serverId?: string;
	/** agent identity: sessionId, else String(pid) */
	agentId: string;
}

export interface SidebarRenderResult {
	lines: string[];
	hits: SidebarHit[];
}

export interface SidebarRenderOptions {
	now?: number;
	allSessions?: boolean;
	serverId?: string;
	currentWindowId?: string;
	color?: boolean;
	maxSubagents?: number;
	width?: number;
}

const DEFAULT_WIDTH = 80;
const DEFAULT_MAX_SUBAGENTS = 8;
const MAX_SUBAGENT_DEPTH = 3;
const MORE_LINE_INDENT = 6;
const AGENT_HEADER_INDENT = 2;
const AGENT_DETAIL_INDENT = 4;

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const PROJECT_COLOR = "\x1b[1;38;2;122;162;247m";

function fg(red: number, green: number, blue: number): string {
	return `\x1b[38;2;${red};${green};${blue}m`;
}

const COLOR_GEN = fg(125, 207, 255);
const COLOR_DONE = fg(158, 206, 106);
const COLOR_COMMENT = fg(86, 95, 137);
const COLOR_LABEL = fg(187, 154, 247);
const COLOR_TITLE = fg(194, 202, 245);
const COLOR_TOKENS = fg(158, 206, 106);
const COLOR_PCT = fg(224, 175, 104);
const COLOR_PCT_HIGH = fg(247, 118, 142);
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

interface ClipToken {
	sgr: boolean;
	value: string;
}

interface EmittedRow {
	text: string;
	/** record whose tmux location owns this row's hit, when clickable */
	owner: ProcessStatusRecord | undefined;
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
	return Math.max(0, Math.trunc(value));
}

function normalizeCount(value: number | undefined, fallback: number): number {
	if (value === undefined || !Number.isFinite(value)) return fallback;
	return Math.max(0, Math.trunc(value));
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
	const depth = Number.isFinite(subagent.depth) ? Math.trunc(subagent.depth) : 1;
	return Math.max(1, Math.min(depth, MAX_SUBAGENT_DEPTH));
}

function subagentHeaderIndent(subagent: SubagentSnapshot): number {
	return 2 + 2 * subagentDepth(subagent);
}

function subagentDuration(subagent: SubagentSnapshot, now: number): string {
	if (subagent.status === "running" || subagent.status === "queued") {
		const startedAt = Number.isFinite(subagent.startedAt) ? subagent.startedAt : 0;
		return formatDuration(Math.max(0, now - startedAt));
	}
	const durationMs = Number.isFinite(subagent.durationMs) ? subagent.durationMs : 0;
	return formatDuration(Math.max(0, durationMs));
}

function agentHeaderLine(record: ProcessStatusRecord, color: boolean): string {
	const glyph = STATE_GLYPH[record.state];
	const label = agentLabel(record);
	const title = agentTitle(record);
	const marker = colorize(color, COLOR_COMMENT, "- ");
	const stat = colorize(color, STATE_COLOR[record.state], glyph);
	return `${" ".repeat(AGENT_HEADER_INDENT)}${marker}${stat} ${colorize(color, COLOR_LABEL, label)} ${colorize(color, COLOR_TITLE, title)}`;
}

function agentDetailLine(record: ProcessStatusRecord, now: number, color: boolean): string {
	const duration = formatDuration(Math.max(0, now - record.updatedAt));
	const usage = record.usage;
	const tokensPart =
		usage !== undefined && Number.isFinite(usage.total) ? `${formatTokens(usage.total)} token` : "";
	const context = record.context;
	let pctText = "";
	let pctHigh = false;
	if (tokensPart.length > 0 && context !== undefined && Number.isFinite(context.percent)) {
		const rounded = Math.round(context.percent);
		pctText = `(${rounded}%)`;
		pctHigh = rounded >= 80;
	}
	let out = " ".repeat(AGENT_DETAIL_INDENT);
	if (tokensPart.length === 0) {
		return `${out}${colorize(color, COLOR_COMMENT, duration)}`;
	}
	out += colorize(color, COLOR_TOKENS, tokensPart);
	if (pctText.length > 0) {
		out += ` ${colorize(color, pctHigh ? COLOR_PCT_HIGH : COLOR_PCT, pctText)}`;
	}
	out += colorize(color, COLOR_COMMENT, ` · ${duration}`);
	return out;
}

function subagentHeaderLine(subagent: SubagentSnapshot, color: boolean): string {
	const indent = " ".repeat(subagentHeaderIndent(subagent));
	const type = subagent.type ?? "";
	const collapsed = oneLine(subagent.description ?? "");
	const description = collapsed.length > 0 ? collapsed : type;
	const marker = colorize(color, COLOR_COMMENT, "- ");
	const stat = colorize(color, subagentColor(subagent.status), subagentGlyph(subagent.status));
	return `${indent}${marker}${stat} ${colorize(color, COLOR_SUBAGENT_TYPE, type)} ${colorize(color, DIM, description)}`;
}

function subagentDetailLine(subagent: SubagentSnapshot, now: number, color: boolean): string {
	const indent = " ".repeat(subagentHeaderIndent(subagent) + 2);
	const duration = subagentDuration(subagent, now);
	const tokensPart =
		typeof subagent.tokens === "number" && Number.isFinite(subagent.tokens)
			? `${formatTokens(subagent.tokens)} token`
			: "";
	if (tokensPart.length === 0) {
		return `${indent}${colorize(color, COLOR_COMMENT, duration)}`;
	}
	return `${indent}${colorize(color, COLOR_TOKENS, tokensPart)}${colorize(color, COLOR_COMMENT, ` · ${duration}`)}`;
}

function matchSgr(line: string, index: number): string | undefined {
	SGR_PATTERN.lastIndex = index;
	const match = SGR_PATTERN.exec(line);
	return match !== null ? match[0] : undefined;
}

function clipLine(line: string, width: number): string {
	if (width <= 0) return "";
	const tokens: ClipToken[] = [];
	let visible = 0;
	let index = 0;
	while (index < line.length) {
		const sgr = matchSgr(line, index);
		if (sgr !== undefined) {
			tokens.push({ sgr: true, value: sgr });
			index += sgr.length;
			continue;
		}
		const codepoint = line.codePointAt(index);
		const value = codepoint === undefined ? "" : String.fromCodePoint(codepoint);
		if (value.length === 0) break;
		tokens.push({ sgr: false, value });
		visible += 1;
		index += value.length;
	}
	if (visible <= width) return line;

	const keep = width - 1;
	let kept = 0;
	let out = "";
	let sawSgr = false;
	for (const token of tokens) {
		if (token.sgr) {
			if (kept < keep) {
				out += token.value;
				sawSgr = true;
			}
			continue;
		}
		if (kept >= keep) break;
		out += token.value;
		kept += 1;
	}
	out = out.replace(/ +$/, "");
	return sawSgr ? `${out}…${RESET}` : `${out}…`;
}

function hitFor(record: ProcessStatusRecord, row: number): SidebarHit | undefined {
	const tmux = record.tmux;
	if (tmux === undefined) return undefined;
	const agentId = record.sessionId.length > 0 ? record.sessionId : String(record.pid);
	return {
		row,
		paneId: tmux.paneId,
		windowId: tmux.windowId,
		serverId: tmux.serverId,
		agentId,
	};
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
		rows.push({ text: "Pi agents · 0", owner: undefined });
		rows.push({ text: "", owner: undefined });
		rows.push({ text: "no active agents", owner: undefined });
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
		rows.push({ text: header, owner: undefined });
		rows.push({ text: "", owner: undefined });

		const blocks = [...groups.entries()]
			.map(([project, blockRecords]) => ({
				project,
				records: blockRecords.slice().sort(compareProjectAgents),
			}))
			.sort((a, b) => compareStrings(a.project, b.project));

		let firstBlock = true;
		for (const block of blocks) {
			if (!firstBlock) rows.push({ text: "", owner: undefined });
			firstBlock = false;
			rows.push({
				text: colorize(color, PROJECT_COLOR, `▌ ${block.project}`),
				owner: block.records[0],
			});
			for (const record of block.records) {
				rows.push({ text: agentHeaderLine(record, color), owner: record });
				rows.push({ text: agentDetailLine(record, now, color), owner: record });

				const subagents = (Array.isArray(record.subagents) ? record.subagents : [])
					.slice()
					.sort(compareSubagents);
				const shown = subagents.slice(0, maxSubagents);
				for (const subagent of shown) {
					rows.push({ text: subagentHeaderLine(subagent, color), owner: record });
					rows.push({ text: subagentDetailLine(subagent, now, color), owner: record });
				}
				const hidden = subagents.length - shown.length;
				if (hidden > 0) {
					const more = `… +${hidden} more`;
					rows.push({
						text: `${" ".repeat(MORE_LINE_INDENT)}${colorize(color, COLOR_COMMENT, more)}`,
						owner: undefined,
					});
				}
			}
		}
	}

	const lines: string[] = [];
	const hits: SidebarHit[] = [];
	for (let row = 0; row < rows.length; row += 1) {
		lines.push(clipLine(rows[row].text, width));
		const owner = rows[row].owner;
		if (owner !== undefined) {
			const hit = hitFor(owner, row);
			if (hit !== undefined) hits.push(hit);
		}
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
