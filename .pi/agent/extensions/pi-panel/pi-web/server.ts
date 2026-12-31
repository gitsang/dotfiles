/**
 * pi-panel.sidebar — pi-web plugin server facet.
 *
 * Runs trusted inside the pi-web daemon. Reads the pi-status store and emits a
 * structured, browser-friendly agent frame over SSE. Records are scoped by
 * default to the most recently active tmux server — the same scope the tmux
 * sidebar daemon uses — so the web header count matches the TUI sidebar. Pass
 * `?scope=all` to stream every live store record (all tmux servers + tmux-less
 * processes). When the store has no tmux records at all, auto scope falls back
 * to every record.
 *
 * The card model comes from pi-status's `renderWebCard()` (stored as
 * `card.web` by pi-panel's agent-side publisher). Legacy records that only
 * carry terminal `card.lines` get a small fallback model built from the
 * structured record fields, so the browser never has to parse ANSI text.
 *
 * The collapsed-agent set is shared with the tmux sidebar through the same
 * `<storeDir>/sidebar-ui.json` file via `createSidebarUiState` (lock-protected
 * read-modify-write), so toggles made in the browser and in tmux agree.
 *
 * Registers:
 *   RPC    `toggle`  { agentId } -> { collapsed: string[] }
 *   Stream `frames`  ?scope=auto|all -> `event: frame`, payload:
 *     { seq, scope, storeRecordCount, totalAgents, genCount, waitingCount, collapsed, agents }
 *
 * No tmux calls and no child processes are ever spawned here.
 */
import { closeSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RENDER_STATE_PRIORITY, effectiveRecordState, type RenderState } from "../../pi-status/aggregate.ts";
import {
	StatusStore,
	defaultStatusStoreDirectory,
	type AgentUsage,
	type ContextUsage,
	type ProcessStatusRecord,
	type SubagentSnapshot,
	type TmuxLocation,
	type WorktreeInfo,
} from "../../pi-status/store.ts";
import { isWebCard, WEB_CARD_VERSION, type WebCard, type WebCardItem, type WebCardLine } from "../../pi-status/web-card.ts";
import { collapsedSetFromState, createSidebarUiState } from "../sidebar-state.ts";
import type { SidebarUiState, SidebarUiStateHandle } from "../sidebar-state.ts";

// ---------------------------------------------------------------------------
// Host contract types (structural; no host package imports)
// ---------------------------------------------------------------------------

interface PluginLogger {
	debug(message: string, detail?: unknown): void;
	info(message: string, detail?: unknown): void;
	warn(message: string, detail?: unknown): void;
	error(message: string, detail?: unknown): void;
}

interface PluginRequest {
	method: string;
	path: string;
	query: Record<string, string>;
}

interface PluginStreamClient {
	readonly closed: boolean;
	readonly query: Record<string, string>;
	send(event: string, data: unknown): void;
	onClose(callback: () => void): void;
}

type PluginStreamHandler = (
	client: PluginStreamClient,
	req: PluginRequest,
) => void | (() => void) | Promise<void | (() => void)>;

interface PluginServerContext {
	readonly name: string;
	readonly version: string;
	log: PluginLogger;
	rpc: {
		register(
			method: string,
			handler: (params: unknown, req: PluginRequest) => unknown | Promise<unknown>,
		): () => void;
	};
	events: {
		stream(name: string, handler: PluginStreamHandler): () => void;
	};
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Coalesce bursts of store/state watch events into one send pass. */
const WAKE_DEBOUNCE_MS = 10;

const PLUGIN_DIR = dirname(fileURLToPath(import.meta.url));
/** Extension directory: `<agentDir>/extensions/pi-panel` (parent of `pi-web/`). */
const PANEL_DIR = resolve(PLUGIN_DIR, "..");

// Tokyo Night palette (same RGB values pi-status uses for terminal colours).
const P = {
	fg: "194;202;245",
	fgDark: "169;177;214",
	comment: "86;95;137",
	blue: "122;162;247",
	cyan: "125;207;255",
	blue5: "137;221;255",
	magenta: "187;154;247",
	purple: "157;124;216",
	orange: "255;158;100",
	yellow: "224;175;104",
	green: "158;206;106",
	green1: "115;218;202",
	red: "247;118;142",
} as const;

// ---------------------------------------------------------------------------
// Config resolution (store.directory)
// ---------------------------------------------------------------------------

/** Same rule as pi's getAgentDir(): $PI_CODING_AGENT_DIR, else ~/.pi/agent. */
function agentDirPath(): string {
	const env = process.env.PI_CODING_AGENT_DIR;
	if (typeof env === "string" && env.length > 0) {
		return env.startsWith("~/") ? join(homedir(), env.slice(2)) : env;
	}
	return join(homedir(), ".pi", "agent");
}

function readJsonObject(path: string): Record<string, unknown> | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
		if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// missing or invalid JSON: ignored
	}
	return null;
}

