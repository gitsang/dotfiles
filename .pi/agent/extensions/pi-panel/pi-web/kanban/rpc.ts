/**
 * pi-panel.kanban — RPC handlers for the web facet.
 *
 * Pure request → response functions over the kanban store (`pi-panel/kanban/*`),
 * so the server facet is a thin registration layer and `node --test` can drive
 * every method directly. Nothing here throws: a handler returns
 * `{ ok: true, … }` or `{ ok: false, code, error }` (a `conflict` also carries
 * `current` + `fields` from the store, so a client can reload).
 *
 * Actor: web mutations are recorded as the human at the keyboard
 * (`human:$USER`, `resolveActor(..., "human")`). An explicit `actor` param is
 * NOT accepted — the browser talks to a local daemon as the local user.
 *
 * Methods (all take a JSON object):
 *   board    { scope?, project?, filter? }         -> board payload
 *              (board.listOptions = the project's board config; the global
 *              overview reports `projects.json.globalBoard`'s)
 *   projects {}                                    -> { projects, actor }
 *   project_create { name, id?, description?, repos?, paths?, columns?, labels? }
 *                                                  -> { project }
 *   project_update { project, patch }              -> { project }
 *              (patch.board = partial `{lists?, showOpenList?, showClosedList?}`;
 *              `patch.board.lists` is the whole label-list array the board renders:
 *              Add list appends, Remove list drops an entry, reordering rewrites
 *              its order — the items keep their labels either way)
 *   project_delete { project, force? }             -> { project, items, trashed }
 *   global_board_update { patch }                  -> { globalBoard }
 *              (the global overview's own board config: patch = `{lists?,
 *              showOpenList?, showClosedList?}`, the same shape `patch.board`
 *              has for a project; absent fields keep their stored value)
 *   item     { project, number }                   -> { view, childItems, parentItem,
 *              columns (deprecated), lists, boardColumns, listOptions }
 *   create   { project, title, description?, order?, assignees?, labels?,
 *              weight?, startDate?, dueDate?, parent? } -> { item }
 *              (the project must be registered: items never inherit one from a cwd;
 *              an item has NO status: it carries `labels` only, and an item
 *              without one is simply label-less)
 *   update   { project, number, patch, base?, expectedRev? }     -> { item }
 *              (the ONE write path for every card change: `patch.labels` = the
 *              whole label set (same-scope exclusivity), `patch.order` = the
 *              float order, `patch.archived` = close (`true`) / reopen (`false`).
 *              A drop onto a label list is an `update`: add that list's label,
 *              drop the label of the list the card left — there is no `move`
 *              method and no list target)
 *   claim / release { project, number, base?, expectedRev? }     -> { item }
 *   comment  { project, number, body, base?, expectedRev? }      -> { item, comment }
 *   link     { project, number, type?, item, … }                 -> { item }
 *   unlink   { project, number, type?, item, … }                 -> { item }
 *   parent   { project, number, parent: number|null, … }         -> { item }
 *   archive  { project, number, archived?, … }                   -> { item }
 *   delete   { project, number, force?, base?, expectedRev? }    -> { item, cleaned, comments }
 */
import {
	PROJECT_ID_PATTERN,
	boardConfigFromColumns,
	defaultBoardConfig,
	errorMessage,
	finiteNumber,
	humanActor,
	isPlainObject,
	labelName,
	nonEmptyString,
	nonNegativeInt,
	normalizeBoardConfig,
	positiveInt,
	serializeGlobalBoard,
	visibleLists,
	type BoardConfig,
	type BoardList,
	type KanbanActor,
	type KanbanItem,
	type KanbanProject,
	type StoreFailure,
} from "../../kanban/model.ts";
import { countProjectItems, createProject, deleteProject, findProject, listProjects, updateGlobalBoard, updateProject } from "../../kanban/projects.ts";
import {
	boardView,
	itemView,
	type BoardFilter,
	type BoardView,
	type ItemView,
} from "../../kanban/query.ts";
import {
	addComment,
	archiveItem,
	boardColumns,
	claimItem,
	createItem,
	deleteItem,
	linkItems,
	listItems,
	releaseItem,
	setParent,
	unlinkItems,
	updateItem,
	type ArchiveOptions,
	type CreateItemInput,
	type DeleteItemOptions,
	type ItemPatch,
	type MutationOptions,
} from "../../kanban/store.ts";

export interface RpcFailure {
	ok: false;
	code: string;
	error: string;
	/** on-disk item a `conflict` was detected against */
	current?: KanbanItem;
	/** fields whose value no longer matches `base` */
	fields?: string[];
	/** project_delete refused by a non-empty board: how many items it holds */
	items?: number;
}

