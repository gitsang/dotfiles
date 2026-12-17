import assert from "node:assert/strict";
import test from "node:test";
import { formatDuration, formatTokens, renderSidebar, renderSidebarLines } from "./sidebar.ts";
import type { SidebarHit, SidebarRenderOptions } from "./sidebar.ts";
import type {
	AgentUsage,
	ContextUsage,
	ProcessStatusRecord,
	SubagentSnapshot,
	TmuxLocation,
	WorktreeInfo,
} from "./store.ts";

const NOW = 1_700_000_000_000;
const TMUX: TmuxLocation = {
	serverId: "/tmp/tmux-1000/default,1",
	windowId: "@3",
	paneId: "%5",
};

const RESET = "\x1b[0m";
const DIM = "\x1b[2m";
const PROJECT = "\x1b[1;38;2;122;162;247m";
const GEN = "\x1b[38;2;125;207;255m";
const DONE = "\x1b[38;2;158;206;106m";
const COMMENT = "\x1b[38;2;86;95;137m";
const LABEL = "\x1b[38;2;187;154;247m";
const TITLE = "\x1b[38;2;194;202;245m";
const TOKENS = "\x1b[38;2;158;206;106m";
const PCT = "\x1b[38;2;224;175;104m";
const PCT_HIGH = "\x1b[38;2;247;118;142m";
const SUB_TYPE = "\x1b[38;2;224;175;104m";

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function stripAnsi(line: string): string {
	return line.replace(ANSI_RE, "");
}

function visibleWidth(line: string): number {
	return Array.from(stripAnsi(line)).length;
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
		root: "/work/repo__worktrees/fix-sidebar",
		name: "fix-sidebar",
		branch: "feat/sidebar",
		linked: true,
		...overrides,
	};
}

function makeUsage(overrides: Partial<AgentUsage> = {}): AgentUsage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		cost: 0,
		total: 0,
		...overrides,
	};
}

function makeContext(overrides: Partial<ContextUsage> = {}): ContextUsage {
	return {
		tokens: 0,
		window: 200_000,
		percent: 0,
		...overrides,
	};
}

function single(record: ProcessStatusRecord, options: SidebarRenderOptions = {}): string[] {
	return renderSidebarLines([record], { now: NOW, ...options }).lines;
}

function expectSingle(
	record: ProcessStatusRecord,
	options: SidebarRenderOptions,
	expected: string[],
): void {
	assert.deepEqual(single(record, options), expected);
}

function hit(row: number, tmux: TmuxLocation, agentId: string): SidebarHit {
	return {
		row,
		paneId: tmux.paneId,
		windowId: tmux.windowId,
		serverId: tmux.serverId,
		agentId,
	};
}

const TMUX_102: TmuxLocation = { ...TMUX, windowId: "@9", paneId: "%1" };
const TMUX_104: TmuxLocation = { ...TMUX, paneId: "%9" };
const TMUX_201: TmuxLocation = { ...TMUX, windowId: "@9", paneId: "%2" };

function richFixture(): ProcessStatusRecord[] {
	const worktree = makeWorktree();
	return [
		// Group ? (neither worktree nor cwd), tmux-less
		makeRecord({
			pid: 301,
			sessionId: "cafebabe00001111",
			state: "done",
			updatedAt: NOW - 1000,
		}),
		// Group fix-sidebar (worktree), unsorted on purpose
		makeRecord({
			pid: 101,
			sessionId: "sess-a-1234567",
			state: "gen",
			updatedAt: NOW - 12_000,
			title: "Refactoring sidebar",
			tmux: TMUX,
			worktree,
			usage: makeUsage({ total: 12_300 }),
			context: makeContext({ percent: 41.6 }),
			subagents: [
				makeSubagent({
					id: "s1",
					type: "explore",
					description: "scan sidebar.ts",
					status: "running",
					startedAt: NOW - 20_000,
					tokens: 12_300,
				}),
				makeSubagent({
					id: "s2",
					type: "general",
					description: "write tests\nwith\ttabs",
					status: "completed",
					durationMs: 3_720_000,
					startedAt: NOW - 18_000,
				}),
				makeSubagent({
					id: "s3",
					type: "supercalifragilistic",
					description: "a".repeat(50),
					status: "weird",
					durationMs: 60_000,
					tokens: 812,
					startedAt: NOW - 15_000,
				}),
				makeSubagent({
					id: "s4",
					type: "plan",
					description: "queued task",
					status: "queued",
					startedAt: NOW - 3000,
				}),
			],
		}),
		makeRecord({
			pid: 102,
			sessionId: "sess-b-9999999",
			state: "gen",
			updatedAt: NOW - 5000,
			tmux: TMUX_102,
			worktree,
		}),
		makeRecord({
			pid: 103,
			sessionId: "sess-c-1234567",
			state: "done",
			updatedAt: NOW - 180_000,
			title: "Done task",
			worktree,
		}),
		makeRecord({
			pid: 104,
			sessionId: "sess-d-1234567",
			state: "idle",
			updatedAt: NOW - 3_720_000,
			title: "Idle one",
			tmux: TMUX_104,
			worktree,
		}),
		// Group project-alpha (cwd only)
		makeRecord({
			pid: 201,
			sessionId: "sess-e-1234567",
			state: "idle",
			updatedAt: NOW - 60_000,
			title: "Alpha idle",
			cwd: "/home/sang/project-alpha",
			tmux: TMUX_201,
		}),
	];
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
});

// ---------------------------------------------------------------------------
// 3. header line
// ---------------------------------------------------------------------------

