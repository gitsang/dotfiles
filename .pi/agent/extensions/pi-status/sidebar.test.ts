import assert from "node:assert/strict";
import test from "node:test";
import { formatDuration, formatTokens, renderSidebar } from "./sidebar.ts";
import type { ProcessStatusRecord, SubagentSnapshot, TmuxLocation, WorktreeInfo } from "./store.ts";

const NOW = 1_700_000_000_000;
const TMUX: TmuxLocation = {
	serverId: "/tmp/tmux-1000/default,1",
	windowId: "@3",
	paneId: "%5",
};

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

test("empty store renders the empty layout without a blank line", () => {
	assert.deepEqual(renderSidebar([], { now: NOW }), ["Pi agents · 0", "no active agents"]);
});

test("store emptied by serverId filter renders the empty layout", () => {
	const records = [makeRecord({ pid: 1, tmux: TMUX })];
	assert.deepEqual(renderSidebar(records, { now: NOW, serverId: "other-server" }), [
		"Pi agents · 0",
		"no active agents",
	]);
});

test("header counts records and running gen agents", () => {
	const idleOnly = [
		makeRecord({ pid: 1, state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, state: "done", updatedAt: NOW - 1000 }),
	];
	const idleLines = renderSidebar(idleOnly, { now: NOW });
	assert.equal(idleLines[0], "Pi agents · 2");
	assert.equal(idleLines[1], "");

	const mixed = [
		makeRecord({ pid: 1, state: "gen", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 2, state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 3, state: "done", updatedAt: NOW - 1000 }),
	];
	const mixedLines = renderSidebar(mixed, { now: NOW });
	assert.equal(mixedLines[0], "Pi agents · 3 · 1 running");
});

test("golden full render matches the contract line format exactly", () => {
	const worktree = makeWorktree();
	const records: ProcessStatusRecord[] = [
		// Group ? (neither worktree nor cwd)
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
			title: "Refactoring sidebar renderer with tests",
			tmux: TMUX,
			worktree,
			subagents: [
				makeSubagent({
					id: "s1",
					type: "explore",
					description: "scan sidebar.ts",
					status: "running",
					startedAt: NOW - 12_000,
					tokens: 12_300,
				}),
				makeSubagent({
					id: "s2",
					type: "general",
					description: "write tests\nwith\ttabs",
					status: "completed",
					durationMs: 3_720_000,
				}),
				makeSubagent({
					id: "s3",
					type: "supercalifragilistic",
					description: "a".repeat(50),
					status: "weird",
					durationMs: 60_000,
					tokens: 812,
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
			tmux: { ...TMUX, windowId: "@9", paneId: "%1" },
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
			tmux: { ...TMUX, paneId: "%9" },
			worktree,
		}),
		// Group project-alpha (cwd only, no branch)
		makeRecord({
			pid: 201,
			sessionId: "sess-e-1234567",
			state: "idle",
			updatedAt: NOW - 60_000,
			title: "Alpha idle",
			cwd: "/home/sang/project-alpha",
			tmux: { ...TMUX, windowId: "@9", paneId: "%2" },
		}),
	];

	assert.deepEqual(renderSidebar(records, { now: NOW, currentWindowId: "@3" }), [
		"Pi agents · 6 · 2 running",
		"",
		"▌ ?",
		"  ✓ done cafebabe 1s -",
		"▌ fix-sidebar  feat/sidebar",
		"  ● gen sess-b-9 5s @9/%1",
		"  ● gen Refactoring sidebar ren… 12s @3/%5*",
		"    ↳ ● explore scan sidebar.ts 12s 12.3k",
		"    ↳ ✓ general write tests with tabs 1h2m",
		`    ↳ · supercalifr… ${"a".repeat(39)}… 1m 812`,
		"    ↳ ○ plan queued task 3s",
		"  ✓ done Done task 3m -",
		"  ○ idle Idle one 1h2m @3/%9*",
		"▌ project-alpha",
		"  ○ idle Alpha idle 1m @9/%2",
	]);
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
	const lines = renderSidebar(records, { now: NOW });
	assert.deepEqual(lines, [
		"Pi agents · 6 · 4 running",
		"",
		"▌ ?",
		"  ● gen gen14 1s -",
		"  ● gen gen11 5s -",
		"  ● gen gen12 5s -",
		"  ● gen gen13 5s -",
		"  ✓ done done20 1s -",
		"  ○ idle idle30 1s -",
	]);
});

test("maxSubagents truncates subagent rows with a more line", () => {
	const subagents = Array.from({ length: 4 }, (_, index) =>
		makeSubagent({
			id: `s${index}`,
			type: "explore",
			description: `task ${index}`,
			status: "completed",
			durationMs: 1000,
		}),
	);
	const records = [makeRecord({ pid: 1, title: "agent", subagents })];

	const limited = renderSidebar(records, { now: NOW, maxSubagents: 2 });
	assert.deepEqual(limited, [
		"Pi agents · 1",
		"",
		"▌ ?",
		"  ○ idle agent 0s -",
		"    ↳ ✓ explore task 0 1s",
		"    ↳ ✓ explore task 1 1s",
		"    … +2 more",
	]);

	const none = renderSidebar(records, { now: NOW, maxSubagents: 0 });
	assert.deepEqual(none, ["Pi agents · 1", "", "▌ ?", "  ○ idle agent 0s -", "    … +4 more"]);
});

test("maxSubagents defaults to 8 rows per agent", () => {
	const subagents = Array.from({ length: 9 }, (_, index) =>
		makeSubagent({
			id: `s${index}`,
			type: "explore",
			description: `task ${index}`,
			status: "completed",
			durationMs: 1000,
		}),
	);
	const lines = renderSidebar([makeRecord({ pid: 1, title: "agent", subagents })], { now: NOW });
	assert.equal(lines.length, 13);
	assert.equal(lines[4], "    ↳ ✓ explore task 0 1s");
	assert.equal(lines[11], "    ↳ ✓ explore task 7 1s");
	assert.equal(lines[12], "    … +1 more");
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
	assert.ok(lines.includes("  ○ idle keep-1 0s @3/%5"));
	assert.ok(lines.includes("  ○ idle keep-3 0s @3/%5"));
	assert.ok(!lines.join("\n").includes("drop-2"));
	assert.ok(!lines.join("\n").includes("drop-4"));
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
	assert.deepEqual(noWindow, ["Pi agents · 0", "no active agents"]);
});

test("currentWindowId absent leaves every pane unstarred", () => {
	const lines = renderSidebar([makeRecord({ pid: 1, tmux: TMUX })], { now: NOW });
	assert.equal(lines[3], "  ○ idle abcdef01 0s @3/%5");
	assert.ok(!lines.some((line) => line.includes("*")));

	const starred = renderSidebar([makeRecord({ pid: 1, tmux: TMUX })], {
		now: NOW,
		currentWindowId: "@3",
	});
	assert.equal(starred[3], "  ○ idle abcdef01 0s @3/%5*");
});

test("color: true colors state words and group headers; color: false emits no escapes", () => {
	const records = [
		makeRecord({
			pid: 1,
			sessionId: "gen-1",
			state: "gen",
			tmux: TMUX,
			subagents: [makeSubagent({ status: "running", startedAt: NOW - 1000 })],
		}),
		makeRecord({ pid: 2, sessionId: "done-2", state: "done" }),
		makeRecord({ pid: 3, sessionId: "idle-3", state: "idle" }),
	];

	const plain = renderSidebar(records, { now: NOW, currentWindowId: "@3" });
	assert.ok(!plain.join("\n").includes("\x1b"));
	assert.ok(!renderSidebar(records, { now: NOW, color: false }).join("\n").includes("\x1b"));

	const colored = renderSidebar(records, { now: NOW, currentWindowId: "@3", color: true });
	const joined = colored.join("\n");
	assert.ok(joined.includes("\x1b[36m"));
	assert.ok(joined.includes("\x1b[32m"));
	assert.ok(joined.includes("\x1b[2m"));
	assert.ok(joined.includes("\x1b[1m"));
	assert.ok(joined.includes("\x1b[0m"));
	assert.equal(colored[2], "\x1b[1m▌ ?\x1b[0m");
	assert.equal(colored[3], "  ● \x1b[36mgen\x1b[0m gen-1 0s @3/%5*");
	assert.ok(colored[4].startsWith("    ↳ ● explore"));
	assert.ok(!colored[4].includes("\x1b"));
	assert.equal(colored[5], "  ✓ \x1b[32mdone\x1b[0m done-2 0s -");
	assert.equal(colored[6], "  ○ \x1b[2midle\x1b[0m idle-3 0s -");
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
			startedAt: NOW - 2000,
			durationMs: 2000,
		}),
	);
	const lines = renderSidebar([makeRecord({ pid: 1, subagents })], { now: NOW, maxSubagents: 20 });
	const rows = lines.filter((line) => line.startsWith("    ↳"));
	assert.equal(rows.length, cases.length);
	for (let index = 0; index < cases.length; index += 1) {
		const [status, glyph] = cases[index];
		assert.equal(rows[index], `    ↳ ${glyph} t d 2s`, `status ${status}`);
	}
});

