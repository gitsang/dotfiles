import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOOP_LOGGER } from "../src/log.ts";
import {
	MAX_MANIFEST_BYTES,
	PluginManager,
	isPluginApiCompatible,
	isWebAssetPath,
	resolvePluginRoots,
	validatePluginManifest,
	type PluginStreamClient,
} from "../src/plugins.ts";
import { makeTempDir, removeDir } from "./helpers.ts";

function writeFile(path: string, content: string): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, content);
}

function writePlugin(dir: string, manifest: Record<string, unknown> | string, files: Record<string, string> = {}): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "plugin.json"), typeof manifest === "string" ? manifest : JSON.stringify(manifest));
	for (const [name, content] of Object.entries(files)) writeFile(join(dir, name), content);
}

function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		name: "test.plugin",
		version: "0.1.0",
		title: "Test Plugin",
		piWeb: { api: "^1" },
		...overrides,
	};
}

test("manifest validation accepts spec manifests and rejects invalid fields", () => {
	const valid = validatePluginManifest({
		name: "pi-panel.sidebar",
		version: "0.2.0",
		title: "Agents",
		description: "Agent cards and subagents",
		icon: "panel-left",
		default: "on",
		requires: [],
		piWeb: { api: "^1", server: "server.ts", web: "web.js" },
		extra: "ignored",
	});
	assert.equal(valid.ok, true);
	if (valid.ok) {
		assert.equal(valid.manifest.name, "pi-panel.sidebar");
		assert.equal(valid.manifest.defaultOn, true);
		assert.equal(valid.manifest.server, "server.ts");
		assert.equal(valid.manifest.web, "web.js");
		assert.deepEqual(valid.manifest.requires, []);
	}

	const off = validatePluginManifest(baseManifest({ default: "off" }));
	assert.equal(off.ok, true);
	if (off.ok) assert.equal(off.manifest.defaultOn, false);

	const rejects: Array<[string, unknown]> = [
		["not an object", []],
		["missing name", { version: "1", title: "T", piWeb: { api: 1 } }],
		["bad name uppercase", baseManifest({ name: "Bad" })],
		["bad name slash", baseManifest({ name: "a/b" })],
		["reserved pi.", baseManifest({ name: "pi.foo" })],
		["reserved piweb.", baseManifest({ name: "piweb.foo" })],
		["reserved pi", baseManifest({ name: "pi" })],
		["long name", baseManifest({ name: `a.${"b".repeat(127)}` })],
		["missing version", baseManifest({ version: "" })],
		["missing title", baseManifest({ title: "" })],
		["long title", baseManifest({ title: "x".repeat(201) })],
		["bad default", baseManifest({ default: "maybe" })],
		["bad requires", baseManifest({ requires: [1] })],
		["bad description", baseManifest({ description: 5 })],
		["bad icon", baseManifest({ icon: {} })],
		["missing piWeb", { name: "test.plugin", version: "1", title: "T" }],
		["missing api", baseManifest({ piWeb: {} })],
		["traversal server", baseManifest({ piWeb: { api: 1, server: "../server.js" } })],
		["absolute server", baseManifest({ piWeb: { api: 1, server: "/tmp/server.js" } })],
		["server plugin.json", baseManifest({ piWeb: { api: 1, server: "plugin.json" } })],
		["traversal web", baseManifest({ piWeb: { api: 1, web: "a/../web.js" } })],
		["backslash web", baseManifest({ piWeb: { api: 1, web: "sub\\web.js" } })],
		["empty web", baseManifest({ piWeb: { api: 1, web: "" } })],
	];
	for (const [label, raw] of rejects) {
		const result = validatePluginManifest(raw);
		assert.equal(result.ok, false, label);
		if (!result.ok) assert.ok(result.error.length > 0, label);
	}
});

