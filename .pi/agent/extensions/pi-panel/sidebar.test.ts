import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	formatDuration,
	formatTokens,
	renderSidebar,
	renderSidebarLines,
	renderSidebarLogicalFrame,
	charWidth,
	visibleWidth,
} from "./sidebar.ts";
import type { SidebarHit, SidebarLogicalFrame, SidebarLogicalRow, SidebarRenderOptions } from "./sidebar.ts";
import type {
	AgentUsage,
	ContextUsage,
	ProcessStatusRecord,
	CardSnapshot,
	SubagentSnapshot,
	TmuxLocation,
	WorktreeInfo,
} from "../pi-status/store.ts";
import { WEB_CARD_VERSION, type WebCard } from "../pi-status/web-card.ts";

// The shipped pi-status render config animates `piState.gen` with braille frames;
// these tests assert the static `●` fallback, so point both pi-status config
// layers at nothing. The config-driven frames are exercised by the animation
// tests further down, which swap PI_STATUS_TEST_EXT_CONFIG for a temp file.
process.env.PI_STATUS_TEST_EXT_CONFIG = join(tmpdir(), "pi-panel-no-extension-config.json");
process.env.PI_CODING_AGENT_DIR = join(tmpdir(), "pi-panel-no-agent-dir");

const NOW = 1_700_000_000_000;
/** Frame length of pi-status's valueMap animation (100 ms per frame). */
const FRAME_MS = 100;

const TMUX: TmuxLocation = {
	serverId: "/tmp/tmux-1000/default,1",
	windowId: "@3",
	paneId: "%5",
};
const TMUX_9: TmuxLocation = { ...TMUX, windowId: "@9", paneId: "%1" };
const TMUX_P9: TmuxLocation = { ...TMUX, paneId: "%9" };
const TMUX_OTHER_SERVER: TmuxLocation = {
	serverId: "/tmp/tmux-1000/other,9",
	windowId: "@1",
	paneId: "%1",
};
const TMUX_102: TmuxLocation = { ...TMUX, windowId: "@9", paneId: "%1" };

const RESET = "\x1b[0m";
const PROJECT = "\x1b[1;38;2;122;162;247m";
const GEN = "\x1b[38;2;125;207;255m";
const DONE = "\x1b[38;2;158;206;106m";
const COMMENT = "\x1b[38;2;86;95;137m";
const ACCENT = "\x1b[38;2;122;162;247m";
const LABEL = "\x1b[38;2;187;154;247m";
const TITLE = "\x1b[38;2;194;202;245m";
const TOKENS = "\x1b[38;2;158;206;106m";
const PCT = "\x1b[38;2;224;175;104m";
const MARKER = "\x1b[38;2;224;175;104m";
const SUB_TYPE = "\x1b[38;2;224;175;104m";
const BG = "\x1b[48;2;54;58;79m";

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function stripAnsi(line: string): string {
	return line.replace(ANSI_RE, "");
}

// Independent cell-width table for the characters used in this file. Deliberately
// not derived from sidebar.ts.
const CELL_WIDTHS = new Map<string, number>([
	["…", 1], ["▌", 1], ["▾", 1], ["▸", 1], ["●", 1], ["○", 1], ["✓", 1], ["✗", 1],
	["■", 1], ["»", 1], ["·", 1], ["█", 1], ["░", 1], ["─", 1], ["│", 1], ["┌", 1],
	["╭", 1], ["╮", 1], ["╰", 1], ["╯", 1], ["├", 1], ["┤", 1],
	// wide (2 cells)
	["时", 2], ["间", 2], ["选", 2], ["择", 2], ["器", 2], ["与", 2], ["日", 2],
	["志", 2], ["表", 2], ["改", 2], ["造", 2], ["中", 2], ["文", 2], ["项", 2],
	["目", 2], ["名", 2], ["称", 2], ["很", 2], ["长", 2], ["特", 2], ["性", 2],
	["分", 2], ["支", 2], ["检", 2], ["查", 2], ["描", 2], ["述", 2],
	["Ａ", 2], ["Ｂ", 2], ["￥", 2], ["한", 2], ["글", 2], ["😀", 2], ["🚀", 2],
	["た", 2], ["く", 2], ["ん", 2], ["テ", 2], ["ス", 2], ["ト", 2],
	// listed as 2 because they only appear followed by VS16 in this file
	["❤", 2], ["☀", 2],
	// zero width
	["\uFE0F", 0], ["\uFE0E", 0], ["\u0301", 0], ["\u0308", 0], ["\u200B", 0],
	["\u200D", 0], ["\u200F", 0], ["\uFEFF", 0], ["\u3099", 0], ["\u302A", 0],
	// Nerd Font / BMP private use
	["\uF410", 1], ["\uE0B0", 1], ["\uF015", 1],
]);

function cellWidth(line: string): number {
	let total = 0;
	for (const ch of stripAnsi(line)) {
		const known = CELL_WIDTHS.get(ch);
		total += known === undefined ? 1 : known;
	}
	return total;
}

function makeRecord(overrides: Partial<ProcessStatusRecord> = {}): ProcessStatusRecord {
	return {
		version: 1,
		pid: 100,
		sessionId: "abcdef0123456789",
		state: "idle",
		updatedAt: NOW,
		...overrides,
	};
}

function makeSubagent(overrides: Partial<SubagentSnapshot> = {}): SubagentSnapshot {
	return {
		id: "sub-1",
		type: "explore",
		description: "look around",
		status: "running",
		depth: 1,
		startedAt: NOW - 12_000,
		durationMs: 0,
		...overrides,
	};
}

function makeWorktree(overrides: Partial<WorktreeInfo> = {}): WorktreeInfo {
	return {
		root: "/work/repo__worktrees/fix",
		name: "fix",
		branch: "feat/x",
		linked: true,
		...overrides,
	};
}

function makeUsage(overrides: Partial<AgentUsage> = {}): AgentUsage {
	return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, total: 0, ...overrides };
}

function makeContext(overrides: Partial<ContextUsage> = {}): ContextUsage {
	return { tokens: 0, window: 200_000, percent: 0, ...overrides };
}

function makeCard(lines: string[], width = 56): CardSnapshot {
	return { width, lines };
}

/** Structured card model whose first line carries a `lead` item (the generic lead slot). */
function leadWebCard(leadText = "pi-bot:admin"): WebCard {
	return {
		version: WEB_CARD_VERSION,
		lines: [
			{
				left: [
					{ key: "piState", source: "state", text: "●", color: "86;95;137", group: 0, priority: 115 },
					{
						key: "extLead",
						source: "ext-status",
						extKey: "ext-lead",
						lead: true,
						text: leadText,
						color: "224;175;104",
						group: 0,
						priority: 50,
					},
					{ key: "title", source: "session.name", text: "admin", color: "224;175;104", group: 0, priority: 30 },
				],
			},
		],
	};
}

/** A card snapshot: `tag` as the single terminal line, `web` as its structured model. */
function cardWithWeb(tag: string, web: WebCard, width = 56): CardSnapshot {
	return { width, lines: [tag], web };
}

function single(record: ProcessStatusRecord, options: SidebarRenderOptions = {}): string[] {
	return renderSidebarLines([record], { now: NOW, ...options }).lines;
}

type FrameKind = "top" | "sep" | "bottom";

const FRAME_GLYPHS: Record<FrameKind, readonly [string, string]> = {
	top: ["╭", "╮"],
	sep: ["├", "┤"],
	bottom: ["╰", "╯"],
};

/** Expected card frame line of total width `width` (default 80). */
function frame(kind: FrameKind, width = 80): string {
	const [left, right] = FRAME_GLYPHS[kind];
	return `${left}${"─".repeat(width - 2)}${right}`;
}

function frameKindOf(plain: string): FrameKind | undefined {
	if (plain.startsWith("╭")) return "top";
	if (plain.startsWith("├")) return "sep";
	if (plain.startsWith("╰")) return "bottom";
	return undefined;
}

/** Closing glyph expected for a card line, or undefined when not a card line. */
function cardLineEnd(plain: string): string | undefined {
	const kind = frameKindOf(plain);
	if (kind !== undefined) return FRAME_GLYPHS[kind][1];
	if (plain.startsWith("│ ")) return " │";
	return undefined;
}

/** Expected card content line: "│ " + content padded with spaces to width - 4 + " │". */
function cardContent(text: string, width = 80): string {
	const inner = width - 4;
	const pad = Math.max(0, inner - cellWidth(text));
	return `│ ${text}${" ".repeat(pad)} │`;
}

/** Expected toggle header content: label, right-aligned marker, padded to content width. */
function toggleContent(label: string, marker: string, width = 80): string {
	const gap = Math.max(1, width - 4 - cellWidth(label) - 1);
	return `${label}${" ".repeat(gap)}${marker}`;
}

/**
 * Extract the card content lines per card, with frame lines replaced by
 * "<border>" and trailing padding trimmed. Frame lines stay in place so the
 * subagent section shape is asserted too.
 */
function cardContents(lines: string[]): string[][] {
	const cards: string[][] = [];
	let current: string[] | null = null;
	for (const line of lines) {
		const plain = stripAnsi(line);
		const kind = frameKindOf(plain);
		// Cards are no longer separated by blank lines: a top frame starts a new card.
		if (kind === "top" && current !== null) {
			cards.push(current);
			current = null;
		}
		if (plain.startsWith("│ ")) {
			if (current === null) current = [];
			current.push(plain.slice(2, -2).trimEnd());
			continue;
		}
		if (kind !== undefined) {
			if (current === null) current = [];
			current.push("<border>");
			continue;
		}
		if (current !== null) {
			cards.push(current);
			current = null;
		}
	}
	if (current !== null) cards.push(current);
	return cards;
}

function hit(row: number, kind: "jump" | "toggle", agentId: string, tmux?: TmuxLocation): SidebarHit {
	if (tmux === undefined) return { row, kind, agentId };
	return { row, kind, agentId, paneId: tmux.paneId, windowId: tmux.windowId, serverId: tmux.serverId };
}

/** Agent with usage + context and two subagents (input order deliberately unsorted). */
function fullRecord(overrides: Partial<ProcessStatusRecord> = {}): ProcessStatusRecord {
	return makeRecord({
		pid: 1,
		sessionId: "gen-1",
		state: "gen",
		updatedAt: NOW - 1000,
		title: "Work",
		tmux: TMUX,
		worktree: makeWorktree(),
		usage: makeUsage({ total: 12_300 }),
		context: makeContext({ percent: 42 }),
		card: makeCard([`${GEN}  o11y work${RESET}`, `${LABEL}~/container/aigw${RESET} plain`]),
		subagents: [
			makeSubagent({
				id: "s2",
				type: "general",
				description: "done task",
				status: "completed",
				depth: 1,
				startedAt: NOW - 18_000,
				durationMs: 3_720_000,
			}),
			makeSubagent({
				id: "s1",
				type: "explore",
				description: "scan sidebar.ts",
				status: "running",
				depth: 1,
				startedAt: NOW - 20_000,
				durationMs: 0,
				tokens: 12_300,
			}),
		],
		...overrides,
	});
}

const STATUS_LINES = ["  o11y 时间选择器与日志表改造", "~/container/aigw", "42M 135k 0%  [██░░] 25%"];

function statuslineRecord(overrides: Partial<ProcessStatusRecord> = {}): ProcessStatusRecord {
	return makeRecord({
		pid: 1,
		sessionId: "sess-a-1234567",
		state: "gen",
		updatedAt: NOW - 1000,
		title: "ignored title",
		tmux: TMUX,
		cwd: "/home/sang/moore",
		card: makeCard(STATUS_LINES),
		...overrides,
	});
}

/** Give a record a single-line statusline so card content identifies it. */
function tagged(record: ProcessStatusRecord, tag: string): ProcessStatusRecord {
	return { ...record, card: makeCard([tag]) };
}

// ---------------------------------------------------------------------------
// 1. formatDuration / formatTokens
// ---------------------------------------------------------------------------

test("formatDuration formats seconds, minutes, hours, and clamps invalid input", () => {
	assert.equal(formatDuration(-500), "0s");
	assert.equal(formatDuration(0), "0s");
	assert.equal(formatDuration(999), "0s");
	assert.equal(formatDuration(12_000), "12s");
	assert.equal(formatDuration(59_000), "59s");
	assert.equal(formatDuration(60_000), "1m");
	assert.equal(formatDuration(180_000), "3m");
	assert.equal(formatDuration(3_599_000), "59m");
	assert.equal(formatDuration(3_600_000), "1h");
	assert.equal(formatDuration(3_720_000), "1h2m");
	assert.equal(formatDuration(90_000_000), "25h");
	assert.equal(formatDuration(Number.NaN), "0s");
	assert.equal(formatDuration(Number.POSITIVE_INFINITY), "0s");
});

test("formatTokens formats counts, k, and M with tier promotion", () => {
	assert.equal(formatTokens(0), "0");
	assert.equal(formatTokens(812), "812");
	assert.equal(formatTokens(999), "999");
	assert.equal(formatTokens(1000), "1k");
	assert.equal(formatTokens(1199), "1.2k");
	assert.equal(formatTokens(12_000), "12k");
	assert.equal(formatTokens(12_300), "12.3k");
	assert.equal(formatTokens(999_950), "1M");
	assert.equal(formatTokens(1_200_000), "1.2M");
	assert.equal(formatTokens(-5), "0");
	assert.equal(formatTokens(Number.NaN), "0");
	assert.equal(formatTokens(Number.POSITIVE_INFINITY), "0");
});

// ---------------------------------------------------------------------------
// 2. empty state + filters
// ---------------------------------------------------------------------------

test("empty store renders the three-line empty layout with no hits", () => {
	const result = renderSidebarLines([], { now: NOW });
	assert.deepEqual(result.lines, ["Pi agents · 0", "", "no active agents"]);
	assert.deepEqual(result.hits, []);
});

test("empty layout answers the same for every empty filter combination", () => {
	const records = [makeRecord({ pid: 1, tmux: TMUX })];
	const empty = ["Pi agents · 0", "", "no active agents"];

	const byServer = renderSidebarLines(records, { now: NOW, serverId: "other-server" });
	assert.deepEqual(byServer.lines, empty);
	assert.deepEqual(byServer.hits, []);

	const tmuxLess = [makeRecord({ pid: 1 })];
	const byServerTmuxLess = renderSidebarLines(tmuxLess, { now: NOW, serverId: TMUX.serverId });
	assert.deepEqual(byServerTmuxLess.lines, empty);
	assert.deepEqual(byServerTmuxLess.hits, []);

	const bySessions = renderSidebarLines(records, { now: NOW, allSessions: false });
	assert.deepEqual(bySessions.lines, empty);
	assert.deepEqual(bySessions.hits, []);

	const byWindow = renderSidebarLines(records, {
		now: NOW,
		allSessions: false,
		currentWindowId: "@9",
	});
	assert.deepEqual(byWindow.lines, empty);
	assert.deepEqual(byWindow.hits, []);
});

test("serverId filter keeps matching records and drops tmux-less ones", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "keep-1", tmux: TMUX, card: makeCard(["one"]) }),
		makeRecord({
			pid: 2,
			sessionId: "drop-2",
			tmux: TMUX_OTHER_SERVER,
			card: makeCard(["two"]),
		}),
		makeRecord({ pid: 3, sessionId: "keep-3", tmux: TMUX, card: makeCard(["three"]) }),
		makeRecord({ pid: 4, sessionId: "drop-4", card: makeCard(["four"]) }),
	];
	const result = renderSidebarLines(records, { now: NOW, serverId: TMUX.serverId });
	assert.equal(result.lines[0], "Pi agents · 2");
	const joined = result.lines.join("\n");
	assert.ok(joined.includes("one"));
	assert.ok(joined.includes("three"));
	assert.ok(!joined.includes("two"));
	assert.ok(!joined.includes("four"));
	assert.equal(cardContents(result.lines).length, 2);
});

test("allSessions: false keeps only records whose tmux.windowId is currentWindowId", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "here", tmux: TMUX, card: makeCard(["here"]) }),
		makeRecord({ pid: 2, sessionId: "other", tmux: TMUX_9, card: makeCard(["other"]) }),
		makeRecord({ pid: 3, sessionId: "notmux", card: makeCard(["notmux"]) }),
	];
	const filtered = renderSidebar(records, {
		now: NOW,
		allSessions: false,
		currentWindowId: "@3",
	});
	assert.equal(filtered[0], "Pi agents · 1");
	assert.ok(filtered.join("\n").includes("here"));
	assert.ok(!filtered.join("\n").includes("other"));
	assert.ok(!filtered.join("\n").includes("notmux"));

	const all = renderSidebar(records, { now: NOW });
	assert.equal(all[0], "Pi agents · 3");
});

// ---------------------------------------------------------------------------
// 3. header line
// ---------------------------------------------------------------------------

test("header counts records and gen agents; line 1 is blank; header stays uncolored", () => {
	const idleOnly = [
		makeRecord({ pid: 1, sessionId: "a", state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, sessionId: "b", state: "done", updatedAt: NOW - 1000 }),
	];
	const idleResult = renderSidebarLines(idleOnly, { now: NOW });
	assert.equal(idleResult.lines[0], "Pi agents · 2");
	assert.equal(idleResult.lines[1], "");

	const mixed = [
		makeRecord({ pid: 1, sessionId: "a", state: "gen", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, sessionId: "b", state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 3, sessionId: "c", state: "done", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 4, sessionId: "d", state: "gen", updatedAt: NOW - 1000 }),
	];
	const plain = renderSidebarLines(mixed, { now: NOW });
	assert.equal(plain.lines[0], "Pi agents · 4 · 2 running");
	assert.equal(plain.lines[1], "");

	const colored = renderSidebarLines(mixed, { now: NOW, color: true });
	assert.equal(colored.lines[0], "Pi agents · 4 · 2 running");
	assert.equal(colored.lines[1], "");
});

// ---------------------------------------------------------------------------
// 4. card from record.statusline.lines — plain golden
// ---------------------------------------------------------------------------

test("golden plain card renders statusline lines inside a bordered card", () => {
	const result = renderSidebarLines([statuslineRecord()], { now: NOW, width: 44 });
	assert.deepEqual(result.lines, [
		"Pi agents · 1 · 1 running",
		"",
		frame("top", 44),
		cardContent(STATUS_LINES[0], 44),
		cardContent(STATUS_LINES[1], 44),
		cardContent(STATUS_LINES[2], 44),
		frame("bottom", 44),
	]);
	for (const line of result.lines) {
		assert.ok(cellWidth(line) <= 44, `line too wide: ${JSON.stringify(line)}`);
	}
	for (let row = 2; row <= 6; row += 1) {
		assert.equal(cellWidth(result.lines[row]), 44, `card row ${row} must be exactly W`);
	}
	assert.ok(result.lines[3].startsWith("│ "));
	assert.ok(result.lines[3].endsWith(" │"));
	assert.ok(!result.lines.join("\n").includes("\x1b"));
});

test("golden plain hits cover every card row", () => {
	const result = renderSidebarLines([statuslineRecord()], { now: NOW, width: 44 });
	assert.deepEqual(result.hits, [
		hit(2, "jump", "sess-a-1234567", TMUX),
		hit(3, "jump", "sess-a-1234567", TMUX),
		hit(4, "jump", "sess-a-1234567", TMUX),
		hit(5, "jump", "sess-a-1234567", TMUX),
		hit(6, "jump", "sess-a-1234567", TMUX),
	]);
});

