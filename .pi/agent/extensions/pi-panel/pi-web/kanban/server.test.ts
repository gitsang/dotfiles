import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createProject } from "../../kanban/projects.ts";
import { createItem, updateItem } from "../../kanban/store.ts";
import { boardPaths } from "../../kanban/io.ts";
import { activate, paramsFromQuery, resolveKanbanDeps, watchedProjectsOf } from "./server.ts";
import { KANBAN_RPC_METHODS } from "./rpc.ts";
import { createBoardWatchSet } from "./watchset.ts";

const tempDirs: string[] = [];

function makeRoot(prefix = "pi-kanban-web-server-"): string {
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

interface StreamClientCapture {
	query: Record<string, string>;
	frames: any[];
	closed: boolean;
	send(event: string, data: unknown): void;
	onClose(callback: () => void): void;
	close(): void;
}

function makeClient(query: Record<string, string> = {}): StreamClientCapture {
	const closeCallbacks: Array<() => void> = [];
	const client: StreamClientCapture = {
		query,
		frames: [],
		closed: false,
		send(event, data) {
			if (event === "board") client.frames.push(data);
		},
		onClose(callback) {
			closeCallbacks.push(callback);
		},
		close() {
			client.closed = true;
			for (const callback of closeCallbacks) callback();
		},
	};
	return client;
}

interface HostCapture {
	ctx: any;
	rpc: Map<string, (params: unknown) => unknown>;
	streams: Map<string, (client: StreamClientCapture, req: any) => void>;
	disposed: string[];
}

function makeHost(): HostCapture {
	const rpc = new Map<string, (params: unknown) => unknown>();
	const streams = new Map<string, (client: StreamClientCapture, req: any) => void>();
	const disposed: string[] = [];
	const ctx = {
		name: "pi-panel.kanban",
		version: "0.1.0",
		log: { debug() {}, info() {}, warn() {}, error() {} },
		rpc: {
			register(method: string, handler: (params: unknown) => unknown) {
				rpc.set(method, handler);
				return () => {
					disposed.push(`rpc:${method}`);
					rpc.delete(method);
				};
			},
		},
		events: {
			stream(name: string, handler: (client: StreamClientCapture, req: any) => void) {
				streams.set(name, handler);
				return () => {
					disposed.push(`stream:${name}`);
					streams.delete(name);
				};
			},
		},
	};
	return { ctx, rpc, streams, disposed };
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const started = Date.now();
	while (!predicate()) {
		if (Date.now() - started > timeoutMs) throw new Error("waitFor timed out");
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

/** Point the kanban config at a throwaway root (config layers otherwise read the user's). */
function useTempKanbanRoot(root: string): void {
	process.env.PI_KANBAN_DIR = root;
	process.env.PI_CODING_AGENT_DIR = join(root, "agent");
	mkdirSync(join(root, "agent"), { recursive: true });
}

/**
 * The rendered cards of a board view, de-duplicated: an item sits in the Open
 * list AND in every label list it carries at the same time (GitLab behaviour).
 */
function cardsOf(board: any): any[] {
	const byId = new Map<string, any>();
	for (const column of board.board.columns) {
		for (const item of column.items) byId.set(item.id, item);
	}
	return [...byId.values()];
}

test("resolveKanbanDeps picks the kanban root and the human actor", () => {
	const root = makeRoot();
	const previousKanban = process.env.PI_KANBAN_DIR;
	const previousAgent = process.env.PI_CODING_AGENT_DIR;
	const previousUser = process.env.USER;
	try {
		useTempKanbanRoot(root);
		process.env.USER = "sang";
		const deps = resolveKanbanDeps();
		assert.equal(deps.root, root);
		assert.equal("autoRegisterProjects" in deps, false, "auto-registration is gone");
		assert.equal(deps.actor?.id, "human:sang");
		assert.equal(deps.actor?.kind, "human");
	} finally {
		if (previousKanban === undefined) delete process.env.PI_KANBAN_DIR;
		else process.env.PI_KANBAN_DIR = previousKanban;
		if (previousAgent === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousAgent;
		if (previousUser === undefined) delete process.env.USER;
		else process.env.USER = previousUser;
	}
});

test("paramsFromQuery flattens the stream query into board params", () => {
	// the default view is the global overview; `scope=project` narrows to one board
	assert.deepEqual(paramsFromQuery({}), { scope: "all" });
	assert.deepEqual(paramsFromQuery({ scope: "project", project: "alpha" }), {
		scope: "project",
		project: "alpha",
	});
	assert.deepEqual(
		paramsFromQuery({
			scope: "project",
			project: "alpha",
			q: "fix",
			assignee: "agent:bob",
			label: "bug",
			includeArchived: "1",
		}),
		{
			scope: "project",
			project: "alpha",
			filter: { q: "fix", assignee: "agent:bob", label: "bug", includeArchived: true },
		},
	);
	// the stream carries no `status`: an item carries labels only
	assert.deepEqual(paramsFromQuery({ scope: "project", project: "alpha", status: "todo" }), {
		scope: "project",
		project: "alpha",
	});
	assert.deepEqual(paramsFromQuery({ scope: "weird", includeArchived: "0" }), { scope: "all" });
	assert.deepEqual(
		paramsFromQuery({ cwd: "/work/repo" }),
		{ scope: "all" },
		"a cwd is not a project selector any more",
	);
});

test("watchedProjectsOf follows the payload: one board in project scope, every board globally", () => {
	assert.deepEqual(watchedProjectsOf({ ok: true, scope: "project", project: "alpha", projects: [] }), ["alpha"]);
	assert.deepEqual(watchedProjectsOf({ ok: true, scope: "project", project: null, projects: [] }), []);
	assert.deepEqual(
		watchedProjectsOf({ ok: true, scope: "all", project: null, projects: [{ id: "a" }, { id: "b" }] }),
		["a", "b"],
	);
	assert.deepEqual(watchedProjectsOf({ ok: false, code: "invalid", error: "no" }), []);
});

test("activate registers every RPC method plus the board stream and disposes them", async () => {
	const root = makeRoot();
	useTempKanbanRoot(root);
	const host = makeHost();
	const dispose = await activate(host.ctx);
	try {
		for (const method of KANBAN_RPC_METHODS) {
			assert.equal(host.rpc.has(method), true, `${method} is registered`);
		}
		assert.equal(host.streams.has("board"), true);
		assert.equal(host.rpc.size, KANBAN_RPC_METHODS.length);

		createProject({ id: "alpha", name: "Alpha" }, root);
		createItem(root, "alpha", { title: "Via store" });
		const board = host.rpc.get("board")?.({ project: "alpha" }) as any;
		assert.equal(board.ok, true);
		assert.equal(cardsOf(board).length, 1);
		const created = host.rpc.get("create")?.({ project: "alpha", title: "Via rpc" }) as any;
		assert.equal(created.ok, true);
		const bad = host.rpc.get("create")?.({ project: "alpha", title: "" }) as any;
		assert.deepEqual({ ok: bad.ok, code: bad.code }, { ok: false, code: "invalid" });
	} finally {
		dispose();
	}
	assert.equal(host.rpc.size, 0, "rpc handlers are disposed");
	assert.equal(host.streams.size, 0, "streams are disposed");
	assert.equal(host.disposed.length, KANBAN_RPC_METHODS.length + 1);
});

test("board stream: initial frame, push on change, deduped when nothing changed", async () => {
	const root = makeRoot();
	useTempKanbanRoot(root);
	createProject({ id: "alpha", name: "Alpha" }, root);
	const first = createItem(root, "alpha", { title: "Watch me" }, { actor: "human:test" });
	assert.equal(first.ok, true);

	const host = makeHost();
	const dispose = await activate(host.ctx);
	const client = makeClient({ scope: "project", project: "alpha" });
	try {
		host.streams.get("board")?.(client, { query: {} });
		await waitFor(() => client.frames.length >= 1);
		const initial = client.frames[0];
		assert.equal(initial.seq, 1);
		assert.equal(initial.ok, true);
		assert.equal(initial.project, "alpha");
		assert.equal(initial.board.all, false);
		assert.equal(cardsOf(initial).length, 1);
		assert.deepEqual(initial.board.listOptions, { showOpenList: true, showClosedList: false });

		// a store write on the watched board wakes the stream with a new frame
		const updated = updateItem(
			root,
			"alpha",
			1,
			{ title: "Renamed elsewhere" },
			{ actor: "agent:other-worker" },
		);
		assert.equal(updated.ok, true);
		await waitFor(() => client.frames.length >= 2);
		const pushed = client.frames[1];
		assert.equal(pushed.seq, 2);
		assert.equal(cardsOf(pushed)[0].title, "Renamed elsewhere");

		// a List Options change is a `projects.json` write: the registry watcher wakes
		// the stream, so the new Closed column arrives without a reload
		const patched = host.rpc.get("project_update")?.({
			project: "alpha",
			patch: { board: { showClosedList: true } },
		}) as any;
		assert.equal(patched.ok, true);
		await waitFor(() => client.frames.length >= 3);
		const withClosed = client.frames[2];
		assert.equal(withClosed.seq, 3);
		assert.deepEqual(withClosed.board.listOptions, { showOpenList: true, showClosedList: true });
		assert.equal(
			withClosed.board.columns.at(-1).id,
			"closed",
			"the Closed list is the last column of the pushed frame",
		);
		const settledFrames = client.frames.length;

		// rewriting the same bytes changes nothing: no frame is sent
		const paths = boardPaths(root, "alpha");
		const itemFile = join(paths.itemsDir, "1.json");
		const sameBytes = readFileSync(itemFile, "utf8");
		const settled = client.frames.length;
		writeFileSync(itemFile, sameBytes);
		await new Promise((resolve) => setTimeout(resolve, 250));
		assert.equal(client.frames.length, settled, "a change that leaves the payload identical sends no frame");
		assert.equal(settledFrames, 3);

		// closing the client stops the stream and releases the watchers
		client.close();
		const afterClose = client.frames.length;
		updateItem(root, "alpha", 1, { title: "After close" }, { actor: "agent:other-worker" });
		await new Promise((resolve) => setTimeout(resolve, 200));
		assert.equal(client.frames.length, afterClose);
	} finally {
		client.close();
		dispose();
	}
});

test("board stream: a client that connects for the global view hears about every board", async () => {
	const root = makeRoot();
	useTempKanbanRoot(root);
	createProject({ id: "alpha", name: "Alpha" }, root);
	createProject({ id: "beta", name: "Beta" }, root);
	createItem(root, "alpha", { title: "Alpha item" }, { actor: "human:test" });

	const host = makeHost();
	const dispose = await activate(host.ctx);
	const client = makeClient({ scope: "all" });
	try {
		host.streams.get("board")?.(client, { query: {} });
		await waitFor(() => client.frames.length >= 1);
		assert.equal(client.frames[0].scope, "all");
		assert.equal(client.frames[0].projects.length, 2);

		createItem(root, "beta", { title: "Beta item" }, { actor: "agent:other" });
		await waitFor(() => client.frames.length >= 2);
		const pushedTitles = cardsOf(client.frames[1])
			.map((item: any) => item.title)
			.sort();
		assert.deepEqual(pushedTitles, ["Alpha item", "Beta item"]);
	} finally {
		client.close();
		dispose();
	}
});

test("watchset watches boards and the registry, coalesces events and closes cleanly", async () => {
	const root = makeRoot();
	const boardDir = join(root, "boards", "alpha");
	mkdirSync(join(boardDir, "items"), { recursive: true });
	const changes: string[][] = [];
	const set = createBoardWatchSet(root, (changed) => changes.push(changed), { debounceMs: 5 });
	try {
		set.sync(["alpha"]);
		assert.deepEqual(set.projects, ["alpha"]);
		assert.equal(set.active, true);

		writeFileSync(join(boardDir, "items", "1.json"), "{}");
		await waitFor(() => changes.length >= 1);
		assert.equal(
			changes.some((batch) => batch.some((name) => name.startsWith("alpha/"))),
			true,
			`board write reported: ${JSON.stringify(changes)}`,
		);

		// a project whose board directory does not exist yet is re-armed after the boards watcher fires
		set.sync(["alpha", "beta"]);
		assert.deepEqual(set.projects, ["alpha", "beta"]);
		const before = changes.length;
		mkdirSync(join(root, "boards", "beta", "items"), { recursive: true });
		await waitFor(() => changes.length > before);
		set.sync(["alpha", "beta"]);
		const rearmed = changes.length;
		writeFileSync(join(root, "boards", "beta", "items", "2.json"), "{}");
		await waitFor(() => changes.length > rearmed);

		// an unlisted project is dropped from the watcher set
		set.sync(["alpha"]);
		assert.deepEqual(set.projects, ["alpha"]);

		// the registry file (root directory) is watched too
		const beforeRegistry = changes.length;
		writeFileSync(join(root, "projects.json"), JSON.stringify({ v: 1, projects: [] }));
		await waitFor(() => changes.length > beforeRegistry);
		assert.equal(
			changes.some((batch) => batch.some((name) => name.startsWith("root/"))),
			true,
		);
	} finally {
		set.close();
	}
	const afterClose = changes.length;
	writeFileSync(join(boardDir, "items", "3.json"), "{}");
	await new Promise((resolve) => setTimeout(resolve, 150));
	assert.equal(changes.length, afterClose, "close() stops every watcher");
	assert.equal(set.active, false);
});