/**
 * Store directory from the same config layers pi-panel uses, minus the
 * project layer (the daemon has no project cwd): global
 * `~/.pi/agent/pi-panel.json` then the extension's own `../config.json`.
 * `store.directory` empty/unset falls back to `defaultStatusStoreDirectory()`.
 */
export function resolveStoreDirectory(): string {
	let directory = "";
	for (const path of [
		join(agentDirPath(), "pi-panel.json"),
		join(PANEL_DIR, "config.json"),
	]) {
		const config = readJsonObject(path);
		const store = config?.store;
		if (typeof store !== "object" || store === null || Array.isArray(store)) continue;
		const candidate = (store as Record<string, unknown>).directory;
		if (typeof candidate === "string" && candidate.length > 0) directory = candidate;
	}
	return directory.length > 0 ? directory : defaultStatusStoreDirectory();
}

// ---------------------------------------------------------------------------
// Scope + frame building
// ---------------------------------------------------------------------------

export type FrameScopeMode = "auto" | "all";

export interface FrameScope {
	mode: FrameScopeMode;
	/** true when records were filtered to one tmux server */
	tmuxScoped: boolean;
	serverId: string | null;
	/** true when the store contains at least one tmux-located record */
	hasTmux: boolean;
}

export interface WebSubagent extends SubagentSnapshot {
	/** child session uuid parsed from `sessionFile`; the host selects sessions by id */
	sessionId?: string;
}

export interface WebAgent {
	agentId: string;
	pid: number;
	sessionId: string;
	state: ProcessStatusRecord["state"];
	/**
	 * State to draw, normalized on the server (`effectiveRecordState`): `gen`
	 * while the agent generates, `waiting` while it only waits on its subagents,
	 * else the primary state. Clients that predate this field fall back to
	 * `state`, which is exactly what they showed before.
	 */
	renderState: RenderState;
	updatedAt: number;
	lastDoneAt?: number;
	title?: string;
	cwd?: string;
	worktree?: WorktreeInfo;
	tmux?: TmuxLocation;
	subagents?: WebSubagent[];
	usage?: AgentUsage;
	context?: ContextUsage;
	card: WebCard;
}

export interface FrameContent {
	scope: FrameScope;
	storeRecordCount: number;
	totalAgents: number;
	genCount: number;
	/** Agents whose effective state is `waiting` (never counted in `genCount`). */
	waitingCount: number;
	collapsed: string[];
	agents: WebAgent[];
}

function parseScope(raw: unknown): FrameScopeMode {
	return typeof raw === "string" && raw.trim().toLowerCase() === "all" ? "all" : "auto";
}

function recordSessionKey(record: ProcessStatusRecord): string {
	const sessionId = record.sessionId ?? "";
	return sessionId.length > 0 ? sessionId : String(record.pid);
}

function sortTime(record: ProcessStatusRecord): number {
	if (typeof record.lastDoneAt === "number" && Number.isFinite(record.lastDoneAt)) {
		return record.lastDoneAt;
	}
	return record.state === "gen" ? 0 : record.updatedAt;
}

// Same ranking as the tmux sidebar (`gen < waiting < done < idle`), applied to
// the effective (rendered) state of each record.
const STATE_PRIORITY = RENDER_STATE_PRIORITY;

function sortAgents(records: ProcessStatusRecord[]): ProcessStatusRecord[] {
	return records.slice().sort((a, b) => {
		const byTime = sortTime(b) - sortTime(a);
		if (byTime !== 0) return byTime;
		const byState =
			STATE_PRIORITY[effectiveRecordState(a)] - STATE_PRIORITY[effectiveRecordState(b)];
		if (byState !== 0) return byState;
		return a.pid - b.pid;
	});
}

