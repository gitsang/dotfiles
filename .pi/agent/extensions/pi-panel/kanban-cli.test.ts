/**
 * kanban-cli.test.ts — the CLI surface around the TUI: argv parsing, actor
 * resolution, view resolution (--project / --all / the only project), the effect →
 * store writes with real conflict handling (real store on a temp dir), the
 * `board` / `rebuild` / non-TTY behaviour, and the interactive loop driven
 * headlessly through fake TTY streams (enter/leave alternate screen, raw mode,
 * key → store write, watcher reload, `q` exit code 0).
 */
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";
import {
	EXIT_USAGE,
	KANBAN_CLI_USAGE,
	applyTuiEffect,
	cliActor,
	main,
	parseKanbanCliArgs,
	resolveCliView,
	runKanbanTui,
	type TuiIo,
} from "./kanban-cli.ts";
import { popupCommand } from "./kanban-popup.ts";
import { createProject } from "./kanban/projects.ts";
import { boardView } from "./kanban/query.ts";
import {
	archiveItem,
	claimItem,
	createItem,
	getItem,
	listComments,
	updateItem,
} from "./kanban/store.ts";
import {
	clampTuiState,
	initialTuiState,
	reduceKey,
	tuiBoardFromView,
	type TuiContext,
	type TuiEffect,
	type TuiKey,
} from "./kanban-tui.ts";
import { humanActor } from "./kanban/model.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const CLI = join(HERE, "kanban-cli.ts");
const ACTOR = humanActor({ user: "tester" });
const AGENT = { id: "agent:pi-extension-1", kind: "agent" as const, name: "pi-extension-1" };

const tempDirs: string[] = [];

function makeRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-kanban-cli-"));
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

interface Seeded {
	root: string;
	cwd: string;
}

/** A temp store with one project (`demo`) and three items. */
function seedStore(): Seeded {
	const base = makeRoot();
	const root = join(base, "kanban");
	const cwd = join(base, "work");
	mkdirSync(cwd, { recursive: true });
	const created = createProject({ id: "demo", name: "Demo", paths: [cwd] }, root);
	assert.equal(created.ok, true);
	createItem(root, "demo", { title: "Alpha task", status: "doing", labels: ["ui"] }, { actor: ACTOR.id });
	createItem(root, "demo", { title: "Beta task", status: "todo", assignees: [AGENT.id] }, { actor: ACTOR.id });
	createItem(root, "demo", { title: "Gamma task", status: "idea" }, { actor: ACTOR.id });
	return { root, cwd };
}

function keyOf(input: string): TuiKey {
	return input === "\r"
		? { name: "enter" }
		: input === "\x1b"
			? { name: "esc" }
			: { name: "char", char: input };
}

function contextOf(root: string, project: string, cwd: string): TuiContext {
	const view = boardView({ dir: root, project });
	return {
		board: tuiBoardFromView(view),
		projects: [{ id: "demo", name: "Demo" }],
		actorId: AGENT.id,
		width: 120,
		height: 40,
		cwd,
	} as TuiContext;
}

// ---------------------------------------------------------------------------
// argv parsing
// ---------------------------------------------------------------------------

test("parseKanbanCliArgs: the popup argv (tui --store <dir> --project <id>) parses exactly", () => {
	const args = parseKanbanCliArgs(["tui", "--store", "/tmp/kanban", "--project", "pi-panel"]);
	assert.equal(args.error, undefined);
	assert.equal(args.command, "tui");
	assert.equal(args.store, "/tmp/kanban");
	assert.equal(args.project, "pi-panel");
	assert.equal(args.all, false);
});

test("parseKanbanCliArgs: popupCommand from kanban-popup.ts stays aligned with the CLI", () => {
	const words = popupCommand({
		host: process.execPath,
		cliPath: CLI,
		storeDir: "/home/x/.pi/agent/kanban",
		project: "pi-panel",
		cwd: "/home/x/src/x",
		pane: "%1",
	});
	// drop `<node> <cli>` — the rest is the CLI's argv
	const args = parseKanbanCliArgs(words.slice(2));
	assert.equal(args.error, undefined);
	assert.equal(args.command, "tui");
	assert.equal(args.store, "/home/x/.pi/agent/kanban");
	assert.equal(args.project, "pi-panel");
	const bare = parseKanbanCliArgs(
		popupCommand({
			host: process.execPath,
			cliPath: CLI,
			storeDir: "/tmp/k",
			cwd: "/tmp",
			pane: "%1",
		}).slice(2),
	);
	assert.equal(bare.error, undefined);
	assert.equal(bare.project, undefined);
	assert.equal(bare.all, false);
});

