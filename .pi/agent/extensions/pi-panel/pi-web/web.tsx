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
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, CSSProperties, ReactNode } from "react";
import {
	agentRenderState,
	cardTitle,
	isGroupCollapsed,
	readTreeState,
	sidebarSections,
	subagentRowIndent,
	toggleGroupCollapsed,
	treeStorage,
	writeTreeState,
	type SidebarTreeState,
} from "./tree.ts";

interface WebCardBar {
	percent: number | null;
	cells: number;
	estimated?: boolean;
}

interface WebCardItem {
	key: string;
	source: string;
	text: string;
	color: string;
	group: number;
	priority: number;
	extKey?: string;
	lead?: boolean;
	estimated?: boolean;
	bar?: WebCardBar;
	truncate?: "start" | "end";
}

interface WebCardLine {
	left?: WebCardItem[];
	right?: WebCardItem[];
	full?: WebCardItem[];
}

interface WebCard {
	version: number;
	lines: WebCardLine[];
}

interface SubagentSnapshot {
	id: string;
	type?: string;
	description?: string;
	status: string;
	depth?: number;
	startedAt: number;
	completedAt?: number;
	durationMs?: number;
	tokens?: number;
	error?: string;
	/** the subagent's own pi session file, when it has one */
	sessionFile?: string;
	/** child session uuid resolved by the server facet; selects the subagent's own session */
	sessionId?: string;
}

type RenderState = "idle" | "gen" | "waiting" | "done";

interface WebAgent {
	agentId: string;
	pid: number;
	sessionId: string;
	state: "idle" | "gen" | "done";
	/**
	 * State to draw, normalized by the server (`idle|gen|waiting|done`).
	 * Optional: an older server facet omits it, so the card falls back to
	 * `state` (exactly what was shown before). `gen` always wins.
	 */
	renderState?: RenderState;
	updatedAt: number;
	lastDoneAt?: number;
	title?: string;
	cwd?: string;
	worktree?: { root: string; name: string; branch?: string; linked: boolean };
	tmux?: { serverId: string; windowId: string; paneId: string };
	subagents?: SubagentSnapshot[];
	usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; cost: number; total: number };
	context?: { tokens: number; window: number; percent: number };
	card: WebCard;
}

interface FrameScope {
	mode: "auto" | "all";
	tmuxScoped: boolean;
	serverId: string | null;
	hasTmux: boolean;
}

interface AgentsFrame {
	seq: number;
	scope: FrameScope;
	storeRecordCount: number;
	totalAgents: number;
	genCount: number;
	/** Agents only waiting on their subagents; absent from an older server facet. */
	waitingCount?: number;
	collapsed: string[];
	agents: WebAgent[];
}

interface PluginEventConnection {
	on(event: string, handler: (data: unknown) => void): () => void;
	close(): void;
}

interface PluginClient {
	name: string;
	version: string;
	title: string;
	rpc: {
		call<T = unknown>(method: string, params?: unknown): Promise<T>;
	};
	events: {
		open(stream: string, query?: Record<string, string>): PluginEventConnection;
	};
	host?: {
		openSession(agentId: string): void;
		toast(text: string, kind?: "error" | "info" | "success"): void;
	};
}

interface SlotHostProps {
	selectedSession: { id: string; pid?: number | null } | null;
	openSession(agentId: string): void;
	toast(text: string, kind?: "error" | "info" | "success"): void;
}

interface SlotProps {
	plugin: PluginClient;
	host: SlotHostProps;
}

interface PluginWebContext {
	readonly name: string;
	readonly version: string;
	readonly title: string;
	slots: {
		register(
			slot: string,
			options: { id: string; order?: number },
			component: ComponentType<SlotProps>,
		): () => void;
	};
}

const MAX_SUBAGENTS = 8;
const METRIC_LABELS: Record<string, string> = {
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
	tpsAvg: "speed",
};
const SKIPPED_EXT_KEYS = new Set(["pi-title"]);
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