test("plugin API compatibility gate", () => {
	for (const api of [1, "1", "^1", "^1.0", "^1.x", "1.x", "^1.2.3", "1.0.0", " 1 "]) {
		assert.equal(isPluginApiCompatible(api), true, `api=${JSON.stringify(api)}`);
	}
	for (const api of [2, "2", "^2", "2.0", "0", "0.x", "^0", "", "^", ">=1", "^1.2a", true, null, undefined, {}, []]) {
		assert.equal(isPluginApiCompatible(api), false, `api=${JSON.stringify(api)}`);
	}
});

test("resolvePluginRoots order: extensions, installed, PI_WEB_PLUGINS_DIRS", () => {
	const roots = resolvePluginRoots({
		env: { PI_WEB_PLUGINS_DIRS: "/extra/one::/extra/two:" },
		agentDir: "/agent",
		dataDir: "/data",
	});
	assert.deepEqual(
		roots.map((root) => `${root.kind}:${root.path}`),
		["extension:/agent/extensions", "plugins:/data/plugins", "plugins:/extra/one", "plugins:/extra/two"],
	);
});

test("discovery order, default off, incompatible API, invalid manifests listed without loading", async () => {
	const root = makeTempDir("pi-web-plugins-");
	const agentDir = join(root, "agent");
	const dataDir = join(root, "data");
	const envA = join(root, "extra-a");
	const envB = join(root, "extra-b");
	const manager = new PluginManager({
		log: NOOP_LOGGER,
		agentDir,
		dataDir,
		env: { PI_WEB_PLUGINS_DIRS: `${envA}:${envB}` },
	});
	try {
		writePlugin(join(agentDir, "extensions", "ext-b", "pi-web"), baseManifest({ name: "b.plugin", title: "B" }));
		writePlugin(join(agentDir, "extensions", "ext-a", "pi-web"), baseManifest({ name: "a.plugin", title: "A" }));
		writePlugin(join(dataDir, "plugins", "installed"), baseManifest({ name: "c.plugin", title: "C" }));
		writePlugin(join(envA, "d"), baseManifest({ name: "d.plugin", title: "D" }));
		writePlugin(join(envB, "e"), baseManifest({ name: "e.plugin", title: "E" }));
		// listed but not loaded:
		writePlugin(join(envB, "off"), baseManifest({ name: "off.plugin", title: "Off", default: "off" }));
		writePlugin(join(envB, "future"), baseManifest({ name: "future.plugin", title: "Future", piWeb: { api: 2 } }));
		writePlugin(join(envB, "broken-json"), "{ not json");
		writePlugin(join(envB, "bad-name"), baseManifest({ name: "Bad Name" }));
		// >16 KiB manifest
		const huge = JSON.stringify({ ...baseManifest({ name: "huge.plugin" }), description: "x".repeat(MAX_MANIFEST_BYTES + 64) });
		writePlugin(join(envB, "huge"), huge);
		// directory without plugin.json is ignored
		mkdirSync(join(envB, "empty"), { recursive: true });

		await manager.start();
		const entries = manager.list();
		assert.deepEqual(
			entries.map((entry) => entry.name),
			[
				"a.plugin",
				"b.plugin",
				"c.plugin",
				"d.plugin",
				"Bad Name",
				"broken-json",
				"e.plugin",
				"future.plugin",
				"huge",
				"off.plugin",
			],
		);
		for (const name of ["a.plugin", "b.plugin", "c.plugin", "d.plugin", "e.plugin"]) {
			const entry = manager.get(name);
			assert.ok(entry);
			assert.equal(entry.enabled, true, name);
			assert.equal(entry.loaded, true, name);
			assert.equal(entry.error, null, name);
			assert.equal(entry.hasServer, false);
			assert.equal(entry.hasWeb, false);
		}
		const off = manager.get("off.plugin");
		assert.deepEqual(off, {
			name: "off.plugin",
			version: "0.1.0",
			title: "Off",
			enabled: false,
			loaded: false,
			error: null,
			hasServer: false,
			hasWeb: false,
		});
		const future = manager.get("future.plugin");
		assert.equal(future?.enabled, false);
		assert.equal(future?.loaded, false);
		assert.match(String(future?.error), /incompatible piWeb\.api/);
		const brokenJson = manager.get("broken-json");
		assert.equal(brokenJson?.loaded, false);
		assert.match(String(brokenJson?.error), /invalid JSON/);
		const badName = manager.get("Bad Name");
		assert.equal(badName?.loaded, false);
		assert.match(String(badName?.error), /invalid plugin name/);
		const hugeEntry = manager.get("huge");
		assert.equal(hugeEntry?.loaded, false);
		assert.match(String(hugeEntry?.error), /exceeds/);
		assert.equal((await manager.callRpc("off.plugin", "x", {}, { method: "POST", path: "/", query: {} })).ok, false);
	} finally {
		await manager.stop();
		removeDir(root);
	}
});

