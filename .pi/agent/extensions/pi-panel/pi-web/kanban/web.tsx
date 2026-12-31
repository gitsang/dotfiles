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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
	CSSProperties,
	ChangeEvent,
	ComponentType,
	KeyboardEvent as ReactKeyboardEvent,
	PointerEvent as ReactPointerEvent,
	ReactNode,
} from "react";
import {
	DEFAULT_STATE,
	DEFAULT_STATE_LABELS,
	KANBAN_PANEL_ID,
	PROJECTS_COLUMNS_HINT,
	PROJECTS_TEXT_HINT,
	activeFilterCount,
	avatarInitial,
	boardItemCount,
	childProgress,
	closedCountOf,
	columnIndexFromScroll,
	columnPositionLabel,
	columnScrollLeft,
	columnsFromText,
	dropLineIndex,
	drawerRailOpen,
	dueLabel,
	dueState,
	emptyStateOf,
	eventSummary,
	findItemInBoard,
	formatAgo,
	formDirty,
	formFromItem,
	isScopedLabel,
	isStateLabel,
	isoDateTime,
	itemInList,
	itemKeyOf,
	labelName,
	labelScope,
	labelTone,
	listDropPlan,
	listOptionsOf,
	listTone,
	moveTargets,
	normalizeQuery,
	normalizeStateName,
	parseMarkdown,
	patchFromForm,
	planListMove,
	projectBoardLists,
	projectFormDirty,
	projectFormFromProject,
	projectIdPreview,
	projectPatchFromForm,
	safeUrl,
	shortActor,
	stateLabel,
	statusOfItem,
	toggleScopedValue,
	toggleValue,
	validateForm,
	validateProjectForm,
	type BoardColumnView,
	type BoardFilters,
	type BoardListOptions,
	type BoardPayload,
	type EmptyKind,
	type ItemFormValues,
	type ItemPayload,
	type KanbanItemView,
	type KanbanProject,
	type MdBlock,
	type MdInline,
	type MoveTarget,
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
/** how long a finger has to rest on a card before the move sheet opens */
const LONG_PRESS_MS = 450;
/** …and how far it may wander first (a swipe must scroll the board, not open a sheet) */
const LONG_PRESS_SLOP_PX = 8;
/** the media query that switches the board to its mobile layout */
const MOBILE_QUERY = "(max-width: 820px)";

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

/** `doing` → `Doing` (the label a state chip / a select option reads). */
function stateTitle(name: string): string {
	const trimmed = name.trim();
	return trimmed.length === 0 ? "" : trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

/** Comma / newline separated labels from a text field (trimmed, de-duplicated). */
function labelsFromText(text: string): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const raw of text.split(/[,\n]/)) {
		const label = raw.trim();
		if (label.length === 0 || seen.has(label)) continue;
		seen.add(label);
		out.push(label);
	}
	return out;
}

/**
 * The body of one label chip. A SCOPED label (`state::doing`, `priority::high`)
 * reads GitLab style: a dim scope segment, the `::` separator and the name in
 * the label's tone; a plain label keeps its dot + text.
 */
function LabelChipBody({ label }: { label: string }) {
	if (!isScopedLabel(label)) {
		return (
			<>
				<i className="dot" aria-hidden="true" />
				{label}
			</>
			);
	}
	return (
		<>
			<span className="pi-kanban-scoped-scope">{labelScope(label)}</span>
			<span className="pi-kanban-scoped-sep" aria-hidden="true">
				::
			</span>
			<span className="pi-kanban-scoped-name">{labelName(label)}</span>
		</>
	);
}

/** The chip class of a label: scoped labels get the dual-segment layout. */
function labelChipClass(base: string, label: string): string {
	return `${base}${isScopedLabel(label) ? " pi-kanban-scoped" : ""}`;
}

