import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { jsx, jsxs } from "react/jsx-runtime";
// ../pi-statusline/pi-web/web.tsx
/**
* pi-statusline.footer — pi-web plugin browser facet (React 19, built to web.js).
*
* Registers the line below the pi-web composer into the `composer.status` slot.
* The server facet streams the selected session's structured `WebCard` from
* the pi-statusline publisher; this component renders it as compact native
* status rows (no ANSI, no Nerd Font glyphs). While no live statusline exists
* (history/offline/loading) it falls back to the host composer hint.
*/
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
function cssColor(rgb) {
	return /^\d{1,3};\d{1,3};\d{1,3}$/.test(rgb) ? `rgb(${rgb.replaceAll(";", ",")})` : "currentColor";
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
function fitItemProps(item) {
	return {
		"data-fit-item": "1",
		"data-priority": item.priority
	};
}
function renderItem(item, key) {
	const color = cssColor(item.color);
	const style = { color };
	if (item.source === "session.cwd") return /* @__PURE__ */ jsx("span", {
		className: "pi-statusline-item cwd",
		"data-source": item.source,
		title: itemTitle(item),
		...fitItemProps(item),
		children: /* @__PURE__ */ jsx("bdi", {
			dir: "ltr",
			children: item.text
		})
	}, key);
	if (item.bar !== void 0) {
		const pct = item.bar.percent;
		const clamped = pct === null || !Number.isFinite(pct) ? 0 : Math.max(0, Math.min(100, pct));
		return /* @__PURE__ */ jsx("span", {
			className: "pi-statusline-item",
			style,
			title: `context ${pct === null ? "?" : Math.round(clamped) + "%"}`,
			...fitItemProps(item),
			children: /* @__PURE__ */ jsx("span", {
				className: "pi-statusline-ctxbar",
				children: /* @__PURE__ */ jsx("span", {
					className: "pi-statusline-ctxbar-fill",
					style: {
						width: `${clamped}%`,
						background: color
					}
				})
			})
		}, key);
	}
	if (item.source === "footer.branch") return /* @__PURE__ */ jsxs("span", {
		className: "pi-statusline-item",
		style,
		title: itemTitle(item),
		...fitItemProps(item),
		children: [/* @__PURE__ */ jsx("span", {
			className: "pi-statusline-item-icon",
			"aria-label": "branch",
			children: branchIcon()
		}), item.text]
	}, key);
	const label = METRIC_LABELS[item.key];
	if (label !== void 0) {
		const icon = metricIcon(item.key);
		return /* @__PURE__ */ jsxs("span", {
			className: "pi-statusline-item",
			"data-source": item.source,
			title: `${label}: ${item.text}`,
			style,
			...fitItemProps(item),
			children: [icon !== null ? /* @__PURE__ */ jsx("span", {
				className: "pi-statusline-item-icon",
				"aria-label": label,
				children: icon
			}) : /* @__PURE__ */ jsx("span", {
				className: "pi-statusline-item-label",
				children: label
			}), /* @__PURE__ */ jsx("span", { children: item.text })]
		}, key);
	}
	return /* @__PURE__ */ jsx("span", {
		className: "pi-statusline-item",
		"data-source": item.source,
		title: itemTitle(item),
		style,
		...fitItemProps(item),
		children: item.text
	}, key);
}
function visibleWidthOf(side) {
	let width = 0;
	let count = 0;
	for (const el of side.querySelectorAll("[data-fit-item]")) {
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
	for (const el of side.querySelectorAll("[data-fit-item]")) if (el.style.display !== "none") return true;
	return false;
}
function fitLineDom(node) {
	const items = [...node.querySelectorAll("[data-fit-item]")];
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
function StatusLineLine({ line }) {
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
		className: "pi-statusline-line",
		ref,
		children: /* @__PURE__ */ jsx("div", {
			className: "pi-statusline-line-left",
			"data-fit-side": "1",
			children: line.full.map((item, index) => renderItem(item, `i-${index}`))
		})
	});
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-statusline-line",
		ref,
		children: [line.left !== void 0 && line.left.length > 0 && /* @__PURE__ */ jsx("div", {
			className: "pi-statusline-line-left",
			"data-fit-side": "1",
			children: line.left.map((item, index) => renderItem(item, `i-${index}`))
		}), line.right !== void 0 && line.right.length > 0 && /* @__PURE__ */ jsx("div", {
			className: "pi-statusline-line-right",
			"data-fit-side": "1",
			children: line.right.map((item, index) => renderItem(item, `r-${index}`))
		})]
	});
}
function visibleLines(web) {
	if (web === null || !Array.isArray(web.lines)) return [];
	const out = [];
	for (const line of web.lines) {
		if (!line || typeof line !== "object") continue;
		const filter = (items) => {
			if (!Array.isArray(items)) return [];
			return items.filter((item) => item && typeof item === "object" && !itemIsSkipped(item));
		};
		const next = {};
		if (Array.isArray(line.full)) {
			const full = filter(line.full);
			if (full.length > 0) next.full = full;
		} else {
			const left = filter(line.left);
			const right = filter(line.right);
			if (left.length > 0) next.left = left;
			if (right.length > 0) next.right = right;
		}
		if (next.full !== void 0 || next.left !== void 0 || next.right !== void 0) out.push(next);
	}
	return out;
}
function StatusLine({ plugin, host }) {
	const [web, setWeb] = useState(null);
	const eventsRef = useRef(plugin.events);
	eventsRef.current = plugin.events;
	const selected = host.selectedSession;
	const sessionId = selected && typeof selected.id === "string" && selected.id.length > 0 ? selected.id : null;
	const pid = selected && typeof selected.pid === "number" && Number.isFinite(selected.pid) && selected.pid > 0 ? Math.trunc(selected.pid) : null;
	useEffect(() => {
		let active = true;
		setWeb(null);
		if (sessionId === null) return;
		const query = { sessionId };
		if (pid !== null) query.pid = String(pid);
		const conn = eventsRef.current.open("statusline", query);
		const off = conn.on("statusline", (data) => {
			if (!active || typeof data !== "object" || data === null) return;
			const payload = data;
			if (payload.web !== null && payload.web !== void 0 && typeof payload.web === "object" && Array.isArray(payload.web.lines)) setWeb(payload.web);
			else setWeb(null);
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
	}, [sessionId, pid]);
	const lines = useMemo(() => visibleLines(web), [web]);
	const fallbackHint = host.composer?.hint ?? "";
	if (lines.length === 0) return fallbackHint.length > 0 ? /* @__PURE__ */ jsx("div", {
		className: "composer-hint pi-statusline-fallback",
		children: fallbackHint
	}) : null;
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-statusline",
		role: "status",
		"aria-label": "Session status line",
		children: [/* @__PURE__ */ jsx("style", { children: CSS }), lines.map((line, index) => /* @__PURE__ */ jsx(StatusLineLine, { line }, index))]
	});
}
async function activate(ctx) {
	const dispose = ctx.slots.register("composer.status", {
		id: "pi-statusline.footer",
		order: 50
	}, StatusLine);
	return () => {
		if (typeof dispose === "function") dispose();
	};
}
export { StatusLine, activate };
