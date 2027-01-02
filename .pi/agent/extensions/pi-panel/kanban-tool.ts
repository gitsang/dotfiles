/**
 * kanban-tool — the `kanban` LLM tool: its static definition (name, schema,
 * model-facing text) and the executor that maps ONE tool call onto the kanban
 * store/query layers. Nothing here touches tmux or the browser: the tool is the
 * agent-side surface, `kanban-command.ts` is the human slash command and
 * `pi-web` is the browser surface.
 *
 * Everything in `KANBAN_TOOL_SPEC` is fixed at registration and part of every
 * session's cached prompt prefix, so it carries no counts, callsigns or state
 * (pi-telecom/tool.ts, rule 1): the description names the actions and the
 * `id` syntax, nothing else.
 *
 * Every action resolves its kanban root from the same config layers as the
 * rest of pi-panel (`loadKanbanConfig`), its project from the REGISTRY by
 * explicit id (there is no cwd → project fallback: a kanban project is a
 * logical project a human registered), and its actor from
 * `resolveActor` (PI_TELECOM_CALLSIGN → session name → `agent:<session8>`).
 * A failure is structured — `{ ok: false, error: { code, message, … } }` with
 * code `not_found` / `conflict` (carrying the on-disk item and a retry hint) /
 * `invalid_request` / `unavailable` — never an exception.
 */
import type { ExtensionAPI, ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { JsonValue } from "@earendil-works/pi-ai";
import { Type, type Static } from "typebox";
import { loadKanbanConfig, type ResolvedKanbanConfig } from "./kanban/config.ts";
import { resolveKanbanDir } from "./kanban/io.ts";
import { BOARD_MIGRATION_VERSION, migrateAllBoards, migrateBoard, type MigrationReport } from "./kanban/migrate.ts";
import {
	defaultBoardConfig,
	fail,
	itemInList,
	itemKey,
	labelScope,
	normalizeBoardConfig,
	nonEmptyString,
	nonNegativeInt,
	ok,
	parseItemKey,
	positiveInt,
	resolveActor,
	errorMessage,
	visibleLists,
	withScopedLabel,
	withoutScopedLabel,
	type BoardConfig,
	type BoardList,
	type BoardListKind,
	type Fail,
	type ItemLink,
	type KanbanActor,
	type KanbanItem,
	type KanbanProject,
	type StoreFailure,
	type StoreResult,
} from "./kanban/model.ts";
import {
	createProject,
	deleteProject,
	findProject,
	listProjects,
	readGlobalBoard,
	resolveColumns,
	updateGlobalBoard,
	updateProject,
	type GlobalBoardPatch,
} from "./kanban/projects.ts";
import {
	boardView,
	itemView,
	type BoardFilter,
	type BoardView,
	type KanbanItemView,
} from "./kanban/query.ts";
import {
	addComment,
	archiveItem,
	claimItem,
	deleteItem,
	linkItems,
	readBoardItems,
	rebuildDerived,
	releaseItem,
	setParent,
	unlinkItems,
	updateItem,
	createItem,
	listEvents,
	getItem,
	type ItemPatch,
	type MutationOptions,
} from "./kanban/store.ts";

export const KANBAN_TOOL_NAME = "kanban";

/** The actions, in the order the description and the schema list them. */
export const KANBAN_TOOL_ACTIONS = [
	"board",
	"list",
	"show",
	"new",
	"update",
	"label",
	"claim",
	"release",
	"comment",
	"link",
	"unlink",
	"parent",
	"archive",
	"close",
	"reopen",
	"delete",
	"projects",
	"project_new",
	"project_update",
	"project_delete",
	"events",
	"sync",
	"lists",
	"migrate",
] as const;
export type KanbanToolAction = (typeof KANBAN_TOOL_ACTIONS)[number];

/** Structured failure codes the tool can answer with. */
export type KanbanToolErrorCode = "not_found" | "conflict" | "invalid_request" | "unavailable";

/** A string enum as one flat `enum`: some providers reject a union of literals. */
function stringEnum<T extends readonly string[]>(values: T, description: string) {
	return Type.Unsafe<T[number]>({ type: "string", enum: [...values], description });
}

const ID_DESCRIPTION = 'item id "<project>#<number>" (or a bare number when `project` is given)';
const LINKS_DESCRIPTION =
	'link/unlink/new: { type?, item } — type is a short lowercase word (default "relates"), item is a number on the same board';

export const kanbanToolParameters = Type.Object({
	action: stringEnum(KANBAN_TOOL_ACTIONS, "What to do."),
	project: Type.Optional(
		Type.String({
			description:
				"project id (see projects). Required by new, project_delete and any action whose `id` is a bare number (project_update: required unless scope is \"all\" — that patches the global overview's own lists and List Options instead); board/list/lists/events/sync fall back to the only project, else all projects.",
		}),
	),
	id: Type.Optional(
		Type.String({
			description: `${ID_DESCRIPTION}; project_new: the new project's id (slug; default: derived from the name).`,
		}),
	),
	name: Type.Optional(
		Type.String({ description: "project_new (required) / project_update: the project's display name." }),
	),
	repos: Type.Optional(
		Type.Array(Type.String(), {
			description:
				'project_new / project_update: replace the project\'s repository list (remote urls or local paths; informational, never used to attribute items).',
		}),
	),
	paths: Type.Optional(
		Type.Array(Type.String(), {
			description:
				'project_new / project_update: replace the project\'s local directory list (informational only).',
		}),
	),
	force: Type.Optional(
		Type.Boolean({
			description:
				'project_delete: delete even when the board still holds items (its board moves to boards/.trash/). delete: delete an item that is not in the Closed list yet (default false: an open item is refused — close it first).',
		}),
	),
	label: Type.Optional(
		Type.String({
			description:
				"board/list: only the items carrying this label — a full label (state::doing, priority::high) or a short name (doing, high).",
		}),
	),
	add: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"label: labels to add to the item (a scoped label `scope::name` replaces the item's label of the same scope).",
		}),
	),
	remove: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"label: labels to take off the item (a scoped label drops every label of its scope; a plain label matches itself).",
		}),
	),
	showOpenList: Type.Optional(
		Type.Boolean({
			description:
				"project_update: the board's `Show Open list` List Option (the leftmost list: every non-archived item). Defaults to true. With scope \"all\" it is the global overview's own option.",
		}),
	),
	showClosedList: Type.Optional(
		Type.Boolean({
			description:
				"project_update: the board's `Show Closed list` List Option (the rightmost list: every closed/archived item). Defaults to false — closed items are then only counted (`N closed`). With scope \"all\" it is the global overview's own option.",
		}),
	),
	dryRun: Type.Optional(
		Type.Boolean({ description: "migrate: report what would change without writing anything (default false)." }),
	),
	title: Type.Optional(Type.String({ description: "new (required): the item's title; update: renames it." })),
	description: Type.Optional(
		Type.String({ description: "new/update: the item's markdown body; project_new/project_update: the project's description." }),
	),
	message: Type.Optional(Type.String({ description: "comment: the comment text." })),
	assignees: Type.Optional(
		Type.Array(Type.String(), {
			description: 'new/update: replace the assignee list with these actor ids ("agent:<name>", "human:<name>").',
		}),
	),
	labels: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"new/update: replace the item's label list. Scoped labels (scope::name) are mutually exclusive — state::doing replaces state::todo. project_*: the project's label pool.",
		}),
	),
	lists: Type.Optional(
		Type.Array(Type.String(), {
			description:
				"project_update: replace the board's label lists, in board order (e.g. [\"state::doing\", \"state::todo\"] — add, remove or reorder a label list; Open/Closed are implicit and stay). An empty array [] is legal: no label lists at all, only Open/Closed. With scope \"all\" the lists are the global overview's own (a label list there buckets every project's items carrying that label).",
		}),
	),
	weight: Type.Optional(Type.Number({ description: "new/update: a finite weight for ordering." })),
	startDate: Type.Optional(Type.String({ description: "new/update: start day (YYYY-MM-DD)." })),
	dueDate: Type.Optional(Type.String({ description: "new/update: due day (YYYY-MM-DD)." })),
	parent: Type.Optional(
		Type.String({
			description: 'parent: the parent id (bare number on the same board), or "none" to clear it.',
		}),
	),
	archived: Type.Optional(
		Type.Boolean({
			description:
				"archive: true closes the item (the Closed list; default), false reopens it (Open list). Close is separate from the labels: it keeps them and only sets the archive flag + closedAt; no label ever closes an item.",
		}),
	),
	links: Type.Optional(
		Type.Array(
			Type.Object({
				type: Type.Optional(Type.String({ description: 'link type (default "relates")' })),
				item: Type.Integer({ description: "the linked item's number on the same board" }),
			}),
			{ description: `${LINKS_DESCRIPTION}.` },
		),
	),
	order: Type.Optional(Type.Number({ description: "new/update: explicit position in the board's order space." })),
	base: Type.Optional(
		Type.Object({}, {
			additionalProperties: true,
			description:
				"update/label/claim/release/comment/link/unlink/parent/archive/close/reopen/delete: the field values you read; the write is refused (conflict) when any patched field no longer holds them.",
		}),
	),
	expectedRev: Type.Optional(
		Type.Integer({ description: "optimistic guard: the item's rev you read; refused (conflict) when the item changed." }),
	),
	scope: Type.Optional(
		stringEnum(
			["project", "all"] as const,
			'board/list/lists/events/sync: "project" (default) or "all". project_update: "all" patches the global overview board (lists/showOpenList/showClosedList only, no `project`).',
		),
	),
	includeArchived: Type.Optional(
		Type.Boolean({
			description:
				"board/list: also show closed (archived) items in the label lists (default false: closed items belong to the Closed list, which is hidden unless the board's showClosedList is on).",
		}),
	),
	limit: Type.Optional(
		Type.Integer({ description: "board: items per list; list/events: how many (0 = all). Defaults: 20/50/20." }),
	),
});

