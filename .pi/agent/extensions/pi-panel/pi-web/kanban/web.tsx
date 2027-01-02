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
 * Only `react`, this directory's `./ui.ts` and the host-shared shadcn/ui + kit
 * components are imported (the host provides React through its import map; the
 * build helper externalizes it). `./web.css` is the plugin's Tailwind v4 sheet:
 * the bundler compiles it with the host's Tailwind and inlines it as a string
 * (see `pi-web/scripts/build-plugin-web.mjs`), so the board renders its own
 * styles into `<style data-plugin-css="pi-panel.kanban">` and the host
 * stylesheet is never touched.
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
import kanbanTw from "./web.css";
import {
	Calendar,
	ChevronRight,
	Columns3,
	CornerDownRight,
	EllipsisVertical,
	Funnel,
	GripVertical,
	MessageSquare,
	Pencil,
	Plus,
	RefreshCw,
	Search,
	Settings,
	SlidersHorizontal,
	TriangleAlert,
	X,
} from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import {
	Empty,
	EmptyContent,
	EmptyDescription,
	EmptyHeader,
	EmptyMedia,
	EmptyTitle,
} from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Progress } from "@/components/ui/progress";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { AppDialog } from "@/components/kit/Dialog";
import { Field } from "@/components/kit/Field";
import { Btn } from "@/components/kit/Btn";
import { IconButton } from "@/components/kit/IconButton";
import { TOOLTIP_DELAY_MS } from "@/components/kit/model";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	KANBAN_PANEL_ID,
	activeFilterCount,
	avatarInitial,
	boardItemCount,
	childProgress,
	closedCountOf,
	closedNoticeOf,
	collapsedKey,
	columnIndexFromScroll,
	columnPositionLabel,
	columnScrollLeft,
	dropLineIndex,
	drawerRailOpen,
	dueState,
	emptyStateOf,
	eventSummary,
	findItemInBoard,
	formatAgo,
	formDirty,
	formFromItem,
	addLabelList,
	boardListPatch,
	columnDropIndex,
	currentListId,
	isScopedLabel,
	isoDateTime,
	itemKeyOf,
	labelListsOf,
	labelName,
	labelScope,
	labelTargets,
	labelTone,
	listOptionsOf,
	listTone,
	mergeActivity,
	moveLabelList,
	normalizeQuery,
	parseMarkdown,
	patchFromForm,
	planDrop,
	projectBoardLists,
	projectFormDirty,
	projectFormFromProject,
	projectIdPreview,
	projectPatchFromForm,
	removeLabelList,
	safeUrl,
	shortActor,
	toggleScopedValue,
	toggleValue,
	validateForm,
	validateProjectForm,
	type BoardColumnView,
	type BoardFilters,
	type BoardList,
	type BoardListKind,
	type BoardListOptions,
	type BoardPayload,
	type EmptyKind,
	type ItemFormValues,
	type ItemPayload,
	type KanbanItemView,
	type KanbanProject,
	type LabelTarget,
	type MdBlock,
	type MdInline,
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
/** how long a finger has to rest on a card before the labels sheet opens */
const LONG_PRESS_MS = 450;
/** …and how far it may wander first (a swipe must scroll the board, not open a sheet) */
const LONG_PRESS_SLOP_PX = 8;
/** the media query that switches the board to its mobile layout */
const MOBILE_QUERY = "(max-width: 820px)";

/**
 * Radix `Select.Item` refuses an empty value, so the "no filter" rows of the
 * board view / assignee / label selects carry a sentinel that maps back to the
 * empty string the board state uses (`selected === ""` = the global board).
 */
const SELECT_ALL_PROJECTS = "__all-projects__";
const SELECT_ANY = "__any__";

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

// --- tone → utility maps ---------------------------------------------------
/**
 * `listTone`/`labelTone`/`columnTone` (ui.ts) stay the pure model; the palette
 * is Tailwind utilities over the host tokens. A tone therefore has exactly one
 * dot colour and one text colour, in both themes, with no per-tone CSS rule:
 * `--blue` / `--purple` are not bridged into the `@theme` palette, so they are
 * read straight from the host (`bg-[var(--blue)]`, one token, no fallback).
 */
const TONE_DOT: Record<string, string> = {
	accent: "bg-primary",
	amber: "bg-warning",
	blue: "bg-[var(--blue)]",
	purple: "bg-[var(--purple)]",
	red: "bg-destructive",
	dim: "bg-faint",
};

const TONE_TEXT: Record<string, string> = {
	accent: "text-primary",
	amber: "text-warning",
	blue: "text-[var(--blue)]",
	purple: "text-[var(--purple)]",
	red: "text-destructive",
	dim: "text-muted-foreground",
};

/**
 * The scoped label pill is TWO colours of one tone: the scope segment sits on
 * the host's soft tint and the name segment on the solid tone, so these three
 * maps carry the pair the dot maps can not. `dim` (a blank label) has no
 * palette of its own and falls back to the neutral `--bg-active`. Every value
 * is a single host token — no literal, no `color-mix`, no `@theme` bridge.
 */
const TONE_SOFT_BG: Record<string, string> = {
	accent: "bg-[var(--accent-soft)]",
	amber: "bg-[var(--amber-soft)]",
	blue: "bg-[var(--blue-soft)]",
	purple: "bg-[var(--purple-soft)]",
	red: "bg-[var(--red-soft)]",
	dim: "bg-[var(--bg-active)]",
};

const TONE_SOLID_BG: Record<string, string> = {
	accent: "bg-[var(--accent)]",
	amber: "bg-[var(--amber)]",
	blue: "bg-[var(--blue)]",
	purple: "bg-[var(--purple)]",
	red: "bg-[var(--red)]",
	dim: "bg-[var(--bg-active)]",
};

const TONE_ON_SOLID: Record<string, string> = {
	accent: "text-[var(--accent-contrast)]",
	amber: "text-background",
	blue: "text-background",
	purple: "text-background",
	red: "text-background",
	dim: "text-muted-foreground",
};

/** The 8px tone dot of a column head / labels sheet row / label chip. */
function ToneDot({ tone, className = "" }: { tone: string; className?: string }) {
	return (
		<i
			className={`size-2 shrink-0 rounded-full ${TONE_DOT[tone] ?? TONE_DOT.dim}${className.length > 0 ? ` ${className}` : ""}`}
			aria-hidden="true"
		/>
	);
}

/** The inline status/error strip above the board (and inside the dialogs). */
const NOTICE =
	"flex min-w-0 flex-none items-center gap-1.5 mx-3 mt-2 rounded-sm border border-destructive-border bg-destructive-soft px-[9px] py-[7px] text-[11.5px] text-foreground [overflow-wrap:anywhere]";
const NOTICE_INFO = "border-warning-border bg-warning-soft";
const NOTICE_ICON = "inline-flex flex-none text-destructive-foreground";

/** The drawer's inline editors and rail triggers (one look, one focus ring). */
const EDITABLE =
	"pi-kanban-editable flex w-full min-w-0 cursor-pointer items-center gap-1 -m-0.5 rounded-sm border border-transparent bg-transparent px-1 py-0.5 text-left text-xs text-muted-foreground transition-colors duration-100 hover:border-border hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary";
const EDITABLE_HINT = "pi-kanban-editable-hint inline-flex flex-none text-faint opacity-0 group-hover/editable:opacity-100 group-focus-visible/editable:opacity-100";
/** The single-line editor the drawer swaps in for an inline value. */
const INLINE_INPUT =
	"pi-kanban-inline-input h-[26px] w-full min-w-0 rounded-sm border border-primary-border bg-secondary px-1.5 text-xs text-foreground outline-none focus:shadow-[0_0_0_2px_var(--accent-soft)] max-[820px]:h-10 max-[820px]:text-base";

/** Drawer building blocks (one definition each, so every section reads the same). */
const SECTION_TITLE =
	"flex items-center gap-1.5 text-[10px] font-bold tracking-[0.06em] text-faint uppercase max-[820px]:text-[11px]";
const LIST_ROW =
	"flex min-w-0 items-center gap-1.5 rounded-sm border border-border bg-secondary px-2 py-1.5 text-[11.5px]";
const PROGRESS = "h-[3px] w-16 flex-none overflow-hidden rounded-full bg-[var(--bg-active)]";
const ROW = "flex min-w-0 flex-wrap items-center gap-1.5";
const RAIL =
	"pi-kanban-rail sticky top-0 flex min-w-0 flex-col gap-4 self-start px-3.5 pt-[22px] pb-6 text-xs max-[820px]:static max-[820px]:order-first max-[820px]:w-full max-[820px]:gap-0 max-[820px]:border-b max-[820px]:border-border max-[820px]:bg-background max-[820px]:p-0";
const RAIL_SUMMARY =
	"pi-kanban-rail-summary hidden min-h-11 w-full items-center justify-start gap-1.5 rounded-none border-0 bg-transparent px-3.5 py-2.5 text-left text-[11px] font-bold tracking-[0.06em] text-faint uppercase hover:bg-transparent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:flex";
const RAIL_BODY =
	"flex min-w-0 flex-col gap-4 max-[820px]:min-h-[44px] max-[820px]:gap-3.5 max-[820px]:px-3.5 max-[820px]:pt-1 max-[820px]:pb-3.5";
const RAIL_EDIT =
	"pi-kanban-rail-edit opacity-0 transition-[opacity,background-color,color] duration-100 group-focus-within/rail:opacity-100 group-hover/rail:opacity-100 focus-visible:opacity-100 hover:bg-accent hover:text-foreground max-[820px]:size-11 max-[820px]:opacity-100 [@media(hover:none)]:opacity-100";
const CHIP_BTN =
	"pi-kanban-chip-btn inline-flex h-[22px] max-w-full items-center gap-1 truncate rounded-full border border-transparent bg-[var(--bg-active)] px-[7px] text-[11px] text-muted-foreground hover:border-input hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:h-[38px]";
/** The same chip as the scoped pill: no gap, no padding and no neutral fill of
 *  its own — the two segments of `LabelChipBody` fill the whole pill. */
const CHIP_BTN_SCOPED =
	"pi-kanban-chip-btn pi-kanban-scoped inline-flex h-[22px] max-w-full items-stretch gap-0 overflow-hidden truncate rounded-full border border-transparent p-0 text-[11px] hover:border-input focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:h-[38px]";
const DRAWER_INPUT = "h-7 text-xs max-[820px]:h-10 max-[820px]:text-base";

/** The bottom sheet (filters, labels) — same grip, head, rows and footer. */
const SHEET_SCRIM = "pi-kanban-sheet-scrim fixed inset-0 z-30 bg-[var(--kb-scrim)]";
const SHEET_GRIP = "mx-auto mt-2 mb-0.5 h-1 w-9 rounded-full bg-input";
const SHEET_HEAD = "flex min-w-0 flex-none items-center gap-2 border-b border-border pt-1 pr-2 pb-2 pl-3.5";
const SHEET_TITLE = "min-w-0 flex-[1_1_auto] truncate text-sm font-bold text-foreground";
const SHEET_SUB = "min-w-0 flex-[1_1_auto] truncate text-[11.5px] text-muted-foreground";
const SHEET_BODY = "flex min-h-0 flex-[1_1_auto] flex-col gap-1.5 overflow-y-auto overscroll-contain px-2.5 pt-2.5 pb-3.5";
const SHEET_LABEL = "px-1 pt-2 pb-0.5 text-[11px] font-bold tracking-[0.06em] text-faint uppercase";
const SHEET_SEP = "my-1.5 h-px bg-border";
const SHEET_ROW =
	"flex min-h-[52px] w-full touch-manipulation items-center gap-2.5 rounded-sm border border-border bg-secondary px-3 text-left text-sm text-foreground transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:opacity-60 aria-current:border-primary-border aria-current:bg-primary-soft aria-current:font-semibold";
const SHEET_FOOT = "flex flex-none items-center gap-2 border-t border-border px-2.5 py-2";
/** The single-line fields inside the kit dialogs. */
const DIALOG_INPUT = "h-7 text-xs max-[820px]:h-10 max-[820px]:text-base";
/** A shadcn `Select` trigger in the toolbar / the new-item form. */
const SELECT_TRIGGER =
	"h-[30px] min-w-0 max-w-full cursor-pointer rounded-sm border border-border bg-secondary px-2.5 text-xs text-foreground hover:border-input hover:bg-accent max-[820px]:h-11 max-[820px]:text-base";

/** The little count pill of a column head / column tab / sheet row. */
function ColumnCount({ count, title }: { count: number; title?: string }) {
	return (
		<Badge
			variant="secondary"
			className="h-4 min-w-4 flex-none justify-center rounded-full border-0 bg-[var(--bg-active)] px-[5px] py-0 text-[10px] font-semibold text-muted-foreground tabular-nums"
			title={title}
		>
			{count}
		</Badge>
	);
}

/** Label chip geometry (a `<span>` chip on a card, a `<button>` chip in a popover). */
const LABEL_CHIP =
	"pi-kanban-label inline-flex h-[18px] max-w-[130px] items-center gap-1 overflow-hidden rounded-full border-0 bg-[var(--bg-active)] px-[7px] pl-[5px] text-[10.5px] leading-none font-medium whitespace-nowrap text-muted-foreground";
/** A SCOPED label is one pill of two flush segments: the container carries no
 *  padding, no gap and no fill of its own (the segments own all three). */
const LABEL_CHIP_SCOPED =
	"pi-kanban-label pi-kanban-scoped inline-flex h-[18px] max-w-[130px] items-stretch gap-0 overflow-hidden rounded-full border-0 bg-transparent p-0 text-[10.5px] leading-none font-medium whitespace-nowrap";
/** The same chip without a dot (`+2`, `closed`, …). */
const LABEL_CHIP_PLAIN =
	"pi-kanban-label pi-kanban-label-plain inline-flex h-[18px] max-w-[130px] items-center overflow-hidden rounded-full border-0 bg-[var(--bg-active)] px-[7px] text-[10.5px] leading-none font-medium whitespace-nowrap text-muted-foreground";

/**
 * The body of one label chip. A SCOPED label (`state::doing`, `priority::high`)
 * reads GitLab style: ONE pill, two flush segments — the scope on the tone's
 * soft tint and the name on the tone's solid fill. There is no `::` glyph on
 * screen: the colour split is the separator. A plain label keeps its dot + text.
 */
function LabelChipBody({ label, tone }: { label: string; tone: string }) {
	if (!isScopedLabel(label)) {
		return (
			<>
				<i className={`size-1.5 shrink-0 rounded-full ${TONE_DOT[tone] ?? TONE_DOT.dim}`} aria-hidden="true" />
				{label}
			</>
		);
	}
	return (
		<>
			<span
				className={`inline-flex flex-none items-center pr-[5px] pl-[7px] font-medium ${TONE_SOFT_BG[tone] ?? TONE_SOFT_BG.dim} ${TONE_TEXT[tone] ?? TONE_TEXT.dim}`}
			>
				{labelScope(label)}
			</span>
			<span
				className={`inline-flex min-w-0 items-center overflow-hidden pr-[7px] pl-[5px] font-semibold text-ellipsis whitespace-nowrap ${TONE_SOLID_BG[tone] ?? TONE_SOLID_BG.dim} ${TONE_ON_SOLID[tone] ?? TONE_ON_SOLID.dim}`}
			>
				{labelName(label)}
			</span>
		</>
	);
}

/** Label popover / filter / board-list order: alphabetical (GitLab lists labels A-Z). */
function sortLabels(labels: readonly string[]): string[] {
	return [...labels].sort((a, b) => a.localeCompare(b));
}

// ---------------------------------------------------------------------------
// CSS (scoped to .pi-kanban-*, host CSS variables with fallbacks)
// ---------------------------------------------------------------------------