function describeError(error: unknown): string {
	if (error instanceof Error && error.message.length > 0) return error.message;
	if (typeof error === "string" && error.length > 0) return error;
	return "Unknown error";
}

function cssColor(rgb: string): string {
	return /^\d{1,3};\d{1,3};\d{1,3}$/.test(rgb) ? `rgb(${rgb.replaceAll(";", ",")})` : "currentColor";
}

function formatTokens(n: number): string {
	if (!Number.isFinite(n) || n <= 0) return "0";
	if (n < 1000) return String(Math.round(n));
	if (n < 1_000_000) {
		const thousands = (n / 1000).toFixed(1);
		return thousands === "1000.0" ? "1M" : `${thousands.replace(/\.0$/, "")}k`;
	}
	const millions = (n / 1_000_000).toFixed(1);
	return `${millions.replace(/\.0$/, "")}M`;
}

function formatDuration(ms: number): string {
	if (!Number.isFinite(ms) || ms <= 0) return "0s";
	const totalSeconds = Math.floor(ms / 1000);
	if (totalSeconds < 60) return `${totalSeconds}s`;
	const totalMinutes = Math.floor(totalSeconds / 60);
	if (totalMinutes < 60) return `${totalMinutes}m`;
	const hours = Math.floor(totalMinutes / 60);
	const minutes = totalMinutes % 60;
	return minutes === 0 ? `${hours}h` : `${hours}h${minutes}m`;
}

function subagentDuration(sub: SubagentSnapshot, now: number): string {
	if (sub.status === "running" || sub.status === "queued") {
		const startedAt = Number.isFinite(sub.startedAt) ? sub.startedAt : 0;
		return formatDuration(Math.max(0, now - startedAt));
	}
	return formatDuration(Number.isFinite(sub.durationMs) ? Math.max(0, sub.durationMs ?? 0) : 0);
}

