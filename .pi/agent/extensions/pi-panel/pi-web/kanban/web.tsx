/**
 * pi-panel.kanban — pi-web plugin browser facet (React 19, built to web.js).
 *
 * Registers two contributions:
 *   `sidebar.actions` → a compact `Kanban` launcher button (toggles the main
 *                       view through `host.view.toggle("pi-panel.kanban")`);
 *   `main`            → the board as a pi-web **main view**: while active it
 *                       replaces the whole session window (host header + chat
 *                       + composer) instead of docking in a sidebar. Id
 *                       `pi-panel.kanban`, so the host renders its own chrome
 *                       (title + `Back to session`) and the button above opens
 *                       exactly this view.
 *
 * Data comes from the plugin's own server facet: `board` / `item` RPCs plus the
 * `board` SSE stream, which pushes a fresh payload whenever a watched board (or
 * the project registry) changes on disk — an agent or the CLI writing an item
 * shows up without a reload. Edits go through the RPCs and are applied to the
 * local state from the response; a `conflict` is reported and the drawer
 * reloads the item.
 *
 * Projects are LOGICAL projects a human maintains (create / edit / delete):
 * the panel opens on `All projects` (the aggregated board) and a project is
 * chosen explicitly from the selector — nothing is inferred from a session cwd.
 *
 * Only `react` and this directory's `./ui.ts` are imported (the host provides
 * React through its import map; the build helper externalizes it).
 */
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	CSSProperties,
	ChangeEvent,
	ComponentType,
	KeyboardEvent as ReactKeyboardEvent,
	PointerEvent as ReactPointerEvent,
	ReactNode,
} from "react";
import {
	KANBAN_PANEL_ID,
	PROJECTS_COLUMNS_HINT,
	PROJECTS_TEXT_HINT,
	columnDropStatus,
	columnsFromText,
	dueState,
	eventSummary,
	findItemInBoard,
	formatAgo,
	formDirty,
	formFromItem,
	itemKeyOf,
	patchFromForm,
	planMove,
	projectColumns,
	projectFormDirty,
	projectFormFromProject,
	projectIdPreview,
	projectPatchFromForm,
	validateForm,
	validateProjectForm,
	type BoardColumnView,
	type BoardPayload,
	type ColumnDef,
	type ItemFormValues,
	type ItemPayload,
	type KanbanItemView,
	type KanbanProject,
	type ProjectFormValues,
	type RpcFailure,
} from "./ui.ts";

// ---------------------------------------------------------------------------
// Host contract types (structural; no host package imports)
// ---------------------------------------------------------------------------

interface PluginEventConnection {
	on(event: string, handler: (data: unknown) => void): () => void;
	close(): void;
}

interface PluginClient {
	name: string;
	version: string;
	title: string;
	rpc: { call<T = unknown>(method: string, params?: unknown): Promise<T> };
	events: { open(stream: string, query?: Record<string, string>): PluginEventConnection };
	host: { openSession(agentId: string): void; toast(text: string, kind?: "error" | "info" | "success"): void };
}

interface HostPanelControls {
	readonly id: string | null;
	open(id: string): void;
	close(): void;
	toggle(id: string): void;
}

/** Host main-view controls (`main` slot): replaces the session window while active. */
interface HostViewControls {
	readonly id: string | null;
	open(id: string): void;
	close(): void;
	toggle(id: string): void;
}

interface SlotHostProps {
	selectedSession: { id: string; pid?: number | null } | null;
	openSession(agentId: string): void;
	toast(text: string, kind?: "error" | "info" | "success"): void;
	panel: HostPanelControls;
	/** Main view controls (optional: older hosts only pass `panel`). */
	view?: HostViewControls;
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
			options: { id: string; order?: number; title?: string },
			component: ComponentType<any>,
		): () => void;
	};
}

/** What `plugin.rpc.call` resolves to for our methods (never rejects on a handled failure). */
type RpcReply<T extends object = Record<string, unknown>> = ({ ok: true } & T) | RpcFailure;

// ---------------------------------------------------------------------------
// Constants + tiny presentational helpers
// ---------------------------------------------------------------------------

const SEARCH_DEBOUNCE_MS = 250;
/** How long without a pushed frame before the board is re-fetched over RPC. */
const STALE_AFTER_MS = 15_000;
const STALE_CHECK_MS = 8_000;
const DRAG_THRESHOLD_PX = 6;
const AUTOSCROLL_EDGE_PX = 28;
const AUTOSCROLL_STEP_PX = 14;
const POLL_QUERY_MAX_CHARS = 200;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Narrow an SSE payload (or an RPC reply) to a board payload. */
function asBoardPayload(value: unknown): BoardPayload | null {
	if (!isRecord(value)) return null;
	if (value.ok === false) return null;
	if (value.scope !== "project" && value.scope !== "all") return null;
	const board = value.board;
	if (!isRecord(board) || !Array.isArray(board.columns)) return null;
	return value as unknown as BoardPayload;
}

function errorText(error: unknown): string {
	if (error instanceof Error) return error.message || error.name;
	if (typeof error === "string") return error;
	try {
		return String(error);
	} catch {
		return "unknown error";
	}
}

function defaultStatusFor(columns: readonly ColumnDef[]): string {
	const todo = columns.find((column) => column.id === "todo");
	if (todo) return todo.id;
	const open = columns.find((column) => !column.done);
	return open?.id ?? columns[0]?.id ?? "todo";
}

function shortActor(id: string): string {
	return id.startsWith("agent:") || id.startsWith("human:") ? id.slice(id.indexOf(":") + 1) : id;
}

// --- icons (stroke style of the host's own icon set) -----------------------

function Glyph({ children, size = 11 }: { children: ReactNode; size?: number }) {
	return (
		<svg
			width={size}
			height={size}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
			aria-hidden="true"
			focusable="false"
		>
			{children}
		</svg>
	);
}

function ColumnsIcon({ size = 12 }: { size?: number }) {
	return (
		<Glyph size={size}>
			<path d="M4 5h5v14H4zM10 5h4v14h-4zM15 5h5v14h-5z" />
		</Glyph>
	);
}

function CommentIcon() {
	return (
		<Glyph>
			<path d="M20 15a2 2 0 0 1-2 2H8l-4 3V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z" />
		</Glyph>
	);
}

function ChildIcon() {
	return (
		<Glyph>
			<path d="M6 4v10a4 4 0 0 0 4 4h8M15 15l3 3-3 3" />
		</Glyph>
	);
}

// ---------------------------------------------------------------------------
// CSS (scoped to .pi-kanban-*, host CSS variables with fallbacks)
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Launcher button (`sidebar.actions`)
// ---------------------------------------------------------------------------

function KanbanActionButton({ host }: SlotProps) {
	const open = host.view?.id === KANBAN_PANEL_ID;
	return (
		<>
			<style>{CSS}</style>
			<button
				type="button"
				className={`pi-kanban-action${open ? " open" : ""}`}
				title="Kanban board"
				aria-pressed={open}
				onClick={() => host.view?.toggle(KANBAN_PANEL_ID)}
			>
				<ColumnsIcon />
				<span>Kanban</span>
			</button>
		</>
	);
}

// ---------------------------------------------------------------------------
// Card + column
// ---------------------------------------------------------------------------

interface CardProps {
	item: KanbanItemView;
	done: boolean;
	selected: boolean;
	dragging: boolean;
	/** global view: cards of several boards share a column, so name the board */
	showProject: boolean;
	meId: string;
	now: number;
	onOpen(item: KanbanItemView): void;
	onDragStart(event: ReactPointerEvent<HTMLDivElement>, item: KanbanItemView): void;
	onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>, item: KanbanItemView): void;
}