test("server facet: async activate, default export, RPC/stream registrations, disposal reverse order", async () => {
	const root = makeTempDir("pi-web-plugins-");
	const events: string[] = [];
	(globalThis as Record<string, unknown>).__piwebTestEvents = events;
	const manager = new PluginManager({ log: NOOP_LOGGER, pluginRoots: [root] });
	try {
		writePlugin(
			join(root, "dispose"),
			baseManifest({ name: "dispose.plugin", piWeb: { api: 1, server: "server.js" } }),
			{
				"server.js": `
const ev = globalThis.__piwebTestEvents;
export async function activate(ctx) {
	ev.push("activate");
	ctx.log.debug("debug msg", { a: 1 });
	ctx.log.info("info msg");
	ctx.log.warn("warn msg", "detail");
	ctx.log.error("error msg", new Error("x"));
	ctx.rpc.register("ping", (params, req) => ({ pong: true, params, path: req.path, query: req.query }));
	ctx.events.stream("ticks", () => {
		ev.push("stream-open");
		return () => ev.push("stream-cleanup");
	});
	return [
		() => ev.push("dispose-1"),
		() => ev.push("dispose-2"),
		{ dispose() { ev.push("dispose-3"); } },
	];
}
`,
			},
		);
		writePlugin(join(root, "default"), baseManifest({ name: "default.plugin", piWeb: { api: "1", server: "server.js" } }), {
			"server.js": `export default function (ctx) { ctx.rpc.register("who", () => ctx.name + "@" + ctx.version); }\n`,
		});
		writePlugin(join(root, "throws"), baseManifest({ name: "throws.plugin", piWeb: { api: 1, server: "server.js" } }), {
			"server.js": `export function activate(ctx) { ctx.rpc.register("temp", () => 1); throw new Error("activate failed"); }\n`,
		});
		writePlugin(join(root, "dupe"), baseManifest({ name: "dupe.plugin", piWeb: { api: 1, server: "server.js" } }), {
			"server.js": `export function activate(ctx) { ctx.rpc.register("dup", () => 1); ctx.rpc.register("dup", () => 2); }\n`,
		});
		writePlugin(join(root, "badname"), baseManifest({ name: "badname.plugin", piWeb: { api: 1, server: "server.js" } }), {
			"server.js": `export function activate(ctx) { ctx.rpc.register("bad name", () => 1); }\n`,
		});
		writePlugin(join(root, "noactivate"), baseManifest({ name: "noactivate.plugin", piWeb: { api: 1, server: "server.js" } }), {
			"server.js": `export const something = 1;\n`,
		});
		writePlugin(join(root, "missing"), baseManifest({ name: "missing.plugin", piWeb: { api: 1, server: "nope.js" } }));
		writePlugin(join(root, "ts"), baseManifest({ name: "ts.plugin", piWeb: { api: "1.x", server: "server.ts" } }), {
			"server.ts": `interface Reply { ok: boolean }\nexport async function activate(ctx: { rpc: { register(m: string, h: () => Reply): () => void } }): Promise<void> {\n  await Promise.resolve();\n  ctx.rpc.register("typed", (): Reply => ({ ok: true }));\n}\n`,
		});

		await manager.start();

		const disposeEntry = manager.get("dispose.plugin");
		assert.equal(disposeEntry?.loaded, true);
		assert.equal(disposeEntry?.error, null);
		assert.equal(disposeEntry?.hasServer, true);
		const rpc = await manager.callRpc("dispose.plugin", "ping", { n: 1 }, { method: "POST", path: "/api/plugins/dispose.plugin/rpc/ping", query: { q: "v" } });
		assert.deepEqual(rpc, {
			ok: true,
			data: { pong: true, params: { n: 1 }, path: "/api/plugins/dispose.plugin/rpc/ping", query: { q: "v" } },
		});
		assert.equal(manager.hasStream("dispose.plugin", "ticks"), true);
		assert.equal(manager.hasStream("dispose.plugin", "nope"), false);
		assert.equal((await manager.callRpc("dispose.plugin", "nope", {}, { method: "POST", path: "/", query: {} })).ok, false);

		const defaultEntry = manager.get("default.plugin");
		assert.equal(defaultEntry?.loaded, true);
		assert.deepEqual(await manager.callRpc("default.plugin", "who", undefined, { method: "POST", path: "/", query: {} }), {
			ok: true,
			data: "default.plugin@0.1.0",
		});

		for (const name of ["throws.plugin", "dupe.plugin", "badname.plugin", "noactivate.plugin", "missing.plugin"]) {
			const entry = manager.get(name);
			assert.equal(entry?.enabled, true, name);
			assert.equal(entry?.loaded, false, name);
			assert.ok(entry?.error, name);
		}
		assert.match(String(manager.get("throws.plugin")?.error), /activate failed/);
		assert.match(String(manager.get("dupe.plugin")?.error), /duplicate rpc method/);
		assert.match(String(manager.get("badname.plugin")?.error), /invalid rpc method/);
		assert.match(String(manager.get("noactivate.plugin")?.error), /does not export activate/);
		assert.match(String(manager.get("missing.plugin")?.error), /server facet not found/);
		assert.equal((await manager.callRpc("throws.plugin", "temp", {}, { method: "POST", path: "/", query: {} })).ok, false);

		const tsEntry = manager.get("ts.plugin");
		assert.equal(tsEntry?.loaded, true, tsEntry?.error ?? "");
		assert.deepEqual(await manager.callRpc("ts.plugin", "typed", undefined, { method: "POST", path: "/", query: {} }), { ok: true, data: { ok: true } });

		// stream handler + cleanup exactly once
		const sent: Array<{ event: string; data: unknown }> = [];
		const closeCallbacks: Array<() => void> = [];
		const client: PluginStreamClient = {
			closed: false,
			query: { a: "1" },
			send(event, data) {
				sent.push({ event, data });
			},
			onClose(cb) {
				closeCallbacks.push(cb);
			},
		};
		const opened = await manager.openStream("dispose.plugin", "ticks", client, { method: "GET", path: "/api/plugins/dispose.plugin/events/ticks", query: { a: "1" } });
		assert.equal(opened.ok, true);
		assert.ok(events.includes("stream-open"));
		if (opened.ok) {
			opened.cleanup();
			opened.cleanup();
		}
		assert.equal(events.filter((event) => event === "stream-cleanup").length, 1);

		events.length = 0;
		await manager.stop();
		assert.deepEqual(events, ["dispose-3", "dispose-2", "dispose-1"]);
		assert.equal(manager.list().length, 0);
		assert.equal(manager.hasStream("dispose.plugin", "ticks"), false);
		assert.equal((await manager.callRpc("dispose.plugin", "ping", {}, { method: "POST", path: "/", query: {} })).ok, false);
	} finally {
		await manager.stop();
		delete (globalThis as Record<string, unknown>).__piwebTestEvents;
		removeDir(root);
	}
});

