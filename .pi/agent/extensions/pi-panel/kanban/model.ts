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

/** Bucket id used when an item matches no list of its board. */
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
	/** the board's done column (kept for old readers; `board.lists` and `state::done` decide the board) */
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
	/** @deprecated the board's columns now live in `board.lists`; kept for old readers */
	columns: ColumnDef[];
	/** board lists (label lists + Open/Closed toggles) — the authoritative column config */
	board: BoardConfig;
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
	/** set by the board migration (`migrate.ts`); absent on a never-migrated board */
	migratedAt?: number;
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
	/**
	 * when the item was closed (moved to the Closed list), cleared again by a
	 * reopen — NOT the time it entered `state::done`: a state change never touches it
	 */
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

// ---------------------------------------------------------------------------
// Scoped labels (`state::doing`, `priority::high`) and board lists
// ---------------------------------------------------------------------------

/**
 * The label scope the built-in seed labels use. An item's state is nothing but
 * one of these labels: every `state::*` label behaves like any other scoped
 * label (mutually exclusive within its scope), there is no separate field.
 */
export const STATE_SCOPE = "state";
/** The four built-in state labels, seeded into every project's label pool. */
export const STATE_LABELS = ["state::todo", "state::doing", "state::idea", "state::done"] as const;
/** The `state::*` label the board migration backfills onto an item with none. */
export const DEFAULT_STATE = "todo";
/**
 * The legacy `columns[]` id `planning` maps onto the `state::idea` list. Private
 * and used by `boardConfigFromColumns` only: the label model itself knows no
 * state aliases (the v3 migration carries its own copy for old `status` values).
 */
const LEGACY_COLUMN_ALIASES: Record<string, string> = { planning: "idea" };

/** The two implicit board lists that are not backed by a label. */
export const OPEN_LIST_ID = "open";
export const CLOSED_LIST_ID = "closed";

function splitScopedLabel(label: string): { scope: string; name: string } | undefined {
	const value = typeof label === "string" ? label.trim() : "";
	const at = value.indexOf("::");
	if (at < 0) return undefined;
	const scope = value.slice(0, at).trim();
	const name = value.slice(at + 2).trim();
	if (scope.length === 0 || name.length === 0) return undefined;
	return { scope, name };
}

/** `"state::doing"` → `"state"`; undefined for an unscoped label. */
export function labelScope(label: string): string | undefined {
	return splitScopedLabel(label)?.scope;
}

/** `"state::doing"` → `"doing"`; an unscoped label is returned as is. */
export function labelName(label: string): string {
	const value = typeof label === "string" ? label.trim() : "";
	const parts = splitScopedLabel(value);
	return parts ? parts.name : value;
}

export function isScopedLabel(label: string): boolean {
	return splitScopedLabel(label) !== undefined;
}

/**
 * Scoped label canonicalisation primitives.
 */
function canonicalScopeParts(parts: { scope: string; name: string }): string {
	return `${parts.scope.toLowerCase()}::${parts.name.toLowerCase()}`;
}

/**
 * Canonical spelling of a scoped label string: `state::Doing` → `state::doing`,
 * `Priority::High` → `priority::high`. An unscoped (or empty) label is returned
 * trimmed and otherwise untouched.
 */
export function canonicalScopedLabel(label: string): string {
	const value = (typeof label === "string" ? label : "").trim();
	const parts = splitScopedLabel(value);
	return parts ? canonicalScopeParts(parts) : value;
}

/**
 * `"doing"` → `"state::doing"`; a label that already carries a scope is
 * canonicalised (`state::Doing` → `state::doing`; `Priority::High` →
 * `priority::high`).
 */
export function stateLabel(name: string): string {
	const value = (typeof name === "string" ? name : "").trim();
	if (value.length === 0) return "";
	const parts = splitScopedLabel(value);
	if (parts) return canonicalScopeParts(parts);
	return `${STATE_SCOPE}::${value.toLowerCase()}`;
}

/**
 * A state name from loose input: trimmed, lowercased and `state::` stripped. A
 * scoped label of ANOTHER scope is not a state name (`priority::high` →
 * undefined).
 */
