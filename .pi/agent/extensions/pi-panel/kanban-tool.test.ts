/**
 * kanban-tool.test.ts — the `kanban` tool: its static definition and every
 * action's happy path and structured error path, driven through
 * `executeKanbanTool` against a throwaway kanban root.
 *
 * The tool imports "typebox" (the pi extension loader aliases it to the host's
 * TypeBox), so this file maps that specifier to the installed pi release, with
 * a small plain-object stub as the fallback when there is no pi install.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { pathToFileURL } from "node:url";

const TYPEBOX_STUB_SOURCE = [
	"const build = (schema) => (options) => ({ ...schema, ...(options ?? {}) });",
	"const object = (properties, options) => ({ type: \"object\", properties, ...(options ?? {}) });",
	"export const Type = {",
	"\tObject: object,",
	"\tOptional: (schema) => ({ ...schema, optional: true }),",
	"\tString: build({ type: \"string\" }),",
	"\tNumber: build({ type: \"number\" }),",
	"\tInteger: build({ type: \"integer\" }),",
	"\tBoolean: build({ type: \"boolean\" }),",
	"\tArray: (items, options) => ({ type: \"array\", items, ...(options ?? {}) }),",
	"\tUnsafe: (schema, options) => ({ ...schema, ...(options ?? {}) }),",
	"};",
	"",
].join("\n");
const TYPEBOX_STUB_URL = "data:text/javascript," + encodeURIComponent(TYPEBOX_STUB_SOURCE);

function typeboxEntry(): string | undefined {
	const candidates: string[] = [];
	const fromEnv = process.env.PI_TYPEBOX_ENTRY;
	if (typeof fromEnv === "string" && fromEnv.length > 0) candidates.push(fromEnv);
	const releases = join(homedir(), ".pi", "agent", "install", "releases");
	try {
		for (const name of readdirSync(releases).sort().reverse()) {
			candidates.push(join(releases, name, "node_modules", "typebox", "build", "index.mjs"));
		}
	} catch {
		// no pi install tree here
	}
	candidates.push(join(homedir(), ".pi", "agent", "npm", "node_modules", "typebox", "build", "index.mjs"));
	return candidates.find((candidate) => existsSync(candidate));
}

const registered = registerHooks({
	resolve(specifier, context, nextResolve) {
		if (specifier === "typebox") {
			const entry = typeboxEntry();
			return { url: entry === undefined ? TYPEBOX_STUB_URL : pathToFileURL(entry).href, shortCircuit: true };
		}
		return nextResolve(specifier, context);
	},
});
const tool = await import("./kanban-tool.ts");
const { boardView } = await import("./kanban/query.ts");

after(() => {
	registered?.deregister?.();
});

const tempDirs: string[] = [];

function makeDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

after(() => {
	for (const dir of tempDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort
		}
	}
});

interface SavedEnv {
	PI_KANBAN_DIR: string | undefined;
	PI_CODING_AGENT_DIR: string | undefined;
	PI_TELECOM_CALLSIGN: string | undefined;
}

function saveEnv(): SavedEnv {
	return {
		PI_KANBAN_DIR: process.env.PI_KANBAN_DIR,
		PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
		PI_TELECOM_CALLSIGN: process.env.PI_TELECOM_CALLSIGN,
	};
}

function restoreEnv(saved: SavedEnv): void {
	for (const key of ["PI_KANBAN_DIR", "PI_CODING_AGENT_DIR", "PI_TELECOM_CALLSIGN"] as const) {
		const value = saved[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}

interface Harness {
	root: string;
	kanbanDir: string;
	agentDir: string;
	cwd: string;
}

/** A throwaway kanban root, agent dir and project directory for one test. */
function makeHarness(t: { after(fn: () => void): void }, agentConfig: Record<string, unknown> = {}): Harness {
	const saved = saveEnv();
	const root = makeDir("pi-kanban-tool-");
	const kanbanDir = join(root, "kanban");
	const agentDir = join(root, "agent");
	const cwd = join(root, "project");
	mkdirSync(kanbanDir, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	writeFileSync(join(agentDir, "pi-panel.json"), `${JSON.stringify({ kanban: agentConfig })}\n`, "utf8");
	process.env.PI_KANBAN_DIR = kanbanDir;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.PI_TELECOM_CALLSIGN;
	t.after(() => restoreEnv(saved));
	return { root, kanbanDir, agentDir, cwd };
}

interface FakeCtx {
	cwd: string;
	hasUI: boolean;
	mode: string;
	isProjectTrusted(): boolean;
	ui: { notify(message: string, level?: string): void };
	sessionManager: { getSessionName(): string | undefined; getSessionId(): string | undefined };
}

function makeCtx(
	harness: Harness,
	opts: { sessionName?: string; sessionId?: string; mode?: string; projectTrusted?: boolean } = {},
): FakeCtx {
	return {
		cwd: harness.cwd,
		hasUI: true,
		mode: opts.mode ?? "tui",
		isProjectTrusted: () => opts.projectTrusted === true,
		ui: { notify() {} },
		sessionManager: {
			getSessionName: () => opts.sessionName,
			getSessionId: () => opts.sessionId ?? "session-abcdef12",
		},
	};
}

function run(ctx: FakeCtx, params: Record<string, unknown>) {
	return tool!.executeKanbanTool(ctx as never, { ...params } as never);
}

function text(result: { content: Array<{ text: string }> }): string {
	return result.content[0]?.text ?? "";
}

/**
 * The four label lists the v3 seed used to ship. A new project's board carries
 * no label list any more (Open/Closed only), so the fixture declares them.
 */
const STATE_LISTS = ["state::doing", "state::todo", "state::idea", "state::done"];

/** Register a project through the tool (the only way a project comes to exist). */
function useProject(ctx: FakeCtx, id = "project", name = id, lists: string[] = STATE_LISTS): void {
	const created = run(ctx, { action: "project_new", name, id });
	assert.equal(created.isError, undefined, text(created));
	if (lists.length > 0) {
		const updated = run(ctx, { action: "project_update", project: id, lists });
		assert.equal(updated.isError, undefined, text(updated));
	}
}

function errorOf(result: { details: Record<string, unknown> }): {
	code: string;
	message: string;
	current?: Record<string, unknown>;
	fields?: string[];
	hint?: string;
} {
	return result.details.error as {
		code: string;
		message: string;
		current?: Record<string, unknown>;
		fields?: string[];
		hint?: string;
	};
}

// ---------------------------------------------------------------------------
// Definition
// ---------------------------------------------------------------------------

test("the kanban tool definition is static and its schema lists every action", () => {
	const spec = tool!.KANBAN_TOOL_SPEC;
	assert.equal(spec.name, "kanban");
	assert.equal(tool!.KANBAN_TOOL_NAME, "kanban");
	// static description: no counts / callsigns / session state
	assert.equal(typeof spec.description, "string");
	assert.match(spec.description, /board:/);
	for (const action of tool!.KANBAN_TOOL_ACTIONS) {
		assert.ok(spec.description.includes(`${action}:`) || spec.description.includes(`/${action}`), action);
	}
	const schema = spec.parameters as unknown as {
		type: string;
		required: string[];
		properties: Record<string, { enum?: string[]; type?: string }>;
	};
	assert.equal(schema.type, "object");
	assert.deepEqual(schema.required, ["action"]);
	assert.deepEqual(schema.properties.action?.enum, [...tool!.KANBAN_TOOL_ACTIONS]);
	for (const name of [
		"project",
		"id",
		"title",
		"description",
		"message",
		"assignees",
		"labels",
		"lists",
		"label",
		"add",
		"remove",
		"weight",
		"startDate",
		"dueDate",
		"parent",
		"links",
		"order",
		"base",
		"expectedRev",
		"archived",
		"scope",
		"includeArchived",
		"limit",
	]) {
		assert.ok(name in schema.properties, `schema has ${name}`);
	}
	assert.deepEqual(schema.properties.scope?.enum, ["project", "all"]);
	// the action table and the schema enum are the same list
	assert.equal(
		Object.keys(tool!.KANBAN_TOOL_ACTIONS).length,
		new Set(tool!.KANBAN_TOOL_ACTIONS).size,
	);
	const output = spec.outputSchema as unknown as { properties?: Record<string, unknown> };
	assert.ok(output.properties && "ok" in output.properties, "outputSchema declares ok");
	assert.equal(typeof spec.execute, "function");
	// the tool can delete an item for good, so it is declared destructive
	assert.equal(spec.annotations?.destructiveHint, true);
});

// ---------------------------------------------------------------------------
// Session plumbing
// ---------------------------------------------------------------------------

test("parseItemRef accepts <project>#<n>, #<n> and a bare number with a project", () => {
	const { parseItemRef } = tool!;
	assert.deepEqual(parseItemRef("pi-panel#3"), { project: "pi-panel", number: 3 });
	assert.deepEqual(parseItemRef("  pi-panel#12 "), { project: "pi-panel", number: 12 });
	assert.equal(parseItemRef("pi-panel#0"), null);
	assert.equal(parseItemRef("pi-panel#x"), null);
	assert.deepEqual(parseItemRef("7", "pi-panel"), { project: "pi-panel", number: 7 });
	assert.deepEqual(parseItemRef("#7", "pi-panel"), { project: "pi-panel", number: 7 });
	assert.deepEqual(parseItemRef(7, "pi-panel"), { project: "pi-panel", number: 7 });
	assert.equal(parseItemRef("7"), null, "a bare number needs a project");
	assert.equal(parseItemRef("", "pi-panel"), null);
	assert.equal(parseItemRef(undefined, "pi-panel"), null);
});

test("actor resolution: callsign → session name → agent:<session8>", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness, { sessionName: "pi-bot:admin", sessionId: "abcdef12-3456" });
	const agent = tool!.sessionActor(ctx as never);
	assert.equal(agent.id, "agent:pi-bot:admin");
	assert.equal(agent.kind, "agent");

	process.env.PI_TELECOM_CALLSIGN = "pi-extension-1";
	assert.equal(tool!.sessionActor(ctx as never).id, "agent:pi-extension-1");
	delete process.env.PI_TELECOM_CALLSIGN;

	const unnamed = makeCtx(harness, { sessionId: "abcdef12-3456" });
	assert.equal(tool!.sessionActor(unnamed as never).id, "agent:abcdef12");
});

