/**
 * Cross-surface contract for the ONE effective state.
 *
 * The tmux sidebar (pi-panel/sidebar.ts), the pi-web facet (server.ts) and the
 * web sidebar tree (tree.ts) all read the same pi-status store records, and
 * pi-status writes them from one rule (`aggregate.ts:deriveRenderState`, read
 * back by `effectiveRecordState`). This test pins that contract on a synthetic
 * four-state store — idle / gen / done / waiting (state=done + renderState=
 * waiting) — and asserts every surface derives the same thing from it:
 *
 *   1. the tmux frame's header counts and card order,
 *   2. the pi-web frame's genCount/waitingCount/renderState and agent order,
 *   3. `tree.agentRenderState(agent)` === `effectiveRecordState(record)` for
 *      every (state, renderState) combination,
 *   4. the piState card item's `state` equals the record's effective state, so
 *      a future split between the render kernel and the published record is
 *      observable instead of silent.
 *
 * Everything but the last case is pure functions only: no tmux, no daemon, no
 * sockets. The last case drives a real `StatusStore` in a throwaway `/tmp`
 * directory to pin the store's `lastDoneAt` stamping rule against both
 * surfaces (a waiting heartbeat must never promote a card).
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
	RENDER_STATE_PRIORITY,
	effectiveRecordState,
	type RenderState,
	type State,
} from "../../pi-status/aggregate.ts";
import { StatusStore, type CardSnapshot, type ProcessStatusRecord } from "../../pi-status/store.ts";
import { WEB_CARD_VERSION, type WebCard, type WebCardItem } from "../../pi-status/web-card.ts";
import { renderSidebarLogicalFrame, renderSidebarLines } from "../sidebar.ts";
import { buildFrame, toWebAgent } from "./server.ts";
import { agentRenderState, cardTitle, sidebarSections, type TreeAgentLike } from "./tree.ts";

const NOW = 1_700_000_000_000;
const WIDTH = 60;

/** piStatus module config copy of pi-status/config.json (glyph + palette per state). */
const PI_STATE_GLYPH: Record<RenderState, string> = { idle: " ", gen: "⠹", waiting: "⠐ ", done: "✔" };
const PI_STATE_COLOR: Record<RenderState, string> = {
	idle: "86;95;137",
	gen: "125;207;255",
	waiting: "157;124;216",
	done: "158;206;106",
};

function piStateItem(state: RenderState): WebCardItem {
	return {
		key: "piState",
		source: "state",
		text: PI_STATE_GLYPH[state],
		color: PI_STATE_COLOR[state],
		group: 0,
		priority: 115,
		state,
	};
}

/** The card model pi-panel renders in the pi process (terminal lines + web card). */
function cardFor(title: string, state: RenderState): CardSnapshot {
	const web: WebCard = {
		version: WEB_CARD_VERSION,
		lines: [
			{
				left: [
					piStateItem(state),
					{ key: "title", source: "session.name", text: title, color: "224;175;104", group: 0, priority: 30 },
				],
			},
		],
	};
	return { width: WIDTH, lines: [`${PI_STATE_GLYPH[state].trim()} ${title}`], web };
}

interface RecordSeed {
	pid: number;
	sessionId: string;
	state: State;
	renderState?: RenderState;
	/** the state the pi-process card was rendered from (kernel state) */
	kernelState: RenderState;
}

function recordFrom(seed: RecordSeed): ProcessStatusRecord {
	return {
		version: 1,
		pid: seed.pid,
		sessionId: seed.sessionId,
		state: seed.state,
		...(seed.renderState !== undefined ? { renderState: seed.renderState } : {}),
		// Same recency for all four so the state priority is what orders them.
		lastDoneAt: NOW - 1000,
		updatedAt: NOW - 1000,
		title: `${seed.sessionId} card`,
		cwd: "/work/repo",
		card: cardFor(seed.sessionId, seed.kernelState),
	};
}

/** The four states the user sees, published as pi-status writes them. */
function fourStateRecords(): ProcessStatusRecord[] {
	return [
		recordFrom({ pid: 1, sessionId: "sess-idle", state: "idle", renderState: "idle", kernelState: "idle" }),
		recordFrom({ pid: 2, sessionId: "sess-done", state: "done", renderState: "done", kernelState: "done" }),
		recordFrom({ pid: 3, sessionId: "sess-gen", state: "gen", renderState: "gen", kernelState: "gen" }),
		// waiting = the main session is settled, but its subagent is still running
		recordFrom({ pid: 4, sessionId: "sess-waiting", state: "done", renderState: "waiting", kernelState: "waiting" }),
	];
}