export function normalizeStateName(value: string): string | undefined {
	const raw = (typeof value === "string" ? value : "").trim().toLowerCase();
	if (raw.length === 0) return undefined;
	let name = raw;
	const at = raw.indexOf("::");
	if (at >= 0) {
		const scope = raw.slice(0, at).trim();
		if (scope !== STATE_SCOPE) return undefined;
		name = raw.slice(at + 2).trim();
	}
	if (name.length === 0) return undefined;
	return name;
}

/**
 * Add `next` and drop every other label of the same scope (scoped labels are
 * mutually exclusive; the scope is compared case-insensitively). A scoped label
 * is stored in its canonical lowercase form (`state::Doing` → `state::doing`,
 * `Priority::High` → `priority::high`). Idempotent: the same call twice yields
 * the same list. An unscoped `next` is simply appended when missing.
 */
export function withScopedLabel(labels: readonly string[], next: string): string[] {
	const raw = typeof next === "string" ? next.trim() : "";
	if (raw.length === 0) return [...labels];
	const parts = splitScopedLabel(raw);
	if (!parts) {
		return labels.includes(raw) ? [...labels] : [...labels, raw];
	}
	const scope = parts.scope.toLowerCase();
	const value = canonicalScopeParts(parts);
	const out: string[] = [];
	let placed = false;
	for (const label of labels) {
		if (labelScope(label)?.toLowerCase() !== scope) {
			out.push(label);
			continue;
		}
		if (!placed) {
			out.push(value);
			placed = true;
		}
	}
	if (!placed) out.push(value);
	return out;
}

/** Every label of `scope` removed (an unscoped/empty scope is a no-op). */
export function withoutScopedLabel(labels: readonly string[], scope: string): string[] {
	const wanted = typeof scope === "string" ? scope.trim().toLowerCase() : "";
	if (wanted.length === 0) return [...labels];
	return labels.filter((label) => labelScope(label)?.toLowerCase() !== wanted);
}

/** True for a label that names a state (full name or its short state name). */
export function isStateLabel(label: string): boolean {
	return labelScope(label)?.toLowerCase() === STATE_SCOPE;
}

/**
 * Keep exactly the LAST label of every scope (`state::todo`, `state::doing` →
 * `state::doing`; `priority::low`, `priority::high` → `priority::high`); unscoped
 * labels are kept as they are. Every scoped label is written in its canonical
 * lowercase form (`state::Doing` → `state::doing`, `Priority::High` →
 * `priority::high`).
 *
 * Applied on the write path (`store` patches) AND on the read path
 * (`normalizeItem`), so an item file edited by hand to carry two labels of one
 * scope still normalises into one card in one list.
 */
export function dedupeScopedLabels(labels: readonly string[]): string[] {
	const lastByScope = new Map<string, string>();
	for (const label of labels) {
		const scope = labelScope(label);
		if (scope !== undefined) lastByScope.set(scope.toLowerCase(), label);
	}
	const out: string[] = [];
	const emitted = new Set<string>();
	for (const label of labels) {
		const scope = labelScope(label);
		if (scope === undefined) {
			out.push(label);
			continue;
		}
		const key = scope.toLowerCase();
		if (emitted.has(key)) continue;
		if (lastByScope.get(key) !== label) continue;
		emitted.add(key);
		out.push(canonicalScopedLabel(label));
	}
	return out;
}

export type BoardListKind = "label" | "open" | "closed";

export interface BoardList {
	/** list id: `state-doing` | `open` | `closed` | `priority-high` */
	id: string;
	kind: BoardListKind;
	/** label full name (`state::doing`); only for `kind === "label"` */
	label?: string;
	/** derived display name (`Doing`, `Open`, `Closed`) — never persisted */
	name: string;
}

export interface BoardConfig {
	/** the label-backed lists, in board order (Open/Closed are implicit) */
	lists: BoardList[];
	/** render the Open list (leftmost): every non-archived item */
	showOpenList: boolean;
	/** render the Closed list (rightmost): every archived item */
	showClosedList: boolean;
	/** stamped by the board migration; absent on a never-migrated project */
	migratedAt?: number;
}

/** Board order of the four built-in state list labels. */
const DEFAULT_BOARD_LIST_LABELS: readonly string[] = [
	"state::doing",
	"state::todo",
	"state::idea",
	"state::done",
];

function openList(): BoardList {
	return { id: OPEN_LIST_ID, kind: "open", name: "Open" };
}

function closedList(): BoardList {
	return { id: CLOSED_LIST_ID, kind: "closed", name: "Closed" };
}