export type RpcResult<T extends object = Record<string, unknown>> = ({ ok: true } & T) | RpcFailure;

export interface KanbanRpcDeps {
	/** kanban storage root (`kanban.directory` / `resolveKanbanDir()`) */
	root: string;
	/** actor recorded for web mutations (default: `humanActor()` = `human:$USER`) */
	actor?: KanbanActor;
}

export const KANBAN_RPC_METHODS = [
	"board",
	"projects",
	"project_create",
	"project_update",
	"project_delete",
	"global_board_update",
	"item",
	"create",
	"update",
	"claim",
	"release",
	"comment",
	"link",
	"unlink",
	"parent",
	"archive",
	"delete",
] as const;

const FILTER_QUERY_MAX_CHARS = 200;
const POOL_MAX_ITEMS = 64;
const PATCH_FIELDS = [
	"title",
	"description",
	"order",
	"assignees",
	"labels",
	"weight",
	"startDate",
	"dueDate",
	"archived",
] as const;

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function badInput(error: string): RpcFailure {
	return { ok: false, code: "invalid", error };
}

function failureOf(error: StoreFailure): RpcFailure {
	const failure: RpcFailure = { ok: false, code: error.code, error: error.message };
	if (error.current !== undefined) failure.current = error.current;
	if (error.fields !== undefined) failure.fields = error.fields;
	return failure;
}

function actorOf(deps: KanbanRpcDeps): KanbanActor {
	return deps.actor ?? humanActor();
}

/** `expectedRev` / `base` as the store's optimistic-concurrency options.
 * Returns null when `expectedRev` is present but not a non-negative integer: an
 * explicit invalid guard is an invalid request, never silently dropped. */
function concurrencyOf(input: Record<string, unknown>): MutationOptions | null {
	const options: MutationOptions = {};
	if (input.expectedRev !== undefined) {
		const rev = nonNegativeInt(input.expectedRev);
		if (rev === undefined) return null;
		options.expectedRev = rev;
	}
	if (isPlainObject(input.base)) options.base = input.base;
	return options;
}

const EXPECTED_REV_ERROR = "expectedRev must be a non-negative integer";

const DEFAULT_LIST_OPTIONS = { showOpenList: true, showClosedList: false } as const;

/**
 * The board config a project's board renders from: the registered project's
 * `board`, or (for a board no registry entry knows) the config its legacy
 * `columns` map onto. Mirrors `boardConfigFor` in `kanban/query.ts`.
 */
function boardConfigOf(root: string, projectId: string): BoardConfig {
	const project = findProject(root, projectId);
	if (project) return normalizeBoardConfig(project.board, defaultBoardConfig());
	return boardConfigFromColumns(boardColumns(root, projectId));
}

/** Short canonical name of a list: `state::doing` → `doing`, `open` → `open`. */
function canonicalOfList(list: BoardList): string {
	if (list.kind !== "label") return list.id;
	const name = labelName(list.label ?? "");
	return name.length > 0 ? name : list.id;
}

/** `done` marks the Closed list only — a label list is never a done column (the
 * same rule `isDoneList` in `kanban/query.ts` uses for the board view, so
 * `item.boardColumns[].done` and the column's `done` flag never disagree). */
function isDoneList(list: BoardList): boolean {
	return list.kind === "closed";
}

function projectIdOf(input: Record<string, unknown>): string | null {
	const raw = nonEmptyString(input.project);
	if (!raw || !PROJECT_ID_PATTERN.test(raw)) return null;
	return raw;
}

export function parseFilter(raw: unknown): BoardFilter {
	if (!isPlainObject(raw)) return {};
	const filter: BoardFilter = {};
	const assignee = nonEmptyString(raw.assignee);
	if (assignee) filter.assignee = assignee;
	const label = nonEmptyString(raw.label);
	if (label) filter.label = label;
	if (typeof raw.q === "string") {
		const q = raw.q.trim().slice(0, FILTER_QUERY_MAX_CHARS);
		if (q.length > 0) filter.q = q;
	}
	if (raw.includeArchived === true) filter.includeArchived = true;
	return filter;
}

// ---------------------------------------------------------------------------
// Pools (labels / assignees offered by the UI filters)
// ---------------------------------------------------------------------------

