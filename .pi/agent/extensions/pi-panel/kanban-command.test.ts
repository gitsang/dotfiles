/**
 * kanban-command.test.ts — the human slash command surface (`/kanban …`): the
 * List Options command (`option`, including the global overview's own options
 * via `--all` / `--global`) and the global `lists` report, driven against a
 * throwaway kanban root.
 *
 * The command reuses the tool's executors, and kanban-tool.ts imports "typebox"
 * (the pi extension loader aliases it to the host's TypeBox), so this file maps
 * that specifier to the installed pi release, with a plain-object stub as the
 * fallback when there is no pi install.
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
const command = await import("./kanban-command.ts");
const projects = await import("./kanban/projects.ts");
const store = await import("./kanban/store.ts");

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

interface Harness {
	kanbanDir: string;
	cwd: string;
}

/** A throwaway kanban root + agent dir, pointed at by the env the config reads. */
function makeHarness(t: { after(fn: () => void): void }): Harness {
	const saved: SavedEnv = {
		PI_KANBAN_DIR: process.env.PI_KANBAN_DIR,
		PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
		PI_TELECOM_CALLSIGN: process.env.PI_TELECOM_CALLSIGN,
	};
	const root = makeDir("pi-kanban-cmd-");
	const kanbanDir = join(root, "kanban");
	const agentDir = join(root, "agent");
	const cwd = join(root, "project");
	mkdirSync(kanbanDir, { recursive: true });
	mkdirSync(agentDir, { recursive: true });
	mkdirSync(cwd, { recursive: true });
	writeFileSync(join(agentDir, "pi-panel.json"), `${JSON.stringify({ kanban: {} })}\n`, "utf8");
	process.env.PI_KANBAN_DIR = kanbanDir;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	delete process.env.PI_TELECOM_CALLSIGN;
	t.after(() => {
		for (const key of ["PI_KANBAN_DIR", "PI_CODING_AGENT_DIR", "PI_TELECOM_CALLSIGN"] as const) {
			const value = saved[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	});
	return { kanbanDir, cwd };
}

interface Notice {
	message: string;
	level: string;
}

/** A fake host ctx: the command only ever notifies and reads the config layers. */
function makeCtx(harness: Harness, notices: Notice[]) {
	return {
		cwd: harness.cwd,
		hasUI: true,
		mode: "tui",
		isProjectTrusted: () => false,
		ui: {
			notify(message: string, level = "info") {
				notices.push({ message, level });
			},
		},
		sessionManager: { getSessionName: () => undefined, getSessionId: () => "session-abcdef12" },
	};
}

/** Run one `/kanban <line>` and return the last notification. */
function run(harness: Harness, notices: Notice[], line: string): Notice {
	const space = line.indexOf(" ");
	const sub = space === -1 ? line : line.slice(0, space);
	const rest = space === -1 ? "" : line.slice(space + 1);
	command.runKanbanCommand(sub, rest, makeCtx(harness, notices) as never);
	const last = notices[notices.length - 1];
	assert.ok(last, `no notification for "${line}"`);
	return last;
}

function readProjectsFile(kanbanDir: string): {
	projects: Array<{ id: string; board: { lists: unknown[]; showOpenList: boolean; showClosedList: boolean } }>;
	globalBoard?: { lists: unknown[]; showOpenList: boolean; showClosedList: boolean };
} {
	return JSON.parse(readFileSync(join(kanbanDir, "projects.json"), "utf8"));
}

test("option --all flips the global overview's List Options, not a project's", (t) => {
	const harness = makeHarness(t);
	const notices: Notice[] = [];
	assert.equal(projects.createProject({ id: "alpha", name: "Alpha" }, harness.kanbanDir).ok, true);
	assert.equal(projects.createProject({ id: "beta", name: "Beta" }, harness.kanbanDir).ok, true);

	// two projects and no --project: the pair is needed, and --all is named
	const needs = run(harness, notices, "option show-closed on");
	assert.equal(needs.level, "warning");
	assert.match(needs.message, /option needs --project <id> \(or --all for the global overview\) — projects: alpha, beta/);

	// `--all` after the two words writes the global board config
	const global = run(harness, notices, "option show-closed on --all");
	assert.equal(global.level, "info");
	assert.equal(
		global.message,
		"kanban: global overview (all projects) List Options: showOpenList=true showClosedList=true",
	);
	let file = readProjectsFile(harness.kanbanDir);
	assert.equal(file.globalBoard?.showClosedList, true);
	assert.equal(file.globalBoard?.showOpenList, true);
	assert.deepEqual(
		file.projects.map((project) => [project.id, project.board.showClosedList]),
		[
			["alpha", false],
			["beta", false],
		],
		"no project board was touched",
	);

	// `--global` is an accepted alias, and the flag may sit between the words
	const alias = run(harness, notices, "option show-open off --global");
	assert.equal(
		alias.message,
		"kanban: global overview (all projects) List Options: showOpenList=false showClosedList=true",
	);
	const between = run(harness, notices, "option show-closed --all off");
	assert.equal(
		between.message,
		"kanban: global overview (all projects) List Options: showOpenList=false showClosedList=false",
	);
	file = readProjectsFile(harness.kanbanDir);
	assert.deepEqual(file.globalBoard, { lists: [], showOpenList: false, showClosedList: false });

	// a global option plus --project is refused, not silently resolved
	const both = run(harness, notices, "option show-closed on --all --project alpha");
	assert.equal(both.level, "warning");
	assert.match(both.message, /option --all flips the global overview's List Options — drop --project/);
	assert.equal(readProjectsFile(harness.kanbanDir).globalBoard?.showClosedList, false);
});

test("option with a single project still writes that project's board (no --all needed)", (t) => {
	const harness = makeHarness(t);
	const notices: Notice[] = [];
	assert.equal(projects.createProject({ id: "demo", name: "Demo" }, harness.kanbanDir).ok, true);
	const flipped = run(harness, notices, "option show-closed on");
	assert.equal(flipped.message, "kanban: project demo List Options: showOpenList=true showClosedList=true");
	const file = readProjectsFile(harness.kanbanDir);
	assert.equal(file.projects[0]?.board.showClosedList, true);
	assert.equal(file.globalBoard, undefined, "the global board was never written");
});

test("lists --all reports the global overview board's own lists and List Options", (t) => {
	const harness = makeHarness(t);
	const notices: Notice[] = [];
	assert.equal(projects.createProject({ id: "alpha", name: "Alpha" }, harness.kanbanDir).ok, true);
	assert.equal(
		projects.createProject({ id: "beta", name: "Beta", board: { lists: ["state::doing"] } }, harness.kanbanDir).ok,
		true,
	);
	const actor = "human:tester";
	assert.equal(store.createItem(harness.kanbanDir, "alpha", { title: "Alpha bug", labels: ["bug"] }, { actor }).ok, true);
	assert.equal(
		store.createItem(harness.kanbanDir, "beta", { title: "Beta doing", labels: ["state::doing", "bug"] }, { actor }).ok,
		true,
	);

	// the overview's default board carries no label list — beta's is not inherited
	const bare = run(harness, notices, "lists --all");
	assert.match(bare.message, /^kanban lists all projects: 2 items \(2 open, 0 closed\)/);
	assert.match(bare.message, /List Options: showOpenList=true {2}showClosedList=false/);
	assert.equal(bare.message.includes("Doing"), false, "no project label list leaks into the overview");

	// a global patch adds the overview's own label list + List Options
	assert.equal(
		projects.updateGlobalBoard(harness.kanbanDir, { lists: ["bug"], showClosedList: true }).ok,
		true,
	);
	const global = run(harness, notices, "lists --all");
	assert.match(global.message, /List Options: showOpenList=true {2}showClosedList=true/);
	assert.match(global.message, /\n {2}bug +Bug +2 items\n/);
	assert.match(global.message, /\n {2}closed +Closed +0 items\n/);

	// and the project view keeps reading that project's own board
	const project = run(harness, notices, "lists alpha");
	assert.match(project.message, /^kanban lists alpha: 1 item \(1 open, 0 closed\)/);
	assert.match(project.message, /List Options: showOpenList=true {2}showClosedList=false/);
	assert.equal(project.message.includes("Bug"), false);
});
