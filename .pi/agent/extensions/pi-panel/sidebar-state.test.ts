import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, afterEach } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { SIDEBAR_UI_STATE_FILE } from "./sidebar-protocol.ts";
import {
	collapsedSetFromState,
	createSidebarUiState,
	sidebarUiStatePath,
} from "./sidebar-state.ts";
import type { SidebarUiState } from "./sidebar-state.ts";

const moduleDir = fileURLToPath(new URL(".", import.meta.url));
const tempDirs: string[] = [];

function makeStoreDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-panel-sidebar-state-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	// Let any in-flight watcher events settle before removing the directory.
	await delay(30);
});

after(() => {
	for (const dir of tempDirs) {
		try {
			rmSync(dir, { recursive: true, force: true });
		} catch {
			// best effort
		}
	}
});

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await delay(10);
	}
	assert.ok(predicate(), "condition not met before timeout");
}

test("sidebarUiStatePath joins the store dir and state file name", () => {
	assert.equal(sidebarUiStatePath("/tmp/store"), join("/tmp/store", SIDEBAR_UI_STATE_FILE));
});

test("read returns an empty state when the file is missing", () => {
	const dir = makeStoreDir();
	const handle = createSidebarUiState(dir);
	assert.deepEqual(handle.read(), { rev: 0, collapsed: [] });
	assert.equal(existsSync(sidebarUiStatePath(dir)), false, "read must not create the file");
	handle.close();
});

test("read falls back to the empty state for corrupt JSON", () => {
	const dir = makeStoreDir();
	const path = sidebarUiStatePath(dir);
	writeFileSync(path, "{not json");
	const handle = createSidebarUiState(dir);
	assert.deepEqual(handle.read(), { rev: 0, collapsed: [] });
	writeFileSync(path, "");
	assert.deepEqual(handle.read(), { rev: 0, collapsed: [] });
	writeFileSync(path, "null");
	assert.deepEqual(handle.read(), { rev: 0, collapsed: [] });
	handle.close();
});

test("read normalizes malformed shapes: strings only, deduped, sorted", () => {
	const dir = makeStoreDir();
	const path = sidebarUiStatePath(dir);
	const handle = createSidebarUiState(dir);

	// collapsed is not an array → empty state
	writeFileSync(path, JSON.stringify({ rev: 4, collapsed: "agent-a" }));
	assert.deepEqual(handle.read(), { rev: 0, collapsed: [] });

	// top-level array → empty state
	writeFileSync(path, JSON.stringify(["agent-a"]));
	assert.deepEqual(handle.read(), { rev: 0, collapsed: [] });

	// non-string entries dropped, duplicates removed, sorted
	writeFileSync(
		path,
		JSON.stringify({ rev: 7, collapsed: ["zeta", 3, "alpha", null, "zeta", "alpha", { id: "b" }] }),
	);
	assert.deepEqual(handle.read(), { rev: 7, collapsed: ["alpha", "zeta"] });

	// invalid rev falls back to 0 while keeping a valid collapsed list
	writeFileSync(path, JSON.stringify({ rev: "9", collapsed: ["b", "a"] }));
	assert.deepEqual(handle.read(), { rev: 0, collapsed: ["a", "b"] });
	writeFileSync(path, JSON.stringify({ rev: -2, collapsed: [] }));
	assert.deepEqual(handle.read(), { rev: 0, collapsed: [] });
	handle.close();
});

test("collapsedSetFromState returns a Set of the collapsed ids", () => {
	const set = collapsedSetFromState({ rev: 3, collapsed: ["a", "b"] });
	assert.ok(set instanceof Set);
	assert.deepEqual([...set].sort(), ["a", "b"]);
	assert.deepEqual([...collapsedSetFromState({ rev: 0, collapsed: [] })], []);
});

test("toggle writes the file, bumps rev, and sorts ids", () => {
	const dir = makeStoreDir();
	const path = sidebarUiStatePath(dir);
	const handle = createSidebarUiState(dir);

	assert.deepEqual(handle.toggle("b"), { rev: 1, collapsed: ["b"] });
	assert.deepEqual(handle.toggle("a"), { rev: 2, collapsed: ["a", "b"] });
	assert.equal(statSync(path).mode & 0o777, 0o600, "state file must be private (0600)");
	assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { rev: 2, collapsed: ["a", "b"] });

	// toggling an existing id removes it
	assert.deepEqual(handle.toggle("b"), { rev: 3, collapsed: ["a"] });
	assert.equal(existsSync(join(dir, "sidebar-ui.lock")), false, "lock released after write");
	const leftovers = readdirSync(dir).filter((name) => name.endsWith(".tmp"));
	assert.deepEqual(leftovers, [], "tmp file must be renamed away, not left behind");
	handle.close();
});

