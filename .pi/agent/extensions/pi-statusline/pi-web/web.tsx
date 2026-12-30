/**
 * pi-statusline.footer — pi-web plugin browser facet (React 19, built to web.js).
 *
 * Registers the line below the pi-web composer into the `composer.status` slot.
 * The server facet streams the selected session's structured `WebCard` from
 * the pi-statusline publisher; this component renders it as compact native
 * status rows (no ANSI, no Nerd Font glyphs). While no live statusline exists
 * (history/offline/loading) it falls back to the host composer hint.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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

interface StatuslinePayload {
	sessionId: string | null;
	pid: number | null;
	/** primary state: idle|gen|done (a waiting session publishes `idle` as a placeholder) */
	state: "idle" | "gen" | "done" | null;
	/** derived display state; read this (not `state`) if the footer ever shows waiting */
	renderState?: "idle" | "gen" | "waiting" | "done" | null;
	updatedAt: number | null;
	web: WebCard | null;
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
	composer?: {
		hint: string;
		sessionId: string | null;
		source: "live" | "daemon" | "history" | null;
		state: "busy" | "idle" | "offline" | null;
	};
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
/** Must match the CSS column-gap of .pi-statusline-line and left/right sides. */
const LINE_GAP_PX = 4;

const CSS = `
.pi-statusline {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  padding: 0 2px;
  color: var(--text-dim, #9aa7b6);
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 10.5px;
  line-height: 1.5;
}
.pi-statusline-line {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex-wrap: nowrap;
  overflow: hidden;
}
.pi-statusline-line-left,
.pi-statusline-line-right {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
}
.pi-statusline-line-left {
  flex: 1 1 0;
}
.pi-statusline-line-right {
  flex: 0 0 auto;
  justify-content: flex-end;
}
.pi-statusline-item {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 0 auto;
  min-width: 0;
  white-space: nowrap;
  color: var(--text-dim, #9aa7b6);
}
.pi-statusline-item.cwd {
  display: block;
  flex: 1 1 0;
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  direction: rtl;
  text-align: left;
  color: var(--text, #e7ecf2);
}
.pi-statusline-item-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 10px;
  height: 10px;
  flex: 0 0 auto;
  opacity: 0.8;
}
.pi-statusline-item-icon svg {
  width: 10px;
  height: 10px;
  display: block;
}
.pi-statusline-item-label {
  font-size: 9px;
  opacity: 0.6;
  text-transform: uppercase;
  letter-spacing: 0.02em;
}
.pi-statusline-ctxbar {
  position: relative;
  display: inline-block;
  flex: 0 0 auto;
  width: 44px;
  height: 5px;
  border-radius: 3px;
  overflow: hidden;
  background: var(--bg-active, #202a37);
}
.pi-statusline-ctxbar-fill {
  display: block;
  height: 100%;
  border-radius: 3px;
}
.pi-statusline-fallback {
  margin: 0;
}
`;