/**
 * Auto scope = records of the tmux server with the most recently updated
 * record (the same server a tmux sidebar daemon scopes to). Falls back to all
 * records when no record carries a tmux location.
 */
function selectScopedRecords(
	records: ProcessStatusRecord[],
	mode: FrameScopeMode,
): { records: ProcessStatusRecord[]; scope: FrameScope } {
	const hasTmux = records.some((record) => record.tmux !== undefined);
	if (mode === "all") {
		return { records, scope: { mode: "all", tmuxScoped: false, serverId: null, hasTmux } };
	}
	const withTmux = records.filter((record) => record.tmux !== undefined);
	if (withTmux.length === 0) {
		return { records, scope: { mode: "auto", tmuxScoped: false, serverId: null, hasTmux: false } };
	}
	const lastActivity = new Map<string, number>();
	for (const record of withTmux) {
		const serverId = record.tmux!.serverId;
		const time = Math.max(record.updatedAt ?? 0, record.lastDoneAt ?? 0);
		const previous = lastActivity.get(serverId);
		if (previous === undefined || time > previous) lastActivity.set(serverId, time);
	}
	let activeServer: string | null = null;
	let activeTime = -Infinity;
	for (const [serverId, time] of lastActivity) {
		if (time > activeTime || (time === activeTime && (activeServer === null || serverId < activeServer))) {
			activeServer = serverId;
			activeTime = time;
		}
	}
	if (activeServer === null) {
		return { records, scope: { mode: "auto", tmuxScoped: false, serverId: null, hasTmux } };
	}
	const scoped = withTmux.filter((record) => record.tmux!.serverId === activeServer);
	return { records: scoped, scope: { mode: "auto", tmuxScoped: true, serverId: activeServer, hasTmux } };
}

function formatTokens(n: number): string {
	if (!Number.isFinite(n) || n <= 0) return "0";
	if (n < 1000) return String(Math.round(n));
	if (n < 1_000_000) {
		const thousands = (n / 1000).toFixed(1);
		return thousands === "1000.0" ? "1M" : `${thousands.replace(/\.0$/, "")}k`;
	}
	const millions = (n / 1_000_000).toFixed(1);
	return `${millions.replace(/\.0$/, "")}M`;
}

function contextColor(percent: number): string {
	if (!Number.isFinite(percent)) return P.green;
	if (percent >= 80) return P.red;
	if (percent >= 50) return P.yellow;
	return P.green;
}

function fallbackItem(
	key: string,
	source: string,
	text: string,
	color: string,
	extra: Partial<WebCardItem> = {},
): WebCardItem {
	return {
		key,
		source,
		text,
		color,
		group: 0,
		priority: 50,
		...extra,
	};
}

/**
 * Build a small semantic card for legacy records whose writer predates
 * `card.web`. Uses record fields only (no terminal parsing, no Nerd Fonts).
 */