test("header counts records and running gen agents; line 1 is blank", () => {
	const idleOnly = [
		makeRecord({ pid: 1, state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, state: "done", updatedAt: NOW - 1000 }),
	];
	const idleResult = renderSidebarLines(idleOnly, { now: NOW });
	assert.equal(idleResult.lines[0], "Pi agents · 2");
	assert.equal(idleResult.lines[1], "");

	const mixed = [
		makeRecord({ pid: 1, state: "gen", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 3, state: "done", updatedAt: NOW - 1000 }),
	];
	const mixedResult = renderSidebarLines(mixed, { now: NOW });
	assert.equal(mixedResult.lines[0], "Pi agents · 3 · 1 running");
	assert.equal(mixedResult.lines[1], "");
});

// ---------------------------------------------------------------------------
// 4. golden full render (plain)
// ---------------------------------------------------------------------------

const RICH_GOLDEN: string[] = [
	"Pi agents · 6 · 2 running",
	"",
	"▌ ?",
	"  - ✓ - cafebabe",
	"    1s",
	"",
	"▌ project-alpha",
	"  - ○ project-alpha Alpha idle",
	"    1m",
	"",
	"▌ repo",
	"  - ● feat/sidebar sess-b-9",
	"    5s",
	"  - ● feat/sidebar Refactoring sidebar",
	"    12.3k token (42%) · 12s",
	"    - ● explore scan sidebar.ts",
	"      12.3k token · 20s",
	"    - ✓ general write tests with tabs",
	"      1h2m",
	`    - · supercalifragilistic ${"a".repeat(50)}`,
	"      812 token · 1m",
	"    - ○ plan queued task",
	"      3s",
	"  - ✓ feat/sidebar Done task",
	"    3m",
	"  - ○ feat/sidebar Idle one",
	"    1h2m",
];

test("golden render matches the project → agent → subagent layout exactly", () => {
	const result = renderSidebarLines(richFixture(), { now: NOW });
	assert.deepEqual(result.lines, RICH_GOLDEN);
	assert.equal(result.lines.length, 27);
	assert.ok(!result.lines.some((line) => line.endsWith(" ")));
	assert.ok(!result.lines.join("\n").includes("\x1b"));
});

test("golden hits map covers project, agent, and subagent rows exactly", () => {
	const result = renderSidebarLines(richFixture(), { now: NOW });
	assert.deepEqual(result.hits, [
		hit(6, TMUX_201, "sess-e-1234567"),
		hit(7, TMUX_201, "sess-e-1234567"),
		hit(8, TMUX_201, "sess-e-1234567"),
		hit(10, TMUX_102, "sess-b-9999999"),
		hit(11, TMUX_102, "sess-b-9999999"),
		hit(12, TMUX_102, "sess-b-9999999"),
		hit(13, TMUX, "sess-a-1234567"),
		hit(14, TMUX, "sess-a-1234567"),
		hit(15, TMUX, "sess-a-1234567"),
		hit(16, TMUX, "sess-a-1234567"),
		hit(17, TMUX, "sess-a-1234567"),
		hit(18, TMUX, "sess-a-1234567"),
		hit(19, TMUX, "sess-a-1234567"),
		hit(20, TMUX, "sess-a-1234567"),
		hit(21, TMUX, "sess-a-1234567"),
		hit(22, TMUX, "sess-a-1234567"),
		hit(25, TMUX_104, "sess-d-1234567"),
		hit(26, TMUX_104, "sess-d-1234567"),
	]);
});

// ---------------------------------------------------------------------------
// 5. golden colored render
// ---------------------------------------------------------------------------

test("golden color render uses the exact Tokyo Night 24-bit palette", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "gen-1",
			state: "gen",
			updatedAt: NOW - 1000,
			title: "Work",
			tmux: TMUX,
			worktree: makeWorktree({
				root: "/work/repo__worktrees/fix",
				name: "fix",
				branch: "feat/x",
			}),
			usage: makeUsage({ total: 12_300 }),
			context: makeContext({ percent: 42 }),
			subagents: [
				makeSubagent({
					id: "s1",
					type: "explore",
					description: "scan",
					status: "running",
					depth: 1,
					startedAt: NOW - 20_000,
					tokens: 12_300,
				}),
				makeSubagent({
					id: "s2",
					type: "general",
					description: "done task",
					status: "completed",
					depth: 1,
					startedAt: NOW - 18_000,
					durationMs: 3_720_000,
				}),
			],
		}),
	];
	const result = renderSidebarLines(records, { now: NOW, color: true });
	assert.deepEqual(result.lines, [
		"Pi agents · 1 · 1 running",
		"",
		`${PROJECT}▌ repo${RESET}`,
		`  ${COMMENT}- ${RESET}${GEN}●${RESET} ${LABEL}feat/x${RESET} ${TITLE}Work${RESET}`,
		`    ${TOKENS}12.3k token${RESET} ${PCT}(42%)${RESET}${COMMENT} · 1s${RESET}`,
		`    ${COMMENT}- ${RESET}${GEN}●${RESET} ${SUB_TYPE}explore${RESET} ${DIM}scan${RESET}`,
		`      ${TOKENS}12.3k token${RESET}${COMMENT} · 20s${RESET}`,
		`    ${COMMENT}- ${RESET}${DONE}✓${RESET} ${SUB_TYPE}general${RESET} ${DIM}done task${RESET}`,
		`      ${COMMENT}1h2m${RESET}`,
	]);
});

test("color render colors idle dim, comment duration, and pct yellow vs red", () => {
	const idle = makeRecord({
		pid: 2,
		sessionId: "idle-2",
		state: "idle",
		updatedAt: NOW,
		title: "Idle",
		cwd: "/home/sang/project-alpha",
	});
	assert.deepEqual(single(idle, { color: true }), [
		"Pi agents · 1",
		"",
		`${PROJECT}▌ project-alpha${RESET}`,
		`  ${COMMENT}- ${RESET}${DIM}○${RESET} ${LABEL}project-alpha${RESET} ${TITLE}Idle${RESET}`,
		`    ${COMMENT}0s${RESET}`,
	]);

	const yellow = makeRecord({
		pid: 3,
		state: "gen",
		updatedAt: NOW,
		title: "Yellow",
		usage: makeUsage({ total: 1000 }),
		context: makeContext({ percent: 79.4 }),
	});
	assert.equal(
		single(yellow, { color: true })[4],
		`    ${TOKENS}1k token${RESET} ${PCT}(79%)${RESET}${COMMENT} · 0s${RESET}`,
	);

	const red = makeRecord({
		pid: 4,
		state: "gen",
		updatedAt: NOW,
		title: "Red",
		usage: makeUsage({ total: 1000 }),
		context: makeContext({ percent: 80 }),
	});
	assert.equal(
		single(red, { color: true })[4],
		`    ${TOKENS}1k token${RESET} ${PCT_HIGH}(80%)${RESET}${COMMENT} · 0s${RESET}`,
	);
});

