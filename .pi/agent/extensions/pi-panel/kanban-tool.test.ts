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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

/** Register a project through the tool (the only way a project comes to exist). */
function useProject(ctx: FakeCtx, id = "project", name = id): void {
	const created = run(ctx, { action: "project_new", name, id });
	assert.equal(created.isError, undefined, text(created));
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
		"status",
		"title",
		"description",
		"message",
		"assignees",
		"labels",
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
	assert.equal(item.status, "todo", "default column");
	assert.match(text(created), /^created project#1 in todo: First item/);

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

	const badStatus = run(ctx, { action: "new", project: "project", title: "x", status: "nope" });
	assert.equal(errorOf(badStatus).code, "invalid_request");
	assert.match(errorOf(badStatus).message, /unknown status "nope".*columns: doing/);

	const first = run(ctx, { action: "new", project: "project", title: "Parent", status: "todo" });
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
	assert.deepEqual(item.labels, ["kanban", "p3"]);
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
	run(ctx, { action: "new", project: "project", title: "One", status: "doing" });
	run(ctx, { action: "new", project: "project", title: "Two", status: "todo" });
	run(ctx, { action: "new", project: "project", title: "Three", status: "todo" });
	run(ctx, { action: "archive", id: "project#3" });

	const board = run(ctx, { action: "board" });
	assert.match(text(board), /^kanban project: 2 items \(doing 1, todo 1, planning 0, idea 0, done 0\)/);
	assert.match(text(board), /doing \(1\):\n  project#1  One/);
	assert.match(text(board), /todo \(1\):\n  project#2  Two/);
	const columns = board.details.columns as Array<{ id: string; count: number; items: Array<{ id: string }> }>;
	assert.deepEqual(columns.map((column) => [column.id, column.count]), [
		["doing", 1],
		["todo", 1],
		["planning", 0],
		["idea", 0],
		["done", 0],
	]);

	const withArchived = run(ctx, { action: "board", includeArchived: true });
	assert.match(text(withArchived), /todo \(2\)/);
	assert.match(text(withArchived), /project#3  Three  \(closed\)/);

	const limited = run(ctx, { action: "board", limit: 1 });
	assert.equal((limited.details.columns as Array<{ items: unknown[] }>)[0].items.length, 1);

	const list = run(ctx, { action: "list" });
	assert.match(text(list), /^kanban list project: 2 items/);
	assert.equal((list.details.items as unknown[]).length, 2);
	const todo = run(ctx, { action: "list", status: "todo" });
	assert.match(text(todo), /^kanban list project: 1 item/);
	const crossed = run(ctx, { action: "list", status: "done" });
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
	run(ctx, { action: "move", id: "project#1", status: "done" });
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
// update / move / conflict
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

	const badStatus = run(ctx, { action: "update", id: "project#1", status: "bogus" });
	assert.equal(errorOf(badStatus).code, "invalid_request");
});

test("move changes the column, validates it and stamps closedAt in a done column", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Movable" });

	const missing = run(ctx, { action: "move", id: "project#1" });
	assert.equal(errorOf(missing).code, "invalid_request");
	assert.match(errorOf(missing).message, /needs `status`/);

	const unknown = run(ctx, { action: "move", id: "project#1", status: "shipping" });
	assert.equal(errorOf(unknown).code, "invalid_request");
	assert.match(errorOf(unknown).message, /columns: doing, todo, planning, idea, done/);

	const moved = run(ctx, { action: "move", id: "project#1", status: "todo" });
	assert.equal(moved.isError, undefined, text(moved));
	assert.equal((moved.details.item as { status: string }).status, "todo");

	const done = run(ctx, { action: "move", id: "project#1", status: "done" });
	assert.equal(done.isError, undefined, text(done));
	assert.equal((done.details.item as { status: string }).status, "done");
	const shown = run(ctx, { action: "show", id: "project#1" });
	assert.equal((shown.details.item as { closedAt: number | null }).closedAt !== null, true);

	const stale = run(ctx, { action: "move", id: "project#1", status: "todo", expectedRev: 1 });
	assert.equal(errorOf(stale).code, "conflict");

	const notFound = run(ctx, { action: "move", id: "project#42", status: "todo" });
	assert.equal(errorOf(notFound).code, "not_found");
});

test("an explicit expectedRev that is not a non-negative integer is invalid_request and writes nothing", (t) => {
	const harness = makeHarness(t);
	const ctx = makeCtx(harness);
	useProject(ctx);
	run(ctx, { action: "new", project: "project", title: "Guarded" });

	const actions = [
		{ action: "update", id: "project#1", title: "Renamed" },
		{ action: "move", id: "project#1", status: "doing" },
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

	// nothing was written: title, status, archived and rev are untouched
	const shown = run(ctx, { action: "show", id: "project#1" });
	const item = shown.details.item as { title: string; status: string; archived?: boolean; rev: number };
	assert.equal(item.title, "Guarded");
	assert.equal(item.status, "todo");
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
	run(ctx, { action: "new", project: "project", title: "Done thing", status: "done" });

	const closed = run(ctx, { action: "close", id: "project#1" });
	assert.equal(closed.isError, undefined, text(closed));
	assert.match(text(closed), /^closed project#1 \(rev 2\)/);
	assert.equal((closed.details.item as { archived?: boolean }).archived, true);

	const board = run(ctx, { action: "board" });
	assert.match(text(board), /^kanban project: 0 items/);
	assert.match(text(board), /done \(0\):\n  … 1 closed \(pass includeArchived: true\)/);
	const columns = board.details.columns as Array<{ id: string; closed?: number }>;
	assert.equal(columns.find((column) => column.id === "done")?.closed, 1);
	assert.equal("closed" in (columns.find((column) => column.id === "todo") ?? {}), false);
	const list = run(ctx, { action: "list" });
	assert.match(text(list), /0 items/);

	// includeArchived brings it back, marked as closed
	const shownBoard = run(ctx, { action: "board", includeArchived: true });
	assert.match(text(shownBoard), /project#1  Done thing  \(closed\)/);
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