test("setCollapsed bumps rev only when the set actually changes", () => {
	const dir = makeStoreDir();
	const handle = createSidebarUiState(dir);

	assert.deepEqual(handle.setCollapsed("a", true), { rev: 1, collapsed: ["a"] });
	// no-op: already collapsed
	assert.deepEqual(handle.setCollapsed("a", true), { rev: 1, collapsed: ["a"] });
	// no-op: absent id un-collapse
	assert.deepEqual(handle.setCollapsed("ghost", false), { rev: 1, collapsed: ["a"] });
	// real change
	assert.deepEqual(handle.setCollapsed("b", true), { rev: 2, collapsed: ["a", "b"] });
	assert.deepEqual(handle.setCollapsed("a", false), { rev: 3, collapsed: ["b"] });
	assert.deepEqual(handle.setCollapsed("b", false), { rev: 4, collapsed: [] });
	// no-op on empty set
	assert.deepEqual(handle.setCollapsed("b", false), { rev: 4, collapsed: [] });
	handle.close();
});

test("two handles interleaved do not lose updates and keep rev monotonic", () => {
	const dir = makeStoreDir();
	const first = createSidebarUiState(dir);
	const second = createSidebarUiState(dir);

	assert.deepEqual(first.toggle("a"), { rev: 1, collapsed: ["a"] });
	// second handle must re-read under the lock instead of using a cached snapshot
	assert.deepEqual(second.toggle("b"), { rev: 2, collapsed: ["a", "b"] });
	assert.deepEqual(first.toggle("c"), { rev: 3, collapsed: ["a", "b", "c"] });
	assert.deepEqual(second.setCollapsed("a", false), { rev: 4, collapsed: ["b", "c"] });
	assert.deepEqual(first.read(), { rev: 4, collapsed: ["b", "c"] });
	assert.deepEqual(second.toggle("b"), { rev: 5, collapsed: ["c"] });
	assert.deepEqual(first.read(), { rev: 5, collapsed: ["c"] });

	first.close();
	second.close();
});

test("concurrent toggles from separate processes do not lose updates", async () => {
	const dir = makeStoreDir();
	const workers = 4;
	const perWorker = 8;
	const stateModule = join(moduleDir, "sidebar-state.ts");
	const script = `
import { createSidebarUiState } from ${JSON.stringify(stateModule)};
const [dir, worker, count] = process.argv.slice(1);
const handle = createSidebarUiState(dir);
for (let i = 0; i < Number(count); i += 1) {
	handle.toggle("w" + worker + "-" + i);
}
handle.close();
`;
	const runWorker = (worker: number): Promise<void> =>
		new Promise((resolve, reject) => {
			const child = spawn(process.execPath, ["--input-type=module", "-e", script, dir, String(worker), String(perWorker)], {
				stdio: ["ignore", "ignore", "pipe"],
			});
			let stderr = "";
			child.stderr.on("data", (chunk) => {
				stderr += String(chunk);
			});
			child.on("error", reject);
			child.on("exit", (code) => {
				if (code === 0) resolve();
				else reject(new Error(`worker ${worker} exited with ${code}: ${stderr}`));
			});
		});

	await Promise.all(Array.from({ length: workers }, (_unused, worker) => runWorker(worker)));

	const handle = createSidebarUiState(dir);
	const state = handle.read();
	const expected: string[] = [];
	for (let worker = 0; worker < workers; worker += 1) {
		for (let i = 0; i < perWorker; i += 1) expected.push(`w${worker}-${i}`);
	}
	expected.sort();
	assert.deepEqual(state.collapsed, expected, "every toggle must survive concurrent writers");
	assert.equal(state.rev, workers * perWorker, "rev must bump once per applied change");
	assert.equal(existsSync(join(dir, "sidebar-ui.lock")), false, "no lock left behind");
	assert.deepEqual(
		readdirSync(dir).filter((name) => name.endsWith(".tmp")),
		[],
		"no tmp files left behind",
	);
	handle.close();
});

test("a stale lock older than 2000ms is removed and the write proceeds", () => {
	const dir = makeStoreDir();
	const lockPath = join(dir, "sidebar-ui.lock");
	writeFileSync(lockPath, "999999\n", { mode: 0o600 });
	const old = new Date(Date.now() - 5000);
	utimesSync(lockPath, old, old);

	const handle = createSidebarUiState(dir);
	const started = Date.now();
	const state = handle.toggle("a");
	const elapsed = Date.now() - started;
	assert.deepEqual(state, { rev: 1, collapsed: ["a"] });
	assert.ok(elapsed < 1000, `stale lock should not block for the full retry budget (took ${elapsed}ms)`);
	assert.equal(existsSync(lockPath), false, "stale lock must be replaced and then released");
	handle.close();
});

