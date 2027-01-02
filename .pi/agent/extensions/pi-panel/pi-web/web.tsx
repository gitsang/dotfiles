/**
 * pi-panel.sidebar — pi-web plugin browser facet (React 19, built to web.js).
 *
 * Registers the `Agents` section into the host's `sidebar.left` slot. The
 * server facet streams structured agent records + pi-status's ANSI-free web
 * card model; this component renders them as native DOM (state dot/spinner,
 * chips, context progress bar, native subagent rows) instead of terminal text.
 * Collapse clicks map to the shared `toggle` RPC; opening an agent (or one of
 * its subagents) delegates to the host session navigation.
 *
 * The chrome is Tailwind + the host's vendored shadcn/ui primitives (`Card`,
 * `Button`, `Badge`, `Collapsible`, `Separator`, `Progress`, `Empty`) with
 * lucide icons; only `react`, this directory's `./tree.ts`, the `cn` class
 * merger and the host `@/components/ui/*` modules it renders are imported (the
 * host provides React through its import map; the build helper externalizes
 * it). `./web.css` is the plugin's Tailwind v4 sheet: the bundler compiles it
 * with the host's Tailwind and inlines it as a string (see
 * `pi-web/scripts/build-plugin-web.mjs`), so the sidebar renders its own
 * styles into `<style data-plugin-css="pi-panel.sidebar">` and the host
 * stylesheet is never touched.
 *
 * What stays hand-written (the "no shadcn equivalent" whitelist): the DOM-fit
 * algorithm (`fitLineDom` / `fitHeadDom`: hide whole items lowest-priority-
 * first until a line fits — its `data-fit-*` / `data-priority` markers and the
 * `cwd` class are read by that code, not by CSS), the state-dot shapes/rhythm
 * (gen solid ring, waiting dashed purple ring, subagent pulse — the keyframes
 * live in `const CSS` below), and the self-scrolling agent column (an
 * `overflow-y-auto` box, never a `ScrollArea`: the fit measurement reads
 * `clientWidth` of boxes inside it).
 */
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, CSSProperties, ReactNode } from "react";
import { cn } from "cn";
import {
	ArrowDown,
	ArrowUp,
	Calendar,
	ChevronRight,
	CircleDollarSign,
	Clock,
	Database,
	Gauge,
	GitBranch,
	Import,
	Terminal,
	Workflow,
	Zap,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";
import sidebarTw from "./web.css";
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

/**
 * One `frames` SSE payload. The server facet still describes the scope it
 * selected (`scope`, `storeRecordCount`); the sidebar always asks for the
 * default (active tmux server) scope, so it reads neither.
 */
interface AgentsFrame {
	seq: number;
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
		openImport(): void;
		openStartCli(): void;
	};
}