const CSS = `
/* pi-panel.kanban — the plugin's own tokens plus the handful of layout rules
   that Tailwind utilities can not express (media-query column / drawer widths,
   the host's keyboard-open height, the mobile filters sheet, the two keyframes
   and reduced motion). Every colour, spacing, radius, border and state is a
   Tailwind utility in web.tsx; the compiled sheet from web.css carries the
   host's tokens into them. Nothing here styles a component's appearance, so no
   rule can shadow a utility. */
.pi-kanban {
  --kb-col-w: 288px;
  --kb-radius-card: 8px;
  --kb-radius-col: 12px;
  --kb-drawer-w: 560px;
  /* the card shadows and the scrim are the only things the host palette can not
     express as a token: both themes override them below */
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
  --kb-card-shadow: 0 1px 2px rgba(15, 23, 42, 0.06);
  --kb-card-shadow-hover: 0 2px 8px rgba(15, 23, 42, 0.12);
  --kb-scrim: rgba(15, 23, 42, 0.28);
}
@keyframes pi-kanban-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.55; }
}
@keyframes pi-kanban-sheet-in {
  from { transform: translateY(16px); opacity: 0; }
  to { transform: none; opacity: 1; }
}

/* column width per breakpoint (the board is horizontal, so this is a media
   query and not a Tailwind step) */
@media (max-width: 1200px) { .pi-kanban { --kb-col-w: 264px; } }
@media (max-width: 1100px) { .pi-kanban-drawer { --kb-drawer-w: 780px; } }
@media (max-width: 900px) { .pi-kanban { --kb-col-w: 240px; } }
@media (max-width: 820px) {
  .pi-kanban { -webkit-tap-highlight-color: transparent; }
  /* the phone keyboard shrinks the visual viewport: pi-web writes --app-h and
     html.keyboard-open, and the drawer / its bottom bar follow */
  html.keyboard-open .pi-kanban-drawer { height: var(--app-h); }
  html.keyboard-open .pi-kanban-detail-meta { bottom: calc(100dvh - var(--app-h)); }
  /* the filters group is row 2 of the wide toolbar and the bottom sheet on a
     phone: the very same DOM, never a copy */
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
    position: sticky;
    bottom: 0;
    margin: 0 -10px;
    padding: 8px 10px calc(12px + env(safe-area-inset-bottom, 0px));
    background: var(--bg-elev);
  }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-sheet-label,
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-filter-chip,
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > [data-kit="btn"],
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-resultcount {
    align-self: flex-start;
  }
  .pi-kanban[data-kanban-filters="open"] .pi-kanban-filters > .pi-kanban-sheet-foot > * { flex: 0 0 auto; }
}
@media (max-width: 640px) { .pi-kanban { --kb-col-w: min(82vw, 320px); } }
@media (prefers-reduced-motion: reduce) {
  .pi-kanban-skel { animation: none; }
  .pi-kanban-card.dragging { transform: none; }
  .pi-kanban [data-kit="btn"],
  .pi-kanban [data-kit="icon-btn"],
  .pi-kanban-card,
  .pi-kanban-col,
  .pi-kanban-card-more,
  .pi-kanban-closed-chip,
  .pi-kanban-cols-tab,
  .pi-kanban-sheet-row,
  .pi-kanban-col-handle,
  .pi-kanban-col-fold,
  .pi-kanban-editable,
  .pi-kanban-editable-hint,
  .pi-kanban-rail-edit,
  .pi-kanban-detail-title,
  .pi-kanban-desc-actions { transition: none; }
  .pi-kanban-sheet { animation: none; }
}
`;

// ---------------------------------------------------------------------------
// Launcher button (`sidebar.actions`)
// ---------------------------------------------------------------------------

/**
 * Tooltips for the plugin's own icon buttons.
 *
 * `IconButton` wraps the shadcn `Button` in a Radix `Tooltip`. The bundle ships
 * its own copy of `radix-ui` (only `react*` stay external per the plugin build
 * contract), so the shell's `TooltipProvider` is a *different* React context:
 * a tooltip without a provider of its own throws. Each contribution therefore
 * mounts the same provider with the shell's delay around its tree.
 */
function KanbanTooltipRoot({ children }: { children: ReactNode }) {
	return <TooltipProvider delayDuration={TOOLTIP_DELAY_MS}>{children}</TooltipProvider>;
}

function KanbanActionButton({ host }: SlotProps) {
	const open = host.view?.id === KANBAN_PANEL_ID;
	return (
		<KanbanTooltipRoot>
			<style data-plugin-css="pi-panel.kanban">{kanbanTw}</style>
			<style>{CSS}</style>
			<Btn
				variant="outline"
				className="pi-kanban-action w-full justify-start rounded-md px-2 text-[11px] aria-pressed:border-primary-border aria-pressed:bg-primary-soft aria-pressed:text-primary"
				title="Kanban board"
				aria-pressed={open}
				onClick={() => host.view?.toggle(KANBAN_PANEL_ID)}
			>
				<Columns3 size={12} />
				<span>Kanban</span>
			</Btn>
		</KanbanTooltipRoot>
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
	onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>, item: KanbanItemView): void;
}

function BoardCard({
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
}: CardProps) {
	const due = dueState(item.dueDate, now);
	const assignees = item.assignees.slice(0, 3);
	const extraAssignees = item.assignees.length - assignees.length;
	const labels = item.labels.slice(0, 3);
	const extraLabels = item.labels.length - labels.length;
	const showChipRow = labels.length > 0 || extraLabels > 0 || assignees.length > 0;
	const showMetaRow =
		due !== "none" || item.weight !== undefined || item.children.length > 0 || item.comments > 0;
	const key = itemKeyOf(item.project, item.number);
	const closed = item.archived === true;
	// the card surface: canvas → column → card flips between themes, so the
	// surface is `bg-card dark:bg-secondary` (light `--bg-elev`, dark `--bg-elev-2`)
	const surface = selected
		? "border-primary shadow-[0_0_0_1px_var(--accent-soft),var(--kb-card-shadow)]"
		: "border-border shadow-[var(--kb-card-shadow)] hover:border-input hover:shadow-[var(--kb-card-shadow-hover)]";
	return (
		<Card
			className={`pi-kanban-card group/card relative flex cursor-pointer flex-col gap-[5px] min-h-[64px] rounded-[var(--kb-radius-card)] border bg-card p-[9px_10px] ring-0 text-left max-[820px]:p-3 transition-[background,border-color,box-shadow,transform] duration-100 select-none touch-pan-y hover:bg-accent dark:bg-secondary ${surface}${dragging ? " dragging rotate-[1.5deg] opacity-40" : ""}`}
			data-kanban-card={itemKeyOf(item.project, item.number)}
			onClick={() => onOpen(item)}
			onPointerDown={(event) => onDragStart(event, item)}
		>
			<div className="flex min-w-0 items-center gap-1.5 max-[820px]:pr-[34px]">
				<span className="pi-kanban-num flex-none font-mono text-[10.5px] text-muted-foreground">
					{showProject ? `${item.project}#${item.number}` : `#${item.number}`}
				</span>
				{closed && (
					<Badge variant="secondary" className={LABEL_CHIP_PLAIN} title="closed (archived)">
						closed
					</Badge>
				)}
			</div>
			{/* the card's own control: a real `Button` (never a `role="button"` box with
			    buttons nested inside it), so Enter/Space open the drawer and h/l walk
			    the lists without a nested-interactive a11y hole */}
			<Button
				type="button"
				variant="ghost"
				className="pi-kanban-card-open h-auto w-full min-w-0 cursor-pointer justify-start gap-0 whitespace-normal rounded-sm border-0 bg-transparent p-0 text-left font-semibold hover:bg-transparent dark:hover:bg-transparent"
				aria-label={`${key} ${item.title}`}
				title="Drag to label · Enter to open · h/l labels the adjacent list"
				onClick={(event) => {
					event.stopPropagation();
					onOpen(item);
				}}
				onKeyDown={(event) => onKeyDown(event, item)}
			>
				<span
					className={`pi-kanban-card-title line-clamp-2 overflow-hidden text-[13px] leading-[1.35] font-semibold whitespace-normal [overflow-wrap:anywhere] max-[820px]:pr-[34px] ${done ? "text-muted-foreground" : "text-foreground"}`}
				>
					{item.title}
				</span>
			</Button>
			{showChipRow && (
				<div className="flex min-w-0 flex-wrap items-center gap-1">
					{labels.map((label) => (
						<Badge
							key={label}
							variant="secondary"
							className={isScopedLabel(label) ? LABEL_CHIP_SCOPED : LABEL_CHIP}
							title={label}
						>
							<LabelChipBody label={label} tone={labelTone(label)} />
						</Badge>
					))}
					{extraLabels > 0 && (
						<Badge
							variant="secondary"
							className={LABEL_CHIP_PLAIN}
							title={item.labels.slice(3).join(", ")}
						>
							+{extraLabels}
						</Badge>
					)}
					{assignees.length > 0 && (
						<span className="ml-auto flex items-center" title={item.assignees.join(", ")}>
							{assignees.map((assignee) => (
								<Avatar
									key={assignee}
									className={`size-[18px] -ml-[5px] border border-card first:ml-0 after:hidden dark:border-secondary ${
										assignee === meId ? "border-primary-soft bg-primary-soft" : ""
									}`}
								>
									<AvatarFallback
										className={`bg-[var(--bg-active)] text-[9px] font-bold text-muted-foreground ${
											assignee === meId ? "bg-primary-soft text-primary" : ""
										}`}
									>
										{avatarInitial(assignee)}
									</AvatarFallback>
								</Avatar>
							))}
							{extraAssignees > 0 && (
								<Avatar className="size-[18px] -ml-[5px] border border-card first:ml-0 after:hidden dark:border-secondary">
									<AvatarFallback className="bg-[var(--bg-active)] text-[9px] font-bold text-muted-foreground">
										+{extraAssignees}
									</AvatarFallback>
								</Avatar>
							)}
						</span>
					)}
				</div>
			)}
			{showMetaRow && (
				<div className="flex flex-wrap items-center gap-2 text-[10.5px] text-muted-foreground tabular-nums">
					{due !== "none" && (
						<span
							className={`inline-flex items-center gap-[3px] ${
								done
									? "text-muted-foreground opacity-85"
									: due === "overdue"
										? "font-semibold text-destructive-foreground"
										: due === "today" || due === "soon"
											? "text-warning"
											: ""
							}`}
							title={`Due ${item.dueDate}`}
						>
							<Calendar size={11} />
							{item.dueDate}
						</span>
					)}
					{item.weight !== undefined && (
						<span className="inline-flex items-center gap-[3px]" title={`weight ${item.weight}`}>
							w{item.weight}
						</span>
					)}
					{item.children.length > 0 && (
						<span className="inline-flex items-center gap-[3px]" title={`${item.children.length} child item(s)`}>
							<CornerDownRight size={11} />
							{item.children.length}
						</span>
					)}
					{item.comments > 0 && (
						<span className="inline-flex items-center gap-[3px]" title={`${item.comments} comment(s)`}>
							<MessageSquare size={11} />
							{item.comments}
						</span>
					)}
				</div>
			)}
			{/* Close / Reopen and Delete are no longer card buttons: they live in the
			    item drawer (the card keeps its chips, meta, drag and `⋮` sheet) */}
		</Card>
	);
}

// ---------------------------------------------------------------------------
// New item form (inside the drawer)
// ---------------------------------------------------------------------------

interface NewItemFormProps {
	payload: BoardPayload;
	busy: boolean;
	defaultProject: string;
	/** labels preselected from a list's `＋` button (`labels: [column.label]`) */
	defaultLabels?: string[];
	onCreate(input: {
		project: string;
		title: string;
		description: string;
		labels: string[];
	}): void;
	onCancel(): void;
	/** reports the draft state so the scrim does not discard typed text */
	onDirtyChange?(dirty: boolean): void;
}

function NewItemForm({
	payload,
	busy,
	defaultProject,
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
		onCreate({
			project: projectId,
			title: title.trim(),
			description,
			labels: labelsFromText(labelsText),
		});
	};

	const dirty = title.trim().length > 0 || description.trim().length > 0 || labelsText.trim().length > 0;
	return (
		<AppDialog
			open
			busy={busy}
			// a dirty draft is never discarded by Escape / an outside click / the ×
			// button: Cancel (or Create) is the only way out while text is typed
			onOpenChange={(next) => {
				if (next) return;
				if (dirty) return;
				onCancel();
			}}
			title="New item"
			titleId="pi-kanban-new-title"
			closeLabel="Cancel"
			className="pi-kanban-dialog pi-kanban-dialog-new max-h-[calc(100dvh-2rem)] w-full max-w-[min(560px,calc(100%-2rem))] overflow-y-auto sm:max-w-[560px]"
			bodyClassName="flex min-w-0 flex-col gap-3"
			footer={
				payload.projects.length > 0 ? (
					<>
						<Btn variant="outline" onClick={onCancel}>
							Cancel
						</Btn>
						<Btn variant="default" disabled={busy} onClick={submit}>
							{busy ? "Creating…" : "Create item"}
						</Btn>
					</>
				) : undefined
			}
		>
			{payload.projects.length === 0 ? (
				<div className="text-[10.5px] text-faint">
					No project yet — create one first, then add an item to it.
				</div>
			) : (
				<>
					<Field label="Project" htmlFor="pi-kanban-new-project">
						<Select value={projectId} onValueChange={setProjectId}>
							<SelectTrigger
								id="pi-kanban-new-project"
								className={`${SELECT_TRIGGER} w-full`}
								aria-label="Project"
							>
								<SelectValue placeholder="Select a project" />
							</SelectTrigger>
							<SelectContent>
								<SelectGroup>
									{payload.projects.map((project) => (
										<SelectItem key={project.id} value={project.id}>
											{project.name}
										</SelectItem>
									))}
								</SelectGroup>
							</SelectContent>
						</Select>
					</Field>
					<Field label="Title" htmlFor="pi-kanban-new-title-input">
						<Input
							id="pi-kanban-new-title-input"
							className={DIALOG_INPUT}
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
					</Field>
					<Field label="Labels" htmlFor="pi-kanban-new-labels">
						<Input
							id="pi-kanban-new-labels"
							className={DIALOG_INPUT}
							value={labelsText}
							placeholder="bug, web (comma separated)"
							aria-label="Labels"
							onChange={(event: ChangeEvent<HTMLInputElement>) => setLabelsText(event.target.value)}
						/>
					</Field>
					<Field label="Description" htmlFor="pi-kanban-new-description">
						<Textarea
							id="pi-kanban-new-description"
							className="min-h-20 resize-y text-xs max-[820px]:text-base"
							value={description}
							placeholder="Optional details (markdown)"
							onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setDescription(event.target.value)}
						/>
					</Field>
					{error !== null && <div className="text-[11px] text-warning">{error}</div>}
				</>
			)}
		</AppDialog>
	);
}

// ---------------------------------------------------------------------------
// Add list (inside a kit dialog)
// ---------------------------------------------------------------------------

interface AddListDialogProps {
	/** the project's label pool (registered labels + labels in use), alphabetical */
	labels: readonly string[];
	/** the label lists the board already has (their labels are disabled) */
	lists: readonly BoardList[];
	busy: boolean;
	onAdd(label: string): void;
	onClose(): void;
}

/**
 * Add list — GitLab's "Add list" picker: a searchable list of the project's
 * labels (an existing label list is shown but can not be added twice) plus a
 * "new label" row for a label nobody uses yet. Picking one appends a board list
 * for it (`project_update { patch: { board: { lists } } }`).
 */