function fallbackWebCard(record: ProcessStatusRecord): WebCard {
	const lines: WebCardLine[] = [];
	const left: WebCardItem[] = [];
	const right: WebCardItem[] = [];
	if (record.cwd) {
		left.push(fallbackItem("cwd", "session.cwd", record.cwd, P.fg, {
			priority: 100,
			truncate: "start",
		}));
	}
	if (record.worktree?.branch) {
		right.push(fallbackItem("branch", "footer.branch", record.worktree.branch, P.green, {
			priority: 60,
		}));
	}
	if (left.length > 0 || right.length > 0) {
		const line: WebCardLine = {};
		if (left.length > 0) line.left = left;
		if (right.length > 0) line.right = right;
		lines.push(line);
	}
	const usage = record.usage;
	if (usage) {
		const items: WebCardItem[] = [
			fallbackItem("tokIn", "usage.input", formatTokens(usage.input), P.cyan, {
				priority: 100,
			}),
			fallbackItem("tokOut", "usage.output", formatTokens(usage.output), P.green1, {
				priority: 95,
			}),
		];
		if (usage.cacheRead > 0) {
			items.push(fallbackItem("cacheR", "usage.cacheRead", formatTokens(usage.cacheRead), P.blue5, {
				priority: 50,
			}));
		}
		items.push(fallbackItem("cost", "usage.cost", `$${usage.cost.toFixed(3)}`, P.orange, {
			priority: 70,
		}));
		lines.push({ left: items });
	}
	const context = record.context;
	if (context) {
		const pct = context.percent;
		const color = contextColor(pct);
		const cells = 8;
		const filled = Math.max(0, Math.min(cells, Math.round((Math.max(0, Math.min(100, pct)) / 100) * cells)));
		const bar = fallbackItem("ctxBar", "ctx.bar", `[${"█".repeat(filled)}${"░".repeat(cells - filled)}]`, color, {
			priority: 60,
			bar: { percent: pct, cells },
		});
		const pctItem = fallbackItem("ctxPct", "ctx.percent", `${Math.round(pct)}%`, color, {
			priority: 95,
		});
		const nums = fallbackItem(
			"ctxNums",
			"ctx.nums",
			`${formatTokens(context.tokens)}/${formatTokens(context.window)}`,
			P.fgDark,
			{ priority: 40 },
		);
		lines.push({ left: [bar, pctItem], right: [nums] });
	}
	return { version: WEB_CARD_VERSION, lines };
}

function cardToWeb(record: ProcessStatusRecord): WebCard {
	const web = record.card?.web;
	if (web !== undefined && isWebCard(web) && web.lines.length > 0) return web;
	return fallbackWebCard(record);
}

// ---------------------------------------------------------------------------
// Subagent session resolution
// ---------------------------------------------------------------------------

/** `customType` pi-subagents appends to the parent session for each finished agent. */
const AGENT_RECORD_CUSTOM_TYPE = "subagents:record";
/** How long a failed parent-session lookup is trusted before scanning again. */
const PARENT_LOOKUP_TTL_MS = 30_000;

/** parent sessions root: `PI_WEB_SESSION_DIR` / `PI_CODING_AGENT_SESSION_DIR` / `<agentDir>/sessions`. */
function sessionsRootPath(): string {
	const explicit = process.env.PI_WEB_SESSION_DIR?.trim() || process.env.PI_CODING_AGENT_SESSION_DIR?.trim();
	if (explicit) return resolve(explicit);
	return join(agentDirPath(), "sessions");
}

/** `<sessionsRoot>|<parentSessionId>` → parent session file (`null`: not found, re-checked after the TTL). */
const parentSessionFileCache = new Map<string, { path: string | null; checkedAt: number }>();
/** parent session file path → `id → sessionFile`, invalidated by mtime + size. */
const agentRecordSessionCache = new Map<string, { mtimeMs: number; size: number; sessions: Map<string, string> }>();

/**
 * Child session uuid of a subagent session file, or `undefined` when it cannot
 * be determined. `<timestamp>_<uuid>.jsonl` basenames are parsed directly; any
 * other `.jsonl` (e.g. npm:pi-subagents `run-0/session.jsonl` children) falls
 * back to reading the file's session header. Header ids are immutable, so a
 * resolved id is cached per path; a miss is NOT cached because the header line
 * may simply not be flushed yet when a freshly started child is first probed.
 */
const sessionHeaderIdCache = new Map<string, string>();
/** Upper bound for `sessionHeaderIdCache` (header ids are only cached on a hit). */
const MAX_SESSION_HEADER_IDS = 2048;

export function sessionIdFromSessionFile(sessionFile: string): string | undefined {
	const name = basename(sessionFile);
	if (!name.endsWith(".jsonl")) return undefined;
	const stem = name.slice(0, -".jsonl".length);
	const separator = stem.lastIndexOf("_");
	if (separator >= 0) {
		const candidate = stem.slice(separator + 1);
		if (/^[0-9a-f][0-9a-f-]{7,}$/i.test(candidate)) return candidate;
	}
	const cached = sessionHeaderIdCache.get(sessionFile);
	if (cached !== undefined) return cached;
	const id = readSessionHeaderId(sessionFile);
	if (id === null) return undefined;
	if (sessionHeaderIdCache.size >= MAX_SESSION_HEADER_IDS) {
		const oldest = sessionHeaderIdCache.keys().next();
		if (!oldest.done) sessionHeaderIdCache.delete(oldest.value);
	}
	sessionHeaderIdCache.set(sessionFile, id);
	return id;
}