test("color render keeps header line 0 uncolored and every line balanced", () => {
	const lines = renderSidebarLines(richFixture(), { now: NOW, color: true }).lines;
	assert.equal(lines[0], "Pi agents · 6 · 2 running");
	for (const line of lines) {
		assert.ok(!stripAnsi(line).includes("\x1b"), `dangling escape in ${JSON.stringify(line)}`);
	}
});

// ---------------------------------------------------------------------------
// 6. project grouping / sorting
// ---------------------------------------------------------------------------

test("workmux roots share one project block", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "a", worktree: makeWorktree(), title: "one" }),
		makeRecord({ pid: 2, sessionId: "b", worktree: makeWorktree(), title: "two" }),
	];
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 2",
		"",
		"▌ repo",
		"  - ○ feat/sidebar one",
		"    0s",
		"  - ○ feat/sidebar two",
		"    0s",
	]);
});

test("same project name from two roots merges into one block", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "a",
			worktree: makeWorktree({ root: "/work/alpha", name: "alpha", branch: undefined }),
			title: "work",
		}),
		makeRecord({
			pid: 2,
			sessionId: "b",
			worktree: makeWorktree({ root: "/other/alpha", name: "alpha", branch: undefined }),
			title: "other",
		}),
	];
	// both roots resolve to project "alpha"; the full tie falls through to pid asc
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 2",
		"",
		"▌ alpha",
		"  - ○ alpha work",
		"    0s",
		"  - ○ alpha other",
		"    0s",
	]);
});

test("missing root and cwd group under ? and cwd-only uses its basename", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "none", title: "none" }),
		makeRecord({ pid: 2, sessionId: "empty", cwd: "", title: "empty" }),
		makeRecord({ pid: 3, sessionId: "other", cwd: "/srv/other-app", title: "other" }),
	];
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 3",
		"",
		"▌ ?",
		"  - ○ - none",
		"    0s",
		"  - ○ - empty",
		"    0s",
		"",
		"▌ other-app",
		"  - ○ other-app other",
		"    0s",
	]);
});

test("root / keeps a non-empty project name", () => {
	const lines = single(makeRecord({ worktree: makeWorktree({ root: "/", name: "", branch: undefined }), title: "t" }));
	assert.equal(lines[2], "▌ /");
});

test("project name is clipped to the width limit", () => {
	const record = makeRecord({
		worktree: makeWorktree({ root: "/work/aaaaaaaaaaaaaaaaaaaaaaaaa", name: "aaaaaaaaaaaaaaaaaaaaaaaaa" }),
		title: "t",
	});
	const lines = single(record, { width: 10 });
	assert.equal(lines[2], "▌ aaaaaaa…");
	assert.equal(visibleWidth(lines[2]), 10);
});

const MOORE_MAIN = makeWorktree({
	root: "/home/sang/moore",
	name: "moore",
	branch: "main",
	linked: false,
});
const MOORE_LINKED = makeWorktree({
	root: "/home/sang/moore__worktrees/auth-flow",
	name: "auth-flow",
	branch: "feat/auth-flow",
	linked: true,
});
const MOORE_DETACHED = makeWorktree({
	root: "/home/sang/moore__worktrees/cleanup",
	name: "cleanup",
	branch: undefined,
	linked: true,
});

test("main repo and linked worktrees of one project render under a single ▌ header", () => {
	const records = [
		makeRecord({
			pid: 11,
			sessionId: "main-1",
			state: "gen",
			updatedAt: NOW - 3000,
			title: "Main work",
			tmux: TMUX,
			worktree: MOORE_MAIN,
		}),
		makeRecord({
			pid: 12,
			sessionId: "linked-1",
			state: "gen",
			updatedAt: NOW - 2000,
			title: "Linked work",
			tmux: TMUX_102,
			worktree: MOORE_LINKED,
		}),
		makeRecord({
			pid: 13,
			sessionId: "no-branch",
			state: "idle",
			updatedAt: NOW - 1000,
			title: "Detached",
			tmux: TMUX_104,
			worktree: MOORE_DETACHED,
		}),
	];
	const result = renderSidebarLines(records, { now: NOW });
	assert.deepEqual(result.lines, [
		"Pi agents · 3 · 2 running",
		"",
		"▌ moore",
		"  - ○ cleanup Detached",
		"    1s",
		"  - ● feat/auth-flow Linked work",
		"    2s",
		"  - ● main Main work",
		"    3s",
	]);
	assert.equal(result.lines.filter((line) => line.startsWith("▌")).length, 1);
	assert.ok(!result.lines.slice(2).includes(""));
	// the project header belongs to the first agent in the label-asc sorted order
	assert.deepEqual(result.hits, [
		hit(2, TMUX_104, "no-branch"),
		hit(3, TMUX_104, "no-branch"),
		hit(4, TMUX_104, "no-branch"),
		hit(5, TMUX_102, "linked-1"),
		hit(6, TMUX_102, "linked-1"),
		hit(7, TMUX, "main-1"),
		hit(8, TMUX, "main-1"),
	]);
});