test("statusline.width is ignored and every recorded line is fitted to C", () => {
	const narrow = statuslineRecord({ card: makeCard(STATUS_LINES, 10) });
	const wide = statuslineRecord({ card: makeCard(STATUS_LINES, 999) });
	assert.deepEqual(single(narrow, { width: 44 }), single(wide, { width: 44 }));
	assert.deepEqual(single(narrow, { width: 44 }), single(statuslineRecord(), { width: 44 }));
});

test("an empty statusline.lines array renders the placeholder line", () => {
	const record = statuslineRecord({
		card: makeCard([]),
		title: "Ignored",
		usage: makeUsage({ total: 0 }),
		updatedAt: NOW,
	});
	assert.deepEqual(cardContents(single(record, { width: 44 })), [
		["<border>", "statusline pending…", "<border>"],
	]);
});

// ---------------------------------------------------------------------------
// 4b. placeholder line (v4.3)
// ---------------------------------------------------------------------------

test("a record with usage, context and title but no statusline renders only the placeholder", () => {
	const record = makeRecord({
		state: "gen",
		title: "Work",
		worktree: makeWorktree(),
		usage: makeUsage({ total: 12_300 }),
		context: makeContext({ percent: 42 }),
		updatedAt: NOW - 1000,
	});
	const lines = single(record, { width: 44 });
	assert.deepEqual(cardContents(lines), [["<border>", "statusline pending…", "<border>"]]);
	const plain = stripAnsi(lines.join("\n"));
	assert.ok(!plain.includes("token"));
	assert.ok(!plain.includes("%"));
	assert.ok(!plain.includes("feat/x"));
	assert.ok(!plain.includes("Work"));
	assert.ok(!plain.includes("1s"));
	assert.ok(!/^-\s[●○✓]/m.test(plain), "no v2 header row");
	assert.ok(!plain.includes("- ●"));
	assert.ok(!plain.includes("- ○"));
	assert.ok(!plain.includes("- ✓"));
	for (const line of lines) {
		if (stripAnsi(line).startsWith("│ ")) {
			assert.ok(!stripAnsi(line).includes(" · "), `no v2 detail separator: ${JSON.stringify(line)}`);
		}
	}
});

test("renderer output is time-invariant and state-invariant for a placeholder card", () => {
	const base = makeRecord({
		state: "gen",
		title: "Work",
		worktree: makeWorktree(),
		usage: makeUsage({ total: 12_300 }),
		context: makeContext({ percent: 42 }),
		updatedAt: NOW - 1000,
	});
	const atNow = single(base, { width: 44 });
	const later = single(base, { width: 44, now: NOW + 999_999 });
	assert.deepEqual(later, atNow);
	const expected = cardContents(atNow);
	for (const state of ["gen", "idle", "done"] as const) {
		assert.deepEqual(cardContents(single({ ...base, state }, { width: 44 })), expected, `state ${state}`);
	}
});

test("placeholder card golden is colored comment gray only when color is true", () => {
	const record = makeRecord({ pid: 1, sessionId: "placeholder-color", cwd: "/home/sang/moore", tmux: TMUX });
	const colored = single(record, { width: 44, color: true });
	assert.deepEqual(colored, [
		"Pi agents · 1",
		"",
		`${COMMENT}${frame("top", 44)}${RESET}`,
		cardContent(`${COMMENT}statusline pending…${RESET}`, 44),
		`${COMMENT}${frame("bottom", 44)}${RESET}`,
	]);
	const plain = single(record, { width: 44 });
	assert.ok(!plain.join("\n").includes("\x1b"));
});

test("placeholder is padded/clipped like a statusline line", () => {
	const record = makeRecord({ pid: 1, sessionId: "placeholder-clip" });
	const expected: Array<[number, string]> = [
		[12, "│ statusl… │"],
		[20, "│ statusline pend… │"],
		[21, "│ statusline pendi… │"],
		[44, cardContent("statusline pending…", 44)],
	];
	for (const [width, line] of expected) {
		const plain = single(record, { width });
		assert.equal(plain[3], line, `width ${width}`);
		assert.equal(cellWidth(plain[3]), width, `width ${width}`);
		for (const candidate of plain) {
			const end = cardLineEnd(stripAnsi(candidate));
			if (end !== undefined) assert.equal(cellWidth(candidate), width, `card row width ${width}`);
		}
		const colored = single(record, { width, color: true });
		assert.equal(stripAnsi(colored[3]), line, `colored width ${width}`);
		assert.equal(cellWidth(colored[3]), width, `colored width ${width}`);
	}
});

test("placeholder row carries a jump hit and the focus background", () => {
	const record = makeRecord({ pid: 1, sessionId: "placeholder-focus", cwd: "/home/sang/moore", tmux: TMUX });
	const unfocused = renderSidebarLines([record], { now: NOW, width: 44, color: true });
	const focused = renderSidebarLines([record], { now: NOW, width: 44, color: true, hostPaneId: "%5" });
	assert.deepEqual(focused.hits, unfocused.hits);
	assert.deepEqual(unfocused.hits, [
		hit(2, "jump", "placeholder-focus", TMUX),
		hit(3, "jump", "placeholder-focus", TMUX),
		hit(4, "jump", "placeholder-focus", TMUX),
	]);
	assert.equal(focused.lines[3], focusWrap(unfocused.lines[3]));
	assert.ok(focused.lines[3].includes(BG));
	assert.ok(focused.lines[3].includes(`${COMMENT}statusline pending…${RESET}${BG}`));
	assertFocusedLine(focused.lines[3]);
	assert.equal(cellWidth(focused.lines[3]), 44);
});

test("non-empty statusline.lines of blank lines render those lines, not the placeholder", () => {
	for (const lines of [[""], ["  "]]) {
		const record = makeRecord({ pid: 1, sessionId: "blank-lines", card: makeCard(lines) });
		const rendered = single(record, { width: 44 });
		assert.deepEqual(cardContents(rendered), [["<border>", "", "<border>"]], JSON.stringify(lines));
		assert.ok(!rendered.join("\n").includes("statusline pending"));
	}
});

test("no v2-style content is ever emitted for any record shape", () => {
	const shapes: ProcessStatusRecord[] = [
		makeRecord({
			pid: 1,
			sessionId: "no-statusline",
			state: "gen",
			title: "Work",
			worktree: makeWorktree(),
			usage: makeUsage({ total: 12_300 }),
			context: makeContext({ percent: 42 }),
			updatedAt: NOW - 1000,
		}),
		makeRecord({
			pid: 2,
			sessionId: "empty-statusline",
			state: "done",
			title: "Done",
			usage: makeUsage({ total: 0 }),
			context: makeContext({ percent: 99 }),
			updatedAt: NOW - 5000,
			card: makeCard([]),
		}),
		makeRecord({
			pid: 3,
			sessionId: "one-line",
			state: "idle",
			title: "Lines",
			usage: makeUsage({ total: 500 }),
			context: makeContext({ percent: 10 }),
			updatedAt: NOW - 9000,
			card: makeCard(["ok"]),
		}),
	];
	for (const record of shapes) {
		for (const color of [false, true]) {
			const result = renderSidebarLines([record], { now: NOW, width: 80, color });
			assert.equal(result.lines.length, 5, "card is exactly one content row plus header/blank");
			for (const line of result.lines) {
				const plain = stripAnsi(line);
				assert.ok(!/\btoken\b/.test(plain), `token leak: ${JSON.stringify(plain)}`);
				assert.ok(!/\(\d+%\)/.test(plain), `percent leak: ${JSON.stringify(plain)}`);
				assert.ok(!/^│ - [●○✓]/.test(plain), `v2 header leak: ${JSON.stringify(plain)}`);
			}
			if (!color) assert.ok(!result.lines.join("\n").includes("\x1b"));
		}
	}
});

// ---------------------------------------------------------------------------
// 5. colored statusline card / color:false stripping
// ---------------------------------------------------------------------------

test("golden colored statusline card preserves statusline ANSI and colors chrome", () => {
	const record = statuslineRecord({
		sessionId: "sess-a",
		state: "idle",
		card: makeCard([`${GEN}  o11y${RESET}`, `${LABEL}~/container/aigw${RESET} plain`]),
	});
	const result = renderSidebarLines([record], { now: NOW, width: 44, color: true });
	assert.deepEqual(result.lines, [
		"Pi agents · 1",
		"",
		`${COMMENT}${frame("top", 44)}${RESET}`,
		cardContent(`${GEN}  o11y${RESET}`, 44),
		cardContent(`${LABEL}~/container/aigw${RESET} plain`, 44),
		`${COMMENT}${frame("bottom", 44)}${RESET}`,
	]);
	assert.ok(result.lines[3].includes(`${GEN}  o11y${RESET}`));
	assert.ok(result.lines[4].includes(`${LABEL}~/container/aigw${RESET} plain`));
	for (const line of result.lines) {
		assert.ok(!stripAnsi(line).includes("\x1b"), `dangling escape in ${JSON.stringify(line)}`);
		assert.ok(cellWidth(line) <= 44);
	}
});

test("color:false strips statusline ANSI and matches the colored visible text", () => {
	const record = statuslineRecord({
		sessionId: "sess-a",
		card: makeCard([
			`${GEN}  o11y${RESET}`,
			`${LABEL}~/container/aigw${RESET} plain`,
			`${PCT}42M${RESET} ${DONE}135k${RESET}`,
		]),
	});
	for (const width of [12, 20, 44, 80]) {
		const plain = renderSidebarLines([record], { now: NOW, width });
		const colored = renderSidebarLines([record], { now: NOW, width, color: true });
		assert.equal(plain.lines.length, colored.lines.length);
		for (let row = 0; row < plain.lines.length; row += 1) {
			assert.ok(!plain.lines[row].includes("\x1b"), `escape leaked: ${JSON.stringify(plain.lines[row])}`);
			assert.equal(plain.lines[row], stripAnsi(colored.lines[row]), `row ${row} at width ${width}`);
			assert.equal(cellWidth(plain.lines[row]), cellWidth(colored.lines[row]));
		}
	}
});

// ---------------------------------------------------------------------------
// 6. placeholder card goldens + label precedence
// ---------------------------------------------------------------------------

test("golden plain placeholder card renders exactly one content line", () => {
	const result = renderSidebarLines([fullRecord({ subagents: undefined, card: undefined })], { now: NOW });
	assert.deepEqual(result.lines, [
		"Pi agents · 1 · 1 running",
		"",
		frame("top"),
		cardContent("statusline pending…"),
		frame("bottom"),
	]);
});

test("golden colored placeholder card uses comment gray for the placeholder", () => {
	const result = renderSidebarLines([fullRecord({ subagents: undefined, card: undefined })], { now: NOW, color: true });
	assert.deepEqual(result.lines, [
		"Pi agents · 1 · 1 running",
		"",
		`${COMMENT}${frame("top")}${RESET}`,
		cardContent(`${COMMENT}statusline pending…${RESET}`),
		`${COMMENT}${frame("bottom")}${RESET}`,
	]);
});

test("cards are ordered by updatedAt desc (newest first) and render no project header", () => {
	const root = "/w/r";
	const records = [
		makeRecord({ pid: 1, sessionId: "a", updatedAt: NOW - 1000, worktree: makeWorktree({ root, name: "wt-name", branch: "br" }) }),
		makeRecord({ pid: 2, sessionId: "b", updatedAt: NOW - 2000, worktree: makeWorktree({ root, name: "wt-name", branch: "" }) }),
		makeRecord({ pid: 3, sessionId: "c", updatedAt: NOW - 3000, cwd: "/home/x/cwd-proj", worktree: makeWorktree({ root, name: "", branch: undefined }) }),
		makeRecord({ pid: 4, sessionId: "d", updatedAt: NOW - 4000, worktree: makeWorktree({ root, name: "", branch: undefined }) }),
	];
	const result = renderSidebarLines(records, { now: NOW });
	const order = result.hits
		.map((entry) => entry.agentId)
		.filter((id, index, all) => index === 0 || all[index - 1] !== id);
	assert.deepEqual(order, ["a", "b", "c", "d"]);
	assert.ok(!result.lines.some((line) => stripAnsi(line).startsWith("▌")));
	for (const card of cardContents(result.lines)) {
		assert.deepEqual(card, ["<border>", "statusline pending…", "<border>"]);
	}
});

// ---------------------------------------------------------------------------
// 7. subagent section: divider, toggle header, rows
// ---------------------------------------------------------------------------

test("golden plain expanded subagent section", () => {
	const result = renderSidebarLines([fullRecord()], { now: NOW });
	assert.deepEqual(result.lines, [
		"Pi agents · 1 · 1 running",
		"",
		frame("top"),
		cardContent("  o11y work"),
		cardContent("~/container/aigw plain"),
		frame("sep"),
		cardContent(toggleContent("Subagents · 2 · 1 running", "▾")),
		cardContent("● explore scan sidebar.ts · 12.3k tok · 20s"),
		cardContent("✓ general done task · 1h2m"),
		frame("bottom"),
	]);
});

test("golden colored expanded subagent section", () => {
	const result = renderSidebarLines([fullRecord()], { now: NOW, color: true });
	const gap = " ".repeat(80 - 4 - "Subagents · 2 · 1 running".length - 1);
	assert.deepEqual(result.lines, [
		"Pi agents · 1 · 1 running",
		"",
		`${COMMENT}${frame("top")}${RESET}`,
		cardContent(`${GEN}  o11y work${RESET}`),
		cardContent(`${LABEL}~/container/aigw${RESET} plain`),
		`${COMMENT}${frame("sep")}${RESET}`,
		cardContent(`${COMMENT}Subagents · 2 · 1 running${RESET}${gap}${MARKER}▾${RESET}`),
		cardContent(`${GEN}●${RESET} ${SUB_TYPE}explore${RESET} ${TITLE}scan sidebar.ts${RESET}${TOKENS} · 12.3k tok${RESET}${COMMENT} · 20s${RESET}`),
		cardContent(`${DONE}✓${RESET} ${SUB_TYPE}general${RESET} ${TITLE}done task${RESET}${COMMENT} · 1h2m${RESET}`),
		`${COMMENT}${frame("bottom")}${RESET}`,
	]);
	for (const line of result.lines) {
		assert.ok(!stripAnsi(line).includes("\x1b"), `dangling escape: ${JSON.stringify(line)}`);
		assert.ok(cellWidth(line) <= 80);
	}
});

test("records without subagents emit no divider, toggle header, or subagent rows", () => {
	const result = renderSidebarLines(
		[
			makeRecord({ pid: 1, sessionId: "nosubs", tmux: TMUX, card: makeCard(["only"]) }),
			makeRecord({ pid: 2, sessionId: "emptysubs", tmux: TMUX, card: makeCard(["two"]), subagents: [] }),
		],
		{ now: NOW },
	);
	assert.ok(!result.lines.join("\n").includes("Subagents"));
	assert.deepEqual(cardContents(result.lines), [
		["<border>", "only", "<border>"],
		["<border>", "two", "<border>"],
	]);
});

test("toggle header counts all subagents and queued|running only", () => {
	const make = (statuses: string[]): string => {
		const lines = single(
			makeRecord({
				title: "agent",
				subagents: statuses.map((status, index) =>
					makeSubagent({
						id: `s${index}`,
						status,
						startedAt: NOW - 10_000 + index,
						durationMs: 1000,
					}),
				),
			}),
		);
		const toggle = lines.find((line) => stripAnsi(line).includes("Subagents"));
		assert.ok(toggle !== undefined);
		return stripAnsi(toggle).slice(2, -2).trimEnd().replace(/\s+[▾▸]$/, "");
	};
	assert.equal(make(["completed", "steered", "error"]), "Subagents · 3");
	assert.equal(make(["running", "queued", "completed", "steered"]), "Subagents · 4 · 2 running");
	assert.equal(make(["running"]), "Subagents · 1 · 1 running");
	assert.equal(make(["queued"]), "Subagents · 1 · 1 running");
});

test("toggle header right-aligns the marker at column W-3", () => {
	for (const width of [40, 80]) {
		for (const color of [false, true]) {
			const lines = single(fullRecord(), { width, color });
			const line = lines.find((candidate) => stripAnsi(candidate).includes("Subagents"));
			assert.ok(line !== undefined);
			assert.equal(cellWidth(line), width);
			assert.equal(stripAnsi(line).indexOf("▾"), width - 3, `width ${width} color ${color}`);
			if (color) {
				assert.ok(line.includes(`${MARKER}▾${RESET}`));
				assert.ok(line.includes(`${COMMENT}Subagents · 2 · 1 running${RESET}`));
			}
		}
	}
});

test("collapsed hides subagent rows and overflow, shows ▸, and keeps the toggle hit (Set and array)", () => {
	const record = fullRecord({
		subagents: [
			makeSubagent({ id: "s1", status: "completed", startedAt: NOW - 3000, durationMs: 1000, description: "one" }),
			makeSubagent({ id: "s2", status: "completed", startedAt: NOW - 2000, durationMs: 1000, description: "two" }),
			makeSubagent({ id: "s3", status: "completed", startedAt: NOW - 1000, durationMs: 1000, description: "three" }),
		],
	});
	const bySet = renderSidebarLines([record], { now: NOW, collapsed: new Set(["gen-1"]), maxSubagents: 1 });
	const byArray = renderSidebarLines([record], { now: NOW, collapsed: ["gen-1"], maxSubagents: 1 });
	assert.deepEqual(bySet, byArray);
	assert.ok(!bySet.lines.join("\n").includes("more"));
	assert.ok(!bySet.lines.join("\n").includes("explore"));
	assert.deepEqual(bySet.lines, [
		"Pi agents · 1 · 1 running",
		"",
		frame("top"),
		cardContent("  o11y work"),
		cardContent("~/container/aigw plain"),
		frame("sep"),
		cardContent(toggleContent("Subagents · 3", "▸")),
		frame("bottom"),
	]);
	const rows = bySet.hits.map((entry) => [entry.row, entry.kind]);
	assert.deepEqual(rows, [
		[2, "jump"],
		[3, "jump"],
		[4, "jump"],
		[5, "jump"],
		[6, "toggle"],
		[7, "jump"],
	]);
});

test("expanded is the default and collapsed keys other agents opt-in per agent", () => {
	const a = fullRecord({ pid: 1, sessionId: "agent-a", worktree: makeWorktree({ branch: "a" }) });
	const b = fullRecord({ pid: 2, sessionId: "agent-b", worktree: makeWorktree({ branch: "b" }) });
	const result = renderSidebarLines([a, b], { now: NOW, collapsed: new Set(["agent-a"]) });
	const cards = cardContents(result.lines);
	assert.deepEqual(cards[0], [
		"<border>",
		"  o11y work",
		"~/container/aigw plain",
		"<border>",
		toggleContent("Subagents · 2 · 1 running", "▸"),
		"<border>",
	]);
	assert.deepEqual(cards[1], [
		"<border>",
		"  o11y work",
		"~/container/aigw plain",
		"<border>",
		toggleContent("Subagents · 2 · 1 running", "▾"),
		"● explore scan sidebar.ts · 12.3k tok · 20s",
		"✓ general done task · 1h2m",
		"<border>",
	]);
});

test("subagent glyphs cover every known status and unknown falls back to ·", () => {
	const cases: Array<[string, string]> = [
		["running", "●"],
		["queued", "○"],
		["completed", "✓"],
		["steered", "»"],
		["aborted", "■"],
		["stopped", "■"],
		["error", "✗"],
		["failed", "✗"],
		["mystery", "·"],
	];
	const subagents = cases.map(([status], index) =>
		makeSubagent({
			id: `s${index}`,
			type: "t",
			description: "d",
			status,
			depth: 1,
			startedAt: NOW - 2000,
			durationMs: 2000,
		}),
	);
	const lines = single(makeRecord({ title: "agent", subagents }), { maxSubagents: 20 });
	const rows = cardContents(lines)[0];
	for (let index = 0; index < cases.length; index += 1) {
		const [status, glyph] = cases[index];
		assert.equal(rows[4 + index], `${glyph} t d · 2s`, `status ${status}`);
	}
});