export type KanbanToolParams = Static<typeof kanbanToolParameters>;

export type KanbanToolDetails = Record<string, unknown>;

export interface KanbanToolResult {
	content: Array<{ type: "text"; text: string }>;
	details: KanbanToolDetails;
	structuredContent: JsonValue;
	isError?: boolean;
}

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------

/** A successful result: its text for the model and the same facts as data. */
export function toolOk(text: string, details: KanbanToolDetails = {}): KanbanToolResult {
	const data: KanbanToolDetails = { ok: true, ...details };
	return {
		content: [{ type: "text", text }],
		details: data,
		structuredContent: data as unknown as JsonValue,
	};
}

/** A structured failure; `error` is never just a string. */
export function toolFail(
	code: KanbanToolErrorCode,
	message: string,
	extra: Record<string, unknown> = {},
): KanbanToolResult {
	const error: Record<string, unknown> = { code, message, ...extra };
	const data: KanbanToolDetails = { ok: false, error };
	return {
		content: [{ type: "text", text: `kanban: ${code}: ${message}` }],
		details: data,
		structuredContent: data as unknown as JsonValue,
		isError: true,
	};
}

/** Store/query failure → structured tool failure (conflicts keep the item). */
export function toolFailFromStore(failure: Fail): KanbanToolResult {
	const error: StoreFailure = failure.error;
	switch (error.code) {
		case "not-found":
			return toolFail("not_found", error.message);
		case "conflict": {
			const extra: Record<string, unknown> = {
				hint: "re-read the item (show) and retry with the new rev",
			};
			if (error.fields !== undefined) extra.fields = [...error.fields];
			if (error.current !== undefined) extra.current = summarizeItem(error.current);
			return toolFail("conflict", error.message, extra);
		}
		case "not-archived":
			return toolFail("invalid_request", error.message, {
				...(error.current !== undefined ? { current: summarizeItem(error.current) } : {}),
			});
		case "invalid":
		case "cycle":
			return toolFail("invalid_request", error.message, {
				...(error.fields !== undefined ? { fields: [...error.fields] } : {}),
			});
		default:
			return toolFail("unavailable", error.message);
	}
}

// ---------------------------------------------------------------------------
// Session plumbing: config, actor, project, item id
// ---------------------------------------------------------------------------

/** The kanban config for this session (the four pi-panel layers). */
export function sessionKanbanConfig(ctx: ExtensionContext): ResolvedKanbanConfig {
	const trusted =
		typeof ctx.isProjectTrusted === "function" ? ctx.isProjectTrusted() === true : false;
	return loadKanbanConfig({ cwd: ctx.cwd, isProjectTrusted: trusted });
}

/** The actor behind this session's calls: callsign → session name → agent:<id8>. */
export function sessionActor(ctx: ExtensionContext): KanbanActor {
	const manager = ctx.sessionManager as
		| { getSessionName?: () => string | undefined; getSessionId?: () => string | undefined }
		| undefined;
	let sessionName: string | undefined;
	let sessionId: string | undefined;
	try {
		sessionName = manager?.getSessionName?.();
		sessionId = manager?.getSessionId?.();
	} catch {
		// a host without a session manager still gets a stable-enough actor
	}
	return resolveActor({ sessionName: sessionName ?? null, sessionId: sessionId ?? null });
}

export interface ProjectRefOptions {
	/** kanban root (default `resolveKanbanDir()`) */
	dir?: string;
	/** the project id the caller named */
	project?: string;
}

/**
 * The project a call names, resolved from the registry by explicit id. There is
 * no cwd → project fallback: a kanban project is a logical project a human
 * registered (`project_new`, `/pi-panel:kanban project new`, the web panel), so
 * every caller names it.
 */
export function resolveProjectRef(opts: ProjectRefOptions): StoreResult<{ project: KanbanProject }> {
	const root = resolveKanbanDir(opts.dir);
	const explicit = nonEmptyString(opts.project);
	const projects = listProjects(root);
	if (!explicit) {
		return fail("invalid", "project is required (see the projects action for the available ids)");
	}
	const found = projects.find((project) => project.id === explicit);
	if (!found) {
		const available = projects.map((project) => project.id).join(", ");
		return fail(
			"not-found",
			available.length > 0
				? `no kanban project "${explicit}" (available: ${available})`
				: `no kanban project "${explicit}" — create one with project_new`,
		);
	}
	return ok({ project: found });
}

/** `"<project>#<number>"`, `"#<number>"` or `"<number>"` (+ the project it belongs to). */
export function parseItemRef(
	value: unknown,
	project?: string,
): { project: string; number: number } | null {
	if (typeof value === "number") {
		const number = positiveInt(value);
		return number !== undefined && nonEmptyString(project)
			? { project: project as string, number }
			: null;
	}
	const text = typeof value === "string" ? value.trim() : "";
	if (text.length === 0) return null;
	if (text.indexOf("#") > 0) return parseItemKey(text);
	const match = /^#?(\d+)$/.exec(text);
	const number = match ? Number.parseInt(match[1], 10) : Number.NaN;
	if (!Number.isSafeInteger(number) || number <= 0) return null;
	const owner = nonEmptyString(project);
	return owner ? { project: owner, number } : null;
}

export interface ItemTarget {
	root: string;
	project: string;
	number: number;
	item: KanbanItem;
	actor: KanbanActor;
}

/**
 * Resolve an item reference to its board: a full `<project>#<number>` key names
 * its own project, a bare number needs `opts.project` (no cwd fallback). The
 * item must exist.
 */
export function resolveItemTarget(
	ctx: ExtensionContext,
	idValue: unknown,
	opts: { project?: string; actor?: KanbanActor } = {},
): StoreResult<{ target: ItemTarget }> {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const actor = opts.actor ?? sessionActor(ctx);
	const raw = idValue === undefined || idValue === null ? "" : String(idValue).trim();
	if (raw.length === 0) {
		return fail("invalid", "this needs an item id (\"<project>#<number>\" or a number with `project`)");
	}
	if (raw.includes("#")) {
		const parsed = parseItemRef(raw);
		if (!parsed) return fail("invalid", `invalid item id "${raw}" (expected "<project>#<number>")`);
		const item = getItem(root, parsed.project, parsed.number);
		if (!item) return fail("not-found", `item ${itemKey(parsed.project, parsed.number)} not found`);
		return ok({ target: { root, project: parsed.project, number: parsed.number, item, actor } });
	}
	const resolved = resolveProjectRef({ dir: root, project: opts.project });
	if (!resolved.ok) return resolved;
	const project = resolved.project.id;
	const parsed = parseItemRef(raw, project);
	if (!parsed) {
		return fail("invalid", `invalid item id "${raw}" (expected a number or "<project>#<number>")`);
	}
	const item = getItem(root, parsed.project, parsed.number);
	if (!item) return fail("not-found", `item ${itemKey(parsed.project, parsed.number)} not found`);
	return ok({ target: { root, project: parsed.project, number: parsed.number, item, actor } });
}

/** `action`'s target: the item `id` names, mutated as this session's actor. */
function resolveTarget(
	ctx: ExtensionContext,
	params: KanbanToolParams,
): StoreResult<{ target: ItemTarget }> {
	return resolveItemTarget(ctx, params.id, { project: params.project });
}

/** The board config of a project (defaults when the project is not registered). */
function boardConfigOf(root: string, project: string): BoardConfig {
	return normalizeBoardConfig(findProject(root, project)?.board, defaultBoardConfig());
}

function resolveProjectFor(
	ctx: ExtensionContext,
	params: { project?: string },
): StoreResult<{ root: string; project: string; config: ResolvedKanbanConfig }> {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const resolved = resolveProjectRef({ dir: root, project: params.project });
	if (!resolved.ok) return resolved;
	return ok({ root, project: resolved.project.id, config: { ...config, directory: root } });
}

export interface ViewTarget {
	/** true: the global overview over every registered project */
	all: boolean;
	project?: string;
}