/** First-line `{"type":"session","id":…}` header uuid, or `null`. */
function readSessionHeaderId(path: string): string | null {
	let fd: number | undefined;
	try {
		fd = openSync(path, "r");
		const chunk = Buffer.alloc(4096);
		const bytes = readSync(fd, chunk, 0, chunk.length, 0);
		const firstLine = chunk.toString("utf8", 0, bytes).split("\n", 1)[0] ?? "";
		const header = JSON.parse(firstLine) as { type?: unknown; id?: unknown };
		if (
			header &&
			typeof header === "object" &&
			header.type === "session" &&
			typeof header.id === "string" &&
			/^[0-9a-f][0-9a-f-]{7,}$/i.test(header.id)
		) {
			return header.id;
		}
	} catch {
		// Missing, unreadable or malformed session files resolve to nothing.
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// Closing must not mask the lookup result.
			}
		}
	}
	return null;
}

/** Locate `<sessionsRoot>/<project-slug>/*_<parentSessionId>.jsonl`. */
function findParentSessionFile(parentSessionId: string): string | null {
	if (!/^[A-Za-z0-9-]+$/.test(parentSessionId)) return null;
	const root = sessionsRootPath();
	const key = `${root}\u0000${parentSessionId}`;
	const now = Date.now();
	const cached = parentSessionFileCache.get(key);
	if (cached !== undefined && (cached.path !== null || now - cached.checkedAt < PARENT_LOOKUP_TTL_MS)) {
		return cached.path;
	}
	const suffix = `_${parentSessionId}.jsonl`;
	let found: string | null = null;
	try {
		for (const project of readdirSync(root, { withFileTypes: true })) {
			if (!project.isDirectory()) continue;
			const projectDir = join(root, project.name);
			let names: string[];
			try {
				names = readdirSync(projectDir);
			} catch {
				continue;
			}
			const match = names.find((name) => name.endsWith(suffix));
			if (match !== undefined) {
				found = join(projectDir, match);
				break;
			}
		}
	} catch {
		found = null;
	}
	parentSessionFileCache.set(key, { path: found, checkedAt: now });
	return found;
}

/** `id → sessionFile` from the parent session's `subagents:record` entries (latest entry wins). */
function readAgentRecordSessions(path: string): Map<string, string> {
	let mtimeMs: number;
	let size: number;
	try {
		const stats = statSync(path);
		mtimeMs = stats.mtimeMs;
		size = stats.size;
	} catch {
		return new Map();
	}
	const cached = agentRecordSessionCache.get(path);
	if (cached !== undefined && cached.mtimeMs === mtimeMs && cached.size === size) {
		return cached.sessions;
	}
	const sessions = new Map<string, string>();
	try {
		for (const line of readFileSync(path, "utf8").split("\n")) {
			if (!line.includes(AGENT_RECORD_CUSTOM_TYPE)) continue;
			let entry: unknown;
			try {
				entry = JSON.parse(line);
			} catch {
				continue;
			}
			if (typeof entry !== "object" || entry === null) continue;
			const custom = entry as { type?: unknown; customType?: unknown; data?: unknown };
			if (custom.type !== "custom" || custom.customType !== AGENT_RECORD_CUSTOM_TYPE) continue;
			if (typeof custom.data !== "object" || custom.data === null) continue;
			const data = custom.data as { id?: unknown; sessionFile?: unknown };
			if (typeof data.id !== "string" || data.id.length === 0) continue;
			if (typeof data.sessionFile !== "string" || data.sessionFile.length === 0) continue;
			sessions.set(data.id, data.sessionFile);
		}
	} catch {
		return sessions;
	}
	agentRecordSessionCache.set(path, { mtimeMs, size, sessions });
	return sessions;
}

/**
 * Subagent snapshots kept from before pi-status published `sessionFile` have
 * none, and snapshots whose `sessionFile` points at the parent session itself
 * (a pi-status regression) resolve to the already-selected session. In both
 * cases the parent session's `subagents:record` entries still name the real
 * child file, so the fallback map replaces the unusable value.
 */
