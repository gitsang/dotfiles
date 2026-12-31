/**
 * Sidebar list model for the pi-web facet: the same shape the tmux sidebar
 * (`sidebar.ts` `buildRows`) renders — one flat list of agent cards in the
 * sidebar's own recency order, with the `lead`-flagged agents (the generic lead
 * slot: a bot/identity mark) lifted into a labelled group of their own at the
 * top and a full-width rule between the two parts.
 *
 * Agents are NOT grouped by working directory: two sessions in the same `cwd`
 * stay wherever the recency order puts them, exactly like the terminal pane.
 * Only the lead group has a (foldable) header; the ordinary agents are a plain,
 * headerless flat list. The lead split is derived from the generic flag only
 * (`lead.ts`) — never from a bot name or a directory.
 *
 * Only the lead group fold lives here: the subagent fold stays on the shared
 * pi-panel `toggle` RPC (`collapsed` in the frame) so the browser and the tmux
 * sidebar agree on it. The group fold is browser-only (`pi-web.sidebarTree`),
 * keyed by group key, default expanded, and capped so the entry cannot grow
 * without bound.
 *
 * Pure module (no DOM / React imports) so `node --test` can run it.
 */

import { RENDER_STATE_PRIORITY } from "../../pi-status/aggregate.ts";
import { LEAD_GROUP_LABEL, cardHasLeadItem, type LeadCardModelLike } from "../lead.ts";

export const SIDEBAR_TREE_STORAGE_KEY = "pi-web.sidebarTree";
/**
 * Key of the top group holding the agents whose card model carries a `lead` item
 * (the generic lead slot: a session with a bot/identity mark).
 */
export const LEAD_GROUP_KEY = "<lead>";
/**
 * Key of the flat (headerless, unfolded) section holding every other agent. It
 * is a render key only: the flat list has no header and is never stored in the
 * fold state.
 */
export const FLAT_LIST_KEY = "<agents>";
/** Max group fold keys remembered (oldest are dropped first). */
export const MAX_COLLAPSED_GROUPS = 200;

export interface TreeAgentLike {
	agentId: string;
	pid?: number;
	state?: string;
	/** server-normalized state to draw (`idle|gen|waiting|done`); defaults to `state` */
	renderState?: string;
	updatedAt?: number;
	lastDoneAt?: number;
	/** carried for the card body/tooltip only: the path never groups or orders the list */
	cwd?: string;
	worktree?: { root?: string };
	subagents?: unknown[];
	/** structured card model of the server facet (source of the `lead` mark) */
	card?: LeadCardModelLike;
}

/** One section of the sidebar: the lead group or the flat list of the rest. */
export interface SidebarGroup<T extends TreeAgentLike = TreeAgentLike> {
	/** Stable key: `LEAD_GROUP_KEY` or `FLAT_LIST_KEY`. */
	key: string;
	/** Header label (`Bots` for the lead group, "" for the headerless flat list). */
	label: string;
	agents: T[];
	/** Agents in this section that are currently generating. */
	running: number;
	/** Agents in this section that are only waiting on their subagents (never counted in `running`). */
	waiting: number;
	/** Subagent rows across the section's agents. */
	subagents: number;
}

export interface SidebarSection<T extends TreeAgentLike = TreeAgentLike> extends SidebarGroup<T> {
	/** draw a divider above this section (between the lead group and the flat list) */
	dividerBefore: boolean;
}

export interface SidebarTreeState {
	/** Group keys whose agent list is collapsed (absent = expanded). */
	collapsedGroups: string[];
}

export interface TreeStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export const EMPTY_TREE_STATE: SidebarTreeState = { collapsedGroups: [] };

/** Same state ranking as the tmux sidebar's card ordering (`gen < waiting < done < idle`). */
const STATE_PRIORITY: Record<string, number> = RENDER_STATE_PRIORITY;

