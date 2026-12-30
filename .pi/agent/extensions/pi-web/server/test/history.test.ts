import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	BRANCH_CACHE_MAX_ENTRIES,
	HistoryIndex,
	indexSessionFile,
	readSessionBranch,
	reconstructBranch,
} from "../src/history.ts";
import { messageEntry, makeTempDir, removeDir, writeSessionFile } from "./helpers.ts";

test("reconstructBranch walks parentId from the last entry", () => {
	const entries = [
		messageEntry("a1", null, "user", "first"),
		messageEntry("a2", "a1", "assistant", "one"),
		messageEntry("a3", "a2", "user", "branch A"),
		messageEntry("b1", "a2", "user", "branch B"),
		messageEntry("b2", "b1", "assistant", "two"),
	];
	const branch = reconstructBranch(entries, null);
	assert.deepEqual(branch.entries.map((e: any) => e.id), ["a1", "a2", "b1", "b2"]);
	assert.equal(branch.leafId, "b2");

	// explicit leaf picks another branch
	const branchA = reconstructBranch(entries, "a3");
	assert.deepEqual(branchA.entries.map((e: any) => e.id), ["a1", "a2", "a3"]);
	assert.equal(branchA.leafId, "a3");
});

test("reconstructBranch tolerates missing parents, cycles and legacy sessions", () => {
	// orphan: parent missing → stop at chain start
	const orphan = [messageEntry("x1", "missing", "user", "hello"), messageEntry("x2", "x1", "assistant", "hi")];
	const orphanBranch = reconstructBranch(orphan, null);
	assert.deepEqual(orphanBranch.entries.map((e: any) => e.id), ["x1", "x2"]);

	// cycle: visited guard stops
	const cyclic = [
		{ type: "message", id: "c1", parentId: "c2", timestamp: "2025-01-01T00:00:00.000Z", message: { role: "user", content: "a" } },
		{ type: "message", id: "c2", parentId: "c1", timestamp: "2025-01-01T00:00:00.000Z", message: { role: "user", content: "b" } },
	];
	const cyclicBranch = reconstructBranch(cyclic, null);
	assert.deepEqual(cyclicBranch.entries.map((e: any) => e.id), ["c1", "c2"]);

	// legacy linear (no ids) → entries returned as-is
	const legacy = [
		{ type: "message", timestamp: "2025-01-01T00:00:00.000Z", message: { role: "user", content: "old" } },
		{ type: "message", timestamp: "2025-01-01T00:00:01.000Z", message: { role: "assistant", content: [{ type: "text", text: "reply" }] } },
	];
	const legacyBranch = reconstructBranch(legacy, null);
	assert.equal(legacyBranch.entries.length, 2);
	assert.equal(legacyBranch.leafId, null);

	assert.deepEqual(reconstructBranch([], null).entries, []);
});

test("indexSessionFile extracts header, name, preview, model, thinking, counts", async () => {
	const dir = makeTempDir("pi-web-history-");
	try {
		const file = writeSessionFile(dir, {
			id: "11111111-2222-3333-4444-555555555555",
			cwd: "/work/my-project",
			createdAt: "2025-02-03T04:05:06.000Z",
			entries: [
				{ type: "message", id: "sys", parentId: null, timestamp: "2025-02-03T04:05:07.000Z", message: { role: "system", content: "prompt", timestamp: 1 } },
				messageEntry("u1", "sys", "user", "Refactor\nthe   auth module please", "2025-02-03T04:06:00.000Z"),
				messageEntry("a1", "u1", "assistant", "Sure", "2025-02-03T04:06:10.000Z"),
				{ type: "model_change", id: "m1", parentId: "a1", timestamp: "2025-02-03T04:06:20.000Z", provider: "openai", modelId: "gpt-4o" },
				{ type: "thinking_level_change", id: "t1", parentId: "m1", timestamp: "2025-02-03T04:06:30.000Z", thinkingLevel: "high" },
				{ type: "session_info", id: "n1", parentId: "t1", timestamp: "2025-02-03T04:07:00.000Z", name: "Auth refactor" },
			],
		});
		const st = await import("node:fs/promises").then((m) => m.stat(file));
		const entry = await indexSessionFile(file, { size: st.size, mtimeMs: st.mtimeMs });
		assert.equal(entry.id, "11111111-2222-3333-4444-555555555555");
		assert.equal(entry.cwd, "/work/my-project");
		assert.equal(entry.createdAt, "2025-02-03T04:05:06.000Z");
		assert.equal(entry.updatedAt, "2025-02-03T04:07:00.000Z");
		assert.equal(entry.name, "Auth refactor");
		assert.equal(entry.title, "Auth refactor");
		assert.equal(entry.preview, "Refactor the auth module please");
		assert.equal(entry.messageCount, 2); // system excluded
		assert.deepEqual(entry.model, { provider: "openai", id: "gpt-4o" });
		assert.equal(entry.thinkingLevel, "high");
		assert.equal(entry.leafId, "n1");
		assert.equal(entry.entryCount, 6);
	} finally {
		removeDir(dir);
	}
});