/** Every piState item in a record's card model (there is at most one per line). */
function piStateItems(record: ProcessStatusRecord): WebCardItem[] {
	const items: WebCardItem[] = [];
	for (const line of record.card?.web?.lines ?? []) {
		for (const item of [...(line.left ?? []), ...(line.right ?? []), ...(line.full ?? [])]) {
			if (item.source === "state") items.push(item);
		}
	}
	return items;
}

/** The card's `session.name` item text — what web.tsx's cardView reads and the tmux card body draws. */
function cardSessionName(record: ProcessStatusRecord): string {
	for (const line of record.card?.web?.lines ?? []) {
		for (const item of [...(line.left ?? []), ...(line.right ?? []), ...(line.full ?? [])]) {
			if (item.source === "session.name" && item.text.length > 0) return item.text;
		}
	}
	return "";
}

test("tmux header and card order agree with the pi-web frame for all four states", () => {
	const records = fourStateRecords();

	// ① tmux sidebar: header counts + the order its cards are drawn in.
	const frame = renderSidebarLogicalFrame(records, { now: NOW, width: WIDTH });
	const tmuxHeader = frame.rows[0]?.text ?? "";
	assert.equal(tmuxHeader, `Pi agents · 4 · 1 running · 1 waiting`);
	const tmuxOrder = frame.agents.map((ref) => ref.agentId);
	assert.deepEqual(tmuxOrder, ["sess-gen", "sess-waiting", "sess-done", "sess-idle"]);
	// The same order is what the plain line renderer prints (no daemon involved).
	const lines = renderSidebarLines(records, { now: NOW, width: WIDTH }).lines;
	assert.equal(lines[0]?.trimEnd(), `Pi agents · 4 · 1 running · 1 waiting`);

	// ② pi-web facet: the frame every browser client renders.
	const web = buildFrame(records, "all", new Set());
	assert.equal(web.totalAgents, 4);
	assert.equal(web.genCount, 1, "exactly one running agent (gen)");
	assert.equal(web.waitingCount, 1, "exactly one waiting agent; never counted as running");
	const webOrder = web.agents.map((agent) => agent.agentId);
	assert.deepEqual(webOrder, tmuxOrder, "both surfaces order the cards identically");
	assert.deepEqual(
		web.agents.map((agent) => agent.renderState),
		["gen", "waiting", "done", "idle"],
		"the web frame carries the effective state per agent",
	);

	// ③ tree (grouping + the web card's own dot/sr-label source).
	const sections = sidebarSections(web.agents);
	const treeOrder = sections.flatMap((section) => section.agents.map((agent) => agent.agentId));
	assert.deepEqual(treeOrder, tmuxOrder, "the tree groups without reordering");
	for (const agent of web.agents) {
		assert.equal(agentRenderState(agent), agent.renderState);
	}

	// ④ the piState card item's own state matches the record's effective state.
	for (const record of records) {
		const effective = effectiveRecordState(record);
		const items = piStateItems(record);
		assert.equal(items.length, 1, `${record.sessionId} has one piState item`);
		assert.equal(items[0]?.state, effective, `${record.sessionId} kernel state == record state`);
		assert.equal(items[0]?.color, PI_STATE_COLOR[effective]);
		assert.equal(items[0]?.text, PI_STATE_GLYPH[effective]);
	}
});

test("tree.agentRenderState mirrors effectiveRecordState for every combination", () => {
	const states: State[] = ["idle", "gen", "done"];
	const renderStates: (RenderState | undefined)[] = [undefined, "idle", "gen", "waiting", "done"];
	for (const state of states) {
		for (const renderState of renderStates) {
			// The tree agent (what the web frame publishes) and the store record
			// (what the tmux sidebar reads) must resolve to the same state.
			const agent: TreeAgentLike = {
				agentId: "a",
				state,
				...(renderState !== undefined ? { renderState } : {}),
			};
			const fromRecord = effectiveRecordState({
				state,
				...(renderState !== undefined ? { renderState } : {}),
			});
			assert.equal(
				agentRenderState(agent),
				fromRecord,
				`state=${state} renderState=${String(renderState)}`,
			);
		}
	}
	// An agent with no state at all (never published) still ranks and draws as
	// idle, exactly like an `idle` record.
	assert.equal(agentRenderState({ agentId: "a" }) || "idle", "idle");
});