test("a project is created explicitly, `new` needs `project` and writes are attributed to the actor", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness, { sessionId: "sess-0001" });

	// nothing is registered for the session cwd: an item never inherits a project
	const refused = run(ctx, { action: "new", title: "First item" });
	assert.equal(refused.isError, true);
	assert.equal(errorOf(refused).code, "invalid_request");
	assert.match(errorOf(refused).message, /^project is required$/);
	assert.deepEqual((refused.details.error as Record<string, unknown>).projects, []);
	assert.match(String((refused.details.error as Record<string, unknown>).hint ?? ""), /project_new/);

	useProject(ctx, "project", "Project");
	const created = run(ctx, { action: "new", project: "project", title: "First item" });
	assert.equal(created.isError, undefined, text(created));
	assert.equal(created.details.ok, true);
	const item = created.details.item as Record<string, unknown>;
	assert.equal(item.id, "project#1");
	assert.deepEqual(item.labels, [], "a new item has no label at all");
	assert.equal("status" in item, false, "there is no status field");
	assert.match(text(created), /^created project#1: First item/);

	// the projects action lists the registry — no cwd line and no "current" project
	const projects = run(ctx, { action: "projects" });
	assert.equal(projects.details.ok, true);
	assert.match(text(projects), /kanban projects \(1\)/);
	assert.match(text(projects), /project: Project — 1 item/);
	assert.equal((text(projects).match(/cwd /g) ?? []).length, 0);
	assert.equal((projects.details as { current?: unknown }).current, undefined);

	// a second project is a project of its own
	useProject(ctx, "other", "Other");
	const second = run(ctx, { action: "new", project: "other", title: "Second" });
	assert.equal(second.details.ok, true);
	assert.equal((second.details.item as { project: string }).project, "other");
});

// ---------------------------------------------------------------------------
// new / show / board / list / events
// ---------------------------------------------------------------------------

test("new validates its input and accepts the optional fields", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);

	const missing = run(ctx, { action: "new" });
	assert.equal(missing.isError, true);
	assert.equal(errorOf(missing).code, "invalid_request");
	assert.match(errorOf(missing).message, /title/);

	// a legacy `status` is not a field any more: the call still succeeds and the
	// item stays label-less (`labels` is the only way to give it a state)
	const legacyStatus = run(ctx, { action: "new", project: "project", title: "Legacy", status: "nope" });
	assert.equal(legacyStatus.isError, undefined, text(legacyStatus));
	assert.deepEqual((legacyStatus.details.item as { labels: string[] }).labels, []);

	const first = run(ctx, { action: "new", project: "project", title: "Parent", labels: ["state::todo"] });
	const parent = (first.details.item as { number: number }).number;
	const second = run(ctx, {
		action: "new",
		project: "project",
		title: "Child",
		description: "body",
		labels: ["kanban", "p3"],
		weight: 2,
		startDate: "2025-01-01",
		dueDate: "2025-01-05",
		parent: String(parent),
		links: [{ type: "blocks", item: parent }],
	});
	assert.equal(second.isError, undefined, text(second));
	const item = second.details.item as Record<string, unknown>;
	assert.deepEqual(item.labels, ["kanban", "p3"], "no state label is forced on a new item");
	assert.equal("status" in item, false, "and there is no status mirror");
	assert.equal(item.weight, 2);
	assert.equal(item.startDate, "2025-01-01");
	assert.equal(item.dueDate, "2025-01-05");
	assert.equal(item.parent, parent);
	assert.deepEqual(item.links, [{ type: "blocks", item: parent }]);

	const badParent = run(ctx, { action: "new", project: "project", title: "x", parent: "99" });
	assert.equal(errorOf(badParent).code, "not_found");

	const badLinks = run(ctx, { action: "new", project: "project", title: "y", links: [{ item: 0 }] });
	assert.equal(errorOf(badLinks).code, "invalid_request");
});

test("show returns the item with its description, comments and events", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Tracked", description: "line one\nline two" });
	run(ctx, { action: "comment", id: "project#1", message: "first note" });

	const shown = run(ctx, { action: "show", id: "project#1" });
	assert.equal(shown.isError, undefined, text(shown));
	assert.match(text(shown), /^project#1/);
	assert.match(text(shown), /title: Tracked/);
	assert.match(text(shown), /  line one/);
	assert.match(text(shown), /first note/);
	assert.match(text(shown), /events \(newest 2\)/);
	const details = shown.details as { item: Record<string, unknown>; comments: unknown[]; events: unknown[] };
	assert.equal(details.item.description, "line one\nline two");
	assert.equal(details.comments.length, 1);
	assert.equal(details.events.length >= 2, true);

	const missing = run(ctx, { action: "show", id: "project#99" });
	assert.equal(errorOf(missing).code, "not_found");
	const malformed = run(ctx, { action: "show", id: "not-an-id" });
	assert.equal(errorOf(malformed).code, "invalid_request");
	const noId = run(ctx, { action: "show" });
	assert.equal(errorOf(noId).code, "invalid_request");
});

