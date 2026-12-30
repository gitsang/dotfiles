/**
 * kanban/model — the shared vocabulary of the kanban store: every persisted
 * record type, the lenient parsers that turn arbitrary JSON into those types,
 * and the small pure helpers (ordering, slugs, actors, column lookup) the
 * storage, query and config layers agree on.
 *
 * Validation is deliberately LOOSE (the pi-status/store.ts style): a record
 * read from disk never throws and never crashes a board. Unknown fields are
 * ignored, missing ones take documented defaults, and illegal values are
 * dropped field by field instead of rejecting the whole record — only a value
 * that is not a JSON object at all fails to parse. That keeps one hand-edited
 * or half-written item from hiding the rest of the board.
 *
 * Nothing here touches the filesystem, so every function is a pure unit that
 * tests (and the CLI) can call directly.
 */
import { userInfo } from "node:os";

/** Schema version stamped into every record (`v`). Readers accept anything. */
export const KANBAN_VERSION = 1;

/** Spacing between appended items inside one column, and the step a reindex uses. */
export const ORDER_STEP = 1048576;
/** Two neighbours closer than this are re-spaced (a float can not split them). */
export const ORDER_MIN_GAP = 1e-6;

/** Upper bounds applied by the lenient parsers. */
export const TITLE_MAX_CHARS = 500;
export const DESCRIPTION_MAX_CHARS = 200_000;
export const COMMENT_MAX_CHARS = 8_000;
export const LABEL_MAX_ITEMS = 32;
export const LABEL_MAX_CHARS = 48;
export const ASSIGNEE_MAX_ITEMS = 64;
export const ASSIGNEE_MAX_CHARS = 120;
export const LINK_MAX_ITEMS = 64;

/** Project ids are slugs: `[a-z0-9-]`, starting with an alphanumeric, ≤ 48 chars. */
export const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/;
/** Link types are short lowercase words (`blocks`, `relates`, `duplicates`, …). */
export const LINK_TYPE_PATTERN = /^[a-z][a-z0-9_-]{0,23}$/;
/** Column ids keep their spelling when they already look like a slug. */
export const COLUMN_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** Dates are calendar days without a time zone (`YYYY-MM-DD`). */
export const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/** Bucket id used when an item's status names no column of its board. */
export const UNKNOWN_COLUMN_ID = "unknown";

/** Environment overrides honoured by actor resolution (pi-telecom / pi-bot). */
export const CALLSIGN_ENV = "PI_TELECOM_CALLSIGN";
export const USER_ENV = "USER";

export type ActorKind = "agent" | "human";

export interface KanbanActor {
	/** stable id: `agent:<callsign|session>` or `human:<user>` */
	id: string;
	kind: ActorKind;
	name: string;
}

/** A loose actor reference accepted from config, tools or the wire. */
export interface ActorInput {
	id?: string;
	kind?: string;
	name?: string;
}

export interface Participant {
	id: string;
	kind: ActorKind;
	name: string;
	lastAt: number;
}

export interface ColumnDef {
	id: string;
	name: string;
	/** board-wide column this column belongs to (`done` in every board) */
	canonical: string;
	/** true when landing in this column closes the item (`closedAt`) */
	done: boolean;
}

export interface RepoRef {
	/** remote url, any spelling (normalised on comparison, never on write) */
	remote?: string;
	/** absolute checkout path on disk */
	path?: string;
	branch?: string;
}

export interface KanbanProject {
	id: string;
	name: string;
	description?: string;
	/** repositories of this logical project — informational only (never used to attribute items) */
	repos: RepoRef[];
	/** local directories belonging to this project — informational only */
	paths: string[];
	columns: ColumnDef[];
	/** candidate label pool offered by the UI */
	labels: string[];
	createdAt: number;
	updatedAt: number;
}

export interface ProjectsFile {
	v: number;
	projects: KanbanProject[];
}

export interface BoardMeta {
	v: number;
	columns: ColumnDef[];
	labels: string[];
	/** number handed to the next created item; bumped inside the board lock */
	nextNumber: number;
}

export interface ItemLink {
	type: string;
	item: number;
}