// --- subagent row prefix + pi-status piState frame animation -----------------

/** Run `run` with PI_STATUS_TEST_EXT_CONFIG pointing at a temp pi-status config
 *  whose `piState` valueMap has `gen: frames` (undefined = no config layer). */
function withPiStateFrames(frames: unknown, run: () => void): void {
	const saved = process.env.PI_STATUS_TEST_EXT_CONFIG;
	const dir = mkdtempSync(join(tmpdir(), "pi-panel-frames-"));
	try {
		if (frames === undefined) {
			process.env.PI_STATUS_TEST_EXT_CONFIG = join(dir, "missing.json");
		} else {
			const path = join(dir, "pi-status.json");
			writeFileSync(
				path,
				JSON.stringify({ render: { modules: { piState: { source: "state", valueMap: { gen: frames } } } } }),
				"utf8",
			);
			process.env.PI_STATUS_TEST_EXT_CONFIG = path;
		}
		run();
	} finally {
		process.env.PI_STATUS_TEST_EXT_CONFIG = saved ?? join(tmpdir(), "pi-panel-no-extension-config.json");
		rmSync(dir, { recursive: true, force: true });
	}
}

const FRAMES = ["⠦", "⠧", "⠇", "⠏"];

function runningSubagentRecord(overrides: Partial<SubagentSnapshot> = {}): ProcessStatusRecord {
	return makeRecord({
		title: "agent",
		subagents: [
			makeSubagent({
				id: "s1",
				type: "t",
				description: "d",
				status: "running",
				startedAt: NOW,
				durationMs: 0,
				...overrides,
			}),
		],
	});
}

test("subagent rows start at the status glyph: no `- ` prefix, nesting keeps its indent", () => {
	const subagents = [
		makeSubagent({ id: "s1", type: "explore", description: "top", status: "completed", depth: 1, durationMs: 1000 }),
		makeSubagent({ id: "s2", type: "explore", description: "child", status: "completed", depth: 2, durationMs: 1000 }),
		makeSubagent({ id: "s3", type: "explore", description: "grandchild", status: "completed", depth: 3, durationMs: 1000 }),
	];
	const record = makeRecord({ title: "agent", subagents });
	const rows = cardContents(single(record, { maxSubagents: 20 }))[0];
	assert.equal(rows[4], "✓ explore top · 1s");
	assert.equal(rows[5], "  ✓ explore child · 1s");
	assert.equal(rows[6], "    ✓ explore grandchild · 1s");
	assert.ok(!rows.join("\n").includes("- "), "no dash prefix on any subagent row");
	const colored = renderSidebarLines([record], { now: NOW, maxSubagents: 20, color: true }).lines;
	// 0..1 header/blank, 2..3 top border + placeholder card line, 4 sep, 5 toggle header
	assert.equal(
		colored[6],
		cardContent(`${DONE}✓${RESET} ${SUB_TYPE}explore${RESET} ${TITLE}top${RESET}${COMMENT} · 1s${RESET}`),
	);
	assert.equal(
		colored[7],
		cardContent(`  ${DONE}✓${RESET} ${SUB_TYPE}explore${RESET} ${TITLE}child${RESET}${COMMENT} · 1s${RESET}`),
	);
	assert.ok(!colored.join("\n").includes(`${COMMENT}- ${RESET}`), "no colored dash prefix either");
});

test("a running subagent's glyph follows pi-status's piState valueMap frames at options.now", () => {
	withPiStateFrames(FRAMES, () => {
		for (let step = 0; step < FRAMES.length * 2; step += 1) {
			const now = NOW + step * FRAME_MS;
			const result = renderSidebarLines([runningSubagentRecord({ startedAt: now })], { now });
			assert.equal(cardContents(result.lines)[0][4], `${FRAMES[step % FRAMES.length]} t d · 0s`, `step ${step}`);
			assert.equal(result.animating, true, `animating at step ${step}`);
		}
	});
});

test("only running subagents animate; every other status keeps its static glyph", () => {
	const statuses: Array<[string, string]> = [
		["queued", "○"],
		["completed", "✓"],
		["steered", "»"],
		["aborted", "■"],
		["stopped", "■"],
		["error", "✗"],
		["failed", "✗"],
		["mystery", "·"],
	];
	withPiStateFrames(FRAMES, () => {
		for (const [status, glyph] of statuses) {
			for (const step of [0, 1, 2, 3]) {
				const now = NOW + step * FRAME_MS;
				const result = renderSidebarLines(
					[runningSubagentRecord({ status, durationMs: 2000, startedAt: now - 2000 })],
					{ now },
				);
				const row = cardContents(result.lines)[0][4];
				assert.equal(row, `${glyph} t d · 2s`, `${status} at step ${step}`);
				assert.equal(result.animating, false, `${status} animating at step ${step}`);
			}
		}
	});
});

test("without a piState valueMap array the running glyph falls back to ● and nothing animates", () => {
	withPiStateFrames(undefined, () => {
		const result = renderSidebarLines([runningSubagentRecord({ startedAt: NOW - 2000 })], { now: NOW });
		assert.equal(cardContents(result.lines)[0][4], "● t d · 2s");
		assert.equal(result.animating, false);
	});
	// A plain string valueMap value is a fixed glyph, not an animation: the row
	// keeps the built-in `●` and the frame clock stays off.
	withPiStateFrames("\u281b", () => {
		const result = renderSidebarLines([runningSubagentRecord({ startedAt: NOW - 2000 })], { now: NOW });
		assert.equal(cardContents(result.lines)[0][4], "● t d · 2s");
		assert.equal(result.animating, false);
	});
	// A one-frame array renders that frame but never advances, so it does not
	// request animation frames either.
	withPiStateFrames(["⠋"], () => {
		const result = renderSidebarLines([runningSubagentRecord({ startedAt: NOW - 2000 })], { now: NOW });
		assert.equal(cardContents(result.lines)[0][4], "⠋ t d · 2s");
		assert.equal(result.animating, false);
	});
});

test("animating only reports frame-clock rows that are actually visible", () => {
	withPiStateFrames(FRAMES, () => {
		const record = runningSubagentRecord();
		// Collapsed: the running row is not drawn, so there is nothing to animate.
		assert.equal(renderSidebarLines([record], { now: NOW, collapsed: new Set(["abcdef0123456789"]) }).animating, false);
		// Hidden by maxSubagents: only the overflow line is drawn.
		assert.equal(renderSidebarLines([record], { now: NOW, maxSubagents: 0 }).animating, false);
		// Clipped away by the viewport (rows 0..4: header, blank, project, top
		// border, card content line 1): the subagent row is below the window.
		assert.equal(renderSidebarLines([record], { now: NOW, rows: 5 }).animating, false);
		// Same record with a viewport that includes the row animates.
		assert.equal(renderSidebarLines([record], { now: NOW, rows: 12 }).animating, true);
	});
});

test("subagent rows indent by depth clamped to 1..3 (0 and NaN clamp to 1)", () => {
	const depths: Array<number> = [1, 2, 3, 4, 0, Number.NaN];
	const subagents = depths.map((depth, index) =>
		makeSubagent({
			id: `s${index}`,
			type: "explore",
			description: `d${index}`,
			status: "completed",
			depth,
			startedAt: NOW - 10_000 + index,
			durationMs: 1000,
		}),
	);
	const lines = single(makeRecord({ title: "agent", subagents }), { maxSubagents: 20 });
	const rows = cardContents(lines)[0];
	const expected = [
		"✓ explore d0 · 1s",
		"  ✓ explore d1 · 1s",
		"    ✓ explore d2 · 1s",
		"    ✓ explore d3 · 1s",
		"✓ explore d4 · 1s",
		"✓ explore d5 · 1s",
	];
	for (let index = 0; index < depths.length; index += 1) {
		assert.equal(rows[4 + index], expected[index], `depth ${depths[index]}`);
	}
});

test("subagent description collapses whitespace and falls back to type", () => {
	const subagents = [
		makeSubagent({ id: "a", type: "explore", description: "  scan\n\tsidebar   now  ", status: "completed", durationMs: 1000, startedAt: NOW - 5000 }),
		makeSubagent({ id: "b", type: "plan", description: "", status: "completed", durationMs: 1000, startedAt: NOW - 4000 }),
		makeSubagent({ id: "c", type: "review", description: " \n\t ", status: "completed", durationMs: 1000, startedAt: NOW - 3000 }),
	];
	const rows = cardContents(single(makeRecord({ title: "agent", subagents }), { maxSubagents: 20 }))[0];
	assert.equal(rows[4], "✓ explore scan sidebar now · 1s");
	assert.equal(rows[5], "✓ plan plan · 1s");
	assert.equal(rows[6], "✓ review review · 1s");
});

test("subagent duration uses now-startedAt for running/queued and durationMs otherwise", () => {
	const cases: Array<[string, number, number, string]> = [
		["running", NOW - 5000, 99_000, "5s"],
		["queued", NOW - 5000, 99_000, "5s"],
		["steered", NOW - 5000, 2000, "2s"],
		["completed", NOW - 5000, 3000, "3s"],
		["aborted", NOW - 5000, 4000, "4s"],
		["stopped", NOW - 5000, 6000, "6s"],
		["error", NOW - 5000, 7000, "7s"],
		["failed", NOW - 5000, 8000, "8s"],
		["running", NOW + 5000, 0, "0s"],
		["queued", NOW + 5000, 0, "0s"],
		["completed", NOW - 5000, -4000, "0s"],
	];
	for (const [status, startedAt, durationMs, expected] of cases) {
		const lines = single(
			makeRecord({ title: "agent", subagents: [makeSubagent({ id: "s", status, startedAt, durationMs, type: "t", description: "d" })] }),
		);
		const row = cardContents(lines)[0][4];
		assert.equal(row, `${subagentGlyphFor(status)} t d · ${expected}`, `status ${status}`);
	}
});

function subagentGlyphFor(status: string): string {
	const glyphs: Record<string, string> = {
		running: "●",
		queued: "○",
		completed: "✓",
		steered: "»",
		aborted: "■",
		stopped: "■",
		error: "✗",
		failed: "✗",
	};
	return glyphs[status] ?? "·";
}

test("subagent tokens segment: missing, zero, k, NaN, Infinity", () => {
	const rowFor = (tokens: number | undefined): string => {
		const subagent = makeSubagent({ id: "s", type: "t", description: "d", status: "completed", durationMs: 5000, ...(tokens === undefined ? {} : { tokens }) });
		return cardContents(single(makeRecord({ title: "agent", subagents: [subagent] })))[0][4];
	};
	assert.equal(rowFor(undefined), "✓ t d · 5s");
	assert.equal(rowFor(0), "✓ t d · 0 tok · 5s");
	assert.equal(rowFor(12_300), "✓ t d · 12.3k tok · 5s");
	assert.equal(rowFor(Number.NaN), "✓ t d · 5s");
	assert.equal(rowFor(Number.POSITIVE_INFINITY), "✓ t d · 5s");
});

test("subagents sort by startedAt asc then id asc; NaN startedAt sorts as 0", () => {
	const subagents = [
		makeSubagent({ id: "b", description: "second", status: "completed", durationMs: 1000, startedAt: NOW - 1000 }),
		makeSubagent({ id: "c", description: "first-by-id", status: "completed", durationMs: 1000, startedAt: NOW - 5000 }),
		makeSubagent({ id: "a", description: "earliest", status: "completed", durationMs: 1000, startedAt: NOW - 5000 }),
	];
	const rows = cardContents(single(makeRecord({ title: "agent", subagents })))[0];
	assert.equal(rows[4], "✓ explore earliest · 1s");
	assert.equal(rows[5], "✓ explore first-by-id · 1s");
	assert.equal(rows[6], "✓ explore second · 1s");

	const nanFirst = [
		makeSubagent({ id: "z", description: "nan", status: "completed", durationMs: 1000, startedAt: Number.NaN }),
		makeSubagent({ id: "y", description: "ancient", status: "completed", durationMs: 1000, startedAt: NOW - 900_000 }),
	];
	const nanRows = cardContents(single(makeRecord({ title: "agent", subagents: nanFirst })))[0];
	assert.equal(nanRows[4], "✓ explore nan · 1s");
	assert.equal(nanRows[5], "✓ explore ancient · 1s");
});

// ---------------------------------------------------------------------------
// 8. overflow line
// ---------------------------------------------------------------------------

function manySubagents(count: number): SubagentSnapshot[] {
	return Array.from({ length: count }, (_, index) =>
		makeSubagent({
			id: `s${index}`,
			type: "explore",
			description: `task ${index}`,
			status: "completed",
			durationMs: 1000,
			startedAt: NOW - 100_000 + index,
		}),
	);
}

test("default maxSubagents is 8 rows with an overflow line at indent 2", () => {
	const record = makeRecord({ title: "agent", tmux: TMUX, subagents: manySubagents(9) });
	const lines = single(record);
	const card = cardContents(lines)[0];
	assert.equal(card[4], "✓ explore task 0 · 1s");
	assert.equal(card[11], "✓ explore task 7 · 1s");
	assert.equal(card[12], "  … +1 more");
	assert.equal(card[13], "<border>");
	assert.ok(lines.some((line) => stripAnsi(line).startsWith("│   … +1 more")));
});

test("maxSubagents caps shown rows and reports the hidden count", () => {
	const record = makeRecord({ title: "agent", subagents: manySubagents(4) });
	assert.deepEqual(cardContents(single(record, { maxSubagents: 2 }))[0], [
		"<border>",
		"statusline pending…",
		"<border>",
		toggleContent("Subagents · 4", "▾"),
		"✓ explore task 0 · 1s",
		"✓ explore task 1 · 1s",
		"  … +2 more",
		"<border>",
	]);
	assert.deepEqual(cardContents(single(record, { maxSubagents: 0 }))[0], [
		"<border>",
		"statusline pending…",
		"<border>",
		toggleContent("Subagents · 4", "▾"),
		"  … +4 more",
		"<border>",
	]);
});

test("maxSubagents NaN and negative behave as 0; Infinity behaves as the default 8", () => {
	const nine = makeRecord({ title: "agent", subagents: manySubagents(9) });
	const nanRows = cardContents(single(nine, { maxSubagents: Number.NaN }))[0];
	assert.equal(nanRows[1], "statusline pending…");
	assert.ok(nanRows.includes("  … +9 more"));
	assert.equal(nanRows.filter((row) => row.includes(" explore task ")).length, 0, "no agent header row");
	const negativeRows = cardContents(single(nine, { maxSubagents: -3 }))[0];
	assert.deepEqual(negativeRows, nanRows);
	const infinityRows = cardContents(single(nine, { maxSubagents: Number.POSITIVE_INFINITY }))[0];
	assert.equal(infinityRows.filter((row) => row.includes(" explore task ")).length, 8);
	assert.ok(infinityRows.includes("  … +1 more"));
});

test("overflow line carries no hit", () => {
	const record = makeRecord({ title: "agent", sessionId: "agent-x", tmux: TMUX, subagents: manySubagents(3) });
	const result = renderSidebarLines([record], { now: NOW, maxSubagents: 1 });
	const overflowRow = result.lines.findIndex((line) => stripAnsi(line).includes("… +2 more"));
	assert.ok(overflowRow > 0);
	assert.ok(!result.hits.some((entry) => entry.row === overflowRow));
	// rows: 0 header, 1 "", 2 top, 3 placeholder, 4 border, 5 toggle, 6 sub, 7 overflow, 8 border
	assert.deepEqual(
		result.hits.map((entry) => [entry.row, entry.kind]),
		[
			[2, "jump"],
			[3, "jump"],
			[4, "jump"],
			[5, "toggle"],
			[6, "jump"],
			[8, "jump"],
		],
	);
});

// ---------------------------------------------------------------------------
// 9. hits
// ---------------------------------------------------------------------------

test("golden hits for an expanded card: toggle header is the only toggle row", () => {
	const result = renderSidebarLines([fullRecord()], { now: NOW });
	assert.deepEqual(result.hits, [
		hit(2, "jump", "gen-1", TMUX),
		hit(3, "jump", "gen-1", TMUX),
		hit(4, "jump", "gen-1", TMUX),
		hit(5, "jump", "gen-1", TMUX),
		hit(6, "toggle", "gen-1", TMUX),
		hit(7, "jump", "gen-1", TMUX),
		hit(8, "jump", "gen-1", TMUX),
		hit(9, "jump", "gen-1", TMUX),
	]);
});

test("tmux-less records still yield hits with agentId and no location fields", () => {
	const record = makeRecord({
		pid: 7,
		sessionId: "no-tmux",
		title: "agent",
		card: makeCard(["line"]),
		subagents: [makeSubagent({ id: "s", status: "completed", durationMs: 1000 })],
	});
	const result = renderSidebarLines([record], { now: NOW });
	// rows: 0 header, 1 "", 2 border, 3 content, 4 border, 5 toggle, 6 sub row, 7 border
	assert.deepEqual(result.hits, [
		{ row: 2, kind: "jump", agentId: "no-tmux" },
		{ row: 3, kind: "jump", agentId: "no-tmux" },
		{ row: 4, kind: "jump", agentId: "no-tmux" },
		{ row: 5, kind: "toggle", agentId: "no-tmux" },
		{ row: 6, kind: "jump", agentId: "no-tmux" },
		{ row: 7, kind: "jump", agentId: "no-tmux" },
	]);
	for (const entry of result.hits) {
		assert.equal("paneId" in entry, false);
		assert.equal("windowId" in entry, false);
		assert.equal("serverId" in entry, false);
	}
});

test("tmux-less and tmux cards emit no project header rows", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "no-tmux-first",
			state: "idle",
			updatedAt: NOW - 1000,
			worktree: makeWorktree({ root: "/srv/app", name: "app", branch: "a-first" }),
			card: makeCard(["one"]),
		}),
		makeRecord({
			pid: 2,
			sessionId: "tmux-second",
			state: "idle",
			updatedAt: NOW - 1000,
			tmux: TMUX,
			worktree: makeWorktree({ root: "/srv/app", name: "app", branch: "b-second" }),
			card: makeCard(["two"]),
		}),
	];
	const result = renderSidebarLines(records, { now: NOW });
	// rows: 0 header, 1 "", 2-4 card A, 5-7 card B (no project header, no blank line between cards)
	assert.ok(!result.lines.some((line) => stripAnsi(line).startsWith("▌")));
	assert.deepEqual(result.hits, [
		{ row: 2, kind: "jump", agentId: "no-tmux-first" },
		{ row: 3, kind: "jump", agentId: "no-tmux-first" },
		{ row: 4, kind: "jump", agentId: "no-tmux-first" },
		hit(5, "jump", "tmux-second", TMUX),
		hit(6, "jump", "tmux-second", TMUX),
		hit(7, "jump", "tmux-second", TMUX),
	]);
});

test("cards sort by updatedAt desc regardless of state or project", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "sess-idle",
			state: "idle",
			updatedAt: NOW - 1000,
			tmux: { ...TMUX, paneId: "%1" },
			worktree: makeWorktree({ root: "/w/repo__worktrees/a", name: "a", branch: "feat/x" }),
			card: makeCard(["idle"]),
		}),
		makeRecord({
			pid: 2,
			sessionId: "sess-gen",
			state: "gen",
			updatedAt: NOW - 9000,
			tmux: { ...TMUX, paneId: "%2" },
			worktree: makeWorktree({ root: "/w/repo__worktrees/b", name: "b", branch: "feat/x" }),
			card: makeCard(["gen"]),
		}),
	];
	const result = renderSidebarLines(records, { now: NOW });
	assert.ok(!result.lines.some((line) => stripAnsi(line).startsWith("▌")));
	// updatedAt desc: newer idle card first (rows 2-4), gen card rows 5-7
	assert.deepEqual(result.hits[0], hit(2, "jump", "sess-idle", { ...TMUX, paneId: "%1" }));
	assert.deepEqual(result.hits[1], hit(3, "jump", "sess-idle", { ...TMUX, paneId: "%1" }));
});

