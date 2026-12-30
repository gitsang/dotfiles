import assert from "node:assert/strict";
import test from "node:test";
import {
	EMPTY_TREE_STATE,
	MAX_COLLAPSED_PROJECTS,
	NO_PROJECT_KEY,
	SIDEBAR_TREE_STORAGE_KEY,
	groupAgentsByProject,
	isProjectCollapsed,
	parseTreeState,
	projectKey,
	projectLabel,
	projectPath,
	readTreeState,
	serializeTreeState,
	subagentDepth,
	subagentRowIndent,
	toggleProjectCollapsed,
	writeTreeState,
	type TreeAgentLike,
	type TreeStorage,
} from "./tree.ts";

class MemoryStorage implements TreeStorage {
	readonly data = new Map<string, string>();
	failWrites = false;
	getItem(key: string): string | null {
		return this.data.has(key) ? this.data.get(key)! : null;
	}
	setItem(key: string, value: string): void {
		if (this.failWrites) throw new Error("QuotaExceededError");
		this.data.set(key, value);
	}
	removeItem(key: string): void {
		if (this.failWrites) throw new Error("QuotaExceededError");
		this.data.delete(key);
	}
}

function agent(agentId: string, extra: Partial<TreeAgentLike> = {}): TreeAgentLike {
	return { agentId, state: "idle", ...extra };
}

test("projectPath / projectKey: cwd first, worktree root second, unknown last", () => {
	assert.equal(projectPath(agent("a", { cwd: "/repo/app" })), "/repo/app");
	assert.equal(projectPath(agent("b", { worktree: { root: "/repo/wt" } })), "/repo/wt");
	// cwd wins over the worktree root when both are present.
	assert.equal(projectPath(agent("c", { cwd: "/repo/app", worktree: { root: "/repo/wt" } })), "/repo/app");
	assert.equal(projectPath(agent("d")), "");
	assert.equal(projectKey(agent("d")), NO_PROJECT_KEY);
	assert.equal(projectKey(agent("a", { cwd: "/repo/app" })), "/repo/app");
});

test("projectLabel: last path segment, trailing slashes and empty paths", () => {
	assert.equal(projectLabel("/home/sang/.pi/agent/extensions/pi-panel"), "pi-panel");
	assert.equal(projectLabel("/repo/app/"), "app");
	assert.equal(projectLabel("/repo/app///"), "app");
	assert.equal(projectLabel("/"), "/");
	assert.equal(projectLabel("pi-panel"), "pi-panel");
	assert.equal(projectLabel(""), "No project");
});

test("groupAgentsByProject: groups by project, keeps group and agent order, counts state", () => {
	const agents: TreeAgentLike[] = [
		agent("a1", { cwd: "/repo/app", state: "gen", subagents: [{}, {}] }),
		agent("b1", { cwd: "/repo/lib" }),
		agent("a2", { cwd: "/repo/app", subagents: [{}] }),
		agent("u1"),
		agent("b2", { worktree: { root: "/repo/lib" }, state: "gen" }),
	];
	const groups = groupAgentsByProject(agents);
	assert.deepEqual(groups.map((group) => group.key), ["/repo/app", "/repo/lib", NO_PROJECT_KEY]);
	assert.deepEqual(groups[0]!.agents.map((entry) => entry.agentId), ["a1", "a2"]);
	assert.equal(groups[0]!.label, "app");
	assert.equal(groups[0]!.running, 1);
	assert.equal(groups[0]!.subagents, 3);
	// A worktree root matching another agent's cwd joins the same project.
	assert.deepEqual(groups[1]!.agents.map((entry) => entry.agentId), ["b1", "b2"]);
	assert.equal(groups[1]!.running, 1);
	assert.equal(groups[2]!.label, "No project");
	assert.equal(groups[2]!.path, "");
	assert.deepEqual(groupAgentsByProject([]), []);
});