test("duplicate plugin names: first root wins; RPC error isolation", async () => {
	const root = makeTempDir("pi-web-plugins-");
	const rootA = join(root, "a");
	const rootB = join(root, "b");
	const manager = new PluginManager({ log: NOOP_LOGGER, pluginRoots: [rootA, rootB] });
	try {
		writePlugin(join(rootA, "dup"), baseManifest({ name: "dup.plugin", piWeb: { api: 1, server: "server.js" } }), {
			"server.js": `export function activate(ctx) { ctx.rpc.register("which", () => "first"); ctx.rpc.register("boom", () => { throw new Error("kaboom"); }); }\n`,
		});
		writePlugin(join(rootB, "dup"), baseManifest({ name: "dup.plugin", piWeb: { api: 1, server: "server.js" } }), {
			"server.js": `export function activate(ctx) { ctx.rpc.register("which", () => "second"); }\n`,
		});
		await manager.start();
		assert.equal(manager.list().length, 1);
		assert.deepEqual(await manager.callRpc("dup.plugin", "which", {}, { method: "POST", path: "/", query: {} }), { ok: true, data: "first" });
		const failed = await manager.callRpc("dup.plugin", "boom", {}, { method: "POST", path: "/", query: {} });
		assert.deepEqual(failed, { ok: false, status: 500, error: "plugin_error", message: "kaboom" });
		// unknown plugin/method are not_found
		assert.deepEqual(await manager.callRpc("nope", "which", {}, { method: "POST", path: "/", query: {} }), { ok: false, status: 404, error: "not_found" });
		assert.deepEqual(await manager.callRpc("dup.plugin", "missing", {}, { method: "POST", path: "/", query: {} }), { ok: false, status: 404, error: "not_found" });
	} finally {
		await manager.stop();
		removeDir(root);
	}
});