test("agentId falls back to String(pid) and collapsed uses the same key", () => {
	const record = makeRecord({
		pid: 77,
		sessionId: "",
		tmux: TMUX,
		card: makeCard(["x"]),
		subagents: [makeSubagent({ id: "s", status: "completed", durationMs: 1000 })],
	});
	const expanded = renderSidebarLines([record], { now: NOW });
	assert.ok(expanded.hits.every((entry) => entry.agentId === "77"));
	const collapsed = renderSidebarLines([record], { now: NOW, collapsed: new Set(["77"]) });
	assert.ok(!collapsed.lines.join("\n").includes("explore"));
	assert.equal(collapsed.hits.find((entry) => entry.kind === "toggle")?.agentId, "77");
	const byPidMiss = renderSidebarLines([record], { now: NOW, collapsed: new Set(["other"]) });
	assert.ok(byPidMiss.lines.join("\n").includes("explore"));
});

test("hits are sorted ascending and row indices stay within clipped lines", () => {
	const result = renderSidebarLines(clippingCards(), { now: NOW, width: 20, color: true });
	assert.ok(result.hits.length > 0);
	for (let index = 1; index < result.hits.length; index += 1) {
		assert.ok(result.hits[index - 1].row < result.hits[index].row);
	}
	for (const entry of result.hits) {
		assert.ok(entry.row >= 0 && entry.row < result.lines.length);
		const raw = result.lines[entry.row];
		const text = stripAnsi(raw).trimEnd();
		assert.ok(cellWidth(raw) <= 20);
		assert.notEqual(text, "");
		assert.ok(!text.startsWith("Pi agents"), "header row must not be clickable");
		assert.ok(!text.includes("… +"), "overflow row must not be clickable");
	}
});

test("windowId and serverId are copied verbatim from tmux", () => {
	const tmux: TmuxLocation = { serverId: "/tmp/tmux-0/sock,42", windowId: "@17", paneId: "%99" };
	const result = renderSidebarLines(
		[makeRecord({ pid: 1, sessionId: "s", tmux, card: makeCard(["x"]) })],
		{ now: NOW },
	);
	assert.equal(result.hits[0].serverId, tmux.serverId);
	assert.equal(result.hits[0].windowId, tmux.windowId);
	assert.equal(result.hits[0].paneId, tmux.paneId);
});

// ---------------------------------------------------------------------------
// 10. focused gray background
// ---------------------------------------------------------------------------

function focusWrap(text: string): string {
	return `${BG}${text.replaceAll(RESET, `${RESET}${BG}`)}${RESET}`;
}

/** Expected focused frame line: blue accent frame glyphs inside the gray background. */
function focusedFrame(kind: FrameKind, width = 80): string {
	return focusWrap(`${ACCENT}${frame(kind, width)}${RESET}`);
}

function assertFocusedLine(line: string): void {
	assert.ok(line.startsWith(BG), `missing focus background: ${JSON.stringify(line)}`);
	assert.ok(line.endsWith(RESET), `unterminated focus line: ${JSON.stringify(line)}`);
	let index = 0;
	while (true) {
		const found = line.indexOf(RESET, index);
		if (found === -1 || found === line.length - RESET.length) break;
		assert.equal(
			line.slice(found + RESET.length, found + RESET.length + BG.length),
			BG,
			`reset at ${found} not followed by background: ${JSON.stringify(line)}`,
		);
		index = found + RESET.length;
	}
}

function focusFixture(): ProcessStatusRecord {
	return makeRecord({
		pid: 1,
		sessionId: "focus-1",
		state: "gen",
		updatedAt: NOW - 1000,
		tmux: TMUX,
		cwd: "/home/sang/moore",
		card: makeCard([`${GEN}  o11y${RESET}`, `${LABEL}~/container/aigw${RESET} plain`]),
		subagents: [makeSubagent({ id: "s1", type: "explore", description: "task", status: "running", startedAt: NOW - 5000, durationMs: 0 })],
	});
}

test("golden focused card wraps every card line and re-applies bg after inner resets", () => {
	const record = focusFixture();
	const unfocused = renderSidebarLines([record], { now: NOW, width: 44, color: true });
	const focused = renderSidebarLines([record], { now: NOW, width: 44, color: true, hostPaneId: "%5" });
	assert.equal(focused.lines.length, unfocused.lines.length);
	// header, blank are never wrapped by hostPaneId focus
	for (const row of [0, 1]) {
		assert.equal(focused.lines[row], unfocused.lines[row]);
		assert.ok(!focused.lines[row].startsWith(BG));
	}
	for (let row = 2; row < focused.lines.length; row += 1) {
		const unfocusedLine = unfocused.lines[row];
		const kind = frameKindOf(stripAnsi(unfocusedLine));
		const expected = kind === undefined
			? focusWrap(unfocusedLine)
			: focusedFrame(kind, 44);
		assert.equal(focused.lines[row], expected, `row ${row}`);
		assertFocusedLine(focused.lines[row]);
		assert.equal(cellWidth(focused.lines[row]), 44);
		assert.equal(cellWidth(unfocusedLine), 44);
	}
	// inner resets in statusline content are followed by bg
	const contentRow = focused.lines.find((line) => stripAnsi(line).includes("o11y"));
	assert.ok(contentRow !== undefined);
	assert.ok(contentRow.includes(`${GEN}  o11y${RESET}${BG}`));
	const plainRow = focused.lines.find((line) => stripAnsi(line).includes("plain"));
	assert.ok(plainRow !== undefined);
	assert.ok(plainRow.includes(`${LABEL}~/container/aigw${RESET}${BG} plain`));
});

test("focused plain border and content lines match the exact wrap golden", () => {
	const record = makeRecord({
		pid: 1,
		sessionId: "focus-plain",
		tmux: TMUX,
		cwd: "/home/sang/moore",
		card: makeCard(["short"]),
	});
	const lines = single(record, { width: 44, color: true, hostPaneId: "%5" });
	assert.equal(
		lines[2],
		`${BG}${ACCENT}${frame("top", 44)}${RESET}${BG}${RESET}`,
	);
	assert.equal(lines[3], `${BG}${cardContent("short", 44)}${RESET}`);
	assert.equal(
		lines[4],
		`${BG}${ACCENT}${frame("bottom", 44)}${RESET}${BG}${RESET}`,
	);
	for (const line of lines.slice(2)) assertFocusedLine(line);
});

test("focused card with statusline ANSI applies bg around every reset", () => {
	const record = makeRecord({
		pid: 1,
		sessionId: "focus-ansi",
		tmux: TMUX,
		card: makeCard([`${GEN}red${RESET} plain`]),
	});
	const lines = single(record, { width: 44, color: true, hostPaneId: "%5" });
	const content = lines.find((line) => stripAnsi(line).includes("red"));
	assert.ok(content !== undefined);
	assert.equal(content, `${BG}${cardContent(`${GEN}red${RESET}${BG} plain`, 44)}${RESET}`);
	assertFocusedLine(content);
});

test("only the card whose tmux pane equals hostPaneId is focused", () => {
	const a = fullRecord({ pid: 1, sessionId: "agent-a", tmux: TMUX, card: makeCard(["a-line"]), subagents: undefined });
	const b = fullRecord({ pid: 2, sessionId: "agent-b", tmux: TMUX_9, card: makeCard(["b-line"]), subagents: undefined });
	const result = renderSidebarLines([a, b], { now: NOW, color: true, hostPaneId: "%5" });
	const cards = cardContents(result.lines);
	for (const card of cards) {
		assert.ok(card.includes("a-line") || card.includes("b-line"));
	}
	const aRows = result.lines.filter((line) => stripAnsi(line).includes("a-line"));
	const bRows = result.lines.filter((line) => stripAnsi(line).includes("b-line"));
	assert.equal(aRows.length, 1);
	assert.equal(bRows.length, 1);
	assert.ok(aRows[0].startsWith(BG));
	assert.ok(!bRows[0].startsWith(BG));
	assert.ok(!bRows[0].includes(BG));
	// frame accent isolation: only the focused card's frame turns blue
	const aIndex = result.lines.indexOf(aRows[0]);
	const bIndex = result.lines.indexOf(bRows[0]);
	assert.equal(result.lines[aIndex - 1], focusedFrame("top", 80));
	assert.equal(result.lines[aIndex + 1], focusedFrame("bottom", 80));
	assert.equal(result.lines[bIndex - 1], `${COMMENT}${frame("top", 80)}${RESET}`);
	assert.equal(result.lines[bIndex + 1], `${COMMENT}${frame("bottom", 80)}${RESET}`);
	assert.ok(!result.lines[bIndex - 1].includes(ACCENT));
	assert.ok(!result.lines[bIndex + 1].includes(ACCENT));
	// blank separator is not focused
	assert.ok(!result.lines[1].includes(BG));
});

test("several agents in the same window: only the hostPaneId one is focused", () => {
	const left = makeRecord({ pid: 1, sessionId: "pane-left", tmux: TMUX, cwd: "/work/proj", card: makeCard(["left-line"]) });
	const right = makeRecord({ pid: 2, sessionId: "pane-right", tmux: TMUX_P9, cwd: "/work/proj", card: makeCard(["right-line"]) });
	const leftFocused = renderSidebarLines([left, right], { now: NOW, width: 44, color: true, hostPaneId: "%5" });
	const rightFocused = renderSidebarLines([left, right], { now: NOW, width: 44, color: true, hostPaneId: "%9" });
	const focusedRows = (result: ReturnType<typeof renderSidebarLines>, needle: string): string[] =>
		result.lines.filter((line) => stripAnsi(line).includes(needle));
	assert.ok(focusedRows(leftFocused, "left-line").every((line) => line.startsWith(BG)));
	assert.ok(focusedRows(leftFocused, "right-line").every((line) => !line.includes(BG)));
	assert.ok(focusedRows(rightFocused, "right-line").every((line) => line.startsWith(BG)));
	assert.ok(focusedRows(rightFocused, "left-line").every((line) => !line.includes(BG)));
	// exactly one card per frame carries the focus background
	const focusedCards = (result: ReturnType<typeof renderSidebarLines>): number =>
		result.lines.filter((line) => line.startsWith(BG) && stripAnsi(line).startsWith("╭")).length;
	assert.equal(focusedCards(leftFocused), 1);
	assert.equal(focusedCards(rightFocused), 1);
});

test("agents sharing one tmux pane are all focused when that pane is active", () => {
	const sharedA = makeRecord({ pid: 1, sessionId: "shared-a", tmux: TMUX, cwd: "/work/proj", card: makeCard(["shared-a-line"]) });
	const sharedB = makeRecord({ pid: 2, sessionId: "shared-b", tmux: TMUX, cwd: "/work/proj", card: makeCard(["shared-b-line"]) });
	const other = makeRecord({ pid: 3, sessionId: "other-pane", tmux: TMUX_P9, cwd: "/work/proj", card: makeCard(["other-line"]) });
	const result = renderSidebarLines([sharedA, sharedB, other], { now: NOW, width: 44, color: true, hostPaneId: "%5" });
	const rows = (needle: string): string[] => result.lines.filter((line) => stripAnsi(line).includes(needle));
	assert.ok(rows("shared-a-line").every((line) => line.startsWith(BG)));
	assert.ok(rows("shared-b-line").every((line) => line.startsWith(BG)));
	assert.ok(rows("other-line").every((line) => !line.includes(BG)));
	// both cards sharing the active pane carry the focus background and frame accent
	const focusedCards = result.lines.filter((line) => line.startsWith(BG) && stripAnsi(line).startsWith("╭")).length;
	assert.equal(focusedCards, 2);
});

test("omitted hostPaneId, non-matching pane, and tmux-less records are never focused", () => {
	const tmuxRecord = focusFixture();
	const noHost = renderSidebarLines([tmuxRecord], { now: NOW, color: true });
	assert.ok(!noHost.lines.join("\n").includes(BG));
	const otherPane = renderSidebarLines([tmuxRecord], { now: NOW, color: true, hostPaneId: "%9" });
	assert.ok(!otherPane.lines.join("\n").includes(BG));
	const tmuxLess = makeRecord({
		pid: 2,
		sessionId: "no-tmux",
		card: makeCard(["x"]),
	});
	const tmuxLessResult = renderSidebarLines([tmuxLess], { now: NOW, color: true, hostPaneId: "%5" });
	assert.ok(!tmuxLessResult.lines.join("\n").includes(BG));
});

test("color:false with hostPaneId set emits zero escape bytes", () => {
	const record = focusFixture();
	for (const width of [20, 44, 80]) {
		const result = renderSidebarLines([record], { now: NOW, width, hostPaneId: "%5" });
		assert.ok(!result.lines.join("\n").includes("\x1b"));
		assert.equal(result.lines[2], frame("top", width), `width ${width} top frame`);
		assert.equal(result.lines[5], frame("sep", width), `width ${width} separator frame`);
		assert.equal(result.lines[8], frame("bottom", width), `width ${width} bottom frame`);
	}
});

test("focused card wraps divider, toggle header, subagent rows, and overflow lines", () => {
	const record = focusFixture();
	const unfocused = renderSidebarLines([record], { now: NOW, width: 44, color: true, maxSubagents: 1 });
	const focused = renderSidebarLines([record], { now: NOW, width: 44, color: true, maxSubagents: 1, hostPaneId: "%5" });
	for (let row = 2; row < focused.lines.length; row += 1) {
		const unfocusedLine = unfocused.lines[row];
		const kind = frameKindOf(stripAnsi(unfocusedLine));
		const expected = kind === undefined
			? focusWrap(unfocusedLine)
			: focusedFrame(kind, 44);
		assert.equal(focused.lines[row], expected, `row ${row}`);
		assertFocusedLine(focused.lines[row]);
		assert.equal(cellWidth(unfocusedLine), 44, `row ${row}`);
	}
	assert.ok(focused.lines.slice(2).every((line) => cellWidth(line) === 44));
});

test("focused rows still expose the same hits", () => {
	const record = focusFixture();
	const unfocused = renderSidebarLines([record], { now: NOW, width: 44, color: true });
	const focused = renderSidebarLines([record], { now: NOW, width: 44, color: true, hostPaneId: "%5" });
	assert.deepEqual(focused.hits, unfocused.hits);
});

// ---------------------------------------------------------------------------
// 11. grouping / sorting
// ---------------------------------------------------------------------------

function clippingCards(): ProcessStatusRecord[] {
	return [
		makeRecord({
			pid: 1,
			sessionId: "rich-session-0001",
			state: "gen",
			updatedAt: NOW - 5000,
			title: "Refactoring the sidebar renderer with a very long title",
			tmux: TMUX,
			worktree: makeWorktree({
				root: "/work/a-very-long-project-name__worktrees/feature-branch",
				name: "feature-branch",
				branch: "feat/very-long-branch-name",
			}),
			usage: makeUsage({ total: 123_456 }),
			context: makeContext({ percent: 88.2 }),
			card: makeCard([`${GEN}status line one${RESET}`, "line two"]),
			subagents: [
				makeSubagent({
					id: "s1",
					type: "explore",
					description: "a very long subagent description that should be clipped by the width limit",
					depth: 1,
					status: "running",
					startedAt: NOW - 8000,
					tokens: 99_000,
				}),
				makeSubagent({
					id: "s2",
					type: "general",
					description: "another long description for clipping tests",
					depth: 3,
					status: "completed",
					durationMs: 65_000,
					tokens: 1234,
				}),
			],
		}),
		makeRecord({
			pid: 2,
			sessionId: "second",
			state: "idle",
			updatedAt: NOW - 7000,
			cwd: "/home/sang/another-project",
			title: "Second agent title",
			card: makeCard([`${GEN}status line with color${RESET}`]),
		}),
	];
}

test("cards sort by updatedAt desc, stack without blank separators, and end without a trailing blank", () => {
	const records = [
		makeRecord({ pid: 3, sessionId: "zed", updatedAt: NOW - 1000, worktree: makeWorktree({ root: "/srv/zed", name: "zed", branch: undefined }), card: makeCard(["zed"]) }),
		makeRecord({ pid: 1, sessionId: "alpha", updatedAt: NOW - 2000, cwd: "/srv/alpha", card: makeCard(["alpha"]) }),
		makeRecord({ pid: 2, sessionId: "none", updatedAt: NOW - 3000, card: makeCard(["none"]) }),
	];
	const lines = renderSidebarLines(records, { now: NOW }).lines;
	assert.deepEqual(cardContents(lines), [
		["<border>", "zed", "<border>"],
		["<border>", "alpha", "<border>"],
		["<border>", "none", "<border>"],
	]);
	assert.ok(!lines.some((line) => line.startsWith("▌")));
	assert.equal(lines[lines.length - 1], frame("bottom"));
	assert.notEqual(lines[lines.length - 1], "");
	// exactly one blank line between consecutive cards
	for (let index = 1; index < lines.length; index += 1) {
		if (lines[index] === "" && lines[index - 1] === "") {
			assert.fail(`double blank line at row ${index}`);
		}
	}
	assert.deepEqual(
		lines.map((line) => (line === "" ? "<blank>" : frameKindOf(stripAnsi(line)) !== undefined ? "<border>" : "<content>")),
		[
			"<content>",
			"<blank>",
			"<border>",
			"<content>",
			"<border>",
			"<border>",
			"<content>",
			"<border>",
			"<border>",
			"<content>",
			"<border>",
		],
	);
});

test("same-project records are not grouped under a project header", () => {
	const records = [
		tagged(makeRecord({ pid: 2, sessionId: "b", title: "bee", updatedAt: NOW - 2000, worktree: makeWorktree({ root: "/x/foo__worktrees/b", name: "b", branch: "b" }) }), "tag-b"),
		tagged(makeRecord({ pid: 1, sessionId: "a", title: "ay", updatedAt: NOW - 1000, worktree: makeWorktree({ root: "/x/foo__worktrees/a", name: "a", branch: "a" }) }), "tag-a"),
		tagged(makeRecord({ pid: 3, sessionId: "c", title: "see", updatedAt: NOW - 3000, cwd: "/other/foo", worktree: undefined }), "tag-c"),
	];
	const result = renderSidebarLines(records, { now: NOW });
	assert.ok(!result.lines.some((line) => line.startsWith("▌")));
	assert.deepEqual(
		cardContents(result.lines).map((card) => card[1]),
		["tag-a", "tag-b", "tag-c"],
	);
});

const MOORE_MAIN = makeWorktree({ root: "/home/sang/moore", name: "moore", branch: "main", linked: false });
const MOORE_LINKED = makeWorktree({ root: "/home/sang/moore__worktrees/auth-flow", name: "auth-flow", branch: "feat/auth-flow", linked: true });
const MOORE_DETACHED = makeWorktree({ root: "/home/sang/moore__worktrees/cleanup", name: "cleanup", branch: undefined, linked: true });