test("workmux siblings share one project block", () => {
	const records = [
		makeRecord({
			pid: 2,
			sessionId: "b",
			title: "bee",
			worktree: makeWorktree({ root: "/x/foo__worktrees/b", name: "b", branch: "b" }),
		}),
		makeRecord({
			pid: 1,
			sessionId: "a",
			title: "ay",
			worktree: makeWorktree({ root: "/x/foo__worktrees/a", name: "a", branch: "a" }),
		}),
	];
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 2",
		"",
		"▌ foo",
		"  - ○ a ay",
		"    0s",
		"  - ○ b bee",
		"    0s",
	]);
});

test("worktree root and cwd-only record of the same project share a block", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "wt",
			title: "a",
			worktree: makeWorktree({ root: "/home/sang/moore", name: "moore", branch: "main" }),
		}),
		makeRecord({ pid: 2, sessionId: "cwd", cwd: "/home/sang/moore", title: "b" }),
		makeRecord({
			pid: 3,
			sessionId: "zed",
			title: "c",
			worktree: makeWorktree({ root: "/srv/zed", name: "zed", branch: undefined }),
		}),
	];
	// blocks are still separated by exactly one blank line after merging
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 3",
		"",
		"▌ moore",
		"  - ○ main a",
		"    0s",
		"  - ○ moore b",
		"    0s",
		"",
		"▌ zed",
		"  - ○ zed c",
		"    0s",
	]);
});

// ---------------------------------------------------------------------------
// 7. agent rows: label, title, sorting
// ---------------------------------------------------------------------------

test("agent label precedence is branch → worktree name → project name → -", () => {
	const root = "/w/r";
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "a",
			title: "one",
			updatedAt: NOW - 1000,
			worktree: makeWorktree({ root, name: "wt-name", branch: "br" }),
		}),
		makeRecord({
			pid: 2,
			sessionId: "b",
			title: "two",
			updatedAt: NOW - 2000,
			worktree: makeWorktree({ root, name: "wt-name", branch: "" }),
		}),
		makeRecord({
			pid: 3,
			sessionId: "c",
			title: "three",
			updatedAt: NOW - 3000,
			cwd: "/home/x/cwd-proj",
			worktree: makeWorktree({ root, name: "", branch: undefined }),
		}),
		makeRecord({
			pid: 4,
			sessionId: "d",
			title: "four",
			updatedAt: NOW - 4000,
			worktree: makeWorktree({ root, name: "", branch: undefined }),
		}),
	];
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 4",
		"",
		"▌ r",
		"  - ○ - four",
		"    4s",
		"  - ○ br one",
		"    1s",
		"  - ○ cwd-proj three",
		"    3s",
		"  - ○ wt-name two",
		"    2s",
	]);
});

test("agent title falls back to sessionId.slice(0, 8) and is not truncated", () => {
	const fallback = single(makeRecord({ sessionId: "abcdefgh12345", title: undefined }));
	assert.equal(fallback[3], "  - ○ - abcdefgh");

	const emptyTitle = single(makeRecord({ sessionId: "abcdefgh12345", title: "" }));
	assert.equal(emptyTitle[3], "  - ○ - abcdefgh");

	const longTitle = "A title that is longer than twenty four characters total";
	const lines = single(makeRecord({ sessionId: "s", title: longTitle }));
	assert.equal(lines[3], `  - ○ - ${longTitle}`);
	assert.ok(visibleWidth(lines[3]) > 24);
});

test("agents sort by state priority then updatedAt desc then pid asc", () => {
	const records = [
		makeRecord({ pid: 30, sessionId: "idle30", state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 20, sessionId: "done20", state: "done", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 12, sessionId: "gen12", state: "gen", updatedAt: NOW - 5000 }),
		makeRecord({ pid: 11, sessionId: "gen11", state: "gen", updatedAt: NOW - 5000 }),
		makeRecord({ pid: 13, sessionId: "gen13", state: "gen", updatedAt: NOW - 5000 }),
		makeRecord({ pid: 14, sessionId: "gen14", state: "gen", updatedAt: NOW - 1000 }),
	];
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 6 · 4 running",
		"",
		"▌ ?",
		"  - ● - gen14",
		"    1s",
		"  - ● - gen11",
		"    5s",
		"  - ● - gen12",
		"    5s",
		"  - ● - gen13",
		"    5s",
		"  - ✓ - done20",
		"    1s",
		"  - ○ - idle30",
		"    1s",
	]);
});

test("label asc outranks state priority inside a project", () => {
	const records = [
		makeRecord({
			pid: 2,
			sessionId: "beta",
			state: "gen",
			updatedAt: NOW - 9000,
			title: "gen-beta",
			worktree: makeWorktree({
				root: "/home/sang/moore__worktrees/beta",
				name: "beta",
				branch: undefined,
			}),
		}),
		makeRecord({
			pid: 1,
			sessionId: "alpha",
			state: "idle",
			updatedAt: NOW - 1000,
			title: "idle-alpha",
			worktree: makeWorktree({
				root: "/home/sang/moore__worktrees/alpha",
				name: "alpha",
				branch: undefined,
			}),
		}),
	];
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 2 · 1 running",
		"",
		"▌ moore",
		"  - ○ alpha idle-alpha",
		"    1s",
		"  - ● beta gen-beta",
		"    9s",
	]);
});