test("title falls back to preview then folder name; long previews are truncated", async () => {
	const dir = makeTempDir("pi-web-history-");
	try {
		const longText = `${"word ".repeat(40)}end`;
		const withPreview = writeSessionFile(dir, {
			id: "preview-1",
			cwd: "/work/alpha",
			entries: [
				messageEntry("u1", null, "user", `line one\n${longText}`),
				{ type: "session_info", id: "n1", parentId: "u1", timestamp: "2025-01-02T03:06:00.000Z", name: "Named" },
				{ type: "session_info", id: "n2", parentId: "n1", timestamp: "2025-01-02T03:07:00.000Z" }, // cleared name
			],
		});
		const idx = new HistoryIndex(dir);
		const list = await idx.list();
		const entry = list.find((e) => e.id === "preview-1");
		assert.ok(entry);
		assert.equal(entry?.name, null);
		assert.ok(entry?.preview && entry.preview.startsWith("line one word word"));
		assert.ok(entry?.preview && entry.preview.length <= 81);
		assert.ok(entry?.preview?.endsWith("…"));
		assert.equal(entry?.title, entry?.preview);

		// no user message at all → folder basename
		const folderOnly = writeSessionFile(dir, {
			id: "folder-1",
			cwd: "/work/beta-project",
			entries: [{ type: "custom", id: "c1", parentId: null, timestamp: "2025-01-02T03:06:00.000Z", customType: "x", data: {} }],
		});
		const idx2 = await indexSessionFile(folderOnly, { size: 1, mtimeMs: Date.now() });
		assert.equal(idx2.title, "beta-project");
		assert.equal(idx2.preview, null);
		assert.equal(idx2.messageCount, 0);
		assert.ok(withPreview.length > 0);
	} finally {
		removeDir(dir);
	}
});

test("malformed lines, missing header and legacy assistant model are tolerated", async () => {
	const dir = makeTempDir("pi-web-history-");
	try {
		const file = join(dir, "--broken--", "2025-01-01T00-00-00_legacy-id-123.jsonl");
		mkdirSync(join(dir, "--broken--"), { recursive: true });
		const lines = [
			"{ this is not json",
			JSON.stringify({ type: "message", id: "s", parentId: null, timestamp: "2025-01-01T00:00:00.000Z", message: { role: "system", content: "p" } }),
			JSON.stringify(messageEntry("u1", "s", "user", "hello", "2025-01-01T00:00:01.000Z")),
			"{\"truncated\": ",
			JSON.stringify(messageEntry("a1", "u1", "assistant", "hi", "2025-01-01T00:00:02.000Z")),
			JSON.stringify({ type: "message", id: "a2", parentId: "a1", timestamp: "2025-01-01T00:00:03.000Z", message: { role: "assistant", content: [{ type: "text", text: "x" }], provider: "anthropic", model: "claude-from-message", timestamp: 3 } }),
		];
		writeFileSync(file, `${lines.join("\n")}\n`);
		const idx = new HistoryIndex(dir);
		const entries = await idx.list();
		assert.equal(entries.length, 1);
		const entry = entries[0];
		assert.equal(entry.id, "legacy-id-123"); // fallback to filename after first "_"
		assert.equal(entry.cwd, "");
		assert.equal(entry.title, "hello");
		assert.equal(entry.messageCount, 3);
		assert.deepEqual(entry.model, { provider: "anthropic", id: "claude-test" });
		assert.equal(entry.leafId, "a2");
	} finally {
		removeDir(dir);
	}
});

test("HistoryIndex caches by size+mtime and rescans changed files", async () => {
	const dir = makeTempDir("pi-web-history-");
	try {
		const file = writeSessionFile(dir, {
			id: "cached-1",
			cwd: "/w/p",
			entries: [messageEntry("u1", null, "user", "first message")],
		});
		const idx = new HistoryIndex(dir, { listCacheMs: 0 });
		assert.equal(idx.peek("cached-1"), null);
		const first = await idx.list();
		assert.equal(first.length, 1);
		const cached = idx.peek("cached-1");
		assert.ok(cached);
		assert.equal(cached?.title, "first message");
		// second list reuses the cached object (unchanged stat)
		const second = await idx.list();
		assert.equal(second[0], cached);

		// append a message + a session name → invalidated and re-parsed
		const line = JSON.stringify({ type: "session_info", id: "n1", parentId: "u1", timestamp: "2025-03-01T00:00:00.000Z", name: "Renamed" });
		writeFileSync(file, `${(await import("node:fs")).readFileSync(file, "utf8")}${line}\n`);
		const third = await idx.getById("cached-1");
		assert.equal(third?.title, "Renamed");
		assert.equal(third?.messageCount, 1);

		// a vanished file is dropped
		removeDir(join(dir, "--w-p--"));
		assert.equal((await idx.list()).length, 0);
		assert.equal(await idx.getById("cached-1"), null);
	} finally {
		removeDir(dir);
	}
});