test("main repo and linked worktrees render as flat time-ordered cards without a ▌ header", () => {
	const records = [
		tagged(makeRecord({ pid: 11, sessionId: "main-1", state: "gen", updatedAt: NOW - 3000, lastDoneAt: NOW - 3000, title: "Main work", tmux: TMUX, worktree: MOORE_MAIN }), "main"),
		tagged(makeRecord({ pid: 12, sessionId: "linked-1", state: "gen", updatedAt: NOW - 2000, lastDoneAt: NOW - 2000, title: "Linked work", tmux: TMUX_102, worktree: MOORE_LINKED }), "auth-flow"),
		tagged(makeRecord({ pid: 13, sessionId: "no-branch", state: "idle", updatedAt: NOW - 1000, title: "Detached", tmux: TMUX_P9, worktree: MOORE_DETACHED }), "cleanup"),
	];
	const result = renderSidebarLines(records, { now: NOW });
	assert.ok(!result.lines.some((line) => line.startsWith("▌")));
	assert.deepEqual(
		cardContents(result.lines).map((card) => card[1]),
		["cleanup", "auth-flow", "main"],
	);
	assert.deepEqual(result.hits[0], hit(2, "jump", "no-branch", TMUX_P9));
});

test("root / renders no project header", () => {
	const lines = single(makeRecord({ worktree: makeWorktree({ root: "/", name: "", branch: undefined }), title: "t" }));
	assert.ok(!lines.some((line) => line.startsWith("▌")));
	assert.equal(lines[2], frame("top"));
});

test("cards sort by lastDoneAt so running heartbeats do not change order", () => {
	const newerDone = tagged(makeRecord({ pid: 1, sessionId: "a", state: "done", updatedAt: NOW - 9000, lastDoneAt: NOW - 3000 }), "a");
	const running = tagged(makeRecord({ pid: 2, sessionId: "b", state: "gen", updatedAt: NOW - 1000, lastDoneAt: NOW - 4000 }), "b");
	const oldest = tagged(makeRecord({ pid: 3, sessionId: "c", state: "gen", updatedAt: NOW - 100, lastDoneAt: NOW - 8000 }), "c");
	assert.deepEqual(
		cardContents(renderSidebarLines([newerDone, running, oldest], { now: NOW }).lines).map((card) => card[1]),
		["a", "b", "c"],
	);
	// another gen heartbeat that advances updatedAt (same lastDoneAt) keeps the order
	const runningLater = { ...running, updatedAt: NOW + 5000 };
	assert.deepEqual(
		cardContents(renderSidebarLines([newerDone, runningLater, oldest], { now: NOW }).lines).map((card) => card[1]),
		["a", "b", "c"],
	);
	// when the running card finishes (done → new lastDoneAt), it rises to the top
	const finished = { ...runningLater, state: "done" as const, lastDoneAt: NOW + 6000 };
	assert.deepEqual(
		cardContents(renderSidebarLines([newerDone, finished, oldest], { now: NOW }).lines).map((card) => card[1]),
		["b", "a", "c"],
	);
});

test("legacy gen cards without lastDoneAt stay below done cards and do not churn", () => {
	const done = tagged(makeRecord({ pid: 1, sessionId: "done", state: "done", updatedAt: NOW - 5000 }), "done");
	const runA = tagged(makeRecord({ pid: 2, sessionId: "run-a", state: "gen", updatedAt: NOW - 1000 }), "run-a");
	const runB = tagged(makeRecord({ pid: 3, sessionId: "run-b", state: "gen", updatedAt: NOW - 2000 }), "run-b");
	assert.deepEqual(
		cardContents(renderSidebarLines([done, runA, runB], { now: NOW }).lines).map((card) => card[1]),
		["done", "run-a", "run-b"],
	);
	// A later heartbeat bumps runB's updatedAt past runA; order stays by pid tie-break.
	const runBLater = { ...runB, updatedAt: NOW + 5000 };
	const runALater = { ...runA, updatedAt: NOW + 9000 };
	assert.deepEqual(
		cardContents(renderSidebarLines([done, runALater, runBLater], { now: NOW }).lines).map((card) => card[1]),
		["done", "run-a", "run-b"],
	);
});

test("updatedAt desc outranks label, state, and project grouping", () => {
	const records = [
		tagged(
			makeRecord({
				pid: 2,
				sessionId: "beta",
				state: "gen",
				updatedAt: NOW - 1000,
				lastDoneAt: NOW - 1000,
				title: "gen-beta",
				worktree: makeWorktree({ root: "/home/sang/moore__worktrees/beta", name: "beta", branch: undefined }),
			}),
			"beta-line",
		),
		tagged(
			makeRecord({
				pid: 1,
				sessionId: "alpha",
				state: "idle",
				updatedAt: NOW - 9000,
				title: "idle-alpha",
				worktree: makeWorktree({ root: "/home/sang/moore__worktrees/alpha", name: "alpha", branch: undefined }),
			}),
			"alpha-line",
		),
	];
	assert.deepEqual(
		cardContents(renderSidebarLines(records, { now: NOW }).lines).map((card) => card[1]),
		["beta-line", "alpha-line"],
	);
});

test("equal updatedAt falls through to state priority then pid asc", () => {
	const w = (dir: string): WorktreeInfo => makeWorktree({ root: `/home/sang/moore__worktrees/${dir}`, name: dir, branch: "feat/x" });
	const records = [
		tagged(makeRecord({ pid: 21, sessionId: "i21", state: "idle", updatedAt: NOW - 1000, lastDoneAt: NOW - 1000, worktree: w("c") }), "i21"),
		tagged(makeRecord({ pid: 23, sessionId: "g23", state: "gen", updatedAt: NOW - 5000, lastDoneAt: NOW - 5000, worktree: w("b") }), "g23"),
		tagged(makeRecord({ pid: 24, sessionId: "g24", state: "gen", updatedAt: NOW - 1000, lastDoneAt: NOW - 1000, worktree: w("d") }), "g24"),
		tagged(makeRecord({ pid: 22, sessionId: "g22", state: "gen", updatedAt: NOW - 5000, lastDoneAt: NOW - 5000, worktree: w("a") }), "g22"),
	];
	assert.deepEqual(
		cardContents(renderSidebarLines(records, { now: NOW }).lines).map((card) => card[1]),
		["g24", "i21", "g22", "g23"],
	);
});

test("updatedAt desc primary, then state priority, then pid asc", () => {
	const records = [
		tagged(makeRecord({ pid: 30, sessionId: "idle30", state: "idle", updatedAt: NOW - 1000, lastDoneAt: NOW - 1000 }), "idle30"),
		tagged(makeRecord({ pid: 20, sessionId: "done20", state: "done", updatedAt: NOW - 1000, lastDoneAt: NOW - 1000 }), "done20"),
		tagged(makeRecord({ pid: 12, sessionId: "gen12", state: "gen", updatedAt: NOW - 5000, lastDoneAt: NOW - 5000 }), "gen12"),
		tagged(makeRecord({ pid: 11, sessionId: "gen11", state: "gen", updatedAt: NOW - 5000, lastDoneAt: NOW - 5000 }), "gen11"),
		tagged(makeRecord({ pid: 13, sessionId: "gen13", state: "gen", updatedAt: NOW - 5000, lastDoneAt: NOW - 5000 }), "gen13"),
		tagged(makeRecord({ pid: 14, sessionId: "gen14", state: "gen", updatedAt: NOW - 1000, lastDoneAt: NOW - 1000 }), "gen14"),
	];
	assert.deepEqual(
		cardContents(renderSidebarLines(records, { now: NOW }).lines).map((card) => card[1]),
		["gen14", "done20", "idle30", "gen11", "gen12", "gen13"],
	);
});

test("records without worktree or cwd render no project header", () => {
	const records = [
		tagged(makeRecord({ pid: 1, sessionId: "none", title: "none" }), "none"),
		tagged(makeRecord({ pid: 2, sessionId: "empty", cwd: "", title: "empty" }), "empty"),
		tagged(makeRecord({ pid: 3, sessionId: "other", cwd: "/srv/other-app", title: "other" }), "other"),
	];
	const lines = renderSidebarLines(records, { now: NOW }).lines;
	assert.ok(!lines.some((line) => line.startsWith("▌")));
	assert.deepEqual(
		cardContents(lines).map((card) => card[1]),
		["none", "empty", "other"],
	);
});

// ---------------------------------------------------------------------------
// 12. width clipping and color safety
// ---------------------------------------------------------------------------

test("every line fits the requested width for 12, 20, 40, and 80 columns in both color modes", () => {
	const records = clippingCards();
	const baseCount = renderSidebarLines(records, { now: NOW }).lines.length;
	for (const width of [12, 20, 40, 80]) {
		for (const color of [false, true]) {
			const result = renderSidebarLines(records, { now: NOW, width, color });
			assert.equal(result.lines.length, baseCount, `line count stable at width ${width}`);
			for (const line of result.lines) {
				const plain = stripAnsi(line);
				assert.ok(cellWidth(line) <= width, `width ${width} color ${color}: ${JSON.stringify(line)} is ${cellWidth(line)} wide`);
				assert.ok(!plain.includes("\x1b"), `no dangling escape: ${JSON.stringify(line)}`);
				if (!color) assert.ok(!line.includes("\x1b"), `no escapes when color false: ${JSON.stringify(line)}`);
				const end = cardLineEnd(plain);
				if (end !== undefined) {
					assert.equal(cellWidth(line), width, `card line must be exactly W: ${JSON.stringify(line)}`);
					assert.ok(plain.endsWith(end), `card line must end with its closing glyph: ${JSON.stringify(line)}`);
				} else if (plain.startsWith("▌")) {
					assert.ok(cellWidth(line) <= width);
				}
			}
		}
	}
});

test("golden plain clipping at width 20 (header, project, card content, toggle, subagents)", () => {
	const record = fullRecord();
	assert.deepEqual(renderSidebarLines([record], { now: NOW, width: 20 }).lines, [
		"Pi agents · 1 · 1 r…",
		"",
		"╭──────────────────╮",
		"│   o11y work      │",
		"│ ~/container/aig… │",
		"├──────────────────┤",
		"│ Subagents · 2 ·… │",
		"│ ● explore scan…  │",
		"│ ✓ general done…  │",
		"╰──────────────────╯",
	]);
});

test("colored clipping keeps valid SGR and terminates clipped lines with …\\x1b[0m", () => {
	const record = fullRecord();
	const lines = renderSidebarLines([record], { now: NOW, width: 20, color: true }).lines;
	for (const line of lines) {
		assert.ok(cellWidth(line) <= 20, `${JSON.stringify(line)} too wide`);
		assert.ok(!stripAnsi(line).includes("\x1b"), `dangling escape: ${JSON.stringify(line)}`);
		if (line.includes("\x1b")) {
			// padding and the right border follow the final reset; no visible text may leak past it
			const tail = line.slice(line.lastIndexOf(RESET) + RESET.length);
			assert.match(tail, /^[ \u2502]*$/, `unterminated color: ${JSON.stringify(line)}`);
		}
		if (line.includes("\x1b") && stripAnsi(line).includes("…")) {
			assert.ok(line.includes(`…${RESET}`), `clipped color unterminated: ${JSON.stringify(line)}`);
		}
	}
	assert.equal(lines[3], cardContent(`${GEN}  o11y work${RESET}`, 20));
	assert.equal(lines[4], `│ ${LABEL}~/container/aig…${RESET} │`);
	assert.equal(lines[6], `│ ${COMMENT}Subagents · 2 ·…${RESET} │`);
	assert.equal(
		lines[7],
		`│ ${GEN}●${RESET} ${SUB_TYPE}explore${RESET} ${TITLE}scan…${RESET}  │`,
	);
	assert.equal(cellWidth(lines[7]), 20);
});

test("no project header is emitted for long project names", () => {
	const record = makeRecord({
		worktree: makeWorktree({ root: "/work/aaaaaaaaaaaaaaaaaaaaaaaaa", name: "a".repeat(25), branch: "b" }),
		title: "t",
		card: makeCard(["x"]),
	});
	for (const color of [false, true]) {
		const lines = single(record, { width: 12, color });
		assert.ok(!lines.some((line) => stripAnsi(line).startsWith("▌")));
		for (const line of lines) assert.ok(cellWidth(line) <= 12);
	}
});

test("ANSI-aware clipping of a statusline line at width 12 (color and plain)", () => {
	const record = makeRecord({
		pid: 1,
		sessionId: "clip-ansi",
		card: makeCard([`${GEN}abcdefghijkl${RESET}`]),
	});
	const colored = single(record, { width: 12, color: true });
	assert.equal(colored[3], `│ ${GEN}abcdefg…${RESET} │`);
	assert.equal(cellWidth(colored[3]), 12);
	const plain = single(record, { width: 12 });
	assert.equal(plain[3], "│ abcdefg… │");
	assert.equal(cellWidth(plain[3]), 12);
});

test("padding is added after the color reset and after a clipped ellipsis", () => {
	const coloredRecord = makeRecord({
		pid: 1,
		sessionId: "pad-color",
		card: makeCard([`${GEN}ab${RESET}`]),
	});
	const colored = single(coloredRecord, { width: 12, color: true });
	assert.equal(colored[3], `│ ${GEN}ab${RESET}       │`);
	assert.equal(cellWidth(colored[3]), 12);

	const trailingSpaces = makeRecord({
		pid: 2,
		sessionId: "pad-clip",
		card: makeCard(["abc    defg"]),
	});
	const clipped = single(trailingSpaces, { width: 12 });
	assert.equal(clipped[3], "│ abc…     │");
	assert.equal(cellWidth(clipped[3]), 12);
});

test("toggle header at tiny content width clips the label and drops the marker", () => {
	const record = makeRecord({
		pid: 1,
		sessionId: "tiny",
		title: "T",
		subagents: [makeSubagent({ id: "a" }), makeSubagent({ id: "b" })],
	});
	const plain = single(record, { width: 12 });
	const toggle = plain.find((line) => stripAnsi(line).includes("Subagen"));
	assert.equal(toggle, "│ Subagen… │");
	assert.equal(cellWidth(toggle ?? ""), 12);
	const colored = single(record, { width: 12, color: true });
	const coloredToggle = colored.find((line) => stripAnsi(line).includes("Subagen"));
	assert.equal(coloredToggle, `│ ${COMMENT}Subagen…${RESET} │`);
	assert.ok(!(coloredToggle ?? "").includes("▾"));
	assert.ok(!(coloredToggle ?? "").includes("▸"));
});

test("width below the floor clamps to 12; non-finite width falls back to 80", () => {
	const records = clippingCards();
	const at12 = renderSidebarLines(records, { now: NOW, width: 12 }).lines;
	for (const width of [1, 0, -5, 11.9]) {
		const lines = renderSidebarLines(records, { now: NOW, width }).lines;
		assert.deepEqual(lines, at12, `width ${width} must clamp to 12`);
		for (const line of lines) assert.ok(cellWidth(line) <= 12);
	}
	const at80 = renderSidebarLines(records, { now: NOW, width: 80 }).lines;
	for (const width of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
		assert.deepEqual(renderSidebarLines(records, { now: NOW, width }).lines, at80, `width ${width} must fall back to 80`);
	}
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, at80);
	assert.deepEqual(renderSidebarLines(records, { now: NOW, width: 20.9 }).lines, renderSidebarLines(records, { now: NOW, width: 20 }).lines);
});

test("empty store at narrow width still clips every line to W", () => {
	const lines = renderSidebarLines([], { now: NOW, width: 12 }).lines;
	assert.deepEqual(lines, ["Pi agents ·…", "", "no active a…"]);
	for (const line of lines) assert.ok(cellWidth(line) <= 12);
});

// ---------------------------------------------------------------------------
// 13. currentWindowId compatibility and no "*" marker
// ---------------------------------------------------------------------------

test("currentWindowId is accepted but never draws a * suffix", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "here", tmux: TMUX, card: makeCard(["here"]) }),
		makeRecord({ pid: 2, sessionId: "other", tmux: TMUX_9, card: makeCard(["other"]) }),
	];
	const withOption = renderSidebarLines(records, { now: NOW, currentWindowId: "@3" });
	const without = renderSidebarLines(records, { now: NOW });
	assert.deepEqual(withOption.lines, without.lines);
	assert.deepEqual(withOption.hits, without.hits);
	assert.ok(!withOption.lines.join("\n").includes("*"));
	assert.ok(!renderSidebarLines(records, { now: NOW, color: true, currentWindowId: "@3" }).lines.join("\n").includes("*"));
});

// ---------------------------------------------------------------------------
// 14. wrapper, defaults, determinism, non-mutation
// ---------------------------------------------------------------------------

test("renderSidebar is a thin wrapper over renderSidebarLines(...).lines", () => {
	const records = clippingCards();
	const optionSets: SidebarRenderOptions[] = [
		{ now: NOW, currentWindowId: "@3" },
		{ now: NOW, color: true, width: 40 },
		{ now: NOW, width: 20, color: true, hostPaneId: "%5", maxSubagents: 1 },
		{ now: NOW, collapsed: new Set(["rich-session-0001"]) },
	];
	for (const options of optionSets) {
		assert.deepEqual(renderSidebar(records, options), renderSidebarLines(records, options).lines);
	}
});

test("options omitted entirely equals explicit defaults", () => {
	const records = clippingCards();
	const implicit = renderSidebarLines(records, { now: NOW });
	const explicit = renderSidebarLines(records, {
		now: NOW,
		allSessions: true,
		color: false,
		maxSubagents: 8,
		width: 80,
		collapsed: new Set(),
		hostPaneId: undefined,
	});
	assert.deepEqual(implicit.lines, explicit.lines);
	assert.deepEqual(implicit.hits, explicit.hits);
});

test("options.now defaults to Date.now() without throwing", () => {
	const result = renderSidebarLines([makeRecord({ pid: 1, updatedAt: Date.now(), card: makeCard(["x"]) })]);
	assert.equal(result.lines[0], "Pi agents · 1");
	assert.ok(!result.lines.some((line) => line.startsWith("▌")));
	assert.equal(stripAnsi(result.lines[3]).slice(2, -2).trimEnd(), "x");
});

test("renderer is deterministic and never mutates records, statusline lines, subagents, or collapsed", () => {
	const subagents = [
		makeSubagent({ id: "s2", description: "second", status: "completed", durationMs: 1000, startedAt: NOW - 1000 }),
		makeSubagent({ id: "s1", description: "first", status: "completed", durationMs: 2000, startedAt: NOW - 2000 }),
	];
	const statuslineLines = ["line one", "line two"];
	const records = [
		makeRecord({ pid: 9, sessionId: "b", state: "idle", updatedAt: NOW - 1000, card: makeCard(statuslineLines) }),
		makeRecord({ pid: 4, sessionId: "a", state: "gen", updatedAt: NOW - 2000, subagents, card: makeCard(["agent card"]) }),
	];
	const snapshot = JSON.stringify(records);
	const collapsed = new Set(["a"]);
	const collapsedSnapshot = [...collapsed];
	const first = renderSidebarLines(records, { now: NOW, collapsed });
	const second = renderSidebarLines(records, { now: NOW, collapsed });
	assert.deepEqual(first, second);
	assert.equal(JSON.stringify(records), snapshot);
	assert.equal(records[0].card?.lines, statuslineLines);
	assert.deepEqual(statuslineLines, ["line one", "line two"]);
	assert.deepEqual(records[1].subagents?.map((subagent) => subagent.id), ["s2", "s1"]);
	assert.deepEqual([...collapsed], collapsedSnapshot);

	const collapsedArray = ["a"];
	renderSidebarLines(records, { now: NOW, collapsed: collapsedArray, maxSubagents: 1 });
	assert.deepEqual(collapsedArray, ["a"]);
});

// ---------------------------------------------------------------------------
// 15. terminal cell width (v4.1)
// ---------------------------------------------------------------------------

