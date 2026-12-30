import assert from "node:assert/strict";
import {
	existsSync,
	mkdtempSync,
	openSync,
	closeSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
	writeSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after } from "node:test";
import {
	AGENT_DIR_ENV,
	KANBAN_DIR_ENV,
	KanbanLockError,
	appendJsonl,
	boardPaths,
	jsonlMaxBytes,
	projectsFilePath,
	projectsLockPath,
	readJsonFile,
	readJsonl,
	resolveKanbanDir,
	withBoardLock,
	withLock,
	withProjectsLock,
	writeFileAtomic,
	writeJsonAtomic,
} from "./io.ts";

const tempDirs: string[] = [];

function makeDir(prefix = "pi-kanban-io-"): string {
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

function withEnv<T>(overrides: Record<string, string | undefined>, fn: () => T): T {
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(overrides)) {
		saved.set(key, process.env[key]);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		return fn();
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("resolveKanbanDir prefers explicit, then PI_KANBAN_DIR, then <agent dir>/kanban", () => {
	const explicit = join(makeDir(), "explicit");
	withEnv({ [KANBAN_DIR_ENV]: undefined, [AGENT_DIR_ENV]: undefined }, () => {
		assert.equal(resolveKanbanDir(explicit), resolve(explicit));
		assert.equal(resolveKanbanDir(), join(process.env.HOME ?? "", ".pi", "agent", "kanban"));
	});
	withEnv({ [KANBAN_DIR_ENV]: "/tmp/kanban-env-root", [AGENT_DIR_ENV]: "/tmp/agent-dir" }, () => {
		assert.equal(resolveKanbanDir(), resolve("/tmp/kanban-env-root"));
		// an explicit argument still wins
		assert.equal(resolveKanbanDir(explicit), resolve(explicit));
	});
	withEnv({ [KANBAN_DIR_ENV]: undefined, [AGENT_DIR_ENV]: "/tmp/agent-dir" }, () => {
		assert.equal(resolveKanbanDir(), resolve("/tmp/agent-dir/kanban"));
		assert.equal(resolveKanbanDir("  "), resolve("/tmp/agent-dir/kanban"));
	});
});

test("boardPaths lays out the design's directory tree", () => {
	const root = makeDir();
	const paths = boardPaths(root, "demo");
	assert.equal(paths.boardDir, join(resolve(root), "boards", "demo"));
	assert.equal(paths.metaFile, join(paths.boardDir, "meta.json"));
	assert.equal(paths.itemsDir, join(paths.boardDir, "items"));
	assert.equal(paths.commentsDir, join(paths.boardDir, "comments"));
	assert.equal(paths.eventsFile, join(paths.boardDir, "events.jsonl"));
	assert.equal(paths.eventsRotatedFile, join(paths.boardDir, "events.1.jsonl"));
	assert.equal(paths.lockFile, join(paths.boardDir, ".lock"));
	assert.equal(projectsFilePath(root), join(resolve(root), "projects.json"));
	assert.equal(projectsLockPath(root), join(resolve(root), "projects.lock"));
});

test("writeFileAtomic replaces the file and leaves no temp files behind", () => {
	const dir = makeDir();
	const file = join(dir, "nested", "state.json");
	writeJsonAtomic(file, { a: 1 });
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { a: 1 });
	writeJsonAtomic(file, { a: 2, b: [1, 2] });
	assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { a: 2, b: [1, 2] });
	assert.deepEqual(readdirSync(join(dir, "nested")), ["state.json"]);

	writeFileAtomic(file, "plain\n");
	assert.equal(readFileSync(file, "utf8"), "plain\n");
});

test("withLock refuses a held lock and removes a stale one", () => {
	const dir = makeDir();
	const lockPath = join(dir, ".lock");
	const fd = openSync(lockPath, "wx", 0o600);
	writeSync(fd, "999999\n");
	closeSync(fd);
	const started = Date.now();
	assert.throws(() => withLock(lockPath, () => "never"), KanbanLockError);
	// 50 retries × 4 ms — the caller gets a structured failure, not a hang
	assert.ok(Date.now() - started >= 150, "retried before giving up");
	assert.equal(existsSync(lockPath), true, "a held lock is not stolen");

	// age the lock past STALE_LOCK_MS: the next writer clears it and takes over
	const old = new Date(Date.now() - 5000);
	utimesSync(lockPath, old, old);
	assert.equal(withLock(lockPath, () => readFileSync(lockPath, "utf8").trim()), `${process.pid}`);
	assert.equal(existsSync(lockPath), false, "the lock is released after the callback");
});