export interface KanbanItem {
	v: number;
	number: number;
	project: string;
	title: string;
	/** markdown body */
	description: string;
	/** column id; an item whose status names no column is still kept as is */
	status: string;
	/** float position inside the column (ascending) */
	order: number;
	assignees: string[];
	participants: Participant[];
	labels: string[];
	weight?: number;
	startDate?: string;
	dueDate?: string;
	parent?: number;
	links: ItemLink[];
	/** number of comments written to comments/<number>.jsonl */
	comments: number;
	createdBy: KanbanActor;
	createdAt: number;
	updatedBy: KanbanActor;
	updatedAt: number;
	/** set while the item sits in a done column, cleared when it leaves one */
	closedAt: number | null;
	rev: number;
	archived?: boolean;
}

export const EVENT_OPS = [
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
	"delete",
] as const;
export type EventOp = (typeof EVENT_OPS)[number];

/** One events.jsonl line: what changed, `[old, new]` per field. */
export interface KanbanEvent {
	v: number;
	ts: number;
	actor: KanbanActor;
	item: number;
	op: EventOp;
	patch: Record<string, [unknown, unknown]>;
	rev: number;
}

/** One comments/<number>.jsonl line. */
export interface KanbanComment {
	v: number;
	ts: number;
	actor: KanbanActor;
	body: string;
}

/** Structured failures: no kanban entry point throws at its caller. */
export type StoreFailureCode =
	| "invalid"
	| "not-found"
	| "conflict"
	| "cycle"
	| "lock"
	| "io"
	| "not-archived";

export interface StoreFailure {
	code: StoreFailureCode;
	message: string;
	/** the on-disk item a conflict was detected against */
	current?: KanbanItem;
	/** fields whose current value no longer matches `base` */
	fields?: string[];
}

export type Ok<T extends object> = { ok: true } & T;
export type Fail = { ok: false; error: StoreFailure };
export type StoreResult<T extends object = Record<string, never>> = Ok<T> | Fail;

export function ok<T extends object>(value: T): Ok<T> {
	return { ok: true, ...value };
}

export function fail(
	code: StoreFailureCode,
	message: string,
	extra: { current?: KanbanItem; fields?: string[] } = {},
): Fail {
	const error: StoreFailure = { code, message };
	if (extra.current !== undefined) error.current = extra.current;
	if (extra.fields !== undefined && extra.fields.length > 0) error.fields = extra.fields;
	return { ok: false, error };
}

export function errorMessage(error: unknown): string {
	if (error instanceof Error) return error.message;
	return String(error);
}

// ---------------------------------------------------------------------------
// Primitive guards
// ---------------------------------------------------------------------------

export function isPlainObject(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function nonEmptyString(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : undefined;
}

export function nonNegativeInt(value: unknown): number | undefined {
	if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) return undefined;
	return value >= 0 ? value : undefined;
}

export function positiveInt(value: unknown): number | undefined {
	const value2 = nonNegativeInt(value);
	return value2 !== undefined && value2 > 0 ? value2 : undefined;
}

export function finiteNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Trimmed, de-duplicated strings; non-strings and empties are dropped. */
export function normalizeStringList(
	value: unknown,
	opts: { maxItems?: number; maxChars?: number } = {},
): string[] {
	if (!Array.isArray(value)) return [];
	const maxItems = opts.maxItems ?? 64;
	const maxChars = opts.maxChars ?? 120;
	const out: string[] = [];
	const seen = new Set<string>();
	for (const entry of value) {
		if (typeof entry !== "string") continue;
		const trimmed = entry.trim();
		if (trimmed.length === 0) continue;
		const clipped = trimmed.length > maxChars ? trimmed.slice(0, maxChars) : trimmed;
		if (seen.has(clipped)) continue;
		seen.add(clipped);
		out.push(clipped);
		if (out.length >= maxItems) break;
	}
	return out;
}

/** Canonical JSON comparison used for `base` checks and derived-state diffs. */
export function jsonEqual(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (a == null || b == null) return a == null && b == null;
	if (typeof a !== typeof b) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let index = 0; index < a.length; index += 1) {
			if (!jsonEqual(a[index], b[index])) return false;
		}
		return true;
	}
	if (typeof a === "object") {
		const left = a as Record<string, unknown>;
		const right = b as Record<string, unknown>;
		const leftKeys = Object.keys(left).filter((key) => left[key] !== undefined);
		const rightKeys = Object.keys(right).filter((key) => right[key] !== undefined);
		if (leftKeys.length !== rightKeys.length) return false;
		for (const key of leftKeys) {
			if (!jsonEqual(left[key], right[key])) return false;
		}
		return true;
	}
	return false;
}