test("equal labels fall through to state, updatedAt desc, then pid asc", () => {
	const records = [
		makeRecord({
			pid: 21,
			sessionId: "i21",
			state: "idle",
			updatedAt: NOW - 1000,
			worktree: makeWorktree({ root: "/home/sang/moore__worktrees/c", name: "c", branch: "feat/x" }),
		}),
		makeRecord({
			pid: 23,
			sessionId: "g23",
			state: "gen",
			updatedAt: NOW - 5000,
			worktree: makeWorktree({ root: "/home/sang/moore__worktrees/b", name: "b", branch: "feat/x" }),
		}),
		makeRecord({
			pid: 24,
			sessionId: "g24",
			state: "gen",
			updatedAt: NOW - 1000,
			worktree: makeWorktree({ root: "/home/sang/moore", name: "moore", branch: "feat/x", linked: false }),
		}),
		makeRecord({
			pid: 22,
			sessionId: "g22",
			state: "gen",
			updatedAt: NOW - 5000,
			worktree: makeWorktree({ root: "/home/sang/moore__worktrees/a", name: "a", branch: "feat/x" }),
		}),
	];
	assert.deepEqual(renderSidebarLines(records, { now: NOW }).lines, [
		"Pi agents · 4 · 3 running",
		"",
		"▌ moore",
		"  - ● feat/x g24",
		"    1s",
		"  - ● feat/x g22",
		"    5s",
		"  - ● feat/x g23",
		"    5s",
		"  - ○ feat/x i21",
		"    1s",
	]);
});

test("future updatedAt clamps the agent duration to 0s", () => {
	const lines = single(makeRecord({ updatedAt: NOW + 5000 }));
	assert.equal(lines[4], "    0s");
});

// ---------------------------------------------------------------------------
// 8. agent detail formatting
// ---------------------------------------------------------------------------

test("agent detail renders tokens, percent, and duration with omission rules", () => {
	const both = makeRecord({
		updatedAt: NOW - 12_000,
		usage: makeUsage({ total: 12_300 }),
		context: makeContext({ percent: 41.6 }),
	});
	assert.equal(single(both)[4], "    12.3k token (42%) · 12s");

	const usageOnly = makeRecord({
		updatedAt: NOW - 12_000,
		usage: makeUsage({ total: 12_300 }),
	});
	assert.equal(single(usageOnly)[4], "    12.3k token · 12s");

	const contextOnly = makeRecord({
		updatedAt: NOW - 12_000,
		context: makeContext({ percent: 42 }),
	});
	assert.equal(single(contextOnly)[4], "    12s");

	const neither = makeRecord({ updatedAt: NOW - 12_000 });
	assert.equal(single(neither)[4], "    12s");

	const zeroTotal = makeRecord({
		updatedAt: NOW - 12_000,
		usage: makeUsage({ total: 0 }),
	});
	assert.equal(single(zeroTotal)[4], "    0 token · 12s");
});

test("percent rounds half up and is never clamped", () => {
	const cases: Array<[number, string]> = [
		[0, "0"],
		[41.5, "42"],
		[41.6, "42"],
		[79.4, "79"],
		[79.5, "80"],
		[80, "80"],
		[99.9, "100"],
		[103.4, "103"],
	];
	for (const [percent, expected] of cases) {
		const lines = single(
			makeRecord({
				updatedAt: NOW - 1000,
				usage: makeUsage({ total: 1000 }),
				context: makeContext({ percent }),
			}),
		);
		assert.equal(lines[4], `    1k token (${expected}%) · 1s`, `percent ${percent}`);
	}
});

// ---------------------------------------------------------------------------
// 9. subagent rows
// ---------------------------------------------------------------------------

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
	const lines = single(
		makeRecord({ title: "agent", subagents }),
		{ maxSubagents: 20 },
	);
	assert.equal(lines[0], "Pi agents · 1");
	assert.equal(lines[2], "▌ ?");
	assert.equal(lines[3], "  - ○ - agent");
	for (let index = 0; index < cases.length; index += 1) {
		const [status, glyph] = cases[index];
		assert.equal(lines[5 + index * 2], `    - ${glyph} t d`, `status ${status}`);
		assert.equal(lines[6 + index * 2], "      2s", `status ${status} detail`);
	}
});

test("subagent header indents by depth clamped to 1..3 and detail is indent + 2", () => {
	const depths: Array<number> = [1, 2, 3, 4, 0, Number.NaN];
	const subagents = depths.map((depth, index) =>
		makeSubagent({
			id: `s${index}`,
			type: "explore",
			description: `d${index}`,
			status: "completed",
			depth,
			startedAt: NOW - 1000,
			durationMs: 1000,
		}),
	);
	const lines = single(makeRecord({ title: "agent", subagents }), { maxSubagents: 20 });
	const expectedHeaders = [
		"    - ✓ explore d0",
		"      - ✓ explore d1",
		"        - ✓ explore d2",
		"        - ✓ explore d3",
		"    - ✓ explore d4",
		"    - ✓ explore d5",
	];
	const expectedDetails = [
		"      1s",
		"        1s",
		"          1s",
		"          1s",
		"      1s",
		"      1s",
	];
	for (let index = 0; index < depths.length; index += 1) {
		assert.equal(lines[5 + index * 2], expectedHeaders[index], `header ${index}`);
		assert.equal(lines[6 + index * 2], expectedDetails[index], `detail ${index}`);
	}
});

test("subagent description collapses whitespace and falls back to type", () => {
	const subagents = [
		makeSubagent({ id: "a", type: "explore", description: "  scan\n\tsidebar   now  ", status: "completed", durationMs: 1000, startedAt: NOW - 5000 }),
		makeSubagent({ id: "b", type: "plan", description: "", status: "completed", durationMs: 1000, startedAt: NOW - 4000 }),
		makeSubagent({ id: "c", type: "review", description: " \n\t ", status: "completed", durationMs: 1000, startedAt: NOW - 3000 }),
	];
	const lines = single(makeRecord({ title: "agent", subagents }), { maxSubagents: 20 });
	assert.equal(lines[5], "    - ✓ explore scan sidebar now");
	assert.equal(lines[7], "    - ✓ plan plan");
	assert.equal(lines[9], "    - ✓ review review");
});