test("board and list render columns, hide archived items and honour scope and limit", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "One", labels: ["state::doing"] });
	run(ctx, { action: "new", project: "project", title: "Two", labels: ["state::todo"] });
	run(ctx, { action: "new", project: "project", title: "Three", labels: ["state::todo"] });
	run(ctx, { action: "archive", id: "project#3" });

	const board = run(ctx, { action: "board" });
	assert.match(
		text(board),
		/^kanban project: 2 items \(open 2, state-doing 1, state-todo 1, state-idea 0, state-done 0\)/,
	);
	// column headers use the list short names, the header counts the list ids
	assert.match(text(board), /Open \(2\):\n  project#1  One/);
	assert.match(text(board), /Doing \(1\):\n  project#1  One/);
	assert.match(text(board), /Todo \(1\):\n  project#2  Two/);
	const columns = board.details.columns as Array<{
		id: string;
		kind: string;
		label?: string;
		count: number;
		items: Array<{ id: string }>;
	}>;
	assert.deepEqual(
		columns.map((column) => [column.id, column.kind, column.count]),
		[
			["open", "open", 2],
			["state-doing", "label", 1],
			["state-todo", "label", 1],
			["state-idea", "label", 0],
			["state-done", "label", 0],
		],
	);
	assert.equal(columns[1]?.label, "state::doing");
	assert.deepEqual(board.details.listOptions, { showOpenList: true, showClosedList: false });

	const withArchived = run(ctx, { action: "board", includeArchived: true });
	assert.match(text(withArchived), /Todo \(2\)/);
	assert.match(text(withArchived), /project#3  Three  #state::todo  \(closed\)/);

	const limited = run(ctx, { action: "board", limit: 1 });
	assert.equal((limited.details.columns as Array<{ items: unknown[] }>)[0].items.length, 1);

	const list = run(ctx, { action: "list" });
	assert.match(text(list), /^kanban list project: 2 items/);
	assert.equal((list.details.items as unknown[]).length, 2, "a card in Open and its state list is listed once");
	// filter by a full label or its short name
	const todo = run(ctx, { action: "list", label: "state::todo" });
	assert.match(text(todo), /^kanban list project: 1 item/);
	const shortLabel = run(ctx, { action: "list", label: "todo" });
	assert.match(text(shortLabel), /^kanban list project: 1 item/);
	assert.match(text(shortLabel), /project#2 {2}Two/);
	const crossed = run(ctx, { action: "list", label: "done" });
	assert.match(text(crossed), /0 items/);

	const otherDir = makeDir("pi-kanban-all-");
	const elsewhereCtx = makeCtx({ ...harness, cwd: otherDir });
	useProject(elsewhereCtx, "elsewhere", "Elsewhere");
	run(elsewhereCtx, { action: "new", project: "elsewhere", title: "Elsewhere" });
	const all = run(ctx, { action: "board", scope: "all" });
	assert.match(text(all), /^kanban all projects: 3 items/);
	assert.match(text(all), /Elsewhere/);
	const allList = run(ctx, { action: "list", scope: "all" });
	assert.equal((allList.details.items as unknown[]).length, 3);
	// with two projects registered, a board without `project` is the global overview
	const automatic = run(ctx, { action: "board" });
	assert.match(text(automatic), /^kanban all projects: 3 items/);
	assert.equal(automatic.details.scope, "all");
});

test("events reports the board log, newest N, project and global", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Logged" });
	run(ctx, { action: "label", id: "project#1", add: ["state::done"] });
	run(ctx, { action: "comment", id: "project#1", message: "hi" });

	const events = run(ctx, { action: "events", limit: 2 });
	assert.equal(events.isError, undefined, text(events));
	assert.match(text(events), /^kanban events project: 3 total, newest 2/);
	assert.equal((events.details.events as unknown[]).length, 2);
	const ops = (events.details.events as Array<{ op: string }>).map((event) => event.op);
	assert.deepEqual(ops, ["move", "comment"]);

	const all = run(ctx, { action: "events", scope: "all", limit: 0 });
	assert.equal(all.details.scope, "all");
	assert.equal((all.details.events as unknown[]).length, 3);
});

// ---------------------------------------------------------------------------
// update / label / conflict
// ---------------------------------------------------------------------------

test("update patches fields and refuses a stale expectedRev with the current item", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Editable" });

	const empty = run(ctx, { action: "update", id: "project#1" });
	assert.equal(errorOf(empty).code, "invalid_request");
	assert.match(errorOf(empty).message, /at least one of/);

	const updated = run(ctx, { action: "update", id: "project#1", title: "Renamed", labels: ["x"], expectedRev: 1 });
	assert.equal(updated.isError, undefined, text(updated));
	assert.equal((updated.details.item as { rev: number }).rev, 2);
	assert.equal((updated.details.item as { title: string }).title, "Renamed");

	const conflict = run(ctx, { action: "update", id: "project#1", title: "Stale", expectedRev: 1 });
	assert.equal(conflict.isError, true);
	const error = errorOf(conflict);
	assert.equal(error.code, "conflict");
	assert.equal(error.fields?.[0], "rev");
	assert.equal(error.current?.title, "Renamed");
	assert.equal(error.current?.rev, 2);
	assert.match(error.hint ?? "", /re-read/);
	assert.match(text(conflict), /^kanban: conflict: /);

	// re-read and retry with the new rev succeeds
	const retried = run(ctx, { action: "update", id: "project#1", title: "Stale", expectedRev: 2 });
	assert.equal(retried.isError, undefined, text(retried));
	assert.equal((retried.details.item as { title: string }).title, "Stale");

	const baseConflict = run(ctx, { action: "update", id: "project#1", title: "Again", base: { title: "Renamed" } });
	assert.equal(errorOf(baseConflict).code, "conflict");
	assert.deepEqual(errorOf(baseConflict).fields, ["title"]);

	const baseOk = run(ctx, { action: "update", id: "project#1", title: "Again", base: { title: "Stale" } });
	assert.equal(baseOk.isError, undefined, text(baseOk));

	const noStatus = run(ctx, { action: "update", id: "project#1", status: "bogus" });
	assert.equal(errorOf(noStatus).code, "invalid_request");
	assert.match(errorOf(noStatus).message, /at least one of/);
});

test("label adds and takes off labels (scoped ones replace their scope) and never closes an item", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Labelled" });

	const empty = run(ctx, { action: "label", id: "project#1" });
	assert.equal(errorOf(empty).code, "invalid_request");
	assert.match(errorOf(empty).message, /needs `add` and\/or `remove`/);

	const malformed = run(ctx, { action: "label", id: "project#1", add: [""] });
	assert.equal(errorOf(malformed).code, "invalid_request");
	assert.match(errorOf(malformed).message, /arrays of non-empty labels/);

	// a plain label is added, and adding it twice is idempotent
	const added = run(ctx, { action: "label", id: "project#1", add: ["bug"] });
	assert.equal(added.isError, undefined, text(added));
	assert.match(text(added), /^project#1 labels: bug \(rev 2\)/);
	assert.deepEqual((added.details.item as { labels: string[] }).labels, ["bug"]);

	// a scoped label replaces the item's label of the same scope (nothing else)
	const scoped = run(ctx, { action: "label", id: "project#1", add: ["state::doing", "priority::high"] });
	assert.equal(scoped.isError, undefined, text(scoped));
	assert.deepEqual((scoped.details.item as { labels: string[] }).labels, ["bug", "state::doing", "priority::high"]);
	const swapped = run(ctx, { action: "label", id: "project#1", add: ["state::idea"] });
	assert.equal(swapped.isError, undefined, text(swapped));
	assert.deepEqual((swapped.details.item as { labels: string[] }).labels, ["bug", "state::idea", "priority::high"]);

	// no label closes an item: state::done is an ordinary label
	const done = run(ctx, { action: "label", id: "project#1", add: ["state::done"] });
	assert.equal(done.isError, undefined, text(done));
	const shown = run(ctx, { action: "show", id: "project#1" });
	assert.equal(
		(shown.details.item as { closedAt: number | null }).closedAt,
		null,
		"a label is not a close: closedAt stays null",
	);
	assert.equal((shown.details.item as { archived?: boolean }).archived, undefined);

	// removing: a scoped label drops its whole scope, a plain label just itself
	const removed = run(ctx, { action: "label", id: "project#1", remove: ["state::done", "bug"] });
	assert.equal(removed.isError, undefined, text(removed));
	assert.deepEqual((removed.details.item as { labels: string[] }).labels, ["priority::high"]);
	const cleared = run(ctx, { action: "label", id: "project#1", remove: ["priority::high"] });
	assert.equal(cleared.isError, undefined, text(cleared));
	assert.deepEqual((cleared.details.item as { labels: string[] }).labels, []);
	assert.match(text(cleared), /labels: \(none\)/);

	// remove and add in one call: `remove` first (a scope drop would eat the add)
	const together = run(ctx, {
		action: "label",
		id: "project#1",
		add: ["state::doing"],
		remove: ["state::todo"],
	});
	assert.equal(together.isError, undefined, text(together));
	assert.deepEqual((together.details.item as { labels: string[] }).labels, ["state::doing"]);

	const stale = run(ctx, { action: "label", id: "project#1", add: ["x"], expectedRev: 1 });
	assert.equal(errorOf(stale).code, "conflict");

	const notFound = run(ctx, { action: "label", id: "project#42", add: ["x"] });
	assert.equal(errorOf(notFound).code, "not_found");
});

test("an explicit expectedRev that is not a non-negative integer is invalid_request and writes nothing", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Guarded" });

	const actions = [
		{ action: "update", id: "project#1", title: "Renamed" },
		{ action: "label", id: "project#1", add: ["state::doing"] },
		{ action: "archive", id: "project#1" },
	];
	for (const action of actions) {
		for (const expectedRev of ["abc", -1, 1.5, null, Number.NaN]) {
			const result = run(ctx, { ...action, expectedRev } as never);
			assert.equal(result.isError, true, `${action.action} expectedRev=${String(expectedRev)}`);
			const error = errorOf(result);
			assert.equal(error.code, "invalid_request", `${action.action} expectedRev=${String(expectedRev)}`);
			assert.match(error.message, /expectedRev must be a non-negative integer/);
		}
	}

	// nothing was written: title, labels, archived and rev are untouched
	const shown = run(ctx, { action: "show", id: "project#1" });
	const item = shown.details.item as { title: string; labels: string[]; archived?: boolean; rev: number };
	assert.equal(item.title, "Guarded");
	assert.deepEqual(item.labels, []);
	assert.equal(item.archived, undefined);
	assert.equal(item.rev, 1);

	// a valid stale expectedRev is honoured by archive too (never silently ignored)
	const stale = run(ctx, { action: "archive", id: "project#1", expectedRev: 99 });
	assert.equal(errorOf(stale).code, "conflict");
	assert.equal((run(ctx, { action: "show", id: "project#1" }).details.item as { archived?: boolean }).archived, undefined);
});

// ---------------------------------------------------------------------------
// claim / release / comment
// ---------------------------------------------------------------------------

test("claim and release add and drop this session's actor as an assignee", (t) => {
	const harness = makeHarness(t);
	process.env.PI_TELECOM_CALLSIGN = "pi-extension-1";
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Shared" });

	const claimed = run(ctx, { action: "claim", id: "project#1" });
	assert.equal(claimed.isError, undefined, text(claimed));
	assert.deepEqual((claimed.details.item as { assignees: string[] }).assignees, ["agent:pi-extension-1"]);
	assert.match(text(claimed), /assignees: agent:pi-extension-1/);

	// idempotent: claiming twice does not duplicate or bump the rev
	const again = run(ctx, { action: "claim", id: "project#1" });
	assert.deepEqual((again.details.item as { assignees: string[] }).assignees, ["agent:pi-extension-1"]);
	assert.equal((again.details.item as { rev: number }).rev, 2);

	const released = run(ctx, { action: "release", id: "project#1" });
	assert.deepEqual((released.details.item as { assignees: string[] }).assignees, []);
	assert.match(text(released), /assignees: nobody/);

	const missing = run(ctx, { action: "claim", id: "project#9" });
	assert.equal(errorOf(missing).code, "not_found");
});

test("comment appends a comment and rejects an empty one", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Discussed" });

	const empty = run(ctx, { action: "comment", id: "project#1", message: "   " });
	assert.equal(errorOf(empty).code, "invalid_request");

	const added = run(ctx, { action: "comment", id: "project#1", message: "looks good" });
	assert.equal(added.isError, undefined, text(added));
	assert.match(text(added), /commented on project#1 \(1 comment, rev 2\)/);
	const comment = added.details.comment as { body: string; actor: { id: string } };
	assert.equal(comment.body, "looks good");
	assert.equal(comment.actor.id, "agent:session-");
});

// ---------------------------------------------------------------------------
// link / unlink / parent / archive
// ---------------------------------------------------------------------------

test("link and unlink relate items and validate the target", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "A" });
	run(ctx, { action: "new", project: "project", title: "B" });

	const linked = run(ctx, { action: "link", id: "project#1", links: [{ item: 2 }] });
	assert.equal(linked.isError, undefined, text(linked));
	assert.deepEqual((linked.details.item as { links: unknown[] }).links, [{ type: "relates", item: 2 }]);
	assert.match(text(linked), /linked project#1 → relates project#2/);

	const self = run(ctx, { action: "link", id: "project#1", links: [{ item: 1 }] });
	assert.equal(errorOf(self).code, "invalid_request");
	assert.match(errorOf(self).message, /can not link to itself/);

	const missingTarget = run(ctx, { action: "link", id: "project#1", links: [{ item: 9 }] });
	assert.equal(errorOf(missingTarget).code, "not_found");

	const badType = run(ctx, { action: "link", id: "project#1", links: [{ type: "Blocks!", item: 2 }] });
	assert.equal(errorOf(badType).code, "invalid_request");

	const noLinks = run(ctx, { action: "link", id: "project#1" });
	assert.equal(errorOf(noLinks).code, "invalid_request");

	const unlinked = run(ctx, { action: "unlink", id: "project#1", links: [{ item: 2 }] });
	assert.equal(unlinked.isError, undefined, text(unlinked));
	assert.deepEqual((unlinked.details.item as { links: unknown[] }).links, []);
	assert.match(text(unlinked), /unlinked project#1 from any #2/);
});

