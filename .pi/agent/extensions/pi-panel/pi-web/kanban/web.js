import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Fragment as Fragment$1, jsx, jsxs } from "react/jsx-runtime";
// ui.ts
/**
* pi-panel.kanban — browser-safe pure model for the web facet.
*
* Everything here is imported by `web.tsx` (bundled into `web.js` and run in
* the browser) AND by `node --test`, so it must stay free of Node and DOM
* imports. It carries:
*   - the wire types the server facet returns (`board` / `item` payloads);
*   - the column/order math used for drag-and-drop drops (the store owns the
*     real re-spacing, this only picks a float `order` for the drop point);
*   - due-date state, relative time formatting, the item form <-> patch diff
*     and the event-line summary shown in the detail drawer.
*
* `ORDER_STEP` / `DEFAULT_COLUMNS` mirror `kanban/model.ts` (that module
* imports `node:os`, so the browser bundle can not import it); `ui.test.ts`
* keeps the two in sync.
*/
/** Contribution id of the `sidebar.right` dock panel; `sidebar.actions` toggles it. */
const KANBAN_PANEL_ID = "pi-panel.kanban";
/** Must match `ORDER_STEP` in `kanban/model.ts`. */
const ORDER_STEP = 1048576;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Must match `defaultColumns()` in `kanban/model.ts`. */
const DEFAULT_COLUMNS = [
	{
		id: "doing",
		name: "Doing",
		canonical: "doing",
		done: false
	},
	{
		id: "todo",
		name: "Todo",
		canonical: "todo",
		done: false
	},
	{
		id: "planning",
		name: "Planning",
		canonical: "planning",
		done: false
	},
	{
		id: "idea",
		name: "Idea",
		canonical: "idea",
		done: false
	},
	{
		id: "done",
		name: "Done",
		canonical: "done",
		done: true
	}
];
/** Ascending `order`, item number breaking ties — mirrors `compareItems` in model.ts. */
function compareOrder(a, b) {
	if (a.order !== b.order) return a.order < b.order ? -1 : 1;
	return a.number - b.number;
}
function sortByOrder(items) {
	return [...items].sort(compareOrder);
}
/**
* The float `order` for dropping a card at `index` between `items` (already
* sorted, WITHOUT the dragged card). Same convention as the store's
* `tailOrder`: one ORDER_STEP past the last entry; before the first entry one
* step below it; between two neighbours their midpoint. The store re-spaces a
* column when two neighbours end up closer than its minimum gap.
*/
function insertionOrder(items, index) {
	if (items.length === 0) return ORDER_STEP;
	const requested = Number.isFinite(index) ? Math.floor(index) : items.length;
	const at = Math.max(0, Math.min(items.length, requested));
	if (at <= 0) return items[0].order - ORDER_STEP;
	if (at >= items.length) return items[items.length - 1].order + ORDER_STEP;
	return (items[at - 1].order + items[at].order) / 2;
}
/**
* The column id an item must be moved to so it lands in `targetColumnId`.
* A board column is addressed by its own id, the global view by its canonical
* group id (`done` in every board); `unknown` (items whose status names no
* column) is never a valid target.
*/
function columnDropStatus(columns, targetColumnId) {
	if (targetColumnId.length === 0 || targetColumnId === "unknown") return null;
	if (columns.some((column) => column.id === targetColumnId)) return targetColumnId;
	const byCanonical = columns.find((column) => column.canonical === targetColumnId);
	return byCanonical ? byCanonical.id : null;
}
/**
* Turn a drop point (`targetColumn` + `index` inside that column's rendered
* cards) into the `move` call to send.
*
* Project view: a real insertion — the order is computed from the target
* column's cards without the dragged one, so intra-column drops work.
* Global view: cards of several boards share one column, so their `order`
* values are unrelated; a drop only changes the column and the item goes to
* the tail of its own project's column (`order` omitted).
*/
function planMove(args) {
	const status = columnDropStatus(args.projectColumns, args.targetColumn);
	if (status === null) return {
		ok: false,
		error: `no column "${args.targetColumn}" on this board`
	};
	if (args.scope === "all") {
		if (status === args.item.status) return {
			ok: true,
			status,
			noop: true
		};
		return {
			ok: true,
			status,
			noop: false
		};
	}
	const order = insertionOrder(sortByOrder(args.columnItems.filter((entry) => !(entry.project === args.item.project && entry.number === args.item.number))), args.index);
	if (status === args.item.status && order === args.item.order) return {
		ok: true,
		status,
		order,
		noop: true
	};
	return {
		ok: true,
		status,
		order,
		noop: false
	};
}
/** Find one item in a board view (any column), or null. */
function findItemInBoard(board, project, number) {
	if (!board) return null;
	for (const column of board.columns) for (const item of column.items) if (item.number === number && item.project === project) return item;
	return null;
}
function itemKeyOf(project, number) {
	return `${project}#${number}`;
}
/** The columns a project's board resolves to (falls back to the five defaults). */
function projectColumns(project) {
	const columns = project?.columns ?? [];
	return columns.length > 0 ? columns : [...DEFAULT_COLUMNS];
}
/** Local calendar day of a timestamp as `YYYY-MM-DD`. */
function isoDay(ts) {
	const date = new Date(ts);
	const pad = (value) => String(value).padStart(2, "0");
	return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
/** How a `dueDate` reads today: overdue, due today, due within two days, open. */
function dueState(dueDate, now = Date.now()) {
	if (typeof dueDate !== "string" || !ISO_DATE.test(dueDate)) return "none";
	const today = isoDay(now);
	if (dueDate < today) return "overdue";
	if (dueDate === today) return "today";
	if (dueDate <= isoDay(now + 1728e5)) return "soon";
	return "open";
}
/** Compact "how long ago": `just now`, `5m ago`, `3h ago`, `2d ago`, else the day. */
function formatAgo(ts, now = Date.now()) {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const diff = now - ts;
	if (diff < 45e3) return "just now";
	const minutes = Math.max(1, Math.round(diff / 6e4));
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.round(hours / 24);
	if (days < 30) return `${days}d ago`;
	return isoDay(ts);
}
function formFromItem(item) {
	return {
		title: item.title,
		description: item.description ?? "",
		weight: item.weight === void 0 ? "" : String(item.weight),
		startDate: item.startDate ?? "",
		dueDate: item.dueDate ?? "",
		assignees: [...item.assignees],
		labels: [...item.labels],
		status: item.status,
		parent: item.parent === void 0 ? "" : String(item.parent)
	};
}
/** Only the fields that actually differ — an edit never stomps a concurrent one. */
function patchFromForm(base, values) {
	const patch = {};
	if (values.title.trim() !== base.title.trim()) patch.title = values.title.trim();
	if (values.description !== base.description) patch.description = values.description;
	if (values.weight.trim() !== base.weight.trim()) {
		const raw = values.weight.trim();
		patch.weight = raw.length === 0 ? null : Number(raw);
	}
	if (values.startDate !== base.startDate) patch.startDate = values.startDate.length === 0 ? null : values.startDate;
	if (values.dueDate !== base.dueDate) patch.dueDate = values.dueDate.length === 0 ? null : values.dueDate;
	return patch;
}
function formDirty(base, values) {
	return Object.keys(patchFromForm(base, values)).length > 0;
}
/** Inline validation before the form is sent (null = valid). */
function validateForm(values) {
	if (values.title.trim().length === 0) return "title is required";
	const weight = values.weight.trim();
	if (weight.length > 0 && !Number.isFinite(Number(weight))) return "weight must be a number";
	if (values.startDate.length > 0 && !ISO_DATE.test(values.startDate)) return "start date must be YYYY-MM-DD";
	if (values.dueDate.length > 0 && !ISO_DATE.test(values.dueDate)) return "due date must be YYYY-MM-DD";
	return null;
}
const VALUE_MAX_CHARS = 28;
function describeValue(value) {
	if (value === null || value === void 0) return "—";
	if (typeof value === "string") {
		const text = value.replace(/\s+/g, " ").trim();
		if (text.length === 0) return "empty";
		return text.length > VALUE_MAX_CHARS ? `${text.slice(0, 27)}…` : text;
	}
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	if (Array.isArray(value)) {
		const text = value.map((entry) => typeof entry === "string" || typeof entry === "number" ? String(entry) : JSON.stringify(entry)).join(", ");
		if (text.length === 0) return "—";
		return text.length > VALUE_MAX_CHARS ? `${text.slice(0, 27)}…` : text;
	}
	return "{…}";
}
/** One history line: `move · status: todo → doing`. */
function eventSummary(event) {
	const entries = Object.entries(event.patch ?? {});
	if (entries.length === 0) return event.op;
	const parts = entries.map(([field, change]) => {
		const before = Array.isArray(change) ? change[0] : void 0;
		const after = Array.isArray(change) ? change[1] : void 0;
		return `${field}: ${describeValue(before)} → ${describeValue(after)}`;
	});
	return `${event.op} · ${parts.join(", ")}`;
}
// web.tsx
/**
* pi-panel.kanban — pi-web plugin browser facet (React 19, built to web.js).
*
* Registers two contributions:
*   `sidebar.actions` → a compact `Kanban` launcher button (toggles the dock
*                       panel through `host.panel.toggle("pi-panel.kanban")`);
*   `sidebar.right`   → the board panel itself (id `pi-panel.kanban`, so the
*                       host renders its header + close button and the button
*                       above opens exactly this panel).
*
* Data comes from the plugin's own server facet: `board` / `item` RPCs plus the
* `board` SSE stream, which pushes a fresh payload whenever a watched board (or
* the project registry) changes on disk — an agent or the CLI writing an item
* shows up without a reload. Edits go through the RPCs and are applied to the
* local state from the response; a `conflict` is reported and the drawer
* reloads the item.
*
* Only `react` and this directory's `./ui.ts` are imported (the host provides
* React through its import map; the build helper externalizes it).
*/
const SEARCH_DEBOUNCE_MS = 250;
/** How long without a pushed frame before the board is re-fetched over RPC. */
const STALE_AFTER_MS = 15e3;
const STALE_CHECK_MS = 8e3;
const AUTOSCROLL_EDGE_PX = 28;
const AUTOSCROLL_STEP_PX = 14;
const POLL_QUERY_MAX_CHARS = 200;
function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
/** Narrow an SSE payload (or an RPC reply) to a board payload. */
function asBoardPayload(value) {
	if (!isRecord(value)) return null;
	if (value.ok === false) return null;
	if (value.scope !== "project" && value.scope !== "all") return null;
	const board = value.board;
	if (!isRecord(board) || !Array.isArray(board.columns)) return null;
	return value;
}
function errorText(error) {
	if (error instanceof Error) return error.message || error.name;
	if (typeof error === "string") return error;
	try {
		return String(error);
	} catch {
		return "unknown error";
	}
}
function defaultStatusFor(columns) {
	const todo = columns.find((column) => column.id === "todo");
	if (todo) return todo.id;
	return columns.find((column) => !column.done)?.id ?? columns[0]?.id ?? "todo";
}
function shortActor(id) {
	return id.startsWith("agent:") || id.startsWith("human:") ? id.slice(id.indexOf(":") + 1) : id;
}
function Glyph({ children, size = 11 }) {
	return /* @__PURE__ */ jsx("svg", {
		width: size,
		height: size,
		viewBox: "0 0 24 24",
		fill: "none",
		stroke: "currentColor",
		strokeWidth: 1.8,
		strokeLinecap: "round",
		strokeLinejoin: "round",
		"aria-hidden": "true",
		focusable: "false",
		children
	});
}
function ColumnsIcon({ size = 12 }) {
	return /* @__PURE__ */ jsx(Glyph, {
		size,
		children: /* @__PURE__ */ jsx("path", { d: "M4 5h5v14H4zM10 5h4v14h-4zM15 5h5v14h-5z" })
	});
}
function CommentIcon() {
	return /* @__PURE__ */ jsx(Glyph, { children: /* @__PURE__ */ jsx("path", { d: "M20 15a2 2 0 0 1-2 2H8l-4 3V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" }) });
}
function ChildIcon() {
	return /* @__PURE__ */ jsx(Glyph, { children: /* @__PURE__ */ jsx("path", { d: "M6 4v10a4 4 0 0 0 4 4h8M15 15l3 3-3 3" }) });
}
const sessionCwdCache = /* @__PURE__ */ new Map();
/**
* The cwd of the session the page has selected. The host's slot props only
* carry `{ id, pid }`, so the facet reads the same-origin session list once per
* session (the kanban server facet has no way to know what the browser shows).
*/
async function resolveSessionCwd(sessionId) {
	if (!sessionId) return null;
	if (sessionCwdCache.has(sessionId)) return sessionCwdCache.get(sessionId) ?? null;
	try {
		const response = await fetch("/api/sessions", {
			headers: { accept: "application/json" },
			credentials: "same-origin"
		});
		if (!response.ok) return null;
		const payload = await response.json();
		const sessions = isRecord(payload) && Array.isArray(payload.sessions) ? payload.sessions : [];
		let cwd = null;
		for (const entry of sessions) {
			if (!isRecord(entry) || entry.id !== sessionId) continue;
			if (typeof entry.cwd === "string" && entry.cwd.length > 0) cwd = entry.cwd;
			break;
		}
		sessionCwdCache.set(sessionId, cwd);
		return cwd;
	} catch {
		return null;
	}
}
const CSS = `
.pi-kanban-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border, #222b36);
  background: transparent;
  color: var(--text-dim, #9aa7b6);
  font-size: 11px;
  line-height: 1.7;
  white-space: nowrap;
  cursor: pointer;
}
.pi-kanban-action:hover {
  color: var(--text, #e7ecf2);
  background: var(--bg-hover, #1c2430);
}
.pi-kanban-action.open {
  color: var(--accent, #4cc38a);
  border-color: rgba(76, 195, 138, 0.45);
  background: var(--accent-soft, rgba(76, 195, 138, 0.14));
}
.pi-kanban-action svg { display: block; }

.pi-kanban {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg-elev, #10151b);
  color: var(--text, #e7ecf2);
  font-family: var(--sans, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif);
  font-size: 12px;
  line-height: 1.45;
}
.pi-kanban-bar {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border, #222b36);
}
.pi-kanban-seg {
  display: inline-flex;
  border: 1px solid var(--border, #222b36);
  border-radius: 999px;
  overflow: hidden;
}
.pi-kanban-seg button {
  border: 0;
  background: transparent;
  color: var(--text-dim, #9aa7b6);
  padding: 2px 8px;
  font-size: 11px;
  cursor: pointer;
}
.pi-kanban-seg button.on {
  background: var(--accent-soft, rgba(76, 195, 138, 0.14));
  color: var(--accent, #4cc38a);
  font-weight: 600;
}
.pi-kanban-select,
.pi-kanban-input,
.pi-kanban-btn {
  background: var(--bg-elev-2, #161c24);
  color: var(--text, #e7ecf2);
  border: 1px solid var(--border, #222b36);
  border-radius: var(--radius-sm, 7px);
  padding: 2px 6px;
  font-size: 11px;
  min-width: 0;
  max-width: 100%;
}
.pi-kanban-select { cursor: pointer; }
.pi-kanban-btn { cursor: pointer; white-space: nowrap; }
.pi-kanban-btn:hover:not(:disabled) { background: var(--bg-hover, #1c2430); }
.pi-kanban-btn.primary {
  background: var(--accent, #4cc38a);
  border-color: transparent;
  color: var(--accent-contrast, #04140b);
  font-weight: 600;
}
.pi-kanban-btn.primary:hover:not(:disabled) { background: var(--accent-strong, #37a874); }
.pi-kanban-btn.danger { color: var(--red, #e5534b); }
.pi-kanban-grow { flex: 1 1 auto; min-width: 0; }
.pi-kanban-search { flex: 1 1 90px; min-width: 80px; }
.pi-kanban-notice {
  flex: 0 0 auto;
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin: 6px 8px 0;
  padding: 5px 7px;
  border-radius: var(--radius-sm, 7px);
  border: 1px solid rgba(229, 83, 75, 0.35);
  background: var(--red-soft, rgba(229, 83, 75, 0.13));
  color: var(--text, #e7ecf2);
  font-size: 11px;
  overflow-wrap: anywhere;
}
.pi-kanban-notice.info {
  border-color: rgba(230, 180, 80, 0.35);
  background: var(--amber-soft, rgba(230, 180, 80, 0.14));
}
.pi-kanban-empty {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  color: var(--text-dim, #9aa7b6);
}
.pi-kanban-empty h3 {
  margin: 0;
  font-size: 13px;
  color: var(--text, #e7ecf2);
}
.pi-kanban-empty code {
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--bg-active, #202a37);
  color: var(--text, #e7ecf2);
}
.pi-kanban-board {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: stretch;
  gap: 8px;
  padding: 8px;
  overflow-x: auto;
  overflow-y: hidden;
}
.pi-kanban-col {
  flex: 0 0 208px;
  max-width: 208px;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border, #222b36);
  border-radius: var(--radius, 10px);
  background: var(--bg-elev-2, #161c24);
}
.pi-kanban-col.drop { border-color: rgba(76, 195, 138, 0.55); }
.pi-kanban-col-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--border, #222b36);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-dim, #9aa7b6);
  min-width: 0;
}
.pi-kanban-col-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-col.done .pi-kanban-col-name { color: var(--accent, #4cc38a); }
.pi-kanban-col-count {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--bg-active, #202a37);
  color: var(--text-faint, #6c7887);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.pi-kanban-col-items {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.pi-kanban-col-empty {
  padding: 6px 2px;
  color: var(--text-faint, #6c7887);
  font-size: 11px;
}
.pi-kanban-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px 7px;
  border: 1px solid var(--border, #222b36);
  border-radius: var(--radius-sm, 7px);
  background: var(--bg-elev, #10151b);
  cursor: pointer;
  user-select: none;
  /* vertical scrolling keeps working on touch; a horizontal drag moves the card */
  touch-action: pan-y;
}
.pi-kanban-card:hover { border-color: var(--border-strong, #313d4c); background: var(--bg-hover, #1c2430); }
.pi-kanban-card.selected { border-color: var(--accent, #4cc38a); }
.pi-kanban-card.dragging { opacity: 0.35; }
.pi-kanban-card:focus-visible {
  outline: 2px solid var(--accent, #4cc38a);
  outline-offset: 1px;
}
.pi-kanban-card-top { display: flex; align-items: baseline; gap: 5px; min-width: 0; }
.pi-kanban-num {
  flex: 0 0 auto;
  color: var(--text-faint, #6c7887);
  font-family: var(--mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10.5px;
}
.pi-kanban-card-title {
  font-size: 12px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.pi-kanban-card.done .pi-kanban-card-title { color: var(--text-dim, #9aa7b6); }
.pi-kanban-card-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 3px;
}
.pi-kanban-chip {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-active, #202a37);
  color: var(--text-dim, #9aa7b6);
  font-size: 10px;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pi-kanban-chip.label {
  color: var(--purple, #b18cf2);
  background: rgba(177, 140, 242, 0.16);
}
.pi-kanban-chip.mine { color: var(--accent, #4cc38a); background: var(--accent-soft, rgba(76, 195, 138, 0.14)); }
.pi-kanban-chip.due.overdue { color: var(--red, #e5534b); background: var(--red-soft, rgba(229, 83, 75, 0.13)); font-weight: 600; }
.pi-kanban-chip.due.today,
.pi-kanban-chip.due.soon { color: var(--amber, #e6b450); background: var(--amber-soft, rgba(230, 180, 80, 0.14)); }
.pi-kanban-chip.due.muted { color: var(--text-faint, #6c7887); }
.pi-kanban-chip svg { display: block; }
.pi-kanban-drop {
  height: 2px;
  border-radius: 2px;
  background: var(--accent, #4cc38a);
  margin: 1px 0;
}
.pi-kanban-ghost {
  position: fixed;
  z-index: 90;
  pointer-events: none;
  transform: translate(-50%, -50%) rotate(1deg);
  max-width: 220px;
  padding: 5px 8px;
  border: 1px solid var(--accent, #4cc38a);
  border-radius: var(--radius-sm, 7px);
  background: var(--bg-elev-2, #161c24);
  color: var(--text, #e7ecf2);
  font-size: 12px;
  box-shadow: var(--shadow-pop, 0 14px 38px rgba(0, 0, 0, 0.5));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-drawer {
  position: absolute;
  inset: 0;
  z-index: 20;
  display: flex;
  flex-direction: column;
  background: var(--bg-elev, #10151b);
}
.pi-kanban-drawer-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border, #222b36);
  min-width: 0;
}
.pi-kanban-drawer-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pi-kanban-section { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.pi-kanban-section-title {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--text-faint, #6c7887);
}
.pi-kanban-section-title .pi-kanban-grow { flex: 1 1 auto; }
.pi-kanban-row { display: flex; align-items: center; gap: 5px; flex-wrap: wrap; min-width: 0; }
.pi-kanban-field { display: flex; align-items: center; gap: 6px; min-width: 0; }
.pi-kanban-field > span {
  flex: 0 0 62px;
  color: var(--text-faint, #6c7887);
  font-size: 11px;
}
.pi-kanban-field > .pi-kanban-input,
.pi-kanban-field > .pi-kanban-select { flex: 1 1 auto; min-width: 0; }
.pi-kanban-textarea {
  width: 100%;
  min-height: 92px;
  resize: vertical;
  font-family: var(--sans, system-ui, sans-serif);
  line-height: 1.5;
}
.pi-kanban-chiplist { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; min-width: 0; }
.pi-kanban-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 5px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--bg-active, #202a37);
  color: var(--text-dim, #9aa7b6);
  font-size: 10.5px;
  cursor: pointer;
}
.pi-kanban-chip-btn:hover { border-color: var(--border-strong, #313d4c); color: var(--text, #e7ecf2); }
.pi-kanban-chip-btn.label { color: var(--purple, #b18cf2); background: rgba(177, 140, 242, 0.16); }
.pi-kanban-chip-btn .x { color: var(--text-faint, #6c7887); font-size: 10px; }
.pi-kanban-chip-btn:hover .x { color: var(--red, #e5534b); }
.pi-kanban-list { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.pi-kanban-list-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 5px;
  border-radius: var(--radius-sm, 7px);
  background: var(--bg-elev-2, #161c24);
  border: 1px solid var(--border, #222b36);
  font-size: 11px;
  min-width: 0;
}
.pi-kanban-list-row.clickable { cursor: pointer; }
.pi-kanban-list-row.clickable:hover { border-color: var(--border-strong, #313d4c); background: var(--bg-hover, #1c2430); }
.pi-kanban-list-row .pi-kanban-grow {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-muted { color: var(--text-faint, #6c7887); font-size: 10.5px; }
.pi-kanban-comment { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.pi-kanban-comment-head { display: flex; align-items: baseline; gap: 5px; font-size: 10.5px; color: var(--text-faint, #6c7887); }
.pi-kanban-comment-actor { color: var(--text-dim, #9aa7b6); font-weight: 600; }
.pi-kanban-comment-body { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 11.5px; }
.pi-kanban-event {
  display: flex;
  gap: 5px;
  font-size: 10.5px;
  color: var(--text-faint, #6c7887);
  min-width: 0;
}
.pi-kanban-event-actor { color: var(--text-dim, #9aa7b6); flex: 0 0 auto; }
.pi-kanban-event-text { overflow-wrap: anywhere; min-width: 0; }
.pi-kanban-hint { font-size: 10.5px; color: var(--amber, #e6b450); }
`;
function KanbanActionButton({ host }) {
	const open = host.panel?.id === KANBAN_PANEL_ID;
	return /* @__PURE__ */ jsxs(Fragment$1, { children: [/* @__PURE__ */ jsx("style", { children: CSS }), /* @__PURE__ */ jsxs("button", {
		type: "button",
		className: `pi-kanban-action${open ? " open" : ""}`,
		title: "Kanban board",
		"aria-pressed": open,
		onClick: () => host.panel?.toggle(KANBAN_PANEL_ID),
		children: [/* @__PURE__ */ jsx(ColumnsIcon, {}), /* @__PURE__ */ jsx("span", { children: "Kanban" })]
	})] });
}
function Card({ item, done, selected, dragging, showProject, meId, now, onOpen, onDragStart, onKeyDown }) {
	const due = dueState(item.dueDate, now);
	const dueClass = due === "none" ? "" : done ? " muted" : due;
	const assignees = item.assignees.slice(0, 3);
	const extraAssignees = item.assignees.length - assignees.length;
	const labels = item.labels.slice(0, 3);
	const extraLabels = item.labels.length - labels.length;
	return /* @__PURE__ */ jsxs("div", {
		className: `pi-kanban-card${selected ? " selected" : ""}${dragging ? " dragging" : ""}${done ? " done" : ""}`,
		"data-kanban-card": itemKeyOf(item.project, item.number),
		role: "button",
		tabIndex: 0,
		"aria-label": `${itemKeyOf(item.project, item.number)} ${item.title}`,
		title: "Drag to move · Enter to open · h/l to move between columns",
		onClick: () => onOpen(item),
		onPointerDown: (event) => onDragStart(event, item),
		onKeyDown: (event) => onKeyDown(event, item),
		children: [/* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-card-top",
			children: [/* @__PURE__ */ jsx("span", {
				className: "pi-kanban-num",
				children: showProject ? `${item.project}#${item.number}` : `#${item.number}`
			}), /* @__PURE__ */ jsx("span", {
				className: "pi-kanban-card-title",
				children: item.title
			})]
		}), (assignees.length > 0 || labels.length > 0 || item.weight !== void 0 || due !== "none" || item.children.length > 0 || item.comments > 0) && /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-card-meta",
			children: [
				due !== "none" && /* @__PURE__ */ jsx("span", {
					className: `pi-kanban-chip due ${dueClass}`,
					title: `Due ${item.dueDate}`,
					children: item.dueDate
				}),
				assignees.map((assignee) => /* @__PURE__ */ jsx("span", {
					className: `pi-kanban-chip${assignee === meId ? " mine" : ""}`,
					title: assignee,
					children: shortActor(assignee)
				}, assignee)),
				extraAssignees > 0 && /* @__PURE__ */ jsxs("span", {
					className: "pi-kanban-chip",
					children: ["+", extraAssignees]
				}),
				labels.map((label) => /* @__PURE__ */ jsx("span", {
					className: "pi-kanban-chip label",
					title: label,
					children: label
				}, label)),
				extraLabels > 0 && /* @__PURE__ */ jsxs("span", {
					className: "pi-kanban-chip",
					children: ["+", extraLabels]
				}),
				item.weight !== void 0 && /* @__PURE__ */ jsxs("span", {
					className: "pi-kanban-chip",
					title: `weight ${item.weight}`,
					children: ["w", item.weight]
				}),
				item.children.length > 0 && /* @__PURE__ */ jsxs("span", {
					className: "pi-kanban-chip",
					title: `${item.children.length} child item(s)`,
					children: [/* @__PURE__ */ jsx(ChildIcon, {}), item.children.length]
				}),
				item.comments > 0 && /* @__PURE__ */ jsxs("span", {
					className: "pi-kanban-chip",
					title: `${item.comments} comment(s)`,
					children: [/* @__PURE__ */ jsx(CommentIcon, {}), item.comments]
				})
			]
		})]
	});
}
function NewItemForm({ payload, busy, defaultProject, onCreate, onCancel }) {
	const initialProject = defaultProject.length > 0 && payload.projects.some((project) => project.id === defaultProject) ? defaultProject : payload.project ?? payload.projects[0]?.id ?? "";
	const [projectId, setProjectId] = useState(initialProject);
	const [status, setStatus] = useState(() => defaultStatusFor(projectColumns(payload.projects.find((project) => project.id === initialProject))));
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const columns = projectColumns(payload.projects.find((project) => project.id === projectId));
	const [error, setError] = useState(null);
	const submit = () => {
		if (projectId.length === 0) {
			setError("no project to create the item in");
			return;
		}
		if (title.trim().length === 0) {
			setError("title is required");
			return;
		}
		setError(null);
		onCreate({
			project: projectId,
			title: title.trim(),
			description,
			status
		});
	};
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban-drawer",
		"data-kanban-new": "",
		children: [/* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-head",
			children: [/* @__PURE__ */ jsx("span", {
				className: "pi-kanban-drawer-title",
				children: "New item"
			}), /* @__PURE__ */ jsx("button", {
				type: "button",
				className: "pi-kanban-btn",
				onClick: onCancel,
				title: "Cancel (Esc)",
				children: "Cancel"
			})]
		}), /* @__PURE__ */ jsx("div", {
			className: "pi-kanban-drawer-body",
			children: payload.projects.length === 0 ? /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-muted",
				children: [
					"No project is registered yet. Run ",
					/* @__PURE__ */ jsx("code", { children: "/pi-panel:kanban new …" }),
					" in a session first."
				]
			}) : /* @__PURE__ */ jsxs(Fragment$1, { children: [
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-field",
					children: [/* @__PURE__ */ jsx("span", { children: "Project" }), /* @__PURE__ */ jsx("select", {
						className: "pi-kanban-select",
						value: projectId,
						onChange: (event) => {
							const next = event.target.value;
							setProjectId(next);
							const nextColumns = projectColumns(payload.projects.find((project) => project.id === next));
							setStatus(defaultStatusFor(nextColumns));
						},
						children: payload.projects.map((project) => /* @__PURE__ */ jsx("option", {
							value: project.id,
							children: project.name
						}, project.id))
					})]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-field",
					children: [/* @__PURE__ */ jsx("span", { children: "Column" }), /* @__PURE__ */ jsx("select", {
						className: "pi-kanban-select",
						value: status,
						onChange: (event) => setStatus(event.target.value),
						children: columns.map((column) => /* @__PURE__ */ jsx("option", {
							value: column.id,
							children: column.name
						}, column.id))
					})]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "Title"
					}), /* @__PURE__ */ jsx("input", {
						className: "pi-kanban-input",
						value: title,
						autoFocus: true,
						placeholder: "What needs doing?",
						onChange: (event) => setTitle(event.target.value),
						onKeyDown: (event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								submit();
							}
						}
					})]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "Description"
					}), /* @__PURE__ */ jsx("textarea", {
						className: "pi-kanban-input pi-kanban-textarea",
						value: description,
						placeholder: "Optional details (markdown)",
						onChange: (event) => setDescription(event.target.value)
					})]
				}),
				error !== null && /* @__PURE__ */ jsx("div", {
					className: "pi-kanban-hint",
					children: error
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-row",
					children: [/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn primary",
						disabled: busy,
						onClick: submit,
						children: busy ? "Creating…" : "Create item"
					}), /* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn",
						onClick: onCancel,
						children: "Cancel"
					})]
				})
			] })
		})]
	});
}
function ItemDrawer({ data, form, base, labelPool, meId, busy, now, actions }) {
	const item = data.view.item;
	const [assigneeDraft, setAssigneeDraft] = useState("");
	const [labelDraft, setLabelDraft] = useState("");
	const [parentDraft, setParentDraft] = useState("");
	const [childDraft, setChildDraft] = useState("");
	const [linkType, setLinkType] = useState("related");
	const [linkDraft, setLinkDraft] = useState("");
	const [commentDraft, setCommentDraft] = useState("");
	const [formError, setFormError] = useState(null);
	const dirty = formDirty(base, form);
	const columns = data.columns.length > 0 ? data.columns : projectColumns(void 0);
	const mine = item.assignees.includes(meId);
	const events = useMemo(() => [...data.view.events].reverse(), [data.view.events]);
	const save = () => {
		const problem = validateForm(form);
		if (problem !== null) {
			setFormError(problem);
			return;
		}
		setFormError(null);
		actions.save();
	};
	const addAssignee = () => {
		const value = assigneeDraft.trim();
		if (value.length === 0) return;
		const next = item.assignees.includes(value) ? item.assignees : [...item.assignees, value];
		setAssigneeDraft("");
		if (next !== item.assignees) actions.setAssignees(next);
	};
	const addLabel = () => {
		const value = labelDraft.trim();
		if (value.length === 0) return;
		const next = item.labels.includes(value) ? item.labels : [...item.labels, value];
		setLabelDraft("");
		if (next !== item.labels) actions.setLabels(next);
	};
	const addChild = () => {
		const number = Number.parseInt(childDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("child must be an item number");
			return;
		}
		setChildDraft("");
		actions.addChild(number);
	};
	const addLink = () => {
		const number = Number.parseInt(linkDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("link target must be an item number");
			return;
		}
		setLinkDraft("");
		actions.link(linkType.trim() || "related", number);
	};
	const submitComment = () => {
		const body = commentDraft.trim();
		if (body.length === 0) return;
		setCommentDraft("");
		actions.addComment(body);
	};
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban-drawer",
		"data-kanban-detail": item.id,
		children: [/* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-head",
			children: [
				/* @__PURE__ */ jsxs("span", {
					className: "pi-kanban-num",
					children: ["#", item.number]
				}),
				/* @__PURE__ */ jsx("span", {
					className: "pi-kanban-drawer-title",
					title: item.title,
					children: item.title
				}),
				item.archived === true && /* @__PURE__ */ jsx("span", {
					className: "pi-kanban-chip",
					children: "archived"
				}),
				/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn",
					title: "Reload from disk",
					disabled: busy,
					onClick: () => actions.reload(),
					children: "Reload"
				}),
				/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn",
					title: "Close (Esc)",
					onClick: () => actions.close(),
					children: "Close"
				})
			]
		}), /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-body",
			children: [
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "Title"
					}), /* @__PURE__ */ jsx("input", {
						className: "pi-kanban-input",
						value: form.title,
						onChange: (event) => actions.setForm({
							...form,
							title: event.target.value
						}),
						onKeyDown: (event) => {
							if (event.key === "Enter") {
								event.preventDefault();
								save();
							}
						}
					})]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-row",
					children: [
						/* @__PURE__ */ jsxs("select", {
							className: "pi-kanban-select",
							value: item.status,
							title: "Move to column",
							onChange: (event) => actions.move(event.target.value),
							children: [columns.every((column) => column.id !== item.status) && /* @__PURE__ */ jsxs("option", {
								value: item.status,
								children: [item.status, " (unknown column)"]
							}), columns.map((column) => /* @__PURE__ */ jsx("option", {
								value: column.id,
								children: column.name
							}, column.id))]
						}),
						mine ? /* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn",
							disabled: busy,
							onClick: () => actions.release(),
							children: "Release"
						}) : /* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn",
							disabled: busy,
							onClick: () => actions.claim(),
							children: "Claim"
						}),
						/* @__PURE__ */ jsx("span", { className: "pi-kanban-grow" }),
						/* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn danger",
							disabled: busy,
							title: item.archived === true ? "Restore this item" : "Archive this item",
							onClick: () => actions.setArchived(item.archived !== true),
							children: item.archived === true ? "Restore" : "Archive"
						})
					]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "Assignees"
					}), /* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-chiplist",
						children: [
							item.assignees.map((assignee) => /* @__PURE__ */ jsxs("button", {
								type: "button",
								className: `pi-kanban-chip-btn${assignee === meId ? " mine" : ""}`,
								title: `Remove ${assignee}`,
								onClick: () => actions.setAssignees(item.assignees.filter((entry) => entry !== assignee)),
								children: [shortActor(assignee), /* @__PURE__ */ jsx("span", {
									className: "x",
									children: "×"
								})]
							}, assignee)),
							/* @__PURE__ */ jsx("input", {
								className: "pi-kanban-input",
								value: assigneeDraft,
								placeholder: "agent:name",
								size: 12,
								onChange: (event) => setAssigneeDraft(event.target.value),
								onKeyDown: (event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										addAssignee();
									}
								}
							}),
							/* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn",
								onClick: addAssignee,
								children: "Add"
							})
						]
					})]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "Labels"
					}), /* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-chiplist",
						children: [
							item.labels.map((label) => /* @__PURE__ */ jsxs("button", {
								type: "button",
								className: "pi-kanban-chip-btn label",
								title: `Remove ${label}`,
								onClick: () => actions.setLabels(item.labels.filter((entry) => entry !== label)),
								children: [label, /* @__PURE__ */ jsx("span", {
									className: "x",
									children: "×"
								})]
							}, label)),
							/* @__PURE__ */ jsx("input", {
								className: "pi-kanban-input",
								value: labelDraft,
								placeholder: "label",
								size: 10,
								list: "pi-kanban-label-pool",
								onChange: (event) => setLabelDraft(event.target.value),
								onKeyDown: (event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										addLabel();
									}
								}
							}),
							/* @__PURE__ */ jsx("datalist", {
								id: "pi-kanban-label-pool",
								children: labelPool.map((label) => /* @__PURE__ */ jsx("option", { value: label }, label))
							}),
							/* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn",
								onClick: addLabel,
								children: "Add"
							})
						]
					})]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-section",
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-section-title",
							children: "Fields"
						}),
						/* @__PURE__ */ jsxs("label", {
							className: "pi-kanban-field",
							children: [/* @__PURE__ */ jsx("span", { children: "Weight" }), /* @__PURE__ */ jsx("input", {
								className: "pi-kanban-input",
								value: form.weight,
								inputMode: "decimal",
								placeholder: "—",
								onChange: (event) => actions.setForm({
									...form,
									weight: event.target.value
								})
							})]
						}),
						/* @__PURE__ */ jsxs("label", {
							className: "pi-kanban-field",
							children: [/* @__PURE__ */ jsx("span", { children: "Start" }), /* @__PURE__ */ jsx("input", {
								className: "pi-kanban-input",
								type: "date",
								value: form.startDate,
								onChange: (event) => actions.setForm({
									...form,
									startDate: event.target.value
								})
							})]
						}),
						/* @__PURE__ */ jsxs("label", {
							className: "pi-kanban-field",
							children: [/* @__PURE__ */ jsx("span", { children: "Due" }), /* @__PURE__ */ jsx("input", {
								className: "pi-kanban-input",
								type: "date",
								value: form.dueDate,
								onChange: (event) => actions.setForm({
									...form,
									dueDate: event.target.value
								})
							})]
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-field",
							children: [/* @__PURE__ */ jsx("span", { children: "Parent" }), data.parentItem ? /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-row pi-kanban-grow",
								children: [/* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-btn",
									title: "Open the parent item",
									onClick: () => actions.openItem(item.project, data.parentItem.number),
									children: [
										"#",
										data.parentItem.number,
										" ",
										data.parentItem.title || "(untitled)"
									]
								}), /* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-btn",
									title: "Clear the parent",
									onClick: () => actions.setParent(null),
									children: "Clear"
								})]
							}) : /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-row pi-kanban-grow",
								children: [/* @__PURE__ */ jsx("input", {
									className: "pi-kanban-input",
									value: parentDraft,
									placeholder: "item #",
									size: 6,
									inputMode: "numeric",
									onChange: (event) => setParentDraft(event.target.value),
									onKeyDown: (event) => {
										if (event.key !== "Enter") return;
										event.preventDefault();
										const number = Number.parseInt(parentDraft.trim(), 10);
										if (!Number.isSafeInteger(number) || number <= 0) {
											setFormError("parent must be an item number");
											return;
										}
										setParentDraft("");
										actions.setParent(number);
									}
								}), /* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-btn",
									onClick: () => {
										const number = Number.parseInt(parentDraft.trim(), 10);
										if (!Number.isSafeInteger(number) || number <= 0) {
											setFormError("parent must be an item number");
											return;
										}
										setParentDraft("");
										actions.setParent(number);
									},
									children: "Set parent"
								})]
							})]
						})
					]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-section-title",
						children: ["Description", dirty && /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-hint",
							children: "· unsaved changes"
						})]
					}), /* @__PURE__ */ jsx("textarea", {
						className: "pi-kanban-input pi-kanban-textarea",
						value: form.description,
						placeholder: "Add context, acceptance criteria, links…",
						onChange: (event) => actions.setForm({
							...form,
							description: event.target.value
						})
					})]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-row",
					children: [
						/* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn primary",
							disabled: busy || !dirty,
							onClick: save,
							children: busy ? "Saving…" : "Save changes"
						}),
						dirty && /* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn",
							disabled: busy,
							onClick: () => actions.setForm(base),
							children: "Discard"
						}),
						formError !== null && /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-hint",
							children: formError
						})
					]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-section",
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-section-title",
							children: "Children"
						}),
						data.childItems.length === 0 ? /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-muted",
							children: "No child items."
						}) : /* @__PURE__ */ jsx("div", {
							className: "pi-kanban-list",
							children: data.childItems.map((child) => /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-list-row",
								children: [
									/* @__PURE__ */ jsxs("button", {
										type: "button",
										className: "pi-kanban-btn",
										title: "Open this item",
										onClick: () => actions.openItem(item.project, child.number),
										children: ["#", child.number]
									}),
									/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-grow",
										title: child.title,
										children: child.title || "(untitled)"
									}),
									/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-muted",
										children: child.status
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn",
										title: "Remove the parent link",
										onClick: () => actions.removeChild(child.number),
										children: "×"
									})
								]
							}, child.number))
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-row",
							children: [/* @__PURE__ */ jsx("input", {
								className: "pi-kanban-input",
								value: childDraft,
								placeholder: "item # to adopt",
								size: 10,
								inputMode: "numeric",
								onChange: (event) => setChildDraft(event.target.value),
								onKeyDown: (event) => {
									if (event.key === "Enter") {
										event.preventDefault();
										addChild();
									}
								}
							}), /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn",
								onClick: addChild,
								children: "Add child"
							})]
						})
					]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-section",
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-section-title",
							children: "Links"
						}),
						item.links.length === 0 ? /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-muted",
							children: "No linked items."
						}) : /* @__PURE__ */ jsx("div", {
							className: "pi-kanban-list",
							children: item.links.map((link) => /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-list-row",
								children: [
									/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-chip",
										children: link.type
									}),
									/* @__PURE__ */ jsxs("button", {
										type: "button",
										className: "pi-kanban-btn",
										title: "Open the linked item",
										onClick: () => actions.openItem(item.project, link.item),
										children: ["#", link.item]
									}),
									/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-grow",
										title: link.title ?? "",
										children: link.title ?? "(missing item)"
									}),
									link.status !== void 0 && /* @__PURE__ */ jsx("span", {
										className: "pi-kanban-muted",
										children: link.status
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn",
										title: "Remove this link",
										onClick: () => actions.unlink(link.type, link.item),
										children: "×"
									})
								]
							}, `${link.type}:${link.item}`))
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-row",
							children: [
								/* @__PURE__ */ jsx("input", {
									className: "pi-kanban-input",
									value: linkType,
									title: "Link type (related, blocks, dup…)",
									size: 7,
									onChange: (event) => setLinkType(event.target.value)
								}),
								/* @__PURE__ */ jsx("input", {
									className: "pi-kanban-input",
									value: linkDraft,
									placeholder: "item #",
									size: 7,
									inputMode: "numeric",
									onChange: (event) => setLinkDraft(event.target.value),
									onKeyDown: (event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											addLink();
										}
									}
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-btn",
									onClick: addLink,
									children: "Link"
								})
							]
						})
					]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-section",
					children: [
						/* @__PURE__ */ jsxs("span", {
							className: "pi-kanban-section-title",
							children: ["Comments", /* @__PURE__ */ jsx("span", {
								className: "pi-kanban-muted",
								children: item.comments
							})]
						}),
						data.view.comments.length === 0 ? /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-muted",
							children: "No comments yet."
						}) : /* @__PURE__ */ jsx("div", {
							className: "pi-kanban-list",
							children: data.view.comments.map((comment, index) => /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-comment",
								children: [/* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-comment-head",
									children: [/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-comment-actor",
										title: comment.actor.id,
										children: comment.actor.name
									}), /* @__PURE__ */ jsx("span", { children: formatAgo(comment.ts, now) })]
								}), /* @__PURE__ */ jsx("div", {
									className: "pi-kanban-comment-body",
									children: comment.body
								})]
							}, `${comment.ts}-${index}`))
						}),
						/* @__PURE__ */ jsx("textarea", {
							className: "pi-kanban-input pi-kanban-textarea",
							style: { minHeight: 56 },
							value: commentDraft,
							placeholder: "Write a comment… (Ctrl+Enter)",
							onChange: (event) => setCommentDraft(event.target.value),
							onKeyDown: (event) => {
								if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
									event.preventDefault();
									submitComment();
								}
							}
						}),
						/* @__PURE__ */ jsx("div", {
							className: "pi-kanban-row",
							children: /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn",
								disabled: busy,
								onClick: submitComment,
								children: "Comment"
							})
						})
					]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "History"
					}), events.length === 0 ? /* @__PURE__ */ jsx("span", {
						className: "pi-kanban-muted",
						children: "No history yet."
					}) : events.map((event, index) => /* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-event",
						children: [/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-event-actor",
							title: event.actor.id,
							children: event.actor.name
						}), /* @__PURE__ */ jsxs("span", {
							className: "pi-kanban-event-text",
							children: [
								eventSummary(event),
								" · ",
								formatAgo(event.ts, now)
							]
						})]
					}, `${event.ts}-${event.rev}-${index}`))]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-muted",
					children: [
						"rev ",
						item.rev,
						" · updated ",
						formatAgo(item.updatedAt, now),
						" by ",
						item.updatedBy.name,
						" · created",
						" ",
						formatAgo(item.createdAt, now),
						" by ",
						item.createdBy.name
					]
				})
			]
		})]
	});
}
function resolveDropTarget(board, x, y, draggedKey) {
	if (!board) return null;
	const columns = Array.from(board.querySelectorAll("[data-kanban-column]"));
	if (columns.length === 0) return null;
	let best = null;
	for (const element of columns) {
		const rect = element.getBoundingClientRect();
		const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
		if (best === null || distance < best.distance) best = {
			element,
			distance
		};
	}
	if (best === null) return null;
	const column = best.element.dataset.kanbanColumn ?? "";
	if (column.length === 0) return null;
	const cards = Array.from(best.element.querySelectorAll("[data-kanban-card]")).filter((card) => card.dataset.kanbanCard !== draggedKey);
	let index = cards.length;
	for (let position = 0; position < cards.length; position += 1) {
		const rect = cards[position].getBoundingClientRect();
		if (y < rect.top + rect.height / 2) {
			index = position;
			break;
		}
	}
	return {
		column,
		index
	};
}
function KanbanPanel({ plugin, host }) {
	const [cwd, setCwd] = useState(null);
	const [cwdReady, setCwdReady] = useState(false);
	const [scope, setScope] = useState("project");
	const [projectSel, setProjectSel] = useState("");
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [assigneeFilter, setAssigneeFilter] = useState("");
	const [labelFilter, setLabelFilter] = useState("");
	const [payload, setPayload] = useState(null);
	const [error, setError] = useState(null);
	const [notice, setNotice] = useState(null);
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState(null);
	const [itemData, setItemData] = useState(null);
	const [itemError, setItemError] = useState(null);
	const [form, setForm] = useState(null);
	const [base, setBase] = useState(null);
	const [drag, setDrag] = useState(null);
	const [now, setNow] = useState(() => Date.now());
	const boardRef = useRef(null);
	const genRef = useRef(0);
	const lastPushRef = useRef(0);
	const dragRef = useRef(null);
	const lastDragEndRef = useRef(0);
	const payloadRef = useRef(null);
	const detailRef = useRef(null);
	const hostRef = useRef(host);
	hostRef.current = host;
	payloadRef.current = payload;
	detailRef.current = detail;
	const selectedSessionId = host.selectedSession?.id ?? null;
	useEffect(() => {
		let cancelled = false;
		setCwdReady(false);
		(async () => {
			const resolved = await resolveSessionCwd(selectedSessionId);
			if (cancelled) return;
			setCwd(resolved);
			setCwdReady(true);
		})();
		return () => {
			cancelled = true;
		};
	}, [selectedSessionId]);
	useEffect(() => {
		const timer = setTimeout(() => setQ(search.trim().slice(0, POLL_QUERY_MAX_CHARS)), SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [search]);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 3e4);
		return () => clearInterval(timer);
	}, []);
	const call = useCallback(async (method, params) => {
		try {
			const raw = await plugin.rpc.call(method, params);
			if (!isRecord(raw)) return {
				ok: false,
				code: "bad-response",
				error: "empty response"
			};
			if (raw.ok !== true) return {
				ok: false,
				code: typeof raw.code === "string" ? raw.code : "rpc-failed",
				error: typeof raw.error === "string" ? raw.error : `${method} failed`
			};
			return raw;
		} catch (thrown) {
			return {
				ok: false,
				code: "rpc-error",
				error: errorText(thrown)
			};
		}
	}, [plugin]);
	const boardParams = useMemo(() => {
		const params = { scope };
		if (cwd !== null) params.cwd = cwd;
		if (scope === "project" && projectSel.length > 0) params.project = projectSel;
		const filter = {};
		if (q.length > 0) filter.q = q;
		if (assigneeFilter.length > 0) filter.assignee = assigneeFilter;
		if (labelFilter.length > 0) filter.label = labelFilter;
		if (Object.keys(filter).length > 0) params.filter = filter;
		return params;
	}, [
		scope,
		cwd,
		projectSel,
		q,
		assigneeFilter,
		labelFilter
	]);
	const fetchBoard = useCallback(async (generation) => {
		const reply = await call("board", boardParams);
		if (generation !== genRef.current) return;
		if (reply.ok !== true) {
			setError(reply.error);
			return;
		}
		const next = asBoardPayload(reply);
		if (next === null) {
			setError("unexpected board response");
			return;
		}
		setPayload(next);
		setError(null);
		lastPushRef.current = Date.now();
	}, [call, boardParams]);
	useEffect(() => {
		if (!cwdReady) return;
		const generation = ++genRef.current;
		const query = { scope };
		if (cwd !== null) query.cwd = cwd;
		if (scope === "project" && projectSel.length > 0) query.project = projectSel;
		if (q.length > 0) query.q = q;
		if (assigneeFilter.length > 0) query.assignee = assigneeFilter;
		if (labelFilter.length > 0) query.label = labelFilter;
		const connection = plugin.events.open("board", query);
		const off = connection.on("board", (data) => {
			if (generation !== genRef.current) return;
			const next = asBoardPayload(data);
			if (next === null) return;
			setPayload(next);
			setError(null);
			lastPushRef.current = Date.now();
		});
		fetchBoard(generation);
		return () => {
			off();
			connection.close();
		};
	}, [
		cwdReady,
		cwd,
		scope,
		projectSel,
		q,
		assigneeFilter,
		labelFilter,
		plugin,
		fetchBoard
	]);
	useEffect(() => {
		const timer = setInterval(() => {
			if (Date.now() - lastPushRef.current > STALE_AFTER_MS) fetchBoard(genRef.current);
		}, STALE_CHECK_MS);
		return () => clearInterval(timer);
	}, [fetchBoard]);
	const detailKey = detail?.kind === "item" ? itemKeyOf(detail.project, detail.number) : null;
	const loadItem = useCallback(async (target, keepDraft) => {
		const reply = await call("item", {
			project: target.project,
			number: target.number
		});
		if (reply.ok !== true) {
			setItemError(reply.error);
			return;
		}
		const data = reply;
		if (!isRecord(data.view) || !isRecord(data.view.item)) {
			setItemError("unexpected item response");
			return;
		}
		const values = formFromItem(data.view.item);
		setItemData(data);
		setItemError(null);
		setBase(values);
		if (!keepDraft) setForm(values);
		else setForm((current) => current ?? values);
	}, [call]);
	useEffect(() => {
		if (detail === null || detail.kind !== "item") {
			setItemData(null);
			setItemError(null);
			setForm(null);
			setBase(null);
			return;
		}
		const target = {
			project: detail.project,
			number: detail.number
		};
		setItemData(null);
		setItemError(null);
		setForm(null);
		setBase(null);
		loadItem(target, false);
	}, [detailKey, loadItem]);
	const frameSeq = payload?.seq ?? 0;
	useEffect(() => {
		if (detail === null || detail.kind !== "item") return;
		if (itemData === null) return;
		loadItem({
			project: detail.project,
			number: detail.number
		}, true);
	}, [
		detailKey,
		frameSeq,
		loadItem
	]);
	const reportFailure = useCallback((method, reply, options = {}) => {
		const text = `${method}: ${reply.error}`;
		setNotice(text);
		hostRef.current.toast(text, "error");
		if (reply.code === "conflict" && options.conflictReload === true && detailRef.current?.kind === "item") {
			const target = detailRef.current;
			loadItem({
				project: target.project,
				number: target.number
			}, false);
			fetchBoard(genRef.current);
		}
	}, [fetchBoard, loadItem]);
	const run = useCallback(async (method, params, options = {}) => {
		setBusy(true);
		const reply = await call(method, params);
		setBusy(false);
		if (reply.ok !== true) {
			reportFailure(method, reply, options);
			return null;
		}
		setNotice(null);
		fetchBoard(genRef.current);
		const target = detailRef.current;
		if (target !== null && target.kind === "item") loadItem({
			project: target.project,
			number: target.number
		}, true);
		return reply;
	}, [
		call,
		fetchBoard,
		loadItem,
		reportFailure
	]);
	const performMove = useCallback(async (item, plan) => {
		const params = {
			project: item.project,
			number: item.number,
			status: plan.status,
			expectedRev: item.rev
		};
		if (plan.order !== void 0) params.order = plan.order;
		await run("move", params, { conflictReload: true });
	}, [run]);
	const dragEffectActive = drag !== null;
	useEffect(() => {
		if (!dragEffectActive) return;
		const onMove = (event) => {
			const current = dragRef.current;
			if (current === null) return;
			const dx = event.clientX - current.startX;
			const dy = event.clientY - current.startY;
			if (!(current.active || dx * dx + dy * dy > 36)) return;
			const board = boardRef.current;
			if (board !== null) {
				const rect = board.getBoundingClientRect();
				if (event.clientX < rect.left + AUTOSCROLL_EDGE_PX) board.scrollLeft -= AUTOSCROLL_STEP_PX;
				else if (event.clientX > rect.right - AUTOSCROLL_EDGE_PX) board.scrollLeft += AUTOSCROLL_STEP_PX;
			}
			const target = resolveDropTarget(board, event.clientX, event.clientY, current.key);
			const next = {
				...current,
				active: true,
				x: event.clientX,
				y: event.clientY,
				target
			};
			dragRef.current = next;
			setDrag(next);
		};
		const onUp = () => {
			const current = dragRef.current;
			dragRef.current = null;
			if (current !== null && current.active) lastDragEndRef.current = Date.now();
			setDrag(null);
			if (current === null || !current.active || current.target === null) return;
			const view = payloadRef.current;
			if (view === null) return;
			const dropTarget = current.target;
			if (dropTarget === null) return;
			const item = findItemInBoard(view.board, current.project, current.number);
			if (item === null) return;
			const columnItems = (view.board.columns.find((entry) => entry.id === dropTarget.column)?.items ?? []).map((entry) => ({
				project: entry.project,
				number: entry.number,
				status: entry.status,
				order: entry.order
			}));
			const project = view.projects.find((entry) => entry.id === item.project);
			const plan = planMove({
				scope: view.scope,
				item: {
					project: item.project,
					number: item.number,
					status: item.status,
					order: item.order
				},
				targetColumn: dropTarget.column,
				index: dropTarget.index,
				columnItems,
				projectColumns: projectColumns(project)
			});
			if (!plan.ok) {
				setNotice(plan.error);
				hostRef.current.toast(plan.error, "error");
				return;
			}
			if (plan.noop) return;
			performMove(item, plan);
		};
		const onCancel = () => {
			const current = dragRef.current;
			dragRef.current = null;
			if (current !== null && current.active) lastDragEndRef.current = Date.now();
			setDrag(null);
		};
		window.addEventListener("pointermove", onMove);
		window.addEventListener("pointerup", onUp);
		window.addEventListener("pointercancel", onCancel);
		return () => {
			window.removeEventListener("pointermove", onMove);
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
		};
	}, [dragEffectActive, performMove]);
	const beginDrag = useCallback((event, item) => {
		if (event.button !== 0) return;
		if (dragRef.current !== null) return;
		const next = {
			key: itemKeyOf(item.project, item.number),
			project: item.project,
			number: item.number,
			title: item.title,
			status: item.status,
			order: item.order,
			startX: event.clientX,
			startY: event.clientY,
			x: event.clientX,
			y: event.clientY,
			active: false,
			target: null
		};
		dragRef.current = next;
		setDrag(next);
	}, []);
	const moveByColumn = useCallback((item, delta) => {
		const view = payloadRef.current;
		if (view === null) return;
		const columns = view.board.columns.filter((column) => column.id !== "unknown");
		const statusColumn = columns.findIndex((column) => column.id === item.status);
		const currentIndex = statusColumn >= 0 ? statusColumn : columns.findIndex((column) => {
			return columnDropStatus(projectColumns(view.projects.find((entry) => entry.id === item.project)), column.id) === item.status;
		});
		const nextIndex = Math.max(0, Math.min(columns.length - 1, (currentIndex < 0 ? 0 : currentIndex) + delta));
		const target = columns[nextIndex];
		if (target === void 0 || nextIndex === currentIndex) return;
		const status = columnDropStatus(projectColumns(view.projects.find((entry) => entry.id === item.project)), target.id);
		if (status === null) {
			setNotice(`no column "${target.id}" on this board`);
			return;
		}
		if (status === item.status) return;
		const key = itemKeyOf(item.project, item.number);
		const card = boardRef.current?.querySelector(`[data-kanban-card="${key}"]`);
		const hadFocus = card !== null && card !== void 0 && document.activeElement === card;
		performMove(item, { status }).then(() => {
			if (!hadFocus) return;
			const refocus = () => {
				const active = document.activeElement;
				if (!(active === null || active === document.body || active instanceof HTMLElement && active.dataset.kanbanCard !== void 0)) return;
				boardRef.current?.querySelector(`[data-kanban-card="${key}"]`)?.focus();
			};
			refocus();
			setTimeout(refocus, 200);
		});
	}, [performMove]);
	const openItem = useCallback((project, number) => {
		setDetail({
			kind: "item",
			project,
			number
		});
	}, []);
	/** A click right after a drag is the tail of that drag, not an open request. */
	const openFromBoard = useCallback((project, number) => {
		if (Date.now() - lastDragEndRef.current < 400) return;
		setDetail({
			kind: "item",
			project,
			number
		});
	}, []);
	const drawerActions = useMemo(() => {
		const item = itemData?.view.item;
		if (item === void 0) return {
			close: () => setDetail(null),
			openItem,
			setForm: () => {},
			save: () => {},
			move: () => {},
			setAssignees: () => {},
			setLabels: () => {},
			setParent: () => {},
			addChild: () => {},
			removeChild: () => {},
			addComment: () => {},
			link: () => {},
			unlink: () => {},
			setArchived: () => {},
			claim: () => {},
			release: () => {},
			reload: () => {}
		};
		const target = {
			project: item.project,
			number: item.number
		};
		return {
			close: () => setDetail(null),
			openItem,
			setForm: (values) => setForm(values),
			save: () => {
				if (form === null || base === null) return;
				const problem = validateForm(form);
				if (problem !== null) {
					setNotice(problem);
					return;
				}
				const patch = patchFromForm(base, form);
				if (Object.keys(patch).length === 0) return;
				run("update", {
					...target,
					patch,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			move: (status) => {
				if (status === item.status) return;
				performMove(item, { status });
			},
			setAssignees: (next) => {
				run("update", {
					...target,
					patch: { assignees: next },
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			setLabels: (next) => {
				run("update", {
					...target,
					patch: { labels: next },
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			setParent: (parent) => {
				run("parent", {
					...target,
					parent,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			addChild: (number) => {
				run("parent", {
					project: item.project,
					number,
					parent: item.number
				});
			},
			removeChild: (number) => {
				run("parent", {
					project: item.project,
					number,
					parent: null
				});
			},
			addComment: (body) => {
				run("comment", {
					...target,
					body,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			link: (type, number) => {
				run("link", {
					...target,
					type,
					item: number,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			unlink: (type, number) => {
				run("unlink", {
					...target,
					type,
					item: number,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			setArchived: (archived) => {
				run("archive", {
					...target,
					archived,
					expectedRev: item.rev
				}).then((reply) => {
					if (reply !== null && archived) setDetail(null);
				});
			},
			claim: () => {
				run("claim", {
					...target,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			release: () => {
				run("release", {
					...target,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			reload: () => {
				loadItem(target, false);
				fetchBoard(genRef.current);
			}
		};
	}, [
		base,
		fetchBoard,
		form,
		itemData,
		loadItem,
		openItem,
		performMove,
		run
	]);
	useEffect(() => {
		if (detail === null) return;
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			const active = document.activeElement;
			const tag = active instanceof HTMLElement ? active.tagName : "";
			if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
			setDetail(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [detail]);
	const meId = payload?.actor.id ?? "";
	const projects = payload?.projects ?? [];
	const renderBoard = (view) => {
		const dragState = drag !== null && drag.active ? drag : null;
		if (view.board.columns.length === 0) return /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-empty",
			children: [/* @__PURE__ */ jsx("h3", { children: view.projects.length === 0 ? "No kanban project yet" : "No items yet" }), view.projects.length === 0 ? /* @__PURE__ */ jsxs(Fragment$1, { children: [/* @__PURE__ */ jsxs("div", { children: [
				"Projects are registered from a session: run ",
				/* @__PURE__ */ jsx("code", { children: "/pi-panel:kanban new \"title\"" }),
				" ",
				"in the session whose directory belongs to the project."
			] }), /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-muted",
				children: view.current.cwd !== null ? `This session is at ${view.current.cwd}; it was not registered automatically.` : "Open a session and press the Kanban button again, or register a project from the CLI."
			})] }) : /* @__PURE__ */ jsxs(Fragment$1, { children: [/* @__PURE__ */ jsxs("div", { children: [
				"Press ",
				/* @__PURE__ */ jsx("b", { children: "New" }),
				" to add the first item to",
				" ",
				/* @__PURE__ */ jsx("code", { children: view.project ?? view.projects[0]?.id ?? "this project" }),
				"."
			] }), /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-muted",
				children: [
					"Agents can add one too: ",
					/* @__PURE__ */ jsx("code", { children: "/pi-panel:kanban new \"title\"" }),
					"."
				]
			})] })]
		});
		return /* @__PURE__ */ jsx("div", {
			className: "pi-kanban-board",
			ref: boardRef,
			children: view.board.columns.map((column) => {
				const isTarget = dragState !== null && dragState.target !== null && dragState.target.column === column.id;
				const visible = dragState !== null ? column.items.filter((item) => itemKeyOf(item.project, item.number) !== dragState.key) : column.items;
				const dropIndex = isTarget && dragState !== null && dragState.target !== null ? Math.max(0, Math.min(visible.length, dragState.target.index)) : -1;
				return /* @__PURE__ */ jsxs("div", {
					className: `pi-kanban-col${isTarget ? " drop" : ""}${column.done ? " done" : ""}`,
					"data-kanban-column": column.id,
					children: [/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-col-head",
						children: [/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-col-name",
							title: column.name,
							children: column.name
						}), /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-col-count",
							children: column.items.length
						})]
					}), /* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-col-items",
						children: [
							visible.map((item, index) => /* @__PURE__ */ jsxs(Fragment, { children: [dropIndex === index && /* @__PURE__ */ jsx("div", { className: "pi-kanban-drop" }), /* @__PURE__ */ jsx(Card, {
								item,
								done: column.done,
								selected: detail?.kind === "item" && detail.project === item.project && detail.number === item.number,
								dragging: dragState !== null && dragState.key === itemKeyOf(item.project, item.number),
								showProject: view.scope === "all",
								meId,
								now,
								onOpen: (target) => openFromBoard(target.project, target.number),
								onDragStart: beginDrag,
								onKeyDown: (event, target) => {
									const key = event.key;
									if (key === "Enter" || key === " ") {
										event.preventDefault();
										openFromBoard(target.project, target.number);
										return;
									}
									if (key === "h" || key === "ArrowLeft") {
										event.preventDefault();
										moveByColumn(target, -1);
										return;
									}
									if (key === "l" || key === "ArrowRight") {
										event.preventDefault();
										moveByColumn(target, 1);
									}
								}
							})] }, item.id)),
							dropIndex === visible.length && /* @__PURE__ */ jsx("div", { className: "pi-kanban-drop" }),
							column.items.length === 0 && !isTarget && /* @__PURE__ */ jsx("div", {
								className: "pi-kanban-col-empty",
								children: "—"
							})
						]
					})]
				}, column.id);
			})
		});
	};
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban",
		children: [
			/* @__PURE__ */ jsx("style", { children: CSS }),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-bar",
				children: [
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-seg",
						role: "group",
						"aria-label": "Board scope",
						children: [/* @__PURE__ */ jsx("button", {
							type: "button",
							className: scope === "project" ? "on" : "",
							title: "Show the board of the current project",
							onClick: () => setScope("project"),
							children: "This project"
						}), /* @__PURE__ */ jsx("button", {
							type: "button",
							className: scope === "all" ? "on" : "",
							title: "Show every registered project, grouped by column",
							onClick: () => setScope("all"),
							children: "All projects"
						})]
					}),
					scope === "project" && /* @__PURE__ */ jsxs("select", {
						className: "pi-kanban-select",
						title: "Project",
						value: payload?.project ?? "",
						onChange: (event) => setProjectSel(event.target.value),
						children: [
							payload !== null && payload.project === null && /* @__PURE__ */ jsx("option", {
								value: "",
								children: "No project"
							}),
							projects.map((project) => /* @__PURE__ */ jsxs("option", {
								value: project.id,
								children: [project.name, payload?.current.projectId === project.id ? " (this session)" : ""]
							}, project.id)),
							payload !== null && payload.project !== null && !projects.some((project) => project.id === payload.project) && /* @__PURE__ */ jsxs("option", {
								value: payload.project,
								children: [payload.project, " (unregistered)"]
							})
						]
					}),
					/* @__PURE__ */ jsx("span", { className: "pi-kanban-grow" }),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn primary",
						title: "Create a new item",
						onClick: () => setDetail({ kind: "new" }),
						children: "+ New"
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn",
						title: "Refresh",
						onClick: () => void fetchBoard(genRef.current),
						children: "⟳"
					})
				]
			}),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-bar",
				children: [
					/* @__PURE__ */ jsx("input", {
						className: "pi-kanban-input pi-kanban-search",
						type: "search",
						placeholder: "Search title or description…",
						value: search,
						onChange: (event) => setSearch(event.target.value)
					}),
					/* @__PURE__ */ jsxs("select", {
						className: "pi-kanban-select",
						title: "Filter by assignee",
						value: assigneeFilter,
						onChange: (event) => setAssigneeFilter(event.target.value),
						children: [/* @__PURE__ */ jsx("option", {
							value: "",
							children: "Anyone"
						}), (payload?.assignees ?? []).map((assignee) => /* @__PURE__ */ jsx("option", {
							value: assignee,
							children: shortActor(assignee)
						}, assignee))]
					}),
					/* @__PURE__ */ jsxs("select", {
						className: "pi-kanban-select",
						title: "Filter by label",
						value: labelFilter,
						onChange: (event) => setLabelFilter(event.target.value),
						children: [/* @__PURE__ */ jsx("option", {
							value: "",
							children: "Any label"
						}), (payload?.labels ?? []).map((label) => /* @__PURE__ */ jsx("option", {
							value: label,
							children: label
						}, label))]
					})
				]
			}),
			notice !== null && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-notice",
				role: "status",
				children: [/* @__PURE__ */ jsx("span", {
					className: "pi-kanban-grow",
					children: notice
				}), /* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn",
					onClick: () => setNotice(null),
					children: "×"
				})]
			}),
			error !== null && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-notice",
				role: "alert",
				children: [/* @__PURE__ */ jsx("span", {
					className: "pi-kanban-grow",
					children: error
				}), /* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn",
					onClick: () => void fetchBoard(genRef.current),
					children: "Retry"
				})]
			}),
			payload !== null && payload.board.broken.length > 0 && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-notice info",
				role: "status",
				children: [payload.board.broken.length, " item file(s) could not be parsed and were skipped"]
			}),
			payload === null ? /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-empty",
				children: error !== null ? "Board unavailable." : "Loading board…"
			}) : renderBoard(payload),
			detail !== null && detail.kind === "new" && payload !== null && /* @__PURE__ */ jsx(NewItemForm, {
				payload,
				busy,
				defaultProject: payload.project ?? payload.current.projectId ?? payload.projects[0]?.id ?? "",
				onCancel: () => setDetail(null),
				onCreate: (input) => {
					run("create", {
						project: input.project,
						title: input.title,
						description: input.description,
						status: input.status
					}).then((reply) => {
						if (reply === null) return;
						const created = reply.item;
						setDetail(null);
						if (typeof created?.number === "number") fetchBoard(genRef.current);
					});
				}
			}),
			detail !== null && detail.kind === "item" && (itemData !== null && form !== null && base !== null ? /* @__PURE__ */ jsx(ItemDrawer, {
				data: itemData,
				form,
				base,
				labelPool: payload?.labels ?? [],
				meId,
				busy,
				now,
				actions: drawerActions
			}, `${detailKey}:${itemData.view.item.number}`) : /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-drawer",
				children: [/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-drawer-head",
					children: [/* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-drawer-title",
						children: [
							"#",
							detail.number,
							" ",
							itemError ?? "loading…"
						]
					}), /* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn",
						onClick: () => setDetail(null),
						children: "Close"
					})]
				}), /* @__PURE__ */ jsx("div", {
					className: "pi-kanban-drawer-body",
					children: itemError !== null ? /* @__PURE__ */ jsxs(Fragment$1, { children: [/* @__PURE__ */ jsx("div", {
						className: "pi-kanban-hint",
						children: itemError
					}), /* @__PURE__ */ jsx("div", {
						className: "pi-kanban-row",
						children: /* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn",
							onClick: () => void loadItem({
								project: detail.project,
								number: detail.number
							}, false),
							children: "Retry"
						})
					})] }) : /* @__PURE__ */ jsx("div", {
						className: "pi-kanban-muted",
						children: "Loading item…"
					})
				})]
			})),
			drag !== null && drag.active && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-ghost",
				style: {
					left: drag.x,
					top: drag.y
				},
				children: [
					/* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-num",
						children: ["#", drag.number]
					}),
					" ",
					drag.title
				]
			})
		]
	});
}
async function activate(ctx) {
	const disposeAction = ctx.slots.register("sidebar.actions", {
		id: `${KANBAN_PANEL_ID}.action`,
		order: 50,
		title: "Kanban"
	}, KanbanActionButton);
	const disposePanel = ctx.slots.register("sidebar.right", {
		id: KANBAN_PANEL_ID,
		order: 50,
		title: "Kanban"
	}, KanbanPanel);
	return () => {
		if (typeof disposePanel === "function") disposePanel();
		if (typeof disposeAction === "function") disposeAction();
	};
}
export { activate };
