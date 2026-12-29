import { useEffect, useMemo, useRef, useState } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
// ../pi-panel/pi-web/web.tsx
/**
* pi-panel.sidebar — pi-web plugin browser facet (React 19, built to web.js).
*
* Registers the `Agents` section into the host's `sidebar.left` slot. Frames
* are rendered verbatim as monospace text (the server facet owns the pi-panel
* sidebar renderer); row hits map to `toggle` RPC calls (subagent collapse) or
* `host.openSession(agentId)` jumps. The SSE stream is reopened with a new
* `width` whenever the section's resolved column count changes.
*/
const DEFAULT_COLS = 34;
const MIN_COLS = 16;
const MAX_COLS = 120;
const PX_PER_COL = 8;
const RESIZE_DEBOUNCE_MS = 150;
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
function describeError(error) {
	if (error instanceof Error && error.message.length > 0) return error.message;
	if (typeof error === "string" && error.length > 0) return error;
	return "Unknown error";
}
function Sidebar({ plugin, host }) {
	const containerRef = useRef(null);
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;
	const [cols, setCols] = useState(DEFAULT_COLS);
	const [frame, setFrame] = useState(null);
	useEffect(() => {
		const node = containerRef.current;
		if (!node) return;
		let timer = null;
		const measure = () => {
			const widthPx = node.clientWidth;
			if (!Number.isFinite(widthPx) || widthPx <= 0) return;
			const next = Math.max(MIN_COLS, Math.min(MAX_COLS, Math.round(widthPx / PX_PER_COL)));
			setCols((prev) => prev === next ? prev : next);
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
	useEffect(() => {
		let active = true;
		const conn = eventsRef.current.open("frames", { width: String(cols) });
		const off = conn.on("frame", (data) => {
			if (!active) return;
			if (typeof data !== "object" || data === null) return;
			const next = data;
			if (!Array.isArray(next.rows)) return;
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
	}, [cols]);
	const hitByRow = useMemo(() => {
		const map = /* @__PURE__ */ new Map();
		if (frame === null) return map;
		for (const hit of frame.hits) {
			if (hit === null || typeof hit !== "object") continue;
			if (!map.has(hit.row)) map.set(hit.row, hit);
		}
		return map;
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
	const handleHit = (hit) => {
		if (hit.kind === "toggle") {
			const rpc = plugin.rpc;
			Promise.resolve().then(() => rpc.call("toggle", { agentId: hit.agentId })).catch((error) => {
				host.toast(`Toggle failed: ${describeError(error)}`, "error");
			});
			return;
		}
		if (hit.kind === "jump") host.openSession(hit.agentId);
	};
	let body;
	if (frame === null) body = /* @__PURE__ */ jsx("div", {
		className: "pi-panel-empty",
		children: "Loading agents…"
	});
	else if (frame.rows.length === 0) body = /* @__PURE__ */ jsx("div", {
		className: "pi-panel-empty",
		children: "No agents"
	});
	else body = frame.rows.map((row, index) => {
		const hit = hitByRow.get(index);
		const rowAgentId = typeof row.agentId === "string" ? row.agentId : void 0;
		const hitAgentId = hit !== void 0 && typeof hit.agentId === "string" ? hit.agentId : void 0;
		const className = [
			"pi-panel-row",
			rowAgentId !== void 0 && selectedKeys.has(rowAgentId) || hitAgentId !== void 0 && selectedKeys.has(hitAgentId) ? "selected" : "",
			row.animating === true ? "animating" : "",
			hit !== void 0 ? "pi-panel-hit" : ""
		].filter((part) => part.length > 0).join(" ");
		const text = typeof row.text === "string" ? row.text : "";
		if (hit !== void 0) return /* @__PURE__ */ jsx("button", {
			type: "button",
			className,
			onClick: () => handleHit(hit),
			children: text
		}, index);
		return /* @__PURE__ */ jsx("div", {
			className,
			children: text
		}, index);
	});
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-panel-section",
		ref: containerRef,
		children: [/* @__PURE__ */ jsx("style", { children: CSS }), /* @__PURE__ */ jsx("div", {
			className: "pi-panel-rows",
			children: body
		})]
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
