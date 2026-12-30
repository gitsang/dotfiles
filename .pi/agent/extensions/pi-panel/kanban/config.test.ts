import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test, { after } from "node:test";
import {
	EXTENSION_DIR,
	KANBAN_CONFIG_DEFAULTS,
	kanbanConfigFiles,
	loadKanbanConfig,
	mergeKanbanConfig,
	normalizeRawKanbanConfig,
	readProjectKanbanHint,
	resolveKanbanConfig,
} from "./config.ts";
import { KANBAN_DIR_ENV, resolveKanbanDir } from "./io.ts";

const tempDirs: string[] = [];

function makeDir(prefix = "pi-kanban-config-"): string {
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

function writeJson(path: string, value: unknown): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, JSON.stringify(value, null, 2));
}

test("KANBAN_CONFIG_DEFAULTS enables kanban, auto-registration and the default directory", () => {
	assert.equal(KANBAN_CONFIG_DEFAULTS.enabled, true);
	assert.equal(KANBAN_CONFIG_DEFAULTS.autoRegisterProjects, true);
	assert.equal(KANBAN_CONFIG_DEFAULTS.directory, "");
	const resolved = resolveKanbanConfig({});
	assert.equal(resolved.enabled, true);
	assert.equal(resolved.autoRegisterProjects, true);
	assert.equal(resolved.directory, resolveKanbanDir());
});

test("resolveKanbanConfig honours an explicit directory and falls back on garbage", () => {
	const dir = makeDir();
	withEnv({ [KANBAN_DIR_ENV]: undefined }, () => {
		const explicit = resolveKanbanConfig({ kanban: { directory: dir } });
		assert.equal(explicit.directory, resolve(dir));
		assert.equal(resolveKanbanConfig({ kanban: { directory: "  " } }).directory, resolveKanbanDir());
		const relative = resolveKanbanConfig({ kanban: { directory: "relative/dir" } });
		assert.equal(relative.directory, resolve("relative/dir"));
	});

	for (const bad of [null, undefined, "x", 42, [], { kanban: "x" }, { kanban: 7 }, { kanban: [] }]) {
		const resolved = resolveKanbanConfig(bad as never);
		assert.equal(resolved.enabled, true);
		assert.equal(resolved.autoRegisterProjects, true);
		assert.equal(resolved.directory, resolveKanbanDir());
	}
	const garbage = resolveKanbanConfig({
		kanban: {
			enabled: "yes",
			autoRegisterProjects: 1,
			directory: 42,
			unknownField: true,
		},
	});
	assert.equal(garbage.enabled, true);
	assert.equal(garbage.autoRegisterProjects, true);
	assert.equal(garbage.directory, resolveKanbanDir());

	const off = resolveKanbanConfig({ kanban: { enabled: false, autoRegisterProjects: false } });
	assert.equal(off.enabled, false);
	assert.equal(off.autoRegisterProjects, false);
});

test("normalizeRawKanbanConfig keeps only the recognised keys", () => {
	assert.equal(normalizeRawKanbanConfig(null), undefined);
	assert.equal(normalizeRawKanbanConfig("x"), undefined);
	assert.equal(normalizeRawKanbanConfig({ unexpected: 1 }), undefined);
	assert.deepEqual(
		normalizeRawKanbanConfig({
			enabled: false,
			directory: "/data/kanban",
			autoRegisterProjects: false,
			id: "  My Board  ",
			name: "My Board",
			extra: "dropped",
			width: 3,
		}),
		{
			enabled: false,
			directory: "/data/kanban",
			autoRegisterProjects: false,
			id: "My Board",
			name: "My Board",
		},
	);
	assert.deepEqual(normalizeRawKanbanConfig({ enabled: "no", directory: 42 }), undefined);
});

test("mergeKanbanConfig lets the later layer win field by field", () => {
	assert.equal(mergeKanbanConfig(undefined, undefined), undefined);
	assert.deepEqual(mergeKanbanConfig(undefined, { enabled: false }), { enabled: false });
	assert.deepEqual(mergeKanbanConfig({ enabled: false }, undefined), { enabled: false });
	assert.deepEqual(
		mergeKanbanConfig({ enabled: false, directory: "/a" }, { directory: "/b" }),
		{ enabled: false, directory: "/b" },
	);
});