test("toggleProjectCollapsed: default expanded, toggles both ways, keeps recency order", () => {
	let state = EMPTY_TREE_STATE;
	assert.equal(isProjectCollapsed(state, "/repo/app"), false);

	state = toggleProjectCollapsed(state, "/repo/app");
	assert.deepEqual(state.collapsedProjects, ["/repo/app"]);
	assert.equal(isProjectCollapsed(state, "/repo/app"), true);
	assert.equal(isProjectCollapsed(state, "/repo/lib"), false);

	state = toggleProjectCollapsed(state, "/repo/lib");
	assert.deepEqual(state.collapsedProjects, ["/repo/app", "/repo/lib"]);

	// Un-collapsing and collapsing again moves the key to the most-recent end.
	state = toggleProjectCollapsed(state, "/repo/app");
	assert.deepEqual(state.collapsedProjects, ["/repo/lib"]);
	state = toggleProjectCollapsed(state, "/repo/app");
	assert.deepEqual(state.collapsedProjects, ["/repo/lib", "/repo/app"]);

	state = toggleProjectCollapsed(state, "/repo/lib");
	assert.deepEqual(state.collapsedProjects, ["/repo/app"]);
	state = toggleProjectCollapsed(state, "/repo/app");
	assert.deepEqual(state.collapsedProjects, []);
	// Empty / broken keys are a no-op.
	assert.equal(toggleProjectCollapsed(state, ""), state);
});

test("parseTreeState: corrupt or foreign values read as empty, duplicates and junk dropped", () => {
	assert.deepEqual(parseTreeState(null), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState(""), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState("{oops"), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState("[]"), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState('{"collapsedProjects":"/repo/app"}'), EMPTY_TREE_STATE);
	assert.deepEqual(parseTreeState('{"collapsedProjects":[1,"",null,"/repo/app","/repo/app"]}'), {
		collapsedProjects: ["/repo/app"],
	});
	// A legacy / unknown shape is ignored rather than trusted.
	assert.deepEqual(parseTreeState('{"projects":{"a":true}}'), EMPTY_TREE_STATE);
	// The stored list never grows past the cap (oldest entries are dropped).
	const many = Array.from({ length: MAX_COLLAPSED_PROJECTS + 5 }, (_, index) => `/repo/p${index}`);
	const parsed = parseTreeState(JSON.stringify({ collapsedProjects: many }));
	assert.equal(parsed.collapsedProjects.length, MAX_COLLAPSED_PROJECTS);
	assert.equal(parsed.collapsedProjects[0], "/repo/p5");
	assert.equal(parsed.collapsedProjects.at(-1), `/repo/p${MAX_COLLAPSED_PROJECTS + 4}`);
});

test("serializeTreeState / readTreeState / writeTreeState round-trip through storage", () => {
	const storage = new MemoryStorage();
	assert.deepEqual(readTreeState(storage), EMPTY_TREE_STATE);
	assert.deepEqual(readTreeState(null), EMPTY_TREE_STATE);

	let state = toggleProjectCollapsed(EMPTY_TREE_STATE, "/repo/app");
	writeTreeState(state, storage);
	assert.equal(storage.getItem(SIDEBAR_TREE_STORAGE_KEY), serializeTreeState(state));
	assert.deepEqual(readTreeState(storage), state);

	// Nothing collapsed -> the key is removed again instead of storing an empty list.
	state = toggleProjectCollapsed(state, "/repo/app");
	writeTreeState(state, storage);
	assert.equal(storage.getItem(SIDEBAR_TREE_STORAGE_KEY), null);
	assert.deepEqual(readTreeState(storage), EMPTY_TREE_STATE);

	// Failing storage degrades quietly.
	const failing = new MemoryStorage();
	failing.failWrites = true;
	assert.doesNotThrow(() => writeTreeState(toggleProjectCollapsed(EMPTY_TREE_STATE, "/repo/app"), failing));
	assert.deepEqual(readTreeState(failing), EMPTY_TREE_STATE);
	writeTreeState(EMPTY_TREE_STATE, null);
});

test("subagentDepth / subagentRowIndent: depth 1 is the base row, deeper levels indent", () => {
	assert.equal(subagentDepth(1), 1);
	assert.equal(subagentDepth(2), 2);
	assert.equal(subagentDepth(2.9), 2);
	assert.equal(subagentDepth(undefined), 1);
	assert.equal(subagentDepth(0), 1);
	assert.equal(subagentDepth(-1), 1);
	assert.equal(subagentDepth(Number.NaN), 1);
	assert.equal(subagentRowIndent(1), 3);
	assert.equal(subagentRowIndent(2), 13);
	assert.equal(subagentRowIndent(undefined), 3);
});