/**
 * Which board a read looks at: an explicit `project` (it must be registered),
 * `scope: "all"`, or — with neither — the only registered project when there is
 * exactly one, otherwise the global overview over all projects.
 */
function resolveView(
	ctx: ExtensionContext,
	params: { project?: string; scope?: "project" | "all" },
): StoreResult<{ root: string; config: ResolvedKanbanConfig; target: ViewTarget }> {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const resolvedConfig: ResolvedKanbanConfig = { ...config, directory: root };
	const explicit = nonEmptyString(params.project);
	if (explicit) {
		const resolved = resolveProjectRef({ dir: root, project: explicit });
		if (!resolved.ok) return resolved;
		return ok({ root, config: resolvedConfig, target: { all: false, project: resolved.project.id } });
	}
	if (params.scope === "all") return ok({ root, config: resolvedConfig, target: { all: true } });
	const projects = listProjects(root);
	if (projects.length === 1) {
		return ok({ root, config: resolvedConfig, target: { all: false, project: projects[0].id } });
	}
	return ok({ root, config: resolvedConfig, target: { all: true } });
}

function clampLimit(value: unknown, fallback: number): number {
	if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
	const limit = Math.trunc(value);
	return limit < 0 ? fallback : limit;
}

function baseOf(params: KanbanToolParams): Record<string, unknown> | undefined {
	const base = params.base;
	return base && typeof base === "object" && !Array.isArray(base)
		? (base as Record<string, unknown>)
		: undefined;
}

/** `{ base }` spread when the caller supplied one (the store's 3-way check). */
function baseOption(params: KanbanToolParams): { base?: Record<string, unknown> } {
	const base = baseOf(params);
	return base === undefined ? {} : { base };
}

/** `expectedRev` / `base` as the store's optimistic-concurrency options. */
function concurrencyOptions(params: KanbanToolParams): MutationOptions {
	return {
		...(params.expectedRev !== undefined ? { expectedRev: params.expectedRev } : {}),
		...baseOption(params),
	};
}

// ---------------------------------------------------------------------------
// Item views and text
// ---------------------------------------------------------------------------

/** A compact item: enough to act on it, without a 200 kB description. */
export function summarizeItem(item: KanbanItem | KanbanItemView): Record<string, unknown> {
	const id = "id" in item && typeof item.id === "string" ? item.id : itemKey(item.project, item.number);
	const out: Record<string, unknown> = {
		id,
		number: item.number,
		project: item.project,
		title: item.title,
		order: item.order,
		assignees: [...item.assignees],
		labels: [...item.labels],
		links: item.links.map((link) => ({ type: link.type, item: link.item })),
		comments: item.comments,
		createdBy: item.createdBy.id,
		updatedBy: item.updatedBy.id,
		updatedAt: item.updatedAt,
		rev: item.rev,
	};
	if (item.parent !== undefined) out.parent = item.parent;
	if (item.weight !== undefined) out.weight = item.weight;
	if (item.startDate !== undefined) out.startDate = item.startDate;
	if (item.dueDate !== undefined) out.dueDate = item.dueDate;
	if (item.archived === true) out.archived = true;
	if ("children" in item) out.children = [...item.children];
	return out;
}

/** Drop one label: a scoped label drops every label of its scope, a plain label matches itself. */
function withoutLabel(labels: readonly string[], label: string): string[] {
	const scope = labelScope(label);
	if (scope !== undefined) return withoutScopedLabel(labels, scope);
	const needle = label.trim().toLowerCase();
	return labels.filter((entry) => entry.trim().toLowerCase() !== needle);
}

/**
 * One label edit: `remove` first, then `add` (a scoped label replaces the item's
 * label of the same scope, a plain label is added once). The whole resulting list
 * is what a `labels` patch carries.
 */
export function editLabels(
	labels: readonly string[],
	add: readonly string[],
	remove: readonly string[],
): string[] {
	let out = [...labels];
	for (const label of remove) out = withoutLabel(out, label);
	for (const label of add) out = withScopedLabel(out, label);
	return out;
}

function itemLine(item: KanbanItemView): string {
	const parts: string[] = [item.id, clipText(item.title, 96)];
	if (item.assignees.length > 0) parts.push(`@${item.assignees.join(" @")}`);
	if (item.labels.length > 0) parts.push(item.labels.map((label) => `#${label}`).join(" "));
	if (item.archived === true) parts.push("(closed)");
	return parts.join("  ");
}

function clipText(text: string, max: number): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/** The items of a board view, one entry per `project#number` (a card is in Open AND in its label list). */
function boardItemCount(view: BoardView): number {
	const seen = new Set<string>();
	for (const column of view.columns) for (const item of column.items) seen.add(item.id);
	return seen.size;
}

/**
 * The board as a compact table: one header line per list with its count and one
 * line per item. Lists are the board lists in render order — `Open`, the label
 * lists and `Closed` — named by their short name; a card shows up in Open and in
 * every label list it carries a label for (the GitLab behaviour), so the total is
 * counted once per `project#number`. Shared by the tool's `board` action and
 * `/pi-panel:kanban board`.
 */
export function renderBoardText(view: BoardView, opts: { limit?: number; title?: string } = {}): string {
	const limit = clampLimit(opts.limit, 20);
	const total = boardItemCount(view);
	const label = opts.title ?? (view.all ? "all projects" : (view.project ?? "board"));
	const counts = view.columns.map((column) => `${column.id} ${column.items.length}`);
	const lines: string[] = [
		`kanban ${label}: ${total} item${total === 1 ? "" : "s"}${counts.length > 0 ? ` (${counts.join(", ")})` : ""}`,
	];
	if (view.columns.length === 0) {
		// an empty view is not a registry problem: a board with `lists: []` and both
		// List Options off renders nothing, and the global overview drops the groups
		// that hold no item (an unregistered project still gets the default board)
		if (view.all) {
			lines.push("  (no list to show — add an item, or enable Show Open list / Show Closed list / add a label list)");
		} else if (view.project !== undefined) {
			lines.push("  (no visible lists — enable Show Open list / Show Closed list or add a label list)");
		} else lines.push("  (no board — pass a project or use scope: all)");
	}
	for (const column of view.columns) {
		lines.push(`${column.name} (${column.items.length}):`);
		const shown = limit > 0 ? column.items.slice(0, limit) : column.items;
		for (const item of shown) lines.push(`  ${itemLine(item)}`);
		if (shown.length < column.items.length) lines.push(`  … ${column.items.length - shown.length} more`);
		if (column.closed !== undefined && column.closed > 0) {
			lines.push(`  … ${column.closed} closed (pass includeArchived: true, or show the Closed list)`);
		}
	}
	if (view.broken.length > 0) {
		lines.push(`broken: ${view.broken.length} item file${view.broken.length === 1 ? "" : "s"} could not be read`);
	}
	return lines.join("\n");
}

function formatTime(ts: number): string {
	if (!Number.isFinite(ts) || ts <= 0) return "-";
	return new Date(ts).toISOString().replace("T", " ").slice(0, 16);
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

/** One board list as the tool reports it: its kind, name, label and items. */
function columnDetails(column: BoardView["columns"][number], limit: number): Record<string, unknown> {
	return {
		id: column.id,
		kind: column.kind,
		name: column.name,
		...(column.label !== undefined ? { label: column.label } : {}),
		canonical: column.canonical,
		done: column.done,
		count: column.items.length,
		...(column.closed !== undefined ? { closed: column.closed } : {}),
		items: (limit > 0 ? column.items.slice(0, limit) : column.items).map(summarizeItem),
	};
}

function boardAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const filter: BoardFilter = {};
	if (params.includeArchived === true) filter.includeArchived = true;
	if (params.label !== undefined) {
		const label = nonEmptyString(params.label);
		if (label === undefined) return toolFail("invalid_request", "label must be a non-empty string");
		filter.label = label;
	}
	const limit = clampLimit(params.limit, 20);
	const resolved = resolveView(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, target } = resolved;
	if (target.all) {
		const view = boardView({ dir: root, all: true, filter });
		return toolOk(renderBoardText(view, { limit, title: "all projects" }), {
			scope: "all",
			directory: root,
			columns: view.columns.map((column) => columnDetails(column, limit)),
			listOptions: view.listOptions,
			broken: view.broken,
		});
	}
	const project = target.project as string;
	const view = boardView({ dir: root, project, filter });
	return toolOk(renderBoardText(view, { limit, title: project }), {
		scope: "project",
		project,
		directory: root,
		columns: view.columns.map((column) => columnDetails(column, limit)),
		listOptions: view.listOptions,
		broken: view.broken,
	});
}

function listAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const filter: BoardFilter = {};
	if (params.includeArchived === true) filter.includeArchived = true;
	if (params.label !== undefined) {
		const label = nonEmptyString(params.label);
		if (label === undefined) return toolFail("invalid_request", "label must be a non-empty string");
		filter.label = label;
	}
	const limit = clampLimit(params.limit, 50);
	const resolved = resolveView(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, target } = resolved;
	const scope: "project" | "all" = target.all ? "all" : "project";
	const project = target.project;
	const view = target.all
		? boardView({ dir: root, all: true, filter })
		: boardView({ dir: root, project: project as string, filter });
	// a card sits in Open AND in its label lists: the flat list counts it once
	const seen = new Set<string>();
	const all: KanbanItemView[] = [];
	for (const column of view.columns) {
		for (const item of column.items) {
			if (seen.has(item.id)) continue;
			seen.add(item.id);
			all.push(item);
		}
	}
	const shown = limit > 0 ? all.slice(0, limit) : all;
	const lines = [`kanban list ${scope === "all" ? "all projects" : project}: ${all.length} item${all.length === 1 ? "" : "s"}`];
	for (const item of shown) lines.push(`  ${itemLine(item)}`);
	if (shown.length < all.length) lines.push(`  … ${all.length - shown.length} more (raise limit, 0 = all)`);
	return toolOk(lines.join("\n"), {
		scope,
		...(project !== undefined ? { project } : {}),
		directory: root,
		total: all.length,
		items: shown.map(summarizeItem),
	});
}

function showAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number } = resolved.target;
	const view = itemView(project, number, { dir: root, comments: 20, events: 10 });
	if (!view) return toolFail("not_found", `item ${itemKey(project, number)} not found`);
	const item = view.item;
	const lines: string[] = [item.id];
	lines.push(`title: ${item.title}`);
	lines.push(`order: ${item.order}  rev: ${item.rev}`);
	if (item.assignees.length > 0) lines.push(`assignees: ${item.assignees.join(", ")}`);
	if (item.labels.length > 0) lines.push(`labels: ${item.labels.join(", ")}`);
	if (item.weight !== undefined) lines.push(`weight: ${item.weight}`);
	if (item.startDate !== undefined) lines.push(`start: ${item.startDate}`);
	if (item.dueDate !== undefined) lines.push(`due: ${item.dueDate}`);
	if (item.parent !== undefined) lines.push(`parent: ${itemKey(project, item.parent)}`);
	if (view.children.length > 0) {
		lines.push(`children: ${view.children.map((child) => itemKey(project, child)).join(", ")}`);
	}
	for (const link of item.links) {
		const target = `${link.key}${link.title !== undefined ? ` ${clipText(link.title, 60)}` : ""}`;
		lines.push(`link ${link.type}: ${target}`);
	}
	lines.push(
		`created: ${formatTime(item.createdAt)} by ${item.createdBy.id}  updated: ${formatTime(item.updatedAt)} by ${item.updatedBy.id}`,
	);
	if (item.archived === true) lines.push("closed: true");
	if (item.description.length > 0) {
		lines.push("description:", ...item.description.split(/\r?\n/).map((line) => `  ${line}`));
	}
	if (view.comments.length > 0) {
		lines.push(`comments (${view.comments.length}${item.comments > view.comments.length ? ` of ${item.comments}` : ""}, newest last):`);
		for (const comment of view.comments) {
			lines.push(`  [${formatTime(comment.ts)} ${comment.actor.id}] ${clipText(comment.body, 400)}`);
		}
	}
	if (view.events.length > 0) {
		lines.push(`events (newest ${view.events.length}):`);
		for (const event of view.events) {
			const fields = Object.keys(event.patch).join(",");
			lines.push(`  ${formatTime(event.ts)} ${event.actor.id} ${event.op}${fields ? ` (${fields})` : ""} rev ${event.rev}`);
		}
	}
	return toolOk(lines.join("\n"), {
		item: {
			...summarizeItem(item),
			description: item.description,
			participants: item.participants,
			closedAt: item.closedAt,
			createdAt: item.createdAt,
		},
		children: view.children,
		comments: view.comments,
		events: view.events,
	});
}

function newAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const title = nonEmptyString(params.title);
	if (title === undefined) return toolFail("invalid_request", "new needs `title`");
	const config = sessionKanbanConfig(ctx);
	const root0 = resolveKanbanDir(config.directory);
	const explicit = nonEmptyString(params.project);
	if (explicit === undefined) {
		// A kanban project is a logical project a human registered: an item never
		// inherits one from the session's cwd.
		const available = listProjects(root0).map((project) => project.id);
		return toolFail("invalid_request", "project is required", {
			hint:
				available.length > 0
					? `pass project (${available.join(", ")})`
					: "create one first: project_new { name }",
			projects: available,
		});
	}
	const resolved = resolveProjectFor(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project } = resolved;
	const links = linksOf(params);
	if (links === null) {
		return toolFail(
			"invalid_request",
			"links must be [{ type?, item }] with a positive item number on the same board",
		);
	}
	let parent: number | null | undefined;
	if (params.parent !== undefined) {
		parent = parseParent(params.parent, project);
		if (parent === undefined) {
			return toolFail("invalid_request", `invalid parent "${String(params.parent)}"`);
		}
	}
	const created = createItem(
		root,
		project,
		{
			title,
			...(params.description !== undefined ? { description: params.description } : {}),
			...(params.order !== undefined ? { order: params.order } : {}),
			...(params.assignees !== undefined ? { assignees: params.assignees } : {}),
			...(params.labels !== undefined ? { labels: params.labels } : {}),
			...(params.weight !== undefined ? { weight: params.weight } : {}),
			...(params.startDate !== undefined ? { startDate: params.startDate } : {}),
			...(params.dueDate !== undefined ? { dueDate: params.dueDate } : {}),
			...(links.length > 0 ? { links } : {}),
			...(parent !== undefined ? { parent } : {}),
		},
		{ actor: sessionActor(ctx) },
	);
	if (!created.ok) return toolFailFromStore(created);
	const item = created.item;
	const note = created.note;
	const head = `created ${itemKey(item.project, item.number)}: ${clipText(item.title, 96)}`;
	return toolOk(note !== undefined ? `${head}\nnote: ${note}` : head, {
		item: summarizeItem(item),
		...(note !== undefined ? { note } : {}),
	});
}

/** `links` reduced to the store's ItemLink shape (type defaults to "relates"); null = malformed. */
function linksOf(params: KanbanToolParams): ItemLink[] | null {
	if (params.links === undefined) return [];
	const out: ItemLink[] = [];
	for (const entry of params.links) {
		const number = positiveInt(entry?.item);
		if (number === undefined) return null;
		out.push({ type: nonEmptyString(entry?.type)?.toLowerCase() ?? "relates", item: number });
	}
	return out;
}

/**
 * `parent` param: a bare number or an item id; "" / "none" clears it, and a
 * missing/non-string value is invalid (`undefined`).
 */
function parseParent(value: unknown, project: string | undefined): number | null | undefined {
	if (typeof value !== "string") return undefined;
	const text = value.trim().toLowerCase();
	if (text === "" || text === "none") return null;
	const parsed = parseItemRef(value, project);
	if (!parsed) return undefined;
	return parsed.number;
}

function updateAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const patch: ItemPatch = {};
	if (params.title !== undefined) patch.title = params.title;
	if (params.description !== undefined) patch.description = params.description;
	if (params.order !== undefined) patch.order = params.order;
	if (params.assignees !== undefined) patch.assignees = params.assignees;
	if (params.labels !== undefined) patch.labels = params.labels;
	if (params.weight !== undefined) patch.weight = params.weight;
	if (params.startDate !== undefined) patch.startDate = params.startDate;
	if (params.dueDate !== undefined) patch.dueDate = params.dueDate;
	if (params.archived !== undefined) patch.archived = params.archived;
	if (Object.keys(patch).length === 0) {
		return toolFail(
			"invalid_request",
			"update needs at least one of title, description, order, assignees, labels, weight, startDate, dueDate, archived",
		);
	}
	const updated = updateItem(root, project, number, patch, {
		actor,
		...concurrencyOptions(params),
	});
	if (!updated.ok) return toolFailFromStore(updated);
	const item = updated.item;
	const note = updated.note;
	const head = `updated ${itemKey(item.project, item.number)} (rev ${item.rev}): ${Object.keys(patch).join(", ")}`;
	return toolOk(note !== undefined ? `${head}\nnote: ${note}` : head, {
		item: summarizeItem(item),
		...(note !== undefined ? { note } : {}),
	});
}

/** A label array param (`add`/`remove`); null when it is not an array of non-empty strings. */
function labelValuesOf(value: unknown): string[] | null {
	if (value === undefined) return [];
	if (!Array.isArray(value)) return null;
	const out: string[] = [];
	for (const entry of value) {
		const label = nonEmptyString(entry);
		if (label === undefined) return null;
		out.push(label);
	}
	return out;
}

/**
 * `label { add?, remove? }`: add and/or take off labels. The whole label list is
 * computed here (a scoped label replaces the one of its scope) and written as one
 * `labels` patch — the labels are the only grouping a board list has, so this is
 * the whole of "putting a card on a label list". Close/reopen is a separate
 * axis (`close`/`reopen`/`archive`); a label never closes an item.
 */
function labelAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const add = labelValuesOf(params.add);
	const remove = labelValuesOf(params.remove);
	if (add === null || remove === null) {
		return toolFail("invalid_request", "add/remove must be arrays of non-empty labels");
	}
	if (add.length === 0 && remove.length === 0) {
		return toolFail("invalid_request", "label needs `add` and/or `remove` (arrays of labels)");
	}
	const current = getItem(root, project, number);
	if (!current) return toolFail("not_found", `item ${itemKey(project, number)} not found`);
	const labels = editLabels(current.labels, add, remove);
	const updated = updateItem(root, project, number, { labels }, { actor, ...concurrencyOptions(params) });
	if (!updated.ok) return toolFailFromStore(updated);
	const item = updated.item;
	const note = updated.note;
	const head = `${itemKey(item.project, item.number)} labels: ${item.labels.join(", ") || "(none)"} (rev ${item.rev})`;
	return toolOk(note !== undefined ? `${head}\nnote: ${note}` : head, {
		item: summarizeItem(item),
		...(note !== undefined ? { note } : {}),
	});
}

function claimAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const claimed = claimItem(root, project, number, { actor, ...concurrencyOptions(params) });
	if (!claimed.ok) return toolFailFromStore(claimed);
	const item = claimed.item;
	return toolOk(
		`${itemKey(item.project, item.number)} assignees: ${item.assignees.join(", ") || "nobody"} (rev ${item.rev})`,
		{ item: summarizeItem(item) },
	);
}

function releaseAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const released = releaseItem(root, project, number, { actor, ...concurrencyOptions(params) });
	if (!released.ok) return toolFailFromStore(released);
	const item = released.item;
	return toolOk(
		`${itemKey(item.project, item.number)} assignees: ${item.assignees.join(", ") || "nobody"} (rev ${item.rev})`,
		{ item: summarizeItem(item) },
	);
}

function commentAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const body = typeof params.message === "string" ? params.message : "";
	if (body.trim().length === 0) return toolFail("invalid_request", "comment needs `message`");
	const added = addComment(root, project, number, body, { actor, ...concurrencyOptions(params) });
	if (!added.ok) return toolFailFromStore(added);
	const item = added.item;
	return toolOk(
		`commented on ${itemKey(item.project, item.number)} (${item.comments} comment${item.comments === 1 ? "" : "s"}, rev ${item.rev})`,
		{ item: summarizeItem(item), comment: added.comment },
	);
}

/** Validate every `links` entry before any of them is written. */
function validateLinks(
	params: KanbanToolParams,
	root: string,
	project: string,
	number: number,
): StoreResult<{ links: ItemLink[] }> {
	if (params.links === undefined || params.links.length === 0) {
		return fail("invalid", "this action needs `links` ([{ type?, item }])");
	}
	const links: ItemLink[] = [];
	for (const entry of params.links) {
		const target = positiveInt(entry?.item);
		if (target === undefined) return fail("invalid", "links[].item must be a positive item number");
		if (target === number) return fail("invalid", "an item can not link to itself");
		const type = nonEmptyString(entry?.type)?.toLowerCase() ?? "relates";
		if (!/^[a-z][a-z0-9_-]{0,23}$/.test(type)) {
			return fail("invalid", `links[].type "${type}" must be a short lowercase word`);
		}
		if (getItem(root, project, target) === null) {
			return fail("not-found", `linked item ${itemKey(project, target)} not found`);
		}
		links.push({ type, item: target });
	}
	return ok({ links });
}

function linkAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const checked = validateLinks(params, root, project, number);
	if (!checked.ok) return toolFailFromStore(checked);
	let applied = 0;
	let last: KanbanItem | null = null;
	for (const link of checked.links) {
		// the guard applies to the item as read, so it is checked once, before the first link
		const locked = applied === 0 ? { actor, ...concurrencyOptions(params) } : { actor };
		const linked = linkItems(root, project, number, link, locked);
		if (!linked.ok) return toolFailFromStore(linked);
		applied += 1;
		last = linked.item;
	}
	const item = last as KanbanItem;
	return toolOk(
		`linked ${itemKey(project, number)} → ${checked.links.map((link) => `${link.type} ${itemKey(project, link.item)}`).join(", ")} (rev ${item.rev})`,
		{ item: summarizeItem(item), applied },
	);
}

function unlinkAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	if (params.links === undefined || params.links.length === 0) {
		return toolFail("invalid_request", "unlink needs `links` ([{ type?, item }])");
	}
	let last: KanbanItem | null = null;
	let applied = 0;
	for (const entry of params.links) {
		const target = positiveInt(entry?.item);
		if (target === undefined) return toolFail("invalid_request", "links[].item must be a positive item number");
		const type = nonEmptyString(entry?.type)?.toLowerCase();
		const unlinked = unlinkItems(root, project, number, {
			item: target,
			...(type !== undefined ? { type } : {}),
		}, applied === 0 ? { actor, ...concurrencyOptions(params) } : { actor });
		if (!unlinked.ok) return toolFailFromStore(unlinked);
		applied += 1;
		last = unlinked.item;
	}
	const item = last as KanbanItem;
	return toolOk(
		`unlinked ${itemKey(project, number)} from ${params.links.map((entry) => `${entry?.type ?? "any"} #${entry?.item}`).join(", ")} (rev ${item.rev})`,
		{ item: summarizeItem(item), applied },
	);
}

function parentAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const parent = parseParent(params.parent, project);
	if (parent === undefined) {
		return toolFail("invalid_request", 'parent needs `parent` (an item number or "<project>#<number>", or "none" to clear)');
	}
	const updated = setParent(root, project, number, parent, { actor, ...concurrencyOptions(params) });
	if (!updated.ok) return toolFailFromStore(updated);
	const item = updated.item;
	return toolOk(
		item.parent === undefined
			? `${itemKey(project, number)} is now a top-level item (rev ${item.rev})`
			: `${itemKey(project, number)} parent: ${itemKey(project, item.parent)} (rev ${item.rev})`,
		{ item: summarizeItem(item) },
	);
}

function archiveAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const archived = params.archived ?? true;
	const updated = archiveItem(root, project, number, {
		archived,
		actor,
		...concurrencyOptions(params),
	});
	if (!updated.ok) return toolFailFromStore(updated);
	const item = updated.item;
	return toolOk(
		archived
			? `archived ${itemKey(item.project, item.number)} (rev ${item.rev})`
			: `restored ${itemKey(item.project, item.number)} (rev ${item.rev})`,
		{ item: summarizeItem(item) },
	);
}

/** Close (= archive) an item: it leaves the default board, nothing is lost. */
function closeAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const updated = archiveItem(root, project, number, {
		archived: true,
		actor,
		...concurrencyOptions(params),
	});
	if (!updated.ok) return toolFailFromStore(updated);
	const item = updated.item;
	return toolOk(`closed ${itemKey(item.project, item.number)} (rev ${item.rev})`, {
		item: summarizeItem(item),
	});
}

/** Reopen (= restore) a closed item so it shows up on the board again. */
function reopenAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const updated = archiveItem(root, project, number, {
		archived: false,
		actor,
		...concurrencyOptions(params),
	});
	if (!updated.ok) return toolFailFromStore(updated);
	const item = updated.item;
	return toolOk(`reopened ${itemKey(item.project, item.number)} (rev ${item.rev})`, {
		item: summarizeItem(item),
	});
}

/**
 * Delete an item for good. An item that is not closed is refused unless
 * `force` is true; references from other items are cleaned and the number is
 * never reused.
 */
function deleteAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveTarget(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, project, number, actor } = resolved.target;
	const removed = deleteItem(root, project, number, {
		actor,
		...(params.force === true ? { force: true } : {}),
		...concurrencyOptions(params),
	});
	if (!removed.ok) return toolFailFromStore(removed);
	const key = itemKey(project, number);
	const lines = [`deleted ${key}`];
	if (removed.comments > 0) lines.push(`comments removed: ${removed.comments}`);
	for (const entry of removed.cleaned) {
		if (entry.parent !== undefined) lines.push(`cleared parent of ${itemKey(project, entry.number)}`);
		for (const link of entry.links ?? []) {
			lines.push(`removed link ${link.type} → ${key} on ${itemKey(project, entry.number)}`);
		}
	}
	return toolOk(lines.join("\n"), {
		item: summarizeItem(removed.item),
		cleaned: removed.cleaned,
		comments: removed.comments,
	});
}

/** The label lists of a project's board (the implicit Open/Closed are not in `board.lists`). */
function projectLists(project: KanbanProject): BoardList[] {
	return visibleLists(normalizeBoardConfig(project.board, defaultBoardConfig()), {
		showOpenList: false,
		showClosedList: false,
	});
}

