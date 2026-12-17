import { basename } from "node:path";
import type { State } from "./aggregate.ts";
import type { ProcessStatusRecord, SubagentSnapshot } from "./store.ts";

export interface SidebarRenderOptions {
	now?: number;
	allSessions?: boolean;
	serverId?: string;
	currentWindowId?: string;
	color?: boolean;
	maxSubagents?: number;
}

const DEFAULT_MAX_SUBAGENTS = 8;
const TITLE_MAX = 24;
const SUBAGENT_TYPE_MAX = 12;
const SUBAGENT_DESCRIPTION_MAX = 40;

const ANSI_RESET = "\x1b[0m";
const ANSI_BOLD = "\x1b[1m";

const STATE_GLYPH: Record<State, string> = { gen: "●", idle: "○", done: "✓" };
const STATE_PRIORITY: Record<State, number> = { gen: 0, done: 1, idle: 2 };
const STATE_COLOR: Record<State, string> = { gen: "36", done: "32", idle: "2" };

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

interface SidebarGroup {
	key: string;
	name: string;
	branch: string | undefined;
	records: ProcessStatusRecord[];
}

function truncate(text: string, max: number): string {
	if (text.length <= max) return text;
	return `${text.slice(0, max - 1)}…`;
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

function safeBasename(path: string | undefined): string {
	if (!path) return "";
	try {
		return basename(path);
	} catch {
		return "";
	}
}

function groupKey(record: ProcessStatusRecord): string {
	return record.worktree?.root ?? record.cwd ?? "";
}

function groupName(record: ProcessStatusRecord): string {
	const worktreeName = record.worktree?.name;
	if (worktreeName && worktreeName.length > 0) return worktreeName;
	const base = safeBasename(record.cwd);
	return base.length > 0 ? base : "?";
}

function paneLabel(record: ProcessStatusRecord, currentWindowId: string | undefined): string {
	if (!record.tmux) return "-";
	const star = currentWindowId !== undefined && record.tmux.windowId === currentWindowId ? "*" : "";
	return `${record.tmux.windowId}/${record.tmux.paneId}${star}`;
}

function stateWord(state: State, color: boolean): string {
	if (!color) return state;
	return `\x1b[${STATE_COLOR[state]}m${state}${ANSI_RESET}`;
}

function formatSubagent(subagent: SubagentSnapshot, now: number): string {
	const glyph = SUBAGENT_GLYPH.get(subagent.status) ?? UNKNOWN_SUBAGENT_GLYPH;
	const type = truncate(subagent.type ?? "", SUBAGENT_TYPE_MAX);
	const description = truncate(oneLine(subagent.description ?? ""), SUBAGENT_DESCRIPTION_MAX);
	const active = subagent.status === "running" || subagent.status === "queued";
	const duration = active
		? formatDuration(Math.max(0, now - subagent.startedAt))
		: formatDuration(Math.max(0, subagent.durationMs));
	const tokensPart =
		typeof subagent.tokens === "number" && Number.isFinite(subagent.tokens)
			? ` ${formatTokens(subagent.tokens)}`
			: "";
	return `    ↳ ${glyph} ${type} ${description} ${duration}${tokensPart}`;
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

export function renderSidebar(
	records: ProcessStatusRecord[],
	options?: SidebarRenderOptions,
): string[] {
	const now = options?.now ?? Date.now();
	const allSessions = options?.allSessions ?? true;
	const color = options?.color ?? false;
	const maxSubagents = options?.maxSubagents ?? DEFAULT_MAX_SUBAGENTS;
	const currentWindowId = options?.currentWindowId;
	const serverId = options?.serverId;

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
	if (kept.length === 0) return ["Pi agents · 0", "no active agents"];

	let genCount = 0;
	const groups = new Map<string, SidebarGroup>();
	for (const record of kept) {
		if (record.state === "gen") genCount += 1;
		const key = groupKey(record);
		const candidateName = groupName(record);
		const branch = record.worktree?.branch;
		const existing = groups.get(key);
		if (existing) {
			existing.records.push(record);
			if (existing.name === "?" && candidateName !== "?") existing.name = candidateName;
			if (existing.branch === undefined && branch !== undefined && branch.length > 0) {
				existing.branch = branch;
			}
			continue;
		}
		groups.set(key, {
			key,
			name: candidateName,
			branch: branch !== undefined && branch.length > 0 ? branch : undefined,
			records: [record],
		});
	}

	const header =
		genCount > 0
			? `Pi agents · ${kept.length} · ${genCount} running`
			: `Pi agents · ${kept.length}`;
	const lines: string[] = [header, ""];

	const orderedGroups = [...groups.values()].sort(
		(a, b) => compareStrings(a.name, b.name) || compareStrings(a.key, b.key),
	);
	for (const group of orderedGroups) {
		const label = group.branch !== undefined ? `▌ ${group.name}  ${group.branch}` : `▌ ${group.name}`;
		lines.push(color ? `${ANSI_BOLD}${label}${ANSI_RESET}` : label);

		const sorted = group.records.slice().sort((a, b) => {
			const priority = STATE_PRIORITY[a.state] - STATE_PRIORITY[b.state];
			if (priority !== 0) return priority;
			if (a.updatedAt !== b.updatedAt) return b.updatedAt - a.updatedAt;
			return a.pid - b.pid;
		});
		for (const record of sorted) {
			const glyph = STATE_GLYPH[record.state];
			const rawTitle =
				record.title && record.title.length > 0 ? record.title : record.sessionId.slice(0, 8);
			const title = truncate(rawTitle, TITLE_MAX);
			const duration = formatDuration(Math.max(0, now - record.updatedAt));
			const pane = paneLabel(record, currentWindowId);
			lines.push(`  ${glyph} ${stateWord(record.state, color)} ${title} ${duration} ${pane}`);

			const subagents = Array.isArray(record.subagents) ? record.subagents : [];
			if (subagents.length === 0) continue;
			const limit = Math.max(0, Math.trunc(maxSubagents));
			const shown = subagents.slice(0, limit);
			for (const subagent of shown) {
				lines.push(formatSubagent(subagent, now));
			}
			const hidden = subagents.length - shown.length;
			if (hidden > 0) lines.push(`    … +${hidden} more`);
		}
	}
	return lines;
}