test("stream handler async rejection and cleanup on client close", async () => {
	const root = makeTempDir("pi-web-plugins-");
	const events: string[] = [];
	(globalThis as Record<string, unknown>).__piwebStreamEvents = events;
	const manager = new PluginManager({ log: NOOP_LOGGER, pluginRoots: [root] });
	try {
		writePlugin(join(root, "streams"), baseManifest({ name: "streams.plugin", piWeb: { api: 1, server: "server.js" } }), {
			"server.js": `
const ev = globalThis.__piwebStreamEvents;
export function activate(ctx) {
	ctx.events.stream("ok", async (client) => {
		ev.push("open");
		await Promise.resolve();
		client.send("ready", { query: client.query });
		client.onClose(() => ev.push("onclose"));
		return () => ev.push("cleanup");
	});
	ctx.events.stream("reject", async () => {
		throw new Error("async rejected");
	});
}
`,
		});
		await manager.start();
		let closed = false;
		const closeCallbacks: Array<() => void> = [];
		const sent: Array<{ event: string; data: unknown }> = [];
		const client: PluginStreamClient & { close?: () => void } = {
			get closed() {
				return closed;
			},
			query: { x: "1" },
			send(event, data) {
				sent.push({ event, data });
			},
			onClose(cb) {
				closeCallbacks.push(cb);
			},
		};
		const opened = await manager.openStream("streams.plugin", "ok", client, { method: "GET", path: "/api/plugins/streams.plugin/events/ok", query: { x: "1" } });
		assert.equal(opened.ok, true);
		assert.deepEqual(sent, [{ event: "ready", data: { query: { x: "1" } } }]);
		assert.equal(closeCallbacks.length, 1);
		// simulate disconnect: callback runs (adapter does this in HTTP), cleanup releases handler
		closed = true;
		for (const cb of closeCallbacks) cb();
		if (opened.ok) opened.cleanup();
		assert.deepEqual(events, ["open", "onclose", "cleanup"]);

		const rejected = await manager.openStream("streams.plugin", "reject", { closed: false, query: {}, send() {}, onClose() {} }, {
			method: "GET",
			path: "/api/plugins/streams.plugin/events/reject",
			query: {},
		});
		assert.equal(rejected.ok, false);
		if (!rejected.ok) {
			assert.equal(rejected.status, 500);
			assert.equal(rejected.error, "plugin_error");
			assert.match(String(rejected.message), /async rejected/);
		}
		assert.deepEqual(await manager.openStream("streams.plugin", "missing", { closed: false, query: {}, send() {}, onClose() {} }, { method: "GET", path: "/", query: {} }), {
			ok: false,
			status: 404,
			error: "not_found",
		});
	} finally {
		await manager.stop();
		delete (globalThis as Record<string, unknown>).__piwebStreamEvents;
		removeDir(root);
	}
});