const WIDTH_SAMPLES: Array<[string, number]> = [
	["", 0],
	["hello", 5],
	["abc def", 7],
	["时间选择器", 10],
	["o11y 时间选择器与日志表改造", 27],
	["  o11y 时间选择器与日志表改造", 29],
	["中文中文中文", 12],
	["😀", 2],
	["🚀", 2],
	["❤\uFE0F", 2],
	["☀\uFE0F", 2],
	["😀\uFE0F", 2],
	["☀\uFE0E", 1],
	["e\u0301", 1],
	["a\u0308b", 2],
	["\uE0B0", 1],
	["\uF015", 1],
	["\uF410\uE0B0", 2],
	["a\u200Bb", 2],
	["a\u200Db", 2],
	["a\u200Fb", 2],
	["\uFEFF", 0],
	["\uFEFFabc", 3],
	["ＡＢ", 4],
	["￥", 2],
	["한글", 4],
	["─│┌", 3],
	["\x1b[38;2;125;207;255m中文\x1b[0m", 4],
	["\x1b[1;38;2;122;162;247m▌ 项目\x1b[0m", 6],
	["▌ 项目名称很长很长", 18],
	["\u302A", 0],
	["\u3099", 0],
	["た\u3099", 2],
	["た\u3099く\u3099ん テスト", 13],
];

test("visibleWidth counts terminal cells (ASCII, CJK, emoji, VS16, PUA, combining, zero-width)", () => {
	for (const [sample, expected] of WIDTH_SAMPLES) {
		assert.equal(visibleWidth(sample), expected, `visibleWidth(${JSON.stringify(sample)})`);
	}
});

test("charWidth classifies combining, zero-width, VS16, wide and 1-cell code points", () => {
	assert.equal(charWidth(0x41), 1);
	assert.equal(charWidth(0x258c), 1);
	assert.equal(charWidth(0x2500), 1);
	assert.equal(charWidth(0x2502), 1);
	assert.equal(charWidth(0x251c), 1);
	assert.equal(charWidth(0x2524), 1);
	assert.equal(charWidth(0x256d), 1);
	assert.equal(charWidth(0x256e), 1);
	assert.equal(charWidth(0x256f), 1);
	assert.equal(charWidth(0x2570), 1);
	assert.equal(charWidth(0xe0b0), 1);
	assert.equal(charWidth(0xf410), 1);

	assert.equal(charWidth(0x0301), 0);
	assert.equal(charWidth(0x200b), 0);
	assert.equal(charWidth(0x200d), 0);
	assert.equal(charWidth(0x200f), 0);
	assert.equal(charWidth(0xfeff), 0);
	assert.equal(charWidth(0xfe0e), 0);
	assert.equal(charWidth(0xfe0f), 0);

	// combining marks that lie inside the 0x2E80-0xA4CF wide range must stay 0 cells
	for (const cp of [0x302a, 0x302b, 0x302c, 0x302d, 0x302e, 0x302f, 0x3099, 0x309a]) {
		assert.equal(charWidth(cp), 0, `charWidth(0x${cp.toString(16)})`);
	}
	assert.equal(charWidth(0x3099), 0);
	assert.equal(charWidth(0x305f), 2);
	assert.equal(charWidth(0xfe0f, 0x3099), 0);

	assert.equal(charWidth(0x4e2d), 2);
	assert.equal(charWidth(0xac00), 2);
	assert.equal(charWidth(0xff21), 2);
	assert.equal(charWidth(0x1f600), 2);
	assert.equal(charWidth(0x20000), 2);

	assert.equal(charWidth(0x2764), 1);
	assert.equal(charWidth(0xfe0f, 0x2764), 1);
	assert.equal(charWidth(0xfe0f, 0x1f600), 0);
	assert.equal(charWidth(0xfe0f, 0x0301), 0);
	assert.equal(charWidth(0xfe0f, 0xfe0f), 0);

	// independent table vs implementation
	for (const [sample, expected] of WIDTH_SAMPLES) {
		// the table lists ☀ as 2 (VS16 pair); the VS15 sample is covered above
		if (sample.includes("\uFE0E")) continue;
		assert.equal(visibleWidth(sample), expected, `visibleWidth(${JSON.stringify(sample)})`);
		assert.equal(cellWidth(sample), expected, `cellWidth(${JSON.stringify(sample)})`);
	}
});

const CJK_TITLE = "时间选择器与日志表改造";
const CJK_LINES = [
	"\uF410  o11y 时间选择器与日志表改造",
	"~/container/aigw",
	"42M 135k 0%  [██░░░░░░] 25% 254k/1.0M",
];

function cjkStatusRecord(overrides: Partial<ProcessStatusRecord> = {}): ProcessStatusRecord {
	return statuslineRecord({
		title: CJK_TITLE,
		card: makeCard(CJK_LINES),
		state: "gen",
		...overrides,
	});
}

test("CJK statusline card keeps every card line at exactly W cells (66-column regression)", () => {
	assert.equal(cellWidth(CJK_LINES[0]), 30);
	assert.equal(cellWidth(CJK_LINES[1]), 16);
	assert.equal(cellWidth(CJK_LINES[2]), 37);
	for (const width of [12, 20, 44, 66]) {
		for (const color of [false, true]) {
			const result = renderSidebarLines([cjkStatusRecord()], { now: NOW, width, color });
			for (const line of result.lines) {
				const plain = stripAnsi(line);
				assert.ok(!plain.includes("\x1b"), `dangling escape: ${JSON.stringify(line)}`);
				if (!color) assert.ok(!line.includes("\x1b"), `escape leaked: ${JSON.stringify(line)}`);
				const end = cardLineEnd(plain);
				if (end !== undefined) {
					assert.equal(cellWidth(line), width, `width ${width} color ${color}: ${JSON.stringify(line)}`);
					assert.ok(plain.endsWith(end), `card line must end with its closing glyph: ${JSON.stringify(line)}`);
				} else {
					assert.ok(cellWidth(line) <= width, `width ${width} color ${color}: ${JSON.stringify(line)}`);
				}
			}
		}
	}

	const at44 = renderSidebarLines([cjkStatusRecord()], { now: NOW, width: 44 }).lines;
	assert.equal(at44[3], `│ ${CJK_LINES[0]}${" ".repeat(40 - 30)} │`);
	assert.equal(cellWidth(at44[3]), 44);
	assert.equal(at44[4], cardContent(CJK_LINES[1], 44));
	assert.equal(at44[5], cardContent(CJK_LINES[2], 44));

	const at66 = renderSidebarLines([cjkStatusRecord()], { now: NOW, width: 66 }).lines;
	assert.equal(cellWidth(at66[3]), 66);
	assert.equal(at66[3], `│ ${CJK_LINES[0]}${" ".repeat(62 - 30)} │`);
});

test("a CJK record without a statusline renders the ASCII placeholder, never the v2 header", () => {
	const cjkPlaceholder = makeRecord({
		pid: 2,
		sessionId: "cjk-placeholder",
		state: "idle",
		updatedAt: NOW - 1000,
		title: CJK_TITLE,
		worktree: makeWorktree({
			root: "/home/sang/moore__worktrees/中文分支",
			name: "中文分支",
			branch: "特性/中文分支",
		}),
	});
	const at44 = renderSidebarLines([cjkPlaceholder], { now: NOW, width: 44 }).lines;
	for (const line of at44) {
		const plain = stripAnsi(line);
		const end = cardLineEnd(plain);
		if (end !== undefined) assert.equal(cellWidth(line), 44, JSON.stringify(line));
	}
	assert.ok(!at44.some((line) => stripAnsi(line).startsWith("▌")));
	assert.equal(stripAnsi(at44[3]), cardContent("statusline pending…", 44));
	assert.equal(cellWidth(stripAnsi(at44[3]).slice(2, -2)), 40);
	const joined = at44.join("\n");
	assert.ok(!joined.includes("特性/中文分支"), "branch label must not be rendered");
	assert.ok(!joined.includes(CJK_TITLE), "title must not be rendered");
	assert.ok(!joined.includes("- ○"), "no v2 header row");

	const at40 = renderSidebarLines([cjkPlaceholder], { now: NOW, width: 40 }).lines;
	for (const line of at40) {
		const plain = stripAnsi(line);
		const end = cardLineEnd(plain);
		if (end !== undefined) assert.equal(cellWidth(line), 40, JSON.stringify(line));
	}
	assert.equal(stripAnsi(at40[3]), cardContent("statusline pending…", 40));
	assert.ok(!at40.join("\n").includes("特性/中文分支"));
});

function statuslineCardContent(text: string, width: number, color = false): string {
	const record = makeRecord({
		pid: 1,
		sessionId: "clip-cells",
		card: makeCard([text]),
	});
	return single(record, { width, color })[3];
}

test("clipping at odd widths never emits a wide glyph in a single remaining cell", () => {
	const w15 = statuslineCardContent("中文中文中文", 15);
	assert.equal(w15, "│ 中文中文中… │");
	assert.equal(cellWidth(w15), 15);

	const w14 = statuslineCardContent("abcd中文中文", 14);
	assert.equal(w14, "│ abcd中文…  │");
	assert.equal(cellWidth(w14), 14);

	const w13 = statuslineCardContent("中文中文中文", 13);
	assert.equal(w13, "│ 中文中文… │");
	assert.equal(cellWidth(w13), 13);

	const w16 = statuslineCardContent("中文中文中文中文", 16);
	assert.equal(w16, "│ 中文中文中…  │");
	assert.equal(cellWidth(w16), 16);

	const colored = statuslineCardContent(`${GEN}中文中文中文${RESET}`, 15, true);
	assert.equal(colored, `│ ${GEN}中文中文中…${RESET} │`);
	assert.equal(cellWidth(colored), 15);
	assert.ok(colored.includes(`…${RESET}`));

	for (const line of [w15, w14, w13, w16, colored]) {
		assert.ok(stripAnsi(line).endsWith(" │"), JSON.stringify(line));
		assert.ok(stripAnsi(line).includes("…"), JSON.stringify(line));
	}
});

test("CJK project names never render a project header", () => {
	const record = makeRecord({
		worktree: makeWorktree({
			root: "/work/项目名称很长很长",
			name: "项目名称很长很长",
			branch: "b",
		}),
		card: makeCard(["x"]),
	});
	for (const color of [false, true]) {
		const lines = single(record, { width: 12, color });
		assert.ok(!lines.some((line) => stripAnsi(line).startsWith("▌")));
		for (const line of lines) assert.ok(cellWidth(line) <= 12);
	}
});

test("focused CJK card keeps the gray background and exactly W cells (color: true)", () => {
	const record = cjkStatusRecord({
		tmux: TMUX,
		subagents: [
			makeSubagent({
				id: "s1",
				type: "explore",
				description: "检查 中文 描述",
				status: "running",
				startedAt: NOW - 5000,
				durationMs: 0,
			}),
		],
	});
	for (const width of [20, 46, 66]) {
		const unfocused = renderSidebarLines([record], { now: NOW, width, color: true });
		const focused = renderSidebarLines([record], { now: NOW, width, color: true, hostPaneId: "%5" });
		assert.equal(focused.lines.length, unfocused.lines.length);
		assert.deepEqual(focused.hits, unfocused.hits);
		for (const row of [0, 1]) {
			assert.equal(focused.lines[row], unfocused.lines[row]);
			assert.ok(!focused.lines[row].startsWith(BG));
		}
		for (let row = 2; row < focused.lines.length; row += 1) {
			const unfocusedLine = unfocused.lines[row];
			const kind = frameKindOf(stripAnsi(unfocusedLine));
			const expected = kind === undefined
				? focusWrap(unfocusedLine)
				: focusedFrame(kind, width);
			assert.equal(focused.lines[row], expected, `width ${width} row ${row}`);
			assertFocusedLine(focused.lines[row]);
			assert.equal(cellWidth(focused.lines[row]), width, `width ${width} row ${row}`);
			assert.equal(cellWidth(unfocusedLine), width, `width ${width} row ${row}`);
		}
	}

	const narrow = renderSidebarLines([record], { now: NOW, width: 20, color: true, hostPaneId: "%5" });
	const clipped = narrow.lines.find((line) => stripAnsi(line).includes("时间") && stripAnsi(line).includes("…"));
	assert.ok(clipped !== undefined, "expected a clipped CJK content row at width 20");
	assert.ok(clipped.startsWith(BG));
	assert.ok(clipped.endsWith(RESET));
	assert.ok(stripAnsi(clipped).endsWith("…  │"), JSON.stringify(stripAnsi(clipped)));
	assert.equal(cellWidth(clipped), 20);

	for (const width of [20, 46, 66]) {
		const plain = renderSidebarLines([record], { now: NOW, width, hostPaneId: "%5" });
		assert.ok(!plain.lines.join("\n").includes("\x1b"), `width ${width} leaked escape`);
		for (const line of plain.lines) {
			const stripped = stripAnsi(line);
			if (cardLineEnd(stripped) !== undefined) assert.equal(cellWidth(line), width);
		}
	}
});

test("color:false strips ANSI from CJK statusline lines and matches colored cell widths", () => {
	const record = cjkStatusRecord({
		sessionId: "cjk-color",
		card: makeCard([
			`${GEN}  o11y ${CJK_TITLE}${RESET}`,
			`${LABEL}~/container/aigw${RESET} plain`,
			`${PCT}42M${RESET} ${DONE}135k${RESET} ${CJK_TITLE}`,
		]),
	});
	for (const width of [12, 20, 44, 66]) {
		const plain = renderSidebarLines([record], { now: NOW, width });
		const colored = renderSidebarLines([record], { now: NOW, width, color: true });
		assert.equal(plain.lines.length, colored.lines.length);
		for (let row = 0; row < plain.lines.length; row += 1) {
			assert.ok(!plain.lines[row].includes("\x1b"), `escape leaked: ${JSON.stringify(plain.lines[row])}`);
			assert.ok(!stripAnsi(colored.lines[row]).includes("\x1b"), `dangling escape: ${JSON.stringify(colored.lines[row])}`);
			assert.equal(plain.lines[row], stripAnsi(colored.lines[row]), `width ${width} row ${row}`);
			assert.equal(cellWidth(plain.lines[row]), cellWidth(colored.lines[row]), `width ${width} row ${row}`);
			assert.equal(visibleWidth(plain.lines[row]), cellWidth(plain.lines[row]));
		}
		for (const line of colored.lines) {
			if (line.includes("\x1b") && stripAnsi(line).includes("…")) {
				assert.ok(line.includes(`…${RESET}`), `clipped color unterminated: ${JSON.stringify(line)}`);
			}
		}
	}
});

const NFD_LINE = "た\u3099く\u3099ん テスト";

test("NFD CJK combining marks in wide ranges pad and fit cards to exactly W cells", () => {
	assert.equal(cellWidth(NFD_LINE), 13);
	const expectedRow = `│ ${NFD_LINE}${" ".repeat(23)} │`;

	for (const color of [false, true]) {
		const result = renderSidebarLines([cjkStatusRecord({ card: makeCard([NFD_LINE]) })], {
			now: NOW,
			width: 40,
			color,
		});
		assert.equal(stripAnsi(result.lines[2]), frame("top", 40));
		assert.equal(stripAnsi(result.lines[4]), frame("bottom", 40));
		assert.equal(stripAnsi(result.lines[3]), expectedRow, `color ${color}`);
		assert.equal(cellWidth(result.lines[3]), 40);
		assert.equal(visibleWidth(result.lines[3]), 40);
		for (const line of result.lines) {
			const plain = stripAnsi(line);
			assert.ok(!plain.includes("\x1b"), `dangling escape: ${JSON.stringify(line)}`);
			if (!color) assert.ok(!line.includes("\x1b"), `escape leaked: ${JSON.stringify(line)}`);
			if (cardLineEnd(plain) !== undefined) {
				assert.equal(cellWidth(line), 40, `color ${color}: ${JSON.stringify(line)}`);
				assert.equal(visibleWidth(line), 40, `color ${color}: ${JSON.stringify(line)}`);
				assert.ok(plain.endsWith(cardLineEnd(plain) ?? ""), `card line must end with its closing glyph: ${JSON.stringify(line)}`);
			}
		}
		assert.ok(!result.lines.join("\n").includes("…"), `width 40 card must not clip (color ${color})`);
	}

	// pre-padded to the content budget (C = 36): the visible <= width path must not clip
	const prePadded = renderSidebarLines(
		[cjkStatusRecord({ card: makeCard([`${NFD_LINE}${" ".repeat(23)}`]) })],
		{ now: NOW, width: 40 },
	);
	assert.equal(stripAnsi(prePadded.lines[3]), expectedRow);
	assert.equal(cellWidth(prePadded.lines[3]), 40);
	assert.equal(visibleWidth(prePadded.lines[3]), 40);
	assert.ok(!prePadded.lines.join("\n").includes("…"), "pre-padded exact fit must not clip");
});

test("NFD CJK clipping keeps wide-range marks zero-width and clips to W", () => {
	const result = renderSidebarLines([cjkStatusRecord({ card: makeCard([NFD_LINE]) })], {
		now: NOW,
		width: 16,
	});
	assert.equal(stripAnsi(result.lines[3]), "│ た\u3099く\u3099ん テス… │");
	assert.equal(cellWidth(result.lines[3]), 16);
	assert.equal(visibleWidth(result.lines[3]), 16);
	assert.ok(stripAnsi(result.lines[3]).endsWith("… │"), JSON.stringify(stripAnsi(result.lines[3])));
});

test("VS16 is never an emoji base after whitespace/control (charWidth/visibleWidth)", () => {
	assert.equal(charWidth(0xfe0f, 0x20), 0);
	assert.equal(charWidth(0xfe0f, 0x09), 0);
	assert.equal(charWidth(0xfe0f, 0x0a), 0);
	assert.equal(charWidth(0xfe0f, 0x7f), 0);
	assert.equal(charWidth(0xfe0f, 0x2764), 1);
	assert.equal(visibleWidth("\uFE0F"), 0);
	assert.equal(visibleWidth("\uFE0F한"), 2);
	assert.equal(visibleWidth("| \uFE0F |"), 4);
});

test("a card content line starting with U+FE0F stays exactly W cells (no re-clip by the final fit)", () => {
	const bare = renderSidebarLines(
		[
			{
				version: 1,
				pid: 1,
				sessionId: "abcdef0123456789",
				state: "gen",
				updatedAt: 0,
				title: "t",
				cwd: "/w/x",
				card: { width: 40, lines: ["\uFE0F"] },
			},
		],
		{ now: 0, width: 40 },
	).lines;
	assert.equal(bare[3], `│ \uFE0F${" ".repeat(36)} │`);
	assert.equal(cellWidth(bare[3]), 40);
	assert.equal(visibleWidth(bare[3]), 40);
	assert.ok(stripAnsi(bare[3]).endsWith(" │"), JSON.stringify(bare[3]));
	assert.ok(!bare.join("\n").includes("…"), `leading VS16 must not clip: ${JSON.stringify(bare)}`);

	const withWide = renderSidebarLines(
		[cjkStatusRecord({ card: makeCard(["\uFE0F한"]) })],
		{ now: NOW, width: 40 },
	).lines;
	assert.equal(withWide[3], `│ \uFE0F한${" ".repeat(34)} │`);
	for (const line of withWide) {
		const plain = stripAnsi(line);
		if (!plain.startsWith("│ ")) continue;
		assert.equal(cellWidth(line), 40, JSON.stringify(line));
		assert.equal(visibleWidth(line), 40, JSON.stringify(line));
		assert.ok(plain.endsWith(" │"), JSON.stringify(line));
	}
	assert.ok(!withWide.join("\n").includes("…"), "leading VS16 + wide char must not clip");
});