test("subagent type is used as-is without truncation", () => {
	const longType = "supercalifragilistic";
	const subagents = [
		makeSubagent({ id: "a", type: longType, description: "d", status: "completed", durationMs: 1000 }),
	];
	const lines = single(makeRecord({ title: "agent", subagents }));
	assert.equal(lines[5], `    - ✓ ${longType} d`);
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
	];
	for (const [status, startedAt, durationMs, expected] of cases) {
		const lines = single(
			makeRecord({
				title: "agent",
				subagents: [makeSubagent({ id: "s", status, startedAt, durationMs })],
			}),
		);
		assert.equal(lines[6], `      ${expected}`, `status ${status}`);
	}
});

test("subagent detail omits tokens when missing and renders zero tokens", () => {
	const missing = single(
		makeRecord({ title: "agent", subagents: [makeSubagent({ id: "s", status: "completed", durationMs: 5000 })] }),
	);
	assert.equal(missing[6], "      5s");

	const zero = single(
		makeRecord({
			title: "agent",
			subagents: [makeSubagent({ id: "s", status: "completed", durationMs: 5000, tokens: 0 })],
		}),
	);
	assert.equal(zero[6], "      0 token · 5s");

	const rich = single(
		makeRecord({
			title: "agent",
			subagents: [makeSubagent({ id: "s", status: "completed", durationMs: 5000, tokens: 12_300 })],
		}),
	);
	assert.equal(rich[6], "      12.3k token · 5s");

	const nan = single(
		makeRecord({
			title: "agent",
			subagents: [makeSubagent({ id: "s", status: "completed", durationMs: 5000, tokens: Number.NaN })],
		}),
	);
	assert.equal(nan[6], "      5s");
});

test("subagents sort by startedAt asc then id asc regardless of input order", () => {
	const subagents = [
		makeSubagent({ id: "b", description: "second", status: "completed", durationMs: 1000, startedAt: NOW - 1000 }),
		makeSubagent({ id: "c", description: "first-by-id", status: "completed", durationMs: 1000, startedAt: NOW - 5000 }),
		makeSubagent({ id: "a", description: "earliest", status: "completed", durationMs: 1000, startedAt: NOW - 5000 }),
	];
	const lines = single(makeRecord({ title: "agent", subagents }));
	assert.equal(lines[5], "    - ✓ explore earliest");
	assert.equal(lines[7], "    - ✓ explore first-by-id");
	assert.equal(lines[9], "    - ✓ explore second");
});

test("records without subagents emit no subagent or more rows", () => {
	const result = renderSidebarLines(
		[
			makeRecord({ pid: 1, sessionId: "nosubs" }),
			makeRecord({ pid: 2, sessionId: "emptysubs", subagents: [] }),
		],
		{ now: NOW },
	);
	assert.ok(!result.lines.join("\n").includes("more"));
	assert.deepEqual(result.lines, [
		"Pi agents · 2",
		"",
		"▌ ?",
		"  - ○ - nosubs",
		"    0s",
		"  - ○ - emptysub",
		"    0s",
	]);
});

// ---------------------------------------------------------------------------
// 10. maxSubagents
// ---------------------------------------------------------------------------

test("maxSubagents defaults to 8 rows per agent with a more line", () => {
	const subagents = Array.from({ length: 9 }, (_, index) =>
		makeSubagent({
			id: `s${index}`,
			type: "explore",
			description: `task ${index}`,
			status: "completed",
			durationMs: 1000,
			startedAt: NOW - 1000 + index,
		}),
	);
	const lines = single(makeRecord({ title: "agent", subagents }));
	assert.equal(lines.length, 22);
	assert.equal(lines[5], "    - ✓ explore task 0");
	assert.equal(lines[19], "    - ✓ explore task 7");
	assert.equal(lines[20], "      1s");
	assert.equal(lines[21], "      … +1 more");
});

test("maxSubagents caps shown subagents and reports the hidden count", () => {
	const subagents = Array.from({ length: 4 }, (_, index) =>
		makeSubagent({
			id: `s${index}`,
			type: "explore",
			description: `task ${index}`,
			status: "completed",
			durationMs: 1000,
			startedAt: NOW - 1000 + index,
		}),
	);
	const record = makeRecord({ title: "agent", subagents });

	assert.deepEqual(single(record, { maxSubagents: 2 }), [
		"Pi agents · 1",
		"",
		"▌ ?",
		"  - ○ - agent",
		"    0s",
		"    - ✓ explore task 0",
		"      1s",
		"    - ✓ explore task 1",
		"      1s",
		"      … +2 more",
	]);

	assert.deepEqual(single(record, { maxSubagents: 0 }), [
		"Pi agents · 1",
		"",
		"▌ ?",
		"  - ○ - agent",
		"    0s",
		"      … +4 more",
	]);
});

test("more line stays at indent 6 even for deep subagents", () => {
	const subagents = [
		makeSubagent({ id: "a", description: "one", status: "completed", depth: 2, durationMs: 1000, startedAt: NOW - 2000 }),
		makeSubagent({ id: "b", description: "two", status: "completed", depth: 2, durationMs: 1000, startedAt: NOW - 1000 }),
	];
	const lines = single(makeRecord({ title: "agent", subagents }), { maxSubagents: 1 });
	assert.equal(lines[5], "      - ✓ explore one");
	assert.equal(lines[6], "        1s");
	assert.equal(lines[7], "      … +1 more");
});

// ---------------------------------------------------------------------------
// 11. width clipping
// ---------------------------------------------------------------------------

function clippingFixture(): ProcessStatusRecord[] {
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
		}),
	];
}

test("every line fits the requested width for 20, 40, and 80 columns", () => {
	const records = clippingFixture();
	const baseCount = renderSidebarLines(records, { now: NOW }).lines.length;
	for (const width of [20, 40, 80]) {
		for (const color of [false, true]) {
			const result = renderSidebarLines(records, { now: NOW, width, color });
			assert.equal(result.lines.length, baseCount, `line count stable at width ${width}`);
			for (const line of result.lines) {
				assert.ok(
					visibleWidth(line) <= width,
					`width ${width} color ${color}: ${JSON.stringify(line)} is ${visibleWidth(line)} wide`,
				);
				assert.ok(!stripAnsi(line).includes("\x1b"), `no dangling escape: ${JSON.stringify(line)}`);
				if (!color) assert.ok(!line.includes("\x1b"), `no escapes when color false: ${JSON.stringify(line)}`);
			}
		}
	}
});