/** One project as the tool reports it (text line + structured details). */
function projectSummary(root: string, project: KanbanProject): Record<string, unknown> {
	const columns = resolveColumns(project).map((column) => column.id);
	const { items, broken } = readBoardItems(root, project.id);
	const board = normalizeBoardConfig(project.board, defaultBoardConfig());
	return {
		id: project.id,
		name: project.name,
		...(project.description ? { description: project.description } : {}),
		columns,
		lists: projectLists(project).map((list) => ({
			id: list.id,
			kind: list.kind,
			...(list.label !== undefined ? { label: list.label } : {}),
			name: list.name,
		})),
		listOptions: { showOpenList: board.showOpenList, showClosedList: board.showClosedList },
		paths: [...project.paths],
		repos: project.repos.map((repo) => ({ ...repo })),
		labels: [...project.labels],
		items: items.length,
		broken: broken.length,
		createdAt: project.createdAt,
		updatedAt: project.updatedAt,
	};
}

function projectsAction(_params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const projects = listProjects(root);
	const lines: string[] = [`kanban projects (${projects.length}) in ${root}`];
	if (projects.length === 0) lines.push("  (none yet — create one: project_new { name })");
	for (const project of projects) {
		const columns = resolveColumns(project).map((column) => column.id);
		const { items, broken } = readBoardItems(root, project.id);
		lines.push(
			`${project.id}: ${project.name} — ${items.length} item${items.length === 1 ? "" : "s"}${broken.length > 0 ? `, ${broken.length} broken` : ""}`,
		);
		if (project.description) lines.push(`    about: ${project.description}`);
		const board = normalizeBoardConfig(project.board, defaultBoardConfig());
		lines.push(`    lists: ${visibleLists(board, { showOpenList: true, showClosedList: true }).map((list) => list.id).join(", ")}`);
		lines.push(`    columns: ${columns.join(", ")}`);
		if (project.paths.length > 0) lines.push(`    paths: ${project.paths.join(", ")}`);
		for (const repo of project.repos) {
			lines.push(
				`    repo: ${repo.remote ?? "-"}${repo.path ? ` (${repo.path})` : ""}${repo.branch ? ` [${repo.branch}]` : ""}`,
			);
		}
	}
	return toolOk(lines.join("\n"), {
		directory: root,
		projects: projects.map((project) => projectSummary(root, project)),
	});
}

/** Project CRUD results: `conflict` here is a duplicate id or a non-empty board. */
function toolFailFromProjectStore(failure: Fail): KanbanToolResult {
	const error = failure.error;
	switch (error.code) {
		case "not-found":
			return toolFail("not_found", error.message);
		case "conflict":
			return toolFail("conflict", error.message);
		case "invalid":
		case "cycle":
			return toolFail("invalid_request", error.message);
		default:
			return toolFail("unavailable", error.message);
	}
}

function projectNewAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const name = nonEmptyString(params.name);
	if (name === undefined) {
		return toolFail("invalid_request", "project_new needs `name`", {
			hint: "project_new { name, id?, description?, repos?, paths? }",
		});
	}
	const created = createProject(
		{
			name,
			...(nonEmptyString(params.id) !== undefined ? { id: params.id } : {}),
			...(typeof params.description === "string" ? { description: params.description } : {}),
			...(params.repos !== undefined ? { repos: params.repos } : {}),
			...(params.paths !== undefined ? { paths: params.paths } : {}),
			...(params.labels !== undefined ? { labels: params.labels } : {}),
		},
		root,
	);
	if (!created.ok) return toolFailFromProjectStore(created);
	const project = created.project;
	return toolOk(`created kanban project ${project.id}: ${project.name}`, {
		project: projectSummary(root, project),
	});
}

function projectUpdateAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	// the List Options and the label lists live on a board config; a partial board
	// patch keeps the rest (the lists or the other toggle) as it is
	const boardPatch: GlobalBoardPatch = {};
	if (params.lists !== undefined) {
		if (!Array.isArray(params.lists) || params.lists.some((entry) => nonEmptyString(entry) === undefined)) {
			return toolFail(
				"invalid_request",
				"lists must be an array of labels in board order (e.g. [\"state::doing\", \"state::todo\"]); an empty array drops every label list and leaves Open/Closed",
			);
		}
		// `lists: []` is legal: a board may have zero label lists (only Open/Closed)
		boardPatch.lists = params.lists;
	}
	if (params.showOpenList !== undefined) {
		if (typeof params.showOpenList !== "boolean") {
			return toolFail("invalid_request", "showOpenList must be a boolean");
		}
		boardPatch.showOpenList = params.showOpenList;
	}
	if (params.showClosedList !== undefined) {
		if (typeof params.showClosedList !== "boolean") {
			return toolFail("invalid_request", "showClosedList must be a boolean");
		}
		boardPatch.showClosedList = params.showClosedList;
	}
	const patch: Record<string, unknown> = {};
	if (params.name !== undefined) patch.name = params.name;
	if (params.description !== undefined) patch.description = params.description;
	if (params.repos !== undefined) patch.repos = params.repos;
	if (params.paths !== undefined) patch.paths = params.paths;
	if (params.labels !== undefined) patch.labels = params.labels;
	// `scope: "all"` patches the GLOBAL overview board (`projects.json.globalBoard`
	// — the config `boardView({ all: true })` renders) instead of a project: the
	// same lists / List Options fields, no `project` and nothing project-identifying
	if (params.scope === "all") {
		if (nonEmptyString(params.project) !== undefined) {
			return toolFail(
				"invalid_request",
				"project_update with scope \"all\" patches the global overview — drop `project` (or drop `scope` to patch a project board)",
			);
		}
		if (Object.keys(patch).length > 0) {
			return toolFail(
				"invalid_request",
				"project_update with scope \"all\" patches only the global overview's lists, showOpenList and showClosedList — name, description, repos, paths and labels belong to one project",
			);
		}
		if (Object.keys(boardPatch).length === 0) {
			return toolFail(
				"invalid_request",
				"project_update with scope \"all\" needs at least one of lists, showOpenList, showClosedList",
			);
		}
		const patched = updateGlobalBoard(root, boardPatch);
		if (!patched.ok) return toolFailFromProjectStore(patched);
		const board = patched.globalBoard;
		const lists = visibleLists(board, { showOpenList: true, showClosedList: true }).map((list) => list.id);
		// the answer carries `globalBoard`, not `project`: the overview is not a project
		return toolOk(
			`updated the global overview (all projects) — List Options: showOpenList=${board.showOpenList} showClosedList=${board.showClosedList}; lists: ${lists.join(", ")}`,
			{ scope: "all", globalBoard: globalBoardSummary(board) },
		);
	}
	const target = nonEmptyString(params.project);
	if (target === undefined) {
		return toolFail(
			"invalid_request",
			"project_update needs `project` (or scope \"all\" to patch the global overview's lists and List Options)",
		);
	}
	if (Object.keys(boardPatch).length > 0) patch.board = boardPatch;
	if (Object.keys(patch).length === 0) {
		return toolFail(
			"invalid_request",
			"project_update needs at least one of name, description, repos, paths, labels, lists, showOpenList, showClosedList",
		);
	}
	const updated = updateProject(target, patch, root);
	if (!updated.ok) return toolFailFromProjectStore(updated);
	const project = updated.project;
	return toolOk(`updated kanban project ${project.id}: ${project.name}`, {
		project: projectSummary(root, project),
	});
}

/** The global overview's board config as `lists` / `project_update` report it. */
function globalBoardSummary(board: BoardConfig): Record<string, unknown> {
	return {
		lists: visibleLists(board, { showOpenList: true, showClosedList: true }).map((list) => ({
			id: list.id,
			kind: list.kind,
			...(list.label !== undefined ? { label: list.label } : {}),
			name: list.name,
		})),
		listOptions: { showOpenList: board.showOpenList, showClosedList: board.showClosedList },
	};
}

function projectDeleteAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const target = nonEmptyString(params.project);
	if (target === undefined) return toolFail("invalid_request", "project_delete needs `project`");
	const deleted = deleteProject(target, { force: params.force === true }, root);
	if (!deleted.ok) return toolFailFromProjectStore(deleted);
	const { project, items, trashed } = deleted;
	return toolOk(
		`deleted kanban project ${project.id} (${items} item${items === 1 ? "" : "s"}${trashed !== null ? `, board moved to ${trashed}` : ""})`,
		{ project: { id: project.id, name: project.name }, items, trashed },
	);
}

function eventsAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const limit = clampLimit(params.limit, 20);
	const resolved = resolveView(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, target } = resolved;
	const all = target.all;
	const project = target.project;
	const entries: Array<ReturnType<typeof listEvents>[number] & { project: string }> = [];
	if (all) {
		for (const candidate of listProjects(root)) {
			for (const event of listEvents(root, candidate.id)) entries.push({ ...event, project: candidate.id });
		}
		entries.sort((a, b) => a.ts - b.ts);
	} else {
		for (const event of listEvents(root, project as string)) entries.push({ ...event, project: project as string });
	}
	const shown = limit > 0 && entries.length > limit ? entries.slice(entries.length - limit) : entries;
	const lines = [`kanban events ${all ? "all projects" : project}: ${entries.length} total, newest ${shown.length}`];
	for (const event of shown) {
		const fields = Object.keys(event.patch);
		lines.push(
			`  ${formatTime(event.ts)} ${event.project}#${event.item} ${event.actor.id} ${event.op}${fields.length > 0 ? ` (${fields.join(",")})` : ""} rev ${event.rev}`,
		);
	}
	return toolOk(lines.join("\n"), {
		scope: all ? "all" : "project",
		...(project !== undefined ? { project } : {}),
		total: entries.length,
		events: shown,
	});
}

function syncAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveView(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, target } = resolved;
	const all = target.all;
	const repaired: Record<string, number[]> = {};
	if (all) {
		for (const candidate of listProjects(root)) {
			const result = rebuildDerived(root, candidate.id);
			if (!result.ok) return toolFailFromStore(result);
			if (result.repaired.length > 0) repaired[candidate.id] = result.repaired;
		}
	} else {
		const project = target.project as string;
		const result = rebuildDerived(root, project);
		if (!result.ok) return toolFailFromStore(result);
		if (result.repaired.length > 0) repaired[project] = result.repaired;
	}
	const repairedCount = Object.values(repaired).reduce((sum, list) => sum + list.length, 0);
	const lines = [
		`kanban sync: local only in v1 (no remote sync) — ${all ? "all projects" : target.project}`,
		`derived fields rebuilt: ${repairedCount} item${repairedCount === 1 ? "" : "s"} changed`,
	];
	return toolOk(lines.join("\n"), {
		scope: all ? "all" : "project",
		...(target.project !== undefined ? { project: target.project } : {}),
		repaired,
		remote: false,
	});
}

/** One board list as `lists` reports it: its count, and whether the board renders it. */
interface ListEntry {
	id: string;
	kind: BoardListKind;
	name: string;
	label?: string;
	/** items the board shows in this list (a card sits in Open AND in its label lists) */
	count: number;
	/** closed (archived) items belonging to this label list, hidden while the Closed list is off */
	closed?: number;
	/** false when a List Option hides this list */
	visible: boolean;
	hiddenBy?: "showOpenList" | "showClosedList";
}

interface ListsSummary {
	scope: "project" | "all";
	project?: string;
	/** every item once (`project#number` deduplicated), not the sum of the list counts */
	total: number;
	open: number;
	closed: number;
	showOpenList: boolean;
	showClosedList: boolean;
	lists: ListEntry[];
}

/**
 * The counts of one list over one board, the way the board view renders it:
 * Open = every non-archived item, Closed = every archived item, a label list =
 * the non-archived items carrying the label (archived ones are only counted in
 * `closed` while the Closed list is hidden, exactly like `BoardColumnView`).
 */
function listCounts(
	list: BoardList,
	items: readonly KanbanItem[],
	showClosedList: boolean,
): { count: number; closed: number } {
	let count = 0;
	let closed = 0;
	for (const item of items) {
		if (!itemInList(item, list)) continue;
		const archived = item.archived === true;
		// the Closed list holds every archived item; Open only ever holds open ones
		if (list.kind === "closed") count += 1;
		else if (!archived) count += 1;
		else if (list.kind === "label" && !showClosedList) closed += 1;
	}
	return { count, closed };
}

/** Every list of one board (Open + label lists + Closed) with its count and visibility. */
function projectListsSummary(root: string, projectId: string): ListsSummary {
	const config = boardConfigOf(root, projectId);
	const { items } = readBoardItems(root, projectId);
	const visibleIds = new Set(visibleLists(config).map((list) => list.id));
	const lists: ListEntry[] = visibleLists(config, { showOpenList: true, showClosedList: true }).map((list) => {
		const counts = listCounts(list, items, config.showClosedList);
		const entry: ListEntry = {
			id: list.id,
			kind: list.kind,
			name: list.name,
			count: counts.count,
			visible: visibleIds.has(list.id),
		};
		if (list.label !== undefined) entry.label = list.label;
		if (counts.closed > 0) entry.closed = counts.closed;
		if (!entry.visible) entry.hiddenBy = list.kind === "open" ? "showOpenList" : "showClosedList";
		return entry;
	});
	const closed = items.filter((item) => item.archived === true).length;
	return {
		scope: "project",
		project: projectId,
		total: items.length,
		open: items.length - closed,
		closed,
		showOpenList: config.showOpenList,
		showClosedList: config.showClosedList,
		lists,
	};
}

/**
 * The same across every registered project, grouped on the GLOBAL board config
 * (`projects.json.globalBoard`, the config `boardView({ all: true })` renders):
 * the overview has its OWN lists and List Options — never the union of the
 * projects'. A global label list is just a label, so it counts the items of
 * every project that carry it (the project does not have to declare it), and an
 * empty list is kept: an added list is visible before it holds a card.
 */
function allListsSummary(root: string): ListsSummary {
	const projects = listProjects(root);
	const config = readGlobalBoard(root);
	const boards = projects.map((project) => readBoardItems(root, project.id).items);
	let total = 0;
	let open = 0;
	let closed = 0;
	for (const items of boards) {
		const archived = items.filter((item) => item.archived === true).length;
		total += items.length;
		closed += archived;
		open += items.length - archived;
	}
	const visibleIds = new Set(visibleLists(config).map((list) => list.id));
	const lists: ListEntry[] = visibleLists(config, { showOpenList: true, showClosedList: true }).map((list) => {
		let count = 0;
		let hidden = 0;
		for (const items of boards) {
			const counts = listCounts(list, items, config.showClosedList);
			count += counts.count;
			hidden += counts.closed;
		}
		const entry: ListEntry = {
			id: list.id,
			kind: list.kind,
			name: list.name,
			count,
			visible: visibleIds.has(list.id),
		};
		if (list.label !== undefined) entry.label = list.label;
		if (hidden > 0) entry.closed = hidden;
		if (!entry.visible) entry.hiddenBy = list.kind === "open" ? "showOpenList" : "showClosedList";
		return entry;
	});
	return {
		scope: "all",
		total,
		open,
		closed,
		showOpenList: config.showOpenList,
		showClosedList: config.showClosedList,
		lists,
	};
}

function renderListsText(summary: ListsSummary): string {
	const title = summary.scope === "all" ? "all projects" : (summary.project ?? "board");
	const lines: string[] = [
		`kanban lists ${title}: ${summary.total} item${summary.total === 1 ? "" : "s"} (${summary.open} open, ${summary.closed} closed)`,
		`List Options: showOpenList=${summary.showOpenList}  showClosedList=${summary.showClosedList}`,
	];
	const idWidth = Math.max(4, ...summary.lists.map((list) => list.id.length));
	const nameWidth = Math.max(4, ...summary.lists.map((list) => list.name.length));
	if (summary.lists.length === 0) lines.push("  (no lists — is the project registered?)");
	for (const list of summary.lists) {
		const hidden = list.visible ? "" : `  (hidden: ${list.hiddenBy ?? "showClosedList"} is false)`;
		const more = list.closed !== undefined && list.closed > 0 ? `  (+${list.closed} closed)` : "";
		lines.push(
			`  ${list.id.padEnd(idWidth)}  ${list.name.padEnd(nameWidth)}  ${list.count} item${list.count === 1 ? "" : "s"}${more}${hidden}`,
		);
	}
	lines.push("add or remove labels with: { action: \"label\", id, add: [<label>] } / { action: \"label\", id, remove: [<label>] }");
	lines.push(
		summary.scope === "all"
			? "close/reopen with: { action: \"close\", id } / { action: \"reopen\", id }; add, remove or reorder the overview's own (global) label lists with: { action: \"project_update\", scope: \"all\", lists: [\"state::doing\", …] } — the web panel sends that same patch as global_board_update"
			: "close/reopen with: { action: \"close\", id } / { action: \"reopen\", id }; add, remove or reorder label lists with: { action: \"project_update\", project, lists: [\"state::doing\", …] }",
	);
	return lines.join("\n");
}

/** `lists`: every board list (Open + label lists + Closed) with counts and the List Options. */
function listsAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const resolved = resolveView(ctx, params);
	if (!resolved.ok) return toolFailFromStore(resolved);
	const { root, target } = resolved;
	const summary = target.all ? allListsSummary(root) : projectListsSummary(root, target.project as string);
	return toolOk(renderListsText(summary), {
		scope: summary.scope,
		...(summary.project !== undefined ? { project: summary.project } : {}),
		directory: root,
		total: summary.total,
		open: summary.open,
		closed: summary.closed,
		showOpenList: summary.showOpenList,
		showClosedList: summary.showClosedList,
		lists: summary.lists,
	});
}

/**
 * `migrate`: bring the store up to the board-list shape (the seed labels and
 * the `board` config, a legacy `status` field folded into a label). Idempotent;
 * `dryRun` reports only; `project` narrows
 * it to one board, otherwise every registered project is migrated.
 */