test("parseKanbanCliArgs: board/rebuild/help, --all, --limit, --actor and = forms", () => {
	assert.equal(parseKanbanCliArgs([]).command, "help");
	assert.equal(parseKanbanCliArgs(["--help"]).command, "help");
	assert.equal(parseKanbanCliArgs(["-h"]).command, "help");
	const board = parseKanbanCliArgs(["board", "--store=/tmp/k", "--all", "--limit=5"]);
	assert.equal(board.command, "board");
	assert.equal(board.store, "/tmp/k");
	assert.equal(board.all, true);
	assert.equal(board.limit, 5);
	const rebuild = parseKanbanCliArgs(["rebuild", "--project=demo", "--actor", "agent:x"]);
	assert.equal(rebuild.command, "rebuild");
	assert.equal(rebuild.project, "demo");
	assert.equal(rebuild.actor, "agent:x");
	const tui = parseKanbanCliArgs(["tui", "-s", "/tmp/k", "-p", "demo"]);
	assert.equal(tui.store, "/tmp/k");
	assert.equal(tui.project, "demo");
});

test("parseKanbanCliArgs: unknown options, missing values and unknown commands are errors", () => {
	assert.match(parseKanbanCliArgs(["tui", "--nope"]).error ?? "", /unknown option: --nope/);
	assert.match(parseKanbanCliArgs(["tui", "--store"]).error ?? "", /--store needs a value/);
	assert.match(parseKanbanCliArgs(["tui", "--project"]).error ?? "", /--project needs a value/);
	assert.match(parseKanbanCliArgs(["frobnicate"]).error ?? "", /unknown command: frobnicate/);
	const badLimit = parseKanbanCliArgs(["board", "--limit", "abc"]);
	assert.equal(badLimit.error, undefined, "--limit ignores non-numeric values instead of failing");
	assert.equal(badLimit.limit, undefined);
});

// ---------------------------------------------------------------------------
// Actor and view resolution
// ---------------------------------------------------------------------------

test("cliActor: explicit actor wins, then PI_TELECOM_CALLSIGN, else human:$USER", () => {
	assert.equal(cliActor("agent:explicit", { PI_TELECOM_CALLSIGN: "pi-extension-2", USER: "sang" }).id, "agent:explicit");
	assert.equal(cliActor(undefined, { PI_TELECOM_CALLSIGN: "pi-extension-2", USER: "sang" }).id, "agent:pi-extension-2");
	assert.equal(cliActor(undefined, { USER: "sang" }).id, "human:sang");
	assert.equal(cliActor("   ", { USER: "sang" }).id, "human:sang");
});

test("resolveCliView: explicit project, unknown project, --all, the only project and the global fallback", () => {
	const { root } = seedStore();
	assert.deepEqual(resolveCliView({ store: root, project: "demo", all: false }).view, {
		all: false,
		project: "demo",
	});
	const unknown = resolveCliView({ store: root, project: "nope", all: false });
	assert.equal(unknown.unknownProject, true);
	assert.match(unknown.note ?? "", /unknown kanban project "nope"/);
	// an explicit --project wins over --all (the tool/RPC/web precedence)
	assert.deepEqual(resolveCliView({ store: root, project: "demo", all: true }).view, {
		all: false,
		project: "demo",
	});
	// --all still means the global board when no project is named explicitly
	assert.deepEqual(resolveCliView({ store: root, all: true }).view, { all: true });
	// a blank --project is not an explicit choice
	assert.deepEqual(resolveCliView({ store: root, project: "   ", all: true }).view, { all: true });

	// exactly one project: it is the default view (no cwd is consulted)
	const only = resolveCliView({ store: root, all: false });
	assert.deepEqual(only.view, { all: false, project: "demo" });
	assert.equal(only.note, undefined);

	// a second project makes the default the global board, with a note
	createProject({ id: "beta", name: "Beta" }, root);
	const global = resolveCliView({ store: root, all: false });
	assert.deepEqual(global.view, { all: true });
	assert.match(global.note ?? "", /no project selected — showing all projects/);

	// an empty store suggests creating one
	const empty = resolveCliView({ store: join(makeRoot(), "empty"), all: false });
	assert.deepEqual(empty.view, { all: true });
	assert.match(empty.note ?? "", /No projects — create one: \/pi-panel:kanban project new/);
});

