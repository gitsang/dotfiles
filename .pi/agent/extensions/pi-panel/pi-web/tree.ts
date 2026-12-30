/**
 * Sidebar tree model for the pi-web facet: the flat agent list grouped into
 * projects (agent.cwd, falling back to its worktree root) plus the client-side
 * fold state of the project level.
 *
 * Only the project fold lives here: the subagent fold stays on the shared
 * pi-panel `toggle` RPC (`collapsed` in the frame) so the browser and the tmux
 * sidebar agree on it. Project folds are browser-only (`pi-web.sidebarTree`),
 * keyed by project path, default expanded, and capped so the entry cannot grow
 * without bound.
 *
 * Pure module (no DOM / React imports) so `node --test` can run it.
 */

export const SIDEBAR_TREE_STORAGE_KEY = "pi-web.sidebarTree";
/** Key of the group holding agents without a cwd / worktree root. */
export const NO_PROJECT_KEY = "<no-project>";
/** Max project fold keys remembered (oldest are dropped first). */
export const MAX_COLLAPSED_PROJECTS = 200;

export interface TreeAgentLike {
	agentId: string;
	state?: string;
	cwd?: string;
	worktree?: { root?: string };
	subagents?: unknown[];
}

export interface ProjectGroup<T extends TreeAgentLike = TreeAgentLike> {
	/** Stable group key: the project path, or `NO_PROJECT_KEY`. */
	key: string;
	/** Full project path ("" for the unknown group). */
	path: string;
	/** Display name (last path segment, or "No project"). */
	label: string;
	agents: T[];
	/** Agents in this project that are currently generating. */
	running: number;
	/** Subagent rows across the project's agents. */
	subagents: number;
}

export interface SidebarTreeState {
	/** Project keys whose agent list is collapsed (absent = expanded). */
	collapsedProjects: string[];
}

export interface TreeStorage {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export const EMPTY_TREE_STATE: SidebarTreeState = { collapsedProjects: [] };

/** Project path of an agent: its cwd, else its worktree root, else "". */
export function projectPath(agent: TreeAgentLike): string {
	if (typeof agent.cwd === "string" && agent.cwd.length > 0) return agent.cwd;
	const root = agent.worktree?.root;
	if (typeof root === "string" && root.length > 0) return root;
	return "";
}

/** Group key of an agent's project. */
export function projectKey(agent: TreeAgentLike): string {
	const path = projectPath(agent);
	return path.length > 0 ? path : NO_PROJECT_KEY;
}

/** Last path segment of a project path ("No project" when there is none). */
export function projectLabel(path: string): string {
	if (typeof path !== "string" || path.length === 0) return "No project";
	const trimmed = path.replace(/[\\/]+$/, "");
	if (trimmed.length === 0) return path;
	const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
	return cut >= 0 ? trimmed.slice(cut + 1) || trimmed : trimmed;
}

/**
 * Group agents into projects, keeping the incoming order both across groups
 * (first appearance wins) and inside them, so the frame's own recency/state
 * order is never disturbed.
 */
export function groupAgentsByProject<T extends TreeAgentLike>(agents: readonly T[]): ProjectGroup<T>[] {
	const groups = new Map<string, ProjectGroup<T>>();
	for (const agent of agents) {
		const path = projectPath(agent);
		const key = path.length > 0 ? path : NO_PROJECT_KEY;
		let group = groups.get(key);
		if (group === undefined) {
			group = { key, path, label: projectLabel(path), agents: [], running: 0, subagents: 0 };
			groups.set(key, group);
		}
		group.agents.push(agent);
		if (agent.state === "gen") group.running += 1;
		if (Array.isArray(agent.subagents)) group.subagents += agent.subagents.length;
	}
	return [...groups.values()];
}

function cleanCollapsed(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	const kept: string[] = [];
	for (const entry of value) {
		if (typeof entry !== "string" || entry.length === 0 || seen.has(entry)) continue;
		seen.add(entry);
		kept.push(entry);
	}
	// Keep the most recent entries when the list somehow grew past the cap.
	return kept.slice(Math.max(0, kept.length - MAX_COLLAPSED_PROJECTS));
}

/** Parse a stored `pi-web.sidebarTree` value; anything unusable reads as empty. */
export function parseTreeState(raw: string | null | undefined): SidebarTreeState {
	if (typeof raw !== "string" || raw.trim() === "") return EMPTY_TREE_STATE;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return EMPTY_TREE_STATE;
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return EMPTY_TREE_STATE;
	const record = parsed as Record<string, unknown>;
	const collapsed = cleanCollapsed(record.collapsedProjects);
	return collapsed.length > 0 ? { collapsedProjects: collapsed } : EMPTY_TREE_STATE;
}

export function serializeTreeState(state: SidebarTreeState): string {
	const collapsed = cleanCollapsed(state.collapsedProjects);
	return JSON.stringify({ collapsedProjects: collapsed });
}

export function isProjectCollapsed(state: SidebarTreeState, key: string): boolean {
	return state.collapsedProjects.includes(key);
}

/** Flip one project's fold; the flipped key moves to the end (most recent). */
export function toggleProjectCollapsed(state: SidebarTreeState, key: string): SidebarTreeState {
	if (typeof key !== "string" || key.length === 0) return state;
	const open = state.collapsedProjects.includes(key);
	const rest = state.collapsedProjects.filter((entry) => entry !== key);
	return { collapsedProjects: open ? rest : [...rest, key] };
}

/** Read the stored tree state (empty when storage is missing / disabled). */
export function readTreeState(storage: TreeStorage | null | undefined): SidebarTreeState {
	if (!storage) return EMPTY_TREE_STATE;
	try {
		return parseTreeState(storage.getItem(SIDEBAR_TREE_STORAGE_KEY));
	} catch {
		return EMPTY_TREE_STATE;
	}
}

/** Persist the tree state; "nothing collapsed" removes the key again. */
export function writeTreeState(state: SidebarTreeState, storage: TreeStorage | null | undefined): void {
	if (!storage) return;
	const collapsed = cleanCollapsed(state.collapsedProjects);
	try {
		if (collapsed.length === 0) storage.removeItem(SIDEBAR_TREE_STORAGE_KEY);
		else storage.setItem(SIDEBAR_TREE_STORAGE_KEY, JSON.stringify({ collapsedProjects: collapsed }));
	} catch {
		// Quota / disabled storage: the in-memory state still applies for this tab.
	}
}

/** 1-based nesting level of a subagent row (pi-status publishes 1 = direct child). */
export function subagentDepth(depth: number | undefined): number {
	return typeof depth === "number" && Number.isFinite(depth) && depth >= 1 ? Math.trunc(depth) : 1;
}

/** Left padding (px) of a subagent row at a given nesting level. */
export function subagentRowIndent(depth: number | undefined): number {
	return 3 + (subagentDepth(depth) - 1) * 10;
}

/** Guarded `localStorage` accessor (`null` when storage is unavailable). */
export function treeStorage(): TreeStorage | null {
	try {
		const candidate = (globalThis as { localStorage?: TreeStorage }).localStorage;
		if (candidate && typeof candidate.getItem === "function") return candidate;
	} catch {
		// Private mode / disabled storage: the fold state stays in memory.
	}
	return null;
}
