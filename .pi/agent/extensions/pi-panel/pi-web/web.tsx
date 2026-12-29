/**
 * pi-panel.sidebar — pi-web plugin browser facet (React 19, built to web.js).
 *
 * Registers the `Agents` section into the host's `sidebar.left` slot. Frames
 * are rendered verbatim as monospace text (the server facet owns the pi-panel
 * sidebar renderer); row hits map to `toggle` RPC calls (subagent collapse) or
 * `host.openSession(agentId)` jumps. The SSE stream is reopened with a new
 * `width` whenever the section's resolved column count changes.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ComponentType, ReactNode } from "react";

const DEFAULT_COLS = 34;
const MIN_COLS = 16;
const MAX_COLS = 120;
const PX_PER_COL = 8;
const RESIZE_DEBOUNCE_MS = 150;

interface SidebarHit {
	row: number;
	kind: "jump" | "toggle";
	agentId: string;
	paneId?: string;
	windowId?: string;
	serverId?: string;
}

interface SidebarRow {
	text: string;
	focused?: string;
	agentId?: string;
	animating?: boolean;
}

interface SidebarAgentRef {
	agentId: string;
	paneId?: string;
	windowId?: string;
	serverId?: string;
}

interface SidebarFrame {
	seq: number;
	width: number;
	totalRows: number;
	animating: boolean;
	collapsed: string[];
	rows: SidebarRow[];
	hits: SidebarHit[];
	agents: SidebarAgentRef[];
	storeRecordCount: number;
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

const CSS = `
.pi-panel-section {
  border-top: 1px solid var(--border, #2a323c);
  display: flex;
  flex-direction: column;
  min-height: 0;
  max-height: 50vh;
  background: var(--bg-elev, #161b22);
  color: var(--text, #e6edf3);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  font-size: 11.5px;
  line-height: 1.4;
}
.pi-panel-rows {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 6px 8px;
  box-sizing: border-box;
}
.pi-panel-row {
  display: block;
  width: 100%;
  box-sizing: border-box;
  min-height: 1.4em;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 3px;
  background: transparent;
  color: inherit;
  font: inherit;
  line-height: inherit;
  text-align: left;
  white-space: pre;
  overflow: hidden;
  text-overflow: ellipsis;
  cursor: default;
  user-select: text;
}
.pi-panel-hit {
  cursor: pointer;
}
.pi-panel-hit:hover {
  background: rgba(255, 255, 255, 0.06);
}
.pi-panel-row.selected {
  background: color-mix(in srgb, var(--accent, #4cc38a) 18%, transparent);
  box-shadow: inset 2px 0 0 var(--accent, #4cc38a);
}
.pi-panel-row.animating {
  color: var(--accent, #4cc38a);
}
.pi-panel-empty {
  color: var(--text-dim, #8b949e);
  padding: 4px 0;
  font-style: italic;
}
`;

function describeError(error: unknown): string {
	if (error instanceof Error && error.message.length > 0) return error.message;
	if (typeof error === "string" && error.length > 0) return error;
	return "Unknown error";
}

export function Sidebar({ plugin, host }: SlotProps) {
	const containerRef = useRef<HTMLDivElement | null>(null);
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;
	const [cols, setCols] = useState<number>(DEFAULT_COLS);
	const [frame, setFrame] = useState<SidebarFrame | null>(null);

	// Columns from the section width: clamp(16..120, round(px / 8)), debounced.
	useEffect(() => {
		const node = containerRef.current;
		if (!node) return;
		let timer: ReturnType<typeof setTimeout> | null = null;
		const measure = () => {
			const widthPx = node.clientWidth;
			if (!Number.isFinite(widthPx) || widthPx <= 0) return;
			const next = Math.max(MIN_COLS, Math.min(MAX_COLS, Math.round(widthPx / PX_PER_COL)));
			setCols((prev) => (prev === next ? prev : next));
		};
		measure();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => {
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(() => {
				timer = null;
				measure();
			}, RESIZE_DEBOUNCE_MS);
		});
		observer.observe(node);
		return () => {
			if (timer !== null) clearTimeout(timer);
			observer.disconnect();
		};
	}, []);

	// One SSE subscription per width; the host's `open` passes `width` as a
	// query parameter to the plugin's `frames` stream.
	useEffect(() => {
		let active = true;
		const conn = eventsRef.current.open("frames", { width: String(cols) });
		const off = conn.on("frame", (data) => {
			if (!active) return;
			if (typeof data !== "object" || data === null) return;
			const next = data as SidebarFrame;
			if (!Array.isArray(next.rows)) return;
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
	}, [cols]);

	const hitByRow = useMemo(() => {
		const map = new Map<number, SidebarHit>();
		if (frame === null) return map;
		for (const hit of frame.hits) {
			if (hit === null || typeof hit !== "object") continue;
			if (!map.has(hit.row)) map.set(hit.row, hit);
		}
		return map;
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

	const handleHit = (hit: SidebarHit) => {
		if (hit.kind === "toggle") {
			const rpc = plugin.rpc;
			void Promise.resolve()
				.then(() => rpc.call("toggle", { agentId: hit.agentId }))
				.catch((error: unknown) => {
					host.toast(`Toggle failed: ${describeError(error)}`, "error");
				});
			return;
		}
		if (hit.kind === "jump") {
			host.openSession(hit.agentId);
		}
	};

	let body: ReactNode;
	if (frame === null) {
		body = <div className="pi-panel-empty">Loading agents…</div>;
	} else if (frame.rows.length === 0) {
		body = <div className="pi-panel-empty">No agents</div>;
	} else {
		body = frame.rows.map((row, index) => {
			const hit = hitByRow.get(index);
			const rowAgentId = typeof row.agentId === "string" ? row.agentId : undefined;
			const hitAgentId = hit !== undefined && typeof hit.agentId === "string" ? hit.agentId : undefined;
			const selected =
				(rowAgentId !== undefined && selectedKeys.has(rowAgentId)) ||
				(hitAgentId !== undefined && selectedKeys.has(hitAgentId));
			const className = [
				"pi-panel-row",
				selected ? "selected" : "",
				row.animating === true ? "animating" : "",
				hit !== undefined ? "pi-panel-hit" : "",
			]
				.filter((part) => part.length > 0)
				.join(" ");
			const text = typeof row.text === "string" ? row.text : "";
			if (hit !== undefined) {
				return (
					<button
						key={index}
						type="button"
						className={className}
						onClick={() => handleHit(hit)}
					>
						{text}
					</button>
				);
			}
			return (
				<div key={index} className={className}>
					{text}
				</div>
			);
		});
	}

	return (
		<div className="pi-panel-section" ref={containerRef}>
			<style>{CSS}</style>
			<div className="pi-panel-rows">{body}</div>
		</div>
	);
}

export async function activate(ctx: PluginWebContext): Promise<() => void> {
	const dispose = ctx.slots.register("sidebar.left", { id: "pi-panel.sidebar", order: 50 }, Sidebar);
	return () => {
		if (typeof dispose === "function") dispose();
	};
}