test("base + VS16 pairs clip at odd widths without splitting the pair or overflowing W", () => {
	// C = 8, keep = 7: two pairs (4 cells) + 한 (2 cells) leaves 1 cell, so 중 is dropped
	const oddClip = statuslineCardContent("❤\uFE0F❤\uFE0F한중글", 12);
	assert.equal(oddClip, "│ ❤\uFE0F❤\uFE0F한…  │");
	assert.equal(cellWidth(oddClip), 12);
	assert.equal(visibleWidth(oddClip), 12);
	assert.ok(stripAnsi(oddClip).endsWith("…  │"), JSON.stringify(oddClip));

	// C = 8, keep = 7: a fourth pair needs 2 cells in the last remaining cell → dropped whole
	const pairClip = statuslineCardContent("❤\uFE0F❤\uFE0F❤\uFE0F❤\uFE0F❤\uFE0F", 12);
	assert.equal(pairClip, "│ ❤\uFE0F❤\uFE0F❤\uFE0F…  │");
	assert.equal(cellWidth(pairClip), 12);
	assert.equal(visibleWidth(pairClip), 12);
	assert.ok(stripAnsi(pairClip).endsWith("…  │"), JSON.stringify(pairClip));

	// W = 13, C = 9, keep = 8: two pairs + 한 + 글 fit, next 글 is dropped
	const evenClip = statuslineCardContent("❤\uFE0F❤\uFE0F한글한", 13);
	assert.equal(evenClip, "│ ❤\uFE0F❤\uFE0F한글… │");
	assert.equal(cellWidth(evenClip), 13);
	assert.equal(visibleWidth(evenClip), 13);

	for (const line of [oddClip, pairClip, evenClip]) {
		assert.ok(stripAnsi(line).endsWith(" │"), JSON.stringify(line));
		assert.ok(stripAnsi(line).includes("…"), JSON.stringify(line));
	}
});

// ---------------------------------------------------------------------------
// 16. rounded box-drawing card frame (v4.2)
// ---------------------------------------------------------------------------

test("card frame uses rounded box-drawing glyphs for top, separator, and bottom", () => {
	const result = renderSidebarLines([fullRecord()], { now: NOW });
	assert.equal(result.lines[2], frame("top"));
	assert.equal(result.lines[5], frame("sep"));
	assert.equal(result.lines[9], frame("bottom"));
	// content rows keep the vertical-bar chrome at exactly W cells
	for (const row of [3, 4, 6, 7, 8]) {
		const plain = stripAnsi(result.lines[row]);
		assert.ok(plain.startsWith("│ "), `row ${row} content start: ${JSON.stringify(plain)}`);
		assert.ok(plain.endsWith(" │"), `row ${row} content end: ${JSON.stringify(plain)}`);
		assert.equal(cellWidth(result.lines[row]), 80, `row ${row} must be exactly W`);
	}
	assert.ok(!result.lines.join("\n").includes("|"), "no ASCII pipe left in the card frame");
	assert.ok(!result.lines.join("\n").includes("\x1b"), "color:false must not emit escapes");

	// a card without subagents has only a top and a bottom frame, no separator
	const noSubs = renderSidebarLines([fullRecord({ subagents: undefined })], { now: NOW });
	assert.equal(noSubs.lines.length, 6);
	assert.equal(noSubs.lines[2], frame("top"));
	assert.equal(noSubs.lines[3], cardContent("  o11y work"));
	assert.equal(noSubs.lines[4], cardContent("~/container/aigw plain"));
	assert.equal(noSubs.lines[5], frame("bottom"));
	assert.ok(!noSubs.lines.join("\n").includes("├"));
});

test("unfocused card frame is comment gray; focused card frame uses the blue accent", () => {
	assert.equal(ACCENT, "\x1b[38;2;122;162;247m");
	assert.notEqual(ACCENT, PROJECT);

	const unfocused = renderSidebarLines([fullRecord()], { now: NOW, color: true });
	assert.equal(unfocused.lines[2], `${COMMENT}${frame("top")}${RESET}`);
	assert.equal(unfocused.lines[5], `${COMMENT}${frame("sep")}${RESET}`);
	assert.equal(unfocused.lines[9], `${COMMENT}${frame("bottom")}${RESET}`);
	assert.ok(!unfocused.lines.join("\n").includes(ACCENT), "unfocused card must not use the accent");

	const focused = renderSidebarLines([fullRecord()], { now: NOW, color: true, hostPaneId: "%5" });
	assert.equal(focused.lines[2], focusedFrame("top"));
	assert.equal(focused.lines[5], focusedFrame("sep"));
	assert.equal(focused.lines[9], focusedFrame("bottom"));
	for (const row of [2, 5, 9]) {
		const plain = stripAnsi(focused.lines[row]);
		assert.equal(cellWidth(focused.lines[row]), 80, `focused frame row ${row} must be exactly W`);
		assert.ok(focused.lines[row].includes(`${ACCENT}${plain}${RESET}`), `row ${row} must use the accent`);
		assert.ok(!focused.lines[row].includes(COMMENT), `row ${row} must not use comment gray`);
		assert.ok(!focused.lines[row].includes(PROJECT), `row ${row} must not use the bold project color`);
		assertFocusedLine(focused.lines[row]);
	}
	// content rows keep the gray wrap without an accent
	for (const row of [3, 4, 6, 7, 8]) {
		assert.equal(focused.lines[row], focusWrap(unfocused.lines[row]), `row ${row}`);
		assert.ok(!focused.lines[row].includes(ACCENT), `content row ${row} must not use the accent`);
	}
});

// ---------------------------------------------------------------------------
// 17. card spacing, viewport scrolling
// ---------------------------------------------------------------------------

test("consecutive cards in one project are stacked without blank lines", () => {
	const a = makeRecord({
		pid: 1,
		sessionId: "a",
		tmux: TMUX,
		worktree: makeWorktree({ root: "/srv/app", name: "app", branch: "a" }),
		card: makeCard(["one"]),
	});
	const b = makeRecord({
		pid: 2,
		sessionId: "b",
		tmux: TMUX,
		worktree: makeWorktree({ root: "/srv/app", name: "app", branch: "b" }),
		card: makeCard(["two"]),
	});
	const lines = renderSidebarLines([a, b], { now: NOW }).lines;
	assert.deepEqual(lines, [
		"Pi agents · 2",
		"",
		frame("top"),
		cardContent("one"),
		frame("bottom"),
		frame("top"),
		cardContent("two"),
		frame("bottom"),
	]);
});

function scrollFixture(): ProcessStatusRecord[] {
	return Array.from({ length: 5 }, (_, index) =>
		makeRecord({
			pid: index + 1,
			sessionId: `agent-${index}`,
			tmux: TMUX,
			worktree: makeWorktree({ root: "/srv/app", name: "app", branch: `b${index}` }),
			card: makeCard([`line-${index}`]),
		}),
	);
}

test("rows clips the render to a viewport and scrollOffset windows rows with relative hits", () => {
	const records = scrollFixture();
	const full = renderSidebarLines(records, { now: NOW, width: 44 });
	// header + blank + 5 cards x 3 rows
	assert.equal(full.totalRows, 17);
	assert.equal(full.lines.length, full.totalRows);
	assert.equal(full.scrollOffset, 0);
	assert.equal(full.maxScrollOffset, 0);

	const view = renderSidebarLines(records, { now: NOW, width: 44, rows: 8 });
	assert.equal(view.totalRows, 17);
	assert.equal(view.lines.length, 8);
	assert.equal(view.scrollOffset, 0);
	assert.equal(view.maxScrollOffset, 9);
	// the top of the list is kept instead of being pushed off-screen
	assert.deepEqual(view.lines, full.lines.slice(0, 8));

	const scrolled = renderSidebarLines(records, { now: NOW, width: 44, rows: 8, scrollOffset: 5 });
	assert.equal(scrolled.scrollOffset, 5);
	assert.deepEqual(scrolled.lines, full.lines.slice(5, 13));
	for (const entry of scrolled.hits) assert.ok(entry.row >= 0 && entry.row < 8, `hit row ${entry.row}`);
	assert.deepEqual(
		scrolled.hits,
		full.hits.filter((entry) => entry.row >= 5 && entry.row < 13).map((entry) => ({ ...entry, row: entry.row - 5 })),
	);

	assert.equal(renderSidebarLines(records, { now: NOW, rows: 8, scrollOffset: 999 }).scrollOffset, 9);
	assert.equal(renderSidebarLines(records, { now: NOW, rows: 8, scrollOffset: -3 }).scrollOffset, 0);
	assert.equal(renderSidebarLines(records, { now: NOW, rows: 8, scrollOffset: 1.9 }).scrollOffset, 1);
	assert.equal(renderSidebarLines(records, { now: NOW, rows: 8, scrollOffset: Number.NaN }).scrollOffset, 0);

	const big = renderSidebarLines(records, { now: NOW, width: 44, rows: 100 });
	assert.deepEqual(big.lines, full.lines);
	assert.equal(big.maxScrollOffset, 0);
	assert.deepEqual(renderSidebarLines(records, { now: NOW, width: 44, rows: 0 }).lines, full.lines);
});

test("empty store and tiny viewports clip the empty layout without errors", () => {
	const full = renderSidebarLines([], { now: NOW });
	assert.equal(full.totalRows, 3);
	const one = renderSidebarLines([], { now: NOW, rows: 1 });
	assert.deepEqual(one.lines, ["Pi agents · 0"]);
	assert.equal(one.maxScrollOffset, 2);
	const bottom = renderSidebarLines([], { now: NOW, rows: 1, scrollOffset: 2 });
	assert.deepEqual(bottom.lines, ["no active agents"]);
	assert.equal(bottom.scrollOffset, 2);
});

// ---------------------------------------------------------------------------
// 18. logical frames (daemon render API)
// ---------------------------------------------------------------------------

function logicalFixture(): ProcessStatusRecord[] {
	const a = makeRecord({
		pid: 1,
		sessionId: "agent-a",
		state: "gen",
		updatedAt: NOW - 1000,
		tmux: TMUX,
		worktree: makeWorktree({ root: "/srv/app", name: "app", branch: "a" }),
		card: makeCard([`${GEN}  alpha${RESET}`]),
		subagents: [
			makeSubagent({
				id: "s1",
				type: "explore",
				description: "scan",
				status: "running",
				startedAt: NOW - 5000,
				durationMs: 0,
				tokens: 1200,
			}),
			makeSubagent({
				id: "s2",
				type: "general",
				description: "done",
				status: "completed",
				startedAt: NOW - 9000,
				durationMs: 4200,
			}),
		],
	});
	const b = makeRecord({
		pid: 2,
		sessionId: "agent-b",
		state: "idle",
		updatedAt: NOW - 2000,
		tmux: TMUX_P9,
		worktree: makeWorktree({ root: "/srv/app", name: "app", branch: "b" }),
		card: makeCard(["beta"]),
	});
	const c = makeRecord({
		pid: 3,
		sessionId: "agent-c",
		state: "done",
		updatedAt: NOW - 3000,
		tmux: TMUX_OTHER_SERVER,
		worktree: makeWorktree({ root: "/srv/other", name: "other", branch: "c" }),
		card: makeCard(["gamma"]),
	});
	// tmux-less record: renders as a card but contributes no location to hits/agents
	const e = makeRecord({
		pid: 4,
		sessionId: "agent-e",
		state: "idle",
		updatedAt: NOW - 4000,
		worktree: makeWorktree({ root: "/srv/app", name: "app", branch: "e" }),
		card: makeCard(["epsilon"]),
	});
	return [b, a, e, c];
}

test("logical frame rows equal renderSidebarLines lines across option variants", () => {
	const records = logicalFixture();
	const variants: SidebarRenderOptions[] = [
		{ now: NOW },
		{ now: NOW, width: 44, color: true },
		{ now: NOW, width: 44, collapsed: new Set(["agent-a"]) },
		{ now: NOW, width: 60, color: true, collapsed: ["agent-a"] },
		{ now: NOW, width: 44, serverId: TMUX.serverId },
		{ now: NOW, width: 44, color: true, serverId: TMUX.serverId },
		{ now: NOW, width: 44, allSessions: false, currentWindowId: "@3" },
		{ now: NOW, width: 20, maxSubagents: 1 },
	];
	for (const options of variants) {
		const logical = renderSidebarLogicalFrame(records, options);
		const viewport = renderSidebarLines(records, options);
		const label = JSON.stringify({ ...options, collapsed: options.collapsed && [...options.collapsed] });
		assert.equal(logical.totalRows, viewport.totalRows, `totalRows ${label}`);
		assert.equal(logical.rows.length, logical.totalRows, `rows.length ${label}`);
		assert.deepEqual(logical.rows.map((row) => row.text), viewport.lines, `texts ${label}`);
		assert.equal(logical.animating, viewport.animating, `animating ${label}`);
		assert.deepEqual(logical.hits, viewport.hits, `hits ${label}`);
	}

	const empty = renderSidebarLogicalFrame([], { now: NOW, color: true });
	assert.equal(empty.totalRows, 3);
	assert.deepEqual(empty.rows.map((row) => row.text), ["Pi agents · 0", "", "no active agents"]);
	assert.deepEqual(empty.hits, []);
	assert.deepEqual(empty.agents, []);
	assert.equal(empty.animating, false);
});

test("logical frames ignore rows, scrollOffset, and hostPaneId", () => {
	const records = logicalFixture();
	const base = renderSidebarLogicalFrame(records, { now: NOW, width: 44, color: true });
	assert.ok(base.totalRows > 8, "fixture must be taller than the ignored viewport");
	const ignored = renderSidebarLogicalFrame(records, {
		now: NOW,
		width: 44,
		color: true,
		rows: 4,
		scrollOffset: 7,
		hostPaneId: TMUX.paneId,
	});
	assert.deepEqual(ignored, base);
	assert.deepEqual(renderSidebarLogicalFrame(records, { now: NOW, width: 44, color: true, rows: 0 }), base);
});

test("every card row carries the exact focus-styled line renderSidebarLines draws for that card", () => {
	const records = logicalFixture();
	const hosts: Array<[string, TmuxLocation]> = [
		["agent-a", TMUX],
		["agent-b", TMUX_P9],
		["agent-c", TMUX_OTHER_SERVER],
	];
	for (const collapsed of [undefined, new Set(["agent-a"])] as const) {
		const logical = renderSidebarLogicalFrame(records, { now: NOW, width: 44, color: true, collapsed });
		for (const [agent, tmux] of hosts) {
			const focusedRender = renderSidebarLines(records, {
				now: NOW,
				width: 44,
				color: true,
				collapsed,
				hostPaneId: tmux.paneId,
			});
			assert.equal(focusedRender.lines.length, logical.rows.length);
			let cardRows = 0;
			for (let row = 0; row < logical.rows.length; row += 1) {
				const entry = logical.rows[row];
				if (entry.agentId === agent) {
					cardRows += 1;
					assert.equal(entry.focused, focusedRender.lines[row], `${agent} row ${row}`);
					assert.ok(entry.focused!.startsWith(BG), `${agent} row ${row} must be focus-wrapped`);
				} else if (entry.agentId !== undefined) {
					// another card keeps its own focus variant, not the host's line
					assert.notEqual(entry.focused, focusedRender.lines[row], `${agent} row ${row} leaked focus`);
				}
			}
			assert.ok(cardRows > 0, `${agent} must render at least one card row`);
		}
	}
});

test("color:false logical rows carry no focused variant, no agentId on non-card rows, and no SGR", () => {
	const records = logicalFixture();
	const frame = renderSidebarLogicalFrame(records, { now: NOW, width: 44 });
	for (const row of frame.rows) {
		assert.equal(Object.prototype.hasOwnProperty.call(row, "focused"), false, JSON.stringify(row));
		assert.ok(!row.text.includes("\x1b"), `unexpected SGR in ${JSON.stringify(row.text)}`);
	}
	// header and blank line stay untagged; no project header rows exist
	assert.equal(frame.rows[0].agentId, undefined);
	assert.equal(frame.rows[1].agentId, undefined);
	assert.ok(!frame.rows.some((row) => row.text.startsWith("▌")));

	// every card row (frame glyphs and content) is tagged with its owner id
	for (const [agent, count] of [
		["agent-a", 7],
		["agent-b", 3],
		["agent-c", 3],
		["agent-e", 3],
	] as const) {
		assert.equal(frame.rows.filter((row) => row.agentId === agent).length, count, agent);
	}
	// untagged leader rows -> all four cards as one contiguous tagged run
	const tagged = frame.rows.map((row) => row.agentId !== undefined);
	assert.equal(tagged.slice(0, 2).join(), "false,false");
	assert.ok(tagged.slice(2).every((value) => value));
	const transitions = tagged.filter((value, index) => index > 0 && value !== tagged[index - 1]).length;
	assert.equal(transitions, 1, "all cards form one contiguous run");
});

test("hits carry logical row indices into the full list", () => {
	const records = logicalFixture();
	const full = renderSidebarLogicalFrame(records, { now: NOW, width: 44, color: true });
	const rows = full.hits.map((entry) => entry.row);
	assert.deepEqual(rows, rows.slice().sort((a, b) => a - b), "hits sorted ascending");
	assert.equal(new Set(rows).size, rows.length, "one hit per row");
	for (const entry of full.hits) {
		const row = full.rows[entry.row];
		assert.ok(row !== undefined, `hit row ${entry.row} inside rows`);
		if (row.agentId !== undefined) assert.equal(row.agentId, entry.agentId, `row ${entry.row}`);
	}
	// no project header rows (and therefore no project-header jump hits)
	assert.ok(!full.rows.some((row) => stripAnsi(row.text).startsWith("▌")));
	// the toggle hit sits exactly on the toggle header row of agent-a
	const toggle = full.hits.find((entry) => entry.kind === "toggle");
	assert.ok(toggle !== undefined);
	assert.equal(toggle.agentId, "agent-a");
	assert.equal(full.rows[toggle.row].agentId, "agent-a");
	assert.ok(stripAnsi(full.rows[toggle.row].text).includes("Subagents · 2"));

	// viewport options never shift hit rows
	const viewportIgnored = renderSidebarLogicalFrame(records, { now: NOW, width: 44, color: true, rows: 5, scrollOffset: 6 });
	assert.deepEqual(viewportIgnored.hits, full.hits);
	// without clipping, renderSidebarLines reports the same hits
	assert.deepEqual(renderSidebarLines(records, { now: NOW, width: 44, color: true }).hits, full.hits);

	// tmux-less records still produce hits, without location fields
	const tmuxLess = full.hits.find((entry) => entry.agentId === "agent-e" && entry.kind === "jump");
	assert.ok(tmuxLess !== undefined);
	assert.deepEqual(tmuxLess, { row: tmuxLess.row, kind: "jump", agentId: "agent-e" });
});