/**
 * List id for a label: `state::doing` → `state-doing`. `open`/`closed` are
 * reserved (and `taken` holds the ids already handed out); a collision appends
 * `-2`, `-3`, …
 */
export function listIdForLabel(label: string, taken?: Iterable<string>): string {
	const raw = (typeof label === "string" ? label : "").trim().toLowerCase();
	const slug = raw
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 32)
		.replace(/-+$/g, "");
	const base = slug.length > 0 ? slug : "list";
	const used = new Set<string>([OPEN_LIST_ID, CLOSED_LIST_ID]);
	for (const id of taken ?? []) used.add(id);
	if (!used.has(base)) return base;
	for (let suffix = 2; suffix < 1000; suffix += 1) {
		const trimmed = base.slice(0, Math.max(1, 40 - String(suffix).length - 1)).replace(/-+$/g, "");
		const candidate = `${trimmed}-${suffix}`;
		if (!used.has(candidate)) return candidate;
	}
	return `${base.slice(0, 24)}-${Date.now().toString(36)}`;
}

/** Display name of a list: the label's short name capitalised, `Open` / `Closed`. */
export function listName(list: Pick<BoardList, "kind" | "label">): string {
	if (list.kind === "open") return "Open";
	if (list.kind === "closed") return "Closed";
	const name = labelName(list.label ?? "");
	if (name.length === 0) return "List";
	return name.charAt(0).toUpperCase() + name.slice(1);
}

function labelBoardList(label: string, taken?: Iterable<string>, id?: string): BoardList {
	const value = label.trim();
	return {
		id: id ?? listIdForLabel(value, taken),
		kind: "label",
		label: value,
		name: listName({ kind: "label", label: value }),
	};
}

/** Label lists for `labels`, in order, de-duplicated by label with unique ids. */
function buildLabelLists(labels: readonly string[]): BoardList[] {
	const taken = new Set<string>();
	const seen = new Set<string>();
	const out: BoardList[] = [];
	for (const raw of labels) {
		const label = (typeof raw === "string" ? raw : "").trim();
		if (label.length === 0 || label.length > LABEL_MAX_CHARS) continue;
		if (seen.has(label)) continue;
		seen.add(label);
		const list = labelBoardList(label, taken);
		taken.add(list.id);
		out.push(list);
	}
	return out;
}

/** The default board: `Doing, Todo, Idea, Done` lists, Open shown, Closed hidden. */
export function defaultBoardConfig(): BoardConfig {
	return {
		lists: buildLabelLists(DEFAULT_BOARD_LIST_LABELS),
		showOpenList: true,
		showClosedList: false,
	};
}

/**
 * The board config a legacy `columns[]` declaration maps onto: one state label
 * list per column, in column order, duplicates merged. The legacy `planning`
 * column folds into `state::idea` — that mapping belongs to the deprecated
 * `columns[]` shape only (no state aliasing happens anywhere else any more).
 * Empty/invalid columns fall back to the default board.
 */
export function boardConfigFromColumns(columns: readonly ColumnDef[]): BoardConfig {
	const labels: string[] = [];
	for (const column of columns ?? []) {
		const source = nonEmptyString(column?.canonical) ?? nonEmptyString(column?.id);
		if (!source) continue;
		const name = normalizeStateName(source);
		if (!name) continue;
		labels.push(stateLabel(LEGACY_COLUMN_ALIASES[name] ?? name));
	}
	const lists = buildLabelLists(labels);
	if (lists.length === 0) return defaultBoardConfig();
	return { lists, showOpenList: true, showClosedList: false };
}

/** Lenient label-list parser: invalid entries are dropped one by one. */
function normalizeBoardLists(value: unknown): BoardList[] {
	if (!Array.isArray(value)) return [];
	const taken = new Set<string>();
	const seen = new Set<string>();
	const out: BoardList[] = [];
	for (const entry of value) {
		let label: string | undefined;
		let wantedId: string | undefined;
		if (typeof entry === "string") {
			label = nonEmptyString(entry);
		} else if (isPlainObject(entry)) {
			if (entry.kind !== undefined && entry.kind !== "label") continue;
			label = nonEmptyString(entry.label) ?? nonEmptyString(entry.id);
			wantedId = nonEmptyString(entry.id);
		}
		if (!label || label.length > LABEL_MAX_CHARS) continue;
		if (seen.has(label)) continue;
		seen.add(label);
		const id = wantedId && COLUMN_ID_PATTERN.test(wantedId) && !taken.has(wantedId) && wantedId !== OPEN_LIST_ID && wantedId !== CLOSED_LIST_ID
			? wantedId
			: undefined;
		const list = labelBoardList(label, taken, id);
		taken.add(list.id);
		out.push(list);
	}
	return out;
}