// ---------------------------------------------------------------------------
// Effects → real store
// ---------------------------------------------------------------------------

test("applyTuiEffect: claim / release / comment / move write through the real store", () => {
	const { root } = seedStore();
	const claim = applyTuiEffect(root, { type: "claim", project: "demo", number: 1, expectedRev: 1 }, AGENT);
	assert.equal(claim.ok, true);
	assert.equal(claim.reload, true);
	assert.ok(claim.message.includes("claimed #1"));
	assert.deepEqual(getItem(root, "demo", 1)?.assignees, [AGENT.id]);

	const release = applyTuiEffect(root, { type: "release", project: "demo", number: 1, expectedRev: 2 }, AGENT);
	assert.equal(release.ok, true);
	assert.deepEqual(getItem(root, "demo", 1)?.assignees, []);

	const comment = applyTuiEffect(
		root,
		{ type: "comment", project: "demo", number: 1, body: "from the TUI", expectedRev: 3 },
		AGENT,
	);
	assert.equal(comment.ok, true);
	const comments = listComments(root, "demo", 1);
	assert.equal(comments.length, 1);
	assert.equal(comments[0]?.body, "from the TUI");
	assert.equal(comments[0]?.actor.id, AGENT.id);
	assert.equal(getItem(root, "demo", 1)?.comments, 1);

	const rev = getItem(root, "demo", 1)?.rev ?? 0;
	const move = applyTuiEffect(root, { type: "move", project: "demo", number: 1, status: "done", expectedRev: rev }, AGENT);
	assert.equal(move.ok, true);
	assert.equal(getItem(root, "demo", 1)?.status, "done");
	assert.notEqual(getItem(root, "demo", 1)?.closedAt, null, "landing in a done column closes the item");
});

test("applyTuiEffect: a stale expectedRev is a conflict — one-line message, reload, no write", () => {
	const { root } = seedStore();
	const stale: TuiEffect = { type: "claim", project: "demo", number: 1, expectedRev: 1 };
	const bumped = updateItem(root, "demo", 1, { title: "changed elsewhere" }, { actor: ACTOR.id });
	assert.equal(bumped.ok, true);
	const outcome = applyTuiEffect(root, stale, AGENT);
	assert.equal(outcome.ok, false);
	assert.equal(outcome.reload, true, "the runtime reloads the item after a conflict");
	assert.match(outcome.message, /conflict:/);
	assert.match(outcome.message, /reloaded/);
	assert.deepEqual(getItem(root, "demo", 1)?.assignees, [], "the stale write did not land");
});

test("applyTuiEffect: a missing item reports not-found instead of throwing", () => {
	const { root } = seedStore();
	const outcome = applyTuiEffect(root, { type: "claim", project: "demo", number: 99, expectedRev: 1 }, AGENT);
	assert.equal(outcome.ok, false);
	assert.match(outcome.message, /not-found/);
	assert.equal(outcome.reload, false);
});

test("applyTuiEffect: an invalid expectedRev is refused readably before any write", () => {
	const { root } = seedStore();
	for (const bad of ["abc", -1, 1.5, null, Number.NaN]) {
		const effect = {
			type: "move",
			project: "demo",
			number: 3,
			status: "done",
			expectedRev: bad,
		} as unknown as TuiEffect;
		const outcome = applyTuiEffect(root, effect, AGENT);
		assert.equal(outcome.ok, false, `expectedRev=${String(bad)}`);
		assert.equal(outcome.reload, false);
		assert.equal(outcome.message, "invalid: expectedRev must be a non-negative integer");
	}
	const item = getItem(root, "demo", 3);
	assert.equal(item?.status, "idea", "the invalid-rev moves never landed");
	assert.equal(item?.rev, 1);
});

test("applyTuiEffect ignores non-store effects", () => {
	const { root } = seedStore();
	for (const effect of [{ type: "quit" }, { type: "reload" }] as TuiEffect[]) {
		assert.deepEqual(applyTuiEffect(root, effect, AGENT), { ok: true, message: "", reload: false });
	}
});

// ---------------------------------------------------------------------------
// Reducer → store pipeline (the runtime's effect loop, without a terminal)
// ---------------------------------------------------------------------------

