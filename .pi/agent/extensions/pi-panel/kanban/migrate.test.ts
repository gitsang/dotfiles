import assert from "node:assert/strict";
import {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import {
	BOARD_MIGRATION_VERSION,
	backupKanban,
	migrateAllBoards,
	migrateBoard,
} from "./migrate.ts";
import { boardPaths, projectsFilePath } from "./io.ts";
import { defaultColumns, ORDER_STEP, type KanbanItem } from "./model.ts";
import { listProjects } from "./projects.ts";
import { listEvents, readBoardItems, updateItem } from "./store.ts";

const tempDirs: string[] = [];

function makeRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-kanban-migrate-"));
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

const NOW = 1_800_000_000_000;

interface LegacyItemSeed {
	number: number;
	/** omit to write an item with NO `status` key at all (an already status-less item) */
	status?: string;
	labels?: string[];
	/** default: `number * 1048576` (one order space per state list, the legacy shape) */
	order?: number;
	archived?: boolean;
	closedAt?: number | null;
	rev?: number;
	updatedAt?: number;
}

/** Write one legacy board exactly as the pre-migration store did. */
function seedLegacyBoard(
	root: string,
	projectId: string,
	seeds: LegacyItemSeed[],
	opts: { nextNumber?: number; labels?: string[]; columns?: unknown; rawMeta?: string } = {},
): void {
	const paths = boardPaths(root, projectId);
	mkdirSync(paths.itemsDir, { recursive: true });
	mkdirSync(paths.commentsDir, { recursive: true });
	if (opts.rawMeta !== undefined) {
		writeFileSync(paths.metaFile, opts.rawMeta);
	} else {
		writeFileSync(
			paths.metaFile,
			`${JSON.stringify(
				{
					v: 1,
					columns: opts.columns ?? defaultColumns(),
					labels: opts.labels ?? [],
					nextNumber: opts.nextNumber ?? seeds.length + 1,
				},
				null,
				2,
			)}\n`,
		);
	}
	for (const seed of seeds) {
		const item = {
			v: 1,
			number: seed.number,
			project: projectId,
			title: `item ${seed.number}`,
			description: `body ${seed.number}`,
			...(seed.status === undefined ? {} : { status: seed.status }),
			order: seed.order ?? seed.number * 1048576,
			assignees: ["agent:tester"],
			participants: [{ id: "agent:tester", kind: "agent", name: "tester", lastAt: 1000 }],
			labels: seed.labels ?? [],
			links: [],
			comments: 0,
			createdBy: { id: "agent:tester", kind: "agent", name: "tester" },
			createdAt: 1000,
			updatedBy: { id: "agent:tester", kind: "agent", name: "tester" },
			updatedAt: seed.updatedAt ?? 2000,
			closedAt: seed.closedAt ?? null,
			rev: seed.rev ?? 1,
			...(seed.archived === true ? { archived: true } : {}),
		};
		writeFileSync(join(paths.itemsDir, `${seed.number}.json`), `${JSON.stringify(item, null, 2)}\n`);
	}
	writeFileSync(
		paths.eventsFile,
		`${JSON.stringify({
			v: 1,
			ts: 1000,
			actor: { id: "agent:tester", kind: "agent", name: "tester" },
			item: 1,
			op: "create",
			patch: { title: [null, "item 1"] },
			rev: 1,
		})}\n`,
	);
}

function seedLegacyRegistry(root: string): void {
	writeFileSync(
		projectsFilePath(root),
		`${JSON.stringify(
			{
				v: 1,
				projects: [
					{
						id: "alpha",
						name: "Alpha",
						columns: defaultColumns(),
						labels: [],
						repos: [],
						paths: [],
						createdAt: 1,
						updatedAt: 1,
					},
					{
						id: "beta",
						name: "Beta",
						columns: [
							{ id: "backlog", name: "Backlog", canonical: "todo", done: false },
							{ id: "shipping", name: "Shipping", canonical: "done", done: true },
						],
						labels: ["bug"],
						repos: [],
						paths: [],
						createdAt: 1,
						updatedAt: 1,
					},
				],
			},
			null,
			2,
		)}\n`,
	);
}

/** The standard two-board fixture: every legacy status plus an archived and an already-migrated item. */
function seedFixture(): string {
	const root = makeRoot();
	seedLegacyRegistry(root);
	seedLegacyBoard(root, "alpha", [
		{ number: 1, status: "todo", labels: ["bug"] },
		{ number: 2, status: "doing", labels: [], rev: 3, updatedAt: 5555 },
		{ number: 3, status: "planning", labels: ["bug"] },
		{ number: 4, status: "idea" },
		{ number: 5, status: "done", labels: ["ship"], closedAt: 4242 },
		{ number: 6, status: "done", labels: ["ship"], archived: true, closedAt: 4242, rev: 2 },
		{ number: 7, status: "done", labels: ["state::doing", "bug"] },
	]);
	seedLegacyBoard(root, "beta", [
		{ number: 1, status: "backlog" },
		{ number: 2, status: "shipping", labels: ["bug"] },
	]);
	return root;
}

function treeSnapshot(dir: string): Map<string, { hash: string; mtimeMs: number }> {
	const out = new Map<string, { hash: string; mtimeMs: number }>();
	const walk = (current: string): void => {
		for (const name of readdirSync(current).sort()) {
			const path = join(current, name);
			const info = statSync(path);
			if (info.isDirectory()) {
				walk(path);
				continue;
			}
			out.set(path.slice(dir.length), {
				hash: createHash(readFileSync(path)),
				mtimeMs: info.mtimeMs,
			});
		}
	};
	walk(dir);
	return out;
}

function createHash(buffer: Buffer): string {
	let hash = 0;
	for (const byte of buffer) hash = (hash * 31 + byte) % 0xffffffff;
	return `${buffer.length}:${hash.toString(16)}`;
}

function itemOf(root: string, project: string, number: number): KanbanItem {
	const found = readBoardItems(root, project).items.find((item) => item.number === number);
	assert.ok(found, `item ${project}#${number} missing`);
	return found;
}

test("backupKanban copies projects.json and boards/ into backups/pre-migrate-<ts>/", () => {
	const root = seedFixture();
	const first = backupKanban(root, NOW);
	assert.equal(first, join(root, "backups", `pre-migrate-${NOW}`));
	assert.equal(readFileSync(join(first, "projects.json"), "utf8"), readFileSync(projectsFilePath(root), "utf8"));
	assert.deepEqual(
		readdirSync(join(first, "boards")).sort(),
		["alpha", "beta"],
	);
	assert.equal(
		existsSync(join(first, "boards", "alpha", "items", "1.json")),
		true,
		"items are copied recursively",
	);
	assert.equal(existsSync(join(first, "backups")), false, "a backup never contains the backups directory");

	// a second backup at the same clock gets a unique suffix
	const second = backupKanban(root, NOW);
	assert.equal(second, join(root, "backups", `pre-migrate-${NOW}-2`));
	assert.equal(existsSync(join(second, "projects.json")), true);
});

test("migrateAllBoards: state labels backfilled, status stripped, meta v3 and append-only events", () => {
	const root = seedFixture();
	const result = migrateAllBoards(root, { now: NOW });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	const report = result.report;
	assert.equal(report.version, BOARD_MIGRATION_VERSION);
	assert.equal(report.version, 3);
	assert.equal(report.dryRun, false);
	assert.equal(report.itemsChanged, 9, "7 alpha items + 2 beta items");
	assert.equal(report.statusesStripped, 9, "every legacy item had a status field");
	assert.equal(report.skipped, 0);
	assert.deepEqual(
		report.projects.map((entry) => entry.project),
		["alpha", "beta"],
	);
	assert.deepEqual(report.projects[0].labelsAdded, [
		"state::todo",
		"state::doing",
		"state::idea",
		"state::done",
	]);
	assert.equal(report.projects[0].boardAdded, true);
	assert.equal(report.projects[0].itemsChanged, 7);
	assert.equal(report.projects[0].statusesStripped, 7);
	assert.equal(report.projects[0].backup, report.backup);
	assert.ok(report.backup !== null);
	assert.equal(existsSync(report.backup as string), true);

	// ① every item carries exactly one state:: label; planning folds into idea
	const alphaState = (number: number): string[] =>
		itemOf(root, "alpha", number).labels.filter((label) => label.startsWith("state::"));
	assert.deepEqual(alphaState(1), ["state::todo"]);
	assert.deepEqual(alphaState(2), ["state::doing"]);
	assert.deepEqual(alphaState(3), ["state::idea"], "planning -> state::idea");
	assert.deepEqual(alphaState(4), ["state::idea"]);
	assert.deepEqual(alphaState(5), ["state::done"]);
	assert.deepEqual(alphaState(6), ["state::done"]);
	// ② the item carries labels only: no status field survives, the label wins for #7
	for (const item of readBoardItems(root, "alpha").items.concat(readBoardItems(root, "beta").items)) {
		assert.equal("status" in item, false, `${item.project}#${item.number} has no status`);
		const onDisk = JSON.parse(readFileSync(join(boardPaths(root, item.project).itemsDir, `${item.number}.json`), "utf8"));
		assert.equal(Object.hasOwn(onDisk, "status"), false, `${item.project}#${item.number}.json has no status key`);
	}
	assert.deepEqual(itemOf(root, "alpha", 7).labels, ["state::doing", "bug"], "an existing state label stays authoritative");
	assert.deepEqual(itemOf(root, "beta", 1).labels, ["state::backlog"]);
	assert.deepEqual(itemOf(root, "beta", 2).labels, ["bug", "state::shipping"]);

	// ⑤ rev + 1, updatedAt / updatedBy untouched, one update event each
	const moved = itemOf(root, "alpha", 2);
	assert.equal(moved.rev, 4, "rev 3 -> 4");
	assert.equal(moved.updatedAt, 5555, "updatedAt keeps its value");
	assert.equal(moved.updatedBy.id, "agent:tester");
	assert.equal(itemOf(root, "alpha", 7).rev, 2);
	const event = listEvents(root, "alpha").at(-1);
	assert.equal(event?.op, "update");
	assert.equal(event?.rev, 2);
	assert.equal(event?.patch.status, undefined, "no event patch carries a status");
	assert.equal(event?.actor.id, "agent:kanban-migrate");
	const events = listEvents(root, "alpha");
	assert.equal(events.length, 1 + 7, "the old event is kept, 7 were appended");
	assert.equal(events[0].op, "create", "history is never rewritten");
	assert.equal(
		events.slice(1).every((entry) => entry.op === "update" && entry.patch.status === undefined),
		true,
		"a v3 event only records the label backfill",
	);
	// an item that already carried a state label only loses its status field
	const stripOnly = events.find((entry) => entry.item === 7);
	assert.deepEqual(stripOnly?.patch, {}, "nothing but the removed status changed");
	// the planning item's event records its backfilled label
	const planningEvent = events.find((entry) => entry.item === 3);
	assert.deepEqual(planningEvent?.patch.labels, [["bug"], ["bug", "state::idea"]]);

	// closedAt / archived are NOT touched (they mean closed, not done)
	assert.equal(itemOf(root, "alpha", 5).closedAt, 4242);
	assert.equal(itemOf(root, "alpha", 5).archived, undefined);
	assert.equal(itemOf(root, "alpha", 6).archived, true);
	assert.equal(itemOf(root, "alpha", 6).closedAt, 4242);
	assert.equal(itemOf(root, "alpha", 1).closedAt, null);

	// ③ registry: columns kept, board generated, labels seeded
	const registry = JSON.parse(readFileSync(projectsFilePath(root), "utf8"));
	const alphaEntry = registry.projects.find((entry: { id: string }) => entry.id === "alpha");
	const betaEntry = registry.projects.find((entry: { id: string }) => entry.id === "beta");
	assert.deepEqual(alphaEntry.columns, defaultColumns(), "columns are kept verbatim");
	assert.deepEqual(alphaEntry.board, {
		lists: [
			{ id: "state-doing", kind: "label", label: "state::doing" },
			{ id: "state-todo", kind: "label", label: "state::todo" },
			{ id: "state-idea", kind: "label", label: "state::idea" },
			{ id: "state-done", kind: "label", label: "state::done" },
		],
		showOpenList: true,
		showClosedList: false,
		migratedAt: NOW,
	});
	assert.deepEqual(alphaEntry.labels, [
		"state::todo",
		"state::doing",
		"state::idea",
		"state::done",
	]);
	// beta's board follows its custom columns, its label pool keeps its own label
	assert.deepEqual(
		betaEntry.board.lists.map((list: { id: string }) => list.id),
		["state-todo", "state-done"],
	);
	assert.deepEqual(betaEntry.labels, [
		"state::todo",
		"state::doing",
		"state::idea",
		"state::done",
		"bug",
	]);
	assert.deepEqual(listProjects(root).map((project) => project.id), ["alpha", "beta"]);

	// ④ meta.json: v3, columns untouched, labels seeded, nextNumber untouched, migratedAt
	for (const project of ["alpha", "beta"]) {
		const paths = boardPaths(root, project);
		const meta = JSON.parse(readFileSync(paths.metaFile, "utf8"));
		assert.equal(meta.v, 3);
		assert.equal(meta.migratedAt, NOW);
		assert.deepEqual(
			meta.columns.map((column: { id: string }) => column.id),
			defaultColumns().map((column) => column.id),
		);
		assert.equal(meta.nextNumber, project === "alpha" ? 8 : 3);
		assert.deepEqual(meta.labels.slice(0, 4), [
			"state::todo",
			"state::doing",
			"state::idea",
			"state::done",
		]);
	}
	assert.deepEqual(
		JSON.parse(readFileSync(boardPaths(root, "beta").metaFile, "utf8")).labels,
		["state::todo", "state::doing", "state::idea", "state::done", "bug"],
	);

	// the backup holds the pre-migration bytes
	const backupRegistry = JSON.parse(readFileSync(join(report.backup as string, "projects.json"), "utf8"));
	assert.equal(backupRegistry.projects[0].board, undefined, "the backup is the untouched original");
	assert.equal(
		readFileSync(join(report.backup as string, "boards", "alpha", "items", "1.json"), "utf8"),
		`${JSON.stringify(
			{
				v: 1,
				number: 1,
				project: "alpha",
				title: "item 1",
				description: "body 1",
				status: "todo",
				order: 1048576,
				assignees: ["agent:tester"],
				participants: [{ id: "agent:tester", kind: "agent", name: "tester", lastAt: 1000 }],
				labels: ["bug"],
				links: [],
				comments: 0,
				createdBy: { id: "agent:tester", kind: "agent", name: "tester" },
				createdAt: 1000,
				updatedBy: { id: "agent:tester", kind: "agent", name: "tester" },
				updatedAt: 2000,
				closedAt: null,
				rev: 1,
			},
			null,
			2,
		)}\n`,
	);
	// every untouched field stayed byte-identical in the migrated item
	const migrated = JSON.parse(readFileSync(join(boardPaths(root, "alpha").itemsDir, "1.json"), "utf8"));
	assert.equal(migrated.order, 1048576);
	assert.equal(migrated.createdAt, 1000);
	assert.equal(migrated.updatedAt, 2000);
	assert.equal(migrated.title, "item 1");
	assert.equal(migrated.status, undefined, "the status field is gone");
	assert.deepEqual(migrated.labels, ["bug", "state::todo"]);
	assert.equal(migrated.rev, 2);
});

test("migrateAllBoards is idempotent: the second run writes nothing and makes no backup", () => {
	const root = seedFixture();
	const first = migrateAllBoards(root, { now: NOW });
	assert.equal(first.ok, true);
	assert.ok(first.ok);
	const afterFirst = treeSnapshot(root);
	const second = migrateAllBoards(root, { now: NOW + 1 });
	assert.equal(second.ok, true);
	assert.ok(second.ok);
	assert.equal(second.report.itemsChanged, 0);
	assert.equal(second.report.skipped, 0);
	assert.equal(second.report.backup, null, "no second backup");
	assert.deepEqual(
		second.report.projects.map((entry) => [entry.project, entry.itemsChanged, entry.labelsAdded, entry.boardAdded]),
		[
			["alpha", 0, [], false],
			["beta", 0, [], false],
		],
	);
	for (const entry of second.report.projects) assert.equal(entry.backup, null);
	const afterSecond = treeSnapshot(root);
	assert.deepEqual([...afterSecond.keys()], [...afterFirst.keys()], "no file was added or removed");
	for (const [path, before] of afterFirst) {
		assert.deepEqual(afterSecond.get(path), before, `${path} is untouched (content and mtime)`);
	}
	// a third run is just as quiet
	const third = migrateAllBoards(root, { now: NOW + 2 });
	assert.equal(third.ok && third.report.itemsChanged, 0);
	assert.equal(third.ok && third.report.backup, null);
});

test("dryRun reports what would change without writing or backing up", () => {
	const root = seedFixture();
	const before = treeSnapshot(root);
	const dry = migrateAllBoards(root, { now: NOW, dryRun: true });
	assert.equal(dry.ok, true);
	assert.ok(dry.ok);
	assert.equal(dry.report.dryRun, true);
	assert.equal(dry.report.itemsChanged, 9);
	assert.equal(dry.report.backup, null);
	assert.equal(existsSync(join(root, "backups")), false, "no backup on a dry run");
	const after = treeSnapshot(root);
	assert.deepEqual([...after.keys()], [...before.keys()]);
	for (const [path, snapshot] of before) assert.deepEqual(after.get(path), snapshot, `${path} untouched`);

	// dryRun after the real migration reports nothing left to do
	migrateAllBoards(root, { now: NOW });
	const second = migrateAllBoards(root, { now: NOW + 1, dryRun: true });
	assert.equal(second.ok && second.report.itemsChanged, 0);
});

test("backup:false skips the backup but still migrates", () => {
	const root = seedFixture();
	const result = migrateAllBoards(root, { now: NOW, backup: false });
	assert.equal(result.ok, true);
	assert.ok(result.ok);
	assert.equal(result.report.backup, null);
	assert.equal(result.report.itemsChanged, 9);
	assert.equal(existsSync(join(root, "backups")), false);
	assert.deepEqual(itemOf(root, "alpha", 1).labels, ["bug", "state::todo"]);
});

test("a missing or empty registry reports an empty migration and writes nothing", () => {
	const missing = makeRoot();
	const first = migrateAllBoards(missing, { now: NOW });
	assert.equal(first.ok, true);
	assert.ok(first.ok);
	assert.deepEqual(first.report.projects, []);
	assert.equal(first.report.itemsChanged, 0);
	assert.equal(first.report.backup, null);
	assert.deepEqual(readdirSync(missing), [], "not even a backup directory");

	const empty = makeRoot();
	writeFileSync(projectsFilePath(empty), `${JSON.stringify({ v: 1, projects: [] })}\n`);
	const second = migrateAllBoards(empty, { now: NOW });
	assert.equal(second.ok && second.report.itemsChanged, 0);
	assert.equal(second.ok && second.report.projects.length, 0);
	assert.equal(existsSync(join(empty, "backups")), false);
});

test("an unregistered board directory is left alone and never breaks the run", () => {
	const root = seedFixture();
	// a board with items but no registry entry (e.g. a leftover / hand-made board)
	seedLegacyBoard(root, "ghost", [{ number: 1, status: "todo" }]);
	const result = migrateAllBoards(root, { now: NOW });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	assert.deepEqual(
		result.report.projects.map((entry) => entry.project),
		["alpha", "beta"],
		"only registered projects are migrated",
	);
	// the ghost board is untouched: no state label, no new event, meta still v1
	assert.deepEqual(itemOf(root, "ghost", 1).labels, []);
	assert.equal(itemOf(root, "ghost", 1).rev, 1);
	assert.deepEqual(listEvents(root, "ghost").map((event) => event.op), ["create"]);
	assert.equal(JSON.parse(readFileSync(boardPaths(root, "ghost").metaFile, "utf8")).v, 1);
	// a registered project with no board directory at all is fine too
	const second = migrateAllBoards(root, { now: NOW + 1 });
	assert.equal(second.ok, true);
	assert.equal(second.ok && second.report.itemsChanged, 0);
});

test("a broken item file is counted as skipped and never aborts the migration", () => {
	const root = seedFixture();
	const paths = boardPaths(root, "alpha");
	writeFileSync(join(paths.itemsDir, "8.json"), "{ not json");
	writeFileSync(join(paths.itemsDir, "9.json"), JSON.stringify(["not", "an", "object"]));

	const result = migrateAllBoards(root, { now: NOW });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	assert.equal(result.report.skipped, 2);
	assert.equal(result.report.projects[0].skipped, 2);
	assert.equal(result.report.itemsChanged, 9, "the readable items are all migrated");
	assert.equal(readFileSync(join(paths.itemsDir, "8.json"), "utf8"), "{ not json", "broken files stay as they are");
	assert.deepEqual(itemOf(root, "alpha", 7).labels, ["state::doing", "bug"]);
	// a re-run still reports the same two broken files, and nothing else to do
	const second = migrateAllBoards(root, { now: NOW + 1 });
	assert.equal(second.ok && second.report.skipped, 2);
	assert.equal(second.ok && second.report.itemsChanged, 0);
});

test("a held board lock fails the whole run with `lock` and writes nothing", () => {
	const root = seedFixture();
	const paths = boardPaths(root, "beta");
	const fd = openSync(paths.lockFile, "wx", 0o600);
	writeSync(fd, "999999\n");
	closeSync(fd);
	// snapshot taken with the foreign lock already in place: only the migration may be missing
	const before = treeSnapshot(root);
	try {
		const blocked = migrateAllBoards(root, { now: NOW });
		assert.equal(blocked.ok, false);
		assert.equal(blocked.ok === false && blocked.error.code, "lock");
		// no partial write: not even alpha's board or the registry moved
		const after = treeSnapshot(root);
		assert.deepEqual([...after.keys()], [...before.keys()], "no file was written");
		for (const [path, snapshot] of before) {
			assert.deepEqual(after.get(path), snapshot, `${path} is untouched`);
		}
		assert.deepEqual(itemOf(root, "alpha", 1).labels, ["bug"], "alpha was not migrated");
		assert.equal(JSON.parse(readFileSync(projectsFilePath(root), "utf8")).projects[0].board, undefined);
	} finally {
		rmSync(paths.lockFile, { force: true });
	}
	// once the lock is gone the same call succeeds
	const ok = migrateAllBoards(root, { now: NOW });
	assert.equal(ok.ok, true, JSON.stringify(ok));
	assert.equal(ok.ok && ok.report.itemsChanged, 9);
});

test("migrateBoard migrates one project's registry entry and board only", () => {
	const root = seedFixture();
	const alphaBefore = treeSnapshot(join(root, "boards", "alpha"));
	const result = migrateBoard(root, "alpha", { now: NOW });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	assert.equal(result.report.project, "alpha");
	assert.equal(result.report.itemsChanged, 7);
	assert.equal(result.report.boardAdded, true);
	assert.deepEqual(result.report.labelsAdded, ["state::todo", "state::doing", "state::idea", "state::done"]);
	assert.equal(existsSync(result.report.backup as string), true);

	// alpha is migrated, beta's items are untouched
	assert.deepEqual(itemOf(root, "alpha", 1).labels, ["bug", "state::todo"]);
	assert.deepEqual(itemOf(root, "beta", 1).labels, [], "beta's items are left for its own run");
	assert.equal(
		JSON.parse(readFileSync(boardPaths(root, "beta").metaFile, "utf8")).v,
		1,
		"beta's meta stays at v1",
	);
	// alpha's meta moved to v3
	assert.equal(JSON.parse(readFileSync(boardPaths(root, "alpha").metaFile, "utf8")).v, 3);
	assert.equal(alphaBefore.size > 0, true);

	// the second call on alpha is a no-op; then a full run finishes beta
	const again = migrateBoard(root, "alpha", { now: NOW + 1 });
	assert.equal(again.ok && again.report.itemsChanged, 0);
	assert.equal(again.ok && again.report.backup, null);
	const all = migrateAllBoards(root, { now: NOW + 2 });
	assert.equal(all.ok, true);
	assert.ok(all.ok);
	assert.equal(all.report.itemsChanged, 2, "only beta's two items were left");
	assert.equal(all.report.projects[0].itemsChanged, 0);
	assert.equal(all.report.projects[1].itemsChanged, 2);
});

test("migrateBoard refuses an unknown project and a bad id", () => {
	const root = seedFixture();
	const missing = migrateBoard(root, "nope", { now: NOW });
	assert.equal(missing.ok, false);
	assert.equal(missing.ok === false && missing.error.code, "not-found");
	const bad = migrateBoard(root, "../escape", { now: NOW });
	assert.equal(bad.ok, false);
	assert.equal(bad.ok === false && bad.error.code, "invalid");
	const noRegistry = makeRoot();
	const empty = migrateBoard(noRegistry, "alpha", { now: NOW });
	assert.equal(empty.ok, false);
	assert.equal(empty.ok === false && empty.error.code, "not-found");
});

test("a second full run after an interrupted migration completes the missing boards", () => {
	const root = seedFixture();
	// simulate an interruption: only the registry step ran (alpha's items are still legacy)
	const first = migrateBoard(root, "beta", { now: NOW });
	assert.equal(first.ok, true);
	// a later full run must still migrate alpha and keep beta untouched
	const second = migrateAllBoards(root, { now: NOW + 1 });
	assert.equal(second.ok, true);
	assert.ok(second.ok);
	assert.equal(second.report.itemsChanged, 7);
	assert.deepEqual(
		second.report.projects.map((entry) => [entry.project, entry.itemsChanged, entry.boardAdded]),
		[
			["alpha", 7, false],
			["beta", 0, false],
		],
		"the registry was already normalised by the first run, so no board is 'added' again",
	);
	assert.deepEqual(itemOf(root, "alpha", 3).labels, ["bug", "state::idea"]);
	// the board alpha was left with is the derived default board, stamped by the run that wrote it
	const alphaEntry = JSON.parse(readFileSync(projectsFilePath(root), "utf8")).projects.find(
		(entry: { id: string }) => entry.id === "alpha",
	);
	assert.deepEqual(
		alphaEntry.board.lists.map((list: { id: string }) => list.id),
		["state-doing", "state-todo", "state-idea", "state-done"],
	);
	assert.equal(typeof alphaEntry.board.migratedAt, "number");
});

test("migrateAllBoards keeps an item's extra fields and an existing state label", () => {
	const root = makeRoot();
	seedLegacyRegistry(root);
	const paths = boardPaths(root, "alpha");
	mkdirSync(paths.itemsDir, { recursive: true });
	// an item with a custom field and a state label that disagrees with its old status
	writeFileSync(
		join(paths.itemsDir, "1.json"),
		JSON.stringify({
			v: 1,
			number: 1,
			project: "alpha",
			title: "custom",
			status: "todo",
			order: 1048576,
			labels: ["state::done"],
			links: [],
			comments: 0,
			rev: 4,
			createdAt: 10,
			updatedAt: 20,
			closedAt: null,
			customField: { keep: "me" },
		}),
	);
	const result = migrateAllBoards(root, { now: NOW, backup: false });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	assert.equal(result.report.itemsChanged, 1);
	assert.equal(result.report.statusesStripped, 1);
	const onDisk = JSON.parse(readFileSync(join(paths.itemsDir, "1.json"), "utf8"));
	assert.deepEqual(onDisk.customField, { keep: "me" }, "unknown fields survive the rewrite");
	assert.deepEqual(onDisk.labels, ["state::done"], "the existing state label is authoritative");
	assert.equal(Object.hasOwn(onDisk, "status"), false, "the old status is dropped, not mirrored");
	assert.equal(onDisk.rev, 5);
	assert.equal(onDisk.updatedAt, 20, "updatedAt is not refreshed");
	assert.equal(onDisk.closedAt, null, "a state label never closes the item");
	// the meta of a board that had no meta.json is created as v3
	const meta = JSON.parse(readFileSync(paths.metaFile, "utf8"));
	assert.equal(meta.v, 3);
	assert.equal(meta.migratedAt, NOW);
	assert.equal(meta.nextNumber, 2, "nextNumber falls back to the highest item number + 1");
});

test("a board whose items are all migrated but whose meta is old is still brought to v3", () => {
	const root = makeRoot();
	seedLegacyRegistry(root);
	// a clean v3-shaped item: a state label and no status field at all
	const paths = boardPaths(root, "alpha");
	mkdirSync(paths.itemsDir, { recursive: true });
	writeFileSync(
		join(paths.itemsDir, "1.json"),
		JSON.stringify({ number: 1, title: "clean", labels: ["state::done"], order: 1048576, rev: 3 }),
	);
	writeFileSync(paths.metaFile, `${JSON.stringify({ v: 2, columns: defaultColumns(), labels: [], nextNumber: 2 })}\n`);
	const before = readFileSync(join(paths.itemsDir, "1.json"), "utf8");
	// beta: no board directory at all
	const result = migrateAllBoards(root, { now: NOW });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	assert.equal(result.report.itemsChanged, 0, "nothing to backfill and no status to strip");
	assert.equal(result.report.statusesStripped, 0);
	assert.equal(readFileSync(join(paths.itemsDir, "1.json"), "utf8"), before, "the item file is not rewritten");
	const meta = JSON.parse(readFileSync(paths.metaFile, "utf8"));
	assert.equal(meta.v, 3);
	assert.deepEqual(meta.labels.slice(0, 4), ["state::todo", "state::doing", "state::idea", "state::done"]);
	assert.equal(existsSync(boardPaths(root, "beta").boardDir), false, "no board directory is created for beta");
});

test("v3: a v1 board is migrated in place (statuses stripped, missing state labels backfilled)", () => {
	const root = makeRoot();
	seedLegacyRegistry(root);
	// a board that was never migrated at all: meta v1, no migratedAt, no board in the registry
	seedLegacyBoard(root, "alpha", [
		// the real legacy case: a status and NO state label
		{ number: 29, status: "done", labels: ["bug", "ui"], rev: 5, updatedAt: 7777 },
		// an archived item keeps archived/closedAt
		{ number: 30, status: "todo", labels: ["state::todo"], archived: true, closedAt: 4242 },
		// a status that names no state: the default state is backfilled
		{ number: 31, status: "", labels: [] },
		// an unknown state name is kept as a label, like any label value
		{ number: 32, status: "blocked-on-review", labels: [] },
	]);
	const paths = boardPaths(root, "alpha");
	// pin the meta to a raw v1 with no migratedAt (the real `pi-extensions` board shape)
	const rawMeta = JSON.parse(readFileSync(paths.metaFile, "utf8"));
	delete rawMeta.migratedAt;
	rawMeta.v = 1;
	writeFileSync(paths.metaFile, `${JSON.stringify(rawMeta, null, 2)}\n`);

	// dry-run first: reports the plan and writes nothing
	const beforeDry = treeSnapshot(root);
	const dry = migrateAllBoards(root, { now: NOW, dryRun: true });
	assert.equal(dry.ok, true, JSON.stringify(dry));
	assert.ok(dry.ok);
	assert.equal(dry.report.itemsChanged, 4);
	assert.equal(dry.report.statusesStripped, 4);
	assert.equal(dry.report.backup, null);
	assert.equal(existsSync(join(root, "backups")), false, "no backup on a dry run");
	const afterDry = treeSnapshot(root);
	for (const [path, snapshot] of beforeDry) assert.deepEqual(afterDry.get(path), snapshot, `${path} untouched`);

	// the real run
	const result = migrateAllBoards(root, { now: NOW });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	assert.equal(result.report.version, 3);
	assert.equal(result.report.itemsChanged, 4);
	assert.equal(result.report.statusesStripped, 4);
	assert.ok(result.report.backup !== null);
	assert.equal(existsSync(result.report.backup as string), true, "a backup is created before the first write");
	// the backup holds the untouched v1 bytes
	assert.equal(
		JSON.parse(readFileSync(join(result.report.backup as string, "boards", "alpha", "items", "29.json"), "utf8")).status,
		"done",
	);

	// item 29: status stripped, state::done backfilled, nothing else touched
	assert.deepEqual(itemOf(root, "alpha", 29).labels, ["bug", "ui", "state::done"]);
	assert.equal(itemOf(root, "alpha", 29).rev, 6);
	assert.equal(itemOf(root, "alpha", 29).updatedAt, 7777);
	const onDisk29 = JSON.parse(readFileSync(join(paths.itemsDir, "29.json"), "utf8"));
	assert.equal(Object.hasOwn(onDisk29, "status"), false);
	// item 30: archived/closedAt untouched, its own state label kept
	assert.equal(itemOf(root, "alpha", 30).archived, true);
	assert.equal(itemOf(root, "alpha", 30).closedAt, 4242);
	assert.deepEqual(itemOf(root, "alpha", 30).labels, ["state::todo"]);
	// item 31: an empty status falls back to the default state
	assert.deepEqual(itemOf(root, "alpha", 31).labels, ["state::todo"]);
	// item 32: any status value becomes that state label (no whitelist)
	assert.deepEqual(itemOf(root, "alpha", 32).labels, ["state::blocked-on-review"]);
	// meta: v1 -> v3 with migratedAt
	const meta = JSON.parse(readFileSync(paths.metaFile, "utf8"));
	assert.equal(meta.v, 3);
	assert.equal(meta.migratedAt, NOW);
	// the board's orders end up unique (they were already spaced: untouched)
	const v1Orders = readBoardItems(root, "alpha").items.map((item) => item.order);
	assert.equal(new Set(v1Orders).size, v1Orders.length, "one unique order per item on the board");
	assert.deepEqual(v1Orders, [29 * ORDER_STEP, 30 * ORDER_STEP, 31 * ORDER_STEP, 32 * ORDER_STEP]);

	// idempotent: a second run writes nothing, makes no backup and strips nothing
	const snapshot = treeSnapshot(root);
	const second = migrateAllBoards(root, { now: NOW + 1 });
	assert.equal(second.ok, true, JSON.stringify(second));
	assert.ok(second.ok);
	assert.equal(second.report.itemsChanged, 0);
	assert.equal(second.report.statusesStripped, 0);
	assert.equal(second.report.backup, null);
	const afterSecond = treeSnapshot(root);
	assert.deepEqual([...afterSecond.keys()], [...snapshot.keys()], "no file was added or removed");
	for (const [path, entry] of snapshot) {
		assert.deepEqual(afterSecond.get(path), entry, `${path} is untouched (content and mtime)`);
	}
});

test("v3: colliding per-state orders are re-spaced to one board-wide unique sequence", () => {
	const root = makeRoot();
	seedLegacyRegistry(root);
	// the real legacy shape: every state list numbered its own items from
	// ORDER_STEP, so once all lists share one board order space they collide
	seedLegacyBoard(root, "alpha", [
		{ number: 1, status: "todo", order: ORDER_STEP },
		{ number: 2, status: "todo", order: 2 * ORDER_STEP },
		{ number: 3, status: "doing", order: ORDER_STEP },
		{ number: 4, status: "doing", order: 2 * ORDER_STEP },
		{ number: 5, status: "done", order: ORDER_STEP },
		{ number: 6, status: "done", order: 2 * ORDER_STEP, archived: true, closedAt: 4242 },
		// already status-less: only its order needs a new value
		{ number: 7, labels: ["state::done"], order: ORDER_STEP },
	]);

	const result = migrateAllBoards(root, { now: NOW });
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.ok(result.ok);
	assert.equal(result.report.version, 3);
	assert.equal(result.report.itemsChanged, 7, "6 status strips + 1 order-only rewrite");
	assert.equal(result.report.statusesStripped, 6, "item 7 had no status field");

	// every order is unique on the board and a clean ORDER_STEP multiple, and the
	// relative order inside each label list is preserved (compareItems: order, number)
	const orders = new Map(readBoardItems(root, "alpha").items.map((item) => [item.number, item.order]));
	assert.deepEqual(
		[...orders.entries()].sort((a, b) => a[0] - b[0]),
		[
			[1, ORDER_STEP],
			[2, 5 * ORDER_STEP],
			[3, 2 * ORDER_STEP],
			[4, 6 * ORDER_STEP],
			[5, 3 * ORDER_STEP],
			[6, 7 * ORDER_STEP],
			[7, 4 * ORDER_STEP],
		],
	);
	assert.equal(new Set(orders.values()).size, orders.size, "orders are unique across the whole board");
	assert.equal([...orders.values()].every((order) => order % ORDER_STEP === 0), true);
	const num = (number: number): number => orders.get(number) as number;
	assert.equal(num(1) < num(2), true, "todo keeps 1 before 2");
	assert.equal(num(3) < num(4), true, "doing keeps 3 before 4");
	assert.equal(num(5) < num(6), true, "done keeps 5 before 6");
	// archived / closedAt / updatedAt are untouched, rev still bumps
	assert.equal(itemOf(root, "alpha", 6).archived, true);
	assert.equal(itemOf(root, "alpha", 6).closedAt, 4242);
	assert.equal(itemOf(root, "alpha", 7).rev, 2, "the order-only rewrite bumps rev");
	assert.equal(itemOf(root, "alpha", 7).updatedAt, 2000);
	assert.deepEqual(itemOf(root, "alpha", 7).labels, ["state::done"]);
	// the order re-spacing is internal: no migration event carries an `order` patch
	const events = listEvents(root, "alpha");
	assert.equal(events.slice(1).every((entry) => entry.op === "update" && entry.patch.order === undefined), true);
	assert.deepEqual(events.find((entry) => entry.item === 7)?.patch, {}, "the order-only item logs an empty patch");

	// idempotent: a second run writes nothing at all
	const snapshot = treeSnapshot(root);
	const second = migrateAllBoards(root, { now: NOW + 1 });
	assert.equal(second.ok, true, JSON.stringify(second));
	assert.ok(second.ok);
	assert.equal(second.report.itemsChanged, 0);
	assert.equal(second.report.statusesStripped, 0);
	assert.equal(second.report.backup, null);
	const afterSecond = treeSnapshot(root);
	assert.deepEqual([...afterSecond.keys()], [...snapshot.keys()], "no file was added or removed");
	for (const [path, entry] of snapshot) {
		assert.deepEqual(afterSecond.get(path), entry, `${path} is untouched (content and mtime)`);
	}

	// and the point of it: the first real edit after the migration does NOT re-space
	// the board — only the edited item is written, every sibling keeps order + rev
	const beforeEdit = new Map(
		readBoardItems(root, "alpha").items.map((item) => [item.number, { order: item.order, rev: item.rev }]),
	);
	const edited = updateItem(root, "alpha", 1, { title: "edited after migration" }, { actor: "agent:tester" });
	assert.equal(edited.ok, true, JSON.stringify(edited));
	for (const item of readBoardItems(root, "alpha").items) {
		const before = beforeEdit.get(item.number);
		assert.equal(item.order, before?.order, `item ${item.number} keeps its order`);
		assert.equal(
			item.rev,
			item.number === 1 ? (before?.rev as number) + 1 : (before?.rev as number),
			`item ${item.number} rev`,
		);
	}
	assert.equal(listEvents(root, "alpha").at(-1)?.patch.order, undefined, "no sibling order patch on the edit");
});