/**
 * Lenient board config parser. Missing/invalid fields fall back to `fallback`
 * (the default board when omitted), which makes this the merge used by partial
 * `board` patches too.
 */
export function normalizeBoardConfig(value: unknown, fallback?: BoardConfig): BoardConfig {
	const base = fallback ?? defaultBoardConfig();
	if (!isPlainObject(value)) return cloneBoardConfig(base);
	// `lists` is the one field where an explicitly EMPTY array means something: a
	// board may have zero label lists (only Open/Closed, which is what GitLab
	// allows), so `lists: []` must stick instead of snapping back to the fallback
	// — that is what makes removing the last list work. An absent `lists` (or a
	// non-empty array without a single usable entry) still keeps the fallback's.
	const provided = Array.isArray(value.lists) ? normalizeBoardLists(value.lists) : [];
	const lists =
		Array.isArray(value.lists) && (provided.length > 0 || value.lists.length === 0)
			? provided
			: base.lists.map((list) => ({ ...list }));
	const config: BoardConfig = {
		lists,
		showOpenList: typeof value.showOpenList === "boolean" ? value.showOpenList : base.showOpenList,
		showClosedList: typeof value.showClosedList === "boolean" ? value.showClosedList : base.showClosedList,
	};
	const migratedAt = finiteNumber(value.migratedAt) ?? base.migratedAt;
	if (migratedAt !== undefined) config.migratedAt = Math.trunc(migratedAt);
	return config;
}

function cloneBoardConfig(config: BoardConfig): BoardConfig {
	const out: BoardConfig = {
		lists: (config.lists ?? []).map((list) => ({ ...list })),
		showOpenList: config.showOpenList !== false,
		showClosedList: config.showClosedList === true,
	};
	if (config.migratedAt !== undefined) out.migratedAt = config.migratedAt;
	return out;
}

/** The persisted shape of a board config: `{lists: [{id, kind, label}], showOpenList, showClosedList, migratedAt?}`. */
export function serializeBoardConfig(config: BoardConfig): Record<string, unknown> {
	const out: Record<string, unknown> = {
		lists: (config?.lists ?? [])
			.filter((list) => list.kind === "label")
			.map((list) => {
				const entry: Record<string, unknown> = { id: list.id, kind: "label" };
				if (list.label !== undefined) entry.label = list.label;
				return entry;
			}),
		showOpenList: config?.showOpenList !== false,
		showClosedList: config?.showClosedList === true,
	};
	if (config?.migratedAt !== undefined) out.migratedAt = config.migratedAt;
	return out;
}

/** The lists rendered for a board, in order: `[Open] + label lists + [Closed]`. */
export function visibleLists(
	config: BoardConfig,
	override?: { showOpenList?: boolean; showClosedList?: boolean },
): BoardList[] {
	const showOpen = override?.showOpenList ?? config?.showOpenList ?? true;
	const showClosed = override?.showClosedList ?? config?.showClosedList ?? false;
	const out: BoardList[] = [];
	if (showOpen) out.push(openList());
	for (const list of config?.lists ?? []) {
		if (list.kind !== "label") continue;
		out.push({ ...list, name: list.name ?? listName(list) });
	}
	if (showClosed) out.push(closedList());
	return out;
}

/**
 * Resolve one list by id (`state-doing`), label full name (`state::doing`) or
 * short label name (`doing`). `open` and `closed` always resolve, whether or not
 * the board shows them.
 */
export function listForId(
	config: BoardConfig | readonly BoardList[] | null | undefined,
	id: string,
): BoardList | undefined {
	const wanted = typeof id === "string" ? id.trim() : "";
	if (wanted.length === 0) return undefined;
	const lists: readonly BoardList[] = Array.isArray(config)
		? config
		: ((config as BoardConfig | null | undefined)?.lists ?? []);
	const candidates: BoardList[] = [openList(), ...lists.filter((list) => list.kind === "label"), closedList()];
	const needle = wanted.toLowerCase();
	for (const list of candidates) {
		const name = list.name ?? listName(list);
		if (list.id === wanted || list.id.toLowerCase() === needle) return { ...list, name };
		if (list.kind !== "label" || list.label === undefined) continue;
		if (list.label === wanted || list.label.toLowerCase() === needle) return { ...list, name };
		if (labelName(list.label).toLowerCase() === needle) return { ...list, name };
	}
	return undefined;
}