function Card({ item, done, selected, dragging, showProject, meId, now, onOpen, onDragStart, onKeyDown }: CardProps) {
	const due = dueState(item.dueDate, now);
	const dueClass = due === "none" ? "" : done ? " muted" : due;
	const assignees = item.assignees.slice(0, 3);
	const extraAssignees = item.assignees.length - assignees.length;
	const labels = item.labels.slice(0, 3);
	const extraLabels = item.labels.length - labels.length;
	return (
		<div
			className={`pi-kanban-card${selected ? " selected" : ""}${dragging ? " dragging" : ""}${done ? " done" : ""}`}
			data-kanban-card={itemKeyOf(item.project, item.number)}
			role="button"
			tabIndex={0}
			aria-label={`${itemKeyOf(item.project, item.number)} ${item.title}`}
			title="Drag to move · Enter to open · h/l to move between columns"
			onClick={() => onOpen(item)}
			onPointerDown={(event) => onDragStart(event, item)}
			onKeyDown={(event) => onKeyDown(event, item)}
		>
			<div className="pi-kanban-card-top">
				<span className="pi-kanban-num">{showProject ? `${item.project}#${item.number}` : `#${item.number}`}</span>
				<span className="pi-kanban-card-title">{item.title}</span>
			</div>
			{(assignees.length > 0 || labels.length > 0 || item.weight !== undefined || due !== "none" || item.children.length > 0 || item.comments > 0) && (
				<div className="pi-kanban-card-meta">
					{due !== "none" && (
						<span className={`pi-kanban-chip due ${dueClass}`} title={`Due ${item.dueDate}`}>
							{item.dueDate}
						</span>
					)}
					{assignees.map((assignee) => (
						<span
							key={assignee}
							className={`pi-kanban-chip${assignee === meId ? " mine" : ""}`}
							title={assignee}
						>
							{shortActor(assignee)}
						</span>
					))}
					{extraAssignees > 0 && <span className="pi-kanban-chip">+{extraAssignees}</span>}
					{labels.map((label) => (
						<span key={label} className="pi-kanban-chip label" title={label}>
							{label}
						</span>
					))}
					{extraLabels > 0 && <span className="pi-kanban-chip">+{extraLabels}</span>}
					{item.weight !== undefined && (
						<span className="pi-kanban-chip" title={`weight ${item.weight}`}>
							w{item.weight}
						</span>
					)}
					{item.children.length > 0 && (
						<span className="pi-kanban-chip" title={`${item.children.length} child item(s)`}>
							<ChildIcon />
							{item.children.length}
						</span>
					)}
					{item.comments > 0 && (
						<span className="pi-kanban-chip" title={`${item.comments} comment(s)`}>
							<CommentIcon />
							{item.comments}
						</span>
					)}
				</div>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// New item form (inside the drawer)
// ---------------------------------------------------------------------------

interface NewItemFormProps {
	payload: BoardPayload;
	busy: boolean;
	defaultProject: string;
	onCreate(input: { project: string; title: string; description: string; status: string }): void;
	onCancel(): void;
}

function NewItemForm({ payload, busy, defaultProject, onCreate, onCancel }: NewItemFormProps) {
	const initialProject =
		defaultProject.length > 0 && payload.projects.some((project) => project.id === defaultProject)
			? defaultProject
			: (payload.project ?? payload.projects[0]?.id ?? "");
	const [projectId, setProjectId] = useState(initialProject);
	const [status, setStatus] = useState(() => defaultStatusFor(projectColumns(payload.projects.find((project) => project.id === initialProject))));
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const columns = projectColumns(payload.projects.find((project) => project.id === projectId));
	const [error, setError] = useState<string | null>(null);

	const submit = (): void => {
		if (projectId.length === 0) {
			setError("no project to create the item in");
			return;
		}
		if (title.trim().length === 0) {
			setError("title is required");
			return;
		}
		setError(null);
		onCreate({ project: projectId, title: title.trim(), description, status });
	};

	return (
		<div
			className="pi-kanban-drawer"
			data-kanban-new=""
			role="dialog"
			aria-modal="true"
			tabIndex={-1}
		>
			<div className="pi-kanban-drawer-head">
				<span className="pi-kanban-drawer-title">New item</span>
				<button type="button" className="pi-kanban-btn" onClick={onCancel} title="Cancel (Esc)">
					Cancel
				</button>
			</div>
			<div className="pi-kanban-drawer-body">
				{payload.projects.length === 0 ? (
					<div className="pi-kanban-muted">
						No project yet — create one first, then add an item to it.
					</div>
				) : (
					<>
						<label className="pi-kanban-field">
							<span>Project</span>
							<select
								className="pi-kanban-select"
								value={projectId}
								onChange={(event: ChangeEvent<HTMLSelectElement>) => {
									const next = event.target.value;
									setProjectId(next);
									const nextColumns = projectColumns(payload.projects.find((project) => project.id === next));
									setStatus(defaultStatusFor(nextColumns));
								}}
							>
								{payload.projects.map((project) => (
									<option key={project.id} value={project.id}>
										{project.name}
									</option>
								))}
							</select>
						</label>
						<label className="pi-kanban-field">
							<span>Column</span>
							<select
								className="pi-kanban-select"
								value={status}
								onChange={(event: ChangeEvent<HTMLSelectElement>) => setStatus(event.target.value)}
							>
								{columns.map((column) => (
									<option key={column.id} value={column.id}>
										{column.name}
									</option>
								))}
							</select>
						</label>
						<label className="pi-kanban-section">
							<span className="pi-kanban-section-title">Title</span>
							<input
								className="pi-kanban-input"
								value={title}
								autoFocus
								placeholder="What needs doing?"
								onChange={(event: ChangeEvent<HTMLInputElement>) => setTitle(event.target.value)}
								onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
									if (event.key === "Enter") {
										event.preventDefault();
										submit();
									}
								}}
							/>
						</label>
						<label className="pi-kanban-section">
							<span className="pi-kanban-section-title">Description</span>
							<textarea
								className="pi-kanban-input pi-kanban-textarea"
								value={description}
								placeholder="Optional details (markdown)"
								onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setDescription(event.target.value)}
							/>
						</label>
						{error !== null && <div className="pi-kanban-hint">{error}</div>}
						<div className="pi-kanban-row">
							<button type="button" className="pi-kanban-btn primary" disabled={busy} onClick={submit}>
								{busy ? "Creating…" : "Create item"}
							</button>
							<button type="button" className="pi-kanban-btn" onClick={onCancel}>
								Cancel
							</button>
						</div>
					</>
				)}
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Project dialog (new / settings)
// ---------------------------------------------------------------------------

interface ProjectDialogProps {
	mode: "new" | "edit";
	project: KanbanProject | null;
	busy: boolean;
	onClose(): void;
	onSave(values: ProjectFormValues, base: ProjectFormValues): void;
	/** delete the project; returns the failure to render, or null when it is gone */
	onDelete?(force: boolean): Promise<RpcFailure | null>;
}

function ProjectDialog({ mode, project, busy, onClose, onSave, onDelete }: ProjectDialogProps) {
	const base = useMemo(() => projectFormFromProject(project), [project]);
	const [values, setValues] = useState<ProjectFormValues>(base);
	const [error, setError] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<{ items: number; message: string } | null>(null);
	const [deleting, setDeleting] = useState(false);

	// the project arrives with the payload: fill the form when it lands
	useEffect(() => {
		setValues(base);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [base.id, base.name, base.description, base.repos, base.paths, base.columns]);

	const set = (field: keyof ProjectFormValues, value: string): void => {
		setValues((current) => ({ ...current, [field]: value }));
	};

	const save = (): void => {
		const problem = validateProjectForm(values, { isNew: mode === "new" });
		if (problem !== null) {
			setError(problem);
			return;
		}
		setError(null);
		onSave(values, base);
	};

	const remove = async (): Promise<void> => {
		if (!onDelete) return;
		setDeleting(true);
		const failure = await onDelete(false);
		setDeleting(false);
		if (failure === null) return;
		if (failure.code === "conflict") {
			setConfirm({ items: typeof failure.items === "number" ? failure.items : 0, message: failure.error });
			return;
		}
		setError(failure.error);
	};

	const removeAnyway = async (): Promise<void> => {
		if (!onDelete) return;
		setDeleting(true);
		const failure = await onDelete(true);
		setDeleting(false);
		if (failure !== null) setError(failure.error);
	};

	return (
		<div
			className="pi-kanban-drawer"
			data-kanban-project={mode}
			role="dialog"
			aria-modal="true"
			tabIndex={-1}
		>
			<div className="pi-kanban-drawer-head">
				<span className="pi-kanban-drawer-title">
					{mode === "new" ? "New project" : `Project ${project?.id ?? ""}`}
				</span>
				<button type="button" className="pi-kanban-btn" onClick={onClose} title="Cancel (Esc)">
					Cancel
				</button>
			</div>
			<div className="pi-kanban-drawer-body">
				<label className="pi-kanban-field">
					<span>Name</span>
					<input
						className="pi-kanban-input"
						value={values.name}
						autoFocus
						placeholder="e.g. yvault"
						onChange={(event: ChangeEvent<HTMLInputElement>) => set("name", event.target.value)}
					/>
				</label>
				{mode === "new" && (
					<label className="pi-kanban-field">
						<span>Id</span>
						<input
							className="pi-kanban-input"
							value={values.id}
							placeholder="optional slug (default: from the name)"
							onChange={(event: ChangeEvent<HTMLInputElement>) => set("id", event.target.value)}
						/>
						{projectIdPreview(values.id) !== "" && (
							<span className="pi-kanban-muted">
								{projectIdPreview(values.id) === values.id.trim()
									? `saved as ${projectIdPreview(values.id)}`
									: `will be saved as ${projectIdPreview(values.id)} (ids are lowercase slugs)`}
							</span>
						)}
					</label>
				)}
				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">Description</span>
					<textarea
						className="pi-kanban-input pi-kanban-textarea"
						value={values.description}
						placeholder="Optional — what this project is about"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) => set("description", event.target.value)}
					/>
				</label>
				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">Repositories ({PROJECTS_TEXT_HINT})</span>
					<textarea
						className="pi-kanban-input pi-kanban-textarea"
						value={values.repos}
						placeholder="git@github.com:org/repo.git\n/home/me/src/repo"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) => set("repos", event.target.value)}
					/>
					<span className="pi-kanban-muted">
						Informational only — shown here and handed to agents as context; it never decides
						which project an item belongs to.
					</span>
				</label>
				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">Local paths ({PROJECTS_TEXT_HINT})</span>
					<textarea
						className="pi-kanban-input pi-kanban-textarea"
						value={values.paths}
						placeholder="/home/me/src/repo"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) => set("paths", event.target.value)}
					/>
				</label>
				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">Columns</span>
					<textarea
						className="pi-kanban-input pi-kanban-textarea"
						value={values.columns}
						placeholder="doing | Doing | doing | open"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) => set("columns", event.target.value)}
					/>
					<span className="pi-kanban-muted">
						{PROJECTS_COLUMNS_HINT}; an empty list keeps the five defaults.
					</span>
				</label>
				{error !== null && <div className="pi-kanban-hint">{error}</div>}
				{confirm !== null && (
					<div className="pi-kanban-notice" role="alert">
						<span className="pi-kanban-grow">{confirm.message}</span>
						<button
							type="button"
							className="pi-kanban-btn danger"
							disabled={deleting}
							onClick={() => void removeAnyway()}
						>
							Delete project ({confirm.items} item{confirm.items === 1 ? "" : "s"})
						</button>
						<button type="button" className="pi-kanban-btn" onClick={() => setConfirm(null)}>
							Cancel
						</button>
					</div>
				)}
				<div className="pi-kanban-row">
					<button
						type="button"
						className="pi-kanban-btn primary"
						disabled={busy}
						onClick={save}
					>
						{busy ? "Saving…" : mode === "new" ? "Create project" : "Save changes"}
					</button>
					{mode === "edit" && onDelete !== undefined && (
						<button
							type="button"
							className="pi-kanban-btn danger"
							disabled={deleting || busy}
							onClick={() => void remove()}
						>
							Delete project
						</button>
					)}
					{projectFormDirty(base, values) && mode === "edit" && (
						<span className="pi-kanban-muted">unsaved changes</span>
					)}
				</div>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Item drawer