function finiteOr0(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Ordering timestamp of an agent — identical to `sidebar.ts`'s `cardSortTime`:
 * `lastDoneAt` stays fixed while an agent is generating (its `updatedAt` keeps
 * moving), so ordering is by the last completed turn and cards do not churn.
 * Legacy agents without `lastDoneAt`: a running agent's `updatedAt` moves on
 * every publish, so it is never used to order `gen` cards.
 */
export function agentSortTime(agent: TreeAgentLike): number {
	if (typeof agent.lastDoneAt === "number" && Number.isFinite(agent.lastDoneAt)) return agent.lastDoneAt;
	return agent.state === "gen" ? 0 : finiteOr0(agent.updatedAt);
}

/**
 * Sidebar order of two agents, most recent first — the same comparator as the
 * tmux sidebar's `compareCardsByUpdatedAt` (recency, then state priority, then
 * pid; never `updatedAt` as a tie-break, which would reintroduce running-order
 * churn). An unknown state ranks like `idle`.
 */
export function compareAgentsByRecency(a: TreeAgentLike, b: TreeAgentLike): number {
	const byTime = agentSortTime(b) - agentSortTime(a);
	if (byTime !== 0) return byTime;
	// An unknown state ranks like idle (the same fallback as before).
	const byState =
		(STATE_PRIORITY[agentRenderState(a)] ?? STATE_PRIORITY.idle) -
		(STATE_PRIORITY[agentRenderState(b)] ?? STATE_PRIORITY.idle);
	if (byState !== 0) return byState;
	return finiteOr0(a.pid) - finiteOr0(b.pid);
}

/**
 * The state an agent is drawn/ranked as: a generating agent is always `gen`,
 * otherwise the server-normalized `renderState` when it is waiting, else the
 * primary `state`. Identical to `sidebar.ts`'s `effectiveRecordState`.
 */
export function agentRenderState(agent: TreeAgentLike): string {
	if (agent.state === "gen") return "gen";
	if (agent.renderState === "waiting") return "waiting";
	return agent.state ?? "";
}

/** True when the agent's card model carries a `lead` item (a bot/identity mark). */
export function agentIsLead(agent: TreeAgentLike | undefined | null): boolean {
	return cardHasLeadItem(agent?.card);
}

/** Split the agents into the lead-flagged ones and the ordinary ones, keeping order. */
export function splitLeadAgents<T extends TreeAgentLike>(agents: readonly T[]): { lead: T[]; rest: T[] } {
	const lead: T[] = [];
	const rest: T[] = [];
	for (const agent of agents) {
		if (agentIsLead(agent)) lead.push(agent);
		else rest.push(agent);
	}
	return { lead, rest };
}

function emptyGroup<T extends TreeAgentLike>(key: string, label: string): SidebarGroup<T> {
	return { key, label, agents: [], running: 0, waiting: 0, subagents: 0 };
}

function addToGroup<T extends TreeAgentLike>(group: SidebarGroup<T>, agent: T): void {
	group.agents.push(agent);
	const renderState = agentRenderState(agent);
	if (renderState === "gen") group.running += 1;
	else if (renderState === "waiting") group.waiting += 1;
	if (Array.isArray(agent.subagents)) group.subagents += agent.subagents.length;
}

function fillGroup<T extends TreeAgentLike>(group: SidebarGroup<T>, agents: readonly T[]): SidebarGroup<T> {
	for (const agent of agents) addToGroup(group, agent);
	return group;
}

/** The top group holding every lead-flagged agent (`undefined` when there is none). */
export function leadAgentsGroup<T extends TreeAgentLike>(agents: readonly T[]): SidebarGroup<T> | undefined {
	if (agents.length === 0) return undefined;
	return fillGroup(emptyGroup<T>(LEAD_GROUP_KEY, LEAD_GROUP_LABEL), agents);
}

/** The headerless flat list holding every ordinary agent (`undefined` when there is none). */
export function flatAgentsGroup<T extends TreeAgentLike>(agents: readonly T[]): SidebarGroup<T> | undefined {
	if (agents.length === 0) return undefined;
	return fillGroup(emptyGroup<T>(FLAT_LIST_KEY, ""), agents);
}

/**
 * The whole sidebar as sections, in render order: the agents are sorted by
 * `compareAgentsByRecency` (so the web list matches the tmux sidebar even if a
 * frame arrives out of order), the lead-flagged ones become the top section
 * (`LEAD_GROUP_KEY` / `LEAD_GROUP_LABEL`) and every other agent is the flat,
 * headerless section below it (`FLAT_LIST_KEY`) — no directory grouping.
 *
 * `dividerBefore` is set on the flat list only when both sections exist (a rule
 * separates them); with no lead agent, or no ordinary agent, nothing is flagged
 * so no divider is drawn.
 */
export function sidebarSections<T extends TreeAgentLike>(agents: readonly T[]): SidebarSection<T>[] {
	const ordered = agents.slice().sort(compareAgentsByRecency);
	const { lead, rest } = splitLeadAgents(ordered);
	const sections: SidebarSection<T>[] = [];
	const leadGroup = leadAgentsGroup(lead);
	if (leadGroup !== undefined) sections.push({ ...leadGroup, dividerBefore: false });
	const flat = flatAgentsGroup(rest);
	if (flat !== undefined) sections.push({ ...flat, dividerBefore: leadGroup !== undefined });
	return sections;
}

function cleanCollapsed(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const kept: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) continue;
		seen.add(entry);
		kept.push(entry);
	}
	// Keep the most recent entries when the list somehow grew past the cap.
	return kept.slice(Math.max(0, kept.length - MAX_COLLAPSED_GROUPS));
}