// ---------------------------------------------------------------------------
// External keys
// ---------------------------------------------------------------------------

/** The id a tool / URL sees: `<project>#<number>`. */
export function itemKey(project: string, number: number): string {
	return `${project}#${number}`;
}

export function parseItemKey(key: string): { project: string; number: number } | null {
	const match = /^([a-z0-9][a-z0-9-]{0,47})#(\d+)$/.exec(key.trim());
	if (!match) return null;
	const number = Number.parseInt(match[2], 10);
	if (!Number.isSafeInteger(number) || number <= 0) return null;
	return { project: match[1], number };
}

export function slugifyProjectId(value: string): string {
	const slug = value
		.toLowerCase()
		.normalize("NFKD")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48)
		.replace(/-+$/g, "");
	return slug.length > 0 ? slug : "project";
}

// ---------------------------------------------------------------------------
// Actors
// ---------------------------------------------------------------------------

export function isActorKind(value: unknown): value is ActorKind {
	return value === "agent" || value === "human";
}

/** Parse a loose actor reference (`"alice"`, `"agent:alice"`, `"human:sang"`). */
export function parseActorRef(value: string, fallbackKind: ActorKind = "agent"): KanbanActor | null {
	const trimmed = value.trim();
	if (trimmed.length === 0) return null;
	const match = /^(agent|human):(.*)$/.exec(trimmed);
	if (match) {
		const kind = match[1] as ActorKind;
		const name = match[2].trim().length > 0 ? match[2].trim() : trimmed;
		return { id: trimmed, kind, name };
	}
	return { id: trimmed, kind: fallbackKind, name: trimmed };
}

/** Fields a loose actor value may leave out; filled from `fallback`. */
export interface ActorFallback {
	kind?: ActorKind;
	name?: string;
}

/** Loose actor value → full `{id, kind, name}`; missing parts take `fallback`. */
export function normalizeActor(value: unknown, fallback?: ActorFallback): KanbanActor | null {
	if (typeof value === "string") return parseActorRef(value, fallback?.kind ?? "agent");
	if (!isPlainObject(value)) return null;
	const id = nonEmptyString(value.id);
	const name = nonEmptyString(value.name);
	const kind = isActorKind(value.kind) ? value.kind : fallback?.kind ?? "agent";
	const fallbackName = nonEmptyString(fallback?.name);
	if (id) return { id, kind, name: name ?? fallbackName ?? id };
	if (name) return { id: `${kind}:${name}`, kind, name };
	return null;
}

export interface ActorSource {
	/** an explicit actor wins over every environment hint */
	explicit?: string | ActorInput | KanbanActor | null;
	/** defaults to `process.env.PI_TELECOM_CALLSIGN` */
	callsign?: string | null;
	/** defaults to the pi session name, when the caller knows it */
	sessionName?: string | null;
	/** defaults to the pi session id, when the caller knows it */
	sessionId?: string | null;
	/** defaults to `process.env.USER` */
	user?: string | null;
}

