import assert from "node:assert/strict";
import test from "node:test";
import { LEAD_GROUP_LABEL } from "../lead.ts";
import { WEB_CARD_VERSION, type WebCard } from "../../pi-status/web-card.ts";
import type { CardSnapshot, ProcessStatusRecord } from "../../pi-status/store.ts";
import { renderSidebarLogicalFrame } from "../sidebar.ts";
import {
	EMPTY_TREE_STATE,
	FLAT_LIST_KEY,
	LEAD_GROUP_KEY,
	MAX_COLLAPSED_GROUPS,
	SIDEBAR_TREE_STORAGE_KEY,
	agentIsLead,
	agentSortTime,
	agentRenderState,
	cardTitle,
	compareAgentsByRecency,
	flatAgentsGroup,
	isGroupCollapsed,
	leadAgentsGroup,
	parseTreeState,
	readTreeState,
	serializeTreeState,
	sidebarSections,
	splitLeadAgents,
	subagentDepth,
	subagentRowIndent,
	toggleGroupCollapsed,
	writeTreeState,
	type TreeAgentLike,
	type TreeStorage,
} from "./tree.ts";

const NOW = 1_700_000_000_000;

class MemoryStorage implements TreeStorage {
	readonly data = new Map<string, string>();
	failWrites = false;
	getItem(key: string): string | null {
		return this.data.has(key) ? this.data.get(key)! : null;
	}
	setItem(key: string, value: string): void {
		if (this.failWrites) throw new Error("QuotaExceededError");
		this.data.set(key, value);
	}
	removeItem(key: string): void {
		if (this.failWrites) throw new Error("QuotaExceededError");
		this.data.delete(key);
	}
}

function agent(agentId: string, extra: Partial<TreeAgentLike> = {}): TreeAgentLike {
	return { agentId, state: "idle", pid: 1, updatedAt: NOW, ...extra };
}