function poolsOf(
	root: string,
	projects: readonly KanbanProject[],
	projectIds: readonly string[],
	filter: BoardFilter,
): { labels: string[]; assignees: string[] } {
	const labels = new Set<string>();
	const assignees = new Set<string>();
	for (const id of projectIds) {
		const project = projects.find((entry) => entry.id === id);
		for (const label of project?.labels ?? []) labels.add(label);
		for (const item of listItems(root, id, { includeArchived: filter.includeArchived === true })) {
			for (const label of item.labels) labels.add(label);
			for (const assignee of item.assignees) assignees.add(assignee);
		}
	}
	return {
		labels: [...labels].sort().slice(0, POOL_MAX_ITEMS),
		assignees: [...assignees].sort().slice(0, POOL_MAX_ITEMS),
	};
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

function boardHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const filter = parseFilter(input.filter);
	const projects = listProjects(deps.root);
	const explicit = projectIdOf(input);
	// an explicit project is a project view; otherwise only `scope: "project"` asks
	// for a project view (which then has no project yet) — everything else is the
	// global overview over all projects.
	const scope: "project" | "all" =
		explicit !== null ? "project" : input.scope === "project" ? "project" : "all";
	const project = scope === "project" ? explicit : null;
	const known = project !== null && projects.some((entry) => entry.id === project);
	const board: BoardView =
		scope === "all"
			? boardView({ dir: deps.root, all: true, filter, projects })
			: project !== null && known
				? boardView({ dir: deps.root, project, filter, projects })
				: {
						all: false,
						...(project !== null ? { project } : {}),
						columns: [],
						closedCount: 0,
						broken: [],
						listOptions: { ...DEFAULT_LIST_OPTIONS },
					};
	const scopedProjects = scope === "all" ? projects.map((entry) => entry.id) : project && known ? [project] : [];
	const pools = poolsOf(deps.root, projects, scopedProjects, filter);
	return {
		ok: true,
		scope,
		project,
		board,
		// the List Options the board was rendered with (also on `board.listOptions`;
		// repeated here so a client can read them without digging into the view)
		listOptions: board.listOptions,
		projects,
		labels: pools.labels,
		assignees: pools.assignees,
		filter,
		actor: actorOf(deps),
	};
}

function projectsHandler(_input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	return {
		ok: true,
		projects: listProjects(deps.root),
		actor: actorOf(deps),
	};
}

/** The project fields a `project_update` patch may carry. */
const PROJECT_PATCH_FIELDS = ["name", "description", "repos", "paths", "columns", "board", "labels"] as const;

function projectCreateHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const name = nonEmptyString(input.name);
	if (!name) return badInput("name is required");
	const result = createProject(
		{
			name,
			...(nonEmptyString(input.id) !== undefined ? { id: input.id as string } : {}),
			...(typeof input.description === "string" ? { description: input.description } : {}),
			...(Array.isArray(input.repos) ? { repos: input.repos as readonly string[] } : {}),
			...(Array.isArray(input.paths) ? { paths: input.paths as readonly string[] } : {}),
			...(Array.isArray(input.columns) ? { columns: input.columns as never } : {}),
			...(Array.isArray(input.labels) ? { labels: input.labels as readonly string[] } : {}),
		},
		deps.root,
	);
	return result.ok ? { ok: true, project: result.project } : failureOf(result.error);
}

function projectUpdateHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	if (!isPlainObject(input.patch)) return badInput("patch must carry at least one project field");
	const patch: Record<string, unknown> = {};
	for (const field of PROJECT_PATCH_FIELDS) {
		if (Object.hasOwn(input.patch, field) && input.patch[field] !== undefined) {
			patch[field] = input.patch[field];
		}
	}
	if (Object.keys(patch).length === 0) {
		return badInput("patch must carry at least one of name, description, repos, paths, columns, board, labels");
	}
	const result = updateProject(project, patch, deps.root);
	return result.ok ? { ok: true, project: result.project } : failureOf(result.error);
}

function projectDeleteHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const result = deleteProject(project, { force: input.force === true }, deps.root);
	if (result.ok) {
		return { ok: true, project: result.project, items: result.items, trashed: result.trashed };
	}
	const failure = failureOf(result.error);
	if (result.error.code === "conflict") failure.items = countProjectItems(deps.root, project);
	return failure;
}

/** The global board fields a `global_board_update` patch may carry. */
const GLOBAL_BOARD_PATCH_FIELDS = ["lists", "showOpenList", "showClosedList"] as const;

/**
 * Patch the global overview's board config (`projects.json.globalBoard`).
 * `patch.lists` is the whole label-list array the overview renders (Add list
 * appends, Remove list drops an entry, reordering rewrites its order — an item
 * keeps its labels either way) and `[]` is valid: it removes the last list.
 * `showOpenList` / `showClosedList` must be booleans, and a patch carrying none
 * of the three fields is an invalid request.
 */
function globalBoardUpdateHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	if (!isPlainObject(input.patch)) {
		return badInput("patch must carry at least one of lists, showOpenList, showClosedList");
	}
	const raw = input.patch;
	const patch: Record<string, unknown> = {};
	for (const field of GLOBAL_BOARD_PATCH_FIELDS) {
		if (!Object.hasOwn(raw, field) || raw[field] === undefined) continue;
		if (field === "lists") {
			if (!Array.isArray(raw.lists)) return badInput("patch.lists must be an array of label lists");
			patch.lists = raw.lists;
			continue;
		}
		if (typeof raw[field] !== "boolean") return badInput(`patch.${field} must be a boolean`);
		patch[field] = raw[field];
	}
	if (Object.keys(patch).length === 0) {
		return badInput("patch must carry at least one of lists, showOpenList, showClosedList");
	}
	const result = updateGlobalBoard(deps.root, patch);
	if (!result.ok) return failureOf(result.error);
	return { ok: true, globalBoard: serializeGlobalBoard(result.globalBoard) };
}

function itemHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const view: ItemView | null = itemView(project, number, { dir: deps.root });
	if (!view) return { ok: false, code: "not-found", error: `item ${project}#${number} not found` };
	const byNumber = new Map(
		listItems(deps.root, project).map((item) => [item.number, item] as const),
	);
	const summarize = (target: number) => {
		const found = byNumber.get(target);
		return {
			number: target,
			title: found?.title ?? "",
			labels: found?.labels ?? [],
			// the child progress bar counts closed children: `archived` is the only done
			archived: found?.archived === true,
		};
	};
	const parentNumber = view.item.parent;
	// the board's lists (Open? + label lists + Closed?), what the drawer rail,
	// the labels sheet and the new-item form need; `columns` stays as the
	// deprecated legacy view of the board's columns
	const config = boardConfigOf(deps.root, project);
	const lists: BoardList[] = visibleLists(config);
	return {
		ok: true,
		view,
		childItems: view.children.map(summarize),
		parentItem: parentNumber === undefined ? null : summarize(parentNumber),
		columns: boardColumns(deps.root, project),
		lists,
		boardColumns: lists.map((list) => ({
			...list,
			canonical: canonicalOfList(list),
			done: isDoneList(list),
		})),
		listOptions: { showOpenList: config.showOpenList, showClosedList: config.showClosedList },
		actor: actorOf(deps),
	};
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

function createHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const title = typeof input.title === "string" ? input.title.trim() : "";
	if (title.length === 0) return badInput("title is required");
	// The store is loose enough to write an unregistered board; the web RPC is not.
	if (!listProjects(deps.root).some((entry) => entry.id === project)) {
		return {
			ok: false,
			code: "not-found",
			error: `no kanban project "${project}" (create it with project_create first)`,
		};
	}
	if (input.status !== undefined) {
		return badInput("status was removed: an item carries `labels` only — pass `labels` instead");
	}
	const create: CreateItemInput = { title };
	if (typeof input.description === "string") create.description = input.description;
	const order = finiteNumber(input.order);
	if (order !== undefined) create.order = order;
	if (Array.isArray(input.assignees)) create.assignees = input.assignees as readonly string[];
	if (Array.isArray(input.labels)) create.labels = input.labels as readonly string[];
	if (input.weight !== undefined) create.weight = input.weight as number | null;
	if (input.startDate !== undefined) create.startDate = input.startDate as string | null;
	if (input.dueDate !== undefined) create.dueDate = input.dueDate as string | null;
	if (input.parent !== undefined) create.parent = input.parent as number | null;
	const result = createItem(deps.root, project, create, { actor: actorOf(deps) });
	return result.ok
		? { ok: true, item: result.item, ...(result.note === undefined ? {} : { note: result.note }) }
		: failureOf(result.error);
}

/** The recognised patch fields of a request body; values pass through to the store's validation. */
function pickPatchFields(raw: unknown): Record<string, unknown> | null {
	if (!isPlainObject(raw)) return null;
	const patch: Record<string, unknown> = {};
	for (const field of PATCH_FIELDS) {
		if (Object.hasOwn(raw, field) && raw[field] !== undefined) patch[field] = raw[field];
	}
	return Object.keys(patch).length > 0 ? patch : null;
}

function updateHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	if (isPlainObject(input.patch) && Object.hasOwn(input.patch, "status") && input.patch.status !== undefined) {
		return badInput("status was removed: an item carries `labels` only — patch `labels` instead");
	}
	const patch = pickPatchFields(input.patch);
	if (!patch) return badInput("patch must carry at least one item field");
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const result = updateItem(deps.root, project, number, patch as unknown as ItemPatch, {
		actor: actorOf(deps),
		...concurrency,
	});
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
}

function claimHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const result = claimItem(deps.root, project, number, {
		actor: actorOf(deps),
		...concurrency,
	});
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
}

function releaseHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const result = releaseItem(deps.root, project, number, {
		actor: actorOf(deps),
		...concurrency,
	});
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
}

function commentHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const body = typeof input.body === "string" ? input.body : "";
	if (body.trim().length === 0) return badInput("comment body can not be empty");
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const result = addComment(deps.root, project, number, body, {
		actor: actorOf(deps),
		...concurrency,
	});
	return result.ok ? { ok: true, item: result.item, comment: result.comment } : failureOf(result.error);
}

function linkHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const target = positiveInt(input.item);
	if (target === undefined) return badInput("item must be the linked item number");
	const type = (nonEmptyString(input.type) ?? "related").toLowerCase();
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const result = linkItems(deps.root, project, number, { type, item: target }, {
		actor: actorOf(deps),
		...concurrency,
	});
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
}

function unlinkHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const target = positiveInt(input.item);
	if (target === undefined) return badInput("item must be the unlinked item number");
	const type = nonEmptyString(input.type)?.toLowerCase();
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const result = unlinkItems(
		deps.root,
		project,
		number,
		type === undefined ? { item: target } : { type, item: target },
		{ actor: actorOf(deps), ...concurrency },
	);
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
}

function parentHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	if (!Object.hasOwn(input, "parent") || input.parent === undefined) {
		return badInput("parent must be a positive item number or null");
	}
	let parent: number | null = null;
	if (input.parent !== null) {
		const parsed = positiveInt(input.parent);
		if (parsed === undefined) return badInput("parent must be a positive item number or null");
		parent = parsed;
	}
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const result = setParent(deps.root, project, number, parent, {
		actor: actorOf(deps),
		...concurrency,
	});
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
}

function archiveHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const options: ArchiveOptions = {
		actor: actorOf(deps),
		archived: input.archived === false ? false : true,
		...concurrency,
	};
	const result = archiveItem(deps.root, project, number, options);
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
}

/**
 * Delete an item for good. The store refuses an item that is not closed
 * (`not-archived`, carrying `current`) unless `force: true` is passed, and
 * answers `conflict` for a stale `expectedRev`/`base` (the guard covers the
 * item itself, its links and its comment count). Other items that pointed at
 * it are cleaned and reported in `cleaned` (their rev is bumped).
 */
function deleteHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	// only an explicit `true` forces the delete: anything else keeps the guard
	const options: DeleteItemOptions = {
		force: input.force === true,
		actor: actorOf(deps),
		...concurrency,
	};
	const result = deleteItem(deps.root, project, number, options);
	return result.ok
		? { ok: true, item: result.item, cleaned: result.cleaned, comments: result.comments }
		: failureOf(result.error);
}

// ---------------------------------------------------------------------------
// Dispatch
// ---------------------------------------------------------------------------

/** Run one RPC method; never throws. */
export function handleKanbanRpc(method: string, params: unknown, deps: KanbanRpcDeps): RpcResult {
	try {
		const input: Record<string, unknown> = isPlainObject(params) ? params : {};
		switch (method) {
			case "board":
				return boardHandler(input, deps);
			case "projects":
				return projectsHandler(input, deps);
			case "project_create":
				return projectCreateHandler(input, deps);
			case "project_update":
				return projectUpdateHandler(input, deps);
			case "project_delete":
				return projectDeleteHandler(input, deps);
			case "global_board_update":
				return globalBoardUpdateHandler(input, deps);
			case "item":
				return itemHandler(input, deps);
			case "create":
				return createHandler(input, deps);
			case "update":
				return updateHandler(input, deps);
			case "claim":
				return claimHandler(input, deps);
			case "release":
				return releaseHandler(input, deps);
			case "comment":
				return commentHandler(input, deps);
			case "link":
				return linkHandler(input, deps);
			case "unlink":
				return unlinkHandler(input, deps);
			case "parent":
				return parentHandler(input, deps);
			case "archive":
				return archiveHandler(input, deps);
			case "delete":
				return deleteHandler(input, deps);
			default:
				return { ok: false, code: "unknown-method", error: `unknown method: ${method}` };
		}
	} catch (error) {
		return { ok: false, code: "exception", error: errorMessage(error) };
	}
}