test("parent sets, clears and refuses a cycle", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "A" });
	run(ctx, { action: "new", project: "project", title: "B" });
	run(ctx, { action: "new", project: "project", title: "C" });

	const set = run(ctx, { action: "parent", id: "project#2", parent: "project#1" });
	assert.equal(set.isError, undefined, text(set));
	assert.equal((set.details.item as { parent: number }).parent, 1);
	assert.match(text(set), /project#2 parent: project#1/);

	const chained = run(ctx, { action: "parent", id: "project#3", parent: "2" });
	assert.equal((chained.details.item as { parent: number }).parent, 2);

	const cycle = run(ctx, { action: "parent", id: "project#1", parent: "project#3" });
	assert.equal(cycle.isError, true);
	assert.equal(errorOf(cycle).code, "invalid_request");
	assert.match(errorOf(cycle).message, /cycle/);

	const missing = run(ctx, { action: "parent", id: "project#1", parent: "42" });
	assert.equal(errorOf(missing).code, "not_found");

	const noParent = run(ctx, { action: "parent", id: "project#1" });
	assert.equal(errorOf(noParent).code, "invalid_request");

	const cleared = run(ctx, { action: "parent", id: "project#2", parent: "none" });
	assert.equal(cleared.isError, undefined, text(cleared));
	assert.match(text(cleared), /top-level item/);
	const shown = run(ctx, { action: "show", id: "project#2" });
	assert.equal((shown.details.item as { parent?: number }).parent, undefined);
});

test("archive hides an item and archived:false restores it", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Archivable" });

	const archived = run(ctx, { action: "archive", id: "project#1" });
	assert.equal(archived.isError, undefined, text(archived));
	assert.match(text(archived), /^archived project#1/);
	assert.equal((archived.details.item as { archived: boolean }).archived, true);

	const board = run(ctx, { action: "board" });
	assert.match(text(board), /0 items/);

	const restored = run(ctx, { action: "archive", id: "project#1", archived: false });
	assert.equal(restored.isError, undefined, text(restored));
	assert.match(text(restored), /^restored project#1/);
	assert.equal((restored.details.item as { archived?: boolean }).archived, undefined);
});

// ---------------------------------------------------------------------------
// projects / sync / config
// ---------------------------------------------------------------------------

test("sync is local-only and repairs derived fields", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Synced" });

	const synced = run(ctx, { action: "sync" });
	assert.equal(synced.isError, undefined, text(synced));
	assert.match(text(synced), /^kanban sync: local only in v1/);
	assert.doesNotMatch(text(synced), /registered/);
	assert.equal(synced.details.remote, false);
	assert.equal(synced.details.project, "project");
	assert.deepEqual(synced.details.repaired, {});

	const all = run(ctx, { action: "sync", scope: "all" });
	assert.equal(all.details.scope, "all");
	assert.match(text(all), /all projects/);
});

test("project_new / project_update / project_delete manage the registry explicitly", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	const path = join(harness.root, "repo");
	mkdirSync(path, { recursive: true });

	const missingName = run(ctx, { action: "project_new" });
	assert.equal(errorOf(missingName).code, "invalid_request");
	assert.match(errorOf(missingName).message, /needs `name`/);

	const created = run(ctx, {
		action: "project_new",
		name: "Yvault",
		id: "yvault",
		description: "the yvault family",
		repos: ["git@github.com:org/yvault-factory.git", "https://github.com/org/yvault-cd"],
		paths: [path],
	});
	assert.equal(created.isError, undefined, text(created));
	assert.match(text(created), /^created kanban project yvault: Yvault/);
	const createdDetails = created.details.project as {
		id: string;
		repos: Array<{ remote?: string; path?: string }>;
		paths: string[];
		columns: string[];
	};
	assert.equal(createdDetails.id, "yvault");
	assert.equal(createdDetails.repos.length, 2);
	assert.equal(createdDetails.paths.length, 1);
	assert.deepEqual(createdDetails.columns, ["doing", "todo", "planning", "idea", "done"]);

	const duplicate = run(ctx, { action: "project_new", name: "Other", id: "yvault" });
	assert.equal(errorOf(duplicate).code, "conflict");
	assert.match(errorOf(duplicate).message, /already exists/);

	// the listing carries id, name, repos, paths and columns
	const listed = run(ctx, { action: "projects" });
	assert.match(text(listed), /yvault: Yvault — 0 items/);
	assert.match(text(listed), /repo: git@github\.com:org\/yvault-factory\.git/);
	assert.match(text(listed), /paths: /);

	const noFields = run(ctx, { action: "project_update", project: "yvault" });
	assert.equal(errorOf(noFields).code, "invalid_request");
	assert.match(errorOf(noFields).message, /at least one of/);

	const updated = run(ctx, {
		action: "project_update",
		project: "yvault",
		name: "Yvault family",
		description: "",
		repos: ["https://github.com/org/yvault-apps"],
		paths: [],
	});
	assert.equal(updated.isError, undefined, text(updated));
	const updatedProject = updated.details.project as {
		name: string;
		description?: string;
		repos: unknown[];
		paths: unknown[];
	};
	assert.equal(updatedProject.name, "Yvault family");
	assert.equal(updatedProject.description, undefined, "an empty description clears it");
	assert.equal(updatedProject.repos.length, 1);
	assert.deepEqual(updatedProject.paths, []);

	const unknown = run(ctx, { action: "project_update", project: "nope", name: "x" });
	assert.equal(errorOf(unknown).code, "not_found");

	// deleting a project with items needs force and moves the board to the trash
	run(ctx, { action: "new", project: "yvault", title: "Kept in the trash" });
	const refused = run(ctx, { action: "project_delete", project: "yvault" });
	assert.equal(errorOf(refused).code, "conflict");
	assert.match(errorOf(refused).message, /1 item — pass force/);
	assert.match(text(run(ctx, { action: "projects" })), /yvault: Yvault family — 1 item/);

	const deleted = run(ctx, { action: "project_delete", project: "yvault", force: true });
	assert.equal(deleted.isError, undefined, text(deleted));
	assert.match(text(deleted), /^deleted kanban project yvault \(1 item, board moved to boards\/\.trash\/yvault-/);
	assert.equal(deleted.details.items, 1);
	assert.match(text(run(ctx, { action: "projects" })), /kanban projects \(0\)/);
});

test("board without a project: the only project when there is one, else the global overview", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);

	const empty = run(ctx, { action: "board" });
	assert.equal(empty.isError, undefined, text(empty));
	assert.equal(empty.details.scope, "all");
	assert.match(text(empty), /^kanban all projects: 0 items/);

	useProject(ctx, "only", "Only");
	run(ctx, { action: "new", project: "only", title: "Single" });
	const single = run(ctx, { action: "board" });
	assert.equal(single.details.scope, "project");
	assert.equal(single.details.project, "only");
	assert.match(text(single), /^kanban only: 1 item/);

	useProject(ctx, "second", "Second");
	const both = run(ctx, { action: "board" });
	assert.equal(both.details.scope, "all");
	assert.match(text(both), /^kanban all projects: 1 item/);

	const explicit = run(ctx, { action: "board", project: "second" });
	assert.equal(explicit.details.project, "second");
	const unknown = run(ctx, { action: "board", project: "nope" });
	assert.equal(errorOf(unknown).code, "not_found");
	assert.match(errorOf(unknown).message, /no kanban project "nope" \(available: only, second\)/);
});

test("a bare item number needs `project`: there is no cwd fallback", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Numbered" });

	const bare = run(ctx, { action: "show", id: "1" });
	assert.equal(errorOf(bare).code, "invalid_request");
	assert.match(errorOf(bare).message, /project is required/);

	const withProject = run(ctx, { action: "show", id: "1", project: "project" });
	assert.equal(withProject.isError, undefined, text(withProject));
	assert.match(text(withProject), /^project#1/);
});

test("kanban.enabled false turns every action into an invalid_request", (t) => {
	const harness = makeHarness(t);
	mkdirSync(join(harness.cwd, ".pi"), { recursive: true });
	writeFileSync(
		join(harness.cwd, ".pi", "pi-panel.json"),
		`${JSON.stringify({ kanban: { enabled: false } })}\n`,
		"utf8",
	);
	const ctx = makeCtx(harness, { projectTrusted: true });
	const result = run(ctx, { action: "board" });
	assert.equal(result.isError, true);
	assert.equal(errorOf(result).code, "invalid_request");
	assert.match(errorOf(result).message, /kanban is disabled/);
});

test("an unknown action and a throwing action both come back structured", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	const unknown = run(ctx, { action: "frobnicate" });
	assert.equal(unknown.isError, true);
	assert.equal(errorOf(unknown).code, "invalid_request");
	assert.match(errorOf(unknown).message, /unknown action "frobnicate"/);

	// an explicit project that is not registered is a plain not_found
	const missing = run(ctx, { action: "board", project: "nope" });
	assert.equal(missing.isError, true);
	assert.equal(errorOf(missing).code, "not_found");
	assert.match(errorOf(missing).message, /no kanban project "nope"/);
});