/** Agent whose structured card carries a `lead` item (the generic lead slot). */
function leadAgent(agentId: string, extra: Partial<TreeAgentLike> = {}): TreeAgentLike {
	return agent(agentId, {
		card: { lines: [{ left: [{ lead: true, text: "pi-bot:admin" }] }] },
		...extra,
	});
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

function record(overrides: Partial<ProcessStatusRecord> = {}): ProcessStatusRecord {
	return {
		version: 1,
		pid: 100,
		sessionId: "session",
		state: "idle",
		updatedAt: NOW,
		...overrides,
	};
}

/** A card snapshot: `tag` as its single terminal line, `web` as its structured model. */
function cardWithWeb(tag: string, web?: WebCard): CardSnapshot {
	return { width: 56, lines: [tag], ...(web !== undefined ? { web } : {}) };
}

/** The web frame's view of a store record — what `server.ts` publishes per agent. */
function webAgentFromRecord(source: ProcessStatusRecord): TreeAgentLike {
	return {
		agentId: source.sessionId.length > 0 ? source.sessionId : String(source.pid),
		pid: source.pid,
		state: source.state,
		updatedAt: source.updatedAt,
		...(source.lastDoneAt !== undefined ? { lastDoneAt: source.lastDoneAt } : {}),
		...(source.cwd !== undefined ? { cwd: source.cwd } : {}),
		card: source.card?.web,
	};
}

// ---------------------------------------------------------------------------
// ordering (the same rule as the tmux sidebar's compareCardsByUpdatedAt)
// ---------------------------------------------------------------------------

test("agentSortTime: lastDoneAt wins, gen without lastDoneAt is pinned to 0", () => {
	assert.equal(agentSortTime(agent("a", { lastDoneAt: NOW - 5, updatedAt: NOW - 1 })), NOW - 5);
	// a running agent has no lastDoneAt: its moving updatedAt must never order it
	assert.equal(agentSortTime(agent("b", { state: "gen", updatedAt: NOW })), 0);
	assert.equal(agentSortTime(agent("c", { state: "done", updatedAt: NOW - 7 })), NOW - 7);
	assert.equal(agentSortTime(agent("d", { state: "idle", updatedAt: NOW - 9 })), NOW - 9);
	// unusable timestamps read as 0 instead of poisoning the sort with NaN
	assert.equal(agentSortTime({ agentId: "e", state: "idle" }), 0);
	assert.equal(agentSortTime({ agentId: "f", state: "idle", updatedAt: Number.NaN }), 0);
});

test("compareAgentsByRecency: most recent first, then state priority, then pid", () => {
	const sorted = [
		agent("mid", { lastDoneAt: NOW - 5000, pid: 1 }),
		agent("new", { lastDoneAt: NOW - 1000, pid: 9 }),
		agent("old", { lastDoneAt: NOW - 9000, pid: 2 }),
	].sort(compareAgentsByRecency);
	assert.deepEqual(sorted.map((entry) => entry.agentId), ["new", "mid", "old"]);

	// same recency -> gen, done, idle (never updatedAt, which would churn gen cards)
	const byState = [
		agent("idle", { state: "idle", lastDoneAt: NOW - 1000, updatedAt: NOW, pid: 1 }),
		agent("done", { state: "done", lastDoneAt: NOW - 1000, updatedAt: NOW, pid: 2 }),
		agent("gen", { state: "gen", lastDoneAt: NOW - 1000, updatedAt: NOW, pid: 3 }),
	].sort(compareAgentsByRecency);
	assert.deepEqual(byState.map((entry) => entry.agentId), ["gen", "done", "idle"]);

	// same recency and state -> pid, ascending, regardless of input order
	const byPid = [
		agent("p7", { pid: 7 }),
		agent("p3", { pid: 3 }),
		agent("p5", { pid: 5 }),
	].sort(compareAgentsByRecency);
	assert.deepEqual(byPid.map((entry) => entry.agentId), ["p3", "p5", "p7"]);

	// an unknown state ranks like idle
	assert.deepEqual(
		[
			agent("weird", { state: "weird", lastDoneAt: NOW - 1000, pid: 0 }),
			agent("gen", { state: "gen", lastDoneAt: NOW - 1000, pid: 1 }),
			agent("done", { state: "done", lastDoneAt: NOW - 1000, pid: 2 }),
		]
			.sort(compareAgentsByRecency)
			.map((entry) => entry.agentId),
		["gen", "done", "weird"],
	);
});

// ---------------------------------------------------------------------------
// lead (bot-flagged) agents: own top group + divider
// ---------------------------------------------------------------------------

test("agentIsLead: only a structured card item marked `lead` with text", () => {
	assert.equal(agentIsLead(leadAgent("b1")), true);
	assert.equal(agentIsLead(agent("plain", { card: { lines: [{ left: [{ text: "priority" }] }] } })), false);
	assert.equal(agentIsLead(agent("empty", { card: { lines: [{ left: [{ lead: true, text: "" }] }] } })), false);
	assert.equal(agentIsLead(agent("nocardsn", { card: {} })), false);
	assert.equal(agentIsLead(agent("plain")), false);
	assert.equal(agentIsLead(undefined), false);
});

test("splitLeadAgents: keeps the incoming order in both parts", () => {
	const agents = [
		agent("p1", { cwd: "/repo/app" }),
		leadAgent("b1", { cwd: "/repo/app" }),
		agent("p2", { cwd: "/repo/lib" }),
		leadAgent("b2", { cwd: "/repo/lib" }),
	];
	const { lead, rest } = splitLeadAgents(agents);
	assert.deepEqual(lead.map((entry) => entry.agentId), ["b1", "b2"]);
	assert.deepEqual(rest.map((entry) => entry.agentId), ["p1", "p2"]);
	assert.deepEqual(splitLeadAgents([]), { lead: [], rest: [] });
});

test("leadAgentsGroup / flatAgentsGroup: fixed keys and labels, counts state and subagents", () => {
	assert.equal(leadAgentsGroup([]), undefined);
	assert.equal(flatAgentsGroup([]), undefined);

	const lead = leadAgentsGroup([
		leadAgent("b1", { state: "gen", subagents: [{}, {}] }),
		leadAgent("b2"),
	]);
	assert.deepEqual(lead, {
		key: LEAD_GROUP_KEY,
		label: LEAD_GROUP_LABEL,
		agents: lead!.agents,
		running: 1,
		waiting: 0,
		subagents: 2,
	});
	assert.deepEqual(lead!.agents.map((entry) => entry.agentId), ["b1", "b2"]);

	const flat = flatAgentsGroup([agent("p1", { state: "gen", subagents: [{}] }), agent("p2")]);
	assert.deepEqual(flat, {
		key: FLAT_LIST_KEY,
		label: "",
		agents: flat!.agents,
		running: 1,
		waiting: 0,
		subagents: 1,
	});
	assert.notEqual(LEAD_GROUP_KEY, FLAT_LIST_KEY);
});

// ---------------------------------------------------------------------------
// waiting: a derived state that is never counted as running
// ---------------------------------------------------------------------------

test("waiting agents count in group.waiting, never in group.running", () => {
	const group = flatAgentsGroup([
		agent("gen", { state: "gen", lastDoneAt: NOW - 1000, pid: 1 }),
		agent("wait", { state: "done", renderState: "waiting", lastDoneAt: NOW - 2000, pid: 2 }),
		agent("wait-idle", { state: "idle", renderState: "waiting", lastDoneAt: NOW - 3000, pid: 3 }),
		agent("done", { state: "done", lastDoneAt: NOW - 4000, pid: 4 }),
	]);
	assert.equal(group!.running, 1, "only the generating agent runs");
	assert.equal(group!.waiting, 2);

	// A generating agent with a stale/derived waiting still counts as running only.
	const genWaiting = flatAgentsGroup([agent("gw", { state: "gen", renderState: "waiting", pid: 5 })]);
	assert.equal(genWaiting!.running, 1);
	assert.equal(genWaiting!.waiting, 0);
});

test("agentRenderState mirrors effectiveRecordState: gen wins, then waiting, then state", () => {
	assert.equal(agentRenderState({ agentId: "a", state: "gen", renderState: "waiting" }), "gen");
	assert.equal(agentRenderState({ agentId: "a", state: "done", renderState: "waiting" }), "waiting");
	assert.equal(agentRenderState({ agentId: "a", state: "idle", renderState: "waiting" }), "waiting");
	assert.equal(agentRenderState({ agentId: "a", state: "done" }), "done");
	assert.equal(agentRenderState({ agentId: "a", state: "idle" }), "idle");
	assert.equal(agentRenderState({ agentId: "a" }), "", "no state at all ranks like idle");
});

test("compareAgentsByRecency ranks gen < waiting < done < idle", () => {
	const byState = [
		agent("idle", { state: "idle", lastDoneAt: NOW - 1000, pid: 4 }),
		agent("done", { state: "done", lastDoneAt: NOW - 1000, pid: 3 }),
		agent("waiting", { state: "done", renderState: "waiting", lastDoneAt: NOW - 1000, pid: 2 }),
		agent("gen", { state: "gen", lastDoneAt: NOW - 1000, pid: 1 }),
	].sort(compareAgentsByRecency);
	assert.deepEqual(byState.map((entry) => entry.agentId), ["gen", "waiting", "done", "idle"]);
});

// ---------------------------------------------------------------------------
// sidebarSections: one flat list (no directory groups) + the lead group on top
// ---------------------------------------------------------------------------

test("sidebarSections: agents are never grouped by directory", () => {
	const agents = [
		agent("a1", { cwd: "/repo/app", lastDoneAt: NOW - 1000, pid: 1 }),
		agent("b1", { cwd: "/repo/lib", lastDoneAt: NOW - 2000, pid: 2 }),
		agent("a2", { cwd: "/repo/app", lastDoneAt: NOW - 3000, pid: 3 }),
		agent("u1", { lastDoneAt: NOW - 4000, pid: 4 }),
	];
	const sections = sidebarSections(agents);
	// one headerless section holding every agent, whatever its cwd
	assert.equal(sections.length, 1);
	assert.equal(sections[0]!.key, FLAT_LIST_KEY);
	assert.equal(sections[0]!.label, "");
	assert.equal(sections[0]!.dividerBefore, false);
	assert.deepEqual(sections[0]!.agents.map((entry) => entry.agentId), ["a1", "b1", "a2", "u1"]);
	// no section key is a path, so a directory can never become a fold key again
	assert.ok(sections.every((section) => !section.key.startsWith("/")));
});

test("sidebarSections: the lead group comes first and one divider precedes the flat list", () => {
	const sections = sidebarSections([
		agent("p1", { cwd: "/repo/app", lastDoneAt: NOW - 1000, pid: 1 }),
		leadAgent("b1", { cwd: "/repo/app", lastDoneAt: NOW - 4000, pid: 2 }),
		agent("p2", { cwd: "/repo/lib", lastDoneAt: NOW - 2000, pid: 3 }),
		leadAgent("b2", { cwd: "/repo/lib", lastDoneAt: NOW - 3000, pid: 4 }),
	]);
	assert.deepEqual(
		sections.map((section) => ({
			key: section.key,
			label: section.label,
			divider: section.dividerBefore,
			agents: section.agents.map((entry) => entry.agentId),
		})),
		[
			{ key: LEAD_GROUP_KEY, label: LEAD_GROUP_LABEL, divider: false, agents: ["b2", "b1"] },
			// the ordinary agents from both directories in one flat, recency-ordered list
			{ key: FLAT_LIST_KEY, label: "", divider: true, agents: ["p1", "p2"] },
		],
	);
});

test("sidebarSections: no lead agents renders one plain flat list with no divider", () => {
	const sections = sidebarSections([
		agent("p1", { cwd: "/repo/app", lastDoneAt: NOW - 1000, pid: 1 }),
		agent("p2", { cwd: "/repo/lib", lastDoneAt: NOW - 2000, pid: 2 }),
		agent("u1", { lastDoneAt: NOW - 3000, pid: 3 }),
	]);
	assert.equal(sections.length, 1);
	assert.equal(sections[0]!.key, FLAT_LIST_KEY);
	assert.equal(sections[0]!.label, "");
	assert.equal(sections[0]!.dividerBefore, false);
	assert.deepEqual(sidebarSections([]), []);
});

test("sidebarSections: only lead agents render the lead group alone, no divider", () => {
	const sections = sidebarSections([
		leadAgent("b1", { lastDoneAt: NOW - 5000, pid: 1 }),
		leadAgent("b2", { lastDoneAt: NOW - 1000, pid: 2 }),
	]);
	assert.equal(sections.length, 1);
	assert.equal(sections[0]!.key, LEAD_GROUP_KEY);
	assert.equal(sections[0]!.label, LEAD_GROUP_LABEL);
	assert.equal(sections[0]!.dividerBefore, false);
	assert.deepEqual(sections[0]!.agents.map((entry) => entry.agentId), ["b2", "b1"]);
});

test("sidebarSections: sorts a frame that arrived out of recency order, inside both parts", () => {
	const sections = sidebarSections([
		agent("o-old", { lastDoneAt: NOW - 4000, pid: 1 }),
		leadAgent("b-old", { lastDoneAt: NOW - 9000, pid: 2 }),
		agent("o-new", { lastDoneAt: NOW - 1000, pid: 3 }),
		leadAgent("b-new", { lastDoneAt: NOW - 2000, pid: 4 }),
	]);
	assert.deepEqual(
		sections.map((section) => section.agents.map((entry) => entry.agentId)),
		[
			["b-new", "b-old"],
			["o-new", "o-old"],
		],
	);
});

test("a waiting agent keeps its recency slot: busy never lifts it above a newer done agent", () => {
	// `lastDoneAt` is stamped by the store only when a record enters the drawn
	// `done` state, so a session still waiting on its subagents (main turn settled:
	// `state: "done"` + `renderState: "waiting"`) keeps the stamp of its previous
	// completed turn and never outranks an agent that finished later.
	const agents = [
		agent("waiting", { state: "done", renderState: "waiting", lastDoneAt: NOW - 5000, updatedAt: NOW, pid: 1 }),
		agent("done", { state: "done", renderState: "done", lastDoneAt: NOW - 1000, updatedAt: NOW - 1000, pid: 2 }),
		agent("gen", { state: "gen", renderState: "gen", lastDoneAt: NOW - 9000, updatedAt: NOW, pid: 3 }),
	];
	assert.deepEqual(
		agents.slice().sort(compareAgentsByRecency).map((entry) => entry.agentId),
		["done", "waiting", "gen"],
	);
	// A waiting card keeps publishing while its subagents run (moving updatedAt);
	// that must not reorder it. A lead-flagged waiting bot still stays inside the
	// `Bots` group, under the same recency rule.
	const churned = [
		{ ...agents[0]!, updatedAt: NOW + 9000 },
		leadAgent("bot-waiting", {
			state: "done",
			renderState: "waiting",
			lastDoneAt: NOW - 7000,
			updatedAt: NOW + 9000,
			pid: 4,
		}),
		agents[1]!,
		agents[2]!,
	];
	const sections = sidebarSections(churned);
	assert.deepEqual(sections.map((section) => section.key), [LEAD_GROUP_KEY, FLAT_LIST_KEY]);
	assert.deepEqual(sections[0]!.agents.map((entry) => entry.agentId), ["bot-waiting"]);
	assert.deepEqual(sections[1]!.agents.map((entry) => entry.agentId), ["done", "waiting", "gen"]);
	assert.equal(sections[1]!.waiting, 1, "the waiting agent is still counted waiting, never running");
});

// ---------------------------------------------------------------------------
// parity with the tmux sidebar (sidebar.ts buildRows)
// ---------------------------------------------------------------------------

test("sidebar order matches the tmux sidebar's buildRows for the same records", () => {
	const records: ProcessStatusRecord[] = [
		record({
			pid: 1,
			sessionId: "plain-new",
			lastDoneAt: NOW - 1000,
			updatedAt: NOW - 1000,
			cwd: "/work/repo/app",
			card: cardWithWeb("plain-new-body"),
		}),
		record({
			pid: 2,
			sessionId: "bot-old",
			lastDoneAt: NOW - 9000,
			updatedAt: NOW - 9000,
			cwd: "/work/repo/app",
			card: cardWithWeb("bot-old-body", leadWebCard("pi-bot:b")),
		}),
		record({
			pid: 3,
			sessionId: "plain-old",
			lastDoneAt: NOW - 4000,
			updatedAt: NOW - 4000,
			cwd: "/work/repo/lib",
			card: cardWithWeb("plain-old-body"),
		}),
		record({
			pid: 4,
			sessionId: "bot-new",
			lastDoneAt: NOW - 2000,
			updatedAt: NOW - 2000,
			cwd: "/work/repo/lib",
			card: cardWithWeb("bot-new-body", leadWebCard("pi-bot:a")),
		}),
		// running agents have no lastDoneAt: the tmux sidebar pins them to 0 (last)
		record({
			pid: 5,
			sessionId: "plain-running",
			state: "gen",
			updatedAt: NOW,
			cwd: "/work/repo/app",
			card: cardWithWeb("plain-running-body"),
		}),
	];

	const frame = renderSidebarLogicalFrame(records, { now: NOW, width: 44 });
	const sections = sidebarSections(records.map(webAgentFromRecord));
	const webOrder = sections.flatMap((section) => section.agents.map((entry) => entry.agentId));

	assert.deepEqual(webOrder, frame.agents.map((ref) => ref.agentId));
	assert.deepEqual(webOrder, ["bot-new", "bot-old", "plain-new", "plain-old", "plain-running"]);
	// every agent appears exactly once, and the two sides agree on the split
	assert.equal(new Set(webOrder).size, records.length);
	assert.deepEqual(
		sections.map((section) => [section.label, section.dividerBefore]),
		[
			[LEAD_GROUP_LABEL, false],
			["", true],
		],
	);
	// the terminal frame draws exactly that label row and a full-width rule
	assert.equal(frame.rows[2].text, LEAD_GROUP_LABEL);
	assert.ok(frame.rows.some((row) => /^─+$/.test(row.text)));
});

test("sidebar order matches the tmux sidebar when no card carries a lead mark", () => {
	const records: ProcessStatusRecord[] = [
		record({ pid: 1, sessionId: "a", lastDoneAt: NOW - 3000, updatedAt: NOW - 3000, card: cardWithWeb("a-body") }),
		record({ pid: 2, sessionId: "b", lastDoneAt: NOW - 5000, updatedAt: NOW - 5000, card: cardWithWeb("b-body") }),
		// same recency: the state priority tie-break (gen before idle) must agree too
		record({
			pid: 4,
			sessionId: "c-idle",
			state: "idle",
			lastDoneAt: NOW - 7000,
			updatedAt: NOW - 7000,
			card: cardWithWeb("c-body"),
		}),
		record({
			pid: 3,
			sessionId: "c-gen",
			state: "gen",
			lastDoneAt: NOW - 7000,
			updatedAt: NOW - 7000,
			card: cardWithWeb("d-body"),
		}),
	];
	const frame = renderSidebarLogicalFrame(records, { now: NOW, width: 44 });
	const sections = sidebarSections(records.map(webAgentFromRecord));
	assert.equal(sections.length, 1);
	assert.equal(sections[0]!.label, "");
	assert.equal(sections[0]!.dividerBefore, false);
	assert.deepEqual(
		sections[0]!.agents.map((entry) => entry.agentId),
		frame.agents.map((ref) => ref.agentId),
	);
	assert.ok(!frame.rows.some((row) => row.text === LEAD_GROUP_LABEL));
});

// ---------------------------------------------------------------------------
// fold state: only the lead group folds, `pi-web.sidebarTree`
// ---------------------------------------------------------------------------

test("toggleGroupCollapsed: default expanded, toggles both ways, keeps recency order", () => {
	let state = EMPTY_TREE_STATE;
	assert.equal(isGroupCollapsed(state, LEAD_GROUP_KEY), false);

	state = toggleGroupCollapsed(state, LEAD_GROUP_KEY);
	assert.deepEqual(state.collapsedGroups, [LEAD_GROUP_KEY]);
	assert.equal(isGroupCollapsed(state, LEAD_GROUP_KEY), true);
	assert.equal(isGroupCollapsed(state, FLAT_LIST_KEY), false);

	state = toggleGroupCollapsed(state, "<other>");
	assert.deepEqual(state.collapsedGroups, [LEAD_GROUP_KEY, "<other>"]);

	// Un-collapsing and collapsing again moves the key to the most-recent end.
	state = toggleGroupCollapsed(state, LEAD_GROUP_KEY);
	assert.deepEqual(state.collapsedGroups, ["<other>"]);
	state = toggleGroupCollapsed(state, LEAD_GROUP_KEY);
	assert.deepEqual(state.collapsedGroups, ["<other>", LEAD_GROUP_KEY]);

	state = toggleGroupCollapsed(state, "<other>");
	assert.deepEqual(state.collapsedGroups, [LEAD_GROUP_KEY]);
	state = toggleGroupCollapsed(state, LEAD_GROUP_KEY);
	assert.deepEqual(state.collapsedGroups, []);
	// Empty / broken keys are a no-op.
	assert.equal(toggleGroupCollapsed(state, ""), state);
});

test("parseTreeState: corrupt or foreign values read as empty, legacy directory folds are dropped", () => {
	assert.deepEqual(parseTreeState(null), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState(""), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState("{oops"), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState("[]"), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState('{"collapsedGroups":"<lead>"}'), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState('{"collapsedGroups":[1,"",null,"<lead>","<lead>"]}'), {
		collapsedGroups: ["<lead>"],
	});
	// The old directory-grouped tree stored `collapsedProjects`: ignored, not migrated.
	assert.deepEqual(parseTreeState('{"collapsedProjects":["/repo/app","/repo/lib"]}'), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState('{"projects":{"a":true}}'), EMPTY_TREE_STATE);
	// The stored list never grows past the cap (oldest entries are dropped).
	const many = Array.from({ length: MAX_COLLAPSED_GROUPS + 5 }, (_, index) => `/repo/p${index}`);
	const parsed = parseTreeState(JSON.stringify({ collapsedGroups: many }));
	assert.equal(parsed.collapsedGroups.length, MAX_COLLAPSED_GROUPS);
	assert.equal(parsed.collapsedGroups[0], "/repo/p5");
	assert.equal(parsed.collapsedGroups.at(-1), `/repo/p${MAX_COLLAPSED_GROUPS + 4}`);
});

test("serializeTreeState / readTreeState / writeTreeState round-trip through storage", () => {
	const storage = new MemoryStorage();
	assert.deepEqual(readTreeState(storage), EMPTY_TREE_STATE);
	assert.deepEqual(readTreeState(null), EMPTY_TREE_STATE);

	let state = toggleGroupCollapsed(EMPTY_TREE_STATE, LEAD_GROUP_KEY);
	writeTreeState(state, storage);
	assert.equal(storage.getItem(SIDEBAR_TREE_STORAGE_KEY), serializeTreeState(state));
	assert.deepEqual(readTreeState(storage), state);

	// Nothing collapsed -> the key is removed again instead of storing an empty list.
	state = toggleGroupCollapsed(state, LEAD_GROUP_KEY);
	writeTreeState(state, storage);
	assert.equal(storage.getItem(SIDEBAR_TREE_STORAGE_KEY), null);
	assert.deepEqual(readTreeState(storage), EMPTY_TREE_STATE);

	// Failing storage degrades quietly.
	const failing = new MemoryStorage();
	failing.failWrites = true;
	assert.doesNotThrow(() => writeTreeState(toggleGroupCollapsed(EMPTY_TREE_STATE, LEAD_GROUP_KEY), failing));
	assert.deepEqual(readTreeState(failing), EMPTY_TREE_STATE);
	writeTreeState(EMPTY_TREE_STATE, null);
});

test("subagentDepth / subagentRowIndent: depth 1 is the base row, deeper levels indent", () => {
	assert.equal(subagentDepth(1), 1);
	assert.equal(subagentDepth(2), 2);
	assert.equal(subagentDepth(2.9), 2);
	assert.equal(subagentDepth(undefined), 1);
	assert.equal(subagentDepth(0), 1);
	assert.equal(subagentDepth(-1), 1);
	assert.equal(subagentDepth(Number.NaN), 1);
	assert.equal(subagentRowIndent(1), 3);
	assert.equal(subagentRowIndent(2), 13);
	assert.equal(subagentRowIndent(undefined), 3);
});

test("cardTitle prefers the card's session.name item, then the record title, then the id", () => {
	// Regression: a session renamed after its record was published keeps the old
	// `record.title` while the card body (re-rendered from the live session, the
	// same text the tmux card draws) carries the new name. The card's own item
	// must win, otherwise the web sidebar shows the startup name forever.
	assert.equal(
		cardTitle({ titleFromCard: "new-name", recordTitle: "old-name", agentId: "0123456789abcdef" }),
		"new-name",
	);
	// No `session.name` item in the card model (e.g. a render config without the
	// title module): fall back to pi-status's record title.
	assert.equal(
		cardTitle({ titleFromCard: "", recordTitle: "record-name", agentId: "0123456789abcdef" }),
		"record-name",
	);
	// Neither source: the same `Session <id8>` a nameless agent always showed.
	assert.equal(cardTitle({ titleFromCard: "", agentId: "0123456789abcdef" }), "Session 01234567");
	assert.equal(cardTitle({ agentId: "short" }), "Session short");
	assert.equal(
		cardTitle({ titleFromCard: undefined, recordTitle: undefined, agentId: "0123456789abcdef" }),
		"Session 01234567",
	);
});