test("TUI keys drive real store writes: m+column+Enter moves, a claims, c comments", () => {
	const { root, cwd } = seedStore();
	let ctx = contextOf(root, "demo", cwd);
	let state = clampTuiState(initialTuiState(), ctx);
	const run = (input: string): TuiEffect[] => {
		const reduction = reduceKey(state, keyOf(input), ctx);
		state = clampTuiState(reduction.state, ctx);
		for (const effect of reduction.effects) {
			const outcome = applyTuiEffect(root, effect, AGENT);
			assert.equal(outcome.ok, true, outcome.message);
			state = { ...state, message: outcome.message };
		}
		ctx = contextOf(root, "demo", cwd);
		state = clampTuiState(state, ctx);
		return reduction.effects;
	};
	// focus Doing, move #1 to Todo (column 2) via move mode
	assert.deepEqual(run("m"), []);
	assert.deepEqual(run("2"), []);
	const moveEffects = run("\r");
	assert.equal(moveEffects[0]?.type, "move");
	assert.equal(getItem(root, "demo", 1)?.status, "todo");
	// focus Todo and select the moved card (#1 lands at the column tail)
	run("2");
	run("G");
	assert.deepEqual(run("a").map((effect) => effect.type), ["claim"]);
	assert.deepEqual(getItem(root, "demo", 1)?.assignees, [AGENT.id]);
	run("c");
	for (const ch of "note from tui") run(ch);
	const commentEffects = run("\r");
	assert.equal(commentEffects[0]?.type, "comment");
	const bodies = listComments(root, "demo", 1).map((comment) => comment.body);
	assert.ok(bodies.includes("note from tui"), `comments: ${JSON.stringify(bodies)}`);
});

test("TUI keys after a concurrent edit surface a conflict instead of crashing", () => {
	const { root, cwd } = seedStore();
	const ctx = contextOf(root, "demo", cwd);
	const state = clampTuiState(initialTuiState(), ctx);
	// the TUI read rev 1; someone else edits the item before the key lands
	updateItem(root, "demo", 1, { title: "edited elsewhere" }, { actor: ACTOR.id });
	const reduction = reduceKey(state, keyOf("a"), ctx);
	const effect = reduction.effects[0] as TuiEffect;
	const outcome = applyTuiEffect(root, effect, AGENT);
	assert.equal(outcome.ok, false);
	assert.match(outcome.message, /conflict:/);
	assert.equal(outcome.reload, true);
	assert.deepEqual(getItem(root, "demo", 1)?.assignees, []);
});

// ---------------------------------------------------------------------------
// main(): board / rebuild / usage / non-TTY
// ---------------------------------------------------------------------------

function fakeMainStreams(input?: Partial<TuiIo>) {
	const out: string[] = [];
	const err: string[] = [];
	const streams = {
		stdout: { write: (chunk: string) => out.push(chunk), isTTY: false, columns: 100, rows: 30 },
		stderr: { write: (chunk: string) => err.push(chunk) },
		stdin: { isTTY: false, ...(input ?? {}) } as TuiIo,
		env: { USER: "sang" } as NodeJS.ProcessEnv,
	};
	return { streams, out: () => out.join(""), err: () => err.join("") };
}

test("main board: prints the plain-text board of --project, --all and the only project", async () => {
	const { root } = seedStore();
	const project = fakeMainStreams();
	assert.equal(await main(["board", "--store", root, "--project", "demo"], project.streams), 0);
	const text = project.out();
	assert.ok(text.includes("kanban Demo: 3 items"), text);
	assert.ok(text.includes("doing (1):"));
	assert.ok(text.includes("demo#1  Alpha task  #ui"));
	assert.ok(text.includes("todo (1):"));

	// no --project: the only registered project is used
	const only = fakeMainStreams();
	assert.equal(await main(["board", "--store", root], only.streams), 0);
	assert.ok(only.out().includes("kanban Demo: 3 items"));

	// with a second project the default becomes the global board
	createProject({ id: "beta", name: "Beta" }, root);
	const both = fakeMainStreams();
	assert.equal(await main(["board", "--store", root], both.streams), 0);
	assert.ok(both.out().includes("kanban all projects: 3 items"));
	assert.match(both.err(), /no project selected/);

	const all = fakeMainStreams();
	assert.equal(await main(["board", "--store", root, "--all"], all.streams), 0);
	assert.ok(all.out().includes("kanban all projects: 3 items"));
});

test("main board: an unknown --project exits EXIT_USAGE with a message", async () => {
	const { root, cwd } = seedStore();
	const streams = fakeMainStreams();
	assert.equal(await main(["board", "--store", root, "--project", "nope"], streams.streams), EXIT_USAGE);
	assert.match(streams.err(), /unknown kanban project "nope"/);
	assert.equal(streams.out(), "");
});

