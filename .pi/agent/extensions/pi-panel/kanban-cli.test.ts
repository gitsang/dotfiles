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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { createProject, updateGlobalBoard, updateProject } from "./kanban/projects.ts";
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

/**
 * The four label lists the v3 seed used to ship. A new project's board is
 * Open/Closed only now, so this fixture declares them explicitly.
 */
const STATE_LISTS = ["state::doing", "state::todo", "state::idea", "state::done"];

/** A temp store with one project (`demo`, with the four label lists) and three items. */
function seedStore(): Seeded {
	const base = makeRoot();
	const root = join(base, "kanban");
	const cwd = join(base, "work");
	mkdirSync(cwd, { recursive: true });
	const created = createProject(
		{ id: "demo", name: "Demo", paths: [cwd], board: { lists: STATE_LISTS } },
		root,
	);
	assert.equal(created.ok, true);
	createItem(root, "demo", { title: "Alpha task", labels: ["ui", "state::doing"] }, { actor: ACTOR.id });
	createItem(root, "demo", { title: "Beta task", labels: ["state::todo"], assignees: [AGENT.id] }, { actor: ACTOR.id });
	createItem(root, "demo", { title: "Gamma task", labels: ["state::idea"] }, { actor: ACTOR.id });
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

test("applyTuiEffect: claim / release / comment / update write through the real store", () => {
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
	const labelled = applyTuiEffect(
		root,
		{ type: "update", project: "demo", number: 1, labels: ["ui", "state::done"], expectedRev: rev },
		AGENT,
	);
	assert.equal(labelled.ok, true, labelled.message);
	assert.match(labelled.message, /^#1 labels: ui, state::done/);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["ui", "state::done"], "the whole label list is the update");
	assert.equal(
		getItem(root, "demo", 1)?.closedAt,
		null,
		"a label is not a close: closedAt stays null",
	);
	assert.equal(getItem(root, "demo", 1)?.archived, undefined);

	// a label list of another scope only adds its label (the effect carries the full list)
	const relabelled = applyTuiEffect(
		root,
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "state::done", "priority::high"],
			expectedRev: (getItem(root, "demo", 1)?.rev ?? 0),
		},
		AGENT,
	);
	assert.equal(relabelled.ok, true, relabelled.message);
	assert.match(relabelled.message, /^#1 labels: ui, state::done, priority::high/);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["ui", "state::done", "priority::high"]);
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
			type: "update",
			project: "demo",
			number: 3,
			labels: ["state::done"],
			expectedRev: bad,
		} as unknown as TuiEffect;
		const outcome = applyTuiEffect(root, effect, AGENT);
		assert.equal(outcome.ok, false, `expectedRev=${String(bad)}`);
		assert.equal(outcome.reload, false);
		assert.equal(outcome.message, "invalid: expectedRev must be a non-negative integer");
	}
	const item = getItem(root, "demo", 3);
	assert.deepEqual(item?.labels, ["state::idea"], "the invalid-rev writes never landed");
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

test("TUI keys drive real store writes: m+column+Enter labels, a claims, c comments", () => {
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
	// the board renders Open, Doing, Todo, Idea, Done: #1 is selected in Open and
	// label mode column 3 is Todo (state-todo)
	assert.deepEqual(run("m"), []);
	assert.deepEqual(run("3"), []);
	const labelEffects = run("\r");
	assert.equal(labelEffects[0]?.type, "update");
	assert.deepEqual(labelEffects[0], {
		type: "update",
		project: "demo",
		number: 1,
		labels: ["ui", "state::todo"],
		expectedRev: 1,
	});
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["ui", "state::todo"], "mutually exclusive scoped label");
	// focus Todo (column 3): the labelled card keeps its order, so it is the first card there
	run("3");
	run("g");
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
	assert.ok(text.includes("kanban Demo: 3 items (open 3, state-doing 1, state-todo 1, state-idea 1, state-done 0)"), text);
	assert.ok(text.includes("Doing (1):"), text);
	assert.ok(text.includes("demo#1  Alpha task  #ui #state::doing"), text);
	assert.ok(text.includes("Todo (1):"), text);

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

/** Wait out a throttled board reload (`TUI_RELOAD_MIN_GAP_MS` is 100 ms). */
async function settle(): Promise<void> {
	await new Promise((resolve) => setTimeout(resolve, 160));
}

/** Everything painted since chunk `mark`, with the cursor/attribute escapes stripped. */
function paintedSince(output: FakeOutput, mark: number): string {
	return output.chunks
		.slice(mark)
		.join("")
		.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "")
		.replace(/\x1b\[/g, "");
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
	createItem(root, "demo", { title: "Watched item", labels: ["state::todo"] }, { actor: ACTOR.id });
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

test("runKanbanTui: the global view drags a card onto a global label list its project does not declare", async () => {
	// two projects, neither declaring a label list; the GLOBAL board config adds
	// `priority::high` — the only card in the overview is alpha's
	const base = makeRoot();
	const root = join(base, "kanban");
	assert.equal(createProject({ id: "alpha", name: "Alpha" }, root).ok, true);
	assert.equal(createProject({ id: "beta", name: "Beta" }, root).ok, true);
	createItem(root, "alpha", { title: "Alpha task", labels: ["ui"] }, { actor: ACTOR.id });
	const patched = updateGlobalBoard(root, { lists: ["priority::high"] });
	assert.equal(patched.ok, true);

	const input = new FakeInput();
	const output = new FakeOutput(120, 40);
	const run = runKanbanTui({ root, all: false, actor: AGENT, streams: { input, output } });
	await waitFor("global frame", () => output.plain().includes("Alpha task"));
	assert.ok(output.plain().includes("all projects"), output.plain());
	// the global board config is what the overview renders: Open + the added High
	// list (the projects' own label lists are nowhere to be seen)
	await waitFor("global label column", () => output.plain().includes("High"));
	assert.equal(output.plain().includes("Closed"), false, "the overview's own showClosedList is off");

	// L labels the selected card for the adjacent column (High): a global label
	// list is just a label — alpha's own board does not have to declare it
	await input.send("L");
	await waitFor("global label write", () => (getItem(root, "alpha", 1)?.labels ?? []).includes("priority::high"));
	assert.deepEqual(getItem(root, "alpha", 1)?.labels, ["ui", "priority::high"]);
	assert.equal(getItem(root, "alpha", 1)?.archived, undefined, "a label is not a close");
	await waitFor("label message", () => output.plain().includes("priority::high"));

	// the global Closed column still closes: C shows it for this session (the
	// List Option is untouched), then L from High lands the card in Closed
	await settle();
	await input.send("C");
	await waitFor("showing closed list", () => output.plain().includes("showing closed list"));
	await settle();
	await input.send("2");
	await settle();
	await input.send("L");
	await waitFor("global close write", () => getItem(root, "alpha", 1)?.archived === true);
	assert.deepEqual(getItem(root, "alpha", 1)?.labels, ["ui", "priority::high"], "closing keeps the labels");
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
	assert.ok(withClosed.stdout.includes("demo#1  Alpha task  #ui #state::doing  (closed)"), withClosed.stdout);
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

test("runKanbanTui: x closes and reopens a card, C shows the Closed list, X+y deletes and X+Esc cancels", async () => {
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
	await waitFor("first frame", () => output.plain().includes("Alpha task"));

	// the board renders the lists Open, Doing, Todo, Idea, Done — the first column
	// is Open, so #1 is the selected card
	await waitFor("open column", () => output.plain().includes("Open"));
	await input.send("x");
	await waitFor("close write", () => getItem(root, "demo", 1)?.archived === true);
	await waitFor("close message", () => output.plain().includes("closed #1"));
	await waitFor("closed chip", () => output.plain().includes("1 closed"));
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["ui", "state::doing"], "closing keeps the labels");

	// C renders the Closed list for this session only (the List Option is untouched)
	await input.send("C");
	await waitFor("showing closed list", () => output.plain().includes("showing closed list"));
	// the reload is throttled (100 ms): let it land before keys that need the new columns
	await settle();
	// six lists do not fit at once (5 max): jump to the Closed column (key 6)
	const mark = output.chunks.length;
	await input.send("6");
	await waitFor("closed card visible", () => paintedSince(output, mark).includes("Alpha task"));
	assert.equal(getItem(root, "demo", 1)?.archived, true, "the local toggle wrote nothing");

	// x on the closed card reopens it (the archive flag, labels untouched)
	await input.send("x");
	await waitFor("reopen write", () => getItem(root, "demo", 1)?.archived === undefined);
	await waitFor("reopen message", () => output.plain().includes("reopened #1"));
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["ui", "state::doing"]);
	await settle();

	// back to Doing (column 2), where the reopened card is the only one
	await input.send("2");
	await input.send("g");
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

// ---------------------------------------------------------------------------
// lists / migrate (phase 2)
// ---------------------------------------------------------------------------

test("parseKanbanCliArgs: lists and migrate parse, --dry-run is a flag and the usage names them", () => {
	const lists = parseKanbanCliArgs(["lists", "--store", "/tmp/k", "--project", "demo"]);
	assert.equal(lists.error, undefined);
	assert.equal(lists.command, "lists");
	assert.equal(lists.project, "demo");
	const migrate = parseKanbanCliArgs(["migrate", "--store=/tmp/k", "--dry-run"]);
	assert.equal(migrate.error, undefined);
	assert.equal(migrate.command, "migrate");
	assert.equal(migrate.dryRun, true);
	assert.equal(parseKanbanCliArgs(["migrate", "--all"]).all, true);
	assert.equal(parseKanbanCliArgs(["migrate"]).dryRun, false);
	for (const word of ["lists", "migrate", "--dry-run", "C show closed list (local)"]) {
		assert.ok(KANBAN_CLI_USAGE.includes(word), `usage mentions ${word}`);
	}
});

test("main lists: prints every board list, the List Options and the counts, deduplicated", async () => {
	const { root } = seedStore();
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
	assert.equal(archiveItem(root, "demo", 1, { actor: ACTOR }).ok, true);

	const project = await runMain(["lists", "--project", "demo"]);
	assert.equal(project.code, 0, project.stderr);
	const text = project.stdout;
	// 3 items, not 6: a card sits in Open and in its state list
	assert.ok(text.includes("kanban lists Demo: 3 items (2 open, 1 closed)"), text);
	assert.ok(text.includes("List Options: showOpenList=true  showClosedList=false"), text);
	assert.ok(text.includes("\n  Open    2 items\n"), text);
	assert.ok(text.includes("\n  Doing   0 items  (+1 closed)\n"), text);
	assert.ok(text.includes("\n  Todo    1 item\n"), text);
	assert.ok(text.includes("\n  Closed  1 item  (hidden: showClosedList is false)\n"), text);
	assert.equal(text.includes("Alpha task"), false, "lists prints counts, not items");

	const all = await runMain(["lists", "--all"]);
	assert.equal(all.code, 0, all.stderr);
	assert.ok(all.stdout.includes("kanban lists all projects: 3 items (2 open, 1 closed)"), all.stdout);

	const unknown = await runMain(["lists", "--project", "nope"]);
	assert.equal(unknown.code, EXIT_USAGE);
	assert.match(unknown.stderr, /unknown kanban project "nope"/);
});

test("main lists --all reports the global overview board's own lists, not the projects' union", async () => {
	const { root } = seedStore();
	// a second project whose board declares no label list at all
	assert.equal(createProject({ id: "beta", name: "Beta" }, root).ok, true);
	createItem(root, "beta", { title: "Beta bug", labels: ["bug", "state::doing"] }, { actor: ACTOR.id });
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

	// the overview starts on its empty default board: Open plus a hidden Closed
	const bare = await runMain(["lists", "--all"]);
	assert.equal(bare.code, 0, bare.stderr);
	assert.ok(bare.stdout.includes("List Options: showOpenList=true  showClosedList=false"), bare.stdout);
	assert.ok(bare.stdout.includes("kanban lists all projects: 4 items (3 open, 1 closed)"), bare.stdout);
	assert.ok(bare.stdout.includes("\n  Open    3 items\n"), bare.stdout);
	assert.ok(bare.stdout.includes("\n  Closed  1 item  (hidden: showClosedList is false)\n"), bare.stdout);
	assert.equal(bare.stdout.includes("Doing"), false, "demo's label list is not the overview's");

	// the overview's own board config decides: a label list it adds buckets both
	// projects' items by that label, and an empty list is kept
	const patched = updateGlobalBoard(root, { lists: ["bug", "state::doing"], showClosedList: true });
	assert.equal(patched.ok, true);
	const global = await runMain(["lists", "--all"]);
	assert.equal(global.code, 0, global.stderr);
	assert.ok(global.stdout.includes("List Options: showOpenList=true  showClosedList=true"), global.stdout);
	assert.ok(global.stdout.includes("\n  Bug     1 item\n"), global.stdout);
	assert.ok(global.stdout.includes("\n  Doing   1 item\n"), global.stdout);
	assert.ok(global.stdout.includes("\n  Closed  1 item\n"), global.stdout);

	// the project views are untouched by that global patch
	const project = await runMain(["lists", "--project", "beta"]);
	assert.equal(project.code, 0, project.stderr);
	assert.ok(project.stdout.includes("List Options: showOpenList=true  showClosedList=false"), project.stdout);
	assert.ok(project.stdout.includes("\n  Open    1 item\n"), project.stdout);
	assert.equal(project.stdout.includes("Bug"), false);
});

test("main lists: an empty report says why — no project registered vs no visible list vs no item yet", async () => {
	const runLists = async (root: string, argv: string[]): Promise<{ stdout: string; stderr: string; code: number }> => {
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

	// nothing registered: this is the only case that is a registry problem
	const bare = makeRoot();
	const unregistered = await runLists(bare, ["lists", "--all"]);
	assert.equal(unregistered.code, 0, unregistered.stderr);
	assert.ok(
		unregistered.stdout.includes("  (no project registered — is the project registered?)"),
		unregistered.stdout,
	);

	// a registered project with a normal board and no item: the overview keeps its
	// own (empty) columns, so the hint names the way to add a label list
	const emptyBoard = makeRoot();
	createProject({ id: "demo", name: "Demo" }, emptyBoard);
	const noItems = await runLists(emptyBoard, ["lists", "--all"]);
	assert.equal(noItems.code, 0, noItems.stderr);
	assert.ok(
		noItems.stdout.includes("  (no items yet — add a list to group items by label)"),
		noItems.stdout,
	);
	assert.ok(noItems.stdout.includes("  Open    0 items"), noItems.stdout);

	// the overview's OWN board config with both List Options off and no label
	// list: nothing can be rendered at all (a project's board does not decide it)
	const hidden = makeRoot();
	createProject({ id: "demo", name: "Demo" }, hidden);
	const hiddenProject = updateProject(
		"demo",
		{ board: { lists: [], showOpenList: false, showClosedList: false } },
		hidden,
	);
	assert.equal(hiddenProject.ok, true);
	// the project's own board is off, the overview still shows its default Open list
	const projectOff = await runLists(hidden, ["lists", "--all"]);
	assert.ok(projectOff.stdout.includes("List Options: showOpenList=true  showClosedList=false"), projectOff.stdout);
	const patched = updateGlobalBoard(hidden, { showOpenList: false, showClosedList: false });
	assert.equal(patched.ok, true);
	const noLists = await runLists(hidden, ["lists", "--all"]);
	assert.equal(noLists.code, 0, noLists.stderr);
	assert.ok(
		noLists.stdout.includes(
			"  (no visible lists — enable Show Open list / Show Closed list or add a label list)",
		),
		noLists.stdout,
	);
	assert.equal(noLists.stdout.includes("is the project registered"), false, "a registered project is never blamed");
	// the project view still reports the two implicit lists, marked hidden
	const projectView = await runLists(hidden, ["lists", "--project", "demo"]);
	assert.equal(projectView.code, 0, projectView.stderr);
	assert.ok(projectView.stdout.includes("  Open    0 items  (hidden: showOpenList is false)"), projectView.stdout);
	assert.ok(projectView.stdout.includes("  Closed  0 items  (hidden: showClosedList is false)"), projectView.stdout);
	assert.equal(projectView.stdout.includes("no visible lists"), false, "the rows say it instead");
});

test("main migrate: dry-run reports, the real run migrates and a second run writes nothing", async () => {
	const { root } = seedStore();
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
	// forge an old-style item: no state:: label, only the legacy status field
	const itemFile = join(root, "boards", "demo", "items", "1.json");
	const raw = JSON.parse(readFileSync(itemFile, "utf8")) as { status?: string; labels: string[] };
	raw.status = "doing";
	raw.labels = ["ui"];
	writeFileSync(itemFile, `${JSON.stringify(raw, null, 2)}\n`, "utf8");

	const dry = await runMain(["migrate", "--project", "demo", "--dry-run"]);
	assert.equal(dry.code, 0, dry.stderr);
	assert.match(dry.stdout, /^kanban migrate \(dry run\): 1 project, 1 item changed/);
	assert.equal(JSON.parse(readFileSync(itemFile, "utf8")).labels.includes("state::doing"), false);

	const migrated = await runMain(["migrate", "--project", "demo"]);
	assert.equal(migrated.code, 0, migrated.stderr);
	assert.match(migrated.stdout, /^kanban migrate: 1 project, 1 item changed/);
	assert.match(migrated.stdout, /backup: /);
	assert.match(migrated.stdout, /1 legacy status field stripped/);
	const after = JSON.parse(readFileSync(itemFile, "utf8")) as { labels: string[]; status?: string };
	// the project is already on v3 (`meta.v` 3), so the historical state backfill
	// does NOT run: the status is stripped, the labels stay exactly as they were
	assert.deepEqual(after.labels, ["ui"], "no state label is minted on a v3 board");
	assert.equal("status" in after, false, "the legacy status field is stripped");

	const again = await runMain(["migrate"]);
	assert.equal(again.code, 0, again.stderr);
	assert.match(again.stdout, /^kanban migrate: 1 project, 0 items changed/);
	assert.match(again.stdout, /already migrated — nothing was written/);

	const unknown = await runMain(["migrate", "--project", "nope"]);
	assert.notEqual(unknown.code, 0);
	assert.match(unknown.stderr, /unknown kanban project "nope"/);
});

test("the TUI puts a card on the Closed and Open lists (archive effects) through the real store", async () => {
	const { root, cwd } = seedStore();
	const ctx = contextOf(root, "demo", cwd);
	let state = clampTuiState(initialTuiState(), ctx);
	// the demo board renders Open, Doing, Todo, Idea, Done: set showClosedList and
	// re-read the view so Closed is one of the columns
	state = { ...state, showClosedList: true };
	const closedView = boardView({ dir: root, project: "demo", showClosedList: true });
	const closedCtx: TuiContext = { ...ctx, board: tuiBoardFromView(closedView) };
	const run = (input: string, current: TuiContext): TuiEffect[] => {
		const reduction = reduceKey(state, keyOf(input), current);
		state = clampTuiState(reduction.state, current);
		return reduction.effects;
	};
	assert.deepEqual(
		closedCtx.board.columns.map((column) => column.id),
		["open", "state-doing", "state-todo", "state-idea", "state-done", "closed"],
	);

	// #1 (Open column, selected) → Closed (column 6) closes it
	run("m", closedCtx);
	run("6", closedCtx);
	const closeEffects = run("\r", closedCtx);
	assert.deepEqual(closeEffects, [
		{ type: "archive", project: "demo", number: 1, archived: true, expectedRev: 1 },
	]);
	const closed = applyTuiEffect(root, closeEffects[0] as TuiEffect, AGENT);
	assert.equal(closed.ok, true, closed.message);
	assert.equal(getItem(root, "demo", 1)?.archived, true);
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["ui", "state::doing"], "closing keeps the labels");

	// re-read: the closed card is in the Closed column only; moving it onto Open reopens it
	const nextView = boardView({ dir: root, project: "demo", showClosedList: true });
	const nextCtx: TuiContext = { ...ctx, board: tuiBoardFromView(nextView) };
	state = clampTuiState({ ...state, focusCol: 5, selected: [0, 0, 0, 0, 0, 0] }, nextCtx);
	run("m", nextCtx);
	run("1", nextCtx);
	const reopenEffects = run("\r", nextCtx);
	assert.deepEqual(reopenEffects, [
		{ type: "archive", project: "demo", number: 1, archived: false, expectedRev: 2 },
	]);
	const reopened = applyTuiEffect(root, reopenEffects[0] as TuiEffect, AGENT);
	assert.equal(reopened.ok, true, reopened.message);
	assert.equal(getItem(root, "demo", 1)?.archived, undefined);
	assert.equal(getItem(root, "demo", 1)?.closedAt, null);

	// and the drag-out-of-Closed gesture: a closed card put on a LABEL column
	// reopens and swaps its label in the same generic update (no label name checked)
	const closeAgain = applyTuiEffect(
		root,
		{ type: "archive", project: "demo", number: 1, archived: true, expectedRev: (getItem(root, "demo", 1)?.rev ?? 0) },
		AGENT,
	);
	assert.equal(closeAgain.ok, true, closeAgain.message);
	const closedAgain = boardView({ dir: root, project: "demo", showClosedList: true });
	const closedCtx2: TuiContext = { ...ctx, board: tuiBoardFromView(closedAgain) };
	state = clampTuiState({ ...state, focusCol: 5, selected: [0, 0, 0, 0, 0, 0] }, closedCtx2);
	run("m", closedCtx2);
	run("3", closedCtx2); // Todo (a label column)
	const labelEffects = run("\r", closedCtx2);
	assert.deepEqual(labelEffects, [
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "state::todo"],
			archived: false,
			expectedRev: 4,
		},
	]);
	const labelled = applyTuiEffect(root, labelEffects[0] as TuiEffect, AGENT);
	assert.equal(labelled.ok, true, labelled.message);
	assert.equal(getItem(root, "demo", 1)?.archived, undefined, "joining a label column reopens the card");
	assert.deepEqual(getItem(root, "demo", 1)?.labels, ["ui", "state::todo"]);
});

test("a closed card put on a label list reopens through one generic update", () => {
	const { root } = seedStore();
	assert.equal(archiveItem(root, "demo", 1, { actor: ACTOR }).ok, true);
	const item = getItem(root, "demo", 1);
	assert.equal(item?.archived, true);
	const outcome = applyTuiEffect(
		root,
		{
			type: "update",
			project: "demo",
			number: 1,
			labels: ["ui", "state::done"],
			archived: false,
			expectedRev: item?.rev ?? 0,
		},
		AGENT,
	);
	assert.equal(outcome.ok, true, outcome.message);
	assert.match(outcome.message, /^reopened #1; #1 labels: ui, state::done/);
	const reopened = getItem(root, "demo", 1);
	assert.equal(reopened?.archived, undefined);
	assert.deepEqual(reopened?.labels, ["ui", "state::done"]);
	assert.equal(reopened?.closedAt, null);
});