function migrateAction(params: KanbanToolParams, ctx: ExtensionContext): KanbanToolResult {
	const config = sessionKanbanConfig(ctx);
	const root = resolveKanbanDir(config.directory);
	const dryRun = params.dryRun === true;
	const project = nonEmptyString(params.project);
	let report: MigrationReport;
	if (project !== undefined) {
		const single = migrateBoard(root, project, { dryRun });
		if (!single.ok) return toolFailFromStore(single);
		const entry = single.report;
		report = {
			version: BOARD_MIGRATION_VERSION,
			root,
			projects: [entry],
			itemsChanged: entry.itemsChanged,
			statusesStripped: entry.statusesStripped,
			skipped: entry.skipped,
			dryRun,
			backup: entry.backup,
		};
	} else {
		const all = migrateAllBoards(root, { dryRun });
		if (!all.ok) return toolFailFromStore(all);
		report = all.report;
	}
	const lines: string[] = [
		`kanban migrate${dryRun ? " (dry run)" : ""}: ${report.projects.length} project${report.projects.length === 1 ? "" : "s"}, ${report.itemsChanged} item${report.itemsChanged === 1 ? "" : "s"} changed${report.skipped > 0 ? `, ${report.skipped} skipped` : ""}`,
	];
	if (report.backup !== null) lines.push(`backup: ${report.backup}`);
	for (const entry of report.projects) {
		const bits: string[] = [];
		if (entry.boardAdded) bits.push("board added");
		if (entry.labelsAdded.length > 0) {
			bits.push(`+${entry.labelsAdded.length} label${entry.labelsAdded.length === 1 ? "" : "s"}`);
		}
		if (entry.statusesStripped > 0) {
			bits.push(`${entry.statusesStripped} legacy status field${entry.statusesStripped === 1 ? "" : "s"} stripped`);
		}
		bits.push(`${entry.itemsChanged} item${entry.itemsChanged === 1 ? "" : "s"} changed`);
		if (entry.skipped > 0) bits.push(`${entry.skipped} skipped`);
		lines.push(`  ${entry.project}: ${bits.join(", ")}`);
	}
	const untouched = report.projects.every(
		(entry) =>
			entry.itemsChanged === 0 &&
			entry.statusesStripped === 0 &&
			!entry.boardAdded &&
			entry.labelsAdded.length === 0,
	);
	if (untouched && report.projects.length > 0) lines.push("  (already migrated — nothing was written)");
	return toolOk(lines.join("\n"), { report, dryRun });
}

const ACTION_HANDLERS: Record<
	KanbanToolAction,
	(params: KanbanToolParams, ctx: ExtensionContext) => KanbanToolResult
> = {
	board: boardAction,
	list: listAction,
	show: showAction,
	new: newAction,
	update: updateAction,
	label: labelAction,
	claim: claimAction,
	release: releaseAction,
	comment: commentAction,
	link: linkAction,
	unlink: unlinkAction,
	parent: parentAction,
	archive: archiveAction,
	close: closeAction,
	reopen: reopenAction,
	delete: deleteAction,
	projects: projectsAction,
	project_new: projectNewAction,
	project_update: projectUpdateAction,
	project_delete: projectDeleteAction,
	events: eventsAction,
	sync: syncAction,
	lists: listsAction,
	migrate: migrateAction,
};

/** Run one tool call; never throws — every failure comes back structured. */
export function executeKanbanTool(
	ctx: ExtensionContext,
	params: KanbanToolParams,
): KanbanToolResult {
	const action = typeof params?.action === "string" ? params.action : "";
	if (!Object.hasOwn(ACTION_HANDLERS, action)) {
		return toolFail("invalid_request", `unknown action "${String(action)}" (actions: ${KANBAN_TOOL_ACTIONS.join(", ")})`);
	}
	if (!sessionKanbanConfig(ctx).enabled) {
		return toolFail("invalid_request", "kanban is disabled (kanban.enabled is false in the pi-panel config)");
	}
	// An explicit expectedRev that is not a non-negative integer must never be
	// dropped: dropping it would silently disable the optimistic guard.
	if (params.expectedRev !== undefined && nonNegativeInt(params.expectedRev) === undefined) {
		return toolFail("invalid_request", "expectedRev must be a non-negative integer");
	}
	try {
		return ACTION_HANDLERS[action as KanbanToolAction](params as KanbanToolParams, ctx);
	} catch (error) {
		return toolFail("unavailable", errorMessage(error));
	}
}

// ---------------------------------------------------------------------------
// Tool definition
// ---------------------------------------------------------------------------

/**
 * Everything `registerTool` needs. The description is static text (no callsigns,
 * counts or per-session state): it is part of every session's cached prompt.
 */
export const KANBAN_TOOL_SPEC: ToolDefinition<typeof kanbanToolParameters, KanbanToolDetails> = {
	name: KANBAN_TOOL_NAME,
	label: "Kanban",
	description: [
		"Work on the shared kanban boards (~/.pi/agent/kanban): one board per registered project, items with an id \"<project>#<number>\".",
		"A project is a logical project a human registered (it may span several repos) — name it explicitly, never rely on a cwd.",
		"Labels vs lists: an item has only labels — there is no status field and no separate state, and a board list is just a label (`state::doing` is an ordinary label, exactly like `priority::high` or `bug`). A board renders lists: the Open list (every non-closed item), one list per `board.lists` entry, and the Closed list (every closed item) when the project's `showClosedList` List Option is on — so one card shows up in Open and in every label list whose label it carries. Close is separate from the labels: `archived` + `closedAt` put an item in the Closed list and never change its labels (no label ever closes an item).",
		"board: the board (or every project with scope all) as lists with counts and titles; without `project` it shows the only project, else every project. Filter board/list with `label` (full label or short name). list: a flat item list (a card counted once). lists: every list of a board with its count, and the List Options (showOpenList / showClosedList); with scope all (or several projects) they are the GLOBAL overview's own lists and List Options — not the union of the projects'. show: one item with its description, comments and events.",
		"new: create an item in `project` (required; title; labels/description/assignees/parent/links optional — a new item has no label unless you pass `labels`). update: patch fields (`labels`, `order`, `archived`, … — the way to change a closed item's labels without reopening it). label: add and/or take off labels — `add` and `remove` are label arrays; a scoped label (`scope::name`) replaces the item's label of the same scope, so `add: [\"state::doing\"]` swaps `state::todo` for `state::doing`. claim: become an assignee; release: give it up.",
		"comment: append a comment (message). link/unlink: relate items ({ type, item }). parent: set or clear the parent. archive: close or reopen (archived).",
		"close: put the item in the Closed list (the `archived` flag — it keeps its labels, nothing is lost); reopen: bring a closed item back to the Open list. delete: remove an item for good — only once it is closed, or with force: true; its child parent and incoming links are cleared, its number is never reused and its history stays in events.",
		"projects: list the registered projects (id, name, repos, paths, lists, columns, item counts). project_new: create one (name; id/description/repos/paths optional). project_update: patch name/description/repos/paths/labels, the board's label lists (`lists`: the label list labels in board order — add, remove or reorder one) and the List Options showOpenList / showClosedList; with scope all (and no `project`) the same lists/showOpenList/showClosedList patch the GLOBAL overview board instead and the answer carries `globalBoard`. project_delete: delete a project (force moves a non-empty board to boards/.trash/).",
		"events: what changed on the board. sync: local-only repair (no remote in v1). migrate: bring an old store up to the board-list shape (adds the seed labels and the board config, folds a legacy `status` field into its label and strips it); idempotent, reports what it changed, `dryRun` writes nothing, `project` narrows it to one board.",
		"Concurrency: pass `expectedRev` (the rev you read) or `base` to get a `conflict` instead of overwriting a peer's change; on conflict re-read with show and retry.",
	].join("\n"),
	promptSnippet:
		"Kanban boards: board/lists/list/show, new/update/label, claim/release, comment, link, parent, close/reopen, delete, archive",
	promptGuidelines: [
		"Use kanban to track work that outlives one session (new → label → claim → comment). Read the item with show before update/label and pass expectedRev when the item may be shared.",
		"A board list is a plain label: put a card on a label list with `label { add }`, take it off with `label { remove }` (or set the whole set with `update { labels }`); a scoped label (state::doing) replaces the item's label of the same scope, and no label ever closes an item. `lists` shows the board's lists and List Options; `close` / `reopen` close and reopen without touching the labels. Add, remove or reorder label lists with `project_update { lists }` — on a project board, or with scope all on the global overview (whose label lists bucket every project's items by label).",
	],
	parameters: kanbanToolParameters,
	outputSchema: Type.Object({ ok: Type.Boolean() }, { additionalProperties: true }),
	annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
	async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
		return executeKanbanTool(ctx as ExtensionContext, params as KanbanToolParams);
	},
};

/** Register the `kanban` tool on an extension API. */
export function registerKanbanTool(pi: ExtensionAPI): void {
	pi.registerTool(KANBAN_TOOL_SPEC);
}