test("readSessionBranch returns the active branch entries only", async () => {
	const dir = makeTempDir("pi-web-history-");
	try {
		const file = writeSessionFile(dir, {
			id: "branch-1",
			cwd: "/w/p",
			entries: [
				messageEntry("a1", null, "user", "one"),
				messageEntry("a2", "a1", "assistant", "two"),
				messageEntry("abandoned", "a2", "user", "abandoned"),
				{ type: "custom", id: "c1", parentId: "a2", timestamp: "2025-01-02T03:05:10.000Z", customType: "note", data: { x: 1 } },
				messageEntry("b1", "c1", "user", "active"),
			],
		});
		const branch = await readSessionBranch(file);
		assert.equal(branch.header?.id, "branch-1");
		assert.deepEqual(branch.entries.map((e: any) => e.id), ["a1", "a2", "c1", "b1"]);
		assert.equal(branch.leafId, "b1");
		assert.equal(branch.totalEntries, 5);

		const idx = new HistoryIndex(dir);
		const detail = await idx.getById("branch-1");
		assert.ok(detail);
		const branch2 = await idx.readBranch(detail!.sessionFile);
		assert.equal(branch2.entries.length, 4);
	} finally {
		removeDir(dir);
	}
});

test("HistoryIndex.list shares one scan between concurrent callers and throttles rescans", async () => {
	const dir = makeTempDir("pi-web-history-");
	try {
		writeSessionFile(dir, {
			id: "list-cache-1",
			cwd: "/w/p",
			entries: [messageEntry("u1", null, "user", "first message")],
		});
		const idx = new HistoryIndex(dir, { listCacheMs: 60 });
		// concurrent pollers share a single scan result
		const [a, b, c] = await Promise.all([idx.list(), idx.list(), idx.list()]);
		assert.equal(a.length, 1);
		assert.deepEqual(b.map((entry) => entry.id), ["list-cache-1"]);
		assert.equal(c[0], a[0]);

		// a file added inside the cache window is not rescanned yet ...
		writeSessionFile(dir, {
			id: "list-cache-2",
			cwd: "/w/p",
			entries: [messageEntry("u1", null, "user", "second message")],
		});
		assert.equal((await idx.list()).length, 1);
		// ... but a getById lookup still rescans (not throttled)
		assert.equal((await idx.getById("list-cache-2"))?.preview, "second message");

		// once the window expires the next poll picks the new file up
		await new Promise((resolveDelay) => setTimeout(resolveDelay, 80));
		assert.equal((await idx.list()).length, 2);

		// listCacheMs: 0 disables the throttle entirely
		const unthrottled = new HistoryIndex(dir, { listCacheMs: 0 });
		assert.equal((await unthrottled.list()).length, 2);
		writeSessionFile(dir, {
			id: "list-cache-3",
			cwd: "/w/p",
			entries: [messageEntry("u1", null, "user", "third message")],
		});
		assert.equal((await unthrottled.list()).length, 3);
	} finally {
		removeDir(dir);
	}
});

test("HistoryIndex.readBranch caches by size+mtime and invalidates when the file changes", async () => {
	const dir = makeTempDir("pi-web-history-");
	try {
		const file = writeSessionFile(dir, {
			id: "branch-cache-1",
			cwd: "/w/cache",
			entries: [messageEntry("a1", null, "user", "one")],
		});
		const idx = new HistoryIndex(dir);
		const first = await idx.readBranch(file);
		assert.deepEqual(first.entries.map((e: any) => e.id), ["a1"]);
		// unchanged stat → cached branch object reused (no JSONL re-parse)
		const second = await idx.readBranch(file);
		assert.equal(second, first);

		// append an entry (size and mtime change) → cache invalidated and re-read
		const appended = JSON.stringify(messageEntry("a2", "a1", "assistant", "two", "2025-01-02T03:06:00.000Z"));
		writeFileSync(file, `${readFileSync(file, "utf8")}${appended}\n`);
		const future = new Date(Date.now() + 5000);
		utimesSync(file, future, future);
		const third = await idx.readBranch(file);
		assert.notEqual(third, first);
		assert.deepEqual(third.entries.map((e: any) => e.id), ["a1", "a2"]);

		// invalidateFile drops the cached branch as well
		idx.invalidateFile(file);
		const fourth = await idx.readBranch(file);
		assert.notEqual(fourth, third);
		assert.deepEqual(fourth.entries.map((e: any) => e.id), ["a1", "a2"]);

		// LRU keeps at most BRANCH_CACHE_MAX_ENTRIES branches
		const files: string[] = [];
		for (let index = 0; index < BRANCH_CACHE_MAX_ENTRIES + 2; index += 1) {
			const extra = writeSessionFile(dir, {
				id: `branch-lru-${index}`,
				cwd: "/w/cache",
				createdAt: `2025-01-03T00:00:0${index}.000Z`,
				entries: [messageEntry(`u${index}`, null, "user", `m${index}`)],
			});
			files.push(extra);
			await idx.readBranch(extra);
		}
		const oldest = await idx.readBranch(files[0]);
		const oldestAgain = await idx.readBranch(files[files.length - 1]);
		assert.notEqual(oldest, oldestAgain);
		// the most recently used branch is still cached
		const newest = await idx.readBranch(files[files.length - 1]);
		assert.equal(newest, oldestAgain);
	} finally {
		removeDir(dir);
	}
});