/** The label lists of a project's board (empty for an unknown project). */
export function boardListsFor(project: KanbanProject | null | undefined): BoardList[] {
	const lists = project?.board?.lists ?? [];
	return lists
		.filter((list) => list.kind === "label")
		.map((list) => ({ ...list, name: list.name ?? listName(list) }));
}

/**
 * Whether an item belongs in a list: Open = every non-archived item, Closed =
 * every archived item, a label list = the items carrying that label. Labels are
 * compared case-insensitively, so a hand-written `state::Done` still lands in a
 * `state::done` list. An item can be in several lists at once (Open + its label
 * lists).
 */
export function itemInList(
	item: Pick<KanbanItem, "labels" | "archived">,
	list: BoardList,
): boolean {
	if (list.kind === "open") return item.archived !== true;
	if (list.kind === "closed") return item.archived === true;
	const label = (list.label ?? "").trim();
	if (label.length === 0) return false;
	const needle = label.toLowerCase();
	return (item.labels ?? []).some(
		(entry) => typeof entry === "string" && entry.trim().toLowerCase() === needle,
	);
}

/**
 * The labels an item has after it is moved into `target`: a label list applies
 * its label (same-scope exclusivity for scoped labels), Open/Closed leave the
 * labels alone.
 */
export function listMoveLabels(labels: readonly string[], target: BoardList): string[] {
	if (target.kind !== "label") return [...labels];
	return withScopedLabel(labels, target.label ?? "");
}

/**
 * Does `wanted` select these labels? Either the full label is present, or
 * `wanted` is the short name of one of them — `doing` matches `state::doing`,
 * `high` matches `priority::high` (compared case-insensitively).
 */
export function labelMatches(labels: readonly string[], wanted: string): boolean {
	const value = (typeof wanted === "string" ? wanted : "").trim();
	if (value.length === 0) return false;
	const needle = value.toLowerCase();
	for (const label of labels ?? []) {
		const entry = typeof label === "string" ? label.trim() : "";
		if (entry.length === 0) continue;
		if (entry === value) return true;
		if (entry.toLowerCase() === needle) return true;
		if (labelName(entry).toLowerCase() === needle) return true;
	}
	return false;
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
	const meta: BoardMeta = {
		v: Math.max(KANBAN_VERSION, isPlainObject(value) ? nonNegativeInt(value.v) ?? 0 : 0),
		columns: columns.length > 0 ? columns : fallbackColumns.length > 0 ? fallbackColumns : defaultColumns(),
		labels:
			labels.length > 0
				? labels
				: normalizeStringList(fallback.labels, { maxItems: 128, maxChars: LABEL_MAX_CHARS }),
		nextNumber: nextNumber ?? positiveInt(fallback.nextNumber) ?? 1,
	};
	const migratedAt = isPlainObject(value) ? finiteNumber(value.migratedAt) : undefined;
	if (migratedAt !== undefined) meta.migratedAt = Math.trunc(migratedAt);
	return meta;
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
	const resolved = columns.length > 0 ? columns : defaultColumns();
	const project: KanbanProject = {
		id,
		name,
		repos: normalizeRepoRefs(value.repos),
		paths,
		columns: resolved,
		// a project written before board lists existed derives them from its columns
		board: value.board === undefined ? boardConfigFromColumns(resolved) : normalizeBoardConfig(value.board),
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
		order: finiteNumber(raw.order) ?? 0,
		assignees: normalizeStringList(raw.assignees, {
			maxItems: ASSIGNEE_MAX_ITEMS,
			maxChars: ASSIGNEE_MAX_CHARS,
		}),
		participants: normalizeParticipants(raw.participants),
		// scoped labels are mutually exclusive: a hand-edited file carrying two
		// `state::*` labels normalises to the last one, exactly like a write does
		labels: dedupeScopedLabels(
			normalizeStringList(raw.labels, { maxItems: LABEL_MAX_ITEMS, maxChars: LABEL_MAX_CHARS }),
		),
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