test("execute routes through the tool spec and unknown ids never throw", async (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	const spec = tool!.KANBAN_TOOL_SPEC;
	const result = (await spec.execute(
		"call-1",
		{ action: "new", project: "project", title: "Via spec" } as never,
		undefined,
		undefined,
		ctx as never,
	)) as { structuredContent?: { ok?: boolean }; content?: Array<{ text: string }> };
	assert.equal(result.structuredContent?.ok, true);
	assert.match(result.content?.[0]?.text ?? "", /created project#1/);

	const bad = (await spec.execute(
		"call-2",
		{ action: "show", id: "project#77" } as never,
		undefined,
		undefined,
		ctx as never,
	)) as { isError?: boolean; details?: { error?: { code?: string } } };
	assert.equal(bad.isError, true);
	assert.equal(bad.details?.error?.code, "not_found");
});

test("sessionKanbanConfig honours kanban.directory from a trusted project config", (t) => {
	const harness = makeHarness(t);
	const custom = join(harness.root, "custom-kanban");
	mkdirSync(join(harness.cwd, ".pi"), { recursive: true });
	writeFileSync(
		join(harness.cwd, ".pi", "pi-panel.json"),
		`${JSON.stringify({ kanban: { directory: custom } })}\n`,
		"utf8",
	);
	const ctx = makeCtx(harness, { projectTrusted: true });
	const config = tool!.sessionKanbanConfig(ctx as never);
	assert.equal(config.directory, custom);
	assert.equal(config.enabled, true);
	const customProject = run(ctx, { action: "project_new", name: "In custom root", id: "custom-root" });
	assert.equal(customProject.isError, undefined, text(customProject));
	assert.equal(existsSync(join(custom, "projects.json")), true);
	const created = run(ctx, { action: "new", project: "custom-root", title: "In custom root" });
	assert.equal(created.isError, undefined, text(created));
	// and the PI_KANBAN_DIR root stayed untouched
	assert.equal(existsSync(join(harness.kanbanDir, "projects.json")), false);
});

// ---------------------------------------------------------------------------
// close / reopen / delete
// ---------------------------------------------------------------------------

test("the schema lists close, reopen and delete and the description names them", () => {
	const spec = tool!.KANBAN_TOOL_SPEC;
	for (const action of ["close", "reopen", "delete"]) {
		assert.ok((tool!.KANBAN_TOOL_ACTIONS as readonly string[]).includes(action), `action ${action}`);
	}
	const schema = spec.parameters as unknown as {
		properties: { action: { enum: string[] }; force?: { description?: string } };
	};
	assert.ok(schema.properties.action.enum.includes("close"));
	assert.ok(schema.properties.action.enum.includes("reopen"));
	assert.ok(schema.properties.action.enum.includes("delete"));
	assert.match(spec.description, /close:/);
	assert.match(spec.description, /reopen:/);
	assert.match(spec.description, /delete:/);
	assert.match(spec.promptSnippet ?? "", /close\/reopen/);
	assert.match(spec.promptSnippet ?? "", /delete/);
});

test("close hides the item, reopen restores it and the board counts the closed ones", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Done thing", labels: ["state::done"] });

	const closed = run(ctx, { action: "close", id: "project#1" });
	assert.equal(closed.isError, undefined, text(closed));
	assert.match(text(closed), /^closed project#1 \(rev 2\)/);
	assert.equal((closed.details.item as { archived?: boolean }).archived, true);

	const board = run(ctx, { action: "board" });
	assert.match(text(board), /^kanban project: 0 items/);
	assert.match(text(board), /Done \(0\):\n  … 1 closed \(pass includeArchived: true, or show the Closed list\)/);
	const columns = board.details.columns as Array<{ id: string; closed?: number }>;
	assert.equal(columns.find((column) => column.id === "state-done")?.closed, 1);
	assert.equal("closed" in (columns.find((column) => column.id === "state-todo") ?? {}), false);
	const list = run(ctx, { action: "list" });
	assert.match(text(list), /0 items/);

	// includeArchived brings it back, marked as closed
	const shownBoard = run(ctx, { action: "board", includeArchived: true });
	assert.match(text(shownBoard), /project#1  Done thing  #state::done  \(closed\)/);
	const shown = run(ctx, { action: "show", id: "project#1" });
	assert.match(text(shown), /closed: true/);

	const reopened = run(ctx, { action: "reopen", id: "project#1" });
	assert.equal(reopened.isError, undefined, text(reopened));
	assert.match(text(reopened), /^reopened project#1 \(rev 3\)/);
	assert.equal((reopened.details.item as { archived?: boolean }).archived, undefined);
	assert.match(text(run(ctx, { action: "board" })), /^kanban project: 1 item/);

	// closing an already closed item is a no-op, not an error
	run(ctx, { action: "close", id: "project#1" });
	const again = run(ctx, { action: "close", id: "project#1" });
	assert.equal(again.isError, undefined, text(again));
	assert.equal((again.details.item as { rev: number }).rev, 4, "no extra rev for an idempotent close");
});

test("delete refuses an open item, deletes a closed one and cleans its references", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Parent" });
	run(ctx, { action: "new", project: "project", title: "Child" });
	run(ctx, { action: "new", project: "project", title: "Linker" });
	run(ctx, { action: "parent", id: "project#2", parent: "1" });
	run(ctx, { action: "link", id: "project#3", links: [{ type: "blocks", item: 1 }] });

	// an open item is refused with a readable invalid_request and stays on disk
	const refused = run(ctx, { action: "delete", id: "project#1" });
	assert.equal(refused.isError, true, text(refused));
	assert.equal(errorOf(refused).code, "invalid_request");
	assert.match(errorOf(refused).message, /not closed/);
	assert.equal(errorOf(refused).current?.id, "project#1");
	assert.equal(run(ctx, { action: "show", id: "project#1" }).isError, undefined, "nothing was deleted");

	// close, then delete
	const closed = run(ctx, { action: "close", id: "project#1" });
	assert.equal(closed.isError, undefined, text(closed));
	const deleted = run(ctx, { action: "delete", id: "project#1" });
	assert.equal(deleted.isError, undefined, text(deleted));
	assert.match(text(deleted), /^deleted project#1/);
	assert.match(text(deleted), /cleared parent of project#2/);
	assert.match(text(deleted), /removed link blocks → project#1 on project#3/);
	assert.equal((deleted.details.item as { id: string }).id, "project#1");
	assert.deepEqual(deleted.details.cleaned, [
		{ number: 2, parent: 1 },
		{ number: 3, links: [{ type: "blocks", item: 1 }] },
	]);
	assert.equal(run(ctx, { action: "show", id: "project#1" }).isError, true);
	assert.equal(errorOf(run(ctx, { action: "show", id: "project#1" })).code, "not_found");
	assert.equal((run(ctx, { action: "show", id: "project#2" }).details.item as { parent?: number }).parent, undefined);
	assert.deepEqual((run(ctx, { action: "show", id: "project#3" }).details.item as { links: unknown[] }).links, []);
	// deleting it again is not_found, never a silent ok
	assert.equal(errorOf(run(ctx, { action: "delete", id: "project#1", force: true })).code, "not_found");
});

test("delete with force removes an open item directly; expectedRev conflicts and a missing id is refused", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Open one" });

	const noId = run(ctx, { action: "delete" });
	assert.equal(errorOf(noId).code, "invalid_request");
	const stale = run(ctx, { action: "delete", project: "project", id: "1", force: true, expectedRev: 99 });
	assert.equal(errorOf(stale).code, "conflict");
	assert.equal(errorOf(stale).current?.id, "project#1");
	assert.match(errorOf(stale).hint ?? "", /re-read/);
	assert.equal(run(ctx, { action: "show", id: "project#1" }).isError, undefined, "the conflict wrote nothing");

	const forced = run(ctx, { action: "delete", project: "project", id: "1", force: true, expectedRev: 1 });
	assert.equal(forced.isError, undefined, text(forced));
	assert.match(text(forced), /^deleted project#1/);
	// the number is not reused
	const next = run(ctx, { action: "new", project: "project", title: "Second" });
	assert.equal((next.details.item as { id: string }).id, "project#2");
});

// ---------------------------------------------------------------------------
// scoped state labels, board lists and the migration (phase 2)
// ---------------------------------------------------------------------------

test("new and update keep scoped labels exclusive and there is no status field", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);

	// a new item gets no label at all: it only shows up in the Open list
	const plain = run(ctx, { action: "new", project: "project", title: "Plain" });
	assert.equal(plain.isError, undefined, text(plain));
	assert.deepEqual((plain.details.item as { labels: string[] }).labels, []);
	assert.equal("status" in (plain.details.item as Record<string, unknown>), false, "no status mirror");
	assert.match(text(plain), /^created project#1: Plain/);

	// a state:: label in `labels` is the item's state
	const labelled = run(ctx, { action: "new", project: "project", title: "Labelled", labels: ["bug", "state::doing"] });
	assert.equal(labelled.isError, undefined, text(labelled));
	assert.deepEqual((labelled.details.item as { labels: string[] }).labels, ["bug", "state::doing"]);
	assert.match(text(labelled), /^created project#2: Labelled/);

	// two state labels: the last one wins (scoped labels are exclusive)
	const exclusive = run(ctx, {
		action: "new",
		project: "project",
		title: "Exclusive",
		labels: ["state::todo", "state::done"],
	});
	assert.equal(exclusive.isError, undefined, text(exclusive));
	assert.deepEqual((exclusive.details.item as { labels: string[] }).labels, ["state::done"]);
	assert.match(text(exclusive), /scoped labels are exclusive/);

	// a legacy `status` param is ignored: `labels` is the only way to give a state
	const legacy = run(ctx, { action: "new", project: "project", title: "Legacy", status: "done" });
	assert.equal(legacy.isError, undefined, text(legacy));
	assert.deepEqual((legacy.details.item as { labels: string[] }).labels, []);

	// update: labels replace the state label (mutually exclusive)
	const updated = run(ctx, { action: "update", id: "project#1", labels: ["state::doing", "x"] });
	assert.equal(updated.isError, undefined, text(updated));
	assert.deepEqual((updated.details.item as { labels: string[] }).labels, ["state::doing", "x"]);
	const swapped = run(ctx, { action: "update", id: "project#1", labels: ["state::idea", "x"] });
	assert.equal(swapped.isError, undefined, text(swapped));
	assert.deepEqual((swapped.details.item as { labels: string[] }).labels, ["state::idea", "x"]);
});

test("a label list is a plain label: add/remove drives the board and close is its own axis", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx, "project");
	// project_update { lists } registers a priority::high list next to the seed ones
	const patched = run(ctx, {
		action: "project_update",
		project: "project",
		labels: ["state::doing", "state::todo", "state::idea", "state::done", "priority::high"],
		lists: ["state::doing", "state::todo", "state::idea", "state::done", "priority::high"],
	});
	assert.equal(patched.isError, undefined, text(patched));
	assert.deepEqual(
		(patched.details.project as { lists: Array<{ id: string }> }).lists.map((list) => list.id),
		["state-doing", "state-todo", "state-idea", "state-done", "priority-high"],
	);

	run(ctx, { action: "new", project: "project", title: "Prioritised", labels: ["ui", "state::doing"] });
	// another scope's label is simply added beside the one it carries
	const added = run(ctx, { action: "label", id: "project#1", add: ["priority::high"] });
	assert.equal(added.isError, undefined, text(added));
	assert.deepEqual(
		(added.details.item as { labels: string[] }).labels,
		["ui", "state::doing", "priority::high"],
		"a label list of another scope only adds its label",
	);
	// ..and taking it off drops just that label
	const removed = run(ctx, { action: "label", id: "project#1", remove: ["priority::high"] });
	assert.equal(removed.isError, undefined, text(removed));
	assert.deepEqual((removed.details.item as { labels: string[] }).labels, ["ui", "state::doing"]);

	// the move between two label columns the TUI/web do: add the target, drop the source
	const moved = run(ctx, {
		action: "update",
		id: "project#1",
		labels: ["ui", "state::todo"],
	});
	assert.equal(moved.isError, undefined, text(moved));
	const board = run(ctx, { action: "board", project: "project" });
	assert.match(text(board), /Doing \(0\):/);
	assert.match(text(board), /Todo \(1\):\n {2}project#1 {2}Prioritised/);

	// close is separate: a label patch on a closed item keeps it closed
	run(ctx, { action: "close", id: "project#1" });
	const relabel = run(ctx, { action: "label", id: "project#1", add: ["state::idea"] });
	assert.equal(relabel.isError, undefined, text(relabel));
	const closedItem = run(ctx, { action: "show", id: "project#1" }).details.item as {
		archived?: boolean;
		closedAt: number | null;
		labels: string[];
	};
	assert.deepEqual(closedItem.labels, ["ui", "state::idea"]);
	assert.equal(closedItem.archived, true, "a label patch never reopens an item");
	assert.notEqual(closedItem.closedAt, null);

	// reopening is explicit: update { archived: false } (or the reopen action)
	const reopened = run(ctx, { action: "update", id: "project#1", archived: false });
	assert.equal(reopened.isError, undefined, text(reopened));
	const openItem = run(ctx, { action: "show", id: "project#1" }).details.item as {
		archived?: boolean;
		closedAt: number | null;
	};
	assert.equal(openItem.archived, undefined);
	assert.equal(openItem.closedAt, null);
});

test("lists reports every board list, the List Options and the counts, deduplicated", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx, "project", "Project");
	run(ctx, { action: "new", project: "project", title: "One", labels: ["state::doing"] });
	run(ctx, { action: "new", project: "project", title: "Two", labels: ["state::todo"] });
	run(ctx, { action: "new", project: "project", title: "Three", labels: ["state::todo"] });
	run(ctx, { action: "close", id: "project#3" });

	const lists = run(ctx, { action: "lists" });
	assert.equal(lists.isError, undefined, text(lists));
	// 3 items, not 5: a card in Open and its state list is counted once
	assert.match(text(lists), /^kanban lists project: 3 items \(2 open, 1 closed\)/);
	assert.match(text(lists), /List Options: showOpenList=true {2}showClosedList=false/);
	assert.match(text(lists), /\n {2}open +Open +2 items\n/);
	assert.match(text(lists), /\n {2}state-doing +Doing +1 item\n/);
	assert.match(text(lists), /\n {2}state-todo +Todo +1 item {2}\(\+1 closed\)\n/);
	assert.match(text(lists), /\n {2}closed +Closed +1 item {2}\(hidden: showClosedList is false\)\n/);
	assert.match(text(lists), /add or remove labels with: \{ action: "label", id, add: \[<label>\] \}/);
	assert.match(text(lists), /close\/reopen with: \{ action: "close", id \}/);
	assert.match(text(lists), /add, remove or reorder label lists with: \{ action: "project_update", project, lists:/);
	const details = lists.details as {
		total: number;
		open: number;
		closed: number;
		showOpenList: boolean;
		showClosedList: boolean;
		lists: Array<{ id: string; kind: string; count: number; closed?: number; visible: boolean; hiddenBy?: string }>;
	};
	assert.equal(details.total, 3);
	assert.equal(details.open, 2);
	assert.equal(details.closed, 1);
	assert.equal(details.showOpenList, true);
	assert.equal(details.showClosedList, false);
	assert.deepEqual(
		details.lists.map((list) => [list.id, list.kind, list.count, list.visible]),
		[
			["open", "open", 2, true],
			["state-doing", "label", 1, true],
			["state-todo", "label", 1, true],
			["state-idea", "label", 0, true],
			["state-done", "label", 0, true],
			["closed", "closed", 1, false],
		],
	);
	assert.equal(details.lists.find((list) => list.id === "closed")?.hiddenBy, "showClosedList");
	assert.equal(details.lists.find((list) => list.id === "state-todo")?.closed, 1, "the archived card is counted, not listed");

	// the global view has its OWN board config (`projects.json.globalBoard`): by
	// default it is the empty default board (Open/Closed only, no label list) —
	// never the union of the projects' lists
	useProject(ctx, "second", "Second");
	run(ctx, { action: "new", project: "second", title: "Elsewhere", labels: ["state::doing"] });
	const all = run(ctx, { action: "lists", scope: "all" });
	assert.equal(all.isError, undefined, text(all));
	assert.match(text(all), /^kanban lists all projects: 4 items \(3 open, 1 closed\)/);
	assert.match(text(all), /List Options: showOpenList=true {2}showClosedList=false/);
	const allDetails = all.details as { lists: Array<{ id: string; count: number; visible: boolean }> };
	assert.deepEqual(
		allDetails.lists.map((list) => [list.id, list.count]),
		[
			["open", 3],
			["closed", 1],
		],
		"no project label list leaks into the overview",
	);
	assert.match(text(all), /project_update", scope: "all", lists:/, "the global wording names the global patch");
});

test("project_update scope all patches the global overview board, not a project", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx, "alpha", "Alpha");
	useProject(ctx, "beta", "Beta", []);
	run(ctx, { action: "new", project: "alpha", title: "Alpha todo", labels: ["state::todo", "bug"] });
	run(ctx, { action: "new", project: "alpha", title: "Alpha closed", labels: ["state::todo"] });
	run(ctx, { action: "close", id: "alpha#2" });
	// beta's board declares no label list at all: a global label list is just a
	// label, so it buckets beta's card all the same
	run(ctx, { action: "new", project: "beta", title: "Beta bug", labels: ["bug"] });

	// nothing to patch is refused, and no project is touched by a global patch
	const empty = run(ctx, { action: "project_update", scope: "all" });
	assert.equal(empty.isError, true);
	assert.match(errorOf(empty).message, /scope "all" needs at least one of lists, showOpenList, showClosedList/);
	const withProject = run(ctx, { action: "project_update", project: "alpha", scope: "all", showClosedList: true });
	assert.equal(withProject.isError, true);
	assert.match(errorOf(withProject).message, /drop `project`/);
	const withName = run(ctx, { action: "project_update", scope: "all", name: "Nope" });
	assert.equal(withName.isError, true);
	assert.match(errorOf(withName).message, /belong to one project/);
	const badLists = run(ctx, { action: "project_update", scope: "all", lists: [""] });
	assert.equal(badLists.isError, true);
	assert.match(errorOf(badLists).message, /lists must be an array of labels/);

	// the global patch adds label lists and turns the Closed list on — the answer
	// carries `globalBoard` (the overview is not a project)
	const patched = run(ctx, {
		action: "project_update",
		scope: "all",
		lists: ["state::todo", "bug"],
		showClosedList: true,
	});
	assert.equal(patched.isError, undefined, text(patched));
	assert.match(text(patched), /^updated the global overview \(all projects\) — List Options: showOpenList=true showClosedList=true/);
	assert.equal(patched.details.scope, "all");
	assert.equal(patched.details.project, undefined, "a global patch never answers with a project");
	const globalBoard = patched.details.globalBoard as {
		lists: Array<{ id: string; kind: string; label?: string; name: string }>;
		listOptions: { showOpenList: boolean; showClosedList: boolean };
	};
	assert.deepEqual(
		globalBoard.lists.map((list) => list.id),
		["open", "state-todo", "bug", "closed"],
		"an empty global label list is kept too (state-doing was never added)",
	);
	assert.deepEqual(globalBoard.listOptions, { showOpenList: true, showClosedList: true });

	// the overview follows: the global label lists bucket BOTH projects' items,
	// whether or not the card's own project declares the list
	const board = run(ctx, { action: "board", scope: "all" });
	assert.equal(board.isError, undefined, text(board));
	const columns = board.details.columns as Array<{ id: string; items: Array<{ id: string }> }>;
	assert.deepEqual(columns.map((column) => column.id), ["open", "state-todo", "bug", "closed"]);
	assert.deepEqual(
		columns.find((column) => column.id === "state-todo")?.items.map((item) => item.id),
		["alpha#1"],
		"alpha's closed card is only in Closed",
	);
	assert.deepEqual(columns.find((column) => column.id === "bug")?.items.map((item) => item.id), [
		"alpha#1",
		"beta#1",
	]);
	assert.deepEqual(columns.find((column) => column.id === "closed")?.items.map((item) => item.id), ["alpha#2"]);

	// `lists scope all` reports that same global board config
	const lists = run(ctx, { action: "lists", scope: "all" });
	assert.match(text(lists), /List Options: showOpenList=true {2}showClosedList=true/);
	const summary = lists.details.lists as Array<{ id: string; count: number; visible: boolean; label?: string }>;
	assert.deepEqual(
		summary.map((list) => [list.id, list.count, list.visible]),
		[
			["open", 2, true],
			["state-todo", 1, true],
			["bug", 2, true],
			["closed", 1, true],
		],
	);
	assert.equal(summary.find((list) => list.id === "bug")?.label, "bug");

	// a PROJECT patch writes only that project's board: the global config is intact
	const alphaPatch = run(ctx, { action: "project_update", project: "alpha", showClosedList: false });
	assert.equal(alphaPatch.isError, undefined, text(alphaPatch));
	assert.equal((alphaPatch.details.project as { listOptions: { showClosedList: boolean } }).listOptions.showClosedList, false);
	const stillGlobal = run(ctx, { action: "lists", scope: "all" });
	assert.match(text(stillGlobal), /List Options: showOpenList=true {2}showClosedList=true/);

	// a partial global patch keeps the other fields, and `lists: []` drops every
	// global label list again
	const off = run(ctx, { action: "project_update", scope: "all", lists: [], showClosedList: false });
	assert.equal(off.isError, undefined, text(off));
	assert.deepEqual(
		(off.details.globalBoard as { lists: Array<{ id: string }> }).lists.map((list) => list.id),
		["open", "closed"],
	);
	assert.deepEqual((off.details.globalBoard as { listOptions: unknown }).listOptions, {
		showOpenList: true,
		showClosedList: false,
	});
});

test("project_update turns the List Options on and off, and the board follows them", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx, "project", "Project");
	run(ctx, { action: "new", project: "project", title: "Closed one", labels: ["state::done"] });
	run(ctx, { action: "close", id: "project#1" });

	const before = run(ctx, { action: "board", project: "project" });
	assert.deepEqual(before.details.listOptions, { showOpenList: true, showClosedList: false });
	assert.equal((before.details.columns as Array<{ id: string }>).some((column) => column.id === "closed"), false);

	const updated = run(ctx, { action: "project_update", project: "project", showClosedList: true });
	assert.equal(updated.isError, undefined, text(updated));
	const summary = updated.details.project as {
		listOptions: { showOpenList: boolean; showClosedList: boolean };
		lists: Array<{ id: string; label?: string; name: string }>;
		columns: string[];
	};
	assert.deepEqual(summary.listOptions, { showOpenList: true, showClosedList: true });
	assert.deepEqual(summary.lists.map((list) => list.id), ["state-doing", "state-todo", "state-idea", "state-done"]);
	assert.equal(summary.lists[0]?.label, "state::doing");
	assert.equal(summary.lists[0]?.name, "Doing");
	assert.deepEqual(summary.columns, ["doing", "todo", "planning", "idea", "done"], "columns stay for old readers");

	const after = run(ctx, { action: "board", project: "project" });
	assert.deepEqual(after.details.listOptions, { showOpenList: true, showClosedList: true });
	assert.match(text(after), /Closed \(1\):\n  project#1  Closed one  #state::done  \(closed\)/);
	assert.match(text(after), /^kanban project: 1 item \(open 0, state-doing 0, state-todo 0, state-idea 0, state-done 0, closed 1\)/);

	const noOpen = run(ctx, {
		action: "project_update",
		project: "project",
		showOpenList: false,
		showClosedList: false,
	});
	assert.equal(noOpen.isError, undefined, text(noOpen));
	const noOpenBoard = run(ctx, { action: "board", project: "project" });
	assert.deepEqual(noOpenBoard.details.listOptions, { showOpenList: false, showClosedList: false });
	assert.deepEqual(
		(noOpenBoard.details.columns as Array<{ id: string }>).map((column) => column.id),
		["state-doing", "state-todo", "state-idea", "state-done"],
	);
	const lists = run(ctx, { action: "lists", project: "project" });
	assert.match(text(lists), /\n {2}open +Open +0 items {2}\(hidden: showOpenList is false\)\n/);

	// project_update { lists } replaces the label lists in board order: reorder, remove, add
	const reordered = run(ctx, {
		action: "project_update",
		project: "project",
		lists: ["state::todo", "state::doing"],
	});
	assert.equal(reordered.isError, undefined, text(reordered));
	assert.deepEqual(
		(reordered.details.project as { lists: Array<{ id: string }> }).lists.map((list) => list.id),
		["state-todo", "state-doing"],
	);
	const afterLists = run(ctx, { action: "board", project: "project" });
	assert.deepEqual(
		(afterLists.details.columns as Array<{ id: string }>).map((column) => column.id),
		["state-todo", "state-doing"],
	);
	// the removed lists are gone from the board (Idea/Done no longer render)
	assert.equal(text(afterLists).includes("Idea ("), false, text(afterLists));
	assert.equal(text(afterLists).includes("Done ("), false, text(afterLists));
	// invalid `lists` values are refused, never silently written
	assert.equal(errorOf(run(ctx, { action: "project_update", project: "project", lists: ["state::todo", ""] })).code, "invalid_request");
	// …but an EMPTY `lists` is legal: the last label list can be removed and the
	// board keeps Open/Closed (GitLab allows a board with no label list)
	const emptied = run(ctx, { action: "project_update", project: "project", lists: [] });
	assert.equal(emptied.isError, undefined, text(emptied));
	assert.deepEqual((emptied.details.project as { lists: Array<{ id: string }> }).lists, []);
	const noListsBoard = run(ctx, { action: "board", project: "project" });
	assert.deepEqual(
		(noListsBoard.details.columns as Array<{ id: string }>).map((column) => column.id),
		[],
		"with showOpenList false and showClosedList false no list is left to render",
	);
	// …and the empty report blames the config, never the registry (the project IS registered)
	assert.ok(
		text(noListsBoard).includes("(no visible lists — enable Show Open list / Show Closed list or add a label list)"),
		text(noListsBoard),
	);
	assert.equal(text(noListsBoard).includes("is the project registered"), false, text(noListsBoard));
	// the empty list config is really persisted, not re-derived on the next read
	const showed = run(ctx, { action: "project_update", project: "project", showOpenList: true });
	assert.equal(showed.isError, undefined, text(showed));
	const openOnly = run(ctx, { action: "board", project: "project" });
	assert.deepEqual(
		(openOnly.details.columns as Array<{ id: string }>).map((column) => column.id),
		["open"],
	);
	// the closed item stays closed: Open renders alone, the closed one is not in it
	assert.equal(text(openOnly).includes("project#1"), false, text(openOnly));
});

test("migrate brings an old store to the board-list shape, is idempotent and honours dryRun", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	const root = harness.kanbanDir;
	const board = join(root, "boards", "old");
	mkdirSync(join(board, "items"), { recursive: true });
	writeFileSync(
		join(root, "projects.json"),
		`${JSON.stringify({
			v: 1,
			projects: [
				{
					id: "old",
					name: "Old",
					repos: [],
					paths: [],
					columns: [
						{ id: "doing", name: "Doing", canonical: "doing" },
						{ id: "todo", name: "Todo", canonical: "todo" },
						{ id: "planning", name: "Planning", canonical: "planning" },
						{ id: "idea", name: "Idea", canonical: "idea" },
						{ id: "done", name: "Done", canonical: "done", done: true },
					],
					labels: [],
					createdAt: 1,
					updatedAt: 1,
				},
			],
		})}\n`,
		"utf8",
	);
	writeFileSync(
		join(board, "meta.json"),
		`${JSON.stringify({ v: 1, labels: [], nextNumber: 3 })}\n`,
		"utf8",
	);
	const legacy = (number: number, title: string, status: string) => ({
		v: 1,
		number,
		project: "old",
		title,
		description: "",
		status,
		order: number * 1024,
		assignees: [],
		participants: [],
		labels: ["legacy"],
		links: [],
		comments: 0,
		createdBy: { id: "human:old", kind: "human", name: "old" },
		createdAt: 1000,
		updatedBy: { id: "human:old", kind: "human", name: "old" },
		updatedAt: 1000,
		closedAt: null,
		rev: 1,
	});
	writeFileSync(join(board, "items", "1.json"), `${JSON.stringify(legacy(1, "Doing one", "doing"))}\n`, "utf8");
	writeFileSync(join(board, "items", "2.json"), `${JSON.stringify(legacy(2, "Planned one", "planning"))}\n`, "utf8");

	// dryRun reports what would change and writes nothing
	const dry = run(ctx, { action: "migrate", dryRun: true });
	assert.equal(dry.isError, undefined, text(dry));
	assert.match(text(dry), /^kanban migrate \(dry run\): 1 project, 2 items changed/);
	assert.equal((dry.details.report as { dryRun: boolean }).dryRun, true);
	assert.equal(JSON.parse(readFileSync(join(board, "items", "1.json"), "utf8")).labels.includes("state::doing"), false);
	assert.equal(existsSync(join(root, "backups")), false);

	// the real run migrates the registry, the meta and every item, and takes a backup
	const migrated = run(ctx, { action: "migrate" });
	assert.equal(migrated.isError, undefined, text(migrated));
	const report = migrated.details.report as {
		itemsChanged: number;
		statusesStripped: number;
		backup: string | null;
		projects: Array<{ project: string; labelsAdded: string[]; itemsChanged: number; statusesStripped: number; boardAdded: boolean }>;
	};
	assert.equal(report.itemsChanged, 2);
	assert.equal(report.statusesStripped, 2, "both legacy status fields are stripped");
	assert.equal(report.projects[0]?.project, "old");
	assert.equal(report.projects[0]?.boardAdded, true);
	assert.deepEqual(report.projects[0]?.labelsAdded, ["state::doing", "state::todo", "state::idea", "state::done"]);
	assert.equal(report.backup !== null && existsSync(report.backup), true);
	assert.match(text(migrated), /backup: /);
	assert.match(text(migrated), /2 legacy status fields stripped/);
	const first = JSON.parse(readFileSync(join(board, "items", "1.json"), "utf8")) as { labels: string[]; status?: string };
	assert.deepEqual(first.labels, ["legacy", "state::doing"]);
	assert.equal("status" in first, false, "the legacy status field is gone");
	const second = JSON.parse(readFileSync(join(board, "items", "2.json"), "utf8")) as { labels: string[]; status?: string };
	assert.deepEqual(second.labels, ["legacy", "state::idea"], "planning folds into state::idea");
	assert.equal("status" in second, false);
	const registry = JSON.parse(readFileSync(join(root, "projects.json"), "utf8")) as {
		projects: Array<{ columns: unknown[]; labels: string[]; board: { lists: Array<{ id: string; label?: string }>; showOpenList: boolean; showClosedList: boolean } }>;
	};
	assert.deepEqual(registry.projects[0]?.labels, ["state::doing", "state::todo", "state::idea", "state::done"]);
	assert.equal(registry.projects[0]?.columns.length, 5, "columns stays for old readers");
	// a board derived from a legacy `columns[]` is plain labels: the declared column
	// names are the list labels (no state scope, no planning → idea fold)
	assert.deepEqual(registry.projects[0]?.board.lists.map((list) => list.label), [
		"doing",
		"todo",
		"planning",
		"idea",
		"done",
	]);
	assert.equal(registry.projects[0]?.board.showOpenList, true);
	assert.equal(registry.projects[0]?.board.showClosedList, false);

	// a second run writes nothing and takes no new backup
	const again = run(ctx, { action: "migrate" });
	assert.equal(again.isError, undefined, text(again));
	const againReport = again.details.report as { itemsChanged: number; statusesStripped: number; backup: string | null };
	assert.equal(againReport.itemsChanged, 0);
	assert.equal(againReport.statusesStripped, 0);
	assert.equal(againReport.backup, null);
	assert.match(text(again), /already migrated — nothing was written/);
});

