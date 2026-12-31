import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
// pi-status/aggregate.ts
/**
* Display/aggregation rank of a rendered state (lower = more urgent): a real
* turn (`gen`) always outranks waiting, which outranks a finished or idle
* session. Shared by the pi-panel sidebar, the pi-web facet and the tree model
* so every surface orders and counts cards the same way.
*/
const RENDER_STATE_PRIORITY = {
	gen: 0,
	waiting: 1,
	done: 2,
	idle: 3
};
// pi-panel/lead.ts
/**
* Copy of the top group holding the entries whose card carries a `lead` mark,
* shared by both sidebars so the tmux pane and the web panel read alike. The
* group is derived from the generic flag only — never from a bot name.
*/
const LEAD_GROUP_LABEL = "Bots";
/** True when `item` is marked `lead` and actually shows text. */
function itemHasLeadMark(item) {
	if (item === void 0 || item === null || typeof item !== "object") return false;
	return item.lead === true && typeof item.text === "string" && item.text.length > 0;
}
/**
* True when any line of the structured card carries a `lead` item. Every line
* is scanned (not just the first): the flag is the render config's decision and
* a user may place the lead module on any configured line.
*/
function cardHasLeadItem(card) {
	const lines = card?.lines;
	if (!Array.isArray(lines)) return false;
	for (const line of lines) {
		if (line === void 0 || line === null || typeof line !== "object") continue;
		for (const side of [
			line.left,
			line.right,
			line.full
		]) {
			if (!Array.isArray(side)) continue;
			for (const item of side) if (itemHasLeadMark(item)) return true;
		}
	}
	return false;
}
// pi-panel/pi-web/tree.ts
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
const SIDEBAR_TREE_STORAGE_KEY = "pi-web.sidebarTree";
/**
* Key of the top group holding the agents whose card model carries a `lead` item
* (the generic lead slot: a session with a bot/identity mark).
*/
const LEAD_GROUP_KEY = "<lead>";
/**
* Key of the flat (headerless, unfolded) section holding every other agent. It
* is a render key only: the flat list has no header and is never stored in the
* fold state.
*/
const FLAT_LIST_KEY = "<agents>";
const EMPTY_TREE_STATE = { collapsedGroups: [] };
/** Same state ranking as the tmux sidebar's card ordering (`gen < waiting < done < idle`). */
const STATE_PRIORITY = RENDER_STATE_PRIORITY;
function finiteOr0(value) {
	return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
/**
* Ordering timestamp of an agent — identical to `sidebar.ts`'s `cardSortTime`:
* `lastDoneAt` stays fixed while an agent is generating (its `updatedAt` keeps
* moving), so ordering is by the last completed turn and cards do not churn.
* Legacy agents without `lastDoneAt`: a running agent's `updatedAt` moves on
* every publish, so it is never used to order `gen` cards.
*/
function agentSortTime(agent) {
	if (typeof agent.lastDoneAt === "number" && Number.isFinite(agent.lastDoneAt)) return agent.lastDoneAt;
	return agent.state === "gen" ? 0 : finiteOr0(agent.updatedAt);
}
/**
* Sidebar order of two agents, most recent first — the same comparator as the
* tmux sidebar's `compareCardsByUpdatedAt` (recency, then state priority, then
* pid; never `updatedAt` as a tie-break, which would reintroduce running-order
* churn). An unknown state ranks like `idle`.
*/
function compareAgentsByRecency(a, b) {
	const byTime = agentSortTime(b) - agentSortTime(a);
	if (byTime !== 0) return byTime;
	const byState = (STATE_PRIORITY[agentRenderState(a)] ?? STATE_PRIORITY.idle) - (STATE_PRIORITY[agentRenderState(b)] ?? STATE_PRIORITY.idle);
	if (byState !== 0) return byState;
	return finiteOr0(a.pid) - finiteOr0(b.pid);
}
/**
* The state an agent is drawn/ranked as: a generating agent is always `gen`,
* otherwise the server-normalized `renderState` when it is waiting, else the
* primary `state`. Identical to `sidebar.ts`'s `effectiveRecordState`.
*/
function agentRenderState(agent) {
	if (agent.state === "gen") return "gen";
	if (agent.renderState === "waiting") return "waiting";
	return agent.state ?? "";
}
/** True when the agent's card model carries a `lead` item (a bot/identity mark). */
function agentIsLead(agent) {
	return cardHasLeadItem(agent?.card);
}
/** Split the agents into the lead-flagged ones and the ordinary ones, keeping order. */
function splitLeadAgents(agents) {
	const lead = [];
	const rest = [];
	for (const agent of agents) if (agentIsLead(agent)) lead.push(agent);
	else rest.push(agent);
	return {
		lead,
		rest
	};
}
function emptyGroup(key, label) {
	return {
		key,
		label,
		agents: [],
		running: 0,
		waiting: 0,
		subagents: 0
	};
}
function addToGroup(group, agent) {
	group.agents.push(agent);
	const renderState = agentRenderState(agent);
	if (renderState === "gen") group.running += 1;
	else if (renderState === "waiting") group.waiting += 1;
	if (Array.isArray(agent.subagents)) group.subagents += agent.subagents.length;
}
function fillGroup(group, agents) {
	for (const agent of agents) addToGroup(group, agent);
	return group;
}
/** The top group holding every lead-flagged agent (`undefined` when there is none). */
function leadAgentsGroup(agents) {
	if (agents.length === 0) return void 0;
	return fillGroup(emptyGroup(LEAD_GROUP_KEY, LEAD_GROUP_LABEL), agents);
}
/** The headerless flat list holding every ordinary agent (`undefined` when there is none). */
function flatAgentsGroup(agents) {
	if (agents.length === 0) return void 0;
	return fillGroup(emptyGroup(FLAT_LIST_KEY, ""), agents);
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
function sidebarSections(agents) {
	const { lead, rest } = splitLeadAgents(agents.slice().sort(compareAgentsByRecency));
	const sections = [];
	const leadGroup = leadAgentsGroup(lead);
	if (leadGroup !== void 0) sections.push({
		...leadGroup,
		dividerBefore: false
	});
	const flat = flatAgentsGroup(rest);
	if (flat !== void 0) sections.push({
		...flat,
		dividerBefore: leadGroup !== void 0
	});
	return sections;
}
function cleanCollapsed(value) {
	if (!Array.isArray(value)) return [];
	const seen = /* @__PURE__ */ new Set();
	const kept = [];
	for (const entry of value) {
		if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) continue;
		seen.add(entry);
		kept.push(entry);
	}
	return kept.slice(Math.max(0, kept.length - 200));
}
/**
* Parse a stored `pi-web.sidebarTree` value; anything unusable reads as empty.
* Values written by the old directory-grouped tree (`collapsedProjects`) are
* ignored: there are no directory groups to fold anymore.
*/
function parseTreeState(raw) {
	if (typeof raw !== "string" || raw.trim() === "") return EMPTY_TREE_STATE;
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return EMPTY_TREE_STATE;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY_TREE_STATE;
	const collapsed = cleanCollapsed(parsed.collapsedGroups);
	return collapsed.length > 0 ? { collapsedGroups: collapsed } : EMPTY_TREE_STATE;
}
function isGroupCollapsed(state, key) {
	return state.collapsedGroups.includes(key);
}
/** Flip one section's fold; the flipped key moves to the end (most recent). */
function toggleGroupCollapsed(state, key) {
	if (typeof key !== "string" || key.length === 0) return state;
	const open = state.collapsedGroups.includes(key);
	const rest = state.collapsedGroups.filter((entry) => entry !== key);
	return { collapsedGroups: open ? rest : [...rest, key] };
}
/** Read the stored tree state (empty when storage is missing / disabled). */
function readTreeState(storage) {
	if (!storage) return EMPTY_TREE_STATE;
	try {
		return parseTreeState(storage.getItem(SIDEBAR_TREE_STORAGE_KEY));
	} catch {
		return EMPTY_TREE_STATE;
	}
}
/** Persist the tree state; "nothing collapsed" removes the key again. */
function writeTreeState(state, storage) {
	if (!storage) return;
	const collapsed = cleanCollapsed(state.collapsedGroups);
	try {
		if (collapsed.length === 0) storage.removeItem(SIDEBAR_TREE_STORAGE_KEY);
		else storage.setItem(SIDEBAR_TREE_STORAGE_KEY, JSON.stringify({ collapsedGroups: collapsed }));
	} catch {}
}
/** 1-based nesting level of a subagent row (pi-status publishes 1 = direct child). */
function subagentDepth(depth) {
	return typeof depth === "number" && Number.isFinite(depth) && depth >= 1 ? Math.trunc(depth) : 1;
}
/** Left padding (px) of a subagent row at a given nesting level. */
function subagentRowIndent(depth) {
	return 3 + (subagentDepth(depth) - 1) * 10;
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
function cardTitle(input) {
	const fromCard = typeof input.titleFromCard === "string" ? input.titleFromCard : "";
	if (fromCard.length > 0) return fromCard;
	const fromRecord = typeof input.recordTitle === "string" ? input.recordTitle : "";
	if (fromRecord.length > 0) return fromRecord;
	return `Session ${input.agentId.slice(0, 8)}`;
}
/** Guarded `localStorage` accessor (`null` when storage is unavailable). */
function treeStorage() {
	try {
		const candidate = globalThis.localStorage;
		if (candidate && typeof candidate.getItem === "function") return candidate;
	} catch {}
	return null;
}
// pi-panel/pi-web/web.tsx
/**
* pi-panel.sidebar — pi-web plugin browser facet (React 19, built to web.js).
*
* Registers the `Agents` section into the host's `sidebar.left` slot. The
* server facet streams structured agent records + pi-status's ANSI-free web
* card model; this component renders them as native DOM (state dot/spinner,
* chips, context progress bar, native subagent rows) instead of terminal text.
* Collapse clicks map to the shared `toggle` RPC; opening an agent (or one of
* its subagents) delegates to the host session navigation.
*/
const MAX_SUBAGENTS = 8;
const METRIC_LABELS = {
	tokIn: "in",
	tokOut: "out",
	cacheR: "cache",
	cacheW: "cache w",
	cacheHit: "hit",
	cost: "cost",
	todayTok: "today",
	todayCost: "today",
	elapsed: "elapsed",
	elapsedBreakdown: "split",
	ttft: "ttft",
	ttftAvg: "ttft",
	tps: "speed",
	tpsAvg: "speed"
};
const SKIPPED_EXT_KEYS = /* @__PURE__ */ new Set(["pi-title"]);
/** Must match the CSS column-gap of .pi-panel-line and .pi-panel-line-left/right. */
const LINE_GAP_PX = 3;
const CSS = `
.pi-panel-section {
  border-top: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  /* The host's sidebar.left slot is a full-height flex column; fill it and let
     .pi-panel-agents scroll instead of capping the section at half the viewport. */
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  background: var(--bg-elev);
  color: var(--text);
  font-family: var(--sans);
  font-size: 12px;
  line-height: 1.45;
}
.pi-panel-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--border);
  min-width: 0;
}
.pi-panel-title {
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0.01em;
  white-space: nowrap;
}
.pi-panel-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-active);
  color: var(--text-dim);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.pi-panel-running {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent);
  font-size: 10.5px;
  font-weight: 500;
  white-space: nowrap;
}
.pi-panel-running-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
  animation: pi-panel-pulse 1.2s ease-in-out infinite;
}
.pi-panel-running-waiting { color: var(--purple); }
.pi-panel-head-spacer { flex: 1 1 auto; }
.pi-panel-scope {
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-faint);
  border-radius: 999px;
  padding: 1px 6px;
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
}
.pi-panel-scope:hover {
  color: var(--text);
  background: var(--bg-hover);
}
/* Focus ring: the same accent outline the host shadcn buttons (--ring =
   --accent) and the kanban facet use, so keyboard focus is visible here too. */
.pi-panel-scope:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.pi-panel-agents {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 5px 7px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
/* one list section: the collapsible lead group, or the flat list of the rest */
.pi-panel-group {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
/* rule between the lead (bot-flagged) group and the flat agent list below */
.pi-panel-divider {
  flex: 0 0 auto;
  border-top: 1px solid var(--border);
  margin: 3px 2px;
}
.pi-panel-group-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  min-width: 0;
  padding: 2px 3px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
  text-align: left;
  cursor: pointer;
}
.pi-panel-group-toggle:hover,
.pi-panel-group-toggle:focus-visible {
  color: var(--text);
  background: var(--bg-hover);
}
.pi-panel-group-toggle:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-panel-group-name {
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-panel-group-count {
  flex: 0 0 auto;
  color: var(--text-faint);
  font-size: 10px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.pi-panel-group-agents {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  /* indent + guide rail: the lead group's cards read as its children */
  margin-left: 4px;
  padding-left: 6px;
  border-left: 1px solid var(--border);
}
.pi-panel-card {
  border: 1px solid transparent;
  /* host --radius-sm (7px) — the same radius the sidebar's kit buttons use */
  border-radius: var(--radius-sm);
  padding: 4px 6px 5px;
  cursor: pointer;
  min-width: 0;
  outline: none;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.pi-panel-card:hover,
.pi-panel-card:focus-visible {
  background: var(--bg-hover);
}
.pi-panel-card:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.pi-panel-card.selected {
  background: color-mix(in srgb, var(--accent) 13%, transparent);
  border-color: color-mix(in srgb, var(--accent) 38%, transparent);
}
.pi-panel-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 20px;
  overflow: hidden;
}
.pi-panel-state-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-faint);
}
.pi-panel-card.state-gen .pi-panel-state-dot {
  width: 9px;
  height: 9px;
  background: transparent;
  border: 1.5px solid var(--blue);
  border-top-color: transparent;
  animation: pi-panel-spin 0.8s linear infinite;
}
.pi-panel-card.state-done .pi-panel-state-dot {
  background: var(--accent);
}
/* waiting = main session is not generating, but this session still has an
   in-flight subagent. Same ring shape as gen, dashed and slower, in purple so
   it is distinguishable by shape + rhythm and not by color alone. */
.pi-panel-card.state-waiting .pi-panel-state-dot {
  width: 9px;
  height: 9px;
  background: transparent;
  border: 1.5px dashed var(--purple);
  border-top-color: transparent;
  animation: pi-panel-spin 1.2s linear infinite;
}
.pi-panel-agent-title {
  flex: 1 1 auto;
  min-width: 44px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 500;
  font-size: 12px;
}
.pi-panel-badges {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 1px;
  overflow: visible;
}
.pi-panel-chip-icon {
  display: inline-flex;
  align-items: center;
  margin-right: 2px;
}
.pi-panel-chip-icon svg { width: 10px; height: 10px; display: block; }
.pi-panel-chip {
  display: inline-flex;
  align-items: center;
  flex: 0 0 auto;
  gap: 1px;
  overflow: visible;
  white-space: nowrap;
  padding: 0 3px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.55;
  background: color-mix(in srgb, currentColor 13%, transparent);
}
.pi-panel-chip.model {
  font-family: var(--mono);
  font-weight: 400;
  letter-spacing: -0.02em;
}
.pi-panel-chip.ext {
  text-transform: none;
}
.pi-panel-lines {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 2px;
  min-width: 0;
}
.pi-panel-line {
  display: flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow: hidden;
}
.pi-panel-line-left,
.pi-panel-line-right {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 1px 3px;
  min-width: 0;
  overflow: hidden;
}
.pi-panel-line-left {
  flex: 1 1 0;
  min-width: 0;
}
.pi-panel-line-right {
  flex: 0 0 auto;
  margin-left: auto;
  justify-content: flex-end;
}
.pi-panel-item {
  display: inline-flex;
  align-items: center;
  gap: 1px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  line-height: 1.5;
  min-width: 0;
  flex: 0 0 auto;
}
.pi-panel-item-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 11px;
  height: 11px;
  flex: 0 0 auto;
  opacity: 0.72;
}
.pi-panel-item-icon svg {
  width: 11px;
  height: 11px;
  display: block;
}
.pi-panel-item.metric {
  background: color-mix(in srgb, var(--bg-active) 65%, transparent);
  border-radius: 4px;
  padding: 0 2px;
  gap: 1px;
}
.pi-panel-item-label {
  font-size: 9.5px;
  opacity: 0.55;
  text-transform: uppercase;
  letter-spacing: 0.03em;
  font-weight: 600;
}
.pi-panel-item.cwd {
  display: block;
  flex: 1 1 0;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
  text-align: left;
  font-family: var(--mono);
  font-size: 10.5px;
  color: var(--text-dim) !important;
}
.pi-panel-item.cwd > bdi {
  direction: ltr;
  unicode-bidi: isolate;
}
.pi-panel-item.literal {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  opacity: 0.65;
}
.pi-panel-item.estimated { font-style: italic; }
.pi-panel-ctxbar {
  display: inline-flex;
  align-items: center;
  width: 52px;
  height: 5px;
  border-radius: 999px;
  background: var(--bg-active);
  overflow: hidden;
  flex: 0 0 auto;
  vertical-align: middle;
}
.pi-panel-ctxbar-fill {
  height: 100%;
  border-radius: 999px;
  min-width: 0;
}
.pi-panel-subagents {
  margin-top: 3px;
  padding-top: 2px;
  border-top: 1px dashed var(--border);
}
.pi-panel-sub-toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  width: 100%;
  padding: 2px 1px;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-dim);
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}
.pi-panel-sub-toggle:hover { color: var(--text); background: var(--bg-hover); }
.pi-panel-sub-toggle:focus-visible {
  color: var(--text);
  background: var(--bg-hover);
  outline: 2px solid var(--accent);
  outline-offset: 1px;
}
.pi-panel-chevron {
  display: inline-block;
  font-size: 9px;
  line-height: 1;
  transition: transform 0.12s ease;
  transform: rotate(0deg);
}
.pi-panel-chevron.open { transform: rotate(90deg); }
.pi-panel-sub-running {
  color: var(--accent);
  font-size: 10px;
}
.pi-panel-sub-waiting {
  color: var(--purple);
  font-size: 10px;
}
.pi-panel-sub-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 1px 0 1px 11px;
}
.pi-panel-sub-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  padding: 1px 3px;
  border-radius: 4px;
  font-size: 10.5px;
  color: var(--text-dim);
  cursor: pointer;
}
.pi-panel-sub-row:hover { background: var(--bg-hover); color: var(--text); }
.pi-panel-sub-dot {
  flex: 0 0 auto;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--text-faint);
}
.pi-panel-sub-row.status-running .pi-panel-sub-dot {
  background: var(--blue);
  animation: pi-panel-pulse 1.2s ease-in-out infinite;
}
.pi-panel-sub-row.status-queued .pi-panel-sub-dot { background: var(--amber); }
.pi-panel-sub-row.status-completed .pi-panel-sub-dot { background: var(--accent); }
.pi-panel-sub-row.status-error .pi-panel-sub-dot,
.pi-panel-sub-row.status-failed .pi-panel-sub-dot,
.pi-panel-sub-row.status-aborted .pi-panel-sub-dot,
.pi-panel-sub-row.status-stopped .pi-panel-sub-dot { background: var(--red); }
.pi-panel-sub-type {
  flex: 0 0 auto;
  color: var(--amber);
  font-size: 10px;
  font-weight: 500;
}
.pi-panel-sub-desc {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text);
}
.pi-panel-sub-meta {
  flex: 0 0 auto;
  color: var(--text-faint);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.pi-panel-sub-more {
  padding: 1px 3px;
  color: var(--text-faint);
  font-size: 10px;
  font-style: italic;
}
.pi-panel-empty {
  padding: 12px 10px;
  color: var(--text-dim);
  font-size: 11.5px;
  text-align: center;
}
.pi-panel-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
@media (prefers-reduced-motion: reduce) {
  .pi-panel-card.state-gen .pi-panel-state-dot,
  .pi-panel-card.state-waiting .pi-panel-state-dot,
  .pi-panel-running-dot,
  .pi-panel-sub-row.status-running .pi-panel-sub-dot { animation: none; }
}
/* Touch targets: the sidebar column is a drawer below 820px (the same
   breakpoint as the host sidebar drawer and its 40px kit targets), so the
   compact rows step up to >=40px and a card to >=44px there. */
@media (max-width: 820px) {
  .pi-panel-scope,
  .pi-panel-group-toggle,
  .pi-panel-sub-toggle,
  .pi-panel-sub-row { min-height: 40px; }
  .pi-panel-card { min-height: 44px; }
}
@keyframes pi-panel-spin { to { transform: rotate(360deg); } }
@keyframes pi-panel-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.75); }
}
`;
function describeError(error) {
	if (error instanceof Error && error.message.length > 0) return error.message;
	if (typeof error === "string" && error.length > 0) return error;
	return "Unknown error";
}
function cssColor(rgb) {
	return /^\d{1,3};\d{1,3};\d{1,3}$/.test(rgb) ? `rgb(${rgb.replaceAll(";", ",")})` : "currentColor";
}
function formatTokens(n) {
	if (!Number.isFinite(n) || n <= 0) return "0";
	if (n < 1e3) return String(Math.round(n));
	if (n < 1e6) {
		const thousands = (n / 1e3).toFixed(1);
		return thousands === "1000.0" ? "1M" : `${thousands.replace(/\.0$/, "")}k`;
	}
	return `${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M`;
}
function formatDuration(ms) {
	if (!Number.isFinite(ms) || ms <= 0) return "0s";
	const totalSeconds = Math.floor(ms / 1e3);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return minutes === 0 ? `${hours}h` : `${hours}h${minutes}m`;
}
function subagentDuration(sub, now) {
	if (sub.status === "running" || sub.status === "queued") {
		const startedAt = Number.isFinite(sub.startedAt) ? sub.startedAt : 0;
		return formatDuration(Math.max(0, now - startedAt));
	}
	return formatDuration(Number.isFinite(sub.durationMs) ? Math.max(0, sub.durationMs ?? 0) : 0);
}
function compareSubagents(a, b) {
	const startA = Number.isFinite(a.startedAt) ? a.startedAt : 0;
	const startB = Number.isFinite(b.startedAt) ? b.startedAt : 0;
	if (startA !== startB) return startA - startB;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
function itemIsBadge(item) {
	if (item.source === "model.id" || item.source === "thinking") return true;
	if (item.source === "ext-status" && (item.extKey === "service-tier" || item.extKey === "orchestrate")) return true;
	return false;
}
/**
* A chip its render-config module marks `lead` reads BEFORE the title, the way
* the terminal footer puts the leading segment ahead of the session name. It is
* hoisted like a badge, but into `CardView.lead` instead of `CardView.badges`
* (which render after the title). Which module is a lead chip is pi-status's
* decision (`render.modules.<name>.lead`), not this view's.
*/
function itemIsLeadBadge(item) {
	return item.lead === true;
}
function itemIsSkipped(item) {
	if (item.source === "state" || item.source === "session.name") return true;
	if (item.source === "ext-status" && item.extKey !== void 0 && SKIPPED_EXT_KEYS.has(item.extKey)) return true;
	return false;
}
function itemTitle(item) {
	if (item.source === "session.cwd") return item.text;
	if (item.source === "model.id") return `model: ${item.text}`;
	if (item.source === "thinking") return `thinking: ${item.text}`;
	if (item.source === "ext-status" && item.extKey !== void 0) return `${item.extKey}: ${item.text}`;
	return item.text;
}
const SVG_PROPS = {
	viewBox: "0 0 16 16",
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.4,
	strokeLinecap: "round",
	strokeLinejoin: "round",
	"aria-hidden": true
};
function metricIcon(key) {
	switch (key) {
		case "tokIn": return /* @__PURE__ */ jsxs("svg", {
			...SVG_PROPS,
			children: [
				/* @__PURE__ */ jsx("path", { d: "M8 2.5v8" }),
				/* @__PURE__ */ jsx("path", { d: "m5 7.5 3 3 3-3" }),
				/* @__PURE__ */ jsx("path", { d: "M3 13.5h10" })
			]
		});
		case "tokOut": return /* @__PURE__ */ jsxs("svg", {
			...SVG_PROPS,
			children: [
				/* @__PURE__ */ jsx("path", { d: "M8 13.5v-8" }),
				/* @__PURE__ */ jsx("path", { d: "m5 8.5 3-3 3 3" }),
				/* @__PURE__ */ jsx("path", { d: "M3 2.5h10" })
			]
		});
		case "cacheR":
		case "cacheW":
		case "cacheHit": return /* @__PURE__ */ jsxs("svg", {
			...SVG_PROPS,
			children: [
				/* @__PURE__ */ jsx("ellipse", {
					cx: "8",
					cy: "4",
					rx: "4.5",
					ry: "2"
				}),
				/* @__PURE__ */ jsx("path", { d: "M3.5 4v4c0 1.1 2 2 4.5 2s4.5-.9 4.5-2V4" }),
				/* @__PURE__ */ jsx("path", { d: "M3.5 8v4c0 1.1 2 2 4.5 2s4.5-.9 4.5-2V8" })
			]
		});
		case "cost":
		case "todayCost": return /* @__PURE__ */ jsxs("svg", {
			...SVG_PROPS,
			children: [
				/* @__PURE__ */ jsx("circle", {
					cx: "8",
					cy: "8",
					r: "5.5"
				}),
				/* @__PURE__ */ jsx("path", { d: "M9.4 5.6c-.4-.4-.9-.6-1.5-.6-1 0-1.8.6-1.8 1.4 0 .8.7 1.1 1.7 1.4.9.3 1.7.6 1.7 1.4s-.8 1.4-1.8 1.4c-.7 0-1.3-.2-1.8-.7" }),
				/* @__PURE__ */ jsx("path", { d: "M8 3.7v8.6" })
			]
		});
		case "todayTok": return /* @__PURE__ */ jsxs("svg", {
			...SVG_PROPS,
			children: [/* @__PURE__ */ jsx("rect", {
				x: "2.5",
				y: "4",
				width: "11",
				height: "9",
				rx: "1.5"
			}), /* @__PURE__ */ jsx("path", { d: "M2.5 7h11M5.5 2.5v3M10.5 2.5v3" })]
		});
		case "elapsed":
		case "elapsedBreakdown": return /* @__PURE__ */ jsxs("svg", {
			...SVG_PROPS,
			children: [/* @__PURE__ */ jsx("circle", {
				cx: "8",
				cy: "8",
				r: "5.5"
			}), /* @__PURE__ */ jsx("path", { d: "M8 4.7V8l2.1 1.3" })]
		});
		case "ttft":
		case "ttftAvg": return /* @__PURE__ */ jsx("svg", {
			...SVG_PROPS,
			children: /* @__PURE__ */ jsx("path", { d: "M9 1.7 3.8 8.8H8l-.9 5.5 5.1-7.1H8z" })
		});
		case "tps":
		case "tpsAvg": return /* @__PURE__ */ jsxs("svg", {
			...SVG_PROPS,
			children: [
				/* @__PURE__ */ jsx("path", { d: "M2.7 11.2a5.8 5.8 0 1 1 10.6 0" }),
				/* @__PURE__ */ jsx("path", { d: "M8 8.3 10.4 5.9" }),
				/* @__PURE__ */ jsx("circle", {
					cx: "8",
					cy: "8.3",
					r: "1"
				})
			]
		});
		default: return null;
	}
}
function branchIcon() {
	return /* @__PURE__ */ jsxs("svg", {
		...SVG_PROPS,
		children: [
			/* @__PURE__ */ jsx("circle", {
				cx: "4",
				cy: "3.5",
				r: "1.4"
			}),
			/* @__PURE__ */ jsx("circle", {
				cx: "4",
				cy: "12.5",
				r: "1.4"
			}),
			/* @__PURE__ */ jsx("circle", {
				cx: "12",
				cy: "5.2",
				r: "1.4"
			}),
			/* @__PURE__ */ jsx("path", { d: "M4 4.9v6.2M12 6.6c0 2.3-3.7 2.5-8 2.4" })
		]
	});
}
function orchestrateIcon() {
	return /* @__PURE__ */ jsxs("svg", {
		...SVG_PROPS,
		children: [/* @__PURE__ */ jsx("circle", {
			cx: "8",
			cy: "8",
			r: "2.1"
		}), /* @__PURE__ */ jsx("path", { d: "M8 2.3v1.5M8 12.2v1.5M2.3 8h1.5M12.2 8h1.5M4 4l1 1M11 11l1 1M12 4l-1 1M5 11l-1 1" })]
	});
}
function fitItemProps(item) {
	return {
		"data-fit-item": "1",
		"data-priority": item.priority
	};
}
function renderItem(item, key) {
	const color = cssColor(item.color);
	const style = { color };
	const classNameParts = ["pi-panel-item"];
	if (item.source === "session.cwd") classNameParts.push("cwd");
	else if (item.source === "literal") classNameParts.push("literal");
	else if (METRIC_LABELS[item.key] !== void 0 || item.source.startsWith("usage.")) classNameParts.push("metric");
	if (item.estimated) classNameParts.push("estimated");
	if (item.bar !== void 0) {
		const pct = item.bar.percent;
		const clamped = pct === null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
		return /* @__PURE__ */ jsx("span", {
			className: "pi-panel-ctxbar",
			title: pct === null ? "context usage: ?" : `context ${Math.round(clamped)}%${item.estimated ? " (estimated)" : ""}`,
			...fitItemProps(item),
			children: /* @__PURE__ */ jsx("span", {
				className: "pi-panel-ctxbar-fill",
				style: {
					width: `${clamped}%`,
					background: color
				}
			})
		}, key);
	}
	if (item.source === "session.cwd") return /* @__PURE__ */ jsx("span", {
		className: classNameParts.join(" "),
		"data-source": item.source,
		title: itemTitle(item),
		...fitItemProps(item),
		children: /* @__PURE__ */ jsx("bdi", {
			dir: "ltr",
			children: item.text
		})
	}, key);
	if (item.source === "footer.branch") return /* @__PURE__ */ jsxs("span", {
		className: "pi-panel-chip branch",
		style: { color },
		title: itemTitle(item),
		...fitItemProps(item),
		children: [/* @__PURE__ */ jsx("span", {
			className: "pi-panel-chip-icon",
			children: branchIcon()
		}), item.text]
	}, key);
	const label = METRIC_LABELS[item.key];
	if (label !== void 0) {
		const icon = metricIcon(item.key);
		return /* @__PURE__ */ jsxs("span", {
			className: classNameParts.join(" "),
			"data-source": item.source,
			title: `${label}: ${item.text}`,
			style,
			...fitItemProps(item),
			children: [icon !== null ? /* @__PURE__ */ jsx("span", {
				className: "pi-panel-item-icon",
				"aria-label": label,
				children: icon
			}) : /* @__PURE__ */ jsx("span", {
				className: "pi-panel-item-label",
				children: label
			}), /* @__PURE__ */ jsx("span", { children: item.text })]
		}, key);
	}
	return /* @__PURE__ */ jsx("span", {
		className: classNameParts.join(" "),
		"data-source": item.source,
		title: itemTitle(item),
		style,
		...fitItemProps(item),
		children: item.text
	}, key);
}
function renderBadge(item, key, placement = "header") {
	const color = cssColor(item.color);
	const classes = ["pi-panel-chip"];
	if (item.source === "model.id") classes.push("model");
	else if (item.source === "ext-status") classes.push("ext");
	const text = item.text;
	const icon = item.source === "ext-status" && item.extKey === "orchestrate" ? orchestrateIcon() : null;
	const fitProps = placement === "header" ? {
		"data-fit-badge": "1",
		"data-priority": item.priority
	} : {
		"data-fit-item": "1",
		"data-priority": item.priority
	};
	return /* @__PURE__ */ jsxs("span", {
		className: classes.join(" "),
		style: { color },
		title: itemTitle(item),
		...fitProps,
		children: [icon !== null ? /* @__PURE__ */ jsx("span", {
			className: "pi-panel-chip-icon",
			"aria-label": "orchestrate",
			children: icon
		}) : null, text]
	}, key);
}
function cardView(agent) {
	const lead = [];
	const badges = [];
	const lines = [];
	let titleFromCard = "";
	const web = agent.card;
	if (web !== void 0 && Array.isArray(web.lines)) for (let lineIndex = 0; lineIndex < web.lines.length; lineIndex += 1) {
		const line = web.lines[lineIndex];
		if (!line || typeof line !== "object") continue;
		const filterItems = (items) => {
			if (!Array.isArray(items)) return [];
			const kept = [];
			for (const item of items) {
				if (!item || typeof item !== "object") continue;
				if (item.source === "session.name" && item.text.length > 0 && titleFromCard.length === 0) titleFromCard = item.text;
				if (itemIsSkipped(item)) continue;
				if (lineIndex === 0 && itemIsLeadBadge(item)) {
					lead.push(item);
					continue;
				}
				if (lineIndex === 0 && itemIsBadge(item)) {
					badges.push(item);
					continue;
				}
				kept.push(item);
			}
			return kept;
		};
		const next = {};
		if (Array.isArray(line.full)) {
			const full = filterItems(line.full);
			if (full.length > 0) next.full = full;
		} else {
			const left = filterItems(line.left);
			const right = filterItems(line.right);
			if (left.length > 0) next.left = left;
			if (right.length > 0) next.right = right;
		}
		if (next.full !== void 0 || next.left !== void 0 || next.right !== void 0) lines.push(next);
	}
	return {
		title: cardTitle({
			titleFromCard,
			recordTitle: agent.title,
			agentId: agent.agentId
		}),
		lead,
		badges,
		lines
	};
}
const LINE_ITEM_SELECTOR = "[data-fit-item]";
const BADGE_SELECTOR = "[data-fit-badge]";
function visibleWidthOf(side) {
	let width = 0;
	let count = 0;
	for (const el of side.querySelectorAll(LINE_ITEM_SELECTOR)) {
		if (el.style.display === "none") continue;
		count += 1;
		if (el.classList.contains("cwd")) continue;
		width += el.getBoundingClientRect().width;
	}
	return {
		width,
		count
	};
}
function sideHasVisibleItems(side) {
	for (const el of side.querySelectorAll(LINE_ITEM_SELECTOR)) if (el.style.display !== "none") return true;
	return false;
}
/**
* Hide whole items lowest-priority-first until the rendered line fits; never
* shrink a non-path item. The cwd item is flexible and ellipsizes from the
* left, so it is excluded from the width budget.
*/
function fitLineDom(node) {
	const items = [...node.querySelectorAll(LINE_ITEM_SELECTOR)];
	for (const item of items) item.style.display = "";
	const sides = [...node.querySelectorAll("[data-fit-side]")];
	const refreshSides = () => {
		for (const side of sides) side.style.display = sideHasVisibleItems(side) ? "" : "none";
	};
	refreshSides();
	const overflow = () => {
		refreshSides();
		const present = sides.filter((side) => side.style.display !== "none");
		let total = 0;
		for (const side of present) {
			const { width, count } = visibleWidthOf(side);
			total += width + Math.max(0, count - 1) * LINE_GAP_PX;
		}
		if (present.length > 1) total += LINE_GAP_PX * (present.length - 1);
		return total - node.clientWidth;
	};
	if (overflow() <= .5) return;
	const candidates = items.filter((item) => !item.classList.contains("cwd")).sort((a, b) => Number(a.dataset.priority) - Number(b.dataset.priority));
	for (const item of candidates) {
		if (overflow() <= .5) break;
		item.style.display = "none";
	}
	refreshSides();
}
function fitHeadDom(node) {
	const badges = [...node.querySelectorAll(BADGE_SELECTOR)];
	for (const badge of badges) badge.style.display = "";
	let guard = 0;
	while (node.scrollWidth > node.clientWidth + .5 && guard < badges.length) {
		guard += 1;
		const visible = badges.filter((badge) => badge.style.display !== "none").sort((a, b) => Number(a.dataset.priority) - Number(b.dataset.priority));
		if (visible.length === 0) break;
		visible[0].style.display = "none";
	}
}
function CardLine({ line, renderInline }) {
	const ref = useRef(null);
	useLayoutEffect(() => {
		const node = ref.current;
		if (node) fitLineDom(node);
	}, [line]);
	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		const fit = () => fitLineDom(node);
		fit();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(fit);
		observer.observe(node);
		return () => observer.disconnect();
	}, [line]);
	if (line.full !== void 0) return /* @__PURE__ */ jsx("div", {
		className: "pi-panel-line",
		ref,
		children: /* @__PURE__ */ jsx("div", {
			className: "pi-panel-line-left",
			"data-fit-side": "1",
			children: line.full.map(renderInline)
		})
	});
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-panel-line",
		ref,
		children: [line.left !== void 0 && line.left.length > 0 && /* @__PURE__ */ jsx("div", {
			className: "pi-panel-line-left",
			"data-fit-side": "1",
			children: line.left.map(renderInline)
		}), line.right !== void 0 && line.right.length > 0 && /* @__PURE__ */ jsx("div", {
			className: "pi-panel-line-right",
			"data-fit-side": "1",
			children: line.right.map(renderInline)
		})]
	});
}
/** Screen-reader label per rendered state (the state dot itself is aria-hidden). */
const STATE_LABEL = {
	idle: "idle",
	gen: "running",
	waiting: "waiting for subagents",
	done: "done"
};
function AgentCard({ agent, now, collapsed, selected, onToggle, onOpen }) {
	const view = useMemo(() => cardView(agent), [agent]);
	const cardState = agentRenderState(agent) || "idle";
	const headRef = useRef(null);
	useLayoutEffect(() => {
		const node = headRef.current;
		if (node) fitHeadDom(node);
	}, [view]);
	useEffect(() => {
		const node = headRef.current;
		if (!node) return;
		const fit = () => fitHeadDom(node);
		fit();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(fit);
		observer.observe(node);
		return () => observer.disconnect();
	}, [view]);
	const subagents = useMemo(() => Array.isArray(agent.subagents) ? agent.subagents.slice().sort(compareSubagents) : [], [agent.subagents]);
	const runningSubagents = subagents.filter((sub) => sub.status === "running" || sub.status === "queued").length;
	const hiddenSubagents = Math.max(0, subagents.length - MAX_SUBAGENTS);
	const shownSubagents = subagents.slice(0, MAX_SUBAGENTS);
	const renderInline = (item, itemIndex) => itemIsBadge(item) ? renderBadge(item, `i-${itemIndex}`, "item") : renderItem(item, `i-${itemIndex}`);
	return /* @__PURE__ */ jsxs("div", {
		className: [
			"pi-panel-card",
			`state-${cardState}`,
			selected ? "selected" : ""
		].filter((part) => part.length > 0).join(" "),
		role: "button",
		tabIndex: 0,
		onClick: () => onOpen(agent.agentId),
		onKeyDown: (event) => {
			if (event.key === "Enter" || event.key === " ") {
				event.preventDefault();
				onOpen(agent.agentId);
			}
		},
		title: agent.cwd !== void 0 ? `${view.title}\n${agent.cwd}` : view.title,
		children: [
			/* @__PURE__ */ jsxs("div", {
				className: "pi-panel-card-head",
				ref: headRef,
				children: [
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-state-dot",
						"aria-hidden": "true"
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-sr-only",
						children: STATE_LABEL[cardState]
					}),
					view.lead.length > 0 && /* @__PURE__ */ jsx("span", {
						className: "pi-panel-badges",
						children: view.lead.map((item, index) => renderBadge(item, `lead-${index}`, "header"))
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-agent-title",
						children: view.title
					}),
					view.badges.length > 0 && /* @__PURE__ */ jsx("span", {
						className: "pi-panel-badges",
						children: view.badges.map((item, index) => renderBadge(item, `badge-${index}`, "header"))
					})
				]
			}),
			view.lines.length > 0 && /* @__PURE__ */ jsx("div", {
				className: "pi-panel-lines",
				children: view.lines.map((line, index) => /* @__PURE__ */ jsx(CardLine, {
					line,
					renderInline
				}, index))
			}),
			subagents.length > 0 && /* @__PURE__ */ jsxs("div", {
				className: "pi-panel-subagents",
				children: [/* @__PURE__ */ jsxs("button", {
					type: "button",
					className: "pi-panel-sub-toggle",
					onClick: (event) => {
						event.stopPropagation();
						onToggle(agent.agentId);
					},
					children: [
						/* @__PURE__ */ jsx("span", {
							className: `pi-panel-chevron ${collapsed ? "" : "open"}`,
							children: "▸"
						}),
						/* @__PURE__ */ jsxs("span", { children: ["Subagents · ", subagents.length] }),
						runningSubagents > 0 && /* @__PURE__ */ jsxs("span", {
							className: "pi-panel-sub-running",
							children: [runningSubagents, " running"]
						})
					]
				}), !collapsed && /* @__PURE__ */ jsxs("div", {
					className: "pi-panel-sub-list",
					children: [shownSubagents.map((sub) => /* @__PURE__ */ jsxs("div", {
						className: `pi-panel-sub-row status-${sub.status}`,
						title: sub.description ?? sub.type ?? sub.id,
						"data-subagent-session": sub.sessionId,
						style: { paddingLeft: `${subagentRowIndent(sub.depth)}px` },
						onClick: (event) => {
							event.stopPropagation();
							onOpen(sub.sessionId ?? agent.agentId);
						},
						children: [
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-dot",
								"aria-hidden": "true"
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-type",
								children: sub.type ?? "agent"
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-desc",
								children: sub.description ?? sub.id
							}),
							sub.tokens !== void 0 && sub.tokens > 0 && /* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-meta",
								children: formatTokens(sub.tokens)
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-sub-meta",
								children: subagentDuration(sub, now)
							})
						]
					}, sub.id)), hiddenSubagents > 0 && /* @__PURE__ */ jsxs("div", {
						className: "pi-panel-sub-more",
						children: [
							"+",
							hiddenSubagents,
							" more"
						]
					})]
				})]
			})
		]
	});
}
function Sidebar({ plugin, host }) {
	const [frame, setFrame] = useState(null);
	const [scopeMode, setScopeMode] = useState("auto");
	const [now, setNow] = useState(() => Date.now());
	const [tree, setTree] = useState(() => readTreeState(treeStorage()));
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;
	useEffect(() => {
		let active = true;
		setFrame(null);
		const query = scopeMode === "all" ? { scope: "all" } : {};
		const conn = eventsRef.current.open("frames", query);
		const off = conn.on("frame", (data) => {
			if (!active) return;
			if (typeof data !== "object" || data === null) return;
			const next = data;
			if (!Array.isArray(next.agents)) return;
			setFrame(next);
		});
		return () => {
			active = false;
			try {
				off();
			} catch {}
			try {
				conn.close();
			} catch {}
		};
	}, [scopeMode]);
	const hasTimedSubagents = useMemo(() => {
		if (frame === null) return false;
		return frame.agents.some((agent) => (agent.subagents ?? []).some((sub) => sub.status === "running" || sub.status === "queued"));
	}, [frame]);
	useEffect(() => {
		if (!hasTimedSubagents) return;
		const timer = setInterval(() => setNow(Date.now()), 1e3);
		return () => clearInterval(timer);
	}, [hasTimedSubagents]);
	const collapsedSet = useMemo(() => {
		return new Set(frame?.collapsed ?? []);
	}, [frame]);
	const selectedKeys = useMemo(() => {
		const keys = /* @__PURE__ */ new Set();
		const selected = host.selectedSession;
		if (selected !== null && selected !== void 0) {
			if (typeof selected.id === "string" && selected.id.length > 0) keys.add(selected.id);
			if (selected.pid !== void 0 && selected.pid !== null) keys.add(String(selected.pid));
		}
		return keys;
	}, [host.selectedSession]);
	const handleToggle = (agentId) => {
		const rpc = plugin.rpc;
		Promise.resolve().then(() => rpc.call("toggle", { agentId })).catch((error) => {
			host.toast(`Toggle failed: ${describeError(error)}`, "error");
		});
	};
	const handleGroupToggle = (key) => {
		const next = toggleGroupCollapsed(tree, key);
		setTree(next);
		writeTreeState(next, treeStorage());
	};
	const handleOpen = (agentId) => {
		host.openSession(agentId);
	};
	const totalAgents = frame?.totalAgents ?? 0;
	const genCount = frame?.genCount ?? 0;
	const waitingCount = frame?.waitingCount ?? 0;
	const storeCount = frame?.storeRecordCount ?? 0;
	const scope = frame?.scope;
	const showAllToggle = scope !== void 0 && scope.mode === "auto" && scope.hasTmux && storeCount > totalAgents;
	const showTmuxToggle = scope !== void 0 && scope.mode === "all" && scope.hasTmux;
	let body;
	if (frame === null) body = /* @__PURE__ */ jsx("div", {
		className: "pi-panel-empty",
		children: "Loading agents…"
	});
	else if (frame.agents.length === 0) body = /* @__PURE__ */ jsx("div", {
		className: "pi-panel-empty",
		children: "No active agents"
	});
	else body = sidebarSections(frame.agents).map((section) => {
		const foldable = section.label.length > 0;
		const groupCollapsed = foldable && isGroupCollapsed(tree, section.key);
		const cards = section.agents.map((agent) => {
			const selected = selectedKeys.has(agent.agentId) || selectedKeys.has(String(agent.pid));
			return /* @__PURE__ */ jsx(AgentCard, {
				agent,
				now,
				collapsed: collapsedSet.has(agent.agentId),
				selected,
				onToggle: handleToggle,
				onOpen: handleOpen
			}, agent.agentId);
		});
		return /* @__PURE__ */ jsxs(Fragment, { children: [section.dividerBefore && /* @__PURE__ */ jsx("div", {
			className: "pi-panel-divider",
			role: "separator"
		}), /* @__PURE__ */ jsxs("div", {
			className: "pi-panel-group",
			"data-group": section.key,
			children: [foldable && /* @__PURE__ */ jsxs("button", {
				type: "button",
				className: "pi-panel-group-toggle",
				"aria-expanded": !groupCollapsed,
				title: section.label,
				onClick: () => handleGroupToggle(section.key),
				children: [
					/* @__PURE__ */ jsx("span", {
						className: `pi-panel-chevron ${groupCollapsed ? "" : "open"}`,
						children: "▸"
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-group-name",
						children: section.label
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-group-count",
						children: section.agents.length
					}),
					section.running > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-panel-sub-running",
						children: [section.running, " running"]
					}),
					section.waiting > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-panel-sub-waiting",
						children: [section.waiting, " waiting"]
					})
				]
			}), !groupCollapsed && (foldable ? /* @__PURE__ */ jsx("div", {
				className: "pi-panel-group-agents",
				children: cards
			}) : cards)]
		})] }, section.key);
	});
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-panel-section",
		children: [
			/* @__PURE__ */ jsx("style", { children: CSS }),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-panel-head",
				children: [
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-title",
						children: "Pi agents"
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-count",
						children: totalAgents
					}),
					genCount > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-panel-running",
						children: [
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-running-dot",
								"aria-hidden": "true"
							}),
							genCount,
							" running"
						]
					}),
					waitingCount > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-panel-running pi-panel-running-waiting",
						children: [
							/* @__PURE__ */ jsx("span", {
								className: "pi-panel-running-dot",
								"aria-hidden": "true"
							}),
							waitingCount,
							" waiting"
						]
					}),
					/* @__PURE__ */ jsx("span", { className: "pi-panel-head-spacer" }),
					showAllToggle && /* @__PURE__ */ jsxs("button", {
						type: "button",
						className: "pi-panel-scope",
						title: `Showing active tmux scope (${totalAgents} of ${storeCount} live pi-status records)`,
						onClick: () => setScopeMode("all"),
						children: ["all ", storeCount]
					}),
					showTmuxToggle && /* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-panel-scope",
						title: "Show only the active tmux server, like the tmux sidebar",
						onClick: () => setScopeMode("auto"),
						children: "tmux only"
					})
				]
			}),
			/* @__PURE__ */ jsx("div", {
				className: "pi-panel-agents",
				children: body
			})
		]
	});
}
async function activate(ctx) {
	const dispose = ctx.slots.register("sidebar.left", {
		id: "pi-panel.sidebar",
		order: 50
	}, Sidebar);
	return () => {
		if (typeof dispose === "function") dispose();
	};
}
export { Sidebar, activate };