function toWebSubagent(
	subagent: SubagentSnapshot,
	fallback: Map<string, string> | undefined,
	parentSessionId: string | undefined,
	parentFile: string | null,
): WebSubagent {
	let sessionFile = subagent.sessionFile;
	if (fallback !== undefined && fallback.has(subagent.id)) {
		const unusable =
			sessionFile === undefined ||
			(parentSessionId !== undefined && sessionIdFromSessionFile(sessionFile) === parentSessionId) ||
			(parentFile !== null && sessionFile === parentFile);
		if (unusable) {
			const fromRecord = fallback.get(subagent.id);
			if (fromRecord !== undefined) sessionFile = fromRecord;
		}
	}
	const sessionId = sessionFile !== undefined ? sessionIdFromSessionFile(sessionFile) : undefined;
	return {
		...subagent,
		...(sessionFile !== undefined ? { sessionFile } : {}),
		...(sessionId !== undefined ? { sessionId } : {}),
	};
}

function toWebSubagents(record: ProcessStatusRecord): WebSubagent[] | undefined {
	const subagents = record.subagents;
	if (subagents === undefined) return undefined;
	const parentSessionId = record.sessionId.length > 0 ? record.sessionId : undefined;
	const parentFile = parentSessionId !== undefined ? findParentSessionFile(parentSessionId) : null;
	const pointsAtParent = (sessionFile: string): boolean =>
		(parentSessionId !== undefined && sessionIdFromSessionFile(sessionFile) === parentSessionId) ||
		(parentFile !== null && sessionFile === parentFile);
	let fallback: Map<string, string> | undefined;
	if (
		parentSessionId !== undefined &&
		parentFile !== null &&
		subagents.some((subagent) => subagent.sessionFile === undefined || pointsAtParent(subagent.sessionFile))
	) {
		fallback = readAgentRecordSessions(parentFile);
	}
	return subagents.map((subagent) => toWebSubagent(subagent, fallback, parentSessionId, parentFile));
}

export function toWebAgent(record: ProcessStatusRecord): WebAgent {
	const subagents = toWebSubagents(record);
	return {
		agentId: recordSessionKey(record),
		pid: record.pid,
		sessionId: record.sessionId,
		state: record.state,
		renderState: effectiveRecordState(record),
		updatedAt: record.updatedAt,
		...(record.lastDoneAt !== undefined ? { lastDoneAt: record.lastDoneAt } : {}),
		...(record.title !== undefined ? { title: record.title } : {}),
		...(record.cwd !== undefined ? { cwd: record.cwd } : {}),
		...(record.worktree !== undefined ? { worktree: record.worktree } : {}),
		...(record.tmux !== undefined ? { tmux: record.tmux } : {}),
		...(subagents !== undefined ? { subagents } : {}),
		...(record.usage !== undefined ? { usage: record.usage } : {}),
		...(record.context !== undefined ? { context: record.context } : {}),
		card: cardToWeb(record),
	};
}

/**
 * The frame every client renders: scoped + ordered agents and the header counts.
 * Exported for the cross-surface parity test (`state-parity.test.ts`), which
 * asserts the tmux sidebar and this facet agree on counts, states and order.
 */
export function buildFrame(
	records: ProcessStatusRecord[],
	mode: FrameScopeMode,
	collapsed: Set<string>,
): FrameContent {
	const scoped = selectScopedRecords(records, mode);
	const agents = sortAgents(scoped.records).map(toWebAgent);
	let genCount = 0;
	let waitingCount = 0;
	for (const agent of agents) {
		// `renderState` is already `gen` for any generating agent, so the two
		// counters never overlap: a waiting agent is never counted as running.
		if (agent.renderState === "gen") genCount += 1;
		else if (agent.renderState === "waiting") waitingCount += 1;
	}
	return {
		scope: scoped.scope,
		storeRecordCount: records.length,
		totalAgents: agents.length,
		genCount,
		waitingCount,
		collapsed: [...collapsed].sort(),
		agents,
	};
}

function toggleAgentId(params: unknown): string {
	if (typeof params !== "object" || params === null || Array.isArray(params)) {
		throw new Error("toggle requires a non-empty agentId");
	}
	const agentId = (params as { agentId?: unknown }).agentId;
	if (typeof agentId !== "string" || agentId.trim().length === 0) {
		throw new Error("toggle requires a non-empty agentId");
	}
	return agentId;
}