test("show lists the labels only — there is no derived state line", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx, "project", "Project");
	const board = join(harness.kanbanDir, "boards", "project");
	mkdirSync(join(board, "items"), { recursive: true });
	writeFileSync(
		join(board, "items", "1.json"),
		`${JSON.stringify({
			v: 1,
			number: 1,
			project: "project",
			title: "No label",
			description: "",
			order: 1024,
			assignees: [],
			labels: ["legacy"],
			links: [],
			comments: 0,
			createdAt: 1000,
			updatedAt: 1000,
			closedAt: null,
			rev: 1,
		})}\n`,
		"utf8",
	);

	const shown = run(ctx, { action: "show", id: "project#1" });
	assert.equal(shown.isError, undefined, text(shown));
	assert.match(text(shown), /\nlabels: legacy\n/);
	assert.equal(/^state: /m.test(text(shown)), false, "show never invents a state line");
	assert.deepEqual((shown.details.item as { labels: string[] }).labels, ["legacy"]);
	assert.equal("state" in (shown.details.item as Record<string, unknown>), false, "no derived state field");

	const listed = run(ctx, { action: "board", project: "project" });
	assert.match(text(listed), /^kanban project: 1 item \(open 1, state-doing 0, state-todo 0, state-idea 0, state-done 0\)/);
	assert.match(text(listed), /Open \(1\):\n  project#1  No label  #legacy/);
});