function compareSubagents(a: SubagentSnapshot, b: SubagentSnapshot): number {
	const startA = Number.isFinite(a.startedAt) ? a.startedAt : 0;
	const startB = Number.isFinite(b.startedAt) ? b.startedAt : 0;
	if (startA !== startB) return startA - startB;
	return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function itemIsBadge(item: WebCardItem): boolean {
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
function itemIsLeadBadge(item: WebCardItem): boolean {
	return item.lead === true;
}

function itemIsSkipped(item: WebCardItem): boolean {
	if (item.source === "state" || item.source === "session.name") return true;
	if (item.source === "ext-status" && item.extKey !== undefined && SKIPPED_EXT_KEYS.has(item.extKey)) return true;
	return false;
}

function itemTitle(item: WebCardItem): string {
	if (item.source === "session.cwd") return item.text;
	if (item.source === "model.id") return `model: ${item.text}`;
	if (item.source === "thinking") return `thinking: ${item.text}`;
	if (item.source === "ext-status" && item.extKey !== undefined) return `${item.extKey}: ${item.text}`;
	return item.text;
}

const SVG_PROPS = {
	viewBox: "0 0 16 16",
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.4,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
	"aria-hidden": true,
};

function metricIcon(key: string): ReactNode | null {
	switch (key) {
		case "tokIn":
			return (
				<svg {...SVG_PROPS}>
					<path d="M8 2.5v8" />
					<path d="m5 7.5 3 3 3-3" />
					<path d="M3 13.5h10" />
				</svg>
			);
		case "tokOut":
			return (
				<svg {...SVG_PROPS}>
					<path d="M8 13.5v-8" />
					<path d="m5 8.5 3-3 3 3" />
					<path d="M3 2.5h10" />
				</svg>
			);
		case "cacheR":
		case "cacheW":
		case "cacheHit":
			return (
				<svg {...SVG_PROPS}>
					<ellipse cx="8" cy="4" rx="4.5" ry="2" />
					<path d="M3.5 4v4c0 1.1 2 2 4.5 2s4.5-.9 4.5-2V4" />
					<path d="M3.5 8v4c0 1.1 2 2 4.5 2s4.5-.9 4.5-2V8" />
				</svg>
			);
		case "cost":
		case "todayCost":
			return (
				<svg {...SVG_PROPS}>
					<circle cx="8" cy="8" r="5.5" />
					<path d="M9.4 5.6c-.4-.4-.9-.6-1.5-.6-1 0-1.8.6-1.8 1.4 0 .8.7 1.1 1.7 1.4.9.3 1.7.6 1.7 1.4s-.8 1.4-1.8 1.4c-.7 0-1.3-.2-1.8-.7" />
					<path d="M8 3.7v8.6" />
				</svg>
			);
		case "todayTok":
			return (
				<svg {...SVG_PROPS}>
					<rect x="2.5" y="4" width="11" height="9" rx="1.5" />
					<path d="M2.5 7h11M5.5 2.5v3M10.5 2.5v3" />
				</svg>
			);
		case "elapsed":
		case "elapsedBreakdown":
			return (
				<svg {...SVG_PROPS}>
					<circle cx="8" cy="8" r="5.5" />
					<path d="M8 4.7V8l2.1 1.3" />
				</svg>
			);
		case "ttft":
		case "ttftAvg":
			return (
				<svg {...SVG_PROPS}>
					<path d="M9 1.7 3.8 8.8H8l-.9 5.5 5.1-7.1H8z" />
				</svg>
			);
		case "tps":
		case "tpsAvg":
			return (
				<svg {...SVG_PROPS}>
					<path d="M2.7 11.2a5.8 5.8 0 1 1 10.6 0" />
					<path d="M8 8.3 10.4 5.9" />
					<circle cx="8" cy="8.3" r="1" />
				</svg>
			);
		default:
			return null;
	}
}

function branchIcon(): ReactNode {
	return (
		<svg {...SVG_PROPS}>
			<circle cx="4" cy="3.5" r="1.4" />
			<circle cx="4" cy="12.5" r="1.4" />
			<circle cx="12" cy="5.2" r="1.4" />
			<path d="M4 4.9v6.2M12 6.6c0 2.3-3.7 2.5-8 2.4" />
		</svg>
	);
}

function orchestrateIcon(): ReactNode {
	return (
		<svg {...SVG_PROPS}>
			<circle cx="8" cy="8" r="2.1" />
			<path d="M8 2.3v1.5M8 12.2v1.5M2.3 8h1.5M12.2 8h1.5M4 4l1 1M11 11l1 1M12 4l-1 1M5 11l-1 1" />
		</svg>
	);
}

function fitItemProps(item: WebCardItem): { "data-fit-item": string; "data-priority": number } {
	return { "data-fit-item": "1", "data-priority": item.priority };
}

function renderItem(item: WebCardItem, key: string): ReactNode {
	const color = cssColor(item.color);
	const style: CSSProperties = { color };
	const classNameParts = ["pi-panel-item"];
	if (item.source === "session.cwd") classNameParts.push("cwd");
	else if (item.source === "literal") classNameParts.push("literal");
	else if (METRIC_LABELS[item.key] !== undefined || item.source.startsWith("usage.")) classNameParts.push("metric");
	if (item.estimated) classNameParts.push("estimated");
	if (item.bar !== undefined) {
		const pct = item.bar.percent;
		const clamped = pct === null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
		return (
			<span
				key={key}
				className="pi-panel-ctxbar"
				title={pct === null ? "context usage: ?" : `context ${Math.round(clamped)}%${item.estimated ? " (estimated)" : ""}`}
				{...fitItemProps(item)}
			>
				<span
					className="pi-panel-ctxbar-fill"
					style={{ width: `${clamped}%`, background: color }}
				/>
			</span>
		);
	}
	if (item.source === "session.cwd") {
		return (
			<span
				key={key}
				className={classNameParts.join(" ")}
				data-source={item.source}
				title={itemTitle(item)}
				{...fitItemProps(item)}
			>
				<bdi dir="ltr">{item.text}</bdi>
			</span>
		);
	}
	if (item.source === "footer.branch") {
		return (
			<span
				key={key}
				className="pi-panel-chip branch"
				style={{ color }}
				title={itemTitle(item)}
				{...fitItemProps(item)}
			>
				<span className="pi-panel-chip-icon">{branchIcon()}</span>
				{item.text}
			</span>
		);
	}
	const label = METRIC_LABELS[item.key];
	if (label !== undefined) {
		const icon = metricIcon(item.key);
		return (
			<span
				key={key}
				className={classNameParts.join(" ")}
				data-source={item.source}
				title={`${label}: ${item.text}`}
				style={style}
				{...fitItemProps(item)}
			>
				{icon !== null
					? <span className="pi-panel-item-icon" aria-label={label}>{icon}</span>
					: <span className="pi-panel-item-label">{label}</span>}
				<span>{item.text}</span>
			</span>
		);
	}
	return (
		<span
			key={key}
			className={classNameParts.join(" ")}
			data-source={item.source}
			title={itemTitle(item)}
			style={style}
			{...fitItemProps(item)}
		>
			{item.text}
		</span>
	);
}

function renderBadge(item: WebCardItem, key: string, placement: "header" | "item" = "header"): ReactNode {
	const color = cssColor(item.color);
	const classes = ["pi-panel-chip"];
	if (item.source === "model.id") classes.push("model");
	else if (item.source === "ext-status") classes.push("ext");
	const text = item.text;
	const icon = item.source === "ext-status" && item.extKey === "orchestrate" ? orchestrateIcon() : null;
	const fitProps = placement === "header"
		? { "data-fit-badge": "1", "data-priority": item.priority }
		: { "data-fit-item": "1", "data-priority": item.priority };
	return (
		<span
			key={key}
			className={classes.join(" ")}
			style={{ color }}
			title={itemTitle(item)}
			{...fitProps}
		>
			{icon !== null
				? <span className="pi-panel-chip-icon" aria-label="orchestrate">{icon}</span>
				: null}
			{text}
		</span>
	);
}

interface CardView {
	title: string;
	/** header chips rendered before the title (the render config's `lead` modules) */
	lead: WebCardItem[];
	badges: WebCardItem[];
	lines: WebCardLine[];
}

function cardView(agent: WebAgent): CardView {
	const lead: WebCardItem[] = [];
	const badges: WebCardItem[] = [];
	const lines: WebCardLine[] = [];
	let titleFromCard = "";
	const web = agent.card;
	if (web !== undefined && Array.isArray(web.lines)) {
		for (let lineIndex = 0; lineIndex < web.lines.length; lineIndex += 1) {
			const line = web.lines[lineIndex];
			if (!line || typeof line !== "object") continue;
			const filterItems = (items: WebCardItem[] | undefined): WebCardItem[] => {
				if (!Array.isArray(items)) return [];
				const kept: WebCardItem[] = [];
				for (const item of items) {
					if (!item || typeof item !== "object") continue;
					if (item.source === "session.name" && item.text.length > 0 && titleFromCard.length === 0) {
						titleFromCard = item.text;
					}
					if (itemIsSkipped(item)) continue;
					// The configured badges stay in the header only when they come
					// from the first line; later lines keep their own layout (e.g.
					// `swarm` stays on the cwd/branch line where the config put it).
					// A `lead` chip is part of the first row too: without this it
					// would be the only survivor of line 0 (state/title/ext-status
					// are dropped or hoisted above) and show up as a row of its own.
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
			const next: WebCardLine = {};
			if (Array.isArray(line.full)) {
				const full = filterItems(line.full);
				if (full.length > 0) next.full = full;
			} else {
				const left = filterItems(line.left);
				const right = filterItems(line.right);
				if (left.length > 0) next.left = left;
				if (right.length > 0) next.right = right;
			}
			if (next.full !== undefined || next.left !== undefined || next.right !== undefined) lines.push(next);
		}
	}
	// The card's own `session.name` item wins (it is what the tmux card body
	// draws); `agent.title` is pi-status's `record.title` fallback.
	const title = cardTitle({ titleFromCard, recordTitle: agent.title, agentId: agent.agentId });
	return { title, lead, badges, lines };
}

const LINE_ITEM_SELECTOR = "[data-fit-item]";
const BADGE_SELECTOR = "[data-fit-badge]";

function visibleWidthOf(side: HTMLElement): { width: number; count: number } {
	let width = 0;
	let count = 0;
	for (const el of side.querySelectorAll<HTMLElement>(LINE_ITEM_SELECTOR)) {
		if (el.style.display === "none") continue;
		count += 1;
		if (el.classList.contains("cwd")) continue;
		width += el.getBoundingClientRect().width;
	}
	return { width, count };
}

function sideHasVisibleItems(side: HTMLElement): boolean {
	for (const el of side.querySelectorAll<HTMLElement>(LINE_ITEM_SELECTOR)) {
		if (el.style.display !== "none") return true;
	}
	return false;
}

/**
 * Hide whole items lowest-priority-first until the rendered line fits; never
 * shrink a non-path item. The cwd item is flexible and ellipsizes from the
 * left, so it is excluded from the width budget.
 */
function fitLineDom(node: HTMLElement): void {
	const items = [...node.querySelectorAll<HTMLElement>(LINE_ITEM_SELECTOR)];
	for (const item of items) item.style.display = "";
	const sides = [...node.querySelectorAll<HTMLElement>("[data-fit-side]")];
	const refreshSides = (): void => {
		for (const side of sides) {
			side.style.display = sideHasVisibleItems(side) ? "" : "none";
		}
	};
	refreshSides();
	const overflow = (): number => {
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
	if (overflow() <= 0.5) return;
	const candidates = items
		.filter((item) => !item.classList.contains("cwd"))
		.sort((a, b) => Number(a.dataset.priority) - Number(b.dataset.priority));
	for (const item of candidates) {
		if (overflow() <= 0.5) break;
		item.style.display = "none";
	}
	refreshSides();
}

function fitHeadDom(node: HTMLElement): void {
	const badges = [...node.querySelectorAll<HTMLElement>(BADGE_SELECTOR)];
	for (const badge of badges) badge.style.display = "";
	let guard = 0;
	while (node.scrollWidth > node.clientWidth + 0.5 && guard < badges.length) {
		guard += 1;
		const visible = badges
			.filter((badge) => badge.style.display !== "none")
			.sort((a, b) => Number(a.dataset.priority) - Number(b.dataset.priority));
		if (visible.length === 0) break;
		visible[0]!.style.display = "none";
	}
}

function CardLine({ line, renderInline }: {
	line: WebCardLine;
	renderInline: (item: WebCardItem, itemIndex: number) => ReactNode;
}) {
	const ref = useRef<HTMLDivElement | null>(null);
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
	if (line.full !== undefined) {
		return (
			<div className="pi-panel-line" ref={ref}>
				<div className="pi-panel-line-left" data-fit-side="1">
					{line.full.map(renderInline)}
				</div>
			</div>
		);
	}
	return (
		<div className="pi-panel-line" ref={ref}>
			{line.left !== undefined && line.left.length > 0 && (
				<div className="pi-panel-line-left" data-fit-side="1">
					{line.left.map(renderInline)}
				</div>
			)}
			{line.right !== undefined && line.right.length > 0 && (
				<div className="pi-panel-line-right" data-fit-side="1">
					{line.right.map(renderInline)}
				</div>
			)}
		</div>
	);
}

interface AgentCardProps {
	agent: WebAgent;
	now: number;
	collapsed: boolean;
	selected: boolean;
	onToggle: (agentId: string) => void;
	onOpen: (agentId: string) => void;
}

/** Screen-reader label per rendered state (the state dot itself is aria-hidden). */
const STATE_LABEL: Record<RenderState, string> = {
	idle: "idle",
	gen: "running",
	waiting: "waiting for subagents",
	done: "done",
};

function AgentCard({ agent, now, collapsed, selected, onToggle, onOpen }: AgentCardProps) {
	const view = useMemo(() => cardView(agent), [agent]);
	// The state to draw comes from the ONE implementation (`tree.ts`
	// `agentRenderState` = pi-status's `effectiveRecordState`, the rule that also
	// orders and groups this list and drives the tmux sidebar), so the dot, the
	// sr label, the spinner and the sort can never disagree. An agent with no
	// state at all draws (and ranks) like `idle`.
	const cardState = (agentRenderState(agent) || "idle") as RenderState;
	const headRef = useRef<HTMLDivElement | null>(null);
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
	const subagents = useMemo(
		() => (Array.isArray(agent.subagents) ? agent.subagents.slice().sort(compareSubagents) : []),
		[agent.subagents],
	);
	// Same rule as the tmux sidebar (`sidebar.ts` subagent header) and pi-status's
	// "busy" derivation: a queued subagent is still in flight, so it counts as
	// running. Counting only `running` would show fewer than the terminal pane.
	const runningSubagents = subagents.filter(
		(sub) => sub.status === "running" || sub.status === "queued",
	).length;
	const hiddenSubagents = Math.max(0, subagents.length - MAX_SUBAGENTS);
	const shownSubagents = subagents.slice(0, MAX_SUBAGENTS);

	const renderInline = (item: WebCardItem, itemIndex: number): ReactNode =>
		itemIsBadge(item) ? renderBadge(item, `i-${itemIndex}`, "item") : renderItem(item, `i-${itemIndex}`);

	return (
		<div
			className={[
				"pi-panel-card",
				`state-${cardState}`,
				selected ? "selected" : "",
			].filter((part) => part.length > 0).join(" ")}
			role="button"
			tabIndex={0}
			onClick={() => onOpen(agent.agentId)}
			onKeyDown={(event) => {
				if (event.key === "Enter" || event.key === " ") {
					event.preventDefault();
					onOpen(agent.agentId);
				}
			}}
			title={agent.cwd !== undefined ? `${view.title}\n${agent.cwd}` : view.title}
		>
			<div className="pi-panel-card-head" ref={headRef}>
				<span className="pi-panel-state-dot" aria-hidden="true" />
				<span className="pi-panel-sr-only">{STATE_LABEL[cardState]}</span>
				{view.lead.length > 0 && (
					<span className="pi-panel-badges">
						{view.lead.map((item, index) => renderBadge(item, `lead-${index}`, "header"))}
					</span>
				)}
				<span className="pi-panel-agent-title">{view.title}</span>
				{view.badges.length > 0 && (
					<span className="pi-panel-badges">
						{view.badges.map((item, index) => renderBadge(item, `badge-${index}`, "header"))}
					</span>
				)}
			</div>
			{view.lines.length > 0 && (
				<div className="pi-panel-lines">
					{view.lines.map((line, index) => (
						<CardLine key={index} line={line} renderInline={renderInline} />
					))}
				</div>
			)}
			{subagents.length > 0 && (
				<div className="pi-panel-subagents">
					<button
						type="button"
						className="pi-panel-sub-toggle"
						onClick={(event) => {
							event.stopPropagation();
							onToggle(agent.agentId);
						}}
					>
						<span className={`pi-panel-chevron ${collapsed ? "" : "open"}`}>▸</span>
						<span>Subagents · {subagents.length}</span>
						{runningSubagents > 0 && (
							<span className="pi-panel-sub-running">{runningSubagents} running</span>
						)}
					</button>
					{!collapsed && (
						<div className="pi-panel-sub-list">
							{shownSubagents.map((sub) => (
								<div
									key={sub.id}
									className={`pi-panel-sub-row status-${sub.status}`}
									title={sub.description ?? sub.type ?? sub.id}
									data-subagent-session={sub.sessionId}
									// Nested subagents (depth > 1) indent one step further, like the tmux sidebar.
									style={{ paddingLeft: `${subagentRowIndent(sub.depth)}px` }}
									onClick={(event) => {
										event.stopPropagation();
										onOpen(sub.sessionId ?? agent.agentId);
									}}
								>
									<span className="pi-panel-sub-dot" aria-hidden="true" />
									<span className="pi-panel-sub-type">{sub.type ?? "agent"}</span>
									<span className="pi-panel-sub-desc">{sub.description ?? sub.id}</span>
									{sub.tokens !== undefined && sub.tokens > 0 && (
										<span className="pi-panel-sub-meta">{formatTokens(sub.tokens)}</span>
									)}
									<span className="pi-panel-sub-meta">{subagentDuration(sub, now)}</span>
								</div>
							))}
							{hiddenSubagents > 0 && (
								<div className="pi-panel-sub-more">+{hiddenSubagents} more</div>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);
}

export function Sidebar({ plugin, host }: SlotProps) {
	const [frame, setFrame] = useState<AgentsFrame | null>(null);
	const [scopeMode, setScopeMode] = useState<"auto" | "all">("auto");
	const [now, setNow] = useState<number>(() => Date.now());
	// The lead group fold is browser-local (the subagent fold is shared with the
	// terminal sidebar through the `toggle` RPC, so it is not duplicated here).
	const [tree, setTree] = useState<SidebarTreeState>(() => readTreeState(treeStorage()));
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;

	// One SSE subscription per scope; structured frames arrive on store or
	// collapse-state changes (no terminal-text frame polling).
	useEffect(() => {
		let active = true;
		setFrame(null);
		const query = scopeMode === "all" ? { scope: "all" } : {};
		const conn = eventsRef.current.open("frames", query);
		const off = conn.on("frame", (data) => {
			if (!active) return;
			if (typeof data !== "object" || data === null) return;
			const next = data as AgentsFrame;
			if (!Array.isArray(next.agents)) return;
			setFrame(next);
		});
		return () => {
			active = false;
			try {
				off();
			} catch {
				// ignore
			}
			try {
				conn.close();
			} catch {
				// ignore
			}
		};
	}, [scopeMode]);

	// Running/queued subagent durations are derived from startedAt on the
	// client, so a local 1 s clock keeps them moving even when no frame arrives.
	const hasTimedSubagents = useMemo(() => {
		if (frame === null) return false;
		return frame.agents.some((agent) =>
			(agent.subagents ?? []).some((sub) => sub.status === "running" || sub.status === "queued"),
		);
	}, [frame]);
	useEffect(() => {
		if (!hasTimedSubagents) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [hasTimedSubagents]);

	const collapsedSet = useMemo(() => {
		return new Set(frame?.collapsed ?? []);
	}, [frame]);

	const selectedKeys = useMemo(() => {
		const keys = new Set<string>();
		const selected = host.selectedSession;
		if (selected !== null && selected !== undefined) {
			if (typeof selected.id === "string" && selected.id.length > 0) keys.add(selected.id);
			if (selected.pid !== undefined && selected.pid !== null) keys.add(String(selected.pid));
		}
		return keys;
	}, [host.selectedSession]);

	const handleToggle = (agentId: string) => {
		const rpc = plugin.rpc;
		void Promise.resolve()
			.then(() => rpc.call("toggle", { agentId }))
			.catch((error: unknown) => {
				host.toast(`Toggle failed: ${describeError(error)}`, "error");
			});
	};

	const handleGroupToggle = (key: string) => {
		const next = toggleGroupCollapsed(tree, key);
		setTree(next);
		writeTreeState(next, treeStorage());
	};

	const handleOpen = (agentId: string) => {
		host.openSession(agentId);
	};

	const totalAgents = frame?.totalAgents ?? 0;
	const genCount = frame?.genCount ?? 0;
	const waitingCount = frame?.waitingCount ?? 0;
	const storeCount = frame?.storeRecordCount ?? 0;
	const scope = frame?.scope;
	const showAllToggle = scope !== undefined
		&& scope.mode === "auto"
		&& scope.hasTmux
		&& storeCount > totalAgents;
	const showTmuxToggle = scope !== undefined
		&& scope.mode === "all"
		&& scope.hasTmux;

	let body: ReactNode;
	if (frame === null) {
		body = <div className="pi-panel-empty">Loading agents…</div>;
	} else if (frame.agents.length === 0) {
		body = <div className="pi-panel-empty">No active agents</div>;
	} else {
		// Same shape as the tmux sidebar: a flat list of agent cards in the sidebar's
		// own recency order, with the agents whose card model carries a `lead` item
		// (the generic lead slot — a bot/identity mark) lifted into a labelled,
		// collapsible `Bots` group on top and a rule separating it from the rest.
		// Agents are never grouped by cwd: the flat part renders the cards
		// directly under its wrapper, with no header and no fold.
		body = sidebarSections(frame.agents).map((section) => {
			const foldable = section.label.length > 0;
			const groupCollapsed = foldable && isGroupCollapsed(tree, section.key);
			const cards = section.agents.map((agent) => {
				const selected =
					selectedKeys.has(agent.agentId) || selectedKeys.has(String(agent.pid));
				return (
					<AgentCard
						key={agent.agentId}
						agent={agent}
						now={now}
						collapsed={collapsedSet.has(agent.agentId)}
						selected={selected}
						onToggle={handleToggle}
						onOpen={handleOpen}
					/>
				);
			});
			return (
				<Fragment key={section.key}>
					{section.dividerBefore && <div className="pi-panel-divider" role="separator" />}
					<div className="pi-panel-group" data-group={section.key}>
						{foldable && (
							<button
								type="button"
								className="pi-panel-group-toggle"
								aria-expanded={!groupCollapsed}
								title={section.label}
								onClick={() => handleGroupToggle(section.key)}
							>
								<span className={`pi-panel-chevron ${groupCollapsed ? "" : "open"}`}>▸</span>
								<span className="pi-panel-group-name">{section.label}</span>
								<span className="pi-panel-group-count">{section.agents.length}</span>
								{section.running > 0 && (
									<span className="pi-panel-sub-running">{section.running} running</span>
								)}
								{section.waiting > 0 && (
									<span className="pi-panel-sub-waiting">{section.waiting} waiting</span>
								)}
							</button>
						)}
						{!groupCollapsed &&
							(foldable ? <div className="pi-panel-group-agents">{cards}</div> : cards)}
					</div>
				</Fragment>
			);
		});
	}

	return (
		<div className="pi-panel-section">
			<style>{CSS}</style>
			<div className="pi-panel-head">
				<span className="pi-panel-title">Pi agents</span>
				<span className="pi-panel-count">{totalAgents}</span>
				{genCount > 0 && (
					<span className="pi-panel-running">
						<span className="pi-panel-running-dot" aria-hidden="true" />
						{genCount} running
					</span>
				)}
				{waitingCount > 0 && (
					<span className="pi-panel-running pi-panel-running-waiting">
						<span className="pi-panel-running-dot" aria-hidden="true" />
						{waitingCount} waiting
					</span>
				)}
				<span className="pi-panel-head-spacer" />
				{showAllToggle && (
					<button
						type="button"
						className="pi-panel-scope"
						title={`Showing active tmux scope (${totalAgents} of ${storeCount} live pi-status records)`}
						onClick={() => setScopeMode("all")}
					>
						all {storeCount}
					</button>
				)}
				{showTmuxToggle && (
					<button
						type="button"
						className="pi-panel-scope"
						title="Show only the active tmux server, like the tmux sidebar"
						onClick={() => setScopeMode("auto")}
					>
						tmux only
					</button>
				)}
			</div>
			<div className="pi-panel-agents">{body}</div>
		</div>
	);
}

export async function activate(ctx: PluginWebContext): Promise<() => void> {
	const dispose = ctx.slots.register("sidebar.left", { id: "pi-panel.sidebar", order: 50 }, Sidebar);
	return () => {
		if (typeof dispose === "function") dispose();
	};
}