test("web entries: inside plugin dir only, deny manifest/server/symlink escape", async () => {
	const root = makeTempDir("pi-web-plugins-");
	const pluginDir = join(root, "web");
	const secretFile = join(root, "secret.txt");
	writeFile(secretFile, "top secret");
	const manager = new PluginManager({ log: NOOP_LOGGER, pluginRoots: [root] });
	try {
		writePlugin(
			pluginDir,
			baseManifest({ name: "web.plugin", title: "Web", piWeb: { api: 1, server: "server.js", web: "web.js" } }),
			{
				"server.js": "export function activate() {}\n",
				"web.js": "export const x = 1;\n",
				"sub/data.json": '{"ok":true}\n',
				"plugin.json": JSON.stringify(baseManifest({ name: "web.plugin", piWeb: { api: 1, server: "server.js", web: "web.js" } })),
			},
		);
		try {
			symlinkSync(secretFile, join(pluginDir, "link.txt"));
		} catch {
			// symlinks unavailable on this filesystem
		}
		await manager.start();
		assert.equal(manager.get("web.plugin")?.web, "/api/plugins/web.plugin/web/web.js");

		const web = await manager.getWebEntry("web.plugin", "web.js");
		assert.equal(web.ok, true);
		if (web.ok) assert.ok(web.filePath.endsWith("/web.js"));
		const defaultEntry = await manager.getWebEntry("web.plugin", "");
		assert.equal(defaultEntry.ok, true);
		const nested = await manager.getWebEntry("web.plugin", "sub/data.json");
		assert.equal(nested.ok, true);

		for (const rel of ["plugin.json", "server.js", "../secret.txt", "sub/../../secret.txt", "link.txt"]) {
			const result = await manager.getWebEntry("web.plugin", rel);
			assert.equal(result.ok, false, rel);
			if (!result.ok) assert.equal(result.status, 403, rel);
		}
		for (const rel of ["missing.js", "sub", "a/../../outside.txt"]) {
			const result = await manager.getWebEntry("web.plugin", rel);
			assert.equal(result.ok, false, rel);
			if (!result.ok) assert.ok(result.status === 403 || result.status === 404, rel);
		}
		assert.deepEqual(await manager.getWebEntry("nope", "web.js"), { ok: false, status: 404, error: "not_found" });
	} finally {
		await manager.stop();
		removeDir(root);
	}
});