// ---------------------------------------------------------------------------
// Activation
// ---------------------------------------------------------------------------

export async function activate(ctx: PluginServerContext): Promise<() => void> {
	const storeDir = resolveStoreDirectory();
	const store = new StatusStore(storeDir);
	const stateHandle: SidebarUiStateHandle = createSidebarUiState(storeDir);

	/** Immediate state notifications for connected clients (from `toggle`). */
	const stateBroadcasts = new Set<(state: SidebarUiState) => void>();
	/** Active per-client cleanups so activation disposal tears down every client. */
	const activeClients = new Set<() => void>();

	const readRecords = (): ProcessStatusRecord[] => {
		try {
			return store.list();
		} catch {
			return [];
		}
	};

	const disposeRpc = ctx.rpc.register("toggle", (params) => {
		const agentId = toggleAgentId(params);
		const next = stateHandle.toggle(agentId);
		// Apply immediately for connected clients; the file watcher would also
		// deliver this state ~20ms later (content equality prevents a resend).
		for (const broadcast of [...stateBroadcasts]) {
			try {
				broadcast(next);
			} catch {
				// One client must not break the others.
			}
		}
		return { collapsed: next.collapsed };
	});

	const disposeStream = ctx.events.stream("frames", (client, _req) => {
		const mode = parseScope(client.query?.scope ?? _req.query?.scope);
		let collapsed: Set<string> = collapsedSetFromState(stateHandle.read());
		let lastContentJson = "";
		let seq = 0;
		let closed = false;
		let wakeTimer: ReturnType<typeof setTimeout> | null = null;
		let unsubscribeStore: () => void = () => {};
		let unsubscribeState: () => void = () => {};

		function renderAndSend(): void {
			if (closed) return;
			const records = readRecords();
			const content = buildFrame(records, mode, collapsed);
			const contentJson = JSON.stringify(content);
			if (contentJson !== lastContentJson) {
				lastContentJson = contentJson;
				seq += 1;
				try {
					client.send("frame", { seq, ...content });
				} catch {
					cleanup();
				}
			}
		}

		function wake(): void {
			if (closed || wakeTimer !== null) return;
			wakeTimer = setTimeout(() => {
				wakeTimer = null;
				renderAndSend();
			}, WAKE_DEBOUNCE_MS);
		}

		function applyState(state: SidebarUiState): void {
			if (closed) return;
			collapsed = collapsedSetFromState(state);
			wake();
		}

		function cleanup(): void {
			if (closed) return;
			closed = true;
			if (wakeTimer !== null) {
				clearTimeout(wakeTimer);
				wakeTimer = null;
			}
			try {
				unsubscribeStore();
			} catch {
				// ignore
			}
			unsubscribeStore = () => {};
			try {
				unsubscribeState();
			} catch {
				// ignore
			}
			unsubscribeState = () => {};
			stateBroadcasts.delete(applyState);
			activeClients.delete(cleanup);
		}

		if (client.closed) {
			cleanup();
			return cleanup;
		}

		// Subscribe before the initial frame so no change can slip between.
		unsubscribeStore = store.subscribe(() => {
			wake();
		});
		unsubscribeState = stateHandle.subscribe((state) => {
			applyState(state);
		});
		stateBroadcasts.add(applyState);
		activeClients.add(cleanup);
		client.onClose(() => {
			cleanup();
		});

		// Initial frame is sent immediately after registration.
		renderAndSend();

		return cleanup;
	});

	ctx.log.info(`pi-panel.sidebar activated (store: ${storeDir})`);

	let disposed = false;
	return () => {
		if (disposed) return;
		disposed = true;
		for (const stop of [...activeClients]) {
			try {
				stop();
			} catch {
				// ignore
			}
		}
		activeClients.clear();
		stateBroadcasts.clear();
		try {
			disposeStream();
		} catch {
			// ignore
		}
		try {
			disposeRpc();
		} catch {
			// ignore
		}
		try {
			stateHandle.close();
		} catch {
			// ignore
		}
		try {
			store.close();
		} catch {
			// ignore
		}
		ctx.log.info("pi-panel.sidebar disposed");
	};
}