test("loadKanbanConfig merges the four layers: defaults < agent < extension < trusted project", () => {
	const root = makeDir();
	const agentDir = join(root, "agent");
	const extensionDir = join(root, "extension");
	const projectDir = join(root, "project");
	writeJson(join(agentDir, "pi-panel.json"), {
		enabled: true,
		kanban: { enabled: false, directory: "/from-agent" },
	});
	writeJson(join(extensionDir, "config.json"), {
		kanban: { directory: "/from-extension" },
	});
	writeJson(join(projectDir, ".pi", "pi-panel.json"), {
		kanban: { autoRegisterProjects: false, id: "my-board", name: "My Board" },
	});

	// without trust the project layer is ignored
	const untrusted = loadKanbanConfig({ cwd: projectDir, agentDir, extensionDir });
	assert.equal(untrusted.enabled, false);
	assert.equal(untrusted.directory, resolve("/from-extension"));
	assert.equal(untrusted.autoRegisterProjects, true);

	const trusted = loadKanbanConfig({ cwd: projectDir, isProjectTrusted: true, agentDir, extensionDir });
	assert.equal(trusted.enabled, false, "the agent layer still applies");
	assert.equal(trusted.directory, resolve("/from-extension"), "the extension layer overrides the agent one");
	assert.equal(trusted.autoRegisterProjects, false, "the trusted project layer overrides the default");

	// a missing or broken file is simply skipped
	const empty = join(root, "empty");
	mkdirSync(empty, { recursive: true });
	const defaults = loadKanbanConfig({ cwd: empty, agentDir: empty, extensionDir: empty });
	assert.equal(defaults.enabled, true);
	assert.equal(defaults.autoRegisterProjects, true);
	assert.equal(defaults.directory, resolveKanbanDir());

	const broken = join(root, "broken");
	mkdirSync(broken, { recursive: true });
	writeFileSync(join(broken, "pi-panel.json"), "{ not json");
	assert.equal(
		loadKanbanConfig({ agentDir: broken, extensionDir: broken, cwd: broken }).enabled,
		true,
	);
});

test("kanbanConfigFiles lists the layers lowest priority first", () => {
	const root = makeDir();
	const files = kanbanConfigFiles({
		cwd: root,
		isProjectTrusted: true,
		agentDir: "/agent",
		extensionDir: "/ext",
	});
	assert.deepEqual(files, [
		join("/agent", "pi-panel.json"),
		join("/ext", "config.json"),
		join(root, ".pi", "pi-panel.json"),
	]);
	assert.equal(
		kanbanConfigFiles({ cwd: root, agentDir: "/agent", extensionDir: "/ext" }).length,
		2,
	);
});

test("readProjectKanbanHint reads only id and name, slugging the id", () => {
	const root = makeDir();
	assert.equal(readProjectKanbanHint(root), undefined);

	const projectDir = join(root, "p1");
	writeJson(join(projectDir, ".pi", "pi-panel.json"), {
		kanban: { id: "My Board", name: "My Board", enabled: false },
	});
	assert.deepEqual(readProjectKanbanHint(projectDir), { id: "my-board", name: "My Board" });

	const nameOnly = join(root, "p2");
	writeJson(join(nameOnly, ".pi", "pi-panel.json"), { kanban: { name: "Only Name" } });
	assert.deepEqual(readProjectKanbanHint(nameOnly), { name: "Only Name" });

	const noHint = join(root, "p3");
	writeJson(join(noHint, ".pi", "pi-panel.json"), { enabled: true, sidebar: { width: 40 } });
	assert.equal(readProjectKanbanHint(noHint), undefined);

	const broken = join(root, "p4");
	mkdirSync(join(broken, ".pi"), { recursive: true });
	writeFileSync(join(broken, ".pi", "pi-panel.json"), "not json at all");
	assert.equal(readProjectKanbanHint(broken), undefined);
});

test("the shipped extension config documents the kanban defaults", () => {
	const config = JSON.parse(readFileSync(join(EXTENSION_DIR, "config.json"), "utf8"));
	assert.deepEqual(config.kanban, { enabled: true, directory: "", autoRegisterProjects: true });
	const example = JSON.parse(readFileSync(join(EXTENSION_DIR, "config.example.json"), "utf8"));
	assert.deepEqual(example.kanban, { enabled: true, directory: "", autoRegisterProjects: true });
	assert.match(String(example._comment), /kanban/);
	// the shipped file resolves to the same defaults the resolver reports
	const resolved = loadKanbanConfig({ agentDir: join(EXTENSION_DIR, "..", "nonexistent-agent") });
	assert.equal(resolved.enabled, true);
	assert.equal(resolved.autoRegisterProjects, true);
	assert.equal(resolved.directory, resolveKanbanDir());
});