function osUserName(): string | undefined {
	try {
		const name = userInfo().username;
		return name.trim().length > 0 ? name.trim() : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Resolve the actor behind a mutation. Order (design contract):
 *   explicit → `PI_TELECOM_CALLSIGN` (agent) → session name → `agent:<sessionId8>`;
 *   humans come from `$USER` / `process.env.USER`.
 */
export function resolveActor(source: ActorSource = {}, kind: ActorKind = "agent"): KanbanActor {
	const explicit = normalizeActor(source.explicit ?? null, { kind });
	if (explicit) return explicit;
	if (kind === "human") {
		const user =
			nonEmptyString(source.user) ?? nonEmptyString(process.env[USER_ENV]) ?? osUserName() ?? "human";
		return { id: `human:${user}`, kind: "human", name: user };
	}
	const callsign = nonEmptyString(source.callsign) ?? nonEmptyString(process.env[CALLSIGN_ENV]);
	if (callsign) return { id: `agent:${callsign}`, kind: "agent", name: callsign };
	const sessionName = nonEmptyString(source.sessionName);
	if (sessionName) return { id: `agent:${sessionName}`, kind: "agent", name: sessionName };
	const sessionId = nonEmptyString(source.sessionId) ?? "unknown";
	const short = sessionId.slice(0, 8);
	return { id: `agent:${short}`, kind: "agent", name: short };
}

export function agentActor(source: ActorSource = {}): KanbanActor {
	return resolveActor(source, "agent");
}

export function humanActor(source: ActorSource = {}): KanbanActor {
	return resolveActor(source, "human");
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

/** The five columns every board starts with, in board order. */
export function defaultColumns(): ColumnDef[] {
	return [
		{ id: "doing", name: "Doing", canonical: "doing", done: false },
		{ id: "todo", name: "Todo", canonical: "todo", done: false },
		{ id: "planning", name: "Planning", canonical: "planning", done: false },
		{ id: "idea", name: "Idea", canonical: "idea", done: false },
		{ id: "done", name: "Done", canonical: "done", done: true },
	];
}

/** Canonical column order used when a global view groups boards together. */
export const CANONICAL_COLUMN_ORDER: readonly string[] = ["doing", "todo", "planning", "idea", "done"];

export function normalizeColumn(value: unknown): ColumnDef | null {
	if (!isPlainObject(value)) return null;
	const rawId = nonEmptyString(value.id);
	const id = rawId
		? COLUMN_ID_PATTERN.test(rawId)
			? rawId
			: slugifyColumnId(rawId)
		: typeof value.name === "string"
			? slugifyColumnId(value.name)
			: "";
	if (!id) return null;
	const name = nonEmptyString(value.name) ?? id;
	const canonical = nonEmptyString(value.canonical) ?? id;
	const done = typeof value.done === "boolean" ? value.done : canonical === "done";
	return { id, name, canonical, done };
}

function slugifyColumnId(value: string): string {
	const slug = value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32);
	return slug;
}

/** Valid columns only; an empty result means "the caller falls back to defaults". */
export function normalizeColumns(value: unknown): ColumnDef[] {
	if (!Array.isArray(value)) return [];
	const out: ColumnDef[] = [];
	const seen = new Set<string>();
	value.forEach((entry) => {
		const column = normalizeColumn(entry);
		if (!column || seen.has(column.id)) return;
		seen.add(column.id);
		out.push(column);
	});
	return out;
}

/** Declared columns, or the five defaults when none are declared (or none are valid). */
export function resolveColumnList(value: unknown): ColumnDef[] {
	const columns = normalizeColumns(value);
	return columns.length > 0 ? columns : defaultColumns();
}

/** The column an item's status names, or undefined when the status is unknown. */
export function columnForStatus(
	columns: readonly ColumnDef[],
	status: string,
): ColumnDef | undefined {
	return columns.find((column) => column.id === status);
}

export function isDoneStatus(columns: readonly ColumnDef[], status: string): boolean {
	return columnForStatus(columns, status)?.done === true;
}

/** Board-wide column an item status belongs to (its own id when unknown). */
export function canonicalForStatus(columns: readonly ColumnDef[], status: string): string {
	return columnForStatus(columns, status)?.canonical ?? status;
}

/**
 * Status a new item lands in when the caller does not name one: `todo` when the
 * board has it, else the first open column, else the first column, else `todo`.
 */
export function defaultStatusFor(columns: readonly ColumnDef[]): string {
	const todo = columns.find((column) => column.id === "todo");
	if (todo) return todo.id;
	const open = columns.find((column) => !column.done);
	if (open) return open.id;
	return columns[0]?.id ?? "todo";
}

// ---------------------------------------------------------------------------
// Ordering
// ---------------------------------------------------------------------------

/** Anything sortable inside a column: an item or an item view. */
export interface Orderable {
	order: number;
	number: number;
}

/** Ascending `order`, item number breaking ties — the one column sort. */
export function compareItems(a: Orderable, b: Orderable): number {
	if (a.order !== b.order) return a.order < b.order ? -1 : 1;
	return a.number - b.number;
}

/** The order a new tail entry gets: highest order in the column + ORDER_STEP. */
export function tailOrder(items: readonly { order: number }[]): number {
	let max = 0;
	for (const item of items) {
		if (Number.isFinite(item.order) && item.order > max) max = item.order;
	}
	return max + ORDER_STEP;
}

/**
 * True when a sorted column has two neighbours closer than ORDER_MIN_GAP (or a
 * non-finite order) and therefore needs to be re-spaced.
 */
export function needsReindex(sorted: readonly { order: number }[]): boolean {
	for (let index = 0; index < sorted.length; index += 1) {
		const order = sorted[index].order;
		if (!Number.isFinite(order)) return true;
		if (index === 0) continue;
		const gap = order - sorted[index - 1].order;
		if (!(gap >= ORDER_MIN_GAP)) return true;
	}
	return false;
}

/** Re-spaced orders for an already sorted column: ORDER_STEP, 2×ORDER_STEP, … */
export function reindexedOrders(sorted: readonly { order: number }[]): number[] {
	return sorted.map((_item, index) => (index + 1) * ORDER_STEP);
}

// ---------------------------------------------------------------------------
// Record parsers
// ---------------------------------------------------------------------------

/** A url (`https://…`, `ssh://…`, `git@host:owner/repo.git`) vs a filesystem path. */
export function looksLikeRemote(value: string): boolean {
	const trimmed = value.trim();
	if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return true;
	return /^[^@/\s]+@[^:/\s]+:[^\s]+$/.test(trimmed);
}

export function normalizeRepoRef(value: unknown): RepoRef | null {
	if (typeof value === "string") {
		const ref = nonEmptyString(value);
		if (!ref) return null;
		return looksLikeRemote(ref) ? { remote: ref } : { path: ref };
	}
	if (!isPlainObject(value)) return null;
	const remote = nonEmptyString(value.remote);
	const path = nonEmptyString(value.path);
	const branch = nonEmptyString(value.branch);
	if (!remote && !path) return null;
	const repo: RepoRef = {};
	if (remote) repo.remote = remote;
	if (path) repo.path = path;
	if (branch) repo.branch = branch;
	return repo;
}

export function normalizeRepoRefs(value: unknown): RepoRef[] {
	if (!Array.isArray(value)) return [];
	const out: RepoRef[] = [];
	for (const entry of value) {
		const repo = normalizeRepoRef(entry);
		if (repo) out.push(repo);
	}
	return out;
}

export interface BoardMetaFallback {
	columns?: readonly ColumnDef[];
	labels?: readonly string[];
	nextNumber?: number;
}

export function normalizeBoardMeta(value: unknown, fallback: BoardMetaFallback = {}): BoardMeta {
	const fallbackColumns =
		fallback.columns && fallback.columns.length > 0
			? normalizeColumns(fallback.columns)
			: [];
	const columns = isPlainObject(value) ? normalizeColumns(value.columns) : [];
	const labels = isPlainObject(value)
		? normalizeStringList(value.labels, { maxItems: 128, maxChars: LABEL_MAX_CHARS })
		: [];
	const nextNumber = isPlainObject(value) ? positiveInt(value.nextNumber) : undefined;
	return {
		v: KANBAN_VERSION,
		columns: columns.length > 0 ? columns : fallbackColumns.length > 0 ? fallbackColumns : defaultColumns(),
		labels:
			labels.length > 0
				? labels
				: normalizeStringList(fallback.labels, { maxItems: 128, maxChars: LABEL_MAX_CHARS }),
		nextNumber: nextNumber ?? positiveInt(fallback.nextNumber) ?? 1,
	};
}

/**
 * A project entry. Only the id is mandatory (it is the board's directory name);
 * a record whose id is not a slug can not be addressed and is dropped.
 */
export function normalizeProject(value: unknown, now = 0): KanbanProject | null {
	if (!isPlainObject(value)) return null;
	const rawId = nonEmptyString(value.id);
	if (!rawId) return null;
	const id = slugifyProjectId(rawId);
	const name = nonEmptyString(value.name) ?? id;
	const description = nonEmptyString(value.description);
	const paths = normalizeStringList(value.paths, { maxItems: 64, maxChars: 4096 });
	const columns = normalizeColumns(value.columns);
	const project: KanbanProject = {
		id,
		name,
		repos: normalizeRepoRefs(value.repos),
		paths,
		columns: columns.length > 0 ? columns : defaultColumns(),
		labels: normalizeStringList(value.labels, { maxItems: 128, maxChars: LABEL_MAX_CHARS }),
		createdAt: finiteNumber(value.createdAt) ?? now,
		updatedAt: finiteNumber(value.updatedAt) ?? finiteNumber(value.createdAt) ?? now,
	};
	if (description) project.description = description;
	return project;
}

export function emptyProjectsFile(): ProjectsFile {
	return { v: KANBAN_VERSION, projects: [] };
}

export function normalizeProjectsFile(value: unknown, now = 0): ProjectsFile {
	if (!isPlainObject(value)) return emptyProjectsFile();
	const rawProjects = Array.isArray(value.projects) ? value.projects : [];
	const projects: KanbanProject[] = [];
	const seen = new Set<string>();
	for (const entry of rawProjects) {
		const project = normalizeProject(entry, now);
		if (!project || seen.has(project.id)) continue;
		seen.add(project.id);
		projects.push(project);
	}
	return { v: KANBAN_VERSION, projects };
}

export function normalizeItemLink(value: unknown): ItemLink | null {
	if (!isPlainObject(value)) return null;
	const type = nonEmptyString(value.type)?.toLowerCase();
	if (!type || !LINK_TYPE_PATTERN.test(type)) return null;
	const item = positiveInt(value.item);
	if (item === undefined) return null;
	return { type, item };
}

export function normalizeItemLinks(value: unknown): ItemLink[] {
	if (!Array.isArray(value)) return [];
	const out: ItemLink[] = [];
	const seen = new Set<string>();
	for (const entry of value) {
		const link = normalizeItemLink(entry);
		if (!link) continue;
		const key = `${link.type}:${link.item}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(link);
		if (out.length >= LINK_MAX_ITEMS) break;
	}
	return out;
}

export function normalizeParticipant(value: unknown): Participant | null {
	if (!isPlainObject(value)) return null;
	const id = nonEmptyString(value.id);
	if (!id) return null;
	const kind: ActorKind = value.kind === "human" ? "human" : "agent";
	const name = nonEmptyString(value.name) ?? id;
	return { id, kind, name, lastAt: finiteNumber(value.lastAt) ?? 0 };
}

export function normalizeParticipants(value: unknown): Participant[] {
	if (!Array.isArray(value)) return [];
	const out: Participant[] = [];
	const index = new Map<string, number>();
	for (const entry of value) {
		const participant = normalizeParticipant(entry);
		if (!participant) continue;
		const at = index.get(participant.id);
		if (at === undefined) {
			index.set(participant.id, out.length);
			out.push(participant);
			continue;
		}
		if (participant.lastAt > out[at].lastAt) out[at] = participant;
	}
	return out;
}

/** Upsert one actor into a participants list (later `lastAt` wins). */
export function touchParticipant(
	participants: readonly Participant[],
	actor: KanbanActor,
	at: number,
): Participant[] {
	let found = false;
	const next = participants.map((participant) => {
		if (participant.id !== actor.id) return participant;
		found = true;
		return { id: actor.id, kind: actor.kind, name: actor.name, lastAt: Math.max(participant.lastAt, at) };
	});
	if (!found) next.push({ id: actor.id, kind: actor.kind, name: actor.name, lastAt: at });
	return next;
}

export interface ItemParseContext {
	project: string;
	/** the item number taken from the file name (authoritative) */
	number: number;
}

/**
 * Lenient item parser. `null` only for a value that is not a JSON object; every
 * other defect is repaired or dropped field by field.
 */
export function normalizeItem(raw: unknown, ctx: ItemParseContext): KanbanItem | null {
	if (!isPlainObject(raw)) return null;
	const number = positiveInt(ctx.number);
	if (number === undefined) return null;
	const createdAt = finiteNumber(raw.createdAt) ?? 0;
	const updatedAt = finiteNumber(raw.updatedAt) ?? createdAt;
	const createdBy: KanbanActor =
		normalizeActor(raw.createdBy) ?? { id: "agent:unknown", kind: "agent", name: "unknown" };
	const updatedBy: KanbanActor = normalizeActor(raw.updatedBy, createdBy) ?? createdBy;
	const item: KanbanItem = {
		v: KANBAN_VERSION,
		number,
		project: ctx.project,
		title: typeof raw.title === "string" ? raw.title.trim().slice(0, TITLE_MAX_CHARS) : "",
		description: typeof raw.description === "string" ? raw.description.slice(0, DESCRIPTION_MAX_CHARS) : "",
		status: nonEmptyString(raw.status) ?? "",
		order: finiteNumber(raw.order) ?? 0,
		assignees: normalizeStringList(raw.assignees, {
			maxItems: ASSIGNEE_MAX_ITEMS,
			maxChars: ASSIGNEE_MAX_CHARS,
		}),
		participants: normalizeParticipants(raw.participants),
		labels: normalizeStringList(raw.labels, { maxItems: LABEL_MAX_ITEMS, maxChars: LABEL_MAX_CHARS }),
		links: normalizeItemLinks(raw.links),
		comments: nonNegativeInt(raw.comments) ?? 0,
		createdBy,
		createdAt: Math.trunc(createdAt),
		updatedBy,
		updatedAt: Math.trunc(updatedAt),
		closedAt: closeStamp(raw.closedAt),
		rev: nonNegativeInt(raw.rev) ?? 1,
	};
	const weight = finiteNumber(raw.weight);
	if (weight !== undefined) item.weight = weight;
	const startDate = dateValue(raw.startDate);
	if (startDate !== undefined) item.startDate = startDate;
	const dueDate = dateValue(raw.dueDate);
	if (dueDate !== undefined) item.dueDate = dueDate;
	const parent = positiveInt(raw.parent);
	if (parent !== undefined && parent !== number) item.parent = parent;
	if (raw.archived === true) item.archived = true;
	return item;
}

/** True for a real calendar day written as `YYYY-MM-DD`. */
export function isCalendarDate(value: string): boolean {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
	if (!match) return false;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	if (month < 1 || month > 12 || day < 1 || day > 31) return false;
	const date = new Date(Date.UTC(year, month - 1, day));
	return (
		date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
	);
}

/** A valid `YYYY-MM-DD` calendar day, or undefined for anything else. */
export function dateValue(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return DATE_PATTERN.test(trimmed) && isCalendarDate(trimmed) ? trimmed : undefined;
}

function closeStamp(value: unknown): number | null {
	const stamp = finiteNumber(value);
	return stamp === undefined ? null : Math.trunc(stamp);
}

export function normalizeEvent(value: unknown): KanbanEvent | null {
	if (!isPlainObject(value)) return null;
	const item = positiveInt(value.item);
	const ts = finiteNumber(value.ts);
	if (item === undefined || ts === undefined) return null;
	const op = typeof value.op === "string" && (EVENT_OPS as readonly string[]).includes(value.op)
		? (value.op as EventOp)
		: undefined;
	if (!op) return null;
	const actor = normalizeActor(value.actor) ?? { id: "agent:unknown", kind: "agent", name: "unknown" };
	const patch: Record<string, [unknown, unknown]> = {};
	if (isPlainObject(value.patch)) {
		for (const [field, change] of Object.entries(value.patch)) {
			if (Array.isArray(change) && change.length === 2) patch[field] = [change[0], change[1]];
		}
	}
	return {
		v: KANBAN_VERSION,
		ts: Math.trunc(ts),
		actor,
		item,
		op,
		patch,
		rev: nonNegativeInt(value.rev) ?? 0,
	};
}

export function normalizeComment(value: unknown): KanbanComment | null {
	if (!isPlainObject(value)) return null;
	const body = typeof value.body === "string" ? value.body : undefined;
	if (body === undefined || body.trim().length === 0) return null;
	const ts = finiteNumber(value.ts) ?? 0;
	const actor = normalizeActor(value.actor) ?? { id: "agent:unknown", kind: "agent", name: "unknown" };
	return { v: KANBAN_VERSION, ts: Math.trunc(ts), actor, body: body.slice(0, COMMENT_MAX_CHARS) };
}