function AddListDialog({ labels, lists, busy, onAdd, onClose }: AddListDialogProps) {
	const [query, setQuery] = useState("");
	const taken = lists.map((list) => (list.label ?? "").trim()).filter((label) => label.length > 0);
	const isTaken = (label: string): boolean =>
		taken.some((entry) => entry.toLowerCase() === label.trim().toLowerCase());
	const needle = query.trim().toLowerCase();
	const options = labels.filter((label) => (needle.length === 0 ? true : label.toLowerCase().includes(needle)));
	const fresh = query.trim();
	const canCreate = fresh.length > 0 && !labels.some((label) => label.toLowerCase() === needle) && !isTaken(fresh);
	const submit = (label: string): void => {
		const value = label.trim();
		if (value.length === 0 || isTaken(value)) return;
		onAdd(value);
	};
	return (
		<AppDialog
			open
			busy={busy}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
			title="Add list"
			titleId="pi-kanban-addlist-title"
			closeLabel="Cancel"
			className="pi-kanban-dialog pi-kanban-dialog-addlist w-full max-w-[min(440px,calc(100%-2rem))] sm:max-w-[440px]"
			bodyClassName="flex min-w-0 flex-col gap-2"
			footer={
				<Btn variant="outline" onClick={onClose}>
					Cancel
				</Btn>
			}
		>
			<Command shouldFilter={false} className="rounded-sm bg-popover p-0 text-xs text-popover-foreground">
				<CommandInput
					className="pi-kanban-addlist-filter h-7 w-full border-0 bg-transparent px-0 text-xs text-foreground"
					autoFocus
					placeholder="Filter or add a label…"
					aria-label="Filter or add a label"
					list="pi-kanban-addlist-pool"
					value={query}
					onValueChange={setQuery}
					onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
						if (event.key === "Escape") {
							event.preventDefault();
							onClose();
							return;
						}
						if (event.key !== "Enter" || fresh.length === 0) return;
						event.preventDefault();
						submit(fresh);
					}}
				/>
				<CommandList className="pi-kanban-addlist-list max-h-[240px]">
					{options.map((option) => (
						<CommandItem
							key={option}
							value={option}
							disabled={isTaken(option)}
							className="pi-kanban-addlist-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground"
							data-list-taken={isTaken(option) ? "true" : "false"}
							onSelect={() => submit(option)}
						>
							<i
								className={`size-1.5 flex-none rounded-full ${TONE_DOT[labelTone(option)] ?? TONE_DOT.dim}`}
								aria-hidden="true"
							/>
							{option}
							{isTaken(option) && <span className="ml-auto text-[10.5px] text-faint">already a list</span>}
						</CommandItem>
					))}
					{options.length === 0 && !canCreate && (
						<span className="block px-[7px] py-1.5 text-[11px] text-faint">No labels yet.</span>
					)}
					{canCreate && (
						<CommandItem
							value={`add:${fresh}`}
							className="pi-kanban-addlist-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground"
							onSelect={() => submit(fresh)}
						>
							＋ Add list for “{fresh}”
						</CommandItem>
					)}
				</CommandList>
				<datalist id="pi-kanban-addlist-pool">
					{labels.map((label) => (
						<option key={label} value={label} />
					))}
				</datalist>
			</Command>
		</AppDialog>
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
	}, [base.id, base.name, base.description]);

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

	const dirty = projectFormDirty(base, values);
	return (
		<AppDialog
			open
			busy={busy}
			onOpenChange={(next) => {
				if (next) return;
				if (dirty) return;
				onClose();
			}}
			title={mode === "new" ? "New project" : `Project ${project?.id ?? ""}`}
			titleId="pi-kanban-project-title"
			closeLabel="Cancel"
			className="pi-kanban-dialog pi-kanban-dialog-project max-h-[calc(100dvh-2rem)] w-full max-w-[min(560px,calc(100%-2rem))] overflow-y-auto sm:max-w-[560px]"
			bodyClassName="flex min-w-0 flex-col gap-3"
			footer={
				<>
					{mode === "edit" && onDelete !== undefined && (
						<Btn
							variant="destructive"
							className="mr-auto"
							disabled={deleting || busy}
							onClick={() => void remove()}
						>
							Delete project
						</Btn>
					)}
					{dirty && mode === "edit" && (
						<span className="mr-auto text-[10.5px] text-faint">unsaved changes</span>
					)}
					<Btn variant="outline" onClick={onClose}>
						Cancel
					</Btn>
					<Btn variant="default" disabled={busy} onClick={save}>
						{busy ? "Saving…" : mode === "new" ? "Create project" : "Save changes"}
					</Btn>
				</>
			}
		>
			<Field label="Name" htmlFor="pi-kanban-project-name">
				<Input
					id="pi-kanban-project-name"
					className={DIALOG_INPUT}
					value={values.name}
					autoFocus
					placeholder="e.g. yvault"
					onChange={(event: ChangeEvent<HTMLInputElement>) => set("name", event.target.value)}
				/>
			</Field>
			{mode === "new" && (
				<Field
					label="Id"
					htmlFor="pi-kanban-project-id"
					hint={
						projectIdPreview(values.id) === "" ? undefined : projectIdPreview(values.id) === values.id.trim() ? (
							`saved as ${projectIdPreview(values.id)}`
						) : (
							`will be saved as ${projectIdPreview(values.id)} (ids are lowercase slugs)`
						)
					}
				>
					<Input
						id="pi-kanban-project-id"
						className={DIALOG_INPUT}
						value={values.id}
						placeholder="optional slug (default: from the name)"
						onChange={(event: ChangeEvent<HTMLInputElement>) => set("id", event.target.value)}
					/>
				</Field>
			)}
			<Field label="Description" htmlFor="pi-kanban-project-description">
				<Textarea
					id="pi-kanban-project-description"
					className="min-h-16 resize-y text-xs max-[820px]:text-base"
					value={values.description}
					placeholder="Optional — what this project is about"
					onChange={(event: ChangeEvent<HTMLTextAreaElement>) => set("description", event.target.value)}
				/>
			</Field>
			{error !== null && <div className="text-[11px] text-warning">{error}</div>}
			{confirm !== null && (
				<div
					className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-sm border border-warning-border bg-warning-soft px-[9px] py-[7px] text-[11.5px] text-foreground"
					role="alert"
				>
					<span className="inline-flex flex-none text-warning">
						<TriangleAlert size={12} />
					</span>
					<span className="min-w-0 flex-[1_1_auto]">{confirm.message}</span>
					<Btn variant="destructive" disabled={deleting} onClick={() => void removeAnyway()}>
						Delete project ({confirm.items} item{confirm.items === 1 ? "" : "s"})
					</Btn>
					<Btn variant="outline" onClick={() => setConfirm(null)}>
						Cancel
					</Btn>
				</div>
			)}
		</AppDialog>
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
		<AppDialog
			open
			busy={busy}
			onOpenChange={(next) => {
				if (!next) onCancel();
			}}
			title={title}
			description={text}
			titleId={CONFIRM_TITLE_ID}
			descriptionId={CONFIRM_TEXT_ID}
			closeLabel="Cancel"
			className="pi-kanban-dialog pi-kanban-dialog-confirm max-h-[calc(100dvh-2rem)] w-full max-w-[min(420px,calc(100%-2rem))] overflow-y-auto sm:max-w-[420px]"
			bodyClassName="flex min-w-0 flex-col gap-2.5"
			footer={
				<>
					<Btn variant="outline" autoFocus ref={cancelRef} onClick={onCancel}>
						Cancel
					</Btn>
					<Btn variant="destructive" disabled={busy} onClick={onConfirm}>
						{busy ? "Deleting…" : confirmLabel}
					</Btn>
				</>
			}
		>
			{warning !== null && warning !== undefined && (
				<div
					className="flex min-w-0 items-start gap-1.5 rounded-sm border border-warning-border bg-warning-soft px-[9px] py-[7px] text-[11.5px] text-foreground [overflow-wrap:anywhere]"
					role="alert"
				>
					<span className="inline-flex flex-none text-warning">
						<TriangleAlert size={12} />
					</span>
					<span className="min-w-0 flex-[1_1_auto]">{warning}</span>
				</div>
			)}
			{error !== null && error !== undefined && (
				<div className="text-[11px] text-warning" role="alert">
					{error}
				</div>
			)}
		</AppDialog>
	);
}

// ---------------------------------------------------------------------------
// Markdown (the small GFM subset parsed by ui.ts, rendered as React elements)
// ---------------------------------------------------------------------------

/**
 * The rendered-markdown typography. The container carries `pi-kanban-md` as a
 * marker only: the host `web/src/styles.css` styles `.markdown *` from an
 * *unlayered* rule, which would outrank every Tailwind utility inside it, so the
 * plugin's markdown drops the host class and brings its own utilities.
 */
const MD_PARA = "text-[13.5px] leading-[1.6] text-foreground max-[820px]:text-[15.5px] max-[820px]:leading-[1.65]";
const MD_HEADING_SIZE: Record<number, string> = {
	1: "text-[17px]",
	2: "text-[15.5px]",
	3: "text-[14.5px]",
	4: "text-[13.5px]",
	5: "text-[13.5px]",
	6: "text-[13.5px]",
};