/** Label popover / filter order: state labels first (board order), then the rest. */
function sortLabels(labels: readonly string[]): string[] {
	const stateOrder = DEFAULT_STATE_LABELS.map((label) => label.toLowerCase());
	const rank = (label: string): number => {
		if (!isStateLabel(label)) return 2;
		const at = stateOrder.indexOf(label.toLowerCase());
		return at < 0 ? 1 : 0;
	};
	return [...labels].sort((a, b) => {
		const byRank = rank(a) - rank(b);
		if (byRank !== 0) return byRank;
		if (rank(a) === 0) return stateOrder.indexOf(a.toLowerCase()) - stateOrder.indexOf(b.toLowerCase());
		return a.localeCompare(b);
	});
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

function CalendarIcon() {
	return (
		<Glyph>
			<rect x="3.5" y="5" width="17" height="15" rx="2.5" />
			<path d="M3.5 9.5h17M8 3.5v3M16 3.5v3" />
		</Glyph>
	);
}

function WarnIcon({ size = 12 }: { size?: number }) {
	return (
		<Glyph size={size}>
			<path d="M12 4 2.8 19.5h18.4zM12 9.5v4.5M12 16.6v.4" />
		</Glyph>
	);
}

function SearchIcon({ size = 12 }: { size?: number }) {
	return (
		<Glyph size={size}>
			<circle cx="10.5" cy="10.5" r="6.5" />
			<path d="M15.4 15.4 21 21" />
		</Glyph>
	);
}

function CloseIcon() {
	return (
		<Glyph size={13}>
			<path d="M5.5 5.5l13 13M18.5 5.5l-13 13" />
		</Glyph>
	);
}

function PlusIcon() {
	return (
		<Glyph size={13}>
			<path d="M12 5v14M5 12h14" />
		</Glyph>
	);
}

function ReloadIcon() {
	return (
		<Glyph>
			<path d="M20 12a8 8 0 1 1-2.6-5.9M20 4.5V10h-5.5" />
		</Glyph>
	);
}

function PencilIcon({ size = 11 }: { size?: number }) {
	return (
		<Glyph size={size}>
			<path d="M4 20h4l10-10-4-4L4 16zM14 6l4 4" />
		</Glyph>
	);
}

/** the funnel of the mobile filters button */
function FilterIcon({ size = 12 }: { size?: number }) {
	return (
		<Glyph size={size}>
			<path d="M3.5 5h17l-6.5 8v6l-4-2v-4z" />
		</Glyph>
	);
}

/** the card's `⋮` — opens the move sheet on a touch screen */
function MoreIcon({ size = 15 }: { size?: number }) {
	return (
		<Glyph size={size}>
			<circle cx="12" cy="5.5" r="1.2" />
			<circle cx="12" cy="12" r="1.2" />
			<circle cx="12" cy="18.5" r="1.2" />
		</Glyph>
	);
}

/** The List Options launcher: three sliders (GitLab's board config wrench). */
function OptionsIcon({ size = 13 }: { size?: number }) {
	return (
		<Glyph size={size}>
			<path d="M4 7h10M18 7h2M4 12h4M12 12h8M4 17h8M16 17h4" />
			<circle cx="16" cy="7" r="1.7" />
			<circle cx="10" cy="12" r="1.7" />
			<circle cx="14" cy="17" r="1.7" />
		</Glyph>
	);
}

// ---------------------------------------------------------------------------
// CSS (scoped to .pi-kanban-*, host CSS variables with fallbacks)
// ---------------------------------------------------------------------------

const CSS = `
/* launcher button in the host sidebar (sidebar.actions) */
.pi-kanban-action {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--border);
  background: transparent;
  color: var(--text-dim);
  font-size: 11px;
  line-height: 1.7;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.pi-kanban-action:hover { color: var(--text); background: var(--bg-hover); }
.pi-kanban-action.open {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.pi-kanban-action:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-action svg { display: block; }

/* ------------------------------------------------------------------ */
/* Board shell + plugin-local tokens                                   */
/* ------------------------------------------------------------------ */
/* Everything colour-bearing comes from the host theme (var(--bg), var(--text), …)
   so the board follows <html data-theme> with no JS. Only what the host palette
   can not express lives here: the layer flip in the light theme (canvas → column
   → card), the card shadows and the drawer scrim. */
.pi-kanban {
  --kb-col-w: 288px;
  --kb-radius-card: 8px;
  --kb-radius-col: 12px;
  --kb-drawer-w: 560px;
  --kb-col-bg: var(--bg-elev);
  --kb-card-bg: var(--bg-elev-2);
  /* the neutral dot is a 6px non-text indicator: it has to clear 3:1 on the
     column surface, so it tracks --text-faint (5.22:1 light, 4.83:1 dark)
     rather than a lighter grey */
  --kb-dot-dim: var(--text-faint);
  --kb-card-shadow: 0 1px 2px rgba(0, 0, 0, 0.28);
  --kb-card-shadow-hover: 0 2px 8px rgba(0, 0, 0, 0.35);
  --kb-scrim: rgba(4, 7, 10, 0.35);
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  font-family: var(--sans);
  font-size: 12px;
  line-height: 1.45;
}
:root[data-theme="light"] .pi-kanban {
  --kb-col-bg: var(--bg-elev-2);
  --kb-card-bg: var(--bg-elev);
  --kb-card-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  --kb-card-shadow-hover: 0 2px 8px rgba(15, 23, 42, 0.12);
  --kb-scrim: rgba(15, 23, 42, 0.28);
}

/* ------------------------------------------------------------------ */
/* Toolbar (row 1: identity + actions, row 2: search + filters)        */
/* ------------------------------------------------------------------ */
.pi-kanban-bar {
  flex: 0 0 auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 8px 12px;
  background: var(--bg);
  border-bottom: 1px solid var(--border);
}
.pi-kanban-grow { flex: 1 1 auto; min-width: 0; }
.pi-kanban-project,
.pi-kanban-select,
.pi-kanban-input,
.pi-kanban-btn {
  height: 30px;
  min-width: 0;
  max-width: 100%;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elev-2);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.pi-kanban-select,
.pi-kanban-input,
.pi-kanban-btn { padding: 0 10px; }
.pi-kanban-select { cursor: pointer; }
.pi-kanban-project { padding: 0 10px; font-size: 12.5px; font-weight: 600; cursor: pointer; }
.pi-kanban-project:hover,
.pi-kanban-select:hover { border-color: var(--border-strong); background: var(--bg-hover); }
.pi-kanban-project:focus-visible,
.pi-kanban-select:focus-visible,
.pi-kanban-input:focus-visible,
.pi-kanban-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-input::placeholder { color: var(--text-faint); }
.pi-kanban-input:focus,
.pi-kanban-textarea:focus { border-color: var(--accent-border); }
.pi-kanban-input[type="date"] { font-variant-numeric: tabular-nums; }
.pi-kanban-textarea {
  width: 100%;
  min-height: 84px;
  height: auto;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elev-2);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.55;
  resize: vertical;
  outline: none;
}
.pi-kanban-textarea.pi-kanban-mono {
  font-family: var(--mono);
  font-size: 11.5px;
  min-height: 92px;
}
.pi-kanban-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  color: var(--text-dim);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.pi-kanban-btn:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  color: var(--text);
}
.pi-kanban-btn:disabled { opacity: 0.55; cursor: default; }
.pi-kanban-btn.icon { width: 30px; padding: 0; font-size: 13px; }
.pi-kanban-btn.primary {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-contrast);
  font-weight: 600;
}
.pi-kanban-btn.primary:hover:not(:disabled) {
  background: var(--accent-strong);
  border-color: var(--accent-strong);
  color: var(--accent-contrast);
}
.pi-kanban-btn.danger { color: var(--red-text); border-color: var(--red-border); }
.pi-kanban-btn.danger:hover:not(:disabled) {
  background: var(--red-soft);
  border-color: var(--red-border-strong);
  color: var(--red-text-strong);
}
.pi-kanban-search { width: 220px; flex: 0 1 220px; }
.pi-kanban-filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 8px;
  border-radius: 999px;
  border: 1px solid var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.pi-kanban-filter-chip:hover { border-color: var(--accent); }
.pi-kanban-filter-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-filter-chip .x { color: var(--text-dim); font-size: 10px; }
/* the List Options menu (GitLab's board config): an options button + a role="menu"
   panel of menuitemcheckbox rows (Show Open list / Show Closed list) */
.pi-kanban-listmenu { position: relative; display: inline-flex; }
.pi-kanban-listmenu-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg-elev-2);
  color: var(--text-dim);
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.pi-kanban-listmenu-btn:hover { background: var(--bg-hover); border-color: var(--border-strong); color: var(--text); }
.pi-kanban-listmenu-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-listmenu-btn[aria-expanded="true"] {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  color: var(--accent);
}
.pi-kanban-menu {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 36;
  min-width: 196px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 5px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-popover);
  box-shadow: var(--shadow-pop);
}
.pi-kanban-menu-title {
  padding: 4px 8px 2px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
}
.pi-kanban-menuitem {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 30px;
  padding: 0 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.pi-kanban-menuitem:hover:not([aria-disabled="true"]) { background: var(--bg-hover); color: var(--text); }
.pi-kanban-menuitem:focus-visible { outline: 2px solid var(--accent); outline-offset: -1px; }
.pi-kanban-menuitem[aria-checked="true"] { color: var(--text); }
.pi-kanban-menuitem[aria-disabled="true"] { opacity: 0.55; cursor: default; }
.pi-kanban-menu-check { flex: 0 0 auto; width: 12px; color: var(--accent); font-size: 10px; }
.pi-kanban-menu-hint { padding: 2px 8px 4px; font-size: 10.5px; line-height: 1.5; color: var(--text-faint); }
.pi-kanban-resultcount {
  font-size: 11px;
  color: var(--text-faint);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.pi-kanban-live {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-faint);
  white-space: nowrap;
}
.pi-kanban-live .dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.pi-kanban-live.stale .dot { background: var(--amber); box-shadow: 0 0 0 3px var(--amber-soft); }
.pi-kanban-live.err .dot { background: var(--red); box-shadow: 0 0 0 3px var(--red-soft); }

/* ------------------------------------------------------------------ */
/* Notices                                                             */
/* ------------------------------------------------------------------ */
.pi-kanban-notice {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 8px 12px 0;
  padding: 7px 9px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--red-border);
  background: var(--red-soft);
  color: var(--text);
  font-size: 11.5px;
  overflow-wrap: anywhere;
}
.pi-kanban-notice.info { border-color: var(--amber-border); background: var(--amber-soft); }
.pi-kanban-notice-icon { display: inline-flex; flex: 0 0 auto; color: var(--red-text); }
.pi-kanban-notice.info .pi-kanban-notice-icon { color: var(--amber); }

/* ------------------------------------------------------------------ */
/* Empty states                                                        */
/* ------------------------------------------------------------------ */
.pi-kanban-empty {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 32px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  text-align: center;
  color: var(--text-dim);
}
.pi-kanban-empty-icon { display: inline-flex; color: var(--text-faint); opacity: 0.75; }
.pi-kanban-empty h3 { margin: 0; font-size: 14px; font-weight: 600; color: var(--text); }
.pi-kanban-empty p { margin: 0; max-width: 46ch; }
.pi-kanban-empty .pi-kanban-row { justify-content: center; }
.pi-kanban-empty code {
  font-family: var(--mono);
  font-size: 11px;
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--bg-active);
  color: var(--text);
}

/* ------------------------------------------------------------------ */
/* Board + columns                                                     */
/* ------------------------------------------------------------------ */
.pi-kanban-board {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: stretch;
  gap: 10px;
  padding: 12px;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb) transparent;
}
.pi-kanban-col {
  flex: 0 0 var(--kb-col-w);
  max-width: var(--kb-col-w);
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--kb-radius-col);
  background: var(--kb-col-bg);
  transition: border-color 0.12s ease, box-shadow 0.12s ease;
}
.pi-kanban-col.drop { border-color: var(--accent-border); box-shadow: 0 0 0 2px var(--accent-soft); }
.pi-kanban-col-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 9px 10px 7px;
  min-width: 0;
}
.pi-kanban-col-dot {
  flex: 0 0 auto;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: var(--kb-dot-dim);
}
.pi-kanban-label[data-tone="accent"] > .dot,
.pi-kanban-chip-btn[data-tone="accent"] > .dot,
.pi-kanban-pop-opt[data-tone="accent"] > .dot,
.pi-kanban-col-dot[data-tone="accent"] { background: var(--accent); }
.pi-kanban-label[data-tone="amber"] > .dot,
.pi-kanban-chip-btn[data-tone="amber"] > .dot,
.pi-kanban-pop-opt[data-tone="amber"] > .dot,
.pi-kanban-col-dot[data-tone="amber"] { background: var(--amber); }
.pi-kanban-label[data-tone="blue"] > .dot,
.pi-kanban-chip-btn[data-tone="blue"] > .dot,
.pi-kanban-pop-opt[data-tone="blue"] > .dot,
.pi-kanban-col-dot[data-tone="blue"] { background: var(--blue); }
.pi-kanban-label[data-tone="purple"] > .dot,
.pi-kanban-chip-btn[data-tone="purple"] > .dot,
.pi-kanban-pop-opt[data-tone="purple"] > .dot,
.pi-kanban-col-dot[data-tone="purple"] { background: var(--purple); }
.pi-kanban-label[data-tone="red"] > .dot,
.pi-kanban-chip-btn[data-tone="red"] > .dot,
.pi-kanban-pop-opt[data-tone="red"] > .dot,
.pi-kanban-col-dot[data-tone="red"] { background: var(--red); }
.pi-kanban-label[data-tone="dim"] > .dot,
.pi-kanban-chip-btn[data-tone="dim"] > .dot,
.pi-kanban-pop-opt[data-tone="dim"] > .dot,
.pi-kanban-col-dot[data-tone="dim"] { background: var(--kb-dot-dim); }
.pi-kanban-col-name {
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-col.done .pi-kanban-col-name { color: var(--text-dim); }
.pi-kanban-col-count {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 16px;
  min-width: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--bg-active);
  color: var(--text-dim);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.pi-kanban-col-actions {
  margin-left: auto;
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.pi-kanban-col:hover .pi-kanban-col-actions,
.pi-kanban-col:focus-within .pi-kanban-col-actions { opacity: 1; }
.pi-kanban-col-btn {
  width: 20px;
  height: 20px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-faint);
  font-family: inherit;
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease;
}
.pi-kanban-col-btn:hover { background: var(--bg-hover); color: var(--text); }
.pi-kanban-col-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
/* the +N closed chip: the closed items this label list hides while the Closed
   list is off; clicking it opens the Closed list */
.pi-kanban-closed-chip {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: var(--bg-active);
  color: var(--text-dim);
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.pi-kanban-closed-chip:hover { border-color: var(--border-strong); color: var(--text); }
.pi-kanban-closed-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-col-items {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 0 8px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb) transparent;
}
.pi-kanban-col-empty {
  margin: 2px 0;
  padding: 14px 8px;
  border: 1px dashed var(--border);
  border-radius: var(--kb-radius-card);
  color: var(--text-faint);
  font-size: 11px;
  text-align: center;
}

/* ------------------------------------------------------------------ */
/* Skeleton (first board load)                                         */
/* ------------------------------------------------------------------ */
.pi-kanban-skel {
  display: block;
  border-radius: 4px;
  background: var(--bg-active);
  animation: pi-kanban-pulse 1.4s ease-in-out infinite;
}
.pi-kanban-card-skel { min-height: 66px; pointer-events: none; box-shadow: none; }
@keyframes pi-kanban-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}

/* ------------------------------------------------------------------ */
/* Card                                                                */
/* ------------------------------------------------------------------ */
.pi-kanban-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 9px 10px;
  border: 1px solid var(--border);
  border-radius: var(--kb-radius-card);
  background: var(--kb-card-bg);
  box-shadow: var(--kb-card-shadow);
  cursor: pointer;
  user-select: none;
  /* vertical scrolling keeps working on touch; a drag moves the card */
  touch-action: pan-y;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease, transform 0.12s ease;
}
.pi-kanban-card:hover {
  background: var(--bg-hover);
  border-color: var(--border-strong);
  box-shadow: var(--kb-card-shadow-hover);
}
.pi-kanban-card.selected {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent-soft), var(--kb-card-shadow);
}
.pi-kanban-card.dragging { opacity: 0.4; transform: rotate(1.5deg); }
.pi-kanban-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
/* hover quick actions (Close/Reopen and Delete...) pinned to the card's
   top-right corner on a pointer device (the top row keeps its right side
   empty) and revealed on hover / focus-within. Below 820px they become the
   card's own last row, always visible and 34px tall so a finger can hit them
   — a card's centre therefore never lands on a button. They never steal the
   card click or start a drag (stopPropagation). */
.pi-kanban-card-actions {
  position: absolute;
  top: 5px;
  right: 6px;
  display: flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.pi-kanban-card:hover .pi-kanban-card-actions,
.pi-kanban-card:focus-within .pi-kanban-card-actions { opacity: 1; }
.pi-kanban-card-btn {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 5px;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.pi-kanban-card-btn:hover {
  background: var(--bg-active);
  border-color: var(--border-strong);
  color: var(--text);
}
.pi-kanban-card-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-card-btn.danger { color: var(--red-text); }
.pi-kanban-card-btn.danger:hover {
  background: var(--red-soft);
  border-color: var(--red-border);
  color: var(--red-text-strong);
}
.pi-kanban-card-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.pi-kanban-num {
  flex: 0 0 auto;
  font-family: var(--mono);
  font-size: 10.5px;
  /* --text-dim, not --text-faint: the card hover surface (--bg-hover) drops
     faint text under AA in the dark theme */
  color: var(--text-dim);
}
.pi-kanban-card-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.pi-kanban-card.done .pi-kanban-card-title { color: var(--text-dim); }
.pi-kanban-chiprow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
.pi-kanban-label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 18px;
  padding: 0 7px 0 5px;
  border: 0;
  border-radius: 999px;
  background: var(--bg-active);
  color: var(--text-dim);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 500;
  max-width: 130px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-label > .dot {
  flex: 0 0 auto;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--kb-dot-dim);
}
.pi-kanban-label.plain { padding: 0 7px; }
button.pi-kanban-label { cursor: pointer; }
button.pi-kanban-label:hover { color: var(--text); }
.pi-kanban-label.mine { background: var(--accent-soft); color: var(--accent); }
.pi-kanban-avatars { display: flex; align-items: center; margin-left: auto; }
.pi-kanban-avatar {
  width: 18px;
  height: 18px;
  border-radius: 999px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 9px;
  font-weight: 700;
  font-style: normal;
  color: var(--text-dim);
  background: var(--bg-active);
  border: 1px solid var(--kb-card-bg);
  margin-left: -5px;
}
.pi-kanban-avatar:first-child { margin-left: 0; }
.pi-kanban-avatar.mine { color: var(--accent); background: var(--accent-soft); }
.pi-kanban-metarow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 10.5px;
  color: var(--text-dim);
  font-variant-numeric: tabular-nums;
}
.pi-kanban-metarow .item { display: inline-flex; align-items: center; gap: 3px; }
.pi-kanban-metarow .item.overdue { color: var(--red-text); font-weight: 600; }
.pi-kanban-metarow .item.today,
.pi-kanban-metarow .item.soon { color: var(--amber); }
.pi-kanban-metarow .item.muted { color: var(--text-dim); opacity: 0.85; }

/* drag: insertion line + floating ghost */
.pi-kanban-drop {
  height: 2px;
  border-radius: 2px;
  background: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft);
}
.pi-kanban-ghost {
  position: fixed;
  z-index: 90;
  pointer-events: none;
  transform: translate(-50%, -50%) rotate(1deg);
  max-width: 220px;
  padding: 6px 9px;
  border: 1px solid var(--accent);
  border-radius: var(--kb-radius-card);
  background: var(--bg-popover);
  color: var(--text);
  font-size: 12px;
  box-shadow: var(--shadow-pop);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* ------------------------------------------------------------------ */
/* Drawer (item detail / new item / project dialog)                    */
/* ------------------------------------------------------------------ */
.pi-kanban-scrim { position: absolute; inset: 0; z-index: 15; background: var(--kb-scrim); }
.pi-kanban-drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  z-index: 20;
  width: min(var(--kb-drawer-w), 100%);
  display: flex;
  flex-direction: column;
  background: var(--bg-elev);
  border-left: 1px solid var(--border);
  box-shadow: var(--shadow-sheet);
}
.pi-kanban-drawer-head {
  flex: 0 0 auto;
  min-height: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  min-width: 0;
}
.pi-kanban-drawer-crumb {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  color: var(--text-dim);
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.pi-kanban-drawer-project { overflow: hidden; text-overflow: ellipsis; }
.pi-kanban-drawer-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 13.5px;
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.pi-kanban-section { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pi-kanban-section-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
}
.pi-kanban-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
.pi-kanban-row.end { justify-content: flex-end; }
.pi-kanban-field { display: flex; align-items: center; gap: 8px; min-width: 0; }
.pi-kanban-field > span { flex: 0 0 72px; color: var(--text-faint); font-size: 11px; }
.pi-kanban-field > .pi-kanban-input,
.pi-kanban-field > .pi-kanban-select { flex: 1 1 auto; min-width: 0; }
/* the status picker wraps a dot + select: the wrapper, not the bare label span, is
   the flex item here, so it has to claim the whole field row (72px would clip
   the column name). Scoped to the field row: the detail drawer's inline status
   picker keeps its intrinsic width. */
.pi-kanban-field > .pi-kanban-status { flex: 1 1 auto; min-width: 0; }
.pi-kanban-field > .pi-kanban-status > .pi-kanban-status-select { flex: 1 1 auto; min-width: 0; }
.pi-kanban-status { position: relative; display: inline-flex; align-items: center; min-width: 0; }
.pi-kanban-status > .pi-kanban-col-dot { position: absolute; left: 9px; pointer-events: none; }
.pi-kanban-status > .caret { position: absolute; right: 8px; pointer-events: none; color: var(--text-faint); font-size: 9px; line-height: 1; }
.pi-kanban-status-select { padding-left: 24px; }
.pi-kanban-chiplist { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; min-width: 0; }
.pi-kanban-chip-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  border: 1px solid transparent;
  background: var(--bg-active);
  color: var(--text-dim);
  font-family: inherit;
  font-size: 11px;
  cursor: pointer;
}
.pi-kanban-chip-btn > .dot { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 999px; background: var(--kb-dot-dim); }
.pi-kanban-chip-btn:hover { border-color: var(--border-strong); color: var(--text); }
.pi-kanban-chip-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-chip-btn .x { color: var(--text-faint); font-size: 10px; }
.pi-kanban-chip-btn:hover .x { color: var(--red-text); }
.pi-kanban-chip-btn.mine { background: var(--accent-soft); color: var(--accent); }
/* scoped label chips, GitLab style: "state::doing" reads as a dim scope segment
   (state), a separator and the name in the label's tone */
.pi-kanban-scoped { padding: 0; gap: 0; overflow: hidden; }
.pi-kanban-label.pi-kanban-scoped,
.pi-kanban-chip-btn.pi-kanban-scoped { padding: 0; }
.pi-kanban-scoped > .pi-kanban-scoped-scope {
  flex: 0 0 auto;
  padding: 0 4px 0 7px;
  color: var(--text-dim);
  font-weight: 500;
}
.pi-kanban-scoped > .pi-kanban-scoped-sep { flex: 0 0 auto; color: var(--text-faint); }
.pi-kanban-scoped > .pi-kanban-scoped-name {
  flex: 0 1 auto;
  min-width: 0;
  padding: 0 7px 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 600;
  color: var(--text-dim);
}
.pi-kanban-scoped[data-tone="accent"] > .pi-kanban-scoped-name { color: var(--accent); }
.pi-kanban-scoped[data-tone="amber"] > .pi-kanban-scoped-name { color: var(--amber); }
.pi-kanban-scoped[data-tone="blue"] > .pi-kanban-scoped-name { color: var(--blue); }
.pi-kanban-scoped[data-tone="purple"] > .pi-kanban-scoped-name { color: var(--purple); }
.pi-kanban-scoped[data-tone="red"] > .pi-kanban-scoped-name { color: var(--red); }
.pi-kanban-scoped[data-tone="dim"] > .pi-kanban-scoped-name { color: var(--text-dim); }
/* the State chips (the drawer's state picker): 4 built-in state labels, one of
   them pressed, each with the dot of its board list */
.pi-kanban-state-chips { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; min-width: 0; }
.pi-kanban-state-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 24px;
  padding: 0 9px;
  border: 1px solid var(--border);
  border-radius: 999px;
  background: var(--bg-elev-2);
  color: var(--text-dim);
  font-family: inherit;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.pi-kanban-state-chip:hover:not(:disabled) { border-color: var(--border-strong); color: var(--text); }
.pi-kanban-state-chip[aria-pressed="true"] {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.pi-kanban-state-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-state-chip:disabled { opacity: 0.6; cursor: default; }
.pi-kanban-list { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.pi-kanban-list-row {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  border-radius: var(--radius-sm);
  background: var(--bg-elev-2);
  border: 1px solid var(--border);
  font-size: 11.5px;
  min-width: 0;
}
.pi-kanban-list-row.clickable { cursor: pointer; }
.pi-kanban-list-row.clickable:hover { border-color: var(--border-strong); background: var(--bg-hover); }
.pi-kanban-list-row .pi-kanban-grow {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-list-row .pi-kanban-btn { height: 24px; padding: 0 7px; font-size: 11px; }
.pi-kanban-muted { color: var(--text-faint); font-size: 10.5px; }
.pi-kanban-hint { color: var(--amber); font-size: 11px; }
.pi-kanban-progress {
  width: 64px;
  height: 3px;
  border-radius: 999px;
  background: var(--bg-active);
  overflow: hidden;
  flex: 0 0 auto;
}
.pi-kanban-progress > i { display: block; height: 100%; background: var(--accent); }
.pi-kanban-comment { display: flex; gap: 10px; min-width: 0; padding-top: 12px; }
.pi-kanban-comment + .pi-kanban-comment { border-top: 1px solid var(--border); }
.pi-kanban-comment > .pi-kanban-avatar { margin-left: 0; flex: 0 0 auto; }
.pi-kanban-comment-main { display: flex; flex-direction: column; gap: 4px; min-width: 0; flex: 1 1 auto; }
.pi-kanban-comment-head { display: flex; align-items: baseline; gap: 6px; font-size: 11px; color: var(--text-faint); min-width: 0; }
.pi-kanban-comment-actor { color: var(--text); font-weight: 600; font-size: 12.5px; }
.pi-kanban-comment-body { min-width: 0; }
.pi-kanban-comment-empty { color: var(--text-faint); font-size: 12px; }
.pi-kanban-avatar.lg { width: 24px; height: 24px; font-size: 11px; border: 0; }
.pi-kanban-event {
  display: flex;
  gap: 5px;
  font-size: 10.5px;
  color: var(--text-faint);
  min-width: 0;
}
.pi-kanban-event-actor { color: var(--text-dim); flex: 0 0 auto; }
.pi-kanban-event-text { overflow-wrap: anywhere; min-width: 0; }
.pi-kanban-details > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
  cursor: pointer;
  list-style: none;
  border-radius: 4px;
}
.pi-kanban-details > summary::-webkit-details-marker { display: none; }
.pi-kanban-details > summary::before { content: "\\25B8"; font-size: 9px; }
.pi-kanban-details[open] > summary::before { content: "\\25BE"; }
.pi-kanban-details > summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.pi-kanban-details[open] > summary { margin-bottom: 6px; }

/* ------------------------------------------------------------------ */
/* Detail drawer v2: article column + property rail                    */
/* ------------------------------------------------------------------ */
/* the new-item / project dialogs stay 560px wide (they are forms); only the
   detail drawer and its loading skeleton widen — one line, because the
   light-theme audit scans the CSS for line-leading --kb-* declarations */
.pi-kanban-drawer[data-kanban-detail], .pi-kanban-drawer[data-kanban-detail-loading] { --kb-drawer-w: 880px; }
.pi-kanban-detail-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 232px;
  align-items: start;
  gap: 0;
  padding: 0;
  /* the rail column keeps its surface + hairline for the whole scroll height */
  background: linear-gradient(to left, var(--bg) 232px, var(--border) 232px, var(--border) 233px, transparent 233px);
}
.pi-kanban-drawer-body.pi-kanban-detail-body { padding: 0; }
.pi-kanban-article {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 18px;
  padding: 22px 28px 32px;
  font-size: 13px;
  line-height: 1.55;
}
.pi-kanban-detail-h { margin: 0; max-width: 560px; min-width: 0; }
.pi-kanban-detail-title {
  display: block;
  width: 100%;
  padding: 2px 4px;
  margin: -2px -4px;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text);
  font-family: inherit;
  font-size: 20px;
  line-height: 1.25;
  font-weight: 600;
  letter-spacing: -0.01em;
  text-align: left;
  overflow-wrap: anywhere;
  cursor: text;
  transition: background 0.12s ease;
}
.pi-kanban-detail-title:hover { background: var(--bg-hover); }
.pi-kanban-detail-title.empty { color: var(--text-faint); font-weight: 500; }
.pi-kanban-title-input {
  width: 100%;
  max-width: 560px;
  padding: 2px 6px;
  margin: -2px -6px;
  border: 1px solid var(--accent-border);
  border-radius: var(--radius-sm);
  background: var(--bg-elev-2);
  color: var(--text);
  font-family: inherit;
  font-size: 20px;
  line-height: 1.25;
  font-weight: 600;
  outline: none;
}
.pi-kanban-title-input:focus { box-shadow: 0 0 0 2px var(--accent-soft); }
.pi-kanban-title-input::placeholder { color: var(--text-faint); }
.pi-kanban-detail-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: -8px; }
.pi-kanban-btn.ghost { height: 26px; padding: 0 8px; border-color: transparent; background: transparent; }
.pi-kanban-btn.ghost:hover:not(:disabled) {
  background: var(--bg-hover);
  border-color: var(--border);
  color: var(--text);
}
.pi-kanban-btn.ghost.danger { color: var(--red-text); border-color: transparent; }
.pi-kanban-btn.ghost.danger:hover:not(:disabled) {
  background: var(--red-soft);
  border-color: var(--red-border);
  color: var(--red-text);
}
.pi-kanban-archived {
  display: inline-flex;
  align-items: center;
  height: 22px;
  padding: 0 7px;
  border-radius: 999px;
  background: var(--bg-active);
  color: var(--text-dim);
  font-size: 10.5px;
  font-weight: 600;
}

/* ---- delete confirmation: board modal + drawer inline ---- */
.pi-kanban-modal-scrim { position: absolute; inset: 0; z-index: 40; background: var(--kb-scrim); }
.pi-kanban-modal {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 45;
  transform: translate(-50%, -50%);
  width: min(420px, calc(100% - 24px));
  max-height: calc(100% - 24px);
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px;
  border: 1px solid var(--border-strong);
  border-radius: var(--kb-radius-col);
  background: var(--bg-elev);
  color: var(--text);
  box-shadow: var(--shadow-sheet);
}
.pi-kanban-modal:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.pi-kanban-modal-title { margin: 0; font-size: 14px; font-weight: 700; color: var(--text); overflow-wrap: anywhere; }
.pi-kanban-modal-text { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-dim); overflow-wrap: anywhere; }
.pi-kanban-modal-warn {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 7px 9px;
  border: 1px solid var(--amber-border);
  border-radius: var(--radius-sm);
  background: var(--amber-soft);
  color: var(--text);
  font-size: 11.5px;
  overflow-wrap: anywhere;
}
.pi-kanban-modal-warn .pi-kanban-notice-icon { color: var(--amber); }
.pi-kanban-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-width: 560px;
  min-width: 0;
  padding: 10px 12px;
  border: 1px solid var(--red-border);
  border-radius: var(--radius-sm);
  background: var(--red-soft);
}
.pi-kanban-confirm-title { font-size: 12.5px; font-weight: 700; color: var(--text); overflow-wrap: anywhere; }
.pi-kanban-confirm-text { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-dim); overflow-wrap: anywhere; }

/* ---- description block (rendered markdown, edit on demand) ---- */
.pi-kanban-desc { position: relative; max-width: 560px; min-width: 0; }
.pi-kanban-desc-actions {
  position: absolute;
  top: -4px;
  right: 0;
  display: flex;
  gap: 4px;
  opacity: 0;
  transition: opacity 0.12s ease;
}
.pi-kanban-desc:hover .pi-kanban-desc-actions,
.pi-kanban-desc:focus-within .pi-kanban-desc-actions { opacity: 1; }
.pi-kanban-pencil {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elev);
  color: var(--text-faint);
  cursor: pointer;
}
.pi-kanban-pencil:hover { color: var(--text); border-color: var(--border-strong); background: var(--bg-hover); }
.pi-kanban-desc-empty {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 12px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-faint);
  font-family: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.pi-kanban-desc-empty:hover { border-color: var(--border-strong); color: var(--text-dim); }
.pi-kanban-desc-textarea {
  width: 100%;
  min-height: 160px;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--accent-border);
  background: var(--bg-elev-2);
  color: var(--text);
  font-family: inherit;
  font-size: 13px;
  line-height: 1.6;
  resize: vertical;
  outline: none;
}
.pi-kanban-desc-textarea:focus { box-shadow: 0 0 0 2px var(--accent-soft); }
.pi-kanban-desc-editrow { display: flex; align-items: center; gap: 6px; margin-top: 8px; min-width: 0; }

/* ---- markdown (a small GFM subset rendered by web.tsx) ---- */
.pi-kanban-md { display: flex; flex-direction: column; gap: 10px; min-width: 0; overflow-wrap: anywhere; }
.pi-kanban-md .pi-kanban-md-p { margin: 0; font-size: 13.5px; line-height: 1.6; color: var(--text); }
.pi-kanban-md .pi-kanban-md-h { margin: 0; font-weight: 600; line-height: 1.3; color: var(--text); }
.pi-kanban-md .pi-kanban-md-h[data-level="1"] { font-size: 17px; }
.pi-kanban-md .pi-kanban-md-h[data-level="2"] { font-size: 15.5px; }
.pi-kanban-md .pi-kanban-md-h[data-level="3"] { font-size: 14.5px; }
.pi-kanban-md .pi-kanban-md-h[data-level="4"],
.pi-kanban-md .pi-kanban-md-h[data-level="5"],
.pi-kanban-md .pi-kanban-md-h[data-level="6"] { font-size: 13.5px; }
.pi-kanban-md .pi-kanban-md-code {
  margin: 0;
  padding: 9px 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
  color: var(--text);
  font-family: var(--mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-x: auto;
  white-space: pre;
  tab-size: 2;
}
.pi-kanban-md .pi-kanban-md-code > code { border: 0; background: transparent; padding: 0; font-size: inherit; }
.pi-kanban-md .pi-kanban-md-inline-code {
  padding: 1px 4px;
  border: 0;
  border-radius: 4px;
  background: var(--bg-elev-2);
  font-family: var(--mono);
  font-size: 0.92em;
  color: var(--text);
}
.pi-kanban-md .pi-kanban-md-ul,
.pi-kanban-md .pi-kanban-md-ol { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.pi-kanban-md .pi-kanban-md-li { font-size: 13.5px; line-height: 1.6; color: var(--text); }
.pi-kanban-md .pi-kanban-md-li[data-depth="1"] { margin-left: 16px; }
.pi-kanban-md .pi-kanban-md-li[data-depth="2"] { margin-left: 32px; }
.pi-kanban-md-task { display: inline-block; width: 13px; color: var(--text-faint); }
.pi-kanban-md .pi-kanban-md-quote {
  margin: 0;
  padding: 2px 0 2px 11px;
  border-left: 2px solid var(--border-strong);
  color: var(--text-dim);
  font-size: 13.5px;
  line-height: 1.6;
}
.pi-kanban-md .pi-kanban-md-hr { margin: 4px 0; border: 0; border-top: 1px solid var(--border); }
.pi-kanban-md .pi-kanban-md-img {
  max-width: 100%;
  height: auto;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  display: block;
}
.pi-kanban-md .pi-kanban-md-link { color: var(--blue); text-decoration: underline; text-underline-offset: 2px; }
.pi-kanban-md .pi-kanban-md-link:hover { color: var(--text); }
.pi-kanban-md-brokenimg {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  color: var(--text-faint);
  font-size: 12px;
}

/* ---- article sections (children / links / comments / history) ---- */
.pi-kanban-dc-section { display: flex; flex-direction: column; gap: 8px; min-width: 0; max-width: 560px; }
/* the add-row buttons hug their text on the left instead of centring in the column */
.pi-kanban-dc-section > .pi-kanban-btn.ghost { align-self: flex-start; }
.pi-kanban-composer { display: flex; flex-direction: column; gap: 6px; max-width: 560px; min-width: 0; }
.pi-kanban-composer-row { display: flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.pi-kanban-composer .pi-kanban-textarea { min-height: 72px; font-size: 12.5px; }
.pi-kanban-textarea::placeholder { color: var(--text-faint); }
.pi-kanban-textarea:focus { border-color: var(--accent-border); box-shadow: 0 0 0 2px var(--accent-soft); }
.pi-kanban-input:focus { box-shadow: 0 0 0 2px var(--accent-soft); }

/* ---- property rail ---- */
.pi-kanban-rail {
  position: sticky;
  top: 0;
  align-self: start;
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  padding: 22px 14px 24px;
  font-size: 12px;
}
.pi-kanban-rail-summary { display: none; }
.pi-kanban-rail-summary > .pi-kanban-muted {
  margin-left: auto;
  text-transform: none;
  letter-spacing: 0;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-rail-body { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.pi-kanban-rail-group { position: relative; display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pi-kanban-rail-head { display: flex; align-items: center; gap: 4px; min-width: 0; }
.pi-kanban-rail-label {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 10px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
}
.pi-kanban-rail-edit {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-faint);
  opacity: 0;
  cursor: pointer;
  transition: opacity 0.12s ease, background 0.12s ease, color 0.12s ease;
}
.pi-kanban-rail-group:hover .pi-kanban-rail-edit,
.pi-kanban-rail-group:focus-within .pi-kanban-rail-edit { opacity: 1; }
.pi-kanban-rail-edit:hover { background: var(--bg-hover); color: var(--text); }
.pi-kanban-rail-rows { display: grid; grid-template-columns: 54px minmax(0, 1fr); gap: 4px 6px; align-items: center; }
.pi-kanban-rail-key { font-size: 11.5px; color: var(--text-faint); }
.pi-kanban-editable {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  width: 100%;
  padding: 2px 4px;
  margin: -2px -4px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.pi-kanban-editable:hover { background: var(--bg-hover); color: var(--text); border-color: var(--border); }
.pi-kanban-editable > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pi-kanban-editable.due-overdue { color: var(--red-text); font-weight: 600; }
.pi-kanban-editable.due-today,
.pi-kanban-editable.due-soon { color: var(--amber); }
.pi-kanban-editable.empty > span { color: var(--text-faint); border-bottom: 1px dashed var(--border-strong); }
.pi-kanban-editable-hint { flex: 0 0 auto; display: inline-flex; color: var(--text-faint); opacity: 0; }
.pi-kanban-editable:hover .pi-kanban-editable-hint,
.pi-kanban-editable:focus-visible .pi-kanban-editable-hint { opacity: 1; color: var(--text); }
.pi-kanban-inline-input {
  width: 100%;
  height: 26px;
  padding: 0 6px;
  min-width: 0;
  border: 1px solid var(--accent-border);
  border-radius: 6px;
  background: var(--bg-elev-2);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.pi-kanban-inline-input:focus { box-shadow: 0 0 0 2px var(--accent-soft); }
.pi-kanban-rail-foot {
  color: var(--text-faint);
  font-size: 11px;
  line-height: 1.6;
  border-top: 1px solid var(--border);
  padding-top: 10px;
}

/* ---- multi-select popover (assignees / labels) ---- */
.pi-kanban-pop {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 30;
  width: 260px;
  max-width: min(300px, 82vw);
  max-height: 300px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 6px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  background: var(--bg-popover);
  box-shadow: var(--shadow-pop);
}
.pi-kanban-pop-filter {
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--text);
  font-family: inherit;
  font-size: 12px;
  outline: none;
}
.pi-kanban-pop-filter:focus { border-color: var(--accent-border); }
.pi-kanban-pop-opt {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 7px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}
.pi-kanban-pop-opt > .dot { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 999px; background: var(--kb-dot-dim); }
.pi-kanban-pop-opt:hover { background: var(--bg-hover); color: var(--text); }
.pi-kanban-pop-opt[aria-pressed="true"] { color: var(--text); }
.pi-kanban-pop-check { flex: 0 0 auto; width: 12px; color: var(--accent); font-size: 10px; }
/* sticky: with a long option list the popover scrolls, and Apply has to stay reachable */
.pi-kanban-pop-foot {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  padding-top: 4px;
  border-top: 1px solid var(--border);
  background: var(--bg-popover);
}
.pi-kanban-pop-foot .pi-kanban-btn { height: 26px; }
.pi-kanban-pop-opt > .pi-kanban-avatar { width: 14px; height: 14px; font-size: 8px; border: 0; margin-left: 0; }
.pi-kanban-chip-btn > .pi-kanban-avatar { width: 14px; height: 14px; font-size: 8px; border: 0; }
.pi-kanban-chip-btn:disabled { opacity: 0.55; cursor: default; }
.pi-kanban-rail .pi-kanban-chip-btn { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ---- one focus ring for every inline editor + rail trigger ---- */
.pi-kanban-detail-title:focus-visible,
.pi-kanban-editable:focus-visible,
.pi-kanban-rail-edit:focus-visible,
.pi-kanban-pencil:focus-visible,
.pi-kanban-desc-empty:focus-visible,
.pi-kanban-pop-opt:focus-visible,
.pi-kanban-pop-filter:focus-visible,
.pi-kanban-title-input:focus-visible,
.pi-kanban-inline-input:focus-visible,
.pi-kanban-rail-summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

/* ------------------------------------------------------------------ */
/* Mobile board: column strip, bottom sheets, card "⋮", one-row toolbar */
/* ------------------------------------------------------------------ */
/* Everything here is the desktop default (hidden / inert). The ≤820 block
   below turns it on, so a wide board renders exactly as it did before. */

/* visually hidden, still announced (column position, a11y labels) */
.pi-kanban-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

/* forces the toolbar's second row on a wide board; hidden once the mobile
   single-row toolbar takes over. A 3px tall break + the bar's 6px row gap = the
   15px the separate second toolbar used to add (6 padding-top + 8 padding-bottom
   + its 1px border), so the wide board keeps its exact chrome height */
.pi-kanban-bar-break { flex: 0 0 100%; height: 3px; }

/* the filters group: row 2 of the wide toolbar, the sheet body on a phone */
.pi-kanban-filters {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

/* card row wrapper (holds the card + its mobile "⋮" button, so the button is
   never nested inside the card's role="button" box) */
.pi-kanban-card-row { position: relative; min-width: 0; }
.pi-kanban-card-more {
  display: none;
  position: absolute;
  top: 4px;
  right: 4px;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-dim);
  font-family: inherit;
  font-size: 17px;
  line-height: 1;
  cursor: pointer;
  touch-action: manipulation;
  transition: background 0.12s ease, color 0.12s ease;
}
.pi-kanban-card-more:active { background: var(--bg-hover); color: var(--text); }
.pi-kanban-card-more:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }

/* column tab strip + filter/tools trigger: mobile only */
.pi-kanban-cols-nav { display: none; }
.pi-kanban-filterbtn { display: none; }
.pi-kanban-filterbtn-badge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 17px;
  height: 17px;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-contrast);
  font-size: 10px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

/* bottom sheets (filters / move): scrim, grip, head, rows, footer */
.pi-kanban-sheet-scrim { position: fixed; inset: 0; z-index: 30; background: var(--kb-scrim); }
.pi-kanban-sheet {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 31;
  display: flex;
  flex-direction: column;
  max-height: 82dvh;
  padding-bottom: env(safe-area-inset-bottom, 0px);
  border-top: 1px solid var(--border);
  border-radius: 16px 16px 0 0;
  background: var(--bg-elev);
  box-shadow: var(--shadow-pop);
  animation: pi-kanban-sheet-in 0.16s ease-out;
}
@keyframes pi-kanban-sheet-in {
  from { transform: translateY(16px); opacity: 0; }
  to { transform: none; opacity: 1; }
}
.pi-kanban-sheet-grip { width: 36px; height: 4px; margin: 8px auto 2px; border-radius: 999px; background: var(--border-strong); }
.pi-kanban-sheet-head {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 4px 8px 8px 14px;
  border-bottom: 1px solid var(--border);
}
.pi-kanban-sheet-title {
  flex: 1 1 auto;
  min-width: 0;
  font-size: 14px;
  font-weight: 700;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pi-kanban-sheet-sub { flex: 1 1 auto; min-width: 0; font-size: 11.5px; color: var(--text-dim); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pi-kanban-sheet-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 10px 10px 14px;
}
.pi-kanban-sheet-label {
  padding: 8px 4px 2px;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--text-faint);
}
.pi-kanban-sheet-sep { height: 1px; margin: 6px 0; background: var(--border); }
.pi-kanban-sheet-row {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-height: 52px;
  padding: 0 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-elev-2);
  color: var(--text);
  font-family: inherit;
  font-size: 14px;
  text-align: left;
  cursor: pointer;
  touch-action: manipulation;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.pi-kanban-sheet-row:disabled { opacity: 0.6; cursor: default; }
.pi-kanban-sheet-row:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.pi-kanban-sheet-row[aria-current="true"] { border-color: var(--accent-border); background: var(--accent-soft); font-weight: 600; }
.pi-kanban-sheet-row .pi-kanban-col-count { margin-left: auto; }
.pi-kanban-sheet-row .check { margin-left: auto; color: var(--accent); font-size: 13px; }
.pi-kanban-sheet-row.danger { border-color: var(--red-border); color: var(--red-text); }
.pi-kanban-sheet-row.danger:active { background: var(--red-soft); }
.pi-kanban-sheet-foot {
  flex: 0 0 auto;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border-top: 1px solid var(--border);
}

/* ------------------------------------------------------------------ */
/* Responsive                                                          */
/* ------------------------------------------------------------------ */
@media (max-width: 1200px) {
  .pi-kanban { --kb-col-w: 264px; }
}
@media (max-width: 900px) {
  .pi-kanban { --kb-col-w: 240px; }
}
@media (max-width: 1100px) {
  .pi-kanban-drawer[data-kanban-detail], .pi-kanban-drawer[data-kanban-detail-loading] { --kb-drawer-w: 780px; }
}
@media (max-width: 820px) {
  .pi-kanban-drawer[data-kanban-detail], .pi-kanban-drawer[data-kanban-detail-loading] { --kb-drawer-w: 100%; }
  .pi-kanban-detail-body { grid-template-columns: minmax(0, 1fr); background: none; }
  .pi-kanban-article { padding: 16px 16px 24px; gap: 16px; }
  .pi-kanban-detail-title,
  .pi-kanban-title-input { font-size: 18px; }
  .pi-kanban-rail {
    position: static;
    order: -1;
    width: 100%;
    padding: 0;
    gap: 0;
    background: var(--bg);
    border-bottom: 1px solid var(--border);
  }
  .pi-kanban-rail-summary {
    display: flex;
    align-items: center;
    gap: 6px;
    width: 100%;
    min-height: 40px;
    padding: 10px 14px;
    border: 0;
    background: transparent;
    text-align: left;
    font-family: inherit;
    cursor: pointer;
    font-size: 11px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--text-faint);
  }
  .pi-kanban-rail-summary::before { content: "\\25B8"; font-size: 9px; }
  .pi-kanban-rail-summary[aria-expanded="true"]::before { content: "\\25BE"; }
  .pi-kanban-rail-body { display: flex; flex-direction: column; gap: 14px; padding: 4px 14px 14px; }
  /* a finger has to hit the pencil of a rail group too (20px on a pointer device) */
  .pi-kanban-rail-edit { opacity: 1; width: 44px; height: 44px; }
  .pi-kanban-textarea,
  .pi-kanban-desc-textarea,
  .pi-kanban-pop-filter,
  .pi-kanban-inline-input { font-size: 16px; }
  .pi-kanban-pop-filter,
  .pi-kanban-inline-input { height: 40px; }
  .pi-kanban-title-input { height: 40px; }
  .pi-kanban-btn.ghost { height: 40px; }
  .pi-kanban-desc-actions { opacity: 1; }
  .pi-kanban-input,
  .pi-kanban-textarea,
  .pi-kanban-select,
  .pi-kanban-project,
  .pi-kanban-btn { height: 44px; }
  .pi-kanban-input,
  .pi-kanban-textarea { font-size: 16px; }
  .pi-kanban-textarea { height: auto; }
  .pi-kanban-btn { padding: 0 13px; }
  .pi-kanban-btn.icon { width: 40px; padding: 0; }
  .pi-kanban-filter-chip { height: 34px; padding: 0 10px; }
  .pi-kanban-col-btn { width: 40px; height: 40px; }
  .pi-kanban-col-actions { opacity: 1; }
  .pi-kanban-closed-chip { height: 40px; padding: 0 10px; }
  .pi-kanban-card-actions {
    position: static;
    justify-content: flex-end;
    opacity: 1;
  }
  .pi-kanban-card-btn { height: 40px; padding: 0 10px; font-size: 12px; }
  .pi-kanban-modal { width: calc(100% - 16px); max-height: calc(100% - 16px); padding: 14px; }
  .pi-kanban-modal .pi-kanban-btn { flex: 1 1 auto; }
  .pi-kanban-chip-btn { height: 38px; }
  .pi-kanban-list-row .pi-kanban-btn { height: 40px; }
  .pi-kanban-drawer-body { padding: 12px; }

  /* ---------------- mobile board (≤820px) ---------------- */
  .pi-kanban { -webkit-tap-highlight-color: transparent; }

  /* 1. one-row toolbar: project · search · + New · filters · live dot */
  .pi-kanban-bar { flex-wrap: nowrap; gap: 6px; padding: 6px 10px; overflow: hidden; }
  .pi-kanban-bar-break { display: none; }
  .pi-kanban-bar [data-kb-wide-only] { display: none; }
  .pi-kanban-project { order: 1; flex: 3 1 0; min-width: 0; }
  .pi-kanban-search { order: 2; flex: 4 1 0; min-width: 0; width: auto; }
  .pi-kanban-bar > .pi-kanban-btn.primary { order: 3; flex: 0 0 auto; }
  .pi-kanban-filterbtn { order: 4; display: inline-flex; flex: 0 0 auto; gap: 4px; }
  .pi-kanban-bar > .pi-kanban-live { order: 5; flex: 0 0 auto; }
  /* the desktop spacer only exists to push the right-hand buttons apart */
  .pi-kanban-bar > .pi-kanban-grow { display: none; }
  /* the filters group is the very same DOM as the wide toolbar's row 2; on a
     phone it only shows as a bottom sheet, so the two selects are never copied */
  .pi-kanban-filters { display: none; }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 8px;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 31;
    max-height: 82dvh;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 0 10px 0;
    border-top: 1px solid var(--border);
    border-radius: 16px 16px 0 0;
    background: var(--bg-elev);
    box-shadow: var(--shadow-pop);
    animation: pi-kanban-sheet-in 0.16s ease-out;
  }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-sheet-foot {
    /* the sheet scrolls; Clear filters / Done stay reachable at its foot */
    position: sticky;
    bottom: 0;
    margin: 0 -10px;
    padding: 8px 10px calc(12px + env(safe-area-inset-bottom, 0px));
    background: var(--bg-elev);
  }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-grow { display: none; }
  /* inside the sheet the toolbar's own controls keep their real size instead of
     stretching across the column */
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-filter-chip,
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-btn,
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-resultcount { align-self: flex-start; }

  /* 2. column tab strip: jump to a column, follow a swipe */
  .pi-kanban-cols-nav {
    display: flex;
    align-items: center;
    gap: 2px;
    flex: 0 0 auto;
    height: 45px;
    padding: 0 8px;
    overflow-x: auto;
    overflow-y: hidden;
    border-bottom: 1px solid var(--border);
    background: var(--bg);
    scrollbar-width: none;
  }
  .pi-kanban-cols-nav::-webkit-scrollbar { display: none; }
  .pi-kanban-cols-tab {
    flex: 0 0 auto;
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 44px;
    padding: 0 10px;
    border: 0;
    border-bottom: 2px solid transparent;
    background: transparent;
    color: var(--text-dim);
    font-family: inherit;
    font-size: 12.5px;
    font-weight: 600;
    white-space: nowrap;
    cursor: pointer;
    touch-action: manipulation;
    transition: color 0.12s ease, border-color 0.12s ease;
  }
  .pi-kanban-cols-tab[aria-current="true"] { color: var(--text); border-bottom-color: var(--accent); }
  .pi-kanban-cols-tab:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }

  /* 3. board: one column per swipe, no visible scrollbar */
  .pi-kanban-board {
    padding: 10px 8px 12px;
    gap: 8px;
    scroll-snap-type: x proximity;
    scroll-padding-left: 8px;
    overscroll-behavior-x: contain;
    scrollbar-width: none;
  }
  .pi-kanban-board::-webkit-scrollbar { display: none; }
  .pi-kanban-col { scroll-snap-align: start; scroll-snap-stop: always; }

  /* 4. cards: thumb sized; the "⋮" button opens the move sheet */
  .pi-kanban-card { min-height: 64px; padding: 11px 12px; gap: 6px; touch-action: pan-x pan-y; }
  .pi-kanban-card-top,
  .pi-kanban-card-title { padding-right: 34px; }
  .pi-kanban-card-title { font-size: 14.5px; line-height: 1.4; -webkit-line-clamp: 3; }
  .pi-kanban-num { font-size: 11.5px; }
  .pi-kanban-metarow { font-size: 11.5px; gap: 9px; }
  .pi-kanban-label { height: 20px; font-size: 11px; max-width: 46vw; }
  .pi-kanban-card-row .pi-kanban-card-more { display: inline-flex; }
  .pi-kanban-col-head { padding: 4px 6px 4px 10px; min-height: 48px; }
  .pi-kanban-col-name { font-size: 13px; }
  .pi-kanban-col-items { gap: 8px; }

  /* 5. detail drawer: a real full-screen sheet + a fixed bottom action bar
        (the bar is the existing ".pi-kanban-detail-meta" row — no DOM copy) */
  .pi-kanban-drawer {
    position: fixed;
    top: 0;
    left: 0;
    right: 0;
    bottom: auto;
    height: 100dvh;
    width: 100%;
    border-left: 0;
    padding-top: env(safe-area-inset-top, 0px);
  }
  html.keyboard-open .pi-kanban-drawer { height: var(--app-h); }
  .pi-kanban-drawer-body.pi-kanban-detail-body {
    padding-bottom: calc(96px + env(safe-area-inset-bottom, 0px));
    scroll-padding-bottom: calc(96px + env(safe-area-inset-bottom, 0px));
  }
  .pi-kanban-detail-meta {
    flex-wrap: nowrap;
    position: fixed;
    left: 0;
    right: 0;
    bottom: 0;
    z-index: 41;
    margin: 0;
    padding: 8px 10px calc(8px + env(safe-area-inset-bottom, 0px));
    background: var(--bg-elev);
    border-top: 1px solid var(--border);
  }
  html.keyboard-open .pi-kanban-detail-meta { bottom: calc(100dvh - var(--app-h)); }
  .pi-kanban-detail-meta .pi-kanban-btn.ghost {
    flex: 0 0 auto;
    height: 44px;
    padding: 0 12px;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--bg-elev-2);
  }
  .pi-kanban-detail-meta .pi-kanban-btn.ghost.danger { border-color: var(--red-border); background: transparent; }
  .pi-kanban-state-chip { height: 44px; padding: 0 12px; font-size: 13px; }
  .pi-kanban-detail-meta > .pi-kanban-grow { display: none; }

  /* 6. reading comfort */
  .pi-kanban-detail-title { font-size: 19px; line-height: 1.25; }
  .pi-kanban-md .pi-kanban-md-p,
  .pi-kanban-md .pi-kanban-md-li,
  .pi-kanban-md .pi-kanban-md-quote { font-size: 15.5px; line-height: 1.65; }
  .pi-kanban-comment-body { font-size: 15px; line-height: 1.6; }
  .pi-kanban-comment-actor { font-size: 13px; }
  .pi-kanban-comment-head { font-size: 11.5px; }
  .pi-kanban-section-title { font-size: 11px; }
  .pi-kanban-rail-rows { grid-template-columns: 64px minmax(0, 1fr); }
  .pi-kanban-rail-key { font-size: 12.5px; }
  .pi-kanban-editable { min-height: 40px; font-size: 13.5px; }
  .pi-kanban-rail-summary { min-height: 44px; }
  .pi-kanban-md .pi-kanban-md-code { font-size: 13px; line-height: 1.55; }
  /* the composer textarea loses to ".pi-kanban-composer .pi-kanban-textarea"
     unless the selector is repeated here (iOS zoom guard: 16px, never 12.5) */
  .pi-kanban-composer .pi-kanban-textarea { font-size: 16px; min-height: 88px; }

  /* 7. everything tappable loses the 300ms delay and the tap highlight */
  .pi-kanban-btn,
  .pi-kanban-input,
  .pi-kanban-select,
  .pi-kanban-project,
  .pi-kanban-chip-btn,
  .pi-kanban-filter-chip { touch-action: manipulation; }
}
@media (max-width: 640px) {
  .pi-kanban { --kb-col-w: min(82vw, 320px); }
  .pi-kanban-board { padding: 10px 8px; gap: 8px; scroll-snap-type: x mandatory; }
  .pi-kanban-col { scroll-snap-align: start; }
  .pi-kanban-bar { padding: 6px 8px; }
  .pi-kanban-cols-nav { padding: 0 6px; }
  .pi-kanban-card { padding: 10px; }
  /* the connection state shrinks to its dot; the state word lives in the
     container's aria-label/title so it stays readable on a narrow screen */
  .pi-kanban-live > span { display: none; }
  .pi-kanban-drawer { width: 100%; border-left: 0; }
  .pi-kanban-article { padding: 14px 12px 20px; }
  .pi-kanban-detail-meta { padding-left: 8px; padding-right: 8px; }
}
@media (hover: none) {
  .pi-kanban-editable-hint,
  .pi-kanban-desc-actions,
  .pi-kanban-rail-edit { opacity: 1; }
  .pi-kanban-card-actions { opacity: 1; }
}
@media (prefers-reduced-motion: reduce) {
  .pi-kanban-skel { animation: none; }
  .pi-kanban-card.dragging { transform: none; }
  .pi-kanban-action,
  .pi-kanban-btn,
  .pi-kanban-card,
  .pi-kanban-col,
  .pi-kanban-col-actions,
  .pi-kanban-col-btn,
  .pi-kanban-closed-chip,
  .pi-kanban-card-actions,
  .pi-kanban-card-btn,
  .pi-kanban-detail-title,
  .pi-kanban-desc-actions,
  .pi-kanban-rail-edit,
  .pi-kanban-editable,
  .pi-kanban-editable-hint,
  .pi-kanban-listmenu-btn,
  .pi-kanban-menuitem,
  .pi-kanban-state-chip { transition: none; }
  .pi-kanban-sheet { animation: none; }
  .pi-kanban-cols-tab,
  .pi-kanban-sheet-row,
  .pi-kanban-card-more,
  .pi-kanban-filterbtn { transition: none; }
}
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
	/** close (or reopen, when `item.archived`) without opening the drawer */
	onClose(item: KanbanItemView): void;
	/** ask for the delete confirmation of this card */
	onDelete(item: KanbanItemView): void;
}

function Card({
	item,
	done,
	selected,
	dragging,
	showProject,
	meId,
	now,
	onOpen,
	onDragStart,
	onKeyDown,
	onClose,
	onDelete,
}: CardProps) {
	const due = dueState(item.dueDate, now);
	const dueClass = due === "none" ? "" : done ? " muted" : due;
	const assignees = item.assignees.slice(0, 3);
	const extraAssignees = item.assignees.length - assignees.length;
	const labels = item.labels.slice(0, 3);
	const extraLabels = item.labels.length - labels.length;
	const showChipRow = labels.length > 0 || extraLabels > 0 || assignees.length > 0;
	const showMetaRow =
		due !== "none" || item.weight !== undefined || item.children.length > 0 || item.comments > 0;
	const key = itemKeyOf(item.project, item.number);
	const closed = item.archived === true;
	// the card is a `role="button"`: a press on one of its quick actions must
	// neither open the drawer nor start a drag
	const stopPress = (event: ReactPointerEvent<HTMLButtonElement>): void => {
		event.stopPropagation();
	};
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
				{closed && (
					<span className="pi-kanban-label plain" data-tone="dim" title="closed (archived)">
						closed
					</span>
				)}
			</div>
			<span className="pi-kanban-card-title">{item.title}</span>
			{showChipRow && (
				<div className="pi-kanban-chiprow">
					{labels.map((label) => (
						<span
							key={label}
							className={labelChipClass("pi-kanban-label", label)}
							data-tone={labelTone(label)}
							title={label}
						>
							<LabelChipBody label={label} />
						</span>
					))}
					{extraLabels > 0 && (
						<span
							className="pi-kanban-label plain"
							data-tone="dim"
							title={item.labels.slice(3).join(", ")}
						>
							+{extraLabels}
						</span>
					)}
					{assignees.length > 0 && (
						<span className="pi-kanban-avatars" title={item.assignees.join(", ")}>
							{assignees.map((assignee) => (
								<i
									key={assignee}
									className={`pi-kanban-avatar${assignee === meId ? " mine" : ""}`}
								>
									{avatarInitial(assignee)}
								</i>
							))}
							{extraAssignees > 0 && <i className="pi-kanban-avatar">+{extraAssignees}</i>}
						</span>
					)}
				</div>
			)}
			{showMetaRow && (
				<div className="pi-kanban-metarow">
					{due !== "none" && (
						<span className={`item ${dueClass}`} title={`Due ${item.dueDate}`}>
							<CalendarIcon />
							{item.dueDate}
						</span>
					)}
					{item.weight !== undefined && (
						<span className="item" title={`weight ${item.weight}`}>
							w{item.weight}
						</span>
					)}
					{item.children.length > 0 && (
						<span className="item" title={`${item.children.length} child item(s)`}>
							<ChildIcon />
							{item.children.length}
						</span>
					)}
					{item.comments > 0 && (
						<span className="item" title={`${item.comments} comment(s)`}>
							<CommentIcon />
							{item.comments}
						</span>
					)}
				</div>
			)}
			<span className="pi-kanban-card-actions">
				<button
					type="button"
					className="pi-kanban-card-btn"
					title={
						closed ? "Reopen — show it on the board again" : "Close — hide it from the board"
					}
					aria-label={`${closed ? "Reopen" : "Close"} ${key}: ${item.title}`}
					onPointerDown={stopPress}
					onClick={(event) => {
						event.stopPropagation();
						onClose(item);
					}}
				>
					{closed ? "Reopen" : "Close"}
				</button>
				<button
					type="button"
					className="pi-kanban-card-btn danger"
					title="Delete this item for good…"
					aria-label={`Delete ${key}: ${item.title}`}
					onPointerDown={stopPress}
					onClick={(event) => {
						event.stopPropagation();
						onDelete(item);
					}}
				>
					Delete…
				</button>
			</span>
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
	/** state preselected from a list's `＋` button (a state list names its state) */
	defaultState?: string;
	/** labels preselected from a list's `＋` button (a non-state label list) */
	defaultLabels?: string[];
	onCreate(input: {
		project: string;
		title: string;
		description: string;
		status: string;
		labels: string[];
	}): void;
	onCancel(): void;
	/** reports the draft state so the scrim does not discard typed text */
	onDirtyChange?(dirty: boolean): void;
}

/** The states the new-item form offers: the four built-in state labels. */
const BUILT_IN_STATES: readonly string[] = DEFAULT_STATE_LABELS.map((label) => labelName(label));

function NewItemForm({
	payload,
	busy,
	defaultProject,
	defaultState,
	defaultLabels,
	onCreate,
	onCancel,
	onDirtyChange,
}: NewItemFormProps) {
	const initialProject =
		defaultProject.length > 0 && payload.projects.some((project) => project.id === defaultProject)
			? defaultProject
			: (payload.project ?? payload.projects[0]?.id ?? "");
	const [projectId, setProjectId] = useState(initialProject);
	const [status, setStatus] = useState(() => {
		const wanted = defaultState === undefined ? undefined : normalizeStateName(defaultState);
		return wanted !== undefined && BUILT_IN_STATES.includes(wanted) ? wanted : DEFAULT_STATE;
	});
	const [labelsText, setLabelsText] = useState(() => (defaultLabels ?? []).join(", "));
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		onDirtyChange?.(
			title.trim().length > 0 || description.trim().length > 0 || labelsText.trim().length > 0,
		);
	}, [title, description, labelsText, onDirtyChange]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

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
		// a `state::*` label typed into the labels field wins over the state select
		// (that is what the store does too), so the select follows it
		const parsed = labelsFromText(labelsText);
		const stateLabels = parsed.filter((label) => isStateLabel(label));
		const chosenState =
			stateLabels.length > 0 ? labelName(stateLabels[stateLabels.length - 1]) : status;
		onCreate({
			project: projectId,
			title: title.trim(),
			description,
			status: chosenState,
			labels: parsed.filter((label) => !isStateLabel(label)),
		});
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
				<button
					type="button"
					className="pi-kanban-btn icon"
					title="Cancel (Esc)"
					aria-label="Cancel"
					onClick={onCancel}
				>
					<CloseIcon />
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
									setProjectId(event.target.value);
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
							<span>State</span>
							<span className="pi-kanban-status pi-kanban-grow">
								<i
									className="pi-kanban-col-dot"
									data-tone={labelTone(stateLabel(status))}
									aria-hidden="true"
								/>
								<select
									className="pi-kanban-select pi-kanban-status-select"
									value={status}
									title="State (state::* label)"
									aria-label="State"
									onChange={(event: ChangeEvent<HTMLSelectElement>) => setStatus(event.target.value)}
								>
									{BUILT_IN_STATES.map((name) => (
										<option key={name} value={name}>
											{stateTitle(name)}
										</option>
									))}
								</select>
							</span>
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
							<span className="pi-kanban-section-title">Labels</span>
							<input
								className="pi-kanban-input"
								value={labelsText}
								placeholder="bug, web (comma separated)"
								aria-label="Labels"
								onChange={(event: ChangeEvent<HTMLInputElement>) => setLabelsText(event.target.value)}
							/>
						</label>
						<label className="pi-kanban-section">
							<span className="pi-kanban-section-title">Description</span>
							<textarea
								className="pi-kanban-textarea"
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
	/** reports the draft state so the scrim does not discard unsaved edits */
	onDirtyChange?(dirty: boolean): void;
	/** delete the project; returns the failure to render, or null when it is gone */
	onDelete?(force: boolean): Promise<RpcFailure | null>;
}

function ProjectDialog({ mode, project, busy, onClose, onSave, onDelete, onDirtyChange }: ProjectDialogProps) {
	const base = useMemo(() => projectFormFromProject(project), [project]);
	const [values, setValues] = useState<ProjectFormValues>(base);
	const [error, setError] = useState<string | null>(null);
	const [confirm, setConfirm] = useState<{ items: number; message: string } | null>(null);
	const [deleting, setDeleting] = useState(false);
	useEffect(() => {
		onDirtyChange?.(projectFormDirty(base, values));
	}, [base, values, onDirtyChange]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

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
				<button
					type="button"
					className="pi-kanban-btn icon"
					title="Cancel (Esc)"
					aria-label="Cancel"
					onClick={onClose}
				>
					<CloseIcon />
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
						className="pi-kanban-textarea"
						value={values.description}
						placeholder="Optional — what this project is about"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) => set("description", event.target.value)}
					/>
				</label>
				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">Repositories ({PROJECTS_TEXT_HINT})</span>
					<textarea
						className="pi-kanban-textarea pi-kanban-mono"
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
						className="pi-kanban-textarea pi-kanban-mono"
						value={values.paths}
						placeholder="/home/me/src/repo"
						onChange={(event: ChangeEvent<HTMLTextAreaElement>) => set("paths", event.target.value)}
					/>
				</label>
				<label className="pi-kanban-section">
					<span className="pi-kanban-section-title">Columns</span>
					<textarea
						className="pi-kanban-textarea pi-kanban-mono"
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
						<span className="pi-kanban-notice-icon">
							<WarnIcon />
						</span>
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
// Delete confirmation (a modal over the board, used by the card's `Delete…`)
// ---------------------------------------------------------------------------

interface ConfirmDialogProps {
	title: string;
	text: string;
	/** an extra warning (an item that is not closed is deleted with `force`) */
	warning?: string | null;
	confirmLabel: string;
	busy: boolean;
	/** a failed delete, rendered inline: the dialog stays open */
	error?: string | null;
	onCancel(): void;
	onConfirm(): void;
}

const CONFIRM_TITLE_ID = "pi-kanban-confirm-title";
const CONFIRM_TEXT_ID = "pi-kanban-confirm-text";

/**
 * The modal board delete confirmation. `Cancel` takes the initial focus and
 * gets it back on close (the trigger element is focused again), Escape / the
 * scrim / Cancel all cancel, and the danger key is the only way through. The
 * panel's window Escape handler closes this dialog before it closes a drawer.
 */
function ConfirmDialog({
	title,
	text,
	warning,
	confirmLabel,
	busy,
	error,
	onCancel,
	onConfirm,
}: ConfirmDialogProps) {
	const cancelRef = useRef<HTMLButtonElement | null>(null);
	useEffect(() => {
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		cancelRef.current?.focus();
		return () => {
			if (previous !== null && previous.isConnected) previous.focus();
		};
	}, []);
	return (
		<>
			<div className="pi-kanban-modal-scrim" aria-hidden="true" onClick={onCancel} />
			<div
				className="pi-kanban-modal"
				role="dialog"
				aria-modal="true"
				aria-labelledby={CONFIRM_TITLE_ID}
				aria-describedby={CONFIRM_TEXT_ID}
				tabIndex={-1}
			>
				<h3 className="pi-kanban-modal-title" id={CONFIRM_TITLE_ID}>
					{title}
				</h3>
				<p className="pi-kanban-modal-text" id={CONFIRM_TEXT_ID}>
					{text}
				</p>
				{warning !== null && warning !== undefined && (
					<div className="pi-kanban-modal-warn" role="alert">
						<span className="pi-kanban-notice-icon">
							<WarnIcon />
						</span>
						<span className="pi-kanban-grow">{warning}</span>
					</div>
				)}
				{error !== null && error !== undefined && (
					<div className="pi-kanban-hint" role="alert">
						{error}
					</div>
				)}
				<div className="pi-kanban-row end">
					<button type="button" className="pi-kanban-btn" ref={cancelRef} onClick={onCancel}>
						Cancel
					</button>
					<button type="button" className="pi-kanban-btn danger" disabled={busy} onClick={onConfirm}>
						{busy ? "Deleting…" : confirmLabel}
					</button>
				</div>
			</div>
		</>
	);
}

// ---------------------------------------------------------------------------
// Markdown (the small GFM subset parsed by ui.ts, rendered as React elements)
// ---------------------------------------------------------------------------

function renderInline(spans: readonly MdInline[]): ReactNode[] {
	return spans.map((span, index) => {
		switch (span.kind) {
			case "text":
				return span.text;
			case "br":
				return <br key={index} />;
			case "code":
				return (
					<code className="pi-kanban-md-inline-code" key={index}>
						{span.text}
					</code>
				);
			case "strong":
				return <strong key={index}>{span.text}</strong>;
			case "em":
				return <em key={index}>{span.text}</em>;
			case "del":
				return <del key={index}>{span.text}</del>;
			case "link": {
				// a refused scheme renders as plain text — never a dead or hostile link
				const href = safeUrl(span.href);
				if (href === null) return span.text;
				return (
					<a className="pi-kanban-md-link" href={href} target="_blank" rel="noopener noreferrer" key={index}>
						{span.text}
					</a>
				);
			}
			default:
				return null;
		}
	});
}

function MdImage({ alt, src }: { alt: string; src: string }) {
	const [failed, setFailed] = useState(false);
	const url = safeUrl(src);
	if (url === null || failed) {
		return <span className="pi-kanban-md-brokenimg">⚠ {alt || src}</span>;
	}
	return (
		<img
			className="pi-kanban-md-img"
			src={url}
			alt={alt}
			loading="lazy"
			referrerPolicy="no-referrer"
			onError={() => setFailed(true)}
		/>
	);
}

function renderMdBlock(block: MdBlock, index: number): ReactNode {
	switch (block.kind) {
		case "p":
			return (
				<p className="pi-kanban-md-p" key={index}>
					{renderInline(block.spans)}
				</p>
			);
		case "h": {
			const level = Math.min(6, Math.max(1, block.level));
			const Tag = `h${level}` as unknown as ComponentType<{
				className?: string;
				"data-level"?: number;
				children?: ReactNode;
			}>;
			return (
				<Tag className="pi-kanban-md-h" data-level={level} key={index}>
					{renderInline(block.spans)}
				</Tag>
			);
		}
		case "code":
			return (
				<pre className="pi-kanban-md-code" title={block.lang.length > 0 ? block.lang : undefined} key={index}>
					<code>{block.text}</code>
				</pre>
			);
		case "list": {
			const items = block.items.map((entry, itemIndex) => (
				<li className="pi-kanban-md-li" data-depth={entry.depth} key={itemIndex}>
					{entry.task !== null && (
						<span className="pi-kanban-md-task" aria-hidden="true">
							{entry.task ? "☑" : "☐"}
						</span>
					)}
					{renderInline(entry.spans)}
				</li>
			));
			return block.ordered ? (
				<ol className="pi-kanban-md-ol" start={block.start} key={index}>
					{items}
				</ol>
			) : (
				<ul className="pi-kanban-md-ul" key={index}>
					{items}
				</ul>
			);
		}
		case "quote":
			return (
				<blockquote className="pi-kanban-md-quote" key={index}>
					{renderInline(block.spans)}
				</blockquote>
			);
		case "hr":
			return <hr className="pi-kanban-md-hr" key={index} />;
		case "image":
			return <MdImage alt={block.alt} src={block.src} key={index} />;
		default:
			return null;
	}
}

/** Renders markdown as React elements: text is escaped by React, never innerHTML. */
function Markdown({ text }: { text: string }) {
	const blocks = useMemo(() => parseMarkdown(text), [text]);
	return <div className="markdown pi-kanban-md">{blocks.map(renderMdBlock)}</div>;
}

// ---------------------------------------------------------------------------
// Item drawer
// ---------------------------------------------------------------------------

interface DrawerActions {
	close(): void;
	openItem(project: string, number: number): void;
	setForm(values: ItemFormValues): void;
	/** commits a form values object (default: the panel's current draft) */
	save(values?: ItemFormValues): void;
	/** move the item onto a board list (a state chip: `state-doing`, …) */
	moveToList(listId: string): void;
	setAssignees(next: string[]): void;
	setLabels(next: string[]): void;
	setParent(parent: number | null): void;
	addChild(number: number): void;
	removeChild(number: number): void;
	addComment(body: string): void;
	link(type: string, item: number): void;
	unlink(type: string, item: number): void;
	setArchived(archived: boolean): void;
	/** delete the item for good; the failure to render, or null when it is gone */
	remove(): Promise<RpcFailure | null>;
	claim(): void;
	release(): void;
	reload(): void;
}

interface ItemDrawerProps {
	data: ItemPayload;
	form: ItemFormValues;
	base: ItemFormValues;
	labelPool: string[];
	assigneePool: string[];
	meId: string;
	busy: boolean;
	now: number;
	actions: DrawerActions;
	/** reports the draft state so the scrim does not discard unsaved edits */
	onDirtyChange?(dirty: boolean): void;
	/** reports the open delete confirmation so Escape cancels it, not the drawer */
	onConfirmChange?(open: boolean): void;
}

/** the fields the detail drawer edits inline (display state → one editor) */
type DrawerEdit = "title" | "description" | "weight" | "startDate" | "dueDate" | "parent";
type DrawerPop = "assignees" | "labels";

function sameMembers(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((entry) => b.includes(entry));
}

function ItemDrawer({
	data,
	form,
	base,
	labelPool,
	assigneePool,
	meId,
	busy,
	now,
	actions,
	onDirtyChange,
	onConfirmChange,
}: ItemDrawerProps) {
	const item = data.view.item;
	// the drawer is a modal dialog: focus moves into it on open, so Escape
	// belongs to the drawer (and not to the host's "leave the main view").
	const rootRef = useRef<HTMLDivElement | null>(null);
	const popRef = useRef<HTMLDivElement | null>(null);
	useEffect(() => {
		rootRef.current?.focus();
	}, []);
	// The drawer reads as an article: everything is display state taken from
	// `item` (the server view). An editor only exists while it is open, so a
	// pushed frame neither overwrites what is being typed nor is hidden by a
	// stale draft.
	const [edit, setEdit] = useState<DrawerEdit | null>(null);
	const [editDraft, setEditDraft] = useState("");
	// the open editor's field, readable from callbacks that outlive a render: a
	// blur that lands right after Enter/Escape must not commit (or re-commit)
	const editRef = useRef<DrawerEdit | null>(null);
	const [pop, setPop] = useState<DrawerPop | null>(null);
	const [popSel, setPopSel] = useState<string[]>([]);
	const [popQuery, setPopQuery] = useState("");
	const [adding, setAdding] = useState<"child" | "link" | null>(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [deleteError, setDeleteError] = useState<string | null>(null);
	const [deleting, setDeleting] = useState(false);
	const deleteTriggerRef = useRef<HTMLButtonElement | null>(null);
	const cancelDeleteRef = useRef<HTMLButtonElement | null>(null);
	const [railOpen, setRailOpen] = useState(false);
	const [wide, setWide] = useState(() =>
		drawerRailOpen(typeof window === "undefined" ? 1440 : window.innerWidth),
	);
	const returnFocusRef = useRef<string | null>(null);
	const [childDraft, setChildDraft] = useState("");
	const [linkType, setLinkType] = useState("related");
	const [linkDraft, setLinkDraft] = useState("");
	const [commentDraft, setCommentDraft] = useState("");
	const [formError, setFormError] = useState<string | null>(null);
	// anything the user has open or half-typed counts as a draft: the scrim must
	// not throw it away. An open delete confirmation is part of it, so a stray
	// scrim click can not close the drawer half-way through the question.
	const dirty =
		formDirty(base, form) || edit !== null || pop !== null || adding !== null || confirmDelete;
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
	// the delete question owns Escape while it is open (the panel's window
	// handler yields to it): Escape cancels the question, not the drawer
	useEffect(() => {
		onConfirmChange?.(confirmDelete);
	}, [confirmDelete, onConfirmChange]);
	useEffect(() => () => onConfirmChange?.(false), [onConfirmChange]);
	useEffect(() => {
		if (!confirmDelete) return;
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			setDeleteError(null);
			setConfirmDelete(false);
			deleteTriggerRef.current?.focus();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmDelete]);

	// the rail is a permanent column on wide screens, a collapsible block below 820px
	useEffect(() => {
		const query = window.matchMedia("(max-width: 820px)");
		const sync = (): void => setWide(drawerRailOpen(window.innerWidth));
		sync();
		query.addEventListener("change", sync);
		return () => query.removeEventListener("change", sync);
	}, []);

	// a click outside the popover (and outside its own trigger) closes it
	useEffect(() => {
		if (pop === null) return;
		const onDown = (event: globalThis.PointerEvent): void => {
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (popRef.current !== null && popRef.current.contains(target)) return;
			if (target.closest("[data-kb-pop-toggle]") !== null) return;
			returnFocusRef.current = pop;
			setPop(null);
		};
		document.addEventListener("pointerdown", onDown, true);
		return () => document.removeEventListener("pointerdown", onDown, true);
	}, [pop]);

	// once an editor closes, focus goes back to the value it was opened from
	useEffect(() => {
		if (edit !== null || pop !== null || returnFocusRef.current === null) return;
		const field = returnFocusRef.current;
		returnFocusRef.current = null;
		rootRef.current?.querySelector<HTMLElement>(`[data-kb-field="${field}"]`)?.focus();
	}, [edit, pop]);

	// the state is derived from the item's labels (`state::*` wins, legacy `status`
	// as fallback); the State chips drive the same `move { list }` RPC a drag does
	const state = statusOfItem(item);
	const stateChips = useMemo(() => {
		const boardNames = data.lists
			.filter((list) => list.kind === "label" && isStateLabel(list.label ?? ""))
			.map((list) => labelName(list.label as string));
		const names = [...new Set([...boardNames, ...DEFAULT_STATE_LABELS.map((label) => labelName(label))])];
		return names.map((name) => {
			const list = data.lists.find((entry) => entry.kind === "label" && entry.label === stateLabel(name));
			return { name, label: stateLabel(name), listId: list?.id ?? `state-${name}` };
		});
	}, [data.lists]);
	const mine = item.assignees.includes(meId);
	const events = useMemo(() => [...data.view.events].reverse(), [data.view.events]);
	const progress = useMemo(
		() => childProgress(data.childItems, data.boardColumns),
		[data.childItems, data.boardColumns],
	);
	const progressPct = progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100);
	const showRailBody = wide || railOpen;
	const dueKind = dueState(item.dueDate, now);
	const dueClass =
		dueKind === "overdue"
			? " due-overdue"
			: dueKind === "today"
				? " due-today"
				: dueKind === "soon"
					? " due-soon"
					: "";
	const railSummary = [
		state.length > 0 ? stateTitle(state) : "",
		item.assignees.length > 0 ? shortActor(item.assignees[0]) : "",
		item.labels.length > 0 ? `${item.labels.length} label${item.labels.length === 1 ? "" : "s"}` : "",
	]
		.filter((part) => part.length > 0)
		.join(" · ");

	const beginEdit = (field: DrawerEdit, value: string): void => {
		setFormError(null);
		setEditDraft(value);
		editRef.current = field;
		setEdit(field);
	};

	const cancelEdit = (): void => {
		setFormError(null);
		returnFocusRef.current = editRef.current;
		editRef.current = null;
		setEdit(null);
	};

	/**
	 * Validate and commit the open inline editor. The patch is computed against
	 * `base` (the last server read), so a single-field edit can never revert a
	 * field someone else changed in the meantime.
	 */
	const commitEdit = (): void => {
		const field = editRef.current;
		if (field === null) return;
		const draft = editDraft;
		if (field === "parent") {
			const raw = draft.trim();
			if (raw.length === 0) {
				setFormError(null);
				returnFocusRef.current = "parent";
				editRef.current = null;
				setEdit(null);
				return;
			}
			const number = Number.parseInt(raw, 10);
			if (!Number.isSafeInteger(number) || number <= 0) {
				setFormError("parent must be an item number");
				return;
			}
			setFormError(null);
			returnFocusRef.current = "parent";
			editRef.current = null;
			setEdit(null);
			actions.setParent(number);
			return;
		}
		const values: ItemFormValues = { ...base };
		values[field] = draft;
		const problem = validateForm(values);
		if (problem !== null) {
			setFormError(problem);
			return;
		}
		setFormError(null);
		returnFocusRef.current = field;
		editRef.current = null;
		setEdit(null);
		actions.setForm(values);
		actions.save(values);
	};

	const openPop = (field: DrawerPop): void => {
		if (pop === field) {
			returnFocusRef.current = field;
			setPop(null);
			return;
		}
		setFormError(null);
		setPopQuery("");
		setPopSel(field === "assignees" ? [...item.assignees] : [...item.labels]);
		setPop(field);
	};

	const closePop = (): void => {
		returnFocusRef.current = pop;
		setPop(null);
	};

	const applyPop = (): void => {
		const field = pop;
		if (field === null) return;
		const current = field === "assignees" ? item.assignees : item.labels;
		const next = [...popSel];
		returnFocusRef.current = field;
		setPop(null);
		if (sameMembers(next, current)) return;
		if (field === "assignees") actions.setAssignees(next);
		else actions.setLabels(next);
	};

	const addChild = (): void => {
		const number = Number.parseInt(childDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("child must be an item number");
			return;
		}
		setFormError(null);
		setChildDraft("");
		setAdding(null);
		actions.addChild(number);
	};

	const addLink = (): void => {
		const number = Number.parseInt(linkDraft.trim(), 10);
		if (!Number.isSafeInteger(number) || number <= 0) {
			setFormError("link target must be an item number");
			return;
		}
		setFormError(null);
		setLinkDraft("");
		setAdding(null);
		actions.link(linkType.trim() || "related", number);
	};

	const submitComment = (): void => {
		const body = commentDraft.trim();
		if (body.length === 0) return;
		setCommentDraft("");
		actions.addComment(body);
	};

	const openDeleteConfirm = (): void => {
		setDeleteError(null);
		// the confirmation is rendered with its Cancel focused (autoFocus)
		setConfirmDelete(true);
	};

	const cancelDeleteConfirm = (): void => {
		setDeleteError(null);
		setConfirmDelete(false);
		deleteTriggerRef.current?.focus();
	};

	const deleteNow = async (): Promise<void> => {
		setDeleting(true);
		const failure = await actions.remove();
		setDeleting(false);
		if (failure === null) return; // the panel closed the drawer and refetched the board
		setDeleteError(failure.error);
	};

	const renderPop = (field: DrawerPop): ReactNode => {
		const pool = field === "assignees" ? assigneePool : labelPool;
		const current = field === "assignees" ? item.assignees : item.labels;
		const query = popQuery.trim();
		// labels: the state labels lead (they are the board's state list), then the
		// rest alphabetically; picking a scoped label drops its same-scope siblings
		const all =
			field === "labels"
				? sortLabels([...new Set([...pool, ...current])])
				: [...new Set([...pool, ...current])];
		const toggle = (list: readonly string[], value: string): string[] =>
			field === "labels" ? toggleScopedValue(list, value) : toggleValue(list, value);
		const options = all.filter((option) =>
			query.length === 0 ? true : option.toLowerCase().includes(query.toLowerCase()),
		);
		const canAdd = query.length > 0 && !all.includes(query);
		const popDirty = !sameMembers(popSel, current);
		return (
			<div
				className="pi-kanban-pop"
				id={`pi-kanban-pop-${field}`}
				role="dialog"
				aria-label={`Edit ${field}`}
				ref={popRef}
				onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
					if (event.key !== "Escape") return;
					event.preventDefault();
					event.stopPropagation();
					closePop();
				}}
			>
				<input
					className="pi-kanban-pop-filter"
					autoFocus
					placeholder="Filter or add…"
					aria-label={`Filter ${field}`}
					list={field === "labels" ? "pi-kanban-label-pool" : undefined}
					value={popQuery}
					onChange={(event: ChangeEvent<HTMLInputElement>) => setPopQuery(event.target.value)}
					onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
						if (event.key === "Enter" && query.length > 0) {
							event.preventDefault();
							setPopSel(toggle(popSel, query));
						}
					}}
				/>
				{options.map((option) => (
					<button
						key={option}
						type="button"
						className="pi-kanban-pop-opt"
						data-tone={field === "labels" ? labelTone(option) : undefined}
						aria-pressed={popSel.includes(option)}
						onClick={() => setPopSel(toggle(popSel, option))}
					>
						<span className="pi-kanban-pop-check" aria-hidden="true">
							{popSel.includes(option) ? "✓" : ""}
						</span>
						{field === "assignees" ? (
							<i className="pi-kanban-avatar" aria-hidden="true">
								{avatarInitial(option)}
							</i>
						) : (
							<i className="dot" data-tone={labelTone(option)} aria-hidden="true" />
						)}
						{field === "assignees" ? shortActor(option) : option}
					</button>
				))}
				{canAdd && (
					<button
						type="button"
						className="pi-kanban-pop-opt"
						aria-pressed={popSel.includes(query)}
						onClick={() => setPopSel(toggle(popSel, query))}
					>
						<span className="pi-kanban-pop-check" aria-hidden="true">
							＋
						</span>
						Add “{query}”
					</button>
				)}
				<div className="pi-kanban-pop-foot">
					<button type="button" className="pi-kanban-btn primary" disabled={busy || !popDirty} onClick={applyPop}>
						Apply
					</button>
					<button type="button" className="pi-kanban-btn" onClick={closePop}>
						Cancel
					</button>
				</div>
				{field === "labels" && (
					<datalist id="pi-kanban-label-pool">
						{pool.map((label) => (
							<option key={label} value={label} />
						))}
					</datalist>
				)}
			</div>
		);
	};

	const editableValue = (
		field: DrawerEdit,
		label: string,
		text: string,
		value: string,
		extra: { title?: string; className?: string; input?: ReactNode } = {},
	): ReactNode =>
		edit === field ? (
			(extra.input ?? null)
		) : (
			<button
				type="button"
				className={`pi-kanban-editable${extra.className ?? ""}`}
				data-kb-field={field}
				title={extra.title ?? `Edit ${label}`}
				aria-label={label}
				onClick={() => beginEdit(field, value)}
			>
				<span>{text}</span>
				<i className="pi-kanban-editable-hint" aria-hidden="true">
					<PencilIcon size={10} />
				</i>
			</button>
		);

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
				<div className="pi-kanban-drawer-crumb">
					<span className="pi-kanban-num">#{item.number}</span>
					<span className="pi-kanban-drawer-project">{item.project}</span>
				</div>
				<button
					type="button"
					className="pi-kanban-btn icon"
					title="Reload from disk"
					aria-label="Reload from disk"
					disabled={busy}
					onClick={() => actions.reload()}
				>
					<ReloadIcon />
				</button>
				<button
					type="button"
					className="pi-kanban-btn icon"
					title="Close (Esc)"
					aria-label="Close"
					onClick={() => actions.close()}
				>
					<CloseIcon />
				</button>
			</div>

			<div className="pi-kanban-drawer-body pi-kanban-detail-body">
				<div className="pi-kanban-article">
					<h2 className="pi-kanban-detail-h">
						{edit === "title" ? (
							<input
								className="pi-kanban-title-input"
								autoFocus
								aria-label="Title"
								value={editDraft}
								placeholder="(untitled)"
								onChange={(event: ChangeEvent<HTMLInputElement>) => setEditDraft(event.target.value)}
								onBlur={commitEdit}
								onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
									if (event.key === "Enter") {
										event.preventDefault();
										commitEdit();
									} else if (event.key === "Escape") {
										event.preventDefault();
										cancelEdit();
									}
								}}
							/>
						) : (
							<button
								type="button"
								className={`pi-kanban-detail-title${item.title.length === 0 ? " empty" : ""}`}
								data-kb-field="title"
								title="Edit title"
								onClick={() => beginEdit("title", item.title)}
							>
								{item.title || "(untitled)"}
							</button>
						)}
						{formError !== null && edit === "title" && <span className="pi-kanban-hint">{formError}</span>}
					</h2>

					<div className="pi-kanban-detail-meta">
						{/* the state picker lives in the rail as State chips; this row keeps
						    claim / close / delete (the mobile bottom action bar) */}
						{mine ? (
							<button
								type="button"
								className="pi-kanban-btn ghost"
								disabled={busy}
								onClick={() => actions.release()}
							>
								Release
							</button>
						) : (
							<button
								type="button"
								className="pi-kanban-btn ghost"
								disabled={busy}
								onClick={() => actions.claim()}
							>
								Claim
							</button>
						)}
						<span className="pi-kanban-grow" />
						{item.archived === true && (
							<span className="pi-kanban-archived" title="closed (archived)">
								closed
							</span>
						)}
						<button
							type="button"
							className="pi-kanban-btn ghost"
							disabled={busy}
							title={
								item.archived === true
									? "Reopen this item (unarchive it)"
									: "Close this item (hide it from the board)"
							}
							onClick={() => actions.setArchived(item.archived !== true)}
						>
							{item.archived === true ? "Reopen" : "Close"}
						</button>
						<button
							type="button"
							className="pi-kanban-btn ghost danger"
							ref={deleteTriggerRef}
							disabled={busy || deleting}
							title="Delete this item for good…"
							onClick={openDeleteConfirm}
						>
							Delete…
						</button>
					</div>

					{confirmDelete && (
						<div className="pi-kanban-confirm" role="alert">
							<span className="pi-kanban-confirm-title">
								Delete #{item.number} “{item.title}” for good?
							</span>
							<p className="pi-kanban-confirm-text">
								The item and its comments are deleted, and every child, link and reference to it
								is cleaned up. This can not be undone.
							</p>
							{item.archived !== true && (
								<p className="pi-kanban-hint">
									Not closed yet — deleting it anyway sends force.
								</p>
							)}
							{deleteError !== null && <p className="pi-kanban-hint">{deleteError}</p>}
							<div className="pi-kanban-row end">
								<button
									type="button"
									className="pi-kanban-btn"
									autoFocus
									ref={cancelDeleteRef}
									onClick={cancelDeleteConfirm}
								>
									Cancel
								</button>
								<button
									type="button"
									className="pi-kanban-btn danger"
									disabled={busy || deleting}
									onClick={() => void deleteNow()}
								>
									{deleting ? "Deleting…" : item.archived === true ? "Delete item" : "Delete anyway"}
								</button>
							</div>
						</div>
					)}

					<div className="pi-kanban-desc">
						{edit === "description" ? (
							<>
								<textarea
									className="pi-kanban-desc-textarea"
									autoFocus
									aria-label="Description"
									value={editDraft}
									placeholder="Add context, acceptance criteria, links… (markdown)"
									onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setEditDraft(event.target.value)}
									onKeyDown={(event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
										if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
											event.preventDefault();
											commitEdit();
										} else if (event.key === "Escape") {
											event.preventDefault();
											cancelEdit();
										}
									}}
								/>
								<div className="pi-kanban-desc-editrow">
									<button type="button" className="pi-kanban-btn primary" disabled={busy} onClick={commitEdit}>
										Save
									</button>
									<button type="button" className="pi-kanban-btn" disabled={busy} onClick={cancelEdit}>
										Cancel
									</button>
									<span className="pi-kanban-muted">Ctrl+Enter saves · Esc cancels</span>
								</div>
							</>
						) : (
							<>
								<div className="pi-kanban-desc-actions">
									<button
										type="button"
										className="pi-kanban-pencil"
										data-kb-field="description"
										title="Edit description"
										aria-label="Edit description"
										onClick={() => beginEdit("description", item.description ?? "")}
									>
										<PencilIcon />
									</button>
								</div>
								{item.description.trim().length === 0 ? (
									<button
										type="button"
										className="pi-kanban-desc-empty"
										onClick={() => beginEdit("description", "")}
									>
										<PencilIcon />
										No description — add one
									</button>
								) : (
									<Markdown text={item.description} />
								)}
							</>
						)}
					</div>

					<div className="pi-kanban-dc-section">
						<span className="pi-kanban-section-title">
							Children
							{progress.total > 0 && (
								<>
									<span className="pi-kanban-progress" title={`${progress.done}/${progress.total} done`}>
										<i style={{ width: `${progressPct}%` }} />
									</span>
									<span className="pi-kanban-muted">
										{progress.done}/{progress.total}
									</span>
								</>
							)}
						</span>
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
											className="pi-kanban-btn ghost danger"
											title="Remove the parent link"
											disabled={busy}
											onClick={() => actions.removeChild(child.number)}
										>
											✕
										</button>
									</div>
								))}
							</div>
						)}
						{adding === "child" ? (
							<div className="pi-kanban-composer-row">
								<input
									className="pi-kanban-input"
									autoFocus
									value={childDraft}
									placeholder="item # to adopt"
									aria-label="Child item number"
									size={10}
									inputMode="numeric"
									onChange={(event: ChangeEvent<HTMLInputElement>) => setChildDraft(event.target.value)}
									onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
										if (event.key === "Enter") {
											event.preventDefault();
											addChild();
										} else if (event.key === "Escape") {
											event.preventDefault();
											setFormError(null);
											setAdding(null);
										}
									}}
								/>
								<button type="button" className="pi-kanban-btn" disabled={busy} onClick={addChild}>
									Add child
								</button>
								<button
									type="button"
									className="pi-kanban-btn ghost"
									onClick={() => {
										setFormError(null);
										setAdding(null);
									}}
								>
									Cancel
								</button>
								{formError !== null && <span className="pi-kanban-hint">{formError}</span>}
							</div>
						) : (
							<button
								type="button"
								className="pi-kanban-btn ghost"
								onClick={() => {
									setFormError(null);
									setAdding("child");
								}}
							>
								+ Add child
							</button>
						)}
					</div>

					<div className="pi-kanban-dc-section">
						<span className="pi-kanban-section-title">Links</span>
						{item.links.length === 0 ? (
							<span className="pi-kanban-muted">No linked items.</span>
						) : (
							<div className="pi-kanban-list">
								{item.links.map((link) => (
									<div className="pi-kanban-list-row" key={`${link.type}:${link.item}`}>
										<span className="pi-kanban-label plain" data-tone="dim">
											{link.type}
										</span>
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
											className="pi-kanban-btn ghost danger"
											title="Remove this link"
											disabled={busy}
											onClick={() => actions.unlink(link.type, link.item)}
										>
											✕
										</button>
									</div>
								))}
							</div>
						)}
						{adding === "link" ? (
							<div className="pi-kanban-composer-row">
								<input
									className="pi-kanban-input"
									value={linkType}
									title="Link type (related, blocks, dup…)"
									aria-label="Link type"
									size={7}
									onChange={(event: ChangeEvent<HTMLInputElement>) => setLinkType(event.target.value)}
								/>
								<input
									className="pi-kanban-input"
									autoFocus
									value={linkDraft}
									placeholder="item #"
									aria-label="Linked item number"
									size={7}
									inputMode="numeric"
									onChange={(event: ChangeEvent<HTMLInputElement>) => setLinkDraft(event.target.value)}
									onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
										if (event.key === "Enter") {
											event.preventDefault();
											addLink();
										} else if (event.key === "Escape") {
											event.preventDefault();
											setFormError(null);
											setAdding(null);
										}
									}}
								/>
								<button type="button" className="pi-kanban-btn" disabled={busy} onClick={addLink}>
									Link
								</button>
								<button
									type="button"
									className="pi-kanban-btn ghost"
									onClick={() => {
										setFormError(null);
										setAdding(null);
									}}
								>
									Cancel
								</button>
								{formError !== null && <span className="pi-kanban-hint">{formError}</span>}
							</div>
						) : (
							<button
								type="button"
								className="pi-kanban-btn ghost"
								onClick={() => {
									setFormError(null);
									setAdding("link");
								}}
							>
								+ Link
							</button>
						)}
					</div>

					<div className="pi-kanban-dc-section">
						<span className="pi-kanban-section-title">
							Comments
							<span className="pi-kanban-col-count">{item.comments}</span>
						</span>
						{data.view.comments.length === 0 ? (
							<span className="pi-kanban-comment-empty">No comments yet.</span>
						) : (
							<div className="pi-kanban-list">
								{data.view.comments.map((comment, index) => (
									<div className="pi-kanban-comment" key={`${comment.ts}-${index}`}>
										<i
											className={`pi-kanban-avatar lg${comment.actor.id === meId ? " mine" : ""}`}
											title={comment.actor.id}
											aria-hidden="true"
										>
											{avatarInitial(comment.actor.id)}
										</i>
										<div className="pi-kanban-comment-main">
											<div className="pi-kanban-comment-head">
												<span className="pi-kanban-comment-actor" title={comment.actor.id}>
													{comment.actor.name}
												</span>
												<span title={isoDateTime(comment.ts)}>{formatAgo(comment.ts, now)}</span>
											</div>
											<div className="pi-kanban-comment-body">
												<Markdown text={comment.body} />
											</div>
										</div>
									</div>
								))}
							</div>
						)}
						<div className="pi-kanban-composer">
							<textarea
								className="pi-kanban-textarea"
								value={commentDraft}
								aria-label="Comment"
								placeholder="Write a comment… (Ctrl+Enter)"
								enterKeyHint="enter"
								onFocus={(event) => {
									// the mobile keyboard + the fixed bottom bar both eat into the
									// thread: bring the composer back into view once the sheet settles
									const node = event.currentTarget;
									window.setTimeout(() => node.scrollIntoView({ block: "center", behavior: "smooth" }), 260);
								}}
								onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setCommentDraft(event.target.value)}
								onKeyDown={(event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
									if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
										event.preventDefault();
										submitComment();
									}
								}}
							/>
							<div className="pi-kanban-composer-row">
								<button
									type="button"
									className="pi-kanban-btn primary"
									disabled={busy || commentDraft.trim().length === 0}
									onClick={submitComment}
								>
									{busy ? "Commenting…" : "Comment"}
								</button>
								<span className="pi-kanban-muted">Ctrl+Enter sends</span>
							</div>
						</div>
					</div>

					<details className="pi-kanban-details pi-kanban-dc-section">
						<summary>
							History
							<span className="pi-kanban-muted">{events.length}</span>
						</summary>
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
					</details>
				</div>

				<div className="pi-kanban-rail">
					<button
						type="button"
						className="pi-kanban-rail-summary"
						aria-expanded={showRailBody}
						onClick={() => setRailOpen((open) => !open)}
					>
						Properties
						<span className="pi-kanban-muted">{railSummary}</span>
					</button>
					{showRailBody && (
						<div className="pi-kanban-rail-body">
							<div className="pi-kanban-rail-group">
								<div className="pi-kanban-rail-head">
									<span className="pi-kanban-rail-label">State</span>
								</div>
								<div className="pi-kanban-state-chips" role="group" aria-label="State">
									{stateChips.map((chip) => (
										<button
											key={chip.name}
											type="button"
											className="pi-kanban-state-chip"
											aria-pressed={state === chip.name}
											disabled={busy || state === chip.name}
											title={
												state === chip.name
													? `${chip.label} — current state`
													: `Move to ${chip.label}`
											}
											onClick={() => actions.moveToList(chip.listId)}
										>
											<i
												className="pi-kanban-col-dot"
												data-tone={labelTone(chip.label)}
												aria-hidden="true"
											/>
											{stateTitle(chip.name)}
										</button>
									))}
								</div>
							</div>
							<div className="pi-kanban-rail-group">
								<div className="pi-kanban-rail-head">
									<span className="pi-kanban-rail-label">Assignees</span>
									<button
										type="button"
										className="pi-kanban-rail-edit"
										data-kb-field="assignees"
										data-kb-pop-toggle="assignees"
										aria-label="Edit assignees"
										aria-haspopup="dialog"
										aria-controls={pop === "assignees" ? "pi-kanban-pop-assignees" : undefined}
										aria-expanded={pop === "assignees"}
										title="Edit assignees"
										onClick={() => openPop("assignees")}
									>
										<PencilIcon size={10} />
									</button>
								</div>
								<div className="pi-kanban-chiplist">
									{item.assignees.map((assignee) => (
										<button
											key={assignee}
											type="button"
											className={`pi-kanban-chip-btn${assignee === meId ? " mine" : ""}`}
											data-kb-pop-toggle="assignees"
											title={`${assignee} — edit assignees`}
											aria-haspopup="dialog"
											aria-controls={pop === "assignees" ? "pi-kanban-pop-assignees" : undefined}
											onClick={() => openPop("assignees")}
										>
											<i className="pi-kanban-avatar" aria-hidden="true">
												{avatarInitial(assignee)}
											</i>
											{shortActor(assignee)}
										</button>
									))}
									{item.assignees.length === 0 && (
										<button
											type="button"
											className="pi-kanban-editable empty"
											data-kb-pop-toggle="assignees"
											aria-label="Assignees"
											title="Edit assignees"
											aria-haspopup="dialog"
											aria-controls={pop === "assignees" ? "pi-kanban-pop-assignees" : undefined}
											onClick={() => openPop("assignees")}
										>
											<span>—</span>
										</button>
									)}
								</div>
								{pop === "assignees" && renderPop("assignees")}
							</div>

							<div className="pi-kanban-rail-group">
								<div className="pi-kanban-rail-head">
									<span className="pi-kanban-rail-label">Labels</span>
									<button
										type="button"
										className="pi-kanban-rail-edit"
										data-kb-field="labels"
										data-kb-pop-toggle="labels"
										aria-label="Edit labels"
										aria-haspopup="dialog"
										aria-controls={pop === "labels" ? "pi-kanban-pop-labels" : undefined}
										aria-expanded={pop === "labels"}
										title="Edit labels"
										onClick={() => openPop("labels")}
									>
										<PencilIcon size={10} />
									</button>
								</div>
								<div className="pi-kanban-chiplist">
									{item.labels.map((label) => (
										<button
											key={label}
											type="button"
											className={labelChipClass("pi-kanban-chip-btn", label)}
											data-tone={labelTone(label)}
											data-kb-pop-toggle="labels"
											title={`${label} — edit labels`}
											aria-haspopup="dialog"
											aria-controls={pop === "labels" ? "pi-kanban-pop-labels" : undefined}
											onClick={() => openPop("labels")}
										>
											<LabelChipBody label={label} />
										</button>
									))}
									{item.labels.length === 0 && (
										<button
											type="button"
											className="pi-kanban-editable empty"
											data-kb-pop-toggle="labels"
											aria-label="Labels"
											title="Edit labels"
											aria-haspopup="dialog"
											aria-controls={pop === "labels" ? "pi-kanban-pop-labels" : undefined}
											onClick={() => openPop("labels")}
										>
											<span>—</span>
										</button>
									)}
								</div>
								{pop === "labels" && renderPop("labels")}
							</div>

							<div className="pi-kanban-rail-group">
								<div className="pi-kanban-rail-head">
									<span className="pi-kanban-rail-label">Fields</span>
								</div>
								<div className="pi-kanban-rail-rows">
									<span className="pi-kanban-rail-key">Weight</span>
									{editableValue(
										"weight",
										"Weight",
										item.weight === undefined ? "—" : String(item.weight),
										item.weight === undefined ? "" : String(item.weight),
										{
											className: item.weight === undefined ? " empty" : "",
											input: (
												<input
													className="pi-kanban-inline-input"
													autoFocus
													inputMode="decimal"
													aria-label="Weight"
													value={editDraft}
													placeholder="—"
													onChange={(event: ChangeEvent<HTMLInputElement>) => setEditDraft(event.target.value)}
													onBlur={commitEdit}
													onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
														if (event.key === "Enter") {
															event.preventDefault();
															commitEdit();
														} else if (event.key === "Escape") {
															event.preventDefault();
															cancelEdit();
														}
													}}
												/>
											),
										},
									)}
									<span className="pi-kanban-rail-key">Start</span>
									{editableValue("startDate", "Start", item.startDate ?? "—", item.startDate ?? "", {
										className: (item.startDate ?? "").length === 0 ? " empty" : "",
										input: (
											<input
												className="pi-kanban-inline-input"
												autoFocus
												type="date"
												aria-label="Start date"
												value={editDraft}
												onChange={(event: ChangeEvent<HTMLInputElement>) => setEditDraft(event.target.value)}
												onBlur={commitEdit}
												onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
													if (event.key === "Enter") {
														event.preventDefault();
														commitEdit();
													} else if (event.key === "Escape") {
														event.preventDefault();
														cancelEdit();
													}
												}}
											/>
										),
									})}
									<span className="pi-kanban-rail-key">Due</span>
									{editableValue("dueDate", "Due", dueLabel(item.dueDate, now), item.dueDate ?? "", {
										className: dueClass,
										title:
											item.dueDate === undefined
												? "Edit the due date"
												: `Edit the due date (${item.dueDate})`,
										input: (
											<input
												className="pi-kanban-inline-input"
												autoFocus
												type="date"
												aria-label="Due date"
												value={editDraft}
												onChange={(event: ChangeEvent<HTMLInputElement>) => setEditDraft(event.target.value)}
												onBlur={commitEdit}
												onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
													if (event.key === "Enter") {
														event.preventDefault();
														commitEdit();
													} else if (event.key === "Escape") {
														event.preventDefault();
														cancelEdit();
													}
												}}
											/>
										),
									})}
									<span className="pi-kanban-rail-key">Parent</span>
									{edit === "parent" ? (
										<input
											className="pi-kanban-inline-input"
											autoFocus
											inputMode="numeric"
											aria-label="Parent item number"
											placeholder="item #"
											value={editDraft}
											onChange={(event: ChangeEvent<HTMLInputElement>) => setEditDraft(event.target.value)}
											onBlur={commitEdit}
											onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
												if (event.key === "Enter") {
													event.preventDefault();
													commitEdit();
												} else if (event.key === "Escape") {
													event.preventDefault();
													cancelEdit();
												}
											}}
										/>
									) : data.parentItem !== null ? (
										<div className="pi-kanban-composer-row">
											<button
												type="button"
												className="pi-kanban-editable"
												data-kb-field="parent"
												title="Open the parent item"
												onClick={() => actions.openItem(item.project, data.parentItem!.number)}
											>
												<span>
													#{data.parentItem.number} {data.parentItem.title || "(untitled)"}
												</span>
											</button>
											<button
												type="button"
												className="pi-kanban-btn ghost danger"
												title="Clear the parent"
												disabled={busy}
												onClick={() => actions.setParent(null)}
											>
												✕
											</button>
										</div>
									) : (
										<button
											type="button"
											className="pi-kanban-editable empty"
											data-kb-field="parent"
											aria-label="Parent"
											title="Set a parent item"
											onClick={() => beginEdit("parent", "")}
										>
											<span>—</span>
											<i className="pi-kanban-editable-hint" aria-hidden="true">
												<PencilIcon size={10} />
											</i>
										</button>
									)}
								</div>
								{formError !== null && edit !== null && edit !== "description" && edit !== "title" && (
									<span className="pi-kanban-hint">{formError}</span>
								)}
							</div>

							<div className="pi-kanban-rail-foot">
								<div title={isoDateTime(item.updatedAt)}>
									rev {item.rev} · updated {formatAgo(item.updatedAt, now)} by {item.updatedBy.name}
								</div>
								<div title={isoDateTime(item.createdAt)}>
									created {formatAgo(item.createdAt, now)} by {item.createdBy.name}
								</div>
							</div>
						</div>
					)}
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

interface EmptyStateProps {
	icon: ReactNode;
	title: string;
	children?: ReactNode;
	action?: ReactNode;
}

/** The four empty screens (no projects / unknown project / no items / filtered out). */
function EmptyState({ icon, title, children, action }: EmptyStateProps) {
	return (
		<div className="pi-kanban-empty">
			<span className="pi-kanban-empty-icon" aria-hidden="true">
				{icon}
			</span>
			<h3>{title}</h3>
			{children}
			{action !== undefined && <div className="pi-kanban-row">{action}</div>}
		</div>
	);
}

/** Five skeleton columns for the first board load (cards ≈ real card height). */
function BoardSkeleton() {
	return (
		<div className="pi-kanban-board" data-kanban-loading="" aria-hidden="true">
			{[0, 1, 2, 3, 4].map((column) => (
				<div className="pi-kanban-col" key={column}>
					<div className="pi-kanban-col-head">
						<i className="pi-kanban-col-dot" data-tone="dim" />
						<span className="pi-kanban-skel" style={{ width: 64, height: 10 }} />
					</div>
					<div className="pi-kanban-col-items">
						{[0, 1, 2].map((card) => (
							<div className="pi-kanban-card pi-kanban-card-skel" key={card}>
								<span className="pi-kanban-skel" style={{ width: 36, height: 9 }} />
								<span className="pi-kanban-skel" style={{ width: "85%", height: 11 }} />
								<span className="pi-kanban-skel" style={{ width: "55%", height: 9 }} />
							</div>
						))}
					</div>
				</div>
			))}
		</div>
	);
}

/**
 * Swallow the one `click` a touch gesture still emits when the finger lifts
 * over whatever now sits at that point — the move sheet's rows are mounted
 * under a resting finger, and the lift would otherwise "click" one of them and
 * silently move (or delete) the item.
 *
 * The guard is armed on release and disarms itself on the first click, after
 * 600ms, or — the important part — as soon as a NEW touch starts, so a real tap
 * right after the sheet opens is never eaten. It listens in the capture phase,
 * before React's root handler can see the event.
 */
function swallowLiftClick(): void {
	let timer = 0;
	function disarm(): void {
		window.removeEventListener("click", swallow, true);
		window.removeEventListener("pointerdown", disarm, true);
		window.removeEventListener("touchstart", disarm, true);
		if (timer !== 0) window.clearTimeout(timer);
		timer = 0;
	}
	function swallow(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		disarm();
	}
	timer = window.setTimeout(disarm, 600);
	window.addEventListener("click", swallow, true);
	window.addEventListener("pointerdown", disarm, true);
	window.addEventListener("touchstart", disarm, true);
}

/** A CSS media query as a boolean (the mobile board layout is the only user). */
function useMediaQuery(query: string): boolean {
	const [matches, setMatches] = useState<boolean>(() =>
		typeof window === "undefined" ? false : window.matchMedia(query).matches,
	);
	useEffect(() => {
		const list = window.matchMedia(query);
		const sync = (): void => setMatches(list.matches);
		sync();
		list.addEventListener("change", sync);
		return () => list.removeEventListener("change", sync);
	}, [query]);
	return matches;
}

function KanbanPanel({ plugin, host }: SlotProps) {
	// "" = All projects (the default view); otherwise the selected project id.
	const [selected, setSelected] = useState<string>("");
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [assigneeFilter, setAssigneeFilter] = useState("");
	const [labelFilter, setLabelFilter] = useState("");
	// List Options (`Show Open list` / `Show Closed list`): a project view PERSISTS
	// them to the project's board config (`project_update { patch: { board } }`),
	// the global overview has no board of its own — there the Closed list falls
	// back to a local `filter.includeArchived` toggle. Neither is a BoardFilter:
	// they are not part of the query text, not counted and `Clear` leaves them be.
	const [showClosedLocal, setShowClosedLocal] = useState(false);
	const [listMenuOpen, setListMenuOpen] = useState(false);
	const [payload, setPayload] = useState<BoardPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState<DetailTarget>(null);
	// the card `Delete…` asks through a modal; the drawer asks inline
	const [cardDelete, setCardDelete] = useState<KanbanItemView | null>(null);
	const [cardDeleteError, setCardDeleteError] = useState<string | null>(null);
	// an open delete confirmation inside the drawer owns Escape (not the drawer)
	const [confirmInDrawer, setConfirmInDrawer] = useState(false);
	// the open drawer reports whether it holds unsaved edits: clicking the scrim
	// must not silently throw them away
	const [draftDirty, setDraftDirty] = useState(false);
	/** state + labels preselected by a list header `+` (a state/label list) */
	const [newItemPreset, setNewItemPreset] = useState<{ state: string; labels: string[] }>({
		state: DEFAULT_STATE,
		labels: [],
	});
	const [itemData, setItemData] = useState<ItemPayload | null>(null);
	const [itemError, setItemError] = useState<string | null>(null);
	const [form, setForm] = useState<ItemFormValues | null>(null);
	const [base, setBase] = useState<ItemFormValues | null>(null);
	const [drag, setDrag] = useState<DragState | null>(null);
	const [now, setNow] = useState(() => Date.now());
	// --- mobile board (≤820px) --------------------------------------------
	const mobile = useMediaQuery(MOBILE_QUERY);
	/** the column the column strip highlights (follows a swipe, set by a tab tap) */
	const [activeColumn, setActiveColumn] = useState(0);
	/** the move sheet: which item it is asking about */
	const [sheet, setSheet] = useState<{ project: string; number: number } | null>(null);
	/** the filters sheet (the toolbar's row 2 shown as a bottom sheet) */
	const [filtersOpen, setFiltersOpen] = useState(false);

	const boardRef = useRef<HTMLDivElement | null>(null);
	const listMenuRef = useRef<HTMLSpanElement | null>(null);
	const listMenuBtnRef = useRef<HTMLButtonElement | null>(null);
	const sheetRef = useRef<HTMLDivElement | null>(null);
	const navRef = useRef<HTMLDivElement | null>(null);
	const filtersRef = useRef<HTMLDivElement | null>(null);
	const filterBtnRef = useRef<HTMLButtonElement | null>(null);
	/** rAF handle of the board's scroll handler (one state update per frame) */
	const scrollFrameRef = useRef(0);
	/** the `⋮` button that opened the move sheet: focus goes back there on close */
	const sheetTriggerRef = useRef<HTMLElement | null>(null);
	/** cancel handle of the running long-press (a touch drag replacement) */
	const pressCancelRef = useRef<(() => void) | null>(null);
	/** timestamp of the last long press: the click it still emits must be swallowed */
	const longPressAtRef = useRef(0);
	const genRef = useRef(0);
	const lastPushRef = useRef(0);
	const dragRef = useRef<DragState | null>(null);
	const lastDragEndRef = useRef(0);
	const payloadRef = useRef<BoardPayload | null>(null);
	const detailRef = useRef<DetailTarget>(null);
	/** `project#number` of a delete that is in flight: a pushed frame reloading it
	 * must close the drawer without a second "is gone" toast. */
	const deletingRef = useRef<string | null>(null);
	const hostRef = useRef(host);
	hostRef.current = host;
	payloadRef.current = payload;
	detailRef.current = detail;

	// --- debounced search + a 30s clock for relative times ------------------

	useEffect(() => {
		const timer = setTimeout(() => setQ(normalizeQuery(search)), SEARCH_DEBOUNCE_MS);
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
					// a `conflict` carries the on-disk item (`current`) and the fields that
					// moved: the delete confirmation uses it to refresh its snapshot so a
					// retry is not stuck on the rev that just failed
					const current = isRecord(raw.current) ? (raw.current as unknown as KanbanItemView) : undefined;
					return {
						ok: false,
						code: typeof raw.code === "string" ? raw.code : "rpc-failed",
						error: typeof raw.error === "string" ? raw.error : `${method} failed`,
						...(current === undefined ? {} : { current }),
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
		// the global overview has no board config of its own: its Closed list entry
		// falls back to `includeArchived` (a project view shows the Closed list)
		if (showClosedLocal && selected.length === 0) filter.includeArchived = true;
		if (Object.keys(filter).length > 0) params.filter = filter;
		return params;
	}, [selected, q, assigneeFilter, labelFilter, showClosedLocal]);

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
		if (showClosedLocal && selected.length === 0) query.includeArchived = "1";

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
	}, [selected, q, assigneeFilter, labelFilter, showClosedLocal, plugin, fetchBoard]);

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
				// the item was deleted (here or somewhere else): the drawer must not keep
				// showing stale data — close it and say what happened
				if (reply.code === "not-found") {
					const key = itemKeyOf(target.project, target.number);
					const current = detailRef.current;
					if (
						current !== null &&
						current.kind === "item" &&
						current.project === target.project &&
						current.number === target.number
					) {
						setDetail(null);
						if (deletingRef.current !== key) {
							hostRef.current.toast(`${key} is gone — it was deleted`, "info");
						}
					}
					return;
				}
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
		async (
			item: KanbanItemView,
			plan: { list?: string; status?: string; order?: number },
		): Promise<boolean> => {
			const params: Record<string, unknown> = {
				project: item.project,
				number: item.number,
				expectedRev: item.rev,
			};
			// the RPC takes a board LIST (or the legacy state `status` alias) — never both
			if (plan.list !== undefined) params.list = plan.list;
			else if (plan.status !== undefined) params.status = plan.status;
			else return false;
			if (plan.order !== undefined) params.order = plan.order;
			const reply = await run("move", params, { conflictReload: true });
			return reply !== null;
		},
		[run],
	);

	/**
	 * The List Options write: a project view persists the board config (so the
	 * next load, another browser and the CLI agree — `projects.json` is watched,
	 * so the SSE stream pushes the new frame by itself), the global overview has
	 * no board to write and toggles its local closed fallback.
	 */
	const setClosedList = useCallback(
		(next: boolean): void => {
			if (selected.length > 0) {
				void run("project_update", { project: selected, patch: { board: { showClosedList: next } } });
				return;
			}
			setShowClosedLocal(next);
		},
		[run, selected],
	);
	const setOpenList = useCallback(
		(next: boolean): void => {
			if (selected.length === 0) return;
			void run("project_update", { project: selected, patch: { board: { showOpenList: next } } });
		},
		[run, selected],
	);

	/**
	 * Delete an item for good through the `delete` RPC. A closed item goes as it
	 * is; anything else sends `force: true` (the confirmations say so first).
	 * Returns the failure to render inline, or null when the item is gone — then
	 * the board is refetched and a drawer showing that item closes.
	 */
	const performDelete = useCallback(
		async (item: KanbanItemView): Promise<RpcFailure | null> => {
			const key = itemKeyOf(item.project, item.number);
			const params: Record<string, unknown> = {
				project: item.project,
				number: item.number,
				expectedRev: item.rev,
			};
			if (item.archived !== true) params.force = true;
			deletingRef.current = key;
			setBusy(true);
			const reply = await call("delete", params);
			setBusy(false);
			if (reply.ok !== true) {
				deletingRef.current = null;
				reportFailure("delete", reply, { conflictReload: true });
				return reply;
			}
			const current = detailRef.current;
			if (
				current !== null &&
				current.kind === "item" &&
				current.project === item.project &&
				current.number === item.number
			) {
				setDetail(null);
			}
			setCardDelete(null);
			setCardDeleteError(null);
			setNotice(null);
			void fetchBoard(genRef.current);
			hostRef.current.toast(`Deleted ${key}`, "success");
			deletingRef.current = null;
			return null;
		},
		[call, fetchBoard, reportFailure],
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
			if (column === undefined) {
				const text = `no list "${dropTarget.column}" on this board`;
				setNotice(text);
				hostRef.current.toast(text, "error");
				return;
			}
			const columnItems = column.items.map((entry) => ({
				project: entry.project,
				number: entry.number,
				status: entry.status,
				order: entry.order,
			}));
			const plan = planListMove({
				scope: view.scope,
				item: {
					project: item.project,
					number: item.number,
					status: item.status,
					order: item.order,
					labels: item.labels,
					...(item.archived === true ? { archived: true } : {}),
				},
				targetList: column,
				index: dropTarget.index,
				columnItems,
			});
			if (!plan.ok) {
				setNotice(plan.error);
				hostRef.current.toast(plan.error, "error");
				return;
			}
			if (plan.noop) return;
			void performMove(item, {
				list: column.id,
				...(plan.order === undefined ? {} : { order: plan.order }),
			});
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

	/**
	 * A finger has no drag: the browser cancels `pointermove` on a touch
	 * pointer (and the board needs the horizontal pan for its own swipe), so a
	 * press that rests on a card for 450ms and is then released opens the move
	 * sheet. Desktop/pen drag is untouched.
	 *
	 * The sheet opens on the RELEASE, never on a timer while the finger is still
	 * down: a row mounted under a resting finger would receive the click the
	 * browser emits when that finger lifts (measured: it moved the item two
	 * columns over and closed the sheet). The 450ms timer only arms the press;
	 * `pointerup` opens it, and the lift's own click is swallowed.
	 */
	const startLongPress = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>, item: KanbanItemView): void => {
			pressCancelRef.current?.();
			const startX = event.clientX;
			const startY = event.clientY;
			let timer = 0;
			/** the press has been held long enough: it opens on release now */
			let armed = false;
			const abort = (): void => {
				if (timer !== 0) window.clearTimeout(timer);
				timer = 0;
				armed = false;
				window.removeEventListener("pointerup", onUp);
				window.removeEventListener("pointercancel", onCancel);
				window.removeEventListener("pointermove", slop);
				pressCancelRef.current = null;
			};
			const slop = (move: PointerEvent): void => {
				if (
					Math.abs(move.clientX - startX) > LONG_PRESS_SLOP_PX ||
					Math.abs(move.clientY - startY) > LONG_PRESS_SLOP_PX
				) {
					abort();
				}
			};
			const open = (): void => {
				abort();
				longPressAtRef.current = Date.now();
				// the click this lift still emits must not land on a sheet row
				swallowLiftClick();
				if (typeof navigator.vibrate === "function") navigator.vibrate(8);
				sheetTriggerRef.current = null;
				setSheet({ project: item.project, number: item.number });
			};
			function onUp(): void {
				if (armed) open();
				else abort();
			}
			function onCancel(): void {
				abort();
			}
			pressCancelRef.current = abort;
			window.addEventListener("pointerup", onUp);
			window.addEventListener("pointercancel", onCancel);
			window.addEventListener("pointermove", slop);
			timer = window.setTimeout(() => {
				timer = 0;
				armed = true;
				if (typeof navigator.vibrate === "function") navigator.vibrate(8);
			}, LONG_PRESS_MS);
		},
		[],
	);

	const beginDrag = useCallback(
		(event: ReactPointerEvent<HTMLDivElement>, item: KanbanItemView): void => {
			if (event.button !== 0) return;
			// a touch screen gets the move sheet, never the pointer drag
			if (event.pointerType === "touch") {
				startLongPress(event, item);
				return;
			}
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
		},
		[startLongPress],
	);

	// --- keyboard: h / l move the focused card between LISTS --------------

	const moveByColumn = useCallback(
		(item: KanbanItemView, delta: number): void => {
			const view = payloadRef.current;
			if (view === null) return;
			const columns = view.board.columns.filter((column) => column.id !== "unknown");
			if (columns.length === 0) return;
			// the list the card is IN: its state list when the board renders one (the
			// Open list holds every open item, so it is only the fallback)
			let currentIndex = columns.findIndex((column) => column.kind === "label" && itemInList(item, column));
			if (currentIndex < 0) currentIndex = columns.findIndex((column) => itemInList(item, column));
			const nextIndex = Math.max(0, Math.min(columns.length - 1, (currentIndex < 0 ? 0 : currentIndex) + delta));
			const target = columns[nextIndex];
			if (target === undefined || nextIndex === currentIndex) return;
			const plan = listDropPlan(columns, target.id, item);
			if (plan === null) {
				setNotice(`no list "${target.id}" on this board`);
				return;
			}
			if (plan.noop) return;
			const key = itemKeyOf(item.project, item.number);
			const card = boardRef.current?.querySelector<HTMLElement>(`[data-kanban-card="${key}"]`);
			const hadFocus = card !== null && card !== undefined && document.activeElement === card;
			void performMove(item, { list: target.id }).then(() => {
				if (!hadFocus) return;
				// the card re-renders inside the target list: keep keyboard focus on it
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

	/** A click right after a drag — or right after the long press that opened the
	 * move sheet — is the tail of that gesture, not an open request. */
	const openFromBoard = useCallback((project: string, number: number): void => {
		if (Date.now() - lastDragEndRef.current < 400) return;
		if (Date.now() - longPressAtRef.current < 600) return;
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
				moveToList: () => {},
				setAssignees: () => {},
				setLabels: () => {},
				setParent: () => {},
				addChild: () => {},
				removeChild: () => {},
				addComment: () => {},
				link: () => {},
				unlink: () => {},
				setArchived: () => {},
				remove: async () => null,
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
			save: (values) => {
				// `values` lets an inline editor commit the whole form it just built;
				// without it the panel's current draft is saved
				const current = values ?? form;
				if (current === null || base === null) return;
				const problem = validateForm(current);
				if (problem !== null) {
					setNotice(problem);
					return;
				}
				const patch = patchFromForm(base, current);
				if (Object.keys(patch).length === 0) return;
				void run("update", { ...target, patch, expectedRev: item.rev }, { conflictReload: true });
			},
			moveToList: (listId) => {
				void performMove(item, { list: listId });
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
			remove: () => performDelete(item),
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
	}, [base, fetchBoard, form, itemData, loadItem, openItem, performDelete, performMove, run]);

	// --- escape closes the drawer ----------------------------------------
	//
	// The drawer is `role="dialog" aria-modal="true"`, so the host's Escape
	// (`escapeIsFree` yields to `[aria-modal="true"]`) does NOT leave the kanban
	// main view while a drawer is open — this handler owns that key press and
	// closes only the drawer. Escape inside a text field is left alone: an inline
	// editor cancels itself and returns focus (and a popover closes itself), the
	// same rule the host applies to its inputs. Both the event target and the
	// focused element are checked, because an editor that unmounts itself while
	// handling Escape (the inline title / weight editors do) drops focus to
	// <body> before this window listener runs.
	//
	// Priority: an open delete question wins over the drawer. The card's modal
	// (role=dialog aria-modal) is closed first; a confirmation inside the drawer
	// cancels itself (the drawer reports it through `confirmInDrawer`, and its own
	// listener cancels the question) — Escape never closes a drawer that is asking.
	useEffect(() => {
		if (detail === null && cardDelete === null) return;
		const onKeyDown = (event: KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			if (cardDelete !== null) {
				event.preventDefault();
				setCardDelete(null);
				setCardDeleteError(null);
				return;
			}
			if (confirmInDrawer) return;
			const inField = (node: unknown): boolean =>
				node instanceof HTMLElement &&
				(node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT");
			if (inField(event.target) || inField(document.activeElement)) return;
			setDetail(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [detail, cardDelete, confirmInDrawer]);

	// the List Options menu: a click outside (or Escape) closes it and hands focus
	// back to the `⋯` button that opened it
	useEffect(() => {
		if (!listMenuOpen) return;
		const onDown = (event: globalThis.PointerEvent): void => {
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (listMenuRef.current !== null && listMenuRef.current.contains(target)) return;
			setListMenuOpen(false);
		};
		const onKeyDown = (event: globalThis.KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setListMenuOpen(false);
			listMenuBtnRef.current?.focus();
		};
		document.addEventListener("pointerdown", onDown, true);
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			document.removeEventListener("pointerdown", onDown, true);
			window.removeEventListener("keydown", onKeyDown, true);
		};
	}, [listMenuOpen]);

	// --- render -----------------------------------------------------------

	const meId = payload?.actor.id ?? "";
	const projects = payload?.projects ?? [];
	// the List Options of the board on screen (a project view reads its board
	// config, the global overview the union of every project's)
	const listOptions: BoardListOptions = listOptionsOf(payload);
	const globalView = selected.length === 0;
	/** the Closed list is showing (or, in the global view, the local fallback is on) */
	const closedShown = listOptions.showClosedList || (globalView && showClosedLocal);
	// The Closed-list entry points. A project view really opens its Closed list
	// (`project_update { patch: { board: { showClosedList } } }`); the global view
	// has no board of its own, so there it toggles the local `includeArchived`
	// fallback — the wording says so instead of promising a Closed column.
	const closedActionLabel = globalView ? "Show closed items" : "Show Closed list";
	const closedActionTitle = globalView
		? "Global view: shows closed items in every list — select a project to use its Closed list"
		: "Show the Closed list";
	const filters = useMemo<BoardFilters>(
		() => ({ q, assignee: assigneeFilter, label: labelFilter }),
		[q, assigneeFilter, labelFilter],
	);
	const activeFilters = activeFilterCount(filters);
	// the label filter select: state labels first, then the rest
	const sortedLabelPool = useMemo(() => sortLabels(payload?.labels ?? []), [payload]);
	const stateLabelOptions = sortedLabelPool.filter((label) => isStateLabel(label));
	const plainLabelOptions = sortedLabelPool.filter((label) => !isStateLabel(label));
	// no new timer: the 30 s clock above re-renders, `lastPushRef` is the last
	// frame (SSE or RPC) that reached the board
	const stale = payload !== null && now - lastPushRef.current > STALE_AFTER_MS;
	const liveState = error !== null ? "err" : stale ? "stale" : "live";
	const liveLabel = liveState === "err" ? "offline" : liveState === "stale" ? "reconnecting" : "live";
	const drawerVisible = detail !== null && !(detail.kind === "new" && payload === null);

	const clearFilters = (): void => {
		setSearch("");
		setQ("");
		setAssigneeFilter("");
		setLabelFilter("");
	};

	// --- mobile board: column strip, swipe sync, sheets ------------------

	const closeFilters = useCallback((): void => {
		setFiltersOpen(false);
		filterBtnRef.current?.focus();
	}, []);

	/** scroll the board to a column and highlight its tab (the tab strip's click) */
	const jumpToColumn = useCallback((index: number): void => {
		const board = boardRef.current;
		const count = payloadRef.current?.board.columns.length ?? 0;
		if (board === null || count <= 0) return;
		const target = Math.max(0, Math.min(count - 1, index));
		setActiveColumn(target);
		const reduced =
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		board.scrollTo({
			left: columnScrollLeft({ index: target, viewportWidth: window.innerWidth, columnCount: count }),
			behavior: reduced ? "auto" : "smooth",
		});
	}, []);

	/** a swipe moves the board: follow it with the column strip (rAF throttled) */
	const onBoardScroll = useCallback((): void => {
		if (scrollFrameRef.current !== 0) return;
		scrollFrameRef.current = window.requestAnimationFrame(() => {
			scrollFrameRef.current = 0;
			const board = boardRef.current;
			const count = payloadRef.current?.board.columns.length ?? 0;
			if (board === null || count <= 0) return;
			const index = columnIndexFromScroll({
				scrollLeft: board.scrollLeft,
				viewportWidth: window.innerWidth,
				columnCount: count,
			});
			setActiveColumn((current) => (current === index ? current : index));
		});
	}, []);

	/** move an item from the sheet: the same `move` RPC as a drag, then toast + follow */
	const moveFromSheet = useCallback(
		async (item: KanbanItemView, target: MoveTarget): Promise<void> => {
			if (target.disabled || target.current) return;
			const key = itemKeyOf(item.project, item.number);
			const moved = await performMove(item, { list: target.id });
			if (!moved) return;
			// the card leaves its column: the `⋮` that opened the sheet is about to be
			// unmounted, so do not hand focus back to it
			sheetTriggerRef.current = null;
			setSheet(null);
			hostRef.current.toast(`${key} → ${target.name}`, "success");
			// follow the list when the board renders it as a column (Open/Closed may
			// be hidden — moving onto a hidden list just refetches the board)
			const columns = payloadRef.current?.board.columns ?? [];
			const targetIndex = columns.findIndex((column) => column.id === target.id);
			if (targetIndex >= 0) jumpToColumn(targetIndex);
			// the card left the column it was in, so the `⋮` that opened the sheet
			// is gone: hand focus to the tab of the column the card just landed in
			// instead of dropping it on <body>
			if (targetIndex < 0) return;
			window.requestAnimationFrame(() => {
				const tabs = navRef.current?.querySelectorAll<HTMLElement>(".pi-kanban-cols-tab");
				if (tabs === undefined || tabs.length === 0) return;
				const tab = tabs[Math.max(0, Math.min(tabs.length - 1, targetIndex))];
				if (document.activeElement === document.body || document.activeElement === null) {
					tab?.focus({ preventScroll: true });
				}
			});
		},
		[jumpToColumn, performMove],
	);

	// the move sheet takes focus, owns Escape (capture: the drawer under it stays
	// open) and gives focus back to the `⋮` that opened it
	useEffect(() => {
		if (sheet === null) return;
		sheetRef.current?.focus();
		const onKeyDown = (event: globalThis.KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setSheet(null);
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => {
			window.removeEventListener("keydown", onKeyDown, true);
			const trigger = sheetTriggerRef.current;
			sheetTriggerRef.current = null;
			// preventScroll: returning focus must not drag the board back to the
			// column the card just left (the sheet's own move scrolled elsewhere)
			trigger?.focus({ preventScroll: true });
		};
	}, [sheet]);

	// the filters sheet does the same for its own Escape
	useEffect(() => {
		if (!filtersOpen) return;
		filtersRef.current?.focus();
		const onKeyDown = (event: globalThis.KeyboardEvent): void => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setFiltersOpen(false);
			filterBtnRef.current?.focus();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [filtersOpen]);

	// a sheet whose item disappeared (deleted elsewhere) must not linger
	useEffect(() => {
		if (sheet === null || payload === null) return;
		if (findItemInBoard(payload.board, sheet.project, sheet.number) === null) setSheet(null);
	}, [payload, sheet]);

	// the sheets are mobile furniture: leaving the mobile layout closes them
	useEffect(() => {
		if (mobile) return;
		setFiltersOpen(false);
		setSheet(null);
	}, [mobile]);

	// keep the highlighted tab of the column strip in view (6 columns scroll)
	useEffect(() => {
		if (!mobile) return;
		const nav = navRef.current;
		if (nav === null) return;
		const tab = nav.querySelector<HTMLElement>('.pi-kanban-cols-tab[aria-current="true"]');
		if (tab === null) return;
		const left = tab.offsetLeft;
		const right = left + tab.offsetWidth;
		if (left < nav.scrollLeft) nav.scrollLeft = left;
		else if (right > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right - nav.clientWidth;
	}, [activeColumn, mobile]);

	// a running long press (and a pending scroll frame) must not outlive the panel
	useEffect(
		() => () => {
			pressCancelRef.current?.();
			if (scrollFrameRef.current !== 0) window.cancelAnimationFrame(scrollFrameRef.current);
		},
		[],
	);

	/** open the new-item drawer, optionally preset from a list header `+` */
	const openNewItem = (column?: BoardColumnView | null): void => {
		let state = DEFAULT_STATE;
		let labels: string[] = [];
		if (column !== undefined && column !== null && column.kind === "label") {
			const label = column.label ?? "";
			if (isStateLabel(label)) state = labelName(label);
			else if (label.length > 0) labels = [label];
		}
		setNewItemPreset({ state, labels });
		setDetail({ kind: "new" });
	};

	const renderEmpty = (view: BoardPayload, kind: EmptyKind): ReactNode => {
		if (kind === "no-projects") {
			return (
				<EmptyState
					icon={<ColumnsIcon size={32} />}
					title="Create your first project"
					action={
						<button
							type="button"
							className="pi-kanban-btn primary"
							onClick={() => setDetail({ kind: "project-new" })}
						>
							New project
						</button>
					}
				>
					<p>
						A project is a logical project you name yourself (it may span several repos). Press{" "}
						<b>New project</b> to create one.
					</p>
					<p className="pi-kanban-muted">
						Agents can create one too: <code>/pi-panel:kanban project new &lt;name&gt;</code> or the{" "}
						<code>project_new</code> tool action.
					</p>
				</EmptyState>
			);
		}
		if (kind === "unknown-project") {
			return (
				<EmptyState
					icon={<WarnIcon size={28} />}
					title={`Unknown project \u201c${view.project ?? ""}\u201d`}
					action={
						<button type="button" className="pi-kanban-btn" onClick={() => setSelected("")}>
							Show all projects
						</button>
					}
				>
					<p>
						No kanban project <code>{view.project ?? ""}</code> is registered any more.
					</p>
				</EmptyState>
			);
		}
		if (kind === "all-closed") {
			const closed = closedCountOf(view.board);
			return (
				<EmptyState
					icon={<ColumnsIcon size={32} />}
					title={`All ${closed} item${closed === 1 ? "" : "s"} ${closed === 1 ? "is" : "are"} closed`}
					action={
						<>
							<button
								type="button"
								className="pi-kanban-btn primary"
								title={closedActionTitle}
								onClick={() => setClosedList(true)}
							>
								{closedActionLabel}
							</button>
							<button type="button" className="pi-kanban-btn" onClick={() => openNewItem(null)}>
								+ New
							</button>
						</>
					}
				>
					<p>
						Closed items live in the Closed list, which the board hides by default. Show it to reopen one,
						or keep them as the record of what was done.
					</p>
				</EmptyState>
			);
		}
		if (kind === "no-matches") {
			const parts: string[] = [];
			if (q.length > 0) parts.push(`\u201c${q}\u201d`);
			if (assigneeFilter.length > 0) parts.push(`@${shortActor(assigneeFilter)}`);
			if (labelFilter.length > 0) parts.push(`#${labelFilter}`);
			return (
				<EmptyState
					icon={<SearchIcon size={28} />}
					title="No items match your filters"
					action={
						<button type="button" className="pi-kanban-btn" onClick={clearFilters}>
							Clear filters
						</button>
					}
				>
					<p>Nothing matched {parts.join(" · ")}.</p>
				</EmptyState>
			);
		}
		return (
			<EmptyState
				icon={<ColumnsIcon size={32} />}
				title="No items yet"
				action={
					<>
						<button type="button" className="pi-kanban-btn primary" onClick={() => openNewItem(null)}>
							+ New
						</button>
						{!closedShown && (
							<button
								type="button"
								className="pi-kanban-btn"
								title={closedActionTitle}
								onClick={() => setClosedList(true)}
							>
								{closedActionLabel}
							</button>
						)}
					</>
				}
			>
				<p>
					Press <b>+ New</b> to add the first item
					{view.project !== null ? (
						<>
							{" "}
							to <code>{view.project}</code>
						</>
					) : null}
					.
				</p>
				<p className="pi-kanban-muted">
					Agents can add one too: <code>/pi-panel:kanban new --project &lt;id&gt; "title"</code>.
				</p>
			</EmptyState>
		);
	};

	const renderBoard = (view: BoardPayload): ReactNode => {
		const dragState = drag !== null && drag.active ? drag : null;
		const empty = emptyStateOf(view, filters);
		if (empty !== null) return renderEmpty(view, empty);
		const cols = view.board.columns;
		const activeName = cols[activeColumn]?.name ?? "";
		return (
			<>
				{mobile && (
					<div className="pi-kanban-cols-nav" role="group" aria-label="Board columns" ref={navRef}>
						{cols.map((column: BoardColumnView, index: number) => (
							<button
								type="button"
								key={column.id}
								className="pi-kanban-cols-tab"
								aria-current={index === activeColumn ? "true" : undefined}
								onClick={() => jumpToColumn(index)}
							>
								<i
									className="pi-kanban-col-dot"
									data-tone={listTone(column)}
									aria-hidden="true"
								/>
								{column.name}
								<span className="pi-kanban-col-count">{column.items.length}</span>
							</button>
						))}
					</div>
				)}
				{mobile && (
					<span className="pi-kanban-sr" aria-live="polite">
						{columnPositionLabel(activeColumn, cols.length, activeName)}
					</span>
				)}
				<div className="pi-kanban-board" ref={boardRef} onScroll={mobile ? onBoardScroll : undefined}>
					{cols.map((column: BoardColumnView, columnIndex: number) => {
					const isTarget =
						dragState !== null && dragState.target !== null && dragState.target.column === column.id;
					const visible =
						dragState !== null
							? column.items.filter((item) => itemKeyOf(item.project, item.number) !== dragState.key)
							: column.items;
					// the dragged card stays in place (dimmed) while the drop line marks the
					// landing spot; the line index counts the cards WITHOUT the dragged one,
					// which is exactly what `resolveDropTarget` computes
					const dropIndex =
						isTarget && dragState !== null && dragState.target !== null
							? Math.max(0, Math.min(visible.length, dragState.target.index))
							: -1;
					const cardNodes: ReactNode[] = [];
					// index of the card the drop line is drawn BEFORE (keys.length = tail);
					// null when this column is not the drop target
					const dropBefore = dropLineIndex({
						keys: column.items.map((item) => itemKeyOf(item.project, item.number)),
						draggedKey: dragState !== null ? dragState.key : null,
						isTarget,
						dropIndex,
					});
					for (let cardIndex = 0; cardIndex < column.items.length; cardIndex += 1) {
						const item = column.items[cardIndex];
						const key = itemKeyOf(item.project, item.number);
						const isDragged = dragState !== null && dragState.key === key;
						if (dropBefore === cardIndex) {
							cardNodes.push(<div className="pi-kanban-drop" key={`drop-${column.id}`} />);
						}
						cardNodes.push(
							<div className="pi-kanban-card-row" key={item.id}>
								<Card
									key={item.id}
									item={item}
								done={column.done}
								selected={
									detail?.kind === "item" &&
									detail.project === item.project &&
									detail.number === item.number
								}
								dragging={isDragged}
								showProject={view.scope === "all"}
								meId={meId}
								now={now}
								onOpen={(target) => openFromBoard(target.project, target.number)}
								onDragStart={beginDrag}
								onClose={(target) => {
									void run("archive", {
										project: target.project,
										number: target.number,
										archived: target.archived !== true,
										expectedRev: target.rev,
									});
								}}
								onDelete={(target) => {
									setCardDeleteError(null);
									setCardDelete(target);
								}}
								onKeyDown={(event, target) => {
									// only the card itself: a key press on one of its quick actions
									// belongs to that button, never to "open the item"
									if (event.target !== event.currentTarget) return;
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
								{/* the card's `⋮` is a SIBLING of the card (never a button
								    inside a role="button" box) and only shows ≤820px */}
								<button
									type="button"
									className="pi-kanban-card-more"
									aria-haspopup="dialog"
									aria-label={`Actions for ${key}`}
									title="Move or edit"
									onClick={(event) => {
										sheetTriggerRef.current = event.currentTarget;
										setSheet({ project: item.project, number: item.number });
									}}
								>
									<MoreIcon />
								</button>
							</div>,
						);
					}
					if (dropBefore === column.items.length) {
						cardNodes.push(<div className="pi-kanban-drop" key={`drop-${column.id}-end`} />);
					}
					// the `+N closed` chip: a project view opens its Closed list, the global
					// overview shows the closed items inline — the tooltip says which
					const closedCount = column.closed ?? 0;
					const closedItems = `${closedCount} closed item${closedCount === 1 ? "" : "s"}`;
					const closedChipTitle = globalView
						? `${closedItems} in ${column.name} — a global view shows them inline`
						: `${closedItems} in the Closed list — show it`;
					const closedChipLabel = globalView
						? `Show ${closedItems} of ${column.name} (global view)`
						: `Show the Closed list (${closedItems} in ${column.name})`;
					return (
						<div
							key={column.id}
							className={`pi-kanban-col${isTarget ? " drop" : ""}${column.done ? " done" : ""}`}
							data-kanban-column={column.id}
							data-kanban-list={column.kind}
							data-active={mobile && columnIndex === activeColumn ? "true" : undefined}
						>
							<div className="pi-kanban-col-head">
								<i className="pi-kanban-col-dot" data-tone={listTone(column)} aria-hidden="true" />
								<span className="pi-kanban-col-name" title={column.label ?? column.name}>
									{column.name}
								</span>
								<span className="pi-kanban-col-count" title={`${column.items.length} item(s)`}>
									{column.items.length}
								</span>
								{column.kind === "label" && column.closed !== undefined && column.closed > 0 && !closedShown && (
									<button
										type="button"
										className="pi-kanban-closed-chip"
										title={closedChipTitle}
										aria-label={closedChipLabel}
										onClick={() => setClosedList(true)}
									>
										+{column.closed} closed
									</button>
								)}
								<span className="pi-kanban-col-actions">
									{column.kind !== "closed" && (
										<button
											type="button"
											className="pi-kanban-col-btn"
											title="Add item to this list"
											aria-label={`Add item to ${column.name}`}
											onClick={() => openNewItem(column)}
										>
											<PlusIcon />
										</button>
									)}
								</span>
							</div>
							<div className="pi-kanban-col-items">
								{cardNodes}
								{column.items.length === 0 && !isTarget && (
									<div className="pi-kanban-col-empty">No items</div>
								)}
							</div>
						</div>
					);
				})}
			</div>
			</>
		);
	};

	return (
		<div
			className="pi-kanban"
			data-kanban-layout={mobile ? "mobile" : "wide"}
			data-kanban-filters={filtersOpen ? "open" : undefined}
		>
			<style>{CSS}</style>
			{filtersOpen && <div className="pi-kanban-sheet-scrim" onClick={closeFilters} />}
			<div className="pi-kanban-bar">
				<select
					className="pi-kanban-select pi-kanban-project"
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
					data-kb-wide-only
					title="Create a new project"
					onClick={() => setDetail({ kind: "project-new" })}
				>
					New project
				</button>
				{payload?.project != null && (
					<button
						type="button"
						className="pi-kanban-btn icon"
						data-kb-wide-only
						title="Project settings"
						aria-label="Project settings"
						onClick={() => setDetail({ kind: "project", project: payload.project as string })}
					>
						⚙
					</button>
				)}
				<span className="pi-kanban-grow" />
				<span
					className={`pi-kanban-live${liveState === "live" ? "" : ` ${liveState}`}`}
					title={`Board stream (SSE): ${liveLabel}`}
					role="status"
					aria-label={`Board stream: ${liveLabel}`}
				>
					<i className="dot" aria-hidden="true" />
					<span>{liveLabel}</span>
				</span>
				<button
					type="button"
					className="pi-kanban-btn primary"
					title="Create a new item"
					onClick={() => openNewItem(null)}
				>
					+ New
				</button>
				{/* List Options (GitLab's board config): a menu of `menuitemcheckbox`
				    rows that write the project's board config; a phone reaches the same
				    two switches from the filters sheet instead */}
				<span className="pi-kanban-listmenu" ref={listMenuRef} data-kb-wide-only>
					<button
						type="button"
						className="pi-kanban-listmenu-btn"
						ref={listMenuBtnRef}
						title="List options"
						aria-label="List options"
						aria-haspopup="menu"
						aria-expanded={listMenuOpen}
						aria-controls={listMenuOpen ? "pi-kanban-listmenu" : undefined}
						onClick={() => setListMenuOpen((open) => !open)}
					>
						<OptionsIcon />
					</button>
					{listMenuOpen && (
						<div
							className="pi-kanban-menu"
							id="pi-kanban-listmenu"
							role="menu"
							aria-label="List options"
						>
							<span className="pi-kanban-menu-title">List options</span>
							<button
								type="button"
								className="pi-kanban-menuitem"
								role="menuitemcheckbox"
								aria-checked={listOptions.showOpenList}
								aria-disabled={globalView ? "true" : undefined}
								data-kanban-listoption="show-open-list"
								onClick={() => {
									if (globalView) return;
									setListMenuOpen(false);
									setOpenList(!listOptions.showOpenList);
								}}
							>
								<span className="pi-kanban-menu-check" aria-hidden="true">
									{listOptions.showOpenList ? "✓" : ""}
								</span>
								Show Open list
							</button>
							<button
								type="button"
								className="pi-kanban-menuitem"
								role="menuitemcheckbox"
								aria-checked={listOptions.showClosedList}
								aria-disabled={globalView ? "true" : undefined}
								data-kanban-listoption="show-closed-list"
								onClick={() => {
									if (globalView) return;
									setListMenuOpen(false);
									setClosedList(!listOptions.showClosedList);
								}}
							>
								<span className="pi-kanban-menu-check" aria-hidden="true">
									{listOptions.showClosedList ? "✓" : ""}
								</span>
								Show Closed list
							</button>
							{globalView && (
								<span className="pi-kanban-menu-hint">
									List options belong to a project — select a project to change them.
								</span>
							)}
						</div>
					)}
				</span>
				<button
					type="button"
					className="pi-kanban-btn icon"
					data-kb-wide-only
					title="Refresh"
					aria-label="Refresh"
					onClick={() => void fetchBoard(genRef.current)}
				>
					⟳
				</button>
				{/* a wide board wraps here: search + the filters group form row 2.
				    A phone drops the break and orders the same children into one row. */}
				<span className="pi-kanban-bar-break" aria-hidden="true" />
				<input
					className="pi-kanban-input pi-kanban-search"
					type="search"
					placeholder="Search title or description…"
					aria-label="Search items"
					value={search}
					onChange={(event: ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)}
				/>
				<button
					type="button"
					className="pi-kanban-btn icon pi-kanban-filterbtn"
					ref={filterBtnRef}
					aria-haspopup="dialog"
					aria-expanded={filtersOpen}
					aria-controls="pi-kanban-filters"
					title="Filters and board tools"
					aria-label="Filters and board tools"
					onClick={() => setFiltersOpen((open) => !open)}
				>
					<FilterIcon />
					{activeFilters > 0 && (
						<span className="pi-kanban-filterbtn-badge">{activeFilters}</span>
					)}
				</button>
				<div
					className="pi-kanban-filters"
					id="pi-kanban-filters"
					ref={filtersRef}
					role={filtersOpen ? "dialog" : undefined}
					aria-modal={filtersOpen ? true : undefined}
					aria-labelledby={filtersOpen ? "pi-kanban-filters-title" : undefined}
					tabIndex={filtersOpen ? -1 : undefined}
					data-kanban-sheet={filtersOpen ? "filters" : undefined}
				>
					{filtersOpen && (
						<>
							<div className="pi-kanban-sheet-grip" aria-hidden="true" />
							<div className="pi-kanban-sheet-head">
								<span className="pi-kanban-sheet-title" id="pi-kanban-filters-title">
									Filters
								</span>
								<span className="pi-kanban-sheet-sub">{liveLabel}</span>
								<button
									type="button"
									className="pi-kanban-btn icon"
									title="Close (Esc)"
									aria-label="Close"
									onClick={closeFilters}
								>
									✕
								</button>
							</div>
						</>
					)}
				{filtersOpen && <span className="pi-kanban-sheet-label">Assignee</span>}
				<select
					className="pi-kanban-select"
					title="Filter by assignee"
					aria-label="Filter by assignee"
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
				{filtersOpen && <span className="pi-kanban-sheet-label">Label</span>}
				<select
					className="pi-kanban-select"
					title="Filter by label"
					aria-label="Filter by label"
					value={labelFilter}
					onChange={(event: ChangeEvent<HTMLSelectElement>) => setLabelFilter(event.target.value)}
				>
					<option value="">Any label</option>
					{/* the state labels lead (they are what the board is grouped by), the
					    rest follow alphabetically; a `state::*` option needs its full name */}
					{stateLabelOptions.length > 0 && (
						<optgroup label="State">
							{stateLabelOptions.map((label) => (
								<option key={label} value={label}>
									{label}
								</option>
							))}
						</optgroup>
					)}
					{plainLabelOptions.length > 0 && (
						<optgroup label="Labels">
							{plainLabelOptions.map((label) => (
								<option key={label} value={label}>
									{label}
								</option>
							))}
						</optgroup>
					)}
				</select>
				{assigneeFilter.length > 0 && (
					<button
						type="button"
						className="pi-kanban-filter-chip"
						title={`Clear the assignee filter (${assigneeFilter})`}
						onClick={() => setAssigneeFilter("")}
					>
						@{shortActor(assigneeFilter)}
						<span className="x">✕</span>
					</button>
				)}
				{labelFilter.length > 0 && (
					<button
						type="button"
						className="pi-kanban-filter-chip"
						title={`Clear the label filter (${labelFilter})`}
						onClick={() => setLabelFilter("")}
					>
						#{labelFilter}
						<span className="x">✕</span>
					</button>
				)}
				{activeFilters > 0 && (
					<button type="button" className="pi-kanban-btn" title="Clear every filter" onClick={clearFilters}>
						Clear
					</button>
				)}
				<span className="pi-kanban-grow" />
				{payload !== null && (
					<span className="pi-kanban-resultcount" title={`${activeFilters} active filter(s)`}>
						{boardItemCount(payload.board)} item{boardItemCount(payload.board) === 1 ? "" : "s"} ·{" "}
						{payload.board.columns.length} list{payload.board.columns.length === 1 ? "" : "s"}
					</span>
				)}
				{/* the sheet half of the same container: only on a phone, and only
				    while open — the wide toolbar renders none of it */}
				{filtersOpen && (
					<>
						<div className="pi-kanban-sheet-sep" />
						<span className="pi-kanban-sheet-label">List options</span>
						<button
							type="button"
							className="pi-kanban-sheet-row"
							data-kanban-sheet-row="show-open-list"
							role="checkbox"
							aria-checked={listOptions.showOpenList}
							aria-disabled={globalView ? "true" : undefined}
							disabled={globalView}
							title={globalView ? "Select a project to change its lists" : "Show the Open list"}
							onClick={() => setOpenList(!listOptions.showOpenList)}
						>
							Show Open list
							<span className="check" aria-hidden="true">
								{listOptions.showOpenList ? "✓" : ""}
							</span>
						</button>
						<button
							type="button"
							className="pi-kanban-sheet-row"
							data-kanban-sheet-row="show-closed-list"
							role="checkbox"
							aria-checked={closedShown}
							aria-disabled={globalView ? "true" : undefined}
							disabled={globalView}
							title={globalView ? "Select a project to change its lists" : "Show the Closed list"}
							onClick={() => setClosedList(!listOptions.showClosedList)}
						>
							Show Closed list
							<span className="check" aria-hidden="true">
								{closedShown ? "✓" : ""}
							</span>
						</button>
						<button
							type="button"
							className="pi-kanban-sheet-row"
							data-kanban-sheet-row="new-project"
							onClick={() => {
								setFiltersOpen(false);
								setDetail({ kind: "project-new" });
							}}
						>
							New project
						</button>
						{payload?.project != null && (
							<button
								type="button"
								className="pi-kanban-sheet-row"
								data-kanban-sheet-row="project-settings"
								onClick={() => {
									const project = payload?.project;
									if (project == null) return;
									setFiltersOpen(false);
									setDetail({ kind: "project", project });
								}}
							>
								Project settings
							</button>
						)}
						<button
							type="button"
							className="pi-kanban-sheet-row"
							data-kanban-sheet-row="refresh"
							onClick={() => void fetchBoard(genRef.current)}
						>
							Refresh board
						</button>
						<div className="pi-kanban-sheet-foot">
							{activeFilters > 0 && (
								<button type="button" className="pi-kanban-btn" onClick={clearFilters}>
									Clear filters
								</button>
							)}
							<span className="pi-kanban-grow" />
							<button type="button" className="pi-kanban-btn primary" onClick={closeFilters}>
								Done
							</button>
						</div>
					</>
				)}
			</div>
			</div>

			{notice !== null && (
				<div className="pi-kanban-notice" role="status">
					<span className="pi-kanban-notice-icon">
						<WarnIcon />
					</span>
					<span className="pi-kanban-grow">{notice}</span>
					<button
						type="button"
						className="pi-kanban-btn icon"
						title="Dismiss"
						aria-label="Dismiss"
						onClick={() => setNotice(null)}
					>
						✕
					</button>
				</div>
			)}
			{error !== null && (
				<div className="pi-kanban-notice" role="alert">
					<span className="pi-kanban-notice-icon">
						<WarnIcon />
					</span>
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
					<span className="pi-kanban-notice-icon">
						<WarnIcon />
					</span>
					<span className="pi-kanban-grow">
						{payload.board.broken.length} item file(s) could not be parsed and were skipped
					</span>
				</div>
			)}

			{payload === null ? (
				error !== null ? (
					<EmptyState icon={<WarnIcon size={28} />} title="Board unavailable.">
						<p>Use Retry above to read it again.</p>
					</EmptyState>
				) : (
					<BoardSkeleton />
				)
			) : (
				renderBoard(payload)
			)}

			{drawerVisible && (
				<div
					className="pi-kanban-scrim"
					aria-hidden="true"
					onClick={() => {
						if (!draftDirty) setDetail(null);
					}}
				/>
			)}

			{detail !== null && detail.kind === "new" && payload !== null && (
				<NewItemForm
					payload={payload}
					busy={busy}
					onDirtyChange={setDraftDirty}
					defaultState={newItemPreset.state}
					defaultLabels={newItemPreset.labels}
					defaultProject={
						(payload.project ?? "").length > 0
							? (payload.project as string)
							: payload.projects.length === 1
								? payload.projects[0].id
								: ""
					}
					onCancel={() => setDetail(null)}
					onCreate={(input) => {
						const params: Record<string, unknown> = {
							project: input.project,
							title: input.title,
							description: input.description,
							status: input.status,
						};
						if (input.labels.length > 0) params.labels = input.labels;
						void run("create", params).then((reply) => {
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
					onDirtyChange={setDraftDirty}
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
					onDirtyChange={setDraftDirty}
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
						assigneePool={payload?.assignees ?? []}
						meId={meId}
						busy={busy}
						now={now}
						actions={drawerActions}
						onDirtyChange={setDraftDirty}
						onConfirmChange={setConfirmInDrawer}
					/>
				) : (
					<div
						className="pi-kanban-drawer"
						data-kanban-detail-loading=""
						role="dialog"
						aria-modal="true"
						tabIndex={-1}
					>
						<div className="pi-kanban-drawer-head">
							<div className="pi-kanban-drawer-crumb">
								<span className="pi-kanban-num">#{detail.number}</span>
								<span className="pi-kanban-drawer-project">
									{detail.project}
								</span>
							</div>
							<button
								type="button"
								className="pi-kanban-btn icon"
								title="Close (Esc)"
								aria-label="Close"
								onClick={() => setDetail(null)}
							>
								<CloseIcon />
							</button>
						</div>
						<div className="pi-kanban-drawer-body pi-kanban-detail-body">
							<div className="pi-kanban-article">
								{itemError !== null ? (
									<>
										<span className="pi-kanban-hint">{itemError}</span>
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
									<>
										<span className="pi-kanban-skel" style={{ width: "52%", height: 20 }} />
										<span className="pi-kanban-skel" style={{ width: 120, height: 12 }} />
										<span className="pi-kanban-skel" style={{ width: "100%", height: 10 }} />
										<span className="pi-kanban-skel" style={{ width: "92%", height: 10 }} />
										<span className="pi-kanban-skel" style={{ width: "70%", height: 10 }} />
									</>
								)}
							</div>
							<div className="pi-kanban-rail">
								<div className="pi-kanban-rail-body">
									<span className="pi-kanban-skel" style={{ width: 70, height: 9 }} />
									<span className="pi-kanban-skel" style={{ width: "100%", height: 14 }} />
									<span className="pi-kanban-skel" style={{ width: 70, height: 9 }} />
									<span className="pi-kanban-skel" style={{ width: "80%", height: 14 }} />
								</div>
							</div>
						</div>
					</div>
				)
			)}

			{payload !== null &&
				sheet !== null &&
				(() => {
					const item = findItemInBoard(payload.board, sheet.project, sheet.number);
					if (item === null) return null;
					const key = itemKeyOf(item.project, item.number);
					const project = payload.projects.find((entry) => entry.id === item.project);
					const targets = moveTargets({
						item,
						lists: projectBoardLists(project),
						board: payload.board,
					});
					const closed = item.archived === true;
					return (
						<>
							<div className="pi-kanban-sheet-scrim" onClick={() => setSheet(null)} />
							<div
								className="pi-kanban-sheet"
								data-kanban-sheet="move"
								role="dialog"
								aria-modal="true"
								aria-label={`Move ${key}`}
								tabIndex={-1}
								ref={sheetRef}
							>
								<div className="pi-kanban-sheet-grip" aria-hidden="true" />
								<div className="pi-kanban-sheet-head">
									<span className="pi-kanban-sheet-title">
										{key} · {item.title}
									</span>
									<button
										type="button"
										className="pi-kanban-btn icon"
										title="Close (Esc)"
										aria-label="Close"
										onClick={() => setSheet(null)}
									>
										✕
									</button>
								</div>
								<div className="pi-kanban-sheet-body">
									<span className="pi-kanban-sheet-label">Move to</span>
									{targets.map((target) => (
										<button
											type="button"
											key={target.id}
											className="pi-kanban-sheet-row"
											data-kanban-sheet-row="column"
											data-kanban-sheet-column={target.id}
											data-kanban-list={target.kind}
											aria-current={target.current ? "true" : undefined}
											disabled={target.disabled}
											onClick={() => void moveFromSheet(item, target)}
										>
											<i className="pi-kanban-col-dot" data-tone={listTone(target)} aria-hidden="true" />
											{target.name}
											{target.count !== undefined && (
												<span className="pi-kanban-col-count">{target.count}</span>
											)}
											{target.current && (
												<span className="check" aria-hidden="true">
													✓
												</span>
											)}
										</button>
									))}
									<div className="pi-kanban-sheet-sep" />
									<button
										type="button"
										className="pi-kanban-sheet-row"
										data-kanban-sheet-row="open"
										onClick={() => {
											setSheet(null);
											openItem(item.project, item.number);
										}}
									>
										Open details
									</button>
									<button
										type="button"
										className="pi-kanban-sheet-row"
										data-kanban-sheet-row="archive"
										onClick={() => {
											setSheet(null);
											void run("archive", {
												project: item.project,
												number: item.number,
												archived: !closed,
												expectedRev: item.rev,
											});
										}}
									>
										{closed ? "Reopen" : "Close"}
									</button>
									<button
										type="button"
										className="pi-kanban-sheet-row danger"
										data-kanban-sheet-row="delete"
										onClick={() => {
											// the modal takes focus itself: do not hand it back to the `⋮`
											sheetTriggerRef.current = null;
											setSheet(null);
											setCardDeleteError(null);
											setCardDelete(item);
										}}
									>
										Delete…
									</button>
								</div>
							</div>
						</>
					);
				})()}

			{cardDelete !== null &&
				(() => {
					const key = itemKeyOf(cardDelete.project, cardDelete.number);
					const closed = cardDelete.archived === true;
					return (
						<ConfirmDialog
							title={`Delete ${key} for good?`}
							text={`“${cardDelete.title}” and its comments are deleted, and every child, link and reference to it is cleaned up. This can not be undone.`}
							warning={
								closed
									? null
									: "This item is not closed — Delete anyway removes it with force."
							}
							confirmLabel={closed ? "Delete item" : "Delete anyway"}
							busy={busy}
							error={cardDeleteError}
							onCancel={() => {
								setCardDelete(null);
								setCardDeleteError(null);
							}}
							onConfirm={() => {
								void performDelete(cardDelete).then((failure) => {
									if (failure === null) return;
									// the confirmation holds a snapshot of the card: when the item moved on
									// under it (another tab, an agent, the CLI) the confirm fails with
									// `conflict` and would keep failing on the same stale rev. Take the
									// item the store reported (current rev, closed flag, title) so the
									// next press goes through, or close the dialog when there is
									// nothing left to confirm (`not-found`).
									if (failure.code === "conflict") {
										setCardDelete(failure.current ?? null);
									} else if (failure.code === "not-found") {
										setCardDelete(null);
									}
									setCardDeleteError(failure.code === "not-found" ? null : failure.error);
								});
							}}
						/>
					);
				})()}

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