test("agents lists one ref per rendered card in render order", () => {
	const records = logicalFixture();
	const full = renderSidebarLogicalFrame(records, { now: NOW, width: 44, color: true });
	assert.deepEqual(full.agents, [
		{ agentId: "agent-b", paneId: TMUX_P9.paneId, windowId: TMUX_P9.windowId, serverId: TMUX_P9.serverId },
		{ agentId: "agent-c", paneId: TMUX_OTHER_SERVER.paneId, windowId: TMUX_OTHER_SERVER.windowId, serverId: TMUX_OTHER_SERVER.serverId },
		{ agentId: "agent-e" },
		{ agentId: "agent-a", paneId: TMUX.paneId, windowId: TMUX.windowId, serverId: TMUX.serverId },
	]);
	// refs follow the same filters as the rows
	assert.deepEqual(
		renderSidebarLogicalFrame(records, { now: NOW, width: 44, serverId: TMUX.serverId }).agents,
		[
			{ agentId: "agent-b", paneId: TMUX_P9.paneId, windowId: TMUX_P9.windowId, serverId: TMUX_P9.serverId },
			{ agentId: "agent-a", paneId: TMUX.paneId, windowId: TMUX.windowId, serverId: TMUX.serverId },
		],
	);
	// TMUX and TMUX_P9 share window @3: both cards render, the tmux-less record is dropped
	assert.deepEqual(
		renderSidebarLogicalFrame(records, { now: NOW, width: 44, allSessions: false, currentWindowId: "@3" }).agents,
		[
			{ agentId: "agent-b", paneId: TMUX_P9.paneId, windowId: TMUX_P9.windowId, serverId: TMUX_P9.serverId },
			{ agentId: "agent-a", paneId: TMUX.paneId, windowId: TMUX.windowId, serverId: TMUX.serverId },
		],
	);
	assert.deepEqual(renderSidebarLogicalFrame([], { now: NOW }).agents, []);
	// JSON round-trip over the daemon socket drops no defined ref field
	const frame: SidebarLogicalFrame = renderSidebarLogicalFrame(records, { now: NOW, width: 44 });
	assert.deepEqual(JSON.parse(JSON.stringify(frame.agents)), frame.agents);
});

test("logical frame animating follows frame-clock card rows regardless of viewport", () => {
	withPiStateFrames(FRAMES, () => {
		const record = runningSubagentRecord({ startedAt: NOW });
		const frame = renderSidebarLogicalFrame([record], { now: NOW, width: 44 });
		assert.equal(frame.animating, true);
		const animated = frame.rows.filter((row) => row.animating === true);
		assert.equal(animated.length, 1);
		assert.ok(stripAnsi(animated[0].text).includes(`${FRAMES[0]} t d · 0s`), stripAnsi(animated[0].text));
		assert.equal(animated[0].agentId, "abcdef0123456789");
		// the animating row is reported even when it falls below a requested viewport
		const clipped = renderSidebarLogicalFrame([record], { now: NOW, width: 44, rows: 3 });
		assert.equal(clipped.animating, true);
		assert.deepEqual(clipped.rows, frame.rows);
		// collapsing the subagent section removes the animating row entirely
		const collapsed = renderSidebarLogicalFrame([record], {
			now: NOW,
			width: 44,
			collapsed: new Set(["abcdef0123456789"]),
		});
		assert.equal(collapsed.animating, false);
		assert.ok(collapsed.rows.every((row) => row.animating === undefined));
	});
	withPiStateFrames(undefined, () => {
		const frame = renderSidebarLogicalFrame([runningSubagentRecord()], { now: NOW, width: 44 });
		assert.equal(frame.animating, false);
		assert.ok((frame.rows as SidebarLogicalRow[]).every((row) => row.animating === undefined));
	});
});

test("sidebar focused (hostPaneId === selfPaneId) highlights the whole header row", () => {
	const record = makeRecord({
		pid: 1,
		sessionId: "hdr-focus",
		tmux: TMUX,
		card: makeCard(["body"]),
	});
	const width = 44;
	const plain = renderSidebarLines([record], { now: NOW, width, color: true, hostPaneId: "%2", selfPaneId: "%2" });
	const expectedHeader = `${BG}${"Pi agents · 1".padEnd(width)}${RESET}`;
	assert.equal(plain.lines[0], expectedHeader);
	assert.ok(plain.lines[0].startsWith(BG));
	assert.ok(plain.lines[0].endsWith(RESET));
	assert.equal(cellWidth(plain.lines[0]), width);
	assert.ok(!plain.lines[1].includes(BG));
	// card rows stay unfocused when the sidebar itself owns focus
	for (const line of plain.lines.slice(2)) assert.ok(!line.includes(BG));

	// hostPaneId on an agent card must not highlight the header
	const cardFocused = renderSidebarLines([record], { now: NOW, width, color: true, hostPaneId: "%5", selfPaneId: "%2" });
	assert.equal(cardFocused.lines[0], "Pi agents · 1");
	assert.ok(cardFocused.lines[2].startsWith(BG));

	// empty state header is highlighted too when the sidebar is focused
	const empty = renderSidebarLines([], { now: NOW, width, color: true, hostPaneId: "%2", selfPaneId: "%2" });
	assert.equal(empty.lines[0], `${BG}${"Pi agents · 0".padEnd(width)}${RESET}`);
});

test("logical frames carry a focused header variant only when color is true", () => {
	const record = makeRecord({ pid: 1, sessionId: "hdr-logical", tmux: TMUX, card: makeCard(["body"]) });
	const width = 44;
	const colored = renderSidebarLogicalFrame([record], { now: NOW, width, color: true });
	assert.equal(colored.rows[0].agentId, undefined);
	assert.equal(colored.rows[0].text, "Pi agents · 1");
	assert.equal(colored.rows[0].focused, `${BG}${"Pi agents · 1".padEnd(width)}${RESET}`);
	const plain = renderSidebarLogicalFrame([record], { now: NOW, width });
	assert.equal(Object.prototype.hasOwnProperty.call(plain.rows[0], "focused"), false);
	assert.equal(plain.rows[0].text, "Pi agents · 1");
});

// ---------------------------------------------------------------------------
// 19. lead (bot-flagged) cards: own top group + rule
// ---------------------------------------------------------------------------

test("cards without a lead item keep the plain layout: no group label and no rule", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "a", lastDoneAt: NOW - 1000, card: makeCard(["a-body"]) }),
		makeRecord({ pid: 2, sessionId: "b", lastDoneAt: NOW - 2000, card: makeCard(["b-body"]) }),
	];
	const lines = renderSidebarLines(records, { now: NOW }).lines;
	assert.deepEqual(lines, [
		"Pi agents · 2",
		"",
		frame("top"),
		cardContent("a-body"),
		frame("bottom"),
		frame("top"),
		cardContent("b-body"),
		frame("bottom"),
	]);
	assert.ok(!lines.some((line) => stripAnsi(line) === "Bots"));
	assert.ok(!lines.some((line) => /^─+$/.test(stripAnsi(line))));
});

test("a lead card is lifted above the ordinary sessions with a `Bots` label and a rule", () => {
	const lead = makeRecord({
		pid: 1,
		sessionId: "bot",
		lastDoneAt: NOW - 3000,
		card: cardWithWeb("bot-body", leadWebCard()),
	});
	const plain = makeRecord({ pid: 2, sessionId: "plain", lastDoneAt: NOW - 1000, card: makeCard(["plain-body"]) });
	const result = renderSidebarLines([lead, plain], { now: NOW });
	assert.deepEqual(result.lines, [
		"Pi agents · 2",
		"",
		"Bots",
		frame("top"),
		cardContent("bot-body"),
		frame("bottom"),
		"─".repeat(80),
		frame("top"),
		cardContent("plain-body"),
		frame("bottom"),
	]);
	// the label row and the rule are plain rows: neither is a click target
	assert.deepEqual(result.hits, [
		hit(3, "jump", "bot"),
		hit(4, "jump", "bot"),
		hit(5, "jump", "bot"),
		hit(7, "jump", "plain"),
		hit(8, "jump", "plain"),
		hit(9, "jump", "plain"),
	]);
});

test("each group keeps its own recency order; the lead group always comes first", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "o-new", lastDoneAt: NOW - 1000, card: makeCard(["o-new-body"]) }),
		makeRecord({
			pid: 2,
			sessionId: "b-old",
			lastDoneAt: NOW - 9000,
			card: cardWithWeb("b-old-body", leadWebCard("pi-bot:b")),
		}),
		makeRecord({ pid: 3, sessionId: "o-old", lastDoneAt: NOW - 4000, card: makeCard(["o-old-body"]) }),
		makeRecord({
			pid: 4,
			sessionId: "b-new",
			lastDoneAt: NOW - 2000,
			card: cardWithWeb("b-new-body", leadWebCard("pi-bot:a")),
		}),
	];
	const result = renderSidebarLines(records, { now: NOW });
	const order = result.hits
		.map((entry) => entry.agentId)
		.filter((id, index, all) => index === 0 || all[index - 1] !== id);
	assert.deepEqual(order, ["b-new", "b-old", "o-new", "o-old"]);
	assert.deepEqual(
		cardContents(result.lines).map((card) => card[1]),
		["b-new-body", "b-old-body", "o-new-body", "o-old-body"],
	);
});

test("a lead card older than every ordinary session still renders on top", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "newest", lastDoneAt: NOW - 1000, card: makeCard(["newest-body"]) }),
		makeRecord({
			pid: 2,
			sessionId: "bot",
			lastDoneAt: NOW - 99_000,
			card: cardWithWeb("bot-body", leadWebCard()),
		}),
	];
	const lines = renderSidebarLines(records, { now: NOW }).lines;
	assert.deepEqual(lines.slice(2, 7), [
		"Bots",
		frame("top"),
		cardContent("bot-body"),
		frame("bottom"),
		"─".repeat(80),
	]);
});

test("an all-lead list draws the label and no rule; there is nothing to separate", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "b1",
			lastDoneAt: NOW - 1000,
			card: cardWithWeb("b1-body", leadWebCard("pi-bot:a")),
		}),
		makeRecord({
			pid: 2,
			sessionId: "b2",
			lastDoneAt: NOW - 2000,
			card: cardWithWeb("b2-body", leadWebCard("pi-bot:b")),
		}),
	];
	const lines = renderSidebarLines(records, { now: NOW }).lines;
	assert.equal(lines[2], "Bots");
	assert.ok(!lines.some((line) => /^─+$/.test(stripAnsi(line))));
	assert.deepEqual(lines.slice(3), [
		frame("top"),
		cardContent("b1-body"),
		frame("bottom"),
		frame("top"),
		cardContent("b2-body"),
		frame("bottom"),
	]);
});

test("the lead rule is one full-width row that fits the 34-column sidebar", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "bot",
			lastDoneAt: NOW - 2000,
			card: cardWithWeb("bot-body", leadWebCard()),
		}),
		makeRecord({ pid: 2, sessionId: "plain", lastDoneAt: NOW - 1000, card: makeCard(["plain-body"]) }),
	];
	const wide = renderSidebarLines(records, { now: NOW, width: 34 }).lines;
	assert.equal(wide[2], "Bots");
	assert.equal(wide[6], "─".repeat(34));
	assert.equal(wide.filter((line) => /^─+$/.test(stripAnsi(line))).length, 1);
	for (const line of wide) assert.ok(cellWidth(line) <= 34, `${JSON.stringify(line)} is too wide`);

	// the narrowest allowed width keeps the rule a single row of that width
	const narrow = renderSidebarLines(records, { now: NOW, width: 12 }).lines;
	assert.equal(narrow[2], "Bots");
	assert.equal(narrow[6], "─".repeat(12));
	for (const line of narrow) assert.ok(cellWidth(line) <= 12, `${JSON.stringify(line)} is too wide`);
});

test("color mode draws the lead label and rule in the comment gray", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "bot",
			lastDoneAt: NOW - 2000,
			card: cardWithWeb("bot-body", leadWebCard()),
		}),
		makeRecord({ pid: 2, sessionId: "plain", lastDoneAt: NOW - 1000, card: makeCard(["plain-body"]) }),
	];
	const lines = renderSidebarLines(records, { now: NOW, width: 34, color: true }).lines;
	assert.equal(lines[2], `${COMMENT}Bots${RESET}`);
	assert.equal(lines[6], `${COMMENT}${"─".repeat(34)}${RESET}`);
	assert.equal(cellWidth(lines[2]), 4);
	assert.equal(cellWidth(lines[6]), 34);
});

test("only a `lead` item with text marks a card: unmarked ext-status items and empty ones do not", () => {
	const unmarked: WebCard = {
		version: WEB_CARD_VERSION,
		lines: [
			{
				left: [
					{
						key: "stier",
						source: "ext-status",
						extKey: "service-tier",
						text: "priority",
						color: "224;175;104",
						group: 0,
						priority: 105,
					},
					{
						key: "orch",
						source: "ext-status",
						extKey: "orchestrate",
						text: "swarm",
						color: "122;162;247",
						group: 0,
						priority: 90,
					},
				],
			},
		],
	};
	const emptyLead: WebCard = {
		version: WEB_CARD_VERSION,
		lines: [
			{
				left: [
					{
						key: "extLead",
						source: "ext-status",
						extKey: "ext-lead",
						lead: true,
						text: "",
						color: "224;175;104",
						group: 0,
						priority: 50,
					},
				],
			},
		],
	};
	// the lead flag is the render config's decision: it counts on any line
	const laterLine: WebCard = {
		version: WEB_CARD_VERSION,
		lines: [
			{
				left: [
					{ key: "title", source: "session.name", text: "admin", color: "224;175;104", group: 0, priority: 30 },
				],
			},
			{
				right: [
					{
						key: "extLead",
						source: "ext-status",
						extKey: "ext-lead",
						lead: true,
						text: "pi-bot:admin",
						color: "224;175;104",
						group: 0,
						priority: 50,
					},
				],
			},
		],
	};
	const records = [
		makeRecord({ pid: 1, sessionId: "unmarked", lastDoneAt: NOW - 1000, card: cardWithWeb("unmarked", unmarked) }),
		makeRecord({ pid: 2, sessionId: "empty-lead", lastDoneAt: NOW - 2000, card: cardWithWeb("empty", emptyLead) }),
		makeRecord({ pid: 3, sessionId: "later-line", lastDoneAt: NOW - 3000, card: cardWithWeb("later", laterLine) }),
	];
	const result = renderSidebarLines(records, { now: NOW });
	assert.equal(result.lines[2], "Bots");
	const order = result.hits
		.map((entry) => entry.agentId)
		.filter((id, index, all) => index === 0 || all[index - 1] !== id);
	// only the card whose lead item sits on a later line is lifted out
	assert.deepEqual(order, ["later-line", "unmarked", "empty-lead"]);
	assert.equal(result.lines.filter((line) => /^─+$/.test(stripAnsi(line))).length, 1);
});

test("logical frames: lead cards first, label and rule rows carry no agentId, hits shift down", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "plain", lastDoneAt: NOW - 1000, card: makeCard(["plain-body"]) }),
		makeRecord({
			pid: 2,
			sessionId: "bot",
			lastDoneAt: NOW - 2000,
			card: cardWithWeb("bot-body", leadWebCard()),
		}),
	];
	const frame = renderSidebarLogicalFrame(records, { now: NOW, width: 44 });
	assert.deepEqual(frame.agents.map((ref) => ref.agentId), ["bot", "plain"]);
	assert.equal(frame.rows[2].text, "Bots");
	assert.equal(frame.rows[2].agentId, undefined);
	assert.equal(frame.rows[6].text, "─".repeat(44));
	assert.equal(frame.rows[6].agentId, undefined);
	assert.deepEqual(
		frame.hits.map((entry) => [entry.row, entry.kind, entry.agentId]),
		[
			[3, "jump", "bot"],
			[4, "jump", "bot"],
			[5, "jump", "bot"],
			[7, "jump", "plain"],
			[8, "jump", "plain"],
			[9, "jump", "plain"],
		],
	);
});

// ---------------------------------------------------------------------------
// waiting (derived state) — header count and card ordering
// ---------------------------------------------------------------------------

test("header counts waiting sessions separately and never as running", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "wait-done", state: "done", renderState: "waiting", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, sessionId: "wait-idle", state: "idle", renderState: "waiting", updatedAt: NOW - 2000 }),
		makeRecord({ pid: 3, sessionId: "plain-done", state: "done", updatedAt: NOW - 3000 }),
	];
	const result = renderSidebarLines(records, { now: NOW });
	assert.equal(result.lines[0], "Pi agents · 3 · 2 waiting");

	// A generating session that also carries a stale waiting stays a running one.
	const withGen = renderSidebarLines(
		[
			makeRecord({ pid: 4, sessionId: "gen", state: "gen", renderState: "waiting", updatedAt: NOW - 1000 }),
			makeRecord({ pid: 5, sessionId: "wait", state: "done", renderState: "waiting", updatedAt: NOW - 2000 }),
		],
		{ now: NOW },
	);
	assert.equal(withGen.lines[0], "Pi agents · 2 · 1 running · 1 waiting");
});

test("no waiting records keeps the header byte-identical", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "a", state: "gen", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, sessionId: "b", state: "done", updatedAt: NOW - 2000 }),
		makeRecord({ pid: 3, sessionId: "c", state: "idle", updatedAt: NOW - 3000 }),
	];
	assert.equal(renderSidebarLines(records, { now: NOW }).lines[0], "Pi agents · 3 · 1 running");
	assert.equal(
		renderSidebarLines([makeRecord({ pid: 4, sessionId: "d", state: "done" })], { now: NOW }).lines[0],
		"Pi agents · 1",
	);
});

test("card ordering uses the effective state: gen < waiting < done < idle at equal recency", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "s-idle", state: "idle", lastDoneAt: NOW, updatedAt: NOW }),
		makeRecord({ pid: 2, sessionId: "s-done", state: "done", lastDoneAt: NOW, updatedAt: NOW }),
		makeRecord({ pid: 3, sessionId: "s-waiting", state: "done", renderState: "waiting", lastDoneAt: NOW, updatedAt: NOW }),
		makeRecord({ pid: 4, sessionId: "s-gen", state: "gen", lastDoneAt: NOW, updatedAt: NOW }),
	];
	const lines = renderSidebarLines(records, { now: NOW, width: 30 });
	// Card titles fall back to the placeholder line when a record has no card, so
	// order is asserted through the hit order of the rendered cards (each card
	// contributes several hits, one per clickable row).
	const order = [...new Set(lines.hits.map((hit) => hit.agentId))];
	assert.deepEqual(order, ["s-gen", "s-waiting", "s-done", "s-idle"]);
});

test("a waiting card keeps its recency slot: busy never lifts it above a newer done card", () => {
	// The store stamps `lastDoneAt` only when a record enters the drawn `done`
	// state (pi-status `store.publish`), so a session that is still waiting on its
	// subagents keeps the stamp of its previous completed turn: it stays where
	// that stamp puts it and never jumps above a session that finished later.
	const records = [
		tagged(
			makeRecord({ pid: 1, sessionId: "w", state: "done", renderState: "waiting", lastDoneAt: NOW - 5000, updatedAt: NOW }),
			"waiting",
		),
		tagged(
			makeRecord({ pid: 2, sessionId: "d", state: "done", renderState: "done", lastDoneAt: NOW - 1000, updatedAt: NOW - 1000 }),
			"done",
		),
		tagged(
			makeRecord({ pid: 3, sessionId: "g", state: "gen", renderState: "gen", lastDoneAt: NOW - 9000, updatedAt: NOW }),
			"gen",
		),
	];
	const result = renderSidebarLines(records, { now: NOW });
	assert.equal(result.lines[0], "Pi agents · 3 · 1 running · 1 waiting");
	assert.deepEqual(
		cardContents(result.lines).map((card) => card[1]),
		["done", "waiting", "gen"],
	);
	// A waiting card keeps publishing while its subagents run; that moved
	// `updatedAt` must not reorder anything.
	const churned = [{ ...records[0], updatedAt: NOW + 9000 }, records[1], records[2]];
	assert.deepEqual(
		cardContents(renderSidebarLines(churned, { now: NOW }).lines).map((card) => card[1]),
		["done", "waiting", "gen"],
	);
	// When the subagents finish the record enters the drawn `done` state and gets
	// a fresh stamp: only then does the card rise above the earlier completion.
	const finished = [
		{ ...records[0], renderState: "done" as const, state: "done" as const, lastDoneAt: NOW + 10_000 },
		records[1],
		records[2],
	];
	assert.deepEqual(
		cardContents(renderSidebarLines(finished, { now: NOW }).lines).map((card) => card[1]),
		["waiting", "done", "gen"],
	);
});