interface SlotHostProps {
	selectedSession: { id: string; pid?: number | null } | null;
	openSession(agentId: string): void;
	toast(text: string, kind?: "error" | "info" | "success"): void;
	/** Host dialogs: the sidebar header's Import / Start CLI buttons. */
	openImport(): void;
	openStartCli(): void;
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
/** Must match the `gap-[3px]` utility on `.pi-panel-line` and `.pi-panel-line-left/right`. */
const LINE_GAP_PX = 3;

/**
 * What Tailwind utilities can not express: the two keyframes the state dots
 * animate with, plus the reduced-motion switch that turns them off. Every
 * colour, spacing, radius, border and layout rule of the facet is a utility in
 * this file over the compiled sheet `web.css` ships (`<style
 * data-plugin-css="pi-panel.sidebar">`); nothing here styles a component's
 * appearance, so no unlayered rule can shadow a utility.
 */
const CSS = `
@keyframes pi-panel-spin { to { transform: rotate(360deg); } }
@keyframes pi-panel-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(0.75); }
}
/* The shapes + rhythm of the state dots are the whitelisted hand-drawn bit
   (shape AND rhythm differ per state, not colour alone); reduced motion turns
   the three animations and the chevron rotation off. */
@media (prefers-reduced-motion: reduce) {
  .pi-panel-state-dot,
  .pi-panel-running-dot,
  .pi-panel-sub-dot,
  .pi-panel-chevron { animation: none; transition: none; }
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

/**
 * The metric rows' icons. Lucide (the host's icon set) replaced the hand-written
 * SVG glyphs this facet used to ship; the size/opacity wrappers around them are
 * Tailwind utilities at the call site.
 */
function metricIcon(key: string): ReactNode | null {
	switch (key) {
		case "tokIn":
			return <ArrowDown size={11} />;
		case "tokOut":
			return <ArrowUp size={11} />;
		case "cacheR":
		case "cacheW":
		case "cacheHit":
			return <Database size={11} />;
		case "cost":
		case "todayCost":
			return <CircleDollarSign size={11} />;
		case "todayTok":
			return <Calendar size={11} />;
		case "elapsed":
		case "elapsedBreakdown":
			return <Clock size={11} />;
		case "ttft":
		case "ttftAvg":
			return <Zap size={11} />;
		case "tps":
		case "tpsAvg":
			return <Gauge size={11} />;
		default:
			return null;
	}
}

/** The leading icon of a chip (branch row, orchestrate ext-status badge). */
function branchIcon(): ReactNode {
	return <GitBranch size={10} />;
}

function orchestrateIcon(): ReactNode {
	return <Workflow size={10} />;
}

function fitItemProps(item: WebCardItem): { "data-fit-item": string; "data-priority": number } {
	return { "data-fit-item": "1", "data-priority": item.priority };
}

/**
 * A card row item (was the `.pi-panel-item` CSS family). `data-fit-item` /
 * `data-priority` and the `cwd` class are the DOM-fit algorithm's markers
 * (`fitLineDom` / `visibleWidthOf`), not styling hooks: they stay on the same
 * elements while the look moves to utilities.
 */
function itemClasses(item: WebCardItem): string {
	// The cwd item is the one flexible row: it ellipsizes from the left
	// (`direction: rtl` + `text-align: left` + an ltr `<bdi>`), matching the
	// terminal card's `truncate: "start"`. `fitLineDom` leaves it out of the
	// width budget.
	if (item.source === "session.cwd") {
		return [
			"pi-panel-item cwd",
			"block min-w-0 max-w-full flex-1 basis-0 overflow-hidden text-ellipsis whitespace-nowrap text-left",
			"font-mono text-[10.5px] text-muted-foreground [direction:rtl]",
		].join(" ");
	}
	const parts = [
		"pi-panel-item",
		"inline-flex min-w-0 shrink-0 items-center gap-px whitespace-nowrap leading-[1.5] tabular-nums",
	];
	if (item.source === "literal") {
		parts.push("literal text-[10px] font-normal uppercase tracking-[0.04em] opacity-65");
	} else if (METRIC_LABELS[item.key] !== undefined || item.source.startsWith("usage.")) {
		parts.push("metric rounded-[4px] bg-[color-mix(in_srgb,var(--bg-active)_65%,transparent)] px-0.5 text-[11px]");
	} else {
		parts.push("text-[11px]");
	}
	if (item.estimated) parts.push("estimated italic");
	return parts.join(" ");
}

/**
 * A card chip: the shadcn `Badge` wearing the item's own palette colour (the
 * pi-status card model gives every item an RGB; the fill is a 13% tint of it)
 * and rounded to a pill. Height/leading/padding mirror the old chip rule so the
 * DOM-fit width budget is unchanged.
 */
const CHIP_UTIL =
	"pi-panel-chip h-auto w-fit shrink-0 gap-px overflow-visible rounded-full border-0 bg-[color-mix(in_srgb,currentColor_13%,transparent)] px-[3px] py-0 leading-[1.55] font-medium text-current";

/** The chip's leading icon box (`[&>svg]` sizing next to the 10px glyph). */
const CHIP_ICON_UTIL = "pi-panel-chip-icon mr-px inline-flex shrink-0 items-center";

function renderItem(item: WebCardItem, key: string): ReactNode {
	const color = cssColor(item.color);
	const style: CSSProperties = { color };
	if (item.bar !== undefined) {
		// Context usage: shadcn `Progress` with the old 52×5px geometry, the host
		// `--bg-active` track and the item's colour on the indicator (a CSS
		// variable on the root, read by the indicator utility — `Progress` owns
		// the indicator element, so the colour can not be an inline style).
		const pct = item.bar.percent;
		const clamped = pct === null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
		return (
			<Progress
				key={key}
				value={clamped}
				// `ui/progress` keeps `value` for the indicator transform and never
				// forwards it to the Radix root (which would stay `indeterminate`), so
				// the ARIA value is stated here: a labelled progressbar with its number.
				aria-valuenow={Math.round(clamped)}
				aria-label="context usage"
				title={pct === null ? "context usage: ?" : `context ${Math.round(clamped)}%${item.estimated ? " (estimated)" : ""}`}
				className="pi-panel-ctxbar h-[5px] w-[52px] shrink-0 overflow-hidden rounded-full bg-[var(--bg-active)] [&_[data-slot=progress-indicator]]:bg-[var(--ctxbar)]"
				style={{ "--ctxbar": color } as CSSProperties}
				{...fitItemProps(item)}
			/>
		);
	}
	if (item.source === "session.cwd") {
		return (
			<span
				key={key}
				className={itemClasses(item)}
				data-source={item.source}
				title={itemTitle(item)}
				{...fitItemProps(item)}
			>
				<bdi dir="ltr" className="[direction:ltr] [unicode-bidi:isolate]">{item.text}</bdi>
			</span>
		);
	}
	if (item.source === "footer.branch") {
		return (
			<Badge
				key={key}
				className={cn(CHIP_UTIL, "branch")}
				style={{ color }}
				title={itemTitle(item)}
				{...fitItemProps(item)}
			>
				<span className={CHIP_ICON_UTIL} aria-hidden="true">{branchIcon()}</span>
				{item.text}
			</Badge>
		);
	}
	const label = METRIC_LABELS[item.key];
	if (label !== undefined) {
		const icon = metricIcon(item.key);
		return (
			<span
				key={key}
				className={itemClasses(item)}
				data-source={item.source}
				title={`${label}: ${item.text}`}
				style={style}
				{...fitItemProps(item)}
			>
				{icon !== null
					? <span className="pi-panel-item-icon inline-flex size-[11px] shrink-0 items-center justify-center opacity-72" aria-hidden="true">{icon}</span>
					: <span className="pi-panel-item-label text-[9.5px] font-semibold uppercase tracking-[0.03em] opacity-55">{label}</span>}
				<span>{item.text}</span>
			</span>
		);
	}
	return (
		<span
			key={key}
			className={itemClasses(item)}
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
	const icon = item.source === "ext-status" && item.extKey === "orchestrate" ? orchestrateIcon() : null;
	// `data-fit-badge` (header, measured by `fitHeadDom`) or `data-fit-item`
	// (inside a card line, measured by `fitLineDom`) lands on the Badge itself.
	const fitProps = placement === "header"
		? { "data-fit-badge": "1", "data-priority": item.priority }
		: { "data-fit-item": "1", "data-priority": item.priority };
	return (
		<Badge
			key={key}
			className={cn(
				CHIP_UTIL,
				item.source === "model.id" && "model font-mono font-normal tracking-[-0.02em]",
				item.source === "ext-status" && "ext",
			)}
			style={{ color }}
			title={itemTitle(item)}
			{...fitProps}
		>
			{icon !== null
				? <span className={CHIP_ICON_UTIL} aria-label="orchestrate">{icon}</span>
				: null}
			{item.text}
		</Badge>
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

/**
 * One card line: two nowrap flex sides whose `gap-[3px]` column gap is the
 * `LINE_GAP_PX` the fit budget adds per item and per side (`fitLineDom`), so
 * the measured widths and the CSS agree. `data-fit-side` marks a side and the
 * `pi-panel-line*` classes stay as hooks.
 */
const LINE_UTIL = "pi-panel-line flex min-w-0 flex-nowrap items-center gap-[3px] overflow-hidden";
const LINE_SIDE_UTIL = "flex min-w-0 flex-nowrap items-center gap-x-[3px] gap-y-px overflow-hidden";
const LINE_SIDE_LEFT_UTIL = cn("pi-panel-line-left", LINE_SIDE_UTIL, "flex-1 basis-0");
const LINE_SIDE_RIGHT_UTIL = cn("pi-panel-line-right", LINE_SIDE_UTIL, "ml-auto flex-none justify-end");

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
			<div className={LINE_UTIL} ref={ref}>
				<div className={LINE_SIDE_LEFT_UTIL} data-fit-side="1">
					{line.full.map(renderInline)}
				</div>
			</div>
		);
	}
	return (
		<div className={LINE_UTIL} ref={ref}>
			{line.left !== undefined && line.left.length > 0 && (
				<div className={LINE_SIDE_LEFT_UTIL} data-fit-side="1">
					{line.left.map(renderInline)}
				</div>
			)}
			{line.right !== undefined && line.right.length > 0 && (
				<div className={LINE_SIDE_RIGHT_UTIL} data-fit-side="1">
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

/**
 * The state dot's shape + rhythm (the whitelisted hand-drawn bit): `idle` a
 * faint filled dot, `gen` a solid 1.5px ring in `--blue` spinning at 0.8s,
 * `waiting` a **dashed** 1.5px ring in `--purple` spinning at 1.2s (shape and
 * rhythm differ from `gen`, not colour alone), `done` a filled `--accent` dot.
 * The keyframes live in `const CSS` below; `prefers-reduced-motion` turns them
 * off there.
 */
function stateDotClasses(state: RenderState): string {
	return cn(
		"pi-panel-state-dot size-[7px] shrink-0 rounded-full",
		state === "idle" && "bg-faint",
		state === "done" && "bg-primary",
		state === "gen" && "size-[9px] border-[1.5px] border-solid border-[var(--blue)] border-t-transparent bg-transparent animate-[pi-panel-spin_0.8s_linear_infinite]",
		state === "waiting" && "size-[9px] border-[1.5px] border-dashed border-[var(--purple)] border-t-transparent bg-transparent animate-[pi-panel-spin_1.2s_linear_infinite]",
	);
}

/**
 * Subagent status dot tones (were the `.pi-panel-sub-row.status-*` rules):
 * running = `--blue` pulsing, queued = `--amber`, completed = `--accent`,
 * error/failed/aborted/stopped = `--red`; anything else stays the faint dot.
 */
const SUB_DOT_TONE: Record<string, string> = {
	running: "bg-[var(--blue)] animate-[pi-panel-pulse_1.2s_ease-in-out_infinite]",
	queued: "bg-warning",
	completed: "bg-primary",
	error: "bg-destructive",
	failed: "bg-destructive",
	aborted: "bg-destructive",
	stopped: "bg-destructive",
};

/** Card head: 6px gaps, 20px min height, clipped so `fitHeadDom` can measure. */
const CARD_HEAD_UTIL = "pi-panel-card-head flex min-h-5 min-w-0 items-center gap-1.5 overflow-hidden";
/** Wrapper around the hoisted chips (lead group before the title, badges after). */
const BADGES_UTIL = "pi-panel-badges inline-flex shrink-0 flex-nowrap items-center gap-px overflow-visible";
/** The card title: ellipsizes, never below 44px so a badge can not crowd it out. */
const AGENT_TITLE_UTIL = "pi-panel-agent-title min-w-11 flex-1 truncate text-xs font-medium";

/**
 * A fold head inside a card (`Subagents · N · R running`): shadcn `Button`
 * (`ghost`, `xs`) as the `CollapsibleTrigger` child, keeping the sidebar's
 * 5px gap, 10.5px label and the ≤820px 40px touch target. `aria-expanded`
 * comes from Radix — the ghost variant would tint an expanded head, so that
 * state keeps the plain transparent look and only hover/focus fills it.
 */
const SUB_TOGGLE_UTIL = cn(
	"border-0 pi-panel-sub-toggle h-auto min-h-0 w-full justify-start gap-[5px] rounded-[4px] px-px py-0.5 text-[10.5px] font-normal text-muted-foreground",
	"hover:bg-accent hover:text-foreground dark:hover:bg-accent",
	"aria-expanded:bg-transparent aria-expanded:text-muted-foreground",
	"max-[820px]:min-h-10",
);

/**
 * A subagent row: shadcn `Button` (`ghost`, `xs`) — a real `<button>` now, so
 * the row is reachable and activatable from the keyboard (the bare `onClick`
 * row it replaced had no role and no tabIndex). `subagentRowIndent` still sets
 * the depth-relative left padding inline; `status-*` stays as the tone hook.
 */
const SUB_ROW_UTIL = cn(
	"border-0 pi-panel-sub-row h-auto min-h-0 w-full justify-start gap-[5px] rounded-[4px] px-[3px] py-px text-[10.5px] font-normal text-muted-foreground",
	"hover:bg-accent hover:text-foreground dark:hover:bg-accent",
	"max-[820px]:min-h-10",
);

/** The subagent list (`CollapsibleContent`): 11px indent, 1px rows. */
const SUB_LIST_UTIL = "pi-panel-sub-list flex flex-col gap-px py-px pl-[11px]";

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
		<Card
			size="sm"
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
			className={cn(
				"pi-panel-card",
				`state-${cardState}`,
				// shadcn `Card`, shifted back onto the sidebar's dense geometry: no
				// ring, the host `--radius-sm` (Card's `rounded-lg` is the dialog
				// step), 6/4/5px padding, 12px text at the sidebar's 1.45 leading and
				// no inner gap. The card stays a `div role="button"` (it nests the
				// subagent trigger and rows), so its keyboard ring is the sidebar's
				// 2px accent outline rather than a Button's `focus-visible:ring`.
				// `pt-1!` / `pb-[5px]!` are important on purpose: the host Card carries
				// `py-(--card-spacing)`, and the kanban facet's compiled sheet lands
				// later in the document (it renders the same `ui/card.tsx` classes
				// inside `<main>`), so at equal specificity its padding-block won
				// and every card's top/bottom padding jumped to 12px as soon as the
				// board view opened. Both halves of the pair stay important so a
				// future sheet that ships only `py-(--card-spacing)` cannot push the
				// 4px top back to 12px either.
				"min-w-0 cursor-pointer gap-0 rounded-sm bg-card px-1.5 pt-1! pb-[5px]! text-xs leading-[1.45] outline-none ring-0 transition-colors",
				// ≤820px: the sidebar column is the host drawer, where a card is a 44px touch target.
				"max-[820px]:min-h-11",
				"hover:bg-accent focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-offset-1 focus-visible:outline-primary",
				// Selected: the host accent tint + border (the old color-mix pair).
				selected && "selected bg-primary-soft ring-1 ring-primary-border",
			)}
		>
			<div className={CARD_HEAD_UTIL} ref={headRef}>
				<span aria-hidden="true" className={stateDotClasses(cardState)} />
				<span className="pi-panel-sr-only sr-only">{STATE_LABEL[cardState]}</span>
				{view.lead.length > 0 && (
					<span className={BADGES_UTIL}>
						{view.lead.map((item, index) => renderBadge(item, `lead-${index}`, "header"))}
					</span>
				)}
				<span className={AGENT_TITLE_UTIL}>{view.title}</span>
				{view.badges.length > 0 && (
					<span className={BADGES_UTIL}>
						{view.badges.map((item, index) => renderBadge(item, `badge-${index}`, "header"))}
					</span>
				)}
			</div>
			{view.lines.length > 0 && (
				<div className="pi-panel-lines mt-0.5 flex min-w-0 flex-col gap-0.5">
					{view.lines.map((line, index) => (
						<CardLine key={index} line={line} renderInline={renderInline} />
					))}
				</div>
			)}
			{subagents.length > 0 && (
				<Collapsible
					open={!collapsed}
					onOpenChange={() => onToggle(agent.agentId)}
					className="pi-panel-subagents mt-[3px] border-t border-dashed border-border pt-0.5"
				>
					<CollapsibleTrigger asChild>
						<Button
							type="button"
							variant="ghost"
							size="xs"
							className={SUB_TOGGLE_UTIL}
							// The trigger toggles through the Collapsible root (`onOpenChange`
							// = the shared `toggle` RPC); the click must not reach the card.
							onClick={(event) => event.stopPropagation()}
						>
							<ChevronRight
								aria-hidden="true"
								className={cn(
									"pi-panel-chevron size-3 shrink-0 transition-transform",
									!collapsed && "rotate-90",
								)}
							/>
							<span>Subagents · {subagents.length}</span>
							{runningSubagents > 0 && (
								<span className="pi-panel-sub-running text-[10px] text-primary">{runningSubagents} running</span>
							)}
						</Button>
					</CollapsibleTrigger>
					<CollapsibleContent className={SUB_LIST_UTIL}>
						{shownSubagents.map((sub) => (
							<Button
								key={sub.id}
								type="button"
								variant="ghost"
								size="xs"
								className={cn(SUB_ROW_UTIL, `status-${sub.status}`)}
								title={sub.description ?? sub.type ?? sub.id}
								data-subagent-session={sub.sessionId}
								// Nested subagents (depth > 1) indent one step further, like the tmux sidebar.
								style={{ paddingLeft: `${subagentRowIndent(sub.depth)}px` }}
								onClick={(event) => {
									event.stopPropagation();
									onOpen(sub.sessionId ?? agent.agentId);
								}}
							>
								<span
									aria-hidden="true"
									className={cn(
										"pi-panel-sub-dot size-[5px] shrink-0 rounded-full",
										SUB_DOT_TONE[sub.status] ?? "bg-faint",
									)}
								/>
								<span className="pi-panel-sub-type text-[10px] font-medium text-warning">{sub.type ?? "agent"}</span>
								<span className="pi-panel-sub-desc min-w-0 flex-1 truncate text-foreground">{sub.description ?? sub.id}</span>
								{sub.tokens !== undefined && sub.tokens > 0 && (
									<span className="pi-panel-sub-meta shrink-0 text-[10px] tabular-nums text-faint">{formatTokens(sub.tokens)}</span>
								)}
								<span className="pi-panel-sub-meta shrink-0 text-[10px] tabular-nums text-faint">{subagentDuration(sub, now)}</span>
							</Button>
						))}
						{hiddenSubagents > 0 && (
							<div className="pi-panel-sub-more px-[3px] py-px text-[10px] italic text-faint">+{hiddenSubagents} more</div>
						)}
					</CollapsibleContent>
				</Collapsible>
			)}
		</Card>
	);
}


/**
 * The section root: the host's `sidebar.left` slot is a full-height flex
 * column, so the facet fills it (`flex-1 min-h-0`) and the agent column scrolls
 * instead of the page. `pi-panel-section` stays as the slot hook; the surface is
 * `--bg-elev` (= shadcn `card`), `--sans` (the bridge's `font-sans`) and the
 * sidebar's 12px/1.45 type.
 */
const SECTION_UTIL = cn(
	"pi-panel-section flex min-h-0 flex-1 flex-col border-t border-border bg-card",
	"font-sans text-xs leading-[1.45] text-card-foreground",
);

/**
 * The self-scrolling agent column. Not a shadcn `ScrollArea`: the DOM-fit
 * measurement reads `clientWidth` / `getBoundingClientRect().width` of the
 * boxes inside it, and a ScrollArea's viewport wrapper would add a layer the
 * fit code does not expect (and changes the scrollbar behaviour the sidebar
 * shares with the tmux pane's list).
 */
const AGENTS_UTIL = "pi-panel-agents flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto px-[5px] pt-1 pb-[7px]";

/** One list section: the collapsible lead group, or the flat list of the rest. */
const GROUP_UTIL = "pi-panel-group flex min-w-0 flex-col gap-px";
/** The lead group's cards behind their indent + guide rail. */
const GROUP_AGENTS_UTIL = "pi-panel-group-agents ml-1 flex min-w-0 flex-col gap-px border-l border-border pl-1.5";

/**
 * The lead group's fold head: shadcn `Button` (`ghost`, `xs`) as the
 * `CollapsibleTrigger` child. `aria-expanded` comes from Radix — the ghost
 * variant would tint an expanded head, so that state keeps the plain look and
 * only hover/focus fills it.
 */
const GROUP_TOGGLE_UTIL = cn(
	"border-0 pi-panel-group-toggle h-auto min-h-0 w-full justify-start gap-[5px] rounded-[4px] px-[3px] py-0.5 text-[10.5px] font-semibold tracking-[0.02em] text-muted-foreground",
	"hover:bg-accent hover:text-foreground dark:hover:bg-accent",
	"aria-expanded:bg-transparent aria-expanded:text-muted-foreground",
	"max-[820px]:min-h-10",
);

/**
 * The header's Import / Start CLI buttons: shadcn `Button` (`ghost`,
 * `icon-xs`) trimmed to the header's 18px row (the badge's height) and a 40px
 * square in the ≤820px drawer, where the sidebar is a touch drawer. The host's
 * `IconButton` is not used: it brings a Radix `Tooltip` with it, which needs a
 * provider of the plugin's own (the bundle ships its own radix copy) — these
 * two are icon-only, so `aria-label` + `title` name them instead.
 */
const HEAD_ACTION_UTIL = cn(
	"pi-panel-head-action size-[18px] rounded-full text-faint",
	"max-[820px]:size-10",
);

export function Sidebar({ plugin, host }: SlotProps) {
	const [frame, setFrame] = useState<AgentsFrame | null>(null);
	const [now, setNow] = useState<number>(() => Date.now());
	// The lead group fold is browser-local (the subagent fold is shared with the
	// terminal sidebar through the `toggle` RPC, so it is not duplicated here).
	const [tree, setTree] = useState<SidebarTreeState>(() => readTreeState(treeStorage()));
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;

	// One SSE subscription, always on the server's default scope (the active
	// tmux server — "only the current one"); structured frames arrive on store
	// or collapse-state changes (no terminal-text frame polling).
	useEffect(() => {
		let active = true;
		setFrame(null);
		const conn = eventsRef.current.open("frames");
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
	}, []);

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

	let body: ReactNode;
	if (frame === null) {
		body = (
			<Empty className="pi-panel-empty flex-none gap-1 p-3">
				<EmptyDescription className="text-[11.5px]">Loading agents…</EmptyDescription>
			</Empty>
		);
	} else if (frame.agents.length === 0) {
		body = (
			<Empty className="pi-panel-empty flex-none gap-1 p-3">
				<EmptyDescription className="text-[11.5px]">No active agents</EmptyDescription>
			</Empty>
		);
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
			// The rule between the lead (bot-flagged) group and the flat list below:
			// a shadcn `Separator` (non-decorative, so it keeps `role="separator"`).
			const divider = section.dividerBefore
				? <Separator decorative={false} className="pi-panel-divider mx-0.5 my-[3px]" />
				: null;
			if (!foldable) {
				return (
					<Fragment key={section.key}>
						{divider}
						<div className={GROUP_UTIL} data-group={section.key}>
							{cards}
						</div>
					</Fragment>
				);
			}
			// The lead group is an independent fold (not an Accordion: nothing here
			// is mutually exclusive). `open`/`onOpenChange` drive the browser-local
			// `treeStorage` state; Radix owns the trigger's `aria-expanded`.
			return (
				<Fragment key={section.key}>
					{divider}
					<Collapsible
						open={!groupCollapsed}
						onOpenChange={() => handleGroupToggle(section.key)}
						className={GROUP_UTIL}
						data-group={section.key}
					>
						<CollapsibleTrigger asChild>
							<Button
								type="button"
								variant="ghost"
								size="xs"
								className={GROUP_TOGGLE_UTIL}
								title={section.label}
							>
								<ChevronRight
									aria-hidden="true"
									className={cn(
										"pi-panel-chevron size-3 shrink-0 transition-transform",
										!groupCollapsed && "rotate-90",
									)}
								/>
								<span className="pi-panel-group-name min-w-0 flex-[0_1_auto] truncate">{section.label}</span>
								<span className="pi-panel-group-count flex-none text-[10px] font-medium tabular-nums text-faint">
									{section.agents.length}
								</span>
								{section.running > 0 && (
									<span className="pi-panel-sub-running text-[10px] text-primary">{section.running} running</span>
								)}
								{section.waiting > 0 && (
									<span className="pi-panel-sub-waiting text-[10px] text-[var(--purple)]">{section.waiting} waiting</span>
								)}
							</Button>
						</CollapsibleTrigger>
						<CollapsibleContent className={GROUP_AGENTS_UTIL}>{cards}</CollapsibleContent>
					</Collapsible>
				</Fragment>
			);
		});
	}

	return (
		<div className={SECTION_UTIL}>
			<style data-plugin-css="pi-panel.sidebar">{sidebarTw}</style>
			<style>{CSS}</style>
			<div className="pi-panel-head flex min-w-0 shrink-0 items-center gap-1.5 border-b border-border px-2.5 py-[7px]">
				<span className="pi-panel-title text-xs font-semibold tracking-[0.01em] whitespace-nowrap">Pi agents</span>
				<Badge
					variant="secondary"
					className="pi-panel-count h-[18px] min-w-[18px] justify-center bg-[var(--bg-active)] px-[5px] py-0 text-[10.5px] font-semibold tabular-nums text-muted-foreground"
				>
					{totalAgents}
				</Badge>
				{genCount > 0 && (
					<span className="pi-panel-running inline-flex items-center gap-1 text-[10.5px] font-medium whitespace-nowrap text-primary">
						<span
							aria-hidden="true"
							className="pi-panel-running-dot size-1.5 shrink-0 rounded-full bg-current animate-[pi-panel-pulse_1.2s_ease-in-out_infinite]"
						/>
						{genCount} running
					</span>
				)}
				{waitingCount > 0 && (
					<span className="pi-panel-running pi-panel-running-waiting inline-flex items-center gap-1 text-[10.5px] font-medium whitespace-nowrap text-[var(--purple)]">
						<span
							aria-hidden="true"
							className="pi-panel-running-dot size-1.5 shrink-0 rounded-full bg-current animate-[pi-panel-pulse_1.2s_ease-in-out_infinite]"
						/>
						{waitingCount} waiting
					</span>
				)}
				<span className="pi-panel-head-spacer flex-1" />
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className={HEAD_ACTION_UTIL}
					title="Import session"
					aria-label="Import session"
					onClick={() => host.openImport()}
				>
					<Import aria-hidden="true" className="size-3 shrink-0" />
				</Button>
				<Button
					type="button"
					variant="ghost"
					size="icon-xs"
					className={HEAD_ACTION_UTIL}
					title="Start CLI"
					aria-label="Start CLI"
					onClick={() => host.openStartCli()}
				>
					<Terminal aria-hidden="true" className="size-3 shrink-0" />
				</Button>
			</div>
			<div className={AGENTS_UTIL}>{body}</div>
		</div>
	);
}


export async function activate(ctx: PluginWebContext): Promise<() => void> {
	const dispose = ctx.slots.register("sidebar.left", { id: "pi-panel.sidebar", order: 50 }, Sidebar);
	return () => {
		if (typeof dispose === "function") dispose();
	};
}