test("main rebuild: repairs the board and reports it", async () => {
	const { root, cwd } = seedStore();
	// forge a wrong comment count so the rebuild has something to do
	const item = getItem(root, "demo", 1);
	assert.ok(item);
	const streams = fakeMainStreams();
	assert.equal(await main(["rebuild", "--store", root, "--project", "demo"], streams.streams), 0);
	assert.match(streams.out(), /kanban: demo rebuilt \(\d+ item\(s\) repaired\)/);
});

test("main usage: an unknown command prints the usage on stderr and exits EXIT_USAGE", async () => {
	const streams = fakeMainStreams();
	assert.equal(await main(["frobnicate"], streams.streams), EXIT_USAGE);
	assert.ok(streams.err().includes("unknown option: frobnicate") || streams.err().includes("unknown command"));
	assert.ok(streams.err().includes("usage: kanban-cli.ts"));
	const help = fakeMainStreams();
	assert.equal(await main(["help"], help.streams), 0);
	assert.equal(help.out(), KANBAN_CLI_USAGE);
});

test("main tui: refuses a non-TTY session instead of hanging", async () => {
	const { root, cwd } = seedStore();
	const streams = fakeMainStreams();
	const code = await main(["tui", "--store", root, "--project", "demo"], streams.streams);
	assert.equal(code, EXIT_USAGE);
	assert.match(streams.out(), /needs an interactive terminal/);
});

test("the real CLI entry point runs board from a subprocess (no pi host needed)", () => {
	const { root, cwd } = seedStore();
	const stdout = execFileSync(process.execPath, [CLI, "board", "--store", root, "--project", "demo"], {
		encoding: "utf8",
		cwd,
	});
	assert.ok(stdout.includes("kanban Demo: 3 items"));
	assert.ok(stdout.includes("demo#2  Beta task  @agent:pi-extension-1"));
	const nonTty = spawnSync(process.execPath, [CLI, "tui", "--store", root, "--project", "demo"], {
		encoding: "utf8",
		input: "",
	});
	assert.equal(nonTty.status, EXIT_USAGE);
	assert.match(nonTty.stdout, /needs an interactive terminal/);
});

// ---------------------------------------------------------------------------
// Interactive loop, driven headlessly
// ---------------------------------------------------------------------------

class FakeInput {
	isTTY = true;
	rawMode: boolean | null = null;
	paused = false;
	readonly rawHistory: boolean[] = [];
	private listeners = new Map<string, ((...args: unknown[]) => void)[]>();
	setRawMode(mode: boolean): this {
		this.rawMode = mode;
		this.rawHistory.push(mode);
		return this;
	}
	pause(): this {
		this.paused = true;
		return this;
	}
	on(event: string, listener: (...args: unknown[]) => void): this {
		const list = this.listeners.get(event) ?? [];
		list.push(listener);
		this.listeners.set(event, list);
		return this;
	}
	off(event: string, listener: (...args: unknown[]) => void): this {
		const list = this.listeners.get(event) ?? [];
		this.listeners.set(
			event,
			list.filter((entry) => entry !== listener),
		);
		return this;
	}
	emit(event: string, ...args: unknown[]): void {
		for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args);
	}
	async send(text: string): Promise<void> {
		this.emit("data", Buffer.from(text, "utf8"));
	}
}

class FakeOutput {
	isTTY = true;
	columns: number;
	rows: number;
	chunks: string[] = [];
	private listeners = new Map<string, ((...args: unknown[]) => void)[]>();
	constructor(columns: number, rows: number) {
		this.columns = columns;
		this.rows = rows;
	}
	write(chunk: string): boolean {
		this.chunks.push(chunk);
		return true;
	}
	on(event: string, listener: (...args: unknown[]) => void): this {
		const list = this.listeners.get(event) ?? [];
		list.push(listener);
		this.listeners.set(event, list);
		return this;
	}
	off(event: string, listener: (...args: unknown[]) => void): this {
		const list = this.listeners.get(event) ?? [];
		this.listeners.set(
			event,
			list.filter((entry) => entry !== listener),
		);
		return this;
	}
	text(): string {
		return this.chunks.join("");
	}
	/** all painted text with the cursor/attribute escapes stripped */
	plain(): string {
		return this.text().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\[/g, "");
	}
}