test("a stale renderState can never hide a real turn on either surface", () => {
	// Defensive case: a record whose renderState lags behind `gen`.
	const drifted = recordFrom({
		pid: 9,
		sessionId: "sess-drift",
		state: "gen",
		renderState: "waiting",
		kernelState: "gen",
	});
	const records = [drifted];
	const frame = renderSidebarLogicalFrame(records, { now: NOW, width: WIDTH });
	assert.equal(frame.rows[0]?.text, "Pi agents · 1 · 1 running");
	const web = buildFrame(records, "all", new Set());
	assert.equal(web.genCount, 1);
	assert.equal(web.waitingCount, 0, "gen wins, so a drifted record is never counted waiting");
	assert.equal(web.agents[0]?.renderState, "gen");
	assert.equal(effectiveRecordState(drifted), "gen");
	assert.equal(agentRenderState(web.agents[0]!), "gen");
});

test("records written before renderState existed render as plain state on both surfaces", () => {
	const legacy: ProcessStatusRecord[] = [
		{ version: 1, pid: 1, sessionId: "legacy-done", state: "done", lastDoneAt: NOW, updatedAt: NOW },
		{ version: 1, pid: 2, sessionId: "legacy-idle", state: "idle", lastDoneAt: NOW - 5000, updatedAt: NOW - 5000 },
	];
	const frame = renderSidebarLogicalFrame(legacy, { now: NOW, width: WIDTH });
	assert.equal(frame.rows[0]?.text, "Pi agents · 2", "no running/waiting suffix for settled records");
	const web = buildFrame(legacy, "all", new Set());
	assert.equal(web.genCount, 0);
	assert.equal(web.waitingCount, 0);
	assert.deepEqual(web.agents.map((agent) => agent.renderState), ["done", "idle"]);
	assert.deepEqual(
		web.agents.map((agent) => agent.agentId),
		frame.agents.map((ref) => ref.agentId),
	);
});

test("toWebAgent normalizes renderState the same way the tmux header counts it", () => {
	const records = fourStateRecords();
	for (const record of records) {
		const agent = toWebAgent(record);
		assert.equal(agent.renderState, effectiveRecordState(record));
		assert.equal(agent.state, record.state, "the primary state stays in the idle|gen|done vocabulary");
	}
	// Priority order is shared, not redefined per surface.
	assert.deepEqual(
		[...records]
			.sort((a, b) => RENDER_STATE_PRIORITY[effectiveRecordState(a)] - RENDER_STATE_PRIORITY[effectiveRecordState(b)])
			.map((record) => record.sessionId),
		["sess-gen", "sess-waiting", "sess-done", "sess-idle"],
	);
});

test("both surfaces count a queued subagent as running work", () => {
	// The tmux subagent header counts `queued || running`; the web card did not,
	// so a queued subagent showed up on one surface and not the other. The frame
	// hands both the same snapshot list, so they can only differ by their filter.
	const records = [
		recordFrom({ pid: 1, sessionId: "sess-queued", state: "done", renderState: "waiting", kernelState: "waiting" }),
	];
	records[0]!.subagents = [
		{ id: "sub-running", type: "worker", description: "running", status: "running", depth: 1, startedAt: NOW - 2000, durationMs: 0 },
		{ id: "sub-queued", type: "worker", description: "queued", status: "queued", depth: 1, startedAt: NOW - 1000, durationMs: 0 },
	];
	const tmux = renderSidebarLines(records, { now: NOW, width: WIDTH, maxSubagents: 4 }).lines.join("\n");
	assert.ok(tmux.includes("Subagents · 2 · 2 running"), `queued subagent counted as running:\n${tmux}`);
	const web = buildFrame(records, "all", new Set());
	assert.deepEqual(
		web.agents[0]?.subagents?.map((sub) => sub.status),
		["running", "queued"],
		"the web frame carries both statuses (web.tsx counts `running || queued`)",
	);
});

