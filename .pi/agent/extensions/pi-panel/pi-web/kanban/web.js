import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
// pi-web/kanban/ui.ts
/**
* pi-panel.kanban — browser-safe pure model for the web facet.
*
* Everything here is imported by `web.tsx` (bundled into `web.js` and run in
* the browser) AND by `node --test`, so it must stay free of Node and DOM
* imports. It carries:
*   - the wire types the server facet returns (`board` / `item` payloads);
*   - the scoped-label / board-list helpers used to render the board (lists,
*     state labels, drop plans) — mirrors of the pure functions in
*     `kanban/model.ts`;
*   - the column/order math used for drag-and-drop drops (the store owns the
*     real re-spacing, this only picks a float `order` for the drop point);
*   - due-date state, relative time formatting, the item form <-> patch diff
*     and the event-line summary shown in the detail drawer.
*
* `ORDER_STEP` / `DEFAULT_COLUMNS` / `DEFAULT_STATE_LABELS` /
* `DEFAULT_BOARD_LISTS` mirror `kanban/model.ts` (that module imports
* `node:os`, so the browser bundle can not import it); `ui.test.ts` keeps the
* two in sync.
*/
/** Contribution id of the `main` view (replaces the session window); `sidebar.actions` toggles it. */
const KANBAN_PANEL_ID = "pi-panel.kanban";
/** Must match `ORDER_STEP` in `kanban/model.ts`. */
const ORDER_STEP = 1048576;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Must match `defaultColumns()` in `kanban/model.ts`. @deprecated since the
* board renders lists; kept for legacy `columns` payloads and their tests. */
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
const STATE_SCOPE = "state";
/** Must match `STATE_LABELS` in `kanban/model.ts`: the four built-in state labels. */
const DEFAULT_STATE_LABELS = [
	"state::todo",
	"state::doing",
	"state::idea",
	"state::done"
];
/** State a new item lands in when the caller names none. */
const DEFAULT_STATE = "todo";
/** Legacy `status` spellings that fold into a state (read-only compatibility). */
const LEGACY_STATE_ALIASES = { planning: "idea" };
/** The two implicit lists that are not backed by a label. */
const OPEN_LIST_ID = "open";
const CLOSED_LIST_ID = "closed";
const OPEN_LIST = {
	id: OPEN_LIST_ID,
	kind: "open",
	name: "Open"
};
const CLOSED_LIST = {
	id: CLOSED_LIST_ID,
	kind: "closed",
	name: "Closed"
};
/** The default List Options: Open shown, Closed hidden (GitLab's defaults). */
const DEFAULT_LIST_OPTIONS = {
	showOpenList: true,
	showClosedList: false
};
/** The List Options a board payload carries (`board.listOptions`, else the
* top-level mirror the `board` RPC also sends). */
function listOptionsOf(payload) {
	return payload?.board?.listOptions ?? payload?.listOptions ?? { ...DEFAULT_LIST_OPTIONS };
}
function labelScope(label) {
	const value = typeof label === "string" ? label.trim() : "";
	const at = value.indexOf("::");
	if (at < 0) return void 0;
	const scope = value.slice(0, at).trim();
	const name = value.slice(at + 2).trim();
	if (scope.length === 0 || name.length === 0) return void 0;
	return scope;
}
/** `"state::doing"` → `"doing"`; an unscoped label is returned as is. */
function labelName(label) {
	const value = typeof label === "string" ? label.trim() : "";
	const at = value.indexOf("::");
	if (at < 0) return value;
	const scope = value.slice(0, at).trim();
	const name = value.slice(at + 2).trim();
	return scope.length === 0 || name.length === 0 ? value : name;
}
function isScopedLabel(label) {
	return labelScope(label) !== void 0;
}
function isStateLabel(label) {
	return labelScope(label)?.toLowerCase() === STATE_SCOPE;
}
/** `"doing"` → `"state::doing"`; the value is lowercased like the kernel's
* `stateLabel`, and a label already carrying the state scope is normalised to it. */
function stateLabel(name) {
	const value = (typeof name === "string" ? name : "").trim();
	if (value.length === 0) return "";
	const scope = labelScope(value);
	if (scope !== void 0) return scope.toLowerCase() === "state" ? `${STATE_SCOPE}::${labelName(value).toLowerCase()}` : value;
	return `${STATE_SCOPE}::${value.toLowerCase()}`;
}
/** Loose state name: trimmed, lowercased, `state::` stripped, legacy aliases applied. */
function normalizeStateName(value) {
	const raw = (typeof value === "string" ? value : "").trim().toLowerCase();
	if (raw.length === 0) return void 0;
	let name = raw;
	const at = raw.indexOf("::");
	if (at >= 0) {
		if (raw.slice(0, at).trim() !== "state") return void 0;
		name = raw.slice(at + 2).trim();
	}
	if (name.length === 0) return void 0;
	return LEGACY_STATE_ALIASES[name] ?? name;
}
/**
* Add `next` and drop every other label of the same scope (scoped labels are
* mutually exclusive; the scope is compared case-insensitively). A `state::*`
* label is stored in its canonical lowercase form (`state::Doing` →
* `state::doing`), other scopes keep the spelling they were given. Idempotent:
* the same call twice yields the same list. An unscoped `next` is simply
* appended when missing. Mirrors `withScopedLabel` in `kanban/model.ts`.
*/
function withScopedLabel(labels, next) {
	const raw = typeof next === "string" ? next.trim() : "";
	if (raw.length === 0) return [...labels];
	const scope = labelScope(raw)?.toLowerCase();
	if (scope === void 0) return labels.includes(raw) ? [...labels] : [...labels, raw];
	const value = scope === "state" ? stateLabel(raw) : raw;
	const out = [];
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
/**
* The state an item's labels name: the first `state::*` label's short name
* (lowercased, so a hand-written `state::Doing` still reads as `doing`; an
* explicit `state::planning` stays `planning` because the legacy alias is NOT
* applied here), else the legacy `fallbackStatus` (aliases applied), else `""`.
* Mirrors `statusOfLabels` in `kanban/model.ts`.
*/
function statusOfLabels(labels, fallbackStatus) {
	for (const label of labels ?? []) {
		const value = typeof label === "string" ? label : "";
		if (!isStateLabel(value)) continue;
		return labelName(value).toLowerCase();
	}
	return normalizeStateName(typeof fallbackStatus === "string" ? fallbackStatus : "") ?? "";
}
/** The state of an item: the `state::*` label first, legacy `status` as fallback. */
function statusOfItem(item) {
	return statusOfLabels(item.labels ?? [], item.status);
}
/** Display name of a list: the label's short name capitalised, `Open` / `Closed`. */
function listName(list) {
	if (list.kind === "open") return "Open";
	if (list.kind === "closed") return "Closed";
	const name = labelName(list.label ?? "");
	if (name.length === 0) return "List";
	return name.charAt(0).toUpperCase() + name.slice(1);
}
/**
* Resolve one list by id (`state-doing`), label (`state::doing`), short name
* (`doing`) or state alias (`planning` → the idea list). `open`/`closed` always
* resolve, whether or not the board shows them.
*/
function listForId(lists, id) {
	const wanted = typeof id === "string" ? id.trim() : "";
	if (wanted.length === 0) return void 0;
	const candidates = [
		{ ...OPEN_LIST },
		...(lists ?? []).filter((list) => list.kind === "label").map((list) => ({
			...list,
			name: list.name ?? listName(list)
		})),
		{ ...CLOSED_LIST }
	];
	const needle = wanted.toLowerCase();
	const wantedState = normalizeStateName(wanted);
	for (const list of candidates) {
		if (list.id === wanted || list.id.toLowerCase() === needle) return list;
		if (list.kind !== "label" || list.label === void 0) continue;
		if (list.label === wanted || list.label.toLowerCase() === needle) return list;
		if (labelName(list.label).toLowerCase() === needle) return list;
		if (wantedState !== void 0 && isStateLabel(list.label) && wantedState === normalizeStateName(labelName(list.label))) return list;
	}
}
/** The label lists of a project's board (empty for an unknown project). */
function projectBoardLists(project) {
	return (project?.board?.lists ?? []).filter((list) => list.kind === "label").map((list) => ({
		...list,
		name: list.name ?? listName(list)
	}));
}
/** Whether an item belongs in a list (Open = not archived, Closed = archived, label = carries it). */
function itemInList(item, list) {
	if (list.kind === "open") return item.archived !== true;
	if (list.kind === "closed") return item.archived === true;
	const label = (list.label ?? "").trim();
	if (label.length === 0) return false;
	if ((item.labels ?? []).includes(label)) return true;
	if (isStateLabel(label)) return stateLabel(statusOfItem(item)).toLowerCase() === label.toLowerCase();
	return false;
}
/** The labels an item has after being moved into `target`: a label list applies
* its label (same-scope exclusivity), Open/Closed leave the labels alone. */
function listMoveLabels(labels, target) {
	if (target.kind !== "label") return [...labels];
	return withScopedLabel(labels, target.label ?? "");
}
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
function sameLabelSet(a, b) {
	return a.length === b.length && a.every((entry) => b.includes(entry));
}
/**
* Turn a drop onto a board LIST into the `move` call to send: the list decides
* the labels (a state list replaces the state label of its scope and reopens a
* closed item) or the archive state (Open reopens, Closed closes), and the
* drop index picks the float `order` inside the target list.
*
* Project view: a real insertion — the order is computed from the target
* column's cards without the dragged one, so intra-list drops work.
* Global view: cards of several boards share a column, so their `order` values
* are unrelated; a drop only changes the list and the item goes to the tail of
* its own project's list (`order` omitted).
*/
function planListMove(args) {
	const target = args.targetList;
	if (target.kind === "label" && (target.label ?? "").trim().length === 0) return {
		ok: false,
		error: "the target list names no label"
	};
	const currentLabels = [...args.item.labels ?? []];
	const nextLabels = listMoveLabels(currentLabels, target);
	const labelsChanged = !sameLabelSet(nextLabels, currentLabels);
	const isArchived = args.item.archived === true;
	const stateList = target.kind === "label" && isStateLabel(target.label ?? "");
	const wantArchived = target.kind === "closed" ? true : (target.kind === "open" || stateList) && isArchived ? false : void 0;
	const archivedChanged = wantArchived !== void 0 && wantArchived !== isArchived;
	const order = args.scope === "all" ? void 0 : insertionOrder(sortByOrder(args.columnItems.filter((entry) => !(entry.project === args.item.project && entry.number === args.item.number))), args.index);
	const orderChanged = order !== void 0 && order !== args.item.order;
	if (!labelsChanged && !archivedChanged && !orderChanged) return {
		ok: true,
		...order === void 0 ? {} : { order },
		noop: true
	};
	const plan = {
		ok: true,
		noop: false
	};
	if (labelsChanged) plan.labels = nextLabels;
	if (archivedChanged) plan.archived = wantArchived;
	if (order !== void 0) plan.order = order;
	return plan;
}
/** What moving an item onto `targetListId` changes, or null when that list is unknown. */
function listDropPlan(lists, targetListId, item) {
	const target = listForId(lists, targetListId);
	if (target === void 0) return null;
	const currentLabels = [...item.labels ?? []];
	const nextLabels = listMoveLabels(currentLabels, target);
	const labelsChanged = !sameLabelSet(nextLabels, currentLabels);
	const isArchived = item.archived === true;
	const stateList = target.kind === "label" && isStateLabel(target.label ?? "");
	const wantArchived = target.kind === "closed" ? true : (target.kind === "open" || stateList) && isArchived ? false : void 0;
	const archivedChanged = wantArchived !== void 0 && wantArchived !== isArchived;
	if (!labelsChanged && !archivedChanged) return { noop: true };
	return {
		...labelsChanged ? { labels: nextLabels } : {},
		...archivedChanged ? { archived: wantArchived } : {},
		noop: false
	};
}
/**
* Where the drag insertion line goes inside a column's rendered cards: the
* index of the card the line is drawn *before*, or `keys.length` to append at
* the tail. `null` when the column is not the drop target.
* `dropIndex` counts the cards WITHOUT the dragged one (that is what
* `resolveDropTarget` measures), while the line is rendered into the list that
* still contains the dragged card — hence the skip.
*/
function dropLineIndex(input) {
	if (!input.isTarget) return null;
	const target = Math.max(0, Math.trunc(Number.isFinite(input.dropIndex) ? input.dropIndex : 0));
	let seen = 0;
	for (let index = 0; index < input.keys.length; index += 1) {
		if (input.keys[index] === input.draggedKey) continue;
		if (seen === target) return index;
		seen += 1;
	}
	return input.keys.length;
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
/**
* Must match `slugifyProjectId` in `kanban/model.ts` (that module imports
* `node:os`, so the browser bundle can not import it): the store slugifies an
* explicit project id, so the dialog can show what will actually be saved.
*/
function slugifyProjectId(value) {
	const slug = value.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
	return slug.length > 0 ? slug : "project";
}
const PROJECTS_TEXT_HINT = "one per line";
const PROJECTS_COLUMNS_HINT = "id | Name | canonical | done — one column per line";
function textLines(text) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (line.length === 0 || seen.has(line)) continue;
		seen.add(line);
		out.push(line);
	}
	return out;
}
function reposToText(repos) {
	return repos.map((repo) => repo.remote ?? repo.path ?? "").filter((value) => value.length > 0).join("\n");
}
/**
* One repo per line. The textarea only shows `remote ?? path`, so when the
* original list is given, a line that still matches it keeps its whole
* `{ remote, path, branch }` object: editing one entry never drops the fields
* the dialog does not display. A new or edited line stays plain text (the store
* normalises it).
*/
function reposFromText(text, base) {
	const byLine = /* @__PURE__ */ new Map();
	for (const repo of base ?? []) {
		const line = (repo.remote ?? repo.path ?? "").trim();
		if (line.length > 0 && !byLine.has(line)) byLine.set(line, repo);
	}
	return textLines(text).map((line) => byLine.get(line) ?? line);
}
function pathsToText(paths) {
	return paths.join("\n");
}
function pathsFromText(text) {
	return textLines(text);
}
function columnsToText(columns) {
	return columns.map((column) => [
		column.id,
		column.name,
		column.canonical,
		column.done ? "done" : "open"
	].join(" | ")).join("\n");
}
/**
* Parse `id | Name | canonical | done` lines (name/canonical default to the id,
* `done` defaults to `canonical === "done"`); blank lines and duplicate ids are
* dropped, and an empty list means "the defaults".
*/
function columnsFromText(text) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const line of text.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed.length === 0) continue;
		const parts = trimmed.split("|").map((part) => part.trim());
		const id = parts[0] ?? "";
		if (id.length === 0 || seen.has(id)) continue;
		seen.add(id);
		const name = parts[1] !== void 0 && parts[1].length > 0 ? parts[1] : id;
		const canonical = parts[2] !== void 0 && parts[2].length > 0 ? parts[2] : id;
		const flag = (parts[3] ?? "").toLowerCase();
		const done = flag.length === 0 ? canonical === "done" : flag === "done" || flag === "true" || flag === "yes" || flag === "1" || flag === "x";
		out.push({
			id,
			name,
			canonical,
			done
		});
	}
	return out;
}
function projectFormFromProject(project) {
	return {
		id: project?.id ?? "",
		name: project?.name ?? "",
		description: project?.description ?? "",
		repos: reposToText(project?.repos ?? []),
		paths: pathsToText(project?.paths ?? []),
		columns: columnsToText(project?.columns ?? [])
	};
}
/**
* Only the fields that actually differ — a save never stomps a concurrent edit.
* `baseRepos` is the project's current `repos` list: it lets an untouched repo
* line keep the `path`/`branch` the textarea does not show.
*/
function projectPatchFromForm(base, values, baseRepos) {
	const patch = {};
	if (values.name.trim() !== base.name.trim()) patch.name = values.name.trim();
	if (values.description.trim() !== base.description.trim()) {
		const text = values.description.trim();
		patch.description = text.length > 0 ? text : null;
	}
	const repoLines = reposFromText(values.repos);
	if (JSON.stringify(repoLines) !== JSON.stringify(reposFromText(base.repos))) patch.repos = reposFromText(values.repos, baseRepos);
	const paths = pathsFromText(values.paths);
	if (JSON.stringify(paths) !== JSON.stringify(pathsFromText(base.paths))) patch.paths = paths;
	const columns = columnsFromText(values.columns);
	if (JSON.stringify(columns) !== JSON.stringify(columnsFromText(base.columns))) patch.columns = columns;
	return patch;
}
function projectFormDirty(base, values) {
	return Object.keys(projectPatchFromForm(base, values)).length > 0;
}
/**
* Inline validation before the project form is sent (null = valid). The id is
* NOT restricted to a slug: the store slugifies whatever it is given
* (`"My Project"` → `my-project`), exactly like the tool, the CLI and the RPC —
* the dialog shows the slug the id will be saved under (`projectslugPreview`).
*/
function validateProjectForm(values, opts) {
	if (values.name.trim().length === 0) return "name is required";
	opts.isNew;
	return null;
}
/** The id a new project's explicit id will be stored under (`""` = none typed). */
function projectIdPreview(id) {
	const trimmed = id.trim();
	return trimmed.length === 0 ? "" : slugifyProjectId(trimmed);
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
/** Hash ring for columns that name no canonical column. */
const COLUMN_TONES = [
	"blue",
	"purple",
	"amber",
	"accent",
	"dim"
];
/** Hash ring for labels (`dim` is reserved for a blank label). */
const LABEL_TONES = [
	"accent",
	"blue",
	"amber",
	"purple",
	"red"
];
/** The five default columns (+ `blocked`) keyed by canonical group / id. */
const CANONICAL_TONE = {
	doing: "amber",
	todo: "blue",
	planning: "purple",
	idea: "dim",
	done: "accent",
	blocked: "red"
};
/** The four built-in state labels keep the board's state colours (`state::idea` is
* the old planning/idea slot, so it reads purple like the planning column did). */
const STATE_TONE = {
	todo: "blue",
	doing: "amber",
	planning: "purple",
	idea: "purple",
	done: "accent",
	blocked: "red"
};
/** FNV-1a 32-bit: stable across runs/platforms (no locale, no `Math.random`). */
function hash32(value) {
	let hash = 0x811c9dc5;
	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16777619) >>> 0;
	}
	return hash >>> 0;
}
/**
* The dot tone of a board column: `canonical` wins (so a renamed Todo keeps
* the todo blue), an unknown bucket is always red, and any other custom column
* gets a stable hash pick.
*/
function columnTone(column) {
	if (column.id === "unknown" || column.canonical === "unknown") return "red";
	const byCanonical = CANONICAL_TONE[column.canonical ?? ""] ?? CANONICAL_TONE[column.id];
	if (byCanonical !== void 0) return byCanonical;
	return COLUMN_TONES[hash32(column.id) % COLUMN_TONES.length];
}
/** The dot tone of a label chip; the string is trimmed and lowercased first. A
* `state::*` label takes its state colour (so a state chip matches its list dot). */
function labelTone(label) {
	const key = label.trim().toLowerCase();
	if (key.length === 0) return "dim";
	if (isStateLabel(key)) {
		const tone = STATE_TONE[labelName(key)];
		if (tone !== void 0) return tone;
	}
	return LABEL_TONES[hash32(key) % LABEL_TONES.length];
}
/**
* The dot tone of a board list: Open is blue, Closed is dim, a `state::*` list
* takes its state colour and any other label list hashes like a label. Also
* accepts a legacy `{id, canonical}` column shape.
*/
function listTone(list) {
	if (list.kind === "open") return "blue";
	if (list.kind === "closed") return "dim";
	if (list.kind === "label") return labelTone(list.label ?? "");
	return columnTone({
		id: list.id ?? "",
		...list.canonical === void 0 ? {} : { canonical: list.canonical }
	});
}
/** Viewport breakpoints of the board media queries (px). */
const BOARD_BREAKPOINTS = {
	wide: 1200,
	mid: 900,
	narrow: 640
};
/** Column width per breakpoint (px); below `narrow` the CSS uses `min(82vw, 320px)`. */
const COLUMN_WIDTH_PX = {
	wide: 288,
	mid: 264,
	narrow: 240,
	mobileMax: 320,
	mobileVw: .82
};
/** Rendered column width at `viewportWidth` (mirrors the `.pi-kanban` media queries). */
function columnWidthPx(viewportWidth) {
	const width = Number.isFinite(viewportWidth) ? viewportWidth : BOARD_BREAKPOINTS.wide;
	if (width >= BOARD_BREAKPOINTS.wide) return COLUMN_WIDTH_PX.wide;
	if (width >= BOARD_BREAKPOINTS.mid) return COLUMN_WIDTH_PX.mid;
	if (width >= BOARD_BREAKPOINTS.narrow) return COLUMN_WIDTH_PX.narrow;
	return Math.min(Math.round(width * COLUMN_WIDTH_PX.mobileVw), COLUMN_WIDTH_PX.mobileMax);
}
const EMPTY_FILTERS = {
	q: "",
	assignee: "",
	label: ""
};
/** The search box text as it goes into the query: trimmed and capped. */
function normalizeQuery(search, max = 200) {
	const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : 200;
	return search.trim().slice(0, limit);
}
/** How many of the three filters are active (0..3). */
function activeFilterCount(filters) {
	let count = 0;
	if (filters.q.trim().length > 0) count += 1;
	if (filters.assignee.trim().length > 0) count += 1;
	if (filters.label.trim().length > 0) count += 1;
	return count;
}
function hasActiveFilters(filters) {
	return activeFilterCount(filters) > 0;
}
/**
* Items rendered on a board view (the toolbar item count). A board renders
* lists, and an item sits in the Open list AND in its `state::*` list at the
* same time (GitLab behaviour), so the cards are de-duplicated by `project#number`.
*/
function boardItemCount(board) {
	const seen = /* @__PURE__ */ new Set();
	for (const column of board.columns) for (const item of column.items) seen.add(typeof item.project === "string" && typeof item.number === "number" ? itemKeyOf(item.project, item.number) : item.id);
	return seen.size;
}
/**
* Items hidden because they are closed (archived), counted across the columns
* the payload carries. The project view keeps every declared list, so this
* is the real number there; the global overview drops empty columns, so a
* board whose items are *all* closed reports 0 here.
*/
function closedCountOf(board) {
	return board.columns.reduce((total, column) => total + (column.closed ?? 0), 0);
}
/**
* Which empty state a board payload calls for.
*
* The two payload shapes behave differently: a project board keeps every
* declared column even when all of them are empty, while the global overview
* drops empty columns. So "nothing matched the filters" is
* `columns.length === 0 || every column empty`, and it must be checked before
* "no items yet" but after "no projects" / "unknown project". A project board
* with declared columns and no items at all keeps rendering its (empty)
* columns, so the column `+` buttons stay reachable.
*
* `all-closed` comes before "no items yet": when every item that would show is
* just closed, "No items yet" would be a lie — the payload counts them
* (`columns[].closed`, computed among the items matching the other filters), so
* the board can say so and offer to show the Closed list.
*/
function emptyStateOf(payload, filters = EMPTY_FILTERS) {
	const columns = payload.board.columns;
	if (columns.some((column) => column.items.length > 0)) return null;
	if (payload.project !== null && !payload.projects.some((project) => project.id === payload.project)) return "unknown-project";
	if (payload.projects.length === 0 && columns.length === 0) return "no-projects";
	if (closedCountOf(payload.board) > 0) return "all-closed";
	if (hasActiveFilters(filters)) return "no-matches";
	if (columns.length === 0) return "no-items";
	return null;
}
/** `agent:worker` → `worker`: the kind prefix is noise in a chip or avatar. */
function shortActor(id) {
	const trimmed = id.trim();
	return trimmed.startsWith("agent:") || trimmed.startsWith("human:") ? trimmed.slice(trimmed.indexOf(":") + 1) : trimmed;
}
/** One-character avatar initial for an actor id or a display name. */
function avatarInitial(idOrName) {
	const first = [...shortActor(idOrName)][0];
	return first === void 0 ? "?" : first.toUpperCase();
}
/**
* How many child items are finished. `status` is the child's derived state
* (`state::*` label first, legacy `status` as fallback); the state `done` counts
* as finished on its own, so a legacy custom board with a renamed done column
* (`shipped` / canonical `done`) keeps working too.
*/
function childProgress(childItems, columns = DEFAULT_COLUMNS) {
	const done = /* @__PURE__ */ new Set([
		"done",
		"state::done",
		"state-done"
	]);
	for (const column of columns) {
		if (column.done !== true) continue;
		done.add(column.id);
		if (column.canonical !== void 0) done.add(column.canonical);
	}
	let finished = 0;
	for (const child of childItems) {
		const state = normalizeStateName(child.status) ?? child.status;
		if (done.has(child.status) || done.has(state)) finished += 1;
	}
	return {
		done: finished,
		total: childItems.length
	};
}
/** The property rail is a permanent column on wide screens and collapsed on narrow ones. */
function drawerRailOpen(viewportWidth) {
	if (!Number.isFinite(viewportWidth)) return true;
	return viewportWidth > 820;
}
/** Absolute local time, `YYYY-MM-DD HH:mm` (tooltips and the drawer footer). */
function isoDateTime(ts) {
	if (!Number.isFinite(ts) || ts <= 0) return "";
	const date = new Date(ts);
	const pad = (value) => String(value).padStart(2, "0");
	return `${isoDay(ts)} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
/** Local midnight of a `YYYY-MM-DD` day, or null when the string is not a day. */
function dayStart(day) {
	if (!ISO_DATE.test(day)) return null;
	const [year, month, date] = day.split("-").map((part) => Number.parseInt(part, 10));
	if (!Number.isFinite(year) || !Number.isFinite(month) || !Number.isFinite(date)) return null;
	return new Date(year, month - 1, date).getTime();
}
/**
* How a due date reads in the drawer's property rail: `2d overdue`, `today`,
* `in 2d`, the plain day, or an em dash when nothing is set.
*/
function dueLabel(dueDate, now = Date.now()) {
	const state = dueState(dueDate, now);
	if (state === "none") return "—";
	const day = dueDate;
	if (state === "open") return day;
	const due = dayStart(day);
	const today = dayStart(isoDay(now));
	if (due === null || today === null) return day;
	const days = Math.round((due - today) / 864e5);
	if (state === "today") return "today";
	if (state === "overdue") return `${Math.max(1, -days)}d overdue`;
	return `in ${Math.max(1, days)}d`;
}
/** Toggle one value in a multi-select (the assignee popover, plain labels). */
function toggleValue(list, value) {
	return list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
}
/**
* Toggle one value in a LABEL multi-select: a scoped label (`state::doing`,
* `priority::high`) is mutually exclusive with the other labels of its scope, so
* picking `state::doing` drops `state::todo` (and picking it again removes it).
* Scope comparison and `state::*` canonicalisation are `withScopedLabel`'s
* (`state::Doing` and `state::doing` are the same label). An unscoped label
* needs no group toggling — same as `toggleValue`.
*/
function toggleScopedValue(list, value) {
	const raw = value.trim();
	const scope = labelScope(raw)?.toLowerCase();
	if (scope === void 0) return toggleValue(list, value);
	const canonical = scope === "state" ? stateLabel(raw) : raw;
	const same = (a, b) => {
		const left = labelScope(a)?.toLowerCase();
		const right = labelScope(b)?.toLowerCase();
		if (left !== void 0 && right !== void 0) return left === right && labelName(a).toLowerCase() === labelName(b).toLowerCase();
		return a === b;
	};
	if (list.some((entry) => same(entry, canonical))) return list.filter((entry) => !same(entry, canonical));
	return withScopedLabel(list, canonical);
}
/** Lines past this are dropped: a description is never a novel. */
const MD_MAX_LINES = 2e3;
/**
* A link's label and `](href "title")` tail are capped so probing a `[` is O(1):
* a 200k description full of stray `[` (DESCRIPTION_MAX_CHARS) stays linear.
*/
const MD_LINK_TEXT_MAX = 512;
const MD_LINK_TAIL_MAX = 2048;
const MD_SPACE = /\s/;
const MD_FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+#.-]*)\s*$/;
const MD_HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const MD_HR = /^\s{0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;
const MD_QUOTE = /^\s{0,3}>\s?(.*)$/;
const MD_IMAGE = /^\s{0,3}!\[([^\]]*)\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)\s*$/;
const MD_LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const MD_TASK = /^\[([ xX])\]\s+(.*)$/;
function isMdBlockStart(line) {
	return MD_FENCE.test(line) || MD_HEADING.test(line) || MD_HR.test(line) || MD_QUOTE.test(line) || MD_IMAGE.test(line) || MD_LIST.test(line);
}
function pushText(spans, text) {
	if (text.length === 0) return;
	const last = spans[spans.length - 1];
	if (last !== void 0 && last.kind === "text") last.text += text;
	else spans.push({
		kind: "text",
		text
	});
}
/** Index of the closing delimiter for an emphasis run, or -1. */
function findClose(text, marker, from) {
	let at = text.indexOf(marker, from);
	while (at !== -1) {
		if (marker[0] !== "_" || at + marker.length >= text.length || !/[A-Za-z0-9]/.test(text[at + marker.length])) return at;
		at = text.indexOf(marker, at + 1);
	}
	return -1;
}
/**
* Validates the `](href "title")` tail of an inline link, given the `]` and the
* `)` that closes it (both already located): `\s*([^)\s]+)(?:\s+"[^"]*")?\s*`.
* Returns the href, or null when the tail is not a link (the `[` stays text).
*/
function mdLinkHref(source, labelEnd, parenEnd) {
	let cursor = labelEnd + 2;
	while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	const urlStart = cursor;
	while (cursor < parenEnd && !MD_SPACE.test(source[cursor])) cursor += 1;
	if (cursor === urlStart) return null;
	const href = source.slice(urlStart, cursor);
	if (cursor === parenEnd) return href;
	while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	if (source.charCodeAt(cursor) === 34) {
		const quoteEnd = source.indexOf("\"", cursor + 1);
		if (quoteEnd === -1 || quoteEnd >= parenEnd) return null;
		cursor = quoteEnd + 1;
		while (cursor < parenEnd && MD_SPACE.test(source[cursor])) cursor += 1;
	}
	return cursor === parenEnd ? href : null;
}
/**
* Inline markdown of one block: code spans, `**strong**`, `*em*`, `~~del~~`,
* `[text](url)`, bare http(s) links and hard line breaks. Anything that does
* not match stays literal text; unknown syntax degrades to text, never throws.
*
* Linear in the input: the scan never copies the remainder of the line and every
* lookahead is bounded or memoised, so a description made of 200k `[` parses in
* milliseconds instead of minutes.
*/
function parseMarkdownInline(source) {
	const spans = [];
	let text = "";
	const flush = () => {
		pushText(spans, text);
		text = "";
	};
	let nextLabel = -2;
	let nextParen = -2;
	const nextIndex = (target, from, cached) => {
		if (cached === -1) return -1;
		if (cached >= from) return cached;
		return source.indexOf(target, from);
	};
	let index = 0;
	while (index < source.length) {
		const char = source[index];
		if (char === "\n") {
			flush();
			spans.push({ kind: "br" });
			index += 1;
			continue;
		}
		if (char === "`") {
			const close = source.indexOf("`", index + 1);
			if (close > index + 1) {
				flush();
				spans.push({
					kind: "code",
					text: source.slice(index + 1, close)
				});
				index = close + 1;
				continue;
			}
		}
		const paired = [
			"**",
			"__",
			"~~",
			"*",
			"_"
		];
		let matched = false;
		if (char === "*" || char === "_" || char === "~") for (const marker of paired) {
			if (!source.startsWith(marker, index)) continue;
			if (marker.length === 1 && source.startsWith(`${marker}${marker}`, index)) continue;
			if (marker === "_" && index > 0 && /[A-Za-z0-9]/.test(source[index - 1])) continue;
			const close = findClose(source, marker, index + marker.length);
			if (close <= index + marker.length) continue;
			const inner = source.slice(index + marker.length, close);
			if (inner.trim().length === 0) continue;
			flush();
			const kind = marker.length === 2 ? marker === "~~" ? "del" : "strong" : "em";
			spans.push({
				kind,
				text: inner
			});
			index = close + marker.length;
			matched = true;
			break;
		}
		if (matched) continue;
		if (char === "[") {
			nextLabel = nextIndex("]", index + 1, nextLabel);
			if (nextLabel !== -1 && nextLabel - index <= MD_LINK_TEXT_MAX && source.charCodeAt(nextLabel + 1) === 40) {
				nextParen = nextIndex(")", nextLabel + 2, nextParen);
				if (nextParen !== -1 && nextParen - nextLabel <= MD_LINK_TAIL_MAX) {
					const href = mdLinkHref(source, nextLabel, nextParen);
					if (href !== null) {
						flush();
						spans.push({
							kind: "link",
							text: source.slice(index + 1, nextLabel),
							href
						});
						index = nextParen + 1;
						continue;
					}
				}
			}
		}
		const scheme = source.startsWith("https://", index) ? 8 : source.startsWith("http://", index) ? 7 : 0;
		if (scheme > 0 && (index === 0 || /[\s(]/.test(source[index - 1]))) {
			let end = index;
			while (end < source.length) {
				const next = source[end];
				if (MD_SPACE.test(next) || next === "<" || next === ">" || next === "(" || next === ")") break;
				end += 1;
			}
			if (end > index + scheme) {
				const url = source.slice(index, end).replace(/[.,;:]+$/, "");
				flush();
				spans.push({
					kind: "link",
					text: url,
					href: url
				});
				index += url.length;
				continue;
			}
		}
		text += char;
		index += 1;
	}
	flush();
	return spans;
}
/**
* Parse the supported markdown subset into block nodes. Blank-line separated
* paragraphs, `#` headings, fenced code, lists (nested by indent, `[ ]` tasks),
* block quotes, rules and standalone images. Never throws.
*/
function parseMarkdown(source) {
	if (typeof source !== "string" || source.length === 0) return [];
	const lines = source.replace(/\r\n?/g, "\n").split("\n").slice(0, MD_MAX_LINES);
	const blocks = [];
	let index = 0;
	while (index < lines.length) {
		const line = lines[index];
		if (line.trim().length === 0) {
			index += 1;
			continue;
		}
		const fence = MD_FENCE.exec(line);
		if (fence !== null) {
			const marker = fence[1];
			const language = fence[2] ?? "";
			const body = [];
			index += 1;
			while (index < lines.length) {
				const closing = MD_FENCE.exec(lines[index]);
				if (closing !== null && closing[1][0] === marker[0] && closing[1].length >= marker.length) {
					index += 1;
					break;
				}
				body.push(lines[index]);
				index += 1;
			}
			blocks.push({
				kind: "code",
				lang: language,
				text: body.join("\n")
			});
			continue;
		}
		const heading = MD_HEADING.exec(line);
		if (heading !== null) {
			blocks.push({
				kind: "h",
				level: heading[1].length,
				spans: parseMarkdownInline(heading[2])
			});
			index += 1;
			continue;
		}
		if (MD_HR.test(line)) {
			blocks.push({ kind: "hr" });
			index += 1;
			continue;
		}
		const image = MD_IMAGE.exec(line);
		if (image !== null) {
			blocks.push({
				kind: "image",
				alt: image[1],
				src: image[2]
			});
			index += 1;
			continue;
		}
		if (MD_QUOTE.test(line)) {
			const quoted = [];
			while (index < lines.length) {
				const quote = MD_QUOTE.exec(lines[index]);
				if (quote === null) break;
				quoted.push(quote[1]);
				index += 1;
			}
			blocks.push({
				kind: "quote",
				spans: parseMarkdownInline(quoted.join("\n").trim())
			});
			continue;
		}
		const listMatch = MD_LIST.exec(line);
		if (listMatch !== null) {
			const ordered = /\d/.test(listMatch[2]);
			const start = ordered ? Number.parseInt(listMatch[2], 10) : 1;
			const items = [];
			while (index < lines.length) {
				const entry = MD_LIST.exec(lines[index]);
				if (entry === null) break;
				const depth = Math.min(2, Math.floor(entry[1].replace(/\t/g, "  ").length / 2));
				let body = entry[3];
				let task = null;
				const taskMatch = MD_TASK.exec(body);
				if (taskMatch !== null) {
					task = taskMatch[1].toLowerCase() === "x";
					body = taskMatch[2];
				}
				items.push({
					depth,
					task,
					spans: parseMarkdownInline(body)
				});
				index += 1;
			}
			blocks.push({
				kind: "list",
				ordered,
				start: Number.isFinite(start) ? start : 1,
				items
			});
			continue;
		}
		const paragraph = [line.trim()];
		index += 1;
		while (index < lines.length) {
			const next = lines[index];
			if (next.trim().length === 0 || isMdBlockStart(next)) break;
			paragraph.push(next.trim());
			index += 1;
		}
		blocks.push({
			kind: "p",
			spans: parseMarkdownInline(paragraph.join("\n"))
		});
	}
	return blocks;
}
/**
* Only `http`/`https`/`mailto` and relative targets survive. Control characters
* and whitespace are stripped first, so `java\nscript:` is still a scheme and
* gets refused; `data:`/`vbscript:` and friends are refused outright.
*/
function safeUrl(raw) {
	if (typeof raw !== "string") return null;
	const cleaned = raw.replace(/[\u0000-\u0020\u007f]/g, "");
	if (cleaned.length === 0) return null;
	const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(cleaned);
	if (scheme !== null) {
		const name = scheme[1].toLowerCase();
		return name === "http" || name === "https" || name === "mailto" ? cleaned : null;
	}
	return cleaned;
}
/** Column gap of the board (8px on a phone, 10px above 640px) — mirrors `.pi-kanban-board { gap }`. */
function boardGapPx(viewportWidth) {
	return (Number.isFinite(viewportWidth) ? viewportWidth : BOARD_BREAKPOINTS.wide) <= BOARD_BREAKPOINTS.narrow ? 8 : 10;
}
/** How far one column step travels horizontally at `viewportWidth` (column + gap). */
function columnStepPx(viewportWidth) {
	return columnWidthPx(viewportWidth) + boardGapPx(viewportWidth);
}
/** Clamp `value` into `[low, high]` (both inclusive); a non-finite value lands on `low`. */
function clampIndex(value, low, high) {
	if (!Number.isFinite(value)) return low;
	return Math.min(high, Math.max(low, value));
}
/**
* Which column the board is parked on for a given `scrollLeft` (rounded to the
* nearest column, clamped to the board). Used by the column tab strip to follow
* a swipe: 390px wide → a step is 320 + 8 = 328px, so scrollLeft 336 is column 1.
*/
function columnIndexFromScroll(args) {
	const count = Math.floor(args.columnCount);
	if (!Number.isFinite(count) || count <= 0) return 0;
	const step = columnStepPx(args.viewportWidth);
	if (!(step > 0)) return 0;
	return Math.round(clampIndex(args.scrollLeft / step, 0, count - 1));
}
/** The `scrollLeft` that parks the board on column `index` (= index × one column step). */
function columnScrollLeft(args) {
	const count = Math.floor(args.columnCount);
	if (!Number.isFinite(count) || count <= 0) return 0;
	const step = columnStepPx(args.viewportWidth);
	if (!(step > 0)) return 0;
	return clampIndex(args.index, 0, count - 1) * step;
}
/** The aria-live text for the column strip: `Doing — column 1 of 6`. */
function columnPositionLabel(index, columnCount, name) {
	const count = Math.floor(columnCount);
	if (!Number.isFinite(count) || count <= 0) return "";
	const position = Math.round(clampIndex(index, 0, count - 1)) + 1;
	const trimmed = (name ?? "").trim();
	return `${trimmed.length > 0 ? `${trimmed} — ` : ""}column ${position} of ${count}`;
}
/**
* The lists the move sheet offers: the same order the board renders
* (`[Open] + label lists + [Closed]`). Open and Closed are always offered, even
* while the board does not show them as a column (that is the point of a move
* sheet: close a card from a board whose Closed list is hidden).
*/
function moveTargets(args) {
	const out = [];
	const counts = /* @__PURE__ */ new Map();
	for (const column of args.board?.columns ?? []) counts.set(column.id, column.items.length);
	const lists = [
		{ ...OPEN_LIST },
		...(args.lists ?? []).filter((list) => list.kind === "label").map((list) => ({
			...list,
			name: list.name ?? listName(list)
		})),
		{ ...CLOSED_LIST }
	];
	for (const list of lists) {
		const archived = args.item.archived === true;
		const current = itemInList(args.item, list) && !(archived && list.kind !== "closed");
		const empty = list.kind === "label" && (list.label ?? "").trim().length === 0;
		const count = counts.get(list.id);
		const target = {
			id: list.id,
			name: list.name,
			kind: list.kind,
			current,
			disabled: current || empty
		};
		if (list.label !== void 0) target.label = list.label;
		if (count !== void 0) target.count = count;
		out.push(target);
	}
	return out;
}
// pi-web/kanban/web.tsx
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
const SEARCH_DEBOUNCE_MS = 250;
/** How long without a pushed frame before the board is re-fetched over RPC. */
const STALE_AFTER_MS = 15e3;
const STALE_CHECK_MS = 8e3;
const AUTOSCROLL_EDGE_PX = 28;
const AUTOSCROLL_STEP_PX = 14;
/** how long a finger has to rest on a card before the move sheet opens */
const LONG_PRESS_MS = 450;
/** …and how far it may wander first (a swipe must scroll the board, not open a sheet) */
const LONG_PRESS_SLOP_PX = 8;
/** the media query that switches the board to its mobile layout */
const MOBILE_QUERY = "(max-width: 820px)";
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
/** `doing` → `Doing` (the label a state chip / a select option reads). */
function stateTitle(name) {
	const trimmed = name.trim();
	return trimmed.length === 0 ? "" : trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}
/** Comma / newline separated labels from a text field (trimmed, de-duplicated). */
function labelsFromText(text) {
	const out = [];
	const seen = /* @__PURE__ */ new Set();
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
function LabelChipBody({ label }) {
	if (!isScopedLabel(label)) return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("i", {
		className: "dot",
		"aria-hidden": "true"
	}), label] });
	return /* @__PURE__ */ jsxs(Fragment, { children: [
		/* @__PURE__ */ jsx("span", {
			className: "pi-kanban-scoped-scope",
			children: labelScope(label)
		}),
		/* @__PURE__ */ jsx("span", {
			className: "pi-kanban-scoped-sep",
			"aria-hidden": "true",
			children: "::"
		}),
		/* @__PURE__ */ jsx("span", {
			className: "pi-kanban-scoped-name",
			children: labelName(label)
		})
	] });
}
/** The chip class of a label: scoped labels get the dual-segment layout. */
function labelChipClass(base, label) {
	return `${base}${isScopedLabel(label) ? " pi-kanban-scoped" : ""}`;
}
/** Label popover / filter order: state labels first (board order), then the rest. */
function sortLabels(labels) {
	const stateOrder = DEFAULT_STATE_LABELS.map((label) => label.toLowerCase());
	const rank = (label) => {
		if (!isStateLabel(label)) return 2;
		return stateOrder.indexOf(label.toLowerCase()) < 0 ? 1 : 0;
	};
	return [...labels].sort((a, b) => {
		const byRank = rank(a) - rank(b);
		if (byRank !== 0) return byRank;
		if (rank(a) === 0) return stateOrder.indexOf(a.toLowerCase()) - stateOrder.indexOf(b.toLowerCase());
		return a.localeCompare(b);
	});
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
function CalendarIcon() {
	return /* @__PURE__ */ jsxs(Glyph, { children: [/* @__PURE__ */ jsx("rect", {
		x: "3.5",
		y: "5",
		width: "17",
		height: "15",
		rx: "2.5"
	}), /* @__PURE__ */ jsx("path", { d: "M3.5 9.5h17M8 3.5v3M16 3.5v3" })] });
}
function WarnIcon({ size = 12 }) {
	return /* @__PURE__ */ jsx(Glyph, {
		size,
		children: /* @__PURE__ */ jsx("path", { d: "M12 4 2.8 19.5h18.4zM12 9.5v4.5M12 16.6v.4" })
	});
}
function SearchIcon({ size = 12 }) {
	return /* @__PURE__ */ jsxs(Glyph, {
		size,
		children: [/* @__PURE__ */ jsx("circle", {
			cx: "10.5",
			cy: "10.5",
			r: "6.5"
		}), /* @__PURE__ */ jsx("path", { d: "M15.4 15.4 21 21" })]
	});
}
function CloseIcon() {
	return /* @__PURE__ */ jsx(Glyph, {
		size: 13,
		children: /* @__PURE__ */ jsx("path", { d: "M5.5 5.5l13 13M18.5 5.5l-13 13" })
	});
}
function PlusIcon() {
	return /* @__PURE__ */ jsx(Glyph, {
		size: 13,
		children: /* @__PURE__ */ jsx("path", { d: "M12 5v14M5 12h14" })
	});
}
function ReloadIcon() {
	return /* @__PURE__ */ jsx(Glyph, { children: /* @__PURE__ */ jsx("path", { d: "M20 12a8 8 0 1 1-2.6-5.9M20 4.5V10h-5.5" }) });
}
function PencilIcon({ size = 11 }) {
	return /* @__PURE__ */ jsx(Glyph, {
		size,
		children: /* @__PURE__ */ jsx("path", { d: "M4 20h4l10-10-4-4L4 16zM14 6l4 4" })
	});
}
/** the funnel of the mobile filters button */
function FilterIcon({ size = 12 }) {
	return /* @__PURE__ */ jsx(Glyph, {
		size,
		children: /* @__PURE__ */ jsx("path", { d: "M3.5 5h17l-6.5 8v6l-4-2v-4z" })
	});
}
/** the card's `⋮` — opens the move sheet on a touch screen */
function MoreIcon({ size = 15 }) {
	return /* @__PURE__ */ jsxs(Glyph, {
		size,
		children: [
			/* @__PURE__ */ jsx("circle", {
				cx: "12",
				cy: "5.5",
				r: "1.2"
			}),
			/* @__PURE__ */ jsx("circle", {
				cx: "12",
				cy: "12",
				r: "1.2"
			}),
			/* @__PURE__ */ jsx("circle", {
				cx: "12",
				cy: "18.5",
				r: "1.2"
			})
		]
	});
}
/** The List Options launcher: three sliders (GitLab's board config wrench). */
function OptionsIcon({ size = 13 }) {
	return /* @__PURE__ */ jsxs(Glyph, {
		size,
		children: [
			/* @__PURE__ */ jsx("path", { d: "M4 7h10M18 7h2M4 12h4M12 12h8M4 17h8M16 17h4" }),
			/* @__PURE__ */ jsx("circle", {
				cx: "16",
				cy: "7",
				r: "1.7"
			}),
			/* @__PURE__ */ jsx("circle", {
				cx: "10",
				cy: "12",
				r: "1.7"
			}),
			/* @__PURE__ */ jsx("circle", {
				cx: "14",
				cy: "17",
				r: "1.7"
			})
		]
	});
}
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
function KanbanActionButton({ host }) {
	const open = host.view?.id === KANBAN_PANEL_ID;
	return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("style", { children: CSS }), /* @__PURE__ */ jsxs("button", {
		type: "button",
		className: `pi-kanban-action${open ? " open" : ""}`,
		title: "Kanban board",
		"aria-pressed": open,
		onClick: () => host.view?.toggle(KANBAN_PANEL_ID),
		children: [/* @__PURE__ */ jsx(ColumnsIcon, {}), /* @__PURE__ */ jsx("span", { children: "Kanban" })]
	})] });
}
function Card({ item, done, selected, dragging, showProject, meId, now, onOpen, onDragStart, onKeyDown, onClose, onDelete }) {
	const due = dueState(item.dueDate, now);
	const dueClass = due === "none" ? "" : done ? " muted" : due;
	const assignees = item.assignees.slice(0, 3);
	const extraAssignees = item.assignees.length - assignees.length;
	const labels = item.labels.slice(0, 3);
	const extraLabels = item.labels.length - labels.length;
	const showChipRow = labels.length > 0 || extraLabels > 0 || assignees.length > 0;
	const showMetaRow = due !== "none" || item.weight !== void 0 || item.children.length > 0 || item.comments > 0;
	const key = itemKeyOf(item.project, item.number);
	const closed = item.archived === true;
	const stopPress = (event) => {
		event.stopPropagation();
	};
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
		children: [
			/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-card-top",
				children: [/* @__PURE__ */ jsx("span", {
					className: "pi-kanban-num",
					children: showProject ? `${item.project}#${item.number}` : `#${item.number}`
				}), closed && /* @__PURE__ */ jsx("span", {
					className: "pi-kanban-label plain",
					"data-tone": "dim",
					title: "closed (archived)",
					children: "closed"
				})]
			}),
			/* @__PURE__ */ jsx("span", {
				className: "pi-kanban-card-title",
				children: item.title
			}),
			showChipRow && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-chiprow",
				children: [
					labels.map((label) => /* @__PURE__ */ jsx("span", {
						className: labelChipClass("pi-kanban-label", label),
						"data-tone": labelTone(label),
						title: label,
						children: /* @__PURE__ */ jsx(LabelChipBody, { label })
					}, label)),
					extraLabels > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-label plain",
						"data-tone": "dim",
						title: item.labels.slice(3).join(", "),
						children: ["+", extraLabels]
					}),
					assignees.length > 0 && /* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-avatars",
						title: item.assignees.join(", "),
						children: [assignees.map((assignee) => /* @__PURE__ */ jsx("i", {
							className: `pi-kanban-avatar${assignee === meId ? " mine" : ""}`,
							children: avatarInitial(assignee)
						}, assignee)), extraAssignees > 0 && /* @__PURE__ */ jsxs("i", {
							className: "pi-kanban-avatar",
							children: ["+", extraAssignees]
						})]
					})
				]
			}),
			showMetaRow && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-metarow",
				children: [
					due !== "none" && /* @__PURE__ */ jsxs("span", {
						className: `item ${dueClass}`,
						title: `Due ${item.dueDate}`,
						children: [/* @__PURE__ */ jsx(CalendarIcon, {}), item.dueDate]
					}),
					item.weight !== void 0 && /* @__PURE__ */ jsxs("span", {
						className: "item",
						title: `weight ${item.weight}`,
						children: ["w", item.weight]
					}),
					item.children.length > 0 && /* @__PURE__ */ jsxs("span", {
						className: "item",
						title: `${item.children.length} child item(s)`,
						children: [/* @__PURE__ */ jsx(ChildIcon, {}), item.children.length]
					}),
					item.comments > 0 && /* @__PURE__ */ jsxs("span", {
						className: "item",
						title: `${item.comments} comment(s)`,
						children: [/* @__PURE__ */ jsx(CommentIcon, {}), item.comments]
					})
				]
			}),
			/* @__PURE__ */ jsxs("span", {
				className: "pi-kanban-card-actions",
				children: [/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-card-btn",
					title: closed ? "Reopen — show it on the board again" : "Close — hide it from the board",
					"aria-label": `${closed ? "Reopen" : "Close"} ${key}: ${item.title}`,
					onPointerDown: stopPress,
					onClick: (event) => {
						event.stopPropagation();
						onClose(item);
					},
					children: closed ? "Reopen" : "Close"
				}), /* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-card-btn danger",
					title: "Delete this item for good…",
					"aria-label": `Delete ${key}: ${item.title}`,
					onPointerDown: stopPress,
					onClick: (event) => {
						event.stopPropagation();
						onDelete(item);
					},
					children: "Delete…"
				})]
			})
		]
	});
}
/** The states the new-item form offers: the four built-in state labels. */
const BUILT_IN_STATES = DEFAULT_STATE_LABELS.map((label) => labelName(label));
function NewItemForm({ payload, busy, defaultProject, defaultState, defaultLabels, onCreate, onCancel, onDirtyChange }) {
	const initialProject = defaultProject.length > 0 && payload.projects.some((project) => project.id === defaultProject) ? defaultProject : payload.project ?? payload.projects[0]?.id ?? "";
	const [projectId, setProjectId] = useState(initialProject);
	const [status, setStatus] = useState(() => {
		const wanted = defaultState === void 0 ? void 0 : normalizeStateName(defaultState);
		return wanted !== void 0 && BUILT_IN_STATES.includes(wanted) ? wanted : DEFAULT_STATE;
	});
	const [labelsText, setLabelsText] = useState(() => (defaultLabels ?? []).join(", "));
	const [title, setTitle] = useState("");
	const [description, setDescription] = useState("");
	const [error, setError] = useState(null);
	useEffect(() => {
		onDirtyChange?.(title.trim().length > 0 || description.trim().length > 0 || labelsText.trim().length > 0);
	}, [
		title,
		description,
		labelsText,
		onDirtyChange
	]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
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
		const parsed = labelsFromText(labelsText);
		const stateLabels = parsed.filter((label) => isStateLabel(label));
		const chosenState = stateLabels.length > 0 ? labelName(stateLabels[stateLabels.length - 1]) : status;
		onCreate({
			project: projectId,
			title: title.trim(),
			description,
			status: chosenState,
			labels: parsed.filter((label) => !isStateLabel(label))
		});
	};
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban-drawer",
		"data-kanban-new": "",
		role: "dialog",
		"aria-modal": "true",
		tabIndex: -1,
		children: [/* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-head",
			children: [/* @__PURE__ */ jsx("span", {
				className: "pi-kanban-drawer-title",
				children: "New item"
			}), /* @__PURE__ */ jsx("button", {
				type: "button",
				className: "pi-kanban-btn icon",
				title: "Cancel (Esc)",
				"aria-label": "Cancel",
				onClick: onCancel,
				children: /* @__PURE__ */ jsx(CloseIcon, {})
			})]
		}), /* @__PURE__ */ jsx("div", {
			className: "pi-kanban-drawer-body",
			children: payload.projects.length === 0 ? /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-muted",
				children: "No project yet — create one first, then add an item to it."
			}) : /* @__PURE__ */ jsxs(Fragment, { children: [
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-field",
					children: [/* @__PURE__ */ jsx("span", { children: "Project" }), /* @__PURE__ */ jsx("select", {
						className: "pi-kanban-select",
						value: projectId,
						onChange: (event) => {
							setProjectId(event.target.value);
						},
						children: payload.projects.map((project) => /* @__PURE__ */ jsx("option", {
							value: project.id,
							children: project.name
						}, project.id))
					})]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-field",
					children: [/* @__PURE__ */ jsx("span", { children: "State" }), /* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-status pi-kanban-grow",
						children: [/* @__PURE__ */ jsx("i", {
							className: "pi-kanban-col-dot",
							"data-tone": labelTone(stateLabel(status)),
							"aria-hidden": "true"
						}), /* @__PURE__ */ jsx("select", {
							className: "pi-kanban-select pi-kanban-status-select",
							value: status,
							title: "State (state::* label)",
							"aria-label": "State",
							onChange: (event) => setStatus(event.target.value),
							children: BUILT_IN_STATES.map((name) => /* @__PURE__ */ jsx("option", {
								value: name,
								children: stateTitle(name)
							}, name))
						})]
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
						children: "Labels"
					}), /* @__PURE__ */ jsx("input", {
						className: "pi-kanban-input",
						value: labelsText,
						placeholder: "bug, web (comma separated)",
						"aria-label": "Labels",
						onChange: (event) => setLabelsText(event.target.value)
					})]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "Description"
					}), /* @__PURE__ */ jsx("textarea", {
						className: "pi-kanban-textarea",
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
function ProjectDialog({ mode, project, busy, onClose, onSave, onDelete, onDirtyChange }) {
	const base = useMemo(() => projectFormFromProject(project), [project]);
	const [values, setValues] = useState(base);
	const [error, setError] = useState(null);
	const [confirm, setConfirm] = useState(null);
	const [deleting, setDeleting] = useState(false);
	useEffect(() => {
		onDirtyChange?.(projectFormDirty(base, values));
	}, [
		base,
		values,
		onDirtyChange
	]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
	useEffect(() => {
		setValues(base);
	}, [
		base.id,
		base.name,
		base.description,
		base.repos,
		base.paths,
		base.columns
	]);
	const set = (field, value) => {
		setValues((current) => ({
			...current,
			[field]: value
		}));
	};
	const save = () => {
		const problem = validateProjectForm(values, { isNew: mode === "new" });
		if (problem !== null) {
			setError(problem);
			return;
		}
		setError(null);
		onSave(values, base);
	};
	const remove = async () => {
		if (!onDelete) return;
		setDeleting(true);
		const failure = await onDelete(false);
		setDeleting(false);
		if (failure === null) return;
		if (failure.code === "conflict") {
			setConfirm({
				items: typeof failure.items === "number" ? failure.items : 0,
				message: failure.error
			});
			return;
		}
		setError(failure.error);
	};
	const removeAnyway = async () => {
		if (!onDelete) return;
		setDeleting(true);
		const failure = await onDelete(true);
		setDeleting(false);
		if (failure !== null) setError(failure.error);
	};
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban-drawer",
		"data-kanban-project": mode,
		role: "dialog",
		"aria-modal": "true",
		tabIndex: -1,
		children: [/* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-head",
			children: [/* @__PURE__ */ jsx("span", {
				className: "pi-kanban-drawer-title",
				children: mode === "new" ? "New project" : `Project ${project?.id ?? ""}`
			}), /* @__PURE__ */ jsx("button", {
				type: "button",
				className: "pi-kanban-btn icon",
				title: "Cancel (Esc)",
				"aria-label": "Cancel",
				onClick: onClose,
				children: /* @__PURE__ */ jsx(CloseIcon, {})
			})]
		}), /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-body",
			children: [
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-field",
					children: [/* @__PURE__ */ jsx("span", { children: "Name" }), /* @__PURE__ */ jsx("input", {
						className: "pi-kanban-input",
						value: values.name,
						autoFocus: true,
						placeholder: "e.g. yvault",
						onChange: (event) => set("name", event.target.value)
					})]
				}),
				mode === "new" && /* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-field",
					children: [
						/* @__PURE__ */ jsx("span", { children: "Id" }),
						/* @__PURE__ */ jsx("input", {
							className: "pi-kanban-input",
							value: values.id,
							placeholder: "optional slug (default: from the name)",
							onChange: (event) => set("id", event.target.value)
						}),
						projectIdPreview(values.id) !== "" && /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-muted",
							children: projectIdPreview(values.id) === values.id.trim() ? `saved as ${projectIdPreview(values.id)}` : `will be saved as ${projectIdPreview(values.id)} (ids are lowercase slugs)`
						})
					]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-section-title",
						children: "Description"
					}), /* @__PURE__ */ jsx("textarea", {
						className: "pi-kanban-textarea",
						value: values.description,
						placeholder: "Optional — what this project is about",
						onChange: (event) => set("description", event.target.value)
					})]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [
						/* @__PURE__ */ jsxs("span", {
							className: "pi-kanban-section-title",
							children: [
								"Repositories (",
								PROJECTS_TEXT_HINT,
								")"
							]
						}),
						/* @__PURE__ */ jsx("textarea", {
							className: "pi-kanban-textarea pi-kanban-mono",
							value: values.repos,
							placeholder: "git@github.com:org/repo.git\\n/home/me/src/repo",
							onChange: (event) => set("repos", event.target.value)
						}),
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-muted",
							children: "Informational only — shown here and handed to agents as context; it never decides which project an item belongs to."
						})
					]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [/* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-section-title",
						children: [
							"Local paths (",
							PROJECTS_TEXT_HINT,
							")"
						]
					}), /* @__PURE__ */ jsx("textarea", {
						className: "pi-kanban-textarea pi-kanban-mono",
						value: values.paths,
						placeholder: "/home/me/src/repo",
						onChange: (event) => set("paths", event.target.value)
					})]
				}),
				/* @__PURE__ */ jsxs("label", {
					className: "pi-kanban-section",
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-section-title",
							children: "Columns"
						}),
						/* @__PURE__ */ jsx("textarea", {
							className: "pi-kanban-textarea pi-kanban-mono",
							value: values.columns,
							placeholder: "doing | Doing | doing | open",
							onChange: (event) => set("columns", event.target.value)
						}),
						/* @__PURE__ */ jsxs("span", {
							className: "pi-kanban-muted",
							children: [PROJECTS_COLUMNS_HINT, "; an empty list keeps the five defaults."]
						})
					]
				}),
				error !== null && /* @__PURE__ */ jsx("div", {
					className: "pi-kanban-hint",
					children: error
				}),
				confirm !== null && /* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-notice",
					role: "alert",
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-notice-icon",
							children: /* @__PURE__ */ jsx(WarnIcon, {})
						}),
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-grow",
							children: confirm.message
						}),
						/* @__PURE__ */ jsxs("button", {
							type: "button",
							className: "pi-kanban-btn danger",
							disabled: deleting,
							onClick: () => void removeAnyway(),
							children: [
								"Delete project (",
								confirm.items,
								" item",
								confirm.items === 1 ? "" : "s",
								")"
							]
						}),
						/* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn",
							onClick: () => setConfirm(null),
							children: "Cancel"
						})
					]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-row",
					children: [
						/* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn primary",
							disabled: busy,
							onClick: save,
							children: busy ? "Saving…" : mode === "new" ? "Create project" : "Save changes"
						}),
						mode === "edit" && onDelete !== void 0 && /* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-btn danger",
							disabled: deleting || busy,
							onClick: () => void remove(),
							children: "Delete project"
						}),
						projectFormDirty(base, values) && mode === "edit" && /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-muted",
							children: "unsaved changes"
						})
					]
				})
			]
		})]
	});
}
const CONFIRM_TITLE_ID = "pi-kanban-confirm-title";
const CONFIRM_TEXT_ID = "pi-kanban-confirm-text";
/**
* The modal board delete confirmation. `Cancel` takes the initial focus and
* gets it back on close (the trigger element is focused again), Escape / the
* scrim / Cancel all cancel, and the danger key is the only way through. The
* panel's window Escape handler closes this dialog before it closes a drawer.
*/
function ConfirmDialog({ title, text, warning, confirmLabel, busy, error, onCancel, onConfirm }) {
	const cancelRef = useRef(null);
	useEffect(() => {
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		cancelRef.current?.focus();
		return () => {
			if (previous !== null && previous.isConnected) previous.focus();
		};
	}, []);
	return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("div", {
		className: "pi-kanban-modal-scrim",
		"aria-hidden": "true",
		onClick: onCancel
	}), /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban-modal",
		role: "dialog",
		"aria-modal": "true",
		"aria-labelledby": CONFIRM_TITLE_ID,
		"aria-describedby": CONFIRM_TEXT_ID,
		tabIndex: -1,
		children: [
			/* @__PURE__ */ jsx("h3", {
				className: "pi-kanban-modal-title",
				id: CONFIRM_TITLE_ID,
				children: title
			}),
			/* @__PURE__ */ jsx("p", {
				className: "pi-kanban-modal-text",
				id: CONFIRM_TEXT_ID,
				children: text
			}),
			warning !== null && warning !== void 0 && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-modal-warn",
				role: "alert",
				children: [/* @__PURE__ */ jsx("span", {
					className: "pi-kanban-notice-icon",
					children: /* @__PURE__ */ jsx(WarnIcon, {})
				}), /* @__PURE__ */ jsx("span", {
					className: "pi-kanban-grow",
					children: warning
				})]
			}),
			error !== null && error !== void 0 && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-hint",
				role: "alert",
				children: error
			}),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-row end",
				children: [/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn",
					ref: cancelRef,
					onClick: onCancel,
					children: "Cancel"
				}), /* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn danger",
					disabled: busy,
					onClick: onConfirm,
					children: busy ? "Deleting…" : confirmLabel
				})]
			})
		]
	})] });
}
function renderInline(spans) {
	return spans.map((span, index) => {
		switch (span.kind) {
			case "text": return span.text;
			case "br": return /* @__PURE__ */ jsx("br", {}, index);
			case "code": return /* @__PURE__ */ jsx("code", {
				className: "pi-kanban-md-inline-code",
				children: span.text
			}, index);
			case "strong": return /* @__PURE__ */ jsx("strong", { children: span.text }, index);
			case "em": return /* @__PURE__ */ jsx("em", { children: span.text }, index);
			case "del": return /* @__PURE__ */ jsx("del", { children: span.text }, index);
			case "link": {
				const href = safeUrl(span.href);
				if (href === null) return span.text;
				return /* @__PURE__ */ jsx("a", {
					className: "pi-kanban-md-link",
					href,
					target: "_blank",
					rel: "noopener noreferrer",
					children: span.text
				}, index);
			}
			default: return null;
		}
	});
}
function MdImage({ alt, src }) {
	const [failed, setFailed] = useState(false);
	const url = safeUrl(src);
	if (url === null || failed) return /* @__PURE__ */ jsxs("span", {
		className: "pi-kanban-md-brokenimg",
		children: ["⚠ ", alt || src]
	});
	return /* @__PURE__ */ jsx("img", {
		className: "pi-kanban-md-img",
		src: url,
		alt,
		loading: "lazy",
		referrerPolicy: "no-referrer",
		onError: () => setFailed(true)
	});
}
function renderMdBlock(block, index) {
	switch (block.kind) {
		case "p": return /* @__PURE__ */ jsx("p", {
			className: "pi-kanban-md-p",
			children: renderInline(block.spans)
		}, index);
		case "h": {
			const level = Math.min(6, Math.max(1, block.level));
			const Tag = `h${level}`;
			return /* @__PURE__ */ jsx(Tag, {
				className: "pi-kanban-md-h",
				"data-level": level,
				children: renderInline(block.spans)
			}, index);
		}
		case "code": return /* @__PURE__ */ jsx("pre", {
			className: "pi-kanban-md-code",
			title: block.lang.length > 0 ? block.lang : void 0,
			children: /* @__PURE__ */ jsx("code", { children: block.text })
		}, index);
		case "list": {
			const items = block.items.map((entry, itemIndex) => /* @__PURE__ */ jsxs("li", {
				className: "pi-kanban-md-li",
				"data-depth": entry.depth,
				children: [entry.task !== null && /* @__PURE__ */ jsx("span", {
					className: "pi-kanban-md-task",
					"aria-hidden": "true",
					children: entry.task ? "☑" : "☐"
				}), renderInline(entry.spans)]
			}, itemIndex));
			return block.ordered ? /* @__PURE__ */ jsx("ol", {
				className: "pi-kanban-md-ol",
				start: block.start,
				children: items
			}, index) : /* @__PURE__ */ jsx("ul", {
				className: "pi-kanban-md-ul",
				children: items
			}, index);
		}
		case "quote": return /* @__PURE__ */ jsx("blockquote", {
			className: "pi-kanban-md-quote",
			children: renderInline(block.spans)
		}, index);
		case "hr": return /* @__PURE__ */ jsx("hr", { className: "pi-kanban-md-hr" }, index);
		case "image": return /* @__PURE__ */ jsx(MdImage, {
			alt: block.alt,
			src: block.src
		}, index);
		default: return null;
	}
}
/** Renders markdown as React elements: text is escaped by React, never innerHTML. */
function Markdown({ text }) {
	const blocks = useMemo(() => parseMarkdown(text), [text]);
	return /* @__PURE__ */ jsx("div", {
		className: "markdown pi-kanban-md",
		children: blocks.map(renderMdBlock)
	});
}
function sameMembers(a, b) {
	return a.length === b.length && a.every((entry) => b.includes(entry));
}
function ItemDrawer({ data, form, base, labelPool, assigneePool, meId, busy, now, actions, onDirtyChange, onConfirmChange }) {
	const item = data.view.item;
	const rootRef = useRef(null);
	const popRef = useRef(null);
	useEffect(() => {
		rootRef.current?.focus();
	}, []);
	const [edit, setEdit] = useState(null);
	const [editDraft, setEditDraft] = useState("");
	const editRef = useRef(null);
	const [pop, setPop] = useState(null);
	const [popSel, setPopSel] = useState([]);
	const [popQuery, setPopQuery] = useState("");
	const [adding, setAdding] = useState(null);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [deleteError, setDeleteError] = useState(null);
	const [deleting, setDeleting] = useState(false);
	const deleteTriggerRef = useRef(null);
	const cancelDeleteRef = useRef(null);
	const [railOpen, setRailOpen] = useState(false);
	const [wide, setWide] = useState(() => drawerRailOpen(typeof window === "undefined" ? 1440 : window.innerWidth));
	const returnFocusRef = useRef(null);
	const [childDraft, setChildDraft] = useState("");
	const [linkType, setLinkType] = useState("related");
	const [linkDraft, setLinkDraft] = useState("");
	const [commentDraft, setCommentDraft] = useState("");
	const [formError, setFormError] = useState(null);
	const dirty = formDirty(base, form) || edit !== null || pop !== null || adding !== null || confirmDelete;
	useEffect(() => {
		onDirtyChange?.(dirty);
	}, [dirty, onDirtyChange]);
	useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
	useEffect(() => {
		onConfirmChange?.(confirmDelete);
	}, [confirmDelete, onConfirmChange]);
	useEffect(() => () => onConfirmChange?.(false), [onConfirmChange]);
	useEffect(() => {
		if (!confirmDelete) return;
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			setDeleteError(null);
			setConfirmDelete(false);
			deleteTriggerRef.current?.focus();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [confirmDelete]);
	useEffect(() => {
		const query = window.matchMedia("(max-width: 820px)");
		const sync = () => setWide(drawerRailOpen(window.innerWidth));
		sync();
		query.addEventListener("change", sync);
		return () => query.removeEventListener("change", sync);
	}, []);
	useEffect(() => {
		if (pop === null) return;
		const onDown = (event) => {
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
	useEffect(() => {
		if (edit !== null || pop !== null || returnFocusRef.current === null) return;
		const field = returnFocusRef.current;
		returnFocusRef.current = null;
		rootRef.current?.querySelector(`[data-kb-field="${field}"]`)?.focus();
	}, [edit, pop]);
	const state = statusOfItem(item);
	const stateChips = useMemo(() => {
		const boardNames = data.lists.filter((list) => list.kind === "label" && isStateLabel(list.label ?? "")).map((list) => labelName(list.label));
		return [.../* @__PURE__ */ new Set([...boardNames, ...DEFAULT_STATE_LABELS.map((label) => labelName(label))])].map((name) => {
			const list = data.lists.find((entry) => entry.kind === "label" && entry.label === stateLabel(name));
			return {
				name,
				label: stateLabel(name),
				listId: list?.id ?? `state-${name}`
			};
		});
	}, [data.lists]);
	const mine = item.assignees.includes(meId);
	const events = useMemo(() => [...data.view.events].reverse(), [data.view.events]);
	const progress = useMemo(() => childProgress(data.childItems, data.boardColumns), [data.childItems, data.boardColumns]);
	const progressPct = progress.total === 0 ? 0 : Math.round(progress.done / progress.total * 100);
	const showRailBody = wide || railOpen;
	const dueKind = dueState(item.dueDate, now);
	const dueClass = dueKind === "overdue" ? " due-overdue" : dueKind === "today" ? " due-today" : dueKind === "soon" ? " due-soon" : "";
	const railSummary = [
		state.length > 0 ? stateTitle(state) : "",
		item.assignees.length > 0 ? shortActor(item.assignees[0]) : "",
		item.labels.length > 0 ? `${item.labels.length} label${item.labels.length === 1 ? "" : "s"}` : ""
	].filter((part) => part.length > 0).join(" · ");
	const beginEdit = (field, value) => {
		setFormError(null);
		setEditDraft(value);
		editRef.current = field;
		setEdit(field);
	};
	const cancelEdit = () => {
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
	const commitEdit = () => {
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
		const values = { ...base };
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
	const openPop = (field) => {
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
	const closePop = () => {
		returnFocusRef.current = pop;
		setPop(null);
	};
	const applyPop = () => {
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
	const addChild = () => {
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
	const addLink = () => {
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
	const submitComment = () => {
		const body = commentDraft.trim();
		if (body.length === 0) return;
		setCommentDraft("");
		actions.addComment(body);
	};
	const openDeleteConfirm = () => {
		setDeleteError(null);
		setConfirmDelete(true);
	};
	const cancelDeleteConfirm = () => {
		setDeleteError(null);
		setConfirmDelete(false);
		deleteTriggerRef.current?.focus();
	};
	const deleteNow = async () => {
		setDeleting(true);
		const failure = await actions.remove();
		setDeleting(false);
		if (failure === null) return;
		setDeleteError(failure.error);
	};
	const renderPop = (field) => {
		const pool = field === "assignees" ? assigneePool : labelPool;
		const current = field === "assignees" ? item.assignees : item.labels;
		const query = popQuery.trim();
		const all = field === "labels" ? sortLabels([.../* @__PURE__ */ new Set([...pool, ...current])]) : [.../* @__PURE__ */ new Set([...pool, ...current])];
		const toggle = (list, value) => field === "labels" ? toggleScopedValue(list, value) : toggleValue(list, value);
		const options = all.filter((option) => query.length === 0 ? true : option.toLowerCase().includes(query.toLowerCase()));
		const canAdd = query.length > 0 && !all.includes(query);
		const popDirty = !sameMembers(popSel, current);
		return /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-pop",
			id: `pi-kanban-pop-${field}`,
			role: "dialog",
			"aria-label": `Edit ${field}`,
			ref: popRef,
			onKeyDown: (event) => {
				if (event.key !== "Escape") return;
				event.preventDefault();
				event.stopPropagation();
				closePop();
			},
			children: [
				/* @__PURE__ */ jsx("input", {
					className: "pi-kanban-pop-filter",
					autoFocus: true,
					placeholder: "Filter or add…",
					"aria-label": `Filter ${field}`,
					list: field === "labels" ? "pi-kanban-label-pool" : void 0,
					value: popQuery,
					onChange: (event) => setPopQuery(event.target.value),
					onKeyDown: (event) => {
						if (event.key === "Enter" && query.length > 0) {
							event.preventDefault();
							setPopSel(toggle(popSel, query));
						}
					}
				}),
				options.map((option) => /* @__PURE__ */ jsxs("button", {
					type: "button",
					className: "pi-kanban-pop-opt",
					"data-tone": field === "labels" ? labelTone(option) : void 0,
					"aria-pressed": popSel.includes(option),
					onClick: () => setPopSel(toggle(popSel, option)),
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-pop-check",
							"aria-hidden": "true",
							children: popSel.includes(option) ? "✓" : ""
						}),
						field === "assignees" ? /* @__PURE__ */ jsx("i", {
							className: "pi-kanban-avatar",
							"aria-hidden": "true",
							children: avatarInitial(option)
						}) : /* @__PURE__ */ jsx("i", {
							className: "dot",
							"data-tone": labelTone(option),
							"aria-hidden": "true"
						}),
						field === "assignees" ? shortActor(option) : option
					]
				}, option)),
				canAdd && /* @__PURE__ */ jsxs("button", {
					type: "button",
					className: "pi-kanban-pop-opt",
					"aria-pressed": popSel.includes(query),
					onClick: () => setPopSel(toggle(popSel, query)),
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-pop-check",
							"aria-hidden": "true",
							children: "＋"
						}),
						"Add “",
						query,
						"”"
					]
				}),
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-pop-foot",
					children: [/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn primary",
						disabled: busy || !popDirty,
						onClick: applyPop,
						children: "Apply"
					}), /* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn",
						onClick: closePop,
						children: "Cancel"
					})]
				}),
				field === "labels" && /* @__PURE__ */ jsx("datalist", {
					id: "pi-kanban-label-pool",
					children: pool.map((label) => /* @__PURE__ */ jsx("option", { value: label }, label))
				})
			]
		});
	};
	const editableValue = (field, label, text, value, extra = {}) => edit === field ? extra.input ?? null : /* @__PURE__ */ jsxs("button", {
		type: "button",
		className: `pi-kanban-editable${extra.className ?? ""}`,
		"data-kb-field": field,
		title: extra.title ?? `Edit ${label}`,
		"aria-label": label,
		onClick: () => beginEdit(field, value),
		children: [/* @__PURE__ */ jsx("span", { children: text }), /* @__PURE__ */ jsx("i", {
			className: "pi-kanban-editable-hint",
			"aria-hidden": "true",
			children: /* @__PURE__ */ jsx(PencilIcon, { size: 10 })
		})]
	});
	return /* @__PURE__ */ jsxs("div", {
		ref: rootRef,
		className: "pi-kanban-drawer",
		"data-kanban-detail": item.id,
		role: "dialog",
		"aria-modal": "true",
		tabIndex: -1,
		children: [/* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-head",
			children: [
				/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-drawer-crumb",
					children: [/* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-num",
						children: ["#", item.number]
					}), /* @__PURE__ */ jsx("span", {
						className: "pi-kanban-drawer-project",
						children: item.project
					})]
				}),
				/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn icon",
					title: "Reload from disk",
					"aria-label": "Reload from disk",
					disabled: busy,
					onClick: () => actions.reload(),
					children: /* @__PURE__ */ jsx(ReloadIcon, {})
				}),
				/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn icon",
					title: "Close (Esc)",
					"aria-label": "Close",
					onClick: () => actions.close(),
					children: /* @__PURE__ */ jsx(CloseIcon, {})
				})
			]
		}), /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-drawer-body pi-kanban-detail-body",
			children: [/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-article",
				children: [
					/* @__PURE__ */ jsxs("h2", {
						className: "pi-kanban-detail-h",
						children: [edit === "title" ? /* @__PURE__ */ jsx("input", {
							className: "pi-kanban-title-input",
							autoFocus: true,
							"aria-label": "Title",
							value: editDraft,
							placeholder: "(untitled)",
							onChange: (event) => setEditDraft(event.target.value),
							onBlur: commitEdit,
							onKeyDown: (event) => {
								if (event.key === "Enter") {
									event.preventDefault();
									commitEdit();
								} else if (event.key === "Escape") {
									event.preventDefault();
									cancelEdit();
								}
							}
						}) : /* @__PURE__ */ jsx("button", {
							type: "button",
							className: `pi-kanban-detail-title${item.title.length === 0 ? " empty" : ""}`,
							"data-kb-field": "title",
							title: "Edit title",
							onClick: () => beginEdit("title", item.title),
							children: item.title || "(untitled)"
						}), formError !== null && edit === "title" && /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-hint",
							children: formError
						})]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-detail-meta",
						children: [
							mine ? /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn ghost",
								disabled: busy,
								onClick: () => actions.release(),
								children: "Release"
							}) : /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn ghost",
								disabled: busy,
								onClick: () => actions.claim(),
								children: "Claim"
							}),
							/* @__PURE__ */ jsx("span", { className: "pi-kanban-grow" }),
							item.archived === true && /* @__PURE__ */ jsx("span", {
								className: "pi-kanban-archived",
								title: "closed (archived)",
								children: "closed"
							}),
							/* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn ghost",
								disabled: busy,
								title: item.archived === true ? "Reopen this item (unarchive it)" : "Close this item (hide it from the board)",
								onClick: () => actions.setArchived(item.archived !== true),
								children: item.archived === true ? "Reopen" : "Close"
							}),
							/* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn ghost danger",
								ref: deleteTriggerRef,
								disabled: busy || deleting,
								title: "Delete this item for good…",
								onClick: openDeleteConfirm,
								children: "Delete…"
							})
						]
					}),
					confirmDelete && /* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-confirm",
						role: "alert",
						children: [
							/* @__PURE__ */ jsxs("span", {
								className: "pi-kanban-confirm-title",
								children: [
									"Delete #",
									item.number,
									" “",
									item.title,
									"” for good?"
								]
							}),
							/* @__PURE__ */ jsx("p", {
								className: "pi-kanban-confirm-text",
								children: "The item and its comments are deleted, and every child, link and reference to it is cleaned up. This can not be undone."
							}),
							item.archived !== true && /* @__PURE__ */ jsx("p", {
								className: "pi-kanban-hint",
								children: "Not closed yet — deleting it anyway sends force."
							}),
							deleteError !== null && /* @__PURE__ */ jsx("p", {
								className: "pi-kanban-hint",
								children: deleteError
							}),
							/* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-row end",
								children: [/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-btn",
									autoFocus: true,
									ref: cancelDeleteRef,
									onClick: cancelDeleteConfirm,
									children: "Cancel"
								}), /* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-btn danger",
									disabled: busy || deleting,
									onClick: () => void deleteNow(),
									children: deleting ? "Deleting…" : item.archived === true ? "Delete item" : "Delete anyway"
								})]
							})
						]
					}),
					/* @__PURE__ */ jsx("div", {
						className: "pi-kanban-desc",
						children: edit === "description" ? /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("textarea", {
							className: "pi-kanban-desc-textarea",
							autoFocus: true,
							"aria-label": "Description",
							value: editDraft,
							placeholder: "Add context, acceptance criteria, links… (markdown)",
							onChange: (event) => setEditDraft(event.target.value),
							onKeyDown: (event) => {
								if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
									event.preventDefault();
									commitEdit();
								} else if (event.key === "Escape") {
									event.preventDefault();
									cancelEdit();
								}
							}
						}), /* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-desc-editrow",
							children: [
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-btn primary",
									disabled: busy,
									onClick: commitEdit,
									children: "Save"
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-btn",
									disabled: busy,
									onClick: cancelEdit,
									children: "Cancel"
								}),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-muted",
									children: "Ctrl+Enter saves · Esc cancels"
								})
							]
						})] }) : /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("div", {
							className: "pi-kanban-desc-actions",
							children: /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-pencil",
								"data-kb-field": "description",
								title: "Edit description",
								"aria-label": "Edit description",
								onClick: () => beginEdit("description", item.description ?? ""),
								children: /* @__PURE__ */ jsx(PencilIcon, {})
							})
						}), item.description.trim().length === 0 ? /* @__PURE__ */ jsxs("button", {
							type: "button",
							className: "pi-kanban-desc-empty",
							onClick: () => beginEdit("description", ""),
							children: [/* @__PURE__ */ jsx(PencilIcon, {}), "No description — add one"]
						}) : /* @__PURE__ */ jsx(Markdown, { text: item.description })] })
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-dc-section",
						children: [
							/* @__PURE__ */ jsxs("span", {
								className: "pi-kanban-section-title",
								children: ["Children", progress.total > 0 && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-progress",
									title: `${progress.done}/${progress.total} done`,
									children: /* @__PURE__ */ jsx("i", { style: { width: `${progressPct}%` } })
								}), /* @__PURE__ */ jsxs("span", {
									className: "pi-kanban-muted",
									children: [
										progress.done,
										"/",
										progress.total
									]
								})] })]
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
											className: "pi-kanban-btn ghost danger",
											title: "Remove the parent link",
											disabled: busy,
											onClick: () => actions.removeChild(child.number),
											children: "✕"
										})
									]
								}, child.number))
							}),
							adding === "child" ? /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-composer-row",
								children: [
									/* @__PURE__ */ jsx("input", {
										className: "pi-kanban-input",
										autoFocus: true,
										value: childDraft,
										placeholder: "item # to adopt",
										"aria-label": "Child item number",
										size: 10,
										inputMode: "numeric",
										onChange: (event) => setChildDraft(event.target.value),
										onKeyDown: (event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												addChild();
											} else if (event.key === "Escape") {
												event.preventDefault();
												setFormError(null);
												setAdding(null);
											}
										}
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn",
										disabled: busy,
										onClick: addChild,
										children: "Add child"
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn ghost",
										onClick: () => {
											setFormError(null);
											setAdding(null);
										},
										children: "Cancel"
									}),
									formError !== null && /* @__PURE__ */ jsx("span", {
										className: "pi-kanban-hint",
										children: formError
									})
								]
							}) : /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn ghost",
								onClick: () => {
									setFormError(null);
									setAdding("child");
								},
								children: "+ Add child"
							})
						]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-dc-section",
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
											className: "pi-kanban-label plain",
											"data-tone": "dim",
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
											className: "pi-kanban-btn ghost danger",
											title: "Remove this link",
											disabled: busy,
											onClick: () => actions.unlink(link.type, link.item),
											children: "✕"
										})
									]
								}, `${link.type}:${link.item}`))
							}),
							adding === "link" ? /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-composer-row",
								children: [
									/* @__PURE__ */ jsx("input", {
										className: "pi-kanban-input",
										value: linkType,
										title: "Link type (related, blocks, dup…)",
										"aria-label": "Link type",
										size: 7,
										onChange: (event) => setLinkType(event.target.value)
									}),
									/* @__PURE__ */ jsx("input", {
										className: "pi-kanban-input",
										autoFocus: true,
										value: linkDraft,
										placeholder: "item #",
										"aria-label": "Linked item number",
										size: 7,
										inputMode: "numeric",
										onChange: (event) => setLinkDraft(event.target.value),
										onKeyDown: (event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												addLink();
											} else if (event.key === "Escape") {
												event.preventDefault();
												setFormError(null);
												setAdding(null);
											}
										}
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn",
										disabled: busy,
										onClick: addLink,
										children: "Link"
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn ghost",
										onClick: () => {
											setFormError(null);
											setAdding(null);
										},
										children: "Cancel"
									}),
									formError !== null && /* @__PURE__ */ jsx("span", {
										className: "pi-kanban-hint",
										children: formError
									})
								]
							}) : /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn ghost",
								onClick: () => {
									setFormError(null);
									setAdding("link");
								},
								children: "+ Link"
							})
						]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-dc-section",
						children: [
							/* @__PURE__ */ jsxs("span", {
								className: "pi-kanban-section-title",
								children: ["Comments", /* @__PURE__ */ jsx("span", {
									className: "pi-kanban-col-count",
									children: item.comments
								})]
							}),
							data.view.comments.length === 0 ? /* @__PURE__ */ jsx("span", {
								className: "pi-kanban-comment-empty",
								children: "No comments yet."
							}) : /* @__PURE__ */ jsx("div", {
								className: "pi-kanban-list",
								children: data.view.comments.map((comment, index) => /* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-comment",
									children: [/* @__PURE__ */ jsx("i", {
										className: `pi-kanban-avatar lg${comment.actor.id === meId ? " mine" : ""}`,
										title: comment.actor.id,
										"aria-hidden": "true",
										children: avatarInitial(comment.actor.id)
									}), /* @__PURE__ */ jsxs("div", {
										className: "pi-kanban-comment-main",
										children: [/* @__PURE__ */ jsxs("div", {
											className: "pi-kanban-comment-head",
											children: [/* @__PURE__ */ jsx("span", {
												className: "pi-kanban-comment-actor",
												title: comment.actor.id,
												children: comment.actor.name
											}), /* @__PURE__ */ jsx("span", {
												title: isoDateTime(comment.ts),
												children: formatAgo(comment.ts, now)
											})]
										}), /* @__PURE__ */ jsx("div", {
											className: "pi-kanban-comment-body",
											children: /* @__PURE__ */ jsx(Markdown, { text: comment.body })
										})]
									})]
								}, `${comment.ts}-${index}`))
							}),
							/* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-composer",
								children: [/* @__PURE__ */ jsx("textarea", {
									className: "pi-kanban-textarea",
									value: commentDraft,
									"aria-label": "Comment",
									placeholder: "Write a comment… (Ctrl+Enter)",
									enterKeyHint: "enter",
									onFocus: (event) => {
										const node = event.currentTarget;
										window.setTimeout(() => node.scrollIntoView({
											block: "center",
											behavior: "smooth"
										}), 260);
									},
									onChange: (event) => setCommentDraft(event.target.value),
									onKeyDown: (event) => {
										if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
											event.preventDefault();
											submitComment();
										}
									}
								}), /* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-composer-row",
									children: [/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn primary",
										disabled: busy || commentDraft.trim().length === 0,
										onClick: submitComment,
										children: busy ? "Commenting…" : "Comment"
									}), /* @__PURE__ */ jsx("span", {
										className: "pi-kanban-muted",
										children: "Ctrl+Enter sends"
									})]
								})]
							})
						]
					}),
					/* @__PURE__ */ jsxs("details", {
						className: "pi-kanban-details pi-kanban-dc-section",
						children: [/* @__PURE__ */ jsxs("summary", { children: ["History", /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-muted",
							children: events.length
						})] }), events.length === 0 ? /* @__PURE__ */ jsx("span", {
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
					})
				]
			}), /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-rail",
				children: [/* @__PURE__ */ jsxs("button", {
					type: "button",
					className: "pi-kanban-rail-summary",
					"aria-expanded": showRailBody,
					onClick: () => setRailOpen((open) => !open),
					children: ["Properties", /* @__PURE__ */ jsx("span", {
						className: "pi-kanban-muted",
						children: railSummary
					})]
				}), showRailBody && /* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-rail-body",
					children: [
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-rail-group",
							children: [/* @__PURE__ */ jsx("div", {
								className: "pi-kanban-rail-head",
								children: /* @__PURE__ */ jsx("span", {
									className: "pi-kanban-rail-label",
									children: "State"
								})
							}), /* @__PURE__ */ jsx("div", {
								className: "pi-kanban-state-chips",
								role: "group",
								"aria-label": "State",
								children: stateChips.map((chip) => /* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-state-chip",
									"aria-pressed": state === chip.name,
									disabled: busy || state === chip.name,
									title: state === chip.name ? `${chip.label} — current state` : `Move to ${chip.label}`,
									onClick: () => actions.moveToList(chip.listId),
									children: [/* @__PURE__ */ jsx("i", {
										className: "pi-kanban-col-dot",
										"data-tone": labelTone(chip.label),
										"aria-hidden": "true"
									}), stateTitle(chip.name)]
								}, chip.name))
							})]
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-rail-group",
							children: [
								/* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-rail-head",
									children: [/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-rail-label",
										children: "Assignees"
									}), /* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-rail-edit",
										"data-kb-field": "assignees",
										"data-kb-pop-toggle": "assignees",
										"aria-label": "Edit assignees",
										"aria-haspopup": "dialog",
										"aria-controls": pop === "assignees" ? "pi-kanban-pop-assignees" : void 0,
										"aria-expanded": pop === "assignees",
										title: "Edit assignees",
										onClick: () => openPop("assignees"),
										children: /* @__PURE__ */ jsx(PencilIcon, { size: 10 })
									})]
								}),
								/* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-chiplist",
									children: [item.assignees.map((assignee) => /* @__PURE__ */ jsxs("button", {
										type: "button",
										className: `pi-kanban-chip-btn${assignee === meId ? " mine" : ""}`,
										"data-kb-pop-toggle": "assignees",
										title: `${assignee} — edit assignees`,
										"aria-haspopup": "dialog",
										"aria-controls": pop === "assignees" ? "pi-kanban-pop-assignees" : void 0,
										onClick: () => openPop("assignees"),
										children: [/* @__PURE__ */ jsx("i", {
											className: "pi-kanban-avatar",
											"aria-hidden": "true",
											children: avatarInitial(assignee)
										}), shortActor(assignee)]
									}, assignee)), item.assignees.length === 0 && /* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-editable empty",
										"data-kb-pop-toggle": "assignees",
										"aria-label": "Assignees",
										title: "Edit assignees",
										"aria-haspopup": "dialog",
										"aria-controls": pop === "assignees" ? "pi-kanban-pop-assignees" : void 0,
										onClick: () => openPop("assignees"),
										children: /* @__PURE__ */ jsx("span", { children: "—" })
									})]
								}),
								pop === "assignees" && renderPop("assignees")
							]
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-rail-group",
							children: [
								/* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-rail-head",
									children: [/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-rail-label",
										children: "Labels"
									}), /* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-rail-edit",
										"data-kb-field": "labels",
										"data-kb-pop-toggle": "labels",
										"aria-label": "Edit labels",
										"aria-haspopup": "dialog",
										"aria-controls": pop === "labels" ? "pi-kanban-pop-labels" : void 0,
										"aria-expanded": pop === "labels",
										title: "Edit labels",
										onClick: () => openPop("labels"),
										children: /* @__PURE__ */ jsx(PencilIcon, { size: 10 })
									})]
								}),
								/* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-chiplist",
									children: [item.labels.map((label) => /* @__PURE__ */ jsx("button", {
										type: "button",
										className: labelChipClass("pi-kanban-chip-btn", label),
										"data-tone": labelTone(label),
										"data-kb-pop-toggle": "labels",
										title: `${label} — edit labels`,
										"aria-haspopup": "dialog",
										"aria-controls": pop === "labels" ? "pi-kanban-pop-labels" : void 0,
										onClick: () => openPop("labels"),
										children: /* @__PURE__ */ jsx(LabelChipBody, { label })
									}, label)), item.labels.length === 0 && /* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-editable empty",
										"data-kb-pop-toggle": "labels",
										"aria-label": "Labels",
										title: "Edit labels",
										"aria-haspopup": "dialog",
										"aria-controls": pop === "labels" ? "pi-kanban-pop-labels" : void 0,
										onClick: () => openPop("labels"),
										children: /* @__PURE__ */ jsx("span", { children: "—" })
									})]
								}),
								pop === "labels" && renderPop("labels")
							]
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-rail-group",
							children: [
								/* @__PURE__ */ jsx("div", {
									className: "pi-kanban-rail-head",
									children: /* @__PURE__ */ jsx("span", {
										className: "pi-kanban-rail-label",
										children: "Fields"
									})
								}),
								/* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-rail-rows",
									children: [
										/* @__PURE__ */ jsx("span", {
											className: "pi-kanban-rail-key",
											children: "Weight"
										}),
										editableValue("weight", "Weight", item.weight === void 0 ? "—" : String(item.weight), item.weight === void 0 ? "" : String(item.weight), {
											className: item.weight === void 0 ? " empty" : "",
											input: /* @__PURE__ */ jsx("input", {
												className: "pi-kanban-inline-input",
												autoFocus: true,
												inputMode: "decimal",
												"aria-label": "Weight",
												value: editDraft,
												placeholder: "—",
												onChange: (event) => setEditDraft(event.target.value),
												onBlur: commitEdit,
												onKeyDown: (event) => {
													if (event.key === "Enter") {
														event.preventDefault();
														commitEdit();
													} else if (event.key === "Escape") {
														event.preventDefault();
														cancelEdit();
													}
												}
											})
										}),
										/* @__PURE__ */ jsx("span", {
											className: "pi-kanban-rail-key",
											children: "Start"
										}),
										editableValue("startDate", "Start", item.startDate ?? "—", item.startDate ?? "", {
											className: (item.startDate ?? "").length === 0 ? " empty" : "",
											input: /* @__PURE__ */ jsx("input", {
												className: "pi-kanban-inline-input",
												autoFocus: true,
												type: "date",
												"aria-label": "Start date",
												value: editDraft,
												onChange: (event) => setEditDraft(event.target.value),
												onBlur: commitEdit,
												onKeyDown: (event) => {
													if (event.key === "Enter") {
														event.preventDefault();
														commitEdit();
													} else if (event.key === "Escape") {
														event.preventDefault();
														cancelEdit();
													}
												}
											})
										}),
										/* @__PURE__ */ jsx("span", {
											className: "pi-kanban-rail-key",
											children: "Due"
										}),
										editableValue("dueDate", "Due", dueLabel(item.dueDate, now), item.dueDate ?? "", {
											className: dueClass,
											title: item.dueDate === void 0 ? "Edit the due date" : `Edit the due date (${item.dueDate})`,
											input: /* @__PURE__ */ jsx("input", {
												className: "pi-kanban-inline-input",
												autoFocus: true,
												type: "date",
												"aria-label": "Due date",
												value: editDraft,
												onChange: (event) => setEditDraft(event.target.value),
												onBlur: commitEdit,
												onKeyDown: (event) => {
													if (event.key === "Enter") {
														event.preventDefault();
														commitEdit();
													} else if (event.key === "Escape") {
														event.preventDefault();
														cancelEdit();
													}
												}
											})
										}),
										/* @__PURE__ */ jsx("span", {
											className: "pi-kanban-rail-key",
											children: "Parent"
										}),
										edit === "parent" ? /* @__PURE__ */ jsx("input", {
											className: "pi-kanban-inline-input",
											autoFocus: true,
											inputMode: "numeric",
											"aria-label": "Parent item number",
											placeholder: "item #",
											value: editDraft,
											onChange: (event) => setEditDraft(event.target.value),
											onBlur: commitEdit,
											onKeyDown: (event) => {
												if (event.key === "Enter") {
													event.preventDefault();
													commitEdit();
												} else if (event.key === "Escape") {
													event.preventDefault();
													cancelEdit();
												}
											}
										}) : data.parentItem !== null ? /* @__PURE__ */ jsxs("div", {
											className: "pi-kanban-composer-row",
											children: [/* @__PURE__ */ jsx("button", {
												type: "button",
												className: "pi-kanban-editable",
												"data-kb-field": "parent",
												title: "Open the parent item",
												onClick: () => actions.openItem(item.project, data.parentItem.number),
												children: /* @__PURE__ */ jsxs("span", { children: [
													"#",
													data.parentItem.number,
													" ",
													data.parentItem.title || "(untitled)"
												] })
											}), /* @__PURE__ */ jsx("button", {
												type: "button",
												className: "pi-kanban-btn ghost danger",
												title: "Clear the parent",
												disabled: busy,
												onClick: () => actions.setParent(null),
												children: "✕"
											})]
										}) : /* @__PURE__ */ jsxs("button", {
											type: "button",
											className: "pi-kanban-editable empty",
											"data-kb-field": "parent",
											"aria-label": "Parent",
											title: "Set a parent item",
											onClick: () => beginEdit("parent", ""),
											children: [/* @__PURE__ */ jsx("span", { children: "—" }), /* @__PURE__ */ jsx("i", {
												className: "pi-kanban-editable-hint",
												"aria-hidden": "true",
												children: /* @__PURE__ */ jsx(PencilIcon, { size: 10 })
											})]
										})
									]
								}),
								formError !== null && edit !== null && edit !== "description" && edit !== "title" && /* @__PURE__ */ jsx("span", {
									className: "pi-kanban-hint",
									children: formError
								})
							]
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-rail-foot",
							children: [/* @__PURE__ */ jsxs("div", {
								title: isoDateTime(item.updatedAt),
								children: [
									"rev ",
									item.rev,
									" · updated ",
									formatAgo(item.updatedAt, now),
									" by ",
									item.updatedBy.name
								]
							}), /* @__PURE__ */ jsxs("div", {
								title: isoDateTime(item.createdAt),
								children: [
									"created ",
									formatAgo(item.createdAt, now),
									" by ",
									item.createdBy.name
								]
							})]
						})
					]
				})]
			})]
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
/** The four empty screens (no projects / unknown project / no items / filtered out). */
function EmptyState({ icon, title, children, action }) {
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban-empty",
		children: [
			/* @__PURE__ */ jsx("span", {
				className: "pi-kanban-empty-icon",
				"aria-hidden": "true",
				children: icon
			}),
			/* @__PURE__ */ jsx("h3", { children: title }),
			children,
			action !== void 0 && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-row",
				children: action
			})
		]
	});
}
/** Five skeleton columns for the first board load (cards ≈ real card height). */
function BoardSkeleton() {
	return /* @__PURE__ */ jsx("div", {
		className: "pi-kanban-board",
		"data-kanban-loading": "",
		"aria-hidden": "true",
		children: [
			0,
			1,
			2,
			3,
			4
		].map((column) => /* @__PURE__ */ jsxs("div", {
			className: "pi-kanban-col",
			children: [/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-col-head",
				children: [/* @__PURE__ */ jsx("i", {
					className: "pi-kanban-col-dot",
					"data-tone": "dim"
				}), /* @__PURE__ */ jsx("span", {
					className: "pi-kanban-skel",
					style: {
						width: 64,
						height: 10
					}
				})]
			}), /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-col-items",
				children: [
					0,
					1,
					2
				].map((card) => /* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-card pi-kanban-card-skel",
					children: [
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-skel",
							style: {
								width: 36,
								height: 9
							}
						}),
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-skel",
							style: {
								width: "85%",
								height: 11
							}
						}),
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-skel",
							style: {
								width: "55%",
								height: 9
							}
						})
					]
				}, card))
			})]
		}, column))
	});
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
function swallowLiftClick() {
	let timer = 0;
	function disarm() {
		window.removeEventListener("click", swallow, true);
		window.removeEventListener("pointerdown", disarm, true);
		window.removeEventListener("touchstart", disarm, true);
		if (timer !== 0) window.clearTimeout(timer);
		timer = 0;
	}
	function swallow(event) {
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
function useMediaQuery(query) {
	const [matches, setMatches] = useState(() => typeof window === "undefined" ? false : window.matchMedia(query).matches);
	useEffect(() => {
		const list = window.matchMedia(query);
		const sync = () => setMatches(list.matches);
		sync();
		list.addEventListener("change", sync);
		return () => list.removeEventListener("change", sync);
	}, [query]);
	return matches;
}
function KanbanPanel({ plugin, host }) {
	const [selected, setSelected] = useState("");
	const [search, setSearch] = useState("");
	const [q, setQ] = useState("");
	const [assigneeFilter, setAssigneeFilter] = useState("");
	const [labelFilter, setLabelFilter] = useState("");
	const [showClosedLocal, setShowClosedLocal] = useState(false);
	const [listMenuOpen, setListMenuOpen] = useState(false);
	const [payload, setPayload] = useState(null);
	const [error, setError] = useState(null);
	const [notice, setNotice] = useState(null);
	const [busy, setBusy] = useState(false);
	const [detail, setDetail] = useState(null);
	const [cardDelete, setCardDelete] = useState(null);
	const [cardDeleteError, setCardDeleteError] = useState(null);
	const [confirmInDrawer, setConfirmInDrawer] = useState(false);
	const [draftDirty, setDraftDirty] = useState(false);
	/** state + labels preselected by a list header `+` (a state/label list) */
	const [newItemPreset, setNewItemPreset] = useState({
		state: DEFAULT_STATE,
		labels: []
	});
	const [itemData, setItemData] = useState(null);
	const [itemError, setItemError] = useState(null);
	const [form, setForm] = useState(null);
	const [base, setBase] = useState(null);
	const [drag, setDrag] = useState(null);
	const [now, setNow] = useState(() => Date.now());
	const mobile = useMediaQuery(MOBILE_QUERY);
	/** the column the column strip highlights (follows a swipe, set by a tab tap) */
	const [activeColumn, setActiveColumn] = useState(0);
	/** the move sheet: which item it is asking about */
	const [sheet, setSheet] = useState(null);
	/** the filters sheet (the toolbar's row 2 shown as a bottom sheet) */
	const [filtersOpen, setFiltersOpen] = useState(false);
	const boardRef = useRef(null);
	const listMenuRef = useRef(null);
	const listMenuBtnRef = useRef(null);
	const sheetRef = useRef(null);
	const navRef = useRef(null);
	const filtersRef = useRef(null);
	const filterBtnRef = useRef(null);
	/** rAF handle of the board's scroll handler (one state update per frame) */
	const scrollFrameRef = useRef(0);
	/** the `⋮` button that opened the move sheet: focus goes back there on close */
	const sheetTriggerRef = useRef(null);
	/** cancel handle of the running long-press (a touch drag replacement) */
	const pressCancelRef = useRef(null);
	/** timestamp of the last long press: the click it still emits must be swallowed */
	const longPressAtRef = useRef(0);
	const genRef = useRef(0);
	const lastPushRef = useRef(0);
	const dragRef = useRef(null);
	const lastDragEndRef = useRef(0);
	const payloadRef = useRef(null);
	const detailRef = useRef(null);
	/** `project#number` of a delete that is in flight: a pushed frame reloading it
	* must close the drawer without a second "is gone" toast. */
	const deletingRef = useRef(null);
	const hostRef = useRef(host);
	hostRef.current = host;
	payloadRef.current = payload;
	detailRef.current = detail;
	useEffect(() => {
		const timer = setTimeout(() => setQ(normalizeQuery(search)), SEARCH_DEBOUNCE_MS);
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
			if (raw.ok !== true) {
				const current = isRecord(raw.current) ? raw.current : void 0;
				return {
					ok: false,
					code: typeof raw.code === "string" ? raw.code : "rpc-failed",
					error: typeof raw.error === "string" ? raw.error : `${method} failed`,
					...current === void 0 ? {} : { current },
					...typeof raw.items === "number" ? { items: raw.items } : {}
				};
			}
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
		const params = { scope: selected.length > 0 ? "project" : "all" };
		if (selected.length > 0) params.project = selected;
		const filter = {};
		if (q.length > 0) filter.q = q;
		if (assigneeFilter.length > 0) filter.assignee = assigneeFilter;
		if (labelFilter.length > 0) filter.label = labelFilter;
		if (showClosedLocal && selected.length === 0) filter.includeArchived = true;
		if (Object.keys(filter).length > 0) params.filter = filter;
		return params;
	}, [
		selected,
		q,
		assigneeFilter,
		labelFilter,
		showClosedLocal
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
		const generation = ++genRef.current;
		const query = { scope: selected.length > 0 ? "project" : "all" };
		if (selected.length > 0) query.project = selected;
		if (q.length > 0) query.q = q;
		if (assigneeFilter.length > 0) query.assignee = assigneeFilter;
		if (labelFilter.length > 0) query.label = labelFilter;
		if (showClosedLocal && selected.length === 0) query.includeArchived = "1";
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
		selected,
		q,
		assigneeFilter,
		labelFilter,
		showClosedLocal,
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
			if (reply.code === "not-found") {
				const key = itemKeyOf(target.project, target.number);
				const current = detailRef.current;
				if (current !== null && current.kind === "item" && current.project === target.project && current.number === target.number) {
					setDetail(null);
					if (deletingRef.current !== key) hostRef.current.toast(`${key} is gone — it was deleted`, "info");
				}
				return;
			}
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
			expectedRev: item.rev
		};
		if (plan.list !== void 0) params.list = plan.list;
		else if (plan.status !== void 0) params.status = plan.status;
		else return false;
		if (plan.order !== void 0) params.order = plan.order;
		return await run("move", params, { conflictReload: true }) !== null;
	}, [run]);
	/**
	* The List Options write: a project view persists the board config (so the
	* next load, another browser and the CLI agree — `projects.json` is watched,
	* so the SSE stream pushes the new frame by itself), the global overview has
	* no board to write and toggles its local closed fallback.
	*/
	const setClosedList = useCallback((next) => {
		if (selected.length > 0) {
			run("project_update", {
				project: selected,
				patch: { board: { showClosedList: next } }
			});
			return;
		}
		setShowClosedLocal(next);
	}, [run, selected]);
	const setOpenList = useCallback((next) => {
		if (selected.length === 0) return;
		run("project_update", {
			project: selected,
			patch: { board: { showOpenList: next } }
		});
	}, [run, selected]);
	/**
	* Delete an item for good through the `delete` RPC. A closed item goes as it
	* is; anything else sends `force: true` (the confirmations say so first).
	* Returns the failure to render inline, or null when the item is gone — then
	* the board is refetched and a drawer showing that item closes.
	*/
	const performDelete = useCallback(async (item) => {
		const key = itemKeyOf(item.project, item.number);
		const params = {
			project: item.project,
			number: item.number,
			expectedRev: item.rev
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
		if (current !== null && current.kind === "item" && current.project === item.project && current.number === item.number) setDetail(null);
		setCardDelete(null);
		setCardDeleteError(null);
		setNotice(null);
		fetchBoard(genRef.current);
		hostRef.current.toast(`Deleted ${key}`, "success");
		deletingRef.current = null;
		return null;
	}, [
		call,
		fetchBoard,
		reportFailure
	]);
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
			const column = view.board.columns.find((entry) => entry.id === dropTarget.column);
			if (column === void 0) {
				const text = `no list "${dropTarget.column}" on this board`;
				setNotice(text);
				hostRef.current.toast(text, "error");
				return;
			}
			const columnItems = column.items.map((entry) => ({
				project: entry.project,
				number: entry.number,
				status: entry.status,
				order: entry.order
			}));
			const plan = planListMove({
				scope: view.scope,
				item: {
					project: item.project,
					number: item.number,
					status: item.status,
					order: item.order,
					labels: item.labels,
					...item.archived === true ? { archived: true } : {}
				},
				targetList: column,
				index: dropTarget.index,
				columnItems
			});
			if (!plan.ok) {
				setNotice(plan.error);
				hostRef.current.toast(plan.error, "error");
				return;
			}
			if (plan.noop) return;
			performMove(item, {
				list: column.id,
				...plan.order === void 0 ? {} : { order: plan.order }
			});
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
	const startLongPress = useCallback((event, item) => {
		pressCancelRef.current?.();
		const startX = event.clientX;
		const startY = event.clientY;
		let timer = 0;
		/** the press has been held long enough: it opens on release now */
		let armed = false;
		const abort = () => {
			if (timer !== 0) window.clearTimeout(timer);
			timer = 0;
			armed = false;
			window.removeEventListener("pointerup", onUp);
			window.removeEventListener("pointercancel", onCancel);
			window.removeEventListener("pointermove", slop);
			pressCancelRef.current = null;
		};
		const slop = (move) => {
			if (Math.abs(move.clientX - startX) > LONG_PRESS_SLOP_PX || Math.abs(move.clientY - startY) > LONG_PRESS_SLOP_PX) abort();
		};
		const open = () => {
			abort();
			longPressAtRef.current = Date.now();
			swallowLiftClick();
			if (typeof navigator.vibrate === "function") navigator.vibrate(8);
			sheetTriggerRef.current = null;
			setSheet({
				project: item.project,
				number: item.number
			});
		};
		function onUp() {
			if (armed) open();
			else abort();
		}
		function onCancel() {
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
	}, []);
	const beginDrag = useCallback((event, item) => {
		if (event.button !== 0) return;
		if (event.pointerType === "touch") {
			startLongPress(event, item);
			return;
		}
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
	}, [startLongPress]);
	const moveByColumn = useCallback((item, delta) => {
		const view = payloadRef.current;
		if (view === null) return;
		const columns = view.board.columns.filter((column) => column.id !== "unknown");
		if (columns.length === 0) return;
		let currentIndex = columns.findIndex((column) => column.kind === "label" && itemInList(item, column));
		if (currentIndex < 0) currentIndex = columns.findIndex((column) => itemInList(item, column));
		const nextIndex = Math.max(0, Math.min(columns.length - 1, (currentIndex < 0 ? 0 : currentIndex) + delta));
		const target = columns[nextIndex];
		if (target === void 0 || nextIndex === currentIndex) return;
		const plan = listDropPlan(columns, target.id, item);
		if (plan === null) {
			setNotice(`no list "${target.id}" on this board`);
			return;
		}
		if (plan.noop) return;
		const key = itemKeyOf(item.project, item.number);
		const card = boardRef.current?.querySelector(`[data-kanban-card="${key}"]`);
		const hadFocus = card !== null && card !== void 0 && document.activeElement === card;
		performMove(item, { list: target.id }).then(() => {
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
	/** A click right after a drag — or right after the long press that opened the
	* move sheet — is the tail of that gesture, not an open request. */
	const openFromBoard = useCallback((project, number) => {
		if (Date.now() - lastDragEndRef.current < 400) return;
		if (Date.now() - longPressAtRef.current < 600) return;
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
			save: (values) => {
				const current = values ?? form;
				if (current === null || base === null) return;
				const problem = validateForm(current);
				if (problem !== null) {
					setNotice(problem);
					return;
				}
				const patch = patchFromForm(base, current);
				if (Object.keys(patch).length === 0) return;
				run("update", {
					...target,
					patch,
					expectedRev: item.rev
				}, { conflictReload: true });
			},
			moveToList: (listId) => {
				performMove(item, { list: listId });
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
			remove: () => performDelete(item),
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
		performDelete,
		performMove,
		run
	]);
	useEffect(() => {
		if (detail === null && cardDelete === null) return;
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			if (cardDelete !== null) {
				event.preventDefault();
				setCardDelete(null);
				setCardDeleteError(null);
				return;
			}
			if (confirmInDrawer) return;
			const inField = (node) => node instanceof HTMLElement && (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT");
			if (inField(event.target) || inField(document.activeElement)) return;
			setDetail(null);
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [
		detail,
		cardDelete,
		confirmInDrawer
	]);
	useEffect(() => {
		if (!listMenuOpen) return;
		const onDown = (event) => {
			const target = event.target;
			if (!(target instanceof Element)) return;
			if (listMenuRef.current !== null && listMenuRef.current.contains(target)) return;
			setListMenuOpen(false);
		};
		const onKeyDown = (event) => {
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
	const meId = payload?.actor.id ?? "";
	const projects = payload?.projects ?? [];
	const listOptions = listOptionsOf(payload);
	const globalView = selected.length === 0;
	/** the Closed list is showing (or, in the global view, the local fallback is on) */
	const closedShown = listOptions.showClosedList || globalView && showClosedLocal;
	const closedActionLabel = globalView ? "Show closed items" : "Show Closed list";
	const closedActionTitle = globalView ? "Global view: shows closed items in every list — select a project to use its Closed list" : "Show the Closed list";
	const filters = useMemo(() => ({
		q,
		assignee: assigneeFilter,
		label: labelFilter
	}), [
		q,
		assigneeFilter,
		labelFilter
	]);
	const activeFilters = activeFilterCount(filters);
	const sortedLabelPool = useMemo(() => sortLabels(payload?.labels ?? []), [payload]);
	const stateLabelOptions = sortedLabelPool.filter((label) => isStateLabel(label));
	const plainLabelOptions = sortedLabelPool.filter((label) => !isStateLabel(label));
	const stale = payload !== null && now - lastPushRef.current > STALE_AFTER_MS;
	const liveState = error !== null ? "err" : stale ? "stale" : "live";
	const liveLabel = liveState === "err" ? "offline" : liveState === "stale" ? "reconnecting" : "live";
	const drawerVisible = detail !== null && !(detail.kind === "new" && payload === null);
	const clearFilters = () => {
		setSearch("");
		setQ("");
		setAssigneeFilter("");
		setLabelFilter("");
	};
	const closeFilters = useCallback(() => {
		setFiltersOpen(false);
		filterBtnRef.current?.focus();
	}, []);
	/** scroll the board to a column and highlight its tab (the tab strip's click) */
	const jumpToColumn = useCallback((index) => {
		const board = boardRef.current;
		const count = payloadRef.current?.board.columns.length ?? 0;
		if (board === null || count <= 0) return;
		const target = Math.max(0, Math.min(count - 1, index));
		setActiveColumn(target);
		const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		board.scrollTo({
			left: columnScrollLeft({
				index: target,
				viewportWidth: window.innerWidth,
				columnCount: count
			}),
			behavior: reduced ? "auto" : "smooth"
		});
	}, []);
	/** a swipe moves the board: follow it with the column strip (rAF throttled) */
	const onBoardScroll = useCallback(() => {
		if (scrollFrameRef.current !== 0) return;
		scrollFrameRef.current = window.requestAnimationFrame(() => {
			scrollFrameRef.current = 0;
			const board = boardRef.current;
			const count = payloadRef.current?.board.columns.length ?? 0;
			if (board === null || count <= 0) return;
			const index = columnIndexFromScroll({
				scrollLeft: board.scrollLeft,
				viewportWidth: window.innerWidth,
				columnCount: count
			});
			setActiveColumn((current) => current === index ? current : index);
		});
	}, []);
	/** move an item from the sheet: the same `move` RPC as a drag, then toast + follow */
	const moveFromSheet = useCallback(async (item, target) => {
		if (target.disabled || target.current) return;
		const key = itemKeyOf(item.project, item.number);
		if (!await performMove(item, { list: target.id })) return;
		sheetTriggerRef.current = null;
		setSheet(null);
		hostRef.current.toast(`${key} → ${target.name}`, "success");
		const targetIndex = (payloadRef.current?.board.columns ?? []).findIndex((column) => column.id === target.id);
		if (targetIndex >= 0) jumpToColumn(targetIndex);
		if (targetIndex < 0) return;
		window.requestAnimationFrame(() => {
			const tabs = navRef.current?.querySelectorAll(".pi-kanban-cols-tab");
			if (tabs === void 0 || tabs.length === 0) return;
			const tab = tabs[Math.max(0, Math.min(tabs.length - 1, targetIndex))];
			if (document.activeElement === document.body || document.activeElement === null) tab?.focus({ preventScroll: true });
		});
	}, [jumpToColumn, performMove]);
	useEffect(() => {
		if (sheet === null) return;
		sheetRef.current?.focus();
		const onKeyDown = (event) => {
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
			trigger?.focus({ preventScroll: true });
		};
	}, [sheet]);
	useEffect(() => {
		if (!filtersOpen) return;
		filtersRef.current?.focus();
		const onKeyDown = (event) => {
			if (event.key !== "Escape") return;
			event.preventDefault();
			event.stopPropagation();
			setFiltersOpen(false);
			filterBtnRef.current?.focus();
		};
		window.addEventListener("keydown", onKeyDown, true);
		return () => window.removeEventListener("keydown", onKeyDown, true);
	}, [filtersOpen]);
	useEffect(() => {
		if (sheet === null || payload === null) return;
		if (findItemInBoard(payload.board, sheet.project, sheet.number) === null) setSheet(null);
	}, [payload, sheet]);
	useEffect(() => {
		if (mobile) return;
		setFiltersOpen(false);
		setSheet(null);
	}, [mobile]);
	useEffect(() => {
		if (!mobile) return;
		const nav = navRef.current;
		if (nav === null) return;
		const tab = nav.querySelector(".pi-kanban-cols-tab[aria-current=\"true\"]");
		if (tab === null) return;
		const left = tab.offsetLeft;
		const right = left + tab.offsetWidth;
		if (left < nav.scrollLeft) nav.scrollLeft = left;
		else if (right > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right - nav.clientWidth;
	}, [activeColumn, mobile]);
	useEffect(() => () => {
		pressCancelRef.current?.();
		if (scrollFrameRef.current !== 0) window.cancelAnimationFrame(scrollFrameRef.current);
	}, []);
	/** open the new-item drawer, optionally preset from a list header `+` */
	const openNewItem = (column) => {
		let state = DEFAULT_STATE;
		let labels = [];
		if (column !== void 0 && column !== null && column.kind === "label") {
			const label = column.label ?? "";
			if (isStateLabel(label)) state = labelName(label);
			else if (label.length > 0) labels = [label];
		}
		setNewItemPreset({
			state,
			labels
		});
		setDetail({ kind: "new" });
	};
	const renderEmpty = (view, kind) => {
		if (kind === "no-projects") return /* @__PURE__ */ jsxs(EmptyState, {
			icon: /* @__PURE__ */ jsx(ColumnsIcon, { size: 32 }),
			title: "Create your first project",
			action: /* @__PURE__ */ jsx("button", {
				type: "button",
				className: "pi-kanban-btn primary",
				onClick: () => setDetail({ kind: "project-new" }),
				children: "New project"
			}),
			children: [/* @__PURE__ */ jsxs("p", { children: [
				"A project is a logical project you name yourself (it may span several repos). Press",
				" ",
				/* @__PURE__ */ jsx("b", { children: "New project" }),
				" to create one."
			] }), /* @__PURE__ */ jsxs("p", {
				className: "pi-kanban-muted",
				children: [
					"Agents can create one too: ",
					/* @__PURE__ */ jsx("code", { children: "/pi-panel:kanban project new <name>" }),
					" or the",
					" ",
					/* @__PURE__ */ jsx("code", { children: "project_new" }),
					" tool action."
				]
			})]
		});
		if (kind === "unknown-project") return /* @__PURE__ */ jsx(EmptyState, {
			icon: /* @__PURE__ */ jsx(WarnIcon, { size: 28 }),
			title: `Unknown project \u201c${view.project ?? ""}\u201d`,
			action: /* @__PURE__ */ jsx("button", {
				type: "button",
				className: "pi-kanban-btn",
				onClick: () => setSelected(""),
				children: "Show all projects"
			}),
			children: /* @__PURE__ */ jsxs("p", { children: [
				"No kanban project ",
				/* @__PURE__ */ jsx("code", { children: view.project ?? "" }),
				" is registered any more."
			] })
		});
		if (kind === "all-closed") {
			const closed = closedCountOf(view.board);
			return /* @__PURE__ */ jsx(EmptyState, {
				icon: /* @__PURE__ */ jsx(ColumnsIcon, { size: 32 }),
				title: `All ${closed} item${closed === 1 ? "" : "s"} ${closed === 1 ? "is" : "are"} closed`,
				action: /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn primary",
					title: closedActionTitle,
					onClick: () => setClosedList(true),
					children: closedActionLabel
				}), /* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn",
					onClick: () => openNewItem(null),
					children: "+ New"
				})] }),
				children: /* @__PURE__ */ jsx("p", { children: "Closed items live in the Closed list, which the board hides by default. Show it to reopen one, or keep them as the record of what was done." })
			});
		}
		if (kind === "no-matches") {
			const parts = [];
			if (q.length > 0) parts.push(`\u201c${q}\u201d`);
			if (assigneeFilter.length > 0) parts.push(`@${shortActor(assigneeFilter)}`);
			if (labelFilter.length > 0) parts.push(`#${labelFilter}`);
			return /* @__PURE__ */ jsx(EmptyState, {
				icon: /* @__PURE__ */ jsx(SearchIcon, { size: 28 }),
				title: "No items match your filters",
				action: /* @__PURE__ */ jsx("button", {
					type: "button",
					className: "pi-kanban-btn",
					onClick: clearFilters,
					children: "Clear filters"
				}),
				children: /* @__PURE__ */ jsxs("p", { children: [
					"Nothing matched ",
					parts.join(" · "),
					"."
				] })
			});
		}
		return /* @__PURE__ */ jsxs(EmptyState, {
			icon: /* @__PURE__ */ jsx(ColumnsIcon, { size: 32 }),
			title: "No items yet",
			action: /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("button", {
				type: "button",
				className: "pi-kanban-btn primary",
				onClick: () => openNewItem(null),
				children: "+ New"
			}), !closedShown && /* @__PURE__ */ jsx("button", {
				type: "button",
				className: "pi-kanban-btn",
				title: closedActionTitle,
				onClick: () => setClosedList(true),
				children: closedActionLabel
			})] }),
			children: [/* @__PURE__ */ jsxs("p", { children: [
				"Press ",
				/* @__PURE__ */ jsx("b", { children: "+ New" }),
				" to add the first item",
				view.project !== null ? /* @__PURE__ */ jsxs(Fragment, { children: [
					" ",
					"to ",
					/* @__PURE__ */ jsx("code", { children: view.project })
				] }) : null,
				"."
			] }), /* @__PURE__ */ jsxs("p", {
				className: "pi-kanban-muted",
				children: [
					"Agents can add one too: ",
					/* @__PURE__ */ jsx("code", { children: "/pi-panel:kanban new --project <id> \"title\"" }),
					"."
				]
			})]
		});
	};
	const renderBoard = (view) => {
		const dragState = drag !== null && drag.active ? drag : null;
		const empty = emptyStateOf(view, filters);
		if (empty !== null) return renderEmpty(view, empty);
		const cols = view.board.columns;
		const activeName = cols[activeColumn]?.name ?? "";
		return /* @__PURE__ */ jsxs(Fragment, { children: [
			mobile && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-cols-nav",
				role: "group",
				"aria-label": "Board columns",
				ref: navRef,
				children: cols.map((column, index) => /* @__PURE__ */ jsxs("button", {
					type: "button",
					className: "pi-kanban-cols-tab",
					"aria-current": index === activeColumn ? "true" : void 0,
					onClick: () => jumpToColumn(index),
					children: [
						/* @__PURE__ */ jsx("i", {
							className: "pi-kanban-col-dot",
							"data-tone": listTone(column),
							"aria-hidden": "true"
						}),
						column.name,
						/* @__PURE__ */ jsx("span", {
							className: "pi-kanban-col-count",
							children: column.items.length
						})
					]
				}, column.id))
			}),
			mobile && /* @__PURE__ */ jsx("span", {
				className: "pi-kanban-sr",
				"aria-live": "polite",
				children: columnPositionLabel(activeColumn, cols.length, activeName)
			}),
			/* @__PURE__ */ jsx("div", {
				className: "pi-kanban-board",
				ref: boardRef,
				onScroll: mobile ? onBoardScroll : void 0,
				children: cols.map((column, columnIndex) => {
					const isTarget = dragState !== null && dragState.target !== null && dragState.target.column === column.id;
					const visible = dragState !== null ? column.items.filter((item) => itemKeyOf(item.project, item.number) !== dragState.key) : column.items;
					const dropIndex = isTarget && dragState !== null && dragState.target !== null ? Math.max(0, Math.min(visible.length, dragState.target.index)) : -1;
					const cardNodes = [];
					const dropBefore = dropLineIndex({
						keys: column.items.map((item) => itemKeyOf(item.project, item.number)),
						draggedKey: dragState !== null ? dragState.key : null,
						isTarget,
						dropIndex
					});
					for (let cardIndex = 0; cardIndex < column.items.length; cardIndex += 1) {
						const item = column.items[cardIndex];
						const key = itemKeyOf(item.project, item.number);
						const isDragged = dragState !== null && dragState.key === key;
						if (dropBefore === cardIndex) cardNodes.push(/* @__PURE__ */ jsx("div", { className: "pi-kanban-drop" }, `drop-${column.id}`));
						cardNodes.push(/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-card-row",
							children: [/* @__PURE__ */ jsx(Card, {
								item,
								done: column.done,
								selected: detail?.kind === "item" && detail.project === item.project && detail.number === item.number,
								dragging: isDragged,
								showProject: view.scope === "all",
								meId,
								now,
								onOpen: (target) => openFromBoard(target.project, target.number),
								onDragStart: beginDrag,
								onClose: (target) => {
									run("archive", {
										project: target.project,
										number: target.number,
										archived: target.archived !== true,
										expectedRev: target.rev
									});
								},
								onDelete: (target) => {
									setCardDeleteError(null);
									setCardDelete(target);
								},
								onKeyDown: (event, target) => {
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
								}
							}, item.id), /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-card-more",
								"aria-haspopup": "dialog",
								"aria-label": `Actions for ${key}`,
								title: "Move or edit",
								onClick: (event) => {
									sheetTriggerRef.current = event.currentTarget;
									setSheet({
										project: item.project,
										number: item.number
									});
								},
								children: /* @__PURE__ */ jsx(MoreIcon, {})
							})]
						}, item.id));
					}
					if (dropBefore === column.items.length) cardNodes.push(/* @__PURE__ */ jsx("div", { className: "pi-kanban-drop" }, `drop-${column.id}-end`));
					const closedCount = column.closed ?? 0;
					const closedItems = `${closedCount} closed item${closedCount === 1 ? "" : "s"}`;
					const closedChipTitle = globalView ? `${closedItems} in ${column.name} — a global view shows them inline` : `${closedItems} in the Closed list — show it`;
					const closedChipLabel = globalView ? `Show ${closedItems} of ${column.name} (global view)` : `Show the Closed list (${closedItems} in ${column.name})`;
					return /* @__PURE__ */ jsxs("div", {
						className: `pi-kanban-col${isTarget ? " drop" : ""}${column.done ? " done" : ""}`,
						"data-kanban-column": column.id,
						"data-kanban-list": column.kind,
						"data-active": mobile && columnIndex === activeColumn ? "true" : void 0,
						children: [/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-col-head",
							children: [
								/* @__PURE__ */ jsx("i", {
									className: "pi-kanban-col-dot",
									"data-tone": listTone(column),
									"aria-hidden": "true"
								}),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-col-name",
									title: column.label ?? column.name,
									children: column.name
								}),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-col-count",
									title: `${column.items.length} item(s)`,
									children: column.items.length
								}),
								column.kind === "label" && column.closed !== void 0 && column.closed > 0 && !closedShown && /* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-closed-chip",
									title: closedChipTitle,
									"aria-label": closedChipLabel,
									onClick: () => setClosedList(true),
									children: [
										"+",
										column.closed,
										" closed"
									]
								}),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-col-actions",
									children: column.kind !== "closed" && /* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-col-btn",
										title: "Add item to this list",
										"aria-label": `Add item to ${column.name}`,
										onClick: () => openNewItem(column),
										children: /* @__PURE__ */ jsx(PlusIcon, {})
									})
								})
							]
						}), /* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-col-items",
							children: [cardNodes, column.items.length === 0 && !isTarget && /* @__PURE__ */ jsx("div", {
								className: "pi-kanban-col-empty",
								children: "No items"
							})]
						})]
					}, column.id);
				})
			})
		] });
	};
	return /* @__PURE__ */ jsxs("div", {
		className: "pi-kanban",
		"data-kanban-layout": mobile ? "mobile" : "wide",
		"data-kanban-filters": filtersOpen ? "open" : void 0,
		children: [
			/* @__PURE__ */ jsx("style", { children: CSS }),
			filtersOpen && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-sheet-scrim",
				onClick: closeFilters
			}),
			/* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-bar",
				children: [
					/* @__PURE__ */ jsxs("select", {
						className: "pi-kanban-select pi-kanban-project",
						title: "Board view",
						"aria-label": "Board view",
						value: selected,
						onChange: (event) => setSelected(event.target.value),
						children: [
							/* @__PURE__ */ jsx("option", {
								value: "",
								children: "All projects"
							}),
							projects.map((project) => /* @__PURE__ */ jsx("option", {
								value: project.id,
								children: project.name
							}, project.id)),
							selected.length > 0 && !projects.some((project) => project.id === selected) && /* @__PURE__ */ jsxs("option", {
								value: selected,
								children: [selected, " (unknown)"]
							})
						]
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn",
						"data-kb-wide-only": true,
						title: "Create a new project",
						onClick: () => setDetail({ kind: "project-new" }),
						children: "New project"
					}),
					payload?.project != null && /* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn icon",
						"data-kb-wide-only": true,
						title: "Project settings",
						"aria-label": "Project settings",
						onClick: () => setDetail({
							kind: "project",
							project: payload.project
						}),
						children: "⚙"
					}),
					/* @__PURE__ */ jsx("span", { className: "pi-kanban-grow" }),
					/* @__PURE__ */ jsxs("span", {
						className: `pi-kanban-live${liveState === "live" ? "" : ` ${liveState}`}`,
						title: `Board stream (SSE): ${liveLabel}`,
						role: "status",
						"aria-label": `Board stream: ${liveLabel}`,
						children: [/* @__PURE__ */ jsx("i", {
							className: "dot",
							"aria-hidden": "true"
						}), /* @__PURE__ */ jsx("span", { children: liveLabel })]
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn primary",
						title: "Create a new item",
						onClick: () => openNewItem(null),
						children: "+ New"
					}),
					/* @__PURE__ */ jsxs("span", {
						className: "pi-kanban-listmenu",
						ref: listMenuRef,
						"data-kb-wide-only": true,
						children: [/* @__PURE__ */ jsx("button", {
							type: "button",
							className: "pi-kanban-listmenu-btn",
							ref: listMenuBtnRef,
							title: "List options",
							"aria-label": "List options",
							"aria-haspopup": "menu",
							"aria-expanded": listMenuOpen,
							"aria-controls": listMenuOpen ? "pi-kanban-listmenu" : void 0,
							onClick: () => setListMenuOpen((open) => !open),
							children: /* @__PURE__ */ jsx(OptionsIcon, {})
						}), listMenuOpen && /* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-menu",
							id: "pi-kanban-listmenu",
							role: "menu",
							"aria-label": "List options",
							children: [
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-menu-title",
									children: "List options"
								}),
								/* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-menuitem",
									role: "menuitemcheckbox",
									"aria-checked": listOptions.showOpenList,
									"aria-disabled": globalView ? "true" : void 0,
									"data-kanban-listoption": "show-open-list",
									onClick: () => {
										if (globalView) return;
										setListMenuOpen(false);
										setOpenList(!listOptions.showOpenList);
									},
									children: [/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-menu-check",
										"aria-hidden": "true",
										children: listOptions.showOpenList ? "✓" : ""
									}), "Show Open list"]
								}),
								/* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-menuitem",
									role: "menuitemcheckbox",
									"aria-checked": listOptions.showClosedList,
									"aria-disabled": globalView ? "true" : void 0,
									"data-kanban-listoption": "show-closed-list",
									onClick: () => {
										if (globalView) return;
										setListMenuOpen(false);
										setClosedList(!listOptions.showClosedList);
									},
									children: [/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-menu-check",
										"aria-hidden": "true",
										children: listOptions.showClosedList ? "✓" : ""
									}), "Show Closed list"]
								}),
								globalView && /* @__PURE__ */ jsx("span", {
									className: "pi-kanban-menu-hint",
									children: "List options belong to a project — select a project to change them."
								})
							]
						})]
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn icon",
						"data-kb-wide-only": true,
						title: "Refresh",
						"aria-label": "Refresh",
						onClick: () => void fetchBoard(genRef.current),
						children: "⟳"
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-bar-break",
						"aria-hidden": "true"
					}),
					/* @__PURE__ */ jsx("input", {
						className: "pi-kanban-input pi-kanban-search",
						type: "search",
						placeholder: "Search title or description…",
						"aria-label": "Search items",
						value: search,
						onChange: (event) => setSearch(event.target.value)
					}),
					/* @__PURE__ */ jsxs("button", {
						type: "button",
						className: "pi-kanban-btn icon pi-kanban-filterbtn",
						ref: filterBtnRef,
						"aria-haspopup": "dialog",
						"aria-expanded": filtersOpen,
						"aria-controls": "pi-kanban-filters",
						title: "Filters and board tools",
						"aria-label": "Filters and board tools",
						onClick: () => setFiltersOpen((open) => !open),
						children: [/* @__PURE__ */ jsx(FilterIcon, {}), activeFilters > 0 && /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-filterbtn-badge",
							children: activeFilters
						})]
					}),
					/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-filters",
						id: "pi-kanban-filters",
						ref: filtersRef,
						role: filtersOpen ? "dialog" : void 0,
						"aria-modal": filtersOpen ? true : void 0,
						"aria-labelledby": filtersOpen ? "pi-kanban-filters-title" : void 0,
						tabIndex: filtersOpen ? -1 : void 0,
						"data-kanban-sheet": filtersOpen ? "filters" : void 0,
						children: [
							filtersOpen && /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("div", {
								className: "pi-kanban-sheet-grip",
								"aria-hidden": "true"
							}), /* @__PURE__ */ jsxs("div", {
								className: "pi-kanban-sheet-head",
								children: [
									/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-sheet-title",
										id: "pi-kanban-filters-title",
										children: "Filters"
									}),
									/* @__PURE__ */ jsx("span", {
										className: "pi-kanban-sheet-sub",
										children: liveLabel
									}),
									/* @__PURE__ */ jsx("button", {
										type: "button",
										className: "pi-kanban-btn icon",
										title: "Close (Esc)",
										"aria-label": "Close",
										onClick: closeFilters,
										children: "✕"
									})
								]
							})] }),
							filtersOpen && /* @__PURE__ */ jsx("span", {
								className: "pi-kanban-sheet-label",
								children: "Assignee"
							}),
							/* @__PURE__ */ jsxs("select", {
								className: "pi-kanban-select",
								title: "Filter by assignee",
								"aria-label": "Filter by assignee",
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
							filtersOpen && /* @__PURE__ */ jsx("span", {
								className: "pi-kanban-sheet-label",
								children: "Label"
							}),
							/* @__PURE__ */ jsxs("select", {
								className: "pi-kanban-select",
								title: "Filter by label",
								"aria-label": "Filter by label",
								value: labelFilter,
								onChange: (event) => setLabelFilter(event.target.value),
								children: [
									/* @__PURE__ */ jsx("option", {
										value: "",
										children: "Any label"
									}),
									stateLabelOptions.length > 0 && /* @__PURE__ */ jsx("optgroup", {
										label: "State",
										children: stateLabelOptions.map((label) => /* @__PURE__ */ jsx("option", {
											value: label,
											children: label
										}, label))
									}),
									plainLabelOptions.length > 0 && /* @__PURE__ */ jsx("optgroup", {
										label: "Labels",
										children: plainLabelOptions.map((label) => /* @__PURE__ */ jsx("option", {
											value: label,
											children: label
										}, label))
									})
								]
							}),
							assigneeFilter.length > 0 && /* @__PURE__ */ jsxs("button", {
								type: "button",
								className: "pi-kanban-filter-chip",
								title: `Clear the assignee filter (${assigneeFilter})`,
								onClick: () => setAssigneeFilter(""),
								children: [
									"@",
									shortActor(assigneeFilter),
									/* @__PURE__ */ jsx("span", {
										className: "x",
										children: "✕"
									})
								]
							}),
							labelFilter.length > 0 && /* @__PURE__ */ jsxs("button", {
								type: "button",
								className: "pi-kanban-filter-chip",
								title: `Clear the label filter (${labelFilter})`,
								onClick: () => setLabelFilter(""),
								children: [
									"#",
									labelFilter,
									/* @__PURE__ */ jsx("span", {
										className: "x",
										children: "✕"
									})
								]
							}),
							activeFilters > 0 && /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn",
								title: "Clear every filter",
								onClick: clearFilters,
								children: "Clear"
							}),
							/* @__PURE__ */ jsx("span", { className: "pi-kanban-grow" }),
							payload !== null && /* @__PURE__ */ jsxs("span", {
								className: "pi-kanban-resultcount",
								title: `${activeFilters} active filter(s)`,
								children: [
									boardItemCount(payload.board),
									" item",
									boardItemCount(payload.board) === 1 ? "" : "s",
									" ·",
									" ",
									payload.board.columns.length,
									" list",
									payload.board.columns.length === 1 ? "" : "s"
								]
							}),
							filtersOpen && /* @__PURE__ */ jsxs(Fragment, { children: [
								/* @__PURE__ */ jsx("div", { className: "pi-kanban-sheet-sep" }),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-sheet-label",
									children: "List options"
								}),
								/* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "show-open-list",
									role: "checkbox",
									"aria-checked": listOptions.showOpenList,
									"aria-disabled": globalView ? "true" : void 0,
									disabled: globalView,
									title: globalView ? "Select a project to change its lists" : "Show the Open list",
									onClick: () => setOpenList(!listOptions.showOpenList),
									children: ["Show Open list", /* @__PURE__ */ jsx("span", {
										className: "check",
										"aria-hidden": "true",
										children: listOptions.showOpenList ? "✓" : ""
									})]
								}),
								/* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "show-closed-list",
									role: "checkbox",
									"aria-checked": closedShown,
									"aria-disabled": globalView ? "true" : void 0,
									disabled: globalView,
									title: globalView ? "Select a project to change its lists" : "Show the Closed list",
									onClick: () => setClosedList(!listOptions.showClosedList),
									children: ["Show Closed list", /* @__PURE__ */ jsx("span", {
										className: "check",
										"aria-hidden": "true",
										children: closedShown ? "✓" : ""
									})]
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "new-project",
									onClick: () => {
										setFiltersOpen(false);
										setDetail({ kind: "project-new" });
									},
									children: "New project"
								}),
								payload?.project != null && /* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "project-settings",
									onClick: () => {
										const project = payload?.project;
										if (project == null) return;
										setFiltersOpen(false);
										setDetail({
											kind: "project",
											project
										});
									},
									children: "Project settings"
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "refresh",
									onClick: () => void fetchBoard(genRef.current),
									children: "Refresh board"
								}),
								/* @__PURE__ */ jsxs("div", {
									className: "pi-kanban-sheet-foot",
									children: [
										activeFilters > 0 && /* @__PURE__ */ jsx("button", {
											type: "button",
											className: "pi-kanban-btn",
											onClick: clearFilters,
											children: "Clear filters"
										}),
										/* @__PURE__ */ jsx("span", { className: "pi-kanban-grow" }),
										/* @__PURE__ */ jsx("button", {
											type: "button",
											className: "pi-kanban-btn primary",
											onClick: closeFilters,
											children: "Done"
										})
									]
								})
							] })
						]
					})
				]
			}),
			notice !== null && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-notice",
				role: "status",
				children: [
					/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-notice-icon",
						children: /* @__PURE__ */ jsx(WarnIcon, {})
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-grow",
						children: notice
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn icon",
						title: "Dismiss",
						"aria-label": "Dismiss",
						onClick: () => setNotice(null),
						children: "✕"
					})
				]
			}),
			error !== null && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-notice",
				role: "alert",
				children: [
					/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-notice-icon",
						children: /* @__PURE__ */ jsx(WarnIcon, {})
					}),
					/* @__PURE__ */ jsx("span", {
						className: "pi-kanban-grow",
						children: error
					}),
					/* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn",
						onClick: () => void fetchBoard(genRef.current),
						children: "Retry"
					})
				]
			}),
			payload !== null && payload.board.broken.length > 0 && /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-notice info",
				role: "status",
				children: [/* @__PURE__ */ jsx("span", {
					className: "pi-kanban-notice-icon",
					children: /* @__PURE__ */ jsx(WarnIcon, {})
				}), /* @__PURE__ */ jsxs("span", {
					className: "pi-kanban-grow",
					children: [payload.board.broken.length, " item file(s) could not be parsed and were skipped"]
				})]
			}),
			payload === null ? error !== null ? /* @__PURE__ */ jsx(EmptyState, {
				icon: /* @__PURE__ */ jsx(WarnIcon, { size: 28 }),
				title: "Board unavailable.",
				children: /* @__PURE__ */ jsx("p", { children: "Use Retry above to read it again." })
			}) : /* @__PURE__ */ jsx(BoardSkeleton, {}) : renderBoard(payload),
			drawerVisible && /* @__PURE__ */ jsx("div", {
				className: "pi-kanban-scrim",
				"aria-hidden": "true",
				onClick: () => {
					if (!draftDirty) setDetail(null);
				}
			}),
			detail !== null && detail.kind === "new" && payload !== null && /* @__PURE__ */ jsx(NewItemForm, {
				payload,
				busy,
				onDirtyChange: setDraftDirty,
				defaultState: newItemPreset.state,
				defaultLabels: newItemPreset.labels,
				defaultProject: (payload.project ?? "").length > 0 ? payload.project : payload.projects.length === 1 ? payload.projects[0].id : "",
				onCancel: () => setDetail(null),
				onCreate: (input) => {
					const params = {
						project: input.project,
						title: input.title,
						description: input.description,
						status: input.status
					};
					if (input.labels.length > 0) params.labels = input.labels;
					run("create", params).then((reply) => {
						if (reply === null) return;
						const created = reply.item;
						setDetail(null);
						if (typeof created?.number === "number") fetchBoard(genRef.current);
					});
				}
			}),
			detail !== null && detail.kind === "project-new" && /* @__PURE__ */ jsx(ProjectDialog, {
				mode: "new",
				project: null,
				busy,
				onDirtyChange: setDraftDirty,
				onClose: () => setDetail(null),
				onSave: (values) => {
					const params = { name: values.name.trim() };
					if (values.id.trim().length > 0) params.id = values.id.trim();
					if (values.description.trim().length > 0) params.description = values.description.trim();
					if (values.repos.trim().length > 0) params.repos = values.repos.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
					if (values.paths.trim().length > 0) params.paths = values.paths.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
					if (values.columns.trim().length > 0) params.columns = columnsFromText(values.columns);
					run("project_create", params).then((reply) => {
						if (reply === null) return;
						const created = reply.project;
						setDetail(null);
						if (typeof created?.id === "string") setSelected(created.id);
						fetchBoard(genRef.current);
					});
				}
			}),
			detail !== null && detail.kind === "project" && /* @__PURE__ */ jsx(ProjectDialog, {
				mode: "edit",
				project: projects.find((entry) => entry.id === detail.project) ?? null,
				busy,
				onDirtyChange: setDraftDirty,
				onClose: () => setDetail(null),
				onSave: (values, baseValues) => {
					const patch = projectPatchFromForm(baseValues, values, projects.find((entry) => entry.id === detail.project)?.repos ?? []);
					if (Object.keys(patch).length === 0) {
						setDetail(null);
						return;
					}
					run("project_update", {
						project: detail.project,
						patch
					}).then((reply) => {
						if (reply !== null) setDetail(null);
					});
				},
				onDelete: (force) => call("project_delete", {
					project: detail.project,
					force
				}).then((reply) => {
					if (reply.ok === true) {
						setDetail(null);
						setSelected("");
						fetchBoard(genRef.current);
						return null;
					}
					return reply;
				})
			}, detail.project),
			detail !== null && detail.kind === "item" && (itemData !== null && form !== null && base !== null ? /* @__PURE__ */ jsx(ItemDrawer, {
				data: itemData,
				form,
				base,
				labelPool: payload?.labels ?? [],
				assigneePool: payload?.assignees ?? [],
				meId,
				busy,
				now,
				actions: drawerActions,
				onDirtyChange: setDraftDirty,
				onConfirmChange: setConfirmInDrawer
			}, `${detailKey}:${itemData.view.item.number}`) : /* @__PURE__ */ jsxs("div", {
				className: "pi-kanban-drawer",
				"data-kanban-detail-loading": "",
				role: "dialog",
				"aria-modal": "true",
				tabIndex: -1,
				children: [/* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-drawer-head",
					children: [/* @__PURE__ */ jsxs("div", {
						className: "pi-kanban-drawer-crumb",
						children: [/* @__PURE__ */ jsxs("span", {
							className: "pi-kanban-num",
							children: ["#", detail.number]
						}), /* @__PURE__ */ jsx("span", {
							className: "pi-kanban-drawer-project",
							children: detail.project
						})]
					}), /* @__PURE__ */ jsx("button", {
						type: "button",
						className: "pi-kanban-btn icon",
						title: "Close (Esc)",
						"aria-label": "Close",
						onClick: () => setDetail(null),
						children: /* @__PURE__ */ jsx(CloseIcon, {})
					})]
				}), /* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-drawer-body pi-kanban-detail-body",
					children: [/* @__PURE__ */ jsx("div", {
						className: "pi-kanban-article",
						children: itemError !== null ? /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("span", {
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
						})] }) : /* @__PURE__ */ jsxs(Fragment, { children: [
							/* @__PURE__ */ jsx("span", {
								className: "pi-kanban-skel",
								style: {
									width: "52%",
									height: 20
								}
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-kanban-skel",
								style: {
									width: 120,
									height: 12
								}
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-kanban-skel",
								style: {
									width: "100%",
									height: 10
								}
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-kanban-skel",
								style: {
									width: "92%",
									height: 10
								}
							}),
							/* @__PURE__ */ jsx("span", {
								className: "pi-kanban-skel",
								style: {
									width: "70%",
									height: 10
								}
							})
						] })
					}), /* @__PURE__ */ jsx("div", {
						className: "pi-kanban-rail",
						children: /* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-rail-body",
							children: [
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-skel",
									style: {
										width: 70,
										height: 9
									}
								}),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-skel",
									style: {
										width: "100%",
										height: 14
									}
								}),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-skel",
									style: {
										width: 70,
										height: 9
									}
								}),
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-skel",
									style: {
										width: "80%",
										height: 14
									}
								})
							]
						})
					})]
				})]
			})),
			payload !== null && sheet !== null && (() => {
				const item = findItemInBoard(payload.board, sheet.project, sheet.number);
				if (item === null) return null;
				const key = itemKeyOf(item.project, item.number);
				const targets = moveTargets({
					item,
					lists: projectBoardLists(payload.projects.find((entry) => entry.id === item.project)),
					board: payload.board
				});
				const closed = item.archived === true;
				return /* @__PURE__ */ jsxs(Fragment, { children: [/* @__PURE__ */ jsx("div", {
					className: "pi-kanban-sheet-scrim",
					onClick: () => setSheet(null)
				}), /* @__PURE__ */ jsxs("div", {
					className: "pi-kanban-sheet",
					"data-kanban-sheet": "move",
					role: "dialog",
					"aria-modal": "true",
					"aria-label": `Move ${key}`,
					tabIndex: -1,
					ref: sheetRef,
					children: [
						/* @__PURE__ */ jsx("div", {
							className: "pi-kanban-sheet-grip",
							"aria-hidden": "true"
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-sheet-head",
							children: [/* @__PURE__ */ jsxs("span", {
								className: "pi-kanban-sheet-title",
								children: [
									key,
									" · ",
									item.title
								]
							}), /* @__PURE__ */ jsx("button", {
								type: "button",
								className: "pi-kanban-btn icon",
								title: "Close (Esc)",
								"aria-label": "Close",
								onClick: () => setSheet(null),
								children: "✕"
							})]
						}),
						/* @__PURE__ */ jsxs("div", {
							className: "pi-kanban-sheet-body",
							children: [
								/* @__PURE__ */ jsx("span", {
									className: "pi-kanban-sheet-label",
									children: "Move to"
								}),
								targets.map((target) => /* @__PURE__ */ jsxs("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "column",
									"data-kanban-sheet-column": target.id,
									"data-kanban-list": target.kind,
									"aria-current": target.current ? "true" : void 0,
									disabled: target.disabled,
									onClick: () => void moveFromSheet(item, target),
									children: [
										/* @__PURE__ */ jsx("i", {
											className: "pi-kanban-col-dot",
											"data-tone": listTone(target),
											"aria-hidden": "true"
										}),
										target.name,
										target.count !== void 0 && /* @__PURE__ */ jsx("span", {
											className: "pi-kanban-col-count",
											children: target.count
										}),
										target.current && /* @__PURE__ */ jsx("span", {
											className: "check",
											"aria-hidden": "true",
											children: "✓"
										})
									]
								}, target.id)),
								/* @__PURE__ */ jsx("div", { className: "pi-kanban-sheet-sep" }),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "open",
									onClick: () => {
										setSheet(null);
										openItem(item.project, item.number);
									},
									children: "Open details"
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-sheet-row",
									"data-kanban-sheet-row": "archive",
									onClick: () => {
										setSheet(null);
										run("archive", {
											project: item.project,
											number: item.number,
											archived: !closed,
											expectedRev: item.rev
										});
									},
									children: closed ? "Reopen" : "Close"
								}),
								/* @__PURE__ */ jsx("button", {
									type: "button",
									className: "pi-kanban-sheet-row danger",
									"data-kanban-sheet-row": "delete",
									onClick: () => {
										sheetTriggerRef.current = null;
										setSheet(null);
										setCardDeleteError(null);
										setCardDelete(item);
									},
									children: "Delete…"
								})
							]
						})
					]
				})] });
			})(),
			cardDelete !== null && (() => {
				const key = itemKeyOf(cardDelete.project, cardDelete.number);
				const closed = cardDelete.archived === true;
				return /* @__PURE__ */ jsx(ConfirmDialog, {
					title: `Delete ${key} for good?`,
					text: `“${cardDelete.title}” and its comments are deleted, and every child, link and reference to it is cleaned up. This can not be undone.`,
					warning: closed ? null : "This item is not closed — Delete anyway removes it with force.",
					confirmLabel: closed ? "Delete item" : "Delete anyway",
					busy,
					error: cardDeleteError,
					onCancel: () => {
						setCardDelete(null);
						setCardDeleteError(null);
					},
					onConfirm: () => {
						performDelete(cardDelete).then((failure) => {
							if (failure === null) return;
							if (failure.code === "conflict") setCardDelete(failure.current ?? null);
							else if (failure.code === "not-found") setCardDelete(null);
							setCardDeleteError(failure.code === "not-found" ? null : failure.error);
						});
					}
				});
			})(),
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
	const disposeView = ctx.slots.register("main", {
		id: KANBAN_PANEL_ID,
		order: 50,
		title: "Kanban"
	}, KanbanPanel);
	return () => {
		if (typeof disposeView === "function") disposeView();
		if (typeof disposeAction === "function") disposeAction();
	};
}
export { activate };