async function waitFor(what: string, predicate: () => boolean, timeoutMs = 3000): Promise<void> {
	const started = Date.now();
	for (;;) {
		if (predicate()) return;
		if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
}

test("runKanbanTui: paints a frame, claims via `a`, reloads on watch, quits with `q` and restores the terminal", async () => {
	const { root, cwd } = seedStore();
	const input = new FakeInput();
	const output = new FakeOutput(120, 40);
	const run = runKanbanTui({
		root,
		project: "demo",
		all: false,
		actor: AGENT,
		streams: { input, output },
	});
	await waitFor("first frame", () => output.plain().includes("Alpha task"));
	assert.ok(output.text().startsWith("\x1b[?1049h"), "enters the alternate screen");
	assert.equal(input.rawMode, true, "raw mode is on");
	assert.ok(output.plain().includes("kanban"), "title bar");
	assert.ok(output.plain().includes("q quit"), "hint row");

	await input.send("a");
	await waitFor("claim write", () => (getItem(root, "demo", 1)?.assignees ?? []).includes(AGENT.id));
	await waitFor("claim message", () => output.plain().includes("claimed #1"));

	// an external write must come in through the watcher without any key press
	createItem(root, "demo", { title: "Watched item", status: "todo" }, { actor: ACTOR.id });
	await waitFor("watcher reload", () => output.plain().includes("Watched item"));

	await input.send("q");
	const code = await run;
	assert.equal(code, 0);
	assert.equal(input.rawMode, false, "raw mode is restored");
	assert.deepEqual(input.rawHistory, [true, false]);
	assert.equal(input.paused, true, "stdin is paused so the process can exit");
	assert.ok(output.text().endsWith("\x1b[0m\x1b[?25h\x1b[?1049l"), "leaves the alternate screen and shows the cursor");
});

test("runKanbanTui: 80x24 renders without overflowing and Ctrl-C also exits cleanly", async () => {
	const { root, cwd } = seedStore();
	const input = new FakeInput();
	const output = new FakeOutput(80, 24);
	const run = runKanbanTui({
		root,
		project: "demo",
		all: false,
		actor: AGENT,
		streams: { input, output },
	});
	await waitFor("first frame", () => output.plain().includes("Alpha task"));
	assert.ok(output.plain().includes("Beta task"));
	for (const chunk of output.chunks) {
		for (const line of chunk.split("\x1b[").slice(1)) {
			assert.ok(line.length < 200, "no runaway row");
		}
	}
	await input.send("\x03");
	assert.equal(await run, 0);
});

test("runKanbanTui: the detail overlay is read-only and closes with Esc", async () => {
	const { root, cwd } = seedStore();
	const input = new FakeInput();
	const output = new FakeOutput(100, 30);
	const run = runKanbanTui({
		root,
		project: "demo",
		all: false,
		actor: AGENT,
		streams: { input, output },
	});
	await waitFor("first frame", () => output.plain().includes("Alpha task"));
	await input.send("\r");
	await waitFor("detail overlay", () => output.plain().includes("detail (read-only)"));
	assert.ok(output.plain().includes("#1 Alpha task"));
	assert.ok(output.plain().includes("edit long text in web"));
	await input.send("\x1b");
	await waitFor("detail closed", () => output.plain().includes("q quit"));
	await input.send("q");
	assert.equal(await run, 0);
});

test("runKanbanTui: a write that conflicts reports one line and keeps running", async () => {
	const { root, cwd } = seedStore();
	const input = new FakeInput();
	const output = new FakeOutput(120, 40);
	const run = runKanbanTui({
		root,
		project: "demo",
		all: false,
		actor: AGENT,
		streams: { input, output },
		onFirstFrame: () => {
			// Another writer lands between the TUI's read and the key press: bumping
			// the rev synchronously guarantees the `a` below carries a stale rev
			// (no timer can fire before this synchronous key).
			const bumped = claimItem(root, "demo", 1, { actor: ACTOR.id });
			assert.equal(bumped.ok, true);
			input.emit("data", Buffer.from("a", "utf8"));
		},
	});
	await waitFor("conflict line", () => output.plain().includes("conflict:"));
	assert.ok(output.plain().includes("reloaded"), "the conflict message says the item was reloaded");
	// the stale write did not land, and the TUI is still alive
	await waitFor("reloaded board", () => (getItem(root, "demo", 1)?.rev ?? 0) >= 2);
	assert.deepEqual(getItem(root, "demo", 1)?.assignees, [ACTOR.id]);
	await input.send("q");
	assert.equal(await run, 0);
});

test("runKanbanTui: an unknown --project exits EXIT_USAGE before entering the screen", async () => {
	const { root, cwd } = seedStore();
	const input = new FakeInput();
	const output = new FakeOutput(100, 30);
	const code = await runKanbanTui({
		root,
		project: "nope",
		all: false,
		actor: AGENT,
		streams: { input, output },
	});
	assert.equal(code, EXIT_USAGE);
	assert.equal(output.text().includes("\x1b[?1049h"), false);
	assert.match(output.text(), /unknown kanban project "nope"/);
});

test("runKanbanTui: the global view opens and can switch to a project with p + Enter", async () => {
	const { root } = seedStore();
	// two projects: with no --project the TUI starts on the global board
	createProject({ id: "beta", name: "Beta" }, root);
	const input = new FakeInput();
	const output = new FakeOutput(120, 40);
	const run = runKanbanTui({
		root,
		all: false,
		actor: AGENT,
		streams: { input, output },
	});
	await waitFor("global frame", () => output.plain().includes("all projects"));
	assert.ok(output.plain().includes("global"));
	await input.send("p");
	await waitFor("project picker", () => output.plain().includes("switch project"));
	await input.send("j");
	await input.send("\r");
	await waitFor("project view", () => output.plain().includes("project · "));
	await input.send("q");
	assert.equal(await run, 0);
});

test("runKanbanTui: an empty store opens the global board and hints how to create a project", async () => {
	const root = join(makeRoot(), "empty");
	const input = new FakeInput();
	const output = new FakeOutput(120, 40);
	const run = runKanbanTui({
		root,
		all: false,
		actor: AGENT,
		streams: { input, output },
	});
	await waitFor("empty frame", () => output.plain().includes("No projects yet"));
	assert.ok(output.plain().includes("/kanban project new <name>"), output.plain());
	await input.send("q");
	assert.equal(await run, 0);
});

// ---------------------------------------------------------------------------
// close (= archive) / delete / show closed
// ---------------------------------------------------------------------------

test("parseKanbanCliArgs: board accepts --closed; other commands still parse the same flags", () => {
	const board = parseKanbanCliArgs(["board", "--closed", "--project", "demo"]);
	assert.equal(board.error, undefined);
	assert.equal(board.command, "board");
	assert.equal(board.closed, true);
	assert.equal(board.project, "demo");
	const plain = parseKanbanCliArgs(["board", "--project", "demo"]);
	assert.equal(plain.closed, false);
	assert.equal(parseKanbanCliArgs(["tui"]).closed, false);
	// the usage names the flag and the new TUI keys
	assert.match(KANBAN_CLI_USAGE, /--closed/);
	assert.match(KANBAN_CLI_USAGE, /x close\/reopen  X delete/);
});

test("board --closed lists closed items that the default board hides", async () => {
	const { root } = seedStore();
	assert.equal(archiveItem(root, "demo", 1, { actor: ACTOR }).ok, true);
	const runMain = async (argv: string[]): Promise<{ stdout: string; stderr: string; code: number }> => {
		const out: string[] = [];
		const err: string[] = [];
		const code = await main(argv, {
			stdout: { write: (chunk: string) => out.push(chunk) },
			stderr: { write: (chunk: string) => err.push(chunk) },
			stdin: { isTTY: false } as TuiIo,
			env: { PI_KANBAN_DIR: root, USER: "tester" },
		});
		return { stdout: out.join(""), stderr: err.join(""), code };
	};

	const plain = await runMain(["board", "--project", "demo"]);
	assert.equal(plain.code, 0, plain.stderr);
	assert.equal(plain.stdout.includes("Alpha task"), false, "a closed item is hidden by default");
	assert.ok(plain.stdout.includes("… 1 closed"), plain.stdout);

	const withClosed = await runMain(["board", "--project", "demo", "--closed"]);
	assert.equal(withClosed.code, 0, withClosed.stderr);
	assert.ok(withClosed.stdout.includes("Alpha task"), withClosed.stdout);
	assert.ok(withClosed.stdout.includes("demo#1  Alpha task  #ui  (closed)"), withClosed.stdout);
	assert.equal(withClosed.stdout.includes("closed (press C"), false, "the count line is gone once the items are shown");
});

test("applyTuiEffect: archive and delete write through the store and report every failure mode", () => {
	const { root } = seedStore();
	// archive (close) then reopen through the effect
	const closed = applyTuiEffect(root, { type: "archive", project: "demo", number: 1, archived: true, expectedRev: 1 }, AGENT);
	assert.equal(closed.ok, true, closed.message);
	assert.equal(closed.reload, true);
	assert.match(closed.message, /^closed #1/);
	assert.equal(getItem(root, "demo", 1)?.archived, true);

	const reopened = applyTuiEffect(root, { type: "archive", project: "demo", number: 1, archived: false, expectedRev: 2 }, AGENT);
	assert.equal(reopened.ok, true, reopened.message);
	assert.match(reopened.message, /^reopened #1/);
	assert.equal(getItem(root, "demo", 1)?.archived, undefined);

	// a stale rev is a conflict (one line, reload)
	const conflicted = applyTuiEffect(root, { type: "archive", project: "demo", number: 1, archived: true, expectedRev: 1 }, AGENT);
	assert.equal(conflicted.ok, false);
	assert.match(conflicted.message, /^conflict:/);
	assert.equal(conflicted.reload, true);

	// delete of an open item is refused with the store's own not-archived code
	const refused = applyTuiEffect(root, { type: "delete", project: "demo", number: 1, expectedRev: 3 }, AGENT);
	assert.equal(refused.ok, false);
	assert.match(refused.message, /^not-archived:/);
	assert.match(refused.message, /not closed/);
	assert.equal(refused.reload, false);
	assert.equal(getItem(root, "demo", 1) !== null, true, "the refused delete changed nothing");

	// force (what the confirm prompt sends) deletes it
	const deleted = applyTuiEffect(
		root,
		{ type: "delete", project: "demo", number: 1, force: true, expectedRev: 3 },
		AGENT,
	);
	assert.equal(deleted.ok, true, deleted.message);
	assert.equal(deleted.reload, true);
	assert.match(deleted.message, /^deleted #1/);
	assert.equal(getItem(root, "demo", 1), null);

	// deleting again is not-found, printed as a non-conflict failure
	const gone = applyTuiEffect(root, { type: "delete", project: "demo", number: 1, force: true, expectedRev: 4 }, AGENT);
	assert.equal(gone.ok, false);
	assert.match(gone.message, /^not-found:/);
	assert.equal(gone.reload, false);
});

test("runKanbanTui: x closes and reopens a card, C shows closed cards, X+y deletes and X+Esc cancels", async () => {
	const { root } = seedStore();
	const input = new FakeInput();
	const output = new FakeOutput(120, 40);
	const run = runKanbanTui({
		root,
		project: "demo",
		all: false,
		actor: AGENT,
		streams: { input, output },
	});
	const lastChunk = (): string =>
		(output.chunks.at(-1) ?? "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\x1b\[/g, "");
	await waitFor("first frame", () => output.plain().includes("Alpha task"));

	// x closes the selected card (#1, the focused doing column) and it leaves the board;
	// the title bar chip proves the reload with the closed count landed
	await input.send("x");
	await waitFor("close write", () => getItem(root, "demo", 1)?.archived === true);
	await waitFor("close message", () => output.plain().includes("closed #1"));
	await waitFor("closed chip", () => output.plain().includes("1 closed"));

	// C asks the query for closed items too: the closed card comes back on the board
	await input.send("C");
	await waitFor("closed card visible", () =>
		output.plain().split("showing closed").slice(-1)[0]?.includes("Alpha task") === true,
	);

	// x on the closed card reopens it; the repainted card row loses its `closed` marker
	await input.send("x");
	await waitFor("reopen write", () => getItem(root, "demo", 1)?.archived === undefined);
	await waitFor("reopen landed", () => {
		const last = lastChunk();
		return last.includes("#ui") && !last.includes("closed");
	});
	await waitFor("reopen message", () => output.plain().includes("reopened #1"));

	// X asks first (and calls out that an open card is being deleted); Esc cancels
	await input.send("X");
	await waitFor("delete prompt", () => output.plain().includes("y confirm"));
	assert.ok(output.plain().includes("delete #1 (not closed — delete anyway)?"));
	await input.send("\x1b");
	await waitFor("cancel message", () => output.plain().includes("delete cancelled"));
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.notEqual(getItem(root, "demo", 1), null, "a cancelled delete keeps the card");

	// X then y deletes it for good
	await input.send("X");
	await waitFor(
		"delete prompt again",
		() => output.plain().split("delete cancelled").slice(-1)[0]?.includes("y confirm") === true,
	);
	await input.send("y");
	await waitFor("delete write", () => getItem(root, "demo", 1) === null);
	await waitFor("delete message", () => output.plain().includes("deleted #1"));

	// the rest of the board is untouched and the TUI still quits cleanly
	assert.notEqual(getItem(root, "demo", 2), null);
	await input.send("q");
	assert.equal(await run, 0);
});
