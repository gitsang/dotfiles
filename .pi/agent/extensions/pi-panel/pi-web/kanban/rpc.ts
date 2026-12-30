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
 *   board    { scope?, project?, cwd?, filter? }   -> board payload
 *   projects { cwd? }                              -> { projects, current }
 *   item     { project, number }                   -> { view, childItems, parentItem, columns }
 *   create   { project, title, description?, status?, order?, assignees?, labels?,
 *              weight?, startDate?, dueDate?, parent?, autoRegister? } -> { item }
 *              (an unregistered project is refused unless autoRegister is true)
 *   update   { project, number, patch, base?, expectedRev? }     -> { item }
 *   move     { project, number, status, order?, base?, expectedRev? } -> { item }
 *              (status must be a column of the project's board)
 *   claim / release { project, number, base?, expectedRev? }     -> { item }
 *   comment  { project, number, body, base?, expectedRev? }      -> { item, comment }
 *   link     { project, number, type?, item, … }                 -> { item }
 *   unlink   { project, number, type?, item, … }                 -> { item }
 *   parent   { project, number, parent: number|null, … }         -> { item }
 *   archive  { project, number, archived?, … }                   -> { item }
 */
import { basename, isAbsolute } from "node:path";
import {
	PROJECT_ID_PATTERN,
	errorMessage,
	finiteNumber,
	humanActor,
	isPlainObject,
	nonEmptyString,
	nonNegativeInt,
	positiveInt,
	type KanbanActor,
	type KanbanItem,
	type KanbanProject,
	type StoreFailure,
} from "../../kanban/model.ts";
import { readProjectKanbanHint } from "../../kanban/config.ts";
import {
	ensureProject,
	findCheckout,
	readProjects,
	readRepoRemote,
	resolveProjectForCwd,
} from "../../kanban/projects.ts";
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
	linkItems,
	listItems,
	moveItem,
	releaseItem,
	setParent,
	unlinkItems,
	updateItem,
	type ArchiveOptions,
	type CreateItemInput,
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
}

export type RpcResult<T extends object = Record<string, unknown>> = ({ ok: true } & T) | RpcFailure;

export interface KanbanRpcDeps {
	/** kanban storage root (`kanban.directory` / `resolveKanbanDir()`) */
	root: string;
	/** actor recorded for web mutations (default: `humanActor()` = `human:$USER`) */
	actor?: KanbanActor;
	/** register an unknown cwd as a project on first use (config `autoRegisterProjects`) */
	autoRegisterProjects?: boolean;
}

export const KANBAN_RPC_METHODS = [
	"board",
	"projects",
	"item",
	"create",
	"update",
	"move",
	"claim",
	"release",
	"comment",
	"link",
	"unlink",
	"parent",
	"archive",
] as const;

