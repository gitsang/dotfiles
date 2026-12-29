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
import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, CSSProperties, ReactNode } from "react";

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
}

interface WebAgent {
	agentId: string;
	pid: number;
	sessionId: string;
	state: "idle" | "gen" | "done";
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
const DEFAULT_MAX_COLS = 40;
const PX_PER_COL = 6.4;

const CSS = `
.pi-panel-section {
  border-top: 1px solid var(--border, #222b36);
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 50vh;
  background: var(--bg-elev, #10151b);
  color: var(--text, #e7ecf2);
  font-family: var(--sans, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif);
  font-size: 12px;
  line-height: 1.45;
}
.pi-panel-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 7px 10px;
  border-bottom: 1px solid var(--border, #222b36);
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
  background: var(--bg-active, #202a37);
  color: var(--text-dim, #9aa7b6);
  font-size: 10.5px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.pi-panel-running {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent, #4cc38a);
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
.pi-panel-head-spacer { flex: 1 1 auto; }
.pi-panel-scope {
  border: 1px solid var(--border, #222b36);
  background: transparent;
  color: var(--text-faint, #6c7887);
  border-radius: 999px;
  padding: 1px 6px;
  font-size: 10px;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
}
.pi-panel-scope:hover {
  color: var(--text, #e7ecf2);
  background: var(--bg-hover, #1c2430);
}
.pi-panel-agents {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 5px 7px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.pi-panel-card {
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 4px 6px 5px;
  cursor: pointer;
  min-width: 0;
  outline: none;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.pi-panel-card:hover,
.pi-panel-card:focus-visible {
  background: var(--bg-hover, #1c2430);
}
.pi-panel-card.selected {
  background: color-mix(in srgb, var(--accent, #4cc38a) 13%, transparent);
  border-color: color-mix(in srgb, var(--accent, #4cc38a) 38%, transparent);
}
.pi-panel-card-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  min-height: 20px;
}
.pi-panel-state-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--text-faint, #6c7887);
}
.pi-panel-card.state-gen .pi-panel-state-dot {
  width: 9px;
  height: 9px;
  background: transparent;
  border: 1.5px solid var(--blue, #5aa9e6);
  border-top-color: transparent;
  animation: pi-panel-spin 0.8s linear infinite;
}
.pi-panel-card.state-done .pi-panel-state-dot {
  background: var(--accent, #4cc38a);
}
.pi-panel-agent-title {
  flex: 1 1 auto;
  min-width: 0;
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
  gap: 3px;
  max-width: 58%;
  overflow: hidden;
}
.pi-panel-chip-icon {
  display: inline-flex;
  align-items: center;
  margin-right: 2px;
}
.pi-panel-chip-icon svg { width: 10px; height: 10px; display: block; }
.pi-panel-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  max-width: 120px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0 5px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 500;
  line-height: 1.55;
  background: color-mix(in srgb, currentColor 13%, transparent);
}
.pi-panel-chip.model {
  font-family: var(--mono, ui-monospace, monospace);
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
  gap: 6px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow: hidden;
}
.pi-panel-line-left,
.pi-panel-line-right {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 2px 6px;
  min-width: 0;
  overflow: hidden;
}
.pi-panel-line-left {
  flex: 1 1 auto;
}
.pi-panel-line-right {
  flex: 0 1 auto;
  margin-left: auto;
  justify-content: flex-end;
  max-width: 100%;
}
.pi-panel-item {
  display: inline-flex;
  align-items: center;
  gap: 3px;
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
  width: 12px;
  height: 12px;
  flex: 0 0 auto;
  opacity: 0.72;
}
.pi-panel-item-icon svg {
  width: 12px;
  height: 12px;
  display: block;
}
.pi-panel-item.metric {
  background: color-mix(in srgb, var(--bg-active, #202a37) 65%, transparent);
  border-radius: 4px;
  padding: 0 4px;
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
  font-family: var(--mono, ui-monospace, monospace);
  font-size: 10.5px;
  color: var(--text-dim, #9aa7b6) !important;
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
  background: var(--bg-active, #202a37);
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
  border-top: 1px dashed var(--border, #222b36);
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
  color: var(--text-dim, #9aa7b6);
  font-size: 10.5px;
  text-align: left;
  cursor: pointer;
}
.pi-panel-sub-toggle:hover { color: var(--text, #e7ecf2); background: var(--bg-hover, #1c2430); }
.pi-panel-chevron {
  display: inline-block;
  font-size: 9px;
  line-height: 1;
  transition: transform 0.12s ease;
  transform: rotate(0deg);
}
.pi-panel-chevron.open { transform: rotate(90deg); }
.pi-panel-sub-running {
  color: var(--accent, #4cc38a);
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
  color: var(--text-dim, #9aa7b6);
  cursor: pointer;
}
.pi-panel-sub-row:hover { background: var(--bg-hover, #1c2430); color: var(--text, #e7ecf2); }
.pi-panel-sub-dot {
  flex: 0 0 auto;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--text-faint, #6c7887);
}
.pi-panel-sub-row.status-running .pi-panel-sub-dot {
  background: var(--blue, #5aa9e6);
  animation: pi-panel-pulse 1.2s ease-in-out infinite;
}
.pi-panel-sub-row.status-queued .pi-panel-sub-dot { background: var(--amber, #e6b450); }
.pi-panel-sub-row.status-completed .pi-panel-sub-dot { background: var(--accent, #4cc38a); }
.pi-panel-sub-row.status-error .pi-panel-sub-dot,
.pi-panel-sub-row.status-failed .pi-panel-sub-dot,
.pi-panel-sub-row.status-aborted .pi-panel-sub-dot,
.pi-panel-sub-row.status-stopped .pi-panel-sub-dot { background: var(--red, #e5534b); }
.pi-panel-sub-type {
  flex: 0 0 auto;
  color: var(--amber, #e6b450);
  font-size: 10px;
  font-weight: 500;
}
.pi-panel-sub-desc {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text, #e7ecf2);
}
.pi-panel-sub-meta {
  flex: 0 0 auto;
  color: var(--text-faint, #6c7887);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.pi-panel-sub-more {
  padding: 1px 3px;
  color: var(--text-faint, #6c7887);
  font-size: 10px;
  font-style: italic;
}
.pi-panel-empty {
  padding: 12px 10px;
  color: var(--text-dim, #9aa7b6);
  font-size: 11.5px;
  text-align: center;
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

function isWideCodePoint(cp: number): boolean {
	return (
		(cp >= 0x1100 && cp <= 0x115f) ||
		(cp >= 0x2e80 && cp <= 0xa4cf) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe30 && cp <= 0xfe4f) ||
		(cp >= 0xff00 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	);
}

function textCols(text: string): number {
	let cols = 0;
	for (const ch of text) {
		const cp = ch.codePointAt(0) ?? 0;
		if (cp >= 0x300 && cp <= 0x36f) continue;
		cols += isWideCodePoint(cp) ? 2 : 1;
	}
	return cols;
}

function itemCols(item: WebCardItem): number {
	if (item.bar !== undefined) return 8;
	if (item.source === "session.cwd") return 10;
	const base = Math.min(textCols(item.text), 22);
	if (METRIC_LABELS[item.key] !== undefined) return base + 3;
	if (
		item.source === "model.id" ||
		item.source === "thinking" ||
		item.source === "footer.branch" ||
		item.source === "ext-status"
	) {
		return base + 3;
	}
	return base;
}

function lineItemsWidth(line: WebCardLine): number {
	if (line.full !== undefined) {
		const items = line.full;
		if (items.length === 0) return 0;
		return items.reduce((sum, item) => sum + itemCols(item), 0) + (items.length - 1);
	}
	const left = line.left ?? [];
	const right = line.right ?? [];
	const leftWidth = left.reduce((sum, item) => sum + itemCols(item), 0) + Math.max(0, left.length - 1);
	const rightWidth = right.reduce((sum, item) => sum + itemCols(item), 0) + Math.max(0, right.length - 1);
	if (left.length > 0 && right.length > 0) return leftWidth + 1 + rightWidth;
	return leftWidth + rightWidth;
}

/** Drop lowest-priority (<90) items until the line fits the measured width. */
function fitWebLine(line: WebCardLine, maxCols: number): WebCardLine {
	if (lineItemsWidth(line) <= maxCols) return line;
	const candidates: Array<{ item: WebCardItem; order: number }> = [];
	let order = 0;
	const collect = (items: WebCardItem[] | undefined): void => {
		for (const item of items ?? []) {
			if (item.priority < 90) candidates.push({ item, order: order++ });
			else order += 1;
		}
	};
	if (line.full !== undefined) collect(line.full);
	else {
		collect(line.left);
		collect(line.right);
	}
	candidates.sort((a, b) => a.item.priority - b.item.priority || a.order - b.order);
	const removed = new Set<WebCardItem>();
	for (const candidate of candidates) {
		removed.add(candidate.item);
		const filtered: WebCardLine = {};
		if (line.full !== undefined) {
			const full = line.full.filter((item) => !removed.has(item));
			if (full.length > 0) filtered.full = full;
		} else {
			const left = (line.left ?? []).filter((item) => !removed.has(item));
			const right = (line.right ?? []).filter((item) => !removed.has(item));
			if (left.length > 0) filtered.left = left;
			if (right.length > 0) filtered.right = right;
		}
		if (lineItemsWidth(filtered) <= maxCols) return filtered;
	}
	const filtered: WebCardLine = {};
	if (line.full !== undefined) {
		const full = line.full.filter((item) => !removed.has(item));
		if (full.length > 0) filtered.full = full;
	} else {
		const left = (line.left ?? []).filter((item) => !removed.has(item));
		const right = (line.right ?? []).filter((item) => !removed.has(item));
		if (left.length > 0) filtered.left = left;
		if (right.length > 0) filtered.right = right;
	}
	return filtered;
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
			>
				<span
					className="pi-panel-ctxbar-fill"
					style={{ width: `${clamped}%`, background: color }}
				/>
			</span>
		);
	}
	if (item.source === "footer.branch") {
		return (
			<span key={key} className="pi-panel-chip branch" style={{ color }} title={itemTitle(item)}>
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
			>
				{icon !== null
					? <span className="pi-panel-item-icon" aria-label={label}>{icon}</span>
					: <span className="pi-panel-item-label">{label}</span>}
				<span style={style}>{item.text}</span>
			</span>
		);
	}
	return (
		<span key={key} className={classNameParts.join(" ")} data-source={item.source} title={itemTitle(item)} style={style}>
			{item.text}
		</span>
	);
}

function renderBadge(item: WebCardItem, key: string): ReactNode {
	const color = cssColor(item.color);
	const classes = ["pi-panel-chip"];
	if (item.source === "model.id") classes.push("model");
	else if (item.source === "ext-status") classes.push("ext");
	let text = item.text;
	if (item.source === "thinking") text = `thinking ${item.text}`;
	return (
		<span
			key={key}
			className={classes.join(" ")}
			style={{ color }}
			title={itemTitle(item)}
		>
			{text}
		</span>
	);
}

interface CardView {
	title: string;
	badges: WebCardItem[];
	lines: WebCardLine[];
}

function cardView(agent: WebAgent): CardView {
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
	const title = agent.title && agent.title.length > 0
		? agent.title
		: titleFromCard.length > 0
			? titleFromCard
			: `Session ${agent.agentId.slice(0, 8)}`;
	return { title, badges, lines };
}

interface AgentCardProps {
	agent: WebAgent;
	now: number;
	collapsed: boolean;
	selected: boolean;
	maxCols: number;
	onToggle: (agentId: string) => void;
	onOpen: (agentId: string) => void;
}

function AgentCard({ agent, now, collapsed, selected, maxCols, onToggle, onOpen }: AgentCardProps) {
	const view = useMemo(() => cardView(agent), [agent]);
	const lines = useMemo(
		() => view.lines.map((line) => fitWebLine(line, maxCols)).filter((line) => line.full !== undefined || line.left !== undefined || line.right !== undefined),
		[view.lines, maxCols],
	);
	const subagents = useMemo(
		() => (Array.isArray(agent.subagents) ? agent.subagents.slice().sort(compareSubagents) : []),
		[agent.subagents],
	);
	const runningSubagents = subagents.filter((sub) => sub.status === "running").length;
	const hiddenSubagents = Math.max(0, subagents.length - MAX_SUBAGENTS);
	const shownSubagents = subagents.slice(0, MAX_SUBAGENTS);

	const renderLine = (line: WebCardLine, index: number): ReactNode => {
		const renderInline = (item: WebCardItem, itemIndex: number): ReactNode =>
			itemIsBadge(item) ? renderBadge(item, `${index}-${itemIndex}`) : renderItem(item, `${index}-${itemIndex}`);
		if (line.full !== undefined) {
			return (
				<div className="pi-panel-line" key={index}>
					<div className="pi-panel-line-left">
						{line.full.map(renderInline)}
					</div>
				</div>
			);
		}
		return (
			<div className="pi-panel-line" key={index}>
				{line.left !== undefined && line.left.length > 0 && (
					<div className="pi-panel-line-left">
						{line.left.map(renderInline)}
					</div>
				)}
				{line.right !== undefined && line.right.length > 0 && (
					<div className="pi-panel-line-right">
						{line.right.map(renderInline)}
					</div>
				)}
			</div>
		);
	};

	return (
		<div
			className={[
				"pi-panel-card",
				`state-${agent.state}`,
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
			<div className="pi-panel-card-head">
				<span className="pi-panel-state-dot" aria-hidden="true" />
				<span className="pi-panel-agent-title">{view.title}</span>
				{view.badges.length > 0 && (
					<span className="pi-panel-badges">
						{view.badges.map((item, index) => renderBadge(item, `badge-${index}`))}
					</span>
				)}
			</div>
			{lines.length > 0 && (
				<div className="pi-panel-lines">{lines.map(renderLine)}</div>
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
									onClick={(event) => {
										event.stopPropagation();
										onOpen(agent.agentId);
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
	const [maxCols, setMaxCols] = useState<number>(DEFAULT_MAX_COLS);
	const sectionRef = useRef<HTMLDivElement | null>(null);
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;

	// Measure the real sidebar width and translate it to approximate terminal
	// columns so low-priority card items can be hidden before they overflow.
	useEffect(() => {
		const node = sectionRef.current;
		if (!node) return;
		const measure = () => {
			const widthPx = node.clientWidth;
			if (!Number.isFinite(widthPx) || widthPx <= 0) return;
			const next = Math.max(14, Math.floor((widthPx - 20) / PX_PER_COL));
			setMaxCols((prev) => (prev === next ? prev : next));
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(measure);
		observer.observe(node);
		return () => observer.disconnect();
	}, []);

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

	const handleOpen = (agentId: string) => {
		host.openSession(agentId);
	};

	const totalAgents = frame?.totalAgents ?? 0;
	const genCount = frame?.genCount ?? 0;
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
		body = frame.agents.map((agent) => {
			const selected =
				selectedKeys.has(agent.agentId) || selectedKeys.has(String(agent.pid));
			return (
				<AgentCard
					key={agent.agentId}
					agent={agent}
					now={now}
					collapsed={collapsedSet.has(agent.agentId)}
					selected={selected}
					maxCols={maxCols}
					onToggle={handleToggle}
					onOpen={handleOpen}
				/>
			);
		});
	}

	return (
		<div className="pi-panel-section" ref={sectionRef}>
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