test("default width is 80 and clips long lines with a trailing ellipsis", () => {
	const records = clippingFixture();
	const implicit = renderSidebarLines(records, { now: NOW }).lines;
	const explicit = renderSidebarLines(records, { now: NOW, width: 80 }).lines;
	assert.deepEqual(implicit, explicit);
	assert.ok(implicit.some((line) => line.endsWith("…")));
	for (const line of implicit) assert.ok(visibleWidth(line) <= 80);
});

test("clipping a plain line truncates at width - 1 visible characters plus …", () => {
	const record = makeRecord({
		pid: 1,
		sessionId: "abcdef0123456789",
		state: "idle",
		updatedAt: NOW,
		title: "A very long title that clips",
	});
	assert.deepEqual(single(record, { width: 20 }), [
		"Pi agents · 1",
		"",
		"▌ ?",
		"  - ○ - A very long…",
		"    0s",
	]);
});

test("clipping a colored line keeps valid SGR and ends with …\\x1b[0m", () => {
	const record = makeRecord({
		pid: 1,
		sessionId: "abcdef0123456789",
		state: "gen",
		updatedAt: NOW,
		title: "A very long title that clips",
		worktree: makeWorktree({
			root: "/work/repo__worktrees/fix",
			name: "fix",
			branch: "feat/sidebar",
		}),
	});
	const lines = single(record, { width: 20, color: true });
	for (const line of lines) {
		assert.ok(visibleWidth(line) <= 20, `${JSON.stringify(line)} too wide`);
		assert.ok(!stripAnsi(line).includes("\x1b"), `dangling escape: ${JSON.stringify(line)}`);
		if (line.includes("\x1b")) assert.ok(line.endsWith(RESET), `unterminated color: ${JSON.stringify(line)}`);
	}
	const header = lines[3];
	assert.equal(stripAnsi(header), "  - ● feat/sidebar…");
	assert.ok(header.endsWith(`…${RESET}`));
});

test("width 1 yields ellipses and width 0 yields empty lines", () => {
	const record = makeRecord({ pid: 1, sessionId: "abcdef0123456789", updatedAt: NOW });
	assert.deepEqual(single(record, { width: 1 }), ["…", "", "…", "…", "…"]);
	assert.deepEqual(single(record, { width: 0 }), ["", "", "", "", ""]);
});

test("non-finite width falls back to 80", () => {
	const records = clippingFixture();
	const fallback = renderSidebarLines(records, { now: NOW, width: 80 }).lines;
	assert.deepEqual(renderSidebarLines(records, { now: NOW, width: Number.NaN }).lines, fallback);
	assert.deepEqual(
		renderSidebarLines(records, { now: NOW, width: Number.POSITIVE_INFINITY }).lines,
		fallback,
	);
});

// ---------------------------------------------------------------------------
// 12. hits
// ---------------------------------------------------------------------------

test("tmux-less records produce no hits at all", () => {
	const result = renderSidebarLines(
		[makeRecord({ pid: 7, title: "agent", subagents: [makeSubagent({ id: "s", status: "completed", durationMs: 1000 })] })],
		{ now: NOW },
	);
	assert.deepEqual(result.hits, []);
});

test("hits point at the first sorted agent's tmux for the project header", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "idle-first-pid",
			state: "idle",
			updatedAt: NOW - 1000,
			tmux: { ...TMUX, paneId: "%1" },
			worktree: makeWorktree(),
		}),
		makeRecord({
			pid: 2,
			sessionId: "gen-second-pid",
			state: "gen",
			updatedAt: NOW - 9000,
			tmux: { ...TMUX, paneId: "%2" },
			worktree: makeWorktree(),
		}),
	];
	const result = renderSidebarLines(records, { now: NOW });
	// rows: 0 header, 1 "", 2 project, 3-4 gen agent, 5-6 idle agent
	assert.deepEqual(result.hits, [
		hit(2, { ...TMUX, paneId: "%2" }, "gen-second-pid"),
		hit(3, { ...TMUX, paneId: "%2" }, "gen-second-pid"),
		hit(4, { ...TMUX, paneId: "%2" }, "gen-second-pid"),
		hit(5, { ...TMUX, paneId: "%1" }, "idle-first-pid"),
		hit(6, { ...TMUX, paneId: "%1" }, "idle-first-pid"),
	]);
});

test("more lines and empty rows carry no hit and hits are sorted by row", () => {
	const subagents = Array.from({ length: 3 }, (_, index) =>
		makeSubagent({ id: `s${index}`, status: "completed", durationMs: 1000, startedAt: NOW - 1000 + index }),
	);
	const result = renderSidebarLines(
		[makeRecord({ pid: 5, sessionId: "agent-5", title: "agent", tmux: TMUX, subagents })],
		{ now: NOW, maxSubagents: 1 },
	);
	// rows: 0 header, 1 "", 2 project, 3 agent header, 4 agent detail, 5 sub header, 6 sub detail, 7 more
	assert.deepEqual(result.hits, [
		hit(2, TMUX, "agent-5"),
		hit(3, TMUX, "agent-5"),
		hit(4, TMUX, "agent-5"),
		hit(5, TMUX, "agent-5"),
		hit(6, TMUX, "agent-5"),
	]);
	for (let index = 1; index < result.hits.length; index += 1) {
		assert.ok(result.hits[index - 1].row < result.hits[index].row);
	}
});

test("agentId falls back to String(pid) when sessionId is empty", () => {
	const result = renderSidebarLines(
		[makeRecord({ pid: 77, sessionId: "", tmux: TMUX, title: "t" })],
		{ now: NOW },
	);
	assert.deepEqual(result.hits, [
		hit(2, TMUX, "77"),
		hit(3, TMUX, "77"),
		hit(4, TMUX, "77"),
	]);
});