const FILTER_QUERY_MAX_CHARS = 200;
const POOL_MAX_ITEMS = 64;
const PATCH_FIELDS = [
	"title",
	"description",
	"status",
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

function projectIdOf(input: Record<string, unknown>): string | null {
	const raw = nonEmptyString(input.project);
	if (!raw || !PROJECT_ID_PATTERN.test(raw)) return null;
	return raw;
}

/** An absolute cwd from the request; anything else is ignored. */
function cwdOf(input: Record<string, unknown>): string | null {
	const raw = nonEmptyString(input.cwd);
	if (!raw || !isAbsolute(raw)) return null;
	return raw;
}

export function parseFilter(raw: unknown): BoardFilter {
	if (!isPlainObject(raw)) return {};
	const filter: BoardFilter = {};
	const assignee = nonEmptyString(raw.assignee);
	if (assignee) filter.assignee = assignee;
	const label = nonEmptyString(raw.label);
	if (label) filter.label = label;
	const status = nonEmptyString(raw.status);
	if (status) filter.status = status;
	if (typeof raw.q === "string") {
		const q = raw.q.trim().slice(0, FILTER_QUERY_MAX_CHARS);
		if (q.length > 0) filter.q = q;
	}
	if (raw.includeArchived === true) filter.includeArchived = true;
	return filter;
}

interface ProjectContext {
	cwd: string | null;
	project: KanbanProject | null;
	created: boolean;
}

/**
 * Which registered project a cwd belongs to; with `autoRegisterProjects` an
 * unregistered cwd is registered on first use — the same registration the
 * session CLI performs (a project-level `.pi/pi-panel.json` `kanban.id` /
 * `kanban.name` only HINTS the id/name, and a git checkout also records its
 * repository so other checkouts of the same repo match later).
 */
function projectContextOf(input: Record<string, unknown>, deps: KanbanRpcDeps): ProjectContext {
	const cwd = cwdOf(input);
	if (!cwd) return { cwd: null, project: null, created: false };
	const matched = resolveProjectForCwd(cwd, { dir: deps.root, projects: readProjects(deps.root) });
	if (matched) return { cwd, project: matched, created: false };
	if (deps.autoRegisterProjects !== true) return { cwd, project: null, created: false };
	const hint = readProjectKanbanHint(cwd);
	const checkout = findCheckout(cwd);
	const remote = checkout ? readRepoRemote(checkout.checkout) : undefined;
	const repos = checkout
		? [{ path: checkout.checkout, ...(remote !== undefined ? { remote } : {}) }]
		: [];
	const result = ensureProject(
		{ id: hint?.id, name: hint?.name ?? basename(cwd), paths: [cwd], repos },
		deps.root,
	);
	if (!result.ok) return { cwd, project: null, created: false };
	return { cwd, project: result.project, created: result.created };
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
	const scope: "project" | "all" = input.scope === "all" ? "all" : "project";
	const filter = parseFilter(input.filter);
	const context = projectContextOf(input, deps);
	const projects = readProjects(deps.root);
	const explicit = projectIdOf(input);
	let project: string | null = null;
	let known = true;
	if (scope === "project") {
		if (explicit !== null) {
			// an unknown explicit project gets an empty board, never invented default columns
			project = explicit;
			known = projects.some((entry) => entry.id === explicit);
		} else {
			project = context.project?.id ?? projects[0]?.id ?? null;
		}
	}
	const board: BoardView =
		scope === "all"
			? boardView({ dir: deps.root, all: true, filter, projects })
			: project !== null && known
				? boardView({ dir: deps.root, project, filter, projects })
				: { all: false, ...(project !== null ? { project } : {}), columns: [], broken: [] };
	const scopedProjects =
		scope === "all" ? projects.map((entry) => entry.id) : project && known ? [project] : [];
	const pools = poolsOf(deps.root, projects, scopedProjects, filter);
	return {
		ok: true,
		scope,
		project,
		board,
		projects,
		labels: pools.labels,
		assignees: pools.assignees,
		filter,
		actor: actorOf(deps),
		current: { cwd: context.cwd, projectId: context.project?.id ?? null },
	};
}

function projectsHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const context = projectContextOf(input, deps);
	return {
		ok: true,
		projects: readProjects(deps.root),
		current: { cwd: context.cwd, projectId: context.project?.id ?? null },
		created: context.created,
		actor: actorOf(deps),
	};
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
		return { number: target, title: found?.title ?? "", status: found?.status ?? "" };
	};
	const parentNumber = view.item.parent;
	return {
		ok: true,
		view,
		childItems: view.children.map(summarize),
		parentItem: parentNumber === undefined ? null : summarize(parentNumber),
		columns: boardColumns(deps.root, project),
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
	// The store is loose enough to write an unregistered board; the web RPC is not:
	// an unknown project is refused unless the caller explicitly opts in.
	if (!readProjects(deps.root).some((entry) => entry.id === project)) {
		if (input.autoRegister !== true) {
			return {
				ok: false,
				code: "not-found",
				error: `no kanban project "${project}" (pass autoRegister:true to register it)`,
			};
		}
		const registered = ensureProject({ id: project, name: project, paths: [] }, deps.root);
		if (!registered.ok) return failureOf(registered.error);
	}
	const create: CreateItemInput = { title };
	if (typeof input.description === "string") create.description = input.description;
	const status = nonEmptyString(input.status);
	if (status) create.status = status;
	const order = finiteNumber(input.order);
	if (order !== undefined) create.order = order;
	if (Array.isArray(input.assignees)) create.assignees = input.assignees as readonly string[];
	if (Array.isArray(input.labels)) create.labels = input.labels as readonly string[];
	if (input.weight !== undefined) create.weight = input.weight as number | null;
	if (input.startDate !== undefined) create.startDate = input.startDate as string | null;
	if (input.dueDate !== undefined) create.dueDate = input.dueDate as string | null;
	if (input.parent !== undefined) create.parent = input.parent as number | null;
	const result = createItem(deps.root, project, create, { actor: actorOf(deps) });
	return result.ok ? { ok: true, item: result.item } : failureOf(result.error);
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

function moveHandler(input: Record<string, unknown>, deps: KanbanRpcDeps): RpcResult {
	const project = projectIdOf(input);
	if (!project) return badInput("project must be a project id");
	const number = positiveInt(input.number);
	if (number === undefined) return badInput("number must be a positive integer");
	const status = nonEmptyString(input.status);
	if (!status) return badInput("status is required");
	const columns = boardColumns(deps.root, project).map((column) => column.id);
	if (!columns.includes(status)) {
		return badInput(`unknown status "${status}" for ${project}; columns: ${columns.join(", ")}`);
	}
	const concurrency = concurrencyOf(input);
	if (concurrency === null) return badInput(EXPECTED_REV_ERROR);
	const order = finiteNumber(input.order);
	const result = moveItem(deps.root, project, number, status, {
		actor: actorOf(deps),
		...(order !== undefined ? { order } : {}),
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
			case "item":
				return itemHandler(input, deps);
			case "create":
				return createHandler(input, deps);
			case "update":
				return updateHandler(input, deps);
			case "move":
				return moveHandler(input, deps);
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
			default:
				return { ok: false, code: "unknown-method", error: `unknown method: ${method}` };
		}
	} catch (error) {
		return { ok: false, code: "exception", error: errorMessage(error) };
	}
}