test("withBoardLock and withProjectsLock lock the documented files", () => {
	const root = makeDir();
	const boardDir = boardPaths(root, "demo").boardDir;
	const seen: string[] = [];
	withBoardLock(boardDir, () => {
		assert.equal(existsSync(join(boardDir, ".lock")), true);
		seen.push("board");
	});
	assert.equal(existsSync(join(boardDir, ".lock")), false);
	withProjectsLock(root, () => {
		assert.equal(existsSync(projectsLockPath(root)), true);
		seen.push("projects");
	});
	assert.equal(existsSync(projectsLockPath(root)), false);
	assert.deepEqual(seen, ["board", "projects"]);
});

test("withLock releases the lock even when the callback throws", () => {
	const dir = makeDir();
	const lockPath = join(dir, "x.lock");
	assert.throws(() => withLock(lockPath, () => {
		throw new Error("boom");
	}), /boom/);
	assert.equal(existsSync(lockPath), false);
});

test("readJsonFile separates a missing file from an unparseable one", () => {
	const dir = makeDir();
	const missing = readJsonFile(join(dir, "nope.json"));
	assert.equal(missing.ok, false);
	assert.equal(missing.ok === false && missing.reason, "missing");

	const bad = join(dir, "bad.json");
	writeFileSync(bad, "{not json");
	const invalid = readJsonFile(bad);
	assert.equal(invalid.ok, false);
	assert.equal(invalid.ok === false && invalid.reason, "invalid");

	const good = join(dir, "good.json");
	writeJsonAtomic(good, { ok: true });
	const read = readJsonFile<{ ok: boolean }>(good);
	assert.equal(read.ok, true);
	assert.deepEqual(read.ok === true && read.value, { ok: true });
});

test("appendJsonl rotates the segment past the byte budget and keeps the newest lines", () => {
	const dir = makeDir();
	const live = join(dir, "events.jsonl");
	const rotated = join(dir, "events.1.jsonl");
	// three entries of 35 bytes each with a 100 byte budget: the third rotates
	const results = [
		appendJsonl(live, { n: 1, pad: "x".repeat(20) }, { rotatedPath: rotated, maxBytes: 100 }),
		appendJsonl(live, { n: 2, pad: "x".repeat(20) }, { rotatedPath: rotated, maxBytes: 100 }),
		appendJsonl(live, { n: 3, pad: "x".repeat(20) }, { rotatedPath: rotated, maxBytes: 100 }),
	];
	assert.deepEqual(
		results.map((result) => result.rotated),
		[false, false, true],
	);
	assert.equal(existsSync(rotated), true);
	const liveEntries = readJsonl(live) as Array<{ n: number }>;
	assert.deepEqual(
		liveEntries.map((entry) => entry.n),
		[3],
	);
	const rotatedEntries = readJsonl(rotated) as Array<{ n: number }>;
	assert.deepEqual(
		rotatedEntries.map((entry) => entry.n),
		[1, 2],
	);
	// without a rotatedPath nothing is ever rotated
	const plain = join(dir, "plain.jsonl");
	appendJsonl(plain, { n: 1 }, { maxBytes: 1 });
	appendJsonl(plain, { n: 2 }, { maxBytes: 1 });
	assert.equal(readJsonl(plain).length, 2);
});

test("readJsonl skips torn lines instead of failing", () => {
	const dir = makeDir();
	const file = join(dir, "torn.jsonl");
	writeFileSync(file, '{"a":1}\n\n{broken\n{"a":2}\n   \n');
	assert.deepEqual(readJsonl(file), [{ a: 1 }, { a: 2 }]);
	assert.deepEqual(readJsonl(join(dir, "missing.jsonl")), []);
});

test("jsonlMaxBytes honours the env override and rejects garbage", () => {
	withEnv({ PI_KANBAN_JSONL_MAX_BYTES: "2048" }, () => {
		assert.equal(jsonlMaxBytes(), 2048);
	});
	for (const bad of [undefined, "", "abc", "0", "-5", "1.5"]) {
		withEnv({ PI_KANBAN_JSONL_MAX_BYTES: bad }, () => {
			assert.equal(jsonlMaxBytes(), 1024 * 1024, `value=${String(bad)}`);
		});
	}
});