test("records without subagents or with an empty array emit no subagent rows", () => {
	const lines = renderSidebar(
		[
			makeRecord({ pid: 1, sessionId: "nosubs" }),
			makeRecord({ pid: 2, sessionId: "emptysubs", subagents: [] }),
		],
		{ now: NOW },
	);
	assert.ok(!lines.join("\n").includes("↳"));
	assert.ok(!lines.join("\n").includes("more"));
	assert.deepEqual(lines, [
		"Pi agents · 2",
		"",
		"▌ ?",
		"  ○ idle nosubs 0s -",
		"  ○ idle emptysub 0s -",
	]);
});

test("renderer does not mutate its input and is deterministic", () => {
	const subagents = [
		makeSubagent({ id: "s2", description: "second", status: "completed", durationMs: 1000 }),
		makeSubagent({ id: "s1", description: "first", status: "completed", durationMs: 2000 }),
	];
	const records = [
		makeRecord({ pid: 9, sessionId: "b", state: "idle", updatedAt: NOW - 1000 }),
		makeRecord({ pid: 4, sessionId: "a", state: "gen", updatedAt: NOW - 2000, subagents }),
	];
	const snapshot = JSON.stringify(records);
	const first = renderSidebar(records, { now: NOW });
	const second = renderSidebar(records, { now: NOW });
	assert.deepEqual(first, second);
	assert.equal(JSON.stringify(records), snapshot);
	assert.equal(records[0].pid, 9);
	assert.deepEqual(
		records[1].subagents?.map((subagent) => subagent.id),
		["s2", "s1"],
	);
});

test("options.now defaults to Date.now() without throwing", () => {
	const lines = renderSidebar([makeRecord({ pid: 1, updatedAt: Date.now() })]);
	assert.equal(lines[0], "Pi agents · 1");
	assert.equal(lines[2], "▌ ?");
	assert.equal(lines[3], "  ○ idle abcdef01 0s -");
});