test("hit rows index the clipped lines", () => {
	const result = renderSidebarLines(clippingFixture(), { now: NOW, width: 20, color: true });
	assert.ok(result.hits.length > 0);
	for (const entry of result.hits) {
		assert.ok(entry.row >= 0 && entry.row < result.lines.length);
		const raw = result.lines[entry.row];
		const text = stripAnsi(raw);
		assert.ok(visibleWidth(raw) <= 20, `hit row ${entry.row} exceeds width`);
		assert.notEqual(text, "");
		assert.ok(!text.startsWith("Pi agents"), "header row must not be clickable");
		assert.ok(!text.includes("… +"), "more row must not be clickable");
	}
	assert.deepEqual(renderSidebarLines([], { now: NOW }).hits, []);
});

test("windowId and serverId are copied verbatim from tmux", () => {
	const tmux: TmuxLocation = { serverId: "/tmp/tmux-0/sock,42", windowId: "@17", paneId: "%99" };
	const result = renderSidebarLines([makeRecord({ pid: 1, sessionId: "s", tmux })], { now: NOW });
	assert.equal(result.hits[0].serverId, tmux.serverId);
	assert.equal(result.hits[0].windowId, tmux.windowId);
	assert.equal(result.hits[0].paneId, tmux.paneId);
});

// ---------------------------------------------------------------------------
// 13. color: false emits zero escapes
// ---------------------------------------------------------------------------

test("color: false (default and explicit) emits no escape bytes anywhere", () => {
	const records = clippingFixture();
	for (const width of [20, 80]) {
		for (const options of [{ width }, { width, color: false }] as SidebarRenderOptions[]) {
			const result = renderSidebarLines(records, { now: NOW, ...options });
			assert.ok(!result.lines.join("\n").includes("\x1b"));
		}
	}
});

// ---------------------------------------------------------------------------
// 14. renderSidebar wrapper + v1 filters
// ---------------------------------------------------------------------------

test("renderSidebar is a thin wrapper over renderSidebarLines(...).lines", () => {
	const records = richFixture();
	const options: SidebarRenderOptions = { now: NOW, currentWindowId: "@3" };
	assert.deepEqual(renderSidebar(records, options), renderSidebarLines(records, options).lines);

	const coloredOptions: SidebarRenderOptions = { now: NOW, color: true, width: 40 };
	assert.deepEqual(renderSidebar(records, coloredOptions), renderSidebarLines(records, coloredOptions).lines);
});

test("serverId filter keeps matching records and drops tmux-less ones", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "keep-1", tmux: TMUX }),
		makeRecord({
			pid: 2,
			sessionId: "drop-2",
			tmux: { ...TMUX, serverId: "/tmp/tmux-1000/other,9" },
		}),
		makeRecord({ pid: 3, sessionId: "keep-3", tmux: TMUX }),
		makeRecord({ pid: 4, sessionId: "drop-4" }),
	];
	const lines = renderSidebar(records, { now: NOW, serverId: TMUX.serverId });
	assert.equal(lines[0], "Pi agents · 2");
	const joined = lines.join("\n");
	assert.ok(joined.includes("keep-1"));
	assert.ok(joined.includes("keep-3"));
	assert.ok(!joined.includes("drop-2"));
	assert.ok(!joined.includes("drop-4"));
});

test("allSessions: false keeps only records in currentWindowId", () => {
	const records = [
		makeRecord({ pid: 1, sessionId: "here", tmux: TMUX }),
		makeRecord({
			pid: 2,
			sessionId: "other",
			tmux: { ...TMUX, windowId: "@9", paneId: "%1" },
		}),
		makeRecord({ pid: 3, sessionId: "notmux" }),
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

	const noWindow = renderSidebar(records, { now: NOW, allSessions: false });
	assert.deepEqual(noWindow, ["Pi agents · 0", "", "no active agents"]);
});

// ---------------------------------------------------------------------------
// 15. determinism, non-mutation, option defaults
// ---------------------------------------------------------------------------

test("renderer is deterministic and never mutates its input", () => {
	const subagents = [
		makeSubagent({ id: "s2", description: "second", status: "completed", durationMs: 1000, startedAt: NOW - 1000 }),
		makeSubagent({ id: "s1", description: "first", status: "completed", durationMs: 2000, startedAt: NOW - 2000 }),
	];
	const records = [
		makeRecord({ pid: 9, sessionId: "b", state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 4, sessionId: "a", state: "gen", updatedAt: NOW - 2000, subagents }),
	];
	const snapshot = JSON.stringify(records);
	const first = renderSidebarLines(records, { now: NOW });
	const second = renderSidebarLines(records, { now: NOW });
	assert.deepEqual(first, second);
	assert.equal(JSON.stringify(records), snapshot);
	assert.equal(records[0].pid, 9);
	assert.deepEqual(
		records[1].subagents?.map((subagent) => subagent.id),
		["s2", "s1"],
	);
});

test("options.now defaults to Date.now() without throwing", () => {
	const result = renderSidebarLines([makeRecord({ pid: 1, updatedAt: Date.now() })]);
	assert.equal(result.lines[0], "Pi agents · 1");
	assert.equal(result.lines[2], "▌ ?");
	assert.equal(result.lines[3], "  - ○ - abcdef01");
	assert.equal(result.lines[4], "    0s");
});

test("options omitted entirely is equivalent to passing an empty options object", () => {
	const records = richFixture();
	const a = renderSidebarLines(records, { now: NOW });
	const b = renderSidebarLines(records, { now: NOW, allSessions: true, color: false, maxSubagents: 8, width: 80 });
	assert.deepEqual(a.lines, b.lines);
	assert.deepEqual(a.hits, b.hits);
});