test("a fresh lock held by another process is waited on, not clobbered", async () => {
	const dir = makeStoreDir();
	const lockPath = join(dir, "sidebar-ui.lock");
	// Child takes the lock, holds it ~60ms, then releases it. The parent's toggle
	// blocks synchronously and must observe the child's write before applying its
	// own change (retry loop), rather than clobbering the lock.
	const childScript = `
import { closeSync, openSync, rmSync, writeSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
const lockPath = process.argv[1];
const fd = openSync(lockPath, "wx", 0o600);
try { writeSync(fd, process.pid + "\\n"); } finally { closeSync(fd); }
await delay(60);
rmSync(lockPath, { force: true });
`;
	const child = spawn(process.execPath, ["--input-type=module", "-e", childScript, lockPath], {
		stdio: "ignore",
	});
	const childDone = new Promise<void>((resolve, reject) => {
		child.on("error", reject);
		child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`lock holder exited ${code}`))));
	});
	await waitFor(() => existsSync(lockPath));

	const handle = createSidebarUiState(dir);
	const started = Date.now();
	const state = handle.toggle("a");
	const elapsed = Date.now() - started;
	assert.deepEqual(state, { rev: 1, collapsed: ["a"] });
	assert.ok(elapsed < 190, `toggle must wait for the foreign lock instead of exhausting retries (took ${elapsed}ms)`);
	await childDone;
	assert.equal(existsSync(lockPath), false, "lock released after the write");
	handle.close();
});

test("subscribe fires on a write by another handle and stops after unsubscribe", async () => {
	const dir = makeStoreDir();
	const writer = createSidebarUiState(dir);
	const reader = createSidebarUiState(dir);
	const events: SidebarUiState[] = [];
	const unsubscribe = reader.subscribe((state) => events.push(state));

	await delay(30);
	writer.toggle("agent-a");
	await waitFor(() => events.length === 1);
	assert.deepEqual(events[0], { rev: 1, collapsed: ["agent-a"] });

	writer.toggle("agent-b");
	await waitFor(() => events.length === 2);
	assert.deepEqual(events[1], { rev: 2, collapsed: ["agent-a", "agent-b"] });

	unsubscribe();
	// unsubscribing twice is a no-op
	unsubscribe();
	await delay(30);
	writer.toggle("agent-c");
	await delay(120);
	assert.equal(events.length, 2, "no notifications after unsubscribe");

	reader.close();
	writer.close();
});

test("debounce coalesces a burst of writes into a single notification", async () => {
	const dir = makeStoreDir();
	const writer = createSidebarUiState(dir);
	const reader = createSidebarUiState(dir);
	const events: SidebarUiState[] = [];
	reader.subscribe((state) => events.push(state));

	await delay(30);
	writer.toggle("a");
	writer.toggle("b");
	writer.toggle("c");
	await waitFor(() => events.length >= 1);
	await delay(80);
	assert.equal(events.length, 1, "burst of writes should collapse to one callback");
	assert.deepEqual(events[0], { rev: 3, collapsed: ["a", "b", "c"] });

	reader.close();
	writer.close();
});

test("subscribe tolerates a missing store dir and close() stops watchers", async () => {
	const missing = join(makeStoreDir(), "does-not-exist");
	const handle = createSidebarUiState(missing);
	const events: SidebarUiState[] = [];
	const unsubscribe = handle.subscribe((state) => events.push(state));
	assert.equal(typeof unsubscribe, "function");
	unsubscribe();
	// Writing creates the store dir lazily and the handle stays usable.
	assert.deepEqual(handle.toggle("a"), { rev: 1, collapsed: ["a"] });
	handle.close();
	handle.close();
	assert.deepEqual(events, []);
});

test("close() tears down active subscriptions", async () => {
	const dir = makeStoreDir();
	const writer = createSidebarUiState(dir);
	const reader = createSidebarUiState(dir);
	const events: SidebarUiState[] = [];
	reader.subscribe((state) => events.push(state));

	await delay(30);
	writer.toggle("a");
	await waitFor(() => events.length === 1);
	reader.close();
	writer.toggle("b");
	await delay(120);
	assert.equal(events.length, 1, "closed handle must not notify");
	writer.close();
});

test("the handle works after the store dir is recreated and ignores unrelated files", async () => {
	const dir = makeStoreDir();
	const sub = join(dir, "sub");
	mkdirSync(sub);
	chmodSync(sub, 0o700);
	const handle = createSidebarUiState(sub);
	const events: SidebarUiState[] = [];
	handle.subscribe((state) => events.push(state));

	await delay(30);
	writeFileSync(join(sub, "other.json"), "{}");
	await delay(80);
	assert.equal(events.length, 0, "unrelated files must not trigger callbacks");

	handle.toggle("a");
	await waitFor(() => events.length === 1);
	assert.deepEqual(events[0], { rev: 1, collapsed: ["a"] });
	handle.close();
});