function renderInline(spans: readonly MdInline[]): ReactNode[] {
	return spans.map((span, index) => {
		switch (span.kind) {
			case "text":
				return span.text;
			case "br":
				return <br key={index} />;
			case "code":
				return (
					<code
						className="pi-kanban-md-inline-code rounded-xs bg-secondary px-1 py-px font-mono text-[0.92em] text-foreground"
						key={index}
					>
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
					<a
						className="pi-kanban-md-link text-[var(--blue)] underline underline-offset-2 hover:text-foreground"
						href={href}
						target="_blank"
						rel="noopener noreferrer"
						key={index}
					>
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
		return (
			<span className="pi-kanban-md-brokenimg flex items-center gap-1.5 rounded-sm border border-dashed border-border px-2.5 py-2 text-xs text-faint">
				⚠ {alt || src}
			</span>
		);
	}
	return (
		<img
			className="pi-kanban-md-img block h-auto max-w-full rounded-sm border border-border"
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
				<p className={`pi-kanban-md-p m-0 ${MD_PARA}`} key={index}>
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
				<Tag
					className={`pi-kanban-md-h m-0 font-semibold leading-[1.3] text-foreground ${MD_HEADING_SIZE[level]}`}
					data-level={level}
					key={index}
				>
					{renderInline(block.spans)}
				</Tag>
			);
		}
		case "code":
			return (
				<pre
					className="pi-kanban-md-code m-0 overflow-x-auto rounded-sm border border-border bg-background px-[11px] py-[9px] font-mono text-xs leading-[1.5] whitespace-pre text-foreground [tab-size:2] max-[820px]:text-[13px] max-[820px]:leading-[1.55]"
					title={block.lang.length > 0 ? block.lang : undefined}
					key={index}
				>
					<code>{block.text}</code>
				</pre>
			);
		case "list": {
			const items = block.items.map((entry, itemIndex) => (
				<li
					className={`pi-kanban-md-li ${MD_PARA}`}
					data-depth={entry.depth}
					key={itemIndex}
				>
					{entry.task !== null && (
						<span className="inline-block w-[13px] text-faint" aria-hidden="true">
							{entry.task ? "☑" : "☐"}
						</span>
					)}
					{renderInline(entry.spans)}
				</li>
			));
			const listClass = `flex flex-col gap-1 pl-5 ${block.ordered ? "list-decimal" : "list-disc"}`;
			return block.ordered ? (
				<ol className={`pi-kanban-md-ol ml-0 ${listClass}`} start={block.start} key={index}>
					{items}
				</ol>
			) : (
				<ul className={`pi-kanban-md-ul ml-0 ${listClass}`} key={index}>
					{items}
				</ul>
			);
		}
		case "quote":
			return (
				<blockquote
					className={`pi-kanban-md-quote m-0 border-l-2 border-input py-0.5 pl-[11px] text-muted-foreground ${MD_PARA}`}
					key={index}
				>
					{renderInline(block.spans)}
				</blockquote>
			);
		case "hr":
			return <hr className="pi-kanban-md-hr my-1 border-0 border-t border-border" key={index} />;
		case "image":
			return <MdImage alt={block.alt} src={block.src} key={index} />;
		default:
			return null;
	}
}

/** Renders markdown as React elements: text is escaped by React, never innerHTML. */
function Markdown({ text }: { text: string }) {
	const blocks = useMemo(() => parseMarkdown(text), [text]);
	return (
		<div className="pi-kanban-md flex min-w-0 flex-col gap-2.5 [overflow-wrap:anywhere]">
			{blocks.map(renderMdBlock)}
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
	/** commits a form values object (default: the panel's current draft) */
	save(values?: ItemFormValues): void;
	/** save the item's labels (add / remove a label: `update { labels }`) */
	setLabels(next: string[]): void;
	setAssignees(next: string[]): void;
	setParent(parent: number | null): void;
	addChild(number: number): void;
	removeChild(number: number): void;
	addComment(body: string): void;
	link(type: string, item: number): void;
	unlink(type: string, item: number): void;
	setArchived(archived: boolean): void;
	/** asks for the item's delete confirmation (the panel's kit modal opens) */
	requestDelete(): void;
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
}

/** the fields the detail drawer edits inline (display state → one editor) */
type DrawerEdit = "title" | "description" | "weight" | "parent";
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
}: ItemDrawerProps) {
	const item = data.view.item;
	// the drawer is a modal dialog: focus moves into it on open, so Escape
	// belongs to the drawer (and not to the host's "leave the main view").
	const rootRef = useRef<HTMLDivElement | null>(null);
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
	// the header's Edit mode: the title and the description are ONE form (both
	// editors open at once, one Save) — the rail's fields keep their own inline
	// editors below
	const [editing, setEditing] = useState(false);
	const [titleDraft, setTitleDraft] = useState("");
	const [descDraft, setDescDraft] = useState("");
	// the Activity feed: which halves show and in which direction
	const [showComments, setShowComments] = useState(true);
	const [showHistory, setShowHistory] = useState(true);
	const [activityOrder, setActivityOrder] = useState<"newest" | "oldest">("newest");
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
	// not throw it away.
	const dirty = formDirty(base, form) || edit !== null || editing || pop !== null || adding !== null;
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);

	// the rail is a permanent column on wide screens, a collapsible block below 820px
	useEffect(() => {
		const query = window.matchMedia("(max-width: 820px)");
		const sync = (): void => setWide(drawerRailOpen(window.innerWidth));
		sync();
		query.addEventListener("change", sync);
		return () => query.removeEventListener("change", sync);
	}, []);

	// the popovers dismiss themselves: Radix `Popover` owns the outside click and
	// Escape (a click on one of the pop-over triggers is let through so the
	// trigger's own toggle wins), and the effect below hands focus back
	// once an editor closes, focus goes back to the value it was opened from (or
	// to the header's Edit button when the Edit mode closes)
	useEffect(() => {
		if (edit !== null || pop !== null || editing || returnFocusRef.current === null) return;
		const field = returnFocusRef.current;
		returnFocusRef.current = null;
		rootRef.current?.querySelector<HTMLElement>(`[data-kb-field="${field}"]`)?.focus();
	}, [edit, pop, editing]);

	const mine = item.assignees.includes(meId);
	const progress = useMemo(() => childProgress(data.childItems), [data.childItems]);
	const progressPct = progress.total === 0 ? 0 : Math.round((progress.done / progress.total) * 100);
	const showRailBody = wide || railOpen;
	// the one merged feed: comments + history (the comment events are dropped, so
	// a comment never prints twice), ordered by the Activity controls
	const activity = useMemo(
		() =>
			mergeActivity(data.view.comments, data.view.events, {
				showComments,
				showHistory,
				order: activityOrder,
			}),
		[data.view.comments, data.view.events, showComments, showHistory, activityOrder],
	);
	const railSummary = [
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
		// the panel's kit ConfirmDialog opens (title, the not-closed warning, the
		// failure inline and the conflict re-snapshot all live there)
		actions.requestDelete();
	};

	const startEditing = (): void => {
		setFormError(null);
		// the drafts come from the form (the newest value), never from the server
		// view: a single-field editor commits on this button's mousedown and the item
		// only refreshes once that save returns — an open textarea has not committed
		// at all. `item` is behind in both cases, so seeding from it would show the
		// old value and Save would write that back
		setTitleDraft(editRef.current === "title" ? editDraft : form.title);
		setDescDraft(editRef.current === "description" ? editDraft : form.description);
		// a single-field editor hands its field over to the Edit mode
		editRef.current = null;
		setEdit(null);
		setEditing(true);
	};

	const cancelEditing = (): void => {
		setFormError(null);
		setEditing(false);
		returnFocusRef.current = "edit";
	};

	/** commit the header Edit mode: title + description in one patch */
	const saveEditing = (): void => {
		const values: ItemFormValues = { ...base, title: titleDraft, description: descDraft };
		const problem = validateForm(values);
		if (problem !== null) {
			setFormError(problem);
			return;
		}
		setFormError(null);
		setEditing(false);
		returnFocusRef.current = "edit";
		actions.setForm(values);
		actions.save(values);
	};

	const renderPop = (field: DrawerPop): ReactNode => {
		const pool = field === "assignees" ? assigneePool : labelPool;
		const current = field === "assignees" ? item.assignees : item.labels;
		const query = popQuery.trim();
		// labels: one flat alphabetical list; picking a scoped label drops its
		// same-scope siblings (any scope, `state::*` included)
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
			<PopoverContent
				id={`pi-kanban-pop-${field}`}
				align="end"
				side="bottom"
				sideOffset={6}
				role="dialog"
				aria-label={`Edit ${field}`}
				className="pi-kanban-pop w-[260px] max-w-[min(300px,82vw)] gap-1 rounded-sm border border-input bg-popover p-1.5 shadow-[var(--shadow-pop)]"
				onCloseAutoFocus={(event) => event.preventDefault()}
				onInteractOutside={(event) => {
					// a click on one of the popover's own triggers is not "outside": the
					// trigger toggles the popover itself (openPop), so let it through
					const target = event.target;
					if (target instanceof Element && target.closest("[data-kb-pop-toggle]") !== null) {
						event.preventDefault();
					}
				}}
				onKeyDown={(event: ReactKeyboardEvent<HTMLDivElement>) => {
					if (event.key !== "Escape") return;
					event.preventDefault();
					event.stopPropagation();
					closePop();
				}}
			>
				<Command shouldFilter={false} className="rounded-sm bg-popover p-0 text-xs text-popover-foreground">
					<CommandInput
						className="pi-kanban-pop-filter h-7 w-full border-0 bg-transparent px-0 text-xs text-foreground"
						autoFocus
						placeholder="Filter or add…"
						aria-label={`Filter ${field}`}
						list={field === "labels" ? "pi-kanban-label-pool" : undefined}
						value={popQuery}
						onValueChange={setPopQuery}
						onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
							// Enter toggles the typed value itself (adding it when it is new);
							// cmdk's own Enter selection is skipped because the default is prevented
							if (event.key !== "Enter" || query.length === 0) return;
							event.preventDefault();
							setPopSel(toggle(popSel, query));
						}}
					/>
					<CommandList className="pi-kanban-pop-list max-h-[200px]">
						{options.map((option) => (
							<CommandItem
								key={option}
								value={option}
								className="pi-kanban-pop-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground"
								data-checked={popSel.includes(option) ? "true" : "false"}
								onSelect={() => setPopSel(toggle(popSel, option))}
							>
								{field === "assignees" ? (
									<Avatar className="size-3.5 flex-none after:hidden">
										<AvatarFallback className="bg-[var(--bg-active)] text-[8px] font-bold text-muted-foreground">
											{avatarInitial(option)}
										</AvatarFallback>
									</Avatar>
								) : (
									<i
										className={`size-1.5 flex-none rounded-full ${TONE_DOT[labelTone(option)] ?? TONE_DOT.dim}`}
										aria-hidden="true"
									/>
								)}
								{field === "assignees" ? shortActor(option) : option}
							</CommandItem>
						))}
						{canAdd && (
							<CommandItem
								value={`add:${query}`}
								className="pi-kanban-pop-opt flex w-full cursor-pointer items-center gap-[7px] rounded-sm px-[7px] py-[5px] text-left text-xs text-muted-foreground aria-selected:text-foreground"
								data-checked={popSel.includes(query) ? "true" : "false"}
								onSelect={() => setPopSel(toggle(popSel, query))}
							>
								＋ Add “{query}”
							</CommandItem>
						)}
					</CommandList>
					<div className="pi-kanban-pop-foot sticky bottom-0 flex items-center gap-1 border-t border-border bg-popover pt-1">
						<Btn variant="default" size="sm" className="h-[26px]" disabled={busy || !popDirty} onClick={applyPop}>
							Apply
						</Btn>
						<Btn variant="outline" size="sm" className="h-[26px]" onClick={closePop}>
							Cancel
						</Btn>
					</div>
				</Command>
				{field === "labels" && (
					<datalist id="pi-kanban-label-pool">
						{pool.map((label) => (
							<option key={label} value={label} />
						))}
					</datalist>
				)}
			</PopoverContent>
		);
	};

	/**
	 * One rail group (Assignees / Labels) with its edit popover: the pencil and
	 * every chip open the same `Popover` (anchored to the group); its content is
	 * `renderPop(field)`, portaled to `document.body` — which is why the popover
	 * reads host tokens only (the plugin's `--kb-*` live on `.pi-kanban`).
	 */
	const railSection = (field: DrawerPop, title: string, edit: ReactNode, chips: ReactNode): ReactNode => (
		<Popover
			open={pop === field}
			onOpenChange={(open) => {
				if (!open) closePop();
			}}
		>
			<PopoverAnchor asChild>
				<div className="group/rail relative flex min-w-0 flex-col gap-1.5">
					<div className="flex min-w-0 items-center gap-1">
						<span className="min-w-0 flex-[1_1_auto] text-[10px] font-bold tracking-[0.06em] text-faint uppercase">
							{title}
						</span>
						{edit}
					</div>
					<div className="flex min-w-0 flex-wrap items-center gap-1">{chips}</div>
				</div>
			</PopoverAnchor>
			{renderPop(field)}
		</Popover>
	);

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
				className={`group/editable ${EDITABLE}${extra.className ?? ""}`}
				data-kb-field={field}
				title={extra.title ?? `Edit ${label}`}
				aria-label={label}
				onClick={() => beginEdit(field, value)}
			>
				<span
					className={
						extra.className?.includes("empty") === true
							? "truncate border-b border-dashed border-input text-faint"
							: "truncate"
					}
				>
					{text}
				</span>
				<i className={EDITABLE_HINT} aria-hidden="true">
					<Pencil size={10} />
				</i>
			</button>
		);

	return (
		<div
			ref={rootRef}
			className="pi-kanban-drawer absolute top-0 right-0 bottom-0 z-20 flex w-[min(var(--kb-drawer-w),100%)] flex-col border-l border-border bg-card shadow-[var(--shadow-sheet)] [--kb-drawer-w:880px] max-[820px]:fixed max-[820px]:inset-0 max-[820px]:h-[100dvh] max-[820px]:w-full max-[820px]:border-l-0 max-[820px]:pt-[env(safe-area-inset-top,0px)]"
			data-kanban-detail={item.id}
			role="dialog"
			aria-modal="true"
			tabIndex={-1}
		>
			<div className="flex min-h-11 min-w-0 flex-none items-center gap-2 border-b border-border px-3 py-2.5">
				<div className="flex min-w-0 flex-[1_1_auto] items-baseline gap-1.5 overflow-hidden text-xs whitespace-nowrap text-ellipsis text-muted-foreground">
					<span
						className="pi-kanban-detail-key flex-none truncate font-mono text-[10.5px] text-muted-foreground"
						title={`${item.project}#${item.number}`}
					>
						{item.project}#{item.number}
					</span>
				</div>
				<Btn
					variant="ghost"
					className="pi-kanban-detail-edit max-[820px]:h-11"
					data-kb-field="edit"
					title={
						editing ? "Stop editing the title and description" : "Edit the title and description"
					}
					aria-pressed={editing}
					onClick={() => (editing ? cancelEditing() : startEditing())}
				>
					<Pencil size={11} />
					Edit
				</Btn>
				{/* the item's own actions moved off the article: claim / close / delete —
				    the same actions the meta row carried, without a new RPC */}
				<DropdownMenu modal={false}>
					<DropdownMenuTrigger asChild>
						<IconButton
							label="Item actions"
							tooltip="Item actions"
							icon={<EllipsisVertical />}
							className="pi-kanban-detail-menu-btn max-[820px]:h-11"
						/>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						aria-label="Item actions"
						align="end"
						className="pi-kanban-detail-menu-content w-auto min-w-[168px]"
					>
						<DropdownMenuItem
							disabled={busy}
							onSelect={() => (mine ? actions.release() : actions.claim())}
						>
							{mine ? "Release" : "Claim"}
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={busy}
							title={
								item.archived === true
									? "Reopen this item (unarchive it)"
									: "Close this item (hide it from the board)"
							}
							onSelect={() => actions.setArchived(item.archived !== true)}
						>
							{item.archived === true ? "Reopen" : "Close"}
						</DropdownMenuItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem variant="destructive" disabled={busy} onSelect={openDeleteConfirm}>
							Delete…
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<IconButton
					label="Reload from disk"
					icon={<RefreshCw />}
					disabled={busy}
					onClick={() => actions.reload()}
				/>
				<IconButton label="Close" tooltip="Close (Esc)" icon={<X />} onClick={() => actions.close()} />
			</div>

			<div className="pi-kanban-drawer-body pi-kanban-detail-body grid grid-cols-[minmax(0,1fr)_232px] items-start gap-0 overflow-y-auto bg-[linear-gradient(to_left,var(--bg)_232px,var(--border)_232px,var(--border)_233px,transparent_233px)] p-0 max-[820px]:grid-cols-1 max-[820px]:bg-none max-[820px]:pb-[calc(96px+env(safe-area-inset-bottom,0px))]">
				<div className="pi-kanban-article flex min-w-0 flex-col gap-[18px] px-7 pt-[22px] pb-8 text-[13px] leading-[1.55] max-[820px]:gap-4 max-[820px]:p-[16px_16px_24px] max-[640px]:p-[14px_12px_20px]">
					<h2 className="m-0 max-w-[560px] min-w-0">
						{edit === "title" || editing ? (
							<Input
								className="pi-kanban-title-input -m-0.5 h-auto w-full max-w-[560px] rounded-sm border border-primary-border bg-secondary px-1.5 py-0.5 text-xl leading-[1.25] font-semibold text-foreground placeholder:text-faint focus:shadow-[0_0_0_2px_var(--accent-soft)] max-[820px]:h-10 max-[820px]:text-[18px]"
								autoFocus
								aria-label="Title"
								value={editing ? titleDraft : editDraft}
								placeholder="(untitled)"
								onChange={(event: ChangeEvent<HTMLInputElement>) =>
									(editing ? setTitleDraft : setEditDraft)(event.target.value)
								}
								onBlur={editing ? undefined : commitEdit}
								onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>) => {
									if (event.key === "Enter") {
										event.preventDefault();
										if (editing) saveEditing();
										else commitEdit();
									} else if (event.key === "Escape") {
										event.preventDefault();
										if (editing) cancelEditing();
										else cancelEdit();
									}
								}}
							/>
						) : (
							<button
								type="button"
								className={`pi-kanban-detail-title block w-full -m-0.5 cursor-text rounded-sm border-0 bg-transparent p-0.5 text-left text-xl leading-[1.25] font-semibold tracking-[-0.01em] [overflow-wrap:anywhere] transition-colors duration-100 hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:text-[18px] ${
									item.title.length === 0 ? "font-medium text-faint" : "text-foreground"
								}`}
								data-kb-field="title"
								title="Edit title"
								onClick={() => beginEdit("title", item.title)}
							>
								{item.title || "(untitled)"}
							</button>
						)}
						{formError !== null && (edit === "title" || editing) && (
							<span className="text-[11px] text-warning">{formError}</span>
						)}
					</h2>

					{/* the meta row is the mobile bottom action bar; the item's claim / close /
					    delete moved into the header's `…` menu, so it carries the Edit-mode
					    Save/Cancel and the `closed` chip */}
					<div className="pi-kanban-detail-meta -mt-2 flex flex-wrap items-center gap-1.5 max-[820px]:fixed max-[820px]:inset-x-0 max-[820px]:bottom-0 max-[820px]:z-40 max-[820px]:m-0 max-[820px]:flex-nowrap max-[820px]:border-t max-[820px]:border-border max-[820px]:bg-card max-[820px]:px-2.5 max-[820px]:py-2 max-[820px]:pb-[calc(8px+env(safe-area-inset-bottom,0px))] max-[640px]:px-2">
						{editing && (
							<>
								<Btn
									variant="default"
									className="pi-kanban-edit-save max-[820px]:h-11 max-[820px]:flex-none"
									disabled={busy}
									onClick={saveEditing}
								>
									Save
								</Btn>
								<Btn
									variant="outline"
									className="pi-kanban-edit-cancel max-[820px]:h-11 max-[820px]:flex-none"
									onClick={cancelEditing}
								>
									Cancel
								</Btn>
								<span className="hidden text-[10.5px] text-faint min-[821px]:inline">
									Ctrl+Enter saves · Esc cancels
								</span>
							</>
						)}
						<span className="min-w-0 flex-[1_1_auto]" />
						{item.archived === true && (
							<Badge
								variant="secondary"
								className="h-[22px] flex-none rounded-full border-0 bg-[var(--bg-active)] px-[7px] py-0 text-[10.5px] font-semibold text-muted-foreground"
								title="closed (archived)"
							>
								closed
							</Badge>
						)}
					</div>

					<div className="pi-kanban-desc group/desc relative max-w-[560px] min-w-0">
						{edit === "description" || editing ? (
							<>
								{/* the Edit mode focuses the title (the first field); a single-field
								    description edit lands in the textarea */}
								<Textarea
									className="pi-kanban-desc-textarea field-sizing-fixed min-h-40 w-full resize-y rounded-sm border border-primary-border bg-secondary px-3 py-2.5 text-[13px] leading-[1.6] text-foreground placeholder:text-faint focus:shadow-[0_0_0_2px_var(--accent-soft)] max-[820px]:text-base"
									autoFocus={!editing}
									aria-label="Description"
									value={editing ? descDraft : editDraft}
									placeholder="Add context, acceptance criteria, links… (markdown)"
									onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
										(editing ? setDescDraft : setEditDraft)(event.target.value)
									}
									onKeyDown={(event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
										if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
											event.preventDefault();
											if (editing) saveEditing();
											else commitEdit();
										} else if (event.key === "Escape") {
											event.preventDefault();
											if (editing) cancelEditing();
											else cancelEdit();
										}
									}}
								/>
								{/* the Edit mode saves both fields from the meta row; a single-field
								    description edit keeps its own Save/Cancel here */}
								{!editing && (
									<div className="mt-2 flex min-w-0 items-center gap-1.5">
										<Btn variant="default" disabled={busy} onClick={commitEdit}>
											Save
										</Btn>
										<Btn variant="outline" disabled={busy} onClick={cancelEdit}>
											Cancel
										</Btn>
										<span className="text-[10.5px] text-faint">Ctrl+Enter saves · Esc cancels</span>
									</div>
								)}
								{/* the single-field editor renders its own error: the Edit mode's one
								    sits under the title, which is where both of its fields save from */}
								{!editing && formError !== null && (
									<span className="text-[11px] text-warning">{formError}</span>
								)}
							</>
						) : (
							<>
								<div className="pi-kanban-desc-actions absolute -top-1 right-0 flex gap-1 opacity-0 transition-opacity duration-100 group-focus-within/desc:opacity-100 group-hover/desc:opacity-100 max-[820px]:opacity-100 [@media(hover:none)]:opacity-100">
									<Button
										type="button"
										variant="ghost"
										size="icon-xs"
										className="size-6 rounded-sm border border-border bg-card text-faint hover:border-input hover:bg-accent hover:text-foreground"
										data-kb-field="description"
										title="Edit description"
										aria-label="Edit description"
										onClick={() => beginEdit("description", item.description ?? "")}
									>
										<Pencil size={11} />
									</Button>
								</div>
								{item.description.trim().length === 0 ? (
									<button
										type="button"
										className="pi-kanban-desc-empty flex w-full cursor-pointer items-center gap-[7px] rounded-sm border border-dashed border-border bg-transparent p-3 text-left text-[13px] text-faint hover:border-input hover:text-muted-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:text-base"
										onClick={() => beginEdit("description", "")}
									>
										<Pencil size={11} />
										No description — add one
									</button>
								) : (
									<Markdown text={item.description} />
								)}
							</>
						)}
					</div>

					<div className="pi-kanban-dc-section flex max-w-[560px] min-w-0 flex-col gap-2">
						<div className={SECTION_TITLE}>
							Children
							{progress.total > 0 && (
								<>
									<Progress
										className={`${PROGRESS} [&>[data-slot=progress-indicator]]:bg-primary`}
										value={progressPct}
										title={`${progress.done}/${progress.total} done`}
										aria-label={`${progress.done} of ${progress.total} children done`}
									/>
									<span className="text-[10.5px] text-faint">
										{progress.done}/{progress.total}
									</span>
								</>
							)}
						</div>
						{data.childItems.length === 0 ? (
							<span className="text-[10.5px] text-faint">No child items.</span>
						) : (
							<div className="flex min-w-0 flex-col gap-1">
								{data.childItems.map((child) => (
									<div className={LIST_ROW} key={child.number}>
										<Btn
											variant="outline"
											size="sm"
											className="h-6 px-1.5 text-[11px]"
											title="Open this item"
											onClick={() => actions.openItem(item.project, child.number)}
										>
											#{child.number}
										</Btn>
										<span className="min-w-0 flex-[1_1_auto]" title={child.title}>
											{child.title || "(untitled)"}
										</span>
										<IconButton
											label={`Remove #${child.number} as a child`}
											tooltip="Remove the parent link"
											icon={<X size={12} />}
											size="icon-sm"
											className="text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground"
											disabled={busy}
											onClick={() => actions.removeChild(child.number)}
										/>
									</div>
								))}
							</div>
						)}
						{adding === "child" ? (
							<div className={`pi-kanban-composer-row ${ROW}`}>
								<Input
									className={DRAWER_INPUT}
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
								<Btn variant="outline" disabled={busy} onClick={addChild}>
									Add child
								</Btn>
								<Btn
									variant="ghost"
									onClick={() => {
										setFormError(null);
										setAdding(null);
									}}
								>
									Cancel
								</Btn>
								{formError !== null && <span className="text-[11px] text-warning">{formError}</span>}
							</div>
						) : (
							<Btn
								variant="ghost"
								className="self-start"
								onClick={() => {
									setFormError(null);
									setAdding("child");
								}}
							>
								+ Add child
							</Btn>
						)}
					</div>

					{/* Linked Items — the item's links, moved off the rail into the article
					    (GitLab's issue page): link types, unlink, add */}
					<div className="pi-kanban-dc-section pi-kanban-rail-related flex max-w-[560px] min-w-0 flex-col gap-2">
						<div className={SECTION_TITLE}>
							Linked Items
							<span className="min-w-0 flex-[1_1_auto]" />
							<IconButton
								label="Link a related item"
								tooltip="Link a related item"
								icon={<Plus />}
								size="icon-sm"
								className="hover:bg-accent hover:text-foreground"
								disabled={busy}
								aria-expanded={adding === "link"}
								onClick={() => {
									setFormError(null);
									setAdding(adding === "link" ? null : "link");
								}}
							/>
						</div>
						{item.links.length === 0 ? (
							<span className="text-[10.5px] text-faint">No linked items.</span>
						) : (
							<div className="flex min-w-0 flex-col gap-1">
								{item.links.map((link) => (
									<div className={LIST_ROW} key={`${link.type}:${link.item}`}>
										<Badge variant="secondary" className={LABEL_CHIP_PLAIN}>
											{link.type}
										</Badge>
										<Btn
											variant="outline"
											size="sm"
											className="h-6 px-1.5 text-[11px]"
											title="Open the linked item"
											onClick={() => actions.openItem(item.project, link.item)}
										>
											#{link.item}
										</Btn>
										<span
											className="min-w-0 flex-[1_1_auto] truncate"
											title={link.title ?? ""}
										>
											{link.title ?? "(missing item)"}
										</span>
										<IconButton
											label={`Remove the ${link.type} link to #${link.item}`}
											tooltip="Remove this link"
											icon={<X size={12} />}
											size="icon-sm"
											className="text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground"
											disabled={busy}
											onClick={() => actions.unlink(link.type, link.item)}
										/>
									</div>
								))}
							</div>
						)}
						{adding === "link" && (
							<div className={`pi-kanban-composer-row ${ROW}`}>
								<Input
									className={DRAWER_INPUT}
									value={linkType}
									title="Link type (related, blocks, dup…)"
									aria-label="Link type"
									size={7}
									onChange={(event: ChangeEvent<HTMLInputElement>) => setLinkType(event.target.value)}
								/>
								<Input
									className={DRAWER_INPUT}
									autoFocus
									value={linkDraft}
									placeholder="item #"
									aria-label="Related item number"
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
								<Btn variant="outline" disabled={busy} onClick={addLink}>
									Link
								</Btn>
								<Btn
									variant="ghost"
									onClick={() => {
										setFormError(null);
										setAdding(null);
									}}
								>
									Cancel
								</Btn>
								{formError !== null && <span className="text-[11px] text-warning">{formError}</span>}
							</div>
						)}
					</div>

					{/* Activity: the comment thread and the history tail in ONE feed (a
					    comment's own `op: "comment"` event is dropped, so it prints once) */}
					<div className="pi-kanban-dc-section flex max-w-[560px] min-w-0 flex-col gap-2">
						<span className={SECTION_TITLE}>
							Activity
							<Badge
								variant="secondary"
								className="pi-kanban-col-count h-4 min-w-4 flex-none justify-center rounded-full border-0 bg-[var(--bg-active)] px-[5px] py-0 text-[10px] font-semibold text-muted-foreground tabular-nums"
							>
								{activity.length}
							</Badge>
						</span>
						<div className={`pi-kanban-activity-controls ${ROW}`}>
							<label className="inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
								<Checkbox
									checked={showComments}
									aria-label="Show comments"
									onCheckedChange={(next) => setShowComments(next === true)}
								/>
								Comments
							</label>
							<label className="inline-flex min-h-6 cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
								<Checkbox
									checked={showHistory}
									aria-label="Show history"
									onCheckedChange={(next) => setShowHistory(next === true)}
								/>
								History
							</label>
							<span className="min-w-0 flex-[1_1_auto]" />
							<Select
								value={activityOrder}
								onValueChange={(next) => setActivityOrder(next === "oldest" ? "oldest" : "newest")}
							>
								<SelectTrigger
									className={`pi-kanban-activity-order ${SELECT_TRIGGER}`}
									aria-label="Activity order"
									title="Activity order"
								>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectGroup>
										<SelectItem value="newest">Newest First</SelectItem>
										<SelectItem value="oldest">Oldest First</SelectItem>
									</SelectGroup>
								</SelectContent>
							</Select>
						</div>
						{activity.length === 0 ? (
							<span className="text-xs text-faint">No activity yet.</span>
						) : (
							<div className="flex min-w-0 flex-col gap-1">
								{activity.map((entry, index) =>
									entry.kind === "comment" ? (
										<div
											className="pi-kanban-comment flex min-w-0 gap-2.5 border-t border-border pt-3 first:border-t-0"
											key={`comment-${entry.ts}-${index}`}
										>
											<Avatar className="size-6 flex-none after:hidden" title={entry.actor.id}>
												<AvatarFallback
													className={`text-[11px] font-bold ${
														entry.actor.id === meId
															? "bg-primary-soft text-primary"
															: "bg-[var(--bg-active)] text-muted-foreground"
													}`}
												>
													{avatarInitial(entry.actor.id)}
												</AvatarFallback>
											</Avatar>
											<div className="flex min-w-0 flex-[1_1_auto] flex-col gap-1">
												<div className="flex min-w-0 items-baseline gap-1.5 text-[11px] text-faint max-[820px]:text-[11.5px]">
													<span className="text-[12.5px] font-semibold text-foreground max-[820px]:text-[13px]" title={entry.actor.id}>
														{entry.actor.name}
													</span>
													<span title={isoDateTime(entry.ts)}>{formatAgo(entry.ts, now)}</span>
												</div>
												<div className="min-w-0">
													<Markdown text={entry.body} />
												</div>
											</div>
										</div>
									) : (
										<div
											className="pi-kanban-event flex min-w-0 gap-1.5"
											key={`event-${entry.ts}-${entry.rev}-${index}`}
										>
											<span className="flex-none text-muted-foreground" title={entry.actor.id}>
												{entry.actor.name}
											</span>
											<span className="min-w-0 [overflow-wrap:anywhere]">
												{eventSummary(entry)} · {formatAgo(entry.ts, now)}
											</span>
										</div>
									),
								)}
							</div>
						)}
						<div className="pi-kanban-composer flex max-w-[560px] min-w-0 flex-col gap-1.5">
							<Textarea
								className="min-h-[72px] resize-y text-[12.5px] max-[820px]:min-h-[88px] max-[820px]:text-base"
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
							<div className={`pi-kanban-composer-row ${ROW}`}>
								<Btn
									variant="default"
									disabled={busy || commentDraft.trim().length === 0}
									onClick={submitComment}
								>
									{busy ? "Commenting…" : "Comment"}
								</Btn>
								<span className="text-[10.5px] text-faint">Ctrl+Enter sends</span>
							</div>
						</div>
					</div>
				</div>

				<div className={RAIL}>
					{/* the rail is a permanent column above 820px and collapses below it; the
					    trigger is the shadcn `Collapsible` + `Button` (Radix supplies
					    `aria-expanded` / `aria-controls` / `data-state`) */}
					<Collapsible
						className="group/railprops flex min-w-0 flex-col"
						open={showRailBody}
						onOpenChange={(next) => setRailOpen(next)}
					>
						<CollapsibleTrigger asChild>
							<Button type="button" variant="ghost" size="xs" className={RAIL_SUMMARY}>
								<ChevronRight
									className="size-3 transition-transform duration-100 group-data-[state=open]/railprops:rotate-90"
									aria-hidden="true"
								/>
								Properties
								<span className="text-[10.5px] text-faint normal-case">{railSummary}</span>
							</Button>
						</CollapsibleTrigger>
						<CollapsibleContent className={RAIL_BODY}>
							{railSection(
								"assignees",
								"Assignees",
								<IconButton
									label="Edit assignees"
									icon={<Pencil />}
									size="icon-sm"
									className={RAIL_EDIT}
									data-kb-field="assignees"
									data-kb-pop-toggle="assignees"
									aria-haspopup="dialog"
									aria-controls={pop === "assignees" ? "pi-kanban-pop-assignees" : undefined}
									aria-expanded={pop === "assignees"}
									onClick={() => openPop("assignees")}
								/>,
								<>
									{item.assignees.map((assignee) => (
										<button
											key={assignee}
											type="button"
											className={`${CHIP_BTN}${assignee === meId ? " border-primary-border bg-primary-soft text-primary" : ""}`}
											data-kb-pop-toggle="assignees"
											title={`${assignee} — edit assignees`}
											aria-haspopup="dialog"
											aria-controls={pop === "assignees" ? "pi-kanban-pop-assignees" : undefined}
											onClick={() => openPop("assignees")}
										>
											<Avatar className="size-3.5 flex-none after:hidden">
												<AvatarFallback className="bg-[var(--bg-active)] text-[8px] font-bold text-muted-foreground">
													{avatarInitial(assignee)}
												</AvatarFallback>
											</Avatar>
											{shortActor(assignee)}
										</button>
									))}
									{item.assignees.length === 0 && (
										<button
											type="button"
											className={`${EDITABLE} empty`}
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
								</>,
							)}

							{railSection(
								"labels",
								"Labels",
								<IconButton
									label="Edit labels"
									icon={<Pencil />}
									size="icon-sm"
									className={RAIL_EDIT}
									data-kb-field="labels"
									data-kb-pop-toggle="labels"
									aria-haspopup="dialog"
									aria-controls={pop === "labels" ? "pi-kanban-pop-labels" : undefined}
									aria-expanded={pop === "labels"}
									onClick={() => openPop("labels")}
								/>,
								<>
									{item.labels.map((label) => (
										<button
											key={label}
											type="button"
											className={isScopedLabel(label) ? CHIP_BTN_SCOPED : CHIP_BTN}
											data-kb-pop-toggle="labels"
											title={`${label} — edit labels`}
											aria-haspopup="dialog"
											aria-controls={pop === "labels" ? "pi-kanban-pop-labels" : undefined}
											onClick={() => openPop("labels")}
										>
											<LabelChipBody label={label} tone={labelTone(label)} />
										</button>
									))}
									{item.labels.length === 0 && (
										<button
											type="button"
											className={`${EDITABLE} empty`}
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
								</>,
							)}

							{/* Parent — the item's place in the tree (`parent` RPC, not `update`):
							    click an empty value to type an item #, open or clear the one it has */}
							<div className="group/rail relative flex min-w-0 flex-col gap-1.5">
								<div className="flex min-w-0 items-center gap-1">
									<span className="min-w-0 flex-[1_1_auto] text-[10px] font-bold tracking-[0.06em] text-faint uppercase">Parent</span>
								</div>
								{edit === "parent" ? (
									<Input
										className={INLINE_INPUT}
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
									<div className={`pi-kanban-composer-row ${ROW}`}>
										<button
											type="button"
											className={`group/editable ${EDITABLE}`}
											data-kb-field="parent"
											title="Open the parent item"
											onClick={() => actions.openItem(item.project, data.parentItem!.number)}
										>
											<span>
												#{data.parentItem.number} {data.parentItem.title || "(untitled)"}
											</span>
										</button>
										<IconButton
											label="Clear the parent"
											icon={<X size={12} />}
											size="icon-sm"
											className="text-destructive-foreground hover:bg-destructive-soft hover:text-destructive-foreground"
											disabled={busy}
											onClick={() => actions.setParent(null)}
										/>
									</div>
								) : (
									<button
										type="button"
										className={`group/editable ${EDITABLE} empty`}
										data-kb-field="parent"
										aria-label="Parent"
										title="Set a parent item"
										onClick={() => beginEdit("parent", "")}
									>
										<span className="text-faint">—</span>
										<i className={EDITABLE_HINT} aria-hidden="true">
											<Pencil size={10} />
										</i>
									</button>
								)}
							</div>

							<div className="group/rail relative flex min-w-0 flex-col gap-1.5">
								<div className="flex min-w-0 items-center gap-1">
									<span className="min-w-0 flex-[1_1_auto] text-[10px] font-bold tracking-[0.06em] text-faint uppercase">Weight</span>
								</div>
								{editableValue(
									"weight",
									"Weight",
									item.weight === undefined ? "—" : String(item.weight),
									item.weight === undefined ? "" : String(item.weight),
									{
										className: item.weight === undefined ? " empty" : "",
										input: (
											<Input
												className={INLINE_INPUT}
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
							</div>

							{formError !== null && edit !== null && edit !== "description" && edit !== "title" && (
								<span className="text-[11px] text-warning">{formError}</span>
							)}
						</CollapsibleContent>
					</Collapsible>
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

/** A card being dragged onto a list (the first drag kind). */
interface CardDragState {
	kind: "card";
	key: string;
	project: string;
	number: number;
	title: string;
	order: number;
	/** the list the drag started in: a label list loses its label on the drop */
	from: string;
	startX: number;
	startY: number;
	x: number;
	y: number;
	active: boolean;
	target: DropTarget | null;
}

/**
 * A list column being dragged by its header handle (the second drag kind):
 * `index` is the insertion index among the LABEL lists, or null when the drag
 * has not moved far enough to land anywhere.
 */
interface ColumnDragState {
	kind: "column";
	id: string;
	name: string;
	startX: number;
	startY: number;
	x: number;
	y: number;
	active: boolean;
	index: number | null;
}

type DragState = CardDragState | ColumnDragState;

/** The midpoint x of every rendered column (the reorder drop geometry). */
function columnMidpoints(board: HTMLElement | null): { id: string; kind: BoardListKind; mid: number }[] {
	if (board === null) return [];
	const out: { id: string; kind: BoardListKind; mid: number }[] = [];
	for (const element of Array.from(board.querySelectorAll<HTMLElement>("[data-kanban-column]"))) {
		const id = element.dataset.kanbanColumn ?? "";
		if (id.length === 0) continue;
		const rect = element.getBoundingClientRect();
		const kind = (element.dataset.kanbanList ?? "label") as BoardListKind;
		out.push({ id, kind, mid: rect.left + rect.width / 2 });
	}
	return out;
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
		<Empty className="pi-kanban-empty min-h-0 flex-[1_1_auto] justify-center gap-2 overflow-y-auto px-4 py-8 text-muted-foreground [&_code]:rounded-sm [&_code]:bg-[var(--bg-active)] [&_code]:px-1 [&_code]:py-px [&_code]:font-mono [&_code]:text-[11px] [&_code]:text-foreground [&_p]:m-0 [&_p]:max-w-[46ch]">
			<EmptyHeader className="max-w-none gap-2">
				<EmptyMedia className="mb-0 text-faint opacity-75" aria-hidden="true">
					{icon}
				</EmptyMedia>
				<EmptyTitle className="font-semibold text-foreground">{title}</EmptyTitle>
				<EmptyDescription className="flex flex-col items-center gap-2 text-[13px] leading-[1.5]">{children}</EmptyDescription>
			</EmptyHeader>
			{action !== undefined && (
				<EmptyContent className="max-w-none flex-row flex-wrap justify-center gap-1.5">{action}</EmptyContent>
			)}
		</Empty>
	);
}

/** Five skeleton columns for the first board load (cards ≈ real card height). */
const SKEL = "pi-kanban-skel block rounded-xs bg-[var(--bg-active)] animate-[pi-kanban-pulse_1.4s_ease-in-out_infinite]";

function BoardSkeleton() {
	return (
		<div
			className="pi-kanban-board flex min-h-0 flex-[1_1_auto] items-stretch gap-2.5 overflow-x-auto overflow-y-hidden p-3 max-[820px]:gap-2 max-[820px]:p-[10px_8px_12px]"
			data-kanban-loading=""
			aria-hidden="true"
		>
			{[0, 1, 2, 3, 4].map((column) => (
				<div
					className="pi-kanban-col flex max-w-[var(--kb-col-w)] min-w-0 flex-[0_0_var(--kb-col-w)] flex-col rounded-xl border border-border bg-secondary dark:bg-card"
					key={column}
				>
					<div className="flex min-w-0 flex-none items-center gap-[7px] p-[9px_10px_7px]">
						<ToneDot tone="dim" />
						<Skeleton className={SKEL} style={{ width: 64, height: 10 }} />
					</div>
					<div className="pi-kanban-col-items flex min-h-0 flex-[1_1_auto] flex-col gap-1.5 overflow-y-auto p-[0_8px_8px]">
						{[0, 1, 2].map((card) => (
							<div
								className="pi-kanban-card pointer-events-none flex min-h-[66px] flex-col gap-[5px] rounded-[var(--kb-radius-card)] border border-border bg-card p-[9px_10px] shadow-none dark:bg-secondary"
								key={card}
							>
								<Skeleton className={SKEL} style={{ width: 36, height: 9 }} />
								<Skeleton className={SKEL} style={{ width: "85%", height: 11 }} />
								<Skeleton className={SKEL} style={{ width: "55%", height: 9 }} />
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
 * over whatever now sits at that point — the labels sheet's rows are mounted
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

/**
 * Guarded `localStorage` accessor (`null` when storage is unavailable) — the
 * folded columns are a view preference, so a browser that refuses storage
 * (private mode, disabled) keeps them in memory instead of throwing.
 */
function foldStorage(): Storage | null {
	try {
		const candidate = (globalThis as { localStorage?: Storage }).localStorage;
		if (candidate && typeof candidate.getItem === "function") return candidate;
	} catch {
		// Private mode / disabled storage: the fold state stays in memory.
	}
	return null;
}

/** The folded column ids of one view (`collapsedKey`); anything unreadable is empty. */
function readCollapsed(key: string): Set<string> {
	const storage = foldStorage();
	if (storage === null) return new Set<string>();
	try {
		const raw = storage.getItem(key);
		if (raw === null) return new Set<string>();
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return new Set<string>();
		return new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0));
	} catch {
		return new Set<string>();
	}
}

/** Persist the folded column ids of one view; a full / refused store is dropped. */
function writeCollapsed(key: string, ids: Set<string>): void {
	const storage = foldStorage();
	if (storage === null) return;
	try {
		storage.setItem(key, JSON.stringify([...ids]));
	} catch {
		// quota / disabled storage: the in-memory Set is the state
	}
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
	// List Options (`Show Open list` / `Show Closed list`): BOTH views persist them
	// to a board config — a project view to its own (`project_update { patch: {
	// board } }`), the global overview to `projects.json.globalBoard`
	// (`global_board_update { patch }`). Neither is a BoardFilter: they are not part
	// of the query text, not counted and `Clear` leaves them be.
	const [listMenuOpen, setListMenuOpen] = useState(false);
	/** the Add list picker (GitLab's "Add list": a label list for a project label) */
	const [addListOpen, setAddListOpen] = useState(false);
	const [payload, setPayload] = useState<BoardPayload | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState<DetailTarget>(null);
	// the delete confirmation (one kit modal for the card's `Delete…` and the drawer's
	// `…` → `Delete…`); the drawer has no confirmation of its own
	const [cardDelete, setCardDelete] = useState<KanbanItemView | null>(null);
	const [cardDeleteError, setCardDeleteError] = useState<string | null>(null);
	// the open drawer reports whether it holds unsaved edits: clicking the scrim
	// must not silently throw them away
	const [draftDirty, setDraftDirty] = useState(false);
	/** labels preselected by a list header `+` (`labels: [column.label]`) */
	const [newItemPreset, setNewItemPreset] = useState<{ labels: string[] }>({ labels: [] });
	const [itemData, setItemData] = useState<ItemPayload | null>(null);
	const [itemError, setItemError] = useState<string | null>(null);
	const [form, setForm] = useState<ItemFormValues | null>(null);
	const [base, setBase] = useState<ItemFormValues | null>(null);
	const [drag, setDrag] = useState<DragState | null>(null);
	const [now, setNow] = useState(() => Date.now());
	// --- folded columns ------------------------------------------------------
	// Folding is a VIEW preference, not board config: it stays in localStorage
	// under `collapsedKey(view)`, so no RPC, no conflict handling and no write to
	// projects.json. Switching the view (All projects ↔ a project) reloads it.
	const collapseKey = collapsedKey(selected);
	const [collapsed, setCollapsed] = useState<Set<string>>(() => readCollapsed(collapsedKey(selected)));
	const collapseKeyRef = useRef(collapseKey);
	// --- mobile board (≤820px) --------------------------------------------
	const mobile = useMediaQuery(MOBILE_QUERY);
	/** the column the column strip highlights (follows a swipe, set by a tab tap) */
	const [activeColumn, setActiveColumn] = useState(0);
	/** the labels sheet: which item it is asking about */
	const [sheet, setSheet] = useState<{ project: string; number: number } | null>(null);
	/** the filters sheet (the toolbar's row 2 shown as a bottom sheet) */
	const [filtersOpen, setFiltersOpen] = useState(false);

	const boardRef = useRef<HTMLDivElement | null>(null);
	const sheetRef = useRef<HTMLDivElement | null>(null);
	const navRef = useRef<HTMLDivElement | null>(null);
	const filtersRef = useRef<HTMLDivElement | null>(null);
	const filterBtnRef = useRef<HTMLButtonElement | null>(null);
	/** rAF handle of the board's scroll handler (one state update per frame) */
	const scrollFrameRef = useRef(0);
	/** the `⋮` button that opened the labels sheet: focus goes back there on close */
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

	// Switching the board view (All projects ↔ a project) swaps its fold state.
	useEffect(() => {
		if (collapseKeyRef.current === collapseKey) return;
		collapseKeyRef.current = collapseKey;
		setCollapsed(readCollapsed(collapseKey));
	}, [collapseKey]);

	/** Fold / unfold one column. A folded column stays in `board.columns` (card
	 *  drops and list reorder still hit it) — only its cards are not rendered. */
	const toggleColumnCollapsed = (id: string): void => {
		const next = new Set(collapsed);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		setCollapsed(next);
		writeCollapsed(collapseKey, next);
	};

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

	/**
	 * The one card write of the board: a drop (drag, `h`/`l` step, the labels
	 * sheet) is an `update` patch — the whole label set, the archive flag and/or
	 * the float order. There is no `move` RPC and no list target any more: a drop
	 * onto a label list adds that list's label and drops the label of the list the
	 * card came from (`planDrop`).
	 */
	const performDrop = useCallback(
		async (
			item: KanbanItemView,
			plan: { labels?: string[]; archived?: boolean; order?: number },
		): Promise<boolean> => {
			const patch: Record<string, unknown> = {};
			if (plan.labels !== undefined) patch.labels = plan.labels;
			if (plan.archived !== undefined) patch.archived = plan.archived;
			if (plan.order !== undefined) patch.order = plan.order;
			if (Object.keys(patch).length === 0) return false;
			const reply = await run(
				"update",
				{ project: item.project, number: item.number, patch, expectedRev: item.rev },
				{ conflictReload: true },
			);
			return reply !== null;
		},
		[run],
	);

	/**
	 * The List Options write: a project view persists its own board config
	 * (`project_update { patch: { board } }`), the global overview persists
	 * `projects.json.globalBoard` (`global_board_update { patch }`). Both stores are
	 * watched, so the SSE stream pushes the new frame by itself.
	 */
	const setClosedList = useCallback(
		(next: boolean): void => {
			if (selected.length > 0) {
				void run("project_update", { project: selected, patch: { board: { showClosedList: next } } });
				return;
			}
			void run("global_board_update", { patch: { showClosedList: next } });
		},
		[run, selected],
	);
	const setOpenList = useCallback(
		(next: boolean): void => {
			if (selected.length > 0) {
				void run("project_update", { project: selected, patch: { board: { showOpenList: next } } });
				return;
			}
			void run("global_board_update", { patch: { showOpenList: next } });
		},
		[run, selected],
	);

	/** The label lists of the board on screen, in board order (`Open`/`Closed` dropped). */
	const currentLists = useCallback(
		(): BoardList[] => labelListsOf(payloadRef.current?.board.columns ?? []),
		[],
	);

	/**
	 * The board-config list write: Add list / Remove list / a reorder all send the
	 * WHOLE label-list array — `project_update { patch: { board: { lists } } }` in a
	 * project view, `global_board_update { patch: { lists } }` in the global overview
	 * (it has its own board config, so both views behave the same). The items are
	 * untouched — a removed list only disappears from the board, its items keep
	 * their label (GitLab's board lists).
	 */
	const writeLists = useCallback(
		async (lists: BoardList[] | null): Promise<boolean> => {
			if (lists === null) return false;
			// the reply decides the toast: `run` reports a failure itself (notice +
			// error toast), so a refused write never claims success
			const reply =
				selected.length > 0
					? await run("project_update", {
							project: selected,
							patch: { board: { lists: boardListPatch(lists) } },
						})
					: await run("global_board_update", { patch: { lists: boardListPatch(lists) } });
			return reply !== null;
		},
		[run, selected],
	);

	/** Add a label list at the end of the board (a label that already has a list is a no-op). */
	const addList = useCallback(
		(label: string): void => {
			const next = addLabelList(currentLists(), label);
			if (next === null) return;
			setAddListOpen(false);
			void writeLists(next).then((saved) => {
				if (saved) hostRef.current.toast(`Added the ${label} list`, "success");
			});
		},
		[currentLists, writeLists],
	);

	/** Remove a label list from the board (its items keep their labels). */
	const removeList = useCallback(
		(id: string): void => {
			const removed = currentLists().find((list) => list.id === id);
			const next = removeLabelList(currentLists(), id);
			if (next === null) return;
			void writeLists(next).then((saved) => {
				if (saved) {
					hostRef.current.toast(
						`Removed the ${removed?.name ?? id} list — its items keep their labels`,
						"success",
					);
				}
			});
		},
		[currentLists, writeLists],
	);

	/** Move a label list to `index` among the label lists (the same write the drag makes). */
	const reorderList = useCallback(
		(id: string, index: number): void => {
			const next = moveLabelList(currentLists(), id, index);
			if (next === null) return;
			void writeLists(next);
		},
		[currentLists, writeLists],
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
			if (current.kind === "column") {
				// a dragged list column: the drop index counts the label columns whose
				// midpoint sits left of the pointer (Open/Closed stay pinned)
				const next: ColumnDragState = {
					...current,
					active: true,
					x: event.clientX,
					y: event.clientY,
					index: columnDropIndex(columnMidpoints(board), current.id, event.clientX),
				};
				dragRef.current = next;
				setDrag(next);
				return;
			}
			const target = resolveDropTarget(board, event.clientX, event.clientY, current.key);
			const next: CardDragState = {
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
			if (current === null || !current.active) return;
			if (current.kind === "column") {
				// the reorder: rewrite the label-list order of the project's board
				if (current.index !== null) reorderList(current.id, current.index);
				return;
			}
			if (current.target === null) return;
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
			const fromColumn = view.board.columns.find((entry) => entry.id === current.from) ?? null;
			const columnItems = column.items.map((entry) => ({
				project: entry.project,
				number: entry.number,
				order: entry.order,
			}));
			const plan = planDrop({
				scope: view.scope,
				item: {
					project: item.project,
					number: item.number,
					order: item.order,
					labels: item.labels,
					...(item.archived === true ? { archived: true } : {}),
				},
				fromList: fromColumn,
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
			void performDrop(item, {
				...(plan.labels === undefined ? {} : { labels: plan.labels }),
				...(plan.archived === undefined ? {} : { archived: plan.archived }),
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
	}, [dragEffectActive, performDrop, reorderList]);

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
		(event: ReactPointerEvent<HTMLDivElement>, item: KanbanItemView, from: string): void => {
			if (event.button !== 0) return;
			// a touch screen gets the labels sheet, never the pointer drag
			if (event.pointerType === "touch") {
				startLongPress(event, item);
				return;
			}
			if (dragRef.current !== null) return;
			const next: CardDragState = {
				kind: "card",
				key: itemKeyOf(item.project, item.number),
				project: item.project,
				number: item.number,
				title: item.title,
				order: item.order,
				from,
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

	/**
	 * Start dragging a LIST column by its header handle (the second drag kind).
	 * Only a mouse/pen drags: a finger has none (`pointermove` is cancelled for
	 * touch, and the board needs the horizontal pan for its own swipe), so the
	 * column's `…` menu carries `Move list left` / `Move list right` instead.
	 */
	const beginColumnDrag = useCallback(
		(event: ReactPointerEvent<HTMLButtonElement>, column: BoardColumnView): void => {
			if (event.button !== 0) return;
			if (event.pointerType === "touch") return;
			if (dragRef.current !== null) return;
			event.preventDefault();
			const next: ColumnDragState = {
				kind: "column",
				id: column.id,
				name: column.name,
				startX: event.clientX,
				startY: event.clientY,
				x: event.clientX,
				y: event.clientY,
				active: false,
				index: null,
			};
			dragRef.current = next;
			setDrag(next);
		},
		[],
	);

	// --- keyboard: h / l label the focused card for the ADJACENT LIST ------

	const labelByColumn = useCallback(
		(item: KanbanItemView, delta: number): void => {
			const view = payloadRef.current;
			if (view === null) return;
			const columns = view.board.columns.filter((column) => column.id !== "unknown");
			if (columns.length === 0) return;
			// the list the card is IN: an item can sit in Open AND in several label
			// lists at once, so the current list is the first label list it carries
			// (board column order), else Open/Closed (`currentListId`)
			const currentId = currentListId(columns, item);
			const currentIndex = currentId === undefined ? 0 : columns.findIndex((column) => column.id === currentId);
			const nextIndex = Math.max(0, Math.min(columns.length - 1, (currentIndex < 0 ? 0 : currentIndex) + delta));
			const target = columns[nextIndex];
			if (target === undefined || nextIndex === currentIndex) return;
			const from = columns.find((column) => column.id === currentId) ?? null;
			// the same drop plan as a drag, without an order: the adjacent label list
			// gains its label, the one the card leaves drops its own
			const plan = planDrop({
				item: {
					project: item.project,
					number: item.number,
					order: item.order,
					labels: item.labels,
					...(item.archived === true ? { archived: true } : {}),
				},
				fromList: from,
				targetList: target,
			});
			if (!plan.ok) {
				setNotice(plan.error);
				return;
			}
			if (plan.noop) return;
			const key = itemKeyOf(item.project, item.number);
			// the card's focusable control is its title `Button` (the card root is draggable
			// only — a `Card`, never a `role="button"` box)
			const cardOpen = (): HTMLElement | null | undefined =>
				boardRef.current?.querySelector<HTMLElement>(`[data-kanban-card="${key}"] .pi-kanban-card-open`);
			const hadFocus = cardOpen() === document.activeElement;
			void performDrop(item, {
				...(plan.labels === undefined ? {} : { labels: plan.labels }),
				...(plan.archived === undefined ? {} : { archived: plan.archived }),
			}).then(() => {
				if (!hadFocus) return;
				// the card re-renders inside the target list: keep keyboard focus on it
				const refocus = (): void => {
					const active = document.activeElement;
					const free =
						active === null ||
						active === document.body ||
						(active instanceof HTMLElement && active.classList.contains("pi-kanban-card-open"));
					if (!free) return;
					cardOpen()?.focus();
				};
				refocus();
				setTimeout(refocus, 200);
			});
		},
		[performDrop],
	);

	const openItem = useCallback((project: string, number: number): void => {
		setDetail({ kind: "item", project, number });
	}, []);

	/** A click right after a drag — or right after the long press that opened the
	 * labels sheet — is the tail of that gesture, not an open request. */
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
				setAssignees: () => {},
				setLabels: () => {},
				setParent: () => {},
				addChild: () => {},
				removeChild: () => {},
				addComment: () => {},
				link: () => {},
				unlink: () => {},
				setArchived: () => {},
				requestDelete: () => {},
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
			requestDelete: () => {
				// the kit confirm dialog is the one question for both surfaces: the card's
				// `Delete…` and the drawer's header menu open it with the same snapshot
				setCardDelete(item);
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
	}, [base, fetchBoard, form, itemData, loadItem, openItem, performDelete, run]);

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
	// (role=dialog aria-modal) — the drawer's `Delete…` opens the same one — is
	// closed first: Escape never closes a drawer that is asking.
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
			const inField = (node: unknown): boolean =>
				node instanceof HTMLElement &&
				(node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT");
			if (inField(event.target) || inField(document.activeElement)) return;
			setDetail(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [detail, cardDelete]);

	// --- render -----------------------------------------------------------

	const meId = payload?.actor.id ?? "";
	const projects = payload?.projects ?? [];
	// the List Options of the board on screen (a project view reads its board
	// config, the global overview `projects.json.globalBoard`)
	const listOptions: BoardListOptions = listOptionsOf(payload);
	/** the Closed list is showing */
	const closedShown = listOptions.showClosedList;
	// The Closed-list entry points: both views really open a Closed list
	// (`project_update` / `global_board_update` with `showClosedList`).
	const closedActionLabel = "Show Closed list";
	const closedActionTitle = "Show the Closed list";
	const filters = useMemo<BoardFilters>(
		() => ({ q, assignee: assigneeFilter, label: labelFilter }),
		[q, assigneeFilter, labelFilter],
	);
	const activeFilters = activeFilterCount(filters);
	// the label filter select: one flat, alphabetically sorted label pool
	const labelOptions = useMemo(() => sortLabels(payload?.labels ?? []), [payload]);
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

	/**
	 * Tick or untick one label from the sheet: the same `update { labels }` write
	 * the drawer's Labels popover makes (picking a scoped label replaces its
	 * same-scope sibling, unticking removes it). The sheet stays open so several
	 * labels can be changed in a row; the board and the sheet's own rows follow
	 * the reply (a card that leaves every rendered list closes the sheet below).
	 */
	const toggleLabelFromSheet = useCallback(
		async (item: KanbanItemView, target: LabelTarget): Promise<void> => {
			const next = toggleScopedValue(item.labels, target.label);
			if (sameMembers(next, item.labels)) return;
			const key = itemKeyOf(item.project, item.number);
			const reply = await run(
				"update",
				{ project: item.project, number: item.number, patch: { labels: next }, expectedRev: item.rev },
				{ conflictReload: true },
			);
			if (reply === null) return;
			hostRef.current.toast(`${key} ${target.checked ? "−" : "+"} ${target.label}`, "success");
		},
		[run],
	);

	// the labels sheet takes focus, owns Escape (capture: the drawer under it stays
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
			// column the card just left (the sheet's own label write scrolled elsewhere)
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

	// a sheet whose item disappeared (deleted elsewhere, or it left every rendered
	// list after a label was taken off) must not linger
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
		let labels: string[] = [];
		if (column !== undefined && column !== null && column.kind === "label") {
			const label = column.label ?? "";
			if (label.length > 0) labels = [label];
		}
		setNewItemPreset({ labels });
		setDetail({ kind: "new" });
	};

	const renderEmpty = (view: BoardPayload, kind: EmptyKind): ReactNode => {
		if (kind === "no-projects") {
			return (
				<EmptyState
					icon={<Columns3 size={32} />}
					title="Create your first project"
					action={
						<Btn variant="default" onClick={() => setDetail({ kind: "project-new" })}>
							New project
						</Btn>
					}
				>
					<p>
						A project is a logical project you name yourself (it may span several repos). Press{" "}
						<b>New project</b> to create one.
					</p>
					<p className="text-[10.5px] text-faint">
						Agents can create one too: <code>/pi-panel:kanban project new &lt;name&gt;</code> or the{" "}
						<code>project_new</code> tool action.
					</p>
				</EmptyState>
			);
		}
		if (kind === "unknown-project") {
			return (
				<EmptyState
					icon={<TriangleAlert size={28} />}
					title={`Unknown project \u201c${view.project ?? ""}\u201d`}
					action={
						<Btn variant="outline" onClick={() => setSelected("")}>
							Show all projects
						</Btn>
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
					icon={<Columns3 size={32} />}
					title={`All ${closed} item${closed === 1 ? "" : "s"} ${closed === 1 ? "is" : "are"} closed`}
					action={
						<>
							<Btn variant="default" title={closedActionTitle} onClick={() => setClosedList(true)}>
								{closedActionLabel}
							</Btn>
							<Btn variant="outline" onClick={() => openNewItem(null)}>
								<Plus size={13} />
								New
							</Btn>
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
					icon={<Search size={28} />}
					title="No items match your filters"
					action={
						<Btn variant="outline" onClick={clearFilters}>
							Clear filters
						</Btn>
					}
				>
					<p>Nothing matched {parts.join(" · ")}.</p>
				</EmptyState>
			);
		}
		return (
			<EmptyState
				icon={<Columns3 size={32} />}
				title="No items yet"
				action={
					<>
						<Btn variant="default" onClick={() => openNewItem(null)}>
							<Plus size={13} />
							New
						</Btn>
						{!closedShown && (
							<Btn variant="outline" title={closedActionTitle} onClick={() => setClosedList(true)}>
								{closedActionLabel}
							</Btn>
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
				<p className="text-[10.5px] text-faint">
					Agents can add one too: <code>/pi-panel:kanban new --project &lt;id&gt; "title"</code>.
				</p>
			</EmptyState>
		);
	};

	const renderBoard = (view: BoardPayload): ReactNode => {
		// the two drag kinds: a card (label write) and a list column (reorder)
		const dragState = drag !== null && drag.active && drag.kind === "card" ? drag : null;
		const columnDrag = drag !== null && drag.active && drag.kind === "column" ? drag : null;
		const labelColumns = labelListsOf(view.board.columns);
		const empty = emptyStateOf(view, filters);
		if (empty !== null) return renderEmpty(view, empty);
		const cols = view.board.columns;
		const activeName = cols[activeColumn]?.name ?? "";
		return (
			<>
				{mobile && (
					<div
						className="pi-kanban-cols-nav flex h-[45px] flex-[0_0_auto] items-center gap-0.5 overflow-x-auto overflow-y-hidden border-b border-border bg-background px-2 [scrollbar-width:none] max-[640px]:px-1.5"
						role="group"
						aria-label="Board columns"
						ref={navRef}
					>
						{cols.map((column: BoardColumnView, index: number) => (
							<button
								type="button"
								key={column.id}
								className={`pi-kanban-cols-tab inline-flex min-h-[44px] flex-none items-center gap-1.5 border-0 border-b-2 border-transparent bg-transparent px-2.5 text-[12.5px] font-semibold whitespace-nowrap transition-colors duration-100 touch-manipulation focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${
									index === activeColumn ? "border-primary text-foreground" : "text-muted-foreground"
								}`}
								aria-current={index === activeColumn ? "true" : undefined}
								onClick={() => jumpToColumn(index)}
							>
								<ToneDot tone={listTone(column)} />
								{column.name}
								<ColumnCount count={column.items.length} />
							</button>
						))}
					</div>
				)}
				{mobile && (
					<span
						className="pi-kanban-sr absolute -m-px size-px overflow-hidden border-0 p-0 whitespace-nowrap [clip-path:inset(50%)]"
						aria-live="polite"
					>
						{columnPositionLabel(activeColumn, cols.length, activeName)}
					</span>
				)}
				<div
					className="pi-kanban-board flex min-h-0 flex-[1_1_auto] items-stretch gap-2.5 overflow-x-auto overflow-y-hidden p-3 [scrollbar-color:var(--scrollbar-thumb)_transparent] [scrollbar-width:thin] max-[820px]:gap-2 max-[820px]:p-[10px_8px_12px] max-[820px]:[scrollbar-width:none] max-[640px]:[scroll-snap-type:x_mandatory] max-[820px]:[scroll-snap-type:x_proximity] max-[820px]:[scroll-padding-left:8px] max-[820px]:[overscroll-behavior-x:contain]"
					ref={boardRef}
					onScroll={mobile ? onBoardScroll : undefined}
				>
					{cols.map((column: BoardColumnView, columnIndex: number) => {
					// the position of this list among the LABEL lists (reorder menu items)
					const labelIndex = labelColumns.findIndex((list) => list.id === column.id);
					const isColumnDragged = columnDrag !== null && columnDrag.id === column.id;
					// a folded column keeps its place in `cols`: only its cards are not
					// rendered, so `resolveDropTarget` / `columnMidpoints` still hit it and a
					// card dropped on it still gains the list's label
					const isCollapsed = collapsed.has(column.id);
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
							cardNodes.push(
								<div
									className="pi-kanban-drop h-0.5 rounded-xs bg-primary shadow-[0_0_0_3px_var(--accent-soft)]"
									key={`drop-${column.id}`}
								/>,
							);
						}
						cardNodes.push(
							<div className="pi-kanban-card-row relative min-w-0" key={item.id}>
								<BoardCard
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
								onDragStart={(event, target) => beginDrag(event, target, column.id)}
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
										labelByColumn(target, -1);
										return;
									}
									if (key === "l" || key === "ArrowRight") {
										event.preventDefault();
										labelByColumn(target, 1);
									}
								}}
							/>
								{/* the card's `⋮` is a SIBLING of the card (never a button
								    inside the card's own control) and only shows ≤820px */}
								<IconButton
									label={`Actions for ${key}`}
									tooltip="Labels and actions"
									icon={<EllipsisVertical />}
									className="pi-kanban-card-more absolute top-1 right-1 hidden size-10 text-muted-foreground touch-manipulation max-[820px]:inline-flex"
									aria-haspopup="dialog"
									onClick={(event) => {
										sheetTriggerRef.current = event.currentTarget;
										setSheet({ project: item.project, number: item.number });
									}}
								/>
							</div>,
						);
					}
					if (dropBefore === column.items.length) {
						cardNodes.push(
							<div
								className="pi-kanban-drop h-0.5 rounded-xs bg-primary shadow-[0_0_0_3px_var(--accent-soft)]"
								key={`drop-${column.id}-end`}
							/>,
						);
					}
					// the `+N closed` chip opens the board's Closed list
					const closedCount = column.closed ?? 0;
					const closedItems = `${closedCount} closed item${closedCount === 1 ? "" : "s"}`;
					const closedChipTitle = `${closedItems} in the Closed list — show it`;
					const closedChipLabel = `Show the Closed list (${closedItems} in ${column.name})`;
					return (
						<div
							key={column.id}
							className={`pi-kanban-col group/col flex flex-col rounded-xl border bg-secondary transition-[border-color,box-shadow] duration-100 dark:bg-card data-[kanban-column-dragging=true]:opacity-60 max-[820px]:[scroll-snap-align:start] max-[820px]:[scroll-snap-stop:always] ${
								isCollapsed
									? "w-[168px] max-w-[var(--kb-col-w)] min-w-0 flex-[0_0_auto] self-start"
									: "max-w-[var(--kb-col-w)] min-w-0 flex-[0_0_var(--kb-col-w)]"
							} ${
								isTarget ? "drop border-primary-border shadow-[0_0_0_2px_var(--accent-soft)]" : "border-border"
							}`}
							data-kanban-column={column.id}
							data-kanban-list={column.kind}
							data-kanban-column-collapsed={isCollapsed ? "true" : undefined}
							data-kanban-column-dragging={isColumnDragged ? "true" : undefined}
							data-active={mobile && columnIndex === activeColumn ? "true" : undefined}
						>
							<div className="flex min-w-0 flex-none items-center gap-[7px] p-[9px_10px_7px] max-[820px]:min-h-12 max-[820px]:p-[4px_6px_4px_10px]">
								{column.kind === "label" && (
									// the reorder grab handle: a mouse/pen drags the list column (the
									// card drag is a different drag kind); a finger uses the `…`
									// menu's Move list left / right instead
									<button
										type="button"
										className="pi-kanban-col-handle -ml-0.5 flex size-4 flex-none cursor-grab touch-none items-center justify-center rounded-xs border-0 bg-transparent p-0 text-faint opacity-0 transition-opacity duration-100 group-focus-within/col:opacity-100 group-hover/col:opacity-100 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary active:cursor-grabbing max-[820px]:hidden"
										data-kanban-column-handle={column.id}
										aria-label={`Reorder the ${column.name} list`}
										title="Drag to reorder the list"
										onPointerDown={(event) => beginColumnDrag(event, column)}
									>
										<GripVertical size={12} aria-hidden="true" />
									</button>
								)}
								<ToneDot tone={listTone(column)} />
								<span
									className={`pi-kanban-col-name min-w-0 truncate text-xs font-bold tracking-[0.02em] max-[820px]:text-[13px] ${column.done ? "text-muted-foreground" : "text-foreground"}`}
									title={column.label ?? column.name}
								>
									{column.name}
								</span>
								<ColumnCount count={column.items.length} title={`${column.items.length} item(s)`} />
								{column.kind === "label" && column.closed !== undefined && column.closed > 0 && !closedShown && (
									<Badge
										asChild
										variant="secondary"
										className="pi-kanban-closed-chip h-[18px] flex-none border-transparent bg-[var(--bg-active)] px-1.5 py-0 text-[10px] font-semibold whitespace-nowrap text-muted-foreground tabular-nums hover:border-input hover:text-foreground max-[820px]:h-10 max-[820px]:px-2.5"
									>
										<button
											type="button"
											title={closedChipTitle}
											aria-label={closedChipLabel}
											onClick={() => setClosedList(true)}
										>
											+{column.closed} closed
										</button>
									</Badge>
								)}
								<span className={`pi-kanban-col-actions ml-auto flex flex-none items-center gap-0.5 transition-opacity duration-100 group-focus-within/col:opacity-100 group-hover/col:opacity-100 max-[820px]:opacity-100 ${isCollapsed ? "opacity-100" : "opacity-0"}`}>
									{/* fold / unfold: the chevron is the always-visible handle, so a folded
									    strip can be opened without hovering it first */}
									<IconButton
										label={`${isCollapsed ? "Expand" : "Collapse"} ${column.name}`}
										tooltip={isCollapsed ? "Expand this list" : "Collapse this list"}
										icon={
											<ChevronRight
												className={`transition-transform duration-100 ${isCollapsed ? "rotate-90" : ""}`}
												aria-hidden="true"
											/>
										}
										size="icon-sm"
										className="pi-kanban-col-fold text-faint hover:bg-accent hover:text-foreground"
										aria-expanded={!isCollapsed}
										data-kanban-column-collapse={column.id}
										onClick={() => toggleColumnCollapsed(column.id)}
									/>
									{column.kind !== "closed" && !isCollapsed && (
										<IconButton
											label={`Add item to ${column.name}`}
											tooltip="Add item to this list"
											icon={<Plus />}
											size="icon-sm"
											className="pi-kanban-col-btn text-faint hover:bg-accent hover:text-foreground"
											onClick={() => openNewItem(column)}
										/>
									)}
									{/* the list's own menu: reorder for keyboard / touch (a mouse drags
									    the header handle) and Remove list — Open/Closed are pinned, so
									    only a label list has one */}
									{column.kind === "label" && (
										<DropdownMenu modal={false}>
											<DropdownMenuTrigger asChild>
												<IconButton
													label={`List options for ${column.name}`}
													tooltip="List options"
													icon={<EllipsisVertical />}
													size="icon-sm"
													className="pi-kanban-col-menu-btn text-faint hover:bg-accent hover:text-foreground"
													data-kanban-column-menu={column.id}
												/>
											</DropdownMenuTrigger>
											<DropdownMenuContent
												aria-label={`List options for ${column.name}`}
												align="end"
												className="pi-kanban-colmenu-content w-auto min-w-[168px]"
											>
												<DropdownMenuItem
													disabled={labelIndex <= 0}
													data-kanban-column-move="left"
													onSelect={() => reorderList(column.id, labelIndex - 1)}
												>
													Move list left
												</DropdownMenuItem>
												<DropdownMenuItem
													disabled={labelIndex < 0 || labelIndex >= labelColumns.length - 1}
													data-kanban-column-move="right"
													onSelect={() => reorderList(column.id, labelIndex + 1)}
												>
													Move list right
												</DropdownMenuItem>
												<DropdownMenuItem
													data-kanban-column-collapse-menu={column.id}
													onSelect={() => toggleColumnCollapsed(column.id)}
												>
													{isCollapsed ? "Expand list" : "Collapse list"}
												</DropdownMenuItem>
												<DropdownMenuSeparator />
												<DropdownMenuItem
													variant="destructive"
													data-kanban-column-remove=""
													onSelect={() => removeList(column.id)}
												>
													Remove list
												</DropdownMenuItem>
											</DropdownMenuContent>
										</DropdownMenu>
									)}
								</span>
							</div>
							{!isCollapsed && (
								<div className="pi-kanban-col-items flex min-h-0 flex-[1_1_auto] flex-col gap-1.5 overflow-y-auto p-[0_8px_8px] [scrollbar-color:var(--scrollbar-thumb)_transparent] [scrollbar-width:thin] max-[820px]:gap-2">
									{cardNodes}
									{column.items.length === 0 && !isTarget && (
										<div className="my-0.5 rounded-[var(--kb-radius-card)] border border-dashed border-border px-2 py-3.5 text-center text-[11px] text-faint">
											No items
										</div>
									)}
								</div>
							)}
						</div>
					);
				})}
				{/* Add list — GitLab's entry at the end of the board: pick a project label
				    (or type a new one) and the board gets a label list for it */}
				<div className="pi-kanban-addlist flex flex-none items-start">
					<Btn
						variant="outline"
						className="pi-kanban-addlist-btn"
						title="Add a label list to this board"
						data-kanban-addlist=""
						onClick={() => setAddListOpen(true)}
					>
						<Plus size={13} />
						Add list
					</Btn>
				</div>
			</div>
			</>
		);
	};

	return (
		<KanbanTooltipRoot>
		<div
			className="pi-kanban"
			data-kanban-layout={mobile ? "mobile" : "wide"}
			data-kanban-filters={filtersOpen ? "open" : undefined}
		>
			<style data-plugin-css="pi-panel.kanban">{kanbanTw}</style>
			<style>{CSS}</style>
			{filtersOpen && <div className={SHEET_SCRIM} onClick={closeFilters} />}
			<div className="pi-kanban-bar flex min-w-0 flex-none flex-wrap items-center gap-1.5 border-b border-border bg-background px-3 py-2 max-[820px]:flex-nowrap max-[820px]:gap-1.5 max-[820px]:overflow-hidden max-[820px]:px-2.5 max-[820px]:py-1.5 max-[640px]:px-2">
				<Select
					value={selected.length === 0 ? SELECT_ALL_PROJECTS : selected}
					onValueChange={(next) => setSelected(next === SELECT_ALL_PROJECTS ? "" : next)}
				>
					<SelectTrigger
						className={`pi-kanban-project ${SELECT_TRIGGER} font-semibold text-[12.5px] max-[820px]:order-1 max-[820px]:flex-[3_1_0]`}
						title="Board view"
						aria-label="Board view"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value={SELECT_ALL_PROJECTS}>All projects</SelectItem>
							{projects.map((project: KanbanProject) => (
								<SelectItem key={project.id} value={project.id}>
									{project.name}
								</SelectItem>
							))}
							{selected.length > 0 && !projects.some((project) => project.id === selected) && (
								<SelectItem value={selected}>{selected} (unknown)</SelectItem>
							)}
						</SelectGroup>
					</SelectContent>
				</Select>
				<Btn
					variant="outline"
					className="max-[820px]:hidden"
					data-kb-wide-only
					title="Create a new project"
					onClick={() => setDetail({ kind: "project-new" })}
				>
					New project
				</Btn>
				{payload?.project != null && (
					<IconButton
						label="Project settings"
						icon={<Settings />}
						className="max-[820px]:hidden"
						data-kb-wide-only
						onClick={() => setDetail({ kind: "project", project: payload.project as string })}
					/>
				)}
				<span className="min-w-0 flex-[1_1_auto] max-[820px]:hidden" />
				<span
					className={`pi-kanban-live inline-flex items-center gap-[5px] text-[11px] whitespace-nowrap text-faint max-[820px]:order-5 max-[820px]:flex-none`}
					title={`Board stream (SSE): ${liveLabel}`}
					role="status"
					aria-label={`Board stream: ${liveLabel}`}
				>
					<i
						className={`size-1.5 rounded-full ${
							liveState === "live"
								? "bg-primary shadow-[0_0_0_3px_var(--accent-soft)]"
								: liveState === "stale"
									? "bg-warning shadow-[0_0_0_3px_var(--amber-soft)]"
									: "bg-destructive shadow-[0_0_0_3px_var(--red-soft)]"
						}`}
						aria-hidden="true"
					/>
					<span className="max-[640px]:hidden">{liveLabel}</span>
				</span>
				<Btn
					variant="default"
					className="pi-kanban-new-item max-[820px]:order-3 max-[820px]:flex-none"
					title="Create a new item"
					onClick={() => openNewItem(null)}
				>
					<Plus size={13} />
					New
				</Btn>
				{/* List Options (GitLab's board config): a Radix DropdownMenu of
				    `menuitemcheckbox` rows that write the board config on screen — a project's
				    own or the global overview's; a phone reaches the same two switches from
				    the filters sheet instead */}
				<DropdownMenu open={listMenuOpen} onOpenChange={setListMenuOpen} modal={false}>
					<DropdownMenuTrigger asChild>
						<IconButton
							label="List options"
							className="pi-kanban-listmenu-btn max-[820px]:hidden"
							icon={<SlidersHorizontal />}
							data-kb-wide-only
						/>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						aria-label="List options"
						align="end"
						className="pi-kanban-listmenu-content w-auto min-w-[196px]"
					>
						<DropdownMenuLabel className="text-[10px] font-bold tracking-[0.06em] text-faint uppercase">
							List options
						</DropdownMenuLabel>
						<DropdownMenuCheckboxItem
							checked={listOptions.showOpenList}
							data-kanban-listoption="show-open-list"
							onCheckedChange={() => setOpenList(!listOptions.showOpenList)}
						>
							Show Open list
						</DropdownMenuCheckboxItem>
						<DropdownMenuCheckboxItem
							checked={listOptions.showClosedList}
							data-kanban-listoption="show-closed-list"
							onCheckedChange={() => setClosedList(!listOptions.showClosedList)}
						>
							Show Closed list
						</DropdownMenuCheckboxItem>
						<DropdownMenuSeparator />
						<DropdownMenuItem
							data-kanban-listoption="add-list"
							onSelect={() => setAddListOpen(true)}
						>
							Add list…
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
				<IconButton
					label="Refresh"
					className="pi-kanban-refresh max-[820px]:hidden"
					icon={<RefreshCw />}
					data-kb-wide-only
					onClick={() => void fetchBoard(genRef.current)}
				/>
				{/* a wide board wraps here: search + the filters group form row 2.
				    A phone drops the break and orders the same children into one row. */}
				<span className="pi-kanban-bar-break h-[3px] flex-[0_0_100%] max-[820px]:hidden" aria-hidden="true" />
				<Input
					className="pi-kanban-search h-[30px] w-[220px] flex-[0_1_220px] text-xs max-[820px]:order-2 max-[820px]:h-11 max-[820px]:w-auto max-[820px]:flex-[4_1_0] max-[820px]:text-base"
					type="search"
					placeholder="Search title or description…"
					aria-label="Search items"
					value={search}
					onChange={(event: ChangeEvent<HTMLInputElement>) => setSearch(event.target.value)}
				/>
				<IconButton
					label="Filters and board tools"
					className="pi-kanban-filterbtn hidden max-[820px]:order-4 max-[820px]:inline-flex max-[820px]:flex-none"
					ref={filterBtnRef}
					aria-haspopup="dialog"
					aria-expanded={filtersOpen}
					aria-controls="pi-kanban-filters"
					icon={
						<>
							<Funnel />
							{activeFilters > 0 && (
								<span className="inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground tabular-nums">
									{activeFilters}
								</span>
							)}
						</>
					}
					onClick={() => setFiltersOpen((open) => !open)}
				/>
				<div
					className="pi-kanban-filters flex min-w-0 flex-[1_1_auto] flex-wrap items-center gap-1.5"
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
							<div className={SHEET_GRIP} aria-hidden="true" />
							<div className={SHEET_HEAD}>
								<span className={SHEET_TITLE} id="pi-kanban-filters-title">
									Filters
								</span>
								<span className={SHEET_SUB}>{liveLabel}</span>
								<IconButton
									label="Close"
									tooltip="Close (Esc)"
									icon={<X />}
									onClick={closeFilters}
								/>
							</div>
						</>
					)}
				{filtersOpen && <span className={SHEET_LABEL}>Assignee</span>}
				<Select
					value={assigneeFilter.length === 0 ? SELECT_ANY : assigneeFilter}
					onValueChange={(next) => setAssigneeFilter(next === SELECT_ANY ? "" : next)}
				>
					<SelectTrigger
						className={SELECT_TRIGGER}
						title="Filter by assignee"
						aria-label="Filter by assignee"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value={SELECT_ANY}>Anyone</SelectItem>
							{(payload?.assignees ?? []).map((assignee) => (
								<SelectItem key={assignee} value={assignee}>
									{shortActor(assignee)}
								</SelectItem>
							))}
						</SelectGroup>
					</SelectContent>
				</Select>
				{filtersOpen && <span className={SHEET_LABEL}>Label</span>}
				<Select
					value={labelFilter.length === 0 ? SELECT_ANY : labelFilter}
					onValueChange={(next) => setLabelFilter(next === SELECT_ANY ? "" : next)}
				>
					<SelectTrigger
						className={SELECT_TRIGGER}
						title="Filter by label"
						aria-label="Filter by label"
					>
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectGroup>
							<SelectItem value={SELECT_ANY}>Any label</SelectItem>
						</SelectGroup>
						{/* ONE flat label group: an item has no status any more, so there is
						    no State / Labels split — every label (state::* included) is a label */}
						{labelOptions.length > 0 && (
							<SelectGroup>
								<SelectLabel>Labels</SelectLabel>
								{labelOptions.map((label) => (
									<SelectItem key={label} value={label}>
										{label}
									</SelectItem>
								))}
							</SelectGroup>
						)}
					</SelectContent>
				</Select>
				{assigneeFilter.length > 0 && (
					<button
						type="button"
						className="pi-kanban-filter-chip inline-flex h-6 cursor-pointer items-center gap-[5px] rounded-full border border-primary-border bg-primary-soft px-2 text-[11px] font-semibold text-primary hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:h-[34px] max-[820px]:px-2.5"
						title={`Clear the assignee filter (${assigneeFilter})`}
						onClick={() => setAssigneeFilter("")}
					>
						@{shortActor(assigneeFilter)}
						<span className="text-[10px] text-muted-foreground">
							<X size={10} />
						</span>
					</button>
				)}
				{labelFilter.length > 0 && (
					<button
						type="button"
						className="pi-kanban-filter-chip inline-flex h-6 cursor-pointer items-center gap-[5px] rounded-full border border-primary-border bg-primary-soft px-2 text-[11px] font-semibold text-primary hover:border-primary focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary max-[820px]:h-[34px] max-[820px]:px-2.5"
						title={`Clear the label filter (${labelFilter})`}
						onClick={() => setLabelFilter("")}
					>
						#{labelFilter}
						<span className="text-[10px] text-muted-foreground">
							<X size={10} />
						</span>
					</button>
				)}
				{activeFilters > 0 && (
					<Btn variant="ghost" title="Clear every filter" onClick={clearFilters}>
						Clear
					</Btn>
				)}
				<span className="min-w-0 flex-[1_1_auto]" />
				{payload !== null && (
					<span
						className="pi-kanban-resultcount text-[11px] whitespace-nowrap text-faint tabular-nums"
						title={`${activeFilters} active filter(s)`}
					>
						{boardItemCount(payload.board)} item{boardItemCount(payload.board) === 1 ? "" : "s"} ·{" "}
						{payload.board.columns.length} list{payload.board.columns.length === 1 ? "" : "s"}
					</span>
				)}
				{/* the sheet half of the same container: only on a phone, and only
				    while open — the wide toolbar renders none of it */}
				{filtersOpen && (
					<>
						<div className={SHEET_SEP} />
						<span className={SHEET_LABEL}>List options</span>
						<label
							className={`${SHEET_ROW} pi-kanban-sheet-row cursor-pointer`}
							data-kanban-sheet-row="show-open-list"
							title="Show the Open list"
						>
							<Checkbox
								checked={listOptions.showOpenList}
								aria-label="Show Open list"
								onCheckedChange={() => setOpenList(!listOptions.showOpenList)}
							/>
							Show Open list
						</label>
						<label
							className={`${SHEET_ROW} pi-kanban-sheet-row cursor-pointer`}
							data-kanban-sheet-row="show-closed-list"
							title="Show the Closed list"
						>
							<Checkbox
								checked={closedShown}
								aria-label="Show Closed list"
								onCheckedChange={() => setClosedList(!listOptions.showClosedList)}
							/>
							Show Closed list
						</label>
						<button
							type="button"
							className={`${SHEET_ROW} pi-kanban-sheet-row`}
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
								className={`${SHEET_ROW} pi-kanban-sheet-row`}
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
							className={`${SHEET_ROW} pi-kanban-sheet-row`}
							data-kanban-sheet-row="refresh"
							onClick={() => void fetchBoard(genRef.current)}
						>
							Refresh board
						</button>
						<div className={SHEET_FOOT}>
							{activeFilters > 0 && (
								<Btn variant="ghost" onClick={clearFilters}>
									Clear filters
								</Btn>
							)}
							<span className="min-w-0 flex-[1_1_auto]" />
							<Btn variant="default" onClick={closeFilters}>
								Done
							</Btn>
						</div>
					</>
				)}
			</div>
			</div>

			{notice !== null && (
				<div className={NOTICE} role="status">
					<span className={NOTICE_ICON}>
						<TriangleAlert size={12} />
					</span>
					<span className="min-w-0 flex-[1_1_auto]">{notice}</span>
					<IconButton
						label="Dismiss"
						className="pi-kanban-notice-dismiss"
						icon={<X />}
						onClick={() => setNotice(null)}
					/>
				</div>
			)}
			{error !== null && (
				<div className={NOTICE} role="alert">
					<span className={NOTICE_ICON}>
						<TriangleAlert size={12} />
					</span>
					<span className="min-w-0 flex-[1_1_auto]">{error}</span>
					<Btn variant="outline" className="pi-kanban-notice-retry" onClick={() => void fetchBoard(genRef.current)}>
						Retry
					</Btn>
				</div>
			)}
			{payload !== null && payload.board.broken.length > 0 && (
				<div className={`${NOTICE} ${NOTICE_INFO}`} role="status">
					<span className={`${NOTICE_ICON} text-warning`}>
						<TriangleAlert size={12} />
					</span>
					<span className="min-w-0 flex-[1_1_auto]">
						{payload.board.broken.length} item file(s) could not be parsed and were skipped
					</span>
				</div>
			)}
			{payload !== null && (payload.board.hiddenUnlabeled ?? 0) > 0 && (
				<div className={`${NOTICE} ${NOTICE_INFO} pi-kanban-unlabeled-notice`} role="status">
					<span className={`${NOTICE_ICON} text-warning`}>
						<TriangleAlert size={12} />
					</span>
					<span className="min-w-0 flex-[1_1_auto]">
						{payload.board.hiddenUnlabeled} unlabeled item(s) are hidden because the Open list is off — turn
						on Show Open list (List Options) or give them a label
					</span>
				</div>
			)}
			{payload !== null && closedNoticeOf(payload.board, closedShown) && (
				<div className={`${NOTICE} ${NOTICE_INFO} pi-kanban-closed-notice`} role="status">
					<span className={`${NOTICE_ICON} text-muted-foreground`}>
						<Columns3 size={12} />
					</span>
					<span className="min-w-0 flex-[1_1_auto]">
						{payload.board.closedCount} closed item{payload.board.closedCount === 1 ? "" : "s"} — enable
						the Closed list (List Options) or add a label list to see them
					</span>
					<Btn
						variant="outline"
						className="pi-kanban-closed-notice-action"
						title={closedActionTitle}
						onClick={() => setClosedList(true)}
					>
						{closedActionLabel}
					</Btn>
				</div>
			)}

			{payload === null ? (
				error !== null ? (
					<EmptyState icon={<TriangleAlert size={28} />} title="Board unavailable.">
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
					className="pi-kanban-scrim absolute inset-0 z-[15] bg-[var(--kb-scrim)]"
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

			{addListOpen && payload !== null && (
				<AddListDialog
					labels={sortLabels(payload.labels ?? [])}
					lists={currentLists()}
					busy={busy}
					onAdd={addList}
					onClose={() => setAddListOpen(false)}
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
						const patch = projectPatchFromForm(baseValues, values);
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
					/>
				) : (
					<div
						className="pi-kanban-drawer absolute top-0 right-0 bottom-0 z-20 flex w-[min(var(--kb-drawer-w),100%)] flex-col border-l border-border bg-card shadow-[var(--shadow-sheet)] [--kb-drawer-w:880px] max-[820px]:fixed max-[820px]:inset-0 max-[820px]:h-[100dvh] max-[820px]:w-full max-[820px]:border-l-0 max-[820px]:pt-[env(safe-area-inset-top,0px)]"
						data-kanban-detail-loading=""
						role="dialog"
						aria-modal="true"
						tabIndex={-1}
					>
						<div className="flex min-h-11 min-w-0 flex-none items-center gap-2 border-b border-border px-3 py-2.5">
							<div className="flex min-w-0 flex-[1_1_auto] items-baseline gap-1.5 overflow-hidden text-xs whitespace-nowrap text-ellipsis text-muted-foreground">
								<span className="pi-kanban-detail-key flex-none truncate font-mono text-[10.5px] text-muted-foreground">
									{detail.project}#{detail.number}
								</span>
							</div>
							<IconButton label="Close" tooltip="Close (Esc)" icon={<X />} onClick={() => setDetail(null)} />
						</div>
						<div className="pi-kanban-drawer-body pi-kanban-detail-body grid grid-cols-[minmax(0,1fr)_232px] items-start gap-0 overflow-y-auto bg-[linear-gradient(to_left,var(--bg)_232px,var(--border)_232px,var(--border)_233px,transparent_233px)] p-0 max-[820px]:grid-cols-1 max-[820px]:bg-none">
							<div className="pi-kanban-article flex min-w-0 flex-col gap-[18px] px-7 pt-[22px] pb-8 text-[13px] leading-[1.55] max-[820px]:gap-4 max-[820px]:p-[16px_16px_24px]">
								{itemError !== null ? (
									<>
										<span className="text-[11px] text-warning">{itemError}</span>
										<div className={`pi-kanban-composer-row ${ROW}`}>
											<Btn
												variant="outline"
												onClick={() =>
													void loadItem(
														{ project: detail.project, number: detail.number },
														false,
													)
												}
											>
												Retry
											</Btn>
										</div>
									</>
								) : (
									<>
										<Skeleton className={SKEL} style={{ width: "52%", height: 20 }} />
										<Skeleton className={SKEL} style={{ width: 120, height: 12 }} />
										<Skeleton className={SKEL} style={{ width: "100%", height: 10 }} />
										<Skeleton className={SKEL} style={{ width: "92%", height: 10 }} />
										<Skeleton className={SKEL} style={{ width: "70%", height: 10 }} />
									</>
								)}
							</div>
							<div className={RAIL}>
								<div className={RAIL_BODY}>
									<Skeleton className={SKEL} style={{ width: 70, height: 9 }} />
									<Skeleton className={SKEL} style={{ width: "100%", height: 14 }} />
									<Skeleton className={SKEL} style={{ width: 70, height: 9 }} />
									<Skeleton className={SKEL} style={{ width: "80%", height: 14 }} />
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
					// the labels sheet: one flat checklist of the board's label lists plus
					// any other label the card carries — ticking adds, unticking removes
					const targets = labelTargets({
						item,
						lists: projectBoardLists(project),
						board: payload.board,
					});
					return (
						<Sheet
							open
							onOpenChange={(next) => {
								if (!next) setSheet(null);
							}}
						>
							<SheetContent
								side="bottom"
								showCloseButton={false}
								className="pi-kanban-sheet pi-kanban-labels-sheet max-h-[82dvh] gap-0 rounded-t-2xl border-t border-border bg-card p-0 pb-[env(safe-area-inset-bottom,0px)] shadow-[var(--shadow-pop)]"
								data-kanban-sheet="labels"
								aria-modal="true"
								aria-label={`Labels for ${key}`}
								tabIndex={-1}
								ref={sheetRef}
								onCloseAutoFocus={(event) => event.preventDefault()}
							>
								<div className={SHEET_GRIP} aria-hidden="true" />
								<div className={SHEET_HEAD}>
									<span className={SHEET_TITLE}>
										{key} · {item.title}
									</span>
									<IconButton
										label="Close"
										tooltip="Close (Esc)"
										icon={<X />}
										onClick={() => setSheet(null)}
									/>
								</div>
								<div className={SHEET_BODY}>
									<span className={SHEET_LABEL}>Labels</span>
									{targets.length === 0 && (
										<span className="px-1 pb-1 text-xs text-muted-foreground">No labels on this board</span>
									)}
									{targets.map((target) => (
										<button
											type="button"
											key={target.label}
											className={`${SHEET_ROW} pi-kanban-sheet-row`}
											data-kanban-sheet-row="label"
											data-kanban-sheet-label={target.label}
											data-kanban-list="label"
											aria-pressed={target.checked ? "true" : "false"}
											onClick={() => void toggleLabelFromSheet(item, target)}
										>
											<ToneDot tone={labelTone(target.label)} />
											{target.label}
											{target.count !== undefined && (
												<span className="ml-auto">
													<ColumnCount count={target.count} />
												</span>
											)}
											{target.checked && (
												<span className="ml-auto text-[13px] text-primary" aria-hidden="true">
													✓
												</span>
											)}
										</button>
									))}
									<div className={SHEET_SEP} />
									<button
										type="button"
										className={`${SHEET_ROW} pi-kanban-sheet-row`}
										data-kanban-sheet-row="open"
										onClick={() => {
											setSheet(null);
											openItem(item.project, item.number);
										}}
									>
										Open details
									</button>
								</div>
							</SheetContent>
						</Sheet>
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
				<div
					className="pi-kanban-ghost pointer-events-none fixed z-[90] max-w-[220px] -translate-x-1/2 -translate-y-1/2 rotate-1 overflow-hidden text-ellipsis whitespace-nowrap rounded-[var(--kb-radius-card)] border border-primary bg-popover px-[9px] py-1.5 text-xs text-foreground shadow-[var(--shadow-pop)]"
					style={{ left: drag.x, top: drag.y } as CSSProperties}
				>
					{drag.kind === "column" ? (
						<>
							<GripVertical size={11} className="inline align-[-1px] text-faint" aria-hidden="true" /> {drag.name}
						</>
					) : (
						<>
							<span className="flex-none font-mono text-[10.5px] text-muted-foreground">#{drag.number}</span>{" "}
							{drag.title}
						</>
					)}
				</div>
			)}
		</div>
		</KanbanTooltipRoot>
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