// ---------------------------------------------------------------------------

interface DrawerActions {
	close(): void;
	openItem(project: string, number: number): void;
	setForm(values: ItemFormValues): void;
	save(): void;
	move(status: string): void;
	setAssignees(next: string[]): void;
	setLabels(next: string[]): void;
	setParent(parent: number | null): void;
	addChild(number: number): void;
	removeChild(number: number): void;
	addComment(body: string): void;
	link(type: string, item: number): void;
	unlink(type: string, item: number): void;
	setArchived(archived: boolean): void;
	claim(): void;
	release(): void;
	reload(): void;
}

interface ItemDrawerProps {
	data: ItemPayload;
	form: ItemFormValues;
	base: ItemFormValues;
	labelPool: string[];
	meId: string;
	busy: boolean;
	now: number;
	actions: DrawerActions;
}

function ItemDrawer({ data, form, base, labelPool, meId, busy, now, actions }: ItemDrawerProps) {
	const item = data.view.item;
	// the drawer is a modal dialog: focus moves into it on open, so Escape
	// belongs to the drawer (and not to the host's "leave the main view").
	const rootRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		rootRef.current?.focus();
	}, []);
	const [assigneeDraft, setAssigneeDraft] = useState("");
	const [labelDraft, setLabelDraft] = useState("");
	const [parentDraft, setParentDraft] = useState("");
	const [childDraft, setChildDraft] = useState("");
	const [linkType, setLinkType] = useState("related");
	const [linkDraft, setLinkDraft] = useState("");
	const [commentDraft, setCommentDraft] = useState("");
	const [formError, setFormError] = useState<string | null>(null);
	const dirty = formDirty(base, form);
	const columns = data.columns.length > 0 ? data.columns : projectColumns(undefined);
	const mine = item.assignees.includes(meId);
	const events = useMemo(() => [...data.view.events].reverse(), [data.view.events]);

	const save = (): void => {
		const problem = validateForm(form);
		if (problem !== null) {
			setFormError(problem);
			return;
		}
		setFormError(null);
		actions.save();
	};

	const addAssignee = (): void => {
		const value = assigneeDraft.trim();
		if (value.length === 0) return;
		const next = item.assignees.includes(value) ? item.assignees : [...item.assignees, value];
		setAssigneeDraft("");
		if (next !== item.assignees) actions.setAssignees(next);
	};

	const addLabel = (): void => {
		const value = labelDraft.trim();
		if (value.length === 0) return;
		const next = item.labels.includes(value) ? item.labels : [...item.labels, value];
		setLabelDraft("");
		if (next !== item.labels) actions.setLabels(next);
	};

	const addChild = (): void => {
		const number = Number.parseInt(childDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("child must be an item number");
			return;
		}
		setChildDraft("");
		actions.addChild(number);
	};

	const addLink = (): void => {
		const number = Number.parseInt(linkDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("link target must be an item number");
			return;
		}
		setLinkDraft("");
		actions.link(linkType.trim() || "related", number);
	};

	const submitComment = (): void => {
		const body = commentDraft.trim();
		if (body.length === 0) return;
		setCommentDraft("");
		actions.addComment(body);
	};

	return (
		<div
			ref={rootRef}
			className="pi-kanban-drawer"
			data-kanban-detail={item.id}
			role="dialog"
			aria-modal="true"
			tabIndex={-1}
		>
			<div className="pi-kanban-drawer-head">
				<span className="pi-kanban-num">#{item.number}</span>
				<span className="pi-kanban-drawer-title" title={item.title}>
					{item.title}
				</span>
				{item.archived === true && <span className="pi-kanban-chip">archived</span>}
				<button
					type="button"
					className="pi-kanban-btn"
					title="Reload from disk"
					disabled={busy}
					onClick={() => actions.reload()}
				>
					Reload
				</button>
				<button type="button" className="pi-kanban-btn" title="Close (Esc)" onClick={() => actions.close()}>
					Close
				</button>
			</div>
			<div className="pi-kanban-drawer-body">
				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">Title</span>
					<input
						className="pi-kanban-input"
						value={form.title}
						onChange={(event: ChangeEvent<HTMLInputElement>) =>
							actions.setForm({ ...form, title: event.target.value })
						}
						onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
							if (event.key === "Enter") {
								event.preventDefault();
								save();
							}
						}}
					/>
				</label>

				<div className="pi-kanban-row">
					<select
						className="pi-kanban-select"
						value={item.status}
						title="Move to column"
						onChange={(event: ChangeEvent<HTMLSelectElement>) => actions.move(event.target.value)}
					>
						{columns.every((column) => column.id !== item.status) && (
							<option value={item.status}>{item.status} (unknown column)</option>
						)}
						{columns.map((column) => (
							<option key={column.id} value={column.id}>
								{column.name}
							</option>
						))}
					</select>
					{mine ? (
						<button type="button" className="pi-kanban-btn" disabled={busy} onClick={() => actions.release()}>
							Release
						</button>
					) : (
						<button type="button" className="pi-kanban-btn" disabled={busy} onClick={() => actions.claim()}>
							Claim
						</button>
					)}
					<span className="pi-kanban-grow" />
					<button
						type="button"
						className="pi-kanban-btn danger"
						disabled={busy}
						title={item.archived === true ? "Restore this item" : "Archive this item"}
						onClick={() => actions.setArchived(item.archived !== true)}
					>
						{item.archived === true ? "Restore" : "Archive"}
					</button>
				</div>

				<div className="pi-kanban-section">
					<span className="pi-kanban-section-title">Assignees</span>
					<div className="pi-kanban-chiplist">
						{item.assignees.map((assignee) => (
							<button
								key={assignee}
								type="button"
								className={`pi-kanban-chip-btn${assignee === meId ? " mine" : ""}`}
								title={`Remove ${assignee}`}
								onClick={() => actions.setAssignees(item.assignees.filter((entry) => entry !== assignee))}
							>
								{shortActor(assignee)}
								<span className="x">×</span>
							</button>
						))}
						<input
							className="pi-kanban-input"
							value={assigneeDraft}
							placeholder="agent:name"
							size={12}
							onChange={(event: ChangeEvent<HTMLInputElement>) => setAssigneeDraft(event.target.value)}
							onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
								if (event.key === "Enter") {
									event.preventDefault();
									addAssignee();
								}
							}}
						/>
						<button type="button" className="pi-kanban-btn" onClick={addAssignee}>
							Add
						</button>
					</div>
				</div>

				<div className="pi-kanban-section">
					<span className="pi-kanban-section-title">Labels</span>
					<div className="pi-kanban-chiplist">
						{item.labels.map((label) => (
							<button
								key={label}
								type="button"
								className="pi-kanban-chip-btn label"
								title={`Remove ${label}`}
								onClick={() => actions.setLabels(item.labels.filter((entry) => entry !== label))}
							>
								{label}
								<span className="x">×</span>
							</button>
						))}
						<input
							className="pi-kanban-input"
							value={labelDraft}
							placeholder="label"
							size={10}
							list="pi-kanban-label-pool"
							onChange={(event: ChangeEvent<HTMLInputElement>) => setLabelDraft(event.target.value)}
							onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
								if (event.key === "Enter") {
									event.preventDefault();
									addLabel();
								}
							}}
						/>
						<datalist id="pi-kanban-label-pool">
							{labelPool.map((label) => (
								<option key={label} value={label} />
							))}
						</datalist>
						<button type="button" className="pi-kanban-btn" onClick={addLabel}>
							Add
						</button>
					</div>
				</div>

				<div className="pi-kanban-section">
					<span className="pi-kanban-section-title">Fields</span>
					<label className="pi-kanban-field">
						<span>Weight</span>
						<input
							className="pi-kanban-input"
							value={form.weight}
							inputMode="decimal"
							placeholder="—"
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								actions.setForm({ ...form, weight: event.target.value })
							}
						/>
					</label>
					<label className="pi-kanban-field">
						<span>Start</span>
						<input
							className="pi-kanban-input"
							type="date"
							value={form.startDate}
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								actions.setForm({ ...form, startDate: event.target.value })
							}
						/>
					</label>
					<label className="pi-kanban-field">
						<span>Due</span>
						<input
							className="pi-kanban-input"
							type="date"
							value={form.dueDate}
							onChange={(event: ChangeEvent<HTMLInputElement>) =>
								actions.setForm({ ...form, dueDate: event.target.value })
							}
						/>
					</label>
					<div className="pi-kanban-field">
						<span>Parent</span>
						{data.parentItem ? (
							<div className="pi-kanban-row pi-kanban-grow">
								<button
									type="button"
									className="pi-kanban-btn"
									title="Open the parent item"
									onClick={() => actions.openItem(item.project, data.parentItem!.number)}
								>
									#{data.parentItem.number} {data.parentItem.title || "(untitled)"}
								</button>
								<button
									type="button"
									className="pi-kanban-btn"
									title="Clear the parent"
									onClick={() => actions.setParent(null)}
								>
									Clear
								</button>
							</div>
						) : (
							<div className="pi-kanban-row pi-kanban-grow">
								<input
									className="pi-kanban-input"
									value={parentDraft}
									placeholder="item #"
									size={6}
									inputMode="numeric"
									onChange={(event: ChangeEvent<HTMLInputElement>) => setParentDraft(event.target.value)}
									onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
										if (event.key !== "Enter") return;
										event.preventDefault();
										const number = Number.parseInt(parentDraft.trim(), 10);
										if (!Number.isSafeInteger(number) || number <= 0) {
											setFormError("parent must be an item number");
											return;
										}
										setParentDraft("");
										actions.setParent(number);
									}}
								/>
								<button
									type="button"
									className="pi-kanban-btn"
									onClick={() => {
										const number = Number.parseInt(parentDraft.trim(), 10);
										if (!Number.isSafeInteger(number) || number <= 0) {
											setFormError("parent must be an item number");
											return;
										}
										setParentDraft("");
										actions.setParent(number);
									}}
								>
									Set parent
								</button>
							</div>
						)}
					</div>
				</div>

				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">
						Description
						{dirty && <span className="pi-kanban-hint">· unsaved changes</span>}
					</span>
					<textarea
						className="pi-kanban-input pi-kanban-textarea"
						value={form.description}
						placeholder="Add context, acceptance criteria, links…"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
							actions.setForm({ ...form, description: event.target.value })
						}
					/>
				</label>
				<div className="pi-kanban-row">
					<button type="button" className="pi-kanban-btn primary" disabled={busy || !dirty} onClick={save}>
						{busy ? "Saving…" : "Save changes"}
					</button>
					{dirty && (
						<button
							type="button"
							className="pi-kanban-btn"
							disabled={busy}
							onClick={() => actions.setForm(base)}
						>
							Discard
						</button>
					)}
					{formError !== null && <span className="pi-kanban-hint">{formError}</span>}
				</div>

				<div className="pi-kanban-section">
					<span className="pi-kanban-section-title">Children</span>
					{data.childItems.length === 0 ? (
						<span className="pi-kanban-muted">No child items.</span>
					) : (
						<div className="pi-kanban-list">
							{data.childItems.map((child) => (
								<div className="pi-kanban-list-row" key={child.number}>
									<button
										type="button"
										className="pi-kanban-btn"
										title="Open this item"
										onClick={() => actions.openItem(item.project, child.number)}
									>
										#{child.number}
									</button>
									<span className="pi-kanban-grow" title={child.title}>
										{child.title || "(untitled)"}
									</span>
									<span className="pi-kanban-muted">{child.status}</span>
									<button
										type="button"
										className="pi-kanban-btn"
										title="Remove the parent link"
										onClick={() => actions.removeChild(child.number)}
									>
										×
									</button>
								</div>
							))}
						</div>
					)}
					<div className="pi-kanban-row">
						<input
							className="pi-kanban-input"
							value={childDraft}
							placeholder="item # to adopt"
							size={10}
							inputMode="numeric"
							onChange={(event: ChangeEvent<HTMLInputElement>) => setChildDraft(event.target.value)}
							onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
								if (event.key === "Enter") {
									event.preventDefault();
									addChild();
								}
							}}
						/>
						<button type="button" className="pi-kanban-btn" onClick={addChild}>
							Add child
						</button>
					</div>
				</div>

				<div className="pi-kanban-section">
					<span className="pi-kanban-section-title">Links</span>
					{item.links.length === 0 ? (
						<span className="pi-kanban-muted">No linked items.</span>
					) : (
						<div className="pi-kanban-list">
							{item.links.map((link) => (
								<div className="pi-kanban-list-row" key={`${link.type}:${link.item}`}>
									<span className="pi-kanban-chip">{link.type}</span>
									<button
										type="button"
										className="pi-kanban-btn"
										title="Open the linked item"
										onClick={() => actions.openItem(item.project, link.item)}
									>
										#{link.item}
									</button>
									<span className="pi-kanban-grow" title={link.title ?? ""}>
										{link.title ?? "(missing item)"}
									</span>
									{link.status !== undefined && <span className="pi-kanban-muted">{link.status}</span>}
									<button
										type="button"
										className="pi-kanban-btn"
										title="Remove this link"
										onClick={() => actions.unlink(link.type, link.item)}
									>
										×
									</button>
								</div>
							))}
						</div>
					)}
					<div className="pi-kanban-row">
						<input
							className="pi-kanban-input"
							value={linkType}
							title="Link type (related, blocks, dup…)"
							size={7}
							onChange={(event: ChangeEvent<HTMLInputElement>) => setLinkType(event.target.value)}
						/>
						<input
							className="pi-kanban-input"
							value={linkDraft}
							placeholder="item #"
							size={7}
							inputMode="numeric"
							onChange={(event: ChangeEvent<HTMLInputElement>) => setLinkDraft(event.target.value)}
							onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
								if (event.key === "Enter") {
									event.preventDefault();
									addLink();
								}
							}}
						/>
						<button type="button" className="pi-kanban-btn" onClick={addLink}>
							Link
						</button>
					</div>
				</div>

				<div className="pi-kanban-section">
					<span className="pi-kanban-section-title">
						Comments
						<span className="pi-kanban-muted">{item.comments}</span>
					</span>
					{data.view.comments.length === 0 ? (
						<span className="pi-kanban-muted">No comments yet.</span>
					) : (
						<div className="pi-kanban-list">
							{data.view.comments.map((comment, index) => (
								<div className="pi-kanban-comment" key={`${comment.ts}-${index}`}>
									<div className="pi-kanban-comment-head">
										<span className="pi-kanban-comment-actor" title={comment.actor.id}>
											{comment.actor.name}
										</span>
										<span>{formatAgo(comment.ts, now)}</span>
									</div>
									<div className="pi-kanban-comment-body">{comment.body}</div>
								</div>
							))}
						</div>
					)}
					<textarea
						className="pi-kanban-input pi-kanban-textarea"
						style={{ minHeight: 56 }}
						value={commentDraft}
						placeholder="Write a comment… (Ctrl+Enter)"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setCommentDraft(event.target.value)}
						onKeyDown={(event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
							if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
								event.preventDefault();
								submitComment();
							}
						}}
					/>
					<div className="pi-kanban-row">
						<button type="button" className="pi-kanban-btn" disabled={busy} onClick={submitComment}>
							Comment
						</button>
					</div>
				</div>

				<div className="pi-kanban-section">
					<span className="pi-kanban-section-title">History</span>
					{events.length === 0 ? (
						<span className="pi-kanban-muted">No history yet.</span>
					) : (
						events.map((event, index) => (
							<div className="pi-kanban-event" key={`${event.ts}-${event.rev}-${index}`}>
								<span className="pi-kanban-event-actor" title={event.actor.id}>
									{event.actor.name}
								</span>
								<span className="pi-kanban-event-text">
									{eventSummary(event)} · {formatAgo(event.ts, now)}
								</span>
							</div>
						))
					)}
				</div>

				<div className="pi-kanban-muted">
					rev {item.rev} · updated {formatAgo(item.updatedAt, now)} by {item.updatedBy.name} · created{" "}
					{formatAgo(item.createdAt, now)} by {item.createdBy.name}
				</div>
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Drag helpers (DOM geometry, no DnD dependency)
// ---------------------------------------------------------------------------