test("renderBoardText counts a card once across Open and its label lists", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx, "project", "Project");
	run(ctx, { action: "new", project: "project", title: "Alpha", labels: ["state::doing"] });
	run(ctx, { action: "new", project: "project", title: "Beta", labels: ["state::todo"] });
	const view = boardView({ dir: harness.kanbanDir, project: "project" });
	const rendered = tool!.renderBoardText(view, { title: "project" });
	assert.match(rendered, /^kanban project: 2 items \(open 2, state-doing 1, state-todo 1, state-idea 0, state-done 0\)/);
	assert.equal((rendered.match(/project#1 {2}Alpha/g) ?? []).length, 2, "Alpha is in Open and in Doing");
	assert.match(rendered, /\nOpen \(2\):\n  project#1 {2}Alpha/);
	assert.match(rendered, /\nDoing \(1\):\n  project#1 {2}Alpha/);
	// the same text is what the board action returns
	const boardText = text(run(ctx, { action: "board", project: "project" }));
	assert.equal(boardText, rendered);
});

test("label patches never reopen a closed item and reopen is explicit (update { archived: false })", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Closed one", labels: ["state::doing"] });
	run(ctx, { action: "close", id: "project#1" });
	assert.equal((run(ctx, { action: "show", id: "project#1" }).details.item as { archived?: boolean }).archived, true);

	// a label patch changes the labels and KEEPS the item closed
	const labelled = run(ctx, { action: "label", id: "project#1", add: ["state::done"] });
	assert.equal(labelled.isError, undefined, text(labelled));
	const afterLabel = run(ctx, { action: "show", id: "project#1" }).details.item as {
		archived?: boolean;
		closedAt: number | null;
		labels: string[];
	};
	assert.deepEqual(afterLabel.labels, ["state::done"]);
	assert.equal(afterLabel.archived, true, "a label never reopens an item");
	assert.notEqual(afterLabel.closedAt, null, "and keeps its close time");

	// reopening is the archive flag: update { archived: false } reopens, labels kept
	const reopened = run(ctx, { action: "update", id: "project#1", archived: false });
	assert.equal(reopened.isError, undefined, text(reopened));
	const afterReopen = run(ctx, { action: "show", id: "project#1" }).details.item as {
		archived?: boolean;
		closedAt: number | null;
		labels: string[];
	};
	assert.equal(afterReopen.archived, undefined);
	assert.equal(afterReopen.closedAt, null);
	assert.deepEqual(afterReopen.labels, ["state::done"], "reopening leaves the labels alone");

	// update { labels } changes the labels and keeps it closed again
	run(ctx, { action: "close", id: "project#1" });
	const updated = run(ctx, { action: "update", id: "project#1", labels: ["state::idea"] });
	assert.equal(updated.isError, undefined, text(updated));
	const afterUpdate = run(ctx, { action: "show", id: "project#1" }).details.item as {
		archived?: boolean;
		closedAt: number | null;
		labels: string[];
	};
	assert.deepEqual(afterUpdate.labels, ["state::idea"]);
	assert.equal(afterUpdate.archived, true, "update keeps the item in the Closed list");
	assert.notEqual(afterUpdate.closedAt, null, "and keeps its close time");
});

test("a mixed-case state label is stored canonical and still drives the board and the label filter", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	const created = run(ctx, { action: "new", project: "project", title: "Caps", labels: ["state::Doing"] });
	assert.equal(created.isError, undefined, text(created));
	assert.deepEqual((created.details.item as { labels: string[] }).labels, ["state::doing"]);
	const listed = run(ctx, { action: "list", label: "doing" });
	assert.match(text(listed), /^kanban list project: 1 item/);
	assert.equal((listed.details.items as unknown[]).length, 1);
	const byFull = run(ctx, { action: "list", label: "state::doing" });
	assert.equal((byFull.details.items as unknown[]).length, 1);
	assert.match(text(run(ctx, { action: "board", project: "project" })), /Doing \(1\):\n {2}project#1 {2}Caps/);
	// an explicit state::planning label keeps the name planning (there is no state alias on labels)
	const planned = run(ctx, { action: "update", id: "project#1", labels: ["state::planning"] });
	assert.equal(planned.isError, undefined, text(planned));
	assert.deepEqual((planned.details.item as { labels: string[] }).labels, ["state::planning"]);
});

test("lists (scope all) reports the GLOBAL board config's own lists and List Options", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx, "alpha", "Alpha");
	useProject(ctx, "beta", "Beta");
	run(ctx, { action: "new", project: "alpha", title: "Alpha open" });
	run(ctx, { action: "new", project: "alpha", title: "Alpha closed", labels: ["state::todo"] });
	run(ctx, { action: "close", id: "alpha#2" });
	run(ctx, { action: "new", project: "beta", title: "Beta open", labels: ["state::todo"] });

	// the overview starts on the empty default board: Open plus a hidden Closed
	const hidden = run(ctx, { action: "lists", scope: "all" });
	assert.equal(hidden.isError, undefined, text(hidden));
	assert.match(text(hidden), /List Options: showOpenList=true {2}showClosedList=false/);
	const hiddenLists = hidden.details.lists as Array<{
		id: string;
		visible: boolean;
		count: number;
		closed?: number;
		hiddenBy?: string;
	}>;
	assert.deepEqual(
		hiddenLists.map((list) => list.id),
		["open", "closed"],
		"the projects' label lists are not the overview's",
	);
	const hiddenClosed = hiddenLists.find((list) => list.id === "closed");
	assert.equal(hiddenClosed?.visible, false);
	assert.equal(hiddenClosed?.hiddenBy, "showClosedList");
	assert.equal(hiddenClosed?.count, 1, "the overview's Closed list holds every project's archived items");

	// a PROJECT turning its Closed list on changes nothing in the overview
	const projectPatch = run(ctx, { action: "project_update", project: "beta", showClosedList: true });
	assert.equal(projectPatch.isError, undefined, text(projectPatch));
	const unchanged = run(ctx, { action: "lists", scope: "all" });
	assert.match(text(unchanged), /List Options: showOpenList=true {2}showClosedList=false/);
	assert.equal(
		(unchanged.details.lists as Array<{ id: string; visible: boolean }>).find((list) => list.id === "closed")?.visible,
		false,
	);

	// the overview's own List Options and label lists are the ones that show up
	const globalPatch = run(ctx, {
		action: "project_update",
		scope: "all",
		showClosedList: true,
		lists: ["state::todo"],
	});
	assert.equal(globalPatch.isError, undefined, text(globalPatch));
	const shown = run(ctx, { action: "lists", scope: "all" });
	assert.match(text(shown), /List Options: showOpenList=true {2}showClosedList=true/);
	const lists = shown.details.lists as Array<{ id: string; visible: boolean; count: number; closed?: number }>;
	assert.equal(lists.find((list) => list.id === "closed")?.visible, true);
	assert.equal(lists.find((list) => list.id === "closed")?.count, 1, "alpha's archived item is in the overview's Closed list");
	assert.equal(
		lists.find((list) => list.id === "state-todo")?.count,
		1,
		"the global label list counts the open card carrying the label, in either project",
	);
	assert.equal(lists.find((list) => list.id === "state-todo")?.closed, undefined, "and is no longer a hidden chip");
});