test("multi-plugin extension: pi-web/ plus pi-web/<sub>/ sub-plugins, ids and static routes", async () => {
	const root = makeTempDir("pi-web-plugins-");
	const agentDir = join(root, "agent");
	const manager = new PluginManager({ log: NOOP_LOGGER, agentDir, dataDir: join(root, "data") });
	try {
		// One extension shipping two web plugins: the main `pi-web` dir and a
		// `kanban` subdirectory with its own manifest.
		const mainDir = join(agentDir, "extensions", "pi-panel", "pi-web");
		writePlugin(mainDir, baseManifest({ name: "pi-panel.sidebar", title: "Agents", piWeb: { api: "^1", server: "server.ts", web: "web.js" } }), {
			"server.ts": "export function activate() {}\n",
			"server.test.ts": "export const testOnly = 1;\n",
			"web.js": "export async function activate() {}\n",
		});
		writePlugin(
			join(mainDir, "kanban"),
			baseManifest({ name: "pi-panel.kanban", title: "Kanban", piWeb: { api: "^1", server: "server.ts", web: "web.js" } }),
			{
				"server.ts": "export function activate() {}\n",
				"server.test.ts": "export const testOnly = 1;\n",
				"web.js": "export async function activate() {}\n",
				"assets/board.json": '{"columns":[]}\n',
			},
		);
		// A subdirectory without its own manifest is not a plugin.
		mkdirSync(join(mainDir, "not-a-plugin"), { recursive: true });
		writeFileSync(join(mainDir, "not-a-plugin", "web.js"), "export function activate() {}\n");

		// An extension whose main `pi-web` dir has no manifest still exposes its
		// sub-plugins.
		const subOnly = join(agentDir, "extensions", "pi-tools", "pi-web");
		writePlugin(join(subOnly, "clock"), baseManifest({ name: "pi-tools.clock", title: "Clock", piWeb: { api: "^1", web: "web.js" } }), {
			"web.js": "export async function activate() {}\n",
		});

		await manager.start();

		const names = manager.list().map((entry) => entry.name);
		// Base `pi-web` plugin first, then its sub-plugins (sorted).
		assert.deepEqual(names, ["pi-panel.sidebar", "pi-panel.kanban", "pi-tools.clock"]);
		for (const name of names) {
			const entry = manager.get(name);
			assert.equal(entry?.loaded, true, name);
			assert.equal(entry?.error, null, name);
		}
		// Web entry URLs keep the `<plugin id>/web/<file>` shape for both.
		assert.equal(manager.get("pi-panel.sidebar")?.web, "/api/plugins/pi-panel.sidebar/web/web.js");
		assert.equal(manager.get("pi-panel.kanban")?.web, "/api/plugins/pi-panel.kanban/web/web.js");
		assert.equal(manager.get("pi-tools.clock")?.web, "/api/plugins/pi-tools.clock/web/web.js");

		// Each plugin serves its own web assets (and nested assets of its own dir).
		const sidebarWeb = await manager.getWebEntry("pi-panel.sidebar", "web.js");
		assert.equal(sidebarWeb.ok, true);
		if (sidebarWeb.ok) assert.ok(sidebarWeb.filePath.endsWith("/pi-web/web.js"));
		const kanbanWeb = await manager.getWebEntry("pi-panel.kanban", "web.js");
		assert.equal(kanbanWeb.ok, true);
		if (kanbanWeb.ok) assert.ok(kanbanWeb.filePath.endsWith("/pi-web/kanban/web.js"));
		assert.equal((await manager.getWebEntry("pi-panel.kanban", "assets/board.json")).ok, true);

		// Server sources and test files are never served.
		for (const [plugin, rel] of [
			["pi-panel.sidebar", "server.ts"],
			["pi-panel.sidebar", "server.test.ts"],
			["pi-panel.kanban", "server.ts"],
			["pi-panel.kanban", "server.test.ts"],
		] as const) {
			const result = await manager.getWebEntry(plugin, rel);
			assert.equal(result.ok, false, `${plugin}/${rel}`);
			if (!result.ok) assert.equal(result.status, 403, `${plugin}/${rel}`);
		}

		// The parent plugin cannot serve its sub-plugin's tree (manifests,
		// server facet, or assets); those belong to `pi-panel.kanban` only.
		for (const rel of ["kanban/web.js", "kanban/server.ts", "kanban/plugin.json", "kanban/assets/board.json"]) {
			const result = await manager.getWebEntry("pi-panel.sidebar", rel);
			assert.equal(result.ok, false, rel);
			if (!result.ok) assert.equal(result.status, 403, rel);
		}
		// The sub-plugin cannot walk up into its parent either.
		for (const rel of ["../web.js", "../server.ts", "../plugin.json"]) {
			const result = await manager.getWebEntry("pi-panel.kanban", rel);
			assert.equal(result.ok, false, rel);
			if (!result.ok) assert.equal(result.status, 403, rel);
		}
	} finally {
		await manager.stop();
		removeDir(root);
	}
});

test("isWebAssetPath denies source and test files but allows built assets", () => {
	for (const allowed of ["web.js", "assets/board.json", "img/logo.svg", "web.mjs", "data.txt"]) {
		assert.equal(isWebAssetPath(allowed), true, allowed);
	}
	for (const denied of ["server.ts", "web.tsx", "tree.ts", "server.test.ts", "sub/web.test.tsx", "a.spec.js", "a.test.mjs"]) {
		assert.equal(isWebAssetPath(denied), false, denied);
	}
});