test("both surfaces title a renamed session with the card's own session.name", () => {
	// A record published before a rename: `record.title` is stale, while the
	// card model pi-panel re-renders from the live session carries the new name.
	const renamed = recordFrom({ pid: 7, sessionId: "sess-renamed", state: "idle", kernelState: "idle" });
	renamed.title = "old-name";
	renamed.card = cardFor("new-name", "idle");
	const records = [renamed];

	// ① tmux: the card body is the `session.name` text itself.
	const tmux = renderSidebarLines(records, { now: NOW, width: WIDTH }).lines.join("\n");
	assert.ok(tmux.includes("new-name"), `tmux card body shows the new name:\n${tmux}`);
	assert.equal(tmux.includes("old-name"), false, "a stale record.title is never drawn on the tmux card");

	// ② web: the card title resolves through the same source, not the record.
	const web = buildFrame(records, "all", new Set());
	const agent = web.agents[0];
	assert.ok(agent, "the web frame carries the agent");
	assert.equal(agent.title, "old-name", "the server keeps forwarding record.title unchanged");
	assert.equal(
		cardTitle({ titleFromCard: cardSessionName(records[0]!), recordTitle: agent.title, agentId: agent.agentId }),
		"new-name",
		"the web card title follows the card's session.name, like tmux",
	);

	// ③ A record with no `session.name` item in its card falls back to the record.
	const unnamed = recordFrom({ pid: 8, sessionId: "sess-record-title", state: "idle", kernelState: "idle" });
	unnamed.title = "record-name";
	unnamed.card = { width: WIDTH, lines: [] };
	const webUnnamed = buildFrame([unnamed], "all", new Set());
	const unnamedAgent = webUnnamed.agents[0]!;
	assert.equal(
		cardTitle({
			titleFromCard: cardSessionName(unnamed),
			recordTitle: unnamedAgent.title,
			agentId: unnamedAgent.agentId,
		}),
		"record-name",
	);
});

test("a waiting heartbeat never promotes a card on either surface; the effective done transition does", async () => {
	const directory = mkdtempSync(join(tmpdir(), "pi-panel-state-parity-"));
	// A: main turn settles while its subagents keep running (`state: "done"` +
	// renderState `waiting` — drawn busy). B: finishes a turn later.
	const a = new StatusStore(directory, 9401, (pid) => pid === 9401);
	const b = new StatusStore(directory, 9402, (pid) => pid === 9402);
	// Wait for the millisecond clock, so every publish carries a strictly newer
	// `updatedAt` without arbitrary sleeps.
	const tick = async (): Promise<void> => {
		const before = Date.now();
		while (Date.now() === before) await new Promise((resolve) => setTimeout(resolve, 1));
	};
	const live = (): ProcessStatusRecord[] => {
		const records = [a.get(9401), b.get(9402)].filter((r): r is ProcessStatusRecord => r !== null);
		assert.equal(records.length, 2, "both records are on disk");
		return records;
	};
	const order = (records: ProcessStatusRecord[]): { tmux: string[]; web: string[] } => ({
		tmux: renderSidebarLogicalFrame(records, { now: Date.now(), width: WIDTH }).agents.map((ref) => ref.agentId),
		web: buildFrame(records, "all", new Set()).agents.map((agent) => agent.agentId),
	});
	try {
		a.publish({ sessionId: "A-waiting", state: "done", renderState: "done" });
		await tick();
		b.publish({ sessionId: "B-done", state: "gen", renderState: "gen" });
		await tick();
		b.publish({ sessionId: "B-done", state: "done", renderState: "done" }); // B completes a turn
		await tick();
		a.publish({ sessionId: "A-waiting", state: "done", renderState: "waiting" });
		for (let i = 0; i < 3; i += 1) {
			await tick();
			a.publish({ sessionId: "A-waiting", state: "done", renderState: "waiting" });
		}
		const waiting = order(live());
		assert.deepEqual(waiting.tmux, ["B-done", "A-waiting"], "tmux: a waiting (busy) card stays below the newer done card");
		assert.deepEqual(waiting.web, ["B-done", "A-waiting"], "web: the same order as the tmux sidebar");

		// The subagents finish: the record enters the drawn `done` state and the
		// store stamps lastDoneAt, so the card rises on both surfaces.
		await tick();
		a.publish({ sessionId: "A-waiting", state: "done", renderState: "done" });
		const finished = order(live());
		assert.deepEqual(finished.tmux, ["A-waiting", "B-done"], "tmux: entering done promotes the card");
		assert.deepEqual(finished.web, ["A-waiting", "B-done"], "web: same promotion");

		// A repeat `done` publish (rename / usage capture) must not re-promote, and
		// an idle-after-done update keeps the stamp too.
		await tick();
		a.publish({ sessionId: "A-waiting", state: "idle", renderState: "idle" });
		await tick();
		b.publish({ sessionId: "B-done", state: "gen", renderState: "gen" });
		await tick();
		b.publish({ sessionId: "B-done", state: "done", renderState: "done" });
		const afterIdle = order(live());
		assert.deepEqual(afterIdle.tmux, ["B-done", "A-waiting"], "marking A idle keeps its position");
		assert.deepEqual(afterIdle.web, ["B-done", "A-waiting"]);
	} finally {
		a.close();
		b.close();
		rmSync(directory, { recursive: true, force: true });
	}
});
