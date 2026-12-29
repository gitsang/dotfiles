import { useEffect, useMemo, useRef, useState } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
// ../pi-panel/pi-web/web.tsx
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
  gap: 3px;
  max-width: 58%;
  overflow: hidden;
}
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
  flex-wrap: wrap;
}
.pi-panel-line-left,
.pi-panel-line-right {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 2px 6px;
  min-width: 0;
}
.pi-panel-line-right {
  margin-left: auto;
  justify-content: flex-end;
}
.pi-panel-item {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  line-height: 1.5;
  min-width: 0;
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
  flex: 1 1 100%;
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
			children: /* @__PURE__ */ jsx("span", {
				className: "pi-panel-ctxbar-fill",
				style: {
					width: `${clamped}%`,
					background: color
				}
			})
		}, key);
	}
	const label = METRIC_LABELS[item.key];
	if (label !== void 0) return /* @__PURE__ */ jsxs("span", {
		className: classNameParts.join(" "),
		"data-source": item.source,
		title: itemTitle(item),
		children: [/* @__PURE__ */ jsx("span", {
			className: "pi-panel-item-label",
			children: label
		}), /* @__PURE__ */ jsx("span", {
			style,
			children: item.text
		})]
	}, key);
	return /* @__PURE__ */ jsx("span", {
		className: classNameParts.join(" "),
		"data-source": item.source,
		title: itemTitle(item),
		style,
		children: item.text
	}, key);
}
function renderBadge(item, key) {
	const color = cssColor(item.color);
	const classes = ["pi-panel-chip"];
	if (item.source === "model.id") classes.push("model");
	else if (item.source === "ext-status") classes.push("ext");
	let text = item.text;
	if (item.source === "thinking") text = `thinking ${item.text}`;
	return /* @__PURE__ */ jsx("span", {
		className: classes.join(" "),
		style: { color },
		title: itemTitle(item),
		children: text
	}, key);
}
function cardView(agent) {
	const badges = [];
	const lines = [];
	let titleFromCard = "";
	const web = agent.card;
	if (web !== void 0 && Array.isArray(web.lines)) for (const line of web.lines) {
		if (!line || typeof line !== "object") continue;
		const filterItems = (items) => {
			if (!Array.isArray(items)) return [];
			const kept = [];
			for (const item of items) {
				if (!item || typeof item !== "object") continue;
				if (item.source === "session.name" && item.text.length > 0 && titleFromCard.length === 0) titleFromCard = item.text;
				if (itemIsSkipped(item)) continue;
				if (itemIsBadge(item)) {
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
		title: agent.title && agent.title.length > 0 ? agent.title : titleFromCard.length > 0 ? titleFromCard : `Session ${agent.agentId.slice(0, 8)}`,
		badges,
		lines
	};
}
function AgentCard({ agent, now, collapsed, selected, onToggle, onOpen }) {
	const view = useMemo(() => cardView(agent), [agent]);
	const subagents = useMemo(() => Array.isArray(agent.subagents) ? agent.subagents.slice().sort(compareSubagents) : [], [agent.subagents]);
	const runningSubagents = subagents.filter((sub) => sub.status === "running").length;
	const hiddenSubagents = Math.max(0, subagents.length - MAX_SUBAGENTS);
	const shownSubagents = subagents.slice(0, MAX_SUBAGENTS);
	const renderLine = (line, index) => {
		if (line.full !== void 0) return /* @__PURE__ */ jsx("div", {
			className: "pi-panel-line",
			children: /* @__PURE__ */ jsx("div", {
				className: "pi-panel-line-left",
				children: line.full.map((item, itemIndex) => renderItem(item, `${index}-f-${itemIndex}`))
			})
		}, index);
		return /* @__PURE__ */ jsxs("div", {
			className: "pi-panel-line",
			children: [line.left !== void 0 && line.left.length > 0 && /* @__PURE__ */ jsx("div", {
				className: "pi-panel-line-left",
				children: line.left.map((item, itemIndex) => renderItem(item, `${index}-l-${itemIndex}`))
			}), line.right !== void 0 && line.right.length > 0 && /* @__PURE__ */ jsx("div", {
				className: "pi-panel-line-right",
				children: line.right.map((item, itemIndex) => renderItem(item, `${index}-r-${itemIndex}`))
			})]
		}, index);
	};
	return /* @__PURE__ */ jsxs("div", {
		className: [
			"pi-panel-card",
			`state-${agent.state}`,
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
				children: [
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-state-dot",
						"aria-hidden": "true"
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-panel-agent-title",
						children: view.title
					}),
					view.badges.length > 0 && /* @__PURE__ */ jsx("span", {
						className: "pi-panel-badges",
						children: view.badges.map((item, index) => renderBadge(item, `badge-${index}`))
					})
				]
			}),
			view.lines.length > 0 && /* @__PURE__ */ jsx("div", {
				className: "pi-panel-lines",
				children: view.lines.map(renderLine)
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
						onClick: (event) => {
							event.stopPropagation();
							onOpen(agent.agentId);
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
	const handleOpen = (agentId) => {
		host.openSession(agentId);
	};
	const totalAgents = frame?.totalAgents ?? 0;
	const genCount = frame?.genCount ?? 0;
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
	else body = frame.agents.map((agent) => {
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