/**
 * Parse a stored `pi-web.sidebarTree` value; anything unusable reads as empty.
 * Values written by the old directory-grouped tree (`collapsedProjects`) are
 * ignored: there are no directory groups to fold anymore.
 */
export function parseTreeState(raw: string | null | undefined): SidebarTreeState {
	if (typeof raw !== "string" || raw.trim() === "") return EMPTY_TREE_STATE;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return EMPTY_TREE_STATE;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY_TREE_STATE;
	const record = parsed as Record<string, unknown>;
	const collapsed = cleanCollapsed(record.collapsedGroups);
	return collapsed.length > 0 ? { collapsedGroups: collapsed } : EMPTY_TREE_STATE;
}

export function serializeTreeState(state: SidebarTreeState): string {
	const collapsed = cleanCollapsed(state.collapsedGroups);
	return JSON.stringify({ collapsedGroups: collapsed });
}

export function isGroupCollapsed(state: SidebarTreeState, key: string): boolean {
	return state.collapsedGroups.includes(key);
}

/** Flip one section's fold; the flipped key moves to the end (most recent). */
export function toggleGroupCollapsed(state: SidebarTreeState, key: string): SidebarTreeState {
	if (typeof key !== "string" || key.length === 0) return state;
	const open = state.collapsedGroups.includes(key);
	const rest = state.collapsedGroups.filter((entry) => entry !== key);
	return { collapsedGroups: open ? rest : [...rest, key] };
}

/** Read the stored tree state (empty when storage is missing / disabled). */
export function readTreeState(storage: TreeStorage | null | undefined): SidebarTreeState {
	if (!storage) return EMPTY_TREE_STATE;
	try {
		return parseTreeState(storage.getItem(SIDEBAR_TREE_STORAGE_KEY));
	} catch {
		return EMPTY_TREE_STATE;
	}
}

/** Persist the tree state; "nothing collapsed" removes the key again. */
export function writeTreeState(state: SidebarTreeState, storage: TreeStorage | null | undefined): void {
	if (!storage) return;
	const collapsed = cleanCollapsed(state.collapsedGroups);
	try {
		if (collapsed.length === 0) storage.removeItem(SIDEBAR_TREE_STORAGE_KEY);
		else storage.setItem(SIDEBAR_TREE_STORAGE_KEY, JSON.stringify({ collapsedGroups: collapsed }));
	} catch {
		// Quota / disabled storage: the in-memory state still applies for this tab.
	}
}

/** 1-based nesting level of a subagent row (pi-status publishes 1 = direct child). */
export function subagentDepth(depth: number | undefined): number {
	return typeof depth === "number" && Number.isFinite(depth) && depth >= 1 ? Math.trunc(depth) : 1;
}

/** Left padding (px) of a subagent row at a given nesting level. */
export function subagentRowIndent(depth: number | undefined): number {
	return 3 + (subagentDepth(depth) - 1) * 10;
}

/** The two name sources of a sidebar card plus the fallback id. */
export interface CardTitleInput {
	/** text of the card's `session.name` item (`card.web`) — what the tmux card body draws */
	titleFromCard?: string;
	/** `record.title` published by pi-status */
	recordTitle?: string;
	agentId: string;
}

/**
 * The title a sidebar card draws: the card's own `session.name` item first,
 * then `record.title`, then `Session <agentId8>`.
 *
 * The card body is re-rendered every second from the live session (the same
 * text the tmux sidebar shows), while `record.title` is written by pi-status —
 * preferring the record is what kept the web sidebar on a session's startup
 * name after a rename while tmux followed it.
 */
export function cardTitle(input: CardTitleInput): string {
	const fromCard = typeof input.titleFromCard === "string" ? input.titleFromCard : "";
	if (fromCard.length > 0) return fromCard;
	const fromRecord = typeof input.recordTitle === "string" ? input.recordTitle : "";
	if (fromRecord.length > 0) return fromRecord;
	return `Session ${input.agentId.slice(0, 8)}`;
}

/** Guarded `localStorage` accessor (`null` when storage is unavailable). */
export function treeStorage(): TreeStorage | null {
	try {
		const candidate = (globalThis as { localStorage?: TreeStorage }).localStorage;
		if (candidate && typeof candidate.getItem === "function") return candidate;
	} catch {
		// Private mode / disabled storage: the fold state stays in memory.
	}
	return null;
}