interface DropTarget {
	column: string;
	index: number;
}

function resolveDropTarget(
	board: HTMLElement | null,
	x: number,
	y: number,
	draggedKey: string,
): DropTarget | null {
	if (!board) return null;
	const columns = Array.from(board.querySelectorAll<HTMLElement>("[data-kanban-column]"));
	if (columns.length === 0) return null;
	let best: { element: HTMLElement; distance: number } | null = null;
	for (const element of columns) {
		const rect = element.getBoundingClientRect();
		const distance = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
		if (best === null || distance < best.distance) best = { element, distance };
	}
	if (best === null) return null;
	const column = best.element.dataset.kanbanColumn ?? "";
	if (column.length === 0) return null;
	const cards = Array.from(best.element.querySelectorAll<HTMLElement>("[data-kanban-card]")).filter(
		(card) => card.dataset.kanbanCard !== draggedKey,
	);
	let index = cards.length;
	for (let position = 0; position < cards.length; position += 1) {
		const rect = cards[position].getBoundingClientRect();
		if (y < rect.top + rect.height / 2) {
			index = position;
			break;
		}
	}
	return { column, index };
}

// ---------------------------------------------------------------------------
// The board main view (`main` slot)
// ---------------------------------------------------------------------------

interface DragState {
	key: string;
	project: string;
	number: number;
	title: string;
	status: string;
	order: number;
	startX: number;
	startY: number;
	x: number;
	y: number;
	active: boolean;
	target: DropTarget | null;
}

