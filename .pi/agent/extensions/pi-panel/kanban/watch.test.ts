import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { boardPaths } from "./io.ts";
import { createItem, moveItemToList } from "./store.ts";
import { watchBoard, watchBoardProject } from "./watch.ts";

const tempDirs: string[] = [];
const ACTOR = "agent:tester";

function makeRoot(): string {
	const dir = mkdtempSync(join(tmpdir(), "pi-kanban-watch-"));
	tempDirs.push(dir);
	return dir;
}

after(async () => {
	await delay(60);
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
		await delay(20);
	}
	assert.ok(predicate(), "condition not met before timeout");
}

test("watchBoard coalesces a burst of item writes into one debounced callback", async () => {
	const root = makeRoot();
	const paths = boardPaths(root, "demo");
	mkdirSync(paths.itemsDir, { recursive: true });
	const calls: string[][] = [];
	const watcher = watchBoard(paths.boardDir, (changed) => calls.push(changed), { debounceMs: 60 });
	assert.equal(watcher.active, true);
	try {
		// three writes inside one debounce window
		createItem(root, "demo", { title: "one" }, { actor: ACTOR });
		createItem(root, "demo", { title: "two" }, { actor: ACTOR });
		createItem(root, "demo", { title: "three" }, { actor: ACTOR });
		await waitFor(() => calls.length >= 1);
		await delay(120);
		assert.ok(calls.length <= 2, `expected one coalesced call, got ${calls.length}`);
		const changed = calls.flat();
		assert.ok(
			changed.some((name) => name.includes("1.json") || name.includes("3.json") || name.includes("meta.json")),
			`unexpected change list: ${JSON.stringify(changed)}`,
		);
	} finally {
		watcher.close();
	}
	assert.equal(watcher.active, false);
});

test("watchBoard reports a later move and stops reporting after close", async () => {
	const root = makeRoot();
	const paths = boardPaths(root, "demo");
	createItem(root, "demo", { title: "seed" }, { actor: ACTOR });
	const calls: string[][] = [];
	const watcher = watchBoard(paths.boardDir, (changed) => calls.push(changed), { debounceMs: 20 });
	try {
		await delay(30);
		const moved = moveItemToList(root, "demo", 1, { label: "state::done" }, { actor: ACTOR });
		assert.equal(moved.ok, true);
		await waitFor(() => calls.length >= 1);
		watcher.close();
		const seen = calls.length;
		const again = moveItemToList(root, "demo", 1, { label: "state::doing" }, { actor: ACTOR });
		assert.equal(again.ok, true);
		await delay(120);
		assert.equal(calls.length, seen, "no callback after close");
	} finally {
		watcher.close();
	}
});

test("watchBoard tolerates a missing board directory and picks it up when it appears", async () => {
	const root = makeRoot();
	const paths = boardPaths(root, "later");
	const calls: string[][] = [];
	const watcher = watchBoard(paths.boardDir, (changed) => calls.push(changed), { debounceMs: 20 });
	// nothing exists yet: the watcher is inert, not an error
	assert.equal(watcher.active, false);
	assert.equal(calls.length, 0);
	watcher.close();

	// watching the parent of a board that does not exist still works once created
	const parent = join(root, "boards");
	mkdirSync(parent, { recursive: true });
	const parentCalls: string[][] = [];
	const parentWatcher = watchBoard(parent, (changed) => parentCalls.push(changed), { debounceMs: 20 });
	assert.equal(parentWatcher.active, true);
	try {
		createItem(root, "later", { title: "born" }, { actor: ACTOR });
		await waitFor(() => parentCalls.length >= 1);
		assert.ok(parentCalls.flat().includes("later"));
	} finally {
		parentWatcher.close();
	}
});

test("watchBoardProject resolves the board directory from the root", async () => {
	const root = makeRoot();
	const paths = boardPaths(root, "demo");
	mkdirSync(paths.itemsDir, { recursive: true });
	const calls: string[][] = [];
	const watcher = watchBoardProject(root, "demo", (changed) => calls.push(changed), { debounceMs: 20 });
	assert.equal(watcher.active, true);
	try {
		createItem(root, "demo", { title: "through the helper" }, { actor: ACTOR });
		await waitFor(() => calls.length >= 1);
		const changed = calls.flat();
		assert.ok(changed.length >= 1);
	} finally {
		watcher.close();
	}
});

test("a listener that throws does not take the watcher down", async () => {
	const root = makeRoot();
	const paths = boardPaths(root, "demo");
	mkdirSync(paths.itemsDir, { recursive: true });
	let calls = 0;
	const watcher = watchBoard(
		paths.boardDir,
		() => {
			calls += 1;
			throw new Error("listener boom");
		},
		{ debounceMs: 20 },
	);
	try {
		createItem(root, "demo", { title: "one" }, { actor: ACTOR });
		await waitFor(() => calls >= 1);
		createItem(root, "demo", { title: "two" }, { actor: ACTOR });
		await waitFor(() => calls >= 2);
		assert.equal(watcher.active, true);
	} finally {
		watcher.close();
	}
});