function cssColor(rgb: string): string {
	return /^\d{1,3};\d{1,3};\d{1,3}$/.test(rgb) ? `rgb(${rgb.replaceAll(";", ",")})` : "currentColor";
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

function fitItemProps(item: WebCardItem): { "data-fit-item": string; "data-priority": number } {
	return { "data-fit-item": "1", "data-priority": item.priority };
}

function renderItem(item: WebCardItem, key: string): ReactNode {
	const color = cssColor(item.color);
	const style: CSSProperties = { color };
	if (item.source === "session.cwd") {
		return (
			<span
				key={key}
				className="pi-statusline-item cwd"
				data-source={item.source}
				title={itemTitle(item)}
				{...fitItemProps(item)}
			>
				<bdi dir="ltr">{item.text}</bdi>
			</span>
		);
	}
	if (item.bar !== undefined) {
		const pct = item.bar.percent;
		const clamped = pct === null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
		return (
			<span key={key} className="pi-statusline-item" style={style} title={`context ${pct === null ? "?" : Math.round(clamped) + "%"}`} {...fitItemProps(item)}>
				<span className="pi-statusline-ctxbar">
					<span className="pi-statusline-ctxbar-fill" style={{ width: `${clamped}%`, background: color }} />
				</span>
			</span>
		);
	}
	if (item.source === "footer.branch") {
		return (
			<span key={key} className="pi-statusline-item" style={style} title={itemTitle(item)} {...fitItemProps(item)}>
				<span className="pi-statusline-item-icon" aria-label="branch">{branchIcon()}</span>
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
				className="pi-statusline-item"
				data-source={item.source}
				title={`${label}: ${item.text}`}
				style={style}
				{...fitItemProps(item)}
			>
				{icon !== null
					? <span className="pi-statusline-item-icon" aria-label={label}>{icon}</span>
					: <span className="pi-statusline-item-label">{label}</span>}
				<span>{item.text}</span>
			</span>
		);
	}
	return (
		<span key={key} className="pi-statusline-item" data-source={item.source} title={itemTitle(item)} style={style} {...fitItemProps(item)}>
			{item.text}
		</span>
	);
}

function visibleWidthOf(side: HTMLElement): { width: number; count: number } {
	let width = 0;
	let count = 0;
	for (const el of side.querySelectorAll<HTMLElement>("[data-fit-item]")) {
		if (el.style.display === "none") continue;
		count += 1;
		if (el.classList.contains("cwd")) continue;
		width += el.getBoundingClientRect().width;
	}
	return { width, count };
}

function sideHasVisibleItems(side: HTMLElement): boolean {
	for (const el of side.querySelectorAll<HTMLElement>("[data-fit-item]")) {
		if (el.style.display !== "none") return true;
	}
	return false;
}

function fitLineDom(node: HTMLElement): void {
	const items = [...node.querySelectorAll<HTMLElement>("[data-fit-item]")];
	for (const item of items) item.style.display = "";
	const sides = [...node.querySelectorAll<HTMLElement>("[data-fit-side]")];
	const refreshSides = (): void => {
		for (const side of sides) side.style.display = sideHasVisibleItems(side) ? "" : "none";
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

function StatusLineLine({ line }: { line: WebCardLine }) {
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
			<div className="pi-statusline-line" ref={ref}>
				<div className="pi-statusline-line-left" data-fit-side="1">
					{line.full.map((item, index) => renderItem(item, `i-${index}`))}
				</div>
			</div>
		);
	}
	return (
		<div className="pi-statusline-line" ref={ref}>
			{line.left !== undefined && line.left.length > 0 && (
				<div className="pi-statusline-line-left" data-fit-side="1">
					{line.left.map((item, index) => renderItem(item, `i-${index}`))}
				</div>
			)}
			{line.right !== undefined && line.right.length > 0 && (
				<div className="pi-statusline-line-right" data-fit-side="1">
					{line.right.map((item, index) => renderItem(item, `r-${index}`))}
				</div>
			)}
		</div>
	);
}

function visibleLines(web: WebCard | null): WebCardLine[] {
	if (web === null || !Array.isArray(web.lines)) return [];
	const out: WebCardLine[] = [];
	for (const line of web.lines) {
		if (!line || typeof line !== "object") continue;
		const filter = (items: WebCardItem[] | undefined): WebCardItem[] => {
			if (!Array.isArray(items)) return [];
			return items.filter((item) => item && typeof item === "object" && !itemIsSkipped(item));
		};
		const next: WebCardLine = {};
		if (Array.isArray(line.full)) {
			const full = filter(line.full);
			if (full.length > 0) next.full = full;
		} else {
			const left = filter(line.left);
			const right = filter(line.right);
			if (left.length > 0) next.left = left;
			if (right.length > 0) next.right = right;
		}
		if (next.full !== undefined || next.left !== undefined || next.right !== undefined) out.push(next);
	}
	return out;
}

export function StatusLine({ plugin, host }: SlotProps) {
	const [web, setWeb] = useState<WebCard | null>(null);
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;
	const selected = host.selectedSession;
	const sessionId = selected && typeof selected.id === "string" && selected.id.length > 0 ? selected.id : null;
	const pid = selected && typeof selected.pid === "number" && Number.isFinite(selected.pid) && selected.pid > 0
		? Math.trunc(selected.pid)
		: null;

	useEffect(() => {
		let active = true;
		setWeb(null);
		if (sessionId === null) return;
		const query: Record<string, string> = { sessionId };
		if (pid !== null) query.pid = String(pid);
		const conn = eventsRef.current.open("statusline", query);
		const off = conn.on("statusline", (data) => {
			if (!active || typeof data !== "object" || data === null) return;
			const payload = data as StatuslinePayload;
			if (payload.web !== null && payload.web !== undefined && typeof payload.web === "object" && Array.isArray(payload.web.lines)) {
				setWeb(payload.web);
			} else {
				setWeb(null);
			}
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
	}, [sessionId, pid]);

	const lines = useMemo(() => visibleLines(web), [web]);
	const fallbackHint = host.composer?.hint ?? "";
	if (lines.length === 0) {
		return fallbackHint.length > 0
			? <div className="composer-hint pi-statusline-fallback">{fallbackHint}</div>
			: null;
	}
	return (
		<div className="pi-statusline" role="status" aria-label="Session status line">
			<style>{CSS}</style>
			{lines.map((line, index) => (
				<StatusLineLine key={index} line={line} />
			))}
		</div>
	);
}

export async function activate(ctx: PluginWebContext): Promise<() => void> {
	const dispose = ctx.slots.register("composer.status", { id: "pi-statusline.footer", order: 50 }, StatusLine);
	return () => {
		if (typeof dispose === "function") dispose();
	};
}