type DetailTarget =
	| { kind: "item"; project: string; number: number }
	| { kind: "new" }
	| { kind: "project-new" }
	| { kind: "project"; project: string }
	| null;

function KanbanPanel({ plugin, host }: SlotProps) {
	// "" = All projects (the default view); otherwise the selected project id.
	const [selected, setSelected] = useState<string>("");
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [assigneeFilter, setAssigneeFilter] = useState("");
	const [labelFilter, setLabelFilter] = useState("");
	const [payload, setPayload] = useState<BoardPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState<DetailTarget>(null);
	const [itemData, setItemData] = useState<ItemPayload | null>(null);
	const [itemError, setItemError] = useState<string | null>(null);
	const [form, setForm] = useState<ItemFormValues | null>(null);
	const [base, setBase] = useState<ItemFormValues | null>(null);
	const [drag, setDrag] = useState<DragState | null>(null);
	const [now, setNow] = useState(() => Date.now());

	const boardRef = useRef<HTMLDivElement | null>(null);
	const genRef = useRef(0);
	const lastPushRef = useRef(0);
	const dragRef = useRef<DragState | null>(null);
	const lastDragEndRef = useRef(0);
	const payloadRef = useRef<BoardPayload | null>(null);
	const detailRef = useRef<DetailTarget>(null);
	const hostRef = useRef(host);
	hostRef.current = host;
	payloadRef.current = payload;
	detailRef.current = detail;

	// --- debounced search + a 30s clock for relative times ------------------

	useEffect(() => {
		const timer = setTimeout(() => setQ(search.trim().slice(0, POLL_QUERY_MAX_CHARS)), SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [search]);

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 30_000);
		return () => clearInterval(timer);
	}, []);

	// --- RPC plumbing ------------------------------------------------------

	const call = useCallback(
		async (method: string, params: unknown): Promise<RpcReply> => {
			try {
				const raw: unknown = await plugin.rpc.call<unknown>(method, params);
				if (!isRecord(raw)) return { ok: false, code: "bad-response", error: "empty response" };
				if (raw.ok !== true) {
					return {
						ok: false,
						code: typeof raw.code === "string" ? raw.code : "rpc-failed",
						error: typeof raw.error === "string" ? raw.error : `${method} failed`,
						...(typeof raw.items === "number" ? { items: raw.items } : {}),
					};
				}
				return raw as RpcReply;
			} catch (thrown) {
				return { ok: false, code: "rpc-error", error: errorText(thrown) };
			}
		},
		[plugin],
	);

	const boardParams = useMemo(() => {
		const params: Record<string, unknown> = {
			scope: selected.length > 0 ? "project" : "all",
		};
		if (selected.length > 0) params.project = selected;
		const filter: Record<string, unknown> = {};
		if (q.length > 0) filter.q = q;
		if (assigneeFilter.length > 0) filter.assignee = assigneeFilter;
		if (labelFilter.length > 0) filter.label = labelFilter;
		if (Object.keys(filter).length > 0) params.filter = filter;
		return params;
	}, [selected, q, assigneeFilter, labelFilter]);

	const fetchBoard = useCallback(
		async (generation: number): Promise<void> => {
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
		},
		[call, boardParams],
	);

	// --- stream subscription (re-opened whenever the view changes) ---------

	useEffect(() => {
		const generation = ++genRef.current;
		const query: Record<string, string> = { scope: selected.length > 0 ? "project" : "all" };
		if (selected.length > 0) query.project = selected;
		if (q.length > 0) query.q = q;
		if (assigneeFilter.length > 0) query.assignee = assigneeFilter;
		if (labelFilter.length > 0) query.label = labelFilter;

		const connection = plugin.events.open("board", query);
		const off = connection.on("board", (data: unknown) => {
			if (generation !== genRef.current) return;
			const next = asBoardPayload(data);
			if (next === null) return;
			setPayload(next);
			setError(null);
			lastPushRef.current = Date.now();
		});
		void fetchBoard(generation);
		return () => {
			off();
			connection.close();
		};
	}, [selected, q, assigneeFilter, labelFilter, plugin, fetchBoard]);

	// --- polling fallback: only when the stream has gone quiet ------------

	useEffect(() => {
		const timer = setInterval(() => {
			if (Date.now() - lastPushRef.current > STALE_AFTER_MS) void fetchBoard(genRef.current);
		}, STALE_CHECK_MS);
		return () => clearInterval(timer);
	}, [fetchBoard]);

	// --- item detail ------------------------------------------------------

	const detailKey = detail?.kind === "item" ? itemKeyOf(detail.project, detail.number) : null;

	const loadItem = useCallback(
		async (target: { project: string; number: number }, keepDraft: boolean): Promise<void> => {
			const reply = await call("item", { project: target.project, number: target.number });
			if (reply.ok !== true) {
				setItemError(reply.error);
				return;
			}
			const data = reply as unknown as ItemPayload & { ok: true };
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
		},
		[call],
	);

	// (re)load whenever the drawer opens on a different item: fresh draft
	useEffect(() => {
		if (detail === null || detail.kind !== "item") {
			setItemData(null);
			setItemError(null);
			setForm(null);
			setBase(null);
			return;
		}
		const target = { project: detail.project, number: detail.number };
		setItemData(null);
		setItemError(null);
		setForm(null);
		setBase(null);
		void loadItem(target, false);
		// `detail` is tracked through detailKey: opening the same item again is a no-op
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [detailKey, loadItem]);

	// an external change (a pushed board frame) re-reads the item; the draft is kept
	const frameSeq = payload?.seq ?? 0;
	useEffect(() => {
		if (detail === null || detail.kind !== "item") return;
		// the first load is already in flight while itemData is still empty
		if (itemData === null) return;
		void loadItem({ project: detail.project, number: detail.number }, true);
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [detailKey, frameSeq, loadItem]);

	// --- mutations --------------------------------------------------------

	const reportFailure = useCallback(
		(method: string, reply: RpcFailure, options: { conflictReload?: boolean } = {}): void => {
			const text = `${method}: ${reply.error}`;
			setNotice(text);
			hostRef.current.toast(text, "error");
			if (reply.code === "conflict" && options.conflictReload === true && detailRef.current?.kind === "item") {
				const target = detailRef.current;
				void loadItem({ project: target.project, number: target.number }, false);
				void fetchBoard(genRef.current);
			}
		},
		[fetchBoard, loadItem],
	);

	const run = useCallback(
		async (
			method: string,
			params: Record<string, unknown>,
			options: { conflictReload?: boolean } = {},
		): Promise<RpcReply | null> => {
			setBusy(true);
			const reply = await call(method, params);
			setBusy(false);
			if (reply.ok !== true) {
				reportFailure(method, reply, options);
				return null;
			}
			setNotice(null);
			void fetchBoard(genRef.current);
			const target = detailRef.current;
			if (target !== null && target.kind === "item") {
				void loadItem({ project: target.project, number: target.number }, true);
			}
			return reply;
		},
		[call, fetchBoard, loadItem, reportFailure],
	);

	const performMove = useCallback(
		async (item: KanbanItemView, plan: { status: string; order?: number }): Promise<void> => {
			const params: Record<string, unknown> = {
				project: item.project,
				number: item.number,
				status: plan.status,
				expectedRev: item.rev,
			};
			if (plan.order !== undefined) params.order = plan.order;
			await run("move", params, { conflictReload: true });
		},
		[run],
	);

	// --- drag -------------------------------------------------------------

	const dragEffectActive = drag !== null;
	useEffect(() => {
		if (!dragEffectActive) return;
		const onMove = (event: PointerEvent): void => {
			const current = dragRef.current;
			if (current === null) return;
			const dx = event.clientX - current.startX;
			const dy = event.clientY - current.startY;
			const active = current.active || dx * dx + dy * dy > DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX;
			if (!active) return;
			const board = boardRef.current;
			if (board !== null) {
				const rect = board.getBoundingClientRect();
				if (event.clientX < rect.left + AUTOSCROLL_EDGE_PX) board.scrollLeft -= AUTOSCROLL_STEP_PX;
				else if (event.clientX > rect.right - AUTOSCROLL_EDGE_PX) board.scrollLeft += AUTOSCROLL_STEP_PX;
			}
			const target = resolveDropTarget(board, event.clientX, event.clientY, current.key);
			const next: DragState = {
				...current,
				active: true,
				x: event.clientX,
				y: event.clientY,
				target,
			};
			dragRef.current = next;
			setDrag(next);
		};
		const onUp = (): void => {
			const current = dragRef.current;
			dragRef.current = null;
			// only a real drag swallows the click that follows it
			if (current !== null && current.active) lastDragEndRef.current = Date.now();
			setDrag(null);
			if (current === null || !current.active || current.target === null) return;
			const view = payloadRef.current;
			if (view === null) return;
			const dropTarget = current.target;
			if (dropTarget === null) return;
			const item = findItemInBoard(view.board, current.project, current.number);
			if (item === null) return;
			const column = view.board.columns.find((entry) => entry.id === dropTarget.column);
			const columnItems = (column?.items ?? []).map((entry) => ({
				project: entry.project,
				number: entry.number,
				status: entry.status,
				order: entry.order,
			}));
			const project = view.projects.find((entry) => entry.id === item.project);
			const plan = planMove({
				scope: view.scope,
				item: { project: item.project, number: item.number, status: item.status, order: item.order },
				targetColumn: dropTarget.column,
				index: dropTarget.index,
				columnItems,
				projectColumns: projectColumns(project),
			});
			if (!plan.ok) {
				setNotice(plan.error);
				hostRef.current.toast(plan.error, "error");
				return;
			}
			if (plan.noop) return;
			void performMove(item, plan);
		};
		const onCancel = (): void => {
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

	const beginDrag = useCallback((event: ReactPointerEvent<HTMLDivElement>, item: KanbanItemView): void => {
		if (event.button !== 0) return;
		if (dragRef.current !== null) return;
		const next: DragState = {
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
			target: null,
		};
		dragRef.current = next;
		setDrag(next);
	}, []);

	// --- keyboard: h / l move the focused card between columns ------------

	const moveByColumn = useCallback(
		(item: KanbanItemView, delta: number): void => {
			const view = payloadRef.current;
			if (view === null) return;
			const columns = view.board.columns.filter((column) => column.id !== "unknown");
			const statusColumn = columns.findIndex((column) => column.id === item.status);
			const currentIndex =
				statusColumn >= 0
					? statusColumn
					: columns.findIndex((column) => {
							const project = view.projects.find((entry) => entry.id === item.project);
							return columnDropStatus(projectColumns(project), column.id) === item.status;
						});
			const nextIndex = Math.max(0, Math.min(columns.length - 1, (currentIndex < 0 ? 0 : currentIndex) + delta));
			const target = columns[nextIndex];
			if (target === undefined || nextIndex === currentIndex) return;
			const project = view.projects.find((entry) => entry.id === item.project);
			const status = columnDropStatus(projectColumns(project), target.id);
			if (status === null) {
				setNotice(`no column "${target.id}" on this board`);
				return;
			}
			if (status === item.status) return;
			const key = itemKeyOf(item.project, item.number);
			const card = boardRef.current?.querySelector<HTMLElement>(`[data-kanban-card="${key}"]`);
			const hadFocus = card !== null && card !== undefined && document.activeElement === card;
			void performMove(item, { status }).then(() => {
				if (!hadFocus) return;
				// the card re-renders inside the target column: keep keyboard focus on it
				const refocus = (): void => {
					const active = document.activeElement;
					const free =
						active === null ||
						active === document.body ||
						(active instanceof HTMLElement && active.dataset.kanbanCard !== undefined);
					if (!free) return;
					boardRef.current?.querySelector<HTMLElement>(`[data-kanban-card="${key}"]`)?.focus();
				};
				refocus();
				setTimeout(refocus, 200);
			});
		},
		[performMove],
	);

	const openItem = useCallback((project: string, number: number): void => {
		setDetail({ kind: "item", project, number });
	}, []);

	/** A click right after a drag is the tail of that drag, not an open request. */
	const openFromBoard = useCallback((project: string, number: number): void => {
		if (Date.now() - lastDragEndRef.current < 400) return;
		setDetail({ kind: "item", project, number });
	}, []);

	// --- drawer actions ---------------------------------------------------

	const drawerActions = useMemo<DrawerActions>(() => {
		const item = itemData?.view.item;
		if (item === undefined) {
			return {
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
				reload: () => {},
			};
		}
		const target = { project: item.project, number: item.number };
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
				void run("update", { ...target, patch, expectedRev: item.rev }, { conflictReload: true });
			},
			move: (status) => {
				if (status === item.status) return;
				void performMove(item, { status });
			},
			setAssignees: (next) => {
				void run("update", { ...target, patch: { assignees: next }, expectedRev: item.rev }, { conflictReload: true });
			},
			setLabels: (next) => {
				void run("update", { ...target, patch: { labels: next }, expectedRev: item.rev }, { conflictReload: true });
			},
			setParent: (parent) => {
				void run("parent", { ...target, parent, expectedRev: item.rev }, { conflictReload: true });
			},
			addChild: (number) => {
				void run("parent", { project: item.project, number, parent: item.number });
			},
			removeChild: (number) => {
				void run("parent", { project: item.project, number, parent: null });
			},
			addComment: (body) => {
				void run("comment", { ...target, body, expectedRev: item.rev }, { conflictReload: true });
			},
			link: (type, number) => {
				void run("link", { ...target, type, item: number, expectedRev: item.rev }, { conflictReload: true });
			},
			unlink: (type, number) => {
				void run("unlink", { ...target, type, item: number, expectedRev: item.rev }, { conflictReload: true });
			},
			setArchived: (archived) => {
				void run("archive", { ...target, archived, expectedRev: item.rev }).then((reply) => {
					if (reply !== null && archived) setDetail(null);
				});
			},
			claim: () => {
				void run("claim", { ...target, expectedRev: item.rev }, { conflictReload: true });
			},
			release: () => {
				void run("release", { ...target, expectedRev: item.rev }, { conflictReload: true });
			},
			reload: () => {
				void loadItem(target, false);
				void fetchBoard(genRef.current);
			},
		};
	}, [base, fetchBoard, form, itemData, loadItem, openItem, performMove, run]);

	// --- escape closes the drawer ----------------------------------------
	//
	// The drawer is `role="dialog" aria-modal="true"`, so the host's Escape
	// (`escapeIsFree` yields to `[aria-modal="true"]`) does NOT leave the kanban
	// main view while a drawer is open — this handler owns that key press and
	// closes only the drawer. Escape inside a text field is left alone (the
	// drawer keeps the edit; Cancel/Close still work), the same rule the host
	// applies to its inputs.
	useEffect(() => {
		if (detail === null) return;
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			const active = document.activeElement;
			const tag = active instanceof HTMLElement ? active.tagName : "";
			if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
			setDetail(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [detail]);

	// --- render -----------------------------------------------------------

	const meId = payload?.actor.id ?? "";
	const projects = payload?.projects ?? [];

	const renderBoard = (view: BoardPayload): ReactNode => {
		const dragState = drag !== null && drag.active ? drag : null;
		if (view.board.columns.length === 0) {
			const unknownProject =
				view.project !== null && !view.projects.some((project) => project.id === view.project);
			return (
				<div className="pi-kanban-empty">
					<h3>
						{view.projects.length === 0
							? "Create your first project"
							: unknownProject
								? `Unknown project \u201c${view.project}\u201d`
								: "No items yet"}
					</h3>
					{view.projects.length === 0 ? (
						<>
							<div>
								A project is a logical project you name yourself (it may span several repos).
								Press <b>New project</b> to create one.
							</div>
							<div className="pi-kanban-muted">
								Agents can create one too: <code>/pi-panel:kanban project new &lt;name&gt;</code> or the
								<code>project_new</code> tool action.
							</div>
							<div className="pi-kanban-row">
								<button
									type="button"
									className="pi-kanban-btn primary"
									onClick={() => setDetail({ kind: "project-new" })}
								>
									New project
								</button>
							</div>
						</>
					) : unknownProject ? (
						<>
							<div>
								No kanban project <code>{view.project}</code> is registered any more.
							</div>
							<div className="pi-kanban-row">
								<button type="button" className="pi-kanban-btn" onClick={() => setSelected("")}>
									Show all projects
								</button>
							</div>
						</>
					) : (
						<>
							<div>
								Press <b>New</b> to add the first item
								{view.project !== null ? (
									<>
										{' '}to <code>{view.project}</code>
									</>
								) : null}
								.
							</div>
							<div className="pi-kanban-muted">
								Agents can add one too: <code>/pi-panel:kanban new --project &lt;id&gt; "title"</code>.
							</div>
						</>
					)}
				</div>
			);
		}
		return (
			<div className="pi-kanban-board" ref={boardRef}>
				{view.board.columns.map((column: BoardColumnView) => {
					const isTarget =
						dragState !== null && dragState.target !== null && dragState.target.column === column.id;
					const visible =
						dragState !== null
							? column.items.filter((item) => itemKeyOf(item.project, item.number) !== dragState.key)
							: column.items;
					const dropIndex =
						isTarget && dragState !== null && dragState.target !== null
							? Math.max(0, Math.min(visible.length, dragState.target.index))
							: -1;
					return (
						<div
							key={column.id}
							className={`pi-kanban-col${isTarget ? " drop" : ""}${column.done ? " done" : ""}`}
							data-kanban-column={column.id}
						>
							<div className="pi-kanban-col-head">
								<span className="pi-kanban-col-name" title={column.name}>
									{column.name}
								</span>
								<span className="pi-kanban-col-count">{column.items.length}</span>
							</div>
							<div className="pi-kanban-col-items">
								{visible.map((item, index) => (
									<Fragment key={item.id}>
										{dropIndex === index && <div className="pi-kanban-drop" />}
										<Card
											item={item}
											done={column.done}
											selected={
												detail?.kind === "item" &&
												detail.project === item.project &&
												detail.number === item.number
											}
											dragging={dragState !== null && dragState.key === itemKeyOf(item.project, item.number)}
											showProject={view.scope === "all"}
											meId={meId}
											now={now}
											onOpen={(target) => openFromBoard(target.project, target.number)}
											onDragStart={beginDrag}
											onKeyDown={(event, target) => {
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
											}}
										/>
									</Fragment>
								))}
								{dropIndex === visible.length && <div className="pi-kanban-drop" />}
								{column.items.length === 0 && !isTarget && (
									<div className="pi-kanban-col-empty">—</div>
								)}
							</div>
						</div>
					);
				})}
			</div>
		);
	};

	return (
		<div className="pi-kanban">
			<style>{CSS}</style>
			<div className="pi-kanban-bar">
				<select
					className="pi-kanban-select"
					title="Board view"
					aria-label="Board view"
					value={selected}
					onChange={(event: ChangeEvent<HTMLSelectElement>) => setSelected(event.target.value)}
				>
					<option value="">All projects</option>
					{projects.map((project: KanbanProject) => (
						<option key={project.id} value={project.id}>
							{project.name}
						</option>
					))}
					{selected.length > 0 && !projects.some((project) => project.id === selected) && (
						<option value={selected}>{selected} (unknown)</option>
					)}
				</select>
				<button
					type="button"
					className="pi-kanban-btn"
					title="Create a new project"
					onClick={() => setDetail({ kind: "project-new" })}
				>
					New project
				</button>
				{payload?.project != null && (
					<button
						type="button"
						className="pi-kanban-btn"
						title="Project settings"
						onClick={() => setDetail({ kind: "project", project: payload.project as string })}
					>
						⚙
					</button>
				)}
				<span className="pi-kanban-grow" />
				<button
					type="button"
					className="pi-kanban-btn primary"
					title="Create a new item"
					onClick={() => setDetail({ kind: "new" })}
				>
					+ New
				</button>
				<button
					type="button"
					className="pi-kanban-btn"
					title="Refresh"
					onClick={() => void fetchBoard(genRef.current)}
				>
					⟳
				</button>
			</div>
			<div className="pi-kanban-bar">
				<input
					className="pi-kanban-input pi-kanban-search"
					type="search"
					placeholder="Search title or description…"
					value={search}
					onChange={(event: ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)}
				/>
				<select
					className="pi-kanban-select"
					title="Filter by assignee"
					value={assigneeFilter}
					onChange={(event: ChangeEvent<HTMLSelectElement>) => setAssigneeFilter(event.target.value)}
				>
					<option value="">Anyone</option>
					{(payload?.assignees ?? []).map((assignee) => (
						<option key={assignee} value={assignee}>
							{shortActor(assignee)}
						</option>
					))}
				</select>
				<select
					className="pi-kanban-select"
					title="Filter by label"
					value={labelFilter}
					onChange={(event: ChangeEvent<HTMLSelectElement>) => setLabelFilter(event.target.value)}
				>
					<option value="">Any label</option>
					{(payload?.labels ?? []).map((label) => (
						<option key={label} value={label}>
							{label}
						</option>
					))}
				</select>
			</div>

			{notice !== null && (
				<div className="pi-kanban-notice" role="status">
					<span className="pi-kanban-grow">{notice}</span>
					<button type="button" className="pi-kanban-btn" onClick={() => setNotice(null)}>
						×
					</button>
				</div>
			)}
			{error !== null && (
				<div className="pi-kanban-notice" role="alert">
					<span className="pi-kanban-grow">{error}</span>
					<button
						type="button"
						className="pi-kanban-btn"
						onClick={() => void fetchBoard(genRef.current)}
					>
						Retry
					</button>
				</div>
			)}
			{payload !== null && payload.board.broken.length > 0 && (
				<div className="pi-kanban-notice info" role="status">
					{payload.board.broken.length} item file(s) could not be parsed and were skipped
				</div>
			)}

			{payload === null ? (
				<div className="pi-kanban-empty">
					{error !== null ? "Board unavailable." : "Loading board…"}
				</div>
			) : (
				renderBoard(payload)
			)}

			{detail !== null && detail.kind === "new" && payload !== null && (
				<NewItemForm
					payload={payload}
					busy={busy}
					defaultProject={
						(payload.project ?? "").length > 0
							? (payload.project as string)
							: payload.projects.length === 1
								? payload.projects[0].id
								: ""
					}
					onCancel={() => setDetail(null)}
					onCreate={(input) => {
						void run("create", {
							project: input.project,
							title: input.title,
							description: input.description,
							status: input.status,
						}).then((reply) => {
							if (reply === null) return;
							const created = (reply as { item?: { number?: number } }).item;
							setDetail(null);
							if (typeof created?.number === "number") {
								void fetchBoard(genRef.current);
							}
						});
					}}
				/>
			)}

			{detail !== null && detail.kind === "project-new" && (
				<ProjectDialog
					mode="new"
					project={null}
					busy={busy}
					onClose={() => setDetail(null)}
					onSave={(values) => {
						const params: Record<string, unknown> = { name: values.name.trim() };
						if (values.id.trim().length > 0) params.id = values.id.trim();
						if (values.description.trim().length > 0) params.description = values.description.trim();
						if (values.repos.trim().length > 0) params.repos = values.repos.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
						if (values.paths.trim().length > 0) params.paths = values.paths.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
						if (values.columns.trim().length > 0) params.columns = columnsFromText(values.columns);
						void run("project_create", params).then((reply) => {
							if (reply === null) return;
							const created = (reply as { project?: { id?: string } }).project;
							setDetail(null);
							if (typeof created?.id === "string") setSelected(created.id);
							void fetchBoard(genRef.current);
						});
					}}
				/>
			)}

			{detail !== null && detail.kind === "project" && (
				<ProjectDialog
					key={detail.project}
					mode="edit"
					project={projects.find((entry) => entry.id === detail.project) ?? null}
					busy={busy}
					onClose={() => setDetail(null)}
					onSave={(values, baseValues) => {
						// the project's current repo list lets an untouched repo line keep the
						// path/branch the textarea does not show
						const currentRepos = projects.find((entry) => entry.id === detail.project)?.repos ?? [];
						const patch = projectPatchFromForm(baseValues, values, currentRepos);
						if (Object.keys(patch).length === 0) {
							setDetail(null);
							return;
						}
						void run("project_update", { project: detail.project, patch }).then((reply) => {
							if (reply !== null) setDetail(null);
						});
					}}
					onDelete={(force) =>
						call("project_delete", { project: detail.project, force }).then((reply) => {
							if (reply.ok === true) {
								setDetail(null);
								setSelected("");
								void fetchBoard(genRef.current);
								return null;
							}
							return reply;
						})
					}
				/>
			)}

			{detail !== null && detail.kind === "item" && (
				itemData !== null && form !== null && base !== null ? (
					<ItemDrawer
						key={`${detailKey}:${itemData.view.item.number}`}
						data={itemData}
						form={form}
						base={base}
						labelPool={payload?.labels ?? []}
						meId={meId}
						busy={busy}
						now={now}
						actions={drawerActions}
					/>
				) : (
					<div className="pi-kanban-drawer" role="dialog" aria-modal="true" tabIndex={-1}>
						<div className="pi-kanban-drawer-head">
							<span className="pi-kanban-drawer-title">
								#{detail.number} {itemError ?? "loading…"}
							</span>
							<button type="button" className="pi-kanban-btn" onClick={() => setDetail(null)}>
								Close
							</button>
						</div>
						<div className="pi-kanban-drawer-body">
							{itemError !== null ? (
								<>
									<div className="pi-kanban-hint">{itemError}</div>
									<div className="pi-kanban-row">
										<button
											type="button"
											className="pi-kanban-btn"
											onClick={() =>
												void loadItem(
													{ project: detail.project, number: detail.number },
													false,
												)
											}
										>
											Retry
										</button>
									</div>
								</>
							) : (
								<div className="pi-kanban-muted">Loading item…</div>
							)}
						</div>
					</div>
				)
			)}

			{drag !== null && drag.active && (
				<div className="pi-kanban-ghost" style={{ left: drag.x, top: drag.y } as CSSProperties}>
					<span className="pi-kanban-num">#{drag.number}</span> {drag.title}
				</div>
			)}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

export async function activate(ctx: PluginWebContext): Promise<() => void> {
	const disposeAction = ctx.slots.register(
		"sidebar.actions",
		{ id: `${KANBAN_PANEL_ID}.action`, order: 50, title: "Kanban" },
		KanbanActionButton,
	);
	// The board is a MAIN VIEW: activating it replaces the session window.
	const disposeView = ctx.slots.register(
		"main",
		{ id: KANBAN_PANEL_ID, order: 50, title: "Kanban" },
		KanbanPanel,
	);
	return () => {
		if (typeof disposeView === "function") disposeView();
		if (typeof disposeAction === "function") disposeAction();
	};
}
